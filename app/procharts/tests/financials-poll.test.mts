import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import {
  FINANCIALS_POLL_BACKOFF_SECONDS,
  FINANCIALS_POLL_SLOW_SECONDS,
  READY_POLL_LIMIT,
  STILL_PREPARING_AFTER_MS,
  classifyFinancialsAnswer,
  countReadyAnswer,
  getFinancialsPollDelayMs,
  hasPendingSection,
  isFundScanMissing,
  isStatementsPending,
  parseRetryAfterMs,
  readSourceReadiness,
  settleFailedPoll,
  shouldPollReadyAnswer,
  type FinancialsAnswer,
  type FinancialsPollStep,
} from '../features/financials/lib/financials-poll.ts';
import { readQuoteDocument } from '../features/financials/lib/quote-document.ts';
import type { FinancialsDocumentState } from '../features/financials/types.ts';
import type {
  FinancialsReady,
  FinancialsSectionState,
  FinancialsStatementSource,
} from '../types/financials.ts';
import { loadReadyFixture, stripPhase4Fields } from './fixtures/financials/financials-fixtures.mts';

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

const PHASE_4_SECTIONS = ['quote', 'yahooDividends'] as const;

/** A settled SEC filer whose quote or Yahoo section is `state`, with no refresh under way. */
const phase4Body = (
  section: (typeof PHASE_4_SECTIONS)[number],
  state: FinancialsSectionState | undefined,
): FinancialsReady =>
  settledSecBody({
    sections: { statements: 'ready', tradingview: 'ready', prices: 'ready', [section]: state },
  });

/** The hook asks again after a 202, a 429 or a ready answer that polls; anything else ends it. */
const asksAgain = (step: FinancialsPollStep): boolean =>
  step.kind === 'pending' || step.kind === 'rate-limited' || (step.kind === 'ready' && step.poll);

/**
 * One request chain as the hook runs it: each answer is classified with the chain's
 * `readyAnswers`, which `countReadyAnswer` then advances, until a step does not ask again.
 */
const runChain = (answers: readonly FinancialsAnswer[]): FinancialsPollStep[] => {
  const steps: FinancialsPollStep[] = [];
  let readyAnswers = 0;
  for (const value of answers) {
    const step = classify(value, readyAnswers);
    readyAnswers = countReadyAnswer(step, readyAnswers);
    steps.push(step);
    if (!asksAgain(step)) break;
  }
  return steps;
};

const repeat = (count: number, value: FinancialsAnswer): FinancialsAnswer[] =>
  Array.from({ length: count }, () => value);

const pendingAnswer = answer({
  status: 202,
  body: { status: 'pending', symbol: 'AAOI', sections: {}, retryAfterMs: 2_000 },
});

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
      phase4Body('quote', 'pending'),
      phase4Body('yahooDividends', 'pending'),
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

  test('countReadyAnswer counts only ready answers that poll for a new reason', () => {
    const settled = settledSecBody();
    const steps: [FinancialsPollStep, number][] = [
      [{ kind: 'pending', retryAfterMs: 2_000 }, 5],
      [{ kind: 'rate-limited', retryAfterMs: null }, 5],
      [{ kind: 'unauthorized' }, 5],
      [{ kind: 'unavailable', reason: 'no-data' }, 5],
      [{ kind: 'failed' }, 5],
      // The Statements wait polls uncapped and does not count.
      [{ kind: 'ready', response: settled, pending: true, poll: true }, 5],
      // A settled answer ends the chain; there is nothing left to count for.
      [{ kind: 'ready', response: settled, pending: false, poll: false }, 5],
      [{ kind: 'ready', response: settled, pending: false, poll: true }, 6],
    ];
    for (const [step, expected] of steps) {
      assert.equal(countReadyAnswer(step, 5), expected, JSON.stringify(step));
    }
  });

  test('a chain that began with 202s still gets its 12 ready answers', () => {
    const steps = runChain([
      ...repeat(20, pendingAnswer),
      ...repeat(30, answer({ body: settledSecBody({ refreshing: true }) })),
    ]);
    const ready = steps.filter((step) => step.kind === 'ready');
    assert.equal(steps.length, 20 + READY_POLL_LIMIT + 1);
    assert.equal(ready.length, READY_POLL_LIMIT + 1);
    // The first 12 ready answers ask again, the 13th ends the chain.
    assert.deepEqual(
      ready.map((step) => step.poll),
      [...Array.from({ length: READY_POLL_LIMIT }, () => true), false],
    );
  });

  test('a long Statements wait does not use up the polls for prices that appear after it', () => {
    // A new symbol: TradingView is stored first, SEC lands minutes later on an answer whose price
    // read ran out of time. The Statements wait polls uncapped and leaves all 12 for prices.
    const statementsWait = answer({ body: readyBody('pending', 'ready', 'tradingview') });
    const steps = runChain([
      ...repeat(3, pendingAnswer),
      ...repeat(20, statementsWait),
      ...repeat(30, answer({ body: pricesBody('pending') })),
    ]);
    const prices = steps.slice(3 + 20);
    assert.ok(steps.slice(0, 3 + 20).every(asksAgain));
    assert.equal(prices.length, READY_POLL_LIMIT + 1);
    assert.deepEqual(
      prices.map((step) => step.kind === 'ready' && step.poll),
      [...Array.from({ length: READY_POLL_LIMIT }, () => true), false],
    );
  });

  test('a refresh that appears after the Statements wait still polls', () => {
    const steps = runChain([
      ...repeat(15, answer({ body: readyBody('pending', 'ready', 'tradingview') })),
      answer({ body: settledSecBody({ refreshing: true }) }),
    ]);
    assert.equal(steps.length, 16);
    assert.ok(steps.every(asksAgain));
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
      phase4Body('quote', 'pending'),
      phase4Body('yahooDividends', 'pending'),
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

  test('hasPendingSection: any of the five sections pending', () => {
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
    for (const section of PHASE_4_SECTIONS) {
      assert.equal(hasPendingSection(phase4Body(section, 'pending')), true, section);
      for (const state of ['ready', 'unavailable', 'failed', undefined] as const) {
        assert.equal(hasPendingSection(phase4Body(section, state)), false, `${section} ${state}`);
      }
    }
    // A refresh is not a pending section: the stored answer is complete while it runs.
    assert.equal(hasPendingSection(settledSecBody({ refreshing: true })), false);
  });
});

describe('the Phase 4 poll rule', () => {
  const live = (readyAnswers: number) => ({ stale: false, readyAnswers });

  test('quote or Yahoo pending polls inside the cap; ready, failed, unavailable or absent does not', () => {
    for (const section of PHASE_4_SECTIONS) {
      // No refresh flag: the section's own clause decides.
      const pending = phase4Body(section, 'pending');
      assert.equal(isStatementsPending(pending), false, section);
      assert.equal(shouldPollReadyAnswer(pending, live(0)), true, section);
      assert.equal(shouldPollReadyAnswer(pending, live(READY_POLL_LIMIT - 1)), true, section);
      assert.equal(shouldPollReadyAnswer(pending, live(READY_POLL_LIMIT)), false, section);
      for (const state of ['ready', 'failed', 'unavailable', undefined] as const) {
        const body = phase4Body(section, state);
        assert.equal(shouldPollReadyAnswer(body, live(0)), false, `${section} ${state}`);
      }
    }
  });

  test('one count serves every capped reason: a section pending after 12 polls gets none', () => {
    // Prices ran out of time on 12 answers, then the quote went pending: the chain is spent.
    const steps = runChain([
      ...repeat(READY_POLL_LIMIT, answer({ body: pricesBody('pending') })),
      ...repeat(5, answer({ body: phase4Body('quote', 'pending') })),
    ]);
    assert.equal(steps.length, READY_POLL_LIMIT + 1);
    assert.deepEqual(
      steps.map((step) => step.kind === 'ready' && step.poll),
      [...Array.from({ length: READY_POLL_LIMIT }, () => true), false],
    );
    // The same between the two Phase 4 sections, in either order.
    for (const [first, second] of [
      ['quote', 'yahooDividends'],
      ['yahooDividends', 'quote'],
    ] as const) {
      const shared = runChain([
        ...repeat(7, answer({ body: phase4Body(first, 'pending') })),
        ...repeat(10, answer({ body: phase4Body(second, 'pending') })),
      ]);
      const last = shared.at(-1);
      assert.equal(shared.length, READY_POLL_LIMIT + 1, `${first} then ${second}`);
      assert.ok(last?.kind === 'ready');
      assert.equal(last.poll, false);
    }
  });

  test('readiness: what each wire state reads as on screen', () => {
    // `isPolling` is the last ready step's `poll`; a document counts only when the reader takes it.
    const readQuote = (response: FinancialsReady, isPolling: boolean) => {
      const readiness = readSourceReadiness(response.sections.quote, isPolling);
      return readiness === 'ready' && readQuoteDocument(response, readiness) === null
        ? 'unavailable'
        : readiness;
    };
    const stepOf = (value: FinancialsAnswer, readyAnswers = 0) => {
      const step = classify(value, readyAnswers);
      assert.ok(step.kind === 'ready');
      return step;
    };
    const fixture = loadReadyFixture('aapl');
    const withQuoteState = (quote: FinancialsSectionState): FinancialsReady => ({
      ...fixture,
      sections: { ...fixture.sections, quote },
      quote: null,
    });
    const rejected = {
      ...fixture,
      quote: { ...fixture.quote, schemaVersion: 2 },
    } as unknown as FinancialsReady;
    const pending = withQuoteState('pending');
    const rows: [string, FinancialsReady, boolean][] = [
      ['absent (an older scanner, a pre-deploy copy)', stripPhase4Fields(fixture), false],
      ['ready with a document the reader takes', fixture, false],
      ['ready with a document the reader rejects', rejected, false],
      ['failed', withQuoteState('failed'), false],
      ['unavailable', withQuoteState('unavailable'), false],
      ['pending while polling', pending, stepOf(answer({ body: pending })).poll],
      ['pending past the cap', pending, stepOf(answer({ body: pending }), READY_POLL_LIMIT).poll],
      ['pending on a stale copy', pending, stepOf(answer({ body: pending, stale: true })).poll],
    ];
    assert.deepEqual(
      rows.map(([name, response, isPolling]) => [name, readQuote(response, isPolling)]),
      [
        ['absent (an older scanner, a pre-deploy copy)', 'unavailable'],
        ['ready with a document the reader takes', 'ready'],
        ['ready with a document the reader rejects', 'unavailable'],
        ['failed', 'unavailable'],
        ['unavailable', 'unavailable'],
        ['pending while polling', 'loading'],
        ['pending past the cap', 'unavailable'],
        ['pending on a stale copy', 'unavailable'],
      ],
    );
    // After a failed poll the page stays and stops polling: the pending quote reads unavailable.
    const failedPoll = settleFailedPoll({
      status: 'ready',
      response: pending,
      pending: false,
      stillPreparing: false,
      isStale: false,
      isPolling: true,
    });
    assert.ok(failedPoll.status === 'ready');
    assert.equal(readQuote(failedPoll.response, failedPoll.isPolling), 'unavailable');
  });
});

describe('settleFailedPoll', () => {
  const readyState = (response: FinancialsReady, pending = false): FinancialsDocumentState => ({
    status: 'ready',
    response,
    pending,
    stillPreparing: true,
    isStale: false,
    isPolling: true,
  });

  test('a failure before any ready answer fails the chain', () => {
    assert.deepEqual(settleFailedPoll({ status: 'loading' }), { status: 'failed' });
    assert.deepEqual(settleFailedPoll({ status: 'preparing', stillPreparing: false }), {
      status: 'failed',
    });
  });

  test('a document on screen stays and stops polling; its pending sources read unavailable', () => {
    // A refresh poll of a settled page, and a prices poll: a 503 or a network error keeps the page.
    for (const response of [settledSecBody({ refreshing: true }), pricesBody('pending')]) {
      assert.deepEqual(settleFailedPoll(readyState(response)), {
        ...readyState(response),
        isPolling: false,
      });
    }
    const next = settleFailedPoll(readyState(pricesBody('pending')));
    assert.ok(next.status === 'ready');
    assert.equal(readSourceReadiness(next.response.sections.prices, next.isPolling), 'unavailable');
  });

  test('a Statements wait shows the stored statements, as a stale copy does', () => {
    const response = readyBody('pending', 'ready', 'tradingview');
    assert.deepEqual(settleFailedPoll(readyState(response, true)), {
      ...readyState(response),
      pending: false,
      isPolling: false,
    });
  });

  test('a Statements wait with no statements stored fails, so Retry is offered', () => {
    const response = readyBody('pending', 'pending', null);
    assert.deepEqual(settleFailedPoll(readyState(response, true)), { status: 'failed' });
  });
});

describe('the Phase 6 poll rule', () => {
  const live = (readyAnswers: number) => ({ stale: false, readyAnswers });
  const spy = loadReadyFixture('spy');
  const fundBody = (
    section: 'fund' | 'fundSeries',
    state: FinancialsSectionState | undefined,
  ): FinancialsReady => ({ ...spy, sections: { ...spy.sections, [section]: state } });

  test('a fund source pending polls inside the cap; ready, failed, unavailable or absent does not', () => {
    for (const section of ['fund', 'fundSeries'] as const) {
      const pending = fundBody(section, 'pending');
      assert.equal(isStatementsPending(pending), false, section);
      assert.equal(hasPendingSection(pending), true, section);
      assert.equal(shouldPollReadyAnswer(pending, live(0)), true, section);
      assert.equal(shouldPollReadyAnswer(pending, live(READY_POLL_LIMIT)), false, section);
      for (const state of ['ready', 'failed', 'unavailable', undefined] as const) {
        const body = fundBody(section, state);
        assert.equal(hasPendingSection(body), false, `${section} ${state}`);
        assert.equal(shouldPollReadyAnswer(body, live(0)), false, `${section} ${state}`);
      }
    }
    assert.equal(shouldPollReadyAnswer(spy, live(0)), false, 'the SPY fixture is settled');
  });

  test('a fund answer without its scan document (an older scanner) reads pending and polls', () => {
    const legacy: FinancialsReady = {
      ...spy,
      sections: { ...spy.sections, tradingview: 'unavailable' },
      fundScan: undefined,
      fund: undefined,
      fundSeries: undefined,
    };
    delete legacy.sections.fund;
    delete legacy.sections.fundSeries;
    assert.equal(isFundScanMissing(legacy), true);
    assert.equal(isFundScanMissing(spy), false);
    assert.equal(isFundScanMissing(settledSecBody()), false, 'a company never has one');
    assert.equal(hasPendingSection(legacy), true);
    assert.equal(shouldPollReadyAnswer(legacy, live(0)), true);
    assert.equal(shouldPollReadyAnswer(legacy, live(READY_POLL_LIMIT)), false);
    assert.equal(shouldPollReadyAnswer(legacy, { stale: true, readyAnswers: 0 }), false);
  });
});
