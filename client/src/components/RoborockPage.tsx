import React from 'react';
import { PageHeader } from './PageHeader';
import { RoborockCard } from './RoborockCard';
import { ErrorBoundary } from './ErrorBoundary';

interface RoborockPageProps {
  readOnly?: boolean;
}

export const RoborockPage: React.FC<RoborockPageProps> = ({ readOnly = false }) => {
  return (
    <div className="page-stack">
      <PageHeader
        icon="🤖"
        title="Roborock Saros 20 Sonic"
        subtitle="Paikallinen lähiverkko-ohjaus, huonekohtainen siivous, huoltolaskurit ja Kotiälyn siivousautomaatio"
      />
      <ErrorBoundary>
        <RoborockCard readOnly={readOnly} />
      </ErrorBoundary>
    </div>
  );
};
