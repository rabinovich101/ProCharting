import { setBoundedCacheEntry } from '@/lib/redis-cache';
import { fetchYahooChartData, type YahooChartData } from './_lib';

/**
 * The one place an extended-hours chart is fetched.
 *
 * A pre/post print is not in the daily payload — it needs an intraday request with
 * `includePrePost`, per symbol. Both consumers of that print (the SSE relay's `session`
 * event and the watchlist's `extended=1` snapshots) share this module-level cache, so a
 * symbol that is charted *and* watchlisted costs one upstream request, not two.
 *
 * The entry is served while it is either fresh or still in flight, which is what
 * collapses a burst of concurrent subscribers onto a single fetch.
 */

const SESSION_CACHE_TTL_MS = 9_000;
const SESSION_CACHE_MAX_ENTRIES = 200;
const SESSION_LOOKBACK_MS = 24 * 60 * 60 * 1000;

/** `askedAt` is when the provider was asked, which the cache hides from the caller. */
type SessionChart = YahooChartData & { askedAt: number };

const sessionCache = new Map<
  string,
  { expiresAt: number; inFlight: boolean; request: Promise<SessionChart> }
>();

export const loadSessionChartShared = (symbol: string, now: number) => {
  const cached = sessionCache.get(symbol);
  if (cached && (cached.inFlight || cached.expiresAt > now)) return cached.request;

  // A chart with no rows still carries `meta.currentTradingPeriod`, which is all the
  // session label needs. Rejecting it left the relay's `session` event unsent for every
  // symbol every weekend, and for a live symbol whose upstream had gone empty -- so the
  // legend fell back to a green "Market open" glyph beside a price that was months old.
  const request = fetchYahooChartData(symbol, '1m', now, now - SESSION_LOOKBACK_MS, {
    allowEmptyCandles: true,
    includePrePost: true,
  }).then((chart) => ({ ...chart, askedAt: now }));
  const entry = { expiresAt: now + SESSION_CACHE_TTL_MS, inFlight: true, request };
  setBoundedCacheEntry(sessionCache, symbol, entry, SESSION_CACHE_MAX_ENTRIES);
  void request.then(
    () => {
      if (sessionCache.get(symbol) === entry) entry.inFlight = false;
    },
    () => {
      // A failed fetch must not be cached: the next caller has to be able to retry.
      if (sessionCache.get(symbol) === entry) sessionCache.delete(symbol);
    },
  );
  return request;
};
