import {
  effectiveTradingHours,
  isUsListingTicker,
  type TradingHours,
} from '@/lib/trading-hours';

import type { MarketSession } from '../components/market-session';
import type { Candle } from '../types/market';
import { getSymbolSessionOpenMinutes, getSymbolVenue, stripExchangePrefix } from './symbol-venue';
import { getZonedParts } from './timezones';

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

const regularCloseMinutes = (year: number, month: number, day: number): number =>
  isEarlyCloseDay(year, month, day) ? EARLY_CLOSE_MINUTES : REGULAR_CLOSE_MINUTES;

const classifyUsEquityBar = (time: number): MarketSession => {
  const { year, month, day, hour, minute } = getZonedParts(time, NEW_YORK);
  const minutes = hour * 60 + minute;
  const close = regularCloseMinutes(year, month, day);
  if (minutes < PRE_MARKET_OPEN_MINUTES) return 'closed';
  if (minutes < REGULAR_OPEN_MINUTES) return 'pre';
  if (minutes < close) return 'regular';
  if (minutes < close + POST_MARKET_LENGTH_MINUTES) return 'post';
  return 'closed';
};

// The band painter classes every visible bar on every frame, up to `MAX_VISIBLE_BARS`. Its own
// cache keeps those lookups out of `getZonedParts`' smaller one, which the time axis relies on.
const SESSION_CACHE_LIMIT = 50_000;
const sessionByBarTime = new Map<number, MarketSession>();

/**
 * The session a US stock bar belongs to, by its open in New York time: pre-market from 04:00,
 * regular from 09:30, post-market from the close for four hours. TradingView classes a bar the
 * same way, so the 09:00 hourly bar, which runs to 10:00, is pre-market.
 */
export const getUsEquityMarketSession = (time: number): MarketSession => {
  const cached = sessionByBarTime.get(time);
  if (cached !== undefined) return cached;
  const session = classifyUsEquityBar(time);
  if (sessionByBarTime.size >= SESSION_CACHE_LIMIT) {
    const oldest = sessionByBarTime.keys().next().value;
    if (oldest !== undefined) sessionByBarTime.delete(oldest);
  }
  sessionByBarTime.set(time, session);
  return session;
};

/**
 * Minutes after New York midnight when a pane's session opens, which is where its hourly bars
 * start: 04:00 for extended hours, the venue's regular open otherwise.
 */
export const getPaneSessionOpenMinutes = (pane: PaneSeries): number | undefined =>
  getEffectiveTradingHours(pane) === 'extended'
    ? PRE_MARKET_OPEN_MINUTES
    : getSymbolSessionOpenMinutes(pane.symbol);

/** New York midnight of the day `time` falls on. Trading days have no daylight-saving switch. */
const getNewYorkDayStart = (time: number): number => {
  const { hour, minute, second } = getZonedParts(time, NEW_YORK);
  return time - ((hour * 60 + minute) * 60 + second) * 1_000 - (time % 1_000);
};

/**
 * The previous regular-session close of an extended-hours series, for its previous-close line and
 * last-day change: the close of the last bar, on the latest New York date before the anchor bar's,
 * that ends by that date's regular close. A post-market print is not the previous close. Exact
 * wherever a bar ends at the close (1m to 4h, and 12h on a full day); an 8h series reads its 12:00
 * bar, and a 12h series has none after an early close.
 */
export const getPreviousRegularSessionClose = (
  candles: readonly Candle[],
  anchorIndex: number,
  intervalMs: number,
): number | null => {
  const anchor = candles[anchorIndex];
  if (!anchor) return null;
  const anchorDayStart = getNewYorkDayStart(anchor.time);
  let index = anchorIndex - 1;
  while (index >= 0 && (candles[index]?.time ?? Number.NEGATIVE_INFINITY) >= anchorDayStart) {
    index -= 1;
  }
  const previousDayBar = candles[index];
  if (!previousDayBar) return null;

  const previousDayStart = getNewYorkDayStart(previousDayBar.time);
  const { year, month, day } = getZonedParts(previousDayBar.time, NEW_YORK);
  const regularClose = previousDayStart + regularCloseMinutes(year, month, day) * MINUTE_MS;
  for (; index >= 0; index -= 1) {
    const candle = candles[index];
    if (!candle || candle.time < previousDayStart) return null;
    if (candle.time + intervalMs <= regularClose) return candle.close;
  }
  return null;
};

/**
 * When an extended-hours bar closes: its interval's end, or the extended session's close (20:00,
 * 17:00 on an early-close day) when that comes first. The 16:00 12h bar closes at 20:00, not at
 * 04:00 the next day.
 */
export const getExtendedHoursCandleCloseTime = (openTime: number, intervalMs: number): number => {
  const { year, month, day, hour, minute, second } = getZonedParts(openTime, NEW_YORK);
  const minutesIntoDay = hour * 60 + minute;
  const sessionCloseMinutes = regularCloseMinutes(year, month, day) + POST_MARKET_LENGTH_MINUTES;
  const sessionClose =
    openTime + (sessionCloseMinutes - minutesIntoDay) * MINUTE_MS - second * 1_000 - (openTime % 1_000);
  return Math.min(openTime + intervalMs, Math.max(openTime, sessionClose));
};
