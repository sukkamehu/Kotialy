/**
 * Panasonic Aquarea Driver for APC
 * Controls Panasonic Heat Pump via Heishamon MQTT topics
 * Implements Smart Buffer Cycling (Anti-Short-Cycling for 9kW T-CAP)
 */

function log(...args) {
  console.log('[APC:PANASONIC]', ...args);
}

function warn(...args) {
  console.warn('[APC:PANASONIC]', ...args);
}

class PanasonicDriver {
  constructor() {
    this.name = 'Panasonic Aquarea (WH-MXC12J9E8)';
    this.type = 'hydronic_heat_pump';
    this.mqttClient = null;
    this.lastAppliedDirective = null;
    this.lastAppliedAt = 0;
    this.currentOffset = null;
    this.currentDhwTarget = null;
    this.currentForceDhw = null;
    this.currentQuietLevel = null;

    // Smart Buffer Cycling state machine
    this.cyclingPhase = 'IDLE'; // 'IDLE' | 'CHARGING' | 'RESTING'
    this.phaseStartedAt = Date.now();
    this.lastCompressorRunning = false;
    this.chargeStartedAt = 0;
    this.restStartedAt = 0;
    this.lastCycleDurationMin = null;
    this.lastRestDurationMin = null;
  }

  setMqttClient(client) {
    this.mqttClient = client;
  }

  /**
   * Helper to send command via MQTT client
   */
  async sendCommand(setTopic, value) {
    if (!this.mqttClient) {
      warn('Cannot send command — MQTT client not set');
      return false;
    }
    try {
      if (typeof this.mqttClient.sendCommand === 'function') {
        await this.mqttClient.sendCommand(setTopic, value);
        return true;
      } else if (typeof this.mqttClient.publish === 'function') {
        await this.mqttClient.publish(setTopic, value);
        return true;
      }
    } catch (err) {
      warn(`Command failed for ${setTopic} = ${value}:`, err.message);
      return false;
    }
    return false;
  }

  /**
   * Calculate adaptive Smart Cycling limits based on outdoor and indoor temperatures.
   * Tailored for low-thermal-mass wooden joist subfloors (rossipohja).
   */
  getAdaptiveCyclingLimits(settings, outdoorTemp, indoorTemp, directive = 'NORMAL') {
    const rawMinRest = settings.smart_cycling_min_rest_min ?? 60;
    const rawRestSetback = settings.smart_cycling_rest_setback_c ?? -2.0;
    const chargeBoost = settings.smart_cycling_charge_boost_c ?? 3.0;
    const maxRunMin = settings.smart_cycling_max_run_min ?? 75;

    let minRestMin = rawMinRest;
    let restSetback = rawRestSetback;

    if (outdoorTemp != null) {
      // Rossipohja / puurakenne (matala lämpökapasiteetti) + 12 kW T-CAP katkokäynnin esto:
      // Kylmällä säällä pitkät lepojaksot jäähdyttävät lattian liikaa, mutta nollakelissä ja
      // plussakeleillä riittävä lepopudotus (-2...-3°C) tarvitaan pitämään kompressori oikeasti levossa.
      if (outdoorTemp <= -3) {
        // Pakkanen (<= -3°C): Ei lepopudotusta (0°C), lyhyt lepo (15 min)
        minRestMin = Math.min(rawMinRest, 15);
        restSetback = Math.max(rawRestSetback, 0.0);
      } else if (outdoorTemp < 0) {
        // Pikkupakkanen (-3...0°C): Maltillinen pudotus (-2°C), lepo max 25 min
        minRestMin = Math.min(rawMinRest, 25);
        restSetback = Math.max(rawRestSetback, -2.0);
      } else if (outdoorTemp <= 3) {
        // Lauha nollakeli (0...+3°C): -2.5°C pudotus estää 15 min pätkäkäynnin, lepo 30 min
        minRestMin = Math.min(rawMinRest, 30);
        restSetback = Math.min(rawRestSetback, -2.5);
      } else {
        // Plussakeli (> +3°C): -3°C pudotus ja 45-60 min lepo minimoivat käynnistykset
        minRestMin = outdoorTemp <= 7 ? Math.min(rawMinRest, 45) : rawMinRest;
        restSetback = Math.min(rawRestSetback, -3.0);
      }
    }

    // Jos sähkö on halpaa (BOOST), tavoitellaan lämpövarausta — mutta plussakeleillä (>= 0°C)
    // säilytetään silti -2°C / 25 min lepojakso, ettei kompressori tee 45-50 käynnistystä/vrk!
    const boostDelta = directive === 'BOOST' ? (settings.indoor_boost_delta_c ?? 1.5) : 0;
    const targetIndoor = (settings.indoor_target_temp_c ?? 21.3) + boostDelta;
    if (directive === 'BOOST') {
      if (outdoorTemp != null && outdoorTemp >= 0) {
        restSetback = Math.min(restSetback, -2.0);
        minRestMin = Math.min(minRestMin, 25);
      } else {
        restSetback = Math.max(0.0, restSetback);
        minRestMin = Math.min(minRestMin, 15);
      }
    } else if (settings.indoor_feedback_enabled !== false && indoorTemp != null && indoorTemp < targetIndoor - 0.3) {
      // Jos sisälämpötila on tavoitetta matalampi, lievennetään pudotusta (plussakelillä silti -1.5°C katkokäynnin estoksi)
      if (outdoorTemp != null && outdoorTemp >= 0) {
        restSetback = Math.max(-1.5, restSetback);
        minRestMin = Math.min(minRestMin, 25);
      } else {
        restSetback = Math.max(0.0, restSetback);
        minRestMin = Math.min(minRestMin, 20);
      }
    }

    return { minRestMin, restSetback, chargeBoost, maxRunMin };
  }

  /**
   * Apply an APC directive to the heat pump
   * @param {string} directive - BOOST | NORMAL | SETBACK | DHW_CYCLE | ECO
   * @param {object} context - { settings, price, outdoorTemp, bufferTemp, dhwTemp, compressorFreq, heatpumpState, threeWayValve, isDhwSlot, indoorTemp, alakertaTemp, ylakertaTemp }
   */
  async applyDirective(directive, context) {
    const {
      settings,
      price,
      outdoorTemp = context.outdoorTemp ?? context.outsideTemp,
      bufferTemp,
      dhwTemp,
      compressorFreq = 0,
      heatpumpState = 1,
      threeWayValve = 0,
      isDhwSlot = false,
      indoorTemp = null,
      alakertaTemp = null,
      ylakertaTemp = null,
    } = context;
    const now = Date.now();

    const baseShift = settings.base_z1_shift ?? 0;
    const dhwBoostTarget = settings.dhw_boost_target_c || settings.dhw_target_c || 50;
    const dhwNormalTarget = settings.dhw_normal_target_c || 48;
    const dhwMinTarget = settings.dhw_min_c || 44;
    const boostDhwOnCheap = settings.dhw_boost_on_cheap !== false;

    let targetShift = baseShift;
    let targetDhw = dhwNormalTarget;
    let forceDhw = 0;

    switch (directive) {
      case 'BOOST':
        targetShift = Math.max(-5, Math.min(5, baseShift + (settings.buffer_boost_c || 3)));
        if (boostDhwOnCheap || isDhwSlot) {
          targetDhw = dhwBoostTarget;
        }
        // Keep Force DHW OFF (0) to ensure heating is done via heat pump compressor, NOT electric immersion heater
        forceDhw = 0;
        break;

      case 'SETBACK':
        targetShift = Math.max(-5, Math.min(5, baseShift + (settings.buffer_setback_c || -2)));
        targetDhw = dhwMinTarget;
        forceDhw = 0;
        break;

      case 'ECO':
        targetShift = Math.max(-5, Math.min(5, baseShift - 1));
        targetDhw = dhwMinTarget;
        forceDhw = 0;
        break;

      case 'DHW_CYCLE':
        targetShift = Math.min(baseShift, 0); // Varmistetaan että lattialämmitys ei estä kompressorin siirtymistä käyttöveteen
        targetDhw = dhwBoostTarget;
        // Keep Force DHW OFF (0) to ensure heating is done via heat pump compressor, NOT electric immersion heater
        forceDhw = 0;
        break;

      case 'NORMAL':
      default:
        targetShift = baseShift;
        targetDhw = dhwNormalTarget;
        forceDhw = 0;
        break;
    }

    // ─── Sisälämpötilakompensaatio (Huoneanturipalaute: Alakerta + Yläkerran työhuone) ───
    let indoorTrim = 0;
    if (settings.indoor_feedback_enabled !== false && indoorTemp != null) {
      // Halvan sähkön lämpövaraus: Sallitaan asunnon lämmetä enemmän BOOST-jaksoilla (+1.0...+1.5°C)
      const boostDelta = directive === 'BOOST' ? (settings.indoor_boost_delta_c ?? 1.5) : 0;
      const targetIndoor = (settings.indoor_target_temp_c ?? 21.3) + boostDelta;
      const indoorDelta = targetIndoor - indoorTemp;

      if (indoorDelta >= 0.3) {
        // Asunnossa kylmempää kuin tavoite: nostetaan menoveden pyyntiä (+1...+3°C)
        indoorTrim = Math.min(3, Math.max(1, Math.round(indoorDelta * 1.5)));
      } else if (indoorDelta <= -0.7) {
        // Asunnossa selvästi tavoitetta lämpimämpää (aurinko/takka): lasketaan pyyntiä säästösyistä (-1...-2°C)
        indoorTrim = Math.max(-2, Math.round(indoorDelta * 1.0));
      }

      if (indoorTrim !== 0) {
        targetShift = targetShift + indoorTrim;
      }
    }

    // ─── Smart Buffer Cycling State Machine (Puskurin älykäs syklaus / pätkäkäynnin esto) ───
    const isSmartCyclingEnabled = settings.smart_cycling_enabled !== false;
    const isDhwActive = threeWayValve === 1 || isDhwSlot || directive === 'DHW_CYCLE';

    if (isSmartCyclingEnabled && !isDhwActive) {
      const isCompressorRunning = (compressorFreq > 0) && (heatpumpState === 1);
      const { minRestMin, restSetback, chargeBoost, maxRunMin } = this.getAdaptiveCyclingLimits(settings, outdoorTemp, indoorTemp, directive);

      // Transition 1: Compressor just started heating
      if (isCompressorRunning && !this.lastCompressorRunning) {
        this.cyclingPhase = 'CHARGING';
        this.chargeStartedAt = now;
        this.phaseStartedAt = now;
        log(`Smart Cycling: Kompressori käynnistyi (${compressorFreq} Hz, ulko ${outdoorTemp}°C, sisä ${indoorTemp ?? '-'}°C) -> CHARGING (+${chargeBoost}°C teholataus)`);
      }
      // Running state: in charging phase
      else if (isCompressorRunning) {
        if (this.cyclingPhase !== 'CHARGING') {
          this.cyclingPhase = 'CHARGING';
          this.chargeStartedAt = this.chargeStartedAt || now;
          this.phaseStartedAt = this.chargeStartedAt;
        }

        // Check maximum run time safeguard
        const runDurationMin = (now - this.chargeStartedAt) / 60000;
        if (runDurationMin >= maxRunMin) {
          log(`Smart Cycling: Maksimi latausaika (${maxRunMin} min) ylittyi, palautetaan normaali pyynti.`);
        }
      }
      // Transition 2: Compressor just stopped
      else if (!isCompressorRunning && this.lastCompressorRunning) {
        this.lastCycleDurationMin = this.chargeStartedAt > 0 ? Math.round((now - this.chargeStartedAt) / 60000) : null;
        this.cyclingPhase = 'RESTING';
        this.restStartedAt = now;
        this.phaseStartedAt = now;
        log(`Smart Cycling: Kompressori sammui (kävi ${this.lastCycleDurationMin ?? '?'} min, ulko ${outdoorTemp}°C, sisä ${indoorTemp ?? '-'}°C) -> RESTING (${restSetback}°C, min. ${minRestMin} min lepoaika)`);
      }
      // Stopped state: resting or idle
      else if (!isCompressorRunning) {
        if (this.cyclingPhase === 'RESTING') {
          const restDurationMin = this.restStartedAt > 0 ? (now - this.restStartedAt) / 60000 : minRestMin;
          if (restDurationMin >= minRestMin) {
            this.lastRestDurationMin = Math.round(restDurationMin);
            this.cyclingPhase = 'IDLE';
            this.phaseStartedAt = now;
            log(`Smart Cycling: Lepoaika suoritettu (${this.lastRestDurationMin} min) -> IDLE (valmiustila, normaali käyrä)`);
          }
        } else if (this.cyclingPhase === 'CHARGING') {
          this.cyclingPhase = 'RESTING';
          this.restStartedAt = now;
          this.phaseStartedAt = now;
        }
      }

      this.lastCompressorRunning = isCompressorRunning;

      // Modulate target shift based on cycling phase
      if (this.cyclingPhase === 'CHARGING') {
        const runDurationMin = this.chargeStartedAt > 0 ? (now - this.chargeStartedAt) / 60000 : 0;
        if (runDurationMin < maxRunMin) {
          targetShift = Math.max(targetShift, baseShift + chargeBoost);
        }
      } else if (this.cyclingPhase === 'RESTING') {
        if (directive === 'BOOST') {
          targetShift = Math.max(targetShift, baseShift);
        } else {
          targetShift = Math.min(targetShift, baseShift + restSetback);
        }
      }
    } else {
      // If disabled or in DHW mode, reset running flag
      this.lastCompressorRunning = (compressorFreq > 0) && (heatpumpState === 1);
    }

    // Safeguard: Inhibit positive curve shift (boost) if outdoor temperature exceeds heating cutoff (only when not actively charging)
    const heatingCutoff = settings.heating_cutoff_c != null ? settings.heating_cutoff_c : 13;
    const isAboveCutoff = outdoorTemp != null && outdoorTemp >= heatingCutoff;
    if (isAboveCutoff && settings.prevent_curve_shift_above_cutoff !== false && this.cyclingPhase !== 'CHARGING') {
      if (targetShift > baseShift) {
        log(`Outdoor temp (${outdoorTemp}°C) >= heating cutoff (${heatingCutoff}°C): Inhibiting buffer boost shift ${targetShift}°C -> ${Math.min(0, baseShift)}°C`);
        targetShift = Math.min(0, baseShift);
      }
    }

    // ── Victron ESS Battery Coordination ──────────────────────────────────────
    // Synchronize VILP power draw with Victron battery discharge/charge schedule:
    //  - During expensive battery discharge (SELF_CONSUME / FEED_IN): avoid DHW heating & cap compressor power
    //    so MultiPlus-II (4 kW) covers ~100% of house load without importing expensive peak electricity.
    //  - During cheap battery charging (CHARGE): allow DHW to pre-heat during the same cheap night window.
    let essAction = null;
    try {
      const victronEssOptimizer = require('../victron-ess-optimizer');
      essAction = victronEssOptimizer.getPlan?.()?.currentDirective?.action || null;
    } catch {}

    if (essAction === 'SELF_CONSUME' || essAction === 'FEED_IN') {
      if (targetShift > 0) {
        log(`ESS koordinaatio (${essAction}): estetään lämmityksen boost (+${targetShift}°C -> 0°C) akkupurun aikana`);
        targetShift = 0;
      }
      if (dhwTemp != null && dhwTemp >= dhwMinTarget + 2 && targetDhw > dhwMinTarget) {
        log(`ESS koordinaatio (${essAction}): siirretään LKV-lataus (${targetDhw}°C -> ${dhwMinTarget}°C, vesi ${dhwTemp}°C) pois huipputunnilta`);
        targetDhw = dhwMinTarget;
        forceDhw = 0;
      }
    } else if (essAction === 'CHARGE') {
      const dhwBoostTarget = settings.dhw_boost_c != null ? Number(settings.dhw_boost_c) : 55;
      if (dhwTemp != null && dhwTemp < dhwBoostTarget - 3 && targetDhw < dhwBoostTarget) {
        log(`ESS koordinaatio (CHARGE): esilämmitetään LKV (${targetDhw}°C -> ${dhwBoostTarget}°C) edullisella lataustunnilla`);
        targetDhw = dhwBoostTarget;
      }
    }

    // Safeguard: Clamp target shift to valid Panasonic range [-5, +5]
    targetShift = Math.max(-5, Math.min(5, Math.round(targetShift)));

    // Safeguard: If DHW temp is low (< dhw_min_c), ensure target temp is at least normal target
    if (dhwTemp != null && dhwTemp < dhwMinTarget) {
      targetDhw = Math.max(targetDhw, dhwNormalTarget);
      forceDhw = 0;
    }

    // Automatic Quiet Mode level based on outdoor temperature (lampopumput.info T-CAP cycling prevention)
    let targetQuietLevel = null;
    if (outdoorTemp != null && settings.quiet_mode_auto_enabled !== false) {
      const q3Temp = settings.quiet_mode_level_3_temp != null ? settings.quiet_mode_level_3_temp : 3.0;
      const q2Temp = settings.quiet_mode_level_2_temp != null ? settings.quiet_mode_level_2_temp : 0.0;
      const q1Temp = settings.quiet_mode_level_1_temp != null ? settings.quiet_mode_level_1_temp : -5.0;

      if (outdoorTemp >= q3Temp) {
        targetQuietLevel = 3; // Leuto sää (> +3°C): Quiet 3 (minimoi pätkäkäynnin, matala taajuus)
      } else if (outdoorTemp >= q2Temp) {
        targetQuietLevel = 2; // Viileä (0...+3°C): Quiet 2
      } else if (outdoorTemp >= q1Temp) {
        targetQuietLevel = 1; // Pikkupakkanen (-5...0°C): Quiet 1
      } else {
        targetQuietLevel = 0; // Pakkanen (<-5°C): Quiet 0 (Pois / täysi teho)
      }

      // During expensive battery discharge, cap VILP peak power (Quiet >= 2 above -8°C) so battery covers house load
      if ((essAction === 'SELF_CONSUME' || essAction === 'FEED_IN') && outdoorTemp > -8.0 && targetQuietLevel < 2) {
        targetQuietLevel = 2;
      }
    }

    const results = [];

    // 1. Apply Heating / Buffer Tank curve shift (Z1 Heat Request Temp) only if changed
    if (this.currentOffset !== targetShift) {
      log(`Setting Z1 Heat Request offset: ${targetShift > 0 ? '+' : ''}${targetShift}°C (Phase: ${this.cyclingPhase})`);
      const ok = await this.sendCommand('commands/SetZ1HeatRequestTemperature', targetShift);
      if (ok) {
        this.currentOffset = targetShift;
        results.push({ target: 'Z1_Shift', value: targetShift, phase: this.cyclingPhase });
      }
    }

    // Check if DHW Sterilization or Compressor Exercise is actively running
    const sterilizationService = require('../services/sterilization-service');
    const isSterilizationActive = sterilizationService.getStatus()?.isActive;
    const compressorExerciseService = require('../services/compressor-exercise-service');
    const isExerciseActive = compressorExerciseService.getStatus()?.isActive;

    if (isSterilizationActive || isExerciseActive) {
      log('Sterilization or Compressor Exercise is actively running: Inhibit APC DHW override');
    } else {
      // 2. Apply DHW Target only if changed
      if (this.currentDhwTarget !== targetDhw) {
        log(`Setting DHW Target Temperature: ${targetDhw}°C`);
        const dhwOk = await this.sendCommand('commands/SetDHWTemp', targetDhw);
        if (dhwOk) {
          this.currentDhwTarget = targetDhw;
          results.push({ target: 'DHW_Target', value: targetDhw });
        }
      }

      // 3. Apply Force DHW state only if explicitly configured in settings
      if (settings.manage_force_dhw && this.currentForceDhw !== forceDhw) {
        log(`Setting Force DHW: ${forceDhw}`);
        const fOk = await this.sendCommand('commands/SetForceDHW', forceDhw);
        if (fOk) {
          this.currentForceDhw = forceDhw;
          results.push({ target: 'Force_DHW', value: forceDhw });
        }
      }
    }

    // 4. Apply Quiet Mode level if auto quiet mode is enabled and changed
    if (targetQuietLevel !== null && this.currentQuietLevel !== targetQuietLevel) {
      log(`Setting Quiet Mode level: ${targetQuietLevel} (Outdoor temp: ${outdoorTemp}°C)`);
      const qOk = await this.sendCommand('commands/SetQuietMode', targetQuietLevel);
      if (qOk) {
        this.currentQuietLevel = targetQuietLevel;
        results.push({ target: 'Quiet_Mode', value: targetQuietLevel });
      }
    }

    this.lastAppliedDirective = directive;
    this.lastAppliedAt = now;

    return {
      driver: 'panasonic',
      directive,
      appliedShift: targetShift,
      appliedDhwTarget: targetDhw,
      appliedForceDhw: forceDhw,
      appliedQuietLevel: targetQuietLevel,
      cyclingPhase: this.cyclingPhase,
      results,
    };
  }

  getStatus() {
    return {
      driver: 'panasonic',
      name: this.name,
      type: this.type,
      connected: !!this.mqttClient,
      lastDirective: this.lastAppliedDirective,
      lastAppliedAt: this.lastAppliedAt,
      currentOffset: this.currentOffset,
      currentQuietLevel: this.currentQuietLevel,
      cyclingPhase: this.cyclingPhase,
      phaseStartedAt: this.phaseStartedAt,
      chargeStartedAt: this.chargeStartedAt,
      restStartedAt: this.restStartedAt,
      lastCycleDurationMin: this.lastCycleDurationMin,
      lastRestDurationMin: this.lastRestDurationMin,
    };
  }
}

module.exports = new PanasonicDriver();
