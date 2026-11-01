import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import type {
  TradingViewQuoteDocument,
  YahooDividendsDocument,
} from '../../../packages/scanner-core/src/financials/document.ts';
import {
  readAnnualEarnings,
  readForwardRatios,
  readQuoteAnnualExactReleaseState,
  readQuoteCapitalStructureState,
  readQuoteDocument,
  readQuoteHistoryState,
  readQuoteLayoutState,
  readQuotePayouts,
  readQuoteProfileState,
  readQuoteSegmentsState,
  readReportDates,
  readWebsiteHost,
  readYahooDividendsDocument,
} from '../features/financials/lib/quote-document.ts';
import type { FinancialsSourceReadiness } from '../features/financials/types.ts';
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

// ---------------------------------------------------------------------------------------------
// Content revision 2: the profile and segments blocks
// ---------------------------------------------------------------------------------------------

/** `buildQuote()` at revision 2, with both blocks. */
const buildRevisionTwoQuote = (): TradingViewQuoteDocument => ({
  ...buildQuote(),
  contentRevision: 2,
  profile: {
    status: 'ok',
    ceo: 'Jane Doe',
    founded: 1976,
    website: 'http://www.example.com/',
    about: 'A company.',
  },
  segments: {
    bySource: {
      status: 'ok',
      periods: ['2024', '2025'],
      series: [
        { label: 'Products', values: [300_000_000_000, 310_000_000_000] },
        { label: 'Eliminations', values: [-1_000_000, null] },
      ],
    },
    byCountry: { status: 'absent', periods: [], series: [] },
  },
});

/** A body with `quote` as given, `refreshing` as given. */
const withQuote = (quote: unknown, refreshing = false): FinancialsReady => ({
  ...withDocuments(quote),
  refreshing,
});

const READINESS: readonly FinancialsSourceReadiness[] = ['ready', 'loading', 'unavailable'];

describe('readQuoteProfileState and readQuoteSegmentsState', () => {
  test('the truth table: readiness × block stored × refreshing × polling', () => {
    const present = buildRevisionTwoQuote();
    const absent: Partial<TradingViewQuoteDocument> = { ...present, contentRevision: 1 };
    delete absent.profile;
    delete absent.segments;
    let rows = 0;
    for (const readiness of READINESS) {
      for (const stored of [true, false]) {
        for (const refreshing of [true, false]) {
          for (const isPolling of [true, false]) {
            const response = withQuote(stored ? present : absent, refreshing);
            const label = JSON.stringify({ readiness, stored, refreshing, isPolling });
            const expected =
              readiness === 'loading'
                ? { status: 'loading' }
                : readiness === 'unavailable'
                  ? { status: 'unavailable', reason: 'source-unavailable' }
                  : !stored
                    ? refreshing && isPolling
                      ? { status: 'loading' }
                      : { status: 'unavailable', reason: 'not-stored-yet' }
                    : null;
            const profile = readQuoteProfileState(response, readiness, isPolling);
            const segments = readQuoteSegmentsState(response, readiness, isPolling);
            if (expected === null) {
              assert.deepEqual(profile, { status: 'ready', block: present.profile }, label);
              assert.deepEqual(
                segments,
                { status: 'ready', block: { currency: 'USD', segments: present.segments } },
                label,
              );
            } else {
              assert.deepEqual(profile, expected, label);
              assert.deepEqual(segments, expected, label);
            }
            rows += 1;
          }
        }
      }
    }
    assert.equal(rows, 24);
  });

  test('no usable quote document reads source-unavailable, never not-stored-yet', () => {
    for (const response of [
      withQuote(null, true),
      withQuote({ ...buildRevisionTwoQuote(), source: 'tradingview' }, true),
      loadPrePhase4Fixture('aapl'),
    ]) {
      for (const isPolling of [true, false]) {
        const unavailable = { status: 'unavailable', reason: 'source-unavailable' };
        assert.deepEqual(readQuoteProfileState(response, 'ready', isPolling), unavailable);
        assert.deepEqual(readQuoteSegmentsState(response, 'ready', isPolling), unavailable);
      }
    }
  });

  const profileMutations: ReadonlyArray<readonly [string, (quote: Record<string, any>) => void]> = [
    ['a profile that is null', (quote) => (quote.profile = null)],
    ['a profile that is an array', (quote) => (quote.profile = [])],
    ['a status outside the three', (quote) => (quote.profile.status = 'partial')],
    ['a CEO that is not text', (quote) => (quote.profile.ceo = 42)],
    ['a founded year that is not an integer', (quote) => (quote.profile.founded = 1997.5)],
    ['a founded year as text', (quote) => (quote.profile.founded = '1997')],
    ['a javascript: website', (quote) => (quote.profile.website = 'javascript:alert(1)')],
    ['a website with credentials', (quote) => (quote.profile.website = 'http://u:p@example.com/')],
    ['a website that is not a URL', (quote) => (quote.profile.website = 'example.com')],
    ['an About that is not text', (quote) => (quote.profile.about = { text: 'x' })],
    ['a missing status', (quote) => delete quote.profile.status],
  ];
  const segmentMutations: ReadonlyArray<readonly [string, (quote: Record<string, any>) => void]> = [
    ['segments that are null', (quote) => (quote.segments = null)],
    ['a missing breakdown', (quote) => delete quote.segments.byCountry],
    ['a breakdown status outside the three', (quote) => (quote.segments.bySource.status = 'stale')],
    ['periods that are numbers', (quote) => (quote.segments.bySource.periods = [2024, 2025])],
    ['series that are not an array', (quote) => (quote.segments.bySource.series = {})],
    ['a label that is not text', (quote) => (quote.segments.bySource.series[0].label = 7)],
    ['values longer than the periods', (quote) => quote.segments.bySource.series[0].values.push(1)],
    ['a value as text', (quote) => (quote.segments.bySource.series[0].values[0] = '300 B')],
    ['a non-finite value', (quote) => (quote.segments.bySource.series[1].values[1] = Infinity)],
  ];
  for (const [block, mutations] of [
    ['profile', profileMutations],
    ['segments', segmentMutations],
  ] as const) {
    for (const [name, mutate] of mutations) {
      test(`${block}: ${name} fails that block alone`, () => {
        const quote = structuredClone(buildRevisionTwoQuote()) as unknown as Record<string, any>;
        mutate(quote);
        const response = withQuote(quote);
        const unavailable = { status: 'unavailable', reason: 'source-unavailable' };
        const profile = readQuoteProfileState(response, 'ready', false);
        const segments = readQuoteSegmentsState(response, 'ready', false);
        assert.deepEqual(block === 'profile' ? profile : segments, unavailable);
        assert.equal((block === 'profile' ? segments : profile).status, 'ready');
        // Every Phase 4 reader still takes the document.
        const document = readQuoteDocument(response, 'ready');
        assert.equal(document, quote);
        assert.equal(readAnnualEarnings(document, 'eps').length, 2);
        assert.equal(readQuotePayouts(document)?.length, 2);
      });
    }
  }

  test('profile: an http(s) website with no host to print reads ready, every field kept', () => {
    for (const website of ['http://www./', 'https://www./about']) {
      const quote = buildRevisionTwoQuote();
      quote.profile = { ...quote.profile!, website };
      assert.deepEqual(readQuoteProfileState(withQuote(quote), 'ready', false), {
        status: 'ready',
        block: {
          status: 'ok',
          ceo: 'Jane Doe',
          founded: 1976,
          website,
          about: 'A company.',
        },
      });
    }
  });

  test('segments need the quote currency; the profile does not', () => {
    const response = withQuote({ ...buildRevisionTwoQuote(), currency: null });
    assert.deepEqual(readQuoteSegmentsState(response, 'ready', false), {
      status: 'unavailable',
      reason: 'source-unavailable',
    });
    assert.equal(readQuoteProfileState(response, 'ready', false).status, 'ready');
  });

  test('a block present at revision 1 is still read: block presence decides, not the revision', () => {
    const response = withQuote({ ...buildRevisionTwoQuote(), contentRevision: 1 }, true);
    assert.equal(readQuoteProfileState(response, 'ready', true).status, 'ready');
    assert.equal(readQuoteSegmentsState(response, 'ready', true).status, 'ready');
  });
});

describe('readWebsiteHost', () => {
  test('the host without the scheme, a leading www. or the path', () => {
    const cases: [string, string | null][] = [
      ['http://www.ao-inc.com/', 'ao-inc.com'],
      ['https://investor.example.com/path?x=1#top', 'investor.example.com'],
      ['http://www.ssga.com/us/en/intermediary/etfs/spdr-sp-500-etf-trust-spy', 'ssga.com'],
      ['HTTP://WWW.Example.COM', 'example.com'],
      ['http://wwwexample.com/', 'wwwexample.com'],
      ['http://www.www.example.com/', 'www.example.com'],
      ['http://example.com:8080/', 'example.com'],
      // An IDN host is printed as `new URL()` stores it.
      ['http://b\u00fccher.de/', 'xn--bcher-kva.de'],
      ['javascript:alert(1)', null],
      ['ftp://example.com/', null],
      ['data:text/html,hi', null],
      ['http://user:secret@example.com/', null],
      ['example.com', null],
      ['', null],
      ['http://www./', null],
    ];
    for (const [href, host] of cases) assert.equal(readWebsiteHost(href), host, href);
  });
});

describe('the committed fixtures at revision 3', () => {
  test('every company fixture but the quote revision-1 variant carries every block, ready', () => {
    for (const name of [...COMPANY_FIXTURE_NAMES, 'aapl-yahoo-dividends']) {
      if (name === 'aaoi-quote-revision-1') continue;
      const fixture = loadReadyFixture(name);
      assert.equal(fixture.quote?.contentRevision, 3, name);
      for (const readState of [
        readQuoteAnnualExactReleaseState,
        readQuoteLayoutState,
        readQuoteCapitalStructureState,
        readQuoteHistoryState,
      ]) {
        assert.equal(readState(fixture, 'ready', false).status, 'ready', name);
      }
      const profile = readQuoteProfileState(fixture, 'ready', false);
      const segments = readQuoteSegmentsState(fixture, 'ready', false);
      assert.equal(profile.status, 'ready', name);
      assert.equal(segments.status, 'ready', name);
      if (profile.status !== 'ready' || segments.status !== 'ready') continue;
      assert.equal(profile.block.status, 'ok', name);
      assert.equal(segments.block.segments.bySource.status, 'ok', name);
      assert.equal(segments.block.segments.byCountry.status, 'ok', name);
      assert.equal(segments.block.currency, 'USD', name);
    }
  });

  test('AAOI: the profile TradingView sends, and a host for the Website fact', () => {
    const profile = readQuoteProfileState(loadReadyFixture('aaoi'), 'ready', false);
    assert.equal(profile.status, 'ready');
    if (profile.status !== 'ready') return;
    assert.equal(profile.block.founded, 1997);
    assert.equal(profile.block.ceo, 'Chih Hsiang Lin');
    assert.equal(profile.block.website, 'http://www.ao-inc.com/');
    assert.equal(readWebsiteHost(profile.block.website!), 'ao-inc.com');
    // A length-preserving stand-in for TradingView's text (the capture's provenance).
    assert.equal(profile.block.about?.length, 427);
  });

  test('aaoi-quote-revision-1: the Phase 4 views read it; the blocks wait for their revision', () => {
    const fixture = loadReadyFixture('aaoi-quote-revision-1');
    const quote = readQuoteDocument(fixture, 'ready');
    assert.equal(quote?.contentRevision, 1);
    assert.equal(readAnnualEarnings(quote, 'eps').length > 0, true);
    for (const readState of [
      readQuoteProfileState,
      readQuoteSegmentsState,
      readQuoteAnnualExactReleaseState,
      readQuoteLayoutState,
      readQuoteCapitalStructureState,
      readQuoteHistoryState,
    ]) {
      assert.deepEqual(readState(fixture, 'ready', true), {
        status: 'unavailable',
        reason: 'not-stored-yet',
      });
      assert.deepEqual(readState({ ...fixture, refreshing: true }, 'ready', true), {
        status: 'loading',
      });
      assert.deepEqual(readState({ ...fixture, refreshing: true }, 'ready', false), {
        status: 'unavailable',
        reason: 'not-stored-yet',
      });
    }
  });
});

// ---------------------------------------------------------------------------------------------
// Content revision 3: the annual release time, layout, capital structure and history
// ---------------------------------------------------------------------------------------------

/** `buildRevisionTwoQuote()` at revision 3, with every revision-3 block. */
const buildRevisionThreeQuote = (): TradingViewQuoteDocument => {
  const quote = buildRevisionTwoQuote();
  return {
    ...quote,
    contentRevision: 3,
    nextReport: { ...quote.nextReport, annualExactReleasedAt: Date.UTC(2026, 9, 29, 20, 30) },
    layout: { reportType: 'banking', viewMode: 'banking' },
    capitalStructure: {
      preferred_stock_carrying_value_fq: 21_040_000_000,
      preferred_stock_carrying_value_fh: null,
      minority_interest_fq: null,
      minority_interest_fh: null,
      cash_n_due_f_banks_fq: 21_259_000_000,
      cash_n_due_f_banks_fh: null,
    },
    history: {
      annualPeriods: ['2024', '2025'],
      quarterlyPeriods: ['2026-Q2', '2026-Q3'],
      annual: { loans_net: [1_410_595_000_000, 1_698_924_000_000], cost_of_goods: [null, null] },
      quarterly: { common_equity_tier1_ratio: [14.248524621656209, 14.05246514860012] },
    },
  };
};

/** Each revision-3 reader with the block it reads ready from `buildRevisionThreeQuote()`. */
const REVISION_3_READERS = [
  [
    'annual release time',
    readQuoteAnnualExactReleaseState,
    (quote: TradingViewQuoteDocument) => quote.nextReport.annualExactReleasedAt,
  ],
  ['layout', readQuoteLayoutState, (quote: TradingViewQuoteDocument) => quote.layout],
  [
    'capital structure',
    readQuoteCapitalStructureState,
    (quote: TradingViewQuoteDocument) => ({ currency: 'USD', values: quote.capitalStructure }),
  ],
  [
    'history',
    readQuoteHistoryState,
    (quote: TradingViewQuoteDocument) => ({ currency: 'USD', history: quote.history }),
  ],
] as const;

describe('the revision-3 readers', () => {
  test('the truth table: readiness × block stored × refreshing × polling', () => {
    const present = buildRevisionThreeQuote();
    // A revision-2 document: the earlier blocks ready, the revision-3 ones not stored yet.
    const absent = structuredClone(present) as Partial<TradingViewQuoteDocument>;
    absent.contentRevision = 2;
    delete absent.nextReport!.annualExactReleasedAt;
    delete absent.layout;
    delete absent.capitalStructure;
    delete absent.history;
    let rows = 0;
    for (const readiness of READINESS) {
      for (const stored of [true, false]) {
        for (const refreshing of [true, false]) {
          for (const isPolling of [true, false]) {
            const response = withQuote(stored ? present : absent, refreshing);
            const label = JSON.stringify({ readiness, stored, refreshing, isPolling });
            const expected =
              readiness === 'loading'
                ? { status: 'loading' }
                : readiness === 'unavailable'
                  ? { status: 'unavailable', reason: 'source-unavailable' }
                  : !stored
                    ? refreshing && isPolling
                      ? { status: 'loading' }
                      : { status: 'unavailable', reason: 'not-stored-yet' }
                    : null;
            for (const [name, readState, readBlock] of REVISION_3_READERS) {
              assert.deepEqual(
                readState(response, readiness, isPolling),
                expected ?? { status: 'ready', block: readBlock(present) },
                `${name} ${label}`,
              );
            }
            if (readiness === 'ready' && !stored) {
              // The revision-2 blocks of the same document read ready.
              assert.equal(readQuoteProfileState(response, readiness, isPolling).status, 'ready');
            }
            rows += 1;
          }
        }
      }
    }
    assert.equal(rows, 24);
  });

  test('a release time and a layout TradingView did not send read ready as null', () => {
    const quote = buildRevisionThreeQuote();
    quote.nextReport.annualExactReleasedAt = null;
    quote.layout = { reportType: null, viewMode: null };
    const response = withQuote(quote);
    assert.deepEqual(readQuoteAnnualExactReleaseState(response, 'ready', false), {
      status: 'ready',
      block: null,
    });
    assert.deepEqual(readQuoteLayoutState(response, 'ready', false), {
      status: 'ready',
      block: { reportType: null, viewMode: null },
    });
  });

  const mutations: ReadonlyArray<
    readonly [string, string, (quote: Record<string, any>) => void]
  > = [
    ['annual release time', 'as text', (quote) => (quote.nextReport.annualExactReleasedAt = '2026')],
    ['annual release time', 'not finite', (quote) => (quote.nextReport.annualExactReleasedAt = NaN)],
    ['layout', 'that is null', (quote) => (quote.layout = null)],
    ['layout', 'with a numeric template', (quote) => (quote.layout.reportType = 7)],
    [
      'layout',
      'with a template TradingView has not',
      (quote) => (quote.layout.reportType = 'reit'),
    ],
    ['layout', 'with an uppercase view mode', (quote) => (quote.layout.viewMode = 'Banking')],
    ['layout', 'without a view mode', (quote) => delete quote.layout.viewMode],
    ['capital structure', 'that is an array', (quote) => (quote.capitalStructure = [])],
    [
      'capital structure',
      'with a value as text',
      (quote) => (quote.capitalStructure.minority_interest_fq = '2.17 B'),
    ],
    [
      'capital structure',
      'missing a field',
      (quote) => delete quote.capitalStructure.cash_n_due_f_banks_fh,
    ],
    ['history', 'that is null', (quote) => (quote.history = null)],
    ['history', 'with numeric labels', (quote) => (quote.history.annualPeriods = [2024, 2025])],
    ['history', 'with a series longer than its labels', (quote) => quote.history.annual.loans_net.push(1)],
    [
      'history',
      'with a value as text',
      (quote) => (quote.history.quarterly.common_equity_tier1_ratio[0] = '14%'),
    ],
    ['history', 'with series that are not a record', (quote) => (quote.history.quarterly = [])],
  ];
  for (const [block, name, mutate] of mutations) {
    test(`${block}: ${name} fails that block alone`, () => {
      const quote = structuredClone(buildRevisionThreeQuote()) as unknown as Record<string, any>;
      mutate(quote);
      const response = withQuote(quote);
      for (const [reader, readState] of REVISION_3_READERS) {
        assert.deepEqual(
          readState(response, 'ready', false).status,
          reader === block ? 'unavailable' : 'ready',
          `${reader} after ${block} ${name}`,
        );
      }
      assert.equal(readQuoteProfileState(response, 'ready', false).status, 'ready');
      assert.equal(readQuoteDocument(response, 'ready'), quote);
    });
  }

  test('a history series name this app does not know is ignored, as later revisions add fields', () => {
    const quote = buildRevisionThreeQuote();
    (quote.history!.annual as Record<string, unknown>).future_field = ['not', 'checked'];
    assert.equal(readQuoteHistoryState(withQuote(quote), 'ready', false).status, 'ready');
  });

  test('capital structure and history need the quote currency; layout and the time do not', () => {
    const response = withQuote({ ...buildRevisionThreeQuote(), currency: null });
    const unavailable = { status: 'unavailable', reason: 'source-unavailable' };
    assert.deepEqual(readQuoteCapitalStructureState(response, 'ready', false), unavailable);
    assert.deepEqual(readQuoteHistoryState(response, 'ready', false), unavailable);
    assert.equal(readQuoteLayoutState(response, 'ready', false).status, 'ready');
    assert.equal(readQuoteAnnualExactReleaseState(response, 'ready', false).status, 'ready');
  });

  test("the committed JPM and TSM fixtures: TradingView's banking and industrial blocks", () => {
    const jpm = loadReadyFixture('jpm');
    assert.deepEqual(readQuoteLayoutState(jpm, 'ready', false), {
      status: 'ready',
      block: { reportType: 'banking', viewMode: 'banking' },
    });
    const capital = readQuoteCapitalStructureState(jpm, 'ready', false);
    assert.equal(capital.status, 'ready');
    if (capital.status === 'ready') {
      assert.equal(capital.block.values.cash_n_due_f_banks_fq, 21_259_000_000);
      assert.equal(capital.block.values.preferred_stock_carrying_value_fq, 21_040_000_000);
    }
    const tsm = readQuoteHistoryState(loadReadyFixture('tsm'), 'ready', false);
    assert.equal(tsm.status, 'ready');
    if (tsm.status === 'ready') {
      assert.equal(tsm.block.history.annualPeriods.length, 20);
      assert.equal(tsm.block.history.annual.cost_of_goods?.length, 20);
      assert.equal(tsm.block.history.quarterly.total_current_assets?.length, 32);
    }
  });

  test("the committed histories sit on TradingView's quarters (its page, 2026-10-31)", () => {
    // Total revenue of the two latest quarters as TradingView's own page session sent them; its
    // Statements table prints JPM's as 82.55 B and 76.19 B. These four reported a quarter between
    // the 2026-10-11 and 2026-10-31 captures, which length pins alone do not see.
    const latestQuarters: ReadonlyArray<readonly [string, readonly [number, number]]> = [
      ['tsm', [40_184_604_298.6861, 46_683_858_269.185196]],
      ['ko', [13_469_000_000, 13_441_000_000]],
      ['jpm', [82_547_000_000, 76_192_000_000]],
      ['googl', [119_690_000_000, 127_383_000_000]],
    ];
    for (const [name, revenue] of latestQuarters) {
      const state = readQuoteHistoryState(loadReadyFixture(name), 'ready', false);
      assert.equal(state.status, 'ready', name);
      if (state.status !== 'ready') continue;
      const { quarterlyPeriods, quarterly } = state.block.history;
      assert.deepEqual(quarterlyPeriods.slice(-2), ['2026-Q2', '2026-Q3'], name);
      assert.deepEqual(quarterly.total_revenue?.slice(-2), revenue, name);
    }
  });
});
