import assert from 'node:assert/strict';
import { test } from 'node:test';

import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import { layoutDonutArcs, MIN_ARC_SHARE } from '../features/financials/lib/donut.ts';
import { buildOverviewModel } from '../features/financials/lib/overview-view-model.ts';
import { FIXTURE_NOW_MS, loadReadyFixture } from './fixtures/financials/financials-fixtures.mts';

// The components build JSX through `React.createElement` (tsx), so React is global before they load.
Object.assign(globalThis, { React });
const { DonutChart } = await import('../features/financials/components/charts/donut-chart.tsx');
const { OwnershipCard } = await import(
  '../features/financials/components/overview/ownership-card.tsx'
);

const round = (value: number) => Math.round(value * 100) / 100;

/** KO 2025 By country's two smallest shares follow five larger ones (100 − 1.24 = 98.76). */
const KO_TAIL = [
  { id: 'rest', share: 98.76 },
  { id: 'north-america', share: 0.94 },
  { id: 'corporate', share: 0.3 },
];

test('a segment donut draws exact shares with minArcShare 0; the default keeps the 1% minimum', () => {
  assert.equal(MIN_ARC_SHARE, 1);
  assert.deepEqual(
    layoutDonutArcs(KO_TAIL, 'segments', 0).map((arc) => [
      arc.id,
      round(arc.start),
      round(arc.length),
    ]),
    [
      ['rest', 0, 98.76],
      ['north-america', 98.76, 0.94],
      ['corporate', 99.7, 0.3],
    ],
  );
  // Ownership and the Summary keep their minimum: each small share is drawn 1% long.
  assert.deepEqual(
    layoutDonutArcs(KO_TAIL, 'segments').map((arc) => [
      arc.id,
      round(arc.start),
      round(arc.length),
    ]),
    [
      ['rest', 0, 98.76],
      ['north-america', 98.76, 1],
      ['corporate', 99.76, 0.24],
    ],
  );
  assert.deepEqual(layoutDonutArcs(KO_TAIL, 'segments'), layoutDonutArcs(KO_TAIL, 'segments', 1));
});

const ARC = {
  id: 'a',
  label: 'Data Center',
  colorVar: '--viz-series-2',
  share: 100,
  valueText: '195.65 M',
  unit: 'USD',
  shareText: '42.93%',
};

test('a donut without a centre text or a track draws neither', () => {
  const bare = renderToStaticMarkup(
    React.createElement(DonutChart, {
      title: 'Revenue by source, 2025',
      layout: 'segments',
      size: 160,
      arcs: [ARC],
      hasTrack: false,
      minArcShare: 0,
    }),
  );
  assert.ok(!bare.includes('fin-donut-track'), bare);
  assert.ok(!bare.includes('<text'), bare);
  assert.equal([...bare.matchAll(/class="fin-donut-seg"/g)].length, 1);
  // The defaults: the track under the arcs and the centre figure.
  const framed = renderToStaticMarkup(
    React.createElement(DonutChart, {
      title: 'Ownership',
      layout: 'segments',
      size: 160,
      arcs: [ARC],
      centerText: '84.91 M',
    }),
  );
  assert.ok(
    framed.includes('<circle class="fin-donut-track" cx="80" cy="80" r="68" stroke-width="24">'),
  );
  assert.ok(framed.includes('>84.91 M</text>'));
});

test('Ownership is unchanged: its track, centre text and arcs', () => {
  const { ownership } = buildOverviewModel({
    response: loadReadyFixture('aaoi'),
    isPolling: false,
    isDepositaryReceipt: false,
    displaySymbol: 'AAOI',
    nowMs: FIXTURE_NOW_MS,
  });
  const markup = renderToStaticMarkup(React.createElement(OwnershipCard, { card: ownership }));
  assert.ok(markup.includes('class="fin-donut-track"'));
  assert.match(markup, /<text class="fin-donut-center"[^>]*>84\.91 M<\/text>/);
  assert.deepEqual(
    [...markup.matchAll(/stroke-dasharray="([^"]+)" stroke-dashoffset="([^"]+)"/g)].map(
      ([, dasharray, offset]) => `${dasharray} @${offset}`,
    ),
    ['94.85 100 @0', '5.15 100 @-94.85'],
  );
});
