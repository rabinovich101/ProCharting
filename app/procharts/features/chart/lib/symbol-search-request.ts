/**
 * The network half of symbol search: what to ask, when, and what not to ask twice.
 *
 * Previously every keystroke restarted a 300 ms timer around an unabortable Yahoo round trip with
 * no memory, so retyping a ticker re-paid the full latency and the dialog flipped back to
 * "Searching…" for a query it had already answered.
 */

export interface RemoteSymbolResult {
  symbol: string;
  name: string;
  exchange: string;
  kind?: 'stock' | 'index';
  iconUrl?: string;
  /** Popularity signal, present only on directory rows. */
  marketCap?: number;
}

/**
 * The local directory answers in tens of milliseconds, so the debounce only needs to coalesce a
 * burst of keystrokes rather than to shield an expensive provider call.
 */
export const SYMBOL_SEARCH_DEBOUNCE_MS = 120;

/**
 * Above this the directory has answered the question. Below it the query is likely an index, an
 * international listing or a fund the US directory does not carry, which is what Yahoo is for.
 */
export const SYMBOL_SEARCH_SUFFICIENT_RESULTS = 10;

/** A resolved query stays merged in the catalog, so re-asking only makes the status flicker. */
const RESOLVED_TTL_MS = 5 * 60_000;
const RESOLVED_MAX_ENTRIES = 200;

const resolvedAt = new Map<string, number>();

const cacheKey = (query: string) => query.trim().toUpperCase();

export const isSymbolSearchResolved = (query: string, now = Date.now()) => {
  const at = resolvedAt.get(cacheKey(query));
  if (at === undefined) return false;
  if (at + RESOLVED_TTL_MS <= now) {
    resolvedAt.delete(cacheKey(query));
    return false;
  }
  return true;
};

export const rememberSymbolSearch = (query: string, now = Date.now()) => {
  const key = cacheKey(query);
  resolvedAt.delete(key);
  resolvedAt.set(key, now);
  while (resolvedAt.size > RESOLVED_MAX_ENTRIES) {
    const oldest = resolvedAt.keys().next();
    if (oldest.done) break;
    resolvedAt.delete(oldest.value);
  }
};

/** Test seam; the map is module state that outlives any one dialog. */
export const forgetSymbolSearches = () => resolvedAt.clear();

const isResult = (value: unknown): value is RemoteSymbolResult =>
  typeof value === 'object' &&
  value !== null &&
  typeof (value as RemoteSymbolResult).symbol === 'string' &&
  typeof (value as RemoteSymbolResult).name === 'string' &&
  typeof (value as RemoteSymbolResult).exchange === 'string';

export interface SymbolSearchResponse {
  results: RemoteSymbolResult[];
  /**
   * Which sources answered. `/api/symbols/search` merges Yahoo itself when the directory comes back
   * thin, and says so here — without that the caller would pay for the same long-tail hop twice.
   */
  source: string;
}

/**
 * Reads one search endpoint. A non-OK response is an empty result rather than a throw: search
 * enrichment is best effort, and the curated catalog still answers.
 */
export const fetchSymbolSearchResults = async (
  endpoint: string,
  query: string,
  signal?: AbortSignal,
): Promise<SymbolSearchResponse> => {
  const response = await fetch(`${endpoint}?q=${encodeURIComponent(query)}`, { signal });
  if (!response.ok) return { results: [], source: '' };

  const payload = (await response.json()) as { results?: unknown; source?: unknown } | null;
  const results = Array.isArray(payload?.results) ? payload.results.filter(isResult) : [];
  return { results, source: typeof payload?.source === 'string' ? payload.source : '' };
};

/** True when the response already includes the long-tail provider, so a second hop adds nothing. */
export const coversLongTail = (response: SymbolSearchResponse) =>
  response.source.includes('yahoo') ||
  response.results.length >= SYMBOL_SEARCH_SUFFICIENT_RESULTS;
