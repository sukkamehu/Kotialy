const db = require('./db');
const nordpoolClient = require('./nordpool-client');
const tuyaService = require('./devices/tuya-service');
const notificationService = require('./notification-service');

const BRIDGE_URL = (process.env.ROBOROCK_BRIDGE_URL || 'http://roborock:3002').replace(/\/+$/, '');
const DEFAULT_LOCAL_IP = process.env.ROBOROCK_LOCAL_IP || '192.168.68.81';

const DEFAULT_AUTOMATION = {
  enabled: false,
  days: [1, 3, 5], // Ma, Ke, Pe (0=Su, 1=Ma ... 6=La)
  time: '10:00',
  roomIds: [], // [] = koko koti
  repeat: 1,
  skipWhenSaunaOn: true,
  quietHoursEnabled: true,
  quietStart: '22:00',
  quietEnd: '08:00',
  preferCheapSpot: false,
  maxSpotCents: 12,
  alertOnError: true,
  lastRunDate: null,
  lastStatusText: 'Automaatio ei ole vielä käytössä',
};

const DAY_LABELS_FI = ['Su', 'Ma', 'Ti', 'Ke', 'To', 'Pe', 'La'];

function getHelsinkiNow() {
  const now = new Date();
  const fmt = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Europe/Helsinki',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
  const parts = {};
  for (const p of fmt.formatToParts(now)) {
    parts[p.type] = p.value;
  }
  const wdMap = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
  const hour = parseInt(parts.hour, 10) || 0;
  const minute = parseInt(parts.minute, 10) || 0;
  return {
    dateStr: `${parts.year}-${parts.month}-${parts.day}`,
    weekday: wdMap[parts.weekday] ?? now.getDay(),
    hour,
    minute,
    minutesOfDay: hour * 60 + minute,
  };
}

function parseHHMM(str, fallbackMin) {
  if (!str || typeof str !== 'string') return fallbackMin;
  const m = str.trim().match(/^(\d{1,2}):(\d{2})$/);
  if (!m) return fallbackMin;
  return Math.max(0, Math.min(23, parseInt(m[1], 10))) * 60 + Math.max(0, Math.min(59, parseInt(m[2], 10)));
}

function isInQuietHours(nowMin, startStr, endStr) {
  const start = parseHHMM(startStr, 22 * 60);
  const end = parseHHMM(endStr, 8 * 60);
  if (start === end) return false;
  if (start > end) {
    return nowMin >= start || nowMin < end;
  }
  return nowMin >= start && nowMin < end;
}

class RoborockService {
  constructor() {
    this.wsBroadcast = null;
    this.pollTimer = null;
    this.autoTimer = null;
    this.bridgeOnline = false;
    this.bridgeState = {
      authenticated: false,
      email: null,
      connected: false,
      device: null,
      status: null,
      consumables: null,
      rooms: [],
      lastUpdated: null,
      error: null,
    };
    this.lastAlertKeys = new Map();
    this.lastSignature = '';
  }

  init(wsBroadcast) {
    this.wsBroadcast = wsBroadcast;
    console.log(`[ROBOROCK] Initializing Roborock service (bridge: ${BRIDGE_URL}, localIp: ${DEFAULT_LOCAL_IP})`);
    this.pollBridge().catch(() => {});
    this.pollTimer = setInterval(() => this.pollBridge().catch(() => {}), 15_000);
    this.autoTimer = setInterval(() => this.evaluateAutomation().catch(() => {}), 60_000);
  }

  getAutomationSettings() {
    const raw = db.getRoborockSettings ? db.getRoborockSettings() : {};
    let days = DEFAULT_AUTOMATION.days;
    let roomIds = DEFAULT_AUTOMATION.roomIds;
    try {
      if (raw.days) days = JSON.parse(raw.days);
    } catch {}
    try {
      if (raw.roomIds) roomIds = JSON.parse(raw.roomIds);
    } catch {}

    return {
      enabled: raw.enabled === 'true',
      days: Array.isArray(days) ? days.map(Number).filter((n) => n >= 0 && n <= 6) : DEFAULT_AUTOMATION.days,
      time: raw.time || DEFAULT_AUTOMATION.time,
      roomIds: Array.isArray(roomIds) ? roomIds.map(Number).filter((n) => !isNaN(n)) : [],
      repeat: Math.max(1, Math.min(3, parseInt(raw.repeat || '1', 10) || 1)),
      skipWhenSaunaOn: raw.skipWhenSaunaOn !== 'false',
      quietHoursEnabled: raw.quietHoursEnabled !== 'false',
      quietStart: raw.quietStart || DEFAULT_AUTOMATION.quietStart,
      quietEnd: raw.quietEnd || DEFAULT_AUTOMATION.quietEnd,
      preferCheapSpot: raw.preferCheapSpot === 'true',
      maxSpotCents: parseFloat(raw.maxSpotCents || String(DEFAULT_AUTOMATION.maxSpotCents)) || 12,
      alertOnError: raw.alertOnError !== 'false',
      lastRunDate: raw.lastRunDate || null,
      lastStatusText: raw.lastStatusText || DEFAULT_AUTOMATION.lastStatusText,
    };
  }

  updateAutomationSettings(patch = {}) {
    const current = this.getAutomationSettings();
    const next = {
      ...current,
      ...(patch.enabled !== undefined ? { enabled: Boolean(patch.enabled) } : {}),
      ...(Array.isArray(patch.days) ? { days: patch.days.map(Number).filter((n) => n >= 0 && n <= 6) } : {}),
      ...(typeof patch.time === 'string' && /^\d{1,2}:\d{2}$/.test(patch.time) ? { time: patch.time } : {}),
      ...(Array.isArray(patch.roomIds) ? { roomIds: patch.roomIds.map(Number).filter((n) => !isNaN(n)) } : {}),
      ...(patch.repeat !== undefined ? { repeat: Math.max(1, Math.min(3, parseInt(patch.repeat, 10) || 1)) } : {}),
      ...(patch.skipWhenSaunaOn !== undefined ? { skipWhenSaunaOn: Boolean(patch.skipWhenSaunaOn) } : {}),
      ...(patch.quietHoursEnabled !== undefined ? { quietHoursEnabled: Boolean(patch.quietHoursEnabled) } : {}),
      ...(typeof patch.quietStart === 'string' && /^\d{1,2}:\d{2}$/.test(patch.quietStart) ? { quietStart: patch.quietStart } : {}),
      ...(typeof patch.quietEnd === 'string' && /^\d{1,2}:\d{2}$/.test(patch.quietEnd) ? { quietEnd: patch.quietEnd } : {}),
      ...(patch.preferCheapSpot !== undefined ? { preferCheapSpot: Boolean(patch.preferCheapSpot) } : {}),
      ...(patch.maxSpotCents !== undefined ? { maxSpotCents: Math.max(0, Math.min(200, Number(patch.maxSpotCents) || 12)) } : {}),
      ...(patch.alertOnError !== undefined ? { alertOnError: Boolean(patch.alertOnError) } : {}),
    };

    if (!next.enabled) {
      next.lastStatusText = 'Automaatio pois päältä';
    } else {
      const dayText = next.days.map((d) => DAY_LABELS_FI[d]).join(', ') || 'Ei päiviä';
      next.lastStatusText = `Ajastettu: ${dayText} klo ${next.time}`;
    }

    const toSave = {
      enabled: String(next.enabled),
      days: JSON.stringify(next.days),
      time: next.time,
      roomIds: JSON.stringify(next.roomIds),
      repeat: String(next.repeat),
      skipWhenSaunaOn: String(next.skipWhenSaunaOn),
      quietHoursEnabled: String(next.quietHoursEnabled),
      quietStart: next.quietStart,
      quietEnd: next.quietEnd,
      preferCheapSpot: String(next.preferCheapSpot),
      maxSpotCents: String(next.maxSpotCents),
      alertOnError: String(next.alertOnError),
      lastStatusText: next.lastStatusText,
    };
    for (const [k, v] of Object.entries(toSave)) {
      db.updateRoborockSetting(k, v);
    }

    this.broadcastStatus();
    return this.getStatus();
  }

  async bridgeFetch(path, options = {}) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), options.timeoutMs || 25_000);
    try {
      const res = await fetch(`${BRIDGE_URL}${path}`, {
        method: options.method || 'GET',
        headers: options.body ? { 'Content-Type': 'application/json' } : undefined,
        body: options.body ? JSON.stringify(options.body) : undefined,
        signal: controller.signal,
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(json.error || `Roborock-silta vastasi HTTP ${res.status}`);
      }
      this.bridgeOnline = true;
      return json;
    } catch (err) {
      if (err.name === 'AbortError') {
        throw new Error('Roborock-sillan vastaus aikakatkaistiin');
      }
      if (err.cause?.code === 'ECONNREFUSED' || err.cause?.code === 'ENOTFOUND') {
        this.bridgeOnline = false;
      }
      throw err;
    } finally {
      clearTimeout(timer);
    }
  }

  async pollBridge() {
    try {
      const data = await this.bridgeFetch('/status', { timeoutMs: 8000 });
      this.bridgeOnline = true;
      this.bridgeState = data;

      if (data?.status) {
        if (data.status.battery != null) {
          db.updateState('roborock/battery', String(data.status.battery));
        }
        if (data.status.stateFi) {
          db.updateState('roborock/state', String(data.status.stateFi));
        }
        db.updateState('roborock/error', String(data.status.errorCode || 0));
        await this.checkAlerts(data.status);
      }

      const sig = JSON.stringify({
        a: data.authenticated,
        c: data.connected,
        s: data.status,
        r: (data.rooms || []).length,
        e: data.error,
      });
      if (sig !== this.lastSignature) {
        this.lastSignature = sig;
        this.broadcastStatus();
      }
    } catch (err) {
      this.bridgeOnline = false;
    }
  }

  async checkAlerts(status) {
    const auto = this.getAutomationSettings();
    if (!auto.alertOnError) return;

    const now = Date.now();
    const raw = db.getRoborockSettings ? db.getRoborockSettings() : {};
    const helNow = getHelsinkiNow();
    const quiet = isInQuietHours(helNow.minutesOfDay, auto.quietStart || '22:00', auto.quietEnd || '08:00');

    // 1. Vacuum runtime error (e.g. stuck, brush jammed): immediate on new error, then max once per 6h (outside quiet hours)
    const errCode = Number(status.errorCode) || 0;
    const prevErrCode = Number(raw.alert_err_code) || 0;
    const lastErrTs = Number(raw.alert_err_last_ts) || 0;
    const ERR_REMINDER_MS = 6 * 60 * 60 * 1000;

    if (errCode <= 0) {
      if (prevErrCode > 0 && db.updateRoborockSetting) {
        db.updateRoborockSetting('alert_err_code', '0');
      }
    } else {
      const isNew = errCode !== prevErrCode;
      const shouldSend = isNew || (!quiet && (now - lastErrTs) >= ERR_REMINDER_MS);
      if (shouldSend) {
        if (db.updateRoborockSetting) {
          db.updateRoborockSetting('alert_err_code', String(errCode));
          db.updateRoborockSetting('alert_err_last_ts', String(now));
        }
        await notificationService.sendNotification({
          title: '🤖 Roborock-imuri tarvitsee apua',
          body: status.errorFi || `Virhekoodi ${errCode}`,
          severity: 'warning',
          type: 'roborock',
          url: '/#roborock',
        });
      }
    }

    // 2. Dock / tank maintenance (e.g. clean water empty, dirty water full, dust bag):
    //    Persist state in DB so server restarts never re-spam.
    //    Notify once when it first occurs (outside quiet hours), then at most once every 24h outside quiet hours.
    const dockCode = Number(status.dockErrorCode) || 0;
    const prevDockCode = Number(raw.alert_dock_code) || 0;
    const lastDockTs = Number(raw.alert_dock_last_ts) || 0;
    const DOCK_REMINDER_MS = 24 * 60 * 60 * 1000;

    if (dockCode <= 0) {
      if (prevDockCode > 0 && db.updateRoborockSetting) {
        db.updateRoborockSetting('alert_dock_code', '0');
      }
    } else if (!quiet) {
      const isNew = dockCode !== prevDockCode;
      const shouldSend = isNew || (now - lastDockTs) >= DOCK_REMINDER_MS;
      if (shouldSend) {
        if (db.updateRoborockSetting) {
          db.updateRoborockSetting('alert_dock_code', String(dockCode));
          db.updateRoborockSetting('alert_dock_last_ts', String(now));
        }
        await notificationService.sendNotification({
          title: '🤖 Roborock-telakka vaatii huoltoa',
          body: status.dockErrorFi || `Telakkavirhe ${dockCode}`,
          severity: 'warning',
          type: 'roborock',
          url: '/#roborock',
        });
      }
    }
  }

  async evaluateAutomation() {
    const auto = this.getAutomationSettings();
    if (!auto.enabled) return;
    if (!this.bridgeOnline || !this.bridgeState.authenticated || !this.bridgeState.connected) return;

    const status = this.bridgeState.status;
    if (!status || status.inCleaning || status.inReturning) return;

    const now = getHelsinkiNow();
    if (auto.lastRunDate === now.dateStr) return;
    if (!auto.days.includes(now.weekday)) return;

    const targetMin = parseHHMM(auto.time, 10 * 60);
    // Allow triggering from scheduled time up to +4 hours window (e.g. if waiting for sauna to finish or spot price to drop)
    if (now.minutesOfDay < targetMin || now.minutesOfDay > targetMin + 240) return;

    if (auto.quietHoursEnabled && isInQuietHours(now.minutesOfDay, auto.quietStart, auto.quietEnd)) {
      db.updateRoborockSetting('lastStatusText', `Odottaa: hiljaisuusaika (${auto.quietStart}–${auto.quietEnd})`);
      return;
    }

    if (auto.skipWhenSaunaOn) {
      const sauna = tuyaService.getSaunaStatus ? tuyaService.getSaunaStatus() : null;
      if (sauna?.isOn) {
        db.updateRoborockSetting('lastStatusText', 'Lykkäys: sauna on päällä');
        return;
      }
    }

    let priceNote = '';
    if (auto.preferCheapSpot) {
      const np = nordpoolClient.getCurrentPrice ? nordpoolClient.getCurrentPrice() : null;
      if (np && np.price != null) {
        const spotCents = Number(((np.price / 10) * 1.255).toFixed(2));
        if (spotCents > auto.maxSpotCents && now.minutesOfDay < targetMin + 210) {
          db.updateRoborockSetting(
            'lastStatusText',
            `Odottaa halvempaa sähköä (${spotCents.toFixed(1)} > ${auto.maxSpotCents} snt/kWh)`
          );
          return;
        }
        priceNote = ` · sähkö ${spotCents.toFixed(1)} snt/kWh`;
      }
    }

    try {
      if (auto.roomIds.length > 0) {
        await this.sendCommand('segment_clean', { segments: auto.roomIds, repeat: auto.repeat });
      } else {
        await this.sendCommand('start');
      }
      const msg = `Käynnistetty automaattisesti klo ${String(now.hour).padStart(2, '0')}:${String(now.minute).padStart(2, '0')}${priceNote}`;
      db.updateRoborockSetting('lastRunDate', now.dateStr);
      db.updateRoborockSetting('lastStatusText', msg);
      console.log(`[ROBOROCK:AUTO] ✅ ${msg}`);
      this.broadcastStatus();
    } catch (err) {
      console.error('[ROBOROCK:AUTO] Käynnistys epäonnistui:', err.message);
      db.updateRoborockSetting('lastStatusText', `Automaattikäynnistys epäonnistui: ${err.message}`);
    }
  }

  async requestCode(email) {
    return this.bridgeFetch('/auth/request-code', {
      method: 'POST',
      body: { email },
      timeoutMs: 25_000,
    });
  }

  async verifyCode(email, code) {
    const res = await this.bridgeFetch('/auth/verify-code', {
      method: 'POST',
      body: { email, code },
      timeoutMs: 35_000,
    });
    if (res?.roborock) {
      this.bridgeState = res.roborock;
      this.bridgeOnline = true;
    }
    this.broadcastStatus();
    return this.getStatus();
  }

  async logout() {
    await this.bridgeFetch('/auth/logout', { method: 'POST', timeoutMs: 10_000 });
    this.bridgeState = {
      authenticated: false,
      email: null,
      connected: false,
      device: null,
      status: null,
      consumables: null,
      rooms: [],
      lastUpdated: Date.now(),
      error: null,
    };
    this.broadcastStatus();
    return this.getStatus();
  }

  async sendCommand(command, params = null) {
    const res = await this.bridgeFetch('/command', {
      method: 'POST',
      body: { command, params },
      timeoutMs: 25_000,
    });
    if (res?.state) {
      this.bridgeState = res.state;
      this.bridgeOnline = true;
    }
    this.broadcastStatus();
    return this.getStatus();
  }

  getStatus() {
    return {
      bridgeOnline: this.bridgeOnline,
      localIp: DEFAULT_LOCAL_IP,
      ...this.bridgeState,
      automation: this.getAutomationSettings(),
    };
  }

  broadcastStatus() {
    if (this.wsBroadcast) {
      this.wsBroadcast({
        type: 'roborock_status',
        roborock: this.getStatus(),
        ts: Date.now(),
      });
    }
  }
}

module.exports = new RoborockService();
