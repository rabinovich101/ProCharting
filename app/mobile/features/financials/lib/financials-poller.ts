import {
  STILL_PREPARING_AFTER_MS,
  classifyFinancialsAnswer,
  countReadyAnswer,
  getFinancialsPollDelayMs,
  settleFailedPoll,
} from '../../../../procharts/features/financials/lib/financials-poll.ts';
import type {
  FinancialsAccessTokenReader,
  FinancialsDocumentState,
} from '../../../../procharts/features/financials/types.ts';
import type { FinancialsHttpAnswer, FinancialsRequest } from '../api/financials-api';

type TimerHandle = ReturnType<typeof setTimeout>;

export interface FinancialsPollerOptions {
  /** `STOCK:<SYM>`. */
  chartKey: string;
  readAccessToken: FinancialsAccessTokenReader;
  requestAnswer: (request: FinancialsRequest, signal: AbortSignal) => Promise<FinancialsHttpAnswer>;
  /** Called with every new state; the first is `{ status: 'loading' }` already, so it is not sent. */
  onState: (state: FinancialsDocumentState) => void;
  /** Start in the background: nothing is asked until `resume()`. */
  paused?: boolean;
  now?: () => number;
  setTimer?: (callback: () => void, delayMs: number) => TimerHandle;
  clearTimer?: (handle: TimerHandle) => void;
}

export interface FinancialsPoller {
  /** The app went to the background: abort the request in flight and hold the next poll. */
  pause: () => void;
  /** Back in the foreground: repeat an aborted request now, or keep the held poll's due time. */
  resume: () => void;
  /** The chain is replaced (a new symbol, Retry) or unmounted. */
  dispose: () => void;
}

const LOADING_STATE: FinancialsDocumentState = { status: 'loading' };

/** The 60 s clock only changes the preparing and ready shapes. */
const markStillPreparing = (state: FinancialsDocumentState): FinancialsDocumentState =>
  (state.status === 'preparing' || state.status === 'ready') && !state.stillPreparing
    ? { ...state, stillPreparing: true }
    : state;

/**
 * One request chain for one symbol: the website hook's decision table (`financials-poll.ts`,
 * `hooks/use-financials-document.ts`) with what the native app adds. Each wait is
 * max(backoff, `Retry-After`, `retryAfterMs`) on the 2, 2, 3, 5, 8, then 15 s schedule. The last
 * 200's body is kept with its ETag and sent back as `If-None-Match`, so an unchanged poll answers
 * 304 with no body. While paused nothing is asked; the attempt count and the held poll's due time
 * carry over. A failure stops the chain: nothing polls forever.
 */
export function startFinancialsPoller({
  chartKey,
  readAccessToken,
  requestAnswer,
  onState,
  paused: startPaused = false,
  now = Date.now,
  setTimer = setTimeout,
  clearTimer = clearTimeout,
}: FinancialsPollerOptions): FinancialsPoller {
  // The first resume: a chain created in the background starts its 60 s clock when it first asks.
  let startedAt: number | null = null;
  let state = LOADING_STATE;
  let attempt = 0;
  // Ready answers that polled for TradingView, prices or a refresh (READY_POLL_LIMIT counts them).
  let readyAnswers = 0;
  let stillPreparing = false;
  let sessionReread = false;
  let held: { etag: string; body: unknown } | null = null;
  let request: AbortController | null = null;
  let pollTimer: TimerHandle | null = null;
  let pollDueAt: number | null = null;
  let stillPreparingTimer: TimerHandle | null = null;
  // The request a pause aborted (or the first one, when the chain starts paused).
  let interrupted: { forceRefresh: boolean } | null = { forceRefresh: false };
  let paused = true;
  let disposed = false;

  const updateState = (
    next: (current: FinancialsDocumentState) => FinancialsDocumentState,
  ): void => {
    const nextState = next(state);
    if (nextState === state) return;
    state = nextState;
    onState(nextState);
  };
  const settleState = (nextState: FinancialsDocumentState): void => updateState(() => nextState);

  const firePoll = (): void => {
    pollTimer = null;
    pollDueAt = null;
    void requestDocument(false);
  };

  const scheduleNextPoll = (retryAfterMs: number | null): void => {
    const delayMs = getFinancialsPollDelayMs(attempt, retryAfterMs);
    attempt += 1;
    pollDueAt = now() + delayMs;
    if (!paused) pollTimer = setTimer(firePoll, delayMs);
  };

  const readAnswer = (answer: FinancialsHttpAnswer): FinancialsHttpAnswer => {
    // A 304 confirms the body this chain holds; the shared classifier only knows a 200.
    if (answer.status === 304 && held !== null) {
      return { ...answer, status: 200, body: held.body };
    }
    if (answer.status === 200 && answer.etag !== null && answer.body !== undefined) {
      held = { etag: answer.etag, body: answer.body };
    }
    return answer;
  };

  const requestDocument = async (forceRefresh: boolean): Promise<void> => {
    const controller = new AbortController();
    request = controller;
    let answer: FinancialsHttpAnswer;
    try {
      const token = await readAccessToken({ forceRefresh });
      if (controller.signal.aborted) return;
      if (token === null) {
        settleState({ status: 'signed-out' });
        return;
      }
      answer = await requestAnswer(
        { chartKey, accessToken: token, etag: held?.etag ?? null },
        controller.signal,
      );
    } catch {
      // An abort is a pause or the chain being replaced, not a failure.
      if (!controller.signal.aborted) updateState(settleFailedPoll);
      return;
    } finally {
      if (request === controller) request = null;
    }
    if (controller.signal.aborted) return;

    const { status, body, retryAfter, stale } = readAnswer(answer);
    const step = classifyFinancialsAnswer({ status, body, retryAfter, stale }, { readyAnswers });
    readyAnswers = countReadyAnswer(step, readyAnswers);
    // One session refresh per 401: a long poll can outlive one access token.
    if (step.kind !== 'unauthorized') sessionReread = false;

    switch (step.kind) {
      case 'ready':
        settleState({
          status: 'ready',
          response: step.response,
          pending: step.pending,
          stillPreparing,
          isStale: stale,
          isPolling: step.poll,
        });
        if (step.poll) scheduleNextPoll(null);
        return;
      case 'pending':
        // A stored answer stays on screen if a later poll reports the symbol pending again.
        updateState((current) =>
          current.status === 'ready'
            ? { ...current, pending: true, stillPreparing, isPolling: true }
            : { status: 'preparing', stillPreparing },
        );
        scheduleNextPoll(step.retryAfterMs);
        return;
      case 'unavailable':
        settleState({ status: 'unavailable', reason: step.reason });
        return;
      case 'unauthorized':
        if (sessionReread) {
          settleState({ status: 'signed-out' });
          return;
        }
        sessionReread = true;
        // `autoRefreshToken` is off: refresh the session the server just refused, then ask again.
        await requestDocument(true);
        return;
      case 'rate-limited':
        // Keep a document on screen; a first request turned away shows the preparing line.
        updateState((current) =>
          current.status === 'loading' ? { status: 'preparing', stillPreparing } : current,
        );
        scheduleNextPoll(step.retryAfterMs);
        return;
      case 'failed':
        updateState(settleFailedPoll);
        return;
    }
  };

  const armStillPreparingClock = (): void => {
    if (stillPreparing) return;
    if (startedAt === null) startedAt = now();
    const remainingMs = STILL_PREPARING_AFTER_MS - (now() - startedAt);
    const markNow = (): void => {
      stillPreparingTimer = null;
      stillPreparing = true;
      updateState(markStillPreparing);
    };
    if (remainingMs <= 0) markNow();
    else stillPreparingTimer = setTimer(markNow, remainingMs);
  };

  const clearTimers = (): void => {
    if (pollTimer !== null) clearTimer(pollTimer);
    if (stillPreparingTimer !== null) clearTimer(stillPreparingTimer);
    pollTimer = null;
    stillPreparingTimer = null;
  };

  const pause = (): void => {
    if (paused || disposed) return;
    paused = true;
    if (request !== null) {
      // `sessionReread` already says whether this was the refreshed retry of a 401.
      interrupted = { forceRefresh: sessionReread };
      request.abort();
      request = null;
    }
    clearTimers();
  };

  const resume = (): void => {
    if (!paused || disposed) return;
    paused = false;
    armStillPreparingClock();
    if (interrupted !== null) {
      const { forceRefresh } = interrupted;
      interrupted = null;
      void requestDocument(forceRefresh);
    } else if (pollDueAt !== null) {
      pollTimer = setTimer(firePoll, Math.max(0, pollDueAt - now()));
    }
  };

  const dispose = (): void => {
    if (disposed) return;
    disposed = true;
    request?.abort();
    request = null;
    clearTimers();
  };

  if (!startPaused) resume();
  return { pause, resume, dispose };
}
