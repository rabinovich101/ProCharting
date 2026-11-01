import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import {
  TRADINGVIEW_VIEW_MODES,
  type TradingViewQuoteDocument,
  type TradingViewSegmentBreakdown,
} from '../../../packages/scanner-core/src/financials/document.ts';
import {
  normalizeTradingViewQuote,
  readTradingViewQuoteAsOf,
} from '../../../packages/scanner-core/src/financials/normalize-tradingview-quote.ts';
import {
  TRADINGVIEW_QUOTE_CAPITAL_STRUCTURE_FIELDS,
  TRADINGVIEW_QUOTE_FIELDS,
  TRADINGVIEW_QUOTE_GROUP_KEYS,
  TRADINGVIEW_QUOTE_HISTORY_FIELDS,
} from '../../../packages/scanner-core/src/financials/tradingview-quote-fields.ts';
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

/**
 * One live quote session of 2026-10-31 with all 129 fields (content revision 3): the fixture
 * tickers, JPM, HSBC (banking), TRV, PGR (insurance), O, SCHW (other) and NYSE:B, the largest
 * answer. Its business descriptions are length-preserving stand-ins (`provenance` in the file).
 */
const revisionThreeCapture = readCapture('tradingview-quote-frames-revision-3.json') as {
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
const revisionThreeFrames = readQuoteFrames(readReceived(revisionThreeCapture.timeline));
const revisionThreeValuesByTicker = mergeValues(revisionThreeFrames);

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

const readRevisionThreeValues = (ticker: string): Record<string, unknown> => {
  const values = revisionThreeValuesByTicker.get(ticker);
  assert.ok(values, `${ticker} is not in the revision-3 capture`);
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

test('the revision-3 capture asked for exactly TRADINGVIEW_QUOTE_FIELDS; older ones a prefix', () => {
  assert.equal(TRADINGVIEW_QUOTE_FIELDS.length, 129);
  assert.deepEqual(TRADINGVIEW_QUOTE_FIELDS.slice(34, 40), [
    'ceo',
    'founded',
    'web_site_url',
    'business_description',
    'revenue_seg_by_business_h',
    'revenue_seg_by_region_h',
  ]);
  assert.deepEqual(TRADINGVIEW_QUOTE_FIELDS.slice(40, 52), [
    'earnings_release_next_date_fy',
    'report_type',
    'fund_view_modes',
    ...TRADINGVIEW_QUOTE_CAPITAL_STRUCTURE_FIELDS,
    'total_revenue_fy_h',
    'total_revenue_fq_h',
    'cost_of_goods_fy_h',
  ]);
  assert.equal(TRADINGVIEW_QUOTE_FIELDS.length, 49 + 2 * TRADINGVIEW_QUOTE_HISTORY_FIELDS.length);
  assert.equal(TRADINGVIEW_QUOTE_FIELDS.at(-1), 'unearned_premium_to_total_capital_fq_h');
  assert.deepEqual(
    readSetFields(revisionThreeCapture.timeline),
    [...TRADINGVIEW_QUOTE_FIELDS],
    'the field list changed: recapture tradingview-quote-frames-revision-3.json',
  );
  // The list is append-only: the revision-2 capture asked for its first 40 names and the Phase 4
  // capture for its first 34, in order.
  assert.deepEqual(readSetFields(revisionTwoCapture.timeline), TRADINGVIEW_QUOTE_FIELDS.slice(0, 40));
  assert.deepEqual(readSetFields(capture.timeline), TRADINGVIEW_QUOTE_FIELDS.slice(0, 34));
  // None of the new fields is a group key: the canary and I7 never read them.
  const groupKeys = Object.values(TRADINGVIEW_QUOTE_GROUP_KEYS).flat();
  assert.ok(TRADINGVIEW_QUOTE_FIELDS.slice(40).every((field) => !groupKeys.includes(field)));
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
    annualExactReleasedAt: null, // not asked for on 2026-10-11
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
    annualExactReleasedAt: null,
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
    [revisionThreeFrames, revisionThreeValuesByTicker],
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
  // 2026-10-11: revision 3 with the revision-2 blocks `absent` and the revision-3 ones empty
  // (those fields were not asked for). Content revision 3 moved every hash of all three captures.
  const golden: Record<string, string> = {
    'NASDAQ:AAOI': 'd1ce1b224d6bbec90e9d1629098d01f215a7d0e59f351e5a19a5a52346fb670c',
    'NASDAQ:AAPL': '348e0b3cd07d644209486552bed8b34a2d4e546eac6e5fa9e2e9b26e189d916f',
    'NASDAQ:GOOGL': 'd264cdcbfe6a689f4c18f97901f0a6b439b90cb2939458a669b33c63d7293efd',
    'NASDAQ:MNST': '195cc0a7b088875a6643232c1c116df73d8399413b83528d077aa9df46007adb',
    'NASDAQ:MSFT': '918045c88f09cbdfa44e1b49fe3759dd5a2fa236318ccb4612ab9bd107c3a501',
    'NASDAQ:NVDA': 'feeed81f3d942ec036fd358cd2470f20423a9879c25925971da643ab58fac14f',
    'NYSE:BH': 'cb576daef230b82a8ded7471abf309618e4f8553b1cc199a18d740507241dc47',
    'NYSE:BRK.B': '9cf8e26ce9c550b22b4b54dd644b4347d3d380c79cff2c858d49f36067ce5639',
    'NYSE:JPM': '588ad52d37b1aed9d3ee7527973888f083e48092ad90dc1ae0f8106514e80777',
    'NYSE:KO': 'c1c2fe36a65ac0a2fd01de43dc2e291584aaf43346fb7d5d87082fc0ec200360',
    'NYSE:O': '5e4bb9ac194a80abcbb94d23b18a022f61f4b9c32e1cec63bae980b5c9872b82',
    'NYSE:RIO': 'acbf2b92a91810b80d27d9504ace4a3139565df823dbd38be3681ed118644c80',
    'NYSE:TSM': '12fc675f23b0b97d4a283aeae35f1465e67fec4de06189425844a08ca102d3ed',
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
    'AMEX:SPY': '019353845ea574325d5e4772a1ac57118838be9e490ca702aad0b8d3a1395ac2',
    'NASDAQ:AAOI': 'bfef02d7816735e096ab10c28d258ac61d3aab988633253b13f4bc9d660f2682',
    'NASDAQ:AAPL': '9260bdd2e79343de7438fff1f041a09a277a4a8f0ff5112f37ca34713eade77f',
    'NASDAQ:GOOGL': 'c56f9f75c8d4ef2f8ce34af35c0e4088de86dbb93eab1a9f9dcac3ca8fcccb5f',
    'NASDAQ:MNST': 'f68e3d884f6728087cfaf3aaab07ef3692c3d48a3c8923167c3bdbf4c3dd32d6',
    'NASDAQ:NVDA': 'bd37ccce74413ba694a87b764fbfe1e5188b9a4b9627765fbac2c7affa5fd71a',
    'NYSE:B': '939904e60b516f602a830401e43573f70ced61a82c031145554033aaf926c67e',
    'NYSE:BRK.B': '6babf9d73f33a1b36f5f06d42c453f29be2611445e359384812cdd9c643a9ec0',
    'NYSE:JPM': 'bc10201619fc96d3837e0d30488954ffaa07c1fc30bbb79e8c6278f03f897955',
    'NYSE:KO': '72feca1e7828566a44cbc1c0a074a643309e9a0fecd71691e0488b959a9f9640',
    'NYSE:MAIN': 'b4ec32630761fe71369375bc8de054b64706b753430d7a57a27e50272a48d1f7',
    'NYSE:MFG': '41ba37d6dd9c5d548008543875c6b9c8576a98ff27d3180a7070f48d4b4e18d9',
    'NYSE:ORCL': 'e2974e5cf62ff1a39c0ea7e3fb6f180923b0b22ffb2c39b96119ddf530ec3044',
    'NYSE:TSM': '0f96989c5f35b9899721c92b30b1562ae36bc6ec1ec164d9031c94bab65327f7',
    'NYSE:XOM': '6694305ed00f3d69915a4c22d87631f748ad7dc84ce92493deb22638d6522b0e',
    'OTC:IDCBF': 'fb57e9e52840baf9faa6adec9c582642e2afd99c6775933666a4bd38e22cfa87',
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

test('the blocks are written after dividends, in a fixed key order, at revision 3', () => {
  const aaoi = normalizeRevisionTwo('NASDAQ:AAOI');
  assert.equal(aaoi.contentRevision, 3);
  assert.deepEqual(Object.keys(aaoi).slice(-6), [
    'dividends',
    'profile',
    'segments',
    'layout',
    'capitalStructure',
    'history',
  ]);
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

// ---------------------------------------------------------------------------------------------
// Layout, capital structure, history and the annual release time (content revision 3), from
// the 2026-10-31 capture
// ---------------------------------------------------------------------------------------------

const normalizeRevisionThree = (ticker: string): TradingViewQuoteDocument =>
  normalizeTicker(ticker, readRevisionThreeValues(ticker));

test("layout: TradingView's statement template and Overview branch, as sent", () => {
  const layouts = Object.fromEntries(
    [...revisionThreeValuesByTicker.keys()]
      .sort()
      .map((ticker) => {
        const { reportType, viewMode } = normalizeRevisionThree(ticker).layout!;
        return [ticker, `${reportType}/${viewMode}`];
      }),
  );
  assert.deepEqual(layouts, {
    'AMEX:SPY': 'null/etf',
    'NASDAQ:AAOI': 'industrial/industrial',
    'NASDAQ:AAPL': 'industrial/industrial',
    'NASDAQ:GOOGL': 'industrial/industrial',
    'NASDAQ:MNST': 'industrial/industrial',
    'NASDAQ:MSFT': 'industrial/industrial',
    'NASDAQ:NVDA': 'industrial/industrial',
    'NYSE:B': 'industrial/industrial',
    'NYSE:BRK.B': 'industrial/industrial',
    'NYSE:HSBC': 'banking/banking',
    'NYSE:JPM': 'banking/banking',
    'NYSE:KO': 'industrial/industrial',
    'NYSE:NUE': 'industrial/industrial',
    'NYSE:O': 'other/other',
    'NYSE:PGR': 'insurance/insurance',
    'NYSE:SCHW': 'other/other',
    'NYSE:TRV': 'insurance/insurance',
    'NYSE:TSM': 'industrial/industrial',
  });
  // `fund_view_modes` arrives as an object, not as JSON text.
  assert.deepEqual(readRevisionThreeValues('NYSE:JPM').fund_view_modes, {
    traditional: ['banking'],
  });
  const read = (values: Record<string, unknown>) =>
    normalizeTradingViewQuote('X:Y', { ...readValues('NASDAQ:AAOI'), ...values }).document!
      .layout;
  // Any name of TradingView's own enum, as sent.
  for (const mode of TRADINGVIEW_VIEW_MODES) {
    assert.deepEqual(read({ report_type: mode, fund_view_modes: { traditional: [mode] } }), {
      reportType: mode,
      viewMode: mode,
    });
  }
  for (const value of [
    'Banking',
    ' banking',
    'bank ing',
    'reit',
    '',
    7,
    ['banking'],
    { banking: 1 },
  ]) {
    assert.equal(read({ report_type: value }).reportType, null, JSON.stringify(value));
  }
  for (const value of [
    '{"traditional":["banking"]}',
    { traditional: 'banking' },
    { traditional: [] },
    { traditional: ['BANKING'] },
    { modern: ['banking'] },
    Object.create({ traditional: ['banking'] }),
    ['banking'],
    null,
  ]) {
    assert.equal(read({ fund_view_modes: value }).viewMode, null, JSON.stringify(value));
  }
});

test('the annual release time: the next fiscal-year report to the minute, beside its day', () => {
  const instants = Object.fromEntries(
    ['NASDAQ:AAPL', 'NYSE:KO', 'NASDAQ:MSFT', 'NYSE:NUE', 'NYSE:JPM', 'NYSE:HSBC'].map(
      (ticker) => {
        const { annualReleasedAt, annualExactReleasedAt } = normalizeRevisionThree(ticker).nextReport;
        return [ticker, [toUtcInstant(annualExactReleasedAt!), toUtcInstant(annualReleasedAt!)]];
      },
    ),
  );
  assert.deepEqual(instants, {
    // The Earnings card's Annual "Next:" dates measured on 2026-10-26.
    'NASDAQ:AAPL': ['2026-11-02T21:30', '2026-11-02T00:00'],
    'NYSE:KO': ['2027-02-16T12:00', '2027-02-16T00:00'],
    'NASDAQ:MSFT': ['2027-07-27T12:00', '2027-07-27T00:00'],
    'NYSE:NUE': ['2027-02-01T12:00', '2027-02-01T00:00'],
    'NYSE:JPM': ['2027-01-14T11:45', '2027-01-14T00:00'],
    // A London listing reports before the New York session: still the same UTC day.
    'NYSE:HSBC': ['2027-02-23T06:00', '2027-02-23T00:00'],
  });
  assert.deepEqual(Object.keys(normalizeRevisionThree('NYSE:KO').nextReport), [
    'releasedAt',
    'publicationType',
    'annualReleasedAt',
    'annualExactReleasedAt',
  ]);
  assert.equal(normalizeRevisionThree('AMEX:SPY').nextReport.annualExactReleasedAt, null);
});

test('capital structure: preferred stock, minority interest and bank cash, every key present', () => {
  const read = (ticker: string) => normalizeRevisionThree(ticker).capitalStructure!;
  assert.deepEqual(read('NYSE:JPM'), {
    preferred_stock_carrying_value_fq: 21_040_000_000,
    preferred_stock_carrying_value_fh: null,
    // JPM sends no minority interest at all.
    minority_interest_fq: null,
    minority_interest_fh: null,
    cash_n_due_f_banks_fq: 21_259_000_000,
    cash_n_due_f_banks_fh: null,
  });
  assert.equal(read('NYSE:KO').minority_interest_fq, 2_161_000_000);
  assert.equal(read('NYSE:O').minority_interest_fq, 2_384_520_000);
  assert.equal(read('NYSE:KO').cash_n_due_f_banks_fq, null);
  assert.equal(read('NYSE:HSBC').cash_n_due_f_banks_fq, 222_463_000_000);
  // A quarterly reporter sends no half-year value.
  for (const ticker of revisionThreeValuesByTicker.keys()) {
    const values = read(ticker);
    assert.deepEqual(Object.keys(values), [...TRADINGVIEW_QUOTE_CAPITAL_STRUCTURE_FIELDS], ticker);
    assert.equal(values.minority_interest_fh, null, ticker);
  }
  const hostile = normalizeTradingViewQuote('X:Y', {
    ...readValues('NASDAQ:AAOI'),
    minority_interest_fq: '2161000000',
    preferred_stock_carrying_value_fq: Number.NaN,
    cash_n_due_f_banks_fh: -5,
  }).document!.capitalStructure!;
  assert.equal(hostile.minority_interest_fq, null);
  assert.equal(hostile.preferred_stock_carrying_value_fq, null);
  assert.equal(hostile.cash_n_due_f_banks_fh, -5);
});

test("history: each card series aligned to its own labels, oldest first, signed as sent", () => {
  const tsm = normalizeRevisionThree('NYSE:TSM').history!;
  const tsmValues = readRevisionThreeValues('NYSE:TSM');
  assert.equal(tsm.annualPeriods.length, 20);
  assert.equal(tsm.annualPeriods.at(-1), '2025');
  assert.equal(tsm.quarterlyPeriods.length, 32);
  assert.equal(tsm.quarterlyPeriods.at(-1), '2026-Q3');
  // A 20-F filer: every Industrial card series TradingView draws for it.
  for (const field of [
    'total_revenue',
    'cost_of_goods',
    'gross_profit',
    'operating_expenses',
    'oper_income',
    'total_non_oper_income',
    'income_tax',
    'after_tax_other_income',
    'equity_in_earnings',
    'minority_interest_exp',
    'discontinued_operations',
    'net_income',
    'total_debt',
    'free_cash_flow',
    'cash_n_equivalents',
    'total_current_assets',
    'total_non_current_assets',
    'total_current_liabilities',
    'total_non_current_liabilities',
  ] as const) {
    assert.deepEqual(tsm.annual[field], [...(tsmValues[`${field}_fy_h`] as number[])].reverse(), field);
    assert.equal(tsm.quarterly[field]?.length, 32, field);
  }
  assert.ok(tsm.annual.cost_of_goods!.at(-1)! < 0, 'an expense stays negative');
  assert.equal(tsm.annual.loans_net, undefined, 'a series TradingView does not send is absent');

  const jpm = normalizeRevisionThree('NYSE:JPM').history!;
  assert.equal(jpm.annual.common_equity_tier1_ratio?.at(-1), 14.104346218968939);
  assert.equal(jpm.annual.loans_net?.at(-1), 1_698_924_000_000);
  assert.equal(jpm.annual.total_deposits?.at(-1), 2_559_320_000_000);
  assert.equal(jpm.annual.cost_of_goods, undefined);
  // Sent with no value: kept, all null.
  assert.ok(jpm.quarterly.gross_profit?.every((value) => value === null));
  const hsbc = normalizeRevisionThree('NYSE:HSBC').history!;
  assert.equal(hsbc.annual.common_equity_tier1_ratio?.at(-1), 14.920772815302364);
  const trv = normalizeRevisionThree('NYSE:TRV').history!;
  assert.equal(trv.annual.premiums_earned?.at(-1), 43_914_000_000);
  assert.equal(trv.annual.policy_claims?.at(-1), 57_851_000_000);
  assert.equal(trv.annual.unearned_premium_to_total_capital?.length, 20);
  assert.equal(trv.annual.loans_net, undefined);
  // AAOI's fiscal years reach back 16 years only; its arrays are as long.
  const aaoi = normalizeRevisionThree('NASDAQ:AAOI').history!;
  assert.equal(aaoi.annualPeriods.length, 16);
  assert.equal(aaoi.annual.total_revenue?.at(-1), 455_715_000);
  // A fund sends none of it.
  assert.deepEqual(normalizeRevisionThree('AMEX:SPY').history, {
    annualPeriods: [],
    quarterlyPeriods: [],
    annual: {},
    quarterly: {},
  });
  // Keys in TRADINGVIEW_QUOTE_HISTORY_FIELDS order, whatever order TradingView sent them in.
  const order = Object.keys(jpm.annual);
  assert.deepEqual(
    order,
    TRADINGVIEW_QUOTE_HISTORY_FIELDS.filter((field) => order.includes(field)),
  );
});

test('history: an array of another length than its labels is dropped, a bad entry is null', () => {
  const values = readRevisionThreeValues('NYSE:KO');
  const read = (overrides: Record<string, unknown>) =>
    normalizeTradingViewQuote('NYSE:KO', { ...values, ...overrides }).document!.history!;
  const short = read({ cost_of_goods_fy_h: (values.cost_of_goods_fy_h as unknown[]).slice(1) });
  assert.equal(short.annual.cost_of_goods, undefined);
  assert.equal(short.quarterly.cost_of_goods?.length, 32);
  const bad = read({
    net_income_fy_h: ['13107000000', Number.POSITIVE_INFINITY, null, ...Array(17).fill(1)],
  });
  assert.deepEqual(bad.annual.net_income?.slice(-3), [null, null, null]);
  // Labels that are not all text leave no annual series at all.
  const unlabelled = read({ fiscal_period_fy_h: [2025, ...(values.fiscal_period_fy_h as unknown[]).slice(1)] });
  assert.deepEqual(unlabelled.annualPeriods, []);
  assert.deepEqual(unlabelled.annual, {});
  assert.equal(unlabelled.quarterly.cost_of_goods?.length, 32);
  // A history field that is not an array is absent.
  assert.equal(read({ oper_income_fq_h: 'oops' }).quarterly.oper_income, undefined);
});

test('golden SHA-256 of every document in the revision-3 capture', () => {
  const golden: Record<string, string> = {
    'AMEX:SPY': '233104d595a3a24246cf4691f4cc273e2782ca13044b7f18084d642aaf993157',
    'NASDAQ:AAOI': 'a9a100d91e4b7218a6233129a3a5b8f71a068c86bd46cd5de1f28ba3f0aeeea1',
    'NASDAQ:AAPL': '89dcefc24787e432b5cbfba77624bc2a1edc46cf49af7cc522e89e57ffd8f557',
    'NASDAQ:GOOGL': 'c669dded55c9ed23e9061a6a727d503917adea44f4a605a99c88d09b767377d1',
    'NASDAQ:MNST': '484c968190403ff2d450856e59280960398e2959e4d2d89f977725216568d5e1',
    'NASDAQ:MSFT': '8710e86e3666a003fd19a0617100c9bacd2294a279ed70621e93aa15c8b5ce51',
    'NASDAQ:NVDA': 'ecaa005d4dfc62375cb9dcab2b2e7040586f5263f760e181cc9e569b52d3aa8f',
    'NYSE:B': '9f2f4189072e122609439b085c84c2e8436174d5fe9bea8cfb9af04cf7d756e4',
    'NYSE:BRK.B': 'ea2d30b20320cf1aa26423afa186d2877a929ecf18ca2e4b7eb6340687d8a083',
    'NYSE:HSBC': 'b9e9699cf0b1ccd49fdd91d49a41d0da62e8231db170741e65ca8c2ad04fb7c3',
    'NYSE:JPM': '8c0f6949550cd79330adb500b4d0bd1c3f04bd7c7ba204b89c01104b078d3cfb',
    'NYSE:KO': 'ba288b6ca2c97e6854b9397798bc5dd182c1621af8b3b1d91836823b21025744',
    'NYSE:NUE': 'cbeb04be1bf75cbddf8acec2cf07d1cad8201ff5627231964249fffba865f357',
    'NYSE:O': '30a7f6d75342c1d6886e2e49d4ac55e5cea5e815451f3feb501a6adbd56d1e4b',
    'NYSE:PGR': 'c5e44af820629c5a7284d18a92a66f3e0de4a2c68d591ad8b818dea2c4e57ccd',
    'NYSE:SCHW': 'd16a2d72cd4c1853c4c82e06de563e542a05c2aa3a8ca712b703041ee6ebddfb',
    'NYSE:TRV': 'c218ccf07d570c683ad40326f6ccc0ea9ae1159c88eec4d1dea9676569bef731',
    'NYSE:TSM': '94185bde40f7e95727dea805bf82001d1a1570847d0afb56b07d8dc6878de0ee',
  };
  const actual = Object.fromEntries(
    [...revisionThreeValuesByTicker.keys()]
      .sort()
      .map((ticker) => [
        ticker,
        sha256(normalizeTradingViewQuote(ticker, readRevisionThreeValues(ticker)).document),
      ]),
  );
  assert.deepEqual(actual, golden);
});
