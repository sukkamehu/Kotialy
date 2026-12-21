import React, { useState, useEffect, useMemo } from 'react';
import {
  ResponsiveContainer,
  ComposedChart,
  Bar,
  Cell,
  Line,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ReferenceLine,
} from 'recharts';
import { useVictronOptimizer } from '../hooks/useVictron';
import type {
  VictronStatus,
  VictronOptimizerSlot,
  VictronOptimizerAction,
} from '../types/victron';

interface VictronEssOptimizerPanelProps {
  victronStatus: VictronStatus | null;
  readOnly?: boolean;
  onUnlockControl?: () => void;
}

const ACTION_COLORS: Record<VictronOptimizerAction, string> = {
  CHARGE: '#4ade80',
  FEED_IN: '#c084fc',
  SELF_CONSUME: '#fb923c',
  HOLD: '#475569',
};

const ACTION_ICONS: Record<VictronOptimizerAction, string> = {
  CHARGE: '⚡',
  FEED_IN: '💸',
  SELF_CONSUME: '🏠',
  HOLD: '⏸️',
};

function fmtTime(ts: number): string {
  const d = new Date(ts);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

function getDayPrefix(ts: number, short = false): string {
  const d = new Date(ts);
  const now = new Date();
  const dMid = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const nMid = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const diffDays = Math.round((dMid - nMid) / 86400000);
  if (diffDays === 0) return short ? '' : 'Tänään';
  if (diffDays === 1) return short ? 'Huom. ' : 'Huomenna';
  if (diffDays === 2) return short ? 'Ylihuom. ' : 'Ylihuomenna';
  const dm = `${d.getDate()}.${d.getMonth() + 1}.`;
  return short ? `${dm} ` : dm;
}

function fmtDayTime(ts: number): string {
  const d = new Date(ts);
  return `${getDayPrefix(ts, false)} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

function fmtWindow(win: { startTime: number; endTime: number; hours: number } | null): string {
  if (!win) return 'Ei suunniteltu';
  const s = new Date(win.startTime);
  const e = new Date(win.endTime);
  const dayLabel = getDayPrefix(win.startTime, true);
  return `${dayLabel}${fmtTime(s.getTime())}–${fmtTime(e.getTime())} (${win.hours} h)`;
}

export const VictronEssOptimizerPanel: React.FC<VictronEssOptimizerPanelProps> = ({
  victronStatus,
  readOnly = false,
  onUnlockControl,
}) => {
  const { plan, loading, saving, error, updateOptimizerSettings, recompute, setManualOverride, clearEmergencyLock } = useVictronOptimizer();
  const [showConfig, setShowConfig] = useState(false);
  const [viewMode, setViewMode] = useState<'chart' | 'table'>('chart');
  const [chartResolution, setChartResolution] = useState<'15m' | '1h'>('15m');
  const [pinnedIdx, setPinnedIdx] = useState<number>(0);
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);
  const [overrideDurationMin, setOverrideDurationMin] = useState<number>(15);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  // Settings form state
  const [draft, setDraft] = useState({
    enabled: true,
    allowGridFeedIn: true,
    preferNightCharging: true,
    minSocPct: '15',
    targetChargeSocPct: '95',
    autoBalanceEnabled: true,
    autoBalanceIntervalDays: '14',
    maxChargePowerW: '3500',
    maxDischargePowerW: '4000',
    maxFeedInPowerW: '3500',
    roundTripEfficiencyPct: '85',
    batteryWearCentsKwh: '2.0',
    sellFeeCentsKwh: '0.25',
    minDischargeSpotCents: '6.0',
    minFeedInSpotCents: '12.0',
    baseHouseLoadKw: '0.55',
  });

  useEffect(() => {
    if (!plan?.config) return;
    const c = plan.config;
    setDraft({
      enabled: c.enabled,
      allowGridFeedIn: c.allowGridFeedIn,
      preferNightCharging: c.preferNightCharging,
      minSocPct: String(c.minSocPct),
      targetChargeSocPct: String(c.targetChargeSocPct),
      autoBalanceEnabled: c.autoBalanceEnabled ?? true,
      autoBalanceIntervalDays: String(c.autoBalanceIntervalDays ?? 14),
      maxChargePowerW: String(c.maxChargePowerW),
      maxDischargePowerW: String(c.maxDischargePowerW),
      maxFeedInPowerW: String(c.maxFeedInPowerW),
      roundTripEfficiencyPct: String(Math.round(c.roundTripEfficiency * 100)),
      batteryWearCentsKwh: String(c.batteryWearCentsKwh),
      sellFeeCentsKwh: String(c.sellFeeCentsKwh),
      minDischargeSpotCents: String(c.minDischargeSpotCents ?? 6.0),
      minFeedInSpotCents: String(c.minFeedInSpotCents),
      baseHouseLoadKw: String(c.baseHouseLoadKw),
    });
  }, [plan?.computedAt]);

  const displaySlots = useMemo<VictronOptimizerSlot[]>(() => {
    if (!plan?.slots || plan.slots.length === 0) return [];
    if (chartResolution === '15m') return plan.slots;

    const groups = new Map<number, VictronOptimizerSlot[]>();
    for (const s of plan.slots) {
      const hKey = Math.floor(s.startTime / 3600000) * 3600000;
      if (!groups.has(hKey)) groups.set(hKey, []);
      groups.get(hKey)!.push(s);
    }

    const out: VictronOptimizerSlot[] = [];
    for (const [, list] of Array.from(groups.entries()).sort((a, b) => a[0] - b[0])) {
      if (list.length === 1) {
        out.push(list[0]);
        continue;
      }
      const first = list[0];
      const last = list[list.length - 1];
      const avg = (fn: (x: VictronOptimizerSlot) => number) =>
        Math.round((list.reduce((acc, x) => acc + fn(x), 0) / list.length) * 100) / 100;
      const sum = (fn: (x: VictronOptimizerSlot) => number) =>
        Math.round(list.reduce((acc, x) => acc + fn(x), 0) * 100) / 100;
      const priority: Record<string, number> = { FEED_IN: 4, CHARGE: 3, SELF_CONSUME: 2, HOLD: 1 };
      const bestSlot = [...list].sort((a, b) => (priority[b.action] || 0) - (priority[a.action] || 0))[0];

      out.push({
        ...bestSlot,
        startTime: first.startTime,
        endTime: last.endTime,
        isCurrent: list.some((x) => x.isCurrent),
        isForecast: list.every((x) => x.isForecast),
        spotVat0Cents: avg((x) => x.spotVat0Cents),
        spotWithVatCents: avg((x) => x.spotWithVatCents),
        buyPriceCents: avg((x) => x.buyPriceCents),
        sellPriceCents: avg((x) => x.sellPriceCents),
        estimatedLoadKw: avg((x) => x.estimatedLoadKw),
        gridChargeKwh: sum((x) => x.gridChargeKwh),
        selfConsumeKwh: sum((x) => x.selfConsumeKwh),
        feedInKwh: sum((x) => x.feedInKwh),
        socStart: first.socStart,
        socEnd: last.socEnd,
      });
    }
    return out;
  }, [plan?.slots, chartResolution]);

  const chartData = useMemo(() => {
    return displaySlots.map((s, idx) => {
      const d = new Date(s.startTime);
      const isMidnight = d.getHours() === 0 && d.getMinutes() === 0;
      const tickLabel = isMidnight
        ? `${d.getDate()}.${d.getMonth() + 1}.`
        : d.getMinutes() === 0
          ? `${String(d.getHours()).padStart(2, '0')}`
          : `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
      return {
        idx,
        tickLabel,
        buyPriceCents: s.buyPriceCents,
        sellPriceCents: s.sellPriceCents,
        spotVat0Cents: s.spotVat0Cents,
        socEnd: s.socEnd,
        action: s.action,
        isCurrent: s.isCurrent,
        raw: s,
      };
    });
  }, [displaySlots]);

  const displayIdx = hoveredIdx !== null ? hoveredIdx : pinnedIdx;

  const activeSlot: VictronOptimizerSlot | null = useMemo(() => {
    if (displaySlots.length === 0) return null;
    if (displayIdx >= 0 && displayIdx < displaySlots.length) {
      return displaySlots[displayIdx];
    }
    return displaySlots[0];
  }, [displaySlots, displayIdx]);

  const parseChartIdx = (raw: unknown): number | null => {
    if (raw === null || raw === undefined || raw === '') return null;
    const n = Number(raw);
    if (!Number.isInteger(n) || n < 0 || n >= chartData.length) return null;
    return n;
  };

  const handleSaveConfig = async (e: React.FormEvent) => {
    e.preventDefault();
    if (readOnly) return;
    setFeedback(null);
    const res = await updateOptimizerSettings({
      enabled: draft.enabled,
      allowGridFeedIn: draft.allowGridFeedIn,
      preferNightCharging: draft.preferNightCharging,
      minSocPct: parseFloat(draft.minSocPct),
      targetChargeSocPct: parseFloat(draft.targetChargeSocPct),
      autoBalanceEnabled: draft.autoBalanceEnabled,
      autoBalanceIntervalDays: parseFloat(draft.autoBalanceIntervalDays),
      maxChargePowerW: parseFloat(draft.maxChargePowerW),
      maxDischargePowerW: parseFloat(draft.maxDischargePowerW),
      maxFeedInPowerW: parseFloat(draft.maxFeedInPowerW),
      roundTripEfficiency: Math.max(0.7, Math.min(0.98, parseFloat(draft.roundTripEfficiencyPct) / 100)),
      batteryWearCentsKwh: parseFloat(draft.batteryWearCentsKwh),
      sellFeeCentsKwh: parseFloat(draft.sellFeeCentsKwh),
      minDischargeSpotCents: parseFloat(draft.minDischargeSpotCents),
      minFeedInSpotCents: parseFloat(draft.minFeedInSpotCents),
      baseHouseLoadKw: parseFloat(draft.baseHouseLoadKw),
    });
    if (res.ok) {
      setFeedback({ type: 'ok', text: 'Optimoijan parametrit tallennettu ja 24–48h suunnitelma laskettu uudelleen.' });
    } else {
      setFeedback({ type: 'err', text: res.error || 'Tallennus epäonnistui' });
    }
  };

  const handleToggleFeedIn = async () => {
    if (readOnly || !plan) return;
    setFeedback(null);
    const next = !plan.config.allowGridFeedIn;
    const res = await updateOptimizerSettings({ allowGridFeedIn: next });
    if (res.ok) {
      setFeedback({
        type: 'ok',
        text: next
          ? 'Verkkoon syöttö (myynti hintapiikeissä) sallittu suunnitelmassa.'
          : 'Verkkoon syöttö poistettu — akku optimoidaan vain omaan kulutukseen.',
      });
    }
  };

  if (loading && !plan) {
    return (
      <div className="card" style={{ padding: 28, textAlign: 'center', color: 'var(--text-muted)' }}>
        ⏳ Lasketaan Victron ESS pörssisähkö- ja sääennusteoptimointia...
      </div>
    );
  }

  const cfg = plan?.config;
  const dir = plan?.currentDirective;
  const sum = plan?.summary;
  const exec = plan?.execution;
  const hw = plan?.hardware;

  const execBadge = (() => {
    if (plan?.emergencyLock?.active) {
      return { text: '🚨 HÄTÄSAMMUTUS AKTIIVINEN', bg: 'rgba(239,68,68,0.22)', color: '#f87171', border: 'rgba(239,68,68,0.65)' };
    }
    if (!cfg?.enabled) {
      return { text: '⏸️ Optimoija pois päältä', bg: 'rgba(100,116,139,0.16)', color: '#94a3b8', border: 'rgba(148,163,184,0.35)' };
    }
    if (!victronStatus?.controlEnabled) {
      return { text: '🔒 Odottaa ESS-ohjauslukon avausta', bg: 'rgba(245,158,11,0.15)', color: '#f59e0b', border: 'rgba(245,158,11,0.4)' };
    }
    return { text: '⚡ Aktiivinen pörssiohjaus', bg: 'rgba(34,197,94,0.16)', color: '#4ade80', border: 'rgba(34,197,94,0.45)' };
  })();

  const actionColor = dir ? ACTION_COLORS[dir.action] : '#64748b';

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      {/* Emergency Fire / Smoke / CO Shutdown Banner */}
      {plan?.emergencyLock?.active && (
        <div
          className="card"
          style={{
            padding: '16px 20px',
            background: 'rgba(239, 68, 68, 0.16)',
            border: '2px solid rgba(239, 68, 68, 0.75)',
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            flexWrap: 'wrap',
            gap: 12,
          }}
        >
          <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
            <div style={{ fontWeight: 800, fontSize: 15, color: '#f87171' }}>
              🚨🔥 PALO- / HÄKÄHÄLYTYS — AKKUJÄRJESTELMÄ & SAUNA SAMMUTETTU
            </div>
            <div style={{ fontSize: 12.5, color: 'var(--text-primary)' }}>
              {plan.emergencyLock.reason}
              {plan.emergencyLock.triggeredAt && (
                <span style={{ color: 'var(--text-muted)', marginLeft: 8 }}>
                  (lauennut {new Date(plan.emergencyLock.triggeredAt).toLocaleString('fi-FI')})
                </span>
              )}
            </div>
            <div style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
              MultiPlus-II invertteri on asetettu OFF-tilaan (Mode 4) ja kaikki lataus-/purkutehot nollattu. Tarkista tilanne ennen kuittausta.
            </div>
          </div>
          {!readOnly && (
            <button
              type="button"
              disabled={saving}
              onClick={async () => {
                setFeedback(null);
                const res = await clearEmergencyLock(false);
                if (res.ok) {
                  setFeedback({ type: 'ok', text: 'Hätäsammutus kuitattu — invertteri ja optimoija palautettu normaalitilaan.' });
                } else {
                  setFeedback({ type: 'err', text: res.error || 'Kuittaus estetty.' });
                }
              }}
              className="btn btn-sm"
              style={{
                background: 'rgba(239, 68, 68, 0.28)',
                border: '1px solid #ef4444',
                color: '#fecaca',
                fontWeight: 700,
              }}
            >
              🔓 Kuittaa hälytys & palauta akkujärjestelmä
            </button>
          )}
        </div>
      )}
      {/* Header & Controls Bar */}
      <div className="card" style={{ padding: '14px 18px' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
            <span style={{ fontSize: 18 }}>🤖</span>
            <div>
              <div style={{ fontWeight: 700, fontSize: 15, color: 'var(--text-primary)' }}>
                Älykäs Pörssiohjaus & Verkkoon syöttö (ESS)
              </div>
              <div style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
                Nord Pool FI ({plan?.horizonHours ?? 0} h ikkuna) · Yö/päiväsiirto ·{' '}
                {plan?.loadForecastSource === 'vrm_blended'
                  ? 'VRM ML + MET-sääennuste'
                  : 'MET-sääennuste'}
              </div>
            </div>

            <span
              className="badge"
              style={{ background: execBadge.bg, color: execBadge.color, border: `1px solid ${execBadge.border}` }}
            >
              {execBadge.text}
            </span>

            <span
              className="badge"
              style={
                plan?.hasTomorrowPrices
                  ? { background: 'rgba(34,197,94,0.12)', color: '#4ade80', border: '1px solid rgba(34,197,94,0.3)' }
                  : { background: 'rgba(250,204,21,0.12)', color: '#facc15', border: '1px solid rgba(250,204,21,0.3)' }
              }
            >
              {plan?.hasTomorrowPrices
                ? `✓ Huomisen hinnat mukana${(plan?.windForecastHours ?? 0) > 0 ? ` + 🔮 ${plan.windForecastHours} h tuuliennuste` : ''}`
                : (plan?.windForecastHours ?? 0) > 0
                  ? `🔮 Tuuliennuste (+${plan?.windForecastHours} h)`
                  : '⏳ Huomisen hinnat ~14:00'}
            </span>

            {plan?.autoBalance?.enabled && (
              <span
                className="badge"
                title={
                  plan.autoBalance.lastFullChargeTs
                    ? `Viimeisin 100 % tasapainotus: ${new Date(plan.autoBalance.lastFullChargeTs).toLocaleDateString('fi-FI')} (${plan.autoBalance.daysSinceFull} pv sitten, väli ${plan.autoBalance.intervalDays} pv)`
                    : `Akku ei ole vielä käynyt 100 %:ssa — optimoija lataa täyteen halvimmalla jaksolla (väli ${plan.autoBalance.intervalDays} pv)`
                }
                style={
                  plan.autoBalance.due
                    ? { background: 'rgba(56,189,248,0.15)', color: '#38bdf8', border: '1px solid rgba(56,189,248,0.4)' }
                    : { background: 'rgba(148,163,184,0.12)', color: 'var(--text-muted)', border: '1px solid rgba(148,163,184,0.25)' }
                }
              >
                {plan.autoBalance.due
                  ? '🔋 100 % BMS-balansointi vuorossa'
                  : `🔋 BMS 100 %: ${plan.autoBalance.daysSinceFull ?? 0}/${plan.autoBalance.intervalDays} pv`}
              </span>
            )}
          </div>

          {!readOnly && (
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <button
                type="button"
                disabled={saving}
                onClick={handleToggleFeedIn}
                className="btn btn-xs btn-secondary"
                style={{
                  borderColor: cfg?.allowGridFeedIn ? 'rgba(192,132,252,0.45)' : undefined,
                  color: cfg?.allowGridFeedIn ? '#c084fc' : undefined,
                }}
              >
                {cfg?.allowGridFeedIn ? '💸 Myynti: SALLITTU' : '🚫 Myynti: ESTETTY'}
              </button>
              <button
                type="button"
                disabled={saving}
                onClick={() => recompute()}
                className="btn btn-xs btn-secondary"
              >
                🔄 Laske
              </button>
              <button
                type="button"
                onClick={() => setShowConfig((v) => !v)}
                className="btn btn-xs btn-secondary"
              >
                ⚙️ {showConfig ? 'Piilota' : 'Parametrit'}
              </button>
            </div>
          )}
        </div>

        {/* Pikapakotus (Manuaalinen ohitus: Purku / Lataus / Lepo — esim. esittelyyn) */}
        {!readOnly && (
          <div
            style={{
              marginTop: 12,
              padding: '10px 14px',
              borderRadius: 10,
              background: plan?.manualOverride?.active
                ? 'rgba(245, 158, 11, 0.10)'
                : 'rgba(255, 255, 255, 0.025)',
              border: plan?.manualOverride?.active
                ? '1px solid rgba(245, 158, 11, 0.45)'
                : '1px solid rgba(255, 255, 255, 0.07)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              flexWrap: 'wrap',
              gap: 10,
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <span style={{ fontSize: 12, fontWeight: 700, color: 'var(--text-primary)' }}>
                ⚡ Pikapakotus:
              </span>

              {/* Duration pills */}
              <div style={{ display: 'inline-flex', gap: 4, background: 'rgba(0,0,0,0.25)', padding: 3, borderRadius: 8 }}>
                {[
                  { min: 15, label: '15 min' },
                  { min: 30, label: '30 min' },
                  { min: 60, label: '1 h' },
                  { min: 120, label: '2 h' },
                ].map((opt) => (
                  <button
                    key={opt.min}
                    type="button"
                    onClick={() => setOverrideDurationMin(opt.min)}
                    style={{
                      padding: '3px 8px',
                      borderRadius: 6,
                      border: 'none',
                      fontSize: 11,
                      fontWeight: overrideDurationMin === opt.min ? 700 : 500,
                      background: overrideDurationMin === opt.min ? 'rgba(56,189,248,0.25)' : 'transparent',
                      color: overrideDurationMin === opt.min ? '#38bdf8' : 'var(--text-muted)',
                      cursor: 'pointer',
                    }}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>

              {/* Action force buttons */}
              <button
                type="button"
                disabled={saving}
                onClick={async () => {
                  setFeedback(null);
                  const res = await setManualOverride('SELF_CONSUME', overrideDurationMin);
                  if (res.ok) {
                    setFeedback({ type: 'ok', text: `Pakotettu purku aktivoitu (${overrideDurationMin} min) — akku syöttää talon kuormaa.` });
                  }
                }}
                className="btn btn-xs"
                style={{
                  background: plan?.manualOverride?.active && plan.manualOverride.action === 'SELF_CONSUME'
                    ? 'rgba(251, 146, 60, 0.28)'
                    : 'rgba(251, 146, 60, 0.12)',
                  border: '1px solid rgba(251, 146, 60, 0.5)',
                  color: '#fb923c',
                  fontWeight: 700,
                }}
              >
                ⚡ Pakota purku
              </button>

              <button
                type="button"
                disabled={saving}
                onClick={async () => {
                  setFeedback(null);
                  const res = await setManualOverride('CHARGE', overrideDurationMin);
                  if (res.ok) {
                    setFeedback({ type: 'ok', text: `Pakotettu lataus aktivoitu (${overrideDurationMin} min) — akku lataa verkosta.` });
                  }
                }}
                className="btn btn-xs"
                style={{
                  background: plan?.manualOverride?.active && plan.manualOverride.action === 'CHARGE'
                    ? 'rgba(74, 222, 128, 0.28)'
                    : 'rgba(74, 222, 128, 0.12)',
                  border: '1px solid rgba(74, 222, 128, 0.5)',
                  color: '#4ade80',
                  fontWeight: 700,
                }}
              >
                🔋 Pakota lataus
              </button>

              <button
                type="button"
                disabled={saving}
                onClick={async () => {
                  setFeedback(null);
                  const res = await setManualOverride('HOLD', overrideDurationMin);
                  if (res.ok) {
                    setFeedback({ type: 'ok', text: `Pakotettu lepo aktivoitu (${overrideDurationMin} min).` });
                  }
                }}
                className="btn btn-xs"
                style={{
                  background: plan?.manualOverride?.active && plan.manualOverride.action === 'HOLD'
                    ? 'rgba(148, 163, 184, 0.28)'
                    : 'rgba(148, 163, 184, 0.10)',
                  border: '1px solid rgba(148, 163, 184, 0.4)',
                  color: '#cbd5e1',
                  fontWeight: 600,
                }}
              >
                ⏸️ Lepo
              </button>
            </div>

            {plan?.manualOverride?.active && (
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <span style={{ fontSize: 11.5, color: '#fbbf24', fontWeight: 600 }}>
                  ⏱️ Jäljellä ~{plan.manualOverride.remainingMin} min
                </span>
                <button
                  type="button"
                  disabled={saving}
                  onClick={async () => {
                    setFeedback(null);
                    const res = await setManualOverride('AUTO', 0);
                    if (res.ok) {
                      setFeedback({ type: 'ok', text: 'Pikapakotus poistettu — palattu automaattiseen pörssiohjaukseen.' });
                    }
                  }}
                  className="btn btn-xs"
                  style={{
                    background: 'rgba(239, 68, 68, 0.15)',
                    border: '1px solid rgba(239, 68, 68, 0.45)',
                    color: '#f87171',
                    fontWeight: 700,
                  }}
                >
                  ✕ Palauta automaatio
                </button>
              </div>
            )}
          </div>
        )}

        {/* Warning if optimizer wants active control but Victron read-only master lock is still enabled */}
        {cfg && cfg.enabled && !victronStatus?.controlEnabled && (
          <div
            style={{
              marginTop: 12,
              padding: '10px 14px',
              borderRadius: 10,
              background: 'rgba(245,158,11,0.12)',
              border: '1px solid rgba(245,158,11,0.35)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              flexWrap: 'wrap',
              gap: 10,
              fontSize: 12.5,
              color: '#fbbf24',
            }}
          >
            <span>
              🔒 <strong>Turvalukko estää kirjoitukset:</strong> Optimoija on aktiivisessa tilassa, mutta Victronin pääyhteys on vielä vain-luku -tilassa.
            </span>
            {onUnlockControl && !readOnly && (
              <button type="button" className="btn btn-xs btn-primary" onClick={onUnlockControl}>
                🔓 Avaa ESS-ohjauslukko
              </button>
            )}
          </div>
        )}

        {/* Hardware limit note (e.g. today's 10A test limit) */}
        {hw?.hwChargeCapReason && (
          <div
            style={{
              marginTop: 10,
              padding: '8px 12px',
              borderRadius: 8,
              background: 'rgba(56,189,248,0.08)',
              border: '1px solid rgba(56,189,248,0.2)',
              fontSize: 11.5,
              color: 'var(--text-secondary)',
            }}
          >
            ℹ️ <strong>Laitteiston live-raja huomioitu:</strong> {hw.hwChargeCapReason}. Kun invertterin AC-in virtaraja tai vaihemäärä nousee tuotantokäytössä, suunnitelma skaalautuu automaattisesti asetettuun tehoon ({(cfg?.maxChargePowerW ?? 3500) / 1000} kW).
          </div>
        )}
      </div>

      {/* Feedback / Error */}
      {(error || feedback) && (
        <div
          style={{
            padding: '10px 14px',
            borderRadius: 10,
            background: error || feedback?.type === 'err' ? 'rgba(239,68,68,0.12)' : 'rgba(34,197,94,0.12)',
            border: `1px solid ${error || feedback?.type === 'err' ? 'rgba(239,68,68,0.35)' : 'rgba(34,197,94,0.35)'}`,
            color: error || feedback?.type === 'err' ? '#f87171' : '#4ade80',
            fontSize: 12.5,
          }}
        >
          {error ? `⚠️ ${error}` : `${feedback?.type === 'ok' ? '✓ ' : '⚠️ '}${feedback?.text}`}
        </div>
      )}

      {/* Collapsible Optimizer Parameters Form */}
      {showConfig && !readOnly && (
        <div className="card" style={{ padding: 18 }}>
          <div style={{ marginBottom: 14 }}>
            <h3 style={{ margin: 0, fontSize: 15, fontWeight: 700 }}>⚙️ ESS-optimoijan parametrit & kannattavuusrajat</h3>
            <p style={{ margin: '4px 0 0', fontSize: 12, color: 'var(--text-muted)' }}>
              Ostohinta lasketaan Kotiälyn sähkösopimuksella (Nord Pool × ALV 25,5% + marginaali + yö/päiväsiirto). Verkkoon myynti lasketaan ALV 0% pörssihinnalla miinus välityspalkkio.
            </p>
          </div>

          <form onSubmit={handleSaveConfig} style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 16 }}>
              <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  checked={draft.enabled}
                  onChange={(e) => setDraft({ ...draft, enabled: e.target.checked })}
                />
                Optimoija päällä
              </label>
              <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  checked={draft.allowGridFeedIn}
                  onChange={(e) => setDraft({ ...draft, allowGridFeedIn: e.target.checked })}
                />
                Salli verkkoon syöttö (myynti hintapiikeissä)
              </label>
              <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  checked={draft.preferNightCharging}
                  onChange={(e) => setDraft({ ...draft, preferNightCharging: e.target.checked })}
                />
                Suosi yölatausta (22–07)
              </label>
              <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  checked={draft.autoBalanceEnabled}
                  onChange={(e) => setDraft({ ...draft, autoBalanceEnabled: e.target.checked })}
                />
                Automaattinen 100 % BMS-balansointi
              </label>
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: 12 }}>
              <div>
                <label className="form-label">Minimi SoC -vara (%)</label>
                <input
                  type="number"
                  min="5"
                  max="80"
                  step="1"
                  value={draft.minSocPct}
                  onChange={(e) => setDraft({ ...draft, minSocPct: e.target.value })}
                />
              </div>
              <div>
                <label className="form-label">Tavoite SoC latauksessa (%)</label>
                <input
                  type="number"
                  min="30"
                  max="100"
                  step="1"
                  value={draft.targetChargeSocPct}
                  onChange={(e) => setDraft({ ...draft, targetChargeSocPct: e.target.value })}
                />
              </div>
              <div>
                <label className="form-label">BMS 100 % balansointiväli (pv)</label>
                <input
                  type="number"
                  min="3"
                  max="60"
                  step="1"
                  value={draft.autoBalanceIntervalDays}
                  onChange={(e) => setDraft({ ...draft, autoBalanceIntervalDays: e.target.value })}
                />
              </div>
              <div>
                <label className="form-label">Max latausteho (W)</label>
                <input
                  type="number"
                  min="500"
                  max="15000"
                  step="100"
                  value={draft.maxChargePowerW}
                  onChange={(e) => setDraft({ ...draft, maxChargePowerW: e.target.value })}
                />
              </div>
              <div>
                <label className="form-label">Max purkuteho (W)</label>
                <input
                  type="number"
                  min="500"
                  max="15000"
                  step="100"
                  value={draft.maxDischargePowerW}
                  onChange={(e) => setDraft({ ...draft, maxDischargePowerW: e.target.value })}
                />
              </div>
              <div>
                <label className="form-label">Max verkkoon syöttö (W)</label>
                <input
                  type="number"
                  min="0"
                  max="15000"
                  step="100"
                  value={draft.maxFeedInPowerW}
                  onChange={(e) => setDraft({ ...draft, maxFeedInPowerW: e.target.value })}
                />
              </div>
              <div>
                <label className="form-label">Min. myynnin pörssihinta ALV 0% (snt)</label>
                <input
                  type="number"
                  min="0"
                  max="100"
                  step="0.5"
                  value={draft.minFeedInSpotCents}
                  onChange={(e) => setDraft({ ...draft, minFeedInSpotCents: e.target.value })}
                />
              </div>
              <div>
                <label className="form-label">Purun min. pörssihinta (snt/kWh sis. ALV)</label>
                <input
                  type="number"
                  min="0"
                  max="100"
                  step="0.5"
                  value={draft.minDischargeSpotCents}
                  onChange={(e) => setDraft({ ...draft, minDischargeSpotCents: e.target.value })}
                />
              </div>
              <div>
                <label className="form-label">Kokonais-hyötysuhde AC→DC→AC (%)</label>
                <input
                  type="number"
                  min="70"
                  max="98"
                  step="1"
                  value={draft.roundTripEfficiencyPct}
                  onChange={(e) => setDraft({ ...draft, roundTripEfficiencyPct: e.target.value })}
                />
              </div>
              <div>
                <label className="form-label">Akun kulumiskustannus (snt/kWh)</label>
                <input
                  type="number"
                  min="0"
                  max="15"
                  step="0.1"
                  value={draft.batteryWearCentsKwh}
                  onChange={(e) => setDraft({ ...draft, batteryWearCentsKwh: e.target.value })}
                />
              </div>
              <div>
                <label className="form-label">Myynnin välityspalkkio (snt/kWh)</label>
                <input
                  type="number"
                  min="0"
                  max="5"
                  step="0.05"
                  value={draft.sellFeeCentsKwh}
                  onChange={(e) => setDraft({ ...draft, sellFeeCentsKwh: e.target.value })}
                />
              </div>
              <div>
                <label className="form-label">Talon pohjakuorma (kW, ilman VILP)</label>
                <input
                  type="number"
                  min="0.1"
                  max="5"
                  step="0.05"
                  value={draft.baseHouseLoadKw}
                  onChange={(e) => setDraft({ ...draft, baseHouseLoadKw: e.target.value })}
                />
              </div>
            </div>

            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 10 }}>
              <button type="button" className="btn btn-sm btn-secondary" onClick={() => setShowConfig(false)}>
                Peruuta
              </button>
              <button type="submit" disabled={saving} className="btn btn-sm btn-primary">
                {saving ? 'Tallennetaan...' : '💾 Tallenna & Laske suunnitelma'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Current Active Directive + Venus OS Register Preview */}
      {dir && (
        <div
          className="card"
          style={{
            padding: '14px 18px',
            borderLeft: `4px solid ${actionColor}`,
            background: `linear-gradient(135deg, ${actionColor}10 0%, rgba(15,23,42,0.85) 100%)`,
          }}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: 12 }}>
            <div style={{ flex: '1 1 280px' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 4, flexWrap: 'wrap' }}>
                <span style={{ fontSize: 12, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.04em', fontWeight: 700 }}>
                  Nykytunnin ohjauspäätös
                </span>
                <span
                  className="badge"
                  style={{
                    background: `${actionColor}22`,
                    color: actionColor,
                    border: `1px solid ${actionColor}55`,
                    fontWeight: 700,
                  }}
                >
                  {ACTION_ICONS[dir.action]} {dir.actionLabel}
                  {dir.plannedPowerW > 0 ? ` · ${(dir.plannedPowerW / 1000).toFixed(2)} kW` : ''}
                </span>
              </div>
              <div style={{ fontSize: 13.5, color: 'var(--text-primary)', lineHeight: 1.45 }}>
                {dir.reason}
              </div>
              {exec?.message && (
                <div style={{ fontSize: 11.5, color: 'var(--text-muted)', marginTop: 4 }}>
                  {exec.message}
                </div>
              )}
            </div>

            {/* Exact Venus OS ESS register preview */}
            <div
              style={{
                background: 'rgba(2, 6, 23, 0.55)',
                border: '1px solid rgba(255,255,255,0.08)',
                borderRadius: 10,
                padding: '8px 12px',
                fontSize: 11.5,
                fontVariantNumeric: 'tabular-nums',
                display: 'grid',
                gridTemplateColumns: 'repeat(3, auto)',
                gap: '4px 14px',
              }}
            >
              <span style={{ color: 'var(--text-muted)' }}>MinSoC: <strong style={{ color: '#4ade80' }}>{dir.essPayload.minSocLimit}%</strong></span>
              <span style={{ color: 'var(--text-muted)' }}>Setpoint: <strong style={{ color: '#38bdf8' }}>{dir.essPayload.acPowerSetPoint} W</strong></span>
              <span style={{ color: 'var(--text-muted)' }}>
                Syöttö:{' '}
                <strong
                  style={{
                    color:
                      dir.action === 'FEED_IN'
                        ? '#c084fc'
                        : dir.action === 'SELF_CONSUME'
                        ? '#38bdf8'
                        : 'var(--text-secondary)',
                  }}
                >
                  {dir.action === 'FEED_IN'
                    ? `Myynti ${dir.essPayload.maxFeedInPower} W`
                    : dir.action === 'SELF_CONSUME'
                    ? `Netotus (${dir.essPayload.maxFeedInPower} W)`
                    : 'Ei syöttöä'}
                </strong>
              </span>
              <span style={{ color: 'var(--text-muted)' }}>MaxLataus: <strong style={{ color: 'var(--text-primary)' }}>{dir.essPayload.maxChargePower} W</strong></span>
              <span style={{ color: 'var(--text-muted)' }}>MaxPurku: <strong style={{ color: 'var(--text-primary)' }}>{dir.essPayload.maxDischargePower} W</strong></span>
              <span style={{ color: 'var(--text-muted)' }}>Nyt osto/myynti: <strong style={{ color: '#facc15' }}>{dir.buyPriceCents ?? '—'}/{dir.sellPriceCents ?? '—'} snt</strong></span>
            </div>
          </div>
        </div>
      )}

      {/* 4 Summary KPI Cards */}
      {sum && (
        <div className="metrics-grid metrics-grid-4">
          <div className="metric-box">
            <span className="metric-label">⚡ Seuraava latausikkuna</span>
            <span className="metric-value" style={{ fontSize: 16, color: '#4ade80' }}>
              {fmtWindow(sum.nextChargeWindow)}
            </span>
            <span style={{ fontSize: 11.5, color: 'var(--text-muted)', fontVariantNumeric: 'tabular-nums' }}>
              {sum.nextChargeWindow
                ? `ka. ${sum.nextChargeWindow.avgPriceCents.toFixed(1)} snt/kWh · ${sum.nextChargeWindow.totalKwh} kWh`
                : `Yhteensä ${sum.totalChargeKwh} kWh jaksolla`}
            </span>
          </div>

          <div className="metric-box">
            <span className="metric-label">💸 Seuraava verkkoon syöttö</span>
            <span className="metric-value" style={{ fontSize: 16, color: '#c084fc' }}>
              {fmtWindow(sum.nextFeedInWindow)}
            </span>
            <span style={{ fontSize: 11.5, color: 'var(--text-muted)', fontVariantNumeric: 'tabular-nums' }}>
              {sum.nextFeedInWindow
                ? `myynti ${sum.nextFeedInWindow.avgPriceCents.toFixed(1)} snt (ALV 0%) · ${sum.nextFeedInWindow.totalKwh} kWh`
                : `Kannattavuusraja ≥ ${sum.breakevenFeedInSpotCents ?? '—'} snt (ALV 0%)`}
            </span>
          </div>

          <div className="metric-box">
            <span className="metric-label">💶 Ennuste (seuraavat {plan?.horizonHours ?? 0} h)</span>
            <span
              className="metric-value"
              style={{ fontSize: 22, color: sum.estimatedNetSavingsEur >= 0 ? '#4ade80' : '#f87171' }}
            >
              {sum.estimatedNetSavingsEur >= 0 ? '+' : ''}
              {sum.estimatedNetSavingsEur.toFixed(2)}
              <span className="metric-unit">€</span>
            </span>
            <span style={{ fontSize: 11.5, color: 'var(--text-muted)', fontVariantNumeric: 'tabular-nums' }}>
              Tulevan suunnitelman arvio · Myynti {sum.estimatedFeedInRevenueEur.toFixed(2)} €
            </span>
          </div>

          <div className="metric-box">
            <span className="metric-label">🌡️ Ennuste & Energiamäärät</span>
            <span className="metric-value" style={{ fontSize: 15, color: '#38bdf8' }}>
              +{sum.totalChargeKwh} / -{sum.totalSelfConsumeKwh} / ↗{sum.totalFeedInKwh}
              <span className="metric-unit">kWh</span>
            </span>
            <span style={{ fontSize: 11.5, color: 'var(--text-muted)', fontVariantNumeric: 'tabular-nums' }}>
              Ulkolämpö ka. {sum.avgOutdoorTempC != null ? `${sum.avgOutdoorTempC} °C` : '—'} · Kuorma ~{sum.totalForecastLoadKwh} kWh
            </span>
          </div>
        </div>
      )}

      {/* Main 24-48h Interactive Schedule Chart / Table Card */}
      <div className="card">
        <div className="card-header" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 10 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <span className="card-icon">📈</span>
            <span className="card-title">Lataus-, Purku- & Verkkoon syöttösuunnitelma ({plan?.horizonHours ?? 0} h)</span>
          </div>
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            <button
              type="button"
              className={`btn btn-xs ${chartResolution === '15m' ? 'btn-primary' : 'btn-secondary'}`}
              onClick={() => {
                setChartResolution('15m');
                setPinnedIdx(0);
                setHoveredIdx(null);
              }}
            >
              ⏱️ 15 min
            </button>
            <button
              type="button"
              className={`btn btn-xs ${chartResolution === '1h' ? 'btn-primary' : 'btn-secondary'}`}
              onClick={() => {
                setChartResolution('1h');
                setPinnedIdx(0);
                setHoveredIdx(null);
              }}
            >
              🕐 1 h
            </button>
            <button
              type="button"
              className={`btn btn-xs ${viewMode === 'chart' ? 'btn-primary' : 'btn-secondary'}`}
              onClick={() => setViewMode('chart')}
            >
              📊 Kuvaaja
            </button>
            <button
              type="button"
              className={`btn btn-xs ${viewMode === 'table' ? 'btn-primary' : 'btn-secondary'}`}
              onClick={() => setViewMode('table')}
            >
              📋 Taulukko
            </button>
          </div>
        </div>

        <div className="card-body" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          {chartData.length === 0 ? (
            <div style={{ padding: 24, textAlign: 'center', color: 'var(--text-muted)', fontSize: 13 }}>
              Ei Nord Pool -hintadataa tuleville tunneille.
            </div>
          ) : viewMode === 'chart' ? (
            <>
              {/* Pinned Readout Strip (mobile-portrait friendly — never covers bars) */}
              {activeSlot && (
                <div
                  style={{
                    padding: '10px 14px',
                    borderRadius: 10,
                    background: 'rgba(255,255,255,0.035)',
                    border: `1px solid ${ACTION_COLORS[activeSlot.action]}44`,
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 6,
                    fontVariantNumeric: 'tabular-nums',
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                      <strong style={{ fontSize: 13.5, color: 'var(--text-primary)' }}>
                        {fmtDayTime(activeSlot.startTime)}–{fmtTime(activeSlot.endTime)}
                      </strong>
                      <span
                        className="badge"
                        style={{
                          background: `${ACTION_COLORS[activeSlot.action]}22`,
                          color: ACTION_COLORS[activeSlot.action],
                          border: `1px solid ${ACTION_COLORS[activeSlot.action]}55`,
                        }}
                      >
                        {ACTION_ICONS[activeSlot.action]} {activeSlot.actionLabel}
                      </span>
                      {activeSlot.isNight && (
                        <span style={{ fontSize: 11, color: '#38bdf8' }}>🌙 Yösiirto</span>
                      )}
                    </div>

                    <div style={{ display: 'flex', alignItems: 'center', gap: 14, flexWrap: 'wrap', fontSize: 12 }}>
                      <span>Osto: <strong style={{ color: '#facc15' }}>{activeSlot.buyPriceCents.toFixed(1)} snt</strong></span>
                      <span>Myynti: <strong style={{ color: '#c084fc' }}>{activeSlot.sellPriceCents.toFixed(1)} snt</strong></span>
                      <span>SoC: <strong style={{ color: '#38bdf8' }}>{activeSlot.socStart}% → {activeSlot.socEnd}%</strong></span>
                      <span>Kuorma: <strong>{activeSlot.estimatedLoadKw.toFixed(2)} kW</strong></span>
                      {activeSlot.outdoorTempC !== null && (
                        <span>Ulko: <strong>{activeSlot.outdoorTempC.toFixed(1)} °C</strong></span>
                      )}
                    </div>
                  </div>
                  <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                    {activeSlot.reason}
                  </div>
                </div>
              )}

              {/* Composed Chart: Colored Price Bars + Projected SoC Line */}
              <div style={{ width: '100%', height: 280, outline: 'none', userSelect: 'none' }}>
                <ResponsiveContainer width="100%" height="100%">
                  <ComposedChart
                    data={chartData}
                    margin={{ top: 10, right: 6, left: -12, bottom: 4 }}
                    accessibilityLayer={false}
                    onMouseMove={(state: any) => {
                      const idx = parseChartIdx(state?.activeTooltipIndex);
                      if (idx !== null) setHoveredIdx(idx);
                    }}
                    onClick={(state: any) => {
                      const idx = parseChartIdx(state?.activeTooltipIndex);
                      if (idx !== null) {
                        setPinnedIdx((prev) => (prev === idx ? 0 : idx));
                      }
                    }}
                    onMouseLeave={() => setHoveredIdx(null)}
                  >
                    <CartesianGrid strokeDasharray="3 3" stroke="rgba(255,255,255,0.06)" vertical={false} />
                    <XAxis
                      dataKey="idx"
                      tickFormatter={(v) => chartData[Number(v)]?.tickLabel ?? ''}
                      tick={{ fill: '#94a3b8', fontSize: 11 }}
                      axisLine={{ stroke: 'rgba(255,255,255,0.1)' }}
                      tickLine={false}
                      interval="preserveStartEnd"
                      minTickGap={14}
                    />
                    <YAxis
                      yAxisId="price"
                      tick={{ fill: '#94a3b8', fontSize: 11 }}
                      axisLine={false}
                      tickLine={false}
                      tickFormatter={(v) => `${v}`}
                      unit=" snt"
                    />
                    <YAxis
                      yAxisId="soc"
                      orientation="right"
                      domain={[0, 100]}
                      tick={{ fill: '#38bdf8', fontSize: 11 }}
                      axisLine={false}
                      tickLine={false}
                      tickFormatter={(v) => `${v}%`}
                    />
                    <Tooltip
                      cursor={{ fill: 'rgba(255,255,255,0.08)' }}
                      content={({ active, payload }: any) => {
                        if (!active || !payload || !payload.length) return null;
                        const slot: VictronOptimizerSlot | undefined = payload[0]?.payload?.raw;
                        if (!slot) return null;
                        const col = ACTION_COLORS[slot.action] || '#94a3b8';
                        return (
                          <div
                            style={{
                              background: 'rgba(15, 23, 42, 0.96)',
                              border: `1px solid ${col}88`,
                              borderRadius: 10,
                              padding: '10px 12px',
                              boxShadow: '0 8px 24px rgba(0,0,0,0.55)',
                              minWidth: 215,
                              maxWidth: 280,
                              fontSize: 12,
                              color: '#e2e8f0',
                              fontVariantNumeric: 'tabular-nums',
                              pointerEvents: 'none',
                            }}
                          >
                            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, marginBottom: 6 }}>
                              <strong style={{ color: '#f8fafc', fontSize: 12.5 }}>
                                {fmtDayTime(slot.startTime)}–{fmtTime(slot.endTime)}
                              </strong>
                              <span
                                style={{
                                  fontSize: 10.5,
                                  fontWeight: 700,
                                  padding: '2px 6px',
                                  borderRadius: 6,
                                  background: `${col}22`,
                                  color: col,
                                  border: `1px solid ${col}55`,
                                }}
                              >
                                {ACTION_ICONS[slot.action]} {slot.actionShortLabel || slot.actionLabel}
                              </span>
                            </div>
                            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '3px 10px', marginBottom: 6 }}>
                              <span style={{ color: '#94a3b8' }}>Osto: <strong style={{ color: '#facc15' }}>{slot.buyPriceCents.toFixed(1)} snt</strong></span>
                              <span style={{ color: '#94a3b8' }}>Myynti: <strong style={{ color: '#c084fc' }}>{slot.sellPriceCents.toFixed(1)} snt</strong></span>
                              <span style={{ color: '#94a3b8' }}>SoC: <strong style={{ color: '#38bdf8' }}>{slot.socStart}% → {slot.socEnd}%</strong></span>
                              <span style={{ color: '#94a3b8' }}>Kuorma: <strong style={{ color: '#f8fafc' }}>{slot.estimatedLoadKw.toFixed(2)} kW</strong></span>
                              {slot.outdoorTempC !== null && (
                                <span style={{ color: '#94a3b8' }}>Ulko: <strong style={{ color: '#f8fafc' }}>{slot.outdoorTempC.toFixed(1)} °C</strong></span>
                              )}
                              {slot.plannedPowerW > 0 && (
                                <span style={{ color: '#94a3b8' }}>Teho: <strong style={{ color: col }}>{(slot.plannedPowerW / 1000).toFixed(2)} kW</strong></span>
                              )}
                            </div>
                            <div style={{ fontSize: 11, color: '#cbd5e1', lineHeight: 1.35, borderTop: '1px solid rgba(255,255,255,0.08)', paddingTop: 5 }}>
                              {slot.reason}
                            </div>
                          </div>
                        );
                      }}
                    />
                    {sum?.breakevenFeedInSpotCents != null && (
                      <ReferenceLine
                        yAxisId="price"
                        y={sum.breakevenFeedInSpotCents}
                        stroke="#c084fc"
                        strokeDasharray="4 4"
                        strokeOpacity={0.55}
                      />
                    )}
                    <Bar
                      yAxisId="price"
                      dataKey="buyPriceCents"
                      radius={[4, 4, 0, 0]}
                      maxBarSize={24}
                      isAnimationActive={false}
                      cursor="pointer"
                      onMouseEnter={(_data: any, idx: number) => {
                        if (typeof idx === 'number' && idx >= 0 && idx < chartData.length) {
                          setHoveredIdx(idx);
                        }
                      }}
                      onClick={(_data: any, idx: number) => {
                        if (typeof idx === 'number' && idx >= 0 && idx < chartData.length) {
                          setPinnedIdx((prev) => (prev === idx ? 0 : idx));
                        }
                      }}
                    >
                      {chartData.map((entry, idx) => (
                        <Cell
                          key={`cell-${idx}`}
                          fill={ACTION_COLORS[entry.action]}
                          fillOpacity={idx === displayIdx ? 1 : entry.isCurrent ? 0.95 : 0.78}
                          stroke={idx === displayIdx ? '#ffffff' : 'none'}
                          strokeWidth={idx === displayIdx ? 1.5 : 0}
                        />
                      ))}
                    </Bar>
                    <Line
                      yAxisId="soc"
                      type="monotone"
                      dataKey="socEnd"
                      stroke="#38bdf8"
                      strokeWidth={2.5}
                      dot={false}
                      activeDot={{ r: 5, fill: '#38bdf8', stroke: '#0f172a', strokeWidth: 2 }}
                      isAnimationActive={false}
                    />
                  </ComposedChart>
                </ResponsiveContainer>
              </div>

              {/* Legend */}
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 10, fontSize: 11.5, color: 'var(--text-muted)' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 14, flexWrap: 'wrap' }}>
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                    <span style={{ width: 10, height: 10, borderRadius: 2, background: '#4ade80' }} /> Lataus verkosta
                  </span>
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                    <span style={{ width: 10, height: 10, borderRadius: 2, background: '#c084fc' }} /> Verkkoon syöttö (Myynti)
                  </span>
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                    <span style={{ width: 10, height: 10, borderRadius: 2, background: '#fb923c' }} /> Oma käyttö (Purku)
                  </span>
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                    <span style={{ width: 10, height: 10, borderRadius: 2, background: '#475569' }} /> Lepo
                  </span>
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, color: '#38bdf8' }}>
                    <span style={{ width: 14, height: 2.5, background: '#38bdf8', borderRadius: 2 }} /> Ennustettu SoC (%)
                  </span>
                </div>
                <span>Kosketa tai vie osoitin pylvään päälle nähdäksesi perustelun</span>
              </div>
            </>
          ) : (
            /* Scrollable Hourly Breakdown Table */
            <div style={{ overflowX: 'auto', maxHeight: 380, borderRadius: 10, border: '1px solid rgba(255,255,255,0.07)' }}>
              <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12, fontVariantNumeric: 'tabular-nums' }}>
                <thead>
                  <tr style={{ background: 'rgba(255,255,255,0.05)', position: 'sticky', top: 0, zIndex: 1 }}>
                    <th style={{ padding: '8px 10px', textAlign: 'left', color: 'var(--text-muted)' }}>Aika</th>
                    <th style={{ padding: '8px 10px', textAlign: 'left', color: 'var(--text-muted)' }}>Toiminto</th>
                    <th style={{ padding: '8px 10px', textAlign: 'right', color: 'var(--text-muted)' }}>Osto (snt)</th>
                    <th style={{ padding: '8px 10px', textAlign: 'right', color: 'var(--text-muted)' }}>Myynti (snt)</th>
                    <th style={{ padding: '8px 10px', textAlign: 'right', color: 'var(--text-muted)' }}>Kuorma</th>
                    <th style={{ padding: '8px 10px', textAlign: 'right', color: 'var(--text-muted)' }}>Ulko</th>
                    <th style={{ padding: '8px 10px', textAlign: 'right', color: 'var(--text-muted)' }}>SoC</th>
                  </tr>
                </thead>
                <tbody>
                  {plan?.slots.map((s) => (
                    <tr
                      key={s.startTime}
                      style={{
                        borderBottom: '1px solid rgba(255,255,255,0.05)',
                        background: s.isCurrent ? 'rgba(56,189,248,0.08)' : undefined,
                      }}
                    >
                      <td style={{ padding: '7px 10px', fontWeight: s.isCurrent ? 700 : 500, whiteSpace: 'nowrap' }}>
                        {fmtDayTime(s.startTime)} {s.isNight ? '🌙' : ''}
                      </td>
                      <td style={{ padding: '7px 10px', whiteSpace: 'nowrap' }}>
                        <span style={{ color: ACTION_COLORS[s.action], fontWeight: 700 }}>
                          {ACTION_ICONS[s.action]} {s.actionShortLabel}
                        </span>
                        {s.gridChargeKwh > 0 && <span style={{ color: 'var(--text-muted)', marginLeft: 5 }}>+{s.gridChargeKwh} kWh</span>}
                        {s.feedInKwh > 0 && <span style={{ color: '#c084fc', marginLeft: 5 }}>↗{s.feedInKwh} kWh</span>}
                        {s.action === 'SELF_CONSUME' && <span style={{ color: 'var(--text-muted)', marginLeft: 5 }}>-{s.selfConsumeKwh} kWh</span>}
                      </td>
                      <td style={{ padding: '7px 10px', textAlign: 'right', color: '#facc15' }}>{s.buyPriceCents.toFixed(1)}</td>
                      <td style={{ padding: '7px 10px', textAlign: 'right', color: '#c084fc' }}>{s.sellPriceCents.toFixed(1)}</td>
                      <td style={{ padding: '7px 10px', textAlign: 'right' }}>{s.estimatedLoadKw.toFixed(2)} kW</td>
                      <td style={{ padding: '7px 10px', textAlign: 'right', color: 'var(--text-muted)' }}>
                        {s.outdoorTempC !== null ? `${s.outdoorTempC.toFixed(1)} °C` : '—'}
                      </td>
                      <td style={{ padding: '7px 10px', textAlign: 'right', color: '#38bdf8', fontWeight: 600 }}>
                        {s.socStart}% → {s.socEnd}%
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
