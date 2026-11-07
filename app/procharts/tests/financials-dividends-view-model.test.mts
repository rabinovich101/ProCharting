import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { test } from 'node:test';

import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import {
  computePayoutRatio,
  readDividendsPerShare,
  resolveDividendHistory,
} from '../features/financials/lib/dividends/dividend-history.ts';
import {
  YAHOO_PAYOUTS_NOTE,
  buildDividendPayouts,
  buildDividendsTabModel,
  type DividendPayoutRow,
  type DividendsHistoryState,
  type DividendsTabModel,
} from '../features/financials/lib/dividends-view-model.ts';
import {
  OVERVIEW_UNAVAILABLE_COPY,
  TRADINGVIEW_UNAVAILABLE_COPY,
} from '../features/financials/lib/overview/overview-copy.ts';
import {
  buildDividendHistoryCard,
  type StatementCardContext,
} from '../features/financials/lib/overview/overview-sec.ts';
import {
  computeAnswerStatistics,
  readRatioSourceReadiness,
} from '../features/financials/lib/statistics-view-model.ts';
import type { FinancialsReady, FinancialsSectionState } from '../types/financials.ts';
import {
  FIXTURE_NOW_MS,
  loadPrePhase4Fixture,
  loadReadyFixture,
} from './fixtures/financials/financials-fixtures.mts';

// The axes test reads the labels the large chart draws. A server render never measures the plot
// box (`usePlotBoxWidth` sets its width in a layout effect), so the chart would draw no axis: the
// module is replaced by a measured box before the chart loads.
const PLOT_BOX_WIDTH = 640;
const require = createRequire(import.meta.url);
const plotBoxPath = require.resolve('../features/financials/components/charts/use-plot-box.ts');
require.cache[plotBoxPath] = {
  id: plotBoxPath,
  filename: plotBoxPath,
  loaded: true,
  exports: { usePlotBoxWidth: () => PLOT_BOX_WIDTH },
} as NodeJS.Module;
// The components build JSX when they load. tsx compiles JSX to `React.createElement`, so React is
// global before they are imported.
Object.assign(globalThis, { React });
const { BarLineChart } = await import(
  '../features/financials/components/charts/bar-line-chart.tsx'
);

/**
 * Oracles. TradingView's published values: the top stats (its scalars) and the quote websocket's
 * payout rows. Fixture-derived: every Metrics cell (SEC or TradingView dividends per share, the
 * Statistics engine's diluted EPS, lake closes), the same computation the gallery's AAPL, TSM and
 * KO specimens were drawn from.
 */

const DASH = '—';

interface ModelOptions {
  isPolling?: boolean;
  isDepositaryReceipt?: boolean;
  displaySymbol?: string;
}

const buildModel = (response: FinancialsReady, options: ModelOptions = {}): DividendsTabModel =>
  buildDividendsTabModel({
    response,
    isPolling: options.isPolling ?? false,
    isDepositaryReceipt: options.isDepositaryReceipt ?? false,
    displaySymbol: options.displaySymbol ?? response.symbol,
    nowMs: FIXTURE_NOW_MS,
  });

const payerOf = (model: DividendsTabModel) => {
  assert.equal(model.kind, 'payer', JSON.stringify(model).slice(0, 200));
  return model as Extract<DividendsTabModel, { kind: 'payer' }>;
};

const readyHistory = (history: DividendsHistoryState) => {
  assert.equal(history.status, 'ready', JSON.stringify(history).slice(0, 200));
  return history as Extract<DividendsHistoryState, { status: 'ready' }>;
};

const historyOf = (response: FinancialsReady, options: ModelOptions = {}) =>
  readyHistory(payerOf(buildModel(response, options)).history);

/** Each Metrics row's printed cells, keyed by its label. */
const readRows = (response: FinancialsReady, options: ModelOptions = {}) =>
  Object.fromEntries(
    historyOf(response, options).table.rows.map((row) => [
      row.label,
      row.cells.map((cell) => cell.text).join(' '),
    ]),
  );

const printRows = (rows: readonly DividendPayoutRow[]) =>
  rows.map((row) =>
    [
      row.exDateText,
      row.recordDateText,
      row.paymentDateText,
      row.amountText,
      row.frequencyText,
    ].join(' | '),
  );

const withSections = (
  response: FinancialsReady,
  sections: Partial<Record<keyof FinancialsReady['sections'], FinancialsSectionState>>,
): FinancialsReady => ({ ...response, sections: { ...response.sections, ...sections } });

const contextFor = (response: FinancialsReady, isPolling = false): StatementCardContext => {
  const readiness = readRatioSourceReadiness(response, isPolling);
  return {
    readiness,
    statistics: computeAnswerStatistics(response, readiness, FIXTURE_NOW_MS),
    isPolling,
  };
};

/** AAPL's newest nine quote rows, newest first, as the gallery's payer specimen draws them. */
const AAPL_QUOTE_ROWS = [
  'Aug 10, 2026 | Aug 10, 2026 | Aug 13, 2026 | 0.270 | Quarterly',
  'May 11, 2026 | May 11, 2026 | May 14, 2026 | 0.270 | Quarterly',
  'Feb 9, 2026 | Feb 9, 2026 | Feb 12, 2026 | 0.260 | Quarterly',
  'Nov 10, 2025 | Nov 10, 2025 | Nov 13, 2025 | 0.260 | Quarterly',
  'Aug 11, 2025 | Aug 11, 2025 | Aug 14, 2025 | 0.260 | Quarterly',
  'May 12, 2025 | May 12, 2025 | May 15, 2025 | 0.260 | Quarterly',
  'Feb 10, 2025 | Feb 10, 2025 | Feb 13, 2025 | 0.250 | Quarterly',
  'Nov 8, 2024 | Nov 11, 2024 | Nov 14, 2024 | 0.250 | Quarterly',
  'Aug 12, 2024 | Aug 12, 2024 | Aug 15, 2024 | 0.250 | Quarterly',
];

/** The same nine distributions from Yahoo: ex-date and amount only. */
const AAPL_YAHOO_ROWS = AAPL_QUOTE_ROWS.map((row) => {
  const [exDate, , , amount] = row.split(' | ');
  return [exDate, DASH, DASH, amount, DASH].join(' | ');
});

test('AAPL: the top stats are TradingView scalars, the amount in USD', () => {
  const model = payerOf(buildModel(loadReadyFixture('aapl')));
  assert.deepEqual(model.facts, [
    {
      id: 'last-ex-dividend-date',
      label: 'Last ex-dividend date',
      text: 'Aug 10, 2026',
      unit: null,
      srPrefix: null,
    },
    {
      id: 'last-payment-date',
      label: 'Last payment date',
      text: 'Aug 13, 2026',
      unit: null,
      srPrefix: null,
    },
    { id: 'dividend-amount', label: 'Dividend amount', text: '0.27', unit: 'USD', srPrefix: null },
    {
      id: 'dividend-yield-ttm',
      label: 'Dividend yield TTM',
      text: '0.31%',
      unit: null,
      srPrefix: null,
    },
  ]);
});

test('AAPL: every SEC fiscal year, the gallery figures for 2021–2025', () => {
  const aapl = loadReadyFixture('aapl');
  const history = historyOf(aapl);
  assert.deepEqual(
    history.columns,
    [2020, 2021, 2022, 2023, 2024, 2025].map((year) => ({ id: `FY${year}`, label: String(year) })),
  );
  assert.deepEqual(history.table.columns, history.columns);
  // The gallery's 2021–2025 (its 2006–2020 were locked in the logged-out capture); FY2020's 0.795
  // rounds to 0.80, and its payout is over the engine's diluted EPS, not the tagged EPS row.
  assert.deepEqual(readRows(aapl), {
    'Dividends per share (FY)': '0.80 0.85 0.90 0.94 0.98 1.02',
    'Dividend yield (FY) %': '0.71 0.58 0.60 0.55 0.43 0.40',
    'Payout ratio (FY) %': '24.27 15.14 14.72 15.32 16.11 13.66',
  });
  assert.equal(history.table.currency, 'USD');
  assert.equal(history.table.unitNote, null);
  assert.equal(history.table.ariaLabel, 'Dividend metrics');
  assert.deepEqual(
    history.table.rows.map(({ id, colorVar }) => ({ id, colorVar })),
    [
      { id: 'dividends-per-share', colorVar: '--viz-series-1' },
      { id: 'dividend-yield', colorVar: '--viz-series-2' },
      { id: 'payout-ratio', colorVar: null },
    ],
  );
  assert.ok(history.table.rows.every((row) => row.cells.every((cell) => cell.tone === null)));
});

test('the chart: DPS bars on the right axis, the FY yield line on the left, as the legend names them', () => {
  const history = historyOf(loadReadyFixture('aapl'));
  assert.deepEqual(
    history.series.map((series) => ({ ...series, values: series.values.length })),
    [
      {
        id: 'dividends-per-share',
        legendLabel: 'Dividends per share (FY)',
        tooltipLabel: 'Dividends per share (FY)',
        colorVar: '--viz-series-1',
        mark: 'bar',
        axis: 'value',
        valueKind: 'per-share',
        values: 6,
      },
      {
        id: 'dividend-yield',
        legendLabel: 'Dividend yield (FY) %',
        tooltipLabel: 'Dividend yield (FY)',
        colorVar: '--viz-series-2',
        mark: 'line',
        axis: 'percent',
        valueKind: 'percent',
        values: 6,
      },
    ],
  );
  // FY2025: 1.02 over the 2025-09-26 close 255.46.
  assert.equal(history.series[0].values.at(-1), 1.02);
  assert.equal(Math.round((history.series[1].values.at(-1) ?? 0) * 1e4) / 1e4, 0.3993);
});

test("the chart's axes over every year, as the large chart prints them", () => {
  // The y labels the chart draws, top rule first: dividends per share right-aligned at the plot
  // box's edge, the yield right-aligned in the left column (0 wide, since nothing measures it here).
  const drawnAxesOf = (response: FinancialsReady) => {
    const history = historyOf(response);
    const html = renderToStaticMarkup(
      React.createElement(BarLineChart, {
        variant: 'large',
        title: 'Dividend history, annual',
        columns: history.columns,
        series: history.series,
        currency: history.table.currency,
      }),
    );
    assert.match(html, new RegExp(`<svg class="fin-chart is-large" width="${PLOT_BOX_WIDTH}"`));
    const axisAt = (x: number) =>
      [
        ...html.matchAll(
          /<text(?: class="[^"]*")? x="([\d.]+)" y="[\d.]+" text-anchor="end"[^>]*>([^<]*)<\/text>/g,
        ),
      ]
        .filter(([, labelX]) => Number(labelX) === x)
        .map(([, , label]) => label);
    return { perShare: axisAt(PLOT_BOX_WIDTH), yield: axisAt(0) };
  };
  // The app's AAPL window is FY2020–FY2025. The yield axis has no zero rule (TradingView's
  // `considerZero: false`): FY2025's 0.40% floors to 0.35. TradingView's 2006–2025 window has
  // zero years, so its axis runs 0 … 2.4% (financials-bounded-scale.test.mts).
  assert.deepEqual(drawnAxesOf(loadReadyFixture('aapl')), {
    perShare: ['1.04', '0.78', '0.52', '0.26', '0.00'],
    yield: ['0.75%', '0.65%', '0.55%', '0.45%', '0.35%'],
  });
  // KO's FY2025 2.04 is where the rules part: TradingView's takes the half step 0.55 (0.60 wastes
  // 15%), the Phase 2 rule 2.04 over four bands, 0.51.
  assert.deepEqual(drawnAxesOf(loadReadyFixture('ko')).perShare, [
    '2.20',
    '1.65',
    '1.10',
    '0.55',
    '0.00',
  ]);
});


test('KO: payout over the engine EPS for every SEC year', () => {
  assert.deepEqual(readRows(loadReadyFixture('ko')), {
    'Dividends per share (FY)': '1.60 1.64 1.68 1.76 1.84 1.94 2.04',
    'Dividend yield (FY) %': '2.89 2.99 2.84 2.77 3.12 3.12 2.92',
    'Payout ratio (FY) %': '77.38 91.52 74.62 80.23 74.52 78.83 67.13',
  });
});

test("NVDA: SEC's fiscal years under TradingView's labels", () => {
  const nvda = loadReadyFixture('nvda');
  // TradingView calls the year ending January 2026 "2025" (live 2026-11-07: Dividends 2021-2025);
  // the SEC column keeps its id, FY2026.
  assert.equal(nvda.tradingview?.annualPeriods.at(-1), 2025);
  const history = historyOf(nvda);
  assert.deepEqual(
    history.columns.map((column) => column.label),
    ['2020', '2021', '2022', '2023', '2024', '2025'],
  );
  assert.equal(history.columns.at(-1)?.id, 'FY2026');
  const rows = readRows(nvda);
  assert.equal(rows['Dividends per share (FY)'], '0.02 0.02 0.02 0.02 0.03 0.04');
  assert.equal(rows['Payout ratio (FY) %'].split(' ')[0], '9.27');
});

test('TSM (no SEC statements): TradingView annual DPS and EPS, the ADR note, no early closes', () => {
  const tsm = loadReadyFixture('tsm');
  const history = historyOf(tsm, { isDepositaryReceipt: true });
  assert.equal(history.columns.length, 20);
  assert.equal(history.columns[0].label, '2006');
  assert.equal(history.columns.at(-1)?.label, '2025');
  assert.equal(history.table.unitNote, 'USD · per ADR');
  // The gallery's TSM excerpt, cell for cell. The lake has no close for 2006–2008.
  assert.deepEqual(readRows(tsm, { isDepositaryReceipt: true }), {
    'Dividends per share (FY)':
      '0.36 0.39 0.36 0.37 0.41 0.40 0.40 0.40 0.58 0.75 0.92 1.04 1.02 1.25 1.40 1.52 1.40 1.61 2.13 2.76',
    'Dividend yield (FY) %':
      '— — — 3.26 3.31 3.08 2.34 2.29 2.58 3.30 3.20 2.61 2.76 2.15 1.28 1.26 1.88 1.55 1.08 0.91',
    'Payout ratio (FY) %':
      '48.76 61.97 59.93 71.57 41.91 45.15 37.00 32.67 34.43 40.38 46.09 47.63 45.34 57.98 41.16 36.94 21.29 31.10 30.18 25.98',
  });
  // An ordinary share on TradingView figures carries no note.
  assert.equal(historyOf(tsm).table.unitNote, null);
});

test('edge cells: a payout above 100% prints as it is; a loss year prints —', () => {
  // KO on its TradingView figures: 2017 DPS 1.48 over EPS 0.29 (the gallery's edge-cell excerpt).
  const ko = loadReadyFixture('ko');
  const tradingViewOnly: FinancialsReady = {
    ...withSections(ko, { statements: 'unavailable' }),
    statements: null,
  };
  const koRows = readRows(tradingViewOnly);
  assert.deepEqual(koRows['Payout ratio (FY) %'].split(' ').slice(8, 14), [
    '76.48',
    '79.10',
    '93.67',
    '512.82',
    '104.24',
    '77.38',
  ]);
  // A year before the first payment is 0.00 on the TradingView path, which stores zero.
  const aapl = loadReadyFixture('aapl');
  const aaplOnTradingView = readRows({
    ...withSections(aapl, { statements: 'unavailable' }),
    statements: null,
  });
  assert.equal(aaplOnTradingView['Dividends per share (FY)'].split(' ')[0], '0.00');

  const tsm = structuredClone(loadReadyFixture('tsm'));
  const eps = tsm.tradingview?.annual['eps-diluted'];
  assert.ok(eps);
  eps[eps.length - 1] = -0.5;
  const rows = readRows(tsm);
  assert.equal(rows['Payout ratio (FY) %'].split(' ').at(-1), DASH);
  assert.equal(rows['Dividends per share (FY)'].split(' ').at(-1), '2.76');
  assert.equal(rows['Dividend yield (FY) %'].split(' ').at(-1), '0.91');

  assert.equal(computePayoutRatio(1, -0.5), null);
  assert.equal(computePayoutRatio(1, 0), null);
  assert.equal(computePayoutRatio(null, 2), null);
  assert.equal(computePayoutRatio(0.5, 2), 25);
});

test('statements in another currency: the yield is —, dividends per share and payout stay', () => {
  const aapl = structuredClone(loadReadyFixture('aapl'));
  assert.ok(aapl.statements);
  aapl.statements.currency = 'EUR';
  const history = historyOf(aapl);
  assert.equal(history.table.currency, 'EUR');
  assert.deepEqual(readRows(aapl), {
    'Dividends per share (FY)': '0.80 0.85 0.90 0.94 0.98 1.02',
    'Dividend yield (FY) %': '— — — — — —',
    'Payout ratio (FY) %': '24.27 15.14 14.72 15.32 16.11 13.66',
  });
});

test('lines in place of the chart and Metrics: the stats and the payout history stay', () => {
  const lineOf = (response: FinancialsReady, isPolling = false) => {
    const model = payerOf(buildModel(response, { isPolling }));
    return model.history;
  };

  // JPM: untagged in every SEC year (the Overview checks its newest five).
  const jpm = payerOf(buildModel(loadReadyFixture('jpm')));
  assert.deepEqual(jpm.history, {
    status: 'unavailable',
    message: OVERVIEW_UNAVAILABLE_COPY.dividendHistoryNotReported,
  });
  assert.equal(jpm.facts[0].text, 'Oct 6, 2026');
  assert.equal(jpm.payouts.status, 'ready');

  // GOOGL: a multi-class issuer.
  assert.deepEqual(lineOf(loadReadyFixture('googl')), {
    status: 'unavailable',
    message: 'SEC statements report dividends per share for the company, not for this share class.',
  });

  // AAPL inside a split window: TradingView restated to a 2-for-1 basis (twice the shares, half
  // the latest quarter's EPS), the Overview test's recipe.
  const split = structuredClone(loadReadyFixture('aapl'));
  assert.ok(split.tradingview && split.statements);
  split.tradingview.scalars.total_shares_outstanding_fundamental =
    (split.statements.sharesOutstanding.at(-1)?.value ?? 0) * 2;
  const quarterEps = split.tradingview.quarterly['eps-diluted'];
  const latest = split.tradingview.quarterlyPeriods.indexOf('2026-Q3');
  assert.ok(quarterEps && latest !== -1);
  quarterEps[latest] = (quarterEps[latest] ?? 0) / 2;
  assert.deepEqual(lineOf(split), {
    status: 'unavailable',
    message:
      "SEC filings through Q3 '26 predate a 2-for-1 split. Dividend history returns with the next filing.",
  });

  // AAPL stored before content revision 2: loading while it is rebuilt and the page polls.
  const revisionOne = structuredClone(loadReadyFixture('aapl'));
  assert.ok(revisionOne.statements);
  delete revisionOne.statements.contentRevision;
  delete revisionOne.statements.supplementaryRows;
  assert.deepEqual(lineOf(revisionOne), {
    status: 'unavailable',
    message: OVERVIEW_UNAVAILABLE_COPY.dividendHistoryNotStoredYet,
  });
  assert.deepEqual(lineOf({ ...revisionOne, refreshing: true }, true), { status: 'loading' });

  // KO before its first 10-K: quarters only.
  const quartersOnly = structuredClone(loadReadyFixture('ko'));
  const statements = quartersOnly.statements;
  assert.ok(statements?.supplementaryRows);
  statements.periods.annual = [];
  for (const rows of Object.values(statements.statements)) {
    for (const row of rows) row.annual = [];
  }
  for (const row of Object.values(statements.supplementaryRows)) row.annual = [];
  assert.deepEqual(lineOf(quartersOnly), {
    status: 'unavailable',
    message: OVERVIEW_UNAVAILABLE_COPY.dividendHistoryNotStoredYet,
  });
});

test('guard order: per-class before revision-1, untagged before the split window', () => {
  const tabLineOf = (response: FinancialsReady, isPolling = false) =>
    payerOf(buildModel(response, { isPolling })).history;
  const cardLineOf = (response: FinancialsReady, isPolling = false) =>
    buildDividendHistoryCard(response, contextFor(response, isPolling));

  // GOOGL stored before content revision 2: a multi-class issuer whose SEC dividends per share are
  // unread. The per-class line, also while it is rebuilt and the page polls.
  const googlRevisionOne = structuredClone(loadReadyFixture('googl'));
  assert.ok(googlRevisionOne.statements);
  delete googlRevisionOne.statements.contentRevision;
  delete googlRevisionOne.statements.supplementaryRows;
  const googlStatistics = contextFor(googlRevisionOne).statistics;
  assert.ok(googlStatistics);
  assert.equal(googlStatistics.inputs.shareBasis, 'tradingview-per-class');
  assert.equal(readDividendsPerShare(googlRevisionOne, googlStatistics), null);
  const perClass = {
    status: 'unavailable',
    message: OVERVIEW_UNAVAILABLE_COPY.dividendHistoryPerClass,
  };
  const googlRefreshing = { ...googlRevisionOne, refreshing: true };
  assert.deepEqual(tabLineOf(googlRevisionOne), perClass);
  assert.deepEqual(tabLineOf(googlRefreshing, true), perClass);
  assert.deepEqual(cardLineOf(googlRevisionOne), { ...perClass, reason: 'per-class' });
  assert.deepEqual(cardLineOf(googlRefreshing, true), { ...perClass, reason: 'per-class' });

  // JPM inside a split window (the AAPL recipe above on JPM's latest quarter): untagged dividends
  // per share never return with the next filing, so the untagged line wins.
  const jpmSplit = structuredClone(loadReadyFixture('jpm'));
  assert.ok(jpmSplit.tradingview && jpmSplit.statements);
  jpmSplit.tradingview.scalars.total_shares_outstanding_fundamental =
    (jpmSplit.statements.sharesOutstanding.at(-1)?.value ?? 0) * 2;
  const jpmQuarterEps = jpmSplit.tradingview.quarterly['eps-diluted'];
  const jpmLatest = jpmSplit.tradingview.quarterlyPeriods.indexOf('2026-Q2');
  assert.ok(jpmQuarterEps && jpmLatest !== -1);
  jpmQuarterEps[jpmLatest] = (jpmQuarterEps[jpmLatest] ?? 0) / 2;
  assert.deepEqual(contextFor(jpmSplit).statistics?.guards.splitWindow, { factor: 2 });
  const notReported = {
    status: 'unavailable',
    message: OVERVIEW_UNAVAILABLE_COPY.dividendHistoryNotReported,
  };
  assert.deepEqual(tabLineOf(jpmSplit), notReported);
  assert.deepEqual(cardLineOf(jpmSplit), { ...notReported, reason: 'not-reported' });
});

test('the history loads while statements or prices are pending; the stats do not wait', () => {
  const aapl = loadReadyFixture('aapl');
  for (const section of ['statements', 'prices'] as const) {
    const pending = withSections(aapl, { [section]: 'pending' });
    const model = payerOf(buildModel(pending, { isPolling: true }));
    assert.deepEqual(model.history, { status: 'loading' }, section);
    assert.equal(model.facts[0].text, 'Aug 10, 2026');
    assert.equal(model.payouts.status, 'ready');
  }
});

test('non-payers: the settled fact, bounded by TradingView annual history', () => {
  const cases = [
    [
      'aaoi',
      'AAOI',
      'AAOI paid no dividends in fiscal years 2013 to 2025 and has not announced one.',
    ],
    [
      'aaoi-revision-1',
      'AAOI',
      'AAOI paid no dividends in fiscal years 2013 to 2025 and has not announced one.',
    ],
    [
      'mnst',
      'MNST',
      'MNST paid no dividends in fiscal years 2006 to 2025 and has not announced one.',
    ],
    [
      'brk-b',
      'BRK.B',
      'BRK.B paid no dividends in fiscal years 2006 to 2025 and has not announced one.',
    ],
  ] as const;
  for (const [name, displaySymbol, message] of cases) {
    assert.deepEqual(buildModel(loadReadyFixture(name), { displaySymbol }), {
      kind: 'non-payer',
      message,
    });
  }
});

test('TradingView: loading while it is fetched and polled, else the tab is one line', () => {
  const aapl = loadReadyFixture('aapl');
  const pending: FinancialsReady = {
    ...withSections(aapl, { tradingview: 'pending' }),
    tradingview: null,
  };
  assert.deepEqual(buildModel(pending, { isPolling: true }), { kind: 'loading' });
  assert.deepEqual(buildModel(pending), {
    kind: 'unavailable',
    message: TRADINGVIEW_UNAVAILABLE_COPY,
  });
  const failed: FinancialsReady = {
    ...withSections(aapl, { tradingview: 'failed' }),
    tradingview: null,
  };
  assert.deepEqual(buildModel(failed), {
    kind: 'unavailable',
    message: TRADINGVIEW_UNAVAILABLE_COPY,
  });
});

test('payout history: every quote websocket row, newest first (AAPL: 28, as TradingView lists)', () => {
  const payouts = buildDividendPayouts(loadReadyFixture('aapl'), false);
  assert.equal(payouts.status, 'ready');
  if (payouts.status !== 'ready') return;
  assert.equal(payouts.source, 'tradingview');
  assert.equal(payouts.note, null);
  assert.equal(payouts.rows.length, 28);
  const printed = printRows(payouts.rows);
  assert.deepEqual(printed.slice(0, AAPL_QUOTE_ROWS.length), AAPL_QUOTE_ROWS);
  assert.equal(printed.at(-1), 'Nov 7, 2019 | Nov 11, 2019 | Nov 14, 2019 | 0.193 | Quarterly');
  assert.equal(new Set(payouts.rows.map((row) => row.id)).size, payouts.rows.length);

  // A declared row (ex-date ahead of the fixture clock) sits first, and every row follows.
  const tsm = buildDividendPayouts(loadReadyFixture('tsm'), false);
  assert.equal(
    tsm.status === 'ready' && printRows(tsm.rows)[0],
    'Dec 10, 2026 | Dec 10, 2026 | Jan 7, 2027 | 0.857 | Quarterly',
  );
  assert.equal(tsm.status === 'ready' && tsm.rows.length, 29);
});

test('payout history: a row without a payment date or a type prints —', () => {
  const aapl = structuredClone(loadReadyFixture('aapl'));
  const newest = aapl.quote?.dividends.at(-1);
  assert.ok(newest);
  newest.paymentDate = null;
  newest.frequency = null;
  newest.amount = 3.15288997;
  const payouts = buildDividendPayouts(aapl, false);
  assert.equal(
    payouts.status === 'ready' && printRows(payouts.rows)[0],
    'Aug 10, 2026 | Aug 10, 2026 | — | 3.153 | —',
  );
});

test('payout history: Yahoo rows when the quote websocket has none, with the source note', () => {
  const payouts = buildDividendPayouts(loadReadyFixture('aapl-yahoo-dividends'), false);
  assert.equal(payouts.status, 'ready');
  if (payouts.status !== 'ready') return;
  assert.equal(payouts.source, 'yahoo');
  assert.equal(payouts.note, YAHOO_PAYOUTS_NOTE);
  // Every row of Yahoo's 8-year window.
  assert.equal(payouts.rows.length, 35);
  const printed = printRows(payouts.rows);
  assert.deepEqual(printed.slice(0, AAPL_YAHOO_ROWS.length), AAPL_YAHOO_ROWS);
  assert.equal(printed.at(-1), `Feb 9, 2018 | ${DASH} | ${DASH} | 0.158 | ${DASH}`);
});

test('payout history source order: quote loading, Yahoo, quote rows, Yahoo loading, omitted', () => {
  const yahoo = loadReadyFixture('aapl-yahoo-dividends');
  const aapl = loadReadyFixture('aapl');

  // 1. The quote document still loading: loading rows, even with Yahoo rows in the answer.
  const quotePending = { ...withSections(yahoo, { quote: 'pending' }), quote: null };
  assert.deepEqual(buildDividendPayouts(quotePending, true), { status: 'loading' });
  // Past the poll window the pending quote reads unavailable: Yahoo's rows show.
  assert.equal(buildDividendPayouts(quotePending, false).status, 'ready');

  // 2. A Yahoo document wins over the quote document's rows (the scanner splices it only while
  // the websocket is not covering the payer).
  const both = {
    ...withSections(aapl, { yahooDividends: 'ready' }),
    yahooDividends: yahoo.yahooDividends,
  };
  const fromYahoo = buildDividendPayouts(both, false);
  assert.equal(fromYahoo.status === 'ready' && fromYahoo.source, 'yahoo');

  // A Yahoo document with no payouts falls through to the quote rows.
  const emptyYahoo = structuredClone(both);
  assert.ok(emptyYahoo.yahooDividends);
  emptyYahoo.yahooDividends.payouts = [];
  const fromQuote = buildDividendPayouts(emptyYahoo, false);
  assert.equal(fromQuote.status === 'ready' && fromQuote.source, 'tradingview');

  // 3. Quote rows win over a Yahoo source still loading (§B.2 Y3/Y10: a stored quote document
  // whose rows trail the scan while Yahoo is fetched and the page polls).
  const quoteRowsYahooPending = {
    ...withSections(aapl, { yahooDividends: 'pending' }),
    yahooDividends: null,
  };
  const quoteWhileYahooLoads = buildDividendPayouts(quoteRowsYahooPending, true);
  assert.equal(quoteWhileYahooLoads.status, 'ready');
  assert.equal(
    quoteWhileYahooLoads.status === 'ready' && quoteWhileYahooLoads.source,
    'tradingview',
  );
  assert.equal(quoteWhileYahooLoads.status === 'ready' && quoteWhileYahooLoads.rows.length, 28);

  // 4. No quote rows and Yahoo still loading: loading rows.
  const yahooPending = {
    ...withSections(yahoo, { yahooDividends: 'pending' }),
    yahooDividends: null,
  };
  assert.deepEqual(buildDividendPayouts(yahooPending, true), { status: 'loading' });

  // 5. Neither: the block is omitted.
  assert.deepEqual(buildDividendPayouts(yahooPending, false), { status: 'absent' });
  assert.deepEqual(buildDividendPayouts(loadPrePhase4Fixture('aapl'), false), { status: 'absent' });
  const quoteFailed = { ...withSections(aapl, { quote: 'failed' }), quote: null };
  assert.deepEqual(buildDividendPayouts(quoteFailed, false), { status: 'absent' });
});

test('pre-Phase-4 answer: the stats and the history render, the payout history is omitted', () => {
  const model = payerOf(buildModel(loadPrePhase4Fixture('aapl')));
  assert.equal(model.history.status, 'ready');
  assert.deepEqual(model.payouts, { status: 'absent' });
});

test('one computation: the Overview Dividend history card is the newest five years of the tab', () => {
  for (const name of ['aapl', 'ko', 'nvda', 'tsm']) {
    const response = loadReadyFixture(name);
    const history = historyOf(response);
    const card = buildDividendHistoryCard(response, contextFor(response));
    assert.equal(card.status, 'ready', name);
    if (card.status !== 'ready') continue;
    assert.deepEqual(card.model.columns, history.columns.slice(-5), name);
    assert.deepEqual(card.model.series[0].values, history.series[0].values.slice(-5), name);
    assert.deepEqual(card.model.series[1].values, history.series[1].values.slice(-5), name);
  }
  // The window decides the untagged check: newest five for the card, every year for the tab.
  const aapl = loadReadyFixture('aapl');
  const resolved = resolveDividendHistory(aapl, contextFor(aapl), 5);
  assert.equal(resolved.status === 'ready' && resolved.periods.length, 5);
  const everyYear = resolveDividendHistory(aapl, contextFor(aapl));
  assert.equal(everyYear.status === 'ready' && everyYear.periods.length, 6);
});
