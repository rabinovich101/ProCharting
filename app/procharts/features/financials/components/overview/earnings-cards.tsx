'use client';

import type { DotPlotPointInput } from '@/features/financials/components/charts/chart-types';
import { DotPlotChart } from '@/features/financials/components/charts/dot-plot-chart';
import { CardToggle, useCardPeriod } from '@/features/financials/components/overview/card-toggle';
import {
  OverviewCardFrame,
  readCardMessage,
} from '@/features/financials/components/overview/overview-card';
import type {
  EarningsCardModel,
  EarningsPoint,
  OverviewCard,
  PeriodModels,
} from '@/features/financials/types';

/** "Next: Nov 5, 2026" → the muted key "Next:" and the ink value "Nov 5, 2026". */
export const splitMetaText = (text: string): { key: string; value: string } => {
  const index = text.indexOf(': ');
  return index < 0
    ? { key: '', value: text }
    : { key: text.slice(0, index + 1), value: text.slice(index + 2) };
};

/** An earnings point as the dot plot draws it and its tooltip prints it. */
export const toDotPoint = (point: EarningsPoint): DotPlotPointInput => ({
  id: point.period,
  label: point.label,
  actual: point.actual,
  estimate: point.estimate,
  isReported: point.isReported,
  tooltip: {
    dateText: point.dateText,
    actualText: point.actualText,
    estimateText: point.estimateText,
    surpriseText: point.surprise?.text ?? null,
    surprisePercentText: point.surprisePercent?.text ?? null,
    isBeat: point.isBeat,
  },
});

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
 * over hollow estimate rings. It opens on Quarterly; Annual is disabled until the quote document
 * gives it a reported year.
 */
function EarningsCard({ title, card }: EarningsCardProps) {
  const { period, availablePeriods, model, handlePeriodChange } = useCardPeriod(
    card.status === 'ready' ? card.model : null,
    'quarterly',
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
