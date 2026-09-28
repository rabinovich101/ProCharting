import { NextResponse } from 'next/server';
import { ASSET_DETAILS_VENUES, type AssetDetails, type AssetType } from '@/lib/assetDetails';
import {
  normalizeCryptoDetails,
  normalizeFuturesDetails,
  normalizeStockDetails,
} from '@/lib/assetDetailsProviders';
import { redisJsonCache, setBoundedCacheEntry } from '@/lib/redis-cache';
import { fetchSymbolClassification } from '@/lib/symbol-directory-service';
import { apiErrorResponse } from '@/lib/api-error';
import { fetchYahooChartData } from '../stocks/_lib';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const STOCK_CACHE_MS = 15 * 60 * 1000;
const STOCK_IDENTITY_LOOKBACK_MS = 7 * 24 * 60 * 60 * 1000;
const CRYPTO_CACHE_MS = 60 * 1000;
const FUTURES_CACHE_MS = 15 * 1000;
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
// v4 adds `classification`; a v3 entry has none, and serving one would render the fallback line
// for the whole 15 minutes of its TTL.
const CACHE_VERSION = 'v4';

const fetchJson = async (url: string | URL): Promise<unknown> => {
  const response = await fetch(url, { cache: 'no-store' });
  const data = await response.json();
  if (!response.ok) {
    throw new Error(`Provider returned ${response.status}.`);
  }
  return data;
};

const loadStockDetails = async (symbol: string, base: string): Promise<AssetDetails> => {
  const apiKey = process.env.FINNHUB_API_KEY;
  if (!apiKey) throw new Error('Finnhub API key is not configured.');

  const profileUrl = new URL('https://finnhub.io/api/v1/stock/profile2');
  profileUrl.searchParams.set('symbol', symbol);
  profileUrl.searchParams.set('token', apiKey);
  const metricUrl = new URL('https://finnhub.io/api/v1/stock/metric');
  metricUrl.searchParams.set('symbol', symbol);
  metricUrl.searchParams.set('metric', 'all');
  metricUrl.searchParams.set('token', apiKey);

  const marketEndTime = Date.now();
  const [profilePayload, metricResult, marketResult] = await Promise.all([
    fetchJson(profileUrl),
    fetchJson(metricUrl).catch(() => ({})),
    fetchYahooChartData(symbol, '1d', marketEndTime, marketEndTime - STOCK_IDENTITY_LOOKBACK_MS, {
      allowEmptyCandles: true,
    }),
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

/**
 * Classification is fetched beside the provider call, never inside it.
 *
 * `loadStockDetails` throws when Finnhub is unconfigured or failing, and the route answers 502. If
 * this lookup lived in there, a Finnhub outage would also hide a sector already sitting in our own
 * database. Failures degrade to `null`, which the details pane renders as its per-asset-class
 * fallback -- exactly the behaviour that shipped before classification existed.
 */
const loadClassification = async (
  symbol: string,
): Promise<AssetDetails['classification'] | null> => {
  try {
    const [match] = await fetchSymbolClassification([symbol]);
    if (!match || (match.sector === null && match.industry === null)) return null;
    return { sector: match.sector, industry: match.industry };
  } catch {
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

  if (!ASSET_DETAILS_VENUES.has(venue) || !SYMBOL_PATTERN.test(symbol) || !SYMBOL_PATTERN.test(base)) {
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
    setBoundedCacheEntry(cache, key, { details: redisCached, expiresAt: now + ttl }, CACHE_MAX_ENTRIES);
    return NextResponse.json({ details: redisCached });
  }

  try {
    // In parallel, so the classification read costs no latency on top of the provider fan-out.
    const [loaded, classification] = await Promise.all([
      assetType === 'stock'
        ? loadStockDetails(symbol, base)
        : assetType === 'futures'
          ? loadFuturesDetails(venue, symbol, base)
          : loadCryptoDetails(symbol, base),
      // Only equities are classified; crypto and futures reach this route too and have no sector.
      assetType === 'stock' ? loadClassification(symbol) : Promise.resolve(null),
    ]);
    const details: AssetDetails = classification ? { ...loaded, classification } : loaded;
    setBoundedCacheEntry(cache, key, { details, expiresAt: now + ttl }, CACHE_MAX_ENTRIES);
    await redisJsonCache.set(redisKey, details, ttl);

    return NextResponse.json(
      { details },
      {
        headers: {
          'Cache-Control': `s-maxage=${Math.floor(ttl / 1000)}, stale-while-revalidate=${Math.floor(ttl / 1000)}`,
        },
      },
    );
  } catch {
    if (cached) {
      return NextResponse.json({ details: cached.details });
    }
    return apiErrorResponse('Failed to load asset details.', 502);
  }
}
