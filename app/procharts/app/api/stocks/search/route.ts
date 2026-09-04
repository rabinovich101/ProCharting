import { NextResponse } from 'next/server';
import { redisJsonCache } from '@/lib/redis-cache';
import { apiErrorResponse } from '@/lib/api-error';
import {
  SEARCH_LOGO_TIMEOUT_MS,
  fetchTradingViewSearchLogoUrls,
  fetchYahooSearch,
  parseYahooSearchResults,
  type YahooSearchResult,
} from '../_lib';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * Yahoo-backed symbol lookup. Still the authority for exact identity of a single stock symbol and
 * the long tail `/api/symbols/search` cannot answer from the local directory -- indices,
 * international listings -- so it has to be fast even though it is no longer the first hop.
 */

const CACHE_TTL_MS = 5 * 60 * 1000;
/**
 * Query text is free-form and a caller types a new prefix per keystroke, so the in-process cache is
 * a bounded LRU. It used to be a single slot, which meant `A` -> `AA` -> `AAP` evicted each
 * previous entry and every keystroke was a cold miss.
 */
const CACHE_MAX_ENTRIES = 200;

interface CacheEntry {
  results: YahooSearchResult[];
  fetchedAt: number;
}

const memoryCache = new Map<string, CacheEntry>();
/** The dialog and the active-symbol identity resolver ask for the same ticker; they share a call. */
const inFlight = new Map<string, Promise<YahooSearchResult[]>>();

const remember = (key: string, results: YahooSearchResult[]) => {
  memoryCache.delete(key);
  memoryCache.set(key, { results, fetchedAt: Date.now() });
  while (memoryCache.size > CACHE_MAX_ENTRIES) {
    const oldest = memoryCache.keys().next();
    if (oldest.done) break;
    memoryCache.delete(oldest.value);
  }
};

const withIcons = (results: readonly YahooSearchResult[], iconUrls: Record<string, string>) =>
  results.map((result) => ({
    ...result,
    ...(iconUrls[result.symbol] ? { iconUrl: iconUrls[result.symbol] } : {}),
  }));

const lookup = async (query: string, cacheKey: string): Promise<YahooSearchResult[]> => {
  const yahooResults = parseYahooSearchResults(await fetchYahooSearch(query));

  // Identity enrichment is decoration on a keystroke path, so the response waits only a short
  // budget for it. The request itself runs on to completion in the background and writes the
  // enriched payload to the shared cache, so the logos land on the next ask rather than never.
  const iconLookup = fetchTradingViewSearchLogoUrls(yahooResults).catch(
    (): Record<string, string> => ({}),
  );

  let settled = false;
  void iconLookup.then((iconUrls) => {
    if (settled || Object.keys(iconUrls).length === 0) return;
    const enriched = withIcons(yahooResults, iconUrls);
    remember(cacheKey, enriched);
    void redisJsonCache.set(`stocks:search:v4:${cacheKey}`, enriched, CACHE_TTL_MS);
  });

  let budget: ReturnType<typeof setTimeout> | undefined;
  const iconUrls = await Promise.race([
    iconLookup,
    new Promise<Record<string, string>>((resolve) => {
      budget = setTimeout(() => resolve({}), SEARCH_LOGO_TIMEOUT_MS);
    }),
  ]);
  clearTimeout(budget);
  settled = true;

  const results = withIcons(yahooResults, iconUrls);
  remember(cacheKey, results);
  await redisJsonCache.set(`stocks:search:v4:${cacheKey}`, results, CACHE_TTL_MS);
  return results;
};

export async function GET(request: Request) {
  const query = (new URL(request.url).searchParams.get('q') ?? '').trim();
  if (query.length === 0) {
    return NextResponse.json({ results: [] });
  }

  const cacheKey = query.toUpperCase();
  const now = Date.now();
  const cached = memoryCache.get(cacheKey);
  if (cached && cached.fetchedAt + CACHE_TTL_MS > now) {
    return NextResponse.json({ results: cached.results });
  }

  const redisCached = await redisJsonCache.get<YahooSearchResult[]>(`stocks:search:v4:${cacheKey}`);
  if (redisCached) {
    remember(cacheKey, redisCached);
    return NextResponse.json({ results: redisCached });
  }

  let pending = inFlight.get(cacheKey);
  if (!pending) {
    pending = lookup(query, cacheKey).finally(() => inFlight.delete(cacheKey));
    inFlight.set(cacheKey, pending);
  }

  try {
    return NextResponse.json({ results: await pending });
  } catch {
    // A stale answer beats an error the caller cannot act on.
    if (cached) return NextResponse.json({ results: cached.results });

    return apiErrorResponse('Failed to search stock symbols.', 502);
  }
}
