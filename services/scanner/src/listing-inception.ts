import {
  getExchangePeriodKey,
  type VwapBarPeriod,
} from '../../../packages/scanner-core/src/index.ts';

/**
 * How far a series' first stored daily candle may sit from Yahoo's first-trade instant, either side,
 * and still be the listing's first bar. A daily candle is keyed at the session's date, not at its
 * first trade, and Yahoo's claim can be a session off.
 */
export const FIRST_TRADE_TOLERANCE_MS = 86_400_000;

/** The lake's listing-inception marker for one daily series (`market_ingestion_state`, migration 053). */
export interface ListingInceptionMarker {
  /** Yahoo's `meta.firstTradeDate` in epoch ms, negative before 1970. */
  firstTradeTime: number | null;
  /** The first stored candle when data-quality history mode found the provider empty below it. */
  historyStartTime: number | null;
}

export const NO_LISTING_INCEPTION_MARKER: ListingInceptionMarker = {
  firstTradeTime: null,
  historyStartTime: null,
};

/**
 * The keys of a symbol's first weekly and first monthly bar with volume stored before its first
 * stored daily candle (`selectFirstTradedPeriodBars`), null where the lake stores none.
 */
export interface FirstTradedPeriodBars {
  weekTime: number | null;
  monthTime: number | null;
}

export const NO_FIRST_TRADED_PERIOD_BARS: FirstTradedPeriodBars = {
  weekTime: null,
  monthTime: null,
};

/**
 * The calendar the two keys are compared in, and how far each is moved first. The lake keys a
 * weekly or monthly bar at local midnight on its period's first day, which New York sees on the day
 * before for an exchange east of it (^KS11's December opens on 30 November at 10:00), or at a thin
 * listing's lone print (HYPAF, 2026-08-17 20:00Z). It keys a daily candle at its session's local
 * open. A bar key one day on, and a daily key 12 hours on, land in New York on the bar's first day
 * (or the day after) and on the session's own date, for every exchange from UTC-6 to UTC+13: their
 * weeks and months compare as the exchange's own. In UTC a US candle 12 hours on is the next date.
 */
const PERIOD_CALENDAR_TIME_ZONE = 'America/New_York';
const PERIOD_BAR_KEY_SHIFT_MS = 86_400_000;
const DAILY_KEY_SHIFT_MS = 12 * 3_600_000;

const isPeriodBarEarlier = (
  barTime: number | null,
  dailyTime: number,
  period: VwapBarPeriod,
): boolean =>
  barTime !== null &&
  getExchangePeriodKey(barTime + PERIOD_BAR_KEY_SHIFT_MS, period, PERIOD_CALENDAR_TIME_ZONE) <
    getExchangePeriodKey(dailyTime + DAILY_KEY_SHIFT_MS, period, PERIOD_CALENDAR_TIME_ZONE);

/**
 * Whether a weekly or monthly bar with volume falls in an earlier week or month than the first
 * stored daily candle: the provider served trades the daily series does not hold. Yahoo's daily
 * endpoint can be empty where its monthly one is not, below a thin listing's late daily coverage
 * (IHRPF: monthly bars from 2022-11, daily from 2026-01-02) and inside a multi-year run of null
 * daily bars (SGTSF: 2,021 days), so a verified history start proves only that the daily endpoint
 * has nothing older.
 *
 * It never flags a bar from the candle's own period. It misses two cases: a lone print keyed on the
 * last day of a period when the daily history starts in the next one, and a non-US daily candle
 * keyed at local midnight instead of its session's open.
 */
export const periodBarsPredateDaily = (
  firstStoredTime: number,
  tradedPeriodBars: FirstTradedPeriodBars,
): boolean =>
  isPeriodBarEarlier(tradedPeriodBars.weekTime, firstStoredTime, 'week') ||
  isPeriodBarEarlier(tradedPeriodBars.monthTime, firstStoredTime, 'month');

/**
 * A listing from before 1970, which the lake can never hold from its first bar: it stores no candle
 * before the epoch.
 */
export const listingPredatesLake = (marker: ListingInceptionMarker): boolean =>
  marker.firstTradeTime !== null && marker.firstTradeTime < 0;

/**
 * Whether a series' stored daily history reaches the listing's first bar: its first stored candle
 * is the verified history start, or lies within a day of Yahoo's first trade, and no weekly or
 * monthly bar with volume falls in an earlier period than that candle. This is the lake's reader
 * contract (docs/architecture/market-data-lake.md, "Listing inception marker").
 *
 * A listing from before 1970 never reaches it, because the lake stores no candle before the epoch,
 * even where a walk verified a start after a long provider gap. A verified history start that no
 * longer equals the first stored candle is stale and proves nothing. Older weekly or monthly trades
 * outrank both markers: Yahoo can serve them below the first daily bar it serves, and below the
 * first trade it claims (EMETD, SPQS).
 */
export const reachesListingInception = (
  firstStoredTime: number | null | undefined,
  marker: ListingInceptionMarker,
  tradedPeriodBars: FirstTradedPeriodBars,
): boolean => {
  if (typeof firstStoredTime !== 'number' || !Number.isFinite(firstStoredTime)) return false;
  if (listingPredatesLake(marker)) return false;
  if (periodBarsPredateDaily(firstStoredTime, tradedPeriodBars)) return false;
  if (marker.historyStartTime !== null && firstStoredTime === marker.historyStartTime) return true;
  return (
    marker.firstTradeTime !== null &&
    Math.abs(firstStoredTime - marker.firstTradeTime) <= FIRST_TRADE_TOLERANCE_MS
  );
};
