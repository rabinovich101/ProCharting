/**
 * The Overview's Segment revenue cards (design/DESIGN.md § Financials view, Overview Segment
 * revenue; TradingView's measured overview rule): one donut per breakdown for its newest period.
 * Pure.
 */
import type { DonutArcInput } from '@/features/financials/components/charts/chart-types';
import {
  buildUnavailableCard,
  SEGMENT_REVENUE_COPY,
  TRADINGVIEW_UNAVAILABLE_COPY,
} from '@/features/financials/lib/overview/overview-copy';
import type { QuoteBlockState, QuoteSegmentsBlock } from '@/features/financials/lib/quote-document';
import { resolveSeriesColorVar } from '@/features/financials/lib/segment-series';
import type { OverviewCard, SegmentRevenueCardModel } from '@/features/financials/types';
import { formatCompactFigure, formatPercentFigure } from '@/lib/financial-number-format';

import type { TradingViewQuoteSegments } from '../../../../../../packages/scanner-core/src/financials/document.ts';

export type SegmentBreakdownKey = keyof TradingViewQuoteSegments;

const BREAKDOWN_NAMES: Record<SegmentBreakdownKey, string> = {
  bySource: 'Revenue by source',
  byCountry: 'Revenue by country',
};

const NOT_REPORTED_COPY: Record<SegmentBreakdownKey, string> = {
  bySource: SEGMENT_REVENUE_COPY.bySourceNotReported,
  byCountry: SEGMENT_REVENUE_COPY.byCountryNotReported,
};

/**
 * TradingView's donut percent: up to two decimals, trailing zeros dropped ("43%", "39.9%",
 * "0.27%"). `formatPercentFigure` always prints two decimals, so only those can be stripped.
 */
export const formatSegmentPercent = (share: number): string =>
  formatPercentFigure(share).replace(/\.?0+%$/, '%');

/**
 * One breakdown's card. Only the newest period counts: its values above zero, largest first,
 * coloured by that rank. An arc is the value's share of the positive sum; the percent printed in
 * the tooltip and the accessible name is TradingView's, the value over the sum of every value of
 * the period, negatives included (JPM's 78.45 B reads 43% on a 42.27% arc). A breakdown that is not
 * `ok`, or whose newest period has no value above zero, shows the card's line.
 */
export const buildSegmentRevenueCard = (
  state: QuoteBlockState<QuoteSegmentsBlock>,
  breakdownKey: SegmentBreakdownKey,
): OverviewCard<SegmentRevenueCardModel> => {
  if (state.status === 'loading') return { status: 'loading' };
  if (state.status === 'unavailable') {
    return buildUnavailableCard(
      'source-unavailable',
      state.reason === 'not-stored-yet'
        ? SEGMENT_REVENUE_COPY.notStoredYet
        : TRADINGVIEW_UNAVAILABLE_COPY,
    );
  }
  const { currency, segments } = state.block;
  const breakdown = segments[breakdownKey];
  const newestIndex = breakdown.periods.length - 1;
  const notReported = buildUnavailableCard<SegmentRevenueCardModel>(
    'not-reported',
    NOT_REPORTED_COPY[breakdownKey],
  );
  if (breakdown.status !== 'ok' || newestIndex < 0) return notReported;

  const entries = breakdown.series.flatMap((series) => {
    const value = series.values[newestIndex];
    return value === null || value === undefined ? [] : [{ label: series.label, value }];
  });
  const drawn = entries.filter((entry) => entry.value > 0).sort((a, b) => b.value - a.value);
  if (drawn.length === 0) return notReported;

  const positiveSum = drawn.reduce((sum, entry) => sum + entry.value, 0);
  const periodSum = entries.reduce((sum, entry) => sum + entry.value, 0);
  const arcs: DonutArcInput[] = drawn.map((entry, rank) => ({
    id: entry.label,
    label: entry.label,
    colorVar: resolveSeriesColorVar(rank + 1),
    share: (entry.value / positiveSum) * 100,
    valueText: formatCompactFigure(entry.value, { fixedSmallFigures: true }),
    unit: currency,
    shareText: periodSum > 0 ? formatSegmentPercent((entry.value / periodSum) * 100) : null,
  }));
  const periodLabel = breakdown.periods[newestIndex];
  return {
    status: 'ready',
    model: {
      periodLabel,
      arcs,
      legend: arcs.map(({ id, label, colorVar }) => ({ id, label, colorVar })),
      ariaLabel: `${BREAKDOWN_NAMES[breakdownKey]}, ${periodLabel}: ${arcs
        .map((arc) => `${arc.label} ${arc.shareText ?? arc.valueText}`)
        .join(', ')}`,
    },
  };
};
