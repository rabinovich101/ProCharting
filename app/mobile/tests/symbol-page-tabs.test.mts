import assert from 'node:assert/strict';
import test from 'node:test';

import {
  FINANCIALS_PILLS,
  listSymbolPageTabs,
  readsFinancials,
  resolveSymbolPageTab,
} from '../features/financials/lib/symbol-page-tabs.ts';

const ids = (tabs: readonly { id: string }[]): string[] => tabs.map((tab) => tab.id);

test('a stock names Overview | Financials, a fund Overview | Profile | Holdings, the rest nothing', () => {
  assert.deepEqual(ids(listSymbolPageTabs('financials')), ['overview', 'financials']);
  assert.deepEqual(ids(listSymbolPageTabs('profile')), ['overview', 'profile', 'holdings']);
  assert.deepEqual(listSymbolPageTabs('pending'), []);
  assert.deepEqual(listSymbolPageTabs(null), []);
});

test('the open tab survives in its row and follows a kind flip', () => {
  const stock = listSymbolPageTabs('financials');
  const fund = listSymbolPageTabs('profile');
  assert.equal(resolveSymbolPageTab('financials', stock), 'financials');
  assert.equal(resolveSymbolPageTab('holdings', fund), 'holdings');
  // A ready answer flips the kind: the open page stays open as the other kind.
  assert.equal(resolveSymbolPageTab('financials', fund), 'profile');
  assert.equal(resolveSymbolPageTab('profile', stock), 'financials');
  assert.equal(resolveSymbolPageTab('holdings', stock), 'financials');
  // No row: Overview.
  assert.equal(resolveSymbolPageTab('financials', []), 'overview');
  assert.equal(resolveSymbolPageTab('overview', stock), 'overview');
});

test('every tab but Overview reads /api/financials', () => {
  assert.equal(readsFinancials('overview'), false);
  assert.equal(readsFinancials('financials'), true);
  assert.equal(readsFinancials('profile'), true);
  assert.equal(readsFinancials('holdings'), true);
});

test('the six pills in TradingView order, every one drawn', () => {
  assert.deepEqual(
    FINANCIALS_PILLS.map((pill) => pill.id),
    ['overview', 'statements', 'statistics', 'dividends', 'earnings', 'segments'],
  );
  assert.deepEqual(
    FINANCIALS_PILLS.filter((pill) => pill.built).map((pill) => pill.id),
    ['overview', 'statements', 'statistics', 'dividends', 'earnings', 'segments'],
  );
});
