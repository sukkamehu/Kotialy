import React, { useState, useEffect } from 'react';
import { useVictron, useVictronVrm } from '../hooks/useVictron';
import { SubTabBar } from './SubTabBar';
import { VictronEssOptimizerPanel } from './VictronEssOptimizerPanel';
import { VictronProfitView } from './VictronProfitView';
import { BatteryHealthCard } from './BatteryHealthCard';
import { PhaseLoadMeterCard } from './PhaseLoadMeterCard';
import type { TrendTopicTarget } from './VariableTrendModal';

interface VictronBatteryViewProps {
  onOpenTrend?: (target: TrendTopicTarget) => void;
  readOnly?: boolean;
}

function fmtPower(w: number | null | undefined, showSign = false): string {
  if (w === null || w === undefined || !isFinite(w)) return '—';
  const sign = showSign && w > 0 ? '+' : '';
  if (Math.abs(w) >= 1000) return `${sign}${(w / 1000).toFixed(2)} kW`;
  return `${sign}${Math.round(w)} W`;
}

function fmtAge(ts: number | null | undefined): string {
  if (!ts) return 'Ei dataa';
  const sec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (sec < 5) return 'Juuri nyt';
  if (sec < 60) return `${sec} s sitten`;
  return `${Math.floor(sec / 60)} min sitten`;
}

export const VictronBatteryView: React.FC<VictronBatteryViewProps> = ({
  onOpenTrend,
  readOnly = false,
}) => {
  const { status, loading, saving, error, refresh, updateSettings, sendEssControl } = useVictron();
  const { vrm, saving: vrmSaving, saveVrmSettings, syncVrm } = useVictronVrm();
  const [showSettings, setShowSettings] = useState(false);
  const [activeView, setActiveView] = useState<'optimizer' | 'profit' | 'hardware'>('optimizer');

  // Connection & Safety Settings form
  const [hostInput, setHostInput] = useState('192.168.68.84');
  const [portInput, setPortInput] = useState('8883');
  const [passwordInput, setPasswordInput] = useState('');
  const [portalIdInput, setPortalIdInput] = useState('');
  const [vrmTokenInput, setVrmTokenInput] = useState('');
  const [vrmUseForecast, setVrmUseForecast] = useState(true);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  // ESS Control form drafts (only active when controlEnabled === true)
  const [minSocDraft, setMinSocDraft] = useState('10');
  const [gridSetpointDraft, setGridSetpointDraft] = useState('50');

  useEffect(() => {
    if (status) {
      setHostInput(status.host || '192.168.68.84');
      setPortInput(String(status.port || 8883));
      setPortalIdInput(status.portalId || '');
      if (status.ess.minSocLimit !== null) setMinSocDraft(String(status.ess.minSocLimit));
      if (status.ess.acPowerSetPoint !== null) setGridSetpointDraft(String(status.ess.acPowerSetPoint));
    }
  }, [status?.host, status?.port, status?.portalId, status?.ess.minSocLimit, status?.ess.acPowerSetPoint]);

  useEffect(() => {
    if (vrm) {
      setVrmUseForecast(vrm.useForecastInOptimizer);
    }
  }, [vrm?.useForecastInOptimizer]);

  const handleSaveVrm = async (e: React.FormEvent) => {
    e.preventDefault();
    if (readOnly) return;
    setFeedback(null);
    const res = await saveVrmSettings({
      ...(vrmTokenInput.trim() ? { token: vrmTokenInput.trim() } : {}),
      useForecastInOptimizer: vrmUseForecast,
    });
    if (res.ok) {
      setVrmTokenInput('');
      setFeedback({
        type: 'ok',
        text: res.vrm?.connected
          ? `VRM yhdistetty kohteeseen "${res.vrm.siteName}" (Site ID ${res.vrm.siteId}).`
          : 'VRM-asetukset tallennettu.',
      });
    } else {
      setFeedback({ type: 'err', text: res.error || 'VRM-asetusten tallennus epäonnistui' });
    }
  };

  const handleSaveConnection = async (e: React.FormEvent) => {
    e.preventDefault();
    if (readOnly) return;
    setFeedback(null);
    const res = await updateSettings({
      host: hostInput.trim(),
      port: parseInt(portInput, 10) || 8883,
      protocol: parseInt(portInput, 10) === 1883 ? 'mqtt' : 'mqtts',
      ...(passwordInput.trim() ? { password: passwordInput.trim() } : {}),
      ...(portalIdInput.trim() ? { portalId: portalIdInput.trim() } : {}),
    });
    if (res.ok) {
      setPasswordInput('');
      setFeedback({ type: 'ok', text: 'Venus OS -yhteysasetukset tallennettu ja yhdistetään uudelleen.' });
    } else {
      setFeedback({ type: 'err', text: res.error || 'Tallennus epäonnistui' });
    }
  };

  const handleToggleControl = async () => {
    if (readOnly || !status) return;
    const next = !status.controlEnabled;
    const res = await updateSettings({ controlEnabled: next });
    if (res.ok) {
      setFeedback({
        type: 'ok',
        text: next
          ? 'Victron-ohjaus avattu. Voit nyt säätää ESS-arvoja.'
          : 'Victron palautettu turvalliseen vain-luku -seurantatilaan.',
      });
    }
  };

  const handleApplyEss = async (e: React.FormEvent) => {
    e.preventDefault();
    if (readOnly || !status?.controlEnabled) return;
    setFeedback(null);
    const res = await sendEssControl({
      minSocLimit: parseFloat(minSocDraft),
      acPowerSetPoint: parseFloat(gridSetpointDraft),
    });
    if (res.ok) {
      setFeedback({ type: 'ok', text: 'ESS-asetukset lähetetty Venus OS:lle.' });
    } else {
      setFeedback({ type: 'err', text: res.error || 'ESS-komento epäonnistui' });
    }
  };

  if (loading && !status) {
    return (
      <div className="card" style={{ padding: 28, textAlign: 'center', color: 'var(--text-muted)' }}>
        ⏳ Yhdistetään Victron Venus OS -järjestelmään...
      </div>
    );
  }

  const batt = status?.battery;
  const inv = status?.inverter;
  const grid = status?.grid;
  const sys = status?.system;
  const ess = status?.ess;

  const soc = batt?.soc ?? null;
  const socColor =
    soc === null ? '#94a3b8' : soc >= 60 ? '#4ade80' : soc >= 25 ? '#facc15' : '#f43f5e';
  const battPower = batt?.power ?? null;
  const battStateLabel =
    batt?.state === 'charging'
      ? '⚡ Lataa akkua'
      : batt?.state === 'discharging'
      ? '🔋 Purkaa akkua'
      : batt?.state === 'idle'
      ? '⏸️ Lepotila'
      : '—';
  const battPowerColor =
    batt?.state === 'charging' ? '#4ade80' : batt?.state === 'discharging' ? '#fb923c' : 'var(--text-secondary)';

  const allAlarms = [...(batt?.alarms || []), ...(inv?.alarms || [])];
  const hasMultiPhase = Boolean(
    (inv && inv.phases > 1) ||
      inv?.acIn.l2 ||
      inv?.acIn.l3 ||
      (grid?.l2?.voltage && grid.l2.voltage > 50) ||
      (grid?.l3?.voltage && grid.l3.voltage > 50)
  );

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
      {/* Connection & Safety Mode Banner */}
      <div
        className="card"
        style={{
          padding: '14px 18px',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          flexWrap: 'wrap',
          gap: 12,
          borderColor: status?.connected ? 'rgba(16, 185, 129, 0.35)' : 'rgba(239, 68, 68, 0.35)',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <span className={`status-dot ${status?.connected ? 'online' : 'offline'}`} />
            <span style={{ fontWeight: 700, fontSize: 14, color: 'var(--text-primary)' }}>
              Victron Venus OS {status?.firmwareVersion || ''}
            </span>
          </div>

          <span style={{ fontSize: 12, color: 'var(--text-muted)', fontVariantNumeric: 'tabular-nums' }}>
            {status?.protocol}://{status?.host}:{status?.port}
            {status?.portalId ? ` · ID ${status.portalId}` : ''}
          </span>

          <span
            className="badge"
            style={
              status?.controlEnabled
                ? {
                    background: 'rgba(245, 158, 11, 0.16)',
                    color: '#f59e0b',
                    border: '1px solid rgba(245, 158, 11, 0.4)',
                  }
                : {
                    background: 'rgba(56, 189, 248, 0.14)',
                    color: '#38bdf8',
                    border: '1px solid rgba(56, 189, 248, 0.35)',
                  }
            }
            title="Oletuksena vain-luku -tila suojaa kokeiluvaiheessa olevaa järjestelmää tahattomilta kirjoituksilta"
          >
            {status?.controlEnabled ? '⚡ Ohjaus sallittu' : '🛡️ Seurantatila (Vain luku)'}
          </span>

          <span style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
            Päivitetty: {fmtAge(status?.lastReceivedAt)}
          </span>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <a
            href={`https://${status?.host || 'venus.local'}/`}
            target="_blank"
            rel="noreferrer"
            className="btn btn-xs btn-secondary"
            style={{ textDecoration: 'none' }}
          >
            🌐 Venus Console ↗
          </a>
          <button
            type="button"
            className="btn btn-xs btn-secondary"
            onClick={() => refresh(true)}
          >
            🔄 Päivitä
          </button>
          {!readOnly && (
            <button
              type="button"
              className="btn btn-xs btn-secondary"
              onClick={() => setShowSettings((v) => !v)}
            >
              ⚙️ {showSettings ? 'Piilota asetukset' : 'Yhteys & Ohjaus'}
            </button>
          )}
        </div>
      </div>

      {/* Errors / Active Alarms */}
      {(error || status?.lastError) && (
        <div
          style={{
            padding: '10px 14px',
            borderRadius: 10,
            background: 'rgba(239, 68, 68, 0.12)',
            border: '1px solid rgba(239, 68, 68, 0.35)',
            color: '#f87171',
            fontSize: 12.5,
          }}
        >
          ⚠️ {error || status?.lastError}
        </div>
      )}

      {feedback && (
        <div
          style={{
            padding: '10px 14px',
            borderRadius: 10,
            background: feedback.type === 'ok' ? 'rgba(34, 197, 94, 0.12)' : 'rgba(239, 68, 68, 0.12)',
            border: `1px solid ${feedback.type === 'ok' ? 'rgba(34, 197, 94, 0.35)' : 'rgba(239, 68, 68, 0.35)'}`,
            color: feedback.type === 'ok' ? '#4ade80' : '#f87171',
            fontSize: 12.5,
          }}
        >
          {feedback.type === 'ok' ? '✓ ' : '⚠️ '}
          {feedback.text}
        </div>
      )}

      {allAlarms.length > 0 && (
        <div
          style={{
            padding: '12px 16px',
            borderRadius: 12,
            background: 'rgba(239, 68, 68, 0.14)',
            border: '1px solid rgba(239, 68, 68, 0.45)',
            display: 'flex',
            alignItems: 'center',
            gap: 10,
            flexWrap: 'wrap',
          }}
        >
          <strong style={{ color: '#f87171', fontSize: 13 }}>🚨 Aktiiviset hälytykset:</strong>
          {allAlarms.map((a) => (
            <span key={a.key} className="badge badge-expensive">
              {a.label}
            </span>
          ))}
        </div>
      )}

      {/* Collapsible Connection & Safety Settings */}
      {showSettings && !readOnly && (
        <div className="card" style={{ padding: 18 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10, marginBottom: 14 }}>
            <div>
              <h3 style={{ margin: 0, fontSize: 15, fontWeight: 700 }}>⚙️ Venus OS -yhteys & Ohjauksen turvalukko</h3>
              <p style={{ margin: '3px 0 0', fontSize: 12, color: 'var(--text-muted)' }}>
                Paikallinen MQTTS-yhteys Venus OS:ään. Pidä seurantatila päällä kunnes akkujärjestelmä on varsinaisessa tuotantokäytössä.
              </p>
            </div>
            <button
              type="button"
              disabled={saving}
              onClick={handleToggleControl}
              className={`btn btn-sm ${status?.controlEnabled ? 'btn-danger' : 'btn-success'}`}
            >
              {status?.controlEnabled ? '🔒 Lukitse vain-luku -tilaan' : '🔓 Salli ESS-ohjaus'}
            </button>
          </div>

          <form onSubmit={handleSaveConnection} style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 12, alignItems: 'end' }}>
            <div>
              <label className="form-label">Venus OS IP / Host</label>
              <input type="text" value={hostInput} onChange={(e) => setHostInput(e.target.value)} placeholder="192.168.68.84" />
            </div>
            <div>
              <label className="form-label">MQTT-portti (8883 = TLS)</label>
              <input type="number" value={portInput} onChange={(e) => setPortInput(e.target.value)} placeholder="8883" />
            </div>
            <div>
              <label className="form-label">Venus PIN / Salasana (jätä tyhjäksi säilyttääksesi)</label>
              <input type="password" value={passwordInput} onChange={(e) => setPasswordInput(e.target.value)} placeholder="••••••" />
            </div>
            <div>
              <label className="form-label">Portal ID / Serial</label>
              <input type="text" value={portalIdInput} onChange={(e) => setPortalIdInput(e.target.value)} placeholder="c0619abd18b1" />
            </div>
            <div>
              <button type="submit" disabled={saving} className="btn btn-primary" style={{ width: '100%', justifyContent: 'center' }}>
                {saving ? 'Tallennetaan...' : '💾 Tallenna & Yhdistä'}
              </button>
            </div>
          </form>

          {/* Optional Victron VRM Cloud API Token Form */}
          <form
            onSubmit={handleSaveVrm}
            style={{
              marginTop: 16,
              paddingTop: 14,
              borderTop: '1px solid rgba(255,255,255,0.08)',
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))',
              gap: 12,
              alignItems: 'end',
            }}
          >
            <div>
              <label className="form-label">
                ☁️ Victron VRM API Token{' '}
                {vrm?.configured ? (
                  <span style={{ color: '#4ade80' }}>(tallennettu: {vrm.tokenPreview})</span>
                ) : (
                  <span style={{ color: 'var(--text-muted)' }}>(valinnainen pilvituki)</span>
                )}
              </label>
              <input
                type="password"
                value={vrmTokenInput}
                onChange={(e) => setVrmTokenInput(e.target.value)}
                placeholder={vrm?.configured ? 'Jätä tyhjäksi säilyttääksesi nykyisen' : 'Liitä VRM Access Token'}
              />
            </div>
            <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12.5, cursor: 'pointer', paddingBottom: 8 }}>
              <input
                type="checkbox"
                checked={vrmUseForecast}
                onChange={(e) => setVrmUseForecast(e.target.checked)}
              />
              Hyödynnä VRM-kulutusennustetta ESS-optimoijassa
            </label>
            <div>
              <button type="submit" disabled={vrmSaving} className="btn btn-secondary" style={{ width: '100%', justifyContent: 'center' }}>
                {vrmSaving ? 'Yhdistetään VRM...' : '☁️ Tallenna & Synkronoi VRM'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Row 1: Live Power Flow Overview Strip */}
      <div className="metrics-grid metrics-grid-4">
        <div
          className="metric-box metric-clickable"
          style={{
            borderColor: `${socColor}55`,
            background: `linear-gradient(145deg, ${socColor}14 0%, rgba(15, 23, 42, 0.85) 100%)`,
          }}
          onClick={() =>
            onOpenTrend?.({
              topic: 'victron/battery/soc',
              label: 'Victron Akun varaustaso (SoC)',
              unit: '%',
              color: '#4ade80',
              currentValue: soc,
            })
          }
        >
          <span className="metric-label">🔋 Akun varaustaso ↗</span>
          <span className="metric-value" style={{ fontSize: 26, color: socColor }}>
            {soc !== null ? `${soc.toFixed(1)}` : '—'}
            <span className="metric-unit">%</span>
          </span>
          <span style={{ fontSize: 11.5, color: 'var(--text-secondary)', fontVariantNumeric: 'tabular-nums' }}>
            {batt?.remainingKwh !== null && batt?.estimatedCapacityKwh !== null
              ? `${batt?.remainingKwh} / ${batt?.estimatedCapacityKwh} kWh`
              : batt?.installedCapacityAh
              ? `${batt.installedCapacityAh} Ah`
              : '—'}
          </span>
        </div>

        <div
          className="metric-box metric-clickable"
          onClick={() =>
            onOpenTrend?.({
              topic: 'victron/battery/power',
              label: 'Victron Akkuteho',
              unit: 'W',
              color: '#38bdf8',
              currentValue: battPower,
            })
          }
        >
          <span className="metric-label">{battStateLabel} ↗</span>
          <span className="metric-value" style={{ fontSize: 24, color: battPowerColor }}>
            {fmtPower(battPower, true)}
          </span>
          <span style={{ fontSize: 11.5, color: 'var(--text-muted)', fontVariantNumeric: 'tabular-nums' }}>
            {batt?.voltage != null ? `${batt.voltage.toFixed(2)} V` : '—'} ·{' '}
            {batt?.current != null ? `${batt.current > 0 ? '+' : ''}${batt.current.toFixed(1)} A` : '—'}
          </span>
        </div>

        <div
          className="metric-box metric-clickable"
          onClick={() =>
            onOpenTrend?.({
              topic: 'victron/inverter/ac_in_power',
              label: 'MultiPlus-II AC-syöttö (Verkko)',
              unit: 'W',
              color: '#facc15',
              currentValue: inv?.acInPower,
            })
          }
        >
          <span className="metric-label">⚡ Invertteri AC-in ↗</span>
          <span className="metric-value" style={{ fontSize: 24, color: '#facc15' }}>
            {fmtPower(inv?.acInPower)}
          </span>
          <span style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
            {inv?.stateLabel || '—'} · Raja {inv?.currentLimitA != null ? `${inv.currentLimitA} A` : '—'}
          </span>
        </div>

        <div
          className="metric-box metric-clickable"
          onClick={() =>
            onOpenTrend?.({
              topic: 'victron/system/consumption_power',
              label: 'Talon kokonaiskulutus',
              unit: 'W',
              color: '#c084fc',
              currentValue: sys?.acConsumptionPower,
            })
          }
        >
          <span className="metric-label">🏠 Talon kulutus ↗</span>
          <span className="metric-value" style={{ fontSize: 24, color: '#c084fc' }}>
            {fmtPower(sys?.acConsumptionPower ?? inv?.acOutPower)}
          </span>
          <span style={{ fontSize: 11.5, color: 'var(--text-muted)', fontVariantNumeric: 'tabular-nums' }}>
            Verkkomittari: {fmtPower(grid?.power)}
          </span>
        </div>
      </div>

      {/* Live 3-Phase Breakdown Card (L1 / L2 / L3 & Total — always visible) */}
      {(sys || grid?.connected) && (() => {
        const totalLoadW = sys?.acConsumptionPower ?? 0;
        const phasesData = [
          {
            id: 'l1' as const,
            label: 'L1 (MultiPlus)',
            loadW: sys?.acConsumptionL1 ?? null,
            gridPhase: grid?.l1 ?? null,
            color: '#38bdf8',
            loadTopic: 'victron/system/consumption_l1_power',
            gridTopic: 'victron/grid/l1_power',
          },
          {
            id: 'l2' as const,
            label: 'L2',
            loadW: sys?.acConsumptionL2 ?? null,
            gridPhase: grid?.l2 ?? null,
            color: '#34d399',
            loadTopic: 'victron/system/consumption_l2_power',
            gridTopic: 'victron/grid/l2_power',
          },
          {
            id: 'l3' as const,
            label: 'L3',
            loadW: sys?.acConsumptionL3 ?? null,
            gridPhase: grid?.l3 ?? null,
            color: '#fbbf24',
            loadTopic: 'victron/system/consumption_l3_power',
            gridTopic: 'victron/grid/l3_power',
          },
        ];
        const l1ExportA = grid?.l1?.current != null && grid.l1.current < 0 ? Math.abs(grid.l1.current) : 0;

        return (
          <div className="card" style={{ padding: '12px 16px' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8, marginBottom: 10 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <span style={{ fontSize: 15 }}>⚡</span>
                <span style={{ fontSize: 13, fontWeight: 700, color: 'var(--text-primary)' }}>
                  Reaaliaikainen vaihejako (L1 / L2 / L3 & Yhteensä)
                </span>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 11.5, color: 'var(--text-muted)' }}>
                {l1ExportA > 0.2 ? (
                  <span
                    className="badge"
                    style={{
                      background: l1ExportA >= 14.5 ? 'rgba(239,68,68,0.18)' : 'rgba(56,189,248,0.14)',
                      color: l1ExportA >= 14.5 ? '#f87171' : '#38bdf8',
                      border: `1px solid ${l1ExportA >= 14.5 ? 'rgba(239,68,68,0.45)' : 'rgba(56,189,248,0.35)'}`,
                    }}
                  >
                    🛡️ L1 mittarivienti: {l1ExportA.toFixed(1)} A / 16 A
                  </span>
                ) : (
                  <span>🛡️ L1 mittariraja: max 16 A</span>
                )}
              </div>
            </div>

            <div className="metrics-grid metrics-grid-4" style={{ gap: 10 }}>
              {phasesData.map((p) => {
                const sharePct = totalLoadW > 0 && p.loadW != null
                  ? Math.max(0, Math.min(100, Math.round((p.loadW / totalLoadW) * 100)))
                  : 0;
                const gridP = p.gridPhase?.power ?? null;
                const gridI = p.gridPhase?.current ?? null;
                const gridV = p.gridPhase?.voltage ?? null;
                const isExporting = gridP !== null && gridP < -20;
                return (
                  <div
                    key={p.id}
                    className="metric-box metric-clickable"
                    style={{ padding: '10px 12px', gap: 4 }}
                    title={`Klikkaa nähdäksesi ${p.label} kulutustrendin`}
                    onClick={() =>
                      onOpenTrend?.({
                        topic: p.loadTopic,
                        label: `Talon kulutus ${p.label}`,
                        unit: 'W',
                        color: p.color,
                        currentValue: p.loadW,
                      })
                    }
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                      <span style={{ fontSize: 11.5, fontWeight: 700, color: p.color }}>{p.label} ↗</span>
                      <span style={{ fontSize: 10.5, color: 'var(--text-muted)', fontVariantNumeric: 'tabular-nums' }}>
                        {sharePct}%
                      </span>
                    </div>

                    <div style={{ fontSize: 18, fontWeight: 800, color: 'var(--text-primary)', fontVariantNumeric: 'tabular-nums' }}>
                      {fmtPower(p.loadW)}
                    </div>

                    <div style={{ height: 4, borderRadius: 99, background: 'rgba(255,255,255,0.07)', overflow: 'hidden', margin: '2px 0' }}>
                      <div style={{ width: `${sharePct}%`, height: '100%', background: p.color, borderRadius: 99, transition: 'width 0.4s ease' }} />
                    </div>

                    <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11, color: 'var(--text-muted)', fontVariantNumeric: 'tabular-nums' }}>
                      <span>
                        Mittari:{' '}
                        <strong style={{ color: isExporting ? '#4ade80' : 'var(--text-secondary)' }}>
                          {gridP !== null ? `${gridP > 0 ? '+' : ''}${fmtPower(gridP)}` : '—'}
                        </strong>
                      </span>
                      <span>
                        {gridI !== null ? `${gridI.toFixed(1)} A` : '—'}
                        {gridV !== null ? ` · ${Math.round(gridV)}V` : ''}
                      </span>
                    </div>
                  </div>
                );
              })}

              {/* Total column */}
              <div
                className="metric-box metric-clickable"
                style={{
                  padding: '10px 12px',
                  gap: 4,
                  background: 'rgba(167, 139, 250, 0.08)',
                  border: '1px solid rgba(167, 139, 250, 0.25)',
                }}
                title="Klikkaa nähdäksesi talon kokonaiskulutuksen trendin"
                onClick={() =>
                  onOpenTrend?.({
                    topic: 'victron/system/consumption_power',
                    label: 'Talon kokonaiskulutus',
                    unit: 'W',
                    color: '#a78bfa',
                    currentValue: sys?.acConsumptionPower,
                  })
                }
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <span style={{ fontSize: 11.5, fontWeight: 700, color: '#c084fc' }}>Yhteensä (3-vaihe) ↗</span>
                  <span style={{ fontSize: 10.5, color: 'var(--text-muted)' }}>100%</span>
                </div>

                <div style={{ fontSize: 18, fontWeight: 800, color: '#c084fc', fontVariantNumeric: 'tabular-nums' }}>
                  {fmtPower(sys?.acConsumptionPower)}
                </div>

                <div style={{ height: 4, borderRadius: 99, background: 'rgba(192,132,252,0.2)', overflow: 'hidden', margin: '2px 0' }}>
                  <div style={{ width: '100%', height: '100%', background: 'linear-gradient(90deg, #38bdf8, #34d399, #fbbf24)', borderRadius: 99 }} />
                </div>

                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11, color: 'var(--text-muted)', fontVariantNumeric: 'tabular-nums' }}>
                  <span>
                    Mittari netto:{' '}
                    <strong style={{ color: (grid?.power ?? 0) < -20 ? '#4ade80' : '#f43f5e' }}>
                      {grid?.power != null ? `${grid.power > 0 ? '+' : ''}${fmtPower(grid.power)}` : '—'}
                    </strong>
                  </span>
                  <span>{grid?.frequency != null ? `${grid.frequency.toFixed(1)} Hz` : ''}</span>
                </div>
              </div>
            </div>
          </div>
        );
      })()}

      {/* Sub-navigation between Smart ESS Spot Optimizer, Savings/ROI Calculator, and Hardware Details */}
      <SubTabBar<'optimizer' | 'profit' | 'hardware'>
        activeTab={activeView}
        onSelect={setActiveView}
        ariaLabel="Victron-näkymät"
        tabs={[
          {
            id: 'optimizer',
            icon: '🤖',
            label: 'Pörssiohjaus & Verkkoon syöttö',
            accentColor: '#c084fc',
          },
          {
            id: 'profit',
            icon: '💶',
            label: 'Säästö- & Tuottolaskuri',
            accentColor: '#38bdf8',
          },
          {
            id: 'hardware',
            icon: '🔋',
            label: 'Akusto, Invertteri & ESS',
            badge: soc !== null ? `${soc.toFixed(0)}%` : undefined,
            accentColor: '#4ade80',
          },
        ]}
      />

      {activeView === 'optimizer' ? (
        <VictronEssOptimizerPanel
          victronStatus={status}
          readOnly={readOnly}
          onUnlockControl={handleToggleControl}
        />
      ) : activeView === 'profit' ? (
        <VictronProfitView readOnly={readOnly} />
      ) : (
      <>
      {/* Row 2: Detailed Battery BMS Card + Inverter & Grid Card */}
      <div className="dashboard-grid dashboard-grid-sub">
        {/* Card A: Battery Bank & Cell-Level BMS */}
        <div className="card">
          <div className="card-header" style={{ justifyContent: 'space-between', flexWrap: 'wrap' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
              <span className="card-icon">🔋</span>
              <span className="card-title">Akusto & BMS ({batt?.productName || 'LiFePO4'})</span>
            </div>
            <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
              {batt?.modulesOnline != null && (
                <span className="badge badge-on">
                  {batt.modulesOnline} moduulia OK
                </span>
              )}
              {batt?.soh != null && (
                <span className="badge badge-cool">SoH {batt.soh}%</span>
              )}
            </div>
          </div>

          <div className="card-body" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
            {/* SoC Visual Progress Bar */}
            <div>
              <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12, marginBottom: 6 }}>
                <span style={{ color: 'var(--text-secondary)', fontWeight: 600 }}>
                  Varaustaso ({batt?.remainingKwh ?? '—'} / {batt?.estimatedCapacityKwh ?? '—'} kWh)
                </span>
                <span style={{ color: socColor, fontWeight: 800, fontVariantNumeric: 'tabular-nums' }}>
                  {soc !== null ? `${soc.toFixed(1)} %` : '—'}
                </span>
              </div>
              <div style={{ height: 12, borderRadius: 99, background: 'rgba(255,255,255,0.07)', overflow: 'hidden', position: 'relative' }}>
                <div
                  style={{
                    width: `${Math.max(0, Math.min(100, soc ?? 0))}%`,
                    height: '100%',
                    borderRadius: 99,
                    background: `linear-gradient(90deg, ${socColor}aa, ${socColor})`,
                    transition: 'width 0.5s ease',
                  }}
                />
                {ess?.minSocLimit != null && (
                  <div
                    title={`ESS Minimi SoC -raja: ${ess.minSocLimit}%`}
                    style={{
                      position: 'absolute',
                      left: `${ess.minSocLimit}%`,
                      top: 0,
                      bottom: 0,
                      width: 2,
                      background: '#fff',
                      opacity: 0.75,
                    }}
                  />
                )}
              </div>
            </div>

            {/* Key Electrical & Thermal Metrics */}
            <div className="metrics-grid metrics-grid-3">
              <div
                className="metric-box metric-clickable"
                onClick={() =>
                  onOpenTrend?.({
                    topic: 'victron/battery/voltage',
                    label: 'Akun jännite',
                    unit: 'V',
                    color: '#38bdf8',
                    currentValue: batt?.voltage,
                  })
                }
              >
                <span className="metric-label">Jännite ↗</span>
                <span className="metric-value">
                  {batt?.voltage != null ? batt.voltage.toFixed(2) : '—'}
                  <span className="metric-unit">V</span>
                </span>
              </div>
              <div
                className="metric-box metric-clickable"
                onClick={() =>
                  onOpenTrend?.({
                    topic: 'victron/battery/current',
                    label: 'Akkuvirta',
                    unit: 'A',
                    color: '#4ade80',
                    currentValue: batt?.current,
                  })
                }
              >
                <span className="metric-label">Virta ↗</span>
                <span className="metric-value" style={{ color: battPowerColor }}>
                  {batt?.current != null ? `${batt.current > 0 ? '+' : ''}${batt.current.toFixed(1)}` : '—'}
                  <span className="metric-unit">A</span>
                </span>
              </div>
              <div
                className="metric-box metric-clickable"
                onClick={() =>
                  onOpenTrend?.({
                    topic: 'victron/battery/temperature',
                    label: 'Akun lämpötila',
                    unit: '°C',
                    color: '#fb923c',
                    currentValue: batt?.temperature,
                  })
                }
              >
                <span className="metric-label">Lämpötila ↗</span>
                <span className="metric-value">
                  {batt?.temperature != null ? batt.temperature.toFixed(1) : '—'}
                  <span className="metric-unit">°C</span>
                </span>
              </div>
            </div>

            {/* Cell Balance Section */}
            <div
              style={{
                background: 'rgba(255,255,255,0.025)',
                border: '1px solid rgba(255,255,255,0.07)',
                borderRadius: 12,
                padding: '12px 14px',
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
                <span className="section-label">Kennojen tasapaino (16S LiFePO4)</span>
                {batt?.cellDeltaMv != null && (
                  <span
                    className="badge"
                    style={{
                      background: batt.cellDeltaMv <= 30 ? 'rgba(34, 197, 94, 0.15)' : 'rgba(245, 158, 11, 0.15)',
                      color: batt.cellDeltaMv <= 30 ? '#4ade80' : '#f59e0b',
                      border: `1px solid ${batt.cellDeltaMv <= 30 ? 'rgba(34, 197, 94, 0.3)' : 'rgba(245, 158, 11, 0.35)'}`,
                    }}
                  >
                    Δ {batt.cellDeltaMv} mV
                  </span>
                )}
              </div>
              <div className="metrics-grid metrics-grid-3">
                <div className="metric metric-sm">
                  <span className="metric-label">Alin kenno</span>
                  <span className="metric-value" style={{ color: '#38bdf8' }}>
                    {batt?.minCellVoltage != null ? `${batt.minCellVoltage.toFixed(3)} V` : '—'}
                  </span>
                </div>
                <div className="metric metric-sm">
                  <span className="metric-label">Ylin kenno</span>
                  <span className="metric-value" style={{ color: '#4ade80' }}>
                    {batt?.maxCellVoltage != null ? `${batt.maxCellVoltage.toFixed(3)} V` : '—'}
                  </span>
                </div>
                <div className="metric metric-sm">
                  <span className="metric-label">Kennolämmöt</span>
                  <span className="metric-value">
                    {batt?.minCellTemp != null && batt?.maxCellTemp != null
                      ? `${batt.minCellTemp}–${batt.maxCellTemp} °C`
                      : '—'}
                  </span>
                </div>
              </div>
            </div>

            {/* BMS Limits Footer */}
            <div style={{ display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8, fontSize: 11.5, color: 'var(--text-muted)', paddingTop: 4, borderTop: '1px solid rgba(255,255,255,0.06)' }}>
              <span>Kapasiteetti: <strong style={{ color: 'var(--text-secondary)' }}>{batt?.installedCapacityAh ?? '—'} Ah</strong></span>
              <span>Max lataus: <strong style={{ color: 'var(--text-secondary)' }}>{batt?.maxChargeCurrent ?? '—'} A / {batt?.maxChargeVoltage ?? '—'} V</strong></span>
              <span>Max purku: <strong style={{ color: 'var(--text-secondary)' }}>{batt?.maxDischargeCurrent ?? '—'} A</strong></span>
            </div>
          </div>
        </div>

        {/* Card B: MultiPlus-II Inverter & Grid Meter */}
        <div className="card">
          <div className="card-header" style={{ justifyContent: 'space-between', flexWrap: 'wrap' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
              <span className="card-icon">⚡</span>
              <span className="card-title">{inv?.productName || 'Victron Invertteri'}</span>
            </div>
            <span className="badge badge-heat">{inv?.stateLabel || '—'}</span>
          </div>

          <div className="card-body" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
            {/* Inverter Modes & Limits */}
            <div className="metrics-grid metrics-grid-3">
              <div className="metric-box">
                <span className="metric-label">Toimintatila</span>
                <span className="metric-value" style={{ fontSize: 15, color: '#4ade80' }}>
                  {inv?.modeLabel || '—'}
                </span>
              </div>
              <div className="metric-box">
                <span className="metric-label">Vaiheet / Teho</span>
                <span className="metric-value" style={{ fontSize: 15 }}>
                  {inv?.phases ?? 1}-vaihe
                  {inv?.nominalPowerW ? <span className="metric-unit">({(inv.nominalPowerW / 1000).toFixed(1)} kW)</span> : null}
                </span>
              </div>
              <div className="metric-box">
                <span className="metric-label">AC-in virtaraja</span>
                <span className="metric-value" style={{ fontSize: 16, color: '#38bdf8' }}>
                  {inv?.currentLimitA != null ? `${inv.currentLimitA.toFixed(1)} A` : '—'}
                </span>
              </div>
            </div>

            {/* AC Input / Output Per-Phase Table */}
            <div style={{ overflowX: 'auto', borderRadius: 10, border: '1px solid rgba(255,255,255,0.07)' }}>
              <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12 }}>
                <thead>
                  <tr style={{ background: 'rgba(255,255,255,0.04)', borderBottom: '1px solid rgba(255,255,255,0.08)' }}>
                    <th style={{ padding: '7px 10px', textAlign: 'left', color: 'var(--text-muted)' }}>Kanava</th>
                    <th style={{ padding: '7px 10px', textAlign: 'right', color: 'var(--text-muted)' }}>Teho</th>
                    <th style={{ padding: '7px 10px', textAlign: 'right', color: 'var(--text-muted)' }}>Jännite</th>
                    <th style={{ padding: '7px 10px', textAlign: 'right', color: 'var(--text-muted)' }}>Virta</th>
                    <th style={{ padding: '7px 10px', textAlign: 'right', color: 'var(--text-muted)' }}>Taajuus</th>
                  </tr>
                </thead>
                <tbody>
                  {(['l1', ...(hasMultiPhase ? (['l2', 'l3'] as const) : [])] as ('l1' | 'l2' | 'l3')[]).map((ph) => {
                    const m = inv?.acIn[ph];
                    if (!m) return null;
                    return (
                      <tr key={`in-${ph}`} style={{ borderBottom: '1px solid rgba(255,255,255,0.05)' }}>
                        <td style={{ padding: '7px 10px', fontWeight: 600 }}>AC-in {ph.toUpperCase()}</td>
                        <td style={{ padding: '7px 10px', textAlign: 'right', color: '#facc15', fontWeight: 700 }}>{fmtPower(m.power)}</td>
                        <td style={{ padding: '7px 10px', textAlign: 'right' }}>{m.voltage != null ? `${m.voltage} V` : '—'}</td>
                        <td style={{ padding: '7px 10px', textAlign: 'right' }}>{m.current != null ? `${m.current} A` : '—'}</td>
                        <td style={{ padding: '7px 10px', textAlign: 'right', color: 'var(--text-muted)' }}>{m.frequency != null ? `${m.frequency} Hz` : '—'}</td>
                      </tr>
                    );
                  })}
                  {(['l1', ...(hasMultiPhase ? (['l2', 'l3'] as const) : [])] as ('l1' | 'l2' | 'l3')[]).map((ph) => {
                    const m = inv?.acOut[ph];
                    if (!m) return null;
                    return (
                      <tr key={`out-${ph}`} style={{ borderBottom: '1px solid rgba(255,255,255,0.05)' }}>
                        <td style={{ padding: '7px 10px', fontWeight: 600 }}>AC-out {ph.toUpperCase()}</td>
                        <td style={{ padding: '7px 10px', textAlign: 'right', color: '#c084fc', fontWeight: 700 }}>{fmtPower(m.power)}</td>
                        <td style={{ padding: '7px 10px', textAlign: 'right' }}>{m.voltage != null ? `${m.voltage} V` : '—'}</td>
                        <td style={{ padding: '7px 10px', textAlign: 'right' }}>{m.current != null ? `${m.current} A` : '—'}</td>
                        <td style={{ padding: '7px 10px', textAlign: 'right', color: 'var(--text-muted)' }}>{m.frequency != null ? `${m.frequency} Hz` : '—'}</td>
                      </tr>
                    );
                  })}
                  {grid?.connected && (
                    <tr>
                      <td style={{ padding: '7px 10px', fontWeight: 600 }}>
                        Sähkömittari {hasMultiPhase ? '(Yht.)' : '(L1)'}
                      </td>
                      <td style={{ padding: '7px 10px', textAlign: 'right', color: '#38bdf8', fontWeight: 700 }}>{fmtPower(grid.power)}</td>
                      <td style={{ padding: '7px 10px', textAlign: 'right' }}>{grid.l1?.voltage != null ? `${grid.l1.voltage} V` : '—'}</td>
                      <td style={{ padding: '7px 10px', textAlign: 'right' }}>{grid.l1?.current != null ? `${grid.l1.current} A` : '—'}</td>
                      <td style={{ padding: '7px 10px', textAlign: 'right', color: 'var(--text-muted)' }}>{grid.frequency != null ? `${grid.frequency} Hz` : '—'}</td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>

            {/* Energy Counters */}
            {inv?.energy && (
              <div style={{ display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8, fontSize: 11.5, color: 'var(--text-muted)', paddingTop: 4, borderTop: '1px solid rgba(255,255,255,0.06)' }}>
                <span>Verkko → Akku: <strong style={{ color: '#4ade80' }}>{inv.energy.acInToInverterKwh ?? 0} kWh</strong></span>
                <span>Akku → Verkko: <strong style={{ color: '#fb923c' }}>{inv.energy.inverterToAcInKwh ?? 0} kWh</strong></span>
                <span>Läpikytkentä: <strong style={{ color: 'var(--text-secondary)' }}>{inv.energy.acInToAcOutKwh ?? 0} kWh</strong></span>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Row 3: ESS Status & Guarded Control Card */}
      <div className="card">
        <div className="card-header" style={{ justifyContent: 'space-between', flexWrap: 'wrap' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <span className="card-icon">🎛️</span>
            <span className="card-title">ESS-järjestelmätila & Ohjausrajat</span>
          </div>
          <span className="badge badge-cool">{ess?.hub4ModeLabel || 'ESS'}</span>
        </div>

        <div className="card-body" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          <div className="metrics-grid metrics-grid-4">
            <div className="metric-box">
              <span className="metric-label">Minimi SoC -raja</span>
              <span className="metric-value" style={{ color: '#4ade80' }}>
                {ess?.minSocLimit != null ? `${ess.minSocLimit} %` : '—'}
              </span>
            </div>
            <div className="metric-box">
              <span className="metric-label">Verkkopiste (Setpoint)</span>
              <span className="metric-value" style={{ color: '#38bdf8' }}>
                {ess?.acPowerSetPoint != null ? `${ess.acPowerSetPoint} W` : '—'}
              </span>
            </div>
            <div className="metric-box">
              <span className="metric-label">Max latausteho</span>
              <span className="metric-value" style={{ fontSize: 16 }}>
                {ess?.maxChargePower === -1 ? 'Rajoittamaton' : fmtPower(ess?.maxChargePower)}
              </span>
            </div>
            <div className="metric-box">
              <span className="metric-label">Max purkuteho</span>
              <span className="metric-value" style={{ fontSize: 16 }}>
                {ess?.maxDischargePower === -1 ? 'Rajoittamaton' : fmtPower(ess?.maxDischargePower)}
              </span>
            </div>
          </div>

          {!status?.controlEnabled ? (
            <div
              style={{
                padding: '10px 14px',
                borderRadius: 10,
                background: 'rgba(56, 189, 248, 0.08)',
                border: '1px solid rgba(56, 189, 248, 0.22)',
                fontSize: 12,
                color: 'var(--text-secondary)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                flexWrap: 'wrap',
                gap: 10,
              }}
            >
              <span>
                🛡️ <strong>Seurantatila aktiivinen:</strong> Kotiäly lukee ja tallentaa Victronin tilatiedot historiaan, mutta ei kirjoita ohjauskomentoja Venus OS:lle. Kun akkujärjestelmä otetaan varsinaiseen käyttöön, voit avata ESS-ohjauksen asetuksista.
              </span>
            </div>
          ) : (
            !readOnly && (
              <form
                onSubmit={handleApplyEss}
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))',
                  gap: 12,
                  alignItems: 'end',
                  paddingTop: 8,
                  borderTop: '1px solid rgba(255,255,255,0.07)',
                }}
              >
                <div>
                  <label className="form-label">Minimi SoC -raja (%)</label>
                  <input
                    type="number"
                    min="5"
                    max="100"
                    step="5"
                    value={minSocDraft}
                    onChange={(e) => setMinSocDraft(e.target.value)}
                  />
                </div>
                <div>
                  <label className="form-label">Verkkotehopiste / Grid Setpoint (W)</label>
                  <input
                    type="number"
                    min="-15000"
                    max="15000"
                    step="10"
                    value={gridSetpointDraft}
                    onChange={(e) => setGridSetpointDraft(e.target.value)}
                  />
                </div>
                <div>
                  <button type="submit" disabled={saving} className="btn btn-primary" style={{ width: '100%', justifyContent: 'center' }}>
                    {saving ? 'Lähetetään...' : '⚡ Lähetä ESS-asetukset'}
                  </button>
                </div>
              </form>
            )
          )}
        </div>
      </div>

      {/* Row 4: Victron VRM Cloud Energy Balance & Forecast Card */}
      <div className="card">
        <div className="card-header" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 10 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <span className="card-icon">☁️</span>
            <span className="card-title">
              Victron VRM Pilvi & Energiataseet {vrm?.siteName ? `(${vrm.siteName})` : ''}
            </span>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <span
              className="badge"
              style={
                vrm?.connected
                  ? { background: 'rgba(34,197,94,0.14)', color: '#4ade80', border: '1px solid rgba(34,197,94,0.35)' }
                  : { background: 'rgba(148,163,184,0.12)', color: '#94a3b8', border: '1px solid rgba(148,163,184,0.25)' }
              }
            >
              {vrm?.connected ? `✓ Yhdistetty (Site #${vrm.siteId})` : vrm?.configured ? '⚠️ Ei yhteyttä' : 'Ei konfiguroitu'}
            </span>
            {!readOnly && vrm?.configured && (
              <button type="button" disabled={vrmSaving} className="btn btn-xs btn-secondary" onClick={() => syncVrm()}>
                🔄 Synkronoi
              </button>
            )}
          </div>
        </div>

        <div className="card-body" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          {!vrm?.configured ? (
            <div style={{ fontSize: 12.5, color: 'var(--text-muted)', display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10 }}>
              <span>
                Liitä Victron VRM Access Token kohdasta <strong>⚙️ Yhteys & Ohjaus</strong> saadaksesi pilvipohjaiset energiataseet (päivä/kk/vuosi) ja VRM:n koneoppivan kulutusennusteen optimoijan tueksi.
              </span>
              {!readOnly && (
                <button type="button" className="btn btn-xs btn-secondary" onClick={() => setShowSettings(true)}>
                  ⚙️ Lisää VRM-token
                </button>
              )}
            </div>
          ) : (
            <>
              {vrm.lastError && (
                <div style={{ fontSize: 12, color: '#f87171', padding: '8px 12px', borderRadius: 8, background: 'rgba(239,68,68,0.1)' }}>
                  ⚠️ {vrm.lastError}
                </div>
              )}

              {vrm.timezoneMismatch && (
                <div style={{ fontSize: 12, color: '#fbbf24', padding: '8px 12px', borderRadius: 8, background: 'rgba(245,158,11,0.1)', border: '1px solid rgba(245,158,11,0.3)' }}>
                  🕒 <strong>VRM-aikavyöhykehuomio:</strong> VRM:ssä kohteen aikavyöhyke on <code>{vrm.timezone}</code>. Suositus: vaihda VRM:ssä <em>Settings → General → Timezone</em> asentoon <code>Europe/Helsinki</code>.
                </div>
              )}

              {vrm.overallStats && (
                <div style={{ overflowX: 'auto', borderRadius: 10, border: '1px solid rgba(255,255,255,0.07)' }}>
                  <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12, fontVariantNumeric: 'tabular-nums' }}>
                    <thead>
                      <tr style={{ background: 'rgba(255,255,255,0.04)', borderBottom: '1px solid rgba(255,255,255,0.08)' }}>
                        <th style={{ padding: '7px 10px', textAlign: 'left', color: 'var(--text-muted)' }}>Jakso (VRM)</th>
                        <th style={{ padding: '7px 10px', textAlign: 'right', color: 'var(--text-muted)' }}>Verkosta osto</th>
                        <th style={{ padding: '7px 10px', textAlign: 'right', color: 'var(--text-muted)' }}>Verkkoon myynti</th>
                        <th style={{ padding: '7px 10px', textAlign: 'right', color: 'var(--text-muted)' }}>Kulutus</th>
                        <th style={{ padding: '7px 10px', textAlign: 'right', color: 'var(--text-muted)' }}>Aurinko</th>
                      </tr>
                    </thead>
                    <tbody>
                      {(
                        [
                          ['Tänään', vrm.overallStats.today],
                          ['7 päivää', vrm.overallStats.week],
                          ['Kuukausi', vrm.overallStats.month],
                          ['Vuosi', vrm.overallStats.year],
                        ] as const
                      ).map(([label, row]) => (
                        <tr key={label} style={{ borderBottom: '1px solid rgba(255,255,255,0.05)' }}>
                          <td style={{ padding: '7px 10px', fontWeight: 600 }}>{label}</td>
                          <td style={{ padding: '7px 10px', textAlign: 'right', color: '#facc15' }}>{row.gridFromKwh.toFixed(1)} kWh</td>
                          <td style={{ padding: '7px 10px', textAlign: 'right', color: '#c084fc' }}>{row.gridToKwh.toFixed(1)} kWh</td>
                          <td style={{ padding: '7px 10px', textAlign: 'right', color: '#38bdf8' }}>{row.consumptionKwh.toFixed(1)} kWh</td>
                          <td style={{ padding: '7px 10px', textAlign: 'right', color: '#4ade80' }}>{row.solarKwh.toFixed(1)} kWh</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}

              <div style={{ display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8, fontSize: 11.5, color: 'var(--text-muted)' }}>
                <span>
                  VRM 24 h kulutusennuste:{' '}
                  <strong style={{ color: 'var(--text-secondary)' }}>{vrm.forecast.total24hConsumptionKwh.toFixed(1)} kWh</strong>{' '}
                  {vrm.forecast.isUsableForOptimizer
                    ? '(✓ käytössä ESS-optimoijassa)'
                    : '(kerää vielä dataa ≥ 6 kWh/vrk ennen aktivointia optimoijassa)'}
                </span>
                <span>Päivitetty: {fmtAge(vrm.lastFetchedAt)}</span>
              </div>

              {vrm.alarms.length > 0 && (
                <div style={{ padding: '8px 12px', borderRadius: 8, background: 'rgba(239,68,68,0.12)', fontSize: 12, color: '#f87171' }}>
                  🚨 VRM-hälytykset: {vrm.alarms.map((a) => a.description).join(' · ')}
                </div>
              )}
            </>
          )}
        </div>
      </div>

      <PhaseLoadMeterCard />
      <BatteryHealthCard />
      </>
      )}
    </div>
  );
};
