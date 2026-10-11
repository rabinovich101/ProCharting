import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import type { TradingViewQuoteDocument } from '../../../packages/scanner-core/src/financials/document.ts';
import {
  normalizeTradingViewQuote,
  readTradingViewQuoteAsOf,
} from '../../../packages/scanner-core/src/financials/normalize-tradingview-quote.ts';
import { TRADINGVIEW_QUOTE_FIELDS } from '../../../packages/scanner-core/src/financials/tradingview-quote-fields.ts';
import { decodeQuoteFrames } from '../src/tradingview-quote-frames.ts';

/**
 * One live quote session of 2026-10-11 with `TRADINGVIEW_QUOTE_FIELDS` (`timeline`), and the
 * dividends probe's run for NYSE:TM (`dividendTypes`). `provenance` in the file.
 */
const capture = JSON.parse(
  readFileSync(
    new URL('./fixtures/financials/tradingview-quote-frames.json', import.meta.url),
    'utf8',
  ),
) as {
  timeline: { dir: 'in' | 'out'; text: string }[];
  dividendTypes: { messages: string[] };
};

interface QuoteFrame {
  ticker: string;
  status: string;
  values: Record<string, unknown>;
}

const readPayloads = (messages: readonly string[]): string[] =>
  messages.flatMap((text) => decodeQuoteFrames(text).frames);

/** Every `qsd` frame, in the order received. */
const readQuoteFrames = (messages: readonly string[]): QuoteFrame[] =>
  readPayloads(messages).flatMap((payload): QuoteFrame[] => {
    if (payload.startsWith('~h~')) return [];
    const message = JSON.parse(payload) as { m?: string; p?: unknown[] };
    if (message.m !== 'qsd') return [];
    const body = message.p![1] as { n: string; s: string; v: Record<string, unknown> };
    return [{ ticker: body.n, status: body.s, values: body.v }];
  });

/** Each ticker's `v` merged in frame order, as the client merges them. */
const mergeValues = (frames: readonly QuoteFrame[]): Map<string, Record<string, unknown>> => {
  const merged = new Map<string, Record<string, unknown>>();
  for (const frame of frames) {
    if (frame.status !== 'ok') continue;
    merged.set(frame.ticker, { ...merged.get(frame.ticker), ...frame.values });
  }
  return merged;
};

const received = capture.timeline.filter((entry) => entry.dir === 'in').map((entry) => entry.text);
const quoteFrames = readQuoteFrames(received);
const valuesByTicker = mergeValues(quoteFrames);
const tmValues = mergeValues(readQuoteFrames(capture.dividendTypes.messages)).get('NYSE:TM')!;

const readValues = (ticker: string): Record<string, unknown> => {
  const values = valuesByTicker.get(ticker);
  assert.ok(values, `${ticker} is not in the capture`);
  return values;
};

const normalizeTicker = (
  ticker: string,
  values: Record<string, unknown> = readValues(ticker),
): TradingViewQuoteDocument => {
  const { document } = normalizeTradingViewQuote(ticker, values);
  assert.ok(document, `${ticker} normalized to null`);
  return document;
};

const toUtcInstant = (ms: number): string => new Date(ms).toISOString().slice(0, 16);

const sha256 = (document: TradingViewQuoteDocument | null): string =>
  createHash('sha256').update(JSON.stringify(document)).digest('hex');

test('the capture asked for exactly TRADINGVIEW_QUOTE_FIELDS', () => {
  const setFields = capture.timeline
    .filter((entry) => entry.dir === 'out')
    .flatMap((entry) => readPayloads([entry.text]))
    .map((payload) => JSON.parse(payload) as { m: string; p: string[] })
    .find((message) => message.m === 'quote_set_fields');
  assert.ok(setFields);
  assert.deepEqual(
    setFields.p.slice(1),
    [...TRADINGVIEW_QUOTE_FIELDS],
    'the field list changed: recapture tradingview-quote-frames.json',
  );
});

test('AAOI: the 48 annual Earnings cells, reported years then three forecast years', () => {
  const aaoi = normalizeTicker('NASDAQ:AAOI');
  // probe-earnings-ws §6: every cell matches the gallery's Earnings tab.
  const eps: [string, number | null, number][] = [
    ['2017', 4.62, 4.527],
    ['2018', 1.04, 1.029],
    ['2019', -0.86, -0.894574],
    ['2020', -0.92, -0.953333],
    ['2021', -0.76, -0.772833],
    ['2022', -1.01, -1.116233],
    ['2023', -0.42, -0.485646],
    ['2024', -0.79, -0.809825],
    ['2025', -0.26, -0.325629],
    ['2026', null, 0.739329],
    ['2027', null, 5.551233],
    ['2028', null, 10.67],
  ];
  const revenue: [string, number | null, number][] = [
    ['2017', 382_329_000, 388_691_400],
    ['2018', 267_464_999.99999997, 269_668_600],
    ['2019', 190_872_000, 189_996_684],
    ['2020', 234_623_000, 234_574_444],
    ['2021', 211_565_000, 211_359_817],
    ['2022', 222_818_000, 222_505_300],
    ['2023', 217_646_000, 227_343_420],
    ['2024', 249_365_000, 249_238_567],
    ['2025', 455_715_000, 452_665_557],
    ['2026', null, 1_048_938_000.0000001],
    ['2027', null, 2_961_229_200],
    ['2028', null, 5_114_750_000],
  ];
  const toPoints = (rows: [string, number | null, number][]) =>
    rows.map(([period, actual, estimate]) => ({
      period,
      actual,
      estimate,
      reported: actual !== null,
    }));
  assert.deepEqual(aaoi.annualEarnings, toPoints(eps));
  assert.deepEqual(aaoi.annualRevenues, toPoints(revenue));
  assert.equal(aaoi.currency, 'USD');
  assert.equal(aaoi.ticker, 'NASDAQ:AAOI');
});

test('AAOI: 8 quarterly and 8 annual report dates by label, and the next report', () => {
  const aaoi = normalizeTicker('NASDAQ:AAOI');
  assert.deepEqual(
    aaoi.reportDates.quarterly.map((date) => [date.period, toUtcInstant(date.releasedAt)]),
    [
      ['2024-Q3', '2024-11-07T21:05'],
      ['2024-Q4', '2025-02-26T21:13'],
      ['2025-Q1', '2025-05-08T20:39'],
      ['2025-Q2', '2025-08-07T20:32'],
      ['2025-Q3', '2025-11-06T21:10'],
      ['2025-Q4', '2026-02-26T21:24'],
      ['2026-Q1', '2026-05-07T20:27'],
      ['2026-Q2', '2026-08-06T20:25'],
    ],
  );
  assert.deepEqual(
    aaoi.reportDates.annual.map((date) => date.period),
    ['2018', '2019', '2020', '2021', '2022', '2023', '2024', '2025'],
  );
  // The gallery tooltip's "Date Feb 26, 2026" for 2025: the exact release timestamp.
  assert.equal(aaoi.reportDates.annual.at(-1)!.releasedAt, 1_772_141_040_000);
  assert.deepEqual(aaoi.nextReport, {
    releasedAt: 1_793_880_000_000, // 2026-11-05 12:00 UTC, "≈ Nov 5, 2026"
    publicationType: 10,
    annualReleasedAt: 1_803_513_600_000, // 2027-02-25, the first forecast year's "Feb 25, 2027"
  });
  assert.equal(readTradingViewQuoteAsOf(aaoi), '2026-08-06');
  // A confirmed date carries another type: JPM's before-the-open report.
  assert.equal(normalizeTicker('NYSE:JPM').nextReport.publicationType, 11);
});

test('NVDA: TradingView labels the fiscal year that ends in January 2026 as 2025', () => {
  const nvda = normalizeTicker('NASDAQ:NVDA');
  assert.equal(nvda.forward.annualPeriods.at(-1), '2025');
  assert.equal(nvda.forward.quarterlyPeriods.at(-1), '2026-Q2');
  assert.deepEqual(
    nvda.annualEarnings.filter((point) => ['2025', '2026'].includes(point.period)),
    [
      { period: '2025', actual: 4.77, estimate: 4.693877, reported: true },
      { period: '2026', actual: null, estimate: 9.277958, reported: false },
    ],
  );
  const annual2025 = nvda.reportDates.annual.find((date) => date.period === '2025');
  assert.equal(toUtcInstant(annual2025!.releasedAt), '2026-02-25T21:31');
  assert.equal(nvda.reportDates.quarterly.at(-1)!.period, '2026-Q2');
});

test('RIO: the quarterly release-date pair carries half-year labels, and no quarterly forward', () => {
  const rio = normalizeTicker('NYSE:RIO');
  assert.deepEqual(
    rio.reportDates.quarterly.map((date) => date.period),
    ['2022-H2', '2023-H1', '2023-H2', '2024-H1', '2024-H2', '2025-H1', '2025-H2', '2026-H1'],
  );
  // A release after 20:00 New York time is already the next UTC day; stored as the instant.
  assert.equal(toUtcInstant(rio.reportDates.quarterly.at(-1)!.releasedAt), '2026-07-28T23:18');
  assert.equal(rio.groups.forward, 'ok');
  assert.deepEqual(rio.forward.quarterlyPeriods, []);
  assert.deepEqual(rio.forward.quarterly, {});
  assert.equal(rio.forward.annualPeriods.length, 20);
  assert.equal(rio.forward.ntm['book-value-per-share'], null);
  assert.equal(readTradingViewQuoteAsOf(rio), '2026-07-28');
});

test('BH: stale annual points, no report dates, no payouts', () => {
  const bh = normalizeTicker('NYSE:BH');
  assert.deepEqual(bh.groups, {
    earnings: 'ok',
    reportDates: 'absent',
    forward: 'ok',
    dividends: 'none',
  });
  assert.deepEqual(bh.annualEarnings, [
    { period: '2017', actual: -11.76, estimate: -11.76, reported: true },
    { period: '2018', actual: null, estimate: -9.56, reported: true },
    { period: '2019', actual: null, estimate: -12.31, reported: true },
    { period: '2020', actual: null, estimate: -7.45, reported: true },
  ]);
  assert.deepEqual(bh.reportDates, { quarterly: [], annual: [] });
  assert.deepEqual(bh.nextReport, {
    releasedAt: null,
    publicationType: null,
    annualReleasedAt: null,
  });
  assert.deepEqual(bh.dividends, []);
  assert.equal(readTradingViewQuoteAsOf(bh), null);
});

test("AAPL: the gallery's 9 payout rows are the newest 9, with the record date that differs", () => {
  const aapl = normalizeTicker('NASDAQ:AAPL');
  assert.equal(aapl.dividends.length, 28);
  assert.deepEqual(
    aapl.dividends.slice(-9),
    [
      ['2024-08-12', '2024-08-12', '2024-08-15', 0.25],
      ['2024-11-08', '2024-11-11', '2024-11-14', 0.25],
      ['2025-02-10', '2025-02-10', '2025-02-13', 0.25],
      ['2025-05-12', '2025-05-12', '2025-05-15', 0.26],
      ['2025-08-11', '2025-08-11', '2025-08-14', 0.26],
      ['2025-11-10', '2025-11-10', '2025-11-13', 0.26],
      ['2026-02-09', '2026-02-09', '2026-02-12', 0.26],
      ['2026-05-11', '2026-05-11', '2026-05-14', 0.27],
      ['2026-08-10', '2026-08-10', '2026-08-13', 0.27],
    ].map(([exDate, recordDate, paymentDate, amount]) => ({
      exDate,
      recordDate,
      paymentDate,
      amount,
      frequency: 'Quarterly',
    })),
  );
  // Float noise (0.270000011) is stripped; the oldest row is split-adjusted (0.77 / 4).
  assert.deepEqual(aapl.dividends[0], {
    exDate: '2019-11-07',
    recordDate: '2019-11-11',
    paymentDate: '2019-11-14',
    amount: 0.1925,
    frequency: 'Quarterly',
  });
});

test('O: 84 monthly rows, with the 4-decimal amounts as declared', () => {
  const o = normalizeTicker('NYSE:O');
  assert.equal(o.dividends.length, 84);
  assert.ok(o.dividends.every((row) => row.frequency === 'Monthly'));
  assert.equal(o.dividends[0].exDate, '2019-10-31');
  assert.deepEqual(o.dividends.at(-1), {
    exDate: '2026-09-30',
    recordDate: '2026-09-30',
    paymentDate: '2026-10-15',
    amount: 0.2715,
    frequency: 'Monthly',
  });
});

test('TM: a declared row without a payment date keeps null', () => {
  const tm = normalizeTicker('NYSE:TM', tmValues);
  assert.equal(tm.groups.dividends, 'ok');
  assert.equal(tm.groups.earnings, 'absent', 'that run asked for dividend fields only');
  const newest = tm.dividends.at(-1)!;
  assert.equal(newest.exDate, '2026-09-30');
  assert.equal(newest.paymentDate, null);
  assert.equal(newest.recordDate, '2026-09-30');
  assert.equal(newest.frequency, 'Semi-Annual');
  assert.equal(tm.dividends.length, 14);
  assert.ok(tm.dividends.some((row) => row.frequency === 'Other'));
});

test('MSFT: the declared row after today is kept, last', () => {
  const msft = normalizeTicker('NASDAQ:MSFT');
  assert.deepEqual(msft.dividends.slice(-2), [
    {
      exDate: '2026-08-20',
      recordDate: '2026-08-20',
      paymentDate: '2026-09-10',
      amount: 0.91,
      frequency: 'Quarterly',
    },
    {
      exDate: '2026-11-19',
      recordDate: '2026-11-19',
      paymentDate: '2026-12-10',
      amount: 0.98,
      frequency: 'Quarterly',
    },
  ]);
});

test('AAOI forward ratios: the gallery 66 Annual cells and 11 Quarterly P/S cells', () => {
  const { forward } = normalizeTicker('NASDAQ:AAOI');
  assert.equal(forward.annualPeriods[0], '2010');
  assert.equal(forward.annualPeriods.at(-1), '2025');
  assert.equal(forward.quarterlyPeriods.length, 32);
  assert.equal(forward.quarterlyPeriods[0], '2018-Q3');
  const toCell = (value: number | null | undefined): number | null =>
    value === null || value === undefined ? null : Number(value.toFixed(2));
  const from2015 = forward.annualPeriods.indexOf('2015');
  // probe-forward §3, 2015 … 2025. EV/EBITDA 2019 is "3.13 K" in the gallery: 3,127.01 at this
  // capture, 3,128.6 in the probe two hours earlier.
  const annual = {
    'price-to-sales': [1.09, 1.07, 2.82, 1.6, 1.01, 0.88, 0.62, 0.23, 2.48, 3.38, 2.0],
    'price-to-earnings': [13.06, 5.18, 36.75, null, null, null, null, null, null, null, null],
    'price-to-book': [1.54, 1.35, 2.1, 0.99, 1.03, 0.86, 0.63, 0.34, 5.54, 8.67, 4.82],
    'enterprise-value-to-ebitda': [
      14.04,
      3.37,
      16.1,
      null,
      3127.01,
      null,
      null,
      null,
      null,
      null,
      21.97,
    ],
    'enterprise-value-to-ebit': [
      12.32,
      4.07,
      51.8,
      null,
      null,
      null,
      null,
      null,
      null,
      null,
      41.36,
    ],
    'enterprise-value-to-revenue': [
      1.18, 1.05, 2.7, 1.76, 1.33, 1.38, 1.11, 0.76, 2.74, 3.63, 2.03,
    ],
  } as const;
  let cells = 0;
  for (const [ratio, expected] of Object.entries(annual)) {
    const series = forward.annual[ratio as keyof typeof annual];
    assert.ok(series, `${ratio} is not published`);
    assert.equal(series.length, forward.annualPeriods.length);
    assert.deepEqual(series.slice(from2015, from2015 + 11).map(toCell), expected, ratio);
    cells += expected.length;
  }
  assert.equal(cells, 66);
  const quarterlyPriceToSales = forward.quarterly['price-to-sales']!;
  assert.equal(forward.quarterlyPeriods.at(-11), '2023-Q4');
  assert.deepEqual(
    quarterlyPriceToSales.slice(-11).map(toCell),
    [2.82, 1.74, 0.89, 1.42, 3.71, 1.49, 2.43, 2.2, 2.35, 4.57, 6.6],
  );
  // AAOI has no quarterly BVPS estimates: TradingView fills P/B fwd only on Q4 columns.
  assert.deepEqual(forward.quarterly['price-to-book']!.slice(-11).map(toCell), [
    5.54,
    null,
    null,
    null,
    8.67,
    null,
    null,
    null,
    4.82,
    null,
    null,
  ]);
});

test('NTM estimates: AAPL book value per share is the next four quarters, AAOI has none', () => {
  const aapl = normalizeTicker('NASDAQ:AAPL');
  // 7.808211 + 9.063365 + 9.971307 + 10.36794; 340.42 / 37.2108 = 9.148 = price_book_fwd_current.
  assert.equal(aapl.forward.ntm['book-value-per-share'], 37.210823);
  assert.deepEqual(Object.keys(aapl.forward.ntm), [
    'revenue',
    'eps',
    'ebitda',
    'ebit',
    'book-value-per-share',
  ]);
  const aaoi = normalizeTicker('NASDAQ:AAOI');
  assert.deepEqual(aaoi.forward.ntm, {
    revenue: 1_830_095_430,
    eps: 2.469354,
    ebitda: 336_853_000,
    ebit: 268_663_250,
    'book-value-per-share': null,
  });
  // Three upcoming quarters are not four.
  const values = readValues('NASDAQ:AAPL');
  const estimates = values.book_value_per_share_estimates_fq_h as { IsReported: boolean }[];
  const reported = estimates.filter((entry) => entry.IsReported);
  const upcoming = estimates.filter((entry) => !entry.IsReported);
  const short = normalizeTicker('NASDAQ:AAPL', {
    ...values,
    book_value_per_share_estimates_fq_h: [...reported, ...upcoming.slice(0, 3)],
  });
  assert.equal(short.forward.ntm['book-value-per-share'], null);
});

test('group status: ok with entries, none when published empty, absent when missing', () => {
  assert.equal(normalizeTicker('NASDAQ:AAOI').groups.dividends, 'none');
  assert.deepEqual(normalizeTicker('NASDAQ:AAOI').dividends, []);
  // NASDAQ:ZZZZQX answered `no_such_symbol` with an empty `v`.
  assert.deepEqual(normalizeTradingViewQuote('NASDAQ:ZZZZQX', {}), {
    document: null,
    groups: { earnings: 'absent', reportDates: 'absent', forward: 'absent', dividends: 'absent' },
  });
  // One key field published with entries is enough for `earnings`.
  const revenueOnly = normalizeTradingViewQuote('NYSE:X', {
    earnings_fy_h: [],
    revenues_fy_h: [{ FiscalPeriod: '2025', Actual: 1, Estimate: 1, IsReported: true }],
  });
  assert.equal(revenueOnly.groups.earnings, 'ok');
  assert.deepEqual(revenueOnly.document?.annualEarnings, []);
  // Every group none or absent: no document, but the groups still read.
  const empty = normalizeTradingViewQuote('NYSE:X', {
    earnings_fy_h: [],
    dividend_ex_date_h: [],
    fiscal_period_fy_h: null,
  });
  assert.deepEqual(empty, {
    document: null,
    groups: { earnings: 'none', reportDates: 'absent', forward: 'absent', dividends: 'none' },
  });
});

test('misaligned dividend arrays throw instead of pairing one date with another amount', () => {
  const values = readValues('NASDAQ:AAPL');
  const recordDates = values.dividend_record_date_h as number[];
  assert.throws(
    () =>
      normalizeTradingViewQuote('NASDAQ:AAPL', {
        ...values,
        dividend_record_date_h: recordDates.slice(1),
      }),
    /misaligned \(dividend_ex_date_h 28, dividend_record_date_h 27,/,
  );
  const { dividend_payment_date_h: _omitted, ...withoutPayments } = values;
  assert.throws(
    () => normalizeTradingViewQuote('NASDAQ:AAPL', withoutPayments),
    /dividend_payment_date_h absent/,
  );
});

test('the text depends only on the values: frame order and key order change nothing', () => {
  for (const ticker of valuesByTicker.keys()) {
    const expected = JSON.stringify(normalizeTradingViewQuote(ticker, readValues(ticker)));
    const reversedFrames = mergeValues([...quoteFrames].reverse()).get(ticker)!;
    assert.equal(
      JSON.stringify(normalizeTradingViewQuote(ticker, reversedFrames)),
      expected,
      `${ticker}: qsd order`,
    );
    const shuffled = Object.fromEntries(Object.entries(readValues(ticker)).reverse());
    assert.equal(
      JSON.stringify(normalizeTradingViewQuote(ticker, shuffled)),
      expected,
      `${ticker}: key order`,
    );
  }
});

test('golden SHA-256 of every captured document', () => {
  // A changed hash means a changed stored text: every ready document would be rewritten once.
  const golden: Record<string, string> = {
    'NASDAQ:AAOI': 'aa7741be2d6a8f903f4a1fc9f0ef1db493c297fae027050f6792d25f04a566ff',
    'NASDAQ:AAPL': '585f5b5666684acef9a62ab523ee3a944f2bc3df947b4eeb6b41ecebd35916b2',
    'NASDAQ:GOOGL': '5e9ecaeb95c8cf2f56b759e87fa8de3bac96047a4597b5a48ec1db0f10937c4a',
    'NASDAQ:MNST': '88647828d621186d8de06f9fd5a65654f06d76c64d7c3943a7309c04e9fe5c94',
    'NASDAQ:MSFT': '0d646d8a5616fe2a9b1575025e48a2c370e41896df56d54d21d9e89d329ad4a7',
    'NASDAQ:NVDA': '12bee08514a4a8335bb3accf44ceb118fde422133881d960dbb56a4121066072',
    'NYSE:BH': '28ea52d8b95fda5053a001245b3403250cdf89c98c7f6fa919050414a7b3bfbe',
    'NYSE:BRK.B': 'eca9217b10911db7486dd5f3241ba5d4f9c053a27a58535d2924ecbb087b72e5',
    'NYSE:JPM': '81dee618a2b3f39d8232aab54cc06ffd712d130ee1cae8eea741d4894746a7dc',
    'NYSE:KO': 'b4c40bf95c44e30a2980edef073c65d6ce99f4ddc2d9a0602f64a1c16a1d92a3',
    'NYSE:O': 'c2abfcf24bcb4095aecd2ea1b9030bf2c9fbff7ab482a17ba179a6515a5a35b9',
    'NYSE:RIO': '0a034347f85df64cab8703733db358cbb0ffa0cdfc24a3c1eef1fb704934bb8e',
    'NYSE:TSM': '44e9e25ae3b0d8a196c467ac6d4e238678d7ffee22507c2cf0495211c4fe28bf',
  };
  const actual = Object.fromEntries(
    [...valuesByTicker.keys()]
      .sort()
      .map((ticker) => [
        ticker,
        sha256(normalizeTradingViewQuote(ticker, readValues(ticker)).document),
      ]),
  );
  assert.deepEqual(actual, golden);
});
