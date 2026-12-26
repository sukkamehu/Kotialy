import { useState, useEffect, useCallback } from 'react';
import { apiFetch } from '../lib/api';

interface ActivityItem {
  id: string;
  timestamp: number;
  category: 'vilp' | 'battery' | 'dhw' | 'sauna' | 'alert' | 'report';
  badge: string;
  title: string;
  body: string;
  priceCents: number | null;
  severity: 'info' | 'warning' | 'critical';
}

type FilterCat = 'all' | 'battery' | 'vilp' | 'sauna' | 'alert';

const CAT_META: Record<string, { icon: string; color: string; bg: string; label: string }> = {
  battery: { icon: '🔋', color: '#4ade80', bg: 'rgba(74, 222, 128, 0.14)', label: 'Akku' },
  vilp: { icon: '🔥', color: '#fbbf24', bg: 'rgba(251, 191, 36, 0.14)', label: 'VILP' },
  dhw: { icon: '🚿', color: '#38bdf8', bg: 'rgba(56, 189, 248, 0.14)', label: 'LKV' },
  sauna: { icon: '🧖', color: '#fb923c', bg: 'rgba(251, 146, 60, 0.14)', label: 'Sauna' },
  alert: { icon: '🛡️', color: '#f87171', bg: 'rgba(248, 113, 113, 0.14)', label: 'Vahti' },
  report: { icon: '📊', color: '#c084fc', bg: 'rgba(192, 132, 252, 0.14)', label: 'Raportti' },
};

function formatRelTime(ts: number): string {
  const diffMin = Math.max(0, Math.round((Date.now() - ts) / 60000));
  const d = new Date(ts);
  const timeStr = d.toLocaleTimeString('fi-FI', { hour: '2-digit', minute: '2-digit' });
  const today = new Date();
  const isToday =
    d.getDate() === today.getDate() &&
    d.getMonth() === today.getMonth() &&
    d.getFullYear() === today.getFullYear();

  if (diffMin < 2) return 'juuri nyt';
  if (diffMin < 60) return `${diffMin} min sitten (${timeStr})`;
  if (isToday) return `tänään ${timeStr}`;
  return `${d.getDate()}.${d.getMonth() + 1}. ${timeStr}`;
}

export function ActivityFeedCard() {
  const [items, setItems] = useState<ActivityItem[]>([]);
  const [filter, setFilter] = useState<FilterCat>('all');
  const [expanded, setExpanded] = useState(false);
  const [loading, setLoading] = useState(true);

  const loadFeed = useCallback(() => {
    apiFetch('/api/activity/feed?limit=40')
      .then((r) => r.json())
      .then((j) => {
        if (j.ok && Array.isArray(j.items)) {
          setItems(j.items);
        }
      })
      .catch(() => {})
      .finally(() => setLoading(false));
  }, []);

  useEffect(() => {
    loadFeed();
    const timer = setInterval(loadFeed, 60_000);
    return () => clearInterval(timer);
  }, [loadFeed]);

  const filtered = items.filter((it) => {
    if (filter === 'all') return true;
    if (filter === 'vilp') return it.category === 'vilp' || it.category === 'dhw';
    if (filter === 'alert') return it.category === 'alert' || it.category === 'report';
    return it.category === filter;
  });

  const visible = expanded ? filtered.slice(0, 25) : filtered.slice(0, 6);

  return (
    <div
      className="card"
      style={{
        marginTop: 18,
        padding: '18px 20px',
        borderRadius: 18,
        background: 'linear-gradient(165deg, rgba(19, 29, 51, 0.92) 0%, rgba(10, 15, 29, 0.96) 100%)',
        border: '1px solid rgba(56, 189, 248, 0.2)',
      }}
    >
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          flexWrap: 'wrap',
          gap: 10,
          marginBottom: 14,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <span style={{ fontSize: 20 }}>📜</span>
          <div>
            <h3 style={{ margin: 0, fontSize: 15, fontWeight: 700, color: 'var(--text-primary)' }}>
              Mitä Kotiäly teki viimeksi?
            </h3>
            <p style={{ margin: '2px 0 0 0', fontSize: 11.5, color: 'var(--text-muted)' }}>
              Yhtenäinen aikajana: akkuohjaus, VILP, sauna, yhteysvahti ja raportit
            </p>
          </div>
        </div>

        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          {(
            [
              ['all', 'Kaikki'],
              ['battery', '🔋 Akku'],
              ['vilp', '🔥 VILP'],
              ['sauna', '🧖 Sauna'],
              ['alert', '🛡️ Vahti'],
            ] as [FilterCat, string][]
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              onClick={() => setFilter(key)}
              style={{
                padding: '4px 10px',
                borderRadius: 8,
                fontSize: 11,
                fontWeight: filter === key ? 700 : 500,
                border:
                  filter === key
                    ? '1px solid rgba(56, 189, 248, 0.55)'
                    : '1px solid rgba(255, 255, 255, 0.09)',
                background:
                  filter === key ? 'rgba(56, 189, 248, 0.18)' : 'rgba(255, 255, 255, 0.03)',
                color: filter === key ? '#38bdf8' : 'var(--text-secondary)',
                cursor: 'pointer',
              }}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {loading ? (
        <div style={{ fontSize: 12, color: 'var(--text-muted)', padding: '12px 0' }}>
          Ladataan tapahtumia...
        </div>
      ) : visible.length === 0 ? (
        <div style={{ fontSize: 12, color: 'var(--text-muted)', padding: '12px 0' }}>
          Ei tapahtumia valitussa kategoriassa.
        </div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          {visible.map((it) => {
            const meta = CAT_META[it.category] || CAT_META.vilp;
            const isCrit = it.severity === 'critical';
            const isWarn = it.severity === 'warning';
            return (
              <div
                key={it.id}
                style={{
                  display: 'flex',
                  alignItems: 'flex-start',
                  gap: 10,
                  padding: '9px 12px',
                  borderRadius: 11,
                  background: isCrit
                    ? 'rgba(239, 68, 68, 0.12)'
                    : isWarn
                    ? 'rgba(245, 158, 11, 0.08)'
                    : 'rgba(255, 255, 255, 0.025)',
                  border: isCrit
                    ? '1px solid rgba(239, 68, 68, 0.35)'
                    : isWarn
                    ? '1px solid rgba(245, 158, 11, 0.25)'
                    : '1px solid rgba(255, 255, 255, 0.06)',
                }}
              >
                <span
                  style={{
                    fontSize: 15,
                    width: 28,
                    height: 28,
                    borderRadius: 8,
                    background: meta.bg,
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    flexShrink: 0,
                    marginTop: 1,
                  }}
                >
                  {meta.icon}
                </span>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'baseline',
                      gap: 8,
                      flexWrap: 'wrap',
                    }}
                  >
                    <span style={{ fontSize: 12.5, fontWeight: 700, color: 'var(--text-primary)' }}>
                      {it.title}
                    </span>
                    <span style={{ fontSize: 11, color: 'var(--text-muted)', whiteSpace: 'nowrap' }}>
                      {it.priceCents != null && (
                        <span style={{ color: '#facc15', fontWeight: 600, marginRight: 8 }}>
                          {it.priceCents.toFixed(1)} snt
                        </span>
                      )}
                      {formatRelTime(it.timestamp)}
                    </span>
                  </div>
                  {it.body && (
                    <div
                      style={{
                        fontSize: 11.5,
                        color: 'var(--text-secondary)',
                        marginTop: 2,
                        lineHeight: 1.4,
                      }}
                    >
                      {it.body}
                    </div>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {filtered.length > 6 && (
        <button
          type="button"
          onClick={() => setExpanded((e) => !e)}
          style={{
            marginTop: 10,
            width: '100%',
            padding: '7px 12px',
            borderRadius: 9,
            border: '1px solid rgba(255, 255, 255, 0.08)',
            background: 'rgba(255, 255, 255, 0.03)',
            color: 'var(--text-secondary)',
            fontSize: 11.5,
            fontWeight: 600,
            cursor: 'pointer',
          }}
        >
          {expanded ? 'Näytä vähemmän ▲' : `Näytä lisää tapahtumia (${Math.min(25, filtered.length)}) ▼`}
        </button>
      )}
    </div>
  );
}
