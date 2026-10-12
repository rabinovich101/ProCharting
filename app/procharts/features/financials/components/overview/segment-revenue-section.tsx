'use client';

import { ChartLegend } from '@/features/financials/components/charts/chart-legend';
import { DonutChart } from '@/features/financials/components/charts/donut-chart';
import { CardMeta } from '@/features/financials/components/overview/earnings-cards';
import {
  OverviewCardFrame,
  readCardMessage,
} from '@/features/financials/components/overview/overview-card';
import type { OverviewCard, SegmentRevenueCardModel } from '@/features/financials/types';

interface SegmentRevenueCardProps {
  title: string;
  card: OverviewCard<SegmentRevenueCardModel>;
}

/**
 * One Segment revenue card (financials-overview.html): "Period: <year>" in the head, the newest
 * period's 160 donut (exact shares, no track, no centre text) and its chips under it. A card
 * without data keeps its head without the meta and shows its line.
 */
function SegmentRevenueCard({ title, card }: SegmentRevenueCardProps) {
  const model = card.status === 'ready' ? card.model : null;
  return (
    <OverviewCardFrame
      title={title}
      unavailableMessage={readCardMessage(card)}
      meta={model ? <CardMeta text={`Period: ${model.periodLabel}`} /> : null}
    >
      {model ? (
        <div className="fin-donut-stack">
          <DonutChart
            title={model.ariaLabel}
            layout="segments"
            size={160}
            arcs={model.arcs}
            hasTrack={false}
            minArcShare={0}
          />
          <ChartLegend items={model.legend} />
        </div>
      ) : null}
    </OverviewCardFrame>
  );
}

interface SegmentRevenueSectionProps {
  bySource: OverviewCard<SegmentRevenueCardModel>;
  byCountry: OverviewCard<SegmentRevenueCardModel>;
}

/** The Segment revenue section's two cards: By source/business, then By country. */
export function SegmentRevenueSection({ bySource, byCountry }: SegmentRevenueSectionProps) {
  return (
    <div className="fin-cards">
      <SegmentRevenueCard title="By source/business" card={bySource} />
      <SegmentRevenueCard title="By country" card={byCountry} />
    </div>
  );
}
