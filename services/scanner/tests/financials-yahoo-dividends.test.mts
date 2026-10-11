import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import type { YahooDividendsDocument } from '../../../packages/scanner-core/src/financials/document.ts';
import { normalizeTradingViewQuote } from '../../../packages/scanner-core/src/financials/normalize-tradingview-quote.ts';
import { normalizeYahooDividends } from '../../../packages/scanner-core/src/financials/normalize-yahoo-dividends.ts';
import { decodeQuoteFrames } from '../src/tradingview-quote-frames.ts';

const readJson = (url: URL): unknown => JSON.parse(readFileSync(url, 'utf8'));

/** The v8 chart bodies of 2026-10-11 (`provenance` in each file). */
const readYahooBody = (symbol: string): unknown =>
  (
    readJson(new URL(`./fixtures/financials/yahoo-dividends-${symbol}.json`, import.meta.url)) as {
      body: unknown;
    }
  ).body;

/** The app's full-history KO body (no `meta.currency`): its 2001-09-12 event is keyed 2001-09-10. */
const koBody = readJson(
  new URL('../../../app/procharts/tests/fixtures/stock-events-yahoo-ko.json', import.meta.url),
);

/** The capture instant: no event of the fixtures lies after it. */
const TODAY_MS = Date.parse('2026-10-11T11:56:26Z');

const normalize = (body: unknown, yahooSymbol: string, todayMs = TODAY_MS) => {
  const document = normalizeYahooDividends(body, { yahooSymbol, todayMs });
  assert.ok(document, `${yahooSymbol} normalized to null`);
  return document;
};

/** The quote capture's payout rows for one ticker, for the cross-source comparisons. */
const readQuotePayouts = (ticker: string) => {
  const capture = readJson(
    new URL('./fixtures/financials/tradingview-quote-frames.json', import.meta.url),
  ) as { timeline: { dir: string; text: string }[] };
  const values: Record<string, unknown> = {};
  for (const entry of capture.timeline) {
    if (entry.dir !== 'in') continue;
    for (const payload of decodeQuoteFrames(entry.text).frames) {
      const message = JSON.parse(payload) as { m?: string; p?: [string, { n: string; v: object }] };
      if (message.m === 'qsd' && message.p?.[1].n === ticker) Object.assign(values, message.p[1].v);
    }
  }
  return normalizeTradingViewQuote(ticker, values).document!.dividends;
};

const toMap = (document: YahooDividendsDocument) =>
  new Map(document.payouts.map((payout) => [payout.exDate, payout.amount]));

test('AAPL: ex-date and amount since 1 January 2018, oldest first, split-adjusted', () => {
  const aapl = normalize(readYahooBody('aapl'), 'AAPL');
  assert.equal(aapl.source, 'yahoo-dividends');
  assert.equal(aapl.schemaVersion, 1);
  assert.equal(aapl.yahooSymbol, 'AAPL');
  assert.equal(aapl.currency, 'USD');
  assert.equal(aapl.payouts.length, 35);
  assert.deepEqual(aapl.payouts[0], { exDate: '2018-02-09', amount: 0.1575 });
  assert.deepEqual(aapl.payouts.at(-1), { exDate: '2026-08-10', amount: 0.27 });
  assert.deepEqual(Object.keys(aapl), [
    'schemaVersion',
    'source',
    'yahooSymbol',
    'currency',
    'payouts',
  ]);
  // Every one of TradingView's 28 AAPL rows has the same ex-date and amount on Yahoo.
  const yahoo = toMap(aapl);
  const quote = readQuotePayouts('NASDAQ:AAPL');
  assert.equal(quote.length, 28);
  for (const row of quote) assert.equal(yahoo.get(row.exDate), row.amount, row.exDate);
});

test('O and TSM: the documented amount differences stay as Yahoo publishes them', () => {
  const o = toMap(normalize(readYahooBody('o'), 'O'));
  const quoteO = new Map(readQuotePayouts('NYSE:O').map((row) => [row.exDate, row.amount]));
  // After 2021-11-15 Yahoo rounds to 3 decimals; before it divides by 1.032 (the Orion spin-off).
  assert.equal(o.get('2026-09-30'), 0.272);
  assert.equal(quoteO.get('2026-09-30'), 0.2715);
  assert.equal(o.get('2019-10-31'), 0.219961);
  assert.equal(quoteO.get('2019-10-31'), 0.227);
  for (const exDate of quoteO.keys()) assert.ok(o.has(exDate), `O ${exDate} is missing on Yahoo`);

  const tsm = normalize(readYahooBody('tsm'), 'TSM');
  assert.equal(tsm.currency, 'USD');
  const quoteTsm = new Map(readQuotePayouts('NYSE:TSM').map((row) => [row.exDate, row.amount]));
  // Gross per ADR against TradingView's net of withholding: about 1.28 times.
  assert.equal(toMap(tsm).get('2026-09-16'), 1.107);
  assert.equal(quoteTsm.get('2026-09-16'), 0.866038);
  // Yahoo has no declared future row.
  assert.ok(quoteTsm.has('2026-12-10'));
  assert.equal(toMap(tsm).has('2026-12-10'), false);
});

test("the event's own date is read, never the bar key it is filed under", () => {
  const ko = normalize(koBody, 'KO');
  assert.equal(ko.currency, null, 'the app fixture carries no meta.currency');
  const exDates = ko.payouts.map((payout) => payout.exDate);
  assert.ok(exDates.includes('2001-09-12'), 'KO 2001-09-12 sits under the 2001-09-10 bar');
  assert.equal(exDates.includes('2001-09-10'), false);
  assert.deepEqual(ko.payouts[0], { exDate: '1962-03-13', amount: 0.001563 });
  assert.equal(ko.payouts.length, 259);
  assert.deepEqual([...exDates].sort(), exDates);
});

const chartBody = (dividends: Record<string, unknown>, meta: object = { currency: 'USD' }) => ({
  chart: { result: [{ meta, events: { dividends } }], error: null },
});

test('ex-date is the New York day; rows after today, without a positive amount, or repeated go', () => {
  const body = chartBody({
    a: { date: Date.parse('2026-03-02T13:30:00Z') / 1000, amount: 0.270000011 },
    // 23:30 New York on 2026-03-02 is already 2026-03-03 in UTC.
    b: { date: Date.parse('2026-03-03T04:30:00Z') / 1000, amount: 0.1 },
    c: { date: Date.parse('2026-03-02T15:00:00Z') / 1000, amount: 0.27 },
    d: { date: Date.parse('2026-10-12T13:30:00Z') / 1000, amount: 0.3 },
    e: { date: Date.parse('2026-01-02T14:30:00Z') / 1000, amount: 0 },
    f: { date: Date.parse('2026-01-05T14:30:00Z') / 1000, amount: null },
    g: { date: 'soon', amount: 0.2 },
    h: { amount: 0.2 },
    i: { date: Date.parse('2025-12-01T14:30:00Z') / 1000, amount: 0.25 },
  });
  assert.deepEqual(normalize(body, 'X').payouts, [
    { exDate: '2025-12-01', amount: 0.25 },
    { exDate: '2026-03-02', amount: 0.1 },
    { exDate: '2026-03-02', amount: 0.27 },
  ]);
  // Today's own events stay: the cut is the New York calendar day, 2026-10-11 here.
  const today = chartBody({ a: { date: Date.parse('2026-10-11T13:30:00Z') / 1000, amount: 1 } });
  assert.equal(normalize(today, 'X', Date.parse('2026-10-12T02:00:00Z')).payouts.length, 1);
});

test('a chart error or no dividend left is null; a body that is not a chart answer throws', () => {
  const todayMs = TODAY_MS;
  const notFound = {
    chart: { result: null, error: { code: 'Not Found', description: 'No data found' } },
  };
  assert.equal(normalizeYahooDividends(notFound, { yahooSymbol: 'BRK.B', todayMs }), null);
  assert.equal(normalizeYahooDividends(chartBody({}), { yahooSymbol: 'AAOI', todayMs }), null);
  const noEvents = { chart: { result: [{ meta: { currency: 'USD' } }], error: null } };
  assert.equal(normalizeYahooDividends(noEvents, { yahooSymbol: 'AAOI', todayMs }), null);
  for (const body of [null, 'text', {}, { chart: { result: null, error: null } }]) {
    assert.throws(
      () => normalizeYahooDividends(body, { yahooSymbol: 'X', todayMs }),
      /Yahoo chart/,
    );
  }
});

test('the window start is not stored: a later request with the same events has the same text', () => {
  const first = JSON.stringify(normalize(readYahooBody('aapl'), 'AAPL'));
  const later = JSON.stringify(normalize(readYahooBody('aapl'), 'AAPL', TODAY_MS + 3_600_000));
  assert.equal(later, first);
});
