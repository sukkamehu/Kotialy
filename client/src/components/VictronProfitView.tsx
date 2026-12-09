import React, { useState, useEffect, useMemo } from 'react';
import {
  ResponsiveContainer,
  ComposedChart,
  Bar,
  Line,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ReferenceLine,
} from 'recharts';
import { useVictronProfit } from '../hooks/useVictron';
import type { VictronDailyProfitRow } from '../types/victron';

interface VictronProfitViewProps {
  readOnly?: boolean;
}

function fmtEur(val: number | null | undefined, showSign = false): string {
  if (val === null || val === undefined || !isFinite(val)) return '—';
  const sign = showSign && val > 0 ? '+' : '';
  return `${sign}${val.toFixed(2)} €`;
}

function fmtShortDate(dateStr: string): string {
  const parts = dateStr.split('-');
  if (parts.length !== 3) return dateStr;
  return `${Number(parts[2])}.${Number(parts[1])}.`;
}

export const VictronProfitView: React.FC<VictronProfitViewProps> = ({ readOnly = false }) => {
  const { profit, loading, saving, error, saveInvestment, recalculate } = useVictronProfit();
  const [ledgerMode, setLedgerMode] = useState<'chart' | 'daily' | 'monthly'>('chart');
  const [selectedDayIdx, setSelectedDayIdx] = useState<number>(-1);
  const [showAfterWear, setShowAfterWear] = useState<boolean>(false);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  // Investment cost input (persisted to SQLite)
  const [investmentDraft, setInvestmentDraft] = useState<string>('4000');

  // Interactive "What-if" annual yield & payback simulator state
  const [simUsableKwh, setSimUsableKwh] = useState<number>(25.8); // 80% of 32.2 kWh
  const [simCyclesPerDay, setSimCyclesPerDay] = useState<number>(0.95);
  const [simSelfConsumeSharePct, setSimSelfConsumeSharePct] = useState<number>(70);
  const [simNightSpotCents, setSimNightSpotCents] = useState<number>(2.5);
  const [simDaySpotCents, setSimDaySpotCents] = useState<number>(11.5);
  const [simPeakFeedInSpotCents, setSimPeakFeedInSpotCents] = useState<number>(18.5);
  const [simInvestmentEur, setSimInvestmentEur] = useState<number>(4000);

  useEffect(() => {
    if (!profit) return;
    if (profit.investment.investmentEur > 0) {
      setInvestmentDraft(String(profit.investment.investmentEur));
      setSimInvestmentEur(profit.investment.investmentEur);
    }
    if (profit.pricing.capacityKwh > 0) {
      setSimUsableKwh(Number((profit.pricing.capacityKwh * 0.8).toFixed(1)));
    }
  }, [profit?.investment.investmentEur, profit?.pricing.capacityKwh]);

  const dailyRows = profit?.daily || [];
  const chartData = useMemo(() => {
    return dailyRows.map((d, idx) => ({
      idx,
      label: fmtShortDate(d.date),
      date: d.date,
      selfConsumeEur: Number(d.self_consume_savings_eur.toFixed(2)),
      feedInEur: Number(d.feed_in_revenue_eur.toFixed(2)),
      cogsNegEur: Number((-(d.realized_cogs_eur ?? d.charge_cost_eur)).toFixed(2)),
      netEur: Number((showAfterWear ? d.net_profit_after_wear_eur : d.net_profit_eur).toFixed(2)),
      raw: d,
    }));
  }, [dailyRows, showAfterWear]);

  const activeDayRow: VictronDailyProfitRow | null = useMemo(() => {
    if (dailyRows.length === 0) return null;
    if (selectedDayIdx >= 0 && selectedDayIdx < dailyRows.length) {
      return dailyRows[selectedDayIdx];
    }
    return dailyRows[dailyRows.length - 1];
  }, [dailyRows, selectedDayIdx]);

  // Real-time Finnish tariff "What-if" Yield & Payback calculation
  const simResult = useMemo(() => {
    const p = profit?.pricing;
    const vatMult = 1 + (p?.vatPercent ?? 25.5) / 100;
    const marginCents = p?.marginCentsKwh ?? 0.286;
    const transferNight = p?.transferNightCentsKwh ?? 3.12;
    const transferDay = p?.transferDayCentsKwh ?? 5.11;
    const sellFee = p?.sellFeeCentsKwh ?? 0.25;
    const eta = p?.roundTripEfficiency ?? 0.88;
    const wearCents = p?.batteryWearCentsKwh ?? 1.5;

    const nightBuyCents = simNightSpotCents * vatMult + marginCents + transferNight;
    const dayBuySavedCents = simDaySpotCents * vatMult + marginCents + transferDay;
    const peakSellNetCents = Math.max(0, simPeakFeedInSpotCents - sellFee);

    // Effective AC cost per 1 kWh AC output (accounting for round-trip loss)
    const effectiveChargeCostPerOutKwhCents = nightBuyCents / eta;

    const dailyDischargedAcKwh = simUsableKwh * simCyclesPerDay * Math.sqrt(eta);
    const selfFrac = Math.max(0, Math.min(1, simSelfConsumeSharePct / 100));
    const feedInFrac = 1 - selfFrac;

    const selfKwh = dailyDischargedAcKwh * selfFrac;
    const feedInKwh = dailyDischargedAcKwh * feedInFrac;

    const selfSpreadCents = dayBuySavedCents - effectiveChargeCostPerOutKwhCents;
    const feedInSpreadCents = peakSellNetCents - effectiveChargeCostPerOutKwhCents;

    const dailySelfNetEur = (selfKwh * selfSpreadCents) / 100;
    const dailyFeedInNetEur = (feedInKwh * feedInSpreadCents) / 100;
    const dailyTotalNetEur = dailySelfNetEur + dailyFeedInNetEur;
    const dailyWearEur = (simUsableKwh * simCyclesPerDay * wearCents) / 100;
    const dailyAfterWearEur = dailyTotalNetEur - dailyWearEur;

    const monthlyNetEur = dailyTotalNetEur * 30.4;
    const annualSelfNetEur = dailySelfNetEur * 365;
    const annualFeedInNetEur = dailyFeedInNetEur * 365;
    const annualNetEur = dailyTotalNetEur * 365;
    const annualAfterWearEur = dailyAfterWearEur * 365;

    const paybackYears = simInvestmentEur > 0 && annualNetEur > 0 ? simInvestmentEur / annualNetEur : null;
    const roiPct = simInvestmentEur > 0 ? (annualNetEur / simInvestmentEur) * 100 : null;

    return {
      nightBuyCents,
      dayBuySavedCents,
      peakSellNetCents,
      effectiveChargeCostPerOutKwhCents,
      selfSpreadCents,
      feedInSpreadCents,
      dailyTotalNetEur,
      monthlyNetEur,
      annualSelfNetEur,
      annualFeedInNetEur,
      annualNetEur,
      annualAfterWearEur,
      paybackYears,
      roiPct,
    };
  }, [
    profit?.pricing,
    simUsableKwh,
    simCyclesPerDay,
    simSelfConsumeSharePct,
    simNightSpotCents,
    simDaySpotCents,
    simPeakFeedInSpotCents,
    simInvestmentEur,
  ]);

  const applyPreset = (preset: 'conservative' | 'realistic' | 'volatile') => {
    if (preset === 'conservative') {
      setSimCyclesPerDay(0.75);
      setSimSelfConsumeSharePct(85);
      setSimNightSpotCents(3.0);
      setSimDaySpotCents(8.5);
      setSimPeakFeedInSpotCents(13.5);
    } else if (preset === 'realistic') {
      setSimCyclesPerDay(0.95);
      setSimSelfConsumeSharePct(70);
      setSimNightSpotCents(2.5);
      setSimDaySpotCents(11.5);
      setSimPeakFeedInSpotCents(18.5);
    } else {
      setSimCyclesPerDay(1.15);
      setSimSelfConsumeSharePct(55);
      setSimNightSpotCents(1.5);
      setSimDaySpotCents(15.5);
      setSimPeakFeedInSpotCents(28.0);
    }
  };

  const handleSaveInvestment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (readOnly) return;
    setFeedback(null);
    const val = parseFloat(investmentDraft) || 0;
    const res = await saveInvestment(val);
    if (res.ok) {
      setSimInvestmentEur(val);
      setFeedback({ type: 'ok', text: `Järjestelmän hankintahinta (${val.toFixed(0)} €) tallennettu ROI-seurantaan.` });
    } else {
      setFeedback({ type: 'err', text: res.error || 'Tallennus epäonnistui' });
    }
  };

  const handleRecalculate = async () => {
    if (readOnly) return;
    setFeedback(null);
    const res = await recalculate(30);
    if (res.ok) {
      setFeedback({ type: 'ok', text: `Uudelleenlaskettu ${res.count ?? 0} päivän toteutuneet säästöt ja myyntituotot.` });
    } else {
      setFeedback({ type: 'err', text: res.error || 'Uudelleenlaskenta epäonnistui' });
    }
  };

  if (loading && !profit) {
    return (
      <div className="card" style={{ padding: 28, textAlign: 'center', color: 'var(--text-muted)' }}>
        ⏳ Lasketaan Victron-akuston säästöjä ja myyntituottoja...
      </div>
    );
  }

  const today = profit?.today;
  const last7 = profit?.last7Days;
  const month = profit?.month;
  const allTime = profit?.allTime;
  const inv = profit?.investment;

  const pickNet = (r?: { net_profit_eur: number; net_profit_after_wear_eur: number } | null) => {
    if (!r) return 0;
    return showAfterWear ? r.net_profit_after_wear_eur : r.net_profit_eur;
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      {/* Top Toolbar */}
      <div
        className="card"
        style={{
          padding: '12px 16px',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          flexWrap: 'wrap',
          gap: 10,
        }}
      >
        <div>
          <div style={{ fontWeight: 700, fontSize: 15, color: 'var(--text-primary)' }}>
            💶 Akuston Realisoitunut Säästö- & Tuottolaskuri (15 min tarkkuus)
          </div>
          <div style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
            Eksakti varastokirjanpito: maksettu lataushinta (sis. ALV 25,5 % + siirto + häviö) vähennetään vasta kun energia puretaan
          </div>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <button
            type="button"
            className={`btn btn-xs ${showAfterWear ? 'btn-primary' : 'btn-secondary'}`}
            onClick={() => setShowAfterWear((v) => !v)}
            title="Vähennä laskennallinen akun kulumisvara (snt/kWh) nettotuotosta"
          >
            {showAfterWear ? '📉 Kulumisvara vähennetty' : '📊 Realisoitunut (Lataus → Purku)'}
          </button>
          {!readOnly && (
            <button
              type="button"
              disabled={saving}
              onClick={handleRecalculate}
              className="btn btn-xs btn-secondary"
            >
              🔄 Laske 30 pv
            </button>
          )}
        </div>
      </div>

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

      {/* Row 1: Realized Profit KPIs */}
      <div className="metrics-grid metrics-grid-4">
        <div className="metric-box">
          <span className="metric-label">📅 Tänään (toteutunut)</span>
          <span
            className="metric-value"
            style={{ fontSize: 22, color: pickNet(today) >= 0 ? '#4ade80' : '#f87171' }}
          >
            {fmtEur(pickNet(today), true)}
          </span>
          <span style={{ fontSize: 11.5, color: 'var(--text-muted)', fontVariantNumeric: 'tabular-nums' }}>
            Lataus {today?.charge_ac_kwh.toFixed(1) ?? 0} · Purku {today?.self_consume_kwh.toFixed(1) ?? 0} · Myynti {today?.feed_in_kwh.toFixed(1) ?? 0} kWh
          </span>
        </div>

        <div className="metric-box">
          <span className="metric-label">📆 Viimeiset 7 vrk</span>
          <span
            className="metric-value"
            style={{ fontSize: 22, color: pickNet(last7) >= 0 ? '#4ade80' : '#f87171' }}
          >
            {fmtEur(pickNet(last7), true)}
          </span>
          <span style={{ fontSize: 11.5, color: 'var(--text-muted)', fontVariantNumeric: 'tabular-nums' }}>
            Oma {last7?.self_consume_savings_eur.toFixed(2) ?? '0.00'} € · Myynti {last7?.feed_in_revenue_eur.toFixed(2) ?? '0.00'} €
          </span>
        </div>

        <div className="metric-box">
          <span className="metric-label">🗓️ Kuukausi ({month?.month || '—'})</span>
          <span
            className="metric-value"
            style={{ fontSize: 22, color: pickNet(month) >= 0 ? '#38bdf8' : '#f87171' }}
          >
            {fmtEur(pickNet(month), true)}
          </span>
          <span style={{ fontSize: 11.5, color: 'var(--text-muted)', fontVariantNumeric: 'tabular-nums' }}>
            {month?.avg_charge_cents_kwh != null
              ? `Osto ka. ${month.avg_charge_cents_kwh} snt · ${month.cycles} sykliä`
              : `${month?.days_count ?? 0} aktiivista päivää · ${month?.cycles ?? 0} sykliä`}
          </span>
        </div>

        <div className="metric-box">
          <span className="metric-label">🏆 Koko historia</span>
          <span
            className="metric-value"
            style={{ fontSize: 22, color: '#c084fc' }}
          >
            {fmtEur(pickNet(allTime), true)}
          </span>
          <span style={{ fontSize: 11.5, color: 'var(--text-muted)', fontVariantNumeric: 'tabular-nums' }}>
            {inv?.recoveredPct != null
              ? `Kuoletettu ${inv.recoveredPct.toFixed(1)} % · ${allTime?.cycles ?? 0} sykliä`
              : `${allTime?.days_count ?? 0} pv · ${allTime?.cycles ?? 0} sykliä`}
          </span>
        </div>
      </div>

      {/* Live Battery Energy Inventory Cost Basis Strip */}
      {profit?.inventory && (
        <div
          className="card"
          style={{
            padding: '12px 16px',
            borderColor: 'rgba(56,189,248,0.28)',
            background: 'linear-gradient(135deg, rgba(56,189,248,0.08) 0%, rgba(15,23,42,0.85) 100%)',
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            flexWrap: 'wrap',
            gap: 12,
            fontSize: 12.5,
            fontVariantNumeric: 'tabular-nums',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
            <span style={{ fontSize: 16 }}>🔋</span>
            <strong style={{ color: 'var(--text-primary)' }}>Akun sähkövarasto nyt:</strong>
            <span>
              <strong style={{ color: '#38bdf8' }}>{profit.inventory.storedKwh.toFixed(1)} kWh</strong>{' '}
              <span style={{ color: 'var(--text-muted)' }}>
                (maksettu arvo <strong style={{ color: 'var(--text-primary)' }}>{profit.inventory.storedCostEur.toFixed(2)} €</strong>)
              </span>
            </span>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 16, flexWrap: 'wrap' }}>
            <span>
              Varaston keskihinta:{' '}
              <strong style={{ color: '#facc15' }}>
                {profit.inventory.avgDcCostCentsKwh != null
                  ? `${profit.inventory.avgDcCostCentsKwh.toFixed(2)} snt/kWh`
                  : '—'}
              </strong>
            </span>
            <span>
              Purun omakustanneraja (AC):{' '}
              <strong style={{ color: '#4ade80' }}>
                {profit.inventory.effectiveAcOutCostCentsKwh != null
                  ? `${profit.inventory.effectiveAcOutCostCentsKwh.toFixed(2)} snt/kWh`
                  : '—'}
              </strong>
            </span>
            {profit.inventory.measuredRoundTripEffPct != null && (
              <span>
                Mitattu hyötysuhde:{' '}
                <strong style={{ color: '#c084fc' }}>{profit.inventory.measuredRoundTripEffPct.toFixed(1)} %</strong>
              </span>
            )}
          </div>
        </div>
      )}

      {/* Row 2: Realized Daily Ledger Chart / Table */}
      <div className="card">
        <div className="card-header" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 10 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <span className="card-icon">📈</span>
            <span className="card-title">Toteutunut säästö- & tuottohistoria</span>
          </div>
          <div style={{ display: 'flex', gap: 6 }}>
            <button
              type="button"
              className={`btn btn-xs ${ledgerMode === 'chart' ? 'btn-primary' : 'btn-secondary'}`}
              onClick={() => setLedgerMode('chart')}
            >
              📊 Kuvaaja
            </button>
            <button
              type="button"
              className={`btn btn-xs ${ledgerMode === 'daily' ? 'btn-primary' : 'btn-secondary'}`}
              onClick={() => setLedgerMode('daily')}
            >
              📋 Päivät
            </button>
            <button
              type="button"
              className={`btn btn-xs ${ledgerMode === 'monthly' ? 'btn-primary' : 'btn-secondary'}`}
              onClick={() => setLedgerMode('monthly')}
            >
              🗓️ Kuukaudet
            </button>
          </div>
        </div>

        <div className="card-body" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          {dailyRows.length === 0 ? (
            <div
              style={{
                padding: '22px 16px',
                borderRadius: 10,
                background: 'rgba(56,189,248,0.06)',
                border: '1px solid rgba(56,189,248,0.2)',
                textAlign: 'center',
                fontSize: 13,
                color: 'var(--text-secondary)',
              }}
            >
              📊 <strong>Toteutunut kirjanpito alkaa automaattisesti heti tuotantokäytössä.</strong>
              <div style={{ fontSize: 12, color: 'var(--text-muted)', marginTop: 4 }}>
                Kun akku alkaa ladata ja purkaa, jokainen 15 minuutin jakso kirjataan automaattisesti oikeilla Nord Pool FI -hinnoilla ja sähkösopimuksen siirtotariffeilla. Alla olevalla vuosituottolaskurilla voit jo arvioida odotettua tuottoa ja takaisinmaksuaikaa!
              </div>
            </div>
          ) : ledgerMode === 'chart' ? (
            <>
              {/* Pinned Day Readout Bar */}
              {activeDayRow && (
                <div
                  style={{
                    padding: '10px 14px',
                    borderRadius: 10,
                    background: 'rgba(255,255,255,0.035)',
                    border: '1px solid rgba(255,255,255,0.08)',
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    flexWrap: 'wrap',
                    gap: 10,
                    fontSize: 12,
                    fontVariantNumeric: 'tabular-nums',
                  }}
                >
                  <strong style={{ fontSize: 13.5 }}>{activeDayRow.date}</strong>
                  <div style={{ display: 'flex', gap: 14, flexWrap: 'wrap' }}>
                    <span>Oma käyttö: <strong style={{ color: '#fb923c' }}>+{activeDayRow.self_consume_savings_eur.toFixed(2)} €</strong> ({activeDayRow.self_consume_kwh.toFixed(1)} kWh)</span>
                    <span>Myynti: <strong style={{ color: '#c084fc' }}>+{activeDayRow.feed_in_revenue_eur.toFixed(2)} €</strong> ({activeDayRow.feed_in_kwh.toFixed(1)} kWh)</span>
                    <span>Puretun lataushinta: <strong style={{ color: '#f87171' }}>-{(activeDayRow.realized_cogs_eur ?? activeDayRow.charge_cost_eur).toFixed(2)} €</strong></span>
                    <span>Realisoitunut netto: <strong style={{ color: '#4ade80' }}>{fmtEur(pickNet(activeDayRow), true)}</strong></span>
                  </div>
                </div>
              )}

              <div style={{ width: '100%', height: 240 }}>
                <ResponsiveContainer width="100%" height="100%">
                  <ComposedChart
                    data={chartData}
                    margin={{ top: 10, right: 10, left: -12, bottom: 4 }}
                    onMouseMove={(st: any) => {
                      if (st && typeof st.activeTooltipIndex === 'number') {
                        setSelectedDayIdx(st.activeTooltipIndex);
                      }
                    }}
                    onClick={(st: any) => {
                      if (st && typeof st.activeTooltipIndex === 'number') {
                        setSelectedDayIdx(st.activeTooltipIndex);
                      }
                    }}
                  >
                    <CartesianGrid strokeDasharray="3 3" stroke="rgba(255,255,255,0.06)" vertical={false} />
                    <XAxis dataKey="label" tick={{ fill: '#94a3b8', fontSize: 11 }} axisLine={false} tickLine={false} />
                    <YAxis tick={{ fill: '#94a3b8', fontSize: 11 }} axisLine={false} tickLine={false} unit=" €" />
                    <Tooltip content={() => null} cursor={{ fill: 'rgba(255,255,255,0.06)' }} />
                    <ReferenceLine y={0} stroke="rgba(255,255,255,0.2)" />
                    <Bar dataKey="selfConsumeEur" stackId="pos" fill="#fb923c" maxBarSize={26} radius={[3, 3, 0, 0]} isAnimationActive={false} />
                    <Bar dataKey="feedInEur" stackId="pos" fill="#c084fc" maxBarSize={26} radius={[3, 3, 0, 0]} isAnimationActive={false} />
                    <Bar dataKey="cogsNegEur" fill="#ef4444" fillOpacity={0.75} maxBarSize={26} radius={[0, 0, 3, 3]} isAnimationActive={false} />
                    <Line type="monotone" dataKey="netEur" stroke="#4ade80" strokeWidth={2.5} dot={{ r: 3, fill: '#4ade80' }} isAnimationActive={false} />
                  </ComposedChart>
                </ResponsiveContainer>
              </div>

              <div style={{ display: 'flex', gap: 14, flexWrap: 'wrap', fontSize: 11.5, color: 'var(--text-muted)' }}>
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}><span style={{ width: 10, height: 10, borderRadius: 2, background: '#fb923c' }} /> Oman käytön säästö</span>
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}><span style={{ width: 10, height: 10, borderRadius: 2, background: '#c084fc' }} /> Verkkoon myynti</span>
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}><span style={{ width: 10, height: 10, borderRadius: 2, background: '#ef4444' }} /> Puretun sähkön lataushinta (COGS)</span>
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, color: '#4ade80' }}><span style={{ width: 14, height: 2.5, background: '#4ade80' }} /> Realisoitunut nettohyöty (€)</span>
              </div>
            </>
          ) : ledgerMode === 'daily' ? (
            <div style={{ overflowX: 'auto', maxHeight: 340, borderRadius: 10, border: '1px solid rgba(255,255,255,0.07)' }}>
              <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12, fontVariantNumeric: 'tabular-nums' }}>
                <thead>
                  <tr style={{ background: 'rgba(255,255,255,0.05)', position: 'sticky', top: 0 }}>
                    <th style={{ padding: '8px 10px', textAlign: 'left', color: 'var(--text-muted)' }}>Päivä</th>
                    <th style={{ padding: '8px 10px', textAlign: 'right', color: 'var(--text-muted)' }}>Ostettu varastoon</th>
                    <th style={{ padding: '8px 10px', textAlign: 'right', color: 'var(--text-muted)' }}>Oma käyttö</th>
                    <th style={{ padding: '8px 10px', textAlign: 'right', color: 'var(--text-muted)' }}>Myynti</th>
                    <th style={{ padding: '8px 10px', textAlign: 'right', color: 'var(--text-muted)' }}>Puretun lataushinta</th>
                    <th style={{ padding: '8px 10px', textAlign: 'right', color: 'var(--text-muted)' }}>Syklit</th>
                    <th style={{ padding: '8px 10px', textAlign: 'right', color: 'var(--text-muted)' }}>Realisoitunut netto</th>
                  </tr>
                </thead>
                <tbody>
                  {[...dailyRows].reverse().map((d) => (
                    <tr key={d.date} style={{ borderBottom: '1px solid rgba(255,255,255,0.05)' }}>
                      <td style={{ padding: '7px 10px', fontWeight: 600 }}>{d.date}</td>
                      <td style={{ padding: '7px 10px', textAlign: 'right', color: 'var(--text-secondary)' }}>
                        {d.charge_cost_eur.toFixed(2)} € <span style={{ color: 'var(--text-muted)' }}>({d.charge_ac_kwh.toFixed(1)} kWh)</span>
                      </td>
                      <td style={{ padding: '7px 10px', textAlign: 'right', color: '#fb923c' }}>
                        +{d.self_consume_savings_eur.toFixed(2)} € <span style={{ color: 'var(--text-muted)' }}>({d.self_consume_kwh.toFixed(1)} kWh)</span>
                      </td>
                      <td style={{ padding: '7px 10px', textAlign: 'right', color: '#c084fc' }}>
                        +{d.feed_in_revenue_eur.toFixed(2)} € <span style={{ color: 'var(--text-muted)' }}>({d.feed_in_kwh.toFixed(1)} kWh)</span>
                      </td>
                      <td style={{ padding: '7px 10px', textAlign: 'right', color: '#f87171' }}>
                        -{(d.realized_cogs_eur ?? d.charge_cost_eur).toFixed(2)} €
                      </td>
                      <td style={{ padding: '7px 10px', textAlign: 'right' }}>{d.cycles.toFixed(2)}</td>
                      <td style={{ padding: '7px 10px', textAlign: 'right', fontWeight: 700, color: pickNet(d) >= 0 ? '#4ade80' : '#f87171' }}>
                        {fmtEur(pickNet(d), true)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <div style={{ overflowX: 'auto', maxHeight: 340, borderRadius: 10, border: '1px solid rgba(255,255,255,0.07)' }}>
              <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12, fontVariantNumeric: 'tabular-nums' }}>
                <thead>
                  <tr style={{ background: 'rgba(255,255,255,0.05)' }}>
                    <th style={{ padding: '8px 10px', textAlign: 'left', color: 'var(--text-muted)' }}>Kuukausi</th>
                    <th style={{ padding: '8px 10px', textAlign: 'right', color: 'var(--text-muted)' }}>Päiviä</th>
                    <th style={{ padding: '8px 10px', textAlign: 'right', color: 'var(--text-muted)' }}>Puretun lataushinta</th>
                    <th style={{ padding: '8px 10px', textAlign: 'right', color: 'var(--text-muted)' }}>Oma säästö</th>
                    <th style={{ padding: '8px 10px', textAlign: 'right', color: 'var(--text-muted)' }}>Myyntituotto</th>
                    <th style={{ padding: '8px 10px', textAlign: 'right', color: 'var(--text-muted)' }}>Syklit</th>
                    <th style={{ padding: '8px 10px', textAlign: 'right', color: 'var(--text-muted)' }}>Realisoitunut netto</th>
                  </tr>
                </thead>
                <tbody>
                  {(profit?.months || []).map((m) => (
                    <tr key={m.month} style={{ borderBottom: '1px solid rgba(255,255,255,0.05)' }}>
                      <td style={{ padding: '7px 10px', fontWeight: 600 }}>{m.month}</td>
                      <td style={{ padding: '7px 10px', textAlign: 'right' }}>{m.days_count}</td>
                      <td style={{ padding: '7px 10px', textAlign: 'right', color: '#f87171' }}>-{(m.realized_cogs_eur ?? m.charge_cost_eur).toFixed(2)} €</td>
                      <td style={{ padding: '7px 10px', textAlign: 'right', color: '#fb923c' }}>+{m.self_consume_savings_eur.toFixed(2)} €</td>
                      <td style={{ padding: '7px 10px', textAlign: 'right', color: '#c084fc' }}>+{m.feed_in_revenue_eur.toFixed(2)} €</td>
                      <td style={{ padding: '7px 10px', textAlign: 'right' }}>{m.cycles.toFixed(1)}</td>
                      <td style={{ padding: '7px 10px', textAlign: 'right', fontWeight: 700, color: pickNet(m) >= 0 ? '#4ade80' : '#f87171' }}>
                        {fmtEur(pickNet(m), true)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>

      {/* Row 3: Interactive Savings, Annual Yield & Payback Calculator (ROI Simulator) */}
      <div className="card">
        <div className="card-header" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 10 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <span className="card-icon">🧮</span>
            <span className="card-title">Vuosituotto- & Takaisinmaksulaskuri (ROI-simulaattori)</span>
          </div>
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            <button type="button" className="btn btn-xs btn-secondary" onClick={() => applyPreset('conservative')}>
              🌿 Varovainen
            </button>
            <button type="button" className="btn btn-xs btn-secondary" onClick={() => applyPreset('realistic')}>
              ⚡ Realistinen
            </button>
            <button type="button" className="btn btn-xs btn-secondary" onClick={() => applyPreset('volatile')}>
              🔥 Volatiili
            </button>
          </div>
        </div>

        <div className="card-body" style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
          {/* Result Summary Strip */}
          <div className="metrics-grid metrics-grid-4">
            <div
              className="metric-box"
              style={{
                borderColor: 'rgba(74,222,128,0.4)',
                background: 'linear-gradient(145deg, rgba(74,222,128,0.12) 0%, rgba(15,23,42,0.85) 100%)',
              }}
            >
              <span className="metric-label">💰 Arvioitu vuosituotto</span>
              <span className="metric-value" style={{ fontSize: 24, color: '#4ade80' }}>
                {simResult.annualNetEur >= 0 ? '+' : ''}
                {Math.round(simResult.annualNetEur).toLocaleString('fi-FI')}
                <span className="metric-unit">€/v</span>
              </span>
              <span style={{ fontSize: 11.5, color: 'var(--text-secondary)', fontVariantNumeric: 'tabular-nums' }}>
                ~{Math.round(simResult.monthlyNetEur)} €/kk · {simResult.dailyTotalNetEur.toFixed(2)} €/vrk
              </span>
            </div>

            <div className="metric-box">
              <span className="metric-label">🏠 Oma käyttö vs 💸 Myynti</span>
              <span className="metric-value" style={{ fontSize: 16 }}>
                <span style={{ color: '#fb923c' }}>{Math.round(simResult.annualSelfNetEur)} €</span>
                <span style={{ color: 'var(--text-muted)', margin: '0 4px' }}>/</span>
                <span style={{ color: '#c084fc' }}>{Math.round(simResult.annualFeedInNetEur)} €</span>
              </span>
              <span style={{ fontSize: 11.5, color: 'var(--text-muted)', fontVariantNumeric: 'tabular-nums' }}>
                Ero: oma +{simResult.selfSpreadCents.toFixed(1)} snt · myynti +{simResult.feedInSpreadCents.toFixed(1)} snt
              </span>
            </div>

            <div className="metric-box">
              <span className="metric-label">⏱️ Takaisinmaksuaika</span>
              <span className="metric-value" style={{ fontSize: 22, color: '#38bdf8' }}>
                {simResult.paybackYears != null ? `${simResult.paybackYears.toFixed(1)}` : '—'}
                <span className="metric-unit">vuotta</span>
              </span>
              <span style={{ fontSize: 11.5, color: 'var(--text-muted)', fontVariantNumeric: 'tabular-nums' }}>
                {simResult.roiPct != null ? `Vuosituotto (ROI): ${simResult.roiPct.toFixed(1)} %` : 'Syötä hankintahinta'}
              </span>
            </div>

            <div className="metric-box">
              <span className="metric-label">⚡ Laskennalliset rajahinnat</span>
              <span className="metric-value" style={{ fontSize: 15, color: '#facc15' }}>
                {simResult.nightBuyCents.toFixed(1)} → {simResult.dayBuySavedCents.toFixed(1)} snt
              </span>
              <span style={{ fontSize: 11.5, color: 'var(--text-muted)', fontVariantNumeric: 'tabular-nums' }}>
                Kulumisen jälkeen: {Math.round(simResult.annualAfterWearEur)} €/v
              </span>
            </div>
          </div>

          {/* Interactive Simulator Sliders / Inputs */}
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: 14 }}>
            <div>
              <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12, marginBottom: 4 }}>
                <span style={{ color: 'var(--text-secondary)' }}>Käytettävä kapasiteetti / sykli</span>
                <strong style={{ color: '#4ade80', fontVariantNumeric: 'tabular-nums' }}>{simUsableKwh.toFixed(1)} kWh</strong>
              </div>
              <input
                type="range"
                min="5"
                max="40"
                step="0.5"
                value={simUsableKwh}
                onChange={(e) => setSimUsableKwh(parseFloat(e.target.value))}
                style={{ width: '100%' }}
              />
            </div>

            <div>
              <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12, marginBottom: 4 }}>
                <span style={{ color: 'var(--text-secondary)' }}>Syklejä vuorokaudessa</span>
                <strong style={{ color: '#38bdf8', fontVariantNumeric: 'tabular-nums' }}>{simCyclesPerDay.toFixed(2)} / vrk</strong>
              </div>
              <input
                type="range"
                min="0.3"
                max="1.6"
                step="0.05"
                value={simCyclesPerDay}
                onChange={(e) => setSimCyclesPerDay(parseFloat(e.target.value))}
                style={{ width: '100%' }}
              />
            </div>

            <div>
              <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12, marginBottom: 4 }}>
                <span style={{ color: 'var(--text-secondary)' }}>Oma käyttö / Myynti</span>
                <strong style={{ color: '#c084fc', fontVariantNumeric: 'tabular-nums' }}>
                  {simSelfConsumeSharePct}% / {100 - simSelfConsumeSharePct}%
                </strong>
              </div>
              <input
                type="range"
                min="0"
                max="100"
                step="5"
                value={simSelfConsumeSharePct}
                onChange={(e) => setSimSelfConsumeSharePct(parseInt(e.target.value, 10))}
                style={{ width: '100%' }}
              />
            </div>

            <div>
              <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12, marginBottom: 4 }}>
                <span style={{ color: 'var(--text-secondary)' }}>Yölataus spot (ALV 0%)</span>
                <strong style={{ color: '#4ade80', fontVariantNumeric: 'tabular-nums' }}>{simNightSpotCents.toFixed(1)} snt</strong>
              </div>
              <input
                type="range"
                min="0"
                max="12"
                step="0.5"
                value={simNightSpotCents}
                onChange={(e) => setSimNightSpotCents(parseFloat(e.target.value))}
                style={{ width: '100%' }}
              />
            </div>

            <div>
              <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12, marginBottom: 4 }}>
                <span style={{ color: 'var(--text-secondary)' }}>Päiväpurku spot (ALV 0%)</span>
                <strong style={{ color: '#fb923c', fontVariantNumeric: 'tabular-nums' }}>{simDaySpotCents.toFixed(1)} snt</strong>
              </div>
              <input
                type="range"
                min="3"
                max="30"
                step="0.5"
                value={simDaySpotCents}
                onChange={(e) => setSimDaySpotCents(parseFloat(e.target.value))}
                style={{ width: '100%' }}
              />
            </div>

            <div>
              <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12, marginBottom: 4 }}>
                <span style={{ color: 'var(--text-secondary)' }}>Myyntipiikki spot (ALV 0%)</span>
                <strong style={{ color: '#c084fc', fontVariantNumeric: 'tabular-nums' }}>{simPeakFeedInSpotCents.toFixed(1)} snt</strong>
              </div>
              <input
                type="range"
                min="6"
                max="50"
                step="0.5"
                value={simPeakFeedInSpotCents}
                onChange={(e) => setSimPeakFeedInSpotCents(parseFloat(e.target.value))}
                style={{ width: '100%' }}
              />
            </div>
          </div>

          {/* Saved Acquisition Cost (ROI Tracker) */}
          <form
            onSubmit={handleSaveInvestment}
            style={{
              display: 'flex',
              alignItems: 'flex-end',
              justifyContent: 'space-between',
              flexWrap: 'wrap',
              gap: 12,
              paddingTop: 12,
              borderTop: '1px solid rgba(255,255,255,0.07)',
            }}
          >
            <div style={{ flex: '1 1 260px', fontSize: 12, color: 'var(--text-muted)' }}>
              <div>
                Käytetyt Kotiälyn tariffit: ALV <strong>{profit?.pricing.vatPercent ?? 25.5} %</strong> · Marginaali <strong>{profit?.pricing.marginCentsKwh ?? 0.286} snt</strong> · Yö/Päiväsiirto <strong>{profit?.pricing.transferNightCentsKwh ?? 3.12} / {profit?.pricing.transferDayCentsKwh ?? 5.11} snt</strong> · Hyötysuhde <strong>{Math.round((profit?.pricing.roundTripEfficiency ?? 0.88) * 100)} %</strong>.
              </div>
              {inv && inv.investmentEur > 0 && (
                <div style={{ marginTop: 6 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11.5, marginBottom: 4 }}>
                    <span>Toteutunut kuoletus: <strong style={{ color: '#4ade80' }}>{inv.recoveredEur.toFixed(2)} € / {inv.investmentEur.toFixed(0)} €</strong></span>
                    <strong style={{ color: '#38bdf8' }}>{(inv.recoveredPct ?? 0).toFixed(2)} %</strong>
                  </div>
                  <div style={{ height: 7, borderRadius: 99, background: 'rgba(255,255,255,0.08)', overflow: 'hidden' }}>
                    <div
                      style={{
                        width: `${Math.min(100, Math.max(0, inv.recoveredPct ?? 0))}%`,
                        height: '100%',
                        background: 'linear-gradient(90deg, #38bdf8, #4ade80)',
                      }}
                    />
                  </div>
                </div>
              )}
            </div>

            <div style={{ display: 'flex', alignItems: 'flex-end', gap: 8, flexWrap: 'wrap' }}>
              <div>
                <label className="form-label">Akkujärjestelmän hankintahinta (€)</label>
                <input
                  type="number"
                  min="0"
                  max="200000"
                  step="100"
                  value={investmentDraft}
                  onChange={(e) => {
                    setInvestmentDraft(e.target.value);
                    const n = parseFloat(e.target.value);
                    if (isFinite(n) && n >= 0) setSimInvestmentEur(n);
                  }}
                  style={{ width: 150 }}
                />
              </div>
              {!readOnly && (
                <button type="submit" disabled={saving} className="btn btn-sm btn-primary">
                  {saving ? 'Tallennetaan...' : '💾 Tallenna ROI-seurantaan'}
                </button>
              )}
            </div>
          </form>
        </div>
      </div>
    </div>
  );
};
