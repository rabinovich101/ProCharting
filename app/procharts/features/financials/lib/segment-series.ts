/**
 * The segment series rules the Segments tab and the Overview Segment revenue cards share
 * (design/DESIGN.md § Financials view; TradingView's measured behaviour):
 * - a negative value is not charted: it reads as `null` everywhere a view model looks (chart, axis,
 *   tooltip, legend, table); zero is a value;
 * - a label with no value `>= 0` in any year is dropped;
 * - the stored series order is TradingView's legend order and is kept;
 * - series n takes TradingView's 19-colour cycle.
 * Pure.
 */
import type {
  TradingViewSegmentBreakdown,
  TradingViewSegmentSeries,
} from '../../../../../packages/scanner-core/src/financials/document.ts';

/** TradingView's segment palette length: `--viz-series-1` … `--viz-series-19`, then it wraps. */
export const SEGMENT_SERIES_COLOR_COUNT = 19;

/**
 * The colour token of the n-th series (1-based): `--viz-series-((n − 1) mod 19 + 1)`, the bare
 * custom property name every chart component wraps in `var()`.
 */
export const resolveSeriesColorVar = (seriesNumber: number): string =>
  `--viz-series-${((seriesNumber - 1) % SEGMENT_SERIES_COLOR_COUNT) + 1}`;

/** A breakdown's charted part: its periods, and the series with negatives as `null`. */
export interface ChartedSegments {
  /** Oldest → newest, as stored. */
  periods: string[];
  /** Stored order; every series has a value `>= 0` in some period. */
  series: TradingViewSegmentSeries[];
}

/** Applies the negative rule to a stored breakdown, keeping its periods and series order. */
export const readChartedSegments = (breakdown: TradingViewSegmentBreakdown): ChartedSegments => ({
  periods: breakdown.periods,
  series: breakdown.series.flatMap((series): TradingViewSegmentSeries[] => {
    const values = series.values.map((value) => (value !== null && value >= 0 ? value : null));
    return values.some((value) => value !== null) ? [{ label: series.label, values }] : [];
  }),
});
