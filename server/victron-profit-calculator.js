/**
 * Victron ESS Exact Realized Savings & Grid Feed-In Profit Calculator for Kotiäly
 *
 * Uses continuous Weighted-Average Energy Inventory Accounting (Charge -> Discharge COGS):
 *  - Every 15-min charging slot records the EXACT AC electricity purchased from the grid
 *    (measured via inverter ac_in - ac_out when available, else DC / sqrt(eff)) multiplied
 *    by the exact 15-min retail price (Nord Pool FI * VAT 25.5% + margin + day/night transfer).
 *    That paid cost is added to the battery's energy inventory (inv_kwh, inv_cost_eur).
 *  - Realized profit is ONLY booked when stored energy is actually DISCHARGED:
 *      Realized Net Profit = (Self-Consume Savings + Grid Feed-In Revenue) - Exact Paid Cost of Discharged Energy (COGS)
 *  - No guessed "SoC delta adjustment": charging overnight shows 0.00 € realized profit until
 *    the stored energy is discharged during expensive hours, at which point the exact spread
 *    between discharge value and actual paid charging cost (incl. VAT, transfer & losses) is realized.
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
  const sellPriceCents = Math.max(0, spotVat0Cents - (optCfg.sellFeeCentsKwh ?? 0.25));

  return { buyPriceCents, sellPriceCents, spotVat0Cents, transferCents, isNight };
}

/**
 * Calculate and persist exact realized Victron ESS profit & inventory cost basis for 'YYYY-MM-DD'.
 * Pass optional `openingInv` ({ kwh, costEur }) when running sequentially across multiple days.
 */
function calculateDay(dateStr, openingInv = null) {
  const { start, end } = getDayBounds(dateStr);
  const now = Date.now();
  const isPastDay = end < now;
  const effectiveEnd = isPastDay ? end : Math.min(end, now);

  if (start >= effectiveEnd) return null;

  const lookback = start - 15 * 60 * 1000;
  const battPowerHist = db.getTopicHistory('victron/battery/power', lookback, effectiveEnd);
  const socHist = db.getTopicHistory('victron/battery/soc', lookback, effectiveEnd);
  const gridPowerHist = db.getTopicHistory('victron/grid/power', lookback, effectiveEnd);
  const invAcInHist = db.getTopicHistory('victron/inverter/ac_in_power', lookback, effectiveEnd);
  const invAcOutHist = db.getTopicHistory('victron/inverter/ac_out_power', lookback, effectiveEnd);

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

  // Fetch 15-min Nord Pool prices covering previous night + this day,
  // and fill any missing historical slots from herrfors_readings (exact 15-min VAT-0 spot price * 10 = EUR/MWh)
  const priceWindowStart = start - 10 * 3600000;
  const priceWindowEnd = effectiveEnd + 3600000;
  const npPrices = db.db
    .prepare(
      `SELECT start_time, end_time, price FROM nordpool_prices
       WHERE start_time >= ? AND start_time <= ?
       ORDER BY start_time ASC`
    )
    .all(priceWindowStart, priceWindowEnd);

  let prices = npPrices;
  const npInDay = npPrices.filter((p) => p.start_time >= start && p.start_time <= effectiveEnd).length;
  if (npInDay < 24) {
    const vatMult = 1 + (Number(costSettings.vat_percent) || 25.5) / 100;
    const hfRows = db.db
      .prepare(
        `SELECT start_time, end_time, price, price_with_vat FROM herrfors_readings
         WHERE start_time >= ? AND start_time <= ? AND (price IS NOT NULL OR price_with_vat IS NOT NULL)
         ORDER BY start_time ASC`
      )
      .all(priceWindowStart, priceWindowEnd);

    if (hfRows.length > 0) {
      const merged = new Map();
      for (const h of hfRows) {
        const vat0Cents =
          h.price != null && isFinite(Number(h.price))
            ? Number(h.price)
            : Number(h.price_with_vat) / vatMult;
        if (isFinite(vat0Cents)) {
          merged.set(h.start_time, {
            start_time: h.start_time,
            end_time: h.end_time || h.start_time + 900000,
            price: vat0Cents * 10, // snt/kWh VAT 0% -> EUR/MWh
          });
        }
      }
      // Prefer official Nord Pool rows when both exist
      for (const p of npPrices) {
        merged.set(p.start_time, p);
      }
      prices = Array.from(merged.values()).sort((a, b) => a.start_time - b.start_time);
    }
  }

  const dayPrices = prices.filter((p) => p.start_time >= start && p.start_time <= effectiveEnd);
  const fallbackEurMwh =
    dayPrices.length > 0
      ? dayPrices.reduce((a, p) => a + p.price, 0) / dayPrices.length
      : prices.length > 0
      ? prices.reduce((a, p) => a + p.price, 0) / prices.length
      : 50;

  // Estimate fallback night charging unit cost (EUR per DC kWh) only used for initial pre-ledger battery charge
  const nightWindowPrices = prices.filter((p) => {
    const h = new Date(p.start_time).getHours();
    return p.start_time >= start - 8 * 3600000 && p.start_time <= start + 7 * 3600000 && (h >= 22 || h < 7);
  });
  let fallbackUnitCostEurPerDcKwh = 0.085;
  if (nightWindowPrices.length > 0) {
    const avgNightBuyCents =
      nightWindowPrices.reduce(
        (acc, p) => acc + getTariffForTimestamp(p.price, p.start_time, costSettings, optCfg).buyPriceCents,
        0
      ) / nightWindowPrices.length;
    fallbackUnitCostEurPerDcKwh = Math.max(0.01, avgNightBuyCents / etaCh / 100);
  }

  // Opening SoC & opening battery energy inventory (carried continuously from previous day)
  const socStartPct = inDaySocSamples.length > 0 ? round(inDaySocSamples[0].value, 1) : null;
  const socEndPct =
    inDaySocSamples.length > 0 ? round(inDaySocSamples[inDaySocSamples.length - 1].value, 1) : null;

  let invKwh = 0;
  let invCostEur = 0;

  if (openingInv && isFinite(openingInv.kwh) && isFinite(openingInv.costEur)) {
    invKwh = Math.max(0, openingInv.kwh);
    invCostEur = Math.max(0, openingInv.costEur);
  } else {
    const prevRow = db.getVictronPreviousDailyProfit ? db.getVictronPreviousDailyProfit(dateStr) : null;
    if (prevRow && prevRow.inv_end_kwh != null && prevRow.inv_end_cost_eur != null) {
      invKwh = Math.max(0, Number(prevRow.inv_end_kwh));
      invCostEur = Math.max(0, Number(prevRow.inv_end_cost_eur));
    } else if (socStartPct !== null && socStartPct > 0) {
      // Very first day of ledger: seed initial energy already sitting in battery using prior night tariff
      invKwh = (socStartPct / 100) * capacityKwh;
      invCostEur = invKwh * fallbackUnitCostEurPerDcKwh;
    }
  }

  const SLOT_MS = 15 * 60 * 1000;
  let slotStart = start;

  let chargeAcKwh = 0;
  let chargeDcKwh = 0;
  let dischargeDcKwh = 0;
  let selfConsumeKwh = 0;
  let feedInKwh = 0;

  let chargeCostEur = 0;
  let realizedCogsEur = 0;
  let selfConsumeSavingsEur = 0;
  let feedInRevenueEur = 0;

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

      const acInW = getAverageInWindow(invAcInHist, slotStart, slotEnd);
      const acOutW = getAverageInWindow(invAcOutHist, slotStart, slotEnd);

      if (battW > 20) {
        // CHARGING: Measure real AC power drawn for battery charging (ac_in - ac_out) when valid
        const dcKwh = (battW * hours) / 1000;
        let acChargeW = battW / etaCh;
        if (acInW !== null && acOutW !== null) {
          const measuredAcChargeW = acInW - acOutW;
          if (measuredAcChargeW >= battW * 0.85 && measuredAcChargeW <= battW * 1.4) {
            acChargeW = measuredAcChargeW;
          }
        }
        const acKwh = (acChargeW * hours) / 1000;
        const slotChargeCostEur = (acKwh * buyPriceCents) / 100;

        chargeDcKwh += dcKwh;
        chargeAcKwh += acKwh;
        chargeCostEur += slotChargeCostEur;

        // Add purchased energy & exact paid cost (incl. VAT, margin, transfer & charge loss) into battery inventory
        invKwh += dcKwh;
        invCostEur += slotChargeCostEur;

        // Keep inventory kWh bounded by physical battery capacity while preserving exact unit cost
        if (invKwh > capacityKwh) {
          const unitCost = invCostEur / invKwh;
          invKwh = capacityKwh;
          invCostEur = invKwh * unitCost;
        }
      } else if (battW < -20) {
        // DISCHARGING: Measure real AC power delivered by inverter (ac_out - ac_in) when valid
        const dcKwh = (Math.abs(battW) * hours) / 1000;
        let acDischargeW = Math.abs(battW) * etaDis;
        if (acInW !== null && acOutW !== null) {
          const measuredAcDisW = acOutW - acInW;
          if (measuredAcDisW >= 15 && measuredAcDisW <= Math.abs(battW) * 1.05) {
            acDischargeW = measuredAcDisW;
          }
        }
        const acKwh = (acDischargeW * hours) / 1000;
        dischargeDcKwh += dcKwh;

        // Distinguish true 3-phase grid export (utility sale) vs 3-phase net-metered self-consumption
        const gridW = getAverageInWindow(gridPowerHist, slotStart, slotEnd);
        const exportW = gridW !== null && gridW < -15 ? Math.abs(gridW) : 0;

        const slotFeedInKwh = Math.min(acKwh, (exportW * hours) / 1000);
        const slotSelfConsumeKwh = Math.max(0, acKwh - slotFeedInKwh);

        feedInKwh += slotFeedInKwh;
        selfConsumeKwh += slotSelfConsumeKwh;

        feedInRevenueEur += (slotFeedInKwh * sellPriceCents) / 100;
        selfConsumeSavingsEur += (slotSelfConsumeKwh * buyPriceCents) / 100;

        // Deduct exact paid cost (COGS) of the discharged energy from battery inventory
        if (invKwh >= 0.02) {
          const unitCost = invCostEur / invKwh;
          const fromInv = Math.min(invKwh, dcKwh);
          const costFromInv = fromInv * unitCost;
          const remainderKwh = Math.max(0, dcKwh - fromInv);
          const slotCogsEur = costFromInv + remainderKwh * unitCost;

          realizedCogsEur += slotCogsEur;
          invKwh = Math.max(0, invKwh - fromInv);
          invCostEur = Math.max(0, invCostEur - costFromInv);
        } else {
          realizedCogsEur += dcKwh * fallbackUnitCostEurPerDcKwh;
        }
      }
    }

    slotStart += SLOT_MS;
  }

  // Gently resync inventory kWh drift if SoC is clearly near empty (< 5%) while preserving unit cost
  if (socEndPct !== null && socEndPct <= 5 && invKwh > capacityKwh * 0.1) {
    const unitCost = invKwh > 0 ? invCostEur / invKwh : fallbackUnitCostEurPerDcKwh;
    invKwh = (socEndPct / 100) * capacityKwh;
    invCostEur = invKwh * unitCost;
  }

  const invAvgCentsKwh = invKwh > 0.05 ? round((invCostEur / invKwh) * 100, 2) : null;

  const avgChargeCentsKwh =
    chargeAcKwh > 0.05 ? round((chargeCostEur / chargeAcKwh) * 100, 2) : null;
  const avgSelfConsumeCentsKwh =
    selfConsumeKwh > 0.05 ? round((selfConsumeSavingsEur / selfConsumeKwh) * 100, 2) : null;
  const avgFeedInCentsKwh =
    feedInKwh > 0.05 ? round((feedInRevenueEur / feedInKwh) * 100, 2) : null;

  // Battery throughput wear & cycle count (1 full cycle = capacityKwh discharged)
  const throughputKwh = (chargeDcKwh + dischargeDcKwh) / 2;
  const cycles = capacityKwh > 0 ? throughputKwh / capacityKwh : 0;
  const batteryWearEur = (throughputKwh * wearCentsKwh) / 100;

  // Exact realized net profit = discharge value (savings + feed-in) - exact paid charging cost of discharged energy
  const grossDischargeValueEur = selfConsumeSavingsEur + feedInRevenueEur;
  const realizedNetProfitEur = grossDischargeValueEur - realizedCogsEur;
  const realizedNetAfterWearEur = realizedNetProfitEur - batteryWearEur;
  const cashflowNetEur = grossDischargeValueEur - chargeCostEur;

  // Store exact inventory value delta (chargeCostEur - realizedCogsEur) in soc_delta_value_eur for compatibility
  const invDeltaCostEur = chargeCostEur - realizedCogsEur;

  const row = {
    date: dateStr,
    charge_ac_kwh: round(chargeAcKwh, 3),
    charge_dc_kwh: round(chargeDcKwh, 3),
    discharge_dc_kwh: round(dischargeDcKwh, 3),
    self_consume_kwh: round(selfConsumeKwh, 3),
    feed_in_kwh: round(feedInKwh, 3),
    charge_cost_eur: round(chargeCostEur, 2),
    realized_cogs_eur: round(realizedCogsEur, 2),
    self_consume_savings_eur: round(selfConsumeSavingsEur, 2),
    feed_in_revenue_eur: round(feedInRevenueEur, 2),
    soc_start_pct: socStartPct,
    soc_end_pct: socEndPct,
    soc_delta_value_eur: round(invDeltaCostEur, 2),
    battery_wear_eur: round(batteryWearEur, 2),
    inv_end_kwh: round(invKwh, 3),
    inv_end_cost_eur: round(invCostEur, 2),
    inv_avg_cents_kwh: invAvgCentsKwh,
    cashflow_net_eur: round(cashflowNetEur, 2),
    net_profit_eur: round(realizedNetProfitEur, 2),
    net_profit_after_wear_eur: round(realizedNetAfterWearEur, 2),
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

/**
 * Recalculate past N days chronologically so battery inventory cost basis carries accurately day-to-day.
 */
function recalculateRecentDays(days = 30) {
  const now = new Date();
  const startDay = new Date(now);
  startDay.setDate(now.getDate() - days);
  const startDateStr = toLocalDateStr(startDay);

  // Seed from day immediately before our recalculation window if it exists
  let runningInv = null;
  const beforeRow = db.getVictronPreviousDailyProfit
    ? db.getVictronPreviousDailyProfit(startDateStr)
    : null;
  if (beforeRow && beforeRow.inv_end_kwh != null && beforeRow.inv_end_cost_eur != null) {
    runningInv = {
      kwh: Number(beforeRow.inv_end_kwh),
      costEur: Number(beforeRow.inv_end_cost_eur),
    };
  }

  const results = [];
  for (let i = days; i >= 0; i--) {
    const d = new Date(now);
    d.setDate(now.getDate() - i);
    const dateStr = toLocalDateStr(d);
    try {
      const r = calculateDay(dateStr, runningInv);
      if (r) {
        results.push(r);
        if (r.inv_end_kwh != null && r.inv_end_cost_eur != null) {
          runningInv = {
            kwh: Number(r.inv_end_kwh),
            costEur: Number(r.inv_end_cost_eur),
          };
        }
      }
    } catch (err) {
      console.error(`[Victron-Profit] Failed to calculate ${dateStr}:`, err.message);
    }
  }
  return results;
}

function aggregateRows(rows) {
  const sum = (k) => rows.reduce((a, r) => a + (Number(r[k]) || 0), 0);
  const chargeAcKwh = sum('charge_ac_kwh');
  const chargeDcKwh = sum('charge_dc_kwh');
  const dischargeDcKwh = sum('discharge_dc_kwh');
  const selfConsumeKwh = sum('self_consume_kwh');
  const feedInKwh = sum('feed_in_kwh');
  const chargeCostEur = sum('charge_cost_eur');
  const realizedCogsEur = sum('realized_cogs_eur');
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
    charge_dc_kwh: round(chargeDcKwh, 2),
    discharge_dc_kwh: round(dischargeDcKwh, 2),
    self_consume_kwh: round(selfConsumeKwh, 2),
    feed_in_kwh: round(feedInKwh, 2),
    charge_cost_eur: round(chargeCostEur, 2),
    realized_cogs_eur: round(realizedCogsEur, 2),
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

  // If previous day lacks inventory columns (first run after upgrade), backfill recent 30 days once
  const prevRow = db.getVictronPreviousDailyProfit ? db.getVictronPreviousDailyProfit(todayStr) : null;
  if (prevRow && prevRow.inv_end_kwh == null) {
    recalculateRecentDays(30);
  } else {
    calculateDay(todayStr);
  }

  const today = db.getVictronDailyProfit(todayStr) || {
    date: todayStr,
    charge_ac_kwh: 0,
    charge_dc_kwh: 0,
    discharge_dc_kwh: 0,
    self_consume_kwh: 0,
    feed_in_kwh: 0,
    charge_cost_eur: 0,
    realized_cogs_eur: 0,
    self_consume_savings_eur: 0,
    feed_in_revenue_eur: 0,
    soc_start_pct: null,
    soc_end_pct: null,
    soc_delta_value_eur: 0,
    battery_wear_eur: 0,
    inv_end_kwh: null,
    inv_end_cost_eur: null,
    inv_avg_cents_kwh: null,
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
    charge_dc_kwh: allTimeRaw?.charge_dc_kwh || 0,
    discharge_dc_kwh: allTimeRaw?.discharge_dc_kwh || 0,
    self_consume_kwh: allTimeRaw?.self_consume_kwh || 0,
    feed_in_kwh: allTimeRaw?.feed_in_kwh || 0,
    charge_cost_eur: allTimeRaw?.charge_cost_eur || 0,
    realized_cogs_eur: allTimeRaw?.realized_cogs_eur || 0,
    self_consume_savings_eur: allTimeRaw?.self_consume_savings_eur || 0,
    feed_in_revenue_eur: allTimeRaw?.feed_in_revenue_eur || 0,
    soc_delta_value_eur: allTimeRaw?.soc_delta_value_eur || 0,
    battery_wear_eur: allTimeRaw?.battery_wear_eur || 0,
    cashflow_net_eur: allTimeRaw?.cashflow_net_eur || 0,
    net_profit_eur: allTimeRaw?.net_profit_eur || 0,
    net_profit_after_wear_eur: allTimeRaw?.net_profit_after_wear_eur || 0,
    cycles: allTimeRaw?.cycles || 0,
  };

  // Current battery energy inventory summary (latest day with inventory data)
  const optPlan = victronEssOptimizer.getPlan();
  const optCfg = victronEssOptimizer.getConfig();
  const costSettings = db.getCostSettings();
  const victronStatus = victronClient.getStatus();
  const capacityKwh = victronStatus?.battery?.estimatedCapacityKwh || 32.2;
  const etaDis = Math.sqrt(optCfg.roundTripEfficiency || 0.88);

  const latestInvRow =
    today.inv_end_kwh != null
      ? today
      : [...daily].reverse().find((r) => r.inv_end_kwh != null) || null;

  const storedKwh = latestInvRow ? round(Number(latestInvRow.inv_end_kwh), 2) : 0;
  const storedCostEur = latestInvRow ? round(Number(latestInvRow.inv_end_cost_eur), 2) : 0;
  const avgDcCostCentsKwh =
    latestInvRow && latestInvRow.inv_avg_cents_kwh != null
      ? round(Number(latestInvRow.inv_avg_cents_kwh), 2)
      : storedKwh > 0.1
      ? round((storedCostEur / storedKwh) * 100, 2)
      : null;

  // Measured efficiency from recorded DC/AC charge & discharge ratios
  const measuredChargeEff =
    allTime.charge_ac_kwh > 2 && allTime.charge_dc_kwh > 2
      ? Math.min(0.99, allTime.charge_dc_kwh / allTime.charge_ac_kwh)
      : null;
  const totalDisAcKwh = allTime.self_consume_kwh + allTime.feed_in_kwh;
  const measuredDischargeEff =
    allTime.discharge_dc_kwh > 2 && totalDisAcKwh > 2
      ? Math.min(0.99, totalDisAcKwh / allTime.discharge_dc_kwh)
      : null;
  const measuredRoundTripEffPct =
    measuredChargeEff && measuredDischargeEff
      ? round(measuredChargeEff * measuredDischargeEff * 100, 1)
      : null;

  const effDisForBreakeven = measuredDischargeEff || etaDis;
  const effectiveAcOutCostCentsKwh =
    avgDcCostCentsKwh != null ? round(avgDcCostCentsKwh / effDisForBreakeven, 2) : null;

  // ROI & projection metrics — based on realized daily average over all operational days since production start
  const { investmentEur } = getInvestmentConfig();
  const activeRealizedDays = daily.filter(
    (r) => r.samples_count > 0 && (r.self_consume_kwh > 0.5 || r.feed_in_kwh > 0.5)
  );
  // Count calendar days from the first production discharge day up to today (includes quiet HOLD/charge days!)
  const firstProdDate = activeRealizedDays.length > 0 ? activeRealizedDays[0].date : null;
  let operationalDays = 0;
  if (firstProdDate) {
    const startMs = getDayBounds(firstProdDate).start;
    const todayStartMs = getDayBounds(todayStr).start;
    operationalDays = Math.max(1, Math.round((todayStartMs - startMs) / 86400000) + 1);
  }

  let estimatedDailyProfitEur = 0;
  let projectionSource = 'forecast';

  if (operationalDays >= 1 && allTime.net_profit_eur > 0) {
    // True realized daily average across all operational days (discharge days + quiet hold/charge days)
    estimatedDailyProfitEur = round(allTime.net_profit_eur / operationalDays, 2);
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
    accountingMethod: 'exact_inventory_cogs',
    today,
    yesterday,
    last7Days,
    month,
    allTime,
    daily,
    months,
    inventory: {
      storedKwh,
      storedCostEur,
      avgDcCostCentsKwh,
      effectiveAcOutCostCentsKwh,
      measuredChargeEffPct: measuredChargeEff ? round(measuredChargeEff * 100, 1) : null,
      measuredDischargeEffPct: measuredDischargeEff ? round(measuredDischargeEff * 100, 1) : null,
      measuredRoundTripEffPct,
    },
    investment: {
      investmentEur,
      recoveredEur: round(allTime.net_profit_eur, 2),
      recoveredPct,
      estimatedDailyProfitEur,
      estimatedAnnualProfitEur,
      paybackYears,
      projectionSource,
      activeRealizedDays: activeRealizedDays.length,
      operationalDays,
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
      recalculateRecentDays(30);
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
