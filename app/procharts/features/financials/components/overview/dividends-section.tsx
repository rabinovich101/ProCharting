'use client';

import { BarLineChart } from '@/features/financials/components/charts/bar-line-chart';
import { ChartLegend, SideLegend } from '@/features/financials/components/charts/chart-legend';
import { DonutChart } from '@/features/financials/components/charts/donut-chart';
import { FinancialsIcon } from '@/features/financials/components/financials-icons';
import {
  OverviewCardFrame,
  readCardMessage,
} from '@/features/financials/components/overview/overview-card';
import {
  buildDividendSummaryArcs,
  buildDividendSummaryRows,
  DIVIDEND_SUMMARY_COLOR_VARS,
  DIVIDEND_SUMMARY_LEGEND,
} from '@/features/financials/lib/overview/overview-chart-inputs';
import type {
  CardChartModel,
  DividendsSectionModel,
  DividendSummaryModel,
  OverviewCard,
} from '@/features/financials/types';

function DividendSummaryCard({ card }: { card: OverviewCard<DividendSummaryModel> }) {
  const model = card.status === 'ready' ? card.model : null;
  return (
    <OverviewCardFrame title="Dividend summary" unavailableMessage={readCardMessage(card)}>
      {model ? (
        <div className="fin-donut-row is-stacked">
          <div className="fin-donut-col">
            <DonutChart
              title={`Payout ratio (TTM) ${model.payoutText}`}
              layout="segments"
              size={120}
              arcs={buildDividendSummaryArcs(model)}
              centerText={model.payoutText}
              centerColorVar={DIVIDEND_SUMMARY_COLOR_VARS.payout}
            />
            <ChartLegend items={DIVIDEND_SUMMARY_LEGEND} />
          </div>
          <SideLegend rows={buildDividendSummaryRows(model)} />
        </div>
      ) : null}
    </OverviewCardFrame>
  );
}

function DividendHistoryCard({ card }: { card: OverviewCard<CardChartModel> }) {
  const model = card.status === 'ready' ? card.model : null;
  return (
    <OverviewCardFrame title="Dividend history" unavailableMessage={readCardMessage(card)}>
      {model ? (
        <BarLineChart
          title="Dividend history, annual"
          columns={model.columns}
          series={model.series}
          currency={model.currency}
        />
      ) : null}
    </OverviewCardFrame>
  );
}

/**
 * The Dividends section's body: a payer's Dividend summary (TradingView) and Dividend history
 * (annual dividends per share and the yield at each fiscal-year-end close), or, for a company that
 * never paid one, the settled fact as a quiet card.
 */
export function DividendsSection({ model }: { model: DividendsSectionModel }) {
  if (model.kind === 'non-payer') {
    return (
      <div className="fin-quiet-card">
        <FinancialsIcon name="no-dividends" />
        <div>
          <strong>No dividends</strong>
          <span>{model.message}</span>
        </div>
      </div>
    );
  }
  return (
    <div className="fin-cards">
      <DividendSummaryCard card={model.summary} />
      <DividendHistoryCard card={model.history} />
    </div>
  );
}
