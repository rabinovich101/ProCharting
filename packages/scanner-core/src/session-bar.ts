// The forming daily bar of a US listing nobody charts, as the scanner holds it between the open and
// the lake storing that session. The scanner service folds it into daily reads and data-quality's
// scanner audit accepts the rows built from it; both decide with `sessionBarFoldsOver`, so they
// cannot disagree about which rows carry it.

import type { Candle } from './indicators.ts';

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
