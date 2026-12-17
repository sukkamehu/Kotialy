export type TuyaDeviceType = 
  | 'sauna_switch'
  | 'climate'
  | 'water_leak'
  | 'smoke_detector'
  | 'door'
  | 'gateway'
  | 'switch'
  | 'meter_switch'
  | 'light'
  | 'unknown';

export interface TuyaDevice {
  id: string;
  name: string;
  type: TuyaDeviceType;
  category: string;
  model: string;
  product_name: string;
  online: boolean;
  ip?: string;
  properties: {
    switch_1?: boolean;
    switch_led?: boolean;
    state?: boolean | string;
    temperature?: number;
    humidity?: number;
    battery?: number | null;
    leak_detected?: boolean;
    smoke_detected?: boolean;
    co_detected?: boolean;
    gas_detected?: boolean;
    alarm_active?: boolean;
    alarm_kind?: 'smoke' | 'co' | 'gas' | 'normal';
    is_open?: boolean;
    bright_value?: number;
    temp_value?: number;
    work_mode?: string;
    colour_data?: { h: number; s: number; v: number };
    mode?: string;
    [key: string]: any;
  };
  raw_status?: Record<string, any>;
  update_time: number;
}

export interface SaunaSession {
  id?: number;
  startTime: number;
  endTime?: number | null;
  durationMinutes: number;
  energyKwh: number;
  costEur: number;
  avgPriceCents?: number;
  peakTemp?: number | null;
  isLive?: boolean;
}

export interface SaunaYearlyStats {
  year: number;
  count: number;
  totalKwh: number;
  totalEur: number;
  avgDurationMinutes: number;
  avgKwhPerSession: number;
  avgEurPerSession: number;
  avgPriceCentsKwh?: number;
}

export interface SaunaState {
  id: string;
  name: string;
  isOn: boolean;
  startedAt: number | null;
  autoOffAt: number | null;
  durationMinutes: number;
  scheduledStartAt?: number | null;
  scheduledDurationMinutes?: number | null;
  temperature: number | null;
  humidity: number | null;
  power?: number | null;
  voltage?: number | null;
  current?: number | null;
  energy?: number | null;
  remainingMinutes: number;
  remainingSeconds: number;
  scheduledRemainingSeconds?: number;
  maxHours: number;
  maxMinutes: number;
  lastSeen: number | null;
  lastAction: string | null;
  doorOpen?: boolean | null;
  doorBattery?: number | null;
  doorUpdatedAt?: number | null;
  session?: SaunaSession | null;
  yearlyStats?: SaunaYearlyStats | null;
}

export interface TuyaStatusResponse {
  ok: boolean;
  configured: boolean;
  devices: TuyaDevice[];
  sauna: SaunaState;
  ts: number;
}

