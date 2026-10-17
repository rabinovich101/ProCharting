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
import type { FinancialsSourceReading } from '../src/financials-sources-db.ts';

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
  contentRevision: null,
  quoteDividendsGroup: null,
  quoteNewestExDate: null,
  scanPaysDividends: false,
  scanHasQuarterlyEstimates: false,
  scanRecentExDateMs: null,
  scanLatestReleaseAtMs: null,
  isFundScan: false,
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
    quote: null,
    yahooDividends: null,
  },
  heartbeat: heartbeat('idle'),
  // Migration 045 not applied: the quote and Yahoo sections read `unavailable`.
  sources: null,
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
      `"statements":${SEC_TEXT},"tradingview":${TRADINGVIEW_TEXT},"prices":null,` +
        '"quote":null,"yahooDividends":null}',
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
    'quote',
    'yahooDividends',
  ]);
  // Without a prices reading (the Phase 2 call) the section says the closes were not read.
  assert.deepEqual(JSON.parse(plan.answer.body).sections, {
    statements: 'ready',
    tradingview: 'ready',
    prices: 'unavailable',
    quote: 'unavailable',
    yahooDividends: 'unavailable',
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
    quote: 'unavailable',
    yahooDividends: 'unavailable',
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
    quote: 'unavailable',
    yahooDividends: 'unavailable',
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
    quote: 'unavailable',
    yahooDividends: 'unavailable',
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

const FUND_SCAN_TEXT = '{"source": "tradingview", "kind": "fund-scan", "ticker": "AMEX:SPY"}';

const fundReading = (overrides: Partial<FinancialsReading> = {}): FinancialsReading =>
  reading({
    symbol: 'SPY',
    listing: { ...listing('fund'), symbol: 'SPY', exchange: 'AMEX' },
    state: symbolState({ symbol: 'SPY', viewKind: 'fund', cik: null }),
    documents: { secStatements: null, tradingview: null },
    ...overrides,
  });

const fundScan = (overrides: Partial<StoredFinancialsDocument> = {}) =>
  storedDocument(FUND_SCAN_TEXT, { hasAnnualHistory: false, isFundScan: true, ...overrides });

test('a fund answers pending until its fund scan document is stored, never no-data', () => {
  // Nothing stored, a pre-Phase-6 empty scan row, and a ready scan document of another kind all
  // read as missing: the worker is asked for the fund's scan.
  for (const [label, tradingview] of [
    ['nothing stored', null],
    ['legacy empty row', storedDocument(null)],
    ['company scan document', storedDocument(TRADINGVIEW_TEXT)],
  ] as const) {
    const plan = planFinancialsAnswer(
      fundReading({ documents: { secStatements: null, tradingview } }),
      NOON_MS,
    );
    assert.equal(plan.answer.status, 202, label);
    assert.equal(plan.needsRefresh, true, label);
    assert.deepEqual(
      JSON.parse(plan.answer.body).sections,
      { statements: 'unavailable', tradingview: 'pending' },
      label,
    );
  }

  const failed = planFinancialsAnswer(
    fundReading({
      state: symbolState({
        symbol: 'SPY',
        viewKind: 'fund',
        cik: null,
        attempts: 1,
        lastError: 'TradingView: HTTP 500',
      }),
    }),
    NOON_MS,
  );
  assert.equal(failed.answer.status, 202);
  assert.equal(JSON.parse(failed.answer.body).sections.tradingview, 'failed');

  const workerDown = planFinancialsAnswer(
    fundReading({ heartbeat: heartbeat('idle', 180_000) }),
    NOON_MS,
  );
  assert.equal(workerDown.answer.status, 503);
});

test('a fund with its scan document answers the fund envelope, company documents null', () => {
  const plan = planFinancialsAnswer(
    fundReading({ documents: { secStatements: null, tradingview: fundScan() } }),
    NOON_MS,
  );
  assert.equal(plan.answer.status, 200);
  assert.equal(plan.needsRefresh, false, 'no fund source is installed to ask for');
  const body = JSON.parse(plan.answer.body);
  assert.deepEqual(Object.keys(body), [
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
    'quote',
    'yahooDividends',
    'fundScan',
    'fund',
    'fundSeries',
  ]);
  assert.equal(body.viewKind, 'fund');
  assert.equal(body.ticker, 'AMEX:SPY');
  assert.equal(body.cik, null);
  assert.equal(body.statementSource, null);
  assert.deepEqual(body.sections, {
    statements: 'unavailable',
    tradingview: 'ready',
    prices: 'unavailable',
    quote: 'unavailable',
    yahooDividends: 'unavailable',
    fund: 'unavailable',
    fundSeries: 'unavailable',
  });
  for (const key of ['statements', 'tradingview', 'prices', 'quote', 'yahooDividends']) {
    assert.equal(body[key], null, key);
  }
  // The scan document is spliced as stored.
  assert.ok(
    plan.answer.body.endsWith(`"fundScan":${FUND_SCAN_TEXT},"fund":null,"fundSeries":null}`),
  );

  // A stale scan document is served while the worker is asked for a new one.
  const stale = planFinancialsAnswer(
    fundReading({ documents: { secStatements: null, tradingview: fundScan({ stale: true }) } }),
    NOON_MS,
  );
  assert.equal(stale.answer.status, 200);
  assert.equal(stale.needsRefresh, true);
  assert.equal(JSON.parse(stale.answer.body).refreshing, true);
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
      `"tradingview":${TRADINGVIEW_TEXT},"prices":${JSON.stringify(AAPL_PRICES.prices)},` +
        '"quote":null,"yahooDividends":null}',
    ),
  );
  const body = JSON.parse(plan.answer.body);
  assert.deepEqual(body.sections, {
    statements: 'ready',
    tradingview: 'ready',
    prices: 'ready',
    quote: 'unavailable',
    yahooDividends: 'unavailable',
  });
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
  /** The quote and Yahoo status rows; absent: migration 045 is not applied. */
  sourceRows?: Array<Record<string, unknown>>;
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
    if (text.includes("to_regclass('public.financials_source_status')")) {
      return { rows: [{ installed: options.sourceRows !== undefined }], rowCount: 1 };
    }
    if (text.includes('left join public.financials_source_status')) {
      if (options.sourceRows === undefined) throw new Error('045 is not applied');
      return { rows: options.sourceRows, rowCount: options.sourceRows.length };
    }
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
    documents: [{ ...storedRow('tradingview', FUND_SCAN_TEXT, null), is_fund_scan: true }],
    readPrices: () => assert.fail('a fund has no ratio tabs'),
  });
  const fundBody = JSON.parse((await requestAapl(fund, { now: FRIDAY_EVENING_MS })).body);
  assert.equal(fundBody.viewKind, 'fund');
  assert.equal(fundBody.sections.prices, 'unavailable');

  // A fund's empty scan row was written before Phase 6: pending, and still no prices.
  const legacy = createFakeDatabase({
    instrumentType: 'fund',
    typespecs: ['etf'],
    documents: [
      { ...storedRow('tradingview', 'null', null), status: 'empty', document_text: null },
    ],
    readPrices: () => assert.fail('a fund has no ratio tabs'),
  });
  assert.equal((await requestAapl(legacy, { now: FRIDAY_EVENING_MS })).status, 202);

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

// ---------------------------------------------------------------------------------------------
// Quote and Yahoo sections (Phase 4)
// ---------------------------------------------------------------------------------------------

const QUOTE_TEXT = '{"source": "tradingview-quote", "ticker": "NASDAQ:AAPL"}';
const YAHOO_TEXT = '{"source": "yahoo-dividends", "yahooSymbol": "AAPL"}';
/** AAPL's recent ex-date on the scan document (2026-08-10, an 11:59Z stamp). */
const RECENT_EX_DATE_MS = Date.UTC(2026, 7, 10, 11, 59);
/** AAPL's last report, 2026-07-30. */
const LAST_RELEASE_MS = Date.UTC(2026, 6, 30, 20, 30);

/** A paying company's scan document. */
const payerScan = (overrides: Partial<StoredFinancialsDocument> = {}) =>
  storedDocument(TRADINGVIEW_TEXT, {
    scanPaysDividends: true,
    scanHasQuarterlyEstimates: true,
    scanRecentExDateMs: RECENT_EX_DATE_MS,
    scanLatestReleaseAtMs: LAST_RELEASE_MS,
    ...overrides,
  });

/** A quote document with payouts up to `newestExDate`, checked an hour ago (after the release). */
const quoteDocument = (overrides: Partial<StoredFinancialsDocument> = {}) =>
  storedDocument(QUOTE_TEXT, {
    contentRevision: 1,
    quoteDividendsGroup: 'ok',
    quoteNewestExDate: '2026-08-10',
    ...overrides,
  });

const yahooDocument = (overrides: Partial<StoredFinancialsDocument> = {}) =>
  storedDocument(YAHOO_TEXT, overrides);

type StatusRow = NonNullable<FinancialsSourceReading['quote']>;
const statusRow = (overrides: Partial<StatusRow> = {}): StatusRow => ({
  state: 'enabled',
  paused: false,
  contentRevision: 1,
  ageMs: 5_000,
  backingOff: false,
  ...overrides,
});

const sourceReading = (
  quote: StatusRow | null = statusRow(),
  yahoo: StatusRow | null = statusRow(),
  fund: StatusRow | null = null,
  fundSeries: StatusRow | null = null,
): FinancialsSourceReading => ({ nowMs: NOON_MS, quote, yahoo, fund, fundSeries });

/** AAPL, every document fresh, both sources live: nothing to fetch. */
const sourcesReading = (
  overrides: {
    quote?: StoredFinancialsDocument | null;
    yahoo?: StoredFinancialsDocument | null;
    scan?: StoredFinancialsDocument | null;
  } & Partial<Omit<FinancialsReading, 'documents'>> = {},
): FinancialsReading => {
  const { quote, yahoo, scan, ...rest } = overrides;
  return reading({
    documents: {
      secStatements: storedDocument(SEC_TEXT),
      tradingview: scan === undefined ? payerScan() : scan,
      quote: quote === undefined ? quoteDocument() : quote,
      yahooDividends: yahoo === undefined ? null : yahoo,
    },
    sources: sourceReading(),
    ...rest,
  });
};

const planSources = (input: FinancialsReading) => {
  const plan = planFinancialsAnswer(input, NOON_MS);
  const body = JSON.parse(plan.answer.body);
  return {
    plan,
    body,
    quote: body.sections?.quote,
    yahoo: body.sections?.yahooDividends,
    needsRefresh: plan.needsRefresh,
  };
};

test('quote section: a stored document is served, and asked for again only when due', () => {
  // Q2: fresh, current revision, checked after the last report.
  const fresh = planSources(sourcesReading());
  assert.deepEqual(
    [fresh.quote, fresh.needsRefresh, fresh.body.refreshing],
    ['ready', false, false],
  );
  assert.ok(
    fresh.plan.answer.body.endsWith(`,"quote":${QUOTE_TEXT},"yahooDividends":null}`),
    'spliced as stored, after prices',
  );

  const due = (document: StoredFinancialsDocument, sources = sourceReading()) =>
    planSources(sourcesReading({ quote: document, sources }));
  // Stale, or below the revision the worker writes, or older than a report already published.
  for (const [label, outcome] of [
    ['stale', due(quoteDocument({ stale: true }))],
    ['old revision', due(quoteDocument(), sourceReading(statusRow({ contentRevision: 2 })))],
    ['reported since', due(quoteDocument({ checkedAt: new Date(LAST_RELEASE_MS - 60_000) }))],
  ] as const) {
    assert.deepEqual(
      [outcome.quote, outcome.needsRefresh, outcome.body.refreshing],
      ['ready', true, true],
      label,
    );
  }
  // A release dated in the future never makes the document due.
  const future = planSources(
    sourcesReading({
      scan: payerScan({ scanLatestReleaseAtMs: NOON_MS + 3_600_000 }),
      quote: quoteDocument({ checkedAt: new Date(NOON_MS - 7_200_000) }),
    }),
  );
  assert.deepEqual([future.quote, future.needsRefresh], ['ready', false]);
  // Served whatever its gate: paused, disabled or with no live worker.
  for (const row of [statusRow({ state: 'paused', paused: true }), statusRow({ ageMs: 180_000 })]) {
    const served = planSources(
      sourcesReading({ quote: quoteDocument({ stale: true }), sources: sourceReading(row) }),
    );
    assert.deepEqual([served.quote, served.needsRefresh], ['ready', false]);
  }
});

test('quote section: stored revision {1, 2} × status row {1, 2}, spliced as stored', () => {
  // Revision 2 added the profile and segments blocks; the stored text is never rewritten here.
  const REVISION_1_TEXT = '{"source": "tradingview-quote", "contentRevision": 1}';
  const REVISION_2_TEXT =
    '{"source": "tradingview-quote", "contentRevision": 2, "profile": {}, "segments": {}}';
  const stored = (contentRevision: number) =>
    quoteDocument({
      documentText: contentRevision === 1 ? REVISION_1_TEXT : REVISION_2_TEXT,
      contentRevision,
    });
  const cases: Array<[stored: number, row: number, due: boolean]> = [
    // The worker writes revision 2: a Phase 4 document is refetched, served meanwhile.
    [1, 2, true],
    [2, 2, false],
    // A worker rolled back to revision 1 asks for nothing: revision 2 is served as is.
    [1, 1, false],
    [2, 1, false],
  ];
  for (const [storedRevision, rowRevision, due] of cases) {
    const label = `stored ${storedRevision}, row ${rowRevision}`;
    const outcome = planSources(
      sourcesReading({
        quote: stored(storedRevision),
        sources: sourceReading(statusRow({ contentRevision: rowRevision })),
      }),
    );
    assert.deepEqual(
      [outcome.quote, outcome.needsRefresh, outcome.body.refreshing],
      ['ready', due, due],
      label,
    );
    const text = storedRevision === 1 ? REVISION_1_TEXT : REVISION_2_TEXT;
    assert.ok(
      outcome.plan.answer.body.endsWith(`,"quote":${text},"yahooDividends":null}`),
      `${label}: spliced as stored`,
    );
  }
});

test('quote section: every row of the truth table, with what it asks the worker for', () => {
  // A non-payer, so Yahoo never adds to what the view asks for.
  const nonPayer = payerScan({ scanPaysDividends: false });
  const missing = (overrides: Partial<FinancialsReading> = {}) =>
    planSources(sourcesReading({ quote: null, scan: nonPayer, ...overrides }));
  const cases: Array<[string, ReturnType<typeof planSources>, string, boolean]> = [
    // Q1: a fund takes no quote document.
    [
      'Q1 fund',
      planSources(
        sourcesReading({
          quote: null,
          scan: fundScan(),
          listing: { ...listing('fund'), symbol: 'AAPL' },
          state: symbolState({ viewKind: 'fund', cik: null }),
        }),
      ),
      'unavailable',
      false,
    ],
    // Q3: settled empty; a day later it is asked again.
    [
      'Q3 empty',
      planSources(sourcesReading({ quote: storedDocument(null), scan: nonPayer })),
      'unavailable',
      false,
    ],
    [
      'Q3 empty, stale',
      planSources(sourcesReading({ quote: storedDocument(null, { stale: true }), scan: nonPayer })),
      'unavailable',
      true,
    ],
    // Q4: no source tables, no row, a row nobody beats, a switched-off source.
    ['Q4 not installed', missing({ sources: null }), 'unavailable', false],
    ['Q4 no row', missing({ sources: sourceReading(null) }), 'unavailable', false],
    [
      'Q4 not live',
      missing({ sources: sourceReading(statusRow({ ageMs: 180_000 })) }),
      'unavailable',
      false,
    ],
    [
      'Q4 disabled',
      missing({ sources: sourceReading(statusRow({ state: 'disabled' })) }),
      'unavailable',
      false,
    ],
    // Q5: a circuit or the budget.
    [
      'Q5 paused',
      missing({ sources: sourceReading(statusRow({ state: 'paused', paused: true })) }),
      'unavailable',
      false,
    ],
    // Q6: this symbol backs off.
    [
      'Q6 backing off',
      missing({ sources: sourceReading(statusRow({ backingOff: true })) }),
      'failed',
      false,
    ],
    // Q7: the request waits for the window end.
    ['Q7 quiet window', missing({ heartbeat: heartbeat('quiet-window') }), 'unavailable', true],
    // Q8: the claim backs off after failures.
    [
      'Q8 claim backing off',
      missing({
        state: symbolState({
          attempts: 2,
          lastError: 'SEC: SEC returned HTTP 500.',
          nextAttemptAt: new Date(NOON_MS + 120_000),
        }),
      }),
      'failed',
      true,
    ],
    [
      'Q8 gave up',
      missing({
        state: symbolState({
          attempts: 5,
          lastError: 'x',
          nextAttemptAt: new Date(NOON_MS + 86_400_000),
          acceptsRequest: false,
        }),
      }),
      'failed',
      true,
    ],
    // Q9: being fetched.
    ['Q9 pending', missing(), 'pending', true],
    // An expired pause is an open gate.
    [
      'Q9 pause over',
      missing({ sources: sourceReading(statusRow({ state: 'paused', paused: false })) }),
      'pending',
      true,
    ],
  ];
  for (const [label, outcome, section, needsRefresh] of cases) {
    assert.equal(outcome.quote, section, label);
    assert.equal(outcome.needsRefresh, needsRefresh, label);
    if (section === 'pending') assert.equal(outcome.body.refreshing, true, label);
    assert.equal(outcome.body.quote, null, label);
  }
  // A view that only the quote makes due records a priority-0 request.
  const pending = missing();
  assert.equal(pending.plan.recordView, true);
  // The gave-up claim records nothing: its window has not ended.
  assert.equal(cases[11][1].plan.recordView, false);
});

// ---------------------------------------------------------------------------------------------
// Fund sections (Phase 6)
// ---------------------------------------------------------------------------------------------

const FUND_TEXT = '{"source": "tradingview-fund", "ticker": "AMEX:SPY"}';
const FUND_SERIES_TEXT = '{"source": "tradingview-fund-series", "ticker": "AMEX:SPY"}';

const fundDocument = (overrides: Partial<StoredFinancialsDocument> = {}) =>
  storedDocument(FUND_TEXT, { contentRevision: 1, ...overrides });
const fundSeriesDocument = (overrides: Partial<StoredFinancialsDocument> = {}) =>
  storedDocument(FUND_SERIES_TEXT, { contentRevision: 1, ...overrides });

/** SPY with its scan document, every fund document fresh, both fund sources live. */
const fundSourcesReading = (
  overrides: {
    fund?: StoredFinancialsDocument | null;
    fundSeries?: StoredFinancialsDocument | null;
  } & Partial<Omit<FinancialsReading, 'documents'>> = {},
): FinancialsReading => {
  const { fund, fundSeries, ...rest } = overrides;
  return fundReading({
    documents: {
      secStatements: null,
      tradingview: fundScan(),
      fund: fund === undefined ? fundDocument() : fund,
      fundSeries: fundSeries === undefined ? fundSeriesDocument() : fundSeries,
    },
    sources: sourceReading(null, null, statusRow(), statusRow()),
    ...rest,
  });
};

const planFund = (input: FinancialsReading) => {
  const outcome = planSources(input);
  return {
    ...outcome,
    fund: outcome.body.sections?.fund,
    fundSeries: outcome.body.sections?.fundSeries,
  };
};

test('fund sections: stored documents are spliced as stored, asked for again only when due', () => {
  const fresh = planFund(fundSourcesReading());
  assert.deepEqual(
    [fresh.fund, fresh.fundSeries, fresh.needsRefresh, fresh.body.refreshing],
    ['ready', 'ready', false, false],
  );
  assert.ok(
    fresh.plan.answer.body.endsWith(`"fund":${FUND_TEXT},"fundSeries":${FUND_SERIES_TEXT}}`),
  );
  assert.equal(fresh.quote, 'unavailable', 'a fund takes no quote document');
  assert.equal(fresh.yahoo, 'unavailable');

  const live = statusRow();
  for (const [label, outcome] of [
    ['fund stale', planFund(fundSourcesReading({ fund: fundDocument({ stale: true }) }))],
    [
      'series stale',
      planFund(fundSourcesReading({ fundSeries: fundSeriesDocument({ stale: true }) })),
    ],
    [
      'fund below the writer',
      planFund(
        fundSourcesReading({
          sources: sourceReading(null, null, statusRow({ contentRevision: 2 }), live),
        }),
      ),
    ],
    [
      'series below the writer',
      planFund(
        fundSourcesReading({
          sources: sourceReading(null, null, live, statusRow({ contentRevision: 2 })),
        }),
      ),
    ],
  ] as const) {
    assert.deepEqual(
      [outcome.fund, outcome.fundSeries, outcome.needsRefresh, outcome.body.refreshing],
      ['ready', 'ready', true, true],
      label,
    );
  }

  // Served whatever the gate: paused, or with no live worker.
  for (const row of [statusRow({ state: 'paused', paused: true }), statusRow({ ageMs: 180_000 })]) {
    const served = planFund(
      fundSourcesReading({
        fund: fundDocument({ stale: true }),
        fundSeries: fundSeriesDocument({ stale: true }),
        sources: sourceReading(null, null, row, row),
      }),
    );
    assert.deepEqual([served.fund, served.fundSeries, served.needsRefresh], ['ready', 'ready', false]);
  }

  // A company never carries the fund sections.
  const company = planSources(sourcesReading({ sources: sourceReading(statusRow(), statusRow(), live, live) }));
  assert.equal('fund' in company.body.sections, false);
  assert.equal('fundSeries' in company.body, false);
});

test('fund sections: every row of the truth table, with what it asks the worker for', () => {
  const fundState = (overrides: Partial<FinancialsSymbolState> = {}) =>
    symbolState({ symbol: 'SPY', viewKind: 'fund', cik: null, ...overrides });
  for (const which of ['fund', 'fundSeries'] as const) {
    const sources = (row: StatusRow | null) =>
      which === 'fund'
        ? sourceReading(null, null, row, statusRow())
        : sourceReading(null, null, statusRow(), row);
    const missing = (overrides: Partial<Omit<FinancialsReading, 'documents'>> = {}) =>
      planFund(fundSourcesReading({ [which]: null, ...overrides }));
    const cases: Array<[string, ReturnType<typeof planFund>, string, boolean]> = [
      ['empty', planFund(fundSourcesReading({ [which]: storedDocument(null) })), 'unavailable', false],
      [
        'empty, stale',
        planFund(fundSourcesReading({ [which]: storedDocument(null, { stale: true }) })),
        'unavailable',
        true,
      ],
      ['not installed', missing({ sources: null }), 'unavailable', false],
      ['no row', missing({ sources: sources(null) }), 'unavailable', false],
      ['not live', missing({ sources: sources(statusRow({ ageMs: 180_000 })) }), 'unavailable', false],
      ['disabled', missing({ sources: sources(statusRow({ state: 'disabled' })) }), 'unavailable', false],
      [
        'paused',
        missing({ sources: sources(statusRow({ state: 'paused', paused: true })) }),
        'unavailable',
        false,
      ],
      ['backing off', missing({ sources: sources(statusRow({ backingOff: true })) }), 'failed', false],
      ['quiet window', missing({ heartbeat: heartbeat('quiet-window') }), 'unavailable', true],
      [
        'claim backing off',
        missing({
          state: fundState({
            attempts: 2,
            lastError: 'TradingView: HTTP 500',
            nextAttemptAt: new Date(NOON_MS + 120_000),
          }),
        }),
        'failed',
        true,
      ],
      [
        'gave up',
        missing({
          state: fundState({
            attempts: 5,
            lastError: 'x',
            nextAttemptAt: new Date(NOON_MS + 86_400_000),
            acceptsRequest: false,
          }),
        }),
        'failed',
        true,
      ],
      ['pending', missing(), 'pending', true],
      [
        'pause over',
        missing({ sources: sources(statusRow({ state: 'paused', paused: false })) }),
        'pending',
        true,
      ],
    ];
    for (const [label, outcome, section, needsRefresh] of cases) {
      const name = `${which} ${label}`;
      assert.equal(outcome.plan.answer.status, 200, name);
      assert.equal(outcome[which], section, name);
      assert.equal(outcome.needsRefresh, needsRefresh, name);
      if (section === 'pending') assert.equal(outcome.body.refreshing, true, name);
      assert.equal(outcome.body[which], null, name);
      // The other fund source stays ready and spliced.
      const other = which === 'fund' ? 'fundSeries' : 'fund';
      assert.equal(outcome[other], 'ready', name);
    }
  }
});

test('Yahoo section: spliced only when the quote does not cover the payouts', () => {
  const noPayouts = quoteDocument({ quoteDividendsGroup: 'absent', quoteNewestExDate: null });
  const cases: Array<[string, FinancialsReading, string, boolean]> = [
    // Y1: a depositary receipt's Yahoo amounts are gross of withholding.
    [
      'Y1 DR',
      sourcesReading({
        quote: noPayouts,
        yahoo: yahooDocument(),
        listing: { ...listing(), instrumentType: 'dr', typespecs: [] },
      }),
      'unavailable',
      false,
    ],
    ['Y2 not installed', sourcesReading({ quote: noPayouts, sources: null }), 'unavailable', false],
    // Y3: a non-payer, no scan document, or a quote with current payouts.
    [
      'Y3 non-payer',
      sourcesReading({ quote: noPayouts, scan: payerScan({ scanPaysDividends: false }) }),
      'unavailable',
      false,
    ],
    ['Y3 no scan', sourcesReading({ quote: noPayouts, scan: null }), 'unavailable', true],
    ['Y3 quote covers', sourcesReading({ yahoo: yahooDocument() }), 'unavailable', false],
    // A healthy socket whose table trails the scan's ex-date by a day still covers.
    [
      'Y3 serving, trailing',
      sourcesReading({ quote: quoteDocument({ quoteNewestExDate: '2026-08-09' }) }),
      'unavailable',
      false,
    ],
    // Y4: no payouts in the quote.
    ['Y4 ready', sourcesReading({ quote: noPayouts, yahoo: yahooDocument() }), 'ready', false],
    ['Y4 no quote', sourcesReading({ quote: null, yahoo: yahooDocument() }), 'ready', true],
    [
      'Y4 stale',
      sourcesReading({ quote: noPayouts, yahoo: yahooDocument({ stale: true }) }),
      'ready',
      true,
    ],
    // Y4, frozen table: the quote is paused and its newest ex-date trails the scan's.
    [
      'Y4 frozen',
      sourcesReading({
        quote: quoteDocument({ quoteNewestExDate: '2026-05-11' }),
        yahoo: yahooDocument(),
        sources: sourceReading(statusRow({ state: 'paused', paused: true })),
      }),
      'ready',
      false,
    ],
    [
      'Y5 empty',
      sourcesReading({ quote: noPayouts, yahoo: storedDocument(null) }),
      'unavailable',
      false,
    ],
    [
      'Y6 disabled',
      sourcesReading({
        quote: noPayouts,
        sources: sourceReading(statusRow(), statusRow({ state: 'disabled' })),
      }),
      'unavailable',
      false,
    ],
    [
      'Y6 paused',
      sourcesReading({
        quote: noPayouts,
        sources: sourceReading(statusRow(), statusRow({ state: 'paused', paused: true })),
      }),
      'unavailable',
      false,
    ],
    [
      'Y6 not live',
      sourcesReading({ quote: noPayouts, sources: sourceReading(statusRow(), null) }),
      'unavailable',
      false,
    ],
    [
      'Y7 backing off',
      sourcesReading({
        quote: noPayouts,
        sources: sourceReading(statusRow(), statusRow({ backingOff: true })),
      }),
      'failed',
      false,
    ],
    [
      'Y8 quiet window',
      sourcesReading({ quote: noPayouts, heartbeat: heartbeat('quiet-window') }),
      'unavailable',
      true,
    ],
    [
      'Y9 claim backing off',
      sourcesReading({
        quote: noPayouts,
        state: symbolState({
          attempts: 1,
          lastError: 'x',
          nextAttemptAt: new Date(NOON_MS + 120_000),
        }),
      }),
      'failed',
      true,
    ],
    ['Y10 pending', sourcesReading({ quote: noPayouts }), 'pending', true],
  ];
  for (const [label, input, section, needsRefresh] of cases) {
    const outcome = planSources(input);
    assert.equal(outcome.yahoo, section, label);
    assert.equal(outcome.needsRefresh, needsRefresh, label);
    assert.equal(outcome.body.yahooDividends === null, section !== 'ready', label);
    if (section === 'ready') {
      assert.ok(outcome.plan.answer.body.endsWith(`,"yahooDividends":${YAHOO_TEXT}}`), label);
    }
  }
});

test('the new sections never decide 202, no-data or 503, and a 202 carries neither', () => {
  const quoteOnly = sourcesReading({
    quote: quoteDocument(),
    yahoo: yahooDocument(),
    scan: null,
  });
  const pending = planSources({
    ...quoteOnly,
    documents: { ...quoteOnly.documents, secStatements: null },
  });
  assert.equal(pending.plan.answer.status, 202);
  assert.deepEqual(pending.body.sections, { statements: 'pending', tradingview: 'pending' });
  assert.equal('quote' in pending.body, false);

  const noData = planSources({
    ...quoteOnly,
    documents: {
      ...quoteOnly.documents,
      secStatements: storedDocument(null),
      tradingview: storedDocument(null),
    },
  });
  assert.deepEqual(noData.body, { status: 'unavailable', symbol: 'AAPL', reason: 'no-data' });

  const down = planSources({
    ...quoteOnly,
    state: null,
    documents: { ...quoteOnly.documents, secStatements: null },
    heartbeat: heartbeat('idle', 180_000),
  });
  assert.equal(down.plan.answer.status, 503);
});

test('the source tables are probed once per pool, and their rows read only once seen', async () => {
  const rows = [
    {
      source: 'tradingview-quote',
      state: 'enabled',
      paused: false,
      content_revision: 1,
      age_ms: 5_000,
      backing_off: false,
      db_now_ms: NOON_MS,
    },
  ];
  const before = createFakeDatabase({ documents: [storedRow('sec-statements', SEC_TEXT, null)] });
  await requestAapl(before, { now: FRIDAY_EVENING_MS });
  assert.equal(
    before.queries.some((query) =>
      query.text.includes('left join public.financials_source_status'),
    ),
    false,
    'without 045 nothing reads its tables',
  );
  const installed = createFakeDatabase({
    documents: [storedRow('sec-statements', SEC_TEXT, null)],
    sourceRows: rows,
  });
  const body = JSON.parse((await requestAapl(installed, { now: FRIDAY_EVENING_MS })).body);
  // A company with no quote document and a live quote source: being fetched.
  assert.equal(body.sections.quote, 'pending');
  assert.equal(body.refreshing, true);
  await requestAapl(installed, { now: FRIDAY_EVENING_MS });
  const probes = installed.queries.filter((query) =>
    query.text.includes("to_regclass('public.financials_source_status')"),
  );
  assert.equal(probes.length, 1, 'sticky once seen');
  const texts = statementTexts(installed.queries);
  const at = (fragment: string) =>
    installed.queries.findIndex((query) => query.text.includes(fragment));
  const statusRead = at('left join public.financials_source_status');
  assert.ok(at('financials_worker_heartbeat') < statusRead);
  assert.ok(statusRead < at('insert into public.financials_symbols'));
  assert.ok(texts.includes('commit'));
});

/**
 * D7: `pending` comes only with `refreshing: true`, so a client never caches a pending answer as
 * settled. A seeded sample of every dimension the sections read.
 */
test('a pending source section always comes with refreshing (property)', () => {
  // mulberry32: a fixed seed, so a failure names a sample that reproduces.
  let seed = 0x2f6b_4a1d;
  const pick = <T,>(values: readonly T[]): T => {
    seed = (seed + 0x6d2b_79f5) >>> 0;
    let mixed = Math.imul(seed ^ (seed >>> 15), seed | 1);
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61);
    const unit = ((mixed ^ (mixed >>> 14)) >>> 0) / 4_294_967_296;
    return values[Math.floor(unit * values.length)];
  };
  const quoteDocuments = [
    null,
    quoteDocument(),
    quoteDocument({ contentRevision: 2 }),
    quoteDocument({ contentRevision: 2, stale: true }),
    quoteDocument({ quoteNewestExDate: '2026-05-11' }),
    quoteDocument({ quoteDividendsGroup: 'absent', quoteNewestExDate: null }),
    quoteDocument({ stale: true }),
    quoteDocument({ checkedAt: new Date(LAST_RELEASE_MS - 1) }),
    storedDocument(null),
    storedDocument(null, { stale: true }),
  ];
  const yahooDocuments = [
    null,
    yahooDocument(),
    yahooDocument({ stale: true }),
    storedDocument(null),
    storedDocument(null, { stale: true }),
  ];
  const scanDocuments = [
    null,
    payerScan(),
    payerScan({ scanPaysDividends: false }),
    payerScan({ scanLatestReleaseAtMs: NOON_MS + 3_600_000 }),
    payerScan({ stale: true }),
    storedDocument(null),
    fundScan(),
    fundScan({ stale: true }),
  ];
  const fundDocuments = [
    null,
    fundDocument(),
    fundDocument({ stale: true }),
    fundDocument({ contentRevision: 2 }),
    storedDocument(null),
    storedDocument(null, { stale: true }),
  ];
  const fundSeriesDocuments = [
    null,
    fundSeriesDocument(),
    fundSeriesDocument({ stale: true }),
    storedDocument(null),
    storedDocument(null, { stale: true }),
  ];
  const secDocuments = [
    null,
    storedDocument(SEC_TEXT),
    storedDocument(null),
    storedDocument(SEC_TEXT, { stale: true }),
  ];
  const rows: Array<StatusRow | null> = [
    null,
    statusRow({ ageMs: 180_000 }),
    statusRow(),
    statusRow({ state: 'disabled' }),
    statusRow({ state: 'paused', paused: true }),
    statusRow({ state: 'paused', paused: false }),
    statusRow({ contentRevision: 2 }),
  ];
  const states = [
    null,
    symbolState(),
    symbolState({ requestedAt: '2026-10-09T11:59:00.000000Z' }),
    symbolState({ attempts: 2, lastError: 'x', nextAttemptAt: new Date(NOON_MS + 60_000) }),
    symbolState({ attempts: 1, lastError: 'x', nextAttemptAt: new Date(NOON_MS - 60_000) }),
    symbolState({
      attempts: 5,
      lastError: 'x',
      acceptsRequest: false,
      nextAttemptAt: new Date(NOON_MS + 1),
    }),
  ];
  const listings = [
    listing(),
    { ...listing(), instrumentType: 'dr', typespecs: [] },
    listing('fund'),
  ];
  const heartbeats = [
    heartbeat('idle'),
    heartbeat('quiet-window'),
    heartbeat('sec-disabled'),
    null,
  ];
  let pendingSeen = 0;
  let fundPendingSeen = 0;
  for (let sample = 0; sample < 100_000; sample += 1) {
    const installed = pick([true, true, true, false]);
    const backingOff = (row: StatusRow | null) =>
      row === null ? null : { ...row, backingOff: pick([false, false, true]) };
    const input: FinancialsReading = {
      symbol: 'AAPL',
      listing: pick(listings),
      state: pick(states),
      documents: {
        secStatements: pick(secDocuments),
        tradingview: pick(scanDocuments),
        quote: pick(quoteDocuments),
        yahooDividends: pick(yahooDocuments),
        fund: pick(fundDocuments),
        fundSeries: pick(fundSeriesDocuments),
      },
      heartbeat: pick(heartbeats),
      sources: installed
        ? {
            nowMs: NOON_MS,
            quote: backingOff(pick(rows)),
            yahoo: backingOff(pick(rows)),
            fund: backingOff(pick(rows)),
            fundSeries: backingOff(pick(rows)),
          }
        : null,
    };
    const { plan } = planSources(input);
    const body = JSON.parse(plan.answer.body);
    if (body.status !== 'ready') {
      assert.equal(body.sections?.quote, undefined);
      assert.equal(body.sections?.yahooDividends, undefined);
      continue;
    }
    const { quote, yahooDividends } = body.sections;
    for (const section of [quote, yahooDividends]) {
      assert.ok(['ready', 'pending', 'unavailable', 'failed'].includes(section));
    }
    if (quote === 'pending' || yahooDividends === 'pending') {
      pendingSeen += 1;
      assert.equal(body.refreshing, true, JSON.stringify({ sample, sections: body.sections }));
    }
    assert.equal(body.quote !== null, quote === 'ready');
    assert.equal(body.yahooDividends !== null, yahooDividends === 'ready');
    if (!installed) {
      assert.ok(quote === 'unavailable' || quote === 'ready');
      assert.equal(yahooDividends, 'unavailable');
    }
    if (body.viewKind !== 'fund') {
      assert.equal(body.sections.fund, undefined);
      assert.equal(body.sections.fundSeries, undefined);
      continue;
    }
    const { fund, fundSeries } = body.sections;
    for (const section of [fund, fundSeries]) {
      assert.ok(['ready', 'pending', 'unavailable', 'failed'].includes(section));
    }
    if (fund === 'pending' || fundSeries === 'pending') {
      fundPendingSeen += 1;
      assert.equal(body.refreshing, true, JSON.stringify({ sample, sections: body.sections }));
    }
    assert.equal(body.fund !== null, fund === 'ready');
    assert.equal(body.fundSeries !== null, fundSeries === 'ready');
  }
  assert.ok(pendingSeen > 500, `${pendingSeen} pending answers sampled`);
  assert.ok(fundPendingSeen > 100, `${fundPendingSeen} pending fund answers sampled`);
});
