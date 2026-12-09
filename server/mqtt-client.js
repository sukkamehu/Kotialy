const mqtt = require('mqtt');
require('dotenv').config();

const { TOPICS } = require('./topics');
const { updateState, maybeAppendHistory } = require('./db');

const MQTT_HOST = process.env.MQTT_HOST || 'localhost';
const MQTT_PORT = parseInt(process.env.MQTT_PORT || '1883');
const BASE_TOPIC = process.env.MQTT_BASE_TOPIC || 'panasonic_heat_pump';
const HISTORY_INTERVAL_MS = parseInt(process.env.HISTORY_INTERVAL || '60') * 1000;

let client = null;
let wsClients = new Set(); // WebSocket clients to broadcast to
let connected = false;
let lastReceivedAt = null;

const SUBSCRIBE_PATTERNS = [
  `${BASE_TOPIC}/main/#`,
  `${BASE_TOPIC}/extra/#`,
  `${BASE_TOPIC}/lattialampopumppu/#`,
  `${BASE_TOPIC}/sulanapito/#`,
  `lattialampopumppu/#`,
  `sulanapito/#`,
  `stat/lattialampopumppu/#`,
  `stat/sulanapito/#`,
  `tele/lattialampopumppu/#`,
  `tele/sulanapito/#`,
  `cmnd/lattialampopumppu/#`,
  `cmnd/sulanapito/#`,
  `cmnd/sauna/#`,
  `sauna/#`,
  `tuya/#`,
  `nordpool/#`,
  `stat/#`,
  `tele/#`,
  `tapo/#`,
  `cmnd/tapo/#`,
  `stat/tapo/#`,
  `tele/tapo/#`,
  `${BASE_TOPIC}/LWT`,
  `${BASE_TOPIC}/stats`,
  `${BASE_TOPIC}/log`,
];

function init(wsBroadcast, onConnect) {
  const brokerUrl = process.env.MQTT_URL || `mqtt://${MQTT_HOST}:${MQTT_PORT}`;
  console.log(`[MQTT] Connecting to ${brokerUrl} ...`);

  const opts = {
    clientId: `kotialy_${Math.random().toString(16).slice(2, 8)}`,
    clean: true,
    reconnectPeriod: 5000,
  };

  if (process.env.MQTT_USERNAME) {
    opts.username = process.env.MQTT_USERNAME;
    opts.password = process.env.MQTT_PASSWORD;
  }

  client = mqtt.connect(brokerUrl, opts);

  client.on('connect', () => {
    connected = true;
    console.log(`[MQTT] Connected to ${brokerUrl}`);
    SUBSCRIBE_PATTERNS.forEach((pattern) => {
      client.subscribe(pattern, { qos: 0 }, (err) => {
        if (err) console.error(`[MQTT] Subscribe error for ${pattern}:`, err);
        else console.log(`[MQTT] Subscribed: ${pattern}`);
      });
    });

    if (typeof onConnect === 'function') {
      try {
        onConnect();
      } catch (err) {
        console.error('[MQTT] onConnect handler error:', err);
      }
    }

    // Broadcast connection status
    wsBroadcast({
      type: 'mqtt_status',
      connected: true,
      broker: brokerUrl,
      ts: Date.now(),
    });
  });

  // 'disconnect' only fires on an MQTT 5 broker-initiated DISCONNECT packet.
  // A dropped/closed connection surfaces as 'close'/'offline', so listen for
  // those too or the UI keeps showing the broker as online after it dies.
  const onDisconnected = (reason) => {
    if (!connected) return;
    connected = false;
    console.log(`[MQTT] Disconnected (${reason})`);
    wsBroadcast({ type: 'mqtt_status', connected: false, ts: Date.now() });
  };

  client.on('disconnect', () => onDisconnected('disconnect'));
  client.on('close', () => onDisconnected('close'));
  client.on('offline', () => onDisconnected('offline'));

  client.on('error', (err) => {
    console.error('[MQTT] Error:', err.message);
    wsBroadcast({
      type: 'mqtt_status',
      connected: false,
      error: err.message,
      ts: Date.now(),
    });
  });

  client.on('reconnect', () => {
    console.log('[MQTT] Reconnecting...');
    wsBroadcast({ type: 'mqtt_status', connected: false, reconnecting: true, ts: Date.now() });
  });

  client.on('message', (fullTopic, payload) => {
    // Strip base topic prefix if present
    const topic = fullTopic.startsWith(BASE_TOPIC + '/')
      ? fullTopic.slice(BASE_TOPIC.length + 1)
      : fullTopic;

    const rawValue = payload.toString().trim();
    if (rawValue === '') return;

    lastReceivedAt = Date.now();

    // Handle Tasmota JSON telemetry / results (e.g. stat/lattialampopumppu/RESULT = {"POWER":"ON"})
    if (
      (topic.includes('lattialampopumppu') || fullTopic.includes('lattialampopumppu')) &&
      rawValue.startsWith('{')
    ) {
      try {
        const parsed = JSON.parse(rawValue);
        if (parsed.POWER) {
          const pVal = parsed.POWER.toUpperCase();
          updateState('lattialampopumppu/stat/POWER', pVal);
          updateState('stat/lattialampopumppu/POWER', pVal);
          wsBroadcast({
            type: 'state_update',
            topic: 'lattialampopumppu/stat/POWER',
            value: pVal,
            label: 'Lattialämmityksen kiertopumppu (Sonoff)',
            unit: '',
            category: 'buffer',
            displayValue: pVal === 'ON' ? 'Käynnissä' : 'Pois päältä',
            ts: Date.now(),
          });
        }
      } catch {
        // Not valid json, proceed normally
      }
    }

    // Handle direct Tasmota power status for floor pump
    if (
      topic === 'stat/lattialampopumppu/POWER' ||
      topic === 'lattialampopumppu/stat/POWER' ||
      fullTopic === 'stat/lattialampopumppu/POWER' ||
      fullTopic === 'lattialampopumppu/stat/POWER'
    ) {
      const pVal = rawValue.toUpperCase() === 'ON' || rawValue === '1' ? 'ON' : 'OFF';
      updateState('lattialampopumppu/stat/POWER', pVal);
      updateState('stat/lattialampopumppu/POWER', pVal);
      wsBroadcast({
        type: 'state_update',
        topic: 'lattialampopumppu/stat/POWER',
        value: pVal,
        label: 'Lattialämmityksen kiertopumppu (Sonoff)',
        unit: '',
        category: 'buffer',
        displayValue: pVal === 'ON' ? 'Käynnissä' : 'Pois päältä',
        ts: Date.now(),
      });
      return;
    }

    // Handle Tasmota JSON telemetry / results for defrost cable
    if (
      (topic.includes('sulanapito') || fullTopic.includes('sulanapito')) &&
      rawValue.startsWith('{')
    ) {
      try {
        const parsed = JSON.parse(rawValue);
        if (parsed.POWER) {
          const pVal = parsed.POWER.toUpperCase();
          updateState('sulanapito/stat/POWER', pVal);
          updateState('stat/sulanapito/POWER', pVal);
          wsBroadcast({
            type: 'state_update',
            topic: 'sulanapito/stat/POWER',
            value: pVal,
            label: 'VILP Sulanapitokaapeli (Sonoff)',
            unit: '',
            category: 'outdoor',
            displayValue: pVal === 'ON' ? 'Päällä' : 'Pois päältä',
            ts: Date.now(),
          });
        }
      } catch {
        // Not valid json, proceed normally
      }
    }

    // Handle direct Tasmota power status for defrost cable
    if (
      topic === 'stat/sulanapito/POWER' ||
      topic === 'sulanapito/stat/POWER' ||
      fullTopic === 'stat/sulanapito/POWER' ||
      fullTopic === 'sulanapito/stat/POWER'
    ) {
      const pVal = rawValue.toUpperCase() === 'ON' || rawValue === '1' ? 'ON' : 'OFF';
      updateState('sulanapito/stat/POWER', pVal);
      updateState('stat/sulanapito/POWER', pVal);
      wsBroadcast({
        type: 'state_update',
        topic: 'sulanapito/stat/POWER',
        value: pVal,
        label: 'VILP Sulanapitokaapeli (Sonoff)',
        unit: '',
        category: 'outdoor',
        displayValue: pVal === 'ON' ? 'Päällä' : 'Pois päältä',
        ts: Date.now(),
      });
      return;
    }

    // Handle Sauna commands from MQTT (e.g. ESP32 Sauna Display)
    if (
      topic === 'cmnd/sauna/power' ||
      topic === 'cmnd/sauna/switch' ||
      fullTopic === 'cmnd/sauna/power' ||
      fullTopic === 'cmnd/sauna/switch'
    ) {
      const tuyaService = require('./devices/tuya-service');
      const upper = rawValue.trim().toUpperCase();
      const parsedMins = parseInt(rawValue, 10);
      const turnOn =
        upper === 'ON' ||
        upper === '1' ||
        upper === 'TRUE' ||
        (!isNaN(parsedMins) && parsedMins > 1);
      const duration = !isNaN(parsedMins) && parsedMins > 1 ? parsedMins : 105;
      console.log(`[MQTT] Received sauna command: power=${turnOn}, duration=${duration}m`);
      tuyaService.setSaunaPower(turnOn, duration).catch((err) => {
        console.error('[MQTT] Sauna power command error:', err.message);
      });
      return;
    }

    // Handle Sauna light preset commands from MQTT (e.g. ESP32 Sauna Display)
    if (
      topic === 'cmnd/sauna/light_preset' ||
      topic === 'cmnd/sauna/lights' ||
      fullTopic === 'cmnd/sauna/light_preset' ||
      fullTopic === 'cmnd/sauna/lights'
    ) {
      const tuyaService = require('./devices/tuya-service');
      console.log(`[MQTT] Received sauna light preset command: ${rawValue}`);
      tuyaService.setSaunaLightPreset(rawValue).catch((err) => {
        console.error('[MQTT] Sauna light preset command error:', err.message);
      });
      return;
    }

    // Handle Tapo Smart Plugs MQTT messages
    if (topic.includes('tapo') || fullTopic.includes('tapo')) {
      const tapoService = require('./devices/tapo-service');
      tapoService.handleMqttMessage(topic, rawValue);
    }

    // Handle LWT (Last Will and Testament)
    if (topic === 'LWT') {
      const isOnline = rawValue === 'Online';
      updateState(topic, rawValue);
      wsBroadcast({ type: 'lwt', online: isOnline, ts: Date.now() });
      return;
    }

    // Look up topic metadata
    const meta = TOPICS[topic];

    // Persist to DB
    updateState(topic, rawValue);

    // History (numeric topics only, throttled to interval)
    const numVal = parseFloat(rawValue);
    if (!isNaN(numVal)) {
      maybeAppendHistory(topic, numVal, HISTORY_INTERVAL_MS);
    }

    // Build broadcast payload
    const update = {
      type: 'state_update',
      topic,
      value: rawValue,
      label: meta?.label || topic.split('/').pop(),
      unit: meta?.unit || '',
      category: meta?.category || 'misc',
      ts: Date.now(),
    };

    // Resolve enum text label if available
    if (meta?.type === 'enum' && meta.map) {
      update.displayValue = meta.map[parseInt(rawValue)] ?? rawValue;
    } else {
      update.displayValue = rawValue;
    }

    wsBroadcast(update);
  });

  return client;
}

/**
 * Publish a command to Heishamon or Tasmota/Sonoff.
 * setTopic: e.g. 'commands/SetForceDHW' or 'cmnd/lattialampopumppu/POWER'
 */
function publish(setTopic, value, options = {}) {
  if (!client || !connected) {
    console.warn(`[MQTT] Cannot publish to ${setTopic}: not connected`);
    return Promise.resolve(false);
  }

  // If it is a defrost cable command, publish to sulanapito/cmnd/POWER
  if (setTopic.includes('sulanapito')) {
    const pVal = (value === 'ON' || value === 1 || value === '1' || value === true) ? 'ON' : 'OFF';
    return new Promise((resolve) => {
      client.publish('sulanapito/cmnd/POWER', pVal, { qos: 1 }, (err) => {
        if (err) console.error('[MQTT] Error publishing to sulanapito/cmnd/POWER:', err);
        else console.log(`[MQTT] Published sulanapito/cmnd/POWER = ${pVal}`);
      });
      // Also update local state
      updateState('sulanapito/stat/POWER', pVal);
      updateState('stat/sulanapito/POWER', pVal);
      resolve(true);
    });
  }

  // If it is a floor pump command, publish to lattialampopumppu/cmnd/POWER
  if (setTopic.includes('lattialampopumppu')) {
    const pVal = (value === 'ON' || value === 1 || value === '1' || value === true) ? 'ON' : 'OFF';
    return new Promise((resolve) => {
      client.publish('lattialampopumppu/cmnd/POWER', pVal, { qos: 1 }, (err) => {
        if (err) console.error('[MQTT] Error publishing to lattialampopumppu/cmnd/POWER:', err);
        else console.log(`[MQTT] Published lattialampopumppu/cmnd/POWER = ${pVal}`);
      });
      // Also update local state
      updateState('lattialampopumppu/stat/POWER', pVal);
      updateState('stat/lattialampopumppu/POWER', pVal);
      resolve(true);
    });
  }

  const qos = options?.qos ?? 1;
  const retain = Boolean(options?.retain);

  // If topic is already root-scoped (tuya/..., nordpool/..., tapo/..., zigbee2mqtt/..., sauna/..., cmnd/..., stat/..., tele/...)
  // Publish ONLY to that specific topic! NEVER nest under panasonic_heat_pump/!
  const isRootScoped =
    setTopic.startsWith('tuya/') ||
    setTopic.startsWith('nordpool/') ||
    setTopic.startsWith('tapo/') ||
    setTopic.startsWith('lattialampopumppu/') ||
    setTopic.startsWith('sulanapito/') ||
    setTopic.startsWith('zigbee2mqtt/') ||
    setTopic.startsWith('sauna/') ||
    setTopic.startsWith('cmnd/') ||
    setTopic.startsWith('stat/') ||
    setTopic.startsWith('tele/');

  if (isRootScoped) {
    return new Promise((resolve) => {
      client.publish(setTopic, String(value), { qos, retain }, (err) => {
        if (err) console.error(`[MQTT] Publish error to ${setTopic}:`, err);
        else console.log(`[MQTT] Published ${setTopic} = ${value}`);
        resolve(!err);
      });
    });
  }

  // Only HeishaMon / Panasonic commands and topics use the BASE_TOPIC prefix
  const fullTopic = setTopic.startsWith(`${BASE_TOPIC}/`) ? setTopic : `${BASE_TOPIC}/${setTopic}`;
  return new Promise((resolve, reject) => {
    client.publish(fullTopic, String(value), { qos, retain }, (err) => {
      if (err) {
        console.error(`[MQTT] Publish error to ${fullTopic}:`, err);
        reject(err);
      } else {
        console.log(`[MQTT] Published ${fullTopic} = ${value}`);
        resolve(true);
      }
    });
  });
}

function isConnected() {
  return connected;
}

function getLastReceivedAt() {
  return lastReceivedAt;
}

module.exports = {
  init,
  publish,
  sendCommand: publish,
  isConnected,
  getLastReceivedAt,
};
