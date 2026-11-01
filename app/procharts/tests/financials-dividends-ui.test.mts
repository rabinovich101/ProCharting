import assert from 'node:assert/strict';
import { test } from 'node:test';

import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import {
  YAHOO_PAYOUTS_NOTE,
  buildDividendPayouts,
} from '../features/financials/lib/dividends-view-model.ts';
import { TRADINGVIEW_UNAVAILABLE_COPY } from '../features/financials/lib/overview/overview-copy.ts';
import type { FinancialsReady } from '../types/financials.ts';
import {
  loadPrePhase4Fixture,
  loadReadyFixture,
} from './fixtures/financials/financials-fixtures.mts';

// The components' modules build JSX when they load (the icon map). tsx compiles JSX to
// `React.createElement`, so React is global before they are imported.
Object.assign(globalThis, { React });
const { DividendsTab } = await import('../features/financials/components/dividends-tab.tsx');
const { DividendsTabSkeleton } = await import(
  '../features/financials/components/dividends-tab-skeleton.tsx'
);
const { DividendPayoutHistory } = await import(
  '../features/financials/components/dividend-payout-history.tsx'
);

const noop = () => {};

const renderTab = (response: FinancialsReady, displaySymbol = response.symbol, isPolling = false) =>
  renderToStaticMarkup(
    React.createElement(DividendsTab, {
      response,
      isPolling,
      stillPreparing: false,
      isDepositaryReceipt: false,
      displaySymbol,
      onRetry: noop,
    }),
  );

const count = (markup: string, pattern: RegExp) => markup.match(pattern)?.length ?? 0;

const renderPayouts = (response: FinancialsReady, isPolling = false) => {
  const payouts = buildDividendPayouts(response, isPolling);
  assert.notEqual(payouts.status, 'absent');
  if (payouts.status === 'absent') return '';
  return renderToStaticMarkup(React.createElement(DividendPayoutHistory, { payouts }));
};

test('payout history: a table of rows and cells, the amount right-aligned, no note', () => {
  const markup = renderPayouts(loadReadyFixture('aapl'));
  assert.match(
    markup,
    /^<div class="fin-history-block"><h2 class="fin-history-title">Dividend payout history<\/h2>/,
  );
  assert.match(
    markup,
    /<div class="fin-history" role="table" aria-label="Dividend payout history">/,
  );
  assert.ok(!markup.includes('aria-busy'));
  assert.ok(!markup.includes('fin-history-note'));
  // The head row, then every distribution the quote document holds (28), with no "Show more".
  assert.equal(count(markup, /role="row"/g), 1 + 28);
  assert.equal(count(markup, /role="columnheader"/g), 5);
  assert.equal(count(markup, /role="cell"/g), 28 * 5);
  assert.ok(!/show more/i.test(markup));
  assert.match(
    markup,
    /<div class="fin-history-row is-head" role="row"><span role="columnheader">Ex-dividend date<\/span><span role="columnheader">Record date<\/span><span role="columnheader">Payment date<\/span><span class="num" role="columnheader">Amount<\/span><span role="columnheader">Frequency<\/span><\/div>/,
  );
  assert.ok(
    markup.includes(
      '<div class="fin-history-row" role="row"><span role="cell">Nov 8, 2024</span><span role="cell">Nov 11, 2024</span><span role="cell">Nov 14, 2024</span><span class="num" role="cell">0.250</span><span role="cell">Quarterly</span></div>',
    ),
  );
  // The oldest row closes the table.
  assert.ok(
    markup.endsWith(
      '<div class="fin-history-row" role="row"><span role="cell">Nov 7, 2019</span><span role="cell">Nov 11, 2019</span><span role="cell">Nov 14, 2019</span><span class="num" role="cell">0.193</span><span role="cell">Quarterly</span></div></div></div>',
    ),
  );
});

test('payout history from Yahoo: the source note under the title, — in the missing columns', () => {
  const markup = renderPayouts(loadReadyFixture('aapl-yahoo-dividends'));
  assert.ok(
    markup.includes(
      `<h2 class="fin-history-title">Dividend payout history</h2><p class="fin-history-note">${YAHOO_PAYOUTS_NOTE.replace("'", '&#x27;')}</p>`,
    ),
  );
  assert.ok(
    markup.includes(
      '<span role="cell">Aug 10, 2026</span><span role="cell">—</span><span role="cell">—</span><span class="num" role="cell">0.270</span><span role="cell">—</span>',
    ),
  );
});

test('payout history loading: the real head and three hidden skeleton rows, busy', () => {
  const markup = renderToStaticMarkup(
    React.createElement(DividendPayoutHistory, { payouts: { status: 'loading' } }),
  );
  assert.match(markup, /role="table" aria-label="Dividend payout history" aria-busy="true"/);
  assert.ok(markup.includes('<span class="num" role="columnheader">Amount</span>'));
  assert.equal(
    count(markup, /class="fin-history-row is-loading" role="row" aria-hidden="true"/g),
    3,
  );
  assert.equal(count(markup, /class="skeleton"/g), 15);
  assert.ok(!markup.includes('fin-history-note'));
});

test('a non-payer: the frameless fact on the tab offset, nothing else', () => {
  const markup = renderTab(loadReadyFixture('aaoi'), 'AAOI');
  assert.match(markup, /^<div class="fin-fact-empty is-tab"><svg [^>]*aria-hidden="true"/);
  assert.ok(markup.includes('<strong>No dividends</strong>'));
  assert.ok(
    markup.includes(
      '<p>AAOI paid no dividends in fiscal years 2013 to 2025 and has not announced one.</p>',
    ),
  );
  assert.ok(!markup.includes('fin-history'));
  assert.ok(!markup.includes('fin-facts'));
  assert.ok(!markup.includes('role="table"'));
});

test('TradingView unavailable: the tab is one line', () => {
  const aapl = loadReadyFixture('aapl');
  const markup = renderTab({
    ...aapl,
    sections: { ...aapl.sections, tradingview: 'failed' },
    tradingview: null,
  });
  assert.equal(
    markup,
    `<p class="fin-unavailable fin-tab-line">${TRADINGVIEW_UNAVAILABLE_COPY.replace("'", '&#x27;')}</p>`,
  );
});

test('a payer: the facts, the paged chart over the Metrics table, then the payout history', () => {
  const markup = renderTab(loadReadyFixture('aapl'));
  const order = [
    'class="fin-facts fin-tab-facts"',
    'class="fin-paged-chart"',
    'aria-label="Dividend history, annual, 2020 to 2025"',
    'class="fin-table-block" role="table" aria-label="Dividend metrics"',
    'class="fin-history-block"',
  ].map((needle) => markup.indexOf(needle));
  assert.ok(
    order.every((index) => index >= 0),
    JSON.stringify(order),
  );
  assert.deepEqual(
    [...order].sort((a, b) => a - b),
    order,
  );
  assert.ok(markup.includes('Last ex-dividend date'));
  assert.ok(markup.includes('Payout ratio (FY) %'));
  assert.ok(!markup.includes('fin-tab-line'));
});

test('a line in place of the chart and Metrics; the stats and the payout history stay', () => {
  const markup = renderTab(loadReadyFixture('jpm'));
  assert.ok(
    markup.includes(
      '<p class="fin-unavailable fin-tab-line">Dividends per share aren&#x27;t tagged in this company&#x27;s SEC statements.</p>',
    ),
  );
  assert.ok(!markup.includes('fin-paged-chart'));
  assert.ok(markup.indexOf('fin-tab-facts') < markup.indexOf('fin-tab-line'));
  assert.ok(markup.indexOf('fin-tab-line') < markup.indexOf('fin-history-block'));
});

test('partial: the history loads while prices are pending, announced, beside the real stats', () => {
  const aapl = loadReadyFixture('aapl');
  const markup = renderTab(
    { ...aapl, sections: { ...aapl.sections, prices: 'pending' } },
    'AAPL',
    true,
  );
  assert.ok(markup.includes('<span class="sr-only" role="status">Loading dividend history</span>'));
  assert.ok(markup.includes('class="fin-chart is-large is-loading"'));
  assert.ok(markup.includes('Aug 10, 2026'));
  assert.equal(count(markup, /class="fin-history-row" role="row"/g), 28);
});

test('no payout source: the history block is omitted, title and gap included', () => {
  const markup = renderTab(loadPrePhase4Fixture('aapl'));
  assert.ok(markup.includes('class="fin-paged-chart"'));
  assert.ok(!markup.includes('fin-history'));
});

test('the loading frame: real labels and legend, skeleton figures, a grid-only chart', () => {
  const markup = renderToStaticMarkup(React.createElement(DividendsTabSkeleton));
  assert.match(markup, /^<div class="fin-dividends-skeleton" role="status" aria-busy="true">/);
  assert.ok(markup.endsWith('<span class="sr-only">Loading dividends</span></div>'));
  for (const label of [
    'Last ex-dividend date',
    'Last payment date',
    'Dividend amount',
    'Dividend yield TTM',
    'Dividends per share (FY)',
    'Dividend yield (FY) %',
    'Payout ratio (FY) %',
    'Dividend payout history',
    'Ex-dividend date',
  ]) {
    assert.ok(markup.includes(label), label);
  }
  // Five full-width rules, no pagers, axes or marks.
  const chart = markup.match(/<svg class="fin-chart is-large is-loading"[^>]*>(.*?)<\/svg>/)?.[1];
  assert.ok(chart);
  assert.equal(count(chart, /<rect class="fin-grid" x="0" y="[\d.]+" width="100%" height="1"/g), 5);
  assert.ok(!chart.includes('<text'));
  assert.ok(!markup.includes('fin-pager'));
  // Both legend chips in their series colours.
  assert.equal(count(markup, /class="fin-chip"/g), 2);
  assert.equal(count(markup, /class="fin-history-row is-loading"/g), 3);
});
