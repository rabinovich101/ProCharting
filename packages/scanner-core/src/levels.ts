import {
  calculatePivotPointsFromSeries,
  calculateVolumeSupportResistance,
  VOLUME_SUPPORT_RESISTANCE_DEFAULTS,
  type Candle,
} from './indicators.ts';
import {
  scannerLevelColumn,
  scannerVolumeLevelColumn,
  type ScannerLevelRequest,
  type ScannerVolumeLevelRequest,
} from './query.ts';
import { SCANNER_MAX_DAILY_BARS } from './slope.ts';

/**
 * The maths behind the S/R Breaks levels: the most recent confirmed pivot high and pivot low
 * of the daily bars. Kept apart from the bar store so it stays a pure function, and computed
 * with the very pivot rule the chart's `sr-breaks` indicator draws its levels with.
 */

/**
 * A pivot needs its own window either side plus the bar that confirms it. Six windows of
 * history is enough that a confirmed pivot exists for all but the youngest listings, and
 * still far short of the cap: the 15/15 default asks for 196 daily bars.
 */
const LEVEL_WINDOWS = 6;

/** The daily bars one set of level requests needs, widest geometry wins. */
export const requiredLevelBars = (requests: readonly ScannerLevelRequest[]): number =>
  requests.reduce((bars, request) => {
    const window = (request.leftBars + request.rightBars + 1) * LEVEL_WINDOWS + 10;
    return Math.max(bars, Math.min(SCANNER_MAX_DAILY_BARS, window));
  }, 0);

/** Extra history lets Wilder ATR settle before the indicator's 300-bar scoring window. */
const VOLUME_LEVEL_WARMUP_BARS = 100;

export const requiredVolumeLevelBars = (requests: readonly ScannerVolumeLevelRequest[]): number =>
  requests.length === 0
    ? 0
    : Math.min(
        SCANNER_MAX_DAILY_BARS,
        VOLUME_SUPPORT_RESISTANCE_DEFAULTS.lookbackBars + VOLUME_LEVEL_WARMUP_BARS,
      );

/**
 * The level a trader can see right now, under the request's synthetic column keys.
 *
 * Pine reads the levels as `fixnan(pivothigh(left, right)[1])`: a pivot at bar p is only
 * knowable at p + right, and the [1] delays it one bar further. So the level in force at the
 * last bar is the most recent pivot with `p + right + 1 <= last`, which drops the newest
 * pivot the search can still find. Matching that lag is what keeps the scanner and the chart
 * from ever quoting different levels.
 */
export const scannerLevelValues = (
  highs: readonly number[],
  lows: readonly number[],
  request: ScannerLevelRequest,
): Record<string, number> => {
  const lastIndex = highs.length - 1;
  if (lastIndex < request.leftBars + request.rightBars + 1) return {};
  const pivots = calculatePivotPointsFromSeries(highs, lows, request.leftBars, request.rightBars);
  const knownNow = (candidates: ReadonlyArray<{ index: number; price: number }>): number | undefined => {
    for (let index = candidates.length - 1; index >= 0; index -= 1) {
      const pivot = candidates[index];
      if (pivot.index + request.rightBars + 1 <= lastIndex) return pivot.price;
    }
    return undefined;
  };

  const values: Record<string, number> = {};
  const resistance = knownNow(pivots.highs);
  const support = knownNow(pivots.lows);
  const column = (field: 'srResistanceDistance' | 'srSupportDistance'): string =>
    scannerLevelColumn(field, request.leftBars, request.rightBars, request.timeframe);
  if (resistance !== undefined) values[column('srResistanceDistance')] = resistance;
  if (support !== undefined) values[column('srSupportDistance')] = support;
  return values;
};

/** The nearest default S/R Vol level on either side, from exactly the levels the chart draws. */
export const scannerVolumeLevelValues = (
  candles: Candle[],
  request: ScannerVolumeLevelRequest,
): Record<string, number> => {
  const defaults = VOLUME_SUPPORT_RESISTANCE_DEFAULTS;
  const levels = calculateVolumeSupportResistance(candles, {
    pivotBars: defaults.pivotBars,
    mergePercent: defaults.mergePercent,
    maxLevels: defaults.maxLevels,
    minScore: defaults.minScore,
    lookbackBars: defaults.lookbackBars,
    fibWeight: defaults.fibWeightPercent / 100,
  });
  const resistance = levels
    .filter((level) => level.kind === 'resistance')
    .reduce<
      number | undefined
    >((nearest, level) => (nearest === undefined || level.price < nearest ? level.price : nearest), undefined);
  const support = levels
    .filter((level) => level.kind === 'support')
    .reduce<
      number | undefined
    >((nearest, level) => (nearest === undefined || level.price > nearest ? level.price : nearest), undefined);

  const values: Record<string, number> = {};
  if (resistance !== undefined) {
    values[scannerVolumeLevelColumn('srVolumeResistanceDistance', request.timeframe)] = resistance;
  }
  if (support !== undefined) {
    values[scannerVolumeLevelColumn('srVolumeSupportDistance', request.timeframe)] = support;
  }
  return values;
};
