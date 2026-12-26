import { useEffect, useState } from 'react';
import { apiFetch } from '../lib/api';

interface BatteryHealthData {
  nominalCapacityKwh: number;
  measuredCapacityKwh: number | null;
  capacitySamplesCount: number;
  sohPct: number | null;
  totalCycles: number;
  ratedCycles: number;
  totalThroughputKwh: number;
  estRemainingYears: number | null;
  chargeEff30: number | null;
  dischargeEff30: number | null;
  roundTripEff30: number | null;
  avgCellDeltaMv: number | null;
  maxCellDeltaMv: number | null;
  avgTempC: number | null;
  minTempC: number | null;
  maxTempC: number | null;
}

export function BatteryHealthCard() {
  const [data, setData] = useState<BatteryHealthData | null>(null);

  useEffect(() => {
    let cancelled = false;
    apiFetch('/api/victron/health')
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => {
        if (!cancelled && j?.ok) setData(j);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  if (!data) return null;

  const sohColor =
    data.sohPct == null ? '#38bdf8' : data.sohPct >= 95 ? '#4ade80' : data.sohPct >= 85 ? '#facc15' : '#f87171';
  const cellColor =
    data.maxCellDeltaMv == null ? '#38bdf8' : data.maxCellDeltaMv < 35 ? '#4ade80' : data.maxCellDeltaMv < 60 ? '#facc15' : '#f87171';

  return (
    <div
      className="card"
      style={{
        padding: '16px 18px',
        borderRadius: 16,
        background: 'linear-gradient(135deg, rgba(74, 222, 128, 0.08) 0%, rgba(15, 23, 42, 0.88) 65%)',
        border: '1px solid rgba(74, 222, 128, 0.25)',
      }}
    >
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8, marginBottom: 12 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <span style={{ fontSize: 19 }}>🩺</span>
          <div>
            <div style={{ fontSize: 14.5, fontWeight: 700, color: 'var(--text-primary)' }}>
              Akuston kunto & mitattu kapasiteetti (SOH)
            </div>
            <div style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
              Laskettu todellisista ≥ 25 % lataus-/purkujaksoista ({data.capacitySamplesCount} mittausjaksoa · 60 pv)
            </div>
          </div>
        </div>
        {data.sohPct != null && (
          <span
            style={{
              padding: '4px 10px',
              borderRadius: 999,
              fontSize: 12,
              fontWeight: 800,
              background: `${sohColor}22`,
              border: `1px solid ${sohColor}66`,
              color: sohColor,
            }}
          >
            SOH {data.sohPct.toFixed(1)} %
          </span>
        )}
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(145px, 1fr))', gap: 10 }}>
        <div style={{ padding: '10px 12px', borderRadius: 11, background: 'rgba(255,255,255,0.03)', border: '1px solid rgba(255,255,255,0.06)' }}>
          <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>Mitattu kapasiteetti</div>
          <div style={{ fontSize: 19, fontWeight: 800, color: sohColor, marginTop: 2 }}>
            {data.measuredCapacityKwh != null ? `${data.measuredCapacityKwh.toFixed(1)} kWh` : 'Kerää dataa...'}
          </div>
          <div style={{ fontSize: 11, color: 'var(--text-secondary)', marginTop: 2 }}>
            Nimellinen {data.nominalCapacityKwh.toFixed(1)} kWh
          </div>
        </div>

        <div style={{ padding: '10px 12px', borderRadius: 11, background: 'rgba(255,255,255,0.03)', border: '1px solid rgba(255,255,255,0.06)' }}>
          <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>Syklit & käyttöikä</div>
          <div style={{ fontSize: 19, fontWeight: 800, color: '#38bdf8', marginTop: 2 }}>
            {data.totalCycles.toFixed(1)} / {data.ratedCycles}
          </div>
          <div style={{ fontSize: 11, color: 'var(--text-secondary)', marginTop: 2 }}>
            {data.totalThroughputKwh} kWh · arvio {data.estRemainingYears != null ? `~${data.estRemainingYears} v` : '—'}
          </div>
        </div>

        <div style={{ padding: '10px 12px', borderRadius: 11, background: 'rgba(255,255,255,0.03)', border: '1px solid rgba(255,255,255,0.06)' }}>
          <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>Kennoero (14 pv)</div>
          <div style={{ fontSize: 19, fontWeight: 800, color: cellColor, marginTop: 2 }}>
            {data.avgCellDeltaMv != null ? `${data.avgCellDeltaMv} mV` : '—'}
          </div>
          <div style={{ fontSize: 11, color: 'var(--text-secondary)', marginTop: 2 }}>
            Huippu {data.maxCellDeltaMv != null ? `${data.maxCellDeltaMv} mV` : '—'} (raja 60 mV)
          </div>
        </div>

        <div style={{ padding: '10px 12px', borderRadius: 11, background: 'rgba(255,255,255,0.03)', border: '1px solid rgba(255,255,255,0.06)' }}>
          <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>Hyötysuhde (30 pv)</div>
          <div style={{ fontSize: 19, fontWeight: 800, color: '#c084fc', marginTop: 2 }}>
            {data.roundTripEff30 != null ? `${data.roundTripEff30.toFixed(1)} %` : '—'}
          </div>
          <div style={{ fontSize: 11, color: 'var(--text-secondary)', marginTop: 2 }}>
            Lataus {data.chargeEff30 != null ? `${data.chargeEff30.toFixed(0)}%` : '—'} · Purku {data.dischargeEff30 != null ? `${data.dischargeEff30.toFixed(0)}%` : '—'}
          </div>
        </div>

        <div style={{ padding: '10px 12px', borderRadius: 11, background: 'rgba(255,255,255,0.03)', border: '1px solid rgba(255,255,255,0.06)' }}>
          <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>Akun lämpötila (14 pv)</div>
          <div style={{ fontSize: 19, fontWeight: 800, color: '#fbbf24', marginTop: 2 }}>
            {data.avgTempC != null ? `${data.avgTempC.toFixed(1)} °C` : '—'}
          </div>
          <div style={{ fontSize: 11, color: 'var(--text-secondary)', marginTop: 2 }}>
            {data.minTempC != null && data.maxTempC != null ? `${data.minTempC.toFixed(1)} … ${data.maxTempC.toFixed(1)} °C` : '—'}
          </div>
        </div>
      </div>
    </div>
  );
}
