'use client';

import {
  describeDonutFigures,
  labelChartWithFigures,
} from '@/features/financials/components/charts/chart-figure-text';
import { ChartLegend, SideLegend } from '@/features/financials/components/charts/chart-legend';
import type {
  DonutArcInput,
  DonutChartProps,
} from '@/features/financials/components/charts/chart-types';
import { DonutChart } from '@/features/financials/components/charts/donut-chart';
import {
  OverviewCardFrame,
  readCardMessage,
} from '@/features/financials/components/overview/overview-card';
import type {
  FinancialsFigure,
  OverviewCard,
  ValuationSummaryModel,
} from '@/features/financials/types';

const REVENUE_COLOR_VAR = '--viz-series-1';
/** TradingView's red for net income, whatever its sign (DESIGN § Financials view, deviations). */
const NET_INCOME_COLOR_VAR = '--viz-miss';
const MARKET_CAP_COLOR_VAR = '--viz-estimate-mark';

/** A tooltip unit (an arc's or the track's): the currency, or none after "—". */
const readCurrencyUnit = (figure: FinancialsFigure, currency: string) =>
  figure.value === null ? null : currency;

/** TTM revenue and net income, one arc per ring. */
const buildArcs = (model: ValuationSummaryModel): DonutArcInput[] => [
  {
    id: 'revenue',
    label: 'Revenue (TTM)',
    colorVar: REVENUE_COLOR_VAR,
    share: model.revenueShare,
    valueText: model.revenueTtm.text,
    unit: readCurrencyUnit(model.revenueTtm, model.currency),
  },
  {
    id: 'net-income',
    label: 'Net income (TTM)',
    colorVar: NET_INCOME_COLOR_VAR,
    share: model.netIncomeShare,
    valueText: model.netIncomeTtm.text,
    unit: readCurrencyUnit(model.netIncomeTtm, model.currency),
  },
];

const buildTrack = (model: ValuationSummaryModel): NonNullable<DonutChartProps['track']> => ({
  label: 'Market Cap',
  valueText: model.marketCap.text,
  unit: readCurrencyUnit(model.marketCap, model.currency),
});

/**
 * Summary (TradingView): market cap in the centre of a wide track, TTM revenue and net income as
 * percent-of-market-cap arcs on two rings, P/E and P/S beside it, the chip legend under the donut.
 * The donut's name carries the figures its tooltips print, which no other Overview text does.
 */
export function ValuationSummaryCard({ card }: { card: OverviewCard<ValuationSummaryModel> }) {
  const model = card.status === 'ready' ? card.model : null;
  const arcs = model ? buildArcs(model) : [];
  const track = model ? buildTrack(model) : undefined;
  return (
    <OverviewCardFrame title="Summary" unavailableMessage={readCardMessage(card)}>
      {model ? (
        <>
          <div className="fin-donut-row">
            <DonutChart
              title={labelChartWithFigures('Summary', describeDonutFigures(arcs, track))}
              layout="rings"
              size={160}
              arcs={arcs}
              centerText={model.marketCap.text}
              track={track}
            />
            <SideLegend
              rows={[
                {
                  id: 'price-to-earnings',
                  label: 'Price to earning ratio (P/E)',
                  valueText: model.priceToEarnings.text,
                },
                {
                  id: 'price-to-sales',
                  label: 'Price to sales ratio (P/S)',
                  valueText: model.priceToSales.text,
                },
              ]}
            />
          </div>
          <ChartLegend
            items={[
              { id: 'market-cap', label: 'Market Cap', colorVar: MARKET_CAP_COLOR_VAR },
              { id: 'net-income', label: 'Net income', colorVar: NET_INCOME_COLOR_VAR },
              { id: 'revenue', label: 'Revenue', colorVar: REVENUE_COLOR_VAR },
            ]}
          />
        </>
      ) : null}
    </OverviewCardFrame>
  );
}
