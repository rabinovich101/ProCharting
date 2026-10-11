'use client';

import { BarLineChart } from '@/features/financials/components/charts/bar-line-chart';
import { CardToggle, useCardPeriod } from '@/features/financials/components/overview/card-toggle';
import {
  OverviewCardFrame,
  readCardMessage,
} from '@/features/financials/components/overview/overview-card';
import type {
  FinancialPositionModel,
  OverviewCard,
  PeriodModels,
} from '@/features/financials/types';

const TITLE = 'Financial position analysis';

/**
 * Financial position analysis: assets against liabilities, short term and long term, at the latest
 * fiscal year (or quarter). The category labels are labels, not figures.
 */
export function FinancialPositionCard({
  card,
}: {
  card: OverviewCard<PeriodModels<FinancialPositionModel>>;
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
        <BarLineChart
          title={`${TITLE}, ${model.periodLabel}`}
          columns={model.chart.columns}
          series={model.chart.series}
          currency={model.chart.currency}
          hasCategoryColumns
        />
      ) : null}
    </OverviewCardFrame>
  );
}
