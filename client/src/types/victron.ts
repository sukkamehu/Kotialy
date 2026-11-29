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
    dynamicEssMode: number | null;
  };
  ts: number;
}
