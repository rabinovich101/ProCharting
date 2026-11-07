import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import {
  buildStatementTableModel,
  listDisplayedRows,
  listPeriodModes,
  listStatementKinds,
  findTradingViewYearShift,
  formatSecPeriodDateLabel,
  readStatementTemplate,
  readTradingViewFiscalYear,
} from '../features/financials/lib/statement-view-model.ts';
import {
  buildBarPath,
  buildBoundedValueScale,
  formatScaleTick,
  layoutBarSlots,
} from '../features/financials/lib/scale.ts';
import { computeYoy, findPriorYearIndexes } from '../features/financials/lib/yoy.ts';
import type {
  FinancialsPeriodMode,
  StatementKind,
  StatementTableModel,
  StatementTableRow,
  StatementTemplate,
} from '../features/financials/types.ts';
import type { FinancialsReady } from '../types/financials.ts';

// Fixtures are FinancialsReady answers built by tests/fixtures/financials/build-financials-fixtures.mts
// from Phase 1's real normalizers over the scanner's captured SEC and TradingView bodies
// (2026-10-09). AAOI's SEC capture runs FY2014–FY2025 and 2014-Q1 onward; BRK.B's is trimmed to
// FY2024–FY2025 and 2024-Q3 onward. The YoY rules the gallery's 2015–2023 columns illustrate are
// also tested on the TradingView history (which runs from 2010) or on plain numbers.

const loadResponse = (name: string): FinancialsReady =>
  JSON.parse(
    readFileSync(new URL(`./fixtures/financials/${name}-ready.json`, import.meta.url), 'utf8'),
  ) as FinancialsReady;

const aaoi = loadResponse('aaoi');
const brk = loadResponse('brk-b');
const tsm = loadResponse('tsm');

const buildModel = (
  response: FinancialsReady,
  statement: StatementKind,
  period: FinancialsPeriodMode,
  isDepositaryReceipt = false,
  template: StatementTemplate = readStatementTemplate(response),
): StatementTableModel =>
  buildStatementTableModel({ response, statement, period, isDepositaryReceipt, template });

const findRow = (model: StatementTableModel, id: string): StatementTableRow => {
  const row = model.rows.find((candidate) => candidate.id === id);
  assert.ok(row, `no visible row ${id}`);
  return row;
};

// Figures carry U+202F before the magnitude ("455.71 M"); the expectations below spell it as a
// plain space for legibility, and one assertion pins the real character.
const legible = (text: string) => text.replaceAll('\u202f', ' ');
const cellTexts = (row: StatementTableRow) => row.cells.map((cell) => legible(cell.text));
const yoyTexts = (row: StatementTableRow) => row.cells.map((cell) => cell.yoy?.text ?? null);

test('AAOI annual income: SEC periods, filing links and the gallery figures', () => {
  const model = buildModel(aaoi, 'income', 'annual');
  assert.equal(model.source, 'sec');
  assert.equal(model.currency, 'USD');
  assert.deepEqual(model.statements, ['income', 'balance', 'cash-flow']);
  assert.deepEqual(
    model.columns.map((column) => column.id),
    [...Array.from({ length: 12 }, (_, index) => `FY${2014 + index}`), 'ttm'],
  );
  assert.deepEqual(
    model.columns
      .slice(-3)
      .map(({ id, kind, label, dateLabel }) => ({ id, kind, label, dateLabel })),
    [
      { id: 'FY2024', kind: 'period', label: '2024', dateLabel: 'Dec 2024' },
      { id: 'FY2025', kind: 'period', label: '2025', dateLabel: 'Dec 2025' },
      { id: 'ttm', kind: 'ttm', label: 'TTM', dateLabel: null },
    ],
  );
  // The FY2025 10-K, accession 0001437749-26-005875, under CIK 1158114 without its zero padding.
  assert.equal(
    model.columns.at(-2)?.filingUrl,
    'https://www.sec.gov/Archives/edgar/data/1158114/000143774926005875/0001437749-26-005875-index.htm',
  );
  assert.equal(model.columns.at(-1)?.filingUrl, null);
  assert.equal(model.unitNote, null);

  const revenue = findRow(model, 'total-revenue');
  assert.equal(revenue.cells.at(-2)?.text, '455.71\u202fM');
  assert.deepEqual(cellTexts(revenue).slice(-3), ['249.37 M', '455.71 M', '595.97 M']);
  // FY2014 is the oldest column, so it has no prior year; the TTM cell never has a YoY.
  // FY2024 against FY2023's 217.65 M: +14.57%.
  assert.equal(yoyTexts(revenue)[0], '—');
  assert.deepEqual(yoyTexts(revenue).slice(-3), ['+14.57%', '+82.75%', null]);
  assert.equal(revenue.cells.at(-2)?.yoy?.tone, 'up');
  assert.equal(revenue.cells[0].yoy?.tone, 'flat');
  const netIncomeYoy = yoyTexts(findRow(model, 'net-income'));
  assert.deepEqual(netIncomeYoy.slice(-3), ['−233.17%', '+79.53%', null]);
  // The gallery's 2019 figure (−2.15 M → −66.05 M) is in the SEC columns too.
  assert.equal(
    netIncomeYoy[model.columns.findIndex((column) => column.id === 'FY2019')],
    '−2,977.77%',
  );
  assert.deepEqual(cellTexts(findRow(model, 'pretax-income')).slice(-3), [
    '−186.73 M',
    '−46.70 M',
    '−63.16 M',
  ]);
  // The gallery prints TradingView's figures; the table prints SEC's. Gross profit FY2025 is
  // 136.91 M in the 10-K against TradingView's 136.51 M (and cost of goods sold −318.80 M
  // against −319.20 M), so its YoY is +121.54% here and +122.33% in the gallery.
  assert.deepEqual(cellTexts(findRow(model, 'gross-profit')).slice(-3), [
    '61.80 M',
    '136.91 M',
    '172.33 M',
  ]);
  // EPS is reported to the cent (−4.50, −0.64), so the YoY is +85.78% against TradingView's
  // +85.87% from unrounded EPS.
  assert.deepEqual(yoyTexts(findRow(model, 'earnings-per-share-basic')).slice(-3), [
    '−157.14%',
    '+85.78%',
    null,
  ]);
  assert.deepEqual(cellTexts(findRow(model, 'earnings-per-share-basic')).slice(-3), [
    '−4.50',
    '−0.64',
    '—',
  ]);
  // A cost row has no YoY line; a small figure keeps two decimals.
  assert.equal(findRow(model, 'cost-of-goods-sold').hasYoy, false);
  assert.deepEqual(cellTexts(findRow(model, 'taxes')).slice(-3), ['−2.00 K', '8.48 M', '6.14 M']);
});

test('rows with no value in the period mode are hidden; null is never printed as 0.00', () => {
  const model = buildModel(aaoi, 'income', 'annual');
  const ids = new Set(model.rows.map((row) => row.id));
  for (const id of [
    'equity-in-earnings',
    'non-controlling-interest',
    'after-tax-other-income',
    'discontinued-operations',
    'dilution-adjustment',
    'preferred-dividends',
  ]) {
    assert.equal(ids.has(id), false, `${id} has no AAOI value and must be hidden`);
  }
  // A reported zero is a figure and stays.
  assert.deepEqual(
    cellTexts(findRow(model, 'other-operating-expenses')),
    model.columns.map(() => '0.00'),
  );
});

test('nesting: depth from the parent chain, chevrons only for visible children', () => {
  const model = buildModel(aaoi, 'income', 'annual');
  const cogs = findRow(model, 'cost-of-goods-sold');
  assert.equal(cogs.depth, 0);
  assert.equal(cogs.hasChildren, true);
  const depreciation = findRow(model, 'cost-of-goods-sold-depreciation-amortization');
  assert.equal(depreciation.parentId, 'cost-of-goods-sold');
  assert.equal(depreciation.depth, 1);
  // The document has no tax breakdown rows, so Taxes has no chevron in either mode.
  assert.equal(findRow(model, 'taxes').hasChildren, false);

  const balance = buildModel(aaoi, 'balance', 'annual');
  assert.equal(findRow(balance, 'cash-and-short-term-investments').depth, 2);

  // Children with no value do not earn their parent a chevron.
  const withoutBreakdown = structuredClone(aaoi);
  for (const row of withoutBreakdown.statements!.statements.income) {
    if (row.parentId === 'non-operating-income') {
      row.annual = row.annual.map(() => null);
    }
  }
  const trimmed = buildModel(withoutBreakdown, 'income', 'annual');
  assert.equal(findRow(trimmed, 'non-operating-income').hasChildren, false);
  assert.equal(
    trimmed.rows.some((row) => row.parentId === 'non-operating-income'),
    false,
  );

  // A child whose parent has no value hangs from the nearest visible ancestor instead.
  const orphaned = structuredClone(aaoi);
  const totalCurrentAssets = orphaned.statements!.statements.balance.find(
    (row) => row.id === 'total-current-assets',
  )!;
  totalCurrentAssets.annual = totalCurrentAssets.annual.map(() => null);
  const reparented = buildModel(orphaned, 'balance', 'annual');
  const cash = findRow(reparented, 'cash-and-short-term-investments');
  assert.equal(cash.parentId, 'total-assets');
  assert.equal(cash.depth, 1);
});

test('TTM: income and cash flow have it, the balance sheet does not', () => {
  const lastId = (model: StatementTableModel) => model.columns.at(-1)?.id;
  assert.equal(lastId(buildModel(aaoi, 'income', 'annual')), 'ttm');
  assert.equal(lastId(buildModel(aaoi, 'cash-flow', 'annual')), 'ttm');
  assert.equal(lastId(buildModel(aaoi, 'income', 'quarterly')), 'ttm');
  const balance = buildModel(aaoi, 'balance', 'annual');
  assert.equal(lastId(balance), 'FY2025');
  assert.deepEqual(cellTexts(findRow(balance, 'total-assets')).slice(-2), ['547.03 M', '1.17 B']);
  // The gallery's 2019 0.00% (466.84 M → 466.82 M) is in the SEC columns too.
  assert.deepEqual(yoyTexts(findRow(balance, 'total-assets')).slice(4, 6), ['+3.07%', '0.00%']);
  assert.deepEqual(yoyTexts(findRow(balance, 'total-assets')).slice(-2), ['+40.56%', '+113.59%']);
});

test('chart series: fixed series colour per row, dropped with their hidden row', () => {
  const income = buildModel(aaoi, 'income', 'annual');
  assert.deepEqual(
    income.chartSeries.map(({ rowId, colorVar }) => [rowId, colorVar]),
    [
      ['total-revenue', '--viz-series-1'],
      ['gross-profit', '--viz-series-2'],
      ['operating-income', '--viz-series-3'],
      ['pretax-income', '--viz-series-4'],
      ['net-income', '--viz-series-5'],
    ],
  );
  assert.deepEqual(
    income.chartColumns,
    Array.from({ length: 12 }, (_, index) => `FY${2014 + index}`),
  );
  assert.deepEqual(income.chartSeries[0].values.slice(-2), [249365000, 455715000]);
  assert.equal(findRow(income, 'net-income').chartSeries, 4);
  assert.equal(findRow(income, 'ebitda').chartSeries, null);

  const balance = buildModel(aaoi, 'balance', 'annual');
  assert.deepEqual(
    balance.chartSeries.map(({ rowId }) => rowId),
    ['total-assets', 'total-liabilities'],
  );
  assert.equal(findRow(balance, 'total-equity').hasYoy, true);
  assert.equal(findRow(balance, 'total-equity').chartSeries, null);

  const withoutGrossProfit = structuredClone(aaoi);
  const grossProfit = withoutGrossProfit.statements!.statements.income.find(
    (row) => row.id === 'gross-profit',
  )!;
  grossProfit.annual = grossProfit.annual.map(() => null);
  const trimmed = buildModel(withoutGrossProfit, 'income', 'annual');
  assert.deepEqual(
    trimmed.chartSeries.map(({ rowId, colorVar }) => [rowId, colorVar]),
    [
      ['total-revenue', '--viz-series-1'],
      ['operating-income', '--viz-series-3'],
      ['pretax-income', '--viz-series-4'],
      ['net-income', '--viz-series-5'],
    ],
  );
  assert.equal(findRow(trimmed, 'operating-income').chartSeries, 1);
});

test('before-charted is computed on the rows on screen, after hiding and collapsing', () => {
  const model = buildModel(aaoi, 'income', 'annual');
  const beforeCharted = (expanded: string[]) =>
    listDisplayedRows(model.rows, new Set(expanded))
      .filter((entry) => entry.isBeforeCharted)
      .map((entry) => entry.row.id);
  // Discontinued operations is hidden, so the row over Net income is the one above it.
  assert.deepEqual(beforeCharted([]), [
    'cost-of-goods-sold',
    'operating-expenses',
    'non-operating-income',
    'net-income-before-discontinued-operations',
  ]);
  const expanded = listDisplayedRows(model.rows, new Set(['cost-of-goods-sold']));
  assert.deepEqual(beforeCharted(['cost-of-goods-sold']).slice(0, 2), [
    'other-cost-of-goods-sold',
    'operating-expenses',
  ]);
  assert.equal(expanded.find((entry) => entry.row.id === 'cost-of-goods-sold')?.isExpanded, true);
  // Collapsed parents hide their children; an expanded child under a collapsed parent stays hidden.
  const collapsedIds = listDisplayedRows(model.rows, new Set()).map((entry) => entry.row.id);
  assert.equal(collapsedIds.includes('other-cost-of-goods-sold'), false);
  const balance = buildModel(aaoi, 'balance', 'annual');
  const onlyChild = listDisplayedRows(balance.rows, new Set(['total-current-assets'])).map(
    (entry) => entry.row.id,
  );
  assert.equal(onlyChild.includes('total-current-assets'), false);
});

test('quarterly: "Q3 \'25" labels and YoY against the same fiscal quarter a year earlier', () => {
  const model = buildModel(aaoi, 'income', 'quarterly');
  const quarterLabels = Array.from(
    { length: 50 },
    (_, index) => `Q${(index % 4) + 1} '${String(14 + Math.floor(index / 4))}`,
  );
  assert.deepEqual(
    model.columns.map((column) => column.label),
    [...quarterLabels, 'TTM'],
  );
  assert.equal(model.columns.at(-5)?.dateLabel, 'Sep 2025');
  const revenue = findRow(model, 'total-revenue');
  // TradingView's quarterly frame prints +82.08% for Q3 '25 and +86.42% for Q2 '26.
  assert.deepEqual(yoyTexts(revenue).slice(-5), ['+82.08%', '+33.91%', '+51.36%', '+86.42%', null]);
  // Q3 '24 against Q3 '23's 62.55 M; Q1 '25 against Q1 '24's 40.67 M.
  assert.deepEqual(yoyTexts(revenue).slice(-9, -5), ['+4.16%', '+65.87%', '+145.52%', '+137.93%']);
  // The four 2014 quarters have no quarter a year earlier.
  assert.deepEqual(yoyTexts(revenue).slice(0, 4), ['—', '—', '—', '—']);
  assert.notEqual(yoyTexts(revenue)[4], '—');

  // A missing quarter: index − 4 would compare Q1 '26 with Q4 '24. The fiscal key finds no Q1 '25
  // and prints "—", and Q2 '26 still compares with Q2 '25.
  const withGap = structuredClone(aaoi);
  const statements = withGap.statements!;
  const gapIndex = statements.periods.quarterly.findIndex((entry) => entry.id === '2025-Q1');
  statements.periods.quarterly.splice(gapIndex, 1);
  for (const row of statements.statements.income) {
    row.quarterly.splice(gapIndex, 1);
    row.quarterlyDerivation.splice(gapIndex, 1);
  }
  const gapped = findRow(buildModel(withGap, 'income', 'quarterly'), 'total-revenue');
  assert.deepEqual(yoyTexts(gapped).slice(-8), [
    '+4.16%',
    '+65.87%',
    '+137.93%',
    '+82.08%',
    '+33.91%',
    '—',
    '+86.42%',
    null,
  ]);
});

test('YoY rules: negative to positive, zero base, unsigned 0.00%, positive to negative', () => {
  assert.deepEqual(computeYoy(5, -3), { text: '—', tone: 'flat' });
  assert.deepEqual(computeYoy(5, 0), { text: '—', tone: 'flat' });
  assert.deepEqual(computeYoy(null, 5), { text: '—', tone: 'flat' });
  assert.deepEqual(computeYoy(5, null), { text: '—', tone: 'flat' });
  assert.deepEqual(computeYoy(-9.78, 84.53), { text: '−111.57%', tone: 'down' });
  assert.deepEqual(computeYoy(-56.04, -66.4), { text: '+15.60%', tone: 'up' });

  // The gallery's long-history figures, from AAOI's TradingView history (2010 onward):
  // net income 2018 −2.146 M → 2019 −66.049 M, total assets 466.840 M → 466.825 M.
  const history = aaoi.tradingview!;
  const yearIndex = (year: number) => history.annualPeriods.indexOf(year);
  const netIncome = history.annual['net-income']!;
  assert.deepEqual(computeYoy(netIncome[yearIndex(2019)], netIncome[yearIndex(2018)]), {
    text: '−2,977.77%',
    tone: 'down',
  });
  const totalAssets = history.annual['total-assets']!;
  assert.deepEqual(computeYoy(totalAssets[yearIndex(2019)], totalAssets[yearIndex(2018)]), {
    text: '0.00%',
    tone: 'flat',
  });
  // Cash flow 2016: from operating −15.21 M to +57.10 M prints "—".
  assert.deepEqual(computeYoy(57.1e6, -15.21e6), { text: '—', tone: 'flat' });

  assert.deepEqual(
    findPriorYearIndexes([
      { fiscalYear: 2024, fiscalPeriod: 'Q3' },
      { fiscalYear: 2025, fiscalPeriod: 'Q2' },
      { fiscalYear: 2025, fiscalPeriod: 'Q3' },
      null,
    ]),
    [null, null, 0, null],
  );
});

test('multi-class issuer: per-share rows from TradingView, joined by fiscal year, badged', () => {
  const model = buildModel(brk, 'income', 'annual');
  assert.equal(model.source, 'sec');
  assert.deepEqual(
    model.columns.map((column) => column.id),
    ['FY2024', 'FY2025', 'ttm'],
  );
  const basic = findRow(model, 'earnings-per-share-basic');
  const diluted = findRow(model, 'earnings-per-share-diluted');
  // TradingView's BRK.B history starts in 2006: a positional join would print 2006's 4.76.
  assert.deepEqual(cellTexts(basic), ['41.27', '31.04', '39.77']);
  assert.deepEqual(cellTexts(diluted), ['41.27', '31.04', '—']);
  assert.deepEqual(yoyTexts(basic), ['—', '−24.78%', null]);
  assert.equal(basic.badgeSource, 'tradingview');
  assert.equal(diluted.badgeSource, 'tradingview');
  const netIncome = findRow(model, 'net-income');
  assert.equal(netIncome.badgeSource, null);
  assert.deepEqual(cellTexts(netIncome), ['89.00 B', '66.97 B', '85.77 B']);
  // The SEC document leaves the class-specific share counts empty, so they stay hidden.
  const ids = model.rows.map((row) => row.id);
  assert.equal(ids.includes('average-basic-shares-outstanding'), false);
  assert.equal(ids.includes('diluted-shares-outstanding'), false);

  // Quarterly: diluted EPS joins by the "2025-Q3" label; TradingView publishes no quarterly basic
  // EPS, so that row has no value in any quarter and is hidden.
  const quarterly = buildModel(brk, 'income', 'quarterly');
  assert.equal(
    quarterly.rows.some((row) => row.id === 'earnings-per-share-basic'),
    false,
  );
  const quarterlyDiluted = findRow(quarterly, 'earnings-per-share-diluted');
  assert.equal(quarterly.columns[9].id, '2026-Q2');
  assert.equal(quarterlyDiluted.cells[9].text, '11.91');
  assert.equal(quarterlyDiluted.cells[0].text, '5.88');
  assert.equal(quarterlyDiluted.badgeSource, 'tradingview');

  // The same rows of a single-class filer are SEC's and carry no badge.
  assert.equal(
    findRow(buildModel(aaoi, 'income', 'annual'), 'earnings-per-share-basic').badgeSource,
    null,
  );
});

test('TradingView-sourced ADR: nine headline rows, static dated periods, the per-ADR note', () => {
  assert.deepEqual(listStatementKinds(tsm), ['income']);
  assert.deepEqual(listStatementKinds(aaoi), ['income', 'balance', 'cash-flow']);
  const model = buildModel(tsm, 'income', 'annual', true);
  assert.equal(model.source, 'tradingview');
  assert.deepEqual(model.statements, ['income']);
  assert.equal(model.unitNote, 'USD · per ADR');
  assert.deepEqual(model.chartSeries, []);
  assert.deepEqual(
    model.rows.map((row) => [row.id, row.label, row.hasYoy]),
    [
      ['total-revenue', 'Total revenue', true],
      ['gross-profit', 'Gross profit', true],
      ['net-income', 'Net income', true],
      ['ebitda', 'EBITDA', true],
      ['eps-diluted', 'Diluted earnings per share (diluted EPS)', true],
      ['free-cash-flow', 'Free cash flow', true],
      ['capital-expenditures', 'Capital expenditures', false],
      ['total-assets', 'Total assets', true],
      ['total-debt', 'Total debt', false],
    ],
  );
  assert.ok(
    model.rows.every((row) => row.depth === 0 && !row.hasChildren && row.badgeSource === null),
  );
  // Static names (no filing) over the month-anchored period ends; TTM has no date line.
  assert.deepEqual(
    model.columns.slice(-3).map(({ id, label, dateLabel }) => [id, label, dateLabel]),
    [
      ['FY2024', '2024', 'Dec 2024'],
      ['FY2025', '2025', 'Dec 2025'],
      ['ttm', 'TTM', null],
    ],
  );
  assert.equal(model.columns[0]?.dateLabel, 'Dec 2006');
  assert.ok(model.columns.every((column) => column.filingUrl === null));

  const ttm = (id: string) => {
    const cell = findRow(model, id).cells.at(-1);
    return cell && { ...cell, text: legible(cell.text) };
  };
  // TTM from TradingView's scalars where one exists; balance rows and the rest print "—".
  assert.equal(ttm('total-revenue')?.text, '142.82 B');
  assert.equal(ttm('net-income')?.text, '71.86 B');
  assert.equal(ttm('eps-diluted')?.text, '—');
  assert.equal(ttm('ebitda')?.text, '—');
  assert.equal(ttm('total-assets')?.text, '—');
  assert.equal(ttm('total-debt')?.text, '—');
  assert.equal(ttm('total-revenue')?.yoy, null);
  // CapEx is an outflow.
  assert.equal(
    legible(findRow(model, 'capital-expenditures').cells.at(-2)?.text ?? ''),
    '−41.16 B',
  );
  assert.deepEqual(findRow(model, 'eps-diluted').cells.at(-2)?.yoy, {
    text: '+50.89%',
    tone: 'up',
  });

  // One table whatever the statement asked for; no note when the listing is not a receipt.
  assert.deepEqual(buildModel(tsm, 'balance', 'annual', true).rows, model.rows);
  assert.equal(buildModel(tsm, 'income', 'annual', false).unitNote, null);

  const quarterly = buildModel(tsm, 'income', 'quarterly', true);
  assert.deepEqual(
    quarterly.columns.slice(-3).map(({ id, label, dateLabel }) => [id, label, dateLabel]),
    [
      ['2026-Q1', "Q1 '26", 'Mar 2026'],
      ['2026-Q2', "Q2 '26", 'Jun 2026'],
      ['ttm', 'TTM', null],
    ],
  );
  assert.equal(quarterly.columns[0]?.dateLabel, 'Sep 2018');
  const revenue = findRow(quarterly, 'total-revenue');
  const q2Index = quarterly.columns.findIndex((column) => column.id === '2026-Q2');
  const priorIndex = quarterly.columns.findIndex((column) => column.id === '2025-Q2');
  const expected = computeYoy(revenue.cells[q2Index].value, revenue.cells[priorIndex].value);
  assert.deepEqual(revenue.cells[q2Index].yoy, expected);
  assert.notEqual(expected.text, '—');
});

test('TradingView periods without the period-end scalars keep their names and no date line', () => {
  assert.ok(tsm.tradingview);
  const {
    fiscal_period_end_fy: _yearEnd,
    fiscal_period_end_fq: _quarterEnd,
    ...scalars
  } = tsm.tradingview.scalars;
  const unanchored: FinancialsReady = { ...tsm, tradingview: { ...tsm.tradingview, scalars } };
  for (const period of ['annual', 'quarterly'] as const) {
    const model = buildModel(unanchored, 'income', period, true);
    assert.ok(model.columns.length > 1);
    assert.ok(model.columns.every((column) => column.dateLabel === null));
    assert.deepEqual(
      model.columns.map((column) => column.label),
      buildModel(tsm, 'income', period, true).columns.map((column) => column.label),
    );
  }
});

test('value axis: the four statement specimens, from the real AAOI chart series', () => {
  // Over every column the chart holds (FY2014–FY2025, 2014-Q1 onward), as TradingView draws it.
  const ticksOf = (statement: StatementKind, period: FinancialsPeriodMode) => {
    const model = buildModel(aaoi, statement, period);
    return buildBoundedValueScale(model.chartSeries.flatMap((series) => series.values)).ticks.map(
      (tick) => legible(formatScaleTick(tick)),
    );
  };
  // income 455.71 M / −186.73 M; quarterly 191.92 M / −119.69 M; total assets 1.17 B;
  // financing 527.94 M against investing −210.60 M. The same extremes as the gallery's pages.
  assert.deepEqual(ticksOf('income', 'annual'), [
    '600.00 M',
    '400.00 M',
    '200.00 M',
    '0.00',
    '−200.00 M',
  ]);
  assert.deepEqual(ticksOf('income', 'quarterly'), [
    '200.00 M',
    '100.00 M',
    '0.00',
    '−100.00 M',
    '−200.00 M',
  ]);
  assert.deepEqual(ticksOf('balance', 'annual'), [
    '1.20 B',
    '900.00 M',
    '600.00 M',
    '300.00 M',
    '0.00',
  ]);
  assert.deepEqual(ticksOf('cash-flow', 'annual'), [
    '660.00 M',
    '440.00 M',
    '220.00 M',
    '0.00',
    '−220.00 M',
  ]);
});

test('value axis edge cases', () => {
  // 30 over four bands is 7.5, which rounds to the whole 8.
  const negative = buildBoundedValueScale([-30, -10, null]);
  assert.deepEqual(negative.ticks, [0, -8, -16, -24, -32]);
  assert.equal(negative.zeroIndex, 0);
  const empty = buildBoundedValueScale([null, undefined]);
  assert.deepEqual(empty.ticks, [4, 3, 2, 1, 0]);
  assert.equal(empty.zeroIndex, 4);
  assert.ok(Object.is(buildBoundedValueScale([5, -5]).ticks[2], 0));
});

test('bar slots: one formula for the 5-, 3- and 2-series specimens', () => {
  const rounded = (slots: { x: number; width: number }[]) =>
    slots.map(({ x, width }) => [Number(x.toFixed(2)), Number(width.toFixed(2))]);
  // Income: plot 1336.9, 7 columns. Bars at +26.00, +54.60 … 24.60 wide.
  assert.deepEqual(rounded(layoutBarSlots(1336.9 / 7, 5)), [
    [26, 24.6],
    [54.6, 24.6],
    [83.19, 24.6],
    [111.79, 24.6],
    [140.39, 24.6],
  ]);
  // Cash flow: same plot, slot / 22 a side: 43.33 bars at +26.17, +73.83, +121.49.
  assert.deepEqual(rounded(layoutBarSlots(1336.9 / 7, 3)), [
    [26.17, 43.33],
    [73.83, 43.33],
    [121.49, 43.33],
  ]);
  // Balance: plot 1344, 65.45 bars in 72 slots at +27.27 and +99.27.
  assert.deepEqual(rounded(layoutBarSlots(1344 / 7, 2)), [
    [27.27, 65.45],
    [99.27, 65.45],
  ]);
  // Wide columns: bars stop at 80, abut and centre.
  assert.deepEqual(rounded(layoutBarSlots(400, 2)), [
    [120, 80],
    [200, 80],
  ]);
});

test('bar outlines: the gallery paths, from the zero value row with 2px far corners', () => {
  const numbersOf = (path: string | null) =>
    (path ?? '').match(/-?\d+(\.\d+)?/g)?.map(Number) ?? [];
  const assertSamePath = (actual: string | null, expected: string) => {
    const actualNumbers = numbersOf(actual);
    const expectedNumbers = numbersOf(expected);
    assert.equal(actualNumbers.length, expectedNumbers.length, `${actual} vs ${expected}`);
    actualNumbers.forEach((value, index) =>
      assert.ok(Math.abs(value - expectedNumbers[index]) <= 0.011, `${actual} vs ${expected}`),
    );
  };
  // Income, annual: plot 1336.9, zero on the 4th value row (104.75), 200 M per 32.25px band; 2025
  // is the 7th column. Revenue 455.715 M and pretax income −46.70 M from the AAOI 10-K; both start
  // on the zero row, as TradingView's (its 2025 revenue bar tops out at 31.28).
  const pitch = 1336.9 / 7;
  const slots = layoutBarSlots(pitch, 5);
  const toY = (value: number) => 104.75 - (value * 32.25) / 200e6;
  assertSamePath(
    buildBarPath(6 * pitch + slots[0].x, slots[0].width, 104.75, toY(455715000)),
    'M1171.91 104.75V33.27Q1171.91 31.27 1173.91 31.27H1194.51Q1196.51 31.27 1196.51 33.27V104.75Z',
  );
  assertSamePath(
    buildBarPath(6 * pitch + slots[3].x, slots[3].width, 104.75, toY(-46704000)),
    'M1257.71 104.75V110.28Q1257.71 112.28 1259.71 112.28H1280.30Q1282.30 112.28 1282.30 110.28V104.75Z',
  );
  // Quarterly Q4 '24 operating income −6.47 M on a 100 M step: a 2.09px bar rounds by 2.
  assertSamePath(
    buildBarPath(slots[2].x, slots[2].width, 72.5, 72.5 + (6.47e6 * 32.25) / 100e6),
    'M83.19 72.50V72.59Q83.19 74.59 85.19 74.59H105.79Q107.79 74.59 107.79 72.59V72.50Z',
  );
  // Cash flow 2019 operating −1.75 M on a 220 M step is 0.26px: TradingView's 1px, its lower edge
  // on the value. An exact 0 stands 1px on the zero row.
  assertSamePath(
    buildBarPath(26, 43.66, 104.75, 104.75 + (1.75e6 * 32.25) / 220e6),
    'M26 104.01V104.01Q26 105.01 27 105.01H68.66Q69.66 105.01 69.66 104.01V104.01Z',
  );
  assertSamePath(
    buildBarPath(26, 43.66, 104.75, 104.75),
    'M26 104.75V104.75Q26 103.75 27 103.75H68.66Q69.66 103.75 69.66 104.75V104.75Z',
  );
});

test('period modes: a filer with quarters and no fiscal year yet has Quarterly only', () => {
  assert.deepEqual(listPeriodModes(aaoi), ['annual', 'quarterly']);
  assert.deepEqual(listPeriodModes(tsm), ['annual', 'quarterly']);
  const quartersOnly = structuredClone(aaoi);
  const statements = quartersOnly.statements!;
  statements.periods.annual = [];
  for (const kind of ['income', 'balance', 'cash-flow'] as const) {
    for (const row of statements.statements[kind]) row.annual = [];
  }
  assert.deepEqual(listPeriodModes(quartersOnly), ['quarterly']);
  // Annual would be an empty table: every row has no value there.
  assert.deepEqual(buildModel(quartersOnly, 'income', 'annual').rows, []);
  assert.ok(buildModel(quartersOnly, 'income', 'quarterly').rows.length > 0);
});

test("a multi-class issuer's TradingView rows join SEC periods across TradingView's fiscal-year labels", () => {
  // TradingView labels a fiscal year ending January-May as the previous calendar year; SEC labels
  // it by the year it ends in (less 7 days). Stored documents, 2026-10-10: NVDA's year to
  // 2026-01-25 is SEC FY2026 and TradingView 2025, both with revenue 215.938B.
  const withYearEnd = (end: string, fiscalYear: number) => {
    const document = structuredClone(loadResponse('brk-b').statements!);
    const last = document.periods.annual.at(-1)!;
    document.periods.annual = [{ ...last, id: `FY${fiscalYear}`, fiscalYear, end }];
    return document;
  };
  assert.equal(findTradingViewYearShift(withYearEnd('2026-01-25', 2026)), 1); // NVDA
  assert.equal(findTradingViewYearShift(withYearEnd('2026-04-30', 2026)), 1); // BF.B
  assert.equal(findTradingViewYearShift(withYearEnd('2025-09-27', 2025)), 0); // AAPL
  assert.equal(findTradingViewYearShift(withYearEnd('2025-12-31', 2025)), 0); // BRK.B
  // A 52/53-week year ending 3 January belongs to the year before on both sides.
  assert.equal(findTradingViewYearShift(withYearEnd('2026-01-03', 2025)), 0);

  // End to end: an April year end reads TradingView's year one lower for the same SEC column.
  const response = loadResponse('brk-b');
  const statements = withYearEnd('2026-04-30', 2026);
  const tradingview = structuredClone(response.tradingview!);
  tradingview.annualPeriods = [2024, 2025];
  tradingview.annual = { 'eps-diluted': [1.5, 2.5], 'eps-basic': [1.6, 2.6] };
  const model = buildStatementTableModel({
    response: { ...response, statements, tradingview },
    statement: 'income',
    period: 'annual',
    isDepositaryReceipt: false,
    template: 'industrial',
  });
  const diluted = model.rows.find((row) => row.id === 'earnings-per-share-diluted')!;
  assert.equal(diluted.cells[0]!.value, 2.5);
  assert.equal(diluted.badgeSource, 'tradingview');
});

test("SEC periods carry TradingView's year labels: a year from its end, a quarter by the shift", () => {
  // TradingView's Statements, live 2026-11-07: each label over its date line.
  assert.equal(readTradingViewFiscalYear('2026-01-25'), 2025); // NVDA: "2025" over Jan 2026
  assert.equal(readTradingViewFiscalYear('2026-01-03'), 2025); // Snap-on: "2025" over Dec 2025
  assert.equal(readTradingViewFiscalYear('2026-04-24'), 2025); // Medtronic: over Apr 2026
  assert.equal(readTradingViewFiscalYear('2026-05-31'), 2025); // Oracle: over May 2026
  assert.equal(readTradingViewFiscalYear('2024-06-01'), 2023); // Cal-Maine: "2023" over May 2024
  assert.equal(readTradingViewFiscalYear('2024-06-08'), 2024);
  assert.equal(readTradingViewFiscalYear('2025-12-31'), 2025);
  assert.equal(readTradingViewFiscalYear('2025'), null);
  // A newest year filed under May reads one year behind SEC's FY2024, as Cal-Maine's.
  const calMaine = structuredClone(loadResponse('brk-b').statements!);
  const last = calMaine.periods.annual.at(-1)!;
  calMaine.periods.annual = [{ ...last, id: 'FY2024', fiscalYear: 2024, end: '2024-06-01' }];
  assert.equal(findTradingViewYearShift(calMaine), 1);

  // NVDA, as TradingView's Statements: Annual ends 2023, 2024, 2025 (SEC's FY2024 to FY2026) and
  // Quarterly Q1 '26, Q2 '26 (SEC's 2027-Q1 and 2027-Q2). Ids stay SEC's.
  const nvda = loadResponse('nvda');
  const lastPeriods = (model: StatementTableModel) =>
    model.columns.filter((column) => column.kind === 'period').slice(-3);
  const annual = lastPeriods(buildModel(nvda, 'income', 'annual'));
  assert.deepEqual(
    annual.map((column) => [column.id, column.label, column.dateLabel]),
    [
      ['FY2024', '2023', 'Jan 2024'],
      ['FY2025', '2024', 'Jan 2025'],
      ['FY2026', '2025', 'Jan 2026'],
    ],
  );
  const quarterly = lastPeriods(buildModel(nvda, 'income', 'quarterly'));
  assert.deepEqual(
    quarterly.map((column) => [column.id, column.label, column.dateLabel]),
    [
      ['2026-Q4', "Q4 '25", 'Jan 2026'],
      ['2027-Q1', "Q1 '26", 'Apr 2026'],
      ['2027-Q2', "Q2 '26", 'Jul 2026'],
    ],
  );
  // A December filer keeps SEC's numbering.
  const ko = lastPeriods(buildModel(loadResponse('ko'), 'income', 'annual'));
  assert.deepEqual(
    ko.map((column) => [column.id, column.label]),
    [
      ['FY2023', '2023'],
      ['FY2024', '2024'],
      ['FY2025', '2025'],
    ],
  );
});

test('An SEC date line is the month TradingView files the period under', () => {
  // TradingView's Statements and Statistics, live 2026-11-07: an end on a month's day 1-7 is
  // dated by the month before.
  assert.equal(formatSecPeriodDateLabel('2021-05-02'), 'Apr 2021'); // NVDA's Q1 '21
  assert.equal(formatSecPeriodDateLabel('2026-01-03'), 'Dec 2025'); // Snap-on's 2025
  assert.equal(formatSecPeriodDateLabel('2024-06-01'), 'May 2024'); // Cal-Maine's 2023
  assert.equal(formatSecPeriodDateLabel('2026-01-25'), 'Jan 2026'); // NVDA's 2025
  assert.equal(formatSecPeriodDateLabel('2024-06-08'), 'Jun 2024');
  assert.equal(formatSecPeriodDateLabel('2025'), null);
  const dateLines = (name: string, ids: string[]) => {
    const model = buildModel(loadResponse(name), 'income', 'quarterly');
    return ids.map((id) => {
      const column = model.columns.find((candidate) => candidate.id === id)!;
      return [id, column.label, column.dateLabel];
    });
  };
  assert.deepEqual(dateLines('nvda', ['2022-Q1', '2022-Q2', '2022-Q3', '2023-Q1']), [
    ['2022-Q1', "Q1 '21", 'Apr 2021'],
    ['2022-Q2', "Q2 '21", 'Jul 2021'],
    ['2022-Q3', "Q3 '21", 'Oct 2021'],
    ['2023-Q1', "Q1 '22", 'Apr 2022'],
  ]);
  assert.deepEqual(dateLines('ko', ['2021-Q3', '2026-Q1']), [
    ['2021-Q3', "Q3 '21", 'Sep 2021'],
    ['2026-Q1', "Q1 '26", 'Mar 2026'],
  ]);
  assert.deepEqual(dateLines('aapl', ['2023-Q2', '2023-Q3']), [
    ['2023-Q2', "Q2 '23", 'Mar 2023'],
    ['2023-Q3', "Q3 '23", 'Jun 2023'],
  ]);
});

// ---------------------------------------------------------------------------------------------
// TradingView's banking template (JPM)
// ---------------------------------------------------------------------------------------------

const jpm = loadResponse('jpm');

test("the template is TradingView's report_type: banking for JPM, industrial otherwise", () => {
  assert.equal(jpm.quote?.layout?.reportType, 'banking');
  assert.equal(readStatementTemplate(jpm), 'banking');
  assert.equal(readStatementTemplate(aaoi), 'industrial');
  assert.equal(readStatementTemplate(brk), 'industrial');
  const withReportType = (reportType: string | null): FinancialsReady => {
    const quote = structuredClone(jpm.quote!);
    quote.layout = { ...quote.layout!, reportType } as typeof quote.layout;
    return { ...jpm, quote };
  };
  // SCHW is 'other' and PGR 'insurance': this product has only the banking template.
  for (const reportType of ['other', 'insurance', 'industrial', null]) {
    assert.equal(
      readStatementTemplate(withReportType(reportType)),
      'industrial',
      String(reportType),
    );
  }
  // The quote not ready, failed, or stored before its revision 3: industrial until it arrives.
  assert.equal(
    readStatementTemplate({ ...jpm, sections: { ...jpm.sections, quote: 'pending' } }),
    'industrial',
  );
  assert.equal(
    readStatementTemplate({ ...jpm, sections: { ...jpm.sections, quote: 'failed' } }),
    'industrial',
  );
  const { layout: _layout, ...withoutLayout } = jpm.quote!;
  assert.equal(
    readStatementTemplate({ ...jpm, quote: { ...withoutLayout, contentRevision: 2 } }),
    'industrial',
  );
});

test('JPM banking income: TradingView rows, the five-series chart and two YoY lines', () => {
  const model = buildModel(jpm, 'income', 'annual');
  assert.equal(model.source, 'sec');
  // 32 of TradingView's 50 rows have SEC figures; the others are hidden as rows with no value.
  assert.deepEqual(
    model.rows.map((row) => `${'  '.repeat(row.depth)}${row.label}`),
    [
      'Net revenue',
      'Net interest income',
      '  Interest income',
      '    Interest Income - loans',
      '    Other interest income',
      '  Interest expense',
      '    Interest expense - deposits',
      '    Interest expense - interbank funds',
      '    Other interest expense',
      'Non-interest income',
      '  Trading account income',
      'Provision for credit losses',
      'Net revenue after provisions',
      'Non-interest expense',
      '  Labor & related expense',
      '  Depreciation and amortization',
      '  Other operating expenses',
      'Net operating profit',
      'Non-operating income (expense)',
      'Pretax income',
      'Income tax expense',
      'Net income from continuing operations',
      'After tax other income/expense',
      'Net income',
      'Total revenue',
      'Dilution adjustment',
      'Preferred dividends',
      'Diluted net income available to common stockholders',
      'Basic EPS',
      'Diluted EPS',
      'Average basic shares outstanding',
      'Diluted shares outstanding',
    ],
  );
  assert.deepEqual(
    model.chartSeries.map((series) => [series.label, series.colorVar]),
    [
      ['Net revenue', '--viz-series-1'],
      ['Net revenue after provisions', '--viz-series-2'],
      ['Net operating profit', '--viz-series-3'],
      ['Pretax income', '--viz-series-4'],
      ['Net income', '--viz-series-5'],
    ],
  );
  assert.deepEqual(
    model.rows.filter((row) => row.hasYoy).map((row) => row.label),
    ['Net revenue', 'Net income'],
  );
  // FY2024, FY2025 and TTM. TradingView: 177.33 B and 181.17 B (FactSet's net revenue), 92.58 B and
  // 95.44 B, −10.68 B and −14.21 B.
  assert.deepEqual(cellTexts(findRow(model, 'bank-net-revenue')), [
    '177.56 B',
    '182.45 B',
    '199.41 B',
  ]);
  assert.deepEqual(cellTexts(findRow(model, 'bank-net-interest-income')).slice(0, 2), [
    '92.58 B',
    '95.44 B',
  ]);
  assert.deepEqual(cellTexts(findRow(model, 'bank-provision')).slice(0, 2), [
    '−10.68 B',
    '−14.21 B',
  ]);
  assert.deepEqual(cellTexts(findRow(model, 'bank-preferred-dividends')).slice(0, 2), [
    '1.26 B',
    '1.10 B',
  ]);
  assert.equal(yoyTexts(findRow(model, 'bank-net-revenue'))[1], '+2.75%');
  // The participating securities come out of Net income, as on TradingView: −344 M and −268 M,
  // then 58.13 B and 56.78 B with its −2.32%.
  assert.deepEqual(cellTexts(findRow(model, 'bank-after-tax-other-income')).slice(0, 2), [
    '−344.00 M',
    '−268.00 M',
  ]);
  assert.deepEqual(cellTexts(findRow(model, 'bank-net-income')).slice(0, 2), [
    '58.13 B',
    '56.78 B',
  ]);
  assert.equal(yoyTexts(findRow(model, 'bank-net-income'))[1], '−2.32%');
});

test('JPM banking balance sheet and cash flow: their charted and YoY rows', () => {
  const balance = buildModel(jpm, 'balance', 'annual');
  assert.deepEqual(
    balance.chartSeries.map((series) => series.label),
    ['Total assets', 'Total liabilities'],
  );
  assert.deepEqual(
    balance.rows.filter((row) => row.hasYoy).map((row) => row.label),
    ['Total assets', 'Total liabilities', 'Total liabilities & equity'],
  );
  assert.deepEqual(cellTexts(findRow(balance, 'bank-total-deposits')), ['2.41 T', '2.56 T']);
  // The year's write-offs, TradingView's 10.52 B and 12.04 B, in Annual only; TradingView's
  // Quarterly balance sheet has neither them nor Interbank placements & reverse repos.
  assert.deepEqual(cellTexts(findRow(balance, 'bank-loan-losses')), ['10.52 B', '12.04 B']);
  const quarterlyBalance = buildModel(jpm, 'balance', 'quarterly');
  for (const id of ['bank-loan-losses', 'bank-interbank-placements', 'bank-federal-funds-sold']) {
    assert.equal(
      quarterlyBalance.rows.some((row) => row.id === id),
      false,
      id,
    );
  }
  assert.ok(quarterlyBalance.rows.some((row) => row.id === 'bank-total-deposits'));
  const cashFlow = buildModel(jpm, 'cash-flow', 'annual');
  assert.deepEqual(
    cashFlow.chartSeries.map((series) => series.label),
    [
      'Cash flow from operating activities',
      'Cash flow from investing activities',
      'Cash flow from financing activities',
    ],
  );
  // Free cash flow carries TradingView's YoY line too, but JPM's has no SEC figure.
  assert.deepEqual(
    cashFlow.rows.filter((row) => row.hasYoy).map((row) => row.label),
    [
      'Cash flow from operating activities',
      'Cash flow from investing activities',
      'Cash flow from financing activities',
    ],
  );
  assert.equal(
    cashFlow.rows.some((row) => row.id === 'bank-free-cash-flow'),
    false,
  );
  assert.deepEqual(cellTexts(findRow(cashFlow, 'bank-other-financing-activities')).slice(0, 2), [
    '−1.47 B',
    '−2.42 B',
  ]);
  // TradingView's stock line counts the preferred redemptions, its debt line is what the other
  // financing lines leave, and Miscellaneous funds is 0.00.
  assert.deepEqual(cellTexts(findRow(cashFlow, 'bank-stock-issuance-retirement')).slice(0, 2), [
    '−26.18 B',
    '−31.59 B',
  ]);
  assert.deepEqual(cellTexts(findRow(cashFlow, 'bank-debt-issuance-retirement')).slice(0, 2), [
    '102.58 B',
    '167.00 B',
  ]);
  assert.deepEqual(cellTexts(findRow(cashFlow, 'bank-miscellaneous-funds')), [
    '0.00',
    '0.00',
    '0.00',
  ]);
  // TradingView prints Change in deposits' years and quarters but no TTM.
  assert.deepEqual(cellTexts(findRow(cashFlow, 'bank-change-in-deposits')), [
    '3.30 B',
    '153.17 B',
    '—',
  ]);
  const quarterlyDeposits = findRow(
    buildModel(jpm, 'cash-flow', 'quarterly'),
    'bank-change-in-deposits',
  );
  assert.deepEqual(cellTexts(quarterlyDeposits).slice(-3), ['120.39 B', '29.00 B', '—']);
});

test('banking asked for without banking rows, or not asked for, draws the industrial rows', () => {
  for (const statement of ['income', 'balance', 'cash-flow'] as const) {
    // A 'banking' report_type whose SEC document has no banking rows (an untagged anchor).
    const { bankStatements: _bank, ...industrialOnly } = jpm.statements!;
    const noBankRows = { ...jpm, statements: industrialOnly };
    assert.deepEqual(
      buildModel(noBankRows, statement, 'annual', false, 'banking'),
      buildModel(jpm, statement, 'annual', false, 'industrial'),
      statement,
    );
    assert.deepEqual(
      buildModel(aaoi, statement, 'annual', false, 'banking'),
      buildModel(aaoi, statement, 'annual', false, 'industrial'),
      statement,
    );
  }
  const industrial = buildModel(jpm, 'income', 'annual', false, 'industrial');
  assert.equal(industrial.rows[0]?.id, 'total-revenue');
  assert.deepEqual(
    industrial.chartSeries.map((series) => series.label),
    ['Total revenue', 'Pretax income', 'Net income'],
  );
});
