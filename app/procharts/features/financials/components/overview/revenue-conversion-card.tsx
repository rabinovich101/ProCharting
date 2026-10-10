'use client';

import { WaterfallChart } from '@/features/financials/components/charts/waterfall-chart';
import { CardToggle, useCardPeriod } from '@/features/financials/components/overview/card-toggle';
import {
  OverviewCardFrame,
  readCardMessage,
} from '@/features/financials/components/overview/overview-card';
import type {
  OverviewCard,
  PeriodModels,
  RevenueConversionModel,
} from '@/features/financials/types';

const TITLE = 'Revenue to profit conversion';

/**
 * Revenue to profit conversion: the latest fiscal year's (or quarter's) waterfall from revenue to
 * net income, with a right value axis and no legend. A mode whose latest period lacks the cost
 * lines is disabled.
 */
export function RevenueConversionCard({
  card,
}: {
  card: OverviewCard<PeriodModels<RevenueConversionModel>>;
}) {
  const { period, availablePeriods, model, handlePeriodChange } = useCardPeriod(
    card.status === 'ready' ? card.model : null,
  );
  return (
    <OverviewCardFrame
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
          steps={model.steps.map((step) => ({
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
