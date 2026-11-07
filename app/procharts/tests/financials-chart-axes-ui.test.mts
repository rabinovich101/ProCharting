import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { test } from 'node:test';

import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import { subscribeToPixelRatio } from '../features/financials/components/charts/use-device-pixel-ratio.ts';
import { SPLIT_FRAME, valueToY } from '../features/financials/lib/chart-frame.ts';
import { buildOverviewModel } from '../features/financials/lib/overview-view-model.ts';
import { buildBoundedValueScale } from '../features/financials/lib/scale.ts';
import { buildStatisticsTabModel } from '../features/financials/lib/statistics-view-model.ts';
import type {
  CardChartModel,
  CapitalStructureModel,
  ChartColumn,
  OverviewCard,
  PeriodModels,
  RevenueConversionModel,
  StatementChartSeries,
} from '../features/financials/types.ts';
import type { FinancialsReady } from '../types/financials.ts';
import { FIXTURE_NOW_MS, loadReadyFixture } from './fixtures/financials/financials-fixtures.mts';

/**
 * The value axes the chart components draw (DESIGN § Financials view, Value axes): TradingView's
 * rule over every column the chart holds. A server render never measures the plot box
 * (`usePlotBoxWidth` sets its width in a layout effect), so the module is replaced by a measured
 * box before the charts load; the labels are drawn whatever the measured axis width.
 */
const require = createRequire(import.meta.url);
const plotBoxPath = require.resolve('../features/financials/components/charts/use-plot-box.ts');
require.cache[plotBoxPath] = {
  id: plotBoxPath,
  filename: plotBoxPath,
  loaded: true,
  exports: { usePlotBoxWidth: () => 711 },
} as NodeJS.Module;
// The components build JSX when they load, so React is global before they are imported.
Object.assign(globalThis, { React });
const { GroupedBarChart } = await import(
  '../features/financials/components/charts/grouped-bar-chart.tsx'
);
const { BarLineChart } = await import(
  '../features/financials/components/charts/bar-line-chart.tsx'
);
const { WaterfallChart } = await import(
  '../features/financials/components/charts/waterfall-chart.tsx'
);

/** U+202F (the gap before a magnitude suffix) as a plain space, so the pins read as printed. */
const legible = (text: string) => text.replaceAll(' ', ' ');

/** The y labels, top rule first: the value axis, then a card's percent axis. */
const readAxisLabels = (markup: string): string[] =>
  [...markup.matchAll(/<text[^>]*text-anchor="end"[^>]*>([^<]*)<\/text>/g)].map((match) =>
    legible(match[1]),
  );

const countBars = (markup: string): number => markup.match(/class="fin-mark"/g)?.length ?? 0;

const ignorePageChange = () => {};

const renderGroupedBars = (
  columns: readonly ChartColumn[],
  series: readonly StatementChartSeries[],
  pageFromNewest: number,
) =>
  renderToStaticMarkup(
    React.createElement(GroupedBarChart, {
      title: 'Chart',
      columns,
      series,
      currency: 'USD',
      pageFromNewest,
      onPageChange: ignorePageChange,
    }),
  );

const buildOverview = (response: FinancialsReady) =>
  buildOverviewModel({
    response,
    isPolling: false,
    isDepositaryReceipt: false,
    displaySymbol: response.symbol,
    nowMs: FIXTURE_NOW_MS,
  });

const readyModel = <Model,>(card: OverviewCard<Model>): Model => {
  assert.equal(card.status, 'ready');
  return (card as { status: 'ready'; model: Model }).model;
};

const renderCard = (chart: CardChartModel) =>
  renderToStaticMarkup(
    React.createElement(BarLineChart, {
      title: 'Card',
      columns: chart.columns,
      series: chart.series,
      currency: chart.currency,
    }),
  );

test("grouped bars: every page draws the axis of every column (MRNA's quarterly cash flow)", () => {
  // TradingView's eight quarters (fixtures/financials/tradingview-value-axes.json): the oldest,
  // Q3 '24, sets ±1.60 B, which the newest seven alone would draw as ±1.20 B.
  const { everyColumn } = JSON.parse(
    readFileSync(
      new URL('./fixtures/financials/tradingview-value-axes.json', import.meta.url),
      'utf8',
    ),
  ) as { everyColumn: { columns: string[]; series: number[][]; ticks: string[] } };
  const columns = everyColumn.columns.map((label, index) => ({ id: `Q${index}`, label }));
  const series = everyColumn.series.map((values, index) => ({
    rowId: `series-${index}`,
    label: `Series ${index}`,
    colorVar: `--viz-series-${index + 1}`,
    values,
  }));
  const newest = renderGroupedBars(columns, series, 0);
  const oldest = renderGroupedBars(columns, series, 1);
  assert.deepEqual(readAxisLabels(newest), everyColumn.ticks);
  assert.deepEqual(readAxisLabels(oldest), everyColumn.ticks);
  // The pages draw different columns on that one axis (the render escapes the apostrophe).
  assert.match(newest, /aria-label="Chart, Q4 &#x27;24 to Q2 &#x27;26"/);
  assert.match(oldest, /aria-label="Chart, Q3 &#x27;24 to Q1 &#x27;26"/);
});

test('grouped bars: a page with no values keeps the axis of the periods around it (AAOI Statistics)', () => {
  const model = buildStatisticsTabModel({
    response: loadReadyFixture('aaoi'),
    period: 'annual',
    isPolling: false,
    isDepositaryReceipt: false,
    nowMs: FIXTURE_NOW_MS,
  });
  assert.equal(model.kind, 'ready');
  if (model.kind !== 'ready') return;
  const { chartColumns, chartSeries } = model.table;
  // P/E is null after 2017 and P/CF after 2018, so the newest page (2019–2025) holds no value.
  assert.ok(chartSeries.every((entry) => entry.values.slice(-7).every((value) => value === null)));
  const newest = renderGroupedBars(chartColumns, chartSeries, 0);
  // 2014's P/E of 39.79 is the highest value the chart holds.
  assert.deepEqual(readAxisLabels(newest), ['40.00', '30.00', '20.00', '10.00', '0.00']);
  assert.equal(countBars(newest), 0);
  const earlier = renderGroupedBars(chartColumns, chartSeries, 1);
  assert.deepEqual(readAxisLabels(earlier), ['40.00', '30.00', '20.00', '10.00', '0.00']);
  assert.ok(countBars(earlier) > 0);
});

test("grouped bars: each bar a rect rounded on both ends, clipped to TradingView's box", () => {
  // A rect with rx is a rounded rect to Chromium, which GPU raster covers as it does
  // TradingView's CSS `border-radius` box; the rect runs 2px past the square end into the clip.
  const columns = ['2024', '2025'].map((label) => ({ id: `FY${label}`, label }));
  const series = [
    { rowId: 'Revenue', label: 'Revenue', colorVar: '--viz-series-1', values: [1, -1] },
  ];
  const markup = renderGroupedBars(columns, series, 0);
  const bars = [
    ...markup.matchAll(
      /<clipPath id="([^"]+)"><rect x="([\d.]+)" y="([\d.]+)" width="([\d.]+)" height="([\d.]+)"><\/rect><\/clipPath><rect class="fin-mark" style="[^"]*" clip-path="url\(#([^)]+)\)" x="([\d.]+)" y="([\d.]+)" width="([\d.]+)" height="([\d.]+)" rx="2">/g,
    ),
  ].map(([, clipId, x, y, width, height, ref, markX, markY, markWidth, markHeight]) => ({
    isClipped: clipId === ref,
    clip: [x, y, width, height].map(Number),
    mark: [markX, markY, markWidth, markHeight].map(Number),
  }));
  assert.equal(bars.length, 2);
  const [rise, drop] = bars;
  assert.ok(rise.isClipped && drop.isClipped);
  // Above zero the rect runs 2px under the box; below zero 2px over it.
  assert.deepEqual(rise.mark, [rise.clip[0], rise.clip[1], rise.clip[2], rise.clip[3] + 2]);
  assert.deepEqual(drop.mark, [drop.clip[0], drop.clip[1] - 2, drop.clip[2], drop.clip[3] + 2]);
});

test('grouped bars: with no value in any column, no y labels and the rules across the box', () => {
  // TradingView's logged-out AAOI Statistics chart (2026-11-06): every value null, no y labels,
  // the plot the whole width.
  const columns = ['2019', '2020', '2021'].map((label) => ({ id: `FY${label}`, label }));
  const series = ['P/E', 'P/CF'].map((label, index) => ({
    rowId: label,
    label,
    colorVar: `--viz-series-${index + 1}`,
    values: [null, null, null],
  }));
  const empty = renderGroupedBars(columns, series, 0);
  assert.deepEqual(readAxisLabels(empty), []);
  assert.equal(countBars(empty), 0);
  const ruleWidths = [...empty.matchAll(/<rect class="fin-grid"[^>]*width="([\d.]+)"/g)].map(
    (match) => Number(match[1]),
  );
  assert.deepEqual(ruleWidths, [711, 711, 711, 711, 711]);
});

test('card bar/line: the value axis and the percent axis without zero, as TradingView draws them', () => {
  const aaoi = readyModel(
    buildOverview(loadReadyFixture('aaoi')).performance,
  ) as PeriodModels<CardChartModel>;
  assert.ok(aaoi.annual);
  // AAOI Annual Performance: TradingView draws 600 M … −200 M and −8% … −76%.
  assert.deepEqual(readAxisLabels(renderCard(aaoi.annual!)), [
    '600.00 M',
    '400.00 M',
    '200.00 M',
    '0.00',
    '−200.00 M',
    '−8%',
    '−25%',
    '−42%',
    '−59%',
    '−76%',
  ]);
  const aapl = readyModel(
    buildOverview(loadReadyFixture('aapl')).performance,
  ) as PeriodModels<CardChartModel>;
  assert.ok(aapl.quarterly);
  // AAPL Quarterly: a 2.5 step prints one decimal on every rule, as TradingView prints it.
  assert.deepEqual(readAxisLabels(renderCard(aapl.quarterly!)), [
    '160.00 B',
    '120.00 B',
    '80.00 B',
    '40.00 B',
    '0.00',
    '30.0%',
    '27.5%',
    '25.0%',
    '22.5%',
    '20.0%',
  ]);
});

test('waterfalls: Revenue to profit conversion labels its axis, Capital structure stands on it', () => {
  const conversion = readyModel(
    buildOverview(loadReadyFixture('aaoi')).revenueConversion,
  ) as PeriodModels<RevenueConversionModel>;
  assert.ok(conversion.annual);
  const card = renderToStaticMarkup(
    React.createElement(WaterfallChart, {
      title: 'Revenue to profit conversion',
      variant: 'card',
      steps: conversion.annual!.steps.map((step) => ({ ...step, tooltipLabel: step.label })),
      currency: conversion.annual!.currency,
    }),
  );
  assert.deepEqual(readAxisLabels(card), ['480.00 M', '320.00 M', '160.00 M', '0.00', '−160.00 M']);

  // NVDA's market cap with debt on it tops a 6 T axis, as TradingView sizes the bar.
  const structure = readyModel(
    buildOverview(loadReadyFixture('nvda')).capitalStructure,
  ) as CapitalStructureModel;
  const marketCap = structure.marketCap.value!;
  const debt = structure.debt.value!;
  const split = renderToStaticMarkup(
    React.createElement(WaterfallChart, {
      title: 'Capital structure',
      variant: 'split',
      steps: [
        {
          id: 'market-cap',
          label: 'Market cap',
          tooltipLabel: 'Market cap',
          kind: 'start',
          value: marketCap,
        },
        {
          id: 'debt',
          label: 'Debt',
          tooltipLabel: 'Debt',
          kind: 'increase',
          value: debt,
          stacksOnPrevious: true,
        },
      ],
      currency: 'USD',
    }),
  );
  assert.equal(readAxisLabels(split).length, 0);
  const scale = buildBoundedValueScale([0, marketCap + debt]);
  assert.equal(scale.ticks[0], 6e12);
  const tops = [...split.matchAll(/class="fin-mark"[^>]*d="M[\d.]+ [\d.]+V([\d.]+)/g)].map(
    (match) => Number(match[1]),
  );
  // NVDA's debt is under a pixel on that axis, so it draws TradingView's 1px bar and its 1px
  // padding on the market cap, whose box has none under the debt; every edge on a whole pixel
  // (the server's pixel ratio of 1).
  const marketCapRow = valueToY(SPLIT_FRAME, scale, marketCap);
  const debtHeight = marketCapRow - valueToY(SPLIT_FRAME, scale, marketCap + debt);
  assert.ok(debtHeight < 1);
  assert.deepEqual(
    tops.sort((a, b) => a - b),
    [Math.round(marketCapRow - 2), Math.round(marketCapRow)],
  );
});

// `useDevicePixelRatio`'s store: a `(resolution: Ndppx)` query fires once when the ratio leaves N
// (a browser zoom, a move to another screen), so each change moves the listener to a query on
// the new ratio.
test('the pixel ratio subscription listens anew after every change and stops on unsubscribe', () => {
  /** A media query list that keeps its listeners, as `window.matchMedia` returns one. */
  class FakeMediaQueryList {
    readonly listeners = new Set<() => void>();
    constructor(readonly media: string) {}
    addEventListener(_type: string, listener: () => void) {
      this.listeners.add(listener);
    }
    removeEventListener(_type: string, listener: () => void) {
      this.listeners.delete(listener);
    }
  }
  const queries: FakeMediaQueryList[] = [];
  const fakeWindow = {
    devicePixelRatio: 1,
    matchMedia: (media: string) => {
      const query = new FakeMediaQueryList(media);
      queries.push(query);
      return query;
    },
  };
  /** Fires the change event on query `index`, as the browser does when the ratio leaves it. */
  const fireChange = (index: number) => {
    for (const listener of [...(queries[index]?.listeners ?? [])]) listener();
  };
  const globals = globalThis as { window?: unknown };
  const hadWindow = 'window' in globals;
  const previousWindow = globals.window;
  globals.window = fakeWindow;
  try {
    let changeCount = 0;
    const unsubscribe = subscribeToPixelRatio(() => {
      changeCount += 1;
    });
    assert.deepEqual(
      queries.map((query) => [query.media, query.listeners.size]),
      [['(resolution: 1dppx)', 1]],
    );

    fakeWindow.devicePixelRatio = 2;
    fireChange(0);
    assert.equal(changeCount, 1);
    assert.deepEqual(
      queries.map((query) => [query.media, query.listeners.size]),
      [
        ['(resolution: 1dppx)', 0],
        ['(resolution: 2dppx)', 1],
      ],
    );

    fakeWindow.devicePixelRatio = 1.25;
    fireChange(1);
    assert.equal(changeCount, 2);
    assert.deepEqual(
      queries.map((query) => [query.media, query.listeners.size]),
      [
        ['(resolution: 1dppx)', 0],
        ['(resolution: 2dppx)', 0],
        ['(resolution: 1.25dppx)', 1],
      ],
    );

    unsubscribe();
    assert.deepEqual(
      queries.map((query) => query.listeners.size),
      [0, 0, 0],
    );
  } finally {
    if (hadWindow) globals.window = previousWindow;
    else delete globals.window;
  }
});
