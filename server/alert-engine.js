const db = require('./db');
const notificationService = require('./notification-service');
const { getPrices } = require('./nordpool-client');

class AlertEngine {
  constructor() {
    this.cooldowns = new Map(); // key -> lastSentTimestamp
    this.dhwHeaterStartTime = null;
    this.lowCopStartTime = null;
    this.highCellDeltaCount = 0;
    this.startedAt = Date.now();
    this.lastDailyReportDate = null;
    this.lastWeeklyReportDate = null;
    this.doorStates = new Map(); // topic -> boolean
    this.doorOpenTimes = new Map(); // topic -> timestamp
    this.applianceStates = new Map(); // deviceId -> { status, startedAt, lastActiveAt, lowPowerStartedAt, peakPowerW, startEnergyKwh }
    this.checkInterval = null;
  }

  start() {
    console.log('[AlertEngine] Starting background monitoring & alert engine...');
    // Run evaluation every 30 seconds
    this.checkInterval = setInterval(() => this.evaluate(), 30_000);
    // Initial evaluation after 5 seconds
    setTimeout(() => this.evaluate(), 5_000);
  }

  stop() {
    if (this.checkInterval) clearInterval(this.checkInterval);
  }

  isCooldown(key, cooldownMs) {
    const last = this.cooldowns.get(key) || 0;
    const now = Date.now();
    if (now - last < cooldownMs) {
      return true;
    }
    return false;
  }

  setCooldown(key) {
    this.cooldowns.set(key, Date.now());
  }

  /**
   * Main evaluation loop
   */
  async evaluate() {
    try {
      const state = db.getFullState();
      const settings = db.getNotificationSettings();

      if (settings.notifications_enabled === 'false') {
        return;
      }

      await this.checkWaterLeaks(state, settings);
      await this.checkSmokeAlerts(state, settings);
      await this.checkHeatpumpErrors(state, settings);
      await this.checkDhwHeaterAnomaly(state, settings);
      await this.checkSaunaReady(state, settings);
      await this.checkApplianceFinished(state, settings);
      await this.checkDoorAlerts(state, settings);
      await this.checkFreezeAlerts(state, settings);
      await this.checkWatchdog(state, settings);
      await this.checkStormWatch(settings);
      await this.checkDailyMorningReport(settings);
      await this.checkWeeklyReport(settings);
    } catch (err) {
      console.error('[AlertEngine] Evaluation error:', err.message);
    }
  }

  /**
   * 1. Water Leak Sensors (Tuya)
   */
  async checkWaterLeaks(state, settings) {
    if (settings.leak_alerts_enabled === 'false') return;

    for (const [topic, item] of Object.entries(state)) {
      const isLeak = (topic.includes('leak_detected') || topic.includes('water_leak')) &&
        (item.value === 'true' || item.value === '1' || item.value === true);
      if (isLeak) {
        const parts = topic.split('/');
        const roomName = parts[1] || 'Tuntematon tila';
        const formattedRoom = roomName.replace(/_/g, ' ').replace(/\b\w/g, l => l.toUpperCase());
        const key = `leak_${topic}`;

        // Alert every 5 minutes if still leaking
        if (!this.isCooldown(key, 5 * 60 * 1000)) {
          this.setCooldown(key);
          await notificationService.sendNotification({
            title: `🚨 VESIVUOTO HAVAITTU!`,
            body: `Vuotovahti laukesi kohteessa: ${formattedRoom}. Tarkista tila välittömästi!`,
            severity: 'critical',
            type: 'leak',
            url: '/',
          });
        }
      }
    }
  }

  /**
   * 2. Panasonic Heat Pump Error Codes
   */
  async checkHeatpumpErrors(state, settings) {
    if (settings.heatpump_alerts_enabled === 'false') return;

    const errorType = state['main/Error_Type']?.value;
    if (errorType && errorType !== '0' && errorType !== 'None' && errorType !== '') {
      const key = `hp_error_${errorType}`;
      if (!this.isCooldown(key, 60 * 60 * 1000)) {
        this.setCooldown(key);
        await notificationService.sendNotification({
          title: `⚠️ Lämpöpumpun vikailmoitus`,
          body: `Panasonic VILP ilmoittaa virhekoodin: ${errorType}. Tarkista pumpun tila.`,
          severity: 'warning',
          type: 'heatpump',
          url: '/',
        });
      }
    }
  }

  /**
   * 3. DHW Heater Anomaly (COP 1.00 when on electrical heater > 45min on mild weather)
   */
  async checkDhwHeaterAnomaly(state, settings) {
    if (settings.dhw_heater_alerts_enabled === 'false') return;

    // Check if sterilization is running
    const sterilizationService = require('./services/sterilization-service');
    if (sterilizationService.getStatus()?.isActive) {
      this.dhwHeaterStartTime = null;
      return;
    }

    // Check if internal/external heater is actually drawing power (not just DHW_Heater_State config flag)
    const isHeaterActuallyActive = state['main/Internal_Heater_State']?.value === '1' || state['main/External_Heater_State']?.value === '1';
    const outdoorTemp = parseFloat(state['main/Outside_Temp']?.value || state['tuya/ulko/temperature']?.value || '10');

    if (isHeaterActuallyActive) {
      if (!this.dhwHeaterStartTime) {
        this.dhwHeaterStartTime = Date.now();
      } else {
        const durationMin = (Date.now() - this.dhwHeaterStartTime) / (60 * 1000);
        // If heater is running for > 45 min and outdoor temp > 2°C
        if (durationMin >= 45 && outdoorTemp > 2) {
          const key = 'dhw_heater_anomaly';
          if (!this.isCooldown(key, 4 * 60 * 60 * 1000)) {
            this.setCooldown(key);
            await notificationService.sendNotification({
              title: `⚡ Käyttövesivastus ollut päällä ${Math.round(durationMin)} min`,
              body: `VILP tekee käyttövettä suoralla sähkövastuksella leudolla kelillä (${outdoorTemp.toFixed(1)}°C). Tarkista asetukset.`,
              severity: 'warning',
              type: 'dhw',
              url: '/',
            });
          }
        }
      }
    } else {
      this.dhwHeaterStartTime = null;
    }
  }

  /**
   * 4. Sauna Ready Notification
   * Triggers ONLY when there is an active heating session, temperature reaches target for the first time,
   * and the heater has not been switched off.
   */
  async checkSaunaReady(state, settings) {
    if (settings.sauna_alerts_enabled === 'false') return;

    // 1. Verify active heating session from DB
    const activeSession = db.getActiveSaunaSession ? db.getActiveSaunaSession() : null;
    const isSaunaSwitchOn = state['tuya/sauna/switch']?.value === '1' || state['tuya/sauna/switch_1']?.value === 'true';

    // If there is NO active heating session or switch is explicitly OFF, do not alert
    if (!activeSession || activeSession.status !== 'heating' || !isSaunaSwitchOn) {
      return;
    }

    // 2. Prevent duplicate notifications for the same session across restarts
    if (activeSession.notified_ready === 1) {
      return;
    }

    const targetTemp = parseFloat(settings.sauna_target_temp || '40') || 40;
    const saunaTemp = parseFloat(state['zigbee/Sauna/temperature']?.value || state['tuya/sauna/temperature']?.value || '0');

    if (saunaTemp <= 0) return;

    // 3. Ensure sauna is actively at or above target temperature
    if (saunaTemp >= targetTemp) {
      // If temperature has noticeably dropped from session peak (>2°C), kiuas is cooling down, don't alert
      const peakTemp = activeSession.peak_temp || saunaTemp;
      if (peakTemp - saunaTemp > 2.0) {
        return;
      }

      const key = `sauna_ready_${activeSession.id}`;
      if (!this.isCooldown(key, 2 * 60 * 60 * 1000)) {
        this.setCooldown(key);

        // Mark session persistently as notified in DB
        try {
          db.updateSaunaSession(activeSession.id, { notified_ready: 1 });
        } catch (err) {
          console.warn('[AlertEngine] Failed to mark sauna session notified:', err.message);
        }

        await notificationService.sendNotification({
          title: `🧖 Sauna on valmis! (${saunaTemp.toFixed(0)} °C)`,
          body: `Sauna on saavuttanut tavoitelämmön (${targetTemp.toFixed(0)} °C). Löylyt ovat valmiina!`,
          severity: 'info',
          type: 'sauna',
          url: '/',
        });
      }
    }
  }

  /**
   * 5. Washing Machine & Dryer Finished Notifications (Tapo Smart Plugs)
   */
  async checkApplianceFinished(state, settings) {
    if (settings.appliance_alerts_enabled === 'false') return;

    try {
      const devices = db.getTapoDevices();
      const applianceDevices = devices.filter(
        d => d.id === 'pesukone' || d.id === 'kuivausrumpu' ||
             d.type === 'appliance_washing_machine' || d.type === 'appliance_dryer'
      );

      const ACTIVE_POWER_THRESHOLD = 6.0; // W (active wash/tumble)
      const FINISHED_POWER_THRESHOLD = 3.5; // W (standby / idle)
      const FINISHED_STABLE_DURATION_MS = 150 * 1000; // 2.5 min stable idle to confirm finish (filters soak/drum pause cycles)
      const MIN_CYCLE_DURATION_MS = 3 * 60 * 1000; // Minimum 3 min running or peak power > 30W to qualify as real program cycle

      const now = Date.now();

      for (const dev of applianceDevices) {
        const isWashingMachine = dev.id === 'pesukone' || dev.type === 'appliance_washing_machine';
        const label = isWashingMachine ? 'Pyykinpesukone' : 'Kuivausrumpu';
        const icon = isWashingMachine ? '🧺' : '💨';
        const type = isWashingMachine ? 'appliance_washing_machine' : 'appliance_dryer';

        // Power & energy telemetry
        const powerW = dev.power_w != null ? Number(dev.power_w) : parseFloat(state[`tapo/${dev.id}/power`]?.value || '0');
        const energyToday = dev.today_energy_kwh != null ? Number(dev.today_energy_kwh) : parseFloat(state[`tapo/${dev.id}/energy`]?.value || '0');

        let session = this.applianceStates.get(dev.id);
        if (!session) {
          // If device is already running active power at startup/first check, initialize as running
          if (powerW >= ACTIVE_POWER_THRESHOLD) {
            let estimatedStart = now;
            try {
              const history = db.getTopicHistory(`tapo/${dev.id}/power`, now - 4 * 3600 * 1000, now);
              if (history && history.length > 0) {
                const firstActive = history.find(h => h.value >= ACTIVE_POWER_THRESHOLD);
                if (firstActive) estimatedStart = firstActive.recorded_at;
              }
            } catch {
              // ignore
            }
            session = {
              status: 'running',
              startedAt: estimatedStart,
              lastActiveAt: now,
              lowPowerStartedAt: null,
              peakPowerW: powerW,
              startEnergyKwh: energyToday,
            };
            this.applianceStates.set(dev.id, session);
            console.log(`[AlertEngine] Initialized running session for ${label} (${dev.id}) at ${powerW.toFixed(1)} W`);
          } else {
            session = {
              status: 'idle',
              startedAt: 0,
              lastActiveAt: 0,
              lowPowerStartedAt: null,
              peakPowerW: 0,
              startEnergyKwh: energyToday,
            };
            this.applianceStates.set(dev.id, session);
          }
        }

        // State Machine
        if (powerW >= ACTIVE_POWER_THRESHOLD) {
          if (session.status === 'idle') {
            session.status = 'running';
            session.startedAt = now;
            session.lastActiveAt = now;
            session.lowPowerStartedAt = null;
            session.peakPowerW = powerW;
            session.startEnergyKwh = energyToday;
            console.log(`[AlertEngine] 🧺 ${label} (${dev.id}) käynnistyi (${powerW.toFixed(1)} W)`);
          } else if (session.status === 'finishing' || session.status === 'running') {
            // Power resumed during finish waiting (e.g. soak pause ended, spin cycle started)
            if (session.status === 'finishing') {
              console.log(`[AlertEngine] ${label} (${dev.id}) jatkoi ohjelmaa tauon jälkeen (${powerW.toFixed(1)} W)`);
            }
            session.status = 'running';
            session.lastActiveAt = now;
            session.lowPowerStartedAt = null;
            session.peakPowerW = Math.max(session.peakPowerW, powerW);
          }
        } else if (powerW <= FINISHED_POWER_THRESHOLD) {
          if (session.status === 'running') {
            const runDuration = now - session.startedAt;
            const hadMeaningfulWork = runDuration >= MIN_CYCLE_DURATION_MS || session.peakPowerW >= 30;
            if (hadMeaningfulWork) {
              session.status = 'finishing';
              session.lowPowerStartedAt = now;
              console.log(`[AlertEngine] ${label} (${dev.id}) teho laski lepotilaan (${powerW.toFixed(1)} W). Odotetaan 2.5 min valmistumisen vahvistusta...`);
            } else {
              // Was only briefly switched on/off (< 3 min and < 30W)
              session.status = 'idle';
              session.startedAt = 0;
              session.lowPowerStartedAt = null;
              session.peakPowerW = 0;
            }
          } else if (session.status === 'finishing') {
            const lowPowerDuration = now - session.lowPowerStartedAt;
            if (lowPowerDuration >= FINISHED_STABLE_DURATION_MS) {
              // Cycle finished!
              const totalDurationMin = Math.max(1, Math.round((now - session.startedAt) / 60000));
              const energyUsed = Math.max(0, energyToday - (session.startEnergyKwh || 0)).toFixed(2);
              const energyText = Number(energyUsed) > 0.05 ? `, sähkönkulutus ${energyUsed} kWh` : '';

              const key = `appliance_done_${dev.id}`;
              if (!this.isCooldown(key, 15 * 60 * 1000)) {
                this.setCooldown(key);
                console.log(`[AlertEngine] ✅ ${label} (${dev.id}) on VALMIS! Lähetetään ilmoitus. Kesto ~${totalDurationMin} min.`);

                await notificationService.sendNotification({
                  title: `${icon} ${label} on valmis!`,
                  body: isWashingMachine
                    ? `Pesuohjelma on päättynyt (kesto n. ${totalDurationMin} min${energyText}). Muista tyhjentää kone!`
                    : `Kuivausohjelma on päättynyt (kesto n. ${totalDurationMin} min${energyText}). Pyykit ovat kuivia!`,
                  severity: 'info',
                  type: type,
                  url: '/',
                });
              }

              // Reset to idle
              session.status = 'idle';
              session.startedAt = 0;
              session.lowPowerStartedAt = null;
              session.peakPowerW = 0;
            }
          }
        }
      }
    } catch (err) {
      console.error('[AlertEngine] checkApplianceFinished error:', err.message);
    }
  }

  /**
   * Smoke / Fire Detection (Zigbee / Tuya)
   */
  async checkSmokeAlerts(state, settings) {
    for (const [topic, item] of Object.entries(state)) {
      const isSmokeOrCoTopic =
        topic.endsWith('/smoke') ||
        topic.endsWith('/smoke_detected') ||
        topic.endsWith('/co_detected') ||
        topic.endsWith('/gas_detected');
      if (isSmokeOrCoTopic) {
        if (item.value === 'true' || item.value === '1' || item.value === true) {
          const parts = topic.split('/');
          const roomName = (parts[1] || 'Asunto').replace(/_/g, ' ').replace(/\b\w/g, (l) => l.toUpperCase());
          const isCo = topic.endsWith('/co_detected');
          const key = `smoke_${topic}`;
          if (!this.isCooldown(key, 3 * 60 * 1000)) {
            this.setCooldown(key);
            await notificationService.sendNotification({
              title: isCo ? '☠️ HÄKÄVAROITIN HÄLYTTÄÄ!' : '🔥 PALOVAROITIN HÄLYTTÄÄ!',
              body: `${isCo ? 'Häkää' : 'Savua'} havaittu kohteessa: ${roomName}. Sauna ja akkujärjestelmä sammutetaan!`,
              severity: 'critical',
              type: 'smoke',
              url: '/',
            });
          }
        }
      }
    }
  }

  /**
   * 6. Door / Garage Door Alerts
   */
  async checkDoorAlerts(state, settings) {
    if (settings.door_alerts_enabled === 'false') return;

    for (const [topic, item] of Object.entries(state)) {
      if (topic.includes('door_sensor') || topic.includes('autotalli') || topic.includes('ovi') || topic.includes('door')) {
        if (topic.endsWith('/is_open') || topic.endsWith('/open') || topic.endsWith('/switch') || topic.endsWith('/contact')) {
          const isOpen = topic.endsWith('/contact')
            ? (item.value === 'false' || item.value === '0' || item.value === false)
            : (item.value === 'true' || item.value === '1' || item.value === true);
          const hadState = this.doorStates.has(topic);
          const prevOpen = this.doorStates.get(topic) || false;
          this.doorStates.set(topic, isOpen);

          // 1. Alert on door opening (ignore on first cycle to avoid startup alert)
          if (hadState && isOpen && !prevOpen) {
            this.doorOpenTimes.set(topic, Date.now());
            const key = `door_opened_${topic}`;
            if (!this.isCooldown(key, 2 * 60 * 1000)) {
              this.setCooldown(key);
              await notificationService.sendNotification({
                title: '🚪 Autotallin ovi avattiin',
                body: 'Autotallin ovi on avattu.',
                severity: 'info',
                type: 'door',
                url: '/',
              });
            }
          } else if (!isOpen) {
            this.doorOpenTimes.delete(topic);
          }

          // 2. Alert if door left open
          if (isOpen) {
            if (!this.doorOpenTimes.has(topic)) {
              this.doorOpenTimes.set(topic, Date.now());
            }
            const openedAt = this.doorOpenTimes.get(topic);
            const durationMin = (Date.now() - openedAt) / (60 * 1000);
            const warningLimit = parseInt(settings.door_left_open_minutes || '15', 10);

            if (durationMin >= warningLimit) {
              const key = `door_left_open_${topic}`;
              if (!this.isCooldown(key, 15 * 60 * 1000)) {
                this.setCooldown(key);
                await notificationService.sendNotification({
                  title: '⚠️ Autotallin ovi jäänyt auki!',
                  body: `Autotallin ovi on ollut auki jo ${Math.round(durationMin)} minuuttia. Muista sulkea ovi!`,
                  severity: 'warning',
                  type: 'door',
                  url: '/',
                });
              }
            }
          }
        }
      }
    }
  }

  /**
   * 6. Technical Room, Storage & Garage Freeze Protection
   */
  async checkFreezeAlerts(state, settings) {
    if (settings.freeze_alerts_enabled === 'false') return;

    const tekTilaTemp = parseFloat(state['tuya/tekninen_tila/temperature']?.value || '20');
    if (isFinite(tekTilaTemp) && tekTilaTemp < 10) {
      const key = 'freeze_tekninen_tila';
      if (!this.isCooldown(key, 6 * 60 * 60 * 1000)) {
        this.setCooldown(key);
        await notificationService.sendNotification({
          title: `❄️ Pakkasvaroitus teknisessä tilassa!`,
          body: `Teknisen tilan lämpötila on pudonnut arvoon ${tekTilaTemp.toFixed(1)} °C. Tarkista lämmitys!`,
          severity: 'critical',
          type: 'freeze',
          url: '/',
        });
      }
    }

    // Storage & garage freeze protection (< +2.0 °C)
    const storageSpaces = [
      { id: 'pikkuvarasto', label: 'Pikkuvarasto', topics: ['zigbee/Pikkuvarasto/temperature', 'tuya/pikkuvarasto/temperature'], minC: 2.0 },
      { id: 'isovarasto', label: 'Isovarasto', topics: ['zigbee/Isovarasto/temperature', 'tuya/isovarasto/temperature'], minC: 2.0 },
      { id: 'autotalli', label: 'Autotalli', topics: ['zigbee/Autotalli/temperature', 'tuya/autotalli/temperature'], minC: 2.0 },
    ];
    const now = Date.now();
    for (const sp of storageSpaces) {
      let item = null;
      for (const t of sp.topics) {
        if (state[t] && state[t].value != null && now - (state[t].updated_at || 0) < 3 * 3600 * 1000) {
          item = state[t];
          break;
        }
      }
      if (!item) continue;
      const temp = parseFloat(item.value);
      if (isFinite(temp) && temp < sp.minC) {
        const key = `freeze_${sp.id}`;
        if (!this.isCooldown(key, 6 * 60 * 60 * 1000)) {
          this.setCooldown(key);
          await notificationService.sendNotification({
            title: `❄️ Pakkasvaroitus: ${sp.label} (${temp.toFixed(1)} °C)`,
            body: `${sp.label} on pudonnut alle +${sp.minC.toFixed(0)} °C rajan (${temp.toFixed(1)} °C). Tarkista pakkassuojaus!`,
            severity: temp <= 0 ? 'critical' : 'warning',
            type: 'freeze',
            url: '/#temperatures',
          });
        }
      }
    }
  }

  /**
   * 7. System Watchdog (stale telemetry, LiFePO4 cell balance & temp, VILP low-COP anomaly)
   */
  async checkWatchdog(state, settings) {
    if (settings.watchdog_alerts_enabled === 'false') return;
    const now = Date.now();
    // 10-min grace period after container startup
    if (now - this.startedAt < 10 * 60 * 1000) return;

    // 7a. Stale telemetry watchdog (> 45 min silence)
    const staleChecks = [
      { id: 'heishamon', label: 'Panasonic VILP (HeishaMon)', topic: 'main/Outside_Temp', maxAgeMs: 45 * 60 * 1000 },
      { id: 'victron', label: 'Victron Akusto (Venus OS)', topic: 'victron/battery/soc', maxAgeMs: 45 * 60 * 1000 },
    ];
    for (const chk of staleChecks) {
      const entry = state[chk.topic];
      if (entry && entry.updated_at && now - entry.updated_at > chk.maxAgeMs) {
        const mins = Math.round((now - entry.updated_at) / 60000);
        const key = `watchdog_stale_${chk.id}`;
        if (!this.isCooldown(key, 4 * 60 * 60 * 1000)) {
          this.setCooldown(key);
          await notificationService.sendNotification({
            title: `📡 Yhteysvahti: ${chk.label} hiljentynyt`,
            body: `Ei uutta dataa ${mins} minuuttiin. Tarkista laitteen tai verkon yhteys.`,
            severity: 'warning',
            type: 'watchdog',
            url: '/#technical',
          });
        }
      }
    }

    // 7b. LiFePO4 battery cell balance (> 60 mV) & low temperature (< 5 °C)
    const cellDelta = parseFloat(state['victron/battery/cell_delta_mv']?.value);
    if (isFinite(cellDelta) && cellDelta >= 60) {
      this.highCellDeltaCount++;
      if (this.highCellDeltaCount >= 3) {
        const key = 'watchdog_cell_delta';
        if (!this.isCooldown(key, 12 * 60 * 60 * 1000)) {
          this.setCooldown(key);
          await notificationService.sendNotification({
            title: `🔋 Akun kennoero koholla (${Math.round(cellDelta)} mV)`,
            body: `LiFePO4-kennojen välinen jännite-ero on ${Math.round(cellDelta)} mV (> 60 mV). Suositellaan täyttä 100 % balansointilatausta.`,
            severity: 'warning',
            type: 'watchdog',
            url: '/#victron',
          });
        }
      }
    } else {
      this.highCellDeltaCount = 0;
    }

    const battTemp = parseFloat(state['victron/battery/temperature']?.value);
    if (isFinite(battTemp) && battTemp < 5.0 && now - (state['victron/battery/temperature']?.updated_at || 0) < 30 * 60 * 1000) {
      const key = 'watchdog_batt_temp';
      if (!this.isCooldown(key, 6 * 60 * 60 * 1000)) {
        this.setCooldown(key);
        await notificationService.sendNotification({
          title: `🧊 Akun lämpötila matala (${battTemp.toFixed(1)} °C)`,
          body: `LiFePO4-akun lämpötila lähestyy 2 °C latausestirajaa (${battTemp.toFixed(1)} °C).`,
          severity: battTemp < 2.5 ? 'critical' : 'warning',
          type: 'watchdog',
          url: '/#victron',
        });
      }
    }

    // 7c. VILP sustained low-COP / defrost-stuck watchdog
    const freq = parseFloat(state['main/Compressor_Freq']?.value || '0');
    const heatConsW = parseFloat(state['main/Heat_Power_Consumption']?.value || '0');
    const heatProdW = parseFloat(state['main/Heat_Power_Production']?.value || '0');
    const outTemp = parseFloat(state['main/Outside_Temp']?.value || '0');
    const isDefrost = state['main/Defrosting_State']?.value === '1';
    const cop = heatConsW > 500 ? heatProdW / heatConsW : null;

    if (freq >= 25 && heatConsW >= 1000 && cop !== null && cop < 1.2 && outTemp > -10 && !isDefrost) {
      if (!this.lowCopStartTime) {
        this.lowCopStartTime = now;
      } else if (now - this.lowCopStartTime >= 30 * 60 * 1000) {
        const key = 'watchdog_vilp_low_cop';
        if (!this.isCooldown(key, 6 * 60 * 60 * 1000)) {
          this.setCooldown(key);
          await notificationService.sendNotification({
            title: `⚠️ VILP hyötysuhde matala (COP ${cop.toFixed(2)})`,
            body: `Kompressori (${freq} Hz) on käynyt yli 30 min COP:lla ${cop.toFixed(2)} ulkolämpötilassa ${outTemp.toFixed(1)} °C. Tarkista ulkoyksikkö / sulatus.`,
            severity: 'warning',
            type: 'watchdog',
            url: '/#heating',
          });
        }
      }
    } else {
      this.lowCopStartTime = null;
    }
  }

  /**
   * 7d. Storm Watch Push Notification (sustained 10m wind >= 13.0 m/s in next 24h)
   */
  async checkStormWatch(settings) {
    if (settings.watchdog_alerts_enabled === 'false') return;
    try {
      const weatherClient = require('./weather-client');
      const now = Date.now();
      const rows = weatherClient.getForecast(now, now + 24 * 3600000) || [];
      let peak = 0;
      let peakTime = null;
      for (const w of rows) {
        if (w.wind_speed != null && w.wind_speed > peak) {
          peak = w.wind_speed;
          peakTime = w.time;
        }
      }
      if (peak >= 13.0 && peakTime) {
        const key = 'storm_watch_alert';
        if (!this.isCooldown(key, 12 * 60 * 60 * 1000)) {
          this.setCooldown(key);
          const peakStr = new Date(peakTime).toLocaleString('fi-FI', {
            weekday: 'short',
            hour: '2-digit',
            minute: '2-digit',
          });
          await notificationService.sendNotification({
            title: `⛈️ Storm Watch: kova tuuli ennustettu (${peak.toFixed(1)} m/s)`,
            body: `Huipputuuli ${peakStr}. Akuston turvavaraus nostettu ≥ 75 % tasolle sähkökatkojen varalta.`,
            severity: 'warning',
            type: 'storm_watch',
            url: '/#victron',
          });
        }
      }
    } catch { /* ignore */ }
  }

  /**
   * 8. Weekly Sunday Evening Summary Report (Sunday 20:00)
   */
  async checkWeeklyReport(settings) {
    if (settings.weekly_report_enabled === 'false') return;
    const now = new Date();
    // Sunday === 0, 20:00..20:15
    if (now.getDay() !== 0 || now.getHours() !== 20 || now.getMinutes() > 15) return;

    const dateStr = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
    if (this.lastWeeklyReportDate === dateStr) return;
    this.lastWeeklyReportDate = dateStr;

    try {
      const dailyCosts = db.getDailyCosts ? db.getDailyCosts(7) : [];
      const vilpCons = dailyCosts.reduce((a, r) => a + (Number(r.total_consumption_kwh) || 0), 0);
      const vilpProd = dailyCosts.reduce((a, r) => a + (Number(r.total_production_kwh) || 0), 0);
      const weekCop = vilpCons > 1 ? (vilpProd / vilpCons).toFixed(2) : '—';
      const vilpSavings = dailyCosts.reduce((a, r) => a + (Number(r.savings_eur) || 0), 0);

      const victronRows = db.getVictronDailyProfits ? db.getVictronDailyProfits(7) : [];
      const battProfit = victronRows.reduce((a, r) => a + (Number(r.net_profit_eur) || 0), 0);
      const battCycles = victronRows.reduce((a, r) => a + (Number(r.cycles) || 0), 0);
      const chAc = victronRows.reduce((a, r) => a + (Number(r.charge_ac_kwh) || 0), 0);
      const chDc = victronRows.reduce((a, r) => a + (Number(r.charge_dc_kwh) || 0), 0);
      const disDc = victronRows.reduce((a, r) => a + (Number(r.discharge_dc_kwh) || 0), 0);
      const disAc = victronRows.reduce((a, r) => a + (Number(r.self_consume_kwh) || 0) + (Number(r.feed_in_kwh) || 0), 0);
      const rtePct = chAc > 1 && disDc > 1 ? (((chDc / chAc) * (disAc / disDc)) * 100).toFixed(0) : null;

      const battPart = `Akku: ${battProfit >= 0 ? '+' : ''}${battProfit.toFixed(2)} € (${battCycles.toFixed(1)} sykliä${rtePct ? `, hyötys. ${rtePct}%` : ''})`;
      const vilpPart = `VILP: ${vilpCons.toFixed(0)} kWh (COP ${weekCop}, säästö ${vilpSavings.toFixed(1)} €)`;

      await notificationService.sendNotification({
        title: '📊 Kotiäly Viikkoraportti (7 pv)',
        body: `${battPart} · ${vilpPart}.`,
        severity: 'info',
        type: 'weekly_report',
        url: '/#trends',
      });
    } catch (err) {
      console.error('[AlertEngine] Weekly report generation failed:', err.message);
    }
  }

  /**
   * 6. Daily Morning Brief (07:30)
   */
  async checkDailyMorningReport(settings) {
    if (settings.daily_report_enabled === 'false') return;

    const now = new Date();
    const todayStr = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
    
    // Check if report target time matches (e.g. 07:30)
    const reportTime = settings.daily_report_time || '07:30';
    const [targetH, targetM] = reportTime.split(':').map(Number);

    if (now.getHours() === targetH && now.getMinutes() >= targetM && now.getMinutes() <= targetM + 15) {
      if (this.lastDailyReportDate !== todayStr) {
        this.lastDailyReportDate = todayStr;

        try {
          // Get yesterday's date
          const yesterday = new Date(now);
          yesterday.setDate(yesterday.getDate() - 1);
          const yDateStr = `${yesterday.getFullYear()}-${String(yesterday.getMonth() + 1).padStart(2, '0')}-${String(yesterday.getDate()).padStart(2, '0')}`;
          
          const yCost = db.getDailyCost(yDateStr);
          const cons = yCost ? yCost.total_consumption_kwh.toFixed(1) : '?';
          const cop = yCost && yCost.cop ? yCost.cop.toFixed(2) : '?';
          const savings = yCost && yCost.savings_eur ? `${yCost.savings_eur.toFixed(2)} €` : '0.00 €';

          // Get today's electricity prices
          const dayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0).getTime();
          const dayEnd = dayStart + 24 * 60 * 60 * 1000;
          const prices = getPrices(dayStart, dayEnd);

          let priceText = '';
          if (prices && prices.length > 0) {
            // Find minimum price slot
            const minPrice = Math.min(...prices.map(p => p.price));
            const minSlot = prices.find(p => p.price === minPrice);
            const minHour = minSlot ? new Date(minSlot.start_time).getHours() : 0;
            priceText = ` Tänään halvin sähkö klo ${String(minHour).padStart(2, '0')}:00 (${(minPrice / 10).toFixed(2)} snt/kWh).`;
          }

          await notificationService.sendNotification({
            title: `☀️ Kotiäly Aamukatsaus`,
            body: `Eilisen kulutus: ${cons} kWh (COP ${cop}, säästö ${savings}).${priceText}`,
            severity: 'info',
            type: 'daily_report',
            url: '/',
          });
        } catch (err) {
          console.error('[AlertEngine] Daily report generation failed:', err.message);
        }
      }
    }
  }
}

module.exports = new AlertEngine();
