/**
 * Retry policy for the chart's older-history pages.
 *
 * The paging effect re-arms on every `chartPanes` change, and the quote poll produces one
 * every few seconds during market hours, so the effect body is not a safe place to decide
 * whether another request is due -- it runs far more often than a request should. These
 * helpers own that decision, and the effect only applies them.
 *
 * Two failure shapes, one policy. A thrown fetch and a page that came back empty are both
 * "no older bars arrived", and both must be floored before the next attempt: a cold
 * `/api/stocks` page can hold the request for the full 14s client timeout before it fails,
 * so an unfloored retry keeps one permanently in flight against a series that is already
 * struggling. They differ only in whether repetition proves an end of data.
 */

/** First floor between attempts; doubles per consecutive failure. */
export const HISTORY_BACKFILL_RETRY_BASE_MS = 2_000;
/** Ceiling on the floor, so a permanently cold series still retries on a human timescale. */
export const HISTORY_BACKFILL_RETRY_MAX_MS = 30_000;

/**
 * Consecutive empty pages before a feed is called exhausted.
 *
 * An empty response is not proof of a feed edge. A historical `/api/stocks` page is answered
 * from the lake alone, so a window that has not been backfilled yet returns zero rows while
 * the data is still on its way. Calling the first empty page exhaustion made that
 * indistinguishable from real end-of-data and disabled history for the rest of the session.
 */
export const HISTORY_BACKFILL_EMPTY_ATTEMPTS = 2;

export interface HistoryBackfillState {
  /** A request for this series is in flight. */
  loading: boolean;
  /** The feed has proven it holds nothing older. Never retried until the key is dropped. */
  exhausted: boolean;
  /** Consecutive failed or empty pages. Drives the floor and the exhaustion call. */
  failures: number;
  /** Epoch ms before which this key must not be retried. */
  retryAt: number;
}

export const createHistoryBackfillState = (): HistoryBackfillState => ({
  loading: false,
  exhausted: false,
  failures: 0,
  retryAt: 0,
});

export const getHistoryBackfillRetryDelayMs = (failures: number): number =>
  Math.min(
    HISTORY_BACKFILL_RETRY_MAX_MS,
    HISTORY_BACKFILL_RETRY_BASE_MS * 2 ** Math.max(0, failures - 1),
  );

/**
 * May another page be requested for this series now?
 *
 * An absent state is a series that has never been paged, which is always eligible.
 */
export const canRequestHistoryBackfill = (
  state: HistoryBackfillState | undefined,
  now: number,
): boolean => {
  if (!state) return true;
  if (state.loading || state.exhausted) return false;
  return now >= state.retryAt;
};

/** The state to hold while a request is in flight. Preserves the failure count for the floor. */
export const markHistoryBackfillLoading = (
  state: HistoryBackfillState | undefined,
): HistoryBackfillState => ({
  loading: true,
  exhausted: false,
  failures: state?.failures ?? 0,
  retryAt: 0,
});

/**
 * The state after a page resolved.
 *
 * `olderCandleCount` counts bars strictly older than the current head -- a response that
 * only echoed bars already held is empty for this purpose.
 */
export const resolveHistoryBackfillPage = (
  state: HistoryBackfillState | undefined,
  olderCandleCount: number,
  now: number,
): HistoryBackfillState => {
  if (olderCandleCount > 0) return createHistoryBackfillState();

  const failures = (state?.failures ?? 0) + 1;
  return {
    loading: false,
    exhausted: failures >= HISTORY_BACKFILL_EMPTY_ATTEMPTS,
    failures,
    retryAt: now + getHistoryBackfillRetryDelayMs(failures),
  };
};

/**
 * The state after a page threw.
 *
 * Never exhausts: a transport failure says nothing about whether the feed holds older bars,
 * so the key stays retryable behind the floor however many times it fails.
 */
export const failHistoryBackfillPage = (
  state: HistoryBackfillState | undefined,
  now: number,
): HistoryBackfillState => {
  const failures = (state?.failures ?? 0) + 1;
  return {
    loading: false,
    exhausted: false,
    failures,
    retryAt: now + getHistoryBackfillRetryDelayMs(failures),
  };
};
