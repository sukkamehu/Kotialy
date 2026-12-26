import { useEffect, useState } from 'react';
import { apiFetch } from '../lib/api';

interface AwayState {
  active: boolean;
  until: number | null;
  tempDropC: number;
  baseIndoorTargetC: number;
  effectiveIndoorTargetC: number;
}

export function AwayModeCard({ readOnly = false }: { readOnly?: boolean }) {
  const [away, setAway] = useState<AwayState | null>(null);
  const [busy, setBusy] = useState(false);

  const load = () => {
    apiFetch('/api/away')
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => {
        if (j?.ok) setAway(j);
      })
      .catch(() => {});
  };

  useEffect(() => {
    load();
  }, []);

  const setAwayMode = async (enabled: boolean, days?: number) => {
    if (readOnly || busy) return;
    setBusy(true);
    try {
      const res = await apiFetch('/api/away', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled, days, tempDropC: 2.0 }),
      });
      const j = await res.json();
      if (j?.ok) setAway(j);
    } finally {
      setBusy(false);
    }
  };

  if (!away) return null;

  const untilLabel = away.until
    ? new Date(away.until).toLocaleDateString('fi-FI', {
        weekday: 'short',
        day: 'numeric',
        month: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
      })
    : 'toistaiseksi';

  return (
    <div
      className="card"
      style={{
        marginTop: 14,
        padding: '13px 16px',
        borderRadius: 16,
        background: away.active
          ? 'linear-gradient(135deg, rgba(56, 189, 248, 0.16) 0%, rgba(15, 23, 42, 0.92) 70%)'
          : 'rgba(15, 23, 42, 0.65)',
        border: away.active
          ? '1px solid rgba(56, 189, 248, 0.5)'
          : '1px solid rgba(255, 255, 255, 0.08)',
        display: 'flex',
        justifyContent: 'space-between',
        alignItems: 'center',
        flexWrap: 'wrap',
        gap: 10,
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
        <span style={{ fontSize: 20 }}>{away.active ? '🧳' : '🏠'}</span>
        <div>
          <div style={{ fontSize: 13.5, fontWeight: 700, color: away.active ? '#38bdf8' : 'var(--text-primary)' }}>
            {away.active ? `Poissaolo- / Lomatila AKTIIVINEN (${untilLabel})` : 'Poissaolo- / Lomatila'}
          </div>
          <div style={{ fontSize: 11.5, color: 'var(--text-muted)', marginTop: 1 }}>
            {away.active
              ? `Sisälämpö ${away.effectiveIndoorTargetC.toFixed(1)} °C (−${away.tempDropC.toFixed(1)} °C) · LKV 44 °C · LKV-kierto pois · Sauna lukittu`
              : `Yhdellä napilla: sisälämpö −${away.tempDropC.toFixed(1)} °C, LKV minimiin, LKV-kierto pois ja sauna lukkoon`}
          </div>
        </div>
      </div>

      {!readOnly && (
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          {away.active ? (
            <button
              type="button"
              disabled={busy}
              onClick={() => setAwayMode(false)}
              style={{
                padding: '6px 13px',
                borderRadius: 9,
                fontSize: 12,
                fontWeight: 700,
                border: '1px solid rgba(74, 222, 128, 0.5)',
                background: 'rgba(74, 222, 128, 0.18)',
                color: '#4ade80',
                cursor: busy ? 'wait' : 'pointer',
              }}
            >
              🏠 Paluu kotiin (Sammuta)
            </button>
          ) : (
            <>
              {[
                ['Viikonloppu (2 pv)', 2],
                ['Viikko (7 pv)', 7],
                ['Toistaiseksi', 0],
              ].map(([lbl, d]) => (
                <button
                  key={String(lbl)}
                  type="button"
                  disabled={busy}
                  onClick={() => setAwayMode(true, Number(d))}
                  style={{
                    padding: '5px 10px',
                    borderRadius: 8,
                    fontSize: 11.5,
                    fontWeight: 600,
                    border: '1px solid rgba(56, 189, 248, 0.35)',
                    background: 'rgba(56, 189, 248, 0.12)',
                    color: '#7dd3fc',
                    cursor: busy ? 'wait' : 'pointer',
                  }}
                >
                  🧳 {lbl}
                </button>
              ))}
            </>
          )}
        </div>
      )}
    </div>
  );
}
