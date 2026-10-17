import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  FINANCIALS_GIVE_UP_MS,
  FINANCIALS_MAX_ATTEMPTS,
  hashFinancialsDocument,
  planFinancialsRetry,
  resolveFinancialsViewKind,
} from '../src/financials-db.ts';

const MINUTE_MS = 60_000;

test('a failure backs off 2, 4, 8 and 16 minutes, and the fifth gives up for a day', () => {
  assert.equal(FINANCIALS_MAX_ATTEMPTS, 5);
  assert.deepEqual(planFinancialsRetry(0), { attempts: 1, delayMs: 2 * MINUTE_MS, givesUp: false });
  assert.deepEqual(planFinancialsRetry(1), { attempts: 2, delayMs: 4 * MINUTE_MS, givesUp: false });
  assert.deepEqual(planFinancialsRetry(2), { attempts: 3, delayMs: 8 * MINUTE_MS, givesUp: false });
  assert.deepEqual(planFinancialsRetry(3), {
    attempts: 4,
    delayMs: 16 * MINUTE_MS,
    givesUp: false,
  });
  assert.deepEqual(planFinancialsRetry(4), {
    attempts: 5,
    delayMs: FINANCIALS_GIVE_UP_MS,
    givesUp: true,
  });
  assert.equal(FINANCIALS_GIVE_UP_MS, 24 * 60 * MINUTE_MS);
  // A row that somehow failed past the limit still gives up rather than backing off for ever.
  assert.deepEqual(planFinancialsRetry(9), {
    attempts: 10,
    delayMs: FINANCIALS_GIVE_UP_MS,
    givesUp: true,
  });
});

test('the content hash is the SHA-256 of the exact JSON text', () => {
  // `printf '{"a":1}' | shasum -a 256`
  assert.equal(
    hashFinancialsDocument('{"a":1}'),
    '015abd7f5cc57a2dd94b7590f04ad8084273905ee33ec5cebeae62276a97f862',
  );
  assert.match(hashFinancialsDocument(JSON.stringify({ source: 'tradingview' })), /^[0-9a-f]{64}$/);
});

test('view kinds follow TradingView: ETFs and mutual funds get the fund view', () => {
  // Types and typespecs as TradingView's scanner reports them (2026-10-09).
  assert.equal(resolveFinancialsViewKind('stock', ['common']), 'company', 'AAPL');
  assert.equal(resolveFinancialsViewKind('stock', ['preferred']), 'company', 'SOJD');
  assert.equal(resolveFinancialsViewKind('dr', []), 'company', 'TSM');
  assert.equal(resolveFinancialsViewKind('fund', ['etf']), 'fund', 'SPY');
  assert.equal(resolveFinancialsViewKind('fund', ['mutual']), 'fund');
  assert.equal(resolveFinancialsViewKind('fund', ['closedend']), 'company');
  assert.equal(resolveFinancialsViewKind('stock', ['fund', 'etf']), 'fund');
  assert.equal(resolveFinancialsViewKind('structured', ['etn']), 'fund');
  assert.equal(resolveFinancialsViewKind('structured', []), 'none', 'SOMN');
  assert.equal(resolveFinancialsViewKind('index', []), 'none');
});

test('a fund whose typespecs no directory pass has written is untyped, not a company', () => {
  assert.equal(resolveFinancialsViewKind('fund', null), 'untyped');
  // An empty array is a written answer: a fund with no fund-like typespec keeps the company view.
  assert.equal(resolveFinancialsViewKind('fund', []), 'company');
  assert.equal(resolveFinancialsViewKind('stock', null), 'company');
  assert.equal(resolveFinancialsViewKind('dr', null), 'company');
  assert.equal(resolveFinancialsViewKind('index', null), 'none');
});
