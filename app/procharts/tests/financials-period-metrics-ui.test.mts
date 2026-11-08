import assert from 'node:assert/strict';
import { test } from 'node:test';

import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import type {
  PeriodMetricsCell,
  PeriodMetricsTableModel,
  TabFact,
} from '../features/financials/types.ts';

// Markup of the Phase 4 shared primitives against financials-earnings-dividends.html: the period
// metrics table and its loading frame, the tab key facts with every Next report date variant, and
// the tooltip rows without a dot. The table and fact texts are the gallery's AAOI and AAPL
// specimens (the view models that format them are tested beside the Earnings and Dividends tabs).

// The components build JSX when they load (the icon map). tsx compiles JSX to
// `React.createElement`, so React is global before they are imported.
Object.assign(globalThis, { React });
const { PeriodMetricsTable, PeriodMetricsTableSkeleton } = await import(
  '../features/financials/components/period-metrics-table.tsx'
);
const { TabKeyFacts } = await import('../features/financials/components/tab-key-facts.tsx');
const { SeriesTooltipRow } = await import(
  '../features/financials/components/charts/chart-tooltip.tsx'
);

const NO_VALUE = '—';
const YEARS = ['2017', '2018', '2019', '2020', '2021', '2022', '2023', '2024', '2025'];
const FORECAST_YEARS = ['2026', '2027', '2028'];

/** The Earnings tab's EPS (adjusted) table, Annual (the gallery's first specimen). */
const AAOI_EPS_ANNUAL: PeriodMetricsTableModel = {
  ariaLabel: 'EPS (adjusted), annual',
  currency: 'USD',
  columns: [...YEARS, ...FORECAST_YEARS].map((year) => ({ id: `FY${year}`, label: year })),
  rows: [
    {
      id: 'reported',
      label: 'Reported',
      colorVar: '--viz-reported-eps',
      cells: ['4.62', '1.04', '−0.86', '−0.92', '−0.76', '−1.01', '−0.42', '−0.79', '−0.26']
        .concat(FORECAST_YEARS.map(() => NO_VALUE))
        .map((text) => ({ text, tone: null })),
    },
    {
      id: 'estimate',
      label: 'Estimate',
      colorVar: '--viz-estimate-mark',
      cells: [
        '4.53',
        '1.03',
        '−0.89',
        '−0.95',
        '−0.77',
        '−1.12',
        '−0.49',
        '−0.81',
        '−0.33',
        '0.74',
        '5.55',
        '10.67',
      ].map((text) => ({ text, tone: null })),
    },
    {
      id: 'surprise',
      label: 'Surprise',
      colorVar: null,
      cells: [
        '+2.05%',
        '+1.07%',
        '+3.86%',
        '+3.50%',
        '+1.66%',
        '+9.52%',
        '+13.52%',
        '+2.45%',
        '+20.15%',
      ]
        .map((text): PeriodMetricsCell => ({ text, tone: 'up', isFigureLine: true }))
        .concat(FORECAST_YEARS.map(() => ({ text: NO_VALUE, tone: null, isFigureLine: true }))),
    },
  ],
  unitNote: null,
};

const renderTable = (table: PeriodMetricsTableModel) =>
  renderToStaticMarkup(
    React.createElement(PeriodMetricsTable, { table, resetKey: `annual|${table.columns.length}` }),
  );

/** The <th> texts of the header row, in order. */
const readPeriodHeads = (markup: string) =>
  [
    ...markup.matchAll(/<span class="fin-period is-static"><span class="name">([^<]*)<\/span>/g),
  ].map((match) => match[1]);

test('metrics table: one ARIA table, Metrics over the currency, static period heads oldest first', () => {
  const markup = renderTable(AAOI_EPS_ANNUAL);
  assert.ok(
    markup.startsWith(
      '<div class="fin-table-block" role="table" aria-label="EPS (adjusted), annual">',
    ),
  );
  assert.ok(
    markup.includes(
      '<div class="fin-metrics-head"><span class="copy"><span>Metrics</span><span>Currency: USD</span></span></div>',
    ),
  );
  // Twelve columns, 2017 → 2028, with no date line and no link.
  assert.deepEqual(readPeriodHeads(markup), [...YEARS, ...FORECAST_YEARS]);
  assert.equal(markup.match(/role="columnheader"/g)?.length, 13);
  assert.ok(!markup.includes('class="date"'));
  assert.ok(!markup.includes('<a '));
  // The label column, the filler and twelve periods, in both tables.
  assert.equal(markup.match(/<colgroup>/g)?.length, 2);
  assert.equal(markup.match(/<col[\s/]/g)?.length, 2 * 14);
  // One body, with no rule under its last row (the Dividends Metrics); Earnings and Segments keep
  // it under a 958 area (.is-open-end-wide), as TradingView's lastRowBorder rows.
  assert.equal(markup.match(/<tbody/g)?.length, 1);
  assert.ok(markup.includes('<table class="fin-table is-open-end"'));
  assert.ok(
    renderToStaticMarkup(
      React.createElement(PeriodMetricsTable, {
        table: AAOI_EPS_ANNUAL,
        resetKey: 'annual|12',
        keepsNarrowLastRule: true,
      }),
    ).includes('<table class="fin-table is-open-end-wide"'),
  );
  assert.ok(markup.includes('class="fin-hscroll" aria-hidden="true"'));
});

test('metrics table: charted rows carry their accent; Surprise is a toned figure line', () => {
  const markup = renderTable(AAOI_EPS_ANNUAL);
  const rows = [...markup.matchAll(/<tr role="row" class="([^"]*)"( style="([^"]*)")?>/g)].map(
    (match) => [match[1], match[3] ?? null],
  );
  assert.deepEqual(rows, [
    ['fin-row is-charted', '--s:var(--viz-reported-eps)'],
    ['fin-row is-charted', '--s:var(--viz-estimate-mark)'],
    ['fin-row', null],
  ]);
  // Each row: its label, the filler, then one cell per column.
  assert.ok(
    markup.includes(
      '<th class="lead" scope="row" role="rowheader">Reported</th><td class="fin-fill" aria-hidden="true"></td><td class="num" role="cell">4.62</td>',
    ),
  );
  assert.equal(markup.match(/role="cell"/g)?.length, 3 * 12);
  assert.ok(markup.includes('<td class="num" role="cell">10.67</td></tr>'));
  // A beat is up; an unreported year prints — as an untoned figure line.
  assert.ok(
    markup.includes('<td class="num" role="cell"><span class="fin-yoy up">+20.15%</span></td>'),
  );
  assert.ok(
    markup.includes('<td class="num" role="cell"><span class="fin-yoy">—</span></td></tr>'),
  );
});

test('metrics table: a miss is down, a tie prints 0.00% in plain ink, a plain row has no line', () => {
  const markup = renderTable({
    ...AAOI_EPS_ANNUAL,
    columns: AAOI_EPS_ANNUAL.columns.slice(0, 3),
    rows: [
      {
        id: 'surprise',
        label: 'Surprise',
        colorVar: null,
        cells: [
          { text: '−4.27%', tone: 'down', isFigureLine: true },
          { text: '0.00%', tone: null, isFigureLine: true },
          { text: '+0.67%', tone: 'up', isFigureLine: true },
        ],
      },
      {
        id: 'payout-ratio',
        label: 'Payout ratio (FY) %',
        colorVar: null,
        cells: [
          { text: '15.14', tone: null },
          { text: NO_VALUE, tone: null },
          { text: '13.66', tone: null },
        ],
      },
    ],
  });
  assert.ok(markup.includes('<span class="fin-yoy down">−4.27%</span>'));
  assert.ok(markup.includes('<span class="fin-yoy">0.00%</span>'));
  assert.ok(markup.includes('<td class="num" role="cell">15.14</td>'));
  assert.ok(markup.includes('<td class="num" role="cell">—</td>'));
});

test('metrics table: no note row (TradingView has none); a plain row above a charted one is marked', () => {
  const markup = renderTable({
    ariaLabel: 'Dividends, annual',
    currency: 'USD',
    columns: [
      { id: 'FY2024', label: '2024' },
      { id: 'FY2025', label: '2025' },
    ],
    rows: [
      {
        id: 'payout-ratio',
        label: 'Payout ratio (FY) %',
        colorVar: null,
        cells: [
          { text: '16.11', tone: null },
          { text: '13.66', tone: null },
        ],
      },
      {
        id: 'dividends-per-share',
        label: 'Dividends per share (FY)',
        colorVar: '--viz-series-1',
        cells: [
          { text: '0.98', tone: null },
          { text: '1.02', tone: null },
        ],
      },
    ],
    unitNote: null,
  });
  assert.ok(!markup.includes('fin-note-row'));
  assert.match(markup, /<tbody role="presentation"><tr role="row" class="fin-row before-charted">/);
  assert.ok(
    markup.includes('<tr role="row" class="fin-row is-charted" style="--s:var(--viz-series-1)">'),
  );
});

test('metrics table loading frame: real labels and accents, skeleton currency and heads', () => {
  const markup = renderToStaticMarkup(
    React.createElement(PeriodMetricsTableSkeleton, {
      rowLabels: [
        { label: 'Reported', colorVar: '--viz-reported-eps' },
        { label: 'Estimate', colorVar: '--viz-estimate-mark' },
        { label: 'Surprise', colorVar: null },
      ],
      columnCount: 12,
      keepsNarrowLastRule: true,
    }),
  );
  // Hidden as a whole: the tab around it announces the loading.
  assert.ok(markup.startsWith('<div class="fin-table-block" aria-hidden="true">'));
  assert.ok(!markup.includes('role="table"'));
  assert.ok(
    markup.includes(
      '<span class="copy"><span>Metrics</span><span aria-hidden="true" class="skeleton" style="width:96px;height:12px"></span></span>',
    ),
  );
  const heads = markup.match(
    /<th class="num" scope="col"><span aria-hidden="true" class="skeleton" style="width:40px;height:12px"><\/span><\/th>/g,
  );
  assert.equal(heads?.length, 12);
  assert.ok(markup.includes('<table class="fin-table is-open-end-wide"'));
  const rows = [
    ...markup.matchAll(
      /<tr class="([^"]*)"( style="([^"]*)")?><th class="lead" scope="row">([^<]*)<\/th>/g,
    ),
  ].map((match) => [match[4], match[1], match[3] ?? null]);
  assert.deepEqual(rows, [
    ['Reported', 'fin-row is-charted', '--s:var(--viz-reported-eps)'],
    ['Estimate', 'fin-row is-charted', '--s:var(--viz-estimate-mark)'],
    ['Surprise', 'fin-row', null],
  ]);
  // The cells are empty.
  assert.equal(markup.match(/<td class="num"><\/td>/g)?.length, 3 * 12);
});

const NEXT_REPORT_LABEL = 'Next report date';

/** One fact's value cell, as the facts row prints it. */
const renderFactValue = (
  fact: Omit<TabFact, 'id' | 'label' | 'unit'> & { unit?: string | null },
) => {
  const markup = renderToStaticMarkup(
    React.createElement(TabKeyFacts, {
      facts: [{ id: 'next-report-date', label: NEXT_REPORT_LABEL, unit: null, ...fact }],
    }),
  );
  const prefix = `<div class="fin-facts fin-tab-facts"><div><div class="fin-fact-label">${NEXT_REPORT_LABEL}</div>`;
  assert.ok(markup.startsWith(prefix), markup);
  return markup.slice(prefix.length, -'</div></div>'.length);
};

const SUN =
  '<svg viewBox="0 0 18 18" aria-hidden="true" focusable="false" class="fin-session"><circle cx="9" cy="9" r="3" fill="none" stroke="currentColor" stroke-width="1.4"></circle>';
const MOON =
  '<svg viewBox="0 0 18 18" aria-hidden="true" focusable="false" class="fin-session"><path fill="none" stroke="currentColor" stroke-linejoin="round" stroke-width="1.4" d="M14.5 11.4A6 6 0 0 1 6.6 3.5a6 6 0 1 0 7.9 7.9Z"></path></svg>';
const APPROXIMATELY =
  '<span aria-hidden="true">≈ </span><span class="sr-only">approximately </span>';

test('Next report date: the eight drawn variants (confirmation, session, distance)', () => {
  // Type 10, 25 days (AAOI): "≈ " before the date, spoken "approximately".
  assert.equal(
    renderFactValue({ text: 'Nov 5, 2026', srPrefix: 'approximately ' }),
    `<div class="fin-fact-value">${APPROXIMATELY}Nov 5, 2026</div>`,
  );
  // Type 11, 16 days (KO): a sun after the date.
  const beforeOpen = renderFactValue({
    text: 'Oct 27, 2026',
    srPrefix: null,
    session: 'before-open',
  });
  assert.ok(
    beforeOpen.startsWith(
      `<div class="fin-fact-value">Oct 27, 2026<span class="sr-only">, before market open</span>${SUN}`,
    ),
    beforeOpen,
  );
  // Type 12, 17 days (MSFT): a moon after the date.
  assert.equal(
    renderFactValue({ text: 'Oct 28, 2026', srPrefix: null, session: 'after-close' }),
    `<div class="fin-fact-value">Oct 28, 2026<span class="sr-only">, after market close</span>${MOON}</div>`,
  );
  // Type 13, 4 days (TSM): relative, in the negative ink, no mark.
  assert.equal(
    renderFactValue({ text: 'In 4 days', srPrefix: null, isSoon: true }),
    '<div class="fin-fact-value is-soon">In 4 days</div>',
  );
  // Type 11, 2 days (JPM): relative with the sun.
  assert.ok(
    renderFactValue({
      text: 'In 2 days',
      srPrefix: null,
      isSoon: true,
      session: 'before-open',
    }).startsWith(
      `<div class="fin-fact-value is-soon">In 2 days<span class="sr-only">, before market open</span>${SUN}`,
    ),
  );
  // Type 10, 1 day (PGR): "≈ Tomorrow".
  assert.equal(
    renderFactValue({ text: 'Tomorrow', srPrefix: 'approximately ', isSoon: true }),
    `<div class="fin-fact-value is-soon">${APPROXIMATELY}Tomorrow</div>`,
  );
  // Type 12, 0 days (drawn as an assumption): "Today" with the moon.
  assert.equal(
    renderFactValue({
      text: 'Today',
      srPrefix: null,
      isSoon: true,
      session: 'after-close',
    }),
    `<div class="fin-fact-value is-soon">Today<span class="sr-only">, after market close</span>${MOON}</div>`,
  );
  // The quote document pending or absent: the bare date.
  assert.equal(
    renderFactValue({ text: 'Nov 5, 2026', srPrefix: null }),
    '<div class="fin-fact-value">Nov 5, 2026</div>',
  );
});

/** The Earnings tab's facts (the gallery's AAOI specimen). */
const AAOI_EARNINGS_FACTS: TabFact[] = [
  {
    id: 'next-report-date',
    label: NEXT_REPORT_LABEL,
    text: 'Nov 5, 2026',
    unit: null,
    srPrefix: 'approximately ',
  },
  { id: 'report-period', label: 'Report period', text: 'Q3 2026', unit: null, srPrefix: null },
  { id: 'eps-estimate', label: 'EPS estimate', text: '0.14', unit: 'USD', srPrefix: null },
  {
    id: 'revenue-estimate',
    label: 'Revenue estimate',
    text: '268.11 M',
    unit: 'USD',
    srPrefix: null,
  },
];

test('key facts: four label-over-value facts, the unit after the value', () => {
  assert.equal(
    renderToStaticMarkup(React.createElement(TabKeyFacts, { facts: AAOI_EARNINGS_FACTS })),
    '<div class="fin-facts fin-tab-facts">' +
      `<div><div class="fin-fact-label">Next report date</div><div class="fin-fact-value">${APPROXIMATELY}Nov 5, 2026</div></div>` +
      '<div><div class="fin-fact-label">Report period</div><div class="fin-fact-value">Q3 2026</div></div>' +
      '<div><div class="fin-fact-label">EPS estimate</div><div class="fin-fact-value">0.14<span class="fin-unit">USD</span></div></div>' +
      '<div><div class="fin-fact-label">Revenue estimate</div><div class="fin-fact-value">268.11 M<span class="fin-unit">USD</span></div></div>' +
      '</div>',
  );
});

test('key facts loading: the labels stay, each value is a 120 × 20 skeleton with no mark', () => {
  const markup = renderToStaticMarkup(
    React.createElement(TabKeyFacts, {
      facts: AAOI_EARNINGS_FACTS.map((fact) => ({ ...fact, isSoon: true })),
      isLoading: true,
    }),
  );
  assert.deepEqual(
    [...markup.matchAll(/<div class="fin-fact-label">([^<]*)<\/div>/g)].map((match) => match[1]),
    ['Next report date', 'Report period', 'EPS estimate', 'Revenue estimate'],
  );
  assert.equal(
    markup.match(
      /<div class="fin-fact-value"><span aria-hidden="true" class="skeleton" style="width:120px;height:20px"><\/span><\/div>/g,
    )?.length,
    4,
  );
  assert.ok(!markup.includes('Nov 5, 2026'));
  assert.ok(!markup.includes('is-soon'));
  assert.ok(!markup.includes('fin-unit'));
});

test('tooltip rows: Date and Surprise have no dot; a tone colours both cells', () => {
  // Date (no dot, no unit), then a series row, then Surprise with its bracketed percent (2025 EPS).
  assert.equal(
    renderToStaticMarkup(
      React.createElement(SeriesTooltipRow, {
        label: 'Date',
        colorVar: null,
        text: 'Feb 26, 2026',
        unit: null,
      }),
    ),
    '<span class="label">Date</span><span class="value">Feb 26, 2026</span>',
  );
  assert.equal(
    renderToStaticMarkup(
      React.createElement(SeriesTooltipRow, {
        label: 'Reported',
        colorVar: '--viz-reported-eps',
        text: '−0.26',
        unit: 'USD',
      }),
    ),
    '<span class="label"><span class="fin-dot" style="--s:var(--viz-reported-eps)"></span>Reported</span>' +
      '<span class="value">−0.26<span class="fin-unit">USD</span></span>',
  );
  assert.equal(
    renderToStaticMarkup(
      React.createElement(SeriesTooltipRow, {
        label: 'Surprise',
        colorVar: null,
        text: '0.07',
        unit: 'USD',
        shareText: '20.15%',
        tone: 'up',
      }),
    ),
    `<span class="label up">Surprise</span><span class="value up">0.07<span class="fin-unit">USD</span> (20.15%)</span>`,
  );
  // A miss (2023 revenue).
  assert.ok(
    renderToStaticMarkup(
      React.createElement(SeriesTooltipRow, {
        label: 'Surprise',
        colorVar: null,
        text: '−9.69 M',
        unit: 'USD',
        shareText: '−4.27%',
        tone: 'down',
      }),
    ).startsWith('<span class="label down">Surprise</span><span class="value down">−9.69 M'),
  );
});
