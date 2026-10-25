import { useState, type ReactNode } from 'react';

import type {
  CardChartModel,
  FinancialPositionModel,
  FinancialsPeriodMode,
  OverviewCard,
  PeriodModels,
} from '../../../../procharts/features/financials/types.ts';
import { listCardPeriods, readCardMessage, resolveCardPeriod } from '../lib/financials-view-models';
import { BarLineChart } from './charts/bar-line-chart';
import { FinCard } from './fin-section';
import { CardToggle } from './period-controls';

/**
 * A card with the Annual | Quarterly toggle (the web's `useCardPeriod` and `OverviewCardFrame`):
 * Annual until the reader picks, or the card's only mode. An unavailable card keeps its title over
 * its line and drops the toggle. The chart is keyed on the mode, so a switch draws it afresh with
 * nothing selected.
 */
function PeriodToggleCard<Model>({
  title,
  card,
  testID,
  renderChart,
}: {
  title: string;
  card: OverviewCard<PeriodModels<Model>>;
  testID?: string;
  renderChart: (model: Model, period: FinancialsPeriodMode) => ReactNode;
}): React.JSX.Element {
  const [selectedPeriod, setSelectedPeriod] = useState<FinancialsPeriodMode>('annual');
  const models = card.status === 'ready' ? card.model : null;
  const availablePeriods = listCardPeriods(models);
  const period = resolveCardPeriod(selectedPeriod, availablePeriods);
  const model = models?.[period] ?? null;
  return (
    <FinCard
      testID={testID}
      title={title}
      unavailableMessage={readCardMessage(card)}
      controlKind="toggle"
      control={
        <CardToggle
          testID={testID ? `${testID}-period` : undefined}
          value={period}
          availablePeriods={availablePeriods}
          onPeriodChange={setSelectedPeriod}
        />
      }
    >
      {model === null ? null : renderChart(model, period)}
    </FinCard>
  );
}

/**
 * A bar/line card with the toggle: Valuation ratios, Performance, Debt level and coverage. The
 * chart (161 on the card frame) draws its own chips 8 under it and names `${title}, ${period}`
 * with every figure.
 */
export function PeriodChartCard({
  title,
  card,
  testID,
}: {
  title: string;
  card: OverviewCard<PeriodModels<CardChartModel>>;
  testID?: string;
}): React.JSX.Element {
  return (
    <PeriodToggleCard
      title={title}
      card={card}
      testID={testID}
      renderChart={(model, period) => (
        <BarLineChart
          key={period}
          testID={testID ? `${testID}-chart` : undefined}
          title={`${title}, ${period}`}
          columns={model.columns}
          series={model.series}
          currency={model.currency}
        />
      )}
    />
  );
}

const FINANCIAL_POSITION_TITLE = 'Financial position analysis';

/**
 * Financial position analysis: assets against liabilities, short term and long term, at the latest
 * fiscal year or quarter, with the toggle. The two category columns keep proportional labels that
 * never wrap and abutting bars; the name carries the period ("Financial position analysis, 2025").
 */
export function FinancialPositionCard({
  card,
  testID,
}: {
  card: OverviewCard<PeriodModels<FinancialPositionModel>>;
  testID?: string;
}): React.JSX.Element {
  return (
    <PeriodToggleCard
      title={FINANCIAL_POSITION_TITLE}
      card={card}
      testID={testID}
      renderChart={(model, period) => (
        <BarLineChart
          key={period}
          testID={testID ? `${testID}-chart` : undefined}
          title={`${FINANCIAL_POSITION_TITLE}, ${model.periodLabel}`}
          columns={model.chart.columns}
          series={model.chart.series}
          currency={model.chart.currency}
          hasCategoryColumns
        />
      )}
    />
  );
}

/**
 * A payer's Dividend history: annual dividends per share (bars) and the yield at each fiscal-year
 * end (line) on the card frame, no toggle (annual only).
 */
export function DividendHistoryCard({
  card,
  testID,
}: {
  card: OverviewCard<CardChartModel>;
  testID?: string;
}): React.JSX.Element {
  const model = card.status === 'ready' ? card.model : null;
  return (
    <FinCard testID={testID} title="Dividend history" unavailableMessage={readCardMessage(card)}>
      {model === null ? null : (
        <BarLineChart
          testID={testID ? `${testID}-chart` : undefined}
          title="Dividend history, annual"
          columns={model.columns}
          series={model.series}
          currency={model.currency}
        />
      )}
    </FinCard>
  );
}
