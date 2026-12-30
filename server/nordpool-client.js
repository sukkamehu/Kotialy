const https = require('https');

const API_URL = 'https://dataportal-api.nordpoolgroup.com/api/DayAheadPriceIndices';
const AREA = 'FI';
const CURRENCY = 'EUR';
const RESOLUTION = 15;

let dbModule = null;

try {
  dbModule = require('./db');
} catch (e) {
  // Will be set externally if needed
}

function setDb(db) {
  dbModule = db;
}

function log(...args) {
  console.log('[NORDPOOL]', ...args);
}

function warn(...args) {
  console.warn('[NORDPOOL]', ...args);
}

function fetchJson(url, redirectDepth = 0) {
  return new Promise((resolve, reject) => {
    const req = https.get(url, { timeout: 15000 }, (res) => {
      if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location && redirectDepth < 3) {
        const nextUrl = new URL(res.headers.location, url).toString();
        res.resume();
        resolve(fetchJson(nextUrl, redirectDepth + 1));
        return;
      }
      let data = '';
      res.on('data', (chunk) => { data += chunk; });
      res.on('end', () => {
        if (res.statusCode >= 200 && res.statusCode < 300) {
          try { resolve(JSON.parse(data)); }
          catch (e) { reject(new Error(`JSON parse error: ${e.message}`)); }
        } else {
          reject(new Error(`HTTP ${res.statusCode}: ${data.slice(0, 200)}`));
        }
      });
    });
    req.on('error', reject);
    req.on('timeout', () => {
      req.destroy();
      reject(new Error('Request timeout'));
    });
  });
}

function toISODate(date) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

async function fetchDay(date) {
  const dateStr = toISODate(date);
  const url = `${API_URL}?currency=${CURRENCY}&market=DayAhead&date=${dateStr}&resolutionInMinutes=${RESOLUTION}&indexNames=${AREA}`;
  return fetchJson(url);
}

function parseEntries(response) {
  if (!response || !Array.isArray(response.multiIndexEntries)) return [];
  const entries = [];
  for (const entry of response.multiIndexEntries) {
    const start = new Date(entry.deliveryStart).getTime();
    const end = new Date(entry.deliveryEnd).getTime();
    const price = entry.entryPerArea && entry.entryPerArea[AREA];
    if (typeof price !== 'number') continue;
    entries.push({ start_time: start, end_time: end, price, area: AREA, currency: CURRENCY, resolution: RESOLUTION });
  }
  return entries;
}

function upsertPrices(entries) {
  if (!dbModule || !dbModule.db) return 0;
  const insert = dbModule.db.prepare(`
    INSERT INTO nordpool_prices (start_time, end_time, price, currency, resolution, area, fetched_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(start_time) DO UPDATE SET
      end_time = excluded.end_time,
      price = excluded.price,
      fetched_at = excluded.fetched_at
  `);
  const now = Date.now();
  let count = 0;
  for (const e of entries) {
    insert.run(e.start_time, e.end_time, e.price, e.currency, e.resolution, e.area, now);
    count++;
  }
  return count;
}

function pruneOldPrices() {
  if (!dbModule || !dbModule.db) return;
  // Keep 365 days of history so profit/cost calculators always have exact 15-min Nord Pool prices
  const cutoff = Date.now() - 365 * 24 * 60 * 60 * 1000;
  dbModule.db.exec(`DELETE FROM nordpool_prices WHERE start_time < ${cutoff}`);
}

function getHelsinkiClock() {
  const parts = {};
  for (const p of new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Europe/Helsinki',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(new Date())) {
    parts[p.type] = p.value;
  }
  const hour = parseInt(parts.hour, 10) || 0;
  const minute = parseInt(parts.minute, 10) || 0;
  return { hour, minute, minutesOfDay: hour * 60 + minute };
}

function hasTomorrowPricesInDb() {
  if (!dbModule || !dbModule.db) return false;
  const tomorrowStart = new Date();
  tomorrowStart.setHours(24, 0, 0, 0);
  const tomorrowEnd = new Date(tomorrowStart.getTime() + 24 * 3600_000);
  const rows = getPrices(tomorrowStart.getTime(), tomorrowEnd.getTime());
  return rows.length >= 88;
}

async function fetchDayFromSahkotinFallback(date) {
  const start = new Date(date.getFullYear(), date.getMonth(), date.getDate(), 0, 0, 0, 0);
  const end = new Date(start.getTime() + 24 * 3600_000);
  const url = `https://sahkotin.fi/prices?quarter&fix&start=${encodeURIComponent(start.toISOString())}&end=${encodeURIComponent(end.toISOString())}`;
  const res = await fetchJson(url);
  if (!res || !Array.isArray(res.prices)) return [];
  const entries = [];
  for (const item of res.prices) {
    const startTs = new Date(item.date).getTime();
    if (!isFinite(startTs) || typeof item.value !== 'number') continue;
    entries.push({
      start_time: startTs,
      end_time: startTs + RESOLUTION * 60_000,
      price: item.value, // EUR/MWh (VAT 0%)
      area: AREA,
      currency: CURRENCY,
      resolution: RESOLUTION,
    });
  }
  return entries;
}

async function fetchAndStore() {
  try {
    const hadTomorrowBefore = hasTomorrowPricesInDb();
    const today = new Date();
    const tomorrow = new Date(today);
    tomorrow.setDate(today.getDate() + 1);

    const todayResponse = await fetchDay(today);
    let tomorrowEntries = [];
    try {
      const tomorrowResponse = await fetchDay(tomorrow);
      tomorrowEntries = parseEntries(tomorrowResponse);
    } catch (err) {
      warn('Tomorrow Nord Pool fetch failed:', err.message);
    }

    // Automatic fallback to sahkotin.fi if Nord Pool returned empty/error during afternoon publication
    if (tomorrowEntries.length < 88) {
      const clock = getHelsinkiClock();
      if (clock.minutesOfDay >= 13 * 60 + 50) {
        try {
          const fb = await fetchDayFromSahkotinFallback(tomorrow);
          if (fb.length >= 88) {
            log(`Tomorrow prices fetched via sahkotin.fi fallback (${fb.length} slots)`);
            tomorrowEntries = fb;
          }
        } catch (fbErr) {
          warn('Tomorrow sahkotin.fi fallback failed:', fbErr.message);
        }
      }
    }

    const entries = [...parseEntries(todayResponse), ...tomorrowEntries];

    const inserted = upsertPrices(entries);
    pruneOldPrices();
    const hasTomorrowNow = hasTomorrowPricesInDb();
    log(`Stored ${inserted} price entries (tomorrow available: ${hasTomorrowNow})`);

    if (!hadTomorrowBefore && hasTomorrowNow && typeof onTomorrowPublishedCb === 'function') {
      log('⚡ Tomorrow 15-min spot prices just published — triggering optimizers immediately!');
      try {
        onTomorrowPublishedCb();
      } catch (cbErr) {
        warn('onTomorrowPublished callback error:', cbErr.message);
      }
    }
    return entries;
  } catch (err) {
    warn('Fetch failed:', err.message);
    throw err;
  }
}

function getPrices(from, to) {
  if (!dbModule || !dbModule.db) return [];
  const stmt = dbModule.db.prepare(`
    SELECT start_time, end_time, price, currency, resolution, area, fetched_at
    FROM nordpool_prices
    WHERE start_time >= ? AND start_time < ?
    ORDER BY start_time ASC
  `);
  return stmt.all(from, to).map((row) => ({
    start_time: Number(row.start_time),
    end_time: Number(row.end_time),
    price: Number(row.price),
    currency: row.currency,
    resolution: Number(row.resolution),
    area: row.area,
    fetched_at: Number(row.fetched_at),
  }));
}

function getCurrentPrice() {
  const now = Date.now();
  const prices = getPrices(now - 15 * 60 * 1000, now + 15 * 60 * 1000);
  for (const p of prices) {
    if (p.start_time <= now && p.end_time > now) return p;
  }
  return null;
}

function getStats(from, to) {
  const prices = getPrices(from, to).map(p => p.price);
  if (!prices.length) return null;
  return {
    min: Math.min(...prices),
    max: Math.max(...prices),
    avg: prices.reduce((a, b) => a + b, 0) / prices.length,
    count: prices.length,
  };
}

function findCheapestWindow(hours, from, to, priceModifierFn = null) {
  const prices = getPrices(from, to);
  const windowQuarters = hours * 4;
  if (!prices.length || prices.length < windowQuarters) return null;

  let best = null;
  let bestAvg = Infinity;
  for (let i = 0; i <= prices.length - windowQuarters; i++) {
    const slice = prices.slice(i, i + windowQuarters);
    const total = slice.reduce((sum, p) => sum + (priceModifierFn ? priceModifierFn(p) : p.price), 0);
    const avg = total / windowQuarters;
    if (avg < bestAvg) {
      bestAvg = avg;
      best = {
        start: slice[0].start_time,
        end: slice[slice.length - 1].end_time,
        avgPrice: avg,
        totalPrice: total,
        quarters: slice,
      };
    }
  }
  return best;
}

let onTomorrowPublishedCb = null;
let fastPollTimer = null;

function startScheduler(intervalMs = 60 * 60 * 1000, onTomorrowPublished = null) {
  onTomorrowPublishedCb = onTomorrowPublished;
  fetchAndStore().catch(() => {});

  // Smart fast-poller: Nord Pool publishes next-day FI 15-min prices around 13:45-13:55 EET.
  // Poll every 2 minutes between 13:42 and 14:40 (and every 10 min until 18:00) until tomorrow lands!
  if (fastPollTimer) clearInterval(fastPollTimer);
  let lastFastAttemptMs = 0;
  fastPollTimer = setInterval(() => {
    const clock = getHelsinkiClock();
    const now = Date.now();
    if (hasTomorrowPricesInDb()) return;

    const inBurstWindow = clock.minutesOfDay >= 13 * 60 + 42 && clock.minutesOfDay <= 14 * 60 + 5;
    const inPrimaryWindow = clock.minutesOfDay > 14 * 60 + 5 && clock.minutesOfDay <= 14 * 60 + 40;
    const inRetryWindow = clock.minutesOfDay > 14 * 60 + 40 && clock.minutesOfDay <= 18 * 60;
    const minIntervalMs = inBurstWindow ? 60_000 : inPrimaryWindow ? 2 * 60_000 : inRetryWindow ? 10 * 60_000 : null;

    if (minIntervalMs !== null && now - lastFastAttemptMs >= minIntervalMs) {
      lastFastAttemptMs = now;
      log(`Fast-polling for tomorrow's prices (${String(clock.hour).padStart(2, '0')}:${String(clock.minute).padStart(2, '0')} EET)...`);
      fetchAndStore().catch(() => {});
    }
  }, 60_000);

  return setInterval(() => fetchAndStore().catch(() => {}), intervalMs);
}

module.exports = {
  setDb,
  fetchAndStore,
  getPrices,
  getCurrentPrice,
  getStats,
  findCheapestWindow,
  hasTomorrowPricesInDb,
  startScheduler,
};
