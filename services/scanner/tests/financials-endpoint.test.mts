import assert from 'node:assert/strict';
import { test } from 'node:test';

import type {
  FinancialsHeartbeat,
  FinancialsSymbolState,
  StoredFinancialsDocument,
} from '../src/financials-db.ts';
import { planFinancialsAnswer, type FinancialsReading } from '../src/financials-endpoint.ts';

/**
 * The decisions `GET /financials` makes from what it read. The Postgres suite
 * (financials-refresh-postgres) covers the same endpoint against stored documents; these are the
 * states that are awkward to reach there: SEC disabled, the quiet window, a symbol that gave up.
 */

const NOON_MS = Date.UTC(2026, 9, 9, 12);

const listing = (viewKind: 'company' | 'fund' = 'company') => ({
  symbol: 'AAPL',
  exchange: 'NASDAQ',
  instrumentType: viewKind === 'fund' ? 'fund' : 'stock',
  typespecs: viewKind === 'fund' ? ['etf'] : ['common'],
  viewKind,
});

const symbolState = (overrides: Partial<FinancialsSymbolState> = {}): FinancialsSymbolState => ({
  symbol: 'AAPL',
  exchange: 'NASDAQ',
  viewKind: 'company',
  cik: '0000320193',
  multiClassIssuer: false,
  identityCheckedAt: new Date(NOON_MS - 3_600_000),
  lastViewedAt: new Date(NOON_MS - 60_000),
  tradingviewCheckedAt: new Date(NOON_MS - 3_600_000),
  requestedAt: null,
  priority: 0,
  lockedUntil: null,
  attempts: 0,
  nextAttemptAt: null,
  lastError: null,
  viewStampDue: false,
  acceptsRequest: true,
  leased: false,
  ...overrides,
});

const storedDocument = (
  documentText: string | null,
  overrides: Partial<StoredFinancialsDocument> = {},
): StoredFinancialsDocument => ({
  status: documentText === null ? 'empty' : 'ready',
  documentText,
  asOf: '2026-06-27',
  fetchedAt: new Date(NOON_MS - 3_600_000),
  checkedAt: new Date(NOON_MS - 3_600_000),
  stale: false,
  hasAnnualHistory: documentText !== null,
  ...overrides,
});

const heartbeat = (state: FinancialsHeartbeat['state'], ageMs = 5_000): FinancialsHeartbeat => ({
  beatAt: new Date(NOON_MS - ageMs),
  state,
  ageMs,
});

const SEC_TEXT = '{"source": "sec-statements", "cik": "0000320193"}';
const TRADINGVIEW_TEXT = '{"source": "tradingview", "ticker": "NASDAQ:AAPL"}';

const reading = (overrides: Partial<FinancialsReading> = {}): FinancialsReading => ({
  symbol: 'AAPL',
  listing: listing(),
  state: symbolState(),
  documents: {
    secStatements: storedDocument(SEC_TEXT),
    tradingview: storedDocument(TRADINGVIEW_TEXT),
  },
  heartbeat: heartbeat('idle'),
  ...overrides,
});

test('a ready answer carries the stored documents as they were stored', () => {
  const plan = planFinancialsAnswer(reading(), NOON_MS);
  assert.equal(plan.answer.status, 200);
  assert.equal(plan.needsRefresh, false);
  assert.equal(plan.recordView, false, 'nothing to write for a recent view of fresh documents');
  // The text is spliced, not re-serialized: the stored spacing survives.
  assert.ok(
    plan.answer.body.endsWith(`"statements":${SEC_TEXT},"tradingview":${TRADINGVIEW_TEXT}}`),
  );
  assert.deepEqual(Object.keys(JSON.parse(plan.answer.body)), [
    'status',
    'symbol',
    'ticker',
    'viewKind',
    'cik',
    'multiClassIssuer',
    'statementSource',
    'sections',
    'refreshing',
    'statements',
    'tradingview',
  ]);
});

test('with SEC disabled a known filer stops waiting for its SEC document', () => {
  const plan = planFinancialsAnswer(
    reading({
      documents: { secStatements: null, tradingview: storedDocument(TRADINGVIEW_TEXT) },
      heartbeat: heartbeat('sec-disabled'),
    }),
    NOON_MS,
  );
  assert.equal(plan.needsRefresh, false, 'a request would only refetch TradingView');
  assert.equal(plan.recordView, false);
  const body = JSON.parse(plan.answer.body);
  assert.equal(body.statementSource, 'tradingview');
  assert.deepEqual(body.sections, { statements: 'unavailable', tradingview: 'ready' });

  // The same symbol under a worker with SEC on waits for the filing.
  const waiting = planFinancialsAnswer(
    reading({ documents: { secStatements: null, tradingview: storedDocument(TRADINGVIEW_TEXT) } }),
    NOON_MS,
  );
  assert.equal(waiting.needsRefresh, true);
  assert.equal(waiting.recordView, true);
  assert.deepEqual(JSON.parse(waiting.answer.body).sections, {
    statements: 'pending',
    tradingview: 'ready',
  });
  assert.equal(JSON.parse(waiting.answer.body).refreshing, true);
});

test('until the worker resolves the CIK a company waits for SEC statements', () => {
  const plan = planFinancialsAnswer(
    reading({
      state: symbolState({
        cik: null,
        identityCheckedAt: null,
        requestedAt: '2026-10-09T11:59:00.000000Z',
      }),
      documents: { secStatements: null, tradingview: storedDocument(TRADINGVIEW_TEXT) },
    }),
    NOON_MS,
  );
  assert.equal(plan.needsRefresh, true);
  assert.equal(plan.recordView, false, 'the priority-0 request is already pending');
  const body = JSON.parse(plan.answer.body);
  assert.deepEqual(body.sections, { statements: 'pending', tradingview: 'ready' });
  assert.equal(body.refreshing, true);
});

test('in the quiet window a new symbol is asked to come back when the window ends', () => {
  const nothingStored = { secStatements: null, tradingview: null };
  // 08:49:30 in Jerusalem: the worker wakes in 30 seconds.
  const nearEnd = planFinancialsAnswer(
    reading({ state: null, documents: nothingStored, heartbeat: heartbeat('quiet-window') }),
    Date.UTC(2026, 9, 9, 5, 49, 30),
  );
  assert.equal(nearEnd.answer.status, 202);
  assert.equal(nearEnd.answer.headers['retry-after'], '30');
  assert.equal(JSON.parse(nearEnd.answer.body).retryAfterMs, 30_000);
  assert.equal(nearEnd.recordView, true);
  // 08:00: fifty minutes remain, but a client is never told to wait more than ten.
  const start = planFinancialsAnswer(
    reading({ state: null, documents: nothingStored, heartbeat: heartbeat('quiet-window') }),
    Date.UTC(2026, 9, 9, 5),
  );
  assert.equal(JSON.parse(start.answer.body).retryAfterMs, 600_000);
});

test('a symbol that used up its attempts is failed, not polled every 2 seconds', () => {
  const plan = planFinancialsAnswer(
    reading({
      state: symbolState({
        attempts: 5,
        lastError: 'TradingView: The financials history provider returned HTTP 503.',
        nextAttemptAt: new Date(NOON_MS + 24 * 3_600_000),
        acceptsRequest: false,
      }),
      documents: { secStatements: null, tradingview: null },
    }),
    NOON_MS,
  );
  assert.equal(plan.needsRefresh, true);
  assert.equal(plan.recordView, false, 'a demand inside the give-up window is not recorded');
  assert.equal(plan.answer.status, 202);
  const body = JSON.parse(plan.answer.body);
  assert.deepEqual(body.sections, { statements: 'failed', tradingview: 'failed' });
  assert.equal(body.retryAfterMs, 600_000);
});

test('a stored answer is served while the worker is down; nothing stored is a 503', () => {
  const down = heartbeat('idle', 3 * 60_000);
  const stored = planFinancialsAnswer(reading({ heartbeat: down }), NOON_MS);
  assert.equal(stored.answer.status, 200);

  const nothing = planFinancialsAnswer(
    reading({
      state: null,
      documents: { secStatements: null, tradingview: null },
      heartbeat: down,
    }),
    NOON_MS,
  );
  assert.equal(nothing.answer.status, 503);
  assert.equal(nothing.answer.headers['retry-after'], '30');
  assert.equal(nothing.recordView, true, 'the view still queues for when the worker returns');

  const never = planFinancialsAnswer(
    reading({
      state: null,
      documents: { secStatements: null, tradingview: null },
      heartbeat: null,
    }),
    NOON_MS,
  );
  assert.equal(never.answer.status, 503);
});

test('a view of a prewarmed symbol is recorded and raises its request to priority 0', () => {
  const plan = planFinancialsAnswer(
    reading({
      state: symbolState({
        priority: 3,
        requestedAt: '2026-10-09T11:00:00.000000Z',
        lastViewedAt: null,
        viewStampDue: true,
      }),
      documents: { secStatements: null, tradingview: null },
    }),
    NOON_MS,
  );
  assert.equal(plan.recordView, true);
  assert.equal(plan.needsRefresh, true);
  assert.equal(plan.answer.status, 202);
});

test('an hour-old view of fresh documents is stamped without a request', () => {
  const plan = planFinancialsAnswer(
    reading({ state: symbolState({ viewStampDue: true }) }),
    NOON_MS,
  );
  assert.equal(plan.recordView, true);
  assert.equal(plan.needsRefresh, false);
  assert.equal(JSON.parse(plan.answer.body).refreshing, false);
});

test('a stale document is served and refreshed', () => {
  const plan = planFinancialsAnswer(
    reading({
      documents: {
        secStatements: storedDocument(SEC_TEXT, { stale: true }),
        tradingview: storedDocument(TRADINGVIEW_TEXT),
      },
    }),
    NOON_MS,
  );
  assert.equal(plan.recordView, true);
  assert.equal(plan.needsRefresh, true);
  assert.equal(plan.answer.status, 200);
  assert.equal(JSON.parse(plan.answer.body).refreshing, true);
});

test('a fund answers ready once TradingView has answered, with no statements to wait for', () => {
  const fund = reading({
    symbol: 'SPY',
    listing: { ...listing('fund'), symbol: 'SPY', exchange: 'AMEX' },
    state: symbolState({ symbol: 'SPY', viewKind: 'fund', cik: null }),
    documents: { secStatements: null, tradingview: null },
  });
  const pending = planFinancialsAnswer(fund, NOON_MS);
  assert.equal(pending.answer.status, 202);
  assert.deepEqual(JSON.parse(pending.answer.body).sections, {
    statements: 'unavailable',
    tradingview: 'pending',
  });

  const answered = planFinancialsAnswer(
    { ...fund, documents: { secStatements: null, tradingview: storedDocument(null) } },
    NOON_MS,
  );
  assert.equal(answered.answer.status, 200);
  assert.equal(answered.needsRefresh, false);
  const body = JSON.parse(answered.answer.body);
  assert.equal(body.viewKind, 'fund');
  assert.equal(body.ticker, 'AMEX:SPY');
  assert.equal(body.statementSource, null);
});

test('a company both sources answered empty is unavailable, not pending', () => {
  const plan = planFinancialsAnswer(
    reading({
      documents: { secStatements: storedDocument(null), tradingview: storedDocument(null) },
    }),
    NOON_MS,
  );
  assert.equal(plan.answer.status, 200);
  assert.deepEqual(JSON.parse(plan.answer.body), {
    status: 'unavailable',
    symbol: 'AAPL',
    reason: 'no-data',
  });
});

test('statements come from the document with fiscal years, SEC first', () => {
  const readSource = (secYears: boolean, tradingviewYears: boolean) =>
    JSON.parse(
      planFinancialsAnswer(
        reading({
          documents: {
            secStatements: storedDocument(SEC_TEXT, { hasAnnualHistory: secYears }),
            tradingview: storedDocument(TRADINGVIEW_TEXT, { hasAnnualHistory: tradingviewYears }),
          },
        }),
        NOON_MS,
      ).answer.body,
    ).statementSource;
  assert.equal(readSource(true, true), 'sec');
  // ExxonMobil Holdings (CIK 0002115436) has filed one 10-Q: two quarters and no fiscal year.
  // TradingView carries XOM's full history, so its statements are read instead.
  assert.equal(readSource(false, true), 'tradingview');
  assert.equal(readSource(false, false), 'sec', 'quarters are better than nothing');
});
