import assert from 'node:assert/strict';
import { test } from 'node:test';

import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import type { TradingViewSegmentBreakdown } from '../../../packages/scanner-core/src/financials/document.ts';
import type { FinancialsReady } from '../types/financials.ts';
import { loadReadyFixture } from './fixtures/financials/financials-fixtures.mts';

/**
 * The Segments tab's markup (financials-segments.html). The plot geometry is not rendered on the
 * server (the plot box measures 0), so it is tested in financials-stacked-bars.test.mts.
 */

// The components' modules build JSX when they load (the icon map). tsx compiles JSX to
// `React.createElement`, so React is global before they are imported.
Object.assign(globalThis, { React });
const { SegmentsTab } = await import('../features/financials/components/segments-tab.tsx');
const { SegmentsTabSkeleton } = await import(
  '../features/financials/components/segments-tab-skeleton.tsx'
);

const noop = () => {};

const renderTab = (response: FinancialsReady, { isPolling = false, stillPreparing = false } = {}) =>
  renderToStaticMarkup(
    React.createElement(SegmentsTab, {
      response,
      isPolling,
      stillPreparing,
      isDepositaryReceipt: false,
      displaySymbol: response.symbol,
      onRetry: noop,
    }),
  );

const count = (markup: string, pattern: RegExp) => markup.match(pattern)?.length ?? 0;

/** The markup of one block, from its section to the next. */
const readBlock = (markup: string, title: string) => {
  const start = markup.indexOf(`>${title}</h2>`);
  assert.ok(start >= 0, title);
  const end = markup.indexOf('<section', start);
  return markup.slice(start, end === -1 ? undefined : end);
};

const withSegments = (
  name: string,
  segments: { bySource?: TradingViewSegmentBreakdown; byCountry?: TradingViewSegmentBreakdown },
): FinancialsReady => {
  const response = loadReadyFixture(name);
  const quote = response.quote!;
  return { ...response, quote: { ...quote, segments: { ...quote.segments!, ...segments } } };
};

test('AAOI: two labelled blocks, each a chart, its legend and its table', () => {
  const markup = renderTab(loadReadyFixture('aaoi'));
  assert.equal(count(markup, /<section class="fin-seg-block" aria-labelledby="/g), 2);
  assert.equal(count(markup, /<h2 class="fin-h3 fin-seg-title" id="/g), 2);
  assert.ok(markup.indexOf('>By source</h2>') < markup.indexOf('>By country</h2>'));
  // Each section is named by its own title.
  for (const match of markup.matchAll(
    /aria-labelledby="([^"]+)"><h2 class="fin-h3 fin-seg-title" id="([^"]+)"/g,
  )) {
    assert.equal(match[1], match[2]);
  }

  const source = readBlock(markup, 'By source');
  assert.match(
    source,
    /<svg class="fin-chart is-large" height="162" role="img" aria-label="By source revenue, stacked by segment, 2019 to 2025">/,
  );
  // The newest page: Earlier is live, Later is at its end and keeps focus.
  assert.match(source, /aria-label="Earlier periods" aria-disabled="false"/);
  assert.match(source, /aria-label="Later periods" aria-disabled="true"/);
  assert.equal(count(source, /class="fin-chip"/g), 5);
  assert.match(
    source,
    /<span class="fin-dot" style="--s:var\(--viz-series-4\)"><\/span>Fiber-to-the-Home and Other<\/span>/,
  );
  // The table: every year a static head, every row charted with its accent.
  assert.match(source, /role="table" aria-label="Revenue by source"/);
  assert.equal(
    count(source, /<span class="fin-period is-static"><span class="name">\d{4}<\/span><\/span>/g),
    16,
  );
  assert.match(source, /<span class="name">2010<\/span>/);
  assert.equal(
    count(source, /<tr role="row" class="fin-row is-charted" style="--s:var\(--viz-series-\d\)">/g),
    5,
  );
  assert.match(source, /Currency: USD/);

  const country = readBlock(markup, 'By country');
  assert.match(country, /aria-label="By country revenue, stacked by segment, 2019 to 2025"/);
  assert.equal(count(country, /class="fin-chip"/g), 3);
  assert.match(country, /role="table" aria-label="Revenue by country"/);
  // No tooltip until a column is hovered.
  assert.ok(!markup.includes('role="tooltip"'));
});

test('KO By country: 14 chips, the 14th in viz-series-14', () => {
  const country = readBlock(renderTab(loadReadyFixture('ko')), 'By country');
  assert.equal(count(country, /class="fin-chip"/g), 14);
  assert.match(
    country,
    /<span class="fin-dot" style="--s:var\(--viz-series-14\)"><\/span>East, South Asia and Pacific Rim<\/span><\/div>/,
  );
});

test('fewer than seven years: no pagers, the chart named by the year alone', () => {
  const oneYear: TradingViewSegmentBreakdown = {
    status: 'ok',
    periods: ['2025'],
    series: [{ label: 'Aircraft', values: [300_000] }],
  };
  const source = readBlock(renderTab(withSegments('aaoi', { bySource: oneYear })), 'By source');
  assert.match(
    source,
    /<div class="fin-paged"><div class="fin-paged-plot"><svg class="fin-chart is-large" height="162" role="img" aria-label="By source revenue, stacked by segment, 2025">/,
  );
  assert.ok(!source.includes('fin-pager'));
  assert.equal(count(source, /class="fin-chip"/g), 1);
});

test('one breakdown missing: its title and its line, the other block as usual', () => {
  const absent: TradingViewSegmentBreakdown = { status: 'absent', periods: [], series: [] };
  const markup = renderTab(withSegments('aaoi', { bySource: absent }));
  assert.match(
    markup,
    /<section class="fin-seg-block" aria-labelledby="[^"]+"><h2 class="fin-h3 fin-seg-title" id="[^"]+">By source<\/h2><p class="fin-unavailable">Revenue by source isn&#x27;t in this company&#x27;s TradingView figures.<\/p><\/section>/,
  );
  assert.equal(count(markup, /role="table"/g), 1);
  assert.match(markup, /aria-label="By country revenue, stacked by segment, 2019 to 2025"/);
});

test('the tab lines: no segment data, not stored yet, TradingView unavailable', () => {
  const absent: TradingViewSegmentBreakdown = { status: 'absent', periods: [], series: [] };
  assert.equal(
    renderTab(withSegments('aaoi', { bySource: absent, byCountry: absent })),
    '<p class="fin-unavailable fin-tab-line">Segment revenue isn&#x27;t in this company&#x27;s TradingView figures.</p>',
  );
  assert.equal(
    renderTab(loadReadyFixture('aaoi-quote-revision-1')),
    '<p class="fin-unavailable fin-tab-line">Segment revenue isn&#x27;t available for this company yet.</p>',
  );
  const response = loadReadyFixture('aaoi');
  assert.equal(
    renderTab({ ...response, sections: { ...response.sections, quote: 'failed' }, quote: null }),
    '<p class="fin-unavailable fin-tab-line">TradingView data isn&#x27;t available for this company right now.</p>',
  );
});

test('loading: the skeleton, with the preparing line once the wait is long', () => {
  const response = loadReadyFixture('aaoi');
  const pending: FinancialsReady = {
    ...response,
    refreshing: true,
    sections: { ...response.sections, quote: 'pending' },
    quote: null,
  };
  const loading = renderTab(pending, { isPolling: true });
  assert.ok(loading.startsWith('<div class="fin-seg-skeleton" aria-busy="true">'));
  assert.ok(!loading.includes('fin-status'));
  const preparing = renderTab(pending, { isPolling: true, stillPreparing: true });
  assert.ok(preparing.startsWith('<div class="fin-status">'));
  assert.ok(preparing.includes('<div class="fin-seg-skeleton" aria-busy="true">'));
});

test('the skeleton: real titles, five rules, skeleton chips, heads and row labels', () => {
  const markup = renderToStaticMarkup(React.createElement(SegmentsTabSkeleton));
  assert.match(
    markup,
    /^<div class="fin-seg-skeleton" aria-busy="true"><span class="sr-only" role="status">Loading segments<\/span>/,
  );
  assert.equal(
    count(
      markup,
      /<section class="fin-seg-block"><h2 class="fin-h3 fin-seg-title">By (source|country)<\/h2>/g,
    ),
    2,
  );
  assert.equal(count(markup, /<svg class="fin-chart is-large is-loading" height="162">/g), 2);
  assert.equal(count(markup, /<rect class="fin-grid"/g), 10);
  // No pagers, axes or marks.
  assert.ok(!markup.includes('fin-pager'));
  assert.ok(!markup.includes('<text'));
  assert.ok(!markup.includes('fin-mark'));
  const block = readBlock(markup, 'By source');
  assert.match(
    block,
    /<div class="fin-seg-skeleton-legend"><span aria-hidden="true" class="skeleton" style="width:96px;height:12px"><\/span><span aria-hidden="true" class="skeleton" style="width:72px;height:12px"><\/span><span aria-hidden="true" class="skeleton" style="width:64px;height:12px"><\/span><span aria-hidden="true" class="skeleton" style="width:150px;height:12px"><\/span><span aria-hidden="true" class="skeleton" style="width:48px;height:12px"><\/span><\/div>/,
  );
  // The table frame: hidden, 12 skeleton heads, three label skeletons with no accents.
  assert.match(block, /<div class="fin-table-block" aria-hidden="true">/);
  assert.equal(
    count(
      block,
      /<th class="num" scope="col"><span aria-hidden="true" class="skeleton" style="width:40px;height:12px"><\/span><\/th>/g,
    ),
    12,
  );
  const labels = [
    ...block.matchAll(
      /<th class="lead" scope="row"><span aria-hidden="true" class="skeleton" style="width:(\d+)px;height:12px"><\/span><\/th>/g,
    ),
  ];
  assert.deepEqual(
    labels.map((match) => match[1]),
    ['120', '96', '72'],
  );
  assert.ok(!block.includes('is-charted'));
});
