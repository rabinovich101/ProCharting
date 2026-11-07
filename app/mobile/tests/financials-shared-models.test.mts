import assert from 'node:assert/strict';
import test from 'node:test';
import { loadReadyFixture } from '../../procharts/tests/fixtures/financials/financials-fixtures.mts';
import {
  buildDividendsTabModel,
  buildEarningsTabModel,
  buildFundClassificationRows,
  buildFundHoldingRows,
  buildOverviewModel,
  buildSegmentsTabModel,
  buildStatementTableModel,
  buildStatisticsTabModel,
  describeFundHoldingsAsOf,
  describeFundHoldingsTotal,
  readFundDocumentState,
  readStatementTemplate,
} from '../features/financials/lib/financials-view-models.ts';

// Plain Node resolves these exactly as Metro does: relative `.ts` paths, no `@/` alias.

test("the website's statement and overview models run from the native app", () => {
  const aapl = loadReadyFixture('aapl');
  const table = buildStatementTableModel({
    response: aapl,
    statement: 'income',
    period: 'annual',
    isDepositaryReceipt: false,
    template: readStatementTemplate(aapl),
  });
  assert.equal(table.source, 'sec');
  assert.deepEqual(
    table.columns.map((column) => column.label),
    ['2020', '2021', '2022', '2023', '2024', '2025', 'TTM'],
  );
  assert.equal(table.rows[0]?.label, 'Total revenue');
  assert.equal(table.rows[0]?.cells.at(-1)?.text, '466.82 B');

  const overview = buildOverviewModel({
    response: aapl,
    isPolling: false,
    isDepositaryReceipt: false,
    displaySymbol: 'AAPL',
    nowMs: Date.parse('2026-10-15T20:00:00Z'),
  });
  assert.equal(overview.keyFacts.status, 'ready');
});

test("the Statistics, Dividends, Earnings and Segments pills' models run from the native app", () => {
  const nowMs = Date.parse('2026-10-25T16:00:00Z');
  const aapl = loadReadyFixture('aapl');
  const aaoi = loadReadyFixture('aaoi');

  const statistics = buildStatisticsTabModel({
    response: aapl,
    period: 'annual',
    isPolling: false,
    isDepositaryReceipt: false,
    nowMs,
  });
  assert.equal(statistics.kind, 'ready');
  if (statistics.kind === 'ready') {
    assert.deepEqual(
      statistics.table.chartSeries.map((series) => series.label),
      ['Price to earnings ratio', 'Price to cash flow ratio'],
    );
  }

  const dividendsInput = { isPolling: false, isDepositaryReceipt: false, nowMs };
  assert.equal(
    buildDividendsTabModel({ ...dividendsInput, response: aapl, displaySymbol: 'AAPL' }).kind,
    'payer',
  );
  // design/gallery/components/native-financials.html, the AAOI Dividends view.
  assert.deepEqual(buildDividendsTabModel({ ...dividendsInput, response: aaoi, displaySymbol: 'AAOI' }), {
    kind: 'non-payer',
    message: 'AAOI paid no dividends in fiscal years 2013 to 2025 and has not announced one.',
  });

  const earnings = buildEarningsTabModel({ response: aaoi, isPolling: false, nowMs });
  assert.equal(earnings.kind, 'ready');
  if (earnings.kind === 'ready') {
    assert.deepEqual(
      earnings.blocks.map((block) => block.metric),
      ['eps', 'revenue'],
    );
  }

  const segments = buildSegmentsTabModel({ response: aaoi, isPolling: false });
  assert.equal(segments.kind, 'ready');
  if (segments.kind === 'ready') {
    assert.deepEqual(
      segments.blocks.map((block) => [block.id, block.status]),
      [
        ['source', 'ready'],
        ['country', 'ready'],
      ],
    );
  }
  // A revision-1 quote document predates the segments: the tab's notStoredYet line.
  assert.deepEqual(
    buildSegmentsTabModel({ response: loadReadyFixture('aaoi-quote-revision-1'), isPolling: false }),
    { kind: 'unavailable', message: "Segment revenue isn't available for this company yet." },
  );
});

test('the fund Profile models run from the native app', () => {
  const fund = readFundDocumentState(loadReadyFixture('spy'), false);
  assert.equal(fund.status, 'ready');
  if (fund.status !== 'ready') return;
  assert.equal(describeFundHoldingsTotal(fund.document.holdings), '505 total holdings');
  assert.equal(describeFundHoldingsAsOf(fund.document.holdings), 'As of October 15, 2026');
  assert.equal(buildFundHoldingRows(fund.document.holdings)[0]?.ticker, 'NVDA');
  assert.deepEqual(
    buildFundClassificationRows(fund.document.classification).find((row) => row.id === 'geography'),
    { id: 'geography', label: 'Geography', value: 'United States' },
  );
});

test('on an engine without Intl.DisplayNames (Hermes) countries keep their English names', async () => {
  const engineNames = new Intl.DisplayNames(['en'], { type: 'region', fallback: 'none' });
  const intl = Intl as { DisplayNames?: typeof Intl.DisplayNames };
  const saved = intl.DisplayNames;
  delete intl.DisplayNames;
  let classification: typeof import('../../procharts/features/financials/lib/fund/fund-classification.ts');
  try {
    // A fresh module instance, so its module-scope check runs without the API.
    classification = await import(
      '../../procharts/features/financials/lib/fund/fund-classification.ts?without-display-names'
    );
  } finally {
    intl.DisplayNames = saved;
  }
  const { readFundGeographyLabel } = classification;
  for (const code of ['US', 'JP', 'GB', 'KR', 'HK', 'TW', 'CH', 'BR', 'IL', 'SA', 'NL']) {
    assert.equal(readFundGeographyLabel(code), engineNames.of(code), code);
  }
  assert.equal(readFundGeographyLabel('59'), 'Global');
  assert.equal(readFundGeographyLabel('QQ'), null);
  assert.equal(readFundGeographyLabel('__proto__'), null);
});

test("JPM's statements follow TradingView's banking template on native too", () => {
  const jpm = loadReadyFixture('jpm');
  assert.equal(readStatementTemplate(jpm), 'banking');
  const table = buildStatementTableModel({
    response: jpm,
    statement: 'income',
    period: 'annual',
    isDepositaryReceipt: false,
    template: readStatementTemplate(jpm),
  });
  assert.equal(table.rows[0]?.label, 'Net revenue');
  assert.deepEqual(
    table.chartSeries.map((series) => series.label),
    [
      'Net revenue',
      'Net revenue after provisions',
      'Net operating profit',
      'Pretax income',
      'Net income',
    ],
  );
  // TradingView's 58.13 B (2024): the participating securities come out as after-tax other.
  assert.equal(table.rows.find((row) => row.id === 'bank-net-income')?.cells[0]?.text, '58.13 B');
  // The annual-only rows are not in the Quarterly balance sheet, as on TradingView's phone pages.
  const quarterly = buildStatementTableModel({
    response: jpm,
    statement: 'balance',
    period: 'quarterly',
    isDepositaryReceipt: false,
    template: readStatementTemplate(jpm),
  });
  assert.equal(
    quarterly.rows.some((row) => row.id === 'bank-interbank-placements'),
    false,
  );
  // Change in deposits prints its years and — under TTM, as TradingView's phone pages.
  const cashFlow = buildStatementTableModel({
    response: jpm,
    statement: 'cash-flow',
    period: 'annual',
    isDepositaryReceipt: false,
    template: readStatementTemplate(jpm),
  });
  assert.deepEqual(
    cashFlow.rows
      .find((row) => row.id === 'bank-change-in-deposits')
      ?.cells.map((cell) => cell.text),
    ['3.30 B', '153.17 B', '—'],
  );
});
