import type { WatchlistAsset } from '../types/watchlist';

const DEFAULT_API_URL = 'https://procharts.thefiscalwire.com';
const REQUEST_TIMEOUT_MS = 12_000;
const INDEX_SYMBOLS: Readonly<Record<string, string>> = {
  SPX: '^GSPC',
  DJI: '^DJI',
  DXY: 'DX-Y.NYB',
  NDQ: '^NDX',
  VIX: '^VIX',
};
const BINANCE_SYMBOLS = new Set([
  'BTCUSDT',
  'ETHUSDT',
  'BCHUSDT',
  'BOMEUSDT',
  'DOGEBTC',
  'DOGEUSDT',
  'XRPUSDT',
  'XRPBTC',
  'LTCBTC',
  'LTCUSDT',
]);
const VENUES = {
  stocks: {
    path: '/api/stocks/snapshots',
    source: 'Yahoo Finance via ProCharting',
    maxSymbols: 50,
  },
  binance: {
    path: '/api/binance/ticker24',
    source: 'Binance via ProCharting',
    maxSymbols: 40,
  },
} as const;

export type Venue = keyof typeof VENUES;
export type QuoteRequest = { venue: Venue; symbol: string };
type Quote = {
  price: number;
  change: number;
  changePercent: number;
  receivedAt: number;
  marketSession?: WatchlistAsset['marketSession'];
};

function getDefaultApiUrl(): string {
  const configuredUrl: unknown = process.env.EXPO_PUBLIC_API_URL;
  return typeof configuredUrl === 'string' && configuredUrl.trim()
    ? configuredUrl.trim()
    : DEFAULT_API_URL;
}

/**
 * Resolve an asset to the venue and symbol its market data is requested under —
 * index aliases to Yahoo carets, known pairs to Binance. The chart uses the same
 * mapping as the quote, so a row and its chart can never disagree about a symbol.
 *
 * @returns null when no venue carries the asset.
 */
export function getQuoteRequest(asset: WatchlistAsset): QuoteRequest | null {
  if (asset.quoteRequest !== undefined) return asset.quoteRequest;
  if (asset.category === 'crypto') {
    return BINANCE_SYMBOLS.has(asset.symbol) ? { venue: 'binance', symbol: asset.symbol } : null;
  }
  if (asset.category === 'index') {
    const symbol = Object.hasOwn(INDEX_SYMBOLS, asset.symbol)
      ? INDEX_SYMBOLS[asset.symbol]
      : undefined;
    return symbol ? { venue: 'stocks', symbol } : null;
  }
  return /^[A-Z][A-Z0-9.-]{0,19}$/.test(asset.symbol)
    ? { venue: 'stocks', symbol: asset.symbol }
    : null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function throwIfAborted(signal?: AbortSignal): void {
  if (!signal?.aborted) return;
  const error = new Error('Quote request cancelled.');
  error.name = 'AbortError';
  throw error;
}

function readMarketSession(value: unknown): WatchlistAsset['marketSession'] {
  return value === 'pre' || value === 'regular' || value === 'post' || value === 'closed'
    ? value
    : undefined;
}

async function fetchVenueQuotes(
  venue: Venue,
  symbols: readonly string[],
  baseUrl: string,
  signal?: AbortSignal,
): Promise<Map<string, Quote>> {
  const quotes = new Map<string, Quote>();
  if (symbols.length === 0) return quotes;

  const controller = new AbortController();
  const abort = (): void => controller.abort();
  signal?.addEventListener('abort', abort, { once: true });
  const timeout = setTimeout(abort, REQUEST_TIMEOUT_MS);
  try {
    throwIfAborted(signal);
    const response = await fetch(
      `${baseUrl}${VENUES[venue].path}?symbols=${encodeURIComponent(symbols.join(','))}`,
      { signal: controller.signal, headers: { Accept: 'application/json' } },
    );
    if (!response.ok) return quotes;
    const payload: unknown = await response.json();
    if (controller.signal.aborted || !isRecord(payload) || !Array.isArray(payload.tickers)) {
      return quotes;
    }

    const requestedSymbols = new Set(symbols);
    const receivedAt = Date.now();
    for (const entry of payload.tickers) {
      if (
        !isRecord(entry) ||
        typeof entry.symbol !== 'string' ||
        !requestedSymbols.has(entry.symbol) ||
        !isFiniteNumber(entry.lastPrice) ||
        entry.lastPrice <= 0 ||
        !isFiniteNumber(entry.priceChange) ||
        !isFiniteNumber(entry.priceChangePercent)
      ) {
        continue;
      }
      quotes.set(entry.symbol, {
        price: entry.lastPrice,
        change: entry.priceChange,
        changePercent: entry.priceChangePercent,
        receivedAt,
        marketSession: venue === 'stocks' ? readMarketSession(entry.session) : undefined,
      });
    }
    return quotes;
  } catch {
    return quotes;
  } finally {
    clearTimeout(timeout);
    signal?.removeEventListener('abort', abort);
  }
}

async function fetchBatchedVenueQuotes(
  venue: Venue,
  symbols: readonly string[],
  baseUrl: string,
  signal?: AbortSignal,
): Promise<Map<string, Quote>> {
  const batches: Promise<Map<string, Quote>>[] = [];
  const { maxSymbols } = VENUES[venue];
  for (let start = 0; start < symbols.length; start += maxSymbols) {
    batches.push(
      fetchVenueQuotes(venue, symbols.slice(start, start + maxSymbols), baseUrl, signal),
    );
  }
  const results = await Promise.all(batches);
  return new Map(results.flatMap((quotes) => [...quotes]));
}

function unavailableQuote(asset: WatchlistAsset): WatchlistAsset {
  if (
    isFiniteNumber(asset.price) &&
    asset.price > 0 &&
    isFiniteNumber(asset.change) &&
    isFiniteNumber(asset.changePercent)
  ) {
    return { ...asset, quoteStatus: 'stale' };
  }
  return {
    ...asset,
    price: null,
    change: null,
    changePercent: null,
    quoteStatus: 'unavailable',
    receivedAt: undefined,
    quoteTime: undefined,
    marketSession: undefined,
    source: undefined,
  };
}

/**
 * Fetch venue snapshots in parallel, retaining previous quotes when a venue or symbol fails.
 * The backend does not expose cache age or market timestamps; receivedAt is only receipt time.
 * @throws An AbortError when the caller cancels. Request timeouts become unavailable/stale rows.
 */
export async function fetchWatchlistQuotes(
  assets: readonly WatchlistAsset[],
  signal?: AbortSignal,
  baseUrl = getDefaultApiUrl(),
): Promise<WatchlistAsset[]> {
  throwIfAborted(signal);
  const requests = assets.map(getQuoteRequest);
  const symbols: Record<Venue, Set<string>> = { stocks: new Set(), binance: new Set() };
  for (const request of requests) {
    if (request) symbols[request.venue].add(request.symbol);
  }
  const normalizedBaseUrl = baseUrl.replace(/\/+$/, '');
  const [stocks, binance] = await Promise.all([
    fetchBatchedVenueQuotes('stocks', [...symbols.stocks], normalizedBaseUrl, signal),
    fetchBatchedVenueQuotes('binance', [...symbols.binance], normalizedBaseUrl, signal),
  ]);
  throwIfAborted(signal);
  const quotes: Record<Venue, Map<string, Quote>> = { stocks, binance };
  return assets.map((asset, index) => {
    const request = requests[index];
    if (!request) {
      return { ...unavailableQuote({ ...asset, price: null }), quoteStatus: 'unsupported' };
    }
    const quote = quotes[request.venue].get(request.symbol);
    if (!quote) return unavailableQuote(asset);
    return {
      ...asset,
      ...quote,
      quoteStatus: 'ready',
      quoteTime: undefined,
      source: VENUES[request.venue].source,
    };
  });
}
