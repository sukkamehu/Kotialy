import { useEffect, useState } from 'react';
import type { HeishamonState, MqttStatus } from '../types/heishamon';
import { numVal } from '../types/heishamon';
import { useElectricityPrice } from '../hooks/useElectricityPrice';
import { useOutdoorConsensus } from '../hooks/useOutdoorConsensus';
import { useVictron } from '../hooks/useVictron';

interface StatusBarProps {
  state: HeishamonState;
  mqtt: MqttStatus;
  heishamonOnline: boolean | null;
  wsConnected: boolean;
  lastUpdate: number | null;
  isLocal?: boolean;
  authenticated?: boolean;
  username?: string | null;
  role?: 'admin' | 'viewer';
  onLogout?: () => void;
  onOpenOutdoorModal?: () => void;
  onOpenPriceModal?: () => void;
  onOpenVilpModal?: () => void;
  onNavigateHome?: () => void;
  onOpenNotifications?: () => void;
  onOpenTrends?: () => void;
  onOpenApc?: () => void;
  onOpenVictron?: (currentSoc?: number | null) => void;
}

function timeAgo(ts: number | null, now: number): string {
  if (!ts) return 'ei koskaan';
  const sec = Math.floor((now - ts) / 1000);
  if (sec < 5) return 'juuri nyt';
  if (sec < 60) return `${sec} s sitten`;
  if (sec < 3600) return `${Math.floor(sec / 60)} min sitten`;
  return `${Math.floor(sec / 3600)} h sitten`;
}

export function StatusBar({
  state,
  mqtt,
  heishamonOnline,
  wsConnected,
  lastUpdate,
  isLocal,
  authenticated,
  username,
  role = 'admin',
  onLogout,
  onOpenOutdoorModal,
  onOpenPriceModal,
  onOpenVilpModal,
  onNavigateHome,
  onOpenNotifications,
  onOpenTrends,
  onOpenApc,
  onOpenVictron,
}: StatusBarProps) {
  // The clock and the "updated Xs ago" label are derived from Date.now(), so
  // they only advance if something re-renders. Tick once a second.
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);

  const { priceCentsKWh, avgPriceCentsKWh, minPriceCentsKWh, maxPriceCentsKWh, priceLevel } = useElectricityPrice();
  const { data: outdoorConsensusData } = useOutdoorConsensus();
  const { status: victron } = useVictron();

  const isSterilizationActive = state['main/Sterilization_State']?.value === '1';
  const sterilizationTemp = state['main/Sterilization_Temp']?.value;

  // Outdoor temperature: prefer multi-sensor 433 MHz consensus (median), fallback to VILP
  const rtlOutdoorFromState = numVal(state, 'rtl433/outdoor/temperature') ?? numVal(state, 'rtl433/outdoor/temperature_median');
  const consensus = outdoorConsensusData?.consensus;
  const consensusTemp = consensus?.median ?? consensus?.temperature ?? rtlOutdoorFromState;
  const hpOutsideTemp = numVal(state, 'main/Outside_Temp');
  const outsideTempNum = consensusTemp ?? hpOutsideTemp;
  const isConsensusUsed = consensusTemp !== null && consensusTemp !== undefined;
  const sensorCount = consensus?.sensorCount ?? 0;
  const error = state['main/Error']?.value;
  const hasError = Boolean(
    error &&
    error.trim() !== '' &&
    error !== '0' &&
    error.toUpperCase() !== 'H00' &&
    error.toLowerCase() !== 'no error' &&
    error.toLowerCase() !== 'ei virhettä'
  );

  // Daily consumption demand estimation based on outdoor temperature (heating degree approach)
  // Base DHW consumption: ~3.5 kWh / day
  // Space heating: (17 - Tout) * 0.85 kWh / day (0 if Tout >= 17)
  const heatingKwh = outsideTempNum !== null ? Math.max(0, (17 - outsideTempNum) * 0.85) : 0;
  const dhwKwh = 3.5;
  const estimatedDailyKwh = outsideTempNum !== null ? (Math.round((heatingKwh + dhwKwh) * 10) / 10).toFixed(1) : null;

  // Unified connection status
  const isWarning = wsConnected && (!mqtt.connected || heishamonOnline === false);
  const connStatusClass = !wsConnected ? 'offline' : isWarning ? 'warning' : 'online';
  const connLabel = !wsConnected
    ? 'Ei yhteyttä'
    : !mqtt.connected
    ? 'Välittäjä poissa'
    : heishamonOnline === false
    ? 'Heishamon poissa'
    : 'Live';
  const connTooltip = `WebSocket: ${wsConnected ? 'OK' : 'Ei yhteyttä'} | MQTT-välittäjä: ${mqtt.connected ? 'OK' : 'Ei yhteyttä'} | Heishamon: ${heishamonOnline === true ? 'OK' : heishamonOnline === false ? 'Poissa' : 'Tuntematon'}`;

  // Price colors
  const priceColor = priceLevel === 'cheap' ? '#10b981' : priceLevel === 'expensive' ? '#f43f5e' : '#facc15';
  const priceBg = priceLevel === 'cheap' ? 'rgba(16, 185, 129, 0.12)' : priceLevel === 'expensive' ? 'rgba(244, 63, 94, 0.12)' : 'rgba(250, 204, 21, 0.12)';
  const priceBorder = priceLevel === 'cheap' ? 'rgba(16, 185, 129, 0.3)' : priceLevel === 'expensive' ? 'rgba(244, 63, 94, 0.3)' : 'rgba(250, 204, 21, 0.3)';

  return (
    <header className="status-bar">
      <div className="status-bar-inner">
        {/* Logo (Click to navigate to main dashboard & scroll top) */}
        <div
          className="status-logo"
          onClick={() => {
            if (onNavigateHome) {
              onNavigateHome();
            } else {
              window.scrollTo({ top: 0, behavior: 'smooth' });
            }
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              if (onNavigateHome) {
                onNavigateHome();
              } else {
                window.scrollTo({ top: 0, behavior: 'smooth' });
              }
            }
          }}
          title="Palaa pääkojelautaan (Koti)"
          role="button"
          tabIndex={0}
        >
          <span style={{ fontSize: 22 }}>🏠</span>
          <span className="status-logo-text">Kotiäly</span>
        </div>

        <div className="status-divider status-hide-mobile" />

        {/* Single Status Indicator */}
        <div className="status-indicator" title={connTooltip}>
          <div className={`status-dot ${connStatusClass}`} />
          <span className="status-label status-hide-mobile">
            {connLabel}
          </span>
        </div>

        {/* Legionella Sterilization Active badge */}
        {isSterilizationActive && (
          <div
            className="badge"
            style={{
              background: 'rgba(236, 72, 153, 0.18)',
              border: '1px solid rgba(236, 72, 153, 0.45)',
              color: '#f472b6',
              fontWeight: 700,
              fontSize: 11,
              display: 'inline-flex',
              alignItems: 'center',
              gap: 5,
              boxShadow: '0 0 10px rgba(236, 72, 153, 0.25)',
            }}
            title={`Käyttöveden legionellatappo / sterilointiohjelma käynnissä${sterilizationTemp ? ` (Tavoite ${sterilizationTemp} °C)` : ''}`}
          >
            <span>🧼</span>
            <span>Sterilointi käynnissä {sterilizationTemp ? `(${sterilizationTemp}°C)` : ''}</span>
          </div>
        )}

        {/* Electricity Price (Now & Day Average) - Clickable to open Price Development Modal */}
        {priceCentsKWh !== null && (
          <div
            className={`badge ${onOpenPriceModal || onOpenApc ? 'status-badge-clickable' : ''}`}
            onClick={onOpenPriceModal || onOpenApc}
            role={onOpenPriceModal || onOpenApc ? 'button' : undefined}
            tabIndex={onOpenPriceModal || onOpenApc ? 0 : undefined}
            onKeyDown={(e) => {
              if ((onOpenPriceModal || onOpenApc) && (e.key === 'Enter' || e.key === ' ')) {
                e.preventDefault();
                if (onOpenPriceModal) onOpenPriceModal();
                else if (onOpenApc) onOpenApc();
              }
            }}
            style={{
              background: priceBg,
              border: `1px solid ${priceBorder}`,
              color: priceColor,
              fontSize: 12,
              fontWeight: 600,
              display: 'inline-flex',
              alignItems: 'center',
              gap: 5,
              padding: '4px 10px',
            }}
            title={`Sähkön pörssihinta nyt: ${priceCentsKWh.toFixed(2)} snt/kWh\nPäivän keskiarvo: ${avgPriceCentsKWh !== null ? avgPriceCentsKWh.toFixed(2) + ' snt/kWh' : '—'}\nMin: ${minPriceCentsKWh !== null ? minPriceCentsKWh.toFixed(2) + ' snt' : '—'} | Max: ${maxPriceCentsKWh !== null ? maxPriceCentsKWh.toFixed(2) + ' snt' : '—'}\n\n👉 Klikkaa avataksesi sähkön hinnankehitys- ja ennustemodaali`}
          >
            <span>⚡</span>
            <span>{priceCentsKWh.toFixed(1)} <span style={{ fontSize: 10, opacity: 0.85 }}>snt/kWh</span></span>
            {avgPriceCentsKWh !== null && (
              <span className="status-hide-mobile" style={{ fontSize: 11, fontWeight: 400, opacity: 0.85, marginLeft: 2 }}>
                (ka. {avgPriceCentsKWh.toFixed(1)} snt)
              </span>
            )}
          </div>
        )}

        {/* Victron Live Battery SoC & Power Pill */}
        {victron?.connected && victron.battery.soc !== null && (
          <div
            className={`badge ${onOpenVictron ? 'status-badge-clickable' : ''}`}
            onClick={() => onOpenVictron?.(victron.battery.soc)}
            role={onOpenVictron ? 'button' : undefined}
            tabIndex={onOpenVictron ? 0 : undefined}
            onKeyDown={(e) => {
              if (onOpenVictron && (e.key === 'Enter' || e.key === ' ')) {
                e.preventDefault();
                onOpenVictron(victron.battery.soc);
              }
            }}
            style={{
              background:
                victron.battery.state === 'charging'
                  ? 'rgba(34, 197, 94, 0.14)'
                  : victron.battery.state === 'discharging'
                  ? 'rgba(251, 146, 60, 0.14)'
                  : 'rgba(56, 189, 248, 0.12)',
              border:
                victron.battery.state === 'charging'
                  ? '1px solid rgba(34, 197, 94, 0.35)'
                  : victron.battery.state === 'discharging'
                  ? '1px solid rgba(251, 146, 60, 0.35)'
                  : '1px solid rgba(56, 189, 248, 0.3)',
              color:
                victron.battery.state === 'charging'
                  ? '#4ade80'
                  : victron.battery.state === 'discharging'
                  ? '#fb923c'
                  : '#38bdf8',
              fontSize: 11.5,
              fontWeight: 700,
              padding: '4px 9px',
            }}
            title={`Victron Akusto: ${victron.battery.soc.toFixed(1)}% (${victron.battery.remainingKwh ?? '—'}/${victron.battery.estimatedCapacityKwh ?? '—'} kWh)\nAkkuteho: ${victron.battery.power != null ? `${victron.battery.power > 0 ? '+' : ''}${victron.battery.power} W` : '—'}\nInvertteri: ${victron.inverter.productName || 'Victron'} (${victron.inverter.stateLabel})\n\n👉 Klikkaa avataksesi akun varaustason (SoC) trendi`}
          >
            <span>🔋</span>
            <span>{victron.battery.soc.toFixed(0)}%</span>
            {victron.battery.power !== null && Math.abs(victron.battery.power) >= 25 && (
              <span className="status-hide-sm" style={{ fontSize: 10.5, fontWeight: 600, opacity: 0.9 }}>
                {victron.battery.power > 0 ? '+' : ''}
                {(victron.battery.power / 1000).toFixed(1)} kW
              </span>
            )}
          </div>
        )}

        {/* Estimated Daily Consumption Demand - Clickable to open VILP Estimate Modal */}
        {estimatedDailyKwh !== null && (
          <div
            className={`badge status-hide-mobile ${onOpenVilpModal || onOpenTrends ? 'status-badge-clickable' : ''}`}
            onClick={onOpenVilpModal || onOpenTrends}
            role={onOpenVilpModal || onOpenTrends ? 'button' : undefined}
            tabIndex={onOpenVilpModal || onOpenTrends ? 0 : undefined}
            onKeyDown={(e) => {
              if ((onOpenVilpModal || onOpenTrends) && (e.key === 'Enter' || e.key === ' ')) {
                e.preventDefault();
                if (onOpenVilpModal) onOpenVilpModal();
                else if (onOpenTrends) onOpenTrends();
              }
            }}
            style={{
              background: 'rgba(167, 139, 250, 0.12)',
              border: '1px solid rgba(167, 139, 250, 0.28)',
              color: '#c4b5fd',
              fontSize: 11,
              fontWeight: 600,
              display: 'inline-flex',
              alignItems: 'center',
              gap: 5,
              padding: '4px 9px',
            }}
            title={`Laskennallinen VILP-sähkönkulutusarvio vuorokaudessa nykyisellä ulkolämpötilalla (${outsideTempNum !== null ? (outsideTempNum > 0 ? '+' : '') + outsideTempNum.toFixed(1) : '—'}°C${isConsensusUsed ? ' [433 MHz konsensus]' : ''}):\n• Lämmitys: ~${heatingKwh.toFixed(1)} kWh sähköä (~${(heatingKwh * 5.0).toFixed(0)} kWh lämpöä)\n• Lämmin käyttövesi: ~${dhwKwh.toFixed(1)} kWh sähköä (~${(dhwKwh * 3.5).toFixed(0)} kWh lämpöä)\n= VILP sähkönkulutus ~${estimatedDailyKwh} kWh/pv (vastaa ~${(heatingKwh * 5.0 + dhwKwh * 3.5).toFixed(0)} kWh lämpöenergiaa)\n\n👉 Klikkaa avataksesi VILP-kulutusarvion ja lämmöntarpeen kehityksen`}
          >
            <span>🔋</span>
            <span>VILP-arvio: ~{estimatedDailyKwh} <span style={{ fontSize: 10, opacity: 0.85 }}>kWh/pv</span></span>
          </div>
        )}

        {/* Role badge if viewer */}
        {role === 'viewer' && (
          <div
            className="badge"
            style={{
              background: 'rgba(56, 189, 248, 0.12)',
              color: '#38bdf8',
              border: '1px solid rgba(56, 189, 248, 0.3)',
              fontSize: 11,
              fontWeight: 600,
            }}
            title="Vain luku -käyttöoikeus (asetusten muokkaus estetty)"
          >
            👁️ Vain luku
          </div>
        )}

        {/* Outside temp (Primary: 433 MHz consensus median, Fallback: VILP) */}
        {outsideTempNum !== null && (
          <div
            className={`status-temp ${onOpenOutdoorModal ? 'status-temp-clickable' : ''}`}
            onClick={onOpenOutdoorModal}
            onKeyDown={(e) => {
              if (onOpenOutdoorModal && (e.key === 'Enter' || e.key === ' ')) {
                e.preventDefault();
                onOpenOutdoorModal();
              }
            }}
            role={onOpenOutdoorModal ? 'button' : undefined}
            tabIndex={onOpenOutdoorModal ? 0 : undefined}
            title={
              isConsensusUsed
                ? `Ulkolämpötila: ${outsideTempNum > 0 ? '+' : ''}${outsideTempNum.toFixed(1)} °C (433 MHz konsensus${sensorCount ? `, ${sensorCount} anturia` : ''}, mediaani)\nVILP: ${hpOutsideTemp !== null ? (hpOutsideTemp > 0 ? '+' : '') + hpOutsideTemp.toFixed(1) + ' °C' : '—'}\n\n👉 Klikkaa avataksesi ulkolämpötilan historia ja sääennuste`
                : (onOpenOutdoorModal ? 'Klikkaa avataksesi ulkolämpötilan historia ja sääennuste' : undefined)
            }
          >
            <span style={{ fontSize: 13, marginRight: 1 }}>{isConsensusUsed ? '🌲' : '🌤️'}</span>
            <span className="status-label status-hide-mobile">Ulkoilma</span>
            <span style={{ fontSize: 14, fontWeight: 600, color: 'var(--cool-primary)' }}>
              {outsideTempNum > 0 ? `+${outsideTempNum.toFixed(1)}` : outsideTempNum.toFixed(1)}°C
            </span>
            {isConsensusUsed && (
              <span
                className="status-hide-mobile"
                style={{
                  fontSize: 10,
                  fontWeight: 600,
                  padding: '1px 5px',
                  borderRadius: 6,
                  background: 'rgba(34, 197, 94, 0.15)',
                  color: '#4ade80',
                  border: '1px solid rgba(34, 197, 94, 0.25)',
                  marginLeft: 2,
                }}
                title={`433 MHz ulkoanturit (${sensorCount || '7'} kpl mediaani)`}
              >
                433 MHz
              </span>
            )}
          </div>
        )}

        {/* Error */}
        {hasError && (
          <div className="badge" style={{
            background: 'rgba(239,68,68,0.15)',
            color: '#ef4444',
            border: '1px solid rgba(239,68,68,0.3)',
          }}>
            ⚠ {error}
          </div>
        )}

        {/* Spacer */}
        <div style={{ flex: 1 }} />

        {/* Notification Bell Button */}
        {onOpenNotifications && (
          <button
            onClick={onOpenNotifications}
            className="btn btn-sm btn-ghost"
            title="Hälytykset ja ilmoitusasetukset"
            style={{
              padding: '4px 8px',
              fontSize: 14,
              display: 'inline-flex',
              alignItems: 'center',
              gap: 4,
              background: 'rgba(255,255,255,0.06)',
              borderRadius: 8,
              border: '1px solid rgba(255,255,255,0.1)',
              cursor: 'pointer',
              color: '#fff',
            }}
          >
            <span>🔔</span>
          </button>
        )}

        {/* Auth status & Logout */}
        {!isLocal && authenticated && onLogout && (
          <button
            onClick={onLogout}
            className="btn btn-sm btn-ghost"
            title={`Kirjaudu ulos (${username || (role === 'viewer' ? 'katsoja' : 'admin')})`}
            style={{ fontSize: 11, padding: '4px 8px', color: 'var(--text-muted)', flexShrink: 0 }}
          >
            <span>👤</span>
            <span className="status-hide-mobile"> {username || (role === 'viewer' ? 'katsoja' : 'admin')} · Kirjaudu ulos</span>
          </button>
        )}

        {/* Clock & tooltip */}
        <div
          className="status-meta status-hide-mobile"
          title={`Kello: ${new Date(now).toLocaleTimeString('fi-FI')} | Viimeisin päivitys: ${timeAgo(lastUpdate, now)}`}
        >
          <span style={{ fontSize: 12, color: 'var(--text-muted)', fontVariantNumeric: 'tabular-nums' }}>
            {new Date(now).toLocaleTimeString('fi-FI')}
          </span>
        </div>
      </div>
    </header>
  );
}


