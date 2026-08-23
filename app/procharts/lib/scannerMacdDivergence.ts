import {
  calculateMacdFourBarDivergenceSignals,
  calculateMacdSeries,
  getIndicatorDefinition,
  type Candle,
} from './indicators';
import {
  scannerMacdDivergenceColumn,
  type ScannerMacdDivergenceRequest,
  type ScannerRow,
} from './scanner';
import { SCANNER_MAX_DAILY_BARS } from './scannerSlope';

const definition = getIndicatorDefinition('macd-four-bar-divergence');
const defaults = definition.defaults;
const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
const TWO_HOURS_MS = 2 * HOUR_MS;
const CANONICAL_STOCK_SYMBOL_PATTERN = /^[A-Z0-9][A-Z0-9.^-]{0,29}$/;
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
const MACD_INTRADAY_FIRST_CURRENT_SESSION_MINUTE: Record<
  Exclude<ScannerMacdDivergenceRequest['timeframe'], '1D' | '1W' | '1M'>,
  number
> = {
  '1': 9 * 60 + 46,
  '5': 9 * 60 + 50,
  '15': 10 * 60,
  '30': 10 * 60 + 15,
  '60': 10 * 60 + 45,
  '120': 11 * 60 + 45,
  '240': 12 * 60 + 45,
};
const MACD_INTRADAY_MAX_OPEN_SESSION_AGE_MS: Record<
  Exclude<ScannerMacdDivergenceRequest['timeframe'], '1D' | '1W' | '1M'>,
  number
> = {
  '1': 45 * 60 * 1000,
  '5': 50 * 60 * 1000,
  '15': HOUR_MS,
  '30': 75 * 60 * 1000,
  '60': 2 * HOUR_MS,
  '120': 5 * HOUR_MS,
  '240': 8 * HOUR_MS,
};

/** Enough history for MACD warm-up plus several complete same-sign histogram waves. */
export const SCANNER_MACD_DIVERGENCE_HISTORY_BARS = Math.min(SCANNER_MAX_DAILY_BARS, 250);
export const SCANNER_MACD_DIVERGENCE_MINIMUM_BARS =
  (defaults.slowPeriod ?? 26) + (defaults.signalPeriod ?? 9) + 9;

export const requiredMacdDivergenceBars = (
  requests: readonly ScannerMacdDivergenceRequest[],
): number => (requests.length === 0 ? 0 : SCANNER_MACD_DIVERGENCE_HISTORY_BARS);

/** TradingView displays `BRK.B`; the lake persists the canonical Yahoo key from `STOCK:BRK-B`. */
export const scannerMacdCanonicalStockSymbol = (
  row: Pick<ScannerRow, 'id' | 'symbol'>,
): string | null => {
  const idSymbol = row.id.startsWith('STOCK:') ? row.id.slice('STOCK:'.length) : '';
  const symbol = (idSymbol || row.symbol.replaceAll('.', '-')).trim().toUpperCase();
  return CANONICAL_STOCK_SYMBOL_PATTERN.test(symbol) ? symbol : null;
};

interface NewYorkDateTimeParts {
  date: string;
  weekday: string;
  hour: number;
  minute: number;
}

const newYorkDateTimeParts = (time: number): NewYorkDateTimeParts | null => {
  const parts = newYorkDateTimeFormatter.formatToParts(time);
  const value = (type: Intl.DateTimeFormatPartTypes) =>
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

const isWeekday = (value: NewYorkDateTimeParts) =>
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

const isScannerWeeklyCandleFresh = (asOf: number, now: number): boolean => {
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

const isScannerMonthlyCandleFresh = (asOf: number, now: number): boolean => {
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

/** A uniformly old lake snapshot must not be presented as a current-bar signal. */
export const isScannerMacdCandleFresh = (
  timeframe: ScannerMacdDivergenceRequest['timeframe'],
  asOf: number,
  now = Date.now(),
): boolean => {
  if (!Number.isSafeInteger(asOf) || asOf <= 0 || asOf > now) return false;
  if (timeframe === '1W') return isScannerWeeklyCandleFresh(asOf, now);
  if (timeframe === '1M') return isScannerMonthlyCandleFresh(asOf, now);

  const current = newYorkDateTimeParts(now);
  const candle = newYorkDateTimeParts(asOf);
  if (!current || !candle) return false;
  const currentMinute = current.hour * 60 + current.minute;
  const currentSessionAvailable =
    isWeekday(current) &&
    currentMinute >=
      (timeframe === '1D' ? 16 * 60 + 15 : MACD_INTRADAY_FIRST_CURRENT_SESSION_MINUTE[timeframe]);
  const expectedDate = currentSessionAvailable ? current.date : previousWeekdayDate(now);
  if (!expectedDate || candle.date !== expectedDate) return false;

  const regularSessionOpen =
    timeframe !== '1D' &&
    isWeekday(current) &&
    currentMinute >= 9 * 60 + 30 &&
    currentMinute < 16 * 60;
  return (
    !regularSessionOpen ||
    !currentSessionAvailable ||
    now - asOf <= MACD_INTRADAY_MAX_OPEN_SESSION_AGE_MS[timeframe]
  );
};

/**
 * The lake has canonical 1h and 4h stock candles but no native 2h series. Match the lake's
 * higher-hour convention by UTC-flooring settled, regular-session 1h candles. A singleton is
 * complete only at a normal US-session edge; any other missing partner fails closed.
 */
export const aggregateCanonicalTwoHourCandles = (candles: readonly Candle[]): Candle[] => {
  const grouped = new Map<number, Candle[]>();
  for (const candle of [...candles].sort((left, right) => left.time - right.time)) {
    const bucketTime = Math.floor(candle.time / TWO_HOURS_MS) * TWO_HOURS_MS;
    const bucket = grouped.get(bucketTime) ?? [];
    bucket.push(candle);
    grouped.set(bucketTime, bucket);
  }

  return Array.from(grouped.entries()).flatMap(([time, sources]): Candle[] => {
    const consecutivePair = sources.length === 2 && sources[1]!.time - sources[0]!.time === HOUR_MS;
    const source = sources.length === 1 ? sources[0]! : null;
    const local = source ? newYorkDateTimeParts(source.time) : null;
    const bucket = (candleTime: number) => Math.floor(candleTime / TWO_HOURS_MS) * TWO_HOURS_MS;
    const completeSessionEdge =
      source !== null &&
      local?.minute === 30 &&
      ((local.hour === 9 && bucket(source.time + HOUR_MS) !== time) ||
        (local.hour === 15 && bucket(source.time - HOUR_MS) !== time));
    if (!consecutivePair && !completeSessionEdge) return [];

    const first = sources[0]!;
    const last = sources.at(-1)!;
    return [
      {
        time,
        open: first.open,
        high: Math.max(...sources.map((candle) => candle.high)),
        low: Math.min(...sources.map((candle) => candle.low)),
        close: last.close,
        volume: sources.reduce((sum, candle) => sum + candle.volume, 0),
      },
    ];
  });
};

/**
 * The event confirms on the bar where every rule first passes. Its chart marker can point to an
 * earlier price extreme, so scanner matching must read `confirmedIndex`, never `marker.index`.
 */
export const latestMacdFourBarDivergenceValue = (
  candles: Candle[],
  histogram: Array<number | null>,
): -1 | 0 | 1 => {
  const currentIndex = Math.min(candles.length, histogram.length) - 1;
  if (currentIndex < 0) return 0;
  const signals = calculateMacdFourBarDivergenceSignals(candles, histogram);
  const latest = signals[signals.length - 1];
  if (!latest || latest.confirmedIndex !== currentIndex) return 0;
  return latest.direction === 'bullish' ? 1 : -1;
};

/** Current-bar signal using the built-in chart overlay's shipped MACD settings. */
export const scannerMacdDivergenceValues = (
  candles: Candle[],
  request: ScannerMacdDivergenceRequest,
): Record<string, number> => {
  const fastPeriod = defaults.fastPeriod ?? 12;
  const slowPeriod = defaults.slowPeriod ?? 26;
  const signalPeriod = defaults.signalPeriod ?? 9;
  if (candles.length < SCANNER_MACD_DIVERGENCE_MINIMUM_BARS) return {};

  const values = candles.map((candle) => candle.close);
  const { histogram } = calculateMacdSeries(
    values,
    fastPeriod,
    slowPeriod,
    signalPeriod,
    defaults.oscillatorMaType ?? 'EMA',
    defaults.signalMaType ?? 'EMA',
  );
  return {
    [scannerMacdDivergenceColumn(request.timeframe)]: latestMacdFourBarDivergenceValue(
      candles,
      histogram,
    ),
  };
};
