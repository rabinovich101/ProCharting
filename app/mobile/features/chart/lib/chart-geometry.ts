import type {
  AxisSide,
  Candle,
  CandleDirection,
  CandleShape,
  ChartLayout,
  ChartStyle,
  PriceTick,
  TimeLabelMode,
  TimeTick,
  Timeframe,
} from '../types/chart';

/** Keeps the highest wick clear of whatever sits above the plot. */
const TOP_PAD = 8;
const PRICE_TICKS = 5;
const TIME_TICKS = 4;
/** Candle bodies take this much of their column, leaving the rest as the gap. */
const BODY_RATIO = 0.7;
/** A series with no range still needs one to divide by. */
const FLAT_RANGE_RATIO = 0.02;
const RANGE_PAD_RATIO = 0.04;
/** Price labels sit at the content inset on a left axis and 8px off the plot on a right one. */
const LEFT_LABEL_INSET = 16;
const RIGHT_LABEL_INSET = 8;
/** Past this many days on screen, "18 Apr" no longer says which year; months and years do. */
const MONTH_LABEL_SPAN_DAYS = 400;
const DAY_MS = 86_400_000;
/** Half the last-price tag's height; the tag clamps to the axis by this much. */
const TAG_HALF_HEIGHT = 9;

/**
 * Axis labels live in a fixed 56px gutter, so precision follows the visible range
 * rather than the asset's quote precision: six figures of a five-digit index and
 * two decimals of a penny stock both have to fit the same column.
 */
export function axisDecimals(span: number): number {
  if (span >= 1000) return 0;
  if (span >= 100) return 1;
  if (span >= 10) return 2;
  if (span >= 1) return 3;
  return 4;
}

/** Grouping separators cost width the gutter does not have. */
export function formatAxisPrice(value: number, decimals: number): string {
  return value.toFixed(decimals).replace('-', '−');
}

const clockFormatter = new Intl.DateTimeFormat('en-US', {
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
});
const dateFormatter = new Intl.DateTimeFormat('en-US', { day: 'numeric', month: 'short' });
const yearFormatter = new Intl.DateTimeFormat('en-US', { year: 'numeric' });
const monthFormatter = new Intl.DateTimeFormat('en-US', { month: 'short' });

function dayMonth(date: Date): string {
  const parts = dateFormatter.formatToParts(date);
  const day = parts.find((part) => part.type === 'day')?.value ?? '';
  const month = parts.find((part) => part.type === 'month')?.value ?? '';
  return `${day} ${month}`;
}

/**
 * Composed from parts rather than taken whole: the locale decides whether a short date
 * reads "Mar 29" or "29 Mar", and an axis whose label order moves with the device is an
 * axis whose label width moves with it too. Day-then-month is what the gallery draws.
 */
export function formatAxisTime(time: number, mode: TimeLabelMode | boolean): string {
  const date = new Date(time);
  const resolved: TimeLabelMode = mode === true ? 'clock' : mode === false ? 'day' : mode;
  if (resolved === 'clock') return clockFormatter.format(date);
  if (resolved === 'month') return `${monthFormatter.format(date)} ${yearFormatter.format(date)}`;
  return dayMonth(date);
}

/** Which label the visible span needs: the clock intraday, days inside a year, months past it. */
export function timeLabelMode(candles: readonly Candle[], intraday: boolean): TimeLabelMode {
  if (intraday) return 'clock';
  const first = candles[0];
  const last = candles[candles.length - 1];
  if (!first || !last) return 'day';
  return (last.time - first.time) / DAY_MS > MONTH_LABEL_SPAN_DAYS ? 'month' : 'day';
}

/** The scrub tooltip's timestamp: "9 Sep at 20:30" intraday, "9 Sep 2026" otherwise. */
export function formatBarTime(time: number, intraday: boolean): string {
  const date = new Date(time);
  return intraday
    ? `${dayMonth(date)} at ${clockFormatter.format(date)}`
    : `${dayMonth(date)} ${yearFormatter.format(date)}`;
}

export type ChartLayoutOptions = {
  width: number;
  height: number;
  axisWidth: number;
  axisHeight: number;
  timeframe: Timeframe;
  axisSide?: AxisSide;
  style?: ChartStyle;
  /** The previous close from the quote; drawn only when it falls inside the range. */
  reference?: number | null;
  /** The Chart tab's last-close tag; only a right axis has room for it. */
  lastPrice?: boolean;
  /** The series' last close when the drawn candles are a window onto a longer series. */
  lastClose?: number;
  /** Columns to divide the plot into; defaults to the candle count. */
  columns?: number;
};

/**
 * Turn candles into the exact shapes the renderer draws. Mirrors `drawChart` in
 * `design/gallery/components/native-symbol-page.html`; the two must not drift.
 *
 * @returns null when there is nothing to draw — no candles, or no room for them.
 */
export function buildChartLayout(
  candles: readonly Candle[],
  options: ChartLayoutOptions,
): ChartLayout | null {
  const axisSide = options.axisSide ?? 'right';
  const style = options.style ?? 'candles';
  const plotWidth = Math.max(0, options.width - options.axisWidth);
  const plotLeft = axisSide === 'left' ? options.axisWidth : 0;
  const plotHeight = Math.max(0, options.height - options.axisHeight - TOP_PAD);
  if (candles.length === 0 || plotWidth <= 0 || plotHeight <= 0) return null;

  let low = Infinity;
  let high = -Infinity;
  for (const candle of candles) {
    if (candle.low < low) low = candle.low;
    if (candle.high > high) high = candle.high;
  }
  const span = high - low || Math.abs(high) * FLAT_RANGE_RATIO || 1;
  const padded = span * RANGE_PAD_RATIO;
  const min = low - padded;
  const max = high + padded;
  const range = max - min;
  const y = (value: number): number => TOP_PAD + ((max - value) / range) * plotHeight;

  const decimals = axisDecimals(span);
  const priceTicks: PriceTick[] = [];
  for (let index = 0; index < PRICE_TICKS; index += 1) {
    const value = max - (range / (PRICE_TICKS - 1)) * index;
    // Half-pixel snapping is what keeps a 1px rule a hairline instead of a 2px smudge.
    priceTicks.push({ y: Math.round(y(value)) + 0.5, label: formatAxisPrice(value, decimals) });
  }

  const columns = Math.max(candles.length, Math.round(options.columns ?? candles.length));
  const pitch = plotWidth / columns;
  const bodyWidth = Math.max(1, pitch * BODY_RATIO);
  const centreOf = (index: number): number => plotLeft + pitch * (index + 0.5);
  const shapes: CandleShape[] = candles.map((candle, index) => {
    const centre = centreOf(index);
    const bodyTop = y(Math.max(candle.open, candle.close));
    return {
      direction: candle.close < candle.open ? 'down' : 'up',
      centre,
      wickTop: y(candle.high),
      wickBottom: y(candle.low),
      bodyLeft: centre - bodyWidth / 2,
      bodyWidth,
      bodyTop,
      bodyHeight: Math.max(1, y(Math.min(candle.open, candle.close)) - bodyTop),
    };
  });

  const first = candles[0];
  const last = candles[candles.length - 1];
  const direction: CandleDirection = first && last && last.close < first.open ? 'down' : 'up';
  let linePath = '';
  let areaPath = '';
  if (style !== 'candles') {
    const points = candles.map(
      (candle, index) => `${centreOf(index).toFixed(2)},${y(candle.close).toFixed(2)}`,
    );
    linePath = `M${points.join(' L')}`;
    if (style === 'area') {
      const floor = (TOP_PAD + plotHeight).toFixed(2);
      areaPath = `M${centreOf(0).toFixed(2)},${floor} L${points.join(' L')} L${centreOf(candles.length - 1).toFixed(2)},${floor} Z`;
    }
  }

  const reference =
    typeof options.reference === 'number' &&
    Number.isFinite(options.reference) &&
    options.reference >= min &&
    options.reference <= max
      ? { y: Math.round(y(options.reference)) + 0.5 }
      : null;

  let lastPrice: ChartLayout['lastPrice'] = null;
  if (options.lastPrice && axisSide === 'right' && last) {
    const close = options.lastClose ?? last.close;
    const reference = options.lastClose === undefined ? last.open : last.close;
    const inRange = close >= min && close <= max;
    lastPrice = {
      y: Math.min(TOP_PAD + plotHeight - TAG_HALF_HEIGHT, Math.max(TOP_PAD + TAG_HALF_HEIGHT, y(close))),
      label: formatAxisPrice(close, decimals),
      direction: close < reference ? 'down' : 'up',
      inRange,
    };
  }

  const mode = timeLabelMode(candles, options.timeframe.intraday);
  const timeTicks: TimeTick[] = [];
  for (let index = 0; index < TIME_TICKS; index += 1) {
    const at = Math.floor((candles.length - 1) * (index / (TIME_TICKS - 1)));
    const candle = candles[at];
    if (!candle) continue;
    timeTicks.push({
      x: Math.min(plotLeft + plotWidth, Math.max(plotLeft, centreOf(at))),
      label: formatAxisTime(candle.time, mode),
      anchor: index === 0 ? 'start' : index === TIME_TICKS - 1 ? 'end' : 'middle',
    });
  }

  return {
    plotLeft,
    plotWidth,
    plotHeight,
    topPad: TOP_PAD,
    pitch,
    axisLabelX: axisSide === 'left' ? LEFT_LABEL_INSET : plotWidth + RIGHT_LABEL_INSET,
    columns,
    candles: shapes,
    priceTicks,
    timeTicks,
    direction,
    linePath,
    areaPath,
    reference,
    lastPrice,
  };
}

/**
 * The candle under a finger. A touch in the gutter or past either edge snaps to the
 * nearest column, so scrubbing to the edge reads the first or last bar.
 */
export function candleIndexAt(layout: ChartLayout, x: number): number {
  const count = layout.candles.length;
  if (count === 0) return 0;
  const column = Math.floor((x - layout.plotLeft) / layout.pitch);
  return Math.min(count - 1, Math.max(0, column));
}

/** Where a finger sits across the plot, 0 at the left edge to 1 at the right, clamped. */
export function plotFraction(layout: ChartLayout, x: number): number {
  if (layout.plotWidth <= 0) return 0;
  return Math.min(1, Math.max(0, (x - layout.plotLeft) / layout.plotWidth));
}
