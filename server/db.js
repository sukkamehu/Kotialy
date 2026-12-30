const path = require('path');
const fs = require('fs');
require('dotenv').config();

// Use Node.js v22.5+ built-in sqlite (no native compilation required)
const { DatabaseSync } = require('node:sqlite');

const dbPath = process.env.DB_PATH || './data/kotialy.db';
const dbDir = path.dirname(dbPath);
if (!fs.existsSync(dbDir)) {
  fs.mkdirSync(dbDir, { recursive: true });
}

const db = new DatabaseSync(dbPath);

// Enable WAL mode for better performance
db.exec('PRAGMA journal_mode = WAL');
db.exec('PRAGMA synchronous = NORMAL');
db.exec('PRAGMA busy_timeout = 5000');

// ─── Schema ──────────────────────────────────────────────────────────────────

db.exec(`
  CREATE TABLE IF NOT EXISTS sensor_state (
    topic       TEXT PRIMARY KEY,
    value       TEXT,
    updated_at  INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS sensor_history (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    topic       TEXT NOT NULL,
    value       REAL NOT NULL,
    recorded_at INTEGER NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_history_topic_time
    ON sensor_history (topic, recorded_at);

  CREATE INDEX IF NOT EXISTS idx_sensor_history_recorded_at
    ON sensor_history (recorded_at);

  CREATE TABLE IF NOT EXISTS nordpool_prices (
    start_time INTEGER PRIMARY KEY,
    end_time   INTEGER NOT NULL,
    price      REAL    NOT NULL,
    currency   TEXT    NOT NULL,
    resolution INTEGER NOT NULL,
    area       TEXT    NOT NULL,
    fetched_at INTEGER NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_nordpool_start
    ON nordpool_prices (start_time);

  CREATE TABLE IF NOT EXISTS weather_forecast (
    source      TEXT    NOT NULL,
    time        INTEGER PRIMARY KEY,
    temperature REAL    NOT NULL,
    feels_like  REAL,
    humidity    REAL,
    wind_speed  REAL,
    wind_dir    REAL,
    symbol      TEXT,
    rain_mm     REAL,
    pressure    REAL,
    fetched_at  INTEGER NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_weather_time
    ON weather_forecast (time);

  CREATE TABLE IF NOT EXISTS daily_costs (
    date                   TEXT PRIMARY KEY,
    heat_consumption_kwh   REAL NOT NULL DEFAULT 0,
    dhw_consumption_kwh    REAL NOT NULL DEFAULT 0,
    cool_consumption_kwh   REAL NOT NULL DEFAULT 0,
    total_consumption_kwh  REAL NOT NULL DEFAULT 0,
    heat_production_kwh    REAL NOT NULL DEFAULT 0,
    dhw_production_kwh     REAL NOT NULL DEFAULT 0,
    total_production_kwh   REAL NOT NULL DEFAULT 0,
    cop                    REAL,
    spot_cost_eur          REAL NOT NULL DEFAULT 0,
    transfer_cost_eur      REAL NOT NULL DEFAULT 0,
    total_cost_eur         REAL NOT NULL DEFAULT 0,
    avg_price_cents_kwh    REAL,
    savings_eur            REAL NOT NULL DEFAULT 0,
    is_final               INTEGER NOT NULL DEFAULT 0,
    updated_at             INTEGER NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_daily_costs_date
    ON daily_costs (date);

  CREATE TABLE IF NOT EXISTS cost_settings (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS apc_settings (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS apc_logs (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    timestamp     INTEGER NOT NULL,
    action        TEXT NOT NULL,
    reason        TEXT NOT NULL,
    price_cents   REAL,
    outdoor_temp  REAL,
    buffer_temp   REAL,
    dhw_temp      REAL,
    directive     TEXT NOT NULL,
    details       TEXT
  );

  CREATE INDEX IF NOT EXISTS idx_apc_logs_time
    ON apc_logs (timestamp);

  CREATE TABLE IF NOT EXISTS herrfors_readings (
    start_time      INTEGER PRIMARY KEY,
    end_time        INTEGER NOT NULL,
    date_str        TEXT NOT NULL,
    consumption_kwh REAL,
    price           REAL,
    price_with_vat  REAL,
    temperature     REAL,
    fetched_at      INTEGER NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_herrfors_start
    ON herrfors_readings (start_time);

  CREATE INDEX IF NOT EXISTS idx_herrfors_date
    ON herrfors_readings (date_str);

  CREATE TABLE IF NOT EXISTS herrfors_settings (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS victron_settings (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS victron_daily_profit (
    date                        TEXT PRIMARY KEY,
    charge_ac_kwh               REAL NOT NULL DEFAULT 0,
    self_consume_kwh            REAL NOT NULL DEFAULT 0,
    feed_in_kwh                 REAL NOT NULL DEFAULT 0,
    charge_cost_eur             REAL NOT NULL DEFAULT 0,
    self_consume_savings_eur    REAL NOT NULL DEFAULT 0,
    feed_in_revenue_eur         REAL NOT NULL DEFAULT 0,
    soc_start_pct               REAL,
    soc_end_pct                 REAL,
    soc_delta_value_eur         REAL NOT NULL DEFAULT 0,
    battery_wear_eur            REAL NOT NULL DEFAULT 0,
    cashflow_net_eur            REAL NOT NULL DEFAULT 0,
    net_profit_eur              REAL NOT NULL DEFAULT 0,
    net_profit_after_wear_eur   REAL NOT NULL DEFAULT 0,
    avg_charge_cents_kwh        REAL,
    avg_self_consume_cents_kwh  REAL,
    avg_feed_in_cents_kwh       REAL,
    cycles                      REAL NOT NULL DEFAULT 0,
    samples_count               INTEGER NOT NULL DEFAULT 0,
    is_final                    INTEGER NOT NULL DEFAULT 0,
    updated_at                  INTEGER NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_victron_daily_profit_date
    ON victron_daily_profit (date);

  CREATE TABLE IF NOT EXISTS tapo_devices (
    id                 TEXT PRIMARY KEY,
    name               TEXT NOT NULL,
    ip                 TEXT NOT NULL,
    type               TEXT NOT NULL,
    state              TEXT NOT NULL DEFAULT 'OFF',
    power_w            REAL NOT NULL DEFAULT 0,
    today_energy_kwh   REAL NOT NULL DEFAULT 0,
    total_energy_kwh   REAL NOT NULL DEFAULT 0,
    voltage_v          REAL,
    current_a          REAL,
    auto_mode          TEXT NOT NULL DEFAULT 'auto',
    max_price_cents    REAL,
    min_temp_c         REAL,
    max_temp_c         REAL,
    temp_sensor_topic  TEXT,
    override_until     INTEGER DEFAULT 0,
    override_state     TEXT,
    last_seen          INTEGER,
    last_action_reason TEXT
  );

  CREATE TABLE IF NOT EXISTS push_subscriptions (
    endpoint     TEXT PRIMARY KEY,
    keys_p256dh  TEXT NOT NULL,
    keys_auth    TEXT NOT NULL,
    user_agent   TEXT,
    created_at   INTEGER NOT NULL,
    last_used_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS notification_settings (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS notification_history (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    type       TEXT NOT NULL,
    title      TEXT NOT NULL,
    body       TEXT NOT NULL,
    severity   TEXT NOT NULL DEFAULT 'info',
    created_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS outdoor_lights_settings (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS roborock_settings (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS sauna_sessions (
    id               INTEGER PRIMARY KEY AUTOINCREMENT,
    start_time       INTEGER NOT NULL,
    end_time         INTEGER,
    duration_minutes INTEGER,
    peak_temp        REAL,
    energy_kwh       REAL NOT NULL DEFAULT 0,
    cost_eur         REAL NOT NULL DEFAULT 0,
    avg_price_cents  REAL,
    status           TEXT NOT NULL DEFAULT 'completed'
  );

  CREATE INDEX IF NOT EXISTS idx_sauna_sessions_start
    ON sauna_sessions (start_time DESC);

  CREATE TABLE IF NOT EXISTS rtl433_devices (
    id            TEXT PRIMARY KEY,
    model         TEXT NOT NULL,
    channel       INTEGER,
    custom_name   TEXT,
    category      TEXT DEFAULT 'climate',
    location      TEXT,
    is_outdoor    INTEGER DEFAULT 0,
    is_ignored    INTEGER DEFAULT 0,
    last_seen     INTEGER,
    created_at    INTEGER NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_rtl433_devices_last_seen
    ON rtl433_devices (last_seen DESC);

  CREATE INDEX IF NOT EXISTS idx_notification_history_created
    ON notification_history (created_at DESC);
`);

// Safe migrations
try {
  db.exec(`ALTER TABLE herrfors_readings ADD COLUMN temperature REAL;`);
} catch {
  // column already exists
}
try {
  db.exec(`ALTER TABLE sauna_sessions ADD COLUMN notified_ready INTEGER DEFAULT 0;`);
} catch {
  // column already exists
}
try {
  db.exec(`ALTER TABLE daily_costs ADD COLUMN avg_outdoor_temp REAL;`);
} catch {
  // column already exists
}
try {
  db.exec(`ALTER TABLE daily_costs ADD COLUMN min_outdoor_temp REAL;`);
} catch {
  // column already exists
}
try {
  db.exec(`ALTER TABLE daily_costs ADD COLUMN max_outdoor_temp REAL;`);
} catch {
  // column already exists
}
for (const colSql of [
  'ALTER TABLE victron_daily_profit ADD COLUMN charge_dc_kwh REAL NOT NULL DEFAULT 0;',
  'ALTER TABLE victron_daily_profit ADD COLUMN discharge_dc_kwh REAL NOT NULL DEFAULT 0;',
  'ALTER TABLE victron_daily_profit ADD COLUMN realized_cogs_eur REAL NOT NULL DEFAULT 0;',
  'ALTER TABLE victron_daily_profit ADD COLUMN inv_end_kwh REAL;',
  'ALTER TABLE victron_daily_profit ADD COLUMN inv_end_cost_eur REAL;',
  'ALTER TABLE victron_daily_profit ADD COLUMN inv_avg_cents_kwh REAL;',
]) {
  try {
    db.exec(colSql);
  } catch {
    // column already exists
  }
}

// ─── Prepared Statements ─────────────────────────────────────────────────────
// node:sqlite uses ? placeholders and positional arguments

const stmtUpsertState = db.prepare(`
  INSERT INTO sensor_state (topic, value, updated_at)
  VALUES (?, ?, ?)
  ON CONFLICT(topic) DO UPDATE SET
    value = excluded.value,
    updated_at = excluded.updated_at
`);

const stmtInsertHistory = db.prepare(`
  INSERT INTO sensor_history (topic, value, recorded_at)
  VALUES (?, ?, ?)
`);

const stmtGetState = db.prepare(`SELECT * FROM sensor_state`);
const stmtGetSingleState = db.prepare(`SELECT topic, value, updated_at FROM sensor_state WHERE topic = ?`);

const stmtGetHistory = db.prepare(`
  SELECT topic, value, recorded_at
  FROM sensor_history
  WHERE topic = ?
    AND recorded_at >= ?
    AND recorded_at <= ?
  ORDER BY recorded_at ASC
`);

const stmtGetHistoryMulti = db.prepare(`
  SELECT topic, value, recorded_at
  FROM sensor_history
  WHERE topic IN (SELECT value FROM json_each(?))
    AND recorded_at >= ?
    AND recorded_at <= ?
  ORDER BY recorded_at ASC
`);

const stmtGetLatestHistory = db.prepare(`
  SELECT recorded_at FROM sensor_history
  WHERE topic = ?
  ORDER BY recorded_at DESC LIMIT 1
`);

const stmtUpsertDailyCost = db.prepare(`
  INSERT INTO daily_costs (
    date,
    heat_consumption_kwh,
    dhw_consumption_kwh,
    cool_consumption_kwh,
    total_consumption_kwh,
    heat_production_kwh,
    dhw_production_kwh,
    total_production_kwh,
    cop,
    spot_cost_eur,
    transfer_cost_eur,
    total_cost_eur,
    avg_price_cents_kwh,
    savings_eur,
    is_final,
    updated_at,
    avg_outdoor_temp,
    min_outdoor_temp,
    max_outdoor_temp
  ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  ON CONFLICT(date) DO UPDATE SET
    heat_consumption_kwh = excluded.heat_consumption_kwh,
    dhw_consumption_kwh = excluded.dhw_consumption_kwh,
    cool_consumption_kwh = excluded.cool_consumption_kwh,
    total_consumption_kwh = excluded.total_consumption_kwh,
    heat_production_kwh = excluded.heat_production_kwh,
    dhw_production_kwh = excluded.dhw_production_kwh,
    total_production_kwh = excluded.total_production_kwh,
    cop = excluded.cop,
    spot_cost_eur = excluded.spot_cost_eur,
    transfer_cost_eur = excluded.transfer_cost_eur,
    total_cost_eur = excluded.total_cost_eur,
    avg_price_cents_kwh = excluded.avg_price_cents_kwh,
    savings_eur = excluded.savings_eur,
    is_final = excluded.is_final,
    updated_at = excluded.updated_at,
    avg_outdoor_temp = COALESCE(excluded.avg_outdoor_temp, daily_costs.avg_outdoor_temp),
    min_outdoor_temp = COALESCE(excluded.min_outdoor_temp, daily_costs.min_outdoor_temp),
    max_outdoor_temp = COALESCE(excluded.max_outdoor_temp, daily_costs.max_outdoor_temp)
`);

const stmtGetDailyCosts = db.prepare(`
  SELECT * FROM daily_costs
  WHERE date >= ? AND date <= ?
  ORDER BY date ASC
`);

const stmtGetRecentDailyCosts = db.prepare(`
  SELECT * FROM daily_costs
  ORDER BY date DESC
  LIMIT ?
`);

const stmtGetDailyCostByDate = db.prepare(`
  SELECT * FROM daily_costs
  WHERE date = ?
`);

const stmtGetAllDailyCosts = db.prepare(`
  SELECT * FROM daily_costs
  ORDER BY date ASC
`);

const stmtGetMonthlySummaries = db.prepare(`
  SELECT 
    substr(date, 1, 7) AS month,
    COUNT(*) AS days_count,
    ROUND(SUM(total_consumption_kwh), 1) AS total_consumption_kwh,
    ROUND(SUM(total_production_kwh), 1) AS total_production_kwh,
    ROUND(SUM(total_cost_eur), 2) AS total_cost_eur,
    ROUND(SUM(savings_eur), 2) AS savings_eur
  FROM daily_costs
  GROUP BY substr(date, 1, 7)
  ORDER BY month DESC
`);

const stmtGetCostSettings = db.prepare(`SELECT key, value FROM cost_settings`);

const stmtUpsertCostSetting = db.prepare(`
  INSERT INTO cost_settings (key, value)
  VALUES (?, ?)
  ON CONFLICT(key) DO UPDATE SET value = excluded.value
`);

const stmtUpsertHerrforsReading = db.prepare(`
  INSERT INTO herrfors_readings (start_time, end_time, date_str, consumption_kwh, price, price_with_vat, temperature, fetched_at)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  ON CONFLICT(start_time) DO UPDATE SET
    end_time = excluded.end_time,
    date_str = excluded.date_str,
    consumption_kwh = COALESCE(excluded.consumption_kwh, herrfors_readings.consumption_kwh),
    price = COALESCE(excluded.price, herrfors_readings.price),
    price_with_vat = COALESCE(excluded.price_with_vat, herrfors_readings.price_with_vat),
    temperature = COALESCE(excluded.temperature, herrfors_readings.temperature),
    fetched_at = excluded.fetched_at
`);

const stmtGetHerrforsReadings = db.prepare(`
  SELECT start_time, end_time, date_str, consumption_kwh, price, price_with_vat, temperature, fetched_at
  FROM herrfors_readings
  WHERE start_time >= ? AND start_time <= ?
  ORDER BY start_time ASC
`);

const stmtGetHerrforsSettings = db.prepare(`SELECT key, value FROM herrfors_settings`);

const stmtUpsertHerrforsSetting = db.prepare(`
  INSERT INTO herrfors_settings (key, value)
  VALUES (?, ?)
  ON CONFLICT(key) DO UPDATE SET value = excluded.value
`);

const stmtGetVictronSettings = db.prepare(`SELECT key, value FROM victron_settings`);

const stmtUpsertVictronSetting = db.prepare(`
  INSERT INTO victron_settings (key, value)
  VALUES (?, ?)
  ON CONFLICT(key) DO UPDATE SET value = excluded.value
`);

const stmtGetHerrforsLatestReading = db.prepare(`
  SELECT start_time, date_str, consumption_kwh, price, temperature, fetched_at
  FROM herrfors_readings
  WHERE consumption_kwh IS NOT NULL
  ORDER BY start_time DESC
  LIMIT 1
`);

const stmtGetHerrforsCount = db.prepare(`SELECT COUNT(*) as count FROM herrfors_readings`);

// In-memory cache of recent sensor readings for spike detection: topic -> { value, ts }
const recentNumericReadings = new Map();

/**
 * Validates, normalizes, and sanitizes sensor values before persisting.
 * Filters out physical impossibilities (humidity > 100%, 45°C indoor spikes, etc.)
 */
function sanitizeSensorValue(topic, value) {
  if (value === null || value === undefined || value === '') return null;

  const lower = topic.toLowerCase();
  // Drop blacklisted/ignored devices located outside main property (e.g. Näytöllinen)
  if (lower.includes('naytollinen') || lower.includes('näytöllinen')) {
    return null;
  }

  const numVal = parseFloat(value);
  if (isNaN(numVal) || !isFinite(numVal)) {
    // Non-numeric state (e.g. 'ON', 'OFF', 'IDLE', JSON strings, etc.)
    return { isNumeric: false, value: String(value) };
  }

  let val = numVal;

  // 1. Relative Humidity (% RH) — strictly 0% to 100%
  if (lower.includes('humidity') || lower.includes('kosteus')) {
    // Some Tuya sensors report 0.1% resolution (e.g. 450 -> 45.0%, 1000 -> 100%)
    if (val > 100 && val <= 1000) {
      val = val / 10;
    }
    // Small boundary margin clamping (e.g. 100.1 -> 100)
    if (val > 100 && val <= 102) {
      val = 100;
    }
    if (val < 0 || val > 100) {
      return null; // Reject corrupted humidity packet
    }
    val = Math.round(val * 10) / 10;
    return { isNumeric: true, value: val };
  }

  // 2. Battery percentage (%) — 0% to 100% (exclude Victron battery power/current/voltage/temp/delta topics)
  if (
    !lower.startsWith('victron/') &&
    (lower.includes('battery') || lower.includes('paristo'))
  ) {
    if (val < 0 || val > 100) return null;
    return { isNumeric: true, value: Math.round(val) };
  }

  // 3. Temperatures (°C)
  if (
    lower.includes('temp') ||
    lower.includes('temperature') ||
    lower.includes('lampotila') ||
    lower.includes('lampo') ||
    lower.includes('l_mp_')
  ) {
    // 3a. Sauna sensor: can legitimately reach up to 125 °C
    if (lower.includes('sauna')) {
      if (val < -20 || val > 130) return null;
      val = Math.round(val * 10) / 10;
      return { isNumeric: true, value: val };
    }

    // 3b. Electronic / relay device internal temperature (device_temp)
    if (lower.includes('device_temp')) {
      if (val < -20 || val > 95) return null;
      val = Math.round(val * 10) / 10;
      return { isNumeric: true, value: val };
    }

    // 3c. Water / Heat pump piping & refrigeration circuit
    if (
      lower.includes('dhw') ||
      lower.includes('buffer') ||
      lower.includes('inlet') ||
      lower.includes('outlet') ||
      lower.includes('discharge') ||
      lower.includes('pipe') ||
      lower.includes('z1') ||
      lower.includes('z2') ||
      lower.includes('water') ||
      lower.includes('curve')
    ) {
      if (val < -30 || val > 95) return null;
      val = Math.round(val * 10) / 10;
      return { isNumeric: true, value: val };
    }

    // 3d. Outdoor ambient temperature
    if (lower.includes('outside') || lower.includes('ulko') || lower.includes('weather')) {
      if (val < -50 || val > 50) return null;
      val = Math.round(val * 10) / 10;
      return { isNumeric: true, value: val };
    }

    // 3e. Indoor room temperatures (Alakerta, Työhuone, Autotalli, Varasto, etc.)
    // Handle Tuya unscaled deci-celsius (e.g. 215 -> 21.5)
    if (val > 100 && val <= 1000) {
      val = val / 10;
    }

    // Indoor rooms should strictly be within physical bounds [-10, 42] °C
    if (val < -10 || val > 42) {
      return null; // Corrupt packet / anomalous spike rejected
    }

    // Spike filter: If ambient sensor jumps by >= 10 °C in < 3 minutes compared to recent reading, reject glitch
    // (Skip spike rejection for target/setpoint topics)
    const isTarget = lower.includes('target') || lower.includes('set');
    const now = Date.now();
    const prev = recentNumericReadings.get(topic);
    if (!isTarget && prev && now - prev.ts < 3 * 60 * 1000) {
      const delta = Math.abs(val - prev.value);
      if (delta >= 10.0) {
        console.warn(`[DB] Spike rejected for ${topic}: ${val}°C (prev ${prev.value}°C, Δ=${delta.toFixed(1)}°C)`);
        return null;
      }
    }

    val = Math.round(val * 10) / 10;
    recentNumericReadings.set(topic, { value: val, ts: now });
    return { isNumeric: true, value: val };
  }

  // 4. Power (W or kW) — allow high-power battery discharge & 3-phase grid export (e.g. MultiPlus -4.5 kW, 3x35A)
  if (lower.includes('power') || lower.includes('teho')) {
    if (val < -25000 || val > 50000) return null;
    return { isNumeric: true, value: val };
  }

  // 5. Voltage (V)
  if (lower.includes('voltage') || lower.includes('jannite')) {
    if (val < 0 || val > 300) return null;
    return { isNumeric: true, value: Math.round(val * 10) / 10 };
  }

  // 6. Current (A) — allow negative discharge/export currents & high DC currents on 48V Victron battery bank
  if (lower.includes('current') || lower.includes('virta')) {
    const maxAbsA = lower.startsWith('victron/') ? 500 : 100;
    if (val < -maxAbsA || val > maxAbsA) return null;
    return { isNumeric: true, value: Math.round(val * 1000) / 1000 };
  }

  // 7. COP (Coefficient of performance)
  if (lower === 'cop' || lower.endsWith('/cop')) {
    if (val < 0 || val > 15) return null;
    return { isNumeric: true, value: Math.round(val * 100) / 100 };
  }

  return { isNumeric: true, value: numVal };
}

// ─── Public API ──────────────────────────────────────────────────────────────

/**
 * Update the current state for a topic.
 */
function updateState(topic, value) {
  try {
    const sanitized = sanitizeSensorValue(topic, value);
    if (sanitized === null) {
      // Outlier / invalid value rejected
      return;
    }
    const finalVal = sanitized.isNumeric ? String(sanitized.value) : String(value);
    stmtUpsertState.run(topic, finalVal, Date.now());
  } catch (err) {
    console.error(`[DB] updateState failed for ${topic}:`, err.message);
  }
}

/**
 * Append a history record for numeric topics.
 */
function appendHistory(topic, value) {
  const sanitized = sanitizeSensorValue(topic, value);
  if (!sanitized || !sanitized.isNumeric) return;
  try {
    stmtInsertHistory.run(topic, sanitized.value, Date.now());
  } catch (err) {
    console.error(`[DB] appendHistory failed for ${topic}:`, err.message);
  }
}

/**
 * Append history only if enough time has passed since the last record.
 */
function maybeAppendHistory(topic, value, intervalMs = 60_000) {
  try {
    const sanitized = sanitizeSensorValue(topic, value);
    if (!sanitized || !sanitized.isNumeric) return false;

    const effectiveInterval = Number.isFinite(intervalMs) && intervalMs >= 0 ? intervalMs : 60_000;
    const last = stmtGetLatestHistory.get(topic);
    if (!last || Date.now() - Number(last.recorded_at) >= effectiveInterval) {
      appendHistory(topic, sanitized.value);
      return true;
    }
  } catch (err) {
    console.error(`[DB] maybeAppendHistory failed for ${topic}:`, err.message);
  }
  return false;
}

/**
 * Get the full current state as { topic: { value, updated_at } }
 */
function getFullState() {
  const rows = stmtGetState.all();
  const state = {};
  for (const row of rows) {
    state[row.topic] = { value: row.value, updated_at: Number(row.updated_at) };
  }
  return state;
}

/**
 * Get the state for a single topic.
 */
function getState(topic) {
  try {
    return stmtGetSingleState.get(topic) || null;
  } catch (err) {
    console.error(`[DB] getState failed for ${topic}:`, err.message);
    return null;
  }
}

/**
 * Get history for a single topic between from/to Unix ms timestamps.
 */
function getTopicHistory(topic, from, to) {
  return stmtGetHistory.all(topic, from, to).map((r) => ({
    topic: r.topic,
    value: Number(r.value),
    recorded_at: Number(r.recorded_at),
  }));
}

/**
 * Get history for multiple topics.
 */
function getMultiTopicHistory(topicsArray, from, to) {
  return stmtGetHistoryMulti.all(JSON.stringify(topicsArray), from, to).map((r) => ({
    topic: r.topic,
    value: Number(r.value),
    recorded_at: Number(r.recorded_at),
  }));
}

/**
 * Upsert daily cost entry.
 */
function upsertDailyCost(cost) {
  stmtUpsertDailyCost.run(
    cost.date,
    cost.heat_consumption_kwh || 0,
    cost.dhw_consumption_kwh || 0,
    cost.cool_consumption_kwh || 0,
    cost.total_consumption_kwh || 0,
    cost.heat_production_kwh || 0,
    cost.dhw_production_kwh || 0,
    cost.total_production_kwh || 0,
    cost.cop != null ? cost.cop : null,
    cost.spot_cost_eur || 0,
    cost.transfer_cost_eur || 0,
    cost.total_cost_eur || 0,
    cost.avg_price_cents_kwh != null ? cost.avg_price_cents_kwh : null,
    cost.savings_eur || 0,
    cost.is_final ? 1 : 0,
    cost.updated_at || Date.now(),
    cost.avg_outdoor_temp != null ? cost.avg_outdoor_temp : null,
    cost.min_outdoor_temp != null ? cost.min_outdoor_temp : null,
    cost.max_outdoor_temp != null ? cost.max_outdoor_temp : null
  );
}

const stmtOutdoorTempStats = db.prepare(`
  SELECT
    ROUND(AVG(value), 1) AS avg_temp,
    ROUND(MIN(value), 1) AS min_temp,
    ROUND(MAX(value), 1) AS max_temp,
    COUNT(*) AS cnt
  FROM sensor_history
  WHERE topic = 'main/Outside_Temp' AND recorded_at >= ? AND recorded_at <= ?
`);

const stmtHerrforsTempStats = db.prepare(`
  SELECT
    ROUND(AVG(temperature), 1) AS avg_temp,
    ROUND(MIN(temperature), 1) AS min_temp,
    ROUND(MAX(temperature), 1) AS max_temp,
    COUNT(*) AS cnt
  FROM herrfors_readings
  WHERE date_str = ? AND temperature IS NOT NULL
`);

const stmtUpdateDailyOutdoorTemp = db.prepare(`
  UPDATE daily_costs
  SET avg_outdoor_temp = ?, min_outdoor_temp = ?, max_outdoor_temp = ?
  WHERE date = ?
`);

/**
 * Get outdoor temperature stats (avg, min, max) for a day from main/Outside_Temp history,
 * falling back to herrfors_readings if sensor_history has no points for that date.
 */
function getDailyOutdoorTempStats(startMs, endMs, dateStr) {
  const row = stmtOutdoorTempStats.get(startMs, endMs);
  if (row && row.cnt > 0 && row.avg_temp != null) {
    return {
      avg_outdoor_temp: Number(row.avg_temp),
      min_outdoor_temp: Number(row.min_temp),
      max_outdoor_temp: Number(row.max_temp),
    };
  }
  if (dateStr) {
    const hRow = stmtHerrforsTempStats.get(dateStr);
    if (hRow && hRow.cnt > 0 && hRow.avg_temp != null) {
      return {
        avg_outdoor_temp: Number(hRow.avg_temp),
        min_outdoor_temp: Number(hRow.min_temp),
        max_outdoor_temp: Number(hRow.max_temp),
      };
    }
  }
  return { avg_outdoor_temp: null, min_outdoor_temp: null, max_outdoor_temp: null };
}

/**
 * Backfill missing outdoor temperature stats in daily_costs from sensor_history / herrfors_readings.
 */
function backfillDailyOutdoorTemps() {
  const missing = db.prepare(`SELECT date FROM daily_costs WHERE avg_outdoor_temp IS NULL`).all();
  let updated = 0;
  for (const row of missing) {
    const [y, m, d] = row.date.split('-').map(Number);
    const startMs = new Date(y, m - 1, d, 0, 0, 0, 0).getTime();
    const endMs = new Date(y, m - 1, d, 23, 59, 59, 999).getTime();
    const stats = getDailyOutdoorTempStats(startMs, endMs, row.date);
    if (stats.avg_outdoor_temp != null) {
      stmtUpdateDailyOutdoorTemp.run(
        stats.avg_outdoor_temp,
        stats.min_outdoor_temp,
        stats.max_outdoor_temp,
        row.date
      );
      updated++;
    }
  }
  return updated;
}

/**
 * Get daily costs for a date range or latest N days.
 */
function getDailyCosts(startDate, endDate, limit = 30) {
  if (startDate && endDate) {
    return stmtGetDailyCosts.all(startDate, endDate);
  }
  if (limit === 'all' || limit === 0 || limit >= 9999) {
    return stmtGetAllDailyCosts.all();
  }
  const rows = stmtGetRecentDailyCosts.all(limit);
  return rows.reverse(); // chronological order
}

/**
 * Get monthly aggregated cost summaries.
 */
function getMonthlySummaries() {
  const rows = stmtGetMonthlySummaries.all();
  return rows.map((r) => {
    const cop = r.total_consumption_kwh > 0
      ? Number((r.total_production_kwh / r.total_consumption_kwh).toFixed(2))
      : null;
    const avg_price_cents_kwh = r.total_consumption_kwh > 0
      ? Number(((r.total_cost_eur / r.total_consumption_kwh) * 100).toFixed(2))
      : null;
    return {
      month: r.month,
      days_count: r.days_count,
      total_cost_eur: r.total_cost_eur,
      total_consumption_kwh: r.total_consumption_kwh,
      total_production_kwh: r.total_production_kwh,
      savings_eur: r.savings_eur,
      cop,
      avg_price_cents_kwh,
    };
  });
}

/**
 * Get single day cost.
 */
function getDailyCost(dateStr) {
  return stmtGetDailyCostByDate.get(dateStr) || null;
}

/**
 * Get cost settings with defaults.
 */
function getCostSettings() {
  const rows = stmtGetCostSettings.all();
  const settings = {
    margin_cents_kwh: 0.286,         // 0.286 c/kWh välityspalkkio (sis. alv)
    transfer_mode: 'day_night',       // 'flat' | 'day_night'
    transfer_cents_kwh: 4.50,        // Yksiaikainen siirtohinta (fallback)
    transfer_day_cents_kwh: 5.11,    // Päiväsiirto klo 07–22 (alv 25,5 %)
    transfer_night_cents_kwh: 3.12,  // Yösiirto klo 22–07 (alv 25,5 %)
    fuse_size: '35A',                // Sulakekoko (3x35A)
    monthly_base_fee_eur: 0,         // Kiinteää perusmaksua ei lasketa lämmityksen kuluihin
    vat_percent: 25.5,               // ALV 25.5%
  };
  for (const r of rows) {
    if (r.key === 'transfer_mode' || r.key === 'fuse_size') {
      settings[r.key] = r.value;
    } else {
      const n = parseFloat(r.value);
      if (!isNaN(n)) settings[r.key] = n;
    }
  }
  return settings;
}

/**
 * Update single cost setting.
 */
function updateCostSetting(key, value) {
  stmtUpsertCostSetting.run(key, String(value));
}

const stmtGetApcSettings = db.prepare(`SELECT key, value FROM apc_settings`);

const stmtUpsertApcSetting = db.prepare(`
  INSERT INTO apc_settings (key, value)
  VALUES (?, ?)
  ON CONFLICT(key) DO UPDATE SET value = excluded.value
`);

const stmtInsertApcLog = db.prepare(`
  INSERT INTO apc_logs (timestamp, action, reason, price_cents, outdoor_temp, buffer_temp, dhw_temp, directive, details)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
`);

const stmtGetApcLogs = db.prepare(`
  SELECT * FROM apc_logs
  ORDER BY timestamp DESC
  LIMIT ?
`);

/**
 * Get APC settings with defaults.
 */
function getApcSettings() {
  const rows = stmtGetApcSettings.all();
  const settings = {
    enabled: true,
    mode: 'balanced', // 'balanced' | 'eco' | 'comfort' | 'dhw_only'
    base_z1_shift: 0,
    buffer_boost_c: 3,
    buffer_setback_c: -2,
    dhw_target_c: 50,
    dhw_boost_target_c: 50,
    dhw_normal_target_c: 48,
    dhw_min_c: 44,
    dhw_boost_on_cheap: true,
    cheap_threshold_cents: 3.0,
    peak_threshold_cents: 20.0,
    dhw_duration_hours: 2,
    override_until: 0,
    override_directive: null,
    heating_cutoff_c: 13,
    prevent_curve_shift_above_cutoff: true,
    floor_pump_mode: 'auto', // 'auto' | 'constant_on' | 'constant_off'
    floor_pump_summer_cutoff_temp: 20.0,
    floor_pump_summer_pulse_enabled: true,
    floor_pump_anti_seize_enabled: true,
    floor_pump_override_until: 0,
    floor_pump_override_state: null,
    upstairs_pump_mode: 'auto', // 'auto' | 'constant_on' | 'constant_off'
    upstairs_pump_target_temp: 21.3,
    upstairs_pump_temp_hysteresis: 0.3,
    upstairs_pump_summer_cutoff_temp: 18.0,
    upstairs_pump_anti_seize_enabled: true,
    upstairs_pump_price_setback_enabled: true,
    upstairs_pump_override_until: 0,
    upstairs_pump_override_state: null,
    upstairs_pump_device_id: 'bfb6ed442015162bc97kca',
    // LKV (Käyttövesi) circulation pump settings
    dhw_pump_mode: 'auto', // 'auto' | 'constant_on' | 'constant_off'
    dhw_pump_night_start: 23,
    dhw_pump_night_end: 6,
    dhw_pump_cycle_on_minutes: 4,
    dhw_pump_cycle_off_minutes: 20,
    dhw_pump_min_tank_temp: 40.0,
    dhw_pump_price_setback_enabled: true,
    dhw_pump_anti_seize_enabled: true,
    dhw_pump_weekend_continuous: true,
    upstairs_pump_weekend_continuous: true,
    dhw_pump_dhw_pause_enabled: true,
    dhw_pump_post_dhw_prime_enabled: true,
    dhw_pump_buffer_protect_enabled: true,
    dhw_pump_buffer_protect_temp: 28.0,
    upstairs_pump_dhw_pause_enabled: true,
    upstairs_pump_post_dhw_prime_enabled: true,
    upstairs_pump_buffer_protect_enabled: true,
    upstairs_pump_buffer_protect_temp: 28.0,
    dhw_pump_override_until: 0,
    dhw_pump_override_state: null,
    dhw_pump_device_id: 'bfb6ed442015162bc97kca',
    defrost_cable_mode: 'auto', // 'auto' | 'constant_on' | 'constant_off'
    defrost_cable_temp_threshold: 2.0,
    defrost_cable_hard_freeze_temp: -5.0,
    defrost_cable_defrost_runover_min: 20,
    defrost_cable_override_until: 0,
    defrost_cable_override_state: null,
    quiet_mode_auto_enabled: true,
    quiet_mode_level_3_temp: 3.0,
    quiet_mode_level_2_temp: 0.0,
    quiet_mode_level_1_temp: -5.0,
    smart_cycling_enabled: true,
    smart_cycling_charge_boost_c: 3.0,
    smart_cycling_min_rest_min: 60,
    smart_cycling_rest_setback_c: -2.0,
    smart_cycling_max_run_min: 75,
    indoor_feedback_enabled: true,
    indoor_target_temp_c: 21.3,
    indoor_boost_delta_c: 1.5,
    indoor_min_temp_c: 20.5,
    smart_sterilization_enabled: true,
    sterilization_min_days: 7,
    sterilization_max_days: 14,
    sterilization_target_c: 60,
    sterilization_hold_min: 15,
    tuya_plug_mode: 'auto', // 'auto' | 'constant_on' | 'constant_off'
    tuya_plug_max_price_cents: 12.0,
    tuya_plug_device_id: 'bf48a78786f87488b4otcg',
    mitsu_mode: 'smart_assist', // 'smart_assist' | 'fan_only' | 'cool' | 'heat' | 'off'
    mitsu_frost_assist_temp: -12.0,
    mitsu_max_price_cents: 20.0,
    mitsu_heat_target_c: 21.0,
    mitsu_cool_target_c: 23.0,
    mitsu_override_until: 0,
    mitsu_override_state: null,
    tuya_plug_override_until: 0,
    tuya_plug_override_state: null,
    compressor_exercise_enabled: true,
    compressor_exercise_interval_days: 30,
    compressor_exercise_min_run_min: 15,
    compressor_exercise_max_price_cents: 10.0,
    away_mode_enabled: false,
    away_mode_until: 0,
    away_mode_temp_drop_c: 2.0,
    away_mode_preheat_hours: 6,
  };

  for (const r of rows) {
    if (r.key === 'enabled') {
      settings.enabled = r.value === '1' || r.value === 'true';
    } else if (r.key === 'smart_sterilization_enabled') {
      settings.smart_sterilization_enabled = r.value === '1' || r.value === 'true';
    } else if (r.key === 'compressor_exercise_enabled') {
      settings.compressor_exercise_enabled = r.value === '1' || r.value === 'true';
    } else if (r.key === 'dhw_boost_on_cheap') {
      settings.dhw_boost_on_cheap = r.value === '1' || r.value === 'true';
    } else if (r.key === 'prevent_curve_shift_above_cutoff') {
      settings.prevent_curve_shift_above_cutoff = r.value === '1' || r.value === 'true';
    } else if (r.key === 'quiet_mode_auto_enabled') {
      settings.quiet_mode_auto_enabled = r.value === '1' || r.value === 'true';
    } else if (r.key === 'smart_cycling_enabled') {
      settings.smart_cycling_enabled = r.value === '1' || r.value === 'true';
    } else if (r.key === 'indoor_feedback_enabled') {
      settings.indoor_feedback_enabled = r.value === '1' || r.value === 'true';
    } else if (r.key === 'away_mode_enabled') {
      settings.away_mode_enabled = r.value === '1' || r.value === 'true';
    } else if (r.key === 'away_mode_until') {
      settings.away_mode_until = Number(r.value) || 0;
    } else if (r.key === 'away_mode_temp_drop_c') {
      const n = Number(r.value);
      if (isFinite(n)) settings.away_mode_temp_drop_c = Math.max(0.5, Math.min(5.0, n));
    } else if (r.key === 'away_mode_preheat_hours') {
      const n = Number(r.value);
      if (isFinite(n)) settings.away_mode_preheat_hours = Math.max(0, Math.min(24, n));
    } else if (r.key === 'floor_pump_anti_seize_enabled') {
      settings.floor_pump_anti_seize_enabled = r.value === '1' || r.value === 'true';
    } else if (r.key === 'floor_pump_summer_pulse_enabled') {
      settings.floor_pump_summer_pulse_enabled = r.value === '1' || r.value === 'true';
    } else if (r.key === 'upstairs_pump_anti_seize_enabled' || r.key === 'dhw_pump_anti_seize_enabled') {
      const val = r.value === '1' || r.value === 'true';
      settings.upstairs_pump_anti_seize_enabled = val;
      settings.dhw_pump_anti_seize_enabled = val;
    } else if (r.key === 'upstairs_pump_price_setback_enabled' || r.key === 'dhw_pump_price_setback_enabled') {
      const val = r.value === '1' || r.value === 'true';
      settings.upstairs_pump_price_setback_enabled = val;
      settings.dhw_pump_price_setback_enabled = val;
    } else if (r.key === 'upstairs_pump_weekend_continuous' || r.key === 'dhw_pump_weekend_continuous') {
      const val = r.value === '1' || r.value === 'true';
      settings.upstairs_pump_weekend_continuous = val;
      settings.dhw_pump_weekend_continuous = val;
    } else if (r.key === 'upstairs_pump_dhw_pause_enabled' || r.key === 'dhw_pump_dhw_pause_enabled') {
      const val = r.value === '1' || r.value === 'true';
      settings.upstairs_pump_dhw_pause_enabled = val;
      settings.dhw_pump_dhw_pause_enabled = val;
    } else if (r.key === 'upstairs_pump_post_dhw_prime_enabled' || r.key === 'dhw_pump_post_dhw_prime_enabled') {
      const val = r.value === '1' || r.value === 'true';
      settings.upstairs_pump_post_dhw_prime_enabled = val;
      settings.dhw_pump_post_dhw_prime_enabled = val;
    } else if (r.key === 'upstairs_pump_buffer_protect_enabled' || r.key === 'dhw_pump_buffer_protect_enabled') {
      const val = r.value === '1' || r.value === 'true';
      settings.upstairs_pump_buffer_protect_enabled = val;
      settings.dhw_pump_buffer_protect_enabled = val;
    } else if (r.key === 'upstairs_pump_buffer_protect_temp' || r.key === 'dhw_pump_buffer_protect_temp') {
      const n = parseFloat(r.value);
      if (!isNaN(n)) {
        settings.upstairs_pump_buffer_protect_temp = n;
        settings.dhw_pump_buffer_protect_temp = n;
      }
    } else if (
      r.key === 'mode' ||
      r.key === 'override_directive' ||
      r.key === 'floor_pump_mode' ||
      r.key === 'floor_pump_override_state' ||
      r.key === 'upstairs_pump_mode' ||
      r.key === 'upstairs_pump_override_state' ||
      r.key === 'upstairs_pump_device_id' ||
      r.key === 'dhw_pump_mode' ||
      r.key === 'dhw_pump_override_state' ||
      r.key === 'dhw_pump_device_id' ||
      r.key === 'defrost_cable_mode' ||
      r.key === 'defrost_cable_override_state' ||
      r.key === 'tuya_plug_mode' ||
      r.key === 'tuya_plug_override_state' ||
      r.key === 'tuya_plug_device_id' ||
      r.key === 'mitsu_mode' ||
      r.key === 'mitsu_override_state'
    ) {
      settings[r.key] = r.value;
      if (r.key === 'dhw_pump_mode') settings.upstairs_pump_mode = r.value;
      if (r.key === 'upstairs_pump_mode') settings.dhw_pump_mode = r.value;
      if (r.key === 'dhw_pump_override_state') settings.upstairs_pump_override_state = r.value;
      if (r.key === 'upstairs_pump_override_state') settings.dhw_pump_override_state = r.value;
    } else {
      const n = parseFloat(r.value);
      if (!isNaN(n)) settings[r.key] = n;
    }
  }
  return settings;
}

/**
 * Update single APC setting.
 */
function updateApcSetting(key, value) {
  stmtUpsertApcSetting.run(key, String(value));
}

/**
 * Insert an APC activity log entry.
 */
function insertApcLog({ action, reason, price_cents = null, outdoor_temp = null, buffer_temp = null, dhw_temp = null, directive = 'NORMAL', details = null }) {
  stmtInsertApcLog.run(
    Date.now(),
    action,
    reason,
    price_cents != null ? price_cents : null,
    outdoor_temp != null ? outdoor_temp : null,
    buffer_temp != null ? buffer_temp : null,
    dhw_temp != null ? dhw_temp : null,
    directive,
    details ? (typeof details === 'object' ? JSON.stringify(details) : String(details)) : null
  );
}

/**
 * Get recent APC logs.
 */
function getApcLogs(limit = 50) {
  return stmtGetApcLogs.all(limit).map((r) => ({
    id: r.id,
    timestamp: Number(r.timestamp),
    action: r.action,
    reason: r.reason,
    price_cents: r.price_cents != null ? Number(r.price_cents) : null,
    outdoor_temp: r.outdoor_temp != null ? Number(r.outdoor_temp) : null,
    buffer_temp: r.buffer_temp != null ? Number(r.buffer_temp) : null,
    dhw_temp: r.dhw_temp != null ? Number(r.dhw_temp) : null,
    directive: r.directive,
    details: r.details ? (() => { try { return JSON.parse(r.details); } catch { return r.details; } })() : null,
  }));
}

/**
 * Calculate compressor cycles, running hours, daily averages, and forecasts.
 */
function getCompressorAnalytics(days = 7) {
  const now = new Date();
  const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const historyStart = todayStart - (days * 24 * 60 * 60 * 1000);

  // 1. Current state
  const state = getFullState();
  const currentCounter = state['main/Operations_Counter']?.value ? parseFloat(state['main/Operations_Counter'].value) : null;
  const currentHours = state['main/Operations_Hours']?.value ? parseFloat(state['main/Operations_Hours'].value) : null;
  const currentFreq = state['main/Compressor_Freq']?.value ? parseFloat(state['main/Compressor_Freq'].value) : null;
  const hpState = state['main/Heatpump_State']?.value ?? '0';

  // 2. Query history
  const counterRows = getTopicHistory('main/Operations_Counter', historyStart, Date.now());
  const hoursRows = getTopicHistory('main/Operations_Hours', historyStart, Date.now());

  // 3. Find baseline at midnight
  let todayStartCounter = null;
  let todayStartHours = null;

  const beforeTodayCounters = counterRows.filter(r => r.recorded_at <= todayStart);
  if (beforeTodayCounters.length > 0) {
    todayStartCounter = beforeTodayCounters[beforeTodayCounters.length - 1].value;
  } else {
    const todayCounters = counterRows.filter(r => r.recorded_at >= todayStart);
    if (todayCounters.length > 0) {
      todayStartCounter = todayCounters[0].value;
    } else if (currentCounter != null) {
      todayStartCounter = currentCounter;
    }
  }

  const beforeTodayHours = hoursRows.filter(r => r.recorded_at <= todayStart);
  if (beforeTodayHours.length > 0) {
    todayStartHours = beforeTodayHours[beforeTodayHours.length - 1].value;
  } else {
    const todayHoursRows = hoursRows.filter(r => r.recorded_at >= todayStart);
    if (todayHoursRows.length > 0) {
      todayStartHours = todayHoursRows[0].value;
    } else if (currentHours != null) {
      todayStartHours = currentHours;
    }
  }

  // Today metrics
  const cyclesToday = (currentCounter != null && todayStartCounter != null)
    ? Math.max(0, Math.round(currentCounter - todayStartCounter))
    : 0;
  const hoursToday = (currentHours != null && todayStartHours != null)
    ? Math.max(0, Math.round((currentHours - todayStartHours) * 10) / 10)
    : 0;
  const avgCycleHoursToday = (cyclesToday > 0 && hoursToday > 0)
    ? Math.round((hoursToday / cyclesToday) * 10) / 10
    : null;

  const elapsedMs = Math.max(60000, Date.now() - todayStart);
  const elapsedHours = elapsedMs / (3600 * 1000);

  // Daily historical breakdown
  const dailyBreakdown = [];
  let totalDailyCycles = 0;
  let totalDailyHours = 0;
  let completedDaysCount = 0;

  for (let d = days; d >= 1; d--) {
    const dStart = todayStart - d * 24 * 60 * 60 * 1000;
    const dEnd = dStart + 24 * 60 * 60 * 1000;
    const dDate = new Date(dStart);
    const dDateStr = `${dDate.getFullYear()}-${String(dDate.getMonth() + 1).padStart(2, '0')}-${String(dDate.getDate()).padStart(2, '0')}`;

    const cAtStart = counterRows.filter(r => r.recorded_at <= dStart).pop() || counterRows.find(r => r.recorded_at >= dStart && r.recorded_at <= dEnd);
    const cAtEnd = counterRows.filter(r => r.recorded_at <= dEnd).pop();

    const hAtStart = hoursRows.filter(r => r.recorded_at <= dStart).pop() || hoursRows.find(r => r.recorded_at >= dStart && r.recorded_at <= dEnd);
    const hAtEnd = hoursRows.filter(r => r.recorded_at <= dEnd).pop();

    if (cAtStart && cAtEnd && cAtEnd.value >= cAtStart.value) {
      const dayCycles = Math.round(cAtEnd.value - cAtStart.value);
      const dayHours = (hAtStart && hAtEnd && hAtEnd.value >= hAtStart.value) ? Math.round((hAtEnd.value - hAtStart.value) * 10) / 10 : 0;
      const dayAvg = dayCycles > 0 && dayHours > 0 ? Math.round((dayHours / dayCycles) * 10) / 10 : null;

      dailyBreakdown.push({
        date: dDateStr,
        timestamp: dStart,
        cycles: dayCycles,
        hours: dayHours,
        avgCycleHours: dayAvg,
      });

      totalDailyCycles += dayCycles;
      totalDailyHours += dayHours;
      completedDaysCount++;
    }
  }

  // Daily averages
  const avgCyclesPerDay = completedDaysCount > 0
    ? Math.round((totalDailyCycles / completedDaysCount) * 10) / 10
    : (cyclesToday > 0 && elapsedHours > 4 ? Math.round((cyclesToday / elapsedHours) * 24 * 10) / 10 : null);
  const avgHoursPerDay = completedDaysCount > 0
    ? Math.round((totalDailyHours / completedDaysCount) * 10) / 10
    : (hoursToday > 0 && elapsedHours > 4 ? Math.round((hoursToday / elapsedHours) * 24 * 10) / 10 : null);
  const avgCycleDuration = (avgHoursPerDay && avgCyclesPerDay && avgCyclesPerDay > 0)
    ? Math.round((avgHoursPerDay / avgCyclesPerDay) * 10) / 10
    : null;

  // 24h forecast for today
  let forecastCycles = null;
  let forecastHours = null;

  if (elapsedHours >= 1.5) {
    const rawCycleForecast = (cyclesToday / elapsedHours) * 24;
    const rawHoursForecast = (hoursToday / elapsedHours) * 24;

    if (avgCyclesPerDay != null && elapsedHours < 14) {
      const weightToday = elapsedHours / 24;
      const weightHist = 1 - weightToday;
      forecastCycles = Math.round(rawCycleForecast * weightToday + avgCyclesPerDay * weightHist);
      forecastHours = Math.round((rawHoursForecast * weightToday + avgHoursPerDay * weightHist) * 10) / 10;
    } else {
      forecastCycles = Math.round(rawCycleForecast);
      forecastHours = Math.round(rawHoursForecast * 10) / 10;
    }
  } else if (avgCyclesPerDay != null) {
    forecastCycles = Math.round(avgCyclesPerDay);
    forecastHours = avgHoursPerDay;
  }

  const lifetimeAvgCycleHours = (currentHours != null && currentCounter != null && currentCounter > 0)
    ? Math.round((currentHours / currentCounter) * 10) / 10
    : null;

  return {
    current: {
      operationsCounter: currentCounter,
      operationsHours: currentHours,
      compressorFreq: currentFreq,
      heatpumpState: hpState,
    },
    today: {
      cycles: cyclesToday,
      hours: hoursToday,
      avgCycleHours: avgCycleHoursToday,
      elapsedHours: Math.round(elapsedHours * 10) / 10,
      forecastCycles: Math.max(cyclesToday, forecastCycles ?? cyclesToday),
      forecastHours: Math.max(hoursToday, forecastHours ?? hoursToday),
    },
    dailyAverage: {
      avgCyclesPerDay: avgCyclesPerDay ?? (cyclesToday > 0 ? cyclesToday : null),
      avgHoursPerDay: avgHoursPerDay ?? (hoursToday > 0 ? hoursToday : null),
      avgCycleDuration: avgCycleDuration ?? avgCycleHoursToday ?? lifetimeAvgCycleHours,
      daysAnalyzed: completedDaysCount,
    },
    lifetime: {
      totalHours: currentHours,
      totalCycles: currentCounter,
      avgCycleHours: lifetimeAvgCycleHours,
    },
    history: dailyBreakdown,
  };
}

/**
 * Herrfors Database Methods
 */
function upsertHerrforsReadings(readings) {
  if (!Array.isArray(readings) || readings.length === 0) return 0;
  let count = 0;
  for (const r of readings) {
    if (!r.start_time || !r.end_time) continue;
    stmtUpsertHerrforsReading.run(
      r.start_time,
      r.end_time,
      r.date_str || new Date(r.start_time).toISOString().slice(0, 10),
      r.consumption_kwh != null ? r.consumption_kwh : null,
      r.price != null ? r.price : null,
      r.price_with_vat != null ? r.price_with_vat : null,
      r.temperature != null ? r.temperature : null,
      r.fetched_at || Date.now()
    );
    count++;
  }
  return count;
}

function getHerrforsReadings(fromMs, toMs) {
  return stmtGetHerrforsReadings.all(fromMs, toMs).map(r => ({
    start_time: Number(r.start_time),
    end_time: Number(r.end_time),
    date_str: r.date_str,
    consumption_kwh: r.consumption_kwh != null ? Number(r.consumption_kwh) : null,
    price: r.price != null ? Number(r.price) : null,
    price_with_vat: r.price_with_vat != null ? Number(r.price_with_vat) : null,
    temperature: r.temperature != null ? Number(r.temperature) : null,
    fetched_at: Number(r.fetched_at),
  }));
}

function getHerrforsSettings() {
  const rows = stmtGetHerrforsSettings.all();
  const settings = {
    enabled: process.env.HERRFORS_ENABLED === 'true' || process.env.HERRFORS_ENABLED === '1',
    co_id: process.env.HERRFORS_CO_ID || '',
    session_token: process.env.HERRFORS_SESSION_TOKEN || '',
    username: process.env.HERRFORS_USERNAME || '',
    password: process.env.HERRFORS_PASSWORD || '',
    refresh_interval_minutes: parseInt(process.env.HERRFORS_REFRESH_INTERVAL_MINUTES || '5'),
    token_expires: null,
    last_refresh_at: null,
    last_login_at: null,
    last_sync_at: null,
    last_sync_status: null,
  };
  for (const r of rows) {
    if (r.key === 'enabled') {
      settings.enabled = r.value === '1' || r.value === 'true';
    } else if (r.key === 'refresh_interval_minutes') {
      const n = parseInt(r.value);
      if (!isNaN(n)) settings.refresh_interval_minutes = n;
    } else if (r.key === 'last_refresh_at' || r.key === 'last_login_at' || r.key === 'last_sync_at') {
      const n = parseInt(r.value);
      if (!isNaN(n)) settings[r.key] = n;
    } else {
      settings[r.key] = r.value;
    }
  }
  return settings;
}

function updateHerrforsSetting(key, value) {
  stmtUpsertHerrforsSetting.run(key, value != null ? String(value) : '');
}

function getHerrforsStats() {
  const countRow = stmtGetHerrforsCount.get();
  const latestRow = stmtGetHerrforsLatestReading.get();
  return {
    totalReadings: countRow?.count ? Number(countRow.count) : 0,
    latestReading: latestRow ? {
      start_time: Number(latestRow.start_time),
      date_str: latestRow.date_str,
      consumption_kwh: latestRow.consumption_kwh != null ? Number(latestRow.consumption_kwh) : null,
      price: latestRow.price != null ? Number(latestRow.price) : null,
      fetched_at: Number(latestRow.fetched_at),
    } : null,
  };
}

/**
 * Downsamples sensor history older than rawRetentionDays into 1-hour averages,
 * preserving hourly records up to maxHourlyRetentionDays (default 3 years / 1095 days).
 * Weather forecasts (>14d), APC logs (>60d), and notification logs (>60d) are pruned.
 */
function downsampleAndPruneHistory(rawRetentionDays = 14, maxHourlyRetentionDays = 1095) {
  const now = Date.now();
  const rawCutoffMs = now - rawRetentionDays * 24 * 60 * 60 * 1000;
  const hourlyCutoffMs = now - maxHourlyRetentionDays * 24 * 60 * 60 * 1000;

  try {
    // 1. Delete records older than max hourly retention (default: 3 years)
    const resPruneOld = db.prepare('DELETE FROM sensor_history WHERE recorded_at < ?').run(hourlyCutoffMs);

    // 2. Downsample in 1-day chunks using an INDEXED temp table so SQLite never does an O(N*M) scan
    const oldestRow = db.prepare(
      'SELECT MIN(recorded_at) AS min_ts FROM sensor_history WHERE recorded_at >= ? AND recorded_at < ?'
    ).get(hourlyCutoffMs, rawCutoffMs);

    let totalDeletedRaw = 0;
    let totalAggCount = 0;

    if (oldestRow && oldestRow.min_ts != null) {
      const DAY_MS = 24 * 60 * 60 * 1000;
      let chunkStart = Math.floor(oldestRow.min_ts / DAY_MS) * DAY_MS;

      const stmtCreateAgg = db.prepare(`
        CREATE TEMP TABLE _downsample_agg AS
        SELECT
          topic,
          ROUND(AVG(value), 3) AS avg_value,
          (CAST(recorded_at / 3600000 AS INTEGER) * 3600000) AS hour_ts
        FROM sensor_history
        WHERE recorded_at >= ? AND recorded_at < ?
        GROUP BY topic, (CAST(recorded_at / 3600000 AS INTEGER))
        HAVING COUNT(*) > 1
      `);

      while (chunkStart < rawCutoffMs) {
        const chunkEnd = Math.min(chunkStart + DAY_MS, rawCutoffMs);

        db.exec('DROP TABLE IF EXISTS _downsample_agg;');
        stmtCreateAgg.run(chunkStart, chunkEnd);
        const aggCount = db.prepare('SELECT count(*) AS c FROM _downsample_agg').get()?.c || 0;

        if (aggCount > 0) {
          // Critical: index temp table on (topic, hour_ts) to prevent O(N*M) full scans
          db.exec('CREATE INDEX _idx_downsample_agg ON _downsample_agg (topic, hour_ts);');
          db.exec('BEGIN IMMEDIATE;');
          try {
            const resDelete = db.prepare(`
              DELETE FROM sensor_history
              WHERE recorded_at >= ? AND recorded_at < ?
                AND EXISTS (
                  SELECT 1 FROM _downsample_agg a
                  WHERE a.topic = sensor_history.topic
                    AND a.hour_ts = (CAST(sensor_history.recorded_at / 3600000 AS INTEGER) * 3600000)
                )
            `).run(chunkStart, chunkEnd);
            db.exec(`
              INSERT INTO sensor_history (topic, value, recorded_at)
              SELECT topic, avg_value, hour_ts FROM _downsample_agg;
            `);
            db.exec('COMMIT;');
            totalDeletedRaw += resDelete.changes;
            totalAggCount += aggCount;
          } catch (txErr) {
            try { db.exec('ROLLBACK;'); } catch {}
            throw txErr;
          }
        }

        db.exec('DROP TABLE IF EXISTS _downsample_agg;');
        chunkStart = chunkEnd;
      }
    }

    // 3. Prune forecasts (>14 days), APC logs (>60 days), notifications (>60 days)
    const resWeather = db.prepare('DELETE FROM weather_forecast WHERE time < ?').run(now - 14 * 86400000);
    const resApc = db.prepare('DELETE FROM apc_logs WHERE timestamp < ?').run(now - 60 * 86400000);
    let notifPruned = 0;
    try {
      const resNotif = db.prepare('DELETE FROM notification_history WHERE created_at < ?').run(now - 60 * 86400000);
      notifPruned = resNotif.changes;
    } catch {}

    console.log(`[DB] Downsampling & maintenance complete: ${totalDeletedRaw} raw samples aggregated into ${totalAggCount} hourly records. Pruned: ${resPruneOld.changes} ultra-old history, ${resWeather.changes} weather, ${resApc.changes} APC logs, ${notifPruned} notifications.`);

    return {
      success: true,
      downsampledHours: totalAggCount,
      rawRowsFreed: totalDeletedRaw - totalAggCount,
      ultraOldPruned: resPruneOld.changes,
      weatherPruned: resWeather.changes,
      apcPruned: resApc.changes,
    };
  } catch (err) {
    console.error('[DB] downsampleAndPruneHistory failed:', err.message);
    try { db.exec('DROP TABLE IF EXISTS _downsample_agg;'); } catch {}
    return { success: false, error: err.message };
  }
}

function pruneOldHistory(retentionDays = 14) {
  return downsampleAndPruneHistory(retentionDays, 1095);
}

function vacuumDatabase() {
  try {
    db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    db.exec('VACUUM');
    console.log('[DB] Database vacuumed and WAL truncated successfully');
    return { success: true };
  } catch (err) {
    console.error('[DB] vacuumDatabase failed:', err.message);
    return { success: false, error: err.message };
  }
}

// ─── Tapo P115 Smart Plugs ───────────────────────────────────────────────────

const stmtGetTapoDevices = db.prepare(`SELECT * FROM tapo_devices ORDER BY id ASC`);
const stmtGetTapoDevice = db.prepare(`SELECT * FROM tapo_devices WHERE id = ?`);
const stmtUpsertTapoDevice = db.prepare(`
  INSERT INTO tapo_devices (
    id, name, ip, type, state, power_w, today_energy_kwh, total_energy_kwh,
    voltage_v, current_a, auto_mode, max_price_cents, min_temp_c, max_temp_c,
    temp_sensor_topic, override_until, override_state, last_seen, last_action_reason
  ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  ON CONFLICT(id) DO UPDATE SET
    name = excluded.name,
    ip = excluded.ip,
    type = excluded.type,
    auto_mode = excluded.auto_mode,
    max_price_cents = excluded.max_price_cents,
    min_temp_c = excluded.min_temp_c,
    max_temp_c = excluded.max_temp_c,
    temp_sensor_topic = excluded.temp_sensor_topic
`);

// Seed default Tapo devices if table is empty
(function seedDefaultTapoDevices() {
  try {
    const existing = stmtGetTapoDevices.all();
    if (!existing || existing.length === 0) {
      const defaults = [
        {
          id: 'isovarasto',
          name: 'Isovarasto (Lämpöpatteri)',
          ip: '192.168.68.61',
          type: 'storage_heating',
          auto_mode: 'auto',
          max_price_cents: null,
          min_temp_c: 10.0,
          max_temp_c: 22.0,
          temp_sensor_topic: 'tuya/isovarasto/temperature',
        },
        {
          id: 'pikkuvarasto',
          name: 'Pikkuvarasto (Lämpöpatteri)',
          ip: '192.168.68.66',
          type: 'storage_heating',
          auto_mode: 'auto',
          max_price_cents: null,
          min_temp_c: 10.0,
          max_temp_c: 22.0,
          temp_sensor_topic: 'tuya/pikkuvarasto/temperature',
        },
        {
          id: 'pesukone',
          name: 'Pyykinpesukone',
          ip: '192.168.68.67',
          type: 'appliance_washing_machine',
          auto_mode: 'auto',
          max_price_cents: 15.0,
          min_temp_c: null,
          max_temp_c: null,
          temp_sensor_topic: null,
        },
        {
          id: 'ilmanvaihtokone',
          name: 'Ilmanvaihtokone',
          ip: '192.168.68.68',
          type: 'ventilation',
          auto_mode: 'constant_on',
          max_price_cents: null,
          min_temp_c: null,
          max_temp_c: null,
          temp_sensor_topic: null,
        },
      ];

      for (const d of defaults) {
        stmtUpsertTapoDevice.run(
          d.id,
          d.name,
          d.ip,
          d.type,
          'OFF',
          0,
          0,
          0,
          null,
          null,
          d.auto_mode,
          d.max_price_cents,
          d.min_temp_c,
          d.max_temp_c,
          d.temp_sensor_topic || null,
          0,
          null,
          null,
          'Alustettu'
        );
      }
      console.log('[DB] Seeded 4 default Tapo P115 smart plugs');
    }

    // Migration: If old Tapo plug 'kuivausrumpu' exists, migrate it to 'ilmanvaihtokone'
    try {
      const oldDryer = db.prepare("SELECT * FROM tapo_devices WHERE id = 'kuivausrumpu'").get();
      if (oldDryer) {
        const hasIv = db.prepare("SELECT count(*) as count FROM tapo_devices WHERE id = 'ilmanvaihtokone'").get();
        if (!hasIv || hasIv.count === 0) {
          db.prepare(`
            UPDATE tapo_devices 
            SET id = 'ilmanvaihtokone', 
                name = 'Ilmanvaihtokone', 
                type = 'ventilation', 
                auto_mode = 'constant_on', 
                max_price_cents = NULL, 
                state = 'ON',
                last_action_reason = 'Jatkuva ilmanvaihto · Vain energiankulutusmittaus'
            WHERE id = 'kuivausrumpu'
          `).run();
          console.log('[DB] Migrated Tapo plug kuivausrumpu -> ilmanvaihtokone (ventilation monitoring)');
        } else {
          db.prepare("DELETE FROM tapo_devices WHERE id = 'kuivausrumpu'").run();
        }
      }
    } catch (migErr) {
      console.warn('[DB] Tapo migration kuivausrumpu -> ilmanvaihtokone note:', migErr.message);
    }
  } catch (err) {
    console.error('[DB] Failed to seed default Tapo devices:', err.message);
  }
})();

function getTapoDevices() {
  return stmtGetTapoDevices.all().map((r) => ({
    id: r.id,
    name: r.name,
    ip: r.ip,
    type: r.type,
    state: r.state || 'OFF',
    power_w: r.power_w != null ? Number(r.power_w) : 0,
    today_energy_kwh: r.today_energy_kwh != null ? Number(r.today_energy_kwh) : 0,
    total_energy_kwh: r.total_energy_kwh != null ? Number(r.total_energy_kwh) : 0,
    voltage_v: r.voltage_v != null ? Number(r.voltage_v) : null,
    current_a: r.current_a != null ? Number(r.current_a) : null,
    auto_mode: r.auto_mode || 'auto',
    max_price_cents: r.max_price_cents != null ? Number(r.max_price_cents) : null,
    min_temp_c: r.min_temp_c != null ? Number(r.min_temp_c) : null,
    max_temp_c: r.max_temp_c != null ? Number(r.max_temp_c) : null,
    temp_sensor_topic: r.temp_sensor_topic || null,
    override_until: r.override_until != null ? Number(r.override_until) : 0,
    override_state: r.override_state || null,
    last_seen: r.last_seen != null ? Number(r.last_seen) : null,
    last_action_reason: r.last_action_reason || null,
  }));
}

function getTapoDevice(id) {
  const r = stmtGetTapoDevice.get(id);
  if (!r) return null;
  return {
    id: r.id,
    name: r.name,
    ip: r.ip,
    type: r.type,
    state: r.state || 'OFF',
    power_w: r.power_w != null ? Number(r.power_w) : 0,
    today_energy_kwh: r.today_energy_kwh != null ? Number(r.today_energy_kwh) : 0,
    total_energy_kwh: r.total_energy_kwh != null ? Number(r.total_energy_kwh) : 0,
    voltage_v: r.voltage_v != null ? Number(r.voltage_v) : null,
    current_a: r.current_a != null ? Number(r.current_a) : null,
    auto_mode: r.auto_mode || 'auto',
    max_price_cents: r.max_price_cents != null ? Number(r.max_price_cents) : null,
    min_temp_c: r.min_temp_c != null ? Number(r.min_temp_c) : null,
    max_temp_c: r.max_temp_c != null ? Number(r.max_temp_c) : null,
    temp_sensor_topic: r.temp_sensor_topic || null,
    override_until: r.override_until != null ? Number(r.override_until) : 0,
    override_state: r.override_state || null,
    last_seen: r.last_seen != null ? Number(r.last_seen) : null,
    last_action_reason: r.last_action_reason || null,
  };
}

function updateTapoDeviceTelemetry(id, telemetry) {
  const fields = [];
  const vals = [];
  for (const [k, v] of Object.entries(telemetry)) {
    fields.push(`${k} = ?`);
    vals.push(v);
  }
  if (fields.length === 0) return;
  vals.push(id);
  db.prepare(`UPDATE tapo_devices SET ${fields.join(', ')} WHERE id = ?`).run(...vals);
}

function updateTapoDevice(id, data) {
  const fields = [];
  const vals = [];
  for (const [k, v] of Object.entries(data)) {
    fields.push(`${k} = ?`);
    vals.push(v);
  }
  if (fields.length === 0) return;
  vals.push(id);
  db.prepare(`UPDATE tapo_devices SET ${fields.join(', ')} WHERE id = ?`).run(...vals);
}

function savePushSubscription({ endpoint, keys, userAgent }) {
  const now = Date.now();
  db.prepare(`
    INSERT INTO push_subscriptions (endpoint, keys_p256dh, keys_auth, user_agent, created_at, last_used_at)
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(endpoint) DO UPDATE SET
      keys_p256dh = excluded.keys_p256dh,
      keys_auth = excluded.keys_auth,
      user_agent = excluded.user_agent,
      last_used_at = excluded.last_used_at
  `).run(endpoint, keys.p256dh, keys.auth, userAgent || null, now, now);
}

function deletePushSubscription(endpoint) {
  db.prepare('DELETE FROM push_subscriptions WHERE endpoint = ?').run(endpoint);
}

function getPushSubscriptions() {
  return db.prepare('SELECT * FROM push_subscriptions ORDER BY last_used_at DESC').all();
}

function updatePushSubscriptionUsed(endpoint) {
  db.prepare('UPDATE push_subscriptions SET last_used_at = ? WHERE endpoint = ?').run(Date.now(), endpoint);
}

const DEFAULT_NOTIFICATION_SETTINGS = {
  notifications_enabled: 'true',
  leak_alerts_enabled: 'true',
  heatpump_alerts_enabled: 'true',
  dhw_heater_alerts_enabled: 'true',
  appliance_alerts_enabled: 'true',
  sauna_alerts_enabled: 'true',
  sauna_target_temp: '40',
  sauna_glow_enabled: 'true',
  door_alerts_enabled: 'true',
  door_left_open_minutes: '15',
  freeze_alerts_enabled: 'true',
  daily_report_enabled: 'true',
  daily_report_time: '07:30',
  telegram_enabled: 'false',
  telegram_bot_token: '',
  telegram_chat_id: '',
};

function getNotificationSettings() {
  const rows = db.prepare('SELECT key, value FROM notification_settings').all();
  const settings = { ...DEFAULT_NOTIFICATION_SETTINGS };
  for (const r of rows) {
    settings[r.key] = r.value;
  }
  return settings;
}

function updateNotificationSetting(key, value) {
  db.prepare(`
    INSERT INTO notification_settings (key, value)
    VALUES (?, ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value
  `).run(key, String(value));
}

function addNotificationHistory({ type, title, body, severity = 'info' }) {
  db.prepare(`
    INSERT INTO notification_history (type, title, body, severity, created_at)
    VALUES (?, ?, ?, ?, ?)
  `).run(type, title, body, severity, Date.now());

  // Clean up older than latest 200
  db.prepare(`
    DELETE FROM notification_history
    WHERE id NOT IN (
      SELECT id FROM notification_history ORDER BY created_at DESC LIMIT 200
    )
  `).run();
}

function getNotificationHistory(limit = 50) {
  return db.prepare(`
    SELECT * FROM notification_history
    ORDER BY created_at DESC
    LIMIT ?
  `).all(limit);
}

const DEFAULT_OUTDOOR_LIGHTS_SETTINGS = {
  enabled: 'true',
  device_id: 'bf7a39a3a10e38a52engat',
  device_id_2: 'bfee1ec43ebb997b0c12ru',
  dusk_offset_minutes: '10',
  dawn_offset_minutes: '15',
  night_off_enabled: 'true',
  night_off_start: '23:30',
  night_off_end: '05:30',
  override_state: '',
  override_until: '0',
  override_relay1_state: '',
  override_relay1_until: '0',
  override_relay2_state: '',
  override_relay2_until: '0',
};

function getOutdoorLightsSettings() {
  const rows = db.prepare('SELECT key, value FROM outdoor_lights_settings').all();
  const settings = { ...DEFAULT_OUTDOOR_LIGHTS_SETTINGS };
  for (const r of rows) {
    settings[r.key] = r.value;
  }
  return settings;
}

function updateOutdoorLightsSetting(key, value) {
  db.prepare(`
    INSERT INTO outdoor_lights_settings (key, value)
    VALUES (?, ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value
  `).run(key, String(value));
}

// ─── Sauna Energy & Cost Calculator ──────────────────────────────────────────

/**
 * Calculate energy (kWh) and spot + transfer cost (EUR) for a sauna session.
 * Model: 9.0 kW heater.
 * - Initial heating phase (first 45 min): 100% duty cycle (9.0 kW).
 * - Thermostat / maintenance phase (after 45 min): 60% duty cycle (5.4 kW).
 */
function calculateSaunaEnergyAndCost(startTime, endTime) {
  const start = Number(startTime);
  const end = Number(endTime) || Date.now();
  if (!start || end <= start) {
    return { durationMinutes: 0, energyKwh: 0, costEur: 0, avgPriceCents: 0 };
  }

  const durationMinutes = Math.max(1, Math.round((end - start) / 60000));
  const settings = getCostSettings();
  const vatMultiplier = 1 + (settings.vat_percent || 25.5) / 100;
  const marginCents = settings.margin_cents_kwh || 0.5;

  const getTransferCents = (timeMs) => {
    if (settings.transfer_mode === 'day_night') {
      const h = new Date(timeMs).getHours();
      const isNight = h >= 22 || h < 7;
      return isNight
        ? (settings.transfer_night_cents_kwh != null ? settings.transfer_night_cents_kwh : 3.12)
        : (settings.transfer_day_cents_kwh != null ? settings.transfer_day_cents_kwh : 5.11);
    }
    return settings.transfer_cents_kwh || 4.50;
  };

  // Fetch prices around this window
  let prices = [];
  try {
    prices = db.prepare(`
      SELECT start_time, end_time, price FROM nordpool_prices
      WHERE end_time >= ? AND start_time <= ?
      ORDER BY start_time ASC
    `).all(start - 3600000, end + 3600000);
  } catch {}

  let fallbackPrice = 50; // EUR/MWh
  if (prices.length > 0) {
    fallbackPrice = prices.reduce((acc, p) => acc + p.price, 0) / prices.length;
  }

  const SLOT_MS = 5 * 60 * 1000;
  let curr = start;
  let totalEnergyKwh = 0;
  let totalCostEur = 0;

  while (curr < end) {
    const slotEnd = Math.min(curr + SLOT_MS, end);
    const slotDurationHours = (slotEnd - curr) / (3600 * 1000);
    const elapsedMinutes = (curr - start) / 60000;

    const powerKw = elapsedMinutes < 45 ? 9.0 : 5.4;
    const slotEnergyKwh = powerKw * slotDurationHours;

    const priceObj = prices.find(p => curr >= p.start_time && curr < p.end_time);
    const spotEurMwh = priceObj ? priceObj.price : fallbackPrice;
    const spotCentsKwh = (spotEurMwh / 10) * vatMultiplier;
    const transferCents = getTransferCents(curr);
    const totalCentsKwh = Math.max(0, spotCentsKwh + marginCents + transferCents);

    const slotCostEur = slotEnergyKwh * (totalCentsKwh / 100);

    totalEnergyKwh += slotEnergyKwh;
    totalCostEur += slotCostEur;
    curr = slotEnd;
  }

  const avgPriceCents = totalEnergyKwh > 0 ? (totalCostEur / totalEnergyKwh) * 100 : 0;

  return {
    durationMinutes,
    energyKwh: Number(totalEnergyKwh.toFixed(2)),
    costEur: Number(totalCostEur.toFixed(2)),
    avgPriceCents: Number(avgPriceCents.toFixed(2)),
  };
}

function insertSaunaSession(session) {
  const stmt = db.prepare(`
    INSERT INTO sauna_sessions (
      start_time, end_time, duration_minutes, peak_temp, energy_kwh, cost_eur, avg_price_cents, status
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const result = stmt.run(
    session.start_time,
    session.end_time || null,
    session.duration_minutes || 0,
    session.peak_temp != null ? session.peak_temp : null,
    session.energy_kwh || 0,
    session.cost_eur || 0,
    session.avg_price_cents || 0,
    session.status || 'completed'
  );
  return result.lastInsertRowid;
}

function updateSaunaSession(id, fields) {
  const keys = Object.keys(fields);
  if (keys.length === 0) return;
  const setClauses = keys.map(k => `${k} = ?`).join(', ');
  const values = keys.map(k => fields[k]);
  values.push(id);
  db.prepare(`UPDATE sauna_sessions SET ${setClauses} WHERE id = ?`).run(...values);
}

function getActiveSaunaSession() {
  return db.prepare("SELECT * FROM sauna_sessions WHERE status = 'heating' ORDER BY start_time DESC LIMIT 1").get();
}

function getLatestSaunaSession() {
  return db.prepare("SELECT * FROM sauna_sessions ORDER BY start_time DESC LIMIT 1").get();
}

function getSaunaSessions(limit = 50) {
  return db.prepare("SELECT * FROM sauna_sessions ORDER BY start_time DESC LIMIT ?").all(limit);
}

function getSaunaSessionsInRange(fromMs, toMs) {
  return db.prepare(`
    SELECT * FROM sauna_sessions 
    WHERE (end_time IS NULL OR end_time >= ?) AND start_time <= ?
    ORDER BY start_time ASC
  `).all(fromMs, toMs);
}

function getSaunaStats(year = null) {
  const targetYear = year || new Date().getFullYear();
  const yearStart = new Date(targetYear, 0, 1, 0, 0, 0, 0).getTime();
  const yearEnd = new Date(targetYear, 11, 31, 23, 59, 59, 999).getTime();

  const sessions = db.prepare(`
    SELECT * FROM sauna_sessions 
    WHERE start_time >= ? AND start_time <= ?
    ORDER BY start_time DESC
  `).all(yearStart, yearEnd);

  const count = sessions.length;
  const totalKwh = sessions.reduce((acc, s) => acc + (s.energy_kwh || 0), 0);
  const totalEur = sessions.reduce((acc, s) => acc + (s.cost_eur || 0), 0);
  const totalDuration = sessions.reduce((acc, s) => acc + (s.duration_minutes || 0), 0);
  const avgDuration = count > 0 ? Math.round(totalDuration / count) : 0;
  const avgKwh = count > 0 ? Number((totalKwh / count).toFixed(1)) : 0;
  const avgEur = count > 0 ? Number((totalEur / count).toFixed(2)) : 0;
  const avgPriceCents = totalKwh > 0 ? Number(((totalEur / totalKwh) * 100).toFixed(1)) : 0;

  return {
    year: targetYear,
    count,
    totalKwh: Number(totalKwh.toFixed(1)),
    totalEur: Number(totalEur.toFixed(2)),
    avgDurationMinutes: avgDuration,
    avgKwhPerSession: avgKwh,
    avgEurPerSession: avgEur,
    avgPriceCentsKwh: avgPriceCents,
    sessions,
  };
}

function backfillHistoricalSaunaSessions() {
  try {
    const existing = db.prepare("SELECT COUNT(*) as cnt FROM sauna_sessions").get();
    if (existing && existing.cnt > 0) return;

    // Detect sessions from temperature history
    const tempRows = db.prepare("SELECT value, recorded_at FROM sensor_history WHERE topic = 'tuya/sauna/temperature' ORDER BY recorded_at ASC").all();
    if (!tempRows || tempRows.length === 0) return;

    let inSession = false;
    let sStart = null;
    let sEnd = null;
    let sPeak = 0;

    for (let i = 0; i < tempRows.length; i++) {
      const r = tempRows[i];
      if (r.value >= 26) {
        if (!inSession) {
          inSession = true;
          sStart = r.recorded_at;
          sEnd = r.recorded_at;
          sPeak = r.value;
        } else {
          sEnd = r.recorded_at;
          if (r.value > sPeak) sPeak = r.value;
        }
      } else {
        if (inSession) {
          if (sPeak >= 32 && (sEnd - sStart) >= 20 * 60 * 1000) {
            const calc = calculateSaunaEnergyAndCost(sStart, sEnd);
            insertSaunaSession({
              start_time: sStart,
              end_time: sEnd,
              duration_minutes: calc.durationMinutes,
              peak_temp: sPeak,
              energy_kwh: calc.energyKwh,
              cost_eur: calc.costEur,
              avg_price_cents: calc.avgPriceCents,
              status: 'completed',
            });
          }
          inSession = false;
        }
      }
    }
    if (inSession && sPeak >= 32 && (sEnd - sStart) >= 20 * 60 * 1000) {
      const calc = calculateSaunaEnergyAndCost(sStart, sEnd);
      insertSaunaSession({
        start_time: sStart,
        end_time: sEnd,
        duration_minutes: calc.durationMinutes,
        peak_temp: sPeak,
        energy_kwh: calc.energyKwh,
        cost_eur: calc.costEur,
        avg_price_cents: calc.avgPriceCents,
        status: 'completed',
      });
    }
  } catch (err) {
    console.warn('[DB] Sauna sessions backfill failed:', err.message);
  }
}

// Run backfill on load
backfillHistoricalSaunaSessions();

// ─── RTL_433 RF Devices & Sensors ──────────────────────────────────────────

function getAllRtl433Devices() {
  const stmt = db.prepare('SELECT * FROM rtl433_devices ORDER BY last_seen DESC');
  return stmt.all();
}

function getRtl433Device(id) {
  const stmt = db.prepare('SELECT * FROM rtl433_devices WHERE id = ?');
  return stmt.get(id);
}

function upsertRtl433Device({
  id,
  model,
  channel = null,
  custom_name = null,
  category = 'climate',
  location = null,
  is_outdoor = 0,
  is_ignored = 0,
  last_seen = Date.now(),
  created_at = Date.now(),
}) {
  const stmt = db.prepare(`
    INSERT INTO rtl433_devices (
      id, model, channel, custom_name, category, location, is_outdoor, is_ignored, last_seen, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      model = excluded.model,
      channel = coalesce(excluded.channel, rtl433_devices.channel),
      last_seen = excluded.last_seen
  `);
  stmt.run(
    id,
    model,
    channel,
    custom_name,
    category,
    location,
    is_outdoor ? 1 : 0,
    is_ignored ? 1 : 0,
    last_seen,
    created_at
  );
}

function updateRtl433DeviceAlias(id, updates) {
  const current = getRtl433Device(id);
  if (!current) return null;

  const custom_name = updates.custom_name !== undefined ? updates.custom_name : current.custom_name;
  const category = updates.category !== undefined ? updates.category : current.category;
  const location = updates.location !== undefined ? updates.location : current.location;
  const is_outdoor = updates.is_outdoor !== undefined ? (updates.is_outdoor ? 1 : 0) : current.is_outdoor;
  const is_ignored = updates.is_ignored !== undefined ? (updates.is_ignored ? 1 : 0) : current.is_ignored;

  const stmt = db.prepare(`
    UPDATE rtl433_devices
    SET custom_name = ?, category = ?, location = ?, is_outdoor = ?, is_ignored = ?
    WHERE id = ?
  `);
  stmt.run(custom_name, category, location, is_outdoor, is_ignored, id);
  return getRtl433Device(id);
}

function updateRtl433LastSeen(id, last_seen = Date.now()) {
  const stmt = db.prepare('UPDATE rtl433_devices SET last_seen = ? WHERE id = ?');
  stmt.run(last_seen, id);
}

function blacklistRtl433Device(id) {
  const stmt = db.prepare('UPDATE rtl433_devices SET is_ignored = 1 WHERE id = ?');
  stmt.run(id);
  const deleteState = db.prepare("DELETE FROM sensor_state WHERE topic LIKE ?");
  deleteState.run(`rtl433/${id}/%`);
  const deleteHistory = db.prepare("DELETE FROM sensor_history WHERE topic LIKE ?");
  deleteHistory.run(`rtl433/${id}/%`);
}

function unblacklistRtl433Device(id) {
  const stmt = db.prepare('UPDATE rtl433_devices SET is_ignored = 0 WHERE id = ?');
  stmt.run(id);
}

function purgeRtl433Device(id) {
  const stmt = db.prepare('DELETE FROM rtl433_devices WHERE id = ?');
  stmt.run(id);
  const deleteState = db.prepare("DELETE FROM sensor_state WHERE topic LIKE ?");
  deleteState.run(`rtl433/${id}/%`);
  const deleteHistory = db.prepare("DELETE FROM sensor_history WHERE topic LIKE ?");
  deleteHistory.run(`rtl433/${id}/%`);
}

function deleteRtl433Device(id) {
  // By default, deleting a device blacklists it so radio packets won't revive it
  blacklistRtl433Device(id);
}

function getVictronSettings() {
  const rows = stmtGetVictronSettings.all();
  const res = {};
  for (const r of rows) {
    res[r.key] = r.value;
  }
  return res;
}

function updateVictronSetting(key, value) {
  stmtUpsertVictronSetting.run(key, String(value));
}

const stmtUpsertVictronDailyProfit = db.prepare(`
  INSERT INTO victron_daily_profit (
    date, charge_ac_kwh, charge_dc_kwh, discharge_dc_kwh, self_consume_kwh, feed_in_kwh,
    charge_cost_eur, realized_cogs_eur, self_consume_savings_eur, feed_in_revenue_eur,
    soc_start_pct, soc_end_pct, soc_delta_value_eur, battery_wear_eur,
    inv_end_kwh, inv_end_cost_eur, inv_avg_cents_kwh,
    cashflow_net_eur, net_profit_eur, net_profit_after_wear_eur,
    avg_charge_cents_kwh, avg_self_consume_cents_kwh, avg_feed_in_cents_kwh,
    cycles, samples_count, is_final, updated_at
  ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  ON CONFLICT(date) DO UPDATE SET
    charge_ac_kwh = excluded.charge_ac_kwh,
    charge_dc_kwh = excluded.charge_dc_kwh,
    discharge_dc_kwh = excluded.discharge_dc_kwh,
    self_consume_kwh = excluded.self_consume_kwh,
    feed_in_kwh = excluded.feed_in_kwh,
    charge_cost_eur = excluded.charge_cost_eur,
    realized_cogs_eur = excluded.realized_cogs_eur,
    self_consume_savings_eur = excluded.self_consume_savings_eur,
    feed_in_revenue_eur = excluded.feed_in_revenue_eur,
    soc_start_pct = excluded.soc_start_pct,
    soc_end_pct = excluded.soc_end_pct,
    soc_delta_value_eur = excluded.soc_delta_value_eur,
    battery_wear_eur = excluded.battery_wear_eur,
    inv_end_kwh = excluded.inv_end_kwh,
    inv_end_cost_eur = excluded.inv_end_cost_eur,
    inv_avg_cents_kwh = excluded.inv_avg_cents_kwh,
    cashflow_net_eur = excluded.cashflow_net_eur,
    net_profit_eur = excluded.net_profit_eur,
    net_profit_after_wear_eur = excluded.net_profit_after_wear_eur,
    avg_charge_cents_kwh = excluded.avg_charge_cents_kwh,
    avg_self_consume_cents_kwh = excluded.avg_self_consume_cents_kwh,
    avg_feed_in_cents_kwh = excluded.avg_feed_in_cents_kwh,
    cycles = excluded.cycles,
    samples_count = excluded.samples_count,
    is_final = excluded.is_final,
    updated_at = excluded.updated_at
`);

function upsertVictronDailyProfit(row) {
  stmtUpsertVictronDailyProfit.run(
    row.date,
    row.charge_ac_kwh ?? 0,
    row.charge_dc_kwh ?? 0,
    row.discharge_dc_kwh ?? 0,
    row.self_consume_kwh ?? 0,
    row.feed_in_kwh ?? 0,
    row.charge_cost_eur ?? 0,
    row.realized_cogs_eur ?? 0,
    row.self_consume_savings_eur ?? 0,
    row.feed_in_revenue_eur ?? 0,
    row.soc_start_pct ?? null,
    row.soc_end_pct ?? null,
    row.soc_delta_value_eur ?? 0,
    row.battery_wear_eur ?? 0,
    row.inv_end_kwh ?? null,
    row.inv_end_cost_eur ?? null,
    row.inv_avg_cents_kwh ?? null,
    row.cashflow_net_eur ?? 0,
    row.net_profit_eur ?? 0,
    row.net_profit_after_wear_eur ?? 0,
    row.avg_charge_cents_kwh ?? null,
    row.avg_self_consume_cents_kwh ?? null,
    row.avg_feed_in_cents_kwh ?? null,
    row.cycles ?? 0,
    row.samples_count ?? 0,
    row.is_final ?? 0,
    row.updated_at ?? Date.now()
  );
}

function getVictronDailyProfit(dateStr) {
  return db.prepare('SELECT * FROM victron_daily_profit WHERE date = ?').get(dateStr) || null;
}

function getVictronPreviousDailyProfit(dateStr) {
  return (
    db
      .prepare('SELECT * FROM victron_daily_profit WHERE date < ? AND samples_count > 0 ORDER BY date DESC LIMIT 1')
      .get(dateStr) || null
  );
}

function getVictronDailyProfits(limit = 90) {
  return db
    .prepare('SELECT * FROM victron_daily_profit ORDER BY date DESC LIMIT ?')
    .all(limit)
    .reverse();
}

function getVictronMonthlyProfits() {
  return db
    .prepare(`
      SELECT
        substr(date, 1, 7) AS month,
        COUNT(*) AS days_count,
        ROUND(SUM(charge_ac_kwh), 2) AS charge_ac_kwh,
        ROUND(SUM(charge_dc_kwh), 2) AS charge_dc_kwh,
        ROUND(SUM(discharge_dc_kwh), 2) AS discharge_dc_kwh,
        ROUND(SUM(self_consume_kwh), 2) AS self_consume_kwh,
        ROUND(SUM(feed_in_kwh), 2) AS feed_in_kwh,
        ROUND(SUM(charge_cost_eur), 2) AS charge_cost_eur,
        ROUND(SUM(realized_cogs_eur), 2) AS realized_cogs_eur,
        ROUND(SUM(self_consume_savings_eur), 2) AS self_consume_savings_eur,
        ROUND(SUM(feed_in_revenue_eur), 2) AS feed_in_revenue_eur,
        ROUND(SUM(soc_delta_value_eur), 2) AS soc_delta_value_eur,
        ROUND(SUM(battery_wear_eur), 2) AS battery_wear_eur,
        ROUND(SUM(cashflow_net_eur), 2) AS cashflow_net_eur,
        ROUND(SUM(net_profit_eur), 2) AS net_profit_eur,
        ROUND(SUM(net_profit_after_wear_eur), 2) AS net_profit_after_wear_eur,
        ROUND(SUM(cycles), 2) AS cycles
      FROM victron_daily_profit
      WHERE samples_count > 0
      GROUP BY month
      ORDER BY month DESC
      LIMIT 24
    `)
    .all();
}

function getVictronAllTimeProfit() {
  return (
    db
      .prepare(`
        SELECT
          COUNT(*) AS days_count,
          MIN(date) AS first_date,
          MAX(date) AS last_date,
          ROUND(COALESCE(SUM(charge_ac_kwh), 0), 2) AS charge_ac_kwh,
          ROUND(COALESCE(SUM(charge_dc_kwh), 0), 2) AS charge_dc_kwh,
          ROUND(COALESCE(SUM(discharge_dc_kwh), 0), 2) AS discharge_dc_kwh,
          ROUND(COALESCE(SUM(self_consume_kwh), 0), 2) AS self_consume_kwh,
          ROUND(COALESCE(SUM(feed_in_kwh), 0), 2) AS feed_in_kwh,
          ROUND(COALESCE(SUM(charge_cost_eur), 0), 2) AS charge_cost_eur,
          ROUND(COALESCE(SUM(realized_cogs_eur), 0), 2) AS realized_cogs_eur,
          ROUND(COALESCE(SUM(self_consume_savings_eur), 0), 2) AS self_consume_savings_eur,
          ROUND(COALESCE(SUM(feed_in_revenue_eur), 0), 2) AS feed_in_revenue_eur,
          ROUND(COALESCE(SUM(soc_delta_value_eur), 0), 2) AS soc_delta_value_eur,
          ROUND(COALESCE(SUM(battery_wear_eur), 0), 2) AS battery_wear_eur,
          ROUND(COALESCE(SUM(cashflow_net_eur), 0), 2) AS cashflow_net_eur,
          ROUND(COALESCE(SUM(net_profit_eur), 0), 2) AS net_profit_eur,
          ROUND(COALESCE(SUM(net_profit_after_wear_eur), 0), 2) AS net_profit_after_wear_eur,
          ROUND(COALESCE(SUM(cycles), 0), 2) AS cycles
        FROM victron_daily_profit
        WHERE samples_count > 0
      `)
      .get() || null
  );
}

function getRoborockSettings() {
  const rows = db.prepare('SELECT key, value FROM roborock_settings').all();
  const map = {};
  for (const r of rows) {
    map[r.key] = r.value;
  }
  return map;
}

function updateRoborockSetting(key, value) {
  db.prepare(`
    INSERT INTO roborock_settings (key, value)
    VALUES (?, ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value
  `).run(key, String(value));
}

module.exports = {
  db,
  sanitizeSensorValue,
  updateState,
  getState,
  appendHistory,
  maybeAppendHistory,
  getFullState,
  getTopicHistory,
  getMultiTopicHistory,
  upsertDailyCost,
  getDailyOutdoorTempStats,
  backfillDailyOutdoorTemps,
  getDailyCosts,
  getDailyCost,
  getMonthlySummaries,
  getCostSettings,
  updateCostSetting,
  getApcSettings,
  updateApcSetting,
  insertApcLog,
  getApcLogs,
  getCompressorAnalytics,
  upsertHerrforsReadings,
  getHerrforsReadings,
  getHerrforsSettings,
  updateHerrforsSetting,
  getVictronSettings,
  updateVictronSetting,
  upsertVictronDailyProfit,
  getVictronDailyProfit,
  getVictronPreviousDailyProfit,
  getVictronDailyProfits,
  getVictronMonthlyProfits,
  getVictronAllTimeProfit,
  getHerrforsStats,
  downsampleAndPruneHistory,
  pruneOldHistory,
  vacuumDatabase,
  getTapoDevices,
  getTapoDevice,
  updateTapoDeviceTelemetry,
  updateTapoDevice,
  savePushSubscription,
  deletePushSubscription,
  getPushSubscriptions,
  updatePushSubscriptionUsed,
  getNotificationSettings,
  updateNotificationSetting,
  addNotificationHistory,
  getNotificationHistory,
  getOutdoorLightsSettings,
  updateOutdoorLightsSetting,
  getRoborockSettings,
  updateRoborockSetting,
  calculateSaunaEnergyAndCost,
  insertSaunaSession,
  updateSaunaSession,
  getActiveSaunaSession,
  getLatestSaunaSession,
  getSaunaSessions,
  getSaunaSessionsInRange,
  getSaunaStats,
  backfillHistoricalSaunaSessions,
  getAllRtl433Devices,
  getRtl433Device,
  upsertRtl433Device,
  updateRtl433DeviceAlias,
  updateRtl433LastSeen,
  deleteRtl433Device,
  blacklistRtl433Device,
  unblacklistRtl433Device,
  purgeRtl433Device,
};


