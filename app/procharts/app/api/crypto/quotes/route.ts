import { NextResponse } from 'next/server';
import { redisJsonCache, setBoundedCacheEntry } from '@/lib/redis-cache';
import { apiErrorResponse } from '@/lib/api-error';

// One quote endpoint for every crypto venue the app charts. Before this, only
// Binance spot had a quote source (`/api/binance/ticker24`), so a watchlist row on
// Binance futures, COIN-M or any Bybit category had nothing to refresh it — it sat
// at whatever value first populated it. The `/tickers` routes are symbol catalogs
// (exchangeInfo listings), not prices, so they could not fill that role.

const CACHE_MS = 4000;
const MAX_SYMBOLS = 60;

type CryptoVenue =
  | 'binance-spot'
  | 'binance-futures'
  | 'binance-coinm'
  | 'bybit-spot'
  | 'bybit-futures'
  | 'bybit-inverse';

interface QuoteEntry {
  symbol: string;
  lastPrice: number;
  priceChange: number;
  priceChangePercent: number;
  highPrice: number;
  lowPrice: number;
  volume: number;
  quoteVolume: number;
}

const BYBIT_CATEGORY: Record<string, string> = {
  'bybit-spot': 'spot',
  'bybit-futures': 'linear',
  'bybit-inverse': 'inverse',
};

const isCryptoVenue = (value: string): value is CryptoVenue =>
  value === 'binance-spot' ||
  value === 'binance-futures' ||
  value === 'binance-coinm' ||
  value === 'bybit-spot' ||
  value === 'bybit-futures' ||
  value === 'bybit-inverse';

const num = (value: unknown) => {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
};

// Binance spot takes an explicit symbol list; the other Binance products only accept
// a single symbol or the full book, so those fetch everything once and filter here —
// the 4s cache keeps that to at most one upstream call per venue per tick.
const fetchBinance = async (baseUrl: string, symbols: string[], multi: boolean) => {
  const url = multi
    ? `${baseUrl}?symbols=${encodeURIComponent(JSON.stringify(symbols))}`
    : baseUrl;
  const response = await fetch(url, { cache: 'no-store' });
  const data = await response.json();
  if (!response.ok) throw new Error(data?.msg || 'Upstream error.');

  const wanted = new Set(symbols);
  return (Array.isArray(data) ? data : [data])
    .filter((entry) => wanted.has(String(entry?.symbol ?? '')))
    .map(
      (entry): QuoteEntry => ({
        symbol: String(entry.symbol ?? ''),
        lastPrice: num(entry.lastPrice),
        priceChange: num(entry.priceChange),
        priceChangePercent: num(entry.priceChangePercent),
        highPrice: num(entry.highPrice),
        lowPrice: num(entry.lowPrice),
        volume: num(entry.volume),
        quoteVolume: num(entry.quoteVolume ?? entry.baseVolume),
      })
    );
};

const fetchBybit = async (category: string, symbols: string[]) => {
  const response = await fetch(`https://api.bybit.com/v5/market/tickers?category=${category}`, {
    cache: 'no-store',
  });
  const data = await response.json();
  if (!response.ok || data?.retCode !== 0) throw new Error(data?.retMsg || 'Upstream error.');

  const wanted = new Set(symbols);
  return (Array.isArray(data?.result?.list) ? data.result.list : [])
    .filter((entry: Record<string, unknown>) => wanted.has(String(entry?.symbol ?? '')))
    .map((entry: Record<string, unknown>): QuoteEntry => {
      const lastPrice = num(entry.lastPrice);
      const previous = num(entry.prevPrice24h);
      return {
        symbol: String(entry.symbol ?? ''),
        lastPrice,
        // Bybit reports a fraction (-0.0002), not a percent, and gives the previous
        // close rather than the delta — derive both to match the Binance shape.
        priceChange: previous > 0 ? lastPrice - previous : 0,
        priceChangePercent: num(entry.price24hPcnt) * 100,
        highPrice: num(entry.highPrice24h),
        lowPrice: num(entry.lowPrice24h),
        volume: num(entry.volume24h),
        quoteVolume: num(entry.turnover24h),
      };
    });
};

const loadQuotes = (venue: CryptoVenue, symbols: string[]) => {
  if (venue === 'binance-spot') {
    return fetchBinance('https://api.binance.com/api/v3/ticker/24hr', symbols, true);
  }
  if (venue === 'binance-futures') {
    return fetchBinance('https://fapi.binance.com/fapi/v1/ticker/24hr', symbols, false);
  }
  if (venue === 'binance-coinm') {
    return fetchBinance('https://dapi.binance.com/dapi/v1/ticker/24hr', symbols, false);
  }
  return fetchBybit(BYBIT_CATEGORY[venue]!, symbols);
};

const memoryCache = new Map<string, { expiresAt: number; entries: QuoteEntry[] }>();
// The key is the full requested symbol list, so distinct watchlists mint distinct keys
// and the key space is effectively unbounded without this cap.
const MEMORY_CACHE_MAX_ENTRIES = 200;

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const venue = (searchParams.get('venue') ?? '').trim();
  const symbols = (searchParams.get('symbols') ?? '')
    .split(',')
    .map((symbol) => symbol.trim().toUpperCase())
    // `\p{Lo}` admits Binance's CJK listings (牛来USDT); those letters are caseless.
    .filter((symbol) => /^[A-Z0-9_\p{Lo}]{3,30}$/u.test(symbol))
    .slice(0, MAX_SYMBOLS);

  if (!isCryptoVenue(venue)) {
    return apiErrorResponse('Unknown venue.', 400);
  }
  if (symbols.length === 0) {
    return apiErrorResponse('Provide symbols as a comma separated list.', 400);
  }

  const key = `${venue}:${symbols.join(',')}`;
  const now = Date.now();

  const cached = memoryCache.get(key);
  if (cached && cached.expiresAt > now) {
    return NextResponse.json({ tickers: cached.entries });
  }

  const redisCached = await redisJsonCache.get<QuoteEntry[]>(`crypto:quotes:${key}`);
  if (redisCached) {
    setBoundedCacheEntry(memoryCache, key, { expiresAt: now + CACHE_MS, entries: redisCached }, MEMORY_CACHE_MAX_ENTRIES);
    return NextResponse.json({ tickers: redisCached });
  }

  try {
    const entries = await loadQuotes(venue, symbols);
    setBoundedCacheEntry(memoryCache, key, { expiresAt: now + CACHE_MS, entries }, MEMORY_CACHE_MAX_ENTRIES);
    await redisJsonCache.set(`crypto:quotes:${key}`, entries, CACHE_MS);
    return NextResponse.json({ tickers: entries });
  } catch {
    // Serving the last good values beats blanking the watchlist on a blip. `stale` keeps them
    // from replacing a streamed price that is newer.
    if (cached) return NextResponse.json({ tickers: cached.entries, stale: true });
    return apiErrorResponse('Failed to fetch venue quotes.', 502);
  }
}
