import React, { useState, useEffect, useMemo } from 'react';
import {
  ResponsiveContainer,
  BarChart,
  Bar,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
} from 'recharts';
import { apiFetch } from '../lib/api';

interface CombinedMonthlyRow {
  month: string;
  vilpSavingsEur: number;
  victronProfitEur: number;
  totalEur: number;
  vilpCop: number | null;
  victronCycles: number;
  vilpDays: number;
  victronDays: number;
}

interface CombinedSavingsData {
  today: {
    date: string;
    vilpSavingsEur: number;
    victronProfitEur: number;
    totalEur: number;
  };
  month: {
    month: string;
    vilpSavingsEur: number;
    victronProfitEur: number;
    totalEur: number;
  };
  allTime: {
    vilpDaysCount: number;
    victronDaysCount: number;
    firstDate: string | null;
    vilpSavingsEur: number;
    victronProfitEur: number;
    totalEur: number;
    vilpAvgCop: number | null;
    victronCycles: number;
  };
  monthly: CombinedMonthlyRow[];
  investment: {
    totalInvestmentEur: number;
    batteryInvestmentEur: number;
    recoveredEur: number;
    recoveredPct: number | null;
    estAnnualVilpEur: number;
    estAnnualVictronEur: number;
    estimatedAnnualSavingsEur: number;
    paybackYears: number | null;
    sipoPct: number | null;
    vilpProjectionSource: 'realized' | 'model' | string;
    victronProjectionSource: 'realized' | 'model' | string;
    vilpDailyAvgEur?: number | null;
    victronDailyAvgEur?: number | null;
    victronOperationalDays?: number;
    projection20y: {
      grossEur: number;
      netAfterInitialEur: number;
      lifecycleReserveEur: number;
      netAfterLifecycleEur: number;
    };
  };
  ts: number;
}

const MONTH_SHORT_FI: Record<string, string> = {
  '01': 'Tammi',
  '02': 'Helmi',
  '03': 'Maalis',
  '04': 'Huhti',
  '05': 'Touko',
  '06': 'Kesä',
  '07': 'Heinä',
  '08': 'Elo',
  '09': 'Syys',
  '10': 'Loka',
  '11': 'Marras',
  '12': 'Joulu',
};

function fmtMonthShort(ym: string): string {
  const [y, m] = ym.split('-');
  return `${MONTH_SHORT_FI[m] || m} '${(y || '').slice(2)}`;
}

function fmtEur(v: number | null | undefined, dec = 2): string {
  if (v === null || v === undefined || !isFinite(v)) return '—';
  return `${v.toLocaleString('fi-FI', { minimumFractionDigits: dec, maximumFractionDigits: dec })} €`;
}

export const CombinedSavingsCard: React.FC<{ readOnly?: boolean }> = ({ readOnly = false }) => {
  const [data, setData] = useState<CombinedSavingsData | null>(null);
  const [loading, setLoading] = useState(true);
  const [showEditInv, setShowEditInv] = useState(false);
  const [invDraft, setInvDraft] = useState('15000');
  const [saving, setSaving] = useState(false);
  const [selectedIdx, setSelectedIdx] = useState<number>(-1);

  const loadData = async () => {
    try {
      const res = await apiFetch('/api/costs/combined-savings');
      if (res.ok) {
        const json: CombinedSavingsData = await res.json();
        setData(json);
        setInvDraft(String(json.investment.totalInvestmentEur));
      }
    } catch (err) {
      console.error('Failed to fetch combined savings:', err);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadData();
    const timer = setInterval(loadData, 60_000);
    return () => clearInterval(timer);
  }, []);

  const handleSaveInvestment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (readOnly) return;
    setSaving(true);
    try {
      const res = await apiFetch('/api/costs/combined-investment', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ totalInvestmentEur: parseFloat(invDraft) || 15000 }),
      });
      if (res.ok) {
        const json = await res.json();
        if (json.summary) setData(json.summary);
        setShowEditInv(false);
      }
    } finally {
      setSaving(false);
    }
  };

  const chartData = useMemo(() => {
    return (data?.monthly || []).map((m, idx) => ({
      idx,
      label: fmtMonthShort(m.month),
      vilpEur: Number(m.vilpSavingsEur.toFixed(2)),
      victronEur: Number(Math.max(0, m.victronProfitEur).toFixed(2)),
      raw: m,
    }));
  }, [data?.monthly]);

  const activeMonth: CombinedMonthlyRow | null = useMemo(() => {
    const rows = data?.monthly || [];
    if (rows.length === 0) return null;
    if (selectedIdx >= 0 && selectedIdx < rows.length) return rows[selectedIdx];
    return rows[rows.length - 1];
  }, [data?.monthly, selectedIdx]);

  if (loading && !data) {
    return (
      <div className="card" style={{ padding: 22, textAlign: 'center', color: 'var(--text-muted)' }}>
        ⏳ Ladataan koko järjestelmän yhdistettyjä säästöjä...
      </div>
    );
  }

  if (!data) return null;

  const { today, month, allTime, investment: inv } = data;
  const pct = Math.min(100, Math.max(0, inv.recoveredPct ?? 0));

  return (
    <div
      className="card"
      style={{
        borderColor: 'rgba(74, 222, 128, 0.3)',
        background: 'linear-gradient(155deg, rgba(16, 185, 129, 0.08) 0%, rgba(15, 23, 42, 0.92) 60%)',
      }}
    >
      <div className="card-header" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 10 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <span className="card-icon">🏆</span>
          <div>
            <span className="card-title">Koko järjestelmän kokonaissäästöt (VILP + Victron Akusto)</span>
            <div style={{ fontSize: 11.5, color: 'var(--text-muted)', marginTop: 2 }}>
              Yhdistetty toteutunut säästö & myyntituotto · Kokonaisinvestointi {fmtEur(inv.totalInvestmentEur, 0)}
            </div>
          </div>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          {inv.paybackYears != null && (
            <span
              className="badge"
              style={{
                background: 'rgba(74, 222, 128, 0.14)',
                color: '#4ade80',
                border: '1px solid rgba(74, 222, 128, 0.35)',
              }}
            >
              ⏱️ Takaisinmaksu ~{inv.paybackYears} v · SiPo {inv.sipoPct}%
            </span>
          )}
          {!readOnly && (
            <button
              type="button"
              className="btn btn-xs btn-secondary"
              onClick={() => setShowEditInv((v) => !v)}
            >
              ⚙️ {showEditInv ? 'Sulje' : 'Investointi'}
            </button>
          )}
        </div>
      </div>

      <div className="card-body" style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
        {/* Optional total investment edit form */}
        {showEditInv && !readOnly && (
          <form
            onSubmit={handleSaveInvestment}
            style={{
              padding: '12px 14px',
              borderRadius: 10,
              background: 'rgba(255,255,255,0.035)',
              border: '1px solid rgba(255,255,255,0.09)',
              display: 'flex',
              alignItems: 'flex-end',
              gap: 10,
              flexWrap: 'wrap',
            }}
          >
            <div>
              <label className="form-label">Koko energiajärjestelmän hankintahinta (€)</label>
              <input
                type="number"
                min="0"
                max="500000"
                step="100"
                value={invDraft}
                onChange={(e) => setInvDraft(e.target.value)}
                style={{ width: 170 }}
              />
            </div>
            <button type="submit" disabled={saving} className="btn btn-sm btn-primary">
              {saving ? 'Tallennetaan...' : '💾 Tallenna'}
            </button>
            <span style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
              Sisältää VILP + asennukset + Victron-akusto ({fmtEur(inv.batteryInvestmentEur, 0)}).
            </span>
          </form>
        )}

        {/* 4 Combined KPI Cards */}
        <div className="metrics-grid metrics-grid-4">
          <div className="metric-box">
            <span className="metric-label">📅 Tänään yhteensä</span>
            <span className="metric-value" style={{ fontSize: 22, color: '#4ade80' }}>
              +{fmtEur(today.totalEur)}
            </span>
            <span style={{ fontSize: 11.5, color: 'var(--text-muted)', fontVariantNumeric: 'tabular-nums' }}>
              🔥 VILP {today.vilpSavingsEur.toFixed(2)} € · 🔋 Akku {today.victronProfitEur.toFixed(2)} €
            </span>
          </div>

          <div className="metric-box">
            <span className="metric-label">🗓️ Kuukausi ({month.month})</span>
            <span className="metric-value" style={{ fontSize: 22, color: '#38bdf8' }}>
              +{fmtEur(month.totalEur)}
            </span>
            <span style={{ fontSize: 11.5, color: 'var(--text-muted)', fontVariantNumeric: 'tabular-nums' }}>
              🔥 VILP {month.vilpSavingsEur.toFixed(1)} € · 🔋 Akku {month.victronProfitEur.toFixed(1)} €
            </span>
          </div>

          <div className="metric-box">
            <span className="metric-label">🏆 Koko historia yhteensä</span>
            <span className="metric-value" style={{ fontSize: 22, color: '#c084fc' }}>
              +{fmtEur(allTime.totalEur)}
            </span>
            <span style={{ fontSize: 11.5, color: 'var(--text-muted)', fontVariantNumeric: 'tabular-nums' }}>
              🔥 {allTime.vilpSavingsEur.toFixed(0)} €{allTime.vilpAvgCop ? ` (COP ${allTime.vilpAvgCop})` : ''} · 🔋 {allTime.victronProfitEur.toFixed(0)} €
            </span>
          </div>

          <div className="metric-box">
            <span className="metric-label">🚀 20 v nettosäästöarvio</span>
            <span className="metric-value" style={{ fontSize: 22, color: '#facc15' }}>
              +{fmtEur(inv.projection20y.netAfterLifecycleEur, 0)}
            </span>
            <span style={{ fontSize: 11.5, color: 'var(--text-muted)', fontVariantNumeric: 'tabular-nums' }}>
              ~{fmtEur(inv.estimatedAnnualSavingsEur, 0)}/v · Brutto {fmtEur(inv.projection20y.grossEur, 0)}
            </span>
          </div>
        </div>

        {/* Whole-System Investment Payback Progress Bar */}
        <div
          style={{
            padding: '12px 14px',
            borderRadius: 10,
            background: 'rgba(255,255,255,0.03)',
            border: '1px solid rgba(255,255,255,0.07)',
          }}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8, fontSize: 12, marginBottom: 6 }}>
            <span style={{ color: 'var(--text-secondary)' }}>
              Toteutunut kuoletus koko investoinnista:{' '}
              <strong style={{ color: '#4ade80', fontVariantNumeric: 'tabular-nums' }}>
                {fmtEur(inv.recoveredEur)} / {fmtEur(inv.totalInvestmentEur, 0)}
              </strong>
              {allTime.firstDate && (
                <span style={{ color: 'var(--text-muted)', marginLeft: 6 }}>
                  (seuranta alkaen {allTime.firstDate})
                </span>
              )}
            </span>
            <strong style={{ color: '#38bdf8', fontVariantNumeric: 'tabular-nums' }}>
              {pct.toFixed(1)} % kuoletettu
            </strong>
          </div>
          <div style={{ height: 9, borderRadius: 99, background: 'rgba(255,255,255,0.08)', overflow: 'hidden' }}>
            <div
              style={{
                width: `${pct}%`,
                height: '100%',
                borderRadius: 99,
                background: 'linear-gradient(90deg, #f59e0b, #4ade80, #c084fc)',
                transition: 'width 0.5s ease',
              }}
            />
          </div>
          <div style={{ display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8, marginTop: 8, fontSize: 11.5, color: 'var(--text-muted)' }}>
            <span>
              Vuosiarvio: 🔥 VILP ~{fmtEur(inv.estAnnualVilpEur, 0)} (
              {inv.vilpProjectionSource === 'realized' && inv.vilpDailyAvgEur != null
                ? `ka. ${fmtEur(inv.vilpDailyAvgEur, 2)}/pv`
                : 'malli'}
              ) + 🔋 Akku ~{fmtEur(inv.estAnnualVictronEur, 0)} (
              {inv.victronProjectionSource === 'realized' && inv.victronDailyAvgEur != null
                ? `ka. ${fmtEur(inv.victronDailyAvgEur, 2)}/pv · ${inv.victronOperationalDays ?? 1} pv`
                : 'malli'}
              )
            </span>
            <span>
              20 v netto sis. {fmtEur(inv.projection20y.lifecycleReserveEur, 0)} elinkaari-/huoltovaran (ilman uusintoja +{fmtEur(inv.projection20y.netAfterInitialEur, 0)})
            </span>
          </div>
        </div>

        {/* Stacked Monthly Combined Savings Chart */}
        {chartData.length > 0 && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {activeMonth && (
              <div
                style={{
                  padding: '8px 12px',
                  borderRadius: 8,
                  background: 'rgba(255,255,255,0.035)',
                  border: '1px solid rgba(255,255,255,0.08)',
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  flexWrap: 'wrap',
                  gap: 10,
                  fontSize: 12,
                  fontVariantNumeric: 'tabular-nums',
                }}
              >
                <strong>{fmtMonthShort(activeMonth.month)} ({activeMonth.month})</strong>
                <div style={{ display: 'flex', gap: 14, flexWrap: 'wrap' }}>
                  <span>🔥 VILP: <strong style={{ color: '#f59e0b' }}>+{activeMonth.vilpSavingsEur.toFixed(1)} €</strong>{activeMonth.vilpCop ? ` (COP ${activeMonth.vilpCop})` : ''}</span>
                  <span>🔋 Akku: <strong style={{ color: '#c084fc' }}>+{activeMonth.victronProfitEur.toFixed(1)} €</strong></span>
                  <span>Yhteensä: <strong style={{ color: '#4ade80' }}>+{activeMonth.totalEur.toFixed(1)} €</strong></span>
                </div>
              </div>
            )}

            <div style={{ width: '100%', height: 200 }}>
              <ResponsiveContainer width="100%" height="100%">
                <BarChart
                  data={chartData}
                  margin={{ top: 8, right: 6, left: -12, bottom: 2 }}
                  onMouseMove={(st: any) => {
                    if (st && typeof st.activeTooltipIndex === 'number') {
                      setSelectedIdx(st.activeTooltipIndex);
                    }
                  }}
                  onClick={(st: any) => {
                    if (st && typeof st.activeTooltipIndex === 'number') {
                      setSelectedIdx(st.activeTooltipIndex);
                    }
                  }}
                >
                  <CartesianGrid strokeDasharray="3 3" stroke="rgba(255,255,255,0.06)" vertical={false} />
                  <XAxis dataKey="label" tick={{ fill: '#94a3b8', fontSize: 11 }} axisLine={false} tickLine={false} />
                  <YAxis tick={{ fill: '#94a3b8', fontSize: 11 }} axisLine={false} tickLine={false} unit=" €" />
                  <Tooltip content={() => null} cursor={{ fill: 'rgba(255,255,255,0.06)' }} />
                  <Bar dataKey="vilpEur" stackId="sav" fill="#f59e0b" maxBarSize={32} radius={[0, 0, 0, 0]} isAnimationActive={false} />
                  <Bar dataKey="victronEur" stackId="sav" fill="#c084fc" maxBarSize={32} radius={[4, 4, 0, 0]} isAnimationActive={false} />
                </BarChart>
              </ResponsiveContainer>
            </div>

            <div style={{ display: 'flex', gap: 14, flexWrap: 'wrap', fontSize: 11.5, color: 'var(--text-muted)' }}>
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                <span style={{ width: 10, height: 10, borderRadius: 2, background: '#f59e0b' }} /> VILP-säästö vs suora sähkö (€)
              </span>
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                <span style={{ width: 10, height: 10, borderRadius: 2, background: '#c084fc' }} /> Victron Akusto nettotuotto (€)
              </span>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
