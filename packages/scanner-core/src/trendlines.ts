import {
  normalizeAutomaticTrendLineOptions,
  calculateAutomaticTrendLines,
  type AutomaticTrendLine,
  type AutomaticTrendLineKind,
  type AutomaticTrendLineOptions,
  type Candle,
} from './indicators.ts';
import {
  scannerTrendlineColumn,
  scannerTrendlineCandidateColumn,
  scannerTrendlinePreviousColumn,
  scannerTrendlineReadyColumn,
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
  const options = normalizeAutomaticTrendLineOptions(request.options ?? {});
  // Written before any candle is read, so every series this function was handed comes back marked
  // searched. A scan reads absence as "not computed yet", which must only ever be true when it is.
  //
  // The short-series case is the one that makes the ordering matter. A stock listed yesterday has
  // a single daily bar, the snapshot writes a row for it anyway, and a line needs two points -- so
  // returning nothing here would leave that row unmarked forever and every scan on the whole
  // universe would report itself incomplete because of it. One bar is a conclusive "no line", not
  // an unfinished computation.
  const values: Record<string, number> = {
    [scannerTrendlineReadyColumn(request.timeframe, options)]: 1,
  };
  if (lastIndex < 1) return values;
  // The chart keeps a recently broken structure on screen, dashed, because the exit is what a
  // reader is looking at. A scan is asking the opposite question -- which level is in force now --
  // so a break screen must never fire on a path price has already left.
  const lines = calculateAutomaticTrendLines(candles, options).filter((line) => !line.broken);
  if (lines.length === 0) return values;

  const lastClose = candles[lastIndex].close;
  const previousClose = candles[lastIndex - 1].close;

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

/**
 * Every column one trend-line settings set puts on a row, in the app's own key space.
 *
 * The scan names these when it reads the snapshot, so the list has to stay the exact set
 * `scannerTrendlineValues` writes: the nearest line and its previous-bar difference per side, the
 * candle-touch flag, one candidate per retained line, and the ready marker.
 */
export const scannerTrendlineColumns = (request: ScannerTrendlineRequest): string[] => {
  const options = normalizeAutomaticTrendLineOptions(request.options ?? {});
  const { timeframe } = request;
  const columns = [scannerTrendlineReadyColumn(timeframe, options)];
  for (const field of Object.values(FIELD_BY_KIND)) {
    columns.push(
      scannerTrendlineColumn(field, timeframe, options),
      scannerTrendlinePreviousColumn(field, timeframe, options),
      scannerTrendlineTouchColumn(field, timeframe, options),
    );
    for (let index = 0; index < options.maxLinesPerSide; index += 1) {
      columns.push(scannerTrendlineCandidateColumn(field, timeframe, options, index));
    }
  }
  return columns;
};

/**
 * The trend-line values a snapshot row carries, for every settings set the snapshot maintains.
 *
 * Each set reads exactly the history its own lookback asks for, out of the longest tail the
 * caller loaded, so a stored value is identical to the one a per-scan rebuild produced from the
 * same candles. Keys are written without a timeframe suffix because the row's interval is the
 * timeframe, which is the same convention Supertrend and the MACD divergence follow.
 */
export const scannerTrendlineSnapshotValues = (
  candles: Candle[],
  sets: readonly Partial<AutomaticTrendLineOptions>[],
): Record<string, number> => {
  const values: Record<string, number> = {};
  for (const set of sets) {
    const request: ScannerTrendlineRequest = {
      timeframe: '1D',
      options: normalizeAutomaticTrendLineOptions(set),
    };
    Object.assign(
      values,
      scannerTrendlineValues(candles.slice(-requiredTrendlineBars([request])), request),
    );
  }
  return values;
};
