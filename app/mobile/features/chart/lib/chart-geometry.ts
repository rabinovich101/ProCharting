import type {
  Candle,
  CandleShape,
  ChartLayout,
  PriceTick,
  TimeTick,
  Timeframe,
} from '../types/chart';

/** Keeps the highest wick clear of the identity block above the plot. */
const TOP_PAD = 8;
const PRICE_TICKS = 5;
const TIME_TICKS = 4;
/** Candle bodies take this much of their column, leaving the rest as the gap. */
const BODY_RATIO = 0.7;
/** A series with no range still needs one to divide by. */
const FLAT_RANGE_RATIO = 0.02;
const RANGE_PAD_RATIO = 0.04;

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

/**
 * Composed from parts rather than taken whole: the locale decides whether a short date
 * reads "Mar 29" or "29 Mar", and an axis whose label order moves with the device is an
 * axis whose label width moves with it too. Day-then-month is what the gallery draws.
 */
export function formatAxisTime(time: number, intraday: boolean): string {
  const date = new Date(time);
  if (intraday) return clockFormatter.format(date);
  const parts = dateFormatter.formatToParts(date);
  const day = parts.find((part) => part.type === 'day')?.value ?? '';
  const month = parts.find((part) => part.type === 'month')?.value ?? '';
  return `${day} ${month}`;
}

/**
 * Turn candles into the exact shapes the renderer draws. Mirrors `drawChart` in
 * `design/gallery/components/native-chart-screen.html`; the two must not drift.
 *
 * @returns null when there is nothing to draw — no candles, or no room for them.
 */
export function buildChartLayout(
  candles: readonly Candle[],
  options: {
    width: number;
    height: number;
    axisWidth: number;
    axisHeight: number;
    timeframe: Timeframe;
  },
): ChartLayout | null {
  const plotWidth = Math.max(0, options.width - options.axisWidth);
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

  const pitch = plotWidth / candles.length;
  const bodyWidth = Math.max(1, pitch * BODY_RATIO);
  const shapes: CandleShape[] = candles.map((candle, index) => {
    const centre = pitch * (index + 0.5);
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

  const timeTicks: TimeTick[] = [];
  for (let index = 0; index < TIME_TICKS; index += 1) {
    const at = Math.floor((candles.length - 1) * (index / (TIME_TICKS - 1)));
    const candle = candles[at];
    if (!candle) continue;
    timeTicks.push({
      x: Math.min(plotWidth, Math.max(0, pitch * (at + 0.5))),
      label: formatAxisTime(candle.time, options.timeframe.intraday),
      anchor: index === 0 ? 'start' : index === TIME_TICKS - 1 ? 'end' : 'middle',
    });
  }

  return { plotWidth, plotHeight, candles: shapes, priceTicks, timeTicks };
}
