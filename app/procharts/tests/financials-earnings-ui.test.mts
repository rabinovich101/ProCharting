import assert from 'node:assert/strict';
import { test } from 'node:test';

import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import {
  buildEarningsTabModel,
  type EarningsBlockModel,
  type EarningsMetricModel,
} from '../features/financials/lib/earnings-view-model.ts';
import type { FinancialsPeriodMode, FinancialsTabBodyProps } from '../features/financials/types.ts';
import type { FinancialsReady } from '../types/financials.ts';
import {
  FIXTURE_NOW_MS,
  loadPrePhase4Fixture,
  loadReadyFixture,
} from './fixtures/financials/financials-fixtures.mts';

// The components build JSX when they load (the icon map). tsx compiles JSX to
// `React.createElement`, so React is global before they are imported.
Object.assign(globalThis, { React });
const { DEFAULT_EARNINGS_PERIOD_SELECTION, EarningsMetricBlock, EarningsTooltipRows } =
  await import('../features/financials/components/earnings-metric-block.tsx');
const { EarningsTabSkeleton } = await import(
  '../features/financials/components/earnings-tab-skeleton.tsx'
);
const { EarningsTab } = await import('../features/financials/components/earnings-tab.tsx');

/**
 * The Earnings tab's markup (financials-earnings-dividends.html): each block's head and segment,
 * its chart frame, the loading shape, the one-metric line and the tab's line. Server-rendered, so
 * the plot has no measured width: the bars and the forecast hatch are the e2e spec's.
 */

/** React escapes the apostrophe in text; the pins read as printed. */
const readable = (html: string) => html.replaceAll('&#x27;', "'").replaceAll(' ', ' ');

const blocksOf = (response: FinancialsReady, isPolling = false) => {
  const model = buildEarningsTabModel({ response, isPolling, nowMs: FIXTURE_NOW_MS });
  assert.equal(model.kind, 'ready');
  if (model.kind !== 'ready') throw new Error('not ready');
  return model.blocks;
};

type EarningsPeriodSelection = typeof DEFAULT_EARNINGS_PERIOD_SELECTION;
const ignorePeriodChange = () => {};
/** The frame's focus hand-off runs in layout effects, which a server render never runs. */
const createHandedSegmentFocusRef = () => ({ current: null });

const renderBlock = (block: EarningsBlockModel, selectedPeriod: FinancialsPeriodMode = 'annual') =>
  readable(
    renderToStaticMarkup(
      React.createElement(EarningsMetricBlock, {
        block,
        selectedPeriod,
        onPeriodChange: ignorePeriodChange,
        handedSegmentFocusRef: createHandedSegmentFocusRef(),
      }),
    ),
  );

const renderTab = (
  response: FinancialsReady,
  isPolling = false,
  selectedPeriods: EarningsPeriodSelection = DEFAULT_EARNINGS_PERIOD_SELECTION,
) => {
  const props: FinancialsTabBodyProps = {
    response,
    isPolling,
    stillPreparing: false,
    isDepositaryReceipt: false,
    displaySymbol: response.symbol,
    onRetry: () => {},
  };
  return readable(
    renderToStaticMarkup(
      React.createElement(EarningsTab, {
        ...props,
        selectedPeriods,
        onPeriodChange: ignorePeriodChange,
        handedSegmentFocusRef: createHandedSegmentFocusRef(),
      }),
    ),
  );
};

const renderSkeleton = (
  selectedPeriods: EarningsPeriodSelection = DEFAULT_EARNINGS_PERIOD_SELECTION,
) =>
  readable(
    renderToStaticMarkup(
      React.createElement(EarningsTabSkeleton, {
        selectedPeriods,
        onPeriodChange: ignorePeriodChange,
        handedSegmentFocusRef: createHandedSegmentFocusRef(),
      }),
    ),
  );

/** The `onPeriodChange` of every element in a component's returned tree (no hooks, no DOM). */
const findPeriodHandlers = (
  node: React.ReactNode,
): Array<(period: FinancialsPeriodMode) => void> => {
  if (Array.isArray(node)) return node.flatMap(findPeriodHandlers);
  if (!React.isValidElement(node)) return [];
  const props = node.props as {
    children?: React.ReactNode;
    onPeriodChange?: (period: FinancialsPeriodMode) => void;
  };
  return [
    ...(typeof props.onPeriodChange === 'function' ? [props.onPeriodChange] : []),
    ...findPeriodHandlers(props.children),
  ];
};

/** The segment's buttons as `label pressed disabled`. */
const readSegment = (html: string) =>
  [...html.matchAll(/<button type="button" class="fin-segment-btn"([^>]*)>(\w+)<\/button>/g)].map(
    ([, attributes, label]) =>
      `${label} ${attributes.includes('aria-pressed="true"') ? 'pressed' : 'unpressed'}${
        attributes.includes('disabled') ? ' disabled' : ''
      }`,
  );

const readChartName = (html: string) => html.match(/role="img" aria-label="([^"]*)"/)?.[1] ?? null;

test('a ready block: title, the segment on Annual, the chart named for its page, the table', () => {
  const [eps] = blocksOf(loadReadyFixture('aaoi'));
  const html = renderBlock(eps);
  assert.match(
    html,
    /^<div class="fin-metric-block"><div class="fin-tab-head"><h2 class="fin-h3">EPS \(adjusted\)<\/h2>/,
  );
  assert.deepEqual(readSegment(html), ['Annual pressed', 'Quarterly unpressed']);
  assert.doesNotMatch(html, /aria-busy/);
  assert.doesNotMatch(html, /role="status"/);
  assert.match(html, /<div class="fin-metric-chart"><div class="fin-paged">/);
  assert.equal(readChartName(html), 'EPS (adjusted), annual, reported and estimate, 2022 to 2028');
  // The legend dots keep the estimate's mark colour; the table is named for the metric.
  assert.match(html, /--s:var\(--viz-reported-eps\)"><\/span>Reported/);
  assert.match(html, /--s:var\(--viz-estimate-mark\)"><\/span>Estimate/);
  assert.match(html, /role="table" aria-label="EPS \(adjusted\)"/);
});

test('without the quote document Annual is disabled and the block shows Quarterly', () => {
  const [eps, revenue] = blocksOf(loadPrePhase4Fixture('aaoi'));
  for (const block of [eps, revenue]) {
    assert.deepEqual(readSegment(renderBlock(block)), [
      'Annual unpressed disabled',
      'Quarterly pressed',
    ]);
  }
  assert.equal(
    readChartName(renderBlock(revenue)),
    'Revenue, quarterly, reported and estimate, Q4 2025 to Q2 2027',
  );
  // The chart pages seven columns; the table holds every reported quarter and the next four.
  const heads = [...renderBlock(revenue).matchAll(/<span class="name">([^<]*)<\/span>/g)].map(
    ([, label]) => label,
  );
  assert.equal(heads.length, 22 + 4);
  assert.deepEqual([heads[0], heads.at(-1)], ["Q1 '21", "Q2 '27"]);
});

test('Annual while the quote document loads: a live segment over the loading shape', () => {
  const pending = loadReadyFixture('aaoi');
  pending.sections.quote = 'pending';
  pending.quote = null;
  const [eps] = blocksOf(pending, true);
  const html = renderBlock(eps);
  assert.deepEqual(readSegment(html), ['Annual pressed', 'Quarterly unpressed']);
  assert.match(html, /^<div class="fin-metric-block" aria-busy="true">/);
  // The loading shape is hidden from assistive tech; the block announces it (DESIGN.md § Skeleton).
  assert.match(
    html,
    /<\/div><span class="sr-only" role="status">Loading annual EPS \(adjusted\)<\/span><div class="fin-metric-chart">/,
  );
  assert.equal([...html.matchAll(/role="status"/g)].length, 1);
  assert.equal(readChartName(html), null);
  assert.match(html, /<svg class="fin-chart is-large is-loading" height="162" aria-hidden="true">/);
  // TradingView's rule boxes on rows 7 / 40 / 72 / 105 / 137 (a pixel ratio of 1 on the server).
  const rules = [
    ...html.matchAll(/<rect class="fin-grid" x="0" y="([\d.]+)" width="100%" height="1"/g),
  ];
  assert.deepEqual(
    rules.map(([, y]) => y),
    ['7', '40', '72', '105', '137'],
  );
  assert.match(html, /<\/span>Reported<\/span>.*<\/span>Estimate<\/span>/);
});

test('one metric with no figures: the title and its line, no segment', () => {
  const noRevenue = loadReadyFixture('aaoi');
  assert.ok(noRevenue.tradingview && noRevenue.quote);
  noRevenue.tradingview.revenues = [];
  noRevenue.quote.annualRevenues = [];
  const [, revenue] = blocksOf(noRevenue);
  assert.equal(
    renderBlock(revenue),
    '<div class="fin-metric-block"><div class="fin-tab-head"><h2 class="fin-h3">Revenue</h2></div>' +
      '<p class="fin-unavailable">Revenue isn\'t in this company\'s TradingView figures.</p></div>',
  );
});

const readyAnnual = (block: EarningsBlockModel): EarningsMetricModel => {
  assert.equal(block.annual.status, 'ready');
  if (block.annual.status !== 'ready') throw new Error('not ready');
  return block.annual.model;
};

const renderTooltip = (model: EarningsMetricModel, label: string) => {
  const index = model.columns.findIndex((column) => column.label === label);
  return readable(
    renderToStaticMarkup(
      React.createElement(EarningsTooltipRows, { tooltip: model.tooltips[index], model }),
    ),
  );
};

/** The tooltip as `label: value` lines, its dots and tones noted. */
const readTooltipRows = (html: string) =>
  [
    ...html.matchAll(
      /<span class="label( up| down)?">(.*?)<\/span><span class="value(?: up| down)?">(.*?)<\/span>(?=<span class="label|$)/g,
    ),
  ].map(
    ([, tone, label, value]) =>
      `${label.includes('fin-dot') ? '• ' : ''}${label.replace(/<[^>]+>/g, '')}: ${value
        .replace(/<span class="fin-unit">(\w+)<\/span>/g, ' $1')
        .replace(/<[^>]+>/g, '')}${tone ? ` (${tone.trim()})` : ''}`,
  );

test('the tooltip rows: Date without a dot, Reported and Estimate, Surprise in its tone', () => {
  const [eps, revenue] = blocksOf(loadReadyFixture('aaoi'));
  assert.deepEqual(readTooltipRows(renderTooltip(readyAnnual(eps), '2025')), [
    'Date: Feb 26, 2026',
    '• Reported: −0.26 USD',
    '• Estimate: −0.33 USD',
    'Surprise: 0.07 USD (20.15%) (up)',
  ]);
  assert.deepEqual(readTooltipRows(renderTooltip(readyAnnual(revenue), '2023')), [
    'Date: Feb 22, 2024',
    '• Reported: 217.65 M USD',
    '• Estimate: 227.34 M USD',
    'Surprise: −9.70 M USD (−4.27%) (down)',
  ]);
  // The first forecast year: its Date and Estimate; Reported prints — with no unit.
  assert.deepEqual(readTooltipRows(renderTooltip(readyAnnual(eps), '2026')), [
    'Date: Feb 25, 2027',
    '• Reported: —',
    '• Estimate: 0.74 USD',
  ]);
  assert.deepEqual(readTooltipRows(renderTooltip(readyAnnual(eps), '2027')), [
    '• Reported: —',
    '• Estimate: 5.55 USD',
  ]);
});

test('the loading frame: real labels and titles, a live segment, the rest inert, announced once', () => {
  const html = renderSkeleton();
  assert.match(
    html,
    /^<div class="fin-earnings-skeleton" aria-busy="true"><span class="sr-only" role="status">Loading earnings<\/span><div aria-hidden="true" inert=""><div class="fin-facts fin-tab-facts">/,
  );
  assert.equal([...html.matchAll(/role="status"/g)].length, 1);
  // Only the facts and each block's loading shape are inert; the title and segment are not.
  assert.equal([...html.matchAll(/inert=""/g)].length, 3);
  for (const title of ['EPS \\(adjusted\\)', 'Revenue']) {
    assert.match(
      html,
      new RegExp(
        `<div class="fin-metric-block"><div class="fin-tab-head"><h2 class="fin-h3">${title}</h2><div class="fin-segment" role="group" aria-label="Period">(<button [^>]*>\\w+</button>){2}</div></div><div aria-hidden="true" inert=""><div class="fin-metric-chart">`,
      ),
    );
  }
  for (const label of ['Next report date', 'Report period', 'EPS estimate', 'Revenue estimate']) {
    assert.match(html, new RegExp(`>${label}<`));
  }
  assert.deepEqual(
    [...html.matchAll(/<h2 class="fin-h3">([^<]*)<\/h2>/g)].map(([, title]) => title),
    ['EPS (adjusted)', 'Revenue'],
  );
  assert.deepEqual(readSegment(html), [
    'Annual pressed',
    'Quarterly unpressed',
    'Annual pressed',
    'Quarterly unpressed',
  ]);
  assert.equal(html.match(/fin-chart is-large is-loading/g)?.length, 2);
});

test('the loading frame keeps a switch: each segment shows the mode chosen for its metric and reports a change', () => {
  assert.deepEqual(readSegment(renderSkeleton({ eps: 'quarterly', revenue: 'annual' })), [
    'Annual unpressed',
    'Quarterly pressed',
    'Annual pressed',
    'Quarterly unpressed',
  ]);
  const changes: string[] = [];
  const handlers = findPeriodHandlers(
    EarningsTabSkeleton({
      selectedPeriods: DEFAULT_EARNINGS_PERIOD_SELECTION,
      onPeriodChange: (metric, period) => changes.push(`${metric} ${period}`),
      handedSegmentFocusRef: createHandedSegmentFocusRef(),
    }),
  );
  assert.equal(handlers.length, 2);
  handlers[0]('quarterly');
  handlers[1]('quarterly');
  assert.deepEqual(changes, ['eps quarterly', 'revenue quarterly']);
});

test('a mode chosen while loading carries into the blocks', () => {
  const html = renderTab(loadReadyFixture('aaoi'), false, { eps: 'quarterly', revenue: 'annual' });
  assert.deepEqual(readSegment(html), [
    'Annual unpressed',
    'Quarterly pressed',
    'Annual pressed',
    'Quarterly unpressed',
  ]);
  const [eps] = blocksOf(loadReadyFixture('aaoi'));
  assert.match(
    readChartName(renderBlock(eps, 'quarterly')) ?? '',
    /^EPS \(adjusted\), quarterly, /,
  );
});

test('the tab: facts then both blocks; without TradingView, one line', () => {
  const html = renderTab(loadReadyFixture('aaoi'));
  assert.match(html, /^<div class="fin-facts fin-tab-facts">/);
  assert.equal(html.match(/<div class="fin-metric-block">/g)?.length, 2);

  const absent = loadReadyFixture('aaoi');
  absent.sections.tradingview = 'unavailable';
  absent.tradingview = null;
  assert.equal(
    renderTab(absent),
    '<p class="fin-unavailable fin-tab-line">TradingView data isn\'t available for this company right now.</p>',
  );

  const loading = loadReadyFixture('aaoi');
  loading.sections.tradingview = 'pending';
  loading.tradingview = null;
  assert.match(renderTab(loading, true), /^<div class="fin-earnings-skeleton" aria-busy="true">/);
  assert.deepEqual(
    readSegment(renderTab(loading, true, { eps: 'quarterly', revenue: 'annual' })).slice(0, 2),
    ['Annual unpressed', 'Quarterly pressed'],
  );
});
