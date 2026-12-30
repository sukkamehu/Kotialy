/**
 * Victron VRM API v2 Client for Kotiäly (Optional Cloud Enrichment)
 *
 * Complements the primary local Venus OS MQTTS connection by fetching:
 *  - Cloud-backed energy balance totals (today / week / month / year: grid import/export, consumption, solar)
 *  - Victron ML hourly consumption forecast (vrm_consumption_fc, Wh -> kWh) & solar yield forecast
 *  - Active VRM cloud alarms & installation metadata (site name, timezone check)
 *
 * SECURITY: Access token is persisted strictly in local SQLite (victron_settings) or env (VICTRON_VRM_TOKEN),
 * never committed to git and never echoed back in full via REST API responses.
 */

const https = require('https');
const db = require('./db');

const VRM_API_BASE = 'https://vrmapi.victronenergy.com/v2';

let syncTimer = null;
let syncing = false;
let state = {
  configured: false,
  connected: false,
  siteId: null,
  siteName: null,
  identifier: null,
  timezone: null,
  lastFetchedAt: null,
  lastError: null,
  overallStats: null,
  forecast: {
    hours: [],
    total24hConsumptionKwh: 0,
    total24hSolarKwh: 0,
    isUsableForOptimizer: false,
  },
  alarms: [],
};

function round(val, dec = 2) {
  if (val === null || val === undefined || !isFinite(val)) return 0;
  const f = Math.pow(10, dec);
  return Math.round(val * f) / f;
}

function getConfig() {
  const s = db.getVictronSettings();
  const token = (s.vrm_token || process.env.VICTRON_VRM_TOKEN || '').trim();
  const siteIdRaw = (s.vrm_site_id || process.env.VICTRON_VRM_SITE_ID || '').trim();
  const siteId = siteIdRaw && !isNaN(Number(siteIdRaw)) ? Number(siteIdRaw) : null;
  const portalId = (s.portal_id || process.env.VICTRON_PORTAL_ID || '').trim();
  const useForecastInOptimizer =
    s.vrm_use_forecast !== undefined ? s.vrm_use_forecast === '1' || s.vrm_use_forecast === 'true' : true;

  return {
    token,
    siteId,
    portalId,
    useForecastInOptimizer,
  };
}

function maskToken(token) {
  if (!token) return null;
  if (token.length <= 10) return '••••••';
  return `${token.slice(0, 4)}…${token.slice(-4)}`;
}

function vrmGet(path, token) {
  return new Promise((resolve, reject) => {
    const url = `${VRM_API_BASE}${path}`;
    const req = https.get(
      url,
      {
        headers: {
          'x-authorization': `Token ${token}`,
          Accept: 'application/json',
          'User-Agent': 'Kotialy/1.0',
        },
        timeout: 12000,
      },
      (res) => {
        let data = '';
        res.on('data', (chunk) => {
          data += chunk;
        });
        res.on('end', () => {
          if (res.statusCode >= 200 && res.statusCode < 300) {
            try {
              resolve(JSON.parse(data));
            } catch (err) {
              reject(new Error(`VRM JSON parse error: ${err.message}`));
            }
          } else {
            reject(new Error(`VRM HTTP ${res.statusCode}: ${data.slice(0, 180)}`));
          }
        });
      }
    );
    req.on('error', reject);
    req.on('timeout', () => {
      req.destroy();
      reject(new Error('VRM request timeout'));
    });
  });
}

function parsePeriodTotals(periodObj) {
  const t = periodObj?.totals || {};
  return {
    gridFromKwh: round(Number(t.grid_history_from) || 0, 2),
    gridToKwh: round(Number(t.grid_history_to) || 0, 2),
    consumptionKwh: round(Number(t.total_consumption) || 0, 2),
    solarKwh: round(Number(t.total_solar_yield) || 0, 2),
  };
}

async function resolveSite(cfg) {
  const me = await vrmGet('/users/me', cfg.token);
  const userId = me?.user?.id;
  if (!userId) {
    throw new Error('VRM-käyttäjätunnistus epäonnistui (tarkista token)');
  }

  const instRes = await vrmGet(`/users/${userId}/installations`, cfg.token);
  const records = Array.isArray(instRes?.records) ? instRes.records : [];
  if (records.length === 0) {
    throw new Error('VRM-tililtä ei löytynyt yhtään asennusta');
  }

  let match = null;
  if (cfg.siteId) {
    match = records.find((r) => Number(r.idSite) === cfg.siteId);
  }
  if (!match && cfg.portalId) {
    match = records.find((r) => String(r.identifier || '').toLowerCase() === cfg.portalId.toLowerCase());
  }
  if (!match) match = records[0];

  if (match.idSite && match.idSite !== cfg.siteId) {
    db.updateVictronSetting('vrm_site_id', String(match.idSite));
  }

  return {
    siteId: Number(match.idSite),
    siteName: match.name || 'Victron VRM',
    identifier: match.identifier || null,
    timezone: match.timezone || null,
  };
}

async function sync() {
  const cfg = getConfig();
  if (!cfg.token) {
    state = {
      ...state,
      configured: false,
      connected: false,
      lastError: null,
    };
    return getStatus();
  }

  if (syncing) return getStatus();
  syncing = true;

  try {
    // 1. Discover / refresh installation metadata
    const siteInfo = await resolveSite(cfg);
    const siteId = siteInfo.siteId;

    // 2. Fetch cloud energy balance (today, week, month, year) + 48h ML forecast + active alarms
    const nowSec = Math.floor(Date.now() / 1000);
    const endSec = nowSec + 48 * 3600;

    const [overallRes, forecastRes, alarmsRes] = await Promise.all([
      vrmGet(`/installations/${siteId}/overallstats`, cfg.token).catch((err) => {
        console.warn('[Victron-VRM] overallstats failed:', err.message);
        return null;
      }),
      vrmGet(
        `/installations/${siteId}/stats?type=forecast&interval=hours&start=${nowSec}&end=${endSec}`,
        cfg.token
      ).catch((err) => {
        console.warn('[Victron-VRM] forecast failed:', err.message);
        return null;
      }),
      vrmGet(`/installations/${siteId}/alarms?active=1`, cfg.token).catch(() => null),
    ]);

    const overallStats = overallRes?.records
      ? {
          today: parsePeriodTotals(overallRes.records.today),
          week: parsePeriodTotals(overallRes.records.week),
          month: parsePeriodTotals(overallRes.records.month),
          year: parsePeriodTotals(overallRes.records.year),
        }
      : state.overallStats;

    // Parse hourly VRM ML consumption & solar forecasts (VRM returns Wh per hour -> convert to kWh/kW)
    const consPairs = Array.isArray(forecastRes?.records?.vrm_consumption_fc)
      ? forecastRes.records.vrm_consumption_fc
      : [];
    const solarPairs = Array.isArray(forecastRes?.records?.solar_yield_forecast)
      ? forecastRes.records.solar_yield_forecast
      : [];

    const solarByHour = new Map();
    for (const [tsMs, wh] of solarPairs) {
      const hKey = Math.floor(Number(tsMs) / 3600000) * 3600000;
      solarByHour.set(hKey, round(Math.max(0, Number(wh) || 0) / 1000, 3));
    }

    const hours = [];
    for (const [tsMs, wh] of consPairs) {
      const hKey = Math.floor(Number(tsMs) / 3600000) * 3600000;
      const consumptionKw = round(Math.max(0, Number(wh) || 0) / 1000, 3);
      const solarKw = solarByHour.get(hKey) || 0;
      hours.push({
        startTime: hKey,
        consumptionKw,
        solarKw,
      });
    }

    const first24 = hours.slice(0, 24);
    const total24hConsumptionKwh = round(
      first24.reduce((a, h) => a + h.consumptionKw, 0),
      2
    );
    const total24hSolarKwh = round(
      first24.reduce((a, h) => a + h.solarKw, 0),
      2
    );

    // Only treat VRM consumption forecast as ready for optimizer once real house load is measured (>= 6 kWh / 24h)
    const isUsableForOptimizer = cfg.useForecastInOptimizer && total24hConsumptionKwh >= 6.0;

    const rawAlarms = Array.isArray(alarmsRes?.records) ? alarmsRes.records : [];
    const alarms = rawAlarms
      .filter((a) => a && (a.active === 1 || a.active === true || a.cleared === 0))
      .slice(0, 10)
      .map((a) => ({
        id: a.id || a.idAlarm || String(a.started || Math.random()),
        description: a.description || a.alarm || 'VRM-hälytys',
        startedAt: a.started ? Number(a.started) * 1000 : null,
      }));

    state = {
      configured: true,
      connected: true,
      siteId,
      siteName: siteInfo.siteName,
      identifier: siteInfo.identifier,
      timezone: siteInfo.timezone,
      lastFetchedAt: Date.now(),
      lastError: null,
      overallStats,
      forecast: {
        hours,
        total24hConsumptionKwh,
        total24hSolarKwh,
        isUsableForOptimizer,
      },
      alarms,
    };

    console.log(
      `[Victron-VRM] Synced site "${siteInfo.siteName}" (${siteId}) — 24h FC: ${total24hConsumptionKwh} kWh (optimizer usable: ${isUsableForOptimizer})`
    );
  } catch (err) {
    state = {
      ...state,
      configured: Boolean(cfg.token),
      connected: false,
      lastError: err.message,
    };
    console.warn('[Victron-VRM] Sync error:', err.message);
  } finally {
    syncing = false;
  }

  return getStatus();
}

function isSameTimezoneAsHelsinki(tz) {
  if (!tz || tz === 'Europe/Helsinki') return true;
  try {
    const fmt = (zone, d) =>
      new Intl.DateTimeFormat('en-GB', {
        timeZone: zone,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
      }).format(d);
    const winter = new Date(Date.UTC(2026, 0, 15, 12, 0));
    const summer = new Date(Date.UTC(2026, 6, 15, 12, 0));
    return (
      fmt(tz, winter) === fmt('Europe/Helsinki', winter) &&
      fmt(tz, summer) === fmt('Europe/Helsinki', summer)
    );
  } catch {
    return false;
  }
}

function getStatus() {
  const cfg = getConfig();
  return {
    configured: Boolean(cfg.token),
    connected: state.connected,
    tokenPreview: maskToken(cfg.token),
    useForecastInOptimizer: cfg.useForecastInOptimizer,
    siteId: state.siteId || cfg.siteId,
    siteName: state.siteName,
    identifier: state.identifier,
    timezone: state.timezone,
    timezoneMismatch: Boolean(state.timezone && !isSameTimezoneAsHelsinki(state.timezone)),
    lastFetchedAt: state.lastFetchedAt,
    lastError: state.lastError,
    overallStats: state.overallStats,
    forecast: {
      hoursCount: state.forecast.hours.length,
      total24hConsumptionKwh: state.forecast.total24hConsumptionKwh,
      total24hSolarKwh: state.forecast.total24hSolarKwh,
      isUsableForOptimizer: state.forecast.isUsableForOptimizer,
    },
    alarms: state.alarms,
  };
}

/**
 * Returns a Map<hourStartMs, { consumptionKw, solarKw }> for the ESS optimizer.
 */
function getHourlyForecastForOptimizer() {
  const cfg = getConfig();
  const map = new Map();
  if (!cfg.useForecastInOptimizer || !state.connected || !state.forecast.hours.length) {
    return { map, isUsable: false, hasSolar: false };
  }
  // Ignore stale forecast older than 4 hours
  if (!state.lastFetchedAt || Date.now() - state.lastFetchedAt > 4 * 3600 * 1000) {
    return { map, isUsable: false, hasSolar: false };
  }
  for (const h of state.forecast.hours) {
    map.set(h.startTime, { consumptionKw: h.consumptionKw, solarKw: h.solarKw });
  }
  return {
    map,
    isUsable: state.forecast.isUsableForOptimizer,
    hasSolar: state.forecast.total24hSolarKwh > 0.2,
  };
}

async function updateSettings(updates = {}) {
  if (updates.token !== undefined) {
    const trimmed = String(updates.token).trim();
    db.updateVictronSetting('vrm_token', trimmed);
    if (!trimmed) {
      db.updateVictronSetting('vrm_site_id', '');
      state.connected = false;
      state.overallStats = null;
      state.forecast = {
        hours: [],
        total24hConsumptionKwh: 0,
        total24hSolarKwh: 0,
        isUsableForOptimizer: false,
      };
    }
  }
  if (updates.siteId !== undefined) {
    const sid = String(updates.siteId || '').trim();
    db.updateVictronSetting('vrm_site_id', sid);
  }
  if (updates.useForecastInOptimizer !== undefined) {
    db.updateVictronSetting('vrm_use_forecast', updates.useForecastInOptimizer ? '1' : '0');
  }

  return sync();
}

function start(intervalMs = 30 * 60 * 1000) {
  if (syncTimer) clearInterval(syncTimer);
  setTimeout(() => {
    const cfg = getConfig();
    if (cfg.token) sync().catch(() => {});
  }, 5000);
  syncTimer = setInterval(() => {
    const cfg = getConfig();
    if (cfg.token) sync().catch(() => {});
  }, intervalMs);
}

function stop() {
  if (syncTimer) {
    clearInterval(syncTimer);
    syncTimer = null;
  }
}

module.exports = {
  start,
  stop,
  sync,
  getStatus,
  updateSettings,
  getHourlyForecastForOptimizer,
};
