'use client';

import { BarLineChart } from '@/features/financials/components/charts/bar-line-chart';
import { ChartLegend, SideLegend } from '@/features/financials/components/charts/chart-legend';
import { DonutChart } from '@/features/financials/components/charts/donut-chart';
import { FinancialsIcon } from '@/features/financials/components/financials-icons';
import {
  OverviewCardFrame,
  readCardMessage,
} from '@/features/financials/components/overview/overview-card';
import type {
  CardChartModel,
  DividendsSectionModel,
  DividendSummaryModel,
  OverviewCard,
} from '@/features/financials/types';

const PAYOUT_COLOR_VAR = '--viz-beat';
/** The retained arc fills the rest of the ring; its legend dot and tooltip swatch is the mark grey. */
const RETAINED_COLOR_VAR = '--viz-estimate';
const RETAINED_MARK_COLOR_VAR = '--viz-estimate-mark';

/**
 * The cards a Dividends section shows: a payer's summary and history, or the section card itself
 * (loading, unavailable, or the non-payer's quiet card), for the section's loading and one-line
 * rules.
 */
export const listDividendCards = (
  card: OverviewCard<DividendsSectionModel>,
): OverviewCard<unknown>[] =>
  card.status === 'ready' && card.model.kind === 'payer'
    ? [card.model.summary, card.model.history]
    : [card];

function DividendSummaryCard({ card }: { card: OverviewCard<DividendSummaryModel> }) {
  const model = card.status === 'ready' ? card.model : null;
  const retainedShare = model?.payoutShare == null ? null : Math.max(0, 100 - model.payoutShare);
  return (
    <OverviewCardFrame title="Dividend summary" unavailableMessage={readCardMessage(card)}>
      {model ? (
        <div className="fin-donut-row is-stacked">
          <div className="fin-donut-col">
            <DonutChart
              title={`Payout ratio (TTM) ${model.payoutText}`}
              layout="segments"
              size={120}
              arcs={[
                {
                  id: 'payout',
                  label: 'Payout ratio (TTM)',
                  colorVar: PAYOUT_COLOR_VAR,
                  share: model.payoutShare,
                  valueText: model.payoutText,
                },
                {
                  id: 'retained',
                  label: 'Earnings retained',
                  colorVar: RETAINED_COLOR_VAR,
                  share: retainedShare,
                  valueText: model.retainedText,
                  swatchColorVar: RETAINED_MARK_COLOR_VAR,
                },
              ]}
              centerText={model.payoutText}
              centerColorVar={PAYOUT_COLOR_VAR}
            />
            <ChartLegend
              items={[
                { id: 'retained', label: 'Earnings retained', colorVar: RETAINED_MARK_COLOR_VAR },
                { id: 'payout', label: 'Payout ratio (TTM)', colorVar: PAYOUT_COLOR_VAR },
              ]}
            />
          </div>
          <SideLegend
            rows={[
              { id: 'yield', label: 'Dividend yield TTM', valueText: model.yieldTtmText },
              { id: 'last-payment', label: 'Last payment', valueText: model.lastPaymentText },
              { id: 'ex-date', label: 'Last ex-dividend date', valueText: model.lastExDateText },
              {
                id: 'payment-date',
                label: 'Last payment date',
                valueText: model.lastPaymentDateText,
              },
            ]}
          />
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
