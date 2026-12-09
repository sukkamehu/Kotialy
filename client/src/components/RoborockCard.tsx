import React, { useState, useEffect } from 'react';
import { useRoborock, type RoborockAutomationConfig } from '../hooks/useRoborock';

interface RoborockCardProps {
  readOnly?: boolean;
}

const WEEKDAYS = [
  { id: 1, label: 'Ma' },
  { id: 2, label: 'Ti' },
  { id: 3, label: 'Ke' },
  { id: 4, label: 'To' },
  { id: 5, label: 'Pe' },
  { id: 6, label: 'La' },
  { id: 0, label: 'Su' },
];

const FAN_MODES = [
  { level: 101, label: 'Hiljainen' },
  { level: 102, label: 'Tasapainoinen' },
  { level: 103, label: 'Turbo' },
  { level: 104, label: 'Max' },
  { level: 108, label: 'Max+' },
];

const WATER_MODES = [
  { level: 200, label: 'Ei moppausta' },
  { level: 201, label: 'Matala' },
  { level: 202, label: 'Keskitaso' },
  { level: 203, label: 'Korkea' },
];

export const RoborockCard: React.FC<RoborockCardProps> = ({ readOnly = false }) => {
  const {
    data,
    loading,
    busy,
    error,
    requestCode,
    verifyCode,
    logout,
    sendCommand,
    updateAutomation,
  } = useRoborock();

  // Onboarding login form
  const [email, setEmail] = useState('');
  const [code, setCode] = useState('');
  const [codeSent, setCodeSent] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);

  // Manual room selection
  const [selectedRooms, setSelectedRooms] = useState<number[]>([]);
  const [cleanRepeat, setCleanRepeat] = useState<number>(1);

  // Automation form draft
  const [autoDraft, setAutoDraft] = useState<RoborockAutomationConfig | null>(null);
  const [autoDirty, setAutoDirty] = useState(false);

  useEffect(() => {
    if (data?.automation && !autoDirty) {
      setAutoDraft(data.automation);
    }
  }, [data?.automation, autoDirty]);

  const handleRequestCode = async (e: React.FormEvent) => {
    e.preventDefault();
    setFeedback(null);
    const res = await requestCode(email);
    if (res.ok) {
      setCodeSent(true);
      setFeedback(`6-numeroinen vahvistuskoodi lähetetty osoitteeseen ${email}. Tarkista sähköpostisi (myös roskaposti).`);
    }
  };

  const handleVerifyCode = async (e: React.FormEvent) => {
    e.preventDefault();
    setFeedback(null);
    const res = await verifyCode(email, code);
    if (res.ok) {
      setCode('');
      setCodeSent(false);
      setFeedback('Roborock yhdistetty onnistuneesti!');
    }
  };

  const toggleRoom = (id: number) => {
    setSelectedRooms((prev) => (prev.includes(id) ? prev.filter((r) => r !== id) : [...prev, id]));
  };

  const updateDraft = (patch: Partial<RoborockAutomationConfig>) => {
    if (!autoDraft) return;
    setAutoDraft({ ...autoDraft, ...patch });
    setAutoDirty(true);
  };

  const handleSaveAutomation = async () => {
    if (!autoDraft) return;
    setFeedback(null);
    const res = await updateAutomation(autoDraft);
    if (res.ok) {
      setAutoDirty(false);
      setFeedback('Roborock-automaatioasetukset tallennettu.');
    }
  };

  if (loading && !data) {
    return (
      <div className="card">
        <div className="card-body" style={{ padding: 28, textAlign: 'center', color: 'var(--text-muted)' }}>
          Haetaan Roborock-imurin tilaa...
        </div>
      </div>
    );
  }

  const st = data?.status;
  const cons = data?.consumables;
  const rooms = data?.rooms || [];
  const battery = st?.battery ?? null;
  const batteryColor =
    battery == null ? 'var(--text-muted)' : battery >= 50 ? '#4ade80' : battery >= 20 ? '#fbbf24' : '#f87171';

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
      {/* Top Status & Connection Card */}
      <div className="card">
        <div className="card-header" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 10 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <span className="card-icon">🤖</span>
            <div>
              <span className="card-title">
                {data?.device?.name || 'Roborock Saros 20 Sonic'}
              </span>
              <div style={{ fontSize: 11.5, color: 'var(--text-muted)', marginTop: 2 }}>
                {data?.device?.model || 'Saros 20 Sonic'} · Lähiverkko {data?.localIp || '192.168.68.81'}
                {data?.device?.firmware ? ` · FW ${data.device.firmware}` : ''}
              </div>
            </div>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <span
              style={{
                fontSize: 11.5,
                fontWeight: 700,
                padding: '4px 10px',
                borderRadius: 999,
                background: !data?.bridgeOnline
                  ? 'rgba(239, 68, 68, 0.16)'
                  : data?.connected
                  ? 'rgba(34, 197, 94, 0.16)'
                  : 'rgba(245, 158, 11, 0.16)',
                color: !data?.bridgeOnline ? '#fca5a5' : data?.connected ? '#86efac' : '#fde68a',
                border: !data?.bridgeOnline
                  ? '1px solid rgba(239, 68, 68, 0.35)'
                  : data?.connected
                  ? '1px solid rgba(34, 197, 94, 0.35)'
                  : '1px solid rgba(245, 158, 11, 0.35)',
              }}
            >
              {!data?.bridgeOnline
                ? 'Silta käynnistyy...'
                : data?.connected
                ? '● Yhdistetty'
                : 'Kirjautuminen vaaditaan'}
            </span>

            {data?.authenticated && !readOnly && (
              <>
                <button
                  type="button"
                  className="btn btn-xs btn-secondary"
                  disabled={busy}
                  onClick={() => sendCommand('refresh')}
                >
                  🔄 Päivitä
                </button>
                <button
                  type="button"
                  className="btn btn-xs btn-secondary"
                  disabled={busy}
                  onClick={() => {
                    if (window.confirm('Katkaistaanko Roborock-tilin yhteys Kotiälystä?')) {
                      logout();
                    }
                  }}
                >
                  Kirjaudu ulos
                </button>
              </>
            )}
          </div>
        </div>

        <div className="card-body" style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
          {/* Feedback & Error Messages */}
          {(error || data?.error) && (
            <div
              style={{
                padding: '10px 14px',
                borderRadius: 10,
                background: 'rgba(239, 68, 68, 0.12)',
                border: '1px solid rgba(239, 68, 68, 0.35)',
                color: '#fca5a5',
                fontSize: 12.5,
              }}
            >
              ⚠️ {error || data?.error}
            </div>
          )}

          {feedback && (
            <div
              style={{
                padding: '10px 14px',
                borderRadius: 10,
                background: 'rgba(34, 197, 94, 0.12)',
                border: '1px solid rgba(34, 197, 94, 0.35)',
                color: '#86efac',
                fontSize: 12.5,
              }}
            >
              ✅ {feedback}
            </div>
          )}

          {/* Active Vacuum / Dock Alerts */}
          {(st?.errorFi || st?.dockErrorFi) && (
            <div
              style={{
                padding: '12px 14px',
                borderRadius: 12,
                background: 'rgba(245, 158, 11, 0.15)',
                border: '1px solid rgba(245, 158, 11, 0.45)',
                color: '#fde68a',
                fontSize: 13,
                fontWeight: 600,
              }}
            >
              🚨 {st.errorFi || st.dockErrorFi}
            </div>
          )}

          {/* NOT AUTHENTICATED: Email + 6-digit Code Onboarding */}
          {!data?.authenticated ? (
            <div
              style={{
                background: 'rgba(15, 23, 42, 0.6)',
                border: '1px solid rgba(56, 189, 248, 0.25)',
                borderRadius: 14,
                padding: 18,
                display: 'flex',
                flexDirection: 'column',
                gap: 14,
              }}
            >
              <div style={{ fontSize: 14, fontWeight: 700, color: 'var(--text-primary)' }}>
                🔐 Yhdistä Roborock-tili (kertakirjautuminen)
              </div>
              <div style={{ fontSize: 12.5, color: 'var(--text-secondary)', lineHeight: 1.55 }}>
                Syötä <strong>Roborock-sovelluksen sähköpostiosoite</strong>. Roborock lähettää sähköpostiisi
                6-numeroisen koodin, jolla Kotiäly hakee automaattisesti <strong>Saros 20 Sonic</strong> -imurin
                paikallisen salausavaimen ja huonekartan. Istunto tallennetaan vain palvelimen omaan Docker-levyyn.
              </div>

              <form onSubmit={handleRequestCode} style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
                <input
                  type="email"
                  required
                  disabled={readOnly || busy}
                  placeholder="roborock@sahkoposti.fi"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  style={{
                    flex: '1 1 240px',
                    padding: '10px 14px',
                    borderRadius: 10,
                    background: 'rgba(15, 23, 42, 0.85)',
                    border: '1px solid rgba(255, 255, 255, 0.15)',
                    color: '#fff',
                    fontSize: 13.5,
                  }}
                />
                <button
                  type="submit"
                  className="btn btn-primary"
                  disabled={readOnly || busy || !email.trim() || !data?.bridgeOnline}
                >
                  {busy ? 'Lähetetään...' : codeSent ? 'Lähetä koodi uudelleen' : '1. Lähetä 6-nro koodi'}
                </button>
              </form>

              {codeSent && (
                <form
                  onSubmit={handleVerifyCode}
                  style={{
                    display: 'flex',
                    gap: 10,
                    flexWrap: 'wrap',
                    paddingTop: 10,
                    borderTop: '1px solid rgba(255, 255, 255, 0.08)',
                  }}
                >
                  <input
                    type="text"
                    inputMode="numeric"
                    required
                    disabled={readOnly || busy}
                    placeholder="Syötä 6-numeroinen koodi"
                    value={code}
                    onChange={(e) => setCode(e.target.value)}
                    style={{
                      flex: '1 1 200px',
                      padding: '10px 14px',
                      borderRadius: 10,
                      background: 'rgba(15, 23, 42, 0.85)',
                      border: '1px solid rgba(56, 189, 248, 0.45)',
                      color: '#fff',
                      fontSize: 15,
                      letterSpacing: 3,
                      fontWeight: 700,
                    }}
                  />
                  <button
                    type="submit"
                    className="btn btn-primary"
                    disabled={readOnly || busy || code.trim().length < 4}
                    style={{ background: '#16a34a', borderColor: '#22c55e' }}
                  >
                    {busy ? 'Yhdistetään...' : '2. Vahvista ja yhdistä'}
                  </button>
                </form>
              )}
            </div>
          ) : (
            <>
              {/* KPI Metrics Grid */}
              <div className="metrics-grid metrics-grid-4">
                <div className="metric-box">
                  <span className="metric-label">Tila</span>
                  <span
                    className="metric-value"
                    style={{
                      fontSize: 15,
                      color: st?.inCleaning ? '#38bdf8' : st?.isDocked ? '#4ade80' : '#fbbf24',
                    }}
                  >
                    {st?.stateFi || 'Tuntematon'}
                  </span>
                </div>

                <div className="metric-box">
                  <span className="metric-label">Akku</span>
                  <span className="metric-value" style={{ color: batteryColor }}>
                    {battery != null ? `${battery} %` : '—'}
                  </span>
                </div>

                <div className="metric-box">
                  <span className="metric-label">Siivousala & Aika</span>
                  <span className="metric-value" style={{ fontSize: 15 }}>
                    {st?.cleanAreaM2 != null ? `${st.cleanAreaM2} m²` : '—'}
                    {st?.cleanTimeMin != null ? (
                      <span className="metric-unit"> · {st.cleanTimeMin} min</span>
                    ) : null}
                  </span>
                </div>

                <div className="metric-box">
                  <span className="metric-label">Automaatio</span>
                  <span
                    className="metric-value"
                    style={{
                      fontSize: 13.5,
                      color: data.automation.enabled ? '#4ade80' : 'var(--text-muted)',
                    }}
                  >
                    {data.automation.enabled ? `Päällä (${data.automation.time})` : 'Pois päältä'}
                  </span>
                </div>
              </div>

              {/* Primary Control Buttons */}
              {!readOnly && (
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                  {!st?.inCleaning ? (
                    <button
                      type="button"
                      className="btn btn-primary"
                      disabled={busy}
                      onClick={() => sendCommand('start')}
                      style={{ background: '#16a34a', borderColor: '#22c55e' }}
                    >
                      ▶ Siivoa koko koti
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="btn btn-primary"
                      disabled={busy}
                      onClick={() => sendCommand('pause')}
                      style={{ background: '#d97706', borderColor: '#f59e0b' }}
                    >
                      ⏸ Tauko
                    </button>
                  )}

                  <button
                    type="button"
                    className="btn btn-secondary"
                    disabled={busy}
                    onClick={() => sendCommand('home')}
                  >
                    🏠 Palaa telakkaan
                  </button>

                  <button
                    type="button"
                    className="btn btn-secondary"
                    disabled={busy}
                    onClick={() => sendCommand('empty_dustbin')}
                  >
                    💨 Tyhjennä pölysäiliö
                  </button>

                  <button
                    type="button"
                    className="btn btn-secondary"
                    disabled={busy}
                    onClick={() => sendCommand('wash_mop')}
                  >
                    🧽 Pese mopit
                  </button>

                  <button
                    type="button"
                    className="btn btn-secondary"
                    disabled={busy}
                    onClick={() => sendCommand('find')}
                  >
                    📍 Paikanna
                  </button>
                </div>
              )}

              {/* Room-by-room cleaning */}
              {rooms.length > 0 && (
                <div
                  style={{
                    background: 'rgba(255, 255, 255, 0.025)',
                    border: '1px solid rgba(255, 255, 255, 0.08)',
                    borderRadius: 12,
                    padding: 14,
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 10,
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
                    <span style={{ fontSize: 13, fontWeight: 700, color: 'var(--text-primary)' }}>
                      🗺️ Huonekohtainen siivous
                    </span>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                      <span style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>Kerrat:</span>
                      {[1, 2].map((r) => (
                        <button
                          key={r}
                          type="button"
                          onClick={() => setCleanRepeat(r)}
                          className={`btn btn-xs ${cleanRepeat === r ? 'btn-primary' : 'btn-secondary'}`}
                        >
                          {r}×
                        </button>
                      ))}
                    </div>
                  </div>

                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 7 }}>
                    {rooms.map((room) => {
                      const active = selectedRooms.includes(room.id);
                      return (
                        <button
                          key={room.id}
                          type="button"
                          disabled={readOnly || busy}
                          onClick={() => toggleRoom(room.id)}
                          style={{
                            padding: '6px 12px',
                            borderRadius: 999,
                            fontSize: 12,
                            fontWeight: active ? 700 : 500,
                            cursor: 'pointer',
                            border: active ? '1px solid #38bdf8' : '1px solid rgba(255, 255, 255, 0.12)',
                            background: active ? 'rgba(56, 189, 248, 0.2)' : 'rgba(255, 255, 255, 0.04)',
                            color: active ? '#7dd3fc' : 'var(--text-secondary)',
                          }}
                        >
                          {active ? '✓ ' : ''}
                          {room.name}
                        </button>
                      );
                    })}
                  </div>

                  {!readOnly && selectedRooms.length > 0 && (
                    <div style={{ display: 'flex', gap: 8 }}>
                      <button
                        type="button"
                        className="btn btn-sm btn-primary"
                        disabled={busy}
                        onClick={() => sendCommand('segment_clean', { segments: selectedRooms, repeat: cleanRepeat })}
                      >
                        🧹 Siivoa valitut ({selectedRooms.length} huonetta, {cleanRepeat}×)
                      </button>
                      <button
                        type="button"
                        className="btn btn-sm btn-secondary"
                        onClick={() => setSelectedRooms([])}
                      >
                        Tyhjennä valinta
                      </button>
                    </div>
                  )}
                </div>
              )}

              {/* Suction Power & Water Intensity */}
              {!readOnly && (
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: 12 }}>
                  <div
                    style={{
                      background: 'rgba(255, 255, 255, 0.025)',
                      border: '1px solid rgba(255, 255, 255, 0.08)',
                      borderRadius: 12,
                      padding: 12,
                    }}
                  >
                    <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--text-secondary)', marginBottom: 8 }}>
                      🌪️ Imuteho
                    </div>
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                      {FAN_MODES.map((m) => (
                        <button
                          key={m.level}
                          type="button"
                          disabled={busy}
                          onClick={() => sendCommand('set_fan_power', { level: m.level })}
                          className={`btn btn-xs ${st?.fanPower === m.level ? 'btn-primary' : 'btn-secondary'}`}
                        >
                          {m.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div
                    style={{
                      background: 'rgba(255, 255, 255, 0.025)',
                      border: '1px solid rgba(255, 255, 255, 0.08)',
                      borderRadius: 12,
                      padding: 12,
                    }}
                  >
                    <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--text-secondary)', marginBottom: 8 }}>
                      💧 Moppauksen vesimäärä
                    </div>
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                      {WATER_MODES.map((m) => (
                        <button
                          key={m.level}
                          type="button"
                          disabled={busy}
                          onClick={() => sendCommand('set_water_box', { level: m.level })}
                          className={`btn btn-xs ${st?.waterBoxMode === m.level ? 'btn-primary' : 'btn-secondary'}`}
                        >
                          {m.label}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>
              )}

              {/* Consumables */}
              {cons && (
                <div
                  style={{
                    background: 'rgba(255, 255, 255, 0.025)',
                    border: '1px solid rgba(255, 255, 255, 0.08)',
                    borderRadius: 12,
                    padding: 14,
                  }}
                >
                  <div style={{ fontSize: 12.5, fontWeight: 700, color: 'var(--text-primary)', marginBottom: 10 }}>
                    🔧 Huoltolaskurit (jäljellä)
                  </div>
                  <div className="metrics-grid metrics-grid-4">
                    {[
                      { label: 'Pääharja', pct: cons.mainBrushPct, h: cons.mainBrushLeftHours },
                      { label: 'Sivuharja', pct: cons.sideBrushPct, h: cons.sideBrushLeftHours },
                      { label: 'Suodatin', pct: cons.filterPct, h: cons.filterLeftHours },
                      { label: 'Anturit', pct: cons.sensorDirtyPct, h: cons.sensorDirtyLeftHours },
                    ].map((item) => {
                      const col =
                        item.pct == null ? 'var(--text-muted)' : item.pct < 20 ? '#f87171' : item.pct < 40 ? '#fbbf24' : '#4ade80';
                      return (
                        <div key={item.label} className="metric-box">
                          <span className="metric-label">{item.label}</span>
                          <span className="metric-value" style={{ fontSize: 15, color: col }}>
                            {item.pct != null ? `${item.pct} %` : '—'}
                            {item.h != null && <span className="metric-unit"> ({item.h} h)</span>}
                          </span>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      </div>

      {/* Smart Kotiäly Automation Card */}
      {autoDraft && (
        <div className="card">
          <div className="card-header" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 10 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
              <span className="card-icon">⚙️</span>
              <div>
                <span className="card-title">Älykäs siivousautomaatio (Kotiäly)</span>
                <div style={{ fontSize: 11.5, color: 'var(--text-muted)', marginTop: 2 }}>
                  {data?.automation?.lastStatusText || 'Ajasta siivous viikonpäivien, saunan ja pörssisähkön mukaan'}
                </div>
              </div>
            </div>

            <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: readOnly ? 'default' : 'pointer', fontSize: 13, fontWeight: 700 }}>
              <input
                type="checkbox"
                disabled={readOnly}
                checked={autoDraft.enabled}
                onChange={(e) => updateDraft({ enabled: e.target.checked })}
              />
              <span style={{ color: autoDraft.enabled ? '#4ade80' : 'var(--text-muted)' }}>
                {autoDraft.enabled ? 'Automaatio käytössä' : 'Pois päältä'}
              </span>
            </label>
          </div>

          <div className="card-body" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
            {/* Days & Time */}
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 14, alignItems: 'center' }}>
              <div>
                <div style={{ fontSize: 11.5, color: 'var(--text-muted)', marginBottom: 6 }}>Siivouspäivät</div>
                <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap' }}>
                  {WEEKDAYS.map((d) => {
                    const active = autoDraft.days.includes(d.id);
                    return (
                      <button
                        key={d.id}
                        type="button"
                        disabled={readOnly}
                        onClick={() => {
                          const nextDays = active
                            ? autoDraft.days.filter((x) => x !== d.id)
                            : [...autoDraft.days, d.id];
                          updateDraft({ days: nextDays });
                        }}
                        style={{
                          padding: '6px 10px',
                          borderRadius: 8,
                          fontSize: 12,
                          fontWeight: active ? 700 : 500,
                          cursor: readOnly ? 'default' : 'pointer',
                          border: active ? '1px solid #38bdf8' : '1px solid rgba(255, 255, 255, 0.12)',
                          background: active ? 'rgba(56, 189, 248, 0.2)' : 'rgba(255, 255, 255, 0.04)',
                          color: active ? '#7dd3fc' : 'var(--text-secondary)',
                        }}
                      >
                        {d.label}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div>
                <div style={{ fontSize: 11.5, color: 'var(--text-muted)', marginBottom: 6 }}>Kellonaika</div>
                <input
                  type="time"
                  disabled={readOnly}
                  value={autoDraft.time}
                  onChange={(e) => updateDraft({ time: e.target.value })}
                  style={{
                    padding: '6px 10px',
                    borderRadius: 8,
                    background: 'rgba(15, 23, 42, 0.85)',
                    border: '1px solid rgba(255, 255, 255, 0.15)',
                    color: '#fff',
                    fontSize: 13,
                  }}
                />
              </div>
            </div>

            {/* Optional room restriction for scheduled runs */}
            {rooms.length > 0 && (
              <div>
                <div style={{ fontSize: 11.5, color: 'var(--text-muted)', marginBottom: 6 }}>
                  Ajastetut huoneet (jätä tyhjäksi = koko koti)
                </div>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                  {rooms.map((r) => {
                    const active = autoDraft.roomIds.includes(r.id);
                    return (
                      <button
                        key={r.id}
                        type="button"
                        disabled={readOnly}
                        onClick={() => {
                          const nextIds = active
                            ? autoDraft.roomIds.filter((id) => id !== r.id)
                            : [...autoDraft.roomIds, r.id];
                          updateDraft({ roomIds: nextIds });
                        }}
                        style={{
                          padding: '5px 10px',
                          borderRadius: 999,
                          fontSize: 11.5,
                          fontWeight: active ? 700 : 500,
                          cursor: readOnly ? 'default' : 'pointer',
                          border: active ? '1px solid #4ade80' : '1px solid rgba(255, 255, 255, 0.12)',
                          background: active ? 'rgba(34, 197, 94, 0.18)' : 'rgba(255, 255, 255, 0.04)',
                          color: active ? '#86efac' : 'var(--text-secondary)',
                        }}
                      >
                        {active ? '✓ ' : ''}
                        {r.name}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Smart Conditions */}
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: 10 }}>
              <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12.5, color: 'var(--text-secondary)' }}>
                <input
                  type="checkbox"
                  disabled={readOnly}
                  checked={autoDraft.skipWhenSaunaOn}
                  onChange={(e) => updateDraft({ skipWhenSaunaOn: e.target.checked })}
                />
                🧖‍♂️ Lykkää siivousta jos sauna on päällä
              </label>

              <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12.5, color: 'var(--text-secondary)' }}>
                <input
                  type="checkbox"
                  disabled={readOnly}
                  checked={autoDraft.alertOnError}
                  onChange={(e) => updateDraft({ alertOnError: e.target.checked })}
                />
                🔔 Push-ilmoitus jumiutumisesta / vesisäiliöstä
              </label>

              <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12.5, color: 'var(--text-secondary)' }}>
                <input
                  type="checkbox"
                  disabled={readOnly}
                  checked={autoDraft.quietHoursEnabled}
                  onChange={(e) => updateDraft({ quietHoursEnabled: e.target.checked })}
                />
                🌙 Hiljaisuusaika ({autoDraft.quietStart}–{autoDraft.quietEnd})
              </label>

              <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12.5, color: 'var(--text-secondary)', flexWrap: 'wrap' }}>
                <label style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <input
                    type="checkbox"
                    disabled={readOnly}
                    checked={autoDraft.preferCheapSpot}
                    onChange={(e) => updateDraft({ preferCheapSpot: e.target.checked })}
                  />
                  ⚡ Odota halpaa sähköä ≤
                </label>
                <input
                  type="number"
                  min={1}
                  max={100}
                  step={1}
                  disabled={readOnly || !autoDraft.preferCheapSpot}
                  value={autoDraft.maxSpotCents}
                  onChange={(e) => updateDraft({ maxSpotCents: Number(e.target.value) })}
                  style={{
                    width: 58,
                    padding: '4px 6px',
                    borderRadius: 6,
                    background: 'rgba(15, 23, 42, 0.85)',
                    border: '1px solid rgba(255, 255, 255, 0.15)',
                    color: '#fff',
                    fontSize: 12.5,
                  }}
                />
                <span>snt/kWh</span>
              </div>
            </div>

            {!readOnly && (
              <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={busy || !autoDirty}
                  onClick={handleSaveAutomation}
                >
                  {busy ? 'Tallennetaan...' : '💾 Tallenna automaatio'}
                </button>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
