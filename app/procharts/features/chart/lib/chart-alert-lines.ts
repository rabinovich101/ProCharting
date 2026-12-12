/**
 * A drawn line as an alert comparator. The alert stores the line's own points, so the open chart
 * and `services/alerts` evaluate the same line without the drawing. A line's price on a bar comes
 * from the chart's logical-index axis (`bar-index.ts`), the axis drawings are painted on: on a
 * stock, nights and weekends are not bars, so interpolating by clock time would put a sloped
 * line elsewhere than the chart draws it. No imports outside this folder, so the alerts service
 * can load it by relative path.
 */
import { getLogicalIndexAtTime, type BarTime } from './bar-index.ts';

/** Which line of a drawing the alert compares with. Single lines use `base`. */
export const CHART_ALERT_LINE_RAILS = ['base', 'offset', 'middle', 'first', 'second'] as const;
export type ChartAlertLineRail = (typeof CHART_ALERT_LINE_RAILS)[number];

export interface ChartAlertLinePoint {
  readonly time: number;
  readonly price: number;
}

/**
 * One point is a flat line at that price; two points are the line through them. `extendStart`
 * carries it past the first point (away from the second; for a flat line, to earlier bars) and
 * `extendEnd` past the second (for a flat line, to later bars). Without them the line exists
 * only between its points, as the chart draws it.
 */
export interface ChartAlertLine {
  readonly points: readonly [ChartAlertLinePoint] | readonly [ChartAlertLinePoint, ChartAlertLinePoint];
  readonly extendStart: boolean;
  readonly extendEnd: boolean;
  /**
   * A parallel channel's other lines: the line through `points`, moved by `fraction` of the
   * distance from it to this point, measured on this point's bar (1 for the rail, 0.5 for the
   * midline). Measured on the bars at hand, as the chart paints it: on a stock, a channel drawn
   * into the future changes slope as real bars replace the projected ones, and the distance with it.
   */
  readonly shift?: { readonly time: number; readonly price: number; readonly fraction: number };
}

/** The comparator value key the chart and the server fill for one line of one drawing. */
export const getChartAlertLineValueKey = (drawingId: string, rail: ChartAlertLineRail): string =>
  `drawing:${drawingId}:${rail}`;

/**
 * The line's price on bar `barIndex` of `candles` (the alert's own series), or undefined where
 * the line does not reach that bar or is vertical.
 */
export const getChartAlertLineValueAtBar = (
  line: ChartAlertLine,
  candles: readonly BarTime[],
  intervalMs: number,
  barIndex: number,
): number | undefined => {
  if (candles.length === 0 || !Number.isFinite(barIndex)) return undefined;
  const [first, second] = line.points;
  const firstIndex = getLogicalIndexAtTime(first.time, candles, intervalMs);

  if (!second) {
    if (barIndex < firstIndex && !line.extendStart) return undefined;
    if (barIndex > firstIndex && !line.extendEnd) return undefined;
    return first.price;
  }

  const secondIndex = getLogicalIndexAtTime(second.time, candles, intervalMs);
  const span = secondIndex - firstIndex;
  // Both points on one bar: a vertical line has no single price.
  if (Math.abs(span) < 1e-9) return undefined;

  const position = (barIndex - firstIndex) / span;
  if (position < 0 && !line.extendStart) return undefined;
  if (position > 1 && !line.extendEnd) return undefined;
  const price = first.price + (second.price - first.price) * position;
  if (!line.shift) return price;

  const shiftPosition = (getLogicalIndexAtTime(line.shift.time, candles, intervalMs) - firstIndex) / span;
  const lineAtShift = first.price + (second.price - first.price) * shiftPosition;
  return price + (line.shift.price - lineAtShift) * line.shift.fraction;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const hasOnlyKeys = (value: Record<string, unknown>, keys: readonly string[]): boolean =>
  Object.keys(value).every((key) => keys.includes(key));

const parsePoint = (value: unknown): ChartAlertLinePoint | null =>
  isRecord(value) &&
  hasOnlyKeys(value, ['time', 'price']) &&
  typeof value.time === 'number' &&
  Number.isFinite(value.time) &&
  typeof value.price === 'number' &&
  Number.isFinite(value.price)
    ? { time: value.time, price: value.price }
    : null;

export const isChartAlertLineRail = (value: unknown): value is ChartAlertLineRail =>
  typeof value === 'string' && (CHART_ALERT_LINE_RAILS as readonly string[]).includes(value);

const parseShift = (value: unknown): ChartAlertLine['shift'] | null => {
  if (!isRecord(value) || !hasOnlyKeys(value, ['time', 'price', 'fraction'])) return null;
  const point = parsePoint({ time: value.time, price: value.price });
  return point && (value.fraction === 1 || value.fraction === 0.5)
    ? { ...point, fraction: value.fraction }
    : null;
};

export const parseChartAlertLine = (value: unknown): ChartAlertLine | null => {
  if (
    !isRecord(value) ||
    !hasOnlyKeys(value, ['points', 'extendStart', 'extendEnd', 'shift']) ||
    !Array.isArray(value.points) ||
    (value.points.length !== 1 && value.points.length !== 2) ||
    typeof value.extendStart !== 'boolean' ||
    typeof value.extendEnd !== 'boolean'
  ) {
    return null;
  }
  const points = value.points.map(parsePoint);
  const [first, second] = points;
  if (!first || points.some((point) => point === null)) return null;
  const shift = value.shift === undefined ? undefined : parseShift(value.shift);
  // A shift moves a line through two points; it means nothing on a flat line.
  if (shift === null || (shift && !second)) return null;
  return {
    points: second ? [first, second] : [first],
    extendStart: value.extendStart,
    extendEnd: value.extendEnd,
    ...(shift ? { shift } : {}),
  };
};
