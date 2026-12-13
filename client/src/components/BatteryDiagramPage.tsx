import { useState } from 'react';
import { useVictron, useVictronOptimizer } from '../hooks/useVictron';

type DiagramMode = 'live' | 'night_charge' | 'day_discharge' | 'feed_in' | 'emergency_off';

interface ComponentDetail {
  id: string;
  title: string;
  code: string;
  category: string;
  icon: string;
  voltage: string;
  protection: string;
  cable: string;
  standards: string;
  description: string;
  specs: { label: string; value: string }[];
  installationNotes: string[];
}

function fmtW(w: number | null | undefined): string {
  if (w == null || !isFinite(w)) return '—';
  const abs = Math.abs(w);
  if (abs >= 1000) return `${w < 0 ? '-' : ''}${(abs / 1000).toFixed(2)} kW`;
  return `${Math.round(w)} W`;
}

export function BatteryDiagramPage() {
  const { status: victron } = useVictron();
  const { plan } = useVictronOptimizer();
  const [mode, setMode] = useState<DiagramMode>('live');
  const [selectedComponent, setSelectedComponent] = useState<string | null>('inverter');
  const [activeSubTab, setActiveSubTab] = useState<'diagram' | 'cables' | 'ems_strategy'>('diagram');

  // Derive live or simulated values for the schematic
  const batt = victron?.battery;
  const inv = victron?.inverter;
  const grid = victron?.grid;
  const sys = victron?.system;
  const ess = victron?.ess;

  const liveBattPower = batt?.power ?? 0; // >0 charging, <0 discharging
  const liveGridPower = grid?.power ?? 0; // >0 buying, <0 exporting
  const liveConsTotal = sys?.acConsumptionPower ?? 0;
  const liveL1Cons = sys?.acConsumptionL1 ?? 0;
  const liveL2Cons = sys?.acConsumptionL2 ?? 0;
  const liveL3Cons = sys?.acConsumptionL3 ?? 0;
  const liveSoc = batt?.soc ?? null;
  const isEmergencyLive = Boolean(plan?.emergencyLock?.active || inv?.modeCode === 4);

  const effectiveState = (() => {
    if (mode === 'emergency_off' || (mode === 'live' && isEmergencyLive)) return 'emergency_off';
    if (mode === 'night_charge') return 'charging';
    if (mode === 'day_discharge') return 'discharging';
    if (mode === 'feed_in') return 'feed_in';
    if (liveBattPower > 80) return 'charging';
    if (liveBattPower < -80) return liveGridPower < -150 ? 'feed_in' : 'discharging';
    return 'idle';
  })();

  const dispGridW =
    mode === 'live'
      ? liveGridPower
      : mode === 'night_charge'
      ? 5400
      : mode === 'day_discharge'
      ? 50
      : mode === 'feed_in'
      ? -2400
      : 1800;

  const dispBattW =
    mode === 'live'
      ? liveBattPower
      : mode === 'night_charge'
      ? 3300
      : mode === 'day_discharge'
      ? -2600
      : mode === 'feed_in'
      ? -3600
      : 0;

  const dispConsW =
    mode === 'live'
      ? liveConsTotal
      : mode === 'night_charge'
      ? 1800
      : mode === 'day_discharge'
      ? 2550
      : mode === 'feed_in'
      ? 1100
      : 1800;

  const dispSoc =
    mode === 'live'
      ? liveSoc != null
        ? `${Math.round(liveSoc)} %`
        : '—'
      : mode === 'night_charge'
      ? '45 → 95 %'
      : mode === 'day_discharge'
      ? '85 → 20 %'
      : mode === 'feed_in'
      ? '90 → 35 %'
      : 'OFF';

  const componentDetails: Record<string, ComponentDetail> = {
    grid: {
      id: 'grid',
      title: 'Valtakunnan Verkko & Pääkeskus (Herrfors)',
      code: 'PK / 3N~ 400V 3×35 A',
      category: 'Verkkoliityntä',
      icon: '🏛️',
      voltage: '400 V / 230 V AC (3-vaihe TN-C-S)',
      protection: '3 × 35 A gG Pääsulakkeet',
      cable: 'Liittymäkaapeli 3-vaihe',
      standards: 'SFS 6000, Caruna / Herrfors verkkoliityntäehdot',
      description:
        'Kiinteistön 3 × 35 A pääsähköliittymä (max 24,15 kW, 8,05 kW / vaihe). 3-vaiheinen netotus (tuntinetotus / 15 min) laskee L1 + L2 + L3 summan yhteen, joten L1-vaiheelle syötetty akkuteho kumoaa L2- ja L3-vaiheiden kulutuksen.',
      specs: [
        { label: 'Liittymäkoko', value: '3 × 35 A (max 24,15 kW)' },
        { label: 'Vaihekohtainen max', value: '8,05 kW (35 A / vaihe)' },
        { label: '1-vaihe vientiraja (Caruna)', value: 'Max 16 A (~3,68 kW) mittarilla' },
        { label: 'Live verkkomittari', value: fmtW(grid?.power) },
      ],
      installationNotes: [
        'Kotiäly valvoo 2 sekunnin välein L1-mittarivirtaa ja rajoittaa viennin max 15,5 A:iin (~3,56 kW) mittarilla (L1-kotikuorman päälle saa syöttää enemmän).',
        '3-vaihenetotuksella MultiPlus-II (L1) kattaa talon L2- ja L3-kuormat pitämällä 3-vaihesumman +50 W:ssa.',
      ],
    },
    grid_meter: {
      id: 'grid_meter',
      title: 'Victron 3-vaiheinen Verkkomittari',
      code: 'Grid Meter / Instance 30 (L1/L2/L3)',
      category: 'Mittaustekniikka',
      icon: '📊',
      voltage: '3 × 230 / 400 V AC',
      protection: 'Pääkeskuksen syötössä ennen kuormia',
      cable: 'RS485 / Ethernet → Venus OS',
      standards: 'MID-hyväksytty 3-vaiheinen energiamittari',
      description:
        'Mittaa reaaliaikaisesti kunkin vaiheen (L1, L2, L3) tehon, virran ja jännitteen ja syöttää tiedon Venus OS:n ESS-säätösilmukalle. Mahdollistaa tarkan 3-vaihenetotuksen ja 16 A L1-vientisuojan.',
      specs: [
        { label: 'L1 (MultiPlus-vaihe)', value: `${fmtW(grid?.l1?.power)} · ${grid?.l1?.current?.toFixed(1) ?? '—'} A · ${grid?.l1?.voltage?.toFixed(0) ?? '—'} V` },
        { label: 'L2-vaihe', value: `${fmtW(grid?.l2?.power)} · ${grid?.l2?.current?.toFixed(1) ?? '—'} A · ${grid?.l2?.voltage?.toFixed(0) ?? '—'} V` },
        { label: 'L3-vaihe', value: `${fmtW(grid?.l3?.power)} · ${grid?.l3?.current?.toFixed(1) ?? '—'} A · ${grid?.l3?.voltage?.toFixed(0) ?? '—'} V` },
        { label: 'Yhteensä (netto)', value: fmtW(grid?.power) },
      ],
      installationNotes: [
        'Kaikki L1/L2/L3-tehot, virrat ja talon vaihekohtaiset kulutukset tallentuvat Kotiälyn SQLite-historiaan 60 s välein.',
      ],
    },
    inverter: {
      id: 'inverter',
      title: 'Victron MultiPlus-II 48/5000/70-50',
      code: 'VE.Bus 275 / 1-vaihe L1 (48 V DC)',
      category: 'Invertteri / Laturi',
      icon: '⚡',
      voltage: 'AC 230 V (L1) ↔ DC 48 V (51,2 V nom.)',
      protection: '25 A sulake (L1) · AC-in raja 24 A',
      cable: 'AC L1: 25 A syöttö · DC: 50–70 mm² akkukiskoon',
      standards: 'VDE-AR-N 4105, EN 50549-1, CE',
      description:
        'Kaksisuuntainen 1-vaiheinen invertteri/laturi kytkettynä L1-vaiheeseen. Lataa akkua halvimmilla yötunneilla (State 9 Keep Charged, ~3,3–3,7 kW) ja purkaa kalliilla päivä-/iltatunneilla kattaen talon L1+L2+L3 nettokulutuksen jopa 4,0 kW teholla.',
      specs: [
        { label: 'Tila nyt', value: inv?.stateLabel || '—' },
        { label: 'AC-in virtaraja', value: `${inv?.currentLimitA ?? 24} A (25 A sulake)` },
        { label: 'Lataus / Purku max', value: `${plan?.config?.maxChargePowerW ?? 3700} W / ${plan?.config?.maxDischargePowerW ?? 4000} W` },
        { label: 'ESS-tila', value: ess?.hub4ModeLabel || 'ESS Optimoitu (ilman BatteryLife)' },
        { label: 'Hätäsammutus', value: 'Palo-/häkävaroittimesta Mode 4 (OFF) välittömästi' },
      ],
      installationNotes: [
        'Latauksessa käytetään BatteryLife State 9 (Keep Charged) → latautuu tasaisesti tasan 95 % / 100 % asti ilman 4–5 % hystereesipysähdystä.',
        'Purussa PreventFeedback = 0 + AcPowerSetPoint = +50 W sallii L1-vaiheen netottaa L2- ja L3-kuormat nollaan.',
      ],
    },
    battery: {
      id: 'battery',
      title: '2× 16S LiFePO4 -akkusto (32,2 kWh)',
      code: 'BAT / 51,2 V · 628 Ah · UP16S01900012542',
      category: 'Energiavarasto',
      icon: '🔋',
      voltage: '51,2 V DC nimellisjännite (16S LiFePO4)',
      protection: 'DC-pääsulake & BMS ylivirta-/lämpösuoja',
      cable: '50–70 mm² kaksoiseristetty DC-kaapeli + CAN-väylä',
      standards: 'UN38.3, IEC 62619, LiFePO4',
      description:
        'Kaksi rinnankytkettyä 16S LiFePO4 -akkumoduulia (yht. 628 Ah / 32,2 kWh). Turvallinen LFP-kemia, pitkä syklikesto (~6000 sykliä). Arkitavoite 10–95 % (~27,4 kWh) ja automaattinen 100 % BMS-balansointi 14 päivän välein.',
      specs: [
        { label: 'Varaustaso (SoC)', value: liveSoc != null ? `${liveSoc.toFixed(1)} %` : '—' },
        { label: 'Live teho / virta', value: `${fmtW(batt?.power)} · ${batt?.current?.toFixed(1) ?? '—'} A` },
        { label: 'Jännite / Lämpö', value: `${batt?.voltage?.toFixed(2) ?? '—'} V · ${batt?.temperature?.toFixed(1) ?? '—'} °C` },
        { label: 'Kennoero (delta)', value: batt?.cellDeltaMv != null ? `${batt.cellDeltaMv} mV` : '—' },
        { label: 'Kapasiteetti / SoH', value: `${batt?.installedCapacityAh ?? 628} Ah (32,2 kWh) · SoH ${batt?.soh ?? 100} %` },
      ],
      installationNotes: [
        'Kotiäly estää latauksen automaattisesti, jos akun lämpötila laskee alle +2 °C (LiFePO4 kylmäsuoja).',
        'Automaattinen 100 % BMS-kalibrointi ajetaan 14 päivän välein halvimpaan yötuntiin.',
      ],
    },
    venus_kotialy: {
      id: 'venus_kotialy',
      title: 'Victron Venus OS & Kotiäly ESS-optimoija',
      code: '192.168.68.84 (MQTTS) ↔ Kotiäly Bellman DP',
      category: 'Älyohjaus & Valvonta',
      icon: '🤖',
      voltage: 'Paikallinen MQTTS (portti 8883) + VRM Cloud',
      protection: 'Palo-/häkävaroittimien hätäsammutuslukko + 16 A L1-suoja',
      cable: 'LAN Ethernet + CAN-bus (BMS) + VE.Bus (MultiPlus)',
      standards: 'MQTTS TLS, Nord Pool FI 15 min, VRM ML + MET',
      description:
        'Kotiäly laskee 60 s välein globaalisti optimaalisen 24–48 h lataus-/purkusuunnitelman (Bellman DP) Nord Poolin 15 min hinnoilla, Herrforsin yö-/päiväsiirrolla ja VRM/MET-kuormaennusteella.',
      specs: [
        { label: 'Optimoijan tila', value: plan?.execution?.state || '—' },
        { label: 'Nykytunnin päätös', value: plan?.currentDirective?.actionLabel || '—' },
        { label: 'Purun min. pörssiraja', value: `${plan?.config?.minDischargeSpotCents ?? 5.5} snt/kWh (sis. ALV)` },
        { label: 'Kulumiskustannus / RTE', value: `${plan?.config?.batteryWearCentsKwh ?? 1.2} snt/kWh · ${Math.round((plan?.config?.roundTripEfficiency ?? 0.85) * 100)} %` },
      ],
      installationNotes: [
        'Tuya-palo-/häkävaroittimet (Akkuhuone & Tekninen) valvotaan 30 s välein: hälytys sammuttaa heti MultiPlus-II:n (Mode 4 OFF) ja Saunan.',
        'Kaikki asetukset ja tietokanta varmuuskopioidaan 2× vrk Cloudflare R2 -pilveen.',
      ],
    },
    safety: {
      id: 'safety',
      title: 'Palo- & Häkäsuojaus (Hätäsammutus)',
      code: 'SmartLife / Tuya: Akkuhuone & Tekninen',
      category: 'Turvajärjestelmä',
      icon: '🔥',
      voltage: 'Paristokäyttöiset palo-/häkävaroittimet (30 s valvonta)',
      protection: 'Automaattinen hätäsammutus: MultiPlus Mode 4 OFF + Sauna OFF',
      cable: 'Tuya IoT 30 s batch-valvonta → Kotiäly → Venus OS & Sauna LAN',
      standards: 'Lukittuva hätäsammutus (vaatii manuaalisen kuittauksen)',
      description:
        'Akkuhuoneen ja teknisen tilan palo-/häkävaroittimet on kytketty suoraan Kotiälyn hätäsammutuslogiikkaan. Hälytyksen sattuessa akkujärjestelmä ja sauna sammuvat välittömästi ja kriittinen push-hälytys lähtee puhelimeen.',
      specs: [
        { label: 'Valvotut tilat', value: 'Akkuhuone & Tekninen (+ tulevat ywbj/cobj)' },
        { label: 'Toimenpide 1', value: 'MultiPlus-II Mode = 4 (OFF) + tehorajat 0 W' },
        { label: 'Toimenpide 2', value: 'Sauna välittömästi POIS + käynnistyksen esto' },
        { label: 'Lukon tila nyt', value: isEmergencyLive ? '🚨 HÄTÄSAMMUTUS AKTIIVINEN' : '✅ Normaali (valmiudessa)' },
      ],
      installationNotes: [
        'Hätäsammutus lukittuu pysyvästi tietokantaan, jotta järjestelmä ei käynnisty uudelleen sähkökatkon tai uudelleenkäynnistyksen jälkeen ennen kuittausta.',
      ],
    },
    loads_3ph: {
      id: 'loads_3ph',
      title: 'Kiinteistön 3-vaihekuormat (L1 / L2 / L3)',
      code: 'L1 + L2 + L3 · VILP, Sauna, Varastot, Taloussähkö',
      category: 'Sähkönjakelu',
      icon: '🏠',
      voltage: '400 V 3N~ / 230 V',
      protection: 'Pääkeskuksen ryhmäjohdonsuojat & vikavirtasuojat',
      cable: '3-vaihe- ja 1-vaihe-ryhmäjohdot',
      standards: 'SFS 6000',
      description:
        'Kaikki talon kuormat jakautuvat kolmelle vaiheelle. 3-vaihenetotuksen ansiosta L1-vaiheella oleva MultiPlus-II pystyy kattamaan myös L2- ja L3-kuormat (esim. VILP ja Pikkuvaraston lämmitin) aina 4,0 kW tehoon asti.',
      specs: [
        { label: 'L1 kulutus nyt', value: fmtW(liveL1Cons) },
        { label: 'L2 kulutus nyt', value: fmtW(liveL2Cons) },
        { label: 'L3 kulutus nyt', value: fmtW(liveL3Cons) },
        { label: 'Yhteensä nyt', value: fmtW(liveConsTotal) },
        { label: 'Suurimmat kuormat', value: 'Panasonic 12 kW VILP (3-v), Sauna (3-v), Pikkuvarasto (L3), Isovarasto' },
      ],
      installationNotes: [
        'Panasonic WH-MXC12J9E8 on 3-vaihekone (400 V 3N~) ja jakaa kuormansa tasaisesti kaikille kolmelle vaiheelle.',
      ],
    },
    solar_option: {
      id: 'solar_option',
      title: 'Laajennusoptio: Aurinkopaneelit + SmartSolar MPPT',
      code: 'OPTIO / DC-kytkentä 48 V akkukiskoon (Ei vielä asennettu)',
      category: 'Tulevaisuuden laajennus',
      icon: '☀️',
      voltage: 'DC 178–222 V (5S3P) → 48 V DC akkukisko',
      protection: 'DC-turvakytkin + T2 SPD + 125 A MEGA-sulake',
      cable: '6 mm² solar-kaapeli + VE.Direct → Venus OS',
      standards: 'SFS 6000-7-712',
      description:
        '48 V akkukiskoon voidaan lisätä suoraan DC-kytketty Victron SmartSolar MPPT 250/100 + esim. 15 × 445 W (6,7 kWp, 5S3P) paneelisto ilman erillistä AC-invertteriä (~97 % lataushyötysuhde akkuun, takaisinmaksu ~6,6 v).',
      specs: [
        { label: 'Tila', value: 'Valmius (ei asennettu)' },
        { label: 'Suositeltu säädin', value: 'Victron SmartSolar MPPT 250/100-Tr' },
        { label: 'Optimaalinen kenttä', value: '15 × 445 W (6,7 kWp, 5S3P)' },
        { label: 'Kotiäly-tuki', value: 'VRM aurinkoennuste & miinushintaleikkuri valmiina' },
      ],
      installationNotes: [
        'Ei vaadi muutoksia MultiPlus-II:een tai pääkeskukseen — kytketään suoraan 48 V DC-kiskoon ja Venus OS:ään.',
      ],
    },
  };

  const selectedInfo = selectedComponent ? componentDetails[selectedComponent] : null;

  const isCharging = effectiveState === 'charging';
  const isDischarging = effectiveState === 'discharging';
  const isFeedIn = effectiveState === 'feed_in';
  const isEmergency = effectiveState === 'emergency_off';

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 20, marginBottom: 36 }}>
      {/* Page Header */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 14 }}>
        <div>
          <h2 style={{ fontSize: '1.45rem', fontWeight: 800, margin: 0, color: 'var(--text-primary)', display: 'flex', alignItems: 'center', gap: 10 }}>
            <span>📐</span> Sähkö- ja akkukaavio (Todellinen asennus)
          </h2>
          <div style={{ fontSize: '0.84rem', color: 'var(--text-muted)', marginTop: 3 }}>
            3×35 A pääkeskus · 3-vaihe verkkomittari · Victron MultiPlus-II 48/5000 (L1, 25 A) · 32,2 kWh LiFePO4 (628 Ah) · Palo-/häkähätäsammutus
          </div>
        </div>

        {/* View Switcher Tabs */}
        <div
          style={{
            display: 'flex',
            background: 'rgba(0, 0, 0, 0.4)',
            padding: '4px',
            borderRadius: 12,
            border: '1px solid rgba(255, 255, 255, 0.08)',
            gap: 4,
          }}
        >
          <button
            type="button"
            onClick={() => setActiveSubTab('diagram')}
            style={{
              padding: '7px 16px',
              borderRadius: 8,
              fontSize: 13,
              fontWeight: 600,
              border: 'none',
              background: activeSubTab === 'diagram' ? 'rgba(16, 185, 129, 0.25)' : 'transparent',
              color: activeSubTab === 'diagram' ? '#34d399' : 'var(--text-secondary)',
              cursor: 'pointer',
              display: 'flex',
              alignItems: 'center',
              gap: 6,
            }}
          >
            <span>⚡</span> Päävirtakaavio
          </button>
          <button
            type="button"
            onClick={() => setActiveSubTab('cables')}
            style={{
              padding: '7px 16px',
              borderRadius: 8,
              fontSize: 13,
              fontWeight: 600,
              border: 'none',
              background: activeSubTab === 'cables' ? 'rgba(56, 189, 248, 0.25)' : 'transparent',
              color: activeSubTab === 'cables' ? '#38bdf8' : 'var(--text-secondary)',
              cursor: 'pointer',
              display: 'flex',
              alignItems: 'center',
              gap: 6,
            }}
          >
            <span>📋</span> Mitoitus & Suojaukset
          </button>
          <button
            type="button"
            onClick={() => setActiveSubTab('ems_strategy')}
            style={{
              padding: '7px 16px',
              borderRadius: 8,
              fontSize: 13,
              fontWeight: 600,
              border: 'none',
              background: activeSubTab === 'ems_strategy' ? 'rgba(245, 158, 11, 0.25)' : 'transparent',
              color: activeSubTab === 'ems_strategy' ? '#fbbf24' : 'var(--text-secondary)',
              cursor: 'pointer',
              display: 'flex',
              alignItems: 'center',
              gap: 6,
            }}
          >
            <span>🤖</span> Kotiäly ESS -Logiikka
          </button>
        </div>
      </div>

      {activeSubTab === 'diagram' && (
        <>
          {/* Mode Selector Bar (Live by default!) */}
          <div
            className="card"
            style={{
              padding: '12px 16px',
              display: 'flex',
              flexDirection: 'column',
              gap: 10,
              background: 'rgba(15, 23, 42, 0.65)',
              border: '1px solid rgba(255, 255, 255, 0.08)',
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
              <div style={{ fontSize: '0.8rem', fontWeight: 700, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.05em' }}>
                Kaavion näkymätila:
              </div>
              <div style={{ fontSize: '0.78rem', color: '#34d399', display: 'flex', alignItems: 'center', gap: 6 }}>
                <span className="live-dot" /> Klikkaa komponentteja nähdäksesi todelliset tekniset tiedot
              </div>
            </div>

            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              {[
                { id: 'live' as DiagramMode, icon: '🔴', label: 'Live-anturitila (Reaaliaikainen)', color: '#4ade80' },
                { id: 'night_charge' as DiagramMode, icon: '⚡', label: 'Simuloi: Yölataus (State 9)', color: '#fbbf24' },
                { id: 'day_discharge' as DiagramMode, icon: '🏠', label: 'Simuloi: 3-vaihenetotus (Purku)', color: '#38bdf8' },
                { id: 'feed_in' as DiagramMode, icon: '💸', label: 'Simuloi: Myynti verkkoon (max 16 A)', color: '#c084fc' },
                { id: 'emergency_off' as DiagramMode, icon: '🔥', label: 'Simuloi: Palohätäsammutus', color: '#f87171' },
              ].map((b) => (
                <button
                  key={b.id}
                  type="button"
                  onClick={() => setMode(b.id)}
                  style={{
                    padding: '7px 13px',
                    borderRadius: 10,
                    fontSize: 12,
                    fontWeight: 600,
                    cursor: 'pointer',
                    border: mode === b.id ? `1px solid ${b.color}` : '1px solid rgba(255,255,255,0.08)',
                    background: mode === b.id ? `${b.color}24` : 'rgba(255,255,255,0.03)',
                    color: mode === b.id ? b.color : 'var(--text-secondary)',
                    display: 'flex',
                    alignItems: 'center',
                    gap: 6,
                  }}
                >
                  <span>{b.icon}</span> {b.label}
                </button>
              ))}
            </div>
          </div>

          {/* Interactive Schematic + Inspector Sidebar */}
          <div style={{ display: 'grid', gridTemplateColumns: selectedComponent ? 'minmax(0, 1fr) 360px' : '1fr', gap: 16 }}>
            <div
              className="card"
              style={{
                padding: '18px 14px',
                background: 'radial-gradient(ellipse at 50% 30%, rgba(15, 23, 42, 0.98), rgba(8, 12, 22, 1))',
                border: '1px solid rgba(255,255,255,0.12)',
                overflowX: 'auto',
              }}
            >
              <div style={{ minWidth: 880, width: '100%' }}>
                <svg viewBox="0 0 1000 580" width="100%" height="580" style={{ overflow: 'visible', userSelect: 'none' }}>
                  <defs>
                    <filter id="glowG" x="-20%" y="-20%" width="140%" height="140%">
                      <feGaussianBlur stdDeviation="3" result="b" />
                      <feComposite in="SourceGraphic" in2="b" operator="over" />
                    </filter>
                  </defs>

                  {/* ─── 3 ZONES ─── */}
                  <rect x="16" y="20" width="265" height="540" rx="14" fill="rgba(56,189,248,0.02)" stroke="rgba(56,189,248,0.22)" strokeDasharray="5 5" />
                  <text x="30" y="42" fill="#38bdf8" fontSize="11" fontWeight="800" letterSpacing="0.06em">ZONE 1: PÄÄKESKUS (3×35 A)</text>

                  <rect x="300" y="20" width="405" height="540" rx="14" fill="rgba(16,185,129,0.025)" stroke="rgba(16,185,129,0.25)" strokeDasharray="5 5" />
                  <text x="314" y="42" fill="#34d399" fontSize="11" fontWeight="800" letterSpacing="0.06em">ZONE 2: AKKUHUONE (VICTRON ESS · L1)</text>

                  <rect x="724" y="20" width="260" height="540" rx="14" fill="rgba(245,158,11,0.02)" stroke="rgba(245,158,11,0.22)" strokeDasharray="5 5" />
                  <text x="738" y="42" fill="#fbbf24" fontSize="11" fontWeight="800" letterSpacing="0.06em">ZONE 3: TALON KUORMAT (L1/L2/L3)</text>

                  {/* ─── POWER FLOW WIRES ─── */}
                  {/* 1. Grid -> Grid Meter */}
                  <path d="M 148 140 L 148 195" stroke="#475569" strokeWidth="8" fill="none" />
                  {!isEmergency && Math.abs(dispGridW) > 30 && (
                    <path
                      d="M 148 140 L 148 195"
                      stroke={dispGridW < 0 ? '#c084fc' : isCharging ? '#fbbf24' : '#38bdf8'}
                      strokeWidth="3.5"
                      fill="none"
                      className={dispGridW < 0 ? 'pipe-flow-reverse' : 'pipe-flow-active'}
                      filter="url(#glowG)"
                    />
                  )}

                  {/* 2. Grid Meter -> MultiPlus-II (L1 25A) */}
                  <path d="M 260 245 L 335 245" stroke="#475569" strokeWidth="8" fill="none" />
                  {!isEmergency && (isCharging || isDischarging || isFeedIn) && (
                    <path
                      d="M 260 245 L 335 245"
                      stroke={isCharging ? '#fbbf24' : isFeedIn ? '#c084fc' : '#34d399'}
                      strokeWidth="3.5"
                      fill="none"
                      className={isCharging ? 'pipe-flow-active' : 'pipe-flow-reverse'}
                      filter="url(#glowG)"
                    />
                  )}
                  <text x="297" y="234" fill="#94a3b8" fontSize="10" fontWeight="700" textAnchor="middle">L1 · 25A</text>

                  {/* 3. Grid Meter -> House 3-phase loads (L1/L2/L3) */}
                  <path d="M 148 310 L 148 355 L 744 355 L 744 260" stroke="#475569" strokeWidth="7" strokeLinejoin="round" fill="none" />
                  {dispConsW > 30 && (
                    <path
                      d="M 148 310 L 148 355 L 744 355 L 744 260"
                      stroke={isDischarging ? '#34d399' : '#f59e0b'}
                      strokeWidth="3"
                      strokeLinejoin="round"
                      fill="none"
                      className="pipe-flow-active"
                    />
                  )}
                  <text x="515" y="346" fill="#94a3b8" fontSize="10" fontWeight="700" textAnchor="middle">3-vaihe pääkisko (L1 + L2 + L3 netotus)</text>

                  {/* 4. MultiPlus-II <-> 32.2 kWh Battery (48V DC) */}
                  <path d="M 455 310 L 455 415" stroke="#065f46" strokeWidth="10" fill="none" />
                  {!isEmergency && Math.abs(dispBattW) > 50 && (
                    <path
                      d="M 455 310 L 455 415"
                      stroke={isCharging ? '#4ade80' : '#fb923c'}
                      strokeWidth="4"
                      fill="none"
                      className={isCharging ? 'pipe-flow-active' : 'pipe-flow-reverse'}
                      filter="url(#glowG)"
                    />
                  )}
                  <text x="510" y="388" fill="#6ee7b7" fontSize="10" fontWeight="700">48V DC · {fmtW(dispBattW)}</text>

                  {/* 5. Future Solar Option -> 48V DC bus (dashed) */}
                  <path d="M 620 155 L 620 460 L 570 460" stroke="rgba(250,204,21,0.35)" strokeWidth="3" strokeDasharray="5 5" fill="none" />

                  {/* 6. Safety / Smoke Alarm -> MultiPlus & Sauna control line */}
                  <path d="M 148 425 L 148 495 L 335 495" stroke={isEmergency ? '#ef4444' : 'rgba(239,68,68,0.35)'} strokeWidth={isEmergency ? 3.5 : 2} strokeDasharray="4 4" fill="none" />

                  {/* ─── COMPONENT BOXES ─── */}
                  {/* Grid */}
                  <g onClick={() => setSelectedComponent('grid')} style={{ cursor: 'pointer' }}>
                    <rect x="34" y="60" width="228" height="80" rx="12" fill="rgba(15,23,42,0.95)" stroke={selectedComponent === 'grid' ? '#38bdf8' : 'rgba(56,189,248,0.4)'} strokeWidth={selectedComponent === 'grid' ? 2.5 : 1.5} />
                    <text x="50" y="84" fill="#38bdf8" fontSize="13" fontWeight="800">🏛️ Valtakunnanverkko</text>
                    <text x="50" y="103" fill="#cbd5e1" fontSize="11">Herrfors 3 × 35 A (400 V)</text>
                    <text x="50" y="123" fill={dispGridW < 0 ? '#c084fc' : '#facc15'} fontSize="12" fontWeight="700">
                      {dispGridW < 0 ? `Vienti: ${fmtW(Math.abs(dispGridW))}` : `Osto: ${fmtW(dispGridW)}`}
                    </text>
                  </g>

                  {/* 3-phase Grid Meter */}
                  <g onClick={() => setSelectedComponent('grid_meter')} style={{ cursor: 'pointer' }}>
                    <rect x="34" y="195" width="228" height="115" rx="12" fill="rgba(15,23,42,0.95)" stroke={selectedComponent === 'grid_meter' ? '#38bdf8' : 'rgba(56,189,248,0.4)'} strokeWidth={selectedComponent === 'grid_meter' ? 2.5 : 1.5} />
                    <text x="50" y="218" fill="#38bdf8" fontSize="12.5" fontWeight="800">📊 3-vaihe Verkkomittari</text>
                    <text x="50" y="238" fill="#94a3b8" fontSize="10.5">L1: {fmtW(grid?.l1?.power)} ({grid?.l1?.current?.toFixed(1) ?? '—'} A)</text>
                    <text x="50" y="256" fill="#94a3b8" fontSize="10.5">L2: {fmtW(grid?.l2?.power)} ({grid?.l2?.current?.toFixed(1) ?? '—'} A)</text>
                    <text x="50" y="274" fill="#94a3b8" fontSize="10.5">L3: {fmtW(grid?.l3?.power)} ({grid?.l3?.current?.toFixed(1) ?? '—'} A)</text>
                    <text x="50" y="296" fill="#4ade80" fontSize="10" fontWeight="700">🛡️ Caruna L1 vientiraja max 16 A</text>
                  </g>

                  {/* Smoke / CO Safety Box */}
                  <g onClick={() => setSelectedComponent('safety')} style={{ cursor: 'pointer' }}>
                    <rect x="34" y="385" width="228" height="105" rx="12" fill={isEmergency ? 'rgba(239,68,68,0.22)' : 'rgba(15,23,42,0.95)'} stroke={isEmergency ? '#ef4444' : selectedComponent === 'safety' ? '#f87171' : 'rgba(239,68,68,0.4)'} strokeWidth={selectedComponent === 'safety' || isEmergency ? 2.5 : 1.5} />
                    <text x="50" y="408" fill="#f87171" fontSize="12.5" fontWeight="800">🔥 Palo- & Häkäsuojaus</text>
                    <text x="50" y="427" fill="#cbd5e1" fontSize="10.5">Akkuhuone & Tekninen (30 s)</text>
                    <text x="50" y="446" fill="#94a3b8" fontSize="10">Hälytys → MultiPlus OFF + Sauna OFF</text>
                    <text x="50" y="470" fill={isEmergency ? '#f87171' : '#4ade80'} fontSize="11" fontWeight="800">
                      {isEmergency ? '🚨 HÄTÄSAMMUTUS AKTIIVINEN' : '✓ Normaali (valmiudessa)'}
                    </text>
                  </g>

                  {/* Victron MultiPlus-II 48/5000 */}
                  <g onClick={() => setSelectedComponent('inverter')} style={{ cursor: 'pointer' }}>
                    <rect x="335" y="185" width="240" height="125" rx="14" fill="rgba(15,23,42,0.98)" stroke={isEmergency ? '#ef4444' : selectedComponent === 'inverter' ? '#34d399' : 'rgba(52,211,153,0.45)'} strokeWidth={selectedComponent === 'inverter' ? 2.5 : 1.5} />
                    <text x="352" y="210" fill="#34d399" fontSize="13.5" fontWeight="800">⚡ MultiPlus-II 48/5000</text>
                    <text x="352" y="229" fill="#cbd5e1" fontSize="11">1-vaihe L1 · 25 A sulake (24 A raja)</text>
                    <text x="352" y="248" fill="#94a3b8" fontSize="10.5">Lataus max 3,7 kW · Purku max 4,0 kW</text>
                    <text x="352" y="272" fill={isEmergency ? '#f87171' : isCharging ? '#4ade80' : isDischarging || isFeedIn ? '#fb923c' : '#94a3b8'} fontSize="12" fontWeight="800">
                      {isEmergency ? '🔴 OFF (Mode 4)' : isCharging ? `🔋 Lataus ${fmtW(dispBattW)}` : isFeedIn ? `💸 Myynti ${fmtW(Math.abs(dispBattW))}` : isDischarging ? `🏠 Purku ${fmtW(Math.abs(dispBattW))}` : `⏸️ ${inv?.stateLabel || 'Valmiustila'}`}
                    </text>
                    <text x="352" y="294" fill="#38bdf8" fontSize="10">ESS State: {ess?.batteryLifeState ?? '—'} · Setpoint: {ess?.acPowerSetPoint ?? 50} W</text>
                  </g>

                  {/* 32.2 kWh LiFePO4 Battery */}
                  <g onClick={() => setSelectedComponent('battery')} style={{ cursor: 'pointer' }}>
                    <rect x="335" y="415" width="240" height="125" rx="14" fill="rgba(6,78,59,0.45)" stroke={selectedComponent === 'battery' ? '#4ade80' : 'rgba(74,222,128,0.45)'} strokeWidth={selectedComponent === 'battery' ? 2.5 : 1.5} />
                    <text x="352" y="439" fill="#4ade80" fontSize="13.5" fontWeight="800">🔋 32,2 kWh LiFePO4</text>
                    <text x="352" y="458" fill="#cbd5e1" fontSize="11">2× 16S moduulia · 628 Ah · 51,2 V</text>
                    <text x="352" y="482" fill="#f8fafc" fontSize="14" fontWeight="800">SoC: {dispSoc}</text>
                    <text x="352" y="502" fill="#94a3b8" fontSize="10.5">
                      {batt?.voltage?.toFixed(2) ?? '—'} V · {batt?.temperature?.toFixed(1) ?? '—'} °C · Δ {batt?.cellDeltaMv ?? '—'} mV
                    </text>
                    <text x="352" y="522" fill="#6ee7b7" fontSize="10">Arki 10–95 % · 14 pv 100 % BMS-balansointi</text>
                  </g>

                  {/* Venus OS & Kotiäly */}
                  <g onClick={() => setSelectedComponent('venus_kotialy')} style={{ cursor: 'pointer' }}>
                    <rect x="335" y="60" width="220" height="95" rx="12" fill="rgba(15,23,42,0.95)" stroke={selectedComponent === 'venus_kotialy' ? '#38bdf8' : 'rgba(56,189,248,0.4)'} strokeWidth={selectedComponent === 'venus_kotialy' ? 2.5 : 1.5} />
                    <text x="350" y="83" fill="#38bdf8" fontSize="12.5" fontWeight="800">🤖 Venus OS + Kotiäly</text>
                    <text x="350" y="102" fill="#cbd5e1" fontSize="10.5">192.168.68.84 (MQTTS + VRM)</text>
                    <text x="350" y="120" fill="#94a3b8" fontSize="10">Bellman DP · Nord Pool 15 min</text>
                    <text x="350" y="140" fill="#4ade80" fontSize="10.5" fontWeight="700">
                      Päätös: {plan?.currentDirective?.actionShortLabel || '—'}
                    </text>
                  </g>

                  {/* Future Solar Option */}
                  <g onClick={() => setSelectedComponent('solar_option')} style={{ cursor: 'pointer' }}>
                    <rect x="572" y="60" width="116" height="95" rx="12" fill="rgba(120,53,15,0.22)" stroke={selectedComponent === 'solar_option' ? '#facc15' : 'rgba(250,204,21,0.35)'} strokeDasharray="4 4" strokeWidth={selectedComponent === 'solar_option' ? 2 : 1.2} />
                    <text x="583" y="83" fill="#facc15" fontSize="11.5" fontWeight="800">☀️ PV Optio</text>
                    <text x="583" y="101" fill="#cbd5e1" fontSize="9.5">SmartSolar MPPT</text>
                    <text x="583" y="116" fill="#94a3b8" fontSize="9.5">250/100 (DC 48V)</text>
                    <text x="583" y="138" fill="#fde047" fontSize="9.5">Valmius (ei asenn.)</text>
                  </g>

                  {/* Zone 3: House 3-Phase Loads */}
                  <g onClick={() => setSelectedComponent('loads_3ph')} style={{ cursor: 'pointer' }}>
                    <rect x="742" y="65" width="226" height="195" rx="14" fill="rgba(15,23,42,0.95)" stroke={selectedComponent === 'loads_3ph' ? '#fbbf24' : 'rgba(251,191,36,0.4)'} strokeWidth={selectedComponent === 'loads_3ph' ? 2.5 : 1.5} />
                    <text x="758" y="90" fill="#fbbf24" fontSize="13.5" fontWeight="800">🏠 Talon 3-vaihekuormat</text>
                    <text x="758" y="115" fill="#f8fafc" fontSize="16" fontWeight="800">Yht: {fmtW(dispConsW)}</text>
                    <text x="758" y="140" fill="#38bdf8" fontSize="11" fontWeight="700">L1 (MultiPlus): {fmtW(liveL1Cons)}</text>
                    <text x="758" y="159" fill="#a78bfa" fontSize="11" fontWeight="700">L2: {fmtW(liveL2Cons)}</text>
                    <text x="758" y="178" fill="#fb923c" fontSize="11" fontWeight="700">L3: {fmtW(liveL3Cons)}</text>
                    <line x1="758" y1="192" x2="950" y2="192" stroke="rgba(255,255,255,0.1)" />
                    <text x="758" y="210" fill="#cbd5e1" fontSize="10">• Panasonic 12 kW VILP (3-v)</text>
                    <text x="758" y="226" fill="#cbd5e1" fontSize="10">• Sauna (3-v + palosammutus)</text>
                    <text x="758" y="242" fill="#cbd5e1" fontSize="10">• Varastot (L3), IV-kone, talo</text>
                  </g>
                </svg>
              </div>
            </div>

            {/* Right Inspector Panel */}
            {selectedInfo && (
              <div className="card" style={{ padding: 18, display: 'flex', flexDirection: 'column', gap: 14, alignSelf: 'start' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 8 }}>
                  <div>
                    <div style={{ fontSize: 11, fontWeight: 700, color: '#38bdf8', textTransform: 'uppercase', letterSpacing: '0.05em' }}>
                      {selectedInfo.category} · {selectedInfo.code}
                    </div>
                    <h3 style={{ margin: '4px 0 0', fontSize: 16, fontWeight: 800, color: 'var(--text-primary)' }}>
                      {selectedInfo.icon} {selectedInfo.title}
                    </h3>
                  </div>
                </div>

                <p style={{ margin: 0, fontSize: 12.5, color: 'var(--text-secondary)', lineHeight: 1.55 }}>
                  {selectedInfo.description}
                </p>

                <div style={{ display: 'flex', flexDirection: 'column', gap: 6, background: 'rgba(2,6,23,0.45)', padding: 12, borderRadius: 10, border: '1px solid rgba(255,255,255,0.06)' }}>
                  {selectedInfo.specs.map((s) => (
                    <div key={s.label} style={{ display: 'flex', justifyContent: 'space-between', gap: 8, fontSize: 12 }}>
                      <span style={{ color: 'var(--text-muted)' }}>{s.label}</span>
                      <strong style={{ color: 'var(--text-primary)', textAlign: 'right' }}>{s.value}</strong>
                    </div>
                  ))}
                </div>

                <div style={{ fontSize: 11.5, color: 'var(--text-muted)', display: 'flex', flexDirection: 'column', gap: 4 }}>
                  <div><strong>Jännite:</strong> {selectedInfo.voltage}</div>
                  <div><strong>Suojaus:</strong> {selectedInfo.protection}</div>
                  <div><strong>Kaapelointi:</strong> {selectedInfo.cable}</div>
                </div>

                {selectedInfo.installationNotes.length > 0 && (
                  <div style={{ borderTop: '1px solid rgba(255,255,255,0.08)', paddingTop: 10 }}>
                    <div style={{ fontSize: 11.5, fontWeight: 700, color: '#4ade80', marginBottom: 6 }}>Huomiot & suojaukset:</div>
                    <ul style={{ margin: 0, paddingLeft: 18, fontSize: 12, color: 'var(--text-secondary)', display: 'flex', flexDirection: 'column', gap: 5 }}>
                      {selectedInfo.installationNotes.map((n, i) => (
                        <li key={i}>{n}</li>
                      ))}
                    </ul>
                  </div>
                )}
              </div>
            )}
          </div>
        </>
      )}

      {activeSubTab === 'cables' && (
        <div className="card" style={{ padding: 20 }}>
          <h3 style={{ margin: '0 0 12px', fontSize: 16, fontWeight: 800 }}>📋 Todellisen asennuksen mitoitus- & suojaustaulukko</h3>
          <div style={{ overflowX: 'auto' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12.5 }}>
              <thead>
                <tr style={{ borderBottom: '1px solid rgba(255,255,255,0.12)', textAlign: 'left', color: 'var(--text-muted)' }}>
                  <th style={{ padding: '8px 10px' }}>Osuus / Piiri</th>
                  <th style={{ padding: '8px 10px' }}>Jännite / Vaiheet</th>
                  <th style={{ padding: '8px 10px' }}>Sulake / Raja</th>
                  <th style={{ padding: '8px 10px' }}>Max teho</th>
                  <th style={{ padding: '8px 10px' }}>Huomio</th>
                </tr>
              </thead>
              <tbody>
                {[
                  ['Pääliittymä (Herrfors)', '400 V 3N~ TN-C-S', '3 × 35 A gG', '24,15 kW (8,05 kW/v)', '3-vaihenetotus'],
                  ['MultiPlus-II AC-in (L1)', '230 V 1-vaihe (L1)', '25 A sulake · 24 A SW-raja', '5,5 kVA / 3,7 kW lataus', 'Purku max 4,0 kW'],
                  ['L1 mittarivienti (Caruna)', '230 V (L1 mittari)', '16 A raja · 15,5 A SW-vahti', '3,56–3,68 kW mittarilla', 'L1-kotikuorman päälle saa syöttää'],
                  ['48 V DC akkukisko', '51,2 V DC (16S LFP)', 'DC-sulake + BMS', '32,2 kWh / 628 Ah', '2× rinnakkaismoduulia'],
                  ['Panasonic Aquarea VILP', '400 V 3N~', '3-vaihe syöttö', '12 kW lämpö / ~4 kW sähkö', 'WH-MXC12J9E8 Monobloc'],
                  ['Sauna + Palosammutus', '400 V 3N~ + Tuya rele', 'Releohjaus + 3 h turva-ajastin', '~9 kW', 'Sammuu heti palo-/häkähälytyksestä'],
                  ['Optio: SmartSolar MPPT', 'DC 250 V → 48 V DC', '125 A MEGA + DC SPD', '5,3 kW DC (15 × 445 W)', 'Ei vielä asennettu'],
                ].map((row, idx) => (
                  <tr key={idx} style={{ borderBottom: '1px solid rgba(255,255,255,0.06)' }}>
                    {row.map((cell, ci) => (
                      <td key={ci} style={{ padding: '9px 10px', color: ci === 0 ? 'var(--text-primary)' : 'var(--text-secondary)', fontWeight: ci === 0 ? 600 : 400 }}>
                        {cell}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {activeSubTab === 'ems_strategy' && (
        <div className="card" style={{ padding: 20, display: 'flex', flexDirection: 'column', gap: 12 }}>
          <h3 style={{ margin: 0, fontSize: 16, fontWeight: 800 }}>🤖 Kotiäly ESS -älyohjauksen todellinen toimintalogiikka</h3>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))', gap: 12 }}>
            {[
              {
                title: '1. Bellman DP -optimoija (15 min Nord Pool)',
                body: 'Laskee 60 s välein 24–48 h globaalin optimin huomioiden Herrforsin yösiirron (3,12 snt) ja päiväsiirron (5,11 snt), 85 % hyötysuhteen, 1,2 snt/kWh kulumisen sekä VRM ML + MET -kuormaennusteen.',
              },
              {
                title: '2. Puhdas lataus (State 9) & 14 pv BMS-balansointi',
                body: 'Lataustunneilla käytetään Victronin Keep Charged -tilaa (State 9), joka lataa tasaisesti tasan 95 % tavoitteeseen ilman 4–5 % hystereesiä. Kerran 14 päivässä akku ladataan halvimpaan yötuntiin 100 %:iin kennojen tasapainotusta varten.',
              },
              {
                title: '3. 3-vaihenetotus & 16 A L1-mittarisuoja',
                body: 'Purkutilassa PreventFeedback = 0 + Setpoint = +50 W antaa L1-vaiheen MultiPlus-II:n kumota L2- ja L3-kuormat. 2 sekunnin reaaliaikavahti rajaa L1-mittariviennin max 15,5 A:iin Carunan 16 A säännön mukaisesti.',
              },
              {
                title: '4. Palo- & häkähätäsammutus (30 s valvonta)',
                body: 'Akkuhuoneen ja teknisen tilan palo-/häkävaroittimien hälytys asettaa MultiPlus-II:n välittömästi Mode 4 (OFF) -tilaan, nollaa kaikki tehorajat, sammuttaa Saunan ja lukitsee järjestelmän manuaaliseen kuittaukseen asti.',
              },
            ].map((item) => (
              <div key={item.title} style={{ background: 'rgba(2,6,23,0.45)', border: '1px solid rgba(255,255,255,0.08)', borderRadius: 12, padding: 14 }}>
                <div style={{ fontWeight: 700, fontSize: 13.5, color: '#38bdf8', marginBottom: 6 }}>{item.title}</div>
                <div style={{ fontSize: 12.5, color: 'var(--text-secondary)', lineHeight: 1.5 }}>{item.body}</div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
