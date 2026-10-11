import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { Db } from '../src/db.ts';
import type {
  FinancialsHeartbeat,
  FinancialsSymbolState,
  StoredFinancialsDocument,
} from '../src/financials-db.ts';
import {
  answerFinancialsRequest,
  planFinancialsAnswer,
  type FinancialsPricesReading,
  type FinancialsReading,
} from '../src/financials-endpoint.ts';

/**
 * The decisions `GET /financials` makes from what it read. The Postgres suite
 * (financials-refresh-postgres) covers the same endpoint against stored documents; these are the
 * states that are awkward to reach there: SEC disabled, the quiet window, a symbol that gave up.
 */

const NOON_MS = Date.UTC(2026, 9, 9, 12);

const listing = (viewKind: 'company' | 'fund' = 'company') => ({
  symbol: 'AAPL',
  exchange: 'NASDAQ',
  instrumentType: viewKind === 'fund' ? 'fund' : 'stock',
  typespecs: viewKind === 'fund' ? ['etf'] : ['common'],
  viewKind,
});

const symbolState = (overrides: Partial<FinancialsSymbolState> = {}): FinancialsSymbolState => ({
  symbol: 'AAPL',
  exchange: 'NASDAQ',
  viewKind: 'company',
  cik: '0000320193',
  multiClassIssuer: false,
  identityCheckedAt: new Date(NOON_MS - 3_600_000),
  lastViewedAt: new Date(NOON_MS - 60_000),
  tradingviewCheckedAt: new Date(NOON_MS - 3_600_000),
  requestedAt: null,
  priority: 0,
  lockedUntil: null,
  attempts: 0,
  nextAttemptAt: null,
  lastError: null,
  viewStampDue: false,
  acceptsRequest: true,
  leased: false,
  ...overrides,
});

const storedDocument = (
  documentText: string | null,
  overrides: Partial<StoredFinancialsDocument> = {},
): StoredFinancialsDocument => ({
  status: documentText === null ? 'empty' : 'ready',
  documentText,
  asOf: '2026-06-27',
  fetchedAt: new Date(NOON_MS - 3_600_000),
  checkedAt: new Date(NOON_MS - 3_600_000),
  stale: false,
  hasAnnualHistory: documentText !== null,
  periodEnds: null,
  ...overrides,
});

const heartbeat = (state: FinancialsHeartbeat['state'], ageMs = 5_000): FinancialsHeartbeat => ({
  beatAt: new Date(NOON_MS - ageMs),
  state,
  ageMs,
});

const SEC_TEXT = '{"source": "sec-statements", "cik": "0000320193"}';
const TRADINGVIEW_TEXT = '{"source": "tradingview", "ticker": "NASDAQ:AAPL"}';

const reading = (overrides: Partial<FinancialsReading> = {}): FinancialsReading => ({
  symbol: 'AAPL',
  listing: listing(),
  state: symbolState(),
  documents: {
    secStatements: storedDocument(SEC_TEXT),
    tradingview: storedDocument(TRADINGVIEW_TEXT),
  },
  heartbeat: heartbeat('idle'),
  ...overrides,
});

test('a ready answer carries the stored documents as they were stored', () => {
  const plan = planFinancialsAnswer(reading(), NOON_MS);
  assert.equal(plan.answer.status, 200);
  assert.equal(plan.needsRefresh, false);
  assert.equal(plan.recordView, false, 'nothing to write for a recent view of fresh documents');
  // The text is spliced, not re-serialized: the stored spacing survives.
  assert.ok(
    plan.answer.body.endsWith(
      `"statements":${SEC_TEXT},"tradingview":${TRADINGVIEW_TEXT},"prices":null}`,
    ),
  );
  assert.deepEqual(Object.keys(JSON.parse(plan.answer.body)), [
    'status',
    'symbol',
    'ticker',
    'viewKind',
    'cik',
    'multiClassIssuer',
    'statementSource',
    'sections',
    'refreshing',
    'statements',
    'tradingview',
    'prices',
  ]);
  // Without a prices reading (the Phase 2 call) the section says the closes were not read.
  assert.deepEqual(JSON.parse(plan.answer.body).sections, {
    statements: 'ready',
    tradingview: 'ready',
    prices: 'unavailable',
  });
});

test('with SEC disabled a known filer stops waiting for its SEC document', () => {
  const plan = planFinancialsAnswer(
    reading({
      documents: { secStatements: null, tradingview: storedDocument(TRADINGVIEW_TEXT) },
      heartbeat: heartbeat('sec-disabled'),
    }),
    NOON_MS,
  );
  assert.equal(plan.needsRefresh, false, 'a request would only refetch TradingView');
  assert.equal(plan.recordView, false);
  const body = JSON.parse(plan.answer.body);
  assert.equal(body.statementSource, 'tradingview');
  assert.deepEqual(body.sections, {
    statements: 'unavailable',
    tradingview: 'ready',
    prices: 'unavailable',
  });

  // The same symbol under a worker with SEC on waits for the filing.
  const waiting = planFinancialsAnswer(
    reading({ documents: { secStatements: null, tradingview: storedDocument(TRADINGVIEW_TEXT) } }),
    NOON_MS,
  );
  assert.equal(waiting.needsRefresh, true);
  assert.equal(waiting.recordView, true);
  assert.deepEqual(JSON.parse(waiting.answer.body).sections, {
    statements: 'pending',
    tradingview: 'ready',
    prices: 'unavailable',
  });
  assert.equal(JSON.parse(waiting.answer.body).refreshing, true);
});

test('until the worker resolves the CIK a company waits for SEC statements', () => {
  const plan = planFinancialsAnswer(
    reading({
      state: symbolState({
        cik: null,
        identityCheckedAt: null,
        requestedAt: '2026-10-09T11:59:00.000000Z',
      }),
      documents: { secStatements: null, tradingview: storedDocument(TRADINGVIEW_TEXT) },
    }),
    NOON_MS,
  );
  assert.equal(plan.needsRefresh, true);
  assert.equal(plan.recordView, false, 'the priority-0 request is already pending');
  const body = JSON.parse(plan.answer.body);
  assert.deepEqual(body.sections, {
    statements: 'pending',
    tradingview: 'ready',
    prices: 'unavailable',
  });
  assert.equal(body.refreshing, true);
});

test('in the quiet window a new symbol is asked to come back when the window ends', () => {
  const nothingStored = { secStatements: null, tradingview: null };
  // 08:49:30 in Jerusalem: the worker wakes in 30 seconds.
  const nearEnd = planFinancialsAnswer(
    reading({ state: null, documents: nothingStored, heartbeat: heartbeat('quiet-window') }),
    Date.UTC(2026, 9, 9, 5, 49, 30),
  );
  assert.equal(nearEnd.answer.status, 202);
  assert.equal(nearEnd.answer.headers['retry-after'], '30');
  assert.equal(JSON.parse(nearEnd.answer.body).retryAfterMs, 30_000);
  assert.equal(nearEnd.recordView, true);
  // 08:00: fifty minutes remain, but a client is never told to wait more than ten.
  const start = planFinancialsAnswer(
    reading({ state: null, documents: nothingStored, heartbeat: heartbeat('quiet-window') }),
    Date.UTC(2026, 9, 9, 5),
  );
  assert.equal(JSON.parse(start.answer.body).retryAfterMs, 600_000);
});

test('a symbol that used up its attempts is failed, not polled every 2 seconds', () => {
  const plan = planFinancialsAnswer(
    reading({
      state: symbolState({
        attempts: 5,
        lastError: 'TradingView: The financials history provider returned HTTP 503.',
        nextAttemptAt: new Date(NOON_MS + 24 * 3_600_000),
        acceptsRequest: false,
      }),
      documents: { secStatements: null, tradingview: null },
    }),
    NOON_MS,
  );
  assert.equal(plan.needsRefresh, true);
  assert.equal(plan.recordView, false, 'a demand inside the give-up window is not recorded');
  assert.equal(plan.answer.status, 202);
  const body = JSON.parse(plan.answer.body);
  assert.deepEqual(body.sections, { statements: 'failed', tradingview: 'failed' });
  assert.equal(body.retryAfterMs, 600_000);
});

test('a stored answer is served while the worker is down; nothing stored is a 503', () => {
  const down = heartbeat('idle', 3 * 60_000);
  const stored = planFinancialsAnswer(reading({ heartbeat: down }), NOON_MS);
  assert.equal(stored.answer.status, 200);

  const nothing = planFinancialsAnswer(
    reading({
      state: null,
      documents: { secStatements: null, tradingview: null },
      heartbeat: down,
    }),
    NOON_MS,
  );
  assert.equal(nothing.answer.status, 503);
  assert.equal(nothing.answer.headers['retry-after'], '30');
  assert.equal(nothing.recordView, true, 'the view still queues for when the worker returns');

  const never = planFinancialsAnswer(
    reading({
      state: null,
      documents: { secStatements: null, tradingview: null },
      heartbeat: null,
    }),
    NOON_MS,
  );
  assert.equal(never.answer.status, 503);
});

test('a view of a prewarmed symbol is recorded and raises its request to priority 0', () => {
  const plan = planFinancialsAnswer(
    reading({
      state: symbolState({
        priority: 3,
        requestedAt: '2026-10-09T11:00:00.000000Z',
        lastViewedAt: null,
        viewStampDue: true,
      }),
      documents: { secStatements: null, tradingview: null },
    }),
    NOON_MS,
  );
  assert.equal(plan.recordView, true);
  assert.equal(plan.needsRefresh, true);
  assert.equal(plan.answer.status, 202);
});

test('an hour-old view of fresh documents is stamped without a request', () => {
  const plan = planFinancialsAnswer(
    reading({ state: symbolState({ viewStampDue: true }) }),
    NOON_MS,
  );
  assert.equal(plan.recordView, true);
  assert.equal(plan.needsRefresh, false);
  assert.equal(JSON.parse(plan.answer.body).refreshing, false);
});

test('a stale document is served and refreshed', () => {
  const plan = planFinancialsAnswer(
    reading({
      documents: {
        secStatements: storedDocument(SEC_TEXT, { stale: true }),
        tradingview: storedDocument(TRADINGVIEW_TEXT),
      },
    }),
    NOON_MS,
  );
  assert.equal(plan.recordView, true);
  assert.equal(plan.needsRefresh, true);
  assert.equal(plan.answer.status, 200);
  assert.equal(JSON.parse(plan.answer.body).refreshing, true);
});

test('a fund answers ready once TradingView has answered, with no statements to wait for', () => {
  const fund = reading({
    symbol: 'SPY',
    listing: { ...listing('fund'), symbol: 'SPY', exchange: 'AMEX' },
    state: symbolState({ symbol: 'SPY', viewKind: 'fund', cik: null }),
    documents: { secStatements: null, tradingview: null },
  });
  const pending = planFinancialsAnswer(fund, NOON_MS);
  assert.equal(pending.answer.status, 202);
  assert.deepEqual(JSON.parse(pending.answer.body).sections, {
    statements: 'unavailable',
    tradingview: 'pending',
  });

  const answered = planFinancialsAnswer(
    { ...fund, documents: { secStatements: null, tradingview: storedDocument(null) } },
    NOON_MS,
  );
  assert.equal(answered.answer.status, 200);
  assert.equal(answered.needsRefresh, false);
  const body = JSON.parse(answered.answer.body);
  assert.equal(body.viewKind, 'fund');
  assert.equal(body.ticker, 'AMEX:SPY');
  assert.equal(body.statementSource, null);
});

test('a company both sources answered empty is unavailable, not pending', () => {
  const plan = planFinancialsAnswer(
    reading({
      documents: { secStatements: storedDocument(null), tradingview: storedDocument(null) },
    }),
    NOON_MS,
  );
  assert.equal(plan.answer.status, 200);
  assert.deepEqual(JSON.parse(plan.answer.body), {
    status: 'unavailable',
    symbol: 'AAPL',
    reason: 'no-data',
  });
});

test('statements come from the document with fiscal years, SEC first', () => {
  const readSource = (secYears: boolean, tradingviewYears: boolean) =>
    JSON.parse(
      planFinancialsAnswer(
        reading({
          documents: {
            secStatements: storedDocument(SEC_TEXT, { hasAnnualHistory: secYears }),
            tradingview: storedDocument(TRADINGVIEW_TEXT, { hasAnnualHistory: tradingviewYears }),
          },
        }),
        NOON_MS,
      ).answer.body,
    ).statementSource;
  assert.equal(readSource(true, true), 'sec');
  // ExxonMobil Holdings (CIK 0002115436) has filed one 10-Q: two quarters and no fiscal year.
  // TradingView carries XOM's full history, so its statements are read instead.
  assert.equal(readSource(false, true), 'tradingview');
  assert.equal(readSource(false, false), 'sec', 'quarters are better than nothing');
});

// ---------------------------------------------------------------------------------------------
// Prices (Phase 3)
// ---------------------------------------------------------------------------------------------

const AAPL_PRICES: FinancialsPricesReading = {
  state: 'ready',
  prices: {
    symbol: 'AAPL',
    closes: [{ asOf: '2024-09-28', date: '2024-09-27', close: 227.79 }],
    latest: { date: '2026-10-09', close: 336.64 },
  },
};

test('a ready answer splices prices after the documents, with its section state', () => {
  const plan = planFinancialsAnswer(reading(), NOON_MS, AAPL_PRICES);
  assert.ok(
    plan.answer.body.endsWith(
      `"tradingview":${TRADINGVIEW_TEXT},"prices":${JSON.stringify(AAPL_PRICES.prices)}}`,
    ),
  );
  const body = JSON.parse(plan.answer.body);
  assert.deepEqual(body.sections, { statements: 'ready', tradingview: 'ready', prices: 'ready' });
  assert.deepEqual(body.prices, AAPL_PRICES.prices);

  const pending = JSON.parse(
    planFinancialsAnswer(reading(), NOON_MS, { state: 'pending', prices: null }).answer.body,
  );
  assert.equal(pending.sections.prices, 'pending');
  assert.equal(pending.prices, null);
});

test('a 202 never carries prices or their section', () => {
  const plan = planFinancialsAnswer(
    reading({ state: null, documents: { secStatements: null, tradingview: null } }),
    NOON_MS,
    AAPL_PRICES,
  );
  assert.equal(plan.answer.status, 202);
  const body = JSON.parse(plan.answer.body);
  assert.deepEqual(body.sections, { statements: 'pending', tradingview: 'pending' });
  assert.equal('prices' in body, false);
});

interface RecordedQuery {
  text: string;
  values: unknown[] | undefined;
}

interface FakeDatabaseOptions {
  instrumentType?: string;
  typespecs?: string[];
  documents?: Array<Record<string, unknown>>;
  /** Answers the prices statement, or throws to simulate a failure. */
  readPrices?: () => Array<Record<string, unknown>>;
  /** Advances the injected clock when the listing is read (time spent before the prices read). */
  onListing?: () => void;
}

/** A pg pool double that answers the endpoint's statements by their text and records them. */
const createFakeDatabase = (options: FakeDatabaseOptions = {}) => {
  const queries: RecordedQuery[] = [];
  let released: boolean | undefined;
  const answer = (text: string): { rows: unknown[]; rowCount: number } => {
    if (text.includes('from public.symbol_directory')) {
      options.onListing?.();
      return {
        rows: [
          {
            symbol: 'AAPL',
            exchange: 'NASDAQ',
            instrument_type: options.instrumentType ?? 'stock',
            typespecs: options.typespecs ?? ['common'],
          },
        ],
        rowCount: 1,
      };
    }
    if (text.includes('from public.financials_documents')) {
      const rows = options.documents ?? [];
      return { rows, rowCount: rows.length };
    }
    if (text.includes('financials_worker_heartbeat')) {
      return {
        rows: [{ beat_at: new Date(NOON_MS - 5_000), state: 'idle', age_ms: 5_000 }],
        rowCount: 1,
      };
    }
    if (text.includes('insert into public.financials_symbols')) return { rows: [], rowCount: 1 };
    if (text.includes('from public.market_candles')) {
      const rows = options.readPrices?.() ?? [];
      return { rows, rowCount: rows.length };
    }
    return { rows: [], rowCount: 0 };
  };
  const client = {
    query: async (text: string, values?: unknown[]) => {
      queries.push({ text, values });
      return answer(text);
    },
    on: () => client,
    off: () => client,
    release: (broken?: boolean) => {
      released = broken ?? false;
    },
  };
  const db = { connect: async () => client } as unknown as Db;
  return { db, queries, wasReleased: () => released };
};

const storedRow = (
  source: 'sec-statements' | 'tradingview',
  text: string,
  periodEnds: string[] | null,
) => ({
  source,
  status: 'ready',
  document_text: text,
  as_of: '2026-06-27',
  fetched_at: new Date(NOON_MS - 3_600_000),
  checked_at: new Date(NOON_MS - 3_600_000),
  stale: false,
  has_annual_history: true,
  period_ends: periodEnds,
});

const PRICE_ROWS = [
  {
    kind: 'period',
    as_of: '2024-09-28',
    bar_date: '2024-09-27',
    close: 227.79,
    source_provider: null,
  },
  {
    kind: 'latest',
    as_of: null,
    bar_date: '2026-10-08',
    close: 340.42,
    source_provider: 'alpaca_sip',
  },
  {
    kind: 'latest',
    as_of: null,
    bar_date: '2026-10-09',
    close: 336.64,
    source_provider: 'alpaca_sip',
  },
];

/** Friday 2026-10-09, 18:00 in New York: today's SIP row is settled. */
const FRIDAY_EVENING_MS = Date.UTC(2026, 9, 9, 22);

const requestAapl = (
  database: ReturnType<typeof createFakeDatabase>,
  clock: { now: number },
  pricesEnabled = true,
) =>
  answerFinancialsRequest(database.db, 'AAPL', new AbortController().signal, {
    pricesEnabled,
    now: () => clock.now,
  });

const statementTexts = (queries: readonly RecordedQuery[]) =>
  queries.map((query) => query.text.trim().split(/\s+/).slice(0, 3).join(' '));

test('the prices read runs after the view write, inside a savepoint with the remaining budget', async () => {
  const database = createFakeDatabase({
    documents: [
      storedRow('sec-statements', SEC_TEXT, ['2024-09-28', '2025-09-27']),
      storedRow('tradingview', TRADINGVIEW_TEXT, null),
    ],
    readPrices: () => PRICE_ROWS,
  });
  const clock = { now: FRIDAY_EVENING_MS };
  const answer = await requestAapl(database, clock);
  assert.equal(answer.status, 200);
  const body = JSON.parse(answer.body);
  assert.equal(body.sections.prices, 'ready');
  assert.deepEqual(body.prices, {
    symbol: 'AAPL',
    closes: [{ asOf: '2024-09-28', date: '2024-09-27', close: 227.79 }],
    latest: { date: '2026-10-09', close: 336.64 },
  });
  const texts = statementTexts(database.queries);
  const at = (prefix: string) => texts.findIndex((text) => text.startsWith(prefix));
  assert.ok(at('insert into public.financials_symbols') < at('savepoint financials_prices'));
  assert.deepEqual(texts.slice(at('savepoint financials_prices')), [
    'savepoint financials_prices',
    'set local statement_timeout',
    "select 'period' as",
    'set local statement_timeout',
    'release savepoint financials_prices',
    'commit',
  ]);
  // No time spent: the whole 1,500 ms budget, then back to the request's 5 s.
  const timeouts = database.queries.filter((query) => query.text.startsWith('set local'));
  assert.deepEqual(
    timeouts.map((query) => query.text),
    [
      'set local statement_timeout = 5000',
      'set local statement_timeout = 1500',
      'set local statement_timeout = 5000',
    ],
  );
  const pricesQuery = database.queries.find((query) => query.text.includes('market_candles'));
  // The SEC period ends; period probes stop before New York today, the tail at tomorrow.
  assert.deepEqual(pricesQuery?.values, [
    'AAPL',
    ['2024-09-28', '2025-09-27'],
    Date.UTC(2026, 9, 9),
    Date.UTC(2026, 9, 10),
  ]);
  assert.equal(database.wasReleased(), false);
});

test('time already spent shrinks the budget; under 300 ms the read is skipped as pending', async () => {
  const documents = [storedRow('sec-statements', SEC_TEXT, ['2025-09-27'])];
  const clock = { now: FRIDAY_EVENING_MS };
  const slow = createFakeDatabase({ documents, onListing: () => (clock.now += 2_000) });
  await requestAapl(slow, clock);
  assert.ok(slow.queries.some((query) => query.text === 'set local statement_timeout = 1000'));

  clock.now = FRIDAY_EVENING_MS;
  const late = createFakeDatabase({
    documents,
    onListing: () => (clock.now += 2_800),
    readPrices: () => assert.fail('a read with 200 ms left would only time out'),
  });
  const answer = await requestAapl(late, clock);
  const body = JSON.parse(answer.body);
  assert.equal(body.sections.prices, 'pending');
  assert.equal(body.prices, null);
  assert.equal(
    late.queries.some((query) => query.text.includes('savepoint')),
    false,
  );
});

test('a statement timeout in the savepoint answers pending and still commits the view', async () => {
  const database = createFakeDatabase({
    documents: [storedRow('sec-statements', SEC_TEXT, ['2025-09-27'])],
    readPrices: () => {
      throw Object.assign(new Error('canceling statement due to statement timeout'), {
        code: '57014',
      });
    },
  });
  const answer = await requestAapl(database, { now: FRIDAY_EVENING_MS });
  assert.equal(answer.status, 200);
  assert.equal(JSON.parse(answer.body).sections.prices, 'pending');
  const texts = statementTexts(database.queries);
  assert.ok(texts.includes('insert into public.financials_symbols'));
  assert.deepEqual(texts.slice(-2), ['rollback to savepoint', 'commit']);
  assert.equal(texts.includes('rollback'), false, 'the transaction itself is not rolled back');
});

test('any other prices failure answers failed, settled, and still commits', async () => {
  const warn = console.warn;
  console.warn = () => {};
  try {
    const database = createFakeDatabase({
      documents: [storedRow('sec-statements', SEC_TEXT, ['2025-09-27'])],
      readPrices: () => {
        throw Object.assign(new Error('relation "public.market_candles" does not exist'), {
          code: '42P01',
        });
      },
    });
    const answer = await requestAapl(database, { now: FRIDAY_EVENING_MS });
    assert.equal(JSON.parse(answer.body).sections.prices, 'failed');
    assert.deepEqual(statementTexts(database.queries).slice(-2), [
      'rollback to savepoint',
      'commit',
    ]);
  } finally {
    console.warn = warn;
  }
});

test('with the kill switch off, prices are not read and their section is unavailable', async () => {
  const database = createFakeDatabase({
    documents: [storedRow('sec-statements', SEC_TEXT, ['2025-09-27'])],
    readPrices: () => assert.fail('the switch is off'),
  });
  const body = JSON.parse((await requestAapl(database, { now: FRIDAY_EVENING_MS }, false)).body);
  assert.equal(body.sections.prices, 'unavailable');
  assert.equal(body.prices, null);
});

test('a fund and a pending answer read no prices', async () => {
  const fund = createFakeDatabase({
    instrumentType: 'fund',
    typespecs: ['etf'],
    documents: [
      { ...storedRow('tradingview', 'null', null), status: 'empty', document_text: null },
    ],
    readPrices: () => assert.fail('a fund has no ratio tabs'),
  });
  const fundBody = JSON.parse((await requestAapl(fund, { now: FRIDAY_EVENING_MS })).body);
  assert.equal(fundBody.viewKind, 'fund');
  assert.equal(fundBody.sections.prices, 'unavailable');

  const pending = createFakeDatabase({
    documents: [],
    readPrices: () => assert.fail('nothing to price yet'),
  });
  const answer = await requestAapl(pending, { now: FRIDAY_EVENING_MS });
  assert.equal(answer.status, 202);
});

test('with no SEC periods the TradingView document gives the dates; with neither, latest only', async () => {
  // TSM: TradingView only. Fiscal years and quarters end on the anchors' month ends.
  const tradingviewText = JSON.stringify({
    source: 'tradingview',
    annualPeriods: [2024, 2025],
    quarterlyPeriods: ['2026-Q1', '2026-Q2'],
    scalars: {
      fiscal_period_end_fy: Date.UTC(2025, 11, 31),
      fiscal_period_end_fq: Date.UTC(2026, 5, 30),
    },
  });
  const tsm = createFakeDatabase({
    documents: [storedRow('tradingview', tradingviewText, null)],
    readPrices: () => PRICE_ROWS.slice(1),
  });
  const body = JSON.parse((await requestAapl(tsm, { now: FRIDAY_EVENING_MS })).body);
  assert.equal(body.sections.prices, 'ready');
  const values = tsm.queries.find((query) => query.text.includes('market_candles'))?.values;
  assert.deepEqual(values?.[1], ['2024-12-31', '2025-12-31', '2026-03-31', '2026-06-30']);

  // A TradingView document without its anchors places no period: the latest close only.
  const unanchored = createFakeDatabase({
    documents: [
      storedRow(
        'tradingview',
        JSON.stringify({ annualPeriods: [2025], quarterlyPeriods: [], scalars: {} }),
        null,
      ),
    ],
    readPrices: () => PRICE_ROWS.slice(1),
  });
  await requestAapl(unanchored, { now: FRIDAY_EVENING_MS });
  const empty = unanchored.queries.find((query) => query.text.includes('market_candles'))?.values;
  assert.deepEqual(empty?.[1], []);
});
