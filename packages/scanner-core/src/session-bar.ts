// The forming daily bar of a US listing nobody charts, as the scanner holds it between the open and
// the lake storing that session. The scanner service folds it into daily reads and data-quality's
// scanner audit accepts the rows built from it; both decide with `sessionBarFoldsOver`, so they
// cannot disagree about which rows carry it.

import type { Candle } from './indicators.ts';
import { periodChangePercent } from './period-change.ts';
import type { ScannerRow } from './query.ts';
import { formatExchangeDate, getExchangePeriodKey } from './vwap-snapshot.ts';

/** 09:30 New York: a session bar's key minus this is midnight of its New York date. */
export const SESSION_BAR_OPEN_OFFSET_MS = (9 * 60 + 30) * 60_000;

/**
 * How long a bar may stand in for a session the lake never stored. Four days spans a Friday bar
 * through a holiday Monday's nightly sweep. Past it the row falls back to the lake, so a session no
 * provider ever settles cannot stay a row's last bar for good.
 */
export const SESSION_BAR_MAX_AGE_MS = 4 * 86_400_000;

// Built on first use: the app imports this package too, and most of its pages never need it.
let newYorkClock: Intl.DateTimeFormat | null = null;

/** Whether `time` is 09:30:00 New York, the key the lake gives a US session's daily bar. */
export const isNewYorkSessionOpenKey = (time: number): boolean => {
  if (!Number.isSafeInteger(time) || time <= 0 || time % 1_000 !== 0) return false;
  newYorkClock ??= new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/New_York',
    hourCycle: 'h23',
    hour: 'numeric',
    minute: 'numeric',
    second: 'numeric',
  });
  const clock = { hour: -1, minute: -1, second: -1 };
  for (const part of newYorkClock.formatToParts(time)) {
    if (part.type in clock) clock[part.type as keyof typeof clock] = Number(part.value);
  }
  return clock.hour === 9 && clock.minute === 30 && clock.second === 0;
};

/**
 * A forming daily bar and the key of the provider's daily bar before it. The previous key is what
 * ties the bar to the stored series: a bar may follow only a series that already holds the session
 * before it.
 */
export interface SessionBar extends Candle {
  previousTime: number;
}

/**
 * Whether a session bar continues the stored daily series: the series holds the provider's previous
 * session and nothing from the bar's own, and the bar is recent enough to use.
 *
 * Compared by New York date, not by key: a stored row for a session may sit at the open, at Yahoo's
 * quote clock or at an evening restatement time, and all of them fall on that date. Requiring the
 * previous session keeps a bar off a series that stopped days ago, where it would turn a multi-day
 * move into one session's change. A stored flat row for a session the listing did not trade is
 * newer than the provider's previous bar and still counts. A series with no stored candle gets no
 * bar: a bar alone never creates a row.
 */
export const sessionBarFoldsOver = (
  bar: Pick<SessionBar, 'time' | 'previousTime'>,
  latestStoredTime: number | null | undefined,
  now: number,
): boolean =>
  latestStoredTime !== null &&
  latestStoredTime !== undefined &&
  latestStoredTime >= bar.previousTime - SESSION_BAR_OPEN_OFFSET_MS &&
  latestStoredTime < bar.time - SESSION_BAR_OPEN_OFFSET_MS &&
  bar.previousTime < bar.time &&
  bar.time <= now &&
  bar.time >= now - SESSION_BAR_MAX_AGE_MS;

/**
 * The stored oldest-first daily tail with the session bar appended when it folds over it. With a
 * read `limit`, the oldest bar makes room so the tail keeps the length a lake-only read would have.
 */
export const foldSessionBar = (
  candles: readonly Candle[],
  bar: SessionBar | undefined,
  now: number,
  limit: number | null = null,
): Candle[] => {
  if (!bar || !sessionBarFoldsOver(bar, candles.at(-1)?.time, now)) return [...candles];
  const kept = limit !== null && candles.length >= limit ? candles.slice(candles.length - limit + 1) : candles;
  const { time, open, high, low, close, volume } = bar;
  return [...kept, { time, open, high, low, close, volume }];
};

/**
 * What a daily scanner row stored beyond its `ScannerRow` fields that the overlay needs: the
 * previous bar's volume, the mean volume of the 10 bars before the row's bar, and the closes Chg %
 * 1W and 1M are measured from for the row's bar.
 */
export interface SessionBarOverlayInputs {
  previousVolume?: number;
  previousAverageVolume10d?: number;
  previousWeekClose?: number;
  previousMonthClose?: number;
}

/** The rolling performance columns, each `(price / anchor - 1) * 100` against a fixed anchor. */
const ROLLING_PERFORMANCE_FIELDS = [
  'performance1w',
  'performance1m',
  'performance3m',
  'performance6m',
  'performance1y',
  'performanceYtd',
] as const;

const NEW_YORK = 'America/New_York';

const percentOf = (value: number, base: number | undefined): number | undefined =>
  base !== undefined && Number.isFinite(base) && base > 0 ? (value / base) * 100 : undefined;

/**
 * A daily `stocks` row with the bar-derived columns of a session bar that folds over its series
 * (`sessionBarFoldsOver`), so a scan reads the newest bar without waiting for the row's paced
 * rebuild. Indicators, averages and extremes stay as stored. Decided by New York date:
 *
 * 1. The row is on the bar's own date: it was built from an earlier version of this bar, so the
 *    previous close is `price - change` and the previous volume and 10-bar mean are the row's own
 *    previous values.
 * 2. The row is on the bar's previous date: the row's bar is the one before, so the previous close
 *    is the row's price, the previous volume its volume, and the 10-bar mean before the session
 *    bar is the row's own `averageVolume10d`.
 *
 * Any other row comes back unchanged (the same object). Never changes `row`.
 *
 * The rolling performance columns keep their anchor, `price / (1 + perf / 100)`. That is exact in
 * case 1; in case 2 the anchor is the row's, which can be one session off the bar's until the
 * rebuild reaches the row. A bar that opens a new year is its own YTD anchor.
 */
export const overlaySessionBar = <Row extends ScannerRow>(
  row: Row,
  inputs: SessionBarOverlayInputs,
  bar: Pick<SessionBar, 'time' | 'previousTime' | 'open' | 'high' | 'low' | 'close' | 'volume'>,
): Row => {
  if (row.asOf === undefined) return row;
  const rowDate = formatExchangeDate(row.asOf, NEW_YORK);
  const sameSession = rowDate === formatExchangeDate(bar.time, NEW_YORK);
  const previousSession = !sameSession && rowDate === formatExchangeDate(bar.previousTime, NEW_YORK);
  if (!sameSession && !previousSession) return row;

  const previousClose = sameSession ? row.price - row.change : row.price;
  const previousVolume = sameSession ? inputs.previousVolume : row.volume;
  const previousAverageVolume = sameSession ? inputs.previousAverageVolume10d : row.averageVolume10d;
  const { open, high, low, close, volume } = bar;

  const overlaid: ScannerRow = {
    ...row,
    price: close,
    asOf: bar.time,
    open,
    high,
    low,
    volume,
    quoteVolume: close * volume,
    change: close - previousClose,
    changePercent: percentOf(close - previousClose, previousClose) ?? 0,
  };
  const optional = overlaid as unknown as Record<string, number | undefined>;
  const set = (key: string, value: number | undefined): void => {
    if (value === undefined || !Number.isFinite(value)) delete optional[key];
    else optional[key] = value;
  };
  set('gapPercent', percentOf(open - previousClose, previousClose));
  set('changeFromOpen', open > 0 ? close - open : undefined);
  set('changeFromOpenPercent', percentOf(close - open, open));
  set('volatility', percentOf(high - low, low));
  // A row written before its previous volume or 10-bar mean was stored keeps its own values.
  if (previousVolume !== undefined) {
    set('volumeChange', volume - previousVolume);
    set('volumeChangePercent', percentOf(volume - previousVolume, previousVolume));
  }
  if (previousAverageVolume !== undefined && previousAverageVolume > 0) {
    const relativeVolume = volume / previousAverageVolume;
    set('relativeVolume10d', relativeVolume);
    overlaid.technicals = { ...row.technicals, relative_volume_10d_calc: relativeVolume };
  }

  // Chg % 1W / 1M: a bar in a newer week or month than the row's measures from the row's close.
  const newPeriod = (period: 'week' | 'month'): boolean =>
    previousSession &&
    getExchangePeriodKey(bar.time, period, NEW_YORK) !== getExchangePeriodKey(row.asOf!, period, NEW_YORK);
  const weekReference = newPeriod('week') ? row.price : inputs.previousWeekClose;
  const monthReference = newPeriod('month') ? row.price : inputs.previousMonthClose;
  set('changePercent1w', periodChangePercent(close, weekReference));
  set('changePercent1m', periodChangePercent(close, monthReference));

  for (const field of ROLLING_PERFORMANCE_FIELDS) {
    const performance = row[field];
    if (performance === undefined || row.price <= 0 || performance <= -100) continue;
    set(field, (close / (row.price / (1 + performance / 100)) - 1) * 100);
  }
  // `Perf.YTD` is anchored at the open of the year's first bar (`metrics.ts`, UTC year): a bar that
  // opens a new year is its own anchor.
  if (previousSession && new Date(bar.time).getUTCFullYear() !== new Date(row.asOf).getUTCFullYear()) {
    set('performanceYtd', percentOf(close - open, open));
  }
  return overlaid as Row;
};
