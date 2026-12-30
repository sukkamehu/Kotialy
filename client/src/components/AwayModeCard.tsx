import { useEffect, useState } from 'react';
import { apiFetch } from '../lib/api';

export interface AwayState {
  active: boolean;
  preheating?: boolean;
  until: number | null;
  preheatHours: number;
  preheatStartsAt?: number | null;
  tempDropC: number;
  baseIndoorTargetC: number;
  effectiveIndoorTargetC: number;
}

const AWAY_EVENT = 'kotialy:away-changed';

function toLocalDateStr(ms: number): string {
  const d = new Date(ms);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function toLocalTimeStr(ms: number): string {
  const d = new Date(ms);
  const h = String(d.getHours()).padStart(2, '0');
  const min = String(d.getMinutes()).padStart(2, '0');
  return `${h}:${min}`;
}

function defaultReturnDate(): { date: string; time: string } {
  const d = new Date(Date.now() + 3 * 86400000);
  return { date: toLocalDateStr(d.getTime()), time: '18:00' };
}

function formatFiDateTime(ms: number): string {
  return new Date(ms).toLocaleDateString('fi-FI', {
    weekday: 'short',
    day: 'numeric',
    month: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function AwayModeCard({
  readOnly = false,
  compact = false,
}: {
  readOnly?: boolean;
  compact?: boolean;
}) {
  const [away, setAway] = useState<AwayState | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [expanded, setExpanded] = useState(false);

  const def = defaultReturnDate();
  const [returnDate, setReturnDate] = useState(def.date);
  const [returnTime, setReturnTime] = useState(def.time);
  const [indefinite, setIndefinite] = useState(false);
  const [tempDropC, setTempDropC] = useState(2.0);
  const [preheatHours, setPreheatHours] = useState(6);

  const syncFormFromState = (j: AwayState) => {
    setTempDropC(j.tempDropC ?? 2.0);
    setPreheatHours(j.preheatHours ?? 6);
    if (j.until && j.until > Date.now()) {
      setReturnDate(toLocalDateStr(j.until));
      setReturnTime(toLocalTimeStr(j.until));
      setIndefinite(false);
    } else if (j.active) {
      setIndefinite(true);
    }
  };

  useEffect(() => {
    apiFetch('/api/away')
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => {
        if (j?.ok) {
          setAway(j);
          syncFormFromState(j);
        }
      })
      .catch(() => {});

    const onSync = (ev: Event) => {
      const detail = (ev as CustomEvent<AwayState>).detail;
      if (detail) {
        setAway(detail);
        syncFormFromState(detail);
      }
    };
    window.addEventListener(AWAY_EVENT, onSync);
    return () => window.removeEventListener(AWAY_EVENT, onSync);
  }, []);

  const submitAway = async (payload: {
    enabled: boolean;
    until?: number | null;
    days?: number;
    tempDropC?: number;
    preheatHours?: number;
  }) => {
    if (readOnly || busy) return;
    setBusy(true);
    setError(null);
    try {
      const res = await apiFetch('/api/away', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const j = await res.json().catch(() => ({}));
      if (!res.ok || !j?.ok) {
        setError(j?.error || `Tallennus epäonnistui (HTTP ${res.status})`);
        return;
      }
      setAway(j);
      syncFormFromState(j);
      setExpanded(false);
      window.dispatchEvent(new CustomEvent(AWAY_EVENT, { detail: j }));
    } catch {
      setError('Yhteysvirhe palvelimeen');
    } finally {
      setBusy(false);
    }
  };

  const handleSaveSchedule = () => {
    if (indefinite) {
      submitAway({ enabled: true, until: 0, tempDropC, preheatHours });
      return;
    }
    if (!returnDate) {
      setError('Valitse paluupäivä tai "Toistaiseksi".');
      return;
    }
    const [y, m, d] = returnDate.split('-').map(Number);
    const [hh, mm] = (returnTime || '18:00').split(':').map(Number);
    const untilMs = new Date(y, m - 1, d, hh || 0, mm || 0, 0, 0).getTime();
    if (!isFinite(untilMs) || untilMs <= Date.now()) {
      setError('Paluuajan täytyy olla tulevaisuudessa.');
      return;
    }
    submitAway({ enabled: true, until: untilMs, tempDropC, preheatHours });
  };

  const applyPreset = (days: number) => {
    if (days === 0) {
      setIndefinite(true);
      return;
    }
    setIndefinite(false);
    const target = new Date(Date.now() + days * 86400000);
    setReturnDate(toLocalDateStr(target.getTime()));
    setReturnTime('18:00');
  };

  if (!away) return null;

  const untilLabel = away.until ? `paluu ${formatFiDateTime(away.until)}` : 'toistaiseksi';
  const preheatLabel =
    away.active && away.preheating
      ? '🔥 Esilämmitys käynnissä paluuta varten!'
      : away.active && away.preheatStartsAt && away.preheatHours > 0
        ? `Esilämmitys alkaa ${formatFiDateTime(away.preheatStartsAt)} (${away.preheatHours} h ennen paluuta)`
        : null;

  const minDateStr = toLocalDateStr(Date.now());

  return (
    <div
      className={compact ? undefined : 'card'}
      style={{
        marginTop: compact ? 8 : 14,
        padding: compact ? '11px 13px' : '13px 16px',
        borderRadius: compact ? 12 : 16,
        background: away.active
          ? away.preheating
            ? 'linear-gradient(135deg, rgba(251, 146, 60, 0.16) 0%, rgba(15, 23, 42, 0.92) 70%)'
            : 'linear-gradient(135deg, rgba(56, 189, 248, 0.16) 0%, rgba(15, 23, 42, 0.92) 70%)'
          : 'rgba(15, 23, 42, 0.65)',
        border: away.active
          ? away.preheating
            ? '1px solid rgba(251, 146, 60, 0.5)'
            : '1px solid rgba(56, 189, 248, 0.5)'
          : '1px solid rgba(255, 255, 255, 0.08)',
      }}
    >
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          flexWrap: 'wrap',
          gap: 10,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <span style={{ fontSize: compact ? 18 : 20 }}>
            {away.active ? (away.preheating ? '🔥' : '🧳') : '🏖️'}
          </span>
          <div>
            <div
              style={{
                fontSize: compact ? 13 : 13.5,
                fontWeight: 700,
                color: away.active ? (away.preheating ? '#fb923c' : '#38bdf8') : 'var(--text-primary)',
              }}
            >
              {away.active ? `Lomatila AKTIIVINEN (${untilLabel})` : 'Lomatila / Poissaolo'}
            </div>
            <div style={{ fontSize: 11.5, color: 'var(--text-muted)', marginTop: 1 }}>
              {away.active
                ? away.preheating
                  ? `Nostetaan sisälämpö (${away.baseIndoorTargetC.toFixed(1)} °C) ja LKV normaaliksi ennen paluuta`
                  : `Sisälämpö ${away.effectiveIndoorTargetC.toFixed(1)} °C (−${away.tempDropC.toFixed(1)} °C) · LKV 44 °C · LKV-kierto pois · Sauna lukittu`
                : `Laskee sisälämpöä −${away.tempDropC.toFixed(1)} °C, LKV 44 °C, kierto pois, sauna lukkoon + esilämmitys ennen paluuta`}
            </div>
            {preheatLabel && (
              <div style={{ fontSize: 11, color: away.preheating ? '#fdba74' : '#7dd3fc', marginTop: 2 }}>
                {preheatLabel}
              </div>
            )}
          </div>
        </div>

        {!readOnly && (
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
            {away.active ? (
              <>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => setExpanded((v) => !v)}
                  style={{
                    padding: '6px 10px',
                    borderRadius: 9,
                    fontSize: 11.5,
                    fontWeight: 600,
                    border: '1px solid rgba(148, 163, 184, 0.35)',
                    background: 'rgba(148, 163, 184, 0.12)',
                    color: '#cbd5e1',
                    cursor: 'pointer',
                  }}
                >
                  📅 {expanded ? 'Piilota' : 'Muokkaa paluuta'}
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => submitAway({ enabled: false })}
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
                  🏠 Paluu kotiin
                </button>
              </>
            ) : (
              <button
                type="button"
                disabled={busy}
                onClick={() => setExpanded((v) => !v)}
                style={{
                  padding: '6px 13px',
                  borderRadius: 9,
                  fontSize: 12,
                  fontWeight: 700,
                  border: '1px solid rgba(56, 189, 248, 0.45)',
                  background: 'rgba(56, 189, 248, 0.16)',
                  color: '#7dd3fc',
                  cursor: 'pointer',
                }}
              >
                {expanded ? '✕ Sulje' : '🧳 Aseta lomatila…'}
              </button>
            )}
          </div>
        )}
      </div>

      {!readOnly && expanded && (
        <div
          style={{
            marginTop: 12,
            paddingTop: 12,
            borderTop: '1px solid rgba(255,255,255,0.08)',
            display: 'flex',
            flexDirection: 'column',
            gap: 10,
          }}
        >
          {/* Pikavalinnat */}
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
            <span style={{ fontSize: 11, color: 'var(--text-muted)', marginRight: 2 }}>Pikavalinta:</span>
            {[
              ['Huomenna', 1],
              ['Viikonloppu (2 pv)', 2],
              ['Pitkä vkl (3 pv)', 3],
              ['Viikko (7 pv)', 7],
              ['Toistaiseksi', 0],
            ].map(([lbl, d]) => {
              const isIndefBtn = Number(d) === 0;
              const selected = isIndefBtn && indefinite;
              return (
                <button
                  key={String(lbl)}
                  type="button"
                  onClick={() => applyPreset(Number(d))}
                  style={{
                    padding: '4px 9px',
                    borderRadius: 7,
                    fontSize: 11,
                    fontWeight: 600,
                    border: selected
                      ? '1px solid rgba(56, 189, 248, 0.7)'
                      : '1px solid rgba(255, 255, 255, 0.12)',
                    background: selected ? 'rgba(56, 189, 248, 0.22)' : 'rgba(255, 255, 255, 0.05)',
                    color: selected ? '#7dd3fc' : 'var(--text-secondary)',
                    cursor: 'pointer',
                  }}
                >
                  {lbl}
                </button>
              );
            })}
          </div>

          {/* Paluupäivä + kellonaika + asetukset */}
          <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'flex-end' }}>
            {!indefinite && (
              <>
                <label style={{ display: 'flex', flexDirection: 'column', gap: 3, fontSize: 11, color: 'var(--text-muted)' }}>
                  Paluupäivä
                  <input
                    type="date"
                    min={minDateStr}
                    value={returnDate}
                    onChange={(e) => setReturnDate(e.target.value)}
                    style={{
                      padding: '6px 9px',
                      borderRadius: 8,
                      border: '1px solid rgba(255,255,255,0.16)',
                      background: 'rgba(15, 23, 42, 0.9)',
                      color: 'var(--text-primary)',
                      fontSize: 12.5,
                      colorScheme: 'dark',
                    }}
                  />
                </label>

                <label style={{ display: 'flex', flexDirection: 'column', gap: 3, fontSize: 11, color: 'var(--text-muted)' }}>
                  Klo
                  <input
                    type="time"
                    value={returnTime}
                    onChange={(e) => setReturnTime(e.target.value)}
                    style={{
                      padding: '6px 9px',
                      borderRadius: 8,
                      border: '1px solid rgba(255,255,255,0.16)',
                      background: 'rgba(15, 23, 42, 0.9)',
                      color: 'var(--text-primary)',
                      fontSize: 12.5,
                      colorScheme: 'dark',
                    }}
                  />
                </label>
              </>
            )}

            <label style={{ display: 'flex', flexDirection: 'column', gap: 3, fontSize: 11, color: 'var(--text-muted)' }}>
              Lämmön pudotus
              <select
                value={tempDropC}
                onChange={(e) => setTempDropC(Number(e.target.value))}
                style={{
                  padding: '6px 9px',
                  borderRadius: 8,
                  border: '1px solid rgba(255,255,255,0.16)',
                  background: 'rgba(15, 23, 42, 0.9)',
                  color: 'var(--text-primary)',
                  fontSize: 12.5,
                }}
              >
                <option value={1.5}>−1,5 °C (lyhyt reissu)</option>
                <option value={2.0}>−2,0 °C (suositus)</option>
                <option value={2.5}>−2,5 °C (pidempi loma)</option>
                <option value={3.0}>−3,0 °C (max säästö)</option>
              </select>
            </label>

            {!indefinite && (
              <label style={{ display: 'flex', flexDirection: 'column', gap: 3, fontSize: 11, color: 'var(--text-muted)' }}>
                Esilämmitys ennen paluuta
                <select
                  value={preheatHours}
                  onChange={(e) => setPreheatHours(Number(e.target.value))}
                  style={{
                    padding: '6px 9px',
                    borderRadius: 8,
                    border: '1px solid rgba(255,255,255,0.16)',
                    background: 'rgba(15, 23, 42, 0.9)',
                    color: 'var(--text-primary)',
                    fontSize: 12.5,
                  }}
                >
                  <option value={0}>Ei esilämmitystä</option>
                  <option value={4}>4 h ennen paluuta</option>
                  <option value={6}>6 h ennen paluuta (suositus)</option>
                  <option value={12}>12 h ennen paluuta (kova pakkanen)</option>
                </select>
              </label>
            )}

            <button
              type="button"
              disabled={busy}
              onClick={handleSaveSchedule}
              style={{
                padding: '7px 14px',
                borderRadius: 9,
                fontSize: 12,
                fontWeight: 700,
                border: '1px solid rgba(56, 189, 248, 0.6)',
                background: 'rgba(56, 189, 248, 0.22)',
                color: '#e0f2fe',
                cursor: busy ? 'wait' : 'pointer',
              }}
            >
              {busy ? 'Tallennetaan…' : away.active ? '💾 Päivitä paluuaika' : '🧳 Aktivoi lomatila'}
            </button>
          </div>
        </div>
      )}

      {error && (
        <div
          style={{
            marginTop: 8,
            padding: '6px 10px',
            borderRadius: 8,
            background: 'rgba(239, 68, 68, 0.14)',
            border: '1px solid rgba(239, 68, 68, 0.4)',
            color: '#fca5a5',
            fontSize: 11.5,
          }}
        >
          ⚠ {error}
        </div>
      )}
    </div>
  );
}
