/**
 * Props of the Financials chart primitives (design/gallery/components/financials-charts.html):
 * the card bar/line chart, the waterfalls, the donuts, the earnings dot plot, legends, and the
 * large grouped-bar chart's format options. Shared contract of the Phase 3 tabs; the primitives
 * themselves live beside this file.
 */
import type { CardChartSeries, ChartColumn, WaterfallStepKind } from '@/features/financials/types';

export type { CardChartSeries, ChartColumn };

/** Bars and/or lines on a card (711 wide at a 1566 analysis area, fluid): periods or categories. */
export interface BarLineChartProps {
  /** Accessible name, e.g. "Performance, annual". */
  title: string;
  columns: readonly ChartColumn[];
  series: readonly CardChartSeries[];
  /** Tooltip unit for `money` and `per-share` ("USD"); ratios print "6.15x", percents "−8.39%". */
  currency: string | null;
  /** Financial position: category labels opt out of tabular figures (`.is-category`). */
  hasCategoryColumns?: boolean;
}

export interface WaterfallChartStep {
  id: string;
  /** The x label; wraps at the column width in 16px lines. */
  label: string;
  tooltipLabel: string;
  kind: WaterfallStepKind;
  /** Signed delta for increase/decrease, the level for start/subtotal. */
  value: number | null;
  /** Capital structure: Debt stacks on Market cap in one column and takes `--viz-add`. */
  stacksOnPrevious?: boolean;
}

export interface WaterfallChartProps {
  title: string;
  /**
   * `card`: 711 × 193 with a right axis (Revenue to profit conversion). `split`: 345.5 × 131 with
   * no axis (Capital structure).
   */
  variant: 'card' | 'split';
  steps: readonly WaterfallChartStep[];
  currency: string | null;
}

export interface DonutArcInput {
  id: string;
  /** The tooltip label: "Revenue (TTM)". */
  label: string;
  colorVar: string;
  /** Percent, signed; a non-zero share draws at least 1; a negative one runs counter-clockwise. */
  share: number | null;
  /** The tooltip value without its unit or share: "595.97 M". */
  valueText: string;
  /** The tooltip unit after the value ("USD"), styled as a unit; absent or `null` for counts. */
  unit?: string | null;
  /** The share printed in brackets after the value ("94.85%"), with only the brackets un-tabular. */
  shareText?: string | null;
  /** The tooltip dot's colour when it differs from the arc's (Dividend payout's retained arc). */
  swatchColorVar?: string;
}

export interface DonutChartProps {
  title: string;
  /**
   * `segments`: consecutive arcs on one ring (Ownership, Dividend payout). `rings`: one arc per
   * band on a track (Valuation summary).
   */
  layout: 'segments' | 'rings';
  size: 160 | 120;
  arcs: readonly DonutArcInput[];
  centerText: string;
  /** The `.is-series` centre (Dividend payout: `--viz-beat`). */
  centerColorVar?: string;
  /** Rings layout: the track's tooltip ("Market Cap", "8.99 B" and the unit "USD"). */
  track?: { label: string; valueText: string; unit?: string | null };
}

export interface DotPlotPointInput {
  id: string;
  /** "Q3 '25". */
  label: string;
  actual: number | null;
  estimate: number | null;
  isReported: boolean;
  tooltip: {
    dateText: string | null;
    actualText: string | null;
    estimateText: string | null;
    surpriseText: string | null;
    surprisePercentText: string | null;
    isBeat: boolean | null;
  };
}

export interface DotPlotChartProps {
  title: string;
  points: readonly DotPlotPointInput[];
  unit: string | null;
}

/** GroupedBarChart's optional format props; the defaults keep the Statements output identical. */
export interface GroupedBarChartFormatProps {
  /** Default `formatCompactFigure(value, { fixedSmallFigures: true })`. */
  formatValue?: (value: number) => string;
  /** Default: the `currency` prop. `null` prints no unit (Statistics). */
  unit?: string | null;
}

export interface ChartLegendItem {
  id: string;
  label: string;
  /** `null` draws the hollow estimate ring (`.fin-dot.is-ring`). */
  colorVar: string | null;
}

export interface SideLegendRow {
  id: string;
  label: string;
  /** "80.53 M"; the component adds " (94.85%)" with `.fin-paren` when `shareText` is set. */
  valueText: string;
  shareText?: string;
  colorVar?: string;
  isTotal?: boolean;
}
