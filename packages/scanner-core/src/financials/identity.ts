/**
 * One stock, four spellings. The chart key (`STOCK:BRK-B`), the symbol directory's dot form
 * (`BRK.B`, the key every financials table uses), SEC's dash form (`BRK-B`) and TradingView's
 * `EXCHANGE:SYMBOL`. Pure functions, shared by the scanner and the app.
 */

const STOCK_PREFIX = 'STOCK:';
const DASH_CLASS_SHARE = /^([A-Z]{1,5})-([A-Z])$/;
const DOT_CLASS_SHARE = /^([A-Z]{1,5})\.([A-Z])$/;
const DIRECTORY_SYMBOL = /^[A-Z0-9]{1,6}(?:\.[A-Z0-9]{1,3})?$/;

/**
 * The directory key for a chart key or a directory key, or `null` when it cannot be a listed stock.
 * A dash class share (`BRK-B`, Yahoo's spelling) becomes the directory's dot form; a bare dash
 * elsewhere is rejected. It does not decide the venue: the app accepts only `STOCK:` chart keys,
 * because a bare key is another venue's (`AAPL` reads as Binance spot).
 */
export const toFinancialsSymbol = (chartKey: string): string | null => {
  const trimmed = chartKey.trim().toUpperCase();
  const bare = trimmed.startsWith(STOCK_PREFIX) ? trimmed.slice(STOCK_PREFIX.length) : trimmed;
  const dotted = bare.replace(DASH_CLASS_SHARE, '$1.$2');
  return DIRECTORY_SYMBOL.test(dotted) ? dotted : null;
};

/** SEC's ticker spelling (`company_tickers_exchange.json` lists `BRK-B`). */
export const toSecTicker = (symbol: string): string => symbol.replace('.', '-');

/**
 * Yahoo's chart spellings of a directory symbol: the symbol as given, then Yahoo's own spelling of
 * a dot class share or unit (`BRK.B` -> `BRK-B`; NYSE units `AAC.U` -> `AAC-UN`), or `null`. Yahoo
 * answers the dot form with `Not Found`, but the same shape is also a Yahoo exchange suffix
 * (`VOD.L`), so the second spelling is asked only after the first was not found. Ported from the
 * app's `yahooDotSuffixAlternative` (`app/procharts/app/api/stocks/_lib.ts`), which the scanner
 * image cannot import.
 */
export const toYahooSymbols = (symbol: string): [primary: string, alternative: string | null] => {
  const match = symbol.match(DOT_CLASS_SHARE);
  if (!match) return [symbol, null];
  return [symbol, match[2] === 'U' ? `${match[1]}-UN` : `${match[1]}-${match[2]}`];
};

/** TradingView's scanner accepts the dot form behind the exchange (`NYSE:BRK.B`). */
export const toTradingViewTicker = (exchange: string, symbol: string): string =>
  `${exchange.trim().toUpperCase()}:${symbol}`;

/**
 * `fund` when TradingView treats the listing as an ETF or mutual fund (it shows "Profile" for those,
 * not Financials). Mirrors `getTradingViewPerformanceKind` in `app/procharts/lib/asset-performance.ts`,
 * which mirrors TradingView's own `isEtf(type, typespecs)`.
 */
export const isFundListing = (type: string, typespecs: readonly string[]): boolean => {
  const has = (spec: string): boolean => typespecs.includes(spec);
  return (
    (type === 'fund' && (has('etf') || has('mutual'))) ||
    (type === 'stock' && has('fund') && has('etf')) ||
    (type === 'structured' && has('etn'))
  );
};
