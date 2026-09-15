import type { Candle, ChartViewport } from '../types/chart';

/** Pinching in stops here: ten bars still read as a chart. */
export const MIN_VISIBLE_BARS = 10;
/** Panning past the last bar leaves empty space on the right, as long as this many bars stay. */
export const OVERSCROLL_KEEP_BARS = 5;

function clamp(value: number, low: number, high: number): number {
  return Math.min(high, Math.max(low, value));
}

/** The opening window: the newest `visible` bars, or the whole series when it is shorter. */
export function initialViewport(total: number, visible: number): ChartViewport {
  const count = Math.max(1, Math.min(total, visible));
  return { start: Math.max(0, total - count), count };
}

/**
 * Keep a window inside the series. The count never exceeds the series and the start never
 * precedes the first bar. A pan may run past the end by all but OVERSCROLL_KEEP_BARS
 * columns — the recording's empty space to the right of the last bar; anything else keeps
 * the last bar on screen, so zooming out never pushes the series off the right edge.
 */
export function clampViewport(
  view: ChartViewport,
  total: number,
  overscroll = false,
): ChartViewport {
  if (total <= 0) return { start: 0, count: 1 };
  const count = clamp(Math.round(view.count), Math.min(MIN_VISIBLE_BARS, total), total);
  const keep = overscroll ? Math.min(OVERSCROLL_KEEP_BARS, count) : count;
  const maxStart = Math.max(0, total - keep);
  return { start: clamp(Math.round(view.start), 0, maxStart), count };
}

/** A finger dragged right reveals older bars: the window moves left by the same columns. */
export function panViewport(from: ChartViewport, draggedBars: number, total: number): ChartViewport {
  return clampViewport({ start: from.start - draggedBars, count: from.count }, total, true);
}

/**
 * Zoom around the pinch's focal column so the bar under the fingers stays under them.
 *
 * @param scale - Current finger distance over the distance at pinch start; above 1 zooms in.
 * @param focalIndex - The fractional series index that was under the focal point at start.
 * @param focalFraction - Where the focal point sits across the plot now, 0 left to 1 right.
 */
export function pinchViewport(
  from: ChartViewport,
  scale: number,
  focalIndex: number,
  focalFraction: number,
  total: number,
): ChartViewport {
  const safeScale = Number.isFinite(scale) && scale > 0 ? scale : 1;
  const count = from.count / safeScale;
  return clampViewport({ start: focalIndex - focalFraction * count, count }, total);
}

export function visibleCandles(candles: readonly Candle[], view: ChartViewport): Candle[] {
  return candles.slice(view.start, view.start + view.count);
}
