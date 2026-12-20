import { useEffect, useState } from 'react';
import { apiFetch } from '../lib/api';

interface SavingsPeriod {
  days: number;
  fromDate: string | null;
  toDate: string | null;
  realizedPriceCentsKwh: number;
  realizedSpotTransferCentsKwh: number;
  heat: {
    consumptionKwh: number;
    productionKwh: number;
    savedKwh: number;
    cop: number | null;
    savedEur: number;
    annualizedEur: number;
  };
  dhw: {
    consumptionKwh: number;
    productionKwh: number;
    savedKwh: number;
    cop: number | null;
    savedEur: number;
    annualizedEur: number;
    netInvestmentEur: number;
  };
  battery: {
    days: number;
    dischargedKwh: number;
    cycles: number;
    netProfitEur: number;
    netAfterWearEur: number;
    annualizedEur: number;
  };
  totalSavedEur: number;
  annualizedTotalEur: number;
}

interface SavingsResponse {
  period30d: SavingsPeriod;
  periodAll: SavingsPeriod;
  updatedAt: number;
}

export function SavingsSummaryCard() {
  const [data, setData] = useState<SavingsResponse | null>(null);
  const [period, setPeriod] = useState<'30d' | 'all'>('30d');

  useEffect(() => {
    let cancelled = false;
    apiFetch('/api/savings/summary')
      .then((r) => (r.ok ? r.json() : null))
      .then((json) => {
        if (!cancelled && json?.period30d) setData(json);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  if (!data) return null;
  const p = period === '30d' ? data.period30d : data.periodAll;
  const allDhwPaidPct = Math.min(
    100,
    Math.round((data.periodAll.dhw.savedEur / Math.max(1, data.periodAll.dhw.netInvestmentEur)) * 100)
  );

  return (
    <div
      className="card"
      style={{
        marginTop: 18,
        padding: '16px 18px',
        background: 'linear-gradient(135deg, rgba(16, 185, 129, 0.08) 0%, rgba(15, 23, 42, 0.72) 55%, rgba(56, 189, 248, 0.08) 100%)',
        border: '1px solid rgba(52, 211, 153, 0.22)',
      }}
    >
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10, marginBottom: 14 }}>
        <div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <span style={{ fontSize: 18 }}>💶</span>
            <span style={{ fontSize: 15, fontWeight: 700, color: 'var(--text-primary)' }}>
              Kotiäly Säästöt yhteensä
            </span>
          </div>
          <div style={{ fontSize: 11.5, color: 'var(--text-muted)', marginTop: 2 }}>
            Toteutuneella kokonaishinnalla <strong>{p.realizedPriceCentsKwh.toFixed(2)} snt/kWh</strong> (sis. siirto + sähkövero) · {p.days} pv
          </div>
        </div>

        <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
          <button
            type="button"
            onClick={() => setPeriod('30d')}
            style={{
              padding: '5px 11px',
              borderRadius: 8,
              fontSize: 11.5,
              fontWeight: 600,
              cursor: 'pointer',
              border: period === '30d' ? '1px solid rgba(52, 211, 153, 0.5)' : '1px solid rgba(255,255,255,0.1)',
              background: period === '30d' ? 'rgba(16, 185, 129, 0.2)' : 'rgba(255,255,255,0.04)',
              color: period === '30d' ? '#34d399' : 'var(--text-secondary)',
            }}
          >
            30 pv
          </button>
          <button
            type="button"
            onClick={() => setPeriod('all')}
            style={{
              padding: '5px 11px',
              borderRadius: 8,
              fontSize: 11.5,
              fontWeight: 600,
              cursor: 'pointer',
              border: period === 'all' ? '1px solid rgba(52, 211, 153, 0.5)' : '1px solid rgba(255,255,255,0.1)',
              background: period === 'all' ? 'rgba(16, 185, 129, 0.2)' : 'rgba(255,255,255,0.04)',
              color: period === 'all' ? '#34d399' : 'var(--text-secondary)',
            }}
          >
            Kaikki ({data.periodAll.days} pv)
          </button>
        </div>
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(185px, 1fr))', gap: 10 }}>
        {/* Total */}
        <div
          style={{
            padding: '12px 14px',
            borderRadius: 12,
            background: 'rgba(16, 185, 129, 0.12)',
            border: '1px solid rgba(52, 211, 153, 0.3)',
          }}
        >
          <div style={{ fontSize: 11, color: '#a7f3d0', fontWeight: 600 }}>YHTEENSÄ ({period === '30d' ? '30 pv' : `${p.days} pv`})</div>
          <div style={{ fontSize: 24, fontWeight: 800, color: '#34d399', marginTop: 4 }}>
            +{Math.round(p.totalSavedEur).toLocaleString('fi-FI')} €
          </div>
          <div style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 3 }}>
            Vuositahti: <strong style={{ color: '#6ee7b7' }}>~{p.annualizedTotalEur.toLocaleString('fi-FI')} €/v</strong>
          </div>
        </div>

        {/* VILP Heating */}
        <div
          style={{
            padding: '12px 14px',
            borderRadius: 12,
            background: 'rgba(15, 23, 42, 0.55)',
            border: '1px solid rgba(249, 115, 22, 0.22)',
          }}
        >
          <div style={{ fontSize: 11, color: '#fdba74', fontWeight: 600 }}>🔥 VILP Lämmitys</div>
          <div style={{ fontSize: 20, fontWeight: 800, color: '#fb923c', marginTop: 4 }}>
            +{Math.round(p.heat.savedEur).toLocaleString('fi-FI')} €
          </div>
          <div style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 3 }}>
            Säästö {Math.round(p.heat.savedKwh)} kWh · COP {p.heat.cop ?? '—'}
          </div>
        </div>

        {/* DHW Tank */}
        <div
          style={{
            padding: '12px 14px',
            borderRadius: 12,
            background: 'rgba(15, 23, 42, 0.55)',
            border: '1px solid rgba(56, 189, 248, 0.22)',
          }}
        >
          <div style={{ fontSize: 11, color: '#7dd3fc', fontWeight: 600 }}>🚿 Käyttövesi (284 L)</div>
          <div style={{ fontSize: 20, fontWeight: 800, color: '#38bdf8', marginTop: 4 }}>
            +{Math.round(p.dhw.savedEur).toLocaleString('fi-FI')} €
          </div>
          <div style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 3 }}>
            Säästö {Math.round(p.dhw.savedKwh)} kWh · COP {p.dhw.cop ?? '—'} · Kuolettunut {allDhwPaidPct}%
          </div>
        </div>

        {/* Victron Battery */}
        <div
          style={{
            padding: '12px 14px',
            borderRadius: 12,
            background: 'rgba(15, 23, 42, 0.55)',
            border: '1px solid rgba(74, 222, 128, 0.22)',
          }}
        >
          <div style={{ fontSize: 11, color: '#86efac', fontWeight: 600 }}>🔋 Victron Akusto</div>
          <div style={{ fontSize: 20, fontWeight: 800, color: '#4ade80', marginTop: 4 }}>
            +{p.battery.netProfitEur.toFixed(2)} €
          </div>
          <div style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 3 }}>
            {p.battery.days} pv · Purettu {p.battery.dischargedKwh} kWh · {p.battery.cycles} sykliä
          </div>
        </div>
      </div>
    </div>
  );
}
