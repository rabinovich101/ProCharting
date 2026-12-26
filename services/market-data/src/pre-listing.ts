import type { DbQueryExecutor } from './db.ts';
import { canonicalPeriodOpen, utcDayStart } from './intervals.ts';
import type { Candle } from './types.ts';
import { isTradedSession } from './upstream/sip-basis.ts';
import type { StockCandleFetchResult } from './upstream/stocks.ts';

/** The first bars the lake holds of a stock, SIP's days without a trade left out. */
interface StoredStart {
  day: Pick<Candle, 'time' | 'high' | 'low' | 'volume'> | null;
  week: number | null;
  month: number | null;
}

const selectStoredStart = async (db: DbQueryExecutor, symbol: string): Promise<StoredStart> => {
  const { rows } = await db.query<StoredStart>(
    `select (select json_build_object('time', time, 'high', high, 'low', low, 'volume', volume)
               from public.market_candles
              where venue = 'stocks' and symbol = $1 and interval = '1d'
                and not (source_provider = 'alpaca_sip' and volume = 0 and high = low)
              order by time limit 1) as day,
            (select time from public.market_candles
              where venue = 'stocks' and symbol = $1 and interval = '1w'
              order by time limit 1) as week,
            (select time from public.market_candles
              where venue = 'stocks' and symbol = $1 and interval = '1M'
              order by time limit 1) as month`,
    [symbol],
  );
  return rows[0];
};

/**
 * Takes the days from before a stock's listing out of a fetch result where Yahoo says nothing about
 * them (`sipFirstTradeTime`, upstream/sip-listing.ts) and the lake shows the listing: its daily, weekly
 * and monthly series all begin with SIP's first trade. The lake's weeks and months are the periods
 * Yahoo served while it still had the stock's history. Where a series is missing, or holds anything
 * older, the days stay.
 */
export const omitPreListingDays = async (
  db: DbQueryExecutor,
  symbol: string,
  result: StockCandleFetchResult,
): Promise<StockCandleFetchResult> => {
  const listing = result.candles.find((candle) => candle.sipFirstTradeTime)?.sipFirstTradeTime;
  if (listing === undefined) return result;
  const { day, week, month } = await selectStoredStart(db, symbol);
  const isListingStored =
    day !== null &&
    isTradedSession(day as Candle) &&
    utcDayStart(day.time) === utcDayStart(listing) &&
    week !== null &&
    canonicalPeriodOpen(week, '1w') === canonicalPeriodOpen(listing, '1w') &&
    month !== null &&
    canonicalPeriodOpen(month, '1M') === canonicalPeriodOpen(listing, '1M');
  return isListingStored
    ? { ...result, candles: result.candles.filter((candle) => !candle.sipFirstTradeTime) }
    : result;
};
