/**
 * Victron Energy Venus OS MQTTS Client for Kotiäly
 *
 * Connects directly to local Venus OS (Cerbo GX / Ekrano GX / Raspberry Pi) over MQTTS (port 8883)
 * or MQTT (port 1883), auto-discovers Portal ID and active D-Bus service instances
 * (battery, vebus, grid, solarcharger, pvinverter, system, settings, platform),
 * persists key metrics into SQLite sensor_state & sensor_history, and broadcasts live updates
 * over WebSocket.
 *
 * SAFETY: Runs in READ-ONLY monitoring mode by default (controlEnabled = false) until explicitly
 * enabled in Victron settings. Never writes to Venus OS W/... topics unless controlEnabled === true.
 */

const mqtt = require('mqtt');
const {
  updateState,
  maybeAppendHistory,
  getVictronSettings,
  updateVictronSetting,
} = require('./db');

const VEBUS_STATE_LABELS = {
  0: 'Pois päältä',
  1: 'Pienkuorma (Low Power)',
  2: 'Vika (Fault)',
  3: 'Bulk-lataus',
  4: 'Absorptio',
  5: 'Ylläpito (Float)',
  6: 'Varastointi (Storage)',
  7: 'Tasaus (Equalize)',
  8: 'Läpikytkentä (Passthru)',
  9: 'Invertteri (Purku)',
  10: 'Tehonlisäys (Power Assist)',
  11: 'Virtalähde',
  244: 'Sustain',
  252: 'Ulkoinen ohjaus (ESS)',
};

const VEBUS_MODE_LABELS = {
  1: 'Vain laturi',
  2: 'Vain invertteri',
  3: 'Päällä (Normaali)',
  4: 'Pois päältä',
};

const HUB4_MODE_LABELS = {
  1: 'ESS Optimoitu (BatteryLife)',
  2: 'ESS Optimoitu (ilman BatteryLife)',
  3: 'Ulkoinen ohjaus (External)',
};

const SYSTEM_STATE_LABELS = {
  0: 'Pois päältä',
  1: 'Pienkuorma',
  2: 'Vika (VE.Bus)',
  3: 'Bulk-lataus',
  4: 'Absorptio',
  5: 'Ylläpito (Float)',
  6: 'Varastointi',
  7: 'Tasaus',
  8: 'Läpikytkentä',
  9: 'Invertteri',
  10: 'Tehonlisäys',
  244: 'Sustain',
  252: 'Ulkoinen ohjaus (ESS)',
  256: 'ESS Purku',
  257: 'Sustain',
  258: 'Uudelleenlataus',
  259: 'Ajastettu lataus',
};

const ALARM_LABELS = {
  HighVoltage: 'Korkea jännite',
  LowVoltage: 'Matala jännite',
  HighCellVoltage: 'Korkea kennojännite',
  LowCellVoltage: 'Matala kennojännite',
  CellImbalance: 'Kennojen epätasapaino',
  HighTemperature: 'Korkea lämpötila',
  LowTemperature: 'Matala lämpötila',
  HighChargeTemperature: 'Korkea latauslämpötila',
  LowChargeTemperature: 'Matala latauslämpötila',
  HighChargeCurrent: 'Korkea latausvirta',
  HighDischargeCurrent: 'Korkea purkuvirta',
  ChargeBlocked: 'Lataus estetty (BMS)',
  DischargeBlocked: 'Purku estetty (BMS)',
  InternalFailure: 'Sisäinen vika',
  BmsConnectionLost: 'BMS-yhteys katkennut',
  GridLost: 'Sähköverkko katkennut',
  Overload: 'Ylikuormitus',
  HighDcVoltage: 'Korkea DC-jännite',
  HighDcCurrent: 'Korkea DC-virta',
  LowBattery: 'Akku tyhjä',
  PhaseRotation: 'Vaihejärjestysvirhe',
};

let client = null;
let wsBroadcastFn = null;
let keepaliveTimer = null;
let broadcastTimer = null;
let dirty = false;

let connected = false;
let lastError = null;
let lastReceivedAt = null;
let portalId = null;

// Raw topic store keyed by "<service>/<instance>/<subpath>" -> parsed value
const rawValues = new Map();
// Track active instances per service type (e.g. battery -> Set(['512']))
const serviceInstances = {
  battery: new Set(),
  vebus: new Set(),
  grid: new Set(),
  solarcharger: new Set(),
  pvinverter: new Set(),
};

function getConfig() {
  const dbCfg = getVictronSettings();
  const envEnabled = process.env.VICTRON_ENABLED;
  const enabled =
    dbCfg.enabled !== undefined
      ? dbCfg.enabled === '1' || dbCfg.enabled === 'true'
      : envEnabled !== undefined
      ? envEnabled !== 'false' && envEnabled !== '0'
      : true;

  const host = dbCfg.host || process.env.VICTRON_HOST || '192.168.68.84';
  const port = parseInt(dbCfg.port || process.env.VICTRON_PORT || '8883', 10) || 8883;
  const protocol = dbCfg.protocol || process.env.VICTRON_PROTOCOL || (port === 8883 ? 'mqtts' : 'mqtt');
  const username = dbCfg.username !== undefined ? dbCfg.username : (process.env.VICTRON_USERNAME || '');
  const password = dbCfg.password !== undefined ? dbCfg.password : (process.env.VICTRON_PASSWORD || '082578');
  const configuredPortalId = dbCfg.portal_id || process.env.VICTRON_PORTAL_ID || 'c0619abd18b1';
  const controlEnabled =
    dbCfg.control_enabled !== undefined
      ? dbCfg.control_enabled === '1' || dbCfg.control_enabled === 'true'
      : process.env.VICTRON_CONTROL_ENABLED === 'true' || process.env.VICTRON_CONTROL_ENABLED === '1';

  return {
    enabled,
    host,
    port,
    protocol,
    username,
    password,
    portalId: configuredPortalId,
    controlEnabled,
  };
}

function getVal(service, instance, subpath) {
  const key = `${service}/${instance}/${subpath}`;
  return rawValues.has(key) ? rawValues.get(key) : null;
}

function getNum(service, instance, subpath) {
  const v = getVal(service, instance, subpath);
  if (typeof v === 'number' && isFinite(v)) return v;
  if (typeof v === 'string' && v.trim() !== '') {
    const n = Number(v);
    return isFinite(n) ? n : null;
  }
  return null;
}

function round(val, decimals = 1) {
  if (val === null || val === undefined || !isFinite(val)) return null;
  const factor = Math.pow(10, decimals);
  return Math.round(val * factor) / factor;
}

function pickPrimaryInstance(serviceName) {
  const set = serviceInstances[serviceName];
  if (!set || set.size === 0) return null;
  // Prefer instance that has Connected === 1 and meaningful readings
  const arr = Array.from(set).sort((a, b) => Number(a) - Number(b));
  for (const inst of arr) {
    if (getNum(serviceName, inst, 'Connected') === 1) return inst;
  }
  return arr[0];
}

function extractAlarms(service, instance) {
  const prefix = `${service}/${instance}/Alarms/`;
  const active = [];
  for (const [key, val] of rawValues.entries()) {
    if (!key.startsWith(prefix)) continue;
    if (typeof val === 'number' && val > 0) {
      const alarmKey = key.slice(prefix.length);
      const baseName = alarmKey.split('/').pop();
      active.push({
        key: alarmKey,
        label: ALARM_LABELS[baseName] || alarmKey,
        level: val >= 2 ? 'alarm' : 'warning',
        code: val,
      });
    }
  }
  return active;
}

function persistHistoryMetric(topic, value) {
  if (value === null || value === undefined || !isFinite(value)) return;
  const str = String(value);
  updateState(topic, str);
  maybeAppendHistory(topic, value, 60_000);
}

function handleMessage(topic, payloadBuf) {
  const parts = topic.split('/');
  if (parts.length < 4 || parts[0] !== 'N') return;

  const incomingPortal = parts[1];
  if (incomingPortal && incomingPortal !== portalId) {
    portalId = incomingPortal;
    sendKeepalive();
  }

  const service = parts[2];
  const instance = parts[3];
  const subpath = parts.slice(4).join('/');

  let value = null;
  try {
    const parsed = JSON.parse(payloadBuf.toString());
    value = parsed && Object.prototype.hasOwnProperty.call(parsed, 'value') ? parsed.value : parsed;
  } catch {
    return;
  }

  lastReceivedAt = Date.now();

  if (!subpath) return;

  if (serviceInstances[service]) {
    serviceInstances[service].add(instance);
  }

  rawValues.set(`${service}/${instance}/${subpath}`, value);
  dirty = true;

  // Persist key numeric metrics to SQLite sensor_state + sensor_history
  if (typeof value === 'number' && isFinite(value)) {
    const battInst = pickPrimaryInstance('battery');
    const vebusInst = pickPrimaryInstance('vebus');
    const gridInst = pickPrimaryInstance('grid');

    if (service === 'battery' && instance === battInst) {
      if (subpath === 'Soc') persistHistoryMetric('victron/battery/soc', round(value, 1));
      else if (subpath === 'Dc/0/Power') persistHistoryMetric('victron/battery/power', Math.round(value));
      else if (subpath === 'Dc/0/Voltage') persistHistoryMetric('victron/battery/voltage', round(value, 2));
      else if (subpath === 'Dc/0/Current') persistHistoryMetric('victron/battery/current', round(value, 1));
      else if (subpath === 'Dc/0/Temperature') persistHistoryMetric('victron/battery/temperature', round(value, 1));
      else if (subpath === 'System/MaxCellVoltage' || subpath === 'System/MinCellVoltage') {
        const maxC = getNum('battery', battInst, 'System/MaxCellVoltage');
        const minC = getNum('battery', battInst, 'System/MinCellVoltage');
        if (maxC !== null && minC !== null) {
          persistHistoryMetric('victron/battery/cell_delta_mv', Math.round((maxC - minC) * 1000));
        }
      }
    } else if (service === 'vebus' && instance === vebusInst) {
      if (subpath === 'Ac/ActiveIn/P') persistHistoryMetric('victron/inverter/ac_in_power', Math.round(value));
      else if (subpath === 'Ac/Out/P') persistHistoryMetric('victron/inverter/ac_out_power', Math.round(value));
    } else if (service === 'grid' && instance === gridInst) {
      if (subpath === 'Ac/Power') persistHistoryMetric('victron/grid/power', Math.round(value));
      else if (subpath === 'Ac/L1/Power') persistHistoryMetric('victron/grid/l1_power', Math.round(value));
      else if (subpath === 'Ac/L2/Power') persistHistoryMetric('victron/grid/l2_power', Math.round(value));
      else if (subpath === 'Ac/L3/Power') persistHistoryMetric('victron/grid/l3_power', Math.round(value));
      else if (subpath === 'Ac/L1/Current') persistHistoryMetric('victron/grid/l1_current', round(value, 2));
      else if (subpath === 'Ac/L2/Current') persistHistoryMetric('victron/grid/l2_current', round(value, 2));
      else if (subpath === 'Ac/L3/Current') persistHistoryMetric('victron/grid/l3_current', round(value, 2));
    } else if (service === 'system' && instance === '0') {
      if (subpath === 'Dc/Battery/Soc' && (!battInst || getNum('battery', battInst, 'Soc') === null)) {
        persistHistoryMetric('victron/battery/soc', round(value, 1));
      } else if (subpath === 'Dc/Battery/Power') {
        persistHistoryMetric('victron/battery/power', Math.round(value));
      } else if (subpath === 'Dc/Battery/Current') {
        persistHistoryMetric('victron/battery/current', round(value, 1));
      } else if (subpath === 'Dc/Battery/Voltage' && (!battInst || getNum('battery', battInst, 'Dc/0/Voltage') === null)) {
        persistHistoryMetric('victron/battery/voltage', round(value, 2));
      } else if (subpath === 'Ac/Consumption/L1/Power' || subpath === 'Ac/Consumption/L2/Power' || subpath === 'Ac/Consumption/L3/Power') {
        const p1 = getNum('system', '0', 'Ac/Consumption/L1/Power');
        const p2 = getNum('system', '0', 'Ac/Consumption/L2/Power');
        const p3 = getNum('system', '0', 'Ac/Consumption/L3/Power');
        if (subpath === 'Ac/Consumption/L1/Power' && p1 !== null) persistHistoryMetric('victron/system/consumption_l1_power', Math.round(p1));
        if (subpath === 'Ac/Consumption/L2/Power' && p2 !== null) persistHistoryMetric('victron/system/consumption_l2_power', Math.round(p2));
        if (subpath === 'Ac/Consumption/L3/Power' && p3 !== null) persistHistoryMetric('victron/system/consumption_l3_power', Math.round(p3));
        persistHistoryMetric('victron/system/consumption_power', Math.round((p1 || 0) + (p2 || 0) + (p3 || 0)));
      }
    }
  }
}

function sendKeepalive() {
  if (!client || !connected) return;
  const id = portalId || getConfig().portalId;
  if (!id) return;
  try {
    // Empty payload keeps full topic updates streaming on Venus OS dbus-mqtt
    client.publish(`R/${id}/keepalive`, '');
  } catch (err) {
    console.warn('[Victron] Keepalive publish failed:', err.message);
  }
}

function buildStatus() {
  const cfg = getConfig();
  const battInst = pickPrimaryInstance('battery');
  const vebusInst = pickPrimaryInstance('vebus');
  const gridInst = pickPrimaryInstance('grid');

  // ── Battery ───────────────────────────────────────────────────
  const soc = battInst
    ? round(getNum('battery', battInst, 'Soc') ?? getNum('system', '0', 'Dc/Battery/Soc'), 1)
    : round(getNum('system', '0', 'Dc/Battery/Soc'), 1);
  const soh = battInst ? round(getNum('battery', battInst, 'Soh'), 1) : null;
  const battVoltage = battInst
    ? round(getNum('battery', battInst, 'Dc/0/Voltage') ?? getNum('system', '0', 'Dc/Battery/Voltage'), 2)
    : round(getNum('system', '0', 'Dc/Battery/Voltage'), 2);
  const battCurrent = battInst
    ? round(getNum('battery', battInst, 'Dc/0/Current') ?? getNum('system', '0', 'Dc/Battery/Current'), 1)
    : round(getNum('system', '0', 'Dc/Battery/Current'), 1);
  const battPower = battInst
    ? round(getNum('battery', battInst, 'Dc/0/Power') ?? getNum('system', '0', 'Dc/Battery/Power'), 0)
    : round(getNum('system', '0', 'Dc/Battery/Power'), 0);
  const battTemp = battInst
    ? round(getNum('battery', battInst, 'Dc/0/Temperature') ?? getNum('system', '0', 'Dc/Battery/Temperature'), 1)
    : round(getNum('system', '0', 'Dc/Battery/Temperature'), 1);

  const installedCapacityAh = battInst ? round(getNum('battery', battInst, 'InstalledCapacity'), 0) : null;
  const estimatedCapacityKwh = installedCapacityAh !== null ? round((installedCapacityAh * 51.2) / 1000, 1) : null;
  const remainingKwh =
    estimatedCapacityKwh !== null && soc !== null
      ? round((estimatedCapacityKwh * soc) / 100, 2)
      : null;

  const minCellV = battInst ? round(getNum('battery', battInst, 'System/MinCellVoltage'), 3) : null;
  const maxCellV = battInst ? round(getNum('battery', battInst, 'System/MaxCellVoltage'), 3) : null;
  const cellDeltaMv =
    minCellV !== null && maxCellV !== null ? Math.round((maxCellV - minCellV) * 1000) : null;
  const minCellTemp = battInst ? round(getNum('battery', battInst, 'System/MinCellTemperature'), 1) : null;
  const maxCellTemp = battInst ? round(getNum('battery', battInst, 'System/MaxCellTemperature'), 1) : null;

  const battState =
    battPower === null
      ? 'unknown'
      : battPower > 25
      ? 'charging'
      : battPower < -25
      ? 'discharging'
      : 'idle';

  const battery = {
    instance: battInst,
    connected: battInst ? getNum('battery', battInst, 'Connected') === 1 : soc !== null,
    productName: battInst ? (getVal('battery', battInst, 'CustomName') || getVal('battery', battInst, 'ProductName') || 'LiFePO4 BMS') : null,
    soc,
    soh,
    voltage: battVoltage,
    current: battCurrent,
    power: battPower,
    temperature: battTemp,
    state: battState,
    installedCapacityAh,
    estimatedCapacityKwh,
    remainingKwh,
    minCellVoltage: minCellV,
    maxCellVoltage: maxCellV,
    cellDeltaMv,
    minVoltageCellId: battInst ? getVal('battery', battInst, 'System/MinVoltageCellId') : null,
    maxVoltageCellId: battInst ? getVal('battery', battInst, 'System/MaxVoltageCellId') : null,
    minCellTemp,
    maxCellTemp,
    modulesOnline: battInst ? getNum('battery', battInst, 'System/NrOfModulesOnline') : null,
    modulesOffline: battInst ? getNum('battery', battInst, 'System/NrOfModulesOffline') : null,
    modulesBlockingCharge: battInst ? getNum('battery', battInst, 'System/NrOfModulesBlockingCharge') : null,
    modulesBlockingDischarge: battInst ? getNum('battery', battInst, 'System/NrOfModulesBlockingDischarge') : null,
    maxChargeCurrent: battInst ? round(getNum('battery', battInst, 'Info/MaxChargeCurrent'), 0) : null,
    maxDischargeCurrent: battInst ? round(getNum('battery', battInst, 'Info/MaxDischargeCurrent'), 0) : null,
    maxChargeVoltage: battInst ? round(getNum('battery', battInst, 'Info/MaxChargeVoltage'), 2) : null,
    alarms: battInst ? extractAlarms('battery', battInst) : [],
  };

  // ── Inverter / VE.Bus ─────────────────────────────────────────
  const vebusState = vebusInst ? getNum('vebus', vebusInst, 'State') : null;
  const vebusMode = vebusInst ? getNum('vebus', vebusInst, 'Mode') : null;
  const invAcInPower = vebusInst ? round(getNum('vebus', vebusInst, 'Ac/ActiveIn/P'), 0) : null;
  const invDcPower = vebusInst ? round(getNum('vebus', vebusInst, 'Dc/0/Power'), 0) : null;
  const hub4ModeEarly = getNum('settings', '0', 'Settings/CGwacs/Hub4Mode');

  // In Victron ESS mode, VE.Bus reports state 3/4/5 (Bulk/Absorption/Float) even while inverting/discharging into the grid
  let inverterStateLabel = vebusState !== null ? (VEBUS_STATE_LABELS[vebusState] || `Tila ${vebusState}`) : 'Ei dataa';
  if (vebusState !== null && (vebusState === 3 || vebusState === 4 || vebusState === 5) && hub4ModeEarly !== null) {
    const effPower = battPower ?? invDcPower;
    if ((effPower !== null && effPower < -60) || (invAcInPower !== null && invAcInPower < -60)) {
      inverterStateLabel = 'ESS Purku (Invertteri)';
    } else if (effPower !== null && effPower > 80) {
      inverterStateLabel = vebusState === 3 ? 'ESS Lataus (Bulk)' : vebusState === 4 ? 'ESS Lataus (Absorptio)' : 'ESS Ylläpito';
    } else {
      inverterStateLabel = 'ESS Valmiustila';
    }
  }

  const inverter = {
    instance: vebusInst,
    connected: vebusInst !== null && (getNum('vebus', vebusInst, 'Ac/ActiveIn/Connected') === 1 || vebusState !== null),
    productName: vebusInst ? (getVal('vebus', vebusInst, 'ProductName') || 'Victron VE.Bus') : null,
    stateCode: vebusState,
    stateLabel: inverterStateLabel,
    modeCode: vebusMode,
    modeLabel: vebusMode !== null ? (VEBUS_MODE_LABELS[vebusMode] || `Tila ${vebusMode}`) : '—',
    phases: vebusInst ? (getNum('vebus', vebusInst, 'Ac/NumberOfPhases') || 1) : 1,
    nominalPowerW: vebusInst ? round(getNum('vebus', vebusInst, 'Ac/Out/NominalInverterPower') ?? getNum('vebus', vebusInst, 'Ac/Out/L1/NominalInverterPower'), 0) : null,
    acInConnected: vebusInst ? getNum('vebus', vebusInst, 'Ac/ActiveIn/Connected') === 1 : false,
    currentLimitA: vebusInst ? round(getNum('vebus', vebusInst, 'Ac/ActiveIn/CurrentLimit'), 1) : null,
    acInPower: invAcInPower,
    acOutPower: vebusInst ? round(getNum('vebus', vebusInst, 'Ac/Out/P'), 0) : null,
    dcPower: invDcPower,
    dcVoltage: vebusInst ? round(getNum('vebus', vebusInst, 'Dc/0/Voltage'), 2) : null,
    dcCurrent: vebusInst ? round(getNum('vebus', vebusInst, 'Dc/0/Current'), 1) : null,
    acIn: {
      l1: vebusInst ? {
        power: round(getNum('vebus', vebusInst, 'Ac/ActiveIn/L1/P'), 0),
        voltage: round(getNum('vebus', vebusInst, 'Ac/ActiveIn/L1/V'), 1),
        current: round(getNum('vebus', vebusInst, 'Ac/ActiveIn/L1/I'), 2),
        frequency: round(getNum('vebus', vebusInst, 'Ac/ActiveIn/L1/F'), 2),
      } : null,
      l2: vebusInst && getNum('vebus', vebusInst, 'Ac/ActiveIn/L2/V') !== null ? {
        power: round(getNum('vebus', vebusInst, 'Ac/ActiveIn/L2/P'), 0),
        voltage: round(getNum('vebus', vebusInst, 'Ac/ActiveIn/L2/V'), 1),
        current: round(getNum('vebus', vebusInst, 'Ac/ActiveIn/L2/I'), 2),
        frequency: round(getNum('vebus', vebusInst, 'Ac/ActiveIn/L2/F'), 2),
      } : null,
      l3: vebusInst && getNum('vebus', vebusInst, 'Ac/ActiveIn/L3/V') !== null ? {
        power: round(getNum('vebus', vebusInst, 'Ac/ActiveIn/L3/P'), 0),
        voltage: round(getNum('vebus', vebusInst, 'Ac/ActiveIn/L3/V'), 1),
        current: round(getNum('vebus', vebusInst, 'Ac/ActiveIn/L3/I'), 2),
        frequency: round(getNum('vebus', vebusInst, 'Ac/ActiveIn/L3/F'), 2),
      } : null,
    },
    acOut: {
      l1: vebusInst ? {
        power: round(getNum('vebus', vebusInst, 'Ac/Out/L1/P'), 0),
        voltage: round(getNum('vebus', vebusInst, 'Ac/Out/L1/V'), 1),
        current: round(getNum('vebus', vebusInst, 'Ac/Out/L1/I'), 2),
        frequency: round(getNum('vebus', vebusInst, 'Ac/Out/L1/F'), 2),
      } : null,
      l2: vebusInst && getNum('vebus', vebusInst, 'Ac/Out/L2/V') !== null ? {
        power: round(getNum('vebus', vebusInst, 'Ac/Out/L2/P'), 0),
        voltage: round(getNum('vebus', vebusInst, 'Ac/Out/L2/V'), 1),
        current: round(getNum('vebus', vebusInst, 'Ac/Out/L2/I'), 2),
        frequency: round(getNum('vebus', vebusInst, 'Ac/Out/L2/F'), 2),
      } : null,
      l3: vebusInst && getNum('vebus', vebusInst, 'Ac/Out/L3/V') !== null ? {
        power: round(getNum('vebus', vebusInst, 'Ac/Out/L3/P'), 0),
        voltage: round(getNum('vebus', vebusInst, 'Ac/Out/L3/V'), 1),
        current: round(getNum('vebus', vebusInst, 'Ac/Out/L3/I'), 2),
        frequency: round(getNum('vebus', vebusInst, 'Ac/Out/L3/F'), 2),
      } : null,
    },
    energy: vebusInst ? {
      acInToInverterKwh: round(getNum('vebus', vebusInst, 'Energy/AcIn1ToInverter'), 2),
      inverterToAcInKwh: round(getNum('vebus', vebusInst, 'Energy/InverterToAcIn1'), 2),
      acInToAcOutKwh: round(getNum('vebus', vebusInst, 'Energy/AcIn1ToAcOut'), 2),
      inverterToAcOutKwh: round(getNum('vebus', vebusInst, 'Energy/InverterToAcOut'), 2),
    } : null,
    alarms: vebusInst ? extractAlarms('vebus', vebusInst) : [],
  };

  // ── Grid Meter ────────────────────────────────────────────────
  const grid = {
    instance: gridInst,
    connected: gridInst ? getNum('grid', gridInst, 'Connected') === 1 : false,
    productName: gridInst ? (getVal('grid', gridInst, 'ProductName') || 'Sähkömittari') : null,
    serial: gridInst ? getVal('grid', gridInst, 'Serial') : null,
    power: gridInst ? round(getNum('grid', gridInst, 'Ac/Power'), 0) : null,
    frequency: gridInst ? round(getNum('grid', gridInst, 'Ac/Frequency'), 2) : null,
    energyForwardKwh: gridInst ? round(getNum('grid', gridInst, 'Ac/Energy/Forward'), 2) : null,
    energyReverseKwh: gridInst ? round(getNum('grid', gridInst, 'Ac/Energy/Reverse'), 2) : null,
    l1: gridInst ? {
      power: round(getNum('grid', gridInst, 'Ac/L1/Power'), 0),
      voltage: round(getNum('grid', gridInst, 'Ac/L1/Voltage'), 1),
      current: round(getNum('grid', gridInst, 'Ac/L1/Current'), 2),
    } : null,
    l2: gridInst ? {
      power: round(getNum('grid', gridInst, 'Ac/L2/Power'), 0),
      voltage: round(getNum('grid', gridInst, 'Ac/L2/Voltage'), 1),
      current: round(getNum('grid', gridInst, 'Ac/L2/Current'), 2),
    } : null,
    l3: gridInst ? {
      power: round(getNum('grid', gridInst, 'Ac/L3/Power'), 0),
      voltage: round(getNum('grid', gridInst, 'Ac/L3/Voltage'), 1),
      current: round(getNum('grid', gridInst, 'Ac/L3/Current'), 2),
    } : null,
  };

  // ── System & Consumption ──────────────────────────────────────
  const c1 = getNum('system', '0', 'Ac/Consumption/L1/Power') ?? 0;
  const c2 = getNum('system', '0', 'Ac/Consumption/L2/Power') ?? 0;
  const c3 = getNum('system', '0', 'Ac/Consumption/L3/Power') ?? 0;
  const pvDc = getNum('system', '0', 'Dc/Pv/Power') ?? 0;
  const pvAc1 = getNum('system', '0', 'Ac/PvOnGrid/L1/Power') ?? 0;
  const pvAc2 = getNum('system', '0', 'Ac/PvOnGrid/L2/Power') ?? 0;
  const pvAc3 = getNum('system', '0', 'Ac/PvOnGrid/L3/Power') ?? 0;
  const pvOut1 = getNum('system', '0', 'Ac/PvOnOutput/L1/Power') ?? 0;
  const sysStateCode = getNum('system', '0', 'SystemState/State');

  const system = {
    stateCode: sysStateCode,
    stateLabel: sysStateCode !== null ? (SYSTEM_STATE_LABELS[sysStateCode] || `Tila ${sysStateCode}`) : '—',
    acConsumptionPower: Math.round(c1 + c2 + c3),
    acConsumptionL1: Math.round(c1),
    acConsumptionL2: Math.round(c2),
    acConsumptionL3: Math.round(c3),
    pvPower: Math.round(pvDc + pvAc1 + pvAc2 + pvAc3 + pvOut1),
    chargeDisabled: getNum('system', '0', 'SystemState/ChargeDisabled') === 1,
    dischargeDisabled: getNum('system', '0', 'SystemState/DischargeDisabled') === 1,
    lowSoc: getNum('system', '0', 'SystemState/LowSoc') === 1,
    peakShaving: getNum('system', '0', 'SystemState/PeakShaving') === 1,
  };

  // ── ESS Settings ──────────────────────────────────────────────
  const hub4Mode = getNum('settings', '0', 'Settings/CGwacs/Hub4Mode');
  const batteryLifeState = getNum('settings', '0', 'Settings/CGwacs/BatteryLife/State');
  let hub4ModeLabel = hub4Mode !== null ? (HUB4_MODE_LABELS[hub4Mode] || `Tila ${hub4Mode}`) : '—';
  if (hub4Mode === 1 && batteryLifeState === 10) {
    hub4ModeLabel = 'ESS Optimoitu (ilman BatteryLife)';
  } else if (hub4Mode === 1 && batteryLifeState === 9) {
    hub4ModeLabel = 'ESS Pidä akut täynnä';
  }
  const ess = {
    hub4Mode,
    hub4ModeLabel,
    acPowerSetPoint: round(getNum('settings', '0', 'Settings/CGwacs/AcPowerSetPoint'), 0),
    minSocLimit: round(getNum('settings', '0', 'Settings/CGwacs/BatteryLife/MinimumSocLimit'), 0),
    activeSocLimit: round(getNum('settings', '0', 'Settings/CGwacs/BatteryLife/SocLimit'), 0),
    batteryLifeState,
    maxChargePower: round(getNum('settings', '0', 'Settings/CGwacs/MaxChargePower'), 0),
    maxDischargePower: round(getNum('settings', '0', 'Settings/CGwacs/MaxDischargePower'), 0),
    maxFeedInPower: round(getNum('settings', '0', 'Settings/CGwacs/MaxFeedInPower'), 0),
    preventFeedback: getNum('settings', '0', 'Settings/CGwacs/PreventFeedback'),
    dynamicEssMode: getNum('settings', '0', 'Settings/DynamicEss/Mode'),
  };

  return {
    enabled: cfg.enabled,
    connected,
    controlEnabled: cfg.controlEnabled,
    host: cfg.host,
    port: cfg.port,
    protocol: cfg.protocol,
    portalId: portalId || cfg.portalId,
    firmwareVersion: getVal('platform', '0', 'Firmware/Installed/Version') || null,
    lastReceivedAt,
    lastError,
    battery,
    inverter,
    grid,
    system,
    ess,
    ts: Date.now(),
  };
}

function disconnect() {
  if (keepaliveTimer) {
    clearInterval(keepaliveTimer);
    keepaliveTimer = null;
  }
  if (broadcastTimer) {
    clearInterval(broadcastTimer);
    broadcastTimer = null;
  }
  if (client) {
    try {
      client.end(true);
    } catch {
      // ignore
    }
    client = null;
  }
  connected = false;
}

function connect() {
  disconnect();
  const cfg = getConfig();
  if (!cfg.enabled) {
    console.log('[Victron] Disabled via configuration');
    return;
  }
  if (!cfg.host) {
    console.log('[Victron] No host configured — skipping connection');
    return;
  }

  portalId = cfg.portalId || portalId;
  const brokerUrl = `${cfg.protocol}://${cfg.host}:${cfg.port}`;
  console.log(`[Victron] Connecting to Venus OS at ${brokerUrl} (Control: ${cfg.controlEnabled ? 'ENABLED' : 'READ-ONLY'})`);

  client = mqtt.connect(brokerUrl, {
    username: cfg.username || '',
    password: cfg.password || '',
    rejectUnauthorized: false, // Venus OS uses local self-signed certificate
    reconnectPeriod: 10000,
    connectTimeout: 8000,
    clientId: `kotialy_victron_${Math.random().toString(16).slice(2, 8)}`,
  });

  client.on('connect', () => {
    connected = true;
    lastError = null;
    console.log(`[Victron] Connected to Venus OS (${cfg.host}:${cfg.port})`);

    const id = portalId || '+';
    client.subscribe([
      `N/${id}/system/0/#`,
      `N/${id}/battery/#`,
      `N/${id}/vebus/#`,
      `N/${id}/grid/#`,
      `N/${id}/solarcharger/#`,
      `N/${id}/pvinverter/#`,
      `N/${id}/platform/0/Firmware/#`,
      `N/${id}/settings/0/Settings/CGwacs/#`,
      `N/${id}/settings/0/Settings/DynamicEss/#`,
    ]);

    // Trigger immediate full publish & keepalive loop (required by Venus OS every <60s)
    sendKeepalive();
    if (keepaliveTimer) clearInterval(keepaliveTimer);
    keepaliveTimer = setInterval(sendKeepalive, 25000);

    if (wsBroadcastFn) {
      wsBroadcastFn({ type: 'victron_update', victron: buildStatus() });
    }
  });

  client.on('message', handleMessage);

  client.on('reconnect', () => {
    connected = false;
  });

  client.on('close', () => {
    connected = false;
  });

  client.on('error', (err) => {
    lastError = err.message;
    console.error(`[Victron] MQTTS error (${cfg.host}:${cfg.port}):`, err.message);
  });

  // Fast 2s broadcast & real-time 16A single-phase grid meter export guard (Caruna/Herrfors 16A limit on L1)
  const MAX_GRID_PHASE_EXPORT_A = 15.5; // Safe margin below 16.0 A grid meter limit
  broadcastTimer = setInterval(() => {
    if (dirty && wsBroadcastFn) {
      dirty = false;
      const st = buildStatus();
      wsBroadcastFn({ type: 'victron_update', victron: st });

      // Real-time L1 grid export guard: if discharging and L1 export approaches/exceeds 15.5A, immediately cap MaxDischargePower
      if (st.controlEnabled && st.connected && st.ess?.maxDischargePower > 0 && st.inverter?.phases === 1) {
        const l1V = st.grid?.l1?.voltage || 230;
        const l1LoadW = Math.max(0, st.system?.acConsumptionL1 || 0);
        const maxSafeDischargeW = Math.max(500, Math.round(l1LoadW + MAX_GRID_PHASE_EXPORT_A * l1V));
        const l1GridCurrent = st.grid?.l1?.current;

        if (
          (l1GridCurrent !== null && l1GridCurrent < -MAX_GRID_PHASE_EXPORT_A) ||
          st.ess.maxDischargePower > maxSafeDischargeW + 150
        ) {
          const cappedW = Math.min(st.ess.maxDischargePower, maxSafeDischargeW);
          if (cappedW < st.ess.maxDischargePower - 50) {
            try {
              writeEssControl({ maxDischargePower: cappedW }, { onlyChanged: true });
              console.log(
                `[Victron] 🛡️ 16A L1 mittarisuoja: rajoitettiin MaxDischargePower ${st.ess.maxDischargePower} W -> ${cappedW} W (L1 kuorma ${l1LoadW} W, L1 mittarivirta ${l1GridCurrent ?? '?'} A)`
              );
            } catch {
              // ignore guard write errors
            }
          }
        }
      }
    }
  }, 2000);
}

function init(wsBroadcast) {
  wsBroadcastFn = wsBroadcast;
  connect();
}

function getStatus() {
  return buildStatus();
}

function isConnected() {
  return connected;
}

/**
 * Update Victron connection or safety settings in SQLite and reconnect if needed.
 */
function updateSettings(updates = {}) {
  let needsReconnect = false;
  if (updates.enabled !== undefined) {
    updateVictronSetting('enabled', updates.enabled ? '1' : '0');
    needsReconnect = true;
  }
  if (updates.host !== undefined && String(updates.host).trim()) {
    updateVictronSetting('host', String(updates.host).trim());
    needsReconnect = true;
  }
  if (updates.port !== undefined && !isNaN(parseInt(updates.port, 10))) {
    updateVictronSetting('port', String(parseInt(updates.port, 10)));
    needsReconnect = true;
  }
  if (updates.protocol !== undefined && (updates.protocol === 'mqtts' || updates.protocol === 'mqtt')) {
    updateVictronSetting('protocol', updates.protocol);
    needsReconnect = true;
  }
  if (updates.username !== undefined) {
    updateVictronSetting('username', String(updates.username));
    needsReconnect = true;
  }
  if (updates.password !== undefined && String(updates.password).trim() !== '') {
    updateVictronSetting('password', String(updates.password));
    needsReconnect = true;
  }
  if (updates.portalId !== undefined && String(updates.portalId).trim()) {
    updateVictronSetting('portal_id', String(updates.portalId).trim());
    portalId = String(updates.portalId).trim();
    needsReconnect = true;
  }
  if (updates.controlEnabled !== undefined) {
    updateVictronSetting('control_enabled', updates.controlEnabled ? '1' : '0');
  }

  if (needsReconnect) {
    rawValues.clear();
    Object.values(serviceInstances).forEach((s) => s.clear());
    connect();
  } else if (wsBroadcastFn) {
    wsBroadcastFn({ type: 'victron_update', victron: buildStatus() });
  }

  return buildStatus();
}

/**
 * Safe write command to Venus OS ESS / VE.Bus (strictly blocked unless controlEnabled === true).
 * Pass { onlyChanged: true } to skip publishing values that already match Venus OS state.
 */
function writeEssControl(params = {}, options = {}) {
  const cfg = getConfig();
  if (!cfg.controlEnabled) {
    const err = new Error('Victron-ohjaus on lukittu vain-luku -tilaan. Ota ohjaus käyttöön asetuksista kun järjestelmä on tuotantokäytössä.');
    err.statusCode = 403;
    throw err;
  }
  if (!client || !connected || !portalId) {
    const err = new Error('Ei yhteyttä Victron Venus OS -laitteeseen.');
    err.statusCode = 503;
    throw err;
  }

  const onlyChanged = Boolean(options.onlyChanged);
  const applied = [];
  const pub = (service, instance, subpath, value) => {
    if (onlyChanged) {
      const current = getNum(service, instance, subpath);
      if (current !== null && Math.abs(current - value) < 0.5) {
        return;
      }
    }
    const topic = `W/${portalId}/${service}/${instance}/${subpath}`;
    client.publish(topic, JSON.stringify({ value }));
    applied.push({ topic, value });
  };

  if (params.hub4Mode !== undefined) {
    const hm = parseInt(params.hub4Mode, 10);
    if ([1, 2, 3].includes(hm)) pub('settings', '0', 'Settings/CGwacs/Hub4Mode', hm);
  }
  if (params.batteryLifeState !== undefined) {
    const bls = parseInt(params.batteryLifeState, 10);
    if (!isNaN(bls) && bls >= 0 && bls <= 12) {
      // States 10, 11 (Discharged) and 12 (Sustain) are all sub-states of "Optimized without BatteryLife".
      // Skip re-writing 10 if Venus OS is already in 10/11/12 to avoid fighting its internal state machine.
      const currentBls = getNum('settings', '0', 'Settings/CGwacs/BatteryLife/State');
      const alreadyOptimizedNoBL = onlyChanged && bls === 10 && currentBls !== null && currentBls >= 10 && currentBls <= 12;
      if (!alreadyOptimizedNoBL) {
        pub('settings', '0', 'Settings/CGwacs/BatteryLife/State', bls);
      }
    }
  }
  if (params.minSocLimit !== undefined) {
    const soc = Math.max(5, Math.min(100, Math.round(Number(params.minSocLimit))));
    if (!isNaN(soc)) pub('settings', '0', 'Settings/CGwacs/BatteryLife/MinimumSocLimit', soc);
  }
  if (params.acPowerSetPoint !== undefined) {
    const w = Math.max(-15000, Math.min(15000, Math.round(Number(params.acPowerSetPoint))));
    if (!isNaN(w)) pub('settings', '0', 'Settings/CGwacs/AcPowerSetPoint', w);
  }
  if (params.maxChargePower !== undefined) {
    const w = Number(params.maxChargePower);
    if (!isNaN(w) && w >= -1 && w <= 15000) pub('settings', '0', 'Settings/CGwacs/MaxChargePower', Math.round(w));
  }
  if (params.maxDischargePower !== undefined) {
    const w = Number(params.maxDischargePower);
    if (!isNaN(w) && w >= -1 && w <= 15000) pub('settings', '0', 'Settings/CGwacs/MaxDischargePower', Math.round(w));
  }
  if (params.maxFeedInPower !== undefined) {
    const w = Number(params.maxFeedInPower);
    if (!isNaN(w) && w >= -1 && w <= 15000) pub('settings', '0', 'Settings/CGwacs/MaxFeedInPower', Math.round(w));
  }
  if (params.preventFeedback !== undefined) {
    const v = params.preventFeedback ? 1 : 0;
    pub('settings', '0', 'Settings/CGwacs/PreventFeedback', v);
  }
  if (params.inverterMode !== undefined) {
    const vebusInst = pickPrimaryInstance('vebus');
    const m = parseInt(params.inverterMode, 10);
    if (vebusInst && [1, 2, 3, 4].includes(m)) {
      pub('vebus', vebusInst, 'Mode', m);
    }
  }

  if (applied.length > 0) {
    console.log('[Victron] Applied ESS control writes:', applied);
  }
  return { ok: true, applied, status: buildStatus() };
}

/**
 * Translate a high-level ESS Optimizer action into Venus OS register writes.
 * Still strictly gated by controlEnabled === true via writeEssControl.
 */
function applyOptimizerCommand(cmd) {
  if (!cmd || !cmd.essPayload) return { ok: false, skipped: true, applied: [] };
  return writeEssControl(cmd.essPayload, { onlyChanged: true });
}

/**
 * Emergency hardware shutdown (Fire / Smoke / CO alarm).
 * Immediately switches MultiPlus-II inverter Mode to 4 (OFF) and zeroes all ESS power limits.
 * Bypasses onlyChanged and read-only lock to guarantee life/property safety when Venus OS is reachable.
 */
function emergencyShutdown(reason = 'Palo- / häkähälytys') {
  if (!client || !connected || !portalId) {
    console.error(`[Victron] 🚨 EMERGENCY SHUTDOWN requested (${reason}), but Venus OS is disconnected!`);
    return { ok: false, error: 'Venus OS ei ole yhteydessä', applied: [] };
  }

  const applied = [];
  const forcePub = (service, instance, subpath, value) => {
    const topic = `W/${portalId}/${service}/${instance}/${subpath}`;
    client.publish(topic, JSON.stringify({ value }));
    applied.push({ topic, value });
  };

  // 1. Cut inverter/charger completely OFF (VE.Bus Mode = 4)
  const vebusInst = pickPrimaryInstance('vebus');
  if (vebusInst) {
    forcePub('vebus', vebusInst, 'Mode', 4);
  }
  // 2. Zero all ESS charge/discharge/feed-in limits and block grid feedback
  forcePub('settings', '0', 'Settings/CGwacs/MaxChargePower', 0);
  forcePub('settings', '0', 'Settings/CGwacs/MaxDischargePower', 0);
  forcePub('settings', '0', 'Settings/CGwacs/MaxFeedInPower', 0);
  forcePub('settings', '0', 'Settings/CGwacs/PreventFeedback', 1);
  forcePub('settings', '0', 'Settings/CGwacs/AcPowerSetPoint', 0);

  console.error(`[Victron] 🚨 EMERGENCY SHUTDOWN EXECUTED (${reason}):`, applied);
  return { ok: true, applied, status: buildStatus() };
}

/**
 * Restore inverter Mode back to 3 (On) after user acknowledges & clears an emergency shutdown.
 */
function restoreFromEmergency() {
  return writeEssControl({ inverterMode: 3 }, { onlyChanged: false });
}

module.exports = {
  init,
  connect,
  disconnect,
  getStatus,
  isConnected,
  updateSettings,
  writeEssControl,
  applyOptimizerCommand,
  emergencyShutdown,
  restoreFromEmergency,
};
