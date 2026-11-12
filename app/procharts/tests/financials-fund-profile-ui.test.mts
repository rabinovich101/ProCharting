import assert from 'node:assert/strict';
import { test } from 'node:test';

import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import type { FinancialsReady, FinancialsSectionState } from '../types/financials.ts';
import { loadReadyFixture } from './fixtures/financials/financials-fixtures.mts';

/**
 * The fund Profile's markup (financials-profile.html) on the SPY, BND and VXX fixtures. Chart
 * geometry is not rendered on the server (the plot boxes measure 0); it is tested in
 * financials-fund-libs.test.mts.
 */

Object.assign(globalThis, { React });
const { FundProfileOverview, FundProfileSkeleton } = await import(
  '../features/financials/components/fund/fund-profile-overview.tsx'
);
const { FundHoldingsTab } = await import(
  '../features/financials/components/fund/fund-holdings-tab.tsx'
);
const { readFundDocumentState } = await import('../features/financials/lib/fund/fund-document.ts');

const noop = () => {};

const renderOverview = (response: FinancialsReady, isPolling = false) =>
  renderToStaticMarkup(
    React.createElement(FundProfileOverview, { response, isPolling, onTabSelect: noop }),
  );

const renderHoldings = (response: FinancialsReady, isPolling = false) =>
  renderToStaticMarkup(
    React.createElement(FundHoldingsTab, {
      fund: readFundDocumentState(response, isPolling),
      displaySymbol: response.symbol,
    }),
  );

const count = (markup: string, pattern: RegExp) => markup.match(pattern)?.length ?? 0;

const titles = (markup: string) =>
  [...markup.matchAll(/<h2 class="fin-h2">([^<]+)<\/h2>/g)].map((match) =>
    match[1].replaceAll('&#x27;', "'"),
  );

const withSection = (
  name: string,
  section: 'fund' | 'fundSeries',
  state: FinancialsSectionState,
): FinancialsReady => {
  const response = loadReadyFixture(name);
  return {
    ...response,
    sections: { ...response.sections, [section]: state },
    [section]: state === 'ready' ? response[section] : null,
  };
};

test('SPY: every Overview section in TradingView order, with the stored values', () => {
  const markup = renderOverview(loadReadyFixture('spy'));
  assert.deepEqual(titles(markup), [
    'Key stats',
    'Fund info',
    'Classification',
    'Returns',
    "What's in the fund",
    'Dividends',
    'Assets under management (AUM)',
    'Fund Flows',
  ]);
  // Key stats: AUM and flows with the currency unit; the rest unitless.
  assert.match(markup, /Assets under management \(AUM\)<\/div><div class="fin-stat-value">818\.71\u202fB<span class="fin-stat-unit">USD<\/span>/);
  assert.match(markup, /Expense ratio<\/div><div class="fin-stat-value">0\.09%<\/div>/);
  // Returns: six periods, signed and toned.
  assert.equal(count(markup, /role="columnheader" class="num">(1 month|3 months|Year to date|1 year|3 years|5 years)</g), 6);
  assert.match(markup, /<span role="cell" class="num up">\+71\.61%<\/span>/);
  // Fund info: the structure in our words, identifiers with copy and "+2 more", the About. Both
  // identifier shapes are in the markup, in TradingView's order: ISIN, CUSIP and FIGI as their own
  // stats (shown under a 702 area), then Identifiers (shown from 702), then CFI code.
  assert.match(markup, />Unit investment trust</);
  assert.match(markup, /aria-label="Copy ISIN"/);
  assert.match(markup, />\+2 more</);
  const identifierStats = [...markup.matchAll(/<div class="fin-stat( is-(?:narrow|wide)-only)?"><div class="fin-stat-label">(Distributor|ISIN|CUSIP|FIGI|Identifiers|CFI code)<\/div>/g)]
    .map((match) => `${match[2]}${match[1] ?? ''}`);
  assert.deepEqual(identifierStats, [
    'Distributor',
    'ISIN is-narrow-only',
    'CUSIP is-narrow-only',
    'FIGI is-narrow-only',
    'Identifiers is-wide-only',
    'CFI code',
  ]);
  assert.match(markup, /class="fin-stat is-narrow-only"><div class="fin-stat-label">ISIN<\/div><div class="fin-stat-value is-row"><span>US78462F1030<\/span><button type="button" class="fin-copy" aria-label="Copy ISIN">/);
  assert.equal(count(markup, /class="fin-about is-fund"/g), 1);
  // Classification: our own label for a code that occurs.
  assert.match(markup, /Geography<\/div><div class="fin-stat-value">United States</);
  // What's in the fund: the two groups, the region list (Cash dropped) and the Top 10.
  assert.match(markup, />As of [A-Z][a-z]+ \d{1,2}, 2026</);
  assert.match(markup, /<span>Stocks<\/span>/);
  const regionList = markup.slice(
    markup.indexOf('aria-label="Breakdown by region"'),
    markup.indexOf('>Top 10 holdings<'),
  );
  assert.equal(count(regionList, /role="listitem"/g), 7, 'the seven regions');
  assert.equal(regionList.includes('>Cash<'), false, 'Cash is not a region');
  assert.match(markup, /<span>North America<\/span><span class="value">98\.02%<\/span>/);
  assert.match(markup, /<span>Oceania<\/span>/);
  assert.equal(count(markup, /class="fin-dtable is-compact is-top10/g), 2);
  assert.match(markup, />505 total holdings</);
  assert.match(markup, />See all holdings</);
  // Dividends: seven payout rows and "Show more"; no lock anywhere.
  assert.match(markup, />Show more</);
  assert.equal(/\b(lock|locked|upgrade)\b/i.test(markup), false, 'no tier lock');
  // The series document: two focusable charts, each opening on 1M; 5Y needs history SPY's 300
  // recorded sessions do not reach, ALL never does.
  assert.equal(count(markup, /TradingView data isn’t available for this fund right now\./g), 0);
  assert.equal(count(markup, /<div class="fin-series" tabindex="0" role="group"/g), 2);
  assert.equal(count(markup, /aria-pressed="true"[^>]*>1M</g), 2);
  assert.match(markup, /aria-pressed="false" disabled="">5Y</);
  assert.match(markup, /aria-pressed="false">ALL</);
  // BND has no series recorded: both chart sections keep their titles over the muted line.
  const bnd = renderOverview(loadReadyFixture('bnd'));
  assert.equal(count(bnd, /TradingView data isn’t available for this fund right now\./g), 2);
});

test('VXX: an exchange-traded note draws no Classification, exposure or dividends', () => {
  const markup = renderOverview(loadReadyFixture('vxx'));
  assert.deepEqual(titles(markup), [
    'Key stats',
    'Fund info',
    'Returns',
    'Assets under management (AUM)',
    'Fund Flows',
  ]);
  assert.match(markup, />Exchange-traded note</);
  // The rows the socket does not send are left out and the grid closes up.
  assert.equal(markup.includes('Replication method'), false);
  assert.equal(markup.includes('CFI code'), false);
  // A missing dividend yield prints a dash, with no unit.
  assert.match(markup, /Dividend yield \(indicated\)<\/div><div class="fin-stat-value">—<\/div>/);
  assert.match(markup, /<span role="cell" class="num down">−94\.92%<\/span>/);

  const holdings = renderHoldings(loadReadyFixture('vxx'));
  assert.match(holdings, /<strong>No holdings<\/strong>/);
  assert.match(holdings, /VXX is an exchange-traded note: a debt of its issuer that holds no securities\./);
});

test('BND: the Holdings tab lists all 1,000 stored rows by weight and says the list is cut', () => {
  const markup = renderHoldings(loadReadyFixture('bnd'));
  assert.equal(count(markup, /<div role="row" class="fin-drow">/g), 1000);
  assert.match(markup, /<p class="fin-holdings-note">Showing the 1,000 largest of 17,397 holdings\.<\/p>/);
  assert.match(markup, /aria-label="Fund composition, the 1,000 largest of 17,397 holdings"/);
  // Weight % opens sorted descending, its arrow shown.
  assert.match(markup, /aria-sort="descending"><button type="button" class="fin-sort is-active">/);
  // Every head keeps its arrow laid out, hidden until sorted, as TradingView's: before the title
  // in a figure column, after it in the Symbol column.
  const head = markup.slice(markup.indexOf('fin-dhead'), markup.indexOf('</div>', markup.indexOf('fin-dhead')));
  assert.match(head, /class="fin-sort"><span class="fin-sort-label">Symbol<\/span><svg [^>]*class="is-hidden"/);
  assert.match(head, /class="fin-sort is-active"><svg (?![^>]*is-hidden)[^>]*>.*?<\/svg><span class="fin-sort-label">Weight %<\/span>/);
  assert.match(head, /class="fin-sort"><svg [^>]*class="is-hidden"[^>]*>.*?<\/svg><span class="fin-sort-label">Shares<\/span>/);
  assert.match(head, /class="fin-sort"><svg [^>]*class="is-hidden"[^>]*>.*?<\/svg><span class="fin-sort-label">Market value<\/span>/);
  // A row without a symbol (cash) has no ticker badge; a bond's ticker drops its exchange.
  assert.match(markup, /<span class="name">U\.S\. Dollar<\/span>/);
  assert.equal(markup.includes('FWB:'), false);
  // Market value carries the unit.
  assert.match(markup, /<span class="fin-dunit">USD<\/span>/);

  const spy = renderHoldings(loadReadyFixture('spy'));
  assert.equal(count(spy, /<div role="row" class="fin-drow">/g), 505);
  assert.equal(spy.includes('fin-holdings-note'), false, 'an uncut list has no note');
});

test('fund document states: loading shapes, the unavailable line, and no section to wait for', () => {
  // Loading while polling: real titles, skeleton values; Dividends waits silently.
  const loading = renderOverview(withSection('spy', 'fund', 'pending'), true);
  assert.deepEqual(titles(loading), [
    'Key stats',
    'Fund info',
    'Classification',
    'Returns',
    "What's in the fund",
    'Assets under management (AUM)',
    'Fund Flows',
  ]);
  assert.ok(count(loading, /class="fin-stat is-loading"/g) >= 12);
  assert.equal(count(loading, /class="fin-about is-fund is-loading"/g), 1);
  // Unavailable: each of the fund document's four sections keeps its title over the line.
  const unavailable = renderOverview(withSection('spy', 'fund', 'unavailable'));
  assert.equal(count(unavailable, /TradingView data isn’t available for this fund right now\./g), 4);
  // The Holdings tab: five skeleton rows under the real head, or the tab line.
  const holdingsLoading = renderHoldings(withSection('spy', 'fund', 'pending'), true);
  assert.equal(count(holdingsLoading, /<div role="row" class="fin-drow" aria-hidden="true">/g), 5);
  assert.equal(holdingsLoading.includes('class="fin-sort'), false, 'no sort before rows arrive');
  const holdingsUnavailable = renderHoldings(withSection('spy', 'fund', 'unavailable'));
  assert.match(holdingsUnavailable, /<p class="fin-unavailable fin-tab-line">/);
  // The series loading: one block per chart with the range buttons live.
  const seriesLoading = renderOverview(withSection('spy', 'fundSeries', 'pending'), true);
  assert.equal(count(seriesLoading, /class="skeleton fin-series-skeleton"/g), 2);
  assert.equal(count(seriesLoading, /class="fin-range-btn" aria-pressed="true"/g), 2);
  // The whole-page skeleton: two sections of skeleton stats.
  const skeleton = renderToStaticMarkup(React.createElement(FundProfileSkeleton));
  assert.equal(count(skeleton, /class="fin-stat is-loading"/g), 10);
});

test('an ETF answered without holdings gets the settled fact on its Holdings tab', () => {
  const spy = loadReadyFixture('spy');
  const fund = spy.fund!;
  const empty: FinancialsReady = {
    ...spy,
    fund: { ...fund, holdings: { ...fund.holdings, status: 'none', rows: [], total: 0 } },
  };
  assert.match(renderHoldings(empty), /SPY’s holdings aren’t in its TradingView data\./);
});
