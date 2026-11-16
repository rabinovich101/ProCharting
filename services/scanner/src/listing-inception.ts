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
 * A listing from before 1970, which the lake can never hold from its first bar: it stores no candle
 * before the epoch.
 */
export const listingPredatesLake = (marker: ListingInceptionMarker): boolean =>
  marker.firstTradeTime !== null && marker.firstTradeTime < 0;

/**
 * Whether a series' stored daily history reaches the listing's first bar: its first stored candle
 * is the verified history start, or lies within a day of Yahoo's first trade. This is the lake's
 * reader contract (docs/architecture/market-data-lake.md, "Listing inception marker").
 *
 * A listing from before 1970 never reaches it, because the lake stores no candle before the epoch,
 * even where a walk verified a start after a long provider gap. A verified history start that no
 * longer equals the first stored candle is stale and proves nothing.
 */
export const reachesListingInception = (
  firstStoredTime: number | null | undefined,
  marker: ListingInceptionMarker,
): boolean => {
  if (typeof firstStoredTime !== 'number' || !Number.isFinite(firstStoredTime)) return false;
  if (listingPredatesLake(marker)) return false;
  if (marker.historyStartTime !== null && firstStoredTime === marker.historyStartTime) return true;
  return (
    marker.firstTradeTime !== null &&
    Math.abs(firstStoredTime - marker.firstTradeTime) <= FIRST_TRADE_TOLERANCE_MS
  );
};
