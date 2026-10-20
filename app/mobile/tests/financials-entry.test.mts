import assert from 'node:assert/strict';
import test from 'node:test';
import type { FinancialsDocumentState } from '../../procharts/features/financials/types.ts';
import { loadReadyFixture } from '../../procharts/tests/fixtures/financials/financials-fixtures.mts';
import {
  isDepositaryReceipt,
  resolveFinancialsEntry,
  type StockInstrumentState,
} from '../features/financials/lib/financials-entry.ts';

const LOADING: FinancialsDocumentState = { status: 'loading' };
const settled = (type: string, typespecs: string[]): StockInstrumentState => ({
  status: 'settled',
  instrument: { type, typespecs },
});

test("the listing's kind decides first, through the website's fund rule", () => {
  assert.equal(resolveFinancialsEntry({ status: 'loading' }, LOADING), 'pending');
  assert.equal(resolveFinancialsEntry(settled('stock', ['common']), LOADING), 'financials');
  assert.equal(resolveFinancialsEntry(settled('dr', []), LOADING), 'financials');
  assert.equal(resolveFinancialsEntry(settled('fund', ['etf']), LOADING), 'profile');
  assert.equal(resolveFinancialsEntry(settled('structured', ['etn']), LOADING), 'profile');
  assert.equal(resolveFinancialsEntry(settled('structured', []), LOADING), null);
  // No typed directory row, or the details request failed: Financials until the answer says.
  assert.equal(
    resolveFinancialsEntry({ status: 'settled', instrument: null }, LOADING),
    'financials',
  );
});

test("a ready answer's viewKind wins over the listing", () => {
  const ready = (name: string): FinancialsDocumentState => ({
    status: 'ready',
    response: loadReadyFixture(name),
    pending: false,
    stillPreparing: false,
    isStale: false,
    isPolling: false,
  });
  assert.equal(
    resolveFinancialsEntry({ status: 'settled', instrument: null }, ready('spy')),
    'profile',
  );
  assert.equal(resolveFinancialsEntry(settled('fund', ['etf']), ready('aapl')), 'financials');
  assert.equal(resolveFinancialsEntry({ status: 'loading' }, ready('spy')), 'profile');
});

test('only a depositary receipt gets the ADR unit note', () => {
  assert.equal(isDepositaryReceipt(settled('dr', [])), true);
  assert.equal(isDepositaryReceipt(settled('stock', ['common'])), false);
  assert.equal(isDepositaryReceipt({ status: 'loading' }), false);
});
