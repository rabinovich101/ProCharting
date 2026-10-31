import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import {
  FUND_FLOWS_SERIES_DAYS,
  FUND_HOLDINGS_LIMIT,
  TRADINGVIEW_FUND_CONTENT_REVISION,
  type TradingViewFundDocument,
} from '../../../packages/scanner-core/src/financials/document.ts';
import {
  FUND_TOP_HOLDINGS_COUNT,
  isExchangeTradedNote,
  listFundLogoSymbols,
  listUnresolvedTopLogoSymbols,
  normalizeTradingViewFund,
  readTradingViewFundAsOf,
  withFundLogoIds,
} from '../../../packages/scanner-core/src/financials/normalize-tradingview-fund.ts';
import { normalizeTradingViewFundScan } from '../../../packages/scanner-core/src/financials/normalize-tradingview-fund-scan.ts';
import {
  normalizeTradingViewFundSeries,
  readTradingViewFundSeriesAsOf,
} from '../../../packages/scanner-core/src/financials/normalize-tradingview-fund-series.ts';
import { withFundSymbolDescription } from '../../../packages/scanner-core/src/financials/read-tradingview-symbol-description.ts';
import {
  FUND_SCAN_COLUMNS,
  toFundSeriesSymbol,
  TRADINGVIEW_FUND_FIELDS,
} from '../../../packages/scanner-core/src/financials/tradingview-fund-fields.ts';
import { decodeQuoteFrames } from '../src/tradingview-quote-frames.ts';
import { readSymbolLogoAnswer } from '../src/tradingview-symbol-logos.ts';

/**
 * One live fund session of 2026-10-17 through TradingViewQuoteClient with FUND_QUOTE_SESSION
 * (SPY, BND, QQQ, VXX, TLT, GLD, IBIT and an unknown ticker). Business descriptions are
 * length-preserving stand-ins (`provenance` in the file).
 */
type FundCapture = { timeline: { dir: 'in' | 'out'; text: string }[] };

const readFixture = (name: string): unknown =>
  JSON.parse(readFileSync(new URL(`./fixtures/financials/${name}`, import.meta.url), 'utf8'));

const capture = readFixture('tradingview-fund-frames.json') as FundCapture;
/**
 * One live fund session of 2026-10-31 with the 40 fields of content revision 2 (the same tickers),
 * each top_holdings cut to 12 rows (`provenance` in the file): read here for issuer_stock_symbol.
 */
const revisionTwoCapture = readFixture('tradingview-fund-frames-revision-2.json') as FundCapture;
/** The fund step's logo lookups of 2026-10-31 for the documents the app fixtures write. */
const logoCapture = readFixture('tradingview-fund-logos.json') as {
  lookups: Record<string, { tickers: string[]; body: unknown }[]>;
};

const mergeValues = (timeline: FundCapture['timeline'], errors?: Map<string, string>) => {
  const merged = new Map<string, Record<string, unknown>>();
  for (const entry of timeline) {
    if (entry.dir !== 'in') continue;
    for (const payload of decodeQuoteFrames(entry.text, 10_000_000).frames) {
      if (payload.startsWith('~h~')) continue;
      const message = JSON.parse(payload) as { m?: string; p?: unknown[] };
      if (message.m !== 'qsd') continue;
      const body = message.p![1] as {
        n: string;
        s: string;
        v?: Record<string, unknown>;
        errmsg?: string;
      };
      if (body.s !== 'ok') errors?.set(body.n, body.errmsg ?? '');
      else merged.set(body.n, { ...merged.get(body.n), ...body.v });
    }
  }
  return merged;
};

const errors = new Map<string, string>();
const merged = mergeValues(capture.timeline, errors);
const revisionTwoMerged = mergeValues(revisionTwoCapture.timeline);

const readValues = (ticker: string): Record<string, unknown> => {
  const values = merged.get(ticker);
  assert.ok(values, `${ticker} is not in the capture`);
  return values;
};

const normalize = (ticker: string): TradingViewFundDocument => {
  const { document } = normalizeTradingViewFund(ticker, readValues(ticker));
  assert.ok(document, `${ticker} normalized to no document`);
  return document;
};

const hash = (value: unknown): string =>
  createHash('sha256').update(JSON.stringify(value)).digest('hex');

const readSetFields = (timeline: FundCapture['timeline']): unknown[] | undefined =>
  timeline
    .filter((entry) => entry.dir === 'out')
    .flatMap((entry) => decodeQuoteFrames(entry.text).frames)
    .map((payload) => JSON.parse(payload) as { m: string; p: unknown[] })
    .find((message) => message.m === 'quote_set_fields')
    ?.p.slice(1);

test('the captures asked for the fund field list and nothing else; 2026-10-17 the first 39', () => {
  assert.equal(TRADINGVIEW_FUND_FIELDS.length, 40);
  assert.equal(TRADINGVIEW_FUND_FIELDS.at(-1), 'issuer_stock_symbol');
  assert.deepEqual(
    readSetFields(revisionTwoCapture.timeline),
    [...TRADINGVIEW_FUND_FIELDS],
    'the field list changed: recapture tradingview-fund-frames-revision-2.json',
  );
  // The list is append-only: the 2026-10-17 capture asked for its first 39 names, in order.
  assert.deepEqual(readSetFields(capture.timeline), TRADINGVIEW_FUND_FIELDS.slice(0, 39));
  assert.ok(!TRADINGVIEW_FUND_FIELDS.some((field) => field === ('etf_holdings' as string)));
  assert.equal(errors.get('NASDAQ:ZZZZQX'), 'no_such_symbol');
});

test("issuer_stock_symbol: the issuer's own listing, or null when it has none (2026-10-31)", () => {
  const issuers = Object.fromEntries(
    [...revisionTwoMerged].map(([ticker, values]) => {
      const { document } = normalizeTradingViewFund(ticker, values);
      assert.ok(document, ticker);
      assert.equal(document.contentRevision, TRADINGVIEW_FUND_CONTENT_REVISION);
      return [ticker, [document.info.issuer, document.info.issuerStockSymbol]];
    }),
  );
  assert.equal(TRADINGVIEW_FUND_CONTENT_REVISION, 2);
  assert.deepEqual(issuers, {
    'AMEX:SPY': ['State Street Corp.', 'NYSE:STT'],
    'NASDAQ:BND': ['The Vanguard Group, Inc.', null],
    'NASDAQ:QQQ': ['Invesco Ltd.', 'NYSE:IVZ'],
    'CBOE:VXX': ['Barclays PLC', 'LSE:BARC'],
    'NASDAQ:TLT': ['BlackRock, Inc.', 'NYSE:BLK'],
    'AMEX:GLD': ['World Gold Council Ltd.', null],
    'NASDAQ:IBIT': ['BlackRock, Inc.', 'NYSE:BLK'],
  });
  // Written right after the issuer, so the key order stays fixed.
  const spy = normalizeTradingViewFund('AMEX:SPY', revisionTwoMerged.get('AMEX:SPY')!).document!;
  assert.deepEqual(Object.keys(spy.info).slice(0, 3), ['issuer', 'issuerStockSymbol', 'brand']);
  // Only an EXCHANGE:SYMBOL is kept.
  const read = (value: unknown) =>
    normalizeTradingViewFund('X:Y', { issuer: 'Issuer', issuer_stock_symbol: value }).document!
      .info.issuerStockSymbol;
  assert.equal(read(' NYSE:STT '), 'NYSE:STT');
  assert.equal(read('LSE:BARC'), 'LSE:BARC');
  for (const value of ['STT', 'NYSE:', ':STT', 'NYSE: STT', 'nyse:STT', '', 42, null, ['NYSE:STT']]) {
    assert.equal(read(value), null, JSON.stringify(value));
  }
});

/** A document as the app fixtures write it: 2026-10-17 holdings, 2026-10-31 issuer listing. */
const normalizeForLogos = (ticker: string): TradingViewFundDocument => {
  const values = {
    ...readValues(ticker),
    issuer_stock_symbol: revisionTwoMerged.get(ticker)?.issuer_stock_symbol,
  };
  const { document } = normalizeTradingViewFund(ticker, values);
  assert.ok(document, ticker);
  return document;
};

test('logo lookups: every holding then the issuer, then the drawn rows the first one missed', () => {
  assert.equal(FUND_TOP_HOLDINGS_COUNT, 10);
  for (const [ticker, lookups] of Object.entries(logoCapture.lookups)) {
    const document = normalizeForLogos(ticker);
    const all = listFundLogoSymbols(document);
    if (lookups.length === 0) {
      assert.deepEqual(all, [], `${ticker}: nothing to look up`);
      continue;
    }
    assert.deepEqual(all, lookups[0].tickers, ticker);
    assert.deepEqual(
      listUnresolvedTopLogoSymbols(document, readSymbolLogoAnswer(lookups[0].body)),
      lookups[1]?.tickers ?? [],
      ticker,
    );
  }
  // Each listing once, the holdings largest first, the issuer last.
  const qqq = listFundLogoSymbols(normalizeForLogos('NASDAQ:QQQ'));
  assert.deepEqual(qqq.slice(0, 3), ['NASDAQ:NVDA', 'NASDAQ:AAPL', 'NASDAQ:MSFT']);
  assert.equal(qqq.at(-1), 'NYSE:IVZ');
  // SPY holds its own issuer (State Street is in the S&P 500): it is asked once.
  const spy = normalizeForLogos('AMEX:SPY');
  const spySymbols = listFundLogoSymbols(spy);
  assert.equal(new Set(spySymbols).size, spySymbols.length);
  assert.equal(spySymbols.filter((symbol) => symbol === 'NYSE:STT').length, 1);
  assert.equal(spySymbols.length, new Set(spy.holdings.rows.map(([symbol]) => symbol)).size - 1);
});

const replayLogoIds = (ticker: string): Map<string, string> => {
  const logoIds = new Map<string, string>();
  for (const lookup of logoCapture.lookups[ticker]) {
    for (const [symbol, logoId] of readSymbolLogoAnswer(lookup.body)) logoIds.set(symbol, logoId);
  }
  return logoIds;
};

test("withFundLogoIds: each row's and the issuer's logo id, null where none resolved", () => {
  const spy = withFundLogoIds(normalizeForLogos('AMEX:SPY'), replayLogoIds('AMEX:SPY'));
  assert.equal(spy.info.issuerLogoId, 'state-street');
  assert.equal(spy.holdings.logoIds?.length, spy.holdings.rows.length);
  assert.deepEqual(spy.holdings.logoIds?.slice(0, FUND_TOP_HOLDINGS_COUNT), [
    'nvidia',
    'apple',
    'microsoft',
    'amazon',
    'alphabet',
    'alphabet',
    'broadcom',
    'meta-platforms',
    'micron-technology',
    'tesla',
  ]);
  // A row without a symbol (Blackstone's contingent value right) has none.
  assert.equal(spy.holdings.logoIds?.at(-1), null);
  // Appended after every other key, so the hash depends only on the values.
  assert.equal(Object.keys(spy.info).at(-1), 'issuerLogoId');
  assert.equal(Object.keys(spy.holdings).at(-1), 'logoIds');

  const bnd = withFundLogoIds(normalizeForLogos('NASDAQ:BND'), replayLogoIds('NASDAQ:BND'));
  assert.equal(bnd.info.issuerStockSymbol, null);
  assert.equal(bnd.info.issuerLogoId, null);
  // The first row is cash (no symbol); the drawn Treasuries resolve on the second request.
  assert.deepEqual(bnd.holdings.logoIds?.slice(0, FUND_TOP_HOLDINGS_COUNT), [
    null,
    ...Array.from({ length: 9 }, () => 'the-united-states-of-america'),
  ]);
  // Past the drawn rows only the first request's 10 bond rows resolved.
  const resolved = bnd.holdings.logoIds?.filter((logoId) => logoId !== null) ?? [];
  assert.ok(resolved.length <= 18, `${resolved.length}`);

  const vxx = withFundLogoIds(normalizeForLogos('CBOE:VXX'), replayLogoIds('CBOE:VXX'));
  assert.equal(vxx.info.issuerLogoId, 'barclays');
  assert.deepEqual(vxx.holdings.logoIds, []);

  // An id that is not a CDN path, or a symbol the lookup did not answer, gives null.
  const hostile = withFundLogoIds(
    normalizeForLogos('AMEX:SPY'),
    new Map([
      ['NASDAQ:NVDA', '../../etc'],
      ['NASDAQ:AAPL', 'apple logo'],
      ['NASDAQ:MSFT', 'country/US'],
      ['NYSE:STT', 'https://example.com/x.svg'],
    ]),
  );
  assert.deepEqual(hostile.holdings.logoIds?.slice(0, 4), [null, null, 'country/US', null]);
  assert.equal(hostile.info.issuerLogoId, null);
});

test('SPY: every holding, the info, the codes, exposure, regions, payouts', () => {
  const spy = normalize('AMEX:SPY');
  assert.equal(spy.legalStructure, 'unit-investment-trust');
  assert.equal(isExchangeTradedNote(spy), false);
  assert.deepEqual(
    {
      issuer: spy.info.issuer,
      launchDate: spy.info.launchDate,
      activelyManaged: spy.info.activelyManaged,
      figi: spy.info.figi,
      maxLong: spy.info.maxLongTermCapitalGainsRate,
      homepage: spy.info.homepage,
    },
    {
      issuer: 'State Street Corp.',
      launchDate: '1993-01-22',
      activelyManaged: false,
      figi: 'BBG000BDTBL9',
      maxLong: 20,
      homepage: 'https://www.ssga.com/us/en/intermediary/etfs/spdr-sp-500-etf-trust-spy',
    },
  );
  assert.deepEqual(spy.classification, {
    assetClass: 'c05f85d35d1cd0be6ebb2af4be16e06a',
    category: '26',
    focus: '53',
    niche: '13',
    strategy: '33',
    geography: 'US',
    weightingScheme: '12',
    selectionCriteria: '3',
  });
  assert.equal(spy.holdings.status, 'ok');
  assert.equal(spy.holdings.rows.length, 505);
  assert.equal(spy.holdings.total, 505);
  assert.equal(spy.holdings.truncated, false);
  assert.equal(spy.holdings.asOf, '2026-10-15');
  assert.equal(spy.holdings.currency, 'USD');
  assert.deepEqual(spy.holdings.rows[0], [
    'NASDAQ:NVDA',
    'NVIDIA Corporation',
    7.860865,
    298491438,
    64841295077,
  ]);
  // A row without a symbol keeps its name: Blackstone's contingent value right is SPY's smallest.
  assert.deepEqual(spy.holdings.rows.at(-1)?.slice(0, 3), [
    null,
    'Blackstone Inc. Contingent Value Right',
    0.000003,
  ]);
  assert.deepEqual(
    spy.exposure.types.map((type) => [type.name, type.members.length]),
    [
      ['Stock', 20],
      ['Cash', 1],
      ['Other', 1],
    ],
  );
  assert.deepEqual(
    spy.regions.regions.map((region) => region.name),
    ['North America', 'Europe', 'Cash'],
  );
  assert.equal(spy.payouts.status, 'ok');
  assert.equal(spy.payouts.rows.length, 28);
  assert.deepEqual(spy.payouts.rows.at(-1), {
    exDate: '2026-09-18',
    recordDate: '2026-09-18',
    paymentDate: '2026-10-30',
    amount: 1.888834,
    frequency: 'Quarterly',
  });
  assert.equal(readTradingViewFundAsOf(spy), '2026-10-15');
});

test('BND: 1,000 rows of 17,397, largest first, cut and marked truncated', () => {
  const bnd = normalize('NASDAQ:BND');
  assert.equal(bnd.holdings.rows.length, FUND_HOLDINGS_LIMIT);
  assert.equal(bnd.holdings.total, 17_397);
  assert.equal(bnd.holdings.truncated, true);
  assert.equal(bnd.holdings.asOf, '2026-06-30');
  assert.deepEqual(bnd.holdings.rows[0].slice(0, 3), [null, 'U.S. Dollar', 1.237585]);
  for (let index = 1; index < bnd.holdings.rows.length; index += 1) {
    assert.ok((bnd.holdings.rows[index - 1][2] ?? 0) >= (bnd.holdings.rows[index][2] ?? 0));
  }
  // The raw regions keep Pacific and a negative N/A; the app drops them from the list.
  assert.deepEqual(
    bnd.regions.regions.map((region) => region.name),
    [
      'North America',
      'Europe',
      'Asia',
      'Cash',
      'Latin America',
      'Pacific',
      'Middle East',
      'Africa',
      'N/A',
    ],
  );
  assert.equal(bnd.exposure.types.at(-1)?.members.at(-1)?.weight, -0.240359);
  // The whole document stays near the size the answer budget assumed.
  assert.ok(JSON.stringify(bnd).length < 120_000);
});

test('VXX: an exchange-traded note sends fund info only', () => {
  const vxx = normalize('CBOE:VXX');
  assert.equal(isExchangeTradedNote(vxx), true);
  assert.equal(vxx.exposure.status, 'absent');
  assert.equal(vxx.regions.status, 'absent');
  assert.equal(vxx.holdings.status, 'absent');
  assert.equal(vxx.payouts.status, 'none');
  assert.deepEqual(vxx.payouts.rows, []);
  assert.equal(vxx.info.distributionTaxTreatment, 'no-distributions');
  assert.equal(vxx.info.replicationMethod, null);
  assert.equal(vxx.info.cfiCode, null);
  assert.equal(readTradingViewFundAsOf(vxx), null);
});

test('GLD and IBIT: a grantor trust with one holding, and one with none', () => {
  const gld = normalize('AMEX:GLD');
  assert.equal(gld.holdings.rows.length, 1);
  assert.equal(gld.regions.status, 'absent');
  assert.equal(gld.payouts.status, 'none');
  const ibit = normalize('NASDAQ:IBIT');
  assert.equal(ibit.holdings.status, 'absent');
  assert.equal(ibit.info.dividendTreatment, 'Capitalizes');
});

test('the documents are deterministic: frames split or ordered differently hash the same', () => {
  for (const ticker of merged.keys()) {
    const values = readValues(ticker);
    const reversed = Object.fromEntries(Object.entries(values).reverse());
    assert.equal(
      hash(normalizeTradingViewFund(ticker, values).document),
      hash(normalizeTradingViewFund(ticker, reversed).document),
      ticker,
    );
  }
});

test('hostile answers never throw except misaligned payouts, and keep every other block', () => {
  assert.equal(normalizeTradingViewFund('X:Y', {}).document, null);
  const { document } = normalizeTradingViewFund('X:Y', {
    legal_structure: '  ',
    issuer: 42,
    homepage: 'javascript:alert(1)',
    figi: { 'exchange-level': 'BBG1' },
    launch_date: -1,
    actively_managed: 'maybe',
    category: 26,
    etf_asset_type_exposure: [null, { name: '' }, { name: 'Stock', weight: 'x', subtypes: 'no' }],
    etf_region_exposure: 'none',
    top_holdings: [{ weight: 5 }, { name: ' Cash ', weight: null }, 'row'],
    dividend_ex_date_h: [],
    business_description: '',
    ['__proto__' as string]: { polluted: true },
  });
  assert.ok(document);
  assert.equal(document.legalStructure, null);
  assert.equal(document.info.issuer, null);
  assert.equal(document.info.homepage, null);
  assert.equal(document.info.figi, 'BBG1');
  assert.equal(document.info.launchDate, null);
  assert.equal(document.info.activelyManaged, null);
  assert.equal(document.classification.category, '26');
  assert.deepEqual(document.exposure, {
    status: 'ok',
    types: [{ name: 'Stock', weight: null, members: [] }],
  });
  assert.deepEqual(document.regions, { status: 'none', regions: [] });
  assert.deepEqual(document.holdings.rows, [[null, 'Cash', null, null, null]]);
  assert.equal(document.profile.status, 'none');
  assert.equal(({} as Record<string, unknown>).polluted, undefined);
  assert.throws(
    () =>
      normalizeTradingViewFund('X:Y', {
        dividend_ex_date_h: [1],
        dividend_amount_h: [],
      }),
    /misaligned/,
  );
});

test('the fund About takes the symbol description, as a company profile does', () => {
  const profile = { status: 'ok' as const, about: 'Socket text.' };
  assert.deepEqual(withFundSymbolDescription(profile, 'Page text.'), {
    status: 'ok',
    about: 'Page text.',
    aboutSource: 'symbol-description',
  });
  assert.deepEqual(withFundSymbolDescription(profile, null), {
    status: 'ok',
    about: 'Socket text.',
    aboutSource: 'quote',
  });
  const none = { status: 'absent' as const, about: null };
  assert.equal(withFundSymbolDescription(none, null), none);
});

test('the fund scan document reads its columns by position; no row is every figure null', () => {
  const row = FUND_SCAN_COLUMNS.map((column) =>
    column === 'currency' ? 'USD' : column === 'aum' ? 818_712_907_945.775 : column === 'Perf.5Y' ? 71.61 : null,
  );
  const document = normalizeTradingViewFundScan('AMEX:SPY', row);
  assert.equal(document.kind, 'fund-scan');
  assert.equal(document.source, 'tradingview');
  assert.equal(document.currency, 'USD');
  assert.equal(document.keyStats.aum, 818_712_907_945.775);
  assert.equal(document.returns.price['5Y'], 71.61);
  assert.equal(document.returns.navTotal['5Y'], null);
  const missing = normalizeTradingViewFundScan('AMEX:SPY', null);
  assert.equal(missing.currency, null);
  assert.ok(Object.values(missing.keyStats).every((value) => value === null));
  assert.throws(() => normalizeTradingViewFundScan('AMEX:SPY', [1, 2]), /Expected 19/);
});

test('the series document keeps every AUM day and the last 400 days of flows', () => {
  const day = (iso: string) => Date.parse(`${iso}T14:30:00Z`) / 1000;
  const bars = (from: string, count: number, value: (index: number) => number) =>
    Array.from({ length: count }, (_, index) => ({
      i: index,
      v: [day(from) + index * 86_400, value(index), value(index), value(index), value(index)],
    }));
  const aumBars = bars('2024-01-01', 800, (index) => 1_000_000.4 + index);
  const document = normalizeTradingViewFundSeries('AMEX:SPY', {
    aum: { kind: 'ok', currency: ' USD ', bars: [...aumBars].reverse() },
    flows: { kind: 'ok', currency: 'USD', bars: bars('2024-01-01', 800, (index) => index - 400.6) },
  });
  assert.ok(document);
  assert.equal(document.currency, 'USD');
  assert.equal(document.aum.days.length, 800);
  assert.equal(document.aum.values[0], 1_000_000);
  assert.ok(document.aum.days.every((value, index, days) => index === 0 || days[index - 1] < value));
  assert.equal(document.flows.days.length, FUND_FLOWS_SERIES_DAYS);
  assert.equal(document.flows.days.at(-1), document.aum.days.at(-1));
  assert.equal(readTradingViewFundSeriesAsOf(document), '2026-03-10');
  assert.equal(
    normalizeTradingViewFundSeries('X:Y', { aum: { kind: 'missing' }, flows: { kind: 'missing' } }),
    null,
  );
  // No readable day on either series is no data, however the series resolved.
  assert.equal(
    normalizeTradingViewFundSeries('X:Y', {
      aum: { kind: 'missing' },
      flows: { kind: 'ok', currency: null, bars: [{ v: ['bad'] }] },
    }),
    null,
  );
  const flowsOnly = normalizeTradingViewFundSeries('X:Y', {
    aum: { kind: 'missing' },
    flows: { kind: 'ok', currency: null, bars: bars('2026-01-05', 3, (index) => index - 1) },
  });
  assert.deepEqual(flowsOnly?.aum, { status: 'absent', days: [], values: [] });
  assert.equal(flowsOnly?.flows.status, 'ok');
  assert.deepEqual(flowsOnly?.flows.values, [-1, 0, 1]);
  const aumWithoutFlowDays = normalizeTradingViewFundSeries('X:Y', {
    aum: { kind: 'ok', currency: 'USD', bars: bars('2026-01-05', 3, () => 5) },
    flows: { kind: 'ok', currency: 'USD', bars: [] },
  });
  assert.deepEqual(aumWithoutFlowDays?.flows, { status: 'none', days: [], values: [] });
});

test('a fund series symbol is FUND:{EX};{SYM};{KIND}', () => {
  assert.equal(toFundSeriesSymbol('AMEX:SPY', 'AUM_D'), 'FUND:AMEX;SPY;AUM_D');
  assert.equal(toFundSeriesSymbol('NYSE:BRK.B', 'FUND_FLOWS_D'), 'FUND:NYSE;BRK.B;FUND_FLOWS_D');
  assert.equal(toFundSeriesSymbol('SPY', 'AUM_D'), null);
  assert.equal(toFundSeriesSymbol('AMEX:', 'AUM_D'), null);
});
