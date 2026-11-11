/**
 * Regular or extended trading hours for a US stock: TradingView's RTH (09:30-16:00 New York) and
 * ETH (04:00-20:00, pre-market + regular + post-market) sessions. Shared by the stock routes,
 * the SSE relay and the chart, so every hop agrees on which series a request names.
 */
export type TradingHours = 'regular' | 'extended';

export const isTradingHours = (value: unknown): value is TradingHours =>
  value === 'regular' || value === 'extended';

/** Intraday timeframes. Daily and longer bars are the same in both sessions, as on TradingView. */
const EXTENDED_HOURS_TIMEFRAMES: ReadonlySet<string> = new Set([
  '1m',
  '5m',
  '15m',
  '30m',
  '1h',
  '4h',
  '8h',
  '12h',
]);

export const isExtendedHoursTimeframe = (timeframe: string): boolean =>
  EXTENDED_HOURS_TIMEFRAMES.has(timeframe);

/**
 * A US listing as the lake keys it: one to five letters with an optional one-letter class or unit
 * suffix (BRK.B, AAC.U), the lake's own `STOCK_SYMBOL_PATTERN`. Yahoo spells a few foreign
 * listings the same way (VOD.L London, LI.V TSX Venture, APC.F Frankfurt); those exchanges have no
 * extended session, so their suffixes are excluded rather than sent to the lake, which refuses
 * extended hours for any listing outside New York.
 */
const US_LISTING_TICKER_PATTERN = /^[A-Z]{1,5}(?:\.([A-Z]))?$/;
const FOREIGN_LISTING_SUFFIXES: ReadonlySet<string> = new Set(['F', 'L', 'T', 'V']);
/**
 * US class shares whose class letter is one of those suffixes: McCormick's voting shares trade on
 * the NYSE as MKC.V (the lake reads them from Yahoo's MKC-V). The only one among the lake's dot keys.
 */
const US_LISTINGS_WITH_FOREIGN_SUFFIX: ReadonlySet<string> = new Set(['MKC.V']);

export const isUsListingTicker = (ticker: string): boolean => {
  const match = ticker.match(US_LISTING_TICKER_PATTERN);
  return (
    match !== null &&
    (match[1] === undefined ||
      !FOREIGN_LISTING_SUFFIXES.has(match[1]) ||
      US_LISTINGS_WITH_FOREIGN_SUFFIX.has(ticker))
  );
};

/**
 * The session a request actually gets. Extended hours exist only for a US listing on an intraday
 * timeframe; anything else reads its regular series, so asking for extended there is not an error.
 */
export const effectiveTradingHours = (
  requested: TradingHours,
  ticker: string,
  timeframe: string,
): TradingHours =>
  requested === 'extended' && isUsListingTicker(ticker) && isExtendedHoursTimeframe(timeframe)
    ? 'extended'
    : 'regular';
