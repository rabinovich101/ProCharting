import { NextResponse } from 'next/server';
import {
  ASSET_DETAILS_VENUES,
  type AssetDetails,
  type AssetPerformance,
  type AssetType,
} from '@/lib/assetDetails';
import {
  ASSET_PERFORMANCE_LOOKBACK_MS,
  computeAssetPerformance,
  getAssetPerformanceKind,
  getTradingViewPerformanceKind,
} from '@/lib/asset-performance';
import {
  normalizeCryptoDetails,
  normalizeFuturesDetails,
  normalizeStockDetails,
} from '@/lib/assetDetailsProviders';
import { redisJsonCache, setBoundedCacheEntry } from '@/lib/redis-cache';
import {
  fetchSymbolClassification,
  isSymbolDirectoryConfigured,
  SymbolDirectoryError,
  type SymbolClassificationMatch,
} from '@/lib/symbol-directory-service';
import { logHandledProjectFailure } from '@/lib/project-logger';
import { apiErrorResponse } from '@/lib/api-error';
import { fetchYahooChartData, type YahooChartData } from '../stocks/_lib';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const STOCK_CACHE_MS = 15 * 60 * 1000;
const CRYPTO_CACHE_MS = 60 * 1000;
const FUTURES_CACHE_MS = 15 * 1000;
/**
 * How long a stock answer built without its directory row is kept, in this process only. The
 * scanner may list the symbol, so the answer can carry Yahoo's block kind (an ETF such as CHIP as
 * "Performance") and no sector; see `loadDirectoryRow`.
 */
const DIRECTORY_FAILURE_CACHE_MS = 60 * 1000;
// `-` is Yahoo's class-share separator (BRK-B, BF-B), which is what the chart sends for stocks.
// Finnhub resolves the dash and dot forms identically, so the symbol is passed through unchanged.
// `\p{Lo}` admits Binance's CJK listings (币安人生USDT, base 币安人生). Those letters are caseless, so
// `.toUpperCase()` still folds every accepted string: only the ASCII part has a case.
// `_` is Binance's contract suffix separator: every COIN-M symbol the chart lists is shaped like
// `BTCUSD_PERP`. Like `.` and `-`, it cannot start a symbol.
const SYMBOL_PATTERN = /^[A-Z0-9\p{Lo}][A-Z0-9\p{Lo}._-]{0,29}$/u;

const cache = new Map<string, { details: AssetDetails; expiresAt: number }>();
// Keyed by version+venue+symbol+base, so rule changes cannot reuse older normalized entries.
const CACHE_MAX_ENTRIES = 500;
// Bump whenever a new optional field joins the payload: an older entry lacks it and would be served
// without it for a whole TTL. v4 added `classification` (a v3 entry rendered the fallback line); v5
// adds `performance` (a v4 entry would hide the Performance / Returns block); v6 adds `instrument`
// (a v5 entry would offer Financials for an ETF in the Metrics menu).
const CACHE_VERSION = 'v6';

const fetchJson = async (url: string | URL): Promise<unknown> => {
  const response = await fetch(url, { cache: 'no-store' });
  const data = await response.json();
  if (!response.ok) {
    throw new Error(`Provider returned ${response.status}.`);
  }
  return data;
};

/**
 * One Yahoo daily read serves both the currency and the performance tiles.
 *
 * The range reaches back far enough for every Returns window, not just the few days the currency
 * needs; see `ASSET_PERFORMANCE_LOOKBACK_MS`. Candles may be empty -- the currency lives in `meta`.
 */
const fetchStockMarket = (symbol: string): Promise<YahooChartData> => {
  const endTime = Date.now();
  return fetchYahooChartData(symbol, '1d', endTime, endTime - ASSET_PERFORMANCE_LOOKBACK_MS, {
    allowEmptyCandles: true,
  });
};

const loadStockDetails = async (
  symbol: string,
  base: string,
  market: Promise<YahooChartData>,
): Promise<AssetDetails> => {
  const apiKey = process.env.FINNHUB_API_KEY;
  if (!apiKey) throw new Error('Finnhub API key is not configured.');

  const profileUrl = new URL('https://finnhub.io/api/v1/stock/profile2');
  profileUrl.searchParams.set('symbol', symbol);
  profileUrl.searchParams.set('token', apiKey);
  const metricUrl = new URL('https://finnhub.io/api/v1/stock/metric');
  metricUrl.searchParams.set('symbol', symbol);
  metricUrl.searchParams.set('metric', 'all');
  metricUrl.searchParams.set('token', apiKey);

  const [profilePayload, metricResult, marketResult] = await Promise.all([
    fetchJson(profileUrl),
    fetchJson(metricUrl).catch((error) => {
      logHandledProjectFailure('/api/asset-details', error, { fallback: true });
      return {};
    }),
    market,
  ]);
  const marketCurrency = marketResult.meta.currency?.trim();
  if (!marketCurrency) {
    throw new Error(`Yahoo chart metadata did not include a currency for ${symbol}.`);
  }

  return normalizeStockDetails(symbol, base, profilePayload, metricResult, marketCurrency);
};

const loadCryptoDetails = async (symbol: string, base: string): Promise<AssetDetails> => {
  const url = new URL('https://api.coingecko.com/api/v3/coins/markets');
  url.searchParams.set('vs_currency', 'usd');
  url.searchParams.set('symbols', base.toLowerCase());
  url.searchParams.set('include_tokens', 'top');
  url.searchParams.set('per_page', '1');
  url.searchParams.set('page', '1');
  url.searchParams.set('sparkline', 'false');
  const payload = await fetchJson(url);
  return normalizeCryptoDetails(symbol, base, payload);
};

const loadFuturesDetails = async (
  venue: string,
  symbol: string,
  base: string,
): Promise<AssetDetails> => {
  if (venue.startsWith('bybit-')) {
    const category = venue === 'bybit-inverse' ? 'inverse' : 'linear';
    const tickerUrl = new URL('https://api.bybit.com/v5/market/tickers');
    tickerUrl.searchParams.set('category', category);
    tickerUrl.searchParams.set('symbol', symbol);
    const contractUrl = new URL('https://api.bybit.com/v5/market/instruments-info');
    contractUrl.searchParams.set('category', category);
    contractUrl.searchParams.set('symbol', symbol);
    const [tickerPayload, contractPayload] = await Promise.all([
      fetchJson(tickerUrl),
      fetchJson(contractUrl),
    ]);
    return normalizeFuturesDetails({ base, contractPayload, symbol, tickerPayload, venue });
  }

  const apiBase =
    venue === 'binance-coinm'
      ? 'https://dapi.binance.com/dapi/v1'
      : 'https://fapi.binance.com/fapi/v1';
  const tickerUrl = new URL(`${apiBase}/ticker/24hr`);
  tickerUrl.searchParams.set('symbol', symbol);
  const contractUrl = new URL(`${apiBase}/exchangeInfo`);
  const premiumUrl = new URL(`${apiBase}/premiumIndex`);
  premiumUrl.searchParams.set('symbol', symbol);
  const openInterestUrl = new URL(`${apiBase}/openInterest`);
  openInterestUrl.searchParams.set('symbol', symbol);
  const [tickerPayload, contractPayload, premiumPayload, openInterestPayload] = await Promise.all([
    fetchJson(tickerUrl),
    fetchJson(contractUrl),
    fetchJson(premiumUrl),
    fetchJson(openInterestUrl),
  ]);
  return normalizeFuturesDetails({
    base,
    contractPayload,
    openInterestPayload,
    premiumPayload,
    symbol,
    tickerPayload,
    venue,
  });
};

interface DirectoryLookup {
  row: SymbolClassificationMatch | null;
  /** The scanner is configured but did not answer, so `row: null` does not mean "not listed". */
  failed: boolean;
}

const NO_DIRECTORY_LOOKUP: DirectoryLookup = { row: null, failed: false };

/**
 * The symbol directory row (type, classification and NAV total return) is fetched beside the
 * provider call, never inside it.
 *
 * `loadStockDetails` throws when Finnhub is unconfigured or failing, and the route answers 502. If
 * this lookup lived in there, a Finnhub outage would also hide a sector already sitting in our own
 * database. Failures degrade to `row: null`, which the details pane renders as its per-asset-class
 * fallback -- exactly the behaviour that shipped before classification existed.
 *
 * `failed` tells the caller not to keep that fallback for a full TTL. It is false when no scanner is
 * configured (a steady state: the answer will not change) and for a 4xx, the scanner's final answer
 * for this ticker, whose token rule is stricter than `SYMBOL_PATTERN`. A 5xx, a timeout or a refused
 * connection can clear within a minute.
 */
const loadDirectoryRow = async (symbol: string): Promise<DirectoryLookup> => {
  if (!isSymbolDirectoryConfigured()) return NO_DIRECTORY_LOOKUP;
  try {
    const [match] = await fetchSymbolClassification([symbol]);
    return { row: match ?? null, failed: false };
  } catch (error) {
    const rejected =
      error instanceof SymbolDirectoryError && error.status >= 400 && error.status < 500;
    if (!rejected) logHandledProjectFailure('/api/asset-details', error, { fallback: true });
    return { row: null, failed: !rejected };
  }
};

const toClassification = (
  row: SymbolClassificationMatch | null,
): AssetDetails['classification'] | null =>
  row && (row.sector !== null || row.industry !== null)
    ? { sector: row.sector, industry: row.industry }
    : null;

/**
 * TradingView's type and typespecs for the Metrics menu. Both must be written: a row from a scanner
 * that predates the type fields, or one whose typespecs no identity pass has written yet, is
 * untyped, and the menu must not read `[]` from it (that is a depositary receipt's answer).
 */
const toInstrument = (
  row: SymbolClassificationMatch | null,
): AssetDetails['instrument'] | null =>
  row?.instrumentType != null && row.typespecs !== null
    ? { type: row.instrumentType, typespecs: row.typespecs }
    : null;

/**
 * Performance tiles from the shared Yahoo read, degrading to `null` on its own.
 *
 * Nothing here may fail the route: Yahoo failing already fails it through the currency, and empty
 * candles (or anything else unusable) just leave the block out. `total` comes from the directory
 * row, whose parser already returns `null` unless some period has a value.
 *
 * The kind follows TradingView's type and typespecs from the directory row. Yahoo's
 * `instrumentType` decides only when there is no typed row: the symbol is not in the directory, the
 * lookup failed, the scanner predates the type fields, or no identity pass has written the row's
 * typespecs yet.
 */
const loadPerformance = async (
  market: Promise<YahooChartData>,
  directoryRow: Promise<SymbolClassificationMatch | null>,
): Promise<AssetPerformance | null> => {
  try {
    const [{ candles, meta }, row] = await Promise.all([market, directoryRow]);
    const kind =
      row?.instrumentType != null && row.typespecs !== null
        ? getTradingViewPerformanceKind(row.instrumentType, row.typespecs)
        : getAssetPerformanceKind(meta.instrumentType);
    const price = computeAssetPerformance(candles, kind, meta.exchangeTimezoneName, {
      price: meta.regularMarketPrice,
      // Yahoo sends seconds.
      time: meta.regularMarketTime === undefined ? undefined : meta.regularMarketTime * 1000,
    });
    if (!price) return null;
    const total = kind === 'returns' ? (row?.navTotalReturn ?? null) : null;
    return { kind, price, total };
  } catch (error) {
    logHandledProjectFailure('/api/asset-details', error, { fallback: true });
    return null;
  }
};

const getAssetType = (venue: string): AssetType => {
  if (venue === 'stocks') return 'stock';
  if (venue.includes('futures') || venue.includes('coinm') || venue.includes('inverse'))
    return 'futures';
  return 'crypto';
};

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const venue = searchParams.get('venue') ?? '';
  const symbol = (searchParams.get('symbol') ?? '').toUpperCase();
  const base = (searchParams.get('base') ?? '').toUpperCase();

  if (
    !ASSET_DETAILS_VENUES.has(venue) ||
    !SYMBOL_PATTERN.test(symbol) ||
    !SYMBOL_PATTERN.test(base)
  ) {
    return apiErrorResponse('Invalid asset details request.', 400);
  }

  const key = `${CACHE_VERSION}:${venue}:${symbol}:${base}`;
  const redisKey = `asset-details:${key}`;
  const now = Date.now();
  const assetType = getAssetType(venue);
  const ttl =
    assetType === 'stock'
      ? STOCK_CACHE_MS
      : assetType === 'crypto'
        ? CRYPTO_CACHE_MS
        : FUTURES_CACHE_MS;
  const cached = cache.get(key);
  if (cached && cached.expiresAt > now) {
    return NextResponse.json({ details: cached.details });
  }

  const redisCached = await redisJsonCache.get<AssetDetails>(redisKey);
  if (redisCached) {
    setBoundedCacheEntry(
      cache,
      key,
      { details: redisCached, expiresAt: now + ttl },
      CACHE_MAX_ENTRIES,
    );
    return NextResponse.json({ details: redisCached });
  }

  try {
    // Only equities are classified and have performance tiles; crypto and futures reach this route
    // too and have neither. Started together, so the directory read and the long Yahoo range cost no
    // latency on top of the provider fan-out.
    const market = assetType === 'stock' ? fetchStockMarket(symbol) : null;
    const directory =
      assetType === 'stock' ? loadDirectoryRow(symbol) : Promise.resolve(NO_DIRECTORY_LOOKUP);
    const directoryRow = directory.then((lookup) => lookup.row);
    const [loaded, { row, failed: directoryFailed }, performance] = await Promise.all([
      market
        ? loadStockDetails(symbol, base, market)
        : assetType === 'futures'
          ? loadFuturesDetails(venue, symbol, base)
          : loadCryptoDetails(symbol, base),
      directory,
      market ? loadPerformance(market, directoryRow) : Promise.resolve(null),
    ]);
    const classification = toClassification(row);
    const instrument = toInstrument(row);
    const details: AssetDetails = {
      ...loaded,
      ...(classification ? { classification } : {}),
      ...(instrument ? { instrument } : {}),
      ...(performance ? { performance } : {}),
    };
    // An answer built without the directory row stays out of Redis, so the next request after the
    // in-process minute asks the scanner again instead of serving the fallback for 15 minutes.
    const cacheMs = directoryFailed ? DIRECTORY_FAILURE_CACHE_MS : ttl;
    setBoundedCacheEntry(cache, key, { details, expiresAt: now + cacheMs }, CACHE_MAX_ENTRIES);
    if (!directoryFailed) await redisJsonCache.set(redisKey, details, ttl);

    return NextResponse.json(
      { details },
      {
        headers: {
          'Cache-Control': `s-maxage=${Math.floor(cacheMs / 1000)}, stale-while-revalidate=${Math.floor(cacheMs / 1000)}`,
        },
      },
    );
  } catch (error) {
    if (request.signal.aborted) return new Response(null, { status: 499 });
    logHandledProjectFailure('/api/asset-details', error, { fallback: Boolean(cached), request });
    if (cached) {
      return NextResponse.json({ details: cached.details });
    }
    return apiErrorResponse('Failed to load asset details.', 502);
  }
}
