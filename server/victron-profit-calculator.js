/**
 * Victron ESS Realized Savings & Grid Feed-In Profit Calculator for Kotiäly
 *
 * Computes accurate 15-minute realized battery economics from recorded Venus OS telemetry:
 *  - victron/battery/power        (DC W: >0 charge, <0 discharge)
 *  - victron/battery/soc          (%)
 *  - victron/grid/power           (AC W at grid meter: <0 grid export/feed-in)
 *  - victron/inverter/ac_in_power (AC W at MultiPlus AC-in: fallback for export detection)
 *
 * Combined with exact 15-minute Nord Pool FI spot prices & Kotiäly's electricity contract
 * (VAT 25.5% + margin + day/night transfer for buying; VAT 0% spot - sell fee for selling).
 */

const db = require('./db');
const victronClient = require('./victron-client');
const victronEssOptimizer = require('./victron-ess-optimizer');

function round(val, dec = 2) {
  if (val === null || val === undefined || !isFinite(val)) return 0;
  const f = Math.pow(10, dec);
  return Math.round(val * f) / f;
}

function toLocalDateStr(date) {
  const d = new Date(date);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function getDayBounds(dateStr) {
  const [y, m, d] = dateStr.split('-').map(Number);
  const start = new Date(y, m - 1, d, 0, 0, 0, 0).getTime();
  const end = new Date(y, m - 1, d, 23, 59, 59, 999).getTime();
  return { start, end };
}

/**
 * Average numeric metric within [from, to], or carry forward the latest reading
 * if it is no older than maxStaleMs (prevents phantom energy when offline).
 */
function getAverageInWindow(points, from, to, maxStaleMs = 15 * 60 * 1000) {
  if (!points || points.length === 0) return null;

  let sum = 0;
  let count = 0;
  for (let i = 0; i < points.length; i++) {
    const p = points[i];
    if (p.recorded_at >= from && p.recorded_at <= to) {
      sum += p.value;
      count++;
    }
  }
  if (count > 0) return sum / count;

  // Carry forward most recent prior sample only if fresh (< maxStaleMs)
  for (let i = points.length - 1; i >= 0; i--) {
    const p = points[i];
    if (p.recorded_at < from) {
      if (from - p.recorded_at <= maxStaleMs) {
        return p.value;
      }
      return null;
    }
  }
  return null;
}

function getTariffForTimestamp(rawEurMwh, tsMs, costSettings, optCfg) {
  const vatMult = 1 + (Number(costSettings.vat_percent) || 25.5) / 100;
  const marginCents = Number(costSettings.margin_cents_kwh ?? 0.286);
  const hour = new Date(tsMs).getHours();
  const startH = optCfg.nightStartHour ?? 22;
  const endH = optCfg.nightEndHour ?? 7;
  const isNight = startH > endH ? hour >= startH || hour < endH : hour >= startH && hour < endH;

  let transferCents;
  if (costSettings.transfer_mode === 'day_night') {
    transferCents = isNight
      ? Number(costSettings.transfer_night_cents_kwh ?? 3.12)
      : Number(costSettings.transfer_day_cents_kwh ?? 5.11);
  } else {
    transferCents = Number(costSettings.transfer_cents_kwh ?? 4.5);
  }

  const spotVat0Cents = rawEurMwh / 10;
  const buyPriceCents = spotVat0Cents * vatMult + marginCents + transferCents;
  const sellPriceCents = spotVat0Cents - (optCfg.sellFeeCentsKwh ?? 0.25);

  return { buyPriceCents, sellPriceCents, spotVat0Cents, transferCents };
}

/**
 * Calculate and persist realized Victron ESS profit & savings for a given date 'YYYY-MM-DD'.
 */
function calculateDay(dateStr) {
  const { start, end } = getDayBounds(dateStr);
  const now = Date.now();
  const isPastDay = end < now;
  const effectiveEnd = isPastDay ? end : Math.min(end, now);

  if (start >= effectiveEnd) return null;

  // Fetch recorded Victron sensor history for this day (with 15m lookback)
  const lookback = start - 15 * 60 * 1000;
  const battPowerHist = db.getTopicHistory('victron/battery/power', lookback, effectiveEnd);
  const socHist = db.getTopicHistory('victron/battery/soc', lookback, effectiveEnd);
  const gridPowerHist = db.getTopicHistory('victron/grid/power', lookback, effectiveEnd);
  const invAcInHist = db.getTopicHistory('victron/inverter/ac_in_power', lookback, effectiveEnd);

  // Only record days that actually have Victron telemetry
  const inDayBattSamples = battPowerHist.filter((p) => p.recorded_at >= start && p.recorded_at <= effectiveEnd);
  const inDaySocSamples = socHist.filter((p) => p.recorded_at >= start && p.recorded_at <= effectiveEnd);
  const totalSamples = inDayBattSamples.length + inDaySocSamples.length;
  if (totalSamples === 0) {
    return null;
  }

  const costSettings = db.getCostSettings();
  const optCfg = victronEssOptimizer.getConfig();
  const victronStatus = victronClient.getStatus();
  const capacityKwh = victronStatus?.battery?.estimatedCapacityKwh || 32.2;

  const etaCh = Math.sqrt(optCfg.roundTripEfficiency || 0.88);
  const etaDis = Math.sqrt(optCfg.roundTripEfficiency || 0.88);
  const wearCentsKwh = optCfg.batteryWearCentsKwh ?? 1.5;

  // Fetch 15-min Nord Pool prices for this day
  const prices = db.db
    .prepare(
      `SELECT start_time, end_time, price FROM nordpool_prices
       WHERE start_time >= ? AND start_time <= ?
       ORDER BY start_time ASC`
    )
    .all(start - 3600000, effectiveEnd + 3600000);

  const fallbackEurMwh =
    prices.length > 0 ? prices.reduce((a, p) => a + p.price, 0) / prices.length : 50;

  const SLOT_MS = 15 * 60 * 1000;
  let slotStart = start;

  let chargeAcKwh = 0;
  let chargeDcKwh = 0;
  let dischargeDcKwh = 0;
  let selfConsumeKwh = 0;
  let feedInKwh = 0;

  let chargeCostEur = 0;
  let selfConsumeSavingsEur = 0;
  let feedInRevenueEur = 0;

  let buyPriceSum = 0;
  let buyPriceSlots = 0;

  while (slotStart < effectiveEnd) {
    const slotEnd = Math.min(slotStart + SLOT_MS, effectiveEnd);
    const hours = (slotEnd - slotStart) / 3600000;

    const battW = getAverageInWindow(battPowerHist, slotStart, slotEnd);
    if (battW !== null && Math.abs(battW) > 20) {
      const priceObj = prices.find((p) => p.start_time <= slotStart && p.end_time > slotStart);
      const rawEurMwh = priceObj ? priceObj.price : fallbackEurMwh;
      const { buyPriceCents, sellPriceCents } = getTariffForTimestamp(
        rawEurMwh,
        slotStart,
        costSettings,
        optCfg
      );

      buyPriceSum += buyPriceCents;
      buyPriceSlots++;

      if (battW > 20) {
        // Charging battery from AC grid
        const dcKwh = (battW * hours) / 1000;
        const acKwh = dcKwh / etaCh;
        chargeDcKwh += dcKwh;
        chargeAcKwh += acKwh;
        chargeCostEur += (acKwh * buyPriceCents) / 100;
      } else if (battW < -20) {
        // Discharging battery to house load and/or grid export
        const dcKwh = (Math.abs(battW) * hours) / 1000;
        const acKwh = dcKwh * etaDis;
        dischargeDcKwh += dcKwh;

        const gridW = getAverageInWindow(gridPowerHist, slotStart, slotEnd);
        const invAcInW = getAverageInWindow(invAcInHist, slotStart, slotEnd);

        // Determine how much of the discharged AC power went out to the grid (export)
        let exportW = 0;
        if (gridW !== null && gridW < -15) {
          exportW = Math.abs(gridW);
        } else if (gridW === null && invAcInW !== null && invAcInW < -15) {
          exportW = Math.abs(invAcInW);
        }

        const slotFeedInKwh = Math.min(acKwh, (exportW * hours) / 1000);
        const slotSelfConsumeKwh = Math.max(0, acKwh - slotFeedInKwh);

        feedInKwh += slotFeedInKwh;
        selfConsumeKwh += slotSelfConsumeKwh;

        feedInRevenueEur += (slotFeedInKwh * sellPriceCents) / 100;
        selfConsumeSavingsEur += (slotSelfConsumeKwh * buyPriceCents) / 100;
      }
    }

    slotStart += SLOT_MS;
  }

  // SoC start & end of day for inventory valuation adjustment
  const socStartPct = inDaySocSamples.length > 0 ? round(inDaySocSamples[0].value, 1) : null;
  const socEndPct =
    inDaySocSamples.length > 0
      ? round(inDaySocSamples[inDaySocSamples.length - 1].value, 1)
      : null;

  const avgChargeCentsKwh =
    chargeAcKwh > 0.05 ? round((chargeCostEur / chargeAcKwh) * 100, 2) : null;
  const avgSelfConsumeCentsKwh =
    selfConsumeKwh > 0.05 ? round((selfConsumeSavingsEur / selfConsumeKwh) * 100, 2) : null;
  const avgFeedInCentsKwh =
    feedInKwh > 0.05 ? round((feedInRevenueEur / feedInKwh) * 100, 2) : null;

  // Value SoC delta at today's average charge price (or night tariff reference)
  const refStoredCentsKwh =
    avgChargeCentsKwh !== null
      ? avgChargeCentsKwh / etaCh
      : buyPriceSlots > 0
      ? (buyPriceSum / buyPriceSlots) * 0.75
      : 8.5;

  let socDeltaValueEur = 0;
  if (socStartPct !== null && socEndPct !== null) {
    const deltaKwh = ((socEndPct - socStartPct) / 100) * capacityKwh;
    socDeltaValueEur = (deltaKwh * refStoredCentsKwh) / 100;
  }

  // Battery throughput wear & cycle count
  const throughputKwh = (chargeDcKwh + dischargeDcKwh) / 2;
  const cycles = capacityKwh > 0 ? throughputKwh / capacityKwh : 0;
  const batteryWearEur = (throughputKwh * wearCentsKwh) / 100;

  const cashflowNetEur = selfConsumeSavingsEur + feedInRevenueEur - chargeCostEur;
  const netProfitEur = cashflowNetEur + socDeltaValueEur;
  const netProfitAfterWearEur = netProfitEur - batteryWearEur;

  const row = {
    date: dateStr,
    charge_ac_kwh: round(chargeAcKwh, 3),
    self_consume_kwh: round(selfConsumeKwh, 3),
    feed_in_kwh: round(feedInKwh, 3),
    charge_cost_eur: round(chargeCostEur, 2),
    self_consume_savings_eur: round(selfConsumeSavingsEur, 2),
    feed_in_revenue_eur: round(feedInRevenueEur, 2),
    soc_start_pct: socStartPct,
    soc_end_pct: socEndPct,
    soc_delta_value_eur: round(socDeltaValueEur, 2),
    battery_wear_eur: round(batteryWearEur, 2),
    cashflow_net_eur: round(cashflowNetEur, 2),
    net_profit_eur: round(netProfitEur, 2),
    net_profit_after_wear_eur: round(netProfitAfterWearEur, 2),
    avg_charge_cents_kwh: avgChargeCentsKwh,
    avg_self_consume_cents_kwh: avgSelfConsumeCentsKwh,
    avg_feed_in_cents_kwh: avgFeedInCentsKwh,
    cycles: round(cycles, 3),
    samples_count: totalSamples,
    is_final: isPastDay ? 1 : 0,
    updated_at: Date.now(),
  };

  db.upsertVictronDailyProfit(row);
  return row;
}

function recalculateRecentDays(days = 30) {
  const now = new Date();
  const results = [];
  for (let i = days; i >= 0; i--) {
    const d = new Date(now);
    d.setDate(now.getDate() - i);
    const dateStr = toLocalDateStr(d);
    try {
      const r = calculateDay(dateStr);
      if (r) results.push(r);
    } catch (err) {
      console.error(`[Victron-Profit] Failed to calculate ${dateStr}:`, err.message);
    }
  }
  return results;
}

function aggregateRows(rows) {
  const sum = (k) => rows.reduce((a, r) => a + (Number(r[k]) || 0), 0);
  const chargeAcKwh = sum('charge_ac_kwh');
  const selfConsumeKwh = sum('self_consume_kwh');
  const feedInKwh = sum('feed_in_kwh');
  const chargeCostEur = sum('charge_cost_eur');
  const selfConsumeSavingsEur = sum('self_consume_savings_eur');
  const feedInRevenueEur = sum('feed_in_revenue_eur');
  const socDeltaValueEur = sum('soc_delta_value_eur');
  const batteryWearEur = sum('battery_wear_eur');
  const cashflowNetEur = sum('cashflow_net_eur');
  const netProfitEur = sum('net_profit_eur');
  const netProfitAfterWearEur = sum('net_profit_after_wear_eur');
  const cycles = sum('cycles');

  return {
    days_count: rows.length,
    charge_ac_kwh: round(chargeAcKwh, 2),
    self_consume_kwh: round(selfConsumeKwh, 2),
    feed_in_kwh: round(feedInKwh, 2),
    charge_cost_eur: round(chargeCostEur, 2),
    self_consume_savings_eur: round(selfConsumeSavingsEur, 2),
    feed_in_revenue_eur: round(feedInRevenueEur, 2),
    soc_delta_value_eur: round(socDeltaValueEur, 2),
    battery_wear_eur: round(batteryWearEur, 2),
    cashflow_net_eur: round(cashflowNetEur, 2),
    net_profit_eur: round(netProfitEur, 2),
    net_profit_after_wear_eur: round(netProfitAfterWearEur, 2),
    avg_charge_cents_kwh: chargeAcKwh > 0.1 ? round((chargeCostEur / chargeAcKwh) * 100, 2) : null,
    avg_self_consume_cents_kwh:
      selfConsumeKwh > 0.1 ? round((selfConsumeSavingsEur / selfConsumeKwh) * 100, 2) : null,
    avg_feed_in_cents_kwh: feedInKwh > 0.1 ? round((feedInRevenueEur / feedInKwh) * 100, 2) : null,
    cycles: round(cycles, 2),
  };
}

function getInvestmentConfig() {
  const s = db.getVictronSettings();
  const hasSaved = s.investment_eur !== undefined && s.investment_eur !== '';
  const investmentEur = hasSaved ? Number(s.investment_eur) : 4000;
  return {
    investmentEur: isFinite(investmentEur) && investmentEur >= 0 ? investmentEur : 4000,
  };
}

function updateInvestmentSettings(updates = {}) {
  if (updates.investmentEur !== undefined) {
    const val = Math.max(0, Math.min(200000, Number(updates.investmentEur) || 0));
    db.updateVictronSetting('investment_eur', String(round(val, 0)));
  }
  return getProfitSummary();
}

function getProfitSummary() {
  const todayStr = toLocalDateStr(new Date());
  const y = new Date();
  y.setDate(y.getDate() - 1);
  const yesterdayStr = toLocalDateStr(y);

  // Recalculate today in real time
  calculateDay(todayStr);

  const today = db.getVictronDailyProfit(todayStr) || {
    date: todayStr,
    charge_ac_kwh: 0,
    self_consume_kwh: 0,
    feed_in_kwh: 0,
    charge_cost_eur: 0,
    self_consume_savings_eur: 0,
    feed_in_revenue_eur: 0,
    soc_start_pct: null,
    soc_end_pct: null,
    soc_delta_value_eur: 0,
    battery_wear_eur: 0,
    cashflow_net_eur: 0,
    net_profit_eur: 0,
    net_profit_after_wear_eur: 0,
    avg_charge_cents_kwh: null,
    avg_self_consume_cents_kwh: null,
    avg_feed_in_cents_kwh: null,
    cycles: 0,
    samples_count: 0,
  };
  const yesterday = db.getVictronDailyProfit(yesterdayStr);

  const daily = db.getVictronDailyProfits(60);
  const months = db.getVictronMonthlyProfits();
  const allTimeRaw = db.getVictronAllTimeProfit();

  const currentMonthPrefix = todayStr.slice(0, 7);
  const monthRows = daily.filter((r) => r.date.startsWith(currentMonthPrefix) && r.samples_count > 0);
  const month = {
    month: currentMonthPrefix,
    ...aggregateRows(monthRows),
  };

  const cutoff7d = new Date();
  cutoff7d.setDate(cutoff7d.getDate() - 6);
  const cutoff7dStr = toLocalDateStr(cutoff7d);
  const last7Rows = daily.filter((r) => r.date >= cutoff7dStr && r.samples_count > 0);
  const last7Days = aggregateRows(last7Rows);

  const allTime = {
    days_count: allTimeRaw?.days_count || 0,
    first_date: allTimeRaw?.first_date || null,
    last_date: allTimeRaw?.last_date || null,
    charge_ac_kwh: allTimeRaw?.charge_ac_kwh || 0,
    self_consume_kwh: allTimeRaw?.self_consume_kwh || 0,
    feed_in_kwh: allTimeRaw?.feed_in_kwh || 0,
    charge_cost_eur: allTimeRaw?.charge_cost_eur || 0,
    self_consume_savings_eur: allTimeRaw?.self_consume_savings_eur || 0,
    feed_in_revenue_eur: allTimeRaw?.feed_in_revenue_eur || 0,
    soc_delta_value_eur: allTimeRaw?.soc_delta_value_eur || 0,
    battery_wear_eur: allTimeRaw?.battery_wear_eur || 0,
    cashflow_net_eur: allTimeRaw?.cashflow_net_eur || 0,
    net_profit_eur: allTimeRaw?.net_profit_eur || 0,
    net_profit_after_wear_eur: allTimeRaw?.net_profit_after_wear_eur || 0,
    cycles: allTimeRaw?.cycles || 0,
  };

  // ROI & projection metrics
  const { investmentEur } = getInvestmentConfig();
  const optPlan = victronEssOptimizer.getPlan();
  const optCfg = victronEssOptimizer.getConfig();
  const costSettings = db.getCostSettings();
  const victronStatus = victronClient.getStatus();
  const capacityKwh = victronStatus?.battery?.estimatedCapacityKwh || 32.2;

  // Estimate daily profit rate: prefer realized >= 3 active cycling days, otherwise optimizer forecast
  const activeRealizedDays = daily.filter(
    (r) => r.samples_count > 0 && (r.charge_ac_kwh > 0.5 || r.self_consume_kwh > 0.5 || r.feed_in_kwh > 0.5)
  );
  let estimatedDailyProfitEur = 0;
  let projectionSource = 'forecast';

  if (activeRealizedDays.length >= 3) {
    const realizedAvg =
      activeRealizedDays.reduce((a, r) => a + r.net_profit_eur, 0) / activeRealizedDays.length;
    estimatedDailyProfitEur = round(realizedAvg, 2);
    projectionSource = 'realized';
  } else if (optPlan && optPlan.horizonHours >= 12) {
    estimatedDailyProfitEur = round(
      (optPlan.summary.estimatedNetSavingsEur / optPlan.horizonHours) * 24,
      2
    );
    projectionSource = 'optimizer_plan';
  }

  const estimatedAnnualProfitEur = round(Math.max(0, estimatedDailyProfitEur) * 365, 0);
  const paybackYears =
    investmentEur > 0 && estimatedAnnualProfitEur > 0
      ? round(investmentEur / estimatedAnnualProfitEur, 1)
      : null;
  const recoveredPct =
    investmentEur > 0 ? round((Math.max(0, allTime.net_profit_eur) / investmentEur) * 100, 2) : null;

  return {
    today,
    yesterday,
    last7Days,
    month,
    allTime,
    daily,
    months,
    investment: {
      investmentEur,
      recoveredEur: round(allTime.net_profit_eur, 2),
      recoveredPct,
      estimatedDailyProfitEur,
      estimatedAnnualProfitEur,
      paybackYears,
      projectionSource,
      activeRealizedDays: activeRealizedDays.length,
    },
    pricing: {
      capacityKwh,
      vatPercent: Number(costSettings.vat_percent) || 25.5,
      marginCentsKwh: Number(costSettings.margin_cents_kwh ?? 0.286),
      transferMode: costSettings.transfer_mode || 'day_night',
      transferDayCentsKwh: Number(costSettings.transfer_day_cents_kwh ?? 5.11),
      transferNightCentsKwh: Number(costSettings.transfer_night_cents_kwh ?? 3.12),
      sellFeeCentsKwh: optCfg.sellFeeCentsKwh,
      roundTripEfficiency: optCfg.roundTripEfficiency,
      batteryWearCentsKwh: optCfg.batteryWearCentsKwh,
    },
    ts: Date.now(),
  };
}

function startScheduler() {
  setTimeout(() => {
    try {
      recalculateRecentDays(14);
    } catch (err) {
      console.error('[Victron-Profit] Initial calculation failed:', err.message);
    }
  }, 8000);

  return setInterval(() => {
    try {
      const todayStr = toLocalDateStr(new Date());
      calculateDay(todayStr);

      const now = new Date();
      if (now.getHours() === 0 && now.getMinutes() < 25) {
        const y = new Date(now);
        y.setDate(now.getDate() - 1);
        calculateDay(toLocalDateStr(y));
      }
    } catch (err) {
      console.error('[Victron-Profit] Periodic update failed:', err.message);
    }
  }, 10 * 60 * 1000);
}

module.exports = {
  calculateDay,
  recalculateRecentDays,
  getProfitSummary,
  updateInvestmentSettings,
  startScheduler,
};
