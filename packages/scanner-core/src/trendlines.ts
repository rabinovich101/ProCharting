import {
  AUTOMATIC_TREND_LINE_DEFAULT_OPTIONS,
  calculateAutomaticTrendLines,
  type AutomaticTrendLine,
  type AutomaticTrendLineKind,
  type Candle,
} from './indicators.ts';
import {
  scannerTrendlineColumn,
  scannerTrendlinePreviousColumn,
  type ScannerTrendlineLevelField,
  type ScannerTrendlineRequest,
} from './query.ts';
import { SCANNER_MAX_DAILY_BARS } from './slope.ts';

/**
 * The maths behind the Auto Trend Lines filters: the nearest currently valid trend line on each
 * side, taken from the very `calculateAutomaticTrendLines` the chart's `auto-trend-lines`
 * overlay draws with, on the options it ships. Kept apart from the bar store so it stays a pure
 * function, exactly as the S/R level maths are.
 */

/** Extra history lets Wilder ATR settle before the indicator's pivot-eligibility window opens. */
const TRENDLINE_WARMUP_BARS = 100;

export const requiredTrendlineBars = (requests: readonly ScannerTrendlineRequest[]): number =>
  requests.length === 0
    ? 0
    : Math.min(
        SCANNER_MAX_DAILY_BARS,
        AUTOMATIC_TREND_LINE_DEFAULT_OPTIONS.lookbackBars + TRENDLINE_WARMUP_BARS,
      );

const FIELD_BY_KIND: Record<AutomaticTrendLineKind, ScannerTrendlineLevelField> = {
  resistance: 'trendlineResistanceDistance',
  support: 'trendlineSupportDistance',
};

/**
 * The line the trader sees first. The indicator draws up to `maxLinesPerSide` lines on a side;
 * the one price will reach next is the one a break screen is about, so the nearest to the last
 * close wins — the same choice the S/R Vol filter makes among its several ranked levels. Ties
 * fall to the indicator's deterministic family-quality ordering after candle-consensus selection.
 */
const nearestLine = (
  lines: readonly AutomaticTrendLine[],
  kind: AutomaticTrendLineKind,
  lastIndex: number,
  lastClose: number,
): AutomaticTrendLine | undefined => {
  let nearest: AutomaticTrendLine | undefined;
  let nearestDistance = Number.POSITIVE_INFINITY;
  for (const line of lines) {
    if (line.kind !== kind) continue;
    const distance = Math.abs(lastClose - (line.intercept + line.slope * lastIndex));
    if (distance < nearestDistance) {
      nearest = line;
      nearestDistance = distance;
    }
  }
  return nearest;
};

/**
 * The nearest trend line on each side, under the request's synthetic column keys.
 *
 * Two numbers ride per side. The level itself is the line's price at the last bar, so the
 * percentage is derived against the live scanner price at match time rather than against a stale
 * close. The `…X` companion is the previous bar's `close − line`, whose sign is the only thing
 * the cross conditions read; storing it already differenced keeps the pair of numbers that
 * describe one bar together, on the side that has both.
 */
export const scannerTrendlineValues = (
  candles: Candle[],
  request: ScannerTrendlineRequest,
): Record<string, number> => {
  const lastIndex = candles.length - 1;
  if (lastIndex < 1) return {};
  const lines = calculateAutomaticTrendLines(candles, AUTOMATIC_TREND_LINE_DEFAULT_OPTIONS);
  if (lines.length === 0) return {};

  const lastClose = candles[lastIndex].close;
  const previousClose = candles[lastIndex - 1].close;
  const values: Record<string, number> = {};

  for (const kind of ['resistance', 'support'] as const) {
    const line = nearestLine(lines, kind, lastIndex, lastClose);
    if (!line) continue;
    const field = FIELD_BY_KIND[kind];
    const level = line.intercept + line.slope * lastIndex;
    const previousLevel = line.intercept + line.slope * (lastIndex - 1);
    if (!Number.isFinite(level) || !Number.isFinite(previousLevel)) continue;
    values[scannerTrendlineColumn(field, request.timeframe)] = level;
    values[scannerTrendlinePreviousColumn(field, request.timeframe)] = previousClose - previousLevel;
  }

  return values;
};
