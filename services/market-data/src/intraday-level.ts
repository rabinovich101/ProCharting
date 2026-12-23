import { selectHeldBackTimes, selectRangeSourcedCandles, type DbQueryExecutor } from './db.ts';
import { dedupeAndSort, type Candle, type SourcedCandle } from './types.ts';
import { isSamePriceBasis } from './upstream/sip-basis.ts';
import type { StockCandleFetchResult } from './upstream/stocks.ts';

/**
 * Puts a stock's intraday bars on the price level of its daily bars.
 *
 * Alpaca adjusts both by the same split and spin-off records, and some of those are wrong or missing.
 * The daily rows are checked against Yahoo and the stored series (upstream/sip-basis.ts, db.ts). The
 * fetch sets the bars of a session aside whose daily price failed that check, and here they follow the
 * daily bar the lake holds once that check has had its say. The ratio of the two daily closes is the
 * factor the bars are off by: SKYD's day of 2026-10-13 closed at 9.27 and Alpaca serves 7.07.
 *
 * The stored day alone cannot decide. After a real split it keeps the old price until an audit reaches
 * it, while Alpaca's bars are on the new one at once. So a session whose daily price is proven is never
 * scaled, whatever the lake stores for its day.
 */

/** Digits kept of a scaled price. The two closes behind the factor carry four or five. */
const PRICE_DIGITS = 6;

/** A session's bars, moved from the price and volume of one daily row of it to another's. */
const scaleToDay = (
  candles: readonly SourcedCandle[],
  from: Candle,
  to: Candle,
): SourcedCandle[] => {
  const priceFactor = to.close / from.close;
  // A split moves the volume the other way and a spin-off leaves it: the two days show which it was.
  const volumeFactor = from.volume > 0 && to.volume > 0 ? to.volume / from.volume : 1;
  const scalePrice = (price: number): number =>
    Number((price * priceFactor).toPrecision(PRICE_DIGITS));
  return candles.map((candle) => ({
    ...candle,
    open: scalePrice(candle.open),
    high: scalePrice(candle.high),
    low: scalePrice(candle.low),
    close: scalePrice(candle.close),
    volume: Math.round(candle.volume * volumeFactor),
  }));
};

/**
 * Returns a fetch result whose contested sessions are among its candles, on the level of the daily bar
 * the lake holds for each. A session without one stays out, and stays listed in `contested`: a new day
 * waits until its price is proven, as its daily bar does.
 */
export const levelContestedSessions = async (
  db: DbQueryExecutor,
  symbol: string,
  result: StockCandleFetchResult,
): Promise<StockCandleFetchResult> => {
  if (!result.contested) return result;
  const { sessions, days } = result.contested;
  const times = sessions.map(({ sipDay }) => sipDay.time);
  // Yahoo's rows among the days need no stored witness: they stand in for refused SIP ones, which the
  // audit replaces by them.
  const heldBackTimes = await selectHeldBackTimes(db, 'stocks', symbol, '1d', days, true);
  const storedDays = new Map(
    (
      await selectRangeSourcedCandles(
        db,
        'stocks',
        symbol,
        '1d',
        Math.min(...times),
        Math.max(...times),
      )
    ).map((day) => [day.time, day]),
  );
  const servedDays = new Map(days.map((day) => [day.time, day]));

  /** The daily bar of a session as the lake holds it after a daily write of the same days. */
  const findStandingDay = (sipDay: Candle): SourcedCandle | undefined => {
    const stored = storedDays.get(sipDay.time);
    if (heldBackTimes.has(sipDay.time)) return stored;
    const served = servedDays.get(sipDay.time);
    // SIP's price is refused and Yahoo has no row. A stored one off SIP's price is not from SIP's record.
    if (!served)
      return stored && !isSamePriceBasis(stored.close, sipDay.close) ? stored : undefined;
    // On Yahoo's price already, the stored row stands: Yahoo rounds a penny stock more.
    const isStoredRight =
      served.sourceProvider === 'yahoo' && stored && isSamePriceBasis(stored.close, served.close);
    return isStoredRight ? stored : served;
  };

  const levelled: SourcedCandle[] = [];
  const unlevelled: typeof sessions = [];
  for (const session of sessions) {
    const { sipDay, candles } = session;
    const day = findStandingDay(sipDay);
    if (!day) unlevelled.push(session);
    else if (day.close === sipDay.close) levelled.push(...candles);
    else levelled.push(...scaleToDay(candles, sipDay, day));
  }
  return {
    ...result,
    // SIP's bars last: they replace Yahoo's of the same time.
    candles: dedupeAndSort([...result.candles, ...levelled]),
    contested: unlevelled.length > 0 ? { sessions: unlevelled, days } : undefined,
  };
};
