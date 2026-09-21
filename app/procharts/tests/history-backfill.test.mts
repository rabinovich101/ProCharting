import assert from 'node:assert/strict';
import test from 'node:test';
import {
  HISTORY_BACKFILL_EMPTY_ATTEMPTS,
  HISTORY_BACKFILL_RETRY_BASE_MS,
  HISTORY_BACKFILL_RETRY_MAX_MS,
  canRequestHistoryBackfill,
  createHistoryBackfillState,
  failHistoryBackfillPage,
  getHistoryBackfillRetryDelayMs,
  markHistoryBackfillLoading,
  resolveHistoryBackfillPage,
} from '../features/chart/lib/history-backfill.ts';

const NOW = 1_700_000_000_000;

test('a series that has never been paged is eligible', () => {
  assert.equal(canRequestHistoryBackfill(undefined, NOW), true);
  assert.equal(canRequestHistoryBackfill(createHistoryBackfillState(), NOW), true);
});

test('a request in flight blocks another', () => {
  const loading = markHistoryBackfillLoading(undefined);
  assert.equal(loading.loading, true);
  assert.equal(canRequestHistoryBackfill(loading, NOW), false);
});

test('marking loading preserves both counters', () => {
  const failedTwice = failHistoryBackfillPage(failHistoryBackfillPage(undefined, NOW), NOW);
  assert.equal(failedTwice.failures, 2);
  assert.equal(markHistoryBackfillLoading(failedTwice).failures, 2);

  const afterEmpty = resolveHistoryBackfillPage(undefined, 0, NOW);
  assert.equal(markHistoryBackfillLoading(afterEmpty).emptyPages, 1);
});

test('a successful page clears the failure count and the floor', () => {
  const afterFailure = failHistoryBackfillPage(undefined, NOW);
  const afterSuccess = resolveHistoryBackfillPage(afterFailure, 120, NOW);

  assert.deepEqual(afterSuccess, createHistoryBackfillState());
  assert.equal(canRequestHistoryBackfill(afterSuccess, NOW), true);
});

test('a thrown page is floored but never exhausts, however many times it fails', () => {
  let state = failHistoryBackfillPage(undefined, NOW);
  for (let attempt = 0; attempt < 10; attempt += 1) {
    assert.equal(state.exhausted, false, 'a transport failure must never prove end-of-data');
    assert.equal(state.emptyPages, 0);
    state = failHistoryBackfillPage(state, NOW);
  }
  assert.equal(state.failures, 11);
});

test('the floor blocks a retry until it expires', () => {
  const state = failHistoryBackfillPage(undefined, NOW);
  const delay = getHistoryBackfillRetryDelayMs(1);

  assert.equal(canRequestHistoryBackfill(state, NOW), false);
  assert.equal(canRequestHistoryBackfill(state, NOW + delay - 1), false);
  assert.equal(canRequestHistoryBackfill(state, NOW + delay), true);
});

test('the floor doubles per consecutive failure and is capped', () => {
  assert.equal(getHistoryBackfillRetryDelayMs(1), HISTORY_BACKFILL_RETRY_BASE_MS);
  assert.equal(getHistoryBackfillRetryDelayMs(2), HISTORY_BACKFILL_RETRY_BASE_MS * 2);
  assert.equal(getHistoryBackfillRetryDelayMs(3), HISTORY_BACKFILL_RETRY_BASE_MS * 4);
  assert.equal(getHistoryBackfillRetryDelayMs(50), HISTORY_BACKFILL_RETRY_MAX_MS);
  // A zero/negative count must not produce a sub-base or fractional floor.
  assert.equal(getHistoryBackfillRetryDelayMs(0), HISTORY_BACKFILL_RETRY_BASE_MS);
});

test('one empty page is retryable, not exhaustion', () => {
  const state = resolveHistoryBackfillPage(undefined, 0, NOW);

  assert.equal(state.exhausted, false, 'a cold lake window answers empty and is still coming');
  assert.equal(state.failures, 1);
  assert.equal(canRequestHistoryBackfill(state, NOW + getHistoryBackfillRetryDelayMs(1)), true);
});

test('repeated empty pages do exhaust the feed', () => {
  let state = resolveHistoryBackfillPage(undefined, 0, NOW);
  for (let attempt = 1; attempt < HISTORY_BACKFILL_EMPTY_ATTEMPTS; attempt += 1) {
    state = resolveHistoryBackfillPage(state, 0, NOW);
  }

  assert.equal(state.exhausted, true);
  assert.equal(canRequestHistoryBackfill(state, NOW + HISTORY_BACKFILL_RETRY_MAX_MS * 100), false);
});

test('a transport error can never carry a series into exhaustion', () => {
  // The sequence a cold lake produces today: a 502 that throws, then a fill that fails
  // inside the route and answers 200 with the nothing it had. Exhaustion counts answers,
  // so this must stay retryable -- one error plus one empty page is not a feed edge.
  const afterError = failHistoryBackfillPage(undefined, NOW);
  const afterEmpty = resolveHistoryBackfillPage(afterError, 0, NOW);

  assert.equal(afterError.emptyPages, 0, 'an error is not evidence about feed contents');
  assert.equal(afterEmpty.emptyPages, 1);
  assert.equal(afterEmpty.exhausted, false);
  // The floor still counts both shapes, so the retry cadence keeps growing.
  assert.equal(afterEmpty.failures, 2);
  assert.equal(afterEmpty.retryAt, NOW + getHistoryBackfillRetryDelayMs(2));
});

test('an error between two empty answers neither creates nor destroys evidence', () => {
  let state = resolveHistoryBackfillPage(undefined, 0, NOW);
  state = failHistoryBackfillPage(state, NOW);
  assert.equal(state.exhausted, false);
  state = resolveHistoryBackfillPage(state, 0, NOW);

  assert.equal(state.emptyPages, HISTORY_BACKFILL_EMPTY_ATTEMPTS);
  assert.equal(state.exhausted, true);
});

test('a successful page clears the empty-page evidence too', () => {
  const afterEmpty = resolveHistoryBackfillPage(undefined, 0, NOW);
  assert.equal(afterEmpty.emptyPages, 1);
  assert.equal(resolveHistoryBackfillPage(afterEmpty, 120, NOW).emptyPages, 0);
});

test('a page that only echoed already-held bars is empty for this purpose', () => {
  // The caller passes the count of bars strictly older than the current head, so a response
  // full of duplicates arrives here as zero and is floored rather than treated as progress.
  const state = resolveHistoryBackfillPage(undefined, 0, NOW);
  assert.equal(state.retryAt, NOW + HISTORY_BACKFILL_RETRY_BASE_MS);
});

test('exhaustion outranks the floor', () => {
  let state = resolveHistoryBackfillPage(undefined, 0, NOW);
  state = resolveHistoryBackfillPage(state, 0, NOW);
  assert.equal(state.exhausted, true);
  assert.equal(canRequestHistoryBackfill(state, NOW + 1), false);
});
