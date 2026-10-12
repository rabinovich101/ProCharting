import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import type {
  TradingViewQuoteDocument,
  TradingViewSegmentBreakdown,
} from '../../../packages/scanner-core/src/financials/document.ts';
import {
  normalizeTradingViewQuote,
  readTradingViewQuoteAsOf,
} from '../../../packages/scanner-core/src/financials/normalize-tradingview-quote.ts';
import { TRADINGVIEW_QUOTE_FIELDS } from '../../../packages/scanner-core/src/financials/tradingview-quote-fields.ts';
import { decodeQuoteFrames } from '../src/tradingview-quote-frames.ts';

type CaptureTimeline = { dir: 'in' | 'out'; text: string }[];

const readCapture = (name: string): unknown =>
  JSON.parse(readFileSync(new URL(`./fixtures/financials/${name}`, import.meta.url), 'utf8'));

/**
 * One live quote session of 2026-10-11 with the 34 Phase 4 fields (`timeline`), and the dividends
 * probe's run for NYSE:TM (`dividendTypes`). `provenance` in the file.
 */
const capture = readCapture('tradingview-quote-frames.json') as {
  timeline: CaptureTimeline;
  dividendTypes: { messages: string[] };
};

/**
 * One live quote session of 2026-10-12 with all 40 fields (content revision 2). Its business
 * descriptions are length-preserving stand-ins (`provenance` in the file).
 */
const revisionTwoCapture = readCapture('tradingview-quote-frames-revision-2.json') as {
  timeline: CaptureTimeline;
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

const readReceived = (timeline: CaptureTimeline): string[] =>
  timeline.filter((entry) => entry.dir === 'in').map((entry) => entry.text);

const quoteFrames = readQuoteFrames(readReceived(capture.timeline));
const valuesByTicker = mergeValues(quoteFrames);
const tmValues = mergeValues(readQuoteFrames(capture.dividendTypes.messages)).get('NYSE:TM')!;
const revisionTwoFrames = readQuoteFrames(readReceived(revisionTwoCapture.timeline));
const revisionTwoValuesByTicker = mergeValues(revisionTwoFrames);

const readValues = (ticker: string): Record<string, unknown> => {
  const values = valuesByTicker.get(ticker);
  assert.ok(values, `${ticker} is not in the capture`);
  return values;
};

const readRevisionTwoValues = (ticker: string): Record<string, unknown> => {
  const values = revisionTwoValuesByTicker.get(ticker);
  assert.ok(values, `${ticker} is not in the revision-2 capture`);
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

const readSetFields = (timeline: CaptureTimeline): string[] => {
  const setFields = timeline
    .filter((entry) => entry.dir === 'out')
    .flatMap((entry) => readPayloads([entry.text]))
    .map((payload) => JSON.parse(payload) as { m: string; p: string[] })
    .find((message) => message.m === 'quote_set_fields');
  assert.ok(setFields);
  return setFields.p.slice(1);
};

test('the revision-2 capture asked for exactly TRADINGVIEW_QUOTE_FIELDS; 2026-10-11 the first 34', () => {
  assert.equal(TRADINGVIEW_QUOTE_FIELDS.length, 40);
  assert.deepEqual(TRADINGVIEW_QUOTE_FIELDS.slice(34), [
    'ceo',
    'founded',
    'web_site_url',
    'business_description',
    'revenue_seg_by_business_h',
    'revenue_seg_by_region_h',
  ]);
  assert.deepEqual(
    readSetFields(revisionTwoCapture.timeline),
    [...TRADINGVIEW_QUOTE_FIELDS],
    'the field list changed: recapture tradingview-quote-frames-revision-2.json',
  );
  // The list is append-only: the Phase 4 capture asked for its first 34 names, in order.
  assert.deepEqual(readSetFields(capture.timeline), TRADINGVIEW_QUOTE_FIELDS.slice(0, 34));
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

test('groups are always the four Phase 4 groups: the blocks never enter them', () => {
  // `readQuoteGroups` (financials-sources-db.ts) takes any key, and I7 reads every one it finds.
  for (const [ticker, values] of [...valuesByTicker, ...revisionTwoValuesByTicker]) {
    const { document, groups } = normalizeTradingViewQuote(ticker, values);
    assert.deepEqual(Object.keys(groups), ['earnings', 'reportDates', 'forward', 'dividends']);
    if (document !== null) assert.deepEqual(Object.keys(document.groups), Object.keys(groups));
  }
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
  for (const [frames, merged] of [
    [quoteFrames, valuesByTicker],
    [revisionTwoFrames, revisionTwoValuesByTicker],
  ] as const) {
    for (const [ticker, values] of merged) {
      const expected = JSON.stringify(normalizeTradingViewQuote(ticker, values));
      const reversedFrames = mergeValues([...frames].reverse()).get(ticker)!;
      assert.equal(
        JSON.stringify(normalizeTradingViewQuote(ticker, reversedFrames)),
        expected,
        `${ticker}: qsd order`,
      );
      const shuffled = Object.fromEntries(Object.entries(values).reverse());
      assert.equal(
        JSON.stringify(normalizeTradingViewQuote(ticker, shuffled)),
        expected,
        `${ticker}: key order`,
      );
    }
  }
});

test('golden SHA-256 of every captured document', () => {
  // A changed hash means a changed stored text: every ready document would be rewritten once.
  // 2026-10-11: revision 2 with both blocks `absent` (those fields were not asked for).
  const golden: Record<string, string> = {
    'NASDAQ:AAOI': '1a9900dc1e8e24eccd90deacd7d2558496c453373b2c1a77ac7c0c40bc73fda3',
    'NASDAQ:AAPL': '604ab0e560bb3bf7f20ab60a3c5daf16e59b516a3495ef276a9e6576208b05e0',
    'NASDAQ:GOOGL': '1c6645f845fcc53a3f585d79571b84b3577f5897cae1f32dae41410aa7eab758',
    'NASDAQ:MNST': '76f5e92a070104b3dfb04510ddf8b40f47cc53872a7588269a90d02efa8762e5',
    'NASDAQ:MSFT': 'a13c75ac264da8241397f70653a40dfc5343c75626142a25f10db39f3f86efaf',
    'NASDAQ:NVDA': 'e6b170078d4bc21c8a0232b0dffcfe45d15b2b13f05a9cdca31649cadd183d0e',
    'NYSE:BH': '436d3a321a7d9aaf02f95639a38e3ff0cf1254984940c1f3a89df9a352591810',
    'NYSE:BRK.B': '05766a6e64c59d463e198ea91762f548427497958a143f014bbd2c9f01d20eb8',
    'NYSE:JPM': '30b296ac18271228c122e6500928e12506d98407e30b30e1d203f08a334a9e8d',
    'NYSE:KO': '36b5d8cbf44e47b6b984d9e7c6f37f9f8f04b9f75a51596016166190abdfcec6',
    'NYSE:O': 'e26935dd2dc1e5a8d5e54723bc322bc221741fb1ecb1ae3276b3cfc26ab0076e',
    'NYSE:RIO': 'e4aa6a2be57dd80522caa04d7020ee27ba4a6c7b339379e87255182bc183298b',
    'NYSE:TSM': '36b81563bd83080adec13240faab91030d642e50434ee7a95d25ac20b2d2e2a7',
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

test('golden SHA-256 of every document in the revision-2 capture', () => {
  const golden: Record<string, string> = {
    'AMEX:SPY': '88642aa8b1115b1465f668f81e3abc5f91615908932a2ec21699a8057f0d97d4',
    'NASDAQ:AAOI': 'a7df0ee97b20a5e4befacbb275bd4ec88cc7eea9ce1988eeb9f49077c7e63318',
    'NASDAQ:AAPL': '687711b580b7970b06fdb001169ca347fd74530ba367f6a5ea4acce48a9f1f39',
    'NASDAQ:GOOGL': 'd647cfe024cbf8af25a8521394006eed7548feada029f191b16647da96c6db49',
    'NASDAQ:MNST': '3f82fcf82a53e10ee2c5ef390b3daa1e702ee97c63d4cce90f52b42353216e0e',
    'NASDAQ:NVDA': '1095d6322869962fcb728c3cb5384c849b4acabf76a5073d2787555e023c76be',
    'NYSE:B': '830870b08dee9071fb2c3f7066137b9712f8747aa3802b700f4880880b133813',
    'NYSE:BRK.B': '66aac3442565d4de6c582810e4096eea25bc3475abf1e0c4941319f9f066dd4c',
    'NYSE:JPM': 'fbf8ffbbef5b6cf54f6efeb9286c49b5720a3e6ff7089cd139e7193aefe0e78c',
    'NYSE:KO': '55ec76ea4df4d5b640d20f52da9166002a56bf3f5ce77380e6cce98c99227baf',
    'NYSE:MAIN': 'd9557381bd2b39d43726471de860754f1d3f27fe24348a00c8c5f1f4ed4a8a6c',
    'NYSE:MFG': 'd0963111e3926ca07dd2c1b14590d6bc1d58c81dc0af700a95fcaaf9e03dbc3d',
    'NYSE:ORCL': '53a5c77ac333e0caba93a667ef312eac880f70592acd2030394e2dbdcd3e4813',
    'NYSE:TSM': '4b1fd79e99330b3aa2ef8780b06866626677dea6568f71b74efeb0f658d5a076',
    'NYSE:XOM': 'a182befcc5bda281d36c57b8292c1780ef9c043169358d5a7b94807950a44fee',
    'OTC:IDCBF': '70f323a689c2e2156d901431c028ef0e50296d7c4d843ca1c4a6442633bcd12b',
  };
  const actual = Object.fromEntries(
    [...revisionTwoValuesByTicker.keys()]
      .sort()
      .map((ticker) => [
        ticker,
        sha256(normalizeTradingViewQuote(ticker, readRevisionTwoValues(ticker)).document),
      ]),
  );
  assert.deepEqual(actual, golden);
});

// ---------------------------------------------------------------------------------------------
// Profile and segments (content revision 2), from the 2026-10-12 capture
// ---------------------------------------------------------------------------------------------

const normalizeRevisionTwo = (ticker: string): TradingViewQuoteDocument =>
  normalizeTicker(ticker, readRevisionTwoValues(ticker));

const readSegments = (ticker: string, side: 'bySource' | 'byCountry') => {
  const segments = normalizeRevisionTwo(ticker).segments;
  assert.ok(segments, `${ticker} has no segments block`);
  return segments[side];
};

/** A label's value in one year, `undefined` when the label is not a series. */
const readSegmentValue = (
  breakdown: TradingViewSegmentBreakdown,
  label: string,
  period: string,
): number | null | undefined =>
  breakdown.series.find((series) => series.label === label)?.values[
    breakdown.periods.indexOf(period)
  ];

/** The gallery's table cell: two decimals with a K, M or B unit, "—" when missing. */
const toGalleryCell = (value: number | null): string => {
  if (value === null) return '—';
  const magnitude = Math.abs(value);
  if (magnitude >= 1e9) return `${(value / 1e9).toFixed(2)} B`;
  if (magnitude >= 1e6) return `${(value / 1e6).toFixed(2)} M`;
  return `${(value / 1e3).toFixed(2)} K`;
};

/** "Label: cell, cell, …" per series, the cells of `from` to `to` (labels) as the gallery prints them. */
const readGalleryRows = (
  breakdown: TradingViewSegmentBreakdown,
  from: string,
  to: string,
): string[] => {
  const first = breakdown.periods.indexOf(from);
  const last = breakdown.periods.indexOf(to);
  assert.ok(first !== -1 && last >= first, `${from}–${to}`);
  return breakdown.series.map(
    (series) =>
      `${series.label}: ${series.values
        .slice(first, last + 1)
        .map(toGalleryCell)
        .join(', ')}`,
  );
};

test('both blocks are written after dividends, in a fixed key order, at revision 2', () => {
  const aaoi = normalizeRevisionTwo('NASDAQ:AAOI');
  assert.equal(aaoi.contentRevision, 2);
  assert.deepEqual(Object.keys(aaoi).slice(-3), ['dividends', 'profile', 'segments']);
  assert.deepEqual(Object.keys(aaoi.profile!), ['status', 'ceo', 'founded', 'website', 'about']);
  assert.deepEqual(Object.keys(aaoi.segments!), ['bySource', 'byCountry']);
  assert.deepEqual(Object.keys(aaoi.segments!.bySource), ['status', 'periods', 'series']);
  assert.deepEqual(Object.keys(aaoi.segments!.bySource.series[0]), ['label', 'values']);
  // The 2026-10-11 capture never asked for the fields: both blocks read `absent`.
  const phase4 = normalizeTicker('NASDAQ:AAOI');
  assert.deepEqual(phase4.profile, {
    status: 'absent',
    ceo: null,
    founded: null,
    website: null,
    about: null,
  });
  assert.deepEqual(phase4.segments, {
    bySource: { status: 'absent', periods: [], series: [] },
    byCountry: { status: 'absent', periods: [], series: [] },
  });
});

test('AAOI profile: founded, the CEO as spelled, the website as a URL, About trimmed', () => {
  const { about, ...facts } = normalizeRevisionTwo('NASDAQ:AAOI').profile!;
  assert.deepEqual(facts, {
    status: 'ok',
    ceo: 'Chih Hsiang Lin',
    founded: 1997,
    // `web_site_url` "http://www.ao-inc.com" as `new URL().href`: TradingView's link form.
    website: 'http://www.ao-inc.com/',
  });
  // The capture's About is a stand-in of the same length as TradingView's text.
  assert.equal(about?.length, 427);
  assert.equal(about, about?.trim());
});

test('AAOI By source: 16 years, 5 series in order, every value as published', () => {
  const bySource = readSegments('NASDAQ:AAOI', 'bySource');
  assert.equal(bySource.status, 'ok');
  assert.deepEqual(
    bySource.periods,
    Array.from({ length: 16 }, (_, index) => String(2010 + index)),
  );
  // TradingView's float, kept: no rounding.
  assert.equal(readSegmentValue(bySource, 'Cable Television', '2010'), 32_959_000.000000004);
  // The gallery's 60 cells (2014–2025).
  const cells = readGalleryRows(bySource, '2014', '2025');
  assert.deepEqual(cells, [
    'Cable Television: 47.39 M, 53.67 M, 43.57 M, 60.76 M, 51.70 M, 37.33 M, 37.94 M, 94.27 M, 118.17 M, 59.94 M, 87.71 M, 245.12 M',
    'Data Center: 64.45 M, 123.29 M, 201.31 M, 306.71 M, 200.24 M, 143.56 M, 173.44 M, 97.46 M, 77.09 M, 141.21 M, 148.53 M, 195.65 M',
    'Telecom: —, —, 12.94 M, 12.90 M, 13.16 M, 8.43 M, 21.09 M, 16.25 M, 24.73 M, 13.83 M, 10.98 M, 13.73 M',
    'Fiber-to-the-Home and Other: 13.59 M, 2.46 M, 1.57 M, 490.00 K, 818.00 K, 190.00 K, 110.00 K, 957.00 K, 129.00 K, 56.00 K, 3.00 K, 1.21 M',
    'Other: 5.02 M, 10.48 M, 1.33 M, 1.47 M, 1.55 M, 1.36 M, 2.04 M, 2.63 M, 2.70 M, 2.60 M, 2.14 M, —',
  ]);
  // The years before the gallery's window, locked on TradingView's logged-out page.
  assert.deepEqual(readGalleryRows(bySource, '2010', '2013'), [
    'Cable Television: 32.96 M, 38.94 M, 49.84 M, 47.30 M',
    'Data Center: —, 14.00 K, 5.29 M, 19.30 M',
    'Telecom: —, —, —, —',
    'Fiber-to-the-Home and Other: 1.97 M, 3.31 M, 3.69 M, 4.40 M',
    'Other: 5.56 M, 5.57 M, 4.60 M, 7.30 M',
  ]);
});

test("AAOI By country 2015 is TradingView's, not the 10-K's", () => {
  const byCountry = readSegments('NASDAQ:AAOI', 'byCountry');
  assert.deepEqual(
    byCountry.series.map((series) => series.label),
    ['China', 'Taiwan', 'United States'],
  );
  assert.deepEqual(
    byCountry.series.map((series) => series.values[byCountry.periods.indexOf('2015')]),
    [20_641_000, 115_265_000, 53_997_000],
  );
});

test("AAPL By source: 13 series, and the gallery's 91 cells for 2019–2025", () => {
  const bySource = readSegments('NASDAQ:AAPL', 'bySource');
  assert.equal(bySource.series.length, 13);
  assert.equal(bySource.periods.at(-1), '2025');
  const none = '—, —, —, —, —, —, —';
  assert.deepEqual(readGalleryRows(bySource, '2019', '2025'), [
    'iPhone: 142.38 B, 137.78 B, 191.97 B, 205.49 B, 200.58 B, 201.18 B, 209.59 B',
    'Services: 46.29 B, 53.77 B, 68.42 B, 78.13 B, 85.20 B, 96.17 B, 109.16 B',
    'Wearables, Home and Accessories: 24.48 B, 30.62 B, 38.37 B, 41.24 B, 39.84 B, 37.01 B, 35.69 B',
    'Mac: 25.74 B, 28.62 B, 35.19 B, 40.18 B, 29.36 B, 29.98 B, 33.71 B',
    'iPad: 21.28 B, 23.72 B, 31.86 B, 29.29 B, 28.30 B, 26.69 B, 28.02 B',
    `Other Products: ${none}`,
    `Accessories: ${none}`,
    `iPod: ${none}`,
    `Mac Portables: ${none}`,
    `Other Music Related Products and Services: ${none}`,
    `Mac Desktops: ${none}`,
    `Software, Service, and Other Net Sales: ${none}`,
    `Peripherals and Other Hardware: ${none}`,
  ]);
});

test("series order is TradingView's measured legend order, negative-only labels last", () => {
  // The legends of TradingView's Segments tab (logged out, 2026-10-12), every year included.
  const legends: Record<string, Record<'bySource' | 'byCountry', string[]>> = {
    'NYSE:JPM': {
      bySource: [
        'Commercial & Investment Bank',
        'Consumer & Community Banking',
        'Asset & Wealth Management',
        'Corporate Segment',
        'Corporate & Investment Bank',
        'Commercial Banking',
        'Corporate/Private Equity',
        // Negative every year but 2012: it enters at 2012's place, not at 2025's.
        'Reconciling Items',
        'Retail Financial Services',
        'Investment Bank',
        'Card Services and Auto',
        'Treasury and Security Services',
      ],
      byCountry: [
        'North America',
        'Europe/Middle East/Africa',
        'Asia-Pacific',
        'Latin America/Caribbean',
        'Other',
      ],
    },
    'NYSE:KO': {
      bySource: ['Concentrate', 'Finished Product', 'Nonalcoholic Beverages'],
      byCountry: [
        'United States',
        'Europe, Middle East & Africa',
        'Latin America',
        'Global',
        'Asia Pacific',
        'North America',
        'Corporate',
        'Europe',
        'Eurasia & Africa',
        'European Union',
        'Africa',
        'Eurasia',
        'North Asia, Eurasia and Middle East',
        'East, South Asia and Pacific Rim',
      ],
    },
    'NASDAQ:AAPL': {
      bySource: [
        'iPhone',
        'Services',
        'Wearables, Home and Accessories',
        'Mac',
        'iPad',
        'Other Products',
        'Accessories',
        'iPod',
        'Mac Portables',
        'Other Music Related Products and Services',
        'Mac Desktops',
        'Software, Service, and Other Net Sales',
        'Peripherals and Other Hardware',
      ],
      byCountry: [
        'United States',
        'Europe',
        'Greater China',
        'Rest of Asia Pacific',
        'Japan',
        'Americas',
        'Global',
        'Other Countries',
      ],
    },
    'NASDAQ:NVDA': {
      bySource: [
        'Compute & Networking',
        'Graphics',
        'Graphics Processing Unit',
        'Tegra Processor',
        'All Other',
        'Professional Solutions',
        'Media and Communications Processors',
      ],
      byCountry: [
        'United States',
        'Taiwan',
        'China (Including Hong Kong)',
        'Other',
        'Singapore',
        'Other Asia Pacific',
        'Europe',
      ],
    },
    'NYSE:TSM': {
      bySource: ['Wafer', 'Other', 'Foundry'],
      byCountry: [
        'United States',
        'China',
        'Taiwan',
        'Japan',
        'Europe, Middle East and Africa',
        'Other',
        'Asia',
        'North America & Others',
      ],
    },
    'NASDAQ:AAOI': {
      bySource: [
        'Cable Television',
        'Data Center',
        'Telecom',
        'Fiber-to-the-Home and Other',
        'Other',
      ],
      byCountry: ['China', 'Taiwan', 'United States'],
    },
  };
  // Stored as published; TradingView leaves these out of its legend (negative in every year).
  const negativeOnly: Record<string, string[]> = {
    'NYSE:TSM byCountry': ['Adjustments & Elimination'],
  };
  for (const [ticker, sides] of Object.entries(legends)) {
    for (const side of ['bySource', 'byCountry'] as const) {
      const label = `${ticker} ${side}`;
      assert.deepEqual(
        readSegments(ticker, side).series.map((series) => series.label),
        [...sides[side], ...(negativeOnly[label] ?? [])],
        label,
      );
    }
  }
});

test('JPM: negative values are stored as published; NVDA: the year ending January 2026 is "2025"', () => {
  const bySource = readSegments('NYSE:JPM', 'bySource');
  assert.equal(readSegmentValue(bySource, 'Reconciling Items', '2025'), -3_134_000_000);
  assert.ok(readSegmentValue(bySource, 'Reconciling Items', '2012')! > 0);
  assert.equal(readSegmentValue(bySource, 'Corporate Segment', '2020'), -1_176_000_000);
  const nvda = readSegments('NASDAQ:NVDA', 'bySource');
  assert.equal(nvda.periods.at(-1), '2025');
  assert.equal(readSegmentValue(nvda, 'Compute & Networking', '2025'), 193_479_000_000);
});

test("TSM: TradingView's converted fractions are kept, not rounded", () => {
  const bySource = readSegments('NYSE:TSM', 'bySource');
  assert.equal(readSegmentValue(bySource, 'Wafer', '2025'), 105_019_629_885.07999);
  const byCountry = readSegments('NYSE:TSM', 'byCountry');
  assert.equal(readSegmentValue(byCountry, 'United States', '2025'), 90_968_206_295.1618);
});

test('MFG By source: values only for 2006–2013, the later years kept empty, status ok', () => {
  const bySource = readSegments('NYSE:MFG', 'bySource');
  assert.equal(bySource.status, 'ok');
  assert.equal(bySource.periods.length, 20);
  assert.equal(bySource.periods.at(-1), '2025');
  const from2014 = bySource.periods.indexOf('2014');
  for (const series of bySource.series) {
    assert.ok(
      series.values.slice(from2014).every((value) => value === null),
      series.label,
    );
  }
});

test('IDCBF: no 2023 year, an empty 2025, and no CEO', () => {
  const idcbf = normalizeRevisionTwo('OTC:IDCBF');
  for (const side of ['bySource', 'byCountry'] as const) {
    const breakdown = idcbf.segments![side];
    assert.equal(breakdown.periods.includes('2023'), false, side);
    assert.deepEqual(breakdown.periods.slice(-3), ['2022', '2024', '2025'], side);
    assert.ok(
      breakdown.series.every((series) => series.values.at(-1) === null),
      side,
    );
  }
  assert.equal(idcbf.profile?.ceo, null);
  assert.equal(idcbf.profile?.status, 'ok');
});

test('XOM has no founded year or website; ORCL no CEO; each profile stays ok', () => {
  const xom = normalizeRevisionTwo('NYSE:XOM').profile!;
  assert.deepEqual(
    [xom.status, xom.ceo, xom.founded, xom.website],
    ['ok', 'Darren W. Woods', null, null],
  );
  const orcl = normalizeRevisionTwo('NYSE:ORCL').profile!;
  assert.deepEqual(
    [orcl.status, orcl.ceo, orcl.founded, orcl.website],
    ['ok', null, 1977, 'http://www.oracle.com/'],
  );
});

test('SPY: no segment fields, a profile, and a document because its dividends are ok', () => {
  const { document, groups } = normalizeTradingViewQuote(
    'AMEX:SPY',
    readRevisionTwoValues('AMEX:SPY'),
  );
  assert.deepEqual(groups, {
    earnings: 'absent',
    reportDates: 'absent',
    forward: 'absent',
    dividends: 'ok',
  });
  assert.ok(document);
  assert.deepEqual(document.segments, {
    bySource: { status: 'absent', periods: [], series: [] },
    byCountry: { status: 'absent', periods: [], series: [] },
  });
  assert.equal(document.profile?.status, 'ok');
  assert.equal(document.profile?.ceo, null);
});

test('the profile rejects what it cannot show safely: URLs, years and text', () => {
  const profileOf = (values: Record<string, unknown>) =>
    normalizeTicker('NASDAQ:AAOI', { ...readRevisionTwoValues('NASDAQ:AAOI'), ...values }).profile!;
  const websites: [unknown, string | null][] = [
    ['javascript:alert(1)', null],
    ['http://user:secret@example.com', null],
    ['https://user@example.com/', null],
    ['ftp://example.com', null],
    ['data:text/html,x', null],
    ['www.example.com', null],
    ['', null],
    [42, null],
    [null, null],
    ['  HTTP://WWW.Example.COM/About  ', 'http://www.example.com/About'],
    ['https://example.com', 'https://example.com/'],
  ];
  for (const [web_site_url, website] of websites) {
    assert.equal(profileOf({ web_site_url }).website, website, String(web_site_url));
  }
  const years: [unknown, number | null][] = [
    [1997, 1997],
    [1, 1],
    [9999, 9999],
    [0, null],
    [10_000, null],
    [-5, null],
    [1997.5, null],
    ['1997', null],
    [Number.NaN, null],
    [null, null],
  ];
  for (const [founded, expected] of years) {
    assert.equal(profileOf({ founded }).founded, expected, String(founded));
  }
  assert.equal(profileOf({ ceo: '  Chih Hsiang Lin ' }).ceo, 'Chih Hsiang Lin');
  assert.equal(profileOf({ ceo: '   ' }).ceo, null);
  assert.equal(profileOf({ ceo: ['x'] }).ceo, null);
  // The status reads the description alone.
  for (const [business_description, status, about] of [
    ['  An about text.  ', 'ok', 'An about text.'],
    ['   ', 'none', null],
    [17, 'none', null],
    [null, 'absent', null],
    [undefined, 'absent', null],
  ] as const) {
    const profile = profileOf({ business_description });
    assert.deepEqual(
      [profile.status, profile.about],
      [status, about],
      String(business_description),
    );
  }
  const { business_description: _omitted, ...withoutDescription } =
    readRevisionTwoValues('NASDAQ:AAOI');
  const missing = normalizeTicker('NASDAQ:AAOI', withoutDescription).profile!;
  assert.deepEqual([missing.status, missing.ceo], ['absent', 'Chih Hsiang Lin']);
});

test('segments: hostile or odd arrays are read by the rules, never trusted', () => {
  const breakdownOf = (revenue_seg_by_business_h: unknown) =>
    normalizeTicker('NASDAQ:AAOI', {
      ...readRevisionTwoValues('NASDAQ:AAOI'),
      revenue_seg_by_business_h,
    }).segments!.bySource;
  assert.deepEqual(breakdownOf(null), { status: 'absent', periods: [], series: [] });
  assert.deepEqual(breakdownOf(undefined), { status: 'absent', periods: [], series: [] });
  assert.deepEqual(breakdownOf({ date: 2025 }), { status: 'none', periods: [], series: [] });
  assert.deepEqual(breakdownOf('2025'), { status: 'none', periods: [], series: [] });
  // Years present with no finite value: listed, but `none`.
  assert.deepEqual(
    breakdownOf([
      { date: 2025, segments: [{ label: 'A', value: Number.NaN }] },
      { date: 2024, segments: null },
    ]),
    { status: 'none', periods: ['2024', '2025'], series: [] },
  );
  // String, float and out-of-range dates are dropped; a repeated date keeps its first entry;
  // the years are sorted, not trusted as sent.
  assert.deepEqual(
    breakdownOf([
      { date: 2023, segments: [{ label: 'A', value: 3 }] },
      { date: '2024', segments: [{ label: 'A', value: 99 }] },
      { date: 2024.5, segments: [{ label: 'A', value: 99 }] },
      { date: 0, segments: [{ label: 'A', value: 99 }] },
      { date: 10_000, segments: [{ label: 'A', value: 99 }] },
      { date: 2025, segments: [{ label: 'A', value: 5 }] },
      { date: 2025, segments: [{ label: 'A', value: 99 }] },
      'not a year',
    ]),
    { status: 'ok', periods: ['2023', '2025'], series: [{ label: 'A', values: [3, 5] }] },
  );
  // Labels trimmed; blank, non-text or non-finite entries dropped; a repeated label keeps its
  // first finite value; `__proto__` and `constructor` stay ordinary labels.
  assert.deepEqual(
    breakdownOf([
      {
        date: 2025,
        segments: [
          { label: '  A ', value: 1 },
          { label: 'A', value: 2 },
          { label: '   ', value: 3 },
          { label: 7, value: 4 },
          { label: 'B', value: Number.POSITIVE_INFINITY },
          { label: 'B', value: '5' },
          { label: '__proto__', value: 6 },
          { label: 'constructor', value: 7 },
          null,
        ],
      },
    ]),
    {
      status: 'ok',
      periods: ['2025'],
      series: [
        { label: 'A', values: [1] },
        { label: '__proto__', values: [6] },
        { label: 'constructor', values: [7] },
      ],
    },
  );
  // Order: the first value >= 0 scanning newest first, zero included; never >= 0 goes last in
  // the order first seen.
  assert.deepEqual(
    breakdownOf([
      {
        date: 2023,
        segments: [
          { label: 'Late', value: 4 },
          { label: 'Never', value: -2 },
        ],
      },
      {
        date: 2025,
        segments: [
          { label: 'Never', value: -1 },
          { label: 'Late', value: -3 },
          { label: 'First', value: 9 },
          { label: 'Zero', value: 0 },
          { label: 'Also never', value: -4 },
        ],
      },
    ]).series.map((series) => series.label),
    ['First', 'Zero', 'Late', 'Never', 'Also never'],
  );
});

test('isolation: corrupt profile and segment fields change only their blocks, and never throw', () => {
  const corruptions: Record<string, unknown>[] = [
    {
      ceo: { name: 'x' },
      founded: 'x',
      web_site_url: ['x'],
      business_description: 42,
      revenue_seg_by_business_h: 'x',
      revenue_seg_by_region_h: { length: 3 },
    },
    {
      ceo: null,
      founded: null,
      web_site_url: null,
      business_description: null,
      revenue_seg_by_business_h: [null, 1, 'x', { date: '2025' }],
      revenue_seg_by_region_h: [{ date: 2025, segments: [{ label: { x: 1 }, value: 1 }] }],
    },
  ];
  for (const [ticker, values] of revisionTwoValuesByTicker) {
    const clean = normalizeTradingViewQuote(ticker, values);
    for (const corruption of corruptions) {
      const corrupt = normalizeTradingViewQuote(ticker, { ...values, ...corruption });
      assert.deepEqual(corrupt.groups, clean.groups, ticker);
      if (clean.document === null) {
        assert.equal(corrupt.document, null, ticker);
        continue;
      }
      const { profile: _cleanProfile, segments: _cleanSegments, ...cleanRest } = clean.document;
      const { profile, segments, ...corruptRest } = corrupt.document!;
      assert.deepEqual(corruptRest, cleanRest, ticker);
      assert.notEqual(profile?.status, 'ok', ticker);
      assert.notEqual(segments?.bySource.status, 'ok', ticker);
      assert.notEqual(segments?.byCountry.status, 'ok', ticker);
    }
  }
});
