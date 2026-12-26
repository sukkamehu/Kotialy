import { useState, useEffect, useMemo } from 'react';
import { useTuya } from '../hooks/useTuya';
import { useNotifications } from '../hooks/useNotifications';
import { ConfirmModal } from './ConfirmModal';
import { apiFetch } from '../lib/api';
import type { SaunaSession } from '../types/tuya';
import {
  ResponsiveContainer,
  LineChart,
  Line,
  XAxis,
  YAxis,
  Tooltip,
  CartesianGrid,
} from 'recharts';

function toLocalDateString(d: Date = new Date()): string {
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

type SaunaHistoryPreset = '1h' | '2h' | 'today' | 'yesterday' | '2d' | '7d' | '14d' | '30d' | 'day';

interface SaunaCardProps {
  readOnly?: boolean;
}

export function SaunaCard({ readOnly = false }: SaunaCardProps) {
  const { sauna, setSaunaPower, scheduleSauna, cancelScheduledSauna, actionLoading, error } = useTuya();
  const { settings: notifSettings, updateSettings: updateNotifSettings } = useNotifications();
  const [selectedDuration, setSelectedDuration] = useState<number>(105);
  const [selectedDelay, setSelectedDelay] = useState<number>(0);
  const [showConfirmModal, setShowConfirmModal] = useState<boolean>(false);
  const [showHistory, setShowHistory] = useState<boolean>(false);
  const [showStats, setShowStats] = useState<boolean>(false);
  const [showNotifConfig, setShowNotifConfig] = useState<boolean>(false);
  const [sessionsList, setSessionsList] = useState<SaunaSession[]>([]);
  const [statsLoading, setStatsLoading] = useState<boolean>(false);
  const [historyPreset, setHistoryPreset] = useState<SaunaHistoryPreset>('today');
  const [selectedDate, setSelectedDate] = useState<string>(() => toLocalDateString(new Date()));
  const [historyData, setHistoryData] = useState<{ time: number; temperature?: number; humidity?: number }[]>([]);
  const [historyLoading, setHistoryLoading] = useState<boolean>(false);
  const [now, setNow] = useState<number>(Date.now());
  const [costEstimate, setCostEstimate] = useState<{
    estimatedKwh: number;
    avgBuyCents: number;
    estimatedCostEur: number;
  } | null>(null);

  useEffect(() => {
    let cancelled = false;
    apiFetch(`/api/sauna/estimate?duration=${selectedDuration}&delay=${selectedDelay}`)
      .then((r) => r.json())
      .then((j) => {
        if (!cancelled && j.ok) {
          setCostEstimate({
            estimatedKwh: j.estimatedKwh,
            avgBuyCents: j.avgBuyCents,
            estimatedCostEur: j.estimatedCostEur,
          });
        }
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [selectedDuration, selectedDelay]);

  const todayStr = toLocalDateString(new Date());

  const fetchSessions = () => {
    setStatsLoading(true);
    apiFetch('/api/sauna/sessions?limit=50')
      .then((res) => res.json())
      .then((json) => {
        if (json.ok && json.sessions) {
          const mapped = json.sessions.map((s: any) => ({
            id: s.id,
            startTime: s.start_time,
            endTime: s.end_time,
            durationMinutes: s.duration_minutes,
            energyKwh: s.energy_kwh,
            costEur: s.cost_eur,
            avgPriceCents: s.avg_price_cents,
            peakTemp: s.peak_temp,
            isLive: s.status === 'heating',
          }));
          setSessionsList(mapped);
        }
      })
      .catch((err) => console.error('Failed to fetch sauna sessions:', err))
      .finally(() => setStatsLoading(false));
  };

  useEffect(() => {
    if (showStats) {
      fetchSessions();
    }
  }, [showStats]);

  // Compute fromMs and toMs based on preset or selected date
  const { fromMs, toMs, dateLabel, isSingleDay } = useMemo(() => {
    const nowMs = Date.now();
    const [todayY, todayM, todayD] = todayStr.split('-').map(Number);

    if (historyPreset === '1h') {
      return { fromMs: nowMs - 1 * 3600 * 1000, toMs: nowMs, dateLabel: 'Viimeinen 1 h', isSingleDay: true };
    }
    if (historyPreset === '2h') {
      return { fromMs: nowMs - 2 * 3600 * 1000, toMs: nowMs, dateLabel: 'Viimeiset 2 h', isSingleDay: true };
    }
    if (historyPreset === 'today') {
      const from = new Date(todayY, todayM - 1, todayD, 0, 0, 0, 0).getTime();
      return { fromMs: from, toMs: nowMs, dateLabel: 'Tänään', isSingleDay: true };
    }
    if (historyPreset === 'yesterday') {
      const yDate = new Date();
      yDate.setDate(yDate.getDate() - 1);
      const yStr = toLocalDateString(yDate);
      const [y, m, d] = yStr.split('-').map(Number);
      const from = new Date(y, m - 1, d, 0, 0, 0, 0).getTime();
      const to = new Date(y, m - 1, d, 23, 59, 59, 999).getTime();
      const lbl = new Date(from).toLocaleDateString('fi-FI', { weekday: 'short', day: 'numeric', month: 'numeric' });
      return { fromMs: from, toMs: to, dateLabel: `Eilen (${lbl})`, isSingleDay: true };
    }
    if (historyPreset === '2d') {
      return { fromMs: nowMs - 2 * 24 * 3600 * 1000, toMs: nowMs, dateLabel: '2 päivää', isSingleDay: false };
    }
    if (historyPreset === '7d') {
      return { fromMs: nowMs - 7 * 24 * 3600 * 1000, toMs: nowMs, dateLabel: '7 päivää', isSingleDay: false };
    }
    if (historyPreset === '14d') {
      return { fromMs: nowMs - 14 * 24 * 3600 * 1000, toMs: nowMs, dateLabel: '14 päivää', isSingleDay: false };
    }
    if (historyPreset === '30d') {
      return { fromMs: nowMs - 30 * 24 * 3600 * 1000, toMs: nowMs, dateLabel: '30 päivää', isSingleDay: false };
    }

    // Single custom day mode
    const [y, m, d] = selectedDate.split('-').map(Number);
    const from = new Date(y, m - 1, d, 0, 0, 0, 0).getTime();
    const isSelectedToday = selectedDate === todayStr;
    const to = isSelectedToday ? nowMs : new Date(y, m - 1, d, 23, 59, 59, 999).getTime();
    const dayName = new Date(from).toLocaleDateString('fi-FI', { weekday: 'short', day: 'numeric', month: 'numeric' });
    return { fromMs: from, toMs: to, dateLabel: isSelectedToday ? `Tänään (${dayName})` : dayName, isSingleDay: true };
  }, [historyPreset, selectedDate, todayStr]);

  const handlePrevDay = () => {
    const base = (historyPreset === 'today' || historyPreset === '1h' || historyPreset === '2h') ? todayStr : historyPreset === 'yesterday' ? (() => {
      const y = new Date(); y.setDate(y.getDate() - 1); return toLocalDateString(y);
    })() : selectedDate;
    const [y, m, d] = base.split('-').map(Number);
    const dateObj = new Date(y, m - 1, d);
    dateObj.setDate(dateObj.getDate() - 1);
    const prevStr = toLocalDateString(dateObj);
    setSelectedDate(prevStr);
    setHistoryPreset('day');
  };

  const handleNextDay = () => {
    const base = historyPreset === 'yesterday' ? (() => {
      const y = new Date(); y.setDate(y.getDate() - 1); return toLocalDateString(y);
    })() : selectedDate;
    const [y, m, d] = base.split('-').map(Number);
    const dateObj = new Date(y, m - 1, d);
    dateObj.setDate(dateObj.getDate() + 1);
    const nextStr = toLocalDateString(dateObj);
    if (nextStr > todayStr) return;
    setSelectedDate(nextStr);
    setHistoryPreset(nextStr === todayStr ? 'today' : 'day');
  };

  const handleGoToday = () => {
    setSelectedDate(todayStr);
    setHistoryPreset('today');
  };

  // Fetch sauna temperature history with live polling
  useEffect(() => {
    if (!showHistory && !sauna?.isOn) return;
    let isMounted = true;

    const topics = 'tuya/sauna/temperature,tuya/sauna/humidity';

    const loadData = (showSpinner = false) => {
      if (showSpinner) setHistoryLoading(true);
      const isLiveRange = historyPreset === '1h' || historyPreset === '2h' || historyPreset === 'today' || (historyPreset === 'day' && selectedDate === todayStr);
      const effectiveToMs = isLiveRange ? Date.now() : toMs;
      const effectiveFromMs =
        historyPreset === '1h'
          ? effectiveToMs - 1 * 3600 * 1000
          : historyPreset === '2h'
          ? effectiveToMs - 2 * 3600 * 1000
          : fromMs;
      apiFetch(`/api/history/multi?topics=${encodeURIComponent(topics)}&from=${effectiveFromMs}&to=${effectiveToMs}`)
        .then((res) => res.json())
        .then((json) => {
          if (!isMounted) return;
          const dataMap = json.data || {};
          const tempRows = dataMap['tuya/sauna/temperature'] || [];
          const humidRows = dataMap['tuya/sauna/humidity'] || [];

          const timeMap = new Map<number, { temperature?: number; humidity?: number }>();

          for (const r of tempRows) {
            const t = Math.round(Number(r.recorded_at) / 60000) * 60000;
            const curr = timeMap.get(t) || {};
            curr.temperature = Number(r.value);
            timeMap.set(t, curr);
          }

          for (const r of humidRows) {
            const t = Math.round(Number(r.recorded_at) / 60000) * 60000;
            const curr = timeMap.get(t) || {};
            curr.humidity = Number(r.value);
            timeMap.set(t, curr);
          }

          const points = Array.from(timeMap.entries())
            .map(([time, vals]) => ({ time, ...vals }))
            .sort((a, b) => a.time - b.time);

          setHistoryData(points);
        })
        .catch((err) => console.error('Failed to load sauna history:', err))
        .finally(() => {
          if (isMounted && showSpinner) setHistoryLoading(false);
        });
    };

    loadData(true);

    // Auto-refresh every 10s when sauna is on or viewing live hour presets
    let pollTimer: any = null;
    if (showHistory && (sauna?.isOn || historyPreset === '1h' || historyPreset === '2h' || historyPreset === 'today')) {
      pollTimer = setInterval(() => loadData(false), 10000);
    }

    return () => {
      isMounted = false;
      if (pollTimer) clearInterval(pollTimer);
    };
  }, [showHistory, fromMs, toMs, sauna?.isOn, historyPreset]);

  // Realtime countdown ticker every second
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);

  const isOn = Boolean(sauna?.isOn);
  const isScheduled = !isOn && Boolean(sauna?.scheduledStartAt);
  const isDoorOpen = sauna?.doorOpen === true;
  const isDoorClosed = sauna?.doorOpen === false;
  const startBlockedByDoor = !isOn && selectedDelay === 0 && isDoorOpen;

  // Calculate live countdown for active heating
  let remainingMs = 0;
  let remainingText = '';
  let progressPercent = 0;
  let shutdownTimeString = '';

  if (isOn && sauna?.autoOffAt) {
    remainingMs = Math.max(0, sauna.autoOffAt - now);
    const totalDurationMs = (sauna.durationMinutes || 90) * 60 * 1000;
    progressPercent = Math.max(0, Math.min(100, (remainingMs / totalDurationMs) * 100));

    const totalSeconds = Math.ceil(remainingMs / 1000);
    const hours = Math.floor(totalSeconds / 3600);
    const minutes = Math.floor((totalSeconds % 3600) / 60);
    const seconds = totalSeconds % 60;

    if (hours > 0) {
      remainingText = `${hours}h ${minutes}min ${seconds}s`;
    } else if (minutes > 0) {
      remainingText = `${minutes}min ${seconds}s`;
    } else {
      remainingText = `${seconds}s`;
    }

    shutdownTimeString = new Date(sauna.autoOffAt).toLocaleTimeString('fi-FI', {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
  }

  // Calculate live countdown for scheduled start
  let scheduledDelayMs = 0;
  let scheduledDelayText = '';
  let scheduledStartTimeStr = '';
  let scheduledEndTimeStr = '';

  if (isScheduled && sauna?.scheduledStartAt) {
    scheduledDelayMs = Math.max(0, sauna.scheduledStartAt - now);
    const totalSecs = Math.ceil(scheduledDelayMs / 1000);
    const h = Math.floor(totalSecs / 3600);
    const m = Math.floor((totalSecs % 3600) / 60);
    const s = totalSecs % 60;

    if (totalSecs <= 0) {
      scheduledDelayText = 'Käynnistetään kiuas...';
    } else if (h > 0) {
      scheduledDelayText = `${h}h ${m}min ${s}s`;
    } else if (m > 0) {
      scheduledDelayText = `${m}min ${s}s`;
    } else {
      scheduledDelayText = `${s}s`;
    }

    scheduledStartTimeStr = new Date(sauna.scheduledStartAt).toLocaleTimeString('fi-FI', {
      hour: '2-digit',
      minute: '2-digit',
    });

    const endTimestamp = sauna.scheduledStartAt + ((sauna.scheduledDurationMinutes || 90) * 60 * 1000);
    scheduledEndTimeStr = new Date(endTimestamp).toLocaleTimeString('fi-FI', {
      hour: '2-digit',
      minute: '2-digit',
    });
  }

  const plannedStartTime = new Date(Date.now() + selectedDelay * 60000).toLocaleTimeString('fi-FI', {
    hour: '2-digit',
    minute: '2-digit',
  });

  const handleToggleClick = () => {
    if (readOnly || actionLoading) return;
    if (isOn) {
      setSaunaPower(false);
    } else {
      setShowConfirmModal(true);
    }
  };

  const confirmAction = async () => {
    setShowConfirmModal(false);
    if (selectedDelay > 0) {
      await scheduleSauna(selectedDelay, selectedDuration);
    } else {
      await setSaunaPower(true, selectedDuration);
    }
  };

  const formattedDuration = selectedDuration % 60 === 0
    ? `${selectedDuration / 60} h`
    : `${Math.floor(selectedDuration / 60)} h ${selectedDuration % 60} min`;

  return (
    <div
      className="card"
      style={{
        background: isOn
          ? 'linear-gradient(135deg, rgba(30, 18, 12, 0.95) 0%, rgba(45, 20, 10, 0.92) 100%)'
          : isScheduled
          ? 'linear-gradient(135deg, rgba(20, 24, 38, 0.95) 0%, rgba(30, 32, 50, 0.92) 100%)'
          : 'var(--card-bg, rgba(15, 23, 42, 0.75))',
        borderColor: isOn ? 'rgba(245, 158, 11, 0.5)' : isScheduled ? 'rgba(56, 189, 248, 0.4)' : 'var(--border)',
        boxShadow: isOn
          ? '0 0 35px rgba(245, 158, 11, 0.25), 0 8px 32px rgba(0, 0, 0, 0.6)'
          : isScheduled
          ? '0 0 25px rgba(56, 189, 248, 0.15), 0 8px 32px rgba(0, 0, 0, 0.5)'
          : 'var(--card-shadow, 0 4px 20px rgba(0, 0, 0, 0.3))',
        transition: 'all 0.3s cubic-bezier(0.4, 0, 0.2, 1)',
        position: 'relative',
        overflow: 'hidden',
      }}
    >
      {/* Background Heat Shimmer Accent when ON */}
      {isOn && (
        <div
          style={{
            position: 'absolute',
            top: -50,
            right: -50,
            width: 150,
            height: 150,
            borderRadius: '50%',
            background: 'radial-gradient(circle, rgba(239, 68, 68, 0.35) 0%, rgba(245, 158, 11, 0) 70%)',
            pointerEvents: 'none',
          }}
        />
      )}

      {/* Header */}
      <div className="card-header" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <span style={{ fontSize: 24 }}>🧖‍♂️</span>
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <span className="card-title" style={{ fontSize: 17, fontWeight: 700 }}>Sauna</span>
              {isOn ? (
                <span style={{
                  fontSize: 11,
                  fontWeight: 700,
                  padding: '2px 8px',
                  borderRadius: 12,
                  background: 'rgba(239, 68, 68, 0.2)',
                  color: '#f87171',
                  border: '1px solid rgba(239, 68, 68, 0.4)',
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 4,
                }}>
                  <span style={{ width: 6, height: 6, borderRadius: '50%', background: '#ef4444', boxShadow: '0 0 6px #ef4444' }} />
                  LÄMPIÄÄ
                </span>
              ) : isScheduled ? (
                <span style={{
                  fontSize: 11,
                  fontWeight: 700,
                  padding: '2px 8px',
                  borderRadius: 12,
                  background: 'rgba(56, 189, 248, 0.15)',
                  color: '#38bdf8',
                  border: '1px solid rgba(56, 189, 248, 0.35)',
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 4,
                }}>
                  <span>⏱️</span>
                  AJASTETTU KLO {scheduledStartTimeStr}
                </span>
              ) : (
                <span style={{
                  fontSize: 11,
                  fontWeight: 600,
                  padding: '2px 8px',
                  borderRadius: 12,
                  background: 'rgba(255, 255, 255, 0.05)',
                  color: 'var(--text-muted)',
                  border: '1px solid rgba(255, 255, 255, 0.1)',
                }}>
                  Pois päältä
                </span>
              )}
              {(isDoorOpen || isDoorClosed) && (
                <span
                  title={
                    isDoorOpen
                      ? 'Saunan ovi on auki — etäkäynnistys on estetty turvallisuussyistä'
                      : `Saunan ovi on kiinni${sauna?.doorBattery != null ? ` · Paristo ${sauna.doorBattery}%` : ''}`
                  }
                  style={{
                    fontSize: 11,
                    fontWeight: 700,
                    padding: '2px 8px',
                    borderRadius: 12,
                    background: isDoorOpen ? 'rgba(239, 68, 68, 0.18)' : 'rgba(34, 197, 94, 0.14)',
                    color: isDoorOpen ? '#f87171' : '#4ade80',
                    border: isDoorOpen ? '1px solid rgba(239, 68, 68, 0.45)' : '1px solid rgba(34, 197, 94, 0.35)',
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 4,
                  }}
                >
                  <span>🚪</span>
                  {isDoorOpen ? 'Ovi auki' : 'Ovi kiinni'}
                </span>
              )}
            </div>
            <div style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 2 }}>
              WiFi-ohjattu 3-vaiherele (SmartLife / Tuya)
            </div>
          </div>
        </div>

        {/* Safety Badge */}
        <div
          title="Saunassa on pakotettu 3 tunnin maksimiaika. Kiuas ei voi koskaan jäädä päälle yli 3 tunniksi."
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 6,
            padding: '4px 10px',
            borderRadius: 8,
            background: 'rgba(16, 185, 129, 0.12)',
            border: '1px solid rgba(16, 185, 129, 0.3)',
            fontSize: 11,
            color: '#34d399',
            fontWeight: 600,
          }}
        >
          <span>🛡️</span>
          <span>Max 3h varotoimi</span>
        </div>
      </div>

      <div className="card-body" style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
        {error && (
          <div style={{
            padding: '8px 12px',
            borderRadius: 8,
            background: 'rgba(239, 68, 68, 0.15)',
            border: '1px solid rgba(239, 68, 68, 0.3)',
            color: '#f87171',
            fontSize: 12,
          }}>
            ⚠️ {error}
          </div>
        )}

        {/* Temperature & Humidity Display */}
        <div style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(2, 1fr)',
          gap: 10,
          background: isOn ? 'rgba(0, 0, 0, 0.35)' : 'rgba(255, 255, 255, 0.02)',
          padding: '12px 16px',
          borderRadius: 12,
          border: '1px solid rgba(255, 255, 255, 0.08)',
        }}>
          <div>
            <div style={{ fontSize: 12, color: 'var(--text-muted)', display: 'flex', alignItems: 'center', gap: 4 }}>
              <span>🌡️</span> Saunan lämpötila
            </div>
            <div style={{ fontSize: 24, fontWeight: 800, color: isOn ? '#fb923c' : 'var(--text-primary)', marginTop: 2 }}>
              {sauna?.temperature != null ? `${sauna.temperature} °C` : '-- °C'}
            </div>
          </div>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: 6 }}>
            <div>
              <div style={{ fontSize: 12, color: 'var(--text-muted)', display: 'flex', alignItems: 'center', gap: 4 }}>
                <span>💧</span> Ilmankosteus
              </div>
              <div style={{ fontSize: 24, fontWeight: 800, color: '#38bdf8', marginTop: 2 }}>
                {sauna?.humidity != null ? `${sauna.humidity} %` : '-- %'}
              </div>
            </div>

            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
              <button
                type="button"
                onClick={() => {
                  setShowNotifConfig(!showNotifConfig);
                  if (!showNotifConfig) {
                    setShowHistory(false);
                    setShowStats(false);
                  }
                }}
                style={{
                  padding: '4px 8px',
                  borderRadius: 6,
                  border: showNotifConfig
                    ? '1px solid #38bdf8'
                    : notifSettings?.sauna_alerts_enabled === 'false'
                    ? '1px solid rgba(255, 255, 255, 0.1)'
                    : '1px solid rgba(56, 189, 248, 0.3)',
                  background: showNotifConfig
                    ? 'rgba(56, 189, 248, 0.2)'
                    : notifSettings?.sauna_alerts_enabled === 'false'
                    ? 'rgba(255, 255, 255, 0.04)'
                    : 'rgba(56, 189, 248, 0.1)',
                  color: notifSettings?.sauna_alerts_enabled === 'false' ? 'var(--text-muted)' : '#38bdf8',
                  fontSize: 11,
                  fontWeight: 600,
                  cursor: 'pointer',
                  display: 'flex',
                  alignItems: 'center',
                  gap: 4,
                  transition: 'all 0.15s ease',
                }}
                title="Saunan valmis push-ilmoitus"
              >
                <span>🔔</span>
                <span>{notifSettings?.sauna_alerts_enabled === 'false' ? 'Ilmoitus pois' : `${notifSettings?.sauna_target_temp || '40'} °C`}</span>
              </button>

              <button
                type="button"
                onClick={() => {
                  setShowStats(!showStats);
                  if (!showStats) {
                    setShowHistory(false);
                    setShowNotifConfig(false);
                  }
                }}
                style={{
                  padding: '4px 8px',
                  borderRadius: 6,
                  border: showStats ? '1px solid #eab308' : '1px solid rgba(255, 255, 255, 0.1)',
                  background: showStats ? 'rgba(234, 179, 8, 0.2)' : 'rgba(255, 255, 255, 0.04)',
                  color: showStats ? '#facc15' : 'var(--text-secondary)',
                  fontSize: 11,
                  fontWeight: 600,
                  cursor: 'pointer',
                  display: 'flex',
                  alignItems: 'center',
                  gap: 4,
                  transition: 'all 0.15s ease',
                }}
              >
                <span>⚡</span>
                <span>{showStats ? 'Sulje' : 'Kulutus'}</span>
              </button>

              <button
                type="button"
                onClick={() => {
                  setShowHistory(!showHistory);
                  if (!showHistory) {
                    setShowStats(false);
                    setShowNotifConfig(false);
                  }
                }}
                style={{
                  padding: '4px 8px',
                  borderRadius: 6,
                  border: showHistory ? '1px solid #f97316' : '1px solid rgba(255, 255, 255, 0.1)',
                  background: showHistory ? 'rgba(249, 115, 22, 0.2)' : 'rgba(255, 255, 255, 0.04)',
                  color: showHistory ? '#f97316' : 'var(--text-secondary)',
                  fontSize: 11,
                  fontWeight: 600,
                  cursor: 'pointer',
                  display: 'flex',
                  alignItems: 'center',
                  gap: 4,
                  transition: 'all 0.15s ease',
                }}
              >
                <span>📈</span>
                <span>{showHistory ? 'Sulje' : 'Käyrä'}</span>
              </button>
            </div>
          </div>
        </div>

        {/* Live Power, Voltage & Energy Telemetry from WiFi Relay */}
        <div style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(3, 1fr)',
          gap: 8,
          background: 'rgba(255, 255, 255, 0.03)',
          padding: '8px 12px',
          borderRadius: 10,
          border: '1px solid rgba(255, 255, 255, 0.06)',
          fontSize: 12,
        }}>
          <div>
            <div style={{ color: 'var(--text-muted)', fontSize: 11, display: 'flex', alignItems: 'center', gap: 4 }}>
              <span>⚡</span> Teho
            </div>
            <div style={{ fontWeight: 700, color: (sauna?.power || 0) > 50 ? '#fb923c' : 'var(--text-primary)', marginTop: 2 }}>
              {sauna?.power != null
                ? (sauna.power >= 1000 ? `${(sauna.power / 1000).toFixed(2)} kW` : `${sauna.power} W`)
                : '0 W'}
            </div>
          </div>
          <div>
            <div style={{ color: 'var(--text-muted)', fontSize: 11, display: 'flex', alignItems: 'center', gap: 4 }}>
              <span>🔌</span> Jännite
            </div>
            <div style={{ fontWeight: 700, color: 'var(--text-primary)', marginTop: 2 }}>
              {sauna?.voltage != null ? `${sauna.voltage} V` : '230 V'}
            </div>
          </div>
          <div>
            <div style={{ color: 'var(--text-muted)', fontSize: 11, display: 'flex', alignItems: 'center', gap: 4 }}>
              <span>📊</span> Mittari
            </div>
            <div style={{ fontWeight: 700, color: 'var(--text-primary)', marginTop: 2 }}>
              {sauna?.energy != null ? `${sauna.energy} kWh` : '-- kWh'}
            </div>
          </div>
        </div>

        {/* Sauna Notification Settings Box */}
        {showNotifConfig && (
          <div
            style={{
              background: 'rgba(0, 0, 0, 0.35)',
              border: '1px solid rgba(56, 189, 248, 0.3)',
              borderRadius: 12,
              padding: '12px 14px',
              display: 'flex',
              flexDirection: 'column',
              gap: 10,
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 13, fontWeight: 700, color: '#fff' }}>
                <span>🔔</span>
                <span>Sauna valmis -ilmoitus</span>
              </div>
              <button
                type="button"
                onClick={() => {
                  const current = notifSettings?.sauna_alerts_enabled || 'true';
                  updateNotifSettings({ sauna_alerts_enabled: current === 'true' ? 'false' : 'true' });
                }}
                style={{
                  padding: '3px 10px',
                  borderRadius: 6,
                  border: 'none',
                  fontSize: 11,
                  fontWeight: 700,
                  cursor: 'pointer',
                  background: notifSettings?.sauna_alerts_enabled !== 'false' ? 'rgba(16, 185, 129, 0.2)' : 'rgba(239, 68, 68, 0.2)',
                  color: notifSettings?.sauna_alerts_enabled !== 'false' ? '#34d399' : '#f87171',
                }}
              >
                {notifSettings?.sauna_alerts_enabled !== 'false' ? 'Päällä' : 'Pois päältä'}
              </button>
            </div>

            <div style={{ fontSize: 11, color: 'var(--text-muted)', lineHeight: 1.4 }}>
              Saat push-ilmoituksen puhelimeen heti, kun kiuas on lämmittänyt saunan valitsemaasi lämpötilaan.
            </div>

            {notifSettings?.sauna_alerts_enabled !== 'false' && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginTop: 4 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <span style={{ fontSize: 12, color: 'var(--text-secondary)' }}>Ilmoita lämpötilassa:</span>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    <button
                      type="button"
                      onClick={() => {
                        const curr = parseInt(notifSettings?.sauna_target_temp || '40', 10);
                        const next = Math.max(30, curr - 5);
                        updateNotifSettings({ sauna_target_temp: String(next) });
                      }}
                      style={{
                        background: 'rgba(255,255,255,0.08)',
                        border: '1px solid rgba(255,255,255,0.15)',
                        color: '#fff',
                        width: 26,
                        height: 26,
                        borderRadius: 6,
                        cursor: 'pointer',
                        fontWeight: 700,
                        fontSize: 13,
                      }}
                    >
                      -
                    </button>
                    <span style={{ fontSize: 14, fontWeight: 700, color: '#38bdf8', minWidth: 44, textAlign: 'center' }}>
                      {notifSettings?.sauna_target_temp || '40'} °C
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        const curr = parseInt(notifSettings?.sauna_target_temp || '40', 10);
                        const next = Math.min(90, curr + 5);
                        updateNotifSettings({ sauna_target_temp: String(next) });
                      }}
                      style={{
                        background: 'rgba(255,255,255,0.08)',
                        border: '1px solid rgba(255,255,255,0.15)',
                        color: '#fff',
                        width: 26,
                        height: 26,
                        borderRadius: 6,
                        cursor: 'pointer',
                        fontWeight: 700,
                        fontSize: 13,
                      }}
                    >
                      +
                    </button>
                  </div>
                </div>

                <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
                  {['35', '40', '45', '50', '55', '60', '70'].map((t) => {
                    const active = (notifSettings?.sauna_target_temp || '40') === t;
                    return (
                      <button
                        key={t}
                        type="button"
                        onClick={() => updateNotifSettings({ sauna_target_temp: t })}
                        style={{
                          padding: '3px 8px',
                          borderRadius: 6,
                          fontSize: 11,
                          fontWeight: active ? 700 : 500,
                          background: active ? '#0284c7' : 'rgba(255,255,255,0.06)',
                          color: active ? '#fff' : 'var(--text-secondary)',
                          border: active ? '1px solid #38bdf8' : '1px solid rgba(255,255,255,0.1)',
                          cursor: 'pointer',
                          transition: 'all 0.15s ease',
                        }}
                      >
                        {t} °C
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        )}

        {/* Sauna Temperature & Humidity Chart */}
        {showHistory && (() => {
          const temps = historyData.map((d) => d.temperature).filter((t): t is number => typeof t === 'number');
          const humids = historyData.map((d) => d.humidity).filter((h): h is number => typeof h === 'number');
          const minTemp = temps.length ? Math.min(...temps) : null;
          const maxTemp = temps.length ? Math.max(...temps) : null;
          const minHumid = humids.length ? Math.min(...humids) : null;
          const maxHumid = humids.length ? Math.max(...humids) : null;

          return (
            <div style={{
              background: 'rgba(0, 0, 0, 0.35)',
              border: '1px solid rgba(249, 115, 22, 0.25)',
              borderRadius: 12,
              padding: '14px 16px',
              display: 'flex',
              flexDirection: 'column',
              gap: 12,
            }}>
              {/* 1. Header & Presets */}
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
                <div style={{ fontSize: 13, fontWeight: 700, color: 'var(--text-primary)', display: 'flex', alignItems: 'center', gap: 6 }}>
                  <span>📈</span> Saunan lämpö- ja kosteuskäyrä
                </div>

                {/* Presets row */}
                <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
                  {[
                    { id: '1h', label: '1 h' },
                    { id: '2h', label: '2 h' },
                    { id: 'today', label: 'Tänään' },
                    { id: 'yesterday', label: 'Eilen' },
                    { id: '2d', label: '2 pv' },
                    { id: '7d', label: '7 pv' },
                    { id: '14d', label: '14 pv' },
                    { id: '30d', label: '30 pv' },
                  ].map((p) => {
                    const isActive = historyPreset === p.id;
                    return (
                      <button
                        key={p.id}
                        type="button"
                        onClick={() => setHistoryPreset(p.id as SaunaHistoryPreset)}
                        style={{
                          padding: '4px 9px',
                          borderRadius: 6,
                          fontSize: 11,
                          fontWeight: 600,
                          border: isActive ? '1px solid #f97316' : '1px solid rgba(255,255,255,0.08)',
                          background: isActive ? 'rgba(249, 115, 22, 0.25)' : 'rgba(255,255,255,0.03)',
                          color: isActive ? '#fb923c' : 'var(--text-secondary)',
                          cursor: 'pointer',
                          transition: 'all 0.15s ease',
                        }}
                      >
                        {p.label}
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* 2. Day Navigator Bar: [ ◀ Edellinen päivä ] [ 📅 Päivä / Kalenteri ] [ Seuraava päivä ▶ ] */}
              <div style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                background: 'rgba(255, 255, 255, 0.03)',
                padding: '6px 10px',
                borderRadius: 8,
                border: '1px solid rgba(255, 255, 255, 0.06)',
                flexWrap: 'wrap',
                gap: 8,
              }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                  <button
                    type="button"
                    onClick={handlePrevDay}
                    title="Edellinen päivä"
                    style={{
                      padding: '4px 10px',
                      borderRadius: 6,
                      fontSize: 11,
                      fontWeight: 600,
                      background: 'rgba(255, 255, 255, 0.05)',
                      border: '1px solid rgba(255, 255, 255, 0.1)',
                      color: 'var(--text-primary)',
                      cursor: 'pointer',
                      display: 'flex',
                      alignItems: 'center',
                      gap: 4,
                    }}
                  >
                    <span>◀</span>
                    <span>Edellinen</span>
                  </button>

                  <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    <input
                      type="date"
                      max={todayStr}
                      value={historyPreset === 'today' ? todayStr : historyPreset === 'yesterday' ? (() => {
                        const y = new Date(); y.setDate(y.getDate() - 1); return toLocalDateString(y);
                      })() : selectedDate}
                      onChange={(e) => {
                        if (e.target.value) {
                          setSelectedDate(e.target.value);
                          setHistoryPreset(e.target.value === todayStr ? 'today' : 'day');
                        }
                      }}
                      style={{
                        background: 'rgba(0,0,0,0.4)',
                        border: '1px solid rgba(255,255,255,0.15)',
                        borderRadius: 6,
                        color: '#fb923c',
                        padding: '3px 8px',
                        fontSize: 11,
                        fontWeight: 600,
                        fontFamily: 'inherit',
                        cursor: 'pointer',
                      }}
                    />

                    {historyPreset !== 'today' && selectedDate !== todayStr && (
                      <button
                        type="button"
                        onClick={handleGoToday}
                        style={{
                          padding: '3px 8px',
                          borderRadius: 6,
                          fontSize: 10,
                          background: 'rgba(249, 115, 22, 0.15)',
                          border: '1px solid rgba(249, 115, 22, 0.3)',
                          color: '#f97316',
                          cursor: 'pointer',
                          fontWeight: 600,
                        }}
                      >
                        ⟲ Tänään
                      </button>
                    )}
                  </div>

                  <button
                    type="button"
                    onClick={handleNextDay}
                    disabled={historyPreset === 'today' || selectedDate >= todayStr}
                    title="Seuraava päivä"
                    style={{
                      padding: '4px 10px',
                      borderRadius: 6,
                      fontSize: 11,
                      fontWeight: 600,
                      background: 'rgba(255, 255, 255, 0.05)',
                      border: '1px solid rgba(255, 255, 255, 0.1)',
                      color: (historyPreset === 'today' || selectedDate >= todayStr) ? 'var(--text-muted)' : 'var(--text-primary)',
                      cursor: (historyPreset === 'today' || selectedDate >= todayStr) ? 'not-allowed' : 'pointer',
                      opacity: (historyPreset === 'today' || selectedDate >= todayStr) ? 0.4 : 1,
                      display: 'flex',
                      alignItems: 'center',
                      gap: 4,
                    }}
                  >
                    <span>Seuraava</span>
                    <span>▶</span>
                  </button>
                </div>

                {/* Range & Min/Max Stat Badges */}
                <div style={{ display: 'flex', alignItems: 'center', gap: 10, fontSize: 11 }}>
                  <span style={{ color: 'var(--text-secondary)', fontWeight: 600 }}>
                    📅 {dateLabel}
                  </span>
                  {minTemp != null && maxTemp != null && (
                    <span style={{ color: '#fb923c', fontWeight: 700, background: 'rgba(251, 146, 60, 0.1)', padding: '2px 6px', borderRadius: 4, border: '1px solid rgba(251, 146, 60, 0.2)' }}>
                      🔥 {minTemp.toFixed(1)}° ... {maxTemp.toFixed(1)} °C
                    </span>
                  )}
                  {minHumid != null && maxHumid != null && (
                    <span style={{ color: '#38bdf8', fontWeight: 700, background: 'rgba(56, 189, 248, 0.1)', padding: '2px 6px', borderRadius: 4, border: '1px solid rgba(56, 189, 248, 0.2)' }}>
                      💧 {minHumid.toFixed(0)}% ... {maxHumid.toFixed(0)} %
                    </span>
                  )}
                </div>
              </div>

              {/* Chart Area */}
              {historyLoading ? (
                <div style={{ height: 200, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                  <span style={{ color: 'var(--text-muted)', fontSize: 12 }}>Ladataan saunan mittaushistoriaa...</span>
                </div>
              ) : historyData.length === 0 ? (
                <div style={{ height: 160, display: 'flex', alignItems: 'center', justifyContent: 'center', flexDirection: 'column', gap: 6 }}>
                  <span style={{ fontSize: 24 }}>📊</span>
                  <span style={{ color: 'var(--text-muted)', fontSize: 12 }}>Ei tallennettua mittaushistoriaa valitulle päivälle</span>
                </div>
              ) : (
                <div style={{ height: 220, width: '100%', marginTop: 2 }}>
                  <ResponsiveContainer width="100%" height="100%">
                    <LineChart data={historyData} margin={{ top: 10, right: 10, left: -20, bottom: 0 }}>
                      <CartesianGrid strokeDasharray="3 3" stroke="rgba(255,255,255,0.05)" />
                      <XAxis
                        dataKey="time"
                        type="number"
                        domain={['dataMin', 'dataMax']}
                        tickFormatter={(t) => {
                          const d = new Date(t);
                          if (!isSingleDay) {
                            const weekday = d.toLocaleDateString('fi-FI', { weekday: 'short' });
                            return `${weekday} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
                          }
                          return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
                        }}
                        stroke="rgba(255,255,255,0.3)"
                        fontSize={11}
                      />
                      <YAxis
                        yAxisId="temp"
                        domain={['auto', 'auto']}
                        unit="°C"
                        stroke="#fb923c"
                        fontSize={11}
                      />
                      <YAxis
                        yAxisId="humid"
                        orientation="right"
                        domain={[0, 100]}
                        unit="%"
                        stroke="#38bdf8"
                        fontSize={11}
                      />
                      <Tooltip
                        contentStyle={{
                          background: 'rgba(15,20,32,0.95)',
                          border: '1px solid rgba(255,255,255,0.1)',
                          borderRadius: 8,
                          fontSize: 12,
                        }}
                        labelFormatter={(t) => new Date(Number(t)).toLocaleString('fi-FI', {
                          weekday: 'short',
                          day: 'numeric',
                          month: 'numeric',
                          hour: '2-digit',
                          minute: '2-digit',
                        })}
                        formatter={(val: any, name: any) => [
                          typeof val === 'number' ? `${val.toFixed(1)} ${name === 'temperature' ? '°C' : '%'}` : val,
                          name === 'temperature' ? '🔥 Saunan lämpö' : '💧 Kosteus',
                        ]}
                      />
                      <Line
                        yAxisId="temp"
                        type="monotone"
                        dataKey="temperature"
                        name="temperature"
                        stroke="#fb923c"
                        strokeWidth={2.5}
                        dot={false}
                        isAnimationActive={false}
                      />
                      <Line
                        yAxisId="humid"
                        type="monotone"
                        dataKey="humidity"
                        name="humidity"
                        stroke="#38bdf8"
                        strokeWidth={1.5}
                        strokeDasharray="3 3"
                        dot={false}
                        isAnimationActive={false}
                      />
                    </LineChart>
                  </ResponsiveContainer>
                </div>
              )}
            </div>
          );
        })()}

        {/* Sauna Energy & Annual Statistics Panel */}
        {showStats && (
          <div style={{
            background: 'rgba(0, 0, 0, 0.4)',
            border: '1px solid rgba(245, 158, 11, 0.3)',
            borderRadius: 12,
            padding: '14px 16px',
            display: 'flex',
            flexDirection: 'column',
            gap: 14,
          }}>
            {/* Header */}
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <div style={{ fontSize: 13, fontWeight: 700, color: 'var(--text-primary)', display: 'flex', alignItems: 'center', gap: 6 }}>
                <span>⚡</span> Saunan energiankulutus & vuositilasto
              </div>
              <button
                type="button"
                onClick={fetchSessions}
                disabled={statsLoading}
                style={{
                  background: 'transparent',
                  border: 'none',
                  color: 'var(--text-muted)',
                  fontSize: 12,
                  cursor: 'pointer',
                  display: 'flex',
                  alignItems: 'center',
                  gap: 4,
                }}
              >
                <span>🔄</span> Päivitä
              </button>
            </div>

            {/* 4 Summary Cards */}
            <div style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(130px, 1fr))',
              gap: 8,
            }}>
              {/* Card 1: Count */}
              <div style={{
                background: 'rgba(255, 255, 255, 0.03)',
                border: '1px solid rgba(255, 255, 255, 0.06)',
                borderRadius: 8,
                padding: '10px 12px',
              }}>
                <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>🧖‍♂️ Saunomiset ({sauna?.yearlyStats?.year || new Date().getFullYear()})</div>
                <div style={{ fontSize: 20, fontWeight: 800, color: '#f59e0b', marginTop: 2 }}>
                  {sauna?.yearlyStats?.count ?? (sessionsList.length || 0)} <span style={{ fontSize: 12, fontWeight: 500, color: 'var(--text-secondary)' }}>krt</span>
                </div>
              </div>

              {/* Card 2: Total Energy */}
              <div style={{
                background: 'rgba(255, 255, 255, 0.03)',
                border: '1px solid rgba(255, 255, 255, 0.06)',
                borderRadius: 8,
                padding: '10px 12px',
              }}>
                <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>⚡ Kokonaisenergia</div>
                <div style={{ fontSize: 20, fontWeight: 800, color: '#fbbf24', marginTop: 2 }}>
                  {sauna?.yearlyStats?.totalKwh ?? (sessionsList.reduce((acc, s) => acc + s.energyKwh, 0).toFixed(1))} <span style={{ fontSize: 12, fontWeight: 500, color: 'var(--text-secondary)' }}>kWh</span>
                </div>
              </div>

              {/* Card 3: Total Cost */}
              <div style={{
                background: 'rgba(255, 255, 255, 0.03)',
                border: '1px solid rgba(255, 255, 255, 0.06)',
                borderRadius: 8,
                padding: '10px 12px',
              }}>
                <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>💶 Kokonaiskustannus</div>
                <div style={{ fontSize: 20, fontWeight: 800, color: '#34d399', marginTop: 2 }}>
                  {(sauna?.yearlyStats?.totalEur ?? sessionsList.reduce((acc, s) => acc + s.costEur, 0)).toFixed(2)} <span style={{ fontSize: 12, fontWeight: 500, color: 'var(--text-secondary)' }}>€</span>
                </div>
              </div>

              {/* Card 4: Avg per session */}
              <div style={{
                background: 'rgba(255, 255, 255, 0.03)',
                border: '1px solid rgba(255, 255, 255, 0.06)',
                borderRadius: 8,
                padding: '10px 12px',
              }}>
                <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>📊 Keskiarvo / kerta</div>
                <div style={{ fontSize: 14, fontWeight: 700, color: 'var(--text-primary)', marginTop: 4 }}>
                  {sauna?.yearlyStats?.avgKwhPerSession ?? 0} kWh <span style={{ fontSize: 10, color: 'var(--text-muted)' }}>·</span> {(sauna?.yearlyStats?.avgEurPerSession ?? 0).toFixed(2)} €
                </div>
                <div style={{ fontSize: 10, color: 'var(--text-muted)', marginTop: 2 }}>
                  kesto ~{sauna?.yearlyStats?.avgDurationMinutes ?? 0} min
                </div>
              </div>
            </div>

            {/* Sessions Table */}
            <div>
              <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--text-secondary)', marginBottom: 8 }}>
                Menneet saunomiskerrat (9 kW kiuas):
              </div>

              {statsLoading ? (
                <div style={{ textAlign: 'center', padding: '16px 0', fontSize: 12, color: 'var(--text-muted)' }}>
                  Ladataan saunahistoriaa...
                </div>
              ) : sessionsList.length === 0 ? (
                <div style={{ textAlign: 'center', padding: '16px 0', fontSize: 12, color: 'var(--text-muted)' }}>
                  Ei vielä tallennettuja saunomiskertoja.
                </div>
              ) : (
                <div style={{
                  maxHeight: 220,
                  overflowY: 'auto',
                  borderRadius: 8,
                  border: '1px solid rgba(255, 255, 255, 0.06)',
                  background: 'rgba(0, 0, 0, 0.25)',
                }}>
                  <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 11 }}>
                    <thead>
                      <tr style={{ borderBottom: '1px solid rgba(255, 255, 255, 0.1)', color: 'var(--text-muted)', textAlign: 'left' }}>
                        <th style={{ padding: '6px 10px' }}>Päivä & Klo</th>
                        <th style={{ padding: '6px 10px' }}>Kesto</th>
                        <th style={{ padding: '6px 10px' }}>Huippulämpö</th>
                        <th style={{ padding: '6px 10px' }}>Kulutus</th>
                        <th style={{ padding: '6px 10px', textAlign: 'right' }}>Kustannus</th>
                      </tr>
                    </thead>
                    <tbody>
                      {sessionsList.map((s, idx) => {
                        const d = new Date(s.startTime);
                        const dateStr = d.toLocaleDateString('fi-FI', { weekday: 'short', day: 'numeric', month: 'numeric' });
                        const timeStr = d.toLocaleTimeString('fi-FI', { hour: '2-digit', minute: '2-digit' });
                        return (
                          <tr
                            key={s.id || idx}
                            style={{
                              borderBottom: '1px solid rgba(255, 255, 255, 0.04)',
                              background: s.isLive ? 'rgba(245, 158, 11, 0.12)' : 'transparent',
                            }}
                          >
                            <td style={{ padding: '7px 10px', fontWeight: 600 }}>
                              {dateStr} klo {timeStr}
                              {s.isLive && (
                                <span style={{ marginLeft: 6, fontSize: 9, padding: '1px 5px', borderRadius: 4, background: '#ef4444', color: '#fff' }}>
                                  LIVE
                                </span>
                              )}
                            </td>
                            <td style={{ padding: '7px 10px', color: 'var(--text-secondary)' }}>
                              {s.durationMinutes} min
                            </td>
                            <td style={{ padding: '7px 10px', color: '#fb923c', fontWeight: 600 }}>
                              {s.peakTemp != null ? `${Math.round(s.peakTemp)} °C` : '--'}
                            </td>
                            <td style={{ padding: '7px 10px', fontWeight: 700, color: '#fbbf24' }}>
                              {s.energyKwh} kWh
                            </td>
                            <td style={{ padding: '7px 10px', textAlign: 'right', fontWeight: 700, color: '#34d399' }}>
                              {s.costEur.toFixed(2)} €
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>
        )}

        {/* Active Countdown & Auto-Off Section */}
        {isOn && (
          <div style={{
            background: 'rgba(245, 158, 11, 0.12)',
            border: '1px solid rgba(245, 158, 11, 0.3)',
            borderRadius: 12,
            padding: 14,
            display: 'flex',
            flexDirection: 'column',
            gap: 10,
          }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <span style={{ fontSize: 13, fontWeight: 600, color: '#fbbf24', display: 'flex', alignItems: 'center', gap: 6 }}>
                <span>⏱️</span> Aikaa jäljellä:
              </span>
              <strong style={{ fontSize: 16, color: '#fbbf24', fontFamily: 'monospace' }}>
                {remainingText || 'Päättymässä...'}
              </strong>
            </div>

            {/* Progress bar */}
            <div style={{
              width: '100%',
              height: 6,
              background: 'rgba(0, 0, 0, 0.4)',
              borderRadius: 3,
              overflow: 'hidden',
            }}>
              <div style={{
                width: `${progressPercent}%`,
                height: '100%',
                background: 'linear-gradient(90deg, #f59e0b, #ef4444)',
                transition: 'width 1s linear',
              }} />
            </div>

            <div style={{ fontSize: 11, color: 'var(--text-secondary)', display: 'flex', justifyContent: 'space-between', marginTop: 2 }}>
              <span>Automaattinen turvakatkaisu:</span>
              <strong>klo {shutdownTimeString || '--:--'}</strong>
            </div>

            {/* Live energy & cost during heating */}
            {sauna?.session && (
              <div style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                padding: '8px 12px',
                borderRadius: 8,
                background: 'rgba(0, 0, 0, 0.35)',
                border: '1px solid rgba(245, 158, 11, 0.25)',
                marginTop: 2,
                flexWrap: 'wrap',
                gap: 6,
              }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, color: '#fde68a' }}>
                  <span>⚡</span>
                  <span>Kertakulutus:</span>
                  <strong>{sauna.session.energyKwh} kWh</strong>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, color: '#6ee7b7' }}>
                  <span>💶</span>
                  <span>Kustannus:</span>
                  <strong>{sauna.session.costEur.toFixed(2)} €</strong>
                  {sauna.session.avgPriceCents != null && (
                    <span style={{ fontSize: 10, color: 'var(--text-muted)' }}>
                      ({sauna.session.avgPriceCents.toFixed(1)} c/kWh)
                    </span>
                  )}
                </div>
              </div>
            )}
          </div>
        )}

        {/* Scheduled Start Pending Box */}
        {isScheduled && (
          <div style={{
            background: 'rgba(56, 189, 248, 0.1)',
            border: '1px solid rgba(56, 189, 248, 0.3)',
            borderRadius: 12,
            padding: 14,
            display: 'flex',
            flexDirection: 'column',
            gap: 10,
          }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <span style={{ fontSize: 13, fontWeight: 600, color: '#38bdf8', display: 'flex', alignItems: 'center', gap: 6 }}>
                <span>⏳</span> Käynnistyy ajastetusti:
              </span>
              <strong style={{ fontSize: 16, color: '#38bdf8', fontFamily: 'monospace' }}>
                {scheduledDelayText || 'Käynnistyy...'}
              </strong>
            </div>

            <div style={{ fontSize: 12, color: 'var(--text-secondary)', lineHeight: 1.5 }}>
              Kiuas kytkeytyy automaattisesti päälle klo <strong>{scheduledStartTimeStr}</strong> ja lämpiää klo <strong>{scheduledEndTimeStr}</strong> asti ({((sauna?.scheduledDurationMinutes || 90) / 60).toString().replace('.', ',')} h).
            </div>

            {isDoorOpen && (
              <div style={{
                fontSize: 11.5,
                color: '#fca5a5',
                background: 'rgba(239, 68, 68, 0.14)',
                border: '1px solid rgba(239, 68, 68, 0.3)',
                borderRadius: 8,
                padding: '6px 10px',
              }}>
                🚪 Saunan ovi on auki — sulje ovi ennen käynnistysaikaa tai ajastettu käynnistys estetään.
              </div>
            )}

            {!readOnly && (
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8, marginTop: 4 }}>
                <button
                  type="button"
                  onClick={() => setSaunaPower(true, sauna?.scheduledDurationMinutes || selectedDuration)}
                  disabled={actionLoading || isDoorOpen}
                  title={isDoorOpen ? 'Sulje saunan ovi ennen käynnistystä' : undefined}
                  style={{
                    padding: '8px 12px',
                    borderRadius: 8,
                    fontSize: 12,
                    fontWeight: 700,
                    background: isDoorOpen
                      ? 'rgba(100, 116, 139, 0.25)'
                      : 'linear-gradient(135deg, #f59e0b 0%, #d97706 100%)',
                    border: isDoorOpen
                      ? '1px solid rgba(239, 68, 68, 0.35)'
                      : '1px solid rgba(245, 158, 11, 0.4)',
                    color: isDoorOpen ? '#fca5a5' : '#fff',
                    cursor: isDoorOpen ? 'not-allowed' : actionLoading ? 'wait' : 'pointer',
                  }}
                >
                  {isDoorOpen ? '🚪 Ovi auki' : '⚡ Käynnistä heti'}
                </button>
                <button
                  type="button"
                  onClick={cancelScheduledSauna}
                  disabled={actionLoading}
                  style={{
                    padding: '8px 12px',
                    borderRadius: 8,
                    fontSize: 12,
                    fontWeight: 600,
                    background: 'rgba(239, 68, 68, 0.15)',
                    border: '1px solid rgba(239, 68, 68, 0.35)',
                    color: '#f87171',
                    cursor: actionLoading ? 'wait' : 'pointer',
                  }}
                >
                  ❌ Peruuta ajastus
                </button>
              </div>
            )}
          </div>
        )}

        {/* Duration selector & Delay selector (only when OFF and not scheduled) */}
        {!isOn && !isScheduled && !readOnly && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            {/* 1. Heating Duration */}
            <div>
              <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginBottom: 6, fontWeight: 600 }}>
                1. Valitse lämmitysaika (max 3h):
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 6 }}>
                {[
                  { min: 60, label: '1 h' },
                  { min: 105, label: '1h 45m' },
                  { min: 120, label: '2 h' },
                  { min: 180, label: '3 h (Max)' },
                ].map(({ min, label }) => (
                  <button
                    key={min}
                    type="button"
                    onClick={() => setSelectedDuration(min)}
                    style={{
                      padding: '8px 6px',
                      borderRadius: 8,
                      fontSize: 12,
                      fontWeight: selectedDuration === min ? 700 : 500,
                      border: selectedDuration === min ? '1px solid #f59e0b' : '1px solid rgba(255, 255, 255, 0.1)',
                      background: selectedDuration === min ? 'rgba(245, 158, 11, 0.2)' : 'rgba(255, 255, 255, 0.03)',
                      color: selectedDuration === min ? '#fbbf24' : 'var(--text-secondary)',
                      cursor: 'pointer',
                      transition: 'all 0.15s ease',
                    }}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>

            {/* 2. Delay / Scheduled Start */}
            <div>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
                <span style={{ fontSize: 12, color: 'var(--text-secondary)', fontWeight: 600 }}>
                  2. Käynnistyksen ajastus:
                </span>
                {selectedDelay > 0 && (
                  <span style={{ fontSize: 11, color: '#38bdf8', fontWeight: 600 }}>
                    Käynnistyy klo {plannedStartTime}
                  </span>
                )}
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(5, 1fr)', gap: 6 }}>
                {[
                  { delay: 0, label: '⚡ Heti' },
                  { delay: 30, label: '+30 min' },
                  { delay: 60, label: '+1 h' },
                  { delay: 120, label: '+2 h' },
                  { delay: 180, label: '+3 h' },
                ].map(({ delay, label }) => (
                  <button
                    key={delay}
                    type="button"
                    onClick={() => setSelectedDelay(delay)}
                    style={{
                      padding: '8px 4px',
                      borderRadius: 8,
                      fontSize: 11,
                      fontWeight: selectedDelay === delay ? 700 : 500,
                      border: selectedDelay === delay ? '1px solid #38bdf8' : '1px solid rgba(255, 255, 255, 0.1)',
                      background: selectedDelay === delay ? 'rgba(56, 189, 248, 0.2)' : 'rgba(255, 255, 255, 0.03)',
                      color: selectedDelay === delay ? '#38bdf8' : 'var(--text-secondary)',
                      cursor: 'pointer',
                      transition: 'all 0.15s ease',
                    }}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>
          </div>
        )}

        {/* Estimated Session Cost Pill */}
        {!isOn && costEstimate && (
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 8,
              padding: '8px 12px',
              borderRadius: 10,
              background: 'rgba(250, 204, 21, 0.08)',
              border: '1px solid rgba(250, 204, 21, 0.25)',
              fontSize: 12,
              color: '#fde047',
            }}
          >
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              <span>💶</span>
              <span>
                Arvioitu saunakerran hinta ({formattedDuration}
                {selectedDelay > 0 ? `, klo ${plannedStartTime}` : ''}):
              </span>
            </span>
            <span style={{ fontWeight: 700, whiteSpace: 'nowrap' }}>
              ~{costEstimate.estimatedCostEur.toFixed(2)} €{' '}
              <span style={{ fontWeight: 400, color: 'var(--text-muted)', fontSize: 11 }}>
                ({costEstimate.estimatedKwh.toFixed(1)} kWh · {costEstimate.avgBuyCents.toFixed(1)} snt/kWh)
              </span>
            </span>
          </div>
        )}

        {/* Main Big Toggle Button */}
        {!readOnly && !isScheduled && (
          <button
            type="button"
            onClick={handleToggleClick}
            disabled={actionLoading || startBlockedByDoor}
            title={startBlockedByDoor ? 'Sulje saunan ovi ennen etäkäynnistystä' : undefined}
            style={{
              width: '100%',
              padding: '14px 20px',
              borderRadius: 12,
              border: startBlockedByDoor
                ? '1px solid rgba(239, 68, 68, 0.45)'
                : isOn
                ? '1px solid rgba(239, 68, 68, 0.5)'
                : selectedDelay > 0
                ? '1px solid rgba(56, 189, 248, 0.5)'
                : '1px solid rgba(245, 158, 11, 0.5)',
              background: startBlockedByDoor
                ? 'rgba(239, 68, 68, 0.16)'
                : isOn
                ? 'linear-gradient(135deg, #ef4444 0%, #dc2626 100%)'
                : selectedDelay > 0
                ? 'linear-gradient(135deg, #0284c7 0%, #0369a1 100%)'
                : 'linear-gradient(135deg, #f59e0b 0%, #d97706 100%)',
              color: startBlockedByDoor ? '#fca5a5' : '#fff',
              fontSize: 15,
              fontWeight: 700,
              cursor: actionLoading ? 'wait' : startBlockedByDoor ? 'not-allowed' : 'pointer',
              opacity: startBlockedByDoor ? 0.85 : 1,
              boxShadow: startBlockedByDoor
                ? 'none'
                : isOn
                ? '0 4px 20px rgba(239, 68, 68, 0.4)'
                : selectedDelay > 0
                ? '0 4px 20px rgba(2, 132, 199, 0.35)'
                : '0 4px 20px rgba(245, 158, 11, 0.35)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              gap: 8,
              transition: 'all 0.2s ease',
            }}
          >
            {actionLoading ? (
              <span>⏳ Käsitellään ohjauspyyntöä...</span>
            ) : startBlockedByDoor ? (
              <>
                <span>🚪</span>
                <span>OVI AUKI — SULJE SAUNAN OVI ENNEN KÄYNNISTYSTÄ</span>
              </>
            ) : isOn ? (
              <>
                <span>⏹️</span>
                <span>SAMMUTA KIUAS NYT</span>
              </>
            ) : selectedDelay > 0 ? (
              <>
                <span>⏱️</span>
                <span>AJASTA SAUNA PÄÄLLE (klo {plannedStartTime} · {formattedDuration} h)</span>
              </>
            ) : (
              <>
                <span>🔥</span>
                <span>KYTKE SAUNA PÄÄLLE ({formattedDuration} h)</span>
              </>
            )}
          </button>
        )}
      </div>

      {/* Confirmation Modal */}
      <ConfirmModal
        isOpen={showConfirmModal}
        title={selectedDelay > 0 ? 'Ajastetaanko sauna päälle?' : 'Kytketäänkö kiuas päälle?'}
        message={
          selectedDelay > 0
            ? `Olet ajastamassa saunan käynnistymään klo ${plannedStartTime} (${selectedDelay} min kuluttua) ajaksi ${formattedDuration} (${selectedDuration} min). Kiuas sammuu automaattisesti viimeistään klo ${new Date(Date.now() + (selectedDelay + selectedDuration) * 60000).toLocaleTimeString('fi-FI', { hour: '2-digit', minute: '2-digit' })}.`
            : `Olet kytkemässä saunan päälle heti ajaksi ${formattedDuration} (${selectedDuration} min). Kiuas sammuu automaattisesti viimeistään klo ${new Date(Date.now() + selectedDuration * 60000).toLocaleTimeString('fi-FI', { hour: '2-digit', minute: '2-digit' })}.`
        }
        confirmLabel={
          selectedDelay > 0
            ? `Kyllä, ajasta (klo ${plannedStartTime})`
            : `Kyllä, kytke päälle (${formattedDuration} h)`
        }
        cancelLabel="Peruuta"
        danger={false}
        pending={actionLoading}
        onConfirm={confirmAction}
        onCancel={() => setShowConfirmModal(false)}
      />
    </div>
  );
}

