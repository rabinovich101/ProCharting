'use client';

import { ChartLegend, SideLegend } from '@/features/financials/components/charts/chart-legend';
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

/**
 * Summary (TradingView): market cap in the centre of a wide track, TTM revenue and net income as
 * percent-of-market-cap arcs on two rings, P/E and P/S beside it, the chip legend under the donut.
 */
export function ValuationSummaryCard({ card }: { card: OverviewCard<ValuationSummaryModel> }) {
  const model = card.status === 'ready' ? card.model : null;
  return (
    <OverviewCardFrame title="Summary" unavailableMessage={readCardMessage(card)}>
      {model ? (
        <>
          <div className="fin-donut-row">
            <DonutChart
              title={`Market cap ${model.marketCap.text} against revenue and net income`}
              layout="rings"
              size={160}
              arcs={[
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
              ]}
              centerText={model.marketCap.text}
              track={{
                label: 'Market Cap',
                valueText: model.marketCap.text,
                unit: readCurrencyUnit(model.marketCap, model.currency),
              }}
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
