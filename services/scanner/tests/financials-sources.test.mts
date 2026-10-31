import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  FINANCIALS_SCHEMA_VERSION,
  TRADINGVIEW_QUOTE_CONTENT_REVISION,
  type QuoteGroupStatus,
  type TradingViewQuoteDocument,
  type TradingViewQuoteGroup,
} from '../../../packages/scanner-core/src/financials/document.ts';
import {
  buildSourceRefreshState,
  isQuoteDue,
  judgeQuoteSession,
  QuoteUnavailableError,
  readQuoteSessionWarnings,
  refreshQuoteDocuments,
  refreshYahooDividends,
  storeQuoteAnswer,
  SYMBOL_DESCRIPTION_PASS_BUDGET_MS,
  YAHOO_MAX_REQUESTS_PER_PASS,
  YahooUnavailableError,
  type FinancialsQuoteClient,
  type FinancialsSymbolDescriptionClient,
  type FinancialsYahooClient,
  type QuoteSessionEntry,
  type QuoteSymbolAnswer,
  type SourceStepContext,
  type SourceWork,
  type StoredSourceDocuments,
} from '../src/financials-sources.ts';

/**
 * The quote and Yahoo steps against a database double: which answer is stored, which is charged,
 * and when the status row is published. The Postgres suite (financials-refresh-postgres, T-R1 to
 * T-R17) runs the same steps inside real passes.
 */

/** 2026-10-09 12:00 UTC, 15:00 in Jerusalem: outside the quiet window. */
const NOON_MS = Date.UTC(2026, 9, 9, 12);

type Groups = Record<TradingViewQuoteGroup, QuoteGroupStatus>;
const ALL_OK: Groups = { earnings: 'ok', reportDates: 'ok', forward: 'ok', dividends: 'ok' };

const quoteDocument = (ticker: string, groups: Groups = ALL_OK): TradingViewQuoteDocument => ({
  schemaVersion: FINANCIALS_SCHEMA_VERSION,
  source: 'tradingview-quote',
  contentRevision: TRADINGVIEW_QUOTE_CONTENT_REVISION,
  ticker,
  currency: 'USD',
  groups,
  annualEarnings: [],
  annualRevenues: [],
  reportDates: {
    quarterly: [{ period: '2026-Q3', releasedAt: Date.UTC(2026, 6, 30, 20) }],
    annual: [],
  },
  nextReport: { releasedAt: null, publicationType: null, annualReleasedAt: null },
  forward: {
    annualPeriods: [],
    quarterlyPeriods: [],
    annual: {},
    quarterly: {},
    ntm: { revenue: null, eps: null, ebitda: null, ebit: null, 'book-value-per-share': null },
  },
  dividends: [],
  profile: {
    status: 'ok',
    ceo: 'Jane Doe',
    founded: 1886,
    website: 'https://www.example.com/',
    about: 'A beverage company.',
  },
  segments: {
    bySource: {
      status: 'ok',
      periods: ['2024', '2025'],
      series: [{ label: 'Concentrate', values: [24_000_000_000, 26_000_000_000] }],
    },
    byCountry: {
      status: 'ok',
      periods: ['2024', '2025'],
      series: [{ label: 'United States', values: [16_000_000_000, 17_000_000_000] }],
    },
  },
});

/** The same document as a session that lost the profile and segment fields writes it. */
const withoutBlocks = (document: TradingViewQuoteDocument): TradingViewQuoteDocument => ({
  ...document,
  profile: { status: 'absent', ceo: null, founded: null, website: null, about: null },
  segments: {
    bySource: { status: 'absent', periods: [], series: [] },
    byCountry: { status: 'absent', periods: [], series: [] },
  },
});

const work = (symbol: string, instrumentType = 'stock'): SourceWork => ({
  symbol,
  ticker: `NYSE:${symbol}`,
  listing: { viewKind: 'company', instrumentType },
});

/** Nothing stored: a company whose quote and Yahoo documents are both due. */
const nothingStored = (overrides: Partial<StoredSourceDocuments> = {}): StoredSourceDocuments => ({
  nowMs: NOON_MS,
  scan: null,
  quote: null,
  yahoo: null,
  quoteBackingOff: false,
  yahooBackingOff: false,
  quoteGroups: null,
  ...overrides,
});

const readyFacts = {
  status: 'ready' as const,
  stale: false,
  checkedAt: new Date(NOON_MS - 60_000),
  contentRevision: TRADINGVIEW_QUOTE_CONTENT_REVISION,
  quoteDividendsGroup: null,
  quoteNewestExDate: null,
  scanPaysDividends: false,
  scanHasQuarterlyEstimates: false,
  scanRecentExDateMs: null,
  scanLatestReleaseAtMs: null,
};

interface Statement {
  text: string;
  params: unknown[];
}

/**
 * The steps' statements answered in memory. `stateRows` answers the state read (one row per
 * symbol, as `readSourceRefreshStates` selects it); `readyStored` lists the symbols with a ready
 * document a confirmation finds.
 */
const createDb = (
  options: { stateRows?: Array<Record<string, unknown>>; readyStored?: string[] } = {},
) => {
  const statements: Statement[] = [];
  const query = async (text: string, params: unknown[] = []) => {
    statements.push({ text, params });
    if (text.includes('as wanted(symbol)')) {
      const rows = options.stateRows ?? [];
      return { rows, rowCount: rows.length };
    }
    if (text.includes("source = $3 and status = 'ready'")) {
      const found = options.readyStored?.includes(String(params[1])) ?? false;
      return { rows: [], rowCount: found ? 1 : 0 };
    }
    return { rows: [], rowCount: 0 };
  };
  const writes = () =>
    statements
      .filter((statement) => statement.text.includes('insert into public.financials_documents'))
      .map((statement) => ({
        source: statement.params[2],
        symbol: statement.params[1],
        status: statement.params[4],
      }));
  const failures = () =>
    statements
      .filter((statement) =>
        statement.text.includes('insert into public.financials_source_failures'),
      )
      .flatMap((statement) =>
        (statement.params[1] as string[]).map((symbol, index) => [
          statement.params[0],
          symbol,
          (statement.params[2] as string[])[index],
        ]),
      );
  const cleared = () =>
    statements
      .filter((statement) =>
        statement.text.includes('delete from public.financials_source_failures'),
      )
      .flatMap((statement) =>
        (statement.params[1] as string[]).map((symbol) => [statement.params[0], symbol]),
      );
  return { db: { query } as never, statements, writes, failures, cleared };
};

/** One state row as the worker's read returns it: the scan says the symbol pays dividends. */
const stateRow = (symbol: string, overrides: Record<string, unknown> = {}) => ({
  symbol,
  now_ms: NOON_MS,
  scan_status: 'ready',
  pays_dividends: true,
  has_quarterly_estimates: true,
  recent_ex_date_ms: Date.UTC(2026, 7, 10, 11, 59),
  latest_release_ms: Date.UTC(2026, 6, 30, 20),
  quote_status: null,
  yahoo_status: null,
  quote_backing_off: false,
  yahoo_backing_off: false,
  ...overrides,
});

interface QuoteClientDouble extends FinancialsQuoteClient {
  available: boolean;
  calls: string[][];
  answer: (
    tickers: readonly string[],
    signal: AbortSignal,
  ) => Promise<Map<string, QuoteSymbolAnswer>>;
  protocolFailures: string[];
}

const createQuoteClient = (): QuoteClientDouble => {
  const client: QuoteClientDouble = {
    enabled: true,
    sessionsSent: 0,
    symbolsSent: 0,
    available: true,
    calls: [],
    protocolFailures: [],
    answer: async (tickers) =>
      new Map(tickers.map((ticker) => [ticker, { kind: 'ok' as const, values: { ticker } }])),
    isAvailable: () => client.available,
    fetchQuotes: async (tickers, signal) => {
      client.calls.push([...tickers]);
      client.sessionsSent += 1;
      client.symbolsSent += tickers.length;
      return client.answer(tickers, signal);
    },
    reportProtocolFailure: (message) => {
      client.protocolFailures.push(message);
      client.available = false;
    },
    snapshot: () => assert.fail('the steps never read the snapshot'),
    restore: () => {},
  };
  return client;
};

const context = (
  db: never,
  overrides: Partial<SourceStepContext['sources']> = {},
  extra: Partial<SourceStepContext> = {},
) => {
  const beats: number[] = [];
  const errors: unknown[] = [];
  const stepContext: SourceStepContext = {
    db,
    signal: new AbortController().signal,
    now: () => NOON_MS,
    beat: async () => {
      beats.push(beats.length);
    },
    sources: {
      quote: createQuoteClient(),
      yahoo: null,
      normalizeQuote: (ticker) => ({ document: quoteDocument(ticker), groups: ALL_OK }),
      normalizeYahoo: () => null,
      onStatementError: (error) => errors.push(error),
      ...overrides,
    },
    documentStaleMs: 24 * 3_600_000,
    ...extra,
  };
  return { stepContext, beats, errors };
};

// ---------------------------------------------------------------------------------------------
// The canary
// ---------------------------------------------------------------------------------------------

const entry = (
  answer: QuoteSymbolAnswer,
  groups: Groups | null,
  scan: { covered?: boolean; payer?: boolean } = {},
): QuoteSessionEntry => ({
  state: buildSourceRefreshState(
    { viewKind: 'company', instrumentType: 'stock' },
    nothingStored({
      scan: {
        ...readyFacts,
        scanHasQuarterlyEstimates: scan.covered ?? true,
        scanPaysDividends: scan.payer ?? false,
      },
    }),
  ),
  answer,
  groups,
});

const OK: QuoteSymbolAnswer = { kind: 'ok', values: {} };
const NO_EARNINGS: Groups = { ...ALL_OK, earnings: 'absent' };

test('the canary names a field group lost by every symbol that has it', () => {
  // Two symbols with quarterly estimates, and neither has annual earnings.
  assert.equal(
    judgeQuoteSession([entry(OK, NO_EARNINGS), entry(OK, { ...ALL_OK, earnings: 'none' })]),
    'earnings fields absent',
  );
  assert.equal(judgeQuoteSession([entry(OK, NO_EARNINGS)]), null, 'one is not a session-wide loss');
  assert.equal(judgeQuoteSession([entry(OK, NO_EARNINGS), entry(OK, ALL_OK)]), null);
  // Symbols without estimates say nothing about the field list.
  assert.equal(
    judgeQuoteSession([
      entry(OK, NO_EARNINGS, { covered: false }),
      entry(OK, NO_EARNINGS, { covered: false }),
    ]),
    null,
  );
  // Payers that all lost `dividend_ex_date_h`; a non-payer's absence is expected.
  const noDividends: Groups = { ...ALL_OK, dividends: 'absent' };
  assert.equal(
    judgeQuoteSession([
      entry(OK, noDividends, { payer: true }),
      entry(OK, noDividends, { payer: true }),
    ]),
    'dividend fields absent',
  );
  assert.equal(
    judgeQuoteSession([
      entry(OK, noDividends, { payer: true }),
      entry(OK, { ...ALL_OK, dividends: 'none' }, { payer: true }),
    ]),
    null,
    'published empty is an answer',
  );
  // Only `ok` answers the normalizer could read count for the group rules.
  assert.equal(
    judgeQuoteSession([entry(OK, null), entry({ kind: 'silent' }, null), entry(OK, NO_EARNINGS)]),
    null,
  );
  // Every symbol refused, at three or more.
  const refused: QuoteSymbolAnswer = { kind: 'error', message: 'no_such_symbol' };
  assert.equal(
    judgeQuoteSession([entry(refused, null), entry(refused, null), entry(refused, null)]),
    'every symbol refused',
  );
  assert.equal(judgeQuoteSession([entry(refused, null), entry(refused, null)]), null);
  assert.equal(
    judgeQuoteSession([
      entry(refused, null),
      entry(refused, null),
      entry({ kind: 'silent' }, null),
    ]),
    null,
  );
});

// ---------------------------------------------------------------------------------------------
// One answer
// ---------------------------------------------------------------------------------------------

test('each answer is stored, settled empty or charged, and a ready document is never degraded', async () => {
  const storedReady = nothingStored({
    quote: { ...readyFacts, quoteDividendsGroup: 'ok', quoteNewestExDate: '2026-08-10' },
    quoteGroups: { earnings: 'ok', reportDates: 'ok', forward: 'none', dividends: 'ok' },
  });
  const normalized = (groups: Groups) => ({
    document: Object.values(groups).includes('ok') ? quoteDocument('NYSE:KO', groups) : null,
    groups,
  });
  const nothing: Groups = {
    earnings: 'none',
    reportDates: 'absent',
    forward: 'none',
    dividends: 'none',
  };
  const cases: Array<
    [
      string,
      QuoteSymbolAnswer,
      ReturnType<typeof normalized> | Error | undefined,
      StoredSourceDocuments,
      string | null,
      string | null,
    ]
  > = [
    ['ok, groups kept', OK, normalized({ ...ALL_OK, forward: 'none' }), storedReady, null, 'ready'],
    // The blocks are never a group: losing them over a ready document still writes (parity).
    [
      'blocks lost, groups kept',
      OK,
      { document: withoutBlocks(quoteDocument('NYSE:KO')), groups: ALL_OK },
      storedReady,
      null,
      'ready',
    ],
    // A group stored `ok` that now reads `absent` (the field went missing): keep the document.
    [
      'group lost',
      OK,
      normalized({ ...ALL_OK, dividends: 'absent' }),
      storedReady,
      'quote: dividends fields missing',
      null,
    ],
    // `none` is an answer: TradingView published the group empty.
    ['group emptied', OK, normalized({ ...ALL_OK, dividends: 'none' }), storedReady, null, 'ready'],
    ['no data over ready', OK, normalized(nothing), storedReady, 'quote: answer has no data', null],
    ['no data, nothing stored', OK, normalized(nothing), nothingStored(), null, 'empty'],
    [
      'no data over empty',
      OK,
      normalized(nothing),
      nothingStored({ quote: { ...readyFacts, status: 'empty', contentRevision: null } }),
      null,
      'empty',
    ],
    [
      'no such symbol over ready',
      { kind: 'error', message: 'no_such_symbol' },
      undefined,
      storedReady,
      'quote: no_such_symbol',
      null,
    ],
    [
      'no such symbol, nothing stored',
      { kind: 'error', message: 'no_such_symbol' },
      undefined,
      nothingStored(),
      null,
      'empty',
    ],
    [
      'other error',
      { kind: 'error', message: 'invalid_symbol_format' },
      undefined,
      nothingStored(),
      'quote: invalid_symbol_format',
      null,
    ],
    ['silent', { kind: 'silent' }, undefined, storedReady, 'quote: no answer within 15 s', null],
    [
      'normalizer threw',
      OK,
      new Error('Dividend arrays differ in length.'),
      storedReady,
      'quote: Dividend arrays differ in length.',
      null,
    ],
  ];
  for (const [label, answer, read, stored, failure, written] of cases) {
    const fake = createDb();
    assert.equal(await storeQuoteAnswer(fake.db, work('KO'), answer, read, stored), failure, label);
    assert.deepEqual(
      fake.writes().map((write) => write.status),
      written === null ? [] : [written],
      label,
    );
  }
  // A database error is the symbol's failure, never the step's.
  const broken = {
    query: async () => {
      throw new Error('could not serialize access');
    },
  };
  assert.equal(
    await storeQuoteAnswer(broken as never, work('KO'), OK, normalized(ALL_OK), nothingStored()),
    'quote: could not serialize access',
  );
});

// ---------------------------------------------------------------------------------------------
// The blocks' warning
// ---------------------------------------------------------------------------------------------

test('the session warning names a block every document lost, at two documents or more', () => {
  const full = quoteDocument('NYSE:KO');
  const bare = withoutBlocks(full);
  const ALL = [
    'profile fields absent',
    'revenue_seg_by_business_h absent',
    'revenue_seg_by_region_h absent',
  ];
  assert.deepEqual(readQuoteSessionWarnings([bare, bare]), ALL);
  assert.deepEqual(readQuoteSessionWarnings([bare]), [], 'one is not a session-wide loss');
  assert.deepEqual(readQuoteSessionWarnings([]), []);
  assert.deepEqual(readQuoteSessionWarnings([bare, full]), []);
  // A revision-1 shape (no blocks at all) reads as missing.
  const { profile: _profile, segments: _segments, ...revisionOne } = full;
  assert.deepEqual(readQuoteSessionWarnings([revisionOne, revisionOne]), ALL);
  // Each block on its own; `none` is an answer, not a loss.
  const noCountry: TradingViewQuoteDocument = {
    ...full,
    segments: { ...full.segments!, byCountry: { status: 'absent', periods: [], series: [] } },
  };
  assert.deepEqual(readQuoteSessionWarnings([noCountry, noCountry]), [
    'revenue_seg_by_region_h absent',
  ]);
  const emptyProfile: TradingViewQuoteDocument = {
    ...full,
    profile: { ...full.profile!, status: 'none', about: null },
  };
  assert.deepEqual(readQuoteSessionWarnings([emptyProfile, emptyProfile]), []);
});

test('a session that warns still writes every document and pauses nothing', async () => {
  const fake = createDb();
  const { stepContext, beats } = context(fake.db, {
    normalizeQuote: (ticker) => ({
      document: withoutBlocks(quoteDocument(ticker)),
      groups: ALL_OK,
    }),
  });
  const warnings: unknown[] = [];
  const consoleWarn = console.warn;
  console.warn = (message: unknown) => warnings.push(message);
  try {
    const summary = await refreshQuoteDocuments(
      stepContext,
      [work('KO'), work('MNST')],
      states('KO', 'MNST'),
      { scanPaused: false },
    );
    assert.deepEqual(summary, { sessions: 1, symbols: 2, failed: 0, firstError: null });
  } finally {
    console.warn = consoleWarn;
  }
  assert.deepEqual(warnings, [
    '[scanner] financials quote session: profile fields absent',
    '[scanner] financials quote session: revenue_seg_by_business_h absent',
    '[scanner] financials quote session: revenue_seg_by_region_h absent',
  ]);
  assert.deepEqual(fake.writes(), [
    { source: 'tradingview-quote', symbol: 'KO', status: 'ready' },
    { source: 'tradingview-quote', symbol: 'MNST', status: 'ready' },
  ]);
  assert.deepEqual(fake.failures(), []);
  const client = stepContext.sources.quote as QuoteClientDouble;
  assert.deepEqual(client.protocolFailures, []);
  assert.equal(client.available, true);
  assert.equal(beats.length, 0, 'no pause to publish');
});

// ---------------------------------------------------------------------------------------------
// The quote step
// ---------------------------------------------------------------------------------------------

const states = (...symbols: string[]) =>
  new Map(symbols.map((symbol) => [symbol, nothingStored()] as const));

test('a closed session charges only its unsettled tickers, then publishes the pause', async () => {
  const fake = createDb();
  const { stepContext, beats } = context(fake.db);
  const client = stepContext.sources.quote as QuoteClientDouble;
  client.answer = async () => {
    client.available = false;
    throw new QuoteUnavailableError('closed', NOON_MS + 300_000, 'TradingView closed the socket', [
      'NYSE:MNST',
    ]);
  };
  const summary = await refreshQuoteDocuments(
    stepContext,
    [work('KO'), work('MNST')],
    states('KO', 'MNST'),
    {
      scanPaused: false,
    },
  );
  assert.deepEqual(summary, {
    sessions: 1,
    symbols: 2,
    failed: 1,
    firstError: 'quote: TradingView closed the socket',
  });
  assert.deepEqual(fake.failures(), [
    ['tradingview-quote', 'MNST', 'quote: TradingView closed the socket'],
  ]);
  assert.deepEqual(fake.writes(), []);
  assert.equal(beats.length, 1);
});

test('the quote step asks nothing while the scan is paused, in the quiet window or past its gate', async () => {
  const quiet = Date.UTC(2026, 9, 9, 5);
  for (const [label, scanPaused, now, available, expectedBeats] of [
    ['scan paused', true, NOON_MS, true, 0],
    ['quiet window', false, quiet, true, 0],
    // Circuit or budget: the row is published before the step returns.
    ['gate closed', false, NOON_MS, false, 1],
  ] as const) {
    const fake = createDb();
    const { stepContext, beats } = context(fake.db, {}, { now: () => now });
    const client = stepContext.sources.quote as QuoteClientDouble;
    client.available = available;
    const summary = await refreshQuoteDocuments(stepContext, [work('KO')], states('KO'), {
      scanPaused,
    });
    assert.equal(summary.sessions, 0, label);
    assert.deepEqual(client.calls, [], label);
    assert.equal(beats.length, expectedBeats, label);
    assert.deepEqual(fake.statements, [], label);
  }
  // Nothing due (no state read, or a fresh document): no gate check and no beat at all.
  const fake = createDb();
  const { stepContext, beats } = context(fake.db);
  await refreshQuoteDocuments(stepContext, [work('KO')], null, { scanPaused: false });
  await refreshQuoteDocuments(
    stepContext,
    [work('KO')],
    new Map([['KO', nothingStored({ quote: readyFacts })]]),
    { scanPaused: false },
  );
  assert.deepEqual((stepContext.sources.quote as QuoteClientDouble).calls, []);
  assert.equal(beats.length, 0);
});

test('a fresh ready document below the revision the worker writes is due; one at it is not', () => {
  const gate = { open: true, contentRevision: TRADINGVIEW_QUOTE_CONTENT_REVISION };
  const due = (contentRevision: number) =>
    isQuoteDue(
      buildSourceRefreshState(
        { viewKind: 'company', instrumentType: 'stock' },
        nothingStored({ quote: { ...readyFacts, contentRevision } }),
      ),
      gate,
    );
  assert.equal(TRADINGVIEW_QUOTE_CONTENT_REVISION, 3);
  assert.equal(due(1), true, 'a Phase 4 document is refetched for the blocks');
  assert.equal(due(2), true, 'a Phase 5 document is refetched for the G3a blocks');
  assert.equal(due(TRADINGVIEW_QUOTE_CONTENT_REVISION), false);
  // A worker rolled back to revision 1 leaves newer documents alone.
  assert.equal(
    isQuoteDue(
      buildSourceRefreshState(
        { viewKind: 'company', instrumentType: 'stock' },
        nothingStored({ quote: readyFacts }),
      ),
      { open: true, contentRevision: 1 },
    ),
    false,
  );
});

test('a stop during the session records nothing', async () => {
  const fake = createDb();
  const stop = new AbortController();
  const { stepContext } = context(fake.db, {}, { signal: stop.signal });
  const client = stepContext.sources.quote as QuoteClientDouble;
  client.answer = async (_tickers, signal) => {
    stop.abort(new Error('Financials worker is stopped.'));
    throw signal.reason;
  };
  const summary = await refreshQuoteDocuments(stepContext, [work('KO')], states('KO'), {
    scanPaused: false,
  });
  assert.equal(summary.sessions, 1);
  assert.equal(summary.failed, 0);
  assert.deepEqual(fake.statements, []);
});

test('a canary verdict pauses the client and writes nothing', async () => {
  const fake = createDb();
  const { stepContext, beats } = context(fake.db, {
    normalizeQuote: () => ({
      document: null,
      groups: {
        ...ALL_OK,
        earnings: 'absent',
        reportDates: 'absent',
        forward: 'absent',
        dividends: 'absent',
      },
    }),
  });
  const covered = new Map(
    ['KO', 'MNST'].map((symbol) => [
      symbol,
      nothingStored({ scan: { ...readyFacts, scanHasQuarterlyEstimates: true } }),
    ]),
  );
  await refreshQuoteDocuments(stepContext, [work('KO'), work('MNST')], covered, {
    scanPaused: false,
  });
  const client = stepContext.sources.quote as QuoteClientDouble;
  assert.deepEqual(client.protocolFailures, ['TradingView quote session: earnings fields absent']);
  assert.deepEqual(fake.statements, []);
  assert.equal(beats.length, 1);
});

test('per-symbol outcomes: served symbols clear their backoff, failures are charged together', async () => {
  const fake = createDb();
  const { stepContext } = context(fake.db, {
    normalizeQuote: (ticker) => {
      if (ticker === 'NYSE:MNST') throw new Error('Dividend arrays differ in length.');
      return { document: quoteDocument(ticker), groups: ALL_OK };
    },
  });
  const client = stepContext.sources.quote as QuoteClientDouble;
  client.answer = async (tickers) =>
    new Map(
      tickers.map((ticker): [string, QuoteSymbolAnswer] => [
        ticker,
        ticker === 'NYSE:ZZZZ' ? { kind: 'silent' } : { kind: 'ok', values: {} },
      ]),
    );
  const summary = await refreshQuoteDocuments(
    stepContext,
    [work('KO'), work('MNST'), work('ZZZZ')],
    states('KO', 'MNST', 'ZZZZ'),
    { scanPaused: false },
  );
  assert.deepEqual(client.calls, [['NYSE:KO', 'NYSE:MNST', 'NYSE:ZZZZ']]);
  assert.deepEqual(fake.writes(), [{ source: 'tradingview-quote', symbol: 'KO', status: 'ready' }]);
  assert.deepEqual(fake.cleared(), [['tradingview-quote', 'KO']]);
  assert.deepEqual(fake.failures(), [
    ['tradingview-quote', 'MNST', 'quote: Dividend arrays differ in length.'],
    ['tradingview-quote', 'ZZZZ', 'quote: no answer within 15 s'],
  ]);
  assert.equal(summary.failed, 2);
  // The stored document's `as_of` is the newest reported quarter's release day.
  const write = fake.statements.find((statement) =>
    statement.text.includes('insert into public.financials_documents'),
  );
  assert.equal(write?.params[7], '2026-07-30');
});

test('a database failure in the quote step is logged and handed to the worker, never thrown', async () => {
  const errors: unknown[] = [];
  const consoleError = console.error;
  console.error = () => {};
  try {
    const broken = {
      query: async () => {
        throw Object.assign(new Error('relation does not exist'), { code: '42P01' });
      },
    };
    const { stepContext } = context(broken as never, {
      onStatementError: (error) => errors.push(error),
    });
    const summary = await refreshQuoteDocuments(stepContext, [work('KO')], states('KO'), {
      scanPaused: false,
    });
    assert.equal(summary.sessions, 1);
    assert.ok(errors.length >= 1);
    assert.equal((errors[0] as { code?: string }).code, '42P01');
  } finally {
    console.error = consoleError;
  }
});

// ---------------------------------------------------------------------------------------------
// The About: TradingView's symbol description, one call per document the quote step writes
// ---------------------------------------------------------------------------------------------

interface DescriptionClientDouble extends FinancialsSymbolDescriptionClient {
  asked: string[];
  /** The most calls in flight at once. */
  maxInFlight: number;
  answer: (ticker: string, signal: AbortSignal) => Promise<string | null>;
}

const createDescriptionClient = (): DescriptionClientDouble => {
  let inFlight = 0;
  const client: DescriptionClientDouble = {
    asked: [],
    maxInFlight: 0,
    answer: async (ticker) => `${ticker} chart text.`,
    fetchDescription: async (ticker, signal) => {
      client.asked.push(ticker);
      inFlight += 1;
      client.maxInFlight = Math.max(client.maxInFlight, inFlight);
      try {
        await new Promise<void>((resolve) => setImmediate(resolve));
        return await client.answer(ticker, signal);
      } finally {
        inFlight -= 1;
      }
    },
  };
  return client;
};

/** Each written ready quote document's profile, by symbol. */
const writtenProfiles = (statements: Statement[]) =>
  Object.fromEntries(
    statements
      .filter(
        (statement) =>
          statement.text.includes('insert into public.financials_documents') &&
          statement.params[6] !== null,
      )
      .map((statement) => [
        statement.params[1],
        (JSON.parse(String(statement.params[6])) as TradingViewQuoteDocument).profile,
      ]),
  );

const QUOTE_PROFILE = quoteDocument('NYSE:KO').profile!;
const describedProfile = (ticker: string) => ({
  ...QUOTE_PROFILE,
  about: `${ticker} chart text.`,
  aboutSource: 'symbol-description',
});
const quoteTextProfile = { ...QUOTE_PROFILE, aboutSource: 'quote' };

/** A ready document due again (stale), whose stored About came from the symbol description. */
const storedDescribed = (text: string | null) =>
  nothingStored({
    quote: { ...readyFacts, stale: true },
    quoteGroups: ALL_OK,
    quoteSymbolDescription: text,
  });
const keptProfile = (text: string) => ({
  ...QUOTE_PROFILE,
  about: text,
  aboutSource: 'symbol-description',
});

/** Runs `body` with console.warn collected instead of printed. */
const collectWarnings = async (body: () => Promise<unknown>): Promise<unknown[]> => {
  const warnings: unknown[] = [];
  const consoleWarn = console.warn;
  console.warn = (message: unknown) => warnings.push(message);
  try {
    await body();
    return warnings;
  } finally {
    console.warn = consoleWarn;
  }
};

const FIVE = ['KO', 'MNST', 'XOM', 'JPM', 'ORCL'];

test('the session warnings judge the websocket fields, before the symbol description is merged in', async () => {
  const fake = createDb();
  const symbolDescription = createDescriptionClient();
  const { stepContext } = context(fake.db, {
    normalizeQuote: (ticker) => ({
      document: withoutBlocks(quoteDocument(ticker)),
      groups: ALL_OK,
    }),
    symbolDescription,
  });
  const warnings = await collectWarnings(() =>
    refreshQuoteDocuments(stepContext, [work('KO'), work('MNST')], states('KO', 'MNST'), {
      scanPaused: false,
    }),
  );
  // Every document lost the profile fields; the symbol description must not hide that.
  assert.deepEqual(warnings, [
    '[scanner] financials quote session: profile fields absent',
    '[scanner] financials quote session: revenue_seg_by_business_h absent',
    '[scanner] financials quote session: revenue_seg_by_region_h absent',
  ]);
  const describedOnly = (ticker: string) => ({
    status: 'ok',
    ceo: null,
    founded: null,
    website: null,
    about: `${ticker} chart text.`,
    aboutSource: 'symbol-description',
  });
  assert.deepEqual(writtenProfiles(fake.statements), {
    KO: describedOnly('NYSE:KO'),
    MNST: describedOnly('NYSE:MNST'),
  });
});

test('each written document holds its symbol description, asked in turn after a beat', async () => {
  const fake = createDb();
  const symbolDescription = createDescriptionClient();
  const { stepContext, beats } = context(fake.db, { symbolDescription });
  const warnings = await collectWarnings(async () => {
    const summary = await refreshQuoteDocuments(
      stepContext,
      [work('KO'), work('MNST'), work('XOM')],
      states('KO', 'MNST', 'XOM'),
      { scanPaused: false },
    );
    assert.deepEqual(summary, { sessions: 1, symbols: 3, failed: 0, firstError: null });
  });
  assert.deepEqual(symbolDescription.asked, ['NYSE:KO', 'NYSE:MNST', 'NYSE:XOM']);
  assert.equal(symbolDescription.maxInFlight, 1);
  assert.equal(beats.length, 3);
  assert.deepEqual(writtenProfiles(fake.statements), {
    KO: describedProfile('NYSE:KO'),
    MNST: describedProfile('NYSE:MNST'),
    XOM: describedProfile('NYSE:XOM'),
  });
  assert.deepEqual(warnings, []);
});

test('a failed or empty call keeps the quote text for that symbol and charges nothing', async () => {
  const fake = createDb();
  const symbolDescription = createDescriptionClient();
  symbolDescription.answer = async (ticker) => {
    if (ticker === 'NYSE:KO') throw new Error('TradingView symbol description returned HTTP 500.');
    return ticker === 'NYSE:MNST' ? null : `${ticker} chart text.`;
  };
  const { stepContext } = context(fake.db, { symbolDescription });
  const warnings = await collectWarnings(async () => {
    const summary = await refreshQuoteDocuments(
      stepContext,
      [work('KO'), work('MNST'), work('XOM')],
      states('KO', 'MNST', 'XOM'),
      { scanPaused: false },
    );
    assert.deepEqual(summary, { sessions: 1, symbols: 3, failed: 0, firstError: null });
  });
  // An answer without text is not a failure, so the failures were never two in a row.
  assert.deepEqual(symbolDescription.asked, ['NYSE:KO', 'NYSE:MNST', 'NYSE:XOM']);
  assert.deepEqual(writtenProfiles(fake.statements), {
    KO: quoteTextProfile,
    MNST: quoteTextProfile,
    XOM: describedProfile('NYSE:XOM'),
  });
  // No backoff, no pause, no session verdict.
  assert.deepEqual(fake.failures(), []);
  assert.deepEqual(fake.cleared(), [
    ['tradingview-quote', 'KO'],
    ['tradingview-quote', 'MNST'],
    ['tradingview-quote', 'XOM'],
  ]);
  const client = stepContext.sources.quote as QuoteClientDouble;
  assert.deepEqual(client.protocolFailures, []);
  assert.equal(client.available, true);
  assert.deepEqual(warnings, []);
});

test('two failures in a row end the calls for the rest of the pass, logged once', async () => {
  const fake = createDb();
  const symbolDescription = createDescriptionClient();
  symbolDescription.answer = async () => {
    throw new Error('TradingView symbol description timed out after 5000 ms.');
  };
  const { stepContext } = context(fake.db, { symbolDescription });
  const warnings = await collectWarnings(() =>
    refreshQuoteDocuments(
      stepContext,
      FIVE.map((symbol) => work(symbol)),
      states(...FIVE),
      {
        scanPaused: false,
      },
    ),
  );
  assert.deepEqual(symbolDescription.asked, ['NYSE:KO', 'NYSE:MNST']);
  assert.deepEqual(warnings, [
    "[scanner] financials symbol descriptions stopped for this pass: 2 failures in a row (TradingView symbol description timed out after 5000 ms.); the rest keep their stored symbol description or the quote's text",
  ]);
  assert.deepEqual(
    writtenProfiles(fake.statements),
    Object.fromEntries(FIVE.map((symbol) => [symbol, quoteTextProfile])),
  );
  assert.deepEqual(fake.failures(), []);
  // The stop is the pass's: the next pass asks again.
  symbolDescription.answer = async (ticker) => `${ticker} chart text.`;
  const next = createDb();
  await refreshQuoteDocuments({ ...stepContext, db: next.db }, [work('KO')], states('KO'), {
    scanPaused: false,
  });
  assert.deepEqual(symbolDescription.asked.slice(2), ['NYSE:KO']);
  assert.deepEqual(writtenProfiles(next.statements), { KO: describedProfile('NYSE:KO') });
});

test('failures that are not in a row never stop the calls', async () => {
  const fake = createDb();
  const symbolDescription = createDescriptionClient();
  let call = 0;
  symbolDescription.answer = async (ticker) => {
    call += 1;
    if (call % 2 === 1) throw new Error('TradingView symbol description returned HTTP 503.');
    return `${ticker} chart text.`;
  };
  const { stepContext } = context(fake.db, { symbolDescription });
  const warnings = await collectWarnings(() =>
    refreshQuoteDocuments(
      stepContext,
      FIVE.map((symbol) => work(symbol)),
      states(...FIVE),
      {
        scanPaused: false,
      },
    ),
  );
  assert.equal(symbolDescription.asked.length, 5);
  assert.deepEqual(warnings, []);
  assert.deepEqual(writtenProfiles(fake.statements), {
    KO: quoteTextProfile,
    MNST: describedProfile('NYSE:MNST'),
    XOM: quoteTextProfile,
    JPM: describedProfile('NYSE:JPM'),
    ORCL: quoteTextProfile,
  });
});

test('past the pass budget the rest keep the quote text, logged once', async () => {
  const fake = createDb();
  let nowMs = NOON_MS;
  const symbolDescription = createDescriptionClient();
  // Each call takes 25 s of the pass clock: calls start at 0, 25 and 50 s; the fourth would be at 75.
  symbolDescription.answer = async (ticker) => {
    nowMs += 25_000;
    return `${ticker} chart text.`;
  };
  const { stepContext } = context(fake.db, { symbolDescription }, { now: () => nowMs });
  const warnings = await collectWarnings(() =>
    refreshQuoteDocuments(
      stepContext,
      FIVE.map((symbol) => work(symbol)),
      states(...FIVE),
      {
        scanPaused: false,
      },
    ),
  );
  assert.equal(SYMBOL_DESCRIPTION_PASS_BUDGET_MS, 60_000);
  assert.deepEqual(symbolDescription.asked, ['NYSE:KO', 'NYSE:MNST', 'NYSE:XOM']);
  assert.deepEqual(warnings, [
    "[scanner] financials symbol descriptions stopped for this pass: 60 s spent; the rest keep their stored symbol description or the quote's text",
  ]);
  assert.deepEqual(writtenProfiles(fake.statements), {
    KO: describedProfile('NYSE:KO'),
    MNST: describedProfile('NYSE:MNST'),
    XOM: describedProfile('NYSE:XOM'),
    JPM: quoteTextProfile,
    ORCL: quoteTextProfile,
  });
});

test('only a document the step writes is described; without a client every About is the quote text, a stored symbol description included', async () => {
  const symbolDescription = createDescriptionClient();
  const degradedGroups: Groups = { ...ALL_OK, dividends: 'absent' };
  const run = async (sources: Partial<SourceStepContext['sources']>) => {
    const fake = createDb();
    const { stepContext } = context(fake.db, {
      normalizeQuote: (ticker) =>
        ticker === 'NYSE:XOM'
          ? { document: quoteDocument(ticker, degradedGroups), groups: degradedGroups }
          : { document: quoteDocument(ticker), groups: ALL_OK },
      ...sources,
    });
    const client = stepContext.sources.quote as QuoteClientDouble;
    client.answer = async (tickers) =>
      new Map(
        tickers.map((ticker): [string, QuoteSymbolAnswer] => [
          ticker,
          ticker === 'NYSE:MNST'
            ? { kind: 'error', message: 'no_such_symbol' }
            : ticker === 'NYSE:ZZZZ'
              ? { kind: 'silent' }
              : { kind: 'ok', values: {} },
        ]),
      );
    await refreshQuoteDocuments(
      stepContext,
      [work('KO'), work('MNST'), work('ZZZZ'), work('XOM')],
      new Map([
        ...states('MNST', 'ZZZZ'),
        ['KO', storedDescribed('KO stored chart text.')],
        // A ready document that would lose its payouts (I7): kept, so nothing is written.
        [
          'XOM',
          nothingStored({
            quote: { ...readyFacts, stale: true, quoteDividendsGroup: 'ok' },
            quoteGroups: ALL_OK,
          }),
        ],
      ]),
      { scanPaused: false },
    );
    return fake;
  };
  const described = await run({ symbolDescription });
  assert.deepEqual(symbolDescription.asked, ['NYSE:KO']);
  assert.deepEqual(described.writes(), [
    { source: 'tradingview-quote', symbol: 'KO', status: 'ready' },
    { source: 'tradingview-quote', symbol: 'MNST', status: 'empty' },
  ]);
  assert.deepEqual(writtenProfiles(described.statements), { KO: describedProfile('NYSE:KO') });
  const withoutClient = await run({ symbolDescription: null });
  assert.deepEqual(writtenProfiles(withoutClient.statements), { KO: quoteTextProfile });
});

test('the kill switch: no quote client, or a disabled one, makes no call', async () => {
  for (const quote of [null, { ...createQuoteClient(), enabled: false }]) {
    const fake = createDb();
    const symbolDescription = createDescriptionClient();
    const { stepContext } = context(fake.db, { quote, symbolDescription });
    await refreshQuoteDocuments(stepContext, [work('KO')], states('KO'), { scanPaused: false });
    assert.deepEqual(symbolDescription.asked, []);
    assert.deepEqual(fake.statements, []);
  }
});

test('a stop during a call still writes that document with the quote text and charges nothing', async () => {
  const fake = createDb();
  const stop = new AbortController();
  const symbolDescription = createDescriptionClient();
  symbolDescription.answer = async (_ticker, signal) => {
    stop.abort(new Error('Financials worker is stopped.'));
    throw signal.reason;
  };
  const { stepContext } = context(fake.db, { symbolDescription }, { signal: stop.signal });
  const warnings = await collectWarnings(() =>
    refreshQuoteDocuments(stepContext, [work('KO'), work('MNST')], states('KO', 'MNST'), {
      scanPaused: false,
    }),
  );
  assert.deepEqual(symbolDescription.asked, ['NYSE:KO']);
  assert.deepEqual(writtenProfiles(fake.statements), { KO: quoteTextProfile });
  assert.deepEqual(fake.failures(), []);
  assert.deepEqual(warnings, []);
});

test('a call with no answer keeps the stored symbol description; an answer without text gives the quote text', async () => {
  const fake = createDb();
  const symbolDescription = createDescriptionClient();
  symbolDescription.answer = async (ticker) => {
    if (ticker === 'NYSE:KO' || ticker === 'NYSE:XOM') {
      throw new Error('TradingView symbol description returned HTTP 500.');
    }
    // A 404, or a 200 without text: the client answers `null` for both.
    return ticker === 'NYSE:MNST' ? null : `${ticker} chart text.`;
  };
  const { stepContext } = context(fake.db, { symbolDescription });
  const warnings = await collectWarnings(() =>
    refreshQuoteDocuments(
      stepContext,
      FIVE.map((symbol) => work(symbol)),
      new Map([
        ['KO', storedDescribed('KO stored chart text.')],
        ['MNST', storedDescribed('MNST stored chart text.')],
        // The stored About is the quote's text: nothing to keep.
        ['XOM', storedDescribed(null)],
        ['JPM', storedDescribed(null)],
        ['ORCL', storedDescribed('ORCL stored chart text.')],
      ]),
      { scanPaused: false },
    ),
  );
  assert.deepEqual(symbolDescription.asked, FIVE.map((symbol) => `NYSE:${symbol}`));
  assert.deepEqual(writtenProfiles(fake.statements), {
    KO: keptProfile('KO stored chart text.'),
    MNST: quoteTextProfile,
    XOM: quoteTextProfile,
    JPM: describedProfile('NYSE:JPM'),
    ORCL: describedProfile('NYSE:ORCL'),
  });
  assert.deepEqual(fake.failures(), []);
  assert.deepEqual(warnings, []);
});

test('once the calls stop, the rest of the pass keeps each stored symbol description', async () => {
  const stored = new Map(
    FIVE.map((symbol) => [symbol, storedDescribed(`${symbol} stored chart text.`)] as const),
  );
  const kept = Object.fromEntries(
    FIVE.map((symbol) => [symbol, keptProfile(`${symbol} stored chart text.`)]),
  );
  const fake = createDb();
  const symbolDescription = createDescriptionClient();
  symbolDescription.answer = async () => {
    throw new Error('TradingView symbol description timed out after 5000 ms.');
  };
  const { stepContext } = context(fake.db, { symbolDescription });
  const warnings = await collectWarnings(() =>
    refreshQuoteDocuments(
      stepContext,
      FIVE.map((symbol) => work(symbol)),
      stored,
      { scanPaused: false },
    ),
  );
  assert.deepEqual(symbolDescription.asked, ['NYSE:KO', 'NYSE:MNST']);
  assert.equal(warnings.length, 1);
  assert.deepEqual(writtenProfiles(fake.statements), kept);
  assert.deepEqual(fake.failures(), []);

  // The same after the pass budget is spent, and after a stop of the worker during a call.
  let nowMs = NOON_MS;
  const slow = createDescriptionClient();
  slow.answer = async (ticker) => {
    nowMs += 25_000;
    return ticker === 'NYSE:KO' ? null : `${ticker} chart text.`;
  };
  const late = createDb();
  await collectWarnings(() =>
    refreshQuoteDocuments(
      context(late.db, { symbolDescription: slow }, { now: () => nowMs }).stepContext,
      FIVE.map((symbol) => work(symbol)),
      stored,
      { scanPaused: false },
    ),
  );
  assert.deepEqual(slow.asked, ['NYSE:KO', 'NYSE:MNST', 'NYSE:XOM']);
  assert.deepEqual(writtenProfiles(late.statements), {
    KO: quoteTextProfile,
    MNST: describedProfile('NYSE:MNST'),
    XOM: describedProfile('NYSE:XOM'),
    JPM: kept.JPM,
    ORCL: kept.ORCL,
  });
  const halt = new AbortController();
  const halted = createDescriptionClient();
  halted.answer = async (_ticker, signal) => {
    halt.abort(new Error('Financials worker is stopped.'));
    throw signal.reason;
  };
  const stopped = createDb();
  await refreshQuoteDocuments(
    context(stopped.db, { symbolDescription: halted }, { signal: halt.signal }).stepContext,
    [work('KO'), work('MNST')],
    stored,
    { scanPaused: false },
  );
  assert.deepEqual(writtenProfiles(stopped.statements), { KO: kept.KO });
});

// ---------------------------------------------------------------------------------------------
// The Yahoo step
// ---------------------------------------------------------------------------------------------

interface YahooClientDouble extends FinancialsYahooClient {
  available: boolean;
  asked: string[];
  answer: (symbol: string) => Promise<{ yahooSymbol: string; body: unknown } | null>;
}

const createYahooClient = (): YahooClientDouble => {
  const client: YahooClientDouble = {
    enabled: true,
    requestsSent: 0,
    available: true,
    asked: [],
    answer: async (symbol) => ({ yahooSymbol: symbol, body: { symbol } }),
    isAvailable: () => client.available,
    fetchDividends: async (symbol) => {
      client.asked.push(symbol);
      client.requestsSent += 1;
      return client.answer(symbol);
    },
    snapshot: () => assert.fail('the steps never read the snapshot'),
    restore: () => {},
  };
  return client;
};

const yahooDocument = (symbol: string) => ({
  schemaVersion: FINANCIALS_SCHEMA_VERSION,
  source: 'yahoo-dividends' as const,
  yahooSymbol: symbol,
  currency: 'USD',
  payouts: [{ exDate: '2026-08-10', amount: 0.27 }],
});

test('the Yahoo step asks at most ten payers a pass, with a beat before each request', async () => {
  const symbols = Array.from({ length: 12 }, (_, index) => `P${index}`);
  const fake = createDb({ stateRows: symbols.map((symbol) => stateRow(symbol)) });
  const yahoo = createYahooClient();
  const { stepContext, beats } = context(fake.db, {
    quote: null,
    yahoo,
    normalizeYahoo: (body) => yahooDocument((body as { symbol: string }).symbol),
  });
  const summary = await refreshYahooDividends(
    stepContext,
    symbols.map((symbol) => work(symbol)),
  );
  assert.equal(YAHOO_MAX_REQUESTS_PER_PASS, 10);
  assert.deepEqual(yahoo.asked, symbols.slice(0, 10));
  assert.equal(summary.requests, 10);
  assert.equal(beats.length, 10);
  assert.equal(fake.writes().length, 10);
  assert.deepEqual(fake.writes()[0], { source: 'yahoo-dividends', symbol: 'P0', status: 'ready' });
});

test('Yahoo: nothing found confirms a ready document or settles empty; a refusal stops the step', async () => {
  const fake = createDb({
    stateRows: ['KO', 'MNST', 'PEP', 'JNJ'].map((symbol) => stateRow(symbol)),
    readyStored: ['KO'],
  });
  const yahoo = createYahooClient();
  yahoo.answer = async (symbol) => {
    if (symbol === 'PEP') {
      yahoo.available = false;
      throw new YahooUnavailableError(
        'rate-limited',
        NOON_MS + 1_800_000,
        'Yahoo returned HTTP 429.',
      );
    }
    return null;
  };
  const { stepContext, beats } = context(fake.db, { quote: null, yahoo });
  const summary = await refreshYahooDividends(
    stepContext,
    ['KO', 'MNST', 'PEP', 'JNJ'].map((symbol) => work(symbol)),
  );
  // KO keeps its ready document (confirmed); MNST settles empty; PEP's 429 stops the step.
  assert.deepEqual(yahoo.asked, ['KO', 'MNST', 'PEP']);
  assert.deepEqual(fake.writes(), [{ source: 'yahoo-dividends', symbol: 'MNST', status: 'empty' }]);
  assert.deepEqual(fake.cleared(), [
    ['yahoo-dividends', 'KO'],
    ['yahoo-dividends', 'MNST'],
  ]);
  assert.deepEqual(fake.failures(), [], "a refusal is not the symbol's");
  assert.equal(summary.failed, 0);
  // One beat before each request, and one after the refusal.
  assert.equal(beats.length, 4);
});

test('Yahoo: a symbol whose request opens the circuit is charged, and the step stops there', async () => {
  const fake = createDb({ stateRows: ['KO', 'MNST'].map((symbol) => stateRow(symbol)) });
  const yahoo = createYahooClient();
  yahoo.answer = async () => {
    yahoo.available = false;
    throw new Error('Yahoo returned HTTP 502.');
  };
  const { stepContext, beats } = context(fake.db, { quote: null, yahoo });
  await refreshYahooDividends(stepContext, [work('KO'), work('MNST')]);
  assert.deepEqual(yahoo.asked, ['KO']);
  assert.deepEqual(fake.failures(), [['yahoo-dividends', 'KO', 'yahoo: Yahoo returned HTTP 502.']]);
  assert.equal(beats.length, 2, 'the pause is published at once');
});

test('Yahoo stays out for a DR, a non-payer and a payer the serving quote covers', async () => {
  const fake = createDb({
    stateRows: [
      stateRow('TSM'),
      stateRow('AAOI', { pays_dividends: false }),
      stateRow('KO', {
        quote_status: 'ready',
        quote_stale: false,
        quote_checked_at: new Date(NOON_MS),
        content_revision: 1,
        dividends_group: 'ok',
        // One day behind the scan's ex-date: a lag, not a frozen table, while the quote serves.
        newest_ex_date: '2026-08-09',
      }),
    ],
  });
  const yahoo = createYahooClient();
  const { stepContext } = context(fake.db, { yahoo });
  const summary = await refreshYahooDividends(stepContext, [
    work('TSM', 'dr'),
    work('AAOI'),
    work('KO'),
  ]);
  assert.deepEqual(yahoo.asked, []);
  assert.equal(summary.requests, 0);
  // The same KO with the quote's gate closed is a frozen table: Yahoo covers it.
  (stepContext.sources.quote as QuoteClientDouble).available = false;
  await refreshYahooDividends(stepContext, [work('KO')]);
  assert.deepEqual(yahoo.asked, ['KO']);
});
