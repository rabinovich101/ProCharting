import assert from 'node:assert/strict';
import { test } from 'node:test';

import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import {
  SEGMENT_REVENUE_COPY,
  TRADINGVIEW_UNAVAILABLE_COPY,
} from '../features/financials/lib/overview/overview-copy.ts';
import {
  buildSegmentRevenueCard,
  formatSegmentPercent,
} from '../features/financials/lib/overview/overview-segments.ts';
import { buildOverviewModel } from '../features/financials/lib/overview-view-model.ts';
import type {
  QuoteBlockState,
  QuoteSegmentsBlock,
} from '../features/financials/lib/quote-document.ts';
import type {
  OverviewCard,
  OverviewModel,
  SegmentRevenueCardModel,
} from '../features/financials/types.ts';
import type { FinancialsReady } from '../types/financials.ts';
import { FIXTURE_NOW_MS, loadReadyFixture } from './fixtures/financials/financials-fixtures.mts';

// The components build JSX through `React.createElement` (tsx), so React is global before they load.
Object.assign(globalThis, { React });
const { resolveSectionView } = await import('../features/financials/components/overview-tab.tsx');
const { SegmentRevenueSection } = await import(
  '../features/financials/components/overview/segment-revenue-section.tsx'
);
const { SectionSkeleton } = await import(
  '../features/financials/components/overview/section-skeleton.tsx'
);

const buildModel = (response: FinancialsReady, isPolling = false): OverviewModel =>
  buildOverviewModel({
    response,
    isPolling,
    isDepositaryReceipt: false,
    displaySymbol: response.symbol,
    nowMs: FIXTURE_NOW_MS,
  });

const readyModelOf = (card: OverviewCard<SegmentRevenueCardModel>): SegmentRevenueCardModel => {
  assert.equal(card.status, 'ready');
  return (card as { status: 'ready'; model: SegmentRevenueCardModel }).model;
};

/** Each arc as "label share% colour", the share rounded as the donut draws it. */
const describeArcs = (model: SegmentRevenueCardModel): string[] =>
  model.arcs.map(
    (arc) => `${arc.label} ${Math.round((arc.share ?? 0) * 100) / 100} ${arc.colorVar}`,
  );

const readSegmentsState = (name: string): QuoteBlockState<QuoteSegmentsBlock> => {
  const fixture = loadReadyFixture(name);
  const segments = fixture.quote?.segments;
  assert.ok(segments && fixture.quote?.currency);
  return { status: 'ready', block: { currency: fixture.quote.currency, segments } };
};

test('the percent prints up to two decimals with trailing zeros dropped', () => {
  assert.equal(formatSegmentPercent(43.0007), '43%');
  assert.equal(formatSegmentPercent(39.897), '39.9%');
  assert.equal(formatSegmentPercent(100), '100%');
  assert.equal(formatSegmentPercent(0.2657), '0.27%');
  assert.equal(formatSegmentPercent(0.3), '0.3%');
  assert.equal(formatSegmentPercent(40), '40%');
});

test('AAOI 2025: the newest period, largest first, coloured by rank, exact shares', () => {
  const model = buildModel(loadReadyFixture('aaoi'));
  const bySource = readyModelOf(model.segmentsBySource);
  assert.equal(bySource.periodLabel, '2025');
  // Other has no 2025 value: no arc, no chip.
  assert.deepEqual(describeArcs(bySource), [
    'Cable Television 53.79 --viz-series-1',
    'Data Center 42.93 --viz-series-2',
    'Telecom 3.01 --viz-series-3',
    'Fiber-to-the-Home and Other 0.27 --viz-series-4',
  ]);
  assert.deepEqual(
    bySource.arcs.map((arc) => [arc.valueText.replace(' ', ' '), arc.unit, arc.shareText]),
    [
      ['245.12 M', 'USD', '53.79%'],
      ['195.65 M', 'USD', '42.93%'],
      ['13.73 M', 'USD', '3.01%'],
      ['1.21 M', 'USD', '0.27%'],
    ],
  );
  assert.deepEqual(
    bySource.legend,
    bySource.arcs.map(({ id, label, colorVar }) => ({ id, label, colorVar })),
  );
  assert.equal(
    bySource.ariaLabel,
    'Revenue by source, 2025: Cable Television 53.79%, Data Center 42.93%, Telecom 3.01%, Fiber-to-the-Home and Other 0.27%',
  );
  const byCountry = readyModelOf(model.segmentsByCountry);
  assert.deepEqual(describeArcs(byCountry), [
    'China 57.52 --viz-series-1',
    'Taiwan 38.22 --viz-series-2',
    'United States 4.25 --viz-series-3',
  ]);
  assert.equal(
    byCountry.ariaLabel,
    'Revenue by country, 2025: China 57.52%, Taiwan 38.22%, United States 4.25%',
  );
});

test('JPM 2025: a negative segment has no arc; the percent counts it, the arc does not', () => {
  const bySource = readyModelOf(buildModel(loadReadyFixture('jpm')).segmentsBySource);
  assert.deepEqual(describeArcs(bySource), [
    'Commercial & Investment Bank 42.27 --viz-series-1',
    'Consumer & Community Banking 40.97 --viz-series-2',
    'Asset & Wealth Management 12.97 --viz-series-3',
    'Corporate Segment 3.79 --viz-series-4',
  ]);
  assert.deepEqual(
    bySource.arcs.map((arc) => arc.shareText),
    ['43%', '41.67%', '13.19%', '3.85%'],
  );
  assert.equal(bySource.legend.length, 4);
});

test("KO 2025 By country: TradingView's percents and the 7 segments by rank", () => {
  const byCountry = readyModelOf(buildModel(loadReadyFixture('ko')).segmentsByCountry);
  assert.deepEqual(
    byCountry.arcs.map((arc) => `${arc.label} ${arc.shareText}`),
    [
      'United States 39.9%',
      'Europe, Middle East & Africa 22.6%',
      'Latin America 13.21%',
      'Global 11.94%',
      'Asia Pacific 11.11%',
      'North America 0.94%',
      'Corporate 0.3%',
    ],
  );
  assert.equal(byCountry.arcs.at(-1)?.colorVar, '--viz-series-7');
});

test('a breakdown without data shows its card line', () => {
  const state = readSegmentsState('aaoi');
  assert.equal(state.status, 'ready');
  if (state.status !== 'ready') return;
  const { segments } = state.block;
  const withBySource = (
    bySource: typeof segments.bySource,
  ): QuoteBlockState<QuoteSegmentsBlock> => ({
    status: 'ready',
    block: { currency: 'USD', segments: { ...segments, bySource } },
  });
  const sourceLine = {
    status: 'unavailable',
    reason: 'not-reported',
    message: SEGMENT_REVENUE_COPY.bySourceNotReported,
  };
  // Not sent (SPY), or sent with no finite value.
  for (const status of ['absent', 'none'] as const) {
    assert.deepEqual(
      buildSegmentRevenueCard(withBySource({ status, periods: [], series: [] }), 'bySource'),
      sourceLine,
    );
  }
  // The newest period has no value above zero: no fallback to an older year.
  const newestEmpty = {
    status: 'ok' as const,
    periods: ['2024', '2025'],
    series: [
      { label: 'A', values: [10, null] },
      { label: 'B', values: [5, -2] },
      { label: 'C', values: [1, 0] },
    ],
  };
  assert.deepEqual(buildSegmentRevenueCard(withBySource(newestEmpty), 'bySource'), sourceLine);
  assert.deepEqual(buildSegmentRevenueCard(withBySource(newestEmpty), 'byCountry').status, 'ready');
  assert.deepEqual(
    buildSegmentRevenueCard(
      {
        status: 'ready',
        block: { currency: 'USD', segments: { ...segments, byCountry: newestEmpty } },
      },
      'byCountry',
    ),
    {
      status: 'unavailable',
      reason: 'not-reported',
      message: SEGMENT_REVENUE_COPY.byCountryNotReported,
    },
  );
  // One segment draws the whole ring.
  const single = readyModelOf(
    buildSegmentRevenueCard(
      withBySource({ status: 'ok', periods: ['2025'], series: [{ label: 'Only', values: [7] }] }),
      'bySource',
    ),
  );
  assert.deepEqual(
    single.arcs.map((arc) => [arc.share, arc.shareText]),
    [[100, '100%']],
  );
});

test('states: loading, not stored yet and TradingView unavailable read the same on both cards', () => {
  const cards = (state: QuoteBlockState<QuoteSegmentsBlock>) => [
    buildSegmentRevenueCard(state, 'bySource'),
    buildSegmentRevenueCard(state, 'byCountry'),
  ];
  assert.deepEqual(cards({ status: 'loading' }), [{ status: 'loading' }, { status: 'loading' }]);
  assert.deepEqual(resolveSectionView('segment-revenue', cards({ status: 'loading' })), {
    kind: 'loading',
  });
  assert.deepEqual(
    resolveSectionView(
      'segment-revenue',
      cards({ status: 'unavailable', reason: 'not-stored-yet' }),
    ),
    { kind: 'line', message: SEGMENT_REVENUE_COPY.notStoredYet },
  );
  assert.deepEqual(
    resolveSectionView(
      'segment-revenue',
      cards({ status: 'unavailable', reason: 'source-unavailable' }),
    ),
    { kind: 'line', message: TRADINGVIEW_UNAVAILABLE_COPY },
  );
  // Through the model: the quote pending while polling, and a revision-1 document after polling.
  const fixture = loadReadyFixture('aaoi');
  const pending = buildModel(
    { ...fixture, sections: { ...fixture.sections, quote: 'pending' }, quote: null },
    true,
  );
  assert.deepEqual(pending.segmentsBySource, { status: 'loading' });
  const revisionOne = buildModel(loadReadyFixture('aaoi-quote-revision-1'));
  assert.deepEqual(
    resolveSectionView('segment-revenue', [
      revisionOne.segmentsBySource,
      revisionOne.segmentsByCountry,
    ]),
    { kind: 'line', message: SEGMENT_REVENUE_COPY.notStoredYet },
  );
});

test('the section: one line when neither card has data, the cards while either has', () => {
  const ready = readSegmentsState('aaoi');
  assert.equal(ready.status, 'ready');
  if (ready.status !== 'ready') return;
  const absent = { status: 'absent' as const, periods: [], series: [] };
  const withSegments = (
    bySource: typeof absent | null,
    byCountry: typeof absent | null,
  ): OverviewCard<SegmentRevenueCardModel>[] => {
    const segments = {
      bySource: bySource ?? ready.block.segments.bySource,
      byCountry: byCountry ?? ready.block.segments.byCountry,
    };
    const state: QuoteBlockState<QuoteSegmentsBlock> = {
      status: 'ready',
      block: { currency: 'USD', segments },
    };
    return [
      buildSegmentRevenueCard(state, 'bySource'),
      buildSegmentRevenueCard(state, 'byCountry'),
    ];
  };
  assert.deepEqual(resolveSectionView('segment-revenue', withSegments(absent, absent)), {
    kind: 'line',
    message: SEGMENT_REVENUE_COPY.notReported,
  });
  assert.deepEqual(resolveSectionView('segment-revenue', withSegments(absent, null)), {
    kind: 'cards',
  });
  assert.deepEqual(resolveSectionView('segment-revenue', withSegments(null, null)), {
    kind: 'cards',
  });
});

test('markup: the donuts draw exact arcs with no track or centre text, the meta and the chips', () => {
  const model = buildModel(loadReadyFixture('aaoi'));
  const markup = renderToStaticMarkup(
    React.createElement(SegmentRevenueSection, {
      bySource: model.segmentsBySource,
      byCountry: model.segmentsByCountry,
    }),
  );
  const arcs = [
    ...markup.matchAll(
      /style="--s:var\((--viz-series-\d+)\)"[^>]*stroke-dasharray="([^"]+)" stroke-dashoffset="([^"]+)"/g,
    ),
  ].map(([, colorVar, dasharray, offset]) => `${colorVar} ${dasharray} @${offset}`);
  assert.deepEqual(arcs, [
    '--viz-series-1 53.79 100 @0',
    '--viz-series-2 42.93 100 @-53.79',
    '--viz-series-3 3.01 100 @-96.72',
    '--viz-series-4 0.27 100 @-99.73',
    '--viz-series-1 57.52 100 @0',
    '--viz-series-2 38.22 100 @-57.52',
    '--viz-series-3 4.25 100 @-95.75',
  ]);
  assert.ok(!markup.includes('fin-donut-track'));
  assert.ok(!markup.includes('<text'));
  assert.equal(
    [...markup.matchAll(/<span class="fin-meta">Period: <span class="value">2025<\/span><\/span>/g)]
      .length,
    2,
  );
  assert.deepEqual(
    [...markup.matchAll(/<h3 class="fin-h3">([^<]+)</g)].map(([, title]) => title),
    ['By source/business', 'By country'],
  );
  assert.deepEqual(
    [
      ...markup.matchAll(
        /<span class="fin-chip"><span class="fin-dot" style="[^"]+"><\/span>([^<]+)<\/span>/g,
      ),
    ].map(([, label]) => label),
    [
      'Cable Television',
      'Data Center',
      'Telecom',
      'Fiber-to-the-Home and Other',
      'China',
      'Taiwan',
      'United States',
    ],
  );
  assert.match(markup, /role="img" aria-label="Revenue by source, 2025: Cable Television 53.79%/);
});

test('markup: a card without data keeps its head without the meta and shows its line', () => {
  const markup = renderToStaticMarkup(
    React.createElement(SegmentRevenueSection, {
      bySource: {
        status: 'unavailable',
        reason: 'not-reported',
        message: SEGMENT_REVENUE_COPY.bySourceNotReported,
      },
      byCountry: buildModel(loadReadyFixture('aaoi')).segmentsByCountry,
    }),
  );
  assert.ok(
    markup.startsWith(
      '<div class="fin-cards"><div class="fin-card"><div class="fin-card-head"><h3 class="fin-h3">By source/business',
    ),
  );
  assert.ok(
    markup.includes(
      `</h3></div><p class="fin-unavailable">Revenue by source isn&#x27;t in this company&#x27;s TradingView figures.</p></div>`,
    ),
    markup,
  );
  assert.equal([...markup.matchAll(/class="fin-meta"/g)].length, 1);
});

test('loading: the partial-section skeleton with donut cards', () => {
  const markup = renderToStaticMarkup(
    React.createElement(SectionSkeleton, { title: 'Segment revenue', cardShape: 'donut' }),
  );
  assert.ok(
    markup.startsWith(
      '<section class="fin-section" aria-busy="true" aria-label="Segment revenue, loading">',
    ),
  );
  const card =
    '<div class="fin-card fin-overview-skel-donut">' +
    '<span aria-hidden="true" class="skeleton" style="width:140px;height:20px"></span>' +
    '<span aria-hidden="true" class="skeleton skeleton-circle" style="width:160px;height:160px"></span>' +
    '<span class="fin-overview-skel-chips">' +
    '<span aria-hidden="true" class="skeleton" style="width:96px;height:12px"></span>' +
    '<span aria-hidden="true" class="skeleton" style="width:72px;height:12px"></span>' +
    '<span aria-hidden="true" class="skeleton" style="width:64px;height:12px"></span>' +
    '</span></div>';
  assert.equal(markup.split(card).length - 1, 2);
  // The default stays the dot-chart card.
  assert.ok(
    renderToStaticMarkup(React.createElement(SectionSkeleton, { title: 'Earnings' })).includes(
      'fin-overview-skel-card',
    ),
  );
});
