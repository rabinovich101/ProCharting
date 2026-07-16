import { NextResponse } from 'next/server';
import { redisJsonCache } from '@/lib/redis-cache';
import {
  fetchTradingViewSearchLogoUrls,
  fetchYahooSearch,
  parseYahooSearchResults,
  type YahooSearchResult,
} from '../_lib';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const CACHE_TTL_MS = 5 * 60 * 1000;
let cache: { query: string; fetchedAt: number; results: YahooSearchResult[] } | null = null;

export async function GET(request: Request) {
  const query = (new URL(request.url).searchParams.get('q') ?? '').trim();
  if (query.length === 0) {
    return NextResponse.json({ results: [] });
  }

  const cacheKey = query.toUpperCase();
  const now = Date.now();
  if (cache?.query === cacheKey && cache.fetchedAt + CACHE_TTL_MS > now) {
    return NextResponse.json({ results: cache.results });
  }

  const redisCached = await redisJsonCache.get<YahooSearchResult[]>(`stocks:search:v2:${cacheKey}`);
  if (redisCached) {
    cache = { query: cacheKey, fetchedAt: now, results: redisCached };
    return NextResponse.json({ results: redisCached });
  }

  try {
    const yahooResults = parseYahooSearchResults(await fetchYahooSearch(query));
    let iconUrls: Record<string, string> = {};
    try {
      iconUrls = await fetchTradingViewSearchLogoUrls(yahooResults);
    } catch {
      // Identity enrichment is best-effort; Yahoo search results remain usable.
    }
    const results = yahooResults.map((result) => ({
      ...result,
      ...(iconUrls[result.symbol] ? { iconUrl: iconUrls[result.symbol] } : {}),
    }));
    cache = { query: cacheKey, fetchedAt: now, results };
    await redisJsonCache.set(`stocks:search:v2:${cacheKey}`, results, CACHE_TTL_MS);
    return NextResponse.json({ results });
  } catch {
    if (cache?.query === cacheKey) {
      return NextResponse.json({ results: cache.results });
    }

    return NextResponse.json(
      { error: 'Failed to search Yahoo Finance stock symbols.' },
      { status: 502 },
    );
  }
}
