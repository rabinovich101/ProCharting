import 'server-only';
import { createHash } from 'node:crypto';

import { FINANCIALS_SCHEMA_VERSION } from '../../../packages/scanner-core/src/financials/document.ts';
import { toFinancialsSymbol } from '../../../packages/scanner-core/src/financials/identity.ts';
import { getSymbolVenue } from '../features/chart/lib/symbol-venue.ts';
import type {
  FinancialsPending,
  FinancialsReady,
  FinancialsResponse,
  FinancialsSections,
  FinancialsUnavailable,
  FinancialsUnavailableReason,
} from '../types/financials.ts';
import { readBearerToken, verifyAccountBearerToken } from './account-bearer-auth.ts';
import { apiErrorResponse } from './api-error.ts';
import {
  distributedAdmission,
  type AdmissionRequest,
  type AdmissionResult,
} from './distributed-admission.ts';
import { logHandledProjectFailure } from './project-logger.ts';
import { redisJsonCache, setBoundedCacheEntry } from './redis-cache.ts';

/**
 * `GET /api/financials?symbol=<chart key>`: the scanner's `GET /financials` behind a signed-in
 * account, a per-account limit and a two-level cache. The key is a stocks chart key
 * (`STOCK:BRK-B`); a key without the `STOCK:` prefix belongs to another venue (`getSymbolVenue`
 * reads a bare `AAPL` as Binance spot) and is answered `unsupported-instrument`.
 *
 * The handler lives here rather than in the route file because a route file may export only
 * `GET`, `runtime` and `dynamic`, and the tests need to inject the clock, the cache, the
 * admission store and the scanner fetch.
 *
 * Cache: an in-process map in front of Redis. A settled answer is fresh for 10 minutes; every
 * 200 is kept for 7 days and served, marked `x-financials-stale: 1`, when the scanner fails or
 * times out. A 202 and a failure are never cached. The body is the scanner's JSON text, passed
 * on byte for byte, and its sha256 is the ETag.
 *
 * Every response is `Cache-Control: private, no-store`: the data is behind a login, so no shared
 * cache (Cloudflare) may keep it. A client that keeps its own copy revalidates it by sending the
 * ETag back as `If-None-Match`.
 */

const SCANNER_URL = process.env.SCANNER_URL?.replace(/\/+$/, '');
const SCANNER_TIMEOUT_MS = 4_000;
const FRESH_MS = 10 * 60 * 1_000;
const STALE_MS = 7 * 24 * 60 * 60 * 1_000;
/**
 * Bodies run to ~230 KB (a fund with 1,000 holdings and its AUM history), so the in-process copy
 * stays small and Redis holds the rest.
 */
const MEMORY_CACHE_MAX_ENTRIES = 64;
/**
 * The answer's shape beyond the documents' schema: 2 since a fund's answer carries its scan
 * document (`fundScan`, Phase 6). A fund body cached before then reads as settled with nothing to
 * show.
 */
const RESPONSE_CONTRACT_REVISION = 2;
/**
 * Holds the document schema version and the contract revision: a cached body is served without
 * the contract check a fresh scanner answer gets, so a body in an older shape must not be found
 * after either changes.
 */
const CACHE_KEY_PREFIX = `financials:v${FINANCIALS_SCHEMA_VERSION}:r${RESPONSE_CONTRACT_REVISION}:`;
const ACCOUNT_REQUEST_LIMIT = 120;
const ACCOUNT_REQUEST_WINDOW_MS = 60 * 1_000;
const PENDING_SYMBOL_LIMIT = 30;
const PENDING_SYMBOL_WINDOW_MS = 10 * 60 * 1_000;
const RATE_LIMIT_RETRY_AFTER_SECONDS = 60;
const UNAVAILABLE_RETRY_AFTER_SECONDS = 30;
const MAX_CHART_KEY_LENGTH = 64;
const NO_STORE = 'private, no-store';
const ROUTE = '/api/financials';

export type FinancialsFetch = (url: URL, init: RequestInit) => Promise<Response>;

/** The subset of `redisJsonCache` the handler uses. */
export interface FinancialsCacheStore {
  get<Value>(key: string): Promise<Value | null>;
  set(key: string, value: unknown, ttlMs: number): Promise<void>;
}

export interface FinancialsAdmission {
  acquire(request: AdmissionRequest): Promise<AdmissionResult>;
}

export interface FinancialsHandlerOptions {
  admission?: FinancialsAdmission;
  cache?: FinancialsCacheStore;
  fetch?: FinancialsFetch;
  now?: () => number;
  scannerUrl?: string;
  timeoutMs?: number;
}

interface FinancialsContext {
  admission: FinancialsAdmission;
  cache: FinancialsCacheStore;
  fetch: FinancialsFetch;
  memory: Map<string, CachedFinancials>;
  now: () => number;
  scannerUrl: string | undefined;
  timeoutMs: number;
}

/** What the client receives on a 200 or a 202. */
type FinancialsAnswer =
  | { status: 200; body: string; etag: string }
  | { status: 202; body: string; retryAfterSeconds: number };

/**
 * `settled` is false while a section is pending or the worker is refreshing: such an answer is
 * about to change, so it is kept only as a fallback and never served as fresh.
 */
type ScannerAnswer = FinancialsAnswer & { settled: boolean };

interface CachedFinancials {
  body: string;
  etag: string;
  fetchedAt: number;
  settled: boolean;
}

/** A scanner failure: 503 when it said so itself (worker down) or is not configured, else 502. */
export class FinancialsServiceError extends Error {
  readonly status: 502 | 503;
  readonly retryAfterSeconds: number | null;

  constructor(message: string, status: 502 | 503, retryAfterSeconds: number | null = null) {
    super(message);
    this.name = 'FinancialsServiceError';
    this.status = status;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

// ---------------------------------------------------------------------------------------------
// Scanner response contract (types/financials.ts)
// ---------------------------------------------------------------------------------------------

const SECTION_STATES: ReadonlySet<string> = new Set(['ready', 'pending', 'unavailable', 'failed']);
const VIEW_KINDS: ReadonlySet<string> = new Set(['company', 'fund']);
const STATEMENT_SOURCES: ReadonlySet<string> = new Set(['sec', 'tradingview']);
const UNAVAILABLE_REASONS: ReadonlySet<string> = new Set([
  'not-listed',
  'unsupported-instrument',
  'no-data',
]);
const CIK_PATTERN = /^\d{10}$/;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const isMember = (allowed: ReadonlySet<string>, value: unknown): boolean =>
  typeof value === 'string' && allowed.has(value);

/**
 * `prices` (Phase 3), the Phase 4 sections and the fund sections (Phase 6, a fund's ready answers
 * only) are absent from an older scanner and from 202 bodies.
 */
const isOptionalSectionState = (value: unknown): boolean =>
  value === undefined || isMember(SECTION_STATES, value);

const isSections = (value: unknown): value is FinancialsSections =>
  isRecord(value) &&
  isMember(SECTION_STATES, value.statements) &&
  isMember(SECTION_STATES, value.tradingview) &&
  isOptionalSectionState(value.prices) &&
  isOptionalSectionState(value.quote) &&
  isOptionalSectionState(value.yahooDividends) &&
  isOptionalSectionState(value.fund) &&
  isOptionalSectionState(value.fundSeries);

/** Only the envelope: the scanner built the series, and the UI reads them defensively. */
const isDocumentOrNull = (value: unknown, source: string): boolean =>
  value === null ||
  (isRecord(value) && value.source === source && value.schemaVersion === FINANCIALS_SCHEMA_VERSION);

/**
 * A fund's scan document, whenever its section is `ready`: the Profile's Key stats and Returns
 * read it. Absent from a scanner older than Phase 6, whose fund answers never mark it ready.
 */
const hasFundScan = (value: Record<string, unknown>): boolean => {
  const sections = value.sections as FinancialsSections;
  if (value.viewKind !== 'fund' || sections.tradingview !== 'ready') {
    return value.fundScan === undefined || value.fundScan === null;
  }
  return (
    isDocumentOrNull(value.fundScan, 'tradingview') &&
    isRecord(value.fundScan) &&
    value.fundScan.kind === 'fund-scan'
  );
};

const isReadyResponse = (value: unknown): value is FinancialsReady =>
  isRecord(value) &&
  value.status === 'ready' &&
  typeof value.symbol === 'string' &&
  typeof value.ticker === 'string' &&
  isMember(VIEW_KINDS, value.viewKind) &&
  (value.cik === null || (typeof value.cik === 'string' && CIK_PATTERN.test(value.cik))) &&
  typeof value.multiClassIssuer === 'boolean' &&
  (value.statementSource === null || isMember(STATEMENT_SOURCES, value.statementSource)) &&
  isSections(value.sections) &&
  typeof value.refreshing === 'boolean' &&
  isDocumentOrNull(value.statements, 'sec-statements') &&
  isDocumentOrNull(value.tradingview, 'tradingview') &&
  // The Statements tab reads the document `statementSource` names, so it must be there.
  (value.statementSource !== 'sec' || value.statements !== null) &&
  (value.statementSource !== 'tradingview' || value.tradingview !== null) &&
  hasFundScan(value);

const isPendingResponse = (value: unknown): value is FinancialsPending =>
  isRecord(value) &&
  value.status === 'pending' &&
  typeof value.symbol === 'string' &&
  isSections(value.sections) &&
  typeof value.retryAfterMs === 'number' &&
  Number.isFinite(value.retryAfterMs) &&
  value.retryAfterMs >= 0;

const isUnavailableResponse = (value: unknown): value is FinancialsUnavailable =>
  isRecord(value) &&
  value.status === 'unavailable' &&
  typeof value.symbol === 'string' &&
  isMember(UNAVAILABLE_REASONS, value.reason);

/**
 * The scanner's answer, or `null` when it breaks the contract. The echoed symbol must be the one
 * asked for, so an answer is never cached under another symbol's key.
 */
const parseScannerResponse = (text: string, symbol: string): FinancialsResponse | null => {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return null;
  }
  if (!(isReadyResponse(value) || isPendingResponse(value) || isUnavailableResponse(value))) {
    return null;
  }
  return value.symbol === symbol ? value : null;
};

const isSettledResponse = (response: FinancialsResponse): boolean =>
  response.status === 'unavailable' ||
  (response.status === 'ready' &&
    !response.refreshing &&
    response.sections.statements !== 'pending' &&
    response.sections.tradingview !== 'pending' &&
    response.sections.prices !== 'pending' &&
    response.sections.quote !== 'pending' &&
    response.sections.yahooDividends !== 'pending' &&
    response.sections.fund !== 'pending' &&
    response.sections.fundSeries !== 'pending' &&
    // A fund answer from a scanner older than Phase 6 has no scan document to show.
    (response.viewKind !== 'fund' || (response.fundScan ?? null) !== null));

// ---------------------------------------------------------------------------------------------
// Scanner client
// ---------------------------------------------------------------------------------------------

const computeEtag = (body: string): string =>
  `"${createHash('sha256').update(body).digest('base64url')}"`;

const readRetryAfterSeconds = (header: string | null, fallback: number): number => {
  const seconds = Number(header ?? '');
  return Number.isInteger(seconds) && seconds > 0 ? seconds : fallback;
};

/**
 * Asks the scanner once. Throws `FinancialsServiceError` for an answer the route cannot pass on,
 * and the fetch's own error for a refused connection, a 4 s timeout or the caller's abort.
 */
const fetchScannerFinancials = async (
  context: FinancialsContext,
  symbol: string,
  signal: AbortSignal,
): Promise<ScannerAnswer> => {
  if (!context.scannerUrl) {
    throw new FinancialsServiceError('Financials are not configured on this deployment.', 503);
  }
  const url = new URL(`${context.scannerUrl}/financials`);
  url.searchParams.set('symbol', symbol);
  const response = await context.fetch(url, {
    cache: 'no-store',
    // `AbortSignal.timeout` fails with a TimeoutError, which the project logger records; a
    // manual `abort()` would be an AbortError, which it drops as a client disconnect.
    signal: AbortSignal.any([AbortSignal.timeout(context.timeoutMs), signal]),
  });
  const body = await response.text();
  if (response.status === 503) {
    const retryAfter = readRetryAfterSeconds(
      response.headers.get('retry-after'),
      UNAVAILABLE_RETRY_AFTER_SECONDS,
    );
    throw new FinancialsServiceError('Financials are temporarily unavailable.', 503, retryAfter);
  }
  if (response.status !== 200 && response.status !== 202) {
    throw new FinancialsServiceError(
      `The financials service returned HTTP ${response.status}.`,
      502,
    );
  }
  const parsed = parseScannerResponse(body, symbol);
  if (!parsed || (response.status === 202) !== (parsed.status === 'pending')) {
    throw new FinancialsServiceError('The financials service returned an unexpected payload.', 502);
  }
  if (parsed.status === 'pending') {
    const retryAfterSeconds = Math.max(1, Math.ceil(parsed.retryAfterMs / 1_000));
    return { status: 202, body, retryAfterSeconds, settled: false };
  }
  return { status: 200, body, etag: computeEtag(body), settled: isSettledResponse(parsed) };
};

// ---------------------------------------------------------------------------------------------
// Cache
// ---------------------------------------------------------------------------------------------

const isCachedFinancials = (value: unknown): value is CachedFinancials =>
  isRecord(value) &&
  typeof value.body === 'string' &&
  typeof value.etag === 'string' &&
  typeof value.fetchedAt === 'number' &&
  Number.isFinite(value.fetchedAt) &&
  typeof value.settled === 'boolean';

const isFresh = (entry: CachedFinancials, now: number): boolean =>
  entry.settled && now - entry.fetchedAt < FRESH_MS;

/**
 * The newest copy within 7 days, from this process or from Redis. Redis is read only when the
 * local copy is not fresh: another instance may have stored a newer answer.
 */
const readCachedFinancials = async (
  context: FinancialsContext,
  symbol: string,
): Promise<CachedFinancials | null> => {
  const local = context.memory.get(symbol) ?? null;
  const now = context.now();
  if (local && isFresh(local, now)) return local;
  const shared = await context.cache.get<unknown>(`${CACHE_KEY_PREFIX}${symbol}`);
  const newest =
    isCachedFinancials(shared) && (!local || shared.fetchedAt > local.fetchedAt) ? shared : local;
  if (!newest || now - newest.fetchedAt >= STALE_MS) return null;
  if (newest !== local) {
    setBoundedCacheEntry(context.memory, symbol, newest, MEMORY_CACHE_MAX_ENTRIES);
  }
  return newest;
};

const storeFinancials = async (
  context: FinancialsContext,
  symbol: string,
  answer: { body: string; etag: string; settled: boolean },
): Promise<void> => {
  const entry: CachedFinancials = {
    body: answer.body,
    etag: answer.etag,
    fetchedAt: context.now(),
    settled: answer.settled,
  };
  setBoundedCacheEntry(context.memory, symbol, entry, MEMORY_CACHE_MAX_ENTRIES);
  await context.cache.set(`${CACHE_KEY_PREFIX}${symbol}`, entry, STALE_MS);
};

// ---------------------------------------------------------------------------------------------
// Responses
// ---------------------------------------------------------------------------------------------

const financialsErrorResponse = (
  message: string,
  status: number,
  headers: Record<string, string> = {},
): Response =>
  apiErrorResponse(message, status, { headers: { 'cache-control': NO_STORE, ...headers } });

/** RFC 9110 weak comparison: `W/` is ignored, a list matches when any entry does, `*` always. */
const matchesEtag = (ifNoneMatch: string | null, etag: string): boolean =>
  ifNoneMatch !== null &&
  ifNoneMatch.split(',').some((candidate) => {
    const tag = candidate.trim().replace(/^W\//, '');
    return tag === '*' || tag === etag;
  });

const toAnswerResponse = (request: Request, answer: FinancialsAnswer, stale = false): Response => {
  const headers = new Headers({ 'cache-control': NO_STORE });
  if (stale) headers.set('x-financials-stale', '1');
  if (answer.status === 202) {
    headers.set('retry-after', String(answer.retryAfterSeconds));
  } else {
    headers.set('etag', answer.etag);
    if (matchesEtag(request.headers.get('if-none-match'), answer.etag)) {
      return new Response(null, { status: 304, headers });
    }
  }
  headers.set('content-type', 'application/json; charset=utf-8');
  return new Response(answer.body, { status: answer.status, headers });
};

const toUnavailableAnswer = (
  symbol: string,
  reason: FinancialsUnavailableReason,
): FinancialsAnswer => {
  const unavailable: FinancialsUnavailable = { status: 'unavailable', symbol, reason };
  const body = JSON.stringify(unavailable);
  return { status: 200, body, etag: computeEtag(body) };
};

// ---------------------------------------------------------------------------------------------
// Request checks
// ---------------------------------------------------------------------------------------------

type AuthenticationResult =
  | { response: Response; userId?: undefined }
  | { response?: undefined; userId: string };

const authenticateFinancialsRequest = async (request: Request): Promise<AuthenticationResult> => {
  const token = readBearerToken(request);
  if (!token) return { response: financialsErrorResponse('Log in to see financials.', 401) };
  const verification = await verifyAccountBearerToken(request, token, 'procharting-financials');
  switch (verification.status) {
    case 'authenticated':
      return { userId: verification.userId };
    case 'unauthenticated':
      return {
        response: financialsErrorResponse(
          'Your session expired. Log in again to see financials.',
          401,
        ),
      };
    case 'unconfigured':
      return {
        response: financialsErrorResponse(
          'Financials authentication is not configured on this deployment.',
          503,
        ),
      };
    case 'unavailable':
      return {
        response: financialsErrorResponse(
          'Financials authentication is temporarily unavailable.',
          503,
          { 'retry-after': String(UNAVAILABLE_RETRY_AFTER_SECONDS) },
        ),
      };
  }
};

/** Fails closed: an admission store that cannot answer refuses the request. */
const protectionUnavailableResponse = (): Response =>
  financialsErrorResponse('Financials request protection is temporarily unavailable.', 503, {
    'retry-after': String(UNAVAILABLE_RETRY_AFTER_SECONDS),
  });

const rateLimitedResponse = (message: string): Response =>
  financialsErrorResponse(message, 429, {
    'retry-after': String(RATE_LIMIT_RETRY_AFTER_SECONDS),
  });

/** 120 requests a minute per account, cached answers included. */
const admitAccountRequest = async (
  admission: FinancialsAdmission,
  userId: string,
): Promise<Response | null> => {
  const result = await admission.acquire({
    group: 'financials',
    leaseTtlMs: ACCOUNT_REQUEST_WINDOW_MS,
    rates: [
      {
        identity: userId,
        limit: ACCOUNT_REQUEST_LIMIT,
        scope: 'user',
        windowMs: ACCOUNT_REQUEST_WINDOW_MS,
      },
    ],
    concurrency: [],
  });
  if (result.status === 'acquired') return null;
  return result.status === 'unavailable'
    ? protectionUnavailableResponse()
    : rateLimitedResponse('Too many financials requests. Wait a minute and try again.');
};

interface PendingReservation {
  release: () => Promise<void>;
}

const NO_RESERVATION: PendingReservation = { release: async () => {} };

/**
 * Takes one of the account's 30 slots for symbols the worker has not fetched yet. It runs before
 * the scanner is asked, so the 31st new symbol is refused before the scanner queues it. The
 * caller keeps the slot when the scanner answers 202 and releases it on any other outcome: only
 * pending symbols count. A kept slot lasts 10 minutes.
 *
 * Polling a pending symbol must not take a second slot. A marker on (account, symbol), held for
 * the same 10 minutes, says the symbol is already counted. Both are concurrency leases because a
 * lease can be handed back and a rate entry cannot.
 */
const reservePendingSymbol = async (
  admission: FinancialsAdmission,
  userId: string,
  symbol: string,
): Promise<PendingReservation | Response> => {
  const marker = await admission.acquire({
    group: 'financials-pending',
    leaseTtlMs: PENDING_SYMBOL_WINDOW_MS,
    rates: [],
    concurrency: [{ identity: `${userId}:${symbol}`, limit: 1, scope: 'symbol' }],
  });
  if (marker.status !== 'acquired') {
    return marker.status === 'denied' ? NO_RESERVATION : protectionUnavailableResponse();
  }
  const slot = await admission.acquire({
    group: 'financials-pending',
    leaseTtlMs: PENDING_SYMBOL_WINDOW_MS,
    rates: [],
    concurrency: [{ identity: userId, limit: PENDING_SYMBOL_LIMIT, scope: 'user' }],
  });
  if (slot.status !== 'acquired') {
    await marker.release();
    return slot.status === 'unavailable'
      ? protectionUnavailableResponse()
      : rateLimitedResponse('Too many symbols are still loading. Wait a minute and try again.');
  }
  return {
    release: async () => {
      await Promise.all([marker.release(), slot.release()]);
    },
  };
};

/**
 * The directory key for a chart key. Only the stocks venue has filings. A stock key that cannot
 * be a directory key (`STOCK:RELIANCE.NS`, a Yahoo-only listing) is answered as not listed.
 */
const resolveFinancialsSymbol = (
  chartKey: string,
): { symbol: string; unavailable?: undefined } | { unavailable: FinancialsAnswer } => {
  if (getSymbolVenue(chartKey) !== 'stocks') {
    return { unavailable: toUnavailableAnswer(chartKey, 'unsupported-instrument') };
  }
  const symbol = toFinancialsSymbol(chartKey);
  return symbol ? { symbol } : { unavailable: toUnavailableAnswer(chartKey, 'not-listed') };
};

// ---------------------------------------------------------------------------------------------
// Handler
// ---------------------------------------------------------------------------------------------

const answerFinancialsRequest = async (
  context: FinancialsContext,
  request: Request,
  userId: string,
  symbol: string,
): Promise<Response> => {
  const cached = await readCachedFinancials(context, symbol);
  if (cached && isFresh(cached, context.now())) {
    return toAnswerResponse(request, { status: 200, body: cached.body, etag: cached.etag });
  }
  // A symbol with a stored copy was fetched before, so the scanner will not queue it.
  const reservation = cached
    ? NO_RESERVATION
    : await reservePendingSymbol(context.admission, userId, symbol);
  if (reservation instanceof Response) return reservation;

  try {
    const answer = await fetchScannerFinancials(context, symbol, request.signal);
    if (answer.status === 200) {
      await reservation.release();
      await storeFinancials(context, symbol, answer);
    }
    return toAnswerResponse(request, answer);
  } catch (error) {
    await reservation.release();
    if (request.signal.aborted) {
      return new Response(null, { status: 499, headers: { 'cache-control': NO_STORE } });
    }
    const failure = error instanceof FinancialsServiceError ? error : null;
    logHandledProjectFailure(ROUTE, error, {
      fallback: cached !== null,
      request,
      status: failure?.status ?? 502,
    });
    if (cached) {
      return toAnswerResponse(request, { status: 200, body: cached.body, etag: cached.etag }, true);
    }
    if (!failure) return financialsErrorResponse('Failed to load financials.', 502);
    const retryAfter = failure.retryAfterSeconds;
    return financialsErrorResponse(
      failure.message,
      failure.status,
      retryAfter === null ? {} : { 'retry-after': String(retryAfter) },
    );
  }
};

/** Builds the route's `GET`. Every option defaults to the production dependency. */
export const createFinancialsHandler = (options: FinancialsHandlerOptions = {}) => {
  const context: FinancialsContext = {
    admission: options.admission ?? distributedAdmission,
    cache: options.cache ?? redisJsonCache,
    // Looked up per call so a fetch patched after this module loads is still the one used.
    fetch: options.fetch ?? ((url, init) => globalThis.fetch(url, init)),
    memory: new Map(),
    now: options.now ?? Date.now,
    scannerUrl: options.scannerUrl ?? SCANNER_URL,
    timeoutMs: options.timeoutMs ?? SCANNER_TIMEOUT_MS,
  };

  return async (request: Request): Promise<Response> => {
    const authentication = await authenticateFinancialsRequest(request);
    if (authentication.response) return authentication.response;
    const refused = await admitAccountRequest(context.admission, authentication.userId);
    if (refused) return refused;

    const chartKey = new URL(request.url).searchParams.get('symbol')?.trim().toUpperCase() ?? '';
    if (!chartKey || chartKey.length > MAX_CHART_KEY_LENGTH) {
      return financialsErrorResponse('Pass a chart symbol as ?symbol=.', 400);
    }
    const target = resolveFinancialsSymbol(chartKey);
    if (target.unavailable) return toAnswerResponse(request, target.unavailable);
    return answerFinancialsRequest(context, request, authentication.userId, target.symbol);
  };
};
