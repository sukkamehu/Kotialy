import { useEffect, useState } from 'react';
import { apiFetch } from '../lib/api';

interface PhaseRow {
  phase: string;
  label: string;
  hasVictron: boolean;
  currentA: number | null;
  powerW: number | null;
  houseConsumptionW: number | null;
  loadPct: number;
  peakTodayA: number | null;
  peak7dA: number | null;
  peak7dTs: number | null;
}

interface PhasesPayload {
  maxFuseA: number;
  maxConnectionKw: number;
  totalGridW: number | null;
  totalHouseW: number | null;
  maxPhaseA: number;
  phases: PhaseRow[];
  stormWatch: {
    active: boolean;
    thresholdMs: number;
    peakWindMs: number;
    peakWindTime: number | null;
    reserveSocPct: number;
  };
}

export function PhaseLoadMeterCard() {
  const [data, setData] = useState<PhasesPayload | null>(null);

  useEffect(() => {
    let cancelled = false;
    const load = () => {
      apiFetch('/api/victron/phases')
        .then((r) => (r.ok ? r.json() : null))
        .then((j) => {
          if (!cancelled && j?.ok) setData(j);
        })
        .catch(() => {});
    };
    load();
    const timer = setInterval(load, 15_000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, []);

  if (!data) return null;

  const sw = data.stormWatch;
  const swTimeStr = sw.peakWindTime
    ? new Date(sw.peakWindTime).toLocaleString('fi-FI', { weekday: 'short', hour: '2-digit', minute: '2-digit' })
    : null;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      {/* Storm Watch Status Banner */}
      <div
        className="card"
        style={{
          padding: '13px 16px',
          borderRadius: 14,
          background: sw.active
            ? 'linear-gradient(135deg, rgba(245, 158, 11, 0.2) 0%, rgba(15, 23, 42, 0.92) 70%)'
            : 'rgba(15, 23, 42, 0.65)',
          border: sw.active
            ? '1px solid rgba(245, 158, 11, 0.55)'
            : '1px solid rgba(56, 189, 248, 0.2)',
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          flexWrap: 'wrap',
          gap: 10,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <span style={{ fontSize: 20 }}>{sw.active ? '⛈️' : '🌬️'}</span>
          <div>
            <div style={{ fontSize: 13.5, fontWeight: 700, color: sw.active ? '#fbbf24' : 'var(--text-primary)' }}>
              {sw.active
                ? `Storm Watch AKTIIVINEN — turvavaraus ≥ ${sw.reserveSocPct} %`
                : 'Storm Watch (Myrskyvarautuminen) · Valmiustila'}
            </div>
            <div style={{ fontSize: 11.5, color: 'var(--text-muted)', marginTop: 1 }}>
              24 h huipputuuli ennusteessa:{' '}
              <strong style={{ color: sw.active ? '#fbbf24' : 'var(--text-secondary)' }}>
                {sw.peakWindMs.toFixed(1)} m/s
              </strong>
              {swTimeStr ? ` (${swTimeStr})` : ''} · aktivointiraja {sw.thresholdMs.toFixed(0)} m/s (puuskat ~20+ m/s)
            </div>
          </div>
        </div>
        <span
          style={{
            padding: '4px 10px',
            borderRadius: 999,
            fontSize: 11,
            fontWeight: 700,
            background: sw.active ? 'rgba(245, 158, 11, 0.2)' : 'rgba(74, 222, 128, 0.14)',
            border: sw.active ? '1px solid rgba(245, 158, 11, 0.5)' : '1px solid rgba(74, 222, 128, 0.35)',
            color: sw.active ? '#fbbf24' : '#4ade80',
          }}
        >
          {sw.active ? `⚡ Varaus ≥ ${sw.reserveSocPct} %` : '✓ Normaali sää'}
        </span>
      </div>

      {/* 3-Phase 35A Main Fuse Meter */}
      <div
        className="card"
        style={{
          padding: '16px 18px',
          borderRadius: 16,
          background: 'linear-gradient(165deg, rgba(19, 29, 51, 0.92) 0%, rgba(10, 15, 29, 0.96) 100%)',
          border: '1px solid rgba(56, 189, 248, 0.24)',
        }}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8, marginBottom: 14 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <span style={{ fontSize: 19 }}>⚡</span>
            <div>
              <div style={{ fontSize: 14.5, fontWeight: 700, color: 'var(--text-primary)' }}>
                3-vaiheinen pääsulakemittari (3 × {data.maxFuseA} A · {data.maxConnectionKw} kW)
              </div>
              <div style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
                Reaaliaikainen vaihekuormitus ja 7 pv huippuvirrat · Sulakesuojaus L1 ≥ 29 A / yht. ≥ 18 kW
              </div>
            </div>
          </div>
          {data.totalGridW != null && (
            <span style={{ fontSize: 12.5, fontWeight: 700, color: '#38bdf8' }}>
              Verkko: {(data.totalGridW / 1000).toFixed(2)} kW
            </span>
          )}
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          {data.phases.map((p) => {
            const absA = p.currentA != null ? Math.abs(p.currentA) : 0;
            const isExport = p.currentA != null && p.currentA < -0.5;
            const barColor =
              p.loadPct >= 80 ? '#ef4444' : p.loadPct >= 60 ? '#f59e0b' : isExport ? '#c084fc' : '#38bdf8';
            const peak7Pct = p.peak7dA != null ? Math.min(100, Math.round((p.peak7dA / data.maxFuseA) * 100)) : null;

            return (
              <div key={p.phase} style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', flexWrap: 'wrap', gap: 6 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
                    <span
                      style={{
                        fontSize: 11.5,
                        fontWeight: 800,
                        padding: '2px 7px',
                        borderRadius: 6,
                        background: p.hasVictron ? 'rgba(74, 222, 128, 0.16)' : 'rgba(255, 255, 255, 0.08)',
                        color: p.hasVictron ? '#4ade80' : 'var(--text-primary)',
                      }}
                    >
                      {p.phase}
                    </span>
                    <span style={{ fontSize: 12, color: 'var(--text-secondary)' }}>{p.label}</span>
                  </div>

                  <div style={{ display: 'flex', alignItems: 'baseline', gap: 10, fontSize: 12, fontVariantNumeric: 'tabular-nums' }}>
                    <strong style={{ color: barColor }}>
                      {p.currentA != null ? `${p.currentA > 0 ? '+' : ''}${p.currentA.toFixed(1)} A` : '—'}
                    </strong>
                    <span style={{ color: 'var(--text-muted)' }}>
                      ({p.loadPct} % · {p.powerW != null ? `${(p.powerW / 1000).toFixed(2)} kW` : '—'})
                    </span>
                    <span style={{ color: 'var(--text-muted)', fontSize: 11 }}>
                      Tänään max: <strong style={{ color: 'var(--text-secondary)' }}>{p.peakTodayA != null ? `${p.peakTodayA} A` : '—'}</strong> · 7 pv max:{' '}
                      <strong style={{ color: (p.peak7dA || 0) >= 28 ? '#f59e0b' : 'var(--text-secondary)' }}>
                        {p.peak7dA != null ? `${p.peak7dA} A` : '—'}
                      </strong>
                    </span>
                  </div>
                </div>

                {/* Progress bar with 25A peak-shave marker and 7d peak tick */}
                <div style={{ position: 'relative', height: 9, borderRadius: 99, background: 'rgba(255,255,255,0.08)', overflow: 'hidden' }}>
                  <div
                    style={{
                      width: `${Math.max(absA > 0.2 ? 2 : 0, p.loadPct)}%`,
                      height: '100%',
                      background: barColor,
                      borderRadius: 99,
                      transition: 'width 0.4s ease',
                    }}
                  />
                  {/* 29 A reference line (~83% of 35A) */}
                  <div
                    title="29 A (Peak Shaving / sulakesuojaraja)"
                    style={{
                      position: 'absolute',
                      left: `${Math.round((29 / data.maxFuseA) * 100)}%`,
                      top: 0,
                      bottom: 0,
                      width: 2,
                      background: 'rgba(250, 204, 21, 0.55)',
                    }}
                  />
                  {/* 7-day peak marker */}
                  {peak7Pct != null && (
                    <div
                      title={`7 pv huippu: ${p.peak7dA} A`}
                      style={{
                        position: 'absolute',
                        left: `${peak7Pct}%`,
                        top: 0,
                        bottom: 0,
                        width: 3,
                        background: '#f87171',
                      }}
                    />
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
