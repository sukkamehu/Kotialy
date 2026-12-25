const db = require('../db');
const mqttClient = require('../mqtt-client');
const nordpoolClient = require('../nordpool-client');
const notificationService = require('../notification-service');

class SterilizationService {
  constructor() {
    this.wsBroadcast = null;
    this.phase = 'IDLE'; // 'IDLE' | 'PREHEATING' | 'BOOSTING' | 'HOLDING' | 'COMPLETED' | 'CANCELLED' | 'TIMEOUT'
    this.startedAt = null;
    this.holdStartedAt = null;
    this.phaseStartedAt = null;
    this.reason = 'Ei aktiivista sterilointia';
    this.originalDhwTarget = 55;
    this.checkTimer = null;
    this.isManual = false;
    this.lastNativeSterState = false;
    this.nativeSterStartedAt = null;
  }

  init(wsBroadcast) {
    this.wsBroadcast = wsBroadcast;

    // Check sensor_history to find the true latest completed sterilization run (e.g. Saturday early-morning runs)
    let latestTs = 0;
    try {
      const historyRow = db.db.prepare(
        "SELECT max(recorded_at) as max_ts FROM sensor_history WHERE topic = 'main/Sterilization_State' AND value = 1"
      ).get();
      if (historyRow?.max_ts) {
        latestTs = historyRow.max_ts;
      }
    } catch {
      // ignore
    }

    // Restore last completed run from DB state
    const lastRunRow = db.getState('dhw/sterilization/last_completed_at');
    const storedTs = lastRunRow && parseInt(lastRunRow.value) ? parseInt(lastRunRow.value) : 0;
    if (latestTs > storedTs) {
      db.updateState('dhw/sterilization/last_completed_at', String(latestTs));
    } else if (!storedTs) {
      const initialTs = Date.now() - 7 * 24 * 3600 * 1000;
      db.updateState('dhw/sterilization/last_completed_at', String(initialTs));
    }

    // Clean up stale sterilization state if any
    const curState = db.getState('dhw/sterilization/state');
    if (curState && (curState.value === 'BOOSTING' || curState.value === 'PREHEATING' || curState.value === 'HOLDING')) {
      const nativeActive = db.getState('main/Sterilization_State')?.value === '1';
      if (!nativeActive) {
        db.updateState('dhw/sterilization/state', 'IDLE');
      }
    }

    const currentNativeState = db.getState('main/Sterilization_State')?.value === '1';
    this.lastNativeSterState = currentNativeState;
    if (currentNativeState) {
      this.nativeSterStartedAt = Date.now();
    }

    // Start background watcher (checks every 30 seconds)
    if (this.checkTimer) clearInterval(this.checkTimer);
    this.checkTimer = setInterval(() => this.tick().catch(err => console.error('[STERILIZATION] Tick error:', err.message)), 30_000);
    setTimeout(() => this.tick().catch(() => {}), 5_000);

    console.log('[STERILIZATION] Smart Sterilization Service initialized');
  }

  getSettings() {
    const apc = db.getApcSettings();
    const lastRunRow = db.getState('dhw/sterilization/last_completed_at');
    let lastRun = lastRunRow && parseInt(lastRunRow.value) ? parseInt(lastRunRow.value) : 0;

    // Check sensor_history to ensure latest native sterilization run is respected
    try {
      const historyRow = db.db.prepare(
        "SELECT max(recorded_at) as max_ts FROM sensor_history WHERE topic = 'main/Sterilization_State' AND value = 1"
      ).get();
      if (historyRow?.max_ts && historyRow.max_ts > lastRun) {
        lastRun = historyRow.max_ts;
      }
    } catch {
      // ignore
    }

    if (!lastRun) {
      lastRun = Date.now() - 7 * 24 * 3600 * 1000;
    }

    return {
      enabled: apc.smart_sterilization_enabled !== false,
      min_interval_days: parseFloat(apc.sterilization_min_days || '7'),
      max_interval_days: parseFloat(apc.sterilization_max_days || '14'),
      target_temp_c: parseFloat(apc.sterilization_target_c || '60'),
      hold_duration_minutes: parseInt(apc.sterilization_hold_min || '15'),
      last_completed_at: lastRun,
      days_since_last: parseFloat(((Date.now() - lastRun) / (24 * 3600 * 1000)).toFixed(1)),
    };
  }

  getStatus() {
    const settings = this.getSettings();
    const now = Date.now();
    let holdRemainingSeconds = 0;
    let totalElapsedMinutes = 0;

    const sterStateRow = db.getState('main/Sterilization_State');
    const isNativeSterActive = sterStateRow?.value === '1';

    if (this.startedAt) {
      totalElapsedMinutes = Math.floor((now - this.startedAt) / 60000);
    } else if (isNativeSterActive && this.nativeSterStartedAt) {
      totalElapsedMinutes = Math.floor((now - this.nativeSterStartedAt) / 60000);
    }

    if (this.phase === 'HOLDING' && this.holdStartedAt) {
      const holdTargetMs = (settings.hold_duration_minutes || 15) * 60 * 1000;
      const elapsedHold = now - this.holdStartedAt;
      holdRemainingSeconds = Math.max(0, Math.ceil((holdTargetMs - elapsedHold) / 1000));
    }

    const nextPlannedWindow = this.computeNextPlannedWindow(settings, now);

    const currentDhwTempRow = db.getState('main/DHW_Temp');
    const currentDhwTemp = currentDhwTempRow && !isNaN(parseFloat(currentDhwTempRow.value)) ? parseFloat(currentDhwTempRow.value) : null;

    const isActive = this.phase === 'PREHEATING' || this.phase === 'BOOSTING' || this.phase === 'HOLDING' || isNativeSterActive;
    let phase = this.phase;
    let reason = this.reason;

    if (isNativeSterActive && this.phase === 'IDLE') {
      phase = currentDhwTemp != null && currentDhwTemp >= settings.target_temp_c - 0.5 ? 'HOLDING' : 'BOOSTING';
      reason = `Panasonicin viikkosterilointi käynnissä (tavoite ${settings.target_temp_c} °C · pito ${settings.hold_duration_minutes} min)`;
    }

    return {
      phase,
      isActive,
      reason,
      startedAt: this.startedAt || this.nativeSterStartedAt,
      holdStartedAt: this.holdStartedAt,
      holdRemainingSeconds,
      totalElapsedMinutes,
      currentDhwTemp,
      targetTemp: settings.target_temp_c,
      isManual: this.isManual,
      nextPlannedWindow,
      settings,
    };
  }

  /**
   * Price modifier adding Herrfors night/day transfer tariff (EUR/MWh) so cheapest window
   * prefers real lowest total cost (night transfer 3.12 snt/kWh 22–07 vs day 5.20 snt/kWh).
   */
  getTransferPriceModifier() {
    return (p) => {
      const priceEurMwh = typeof p === 'object' && p !== null ? Number(p.price) : Number(p);
      const ts = typeof p === 'object' && p !== null ? p.start_time : Date.now();
      const hour = new Date(ts).getHours();
      const isNight = hour >= 22 || hour < 7;
      return priceEurMwh + (isNight ? 31.2 : 52.0);
    };
  }

  computeNextPlannedWindow(settings, now = Date.now()) {
    if (!settings.enabled) return null;
    const daysUntilMin = Math.max(0, parseFloat((settings.min_interval_days - settings.days_since_last).toFixed(1)));
    const daysUntilMax = Math.max(0, parseFloat((settings.max_interval_days - settings.days_since_last).toFixed(1)));
    const cheapest = nordpoolClient.findCheapestWindow(2, now, now + 24 * 3600 * 1000, this.getTransferPriceModifier());
    return {
      daysUntilMin,
      daysUntilMax,
      cheapestNext24h: cheapest
        ? {
            start: cheapest.start,
            end: cheapest.end,
            avgTotalCents: parseFloat((cheapest.avgPrice / 10).toFixed(2)),
          }
        : null,
    };
  }

  broadcastStatus() {
    if (this.wsBroadcast) {
      this.wsBroadcast({
        type: 'sterilization_status',
        sterilization: this.getStatus(),
        ts: Date.now(),
      });
    }
  }

  /**
   * Start Sterilization Sequence (manual or automated)
   */
  async startSterilization(reason = 'Käyttäjän manuaalinen käynnistys', isManual = true) {
    if (this.phase === 'PREHEATING' || this.phase === 'BOOSTING' || this.phase === 'HOLDING') {
      return this.getStatus();
    }

    const settings = this.getSettings();
    const now = Date.now();
    this.startedAt = now;
    this.holdStartedAt = null;
    this.phaseStartedAt = now;
    this.isManual = isManual;
    this.reason = reason;

    // Read current DHW target to restore after completion
    const apc = db.getApcSettings();
    this.originalDhwTarget = apc.dhw_target_c || 55;

    const currentDhwRow = db.getState('main/DHW_Temp');
    const currentTemp = currentDhwRow && !isNaN(parseFloat(currentDhwRow.value)) ? parseFloat(currentDhwRow.value) : 45;

    console.log(`[STERILIZATION] 🚀 Käynnistetään sterilointiohjelma: "${reason}" (Vesi: ${currentTemp}°C, Tavoite: ${settings.target_temp_c}°C)`);

    if (currentTemp < 53) {
      // Phase 1: Heat pump compressor pre-heating (COP ~3 up to 53 °C before touching electric heater)
      this.phase = 'PREHEATING';
      this.reason = `Kompressorin esilämmitys (53 °C asti · nykyinen ${currentTemp}°C)`;
      await this.sendHeishaCommands({ forceDhw: 1, dhwTemp: 55 });
    } else {
      // Phase 2: Electric booster final heating to target_temp_c (default 60 °C) via native SetForceSterilization
      this.phase = 'BOOSTING';
      this.reason = `Sähkövastus-loppunousu (${settings.target_temp_c} °C tavoite · nykyinen ${currentTemp}°C)`;
      await this.sendHeishaCommands({ forceSterilization: 1 });
    }

    db.updateState('dhw/sterilization/state', this.phase);
    db.updateState('dhw/sterilization/started_at', String(now));
    this.broadcastStatus();

    notificationService.sendNotification({
      title: 'Legionellasterilointi käynnistetty',
      body: `${reason}. Tavoite ${settings.target_temp_c}°C.`,
      category: 'energy',
      importance: 'low',
    }).catch(() => {});

    return this.getStatus();
  }

  /**
   * Cancel / Abort sterilization
   */
  async cancelSterilization(reason = 'Käyttäjä keskeytti steriloinnin') {
    console.log(`[STERILIZATION] ⏹️ Sterilointi keskeytetty: ${reason}`);
    this.phase = 'CANCELLED';
    this.reason = reason;
    this.holdStartedAt = null;

    // Restore normal DHW operation
    await this.sendHeishaCommands({ forceSterilization: 0, forceDhw: 0, dhwTemp: this.originalDhwTarget || 55 });

    db.updateState('dhw/sterilization/state', 'IDLE');
    this.broadcastStatus();

    setTimeout(() => {
      if (this.phase === 'CANCELLED') {
        this.phase = 'IDLE';
        this.startedAt = null;
        this.reason = 'Ei aktiivista sterilointia';
        this.broadcastStatus();
      }
    }, 5000);

    return this.getStatus();
  }

  async sendHeishaCommands({ forceDhw = null, dhwTemp = null, forceSterilization = null }) {
    try {
      if (forceSterilization !== null) {
        await mqttClient.publish('commands/SetForceSterilization', String(forceSterilization));
      }
      if (forceDhw !== null) {
        await mqttClient.publish('commands/SetForceDHW', String(forceDhw));
      }
      if (dhwTemp !== null) {
        await mqttClient.publish('commands/SetDHWTemp', String(dhwTemp));
      }
    } catch (err) {
      console.error('[STERILIZATION] MQTT command error:', err.message);
    }
  }

  /**
   * Main periodic evaluation loop
   */
  async tick() {
    const settings = this.getSettings();
    const now = Date.now();

    const currentDhwRow = db.getState('main/DHW_Temp');
    const currentTemp = currentDhwRow && !isNaN(parseFloat(currentDhwRow.value)) ? parseFloat(currentDhwRow.value) : null;

    // ─── Native Panasonic Sterilization State Tracking (e.g. Saturday early-morning schedule) ───
    const sterStateRow = db.getState('main/Sterilization_State');
    const isNativeSterActive = sterStateRow?.value === '1';

    if (isNativeSterActive && !this.lastNativeSterState) {
      console.log(`[STERILIZATION] 🧼 Panasonicin sisäinen sterilointiohjelma käynnissä (lauantai-aamuyö / ajastus). Vesi nyt: ${currentTemp}°C`);
      this.nativeSterStartedAt = now;
      this.nativeHoldStartedAt = null;
      this.lastNativeSterState = true;
      this.broadcastStatus();
    } else if (!isNativeSterActive && this.lastNativeSterState) {
      console.log(`[STERILIZATION] ✨ Panasonicin sisäinen sterilointiohjelma päättyi! Päivitetään viimeisimmän steriloinnin aikaleima.`);
      this.lastNativeSterState = false;
      this.nativeSterStartedAt = null;
      this.nativeHoldStartedAt = null;
      db.updateState('dhw/sterilization/last_completed_at', String(now));
      db.updateState('dhw/sterilization/state', 'IDLE');
      this.broadcastStatus();

      notificationService.sendNotification({
        title: '✨ Legionellasterilointi suoritettu',
        body: `Käyttövesi kävi ${currentTemp ? currentTemp + '°C' : settings.target_temp_c + '°C'} (Panasonic-viikkopuhdistus).`,
        category: 'energy',
        importance: 'normal',
      }).catch(() => {});
    }

    // If native sterilization is actively running while Kotiäly is IDLE, supervise 60 °C + hold_duration_minutes completion
    if (isNativeSterActive && this.phase === 'IDLE') {
      if (currentTemp !== null && currentTemp >= settings.target_temp_c - 0.5) {
        if (!this.nativeHoldStartedAt) {
          this.nativeHoldStartedAt = now;
          console.log(`[STERILIZATION] 🎯 Native sterilointi saavutti ${currentTemp}°C (>= ${settings.target_temp_c}°C) — aloitetaan ${settings.hold_duration_minutes} min pito.`);
        } else if (now - this.nativeHoldStartedAt >= (settings.hold_duration_minutes || 15) * 60 * 1000) {
          console.log(`[STERILIZATION] ✅ Native sterilointi pitänyt ${settings.target_temp_c}°C ${settings.hold_duration_minutes} min — lähetetään SetForceSterilization=0 säästämään sähköä.`);
          await this.sendHeishaCommands({ forceSterilization: 0 });
        }
      }
      return;
    }

    // ─── 1. If actively running sterilization sequence ───
    if (this.phase === 'PREHEATING' || this.phase === 'BOOSTING' || this.phase === 'HOLDING') {
      // Safety timeout: 90 minutes max duration
      if (this.startedAt && (now - this.startedAt > 90 * 60 * 1000)) {
        console.warn('[STERILIZATION] ⚠️ Aikaraja (90 min) ylittyi: Keskeytetään sterilointi turvallisuussyistä.');
        await this.cancelSterilization('Aikaraja (90 min) ylittyi');
        return;
      }

      if (currentTemp === null) return;

      // Transition from PREHEATING to BOOSTING (once water reaches >= 53 °C on compressor)
      if (this.phase === 'PREHEATING') {
        if (currentTemp >= 53) {
          this.phase = 'BOOSTING';
          this.phaseStartedAt = now;
          this.reason = `Sähkövastus-loppunousu (${settings.target_temp_c} °C tavoite · nykyinen ${currentTemp}°C)`;
          console.log(`[STERILIZATION] 📈 Esilämmitys valmis (${currentTemp}°C) -> Käynnistetään sterilointiohjelma (SetForceSterilization=1)`);
          await this.sendHeishaCommands({ forceSterilization: 1, forceDhw: 0 });
          this.broadcastStatus();
        }
      }

      // Transition from BOOSTING to HOLDING (once water reaches >= 64.5 °C or target)
      if (this.phase === 'BOOSTING') {
        if (currentTemp >= (settings.target_temp_c - 0.5)) {
          this.phase = 'HOLDING';
          this.holdStartedAt = now;
          this.phaseStartedAt = now;
          this.reason = `Desinfiointipitoaika (${settings.hold_duration_minutes} min pito)`;
          console.log(`[STERILIZATION] 🎯 Tavoitelämpötila saavutettu (${currentTemp}°C) -> Aloitetaan ${settings.hold_duration_minutes} min pito`);
          this.broadcastStatus();
        }
      }

      // Transition from HOLDING to COMPLETED (once hold_duration_minutes pass)
      if (this.phase === 'HOLDING') {
        const holdTargetMs = (settings.hold_duration_minutes || 15) * 60 * 1000;
        if (now - this.holdStartedAt >= holdTargetMs) {
          console.log(`[STERILIZATION] ✨ Legionelladesinfiointi suoritettu onnistuneesti! (Lämpö ${currentTemp}°C, Pito ${settings.hold_duration_minutes} min)`);
          this.phase = 'COMPLETED';
          this.reason = `Desinfiointi suoritettu onnistuneesti (${new Date().toLocaleTimeString('fi-FI')})`;

          // Save last completion timestamp
          db.updateState('dhw/sterilization/last_completed_at', String(now));
          db.updateState('dhw/sterilization/state', 'COMPLETED');

          // Restore normal operation
          await this.sendHeishaCommands({ forceSterilization: 0, forceDhw: 0, dhwTemp: this.originalDhwTarget || 55 });

          notificationService.sendNotification({
            title: '✨ Legionelladesinfiointi valmis',
            body: `Käyttövesi kävi ${currentTemp}°C lämpötilassa (${settings.hold_duration_minutes} min pito). Palautettu normaalitilaan.`,
            category: 'energy',
            importance: 'normal',
          }).catch(() => {});

          this.broadcastStatus();

          setTimeout(() => {
            if (this.phase === 'COMPLETED') {
              this.phase = 'IDLE';
              this.startedAt = null;
              this.holdStartedAt = null;
              this.reason = 'Ei aktiivista sterilointia';
              db.updateState('dhw/sterilization/state', 'IDLE');
              this.broadcastStatus();
            }
          }, 15000);
          return;
        }
      }

      this.broadcastStatus();
      return;
    }

    // ─── 2. If IDLE: Check Smart Trigger Conditions ───
    if (!settings.enabled) return;

    const daysSinceLast = settings.days_since_last;
    const currentPriceObj = nordpoolClient.getCurrentPrice();
    const currentPriceCents = currentPriceObj && typeof currentPriceObj.price === 'number' ? currentPriceObj.price / 10 : null;
    const transferModifier = this.getTransferPriceModifier();
    const cheapest2h = nordpoolClient.findCheapestWindow(2, now, now + 24 * 3600 * 1000, transferModifier);
    const isCurrentlyInCheapest = Boolean(cheapest2h && cheapest2h.start <= now && cheapest2h.end > now);

    // Condition A: Free / negative spot price AND at least min_interval_days (default 7d) since last run
    if (currentPriceCents !== null && currentPriceCents <= 0.0 && daysSinceLast >= settings.min_interval_days) {
      console.log(`[STERILIZATION] 💡 Älykäs sterilointi aktivoitu: Negatiivinen hinta (${currentPriceCents.toFixed(2)} snt/kWh) ja edellisestä ajosta ${daysSinceLast} pv.`);
      await this.startSterilization(
        `Negatiivinen pörssisähkö (${currentPriceCents.toFixed(2)} snt/kWh) · Edellisestä desinfioinnista ${Math.floor(daysSinceLast)} pv`,
        false
      );
      return;
    }

    // Condition B: Cheap night/window opportunistic trigger (after midpoint ~10–11d, spot <= 4.0 snt/kWh, inside cheapest 2h total-cost window)
    // Uses 5-day wind forecast lookahead: if a significantly cheaper windy night (>= 2.5 snt/kWh cheaper) is forecasted
    // within the next 48h AND we still have margin before max_interval_days, wait for the windier night!
    const opportunisticDays = settings.min_interval_days + (settings.max_interval_days - settings.min_interval_days) * 0.5;
    if (
      daysSinceLast >= opportunisticDays &&
      daysSinceLast < settings.max_interval_days &&
      currentPriceCents !== null &&
      currentPriceCents <= 4.0 &&
      isCurrentlyInCheapest
    ) {
      let deferForWindyNight = false;
      try {
        const daysLeftToMax = settings.max_interval_days - daysSinceLast;
        if (daysLeftToMax >= 1.5) {
          const windForecast = require('../wind-price-forecast');
          const lookaheadEnd = now + Math.min(48, (daysLeftToMax - 0.5) * 24) * 3600 * 1000;
          const futureHrs = (windForecast.getCachedHourly?.() || []).filter(
            (h) => h.time > now + 6 * 3600 * 1000 && h.time <= lookaheadEnd && typeof h.forecastCents === 'number'
          );
          if (futureHrs.length >= 6) {
            const minFutureSpotVat0 = Math.min(...futureHrs.map((h) => h.forecastCents / 1.255));
            if (minFutureSpotVat0 <= currentPriceCents - 2.5) {
              deferForWindyNight = true;
              console.log(
                `[STERILIZATION] 💨 Tuuliennuste lupaa halvemman ikkunan (${minFutureSpotVat0.toFixed(1)} vs nyt ${currentPriceCents.toFixed(1)} snt) — odotetaan edullisempaa yötä.`
              );
            }
          }
        }
      } catch {}

      if (!deferForWindyNight) {
        console.log(`[STERILIZATION] 🌙 Älykäs sterilointi aktivoitu: Edullinen yöikkuna (spot ${currentPriceCents.toFixed(2)} snt/kWh) ja edellisestä ajosta ${daysSinceLast} pv.`);
        await this.startSterilization(
          `Edullinen pörssisähkö (${currentPriceCents.toFixed(2)} snt/kWh) · Edellisestä desinfioinnista ${Math.floor(daysSinceLast)} pv`,
          false
        );
        return;
      }
    }

    // Condition C: Guaranteed maximum interval reached (default 14d) -> run in cheapest 2h total-cost window (night transfer aware)
    if (daysSinceLast >= settings.max_interval_days) {
      if (isCurrentlyInCheapest || currentPriceCents === null) {
        console.log(`[STERILIZATION] ⏱️ Älykäs sterilointi aktivoitu: Maksimiaikaraja saavutettu (${daysSinceLast} pv) · Halvin kokonaishintaikkuna.`);
        await this.startSterilization(
          `Säännöllinen desinfiointi (${Math.floor(daysSinceLast)} pv aikaraja) · Vuorokauden edullisin 2h ikkuna`,
          false
        );
      }
    }
  }
}

module.exports = new SterilizationService();
