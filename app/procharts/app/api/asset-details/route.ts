import { NextResponse } from 'next/server';
import type { AssetDetails, AssetType } from '@/lib/assetDetails';
import {
  normalizeCryptoDetails,
  normalizeFuturesDetails,
  normalizeStockDetails,
} from '@/lib/assetDetailsProviders';
import { redisJsonCache, setBoundedCacheEntry } from '@/lib/redis-cache';
import { fetchYahooChartData } from '../stocks/_lib';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const STOCK_CACHE_MS = 15 * 60 * 1000;
const STOCK_IDENTITY_LOOKBACK_MS = 7 * 24 * 60 * 60 * 1000;
const CRYPTO_CACHE_MS = 60 * 1000;
const FUTURES_CACHE_MS = 15 * 1000;
const SYMBOL_PATTERN = /^[A-Z0-9.]{1,30}$/;
const ALLOWED_VENUES = new Set([
  'stocks',
  'binance-spot',
  'bybit-spot',
  'binance-futures',
  'binance-coinm',
  'bybit-futures',
  'bybit-inverse',
]);

const cache = new Map<string, { details: AssetDetails; expiresAt: number }>();
// Keyed by version+venue+symbol+base, so rule changes cannot reuse older normalized entries.
const CACHE_MAX_ENTRIES = 500;
const CACHE_VERSION = 'v3';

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

  if (!ALLOWED_VENUES.has(venue) || !SYMBOL_PATTERN.test(symbol) || !SYMBOL_PATTERN.test(base)) {
    return NextResponse.json({ error: 'Invalid asset details request.' }, { status: 400 });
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
    const details =
      assetType === 'stock'
        ? await loadStockDetails(symbol, base)
        : assetType === 'futures'
          ? await loadFuturesDetails(venue, symbol, base)
          : await loadCryptoDetails(symbol, base);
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
    return NextResponse.json({ error: 'Failed to load asset details.' }, { status: 502 });
  }
}
