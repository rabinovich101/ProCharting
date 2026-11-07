'use client';

import { DotPlotChart } from '@/features/financials/components/charts/dot-plot-chart';
import { CardToggle, useCardPeriod } from '@/features/financials/components/overview/card-toggle';
import {
  OverviewCardFrame,
  readCardMessage,
} from '@/features/financials/components/overview/overview-card';
import {
  splitMetaText,
  toDotPoint,
} from '@/features/financials/lib/overview/overview-chart-inputs';
import type { EarningsCardModel, OverviewCard, PeriodModels } from '@/features/financials/types';

// The overview UI tests import both from this file.
export { splitMetaText, toDotPoint };

/** A card head's meta: "Next: Nov 5, 2026", "Period: 2025". */
export function CardMeta({ text }: { text: string }) {
  const { key, value } = splitMetaText(text);
  return (
    <span className="fin-meta">
      {key ? `${key} ` : null}
      <span className="value">{value}</span>
    </span>
  );
}

interface EarningsCardProps {
  title: string;
  card: OverviewCard<PeriodModels<EarningsCardModel>>;
}

/**
 * One Earnings card (TradingView): the last four reported periods and the next one as actual dots
 * over hollow estimate rings. It opens on Annual, as TradingView's logged out (AAOI and KO,
 * 2026-11-06); until the quote document gives it a reported year Annual is disabled and the card
 * shows Quarterly.
 */
function EarningsCard({ title, card }: EarningsCardProps) {
  const { period, availablePeriods, model, handlePeriodChange } = useCardPeriod(
    card.status === 'ready' ? card.model : null,
  );
  return (
    <OverviewCardFrame
      title={title}
      unavailableMessage={readCardMessage(card)}
      meta={model?.nextReleaseText ? <CardMeta text={model.nextReleaseText} /> : null}
      toggle={
        <CardToggle
          value={period}
          availablePeriods={availablePeriods}
          onPeriodChange={handlePeriodChange}
        />
      }
    >
      {model ? (
        <DotPlotChart
          title={`${title}, ${period}, actual against estimate`}
          points={model.points.map(toDotPoint)}
          unit={model.currency}
        />
      ) : null}
    </OverviewCardFrame>
  );
}

interface EarningsCardsProps {
  revenue: OverviewCard<PeriodModels<EarningsCardModel>>;
  eps: OverviewCard<PeriodModels<EarningsCardModel>>;
}

/** The Earnings section's two cards: Revenue, then Earnings (EPS) with its next report date. */
export function EarningsCards({ revenue, eps }: EarningsCardsProps) {
  return (
    <div className="fin-cards">
      <EarningsCard title="Revenue" card={revenue} />
      <EarningsCard title="Earnings" card={eps} />
    </div>
  );
}
