import { useState, useEffect, useMemo, useRef } from 'react';
import { apiFetch } from '../lib/api';
import { useRtl433 } from '../hooks/useRtl433';
import {
  getRtlDeviceDisplayName,
  getRtlStructureKey,
  getStableSensorColor,
  stableSortRtlDevices,
} from '../lib/sensorUtils';
import {
  LineChart, Line, XAxis, YAxis, CartesianGrid, Tooltip,
  ResponsiveContainer, ReferenceLine,
} from 'recharts';

interface ChartTopicConfig {
  key: string;
  label: string;
  color: string;
  unit: string;
  yAxisId: 'left' | 'right';
  dash?: string;
  category: 'vilp' | 'smartlife' | 'tapo' | 'electricity' | 'rf433' | 'victron';
}

const BASELINE_POWER_KW = 0.55;
const BASELINE_POWER_W = BASELINE_POWER_KW * 1000;

const CHART_TOPICS: ChartTopicConfig[] = [
  // ─── VILP & Lämmitys ──────────────────────────────────────────
  { key: 'main/Outside_Temp', label: 'VILP Ulkolämpö', color: '#22d3ee', unit: '°C', yAxisId: 'left', category: 'vilp' },
  { key: 'weather_temp', label: '🌤️ Sääennuste', color: '#06b6d4', unit: '°C', yAxisId: 'left', dash: '3 3', category: 'vilp' },
  { key: 'main/Main_Inlet_Temp', label: 'Tulo', color: '#38bdf8', unit: '°C', yAxisId: 'left', category: 'vilp' },
  { key: 'main/Main_Outlet_Temp', label: 'Meno', color: '#f59e0b', unit: '°C', yAxisId: 'left', category: 'vilp' },
  { key: 'main/DHW_Temp', label: 'Käyttövesi', color: '#10b981', unit: '°C', yAxisId: 'left', category: 'vilp' },
  { key: 'main/Buffer_Temp', label: 'Puskuri', color: '#a78bfa', unit: '°C', yAxisId: 'left', category: 'vilp' },
  { key: 'main/Heat_Request_Temp_With_Buffer', label: '🎯 Pyynti puskurin kanssa', color: '#c084fc', unit: '°C', yAxisId: 'left', dash: '3 3', category: 'vilp' },
  { key: 'main/Compressor_Freq', label: 'Komp. Hz', color: '#fb923c', unit: 'Hz', yAxisId: 'right', category: 'vilp' },
  { key: 'main/Heat_Power_Consumption', label: 'VILP Ottoteho', color: '#f43f5e', unit: 'W', yAxisId: 'right', category: 'vilp' },
  { key: 'main/Heat_Power_Production', label: 'Lämmitysteho', color: '#f97316', unit: 'W', yAxisId: 'right', category: 'vilp' },
  { key: 'main/Pump_Flow', label: 'Virtaus', color: '#34d399', unit: 'L/min', yAxisId: 'right', category: 'vilp' },
  { key: 'main/Defrosting_State', label: '❄️ Sulatus', color: '#67e8f9', unit: '', yAxisId: 'right', dash: '3 3', category: 'vilp' },
  { key: 'main/Quiet_Mode_Actual_State', label: '🤫 Hiljainen tila (toteutunut)', color: '#818cf8', unit: '', yAxisId: 'right', dash: '2 2', category: 'vilp' },

  // ─── Mitsubishi ILP Ilmalämpöpumput ───────────────────────────
  { key: 'mitsubishi/mitsubishi_alakerta/current_temperature', label: '🛋️ ILP Alakerta huonelämpö', color: '#38bdf8', unit: '°C', yAxisId: 'left', category: 'smartlife' },
  { key: 'mitsubishi/mitsubishi_alakerta/target_temperature', label: '🎯 ILP Alakerta pyynti', color: '#0284c7', unit: '°C', yAxisId: 'left', dash: '3 3', category: 'smartlife' },
  { key: 'mitsubishi/mitsubishi_ylakerta/current_temperature', label: '🏠 ILP Yläkerta huonelämpö', color: '#c084fc', unit: '°C', yAxisId: 'left', category: 'smartlife' },
  { key: 'mitsubishi/mitsubishi_ylakerta/target_temperature', label: '🎯 ILP Yläkerta pyynti', color: '#9333ea', unit: '°C', yAxisId: 'left', dash: '3 3', category: 'smartlife' },

  // ─── Smart Life / Tuya Huone- ja ulkoanturit ──────────────────
  { key: 'tuya/sauna/temperature', label: '🧖‍♂️ Sauna lämpötila', color: '#f97316', unit: '°C', yAxisId: 'left', category: 'smartlife' },
  { key: 'tuya/sauna/humidity', label: '🧖‍♂️ Sauna kosteus', color: '#06b6d4', unit: '%', yAxisId: 'right', dash: '2 2', category: 'smartlife' },
  { key: 'tuya/alakerta/temperature', label: '🏠 Alakerta sisälämpö', color: '#e879f9', unit: '°C', yAxisId: 'left', category: 'smartlife' },
  { key: 'tuya/alakerta/humidity', label: '🏠 Alakerta kosteus', color: '#d946ef', unit: '%', yAxisId: 'right', dash: '2 2', category: 'smartlife' },
  { key: 'tuya/ylakerran_tyohuone/temperature', label: '💻 Yläkerran työhuone lämpö', color: '#a855f7', unit: '°C', yAxisId: 'left', category: 'smartlife' },
  { key: 'tuya/ylakerran_tyohuone/humidity', label: '💻 Työhuone kosteus', color: '#9333ea', unit: '%', yAxisId: 'right', dash: '2 2', category: 'smartlife' },
  { key: 'tuya/autotalli/temperature', label: '🚗 Autotalli lämpö', color: '#3b82f6', unit: '°C', yAxisId: 'left', category: 'smartlife' },
  { key: 'tuya/autotalli/humidity', label: '🚗 Autotalli kosteus', color: '#2563eb', unit: '%', yAxisId: 'right', dash: '2 2', category: 'smartlife' },
  { key: 'tuya/isovarasto/temperature', label: '📦 Isovarasto lämpö', color: '#fbbf24', unit: '°C', yAxisId: 'left', category: 'smartlife' },
  { key: 'tuya/isovarasto/humidity', label: '📦 Isovarasto kosteus', color: '#f59e0b', unit: '%', yAxisId: 'right', dash: '2 2', category: 'smartlife' },
  { key: 'tuya/pikkuvarasto/temperature', label: '📦 Pikkuvarasto lämpö', color: '#f97316', unit: '°C', yAxisId: 'left', category: 'smartlife' },
  { key: 'tuya/pikkuvarasto/humidity', label: '📦 Pikkuvarasto kosteus', color: '#ea580c', unit: '%', yAxisId: 'right', dash: '2 2', category: 'smartlife' },
  { key: 'tuya/temperature_humidity_sensor/temperature', label: '🌡️ T&H lisäanturi lämpö', color: '#f43f5e', unit: '°C', yAxisId: 'left', category: 'smartlife' },
  { key: 'tuya/temperature_humidity_sensor/humidity', label: '🌡️ T&H lisäanturi kosteus', color: '#e11d48', unit: '%', yAxisId: 'right', dash: '2 2', category: 'smartlife' },

  // ─── Sähkö & Pörssihinta ───────────────────────────────────────
  { key: 'herrfors_power', label: '🔌 Talon sähköteho (Herrfors)', color: '#ec4899', unit: 'W', yAxisId: 'right', category: 'electricity' },
  { key: 'baseline_power', label: '🎯 Baseline (0.55 kW)', color: '#10b981', unit: 'W', yAxisId: 'right', dash: '3 3', category: 'electricity' },
  { key: 'electricity_price', label: '⚡ Pörssisähkö', color: '#facc15', unit: 'snt/kWh', yAxisId: 'right', dash: '4 2', category: 'electricity' },
  { key: 'wind_price_forecast', label: '🔮 Hintaennuste (tuuli 5 vrk)', color: '#38bdf8', unit: 'snt/kWh', yAxisId: 'right', dash: '6 3', category: 'electricity' },
  { key: 'wind_price_locked_d1', label: '🎯 Lukittu ennuste (D+1)', color: '#f472b6', unit: 'snt/kWh', yAxisId: 'right', dash: '2 3', category: 'electricity' },
  { key: 'fi_wind_100m', label: '💨 Suomi tuuli-indeksi (100 m)', color: '#2dd4bf', unit: 'm/s', yAxisId: 'right', dash: '2 2', category: 'electricity' },

  // ─── Tapo-älypistorasiat ──────────────────────────────────────
  { key: 'tapo/total_power', label: '🔌 Tapo Yhteisteho', color: '#818cf8', unit: 'W', yAxisId: 'right', category: 'tapo' },
  { key: 'tapo/total_today_energy', label: '⚡ Tapo Yhteiskulutus tänään', color: '#6366f1', unit: 'kWh', yAxisId: 'right', category: 'tapo' },
  { key: 'tapo/isovarasto/power', label: '🔥 Isovarasto teho', color: '#fb923c', unit: 'W', yAxisId: 'right', category: 'tapo' },
  { key: 'tapo/isovarasto/energy', label: '⚡ Isovarasto kulutus', color: '#ea580c', unit: 'kWh', yAxisId: 'right', category: 'tapo' },
  { key: 'tapo/pikkuvarasto/power', label: '🔥 Pikkuvarasto teho', color: '#f97316', unit: 'W', yAxisId: 'right', category: 'tapo' },
  { key: 'tapo/pikkuvarasto/energy', label: '⚡ Pikkuvarasto kulutus', color: '#d97706', unit: 'kWh', yAxisId: 'right', category: 'tapo' },
  { key: 'tapo/pesukone/power', label: '🧺 Pesukone teho', color: '#0ea5e9', unit: 'W', yAxisId: 'right', category: 'tapo' },
  { key: 'tapo/pesukone/energy', label: '⚡ Pesukone kulutus', color: '#0284c7', unit: 'kWh', yAxisId: 'right', category: 'tapo' },
  { key: 'tapo/kuivausrumpu/power', label: '💨 Kuivausrumpu teho', color: '#c084fc', unit: 'W', yAxisId: 'right', category: 'tapo' },
  { key: 'tapo/kuivausrumpu/energy', label: '⚡ Kuivausrumpu kulutus', color: '#9333ea', unit: 'kWh', yAxisId: 'right', category: 'tapo' },
  { key: 'tapo/ilmanvaihtokone/power', label: '🌀 Ilmanvaihtokone teho', color: '#06b6d4', unit: 'W', yAxisId: 'right', category: 'tapo' },
  { key: 'tapo/ilmanvaihtokone/energy', label: '⚡ Ilmanvaihtokone kulutus', color: '#0891b2', unit: 'kWh', yAxisId: 'right', category: 'tapo' },

  // ─── Victron Akusto & MultiPlus-II ────────────────────────────
  { key: 'victron/battery/soc', label: '🔋 Akun varaustaso (SoC)', color: '#4ade80', unit: '%', yAxisId: 'right', category: 'victron' },
  { key: 'victron/battery/power', label: '⚡ Akkuteho', color: '#38bdf8', unit: 'W', yAxisId: 'right', category: 'victron' },
  { key: 'victron/battery/voltage', label: '🔌 Akun jännite', color: '#22d3ee', unit: 'V', yAxisId: 'right', category: 'victron' },
  { key: 'victron/battery/current', label: '〰️ Akkuvirta', color: '#34d399', unit: 'A', yAxisId: 'right', category: 'victron' },
  { key: 'victron/battery/temperature', label: '🌡️ Akun lämpötila', color: '#fb923c', unit: '°C', yAxisId: 'left', category: 'victron' },
  { key: 'victron/battery/cell_delta_mv', label: '⚖️ Kennoero (Δ mV)', color: '#facc15', unit: 'mV', yAxisId: 'right', dash: '2 2', category: 'victron' },
  { key: 'victron/inverter/ac_in_power', label: '⚡ MultiPlus AC-in', color: '#f59e0b', unit: 'W', yAxisId: 'right', category: 'victron' },
  { key: 'victron/inverter/ac_out_power', label: '🏠 MultiPlus AC-out', color: '#c084fc', unit: 'W', yAxisId: 'right', category: 'victron' },
  { key: 'victron/grid/power', label: '🏛️ Sähkömittari (yhteensä)', color: '#f43f5e', unit: 'W', yAxisId: 'right', category: 'victron' },
  { key: 'victron/grid/l1_power', label: '🏛️ Mittari L1 (MultiPlus)', color: '#fb7185', unit: 'W', yAxisId: 'right', dash: '3 3', category: 'victron' },
  { key: 'victron/grid/l2_power', label: '🏛️ Mittari L2', color: '#fda4af', unit: 'W', yAxisId: 'right', dash: '3 3', category: 'victron' },
  { key: 'victron/grid/l3_power', label: '🏛️ Mittari L3', color: '#e11d48', unit: 'W', yAxisId: 'right', dash: '3 3', category: 'victron' },
  { key: 'victron/grid/l1_current', label: '⚡ Mittarivirta L1 (max -16A)', color: '#f97316', unit: 'A', yAxisId: 'right', category: 'victron' },
  { key: 'victron/system/consumption_power', label: '🏠 Talon kokonaiskulutus', color: '#a78bfa', unit: 'W', yAxisId: 'right', category: 'victron' },
  { key: 'victron/system/consumption_l1_power', label: '🏠 Kulutus L1', color: '#38bdf8', unit: 'W', yAxisId: 'right', dash: '2 2', category: 'victron' },
  { key: 'victron/system/consumption_l2_power', label: '🏠 Kulutus L2', color: '#34d399', unit: 'W', yAxisId: 'right', dash: '2 2', category: 'victron' },
  { key: 'victron/system/consumption_l3_power', label: '🏠 Kulutus L3', color: '#fbbf24', unit: 'W', yAxisId: 'right', dash: '2 2', category: 'victron' },
];

type QuickPreset = '1h' | '6h' | '24h' | 'today' | 'yesterday' | '7d' | '30d' | 'custom_day' | 'custom_range';

interface HistoryRow {
  topic: string;
  value: number;
  recorded_at: number;
}

interface ChartDataPoint {
  time: number;
  [key: string]: number;
}

function toLocalDateString(d: Date = new Date()): string {
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function parseDateInput(str: string, endOfDay = false): number {
  if (!str) return Date.now();
  const [y, m, d] = str.split('-').map(Number);
  const date = new Date(y, m - 1, d, endOfDay ? 23 : 0, endOfDay ? 59 : 0, endOfDay ? 59 : 0, endOfDay ? 999 : 0);
  return date.getTime();
}

const CustomTooltip = ({ active, payload, label, chartTopics }: any) => {
  if (!active || !payload?.length) return null;
  const herrforsPt = payload.find((p: any) => p.dataKey === 'herrfors_power');
  const herrforsVal = typeof herrforsPt?.value === 'number' ? herrforsPt.value : null;

  return (
    <div style={{
      background: 'rgba(15,20,32,0.95)',
      border: '1px solid rgba(255,255,255,0.1)',
      borderRadius: 10,
      padding: '10px 14px',
      backdropFilter: 'blur(12px)',
      boxShadow: '0 8px 24px rgba(0,0,0,0.5)',
      minWidth: 200,
    }}>
      <div style={{ fontSize: 11, color: 'var(--text-muted)', marginBottom: 6, fontWeight: 600 }}>
        {new Date(label).toLocaleString('fi-FI', {
          weekday: 'short',
          day: 'numeric',
          month: 'numeric',
          hour: '2-digit',
          minute: '2-digit',
        })}
      </div>
      {payload.map((p: any) => {
        const topic = chartTopics?.find((t: any) => t.key === p.dataKey) || CHART_TOPICS.find((t) => t.key === p.dataKey);
        const unit = topic?.unit ?? '';
        let valStr = typeof p.value === 'number' ? p.value.toFixed(1) : String(p.value);
        if (p.dataKey === 'main/Defrosting_State') {
          valStr = p.value === 1 ? 'Käynnissä' : 'Pois';
        } else if (p.dataKey === 'herrfors_power' || p.dataKey === 'baseline_power') {
          valStr = `${typeof p.value === 'number' ? (p.value / 1000).toFixed(2) : p.value} kW`;
        } else if (p.dataKey === 'electricity_price' || p.dataKey === 'wind_price_forecast' || p.dataKey === 'wind_price_locked_d1') {
          valStr = `${typeof p.value === 'number' ? p.value.toFixed(2) : p.value} snt/kWh`;
        } else if (p.dataKey === 'fi_wind_100m') {
          valStr = `${typeof p.value === 'number' ? p.value.toFixed(1) : p.value} m/s`;
        } else if (p.dataKey === 'weather_temp' || p.dataKey.includes('Temp')) {
          valStr = `${typeof p.value === 'number' && p.value > 0 ? '+' : ''}${typeof p.value === 'number' ? p.value.toFixed(1) : p.value} °C`;
        } else if (unit === 'W' && typeof p.value === 'number' && Math.abs(p.value) >= 1000) {
          valStr = `${(p.value / 1000).toFixed(2)} kW`;
        } else if (unit === 'kWh' && typeof p.value === 'number') {
          valStr = `${p.value.toFixed(2)} kWh`;
        } else if (unit !== '') {
          valStr = `${valStr} ${unit}`;
        }
        return (
          <div key={p.dataKey} style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 3 }}>
            <div style={{ width: 8, height: 8, borderRadius: 2, background: p.color }} />
            <span style={{ fontSize: 12, color: 'var(--text-secondary)' }}>{p.name}</span>
            <span style={{ fontSize: 13, fontWeight: 600, color: p.color, marginLeft: 'auto' }}>
              {valStr}
            </span>
          </div>
        );
      })}

      {/* Baseline excess / deviation summary if whole house power is in chart */}
      {herrforsVal !== null && (
        <div style={{
          marginTop: 6,
          paddingTop: 6,
          borderTop: '1px solid rgba(255,255,255,0.08)',
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          fontSize: 11,
        }}>
          <span style={{ color: 'var(--text-muted)' }}>🎯 Baseline ({BASELINE_POWER_KW} kW):</span>
          {herrforsVal > BASELINE_POWER_W + 50 ? (
            <span style={{ color: '#fb923c', fontWeight: 600 }}>
              +{(herrforsVal - BASELINE_POWER_W).toFixed(0)} W ({((herrforsVal - BASELINE_POWER_W) / 1000).toFixed(2)} kW)
            </span>
          ) : (
            <span style={{ color: '#34d399', fontWeight: 600 }}>
              🟢 Pohjakulutustaso
            </span>
          )}
        </div>
      )}
    </div>
  );
};

function interpolateTimeline(
  selectedTopics: string[],
  sensorsData: Record<string, HistoryRow[]>,
  priceRows: any[],
  herrforsRows: any[],
  weatherRows: any[],
  windForecastRows: any[] = [],
  lockedForecastRows: any[] = [],
  maxGapMs: number = 75 * 60 * 1000
): ChartDataPoint[] {
  const seriesMap = new Map<string, { time: number; value: number }[]>();
  const timeSet = new Set<number>();

  // 1. Heatpump and MQTT Sensors
  for (const topic of selectedTopics) {
    if (
      topic === 'electricity_price' ||
      topic === 'herrfors_power' ||
      topic === 'weather_temp' ||
      topic === 'wind_price_forecast' ||
      topic === 'wind_price_locked_d1' ||
      topic === 'fi_wind_100m'
    ) continue;
    const rows = sensorsData[topic] || [];
    const isRtl = topic.toLowerCase().includes('rtl433');
    const isHumidity = topic.toLowerCase().includes('humidity') || topic.toLowerCase().includes('kosteus');
    const isSauna = topic.toLowerCase().includes('sauna');
    const isIndoorTemp = (topic.toLowerCase().includes('temperature') || topic.toLowerCase().includes('lampotila')) && !isSauna && !isRtl && !topic.includes('Outside') && !topic.includes('ulko') && !topic.includes('device_temp') && !topic.includes('Inlet') && !topic.includes('Outlet') && !topic.includes('DHW') && !topic.includes('Buffer');

    const sortedRows = rows
      .map((r) => {
        let v = Number(r.value);
        if (isNaN(v) || !isFinite(v)) return null;
        if (isHumidity) {
          if (v > 100 && v <= 1000) v = v / 10;
          if (v > 100 && v <= 102) v = 100;
          if (v < 0 || v > 100) return null;
        } else if (isRtl) {
          if (v < -45 || v > 70) return null;
        } else if (isIndoorTemp) {
          if (v > 100 && v <= 1000) v = v / 10;
          if (v < -20 || v > 45) return null;
        }
        return { time: Number(r.recorded_at), value: v };
      })
      .filter((r): r is { time: number; value: number } => r !== null)
      .sort((a, b) => a.time - b.time);

    seriesMap.set(topic, sortedRows);
    for (const r of sortedRows) timeSet.add(r.time);
  }

  // 2. Electricity Spot Price
  if (selectedTopics.includes('electricity_price') && Array.isArray(priceRows)) {
    const priceSeries: { time: number; value: number }[] = [];
    for (const p of priceRows) {
      const t = Number(p.start_time || p.timestamp || p.time);
      const rawPrice = Number(p.price_cents != null ? p.price_cents : (p.price != null ? p.price / 10 : 0));
      if (!isNaN(t)) {
        priceSeries.push({ time: t, value: Number(rawPrice.toFixed(2)) });
        timeSet.add(t);
      }
    }
    priceSeries.sort((a, b) => a.time - b.time);
    seriesMap.set('electricity_price', priceSeries);
  }

  // 3. Herrfors Whole House Power (W = 15min kWh * 4000, aligned 1:1 with Victron/VILP/Tapo W series)
  if (selectedTopics.includes('herrfors_power') && Array.isArray(herrforsRows)) {
    const herrforsSeries: { time: number; value: number }[] = [];
    for (const h of herrforsRows) {
      const t = Number(h.start_time || h.timestamp || h.time);
      const kwh = Number(h.consumption_kwh != null ? h.consumption_kwh : h.value || 0);
      if (!isNaN(t) && !isNaN(kwh)) {
        const watts = Math.round(kwh * 4000);
        herrforsSeries.push({ time: t, value: watts });
        timeSet.add(t);
      }
    }
    herrforsSeries.sort((a, b) => a.time - b.time);
    seriesMap.set('herrfors_power', herrforsSeries);
  }

  // 4. Weather Forecast / Temperature
  if (selectedTopics.includes('weather_temp') && Array.isArray(weatherRows)) {
    const weatherSeries: { time: number; value: number }[] = [];
    for (const w of weatherRows) {
      const t = Number(w.time || w.timestamp || w.start_time);
      const temp = Number(w.temperature != null ? w.temperature : w.temp);
      if (!isNaN(t) && !isNaN(temp)) {
        weatherSeries.push({ time: t, value: Number(temp.toFixed(1)) });
        timeSet.add(t);
      }
    }
    weatherSeries.sort((a, b) => a.time - b.time);
    seriesMap.set('weather_temp', weatherSeries);
  }

  // 5. Finland 100m Wind Index & Wind-Driven Electricity Price Forecast
  if (Array.isArray(windForecastRows) && windForecastRows.length > 0) {
    if (selectedTopics.includes('wind_price_forecast')) {
      const wfPriceSeries: { time: number; value: number }[] = [];
      for (const w of windForecastRows) {
        const t = Number(w.time);
        const val = Number(w.forecastCents);
        if (!isNaN(t) && !isNaN(val)) {
          wfPriceSeries.push({ time: t, value: val });
          timeSet.add(t);
        }
      }
      wfPriceSeries.sort((a, b) => a.time - b.time);
      seriesMap.set('wind_price_forecast', wfPriceSeries);
    }
    if (selectedTopics.includes('fi_wind_100m')) {
      const wfWindSeries: { time: number; value: number }[] = [];
      for (const w of windForecastRows) {
        const t = Number(w.time);
        const val = Number(w.windMs);
        if (!isNaN(t) && !isNaN(val)) {
          wfWindSeries.push({ time: t, value: val });
          timeSet.add(t);
        }
      }
      wfWindSeries.sort((a, b) => a.time - b.time);
      seriesMap.set('fi_wind_100m', wfWindSeries);
    }
  }

  // 6. Locked D+1 Forecast History (for genuine forecast-vs-actual comparison)
  if (selectedTopics.includes('wind_price_locked_d1') && Array.isArray(lockedForecastRows) && lockedForecastRows.length > 0) {
    const lockedSeries: { time: number; value: number }[] = [];
    for (const l of lockedForecastRows) {
      const t = Number(l.time);
      const val = l.d1Cents != null ? Number(l.d1Cents) : null;
      if (!isNaN(t) && val !== null && !isNaN(val)) {
        lockedSeries.push({ time: t, value: val });
        timeSet.add(t);
      }
    }
    lockedSeries.sort((a, b) => a.time - b.time);
    seriesMap.set('wind_price_locked_d1', lockedSeries);
  }

  const allTimes = Array.from(timeSet).sort((a, b) => a - b);
  if (allTimes.length === 0) return [];

  // Downsample if more than 600 points for smooth performance
  const sampledTimes: number[] = [];
  const maxPoints = 500;
  const step = Math.max(1, Math.floor(allTimes.length / maxPoints));
  for (let i = 0; i < allTimes.length; i += step) {
    sampledTimes.push(allTimes[i]);
  }
  if (sampledTimes[sampledTimes.length - 1] !== allTimes[allTimes.length - 1]) {
    sampledTimes.push(allTimes[allTimes.length - 1]);
  }

  const result: ChartDataPoint[] = [];

  for (const t of sampledTimes) {
    const pt: ChartDataPoint = { time: t };

    if (selectedTopics.includes('baseline_power')) {
      pt['baseline_power'] = BASELINE_POWER_W;
    }

    for (const topic of selectedTopics) {
      if (topic === 'baseline_power') continue;
      const series = seriesMap.get(topic);
      if (!series || series.length === 0) continue;

      let idx = 0;
      let low = 0;
      let high = series.length - 1;
      while (low <= high) {
        const mid = (low + high) >> 1;
        if (series[mid].time <= t) {
          idx = mid;
          low = mid + 1;
        } else {
          high = mid - 1;
        }
      }

      const p0 = series[idx];
      const p1 = series[idx + 1];

      if (!p0) continue;

      if (p0.time === t) {
        pt[topic] = p0.value;
      } else if (t < p0.time) {
        if (p0.time - t <= maxGapMs) {
          pt[topic] = p0.value;
        }
      } else if (!p1) {
        if (t - p0.time <= maxGapMs) {
          pt[topic] = p0.value;
        }
      } else {
        const gap = p1.time - p0.time;
        if (gap <= maxGapMs) {
          if (topic === 'main/Defrosting_State' || topic === 'electricity_price' || topic === 'herrfors_power') {
            pt[topic] = p0.value;
          } else {
            const ratio = (t - p0.time) / gap;
            pt[topic] = p0.value + ratio * (p1.value - p0.value);
          }
        }
      }
    }

    result.push(pt);
  }

  return result;
}

interface HistoryChartProps {
  onOpenTrend?: (target: any) => void;
}

export function HistoryChart({ onOpenTrend: _onOpenTrend }: HistoryChartProps = {}) {
  const { devices: rtlDevices } = useRtl433();
  const rtlDevicesRef = useRef(rtlDevices);
  rtlDevicesRef.current = rtlDevices;

  // Structural fingerprint: only changes when sensor identity, name, outdoor/ignored flag,
  // or available metric types change — NEVER when live temperature values or lastSeen tick.
  const rtlStructureKey = useMemo(() => getRtlStructureKey(rtlDevices), [rtlDevices]);

  const { chartTopics, rfSensorCount } = useMemo(() => {
    const list: ChartTopicConfig[] = [...CHART_TOPICS];

    // Stably sorted active, non-ignored RTL433 devices with temperature or humidity
    const activeRtl = stableSortRtlDevices(rtlDevicesRef.current).filter(
      (d) => !d.isIgnored && (typeof d.properties?.temperature === 'number' || typeof d.properties?.humidity === 'number')
    );

    activeRtl.forEach((d) => {
      const devName = getRtlDeviceDisplayName(d);
      // Deterministic hash-based color per immutable device ID — never shifts when list changes!
      const color = getStableSensorColor(`rtl433/${d.id}`);
      const prefix = d.isOutdoor ? '🌲 Ulko · ' : '📻 ';

      if (typeof d.properties?.temperature === 'number') {
        list.push({
          key: `rtl433/${d.id}/temperature`,
          label: `${prefix}${devName} lämpö`,
          color,
          unit: '°C',
          yAxisId: 'left',
          category: 'rf433',
        });
      }

      if (typeof d.properties?.humidity === 'number') {
        list.push({
          key: `rtl433/${d.id}/humidity`,
          label: `${prefix}${devName} kosteus`,
          color,
          unit: '%',
          yAxisId: 'right',
          dash: '2 2',
          category: 'rf433',
        });
      }
    });

    return { chartTopics: list, rfSensorCount: activeRtl.length };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rtlStructureKey]);

  const STORAGE_KEY_TOPICS = 'kotialy_trend_selected_topics_v2';
  const DEFAULT_TOPICS = ['main/Outside_Temp', 'main/Main_Inlet_Temp', 'main/Main_Outlet_Temp', 'main/DHW_Temp', 'main/Buffer_Temp'];

  const [selectedTopics, setSelectedTopics] = useState<string[]>(() => {
    try {
      const saved = localStorage.getItem(STORAGE_KEY_TOPICS);
      if (saved) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed)) return parsed;
      }
    } catch {
      // ignore storage errors
    }
    return DEFAULT_TOPICS;
  });

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY_TOPICS, JSON.stringify(selectedTopics));
    } catch {
      // ignore storage errors
    }
  }, [selectedTopics]);

  const [activeCategory, setActiveCategory] = useState<'vilp' | 'smartlife' | 'electricity' | 'tapo' | 'rf433' | 'victron' | 'all'>('vilp');
  const [preset, setPreset] = useState<QuickPreset>('24h');
  
  // Custom date controls
  const todayStr = useMemo(() => toLocalDateString(new Date()), []);
  const [selectedDay, setSelectedDay] = useState<string>(todayStr);
  const [startDate, setStartDate] = useState<string>(() => {
    const d = new Date();
    d.setDate(d.getDate() - 7);
    return toLocalDateString(d);
  });
  const [endDate, setEndDate] = useState<string>(todayStr);

  const [data, setData] = useState<ChartDataPoint[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Compute fromMs and toMs (bucketed to 5 minutes so now doesn't trigger continuous re-fetches)
  const { fromMs, toMs, rangeDurationHours, formattedRangeLabel } = useMemo(() => {
    const now = Math.floor(Date.now() / (5 * 60 * 1000)) * (5 * 60 * 1000);
    let from = now - 24 * 3600 * 1000;
    let to = now;
    let label = 'Viimeiset 24 tuntia';

    if (preset === '1h') {
      from = now - 3600 * 1000;
      to = now;
      label = 'Viimeinen 1 tunti';
    } else if (preset === '6h') {
      from = now - 6 * 3600 * 1000;
      to = now;
      label = 'Viimeiset 6 tuntia';
    } else if (preset === '24h') {
      from = now - 24 * 3600 * 1000;
      to = now;
      label = 'Viimeiset 24 tuntia';
    } else if (preset === 'today') {
      from = parseDateInput(todayStr, false);
      to = now;
      label = `Tänään (${new Date(from).toLocaleDateString('fi-FI', { day: 'numeric', month: 'numeric' })})`;
    } else if (preset === 'yesterday') {
      const y = new Date();
      y.setDate(y.getDate() - 1);
      const yStr = toLocalDateString(y);
      from = parseDateInput(yStr, false);
      to = parseDateInput(yStr, true);
      label = `Eilen (${new Date(from).toLocaleDateString('fi-FI', { day: 'numeric', month: 'numeric' })})`;
    } else if (preset === '7d') {
      from = now - 7 * 24 * 3600 * 1000;
      to = now;
      label = 'Viimeiset 7 päivää';
    } else if (preset === '30d') {
      from = now - 30 * 24 * 3600 * 1000;
      to = now;
      label = 'Viimeiset 30 päivää';
    } else if (preset === 'custom_day') {
      from = parseDateInput(selectedDay, false);
      const isToday = selectedDay === todayStr;
      to = isToday ? now : parseDateInput(selectedDay, true);
      const dObj = new Date(from);
      label = `Päivä: ${dObj.toLocaleDateString('fi-FI', { weekday: 'long', day: 'numeric', month: 'numeric', year: 'numeric' })}`;
    } else if (preset === 'custom_range') {
      from = parseDateInput(startDate, false);
      const isToday = endDate === todayStr;
      to = isToday ? now : parseDateInput(endDate, true);
      const startObj = new Date(from);
      const endObj = new Date(to);
      label = `Aikajakso: ${startObj.toLocaleDateString('fi-FI', { day: 'numeric', month: 'numeric' })} – ${endObj.toLocaleDateString('fi-FI', { day: 'numeric', month: 'numeric', year: 'numeric' })}`;
    }

    const durationH = Math.max(1, (to - from) / (3600 * 1000));
    return { fromMs: from, toMs: to, rangeDurationHours: durationH, formattedRangeLabel: label };
  }, [preset, selectedDay, startDate, endDate, todayStr]);

  const hasLeftAxis = useMemo(() => {
    return selectedTopics.some((k) => {
      const topic = chartTopics.find((t) => t.key === k);
      return !topic || topic.yAxisId === 'left';
    });
  }, [selectedTopics, chartTopics]);

  const hasRightAxis = useMemo(() => {
    return selectedTopics.some((k) => {
      const topic = chartTopics.find((t) => t.key === k);
      return topic?.yAxisId === 'right';
    });
  }, [selectedTopics, chartTopics]);

  useEffect(() => {
    if (selectedTopics.length === 0) {
      setData([]);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setError(null);

    const sensorTopics = selectedTopics.filter(
      (t) =>
        t !== 'electricity_price' &&
        t !== 'herrfors_power' &&
        t !== 'weather_temp' &&
        t !== 'baseline_power' &&
        t !== 'wind_price_forecast' &&
        t !== 'wind_price_locked_d1' &&
        t !== 'fi_wind_100m'
    );
    const includePrice = selectedTopics.includes('electricity_price');
    const includeHerrfors = selectedTopics.includes('herrfors_power');
    const includeWeather = selectedTopics.includes('weather_temp');
    const includeWindForecast =
      selectedTopics.includes('wind_price_forecast') ||
      selectedTopics.includes('wind_price_locked_d1') ||
      selectedTopics.includes('fi_wind_100m');

    const fetches: Promise<any>[] = [];

    if (sensorTopics.length > 0) {
      // Expand any rtl433 topic with alias topic if present
      const currentRtl = rtlDevicesRef.current;
      const expandedTopics = Array.from(new Set(sensorTopics.flatMap((top) => {
        if (top.startsWith('rtl433/')) {
          const parts = top.split('/');
          const dev = currentRtl.find((d) => d.id === parts[1]);
          if (dev?.customName) {
            const aliasSlug = dev.customName.toLowerCase().replace(/[^a-z0-9_]/g, '_').replace(/_+/g, '_').trim();
            return [top, `rtl433/${aliasSlug}/${parts[2]}`];
          }
        }
        return [top];
      })));

      fetches.push(
        apiFetch(`/api/history/multi?topics=${encodeURIComponent(expandedTopics.join(','))}&from=${fromMs}&to=${toMs}`)
          .then((r) => {
            if (!r.ok) throw new Error(`Historiatietojen haku epäonnistui (${r.status})`);
            return r.json();
          })
          .then((res) => ({ type: 'sensors', data: res.data ?? {} }))
      );
    }

    if (includePrice) {
      const priceToMs = Math.max(toMs, Date.now() + 54 * 3600_000);
      fetches.push(
        apiFetch(`/api/nordpool/prices?from=${fromMs}&to=${priceToMs}`)
          .then((r) => {
            if (!r.ok) throw new Error(`Sähkön hintatietojen haku epäonnistui (${r.status})`);
            return r.json();
          })
          .then((res) => ({ type: 'price', prices: res.prices ?? [] }))
      );
    }

    if (includeHerrfors) {
      fetches.push(
        apiFetch(`/api/herrfors/readings?from=${fromMs}&to=${toMs}`)
          .then((r) => {
            if (!r.ok) throw new Error(`Herrfors-kulutustietojen haku epäonnistui (${r.status})`);
            return r.json();
          })
          .then((res) => ({ type: 'herrfors', readings: res.readings ?? [] }))
      );
    }

    if (includeWeather) {
      fetches.push(
        apiFetch(`/api/weather/forecast?hours=72`)
          .then((r) => {
            if (!r.ok) throw new Error(`Sääennusteen haku epäonnistui (${r.status})`);
            return r.json();
          })
          .then((res) => ({ type: 'weather', forecast: res.forecast ?? [] }))
      );
    }

    if (includeWindForecast) {
      fetches.push(
        apiFetch('/api/electricity/wind-forecast')
          .then((r) => {
            if (!r.ok) throw new Error(`Tuuliennusteen haku epäonnistui (${r.status})`);
            return r.json();
          })
          .then((res) => ({
            type: 'wind_forecast',
            hourly: (res.hourly ?? []).filter((h: any) => h.time >= fromMs - 3600_000),
            lockedHistory: (res.lockedHistory ?? []).filter((l: any) => l.time >= fromMs - 3600_000),
          }))
      );
    }

    Promise.all(fetches)
      .then((results) => {
        if (cancelled) return;
        let sensorsData: Record<string, HistoryRow[]> = {};
        let pricesData: any[] = [];
        let herrforsData: any[] = [];
        let weatherData: any[] = [];
        let windForecastData: any[] = [];
        let lockedForecastData: any[] = [];

        for (const res of results) {
          if (res.type === 'sensors') {
            sensorsData = res.data;
            // Fallback to alias topic rows if raw id topic has no rows
            for (const top of sensorTopics) {
              if (top.startsWith('rtl433/')) {
                const parts = top.split('/');
                const dev = rtlDevicesRef.current.find((d) => d.id === parts[1]);
                if (dev?.customName) {
                  const aliasSlug = dev.customName.toLowerCase().replace(/[^a-z0-9_]/g, '_').replace(/_+/g, '_').trim();
                  const aliasKey = `rtl433/${aliasSlug}/${parts[2]}`;
                  if (sensorsData[aliasKey] && (!sensorsData[top] || sensorsData[top].length === 0)) {
                    sensorsData[top] = sensorsData[aliasKey];
                  }
                }
              }
            }
          } else if (res.type === 'price') {
            pricesData = res.prices;
          } else if (res.type === 'herrfors') {
            herrforsData = res.readings;
          } else if (res.type === 'weather') {
            weatherData = res.forecast;
          } else if (res.type === 'wind_forecast') {
            windForecastData = res.hourly;
            lockedForecastData = res.lockedHistory ?? [];
          }
        }

        const interpolated = interpolateTimeline(selectedTopics, sensorsData, pricesData, herrforsData, weatherData, windForecastData, lockedForecastData);
        setData(interpolated);
      })
      .catch((err) => {
        if (!cancelled) setError(err instanceof Error ? err.message : 'Historiatietojen lataus epäonnistui');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => { cancelled = true; };
  }, [selectedTopics, fromMs, toMs]);

  function toggleTopic(key: string) {
    setSelectedTopics((prev) =>
      prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key]
    );
  }

  function stepDay(offset: number) {
    const cur = new Date(selectedDay);
    cur.setDate(cur.getDate() + offset);
    const newStr = toLocalDateString(cur);
    if (newStr <= todayStr) {
      setSelectedDay(newStr);
      setPreset('custom_day');
    }
  }

  function formatXTick(value: number) {
    const d = new Date(value);
    if (rangeDurationHours > 72) {
      return d.toLocaleDateString('fi-FI', { day: 'numeric', month: 'numeric' });
    }
    if (rangeDurationHours > 24) {
      return d.toLocaleDateString('fi-FI', { weekday: 'short', hour: '2-digit' });
    }
    return d.toLocaleTimeString('fi-FI', { hour: '2-digit', minute: '2-digit' });
  }

  return (
    <div className="card">
      <div className="card-header" style={{ display: 'flex', flexDirection: 'column', alignItems: 'stretch', gap: 12 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <span className="card-icon">📈</span>
            <div>
              <span className="card-title" style={{ fontSize: 17 }}>Trendit ja historia</span>
              <div style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 2 }}>
                Lämpöpumpun diagnostiikka, talon kokonaiskulutus, sääennuste ja pörssihinta
              </div>
            </div>
          </div>

          {/* Quick preset buttons */}
          <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap', alignItems: 'center' }}>
            {[
              { id: '1h', label: '1h' },
              { id: '6h', label: '6h' },
              { id: '24h', label: '24h' },
              { id: 'today', label: 'Tänään' },
              { id: 'yesterday', label: 'Eilen' },
              { id: '7d', label: '7 pv' },
              { id: '30d', label: '30 pv' },
              { id: 'custom_range', label: '🗓️ Aikajakso' },
            ].map((p) => (
              <button
                key={p.id}
                className={`btn btn-sm ${preset === p.id ? 'btn-primary' : 'btn-ghost'}`}
                onClick={() => setPreset(p.id as QuickPreset)}
                style={{
                  padding: '4px 10px',
                  fontSize: 12,
                  fontWeight: preset === p.id ? 700 : 500,
                  borderRadius: 8,
                }}
              >
                {p.label}
              </button>
            ))}
          </div>
        </div>

        {/* Date Selector Toolbars */}
        {(preset === 'custom_day' || preset === 'today' || preset === 'yesterday') && (
          <div style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            background: 'rgba(255,255,255,0.03)',
            padding: '8px 14px',
            borderRadius: 8,
            border: '1px solid rgba(255,255,255,0.06)',
            flexWrap: 'wrap',
            gap: 10,
          }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <button
                className="btn btn-sm btn-ghost"
                onClick={() => stepDay(-1)}
                style={{ padding: '4px 10px', fontSize: 12 }}
                title="Edellinen päivä"
              >
                ◀ Edellinen
              </button>
              
              <input
                type="date"
                max={todayStr}
                value={preset === 'today' ? todayStr : preset === 'yesterday' ? (() => { const d = new Date(); d.setDate(d.getDate() - 1); return toLocalDateString(d); })() : selectedDay}
                onChange={(e) => {
                  if (e.target.value) {
                    setSelectedDay(e.target.value);
                    setPreset('custom_day');
                  }
                }}
                style={{
                  background: 'rgba(0,0,0,0.4)',
                  border: '1px solid rgba(255,255,255,0.15)',
                  borderRadius: 6,
                  color: '#60a5fa',
                  padding: '4px 8px',
                  fontSize: 13,
                  fontWeight: 600,
                  fontFamily: 'inherit',
                  cursor: 'pointer',
                }}
              />

              <button
                className="btn btn-sm btn-ghost"
                onClick={() => stepDay(1)}
                disabled={(preset === 'today' ? todayStr : selectedDay) >= todayStr}
                style={{ padding: '4px 10px', fontSize: 12, opacity: (preset === 'today' ? todayStr : selectedDay) >= todayStr ? 0.3 : 1 }}
                title="Seuraava päivä"
              >
                Seuraava ▶
              </button>
            </div>

            <div style={{ fontSize: 12, color: 'var(--text-secondary)', fontWeight: 500 }}>
              📅 {formattedRangeLabel}
            </div>
          </div>
        )}

        {preset === 'custom_range' && (
          <div style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            background: 'rgba(255,255,255,0.03)',
            padding: '8px 14px',
            borderRadius: 8,
            border: '1px solid rgba(255,255,255,0.06)',
            flexWrap: 'wrap',
            gap: 10,
          }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>Alkaen:</span>
              <input
                type="date"
                max={endDate || todayStr}
                value={startDate}
                onChange={(e) => setStartDate(e.target.value)}
                style={{
                  background: 'rgba(0,0,0,0.4)',
                  border: '1px solid rgba(255,255,255,0.15)',
                  borderRadius: 6,
                  color: '#60a5fa',
                  padding: '4px 8px',
                  fontSize: 12,
                  fontWeight: 600,
                  fontFamily: 'inherit',
                  cursor: 'pointer',
                }}
              />

              <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>Päättyen:</span>
              <input
                type="date"
                min={startDate}
                max={todayStr}
                value={endDate}
                onChange={(e) => setEndDate(e.target.value)}
                style={{
                  background: 'rgba(0,0,0,0.4)',
                  border: '1px solid rgba(255,255,255,0.15)',
                  borderRadius: 6,
                  color: '#60a5fa',
                  padding: '4px 8px',
                  fontSize: 12,
                  fontWeight: 600,
                  fontFamily: 'inherit',
                  cursor: 'pointer',
                }}
              />

              {/* Quick shortcuts */}
              <div style={{ display: 'flex', gap: 4, marginLeft: 6 }}>
                {[
                  { label: '3 pv', days: 3 },
                  { label: '7 pv', days: 7 },
                  { label: '14 pv', days: 14 },
                  { label: '30 pv', days: 30 },
                ].map((sc) => (
                  <button
                    key={sc.label}
                    onClick={() => {
                      const d = new Date();
                      d.setDate(d.getDate() - sc.days);
                      setStartDate(toLocalDateString(d));
                      setEndDate(todayStr);
                    }}
                    style={{
                      background: 'rgba(255,255,255,0.05)',
                      border: '1px solid rgba(255,255,255,0.1)',
                      color: 'var(--text-secondary)',
                      padding: '2px 8px',
                      borderRadius: 4,
                      fontSize: 11,
                      cursor: 'pointer',
                    }}
                  >
                    {sc.label}
                  </button>
                ))}
              </div>
            </div>

            <div style={{ fontSize: 12, color: 'var(--text-secondary)', fontWeight: 500 }}>
              📅 {formattedRangeLabel}
            </div>
          </div>
        )}
      </div>

      <div className="card-body">
        {/* Quick View Presets (additive toggle — preserves already selected trends) */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', marginBottom: 14, background: 'rgba(255,255,255,0.02)', padding: '10px 14px', borderRadius: 10, border: '1px solid rgba(255,255,255,0.06)' }}>
          <span style={{ fontSize: 11, fontWeight: 700, color: 'var(--text-secondary)' }}>Lisää / poista ryhmä:</span>
          {[
            {
              id: 'vilp',
              label: '🔥 VILP perusseuranta',
              topics: ['main/Outside_Temp', 'main/Main_Inlet_Temp', 'main/Main_Outlet_Temp', 'main/DHW_Temp', 'main/Buffer_Temp'],
            },
            {
              id: 'electricity',
              label: '⚡ Sähkö & Pörssi',
              topics: ['electricity_price', 'wind_price_forecast', 'fi_wind_100m'],
            },
            {
              id: 'indoor',
              label: '🌡️ Lämpömittarit',
              topics: ['tuya/alakerta/temperature', 'tuya/ylakerran_tyohuone/temperature', 'tuya/autotalli/temperature', 'tuya/isovarasto/temperature'],
            },
            {
              id: 'plugs',
              label: '🔌 Pistorasiat & Kuormat',
              topics: ['tapo/total_power', 'tapo/isovarasto/power', 'tapo/pikkuvarasto/power', 'tapo/pesukone/power'],
            },
            {
              id: 'victron',
              label: '🔋 Victron Akusto',
              topics: ['victron/battery/soc', 'victron/battery/power', 'victron/inverter/ac_in_power', 'electricity_price'],
            },
          ].map((pv) => {
            const allSelected = pv.topics.every((t) => selectedTopics.includes(t));
            const someSelected = !allSelected && pv.topics.some((t) => selectedTopics.includes(t));
            return (
              <button
                key={pv.id}
                onClick={() => {
                  setSelectedTopics((prev) => {
                    if (pv.topics.every((t) => prev.includes(t))) {
                      const removeSet = new Set(pv.topics);
                      return prev.filter((k) => !removeSet.has(k));
                    }
                    return Array.from(new Set([...prev, ...pv.topics]));
                  });
                }}
                title={allSelected ? 'Klikkaa poistaaksesi tämän ryhmän kohteet' : 'Klikkaa lisätäksesi tämän ryhmän kohteet nykyisten rinnalle'}
                style={{
                  padding: '4px 10px',
                  borderRadius: 7,
                  fontSize: 11.5,
                  fontWeight: 600,
                  background: allSelected
                    ? 'rgba(59, 130, 246, 0.22)'
                    : someSelected
                      ? 'rgba(59, 130, 246, 0.09)'
                      : 'rgba(255,255,255,0.05)',
                  border: allSelected
                    ? '1px solid rgba(59, 130, 246, 0.6)'
                    : someSelected
                      ? '1px solid rgba(59, 130, 246, 0.3)'
                      : '1px solid rgba(255,255,255,0.12)',
                  color: allSelected ? '#60a5fa' : 'var(--text-primary)',
                  cursor: 'pointer',
                }}
              >
                {allSelected ? '✓ ' : '+ '}{pv.label}
              </button>
            );
          })}
          <button
            onClick={() => setSelectedTopics([])}
            style={{
              padding: '4px 8px',
              borderRadius: 6,
              fontSize: 11,
              border: '1px solid rgba(239,68,68,0.25)',
              background: 'rgba(239,68,68,0.08)',
              color: '#f87171',
              cursor: 'pointer',
              marginLeft: 'auto',
            }}
          >
            ✕ Tyhjennä valinnat
          </button>
        </div>

        {/* Selected Series Chips */}
        {selectedTopics.length > 0 && (
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', marginBottom: 12 }}>
            <span style={{ fontSize: 11, color: 'var(--text-muted)', fontWeight: 600 }}>Valitut ({selectedTopics.length}):</span>
            {selectedTopics.map((k) => {
              const item = chartTopics.find((t) => t.key === k);
              const label = item?.label || k;
              const color = item?.color || '#38bdf8';
              return (
                <span
                  key={k}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 5,
                    padding: '2px 8px',
                    borderRadius: 12,
                    fontSize: 11,
                    fontWeight: 600,
                    background: color + '15',
                    border: `1px solid ${color}40`,
                    color: color,
                  }}
                >
                  <span style={{ width: 6, height: 6, borderRadius: '50%', background: color }} />
                  {label}
                  <button
                    onClick={() => toggleTopic(k)}
                    style={{
                      background: 'none',
                      border: 'none',
                      color: 'inherit',
                      padding: 0,
                      cursor: 'pointer',
                      fontSize: 11,
                      lineHeight: 1,
                      marginLeft: 2,
                    }}
                    title="Poista sarja"
                  >
                    ✕
                  </button>
                </span>
              );
            })}
          </div>
        )}

        {/* Category filter tabs */}
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 10, alignItems: 'center' }}>
          <span style={{ fontSize: 11, color: 'var(--text-muted)', marginRight: 4, fontWeight: 600 }}>Kategoriat:</span>
          {[
            { id: 'vilp', label: '🔥 VILP & Lämmitys' },
            { id: 'smartlife', label: '🌡️ Lämpömittarit & ILP' },
            ...(rfSensorCount > 0
              ? [{ id: 'rf433', label: `📻 433 MHz RF-anturit (${rfSensorCount})` }]
              : []),
            { id: 'electricity', label: '⚡ Sähkö & Pörssihinta' },
            { id: 'victron', label: '🔋 Victron Akusto' },
            { id: 'tapo', label: '🔌 Tapo-pistorasiat' },
            { id: 'all', label: 'Kaikki kohteet' },
          ].map(cat => {
            const catCount = cat.id === 'all'
              ? selectedTopics.length
              : chartTopics.filter(t => t.category === cat.id && selectedTopics.includes(t.key)).length;
            return (
              <button
                key={cat.id}
                onClick={() => setActiveCategory(cat.id as any)}
                style={{
                  padding: '4px 10px',
                  borderRadius: 6,
                  fontSize: 11,
                  fontWeight: 600,
                  border: activeCategory === cat.id ? '1px solid #3b82f6' : '1px solid rgba(255,255,255,0.08)',
                  background: activeCategory === cat.id ? 'rgba(59, 130, 246, 0.2)' : 'rgba(255,255,255,0.03)',
                  color: activeCategory === cat.id ? '#60a5fa' : 'var(--text-secondary)',
                  cursor: 'pointer',
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 5,
                }}
              >
                <span>{cat.label}</span>
                {catCount > 0 && (
                  <span style={{
                    fontSize: 10,
                    padding: '0px 5px',
                    borderRadius: 99,
                    background: 'rgba(59, 130, 246, 0.35)',
                    color: '#93c5fd',
                    fontWeight: 700,
                  }}>
                    {catCount}
                  </span>
                )}
              </button>
            );
          })}
          
          <div style={{ marginLeft: 'auto', display: 'flex', gap: 6 }}>
            <button
              onClick={() => {
                const visibleKeys = chartTopics.filter(t => activeCategory === 'all' || t.category === activeCategory).map(t => t.key);
                setSelectedTopics(prev => Array.from(new Set([...prev, ...visibleKeys])));
              }}
              style={{
                padding: '3px 8px',
                borderRadius: 6,
                fontSize: 11,
                border: '1px solid rgba(255,255,255,0.1)',
                background: 'rgba(255,255,255,0.04)',
                color: 'var(--text-secondary)',
                cursor: 'pointer',
              }}
            >
              + Valitse näkyvät
            </button>
            <button
              onClick={() => {
                const visibleKeys = new Set(chartTopics.filter(t => activeCategory === 'all' || t.category === activeCategory).map(t => t.key));
                setSelectedTopics(prev => prev.filter(k => !visibleKeys.has(k)));
              }}
              style={{
                padding: '3px 8px',
                borderRadius: 6,
                fontSize: 11,
                border: '1px solid rgba(255,255,255,0.1)',
                background: 'rgba(255,255,255,0.04)',
                color: 'var(--text-secondary)',
                cursor: 'pointer',
              }}
            >
              - Tyhjennä näkyvät
            </button>
          </div>
        </div>

        {/* Topic toggles for active category */}
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginBottom: 18 }}>
          {chartTopics.filter(t => activeCategory === 'all' || t.category === activeCategory).map(({ key, label, color }) => {
            const active = selectedTopics.includes(key);
            return (
              <button
                key={key}
                onClick={() => toggleTopic(key)}
                id={`btn-topic-${label.replace(/[^a-zA-Z0-9]/g, '-')}`}
                style={{
                  display: 'flex', alignItems: 'center', gap: 6,
                  padding: '3px 10px',
                  borderRadius: 100,
                  border: `1px solid ${active ? color + '60' : 'rgba(255,255,255,0.1)'}`,
                  background: active ? color + '18' : 'transparent',
                  color: active ? color : 'var(--text-muted)',
                  fontSize: 11.5,
                  fontWeight: active ? 600 : 400,
                  cursor: 'pointer',
                  transition: 'all 0.15s',
                  fontFamily: 'inherit',
                }}
              >
                <div style={{
                  width: 7, height: 7, borderRadius: 2,
                  background: active ? color : 'rgba(255,255,255,0.2)',
                }} />
                {label}
              </button>
            );
          })}
        </div>

        {/* Chart */}
        {loading && data.length === 0 ? (
          <div style={{ height: 340, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
            <span style={{ color: 'var(--text-muted)', fontSize: 13 }}>Ladataan trenditietoja...</span>
          </div>
        ) : error && data.length === 0 ? (
          <div style={{ height: 340, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
            <span style={{ color: 'var(--offline)', fontSize: 13 }}>{error}</span>
          </div>
        ) : data.length === 0 ? (
          <div style={{ height: 340, display: 'flex', alignItems: 'center', justifyContent: 'center', flexDirection: 'column', gap: 8 }}>
            <span style={{ fontSize: 28 }}>📊</span>
            <span style={{ color: 'var(--text-muted)', fontSize: 13 }}>
              {selectedTopics.length === 0 ? 'Valitse kuvaajassa näytettävät kohteet yltä' : 'Ei historiadataa valitulle aikajaksolle'}
            </span>
          </div>
        ) : (
          <div className="chart-container" style={{ height: 360, position: 'relative' }}>
            {loading && (
              <div style={{
                position: 'absolute',
                top: 8,
                right: 12,
                zIndex: 10,
                fontSize: 11,
                color: '#38bdf8',
                background: 'rgba(15, 23, 42, 0.85)',
                border: '1px solid rgba(56, 189, 248, 0.3)',
                padding: '2px 8px',
                borderRadius: 6,
                fontWeight: 600,
              }}>
                ● Päivitetään taustalla...
              </div>
            )}
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={data} margin={{ top: 5, right: hasRightAxis ? 10 : 15, bottom: 5, left: 0 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="rgba(255,255,255,0.06)" />
                <XAxis
                  dataKey="time"
                  scale="time"
                  type="number"
                  domain={['dataMin', 'dataMax']}
                  tickFormatter={formatXTick}
                  tick={{ fill: 'var(--text-muted)', fontSize: 11 }}
                  axisLine={{ stroke: 'rgba(255,255,255,0.1)' }}
                  tickLine={false}
                  minTickGap={40}
                />
                {/* Left Y Axis for Temperatures */}
                {hasLeftAxis && (
                  <YAxis
                    yAxisId="left"
                    domain={['auto', 'auto']}
                    padding={{ top: 14, bottom: 14 }}
                    tick={{ fill: 'var(--text-muted)', fontSize: 11 }}
                    axisLine={false}
                    tickLine={false}
                    width={42}
                    tickFormatter={(v) => `${Math.round(v * 10) / 10}°`}
                  />
                )}
                {/* Right Y Axis for Price (c/kWh), Power (W/kW), Compressor Freq (Hz) */}
                {hasRightAxis && (
                  <YAxis
                    yAxisId="right"
                    orientation="right"
                    domain={['auto', 'auto']}
                    padding={{ top: 14, bottom: 14 }}
                    tick={{ fill: 'var(--text-muted)', fontSize: 11 }}
                    axisLine={false}
                    tickLine={false}
                    width={52}
                    tickFormatter={(v: number) => {
                      if (Math.abs(v) >= 1000) {
                        const kw = v / 1000;
                        return `${Number.isInteger(kw) ? kw : kw.toFixed(1)} kW`;
                      }
                      return String(Math.round(v * 10) / 10);
                    }}
                  />
                )}
                <Tooltip content={<CustomTooltip chartTopics={chartTopics} />} />
                {(selectedTopics.includes('herrfors_power') || selectedTopics.includes('baseline_power')) && (
                  <ReferenceLine
                    yAxisId="right"
                    y={BASELINE_POWER_W}
                    stroke="#10b981"
                    strokeDasharray="3 3"
                    strokeWidth={1.5}
                    label={{
                      value: `🎯 Baseline (${BASELINE_POWER_KW} kW)`,
                      fill: '#10b981',
                      fontSize: 10,
                      position: 'insideTopLeft',
                    }}
                  />
                )}
                {chartTopics.filter((t) => selectedTopics.includes(t.key)).map(({ key, label, color, yAxisId, dash }) => (
                  <Line
                    key={key}
                    yAxisId={yAxisId}
                    type="monotone"
                    dataKey={key}
                    name={label}
                    stroke={color}
                    strokeWidth={key === 'herrfors_power' || key === 'electricity_price' || key.startsWith('rtl433') ? 2.5 : 2}
                    strokeDasharray={dash}
                    dot={false}
                    connectNulls
                    isAnimationActive={false}
                    activeDot={{ r: 4, fill: color, stroke: 'none' }}
                  />
                ))}
              </LineChart>
            </ResponsiveContainer>
          </div>
        )}
      </div>
    </div>
  );
}
