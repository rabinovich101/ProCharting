import { utcDayStart } from '../intervals.ts';
import type { Candle } from '../types.ts';
import { isTradedSession } from './sip-basis.ts';

/**
 * The days without a trade Alpaca serves from before a stock was listed.
 *
 * Of some stocks Alpaca's daily bars do not begin with the first trade but on its own first session,
 * 2020-07-27, each at one repeated price with volume 0. DV had 185 of them at 36.90 up to its listing
 * on 2021-04-21, where it opened at 35. A listed stock that did not trade looks the same, so the shape
 * alone decides nothing. Yahoo can prove such days wrong or right, or say nothing: it cuts the history
 * of a stock that leaves its exchange, and its first trade date with it (DV's reads 2026-07-17).
 */

/** What Yahoo says of a stock's whole daily history. */
export interface YahooListing {
  candles: readonly Candle[];
  listedTimes?: readonly number[];
  firstTradeTime?: number;
}

/**
 * - `false`: Yahoo's first trade date and its first bar are on the day of SIP's first trade.
 * - `real`: Yahoo knows of an older session.
 * - `unproven`: Yahoo's history begins later, or it names no day.
 * - `unread`: Yahoo gave no answer.
 */
export type UntradedStartVerdict = 'false' | 'real' | 'unproven' | 'unread';

export interface UntradedStart {
  /** The days before SIP's first trade. */
  times: ReadonlySet<number>;
  /** SIP's first session with a trade. */
  firstTradeTime: number;
  verdict: UntradedStartVerdict;
}

const judgeYahooListing = (
  firstTradeTime: number,
  yahoo: YahooListing | null,
): UntradedStartVerdict => {
  if (!yahoo) return 'unread';
  const { candles, listedTimes = [], firstTradeTime: yahooFirstTrade } = yahoo;
  const listing = utcDayStart(firstTradeTime);
  const barDays = candles.map(({ time }) => utcDayStart(time));
  const known = [...barDays, ...[...listedTimes, yahooFirstTrade ?? Infinity].map(utcDayStart)];
  if (known.some((day) => day < listing)) return 'real';
  const isNamed = yahooFirstTrade !== undefined && utcDayStart(yahooFirstTrade) === listing;
  return isNamed && barDays.includes(listing) ? 'false' : 'unproven';
};

/**
 * Judges the days before the first trade in SIP's whole daily history (oldest first); null where it
 * begins with a trade, holds none, or the days before the first one are not one repeated price.
 */
export const judgeUntradedStart = (
  sipCandles: readonly Candle[],
  yahoo: YahooListing | null,
): UntradedStart | null => {
  const first = sipCandles.findIndex(isTradedSession);
  if (first <= 0) return null;
  const untraded = sipCandles.slice(0, first);
  if (untraded.some(({ close }) => close !== untraded[0].close)) return null;
  const firstTradeTime = sipCandles[first].time;
  return {
    times: new Set(untraded.map(({ time }) => time)),
    firstTradeTime,
    verdict: judgeYahooListing(firstTradeTime, yahoo),
  };
};
