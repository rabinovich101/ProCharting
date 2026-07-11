import { NextResponse } from 'next/server';
import { redisJsonCache } from '@/lib/redis-cache';
import { fetchYahooSearch, isValidStockSymbol, normalizeStockSymbol } from '../_lib';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const CACHE_TTL_MS = 5 * 60 * 1000;
const MAX_RESULTS = 30;

interface YahooSearchQuote {
  symbol?: unknown;
  quoteType?: unknown;
  shortname?: unknown;
  longname?: unknown;
  exchDisp?: unknown;
  exchange?: unknown;
}

let cache: { query: string; fetchedAt: number; results: StockSearchResult[] } | null = null;

interface StockSearchResult {
  symbol: string;
  name: string;
  exchange: string;
}

const parseSearchResults = (payload: unknown): StockSearchResult[] => {
  if (!payload || typeof payload !== 'object') return [];

  const quotes = (payload as { quotes?: unknown }).quotes;
  if (!Array.isArray(quotes)) return [];

  const seen = new Set<string>();
  return quotes
    .reduce<StockSearchResult[]>((results, rawQuote) => {
      if (!rawQuote || typeof rawQuote !== 'object') return results;

      const quote = rawQuote as YahooSearchQuote;
      const rawSymbol = typeof quote.symbol === 'string' ? normalizeStockSymbol(quote.symbol) : '';
      const quoteType = typeof quote.quoteType === 'string' ? quote.quoteType : '';
      if (
        !isValidStockSymbol(rawSymbol) ||
        !['EQUITY', 'ETF'].includes(quoteType) ||
        seen.has(rawSymbol)
      ) {
        return results;
      }

      seen.add(rawSymbol);
      const name =
        (typeof quote.longname === 'string' && quote.longname) ||
        (typeof quote.shortname === 'string' && quote.shortname) ||
        rawSymbol;
      const exchange =
        (typeof quote.exchDisp === 'string' && quote.exchDisp) ||
        (typeof quote.exchange === 'string' && quote.exchange) ||
        'Yahoo Finance';

      results.push({ symbol: rawSymbol, name, exchange });
      return results;
    }, [])
    .slice(0, MAX_RESULTS);
};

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

  const redisCached = await redisJsonCache.get<StockSearchResult[]>(`stocks:search:${cacheKey}`);
  if (redisCached) {
    cache = { query: cacheKey, fetchedAt: now, results: redisCached };
    return NextResponse.json({ results: redisCached });
  }

  try {
    const results = parseSearchResults(await fetchYahooSearch(query));
    cache = { query: cacheKey, fetchedAt: now, results };
    await redisJsonCache.set(`stocks:search:${cacheKey}`, results, CACHE_TTL_MS);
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
