/**
 * Victron ESS Spot-Price & Forecast Optimizer for Kotiäly
 *
 * Computes a globally optimal 24-48h battery charge / hold / self-consume / grid feed-in schedule
 * using Backward Dynamic Programming (Bellman DP) over:
 *  - Nord Pool FI 15-min / hourly spot prices (VAT 0% for selling, VAT-inc + margin + day/night transfer for buying)
 *  - MET Norway hourly outdoor temperature forecast (VILP heating + household consumption demand model)
 *  - Live Victron Venus OS battery SoC, installed capacity (~32.2 kWh), inverter phase/current limits, and BMS safety states
 *
 * SAFETY BY DESIGN:
 *  - All Venus OS writes are strictly gated by `victron-client.js` `controlEnabled === true`.
 *  - Enforces LiFePO4 cold-temp charge protection (< 2 °C), BMS alarm/block checks, and minSoC floor protection.
 */

const db = require('./db');
const nordpoolClient = require('./nordpool-client');
const windPriceForecast = require('./wind-price-forecast');
const weatherClient = require('./weather-client');
const victronClient = require('./victron-client');
const victronVrmClient = require('./victron-vrm-client');

const DEFAULT_CONFIG = {
  enabled: true,
  allowGridFeedIn: true,
  preferNightCharging: true,
  minSocPct: 10,
  targetChargeSocPct: 95,
  autoBalanceEnabled: true, // Periodically charge LiFePO4 to 100% during cheapest night for BMS calibration & cell balancing
  autoBalanceIntervalDays: 14,
  maxChargePowerW: 3700,
  maxDischargePowerW: 4000,
  maxFeedInPowerW: 3500,
  roundTripEfficiency: 0.80, // Measured 12d MultiPlus-II + LiFePO4 AC->DC->AC efficiency (~79.4%)
  batteryWearCentsKwh: 1.2,
  sellFeeCentsKwh: 0.35, // Oy Herrfors Ab Mikrotuotanto 15 min margin (-0.350 snt/kWh, VAT 0%)
  minDischargeSpotCents: 5.5, // Minimum VAT-inc spot price (snt/kWh) before discharging battery for self-consumption
  minFeedInSpotCents: 12.0, // Minimum VAT-0 spot price (snt/kWh) before exporting to grid
  nightStartHour: 22,
  nightEndHour: 7,
  baseHouseLoadKw: 0.55, // Non-heating household baseline load (kW)
  gridSetpointW: 50, // Standard Victron ESS grid setpoint for HOLD / SELF_CONSUME
};

const ACTION_META = {
  CHARGE: { label: 'Lataus verkosta', shortLabel: 'Lataus', color: '#4ade80' },
  FEED_IN: { label: 'Verkkoon syöttö (Myynti)', shortLabel: 'Myynti', color: '#c084fc' },
  SELF_CONSUME: { label: 'Oma käyttö (Purku)', shortLabel: 'Purku', color: '#fb923c' },
  HOLD: { label: 'Lepo / Säästö', shortLabel: 'Lepo', color: '#64748b' },
};

let wsBroadcastFn = null;
let evalTimer = null;
let lastPlan = null;
let lastAppliedSignature = null;
let lastExecution = {
  state: 'INIT',
  ts: null,
  appliedWrites: [],
  message: 'Alustetaan optimoijaa...',
  safetyOverride: null,
};

function round(val, dec = 2) {
  if (val === null || val === undefined || !isFinite(val)) return 0;
  const f = Math.pow(10, dec);
  return Math.round(val * f) / f;
}

function parseBool(raw, fallback) {
  if (raw === undefined || raw === null || raw === '') return fallback;
  return raw === '1' || raw === 'true' || raw === true;
}

function parseNum(raw, fallback, min = -Infinity, max = Infinity) {
  if (raw === undefined || raw === null || raw === '') return fallback;
  const n = Number(raw);
  if (!isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

function getConfig() {
  const s = db.getVictronSettings();
  return {
    enabled: parseBool(s.opt_enabled, DEFAULT_CONFIG.enabled),
    allowGridFeedIn: parseBool(s.opt_allow_feed_in, DEFAULT_CONFIG.allowGridFeedIn),
    preferNightCharging: parseBool(s.opt_prefer_night_charging, DEFAULT_CONFIG.preferNightCharging),
    minSocPct: parseNum(s.opt_min_soc_pct, DEFAULT_CONFIG.minSocPct, 5, 80),
    targetChargeSocPct: parseNum(s.opt_target_charge_soc_pct, DEFAULT_CONFIG.targetChargeSocPct, 30, 100),
    autoBalanceEnabled: parseBool(s.opt_auto_balance_enabled, DEFAULT_CONFIG.autoBalanceEnabled),
    autoBalanceIntervalDays: parseNum(s.opt_auto_balance_interval_days, DEFAULT_CONFIG.autoBalanceIntervalDays, 3, 60),
    maxChargePowerW: parseNum(s.opt_max_charge_w, DEFAULT_CONFIG.maxChargePowerW, 500, 15000),
    maxDischargePowerW: parseNum(s.opt_max_discharge_w, DEFAULT_CONFIG.maxDischargePowerW, 500, 15000),
    maxFeedInPowerW: parseNum(s.opt_max_feed_in_w, DEFAULT_CONFIG.maxFeedInPowerW, 0, 15000),
    roundTripEfficiency: parseNum(s.opt_round_trip_eff, DEFAULT_CONFIG.roundTripEfficiency, 0.7, 0.98),
    batteryWearCentsKwh: parseNum(s.opt_battery_wear_cents, DEFAULT_CONFIG.batteryWearCentsKwh, 0, 15),
    sellFeeCentsKwh: parseNum(s.opt_sell_fee_cents, DEFAULT_CONFIG.sellFeeCentsKwh, 0, 5),
    minDischargeSpotCents: parseNum(s.opt_min_discharge_spot_cents, DEFAULT_CONFIG.minDischargeSpotCents, 0, 100),
    minFeedInSpotCents: parseNum(s.opt_min_feed_in_spot_cents, DEFAULT_CONFIG.minFeedInSpotCents, 0, 100),
    nightStartHour: parseNum(s.opt_night_start_hour, DEFAULT_CONFIG.nightStartHour, 0, 23),
    nightEndHour: parseNum(s.opt_night_end_hour, DEFAULT_CONFIG.nightEndHour, 0, 23),
    baseHouseLoadKw: parseNum(s.opt_base_load_kw, DEFAULT_CONFIG.baseHouseLoadKw, 0.1, 5.0),
    gridSetpointW: parseNum(s.opt_grid_setpoint_w, DEFAULT_CONFIG.gridSetpointW, 0, 500),
  };
}

function isNightHour(hour, startH = 22, endH = 7) {
  if (startH > endH) return hour >= startH || hour < endH;
  return hour >= startH && hour < endH;
}

/**
 * Estimate hourly house electric consumption (kW) from outdoor temperature + diurnal household curve.
 * Matches Kotiäly's VILP heat-loss & COP curve used across the dashboard.
 */
function estimateHouseLoadKw(outdoorTempC, hour, baseHouseLoadKw) {
  // Diurnal multiplier for household appliances (lights, cooking, electronics)
  let diurnalFactor = 1.0;
  if (hour >= 0 && hour < 6) diurnalFactor = 0.65;
  else if (hour >= 7 && hour < 10) diurnalFactor = 1.25;
  else if (hour >= 16 && hour < 21) diurnalFactor = 1.45;
  else if (hour >= 22) diurnalFactor = 0.85;

  const baseKw = baseHouseLoadKw * diurnalFactor;

  // VILP heating + DHW electrical demand estimation
  let heatingKw = 0;
  if (outdoorTempC !== null && outdoorTempC !== undefined && isFinite(outdoorTempC)) {
    const heatDemandKw = Math.max(0, (17 - outdoorTempC) * 0.214);
    const estCop = Math.max(1.5, Math.min(4.6, 2.8 + outdoorTempC * 0.08));
    heatingKw = heatDemandKw / estCop;
  } else {
    heatingKw = 0.8; // Conservative fallback if weather forecast missing
  }

  // DHW average ~0.15 kW (mostly heated during cheap hours by APC, gentle background average)
  const dhwKw = 0.12;
  return round(Math.max(0.25, baseKw + heatingKw + dhwKw), 2);
}

/**
 * Compute full buying cost (snt/kWh) and selling revenue (snt/kWh) for a given timestamp & VAT-0 spot price (snt/kWh).
 */
function computeTariffPrices(spotVat0Cents, timestampMs, costSettings, optCfg) {
  const vatMult = 1 + (Number(costSettings.vat_percent) || 25.5) / 100;
  const marginCents = Number(costSettings.margin_cents_kwh ?? 0.286);
  const hour = new Date(timestampMs).getHours();
  const night = isNightHour(hour, optCfg.nightStartHour, optCfg.nightEndHour);

  let transferCents;
  if (costSettings.transfer_mode === 'day_night') {
    transferCents = night
      ? Number(costSettings.transfer_night_cents_kwh ?? 3.12)
      : Number(costSettings.transfer_day_cents_kwh ?? 5.11);
  } else {
    transferCents = Number(costSettings.transfer_cents_kwh ?? 4.5);
  }

  // Finnish retail buying price: VAT-inc spot + retailer margin + grid transfer
  const spotWithVatCents = spotVat0Cents * vatMult;
  const buyPriceCents = spotWithVatCents + marginCents + transferCents;

  // Finnish microproduction selling revenue: VAT 0% spot - seller fee
  const sellPriceCents = spotVat0Cents - optCfg.sellFeeCentsKwh;

  return {
    hour,
    isNight: night,
    spotVat0Cents: round(spotVat0Cents, 2),
    spotWithVatCents: round(spotWithVatCents, 2),
    transferCents: round(transferCents, 2),
    buyPriceCents: round(buyPriceCents, 2),
    sellPriceCents: round(sellPriceCents, 2),
  };
}

/**
 * Determine effective hardware power caps from live Victron telemetry + user optimizer config.
 */
function getEffectiveHardwareLimits(victronStatus, cfg) {
  const capacityKwh = victronStatus?.battery?.estimatedCapacityKwh || 32.2;
  const currentSoc = victronStatus?.battery?.soc ?? 50;

  const inv = victronStatus?.inverter;
  const phases = inv?.phases || 1;
  const currentLimitA = inv?.currentLimitA || null;
  const nominalW = inv?.nominalPowerW || null;

  // Respect live AC-in current limit (e.g. 10A 1-phase test setup ~2100 W -> scales automatically when 3-phase / higher A tomorrow)
  let hwChargeCapW = cfg.maxChargePowerW;
  let hwChargeCapReason = null;
  if (currentLimitA !== null && currentLimitA > 0) {
    const acInCapW = Math.round(currentLimitA * 230 * phases * 0.9);
    if (acInCapW < hwChargeCapW) {
      hwChargeCapW = Math.max(500, acInCapW);
      hwChargeCapReason = `AC-in virtaraja ${currentLimitA} A (${phases}-vaihe, ~${(hwChargeCapW / 1000).toFixed(1)} kW)`;
    }
  }

  // Respect single-phase 16A grid meter export limit (Caruna/Herrfors: max 16A exported to meter on L1).
  // House L1 load can still be fed on top of the 15.5A meter budget!
  let hwDischargeCapW = cfg.maxDischargePowerW;
  if (nominalW !== null && nominalW > 0 && nominalW * phases < hwDischargeCapW) {
    hwDischargeCapW = Math.round(nominalW * phases);
  }
  if (phases === 1 && victronStatus?.connected) {
    const l1Voltage = victronStatus?.grid?.l1?.voltage || 230;
    const l1HouseLoadW = Math.max(0, victronStatus?.system?.acConsumptionL1 || 0);
    const maxMeterExportW = Math.round(15.5 * l1Voltage); // 15.5 A margin under 16 A grid meter limit
    const safeL1DischargeW = Math.max(500, Math.round(l1HouseLoadW + maxMeterExportW));
    if (safeL1DischargeW < hwDischargeCapW) {
      hwDischargeCapW = safeL1DischargeW;
    }
  }

  const hwFeedInCapW = Math.min(cfg.maxFeedInPowerW, hwDischargeCapW);

  return {
    capacityKwh,
    currentSoc,
    phases,
    currentLimitA,
    effectiveMaxChargeW: hwChargeCapW,
    effectiveMaxDischargeW: hwDischargeCapW,
    effectiveMaxFeedInW: hwFeedInCapW,
    hwChargeCapReason,
  };
}

/**
 * Build Venus OS register payload for a given optimizer action.
 *
 * IMPORTANT (3-phase Finnish net metering with 1-phase MultiPlus-II on L1):
 *  - Always keep Hub4Mode=1 + BatteryLife/State=10 ("Optimized without BatteryLife") so Victron's
 *    lead-acid BatteryLife algorithm never ratchets SocLimit up to 80% and blocks discharging.
 *  - In SELF_CONSUME mode, keep PreventFeedback=0 and MaxFeedInPower=effectiveMaxFeedInW (e.g. 3680W)
 *    with positive AcPowerSetPoint (+50W): this lets L1 push negative power to offset L2+L3 house
 *    consumption while keeping the 3-phase grid meter sum at +50W (zero net export to the utility!).
 */
function buildEssPayloadForAction(action, powerW, cfg, hw) {
  const minSoc = Math.round(cfg.minSocPct);
  const targetSoc = Math.round(cfg.targetChargeSocPct);
  const gridSp = Math.round(cfg.gridSetpointW);
  const safeFeedInCapW = Math.round(hw.effectiveMaxFeedInW);

  switch (action) {
    case 'CHARGE':
      return {
        hub4Mode: 1,
        // State 9 = "Keep batteries charged": forces clean grid charging all the way to targetSoc (95% / 100%)
        // without ESS Optimized's built-in 4-5% MinSoC hysteresis (which otherwise stalls at ~91% for 95% target).
        // Kotiäly's SoC cutoff immediately returns to State 10 (HOLD) once targetSoc is reached.
        batteryLifeState: 9,
        minSocLimit: targetSoc,
        maxChargePower: Math.round(hw.effectiveMaxChargeW),
        maxDischargePower: 0,
        maxFeedInPower: safeFeedInCapW,
        preventFeedback: 0,
        acPowerSetPoint: gridSp,
      };
    case 'FEED_IN': {
      const exportW = Math.round(Math.min(powerW || hw.effectiveMaxFeedInW, hw.effectiveMaxFeedInW));
      return {
        hub4Mode: 1,
        batteryLifeState: 10,
        minSocLimit: minSoc,
        maxChargePower: 0,
        maxDischargePower: Math.round(hw.effectiveMaxDischargeW),
        maxFeedInPower: exportW,
        preventFeedback: 0,
        acPowerSetPoint: -Math.abs(exportW),
      };
    }
    case 'SELF_CONSUME':
      return {
        hub4Mode: 1,
        batteryLifeState: 10,
        minSocLimit: minSoc,
        maxChargePower: 0,
        maxDischargePower: Math.round(hw.effectiveMaxDischargeW),
        maxFeedInPower: safeFeedInCapW,
        preventFeedback: 0,
        acPowerSetPoint: gridSp,
      };
    case 'HOLD':
    default:
      return {
        hub4Mode: 1,
        batteryLifeState: 10,
        minSocLimit: minSoc,
        maxChargePower: 0,
        maxDischargePower: 0,
        maxFeedInPower: safeFeedInCapW,
        preventFeedback: 0,
        acPowerSetPoint: gridSp,
      };
  }
}

/**
 * Core Backward Dynamic Programming (Bellman) ESS Optimizer.
 * Minimizes total net electricity cost (buy cost - feed-in revenue + battery wear) over all available forecast hours.
 */
function computePlan() {
  const cfg = getConfig();
  const costSettings = db.getCostSettings();
  const victronStatus = victronClient.getStatus();
  const hw = getEffectiveHardwareLimits(victronStatus, cfg);

  const now = Date.now();
  const currentQuarterStart = Math.floor(now / 900000) * 900000;
  const currentHourStart = Math.floor(now / 3600000) * 3600000;
  const horizonEnd = currentHourStart + 48 * 3600000;

  // Fetch Nord Pool 15-min spot prices, weather forecast & optional VRM ML forecast
  const rawPrices = nordpoolClient.getPrices(currentQuarterStart, horizonEnd);
  const weatherRows = weatherClient.getForecast(currentHourStart - 3600000, horizonEnd + 3600000);
  const currentQuarter = nordpoolClient.getCurrentPrice();
  const vrmFc = victronVrmClient.getHourlyForecastForOptimizer();
  let vrmBlendedHours = 0;

  // Map weather forecast by hour start timestamp
  const weatherByHour = new Map();
  for (const w of weatherRows) {
    const hKey = Math.floor(w.time / 3600000) * 3600000;
    if (!weatherByHour.has(hKey)) {
      weatherByHour.set(hKey, w);
    }
  }

  // Build native 15-min (or hourly if 1h source) planning slots from official Nord Pool records
  const rawSlotsMap = new Map();
  for (const p of rawPrices) {
    if (p.end_time <= now) continue;
    if (!rawSlotsMap.has(p.start_time)) {
      rawSlotsMap.set(p.start_time, {
        startTime: p.start_time,
        endTime: p.end_time,
        spotVat0Cents: p.price / 10, // EUR/MWh -> snt/kWh (VAT 0%)
        isForecast: false,
      });
    }
  }

  const rawSlots = Array.from(rawSlotsMap.values()).sort((a, b) => a.startTime - b.startTime);

  // Check if tomorrow's Nord Pool prices are already published
  const tomorrowMidnight = new Date();
  tomorrowMidnight.setHours(24, 0, 0, 0);
  const hasTomorrowPrices = rawSlots.some((s) => s.startTime >= tomorrowMidnight.getTime() + 6 * 3600000);

  // Extend horizon up to 48h using our self-learning 5-region FI wind-price forecast (1h slots) beyond published Nord Pool hours
  let windForecastHours = 0;
  if (rawSlots.length > 0) {
    const lastOfficialEnd = rawSlots[rawSlots.length - 1].endTime;
    const cachedWind = windPriceForecast.getCachedHourly();
    for (const wf of cachedWind) {
      const hKey = Math.floor(wf.time / 3600000) * 3600000;
      if (hKey >= lastOfficialEnd && hKey < horizonEnd && !rawSlotsMap.has(hKey) && typeof wf.forecastCents === 'number') {
        rawSlots.push({
          startTime: hKey,
          endTime: hKey + 3600000,
          spotVat0Cents: wf.forecastCents / 1.255, // VAT-inc -> VAT 0%
          isForecast: true,
        });
        windForecastHours++;
      }
    }
    if (windForecastHours > 0) {
      rawSlots.sort((a, b) => a.startTime - b.startTime);
    }
  }
  const autoBalance = getAutoBalanceStatus(cfg, victronStatus, now);
  const emergencyLock = getEmergencyLock();

  if (rawSlots.length === 0) {
    const fallbackDirective = {
      action: 'HOLD',
      actionLabel: ACTION_META.HOLD.label,
      plannedPowerW: 0,
      reason: emergencyLock.active
        ? `🚨 HÄTÄSAMMUTUS AKTIIVINEN: ${emergencyLock.reason}`
        : 'Nord Pool -pörssisähköhintoja ei ole vielä saatavilla — odotetaan hintadataa.',
      safetyOverride: emergencyLock.active ? emergencyLock.reason : null,
      essPayload: buildEssPayloadForAction('HOLD', 0, cfg, hw),
      spotVat0Cents: null,
      buyPriceCents: null,
      sellPriceCents: null,
    };
    const emptyPlan = {
      computedAt: now,
      config: cfg,
      hardware: hw,
      autoBalance,
      emergencyLock,
      horizonHours: 0,
      hasTomorrowPrices: false,
      currentQuarterSpotVat0Cents: currentQuarter ? round(currentQuarter.price / 10, 2) : null,
      currentDirective: fallbackDirective,
      execution: lastExecution,
      summary: {
        totalChargeKwh: 0,
        totalSelfConsumeKwh: 0,
        totalFeedInKwh: 0,
        avgChargeBuyPriceCents: null,
        avgFeedInSellPriceCents: null,
        avgSelfConsumeSavedCents: null,
        baselineCostEur: 0,
        optimizedCostEur: 0,
        estimatedNetSavingsEur: 0,
        estimatedFeedInRevenueEur: 0,
        nextChargeWindow: null,
        nextFeedInWindow: null,
        breakevenFeedInSpotCents: null,
        avgOutdoorTempC: null,
        totalForecastLoadKwh: 0,
      },
      slots: [],
    };
    lastPlan = emptyPlan;
    return emptyPlan;
  }

  // Build 15-min (official Nord Pool) + 1h (wind-forecast lookahead) DP slot inputs
  const slotsInput = rawSlots.map((rs, idx) => {
    const sTs = rs.startTime;
    const eTs = rs.endTime;
    const hTs = Math.floor(sTs / 3600000) * 3600000;
    const isForecast = rs.isForecast;
    const spotVat0Cents = rs.spotVat0Cents;

    const tariff = computeTariffPrices(spotVat0Cents, sTs, costSettings, cfg);

    // Closest weather hour
    let weather = weatherByHour.get(hTs);
    if (!weather) {
      let bestDiff = Infinity;
      for (const w of weatherRows) {
        const diff = Math.abs(w.time - hTs);
        if (diff < bestDiff && diff <= 4 * 3600000) {
          bestDiff = diff;
          weather = w;
        }
      }
    }
    const outdoorTempC = weather ? round(weather.temperature, 1) : null;
    let estimatedLoadKw = estimateHouseLoadKw(outdoorTempC, tariff.hour, cfg.baseHouseLoadKw);

    // Blend Victron VRM ML consumption forecast when available & calibrated (>= 6 kWh/day)
    const vrmEntry = vrmFc.map.get(hTs);
    if (vrmFc.isUsable && vrmEntry && vrmEntry.consumptionKw > 0.1) {
      estimatedLoadKw = round(vrmEntry.consumptionKw * 0.55 + estimatedLoadKw * 0.45, 2);
      vrmBlendedHours++;
    }
    if (vrmFc.hasSolar && vrmEntry && vrmEntry.solarKw > 0) {
      estimatedLoadKw = round(Math.max(0, estimatedLoadKw - vrmEntry.solarKw), 2);
    }

    // Gently blend live measured consumption into the current active slot (idx === 0)
    if (idx === 0 && victronStatus?.connected && victronStatus.system?.acConsumptionPower > 50) {
      const liveKw = victronStatus.system.acConsumptionPower / 1000;
      estimatedLoadKw = round(liveKw * 0.6 + estimatedLoadKw * 0.4, 2);
    }

    const fullDurH = Math.max(0.25, (eTs - sTs) / 3600000);
    const remainingHours =
      idx === 0
        ? Math.max(0.05, Math.min(fullDurH, (eTs - now) / 3600000))
        : fullDurH;

    return {
      startTime: sTs,
      endTime: eTs,
      isCurrent: idx === 0,
      isForecast,
      ...tariff,
      outdoorTempC,
      weatherSymbol: weather?.symbol || null,
      estimatedLoadKw,
      fullDurationHours: round(fullDurH, 3),
      durationHours: round(remainingHours, 3),
    };
  });

  // ── Backward Dynamic Programming (Bellman) ──────────────────────────────────
  const T = slotsInput.length;
  const capacityKwh = Math.max(5, hw.capacityKwh);
  const effectiveTargetSoc = autoBalance.due ? 100 : cfg.targetChargeSocPct;

  // Storm Watch: inspect next 24h MET Norway 10m wind forecast (sustained >= 13.0 m/s ≈ 20+ m/s gusts inland)
  const STORM_WIND_THRESHOLD_MS = 13.0;
  const STORM_RESERVE_SOC_PCT = 75;
  let peakWind24hMs = 0;
  let peakWind24hTime = null;
  for (const w of weatherRows) {
    if (w.time >= now && w.time <= now + 24 * 3600000 && w.wind_speed != null && isFinite(w.wind_speed)) {
      if (w.wind_speed > peakWind24hMs) {
        peakWind24hMs = w.wind_speed;
        peakWind24hTime = w.time;
      }
    }
  }
  const stormWatch = {
    enabled: true,
    active: peakWind24hMs >= STORM_WIND_THRESHOLD_MS,
    thresholdMs: STORM_WIND_THRESHOLD_MS,
    peakWindMs: round(peakWind24hMs, 1),
    peakTime: peakWind24hTime,
    reserveSocPct: STORM_RESERVE_SOC_PCT,
  };

  const baseMinSoc = stormWatch.active ? Math.max(cfg.minSocPct, STORM_RESERVE_SOC_PCT) : cfg.minSocPct;
  const minSoc = Math.min(baseMinSoc, effectiveTargetSoc - 5);
  const maxSoc = Math.max(effectiveTargetSoc, minSoc + 5);

  // Discretize SoC in 1% steps (e.g., 15%..95% -> 81 states, ~0.32 kWh precision on 32.2 kWh bank)
  const SOC_STEP = 1;
  const socGrid = [];
  for (let s = minSoc; s <= maxSoc; s += SOC_STEP) {
    socGrid.push(s);
  }
  if (socGrid[socGrid.length - 1] < maxSoc) {
    socGrid.push(maxSoc);
  }
  const S = socGrid.length;
  const kwhPerSocPct = capacityKwh / 100;
  const halfStepAcKwh = kwhPerSocPct * SOC_STEP * 0.55;

  const etaCh = Math.sqrt(cfg.roundTripEfficiency);
  const etaDis = Math.sqrt(cfg.roundTripEfficiency);
  const halfWear = cfg.batteryWearCentsKwh / 2;
  const maxChargeKw = hw.effectiveMaxChargeW / 1000;
  // Account for sustained multi-hour MultiPlus-II charger thermal derating (~3.15 kW DC/phase on 48/5000/70)
  // so Bellman allocates enough cheap night hours to actually reach targetSoc before 07:00
  const sustainedMaxChargeDcKw = Math.min(maxChargeKw * 0.89, 3.15 * hw.phases);
  const maxDischargeKw = hw.effectiveMaxDischargeW / 1000;
  const maxFeedInKw = hw.effectiveMaxFeedInW / 1000;
  const nightBonusCents = cfg.preferNightCharging ? 0.35 : 0;

  // Estimate replacement value of stored energy at the end of the horizon (terminal condition).
  // Weight by slot durationHours so 15-min official slots and 1-hour wind forecast slots contribute equally per hour.
  const totalHorizonH = slotsInput.reduce((acc, s) => acc + (s.fullDurationHours || s.durationHours || 0.25), 0);
  const cheapTargetH = Math.max(1, totalHorizonH * 0.25);
  const sortedByBuy = [...slotsInput].sort((a, b) => a.buyPriceCents - b.buyPriceCents);
  let cheapAccH = 0;
  let cheapWeightedSum = 0;
  for (const s of sortedByBuy) {
    const dur = s.fullDurationHours || s.durationHours || 0.25;
    const take = Math.min(dur, cheapTargetH - cheapAccH);
    if (take <= 0) break;
    cheapWeightedSum += s.buyPriceCents * take;
    cheapAccH += take;
  }
  const avgCheapBuyCents = cheapAccH > 0 ? cheapWeightedSum / cheapAccH : sortedByBuy[0].buyPriceCents;
  let terminalEnergyValueCents = avgCheapBuyCents / etaCh + halfWear;

  if (!hasTomorrowPrices) {
    let referenceDcCostCents = null;
    try {
      // 1. Prefer actual measured DC unit cost of energy currently stored in battery
      const recentProfits = db.getVictronDailyProfits ? db.getVictronDailyProfits(3) : [];
      for (const row of recentProfits) {
        if (row.inv_avg_cents_kwh != null && row.inv_avg_cents_kwh > 0) {
          referenceDcCostCents = Number(row.inv_avg_cents_kwh);
          break;
        }
      }
      // 2. Fallback: prior night's Nord Pool buy tariff (22:00..07:00 before current hour)
      if (referenceDcCostCents === null) {
        const pastPrices = nordpoolClient.getPrices(currentHourStart - 12 * 3600000, currentHourStart);
        const pastNight = pastPrices.filter((p) => isNightHour(new Date(p.start_time).getHours(), cfg));
        if (pastNight.length > 0) {
          const avgPastNightBuy =
            pastNight.reduce((acc, p) => acc + computeTariffPrices(p.price / 10, p.start_time, costSettings, cfg).buyPriceCents, 0) /
            pastNight.length;
          referenceDcCostCents = avgPastNightBuy / etaCh;
        }
      }
    } catch {
      // ignore fallback errors
    }
    if (referenceDcCostCents !== null && isFinite(referenceDcCostCents)) {
      // Add +2.5 snt/kWh option-value uncertainty buffer while tomorrow's night prices are still unknown
      // (before ~14:00), capped strictly below horizon charge cost so it preserves existing charge
      // during cheap/flat mornings without ever triggering speculative charging.
      const UNKNOWN_TOMORROW_OPTION_BUFFER_CENTS = 2.5;
      const noSpeculativeChargeCap = avgCheapBuyCents / etaCh - 0.2;
      const bufferedRefVal = referenceDcCostCents + halfWear + UNKNOWN_TOMORROW_OPTION_BUFFER_CENTS;
      terminalEnergyValueCents = Math.min(terminalEnergyValueCents, noSpeculativeChargeCap, bufferedRefVal);
    }
  }

  // True 2D Backward DP: state = (socIdx, prevActIdx)
  // Using exact 2D state eliminates 1D switch-penalty domino-backpropagation (where a 1D heuristic
  // artificially subsidizes starting CHARGE earlier in expensive slots), while preserving true
  // anti-chatter hysteresis against splitting a block into tiny 15-min fragments.
  const ACT_HOLD = 0;
  const ACT_CHARGE = 1;
  const ACT_SELF = 2;
  const ACT_FEED = 3;
  const A = 4;
  const ACT_TO_IDX = { HOLD: ACT_HOLD, CHARGE: ACT_CHARGE, SELF_CONSUME: ACT_SELF, FEED_IN: ACT_FEED };

  // dp[t][i * A + prevAct] = minimum net cost (cents) from slot t to T starting at socGrid[i] with incoming action prevAct
  const dp = Array.from({ length: T + 1 }, () => new Float64Array(S * A).fill(Infinity));
  const choice = Array.from({ length: T }, () => new Array(S * A).fill(null));

  // Base case at t = T: reward remaining stored energy above minSoc
  for (let i = 0; i < S; i++) {
    const storedAboveMinKwh = (socGrid[i] - minSoc) * kwhPerSocPct;
    const termVal = -storedAboveMinKwh * terminalEnergyValueCents;
    const base = i * A;
    for (let a = 0; a < A; a++) {
      dp[T][base + a] = termVal;
    }
  }

  // Uniform mode-switching hysteresis across ALL slots (15m official AND 1h forecast) so 1h forecast
  // slots never gain an artificial advantage over cheaper 15m official Nord Pool slots.
  const prevLiveAction = lastPlan?.currentDirective?.action || null;
  const SWITCH_PENALTY_CENTS = 1.2;
  // Uncertainty margin for speculative wind-forecast slots vs confirmed Nord Pool prices:
  // Never defer a guaranteed official discharge to an uncertain forecast day for < 1.2 snt/kWh,
  // and prefer confirmed official night charging over an uncertain forecast night by 0.6 snt/kWh.
  const FORECAST_DISCHARGE_DISCOUNT_CENTS = 1.2;
  const FORECAST_CHARGE_PENALTY_CENTS = 0.6;

  // Backward induction: t = T - 1 down to 0
  for (let t = T - 1; t >= 0; t--) {
    const slot = slotsInput[t];
    // Use fullDurationHours (0.25h for 15m slot) for DP feasibility & cost so slot 0 doesn't
    // artificially cut off charging during the last 5 minutes (:10-:15) when 1% SoC > remaining time.
    const slotHours = slot.fullDurationHours || slot.durationHours || 1.0;
    const loadKwh = slot.estimatedLoadKw * slotHours;
    const slotMaxChargeDcKwh = sustainedMaxChargeDcKw * slotHours;
    const slotMaxChargeAcKwh = maxChargeKw * 1.15 * slotHours;
    const slotMaxDischargeKwh = maxDischargeKw * slotHours;
    const slotMaxFeedInKwh = maxFeedInKw * slotHours;
    const buyC = slot.buyPriceCents;
    const sellC = slot.sellPriceCents;
    const canFeedIn =
      cfg.allowGridFeedIn &&
      maxFeedInKw >= 0.2 &&
      slot.spotVat0Cents >= cfg.minFeedInSpotCents &&
      sellC > 0;
    const canSelfConsume = slot.spotWithVatCents >= cfg.minDischargeSpotCents;

    // Subtle preference for charging during night window + uncertainty penalty for speculative forecast slots
    const chargeEffectiveBuyC =
      (slot.isNight ? buyC - nightBonusCents : buyC) + (slot.isForecast ? FORECAST_CHARGE_PENALTY_CENTS : 0);
    const dischargeForecastDiscountC = slot.isForecast ? FORECAST_DISCHARGE_DISCOUNT_CENTS : 0;
    const dpNext = dp[t + 1];
    const dpCurr = dp[t];
    const choiceCurr = choice[t];

    for (let i = 0; i < S; i++) {
      const socStart = socGrid[i];

      // Find the best transition for each of the 4 action types independently of prevAct (O(S) per i)
      const bestCostByAct = [Infinity, Infinity, Infinity, Infinity];
      const bestMoveByAct = [null, null, null, null];

      for (let j = 0; j < S; j++) {
        const socEnd = socGrid[j];
        const deltaSoc = socEnd - socStart;
        const deltaBattKwh = deltaSoc * kwhPerSocPct; // >0 charging, <0 discharging
        const nextBase = j * A;

        if (deltaSoc === 0) {
          // Action: HOLD (house runs from grid, battery rests)
          const realStepCost = loadKwh * buyC;
          const total = realStepCost + dpNext[nextBase + ACT_HOLD];
          if (total < bestCostByAct[ACT_HOLD]) {
            bestCostByAct[ACT_HOLD] = total;
            bestMoveByAct[ACT_HOLD] = {
              nextIdx: j,
              actIdx: ACT_HOLD,
              action: 'HOLD',
              battDeltaKwh: 0,
              gridChargeKwh: 0,
              selfConsumeKwh: 0,
              feedInKwh: 0,
              plannedPowerW: 0,
              realCostCents: realStepCost,
            };
          }
        } else if (deltaSoc > 0) {
          // Action: CHARGE from grid (bounded by realistic sustained multi-hour DC charge rate × slot hours)
          if (deltaBattKwh > slotMaxChargeDcKwh + 0.05) continue;
          const chargeAcKwh = deltaBattKwh / etaCh;
          if (chargeAcKwh > slotMaxChargeAcKwh + 0.05) continue;

          const optStepCost = loadKwh * buyC + chargeAcKwh * chargeEffectiveBuyC + deltaBattKwh * halfWear;
          const realStepCost = (loadKwh + chargeAcKwh) * buyC;
          const total = optStepCost + dpNext[nextBase + ACT_CHARGE];
          if (total < bestCostByAct[ACT_CHARGE]) {
            bestCostByAct[ACT_CHARGE] = total;
            bestMoveByAct[ACT_CHARGE] = {
              nextIdx: j,
              actIdx: ACT_CHARGE,
              action: 'CHARGE',
              battDeltaKwh: deltaBattKwh,
              gridChargeKwh: chargeAcKwh,
              selfConsumeKwh: 0,
              feedInKwh: 0,
              plannedPowerW: Math.round(Math.min(hw.effectiveMaxChargeW, (chargeAcKwh / slotHours) * 1000)),
              realCostCents: realStepCost,
            };
          }
        } else {
          // deltaSoc < 0 -> Discharging battery (SELF_CONSUME and/or FEED_IN)
          const dischargedBattKwh = -deltaBattKwh;
          const acOutputKwh = dischargedBattKwh * etaDis;
          if (acOutputKwh > slotMaxDischargeKwh + 0.05) continue;

          const selfConsumeKwh = Math.min(loadKwh, acOutputKwh);
          const remainingLoadKwh = Math.max(0, loadKwh - selfConsumeKwh);
          const exportKwh = Math.max(0, acOutputKwh - selfConsumeKwh);

          if (exportKwh >= Math.max(halfStepAcKwh, 0.5 * slotHours)) {
            // Action: FEED_IN (covers house load + exports >= 0.5 kWh/h surplus to grid)
            if (!canFeedIn) continue;
            if (exportKwh > slotMaxFeedInKwh + 0.05) continue;

            const realStepCost = remainingLoadKwh * buyC - exportKwh * sellC;
            const optStepCost = realStepCost + dischargedBattKwh * halfWear + acOutputKwh * dischargeForecastDiscountC;
            const total = optStepCost + dpNext[nextBase + ACT_FEED];
            if (total < bestCostByAct[ACT_FEED]) {
              bestCostByAct[ACT_FEED] = total;
              bestMoveByAct[ACT_FEED] = {
                nextIdx: j,
                actIdx: ACT_FEED,
                action: 'FEED_IN',
                battDeltaKwh: deltaBattKwh,
                gridChargeKwh: 0,
                selfConsumeKwh,
                feedInKwh: exportKwh,
                plannedPowerW: Math.round(Math.min(hw.effectiveMaxFeedInW, (exportKwh / slotHours) * 1000)),
                realCostCents: realStepCost,
              };
            }
          } else {
            // Action: SELF_CONSUME (covers house load only, zero grid export)
            if (!canSelfConsume) continue;
            if (selfConsumeKwh < 0.15 * slotHours) continue;
            const realStepCost = remainingLoadKwh * buyC;
            const optStepCost = realStepCost + dischargedBattKwh * halfWear + selfConsumeKwh * dischargeForecastDiscountC;
            const total = optStepCost + dpNext[nextBase + ACT_SELF];
            if (total < bestCostByAct[ACT_SELF]) {
              bestCostByAct[ACT_SELF] = total;
              bestMoveByAct[ACT_SELF] = {
                nextIdx: j,
                actIdx: ACT_SELF,
                action: 'SELF_CONSUME',
                battDeltaKwh: deltaBattKwh,
                gridChargeKwh: 0,
                selfConsumeKwh,
                feedInKwh: 0,
                plannedPowerW: Math.round(Math.min(hw.effectiveMaxDischargeW, (selfConsumeKwh / slotHours) * 1000)),
                realCostCents: realStepCost,
              };
            }
          }
        }
      }

      // Combine with exact incoming-action switch penalty for each prevAct in [0..3]
      const currBase = i * A;
      for (let prevAct = 0; prevAct < A; prevAct++) {
        let bestTotal = Infinity;
        let bestMove = null;
        for (let actIdx = 0; actIdx < A; actIdx++) {
          const c = bestCostByAct[actIdx];
          if (c === Infinity) continue;
          const total = c + (actIdx !== prevAct ? SWITCH_PENALTY_CENTS : 0);
          if (total < bestTotal) {
            bestTotal = total;
            bestMove = bestMoveByAct[actIdx];
          }
        }
        dpCurr[currBase + prevAct] = bestTotal;
        choiceCurr[currBase + prevAct] = bestMove;
      }
    }
  }

  // Forward pass from closest SoC state to live battery SoC
  const clampedStartSoc = Math.max(minSoc, Math.min(maxSoc, hw.currentSoc));
  let curIdx = 0;
  let minDiff = Infinity;
  for (let i = 0; i < S; i++) {
    const d = Math.abs(socGrid[i] - clampedStartSoc);
    if (d < minDiff) {
      minDiff = d;
      curIdx = i;
    }
  }
  let curActIdx = prevLiveAction && ACT_TO_IDX[prevLiveAction] !== undefined ? ACT_TO_IDX[prevLiveAction] : ACT_HOLD;

  let totalChargeKwh = 0;
  let totalSelfConsumeKwh = 0;
  let totalFeedInKwh = 0;
  let weightedChargePriceSum = 0;
  let weightedFeedInPriceSum = 0;
  let weightedSelfConsumePriceSum = 0;
  let baselineCostCents = 0;
  let optimizedCostCents = 0;
  let totalFeedInRevenueCents = 0;
  let totalLoadKwh = 0;
  let tempSum = 0;
  let tempCount = 0;

  const planSlots = [];
  for (let t = 0; t < T; t++) {
    const slot = slotsInput[t];
    const move = choice[t][curIdx * A + curActIdx] || {
      nextIdx: curIdx,
      actIdx: ACT_HOLD,
      action: 'HOLD',
      battDeltaKwh: 0,
      gridChargeKwh: 0,
      selfConsumeKwh: 0,
      feedInKwh: 0,
      plannedPowerW: 0,
      realCostCents: slot.estimatedLoadKw * (slot.fullDurationHours || slot.durationHours || 1.0) * slot.buyPriceCents,
    };

    const socStart = t === 0 ? round(hw.currentSoc, 1) : socGrid[curIdx];
    const socEnd = socGrid[move.nextIdx];
    const slotDurH = slot.fullDurationHours || slot.durationHours || 1.0;
    const baseSlotCostCents = slot.estimatedLoadKw * slotDurH * slot.buyPriceCents;

    baselineCostCents += baseSlotCostCents;
    optimizedCostCents += move.realCostCents;
    totalLoadKwh += slot.estimatedLoadKw * slotDurH;
    if (slot.outdoorTempC !== null) {
      tempSum += slot.outdoorTempC;
      tempCount++;
    }

    if (move.gridChargeKwh > 0) {
      totalChargeKwh += move.gridChargeKwh;
      weightedChargePriceSum += move.gridChargeKwh * slot.buyPriceCents;
    }
    if (move.selfConsumeKwh > 0) {
      totalSelfConsumeKwh += move.selfConsumeKwh;
      weightedSelfConsumePriceSum += move.selfConsumeKwh * slot.buyPriceCents;
    }
    if (move.feedInKwh > 0) {
      totalFeedInKwh += move.feedInKwh;
      weightedFeedInPriceSum += move.feedInKwh * slot.sellPriceCents;
      totalFeedInRevenueCents += move.feedInKwh * slot.sellPriceCents;
    }

    // Clear Finnish explanation per slot
    let reason = '';
    if (move.action === 'CHARGE') {
      reason = slot.isNight
        ? `Edullinen yötunti (osto ${slot.buyPriceCents.toFixed(1)} snt, yösiirto ${slot.transferCents.toFixed(2)} snt) — ladataan ${round(move.gridChargeKwh, 1)} kWh`
        : `Edullinen pörssitunti (osto ${slot.buyPriceCents.toFixed(1)} snt) — hyödynnetään halpa latausikkuna (+${round(move.gridChargeKwh, 1)} kWh)`;
    } else if (move.action === 'FEED_IN') {
      reason = `Hintapiikki! Syötetään verkkoon ${round(move.feedInKwh, 1)} kWh (${slot.sellPriceCents.toFixed(1)} snt/kWh) + katetaan oma kuorma (${round(move.selfConsumeKwh, 1)} kWh)`;
    } else if (move.action === 'SELF_CONSUME') {
      reason = `Kallis ostotunti (${slot.buyPriceCents.toFixed(1)} snt/kWh) — katetaan talon kuorma akusta (${round(move.selfConsumeKwh, 1)} kWh), säästetään siirto & ALV`;
    } else {
      reason =
        socStart <= minSoc + 1
          ? `Akku alarajalla (${minSoc}%) — odotetaan edullista latausikkunaa`
          : slot.spotWithVatCents < cfg.minDischargeSpotCents
            ? `Halpa pörssisähkö (${slot.spotWithVatCents.toFixed(1)} snt sis. ALV < ${cfg.minDischargeSpotCents.toFixed(1)} snt raja) — akku levossa, säästetään syklejä`
            : `Keskitason hinta (${slot.buyPriceCents.toFixed(1)} snt/kWh) — säästetään akkua kalliimpiin tunteihin`;
    }

    planSlots.push({
      startTime: slot.startTime,
      endTime: slot.endTime,
      durationHours: slotDurH,
      durationMinutes: Math.round((slot.endTime - slot.startTime) / 60000),
      hour: slot.hour,
      isCurrent: slot.isCurrent,
      isForecast: Boolean(slot.isForecast),
      isNight: slot.isNight,
      spotVat0Cents: slot.spotVat0Cents,
      spotWithVatCents: slot.spotWithVatCents,
      transferCents: slot.transferCents,
      buyPriceCents: slot.buyPriceCents,
      sellPriceCents: slot.sellPriceCents,
      outdoorTempC: slot.outdoorTempC,
      estimatedLoadKw: slot.estimatedLoadKw,
      action: move.action,
      actionLabel: ACTION_META[move.action].label,
      actionShortLabel: ACTION_META[move.action].shortLabel,
      actionColor: ACTION_META[move.action].color,
      plannedPowerW: move.plannedPowerW,
      gridChargeKwh: round(move.gridChargeKwh, 2),
      selfConsumeKwh: round(move.selfConsumeKwh, 2),
      feedInKwh: round(move.feedInKwh, 2),
      socStart: round(socStart, 1),
      socEnd: round(socEnd, 1),
      reason: slot.isForecast ? `🔮 Tuuliennuste: ${reason}` : reason,
    });

    curIdx = move.nextIdx;
    curActIdx = move.actIdx !== undefined ? move.actIdx : ACT_HOLD;
  }

  // Adjust net savings for battery SoC delta between start and end of horizon
  const endSoc = planSlots.length > 0 ? planSlots[planSlots.length - 1].socEnd : hw.currentSoc;
  const socDeltaKwh = (endSoc - hw.currentSoc) * kwhPerSocPct;
  const endInventoryAdjustmentCents = socDeltaKwh * terminalEnergyValueCents;
  const estimatedNetSavingsEur = round(
    (baselineCostCents - optimizedCostCents + endInventoryAdjustmentCents) / 100,
    2
  );

  // Extract contiguous next charge & next feed-in windows
  const findNextWindow = (targetAction) => {
    const firstIdx = planSlots.findIndex((s) => s.action === targetAction);
    if (firstIdx === -1) return null;
    let endIdx = firstIdx;
    while (endIdx + 1 < planSlots.length && planSlots[endIdx + 1].action === targetAction) {
      endIdx++;
    }
    const slice = planSlots.slice(firstIdx, endIdx + 1);
    const totalKwh = slice.reduce(
      (acc, s) => acc + (targetAction === 'CHARGE' ? s.gridChargeKwh : s.feedInKwh),
      0
    );
    const avgPrice =
      slice.reduce((acc, s) => acc + (targetAction === 'CHARGE' ? s.buyPriceCents : s.sellPriceCents), 0) /
      slice.length;
    return {
      startTime: slice[0].startTime,
      endTime: slice[slice.length - 1].endTime,
      hours: round(slice.reduce((acc, s) => acc + (s.durationHours || 0.25), 0), 2),
      totalKwh: round(totalKwh, 1),
      avgPriceCents: round(avgPrice, 2),
    };
  };

  const avgChargeBuyPriceCents =
    totalChargeKwh > 0 ? round(weightedChargePriceSum / totalChargeKwh, 2) : null;
  const avgFeedInSellPriceCents =
    totalFeedInKwh > 0 ? round(weightedFeedInPriceSum / totalFeedInKwh, 2) : null;
  const avgSelfConsumeSavedCents =
    totalSelfConsumeKwh > 0 ? round(weightedSelfConsumePriceSum / totalSelfConsumeKwh, 2) : null;

  // Breakeven VAT-0 spot price required to profitably export charged energy to the grid
  const refChargeCost = avgChargeBuyPriceCents ?? avgCheapBuyCents;
  const breakevenFeedInSpotCents = round(
    refChargeCost / cfg.roundTripEfficiency + cfg.batteryWearCentsKwh + cfg.sellFeeCentsKwh,
    2
  );

  // Current active directive (slot 0)
  const firstSlot = planSlots[0];
  let activeAction = firstSlot.action;
  let activePowerW = firstSlot.plannedPowerW;
  let activeReason = firstSlot.reason;
  let safetyOverride = null;

  // Check for active manual quick-override (Pakota purku / Pakota lataus / Pakota lepo)
  const manualOverride = getManualOverride();
  if (manualOverride.active) {
    activeAction = manualOverride.action;
    if (activeAction === 'SELF_CONSUME') {
      activePowerW = Math.round(hw.effectiveMaxDischargeW);
    } else if (activeAction === 'CHARGE') {
      activePowerW = Math.round(hw.effectiveMaxChargeW);
    } else {
      activePowerW = 0;
    }
    const untilStr = new Date(manualOverride.until).toLocaleTimeString('fi-FI', {
      hour: '2-digit',
      minute: '2-digit',
    });
    activeReason = `Manuaalinen pikapakotus: ${ACTION_META[activeAction].label} (jäljellä ~${manualOverride.remainingMin} min · klo ${untilStr} asti)`;
  } else if (autoBalance.due) {
    const next24h = planSlots.filter((s) => s.startTime < now + 24 * 3600000);
    const dpReachesFull = next24h.some((s) => s.socEnd >= 100);
    if (activeAction === 'CHARGE') {
      activeReason = `${activeReason} (sis. 100 % BMS-balansointi)`;
    } else if (!dpReachesFull && next24h.length > 0) {
      const sorted24 = [...next24h].map((s) => s.buyPriceCents).sort((a, b) => a - b);
      const cheapThreshold = sorted24[Math.min(3, sorted24.length - 1)];
      if (firstSlot.buyPriceCents <= cheapThreshold + 0.05) {
        activeAction = 'CHARGE';
        activePowerW = Math.round(Math.min(hw.effectiveMaxChargeW, 3000));
        activeReason =
          '🔋 Automaattinen 100 % BMS-balansointilataus (halvin jakso — täysi kalibrointi ja kennojen tasapainotus).';
      }
    }
  }

  // Storm Watch urgent reserve charging if storm hits within 6h and SoC < reserveSocPct
  if (
    stormWatch.active &&
    !manualOverride.active &&
    !emergencyLock.active &&
    batt?.soc != null &&
    batt.soc < stormWatch.reserveSocPct - 1 &&
    stormWatch.peakTime != null &&
    stormWatch.peakTime - now <= 6 * 3600000 &&
    activeAction !== 'CHARGE'
  ) {
    activeAction = 'CHARGE';
    activePowerW = Math.round(hw.effectiveMaxChargeW);
    activeReason = `⛈️ Storm Watch: myrsky lähestyy (${stormWatch.peakWindMs} m/s) — ladataan turvavaraus ${stormWatch.reserveSocPct} % asti sähkökatkojen varalta.`;
  }

  // Apply real-time Peak Shaving (fuse/power protection) & Sauna ESS coordination
  const batt = victronStatus?.battery;
  const sys = victronStatus?.system;
  const grid = victronStatus?.grid;
  const fullState = db.getFullState ? db.getFullState() : {};
  const saunaOn =
    fullState['tuya/sauna/switch']?.value === '1' ||
    fullState['tuya/sauna/switch']?.value === 'true';

  if (!manualOverride.active && !emergencyLock.active && victronStatus?.connected) {
    const PEAK_SHAVE_TOTAL_W = 18000; // 18 kW 3-phase fuse protection (3x35A = 24.15 kW)
    const PEAK_SHAVE_L1_A = 29; // Safe margin below 35 A main fuse on L1
    const houseTotalW = Number(sys?.acConsumptionPower ?? grid?.power ?? 0);
    const l1CurrentA = Number(grid?.l1?.current ?? 0);
    const isPeakLoad = houseTotalW >= PEAK_SHAVE_TOTAL_W || l1CurrentA >= PEAK_SHAVE_L1_A;

    if (activeAction === 'CHARGE' && (saunaOn || isPeakLoad)) {
      activeAction = 'HOLD';
      activePowerW = 0;
      safetyOverride = saunaOn
        ? 'Sauna päällä — akun lataus tauolla sulakesuojauksen vuoksi'
        : `Huipputehosuojaus (${(houseTotalW / 1000).toFixed(1)} kW / L1 ${l1CurrentA.toFixed(1)} A)`;
      activeReason = saunaOn
        ? '🧖 Sauna lämpiää — akun lataus tauotettu tilapäisesti L1-kuormituksen keventämiseksi.'
        : `⚡ Huipputehon leikkaus: talon kuorma ${(houseTotalW / 1000).toFixed(1)} kW (L1 ${l1CurrentA.toFixed(1)} A) — akun lataus tauolla.`;
    } else if (
      activeAction === 'HOLD' &&
      isPeakLoad &&
      batt?.soc != null &&
      batt.soc > cfg.minSocPct + 2 &&
      !sys?.dischargeDisabled
    ) {
      activeAction = 'SELF_CONSUME';
      activePowerW = Math.round(hw.effectiveMaxDischargeW);
      safetyOverride = `Huipputehon leikkaus (${(houseTotalW / 1000).toFixed(1)} kW / L1 ${l1CurrentA.toFixed(1)} A)`;
      activeReason = `⚡ Peak Shaving: talon kuorma ${(houseTotalW / 1000).toFixed(1)} kW (L1 ${l1CurrentA.toFixed(1)} A) — akku keventää huippukuormaa (max ${(hw.effectiveMaxDischargeW / 1000).toFixed(1)} kW).`;
    } else if (
      activeAction === 'HOLD' &&
      saunaOn &&
      firstSlot.spotWithVatCents >= cfg.minDischargeSpotCents &&
      batt?.soc != null &&
      batt.soc > cfg.minSocPct + 5 &&
      !sys?.dischargeDisabled
    ) {
      activeAction = 'SELF_CONSUME';
      activePowerW = Math.round(hw.effectiveMaxDischargeW);
      activeReason = `🧖 Saunan akkukoordinaatio: sauna päällä (${firstSlot.buyPriceCents.toFixed(1)} snt/kWh) — akku kattaa osan kiuaskuormasta.`;
    }
  }

  // Apply real-time hardware / BMS safety overrides to current directive
  const criticalAlarms = [...(batt?.alarms || []), ...(victronStatus?.inverter?.alarms || [])].filter(
    (a) => a.level === 'alarm'
  );

  if (emergencyLock.active) {
    activeAction = 'HOLD';
    activePowerW = 0;
    safetyOverride = emergencyLock.reason || 'Palo- / häkähälytys — hätäsammutus';
    activeReason = `🚨 HÄTÄSAMMUTUS AKTIIVINEN: ${safetyOverride} — invertteri ja akkujärjestelmä sammutettu. Kuittaa hälytys palauttaaksesi toiminnan.`;
  } else if (criticalAlarms.length > 0) {
    activeAction = 'HOLD';
    activePowerW = 0;
    safetyOverride = `Aktiivinen hälytys: ${criticalAlarms.map((a) => a.label).join(', ')}`;
    activeReason = `Turvaestetty (${safetyOverride}) — pidetään lepotilassa.`;
  } else if (activeAction === 'CHARGE' && batt?.temperature !== null && batt?.temperature < 2.0) {
    activeAction = 'HOLD';
    activePowerW = 0;
    safetyOverride = `LiFePO4 kylmäsuoja (${batt.temperature} °C < 2.0 °C)`;
    activeReason = `Akun lämpötila liian matala lataukselle (${batt.temperature} °C) — lataus estetty turvallisuussyistä.`;
  } else if (activeAction === 'CHARGE' && sys?.chargeDisabled) {
    activeAction = 'HOLD';
    activePowerW = 0;
    safetyOverride = 'BMS estää latauksen (ChargeDisabled)';
    activeReason = 'BMS estää latauksen tällä hetkellä.';
  } else if ((activeAction === 'FEED_IN' || activeAction === 'SELF_CONSUME') && sys?.dischargeDisabled) {
    activeAction = 'HOLD';
    activePowerW = 0;
    safetyOverride = 'BMS estää purkamisen (DischargeDisabled)';
    activeReason = 'BMS estää purkamisen tällä hetkellä.';
  } else if (
    (activeAction === 'FEED_IN' || activeAction === 'SELF_CONSUME') &&
    batt?.soc !== null &&
    batt.soc <= cfg.minSocPct + 0.5
  ) {
    activeAction = 'HOLD';
    activePowerW = 0;
    safetyOverride = `Akku alarajalla (${batt.soc}% <= ${cfg.minSocPct}%)`;
    activeReason = `Varaustaso saavutti alarajan (${cfg.minSocPct}%) — siirrytään lepotilaan.`;
  } else if (
    activeAction === 'CHARGE' &&
    batt?.soc !== null &&
    batt.soc >= (manualOverride.active || autoBalance.due ? 99.5 : cfg.targetChargeSocPct - 0.5)
  ) {
    activeAction = 'HOLD';
    activePowerW = 0;
    activeReason = manualOverride.active
      ? 'Akku on täynnä (100 %) — pakotettu lataus päättyi.'
      : autoBalance.due
      ? 'Akku saavutti 100 % — BMS-balansointi valmis, palataan normaaliin tavoitteeseen.'
      : `Tavoitevaraus (${cfg.targetChargeSocPct}%) saavutettu — odotetaan seuraavaa vaihetta.`;
  }

  const effectiveCfg =
    (manualOverride.active || autoBalance.due) && activeAction === 'CHARGE'
      ? { ...cfg, targetChargeSocPct: 100 }
      : stormWatch.active
      ? { ...cfg, minSocPct: Math.max(cfg.minSocPct, stormWatch.reserveSocPct) }
      : cfg;
  const essPayload = buildEssPayloadForAction(activeAction, activePowerW, effectiveCfg, hw);

  const currentDirective = {
    action: activeAction,
    actionLabel: ACTION_META[activeAction].label,
    actionShortLabel: ACTION_META[activeAction].shortLabel,
    actionColor: ACTION_META[activeAction].color,
    plannedPowerW: activePowerW,
    reason: activeReason,
    safetyOverride,
    essPayload,
    spotVat0Cents: firstSlot.spotVat0Cents,
    buyPriceCents: firstSlot.buyPriceCents,
    sellPriceCents: firstSlot.sellPriceCents,
  };

  const plan = {
    computedAt: now,
    config: cfg,
    hardware: hw,
    autoBalance,
    stormWatch,
    emergencyLock,
    horizonHours: Math.round(slotsInput.reduce((acc, s) => acc + (s.durationHours || 0.25), 0)),
    resolution: '15m',
    hasTomorrowPrices,
    windForecastHours,
    loadForecastSource: vrmBlendedHours >= 6 ? 'vrm_blended' : 'weather_vilp',
    currentQuarterSpotVat0Cents: currentQuarter ? round(currentQuarter.price / 10, 2) : firstSlot.spotVat0Cents,
    currentDirective,
    manualOverride,
    execution: lastExecution,
    summary: {
      totalChargeKwh: round(totalChargeKwh, 1),
      totalSelfConsumeKwh: round(totalSelfConsumeKwh, 1),
      totalFeedInKwh: round(totalFeedInKwh, 1),
      avgChargeBuyPriceCents,
      avgFeedInSellPriceCents,
      avgSelfConsumeSavedCents,
      baselineCostEur: round(baselineCostCents / 100, 2),
      optimizedCostEur: round(optimizedCostCents / 100, 2),
      estimatedNetSavingsEur,
      estimatedFeedInRevenueEur: round(totalFeedInRevenueCents / 100, 2),
      nextChargeWindow: findNextWindow('CHARGE'),
      nextFeedInWindow: findNextWindow('FEED_IN'),
      breakevenFeedInSpotCents,
      avgOutdoorTempC: tempCount > 0 ? round(tempSum / tempCount, 1) : null,
      totalForecastLoadKwh: round(totalLoadKwh, 1),
    },
    slots: planSlots,
  };

  lastPlan = plan;
  return plan;
}

/**
 * Evaluate plan and (if enabled + not dry-run + Victron control unlocked) apply ESS setpoints to Venus OS.
 */
function evaluate() {
  try {
    const plan = computePlan();
    const cfg = plan.config;
    const victronStatus = victronClient.getStatus();
    const directive = plan.currentDirective;

    if (plan.emergencyLock?.active) {
      let appliedWrites = [];
      if (victronStatus.connected && victronStatus.inverter?.mode !== 4) {
        const res = victronClient.emergencyShutdown(plan.emergencyLock.reason);
        appliedWrites = res.applied || [];
      }
      lastExecution = {
        state: 'EMERGENCY_SHUTDOWN',
        ts: Date.now(),
        appliedWrites,
        message: `🚨 HÄTÄSAMMUTUS AKTIIVINEN: ${plan.emergencyLock.reason}`,
        safetyOverride: plan.emergencyLock.reason,
      };
    } else if (!cfg.enabled) {
      lastExecution = {
        state: 'DISABLED',
        ts: Date.now(),
        appliedWrites: [],
        message: 'ESS-optimoija on pois päältä.',
        safetyOverride: null,
      };
    } else if (!victronStatus.controlEnabled) {
      lastExecution = {
        state: 'LOCKED_READ_ONLY',
        ts: Date.now(),
        appliedWrites: [],
        message: 'Victronin pääohjauslukko on vain-luku -tilassa — avaa ESS-ohjaus asetuksista aktivoidaksesi kirjoitukset.',
        safetyOverride: directive.safetyOverride,
      };
    } else if (!victronStatus.connected) {
      lastExecution = {
        state: 'OFFLINE',
        ts: Date.now(),
        appliedWrites: [],
        message: 'Ei yhteyttä Venus OS -laitteeseen — odotetaan yhteyden palautumista.',
        safetyOverride: directive.safetyOverride,
      };
    } else {
      // Live active execution!
      const result = victronClient.applyOptimizerCommand(directive);
      const signature = `${directive.action}:${JSON.stringify(directive.essPayload)}`;
      const changed = signature !== lastAppliedSignature;
      lastAppliedSignature = signature;

      lastExecution = {
        state: 'ACTIVE',
        ts: Date.now(),
        appliedWrites: result.applied || [],
        message:
          result.applied && result.applied.length > 0
            ? `Lähetetty Venus OS:lle: ${directive.actionLabel} (${result.applied.length} rekisteriä päivitetty).`
            : `Aktiivinen ohjaus synkronoitu: ${directive.actionLabel}.`,
        safetyOverride: directive.safetyOverride,
      };

      if (changed && db.insertApcLog) {
        try {
          db.insertApcLog({
            action: `Akku: ${directive.actionLabel}`,
            reason: directive.reason,
            price_cents: directive.buyPriceCents,
            outdoor_temp: plan.slots?.[0]?.outdoorTempC ?? null,
            directive: `ESS_${directive.action}`,
            details: {
              soc: victronStatus.battery?.soc ?? null,
              plannedPowerW: directive.plannedPowerW,
              safetyOverride: directive.safetyOverride,
            },
          });
        } catch {
          // ignore log failure
        }
      }
    }

    plan.execution = lastExecution;
    lastPlan = plan;

    if (wsBroadcastFn) {
      wsBroadcastFn({
        type: 'victron_optimizer_update',
        optimizer: plan,
      });
    }

    return plan;
  } catch (err) {
    console.error('[Victron-Optimizer] Evaluation error:', err.message);
    lastExecution = {
      state: 'ERROR',
      ts: Date.now(),
      appliedWrites: [],
      message: `Virhe optimoinnissa: ${err.message}`,
      safetyOverride: null,
    };
    return lastPlan;
  }
}

function getAutoBalanceStatus(cfg, victronStatus, now = Date.now()) {
  const s = db.getVictronSettings();
  let lastFullChargeTs = Number(s.opt_last_full_charge_ts || 0) || null;

  const batt = victronStatus?.battery;
  if (victronStatus?.connected && batt && batt.soc !== null && batt.soc !== undefined) {
    const isFull =
      batt.soc >= 99.5 || (batt.soc >= 99 && Math.abs(batt.power || 0) <= 150);
    if (isFull && (!lastFullChargeTs || now - lastFullChargeTs >= 5 * 60_000)) {
      db.updateVictronSetting('opt_last_full_charge_ts', String(now));
      lastFullChargeTs = now;
    }
  }

  const intervalMs = cfg.autoBalanceIntervalDays * 86400_000;
  const daysSinceFull = lastFullChargeTs ? round((now - lastFullChargeTs) / 86400_000, 1) : null;
  const due = Boolean(
    cfg.autoBalanceEnabled && (!lastFullChargeTs || now - lastFullChargeTs >= intervalMs)
  );
  const nextDueAt = lastFullChargeTs ? lastFullChargeTs + intervalMs : now;

  return {
    enabled: Boolean(cfg.autoBalanceEnabled),
    intervalDays: cfg.autoBalanceIntervalDays,
    lastFullChargeTs,
    daysSinceFull,
    due,
    nextDueAt,
  };
}

function getEmergencyLock() {
  const s = db.getVictronSettings();
  const active = s.opt_emergency_lock === '1' || s.opt_emergency_lock === 'true';
  let devices = [];
  if (s.opt_emergency_devices) {
    try {
      const parsed = JSON.parse(s.opt_emergency_devices);
      if (Array.isArray(parsed)) devices = parsed;
    } catch { }
  }
  return {
    active,
    reason: s.opt_emergency_reason || '',
    triggeredAt: Number(s.opt_emergency_ts || 0) || null,
    devices,
  };
}

function triggerEmergencyShutdown(reason = 'Palo- / häkähälytys', devices = []) {
  const now = Date.now();
  const existing = getEmergencyLock();
  db.updateVictronSetting('opt_emergency_lock', '1');
  db.updateVictronSetting('opt_emergency_reason', String(reason));
  if (!existing.active || !existing.triggeredAt) {
    db.updateVictronSetting('opt_emergency_ts', String(now));
  }
  db.updateVictronSetting('opt_emergency_devices', JSON.stringify(devices));
  // Clear any manual override immediately
  db.updateVictronSetting('opt_override_action', '');
  db.updateVictronSetting('opt_override_until', '0');

  // Force hardware shutdown immediately
  const hwResult = victronClient.emergencyShutdown(reason);

  if (!existing.active && db.insertApcLog) {
    try {
      db.insertApcLog({
        action: '🚨 Akku: Hätäsammutus',
        reason: `🚨 HÄTÄSAMMUTUS: ${reason}`,
        directive: 'ESS_EMERGENCY',
        details: { soc: victronClient.getStatus()?.battery?.soc ?? null, devices },
      });
    } catch { }
  }

  lastAppliedSignature = null;
  const plan = evaluate();
  return { ok: true, hwResult, plan };
}

function clearEmergencyLock(restoreInverter = true) {
  db.updateVictronSetting('opt_emergency_lock', '0');
  db.updateVictronSetting('opt_emergency_reason', '');
  db.updateVictronSetting('opt_emergency_ts', '0');
  db.updateVictronSetting('opt_emergency_devices', '[]');

  if (restoreInverter) {
    try {
      victronClient.restoreFromEmergency();
    } catch (err) {
      console.warn('[Victron-Optimizer] Restore inverter from emergency failed:', err.message);
    }
  }

  if (db.insertApcLog) {
    try {
      db.insertApcLog({
        action: 'Akku: Hätäsammutus kuitattu',
        reason: 'Hätäsammutus kuitattu ja akkujärjestelmä palautettu normaalitilaan.',
        directive: 'ESS_HOLD',
        details: { soc: victronClient.getStatus()?.battery?.soc ?? null },
      });
    } catch { }
  }

  lastAppliedSignature = null;
  return evaluate();
}

function getManualOverride() {
  const s = db.getVictronSettings();
  const action = s.opt_override_action || null;
  const until = Number(s.opt_override_until || 0);
  const now = Date.now();
  const validActions = ['SELF_CONSUME', 'CHARGE', 'HOLD'];
  if (action && validActions.includes(action) && until > now) {
    return {
      active: true,
      action,
      until,
      remainingMin: Math.max(1, Math.ceil((until - now) / 60000)),
    };
  }
  return {
    active: false,
    action: null,
    until: 0,
    remainingMin: 0,
  };
}

function setManualOverride(action, durationMinutes = 15) {
  const validActions = ['SELF_CONSUME', 'CHARGE', 'HOLD'];
  const mins = Number(durationMinutes);
  if (!action || action === 'AUTO' || !validActions.includes(action) || !isFinite(mins) || mins <= 0) {
    db.updateVictronSetting('opt_override_action', '');
    db.updateVictronSetting('opt_override_until', '0');
  } else {
    const clampedMin = Math.max(5, Math.min(480, Math.round(mins)));
    const until = Date.now() + clampedMin * 60 * 1000;
    db.updateVictronSetting('opt_override_action', action);
    db.updateVictronSetting('opt_override_until', String(until));
  }

  lastAppliedSignature = null;
  return evaluate();
}

function updateSettings(updates = {}) {
  const map = {
    enabled: ['opt_enabled', (v) => (v ? '1' : '0')],
    allowGridFeedIn: ['opt_allow_feed_in', (v) => (v ? '1' : '0')],
    preferNightCharging: ['opt_prefer_night_charging', (v) => (v ? '1' : '0')],
    minSocPct: ['opt_min_soc_pct', (v) => String(parseNum(v, DEFAULT_CONFIG.minSocPct, 5, 80))],
    targetChargeSocPct: ['opt_target_charge_soc_pct', (v) => String(parseNum(v, DEFAULT_CONFIG.targetChargeSocPct, 30, 100))],
    autoBalanceEnabled: ['opt_auto_balance_enabled', (v) => (v ? '1' : '0')],
    autoBalanceIntervalDays: ['opt_auto_balance_interval_days', (v) => String(Math.round(parseNum(v, DEFAULT_CONFIG.autoBalanceIntervalDays, 3, 60)))],
    maxChargePowerW: ['opt_max_charge_w', (v) => String(Math.round(parseNum(v, DEFAULT_CONFIG.maxChargePowerW, 500, 15000)))],
    maxDischargePowerW: ['opt_max_discharge_w', (v) => String(Math.round(parseNum(v, DEFAULT_CONFIG.maxDischargePowerW, 500, 15000)))],
    maxFeedInPowerW: ['opt_max_feed_in_w', (v) => String(Math.round(parseNum(v, DEFAULT_CONFIG.maxFeedInPowerW, 0, 15000)))],
    roundTripEfficiency: ['opt_round_trip_eff', (v) => String(round(parseNum(v, DEFAULT_CONFIG.roundTripEfficiency, 0.7, 0.98), 2))],
    batteryWearCentsKwh: ['opt_battery_wear_cents', (v) => String(round(parseNum(v, DEFAULT_CONFIG.batteryWearCentsKwh, 0, 15), 2))],
    sellFeeCentsKwh: ['opt_sell_fee_cents', (v) => String(round(parseNum(v, DEFAULT_CONFIG.sellFeeCentsKwh, 0, 5), 2))],
    minDischargeSpotCents: ['opt_min_discharge_spot_cents', (v) => String(round(parseNum(v, DEFAULT_CONFIG.minDischargeSpotCents, 0, 100), 1))],
    minFeedInSpotCents: ['opt_min_feed_in_spot_cents', (v) => String(round(parseNum(v, DEFAULT_CONFIG.minFeedInSpotCents, 0, 100), 1))],
    nightStartHour: ['opt_night_start_hour', (v) => String(Math.round(parseNum(v, DEFAULT_CONFIG.nightStartHour, 0, 23)))],
    nightEndHour: ['opt_night_end_hour', (v) => String(Math.round(parseNum(v, DEFAULT_CONFIG.nightEndHour, 0, 23)))],
    baseHouseLoadKw: ['opt_base_load_kw', (v) => String(round(parseNum(v, DEFAULT_CONFIG.baseHouseLoadKw, 0.1, 5.0), 2))],
    gridSetpointW: ['opt_grid_setpoint_w', (v) => String(Math.round(parseNum(v, DEFAULT_CONFIG.gridSetpointW, 0, 500)))],
  };

  for (const [key, [dbKey, fmt]] of Object.entries(map)) {
    if (updates[key] !== undefined) {
      db.updateVictronSetting(dbKey, fmt(updates[key]));
    }
  }

  // Re-evaluate immediately with new settings
  lastAppliedSignature = null;
  return evaluate();
}

function getPlan() {
  if (!lastPlan || Date.now() - lastPlan.computedAt > 5 * 60 * 1000) {
    return computePlan();
  }
  return lastPlan;
}

function start(wsBroadcast) {
  wsBroadcastFn = wsBroadcast || wsBroadcastFn;
  if (evalTimer) clearInterval(evalTimer);
  // Wait 6s after boot so Victron MQTTS + Nord Pool + Weather have populated initial values
  setTimeout(() => evaluate(), 6000);
  // Re-evaluate every 60 seconds
  evalTimer = setInterval(() => evaluate(), 60 * 1000);
  console.log('[Victron-Optimizer] Started 60s ESS spot-price optimization loop');
}

function stop() {
  if (evalTimer) {
    clearInterval(evalTimer);
    evalTimer = null;
  }
}

module.exports = {
  start,
  stop,
  evaluate,
  computePlan,
  getPlan,
  getConfig,
  updateSettings,
  getManualOverride,
  setManualOverride,
  getEmergencyLock,
  triggerEmergencyShutdown,
  clearEmergencyLock,
};
