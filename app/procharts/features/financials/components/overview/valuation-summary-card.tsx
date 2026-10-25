'use client';

import {
  describeDonutFigures,
  labelChartWithFigures,
} from '@/features/financials/lib/chart-figure-text';
import { ChartLegend, SideLegend } from '@/features/financials/components/charts/chart-legend';
import { DonutChart } from '@/features/financials/components/charts/donut-chart';
import {
  OverviewCardFrame,
  readCardMessage,
} from '@/features/financials/components/overview/overview-card';
import {
  buildValuationSummaryArcs,
  buildValuationSummaryRows,
  buildValuationSummaryTrack,
  VALUATION_SUMMARY_LEGEND,
} from '@/features/financials/lib/overview/overview-chart-inputs';
import type { OverviewCard, ValuationSummaryModel } from '@/features/financials/types';

/**
 * Summary (TradingView): market cap in the centre of a wide track, TTM revenue and net income as
 * percent-of-market-cap arcs on two rings, P/E and P/S beside it, the chip legend under the donut.
 * The donut's name carries the figures its tooltips print, which no other Overview text does.
 */
export function ValuationSummaryCard({ card }: { card: OverviewCard<ValuationSummaryModel> }) {
  const model = card.status === 'ready' ? card.model : null;
  const arcs = model ? buildValuationSummaryArcs(model) : [];
  const track = model ? buildValuationSummaryTrack(model) : undefined;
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
            <SideLegend rows={buildValuationSummaryRows(model)} />
          </div>
          <ChartLegend items={VALUATION_SUMMARY_LEGEND} />
        </>
      ) : null}
    </OverviewCardFrame>
  );
}
