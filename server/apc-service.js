/**
 * APC (Auto Power & Price Controller) Service
 * Intelligent heating optimization based on spot electricity prices and outdoor temperature
 */

const db = require('./db');
const nordpool = require('./nordpool-client');
const deviceManager = require('./devices/device-manager');

function log(...args) {
  console.log('[APC:SERVICE]', ...args);
}

function warn(...args) {
  console.warn('[APC:SERVICE]', ...args);
}

class ApcService {
  constructor() {
    this.currentDirective = 'NORMAL';
    this.activeDhwSlot = false;
    this.lastEvaluatedAt = 0;
    this.lastAutoModeSwitchAt = 0;
    this.computedPlan = [];
    this.tickerInterval = null;
    this.wsBroadcast = null;
  }

  setWsBroadcast(fn) {
    this.wsBroadcast = fn;
  }

  setMqttClient(client) {
    deviceManager.setMqttClient(client);
  }

  start() {
    log('Starting APC Service...');
    // Initial evaluation
    this.evaluate();

    // Check every 60 seconds (catches 15-min quarter boundaries & price transitions)
    this.tickerInterval = setInterval(() => {
      this.evaluate();
    }, 60 * 1000);
  }

  stop() {
    if (this.tickerInterval) {
      clearInterval(this.tickerInterval);
      this.tickerInterval = null;
    }
  }

  /**
   * Helper to retrieve current temperatures from DB state
   */
  getCurrentSensors() {
    const state = db.getFullState();
    const bufferTemp = state['main/Buffer_Temp']?.value ? parseFloat(state['main/Buffer_Temp'].value) : null;
    const dhwTemp = state['main/DHW_Temp']?.value ? parseFloat(state['main/DHW_Temp'].value) : null;
    const outsideTemp = state['main/Outside_Temp']?.value ? parseFloat(state['main/Outside_Temp'].value) : null;
    const compressorFreq = state['main/Compressor_Freq']?.value ? parseFloat(state['main/Compressor_Freq'].value) : 0;
    const heatpumpState = state['main/Heatpump_State']?.value !== undefined ? parseInt(state['main/Heatpump_State'].value, 10) : 1;
    const threeWayValve = state['main/ThreeWay_Valve_State']?.value !== undefined ? parseInt(state['main/ThreeWay_Valve_State'].value, 10) : 0;

    // Sisälämpötila-anturit (Pääkiinteistö: alakerta & yläkerran työhuone / Zigbee / Tuya / Mitsubishi ILP)
    const alakertaTemp = (state['zigbee/Alakerta/temperature']?.value ? parseFloat(state['zigbee/Alakerta/temperature'].value) : null)
      ?? (state['tuya/alakerta/temperature']?.value ? parseFloat(state['tuya/alakerta/temperature'].value) : null)
      ?? (state['mitsubishi/mitsubishi_alakerta/current_temperature']?.value ? parseFloat(state['mitsubishi/mitsubishi_alakerta/current_temperature'].value) : null)
      ?? (state['mitsubishi/mitsubishi_alakerta/temperature']?.value ? parseFloat(state['mitsubishi/mitsubishi_alakerta/temperature'].value) : null);

    const ylakertaTemp = (state['zigbee/Työhuone/temperature']?.value ? parseFloat(state['zigbee/Työhuone/temperature'].value) : null)
      ?? (state['zigbee/Tyohuone/temperature']?.value ? parseFloat(state['zigbee/Tyohuone/temperature'].value) : null)
      ?? (state['zigbee/Ylakerran_tyohuone/temperature']?.value ? parseFloat(state['zigbee/Ylakerran_tyohuone/temperature'].value) : null)
      ?? (state['zigbee/ylakerran_tyohuone/temperature']?.value ? parseFloat(state['zigbee/ylakerran_tyohuone/temperature'].value) : null)
      ?? ((state['tuya/ylakerran_tyohuone/temperature']?.value || state['tuya/yl_kerran_ty_huone/temperature']?.value)
        ? parseFloat(state['tuya/ylakerran_tyohuone/temperature']?.value || state['tuya/yl_kerran_ty_huone/temperature']?.value)
        : null)
      ?? (state['mitsubishi/mitsubishi_ylakerta/current_temperature']?.value ? parseFloat(state['mitsubishi/mitsubishi_ylakerta/current_temperature'].value) : null)
      ?? (state['mitsubishi/mitsubishi_ylakerta/temperature']?.value ? parseFloat(state['mitsubishi/mitsubishi_ylakerta/temperature'].value) : null);

    let indoorTemp = null;
    if (alakertaTemp != null && ylakertaTemp != null) {
      indoorTemp = Math.round(((alakertaTemp + ylakertaTemp) / 2) * 10) / 10;
    } else if (alakertaTemp != null) {
      indoorTemp = alakertaTemp;
    } else if (ylakertaTemp != null) {
      indoorTemp = ylakertaTemp;
    }

    return { bufferTemp, dhwTemp, outsideTemp, compressorFreq, heatpumpState, threeWayValve, alakertaTemp, ylakertaTemp, indoorTemp };
  }

  /**
   * Main evaluation loop: compute 24h plan, determine current directive, dispatch to devices
   */
  async evaluate() {
    try {
      const now = Date.now();
      const rawSettings = db.getApcSettings();
      // Auto-expire Away Mode once its return timestamp has passed
      let awayActive = Boolean(rawSettings.away_mode_enabled);
      if (awayActive && rawSettings.away_mode_until > 0 && now >= rawSettings.away_mode_until) {
        db.updateApcSetting('away_mode_enabled', '0');
        db.updateApcSetting('away_mode_until', '0');
        awayActive = false;
        db.insertApcLog({
          action: '🧳 Poissaolotila päättyi automaattisesti',
          reason: 'Paluuaika saavutettu — palataan normaaleihin lämpötavoitteisiin ja LKV-kiertoon.',
          directive: 'NORMAL',
        });
      }
      const awayDrop = Number(rawSettings.away_mode_temp_drop_c ?? 2.0);
      const awayPreheatHours = Number(rawSettings.away_mode_preheat_hours ?? 6);
      const awayPreheating = Boolean(
        awayActive &&
        rawSettings.away_mode_until > 0 &&
        awayPreheatHours > 0 &&
        now >= rawSettings.away_mode_until - awayPreheatHours * 3600000
      );
      const settings = awayActive && !awayPreheating
        ? {
            ...rawSettings,
            indoor_target_temp_c: Math.max(17.5, (rawSettings.indoor_target_temp_c ?? 21.3) - awayDrop),
            indoor_min_temp_c: Math.max(17.0, (rawSettings.indoor_min_temp_c ?? 20.5) - awayDrop),
            dhw_boost_target_c: rawSettings.dhw_min_c || 44,
            dhw_normal_target_c: rawSettings.dhw_min_c || 44,
            away_mode_active: true,
            away_preheating: false,
          }
        : { ...rawSettings, away_mode_active: awayActive, away_preheating: awayPreheating };
      const { bufferTemp, dhwTemp, outsideTemp, compressorFreq, heatpumpState, threeWayValve, alakertaTemp, ylakertaTemp, indoorTemp } = this.getCurrentSensors();

      // Get 24-36h window of prices
      const startWindow = now - 60 * 60 * 1000; // include 1h past
      const endWindow = now + 36 * 60 * 60 * 1000;
      const prices = nordpool.getPrices(startWindow, endWindow);

      const currentPriceObj = nordpool.getCurrentPrice();
      const currentPrice = currentPriceObj ? currentPriceObj.price / 10 : null;

      // Find cheapest DHW window in the next 24h (accounting for night transfer discount)
      const dhwHours = settings.dhw_duration_hours || 2;
      const costSettings = db.getCostSettings();
      const getEffectivePrice = (p) => {
        const baseSpotCents = p.price / 10;
        if (costSettings.transfer_mode === 'day_night') {
          const h = new Date(p.start_time).getHours();
          const isNight = h >= 22 || h < 7;
          const transferCents = isNight
            ? (costSettings.transfer_night_cents_kwh != null ? costSettings.transfer_night_cents_kwh : 3.12)
            : (costSettings.transfer_day_cents_kwh != null ? costSettings.transfer_day_cents_kwh : 5.11);
          return (baseSpotCents + transferCents) * 10;
        }
        return p.price;
      };
      const cheapestDhw = nordpool.findCheapestWindow(dhwHours, now, now + 24 * 60 * 60 * 1000, getEffectivePrice);

      // Compute 24h forecast plan (converts prices to c/kWh internally)
      this.computedPlan = this.generatePlan(prices, settings, cheapestDhw, outsideTemp);

      // Check for active override
      let activeDirective = 'NORMAL';
      let reason = 'Normaali toiminta';
      let isDhwSlot = false;

      if (!settings.enabled) {
        activeDirective = 'NORMAL';
        reason = 'APC-älyohjain poissa päältä';
      } else if (settings.override_until && settings.override_until > now && settings.override_directive) {
        activeDirective = settings.override_directive;
        reason = `Käyttäjän manuaalinen ohitus voimassa (${new Date(settings.override_until).toLocaleTimeString('fi-FI')} asti)`;
      } else {
        // Evaluate based on current quarter plan
        const currentSlot = this.computedPlan.find(s => s.start_time <= now && s.end_time > now);
        if (currentSlot) {
          activeDirective = currentSlot.directive;
          reason = currentSlot.reason;
          isDhwSlot = currentSlot.is_dhw_slot;
        } else if (currentPrice != null) {
          // Fallback if slot not found in plan
          if (currentPrice <= settings.cheap_threshold_cents) {
            activeDirective = 'BOOST';
            reason = `Erittäin halpa sähkö (${currentPrice.toFixed(2)} snt/kWh)`;
          } else if (currentPrice >= settings.peak_threshold_cents) {
            activeDirective = 'SETBACK';
            reason = `Hintahuippu (${currentPrice.toFixed(2)} snt/kWh)`;
          }
        }
      }

      // Cold Comfort Guard: Estetään hintapudotus jos asunnon todellinen sisälämpötila on liian alhainen
      const indoorMinLimit = settings.indoor_min_temp_c != null ? settings.indoor_min_temp_c : 20.5;
      const indoorTarget = settings.indoor_target_temp_c != null ? settings.indoor_target_temp_c : 21.3;
      if (settings.indoor_feedback_enabled !== false && indoorTemp != null && indoorTemp <= indoorMinLimit && activeDirective === 'SETBACK') {
        activeDirective = 'NORMAL';
        reason = `Mukavuussuoja: Sisälämpötila (${indoorTemp}°C) alle minimirajan (${indoorMinLimit}°C) · Hintapudotus estetty`;
      } else if (
        settings.indoor_feedback_enabled !== false &&
        indoorTemp != null &&
        indoorTemp >= indoorTarget + 0.8 &&
        activeDirective === 'BOOST' &&
        reason.startsWith('Ennakoiva esilämmitys')
      ) {
        activeDirective = 'NORMAL';
        reason = `Ennakoiva esilämmitys valmis: sisälämpötila (${indoorTemp}°C) saavutti tavoitteen (+0,8 °C)`;
      }

      const prevDirective = this.currentDirective;
      this.currentDirective = activeDirective;
      this.activeDhwSlot = isDhwSlot;
      this.lastEvaluatedAt = now;

      // Dispatch to device drivers
      const context = {
        settings,
        price: currentPriceObj ? { ...currentPriceObj, price: currentPrice } : null,
        outsideTemp,
        outdoorTemp: outsideTemp,
        bufferTemp,
        dhwTemp,
        compressorFreq,
        heatpumpState,
        threeWayValve,
        isDhwSlot,
        indoorTemp,
        alakertaTemp,
        ylakertaTemp,
      };

      await deviceManager.dispatchDirective(activeDirective, context);

      // Log if directive changed or on periodic boundary
      if (prevDirective !== activeDirective) {
        db.insertApcLog({
          action: `Tila vaihtui: ${prevDirective} → ${activeDirective}`,
          reason,
          price_cents: currentPrice,
          outdoor_temp: outsideTemp,
          buffer_temp: bufferTemp,
          dhw_temp: dhwTemp,
          directive: activeDirective,
          details: { isDhwSlot, override: settings.override_until > now, indoorTemp },
        });
      }

      // Broadcast update via WebSocket
      if (this.wsBroadcast) {
        this.wsBroadcast({
          type: 'apc_update',
          payload: this.getStatus(),
        });
      }
    } catch (err) {
      warn('Evaluation error:', err.message);
    }
  }

  /**
   * Generates a 24-hour visual plan of quarters with directives
   */
  /**
   * Generates a 24-hour visual plan of quarters with directives
   */
  generatePlan(rawPrices, settings, cheapestDhw, outsideTemp) {
    if (!rawPrices || !rawPrices.length) return [];

    // Convert raw Nord Pool EUR/MWh prices to cents/kWh (snt/kWh)
    const prices = rawPrices.map(p => ({
      ...p,
      price: Math.round((p.price / 10) * 100) / 100,
    }));

    // Calculate stats for current 24h horizon in c/kWh
    const priceVals = prices.map(p => p.price);
    const minP = Math.min(...priceVals);
    const maxP = Math.max(...priceVals);
    const avgP = priceVals.reduce((a, b) => a + b, 0) / priceVals.length;
    const spread = Math.round((maxP - minP) * 100) / 100;

    // Minimum price spread needed to justify thermal shifting (COP loss tradeoff)
    const minSpreadRequired = settings.mode === 'eco' ? 1.8 : settings.mode === 'comfort' ? 3.5 : 2.5;
    const isFlatHorizon = spread < minSpreadRequired && maxP < (settings.peak_threshold_cents || 20.0);

    const dhwBoostTarget = settings.dhw_boost_target_c || settings.dhw_target_c || 50;
    const dhwNormalTarget = settings.dhw_normal_target_c || 48;
    const dhwMinTarget = settings.dhw_min_c || 44;
    const boostDhwOnCheap = settings.dhw_boost_on_cheap !== false;

    const heatingCutoff = settings.heating_cutoff_c != null ? settings.heating_cutoff_c : 13;
    const isAboveCutoff = outsideTemp != null && outsideTemp >= heatingCutoff && settings.prevent_curve_shift_above_cutoff !== false;

    const plan = prices.map((p) => {
      const isDhwSlot = cheapestDhw && p.start_time >= cheapestDhw.start && p.end_time <= cheapestDhw.end;
      let directive = 'NORMAL';
      let reason = 'Normaali hintataso';
      let bufferShift = 0;
      let dhwTarget = dhwNormalTarget;

      if (settings.mode === 'dhw_only') {
        if (isDhwSlot) {
          directive = 'DHW_CYCLE';
          reason = `Vuorokauden halvin käyttövesiaika (${p.price.toFixed(1)} snt/kWh) · KV ${dhwBoostTarget}°C`;
          dhwTarget = dhwBoostTarget;
        }
      } else if (isFlatHorizon) {
        // Flat price horizon: thermal shifting does not save money due to Carnot COP penalty
        if (isDhwSlot) {
          directive = 'DHW_CYCLE';
          reason = `Tasainen hintataso (ero vain ${spread.toFixed(1)} snt) · Käyttöveden lataus ${dhwBoostTarget}°C`;
          dhwTarget = dhwBoostTarget;
        } else if (p.price < 0 || (p.price <= (settings.cheap_threshold_cents || 3.0) && boostDhwOnCheap)) {
          directive = 'BOOST';
          reason = p.price < 0
            ? `Negatiivinen sähkönhinta (${p.price.toFixed(1)} snt/kWh) · KV ${dhwBoostTarget}°C + Puskuri +${settings.buffer_boost_c || 3}°C`
            : `Halpa sähkö (${p.price.toFixed(1)} snt/kWh) · KV ${dhwBoostTarget}°C lataus (kompressorin säästö)`;
          bufferShift = settings.buffer_boost_c || 3;
          dhwTarget = dhwBoostTarget;
        } else {
          directive = 'NORMAL';
          reason = `Tasainen hintataso (${spread.toFixed(1)} snt vaihtelu) · Optimaalinen COP & peruskäynti`;
          bufferShift = 0;
          dhwTarget = dhwNormalTarget;
        }
      } else {
        // Volatile price horizon with actionable spread
        if (p.price < 0 || p.price <= (settings.cheap_threshold_cents || 3.0) || p.price <= avgP * 0.75) {
          directive = 'BOOST';
          const isSuperCheap = p.price <= (settings.cheap_threshold_cents || 3.0);
          reason = isSuperCheap
            ? `Erittäin halpa sähkö (${p.price.toFixed(1)} snt/kWh) · KV ${dhwBoostTarget}°C (kompressorin säästö) + Puskuri +${settings.buffer_boost_c || 3}°C`
            : `Edullinen sähkö (${p.price.toFixed(1)} snt/kWh · ka. ${avgP.toFixed(1)})`;
          bufferShift = settings.buffer_boost_c || 3;
          dhwTarget = (boostDhwOnCheap && isSuperCheap) || isDhwSlot ? dhwBoostTarget : dhwNormalTarget;
        } else if (p.price >= (settings.peak_threshold_cents || 20.0) || (p.price >= avgP * 1.35 && p.price - minP >= minSpreadRequired)) {
          directive = 'SETBACK';
          reason = `Hintahuippu (${p.price.toFixed(1)} snt/kWh · ka. ${avgP.toFixed(1)})`;
          bufferShift = settings.buffer_setback_c || -2;
          dhwTarget = dhwMinTarget;
        } else if (settings.mode === 'eco' && p.price > avgP && spread >= minSpreadRequired) {
          directive = 'ECO';
          reason = `Säästötila / keskiarvoa kalliimpi (${p.price.toFixed(1)} snt/kWh)`;
          bufferShift = -1;
          dhwTarget = dhwMinTarget;
        } else if (isDhwSlot) {
          directive = 'DHW_CYCLE';
          reason = `Ajoitettu käyttöveden lataus (${p.price.toFixed(1)} snt/kWh) · KV ${dhwBoostTarget}°C`;
          dhwTarget = dhwBoostTarget;
        }
      }

      // Safeguard: Inhibit positive buffer shift if outdoor temperature exceeds cutoff
      if (isAboveCutoff && bufferShift > 0) {
        bufferShift = 0;
        reason += ` · (Ulkoilma ${outsideTemp.toFixed(1)}°C ≥ ${heatingCutoff}°C: Lämmityksen esto)`;
      }

      return {
        start_time: p.start_time,
        end_time: p.end_time,
        price: p.price,
        directive,
        reason,
        buffer_shift: bufferShift,
        dhw_target: dhwTarget,
        is_dhw_slot: !!isDhwSlot,
      };
    });

    // Proactive Indoor Pre-Heating: if a severe price spike (>= 15 snt & >= 5 snt above current) is coming
    // in the next 1..3 hours and lasts >= 1.5h, gently pre-heat (+2°C buffer / +0.6°C indoor) during NORMAL slots
    if (!isAboveCutoff && settings.mode !== 'dhw_only' && settings.indoor_feedback_enabled !== false) {
      const spikeFloorCents = Math.max(15, (settings.peak_threshold_cents || 20) * 0.8);
      for (let i = 0; i < plan.length; i++) {
        const s = plan[i];
        if (s.directive !== 'NORMAL') continue;
        const lookStart = s.end_time;
        const lookEnd = s.end_time + 3 * 3600000;
        const upcomingSpikes = plan.filter(
          (u) => u.start_time >= lookStart && u.start_time < lookEnd && u.directive === 'SETBACK' && u.price >= spikeFloorCents
        );
        const spikeHours = upcomingSpikes.reduce((acc, u) => acc + Math.max(0.25, (u.end_time - u.start_time) / 3600000), 0);
        if (spikeHours >= 1.5) {
          const avgSpike = upcomingSpikes.reduce((acc, u) => acc + u.price, 0) / upcomingSpikes.length;
          if (avgSpike - s.price >= 5.0) {
            s.directive = 'BOOST';
            s.buffer_shift = Math.min(2, settings.buffer_boost_c || 2);
            s.reason = `Ennakoiva esilämmitys: tulossa hintapiikki (${avgSpike.toFixed(1)} snt/kWh, ${spikeHours.toFixed(1)} h) · varataan lämpöä rakenteisiin`;
          }
        }
      }
    }

    return plan;
  }

  /**
   * Status payload for REST & WebSocket
   */
  getStatus() {
    const settings = db.getApcSettings();
    const { bufferTemp, dhwTemp, outsideTemp, indoorTemp, alakertaTemp, ylakertaTemp } = this.getCurrentSensors();
    const currentPriceObj = nordpool.getCurrentPrice();

    const prices = this.computedPlan.map(p => p.price);
    const minP = prices.length ? Math.min(...prices) : 0;
    const maxP = prices.length ? Math.max(...prices) : 0;
    const avgP = prices.length ? prices.reduce((a, b) => a + b, 0) / prices.length : 0;
    const spread = Math.round((maxP - minP) * 100) / 100;
    const minSpreadRequired = settings.mode === 'eco' ? 1.8 : settings.mode === 'comfort' ? 3.5 : 2.5;
    const isFlatHorizon = spread < minSpreadRequired && maxP < (settings.peak_threshold_cents || 20.0);

    return {
      enabled: settings.enabled,
      mode: settings.mode,
      currentDirective: this.currentDirective,
      activeDhwSlot: this.activeDhwSlot,
      lastEvaluatedAt: this.lastEvaluatedAt,
      currentPrice: currentPriceObj ? currentPriceObj.price / 10 : null,
      sensors: { bufferTemp, dhwTemp, outsideTemp, indoorTemp, alakertaTemp, ylakertaTemp },
      settings,
      overrideActive: settings.override_until > Date.now(),
      overrideUntil: settings.override_until,
      overrideDirective: settings.override_directive,
      devices: deviceManager.getAllStatuses(),
      stats: {
        minPrice: minP,
        maxPrice: maxP,
        avgPrice: Math.round(avgP * 100) / 100,
        spread,
        isFlatHorizon,
      },
      plan: this.computedPlan.slice(0, 96), // next 24h (96 quarters)
    };
  }

  /**
   * Set manual override / snooze
   */
  async setOverride(durationHours = 2, directive = 'NORMAL') {
    const until = durationHours > 0 ? Date.now() + durationHours * 60 * 60 * 1000 : 0;
    db.updateApcSetting('override_until', until);
    db.updateApcSetting('override_directive', directive || 'NORMAL');

    db.insertApcLog({
      action: durationHours > 0 ? `Ohitus asetettu (${durationHours} h)` : 'Ohitus poistettu',
      reason: durationHours > 0 ? `Käyttäjä asetti tilan ${directive}` : 'Käyttäjä palautti automaation',
      directive: directive || 'NORMAL',
    });

    await this.evaluate();
    return this.getStatus();
  }

  /**
   * Update APC settings
   */
  async updateSettings(newSettings) {
    for (const [k, v] of Object.entries(newSettings)) {
      db.updateApcSetting(k, v);
    }
    await this.evaluate();
    return this.getStatus();
  }
}

module.exports = new ApcService();
