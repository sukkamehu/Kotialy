import React, { useState } from 'react';

interface ShoppingItem {
  id: string;
  name: string;
  spec: string;
  qty: string;
  priceRange: string;
  source: string;
  category: 'paneelit' | 'victron' | 'asennus';
}

const SHOPPING_ITEMS: ShoppingItem[] = [
  {
    id: 'panels',
    name: 'Aurinkopaneelit (16× identtiset Full Black)',
    spec: '445–455 W N-type TOPCon, 108-kennoinen (Voc 38–40 V, esim. Jinko Tiger Neo, JA Solar DeepBlue 4.0, Longi Hi-MO X6, Aiko Neostar 2S). Koko ~1762 × 1134 × 30 mm.',
    qty: '16 kpl',
    priceRange: '1 150 – 1 350 €',
    source: 'Uudenmaan nouto (Tori / ylijäämälavat / tukku) tai EU-lava',
    category: 'paneelit',
  },
  {
    id: 'mppt1',
    name: 'Victron SmartSolar MPPT 250/70-Tr',
    spec: 'Ryhmä A: 10 paneelia (5S2P, 4,50 kWp). Ruuviliitinmalli (Tr). Max 70 A (~3,7 kW) @ 48 V.',
    qty: '1 kpl',
    priceRange: '~400 €',
    source: 'NKON.nl',
    category: 'victron',
  },
  {
    id: 'mppt2',
    name: 'Victron SmartSolar MPPT 150/45-Tr',
    spec: 'Ryhmä B: 6 paneelia (3S2P, 2,70 kWp). Ruuviliitinmalli (Tr). Max 45 A (~2,4 kW) @ 48 V.',
    qty: '1 kpl',
    priceRange: '~210 €',
    source: 'NKON.nl',
    category: 'victron',
  },
  {
    id: 'vedirect',
    name: 'Victron VE.Direct + VE.Direct→USB -kaapelit (MultiPlus-II GX)',
    spec: 'MultiPlus-II GX:ssä on 1× VE.Direct-portti → 1. MPPT siihen VE.Direct-kaapelilla (~18 €) ja 2. MPPT USB-porttiin VE.Direct→USB-kaapelilla (~28 €). Jos EM540 vie USB-portin, lisää tavallinen USB-hubi.',
    qty: '1 + 1 kpl',
    priceRange: '~45 – 55 €',
    source: 'NKON.nl',
    category: 'victron',
  },
  {
    id: 'megafuses',
    name: 'Akkusulakkeet 48 V kiskoon (MEGA 58 V / 70 V)',
    spec: '1× 80 A (250/70-Tr) + 1× 60 A (150/45-Tr) + sulakepidikkeet / Lynx-liitäntä.',
    qty: '2 kpl',
    priceRange: '~35 €',
    source: 'NKON.nl',
    category: 'victron',
  },
  {
    id: 'mounting',
    name: 'Mustat kattokiinnikkeet & alumiinikiskot (8 × 2)',
    spec: 'Mustat kiskot + kattotyypin kiinnikkeet + mustat pääty- ja välikiinnikkeet (kenttä 9,21 × 3,54 m).',
    qty: '1 setti',
    priceRange: '500 – 600 €',
    source: 'Kotimaa / Puola',
    category: 'asennus',
  },
  {
    id: 'dcprot',
    name: 'DC-suojat & kaapelit',
    spec: '6 mm² UV-aurinkokaapeli, 6 mm² maadoitus (PE), 2-piirinen DC-turvakytkin, 2× Type 2 DC-SPD, akkukaapelit 25 mm² & 16 mm².',
    qty: '1 setti',
    priceRange: '250 – 300 €',
    source: 'Sähkötarvikeliike',
    category: 'asennus',
  },
  {
    id: 'electrician',
    name: 'Sähköasentaja (DC-kytkentä & tarkastus)',
    spec: 'DC-turvakytkin, SPD, MPPT-liitännät ja käyttöönottopöytäkirja (~1–2 h). AC-pääkeskukseen ei kosketa!',
    qty: '1 keikka',
    priceRange: '250 – 400 €',
    source: 'Paikallinen urakoitsija',
    category: 'asennus',
  },
];

const CHECKED_STORAGE_KEY = 'kotialy_solar_plan_checked_v1';

export const SolarPlanPage: React.FC = () => {
  const [checked, setChecked] = useState<Record<string, boolean>>(() => {
    try {
      const raw = localStorage.getItem(CHECKED_STORAGE_KEY);
      return raw ? JSON.parse(raw) : {};
    } catch {
      return {};
    }
  });

  const toggleItem = (id: string) => {
    setChecked((prev) => {
      const next = { ...prev, [id]: !prev[id] };
      try {
        localStorage.setItem(CHECKED_STORAGE_KEY, JSON.stringify(next));
      } catch {
        // ignore
      }
      return next;
    });
  };

  const doneCount = SHOPPING_ITEMS.filter((i) => checked[i.id]).length;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      {/* KPI-yläpalkki */}
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(195px, 1fr))',
          gap: 12,
        }}
      >
        {[
          {
            icon: '☀️',
            label: 'Voimalan koko (8 × 2)',
            value: '7,20 kWp',
            sub: '16 × 450 W Full Black · 9,21 × 3,54 m',
            color: '#facc15',
          },
          {
            icon: '💶',
            label: 'Kokonaisbudjetti',
            value: '2 850 – 3 300 €',
            sub: 'Sis. MPPT × 2, kiskot, DC-suojat & sähkömies',
            color: '#38bdf8',
          },
          {
            icon: '⚡',
            label: 'Arvioitu vuosituotto',
            value: '5 800 – 7 200 kWh',
            sub: 'Max lataus 115 A (~6,1 kW) · ~500–650 €/v',
            color: '#4ade80',
          },
          {
            icon: '📈',
            label: 'Takaisinmaksuaika',
            value: '4,8 – 6,2 v',
            sub: 'Ei AC-töitä · myynti nykyisellä 16 A MultiPlusilla',
            color: '#c084fc',
          },
        ].map((k) => (
          <div
            key={k.label}
            className="card"
            style={{
              padding: '14px 16px',
              borderRadius: 14,
              background: 'rgba(15, 23, 42, 0.72)',
              border: '1px solid rgba(255, 255, 255, 0.08)',
            }}
          >
            <div style={{ fontSize: 11.5, color: 'var(--text-muted)', display: 'flex', alignItems: 'center', gap: 6 }}>
              <span>{k.icon}</span>
              <span>{k.label}</span>
            </div>
            <div style={{ fontSize: 21, fontWeight: 800, color: k.color, marginTop: 4 }}>{k.value}</div>
            <div style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 3 }}>{k.sub}</div>
          </div>
        ))}
      </div>

      {/* Kytkentäkaavio + 8x2 kattoasettelu */}
      <div
        className="card"
        style={{
          padding: '16px 18px',
          borderRadius: 16,
          background: 'rgba(15, 23, 42, 0.75)',
          border: '1px solid rgba(250, 204, 21, 0.25)',
        }}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8, marginBottom: 12 }}>
          <div>
            <div style={{ fontSize: 15, fontWeight: 700, color: '#facc15' }}>
              📐 Katon 8 × 2 asettelu & DC/AC-kytkentäkaavio
            </div>
            <div style={{ fontSize: 12, color: 'var(--text-muted)', marginTop: 2 }}>
              Paneelit kytketään MPPT-säätimiltä suoraan nykyiseen 48 V DC-kiskoon — AC-pääkeskukseen (#19) ei tarvita muutoksia.
            </div>
          </div>
          <span
            style={{
              fontSize: 11,
              fontWeight: 700,
              padding: '4px 10px',
              borderRadius: 999,
              background: 'rgba(74, 222, 128, 0.14)',
              border: '1px solid rgba(74, 222, 128, 0.35)',
              color: '#4ade80',
            }}
          >
            ✓ Ei stringisulakkeita · Ei AC-töitä
          </span>
        </div>

        <div style={{ overflowX: 'auto' }}>
          <svg
            viewBox="0 0 920 560"
            style={{ width: '100%', minWidth: 680, height: 'auto', display: 'block' }}
            role="img"
            aria-label="Aurinkovoimalan 8x2 kattoasettelu ja DC/AC kytkentäkaavio"
          >
            <defs>
              <marker id="arr-yellow" markerWidth="8" markerHeight="8" refX="7" refY="4" orient="auto">
                <path d="M0,0 L8,4 L0,8 Z" fill="#facc15" />
              </marker>
              <marker id="arr-cyan" markerWidth="8" markerHeight="8" refX="7" refY="4" orient="auto">
                <path d="M0,0 L8,4 L0,8 Z" fill="#38bdf8" />
              </marker>
              <marker id="arr-green" markerWidth="8" markerHeight="8" refX="7" refY="4" orient="auto">
                <path d="M0,0 L8,4 L0,8 Z" fill="#4ade80" />
              </marker>
              <marker id="arr-muted" markerWidth="8" markerHeight="8" refX="7" refY="4" orient="auto">
                <path d="M0,0 L8,4 L0,8 Z" fill="#94a3b8" />
              </marker>
            </defs>

            {/* KATTO-LAATIKKO */}
            <rect x="16" y="12" width="888" height="154" rx="14" fill="#0f172a" stroke="#facc15" strokeOpacity="0.45" strokeWidth="1.5" />
            <text x="32" y="34" fill="#facc15" fontSize="13" fontWeight="700">
              ☀️ KATTO — 16 × 450 W Full Black (8 × 2 pystyssä · ulkomitat 9,21 m × 3,54 m · ~360 kg)
            </text>

            {/* Ryhmä B: 3x2 = 6 paneelia (vasen reuna) */}
            <rect x="34" y="46" width="276" height="106" rx="10" fill="rgba(56, 189, 248, 0.08)" stroke="#38bdf8" strokeDasharray="5 3" strokeWidth="1.2" />
            <text x="44" y="62" fill="#7dd3fc" fontSize="11" fontWeight="700">Ryhmä B: 6 kpl (3S2P · 2,70 kWp · ~117 V / 28 A)</text>
            {[0, 1, 2].map((col) =>
              [0, 1].map((row) => (
                <g key={`b-${col}-${row}`}>
                  <rect
                    x={44 + col * 86}
                    y={70 + row * 38}
                    width="78"
                    height="32"
                    rx="4"
                    fill="#1e293b"
                    stroke="#38bdf8"
                    strokeWidth="1.2"
                  />
                  <text x={83 + col * 86} y={90 + row * 38} textAnchor="middle" fill="#bae6fd" fontSize="10" fontWeight="600">
                    B{row + 1}.{col + 1}
                  </text>
                </g>
              ))
            )}

            {/* Ryhmä A: 5x2 = 10 paneelia (oikea / aurinkoinen pääosa) */}
            <rect x="328" y="46" width="558" height="106" rx="10" fill="rgba(250, 204, 21, 0.08)" stroke="#facc15" strokeDasharray="5 3" strokeWidth="1.2" />
            <text x="340" y="62" fill="#fde047" fontSize="11" fontWeight="700">Ryhmä A: 10 kpl (5S2P · 4,50 kWp · ~165 V / 28 A)</text>
            {[0, 1, 2, 3, 4].map((col) =>
              [0, 1].map((row) => (
                <g key={`a-${col}-${row}`}>
                  <rect
                    x={340 + col * 107}
                    y={70 + row * 38}
                    width="98"
                    height="32"
                    rx="4"
                    fill="#1e293b"
                    stroke="#facc15"
                    strokeWidth="1.2"
                  />
                  <text x={389 + col * 107} y={90 + row * 38} textAnchor="middle" fill="#fef08a" fontSize="10" fontWeight="600">
                    A{row + 1}.{col + 1}
                  </text>
                </g>
              ))
            )}

            {/* Kaapelit katolta DC-suojille */}
            <line x1="172" y1="152" x2="172" y2="196" stroke="#38bdf8" strokeWidth="2.5" markerEnd="url(#arr-cyan)" />
            <text x="182" y="182" fill="#7dd3fc" fontSize="10.5">6 mm² PV (3S2P)</text>

            <line x1="606" y1="152" x2="606" y2="196" stroke="#facc15" strokeWidth="2.5" markerEnd="url(#arr-yellow)" />
            <text x="616" y="182" fill="#fde047" fontSize="10.5">6 mm² PV (5S2P)</text>

            {/* DC-SUOJAT */}
            <rect x="64" y="198" width="660" height="58" rx="11" fill="#1e293b" stroke="#fb923c" strokeWidth="1.5" />
            <text x="82" y="221" fill="#fdba74" fontSize="12.5" fontWeight="700">
              🛡️ 2-piirinen DC-turvakytkin + 2× Type 2 DC-SPD (ylijännitesuoja)
            </text>
            <text x="82" y="241" fill="#94a3b8" fontSize="11">
              Tekninen tila / pikkuvarasto · Suojaa salamaniskuilta ja katkaisee molemmat PV-piirit kerralla
            </text>

            {/* Maadoitus PE */}
            <line x1="724" y1="227" x2="778" y2="227" stroke="#4ade80" strokeDasharray="4 3" strokeWidth="2" markerEnd="url(#arr-green)" />
            <rect x="780" y="206" width="124" height="42" rx="9" fill="#0f172a" stroke="#4ade80" strokeWidth="1.2" />
            <text x="842" y="224" textAnchor="middle" fill="#4ade80" fontSize="11" fontWeight="700">⏚ Maadoitus PE</text>
            <text x="842" y="239" textAnchor="middle" fill="#94a3b8" fontSize="10">6–16 mm² kiskoon</text>

            {/* Suojilta MPPT:ille */}
            <line x1="210" y1="256" x2="210" y2="294" stroke="#38bdf8" strokeWidth="2.5" markerEnd="url(#arr-cyan)" />
            <line x1="560" y1="256" x2="560" y2="294" stroke="#facc15" strokeWidth="2.5" markerEnd="url(#arr-yellow)" />

            {/* MPPT-SÄÄTIMET */}
            <rect x="44" y="296" width="332" height="72" rx="12" fill="#0c4a6e" fillOpacity="0.45" stroke="#38bdf8" strokeWidth="1.6" />
            <text x="60" y="319" fill="#7dd3fc" fontSize="13" fontWeight="700">⚡ SmartSolar MPPT 150/45-Tr (~210 €)</text>
            <text x="60" y="338" fill="#cbd5e1" fontSize="11">Ryhmä B (6 kpl · 3S2P) · Max 45 A (~2,4 kW @ 48 V)</text>
            <text x="60" y="355" fill="#94a3b8" fontSize="10.5">Lähtö: 16 mm² kaapeli + 60 A MEGA-sulake</text>

            <rect x="396" y="296" width="332" height="72" rx="12" fill="#713f12" fillOpacity="0.35" stroke="#facc15" strokeWidth="1.6" />
            <text x="412" y="319" fill="#fde047" fontSize="13" fontWeight="700">⚡ SmartSolar MPPT 250/70-Tr (~400 €)</text>
            <text x="412" y="338" fill="#cbd5e1" fontSize="11">Ryhmä A (10 kpl · 5S2P) · Max 70 A (~3,7 kW @ 48 V)</text>
            <text x="412" y="355" fill="#94a3b8" fontSize="10.5">Lähtö: 25 mm² kaapeli + 80 A MEGA-sulake</text>

            {/* MultiPlus-II GX oikealla */}
            <rect x="742" y="296" width="162" height="72" rx="12" fill="#1e293b" stroke="#c084fc" strokeWidth="1.4" />
            <text x="823" y="318" textAnchor="middle" fill="#d8b4fe" fontSize="12" fontWeight="700">🧠 MultiPlus-II GX</text>
            <text x="823" y="336" textAnchor="middle" fill="#cbd5e1" fontSize="10">1× VE.Direct + 1× VE.Direct→USB</text>
            <text x="823" y="352" textAnchor="middle" fill="#94a3b8" fontSize="10">Sisäinen GX · DVCC + Kotiäly</text>
            <line x1="728" y1="332" x2="742" y2="332" stroke="#c084fc" strokeDasharray="3 3" strokeWidth="1.8" />

            {/* MPPT -> 48V DC-KISKO */}
            <line x1="210" y1="368" x2="210" y2="412" stroke="#38bdf8" strokeWidth="3" markerEnd="url(#arr-cyan)" />
            <text x="218" y="395" fill="#7dd3fc" fontSize="10.5">60 A MEGA</text>

            <line x1="560" y1="368" x2="560" y2="412" stroke="#facc15" strokeWidth="3" markerEnd="url(#arr-yellow)" />
            <text x="568" y="395" fill="#fde047" fontSize="10.5">80 A MEGA</text>

            {/* NYKYINEN 48 V DC-KISKO */}
            <rect x="30" y="414" width="874" height="44" rx="10" fill="rgba(74, 222, 128, 0.14)" stroke="#4ade80" strokeWidth="2" />
            <text x="467" y="441" textAnchor="middle" fill="#4ade80" fontSize="13.5" fontWeight="800">
              🔋 NYKYINEN 48 V DC-KISKOSTO (Pikkuvarasto) — Yhteislataus max 115 A (~6,1 kW DC)
            </text>

            {/* DC-KISKO <-> AKUT & MULTIPLUS */}
            <line x1="200" y1="458" x2="200" y2="492" stroke="#4ade80" strokeWidth="3" markerEnd="url(#arr-green)" />
            <rect x="44" y="494" width="312" height="54" rx="11" fill="#0f172a" stroke="#4ade80" strokeWidth="1.4" />
            <text x="200" y="516" textAnchor="middle" fill="#86efac" fontSize="12.5" fontWeight="700">
              🔋 Nykyinen 32,2 kWh LiFePO4 -akusto
            </text>
            <text x="200" y="534" textAnchor="middle" fill="#94a3b8" fontSize="10.5">
              Latautuu ensin (~97 % hyötysuhde) · DC-turvakytkin valmiina
            </text>

            <line x1="540" y1="458" x2="540" y2="492" stroke="#4ade80" strokeWidth="3" markerEnd="url(#arr-green)" />
            <rect x="380" y="494" width="524" height="54" rx="11" fill="#0f172a" stroke="#94a3b8" strokeWidth="1.4" />
            <text x="642" y="516" textAnchor="middle" fill="#e2e8f0" fontSize="12.5" fontWeight="700">
              🏠 NYKYINEN AC-PUOLI (EI MUUTOKSIA!)
            </text>
            <text x="642" y="534" textAnchor="middle" fill="#94a3b8" fontSize="10.5">
              MultiPlus-II 48/5000 → Pääkeskus #19 (25 A L1) → EM540 → 3×35 A → Verkkoon myynti (max 16 A / 3,7 kW)
            </text>
          </svg>
        </div>
      </div>

      {/* Interaktiivinen ostoslista */}
      <div
        className="card"
        style={{
          padding: '16px 18px',
          borderRadius: 16,
          background: 'rgba(15, 23, 42, 0.75)',
          border: '1px solid rgba(255, 255, 255, 0.08)',
        }}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8, marginBottom: 12 }}>
          <div>
            <div style={{ fontSize: 15, fontWeight: 700, color: 'var(--text-primary)' }}>
              🛒 Kevään ostoslista (klikkaa riviä merkitäksesi hankituksi)
            </div>
            <div style={{ fontSize: 12, color: 'var(--text-muted)', marginTop: 2 }}>
              Ruksit tallentuvat selaimeen. Kokonaishinta-arvio: <strong style={{ color: '#38bdf8' }}>~2 850 – 3 300 €</strong>.
            </div>
          </div>
          <span
            style={{
              fontSize: 12,
              fontWeight: 700,
              padding: '4px 11px',
              borderRadius: 999,
              background: doneCount === SHOPPING_ITEMS.length ? 'rgba(74, 222, 128, 0.2)' : 'rgba(56, 189, 248, 0.14)',
              border: doneCount === SHOPPING_ITEMS.length ? '1px solid rgba(74, 222, 128, 0.45)' : '1px solid rgba(56, 189, 248, 0.35)',
              color: doneCount === SHOPPING_ITEMS.length ? '#4ade80' : '#7dd3fc',
            }}
          >
            {doneCount} / {SHOPPING_ITEMS.length} hankittu
          </span>
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          {SHOPPING_ITEMS.map((item) => {
            const isDone = Boolean(checked[item.id]);
            return (
              <div
                key={item.id}
                onClick={() => toggleItem(item.id)}
                role="checkbox"
                aria-checked={isDone}
                tabIndex={0}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    toggleItem(item.id);
                  }
                }}
                style={{
                  display: 'grid',
                  gridTemplateColumns: '24px 1fr auto',
                  gap: 12,
                  alignItems: 'center',
                  padding: '10px 12px',
                  borderRadius: 11,
                  cursor: 'pointer',
                  background: isDone ? 'rgba(74, 222, 128, 0.08)' : 'rgba(30, 41, 59, 0.55)',
                  border: isDone ? '1px solid rgba(74, 222, 128, 0.32)' : '1px solid rgba(255, 255, 255, 0.06)',
                  opacity: isDone ? 0.72 : 1,
                }}
              >
                <div
                  style={{
                    width: 20,
                    height: 20,
                    borderRadius: 6,
                    border: isDone ? '2px solid #4ade80' : '2px solid #64748b',
                    background: isDone ? '#4ade80' : 'transparent',
                    color: '#0f172a',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    fontSize: 13,
                    fontWeight: 900,
                  }}
                >
                  {isDone ? '✓' : ''}
                </div>

                <div>
                  <div
                    style={{
                      fontSize: 13,
                      fontWeight: 700,
                      color: 'var(--text-primary)',
                      textDecoration: isDone ? 'line-through' : 'none',
                    }}
                  >
                    {item.name}{' '}
                    <span style={{ fontWeight: 600, color: '#94a3b8', fontSize: 11.5 }}>({item.qty})</span>
                  </div>
                  <div style={{ fontSize: 11.5, color: 'var(--text-muted)', marginTop: 2 }}>{item.spec}</div>
                  <div style={{ fontSize: 11, color: '#7dd3fc', marginTop: 2 }}>Mistä: {item.source}</div>
                </div>

                <div style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                  <div style={{ fontSize: 13.5, fontWeight: 700, color: '#facc15' }}>{item.priceRange}</div>
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* Sähköinen mitoitus + tarkistuslista */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(320px, 1fr))', gap: 14 }}>
        <div
          className="card"
          style={{
            padding: '15px 17px',
            borderRadius: 16,
            background: 'rgba(15, 23, 42, 0.75)',
            border: '1px solid rgba(255, 255, 255, 0.08)',
          }}
        >
          <div style={{ fontSize: 14, fontWeight: 700, color: 'var(--text-primary)', marginBottom: 10 }}>
            ⚡ Sähköinen mitoitus (16 × 450 W, 108-kennoinen)
          </div>
          <div style={{ overflowX: 'auto' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12 }}>
              <thead>
                <tr style={{ borderBottom: '1px solid rgba(255,255,255,0.1)', color: 'var(--text-muted)', textAlign: 'left' }}>
                  <th style={{ padding: '6px 6px' }}>Ryhmä</th>
                  <th style={{ padding: '6px 6px' }}>Kytkentä</th>
                  <th style={{ padding: '6px 6px' }}>Vmp</th>
                  <th style={{ padding: '6px 6px' }}>Voc (−25 °C)</th>
                  <th style={{ padding: '6px 6px' }}>Isc</th>
                </tr>
              </thead>
              <tbody>
                <tr style={{ borderBottom: '1px solid rgba(255,255,255,0.06)' }}>
                  <td style={{ padding: '7px 6px', fontWeight: 700, color: '#fde047' }}>A · 250/70-Tr</td>
                  <td style={{ padding: '7px 6px' }}>10 kpl (5S2P)</td>
                  <td style={{ padding: '7px 6px' }}>165 V</td>
                  <td style={{ padding: '7px 6px', color: '#4ade80', fontWeight: 700 }}>222 V / 250 V ✓</td>
                  <td style={{ padding: '7px 6px', color: '#4ade80' }}>28,4 / 35 A ✓</td>
                </tr>
                <tr style={{ borderBottom: '1px solid rgba(255,255,255,0.06)' }}>
                  <td style={{ padding: '7px 6px', fontWeight: 700, color: '#7dd3fc' }}>B · 150/45-Tr</td>
                  <td style={{ padding: '7px 6px' }}>6 kpl (3S2P)</td>
                  <td style={{ padding: '7px 6px' }}>99 V</td>
                  <td style={{ padding: '7px 6px', color: '#4ade80', fontWeight: 700 }}>133 V / 150 V ✓</td>
                  <td style={{ padding: '7px 6px', color: '#4ade80' }}>28,4 / 45 A ✓</td>
                </tr>
                <tr>
                  <td style={{ padding: '7px 6px', fontWeight: 700 }}>Yhteensä</td>
                  <td style={{ padding: '7px 6px', fontWeight: 700 }}>16 kpl (7,2 kWp)</td>
                  <td style={{ padding: '7px 6px' }}>—</td>
                  <td style={{ padding: '7px 6px' }}>115 A (~6,1 kW)</td>
                  <td style={{ padding: '7px 6px' }}>Ei sulakkeita</td>
                </tr>
              </tbody>
            </table>
          </div>
        </div>

        <div
          className="card"
          style={{
            padding: '15px 17px',
            borderRadius: 16,
            background: 'rgba(15, 23, 42, 0.75)',
            border: '1px solid rgba(255, 255, 255, 0.08)',
          }}
        >
          <div style={{ fontSize: 14, fontWeight: 700, color: 'var(--text-primary)', marginBottom: 10 }}>
            ⚠️ Tärkeät muistutukset tilaushetkeen
          </div>
          <ul style={{ margin: 0, paddingLeft: 18, fontSize: 12, color: 'var(--text-secondary)', lineHeight: 1.65 }}>
            <li>
              <strong style={{ color: '#fca5a5' }}>Tarkista Voc = 38–40 V (108-kennoinen):</strong> Älä osta 144-kennoisia (Voc ~52 V, esim. Trina Vertex S+) 5 sarjassa 250 V säätimelle!
            </li>
            <li>
              <strong style={{ color: '#fde047' }}>Valitse Tr-mallit (ruuviliittimet):</strong> Ei MC4-malleja (MC4 on rajattu 30 A/pari).
            </li>
            <li>
              <strong style={{ color: '#7dd3fc' }}>Tarkista katon vapaa tila:</strong> 8 × 2 pystyasennus vaatii <strong>9,21 m × 3,54 m</strong>. Ota Full Black -paneelit + mustat kiskot.
            </li>
            <li>
              <strong style={{ color: '#4ade80' }}>Kun akku on 100 % täynnä:</strong> MultiPlus-II GX aktivoi <em>Feed-in excess DC-coupled PV</em> → myy ylimäärän verkkoon (max 16 A / 3,7 kW). Miinustunneilla Kotiäly kuristaa myynnin 0 W:iin.
            </li>
          </ul>
        </div>
      </div>
    </div>
  );
};
