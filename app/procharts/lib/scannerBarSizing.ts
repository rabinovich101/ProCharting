import type { ScannerIndicatorTimeframe } from './scanner';

/** Alpaca's page budget is shared by every symbol in a multi-symbol bars request. */
export const ALPACA_PAGE_BARS = 10_000;
export const ALPACA_MAX_PAGES = 4;

const ALPACA_MAX_SYMBOLS_PER_REQUEST = 50;
const PAGE_HEADROOM = 3;
const ONE_MINUTE_MAX_SYMBOLS_PER_REQUEST = 5;

/**
 * Keeps each request inside Alpaca's page budget. The one-minute start window includes seven
 * calendar days of market-closure slack, so even a small requested series can return several
 * thousand extended-hours bars per symbol; five symbols still fit within four full pages.
 */
export const scannerAlpacaChunkSize = (
  bars: number,
  timeframe: ScannerIndicatorTimeframe,
) =>
  Math.max(
    1,
    Math.min(
      ALPACA_MAX_SYMBOLS_PER_REQUEST,
      timeframe === '1' ? ONE_MINUTE_MAX_SYMBOLS_PER_REQUEST : ALPACA_MAX_SYMBOLS_PER_REQUEST,
      Math.floor(ALPACA_PAGE_BARS / Math.max(bars * PAGE_HEADROOM, 1)),
    ),
  );

/** Rejects a partial chunk so callers never cache symbols that a truncated response did not see. */
export const assertScannerAlpacaPaginationComplete = (nextPageToken: string | null) => {
  if (nextPageToken) {
    throw new Error(`Alpaca bars exceeded the ${ALPACA_MAX_PAGES}-page chunk limit.`);
  }
};
