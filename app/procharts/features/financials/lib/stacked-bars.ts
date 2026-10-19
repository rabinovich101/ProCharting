/**
 * The Segments tab's stacked bars (design/DESIGN.md § Financials view, Charts; financials-segments.html):
 * TradingView's bar width and window-width column gap, the page window (no pagers under seven
 * columns), the positive column totals the axis spans, and one column's stack. Pure, so the
 * specimens' numbers are unit-tested.
 */
import type { PageWindow } from '@/features/financials/components/charts/chart-types';
import { LARGE_FRAME, valueToY, type ChartFrame } from '@/features/financials/lib/chart-frame';
import {
  describePeriodRange,
  PERIODS_PER_PAGE,
  resolvePageWindow,
} from '@/features/financials/lib/page-window';
import {
  roundCoordinate,
  type BarSlotOptions,
  type ValueScale,
} from '@/features/financials/lib/scale';
import type { ChartColumn } from '@/features/financials/types';

/** TradingView's `.stackWrap` bounds: `min-width: 3px; max-width: 116px`. */
export const STACKED_BAR_MIN_WIDTH = 3;
export const STACKED_BAR_MAX_WIDTH = 116;
/** The stack outline's top corner radius (`border-radius: 2px 2px 0 0`). */
export const STACKED_BAR_RADIUS = 2;
/** TradingView's column gap above a 979px window (`--details-chart-columns-gap`). */
export const STACKED_COLUMN_GAP = 48;

/** The gap's media-query steps, narrowest first: the first `maxWidth` the window fits wins. */
const NARROW_COLUMN_GAPS: readonly { maxWidth: number; gap: number }[] = [
  { maxWidth: 479, gap: 16 },
  { maxWidth: 767, gap: 24 },
  { maxWidth: 979, gap: 32 },
];

/** The base stops this far above the zero rule, as every bar does. */
const STACK_BASE_GAP = 0.5;
/** The outline runs this far under the base, so only its top corners round. */
const OUTLINE_OVERHANG = 4;

/**
 * The column gap for a window this wide: 48 above 979px, 32 at ≤979, 24 at ≤767, 16 at ≤479.
 * TradingView steps it by the window, not the plot.
 */
export const resolveStackedColumnGap = (windowWidth: number): number =>
  NARROW_COLUMN_GAPS.find((step) => windowWidth <= step.maxWidth)?.gap ?? STACKED_COLUMN_GAP;

/** At or below this window the column gap is 16 and a bar's spacers have no floor. */
export const NARROW_PHONE_WINDOW_MAX_WIDTH = 479;

/**
 * Grouped bars at a phone window (≤767), as TradingView's phone pages draw them: each bar stands
 * between two spacers that shrink with it, floored at 1px (none at ≤479; 2px above 767, the
 * desktop rule). So the column gap is the padding, 12 a side (8 at ≤479), and the inset
 * max(floor, slot / 24); TradingView's spacers make it slot / 22, a tenth of a px apart at 390.
 */
export const resolvePhoneBarSlotOptions = (windowWidth: number): BarSlotOptions => ({
  columnPadding: resolveStackedColumnGap(windowWidth) / 2,
  insetFloor: windowWidth <= NARROW_PHONE_WINDOW_MAX_WIDTH ? 0 : 1,
});

export interface StackedBarSlot {
  /** Left edge, from the column's left edge. */
  x: number;
  width: number;
}

/**
 * The column's one bar: clamp(3, pitch − gap, 116), centred, with no inset. A 192.4 pitch gives
 * 116 at +38.2; an 81.54 pitch (a 750px area) 33.54 at +24.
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
export const describeStackedPeriodRange = (columns: readonly ChartColumn[]): string | null =>
  columns.length === 1 ? columns[0].label : describePeriodRange(columns);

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
 * bottom-up in series order from the base, 0.5 above the zero rule. Segments are square and
 * touch. A value no taller than the gap left under it draws nothing, as a bar does. AAOI 2025 on
 * 0–480 M: boundaries 71.11 / 18.12 / 14.41 / 14.08 from the base at 137.
 */
export const layoutStackSegments = (
  values: readonly (number | null | undefined)[],
  scale: ValueScale,
  frame: ChartFrame = LARGE_FRAME,
): StackLayout => {
  const base = roundCoordinate(frame.ruleRows[scale.zeroIndex] - STACK_BASE_GAP);
  const segments: StackSegment[] = [];
  let total = 0;
  let bottom = base;
  values.forEach((value, seriesIndex) => {
    if (typeof value !== 'number' || !(value > 0)) return;
    total += value;
    const top = roundCoordinate(valueToY(frame, scale, total));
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
