import assert from 'node:assert/strict';
import { test } from 'node:test';

import React from 'react';

import {
  FINANCIAL_HEALTH_NOT_REPORTED_COPY,
  TRADINGVIEW_UNAVAILABLE_COPY,
} from '../features/financials/lib/overview/overview-copy.ts';
import { buildOverviewModel } from '../features/financials/lib/overview-view-model.ts';
import type {
  KeyFact,
  OverviewCard,
  OverviewModel,
  PeriodModels,
} from '../features/financials/types.ts';
import type { FinancialsReady } from '../types/financials.ts';
import { FIXTURE_NOW_MS, loadReadyFixture } from './fixtures/financials/financials-fixtures.mts';

// The helpers live beside their components, whose modules build JSX when they load (the icon
// map). tsx compiles JSX to `React.createElement`, so React is global before they are imported.
Object.assign(globalThis, { React });
const { resolveSectionView } = await import('../features/financials/components/overview-tab.tsx');
const { listCardPeriods, resolveCardPeriod } = await import(
  '../features/financials/components/overview/card-toggle.tsx'
);
const { listDividendCards } = await import(
  '../features/financials/components/overview/dividends-section.tsx'
);
const { splitMetaText } = await import(
  '../features/financials/components/overview/earnings-cards.tsx'
);
const { listKeyFactSlots } = await import(
  '../features/financials/components/overview/key-facts.tsx'
);

const buildModel = (response: FinancialsReady, isPolling = false): OverviewModel =>
  buildOverviewModel({
    response,
    isPolling,
    isDepositaryReceipt: false,
    displaySymbol: response.symbol,
    nowMs: FIXTURE_NOW_MS,
  });

const readyCard = <Model,>(model: Model): OverviewCard<Model> => ({ status: 'ready', model });

test('card periods: Annual first, a mode without a model is left out', () => {
  assert.deepEqual(listCardPeriods(null), []);
  assert.deepEqual(listCardPeriods({ annual: 1, quarterly: 2 }), ['annual', 'quarterly']);
  assert.deepEqual(listCardPeriods({ annual: null, quarterly: 2 }), ['quarterly']);
  const models: PeriodModels<number> = { annual: 1, quarterly: null };
  assert.deepEqual(listCardPeriods(models), ['annual']);
});

test('a card keeps its mode while it has it, else falls back to the one it has', () => {
  assert.equal(resolveCardPeriod('annual', ['annual', 'quarterly']), 'annual');
  assert.equal(resolveCardPeriod('quarterly', ['annual', 'quarterly']), 'quarterly');
  assert.equal(resolveCardPeriod('annual', ['quarterly']), 'quarterly');
  assert.equal(resolveCardPeriod('quarterly', ['annual']), 'annual');
  assert.equal(resolveCardPeriod('annual', []), 'annual');
});

test("key facts: the Phase 5 slots sit at TradingView's places in the grid", () => {
  const aaoi = buildModel(loadReadyFixture('aaoi'));
  assert.equal(aaoi.keyFacts.status, 'ready');
  if (aaoi.keyFacts.status !== 'ready') return;
  const labels = listKeyFactSlots(aaoi.keyFacts.model.facts).map((slot) =>
    slot.kind === 'fact' ? slot.fact.label : `${slot.label} (not yet)`,
  );
  assert.deepEqual(labels, [
    'Market capitalization',
    'Dividend yield (indicated)',
    'Price to earnings Ratio (TTM)',
    'Basic EPS (TTM)',
    'Founded (not yet)',
    'Employees (FY)',
    'CEO (not yet)',
    'Website (not yet)',
  ]);
  const fewer: KeyFact[] = aaoi.keyFacts.model.facts.slice(0, 2);
  assert.deepEqual(
    listKeyFactSlots(fewer).map((slot) => slot.kind),
    ['fact', 'fact', 'not-yet', 'not-yet', 'not-yet'],
  );
});

test('the card meta splits into its muted key and its value', () => {
  assert.deepEqual(splitMetaText('Next: Nov 5, 2026'), { key: 'Next:', value: 'Nov 5, 2026' });
  assert.deepEqual(splitMetaText('Nov 5, 2026'), { key: '', value: 'Nov 5, 2026' });
});

test("a payer's Dividends section is judged on its summary and history cards", () => {
  const loading: OverviewCard<never> = { status: 'loading' };
  assert.deepEqual(listDividendCards(loading), [loading]);
  const nonPayer = readyCard({ kind: 'non-payer' as const, message: 'AAOI has never paid.' });
  assert.deepEqual(listDividendCards(nonPayer), [nonPayer]);
  const summary = readyCard({
    payoutShare: 12.04,
    payoutText: '12.04%',
    retainedText: '87.96%',
    yieldTtmText: '0.31%',
    lastPaymentText: '0.27',
    lastExDateText: 'Aug 10, 2026',
    lastPaymentDateText: 'Aug 13, 2026',
  });
  const payer = readyCard({ kind: 'payer' as const, summary, history: loading });
  assert.deepEqual(listDividendCards(payer), [summary, loading]);
  assert.deepEqual(resolveSectionView('dividends', listDividendCards(payer)), { kind: 'loading' });
});

test('AAOI: every section renders its cards', () => {
  const model = buildModel(loadReadyFixture('aaoi'));
  assert.deepEqual(
    resolveSectionView('key-facts', [model.keyFacts, model.ownership, model.capitalStructure]),
    { kind: 'cards' },
  );
  assert.deepEqual(
    resolveSectionView('financial-health', [model.debtCoverage, model.financialPosition]),
    { kind: 'cards' },
  );
  assert.deepEqual(resolveSectionView('dividends', listDividendCards(model.dividends)), {
    kind: 'cards',
  });
});

test('JPM: Financial health is one line, Growth and Profitability keeps its cards', () => {
  const model = buildModel(loadReadyFixture('jpm'));
  assert.deepEqual(
    resolveSectionView('financial-health', [model.debtCoverage, model.financialPosition]),
    { kind: 'line', message: FINANCIAL_HEALTH_NOT_REPORTED_COPY },
  );
  assert.deepEqual(
    resolveSectionView('growth-and-profitability', [model.performance, model.revenueConversion]),
    { kind: 'cards' },
  );
});

test('TradingView pending: its sections load while polling, and say so once settled', () => {
  const pending: FinancialsReady = {
    ...loadReadyFixture('aaoi'),
    sections: { statements: 'ready', tradingview: 'pending', prices: 'ready' },
    tradingview: null,
  };
  const polling = buildModel(pending, true);
  assert.deepEqual(resolveSectionView('earnings', [polling.earningsRevenue, polling.earningsEps]), {
    kind: 'loading',
  });
  // The SEC cards around it render.
  assert.deepEqual(
    resolveSectionView('growth-and-profitability', [
      polling.performance,
      polling.revenueConversion,
    ]),
    { kind: 'cards' },
  );
  const settled = buildModel(pending, false);
  assert.deepEqual(resolveSectionView('earnings', [settled.earningsRevenue, settled.earningsEps]), {
    kind: 'line',
    message: TRADINGVIEW_UNAVAILABLE_COPY,
  });
});
