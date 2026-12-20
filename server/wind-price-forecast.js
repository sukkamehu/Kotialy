/**
 * Finland 100m Wind Corridor & Self-Learning Electricity Price Forecast Service
 *
 * - Fetches 100m hub-height wind speed from Open-Meteo across Finland's 5 main
 *   wind power regions (capacity-weighted) + Southern Finland temperature.
 * - Self-learns regression weights daily (45-day rolling Ridge regression against
 *   actual Nordpool prices in SQLite) so predictions automatically adapt to
 *   seasons, cold snaps, and nuclear/hydro market regimes.
 * - Archives genuine locked-ahead forecasts (D+1 / D+2 / D+3) in SQLite BEFORE
 *   Nordpool publishes them, enabling true forecast-vs-actual MAE & correlation tracking.
 */

const nordpoolClient = require('./nordpool-client');
const db = require('./db');

const WIND_REGIONS = [
  { id: 'kalajoki',   name: 'Kalajoki (Pohjois-Pohjanmaa)', lat: 64.26, lon: 23.95, weight: 0.30 },
  { id: 'narpio',     name: 'Närpiö (Pohjanmaa)',           lat: 62.47, lon: 21.34, weight: 0.21 },
  { id: 'lestijarvi', name: 'Lestijärvi (Keski-Pohjanmaa)', lat: 63.53, lon: 24.66, weight: 0.13 },
  { id: 'pori',       name: 'Pori (Satakunta)',             lat: 61.48, lon: 21.80, weight: 0.11 },
  { id: 'simo',       name: 'Simo (Lappi)',                 lat: 65.66, lon: 25.06, weight: 0.10 },
  { id: 'pitea_se1',  name: 'Piteå / Markbygden (SE1)',     lat: 65.32, lon: 20.65, weight: 0.15 },
];

const SOUTH_FI_TEMP_POINT = { lat: 60.20, lon: 24.95 };
const VAT_MULT = 1.255;

// ─── Math Helpers (zero external deps) ───────────────────────────────────────

function windPowerCurve(v) {
  if (typeof v !== 'number' || isNaN(v) || v < 3.0 || v > 25.0) return 0;
  if (v >= 11.5) return 1;
  return Math.pow((v - 3.0) / (11.5 - 3.0), 2.2);
}

function getEasterSunday(year) {
  // Anonymous Gregorian algorithm
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31); // 3=Mar, 4=Apr
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return new Date(Date.UTC(year, month - 1, day));
}

function isFinnishHoliday(dateStr) {
  // dateStr: 'YYYY-MM-DD' in Europe/Helsinki
  if (!dateStr || dateStr.length < 10) return false;
  const year = parseInt(dateStr.slice(0, 4), 10);
  const mmdd = dateStr.slice(5, 10);

  // Fixed Finnish public holidays + Christmas Eve (industrial demand drops like a holiday)
  const fixed = new Set([
    '01-01', // Uudenvuodenpäivä
    '01-06', // Loppiainen
    '05-01', // Vappu
    '12-06', // Itsenäisyyspäivä
    '12-24', // Jouluaatto
    '12-25', // Joulupäivä
    '12-26', // Tapaninpäivä
  ]);
  if (fixed.has(mmdd)) return true;

  // Movable holidays relative to Easter Sunday
  const easter = getEasterSunday(year);
  const fmtOffset = (days) => new Date(easter.getTime() + days * 86400000).toISOString().slice(5, 10);
  if (mmdd === fmtOffset(-2) || mmdd === fmtOffset(0) || mmdd === fmtOffset(1) || mmdd === fmtOffset(39)) {
    return true; // Pitkäperjantai, Pääsiäispäivä, 2. pääsiäispäivä, Helatorstai
  }

  // Midsummer Eve (Friday between June 19–25) & Midsummer Day (Saturday between June 20–26)
  if (mmdd >= '06-19' && mmdd <= '06-26') {
    const dt = new Date(dateStr + 'T12:00:00Z');
    const dow = dt.getUTCDay();
    if (dow === 5 || dow === 6) return true;
  }
  return false;
}

function getHelsinkiTimeInfo(tsMs) {
  const dt = new Date(tsMs);
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Europe/Helsinki',
    hour: 'numeric',
    weekday: 'short',
    hour12: false,
  }).formatToParts(dt);
  const hour = parseInt(parts.find((p) => p.type === 'hour')?.value || '12', 10);
  const wd = parts.find((p) => p.type === 'weekday')?.value || 'Mon';
  const dateStr = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Helsinki' }).format(dt);
  const isHoliday = isFinnishHoliday(dateStr);
  return { hour, isWeekendOrHoliday: wd === 'Sat' || wd === 'Sun' || isHoliday, isHoliday };
}

function buildFeatures(windFactor, tempC, tsMs, solarWm2 = 0) {
  const wf = Math.max(0, Math.min(1, windFactor));
  const cold = Math.max(0, 12 - (typeof tempC === 'number' ? tempC : 2));
  const solar = Math.max(0, Math.min(1, (typeof solarWm2 === 'number' ? solarWm2 : 0) / 800));
  const { hour, isWeekendOrHoliday } = getHelsinkiTimeInfo(tsMs);

  const isMorning = hour >= 7 && hour <= 10 ? 1 : 0;
  const isEvening = hour >= 16 && hour <= 20 ? 1 : 0;
  const isNight = hour >= 22 || hour < 6 ? 1 : 0;
  const offDay = isWeekendOrHoliday ? 1 : 0;

  return [
    1,
    wf,
    cold,
    cold * (1 - wf),
    solar,
    isMorning,
    isEvening,
    isNight,
    offDay,
  ];
}

function dot(w, x) {
  let s = 0;
  for (let i = 0; i < w.length; i++) s += w[i] * x[i];
  return s;
}

/**
 * Solve (X^T X + lambda * I) w = X^T y via Gaussian elimination with partial pivoting
 */
function solveRidgeRegression(X, y, lambda = 2.0) {
  const n = X.length;
  const p = X[0].length;
  const A = Array.from({ length: p }, () => new Array(p).fill(0));
  const b = new Array(p).fill(0);

  for (let i = 0; i < n; i++) {
    const xi = X[i];
    const yi = y[i];
    for (let j = 0; j < p; j++) {
      b[j] += xi[j] * yi;
      for (let k = j; k < p; k++) {
        A[j][k] += xi[j] * xi[k];
      }
    }
  }
  for (let j = 0; j < p; j++) {
    for (let k = 0; k < j; k++) A[j][k] = A[k][j];
    if (j > 0) A[j][j] += lambda; // Do not penalize intercept
  }

  // Augment [A | b]
  const M = A.map((row, idx) => [...row, b[idx]]);
  for (let col = 0; col < p; col++) {
    let pivot = col;
    for (let r = col + 1; r < p; r++) {
      if (Math.abs(M[r][col]) > Math.abs(M[pivot][col])) pivot = r;
    }
    if (Math.abs(M[pivot][col]) < 1e-10) return null;
    [M[col], M[pivot]] = [M[pivot], M[col]];

    const div = M[col][col];
    for (let k = col; k <= p; k++) M[col][k] /= div;
    for (let r = 0; r < p; r++) {
      if (r === col) continue;
      const factor = M[r][col];
      for (let k = col; k <= p; k++) M[r][k] -= factor * M[col][k];
    }
  }

  return M.map((row) => row[p]);
}

function pearson(xs, ys) {
  if (xs.length < 6) return null;
  const n = xs.length;
  const mx = xs.reduce((a, b) => a + b, 0) / n;
  const my = ys.reduce((a, b) => a + b, 0) / n;
  let num = 0, dx = 0, dy = 0;
  for (let i = 0; i < n; i++) {
    const ax = xs[i] - mx;
    const ay = ys[i] - my;
    num += ax * ay;
    dx += ax * ax;
    dy += ay * ay;
  }
  const den = Math.sqrt(dx * dy);
  return den > 0 ? +(num / den).toFixed(3) : null;
}

function estimateFallbackCents(windFactor, tempC, tsMs, solarWm2 = 0) {
  const wf = Math.max(0, Math.min(1, windFactor));
  const cold = Math.max(0, 12 - (typeof tempC === 'number' ? tempC : 2));
  const solar = Math.max(0, Math.min(1, (typeof solarWm2 === 'number' ? solarWm2 : 0) / 800));
  const { hour, isWeekendOrHoliday } = getHelsinkiTimeInfo(tsMs);

  let hourMult = 1.0;
  if (hour >= 22 || hour < 6) hourMult = 0.62;
  else if (hour === 6) hourMult = 0.85;
  else if (hour >= 7 && hour <= 10) hourMult = 1.32;
  else if (hour >= 11 && hour <= 15) hourMult = 1.04;
  else if (hour >= 16 && hour <= 20) hourMult = 1.44;
  else hourMult = 0.92;
  if (isWeekendOrHoliday) hourMult *= 0.82;

  const base = (10.2 * (1 - 0.89 * wf) + 0.36 * cold * (1 - 0.58 * wf)) * (1 - 0.32 * solar);
  return Math.max(0.2, base * hourMult * VAT_MULT);
}

// ─── Service ─────────────────────────────────────────────────────────────────

class WindPriceForecastService {
  constructor() {
    this.cache = null;
    this.lastFetchedAt = 0;
    this.timer = null;
    this.trainTimer = null;
    this.isFetching = false;
    this.isTraining = false;
    this.model = null; // { weights, trainedAt, trainedHours, outOfSampleMaeCents, outOfSampleR, outOfSampleHours }
    this.schemaReady = false;
  }

  ensureSchema() {
    if (this.schemaReady) return;
    try {
      db.db.exec(`
        CREATE TABLE IF NOT EXISTS wind_price_forecasts (
          target_time INTEGER NOT NULL,
          lead_bucket TEXT NOT NULL,
          predicted_cents REAL NOT NULL,
          wind_ms REAL,
          wind_power_pct INTEGER,
          temp_c REAL,
          created_at INTEGER NOT NULL,
          PRIMARY KEY (target_time, lead_bucket)
        );
        CREATE INDEX IF NOT EXISTS idx_wpf_target ON wind_price_forecasts(target_time);
      `);
      this.schemaReady = true;

      // Restore saved model weights if present
      const saved = db.getState('wind/model_weights');
      if (saved?.value) {
        try {
          const parsed = JSON.parse(saved.value);
          if (Array.isArray(parsed.weights) && parsed.weights.length === 9) {
            this.model = parsed;
          }
        } catch {}
      }
    } catch (err) {
      console.warn('[WIND_FORECAST] Schema init warning:', err.message);
    }
  }

  startScheduler(intervalMs = 3 * 60 * 60 * 1000) {
    this.ensureSchema();
    if (this.timer) clearInterval(this.timer);
    if (this.trainTimer) clearInterval(this.trainTimer);

    // Initial model training (if missing or older than 24h) + initial forecast fetch
    setTimeout(async () => {
      try {
        if (!this.model || Date.now() - (this.model.trainedAt || 0) > 24 * 3600 * 1000) {
          await this.fitSelfLearningModel();
        }
      } catch (e) {
        console.warn('[WIND_FORECAST] Initial training failed:', e.message);
      }
      try {
        await this.fetchAndCompute();
      } catch (e) {
        console.warn('[WIND_FORECAST] Initial fetch failed:', e.message);
      }
    }, 10000);

    // Refresh 5-day forecast every 3 hours
    this.timer = setInterval(() => {
      this.fetchAndCompute().catch((e) => console.warn('[WIND_FORECAST] Periodic fetch failed:', e.message));
    }, intervalMs);

    // Retrain self-learning regression daily (every 24h)
    this.trainTimer = setInterval(() => {
      this.fitSelfLearningModel()
        .then(() => this.fetchAndCompute())
        .catch((e) => console.warn('[WIND_FORECAST] Daily retrain failed:', e.message));
    }, 24 * 60 * 60 * 1000);

    console.log('[WIND_FORECAST] Started 5-region FI 100m wind & self-learning price forecast scheduler');
  }

  /**
   * Fetch last 45 days of historical 100m wind + temp from Open-Meteo Archive,
   * join with actual Nordpool prices from SQLite, fit Ridge regression,
   * and evaluate out-of-sample MAE & correlation on the most recent 7 days.
   */
  async fitSelfLearningModel(daysBack = 45) {
    this.ensureSchema();
    if (this.isTraining) return this.model;
    this.isTraining = true;

    try {
      const endDate = new Date(Date.now() - 24 * 3600 * 1000); // yesterday (archive lags ~1d)
      const startDate = new Date(endDate.getTime() - daysBack * 24 * 3600 * 1000);
      const startStr = startDate.toISOString().slice(0, 10);
      const endStr = endDate.toISOString().slice(0, 10);

      const npRows = nordpoolClient.getPrices(startDate.getTime(), endDate.getTime() + 24 * 3600 * 1000) || [];
      if (npRows.length < 72) {
        console.log(`[WIND_FORECAST] Skipping training: only ${npRows.length} Nordpool rows in DB`);
        return this.model;
      }

      const actualByHour = new Map();
      for (const r of npRows) {
        const hrKey = Math.floor(r.start_time / 3600000) * 3600000;
        const cents = Number(r.price) / 10;
        if (!isNaN(cents)) {
          if (!actualByHour.has(hrKey)) actualByHour.set(hrKey, []);
          actualByHour.get(hrKey).push(cents);
        }
      }
      const actualAvg = new Map();
      for (const [k, vals] of actualByHour.entries()) {
        actualAvg.set(k, vals.reduce((a, b) => a + b, 0) / vals.length);
      }

      const points = [...WIND_REGIONS, SOUTH_FI_TEMP_POINT];
      const lats = points.map((p) => p.lat).join(',');
      const lons = points.map((p) => p.lon).join(',');
      const url =
        `https://archive-api.open-meteo.com/v1/archive?latitude=${lats}&longitude=${lons}` +
        `&start_date=${startStr}&end_date=${endStr}&hourly=wind_speed_100m,temperature_2m,shortwave_radiation&wind_speed_unit=ms&timezone=UTC`;

      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 20000);
      const res = await fetch(url, { signal: controller.signal });
      clearTimeout(timeout);
      if (!res.ok) throw new Error(`Open-Meteo Archive HTTP ${res.status}`);
      const payload = await res.json();
      if (!Array.isArray(payload) || payload.length < points.length) throw new Error('Invalid archive payload');

      const times = payload[0]?.hourly?.time || [];
      const regionWinds = WIND_REGIONS.map((_, idx) => payload[idx]?.hourly?.wind_speed_100m || []);
      const southIdx = WIND_REGIONS.length;
      const southTemps = payload[southIdx]?.hourly?.temperature_2m || [];
      const southSolar = payload[southIdx]?.hourly?.shortwave_radiation || [];

      const samples = [];
      for (let i = 0; i < times.length; i++) {
        const tsMs = Date.parse(times[i] + 'Z');
        if (!actualAvg.has(tsMs)) continue;
        const actual = actualAvg.get(tsMs);
        // Clip extreme outlier spikes > 60 snt so single 200 snt freak hour doesn't distort linear fit
        const clippedActual = Math.max(-2, Math.min(60, actual));

        let weightedPower = 0;
        let weightSum = 0;
        for (let r = 0; r < WIND_REGIONS.length; r++) {
          const v = regionWinds[r][i];
          if (typeof v === 'number' && !isNaN(v)) {
            weightedPower += windPowerCurve(v) * WIND_REGIONS[r].weight;
            weightSum += WIND_REGIONS[r].weight;
          }
        }
        if (weightSum <= 0) continue;
        const wf = weightedPower / weightSum;
        const tempC = typeof southTemps[i] === 'number' ? southTemps[i] : 0;
        const solarWm2 = typeof southSolar[i] === 'number' ? southSolar[i] : 0;

        samples.push({
          tsMs,
          x: buildFeatures(wf, tempC, tsMs, solarWm2),
          y: clippedActual,
          rawY: actual,
        });
      }

      if (samples.length < 96) {
        console.log(`[WIND_FORECAST] Skipping training: only ${samples.length} aligned samples`);
        return this.model;
      }

      // Walk-forward validation: train on older samples, test on most recent 7 days (up to 168h)
      const splitIdx = Math.max(48, samples.length - Math.min(168, Math.floor(samples.length * 0.25)));
      const trainSet = samples.slice(0, splitIdx);
      const testSet = samples.slice(splitIdx);

      let outOfSampleMaeCents = null;
      let outOfSampleBiasCents = null;
      let outOfSampleR = null;

      const valWeights = solveRidgeRegression(
        trainSet.map((s) => s.x),
        trainSet.map((s) => s.y),
        4.0
      );

      if (valWeights && testSet.length >= 24) {
        const preds = testSet.map((s) => Math.max(0.2, dot(valWeights, s.x)));
        const actuals = testSet.map((s) => s.rawY);
        const absErrs = preds.map((p, i) => Math.abs(p - actuals[i]));
        const signedErrs = preds.map((p, i) => p - actuals[i]);
        outOfSampleMaeCents = +(absErrs.reduce((a, b) => a + b, 0) / absErrs.length).toFixed(2);
        outOfSampleBiasCents = +(signedErrs.reduce((a, b) => a + b, 0) / signedErrs.length).toFixed(2);
        outOfSampleR = pearson(preds, actuals);
      }

      // Final production weights trained on ALL samples
      const fullWeights = solveRidgeRegression(
        samples.map((s) => s.x),
        samples.map((s) => s.y),
        4.0
      );
      if (!fullWeights) throw new Error('Ridge regression matrix singular');

      this.model = {
        weights: fullWeights.map((w) => +w.toFixed(4)),
        trainedAt: Date.now(),
        trainedHours: samples.length,
        daysUsed: Math.round(samples.length / 24),
        outOfSampleMaeCents,
        outOfSampleBiasCents,
        outOfSampleR,
        outOfSampleHours: testSet.length,
      };

      db.updateState('wind/model_weights', JSON.stringify(this.model));
      console.log(
        `[WIND_FORECAST] 🧠 Self-learning model trained on ${samples.length}h (${this.model.daysUsed}d): ` +
        `7d walk-forward MAE=${outOfSampleMaeCents} snt/kWh, r=${outOfSampleR}`
      );
      return this.model;
    } finally {
      this.isTraining = false;
    }
  }

  predictHourCents(windFactor, tempC, tsMs, solarWm2 = 0) {
    if (this.model?.weights?.length === 9) {
      const pred = dot(this.model.weights, buildFeatures(windFactor, tempC, tsMs, solarWm2));
      return Math.max(0.2, pred);
    }
    return estimateFallbackCents(windFactor, tempC, tsMs, solarWm2);
  }

  /**
   * Archive genuine ahead-of-publication forecasts into wind_price_forecasts
   * ONLY for hours that do not yet have a published Nordpool price.
   */
  archiveLockedForecasts(hourly, nowMs) {
    this.ensureSchema();
    try {
      const stmt = db.db.prepare(`
        INSERT OR IGNORE INTO wind_price_forecasts
          (target_time, lead_bucket, predicted_cents, wind_ms, wind_power_pct, temp_c, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `);
      for (const h of hourly) {
        if (h.actualCents !== null) continue; // Already published by Nordpool — do NOT store as locked forecast
        const leadH = (h.time - nowMs) / 3600000;
        let bucket = null;
        if (leadH >= 12 && leadH < 36) bucket = 'd1';
        else if (leadH >= 36 && leadH < 60) bucket = 'd2';
        else if (leadH >= 60 && leadH < 96) bucket = 'd3';
        if (!bucket) continue;

        stmt.run(h.time, bucket, h.forecastCents, h.windMs, h.windPowerPct, h.tempC, nowMs);
      }
    } catch (err) {
      console.warn('[WIND_FORECAST] Archive locked forecasts warning:', err.message);
    }
  }

  /**
   * Compute true forecast-vs-actual accuracy for locked D+1 / D+2 / D+3 forecasts
   * and return locked D+1 history for trend chart overlay.
   */
  computeLockedAccuracy(daysBack = 30) {
    this.ensureSchema();
    const result = {
      d1: null,
      d2: null,
      d3: null,
      lockedHistory: [],
    };
    try {
      const sinceMs = Date.now() - daysBack * 24 * 3600 * 1000;
      const rows = db.db
        .prepare(
          `SELECT target_time, lead_bucket, predicted_cents, wind_ms
           FROM wind_price_forecasts
           WHERE target_time >= ? AND target_time <= ?
           ORDER BY target_time ASC`
        )
        .all(sinceMs, Date.now() + 36 * 3600 * 1000);

      if (rows.length === 0) return result;

      const npRows = nordpoolClient.getPrices(sinceMs, Date.now() + 36 * 3600 * 1000) || [];
      const actualByHr = new Map();
      for (const r of npRows) {
        const k = Math.floor(r.start_time / 3600000) * 3600000;
        const c = Number(r.price) / 10;
        if (!isNaN(c)) {
          if (!actualByHr.has(k)) actualByHr.set(k, []);
          actualByHr.get(k).push(c);
        }
      }
      const actualAvg = new Map();
      for (const [k, arr] of actualByHr.entries()) {
        actualAvg.set(k, arr.reduce((a, b) => a + b, 0) / arr.length);
      }

      const buckets = { d1: [], d2: [], d3: [] };
      const byTime = new Map();

      for (const r of rows) {
        if (!byTime.has(r.target_time)) {
          byTime.set(r.target_time, {
            time: r.target_time,
            d1Cents: null,
            d2Cents: null,
            d3Cents: null,
            actualCents: actualAvg.has(r.target_time) ? +actualAvg.get(r.target_time).toFixed(2) : null,
          });
        }
        const entry = byTime.get(r.target_time);
        if (r.lead_bucket === 'd1') entry.d1Cents = r.predicted_cents;
        else if (r.lead_bucket === 'd2') entry.d2Cents = r.predicted_cents;
        else if (r.lead_bucket === 'd3') entry.d3Cents = r.predicted_cents;

        if (actualAvg.has(r.target_time) && buckets[r.lead_bucket]) {
          buckets[r.lead_bucket].push({ pred: r.predicted_cents, act: actualAvg.get(r.target_time) });
        }
      }

      for (const b of ['d1', 'd2', 'd3']) {
        const list = buckets[b];
        if (list.length >= 6) {
          const mae = list.reduce((a, x) => a + Math.abs(x.pred - x.act), 0) / list.length;
          const bias = list.reduce((a, x) => a + (x.pred - x.act), 0) / list.length;
          const r = pearson(
            list.map((x) => x.pred),
            list.map((x) => x.act)
          );
          result[b] = {
            hours: list.length,
            maeCents: +mae.toFixed(2),
            biasCents: +bias.toFixed(2),
            correlationR: r,
          };
        }
      }

      result.lockedHistory = Array.from(byTime.values()).sort((a, b) => a.time - b.time);
    } catch (err) {
      console.warn('[WIND_FORECAST] Locked accuracy calc warning:', err.message);
    }
    return result;
  }

  async fetchAndCompute() {
    this.ensureSchema();
    if (this.isFetching) return this.cache;
    this.isFetching = true;
    try {
      const points = [...WIND_REGIONS, SOUTH_FI_TEMP_POINT];
      const lats = points.map((p) => p.lat).join(',');
      const lons = points.map((p) => p.lon).join(',');
      const url =
        `https://api.open-meteo.com/v1/forecast?latitude=${lats}&longitude=${lons}` +
        `&hourly=wind_speed_100m,temperature_2m,shortwave_radiation&wind_speed_unit=ms&timezone=UTC&past_days=2&forecast_days=5`;

      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 15000);
      const res = await fetch(url, { signal: controller.signal });
      clearTimeout(timeout);

      if (!res.ok) throw new Error(`Open-Meteo HTTP ${res.status}`);
      const payload = await res.json();
      if (!Array.isArray(payload) || payload.length < points.length) {
        throw new Error('Unexpected Open-Meteo multi-point payload');
      }

      const times = payload[0]?.hourly?.time || [];
      if (times.length === 0) throw new Error('Empty hourly timeline from Open-Meteo');

      const regionWinds = WIND_REGIONS.map((_, idx) => payload[idx]?.hourly?.wind_speed_100m || []);
      const southIdx = WIND_REGIONS.length;
      const southTemps = payload[southIdx]?.hourly?.temperature_2m || [];
      const southSolar = payload[southIdx]?.hourly?.shortwave_radiation || [];

      const firstMs = Date.parse(times[0] + 'Z');
      const lastMs = Date.parse(times[times.length - 1] + 'Z') + 3600000;
      const npRows = nordpoolClient.getPrices(firstMs, lastMs) || [];
      const actualByHour = new Map();
      for (const r of npRows) {
        const hrKey = Math.floor(r.start_time / 3600000) * 3600000;
        const cents = Number(r.price) / 10;
        if (!isNaN(cents)) {
          if (!actualByHour.has(hrKey)) actualByHour.set(hrKey, []);
          actualByHour.get(hrKey).push(cents);
        }
      }
      const actualAvgByHour = new Map();
      for (const [hrKey, vals] of actualByHour.entries()) {
        actualAvgByHour.set(hrKey, vals.reduce((a, b) => a + b, 0) / vals.length);
      }

      const rawPoints = [];
      let sumActual = 0;
      let sumPred = 0;
      let overlapCount = 0;
      const corrWind = [];
      const corrActual = [];

      for (let i = 0; i < times.length; i++) {
        const tsMs = Date.parse(times[i] + 'Z');
        if (isNaN(tsMs)) continue;

        let weightedWind = 0;
        let weightedPower = 0;
        let weightSum = 0;
        const perRegion = {};

        for (let r = 0; r < WIND_REGIONS.length; r++) {
          const v = regionWinds[r][i];
          if (typeof v === 'number' && !isNaN(v)) {
            const w = WIND_REGIONS[r].weight;
            weightedWind += v * w;
            weightedPower += windPowerCurve(v) * w;
            weightSum += w;
            perRegion[WIND_REGIONS[r].id] = +v.toFixed(1);
          }
        }
        if (weightSum <= 0) continue;

        const windMs = weightedWind / weightSum;
        const windFactor = weightedPower / weightSum;
        const tempC = typeof southTemps[i] === 'number' ? southTemps[i] : 0;
        const solarWm2 = typeof southSolar[i] === 'number' ? southSolar[i] : 0;
        const predCents = this.predictHourCents(windFactor, tempC, tsMs, solarWm2);
        const actualCents = actualAvgByHour.has(tsMs) ? actualAvgByHour.get(tsMs) : null;

        if (actualCents !== null && actualCents > 0) {
          sumActual += actualCents;
          sumPred += predCents;
          overlapCount++;
          corrWind.push(windMs);
          corrActual.push(actualCents);
        }

        rawPoints.push({
          time: tsMs,
          windMs: +windMs.toFixed(2),
          windPowerPct: Math.round(windFactor * 100),
          tempC: +tempC.toFixed(1),
          predCents,
          actualCents: actualCents !== null ? +actualCents.toFixed(2) : null,
          perRegion,
        });
      }

      // Gentle short-term regime anchor: if self-learned model is active, clamp to [0.80, 1.25], else [0.60, 1.80]
      let scale = 1.0;
      if (overlapCount >= 12 && sumPred > 0) {
        const rawScale = sumActual / sumPred;
        scale = this.model?.weights
          ? Math.max(0.8, Math.min(1.25, rawScale))
          : Math.max(0.6, Math.min(1.8, rawScale));
      }

      const hourly = rawPoints.map((pt) => ({
        time: pt.time,
        windMs: pt.windMs,
        windPowerPct: pt.windPowerPct,
        tempC: pt.tempC,
        forecastCents: +Math.max(0.2, pt.predCents * scale).toFixed(2),
        actualCents: pt.actualCents,
      }));

      // Archive genuine locked-ahead forecasts (D+1 / D+2 / D+3) before Nordpool publication
      this.archiveLockedForecasts(hourly, Date.now());
      const lockedStats = this.computeLockedAccuracy(30);

      const nowHr = Math.floor(Date.now() / 3600000) * 3600000;
      const curPt = rawPoints.find((p) => p.time === nowHr) || rawPoints[0];
      const regions = WIND_REGIONS.map((r) => {
        const v = curPt?.perRegion?.[r.id] ?? null;
        return {
          id: r.id,
          name: r.name,
          weightPct: Math.round(r.weight * 100),
          windMs: v,
          powerPct: v !== null ? Math.round(windPowerCurve(v) * 100) : null,
        };
      });

      const byDay = new Map();
      const todayKey = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Helsinki' }).format(new Date());
      for (const h of hourly) {
        const dayKey = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Helsinki' }).format(new Date(h.time));
        if (dayKey < todayKey) continue;
        if (!byDay.has(dayKey)) byDay.set(dayKey, []);
        byDay.get(dayKey).push(h);
      }

      const daily = [];
      for (const [date, pts] of byDay.entries()) {
        if (pts.length < 6) continue;
        const avgWindMs = +(pts.reduce((a, b) => a + b.windMs, 0) / pts.length).toFixed(1);
        const avgWindPowerPct = Math.round(pts.reduce((a, b) => a + b.windPowerPct, 0) / pts.length);
        const avgTempC = +(pts.reduce((a, b) => a + b.tempC, 0) / pts.length).toFixed(1);
        const effectivePrices = pts.map((p) => (p.actualCents !== null ? p.actualCents : p.forecastCents));
        const avgForecastCents = +(effectivePrices.reduce((a, b) => a + b, 0) / effectivePrices.length).toFixed(2);
        const minForecastCents = +Math.min(...effectivePrices).toFixed(2);
        const maxForecastCents = +Math.max(...effectivePrices).toFixed(2);
        const hasActualAll = pts.every((p) => p.actualCents !== null);
        const level = avgForecastCents <= 5.5 ? 'halpa' : avgForecastCents <= 11.5 ? 'normaali' : 'kallis';
        daily.push({
          date,
          avgWindMs,
          avgWindPowerPct,
          avgTempC,
          avgForecastCents,
          minForecastCents,
          maxForecastCents,
          source: hasActualAll ? 'nordpool' : 'wind_forecast',
          level,
        });
      }

      if (curPt) {
        const curForecast = +Math.max(0.2, curPt.predCents * scale).toFixed(2);
        db.updateState('wind/fi_100m_ms', String(curPt.windMs));
        db.updateState('wind/fi_power_pct', String(curPt.windPowerPct));
        db.updateState('wind/price_forecast_cents', String(curForecast));
        db.maybeAppendHistory('wind/fi_100m_ms', curPt.windMs, 15 * 60 * 1000);
        db.maybeAppendHistory('wind/fi_power_pct', curPt.windPowerPct, 15 * 60 * 1000);
        db.maybeAppendHistory('wind/price_forecast_cents', curForecast, 15 * 60 * 1000);
      }

      this.cache = {
        updatedAt: Date.now(),
        current: curPt
          ? {
              windMs: curPt.windMs,
              windPowerPct: curPt.windPowerPct,
              tempC: curPt.tempC,
              forecastCents: +Math.max(0.2, curPt.predCents * scale).toFixed(2),
            }
          : null,
        regions,
        daily: daily.slice(0, 5),
        hourly,
        lockedHistory: lockedStats.lockedHistory,
        calibration: {
          mode: this.model?.weights ? 'self_learning_ridge' : 'baseline',
          scale: +scale.toFixed(3),
          overlapHours: overlapCount,
          recentCorrelationR: pearson(corrWind, corrActual),
        },
        accuracy: {
          model: this.model
            ? {
                trainedAt: this.model.trainedAt,
                trainedHours: this.model.trainedHours,
                daysUsed: this.model.daysUsed,
                outOfSampleMaeCents: this.model.outOfSampleMaeCents,
                outOfSampleBiasCents: this.model.outOfSampleBiasCents,
                outOfSampleR: this.model.outOfSampleR,
                outOfSampleHours: this.model.outOfSampleHours,
              }
            : null,
          locked: {
            d1: lockedStats.d1,
            d2: lockedStats.d2,
            d3: lockedStats.d3,
          },
        },
      };
      this.lastFetchedAt = Date.now();
      return this.cache;
    } finally {
      this.isFetching = false;
    }
  }

  getCachedHourly() {
    return this.cache?.hourly || [];
  }

  async getForecast() {
    if (!this.cache || Date.now() - this.lastFetchedAt > 3 * 60 * 60 * 1000) {
      try {
        await this.fetchAndCompute();
      } catch (err) {
        if (!this.cache) throw err;
      }
    }
    return this.cache;
  }
}

module.exports = new WindPriceForecastService();
