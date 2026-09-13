import {
  normalizeAutomaticTrendLineOptions,
  calculateAutomaticTrendLines,
  type AutomaticTrendLine,
  type AutomaticTrendLineKind,
  type Candle,
} from './indicators.ts';
import {
  scannerTrendlineColumn,
  scannerTrendlineCandidateColumn,
  scannerTrendlinePreviousColumn,
  scannerTrendlineTouchColumn,
  type ScannerTrendlineLevelField,
  type ScannerTrendlineRequest,
} from './query.ts';

/**
 * The maths behind the Auto Trend Lines filters: the nearest currently valid trend line on each
 * side, taken from the very `calculateAutomaticTrendLines` the chart's `auto-trend-lines`
 * overlay draws with, using the scan's selected settings. Kept apart from the bar store so it
 * stays a pure function, exactly as the S/R level maths are.
 */

/** Extra history lets Wilder ATR settle before the indicator's pivot-eligibility window opens. */
const TRENDLINE_WARMUP_BARS = 100;

export const requiredTrendlineBars = (requests: readonly ScannerTrendlineRequest[]): number =>
  requests.length === 0
    ? 0
    : Math.max(
        ...requests.map(
          ({ options }) =>
            normalizeAutomaticTrendLineOptions(options ?? {}).lookbackBars + TRENDLINE_WARMUP_BARS,
        ),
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
 * The base level is the nearest line's price at the last bar, so the
 * percentage is derived against the live scanner price at match time rather than against a stale
 * close. The `…X` companion is the previous bar's `close − line`, whose sign is the only thing
 * the cross conditions read; storing it already differenced keeps the pair of numbers that
 * describe one bar together. The touch companion records a candle-range intersection with any
 * retained line on that side. Candidate levels let near scans choose against the live quote.
 */
export const scannerTrendlineValues = (
  candles: Candle[],
  request: ScannerTrendlineRequest,
): Record<string, number> => {
  const lastIndex = candles.length - 1;
  if (lastIndex < 1) return {};
  const options = normalizeAutomaticTrendLineOptions(request.options ?? {});
  const lines = calculateAutomaticTrendLines(candles, options);
  if (lines.length === 0) return {};

  const lastClose = candles[lastIndex].close;
  const previousClose = candles[lastIndex - 1].close;
  const values: Record<string, number> = {};

  for (const kind of ['resistance', 'support'] as const) {
    const line = nearestLine(lines, kind, lastIndex, lastClose);
    if (!line) continue;
    const field = FIELD_BY_KIND[kind];
    lines
      .filter((retained) => retained.kind === kind)
      .forEach((retained, index) => {
        const candidate = retained.intercept + retained.slope * lastIndex;
        if (Number.isFinite(candidate)) {
          values[scannerTrendlineCandidateColumn(field, request.timeframe, options, index)] =
            candidate;
        }
      });
    const level = line.intercept + line.slope * lastIndex;
    const previousLevel = line.intercept + line.slope * (lastIndex - 1);
    if (!Number.isFinite(level) || !Number.isFinite(previousLevel)) continue;
    const { low, high } = candles[lastIndex];
    if (Number.isFinite(low) && Number.isFinite(high) && low <= high) {
      values[scannerTrendlineTouchColumn(field, request.timeframe, options)] = Number(
        lines.some((retained) => {
          const projected = retained.intercept + retained.slope * lastIndex;
          return (
            retained.kind === kind &&
            Number.isFinite(projected) &&
            low <= projected &&
            projected <= high
          );
        }),
      );
    }
    values[scannerTrendlineColumn(field, request.timeframe, options)] = level;
    values[scannerTrendlinePreviousColumn(field, request.timeframe, options)] =
      previousClose - previousLevel;
  }

  return values;
};
