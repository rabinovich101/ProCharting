// Upstream candle sources for every Yahoo-served venue: stocks, indices, forex,
// commodities and bonds. Ported from the app's proven provider code
// (app/procharts/app/api/stocks/_lib.ts) — the lake is an independent service,
// so this duplication is deliberate and bounded here.

import { setTimeout as delay } from 'node:timers/promises';
import {
  validateCandle,
  type Candle,
  type SourcedCandle,
  type TradingHours,
  type ValidateCandleOptions,
} from '../types.ts';
import { settledCandleBatchEndTime } from '../candle-batch-settlement.ts';
import {
  canonicalPeriodOpen,
  exchangeDayStart,
  INTERVAL_MS,
  utcDayStart,
  type Interval,
} from '../intervals.ts';
import {
  BASIS_TOLERANCE,
  findTrustedDailyBasis,
  isOneFactorApart,
  isSamePriceBasis,
  isSplitFactor,
  isStepOfFactor,
  isTradedSession,
  judgeSipSession,
  selectYahooOnlyDays,
  type TrustedDailyBasis,
} from './sip-basis.ts';
import {
  judgeUntradedDays,
  readHistoryStart,
  type HistoryStart,
  type UntradedDaysVerdict,
} from './sip-listing.ts';

// Caret prefixes are Yahoo indices and rate series (^GSPC, ^TNX); '=' carries the
// forex and futures suffixes (EURUSD=X, GC=F, ZN=F). Kept deliberately
// character-restricted because the value goes straight into a URL path.
export const YAHOO_SYMBOL_PATTERN = /^[A-Z0-9^][A-Z0-9.^=-]{0,29}$/;
const STOCK_SYMBOL_PATTERN = /^[A-Z]{1,5}(?:\.[A-Z])?$/;

const YAHOO_CHART_BASE = 'https://query2.finance.yahoo.com/v8/finance/chart';
const ALPACA_DATA_BASE = 'https://data.alpaca.markets';
const ALPACA_TRADING_BASE = 'https://api.alpaca.markets';

const DAY_MS = 24 * 60 * 60 * 1000;
export const ALPACA_HISTORY_START_MS = Date.UTC(2020, 6, 27);
export const ALPACA_DAILY_CANONICAL_HISTORY_START_MS = Date.UTC(2020, 6, 27, 13, 30);
// The configured Alpaca plan exposes consolidated SIP history with a 15-minute
// delay. IEX is real-time but is only one exchange and is not canonical OHLCV.
export const ALPACA_SIP_DELAY_MS = 15 * 60 * 1000;

const ALPACA_TIMEFRAMES: Partial<Record<Interval, string>> = {
  '1m': '1Min',
  '5m': '5Min',
  '15m': '15Min',
  '30m': '30Min',
  // Alpaca's native hour-and-up bars are UTC-anchored and include extended
  // trading. Build canonical regular-session buckets from 30-minute SIP bars.
  '1h': '30Min',
  '4h': '30Min',
  '8h': '30Min',
  '12h': '30Min',
  '1d': '1Day',
};

const DIRECT_YAHOO_INTERVALS: Partial<Record<Interval, string>> = {
  '1m': '1m',
  '5m': '5m',
  '15m': '15m',
  '30m': '30m',
  '1h': '60m',
  '1d': '1d',
  '1w': '1wk',
  '1M': '1mo',
};

const YAHOO_INTRADAY_INTERVAL_MS: Partial<Record<Interval, number>> = {
  '1m': INTERVAL_MS['1m'],
  '5m': INTERVAL_MS['5m'],
  '15m': INTERVAL_MS['15m'],
  '30m': INTERVAL_MS['30m'],
  '1h': INTERVAL_MS['1h'],
};

// 4h/8h/12h are not Yahoo intervals; they read the 60m feed and aggregate.
const AGGREGATED_INTERVAL_MS: Partial<Record<Interval, number>> = {
  '4h': INTERVAL_MS['4h'],
  '8h': INTERVAL_MS['8h'],
  '12h': INTERVAL_MS['12h'],
};

/**
 * Indices whose hourly rows overlap in Yahoo's chart, and the New York times their bars count from.
 *
 * A 60m row of theirs also holds the last prices before its key: ^VIX's of 10:00 has those from 09:30 to
 * 11:00, and ^TNX's of 09:20 starts at 09:00 on some days and at 08:30 on others. Their 5m rows are right,
 * so `1h` to `12h` are made of these, with the hours where TradingView has them (^VIX: the night session
 * from 03:15, the day from 09:30).
 *
 * Yahoo keeps 5m rows for 60 days. The 60m rows are no substitute for older hours: each right bar would be
 * overwritten by a wide one once it is that old.
 *
 * A list, because nothing in a chart tells: ^OEX is on the exchange of ^VVIX, and its hours are right.
 */
const OVERLAPPING_HOUR_OPEN_CLOCKS: ReadonlyMap<string, readonly [number, number][]> = new Map([
  [
    '^VIX',
    [
      [3, 15],
      [9, 30],
    ],
  ],
  ['^TNX', [[8, 20]]],
  ['^TYX', [[8, 20]]],
  ['^FVX', [[8, 20]]],
  ['^IRX', [[8, 20]]],
  ['^VIX1D', [[9, 30]]],
  ['^VIX9D', [[9, 30]]],
  ['^VIX3M', [[9, 30]]],
  ['^VIX6M', [[9, 30]]],
  ['^VVIX', [[9, 30]]],
  ['^VXN', [[9, 30]]],
  ['^VXD', [[9, 30]]],
  ['^OVX', [[9, 30]]],
  ['^GVZ', [[9, 30]]],
  ['^OMXC25', [[9, 30]]],
]);

const NEW_YORK_TIME_ZONE = 'America/New_York';
const NEW_YORK_DATE_TIME_FORMATTER = new Intl.DateTimeFormat('en-US', {
  timeZone: NEW_YORK_TIME_ZONE,
  hourCycle: 'h23',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
});
const NEW_YORK_WEEKDAY_FORMATTER = new Intl.DateTimeFormat('en-US', {
  timeZone: NEW_YORK_TIME_ZONE,
  weekday: 'short',
});

/**
 * Whether a daily key falls on a Saturday or Sunday for a listing on New York time, which no
 * such listing trades: Yahoo publishes none of those days for GC=F, CL=F, ZN=F or any other
 * New York listing, and serves DX-Y.NYB's and CT=F's Sundays as null placeholders.
 *
 * Futures reopen on Sunday evening (18:00 New York) for Monday's session, while Yahoo's
 * `currentTradingPeriod.regular` still describes the New York calendar day until midnight:
 * Sunday 04:00Z-Monday 03:59Z. So until midnight Yahoo keys Monday's forming row at Sunday
 * 04:00Z in a multi-session window, at the quote clock in a single-session one (which
 * `realignYahooDailyLiveQuote` then moves to the period start), and when the Sunday slot is a
 * null placeholder `recoverFormingDailyCandle` folds the evening's minutes onto it. Each path
 * stored a Sunday bar Yahoo never publishes: 19 rows across 16 series on 2026-09-20 and 09-27.
 * The row is Monday's session (CL=F's Sunday open 93.58 is Yahoo's Monday open), and Yahoo
 * keys it on Monday once New York's period rolls, so dropping it loses nothing.
 *
 * Only New York is known to have no weekend session; Tadawul trades Sunday to Thursday.
 */
export const isWeekendKeyForNewYorkListing = (
  time: number,
  exchangeTimeZone: unknown,
): boolean => {
  if (exchangeTimeZone !== NEW_YORK_TIME_ZONE) return false;
  const weekday = NEW_YORK_WEEKDAY_FORMATTER.format(new Date(time));
  return weekday === 'Sat' || weekday === 'Sun';
};

// CME Globex halts at 17:00 New York and reopens at 18:00 for the next trade date; CBOT grains
// reopen at 20:00 and ICE softs not at all. Yahoo's 1h feed for GC=F, CL=F and ZN=F opens every
// session at 18:00.
const NEW_YORK_NEXT_SESSION_HOUR = 18;

/**
 * Whether `time` is past the evening reopen inside a New York listing's calendar-day period,
 * where every print already belongs to the next trade date.
 *
 * Only a period that starts at New York midnight is still current when futures reopen; a stock's
 * or an index's ends at 16:00. Weekday evenings repeat the Sunday defect of
 * `isWeekendKeyForNewYorkListing`: until midnight Yahoo keys the next session's forming row at
 * the current period start, and every poll overwrote that day's settled bar with it. Yahoo
 * restates the day after midnight and the next poll heals it, unless the day comes back as a null
 * placeholder: GC=F 2026-09-28 still holds Tuesday's open 4150.1, the price at 22:00Z Monday.
 */
export const isNextSessionTimeForNewYorkPeriod = (
  time: number,
  periodStart: number,
  exchangeTimeZone: unknown,
): boolean => {
  if (exchangeTimeZone !== NEW_YORK_TIME_ZONE) return false;
  const start = getNewYorkDateTimeParts(periodStart);
  if (start.hour !== 0 || start.minute !== 0) return false;
  const at = getNewYorkDateTimeParts(time);
  return (
    at.year === start.year &&
    at.month === start.month &&
    at.day === start.day &&
    at.hour >= NEW_YORK_NEXT_SESSION_HOUR
  );
};

/**
 * Drop the daily row at the current period start once Yahoo's quote clock is past the evening
 * reopen: a row that holds a print from after the reopen is the next session, or the current day
 * mixed with it, never the current day's bar. It runs after `realignYahooDailyLiveQuote`, which
 * moves a single-session window's quote-clock row onto the period start, so both window shapes
 * reach the same check. Only the terminal row is dropped, so a response that already keys the
 * evening on the next day keeps the current day's bar.
 */
export const omitYahooNextSessionDailyRow = <T extends Candle>(
  candles: readonly T[],
  regularMarketTime: unknown,
  regularSessionStart: unknown,
  exchangeTimeZone: unknown,
): T[] => {
  const quoteTime = toEpochMs(regularMarketTime);
  const sessionStart = toEpochMs(regularSessionStart);
  const last = candles[candles.length - 1];
  return last !== undefined &&
    quoteTime !== undefined &&
    sessionStart !== undefined &&
    last.time === sessionStart &&
    isNextSessionTimeForNewYorkPeriod(quoteTime, sessionStart, exchangeTimeZone)
    ? candles.slice(0, -1)
    : [...candles];
};

// How far back Yahoo actually retains each interval. The 60m feed reaches ~2
// years; sub-hour feeds stop at 60 days; 1m at 30 days. Daily and up go back
// decades, so they stay uncapped. An expired range 422s, so starts clamp.
export const YAHOO_MAX_LOOKBACK_MS: Partial<Record<Interval, number>> = {
  '1m': 30 * DAY_MS,
  '5m': 60 * DAY_MS,
  '15m': 60 * DAY_MS,
  '30m': 60 * DAY_MS,
  '1h': 730 * DAY_MS,
  '4h': 730 * DAY_MS,
  '8h': 730 * DAY_MS,
  '12h': 730 * DAY_MS,
};

// Yahoo retains 1m bars for ~30 days but accepts at most ~7 days per request.
// Keeping this separate from retention lets the backfill page through all four
// weeks instead of mistaking the first seven-day page for the entire history.
export const YAHOO_MAX_REQUEST_SPAN_MS: Partial<Record<Interval, number>> = {
  '1m': 7 * DAY_MS,
};

// Yahoo evaluates "within the last N days" against its own server clock when
// the request lands; a mathematically exact cap is already seconds stale by
// then and gets a 422. Stay a small margin inside the cap. The clamp is
// relative to the evaluation moment (`now`), not the requested window end:
// for capped intervals a historical window end would produce a range Yahoo
// has already discarded.
const YAHOO_LOOKBACK_SAFETY_MS = 6 * 60 * 60 * 1000;

export const clampYahooStart = (
  interval: Interval,
  start: number,
  end: number,
  now: number,
): number => {
  const maxLookbackMs = YAHOO_MAX_LOOKBACK_MS[interval];
  const maxRequestSpanMs = YAHOO_MAX_REQUEST_SPAN_MS[interval];
  const retentionStart =
    maxLookbackMs === undefined ? start : now - maxLookbackMs + YAHOO_LOOKBACK_SAFETY_MS;
  const requestSpanStart = maxRequestSpanMs === undefined ? start : end - maxRequestSpanMs;
  return Math.max(start, retentionStart, requestSpanStart);
};

const FIRST_EPOCH_MONDAY_MS = Date.UTC(1970, 0, 5);

/**
 * The `period1` (epoch seconds) of a Yahoo chart request starting at `start`.
 *
 * When a 1wk request's `period1` falls on a UTC date from Jan 1 up to that year's first Monday,
 * Yahoo keys every row of the response on Jan 1's weekday, and each row aggregates that weekday
 * through the next six days (measured 2026-10-19: 2016-01-01..03 give Friday weeks, 2026-01-04
 * 23:59Z gives Thursday weeks and 2026-01-05 00:00Z Monday weeks; ^N225 at 2026-01-04 15:00Z,
 * already Monday in Tokyo, still gets Thursday weeks). `period1=0` is such a date, which gave
 * IBM and KO Thursday weeks for 1970-1972. A UTC Monday never triggers it, so a 1wk request starts
 * at the UTC Monday at or before `start`. The extra week Yahoo then returns is keyed before
 * `start` and is filtered out. 1970-01-05 is the floor because EURUSD=X and GC=F reject a
 * negative `period1`; the week before it is keyed before 1970 and is never stored. Monthly rows
 * are always keyed on the 1st, so 1mo keeps `start`. A listing whose first trade falls in such a
 * week gets the Jan 1 grid from any earlier `period1` (`readYearStartListingWeek`).
 */
const yahooPeriod1 = (interval: Interval, start: number): number =>
  interval === '1w'
    ? Math.max(canonicalPeriodOpen(start, '1w'), FIRST_EPOCH_MONDAY_MS) / 1000
    : Math.max(0, Math.floor(start / 1000));

export const supportsAlpacaHistory = (symbol: string, interval: Interval): boolean =>
  STOCK_SYMBOL_PATTERN.test(symbol) && ALPACA_TIMEFRAMES[interval] !== undefined;

// Compatibility name retained for existing backfill and app callers. Daily SIP
// bars are now included because they are needed to settle the canonical 1d row.
export const supportsAlpacaIntradayHistory = supportsAlpacaHistory;

const toFiniteNumber = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isFinite(value) ? value : undefined;

const toEpochMs = (value: unknown): number | undefined => {
  const parsed = toFiniteNumber(value);
  if (parsed === undefined || parsed <= 0) return undefined;
  const time = Math.abs(parsed) < 10_000_000_000 ? parsed * 1000 : parsed;
  return Number.isSafeInteger(time) ? time : undefined;
};

export const isYahooIntradayInterval = (interval: Interval): boolean =>
  YAHOO_INTRADAY_INTERVAL_MS[interval] !== undefined;

/**
 * Yahoo appends a flat zero-volume quote observation to intraday responses. Its
 * key normally matches `regularMarketTime`; after close it can instead equal the
 * regular-session end while the quote clock records a later closing trade. Use
 * provider session boundaries, including history when the current period already
 * describes tomorrow, because a regular candle starts before its session ends.
 */
export const omitYahooIntradayLiveQuote = <T extends Candle>(
  candles: readonly T[],
  interval: Interval,
  regularMarketTime: unknown,
  regularTradingPeriods: unknown = [],
): T[] => {
  if (!isYahooIntradayInterval(interval)) return [...candles];

  const canonical = omitYahooTerminalLiveQuote(candles, regularMarketTime);
  const candidate = canonical[canonical.length - 1];
  const liveQuoteTime = toEpochMs(regularMarketTime);
  if (
    canonical.length !== candles.length ||
    candidate === undefined ||
    liveQuoteTime === undefined ||
    liveQuoteTime < candidate.time ||
    !isFlatZeroVolumeCandle(candidate)
  ) {
    return canonical;
  }

  const periods: unknown[] = Array.isArray(regularTradingPeriods)
    ? regularTradingPeriods.flat(2)
    : [];
  let isRegularSessionEnd = false;
  for (const period of periods) {
    if (!period || typeof period !== 'object') continue;
    const start = toEpochMs('start' in period ? period.start : undefined);
    const end = toEpochMs('end' in period ? period.end : undefined);
    if (start === undefined || end === undefined || end <= start) continue;
    // An adjoining session can legitimately start at the previous session's end.
    if (candidate.time >= start && candidate.time < end) return canonical;
    if (candidate.time === end) isRegularSessionEnd = true;
  }

  return isRegularSessionEnd ? canonical.slice(0, -1) : canonical;
};

/** How long after a session the row of its month normally holds it. */
const MONTH_QUOTE_LIMIT_MS = 7 * DAY_MS;

/**
 * Drops the last quote from a monthly answer once it is over a week older than the current session.
 *
 * Yahoo adds it as a row of its own, and the month's row normally holds that session by then. The quote's
 * range can be on the price from before a split: with FOTB's of 2026-12-11 its December reached 258, beside
 * days of 24.5 to 27.74 after a 10:1. A month without another row keeps its quote.
 *
 * So does a month that is impossible with it, because only that gets it rebuilt from the lake's days
 * (`recoverFormingPeriodCandles`). NXTC's own December row stayed on the price from before a 1:3 split, and
 * of the whole answer only the quote's close was on the new one.
 */
export const omitYahooRepeatedMonthQuote = <T extends Candle>(
  candles: readonly T[],
  regularMarketTime: unknown,
  regularSessionStart: unknown,
  timeZone: string,
): T[] => {
  const quoteTime = toEpochMs(regularMarketTime) ?? Infinity;
  const sessionStart = toEpochMs(regularSessionStart) ?? 0;
  if (sessionStart - quoteTime <= MONTH_QUOTE_LIMIT_MS) return [...candles];
  const monthOf = (time: number): number =>
    canonicalPeriodOpen(exchangeDayStart(time, timeZone), '1M');
  const month = candles.filter(({ time }) => monthOf(time) === monthOf(quoteTime));
  const [merged] = canonicalizePeriodCandles(month, '1M', [], timeZone);
  const isRepeated = month.length > 1 && validateCandle(merged) === null;
  return isRepeated ? candles.filter(({ time }) => time !== quoteTime) : [...candles];
};

/** Yahoo's instrument types for what trades in a US stock session: shares, ADRs, warrants, funds. */
const US_STOCK_INSTRUMENT_TYPES: ReadonlySet<unknown> = new Set(['EQUITY', 'ETF']);

/** From the open to the close of a full regular session. */
const REGULAR_SESSION_MS = 6.5 * 60 * 60 * 1000;

/**
 * Drops what Yahoo lists from a US stock's early close to the end of that date.
 *
 * Every intraday chart of a short day ends it with a row keyed at the close, 13:00 New York, also
 * months later: the closing auction as a flat bar, with or without its volume, or the first bar of
 * the post-market. No shape tells it from a candle, so the session Yahoo declares for the day does.
 * At the close of a full day it lists its live quote at most (496 days, read on 2026-12-23).
 *
 * From the next morning on, the row of a 60m chart also holds the last half hour, whose own row is then
 * null, and the two cannot be taken apart: AAPL's of 2025-07-03 has the post-market's low, 201.25, on a
 * day that did not trade below 211.81. SIP serves that half hour. An index has it nowhere else, so it
 * keeps the row (`mergeYahooEarlyCloseIndexRows`), and futures trade on: Yahoo declares the stock
 * session for them too (GC=F).
 */
const omitYahooEarlyCloseRows = (
  candles: readonly Candle[],
  interval: Interval,
  meta: Record<string, unknown> | null,
  regularTradingPeriods: unknown,
): Candle[] => {
  if (
    !isYahooIntradayInterval(interval) ||
    meta?.exchangeTimezoneName !== NEW_YORK_TIME_ZONE ||
    !US_STOCK_INSTRUMENT_TYPES.has(meta.instrumentType)
  ) {
    return [...candles];
  }
  const shortSessions = readYahooTradingPeriods(regularTradingPeriods).filter(
    ({ start, end }) => end - start < REGULAR_SESSION_MS,
  );
  return candles.filter(
    ({ time }) =>
      !shortSessions.some(({ start, end }) => time >= end && time < start + SESSION_DATE_REST_MS),
  );
};

/**
 * Yahoo's US stock indices, which are computed for the stock session. An explicit list because
 * DX-Y.NYB is an `INDEX` on New York time with the stock session declared as well, and trades on.
 */
const US_STOCK_INDEX_SYMBOLS: ReadonlySet<unknown> = new Set([
  '^GSPC',
  '^DJI',
  '^IXIC',
  '^NDX',
  '^RUT',
  '^NYA',
  '^SOX',
  '^MID',
]);

/**
 * Makes one hourly bar, keyed 12:30 New York, of the end of a US stock index's short day.
 *
 * On the evening of such a day Yahoo's 60m chart has the half hour from 12:30, and at 13:00 a row with the
 * index's last prints after the close. By the next morning the 12:30 row is null and the 13:00 row holds
 * both: the same prices, the volumes added. TradingView has one bar, at 12:30. Up to 30m the 13:00 row is a
 * bar of its own, there too, and stays.
 */
const mergeYahooEarlyCloseIndexRows = (
  candles: readonly Candle[],
  interval: Interval,
  meta: Record<string, unknown> | null,
  regularTradingPeriods: unknown,
): Candle[] => {
  if (interval !== '1h' || !US_STOCK_INDEX_SYMBOLS.has(meta?.symbol)) return [...candles];
  const lastHourByClose = new Map(
    readYahooTradingPeriods(regularTradingPeriods)
      .filter(({ start, end }) => end - start < REGULAR_SESSION_MS)
      .map(({ start, end }) => [
        end,
        start + Math.floor((end - start - 1) / INTERVAL_MS['1h']) * INTERVAL_MS['1h'],
      ]),
  );
  const rekeyed = candles.map((candle) => ({
    ...candle,
    time: lastHourByClose.get(candle.time) ?? candle.time,
  }));
  // Buckets of a millisecond: only the rows that now share a time become one.
  return aggregateCandles(rekeyed, 1);
};

/**
 * Drop a terminal row that is Yahoo's quote observation rather than a candle.
 *
 * The test is the conjunction, not any part of it: the row is flat, its volume is exactly
 * zero, and its key is `regularMarketTime` itself. All three are needed because a flat
 * zero-volume row is otherwise ordinary, legitimate history -- Yahoo publishes a session
 * that did not trade exactly that way, keyed at the session open. Sampled 2026-09-19, 86 of
 * 297 US symbols held such rows (7,266 of them), SUMAU, XCBEU, HCHL and RAC carry
 * consecutive runs, and every one of the 520 recent rows stored in production matched
 * Yahoo's own daily history. Only the metadata clock separates a quote from that record.
 *
 * The daily fork needs this before `realignYahooDailyLiveQuote`, which would otherwise
 * re-key such a row onto the session open -- the one outcome nothing downstream can undo,
 * because at that key it is indistinguishable from an untraded session. Yahoo's `1d`
 * endpoint is not currently observed to emit the row (probed 2026-09-19: the `30m` terminal
 * quote is flat and empty on SPY, NVDA, SMCI and STRL, while every `1d` terminal row
 * carries real volume), so for daily this closes the laundering path rather than fixing an
 * observed payload.
 */
export const omitYahooTerminalLiveQuote = <T extends Candle>(
  candles: readonly T[],
  regularMarketTime: unknown,
): T[] => {
  const liveQuoteTime = toEpochMs(regularMarketTime);
  const candidate = candles[candles.length - 1];
  if (candidate === undefined || liveQuoteTime === undefined || candidate.time !== liveQuoteTime) {
    return [...candles];
  }

  return isFlatZeroVolumeCandle(candidate) ? candles.slice(0, -1) : [...candles];
};

const isFlatZeroVolumeCandle = (candle: Candle): boolean =>
  candle.volume === 0 &&
  candle.open === candle.high &&
  candle.open === candle.low &&
  candle.open === candle.close;

/**
 * Move Yahoo's daily live-quote row back onto the session's candle phase.
 *
 * The daily response carries the same defect the weekly one does (see
 * `canonicalizePeriodCandles`): while a session is open Yahoo can stamp the forming day's
 * row with `regularMarketTime` -- the live trade clock -- instead of the session open.
 * `omitYahooTerminalLiveQuote` has already removed the flat zero-volume observation by the
 * time this runs, so what reaches here holds the day's real OHLCV and has to be moved,
 * never discarded, or the current day loses its candle outright.
 *
 * Evidence from production before this existed: every US symbol sampled held off-phase
 * daily rows -- `2026-08-24T20:00:00Z` sitting beside a real `2026-08-24T13:30:00Z` on
 * SPY, NVDA, AAPL and nine others, and VST additionally at `2026-08-12T14:16:41Z` and
 * `18:44:04Z`, mid-session. Charts painted two candles for one day, and on a day the
 * moving key won outright the open session never got a canonical bar at all.
 *
 * The target is Yahoo's current regular-session start instead of a phase inferred from an
 * older row. This path also serves indices, forex, commodities and bonds, and the explicit
 * session timestamp remains correct on the first bar after either side's DST transition.
 *
 * The row is only touched when its key exactly matches `regularMarketTime`, the same test
 * `omitYahooIntradayLiveQuote` already makes strong enough. Missing or inconsistent session
 * metadata fails closed instead of guessing a key that could corrupt a DST boundary.
 *
 * The quote row can also belong to a session before the one `currentTradingPeriod`
 * describes. A thin name that has not printed since is served as one rollup keyed at its
 * last print, whatever the window (AFJKR on 2026-09-28: a lone `09-24T20:00:00Z` row with
 * the 09-28 period), and every sweep after that session wrote it beside the real bar: 16-82
 * such twins a day since 2026-09-16. For a New York listing whose period opens at 09:30 the
 * session is the row's own New York date -- a regular-hours print proves the exchange was
 * open that day, and early closes never move the open -- so the row is re-keyed there,
 * exact across DST. For anything else it is dropped: an FX quote on a Sunday evening
 * (EURUSD=X `2026-09-20T21:45:07Z`) belongs to no bar Yahoo publishes, and futures open
 * at 09:30 instead of midnight on special days (GC=F 2025-11-28 at 14:30Z), so no key can
 * be proven without a calendar. Such a session was keyed while its period was current.
 */
export const realignYahooDailyLiveQuote = (
  candles: readonly Candle[],
  regularMarketTime: unknown,
  regularSessionStart?: unknown,
  exchangeTimeZone?: unknown,
): Candle[] => {
  const liveQuoteTime = toEpochMs(regularMarketTime);
  const sessionStart = toEpochMs(regularSessionStart);
  if (liveQuoteTime === undefined || sessionStart === undefined || candles.length === 0) {
    return [...candles];
  }

  const live = candles[candles.length - 1];
  const settled = candles.slice(0, -1);
  const newestSettled = settled[settled.length - 1];
  if (live.time !== liveQuoteTime) return [...candles];

  const earlierSession = sessionStart > live.time;
  const canonicalTime = earlierSession
    ? newYorkSessionOpenOf(live.time, sessionStart, exchangeTimeZone)
    : sessionStart;
  if (
    canonicalTime === null ||
    canonicalTime > live.time ||
    live.time - canonicalTime >= DAY_MS ||
    (newestSettled !== undefined && canonicalTime < newestSettled.time)
  ) {
    // An earlier session's quote row is never kept at the quote clock.
    return earlierSession ? settled : [...candles];
  }

  const collision = settled.findIndex((candle) => candle.time === canonicalTime);
  if (collision === -1) {
    return [...settled, { ...live, time: canonicalTime }];
  }

  // Same day observed twice. The live row is the later snapshot of one cumulative
  // session, so its volume replaces rather than adds -- summing is what inflated a
  // weekly bar 200x before `canonicalizePeriodCandles` existed.
  const existing = settled[collision];
  const merged: Candle = {
    time: canonicalTime,
    open: existing.open,
    high: Math.max(existing.high, live.high),
    low: Math.min(existing.low, live.low),
    close: live.close,
    volume: Math.max(existing.volume, live.volume),
  };
  return settled.map((candle, index) => (index === collision ? merged : candle));
};

interface NewYorkDateTimeParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
}

const getNewYorkDateTimeParts = (time: number): NewYorkDateTimeParts => {
  const values = new Map(
    NEW_YORK_DATE_TIME_FORMATTER.formatToParts(new Date(time)).map((part) => [
      part.type,
      part.value,
    ]),
  );
  const read = (part: keyof NewYorkDateTimeParts): number => Number(values.get(part));
  return {
    year: read('year'),
    month: read('month'),
    day: read('day'),
    hour: read('hour'),
    minute: read('minute'),
  };
};

const formatNewYorkDate = (time: number): string => {
  const { year, month, day } = getNewYorkDateTimeParts(time);
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
};

const parseCalendarDate = (value: unknown): [number, number, number] | null => {
  if (typeof value !== 'string') return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const normalized = new Date(Date.UTC(year, month - 1, day));
  return normalized.getUTCFullYear() === year &&
    normalized.getUTCMonth() === month - 1 &&
    normalized.getUTCDate() === day
    ? [year, month, day]
    : null;
};

const parseCalendarClock = (value: unknown): [number, number] | null => {
  if (typeof value !== 'string') return null;
  const match = /^(\d{2}):(\d{2})$/.exec(value);
  if (!match) return null;
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  return hour <= 23 && minute <= 59 ? [hour, minute] : null;
};

const newYorkDateTimeToEpoch = (
  date: [number, number, number],
  clock: [number, number],
): number => {
  const [year, month, day] = date;
  const [hour, minute] = clock;
  const targetAsUtc = Date.UTC(year, month - 1, day, hour, minute);
  let candidate = targetAsUtc;

  // Intl exposes the zone conversion but not its offset. Two fixed-point
  // iterations resolve the UTC instant on both sides of US daylight saving.
  for (let iteration = 0; iteration < 3; iteration += 1) {
    const actual = getNewYorkDateTimeParts(candidate);
    const actualAsUtc = Date.UTC(
      actual.year,
      actual.month - 1,
      actual.day,
      actual.hour,
      actual.minute,
    );
    const difference = targetAsUtc - actualAsUtc;
    candidate += difference;
    if (difference === 0) break;
  }

  const resolved = getNewYorkDateTimeParts(candidate);
  if (
    resolved.year !== year ||
    resolved.month !== month ||
    resolved.day !== day ||
    resolved.hour !== hour ||
    resolved.minute !== minute
  ) {
    throw new Error('Could not resolve an Alpaca calendar time in America/New_York.');
  }
  return candidate;
};

/**
 * The 09:30 open of the New York session a quote row printed in, or null when the listing
 * is not a New York one opening at 09:30 and the open cannot be proven without a calendar.
 * See `realignYahooDailyLiveQuote`.
 */
const newYorkSessionOpenOf = (
  quoteTime: number,
  currentSessionStart: number,
  exchangeTimeZone: unknown,
): number | null => {
  if (exchangeTimeZone !== NEW_YORK_TIME_ZONE) return null;
  const currentOpen = getNewYorkDateTimeParts(currentSessionStart);
  if (currentOpen.hour !== 9 || currentOpen.minute !== 30) return null;
  const { year, month, day } = getNewYorkDateTimeParts(quoteTime);
  return newYorkDateTimeToEpoch([year, month, day], [9, 30]);
};

export interface AlpacaTradingSession {
  date: string;
  openTime: number;
  closeTime: number;
}

const parseAlpacaCalendar = (payload: unknown): AlpacaTradingSession[] => {
  if (!Array.isArray(payload)) throw new Error('Alpaca returned invalid market calendar data.');

  const sessions = payload.map((rawSession) => {
    if (!rawSession || typeof rawSession !== 'object') {
      throw new Error('Alpaca returned invalid market calendar data.');
    }
    const session = rawSession as Record<string, unknown>;
    const date = parseCalendarDate(session.date);
    const open = parseCalendarClock(session.open);
    const close = parseCalendarClock(session.close);
    if (!date || !open || !close || typeof session.date !== 'string') {
      throw new Error('Alpaca returned invalid market calendar data.');
    }
    const openTime = newYorkDateTimeToEpoch(date, open);
    const closeTime = newYorkDateTimeToEpoch(date, close);
    if (closeTime <= openTime) throw new Error('Alpaca returned invalid market calendar hours.');
    return { date: session.date, openTime, closeTime };
  });

  sessions.sort((left, right) => left.openTime - right.openTime);
  if (new Set(sessions.map((session) => session.date)).size !== sessions.length) {
    throw new Error('Alpaca returned duplicate market calendar dates.');
  }
  return sessions;
};

const fetchJson = async (
  url: URL,
  timeoutMs: number,
  headers: Record<string, string> = {},
  acceptHttpErrorJson = false,
  signal?: AbortSignal,
): Promise<unknown> => {
  signal?.throwIfAborted();
  for (let attempt = 0; attempt < 3; attempt += 1) {
    signal?.throwIfAborted();
    const timeoutSignal = AbortSignal.timeout(timeoutMs);
    let response: Response;
    try {
      response = await fetch(url, {
        headers: {
          accept: 'application/json',
          'user-agent': 'Mozilla/5.0 (compatible; ProChartingMarketData/1.0)',
          ...headers,
        },
        signal: signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal,
      });
    } catch (error) {
      signal?.throwIfAborted();
      if (attempt === 2) throw error;
      await delay(500 * 2 ** attempt, undefined, { signal });
      continue;
    }

    let body: string;
    try {
      body = await response.text();
    } catch (error) {
      signal?.throwIfAborted();
      if (attempt === 2) throw error;
      await delay(500 * 2 ** attempt, undefined, { signal });
      continue;
    }
    const transient = response.status === 429 || response.status >= 500;
    if (transient && attempt < 2) {
      const retryAfterSeconds = Number(response.headers.get('retry-after'));
      const delayMs =
        Number.isFinite(retryAfterSeconds) && retryAfterSeconds > 0
          ? Math.min(retryAfterSeconds * 1000, 30_000)
          : 500 * 2 ** attempt;
      await delay(delayMs, undefined, { signal });
      continue;
    }

    let payload: unknown;
    try {
      payload = JSON.parse(body) as unknown;
    } catch (error) {
      if (!response.ok) throw new Error(`${url.hostname} returned HTTP ${response.status}.`);
      throw new Error(`${url.hostname} returned invalid JSON.`, { cause: error });
    }
    if (!response.ok && !acceptHttpErrorJson) {
      throw new Error(`${url.hostname} returned HTTP ${response.status}.`);
    }
    signal?.throwIfAborted();
    return payload;
  }

  throw new Error(`${url.hostname} request failed after retries.`);
};

// ---------------------------------------------------------------------------
// Alpaca (preferred for US intraday when credentials exist)

const getAlpacaHeaders = (): Record<string, string> | null => {
  const keyId = process.env.ALPACA_API_KEY ?? process.env.ALPACA_API_KEY_ID;
  const secretKey = process.env.ALPACA_SECRET_KEY ?? process.env.ALPACA_API_SECRET_KEY;
  if (!keyId || !secretKey) return null;
  return {
    'APCA-API-KEY-ID': keyId,
    'APCA-API-SECRET-KEY': secretKey,
  };
};

export const fetchAlpacaCalendar = async (
  startTime: number,
  endTime: number,
  timeoutMs: number,
  headers: Record<string, string>,
  signal?: AbortSignal,
): Promise<AlpacaTradingSession[]> => {
  const url = new URL(`${ALPACA_TRADING_BASE}/v2/calendar`);
  url.searchParams.set('start', formatNewYorkDate(startTime));
  url.searchParams.set('end', formatNewYorkDate(endTime));
  return parseAlpacaCalendar(await fetchJson(url, timeoutMs, headers, false, signal));
};

/** The opens of the New York sessions of a range, which key their daily bars; none without access. */
export const fetchSessionOpens = async (
  startTime: number,
  endTime: number,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<number[]> => {
  const headers = getAlpacaHeaders();
  if (!headers) return [];
  const sessions = await fetchAlpacaCalendar(startTime, endTime, timeoutMs, headers, signal);
  return sessions.map(({ openTime }) => openTime);
};

export const hasAlpacaIntradayAccess = (symbol: string, interval: Interval): boolean =>
  supportsAlpacaHistory(symbol, interval) && getAlpacaHeaders() !== null;

export const isAlpacaSipWindowComplete = (endTime: number, now = Date.now()): boolean =>
  endTime <= now - ALPACA_SIP_DELAY_MS;

const alpacaCanonicalSettlementLookaheadMs = (interval: Interval): number => {
  if (interval === '1d') return 6.5 * 60 * 60 * 1000;
  const aggregationIntervalMs = AGGREGATED_INTERVAL_MS[interval];
  return aggregationIntervalMs === undefined
    ? INTERVAL_MS[interval]
    : aggregationIntervalMs + INTERVAL_MS['1h'];
};

export const isAlpacaSipRangeComplete = (
  interval: Interval,
  endTime: number,
  now = Date.now(),
): boolean =>
  isAlpacaSipWindowComplete(endTime + alpacaCanonicalSettlementLookaheadMs(interval), now);

export type StockProviderMode = 'yahoo' | 'alpaca';

/** A split as Yahoo records it: its day (epoch ms) and its ratio (natural log, 2:1 above 0). */
export interface YahooSplit {
  time: number;
  factor: number;
}

/** The SIP intraday bars of one session SIP's daily price is not trusted for. */
export interface ContestedSession {
  /** SIP's own daily row of the session: its bars carry the same adjustment. */
  sipDay: Candle;
  candles: SourcedCandle[];
}

export interface StockCandleFetchResult {
  candles: SourcedCandle[];
  provider: StockProviderMode;
  providers: StockProviderMode[];
  coverageStart: number;
  coverageEnd: number;
  /** True when usable fallback data survived an attempted provider-leg failure. */
  degraded: boolean;
  /** Settled SIP daily extremes Yahoo does not reach; see `verifySipDailyCandles`. */
  disputes?: SipDailyExtremeDispute[];
  /** Yahoo's daily rows for the range: the reference a settled SIP daily fetch was checked against. */
  referenceCandles?: SourcedCandle[];
  /**
   * Yahoo's rows of the days SIP has none of, where Yahoo's price holds (sip-basis.ts). They are not
   * among `candles`: Yahoo lists days without a trade as well, as flat rows. The audit compares the ones
   * the lake stores.
   */
  yahooOnlyDays?: SourcedCandle[];
  /**
   * Daily sessions whose SIP price basis was refused (sip-basis.ts): Yahoo's row is served, or none
   * where Yahoo has none. Sessions neither provider proves are served as SIP sent them, each candle
   * marked `isUnproven`.
   */
  refusedSipTimes?: ReadonlySet<number>;
  /**
   * SIP intraday bars of sessions whose daily price is refused or not proven, missing from `candles`
   * because they are on the same price. `levelContestedSessions` (intraday-level.ts) puts them on the
   * price of the lake's daily bars.
   */
  contested?: {
    sessions: ContestedSession[];
    /** The stock's days from the first of those sessions to now, as a daily fetch serves them. */
    days: SourcedCandle[];
    /** False where Yahoo did not answer: every session is contested then. */
    isYahooRead: boolean;
  };
  /**
   * Every key Yahoo's daily response listed, null placeholders included: the sessions it knows
   * of, which the parsed rows alone cannot show.
   */
  listedTimes?: number[];
  /**
   * Yahoo's `meta.firstTradeDate` (epoch ms) in a daily response: the listing's first trade as
   * Yahoo reports it. It can disagree with the first bar Yahoo serves, in both directions.
   */
  firstTradeTime?: number;
  /** The splits Yahoo's daily response records for the range. */
  splits?: YahooSplit[];
}

export const getStockProviderMode = (
  symbol: string,
  interval: Interval,
  endTime?: number,
  now = Date.now(),
): StockProviderMode =>
  hasAlpacaIntradayAccess(symbol, interval) &&
  (endTime === undefined ||
    (endTime >= ALPACA_HISTORY_START_MS && isAlpacaSipRangeComplete(interval, endTime, now)))
    ? 'alpaca'
    : 'yahoo';

/**
 * The opens a listed index's bars count from at this interval, or undefined where Yahoo's own rows fit.
 *
 * They fit where every open starts a row of its own, as ^VIX's do at `15m`. At `30m` Yahoo keys ^VIX's night
 * 03:00 and 03:30, though the first price is from 03:15. It keys the yields' short days 10:30 and 11:00 at
 * `30m` and 10:30 and 10:45 at `15m`, though all their other days count from 08:20. Such bars are made of
 * 5m rows, as the hours are.
 */
const findBarOpenClocks = (
  symbol: string,
  interval: Interval,
): readonly [number, number][] | undefined => {
  if (!isYahooIntradayInterval(interval)) return undefined;
  const openClocks = OVERLAPPING_HOUR_OPEN_CLOCKS.get(symbol);
  const intervalMinutes = INTERVAL_MS[interval] / INTERVAL_MS['1m'];
  return openClocks?.some(([, minute]) => minute % intervalMinutes !== 0) ? openClocks : undefined;
};

/** The interval of the Yahoo rows a series is built from. It reaches back only as far as they do. */
const yahooSourceInterval = (
  symbol: string,
  interval: Interval,
  tradingHours: TradingHours,
): Interval => {
  if (tradingHours === 'extended') {
    return YAHOO_EXTENDED_HOURS_SOURCE_INTERVALS[interval] ?? interval;
  }
  if (AGGREGATED_INTERVAL_MS[interval] !== undefined) {
    return OVERLAPPING_HOUR_OPEN_CLOCKS.has(symbol) ? '5m' : '1h';
  }
  return findBarOpenClocks(symbol, interval) ? '5m' : interval;
};

/** Earliest time Yahoo still keeps the bars an interval is read from. */
export const clampYahooHistoryStart = (
  symbol: string,
  interval: Interval,
  start: number,
  now: number,
  tradingHours: TradingHours = 'regular',
): number => {
  const maxLookbackMs = YAHOO_MAX_LOOKBACK_MS[yahooSourceInterval(symbol, interval, tradingHours)];
  return maxLookbackMs === undefined
    ? start
    : Math.max(start, now - maxLookbackMs + YAHOO_LOOKBACK_SAFETY_MS);
};

/**
 * Earliest time the configured provider can still serve. Backfill tail catch-up
 * starts here when an old ingestion state predates provider retention.
 */
export const clampStockHistoryStart = (
  symbol: string,
  interval: Interval,
  start: number,
  now: number,
  tradingHours: TradingHours = 'regular',
): number =>
  interval !== '1d' && hasAlpacaIntradayAccess(symbol, interval)
    ? Math.max(start, ALPACA_HISTORY_START_MS)
    : clampYahooHistoryStart(symbol, interval, start, now, tradingHours);

export const parseAlpacaPage = (
  payload: unknown,
  symbol: string,
): { candles: Candle[]; nextPageToken: string | null } => {
  if (!payload || typeof payload !== 'object') {
    throw new Error(`Alpaca returned no chart data for ${symbol}.`);
  }

  const rawBars = (payload as { bars?: unknown }).bars;
  const rawNextPageToken = (payload as { next_page_token?: unknown }).next_page_token;
  if (
    rawNextPageToken !== null &&
    rawNextPageToken !== undefined &&
    (typeof rawNextPageToken !== 'string' || rawNextPageToken.length === 0)
  ) {
    throw new Error(`Alpaca returned invalid pagination data for ${symbol}.`);
  }
  const nextPageToken = typeof rawNextPageToken === 'string' ? rawNextPageToken : null;
  if (rawBars === null) {
    if (nextPageToken !== null) {
      throw new Error(`Alpaca returned paginated chart data with no bars for ${symbol}.`);
    }
    return { candles: [], nextPageToken };
  }
  if (!Array.isArray(rawBars)) {
    throw new Error(`Alpaca returned an incomplete chart for ${symbol}.`);
  }
  if (rawBars.length === 0 && nextPageToken !== null) {
    throw new Error(`Alpaca returned paginated chart data with no bars for ${symbol}.`);
  }

  const candles = rawBars
    .flatMap<Candle>((rawBar) => {
      if (!rawBar || typeof rawBar !== 'object') return [];
      const bar = rawBar as Record<string, unknown>;
      const time = typeof bar.t === 'string' ? Date.parse(bar.t) : Number.NaN;
      const open = toFiniteNumber(bar.o);
      const high = toFiniteNumber(bar.h);
      const low = toFiniteNumber(bar.l);
      const close = toFiniteNumber(bar.c);
      const volume = toFiniteNumber(bar.v);
      if (
        !Number.isFinite(time) ||
        open === undefined ||
        high === undefined ||
        low === undefined ||
        close === undefined ||
        volume === undefined
      ) {
        return [];
      }
      return [{ time, open, high, low, close, volume }];
    })
    .sort((left, right) => left.time - right.time);

  if (rawBars.length > 0 && candles.length === 0) {
    throw new Error(`Alpaca returned a nonempty chart with no valid candles for ${symbol}.`);
  }

  return { candles, nextPageToken };
};

interface SessionBoundCandle {
  candle: Candle;
  openTime: number;
  closeTime: number;
}

interface SettledCandleCandidate {
  candle: Candle;
  settlementEnd: number;
  sessionOpen?: number;
  sessionClose?: number;
}

interface AlpacaCandleFetchResult extends StockCandleFetchResult {
  settlementEnds: ReadonlyMap<number, number>;
}

const aggregateSessionBoundCandles = (
  sourceCandles: readonly SessionBoundCandle[],
  intervalMs: number,
): SettledCandleCandidate[] => {
  const aggregated = new Map<number, SettledCandleCandidate>();

  for (const source of [...sourceCandles].sort(
    (left, right) => left.candle.time - right.candle.time,
  )) {
    const bucketTime =
      source.openTime +
      Math.floor((source.candle.time - source.openTime) / intervalMs) * intervalMs;
    const settlementEnd = Math.min(bucketTime + intervalMs, source.closeTime);
    const existing = aggregated.get(bucketTime);
    if (existing) {
      existing.candle.high = Math.max(existing.candle.high, source.candle.high);
      existing.candle.low = Math.min(existing.candle.low, source.candle.low);
      existing.candle.close = source.candle.close;
      existing.candle.volume += source.candle.volume;
      continue;
    }

    aggregated.set(bucketTime, {
      candle: {
        time: bucketTime,
        open: source.candle.open,
        high: source.candle.high,
        low: source.candle.low,
        close: source.candle.close,
        volume: source.candle.volume,
      },
      settlementEnd,
      sessionOpen: source.openTime,
      sessionClose: source.closeTime,
    });
  }

  return Array.from(aggregated.values()).sort(
    (left, right) => left.candle.time - right.candle.time,
  );
};

/** Builds bars that count from each of a day's opens. A bar the next open cuts off ends there. */
const aggregateBarsFromOpens = (
  candles: readonly Candle[],
  openClocks: readonly [number, number][],
  intervalMs: number,
): Candle[] => {
  const opensByDate = new Map<string, number[]>();
  const sessionCandles = candles.map((candle): SessionBoundCandle => {
    const day = formatNewYorkDate(candle.time);
    let opens = opensByDate.get(day);
    if (!opens) {
      const date = parseCalendarDate(day)!;
      opens = openClocks.map((clock) => newYorkDateTimeToEpoch(date, clock));
      opensByDate.set(day, opens);
    }
    // A row from before the first open keeps its place: its bar counts back from that open.
    const openTime = opens.findLast((open) => open <= candle.time) ?? opens[0];
    return { candle, openTime, closeTime: Infinity };
  });
  return aggregateSessionBoundCandles(sessionCandles, intervalMs).map(({ candle }) => candle);
};

const aggregateSettledCandleCandidates = (
  sourceCandles: readonly SettledCandleCandidate[],
  intervalMs: number,
): SettledCandleCandidate[] => {
  const aggregated = new Map<number, SettledCandleCandidate>();

  const expectedBucketEnd = (source: SettledCandleCandidate, bucketTime: number): number => {
    if (source.sessionOpen === undefined || source.sessionClose === undefined) {
      return source.settlementEnd;
    }

    let end = source.settlementEnd;
    for (
      let hourlyStart = source.sessionOpen;
      hourlyStart < source.sessionClose;
      hourlyStart += INTERVAL_MS['1h']
    ) {
      if (Math.floor(hourlyStart / intervalMs) * intervalMs !== bucketTime) continue;
      end = Math.max(end, Math.min(hourlyStart + INTERVAL_MS['1h'], source.sessionClose));
    }
    return end;
  };

  for (const source of [...sourceCandles].sort(
    (left, right) => left.candle.time - right.candle.time,
  )) {
    const bucketTime = Math.floor(source.candle.time / intervalMs) * intervalMs;
    const settlementEnd = expectedBucketEnd(source, bucketTime);
    const existing = aggregated.get(bucketTime);
    if (existing) {
      existing.candle.high = Math.max(existing.candle.high, source.candle.high);
      existing.candle.low = Math.min(existing.candle.low, source.candle.low);
      existing.candle.close = source.candle.close;
      existing.candle.volume += source.candle.volume;
      existing.settlementEnd = Math.max(existing.settlementEnd, settlementEnd);
      continue;
    }

    aggregated.set(bucketTime, {
      candle: { ...source.candle, time: bucketTime },
      settlementEnd,
      sessionOpen: source.sessionOpen,
      sessionClose: source.sessionClose,
    });
  }
  return Array.from(aggregated.values()).sort(
    (left, right) => left.candle.time - right.candle.time,
  );
};

const bindCandlesToAlpacaSessions = (
  candles: readonly Candle[],
  sessions: readonly AlpacaTradingSession[],
): SessionBoundCandle[] => {
  const sessionsByDate = new Map(sessions.map((session) => [session.date, session]));
  return candles.flatMap<SessionBoundCandle>((candle) => {
    const session = sessionsByDate.get(formatNewYorkDate(candle.time));
    if (!session || candle.time < session.openTime || candle.time >= session.closeTime) return [];
    return [{ candle, openTime: session.openTime, closeTime: session.closeTime }];
  });
};

const PRE_MARKET_OPEN_CLOCK: [number, number] = [4, 0];
const POST_MARKET_CLOSE_CLOCK: [number, number] = [20, 0];
const POST_MARKET_LENGTH_MS = 4 * INTERVAL_MS['1h'];

/**
 * The extended session of a New York trading day: from the 04:00 pre-market open to four hours
 * after the regular close. That is 20:00 on a full day and 17:00 on an early-close day, when the
 * late sessions end at 17:00 (TradingView's extended session reads 0400-1700 then). Both
 * providers bound and anchor extended bars here, so their keys land on one grid: hours counted
 * from 04:00, as TradingView counts them (its ETH 1h bars run 04:00, 05:00 ... 09:00, 10:00).
 * The clip also keeps overnight prints out, which SIP may carry once US trading runs 23/5.
 */
const extendedTradingSession = (
  date: [number, number, number],
  regularCloseTime: number,
): Omit<AlpacaTradingSession, 'date'> => ({
  openTime: newYorkDateTimeToEpoch(date, PRE_MARKET_OPEN_CLOCK),
  closeTime: regularCloseTime + POST_MARKET_LENGTH_MS,
});

const toExtendedTradingSession = (session: AlpacaTradingSession): AlpacaTradingSession => {
  const date = parseCalendarDate(session.date);
  if (!date) throw new Error('Alpaca returned invalid market calendar data.');
  return { date: session.date, ...extendedTradingSession(date, session.closeTime) };
};

const canonicalizeAlpacaIntradayCandles = (
  candles: readonly Candle[],
  sessions: readonly AlpacaTradingSession[],
  interval: Interval,
  tradingHours: TradingHours,
): SettledCandleCandidate[] => {
  if (tradingHours === 'extended') {
    // Every extended interval counts from the 04:00 open, 1m-30m included (a source bar is then
    // its own bucket), and each bucket settles when it ends or the session does.
    return aggregateSessionBoundCandles(
      bindCandlesToAlpacaSessions(candles, sessions.map(toExtendedTradingSession)),
      INTERVAL_MS[interval],
    );
  }
  const sessionCandles = bindCandlesToAlpacaSessions(candles, sessions);
  if (interval === '1h' || AGGREGATED_INTERVAL_MS[interval] !== undefined) {
    const hourlyCandles = aggregateSessionBoundCandles(sessionCandles, INTERVAL_MS['1h']);
    const aggregationIntervalMs = AGGREGATED_INTERVAL_MS[interval];
    return aggregationIntervalMs === undefined
      ? hourlyCandles
      : aggregateSettledCandleCandidates(hourlyCandles, aggregationIntervalMs);
  }

  return sessionCandles.map(({ candle, closeTime }) => ({
    candle,
    settlementEnd: Math.min(candle.time + INTERVAL_MS[interval], closeTime),
  }));
};

export const normalizeAlpacaCandle = (candle: Candle, interval: Interval): Candle =>
  interval === '1d'
    ? {
        ...candle,
        // Alpaca labels a daily bar at New York midnight. The lake's canonical
        // daily key is the regular-session open (09:30 New York), matching Yahoo.
        time: candle.time + 9.5 * 60 * 60 * 1000,
      }
    : candle;

export const isAlpacaCandleSettled = (
  candle: Candle,
  interval: Interval,
  now = Date.now(),
  actualEndTime?: number,
): boolean => {
  const intervalEnd =
    actualEndTime ??
    (interval === '1d' ? candle.time + 6.5 * 60 * 60 * 1000 : candle.time + INTERVAL_MS[interval]);
  return intervalEnd <= now - ALPACA_SIP_DELAY_MS;
};

const fetchAlpacaCandles = async (
  symbol: string,
  interval: Interval,
  startTime: number,
  endTime: number,
  limit: number,
  timeoutMs: number,
  signal?: AbortSignal,
  tradingHours: TradingHours = 'regular',
): Promise<AlpacaCandleFetchResult | null> => {
  signal?.throwIfAborted();
  const timeframe = ALPACA_TIMEFRAMES[interval];
  const headers = getAlpacaHeaders();
  if (!timeframe || !STOCK_SYMBOL_PATTERN.test(symbol) || !headers) return null;

  const canonicalOffsetMs = interval === '1d' ? 9.5 * 60 * 60 * 1000 : 0;
  const start = Math.max(startTime - canonicalOffsetMs, ALPACA_HISTORY_START_MS);
  const settlementCutoff = Date.now() - ALPACA_SIP_DELAY_MS;
  const completedEnd = Math.min(endTime, settlementCutoff);
  // `endTime` is an inclusive canonical candle-key boundary, not an as-of
  // observation time. Read far enough past it to finish any requested key,
  // then discard later keys below. Hourly source buckets are 09:30-anchored,
  // so a UTC-floor aggregate can finish up to one hour past its UTC boundary.
  const completionLookaheadMs =
    interval === '1d'
      ? INTERVAL_MS['1d']
      : AGGREGATED_INTERVAL_MS[interval] !== undefined
        ? INTERVAL_MS[interval] + INTERVAL_MS['1h']
        : INTERVAL_MS[interval];
  const sourceEnd = Math.min(endTime + completionLookaheadMs, settlementCutoff);
  if (sourceEnd <= start) {
    return {
      candles: [],
      provider: 'alpaca',
      providers: ['alpaca'],
      coverageStart: completedEnd,
      coverageEnd: completedEnd,
      degraded: false,
      settlementEnds: new Map(),
    };
  }
  const safeLimit = Math.max(1, Math.min(10_000, Math.floor(limit)));
  const sourceBarFactor =
    interval === '1d' ? 1 : Math.max(1, Math.ceil(INTERVAL_MS[interval] / INTERVAL_MS['30m'])) * 3;
  const sourcePageLimit = Math.min(10_000, Math.max(100, (safeLimit + 1) * sourceBarFactor));
  const sessions = await fetchAlpacaCalendar(start, sourceEnd, timeoutMs, headers, signal);
  const sessionsByDate = new Map(sessions.map((session) => [session.date, session]));

  const url = new URL(`${ALPACA_DATA_BASE}/v2/stocks/${encodeURIComponent(symbol)}/bars`);
  url.searchParams.set('timeframe', timeframe);
  url.searchParams.set('start', new Date(start).toISOString());
  url.searchParams.set('end', new Date(sourceEnd).toISOString());
  url.searchParams.set('limit', String(sourcePageLimit));
  url.searchParams.set('feed', 'sip');
  url.searchParams.set('sort', 'desc');
  // Spin-offs must accompany split adjustments to keep SIP on Yahoo's price
  // basis; split-only adjustment can double historical HON bars. Exclude dividends.
  url.searchParams.set('adjustment', 'split,spin-off');

  const candles: Candle[] = [];
  let nextPageToken: string | null = null;
  let settledCandidates: SettledCandleCandidate[] = [];
  const seenPageTokens = new Set<string>();

  for (let page = 0; page < 1_000; page += 1) {
    signal?.throwIfAborted();
    if (nextPageToken) url.searchParams.set('page_token', nextPageToken);
    else url.searchParams.delete('page_token');

    const payload = await fetchJson(url, timeoutMs, headers, false, signal);
    const alpacaPage = parseAlpacaPage(payload, symbol);
    candles.push(...alpacaPage.candles);
    nextPageToken = alpacaPage.nextPageToken;

    const uniqueCandles = Array.from(
      new Map(candles.map((candle) => [candle.time, candle])).values(),
    ).sort((left, right) => left.time - right.time);
    const candidates =
      interval === '1d'
        ? uniqueCandles.flatMap<SettledCandleCandidate>((candle) => {
            const session = sessionsByDate.get(formatNewYorkDate(candle.time));
            return session
              ? [
                  {
                    candle: { ...candle, time: session.openTime },
                    settlementEnd: session.closeTime,
                  },
                ]
              : [];
          })
        : canonicalizeAlpacaIntradayCandles(uniqueCandles, sessions, interval, tradingHours);
    settledCandidates = candidates.filter(
      ({ candle, settlementEnd }) =>
        candle.time >= startTime && candle.time <= endTime && settlementEnd <= settlementCutoff,
    );

    // One extra canonical candle ensures a source-page boundary cannot leave
    // the oldest returned aggregate incomplete. Continue beyond 10k source
    // bars whenever filtering or aggregation has not produced enough rows.
    if (settledCandidates.length > safeLimit || !nextPageToken) break;
    if (seenPageTokens.has(nextPageToken)) {
      throw new Error(`Alpaca repeated a chart pagination token for ${symbol}.`);
    }
    seenPageTokens.add(nextPageToken);
    if (page === 999) {
      throw new Error(`Alpaca chart pagination exceeded the safety limit for ${symbol}.`);
    }
  }

  const truncated = nextPageToken !== null || settledCandidates.length > safeLimit;
  const normalizedCandidates = settledCandidates.slice(-safeLimit);
  const normalized: SourcedCandle[] = normalizedCandidates.map(({ candle }) => ({
    ...candle,
    sourceProvider: 'alpaca_sip',
  }));
  const settlementEnds = new Map(
    normalizedCandidates.map(({ candle, settlementEnd }) => [candle.time, settlementEnd]),
  );
  return {
    candles: normalized,
    provider: 'alpaca',
    providers: ['alpaca'],
    coverageStart:
      truncated && normalized.length > 0
        ? normalized[0].time
        : Math.max(
            startTime,
            interval === '1d' ? ALPACA_DAILY_CANONICAL_HISTORY_START_MS : ALPACA_HISTORY_START_MS,
          ),
    coverageEnd: completedEnd,
    degraded: false,
    settlementEnds,
  };
};

// ---------------------------------------------------------------------------
// SIP daily extreme verification
//
// Alpaca's SIP `1Day` bar can carry a print its own intraday bars exclude: SPY 2026-02-02 reports
// a 69.005 low while its 30-minute bars bottom at 689.425 and Yahoo shows 689.42. The upsert ranks
// `alpaca_sip` above Yahoo, so such a row would replace Yahoo's correct one and stay. Neither
// reference is enough alone: in a 200-symbol sample, 69 SIP daily extremes sat outside the
// 30-minute bars and every one of them was a real print Yahoo also reports (NFLX 2025-01-21 high
// 91.64), and Yahoo's thin-name rows are often a single print. An extreme is refused only when
// both fail to reach it.
//
// The check is best effort: when a reference cannot be read, SIP's rows pass as they came and the
// result is degraded. A row an earlier check clamped cannot be widened back by such a pass,
// because the upsert keeps a same-source daily SIP row whose open, close and volume are unchanged
// and whose extremes are narrower (`upsertCandlesWithExecutor` in db.ts).

/**
 * How far a settled SIP daily high or low may sit beyond both references before it is refused.
 * The bad prints the 2026-09-28 census found were 20-99% out; Yahoo reaches SIP's extremes within
 * 1% on 99.95% of sampled sessions once the two closes put them on one price basis.
 */
const SIP_DAILY_EXTREME_TOLERANCE = 0.01;

/** Distinct sessions whose 30-minute bars are fetched at once while verifying one response. */
const SIP_SESSION_RANGE_CONCURRENCY = 4;

/** Settled sessions do not change, so a verdict is fetched once per process and price basis. */
const SIP_SESSION_RANGE_CACHE_LIMIT = 4_096;

/**
 * An empty answer may be a provider gap, so it is asked again, but not on every ten-second poll of
 * a charted thin symbol whose session only printed in the auctions.
 */
const SIP_SESSION_EMPTY_RETRY_MS = 10 * 60 * 1000;

export type SipDailyExtremeVerdict = 'refuted' | 'confirmed' | 'unverifiable' | 'withheld';

/**
 * A settled SIP daily extreme Yahoo does not reach. A `refuted` extreme was replaced by SIP's own
 * regular-session reach. `confirmed` (SIP's intraday bars carry it too) and `unverifiable` (the
 * session has no regular-session bars) extremes were kept as SIP sent them. A `withheld` session's
 * intraday request failed, so Yahoo's whole row stands for it in this result.
 */
export interface SipDailyExtremeDispute {
  time: number;
  side: 'low' | 'high';
  sip: number;
  /** Yahoo's extreme on the SIP row's price basis: scaled by the ratio of the two closes. */
  yahoo: number;
  /** SIP's regular-session reach on this side, including the bar's open and close. */
  intraday: number | null;
  verdict: SipDailyExtremeVerdict;
}

export type SipDailyExtremeClaim = Omit<SipDailyExtremeDispute, 'intraday' | 'verdict'>;

export interface SessionPriceRange {
  low: number;
  high: number;
}

/** Extremes of settled SIP daily bars that Yahoo's bar for the same session does not reach. */
export const findSipDailyExtremeClaims = (
  sipCandles: readonly Candle[],
  yahooCandles: readonly Candle[],
): SipDailyExtremeClaim[] => {
  const yahooByTime = new Map(yahooCandles.map((candle) => [candle.time, candle]));
  return sipCandles.flatMap((candle) => {
    const yahoo = yahooByTime.get(candle.time);
    if (!yahoo || !(yahoo.close > 0) || !(candle.close > 0)) return [];
    // Yahoo quotes are split-adjusted only and SIP also removes spin-offs, so a whole
    // pre-spin-off history differs by one factor. The closes carry that factor.
    const basis = candle.close / yahoo.close;
    const claims: SipDailyExtremeClaim[] = [];
    const yahooLow = yahoo.low * basis;
    if (candle.low < yahooLow * (1 - SIP_DAILY_EXTREME_TOLERANCE)) {
      claims.push({ time: candle.time, side: 'low', sip: candle.low, yahoo: yahooLow });
    }
    const yahooHigh = yahoo.high * basis;
    if (candle.high > yahooHigh * (1 + SIP_DAILY_EXTREME_TOLERANCE)) {
      claims.push({ time: candle.time, side: 'high', sip: candle.high, yahoo: yahooHigh });
    }
    return claims;
  });
};

/**
 * Settles each claim against SIP's own regular-session range. The reach includes the bar's open
 * and close because the opening and closing crosses print outside the 30-minute bars (CTNT
 * 2024-05-20 closed at its high). A refused extreme is clamped to that reach, which keeps the row
 * a single-provider SIP observation and a valid OHLC envelope. A claimed session missing from
 * `sessionRanges` was not checked and is listed in `withheld`; `null` means it has no bars.
 */
export const resolveSipDailyExtremeClaims = <T extends Candle>(
  candles: readonly T[],
  claims: readonly SipDailyExtremeClaim[],
  sessionRanges: ReadonlyMap<number, SessionPriceRange | null>,
): { candles: T[]; disputes: SipDailyExtremeDispute[]; withheld: Set<number> } => {
  const verified = new Map(candles.map((candle) => [candle.time, { ...candle }]));
  const withheld = new Set<number>();
  const disputes = claims.map<SipDailyExtremeDispute>((claim) => {
    const candle = verified.get(claim.time)!;
    const range = sessionRanges.get(claim.time);
    if (range === undefined) {
      withheld.add(claim.time);
      return { ...claim, intraday: null, verdict: 'withheld' };
    }
    if (range === null) return { ...claim, intraday: null, verdict: 'unverifiable' };
    if (claim.side === 'low') {
      const reach = Math.min(range.low, candle.open, candle.close);
      if (candle.low >= reach * (1 - SIP_DAILY_EXTREME_TOLERANCE)) {
        return { ...claim, intraday: reach, verdict: 'confirmed' };
      }
      candle.low = reach;
      return { ...claim, intraday: reach, verdict: 'refuted' };
    }
    const reach = Math.max(range.high, candle.open, candle.close);
    if (candle.high <= reach * (1 + SIP_DAILY_EXTREME_TOLERANCE)) {
      return { ...claim, intraday: reach, verdict: 'confirmed' };
    }
    candle.high = reach;
    return { ...claim, intraday: reach, verdict: 'refuted' };
  });
  return {
    candles: candles
      .filter((candle) => !withheld.has(candle.time))
      .map((candle) => verified.get(candle.time)!),
    disputes,
    withheld,
  };
};

const sipSessionRangeCache = new Map<string, SessionPriceRange>();
const sipSessionEmptyUntil = new Map<string, number>();

/** SIP's regular-session high and low from its 30-minute bars; null when the session has none. */
const fetchSipSessionRange = async (
  symbol: string,
  openTime: number,
  closeTime: number,
  timeoutMs: number,
  headers: Record<string, string>,
  signal?: AbortSignal,
): Promise<SessionPriceRange | null> => {
  const url = new URL(`${ALPACA_DATA_BASE}/v2/stocks/${encodeURIComponent(symbol)}/bars`);
  url.searchParams.set('timeframe', '30Min');
  url.searchParams.set('start', new Date(openTime).toISOString());
  url.searchParams.set('end', new Date(closeTime).toISOString());
  // A regular session holds at most 13 half-hour bars, so one page always covers it.
  url.searchParams.set('limit', '100');
  url.searchParams.set('feed', 'sip');
  url.searchParams.set('adjustment', 'split,spin-off');
  const { candles } = parseAlpacaPage(
    await fetchJson(url, timeoutMs, headers, false, signal),
    symbol,
  );
  const session = candles.filter((candle) => candle.time >= openTime && candle.time < closeTime);
  if (session.length === 0) return null;
  return {
    low: Math.min(...session.map((candle) => candle.low)),
    high: Math.max(...session.map((candle) => candle.high)),
  };
};

/**
 * Refuses settled SIP daily extremes that neither Yahoo nor SIP's own regular-session bars reach.
 * Only sessions Yahoo disputes cost an extra request. A session whose intraday request fails is
 * withheld: the caller serves Yahoo's row for it and the result is degraded so an auditor
 * retries. An empty answer is remembered for `SIP_SESSION_EMPTY_RETRY_MS` only.
 */
export const verifySipDailyCandles = async <T extends Candle>(
  symbol: string,
  sipCandles: readonly T[],
  yahooCandles: readonly Candle[],
  sessionCloses: ReadonlyMap<number, number>,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<{
  candles: T[];
  disputes: SipDailyExtremeDispute[];
  withheld: Set<number>;
  degraded: boolean;
}> => {
  const claims = findSipDailyExtremeClaims(sipCandles, yahooCandles);
  if (claims.length === 0) {
    return { candles: [...sipCandles], disputes: [], withheld: new Set(), degraded: false };
  }
  const headers = getAlpacaHeaders();
  if (!headers) {
    return { ...resolveSipDailyExtremeClaims(sipCandles, claims, new Map()), degraded: true };
  }
  const candlesByTime = new Map(sipCandles.map((candle) => [candle.time, candle]));
  const sessionTimes = [...new Set(claims.map((claim) => claim.time))];
  const sessionRanges = new Map<number, SessionPriceRange | null>();
  let degraded = false;
  for (let index = 0; index < sessionTimes.length; index += SIP_SESSION_RANGE_CONCURRENCY) {
    await Promise.all(
      sessionTimes.slice(index, index + SIP_SESSION_RANGE_CONCURRENCY).map(async (time) => {
        const closeTime = sessionCloses.get(time);
        if (closeTime === undefined) {
          degraded = true;
          return;
        }
        // The close identifies the adjustment basis: a later split restates the whole session.
        const cacheKey = `${symbol}:${String(time)}:${String(candlesByTime.get(time)?.close)}`;
        const cached = sipSessionRangeCache.get(cacheKey);
        if (cached) {
          sessionRanges.set(time, cached);
          return;
        }
        if ((sipSessionEmptyUntil.get(cacheKey) ?? 0) > Date.now()) {
          sessionRanges.set(time, null);
          return;
        }
        try {
          const range = await fetchSipSessionRange(
            symbol,
            time,
            closeTime,
            timeoutMs,
            headers,
            signal,
          );
          sessionRanges.set(time, range);
          const cache: Map<string, unknown> = range ? sipSessionRangeCache : sipSessionEmptyUntil;
          if (cache.size >= SIP_SESSION_RANGE_CACHE_LIMIT) cache.delete(cache.keys().next().value!);
          if (range) sipSessionRangeCache.set(cacheKey, range);
          else sipSessionEmptyUntil.set(cacheKey, Date.now() + SIP_SESSION_EMPTY_RETRY_MS);
        } catch (error) {
          signal?.throwIfAborted();
          degraded = true;
          console.warn(
            `[market-data] could not verify SIP daily extremes for ${symbol} at ` +
              `${new Date(time).toISOString()}: ${error instanceof Error ? error.message : String(error)}`,
          );
        }
      }),
    );
  }
  const resolved = resolveSipDailyExtremeClaims(sipCandles, claims, sessionRanges);
  for (const dispute of resolved.disputes) {
    if (dispute.verdict !== 'refuted') continue;
    console.warn(
      `[market-data] refused SIP daily ${dispute.side} ${String(dispute.sip)} for ${symbol} at ` +
        `${new Date(dispute.time).toISOString()} (Yahoo ${dispute.yahoo.toFixed(4)}, ` +
        `SIP intraday ${String(dispute.intraday)})`,
    );
  }
  return { ...resolved, degraded };
};

/** Sessions read before a window, so a changeover right after its first session shows. */
const SIP_BASIS_LEAD_MS = 14 * DAY_MS;

/** A charted series asks for the same sessions on every poll. */
const SIP_BASIS_CACHE_MS = 10 * 60 * 1000;
const SIP_BASIS_CACHE_LIMIT = 1_024;
const sipBasisCache = new Map<string, { expiresAt: number; trusted: TrustedDailyBasis }>();

/**
 * The trusted basis of both providers' daily rows from one day up to now.
 *
 * Yahoo cuts the history of a stock that leaves its exchange. The sessions left can agree, and say
 * nothing about SIP's older ones: AIIO's before 2026-06-03 are ten times too high. Where SIP is not
 * trusted at Yahoo's first row, the verdict there holds for the older ones too.
 */
const findHistoryBasis = (
  sipCandles: readonly Candle[],
  yahooCandles: readonly Candle[],
): TrustedDailyBasis => {
  const trusted = findTrustedDailyBasis(sipCandles, yahooCandles);
  const yahooStart = yahooCandles[0]?.time ?? 0;
  const isOlder = (candle: Candle): boolean => candle.time < yahooStart && isTradedSession(candle);
  if (trusted.sipFrom < yahooStart && sipCandles.some(isOlder)) {
    trusted.sipFrom = yahooStart;
    trusted.yahooFrom = Math.max(trusted.yahooFrom, yahooStart);
  }
  return trusted;
};

/**
 * The trusted basis of a daily window's SIP rows (sip-basis.ts). Where Yahoo confirms every session,
 * there is nothing to judge. Otherwise the providers part after the window or too close to its start
 * to tell, so both are asked for the sessions from before the window up to now.
 *
 * In a window that reaches now, the newest session needs no confirmation of its own: Alpaca restates
 * it only with the ones before it, so those speak for it. Yahoo serves it hours late, and the nightly
 * sweep would ask twice for every stock.
 */
const findWindowDailyBasis = async (
  symbol: string,
  startTime: number,
  hasNewestSession: boolean,
  sipCandles: readonly Candle[],
  yahooCandles: readonly Candle[],
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<TrustedDailyBasis> => {
  const yahooCloses = new Map(yahooCandles.map((candle) => [candle.time, candle.close]));
  const newestTime = Math.max(...sipCandles.map((candle) => candle.time));
  const isConfirmed =
    sipCandles.some((candle) => yahooCloses.has(candle.time)) &&
    sipCandles.every((candle) => {
      const yahooClose = yahooCloses.get(candle.time);
      return yahooClose === undefined
        ? !isTradedSession(candle) || (hasNewestSession && candle.time === newestTime)
        : isSamePriceBasis(candle.close, yahooClose);
    });
  if (isConfirmed) return { sipFrom: 0, yahooFrom: 0 };
  const now = Date.now();
  const start = Math.max(
    utcDayStart(startTime) - SIP_BASIS_LEAD_MS,
    ALPACA_DAILY_CANONICAL_HISTORY_START_MS,
  );
  // A provider that restates the older sessions meanwhile restates the window's first one.
  const cacheKey = [symbol, start, sipCandles[0]?.close, yahooCandles[0]?.close].join(':');
  const cached = sipBasisCache.get(cacheKey);
  if (cached && cached.expiresAt > now) return cached.trusted;
  const [sip, yahoo] = await Promise.all([
    fetchAlpacaCandles(symbol, '1d', start, now, 10_000, timeoutMs, signal),
    fetchYahooCandles(symbol, '1d', start, now, timeoutMs, signal),
  ]);
  const trusted = findHistoryBasis(sip?.candles ?? [], yahoo.candles);
  const oldest = sipBasisCache.keys().next();
  if (sipBasisCache.size >= SIP_BASIS_CACHE_LIMIT && !oldest.done) {
    sipBasisCache.delete(oldest.value);
  }
  sipBasisCache.set(cacheKey, { expiresAt: now + SIP_BASIS_CACHE_MS, trusted });
  return trusted;
};

/** SIP rows Yahoo could not be asked about, and may contradict. */
const markUnproven = (candles: readonly SourcedCandle[]): SourcedCandle[] =>
  candles.map((candle) => ({ ...candle, isUnproven: true, isDisputed: true }));

/** Whether prices step by a split's factor on its day, or have not traded since: it is not borne out. */
const isInventedSplit = ({ time, factor }: YahooSplit, candles: readonly Candle[]): boolean => {
  const splitDay = utcDayStart(time);
  const before = candles.filter((candle) => candle.time < splitDay).at(-1);
  if (!before) return false;
  const after = candles.find((candle) => candle.time >= splitDay && isTradedSession(candle));
  return !after || isStepOfFactor(Math.log(after.open / before.close), factor);
};

/**
 * Whether Yahoo's own prices refute the newest split it records since `startTime`, the one that has
 * moved its older rows: they step by its factor on its day, because the market did not. BFLR's fell
 * a hundredfold on 2026-12-18, the day of a 1:100 split that did not happen. After a real split
 * they run on. A split whose day has not traded is not borne out yet.
 */
export const hasInventedYahooSplit = async (
  symbol: string,
  startTime: number,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<boolean> => {
  const { candles, splits = [] } = await fetchYahooCandles(
    symbol,
    '1d',
    startTime,
    Date.now(),
    timeoutMs,
    signal,
  );
  const split = splits
    .filter(({ factor }) => isSplitFactor(factor))
    .sort((left, right) => left.time - right.time)
    .at(-1);
  return split !== undefined && isInventedSplit(split, candles);
};

/** How far two answers of one provider for a settled day may differ: less than any adjustment moves it. */
const SAME_ANSWER_TOLERANCE = 0.001;

/** Whether two answers hold the same bar: a day proven in one says nothing about another bar of it. */
const isSameAnswer = (left: Candle, right: Candle | undefined): boolean =>
  right !== undefined &&
  (['open', 'high', 'low', 'close', 'volume'] as const).every(
    (field) =>
      Math.abs(left[field] - right[field]) <=
      SAME_ANSWER_TOLERANCE * Math.max(Math.abs(left[field]), Math.abs(right[field])),
  );

/** What both providers' days up to now prove about older ones. */
interface DayProof {
  /** Those of Yahoo's rows asked about that hold. */
  heldTimes: ReadonlySet<number>;
  /** No day before this one is proven, whoever serves it. */
  provenFrom: number;
  /** The stock's days up to now, each from a provider trusted there, oldest first. */
  prices: readonly Candle[];
  sipCandles: readonly SourcedCandle[];
  yahoo: StockCandleFetchResult;
}

/**
 * Judges the days from `from` on by both providers' days up to now; null without an answer of SIP.
 *
 * Yahoo's rows `yahooDays` were read in another request, and they are what gets written. Where this
 * answer does not hold the same bars, Yahoo is between two states and none of them is proven: it can
 * serve a window on another price than the days up to now.
 *
 * Both providers can apply a split that did not happen, and then agree on wrong prices. So no day before
 * a split Yahoo records is proven while the market has not borne it out (`isInventedSplit`).
 */
const proveDays = async (
  symbol: string,
  from: number,
  yahooDays: readonly Candle[],
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<DayProof | null> => {
  const now = Date.now();
  const start = Math.max(
    utcDayStart(from) - SIP_BASIS_LEAD_MS,
    ALPACA_DAILY_CANONICAL_HISTORY_START_MS,
  );
  const [sip, yahoo] = await Promise.all([
    fetchAlpacaCandles(symbol, '1d', start, now, 10_000, timeoutMs, signal),
    fetchYahooCandles(symbol, '1d', start, now, timeoutMs, signal),
  ]);
  if (!sip) return null;
  const { sipFrom, yahooFrom } = findTrustedDailyBasis(sip.candles, yahoo.candles);
  const trustedSip = sip.candles.filter(({ time }) => time >= sipFrom);
  const prices = [
    ...new Map(
      [...sip.candles, ...yahoo.candles, ...trustedSip].map((day) => [day.time, day]),
    ).values(),
  ].sort((left, right) => left.time - right.time);
  const provenFrom = Math.max(
    0,
    ...(yahoo.splits ?? [])
      .filter((split) => Math.abs(split.factor) > BASIS_TOLERANCE && isInventedSplit(split, prices))
      .map(({ time }) => utcDayStart(time)),
  );
  const yahooByTime = new Map(yahoo.candles.map((day) => [day.time, day]));
  const isAgreed = yahooDays.every((day) => isSameAnswer(day, yahooByTime.get(day.time)));
  const held = isAgreed ? selectYahooOnlyDays(sip.candles, yahoo.candles, yahooFrom) : [];
  return {
    heldTimes: new Set(
      held.map(({ time }) => time).filter((time) => time >= Math.max(yahooFrom, provenFrom)),
    ),
    provenFrom,
    prices,
    sipCandles: sip.candles,
    yahoo,
  };
};

/** Days that weeks and months can follow, and the stock's days from them up to now. */
export interface ProvenDays {
  days: SourcedCandle[];
  prices: readonly Candle[];
  /** SIP's separate answer through today, before merging it with Yahoo's prices. */
  sipCandles: readonly SourcedCandle[];
}

/**
 * The proven ones of the days `days` the providers served from `from` on; null without an answer of
 * SIP. Yahoo's among them (`yahooTimes`) hold by themselves, or where SIP serves the day as well and the
 * closes agree.
 */
export const selectProvenDays = async (
  symbol: string,
  from: number,
  days: readonly SourcedCandle[],
  yahooTimes: ReadonlySet<number>,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<ProvenDays | null> => {
  const yahooDays = days.filter(({ time }) => yahooTimes.has(time));
  const proof = await proveDays(symbol, from, yahooDays, timeoutMs, signal);
  if (!proof) return null;
  const sipCloses = new Map(proof.sipCandles.map(({ time, close }) => [time, close]));
  const currentRows = new Map(proof.yahoo.candles.map((day) => [day.time, day]));
  const isHeld = (day: Candle): boolean =>
    proof.heldTimes.has(day.time) ||
    (isSameAnswer(day, currentRows.get(day.time)) &&
      isSamePriceBasis(sipCloses.get(day.time) ?? 0, day.close));
  return {
    days: days.filter(
      (day) => day.time >= proof.provenFrom && (!yahooTimes.has(day.time) || isHeld(day)),
    ),
    prices: proof.prices,
    sipCandles: proof.sipCandles,
  };
};

/** A stored SIP day SIP does not serve any more, and Yahoo's row for it. */
export interface UnservedSipDay {
  stored: Candle;
  yahoo: Candle;
}

/**
 * The days among `days` (their times) that a split left on its old price; null without an answer of SIP.
 *
 * SIP serves a ticker from the day its company took it. LAB's starts on 2022-04-06, so its 428 stored
 * SIP days from before stayed at a 35th of their price after the 1:35 of 2026-11-30. Yahoo's row is the
 * only one left, and either of the two can be the wrong one. Yahoo's is right where all of this holds:
 *
 * - The days up to now hold the very row that would be written (`proveDays`).
 * - Yahoo's prices agree with SIP's up to today, and run on from there to the day
 *   (`selectYahooOnlyDays`).
 * - The stored open and close are off by the splits Yahoo records since the day, in their direction:
 *   by the newest one, or the newest ones together.
 * - The market bears out every split since the day, on the prices of either provider: LAB's Yahoo rows
 *   end twelve days before its split.
 * - The days are one factor apart, and four of five of `days` are such days. Another company's prices
 *   under the same ticker drift, and meet a split's factor by chance only.
 */
export const findSplitLeftDays = async (
  symbol: string,
  days: readonly UnservedSipDay[],
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<ReadonlySet<number> | null> => {
  const proof = await proveDays(
    symbol,
    Math.min(...days.map(({ stored }) => stored.time)),
    days.map(({ yahoo }) => yahoo),
    timeoutMs,
    signal,
  );
  if (!proof) return null;
  const { heldTimes, yahoo } = proof;
  const leftDays = new Set<number>();
  let factor = 0;
  for (const split of [...(yahoo.splits ?? [])].sort((left, right) => right.time - left.time)) {
    factor += split.factor;
    if (!isSplitFactor(factor)) continue;
    const ratio = Math.exp(factor);
    const onFactor = days.filter(
      ({ stored, yahoo: day }) =>
        stored.time < utcDayStart(split.time) &&
        heldTimes.has(stored.time) &&
        isSamePriceBasis(stored.open / ratio, day.open) &&
        isSamePriceBasis(stored.close / ratio, day.close),
    );
    const isOneFactor =
      onFactor.length > 0 &&
      isOneFactorApart(
        onFactor.map(({ stored: { time, open, close }, yahoo: day }) => ({
          time,
          open,
          close,
          yahooClose: day.close,
          offset: Math.log(close / day.close),
        })),
      );
    if (isOneFactor) for (const { stored } of onFactor) leftDays.add(stored.time);
  }
  return leftDays.size * 5 >= days.length * 4 ? leftDays : new Set();
};

/** SIP's daily rows without the refused ones, and with those neither provider proves marked. */
const judgeSipDailyRows = (
  trusted: TrustedDailyBasis,
  sipCandles: readonly SourcedCandle[],
  yahooCandles: readonly Candle[],
): { served: SourcedCandle[]; refusedSipTimes: Set<number> } => {
  const yahooByTime = new Map(yahooCandles.map((candle) => [candle.time, candle]));
  const refusedSipTimes = new Set<number>();
  const served = sipCandles.flatMap((candle): SourcedCandle[] => {
    const yahoo = yahooByTime.get(candle.time);
    const verdict = judgeSipSession(trusted, candle, yahoo);
    if (verdict === 'sip') return [candle];
    if (verdict === 'unproven') {
      return [
        {
          ...candle,
          isUnproven: true,
          ...(yahoo ? { isDisputed: true, yahooClose: yahoo.close } : {}),
        },
      ];
    }
    refusedSipTimes.add(candle.time);
    return [];
  });
  return { served, refusedSipTimes };
};

/** A window's settled SIP daily rows after the basis check and the extreme check. */
interface VerifiedSipDailyWindow {
  candles: SourcedCandle[];
  disputes: SipDailyExtremeDispute[];
  /** The sessions Yahoo's whole row stands for, whichever check SIP's failed. */
  withheld: ReadonlySet<number>;
  degraded: boolean;
  refusedSipTimes: ReadonlySet<number>;
  /** From which session on Yahoo's price basis holds. */
  yahooFrom: number;
}

const verifySipDailyWindow = async (
  symbol: string,
  startTime: number,
  hasNewestSession: boolean,
  sip: AlpacaCandleFetchResult,
  yahooCandles: readonly Candle[],
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<VerifiedSipDailyWindow> => {
  const trusted = await findWindowDailyBasis(
    symbol,
    startTime,
    hasNewestSession,
    sip.candles,
    yahooCandles,
    timeoutMs,
    signal,
  );
  const { served, refusedSipTimes } = judgeSipDailyRows(trusted, sip.candles, yahooCandles);
  const verified = await verifySipDailyCandles(
    symbol,
    served,
    yahooCandles,
    sip.settlementEnds,
    timeoutMs,
    signal,
  );
  return {
    ...verified,
    withheld: new Set([...verified.withheld, ...refusedSipTimes]),
    refusedSipTimes,
    yahooFrom: trusted.yahooFrom,
  };
};

// ---------------------------------------------------------------------------
// SIP intraday price basis
//
// Alpaca multiplies a session's intraday bars by the same split and spin-off records as its daily bar,
// so a wrong record is in both: SKYD's last 5m bar and its day of 2026-10-13 closed at 7.07, where 9.27
// was traded. The verdict on the day therefore holds for its bars, and Yahoo, which keeps little
// intraday history, is only asked for days.

/** From a session's open to the end of its New York date. */
export const SESSION_DATE_REST_MS = 14.5 * 60 * 60 * 1000;

/** The sessions of a stock whose SIP daily price is refused or not proven. */
interface ContestedSipDays {
  /** SIP's own daily rows, by New York date. */
  sipDays: ReadonlyMap<string, Candle>;
  /** The days from the first of them to now, as a daily fetch serves them. */
  served: SourcedCandle[];
  isYahooRead: boolean;
}

/** Stocks whose contested days are kept; a stock without any keeps an empty entry. */
const CONTESTED_DAYS_CACHE_LIMIT = 256;

/** How soon a stock's days are judged again after Yahoo did not answer. */
const UNREAD_DAYS_CACHE_MS = 60 * 1000;

const contestedDaysCache = new Map<string, { expiresAt: number; days: ContestedSipDays }>();

/**
 * Judges a stock's whole SIP daily history, once per `SIP_BASIS_CACHE_MS`: a chart polls several
 * intervals of one stock every ten seconds, and an audit walks back through it window by window. While
 * Yahoo cannot be read no day is proven. It gets half the caller's time, or SIP's bars, which wait for
 * the verdict, would be lost to a Yahoo that hangs.
 */
const findContestedSipDays = async (
  symbol: string,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<ContestedSipDays> => {
  const now = Date.now();
  const cached = contestedDaysCache.get(symbol);
  if (cached && cached.expiresAt > now) return cached.days;
  const start = ALPACA_DAILY_CANONICAL_HISTORY_START_MS;
  const yahooDeadline = AbortSignal.timeout(Math.ceil(timeoutMs / 2));
  const yahooSignal = signal ? AbortSignal.any([signal, yahooDeadline]) : yahooDeadline;
  const [sip, yahoo] = await Promise.all([
    fetchAlpacaCandles(symbol, '1d', start, now, 10_000, timeoutMs, signal),
    fetchYahooCandles(symbol, '1d', start, now, timeoutMs, yahooSignal).catch(() => null),
  ]);
  signal?.throwIfAborted();
  const sipCandles = sip?.candles ?? [];
  const yahooCandles = yahoo?.candles ?? [];
  const { served, refusedSipTimes } = yahoo
    ? judgeSipDailyRows(findHistoryBasis(sipCandles, yahooCandles), sipCandles, yahooCandles)
    : { served: markUnproven(sipCandles), refusedSipTimes: new Set<number>() };
  const unproven = served.filter(({ isUnproven }) => isUnproven).map(({ time }) => time);
  const contestedTimes = new Set([...refusedSipTimes, ...unproven]);
  const contested = sipCandles.filter(({ time }) => contestedTimes.has(time));
  const refusedDays = yahooCandles.filter(({ time }) => refusedSipTimes.has(time));
  const days: ContestedSipDays = {
    sipDays: new Map(contested.map((day) => [formatNewYorkDate(day.time), day])),
    served: [...served, ...refusedDays]
      .filter(({ time }) => time >= (contested[0]?.time ?? Infinity))
      .sort((left, right) => left.time - right.time),
    isYahooRead: yahoo !== null,
  };
  const oldest = contestedDaysCache.keys().next();
  if (contestedDaysCache.size >= CONTESTED_DAYS_CACHE_LIMIT && !oldest.done) {
    contestedDaysCache.delete(oldest.value);
  }
  const cacheMs = yahoo ? SIP_BASIS_CACHE_MS : UNREAD_DAYS_CACHE_MS;
  contestedDaysCache.set(symbol, { expiresAt: now + cacheMs, days });
  return days;
};

/** How daily histories begin, by symbol: a charted stock asks on every poll. */
const historyStartCache = new Map<string, { expiresAt: number; start: HistoryStart }>();

/**
 * Reads how a stock's daily history begins (sip-listing.ts). Yahoo is asked for all it has, because an
 * older session of any time speaks for the days. It gets half the caller's time, as in
 * `findContestedSipDays`.
 */
const fetchHistoryStart = async (
  symbol: string,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<HistoryStart> => {
  const now = Date.now();
  const yahooDeadline = AbortSignal.timeout(Math.ceil(timeoutMs / 2));
  const yahooSignal = signal ? AbortSignal.any([signal, yahooDeadline]) : yahooDeadline;
  const [sip, yahoo] = await Promise.all([
    fetchAlpacaCandles(
      symbol,
      '1d',
      ALPACA_DAILY_CANONICAL_HISTORY_START_MS,
      now,
      10_000,
      timeoutMs,
      signal,
    ),
    fetchYahooCandles(symbol, '1d', 0, now, timeoutMs, yahooSignal).catch(() => null),
  ]);
  signal?.throwIfAborted();
  return readHistoryStart(sip?.candles ?? [], yahoo);
};

/**
 * The verdict on the untraded days SIP's rows begin with. A kept history that does not match the rows is
 * read again at once, and one that does not match is not kept, so the next request asks anew.
 */
const judgeUntradedStart = async (
  symbol: string,
  rows: readonly Candle[],
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<UntradedDaysVerdict> => {
  const cached = historyStartCache.get(symbol);
  if (cached && cached.expiresAt > Date.now()) {
    const verdict = judgeUntradedDays(rows, cached.start);
    if (verdict.kind !== 'wait' || !verdict.isMismatch) return verdict;
  }
  historyStartCache.delete(symbol);
  const start = await fetchHistoryStart(symbol, timeoutMs, signal);
  const verdict = judgeUntradedDays(rows, start);
  if (verdict.kind === 'wait' && verdict.isMismatch) return verdict;
  const oldest = historyStartCache.keys().next();
  if (historyStartCache.size >= SIP_BASIS_CACHE_LIMIT && !oldest.done) {
    historyStartCache.delete(oldest.value);
  }
  const cacheMs = start.yahoo ? SIP_BASIS_CACHE_MS : UNREAD_DAYS_CACHE_MS;
  historyStartCache.set(symbol, { expiresAt: Date.now() + cacheMs, start });
  return verdict;
};

/**
 * SIP's daily rows without the days from before the stock's listing. Days that cannot be judged now are
 * left out as well, and the result is degraded so that it is asked again: nothing takes a stored row out
 * later. Days Yahoo says nothing about are marked for the writers. A session with a trade always stays.
 */
const omitUntradedStart = async (
  symbol: string,
  sip: AlpacaCandleFetchResult,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<AlpacaCandleFetchResult> => {
  const oldest = sip.candles[0];
  if (!oldest || isTradedSession(oldest)) return sip;
  const verdict = await judgeUntradedStart(symbol, sip.candles, timeoutMs, signal);
  if (verdict.kind === 'keep') return sip;
  const firstTrade = sip.candles.find(isTradedSession)?.time ?? Infinity;
  const until = verdict.kind === 'wait' ? verdict.until : firstTrade;
  const isWithheld = (candle: Candle): boolean => candle.time < until && !isTradedSession(candle);
  if (verdict.kind === 'ask-lake') {
    const { listing } = verdict;
    const candles = sip.candles.map((candle) =>
      isWithheld(candle) ? { ...candle, listing } : candle,
    );
    return { ...sip, candles };
  }
  const candles = sip.candles.filter((candle) => !isWithheld(candle));
  return { ...sip, candles, degraded: sip.degraded || verdict.kind === 'wait' };
};

/**
 * SIP's candles for a range, with the intraday bars of contested sessions set apart and without the days
 * from before a listing.
 */
const fetchSipCandles = async (
  symbol: string,
  interval: Interval,
  startTime: number,
  endTime: number,
  limit: number,
  timeoutMs: number,
  signal?: AbortSignal,
  tradingHours: TradingHours = 'regular',
): Promise<AlpacaCandleFetchResult | null> => {
  // The running session is in today's prices, and SIP has no daily row of it yet.
  const newestDay = settledCandleBatchEndTime('1d', Date.now());
  const isDayJudged =
    interval !== '1d' &&
    hasAlpacaIntradayAccess(symbol, interval) &&
    startTime < newestDay + SESSION_DATE_REST_MS;
  const [sip, contestedDays] = await Promise.all([
    fetchAlpacaCandles(
      symbol,
      interval,
      startTime,
      endTime,
      limit,
      timeoutMs,
      signal,
      tradingHours,
    ),
    isDayJudged ? findContestedSipDays(symbol, timeoutMs, signal) : null,
  ]);
  if (sip && interval === '1d') return omitUntradedStart(symbol, sip, timeoutMs, signal);
  if (!sip || !contestedDays || contestedDays.sipDays.size === 0) return sip;
  const sessions = new Map<string, ContestedSession>();
  const candles = sip.candles.filter((candle) => {
    const date = formatNewYorkDate(candle.time);
    const sipDay = contestedDays.sipDays.get(date);
    if (!sipDay) return true;
    const session = sessions.get(date) ?? { sipDay, candles: [] };
    session.candles.push(candle);
    sessions.set(date, session);
    return false;
  });
  const [first] = sessions.values();
  if (!first) return sip;
  const days = contestedDays.served.filter(({ time }) => time >= first.sipDay.time);
  const { isYahooRead } = contestedDays;
  return { ...sip, candles, contested: { sessions: [...sessions.values()], days, isYahooRead } };
};

// ---------------------------------------------------------------------------
// Yahoo (credential-free fallback for everything)

const DOT_SUFFIX_SYMBOL_PATTERN = /^([A-Z]{1,5})\.([A-Z])$/;

/**
 * Yahoo's spelling of a US class share or unit whose lake key uses the dot form.
 *
 * The catalogue (TradingView names) and Alpaca spell these `BRK.B` and `AAC.U`; Yahoo spells them
 * `BRK-B` and, for NYSE and NYSE American units, `AAC-UN`, and answers the dot form with a
 * symbol-level `Not Found`. Alpaca serves such a key only up to 1d, so without this spelling a dot
 * key never got a 1w or 1M bar and its weekly and monthly scans could not reach it. The same shape
 * is also a genuine Yahoo exchange suffix (`LI.V`, `VOD.L`), so this is only ever a second attempt
 * after the key as given was not found.
 */
export const yahooDotSuffixAlternative = (symbol: string): string | null => {
  const match = symbol.match(DOT_SUFFIX_SYMBOL_PATTERN);
  if (!match) return null;
  return match[2] === 'U' ? `${match[1]}-UN` : `${match[1]}-${match[2]}`;
};

// `Not Found` is Yahoo's answer to an unknown symbol for any window. A known symbol asked about a
// window before its listing answers `Bad Request` ("Data doesn't exist for startDate") instead, so
// it never triggers a respelling.
const isYahooSymbolNotFound = (payload: unknown): boolean =>
  (payload as { chart?: { error?: { code?: unknown } | null } } | null)?.chart?.error?.code ===
  'Not Found';

/** Lake key -> the alternative spelling Yahoo answered. Only a resolved spelling is kept. */
const yahooResolvedSpellings = new Map<string, string>();

export const parseYahooCandles = (
  payload: unknown,
  symbol: string,
  sourceInterval?: Interval,
): Candle[] => {
  if (!payload || typeof payload !== 'object') {
    throw new Error(`Yahoo Finance returned no chart data for ${symbol}.`);
  }

  const chart = (payload as { chart?: unknown }).chart;
  if (!chart || typeof chart !== 'object') {
    throw new Error(`Yahoo Finance returned no chart data for ${symbol}.`);
  }

  const result = (chart as { result?: unknown }).result;
  const firstResult = Array.isArray(result) ? result[0] : undefined;
  if (!firstResult || typeof firstResult !== 'object') {
    const error = (chart as { error?: { description?: unknown } }).error;
    const description =
      error && typeof error.description === 'string' ? error.description : 'unknown error';
    if (/data (?:doesn't|does not) exist|no data found|^no data$/i.test(description)) return [];
    throw new Error(`Yahoo Finance returned no chart data for ${symbol}: ${description}.`);
  }

  const rawMeta = (firstResult as { meta?: unknown }).meta;
  const chartError = (chart as { error?: unknown }).error;
  const timestamps = (firstResult as { timestamp?: unknown }).timestamp;
  const quote = (firstResult as { indicators?: { quote?: unknown } }).indicators?.quote;
  const values = Array.isArray(quote) ? quote[0] : undefined;
  const quoteRecord =
    values !== null && typeof values === 'object' && !Array.isArray(values)
      ? (values as Record<string, unknown>)
      : null;
  const emptyQuoteObject = quoteRecord !== null && Object.keys(quoteRecord).length === 0;
  const emptyQuoteArrays =
    quoteRecord !== null &&
    (['open', 'high', 'low', 'close', 'volume'] as const).every(
      (field) => Array.isArray(quoteRecord[field]) && quoteRecord[field].length === 0,
    ) &&
    Object.values(quoteRecord).every((value) => Array.isArray(value) && value.length === 0);
  const explicitEmptyTimestamps =
    timestamps === null || (Array.isArray(timestamps) && timestamps.length === 0);
  if (explicitEmptyTimestamps) {
    if (chartError === null && (emptyQuoteObject || emptyQuoteArrays)) return [];
    throw new Error(`Yahoo Finance returned an incomplete chart for ${symbol}.`);
  }
  const omittedTimestampForEmptyQuote =
    timestamps === undefined &&
    rawMeta !== null &&
    typeof rawMeta === 'object' &&
    !Array.isArray(rawMeta) &&
    chartError === null &&
    emptyQuoteObject;
  if (omittedTimestampForEmptyQuote) return [];
  if (!Array.isArray(timestamps) || !values || typeof values !== 'object') {
    throw new Error(`Yahoo Finance returned an incomplete chart for ${symbol}.`);
  }

  const open = (values as { open?: unknown }).open;
  const high = (values as { high?: unknown }).high;
  const low = (values as { low?: unknown }).low;
  const close = (values as { close?: unknown }).close;
  const volume = (values as { volume?: unknown }).volume;
  const candles: Candle[] = [];

  timestamps.forEach((rawTimestamp, index) => {
    const time = toFiniteNumber(rawTimestamp);
    const candleOpen = Array.isArray(open) ? toFiniteNumber(open[index]) : undefined;
    const candleHigh = Array.isArray(high) ? toFiniteNumber(high[index]) : undefined;
    const candleLow = Array.isArray(low) ? toFiniteNumber(low[index]) : undefined;
    const candleClose = Array.isArray(close) ? toFiniteNumber(close[index]) : undefined;
    const candleVolume = Array.isArray(volume) ? (toFiniteNumber(volume[index]) ?? 0) : 0;

    if (
      time === undefined ||
      candleOpen === undefined ||
      candleHigh === undefined ||
      candleLow === undefined ||
      candleClose === undefined
    ) {
      return;
    }

    candles.push({
      time: time * 1000,
      open: candleOpen,
      high: candleHigh,
      low: candleLow,
      close: candleClose,
      volume: candleVolume,
    });
  });

  if (timestamps.length > 0 && candles.length === 0) {
    throw new Error(`Yahoo Finance returned a nonempty chart with no valid candles for ${symbol}.`);
  }

  candles.sort((left, right) => left.time - right.time);
  const meta = (firstResult as { meta?: unknown }).meta;
  const metaRecord = meta && typeof meta === 'object' ? (meta as Record<string, unknown>) : null;
  const regularMarketTime = metaRecord?.regularMarketTime;
  const currentTradingPeriod = metaRecord?.currentTradingPeriod;
  const regularPeriod =
    currentTradingPeriod && typeof currentTradingPeriod === 'object'
      ? (currentTradingPeriod as { regular?: unknown }).regular
      : null;
  const regularSessionStart =
    regularPeriod && typeof regularPeriod === 'object'
      ? (regularPeriod as { start?: unknown }).start
      : undefined;
  if (sourceInterval === undefined) return candles;
  const exchangeTimeZone = metaRecord?.exchangeTimezoneName;
  if (sourceInterval === '1M') {
    const timeZone = resolveExchangeTimeZone(exchangeTimeZone);
    return omitYahooRepeatedMonthQuote(candles, regularMarketTime, regularSessionStart, timeZone);
  }
  const regularTradingPeriods = [regularPeriod, metaRecord?.tradingPeriods];
  return sourceInterval === '1d'
    ? omitYahooNextSessionDailyRow(
        realignYahooDailyLiveQuote(
          omitYahooTerminalLiveQuote(candles, regularMarketTime),
          regularMarketTime,
          regularSessionStart,
          exchangeTimeZone,
        ).filter((candle) => !isWeekendKeyForNewYorkListing(candle.time, exchangeTimeZone)),
        regularMarketTime,
        regularSessionStart,
        exchangeTimeZone,
      )
    : mergeYahooEarlyCloseIndexRows(
        omitYahooIntradayLiveQuote(
          omitYahooEarlyCloseRows(candles, sourceInterval, metaRecord, regularTradingPeriods),
          sourceInterval,
          regularMarketTime,
          regularTradingPeriods,
        ),
        sourceInterval,
        metaRecord,
        regularTradingPeriods,
      );
};

export const aggregateCandles = (candles: readonly Candle[], intervalMs: number): Candle[] => {
  const aggregated = new Map<number, Candle>();

  for (const candle of candles) {
    const bucketTime = Math.floor(candle.time / intervalMs) * intervalMs;
    const existing = aggregated.get(bucketTime);

    if (existing) {
      existing.high = Math.max(existing.high, candle.high);
      existing.low = Math.min(existing.low, candle.low);
      existing.close = candle.close;
      existing.volume += candle.volume;
      continue;
    }

    aggregated.set(bucketTime, {
      time: bucketTime,
      open: candle.open,
      high: candle.high,
      low: candle.low,
      close: candle.close,
      volume: candle.volume,
    });
  }

  return Array.from(aggregated.values()).sort((left, right) => left.time - right.time);
};

/** Yahoo's `meta.exchangeTimezoneName` when the runtime can resolve it, otherwise UTC. */
export const resolveExchangeTimeZone = (value: unknown): string => {
  if (typeof value !== 'string' || value === '') return 'UTC';
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: value });
    return value;
  } catch {
    return 'UTC';
  }
};

/**
 * Collapse a weekly/monthly response onto one bar per calendar period.
 *
 * Yahoo does not return a single bar for the period currently forming. It
 * returns the settled part keyed at the period open *plus* one extra row keyed
 * by `regularMarketTime` — the live quote clock — so the key changes on every
 * poll and `upsertCandles` inserts a new row instead of restating the old one.
 * A chart left open on 1W accrued ~360 rows/hour this way until the junk
 * displaced real history entirely.
 *
 * The collapse has to be two-level, because duplicates inside one period are
 * of two kinds with opposite arithmetic:
 *
 *   - Restatements — successive snapshots of the *same* trading day, whose
 *     volume is cumulative and must NOT be added. Observed: 400 stored rows
 *     for one Tuesday climbing 168,336 -> 1,172,573; summing them yields
 *     234,927,026, a 200x inflation.
 *   - Partitions — genuinely disjoint days of the same week (Yahoo's settled
 *     row is Monday, its live row is Tuesday). Here volume must be added.
 *
 * So: keep the last snapshot per exchange-local day, then merge those days
 * across the exchange's calendar period. The merged bar keeps the group's
 * earliest existing timestamp rather than a synthesized midnight — settled bars
 * are stored at the exchange's own midnight (04:00 UTC under EDT, 05:00 under
 * EST) and re-keying them would rewrite all stored history.
 *
 * Grouping by the exchange's calendar matters east of UTC, where the exchange's
 * midnight is the previous UTC day (Sunday 23:00 UTC for London under BST,
 * Sunday 15:00 UTC for Tokyo). Grouped by UTC, that anchor and the period's live
 * row fell in different periods, and the live row was stored alone at the quote
 * time. The key stays the anchor, so stored history is unchanged.
 */
export const canonicalizePeriodCandles = (
  candles: readonly Candle[],
  timeframe: '1w' | '1M',
  periodAnchors: readonly number[] = [],
  timeZone = 'UTC',
): Candle[] => {
  const periodOf = (time: number) =>
    canonicalPeriodOpen(exchangeDayStart(time, timeZone), timeframe);

  // Level 1: last snapshot wins per exchange-local day (restatements are cumulative).
  const byDay = new Map<number, Candle>();
  for (const candle of [...candles].sort((left, right) => left.time - right.time)) {
    byDay.set(exchangeDayStart(candle.time, timeZone), candle);
  }

  // Level 2: merge the surviving days into their calendar period (partitions).
  const byPeriod = new Map<number, { time: number; candle: Candle }>();
  for (const candle of [...byDay.values()].sort((left, right) => left.time - right.time)) {
    const periodOpen = periodOf(candle.time);
    const existing = byPeriod.get(periodOpen);
    if (!existing) {
      byPeriod.set(periodOpen, { time: candle.time, candle: { ...candle } });
      continue;
    }
    existing.candle.high = Math.max(existing.candle.high, candle.high);
    existing.candle.low = Math.min(existing.candle.low, candle.low);
    existing.candle.close = candle.close;
    existing.candle.volume += candle.volume;
  }

  // An empty provider row can still identify the native period start. Keep
  // that key when the only usable row is stamped with the moving quote time.
  for (const time of periodAnchors) {
    if (!Number.isSafeInteger(time) || time <= 0 || !Number.isFinite(new Date(time).getTime())) {
      continue;
    }
    const period = byPeriod.get(periodOf(time));
    if (period) period.time = Math.min(period.time, time);
  }

  // The lake's period index allows one row per UTC period. A zone that is UTC+0
  // in winter and UTC+1 in summer (London, Dublin, Lisbon) puts two of its own
  // periods in one UTC period at the spring switch: the last GMT week and the
  // first BST week, and every year March (Mar 1 00:00 UTC) and April (Mar 31
  // 23:00 UTC). They fold as partitions into the earlier key -- the row UTC
  // grouping always stored, so March still absorbs April for those series. Keying
  // them apart needs the index to bucket by the exchange's calendar.
  const byUtcPeriod = new Map<number, Candle>();
  for (const { time, candle } of [...byPeriod.values()].sort(
    (left, right) => left.time - right.time,
  )) {
    const utcPeriod = canonicalPeriodOpen(time, timeframe);
    const existing = byUtcPeriod.get(utcPeriod);
    if (!existing) {
      byUtcPeriod.set(utcPeriod, { ...candle, time });
      continue;
    }
    existing.high = Math.max(existing.high, candle.high);
    existing.low = Math.min(existing.low, candle.low);
    existing.close = candle.close;
    existing.volume += candle.volume;
  }

  return [...byUtcPeriod.values()].sort((left, right) => left.time - right.time);
};

/** The New York calendar period a time falls in, as its first date's UTC midnight. */
const newYorkPeriodOf = (time: number, interval: '1w' | '1M'): number =>
  canonicalPeriodOpen(exchangeDayStart(time, NEW_YORK_TIME_ZONE), interval);

/** The first date of the period after `period` (both as UTC midnights). */
const nextPeriodOpen = (period: number, interval: '1w' | '1M'): number => {
  const date = new Date(period);
  return interval === '1w'
    ? period + 7 * DAY_MS
    : Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 1);
};

/**
 * The latest daily key a period can hold: its last date at 15:00 UTC, after that date's session
 * open (13:30 or 14:30 UTC). Asking SIP for the period up to here, and not up to the next period's
 * midnight, lets the 1d leg count as settled by 21:45 UTC that day. Up to midnight it counted as
 * unsettled until 06:45 UTC the next day -- hours after New York's midnight had settled the period
 * -- and every period of the request fell back to Yahoo's daily rows in between.
 */
export const periodDailyEnd = (period: number, interval: '1w' | '1M'): number =>
  nextPeriodOpen(period, interval) - DAY_MS + 15 * 60 * 60 * 1000;

/** New York midnight of a period's first date: Yahoo's own key for a US period. */
const newYorkPeriodKey = (period: number): number => {
  const date = new Date(period);
  return newYorkDateTimeToEpoch(
    [date.getUTCFullYear(), date.getUTCMonth() + 1, date.getUTCDate()],
    [0, 0],
  );
};

/**
 * Replaces each settled weekly or monthly bar of a New York stock with the aggregate of the
 * lake's own SIP daily bars for that period.
 *
 * The lake takes 1w/1M only from Yahoo, while its settled daily rows since 2020-07-27 are SIP,
 * so the two intervals disagree wherever Yahoo's period bar is not the sum of those days. Yahoo
 * still served every one of these on 2026-09-28, so refetching fixes none of them:
 *
 *   - Yahoo's period bar is wrong. SPY, QQQ, IWM, XLE and UVXY open the week of 2024-09-02 and
 *     the month of 2024-09 at the 2024-08-29 close, unadjusted for their later splits: XLE's
 *     90.94 (2 x 45.47) became that bar's high and UVXY's 22.77 (113.85 / 5) its low. Yahoo's
 *     daily bars for those sessions are right.
 *   - Yahoo's daily bar is wrong and its period bar inherits it: CVX 2021-06-17 low 96.31, where
 *     SIP has 105.6225.
 *   - The providers adjust differently: every AMC week of 2020 closes 1.63 times its last SIP
 *     day, because SIP's history is adjusted for the 2022 APE distribution and Yahoo's is not.
 *
 * A period is rebuilt only when the daily response covers it whole, every daily bar in it is SIP or
 * stands in for a SIP session on a refused basis (sip-basis.ts), and every session Yahoo's reference
 * holds for it has a bar. So these keep Yahoo's bar: periods before 2020-07-27, whose daily rows are
 * Yahoo's too; July 2020, which straddles the SIP start; and a period with a session SIP has no bar
 * for, whose Yahoo row the lake's 1D keeps (an untraded day of a thin name, published by Yahoo as a
 * flat zero-volume row). Without Yahoo's reference nothing is rebuilt. The forming period stays
 * Yahoo's.
 *
 * A period holding a session where SIP and Yahoo disagree keeps Yahoo's bar too, whatever the
 * check's verdict. There the SIP day is the suspect one: NYSE's busted opening trades of
 * 2023-01-24 are the open of LLY's SIP bar (384.44 against Yahoo's 346.63), so SIP's own intraday
 * bars "confirm" them, and a clamped extreme can still be one (WMT's clamped week still reaches
 * 50.63 against Yahoo's 48.85). Rebuilding from those days would copy a wrong 1D into a right 1W.
 * A disagreement Yahoo's whole-cent quotes explain is no such day: MSN 2025-07-15 has a SIP low of
 * 0.3654 against Yahoo's flat 0.37 (0.3720 on SIP's basis).
 *
 * That rule trusts Yahoo's bar, so it does not hold when Yahoo is on another price basis than SIP
 * anywhere in the period: a session whose two closes differ by more than the check's 1% and Yahoo's
 * cent, or a bar whose own close does against the period's last SIP close. A disputed period is
 * rebuilt from SIP then, because every price of such a bar is wrong, not one extreme. DHY's
 * 1-for-10 reverse split of 2026-09: SIP's days of the week of 2026-04-27 read 17.5-17.9, while
 * Yahoo, which has not applied the split there, serves that week at 1.75-1.79. Its 04-30 is
 * disputed (SIP's 0.026 low, refuted and clamped to 17.6), so the 1.76 week used to stay beside
 * 17.6 dailies through every refetch. A week a split falls in is caught by its sessions, not its
 * close: Yahoo's DHY week of 2026-09-28 opens at 1.62 and closes at 16.07, as SIP does. A session on
 * a refused basis counts as one: the days behind the bar are Yahoo's there, and right.
 *
 * A rebuilt bar is keyed at New York midnight of its first date and ranked as SIP, so a later
 * Yahoo response for that period cannot restore Yahoo's bar.
 */
export const rebuildSettledPeriodCandles = (
  periods: readonly SourcedCandle[],
  interval: '1w' | '1M',
  daily: Pick<
    StockCandleFetchResult,
    | 'candles'
    | 'coverageStart'
    | 'coverageEnd'
    | 'disputes'
    | 'referenceCandles'
    | 'refusedSipTimes'
  >,
  now: number,
): SourcedCandle[] => {
  if (!daily.referenceCandles) return [...periods];
  const formingPeriod = newYorkPeriodOf(now, interval);
  const coveredFrom = exchangeDayStart(daily.coverageStart, NEW_YORK_TIME_ZONE);
  const sipDates = new Set(
    daily.candles.map((day) => exchangeDayStart(day.time, NEW_YORK_TIME_ZONE)),
  );
  const disputedPeriods = new Set(
    (daily.disputes ?? [])
      .filter(
        (dispute) =>
          Math.abs(dispute.sip - dispute.yahoo) >
          SIP_DAILY_EXTREME_TOLERANCE * dispute.yahoo + YAHOO_QUOTE_STEP,
      )
      .map((dispute) => newYorkPeriodOf(dispute.time, interval)),
  );
  const incompletePeriods = new Set(
    daily.referenceCandles
      .filter((day) => !sipDates.has(exchangeDayStart(day.time, NEW_YORK_TIME_ZONE)))
      .map((day) => newYorkPeriodOf(day.time, interval)),
  );
  const yahooCloses = new Map(
    daily.referenceCandles.map((day) => [
      exchangeDayStart(day.time, NEW_YORK_TIME_ZONE),
      day.close,
    ]),
  );
  const isRefused = (day: Candle): boolean => daily.refusedSipTimes?.has(day.time) ?? false;
  const offBasisPeriods = new Set(
    daily.candles
      .filter((day) => {
        const yahooClose = yahooCloses.get(exchangeDayStart(day.time, NEW_YORK_TIME_ZONE));
        return (
          isRefused(day) || (yahooClose !== undefined && !sharesPriceBasis(day.close, yahooClose))
        );
      })
      .map((day) => newYorkPeriodOf(day.time, interval)),
  );
  const daysByPeriod = new Map<number, SourcedCandle[]>();
  for (const day of [...daily.candles].sort((left, right) => left.time - right.time)) {
    const period = newYorkPeriodOf(day.time, interval);
    daysByPeriod.set(period, [...(daysByPeriod.get(period) ?? []), day]);
  }
  return periods.map((candle) => {
    const period = newYorkPeriodOf(candle.time, interval);
    const days = daysByPeriod.get(period);
    if (
      !days ||
      period >= formingPeriod ||
      period < coveredFrom ||
      periodDailyEnd(period, interval) > daily.coverageEnd ||
      incompletePeriods.has(period) ||
      (disputedPeriods.has(period) &&
        !offBasisPeriods.has(period) &&
        sharesPriceBasis(days[days.length - 1].close, candle.close)) ||
      // Days that may be from before the listing: its open is not known.
      days.some((day) => day.listing !== undefined) ||
      days.some((day) => day.sourceProvider !== 'alpaca_sip' && !isRefused(day))
    ) {
      return candle;
    }
    return {
      time: newYorkPeriodKey(period),
      open: days[0].open,
      high: Math.max(...days.map((day) => day.high)),
      low: Math.min(...days.map((day) => day.low)),
      close: days[days.length - 1].close,
      volume: days.reduce((sum, day) => sum + day.volume, 0),
      sourceProvider: 'alpaca_sip',
      ...(days.some((day) => day.isUnproven) ? { isUnproven: true } : {}),
      ...(days.some((day) => day.isDisputed) ? { isDisputed: true, yahooClose: candle.close } : {}),
    };
  });
};

/** Yahoo quotes whole cents, so a SIP extreme within a cent of Yahoo's can be its rounding. */
const YAHOO_QUOTE_STEP = 0.01;

/**
 * Whether a SIP close and Yahoo's close of the same session are on one price basis: within the
 * SIP check's tolerance and Yahoo's cent. A split or spin-off only one provider has applied moves
 * the ratio by its whole factor.
 */
const sharesPriceBasis = (sipClose: number, yahooClose: number): boolean =>
  Math.abs(sipClose - yahooClose) <= SIP_DAILY_EXTREME_TOLERANCE * yahooClose + YAHOO_QUOTE_STEP;

/**
 * The SIP daily leg runs after the Yahoo period request and any forming-bar recovery, inside the
 * caller's own budget (`timeoutMs`: 8s on the live tail, 12s for the audit, per request for
 * backfill). It gets what is left of that budget less this margin, so its deadline fires before
 * the caller's and a slow leg costs the rebuild, never Yahoo's forming bar.
 */
const SETTLED_PERIOD_REBUILD_MARGIN_MS = 500;

/** Too little budget to fetch the calendar, the SIP days and the reference (about 1s together). */
const SETTLED_PERIOD_REBUILD_MIN_MS = 1_000;

/**
 * Fetches the verified SIP daily bars behind a New York stock's settled periods -- the same
 * request the lake's own settled 1d rows come from -- and rebuilds those periods from them.
 *
 * Returns null when nothing applies: no Alpaca access, a non-New-York listing, or no settled
 * period at or after the SIP start. With less than `SETTLED_PERIOD_REBUILD_MIN_MS` of `budgetMs`
 * left, or a degraded, failed or timed-out daily request, it rebuilds nothing and marks the result
 * degraded. Such a request is not the set of
 * days the lake keeps: with Yahoo's reference unreadable SIP passes unchecked, a session whose
 * 30-minute check failed is served from Yahoo's row, and a fallback is Yahoo's. Stored SIP-ranked
 * bars then stand.
 */
const rebuildSettledPeriodsFromSip = async (
  symbol: string,
  interval: '1w' | '1M',
  candles: readonly SourcedCandle[],
  timeZone: string,
  now: number,
  budgetMs: number,
  signal?: AbortSignal,
  validationOptions: ValidateCandleOptions = {},
): Promise<Pick<StockCandleFetchResult, 'candles' | 'degraded'> | null> => {
  if (timeZone !== NEW_YORK_TIME_ZONE || !hasAlpacaIntradayAccess(symbol, '1d')) return null;
  const formingPeriod = newYorkPeriodOf(now, interval);
  const settled = candles
    .map((candle) => newYorkPeriodOf(candle.time, interval))
    .filter((period) => period < formingPeriod);
  if (settled.length === 0) return null;
  const start = Math.max(
    newYorkPeriodKey(Math.min(...settled)),
    ALPACA_DAILY_CANONICAL_HISTORY_START_MS,
  );
  const end = periodDailyEnd(Math.max(...settled), interval);
  if (end < start) return null;
  if (budgetMs < SETTLED_PERIOD_REBUILD_MIN_MS) return { candles: [...candles], degraded: true };
  const deadline = AbortSignal.timeout(budgetMs);
  try {
    const daily = await fetchStockCandlesWithProvider(
      symbol,
      '1d',
      start,
      end,
      // Calendar days bound the session count, so the SIP leg is never truncated.
      Math.min(10_000, Math.ceil((end - start) / DAY_MS) + 1),
      budgetMs,
      signal ? AbortSignal.any([signal, deadline]) : deadline,
      validationOptions,
    );
    if (daily.degraded) return { candles: [...candles], degraded: true };
    return {
      candles: rebuildSettledPeriodCandles(candles, interval, daily, now),
      degraded: false,
    };
  } catch {
    // Same contract as the forming recoveries: our own deadline or a failed request only costs
    // the rebuild, while a caller that aborted still gets its abort.
    signal?.throwIfAborted();
    return { candles: [...candles], degraded: true };
  }
};

// Bounds the forming-bar recovery well inside `liveTailFetchTimeoutMs`, which covers the
// daily request and this one together.
const FORMING_CANDLE_RECOVERY_TIMEOUT_MS = 2_500;

/** The regular session Yahoo's own metadata says is running, in epoch milliseconds. */
const readRegularSessionWindow = (payload: unknown): { start: number; end: number } | null => {
  const result = (payload as { chart?: { result?: unknown[] } })?.chart?.result?.[0];
  const meta = (result as { meta?: unknown })?.meta;
  const period = (meta as { currentTradingPeriod?: { regular?: unknown } })?.currentTradingPeriod
    ?.regular;
  if (!period || typeof period !== 'object') return null;
  const start = toEpochMs((period as { start?: unknown }).start);
  const end = toEpochMs((period as { end?: unknown }).end);
  if (start === undefined || end === undefined || end <= start) return null;
  return { start, end };
};

/** One candle from the session's own bars: first open, extremes, last close, summed volume. */
export const foldSessionCandles = (bars: readonly Candle[], time: number): Candle | null => {
  if (bars.length === 0) return null;
  let { open, high, low, close } = bars[0];
  let volume = 0;
  for (const bar of bars) {
    high = Math.max(high, bar.high);
    low = Math.min(low, bar.low);
    close = bar.close;
    volume += bar.volume;
  }
  return { time, open, high, low, close, volume };
};

interface DailyCandleRecovery {
  candle: Candle | null;
  degraded: boolean;
}

/**
 * Rebuilds a missing or invalid forming daily bar from Yahoo's minute candles.
 *
 * Yahoo publishes the running session's daily row as a placeholder: the session-open key
 * is already in `timestamp` while every OHLCV array holds `null` at that index, so
 * `parseYahooCandles` drops it (correctly -- a null row is not a candle) and the series
 * ends on the previous session. Measured 2026-09-17: IEHC's `1d` response carried
 * `2026-09-17T13:30:00Z` with O/H/L/C/V all null next to a complete Sep-16 row, and stayed
 * that way all morning while its quote moved. Liquid symbols are in the same state for the
 * first minutes after the opening bell -- which is why a chart opened at the bell painted
 * the previous session's close while the watchlist quote was already live.
 *
 * The bar is folded from Yahoo's own one-minute feed, which carries the session from
 * 09:30:00, rather than read off the quote metadata: `meta` has no `regularMarketOpen`, and
 * a bar whose open is guessed is worse than no bar at all. The fold reproduces the row
 * Yahoo itself publishes later -- STRL sampled at 14:11Z folded to
 * `O 510.00 H 516.00 L 495.09` against a daily row of `O 510.00 H 516.00 L 495.09`.
 *
 * It stays a recovery, never a synthesis: no prints in the session means no bar, and the
 * real daily row replaces this one on the next poll that finds it filled. Volume is the one
 * field that trails -- Yahoo's minute bars summed to 145,041 against the daily row's 172,378
 * for STRL, because off-exchange prints reach the daily aggregate first -- so the forming
 * bar's volume is a floor that the provider's own row corrects.
 */
const recoverFormingDailyCandle = async (
  symbol: string,
  candles: readonly Candle[],
  payload: unknown,
  exchangeTimeZone: string,
  startTime: number,
  endTime: number,
  timeoutMs: number,
  now: number,
  signal?: AbortSignal,
  validationOptions: ValidateCandleOptions = {},
): Promise<DailyCandleRecovery | null> => {
  const session = readRegularSessionWindow(payload);
  if (!session) return null;
  // Only the session running right now forms a bar, and only when the caller's window
  // actually wants that key -- historical pagination must not pay for this fetch. It runs on
  // until SIP settles the session: Yahoo's meta still names it after the close (measured
  // 2026-10-19 at 20:50Z), and until then nothing else replaces an impossible or null row, so a
  // week or month rebuilt from these days would lack its latest session.
  if (now < session.start || now >= session.end + ALPACA_SIP_DELAY_MS) return null;
  if (session.start < startTime || session.start > endTime) return null;
  // A New York Sunday period is Monday's evening session under a key Yahoo never publishes;
  // its minutes would re-mint the Sunday bar the parser dropped.
  if (isWeekendKeyForNewYorkListing(session.start, exchangeTimeZone)) return null;
  // After the evening reopen the minutes since the period start span the current day and the
  // next session, so a fold would mix both under the current key. Judged at the period's own
  // end once it has passed, so a midnight period (GC=F) keeps that guard after the close.
  if (
    isNextSessionTimeForNewYorkPeriod(Math.min(now, session.end), session.start, exchangeTimeZone)
  ) {
    return null;
  }
  // A finite provider row can still have impossible OHLCV. It must not block
  // recovery before the persistence boundary rejects it.
  const currentCandle = candles.find((candle) => candle.time === session.start);
  if (currentCandle && validateCandle(currentCandle, validationOptions) === null) return null;

  const url = new URL(`${YAHOO_CHART_BASE}/${encodeURIComponent(symbol)}`);
  url.searchParams.set('period1', String(Math.floor(session.start / 1000)));
  url.searchParams.set('period2', String(Math.ceil(Math.min(now, session.end) / 1000)));
  url.searchParams.set('interval', '1m');
  url.searchParams.set('includePrePost', 'false');

  // This is the caller's second upstream request inside one live-tail budget, and
  // `fetchJson` will sit through Yahoo's `retry-after` -- up to thirty seconds -- on the
  // 429s that arrive exactly when the opening bell makes this recovery matter. Its own
  // short deadline therefore has to fire first, so a slow minute feed costs the forming
  // bar and never the settled history that already arrived.
  const deadline = AbortSignal.timeout(FORMING_CANDLE_RECOVERY_TIMEOUT_MS);
  try {
    const minutes = parseYahooCandles(
      await fetchJson(
        url,
        Math.min(timeoutMs, FORMING_CANDLE_RECOVERY_TIMEOUT_MS),
        {},
        true,
        signal ? AbortSignal.any([signal, deadline]) : deadline,
      ),
      symbol,
      '1m',
    ).filter((candle) => candle.time >= session.start && candle.time < session.end);
    // Dropping one malformed minute would invent a partial session aggregate.
    if (minutes.some((candle) => validateCandle(candle, validationOptions) !== null)) {
      return { candle: null, degraded: true };
    }
    const candle = foldSessionCandles(minutes, session.start);
    return { candle, degraded: candle === null && currentCandle !== undefined };
  } catch {
    // Our own bound, a transport failure or a malformed payload all just mean no forming
    // bar, which is the behaviour every caller already handles. A caller that genuinely
    // aborted still gets its abort.
    signal?.throwIfAborted();
    return { candle: null, degraded: true };
  }
};

/** The time of the last regular-session trade in Yahoo's quote metadata, in epoch milliseconds. */
const readRegularMarketTime = (payload: unknown): number | undefined => {
  const result = (payload as { chart?: { result?: unknown[] } })?.chart?.result?.[0];
  const meta = (result as { meta?: { regularMarketTime?: unknown } })?.meta;
  return toEpochMs(meta?.regularMarketTime);
};

interface PeriodCandleRecovery {
  /** The period response's rows with the forming period rebuilt from daily bars. */
  candles: Candle[] | null;
  degraded: boolean;
}

/**
 * Rebuilds a forming week or month from Yahoo's daily bars when the period response has
 * no row for the running session.
 *
 * Yahoo publishes the running session's row of a `1wk`/`1mo` response the same way it does
 * the daily one (see `recoverFormingDailyCandle`): a placeholder that `parseYahooCandles`
 * drops. On the first session of a period that row is the whole period, so the series ends
 * on the previous one. Observed 2026-09-28 (a Monday): VST, SPY and IWM served the 09-21
 * week, close 138.46 for VST, from the opening bell until 09:45:18 New York while the quote
 * traded 136-137; NASDAQ names had their week from the first poll. Later in a period the
 * settled days survive and only today is missing, so the bar holds the previous close.
 *
 * A healthy response always carries a row for today's exchange day -- on the period's first
 * session the anchor row itself (09-28T04:00Z), on later sessions a row at the quote time --
 * so a missing one is the only trigger and a healthy series costs no extra request. The daily
 * fetch brings its own forming-bar recovery; the days are regrouped by
 * `canonicalizePeriodCandles`, which keys the period at Yahoo's anchor when the response
 * carries one. Yahoo's own row replaces this one on the first poll that finds it filled.
 *
 * A quote clock from before the session opened means nothing has printed yet, so there is
 * nothing to fold and the two extra requests are skipped. `regularMarketVolume` cannot say
 * the same: Yahoo carries the last session's volume forward until the next print (SUMAU on
 * 2026-09-28 at 12:00 New York: quote time Friday 20:00, volume 150).
 *
 * A row that is present but impossible is rebuilt too (`rebuildRejectedFormingPeriod`).
 */
const recoverFormingPeriodCandles = async (
  symbol: string,
  interval: '1w' | '1M',
  candles: readonly Candle[],
  payload: unknown,
  timeZone: string,
  startTime: number,
  endTime: number,
  timeoutMs: number,
  now: number,
  rebuildBudgetMs: number,
  signal?: AbortSignal,
  validationOptions: ValidateCandleOptions = {},
): Promise<PeriodCandleRecovery | null> => {
  const periodOf = (time: number): number =>
    canonicalPeriodOpen(exchangeDayStart(time, timeZone), interval);
  const currentPeriod = periodOf(now);
  // The merged row is the one the persistence boundary judges: a later session that trades above
  // an impossible first session's open makes the period valid again.
  const currentRow = canonicalizePeriodCandles(candles, interval, [], timeZone).find(
    (candle) => periodOf(candle.time) === currentPeriod,
  );
  if (
    periodOf(endTime) === currentPeriod &&
    currentRow !== undefined &&
    validateCandle(currentRow, validationOptions) !== null
  ) {
    return rebuildRejectedFormingPeriod(
      symbol,
      interval,
      candles,
      payload,
      timeZone,
      now,
      rebuildBudgetMs,
      signal,
      validationOptions,
    );
  }
  const session = readRegularSessionWindow(payload);
  if (!session) return null;
  if (now < session.start || now >= session.end) return null;
  if (session.start < startTime || session.start > endTime) return null;
  const sessionDay = exchangeDayStart(session.start, timeZone);
  if (candles.some((candle) => exchangeDayStart(candle.time, timeZone) === sessionDay)) {
    return null;
  }
  const quoteTime = readRegularMarketTime(payload);
  if (quoteTime === undefined || quoteTime < session.start) return null;

  const formingPeriod = periodOf(session.start);
  // One deadline for the daily request and the minute request inside it, so a slow
  // opening-bell feed costs the forming bar and never the settled periods.
  const deadline = AbortSignal.timeout(FORMING_CANDLE_RECOVERY_TIMEOUT_MS);
  try {
    const daily = await fetchYahooCandles(
      symbol,
      '1d',
      session.start - INTERVAL_MS[interval],
      now,
      Math.min(timeoutMs, FORMING_CANDLE_RECOVERY_TIMEOUT_MS),
      signal ? AbortSignal.any([signal, deadline]) : deadline,
      validationOptions,
    );
    const formingDays = daily.candles
      .filter((candle) => periodOf(candle.time) === formingPeriod)
      .map(({ time, open, high, low, close, volume }) => ({
        time,
        open,
        high,
        low,
        close,
        volume,
      }));
    if (!formingDays.some((candle) => exchangeDayStart(candle.time, timeZone) === sessionDay)) {
      return { candles: null, degraded: daily.degraded };
    }
    return {
      candles: [
        ...candles.filter((candle) => periodOf(candle.time) !== formingPeriod),
        ...formingDays,
      ],
      degraded: daily.degraded,
    };
  } catch {
    // Same contract as the daily recovery: our own deadline or a failed request only costs
    // the forming bar, while a caller that aborted still gets its abort.
    signal?.throwIfAborted();
    return { candles: null, degraded: true };
  }
};

/** Below this the daily request behind a rejected forming period cannot finish. */
const REJECTED_PERIOD_REBUILD_MIN_MS = 1_000;

/** The rejected-period rebuild's own ceiling, inside the caller's live-tail budget. */
const REJECTED_PERIOD_REBUILD_MAX_MS = 4_000;

/**
 * Rebuilds the forming week or month from the lake's own daily bars when a row of it is present
 * but impossible.
 *
 * Yahoo's day row can take its open from the opening print and its high and low only from later
 * prints. CMI on 2026-10-19 (a Monday): O 536.15 H 535.495, while Yahoo's own 09:30 minute bar
 * reached 536.59. On a period's first session the `1wk`/`1mo` row is that day row, and Monday's
 * open stays the week's open, so the week stays impossible for every later poll of the period.
 * The persistence boundary rejects it and the series ends on the previous period, a week behind
 * the quote. 385 weekly and monthly series met a rejected row in that day's audits.
 *
 * The days come from `fetchStockCandlesForPersistence`, the request the lake's own 1d rows come
 * from: settled sessions are verified SIP, the running one Yahoo's row or its minute fold. So
 * the period agrees with the 1D chart, including a SIP day the check disputed. Every day must be
 * valid, the last trade's day present, and every session Yahoo's daily response lists up to it
 * covered (a null-placeholder day SIP does not fill leaves a hole); otherwise nothing is written
 * and the refresh is degraded. Yahoo's own row replaces this one once it is valid; the stored row
 * keeps the greater high and lower low that Yahoo's row or the lake's days bear out
 * (`upsertCandlesWithExecutor`).
 */
const rebuildRejectedFormingPeriod = async (
  symbol: string,
  interval: '1w' | '1M',
  candles: readonly Candle[],
  payload: unknown,
  timeZone: string,
  now: number,
  budgetMs: number,
  signal?: AbortSignal,
  validationOptions: ValidateCandleOptions = {},
): Promise<PeriodCandleRecovery> => {
  if (budgetMs < REJECTED_PERIOD_REBUILD_MIN_MS) return { candles: null, degraded: true };
  const periodOf = (time: number): number =>
    canonicalPeriodOpen(exchangeDayStart(time, timeZone), interval);
  const formingPeriod = periodOf(now);
  // A whole period back, as the missing-row path asks: a window holding one session is the shape
  // Yahoo serves as a lone row, which fails the parse when that row is a null placeholder. It also
  // reaches a session keyed the evening before in UTC (east of UTC).
  const start = formingPeriod - INTERVAL_MS[interval];
  const timeoutMs = Math.min(budgetMs, REJECTED_PERIOD_REBUILD_MAX_MS);
  const deadline = AbortSignal.timeout(timeoutMs);
  try {
    const daily = await fetchStockCandlesForPersistence(
      symbol,
      '1d',
      start,
      now,
      Math.ceil((now - start) / DAY_MS) + 1,
      timeoutMs,
      signal ? AbortSignal.any([signal, deadline]) : deadline,
      validationOptions,
    );
    const days = daily.candles.filter((candle) => periodOf(candle.time) === formingPeriod);
    const quoteTime = readRegularMarketTime(payload);
    const lastTradeDay =
      quoteTime !== undefined && periodOf(quoteTime) === formingPeriod
        ? exchangeDayStart(quoteTime, timeZone)
        : undefined;
    const dayKeys = new Set(days.map((candle) => exchangeDayStart(candle.time, timeZone)));
    // A period missing one of its sessions would be written as a wrong bar, so every session
    // Yahoo lists up to the last trade must have a valid day. The parsed rows cannot show one:
    // a null-placeholder day is dropped without trace, its key is not.
    if (
      lastTradeDay === undefined ||
      daily.listedTimes === undefined ||
      !dayKeys.has(lastTradeDay) ||
      days.some((candle) => validateCandle(candle, validationOptions) !== null) ||
      daily.listedTimes.some((time) => {
        const day = exchangeDayStart(time, timeZone);
        return (
          periodOf(time) === formingPeriod &&
          day <= lastTradeDay &&
          !dayKeys.has(day) &&
          !isWeekendKeyForNewYorkListing(time, timeZone)
        );
      })
    ) {
      return { candles: null, degraded: true };
    }
    return {
      candles: [
        ...candles.filter((candle) => periodOf(candle.time) !== formingPeriod),
        ...days.map(({ time, open, high, low, close, volume }) => ({
          time,
          open,
          high,
          low,
          close,
          volume,
        })),
      ],
      degraded: daily.degraded,
    };
  } catch {
    // Our own deadline or a failed request leaves the stored period standing; a caller that
    // aborted still gets its abort.
    signal?.throwIfAborted();
    return { candles: null, degraded: true };
  }
};

/** Yahoo's listed daily bars carry the day's volume in whole hundreds, its quote row carries it exactly. */
const isSameDayVolume = (dayVolume: number, quoteVolume: number): boolean =>
  dayVolume === quoteVolume || dayVolume === Math.round(quoteVolume / 100) * 100;

/** How long a week without a proven repeat is not asked about again. */
const REPEATED_QUOTE_RECHECK_MS = 10 * 60 * 1000;
const REPEATED_QUOTE_CACHE_LIMIT = 1_024;
const repeatedQuoteCache = new Map<string, { expiresAt: number; isRepeated: boolean }>();

/**
 * Takes the volume off a weekly answer's quote row when Yahoo's week row already holds it.
 *
 * During a session the week row ends the day before and the quote row is today, so
 * `canonicalizePeriodCandles` adds the two (APP on 2026-08-25). Once Yahoo has put the day into the week
 * row it still sends the quote row, and the day counted twice: SPY's week of 2026-12-21 came to
 * 182,791,141 shares, while the week row alone was 154,793,600, the sum of its four days.
 *
 * Only Yahoo's own days tell the two apart. The volume goes when the week row is exactly the sum of the
 * days up to and including the quote's, none of them is missing, and the quote has that day's volume.
 * Without that proof (a day missing or without volume, another volume in the quote, a failed request) the
 * row stays as it is. A holiday before the quote's day looks like a missing day, so such a week stays too.
 * Prices are never read or changed: a row that makes the period impossible still gets it rebuilt.
 *
 * An open session is not asked about, so a running week costs no request. A proof holds as long as Yahoo
 * sends the same two volumes at the same quote time. The lake keeps the larger volume of a forming week, so
 * one later poll without its daily answer would otherwise store the doubled one again.
 */
const omitRepeatedQuoteVolume = async (
  symbol: string,
  candles: readonly Candle[],
  payload: unknown,
  timeZone: string,
  now: number,
  budgetMs: number,
  signal?: AbortSignal,
  validationOptions: ValidateCandleOptions = {},
): Promise<Candle[]> => {
  const unchanged = [...candles];
  const session = readRegularSessionWindow(payload);
  if (!session || (now >= session.start && now < session.end)) return unchanged;
  const quote = candles.find(({ time }) => time === readRegularMarketTime(payload));
  if (!quote) return unchanged;
  const dayOf = (time: number): number => exchangeDayStart(time, timeZone);
  const weekOf = (time: number): number => canonicalPeriodOpen(dayOf(time), '1w');
  const week = weekOf(quote.time);
  const settled = candles.filter((candle) => candle !== quote && weekOf(candle.time) === week);
  // On the quote's own day the merge keeps one row, and a smaller week cannot hold the quote.
  if (
    settled.length !== 1 ||
    dayOf(settled[0].time) === dayOf(quote.time) ||
    quote.volume <= 0 ||
    settled[0].volume < Math.floor(quote.volume / 100) * 100
  ) {
    return unchanged;
  }
  const withoutRepeat = (isRepeated: boolean): Candle[] =>
    isRepeated
      ? candles.map((candle) => (candle === quote ? { ...quote, volume: 0 } : candle))
      : unchanged;
  const cacheKey = [symbol, week, settled[0].volume, quote.time, quote.volume].join(':');
  const cached = repeatedQuoteCache.get(cacheKey);
  if (cached && cached.expiresAt > now) return withoutRepeat(cached.isRepeated);
  if (budgetMs <= 0) return unchanged;
  const timeoutMs = Math.min(budgetMs, FORMING_CANDLE_RECOVERY_TIMEOUT_MS);
  const deadline = AbortSignal.timeout(timeoutMs);
  try {
    const daily = await fetchYahooCandles(
      symbol,
      '1d',
      week - INTERVAL_MS['1w'],
      now,
      timeoutMs,
      signal ? AbortSignal.any([signal, deadline]) : deadline,
      validationOptions,
    );
    if (daily.degraded) return unchanged;
    const days = daily.candles.filter((candle) => weekOf(candle.time) === week);
    const lastDay = days.at(-1);
    // One traded day for each date from Monday to the quote's. Without all of them the sum proves nothing: a
    // missing Wednesday of Thursday's volume makes a week that ends on Wednesday look like one with Thursday.
    const hasEveryDay =
      days.length === (dayOf(quote.time) - week) / DAY_MS + 1 &&
      days.every((day, index) => dayOf(day.time) === week + index * DAY_MS && day.volume > 0);
    const isRepeated =
      hasEveryDay &&
      lastDay !== undefined &&
      isSameDayVolume(lastDay.volume, quote.volume) &&
      days.reduce((sum, day) => sum + day.volume, 0) === settled[0].volume;
    const oldest = repeatedQuoteCache.keys().next();
    if (repeatedQuoteCache.size >= REPEATED_QUOTE_CACHE_LIMIT && !oldest.done) {
      repeatedQuoteCache.delete(oldest.value);
    }
    repeatedQuoteCache.set(cacheKey, {
      expiresAt: isRepeated ? Infinity : now + REPEATED_QUOTE_RECHECK_MS,
      isRepeated,
    });
    return withoutRepeat(isRepeated);
  } catch {
    signal?.throwIfAborted();
    return unchanged;
  }
};

/**
 * The listing week of a stock whose first trade falls in a year-start partial week, when a 1wk
 * request from `period1` (epoch ms) gets Yahoo's Jan 1 grid for it.
 *
 * Yahoo grids a 1wk response from the later of `period1` and the first trade, and cuts that week
 * at Jan 1 (see `yahooPeriod1`). A first trade between Jan 1 and the day before the year's first
 * Monday anchors the whole response at Jan 1's weekday for every `period1` up to it, a Monday one
 * included (measured 2026-10-19): ABBV (first trade Wed 2013-01-02) got Tuesday rows through
 * 2026, ^DJI (1992-01-02) Wednesday rows, and so did GAU, MNTS, JANU and the other series the lake
 * first stored at a Jan 1 key. The Monday grid starts at that first Monday, and no 1wk request
 * returns the listing's days before it alone: ABBV's 2013-01-01 row is Wed 01-02..Mon 01-07,
 * whatever `period2` is.
 */
const readYearStartListingWeek = (
  payload: unknown,
  period1: number,
): { week: number; mondayGridStart: number } | null => {
  const firstTradeDate = toFiniteNumber(
    (payload as { chart?: { result?: { meta?: { firstTradeDate?: unknown } }[] } })?.chart
      ?.result?.[0]?.meta?.firstTradeDate,
  );
  if (firstTradeDate === undefined || period1 > firstTradeDate * 1000) return null;
  const firstTrade = new Date(firstTradeDate * 1000);
  const year = firstTrade.getUTCFullYear();
  const firstMonday = 1 + ((8 - new Date(Date.UTC(year, 0, 1)).getUTCDay()) % 7);
  if (firstTrade.getUTCMonth() !== 0 || firstTrade.getUTCDate() >= firstMonday) return null;
  return {
    week: newYorkPeriodKey(newYorkPeriodOf(firstTradeDate * 1000, '1w')),
    mondayGridStart: Date.UTC(year, 0, firstMonday),
  };
};

/**
 * Yahoo's `meta.firstTradeDate` in epoch milliseconds. Yahoo sends whole seconds, negative for a
 * listing older than 1970 (^GSPC: 1928). A range before the listing gets no meta at all.
 */
const readFirstTradeTime = (payload: unknown): number | undefined => {
  const seconds = toFiniteNumber(
    (payload as { chart?: { result?: { meta?: { firstTradeDate?: unknown } }[] } })?.chart
      ?.result?.[0]?.meta?.firstTradeDate,
  );
  return seconds !== undefined && Number.isSafeInteger(seconds * 1000) ? seconds * 1000 : undefined;
};

/**
 * The Yahoo interval behind each extended-hours interval. Hours and up re-bucket 30m bars: Yahoo's
 * own 60m grid restarts at every subsession (a half-hour 09:00 bar, then regular bars at :30), so
 * it can never hold TradingView's 09:00-10:00 bar, and its keys would sit beside SIP's.
 */
const YAHOO_EXTENDED_HOURS_SOURCE_INTERVALS: Partial<
  Record<Interval, '1m' | '5m' | '15m' | '30m'>
> = {
  '1m': '1m',
  '5m': '5m',
  '15m': '15m',
  '30m': '30m',
  '1h': '30m',
  '4h': '30m',
  '8h': '30m',
  '12h': '30m',
};

const readYahooTradingPeriods = (value: unknown): { start: number; end: number }[] =>
  (Array.isArray(value) ? value.flat(2) : []).flatMap((period: unknown) => {
    if (!period || typeof period !== 'object') return [];
    const start = toEpochMs((period as { start?: unknown }).start);
    const end = toEpochMs((period as { end?: unknown }).end);
    return start !== undefined && end !== undefined && end > start ? [{ start, end }] : [];
  });

/**
 * Binds `includePrePost` rows to their day's extended session and drops everything else.
 *
 * - The session is `extendedTradingSession`: 04:00 New York to four hours after the day's regular
 *   close, which Yahoo lists in `meta.tradingPeriods.regular` (early closes included). A day it
 *   does not list closes at 16:00.
 * - A row off its interval's grid is Yahoo's quote observation, not a bar: during pre- and
 *   post-market the payload ends with a flat, zero-volume row stamped at the wall clock
 *   (07:40:07). The regular path matches that row against `regularMarketTime`, but outside
 *   regular hours that clock is the previous close, and the flat zero-volume 16:00 row it would
 *   drop is the first post-market bar.
 * - Extended hours are a US listing's sessions, so a payload from any other exchange throws.
 */
export const bindYahooExtendedHoursCandles = (
  payload: unknown,
  candles: readonly Candle[],
  sourceIntervalMs: number,
): SessionBoundCandle[] => {
  const meta = (payload as { chart?: { result?: { meta?: unknown }[] } } | null)?.chart?.result?.[0]
    ?.meta as Record<string, unknown> | undefined;
  if (candles.length === 0) return [];
  if (meta?.exchangeTimezoneName !== NEW_YORK_TIME_ZONE) {
    throw new Error('Extended trading hours are served for New York listings only.');
  }
  const tradingPeriods = meta.tradingPeriods;
  const regularPeriods =
    tradingPeriods && typeof tradingPeriods === 'object' && !Array.isArray(tradingPeriods)
      ? (tradingPeriods as { regular?: unknown }).regular
      : tradingPeriods;
  const regularCloseByDate = new Map(
    readYahooTradingPeriods(regularPeriods).map(({ start, end }) => [formatNewYorkDate(start), end]),
  );
  const sessionsByDate = new Map<string, Omit<AlpacaTradingSession, 'date'>>();

  return candles.flatMap<SessionBoundCandle>((candle) => {
    const day = formatNewYorkDate(candle.time);
    let session = sessionsByDate.get(day);
    if (!session) {
      const date = parseCalendarDate(day)!;
      session = extendedTradingSession(
        date,
        regularCloseByDate.get(day) ??
          newYorkDateTimeToEpoch(date, POST_MARKET_CLOSE_CLOCK) - POST_MARKET_LENGTH_MS,
      );
      sessionsByDate.set(day, session);
    }
    if (
      candle.time < session.openTime ||
      candle.time >= session.closeTime ||
      (candle.time - session.openTime) % sourceIntervalMs !== 0
    ) {
      return [];
    }
    return [{ candle, openTime: session.openTime, closeTime: session.closeTime }];
  });
};

/**
 * Extended-hours candles from Yahoo: the forming tail before SIP settles it, and the whole series
 * for a key Alpaca does not serve. Every pre- and post-market bar Yahoo sends has volume 0.
 */
const fetchYahooExtendedHoursCandles = async (
  symbol: string,
  interval: Interval,
  startTime: number,
  endTime: number,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<StockCandleFetchResult> => {
  signal?.throwIfAborted();
  const sourceInterval = YAHOO_EXTENDED_HOURS_SOURCE_INTERVALS[interval];
  if (!sourceInterval) {
    throw new Error(`Unsupported extended-hours interval: ${interval}.`);
  }
  const now = Date.now();
  const sourceEnd = Math.min(endTime + INTERVAL_MS[interval], now);
  // Retention follows the source feed: 1h-12h read 30m bars, which Yahoo keeps for 60 days.
  const start = clampYahooStart(sourceInterval, startTime, sourceEnd, now);
  if (start >= sourceEnd) {
    return {
      candles: [],
      provider: 'yahoo',
      providers: ['yahoo'],
      coverageStart: endTime,
      coverageEnd: endTime,
      degraded: false,
    };
  }
  const requestChart = (yahooSymbol: string): Promise<unknown> => {
    const url = new URL(`${YAHOO_CHART_BASE}/${encodeURIComponent(yahooSymbol)}`);
    url.searchParams.set('period1', String(yahooPeriod1(sourceInterval, start)));
    url.searchParams.set('period2', String(Math.ceil(sourceEnd / 1000)));
    url.searchParams.set('interval', sourceInterval);
    url.searchParams.set('includePrePost', 'true');
    return fetchJson(url, timeoutMs, {}, true, signal);
  };

  let payload = await requestChart(yahooResolvedSpellings.get(symbol) ?? symbol);
  const alternative = yahooResolvedSpellings.has(symbol) ? null : yahooDotSuffixAlternative(symbol);
  if (alternative && isYahooSymbolNotFound(payload)) {
    const alternativePayload = await requestChart(alternative);
    if (!isYahooSymbolNotFound(alternativePayload)) {
      yahooResolvedSpellings.set(symbol, alternative);
      payload = alternativePayload;
    }
  }

  const candles = aggregateSessionBoundCandles(
    bindYahooExtendedHoursCandles(
      payload,
      parseYahooCandles(payload, symbol),
      INTERVAL_MS[sourceInterval],
    ),
    INTERVAL_MS[interval],
  )
    .map(({ candle }) => candle)
    // From the clamped `start`, not `startTime`: Yahoo answers from the source bar holding
    // `period1`, so a bucket keyed before `start` holds only its last source bars.
    .filter((candle) => candle.time >= start && candle.time <= endTime)
    .map((candle): SourcedCandle => ({ ...candle, sourceProvider: 'yahoo' }));
  return {
    candles,
    provider: 'yahoo',
    providers: ['yahoo'],
    coverageStart: start,
    coverageEnd: endTime,
    degraded: false,
  };
};

/** The splits a Yahoo chart answer records for its range. */
const readYahooSplits = (payload: unknown): YahooSplit[] => {
  const events = (
    payload as { chart?: { result?: { events?: { splits?: Record<string, unknown> } }[] } } | null
  )?.chart?.result?.[0]?.events;
  return Object.values(events?.splits ?? {}).flatMap((split) => {
    const { date, numerator, denominator } = split as Record<string, unknown>;
    const time = toEpochMs(date);
    const factor = Math.log(Number(numerator) / Number(denominator));
    return time !== undefined && Number.isFinite(factor) ? [{ time, factor }] : [];
  });
};

const fetchYahooCandles = async (
  symbol: string,
  interval: Interval,
  startTime: number,
  endTime: number,
  timeoutMs: number,
  signal?: AbortSignal,
  validationOptions: ValidateCandleOptions = {},
  tradingHours: TradingHours = 'regular',
): Promise<StockCandleFetchResult> => {
  if (tradingHours === 'extended') {
    return fetchYahooExtendedHoursCandles(symbol, interval, startTime, endTime, timeoutMs, signal);
  }
  signal?.throwIfAborted();
  const startedAt = performance.now();
  const sourceInterval = yahooSourceInterval(symbol, interval, tradingHours);
  const yahooInterval = DIRECT_YAHOO_INTERVALS[sourceInterval];
  if (!yahooInterval) {
    throw new Error(`Unsupported stock interval: ${interval}.`);
  }

  const now = Date.now();
  const completionLookaheadMs =
    AGGREGATED_INTERVAL_MS[interval] !== undefined
      ? INTERVAL_MS[interval] + INTERVAL_MS['1h']
      : INTERVAL_MS[interval];
  const sourceEnd = Math.min(endTime + completionLookaheadMs, now);
  const start = clampYahooStart(sourceInterval, startTime, sourceEnd, now);
  // The whole window predates Yahoo's retention for this interval — nothing
  // to serve, and asking anyway earns a 422. Callers treat [] as "exhausted".
  if (start >= sourceEnd) {
    return {
      candles: [],
      provider: 'yahoo',
      providers: ['yahoo'],
      coverageStart: endTime,
      coverageEnd: endTime,
      degraded: false,
    };
  }
  const period1 = yahooPeriod1(interval, start);
  const requestChart = (yahooSymbol: string, chartPeriod1 = period1): Promise<unknown> => {
    const url = new URL(`${YAHOO_CHART_BASE}/${encodeURIComponent(yahooSymbol)}`);
    url.searchParams.set('period1', String(chartPeriod1));
    url.searchParams.set('period2', String(Math.ceil(sourceEnd / 1000)));
    url.searchParams.set('interval', yahooInterval);
    url.searchParams.set('events', 'div,splits');
    url.searchParams.set('includePrePost', 'false');
    return fetchJson(url, timeoutMs, {}, true, signal);
  };

  let yahooSymbol = yahooResolvedSpellings.get(symbol) ?? symbol;
  let payload = await requestChart(yahooSymbol);
  const alternative = yahooSymbol === symbol ? yahooDotSuffixAlternative(symbol) : null;
  if (alternative && isYahooSymbolNotFound(payload)) {
    const alternativePayload = await requestChart(alternative);
    if (!isYahooSymbolNotFound(alternativePayload)) {
      yahooResolvedSpellings.set(symbol, alternative);
      yahooSymbol = alternative;
      payload = alternativePayload;
    }
  }
  // Every row of a year-start listing's response is on the Jan 1 grid. The weeks from the year's
  // first Monday come from a second request that starts there, and the listing week from its
  // daily bars keyed at its New York Monday, which is how Yahoo keys any other listing week (DHY's
  // 1998-07-27 row is its Wed..Fri days). A failed request fails the fetch: the anchored rows are
  // never the fallback.
  const listing = interval === '1w' ? readYearStartListingWeek(payload, period1 * 1000) : null;
  const gridPayload = !listing
    ? payload
    : listing.mondayGridStart < sourceEnd
      ? await requestChart(yahooSymbol, listing.mondayGridStart / 1000)
      : null;
  const listingDaily =
    listing && listing.week >= start && listing.week <= endTime
      ? await fetchYahooCandles(
          symbol,
          '1d',
          listing.week,
          listing.mondayGridStart - 1,
          timeoutMs,
          signal,
          validationOptions,
        )
      : null;
  const candles = [
    ...(listingDaily?.candles ?? []).map(({ time, open, high, low, close, volume }) => ({
      time,
      open,
      high,
      low,
      close,
      volume,
    })),
    ...(gridPayload === null ? [] : parseYahooCandles(gridPayload, symbol, sourceInterval)).filter(
      (candle) =>
        candle.time >= start &&
        // Yahoo can stamp the live weekly/monthly partition a few seconds after
        // the request's frozen period2. Keep provider-returned calendar rows long
        // enough to merge them; the canonical period key is still range-checked
        // against endTime below, so a later period cannot leak into the result.
        (interval === '1w' || interval === '1M' || candle.time <= sourceEnd),
    ),
  ];
  const aggregationIntervalMs = AGGREGATED_INTERVAL_MS[interval];
  const firstResult = (
    payload as {
      chart?: { result?: { meta?: { exchangeTimezoneName?: unknown } }[] };
    }
  )?.chart?.result?.[0];
  const gridTimestamps = (gridPayload as { chart?: { result?: { timestamp?: unknown }[] } } | null)
    ?.chart?.result?.[0]?.timestamp;
  const timestamps = [
    ...(Array.isArray(gridTimestamps) ? gridTimestamps : []),
    ...(listing && listingDaily ? [listing.week / 1000] : []),
  ];
  const exchangeTimeZone = resolveExchangeTimeZone(firstResult?.meta?.exchangeTimezoneName);
  // What a forming period's extra request may take: the settled-period SIP rebuild keeps its minimum.
  const rebuildBudgetMs = (): number =>
    Math.floor(
      timeoutMs -
        (performance.now() - startedAt) -
        SETTLED_PERIOD_REBUILD_MARGIN_MS -
        SETTLED_PERIOD_REBUILD_MIN_MS,
    );
  const periodRecovery =
    interval === '1w' || interval === '1M'
      ? await recoverFormingPeriodCandles(
          symbol,
          interval,
          candles,
          payload,
          exchangeTimeZone,
          startTime,
          endTime,
          timeoutMs,
          now,
          rebuildBudgetMs(),
          signal,
          validationOptions,
        )
      : null;
  const periodCandles =
    periodRecovery?.candles ??
    (interval === '1w' && periodRecovery === null
      ? await omitRepeatedQuoteVolume(
          symbol,
          candles,
          payload,
          exchangeTimeZone,
          now,
          rebuildBudgetMs(),
          signal,
          validationOptions,
        )
      : candles);
  const barOpenClocks = findBarOpenClocks(symbol, interval);
  // 1w/1M cannot use the fixed-width aggregator (a week is not floor(t/7d) and
  // a month is not a fixed width), and passing them through untouched is what
  // let Yahoo's live `regularMarketTime` row become a new primary key on every
  // poll. They get calendar-aware canonicalization instead.
  const canonicalCandles = aggregationIntervalMs
    ? aggregateCandles(candles, aggregationIntervalMs)
    : interval === '1w' || interval === '1M'
      ? canonicalizePeriodCandles(
          periodCandles,
          interval,
          timestamps
            .filter((time): time is number => typeof time === 'number')
            .map((time) => time * 1000),
          exchangeTimeZone,
        )
      : barOpenClocks
        ? aggregateBarsFromOpens(candles, barOpenClocks, INTERVAL_MS[interval])
        : candles;
  // Yahoo can return a null or impossible running-session row. Recover from its
  // minute candles before downstream validation can leave yesterday as the tail.
  const dailyRecovery =
    interval === '1d'
      ? await recoverFormingDailyCandle(
          yahooSymbol,
          canonicalCandles,
          payload,
          exchangeTimeZone,
          startTime,
          endTime,
          timeoutMs,
          now,
          signal,
          validationOptions,
        )
      : null;
  const recoveredSessionStart = dailyRecovery
    ? readRegularSessionWindow(payload)?.start
    : undefined;
  const recoveredCandles = dailyRecovery
    ? [
        ...canonicalCandles.filter((candle) => candle.time !== recoveredSessionStart),
        ...(dailyRecovery.candle ? [dailyRecovery.candle] : []),
      ]
    : canonicalCandles;
  const rangeCandles = recoveredCandles
    // From the clamped `start`, not `startTime`: a 4h to 12h bucket keyed before it can lack its first
    // hours.
    .filter((candle) => candle.time >= start && candle.time <= endTime)
    .map((candle): SourcedCandle => ({ ...candle, sourceProvider: 'yahoo' }));
  // Settled weeks and months of a US stock follow the lake's SIP daily bars, not Yahoo's.
  const sipRebuild =
    interval === '1w' || interval === '1M'
      ? await rebuildSettledPeriodsFromSip(
          symbol,
          interval,
          rangeCandles,
          exchangeTimeZone,
          now,
          Math.floor(
            timeoutMs - (performance.now() - startedAt) - SETTLED_PERIOD_REBUILD_MARGIN_MS,
          ),
          signal,
          validationOptions,
        )
      : null;
  const firstTradeTime = interval === '1d' ? readFirstTradeTime(payload) : undefined;
  return {
    candles: sipRebuild?.candles ?? rangeCandles,
    provider: 'yahoo',
    providers: ['yahoo'],
    coverageStart: start,
    coverageEnd: endTime,
    ...(interval === '1d'
      ? {
          listedTimes: timestamps
            .filter((time): time is number => typeof time === 'number')
            .map((time) => time * 1000),
          splits: readYahooSplits(payload),
        }
      : {}),
    ...(firstTradeTime === undefined ? {} : { firstTradeTime }),
    degraded:
      (dailyRecovery?.degraded ?? periodRecovery?.degraded ?? false) ||
      (listingDaily?.degraded ?? false) ||
      (sipRebuild?.degraded ?? false),
  };
};

/**
 * Whole-candle lifecycle merge for persistence. Yahoo owns forming bars. A SIP
 * bar can replace a Yahoo bar only after the full candle is settled; fields are
 * never spliced between providers.
 */
export const mergeStockCandleSources = (
  yahooCandles: readonly Candle[],
  alpacaCandles: readonly Candle[],
  interval: Interval,
  now = Date.now(),
  settlementEnds?: ReadonlyMap<number, number>,
): SourcedCandle[] => {
  const merged = new Map<number, SourcedCandle>(
    yahooCandles.map((candle) => [candle.time, { ...candle, sourceProvider: 'yahoo' as const }]),
  );
  for (const candle of alpacaCandles) {
    if (isAlpacaCandleSettled(candle, interval, now, settlementEnds?.get(candle.time))) {
      merged.set(candle.time, { ...candle, sourceProvider: 'alpaca_sip' });
    }
  }
  return Array.from(merged.values()).sort((left, right) => left.time - right.time);
};

/**
 * Fetches the best persistence candidate for a range that may cross the SIP
 * delay boundary. Fully settled windows prefer Alpaca. Live windows fetch Yahoo
 * and opportunistically replace only settled whole bars with consolidated SIP.
 */
export const fetchStockCandlesForPersistence = async (
  symbol: string,
  interval: Interval,
  startTime: number,
  endTime: number,
  limit: number,
  timeoutMs: number,
  signal?: AbortSignal,
  validationOptions: ValidateCandleOptions = {},
  tradingHours: TradingHours = 'regular',
): Promise<StockCandleFetchResult> => {
  signal?.throwIfAborted();
  const alpacaAvailable = hasAlpacaIntradayAccess(symbol, interval);
  const now = Date.now();
  if (!alpacaAvailable || isAlpacaSipRangeComplete(interval, endTime, now)) {
    return fetchStockCandlesWithProvider(
      symbol,
      interval,
      startTime,
      endTime,
      limit,
      timeoutMs,
      signal,
      validationOptions,
      tradingHours,
    );
  }

  const yahooPromise = fetchYahooCandles(
    symbol,
    interval,
    startTime,
    endTime,
    timeoutMs,
    signal,
    validationOptions,
    tradingHours,
  );
  // Yahoo answers the whole window, and its extended rows carry volume 0 before and after the
  // regular session. SIP covers the same window there, so no settled key is stored from Yahoo
  // just because it lies past SIP's newest `limit` buckets.
  const sipLimit =
    tradingHours === 'extended'
      ? Math.max(limit, Math.ceil((endTime - startTime) / INTERVAL_MS[interval]) + 1)
      : limit;
  const alpacaPromise =
    startTime < now - ALPACA_SIP_DELAY_MS
      ? fetchSipCandles(
          symbol,
          interval,
          startTime,
          endTime,
          sipLimit,
          timeoutMs,
          signal,
          tradingHours,
        )
      : Promise.resolve(null);
  const [yahooState, alpacaState] = await Promise.allSettled([yahooPromise, alpacaPromise]);

  const yahooResult = yahooState.status === 'fulfilled' ? yahooState.value : null;
  const alpacaResult = alpacaState.status === 'fulfilled' ? alpacaState.value : null;
  // The shared live deadline may stop a slow SIP leg after Yahoo already
  // completed. Preserve that complete Yahoo fallback; the gap-fill caller
  // separately enforces its client-abort signal before persistence.
  if (!yahooResult && !alpacaResult) {
    signal?.throwIfAborted();
    throw yahooState.status === 'rejected'
      ? yahooState.reason
      : alpacaState.status === 'rejected'
        ? alpacaState.reason
        : new Error('No stock candle provider was available.');
  }
  const providerLegRejected = yahooState.status === 'rejected' || alpacaState.status === 'rejected';
  if (!yahooResult) {
    // Settled SIP daily rows pass unchecked here; the upsert keeps any row a check clamped.
    return {
      ...alpacaResult!,
      ...(interval === '1d' ? { candles: markUnproven(alpacaResult?.candles ?? []) } : {}),
      degraded: alpacaResult!.degraded || providerLegRejected,
    };
  }
  if (!alpacaResult || (alpacaResult.candles.length === 0 && !alpacaResult.contested)) {
    return {
      ...yahooResult,
      degraded: yahooResult.degraded || providerLegRejected,
    };
  }
  let verified: VerifiedSipDailyWindow | null = null;
  if (interval === '1d') {
    try {
      verified = await verifySipDailyWindow(
        symbol,
        startTime,
        true,
        alpacaResult,
        yahooResult.candles,
        timeoutMs,
        signal,
      );
    } catch {
      // The shared live deadline stopped a check after Yahoo completed, or the sessions the basis
      // check needs could not be read. Keep Yahoo's rows, forming bar included; the settled SIP
      // rows wait for a poll that can check them.
      return { ...yahooResult, degraded: true };
    }
  }

  return {
    candles: mergeStockCandleSources(
      yahooResult.candles,
      verified?.candles ?? alpacaResult.candles,
      interval,
      now,
      alpacaResult.settlementEnds,
    ),
    provider: 'yahoo',
    providers: ['yahoo', 'alpaca'],
    coverageStart: yahooResult.coverageStart,
    coverageEnd: yahooResult.coverageEnd,
    ...(yahooResult.listedTimes ? { listedTimes: yahooResult.listedTimes } : {}),
    ...(yahooResult.firstTradeTime === undefined
      ? {}
      : { firstTradeTime: yahooResult.firstTradeTime }),
    degraded:
      yahooResult.degraded ||
      alpacaResult.degraded ||
      providerLegRejected ||
      (verified?.degraded ?? false),
    ...(verified ? { disputes: verified.disputes, refusedSipTimes: verified.refusedSipTimes } : {}),
    ...(alpacaResult.contested ? { contested: alpacaResult.contested } : {}),
  };
};

// ---------------------------------------------------------------------------

/**
 * Fetches candles for [startTime, endTime] from the best available upstream and
 * reports the provider and wall-clock range that actually supplied the result.
 * Alpaca serves US intraday when credentials exist; Yahoo covers everything
 * else. Canonical exhausted/no-data responses return an empty candle array;
 * transport errors and malformed nonempty payloads throw.
 */
export const fetchStockCandlesWithProvider = async (
  symbol: string,
  interval: Interval,
  startTime: number,
  endTime: number,
  limit: number,
  timeoutMs: number,
  signal?: AbortSignal,
  validationOptions: ValidateCandleOptions = {},
  tradingHours: TradingHours = 'regular',
): Promise<StockCandleFetchResult> => {
  signal?.throwIfAborted();
  const safeLimit = Math.max(1, Math.min(10_000, Math.floor(limit)));
  let alpacaError: unknown;
  let emptyAlpacaResult: StockCandleFetchResult | null = null;
  // A settled daily SIP row is checked against Yahoo. Ask for it alongside SIP; the fallback
  // below reuses the same answer instead of asking twice.
  let yahooReference: Promise<StockCandleFetchResult> | null = null;
  if (
    supportsAlpacaIntradayHistory(symbol, interval) &&
    isAlpacaSipRangeComplete(interval, endTime)
  ) {
    if (interval === '1d') {
      yahooReference = fetchYahooCandles(
        symbol,
        interval,
        startTime,
        endTime,
        timeoutMs,
        signal,
        validationOptions,
      );
      // Awaited below on every path that uses it; this only marks an abandoned one as handled.
      yahooReference.catch(() => undefined);
    }
    try {
      const alpacaResult = await fetchSipCandles(
        symbol,
        interval,
        startTime,
        endTime,
        limit,
        timeoutMs,
        signal,
        tradingHours,
      );
      if (alpacaResult !== null && (alpacaResult.candles.length > 0 || alpacaResult.contested)) {
        if (!yahooReference) return alpacaResult;
        let yahooResult: StockCandleFetchResult;
        let verified: VerifiedSipDailyWindow;
        try {
          yahooResult = await yahooReference;
          verified = await verifySipDailyWindow(
            symbol,
            startTime,
            false,
            alpacaResult,
            yahooResult.candles,
            timeoutMs,
            signal,
          );
        } catch {
          signal?.throwIfAborted();
          // The settled rows still serve, unchecked; the upsert keeps any row a check clamped.
          return {
            ...alpacaResult,
            candles: markUnproven(alpacaResult.candles),
            degraded: true,
          };
        }
        const withPrefix =
          startTime < ALPACA_DAILY_CANONICAL_HISTORY_START_MS &&
          alpacaResult.candles.length < safeLimit;
        const firstTrade =
          yahooResult.firstTradeTime === undefined
            ? {}
            : { firstTradeTime: yahooResult.firstTradeTime };
        const yahooOnlyDays = withPrefix
          ? []
          : selectYahooOnlyDays(alpacaResult.candles, yahooResult.candles, verified.yahooFrom);
        const besideSip = yahooOnlyDays.length === 0 ? {} : { yahooOnlyDays };
        // A session that failed a check keeps Yahoo's whole row, as it does in the live merge.
        const yahooRows = withPrefix
          ? yahooResult.candles
          : yahooResult.candles.filter((candle) => verified.withheld.has(candle.time));
        if (yahooRows.length === 0) {
          // Yahoo answered the range before SIP's history with no rows, so that prefix is covered
          // and empty. Reporting SIP's coverage alone left every daily history window across SIP's
          // start incomplete for a symbol Yahoo serves nothing for there (327 stuck walks,
          // 2026-11-15).
          return {
            candles: verified.candles,
            provider: alpacaResult.provider,
            providers: withPrefix ? ['yahoo', 'alpaca'] : alpacaResult.providers,
            coverageStart: withPrefix
              ? Math.min(yahooResult.coverageStart, alpacaResult.coverageStart)
              : alpacaResult.coverageStart,
            coverageEnd: withPrefix
              ? Math.max(yahooResult.coverageEnd, alpacaResult.coverageEnd)
              : alpacaResult.coverageEnd,
            degraded: alpacaResult.degraded || verified.degraded,
            disputes: verified.disputes,
            refusedSipTimes: verified.refusedSipTimes,
            referenceCandles: yahooResult.candles,
            ...besideSip,
            ...firstTrade,
          };
        }
        const merged = mergeStockCandleSources(
          yahooRows,
          verified.candles,
          interval,
          Date.now(),
          alpacaResult.settlementEnds,
        );
        const candles = merged.slice(-safeLimit);
        return {
          candles,
          provider: 'alpaca',
          providers: ['yahoo', 'alpaca'],
          coverageStart: !withPrefix
            ? alpacaResult.coverageStart
            : merged.length > safeLimit && candles.length > 0
              ? candles[0].time
              : Math.min(yahooResult.coverageStart, alpacaResult.coverageStart),
          coverageEnd: withPrefix
            ? Math.max(yahooResult.coverageEnd, alpacaResult.coverageEnd)
            : alpacaResult.coverageEnd,
          degraded: yahooResult.degraded || alpacaResult.degraded || verified.degraded,
          disputes: verified.disputes,
          refusedSipTimes: verified.refusedSipTimes,
          referenceCandles: yahooResult.candles,
          ...besideSip,
          ...firstTrade,
        };
      }
      emptyAlpacaResult = alpacaResult;
    } catch (error) {
      signal?.throwIfAborted();
      alpacaError = error;
      // Yahoo remains the credential-free fallback for temporary Alpaca failures.
    }
  }

  signal?.throwIfAborted();
  const yahooResult = await (yahooReference ??
    fetchYahooCandles(
      symbol,
      interval,
      startTime,
      endTime,
      timeoutMs,
      signal,
      validationOptions,
      tradingHours,
    ));
  if (yahooResult.candles.length === 0) {
    const yahooCoverage = yahooResult.coverageEnd - yahooResult.coverageStart;
    if (alpacaError !== undefined) {
      if (yahooCoverage <= 0) throw alpacaError;
      return { ...yahooResult, degraded: true };
    }
    if (emptyAlpacaResult !== null) {
      const alpacaCoverage = emptyAlpacaResult.coverageEnd - emptyAlpacaResult.coverageStart;
      if (alpacaCoverage >= yahooCoverage) return emptyAlpacaResult;
    }
  }
  return {
    ...yahooResult,
    degraded:
      yahooResult.degraded || (emptyAlpacaResult?.degraded ?? false) || alpacaError !== undefined,
  };
};

/** Compatibility wrapper for request paths that only consume candle rows. */
export const fetchStockCandles = async (
  symbol: string,
  interval: Interval,
  startTime: number,
  endTime: number,
  limit: number,
  timeoutMs: number,
  signal?: AbortSignal,
  validationOptions: ValidateCandleOptions = {},
): Promise<Candle[]> =>
  (
    await fetchStockCandlesWithProvider(
      symbol,
      interval,
      startTime,
      endTime,
      limit,
      timeoutMs,
      signal,
      validationOptions,
    )
  ).candles.map(
    ({
      sourceProvider: _source,
      isUnproven: _isUnproven,
      isDisputed: _isDisputed,
      yahooClose: _yahooClose,
      listing: _listing,
      ...candle
    }) => candle,
  );
