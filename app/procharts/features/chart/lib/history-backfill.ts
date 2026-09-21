/**
 * Retry policy for the chart's older-history pages.
 *
 * The paging effect re-arms on every `chartPanes` change, and the quote poll produces one
 * every few seconds during market hours, so the effect body is not a safe place to decide
 * whether another request is due -- it runs far more often than a request should. These
 * helpers own that decision, and the effect only applies them.
 *
 * Two failure shapes, one floor, two counters. A thrown fetch and a page that came back
 * empty are both "no older bars arrived", and both must be floored before the next attempt:
 * a cold `/api/stocks` page can hold the request for the full 14s client timeout before it
 * fails, so an unfloored retry keeps one permanently in flight against a series that is
 * already struggling.
 *
 * They part company on what they prove. Only an empty *answer* is evidence about the feed's
 * contents, so exhaustion counts empty pages alone. A transport error must never reach that
 * verdict, however often it repeats -- otherwise a 502 followed by one empty page would
 * retire a series' history, which is the exact sequence a cold lake produces today.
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
  /** Consecutive pages that brought back no bars, by any cause. Drives the floor only. */
  failures: number;
  /** Consecutive pages that answered with no older bars. The only input to exhaustion. */
  emptyPages: number;
  /** Epoch ms before which this key must not be retried. */
  retryAt: number;
}

export const createHistoryBackfillState = (): HistoryBackfillState => ({
  loading: false,
  exhausted: false,
  failures: 0,
  emptyPages: 0,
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
  emptyPages: state?.emptyPages ?? 0,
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
  const emptyPages = (state?.emptyPages ?? 0) + 1;
  return {
    loading: false,
    exhausted: emptyPages >= HISTORY_BACKFILL_EMPTY_ATTEMPTS,
    failures,
    emptyPages,
    retryAt: now + getHistoryBackfillRetryDelayMs(failures),
  };
};

/**
 * The state after a page threw.
 *
 * Never exhausts, and never moves the empty-page count: a transport failure says nothing
 * about whether the feed holds older bars, so the key stays retryable behind the floor
 * however many times it fails. The count is carried rather than reset, so an error landing
 * between two empty answers neither creates nor destroys evidence about the feed.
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
    emptyPages: state?.emptyPages ?? 0,
    retryAt: now + getHistoryBackfillRetryDelayMs(failures),
  };
};
