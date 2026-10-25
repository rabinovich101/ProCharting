'use client';

import { SideLegend } from '@/features/financials/components/charts/chart-legend';
import { DonutChart } from '@/features/financials/components/charts/donut-chart';
import {
  OverviewCardFrame,
  readCardMessage,
} from '@/features/financials/components/overview/overview-card';
import {
  buildOwnershipArcs,
  buildOwnershipLegendRows,
  describeOwnership,
} from '@/features/financials/lib/overview/overview-chart-inputs';
import type { OverviewCard, OwnershipModel } from '@/features/financials/types';

/**
 * Ownership (TradingView): free float against closely held shares on a 160 donut, the total in the
 * centre, the side legend beside it. Without both counts every value is —.
 */
export function OwnershipCard({ card }: { card: OverviewCard<OwnershipModel> }) {
  const model = card.status === 'ready' ? card.model : null;
  return (
    <OverviewCardFrame title="Ownership" unavailableMessage={readCardMessage(card)}>
      {model ? (
        <div className="fin-donut-row">
          <DonutChart
            title={describeOwnership(model)}
            layout="segments"
            size={160}
            arcs={buildOwnershipArcs(model)}
            centerText={model.totalText}
          />
          <SideLegend rows={buildOwnershipLegendRows(model)} />
        </div>
      ) : null}
    </OverviewCardFrame>
  );
}
