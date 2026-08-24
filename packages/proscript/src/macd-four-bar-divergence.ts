const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
const TWO_HOURS_MS = 2 * HOUR_MS;
const WINDOW_SIZE = 4;
const FAST_PERIOD = 12;
const SLOW_PERIOD = 26;
const SIGNAL_PERIOD = 9;

export const MACD_FOUR_BAR_DIVERGENCE_ALGORITHM_VERSION = 'macd-4bar-12-26-9-ema-v1';
export const MACD_FOUR_BAR_DIVERGENCE_HISTORY_BARS = 250;
export const MACD_FOUR_BAR_DIVERGENCE_MINIMUM_BARS =
  SLOW_PERIOD + SIGNAL_PERIOD + WINDOW_SIZE * 2 + 1;

export interface MacdFourBarCandle {
  time: number;
  high: number;
  low: number;
  close: number;
}

export type MacdFourBarDivergenceDirection = 'bullish' | 'bearish';

export interface MacdFourBarDivergenceEvent {
  confirmedIndex: number;
  direction: MacdFourBarDivergenceDirection;
  priceExtremeIndex: number;
}

type NullableSeries = Array<number | null>;
type HistogramSide = 'positive' | 'negative';

interface HistogramRun {
  side: HistogramSide;
  recentIndices: number[];
  priceExtremeIndex: number;
  signalEmitted: boolean;
}

interface HistogramReference {
  values: number[];
  priceExtremeIndex: number;
}

const emptySeries = (length: number): NullableSeries => Array.from({ length }, () => null);

/** Pine `ta.ema`: seed with the first complete SMA window, then apply alpha 2/(n+1). */
const exponentialMovingAverage = (values: readonly number[], period: number): NullableSeries => {
  const result = emptySeries(values.length);
  const multiplier = 2 / (period + 1);
  let rollingSum = 0;
  let previous: number | null = null;

  values.forEach((value, index) => {
    if (previous === null) {
      rollingSum += value;
      if (index === period - 1) {
        previous = rollingSum / period;
        result[index] = previous;
      }
      return;
    }
    previous = (value - previous) * multiplier + previous;
    result[index] = previous;
  });
  return result;
};

const exponentialMovingAverageNullable = (
  values: readonly (number | null)[],
  period: number,
): NullableSeries => {
  const result = emptySeries(values.length);
  const multiplier = 2 / (period + 1);
  let rollingSum = 0;
  let count = 0;
  let previous: number | null = null;

  values.forEach((value, index) => {
    if (value === null) return;
    if (previous === null) {
      rollingSum += value;
      count += 1;
      if (count === period) {
        previous = rollingSum / period;
        result[index] = previous;
      }
      return;
    }
    previous = (value - previous) * multiplier + previous;
    result[index] = previous;
  });
  return result;
};

/** The exact close/12/26/9 EMA histogram shipped by the chart's divergence overlay. */
export const calculateMacdFourBarHistogram = (closes: readonly number[]): NullableSeries => {
  const fast = exponentialMovingAverage(closes, FAST_PERIOD);
  const slow = exponentialMovingAverage(closes, SLOW_PERIOD);
  const macd = closes.map((_, index) =>
    fast[index] !== null && slow[index] !== null ? fast[index] - slow[index] : null,
  );
  const signal = exponentialMovingAverageNullable(macd, SIGNAL_PERIOD);
  return macd.map((value, index) =>
    value !== null && signal[index] !== null ? value - signal[index] : null,
  );
};

const histogramReference = (
  run: HistogramRun,
  histogram: readonly (number | null)[],
): HistogramReference | null => {
  if (run.recentIndices.length < WINDOW_SIZE) return null;
  const values: number[] = [];
  for (const index of run.recentIndices) {
    const value = histogram[index];
    if (value === null || value === undefined || !Number.isFinite(value)) return null;
    values.push(value);
  }
  return {
    values,
    priceExtremeIndex: run.priceExtremeIndex,
  };
};

/**
 * Shared strict four-bar detector. Confirmation time and price-marker position remain separate so
 * a scanner can match the current bar without moving the chart's non-repainting marker.
 */
export const calculateMacdFourBarDivergenceEvents = (
  candles: readonly MacdFourBarCandle[],
  histogram: readonly (number | null)[],
): MacdFourBarDivergenceEvent[] => {
  const events: MacdFourBarDivergenceEvent[] = [];
  const previousReferenceBySide: Record<HistogramSide, HistogramReference | null> = {
    positive: null,
    negative: null,
  };
  let currentRun: HistogramRun | null = null;

  const finishCurrentRun = (): void => {
    if (!currentRun) return;
    previousReferenceBySide[currentRun.side] = histogramReference(currentRun, histogram);
  };

  const length = Math.min(candles.length, histogram.length);
  for (let index = 0; index < length; index += 1) {
    const value = histogram[index];
    if (value === null || !Number.isFinite(value)) {
      currentRun = null;
      previousReferenceBySide.positive = null;
      previousReferenceBySide.negative = null;
      continue;
    }

    const side: HistogramSide = value >= 0 ? 'positive' : 'negative';
    if (currentRun === null || currentRun.side !== side) {
      finishCurrentRun();
      currentRun = {
        side,
        recentIndices: [],
        priceExtremeIndex: index,
        signalEmitted: false,
      };
    }

    currentRun.recentIndices.push(index);
    if (currentRun.recentIndices.length > WINDOW_SIZE) currentRun.recentIndices.shift();

    const extremeCandle = candles[currentRun.priceExtremeIndex];
    const barCandle = candles[index];
    if (!extremeCandle || !barCandle) continue;
    if (
      (side === 'negative' && barCandle.low <= extremeCandle.low) ||
      (side === 'positive' && barCandle.high >= extremeCandle.high)
    ) {
      currentRun.priceExtremeIndex = index;
    }

    if (currentRun.signalEmitted) continue;
    const currentReference = histogramReference(currentRun, histogram);
    const previousReference = previousReferenceBySide[side];
    if (!currentReference || !previousReference) continue;

    const histogramDiverges = currentReference.values.every((currentValue, offset) => {
      const previousValue = previousReference.values[offset];
      if (previousValue === undefined) return false;
      return side === 'negative' ? currentValue > previousValue : currentValue < previousValue;
    });
    if (!histogramDiverges) continue;

    const currentExtremeCandle = candles[currentReference.priceExtremeIndex];
    const previousExtremeCandle = candles[previousReference.priceExtremeIndex];
    if (!currentExtremeCandle || !previousExtremeCandle) continue;
    const priceDiverges =
      side === 'negative'
        ? currentExtremeCandle.low < previousExtremeCandle.low
        : currentExtremeCandle.high > previousExtremeCandle.high;
    if (!priceDiverges) continue;

    events.push({
      confirmedIndex: index,
      direction: side === 'negative' ? 'bullish' : 'bearish',
      priceExtremeIndex: currentReference.priceExtremeIndex,
    });
    currentRun.signalEmitted = true;
  }

  return events;
};

export const latestMacdFourBarDivergenceValue = (
  candles: readonly MacdFourBarCandle[],
  histogram = calculateMacdFourBarHistogram(candles.map((candle) => candle.close)),
): -1 | 0 | 1 => {
  const currentIndex = Math.min(candles.length, histogram.length) - 1;
  if (currentIndex < 0) return 0;
  const latest = calculateMacdFourBarDivergenceEvents(candles, histogram).at(-1);
  if (!latest || latest.confirmedIndex !== currentIndex) return 0;
  return latest.direction === 'bullish' ? 1 : -1;
};

interface NewYorkDateTimeParts {
  date: string;
  weekday: string;
  hour: number;
  minute: number;
}

const newYorkDateTimeFormatter = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/New_York',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  weekday: 'short',
  hour: 'numeric',
  minute: 'numeric',
  hourCycle: 'h23',
});

const newYorkDateTimeParts = (time: number): NewYorkDateTimeParts | null => {
  const parts = newYorkDateTimeFormatter.formatToParts(time);
  const value = (type: Intl.DateTimeFormatPartTypes): string | undefined =>
    parts.find((part) => part.type === type)?.value;
  const year = Number(value('year'));
  const month = Number(value('month'));
  const day = Number(value('day'));
  const hour = Number(value('hour'));
  const minute = Number(value('minute'));
  const weekday = value('weekday');
  if (
    !Number.isInteger(year) ||
    !Number.isInteger(month) ||
    !Number.isInteger(day) ||
    !Number.isInteger(hour) ||
    !Number.isInteger(minute) ||
    !weekday
  ) {
    return null;
  }
  return {
    date: `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`,
    weekday,
    hour,
    minute,
  };
};

const isWeekday = (value: NewYorkDateTimeParts): boolean =>
  value.weekday !== 'Sat' && value.weekday !== 'Sun';

const previousWeekdayDate = (time: number): string | null => {
  for (let days = 1; days <= 7; days += 1) {
    const candidate = newYorkDateTimeParts(time - days * DAY_MS);
    if (candidate && isWeekday(candidate)) return candidate.date;
  }
  return null;
};

const utcCalendarWeekStart = (time: number): number => {
  const date = new Date(time);
  const day = date.getUTCDay();
  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate() - ((day + 6) % 7));
};

const isWeeklyCandleFresh = (asOf: number, now: number): boolean => {
  const current = newYorkDateTimeParts(now);
  if (!current) return false;
  const currentDate = Date.parse(`${current.date}T00:00:00Z`);
  const currentDay = new Date(currentDate).getUTCDay();
  const currentMinute = current.hour * 60 + current.minute;
  const currentWeekCompleted =
    currentDay === 0 || currentDay === 6 || (currentDay === 5 && currentMinute >= 16 * 60 + 15);
  const completedWeekStart =
    utcCalendarWeekStart(currentDate) - (currentWeekCompleted ? 0 : 7 * DAY_MS);
  return utcCalendarWeekStart(asOf) === completedWeekStart;
};

const isMonthlyCandleFresh = (asOf: number, now: number): boolean => {
  const currentLocal = newYorkDateTimeParts(now);
  if (!currentLocal) return false;
  const [year, month, day] = currentLocal.date.split('-').map(Number) as [number, number, number];
  const lastWeekday = new Date(Date.UTC(year, month, 0));
  while (lastWeekday.getUTCDay() === 0 || lastWeekday.getUTCDay() === 6) {
    lastWeekday.setUTCDate(lastWeekday.getUTCDate() - 1);
  }
  const currentMonthCompleted =
    day > lastWeekday.getUTCDate() ||
    (day === lastWeekday.getUTCDate() &&
      currentLocal.hour * 60 + currentLocal.minute >= 16 * 60 + 15);
  const candle = new Date(asOf);
  const completedMonth = year * 12 + month - 1 - (currentMonthCompleted ? 0 : 1);
  return candle.getUTCFullYear() * 12 + candle.getUTCMonth() === completedMonth;
};

const INTRADAY_FIRST_CURRENT_SESSION_MINUTE: Record<string, number> = {
  '1': 9 * 60 + 46,
  '5': 9 * 60 + 50,
  '15': 10 * 60,
  '30': 10 * 60 + 15,
  '60': 10 * 60 + 45,
  '120': 11 * 60 + 45,
  '240': 12 * 60 + 45,
};

const INTRADAY_MAX_OPEN_SESSION_AGE_MS: Record<string, number> = {
  '1': 45 * 60 * 1000,
  '5': 50 * 60 * 1000,
  '15': HOUR_MS,
  '30': 75 * 60 * 1000,
  '60': 2 * HOUR_MS,
  '120': 5 * HOUR_MS,
  '240': 8 * HOUR_MS,
};

/** A uniformly old lake snapshot must never be presented as a current-bar signal. */
export const isMacdFourBarDivergenceCandleFresh = (
  timeframe: string,
  asOf: number,
  now = Date.now(),
): boolean => {
  if (!Number.isSafeInteger(asOf) || asOf <= 0 || asOf > now) return false;
  if (timeframe === '1W') return isWeeklyCandleFresh(asOf, now);
  if (timeframe === '1M') return isMonthlyCandleFresh(asOf, now);
  const firstCurrentSessionMinute =
    timeframe === '1D' ? 16 * 60 + 15 : INTRADAY_FIRST_CURRENT_SESSION_MINUTE[timeframe];
  if (firstCurrentSessionMinute === undefined) return false;

  const current = newYorkDateTimeParts(now);
  const candle = newYorkDateTimeParts(asOf);
  if (!current || !candle) return false;
  const currentMinute = current.hour * 60 + current.minute;
  const currentSessionAvailable = isWeekday(current) && currentMinute >= firstCurrentSessionMinute;
  const expectedDate = currentSessionAvailable ? current.date : previousWeekdayDate(now);
  if (!expectedDate || candle.date !== expectedDate) return false;

  const regularSessionOpen =
    timeframe !== '1D' &&
    isWeekday(current) &&
    currentMinute >= 9 * 60 + 30 &&
    currentMinute < 16 * 60;
  if (!regularSessionOpen || !currentSessionAvailable) return true;
  const maxOpenSessionAge = INTRADAY_MAX_OPEN_SESSION_AGE_MS[timeframe];
  return maxOpenSessionAge !== undefined && now - asOf <= maxOpenSessionAge;
};

export interface CanonicalTwoHourCandleGroup<Candle extends { time: number }> {
  time: number;
  sources: Candle[];
}

/** Shared regular-session grouping; callers project either full OHLCV or MACD-only candles. */
export const canonicalTwoHourCandleGroups = <Candle extends { time: number }>(
  candles: readonly Candle[],
): Array<CanonicalTwoHourCandleGroup<Candle>> => {
  const grouped = new Map<number, Candle[]>();
  for (const candle of [...candles].sort((left, right) => left.time - right.time)) {
    const bucketTime = Math.floor(candle.time / TWO_HOURS_MS) * TWO_HOURS_MS;
    const bucket = grouped.get(bucketTime) ?? [];
    bucket.push(candle);
    grouped.set(bucketTime, bucket);
  }

  return Array.from(grouped.entries()).flatMap(([time, sources]) => {
    const [first, second] = sources;
    const consecutivePair =
      sources.length === 2 &&
      first !== undefined &&
      second !== undefined &&
      second.time - first.time === HOUR_MS;
    const source = sources.length === 1 ? (first ?? null) : null;
    const local = source ? newYorkDateTimeParts(source.time) : null;
    const bucket = (candleTime: number): number =>
      Math.floor(candleTime / TWO_HOURS_MS) * TWO_HOURS_MS;
    const completeSessionEdge =
      source !== null &&
      local?.minute === 30 &&
      ((local.hour === 9 && bucket(source.time + HOUR_MS) !== time) ||
        (local.hour === 15 && bucket(source.time - HOUR_MS) !== time));
    return consecutivePair || completeSessionEdge ? [{ time, sources }] : [];
  });
};
