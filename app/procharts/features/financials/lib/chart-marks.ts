/**
 * The marks of the Financials charts (design/gallery/components/financials-charts.html): point and
 * dot radii, the dot plot's legend, the waterfall's slot and hatch, the donut track's swatch and
 * the large frame with centred y labels. The web charts and the native app's draw from these, so
 * both read the same numbers. Pure.
 */
import type { ChartLegendItem } from '../types.ts';
import { LARGE_FRAME, type ChartFrame } from './chart-frame.ts';
import type { BarSlotOptions } from './scale.ts';

/** Card line points: r 2.5 with a 1.5 stroke on the page tone (tv-04). */
export const CARD_POINT_RADIUS = 2.5;
/** Large line points: r 4.5 with a 3 stroke (financials-charts.html, Dividends tab). */
export const LARGE_POINT_RADIUS = 4.5;

/**
 * The dot plot's estimate ring: 16 outer, a 1px stroke with nothing inside, so the rules show
 * through.
 */
export const DOT_PLOT_RING_RADIUS = 7.5;
/** The dot plot's actual dot: 16 across, covering the ring. */
export const DOT_PLOT_DOT_RADIUS = 8;

/** The dot plot's legend: the actual's beat dot, the estimate's hollow ring. */
export const DOT_PLOT_LEGEND_ITEMS: readonly ChartLegendItem[] = [
  { id: 'actual', label: 'Actual', colorVar: '--viz-beat' },
  { id: 'estimate', label: 'Estimate', colorVar: null },
];

/** Waterfall columns: 3px padding, one square 40px bar centred. */
export const WATERFALL_SLOT: Readonly<BarSlotOptions> = { columnPadding: 3, barCap: 40 };
/** The waterfall hatch's 12px period, rotated 45°. */
export const WATERFALL_HATCH_PERIOD = 12;

/** The Valuation summary track's tooltip dot: TradingView's grey Market Cap swatch. */
export const DONUT_TRACK_COLOR_VAR = '--viz-estimate-mark';

/**
 * The large frame with its y labels centred on their rule, as financials-charts.html's large chart
 * draws them: the Earnings tab, the Segments tab and the Dividends tab's paged chart. Statements
 * and Statistics keep the Statements specimen's 1px offset (`LARGE_FRAME`).
 */
export const CENTRED_LABEL_FRAME: ChartFrame = { ...LARGE_FRAME, tickLabelOffset: 0 };
