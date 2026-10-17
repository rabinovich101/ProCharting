import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  TRADINGVIEW_FUND_CONTENT_REVISION,
  type QuoteGroupStatus,
  type TradingViewFundDocument,
} from '../../../packages/scanner-core/src/financials/document.ts';
import {
  normalizeTradingViewFund,
  type NormalizedTradingViewFund,
  type TradingViewFundBlock,
} from '../../../packages/scanner-core/src/financials/normalize-tradingview-fund.ts';
import {
  judgeFundSession,
  refreshFundDocuments,
  storeFundAnswer,
  type FundSessionEntry,
} from '../src/financials-fund-sources.ts';
import {
  QuoteUnavailableError,
  type FinancialsQuoteClient,
  type FinancialsSymbolDescriptionClient,
  type QuoteSymbolAnswer,
  type SourceDocumentFacts,
  type SourceStepContext,
  type SourceWork,
  type StoredSourceDocuments,
} from '../src/financials-sources.ts';

/**
 * The fund step (Phase 6) against a database double: its canary, which answer is stored, settled
 * or charged under I7, when it asks nothing, and the fund About. The Postgres suite runs the same
 * step inside real passes.
 */

/** 2026-10-09 12:00 UTC, 15:00 in Jerusalem: outside the quiet window. */
const NOON_MS = Date.UTC(2026, 9, 9, 12);
/** 08:00 in Jerusalem (UTC+3 in October): inside the quiet window. */
const QUIET_MS = Date.UTC(2026, 9, 9, 5);

type Blocks = Record<TradingViewFundBlock, QuoteGroupStatus>;
const ALL_OK: Blocks = { exposure: 'ok', regions: 'ok', holdings: 'ok', payouts: 'ok' };

/** A fund document with the socket's About, from the normalizer itself. */
const fundDocument = (ticker: string): TradingViewFundDocument => {
  const { document } = normalizeTradingViewFund(ticker, {
    legal_structure: 'open-ended-fund',
    issuer: 'Example Advisors',
    business_description: `${ticker} socket text.`,
  });
  assert.ok(document);
  return document;
};

const work = (symbol: string, viewKind: 'company' | 'fund' = 'fund'): SourceWork => ({
  symbol,
  ticker: `AMEX:${symbol}`,
  listing: { viewKind, instrumentType: viewKind === 'fund' ? 'fund' : 'stock' },
});

const readyFacts: SourceDocumentFacts = {
  status: 'ready',
  stale: false,
  checkedAt: new Date(NOON_MS - 60_000),
  contentRevision: TRADINGVIEW_FUND_CONTENT_REVISION,
  quoteDividendsGroup: null,
  quoteNewestExDate: null,
  scanPaysDividends: false,
  scanHasQuarterlyEstimates: false,
  scanRecentExDateMs: null,
  scanLatestReleaseAtMs: null,
};

/** Nothing stored: a fund whose fund document is due. */
const nothingStored = (overrides: Partial<StoredSourceDocuments> = {}): StoredSourceDocuments => ({
  nowMs: NOON_MS,
  scan: null,
  quote: null,
  yahoo: null,
  quoteBackingOff: false,
  yahooBackingOff: false,
  fund: null,
  fundSeries: null,
  fundBackingOff: false,
  fundSeriesBackingOff: false,
  ...overrides,
});

/** A ready fund document due again (stale), with every block stored `ok`. */
const storedReady = (overrides: Partial<StoredSourceDocuments> = {}) =>
  nothingStored({ fund: { ...readyFacts, stale: true }, fundBlocks: ALL_OK, ...overrides });

interface Statement {
  text: string;
  params: unknown[];
}

const createDb = (options: { failOn?: string } = {}) => {
  const statements: Statement[] = [];
  const query = async (text: string, params: unknown[] = []) => {
    statements.push({ text, params });
    if (options.failOn !== undefined && text.includes(options.failOn)) {
      throw new Error('connection reset');
    }
    return { rows: [], rowCount: 0 };
  };
  const writes = () =>
    statements
      .filter((statement) => statement.text.includes('insert into public.financials_documents'))
      .map((statement) => ({
        symbol: statement.params[1],
        source: statement.params[2],
        status: statement.params[4],
        document:
          statement.params[6] === null
            ? null
            : (JSON.parse(String(statement.params[6])) as TradingViewFundDocument),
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

interface FundClientDouble extends FinancialsQuoteClient {
  available: boolean;
  calls: string[][];
  answer: (tickers: readonly string[]) => Promise<Map<string, QuoteSymbolAnswer>>;
  protocolFailures: string[];
}

const createFundClient = (): FundClientDouble => {
  const client: FundClientDouble = {
    enabled: true,
    sessionsSent: 0,
    symbolsSent: 0,
    available: true,
    calls: [],
    protocolFailures: [],
    answer: async (tickers) =>
      new Map(tickers.map((ticker) => [ticker, { kind: 'ok' as const, values: { ticker } }])),
    isAvailable: () => client.available,
    fetchQuotes: async (tickers) => {
      client.calls.push([...tickers]);
      client.sessionsSent += 1;
      client.symbolsSent += tickers.length;
      return client.answer(tickers);
    },
    reportProtocolFailure: (message) => {
      client.protocolFailures.push(message);
      client.available = false;
    },
    snapshot: () => assert.fail('the step never reads the snapshot'),
    restore: () => {},
  };
  return client;
};

const createDescriptionClient = () => {
  const client = {
    asked: [] as string[],
    answer: async (ticker: string): Promise<string | null> => `${ticker} chart text.`,
    fetchDescription: async (ticker: string) => {
      client.asked.push(ticker);
      return client.answer(ticker);
    },
  };
  return client satisfies FinancialsSymbolDescriptionClient;
};

const context = (
  db: never,
  overrides: Partial<SourceStepContext['sources']> = {},
  extra: Partial<SourceStepContext> = {},
) => {
  const errors: unknown[] = [];
  const fund = createFundClient();
  const stepContext: SourceStepContext = {
    db,
    signal: new AbortController().signal,
    now: () => NOON_MS,
    beat: async () => {},
    sources: {
      quote: null,
      yahoo: null,
      fund,
      normalizeQuote: () => assert.fail('the fund step never reads a quote'),
      normalizeYahoo: () => null,
      normalizeFund: (ticker) => ({ document: fundDocument(ticker), blocks: ALL_OK }),
      onStatementError: (error) => errors.push(error),
      ...overrides,
    },
    documentStaleMs: 24 * 3_600_000,
    ...extra,
  };
  return { stepContext, fund, errors };
};

const states = (...entries: Array<[string, StoredSourceDocuments]>) => new Map(entries);

/** Runs `body` with console output collected instead of printed. */
const quietly = async <T,>(body: () => Promise<T>): Promise<T> => {
  const { warn, error } = console;
  console.warn = () => {};
  console.error = () => {};
  try {
    return await body();
  } finally {
    console.warn = warn;
    console.error = error;
  }
};

// ---------------------------------------------------------------------------------------------
// The canary
// ---------------------------------------------------------------------------------------------

const OK: QuoteSymbolAnswer = { kind: 'ok', values: {} };
const REFUSED: QuoteSymbolAnswer = { kind: 'error', message: 'invalid symbol' };
const entry = (
  answer: QuoteSymbolAnswer,
  document: TradingViewFundDocument | null | undefined,
): FundSessionEntry => ({ answer, document });

test('the fund canary: every answered fund without a fund field, or every symbol refused', () => {
  const spy = fundDocument('AMEX:SPY');
  assert.equal(judgeFundSession([entry(OK, null), entry(OK, null)]), 'fund fields absent');
  assert.equal(judgeFundSession([entry(OK, null)]), null, 'one is not a session-wide loss');
  assert.equal(judgeFundSession([entry(OK, null), entry(OK, spy)]), null);
  // A document the normalizer could not read is not counted as answered.
  assert.equal(judgeFundSession([entry(OK, null), entry(OK, undefined)]), null);
  assert.equal(
    judgeFundSession([entry(REFUSED, undefined), entry(REFUSED, undefined), entry(REFUSED, undefined)]),
    'every symbol refused',
  );
  assert.equal(judgeFundSession([entry(REFUSED, undefined), entry(REFUSED, undefined)]), null);
  assert.equal(
    judgeFundSession([entry(REFUSED, undefined), entry(REFUSED, undefined), entry(OK, spy)]),
    null,
  );
});

// ---------------------------------------------------------------------------------------------
// The store table
// ---------------------------------------------------------------------------------------------

test('each fund answer is stored, settled empty or charged, and a ready document is never degraded', async () => {
  const spy = work('SPY');
  const normalized = (blocks: Blocks = ALL_OK): NormalizedTradingViewFund => ({
    document: fundDocument(spy.ticker),
    blocks,
  });
  const run = async (
    answer: QuoteSymbolAnswer,
    read: NormalizedTradingViewFund | Error | undefined,
    stored: StoredSourceDocuments,
  ) => {
    const fake = createDb();
    const failure = await storeFundAnswer(fake.db, spy, answer, read, stored);
    return { failure, writes: fake.writes().map(({ source, status }) => [source, status]) };
  };
  const cases: Array<[string, Awaited<ReturnType<typeof run>>, string | null, string[][]]> = [
    ['ready', await run(OK, normalized(), nothingStored()), null, [['tradingview-fund', 'ready']]],
    ['silent', await run({ kind: 'silent' }, undefined, nothingStored()), 'fund: no answer within 15 s', []],
    [
      'no such symbol, nothing stored',
      await run({ kind: 'error', message: 'no_such_symbol' }, undefined, nothingStored()),
      null,
      [['tradingview-fund', 'empty']],
    ],
    [
      'no such symbol, ready stored',
      await run({ kind: 'error', message: 'no_such_symbol' }, undefined, storedReady()),
      'fund: no_such_symbol',
      [],
    ],
    ['refused', await run(REFUSED, undefined, nothingStored()), 'fund: invalid symbol', []],
    ['unreadable', await run(OK, new Error('payouts misaligned'), nothingStored()), 'fund: payouts misaligned', []],
    [
      'no fund field, nothing stored',
      await run(OK, { document: null, blocks: ALL_OK }, nothingStored()),
      null,
      [['tradingview-fund', 'empty']],
    ],
    [
      'no fund field, ready stored',
      await run(OK, { document: null, blocks: ALL_OK }, storedReady()),
      'fund: answer has no data',
      [],
    ],
    // I7: a block stored `ok` that now reads `absent` is a degraded answer.
    [
      'holdings lost',
      await run(OK, normalized({ ...ALL_OK, holdings: 'absent' }), storedReady()),
      'fund: holdings fields missing',
      [],
    ],
    [
      'regions lost',
      await run(OK, normalized({ ...ALL_OK, regions: 'absent' }), storedReady()),
      'fund: regions fields missing',
      [],
    ],
    // `none` is an answer (the fund holds nothing), and a block never stored `ok` loses nothing.
    [
      'holdings none',
      await run(OK, normalized({ ...ALL_OK, holdings: 'none' }), storedReady()),
      null,
      [['tradingview-fund', 'ready']],
    ],
    [
      'never had payouts',
      await run(
        OK,
        normalized({ ...ALL_OK, payouts: 'absent' }),
        storedReady({ fundBlocks: { ...ALL_OK, payouts: 'none' } }),
      ),
      null,
      [['tradingview-fund', 'ready']],
    ],
    [
      'blocks lost, nothing ready stored',
      await run(OK, normalized({ ...ALL_OK, holdings: 'absent' }), nothingStored()),
      null,
      [['tradingview-fund', 'ready']],
    ],
  ];
  for (const [label, outcome, failure, writes] of cases) {
    assert.equal(outcome.failure, failure, label);
    assert.deepEqual(outcome.writes, writes, label);
  }

  // A write that throws is the symbol's failure, never the step's.
  const broken = createDb({ failOn: 'financials_documents' });
  assert.equal(
    await storeFundAnswer(broken.db, spy, OK, normalized(), nothingStored()),
    'fund: connection reset',
  );
});

// ---------------------------------------------------------------------------------------------
// The session
// ---------------------------------------------------------------------------------------------

test('one fund session for the due funds only; served clear their backoff, failures are charged', async () => {
  const fake = createDb();
  const { stepContext, fund } = context(fake.db);
  fund.answer = async (tickers) =>
    new Map(
      tickers.map((ticker): [string, QuoteSymbolAnswer] => [
        ticker,
        ticker === 'AMEX:BND' ? { kind: 'silent' } : { kind: 'ok', values: { ticker } },
      ]),
    );
  const summary = await refreshFundDocuments(
    stepContext,
    [work('SPY'), work('BND'), work('QQQ'), work('VXX'), work('AAPL', 'company')],
    states(
      ['SPY', nothingStored()],
      ['BND', nothingStored()],
      // Fresh: not due.
      ['QQQ', nothingStored({ fund: readyFacts })],
      // Backing off: not due.
      ['VXX', nothingStored({ fundBackingOff: true })],
      ['AAPL', nothingStored()],
    ),
    { scanPaused: false },
  );
  assert.deepEqual(fund.calls, [['AMEX:SPY', 'AMEX:BND']]);
  assert.deepEqual(summary, {
    sessions: 1,
    symbols: 2,
    failed: 1,
    firstError: 'fund: no answer within 15 s',
  });
  assert.deepEqual(
    fake.writes().map(({ symbol, source, status }) => [symbol, source, status]),
    [['SPY', 'tradingview-fund', 'ready']],
  );
  assert.deepEqual(fake.cleared(), [['tradingview-fund', 'SPY']]);
  assert.deepEqual(fake.failures(), [['tradingview-fund', 'BND', 'fund: no answer within 15 s']]);
});

test('the fund step asks nothing while the scan is paused, in the quiet window, or while its client rests', async () => {
  const due = states(['SPY', nothingStored()]);
  const paused = context(createDb().db);
  await refreshFundDocuments(paused.stepContext, [work('SPY')], due, { scanPaused: true });
  assert.deepEqual(paused.fund.calls, []);

  const quiet = context(createDb().db, {}, { now: () => QUIET_MS });
  await refreshFundDocuments(quiet.stepContext, [work('SPY')], due, { scanPaused: false });
  assert.deepEqual(quiet.fund.calls, []);

  const resting = context(createDb().db);
  resting.fund.available = false;
  await refreshFundDocuments(resting.stepContext, [work('SPY')], due, { scanPaused: false });
  assert.deepEqual(resting.fund.calls, []);

  // No client, a disabled one, or no state read (046 missing): nothing at all.
  for (const [label, fund, read] of [
    ['no client', null, due],
    ['disabled', { ...createFundClient(), enabled: false }, due],
    ['no states', createFundClient(), null],
  ] as const) {
    const fake = createDb();
    const { stepContext } = context(fake.db, { fund });
    const summary = await refreshFundDocuments(stepContext, [work('SPY')], read, {
      scanPaused: false,
    });
    assert.deepEqual(summary, { sessions: 0, symbols: 0, failed: 0, firstError: null }, label);
    assert.deepEqual(fake.statements, [], label);
  }
});

test('a fund canary verdict pauses the fund client only and writes nothing', async () => {
  const fake = createDb();
  const { stepContext, fund } = context(fake.db, {
    normalizeFund: () => ({ document: null, blocks: ALL_OK }),
  });
  await refreshFundDocuments(
    stepContext,
    [work('SPY'), work('BND')],
    states(['SPY', nothingStored()], ['BND', nothingStored()]),
    { scanPaused: false },
  );
  assert.deepEqual(fund.protocolFailures, ['TradingView fund session: fund fields absent']);
  assert.deepEqual(fake.writes(), []);
  assert.deepEqual(fake.failures(), []);
});

test('a closed fund session charges only its unsettled tickers', async () => {
  const fake = createDb();
  const { stepContext, fund } = context(fake.db);
  fund.fetchQuotes = async (tickers) => {
    fund.sessionsSent += 1;
    fund.symbolsSent += tickers.length;
    throw new QuoteUnavailableError('closed', NOON_MS + 60_000, 'socket closed', ['AMEX:BND']);
  };
  const summary = await refreshFundDocuments(
    stepContext,
    [work('SPY'), work('BND')],
    states(['SPY', nothingStored()], ['BND', nothingStored()]),
    { scanPaused: false },
  );
  assert.equal(summary.failed, 1);
  assert.deepEqual(fake.failures(), [['tradingview-fund', 'BND', 'fund: socket closed']]);
  assert.deepEqual(fake.writes(), []);
});

test('a database failure in the fund step is logged and handed to the worker, never thrown', async () => {
  const fake = createDb({ failOn: 'financials_source_failures' });
  const { stepContext, fund, errors } = context(fake.db);
  // SPY is served, BND never answers: one clear and one failure write, both refused.
  fund.answer = async () => new Map([['AMEX:SPY', { kind: 'ok', values: {} }]]);
  const summary = await quietly(() =>
    refreshFundDocuments(
      stepContext,
      [work('SPY'), work('BND')],
      states(['SPY', nothingStored()], ['BND', nothingStored()]),
      { scanPaused: false },
    ),
  );
  assert.equal(summary.sessions, 1);
  assert.equal(summary.failed, 1);
  assert.equal(errors.length, 2, 'the backoff clear and the failure write');
});

// ---------------------------------------------------------------------------------------------
// The fund About
// ---------------------------------------------------------------------------------------------

test('the fund About takes the symbol description, else keeps the stored one, else the socket text', async () => {
  const about = async (
    symbolDescription: ReturnType<typeof createDescriptionClient> | null,
    stored: StoredSourceDocuments,
  ) => {
    const fake = createDb();
    const { stepContext } = context(fake.db, { symbolDescription });
    await quietly(() =>
      refreshFundDocuments(stepContext, [work('SPY')], states(['SPY', stored]), {
        scanPaused: false,
      }),
    );
    const [written] = fake.writes();
    return written.document!.profile;
  };

  assert.deepEqual(await about(createDescriptionClient(), nothingStored()), {
    status: 'ok',
    about: 'AMEX:SPY chart text.',
    aboutSource: 'symbol-description',
  });
  // Without a client: the socket's text, a stored symbol description included.
  assert.deepEqual(
    await about(null, storedReady({ fundSymbolDescription: 'Stored chart text.' })),
    { status: 'ok', about: 'AMEX:SPY socket text.', aboutSource: 'quote' },
  );
  // A call with no answer keeps the stored symbol description.
  const failing = createDescriptionClient();
  failing.answer = async () => {
    throw new Error('HTTP 503');
  };
  assert.deepEqual(
    await about(failing, storedReady({ fundSymbolDescription: 'Stored chart text.' })),
    { status: 'ok', about: 'Stored chart text.', aboutSource: 'symbol-description' },
  );
  // An answer without text gives the socket's text.
  const empty = createDescriptionClient();
  empty.answer = async () => null;
  assert.deepEqual(
    await about(empty, storedReady({ fundSymbolDescription: 'Stored chart text.' })),
    { status: 'ok', about: 'AMEX:SPY socket text.', aboutSource: 'quote' },
  );
});
