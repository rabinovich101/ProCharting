/**
 * The Segments tab's stacked bars (design/DESIGN.md § Financials view, Charts; financials-segments.html):
 * TradingView's bar width and column gap (every bar chart's), the page window (no pagers under seven
 * columns), the positive column totals the axis spans, and one column's stack. Pure, so the
 * specimens' numbers are unit-tested.
 */
import type { ChartColumn, PageWindow } from '../types.ts';
import { LARGE_FRAME, valueToY, type ChartFrame } from './chart-frame.ts';
import { describePeriodRange, PERIODS_PER_PAGE, resolvePageWindow } from './page-window.ts';
import {
  roundCoordinate,
  snapToDevicePixel,
  type BarSlotOptions,
  type ValueScale,
} from './scale.ts';

/**
 * The phone breakpoint (design/DESIGN.md § Breakpoints, Mobile ≤ 767px). globals.css applies the
 * Financials phone rules under `@media (max-width: 767px)`, which reads the same window width; the
 * column gap and the Revenue to profit fold read their phone rules on it too.
 */
export const PHONE_WINDOW_MAX_WIDTH = 767;

/** TradingView's `.stackWrap` bounds: `min-width: 3px; max-width: 116px`. */
export const STACKED_BAR_MIN_WIDTH = 3;
export const STACKED_BAR_MAX_WIDTH = 116;
/** The stack outline's top corner radius (`border-radius: 2px 2px 0 0`). */
export const STACKED_BAR_RADIUS = 2;
/** TradingView's widest column gap (`--details-chart-columns-gap`). */
export const STACKED_COLUMN_GAP = 48;

/** The gap's media-query steps, narrowest first: the first `maxWidth` the width fits wins. */
const NARROW_COLUMN_GAPS: readonly { maxWidth: number; gap: number }[] = [
  { maxWidth: 479, gap: 16 },
  { maxWidth: 767, gap: 24 },
  { maxWidth: 979, gap: 32 },
];

/**
 * TradingView's in-chart steps on the analysis area, widest first: its `Breakpoint` list (958,
 * 702, 300), the first `minWidth` the area reaches wins; under 300 the gap is 16.
 */
const AREA_COLUMN_GAPS: readonly { minWidth: number; gap: number }[] = [
  { minWidth: 958, gap: 48 },
  { minWidth: 702, gap: 32 },
  { minWidth: 300, gap: 24 },
];
const NARROWEST_COLUMN_GAP = 16;

/** The outline runs this far under the base, so only its top corners round. */
const OUTLINE_OVERHANG = 4;

/**
 * The column gap at TradingView's media-query steps: 48 above 979px, 32 at ≤979, 24 at ≤767, 16
 * at ≤479. Its phone pages read them on the window; its in-chart fund Profile on the analysis
 * area (a `content-container` query).
 */
export const resolveStackedColumnGap = (width: number): number =>
  NARROW_COLUMN_GAPS.find((step) => width <= step.maxWidth)?.gap ?? STACKED_COLUMN_GAP;

/** The stock Financials view's in-chart steps, or the fund Profile's container query. */
export type ColumnGapRule = 'stock' | 'fund';

interface ColumnGapInput {
  rule: ColumnGapRule;
  /** A window of 767px or less: the phone rules, which follow the window. */
  isPhoneWindow: boolean;
  windowWidth: number;
  /** The Financials view's width (`.fin-view`), the analysis area. */
  areaWidth: number;
}

/**
 * The column gap of every bar chart in the view, as TradingView's in-chart view sets it (measured
 * 2026-10-24). A phone window steps by the window: 24, 16 at ≤479. On a desktop window the stock
 * view steps by the analysis area: 48 from 958, 32 at 702–957, 24 at 300–701, 16 under 300. The
 * fund Profile steps the area at the media-query widths: 32 at ≤979, 24 at ≤767, 16 at ≤479.
 */
export const resolveColumnGap = ({
  rule,
  isPhoneWindow,
  windowWidth,
  areaWidth,
}: ColumnGapInput): number => {
  if (isPhoneWindow) return resolveStackedColumnGap(windowWidth);
  if (rule === 'fund') return resolveStackedColumnGap(areaWidth);
  return AREA_COLUMN_GAPS.find((step) => areaWidth >= step.minWidth)?.gap ?? NARROWEST_COLUMN_GAP;
};

/**
 * Grouped bars at a column gap, as TradingView draws them: each bar stands between two spacers
 * that shrink with it, floored at half its least gap between bars (4 at a gap of 32 or 48, 2 at
 * 24, none at 16). So the padding is half the column gap and the inset max(floor, slot / 22).
 */
export const resolveBarSlotOptions = (columnGap: number): BarSlotOptions => ({
  columnPadding: columnGap / 2,
  insetFloor: columnGap >= 32 ? 2 : columnGap >= 24 ? 1 : 0,
});

export interface StackedBarSlot {
  /** Left edge, from the column's left edge. */
  x: number;
  width: number;
}

/**
 * The column's one bar: clamp(3, pitch − gap, 116), centred, with no inset. A 192.4 pitch gives
 * 116 at +38.2; an 81.54 pitch (a 750px area, gap 32) 49.54 at +16.
 */
export const layoutStackedBar = (pitch: number, gap: number): StackedBarSlot => {
  const width = Math.min(Math.max(pitch - gap, STACKED_BAR_MIN_WIDTH), STACKED_BAR_MAX_WIDTH);
  return { x: (pitch - width) / 2, width };
};

export interface StackedChartWindow {
  pageWindow: PageWindow;
  /** Column slots across the plot: seven a page, or every column of a shorter history. */
  slotCount: number;
  /** Seven columns or more: the pagers frame the plot. */
  isPaged: boolean;
}

/**
 * Seven columns a page from the newest. A shorter history has no pagers: the plot takes their
 * space and its columns divide it (ACHR's one year is one column across the whole plot).
 */
export const resolveStackedChartWindow = (
  columnCount: number,
  pageFromNewest: number,
): StackedChartWindow => {
  if (columnCount >= PERIODS_PER_PAGE) {
    return {
      pageWindow: resolvePageWindow(columnCount, pageFromNewest),
      slotCount: PERIODS_PER_PAGE,
      isPaged: true,
    };
  }
  return {
    pageWindow: { page: 0, start: 0, end: columnCount, hasEarlier: false, hasLater: false },
    slotCount: Math.max(columnCount, 1),
    isPaged: false,
  };
};

/** "2019 to 2025"; one year reads as the year alone ("2025"), not "2025 to 2025". */
export const describeStackedPeriodRange = (columns: readonly ChartColumn[]): string | null => {
  const [only] = columns;
  return columns.length === 1 && only ? only.label : describePeriodRange(columns);
};

/**
 * Each column's sum of its values above zero, aligned to the columns. The axis spans the largest
 * of every column held, so paging never moves it (AAOI 2025's 455.72 M gives 0–480 M by 120 M).
 */
export const listPositiveStackTotals = (
  series: readonly { values: readonly (number | null)[] }[],
  columnCount: number,
): number[] =>
  Array.from({ length: columnCount }, (_, column) =>
    series.reduce((total, entry) => {
      const value = entry.values[column];
      return typeof value === 'number' && value > 0 ? total + value : total;
    }, 0),
  );

export interface StackSegment {
  /** Index into the values the stack was laid out from (the chart's series). */
  seriesIndex: number;
  /** Rounded rows of the segment's edges; `top < bottom`. */
  top: number;
  bottom: number;
}

export interface StackLayout {
  /** Bottom-up in series order: the values above zero, each from where the last one ended. */
  segments: StackSegment[];
  /**
   * The clip rect: from the stack top to 4px under the base, so a 2px radius rounds only the top
   * corners, however thin the top segment. `null` when nothing is drawn.
   */
  outline: { top: number; bottom: number } | null;
}

/**
 * One column's stack: its values above zero (null, zero and negative draw nothing) stacked
 * bottom-up in series order from the zero value row. Segments are square and touch. A segment
 * that rounds to no height draws nothing: TradingView's stacks have no 1px minimum. AAOI 2025 on
 * 0–480 M: boundaries 71.12 / 18.54 / 14.85 / 14.53 from the base at 137, TradingView's top.
 * With a pixel ratio every boundary snaps to device pixels, as Chromium paints TradingView's
 * segment boxes: 71 / 19 / 15 at 1, the 0.32px top segment gone.
 */
export const layoutStackSegments = (
  values: readonly (number | null | undefined)[],
  scale: ValueScale,
  frame: ChartFrame = LARGE_FRAME,
  pixelRatio?: number,
): StackLayout => {
  const toRow = (value: number) =>
    pixelRatio === undefined
      ? roundCoordinate(valueToY(frame, scale, value))
      : snapToDevicePixel(valueToY(frame, scale, value), pixelRatio);
  const base = toRow(0);
  const segments: StackSegment[] = [];
  let total = 0;
  let bottom = base;
  values.forEach((value, seriesIndex) => {
    if (typeof value !== 'number' || !(value > 0)) return;
    total += value;
    const top = toRow(total);
    if (top >= bottom) return;
    segments.push({ seriesIndex, top, bottom });
    bottom = top;
  });
  const stackTop = segments.at(-1)?.top;
  return {
    segments,
    outline: stackTop === undefined ? null : { top: stackTop, bottom: base + OUTLINE_OVERHANG },
  };
};
