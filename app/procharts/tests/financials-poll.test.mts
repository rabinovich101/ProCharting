import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import {
  FINANCIALS_POLL_BACKOFF_SECONDS,
  FINANCIALS_POLL_SLOW_SECONDS,
  READY_POLL_LIMIT,
  STILL_PREPARING_AFTER_MS,
  classifyFinancialsAnswer,
  getFinancialsPollDelayMs,
  hasPendingSection,
  isStatementsPending,
  parseRetryAfterMs,
  readSourceReadiness,
  shouldPollReadyAnswer,
  type FinancialsAnswer,
} from '../features/financials/lib/financials-poll.ts';
import type {
  FinancialsReady,
  FinancialsSectionState,
  FinancialsStatementSource,
} from '../types/financials.ts';

const readyBody = (
  statements: FinancialsSectionState,
  tradingview: FinancialsSectionState,
  statementSource: FinancialsStatementSource | null,
): FinancialsReady => ({
  status: 'ready',
  symbol: 'AAOI',
  ticker: 'NASDAQ:AAOI',
  viewKind: 'company',
  cik: '0001158114',
  multiClassIssuer: false,
  statementSource,
  sections: { statements, tradingview },
  refreshing: false,
  statements: null,
  tradingview: null,
});

const answer = (overrides: Partial<FinancialsAnswer>): FinancialsAnswer => ({
  status: 200,
  body: undefined,
  retryAfter: null,
  stale: false,
  ...overrides,
});

/** The first ready answer of a chain unless `readyAnswers` says how many came before it. */
const classify = (value: FinancialsAnswer, readyAnswers = 0) =>
  classifyFinancialsAnswer(value, { readyAnswers });

/** A single-class SEC filer whose statements are settled, with Phase 3 sections. */
const settledSecBody = (overrides: Partial<FinancialsReady> = {}): FinancialsReady => ({
  ...readyBody('ready', 'ready', 'sec'),
  ...overrides,
});

const pricesBody = (prices: FinancialsSectionState): FinancialsReady =>
  settledSecBody({ sections: { statements: 'ready', tradingview: 'ready', prices } });

describe('getFinancialsPollDelayMs', () => {
  test('walks the backoff steps, then waits 15 s for every later poll', () => {
    assert.deepEqual(FINANCIALS_POLL_BACKOFF_SECONDS, [2, 2, 3, 5, 8]);
    assert.equal(FINANCIALS_POLL_SLOW_SECONDS, 15);
    const delays = [0, 1, 2, 3, 4, 5, 6, 40].map((attempt) =>
      getFinancialsPollDelayMs(attempt, null),
    );
    assert.deepEqual(delays, [2_000, 2_000, 3_000, 5_000, 8_000, 15_000, 15_000, 15_000]);
  });

  test('never polls faster than the server asks', () => {
    // The quiet window's 202 asks for up to 10 minutes.
    assert.equal(getFinancialsPollDelayMs(0, 600_000), 600_000);
    assert.equal(getFinancialsPollDelayMs(5, 30_000), 30_000);
  });

  test('a shorter Retry-After does not speed up the backoff', () => {
    assert.equal(getFinancialsPollDelayMs(0, 1_000), 2_000);
    assert.equal(getFinancialsPollDelayMs(7, 0), 15_000);
  });

  test('a negative or fractional attempt reads as the nearest whole step', () => {
    assert.equal(getFinancialsPollDelayMs(-3, null), 2_000);
    assert.equal(getFinancialsPollDelayMs(3.9, null), 5_000);
  });

  test('the 60 s still-preparing clock outlasts the whole backoff ladder', () => {
    // "Still preparing" must not show before the fast polls have had their chance.
    const ladderMs = FINANCIALS_POLL_BACKOFF_SECONDS.reduce((sum, seconds) => sum + seconds, 0) * 1_000;
    assert.ok(STILL_PREPARING_AFTER_MS > ladderMs);
    assert.equal(STILL_PREPARING_AFTER_MS, 60_000);
  });
});

describe('parseRetryAfterMs', () => {
  test('reads delta-seconds', () => {
    assert.equal(parseRetryAfterMs('2'), 2_000);
    assert.equal(parseRetryAfterMs(' 600 '), 600_000);
    assert.equal(parseRetryAfterMs('0'), 0);
    assert.equal(parseRetryAfterMs('1.5'), 1_500);
  });

  test('treats a missing, empty, negative or non-numeric header as absent', () => {
    assert.equal(parseRetryAfterMs(null), null);
    assert.equal(parseRetryAfterMs(''), null);
    assert.equal(parseRetryAfterMs('   '), null);
    assert.equal(parseRetryAfterMs('-5'), null);
    assert.equal(parseRetryAfterMs('soon'), null);
    assert.equal(parseRetryAfterMs('Wed, 21 Oct 2026 07:28:00 GMT'), null);
    assert.equal(parseRetryAfterMs('Infinity'), null);
  });
});

describe('isStatementsPending', () => {
  test('waits while the SEC section is pending, whatever the current source', () => {
    assert.equal(isStatementsPending(readyBody('pending', 'ready', 'tradingview')), true);
    assert.equal(isStatementsPending(readyBody('pending', 'pending', null)), true);
  });

  test('waits for TradingView only while no source is chosen', () => {
    assert.equal(isStatementsPending(readyBody('unavailable', 'pending', null)), true);
    assert.equal(isStatementsPending(readyBody('ready', 'pending', 'sec')), false);
  });

  test("waits for a multi-class issuer's TradingView document, which holds its per-share rows", () => {
    // GOOG opened after GOOGL: the CIK's SEC document is ready before GOOG's own TradingView one.
    const body = { ...readyBody('ready', 'pending', 'sec'), multiClassIssuer: true };
    assert.equal(isStatementsPending(body), true);
    assert.equal(isStatementsPending({ ...body, sections: { statements: 'ready', tradingview: 'ready' } }), false);
  });

  test('settles once both sections answered', () => {
    assert.equal(isStatementsPending(readyBody('ready', 'ready', 'sec')), false);
    assert.equal(isStatementsPending(readyBody('unavailable', 'ready', 'tradingview')), false);
    assert.equal(isStatementsPending(readyBody('failed', 'failed', null)), false);
    assert.equal(isStatementsPending(readyBody('unavailable', 'unavailable', null)), false);
  });
});

describe('classifyFinancialsAnswer', () => {
  test('a settled ready answer stops polling', () => {
    const body = readyBody('ready', 'ready', 'sec');
    assert.deepEqual(classify(answer({ body })), {
      kind: 'ready',
      response: body,
      pending: false,
      poll: false,
    });
  });

  test('a ready answer with pending statements keeps polling', () => {
    const body = readyBody('pending', 'ready', 'tradingview');
    assert.deepEqual(classify(answer({ body })), {
      kind: 'ready',
      response: body,
      pending: true,
      poll: true,
    });
  });

  test('a stale cached copy with statements is shown as it is, not polled', () => {
    // The scanner failed, so no poll can finish the pending SEC section: the stored TradingView
    // statements show instead of a skeleton that nothing will replace.
    const body = readyBody('pending', 'ready', 'tradingview');
    assert.deepEqual(classify(answer({ body, stale: true })), {
      kind: 'ready',
      response: body,
      pending: false,
      poll: false,
    });
  });

  test('a stale cached copy with no statements yet fails, so Retry is offered', () => {
    const body = readyBody('pending', 'pending', null);
    assert.deepEqual(classify(answer({ body, stale: true })), { kind: 'failed' });
  });

  test('an unavailable answer settles with its reason', () => {
    for (const reason of ['not-listed', 'unsupported-instrument', 'no-data'] as const) {
      assert.deepEqual(
        classify(answer({ body: { status: 'unavailable', symbol: 'X', reason } })),
        { kind: 'unavailable', reason },
      );
    }
  });

  test('a 202 polls after the larger of the header and the exact body delay', () => {
    const body = { status: 'pending', symbol: 'AAOI', sections: {}, retryAfterMs: 1_200 };
    assert.deepEqual(classify(answer({ status: 202, body, retryAfter: '2' })), {
      kind: 'pending',
      retryAfterMs: 2_000,
    });
    assert.deepEqual(
      classify(
        answer({ status: 202, body: { ...body, retryAfterMs: 540_500 }, retryAfter: '540' }),
      ),
      { kind: 'pending', retryAfterMs: 540_500 },
    );
    assert.deepEqual(classify(answer({ status: 202, body, retryAfter: null })), {
      kind: 'pending',
      retryAfterMs: 1_200,
    });
    assert.deepEqual(
      classify(
        answer({ status: 202, body: { status: 'pending', symbol: 'AAOI' }, retryAfter: 'x' }),
      ),
      { kind: 'pending', retryAfterMs: null },
    );
  });

  test('401 asks for one session re-read', () => {
    assert.deepEqual(classify(answer({ status: 401 })), { kind: 'unauthorized' });
  });

  test('429 waits for Retry-After and keeps the current state', () => {
    assert.deepEqual(classify(answer({ status: 429, retryAfter: '60' })), {
      kind: 'rate-limited',
      retryAfterMs: 60_000,
    });
    assert.deepEqual(classify(answer({ status: 429 })), {
      kind: 'rate-limited',
      retryAfterMs: null,
    });
  });

  test('server errors and unexpected statuses fail without a retry', () => {
    for (const status of [400, 404, 304, 500, 502, 503, 504]) {
      assert.deepEqual(
        classify(answer({ status, retryAfter: '30' })),
        { kind: 'failed' },
        `status ${status}`,
      );
    }
  });

  test('a body that did not parse, or has the wrong shape, fails', () => {
    const malformed: unknown[] = [
      undefined,
      null,
      'ready',
      [],
      { status: 'refreshing' },
      { status: 'ready', sections: null, statementSource: 'sec' },
      { status: 'ready', sections: {}, statementSource: 'yahoo' },
      { status: 'unavailable', reason: 'gone' },
      { status: 'pending', retryAfterMs: 2_000 },
    ];
    for (const body of malformed) {
      assert.deepEqual(classify(answer({ body })), { kind: 'failed' });
    }
    assert.deepEqual(classify(answer({ status: 202, body: undefined })), {
      kind: 'failed',
    });
    assert.deepEqual(classify(answer({ status: 202, body: { status: 'ready' } })), {
      kind: 'failed',
    });
  });
});

describe('the Phase 3 poll rule', () => {
  const live = (readyAnswers: number) => ({ stale: false, readyAnswers });

  test('TradingView pending on a single-class SEC filer polls; Statements is settled', () => {
    const body = settledSecBody({ sections: { statements: 'ready', tradingview: 'pending' } });
    assert.equal(isStatementsPending(body), false);
    assert.equal(shouldPollReadyAnswer(body, live(0)), true);
    assert.deepEqual(classify(answer({ body })), {
      kind: 'ready',
      response: body,
      pending: false,
      poll: true,
    });
  });

  test('prices pending polls; prices failed, unavailable or absent is settled', () => {
    const sections = { statements: 'ready', tradingview: 'ready' } as const;
    const pricesPending = settledSecBody({ sections: { ...sections, prices: 'pending' } });
    assert.equal(shouldPollReadyAnswer(pricesPending, live(0)), true);
    for (const prices of ['ready', 'failed', 'unavailable', undefined] as const) {
      const body = settledSecBody({ sections: { ...sections, prices } });
      assert.equal(shouldPollReadyAnswer(body, live(0)), false, `prices ${prices}`);
    }
  });

  test('a refresh under way polls', () => {
    assert.equal(shouldPollReadyAnswer(settledSecBody({ refreshing: true }), live(0)), true);
    assert.equal(shouldPollReadyAnswer(settledSecBody(), live(0)), false);
  });

  test(`each new reason polls after the first ${READY_POLL_LIMIT} ready answers only`, () => {
    assert.equal(READY_POLL_LIMIT, 12);
    const bodies = [
      settledSecBody({ sections: { statements: 'ready', tradingview: 'pending' } }),
      pricesBody('pending'),
      settledSecBody({ refreshing: true }),
    ];
    for (const body of bodies) {
      // `readyAnswers` counts the ready answers before this one: the 12th still asks again,
      // the 13th does not.
      assert.deepEqual(classify(answer({ body }), READY_POLL_LIMIT - 1), {
        kind: 'ready',
        response: body,
        pending: false,
        poll: true,
      });
      assert.deepEqual(classify(answer({ body }), READY_POLL_LIMIT), {
        kind: 'ready',
        response: body,
        pending: false,
        poll: false,
      });
    }
  });

  test('a chain that began with 202s still gets its 12 ready answers', () => {
    // 202s do not count: the hook passes only the ready answers it has seen.
    const pendingBody = { status: 'pending', symbol: 'AAOI', sections: {}, retryAfterMs: 2_000 };
    let readyAnswers = 0;
    let polls = 0;
    for (let index = 0; index < 20; index += 1) {
      const step = classify(answer({ status: 202, body: pendingBody }), readyAnswers);
      assert.equal(step.kind, 'pending');
    }
    const body = settledSecBody({ refreshing: true });
    for (let index = 0; index < 30; index += 1) {
      const step = classify(answer({ body }), readyAnswers);
      assert.equal(step.kind, 'ready');
      readyAnswers += 1;
      if (step.kind === 'ready' && step.poll) polls += 1;
      else break;
    }
    assert.equal(polls, READY_POLL_LIMIT);
    assert.equal(readyAnswers, READY_POLL_LIMIT + 1);
  });

  test('statements pending keeps the Phase 2 rule: polled past the cap', () => {
    const body = readyBody('pending', 'ready', 'tradingview');
    assert.equal(shouldPollReadyAnswer(body, live(500)), true);
    assert.deepEqual(classify(answer({ body }), 500), {
      kind: 'ready',
      response: body,
      pending: true,
      poll: true,
    });
  });

  test('a stale copy never polls, for any reason', () => {
    const stale = { stale: true, readyAnswers: 0 };
    for (const body of [
      readyBody('pending', 'ready', 'tradingview'),
      settledSecBody({ sections: { statements: 'ready', tradingview: 'pending' } }),
      pricesBody('pending'),
      settledSecBody({ refreshing: true }),
    ]) {
      assert.equal(shouldPollReadyAnswer(body, stale), false);
    }
    const body = settledSecBody({ refreshing: true });
    assert.deepEqual(classify(answer({ body, stale: true })), {
      kind: 'ready',
      response: body,
      pending: false,
      poll: false,
    });
  });

  test('readSourceReadiness: loading only while pending and polling', () => {
    const states = ['ready', 'pending', 'unavailable', 'failed', undefined] as const;
    const table = states.flatMap((state) =>
      [true, false].map((isPolling) => [state, isPolling, readSourceReadiness(state, isPolling)]),
    );
    assert.deepEqual(table, [
      ['ready', true, 'ready'],
      ['ready', false, 'ready'],
      ['pending', true, 'loading'],
      ['pending', false, 'unavailable'],
      ['unavailable', true, 'unavailable'],
      ['unavailable', false, 'unavailable'],
      ['failed', true, 'unavailable'],
      ['failed', false, 'unavailable'],
      [undefined, true, 'unavailable'],
      [undefined, false, 'unavailable'],
    ]);
  });

  test('hasPendingSection: any of the three sections pending', () => {
    assert.equal(hasPendingSection(settledSecBody()), false);
    assert.equal(hasPendingSection(readyBody('pending', 'ready', 'sec')), true);
    assert.equal(hasPendingSection(readyBody('ready', 'pending', 'sec')), true);
    assert.equal(
      hasPendingSection(
        pricesBody('pending'),
      ),
      true,
    );
    assert.equal(
      hasPendingSection(
        pricesBody('failed'),
      ),
      false,
    );
    // A refresh is not a pending section: the stored answer is complete while it runs.
    assert.equal(hasPendingSection(settledSecBody({ refreshing: true })), false);
  });
});
