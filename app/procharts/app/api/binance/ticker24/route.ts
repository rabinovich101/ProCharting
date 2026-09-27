import { NextResponse } from 'next/server';
import { redisJsonCache } from '@/lib/redis-cache';
import { apiErrorResponse } from '@/lib/api-error';

const BINANCE_TICKER_24H_URL = 'https://api.binance.com/api/v3/ticker/24hr';
const MAX_SYMBOLS = 40;
const CACHE_MS = 4000;

interface Ticker24Entry {
  symbol: string;
  lastPrice: number;
  priceChange: number;
  priceChangePercent: number;
  highPrice: number;
  lowPrice: number;
  volume: number;
  quoteVolume: number;
}

let cache: { key: string; expiresAt: number; entries: Ticker24Entry[] } | null = null;

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const symbols = (searchParams.get('symbols') ?? '')
    .split(',')
    .map((symbol) => symbol.trim().toUpperCase())
    // `\p{Lo}` admits Binance's CJK listings (牛来USDT); those letters are caseless. The floor
    // is the shortest TRADING spot listing (REU, 3), the same as `/api/binance`.
    .filter((symbol) => /^[A-Z0-9\p{Lo}]{3,20}$/u.test(symbol))
    .slice(0, MAX_SYMBOLS);

  if (symbols.length === 0) {
    return apiErrorResponse('Provide symbols as a comma separated list.', 400);
  }

  const key = symbols.join(',');
  const now = Date.now();

  if (cache && cache.key === key && cache.expiresAt > now) {
    return NextResponse.json({ tickers: cache.entries });
  }

  const redisCached = await redisJsonCache.get<Ticker24Entry[]>(`binance:ticker24:${key}`);
  if (redisCached) {
    cache = { key, expiresAt: now + CACHE_MS, entries: redisCached };
    return NextResponse.json({ tickers: redisCached });
  }

  try {
    const url = `${BINANCE_TICKER_24H_URL}?symbols=${encodeURIComponent(JSON.stringify(symbols))}`;
    const response = await fetch(url, { cache: 'no-store' });
    const data = await response.json();

    if (!response.ok) {
      return apiErrorResponse(data?.msg || 'Binance returned an error response.', response.status);
    }

    const entries: Ticker24Entry[] = (Array.isArray(data) ? data : []).map((entry) => ({
      symbol: String(entry.symbol ?? ''),
      lastPrice: Number(entry.lastPrice ?? 0),
      priceChange: Number(entry.priceChange ?? 0),
      priceChangePercent: Number(entry.priceChangePercent ?? 0),
      highPrice: Number(entry.highPrice ?? 0),
      lowPrice: Number(entry.lowPrice ?? 0),
      volume: Number(entry.volume ?? 0),
      quoteVolume: Number(entry.quoteVolume ?? 0),
    }));

    cache = { key, expiresAt: now + CACHE_MS, entries };
    await redisJsonCache.set(`binance:ticker24:${key}`, entries, CACHE_MS);

    return NextResponse.json({ tickers: entries });
  } catch {
    if (cache && cache.key === key) {
      return NextResponse.json({ tickers: cache.entries });
    }

    return apiErrorResponse('Failed to fetch Binance 24h tickers.', 502);
  }
}
