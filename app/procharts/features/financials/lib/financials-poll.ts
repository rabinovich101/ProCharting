/**
 * The Financials data hook's poll schedule and answer classifier (design/DESIGN.md, Financials
 * view, States; docs/architecture/financials.md, App route). Pure: no fetch, no timers, no React,
 * so the whole decision table is unit-tested in tests/financials-poll.test.mts.
 */
import type {
  FinancialsReady,
  FinancialsSectionState,
  FinancialsUnavailableReason,
} from '../../../types/financials.ts';
import type { FinancialsDocumentState, FinancialsSourceReadiness } from '../types.ts';

/** Seconds between polls while the worker prepares a symbol; every later poll waits 15 s. */
export const FINANCIALS_POLL_BACKOFF_SECONDS: readonly number[] = [2, 2, 3, 5, 8];
export const FINANCIALS_POLL_SLOW_SECONDS = 15;

/** How long after a chain's first request the Preparing line turns to "Still preparing". */
export const STILL_PREPARING_AFTER_MS = 60_000;

/**
 * Delay before poll number `attempt` (0-based) of one request chain: the backoff step, or the
 * server's Retry-After when it asks for longer. The quiet window's 202 can ask for up to 10
 * minutes, and the client never polls faster than the server asks.
 */
export const getFinancialsPollDelayMs = (attempt: number, retryAfterMs: number | null): number => {
  const step = Math.max(0, Math.trunc(attempt));
  const backoffMs = (FINANCIALS_POLL_BACKOFF_SECONDS[step] ?? FINANCIALS_POLL_SLOW_SECONDS) * 1_000;
  return retryAfterMs === null ? backoffMs : Math.max(backoffMs, retryAfterMs);
};

/**
 * Retry-After in milliseconds. The app route only sends delta-seconds; an HTTP date, an empty
 * header or anything negative reads as absent.
 */
export const parseRetryAfterMs = (header: string | null): number | null => {
  if (header === null || header.trim() === '') return null;
  const seconds = Number(header);
  return Number.isFinite(seconds) && seconds >= 0 ? seconds * 1_000 : null;
};

/**
 * True while the Statements tab must wait: the SEC section is still being fetched (it may turn
 * the source to SEC); no source is chosen yet and TradingView is still being fetched; or a
 * multi-class issuer's TradingView document, which holds its per-share rows, is still being
 * fetched. The last happens when a sibling class (GOOGL for GOOG) already stored the CIK's SEC
 * document: without it the table would settle with no per-share rows.
 */
export const isStatementsPending = (response: FinancialsReady): boolean =>
  response.sections.statements === 'pending' ||
  (response.sections.tradingview === 'pending' &&
    (response.statementSource === null || response.multiClassIssuer));

/**
 * Ready answers a chain may poll after for TradingView, prices or a refresh (≈ 2 min backoff).
 * The Statements wait and 202s do not use any of them (`countReadyAnswer`).
 */
export const READY_POLL_LIMIT = 12;

export interface FinancialsPollContext {
  /** `x-financials-stale: 1`: the route served its cached copy; no poll can improve it. */
  stale: boolean;
  /** Ready answers this chain polled after for a new reason before this one (`countReadyAnswer`). */
  readyAnswers: number;
}

/**
 * A fund answer without its scan document: from a scanner older than Phase 6, which never stores
 * one. The Profile has nothing to show yet, as if the section were pending.
 */
export const isFundScanMissing = (response: FinancialsReady): boolean =>
  response.viewKind === 'fund' && (response.fundScan ?? null) === null;

/** Any section still waiting on a live answer (drives the "Still preparing" line). */
export const hasPendingSection = (response: FinancialsReady): boolean =>
  response.sections.statements === 'pending' ||
  response.sections.tradingview === 'pending' ||
  response.sections.prices === 'pending' ||
  response.sections.quote === 'pending' ||
  response.sections.yahooDividends === 'pending' ||
  response.sections.fund === 'pending' ||
  response.sections.fundSeries === 'pending' ||
  isFundScanMissing(response);

/**
 * Whether a ready answer asks again. The Statements wait polls as long as it lasts, as in Phase 2.
 * Every other reason (TradingView, prices, the quote, Yahoo or a fund source pending, a fund answer
 * without its scan document, a refresh under way) polls after at most `READY_POLL_LIMIT` ready
 * answers, one count shared by all of them: a TradingView request that fails as a whole hands the
 * claim back without counting an attempt, so its section can stay pending indefinitely.
 */
export const shouldPollReadyAnswer = (
  response: FinancialsReady,
  context: FinancialsPollContext,
): boolean =>
  !context.stale &&
  (isStatementsPending(response) ||
    (context.readyAnswers < READY_POLL_LIMIT &&
      (response.sections.tradingview === 'pending' ||
        response.sections.prices === 'pending' ||
        response.sections.quote === 'pending' ||
        response.sections.yahooDividends === 'pending' ||
        response.sections.fund === 'pending' ||
        response.sections.fundSeries === 'pending' ||
        isFundScanMissing(response) ||
        response.refreshing)));

/**
 * How one source reads for rendering: `loading` only while it is pending and the hook still polls.
 * Absent (an older scanner), unavailable, failed, or pending on a stale copy or past the poll cap
 * read as unavailable, so no skeleton waits forever.
 */
export const readSourceReadiness = (
  state: FinancialsSectionState | undefined,
  isPolling: boolean,
): FinancialsSourceReadiness =>
  state === 'ready' ? 'ready' : state === 'pending' && isPolling ? 'loading' : 'unavailable';

/**
 * What the hook does with one HTTP answer:
 * - `ready`: show the document; poll again only when `poll` (`shouldPollReadyAnswer`). The route's
 *   stale copy means the scanner is down, so no poll can improve it: a stale copy whose statements
 *   are pending shows what it has, or fails when it has no statements;
 * - `pending`: the worker has the symbol queued (202); poll after `retryAfterMs`;
 * - `unavailable`: a settled answer, stop;
 * - `unauthorized`: re-read the session once and retry, then settle on signed-out;
 * - `rate-limited`: keep the current state and ask again after `retryAfterMs`;
 * - `failed`: stop without an automatic retry (502, 503, any other status, a malformed body).
 */
export type FinancialsPollStep =
  | { kind: 'ready'; response: FinancialsReady; pending: boolean; poll: boolean }
  | { kind: 'pending'; retryAfterMs: number | null }
  | { kind: 'unavailable'; reason: FinancialsUnavailableReason }
  | { kind: 'unauthorized' }
  | { kind: 'rate-limited'; retryAfterMs: number | null }
  | { kind: 'failed' };

export interface FinancialsAnswer {
  status: number;
  /** The parsed JSON body of a 200 or 202, `undefined` when it did not parse or was not read. */
  body: unknown;
  /** The raw `Retry-After` header. */
  retryAfter: string | null;
  /** The route served its cached copy because the scanner failed (`x-financials-stale: 1`). */
  stale: boolean;
}

const UNAVAILABLE_REASONS: ReadonlySet<string> = new Set<FinancialsUnavailableReason>([
  'not-listed',
  'unsupported-instrument',
  'no-data',
]);

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

// The route validates the scanner's documents strictly; the client only checks what it branches on.
const isReadyBody = (
  body: Record<string, unknown>,
): body is Record<string, unknown> & FinancialsReady =>
  body.status === 'ready' &&
  isRecord(body.sections) &&
  (body.statementSource === null ||
    body.statementSource === 'sec' ||
    body.statementSource === 'tradingview');

const readPendingBodyDelayMs = (body: unknown): number | null =>
  isRecord(body) &&
  typeof body.retryAfterMs === 'number' &&
  Number.isFinite(body.retryAfterMs) &&
  body.retryAfterMs >= 0
    ? body.retryAfterMs
    : null;

const maxDelay = (left: number | null, right: number | null): number | null =>
  left === null ? right : right === null ? left : Math.max(left, right);

export const classifyFinancialsAnswer = (
  answer: FinancialsAnswer,
  context: Pick<FinancialsPollContext, 'readyAnswers'>,
): FinancialsPollStep => {
  const retryAfterMs = parseRetryAfterMs(answer.retryAfter);
  switch (answer.status) {
    case 200: {
      const { body } = answer;
      if (!isRecord(body)) return { kind: 'failed' };
      if (isReadyBody(body)) {
        const pending = isStatementsPending(body);
        if (pending && answer.stale) {
          // The route served its cached copy because the scanner failed, so no poll can finish
          // the pending section: show the stored statements as they are, or fail with Retry.
          return body.statementSource === null
            ? { kind: 'failed' }
            : { kind: 'ready', response: body, pending: false, poll: false };
        }
        return {
          kind: 'ready',
          response: body,
          pending,
          poll: shouldPollReadyAnswer(body, {
            stale: answer.stale,
            readyAnswers: context.readyAnswers,
          }),
        };
      }
      if (
        body.status === 'unavailable' &&
        typeof body.reason === 'string' &&
        UNAVAILABLE_REASONS.has(body.reason)
      ) {
        return { kind: 'unavailable', reason: body.reason as FinancialsUnavailableReason };
      }
      return { kind: 'failed' };
    }
    case 202:
      // The body's `retryAfterMs` is the exact value; the header is it rounded up to seconds.
      if (!isRecord(answer.body) || answer.body.status !== 'pending') return { kind: 'failed' };
      return {
        kind: 'pending',
        retryAfterMs: maxDelay(retryAfterMs, readPendingBodyDelayMs(answer.body)),
      };
    case 401:
      return { kind: 'unauthorized' };
    case 429:
      return { kind: 'rate-limited', retryAfterMs };
    default:
      return { kind: 'failed' };
  }
};

/**
 * The chain's `readyAnswers` after one step. Only a ready answer that polls for a new reason
 * (TradingView, prices or a refresh) counts: a Statements wait polls as long as it lasts and a 202
 * is not a ready answer, so neither uses up `READY_POLL_LIMIT` before a new reason appears.
 */
export const countReadyAnswer = (step: FinancialsPollStep, readyAnswers: number): number =>
  step.kind === 'ready' && step.poll && !step.pending ? readyAnswers + 1 : readyAnswers;

/**
 * The state after a poll fails (the request threw, or a `failed` step). A ready document on screen
 * stays and polling stops, so its pending sources read as unavailable. The Statements wait ends as
 * it does for a stale copy: the stored statements show, or the chain fails when there are none.
 * Before any ready answer the chain fails.
 */
export const settleFailedPoll = (current: FinancialsDocumentState): FinancialsDocumentState =>
  current.status === 'ready' && !(current.pending && current.response.statementSource === null)
    ? { ...current, pending: false, isPolling: false }
    : { status: 'failed' };
