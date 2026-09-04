import { NextResponse } from 'next/server';

import { redisJsonCache } from '@/lib/redis-cache';
import {
  SymbolDirectoryError,
  isSymbolDirectoryConfigured,
  searchSymbolDirectory,
} from '@/lib/symbol-directory-service';
import { apiErrorResponse } from '@/lib/api-error';
import { fetchYahooSearch, parseYahooSearchResults } from '../../stocks/_lib';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * Symbol search for the chart's search dialog.
 *
 * The local directory answers first because it is the only source fast enough for a keystroke: an
 * indexed lookup against the scanner's snapshot, ranked by market cap. Yahoo is kept for what the
 * US directory does not carry -- indices, international listings, the long tail -- but it is now a
 * fallback rather than the critical path, and its logo enrichment never blocks this response.
 */

const QUERY_MAX_LENGTH = 64;
const RESULT_LIMIT = 30;
const CACHE_TTL_MS = 60_000;
/** Query text is free-form, so the in-process map is bounded rather than unbounded-by-key. */
const CACHE_MAX_ENTRIES = 200;
/**
 * Below this the directory has not really answered the question -- an international listing, an
 * index, a fund it does not carry -- so Yahoo is worth the wait.
 */
const DIRECTORY_THIN_RESULTS = 5;
const YAHOO_FALLBACK_TIMEOUT_MS = 1_500;

export type SymbolSearchKind = 'stock' | 'index';

export interface SymbolSearchResult {
  symbol: string;
  name: string;
  exchange: string;
  kind: SymbolSearchKind;
  iconUrl?: string;
  /** Popularity signal for the client's tiebreak; absent when the source has none. */
  marketCap?: number;
}

interface CacheEntry {
  results: SymbolSearchResult[];
  source: string;
  expiresAt: number;
}

const memoryCache = new Map<string, CacheEntry>();
/** Concurrent identical queries -- the dialog and the identity resolver -- share one lookup. */
const inFlight = new Map<string, Promise<{ results: SymbolSearchResult[]; source: string }>>();

const remember = (key: string, entry: CacheEntry) => {
  memoryCache.delete(key);
  memoryCache.set(key, entry);
  while (memoryCache.size > CACHE_MAX_ENTRIES) {
    const oldest = memoryCache.keys().next();
    if (oldest.done) break;
    memoryCache.delete(oldest.value);
  }
};

const withTimeout = async <T,>(work: Promise<T>, ms: number, fallback: T): Promise<T> => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const guard = new Promise<T>((resolve) => {
    timer = setTimeout(() => resolve(fallback), ms);
  });
  try {
    return await Promise.race([work, guard]);
  } finally {
    clearTimeout(timer);
  }
};

const fetchYahooResults = async (query: string): Promise<SymbolSearchResult[]> => {
  const results = parseYahooSearchResults(await fetchYahooSearch(query));
  return results.map((result) => ({
    symbol: result.symbol,
    name: result.name,
    exchange: result.exchange,
    kind: result.kind,
  }));
};

/**
 * Directory rows first, in the order the service ranked them, then any Yahoo row the directory did
 * not already have. Order is the product here, so the merge appends rather than interleaves.
 */
const mergeResults = (
  primary: readonly SymbolSearchResult[],
  extra: readonly SymbolSearchResult[],
): SymbolSearchResult[] => {
  const seen = new Set(primary.map((result) => result.symbol));
  return [
    ...primary,
    ...extra.filter((result) => !seen.has(result.symbol)),
  ].slice(0, RESULT_LIMIT);
};

/** Distinguishes "the provider found nothing" from "the provider did not answer". */
const UNAVAILABLE = Symbol('unavailable');

const lookup = async (query: string): Promise<{ results: SymbolSearchResult[]; source: string }> => {
  let directory: SymbolSearchResult[] = [];
  let directoryFailed = !isSymbolDirectoryConfigured();

  if (!directoryFailed) {
    try {
      const found = await searchSymbolDirectory(query, { limit: RESULT_LIMIT });
      directory = found.results.map((match) => ({
        symbol: match.symbol,
        name: match.name,
        exchange: match.exchange,
        kind: 'stock' as const,
        ...(match.iconUrl ? { iconUrl: match.iconUrl } : {}),
        ...(match.marketCap !== null ? { marketCap: match.marketCap } : {}),
      }));
    } catch (error) {
      // A directory outage degrades search to its previous behaviour; it never fails the request.
      directoryFailed = true;
      if (!(error instanceof SymbolDirectoryError)) throw error;
    }
  }

  if (!directoryFailed && directory.length >= DIRECTORY_THIN_RESULTS) {
    return { results: directory, source: 'directory' };
  }

  const outcome = await withTimeout<SymbolSearchResult[] | typeof UNAVAILABLE>(
    fetchYahooResults(query).catch(() => UNAVAILABLE),
    YAHOO_FALLBACK_TIMEOUT_MS,
    UNAVAILABLE,
  );
  const yahooFailed = outcome === UNAVAILABLE;
  const yahoo = yahooFailed ? [] : outcome;

  // A query that genuinely matches nothing is an answer, not a failure -- returning an error here
  // would make "no such ticker" look identical to an outage and send the caller off to ask again.
  // Only a request no source could answer is a failure.
  if (directoryFailed && yahooFailed) {
    throw new Error('No symbol source answered.');
  }

  return {
    results: mergeResults(directory, yahoo),
    // `yahoo` in the source tells the caller the long-tail hop is done, so it does not repeat it.
    source: directoryFailed ? 'yahoo' : yahooFailed ? 'directory' : 'directory+yahoo',
  };
};

export async function GET(request: Request) {
  const query = (new URL(request.url).searchParams.get('q') ?? '').trim().slice(0, QUERY_MAX_LENGTH);
  if (query.length === 0) {
    return NextResponse.json({ results: [], source: 'empty' });
  }

  const cacheKey = query.toUpperCase();
  const now = Date.now();
  const cached = memoryCache.get(cacheKey);
  if (cached && cached.expiresAt > now) {
    return NextResponse.json({ results: cached.results, source: cached.source });
  }

  const redisKey = `symbols:search:v1:${cacheKey}`;
  const redisCached = await redisJsonCache.get<{ results: SymbolSearchResult[]; source: string }>(
    redisKey,
  );
  if (redisCached) {
    remember(cacheKey, { ...redisCached, expiresAt: now + CACHE_TTL_MS });
    return NextResponse.json(redisCached);
  }

  let pending = inFlight.get(cacheKey);
  if (!pending) {
    pending = lookup(query).finally(() => inFlight.delete(cacheKey));
    inFlight.set(cacheKey, pending);
  }

  try {
    const payload = await pending;
    remember(cacheKey, { ...payload, expiresAt: Date.now() + CACHE_TTL_MS });
    await redisJsonCache.set(redisKey, payload, CACHE_TTL_MS);
    return NextResponse.json(payload);
  } catch {
    // A stale answer is a better search box than an error the user cannot act on.
    if (cached) return NextResponse.json({ results: cached.results, source: cached.source });
    return apiErrorResponse('Failed to search symbols.', 502);
  }
}
