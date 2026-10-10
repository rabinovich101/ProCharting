'use client';

import { SideLegend } from '@/features/financials/components/charts/chart-legend';
import { DonutChart } from '@/features/financials/components/charts/donut-chart';
import {
  OverviewCardFrame,
  readCardMessage,
} from '@/features/financials/components/overview/overview-card';
import type { DonutSegment, OverviewCard, OwnershipModel } from '@/features/financials/types';

/** For the accessible name: "80.53 M (94.85%)", or the value alone without a computable share. */
const formatSegmentText = (segment: DonutSegment) =>
  segment.share === null ? segment.valueText : `${segment.valueText} (${segment.shareText})`;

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
            title={`Ownership: ${model.segments
              .map((segment) => `${segment.label} ${formatSegmentText(segment)}`)
              .join(', ')}`}
            layout="segments"
            size={160}
            arcs={model.segments.map((segment) => ({
              id: segment.id,
              label: segment.label,
              colorVar: segment.colorVar,
              share: segment.share,
              valueText: segment.valueText,
              shareText: segment.share === null ? null : segment.shareText,
            }))}
            centerText={model.totalText}
          />
          <SideLegend
            rows={model.segments.map((segment) => ({
              id: segment.id,
              label: segment.label,
              valueText: segment.valueText,
              shareText: segment.share === null ? undefined : segment.shareText,
              colorVar: segment.colorVar,
            }))}
          />
        </div>
      ) : null}
    </OverviewCardFrame>
  );
}
