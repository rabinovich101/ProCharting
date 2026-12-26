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
 *
 * The verdict comes from SIP's whole history and the rows it is about from another answer, so it holds
 * only for rows both answers have alike.
 */

/** What Yahoo says of a stock's whole daily history. */
interface YahooHistory {
  candles: readonly Candle[];
  listedTimes?: readonly number[];
  firstTradeTime?: number;
}

/** How a stock's daily history begins at both providers. */
export interface HistoryStart {
  /** SIP's days before its first one with a trade; all of them where none has one. */
  untraded: readonly Pick<Candle, 'time' | 'close'>[];
  /** SIP's first session with a trade. */
  firstTradeTime: number | null;
  /** The days (UTC) of Yahoo's oldest session and of the first trade it names; null: no answer. */
  yahoo: { oldestDay: number; listingDay: number | null } | null;
}

/** The sessions a listing lies between: after the last day without a trade, up to SIP's first trade. */
export interface ListingRange {
  after: number;
  until: number;
}

/**
 * - `keep`: the rows are a listed stock's, or nothing says they are not.
 * - `omit`: they are from before the listing Yahoo names.
 * - `ask-lake`: Yahoo says nothing about them.
 * - `wait`: Yahoo did not answer, or SIP's two answers differ. Every untraded day before `until` waits.
 */
export type UntradedDaysVerdict =
  | { kind: 'keep' }
  | { kind: 'omit' }
  | { kind: 'ask-lake'; listing: ListingRange }
  | { kind: 'wait'; until: number; isMismatch: boolean };

/** SIP's rows oldest first. */
export const readHistoryStart = (
  sipCandles: readonly Candle[],
  yahoo: YahooHistory | null,
): HistoryStart => {
  const first = sipCandles.findIndex(isTradedSession);
  const untraded = first < 0 ? sipCandles : sipCandles.slice(0, first);
  const start = {
    untraded: untraded.map(({ time, close }) => ({ time, close })),
    firstTradeTime: sipCandles[first]?.time ?? null,
  };
  if (!yahoo) return { ...start, yahoo: null };
  const { candles, listedTimes = [], firstTradeTime = Infinity } = yahoo;
  const barDays = candles.map(({ time }) => utcDayStart(time));
  const listingDay = utcDayStart(firstTradeTime);
  const oldestDay = [...listedTimes.map(utcDayStart), ...barDays].reduce(
    (oldest, day) => Math.min(oldest, day),
    Number.isNaN(listingDay) ? Infinity : listingDay,
  );
  return {
    ...start,
    yahoo: { oldestDay, listingDay: barDays.includes(listingDay) ? listingDay : null },
  };
};

/** Whether a day falls into a listing's range. */
export const isInListingRange = (time: number, { after, until }: ListingRange): boolean =>
  utcDayStart(time) > utcDayStart(after) && utcDayStart(time) <= utcDayStart(until);

/**
 * Judges the untraded days that `rows`, one of SIP's answers (oldest first), begins with. The whole
 * history has to hold exactly the rows' days before the first trade, at their price and untraded: one it
 * lacks, or one with a trade in either answer only, was judged by nothing.
 */
export const judgeUntradedDays = (
  rows: readonly Candle[],
  { untraded, firstTradeTime, yahoo }: HistoryStart,
): UntradedDaysVerdict => {
  const oldest = rows[0];
  const newest = rows.at(-1);
  if (!oldest || !newest || isTradedSession(oldest)) return { kind: 'keep' };
  if (firstTradeTime !== null && firstTradeTime < oldest.time) return { kind: 'keep' };
  if (yahoo && yahoo.oldestDay < utcDayStart(oldest.time)) return { kind: 'keep' };

  const historyEnd = firstTradeTime ?? Infinity;
  const judged = untraded.filter(({ time }) => time >= oldest.time && time <= newest.time);
  const early = rows.filter(({ time }) => time < historyEnd);
  const isSame =
    early.length === judged.length &&
    early.every(
      (row, index) =>
        !isTradedSession(row) &&
        row.time === judged[index].time &&
        row.close === judged[index].close,
    ) &&
    // The first trade itself, where the rows reach it.
    (historyEnd > newest.time ||
      rows.some((row) => row.time === historyEnd && isTradedSession(row)));
  if (!isSame) {
    const rowsEnd = rows.find(isTradedSession)?.time ?? Infinity;
    return { kind: 'wait', until: Math.max(historyEnd, rowsEnd), isMismatch: true };
  }

  const last = untraded.at(-1);
  if (firstTradeTime === null || !last) return { kind: 'keep' };
  if (untraded.some(({ close }) => close !== last.close)) return { kind: 'keep' };
  if (!yahoo) return { kind: 'wait', until: firstTradeTime, isMismatch: false };
  if (yahoo.oldestDay <= utcDayStart(last.time)) return { kind: 'keep' };
  const listing = { after: last.time, until: firstTradeTime };
  return yahoo.listingDay !== null && isInListingRange(yahoo.listingDay, listing)
    ? { kind: 'omit' }
    : { kind: 'ask-lake', listing };
};
