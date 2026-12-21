export interface VictronPhaseMetrics {
  power: number | null;
  voltage: number | null;
  current: number | null;
  frequency?: number | null;
}

export interface VictronAlarm {
  key: string;
  label: string;
  level: 'warning' | 'alarm';
  code: number;
}

export interface VictronStatus {
  enabled: boolean;
  connected: boolean;
  controlEnabled: boolean;
  host: string;
  port: number;
  protocol: 'mqtts' | 'mqtt' | string;
  portalId: string | null;
  firmwareVersion: string | null;
  lastReceivedAt: number | null;
  lastError: string | null;
  battery: {
    instance: string | null;
    connected: boolean;
    productName: string | null;
    soc: number | null;
    soh: number | null;
    voltage: number | null;
    current: number | null;
    power: number | null;
    temperature: number | null;
    state: 'charging' | 'discharging' | 'idle' | 'unknown';
    installedCapacityAh: number | null;
    estimatedCapacityKwh: number | null;
    remainingKwh: number | null;
    minCellVoltage: number | null;
    maxCellVoltage: number | null;
    cellDeltaMv: number | null;
    minVoltageCellId: string | null;
    maxVoltageCellId: string | null;
    minCellTemp: number | null;
    maxCellTemp: number | null;
    modulesOnline: number | null;
    modulesOffline: number | null;
    modulesBlockingCharge: number | null;
    modulesBlockingDischarge: number | null;
    maxChargeCurrent: number | null;
    maxDischargeCurrent: number | null;
    maxChargeVoltage: number | null;
    alarms: VictronAlarm[];
  };
  inverter: {
    instance: string | null;
    connected: boolean;
    productName: string | null;
    stateCode: number | null;
    stateLabel: string;
    modeCode: number | null;
    modeLabel: string;
    phases: number;
    nominalPowerW: number | null;
    acInConnected: boolean;
    currentLimitA: number | null;
    acInPower: number | null;
    acOutPower: number | null;
    dcPower: number | null;
    dcVoltage: number | null;
    dcCurrent: number | null;
    acIn: {
      l1: VictronPhaseMetrics | null;
      l2: VictronPhaseMetrics | null;
      l3: VictronPhaseMetrics | null;
    };
    acOut: {
      l1: VictronPhaseMetrics | null;
      l2: VictronPhaseMetrics | null;
      l3: VictronPhaseMetrics | null;
    };
    energy: {
      acInToInverterKwh: number | null;
      inverterToAcInKwh: number | null;
      acInToAcOutKwh: number | null;
      inverterToAcOutKwh: number | null;
    } | null;
    alarms: VictronAlarm[];
  };
  grid: {
    instance: string | null;
    connected: boolean;
    productName: string | null;
    serial: string | null;
    power: number | null;
    frequency: number | null;
    energyForwardKwh: number | null;
    energyReverseKwh: number | null;
    l1: VictronPhaseMetrics | null;
    l2: VictronPhaseMetrics | null;
    l3: VictronPhaseMetrics | null;
  };
  system: {
    stateCode: number | null;
    stateLabel: string;
    acConsumptionPower: number;
    acConsumptionL1: number;
    acConsumptionL2: number;
    acConsumptionL3: number;
    pvPower: number;
    chargeDisabled: boolean;
    dischargeDisabled: boolean;
    lowSoc: boolean;
    peakShaving: boolean;
  };
  ess: {
    hub4Mode: number | null;
    hub4ModeLabel: string;
    acPowerSetPoint: number | null;
    minSocLimit: number | null;
    activeSocLimit: number | null;
    batteryLifeState: number | null;
    maxChargePower: number | null;
    maxDischargePower: number | null;
    maxFeedInPower?: number | null;
    preventFeedback?: number | null;
    dynamicEssMode: number | null;
  };
  ts: number;
}

export type VictronOptimizerAction = 'CHARGE' | 'FEED_IN' | 'SELF_CONSUME' | 'HOLD';

export interface VictronOptimizerConfig {
  enabled: boolean;
  allowGridFeedIn: boolean;
  preferNightCharging: boolean;
  minSocPct: number;
  targetChargeSocPct: number;
  autoBalanceEnabled?: boolean;
  autoBalanceIntervalDays?: number;
  maxChargePowerW: number;
  maxDischargePowerW: number;
  maxFeedInPowerW: number;
  roundTripEfficiency: number;
  batteryWearCentsKwh: number;
  sellFeeCentsKwh: number;
  minDischargeSpotCents?: number;
  minFeedInSpotCents: number;
  nightStartHour: number;
  nightEndHour: number;
  baseHouseLoadKw: number;
  gridSetpointW: number;
}

export interface VictronOptimizerEssPayload {
  minSocLimit: number;
  maxChargePower: number;
  maxDischargePower: number;
  maxFeedInPower: number;
  preventFeedback: number;
  acPowerSetPoint: number;
}

export interface VictronOptimizerSlot {
  startTime: number;
  endTime: number;
  durationHours?: number;
  durationMinutes?: number;
  hour: number;
  isCurrent: boolean;
  isForecast?: boolean;
  isNight: boolean;
  spotVat0Cents: number;
  spotWithVatCents: number;
  transferCents: number;
  buyPriceCents: number;
  sellPriceCents: number;
  outdoorTempC: number | null;
  estimatedLoadKw: number;
  action: VictronOptimizerAction;
  actionLabel: string;
  actionShortLabel: string;
  actionColor: string;
  plannedPowerW: number;
  gridChargeKwh: number;
  selfConsumeKwh: number;
  feedInKwh: number;
  socStart: number;
  socEnd: number;
  reason: string;
}

export interface VictronOptimizerWindow {
  startTime: number;
  endTime: number;
  hours: number;
  totalKwh: number;
  avgPriceCents: number;
}

export interface VictronOptimizerPlan {
  computedAt: number;
  config: VictronOptimizerConfig;
  hardware: {
    capacityKwh: number;
    currentSoc: number;
    phases: number;
    currentLimitA: number | null;
    effectiveMaxChargeW: number;
    effectiveMaxDischargeW: number;
    effectiveMaxFeedInW: number;
    hwChargeCapReason: string | null;
  };
  horizonHours: number;
  resolution?: '15m' | '1h';
  hasTomorrowPrices: boolean;
  windForecastHours?: number;
  loadForecastSource?: 'vrm_blended' | 'weather_vilp' | string;
  currentQuarterSpotVat0Cents: number | null;
  currentDirective: {
    action: VictronOptimizerAction;
    actionLabel: string;
    actionShortLabel?: string;
    actionColor?: string;
    plannedPowerW: number;
    reason: string;
    safetyOverride?: string | null;
    essPayload: VictronOptimizerEssPayload;
    spotVat0Cents: number | null;
    buyPriceCents: number | null;
    sellPriceCents: number | null;
  };
  manualOverride?: {
    active: boolean;
    action: VictronOptimizerAction | null;
    until: number;
    remainingMin: number;
  };
  autoBalance?: {
    enabled: boolean;
    intervalDays: number;
    lastFullChargeTs: number | null;
    daysSinceFull: number | null;
    due: boolean;
    nextDueAt: number;
  };
  emergencyLock?: {
    active: boolean;
    reason: string;
    triggeredAt: number | null;
    devices: string[];
  };
  execution: {
    state: 'INIT' | 'ACTIVE' | 'EMERGENCY_SHUTDOWN' | 'LOCKED_READ_ONLY' | 'OFFLINE' | 'DISABLED' | 'ERROR';
    ts: number | null;
    appliedWrites: Array<{ topic: string; value: number }>;
    message: string;
    safetyOverride: string | null;
  };
  summary: {
    totalChargeKwh: number;
    totalSelfConsumeKwh: number;
    totalFeedInKwh: number;
    avgChargeBuyPriceCents: number | null;
    avgFeedInSellPriceCents: number | null;
    avgSelfConsumeSavedCents: number | null;
    baselineCostEur: number;
    optimizedCostEur: number;
    estimatedNetSavingsEur: number;
    estimatedFeedInRevenueEur: number;
    nextChargeWindow: VictronOptimizerWindow | null;
    nextFeedInWindow: VictronOptimizerWindow | null;
    breakevenFeedInSpotCents: number | null;
    avgOutdoorTempC: number | null;
    totalForecastLoadKwh: number;
  };
  slots: VictronOptimizerSlot[];
}

export interface VictronDailyProfitRow {
  date: string;
  charge_ac_kwh: number;
  charge_dc_kwh?: number;
  discharge_dc_kwh?: number;
  self_consume_kwh: number;
  feed_in_kwh: number;
  charge_cost_eur: number;
  realized_cogs_eur?: number;
  self_consume_savings_eur: number;
  feed_in_revenue_eur: number;
  soc_start_pct: number | null;
  soc_end_pct: number | null;
  soc_delta_value_eur: number;
  battery_wear_eur: number;
  inv_end_kwh?: number | null;
  inv_end_cost_eur?: number | null;
  inv_avg_cents_kwh?: number | null;
  cashflow_net_eur: number;
  net_profit_eur: number;
  net_profit_after_wear_eur: number;
  avg_charge_cents_kwh: number | null;
  avg_self_consume_cents_kwh: number | null;
  avg_feed_in_cents_kwh: number | null;
  cycles: number;
  samples_count: number;
  is_final?: number;
  updated_at?: number;
}

export interface VictronProfitAggregate {
  days_count: number;
  month?: string;
  first_date?: string | null;
  last_date?: string | null;
  charge_ac_kwh: number;
  charge_dc_kwh?: number;
  discharge_dc_kwh?: number;
  self_consume_kwh: number;
  feed_in_kwh: number;
  charge_cost_eur: number;
  realized_cogs_eur?: number;
  self_consume_savings_eur: number;
  feed_in_revenue_eur: number;
  soc_delta_value_eur: number;
  battery_wear_eur: number;
  cashflow_net_eur: number;
  net_profit_eur: number;
  net_profit_after_wear_eur: number;
  avg_charge_cents_kwh?: number | null;
  avg_self_consume_cents_kwh?: number | null;
  avg_feed_in_cents_kwh?: number | null;
  cycles: number;
}

export interface VictronProfitSummary {
  accountingMethod?: string;
  today: VictronDailyProfitRow;
  yesterday: VictronDailyProfitRow | null;
  last7Days: VictronProfitAggregate;
  month: VictronProfitAggregate;
  allTime: VictronProfitAggregate;
  daily: VictronDailyProfitRow[];
  months: VictronProfitAggregate[];
  inventory?: {
    storedKwh: number;
    storedCostEur: number;
    avgDcCostCentsKwh: number | null;
    effectiveAcOutCostCentsKwh: number | null;
    measuredChargeEffPct: number | null;
    measuredDischargeEffPct: number | null;
    measuredRoundTripEffPct: number | null;
  };
  investment: {
    investmentEur: number;
    recoveredEur: number;
    recoveredPct: number | null;
    estimatedDailyProfitEur: number;
    estimatedAnnualProfitEur: number;
    paybackYears: number | null;
    projectionSource: 'realized' | 'optimizer_plan' | 'forecast' | string;
    activeRealizedDays: number;
  };
  pricing: {
    capacityKwh: number;
    vatPercent: number;
    marginCentsKwh: number;
    transferMode: string;
    transferDayCentsKwh: number;
    transferNightCentsKwh: number;
    sellFeeCentsKwh: number;
    roundTripEfficiency: number;
    batteryWearCentsKwh: number;
  };
  ts: number;
}

export interface VictronVrmPeriodTotals {
  gridFromKwh: number;
  gridToKwh: number;
  consumptionKwh: number;
  solarKwh: number;
}

export interface VictronVrmStatus {
  configured: boolean;
  connected: boolean;
  tokenPreview: string | null;
  useForecastInOptimizer: boolean;
  siteId: number | null;
  siteName: string | null;
  identifier: string | null;
  timezone: string | null;
  timezoneMismatch: boolean;
  lastFetchedAt: number | null;
  lastError: string | null;
  overallStats: {
    today: VictronVrmPeriodTotals;
    week: VictronVrmPeriodTotals;
    month: VictronVrmPeriodTotals;
    year: VictronVrmPeriodTotals;
  } | null;
  forecast: {
    hoursCount: number;
    total24hConsumptionKwh: number;
    total24hSolarKwh: number;
    isUsableForOptimizer: boolean;
  };
  alarms: Array<{
    id: string;
    description: string;
    startedAt: number | null;
  }>;
}
