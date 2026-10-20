import { toFinancialsSymbol } from '../../../../../packages/scanner-core/src/financials/identity.ts';
import { getQuoteRequest } from '../../watchlist/api/watchlist-api.ts';
import type { WatchlistAsset } from '../../watchlist/types/watchlist';

const STOCK_PREFIX = 'STOCK:';

/**
 * The `/api/financials` key of a row, `STOCK:<SYM>`, or `null` for anything that is not a listed
 * stock or ETF. The quote venue alone does not decide it: `^GSPC` and an account's `INDEX:`,
 * `FOREX:`, `COMMODITY:` or `BOND:` rows also read from the stocks venue.
 */
export function getFinancialsChartKey(asset: WatchlistAsset): string | null {
  if (asset.category !== 'stock' && asset.category !== 'etf') return null;
  const separator = asset.symbol.indexOf(':');
  if (separator >= 0 && asset.symbol.slice(0, separator + 1) !== STOCK_PREFIX) return null;
  const request = getQuoteRequest(asset);
  if (request?.venue !== 'stocks' || toFinancialsSymbol(request.symbol) === null) return null;
  return `${STOCK_PREFIX}${request.symbol}`;
}

/**
 * The symbol directory's spelling of a key (`STOCK:BRK-B` → `BRK.B`) for `/api/asset-details`,
 * which finds the typed row only by it, or `null` when the key cannot be a listed stock.
 */
export function readDirectorySymbol(chartKey: string): string | null {
  return toFinancialsSymbol(chartKey);
}
