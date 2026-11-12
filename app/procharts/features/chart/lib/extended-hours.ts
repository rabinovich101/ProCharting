import {
  effectiveTradingHours,
  isUsListingTicker,
  type TradingHours,
} from '@/lib/trading-hours';

import type { MarketSession } from '../components/market-session';
import type { Candle } from '../types/market';
import { getSymbolSessionOpenMinutes, getSymbolVenue, stripExchangePrefix } from './symbol-venue';
import { getTimeZoneOffsetMinutes } from './timezones';

/** What names a pane's series: its symbol, its timeframe and the session it reads. */
export interface PaneSeries {
  symbol: string;
  timeframe: string;
  tradingHours?: TradingHours;
}

/** Whether the symbol has extended hours at all: a US stock listing. */
export const symbolHasExtendedTradingHours = (symbol: string): boolean =>
  getSymbolVenue(symbol) === 'stocks' && isUsListingTicker(stripExchangePrefix(symbol).toUpperCase());

/**
 * The session a pane's bars come from. Extended only for a US stock on an intraday timeframe; a
 * crypto, index or daily pane reads regular bars whatever the pane asked for, so switching
 * sessions never reloads it.
 */
export const getEffectiveTradingHours = ({
  symbol,
  timeframe,
  tradingHours = 'regular',
}: PaneSeries): TradingHours =>
  getSymbolVenue(symbol) === 'stocks'
    ? effectiveTradingHours(tradingHours, stripExchangePrefix(symbol).toUpperCase(), timeframe)
    : 'regular';

/** Whether the pane could show extended hours at all: a US stock on an intraday timeframe. */
export const paneCanShowExtendedHours = ({ symbol, timeframe }: PaneSeries): boolean =>
  getEffectiveTradingHours({ symbol, timeframe, tradingHours: 'extended' }) === 'extended';

const NEW_YORK = 'America/New_York';
const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;
const PRE_MARKET_OPEN_MINUTES = 4 * 60;
const REGULAR_OPEN_MINUTES = 9 * 60 + 30;
const REGULAR_CLOSE_MINUTES = 16 * 60;
const EARLY_CLOSE_MINUTES = 13 * 60;
const POST_MARKET_LENGTH_MINUTES = 4 * 60;

/**
 * NYSE's 13:00 closes: July 3 and December 24 when they fall Monday to Thursday, and the day
 * after Thanksgiving (the fourth Thursday of November). These rules give NYSE's published early
 * closes for 2019-2028 exactly (2027's December 24 is a holiday, so it has none). The post-market
 * session ends at 17:00 on those days.
 */
const isEarlyCloseDay = (year: number, month: number, day: number): boolean => {
  const weekday = new Date(Date.UTC(year, month - 1, day)).getUTCDay();
  if ((month === 7 && day === 3) || (month === 12 && day === 24)) {
    return weekday >= 1 && weekday <= 4;
  }
  if (month !== 11 || weekday !== 5) return false;
  const firstWeekday = new Date(Date.UTC(year, 10, 1)).getUTCDay();
  const thanksgiving = 1 + ((4 - firstWeekday + 7) % 7) + 21;
  return day === thanksgiving + 1;
};

/**
 * New York's offset from UTC for the UTC day `time` falls in, read once per day at 12:00 UTC.
 * US clocks change at 02:00 on a Sunday, when no session runs, so the offset holds for every bar
 * of a trading day, including a winter post-market bar after 00:00 UTC (its UTC day is a
 * Tuesday-Saturday, which no change starts on). One lookup per day keeps time-zone work out of
 * the per-bar paths: the band painter classes every visible bar on every frame.
 */
const newYorkOffsetByUtcDay = new Map<number, number>();
const getNewYorkOffsetMs = (time: number): number => {
  const utcDay = Math.floor(time / DAY_MS);
  let offset = newYorkOffsetByUtcDay.get(utcDay);
  if (offset === undefined) {
    offset = getTimeZoneOffsetMinutes(NEW_YORK, utcDay * DAY_MS + 12 * HOUR_MS) * MINUTE_MS;
    newYorkOffsetByUtcDay.set(utcDay, offset);
  }
  return offset;
};

const regularCloseByNewYorkDay = new Map<number, number>();
const getRegularCloseMinutes = (newYorkDay: number): number => {
  let close = regularCloseByNewYorkDay.get(newYorkDay);
  if (close === undefined) {
    const date = new Date(newYorkDay * DAY_MS);
    close = isEarlyCloseDay(date.getUTCFullYear(), date.getUTCMonth() + 1, date.getUTCDate())
      ? EARLY_CLOSE_MINUTES
      : REGULAR_CLOSE_MINUTES;
    regularCloseByNewYorkDay.set(newYorkDay, close);
  }
  return close;
};

/** A moment's New York day: its midnight, the minutes since, and that day's regular close. */
const getNewYorkClock = (time: number) => {
  const offset = getNewYorkOffsetMs(time);
  const newYorkDay = Math.floor((time + offset) / DAY_MS);
  return {
    dayStart: newYorkDay * DAY_MS - offset,
    minutes: Math.floor((time + offset - newYorkDay * DAY_MS) / MINUTE_MS),
    closeMinutes: getRegularCloseMinutes(newYorkDay),
  };
};

/**
 * The session a US stock bar belongs to, by its open in New York time: pre-market from 04:00,
 * regular from 09:30, post-market from the close for four hours. TradingView classes a bar the
 * same way, so the 09:00 hourly bar, which runs to 10:00, is pre-market.
 */
export const getUsEquityMarketSession = (time: number): MarketSession => {
  const { minutes, closeMinutes } = getNewYorkClock(time);
  if (minutes < PRE_MARKET_OPEN_MINUTES) return 'closed';
  if (minutes < REGULAR_OPEN_MINUTES) return 'pre';
  if (minutes < closeMinutes) return 'regular';
  if (minutes < closeMinutes + POST_MARKET_LENGTH_MINUTES) return 'post';
  return 'closed';
};

/**
 * Whether a bar lies wholly inside the regular session: it opens at 09:30 or later and ends by
 * the close. The 12:00 8h bar opens in the regular session but carries post-market prints until
 * 20:00, so it is not one.
 */
export const isRegularSessionBar = (openTime: number, intervalMs: number): boolean => {
  const { dayStart, minutes, closeMinutes } = getNewYorkClock(openTime);
  return (
    minutes >= REGULAR_OPEN_MINUTES &&
    minutes < closeMinutes &&
    openTime + intervalMs <= dayStart + closeMinutes * MINUTE_MS
  );
};

/**
 * Minutes after New York midnight when a pane's session opens, which is where its hourly bars
 * start: 04:00 for extended hours, the venue's regular open otherwise.
 */
export const getPaneSessionOpenMinutes = (pane: PaneSeries): number | undefined =>
  getEffectiveTradingHours(pane) === 'extended'
    ? PRE_MARKET_OPEN_MINUTES
    : getSymbolSessionOpenMinutes(pane.symbol);

/**
 * The previous regular-session close of an extended-hours series, for its previous-close line and
 * last-day change, or null when its bars do not hold it. It is the close of the bar that ends at
 * the regular close on the latest New York date before the anchor bar's, or of the last regular
 * bar before that close when the closing minutes had no trades. A post-market print never stands
 * in for it, and neither does a bar that spans the close (8h's 12:00, a 4h or 12h bar after an
 * early close), whose close is a later price.
 */
export const getPreviousRegularSessionClose = (
  candles: readonly Candle[],
  anchorIndex: number,
  intervalMs: number,
): number | null => {
  const anchor = candles[anchorIndex];
  if (!anchor) return null;
  const anchorDayStart = getNewYorkClock(anchor.time).dayStart;
  let index = anchorIndex - 1;
  while (index >= 0 && (candles[index]?.time ?? Number.NEGATIVE_INFINITY) >= anchorDayStart) {
    index -= 1;
  }
  const previousDayBar = candles[index];
  if (!previousDayBar) return null;

  const { dayStart, closeMinutes } = getNewYorkClock(previousDayBar.time);
  const regularClose = dayStart + closeMinutes * MINUTE_MS;
  for (; index >= 0; index -= 1) {
    const candle = candles[index];
    if (!candle || candle.time < dayStart) return null;
    // The bar's own end, not one capped at the session close: capped, the 12:00 8h bar would
    // seem to end there.
    const end = candle.time + intervalMs;
    if (end === regularClose) return candle.close;
    if (end < regularClose && getUsEquityMarketSession(candle.time) === 'regular') return candle.close;
  }
  return null;
};

/**
 * When an extended-hours bar closes: its interval's end, or the extended session's close (20:00,
 * 17:00 on an early-close day) when that comes first. The 16:00 12h bar closes at 20:00, not at
 * 04:00 the next day.
 */
export const getExtendedHoursCandleCloseTime = (openTime: number, intervalMs: number): number => {
  const { dayStart, closeMinutes } = getNewYorkClock(openTime);
  const sessionClose = dayStart + (closeMinutes + POST_MARKET_LENGTH_MINUTES) * MINUTE_MS;
  return Math.min(openTime + intervalMs, Math.max(openTime, sessionClose));
};
