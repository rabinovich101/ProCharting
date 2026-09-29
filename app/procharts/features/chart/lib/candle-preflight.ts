/**
 * Starts the first candle request before React hydrates.
 *
 * Nothing in the chart asks for OHLC until the bundle has downloaded, hydrated,
 * and run the bootstrap effect — measured at ~240 ms on localhost with a warm
 * cache, and materially worse on a real connection. The pane's symbol and
 * timeframe live in `localStorage`, not the URL, so the server cannot render the
 * request either.
 *
 * An inline tag in the document can, though: `localStorage` is synchronously
 * readable from a parser-blocking script, so the request leaves the browser
 * while the bundle is still downloading. Rather than re-deriving the URL — which
 * would mean reimplementing venue routing, bar density and indicator warmup in
 * a dependency-free string — the transport records the exact URL of each
 * latest-N load, and the tag replays it. The chart's symbol, timeframe and pane
 * width rarely change between loads, so the replay almost always matches.
 * A first visit to the bare homepage can start the default request without
 * storage; deep links retain the normal client-side routing decisions.
 *
 * Adoption requires a byte-exact URL match, so a miss can only ever cost one
 * unused request; it can never feed a pane the wrong series.
 */

export const CANDLE_PREFLIGHT_STORAGE_KEY = 'procharting.candlePreflight';
export const CANDLE_PREFLIGHT_GLOBAL = '__procharting_candlePreflight';
/** Matches the default homepage transport request; adoption still requires an exact URL. */
export const CANDLE_PREFLIGHT_DEFAULT_URL = '/api/binance?symbol=BTCUSDT&interval=1d&limit=300';
/** Hydration takes hundreds of milliseconds; beyond this the tail is worth refetching. */
export const CANDLE_PREFLIGHT_MAX_AGE_MS = 30_000;

// Restrict both the stored replay and inline fallback to the current candle routes.
const REPLAYABLE_CANDLE_PREFLIGHT_URL =
  // eslint-disable-next-line no-control-regex -- Reject controls before browser URL normalization.
  /^\/api\/(?:binance(?:\/(?:futures|coinm))?|bybit|stocks)(?:\?[^\\\u0000-\u0020\u007f#]*)?(?![\s\S])/;

export interface CandlePreflightResponse {
  ok: boolean;
  status: number;
  /** `x-candle-confirmed`, preserved so lake authority survives the handoff. */
  confirmed: string | null;
  payload: unknown;
}

export interface CandlePreflight {
  url: string;
  startedAt: number;
  result: Promise<CandlePreflightResponse | { error: true }>;
}

type PreflightWindow = Window & {
  [CANDLE_PREFLIGHT_GLOBAL]?: CandlePreflight;
};

/**
 * Same-origin absolute paths only.
 *
 * `localStorage` is writable by any script on the origin, so the replayed value
 * is treated as untrusted input: a protocol-relative `//evil.example` would
 * otherwise send the request off-origin.
 */
export const isReplayableCandlePreflightUrl = (value: unknown): value is string =>
  typeof value === 'string' && value.length <= 2_048 && REPLAYABLE_CANDLE_PREFLIGHT_URL.test(value);

/**
 * Records the URL to replay on the next load. Only latest-N requests qualify:
 * a paginated or confirmation-forced read is not what a cold chart starts with.
 */
export const recordCandlePreflightUrl = (url: string): void => {
  if (typeof window === 'undefined' || !isReplayableCandlePreflightUrl(url)) return;
  try {
    if (window.localStorage.getItem(CANDLE_PREFLIGHT_STORAGE_KEY) === url) return;
    window.localStorage.setItem(CANDLE_PREFLIGHT_STORAGE_KEY, url);
  } catch {
    // Private-mode or quota failures only cost the next load its head start.
  }
};

/**
 * Claims the in-flight preflight for `url`, if one matches and is still fresh.
 *
 * Single-use: the global is cleared on the first matching claim so a Strict-Mode
 * effect replay, a second pane, or a later refetch all take the normal network path.
 * A request for another URL leaves it in place. On a reload the pane's default
 * series loads once before the saved layout switches the pane, and letting that
 * request consume the preflight sent the saved series' request a second time.
 */
export const takeCandlePreflightResponse = (
  url: string,
  now = Date.now(),
): Promise<CandlePreflightResponse | { error: true }> | null => {
  if (typeof window === 'undefined') return null;

  const preflightWindow = window as PreflightWindow;
  const preflight = preflightWindow[CANDLE_PREFLIGHT_GLOBAL];
  if (!preflight || preflight.url !== url) return null;
  delete preflightWindow[CANDLE_PREFLIGHT_GLOBAL];

  if (!Number.isFinite(preflight.startedAt)) return null;
  const age = now - preflight.startedAt;
  if (age < 0 || age > CANDLE_PREFLIGHT_MAX_AGE_MS) return null;

  return preflight.result;
};

/**
 * Drops a preflight that nothing claimed.
 *
 * The transport calls this once an opening request comes back from the network. A page
 * issues all of its own opening requests before any of them completes, so a preflight
 * still unclaimed by then was replayed for a series this page did not open, and a later
 * switch to that series must fetch rather than adopt a response from page load.
 */
export const discardCandlePreflight = (): void => {
  if (typeof window === 'undefined') return;
  delete (window as PreflightWindow)[CANDLE_PREFLIGHT_GLOBAL];
};

/**
 * The inline tag's source, built from the constants above so the storage key,
 * the global and the URL guard cannot drift from the consumer.
 *
 * It reads the body itself rather than parking a `Response`: an unclaimed
 * preflight would otherwise leave its stream unread. Every failure resolves to
 * `{error:true}` so the promise is never rejected without a handler, and the
 * whole body is wrapped so a storage exception cannot break the document.
 */
export const buildCandlePreflightScript = (fallbackUrl = CANDLE_PREFLIGHT_DEFAULT_URL): string => {
  const fallback = JSON.stringify(isReplayableCandlePreflightUrl(fallbackUrl) ? fallbackUrl : null)
    .replace(/</g, '\\u003c')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');

  return (
    `(function(){try{` +
    `if(location.pathname!=="/")return;` +
    `var u=null;try{u=localStorage.getItem(${JSON.stringify(CANDLE_PREFLIGHT_STORAGE_KEY)});}catch(e){}` +
    `if(u===null){if(location.search!=="")return;u=${fallback};}` +
    `if(typeof u!=="string"||u.length>2048||!${REPLAYABLE_CANDLE_PREFLIGHT_URL}.test(u))return;` +
    `window[${JSON.stringify(CANDLE_PREFLIGHT_GLOBAL)}]={url:u,startedAt:Date.now(),` +
    `result:fetch(u).then(function(r){return r.json().then(function(p){` +
    `return{ok:r.ok,status:r.status,confirmed:r.headers.get("x-candle-confirmed"),payload:p};` +
    `})}).catch(function(){return{error:true}})};` +
    `}catch(e){}})();`
  );
};
