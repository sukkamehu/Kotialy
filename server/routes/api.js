const express = require('express');
const router = express.Router();

const {
  getFullState,
  getState,
  getTopicHistory,
  getMultiTopicHistory,
  getDailyCosts,
  getDailyCost,
  getMonthlySummaries,
  getCostSettings,
  updateCostSetting,
  getApcLogs,
  getCompressorAnalytics,
  savePushSubscription,
  deletePushSubscription,
  getNotificationSettings,
  updateNotificationSetting,
  getNotificationHistory,
  getSaunaSessions,
  getSaunaStats,
  updateApcSetting,
  getApcSettings,
  insertApcLog,
  getHerrforsReadings,
  getVictronDailyProfits,
} = require('../db');
const notificationService = require('../notification-service');
const { TOPICS, CHART_TOPICS, enrichState } = require('../topics');
const mqttClient = require('../mqtt-client');
const zigbeeClient = require('../zigbee-client');
const rtl433Client = require('../rtl433-client');
const nordpoolClient = require('../nordpool-client');
const windPriceForecast = require('../wind-price-forecast');
const weatherClient = require('../weather-client');
const costCalculator = require('../cost-calculator');
const apcService = require('../apc-service');
const cameraService = require('../camera-service');
const s3Service = require('../s3-service');
const herrforsClient = require('../herrfors-client');
const outdoorLightsDriver = require('../devices/outdoor-lights-driver');
const tuyaService = require('../devices/tuya-service');
const sterilizationService = require('../services/sterilization-service');
const satelliteService = require('../satellite-service');


const {
  isLocalIp,
  isFromInternet,
  getClientIp,
  generateToken,
  verifyToken,
  requireAuthOrLan,
  requireAdmin,
  checkCredentials,
  AUTH_USERNAME,
  AUTH_TOKEN_DAYS,
} = require('../auth');

// Brute-force protection for login attempts
const loginAttempts = new Map(); // ip -> { count, lockedUntil }

function checkLoginRateLimit(ip) {
  const now = Date.now();
  const entry = loginAttempts.get(ip);
  if (entry && entry.lockedUntil > now) {
    const minutesLeft = Math.ceil((entry.lockedUntil - now) / 60000);
    return `Liian monta virheellistä kirjautumisyritystä. Yritä uudelleen ${minutesLeft} minuutin kuluttua.`;
  }
  return null;
}

function recordLoginAttempt(ip, success) {
  const now = Date.now();
  if (success) {
    loginAttempts.delete(ip);
    return;
  }
  const entry = loginAttempts.get(ip) || { count: 0, lockedUntil: 0 };
  entry.count += 1;
  if (entry.count >= 5) {
    entry.lockedUntil = now + 15 * 60 * 1000; // Lock for 15 minutes
    console.warn(`[AUTH] IP ${ip} lukittu 15 minuutiksi toistuvien virheellisten kirjautumisten vuoksi.`);
  }
  loginAttempts.set(ip, entry);
}

/**
 * GET /api/auth/status
 * Check if the caller is in LAN or authenticated with a valid token.
 */
router.get('/auth/status', (req, res) => {
  const ip = getClientIp(req);
  const fromWan = isFromInternet(req);
  const isLocal = !fromWan && isLocalIp(ip);

  let authenticated = false;
  let username = null;
  let role = 'viewer';

  if (isLocal) {
    authenticated = true;
    username = 'lan_user';
    role = 'admin';
  } else {
    const authHeader = req.headers['authorization'];
    let token = null;
    if (authHeader && authHeader.startsWith('Bearer ')) {
      token = authHeader.slice(7).trim();
    } else if (req.query && req.query.token) {
      token = String(req.query.token).trim();
    }
    const valid = verifyToken(token);
    if (valid) {
      authenticated = true;
      username = valid.u;
      role = valid.role || 'admin';
    }
  }

  res.json({
    isLocal,
    authenticated,
    username,
    role,
    clientIp: ip,
  });
});

/**
 * POST /api/auth/login
 * Body: { username, password }
 */
router.post('/auth/login', express.json(), async (req, res) => {
  const ip = getClientIp(req);
  const lockMsg = checkLoginRateLimit(ip);
  if (lockMsg) {
    return res.status(429).json({ error: lockMsg });
  }

  const { username, password } = req.body || {};

  if (!username || !password) {
    return res.status(400).json({ error: 'Käyttäjätunnus ja salasana vaaditaan' });
  }

  const credCheck = checkCredentials(username, password);
  if (!credCheck || !credCheck.valid) {
    recordLoginAttempt(ip, false);
    await new Promise((r) => setTimeout(r, 600)); // Delay against timing attacks
    return res.status(401).json({ error: 'Virheellinen käyttäjätunnus tai salasana' });
  }

  recordLoginAttempt(ip, true);
  const token = generateToken(credCheck.username, credCheck.role);
  const expiresAt = Date.now() + AUTH_TOKEN_DAYS * 24 * 60 * 60 * 1000;
  const fromWan = isFromInternet(req);

  res.json({
    ok: true,
    token,
    expiresAt,
    username: credCheck.username,
    role: credCheck.role,
    isLocal: !fromWan && isLocalIp(ip),
  });
});

/**
 * POST /api/auth/logout
 */
router.post('/auth/logout', (req, res) => {
  res.json({ ok: true });
});

/**
 * GET /api/satellites/image/:feedId
 * Proxy and cache satellite/radar images (public meteorological data from EUMETSAT & FMI).
 * Publicly accessible to allow <img> tags and new-tab views without auth issues on WAN.
 */
router.get('/satellites/image/:feedId', async (req, res) => {
  const { feedId } = req.params;
  const image = await satelliteService.fetchAndCacheImage(feedId);

  if (!image || !image.data) {
    return res.status(502).json({ error: 'Failed to fetch satellite image' });
  }

  res.setHeader('Content-Type', image.contentType || 'image/png');
  res.setHeader('Cache-Control', 'public, max-age=180');
  res.setHeader('X-Kotialy-Image-Age-Seconds', Math.round((Date.now() - image.ts) / 1000));
  res.send(image.data);
});

// Apply authentication middleware to all subsequent API routes
router.use(requireAuthOrLan);

/**
 * GET /api/state
 * Returns the full current state snapshot.
 */
router.get('/state', (req, res) => {
  res.json({
    state: enrichState(getFullState()),
    mqtt: {
      connected: mqttClient.isConnected(),
      lastReceivedAt: mqttClient.getLastReceivedAt(),
    },
    ts: Date.now(),
  });
});

/**
 * GET /api/history?topic=main/Outside_Temp&hours=24
 * GET /api/history?topic=main/Outside_Temp&from=<ms>&to=<ms>
 */
router.get('/history', (req, res) => {
  const { topic, hours, from, to } = req.query;

  if (!topic) {
    return res.status(400).json({ error: 'topic is required' });
  }

  const now = Date.now();
  const fromMs = from ? parseInt(from) : now - (parseFloat(hours || 24) * 3600 * 1000);
  const toMs = to ? parseInt(to) : now;

  const rows = getTopicHistory(topic, fromMs, toMs);
  res.json({ topic, data: rows, count: rows.length });
});

/**
 * GET /api/history/multi?topics=main/Outside_Temp,main/DHW_Temp&hours=24
 */
router.get('/history/multi', (req, res) => {
  const { topics, hours, from, to } = req.query;

  if (!topics) {
    return res.status(400).json({ error: 'topics is required (comma-separated)' });
  }

  const topicsArray = topics.split(',').map((t) => t.trim());
  const now = Date.now();
  const fromMs = from ? parseInt(from) : now - (parseFloat(hours || 24) * 3600 * 1000);
  const toMs = to ? parseInt(to) : now;

  const rows = getMultiTopicHistory(topicsArray, fromMs, toMs);

  // Group by topic
  const grouped = {};
  for (const row of rows) {
    if (!grouped[row.topic]) grouped[row.topic] = [];
    grouped[row.topic].push({ value: row.value, recorded_at: row.recorded_at });
  }

  res.json({ topics: topicsArray, data: grouped, from: fromMs, to: toMs });
});

/**
 * GET /api/topics
 * Returns all known topics with metadata and chart-able list.
 */
router.get('/topics', (req, res) => {
  res.json({ topics: TOPICS, chartTopics: CHART_TOPICS });
});

/**
 * POST /api/command
 * Publish a command to Heishamon.
 * Body: { setTopic: 'commands/SetForceDHW', value: 1 }
 */
router.post('/command', requireAdmin, express.json(), async (req, res) => {
  const { setTopic, value } = req.body;

  if (!setTopic || value === undefined) {
    return res.status(400).json({ error: 'setTopic and value are required' });
  }

  // Validate against allowed writable topics
  const writable = Object.values(TOPICS).filter((t) => t.writable && t.setTopic);
  const meta = writable.find((t) => t.setTopic === setTopic);

  if (!meta) {
    return res.status(403).json({
      error: 'Topic not writable',
      allowed: writable.map((t) => t.setTopic),
    });
  }

  let finalVal = value;

  if (setTopic.includes('lattialampopumppu') || setTopic.includes('sulanapito')) {
    // Sonoff / Tasmota relay commands (ON / OFF)
    if (typeof value === 'string') {
      const up = value.toUpperCase();
      finalVal = (up === 'ON' || up === '1' || up === 'TRUE') ? 'ON' : 'OFF';
    } else {
      finalVal = (value === 1 || value === true) ? 'ON' : 'OFF';
    }
  } else if (meta.type === 'enum' || meta.type === 'number') {
    // Panasonic Heishamon commands require numeric values (e.g. 0, 1, 2, 3)
    const num = Number(value);
    if (!Number.isFinite(num)) {
      return res.status(400).json({ error: 'value must be a valid number or enum key' });
    }
    if (meta.min !== undefined && num < meta.min) {
      return res.status(400).json({ error: `value below minimum (${meta.min})` });
    }
    if (meta.max !== undefined && num > meta.max) {
      return res.status(400).json({ error: `value above maximum (${meta.max})` });
    }
    finalVal = Math.round(num);
    if (meta.type === 'number' && meta.step && meta.step < 1) {
      finalVal = num;
    }
  }

  try {
    if (setTopic === 'commands/SetZ1HeatRequestTemperature') {
      const dbModule = require('../db');
      const apcSettings = dbModule.getApcSettings();
      if (apcSettings.enabled) {
        dbModule.updateApcSetting('base_z1_shift', finalVal);
        apcService.evaluate();
        return res.json({ ok: true, setTopic, value: finalVal, isApcBase: true });
      }
    }

    if (setTopic === 'lattialampopumppu/cmnd/POWER' || setTopic === 'cmnd/lattialampopumppu/POWER') {
      const floorPumpDriver = require('../devices/floor-pump-driver');
      const stateStr = (finalVal === 'ON' || finalVal === 1) ? 'ON' : 'OFF';
      await floorPumpDriver.setManualOverride(stateStr, 0); // Indefinite manual override until cancelled
      return res.json({ ok: true, setTopic, value: stateStr });
    }

    if (setTopic === 'sulanapito/cmnd/POWER' || setTopic === 'cmnd/sulanapito/POWER') {
      const defrostCableDriver = require('../devices/defrost-cable-driver');
      const stateStr = (finalVal === 'ON' || finalVal === 1) ? 'ON' : 'OFF';
      await defrostCableDriver.setManualOverride(stateStr, 0); // Indefinite manual override until cancelled
      return res.json({ ok: true, setTopic, value: stateStr });
    }

    mqttClient.publish(setTopic, finalVal);
    res.json({ ok: true, setTopic, value: finalVal });
  } catch (err) {
    res.status(503).json({ error: err.message });
  }
});

// ─── Nordpool Routes ─────────────────────────────────────────────────────────

/**
 * GET /api/nordpool/prices?from=<ms>&to=<ms>
 * Returns 15-minute FI day-ahead prices in the requested window.
 */
router.get('/nordpool/prices', (req, res) => {
  const now = Date.now();
  const from = req.query.from ? parseInt(req.query.from) : now - 12 * 60 * 60 * 1000;
  const to   = req.query.to   ? parseInt(req.query.to)   : now + 48 * 60 * 60 * 1000;
  const prices = nordpoolClient.getPrices(from, to);
  res.json({ area: 'FI', currency: 'EUR', resolution: 15, prices, count: prices.length });
});

/**
 * GET /api/nordpool/current
 * Returns the current 15-minute price.
 */
router.get('/nordpool/current', (req, res) => {
  const price = nordpoolClient.getCurrentPrice();
  res.json(price || { area: 'FI', price: null, message: 'No current price available' });
});

/**
 * GET /api/nordpool/stats
 * Returns min/max/avg for today.
 */
router.get('/nordpool/stats', (req, res) => {
  const now = new Date();
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const end   = start + 24 * 60 * 60 * 1000;
  const stats = nordpoolClient.getStats(start, end);
  res.json(stats || { min: null, max: null, avg: null, count: 0 });
});

/**
 * GET /api/nordpool/cheapest?hours=3
 * Returns the cheapest continuous N-hour window from now onward.
 */
router.get('/nordpool/cheapest', (req, res) => {
  const hours = Math.max(1, Math.min(24, parseInt(req.query.hours || 3)));
  const now = Date.now();
  const to  = now + 24 * 60 * 60 * 1000;
  const window = nordpoolClient.findCheapestWindow(hours, now, to);
  res.json(window || { message: 'Not enough data' });
});

/**
 * GET /api/electricity/wind-forecast
 * Returns 5-region FI 100m wind corridor forecast & wind-driven electricity price forecast (past 48h + next 5 days).
 */
router.get('/electricity/wind-forecast', async (req, res) => {
  try {
    const data = await windPriceForecast.getForecast();
    res.json(data);
  } catch (err) {
    res.status(502).json({ error: 'Tuuliennusteen haku epäonnistui', details: err.message });
  }
});

/**
 * GET /api/savings/summary
 * Unified Kotiäly savings overview: VILP heating + DHW tank + Victron battery arbitrage
 * using actual realized electricity prices (spot + transfer + electricity tax 2.83 snt/kWh).
 */
router.get('/savings/summary', (req, res) => {
  try {
    const { db: rawDb } = require('../db');
    const ELECTRICITY_TAX_CENTS = 2.8275; // Finnish electricity tax class I incl. VAT 25.5%

    const computePeriod = (daysBack) => {
      const dateFilter = daysBack
        ? `date >= date('now', 'localtime', '-${daysBack} days')`
        : '1=1';

      const dc = rawDb
        .prepare(
          `SELECT
            COUNT(*) as days,
            MIN(date) as from_date,
            MAX(date) as to_date,
            COALESCE(SUM(heat_consumption_kwh), 0) as heat_in,
            COALESCE(SUM(heat_production_kwh), 0) as heat_out,
            COALESCE(SUM(dhw_consumption_kwh), 0) as dhw_in,
            COALESCE(SUM(dhw_production_kwh), 0) as dhw_out,
            COALESCE(SUM(total_consumption_kwh), 0) as tot_in,
            COALESCE(SUM(spot_cost_eur), 0) as spot_eur,
            COALESCE(SUM(transfer_cost_eur), 0) as transfer_eur,
            COALESCE(SUM(total_cost_eur), 0) as tot_eur
          FROM daily_costs
          WHERE total_consumption_kwh > 0 AND ${dateFilter}`
        )
        .get();

      const realizedNoTaxCents = dc.tot_in > 0 ? (dc.tot_eur / dc.tot_in) * 100 : 12.3;
      const realizedInclTaxCents = realizedNoTaxCents + ELECTRICITY_TAX_CENTS;
      const priceEurPerKwh = realizedInclTaxCents / 100;

      const heatSavedKwh = Math.max(0, dc.heat_out - dc.heat_in);
      const dhwSavedKwh = Math.max(0, dc.dhw_out - dc.dhw_in);
      const heatSavedEur = heatSavedKwh * priceEurPerKwh;
      const dhwSavedEur = dhwSavedKwh * priceEurPerKwh;

      let bat = { days: 0, net_eur: 0, net_wear_eur: 0, dis_kwh: 0, cycles: 0 };
      try {
        bat =
          rawDb
            .prepare(
              `SELECT
                COUNT(*) as days,
                COALESCE(SUM(net_profit_eur), 0) as net_eur,
                COALESCE(SUM(net_profit_after_wear_eur), 0) as net_wear_eur,
                COALESCE(SUM(self_consume_kwh), 0) as dis_kwh,
                COALESCE(SUM(cycles), 0) as cycles
              FROM victron_daily_profit
              WHERE ${dateFilter}`
            )
            .get() || bat;
      } catch {}

      const totalSavedEur = heatSavedEur + dhwSavedEur + (bat.net_eur || 0);
      const annualScale = dc.days >= 7 ? 365 / dc.days : 0;
      const batActiveDays = Math.max(1, bat.days || 0);
      const annualizedHeatEur = dc.days >= 7 ? heatSavedEur * annualScale : 0;
      const annualizedDhwEur = dc.days >= 7 ? dhwSavedEur * annualScale : 0;
      const annualizedBatEur = bat.days >= 3 ? (bat.net_eur / batActiveDays) * 365 : 0;

      return {
        days: dc.days,
        fromDate: dc.from_date,
        toDate: dc.to_date,
        realizedPriceCentsKwh: +realizedInclTaxCents.toFixed(2),
        realizedSpotTransferCentsKwh: +realizedNoTaxCents.toFixed(2),
        heat: {
          consumptionKwh: +dc.heat_in.toFixed(1),
          productionKwh: +dc.heat_out.toFixed(1),
          savedKwh: +heatSavedKwh.toFixed(1),
          cop: dc.heat_in > 0 ? +(dc.heat_out / dc.heat_in).toFixed(2) : null,
          savedEur: +heatSavedEur.toFixed(2),
          annualizedEur: Math.round(annualizedHeatEur),
        },
        dhw: {
          consumptionKwh: +dc.dhw_in.toFixed(1),
          productionKwh: +dc.dhw_out.toFixed(1),
          savedKwh: +dhwSavedKwh.toFixed(1),
          cop: dc.dhw_in > 0 ? +(dc.dhw_out / dc.dhw_in).toFixed(2) : null,
          savedEur: +dhwSavedEur.toFixed(2),
          annualizedEur: Math.round(annualizedDhwEur),
          netInvestmentEur: 1150,
        },
        battery: {
          days: bat.days || 0,
          dischargedKwh: +(bat.dis_kwh || 0).toFixed(1),
          cycles: +(bat.cycles || 0).toFixed(2),
          netProfitEur: +(bat.net_eur || 0).toFixed(2),
          netAfterWearEur: +(bat.net_wear_eur || 0).toFixed(2),
          annualizedEur: Math.round(annualizedBatEur),
        },
        totalSavedEur: +totalSavedEur.toFixed(2),
        annualizedTotalEur: Math.round(annualizedHeatEur + annualizedDhwEur + annualizedBatEur),
      };
    };

    res.json({
      period30d: computePeriod(30),
      periodAll: computePeriod(null),
      updatedAt: Date.now(),
    });
  } catch (err) {
    res.status(500).json({ error: 'Säästöraportin laskenta epäonnistui', details: err.message });
  }
});

// ─── Weather Routes ──────────────────────────────────────────────────────────

/**
 * GET /api/weather/current
 */
router.get('/weather/current', (req, res) => {
  const current = weatherClient.getCurrent();
  res.json(current || { message: 'No weather data available' });
});

/**
 * GET /api/weather/forecast?hours=24
 */
router.get('/weather/forecast', (req, res) => {
  const hours = Math.max(1, Math.min(72, parseInt(req.query.hours || 24)));
  const now = Date.now();
  const rows = weatherClient.getForecast(now, now + hours * 60 * 60 * 1000);
  res.json({ hours, count: rows.length, forecast: rows });
});

/**
 * GET /api/weather/daily
 */
router.get('/weather/daily', (req, res) => {
  res.json({ days: weatherClient.getDailySummary() });
});

// ─── Zigbee Routes ────────────────────────────────────────────────────────────

/**
 * GET /api/zigbee/devices
 * Returns the discovered Zigbee device registry with their latest state values.
 */
router.get('/zigbee/devices', (req, res) => {
  // getDeviceRegistry() already attaches each device's properties + availability
  const devices = zigbeeClient.getDeviceRegistry();

  res.json({
    devices,
    count: Object.keys(devices).length,
    zigbeeConnected: zigbeeClient.isConnected(),
    ts: Date.now(),
  });
});

/**
 * GET /api/zigbee/history?device=living_room&property=temperature&hours=24
 */
router.get('/zigbee/history', (req, res) => {
  const { device, property, hours, from, to } = req.query;
  if (!device || !property) {
    return res.status(400).json({ error: 'device and property are required' });
  }

  const topic = `zigbee/${device}/${property}`;
  const now = Date.now();
  const fromMs = from ? parseInt(from) : now - (parseFloat(hours || 24) * 3600 * 1000);
  const toMs   = to ? parseInt(to) : now;

  const rows = getTopicHistory(topic, fromMs, toMs);
  res.json({ device, property, topic, data: rows, count: rows.length });
});

/**
 * GET /api/zigbee/state
 * Raw Zigbee state dump — all zigbee/* topics from DB.
 */
router.get('/zigbee/state', (req, res) => {
  const fullState = getFullState();
  const zigbeeState = {};
  for (const [topic, data] of Object.entries(fullState)) {
    if (topic.startsWith('zigbee/')) {
      zigbeeState[topic] = data;
    }
  }
  res.json({ state: zigbeeState, count: Object.keys(zigbeeState).length });
});

// ─── RTL_433 RF Receiver Routes ─────────────────────────────────────────────

/**
 * GET /api/rtl433/status
 */
router.get('/rtl433/status', (req, res) => {
  res.json(rtl433Client.getStatus());
});

/**
 * POST /api/rtl433/lock
 * Lock or unlock discovery of new unknown 433 MHz sensors.
 * Body: { locked: boolean }
 */
router.post('/rtl433/lock', requireAuthOrLan, (req, res) => {
  const locked = req.body?.locked !== undefined ? Boolean(req.body.locked) : true;
  const status = rtl433Client.setDiscoveryLock(locked);
  res.json({ ok: true, status });
});

/**
 * GET /api/rtl433/devices
 * Returns all discovered 433 MHz devices with telemetry and aliases.
 */
router.get('/rtl433/devices', (req, res) => {
  const devices = rtl433Client.getDevices();
  res.json({
    devices,
    count: devices.length,
    status: rtl433Client.getStatus(),
    ts: Date.now(),
  });
});

/**
 * POST /api/rtl433/devices/:id/alias
 * Update custom friendly name, location, or flags.
 */
router.post('/rtl433/devices/:id/alias', requireAuthOrLan, (req, res) => {
  const { id } = req.params;
  const { custom_name, category, location, is_outdoor, is_ignored } = req.body;

  const updated = rtl433Client.updateAlias(id, {
    custom_name: custom_name !== undefined ? (custom_name ? custom_name.trim() : null) : undefined,
    category,
    location: location !== undefined ? (location ? location.trim() : null) : undefined,
    is_outdoor: is_outdoor !== undefined ? Boolean(is_outdoor) : undefined,
    is_ignored: is_ignored !== undefined ? Boolean(is_ignored) : undefined,
  });

  if (!updated) {
    return res.status(404).json({ error: 'Device not found' });
  }

  res.json({ ok: true, device: updated });
});

/**
 * DELETE /api/rtl433/devices/:id
 * Blacklists device, purges state and history, and drops future incoming packets.
 */
router.delete('/rtl433/devices/:id', requireAuthOrLan, (req, res) => {
  const { id } = req.params;
  rtl433Client.deleteDevice(id);
  res.json({ ok: true, id, message: 'Laite poistettu ja asetettu estolistalle (blacklisted)' });
});

/**
 * POST /api/rtl433/devices/:id/restore
 * Removes device from blacklist and resumes RF packet processing.
 */
router.post('/rtl433/devices/:id/restore', requireAuthOrLan, (req, res) => {
  const { id } = req.params;
  const dev = rtl433Client.unblacklistDevice(id);
  res.json({ ok: true, id, device: dev, message: 'Laite palautettu kuunteluun' });
});

/**
 * DELETE /api/rtl433/devices/:id/permanent
 * Permanently removes device row from SQLite.
 */
router.delete('/rtl433/devices/:id/permanent', requireAuthOrLan, (req, res) => {
  const { id } = req.params;
  rtl433Client.purgeDevice(id);
  res.json({ ok: true, id, message: 'Laite poistettu pysyvästi tietokannasta' });
});

/**
 * GET /api/rtl433/blacklist
 * Returns all currently blacklisted/ignored devices.
 */
router.get('/rtl433/blacklist', (req, res) => {
  const all = rtl433Client.getDevices();
  const blacklisted = all.filter((d) => d.isIgnored);
  res.json({
    devices: blacklisted,
    count: blacklisted.length,
    ts: Date.now(),
  });
});

/**
 * GET /api/rtl433/history?device=nexus_th_135&property=temperature&hours=24
 */
router.get('/rtl433/history', (req, res) => {
  const { device, property, hours, from, to } = req.query;
  if (!device || !property) {
    return res.status(400).json({ error: 'device and property are required' });
  }

  const topic = `rtl433/${device}/${property}`;
  const now = Date.now();
  const fromMs = from ? parseInt(from) : now - (parseFloat(hours || 24) * 3600 * 1000);
  const toMs   = to ? parseInt(to) : now;

  const rows = getTopicHistory(topic, fromMs, toMs);
  res.json({ device, property, topic, data: rows, count: rows.length });
});

// ─── Multi-Sensor Outdoor Temperature Consensus Route ────────────────────────

/**
 * GET /api/outdoor/consensus
 * Returns heatpump outdoor temp alongside all 433 MHz outdoor sensors and consensus average.
 */
router.get('/outdoor/consensus', (req, res) => {
  const hpTempState = getState('main/Outside_Temp');
  const hpPipeState = getState('main/Outside_Pipe_Temp');
  const hpDefrost = getState('main/Defrosting_State');
  const hpBaseHeater = getState('main/Base_Pan_Heater');

  const hpTemp = hpTempState ? parseFloat(hpTempState.value) : null;
  const hpPipeTemp = hpPipeState ? parseFloat(hpPipeState.value) : null;

  const now = Date.now();
  const SENSOR_STALE_TIMEOUT_MS = 30 * 60 * 1000; // 30 minutes max age for consensus

  const allDevices = rtl433Client.getDevices() || [];

  // Active devices with readings
  const activeDevices = allDevices.filter(
    (d) => !d.isIgnored && typeof d.properties?.temperature === 'number'
  );

  // Explicitly marked outdoor sensors with staleness check
  const outdoorSensorsRaw = activeDevices.filter((d) => Boolean(d.isOutdoor));
  const outdoorSensors = outdoorSensorsRaw.map((d) => {
    const ageMs = d.lastSeen ? now - d.lastSeen : Infinity;
    const isStale = ageMs > SENSOR_STALE_TIMEOUT_MS;
    return {
      ...d,
      isStale,
      isOnline: !isStale,
      ageMinutes: d.lastSeen ? Math.round(ageMs / 60000) : null,
      ageSeconds: d.lastSeen ? Math.round(ageMs / 1000) : null,
    };
  });

  // Only FRESH outdoor sensors contribute to consensus (median & average)
  const freshOutdoorSensors = outdoorSensors.filter((d) => !d.isStale);
  const staleCount = outdoorSensors.filter((d) => d.isStale).length;

  // Candidate sensors (not marked outdoor, but fresh)
  const candidateSensors = activeDevices
    .filter((d) => !d.isOutdoor && d.lastSeen && (now - d.lastSeen) <= SENSOR_STALE_TIMEOUT_MS)
    .map((d) => ({
      ...d,
      isOnline: true,
      ageMinutes: Math.round((now - d.lastSeen) / 60000),
    }));

  const outdoorTemps = freshOutdoorSensors.map((d) => d.properties.temperature);
  const outdoorHumids = freshOutdoorSensors
    .map((d) => d.properties.humidity)
    .filter((h) => typeof h === 'number');

  // Sorted temps for robust median calculation
  const sortedTemps = [...outdoorTemps].sort((a, b) => a - b);
  const mid = Math.floor(sortedTemps.length / 2);
  const medianTemp = sortedTemps.length === 0
    ? null
    : sortedTemps.length % 2 !== 0
      ? Math.round(sortedTemps[mid] * 10) / 10
      : Math.round(((sortedTemps[mid - 1] + sortedTemps[mid]) / 2) * 10) / 10;

  const avgTemp = outdoorTemps.length > 0
    ? Math.round((outdoorTemps.reduce((a, b) => a + b, 0) / outdoorTemps.length) * 10) / 10
    : null;

  // Trimmed mean (exclude min and max if >= 4 sensors)
  let trimmedAvgTemp = avgTemp;
  if (sortedTemps.length >= 4) {
    const trimmed = sortedTemps.slice(1, -1);
    trimmedAvgTemp = Math.round((trimmed.reduce((a, b) => a + b, 0) / trimmed.length) * 10) / 10;
  }

  // Sorted humidity for median calculation
  const sortedHumids = [...outdoorHumids].sort((a, b) => a - b);
  const midH = Math.floor(sortedHumids.length / 2);
  const medianHumidity = sortedHumids.length === 0
    ? null
    : sortedHumids.length % 2 !== 0
      ? Math.round(sortedHumids[midH])
      : Math.round((sortedHumids[midH - 1] + sortedHumids[midH]) / 2);

  const avgHumidity = outdoorHumids.length > 0
    ? Math.round(outdoorHumids.reduce((a, b) => a + b, 0) / outdoorHumids.length)
    : null;

  // Best consensus: median is preferred because it rejects sunlight/draft spikes
  const consensusTemp = medianTemp !== null ? medianTemp : avgTemp;
  const consensusHumidity = medianHumidity !== null ? medianHumidity : avgHumidity;

  const deltaToHeatpump = (consensusTemp !== null && hpTemp !== null)
    ? Math.round((consensusTemp - hpTemp) * 10) / 10
    : null;

  res.json({
    heatpump: {
      temperature: hpTemp,
      pipeTemperature: hpPipeTemp,
      isDefrosting: hpDefrost?.value === '1',
      isBaseHeater: hpBaseHeater?.value === '1',
      updatedAt: hpTempState?.updated_at || null,
    },
    outdoorSensors,
    freshCount: freshOutdoorSensors.length,
    staleCount,
    candidateSensors,
    consensus: {
      temperature: consensusTemp,
      median: medianTemp,
      average: avgTemp,
      trimmedAverage: trimmedAvgTemp,
      humidity: consensusHumidity,
      medianHumidity,
      averageHumidity: avgHumidity,
      sensorCount: freshOutdoorSensors.length,
      totalTaggedCount: outdoorSensors.length,
      deltaToHeatpump,
      minTemp: outdoorTemps.length ? Math.min(...outdoorTemps) : null,
      maxTemp: outdoorTemps.length ? Math.max(...outdoorTemps) : null,
    },
    ts: now,
  });
});

// ─── Weather Satellite & SDR Experimental Routes ─────────────────────────────

/**
 * GET /api/satellites/passes?hours=48
 * Returns upcoming satellite passes for NOAA and Meteor satellites.
 */
router.get('/satellites/passes', (req, res) => {
  const hours = parseFloat(req.query.hours || 48);
  const passes = satelliteService.calculatePasses(hours);
  const currentOverhead = satelliteService.getCurrentOverheadPass();

  res.json({
    observer: satelliteService.OBSERVER_CONFIG,
    passes,
    currentOverhead,
    count: passes.length,
    ts: Date.now(),
  });
});

/**
 * GET /api/satellites/status
 * Returns satellite module metadata, active overhead pass, next pass, and catalog.
 */
router.get('/satellites/status', (req, res) => {
  const passes = satelliteService.calculatePasses(24);
  const currentOverhead = satelliteService.getCurrentOverheadPass();
  const nextPass = passes.find((p) => p.aos > Date.now()) || null;

  res.json({
    observer: satelliteService.OBSERVER_CONFIG,
    catalog: satelliteService.SATELLITE_CATALOG,
    currentOverhead,
    nextPass,
    feeds: satelliteService.SATELLITE_IMAGE_FEEDS,
    ts: Date.now(),
  });
});

/**
 * GET /api/satellites/imagery
 * Returns metadata for available satellite and radar feeds.
 */
router.get('/satellites/imagery', (req, res) => {
  res.json({
    feeds: satelliteService.SATELLITE_IMAGE_FEEDS,
    ts: Date.now(),
  });
});


/**
 * POST /api/satellites/refresh-tles
 */
router.post('/satellites/refresh-tles', requireAuthOrLan, async (req, res) => {
  await satelliteService.refreshTlesFromCelestrak();
  const passes = satelliteService.calculatePasses(24);
  res.json({ ok: true, passesCount: passes.length, ts: Date.now() });
});

// ─── Daily Energy Costs Routes ───────────────────────────────────────────────

/**
 * GET /api/costs/daily?days=30&from=YYYY-MM-DD&to=YYYY-MM-DD&month=YYYY-MM
 * Returns daily aggregated costs and consumption history.
 */
router.get('/costs/daily', (req, res) => {
  const { from, to, days, month } = req.query;

  // Make sure today is up to date
  const todayStr = costCalculator.toLocalDateStr(new Date());
  costCalculator.calculateDay(todayStr);

  let rows;
  if (month && /^\d{4}-\d{2}$/.test(month)) {
    const startDate = `${month}-01`;
    const endDate = `${month}-31`;
    rows = getDailyCosts(startDate, endDate);
  } else if (days === 'all') {
    rows = getDailyCosts(null, null, 'all');
  } else {
    const limit = days ? parseInt(days) : 30;
    rows = getDailyCosts(from, to, limit);
  }

  res.json({
    costs: rows,
    count: rows.length,
    ts: Date.now(),
  });
});

/**
 * GET /api/costs/months
 * Returns monthly summarized metrics for all recorded months.
 */
router.get('/costs/months', (req, res) => {
  const months = getMonthlySummaries ? getMonthlySummaries() : [];
  res.json({ months });
});

/**
 * GET /api/costs/summary
 * Returns KPI summary: today, yesterday, current month, settings.
 */
router.get('/costs/summary', (req, res) => {
  const summary = costCalculator.getCostSummary();
  res.json(summary);
});

/**
 * GET /api/costs/combined-savings
 * Returns unified whole-home savings (VILP + Victron ESS) with monthly series & 20-year ROI tracking.
 */
router.get('/costs/combined-savings', (req, res) => {
  try {
    res.json(costCalculator.getCombinedSavingsSummary());
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * POST /api/costs/combined-investment
 * Update total energy system investment (EUR) for whole-home payback & ROI tracking.
 */
router.post('/costs/combined-investment', requireAdmin, express.json(), (req, res) => {
  try {
    const summary = costCalculator.updateCombinedInvestment(req.body?.totalInvestmentEur);
    res.json({ ok: true, summary });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * GET /api/costs/settings
 * Returns current electricity pricing settings (margin, transfer fee, VAT).
 */
router.get('/costs/settings', (req, res) => {
  res.json({ settings: getCostSettings() });
});

/**
 * POST /api/costs/settings
 * Body: { margin_cents_kwh, transfer_mode, transfer_cents_kwh, transfer_day_cents_kwh, transfer_night_cents_kwh, fuse_size, monthly_base_fee_eur, vat_percent }
 */
router.post('/costs/settings', requireAdmin, express.json(), (req, res) => {
  const {
    margin_cents_kwh,
    transfer_mode,
    transfer_cents_kwh,
    transfer_day_cents_kwh,
    transfer_night_cents_kwh,
    fuse_size,
    monthly_base_fee_eur,
    vat_percent,
  } = req.body || {};

  if (margin_cents_kwh != null && !isNaN(parseFloat(margin_cents_kwh))) {
    updateCostSetting('margin_cents_kwh', parseFloat(margin_cents_kwh));
  }
  if (transfer_mode != null) {
    updateCostSetting('transfer_mode', transfer_mode === 'day_night' ? 'day_night' : 'flat');
  }
  if (transfer_cents_kwh != null && !isNaN(parseFloat(transfer_cents_kwh))) {
    updateCostSetting('transfer_cents_kwh', parseFloat(transfer_cents_kwh));
  }
  if (transfer_day_cents_kwh != null && !isNaN(parseFloat(transfer_day_cents_kwh))) {
    updateCostSetting('transfer_day_cents_kwh', parseFloat(transfer_day_cents_kwh));
  }
  if (transfer_night_cents_kwh != null && !isNaN(parseFloat(transfer_night_cents_kwh))) {
    updateCostSetting('transfer_night_cents_kwh', parseFloat(transfer_night_cents_kwh));
  }
  if (fuse_size != null) {
    updateCostSetting('fuse_size', String(fuse_size));
  }
  if (monthly_base_fee_eur != null && !isNaN(parseFloat(monthly_base_fee_eur))) {
    updateCostSetting('monthly_base_fee_eur', parseFloat(monthly_base_fee_eur));
  }
  if (vat_percent != null && !isNaN(parseFloat(vat_percent))) {
    updateCostSetting('vat_percent', parseFloat(vat_percent));
  }

  // Recalculate recent history with new price settings
  costCalculator.recalculateRecentDays(30);

  // Trigger APC & Victron ESS optimizer evaluation with updated prices
  try {
    apcService.evaluate();
  } catch (err) {
    // ignore
  }
  try {
    victronEssOptimizer.evaluate();
  } catch (err) {
    // ignore
  }
  try {
    victronProfitCalculator.recalculateRecentDays(30);
  } catch (err) {
    // ignore
  }

  res.json({
    ok: true,
    settings: getCostSettings(),
  });
});

/**
 * POST /api/costs/recalculate
 * Body: { days: 30 }
 */
router.post('/costs/recalculate', requireAdmin, express.json(), (req, res) => {
  const days = req.body?.days ? parseInt(req.body.days) : 30;
  const results = costCalculator.recalculateRecentDays(days);
  res.json({
    ok: true,
    recalculatedCount: results.length,
    summary: costCalculator.getCostSummary(),
  });
});

// ─── APC (Auto Power & Price Controller) Endpoints ───────────────────────────

/**
 * GET /api/apc/status
 * Returns live status, active directive, device statuses, and computed plan.
 */
router.get('/apc/status', (req, res) => {
  res.json(apcService.getStatus());
});

/**
 * GET /api/apc/plan
 * Returns computed 24-36h quartile plan.
 */
router.get('/apc/plan', (req, res) => {
  res.json({
    plan: apcService.computedPlan,
    currentDirective: apcService.currentDirective,
  });
});

/**
 * POST /api/apc/settings
 * Body: { enabled, mode, buffer_boost_c, buffer_setback_c, dhw_target_c, dhw_min_c, cheap_threshold_cents, peak_threshold_cents, dhw_duration_hours }
 */
router.post('/apc/settings', requireAdmin, express.json(), async (req, res) => {
  try {
    const updated = await apcService.updateSettings(req.body || {});
    res.json({
      ok: true,
      status: updated,
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * POST /api/apc/override
 * Body: { duration_hours: 2, directive: 'NORMAL' | 'BOOST' | 'SETBACK' }
 * Pass duration_hours: 0 to cancel override.
 */
router.post('/apc/override', requireAdmin, express.json(), async (req, res) => {
  try {
    const { duration_hours = 2, directive = 'NORMAL' } = req.body || {};
    const updated = await apcService.setOverride(parseFloat(duration_hours), directive);
    res.json({
      ok: true,
      status: updated,
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * GET /api/apc/logs
 * Returns history of automated optimization events.
 */
router.get('/apc/logs', (req, res) => {
  const limit = req.query.limit ? parseInt(req.query.limit) : 50;
  res.json({
    logs: getApcLogs(limit),
  });
});

// ─── Floor Heating Pump (Sonoff) Specific Endpoints ─────────────────────────

/**
 * GET /api/apc/floor-pump/status
 */
router.get('/apc/floor-pump/status', (req, res) => {
  const floorPumpDriver = require('../devices/floor-pump-driver');
  res.json(floorPumpDriver.getStatus());
});

/**
 * POST /api/apc/floor-pump/override
 * Body: { state: 'ON' | 'OFF' | null, duration_hours: 0 | 1 | 2 | 4 | 8 }
 * Passing state: null or duration_hours: 0 with state: null clears manual override.
 */
router.post('/apc/floor-pump/override', requireAdmin, express.json(), async (req, res) => {
  try {
    const floorPumpDriver = require('../devices/floor-pump-driver');
    const { state, duration_hours = 0 } = req.body || {};

    if (state === null || state === undefined || state === 'AUTO' || state === 'auto') {
      const status = await floorPumpDriver.clearManualOverride();
      // Re-evaluate APC
      apcService.evaluate();
      return res.json({ ok: true, status });
    }

    const stateStr = (state === 'ON' || state === 1 || state === true) ? 'ON' : 'OFF';
    const status = await floorPumpDriver.setManualOverride(stateStr, parseFloat(duration_hours) || 0);
    return res.json({ ok: true, status });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * POST /api/apc/floor-pump/mode
 * Body: { mode: 'auto' | 'constant_on' | 'constant_off' }
 */
router.post('/apc/floor-pump/mode', requireAdmin, express.json(), async (req, res) => {
  try {
    const floorPumpDriver = require('../devices/floor-pump-driver');
    const { mode } = req.body || {};
    const status = await floorPumpDriver.setMode(mode);
    apcService.evaluate();
    res.json({ ok: true, status });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * POST /api/apc/floor-pump/settings
 * Body: { summer_cutoff_temp, anti_seize_enabled }
 */
router.post('/apc/floor-pump/settings', requireAdmin, express.json(), async (req, res) => {
  try {
    const { summer_cutoff_temp, anti_seize_enabled, summer_pulse_enabled } = req.body || {};
    const dbModule = require('../db');

    if (summer_cutoff_temp !== undefined && !isNaN(parseFloat(summer_cutoff_temp))) {
      dbModule.updateApcSetting('floor_pump_summer_cutoff_temp', parseFloat(summer_cutoff_temp));
    }
    if (anti_seize_enabled !== undefined) {
      dbModule.updateApcSetting('floor_pump_anti_seize_enabled', anti_seize_enabled ? '1' : '0');
    }
    if (summer_pulse_enabled !== undefined) {
      dbModule.updateApcSetting('floor_pump_summer_pulse_enabled', summer_pulse_enabled ? '1' : '0');
    }

    apcService.evaluate();
    const floorPumpDriver = require('../devices/floor-pump-driver');
    res.json({ ok: true, status: floorPumpDriver.getStatus() });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ─── Upstairs Circulation Pump (Tuya) Specific Endpoints ─────────────────────

/**
 * GET /api/apc/upstairs-pump/status (aliases: /api/apc/dhw-pump/status, /api/apc/lkv-pump/status)
 */
function handlePumpStatus(req, res) {
  const upstairsPumpDriver = require('../devices/upstairs-pump-driver');
  res.json(upstairsPumpDriver.getStatus());
}
router.get('/apc/upstairs-pump/status', handlePumpStatus);
router.get('/apc/dhw-pump/status', handlePumpStatus);
router.get('/apc/lkv-pump/status', handlePumpStatus);

/**
 * POST /api/apc/upstairs-pump/override
 * Body: { state: 'ON' | 'OFF' | null, duration_hours: 0.25 | 0.5 | 1 | 2 }
 */
async function handlePumpOverride(req, res) {
  try {
    const upstairsPumpDriver = require('../devices/upstairs-pump-driver');
    const { state, duration_hours = 0.5 } = req.body || {};

    let status;
    if (state === null || state === undefined || state === 'AUTO' || state === 'auto') {
      status = await upstairsPumpDriver.cancelManualOverride();
    } else {
      const stateStr = (state === 'ON' || state === 1 || state === true) ? 'ON' : 'OFF';
      status = await upstairsPumpDriver.setManualOverride(stateStr, parseFloat(duration_hours) || 0.5);
    }

    apcService.evaluate();
    res.json({ ok: true, status });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
}
router.post('/apc/upstairs-pump/override', requireAdmin, express.json(), handlePumpOverride);
router.post('/apc/dhw-pump/override', requireAdmin, express.json(), handlePumpOverride);
router.post('/apc/lkv-pump/override', requireAdmin, express.json(), handlePumpOverride);

/**
 * POST /api/apc/upstairs-pump/mode
 * Body: { mode: 'auto' | 'constant_on' | 'constant_off' }
 */
async function handlePumpMode(req, res) {
  try {
    const upstairsPumpDriver = require('../devices/upstairs-pump-driver');
    const { mode } = req.body || {};
    const status = await upstairsPumpDriver.setMode(mode);
    apcService.evaluate();
    res.json({ ok: true, status });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
}
router.post('/apc/upstairs-pump/mode', requireAdmin, express.json(), handlePumpMode);
router.post('/apc/dhw-pump/mode', requireAdmin, express.json(), handlePumpMode);
router.post('/apc/lkv-pump/mode', requireAdmin, express.json(), handlePumpMode);

/**
 * POST /api/apc/upstairs-pump/settings
 * Body: {
 *   night_start, night_end, cycle_on_minutes, cycle_off_minutes, min_tank_temp,
 *   anti_seize_enabled, price_setback_enabled, weekend_continuous,
 *   dhw_pause_enabled, post_dhw_prime_enabled,
 *   buffer_protect_enabled, buffer_protect_temp
 * }
 */
async function handlePumpSettings(req, res) {
  try {
    const {
      night_start,
      night_end,
      cycle_on_minutes,
      cycle_off_minutes,
      min_tank_temp,
      anti_seize_enabled,
      price_setback_enabled,
      weekend_continuous,
      dhw_pause_enabled,
      post_dhw_prime_enabled,
      buffer_protect_enabled,
      buffer_protect_temp,
      // legacy support
      target_temp,
      temp_hysteresis,
      summer_cutoff_temp,
    } = req.body || {};
    const dbModule = require('../db');

    if (night_start !== undefined && !isNaN(parseInt(night_start, 10))) {
      dbModule.updateApcSetting('dhw_pump_night_start', parseInt(night_start, 10));
    }
    if (night_end !== undefined && !isNaN(parseInt(night_end, 10))) {
      dbModule.updateApcSetting('dhw_pump_night_end', parseInt(night_end, 10));
    }
    if (cycle_on_minutes !== undefined && !isNaN(parseFloat(cycle_on_minutes))) {
      dbModule.updateApcSetting('dhw_pump_cycle_on_minutes', parseFloat(cycle_on_minutes));
    }
    if (cycle_off_minutes !== undefined && !isNaN(parseFloat(cycle_off_minutes))) {
      dbModule.updateApcSetting('dhw_pump_cycle_off_minutes', parseFloat(cycle_off_minutes));
    }
    if (min_tank_temp !== undefined && !isNaN(parseFloat(min_tank_temp))) {
      dbModule.updateApcSetting('dhw_pump_min_tank_temp', parseFloat(min_tank_temp));
    }
    if (anti_seize_enabled !== undefined) {
      const val = anti_seize_enabled ? '1' : '0';
      dbModule.updateApcSetting('dhw_pump_anti_seize_enabled', val);
      dbModule.updateApcSetting('upstairs_pump_anti_seize_enabled', val);
    }
    if (price_setback_enabled !== undefined) {
      const val = price_setback_enabled ? '1' : '0';
      dbModule.updateApcSetting('dhw_pump_price_setback_enabled', val);
      dbModule.updateApcSetting('upstairs_pump_price_setback_enabled', val);
    }
    if (weekend_continuous !== undefined) {
      const val = weekend_continuous ? '1' : '0';
      dbModule.updateApcSetting('dhw_pump_weekend_continuous', val);
      dbModule.updateApcSetting('upstairs_pump_weekend_continuous', val);
    }
    if (dhw_pause_enabled !== undefined) {
      const val = dhw_pause_enabled ? '1' : '0';
      dbModule.updateApcSetting('dhw_pump_dhw_pause_enabled', val);
      dbModule.updateApcSetting('upstairs_pump_dhw_pause_enabled', val);
    }
    if (post_dhw_prime_enabled !== undefined) {
      const val = post_dhw_prime_enabled ? '1' : '0';
      dbModule.updateApcSetting('dhw_pump_post_dhw_prime_enabled', val);
      dbModule.updateApcSetting('upstairs_pump_post_dhw_prime_enabled', val);
    }
    if (buffer_protect_enabled !== undefined) {
      const val = buffer_protect_enabled ? '1' : '0';
      dbModule.updateApcSetting('dhw_pump_buffer_protect_enabled', val);
      dbModule.updateApcSetting('upstairs_pump_buffer_protect_enabled', val);
    }
    if (buffer_protect_temp !== undefined && !isNaN(parseFloat(buffer_protect_temp))) {
      dbModule.updateApcSetting('dhw_pump_buffer_protect_temp', parseFloat(buffer_protect_temp));
      dbModule.updateApcSetting('upstairs_pump_buffer_protect_temp', parseFloat(buffer_protect_temp));
    }

    if (target_temp !== undefined && !isNaN(parseFloat(target_temp))) {
      dbModule.updateApcSetting('upstairs_pump_target_temp', parseFloat(target_temp));
    }
    if (temp_hysteresis !== undefined && !isNaN(parseFloat(temp_hysteresis))) {
      dbModule.updateApcSetting('upstairs_pump_temp_hysteresis', parseFloat(temp_hysteresis));
    }
    if (summer_cutoff_temp !== undefined && !isNaN(parseFloat(summer_cutoff_temp))) {
      dbModule.updateApcSetting('upstairs_pump_summer_cutoff_temp', parseFloat(summer_cutoff_temp));
    }

    apcService.evaluate();
    const upstairsPumpDriver = require('../devices/upstairs-pump-driver');
    res.json({ ok: true, status: upstairsPumpDriver.getStatus() });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
}
router.post('/apc/upstairs-pump/settings', requireAdmin, express.json(), handlePumpSettings);
router.post('/apc/dhw-pump/settings', requireAdmin, express.json(), handlePumpSettings);
router.post('/apc/lkv-pump/settings', requireAdmin, express.json(), handlePumpSettings);

// ─── Defrost Cable (Sonoff) Specific Endpoints ───────────────────────────────

/**
 * GET /api/apc/defrost-cable/status
 */
router.get('/apc/defrost-cable/status', (req, res) => {
  const defrostCableDriver = require('../devices/defrost-cable-driver');
  res.json(defrostCableDriver.getStatus());
});

/**
 * POST /api/apc/defrost-cable/override
 * Body: { state: 'ON' | 'OFF' | null, duration_hours: 0 | 1 | 2 | 4 | 8 }
 */
router.post('/apc/defrost-cable/override', requireAdmin, express.json(), async (req, res) => {
  try {
    const defrostCableDriver = require('../devices/defrost-cable-driver');
    const { state, duration_hours = 0 } = req.body || {};

    if (state === null || state === undefined || state === 'AUTO' || state === 'auto') {
      const dbModule = require('../db');
      dbModule.updateApcSetting('defrost_cable_override_state', '');
      dbModule.updateApcSetting('defrost_cable_override_until', 0);
      apcService.evaluate();
      return res.json({ ok: true, status: defrostCableDriver.getStatus() });
    }

    const stateStr = (state === 'ON' || state === 1 || state === true) ? 'ON' : 'OFF';
    const status = await defrostCableDriver.setManualOverride(stateStr, parseFloat(duration_hours) || 0);
    return res.json({ ok: true, status });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * POST /api/apc/defrost-cable/settings
 * Body: { mode, temp_threshold, hard_freeze_temp, defrost_runover_min }
 */
router.post('/apc/defrost-cable/settings', requireAdmin, express.json(), async (req, res) => {
  try {
    const defrostCableDriver = require('../devices/defrost-cable-driver');
    const status = await defrostCableDriver.updateSettings(req.body || {});
    apcService.evaluate();
    res.json({ ok: true, status });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ─── Energy+ Smart Plug (Tuya) Endpoints ────────────────────────────────────

/**
 * GET /api/apc/tuya-plug/status
 */
router.get('/apc/tuya-plug/status', (req, res) => {
  const tuyaPlugDriver = require('../devices/tuya-plug-driver');
  res.json(tuyaPlugDriver.getStatus());
});

/**
 * POST /api/apc/tuya-plug/toggle
 * Toggle device power with temporary manual override
 * Body: { state: 'ON' | 'OFF', duration_hours: 2 }
 */
router.post('/apc/tuya-plug/toggle', requireAdmin, express.json(), async (req, res) => {
  try {
    const tuyaPlugDriver = require('../devices/tuya-plug-driver');
    let { state, duration_hours, hours } = req.body || {};
    const effectiveHours = duration_hours !== undefined ? Number(duration_hours) : (hours !== undefined ? Number(hours) : 2);
    if (!state) {
      const cur = tuyaPlugDriver.getStatus();
      state = cur.isOn ? 'OFF' : 'ON';
    }
    const status = await tuyaPlugDriver.setManualOverride(state, effectiveHours);
    res.json({ ok: true, status });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * POST /api/apc/tuya-plug/override
 * Body: { state: 'ON' | 'OFF' | null, duration_hours: 0 | 1 | 2 | 4 | 8, hours }
 */
router.post('/apc/tuya-plug/override', requireAdmin, express.json(), async (req, res) => {
  try {
    const tuyaPlugDriver = require('../devices/tuya-plug-driver');
    const { state, duration_hours, hours } = req.body || {};
    const effectiveHours = duration_hours !== undefined ? Number(duration_hours) : (hours !== undefined ? Number(hours) : 0);
    const status = await tuyaPlugDriver.setManualOverride(state, effectiveHours);
    res.json({ ok: true, status });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * POST /api/apc/tuya-plug/settings
 * Body: { mode, max_price_cents, device_id }
 */
router.post('/apc/tuya-plug/settings', requireAdmin, express.json(), async (req, res) => {
  try {
    const tuyaPlugDriver = require('../devices/tuya-plug-driver');
    const { mode, max_price_cents, device_id } = req.body || {};
    const status = await tuyaPlugDriver.setSettings({ mode, max_price_cents, device_id });
    apcService.evaluate();
    res.json({ ok: true, status });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ─── Mitsubishi Air-to-Air Heat Pump (ILP) Endpoints ─────────────────────────

/**
 * GET /api/mitsu/status
 */
router.get('/mitsu/status', (req, res) => {
  const { driver } = require('../devices/mitsubishi-driver');
  res.json(driver.getStatus());
});

/**
 * POST /api/mitsu/control
 * Body: { unitId: 'mitsubishi_ylakerta' | 'mitsubishi_alakerta', mode, target_temperature, fan_mode, swing_mode, duration_hours }
 */
router.post('/mitsu/control', requireAdmin, express.json(), async (req, res) => {
  try {
    const { driver } = require('../devices/mitsubishi-driver');
    const { unitId, mode, target_temperature, fan_mode, swing_mode, duration_hours, clearOverride } = req.body || {};
    const unit = driver.units.find((u) => u.id === unitId);
    if (!unit) {
      return res.status(404).json({ error: 'Laitetta ei löydy' });
    }

    const status = await driver.setUnitControl(unit.id, {
      mode,
      target_temperature,
      fan_mode,
      swing_mode,
      durationHours: duration_hours != null ? duration_hours : 2,
      clearOverride: Boolean(clearOverride),
    });

    res.json({ ok: true, status });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * POST /api/mitsu/settings
 * Body: { mitsu_mode, mitsu_frost_assist_temp, mitsu_max_price_cents, mitsu_heat_target_c, mitsu_cool_target_c }
 */
router.post('/mitsu/settings', requireAdmin, express.json(), async (req, res) => {
  try {
    const { driver } = require('../devices/mitsubishi-driver');
    const status = await driver.setSettings(req.body || {});
    apcService.evaluate();
    res.json({ ok: true, status });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * POST /api/mitsu/override
 * Body: { mode: 'HEAT'|'COOL'|'FAN_ONLY'|'OFF'|null, duration_hours: 0|1|2|4|8, target_temperature?: number }
 */
router.post('/mitsu/override', requireAdmin, express.json(), async (req, res) => {
  try {
    const { driver } = require('../devices/mitsubishi-driver');
    const { mode, duration_hours = 0, target_temperature } = req.body || {};
    const status = await driver.setManualOverride(mode, duration_hours, target_temperature);
    apcService.evaluate();
    res.json({ ok: true, status });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ─── DHW Smart Sterilization Endpoints ──────────────────────────────────────

/**
 * GET /api/dhw/sterilization/status
 */
router.get(['/dhw/sterilization/status', '/sterilization/status'], (req, res) => {
  res.json(sterilizationService.getStatus());
});

/**
 * POST /api/dhw/sterilization/start
 * Body: { reason }
 */
router.post(['/dhw/sterilization/start', '/sterilization/start'], requireAdmin, express.json(), async (req, res) => {
  try {
    const reason = (req.body && req.body.reason) ? req.body.reason : 'Käyttäjän manuaalinen käynnistys';
    const status = await sterilizationService.startSterilization(reason, true);
    res.json({ ok: true, status });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * POST /api/dhw/sterilization/cancel
 * Body: { reason }
 */
router.post(['/dhw/sterilization/cancel', '/sterilization/cancel'], requireAdmin, express.json(), async (req, res) => {
  try {
    const reason = (req.body && req.body.reason) ? req.body.reason : 'Käyttäjä keskeytti steriloinnin';
    const status = await sterilizationService.cancelSterilization(reason);
    res.json({ ok: true, status });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * POST /api/dhw/sterilization/settings
 * Body: { enabled, min_days, max_days, target_temp, hold_minutes }
 */
router.post(['/dhw/sterilization/settings', '/sterilization/settings'], requireAdmin, express.json(), async (req, res) => {
  try {
    const { enabled, min_days, max_days, target_temp, hold_minutes } = req.body || {};
    if (enabled !== undefined) updateApcSetting('smart_sterilization_enabled', enabled ? '1' : '0');
    if (min_days !== undefined) updateApcSetting('sterilization_min_days', min_days);
    if (max_days !== undefined) updateApcSetting('sterilization_max_days', max_days);
    if (target_temp !== undefined) updateApcSetting('sterilization_target_c', target_temp);
    if (hold_minutes !== undefined) updateApcSetting('sterilization_hold_min', hold_minutes);
    sterilizationService.broadcastStatus();
    res.json({ ok: true, settings: sterilizationService.getSettings() });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ─── VILP Compressor Lubrication & Exercise Service Endpoints ───────────────

/**
 * GET /api/apc/compressor-exercise/status
 */
router.get('/apc/compressor-exercise/status', (req, res) => {
  const compressorExerciseService = require('../services/compressor-exercise-service');
  res.json(compressorExerciseService.getStatus());
});

/**
 * POST /api/apc/compressor-exercise/start
 */
router.post('/apc/compressor-exercise/start', requireAdmin, express.json(), async (req, res) => {
  try {
    const compressorExerciseService = require('../services/compressor-exercise-service');
    const { reason = 'Käyttäjän manuaalinen käynnistys' } = req.body || {};
    const status = await compressorExerciseService.startExercise(reason, true);
    res.json({ ok: true, status });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * POST /api/apc/compressor-exercise/cancel
 */
router.post('/api/apc/compressor-exercise/cancel', requireAdmin, express.json(), async (req, res) => {
  try {
    const compressorExerciseService = require('../services/compressor-exercise-service');
    const { reason = 'Käyttäjä keskeytti voiteluajon' } = req.body || {};
    const status = await compressorExerciseService.cancelExercise(reason);
    res.json({ ok: true, status });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ─── Camera / RTSP Monitoring Routes ─────────────────────────────────────────

/**
 * GET /api/camera/status
 * Returns camera status and metadata.
 */
router.get('/camera/status', (req, res) => {
  res.json(cameraService.getStatus());
});

/**
 * GET /api/camera/snapshot
 * Query: ?highRes=1
 * Returns live JPEG image snapshot from the RTSP camera stream.
 */
router.get('/camera/snapshot', async (req, res) => {
  try {
    const highRes = req.query.highRes !== '0' && req.query.highRes !== 'false' && req.query.sd !== '1';
    const snapshot = await cameraService.getSnapshot(highRes);

    res.set({
      'Content-Type': snapshot.contentType,
      'Content-Length': snapshot.data.length,
      'Cache-Control': 'no-cache, no-store, must-revalidate',
      'Pragma': 'no-cache',
      'Expires': '0',
      'X-Snapshot-Time': snapshot.ts,
      'X-Snapshot-Cached': snapshot.cached ? '1' : '0',
    });

    res.send(snapshot.data);
  } catch (err) {
    res.status(502).json({
      error: 'Kamerakuvan haku epäonnistui',
      message: err.message,
    });
  }
});

// ─── Analytics Routes ───────────────────────────────────────────────────────

/**
 * GET /api/analytics/compressor?days=7
 * Returns compressor cycles, running hours, daily averages, and forecasts.
 */
router.get('/analytics/compressor', (req, res) => {
  try {
    const days = req.query.days ? parseInt(req.query.days) : 7;
    const analytics = getCompressorAnalytics(days);
    res.json(analytics);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ─── S3 / Cloud Storage Routes ─────────────────────────────────────────────

/**
 * GET /api/backup/status
 * Returns current S3 backup status and configuration.
 */
router.get('/backup/status', (req, res) => {
  res.json(s3Service.getStatus());
});

/**
 * POST /api/backup/now
 * Triggers an immediate SQLite database backup to S3.
 */
router.post('/backup/now', requireAdmin, async (req, res) => {
  try {
    const result = await s3Service.backupDatabase();
    if (result.success) {
      res.json({ message: 'Varmuuskopiointi S3-pilvitallennustilaan onnistui', ...result });
    } else {
      res.status(500).json({ error: 'Varmuuskopiointi epäonnistui', details: result.error });
    }
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * GET /api/backup/list
 * Returns list of backups stored in S3.
 */
router.get('/backup/list', requireAdmin, async (req, res) => {
  try {
    const list = await s3Service.listBackups();
    res.json({ backups: list, count: list.length });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ─── Herrfors Electricity Portal Routes ──────────────────────────────────────

/**
 * GET /api/herrfors/status
 * Returns session health, token expiration, last refresh & sync timestamps.
 */
router.get('/herrfors/status', (req, res) => {
  res.json(herrforsClient.getStatus());
});

/**
 * GET /api/herrfors/analytics?from=<ms>&to=<ms>&days=7
 * Returns comprehensive heating vs household electricity breakdown, totals, and series.
 */
router.get('/herrfors/analytics', (req, res) => {
  try {
    const days = req.query.days ? parseInt(req.query.days) : 7;
    const now = Date.now();
    const fromMs = req.query.from ? parseInt(req.query.from) : now - (days * 24 * 60 * 60 * 1000);
    const toMs = req.query.to ? parseInt(req.query.to) : now;

    const data = herrforsClient.getHeatingComparison(fromMs, toMs);
    res.json(data);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * GET /api/herrfors/readings?from=<ms>&to=<ms>
 * Returns raw 15-minute readings stored from Herrfors.
 */
router.get('/herrfors/readings', (req, res) => {
  const now = Date.now();
  const fromMs = req.query.from ? parseInt(req.query.from) : now - (7 * 24 * 60 * 60 * 1000);
  const toMs = req.query.to ? parseInt(req.query.to) : now;

  const { getHerrforsReadings } = require('../db');
  const rows = getHerrforsReadings(fromMs, toMs);
  res.json({ readings: rows, count: rows.length });
});

/**
 * POST /api/herrfors/sync
 * Manually trigger data sync for past N days (default 7).
 * Body: { days: 7, startDate, endDate }
 */
router.post('/herrfors/sync', requireAdmin, express.json(), async (req, res) => {
  try {
    const { days = 7, startDate, endDate } = req.body || {};
    let result;
    if (startDate && endDate) {
      result = await herrforsClient.syncRange(startDate, endDate);
    } else {
      result = await herrforsClient.syncRecentDays(parseInt(days) || 7);
    }
    res.json(result);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * POST /api/herrfors/refresh
 * Manually trigger a session token refresh with Herrfors.
 */
router.post('/herrfors/refresh', requireAdmin, async (req, res) => {
  try {
    const result = await herrforsClient.refreshSession();
    res.json(result);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * POST /api/herrfors/settings
 * Update session token, co_id, or enabled setting.
 * Body: { session_token, co_id, enabled, refresh_interval_minutes }
 */
router.post('/herrfors/settings', requireAdmin, express.json(), async (req, res) => {
  try {
    const { session_token, co_id, enabled, refresh_interval_minutes } = req.body || {};
    const { updateHerrforsSetting } = require('../db');

    if (session_token !== undefined) {
      updateHerrforsSetting('session_token', String(session_token).trim());
    }
    if (co_id !== undefined) {
      updateHerrforsSetting('co_id', String(co_id).trim());
    }
    if (enabled !== undefined) {
      updateHerrforsSetting('enabled', enabled ? '1' : '0');
    }
    if (refresh_interval_minutes !== undefined && !isNaN(parseInt(refresh_interval_minutes))) {
      updateHerrforsSetting('refresh_interval_minutes', parseInt(refresh_interval_minutes));
    }

    // Attempt an immediate session refresh with new token if provided
    if (session_token) {
      await herrforsClient.refreshSession();
    }

    res.json({
      ok: true,
      status: herrforsClient.getStatus(),
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ─── Tapo P115 Smart Plugs Routes ───────────────────────────────────────────

const tapoService = require('../devices/tapo-service');
const tapoDriver = require('../devices/tapo-driver');

/**
 * GET /api/tapo/devices
 * Returns all Tapo smart plugs with live power and status.
 */
router.get('/tapo/devices', requireAuthOrLan, (req, res) => {
  try {
    const devices = tapoService.getAllStatuses();
    res.json({ devices });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * GET /api/tapo/:id
 */
router.get('/tapo/:id', requireAuthOrLan, (req, res) => {
  try {
    const { getTapoDevice } = require('../db');
    const dev = getTapoDevice(req.params.id);
    if (!dev) return res.status(404).json({ error: 'Device not found' });
    res.json(dev);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * POST /api/tapo/:id/toggle
 * Toggle or set device power state (ON / OFF).
 * Body: { state: 'ON' | 'OFF' }
 */
router.post('/tapo/:id/toggle', requireAdmin, async (req, res) => {
  try {
    const { id } = req.params;
    const { getTapoDevice } = require('../db');
    const dev = getTapoDevice(id);
    if (!dev) return res.status(404).json({ error: 'Device not found' });

    let targetState = req.body.state;
    if (!targetState) {
      targetState = dev.state === 'ON' ? 'OFF' : 'ON';
    }

    const result = await tapoService.setDeviceState(id, targetState, 'Käyttäjän manuaalikytkentä');
    res.json({ ok: true, deviceId: id, state: result.state, success: result.success });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * POST /api/tapo/:id/override
 * Set or clear temporary manual override.
 * Body: { state: 'ON' | 'OFF' | null, duration_hours: 2 }
 */
router.post('/tapo/:id/override', requireAdmin, async (req, res) => {
  try {
    const { id } = req.params;
    const { state, duration_hours = 0 } = req.body || {};
    const updated = await tapoDriver.setManualOverride(id, state, parseFloat(duration_hours) || 0);
    res.json({ ok: true, device: updated });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * POST /api/tapo/:id/settings
 * Update device settings (name, IP, auto mode, price/temp thresholds).
 */
router.post('/tapo/:id/settings', requireAdmin, async (req, res) => {
  try {
    const { id } = req.params;
    const { name, ip, auto_mode, max_price_cents, min_temp_c, max_temp_c, temp_sensor_topic } = req.body || {};
    const payload = {};
    if (name !== undefined) payload.name = String(name).trim();
    if (ip !== undefined) payload.ip = String(ip).trim();
    if (auto_mode !== undefined) payload.auto_mode = auto_mode;
    if (max_price_cents !== undefined) payload.max_price_cents = max_price_cents === null || max_price_cents === '' ? null : parseFloat(max_price_cents);
    if (min_temp_c !== undefined) payload.min_temp_c = min_temp_c === null || min_temp_c === '' ? null : parseFloat(min_temp_c);
    if (max_temp_c !== undefined) payload.max_temp_c = max_temp_c === null || max_temp_c === '' ? null : parseFloat(max_temp_c);
    if (temp_sensor_topic !== undefined) payload.temp_sensor_topic = temp_sensor_topic;

    const updated = await tapoDriver.updateSettings(id, payload);
    res.json({ ok: true, device: updated });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * POST /api/tapo/poll
 * Trigger an immediate poll of all Tapo plugs.
 */
router.post('/tapo/poll', requireAdmin, async (req, res) => {
  try {
    await tapoService.pollAll();
    res.json({ ok: true, devices: tapoService.getAllStatuses() });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ─── Tuya & SmartLife Endpoints ─────────────────────────────────────────────

/**
 * GET /api/tuya/devices
 * Get list of all discovered Tuya/SmartLife devices and sensors.
 */
router.get('/tuya/devices', (req, res) => {
  res.json({
    ok: true,
    configured: tuyaService.isConfigured(),
    devices: tuyaService.getEnrichedDevices ? tuyaService.getEnrichedDevices() : tuyaService.devices,
    sauna: tuyaService.getSaunaStatus(),
    ts: Date.now(),
  });
});

/**
 * GET /api/tuya/sauna
 * Get Sauna status, remaining timer, and temperature.
 */
router.get(['/tuya/sauna', '/sauna'], (req, res) => {
  res.json({
    ok: true,
    configured: tuyaService.isConfigured(),
    sauna: tuyaService.getSaunaStatus(),
  });
});

/**
 * GET /api/billing/month
 * Current calendar month electricity bill & end-of-month projection (Herrfors + transfer + VAT + battery offset).
 */
router.get('/billing/month', (req, res) => {
  try {
    const now = new Date();
    const year = now.getFullYear();
    const monthIdx = now.getMonth();
    const monthStart = new Date(year, monthIdx, 1, 0, 0, 0, 0).getTime();
    const daysInMonth = new Date(year, monthIdx + 1, 0).getDate();
    const nowMs = Date.now();
    const costSettings = getCostSettings();
    const vatMult = 1 + (Number(costSettings.vat_percent) || 25.5) / 100;
    const marginCents = Number(costSettings.margin_cents_kwh ?? 0.286);

    const readings = getHerrforsReadings(monthStart, nowMs) || [];
    let totalKwh = 0;
    let energyCostCents = 0;
    let transferCostCents = 0;
    let marketSpotVatSum = 0;
    let marketHours = 0;
    let lastReadingMs = monthStart;

    for (const r of readings) {
      const kwh = Number(r.consumption_kwh || 0);
      if (!isFinite(kwh) || kwh < 0) continue;
      if (r.end_time && r.end_time > lastReadingMs) lastReadingMs = r.end_time;

      // Spot VAT-inc from Herrfors reading (already snt/kWh if price_with_vat present, else price * vatMult)
      let spotVatInc = null;
      if (r.price_with_vat != null && isFinite(Number(r.price_with_vat))) {
        spotVatInc = Number(r.price_with_vat);
      } else if (r.price != null && isFinite(Number(r.price))) {
        spotVatInc = Number(r.price) * vatMult;
      }
      if (spotVatInc === null) {
        const np = nordpoolClient.getPrices(r.start_time, r.end_time || r.start_time + 3600000);
        if (np && np.length > 0) {
          const avgEurMwh = np.reduce((a, p) => a + p.price, 0) / np.length;
          spotVatInc = (avgEurMwh / 10) * vatMult;
        } else {
          spotVatInc = 6.0;
        }
      }

      const h = new Date(r.start_time).getHours();
      const isNight = h >= 22 || h < 7;
      const transferC =
        costSettings.transfer_mode === 'day_night'
          ? isNight
            ? Number(costSettings.transfer_night_cents_kwh ?? 3.12)
            : Number(costSettings.transfer_day_cents_kwh ?? 5.11)
          : Number(costSettings.transfer_cents_kwh ?? 4.5);

      totalKwh += kwh;
      energyCostCents += kwh * (spotVatInc + marginCents);
      transferCostCents += kwh * transferC;
      marketSpotVatSum += spotVatInc;
      marketHours++;
    }

    const coveredDays = Math.max(0.5, (lastReadingMs - monthStart) / 86400000);
    const energyCostEur = energyCostCents / 100;
    const transferCostEur = transferCostCents / 100;
    const totalSoFarEur = energyCostEur + transferCostEur;
    const projectedMonthEur = (totalSoFarEur / coveredDays) * daysInMonth;
    const projectedMonthKwh = (totalKwh / coveredDays) * daysInMonth;

    const realizedEnergyCents = totalKwh > 0.1 ? energyCostCents / totalKwh : null;
    const realizedTotalCents = totalKwh > 0.1 ? (energyCostCents + transferCostCents) / totalKwh : null;
    const marketAvgSpotVatCents = marketHours > 0 ? marketSpotVatSum / marketHours : null;
    const vsMarketPct =
      realizedEnergyCents != null && marketAvgSpotVatCents != null && marketAvgSpotVatCents > 0.5
        ? ((realizedEnergyCents - marketAvgSpotVatCents) / marketAvgSpotVatCents) * 100
        : null;

    // Month-to-date Victron battery profit
    const monthPrefix = `${year}-${String(monthIdx + 1).padStart(2, '0')}`;
    const vicRows = (getVictronDailyProfits(35) || []).filter((r) => String(r.date || '').startsWith(monthPrefix));
    const batteryNetProfitEur = vicRows.reduce((a, r) => a + (Number(r.net_profit_eur) || 0), 0);

    res.json({
      ok: true,
      monthLabel: now.toLocaleDateString('fi-FI', { month: 'long', year: 'numeric' }),
      daysInMonth,
      coveredDays: Math.round(coveredDays * 10) / 10,
      hoursCount: readings.length,
      totalKwh: Math.round(totalKwh * 10) / 10,
      energyCostEur: Math.round(energyCostEur * 100) / 100,
      transferCostEur: Math.round(transferCostEur * 100) / 100,
      totalSoFarEur: Math.round(totalSoFarEur * 100) / 100,
      projectedMonthEur: Math.round(projectedMonthEur * 100) / 100,
      projectedMonthKwh: Math.round(projectedMonthKwh),
      realizedEnergyCents: realizedEnergyCents != null ? Math.round(realizedEnergyCents * 100) / 100 : null,
      realizedTotalCents: realizedTotalCents != null ? Math.round(realizedTotalCents * 100) / 100 : null,
      marketAvgSpotVatCents: marketAvgSpotVatCents != null ? Math.round(marketAvgSpotVatCents * 100) / 100 : null,
      vsMarketPct: vsMarketPct != null ? Math.round(vsMarketPct * 10) / 10 : null,
      batteryNetProfitEur: Math.round(batteryNetProfitEur * 100) / 100,
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * GET /api/away & POST /api/away
 * One-tap Away / Vacation Mode with exact return date/time and automatic pre-heating before return:
 * lowers indoor temp target, drops DHW to min, pauses DHW circ pump, locks Sauna.
 */
function buildAwayPayload(s) {
  const now = Date.now();
  const untilMs = Number(s.away_mode_until) || 0;
  const active = Boolean(s.away_mode_enabled) && (!untilMs || now < untilMs);
  const drop = Number(s.away_mode_temp_drop_c ?? 2.0);
  const preheatHours = Number(s.away_mode_preheat_hours ?? 6);
  const preheatStartsAt = active && untilMs > 0 && preheatHours > 0
    ? untilMs - preheatHours * 3600000
    : null;
  const preheating = Boolean(active && preheatStartsAt != null && now >= preheatStartsAt);
  const baseTarget = Number(s.indoor_target_temp_c ?? 21.3);

  return {
    ok: true,
    active,
    preheating,
    until: active && untilMs > 0 ? untilMs : null,
    preheatHours,
    preheatStartsAt,
    tempDropC: drop,
    baseIndoorTargetC: baseTarget,
    effectiveIndoorTargetC: active && !preheating
      ? Math.max(17.5, baseTarget - drop)
      : baseTarget,
  };
}

router.get('/away', (req, res) => {
  try {
    res.json(buildAwayPayload(getApcSettings()));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/away', requireAdmin, async (req, res) => {
  try {
    const { enabled, days, until, tempDropC, preheatHours } = req.body || {};
    const turnOn = Boolean(enabled);
    const current = getApcSettings();
    const drop = tempDropC != null && isFinite(Number(tempDropC))
      ? Math.max(0.5, Math.min(5.0, Number(tempDropC)))
      : Number(current.away_mode_temp_drop_c ?? 2.0);
    const preheat = preheatHours != null && isFinite(Number(preheatHours))
      ? Math.max(0, Math.min(24, Number(preheatHours)))
      : Number(current.away_mode_preheat_hours ?? 6);

    if (turnOn) {
      let untilMs = 0;
      if (until != null && until !== '' && until !== 0) {
        const parsed = typeof until === 'number' ? until : Date.parse(String(until));
        if (!isFinite(parsed) || parsed <= Date.now()) {
          return res.status(400).json({ error: 'Paluuajan täytyy olla tulevaisuudessa.' });
        }
        untilMs = parsed;
      } else if (days && Number(days) > 0) {
        untilMs = Date.now() + Number(days) * 86400000;
      }
      updateApcSetting('away_mode_enabled', '1');
      updateApcSetting('away_mode_until', String(untilMs));
      updateApcSetting('away_mode_temp_drop_c', String(drop));
      updateApcSetting('away_mode_preheat_hours', String(preheat));

      const untilTxt = untilMs > 0
        ? new Date(untilMs).toLocaleDateString('fi-FI', { weekday: 'short', day: 'numeric', month: 'numeric', hour: '2-digit', minute: '2-digit' })
        : 'toistaiseksi';
      const preheatTxt = untilMs > 0 && preheat > 0 ? ` · esilämmitys ${preheat} h ennen paluuta` : '';
      insertApcLog({
        action: '🧳 Lomatila aktivoitu',
        reason: `Sisälämpö -${drop.toFixed(1)} °C, LKV minimiin (44 °C), LKV-kierto pois, sauna lukittu (paluu: ${untilTxt}${preheatTxt}).`,
        directive: 'SETBACK',
      });
    } else {
      updateApcSetting('away_mode_enabled', '0');
      updateApcSetting('away_mode_until', '0');
      insertApcLog({
        action: '🏠 Lomatila sammutettu',
        reason: 'Palattu normaaleihin lämpötavoitteisiin, LKV-kiertoon ja saunan hallintaan.',
        directive: 'NORMAL',
      });
    }

    // Trigger immediate APC re-evaluation (updates VILP + DHW pump)
    apcService.evaluate().catch(() => {});

    res.json(buildAwayPayload(getApcSettings()));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * GET /api/victron/phases
 * 3-phase main fuse load meter (L1/L2/L3 vs 35 A) + today & 7-day peak currents + Storm Watch status.
 */
router.get('/victron/phases', (req, res) => {
  try {
    const MAX_FUSE_A = 35;
    const now = Date.now();
    const startOfToday = new Date();
    startOfToday.setHours(0, 0, 0, 0);
    const todayMs = startOfToday.getTime();
    const since7d = now - 7 * 86400000;

    const fullState = getFullState();
    const readNum = (topic) => {
      const v = fullState[topic]?.value;
      const n = v != null ? parseFloat(v) : null;
      return n != null && isFinite(n) ? n : null;
    };

    const buildPhase = (key, label, hasVictron) => {
      const currA = readNum(`victron/grid/${key}_current`);
      const powerW = readNum(`victron/grid/${key}_power`);
      const houseW = readNum(`victron/system/consumption_${key}_power`);
      const hist = getTopicHistory(`victron/grid/${key}_current`, since7d, now) || [];
      let peak7dA = null;
      let peak7dTs = null;
      let peakTodayA = null;
      for (const r of hist) {
        const a = Math.abs(Number(r.value));
        if (!isFinite(a) || a > 60) continue;
        if (peak7dA === null || a > peak7dA) {
          peak7dA = a;
          peak7dTs = r.recorded_at;
        }
        if (r.recorded_at >= todayMs && (peakTodayA === null || a > peakTodayA)) {
          peakTodayA = a;
        }
      }
      const absCurr = currA != null ? Math.abs(currA) : 0;
      return {
        phase: key.toUpperCase(),
        label,
        hasVictron,
        currentA: currA != null ? Math.round(currA * 10) / 10 : null,
        powerW: powerW != null ? Math.round(powerW) : null,
        houseConsumptionW: houseW != null ? Math.round(houseW) : null,
        loadPct: Math.min(100, Math.round((absCurr / MAX_FUSE_A) * 100)),
        peakTodayA: peakTodayA != null ? Math.round(peakTodayA * 10) / 10 : null,
        peak7dA: peak7dA != null ? Math.round(peak7dA * 10) / 10 : null,
        peak7dTs,
      };
    };

    const phases = [
      buildPhase('l1', 'L1 (Victron MultiPlus-II)', true),
      buildPhase('l2', 'L2 (Talon kuormat)', false),
      buildPhase('l3', 'L3 (Talon kuormat)', false),
    ];

    const totalGridW = readNum('victron/grid/power');
    const totalHouseW = readNum('victron/system/consumption_power');
    const maxPhaseA = Math.max(...phases.map((p) => Math.abs(p.currentA || 0)));

    // Storm Watch summary from next 24h weather forecast
    const wxRows = weatherClient.getForecast(now, now + 24 * 3600000) || [];
    let peakWindMs = 0;
    let peakWindTime = null;
    for (const w of wxRows) {
      if (w.wind_speed != null && w.wind_speed > peakWindMs) {
        peakWindMs = w.wind_speed;
        peakWindTime = w.time;
      }
    }

    res.json({
      ok: true,
      maxFuseA: MAX_FUSE_A,
      maxConnectionKw: 24.15,
      totalGridW: totalGridW != null ? Math.round(totalGridW) : null,
      totalHouseW: totalHouseW != null ? Math.round(totalHouseW) : null,
      maxPhaseA: Math.round(maxPhaseA * 10) / 10,
      phases,
      stormWatch: {
        active: peakWindMs >= 13.0,
        thresholdMs: 13.0,
        peakWindMs: Math.round(peakWindMs * 10) / 10,
        peakWindTime,
        reserveSocPct: 75,
      },
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * GET /api/victron/health
 * Battery SOH & Capacity Health Tracker from real multi-week charge/discharge telemetry.
 */
router.get('/victron/health', (req, res) => {
  try {
    const nominalKwh = 32.2;
    const now = Date.now();
    const since60d = now - 60 * 86400000;

    // 1. Lifetime cycles & 30d efficiency from victron_daily_profit
    const allProfits = getVictronDailyProfits(365) || [];
    const totalCycles = allProfits.reduce((a, r) => a + (Number(r.cycles) || 0), 0);
    const totalThroughputKwh = allProfits.reduce(
      (a, r) => a + ((Number(r.charge_dc_kwh) || 0) + (Number(r.discharge_dc_kwh) || 0)) / 2,
      0
    );
    const last30 = allProfits.slice(0, 30);
    const chAc30 = last30.reduce((a, r) => a + (Number(r.charge_ac_kwh) || 0), 0);
    const chDc30 = last30.reduce((a, r) => a + (Number(r.charge_dc_kwh) || 0), 0);
    const disDc30 = last30.reduce((a, r) => a + (Number(r.discharge_dc_kwh) || 0), 0);
    const disAc30 = last30.reduce((a, r) => a + (Number(r.self_consume_kwh) || 0) + (Number(r.feed_in_kwh) || 0), 0);
    const chargeEff30 = chAc30 > 1 ? (chDc30 / chAc30) * 100 : null;
    const dischargeEff30 = disDc30 > 1 ? (disAc30 / disDc30) * 100 : null;
    const roundTripEff30 = chargeEff30 != null && dischargeEff30 != null ? (chargeEff30 * dischargeEff30) / 100 : null;

    // 2. Measure real capacity (kWh) from contiguous >= 25% SoC charge/discharge swings in last 60d
    const powerHist = getTopicHistory('victron/battery/power', since60d, now) || [];
    const socHist = getTopicHistory('victron/battery/soc', since60d, now) || [];
    const cellHist = getTopicHistory('victron/battery/cell_delta_mv', now - 14 * 86400000, now) || [];
    const tempHist = getTopicHistory('victron/battery/temperature', now - 14 * 86400000, now) || [];

    // Bucket by 5-minute windows
    const bucketMs = 5 * 60000;
    const buckets = new Map();
    for (const r of powerHist) {
      const k = Math.floor(r.recorded_at / bucketMs);
      if (!buckets.has(k)) buckets.set(k, { pSum: 0, pCnt: 0, soc: null });
      const b = buckets.get(k);
      b.pSum += Number(r.value);
      b.pCnt++;
    }
    for (const r of socHist) {
      const k = Math.floor(r.recorded_at / bucketMs);
      if (!buckets.has(k)) buckets.set(k, { pSum: 0, pCnt: 0, soc: null });
      buckets.get(k).soc = Number(r.value);
    }

    const sortedKeys = Array.from(buckets.keys()).sort((a, b) => a - b);
    const capacitySamples = [];
    let segDir = 0; // +1 charge, -1 discharge
    let segStartSoc = null;
    let segLastSoc = null;
    let segEnergyKwh = 0;
    let lastKey = null;

    const flushSeg = () => {
      if (segDir !== 0 && segStartSoc != null && segLastSoc != null) {
        const dSoc = Math.abs(segLastSoc - segStartSoc);
        if (dSoc >= 25 && segEnergyKwh >= 6) {
          const cap = segEnergyKwh / (dSoc / 100);
          if (cap >= nominalKwh * 0.7 && cap <= nominalKwh * 1.25) {
            capacitySamples.push(cap);
          }
        }
      }
      segDir = 0;
      segStartSoc = null;
      segLastSoc = null;
      segEnergyKwh = 0;
    };

    for (const k of sortedKeys) {
      const b = buckets.get(k);
      if (lastKey !== null && k - lastKey > 2) flushSeg();
      lastKey = k;
      const avgP = b.pCnt > 0 ? b.pSum / b.pCnt : 0;
      const dir = avgP > 400 ? 1 : avgP < -400 ? -1 : 0;
      if (dir === 0 || (segDir !== 0 && dir !== segDir)) {
        flushSeg();
      }
      if (dir !== 0) {
        if (segDir === 0) {
          segDir = dir;
          segStartSoc = b.soc;
        }
        if (b.soc != null) {
          if (segStartSoc == null) segStartSoc = b.soc;
          segLastSoc = b.soc;
        }
        segEnergyKwh += (Math.abs(avgP) / 1000) * (bucketMs / 3600000);
      }
    }
    flushSeg();

    capacitySamples.sort((a, b) => a - b);
    const measuredCapacityKwh =
      capacitySamples.length > 0
        ? capacitySamples[Math.floor(capacitySamples.length / 2)]
        : null;
    const sohPct =
      measuredCapacityKwh != null
        ? Math.min(100, Math.max(50, (measuredCapacityKwh / nominalKwh) * 100))
        : null;

    const cellVals = cellHist.map((r) => Number(r.value)).filter((v) => isFinite(v) && v >= 0 && v < 1000);
    const avgCellDeltaMv = cellVals.length > 0 ? cellVals.reduce((a, b) => a + b, 0) / cellVals.length : null;
    const maxCellDeltaMv = cellVals.length > 0 ? Math.max(...cellVals) : null;

    const tempVals = tempHist.map((r) => Number(r.value)).filter((v) => isFinite(v) && v > -30 && v < 80);
    const avgTempC = tempVals.length > 0 ? tempVals.reduce((a, b) => a + b, 0) / tempVals.length : null;
    const minTempC = tempVals.length > 0 ? Math.min(...tempVals) : null;
    const maxTempC = tempVals.length > 0 ? Math.max(...tempVals) : null;

    const ratedCycles = 4000;
    const avgCyclesPerDay = allProfits.length >= 5 ? totalCycles / allProfits.length : 0.7;
    const estRemainingYears =
      avgCyclesPerDay > 0.05 ? Math.min(25, Math.max(0, (ratedCycles - totalCycles) / (avgCyclesPerDay * 365))) : null;

    res.json({
      ok: true,
      nominalCapacityKwh: nominalKwh,
      measuredCapacityKwh: measuredCapacityKwh != null ? Math.round(measuredCapacityKwh * 10) / 10 : null,
      capacitySamplesCount: capacitySamples.length,
      sohPct: sohPct != null ? Math.round(sohPct * 10) / 10 : null,
      totalCycles: Math.round(totalCycles * 10) / 10,
      ratedCycles,
      totalThroughputKwh: Math.round(totalThroughputKwh),
      estRemainingYears: estRemainingYears != null ? Math.round(estRemainingYears * 10) / 10 : null,
      chargeEff30: chargeEff30 != null ? Math.round(chargeEff30 * 10) / 10 : null,
      dischargeEff30: dischargeEff30 != null ? Math.round(dischargeEff30 * 10) / 10 : null,
      roundTripEff30: roundTripEff30 != null ? Math.round(roundTripEff30 * 10) / 10 : null,
      avgCellDeltaMv: avgCellDeltaMv != null ? Math.round(avgCellDeltaMv) : null,
      maxCellDeltaMv: maxCellDeltaMv != null ? Math.round(maxCellDeltaMv) : null,
      avgTempC: avgTempC != null ? Math.round(avgTempC * 10) / 10 : null,
      minTempC: minTempC != null ? Math.round(minTempC * 10) / 10 : null,
      maxTempC: maxTempC != null ? Math.round(maxTempC * 10) / 10 : null,
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * GET /api/sauna/estimate?duration=105&delay=0
 * Estimate electricity cost (€) for a sauna session using live 15-min Nord Pool prices & day/night transfer.
 */
router.get(['/sauna/estimate', '/tuya/sauna/estimate'], (req, res) => {
  try {
    const durationMin = Math.max(15, Math.min(180, parseInt(req.query.duration, 10) || 105));
    const delayMin = Math.max(0, Math.min(720, parseInt(req.query.delay, 10) || 0));
    const now = Date.now();
    const startMs = now + delayMin * 60000;
    const endMs = startMs + durationMin * 60000;

    // Calibrate average kW from past completed sauna sessions if available, else 9 kW kiuas profile
    // (45 min heat-up @ 8.5 kW + remaining time thermostat cycling @ 3.8 kW)
    const heatupMin = Math.min(durationMin, 45);
    const holdMin = Math.max(0, durationMin - heatupMin);
    let estKwh = (heatupMin / 60) * 8.5 + (holdMin / 60) * 3.8;
    try {
      const past = getSaunaSessions(15).filter(
        (s) => s.status === 'completed' && s.duration_minutes >= 30 && s.energy_kwh > 1
      );
      if (past.length >= 3) {
        const avgKw = past.reduce((acc, s) => acc + s.energy_kwh / (s.duration_minutes / 60), 0) / past.length;
        if (avgKw >= 3.0 && avgKw <= 11.0) {
          estKwh = avgKw * (durationMin / 60);
        }
      }
    } catch { /* fallback to physical model */ }

    const costSettings = getCostSettings();
    const vatMult = 1 + (Number(costSettings.vat_percent) || 25.5) / 100;
    const marginCents = Number(costSettings.margin_cents_kwh ?? 0.286);

    const buyCentsAt = (tsMs, spotEurMwh) => {
      const spotVat0 = spotEurMwh / 10;
      const h = new Date(tsMs).getHours();
      const isNight = h >= 22 || h < 7;
      const transfer =
        costSettings.transfer_mode === 'day_night'
          ? isNight
            ? Number(costSettings.transfer_night_cents_kwh ?? 3.12)
            : Number(costSettings.transfer_day_cents_kwh ?? 5.11)
          : Number(costSettings.transfer_cents_kwh ?? 4.5);
      return spotVat0 * vatMult + marginCents + transfer;
    };

    const rawPrices = nordpoolClient.getPrices(startMs - 900000, endMs + 900000);
    const currentObj = nordpoolClient.getCurrentPrice();
    const fallbackEurMwh = currentObj ? currentObj.price : 40;

    // Integrate cost in 15-min steps (weighted by heat-up vs hold power)
    const stepMs = 15 * 60000;
    let totalCostCents = 0;
    let totalWeightKwh = 0;
    for (let t = startMs; t < endMs; t += stepMs) {
      const segEnd = Math.min(endMs, t + stepMs);
      const segHours = (segEnd - t) / 3600000;
      const elapsedMin = (t - startMs) / 60000;
      const segPowerKw = elapsedMin < 45 ? 8.5 : 3.8;
      const segKwh = segPowerKw * segHours;
      const pRow = rawPrices.find((p) => p.start_time <= t && p.end_time > t);
      const buyC = buyCentsAt(t, pRow ? pRow.price : fallbackEurMwh);
      totalCostCents += segKwh * buyC;
      totalWeightKwh += segKwh;
    }

    const avgBuyCents = totalWeightKwh > 0 ? totalCostCents / totalWeightKwh : buyCentsAt(startMs, fallbackEurMwh);
    const costEur = (estKwh * avgBuyCents) / 100;

    res.json({
      ok: true,
      durationMinutes: durationMin,
      delayMinutes: delayMin,
      estimatedKwh: Math.round(estKwh * 10) / 10,
      avgBuyCents: Math.round(avgBuyCents * 10) / 10,
      estimatedCostEur: Math.round(costEur * 100) / 100,
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * GET /api/activity/feed
 * Unified "Mitä Kotiäly teki tänään?" automation & alert timeline (VILP, ESS battery, Sauna, Alerts).
 */
router.get('/activity/feed', (req, res) => {
  try {
    const limit = Math.max(5, Math.min(100, parseInt(req.query.limit, 10) || 40));
    const items = [];

    // 1. APC & Victron ESS decision logs
    try {
      const apcLogs = getApcLogs(limit);
      for (const l of apcLogs) {
        const isEss = String(l.directive || '').startsWith('ESS_') || String(l.action || '').startsWith('Akku');
        const isDhwPump = String(l.action || '').includes('LKV-kiertovesipumppu');
        items.push({
          id: `apc-${l.id}`,
          timestamp: l.timestamp,
          category: isEss ? 'battery' : isDhwPump ? 'dhw' : 'vilp',
          badge: l.directive || 'APC',
          title: l.action || l.directive || 'Automaatiopäätös',
          body: l.reason || '',
          priceCents: l.price_cents != null ? Number(l.price_cents) : null,
          severity: String(l.directive || '').includes('EMERGENCY') ? 'critical' : 'info',
        });
      }
    } catch { /* ignore */ }

    // 2. Notifications & Watchdog alerts
    try {
      const notifs = getNotificationHistory(Math.min(limit, 30));
      for (const n of notifs) {
        items.push({
          id: `notif-${n.id}`,
          timestamp: n.created_at,
          category: n.type === 'weekly_report' || n.type === 'daily_report' ? 'report' : 'alert',
          badge: n.type === 'watchdog' ? 'WATCHDOG' : (n.type || 'ILMOITUS').toUpperCase(),
          title: n.title || 'Ilmoitus',
          body: n.body || '',
          priceCents: null,
          severity: n.severity || 'info',
        });
      }
    } catch { /* ignore */ }

    // 3. Sauna sessions
    try {
      const sessions = getSaunaSessions(10);
      for (const s of sessions) {
        const ts = s.end_time || s.start_time;
        if (!ts) continue;
        const costTxt = s.cost_eur != null ? ` · ${Number(s.cost_eur).toFixed(2)} €` : '';
        const kwhTxt = s.energy_kwh != null ? `${Number(s.energy_kwh).toFixed(1)} kWh` : '';
        items.push({
          id: `sauna-${s.id}`,
          timestamp: ts,
          category: 'sauna',
          badge: s.status === 'heating' ? 'SAUNA PÄÄLLÄ' : 'SAUNA',
          title: s.status === 'heating' ? '🧖 Sauna lämpiää' : `🧖 Saunakerta (${s.duration_minutes || 0} min)`,
          body: s.status === 'heating'
            ? 'Kiuas päällä.'
            : `Huippulämpö ${s.peak_temp != null ? `${Number(s.peak_temp).toFixed(0)} °C` : '—'}${kwhTxt ? ` · ${kwhTxt}` : ''}${costTxt}`,
          priceCents: s.avg_price_cents != null ? Number(s.avg_price_cents) : null,
          severity: 'info',
        });
      }
    } catch { /* ignore */ }

    items.sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0));
    res.json({ ok: true, items: items.slice(0, limit) });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * GET /api/sauna/sessions
 * Get list of historical sauna heating sessions with energy and cost.
 */
router.get(['/sauna/sessions', '/tuya/sauna/sessions'], (req, res) => {
  try {
    const limit = parseInt(req.query.limit) || 50;
    const sessions = getSaunaSessions(limit);
    const stats = getSaunaStats();
    res.json({
      ok: true,
      sessions,
      stats,
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * GET /api/sauna/stats
 * Get sauna yearly and monthly statistics.
 */
router.get(['/sauna/stats', '/tuya/sauna/stats'], (req, res) => {
  try {
    const year = parseInt(req.query.year) || new Date().getFullYear();
    const stats = getSaunaStats(year);
    res.json({
      ok: true,
      stats,
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * POST /api/tuya/sauna
 * Control Sauna relay ON / OFF or schedule start with safety timeout.
 * Body: { state?: boolean | 'ON' | 'OFF', duration_minutes?: number, delay_minutes?: number, cancel_schedule?: boolean }
 */
router.post('/tuya/sauna', requireAdmin, async (req, res) => {
  try {
    const { state, duration_minutes = 90, delay_minutes, cancel_schedule } = req.body || {};

    if (cancel_schedule) {
      const sauna = await tuyaService.cancelScheduledSauna();
      return res.json({ ok: true, sauna });
    }

    if (delay_minutes && parseInt(delay_minutes) > 0) {
      const sauna = await tuyaService.scheduleSauna(delay_minutes, duration_minutes);
      return res.json({ ok: true, sauna });
    }

    const turnOn = state === true || state === '1' || state === 'ON' || state === 'on';
    const sauna = await tuyaService.setSaunaPower(turnOn, duration_minutes);
    res.json({ ok: true, sauna });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * POST /api/tuya/sauna/schedule
 * Schedule sauna start after delay (in minutes).
 */
router.post('/tuya/sauna/schedule', requireAdmin, async (req, res) => {
  try {
    const { delay_minutes = 30, duration_minutes = 90 } = req.body || {};
    const sauna = await tuyaService.scheduleSauna(delay_minutes, duration_minutes);
    res.json({ ok: true, sauna });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * POST /api/tuya/sauna/cancel-schedule
 * Cancel pending scheduled sauna start.
 */
router.post('/tuya/sauna/cancel-schedule', requireAdmin, async (req, res) => {
  try {
    const sauna = await tuyaService.cancelScheduledSauna();
    res.json({ ok: true, sauna });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * POST /api/tuya/refresh
 * Force immediate device discovery and poll.
 */
router.post('/tuya/refresh', requireAdmin, async (req, res) => {
  try {
    const devices = await tuyaService.fetchDevices();
    res.json({
      ok: true,
      devices,
      sauna: tuyaService.getSaunaStatus(),
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * POST /api/tuya/command
 * Send generic Tuya command.
 * Body: { device_id, commands }
 */
router.post('/tuya/command', requireAdmin, async (req, res) => {
  try {
    const { device_id, commands } = req.body || {};
    if (!device_id || !commands) {
      return res.status(400).json({ error: 'device_id and commands required' });
    }
    const result = await tuyaService.sendCommand(device_id, commands);
    res.json({ ok: true, result });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * POST /api/tuya/light
 * Control smart RGB / White light
 * Body: { device_id, device_ids, power, brightness, colorTemp, colorHsv, mode }
 */
router.post('/tuya/light', requireAdmin, async (req, res) => {
  try {
    const { device_id, device_ids, power, brightness, colorTemp, colorHsv, mode } = req.body || {};
    const targetIds = device_ids || (Array.isArray(device_id) ? device_id : (device_id ? [device_id] : []));
    if (!targetIds || targetIds.length === 0) {
      return res.status(400).json({ error: 'device_id or device_ids required' });
    }
    const result = await tuyaService.setLightState(targetIds, {
      power,
      brightness,
      colorTemp,
      colorHsv,
      mode,
    });
    res.json({ ok: true, result });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * POST /api/tuya/switch
 * Control any Tuya switch / plug power directly
 * Body: { device_id, power }
 */
router.post('/tuya/switch', requireAdmin, express.json(), async (req, res) => {
  try {
    const { device_id, power } = req.body || {};
    if (!device_id) {
      return res.status(400).json({ error: 'device_id required' });
    }
    const result = await tuyaService.setSwitchPower(device_id, Boolean(power));

    // If controlling dryer plug, set manual override so APC won't immediately undo user's manual action
    const settings = db.getApcSettings();
    if (device_id === (settings.tuya_plug_device_id || 'bf48a78786f87488b4otcg')) {
      const tuyaPlugDriver = require('../devices/tuya-plug-driver');
      await tuyaPlugDriver.setManualOverride(Boolean(power) ? 'ON' : 'OFF', 2);
    }

    res.json({ ok: true, result });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * GET /api/push/public-key
 * Returns VAPID public key for browser push subscription.
 */
router.get('/push/public-key', (req, res) => {
  try {
    const publicKey = notificationService.getPublicKey();
    res.json({ publicKey });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * POST /api/push/subscribe
 * Register Web Push subscription.
 * Body: { subscription, userAgent }
 */
router.post('/push/subscribe', express.json(), (req, res) => {
  try {
    const { subscription, userAgent } = req.body || {};
    if (!subscription || !subscription.endpoint || !subscription.keys) {
      return res.status(400).json({ error: 'Valid push subscription required' });
    }

    savePushSubscription({
      endpoint: subscription.endpoint,
      keys: subscription.keys,
      userAgent: userAgent || req.headers['user-agent'],
    });

    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * POST /api/push/unsubscribe
 * Remove Web Push subscription.
 * Body: { endpoint }
 */
router.post('/push/unsubscribe', express.json(), (req, res) => {
  try {
    const { endpoint } = req.body || {};
    if (!endpoint) {
      return res.status(400).json({ error: 'Endpoint required' });
    }

    deletePushSubscription(endpoint);
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * POST /api/push/test
 * Send a test notification.
 */
router.post('/push/test', requireAdmin, async (req, res) => {
  try {
    const result = await notificationService.sendNotification({
      title: '🧪 Testi-ilmoitus Kotiälystä',
      body: 'Push-ilmoitukset toimivat onnistuneesti laitteellasi!',
      severity: 'info',
      type: 'test',
      url: '/',
    });
    res.json({
      ok: true,
      webPushSent: result.webPushSent,
      telegramSent: result.telegramSent,
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * GET /api/notifications/settings
 */
router.get('/notifications/settings', (req, res) => {
  try {
    const settings = getNotificationSettings();
    // Do not leak private key to frontend
    const safeSettings = { ...settings };
    delete safeSettings.vapid_private_key;
    res.json(safeSettings);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * POST /api/notifications/settings
 * Update notification settings.
 */
router.post('/notifications/settings', requireAdmin, express.json(), (req, res) => {
  try {
    const updates = req.body || {};
    for (const [k, v] of Object.entries(updates)) {
      if (k === 'vapid_private_key') continue; // protect private key
      updateNotificationSetting(k, v);
    }
    const updated = getNotificationSettings();
    delete updated.vapid_private_key;
    res.json({ ok: true, settings: updated });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * GET /api/notifications/history
 * Fetch recent alert history.
 */
router.get('/notifications/history', (req, res) => {
  try {
    const limit = parseInt(req.query.limit || '50', 10);
    const history = getNotificationHistory(limit);
    res.json(history);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ─── Outdoor Lights Routes (Astronomical Twilight Automation) ────────────────

/**
 * GET /api/outdoor-lights
 * Returns outdoor lights status, settings, astronomical sun times and manual override state.
 */
router.get('/outdoor-lights', (req, res) => {
  try {
    const status = outdoorLightsDriver.getStatus();
    res.json(status);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * POST /api/outdoor-lights/settings
 * Update astronomical outdoor light automation settings.
 */
router.post('/outdoor-lights/settings', requireAdmin, express.json(), async (req, res) => {
  try {
    const status = await outdoorLightsDriver.updateSettings(req.body);
    res.json({ ok: true, status });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * POST /api/outdoor-lights/override
 * Set or clear manual override. Body: { state: 'ON'|'OFF'|'AUTO', durationMinutes: 120 }
 */
router.post('/outdoor-lights/override', requireAdmin, express.json(), async (req, res) => {
  try {
    const { state, durationMinutes, target } = req.body || {};
    const status = await outdoorLightsDriver.setOverride(state, durationMinutes, target);
    res.json({ ok: true, status });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ─── Victron Energy (Venus OS) Routes ────────────────────────────────────────

const victronClient = require('../victron-client');
const victronVrmClient = require('../victron-vrm-client');
const victronEssOptimizer = require('../victron-ess-optimizer');
const victronProfitCalculator = require('../victron-profit-calculator');
const roborockService = require('../roborock-service');

/**
 * GET /api/victron/status
 * Returns live Victron Venus OS battery, inverter, grid meter and ESS telemetry.
 */
router.get('/victron/status', (req, res) => {
  try {
    res.json(victronClient.getStatus());
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * POST /api/victron/settings
 * Update Venus OS connection parameters or read-only/control safety toggle.
 */
router.post('/victron/settings', requireAdmin, express.json(), (req, res) => {
  try {
    const status = victronClient.updateSettings(req.body || {});
    try {
      victronEssOptimizer.evaluate();
    } catch {
      // ignore
    }
    res.json({ ok: true, status });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * POST /api/victron/ess
 * Write ESS / VE.Bus control values (blocked with 403 unless controlEnabled is explicitly turned on).
 */
router.post('/victron/ess', requireAdmin, express.json(), (req, res) => {
  try {
    const result = victronClient.writeEssControl(req.body || {});
    res.json(result);
  } catch (err) {
    res.status(err.statusCode || 500).json({ error: err.message });
  }
});

/**
 * GET /api/victron/optimizer
 * Returns the computed 24-48h Victron ESS spot-price charging & grid feed-in plan,
 * economic summary, weather-derived load forecast, and current execution directive.
 */
router.get('/victron/optimizer', (req, res) => {
  try {
    res.json(victronEssOptimizer.getPlan());
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * POST /api/victron/optimizer/settings
 * Update ESS optimizer parameters (enabled, allowGridFeedIn, minSocPct, targetChargeSocPct, powers, thresholds).
 */
router.post('/victron/optimizer/settings', requireAdmin, express.json(), (req, res) => {
  try {
    const plan = victronEssOptimizer.updateSettings(req.body || {});
    res.json({ ok: true, plan });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * POST /api/victron/optimizer/recompute
 * Force immediate recomputation & evaluation of the Victron ESS plan.
 */
router.post('/victron/optimizer/recompute', requireAdmin, (req, res) => {
  try {
    const plan = victronEssOptimizer.evaluate();
    res.json({ ok: true, plan });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * POST /api/victron/optimizer/override
 * Temporarily force battery discharge (SELF_CONSUME), charge (CHARGE), hold (HOLD), or clear (AUTO).
 */
router.post('/victron/optimizer/override', requireAdmin, express.json(), (req, res) => {
  try {
    const { action, durationMinutes } = req.body || {};
    const plan = victronEssOptimizer.setManualOverride(action, durationMinutes);
    res.json({ ok: true, plan });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * POST /api/victron/optimizer/emergency/reset
 * Acknowledge & clear a latched fire/smoke/CO emergency shutdown lock and restore MultiPlus-II inverter to On.
 */
router.post('/victron/optimizer/emergency/reset', requireAdmin, express.json(), (req, res) => {
  try {
    const force = Boolean(req.body?.force);
    const activeAlarms = tuyaService.getActiveSmokeCoAlarms ? tuyaService.getActiveSmokeCoAlarms() : [];
    if (activeAlarms.length > 0 && !force) {
      const names = activeAlarms.map((d) => d.name).join(', ');
      return res.status(409).json({
        error: `Palautus estetty: palo- / häkävaroittimen hälytys on edelleen aktiivinen (${names}).`,
        activeAlarms: activeAlarms.map((d) => ({ id: d.id, name: d.name, alarm_kind: d.properties?.alarm_kind })),
      });
    }
    const plan = victronEssOptimizer.clearEmergencyLock(true);
    res.json({ ok: true, plan });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * GET /api/victron/profit
 * Returns realized 15-min Victron ESS savings, grid feed-in revenue, daily/monthly ledger, and ROI metrics.
 */
router.get('/victron/profit', (req, res) => {
  try {
    res.json(victronProfitCalculator.getProfitSummary());
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * POST /api/victron/profit/investment
 * Update battery system acquisition cost (EUR) for payback / ROI tracking.
 */
router.post('/victron/profit/investment', requireAdmin, express.json(), (req, res) => {
  try {
    const summary = victronProfitCalculator.updateInvestmentSettings(req.body || {});
    res.json({ ok: true, summary });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * POST /api/victron/profit/recalculate
 * Recalculate realized daily Victron profit ledger for the past N days.
 */
router.post('/victron/profit/recalculate', requireAdmin, express.json(), (req, res) => {
  try {
    const days = Math.max(1, Math.min(365, parseInt(req.body?.days || '30', 10) || 30));
    const recalculated = victronProfitCalculator.recalculateRecentDays(days);
    res.json({
      ok: true,
      recalculatedCount: recalculated.length,
      summary: victronProfitCalculator.getProfitSummary(),
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * GET /api/victron/vrm
 * Returns Victron VRM cloud energy balance, ML consumption forecast status, and active alarms (never raw token).
 */
router.get('/victron/vrm', (req, res) => {
  try {
    res.json(victronVrmClient.getStatus());
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * POST /api/victron/vrm/settings
 * Persist Victron VRM Access Token / forecast toggle in local SQLite and trigger immediate sync.
 */
router.post('/victron/vrm/settings', requireAdmin, express.json(), async (req, res) => {
  try {
    const vrm = await victronVrmClient.updateSettings(req.body || {});
    try {
      victronEssOptimizer.evaluate();
    } catch {
      // ignore
    }
    res.json({ ok: true, vrm });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * POST /api/victron/vrm/sync
 * Trigger immediate VRM API v2 refresh.
 */
router.post('/victron/vrm/sync', requireAdmin, async (req, res) => {
  try {
    const vrm = await victronVrmClient.sync();
    try {
      victronEssOptimizer.evaluate();
    } catch {
      // ignore
    }
    res.json({ ok: true, vrm });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * GET /api/roborock
 * Returns Roborock Saros 20 Sonic live status, rooms, consumables, and automation config.
 */
router.get('/roborock', (req, res) => {
  try {
    res.json(roborockService.getStatus());
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * POST /api/roborock/auth/request-code
 * Request 6-digit email verification code from Roborock cloud.
 */
router.post('/roborock/auth/request-code', requireAdmin, express.json(), async (req, res) => {
  try {
    const email = (req.body?.email || '').trim();
    if (!email) return res.status(400).json({ error: 'Sähköpostiosoite vaaditaan' });
    const result = await roborockService.requestCode(email);
    res.json(result);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

/**
 * POST /api/roborock/auth/verify-code
 * Verify 6-digit code, store session securely on roborock-bridge, and connect device.
 */
router.post('/roborock/auth/verify-code', requireAdmin, express.json(), async (req, res) => {
  try {
    const email = (req.body?.email || '').trim();
    const code = String(req.body?.code || '').trim();
    if (!email || !code) return res.status(400).json({ error: 'Sähköposti ja 6-numeroinen koodi vaaditaan' });
    const roborock = await roborockService.verifyCode(email, code);
    res.json({ ok: true, roborock });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

/**
 * POST /api/roborock/auth/logout
 * Clear stored Roborock session.
 */
router.post('/roborock/auth/logout', requireAdmin, async (req, res) => {
  try {
    const roborock = await roborockService.logout();
    res.json({ ok: true, roborock });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * POST /api/roborock/command
 * Send vacuum/dock control command (start, pause, stop, home, find, segment_clean, empty_dustbin, wash_mop, set_fan_power, set_water_box, refresh).
 */
router.post('/roborock/command', requireAdmin, express.json(), async (req, res) => {
  try {
    const { command, params } = req.body || {};
    if (!command) return res.status(400).json({ error: 'command vaaditaan' });
    const roborock = await roborockService.sendCommand(command, params);
    res.json({ ok: true, roborock });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

/**
 * POST /api/roborock/automation
 * Update Kotiäly Roborock automation rules (schedule, rooms, sauna guard, quiet hours, spot price limit, alerts).
 */
router.post('/roborock/automation', requireAdmin, express.json(), (req, res) => {
  try {
    const roborock = roborockService.updateAutomationSettings(req.body || {});
    res.json({ ok: true, roborock });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

module.exports = router;




