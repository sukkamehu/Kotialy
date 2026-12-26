import { useEffect, useState } from 'react';
import { apiFetch } from '../lib/api';

interface MonthlyBillData {
  monthLabel: string;
  daysInMonth: number;
  coveredDays: number;
  hoursCount: number;
  totalKwh: number;
  energyCostEur: number;
  transferCostEur: number;
  totalSoFarEur: number;
  projectedMonthEur: number;
  projectedMonthKwh: number;
  realizedEnergyCents: number | null;
  realizedTotalCents: number | null;
  marketAvgSpotVatCents: number | null;
  vsMarketPct: number | null;
  batteryNetProfitEur: number;
}

export function MonthlyBillCard() {
  const [data, setData] = useState<MonthlyBillData | null>(null);

  useEffect(() => {
    let cancelled = false;
    apiFetch('/api/billing/month')
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => {
        if (!cancelled && j?.ok) setData(j);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  if (!data || data.hoursCount === 0) return null;

  const progressPct = Math.min(100, Math.round((data.coveredDays / Math.max(1, data.daysInMonth)) * 100));
  const beatMarket = data.vsMarketPct != null && data.vsMarketPct < 0;

  return (
    <div
      className="card"
      style={{
        marginTop: 18,
        padding: '16px 18px',
        borderRadius: 18,
        background: 'linear-gradient(135deg, rgba(250, 204, 21, 0.08) 0%, rgba(15, 23, 42, 0.85) 55%, rgba(56, 189, 248, 0.07) 100%)',
        border: '1px solid rgba(250, 204, 21, 0.24)',
      }}
    >
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10, marginBottom: 12 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <span style={{ fontSize: 19 }}>🧾</span>
          <div>
            <div style={{ fontSize: 15, fontWeight: 700, color: 'var(--text-primary)', textTransform: 'capitalize' }}>
              Sähkölaskuri · {data.monthLabel}
            </div>
            <div style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
              Herrfors toteuma ({data.coveredDays.toFixed(1)} / {data.daysInMonth} pv · {progressPct} % kuukaudesta)
            </div>
          </div>
        </div>

        {data.vsMarketPct != null && (
          <span
            style={{
              padding: '4px 10px',
              borderRadius: 999,
              fontSize: 11.5,
              fontWeight: 700,
              background: beatMarket ? 'rgba(74, 222, 128, 0.16)' : 'rgba(248, 113, 113, 0.16)',
              border: beatMarket ? '1px solid rgba(74, 222, 128, 0.4)' : '1px solid rgba(248, 113, 113, 0.4)',
              color: beatMarket ? '#4ade80' : '#f87171',
            }}
          >
            {beatMarket
              ? `🎯 ${Math.abs(data.vsMarketPct).toFixed(1)} % alle pörssikeskiarvon`
              : `+${data.vsMarketPct.toFixed(1)} % yli pörssikeskiarvon`}
          </span>
        )}
      </div>

      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))',
          gap: 10,
        }}
      >
        <div style={{ padding: '10px 12px', borderRadius: 12, background: 'rgba(255,255,255,0.03)', border: '1px solid rgba(255,255,255,0.06)' }}>
          <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>Kertynyt lasku (energia + siirto)</div>
          <div style={{ fontSize: 22, fontWeight: 800, color: '#facc15', marginTop: 2 }}>
            {data.totalSoFarEur.toFixed(2)} €
          </div>
          <div style={{ fontSize: 11, color: 'var(--text-secondary)', marginTop: 2 }}>
            Energia {data.energyCostEur.toFixed(1)} € · Siirto {data.transferCostEur.toFixed(1)} €
          </div>
        </div>

        <div style={{ padding: '10px 12px', borderRadius: 12, background: 'rgba(255,255,255,0.03)', border: '1px solid rgba(255,255,255,0.06)' }}>
          <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>Koko kuukauden ennuste</div>
          <div style={{ fontSize: 22, fontWeight: 800, color: '#38bdf8', marginTop: 2 }}>
            ~{data.projectedMonthEur.toFixed(0)} €
          </div>
          <div style={{ fontSize: 11, color: 'var(--text-secondary)', marginTop: 2 }}>
            {data.totalKwh.toFixed(0)} kWh → ~{data.projectedMonthKwh} kWh/kk
          </div>
        </div>

        <div style={{ padding: '10px 12px', borderRadius: 12, background: 'rgba(255,255,255,0.03)', border: '1px solid rgba(255,255,255,0.06)' }}>
          <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>Toteutunut keskihinta</div>
          <div style={{ fontSize: 22, fontWeight: 800, color: '#4ade80', marginTop: 2 }}>
            {data.realizedTotalCents != null ? `${data.realizedTotalCents.toFixed(2)} snt` : '—'}
          </div>
          <div style={{ fontSize: 11, color: 'var(--text-secondary)', marginTop: 2 }}>
            Energia {data.realizedEnergyCents != null ? `${data.realizedEnergyCents.toFixed(2)}` : '—'} snt (pörssi ka. {data.marketAvgSpotVatCents != null ? `${data.marketAvgSpotVatCents.toFixed(2)}` : '—'} snt)
          </div>
        </div>

        {data.batteryNetProfitEur !== 0 && (
          <div style={{ padding: '10px 12px', borderRadius: 12, background: 'rgba(74, 222, 128, 0.06)', border: '1px solid rgba(74, 222, 128, 0.2)' }}>
            <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>Akun tuotto tässä kuussa</div>
            <div style={{ fontSize: 22, fontWeight: 800, color: data.batteryNetProfitEur >= 0 ? '#4ade80' : '#f87171', marginTop: 2 }}>
              {data.batteryNetProfitEur >= 0 ? '+' : ''}{data.batteryNetProfitEur.toFixed(2)} €
            </div>
            <div style={{ fontSize: 11, color: 'var(--text-secondary)', marginTop: 2 }}>
              Sisältyy jo pienempään laskuun
            </div>
          </div>
        )}
      </div>

      {/* Month progress bar */}
      <div style={{ marginTop: 10, height: 5, borderRadius: 99, background: 'rgba(255,255,255,0.08)', overflow: 'hidden' }}>
        <div
          style={{
            width: `${progressPct}%`,
            height: '100%',
            background: 'linear-gradient(90deg, #facc15 0%, #38bdf8 100%)',
            borderRadius: 99,
          }}
        />
      </div>
    </div>
  );
}
