import React, { useState, useEffect } from 'react';
import type { HeishamonState } from '../types/heishamon';
import { HydraulicDiagramPage } from './HydraulicDiagramPage';
import { PanasonicSettingsCard } from './PanasonicSettingsCard';
import { BatteryDiagramPage } from './BatteryDiagramPage';
import { VictronBatteryView } from './VictronBatteryView';
import { ApcStrategyPage } from './ApcStrategyPage';
import { SolarPlanPage } from './SolarPlanPage';
import { PageHeader } from './PageHeader';
import { SubTabBar } from './SubTabBar';
import { ErrorBoundary } from './ErrorBoundary';
import { useVictron } from '../hooks/useVictron';
import type { TrendTopicTarget } from './VariableTrendModal';

export type TechnicalSubTab = 'victron' | 'apc' | 'hydraulics' | 'battery' | 'solar-plan' | 'settings';

interface TechnicalAndSettingsPageProps {
  state: HeishamonState;
  initialSubTab?: TechnicalSubTab;
  onOpenTrend?: (target: TrendTopicTarget) => void;
  readOnly?: boolean;
}

const STORAGE_KEY = 'kotialy_technical_active_tab';

export const TechnicalAndSettingsPage: React.FC<TechnicalAndSettingsPageProps> = ({
  state,
  initialSubTab,
  onOpenTrend,
  readOnly = false,
}) => {
  const { status: victron } = useVictron();

  const [subTab, setSubTab] = useState<TechnicalSubTab>(() => {
    if (initialSubTab) return initialSubTab;
    if (typeof window !== 'undefined') {
      const h = (window.location.hash || '').toLowerCase();
      if (h.includes('apc')) return 'apc';
      if (h.includes('victron') || h.includes('akku')) return 'victron';
      if (h.includes('setting') || h.includes('asetus')) return 'settings';
      if (h.includes('sahkokaavio')) return 'battery';
      if (h.includes('hydraulic')) return 'hydraulics';
      if (h.includes('solar') || h.includes('aurinko')) return 'solar-plan';
    }
    try {
      const saved = localStorage.getItem(STORAGE_KEY) as TechnicalSubTab | null;
      if (saved === 'victron' || saved === 'apc' || saved === 'hydraulics' || saved === 'battery' || saved === 'solar-plan' || saved === 'settings') {
        return saved;
      }
    } catch {
      // ignore
    }
    return 'victron';
  });

  useEffect(() => {
    if (initialSubTab) {
      setSubTab(initialSubTab);
    }
  }, [initialSubTab]);

  const handleSelectTab = (tab: TechnicalSubTab) => {
    setSubTab(tab);
    try {
      localStorage.setItem(STORAGE_KEY, tab);
    } catch {
      // ignore
    }
  };

  const victronBadge =
    victron?.connected && victron.battery.soc !== null
      ? `${victron.battery.soc.toFixed(0)}%`
      : undefined;

  return (
    <div className="page-stack">
      <PageHeader
        icon="🛠️"
        title="Tekniikka & Akku"
        subtitle="Victron Venus OS -akusto, APC-pörssiohjaus, putkiston hydraulikaavio, sähkökaavio ja Panasonic-asetusmuistio"
      />

      <SubTabBar<TechnicalSubTab>
        activeTab={subTab}
        onSelect={handleSelectTab}
        ariaLabel="Teknisen tilan näkymät"
        tabs={[
          { id: 'victron', label: 'Victron Akusto (Live)', icon: '🔋', badge: victronBadge, accentColor: '#4ade80' },
          { id: 'apc', label: 'APC-Strategia', icon: '⚡', accentColor: '#10b981' },
          { id: 'hydraulics', label: 'Hydraulikaavio', icon: '🛠️', accentColor: '#22d3ee' },
          { id: 'battery', label: 'Sähkö- ja akkukaavio', icon: '📐', accentColor: '#10b981' },
          { id: 'solar-plan', label: 'Aurinkovoimala (Osto)', icon: '☀️', accentColor: '#facc15' },
          { id: 'settings', label: 'Asetusmuistio', icon: '⚙️', accentColor: '#c084fc' },
        ]}
      />

      {subTab === 'victron' && (
        <ErrorBoundary>
          <VictronBatteryView onOpenTrend={onOpenTrend} readOnly={readOnly} />
        </ErrorBoundary>
      )}

      {subTab === 'apc' && (
        <ErrorBoundary>
          <ApcStrategyPage readOnly={readOnly} embedded />
        </ErrorBoundary>
      )}

      {subTab === 'hydraulics' && (
        <ErrorBoundary>
          <HydraulicDiagramPage state={state} readOnly={readOnly} />
        </ErrorBoundary>
      )}

      {subTab === 'battery' && (
        <ErrorBoundary>
          <BatteryDiagramPage />
        </ErrorBoundary>
      )}

      {subTab === 'solar-plan' && (
        <ErrorBoundary>
          <SolarPlanPage />
        </ErrorBoundary>
      )}

      {subTab === 'settings' && (
        <ErrorBoundary>
          <PanasonicSettingsCard state={state} />
        </ErrorBoundary>
      )}
    </div>
  );
};
