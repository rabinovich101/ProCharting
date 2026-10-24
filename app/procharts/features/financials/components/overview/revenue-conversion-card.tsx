'use client';

import { useRef } from 'react';

import { WaterfallChart } from '@/features/financials/components/charts/waterfall-chart';
import { CardToggle, useCardPeriod } from '@/features/financials/components/overview/card-toggle';
import {
  OverviewCardFrame,
  readCardMessage,
} from '@/features/financials/components/overview/overview-card';
import { useRevenueConversionFold } from '@/features/financials/hooks/use-revenue-conversion-fold';
import { foldRevenueConversionSteps } from '@/features/financials/lib/overview/overview-sec';
import type {
  OverviewCard,
  PeriodModels,
  RevenueConversionModel,
} from '@/features/financials/types';

const TITLE = 'Revenue to profit conversion';

/**
 * Revenue to profit conversion: the latest fiscal year's (or quarter's) waterfall from revenue to
 * net income, with a right value axis and no legend. A mode whose latest period lacks the cost
 * lines is disabled. Where TradingView draws it in five columns (a phone window of 567 or less; an
 * analysis area under 548 or of 958 to 1213) the steps from Gross profit to Net income fold into
 * Expenses & adjustments.
 */
export function RevenueConversionCard({
  card,
}: {
  card: OverviewCard<PeriodModels<RevenueConversionModel>>;
}) {
  const { period, availablePeriods, model, handlePeriodChange } = useCardPeriod(
    card.status === 'ready' ? card.model : null,
  );
  const cardRef = useRef<HTMLDivElement>(null);
  const isFolded = useRevenueConversionFold(cardRef);
  return (
    <OverviewCardFrame
      ref={cardRef}
      title={TITLE}
      unavailableMessage={readCardMessage(card)}
      toggle={
        <CardToggle
          value={period}
          availablePeriods={availablePeriods}
          onPeriodChange={handlePeriodChange}
        />
      }
    >
      {model ? (
        <WaterfallChart
          title={`${TITLE}, ${model.periodLabel}`}
          variant="card"
          steps={(isFolded ? foldRevenueConversionSteps(model.steps) : model.steps).map((step) => ({
            id: step.id,
            label: step.label,
            tooltipLabel: step.label,
            kind: step.kind,
            value: step.value,
          }))}
          currency={model.currency}
        />
      ) : null}
    </OverviewCardFrame>
  );
}
