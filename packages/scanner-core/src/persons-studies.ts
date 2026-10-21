// John L. Person's thinkorswim studies: Persons Market Catcher (PMC) and Person's Pivot Study (PPS).
// thinkorswim protects both sources. Every constant below was fitted to thinkorswim's own output
// (SKHY 1D, 2026-10-21, and thinkorswim's published GOOG example); the fit is written up in
// docs/architecture/indicators.md.

import { emptySeries, getSourceValues, simpleMovingAverageValues, type Candle, type Series } from './indicators.ts';

export const PMC_DEFAULT_LENGTH = 20;
export const PMC_DEFAULT_AVERAGE_LENGTH = 7;
export const PPS_DEFAULT_FAST_LENGTH = 4;
export const PPS_DEFAULT_SLOW_LENGTH = 7;

const HOUR_MS = 3_600_000;
const PERIOD_TIMEFRAMES = new Set(['1d', '1w', '1M']);

/**
 * The calendar period a daily, weekly or monthly bar names. Providers key a period at their
 * exchange's midnight or session open, so raw UTC dates disagree across venues: SPY's day at 13:30Z
 * (14:30Z in winter), a crypto day at 00:00Z, Yahoo's FX day at London midnight (23:00Z the evening
 * before under BST); a New York week at Monday 04:00Z, a Tokyo week at Sunday 15:00Z, a Tokyo month
 * on the previous month's last day at 15:00Z. Shifted 6 hours (days) or 12 hours (weeks, months),
 * every one of those keys lands inside its own period's UTC calendar day; weeks then group by their
 * Monday and months by year and month.
 */
const getPeriodKey = (time: number, timeframe: string): string => {
  if (timeframe === '1d') return new Date(time + 6 * HOUR_MS).toISOString().slice(0, 10);
  const shifted = new Date(time + 12 * HOUR_MS);
  if (timeframe === '1M') return shifted.toISOString().slice(0, 7);
  const daysSinceMonday = (shifted.getUTCDay() + 6) % 7;
  return new Date(shifted.getTime() - daysSinceMonday * 24 * HOUR_MS).toISOString().slice(0, 10);
};

/**
 * The benchmark's close on each chart bar, null where it has none. Daily and longer bars match by
 * the period they name (`getPeriodKey`). Shorter bars take the newest benchmark bar that opened
 * after the previous chart bar and no later than this one: a crypto 14:00 hour reads the stock
 * 13:30 hour, a weekend reads nothing. Both arrays are in ascending time order.
 */
export const alignBenchmarkCloses = (
  candles: readonly Candle[],
  benchmarkCandles: readonly Candle[],
  timeframe: string,
): Series => {
  if (PERIOD_TIMEFRAMES.has(timeframe)) {
    const closeByPeriod = new Map(
      benchmarkCandles.map((candle) => [getPeriodKey(candle.time, timeframe), candle.close]),
    );
    return candles.map((candle) => closeByPeriod.get(getPeriodKey(candle.time, timeframe)) ?? null);
  }

  const result = emptySeries(candles.length);
  let nextBenchmarkIndex = 0;
  candles.forEach((candle, index) => {
    while (
      nextBenchmarkIndex < benchmarkCandles.length &&
      benchmarkCandles[nextBenchmarkIndex].time <= candle.time
    ) {
      nextBenchmarkIndex += 1;
    }
    const match = benchmarkCandles[nextBenchmarkIndex - 1];
    const windowStart = index > 0 ? candles[index - 1].time : candle.time - 1;
    if (match && match.time > windowStart) result[index] = match.close;
  });
  return result;
};

export interface PersonsMarketCatcherSeries {
  /** thinkorswim's Diff: the symbol's percent change over `length` bars minus the benchmark's. */
  diff: Series;
  /** thinkorswim's DiffMA: an exponential average of Diff. */
  average: Series;
}

/**
 * Persons Market Catcher.
 *
 * `benchmarkCloses` is index-aligned with `closes`, null where the benchmark has no bar; a bar
 * missing on either side of the window leaves a gap. DiffMA follows thinkorswim's ExpAverage: it
 * is seeded on the first Diff rather than on an average of the first `averageLength` values, and
 * neither plot is drawn on that seed bar (thinkorswim's SKHY chart starts both one bar after the
 * first Diff it could compute). A gap holds the average and resumes it on the next Diff.
 */
export const calculatePersonsMarketCatcher = (
  closes: readonly number[],
  benchmarkCloses: Series,
  length: number,
  averageLength: number,
): PersonsMarketCatcherSeries => {
  const diff = emptySeries(closes.length);
  const average = emptySeries(closes.length);
  const smoothing = 2 / (averageLength + 1);
  let previousAverage: number | null = null;

  for (let index = length; index < closes.length; index += 1) {
    const base = closes[index - length];
    const benchmark = benchmarkCloses[index];
    const benchmarkBase = benchmarkCloses[index - length];
    if (benchmark === null || benchmarkBase === null || base === 0 || benchmarkBase === 0) continue;

    const value = 100 * (closes[index] / base - 1) - 100 * (benchmark / benchmarkBase - 1);
    if (!Number.isFinite(value)) continue;
    if (previousAverage === null) {
      previousAverage = value;
      continue;
    }

    previousAverage += smoothing * (value - previousAverage);
    diff[index] = value;
    average[index] = previousAverage;
  }

  return { diff, average };
};

export type PersonsPivotSignalDirection = 'buy' | 'sell';

export interface PersonsPivotSignal {
  index: number;
  direction: PersonsPivotSignalDirection;
}

export interface PersonsPivotStudySeries {
  /** thinkorswim's fastAvg: a simple average of the pivot (high + low + close) / 3. */
  fast: Series;
  /** thinkorswim's slowAvg: a simple average of the close. */
  slow: Series;
  signals: PersonsPivotSignal[];
}

/**
 * BuySignal / SellSignal. thinkorswim publishes no rule, and no community replica reproduces it.
 * This one does for thinkorswim's SKHY 1D chart, all 11 arrows from 2026-07-20 to 2026-10-06, and
 * it is the only rule among 2,400 candidates built from the study's own two lengths that does: a
 * close above the slow-length average of highs turns the study bullish, a close below the
 * fast-length average of lows turns it bearish, anything between keeps the current side. One
 * chart does not prove it; a second thinkorswim chart is the open check.
 */
const calculatePersonsPivotSignals = (
  candles: readonly Candle[],
  fastLength: number,
  slowLength: number,
): PersonsPivotSignal[] => {
  const highAverage = simpleMovingAverageValues(
    candles.map((candle) => candle.high),
    slowLength,
  );
  const lowAverage = simpleMovingAverageValues(
    candles.map((candle) => candle.low),
    fastLength,
  );
  const signals: PersonsPivotSignal[] = [];
  let side: PersonsPivotSignalDirection | null = null;

  candles.forEach((candle, index) => {
    const upper = highAverage[index];
    const lower = lowAverage[index];
    if (upper === null || lower === null) return;

    // A close equal to a band is a tie and keeps the side. The averages are running sums whose
    // rounding depends on how much history is loaded, so an exact comparison would let a flat run
    // print arrows that appear or vanish as the chart backfills.
    const tolerance = 1e-10 * Math.abs(candle.close);
    const isAbove = candle.close - upper > tolerance;
    const isBelow = lower - candle.close > tolerance;
    const next: PersonsPivotSignalDirection | null =
      isAbove && !isBelow ? 'buy' : isBelow && !isAbove ? 'sell' : side;
    if (next !== null && next !== side) signals.push({ index, direction: next });
    side = next;
  });

  return signals;
};

/**
 * Person's Pivot Study. thinkorswim starts both averages together, on the bar the longer one
 * first exists: the 4-bar fast average is blank for its first three values on its SKHY chart.
 */
export const calculatePersonsPivotStudy = (
  candles: Candle[],
  fastLength: number,
  slowLength: number,
): PersonsPivotStudySeries => {
  const fast = simpleMovingAverageValues(getSourceValues(candles, 'hlc3'), fastLength);
  const slow = simpleMovingAverageValues(getSourceValues(candles, 'close'), slowLength);
  const firstIndex = Math.min(Math.max(fastLength, slowLength) - 1, candles.length);
  for (let index = 0; index < firstIndex; index += 1) {
    fast[index] = null;
    slow[index] = null;
  }

  return { fast, slow, signals: calculatePersonsPivotSignals(candles, fastLength, slowLength) };
};
