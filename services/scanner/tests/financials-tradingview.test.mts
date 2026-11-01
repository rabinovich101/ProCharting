import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import type { TradingViewHistoryDocument } from '../../../packages/scanner-core/src/financials/document.ts';
import { normalizeTradingViewHistory } from '../../../packages/scanner-core/src/financials/normalize-tradingview-history.ts';
import {
  FINANCIALS_HISTORY_COLUMNS,
  TRADINGVIEW_SCALAR_COLUMNS,
  TRADINGVIEW_TIME_COLUMNS,
} from '../../../packages/scanner-core/src/financials/tradingview-fields.ts';
import { fetchFinancialsHistory, TradingViewRequestError } from '../src/tradingview.ts';

/**
 * Live `america/scan` rows captured on 2026-10-09 for the columns in `FINANCIALS_HISTORY_COLUMNS`
 * (the later columns on 2026-10-10 and 2026-10-31: `provenance` in the file), stored by column
 * name so a reordered column list cannot misread them.
 */
const history = JSON.parse(
  readFileSync(new URL('./fixtures/financials/tradingview-history.json', import.meta.url), 'utf8'),
) as { rows: Record<string, Record<string, unknown>> };

/** `america/metainfo` on 2026-10-09 (the G3a columns 2026-10-31), trimmed to the requested columns. */
const metainfo = JSON.parse(
  readFileSync(new URL('./fixtures/financials/tradingview-metainfo.json', import.meta.url), 'utf8'),
) as { fields: Record<string, string> };

const rowValues = (ticker: string, overrides: Record<string, unknown> = {}): unknown[] => {
  const row = history.rows[ticker];
  assert.ok(row, `${ticker} is not in the fixture`);
  return FINANCIALS_HISTORY_COLUMNS.map((column) => {
    // A column added to the list needs a fresh capture, not a silent undefined.
    assert.ok(Object.hasOwn(row, column), `${ticker} fixture has no ${column}; recapture it`);
    return Object.hasOwn(overrides, column) ? overrides[column] : row[column];
  });
};

const normalizeFixture = (
  ticker: string,
  overrides: Record<string, unknown> = {},
): TradingViewHistoryDocument => {
  const document = normalizeTradingViewHistory(ticker, rowValues(ticker, overrides));
  assert.ok(document, `${ticker} normalized to null`);
  return document;
};

const annualValue = (document: TradingViewHistoryDocument, field: string, year: number) => {
  const index = document.annualPeriods.indexOf(year);
  assert.ok(index >= 0, `no fiscal year ${year}`);
  return document.annual[field as keyof typeof document.annual]?.[index];
};

const quarterlyValue = (document: TradingViewHistoryDocument, field: string, period: string) => {
  const index = document.quarterlyPeriods.indexOf(period);
  assert.ok(index >= 0, `no quarter ${period}`);
  return document.quarterly[field as keyof typeof document.quarterly]?.[index];
};

test('every requested column exists in TradingView metainfo with the type the normalizer assumes', () => {
  // The scanner answers an unknown column with null for every symbol rather than an error, so a
  // misspelt or retired name would read as "not published" forever.
  for (const column of FINANCIALS_HISTORY_COLUMNS) {
    assert.ok(metainfo.fields[column], `${column} is not in america/metainfo`);
  }
  const timeColumns = FINANCIALS_HISTORY_COLUMNS.filter(
    (column) => metainfo.fields[column] === 'time',
  );
  assert.deepEqual(new Set(timeColumns), TRADINGVIEW_TIME_COLUMNS);
  for (const column of TRADINGVIEW_SCALAR_COLUMNS) {
    assert.ok(
      ['fundamental_price', 'price', 'number', 'percent', 'time'].includes(
        metainfo.fields[column]!,
      ),
      `${column} is not numeric`,
    );
  }
  assert.equal(new Set(FINANCIALS_HISTORY_COLUMNS).size, FINANCIALS_HISTORY_COLUMNS.length);
});

test('AAOI: annual and quarterly history oldest to newest, with the real FY2025 figures', () => {
  const aaoi = normalizeFixture('NASDAQ:AAOI');
  assert.equal(aaoi.ticker, 'NASDAQ:AAOI');
  assert.equal(aaoi.currency, 'USD');
  assert.deepEqual(aaoi.annualPeriods.slice(0, 2), [2010, 2011]);
  assert.equal(aaoi.annualPeriods.at(-1), 2025);
  assert.equal(annualValue(aaoi, 'total-revenue', 2025), 455_715_000);
  assert.equal(annualValue(aaoi, 'net-income', 2025), -38_228_000);
  assert.equal(annualValue(aaoi, 'eps-diluted', 2025), -0.6352);
  // TradingView's array has no 2010 balance sheet: missing stays null, never 0.
  assert.equal(annualValue(aaoi, 'total-assets', 2010), null);
  // A company that pays nothing reports 0 dividends; that is a figure, not a gap.
  assert.equal(annualValue(aaoi, 'dividends-per-share', 2025), 0);

  assert.equal(aaoi.quarterlyPeriods.length, 32);
  assert.equal(aaoi.quarterlyPeriods[0], '2018-Q3');
  assert.equal(aaoi.quarterlyPeriods.at(-1), '2026-Q2');
  assert.equal(quarterlyValue(aaoi, 'total-revenue', '2026-Q2'), 191_922_000);
  assert.equal(quarterlyValue(aaoi, 'total-revenue', '2025-Q4'), 134_274_000);
  // The fourth quarter's balance is the fiscal year's balance, which proves the quarter labels.
  assert.equal(quarterlyValue(aaoi, 'total-assets', '2025-Q4'), 1_168_423_000);
  assert.equal(annualValue(aaoi, 'total-assets', 2025), 1_168_423_000);
  // No `_fq_h` exists for basic EPS or dividends per share.
  assert.equal(aaoi.quarterly['eps-basic'], undefined);
  assert.equal(aaoi.quarterly['dividends-per-share'], undefined);
});

test('AAOI: estimates keep their own fiscal labels and scalars carry epoch milliseconds', () => {
  const aaoi = normalizeFixture('NASDAQ:AAOI');
  assert.deepEqual(aaoi.earnings[0], {
    period: '2021-Q1',
    actual: -0.21,
    estimate: -0.265556,
    reported: true,
  });
  assert.deepEqual(aaoi.earnings.at(-1), {
    period: '2028-Q4',
    actual: null,
    estimate: 2.8,
    reported: false,
  });
  assert.equal(aaoi.revenues.length, 32);
  assert.equal(aaoi.earningsReleaseDate, 1_786_047_900_000);
  assert.equal(aaoi.earningsReleaseNextDate, 1_793_880_000_000);
  assert.equal(aaoi.scalars.total_revenue_ttm, 595_970_000);
  assert.equal(aaoi.scalars.number_of_employees, 4691);
  assert.equal(aaoi.scalars.total_debt_fq, 300_140_000);
  assert.equal(aaoi.scalars.dividend_amount_recent, null);
  // 2026-06-30 and 2025-12-31.
  assert.equal(aaoi.scalars.fiscal_period_end_fq, 1_782_777_600_000);
  assert.equal(aaoi.scalars.fiscal_period_end_fy, 1_767_139_200_000);
  // Text columns never land in the numeric scalars.
  assert.equal('type' in aaoi.scalars, false);
  assert.equal('fiscal_period_current' in aaoi.scalars, false);
});

test('AAPL: quarters carry fiscal labels, not calendar ones', () => {
  const aapl = normalizeFixture('NASDAQ:AAPL');
  // Apple's fiscal year ends in late September, so the June 2026 quarter is fiscal 2026-Q3.
  assert.equal(aapl.quarterlyPeriods.at(-1), '2026-Q3');
  assert.equal(quarterlyValue(aapl, 'total-revenue', '2026-Q3'), 109_417_000_000);
  assert.deepEqual(
    aapl.revenues.find((point) => point.period === '2026-Q3'),
    { period: '2026-Q3', actual: 109_417_000_000, estimate: 109_038_899_874, reported: true },
  );
  // FY2025 (October 2024 - September 2025) is the sum of its four fiscal quarters...
  const fiscal2025 = ['2025-Q1', '2025-Q2', '2025-Q3', '2025-Q4'].map((period) =>
    quarterlyValue(aapl, 'total-revenue', period),
  );
  assert.deepEqual(fiscal2025, [124_300_000_000, 95_359_000_000, 94_036_000_000, 102_466_000_000]);
  assert.equal(annualValue(aapl, 'total-revenue', 2025), 416_161_000_000);
  // ...and its year-end balance is the fiscal Q4 balance.
  assert.equal(quarterlyValue(aapl, 'total-assets', '2025-Q4'), 359_241_000_000);
  assert.equal(annualValue(aapl, 'total-assets', 2025), 359_241_000_000);
  assert.deepEqual([aapl.annualPeriods[0], aapl.annualPeriods.at(-1)], [2006, 2025]);
});

test('AAPL: capital expenditures are an outflow, as in the SEC document', () => {
  const aapl = normalizeFixture('NASDAQ:AAPL');
  // `capital_expenditures_unchanged_fy_h` is +12,715,000,000 for FY2025; operating cash flow
  // 111,482M less that is the free cash flow TradingView publishes, 98,767M.
  assert.equal(annualValue(aapl, 'capital-expenditures', 2025), -12_715_000_000);
  assert.equal(annualValue(aapl, 'free-cash-flow', 2025), 98_767_000_000);
  assert.equal(quarterlyValue(aapl, 'capital-expenditures', '2026-Q3'), -2_455_000_000);
});

test('BRK.B: per-class figures, and zero dividends are reported zeros', () => {
  const berkshire = normalizeFixture('NYSE:BRK.B');
  assert.equal(annualValue(berkshire, 'eps-diluted', 2025), 31.042);
  assert.equal(annualValue(berkshire, 'eps-basic', 2025), 31.042);
  assert.equal(annualValue(berkshire, 'total-revenue', 2025), 371_444_000_000);
  assert.ok(berkshire.annual['dividends-per-share']?.every((value) => value === 0));
  assert.equal(berkshire.quarterlyPeriods.at(-1), '2026-Q2');
  assert.equal(quarterlyValue(berkshire, 'total-revenue', '2026-Q2'), 101_808_000_000);
});

test('TSM: ADR history in US dollars per ADR, labelled from the statements, not estimates', () => {
  const tsm = normalizeFixture('NYSE:TSM');
  assert.equal(tsm.currency, 'USD');
  assert.equal(annualValue(tsm, 'total-revenue', 2025), 122_236_494_158.397);
  assert.equal(annualValue(tsm, 'dividends-per-share', 2025), 2.761589);
  assert.equal(tsm.quarterlyPeriods.at(-1), '2026-Q2');
  // The estimates' Actual is converted at another rate, so matching values would not find it.
  assert.equal(quarterlyValue(tsm, 'total-revenue', '2026-Q2'), 40_184_604_298.6861);
  assert.equal(tsm.revenues.find((point) => point.period === '2026-Q2')?.actual, 39_356_268_720);
});

test('SPY: a fund has no statement history and no estimates, so there is no document', () => {
  assert.equal(normalizeTradingViewHistory('AMEX:SPY', rowValues('AMEX:SPY')), null);
});

test('DAL: on report day the estimates run a quarter ahead of the statements', () => {
  // Captured on 2026-10-09, the day DAL reported 2026-Q3. The statements still ended at 2026-Q2.
  // Labelling the quarterly arrays from the newest reported estimate would have shifted all 32.
  const delta = normalizeFixture('NYSE:DAL');
  assert.equal(delta.quarterlyPeriods.at(-1), '2026-Q2');
  assert.equal(quarterlyValue(delta, 'total-revenue', '2026-Q2'), 19_757_000_000);
  assert.deepEqual(delta.revenues.filter((point) => point.reported).at(-1), {
    period: '2026-Q3',
    actual: 17_585_000_000,
    estimate: 17_651_846_521,
    reported: true,
  });
});

test("FUBO: TradingView's current-period label wins over the year-end dates after a fiscal-year change", () => {
  // `fiscal_period_end_fy` is still the old December year end, so counting months from it would
  // call the June 2026 quarter 2026-Q2. TradingView labels it 2026-Q3 under the new year.
  const fubo = normalizeFixture('NYSE:FUBO');
  assert.equal(fubo.quarterlyPeriods.at(-1), '2026-Q3');
  assert.equal(quarterlyValue(fubo, 'total-revenue', '2026-Q3'), 1_481_714_000);
  assert.equal(fubo.revenues.filter((point) => point.reported).at(-1)?.period, '2026-Q3');
  // The FY2024 year-end balance sits one slot from where stepping back puts it, so no quarter
  // older than the newest can be labelled with confidence.
  assert.deepEqual(fubo.quarterlyPeriods, ['2026-Q3']);
  assert.deepEqual(fubo.quarterly['total-revenue'], [1_481_714_000]);
  assert.equal(annualValue(fubo, 'total-revenue', 2024), 1_622_796_000);
});

test("FRO: quarters past a gap in TradingView's quarterly array are dropped", () => {
  // FRO's quarterly arrays have no 2022-Q4, so the FY2020 balance (3,918,221,000) sits one slot
  // newer than 2020-Q4. FY2023 is the last year end that lines up, so 2023-Q4 is the oldest kept.
  const frontline = normalizeFixture('NYSE:FRO');
  assert.equal(frontline.quarterlyPeriods.length, 11);
  assert.equal(frontline.quarterlyPeriods[0], '2023-Q4');
  assert.equal(frontline.quarterlyPeriods.at(-1), '2026-Q2');
  assert.equal(quarterlyValue(frontline, 'total-assets', '2023-Q4'), 5_882_766_000);
  assert.equal(annualValue(frontline, 'total-assets', 2023), 5_882_766_000);
  assert.equal(quarterlyValue(frontline, 'total-revenue', '2026-Q2'), 943_299_000);
  for (const series of Object.values(frontline.quarterly)) assert.equal(series?.length, 11);
  // Annual history is labelled by year and is unaffected.
  assert.equal(frontline.annualPeriods.length, 20);
});

test('AUC: a semiannual label falls back to counting quarters from the fiscal-year end', () => {
  // `fiscal_period_current` is 2026-H1. The fiscal year ended 2025-07-31 and the last quarter
  // 2026-04-30: three quarters later, 2026-Q3. AUC has no analyst estimates.
  const auc = normalizeFixture('NASDAQ:AUC');
  assert.equal(auc.quarterlyPeriods.at(-1), '2026-Q3');
  assert.equal(auc.quarterlyPeriods.length, 15);
  assert.equal(quarterlyValue(auc, 'total-assets', '2025-Q4'), 10_439_419);
  assert.equal(annualValue(auc, 'total-assets', 2025), 10_439_419);
  assert.equal(quarterlyValue(auc, 'total-assets', '2024-Q4'), 3_012_588);
  assert.equal(annualValue(auc, 'total-assets', 2024), 3_012_588);
  assert.deepEqual([auc.earnings, auc.revenues], [[], []]);
  assert.equal(auc.earningsReleaseDate, null);
});

test('the year-end dates label the quarters the same way when the current-period label is absent', () => {
  const withLabel = normalizeFixture('NASDAQ:AAPL');
  const fromDates = normalizeFixture('NASDAQ:AAPL', { fiscal_period_current: null });
  assert.deepEqual(fromDates.quarterlyPeriods, withLabel.quarterlyPeriods);
  assert.deepEqual(fromDates.quarterly, withLabel.quarterly);
});

test('without a current-period label or year-end dates there are no quarterly periods', () => {
  // Guessing from the estimates is exactly what DAL shows to be wrong, so nothing is labelled.
  const unlabelled = normalizeFixture('NASDAQ:AAPL', {
    fiscal_period_current: null,
    fiscal_period_end_fy: null,
  });
  assert.deepEqual(unlabelled.quarterlyPeriods, []);
  assert.deepEqual(unlabelled.quarterly, {});
  assert.equal(unlabelled.annualPeriods.length, 20);
  assert.equal(unlabelled.earnings.length, 31);
});

test('arrays of different lengths align to the longest, padded with nulls at the old end', () => {
  const aapl = history.rows['NASDAQ:AAPL']!;
  const shortened = normalizeFixture('NASDAQ:AAPL', {
    total_revenue_fq_h: (aapl.total_revenue_fq_h as number[]).slice(0, 30),
    fiscal_period_fy_h: (aapl.fiscal_period_fy_h as number[]).slice(0, 18),
  });
  assert.equal(shortened.quarterlyPeriods.length, 32);
  assert.deepEqual(shortened.quarterly['total-revenue']?.slice(0, 3), [null, null, 57_918_000_000]);
  assert.equal(shortened.quarterly['total-revenue']?.at(-1), 109_417_000_000);
  // Annual arrays still hold 20 years; the two past the shortened year list continue it.
  assert.deepEqual(shortened.annualPeriods.slice(0, 3), [2006, 2007, 2008]);
  assert.equal(annualValue(shortened, 'total-revenue', 2006), 19_315_000_000);
});

test('a column TradingView does not publish is absent, not an all-null series', () => {
  const aaoi = normalizeFixture('NASDAQ:AAOI', { gross_profit_fq_h: null, ebitda_fy_h: null });
  assert.equal(aaoi.quarterly['gross-profit'], undefined);
  assert.equal(aaoi.annual.ebitda, undefined);
  assert.ok(aaoi.quarterly['total-revenue']);
});

test('a row with the wrong number of values throws instead of misreading every column', () => {
  assert.throws(
    () => normalizeTradingViewHistory('NASDAQ:AAOI', rowValues('NASDAQ:AAOI').slice(1)),
    /Expected 63 TradingView values for NASDAQ:AAOI, got 62/,
  );
  // The Phase 3 and G3a columns are appended: a row in an older order still fails loudly.
  assert.throws(
    () => normalizeTradingViewHistory('NASDAQ:AAOI', rowValues('NASDAQ:AAOI').slice(0, 49)),
    /Expected 63 TradingView values for NASDAQ:AAOI, got 49/,
  );
  assert.throws(
    () => normalizeTradingViewHistory('NASDAQ:AAOI', rowValues('NASDAQ:AAOI').slice(0, 58)),
    /Expected 63 TradingView values for NASDAQ:AAOI, got 58/,
  );
});

test('the G3a scalars: TTM EBITDA, free cash flow, capex and net revenue, the next payment date', () => {
  // Appended after the Phase 3 columns, in this order.
  assert.deepEqual(FINANCIALS_HISTORY_COLUMNS.slice(58), [
    'dividend_payment_date_upcoming',
    'ebitda_ttm',
    'free_cash_flow_ttm',
    'capital_expenditures_ttm',
    'net_revenue_ttm',
  ]);
  assert.deepEqual(TRADINGVIEW_SCALAR_COLUMNS.slice(-5), FINANCIALS_HISTORY_COLUMNS.slice(58));
  const tsm = normalizeFixture('NYSE:TSM').scalars;
  // One TTM column, on the row's quarters to 2026-Q2: EBITDA 101.93 B, free cash flow 39.90 B
  // and capex -48.63 B beside diluted EPS 13.86, the gallery specimen's TradingView figures
  // before TSM's Q3 report. After it, on 2026-10-31: 114.00 B, 49.88 B, -51.90 B and 15.54.
  assert.equal(tsm.ebitda_ttm, 101_930_245_340);
  assert.equal(tsm.free_cash_flow_ttm, 39_903_628_640);
  // Already an outflow, unlike the positive `capital_expenditures_unchanged_*` history.
  assert.equal(tsm.capital_expenditures_ttm, -48_634_372_612.155396);
  assert.equal(tsm.earnings_per_share_diluted_ttm, 13.855);
  // A time column: TSM's next payment, 2027-01-07 11:59 UTC, in milliseconds.
  assert.equal(
    new Date(tsm.dividend_payment_date_upcoming!).toISOString(),
    '2027-01-07T11:59:00.000Z',
  );
  // AAPL has no upcoming payment on 2026-10-31.
  assert.equal(normalizeFixture('NASDAQ:AAPL').scalars.dividend_payment_date_upcoming, null);
  // Net revenue is a bank's (JPM 199.28 B to 2026-Q2); an industrial company has none.
  assert.equal(normalizeFixture('NYSE:JPM').scalars.net_revenue_ttm, 199_284_000_000);
  assert.equal(normalizeFixture('NYSE:KO').scalars.net_revenue_ttm, null);
});

test("the fixture's TTM values are each the sum of its row's four newest quarters", () => {
  const sumOfFour = (row: Record<string, unknown>, column: string): number =>
    (row[column] as number[]).slice(0, 4).reduce((sum, value) => sum + value, 0);
  const pairs: Array<[string, string, 1 | -1]> = [
    ['total_revenue_ttm', 'total_revenue_fq_h', 1],
    ['gross_profit_ttm', 'gross_profit_fq_h', 1],
    ['net_income_ttm', 'net_income_fq_h', 1],
    ['ebitda_ttm', 'ebitda_fq_h', 1],
    ['free_cash_flow_ttm', 'free_cash_flow_fq_h', 1],
    ['capital_expenditures_ttm', 'capital_expenditures_unchanged_fq_h', -1],
  ];
  // DAL was mid-update on 2026-10-09: its G3a TTM values follow its post-report EPS.
  const dalOnItsQuarters = new Set(['total_revenue_ttm', 'gross_profit_ttm', 'net_income_ttm']);
  let checked = 0;
  for (const [ticker, row] of Object.entries(history.rows)) {
    for (const [scalar, quarters, sign] of pairs) {
      if (ticker === 'NYSE:DAL' && !dalOnItsQuarters.has(scalar)) continue;
      const value = row[scalar];
      if (typeof value !== 'number') continue;
      const expected = sign * sumOfFour(row, quarters);
      assert.ok(
        Math.abs(value - expected) <= Math.abs(expected) * 1e-12,
        `${ticker} ${scalar} ${value} is not ${expected}`,
      );
      checked += 1;
    }
  }
  assert.equal(checked, 59);
});

test("the fixture's next payment date belongs to its next ex-date", () => {
  for (const [ticker, row] of Object.entries(history.rows)) {
    const payment = row.dividend_payment_date_upcoming;
    if (payment === null) continue;
    const exDate = row.dividend_ex_date_upcoming;
    assert.equal(typeof exDate, 'number', `${ticker} pays on ${payment} with no upcoming ex-date`);
    assert.ok((payment as number) >= (exDate as number), `${ticker} pays before its ex-date`);
  }
});

test('AAPL: the Phase 3 price scalars, as TradingView stored them on 2026-10-10', () => {
  const aapl = normalizeFixture('NASDAQ:AAPL');
  assert.deepEqual(
    {
      close: aapl.scalars.close,
      market_cap_basic: aapl.scalars.market_cap_basic,
      earnings_per_share_diluted_ttm: aapl.scalars.earnings_per_share_diluted_ttm,
      revenue_per_share_ttm: aapl.scalars.revenue_per_share_ttm,
      sum_for_enterprise_value: aapl.scalars.sum_for_enterprise_value,
      dividends_yield: aapl.scalars.dividends_yield,
      dividends_yield_current: aapl.scalars.dividends_yield_current,
      dividend_payout_ratio_ttm: aapl.scalars.dividend_payout_ratio_ttm,
    },
    {
      close: 336.64,
      market_cap_basic: 4_912_984_843_791.243,
      earnings_per_share_diluted_ttm: 8.7233,
      revenue_per_share_ttm: 31.7249934691053,
      sum_for_enterprise_value: 21_945_000_000,
      dividends_yield: 0.32081749049429664,
      dividends_yield_current: 0.311380059925974,
      dividend_payout_ratio_ttm: 12.03672921944677,
    },
  );
  // A time column: seconds from the scanner, milliseconds in the document (2026-08-13).
  assert.equal(aapl.scalars.dividend_payment_date_recent, 1_786_622_340_000);
  // TradingView's own share basis is the market cap over the capture price: 14,594 M shares.
  assert.equal(Math.round(aapl.scalars.market_cap_basic! / aapl.scalars.close! / 1e6), 14_594);
});

test('a non-payer and a fund: the dividend scalars are null or zero, never invented', () => {
  const aaoi = normalizeFixture('NASDAQ:AAOI');
  assert.equal(aaoi.scalars.dividend_payment_date_recent, null);
  assert.equal(aaoi.scalars.dividends_yield, null);
  const monster = normalizeFixture('NASDAQ:MNST');
  assert.equal(monster.scalars.dividends_yield_current, 0);
  assert.equal(monster.scalars.dividend_payment_date_recent, null);
});

// --- fetchFinancialsHistory ------------------------------------------------------------------

interface RecordedRequest {
  url: string;
  init: RequestInit | undefined;
}

const respondWith = (status: number, payload: unknown, requests: RecordedRequest[] = []) => {
  const stub: typeof fetch = async (input, init) => {
    requests.push({ url: String(input), init });
    return new Response(JSON.stringify(payload), { status });
  };
  return stub;
};

const scanPayload = (tickers: string[]) => ({
  totalCount: tickers.length,
  data: tickers.map((ticker) => ({ s: ticker, d: rowValues(ticker) })),
});

test('fetchFinancialsHistory sends one POST and keys rows by the returned ticker', async () => {
  const requests: RecordedRequest[] = [];
  const tickers = ['NASDAQ:AAOI', 'AMEX:SPY', 'NASDAQ:NOTREAL'];
  // The scanner leaves an unknown ticker out of its answer, exactly as here.
  const rows = await fetchFinancialsHistory(tickers, {
    timeoutMs: 1000,
    fetch: respondWith(200, scanPayload(['NASDAQ:AAOI', 'AMEX:SPY']), requests),
  });

  assert.equal(requests.length, 1);
  assert.equal(requests[0]!.url, 'https://scanner.tradingview.com/america/scan');
  assert.equal(requests[0]!.init?.method, 'POST');
  assert.deepEqual(requests[0]!.init?.headers, { 'content-type': 'application/json' });
  assert.deepEqual(JSON.parse(String(requests[0]!.init?.body)), {
    symbols: { tickers, query: { types: [] } },
    columns: [...FINANCIALS_HISTORY_COLUMNS],
  });

  assert.deepEqual([...rows.keys()], ['NASDAQ:AAOI', 'AMEX:SPY']);
  assert.equal(rows.has('NASDAQ:NOTREAL'), false);
  const aaoi = normalizeTradingViewHistory('NASDAQ:AAOI', rows.get('NASDAQ:AAOI')!);
  assert.equal(aaoi?.annual['total-revenue']?.at(-1), 455_715_000);
});

test('fetchFinancialsHistory refuses more than 50 tickers before calling the provider', async () => {
  const requests: RecordedRequest[] = [];
  const tickers = Array.from({ length: 51 }, (_, index) => `NASDAQ:T${index}`);
  await assert.rejects(
    fetchFinancialsHistory(tickers, {
      timeoutMs: 1000,
      fetch: respondWith(200, { data: [] }, requests),
    }),
    /At most 50 tickers per financials request, got 51/,
  );
  assert.equal(requests.length, 0);

  const fifty = await fetchFinancialsHistory(tickers.slice(0, 50), {
    timeoutMs: 1000,
    fetch: respondWith(200, { totalCount: 0, data: [] }, requests),
  });
  assert.equal(fifty.size, 0);
  assert.equal(requests.length, 1);
});

test('fetchFinancialsHistory with no tickers makes no request', async () => {
  // An empty ticker list means "the whole market" to the scanner.
  const requests: RecordedRequest[] = [];
  const rows = await fetchFinancialsHistory([], {
    timeoutMs: 1000,
    fetch: respondWith(200, { data: [] }, requests),
  });
  assert.equal(rows.size, 0);
  assert.equal(requests.length, 0);
});

test('fetchFinancialsHistory treats an answer with no rows as no data, and drops malformed rows', async () => {
  const empty = await fetchFinancialsHistory(['NASDAQ:NOTREAL'], {
    timeoutMs: 1000,
    fetch: respondWith(200, { totalCount: 0, data: [] }),
  });
  assert.equal(empty.size, 0);

  const mixed = await fetchFinancialsHistory(['NASDAQ:AAOI', 'NASDAQ:AAPL'], {
    timeoutMs: 1000,
    fetch: respondWith(200, {
      data: [
        { s: 'NASDAQ:AAOI', d: rowValues('NASDAQ:AAOI').slice(1) },
        { s: 'NASDAQ:AAPL', d: rowValues('NASDAQ:AAPL') },
        { d: rowValues('NASDAQ:AAPL') },
      ],
    }),
  });
  assert.deepEqual([...mixed.keys()], ['NASDAQ:AAPL']);
});

test('fetchFinancialsHistory throws on a non-200 answer and on a payload without data', async () => {
  await assert.rejects(
    fetchFinancialsHistory(['NASDAQ:AAOI'], { timeoutMs: 1000, fetch: respondWith(502, {}) }),
    (error: unknown) => {
      assert.ok(error instanceof TradingViewRequestError);
      assert.equal(error.message, 'The financials history provider returned HTTP 502.');
      assert.equal(error.status, 502);
      assert.equal(error.retryAfter, null);
      return true;
    },
  );
  // A refusal carries its Retry-After, which the worker's pause honours.
  const refused: typeof fetch = async () =>
    new Response('{}', { status: 429, headers: { 'retry-after': '45' } });
  await assert.rejects(
    fetchFinancialsHistory(['NASDAQ:AAOI'], { timeoutMs: 1000, fetch: refused }),
    (error: unknown) => {
      assert.ok(error instanceof TradingViewRequestError);
      assert.equal(error.status, 429);
      assert.equal(error.retryAfter, '45');
      return true;
    },
  );
  await assert.rejects(
    fetchFinancialsHistory(['NASDAQ:AAOI'], {
      timeoutMs: 1000,
      fetch: respondWith(200, { error: 'bad' }),
    }),
    /unexpected payload/,
  );
});

/** A provider that never answers; it rejects only when the request is aborted. */
const hangingFetch: typeof fetch = (_input, init) =>
  new Promise((_resolve, reject) => {
    const signal = init?.signal;
    signal?.addEventListener('abort', () => reject(signal.reason), { once: true });
  });

test('fetchFinancialsHistory aborts a request that outlives its timeout', async () => {
  await assert.rejects(
    fetchFinancialsHistory(['NASDAQ:AAOI'], { timeoutMs: 20, fetch: hangingFetch }),
    { name: 'AbortError' },
  );
});

test('fetchFinancialsHistory aborts with the caller', async () => {
  const caller = new AbortController();
  const pending = fetchFinancialsHistory(['NASDAQ:AAOI'], {
    timeoutMs: 60_000,
    signal: caller.signal,
    fetch: hangingFetch,
  });
  caller.abort(new Error('leadership lost'));
  await assert.rejects(pending, /leadership lost/);
});
