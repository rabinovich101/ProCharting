import { NextResponse } from 'next/server';
import { redisJsonCache, setBoundedCacheEntry } from '@/lib/redis-cache';

const FINNHUB_PROFILE_URL = 'https://finnhub.io/api/v1/stock/profile2';
const CACHE_TTL_MS = 24 * 60 * 60 * 1000; // company profiles rarely change
const SYMBOL_PATTERN = /^[A-Z]{1,5}(?:\.[A-Z])?$/;

interface StockProfile {
  name: string;
  logo: string;
  exchange: string;
  currency: string;
}

const cache = new Map<string, { fetchedAt: number; profile: StockProfile | null }>();
// One entry per symbol ever requested, held for a 24h TTL.
const CACHE_MAX_ENTRIES = 1000;

export async function GET(request: Request) {
  const apiKey = process.env.FINNHUB_API_KEY;
  if (!apiKey) {
    return NextResponse.json({ error: 'Finnhub API key is not configured on the server.' }, { status: 500 });
  }

  const { searchParams } = new URL(request.url);
  const symbol = (searchParams.get('symbol') || '').toUpperCase();

  if (!SYMBOL_PATTERN.test(symbol)) {
    return NextResponse.json({ error: 'Invalid stock symbol.' }, { status: 400 });
  }

  const cached = cache.get(symbol);
  const now = Date.now();
  if (cached && cached.fetchedAt + CACHE_TTL_MS > now) {
    return NextResponse.json({ profile: cached.profile });
  }

  const redisCached = await redisJsonCache.get<{ profile: StockProfile | null }>(
    `finnhub:profile:${symbol}`,
  );
  if (redisCached) {
    setBoundedCacheEntry(cache, symbol, { fetchedAt: now, profile: redisCached.profile }, CACHE_MAX_ENTRIES);
    return NextResponse.json({ profile: redisCached.profile });
  }

  try {
    const url = `${FINNHUB_PROFILE_URL}?symbol=${symbol}&token=${apiKey}`;
    const response = await fetch(url, { cache: 'no-store' });
    const data = await response.json();

    if (!response.ok) {
      return NextResponse.json(
        { error: data?.error || 'Finnhub returned an error response.' },
        { status: response.status }
      );
    }

    // Finnhub returns 200 with an empty object for unrecognized symbols rather than a 404.
    const isEmpty = !data || Object.keys(data).length === 0;
    const profile: StockProfile | null = isEmpty
      ? null
      : {
          name: String(data.name ?? symbol),
          logo: String(data.logo ?? ''),
          exchange: String(data.exchange ?? ''),
          currency: String(data.currency ?? ''),
        };

    setBoundedCacheEntry(cache, symbol, { fetchedAt: now, profile }, CACHE_MAX_ENTRIES);
    await redisJsonCache.set(`finnhub:profile:${symbol}`, { profile }, CACHE_TTL_MS);

    return NextResponse.json({ profile });
  } catch {
    if (cached) {
      return NextResponse.json({ profile: cached.profile });
    }

    return NextResponse.json({ error: 'Failed to fetch company profile.' }, { status: 502 });
  }
}
