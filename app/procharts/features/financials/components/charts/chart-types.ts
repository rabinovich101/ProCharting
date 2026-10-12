/**
 * Props of the Financials chart primitives (design/gallery/components/financials-charts.html):
 * the card bar/line chart, the waterfalls, the donuts, the earnings dot plot, legends, and the
 * large grouped-bar chart's format options. Shared contract of the Phase 3 tabs; the primitives
 * themselves live beside this file.
 */
import type { ReactNode } from 'react';

import type {
  CardChartSeries,
  ChartColumn,
  StatementChartSeries,
  WaterfallStepKind,
} from '@/features/financials/types';

export type { CardChartSeries, ChartColumn };

/**
 * Bars and/or lines on a card (711 wide at a 1566 analysis area, fluid): periods or categories.
 * `large` is the Dividends tab's paged chart.
 */
export interface BarLineChartProps {
  /** Accessible name, e.g. "Performance, annual". */
  title: string;
  columns: readonly ChartColumn[];
  series: readonly CardChartSeries[];
  /** Tooltip unit for `money` and `per-share` ("USD"); ratios print "6.15x", percents "−8.39%". */
  currency: string | null;
  /** Financial position: category labels opt out of tabular figures (`.is-category`). */
  hasCategoryColumns?: boolean;
  /**
   * Default `card`: every column on the card frame. `large`: the large frame paged seven periods
   * from the newest between two pagers, the tooltip above the top rule. Both take TradingView's
   * axes over every column.
   */
  variant?: 'card' | 'large';
  /** `large` only, required there: 0 is the newest page. */
  pageFromNewest?: number;
  /** `large` only, required there. */
  onPageChange?: (pageFromNewest: number) => void;
}

/** A paged chart's visible window over its columns (`lib/page-window.ts`, `resolvePageWindow`). */
export interface PageWindow {
  /** The page shown, clamped to the pages there are; 0 is the newest. */
  page: number;
  /** First visible column index. */
  start: number;
  /** One past the last visible column index. */
  end: number;
  hasEarlier: boolean;
  hasLater: boolean;
}

/**
 * `components/charts/chart-pager.tsx`: `.fin-paged`, the "Earlier periods" and "Later periods"
 * pagers (`aria-disabled` at either end) with the plot between them.
 */
export interface ChartPagerProps {
  pageWindow: PageWindow;
  onPageChange: (pageFromNewest: number) => void;
  /** The `.fin-paged-plot`. */
  children: ReactNode;
}

/** `SeriesTooltipRow` (`chart-tooltip.tsx`): one series row of a two-column tooltip. */
export interface SeriesTooltipRowProps {
  label: string;
  /** The dot's colour; `null` draws no dot (the Earnings tab's Date and Surprise rows). */
  colorVar: string | null;
  /** The printed figure, "—" when missing. */
  text: string;
  /** "USD" after the figure; `null` prints none (ratios, percents, a missing value). */
  unit: string | null;
  /** A share after the figure in brackets ("94.85%"), as a donut segment prints it. */
  shareText?: string | null;
  /** `up` / `down` sets the beat or miss colour class on both the label and the value. */
  tone?: 'up' | 'down' | null;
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
  /**
   * Percent, signed; a non-zero share draws at least the chart's `minArcShare` (1 by default); a
   * negative one runs counter-clockwise.
   */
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
   * `segments`: consecutive arcs on one ring (Ownership, Dividend payout, Segment revenue).
   * `rings`: one arc per band on a track (Valuation summary).
   */
  layout: 'segments' | 'rings';
  size: 160 | 120;
  arcs: readonly DonutArcInput[];
  /** The centre text; absent draws none (Segment revenue). */
  centerText?: string;
  /** The `.is-series` centre (Dividend payout: `--viz-beat`). */
  centerColorVar?: string;
  /** Rings layout: the track's tooltip ("Market Cap", "8.99 B" and the unit "USD"). */
  track?: { label: string; valueText: string; unit?: string | null };
  /** Draws the track circle under the arcs; default `true`, `false` for Segment revenue. */
  hasTrack?: boolean;
  /** The shortest arc a non-zero share draws, in percent; default 1, 0 for Segment revenue. */
  minArcShare?: number;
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

/** GroupedBarChart's Phase 4 options (the Earnings tab); absent, the chart draws as before. */
export interface GroupedBarChartPhase4Props {
  /**
   * Index into `columns` of the first forecast period: the hatch and the FORECAST chip run from it
   * to the plot's right edge on any page that shows it. `null` or absent: no forecast zone.
   */
  forecastFromIndex?: number | null;
  /** The hovered column's tooltip body (index into `columns`), in place of the series rows. */
  renderTooltip?: (columnIndex: number) => ReactNode;
}

/**
 * GroupedBarChart's optional props, the Phase 4 options merged in; the defaults keep the
 * Statements and Statistics output identical.
 */
export interface GroupedBarChartFormatProps extends GroupedBarChartPhase4Props {
  /** Default `formatCompactFigure(value, { fixedSmallFigures: true })`. */
  formatValue?: (value: number) => string;
  /** Default: the `currency` prop. `null` prints no unit (Statistics). */
  unit?: string | null;
}

/**
 * `components/charts/stacked-bar-chart.tsx` (financials-segments.html): one breakdown's revenue,
 * one stacked bar per fiscal year, paged seven years from the newest.
 */
export interface StackedBarChartProps {
  /** The block title the accessible name starts with: "By source". */
  title: string;
  /** Oldest → newest; each series' values are aligned to it. */
  columns: readonly ChartColumn[];
  /** Series 1 first: it stacks at the bottom. Values are `null` where nothing is charted. */
  series: readonly StatementChartSeries[];
  /** ISO 4217, the unit after each tooltip figure. */
  currency: string;
  /** 0 is the newest page. */
  pageFromNewest: number;
  onPageChange: (pageFromNewest: number) => void;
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
