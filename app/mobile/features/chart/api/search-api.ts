import type { QuoteRequest } from '../../watchlist/api/watchlist-api';
import type { WatchlistAsset } from '../../watchlist/types/watchlist';

const DEFAULT_API_URL = 'https://procharts.thefiscalwire.com';
const REQUEST_TIMEOUT_MS = 12_000;
const RESULT_LIMIT = 30;
/** Quotes the catalog is ranked by: a USDT pair is what a symbol search usually means. */
const PREFERRED_QUOTES = ['USDT', 'USDC', 'FDUSD', 'BTC', 'ETH'];

export type SearchKind = 'stock' | 'index' | 'crypto';

export type SymbolSearchResult = {
  /** Unique across both sources: venue plus request symbol. */
  id: string;
  symbol: string;
  name: string;
  exchange: string;
  kind: SearchKind;
  quoteRequest: QuoteRequest;
  unit: string;
};

export type CryptoTicker = { symbol: string; base: string; quote: string };

export class SearchRequestError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SearchRequestError';
  }
}

function getDefaultApiUrl(): string {
  const configuredUrl: unknown = process.env.EXPO_PUBLIC_API_URL;
  return typeof configuredUrl === 'string' && configuredUrl.trim()
    ? configuredUrl.trim()
    : DEFAULT_API_URL;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function throwIfAborted(signal?: AbortSignal): void {
  if (!signal?.aborted) return;
  const error = new Error('Search request cancelled.');
  error.name = 'AbortError';
  throw error;
}

async function fetchJson(path: string, signal: AbortSignal | undefined, baseUrl: string): Promise<unknown> {
  throwIfAborted(signal);
  const controller = new AbortController();
  const abort = (): void => controller.abort();
  signal?.addEventListener('abort', abort, { once: true });
  const timeout = setTimeout(abort, REQUEST_TIMEOUT_MS);
  try {
    const response = await fetch(`${baseUrl.replace(/\/+$/, '')}${path}`, {
      signal: controller.signal,
      headers: { Accept: 'application/json' },
    });
    if (!response.ok) throw new SearchRequestError(`Search request failed: ${response.status}`);
    return (await response.json()) as unknown;
  } catch (error) {
    throwIfAborted(signal);
    if (error instanceof Error && error.name === 'AbortError') throw error;
    if (error instanceof SearchRequestError) throw error;
    throw new SearchRequestError('Search request failed.');
  } finally {
    clearTimeout(timeout);
    signal?.removeEventListener('abort', abort);
  }
}

/**
 * Stocks and indices from the website's symbol search: the local directory first,
 * Yahoo for what it does not carry. Rows missing a symbol or name are dropped.
 *
 * @throws AbortError when the caller cancels, SearchRequestError otherwise.
 */
export async function searchStocks(
  query: string,
  signal?: AbortSignal,
  baseUrl = getDefaultApiUrl(),
): Promise<SymbolSearchResult[]> {
  const trimmed = query.trim();
  if (!trimmed) return [];
  const payload = await fetchJson(`/api/symbols/search?q=${encodeURIComponent(trimmed)}`, signal, baseUrl);
  if (!isRecord(payload) || !Array.isArray(payload.results)) {
    throw new SearchRequestError('Search response was not a result list.');
  }
  const results: SymbolSearchResult[] = [];
  for (const entry of payload.results) {
    if (!isRecord(entry) || typeof entry.symbol !== 'string' || typeof entry.name !== 'string') continue;
    const symbol = entry.symbol.trim();
    if (!symbol) continue;
    const kind: SearchKind = entry.kind === 'index' ? 'index' : 'stock';
    results.push({
      id: `stocks:${symbol}`,
      symbol,
      name: entry.name,
      exchange: typeof entry.exchange === 'string' ? entry.exchange : '',
      kind,
      quoteRequest: { venue: 'stocks', symbol },
      unit: 'USD',
    });
  }
  return results.slice(0, RESULT_LIMIT);
}

/**
 * The Binance spot catalog — about 1,400 pairs with their base and quote — fetched
 * once and filtered on the device, since there is no server-side pair search.
 *
 * @throws AbortError when the caller cancels, SearchRequestError otherwise.
 */
export async function fetchCryptoCatalog(
  signal?: AbortSignal,
  baseUrl = getDefaultApiUrl(),
): Promise<CryptoTicker[]> {
  const payload = await fetchJson('/api/binance/tickers', signal, baseUrl);
  if (!isRecord(payload) || !Array.isArray(payload.tickers)) {
    throw new SearchRequestError('Catalog response was not a ticker list.');
  }
  const catalog: CryptoTicker[] = [];
  for (const entry of payload.tickers) {
    if (
      !isRecord(entry) ||
      typeof entry.symbol !== 'string' ||
      typeof entry.base !== 'string' ||
      typeof entry.quote !== 'string' ||
      !entry.symbol ||
      !entry.base ||
      !entry.quote
    ) {
      continue;
    }
    catalog.push({ symbol: entry.symbol, base: entry.base, quote: entry.quote });
  }
  return catalog;
}

function quoteRank(quote: string): number {
  const rank = PREFERRED_QUOTES.indexOf(quote);
  return rank === -1 ? PREFERRED_QUOTES.length : rank;
}

/**
 * Pairs matching a query, best first: the exact pair, then pairs whose base starts
 * with the query, then any pair containing it; USDT quotes ahead of the rest within
 * each tier. Ties keep catalog order.
 */
export function filterCryptoCatalog(
  catalog: readonly CryptoTicker[],
  query: string,
  limit = RESULT_LIMIT,
): SymbolSearchResult[] {
  const needle = query.trim().toUpperCase();
  if (!needle) return [];
  const scored: { ticker: CryptoTicker; score: number; order: number }[] = [];
  catalog.forEach((ticker, order) => {
    const symbol = ticker.symbol.toUpperCase();
    const base = ticker.base.toUpperCase();
    let tier: number;
    if (symbol === needle) tier = 0;
    else if (base === needle) tier = 1;
    else if (base.startsWith(needle)) tier = 2;
    else if (symbol.includes(needle)) tier = 3;
    else return;
    scored.push({ ticker, score: tier * 10 + quoteRank(ticker.quote), order });
  });
  scored.sort((first, second) => first.score - second.score || first.order - second.order);
  return scored.slice(0, limit).map(({ ticker }) => ({
    id: `binance:${ticker.symbol}`,
    symbol: ticker.symbol,
    name: `${ticker.base} / ${ticker.quote}`,
    exchange: 'Binance',
    kind: 'crypto',
    quoteRequest: { venue: 'binance', symbol: ticker.symbol },
    unit: ticker.quote,
  }));
}

/** A chartable asset for a result: display metadata only, quoted by the usual adapter. */
export function searchResultAsset(result: SymbolSearchResult): WatchlistAsset {
  const displaySymbol = result.symbol.replace(/^\^/, '');
  const letter = displaySymbol.replace(/[^A-Z0-9]/gi, '').charAt(0).toUpperCase() || '?';
  const category: WatchlistAsset['category'] =
    result.kind === 'crypto' ? 'crypto' : result.kind === 'index' ? 'index' : 'stock';
  return {
    symbol: result.symbol,
    displaySymbol: displaySymbol === result.symbol ? undefined : displaySymbol,
    quoteRequest: result.quoteRequest,
    name: result.name,
    price: null,
    change: null,
    changePercent: null,
    quoteStatus: 'loading',
    decimals: result.kind === 'crypto' && ['BTC', 'ETH', 'BNB'].includes(result.unit) ? 8 : 2,
    badge: letter,
    badgeColor: result.kind === 'crypto' ? 'purple' : result.kind === 'index' ? 'blue' : 'black',
    category,
    exchange: result.exchange || undefined,
    unit: result.unit,
  };
}
