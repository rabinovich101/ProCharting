import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  FINANCIAL_HEALTH_NOT_REPORTED_COPY,
  NO_STATEMENTS_COPY,
  OVERVIEW_UNAVAILABLE_COPY,
  TRADINGVIEW_UNAVAILABLE_COPY,
  buildSectionUnavailableMessage,
} from '../features/financials/lib/overview/overview-copy.ts';
import {
  FOLDED_REVENUE_CONVERSION_MAX_WINDOW_WIDTH,
  buildDebtCoverageCard,
  buildDividendHistoryCard,
  buildFinancialPositionCard,
  buildPerformanceCard,
  buildRevenueConversionCard,
  buildValuationRatiosCard,
  foldRevenueConversionSteps,
  isRevenueConversionFolded,
  type StatementCardContext,
} from '../features/financials/lib/overview/overview-sec.ts';
import { buildOverviewModel } from '../features/financials/lib/overview-view-model.ts';
import {
  computeAnswerStatistics,
  readRatioSourceReadiness,
} from '../features/financials/lib/statistics-view-model.ts';
import type { CardChartModel, OverviewCard, PeriodModels } from '../features/financials/types.ts';
import type { FinancialsReady } from '../types/financials.ts';
import { FIXTURE_NOW_MS, loadReadyFixture } from './fixtures/financials/financials-fixtures.mts';

const aaoi = loadReadyFixture('aaoi');
const jpm = loadReadyFixture('jpm');
const tsm = loadReadyFixture('tsm');

const contextFor = (response: FinancialsReady, isPolling = false): StatementCardContext => {
  const readiness = readRatioSourceReadiness(response, isPolling);
  return {
    readiness,
    statistics: computeAnswerStatistics(response, readiness, FIXTURE_NOW_MS),
    isPolling,
  };
};

const readyModel = <Model,>(card: OverviewCard<Model>): Model => {
  assert.equal(card.status, 'ready', JSON.stringify(card).slice(0, 200));
  return (card as { status: 'ready'; model: Model }).model;
};

const round2 = (value: number | null) => (value === null ? null : Math.round(value * 100) / 100);
const seriesValues = (chart: CardChartModel | null, id: string) => {
  assert.ok(chart);
  const series = chart.series.find((entry) => entry.id === id);
  assert.ok(series, `no series ${id}`);
  return series.values.map(round2);
};

test('Valuation ratios: the Statistics P/S for the five newest columns of each mode', () => {
  const card = readyModel(buildValuationRatiosCard(aaoi, contextFor(aaoi)));
  assert.deepEqual(
    card.annual?.columns.map((column) => column.label),
    ['2021', '2022', '2023', '2024', '2025'],
  );
  // The gallery's AAOI specimen (TradingView, 2026-10-09).
  assert.deepEqual(seriesValues(card.annual, 'price-to-sales'), [0.65, 0.24, 2.84, 6.14, 4.6]);
  const series = card.annual?.series[0];
  assert.deepEqual(series && { ...series, values: [] }, {
    id: 'price-to-sales',
    legendLabel: 'P/S',
    tooltipLabel: 'P/S',
    colorVar: '--viz-series-6',
    mark: 'line',
    axis: 'value',
    valueKind: 'ratio',
    values: [],
  });
  assert.deepEqual(
    card.quarterly?.columns.map((column) => column.label),
    ["Q2 '25", "Q3 '25", "Q4 '25", "Q1 '26", "Q2 '26"],
  );
  assert.deepEqual(seriesValues(card.quarterly, 'price-to-sales').slice(-3), [5.38, 12.68, 20.28]);
});

test('Performance 2025: revenue 455.71 M, net income −38.23 M, net margin −8.39%', () => {
  const card = readyModel(buildPerformanceCard(aaoi, contextFor(aaoi)));
  assert.ok(card.annual);
  assert.deepEqual(
    card.annual.series.map(({ legendLabel, tooltipLabel, colorVar, mark, axis, valueKind }) => ({
      legendLabel,
      tooltipLabel,
      colorVar,
      mark,
      axis,
      valueKind,
    })),
    [
      {
        legendLabel: 'Revenue',
        tooltipLabel: 'Revenue',
        colorVar: '--viz-series-1',
        mark: 'bar',
        axis: 'value',
        valueKind: 'money',
      },
      {
        legendLabel: 'Net income',
        tooltipLabel: 'Net income',
        colorVar: '--viz-series-2',
        mark: 'bar',
        axis: 'value',
        valueKind: 'money',
      },
      {
        legendLabel: 'Net margin %',
        tooltipLabel: 'Net margin',
        colorVar: '--viz-series-3',
        mark: 'line',
        axis: 'percent',
        valueKind: 'percent',
      },
    ],
  );
  assert.equal(card.annual.series[0].values.at(-1), 455_715_000);
  assert.equal(card.annual.series[1].values.at(-1), -38_228_000);
  assert.equal(seriesValues(card.annual, 'net-margin').at(-1), -8.39);
  assert.equal(card.quarterly?.columns.length, 5);
});

test('Revenue to profit conversion FY2025: the steps add up to net income', () => {
  const card = readyModel(buildRevenueConversionCard(aaoi, contextFor(aaoi)));
  assert.ok(card.annual && card.quarterly);
  assert.equal(card.annual.periodLabel, '2025');
  assert.equal(card.quarterly.periodLabel, "Q2 '26");
  const steps = card.annual.steps;
  assert.deepEqual(
    steps.map(({ label, kind }) => [label, kind]),
    [
      ['Revenue', 'start'],
      ['COGS', 'decrease'],
      ['Gross profit', 'subtotal'],
      ['Op expenses', 'decrease'],
      ['Op income', 'subtotal'],
      ['Non-Op income/expenses', 'increase'],
      ['Taxes & Other', 'increase'],
      ['Net income', 'subtotal'],
    ],
  );
  const value = (index: number) => steps[index].value ?? Number.NaN;
  assert.equal(value(0) + value(1), value(2));
  assert.equal(value(2) + value(3), value(4));
  assert.equal(value(4) + value(5) + value(6), value(7));
  // −54.60 + 7.90 + 8.48 = −38.23 (M). TradingView prints 8.47 and Op expenses −191.12 M: its
  // gross profit is 0.40 M below SEC's (the known AAOI source gap); these are SEC's figures.
  assert.deepEqual(
    [3, 4, 5, 6, 7].map((index) => steps[index].text.replaceAll('\u202f', ' ')),
    ['\u2212191.51 M', '\u221254.60 M', '7.90 M', '8.48 M', '\u221238.23 M'],
  );
});

test("Revenue to profit conversion folded: TradingView's five columns at a ≤567 window", () => {
  const card = readyModel(buildRevenueConversionCard(aaoi, contextFor(aaoi)));
  assert.ok(card.annual);
  const folded = foldRevenueConversionSteps(card.annual.steps);
  assert.deepEqual(
    folded.map(({ id, label, kind }) => [id, label, kind]),
    [
      ['revenue', 'Revenue', 'start'],
      ['cost-of-goods-sold', 'COGS', 'decrease'],
      ['gross-profit', 'Gross profit', 'subtotal'],
      ['expenses-and-adjustments', 'Expenses & adjustments', 'decrease'],
      ['net-income', 'Net income', 'subtotal'],
    ],
  );
  // One step from the Gross profit level (136.91 M) to the Net income level (−38.23 M).
  const [, , grossProfit, expenses, netIncome] = folded;
  assert.equal(expenses.value, (netIncome.value ?? Number.NaN) - (grossProfit.value ?? Number.NaN));
  assert.equal(expenses.text.replaceAll('\u202f', ' '), '\u2212175.14 M');
  // The other four are the model's own steps.
  assert.deepEqual(
    [folded[0], folded[1], folded[2], folded[4]],
    [card.annual.steps[0], card.annual.steps[1], card.annual.steps[2], card.annual.steps[7]],
  );
  // Without a net income the folded step has no value either.
  const noNetIncome = card.annual.steps.map((step) =>
    step.id === 'net-income' ? { ...step, value: null } : step,
  );
  assert.equal(foldRevenueConversionSteps(noNetIncome)[3].value, null);
  assert.equal(FOLDED_REVENUE_CONVERSION_MAX_WINDOW_WIDTH, 567);
});

test("Revenue to profit conversion folds where TradingView's in-chart view does: by the analysis area", () => {
  // A desktop window: TradingView's container query on its analysis area (2026-10-24), five
  // columns under 548 and at 958-1213, eight at 548-957 and from 1214. The window does not count.
  const foldsAtArea = (areaWidth: number) =>
    isRevenueConversionFolded({ isPhoneWindow: false, windowWidth: areaWidth + 351, areaWidth });
  assert.deepEqual(
    [0, 450, 547.9, 548, 750, 957.9, 958, 1149, 1213.9, 1214, 1566].map(foldsAtArea),
    [true, true, true, false, false, false, true, true, true, false, false],
  );
  assert.equal(
    isRevenueConversionFolded({ isPhoneWindow: false, windowWidth: 1100, areaWidth: 1100 }),
    true,
  );
  // A phone window: the phone page's window rule (≤567); the area is the window there.
  const foldsAtPhoneWindow = (windowWidth: number) =>
    isRevenueConversionFolded({ isPhoneWindow: true, windowWidth, areaWidth: windowWidth });
  assert.deepEqual([390, 547, 548, 567, 568, 767].map(foldsAtPhoneWindow), [
    true,
    true,
    true,
    true,
    false,
    false,
  ]);
});

test('JPM (a bank): no COGS, no current split, no debt: card lines beside its free cash flow', () => {
  const context = contextFor(jpm);
  const conversion = buildRevenueConversionCard(jpm, context);
  assert.deepEqual(conversion, {
    status: 'unavailable',
    reason: 'not-reported',
    message: OVERVIEW_UNAVAILABLE_COPY.revenueConversionNotReported.sec,
  });
  const position = buildFinancialPositionCard(jpm, context);
  assert.equal(position.status, 'unavailable');
  // JPM tags no capex, so its free cash flow is its operating cash flow (revision 5), and the
  // Debt card draws it beside cash, as for BRK. Debt stays empty.
  const debt = readyModel(buildDebtCoverageCard(jpm, context));
  assert.deepEqual(
    seriesValues(debt.annual, 'free-cash-flow'),
    [-42_012_000_000, -147_782_000_000],
  );
  assert.deepEqual(seriesValues(debt.annual, 'debt'), [null, null]);
  assert.equal(
    buildSectionUnavailableMessage('financial-health', [
      buildDebtCoverageCard(jpm, context),
      position,
    ]),
    null,
  );
  // Without free cash flow either, both cards are not reported: one section line.
  const noFreeCashFlow = structuredClone(jpm);
  const freeCashFlow = noFreeCashFlow.statements?.statements['cash-flow'].find(
    (row) => row.id === 'free-cash-flow',
  );
  assert.ok(freeCashFlow);
  freeCashFlow.annual = freeCashFlow.annual.map(() => null);
  freeCashFlow.quarterly = freeCashFlow.quarterly.map(() => null);
  const bare = contextFor(noFreeCashFlow);
  assert.equal(
    buildSectionUnavailableMessage('financial-health', [
      buildDebtCoverageCard(noFreeCashFlow, bare),
      buildFinancialPositionCard(noFreeCashFlow, bare),
    ]),
    FINANCIAL_HEALTH_NOT_REPORTED_COPY,
  );
  // Performance renders.
  assert.equal(buildPerformanceCard(jpm, context).status, 'ready');
  assert.equal(
    buildSectionUnavailableMessage('growth-and-profitability', [
      buildPerformanceCard(jpm, context),
      conversion,
    ]),
    null,
  );
});

test("AAOI Financial position Q2 '26: 1.19 B / 428 M short term, 1.11 B / 205 M long term", () => {
  const card = readyModel(buildFinancialPositionCard(aaoi, contextFor(aaoi)));
  assert.ok(card.quarterly);
  assert.equal(card.quarterly.periodLabel, "Q2 '26");
  assert.deepEqual(card.quarterly.chart.columns, [
    { id: 'short-term', label: 'Short term' },
    { id: 'long-term', label: 'Long term' },
  ]);
  const [assets, liabilities] = card.quarterly.chart.series;
  assert.equal(assets.colorVar, '--viz-series-1');
  assert.equal(liabilities.colorVar, '--viz-liabilities');
  const inMillions = (values: (number | null)[]) =>
    values.map((value) => Math.round((value ?? 0) / 1e6));
  assert.deepEqual(inMillions(assets.values), [1190, 1111]);
  assert.deepEqual(inMillions(liabilities.values), [428, 205]);
});

test('Debt level and coverage: Debt, Free cash flow and Cash & equivalents for an SEC filer', () => {
  const card = readyModel(buildDebtCoverageCard(aaoi, contextFor(aaoi)));
  assert.deepEqual(
    card.annual?.series.map(({ legendLabel, colorVar }) => [legendLabel, colorVar]),
    [
      ['Debt', '--viz-series-10'],
      ['Free cash flow', '--viz-free-cash-flow'],
      ['Cash & equivalents', '--viz-series-6'],
    ],
  );
});

test('NVDA Cash & equivalents bars include its marketable equity securities (revision 3)', () => {
  // TradingView's `cash_n_short_term_invest_fy` 62,556M and `_fq` 99,369M (captured 2026-10-11).
  const nvda = loadReadyFixture('nvda');
  const card = readyModel(buildDebtCoverageCard(nvda, contextFor(nvda)));
  assert.equal(seriesValues(card.annual, 'cash').at(-1), 62_556_000_000);
  assert.deepEqual(
    seriesValues(card.quarterly, 'cash').slice(-3),
    [62_556_000_000, 80_572_000_000, 99_369_000_000],
  );
});

test('AAOI Debt bars count its convertible notes (revision 4)', () => {
  // TradingView's `total_debt_fy_h` for 2023–2025 is 121,073,000, 190,860,000 and 248,082,000
  // (captured 2026-10-25). Ours lacks AAOI's bank acceptances (15,482,000, 19,259,000 and
  // 33,363,000, an `aaoi:` extension) and 2023's 286,000 of current convertible notes.
  const card = readyModel(buildDebtCoverageCard(aaoi, contextFor(aaoi)));
  assert.deepEqual(
    seriesValues(card.annual, 'debt').slice(-3),
    [105_305_000, 171_600_000, 214_719_000],
  );
  // TradingView 2026-Q2: 300,140,000, with 33,940,000 of bank acceptances and 1,657,000 of
  // non-current bank notes that AAOI tags only as `LongTermDebtNoncurrent` beside its notes.
  assert.equal(seriesValues(card.quarterly, 'debt').at(-1), 264_543_000);
});

test('AAPL Dividend history FY2025: 1.02 over the 2025-09-26 close 255.46 = 0.3993%', () => {
  const aapl = loadReadyFixture('aapl');
  const card = readyModel(buildDividendHistoryCard(aapl, contextFor(aapl)));
  assert.deepEqual(
    card.columns.map((column) => column.label),
    ['2021', '2022', '2023', '2024', '2025'],
  );
  assert.deepEqual(card.series[0].values, [0.85, 0.9, 0.94, 0.98, 1.02]);
  const yieldSeries = card.series[1];
  assert.equal(yieldSeries.legendLabel, 'Dividend yield (FY) %');
  assert.equal(yieldSeries.colorVar, '--viz-reported-revenue');
  assert.equal(Math.round((yieldSeries.values.at(-1) ?? 0) * 1e4) / 1e4, 0.3993);
});

test('a revision-1 document: Dividend history is not available yet, or loads while refreshing', () => {
  // AAPL as stored before content revision 2.
  const aapl = structuredClone(loadReadyFixture('aapl'));
  assert.ok(aapl.statements);
  const untagged = structuredClone(aapl);
  delete aapl.statements.contentRevision;
  delete aapl.statements.supplementaryRows;
  assert.deepEqual(buildDividendHistoryCard(aapl, contextFor(aapl)), {
    status: 'unavailable',
    reason: 'source-unavailable',
    message: OVERVIEW_UNAVAILABLE_COPY.dividendHistoryNotStoredYet,
  });
  const refreshing = { ...aapl, refreshing: true };
  assert.deepEqual(buildDividendHistoryCard(refreshing, contextFor(refreshing, true)), {
    status: 'loading',
  });
  // Untagged at revision 2: not reported.
  const dividends = untagged.statements?.supplementaryRows?.['dividends-per-share-declared'];
  assert.ok(dividends);
  dividends.annual = dividends.annual.map(() => null);
  assert.deepEqual(buildDividendHistoryCard(untagged, contextFor(untagged)), {
    status: 'unavailable',
    reason: 'not-reported',
    message: OVERVIEW_UNAVAILABLE_COPY.dividendHistoryNotReported,
  });
});

test('a filer with quarters only: Dividend history is not available yet, not "untagged"', () => {
  // KO before its first 10-K (a recent IPO, or XOM's new holding company): dividends per share
  // tagged in every 10-Q, no fiscal year at all.
  const ko = structuredClone(loadReadyFixture('ko'));
  const statements = ko.statements;
  assert.ok(statements?.supplementaryRows);
  const dividends = statements.supplementaryRows['dividends-per-share-declared'];
  assert.ok(dividends?.quarterly.some((value) => value !== null));
  statements.periods.annual = [];
  for (const rows of Object.values(statements.statements)) {
    for (const row of rows) row.annual = [];
  }
  for (const row of Object.values(statements.supplementaryRows)) row.annual = [];
  const context = contextFor(ko);
  assert.equal(context.statistics?.inputs.source, 'sec');
  assert.deepEqual(buildDividendHistoryCard(ko, context), {
    status: 'unavailable',
    reason: 'not-reported',
    message: OVERVIEW_UNAVAILABLE_COPY.dividendHistoryNotStoredYet,
  });
});

test('a multi-class issuer: Valuation ratios and Dividend history say per class', () => {
  const brk = loadReadyFixture('brk-b');
  const context = contextFor(brk);
  assert.deepEqual(buildValuationRatiosCard(brk, context), {
    status: 'unavailable',
    reason: 'per-class',
    message: OVERVIEW_UNAVAILABLE_COPY.valuationRatiosPerClass,
  });
  assert.deepEqual(buildDividendHistoryCard(brk, context), {
    status: 'unavailable',
    reason: 'per-class',
    message: OVERVIEW_UNAVAILABLE_COPY.dividendHistoryPerClass,
  });
  assert.equal(buildPerformanceCard(brk, context).status, 'ready');
});

test('a split since the latest filing: Valuation ratios and Dividend history say so', () => {
  const split = structuredClone(aaoi);
  assert.ok(split.tradingview && split.statements);
  // A declared dividend, so the history card draws rather than reading "not tagged".
  const declared = split.statements.supplementaryRows?.['dividends-per-share-declared'];
  assert.ok(declared);
  declared.annual = declared.annual.map((value, index, all) =>
    index === all.length - 1 ? 0.1 : value,
  );
  // TradingView restated to a 2-for-1 basis: twice the shares, half the latest quarter's EPS.
  split.tradingview.scalars.total_shares_outstanding_fundamental =
    (split.statements.sharesOutstanding.at(-1)?.value ?? 0) * 2;
  const eps = split.tradingview.quarterly['eps-diluted'];
  const latest = split.tradingview.quarterlyPeriods.indexOf('2026-Q2');
  assert.ok(eps && latest !== -1);
  eps[latest] = (eps[latest] ?? 0) / 2;
  const context = contextFor(split);
  assert.deepEqual(context.statistics?.guards.splitWindow, { factor: 2 });
  // The card-unavailable line in place of an empty chart (financials-overview.html, split-window).
  assert.deepEqual(buildValuationRatiosCard(split, context), {
    status: 'unavailable',
    reason: 'split-window',
    message:
      "SEC filings through Q2 '26 predate a 2-for-1 split. Ratios return with the next filing.",
  });
  assert.deepEqual(buildDividendHistoryCard(split, context), {
    status: 'unavailable',
    reason: 'split-window',
    message:
      "SEC filings through Q2 '26 predate a 2-for-1 split. Dividend history returns with the next filing.",
  });
});

test('TSM (no SEC statements): the statement cards read TradingView history, one source each', () => {
  const context = contextFor(tsm);
  const ratios = readyModel(buildValuationRatiosCard(tsm, context));
  assert.deepEqual(
    ratios.annual?.columns.map((column) => column.label),
    ['2021', '2022', '2023', '2024', '2025'],
  );
  assert.notEqual(ratios.annual?.series[0].values.at(-1), null);
  const performance = readyModel(buildPerformanceCard(tsm, context));
  assert.equal(performance.quarterly?.columns.at(-1)?.label, "Q2 '26");
  const history = readyModel(buildDividendHistoryCard(tsm, context));
  // FY2025: 2.761589 over the 2025-12-31 close 303.89 = 0.91%.
  assert.equal(round2(history.series[1].values.at(-1) ?? null), 0.91);
  assert.equal(round2(history.series[0].values.at(-1) ?? null), 2.76);
  // Debt and free cash flow only: TradingView stores cash as a current figure.
  const debt = readyModel(buildDebtCoverageCard(tsm, context));
  assert.deepEqual(
    debt.annual?.series.map((series) => series.legendLabel),
    ['Debt', 'Free cash flow'],
  );
  assert.deepEqual(buildRevenueConversionCard(tsm, context), {
    status: 'unavailable',
    reason: 'not-reported',
    message: OVERVIEW_UNAVAILABLE_COPY.revenueConversionNotReported.tradingview,
  });
  assert.deepEqual(buildFinancialPositionCard(tsm, context), {
    status: 'unavailable',
    reason: 'not-reported',
    message: OVERVIEW_UNAVAILABLE_COPY.financialPositionNotReported.tradingview,
  });
});

test('neither SEC statements nor TradingView history: every statement card says no statements', () => {
  const nothing = {
    ...tsm,
    sections: { ...tsm.sections, tradingview: 'failed' as const },
    tradingview: null,
  };
  const context = contextFor(nothing);
  const cards: OverviewCard<unknown>[] = [
    buildPerformanceCard(nothing, context),
    buildRevenueConversionCard(nothing, context),
  ];
  for (const card of cards) {
    assert.deepEqual(card, {
      status: 'unavailable',
      reason: 'no-statements',
      message: NO_STATEMENTS_COPY,
    });
  }
  assert.equal(
    buildSectionUnavailableMessage('growth-and-profitability', cards),
    NO_STATEMENTS_COPY,
  );
  // Without TradingView the statement cards of a company with no SEC statements wait for it.
  const pending = { ...tsm, sections: { ...tsm.sections, tradingview: 'pending' as const } };
  assert.deepEqual(buildPerformanceCard(pending, contextFor(pending, true)), { status: 'loading' });
});

test('loading: ratio cards wait for prices; statement-only cards do not', () => {
  const pricesPending = { ...aaoi, sections: { ...aaoi.sections, prices: 'pending' as const } };
  const context = contextFor(pricesPending, true);
  assert.deepEqual(buildValuationRatiosCard(pricesPending, context), { status: 'loading' });
  assert.equal(buildPerformanceCard(pricesPending, context).status, 'ready');
});

test('buildOverviewModel: AAOI cards, the non-payer quiet card, section lines', () => {
  const model = buildOverviewModel({
    response: aaoi,
    isPolling: false,
    isDepositaryReceipt: false,
    displaySymbol: 'AAOI',
    nowMs: FIXTURE_NOW_MS,
  });
  assert.deepEqual(readyModel(model.dividends), {
    kind: 'non-payer',
    message: 'AAOI paid no dividends in fiscal years 2013 to 2025 and has not announced one.',
  });
  for (const key of [
    'keyFacts',
    'ownership',
    'capitalStructure',
    'valuationSummary',
    'valuationRatios',
    'performance',
    'revenueConversion',
    'earningsRevenue',
    'earningsEps',
    'debtCoverage',
    'financialPosition',
  ] as const) {
    assert.equal(model[key].status, 'ready', key);
  }
  const ratios = readyModel(model.valuationRatios) as PeriodModels<CardChartModel>;
  assert.equal(round2(ratios.annual?.series[0].values.at(-1) ?? null), 4.6);

  // TradingView down: its sections show one line each; statement cards still render.
  const noTradingView = {
    ...aaoi,
    sections: { ...aaoi.sections, tradingview: 'failed' as const },
    tradingview: null,
  };
  const partial = buildOverviewModel({
    response: noTradingView,
    isPolling: false,
    isDepositaryReceipt: false,
    displaySymbol: 'AAOI',
    nowMs: FIXTURE_NOW_MS,
  });
  assert.equal(
    buildSectionUnavailableMessage('key-facts', [
      partial.keyFacts,
      partial.ownership,
      partial.capitalStructure,
    ]),
    TRADINGVIEW_UNAVAILABLE_COPY,
  );
  assert.equal(
    buildSectionUnavailableMessage('earnings', [partial.earningsRevenue, partial.earningsEps]),
    TRADINGVIEW_UNAVAILABLE_COPY,
  );
  assert.equal(partial.performance.status, 'ready');
  assert.equal(partial.valuationRatios.status, 'ready');

  // A payer: TradingView's summary beside the statements-built history.
  const tsmModel = buildOverviewModel({
    response: tsm,
    isPolling: false,
    isDepositaryReceipt: true,
    displaySymbol: 'TSM',
    nowMs: FIXTURE_NOW_MS,
  });
  const dividends = readyModel(tsmModel.dividends);
  assert.equal(dividends.kind, 'payer');
  if (dividends.kind === 'payer') {
    assert.equal(dividends.summary.status, 'ready');
    assert.equal(dividends.history.status, 'ready');
  }
});

test('MNST (2-for-1 after its Q2 10-Q, no dividend): Valuation ratios says so beside Summary', () => {
  const mnst = loadReadyFixture('mnst');
  const model = buildOverviewModel({
    response: mnst,
    isPolling: false,
    isDepositaryReceipt: false,
    displaySymbol: 'MNST',
    nowMs: FIXTURE_NOW_MS,
  });
  assert.deepEqual(model.valuationRatios, {
    status: 'unavailable',
    reason: 'split-window',
    message:
      "SEC filings through Q2 '26 predate a 2-for-1 split. Ratios return with the next filing.",
  });
  // Summary, the TradingView card beside it, renders: no section line takes the split copy.
  assert.equal(model.valuationSummary.status, 'ready');
  assert.equal(
    buildSectionUnavailableMessage('valuation', [model.valuationSummary, model.valuationRatios]),
    null,
  );
  // Performance reads no share count and keeps its chart; MNST pays no dividend.
  assert.equal(model.performance.status, 'ready');
  assert.equal(model.dividends.status === 'ready' && model.dividends.model.kind, 'non-payer');
});
