import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import type {
  TradingViewQuoteDocument,
  YahooDividendsDocument,
} from '../../../packages/scanner-core/src/financials/document.ts';
import {
  readAnnualEarnings,
  readForwardRatios,
  readQuoteDocument,
  readQuotePayouts,
  readReportDates,
  readYahooDividendsDocument,
} from '../features/financials/lib/quote-document.ts';
import type { FinancialsReady } from '../types/financials.ts';
import {
  COMPANY_FIXTURE_NAMES,
  loadPrePhase4Fixture,
  loadReadyFixture,
} from './fixtures/financials/financials-fixtures.mts';

// Hand-built documents in the stored shape, so each mutation below breaks exactly one part.
const buildQuote = (): TradingViewQuoteDocument => ({
  schemaVersion: 1,
  source: 'tradingview-quote',
  contentRevision: 1,
  ticker: 'NASDAQ:AAPL',
  currency: 'USD',
  groups: { earnings: 'ok', reportDates: 'ok', forward: 'ok', dividends: 'ok' },
  annualEarnings: [
    { period: '2025', actual: 7.46, estimate: 7.37, reported: true },
    { period: '2026', actual: null, estimate: 8.2, reported: false },
  ],
  annualRevenues: [
    { period: '2025', actual: 416_161_000_000, estimate: 415_000_000_000, reported: true },
    { period: '2026', actual: null, estimate: 450_000_000_000, reported: false },
  ],
  reportDates: {
    quarterly: [
      { period: '2026-Q2', releasedAt: Date.UTC(2026, 4, 1, 20, 30) },
      { period: '2026-Q3', releasedAt: Date.UTC(2026, 6, 31, 20, 30) },
    ],
    annual: [{ period: '2025', releasedAt: Date.UTC(2025, 9, 30, 20, 30) }],
  },
  nextReport: {
    releasedAt: Date.UTC(2026, 9, 29, 20, 30),
    publicationType: 10,
    annualReleasedAt: Date.UTC(2026, 9, 29),
  },
  forward: {
    annualPeriods: ['2024', '2025'],
    quarterlyPeriods: ['2026-Q2', '2026-Q3'],
    annual: { 'price-to-sales': [8.1, 9.2], 'price-to-earnings': [null, 30.4] },
    quarterly: { 'price-to-book': [7.5, 7.63] },
    ntm: {
      revenue: 450_000_000_000,
      eps: 8.2,
      ebitda: 150_000_000_000,
      ebit: 135_000_000_000,
      'book-value-per-share': 37.210823,
    },
  },
  dividends: [
    {
      exDate: '2024-11-08',
      recordDate: '2024-11-11',
      paymentDate: '2024-11-14',
      amount: 0.25,
      frequency: 'Quarterly',
    },
    { exDate: '2026-11-09', recordDate: '2026-11-09', paymentDate: null, amount: 0.27, frequency: null },
  ],
});

const buildYahoo = (): YahooDividendsDocument => ({
  schemaVersion: 1,
  source: 'yahoo-dividends',
  yahooSymbol: 'AAPL',
  currency: 'USD',
  payouts: [
    { exDate: '2026-05-11', amount: 0.26 },
    { exDate: '2026-08-10', amount: 0.27 },
  ],
});

const withDocuments = (quote: unknown, yahooDividends: unknown = null): FinancialsReady => {
  const fixture = loadReadyFixture('aapl');
  return {
    ...fixture,
    sections: { ...fixture.sections, quote: 'ready', yahooDividends: 'ready' },
    quote: quote as TradingViewQuoteDocument,
    yahooDividends: yahooDividends as YahooDividendsDocument,
  };
};

describe('readQuoteDocument', () => {
  test('reads a ready, well-formed document and nothing else', () => {
    const quote = buildQuote();
    const response = withDocuments(quote);
    assert.equal(readQuoteDocument(response, 'ready'), quote);
    assert.equal(readQuoteDocument(response, 'loading'), null);
    assert.equal(readQuoteDocument(response, 'unavailable'), null);
    assert.equal(readQuoteDocument(withDocuments(null), 'ready'), null);
    // A body from a scanner older than Phase 4 has no `quote` key at all.
    assert.equal(readQuoteDocument(loadPrePhase4Fixture('aapl'), 'ready'), null);
  });

  const mutations: ReadonlyArray<readonly [string, (quote: Record<string, any>) => void]> = [
    ['another source', (quote) => (quote.source = 'tradingview')],
    ['another schema version', (quote) => (quote.schemaVersion = 2)],
    ['a group status outside the three', (quote) => (quote.groups.dividends = 'partial')],
    ['a missing group', (quote) => delete quote.groups.forward],
    ['annual points that are not an array', (quote) => (quote.annualEarnings = {})],
    ['a point whose actual is text', (quote) => (quote.annualRevenues[0].actual = '416 B')],
    ['a point without its reported flag', (quote) => delete quote.annualEarnings[1].reported],
    ['a report date that is not a number', (quote) => (quote.reportDates.annual[0].releasedAt = null)],
    ['report dates that are not an array', (quote) => (quote.reportDates.quarterly = null)],
    ['a publication type as text', (quote) => (quote.nextReport.publicationType = '10')],
    ['a forward array longer than its labels', (quote) => quote.forward.annual['price-to-sales'].push(1)],
    ['a forward value as text', (quote) => (quote.forward.quarterly['price-to-book'][0] = '7.5')],
    ['an NTM estimate missing', (quote) => delete quote.forward.ntm.eps],
    ['a payout amount as text', (quote) => (quote.dividends[0].amount = '0.25')],
    ['a payout without an ex-date', (quote) => delete quote.dividends[1].exDate],
    ['a currency that is not text', (quote) => (quote.currency = 840)],
  ];
  for (const [name, mutate] of mutations) {
    test(`rejects ${name}`, () => {
      const quote = structuredClone(buildQuote()) as unknown as Record<string, any>;
      mutate(quote);
      assert.equal(readQuoteDocument(withDocuments(quote), 'ready'), null);
    });
  }

  test('ignores keys it does not know: content revisions only add fields', () => {
    const quote = structuredClone(buildQuote()) as unknown as Record<string, any>;
    quote.contentRevision = 2;
    quote.funds = { holdings: [] };
    quote.forward.annual['price-to-cash-flow'] = 'not read';
    assert.equal(readQuoteDocument(withDocuments(quote), 'ready'), quote);
  });
});

describe('quote readers', () => {
  const quote = buildQuote();

  test('readAnnualEarnings: EPS or revenue as stored, nothing without a document', () => {
    assert.deepEqual(
      readAnnualEarnings(quote, 'eps').map((point) => point.period),
      ['2025', '2026'],
    );
    assert.equal(readAnnualEarnings(quote, 'revenue')[0].actual, 416_161_000_000);
    assert.deepEqual(readAnnualEarnings(null, 'eps'), []);
  });

  test('readReportDates: label to release instant, per cadence', () => {
    const quarterly = readReportDates(quote, 'quarterly');
    assert.equal(quarterly.size, 2);
    assert.equal(quarterly.get('2026-Q3'), Date.UTC(2026, 6, 31, 20, 30));
    assert.equal(readReportDates(quote, 'annual').get('2025'), Date.UTC(2025, 9, 30, 20, 30));
    assert.equal(readReportDates(quote, 'annual').get('2026'), undefined);
    assert.equal(readReportDates(null, 'quarterly').size, 0);
  });

  test('readQuotePayouts: rows only when the dividends group is ok and has any', () => {
    assert.equal(readQuotePayouts(quote)?.length, 2);
    assert.equal(readQuotePayouts(quote)?.[1].paymentDate, null);
    for (const status of ['none', 'absent'] as const) {
      assert.equal(readQuotePayouts({ ...quote, groups: { ...quote.groups, dividends: status } }), null);
    }
    assert.equal(readQuotePayouts({ ...quote, dividends: [] }), null);
    assert.equal(readQuotePayouts(null), null);
  });

  test('readForwardRatios: the forward arrays and NTM estimates, nothing without a document', () => {
    const forward = readForwardRatios(quote);
    assert.deepEqual(forward?.annual['price-to-earnings'], [null, 30.4]);
    assert.equal(forward?.ntm['book-value-per-share'], 37.210823);
    assert.equal(forward?.annual['enterprise-value-to-ebit'], undefined);
    assert.equal(readForwardRatios(null), null);
  });
});

describe('readYahooDividendsDocument', () => {
  test('reads a ready, well-formed document and nothing else', () => {
    const yahoo = buildYahoo();
    const response = withDocuments(null, yahoo);
    assert.equal(readYahooDividendsDocument(response, 'ready'), yahoo);
    assert.equal(readYahooDividendsDocument(response, 'loading'), null);
    assert.equal(readYahooDividendsDocument(loadPrePhase4Fixture('aapl'), 'ready'), null);
  });

  test('rejects another source, a malformed payout, or payouts that are not an array', () => {
    const cases: ReadonlyArray<(yahoo: Record<string, any>) => void> = [
      (yahoo) => (yahoo.source = 'tradingview-quote'),
      (yahoo) => (yahoo.schemaVersion = 0),
      (yahoo) => (yahoo.payouts[0].amount = null),
      (yahoo) => (yahoo.payouts[1].exDate = 1_786_406_400_000),
      (yahoo) => (yahoo.payouts = null),
      (yahoo) => delete yahoo.yahooSymbol,
    ];
    for (const mutate of cases) {
      const yahoo = structuredClone(buildYahoo()) as unknown as Record<string, any>;
      mutate(yahoo);
      assert.equal(readYahooDividendsDocument(withDocuments(null, yahoo), 'ready'), null);
    }
  });
});

describe('the committed fixtures', () => {
  // Built by tests/fixtures/financials/build-financials-fixtures.mts from the provider captures
  // through the scanner's normalizers: the readers must take what the scanner stores.
  test('every quote document passes readQuoteDocument', () => {
    for (const name of [...COMPANY_FIXTURE_NAMES, 'aapl-yahoo-dividends']) {
      const fixture = loadReadyFixture(name);
      assert.equal(fixture.sections.quote, 'ready', name);
      assert.ok(fixture.quote, name);
      assert.equal(readQuoteDocument(fixture, 'ready'), fixture.quote, name);
      assert.equal(readYahooDividendsDocument(fixture, 'ready'), fixture.yahooDividends ?? null);
    }
  });

  test("aapl-yahoo-dividends: no quote payouts, so the payout rows are Yahoo's", () => {
    const fixture = loadReadyFixture('aapl-yahoo-dividends');
    const quote = readQuoteDocument(fixture, 'ready');
    assert.equal(quote?.groups.dividends, 'absent');
    assert.equal(readQuotePayouts(quote), null);
    const yahoo = readYahooDividendsDocument(fixture, 'ready');
    assert.equal(yahoo?.yahooSymbol, 'AAPL');
    assert.equal(yahoo?.payouts.length, 35);
    // The same symbol's own fixture keeps TradingView's payouts and no Yahoo document.
    const aapl = loadReadyFixture('aapl');
    assert.ok((readQuotePayouts(readQuoteDocument(aapl, 'ready'))?.length ?? 0) > 0);
    assert.equal(aapl.sections.yahooDividends, 'unavailable');
    assert.equal(readYahooDividendsDocument(aapl, 'ready'), null);
  });
});
