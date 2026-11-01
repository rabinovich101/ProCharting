import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import {
  FINANCIALS_SCHEMA_VERSION,
  TRADINGVIEW_FUND_CONTENT_REVISION,
  TRADINGVIEW_FUND_SERIES_CONTENT_REVISION,
  TRADINGVIEW_QUOTE_CONTENT_REVISION,
  type TradingViewFundDocument,
  type TradingViewQuoteDocument,
} from '../../../packages/scanner-core/src/financials/document.ts';
import { normalizeTradingViewFund } from '../../../packages/scanner-core/src/financials/normalize-tradingview-fund.ts';
import { FUND_SCAN_COLUMNS } from '../../../packages/scanner-core/src/financials/tradingview-fund-fields.ts';
import {
  TRADINGVIEW_FAILURE_PAUSE_MS,
  type FinancialsSecClient,
} from '../src/financials-refresh.ts';
import type {
  FinancialsQuoteClient,
  GatedSource,
  SourceRunCounts,
  SourceStatusSnapshot,
} from '../src/financials-sources.ts';
import {
  createFinancialsWorker,
  FinancialsWorker,
  type FinancialsWorkerSettings,
} from '../src/financials-worker.ts';
import { TradingViewRequestError } from '../src/tradingview.ts';
import type { QuoteSocketEvent, QuoteSocketFactory } from '../src/tradingview-quote.ts';
import { decodeQuoteFrames, encodeQuoteFrame } from '../src/tradingview-quote-frames.ts';
import { TRADINGVIEW_GLOBAL_SCAN_URL } from '../src/tradingview-symbol-logos.ts';
import { YAHOO_CHART_BASE } from '../src/yahoo-dividends.ts';

/** 2026-10-09 12:00 UTC is 15:00 in Jerusalem, outside the quiet window. */
const NOON_MS = Date.UTC(2026, 9, 9, 12);
/** 05:00 UTC is 08:00 in Jerusalem (summer time, UTC+3): inside the 07:55-08:50 window. */
const QUIET_MS = Date.UTC(2026, 9, 9, 5);

const OPTIONS = {
  batchSize: 10,
  idlePollMs: 15_000,
  prewarmCount: 500,
  tradingviewTimeoutMs: 1_000,
};

/** A client the worker treats as disabled: no request can reach SEC from these tests. */
const disabledSec = (): FinancialsSecClient => ({
  enabled: false,
  requestsSent: 0,
  getTickerMap: async () => assert.fail('SEC is disabled'),
  fetchFilerSummary: async () => assert.fail('SEC is disabled'),
  fetchCompanyFacts: async () => assert.fail('SEC is disabled'),
  fetchQuarterlyReportInstance: async () => assert.fail('SEC is disabled'),
});

interface FakeDbOptions {
  /** Rows for a claim of priorities `[min, max]`; called once per claim query. */
  claim?: (minPriority: number, maxPriority: number) => Record<string, unknown>[];
  /** Migration 045 is applied; its stored status rows, last-hour runs and per-symbol states. */
  sources?: {
    statusRows?: Record<string, unknown>[];
    runRows?: Record<string, unknown>[];
    stateRows?: (symbols: string[]) => Record<string, unknown>[];
    /** Thrown by the next status write. */
    statusWriteError?: Error | null;
  };
  /** Migration 046 is applied too; its last-hour fund runs. */
  fund?: { runRows?: Record<string, unknown>[] };
  /** The directory row of a claimed symbol; a NYSE common stock when absent. */
  directoryRow?: (symbol: unknown) => Record<string, unknown>;
}

/**
 * The worker's queries answered in memory. A claim returns rows from `claim`; every other write
 * succeeds and every read finds nothing, except the directory row a claimed symbol needs.
 */
const createFakeDb = (options: FakeDbOptions = {}) => {
  const statements: Array<{ text: string; params: unknown[] }> = [];
  const heartbeats: string[] = [];
  const query = async (text: string, params: unknown[] = []) => {
    statements.push({ text, params });
    // A real round trip yields to timers; without it a loop on resolved promises starves them.
    await new Promise<void>((resolve) => setImmediate(resolve));
    if (text.includes('financials_worker_heartbeat')) heartbeats.push(String(params[0]));
    if (text.includes('for update skip locked')) {
      const rows = options.claim?.(Number(params[2]), Number(params[3])) ?? [];
      return { rows, rowCount: rows.length };
    }
    if (text.includes('from public.symbol_directory where symbol = $1')) {
      return {
        rows: [
          options.directoryRow?.(params[0]) ?? {
            symbol: params[0],
            exchange: 'NYSE',
            instrument_type: 'stock',
            typespecs: ['common'],
          },
        ],
        rowCount: 1,
      };
    }
    if (text.includes('insert into public.financials_runs')) {
      return { rows: [{ id: statements.length, started_at: new Date(NOON_MS) }], rowCount: 1 };
    }
    const sources = options.sources;
    if (text.includes("pg_get_constraintdef(oid) like '%''tradingview-fund-series''%'")) {
      return { rows: options.fund ? [{ ready: true }] : [], rowCount: options.fund ? 1 : 0 };
    }
    if (
      options.fund &&
      text.includes('fund_series_sessions, fund_series_symbols\n       from public.financials_runs')
    ) {
      return { rows: options.fund.runRows ?? [], rowCount: options.fund.runRows?.length ?? 0 };
    }
    if (text.includes("pg_get_constraintdef(oid) like '%''yahoo-dividends''%'")) {
      return { rows: sources ? [{ ready: true }] : [], rowCount: sources ? 1 : 0 };
    }
    if (sources && text.includes('from public.financials_source_status')) {
      return { rows: sources.statusRows ?? [], rowCount: sources.statusRows?.length ?? 0 };
    }
    if (
      sources &&
      text.includes('quote_symbols, yahoo_requests\n       from public.financials_runs')
    ) {
      return { rows: sources.runRows ?? [], rowCount: sources.runRows?.length ?? 0 };
    }
    if (sources && text.includes('insert into public.financials_source_status')) {
      const error = sources.statusWriteError ?? null;
      sources.statusWriteError = null;
      if (error !== null) throw error;
      return { rows: [], rowCount: 2 };
    }
    if (sources && text.includes('as wanted(symbol)')) {
      const rows = sources.stateRows?.(params[0] as string[]) ?? [];
      return { rows, rowCount: rows.length };
    }
    return { rows: [], rowCount: 0 };
  };
  const countStatements = (fragment: string): number =>
    statements.filter((statement) => statement.text.includes(fragment)).length;
  return { db: { query } as never, statements, heartbeats, countStatements };
};

const claimRow = (symbol: string, priority: number) => ({
  symbol,
  exchange: 'NYSE',
  view_kind: 'company',
  cik: null,
  multi_class_issuer: false,
  identity_checked_at: null,
  tradingview_checked_at: null,
  priority,
  attempts: 0,
  requested_at: '2026-10-09T11:59:00.000000Z',
});

/**
 * Drives the loop on a fake clock: every sleep advances it at once. Stops the worker once `done`
 * holds, and fails instead of hanging when it never does.
 */
const runOnFakeClock = async (
  startMs: number,
  build: (clock: { now: () => number; wait: (ms: number) => Promise<void> }) => FinancialsWorker,
  done: () => boolean,
) => {
  let nowMs = startMs;
  const waits: number[] = [];
  const worker = build({
    now: () => nowMs,
    wait: async (ms) => {
      waits.push(ms);
      nowMs += ms;
      await new Promise<void>((resolve) => setImmediate(resolve));
    },
  });
  worker.start();
  try {
    const deadline = Date.now() + 5_000;
    while (!done()) {
      if (Date.now() > deadline) assert.fail('the worker loop never reached the expected state');
      await new Promise<void>((resolve) => setTimeout(resolve, 1));
    }
  } finally {
    await worker.stop();
  }
  return { waits, elapsedMs: () => nowMs - startMs };
};

test('in the quiet window the worker only beats, at least once a minute', async () => {
  let fetches = 0;
  const fake = createFakeDb({ claim: () => assert.fail('nothing is claimed in the quiet window') });
  const { waits } = await runOnFakeClock(
    QUIET_MS,
    (clock) =>
      new FinancialsWorker(fake.db, OPTIONS, {
        sec: disabledSec(),
        fetchHistory: async () => {
          fetches += 1;
          return new Map();
        },
        ...clock,
      }),
    () => fake.heartbeats.length >= 3,
  );
  assert.equal(fetches, 0);
  assert.deepEqual(fake.heartbeats.slice(0, 3), ['quiet-window', 'quiet-window', 'quiet-window']);
  assert.deepEqual(waits.slice(0, 3), [60_000, 60_000, 60_000]);
});

test('the quiet window ends on time: the last sleep is what is left of it', async () => {
  const fake = createFakeDb();
  // 08:49:30 in Jerusalem: 30 seconds of the window remain.
  const { waits } = await runOnFakeClock(
    Date.UTC(2026, 9, 9, 5, 49, 30),
    (clock) => new FinancialsWorker(fake.db, OPTIONS, { sec: disabledSec(), ...clock }),
    () => fake.heartbeats.length >= 2,
  );
  assert.deepEqual(fake.heartbeats.slice(0, 2), ['quiet-window', 'sec-disabled']);
  assert.equal(waits[0], 30_000);
});

test('an idle worker beats every poll and runs its triggers at most every 10 minutes', async () => {
  const fake = createFakeDb();
  const { elapsedMs } = await runOnFakeClock(
    NOON_MS,
    (clock) =>
      new FinancialsWorker(fake.db, OPTIONS, {
        sec: { ...disabledSec(), enabled: true },
        ...clock,
      }),
    () => fake.heartbeats.length >= 81,
  );
  // 80 polls of 15 s are 20 minutes: the triggers ran at 0, 10 and 20 minutes, the prune once.
  assert.ok(elapsedMs() >= 20 * 60_000);
  assert.ok(fake.heartbeats.every((state) => state === 'idle'));
  assert.equal(fake.countStatements('scanner_fundamentals as fundamentals'), 3);
  assert.equal(fake.countStatements('delete from public.financials_symbols'), 1);
  assert.equal(fake.countStatements('delete from public.financials_runs'), 1);
  assert.equal(
    fake.countStatements('insert into public.financials_runs'),
    0,
    'no run without work',
  );
  const viewTrigger = fake.statements.find((statement) =>
    statement.text.includes('s.last_viewed_at > now()'),
  );
  assert.equal(viewTrigger?.params[3], true, 'the view trigger is told SEC is enabled');
  const prewarm = fake.statements.find((statement) =>
    statement.text.includes("'-infinity', now(), 3"),
  );
  assert.deepEqual(prewarm?.params, [500, FINANCIALS_SCHEMA_VERSION, true]);
});

test('with SEC disabled the triggers do not wait for SEC documents', async () => {
  const fake = createFakeDb();
  await runOnFakeClock(
    NOON_MS,
    (clock) => new FinancialsWorker(fake.db, OPTIONS, { sec: disabledSec(), ...clock }),
    () => fake.countStatements("'-infinity', now(), 3") > 0,
  );
  const viewTrigger = fake.statements.find((statement) =>
    statement.text.includes('s.last_viewed_at > now()'),
  );
  assert.equal(viewTrigger?.params[3], false);
  const prewarm = fake.statements.find((statement) =>
    statement.text.includes("'-infinity', now(), 3"),
  );
  assert.equal(prewarm?.params[2], false);
});

test('TradingView requests are at least 5 seconds apart', async () => {
  const fetchTimes: number[] = [];
  let currentMs = 0;
  let claims = 0;
  const fake = createFakeDb({
    claim: (minPriority) => {
      if (minPriority !== 0 || claims >= 3) return [];
      claims += 1;
      return [claimRow(`S${claims}`, 0)];
    },
  });
  await runOnFakeClock(
    NOON_MS,
    (clock) =>
      new FinancialsWorker(fake.db, OPTIONS, {
        sec: disabledSec(),
        fetchHistory: async () => {
          fetchTimes.push(currentMs);
          return new Map();
        },
        now: () => {
          currentMs = clock.now();
          return currentMs;
        },
        wait: clock.wait,
      }),
    () => fetchTimes.length >= 3,
  );
  assert.equal(fetchTimes.length, 3);
  for (let index = 1; index < fetchTimes.length; index += 1) {
    assert.ok(
      fetchTimes[index] - fetchTimes[index - 1] >= 5_000,
      `requests ${fetchTimes[index] - fetchTimes[index - 1]} ms apart`,
    );
  }
  assert.equal(fake.countStatements('insert into public.financials_runs'), 3, 'one run per pass');
});

test('a failed TradingView request pauses TradingView, with beats, and hands the claim back', async () => {
  let currentMs = 0;
  const fetchTimes: number[] = [];
  const heartbeatsAtFetch: number[] = [];
  let claims = 0;
  const fake = createFakeDb({
    claim: (minPriority) => {
      if (minPriority !== 0 || claims >= 2) return [];
      claims += 1;
      return [claimRow(`S${claims}`, 0)];
    },
  });
  const { waits } = await runOnFakeClock(
    NOON_MS,
    (clock) =>
      new FinancialsWorker(fake.db, OPTIONS, {
        sec: disabledSec(),
        fetchHistory: async () => {
          fetchTimes.push(currentMs);
          heartbeatsAtFetch.push(fake.heartbeats.length);
          if (fetchTimes.length === 1) {
            throw new TradingViewRequestError(
              'The financials history provider returned HTTP 502.',
              502,
              null,
            );
          }
          return new Map();
        },
        now: () => {
          currentMs = clock.now();
          return currentMs;
        },
        wait: clock.wait,
      }),
    () => fetchTimes.length >= 2,
  );
  // No TradingView request, and so no claim, until the pause has passed.
  assert.ok(
    fetchTimes[1] - fetchTimes[0] >= TRADINGVIEW_FAILURE_PAUSE_MS,
    `requests ${fetchTimes[1] - fetchTimes[0]} ms apart`,
  );
  // The heartbeat kept going: a beat before each sleep of at most a minute, then the pass's own.
  assert.ok(waits.every((ms) => ms <= 60_000));
  assert.ok(heartbeatsAtFetch[1] - heartbeatsAtFetch[0] >= 3);
  // The claim waits out the pause; the failure is TradingView's, so no attempt is counted.
  const handedBack = fake.statements.find((statement) =>
    statement.text.includes(
      'next_attempt_at = now() + make_interval(secs => $2::double precision)',
    ),
  );
  assert.deepEqual(handedBack?.params, [['S1'], TRADINGVIEW_FAILURE_PAUSE_MS / 1_000]);
  assert.equal(fake.countStatements('attempts = failed.attempts'), 0);
});

test('prewarm takes at most one batch a minute and only when nothing urgent is due', async () => {
  const prewarmClaims: number[] = [];
  let currentMs = 0;
  const fake = createFakeDb({
    claim: (minPriority) => {
      if (minPriority !== 3) return [];
      prewarmClaims.push(currentMs);
      return [claimRow(`P${prewarmClaims.length}`, 3)];
    },
  });
  await runOnFakeClock(
    NOON_MS,
    (clock) =>
      new FinancialsWorker(fake.db, OPTIONS, {
        sec: disabledSec(),
        fetchHistory: async () => new Map(),
        now: () => {
          currentMs = clock.now();
          return currentMs;
        },
        wait: clock.wait,
      }),
    () => prewarmClaims.length >= 3,
  );
  for (let index = 1; index < prewarmClaims.length; index += 1) {
    assert.ok(prewarmClaims[index] - prewarmClaims[index - 1] >= 60_000);
  }
  // Every iteration asks for urgent work first.
  const claimRanges = fake.statements
    .filter((statement) => statement.text.includes('for update skip locked'))
    .map((statement) => `${statement.params[2]}-${statement.params[3]}`);
  assert.equal(claimRanges[0], '0-2');
  assert.ok(claimRanges.filter((range) => range === '3-3').length >= 3);
});

test('stop interrupts the idle sleep', async () => {
  const fake = createFakeDb();
  const worker = new FinancialsWorker(
    fake.db,
    { ...OPTIONS, idlePollMs: 60_000 },
    {
      sec: disabledSec(),
      now: () => NOON_MS,
    },
  );
  worker.start();
  const deadline = Date.now() + 2_000;
  while (fake.heartbeats.length === 0 && Date.now() < deadline) {
    await new Promise<void>((resolve) => setTimeout(resolve, 1));
  }
  // Let the iteration reach its 60 s sleep.
  await new Promise<void>((resolve) => setTimeout(resolve, 20));
  const startedAt = Date.now();
  await worker.stop();
  assert.ok(Date.now() - startedAt < 250, 'stop waited out the idle sleep');
});

test('stop aborts an in-flight TradingView request and hands the claim back', async () => {
  let fetchStarted = false;
  let claims = 0;
  const fake = createFakeDb({
    claim: (minPriority) => (minPriority === 0 && claims++ === 0 ? [claimRow('AAPL', 0)] : []),
  });
  const worker = new FinancialsWorker(fake.db, OPTIONS, {
    sec: disabledSec(),
    now: () => NOON_MS,
    // Answers only when aborted, the way `fetchFinancialsHistory` does with the worker's signal.
    fetchHistory: (_tickers, options) =>
      new Promise((_resolve, reject) => {
        fetchStarted = true;
        options.signal?.addEventListener('abort', () => reject(options.signal?.reason), {
          once: true,
        });
      }),
  });
  worker.start();
  const deadline = Date.now() + 2_000;
  while (!fetchStarted && Date.now() < deadline) {
    await new Promise<void>((resolve) => setTimeout(resolve, 1));
  }
  assert.ok(fetchStarted);
  const startedAt = Date.now();
  await worker.stop();
  assert.ok(Date.now() - startedAt < 250, 'stop waited for the request');
  const handedBack = fake.statements.find((statement) =>
    statement.text.includes(
      'next_attempt_at = now() + make_interval(secs => $2::double precision)',
    ),
  );
  assert.ok(handedBack, 'the claim was handed back');
  assert.deepEqual(handedBack.params, [['AAPL'], 0]);
  assert.equal(fake.countStatements('attempts = failed.attempts'), 0, 'a stop is not a failure');
});

test('the worker is built only when the flag is on, and only then is SEC configured', () => {
  const warnings: unknown[] = [];
  const originalWarn = console.warn;
  console.warn = (...args: unknown[]) => {
    warnings.push(args);
  };
  try {
    const settings = {
      ...OPTIONS,
      secUserAgent: undefined,
      secSpacingMs: 400,
      secTimeoutMs: 20_000,
    };
    assert.equal(createFinancialsWorker({} as never, { ...settings, enabled: false }), null);
    assert.deepEqual(warnings, [], 'an API pod never logs the SEC User-Agent warning');
    assert.ok(
      createFinancialsWorker({} as never, { ...settings, enabled: true }) instanceof
        FinancialsWorker,
    );
    assert.equal(warnings.length, 1);
    assert.match(String((warnings[0] as unknown[])[0]), /SEC_EDGAR_USER_AGENT/);
  } finally {
    console.warn = originalWarn;
  }
});

test('SCANNER_FINANCIALS_PREWARM_COUNT=0 turns prewarming off', async () => {
  const original = process.env.SCANNER_FINANCIALS_PREWARM_COUNT;
  try {
    const cases: Array<[string | undefined, number]> = [
      [undefined, 500],
      ['', 500],
      ['0', 0],
      ['25', 25],
      ['-1', 500],
      ['many', 500],
    ];
    for (const [index, [value, expected]] of cases.entries()) {
      if (value === undefined) delete process.env.SCANNER_FINANCIALS_PREWARM_COUNT;
      else process.env.SCANNER_FINANCIALS_PREWARM_COUNT = value;
      const { config } = (await import(`../src/config.ts?financials-prewarm=${index}`)) as {
        config: { financialsPrewarmCount: number };
      };
      assert.equal(config.financialsPrewarmCount, expected, JSON.stringify(value));
    }
  } finally {
    if (original === undefined) delete process.env.SCANNER_FINANCIALS_PREWARM_COUNT;
    else process.env.SCANNER_FINANCIALS_PREWARM_COUNT = original;
  }
});

test('SCANNER_FINANCIALS_WORKER_ENABLED is off unless it is exactly 1', async () => {
  const original = process.env.SCANNER_FINANCIALS_WORKER_ENABLED;
  try {
    const cases: Array<[string | undefined, boolean]> = [
      [undefined, false],
      ['', false],
      ['0', false],
      ['true', false],
      ['1', true],
      [' 1 ', true],
    ];
    for (const [index, [value, expected]] of cases.entries()) {
      if (value === undefined) delete process.env.SCANNER_FINANCIALS_WORKER_ENABLED;
      else process.env.SCANNER_FINANCIALS_WORKER_ENABLED = value;
      // A distinct URL is a fresh module instance, so `config` is read again.
      const { config } = (await import(`../src/config.ts?financials-flag=${index}`)) as {
        config: { financialsWorkerEnabled: boolean; financialsBatchSize: number };
      };
      assert.equal(config.financialsWorkerEnabled, expected, JSON.stringify(value));
      assert.equal(config.financialsBatchSize, 10);
    }
  } finally {
    if (original === undefined) delete process.env.SCANNER_FINANCIALS_WORKER_ENABLED;
    else process.env.SCANNER_FINANCIALS_WORKER_ENABLED = original;
  }
});

// ---------------------------------------------------------------------------------------------
// Quote and Yahoo sources (Phase 4)
// ---------------------------------------------------------------------------------------------

const SOURCE_TABLE_FRAGMENTS = [
  'financials_source_status',
  'financials_source_failures',
  'quote_sessions',
  'tradingview-quote',
  'yahoo-dividends',
];
const isProbe = (text: string): boolean =>
  text.includes("pg_get_constraintdef(oid) like '%''yahoo-dividends''%'");

const quoteSnapshot = (nowMs: number, overrides: Partial<SourceStatusSnapshot> = {}) => ({
  source: 'tradingview-quote' as const,
  state: 'enabled' as const,
  reason: null,
  pausedUntil: null,
  failures: 0,
  lastSuccessAt: nowMs,
  lastFailureAt: null,
  lastError: null,
  contentRevision: TRADINGVIEW_QUOTE_CONTENT_REVISION,
  ...overrides,
});

/** A quote client double: every ticker answers `ok`; `available` is its gate. */
const createQuoteClientDouble = (source: GatedSource = 'tradingview-quote') => {
  const restores: Array<{
    status: SourceStatusSnapshot | null;
    runs: readonly SourceRunCounts[];
    nowMs: number;
  }> = [];
  const sessions: string[][] = [];
  const client = {
    enabled: true,
    sessionsSent: 0,
    symbolsSent: 0,
    available: true,
    isAvailable: () => client.available,
    fetchQuotes: async (
      tickers: readonly string[],
      _signal: AbortSignal,
      beat: () => Promise<void>,
    ) => {
      await beat();
      client.sessionsSent += 1;
      client.symbolsSent += tickers.length;
      sessions.push([...tickers]);
      await beat();
      return new Map(
        tickers.map((ticker) => [ticker, { kind: 'ok' as const, values: { ticker } }]),
      );
    },
    reportProtocolFailure: () => assert.fail('no canary verdict here'),
    snapshot: (nowMs: number) => quoteSnapshot(nowMs, { source }),
    restore: (
      status: SourceStatusSnapshot | null,
      runs: readonly SourceRunCounts[],
      nowMs: number,
    ) => {
      restores.push({ status, runs, nowMs });
    },
  };
  return { client: client as typeof client & FinancialsQuoteClient, restores, sessions };
};

const quoteDocumentFor = (ticker: string): TradingViewQuoteDocument => ({
  schemaVersion: FINANCIALS_SCHEMA_VERSION,
  source: 'tradingview-quote',
  contentRevision: TRADINGVIEW_QUOTE_CONTENT_REVISION,
  ticker,
  currency: 'USD',
  groups: { earnings: 'ok', reportDates: 'none', forward: 'none', dividends: 'none' },
  annualEarnings: [{ period: '2025', actual: 7.46, estimate: 7.38, reported: true }],
  annualRevenues: [],
  reportDates: { quarterly: [], annual: [] },
  nextReport: { releasedAt: null, publicationType: null, annualReleasedAt: null },
  forward: {
    annualPeriods: [],
    quarterlyPeriods: [],
    annual: {},
    quarterly: {},
    ntm: { revenue: null, eps: null, ebitda: null, ebit: null, 'book-value-per-share': null },
  },
  dividends: [],
});

test('without migration 045 the worker sends no source statement and probes every 10 minutes', async () => {
  const logs: unknown[] = [];
  const originalLog = console.log;
  console.log = (...args: unknown[]) => {
    logs.push(args[0]);
  };
  const fake = createFakeDb();
  const quote = createQuoteClientDouble();
  try {
    await runOnFakeClock(
      NOON_MS,
      (clock) =>
        new FinancialsWorker(fake.db, OPTIONS, {
          sec: { ...disabledSec(), enabled: true },
          quoteClient: quote.client,
          ...clock,
        }),
      () => fake.heartbeats.length >= 81,
    );
  } finally {
    console.log = originalLog;
  }
  // 20 minutes: the probe at 0, 10 and 20 minutes, and nothing else of 045's.
  assert.equal(fake.statements.filter((statement) => isProbe(statement.text)).length, 3);
  const sourceStatements = fake.statements.filter(
    (statement) =>
      !isProbe(statement.text) &&
      SOURCE_TABLE_FRAGMENTS.some((fragment) => statement.text.includes(fragment)),
  );
  assert.deepEqual(sourceStatements, []);
  assert.equal(
    logs.filter((line) => String(line).includes('migration 045 is not applied')).length,
    3,
  );
  assert.deepEqual(quote.restores, [], 'nothing restored before the tables exist');
});

test('T-W2: without migration 045 a pass sends no source statement', async () => {
  let claims = 0;
  let fetches = 0;
  const fake = createFakeDb({
    claim: (minPriority) => (minPriority === 0 && claims++ === 0 ? [claimRow('AAPL', 0)] : []),
  });
  const quote = createQuoteClientDouble();
  await runOnFakeClock(
    NOON_MS,
    (clock) =>
      new FinancialsWorker(fake.db, OPTIONS, {
        sec: disabledSec(),
        fetchHistory: async () => {
          fetches += 1;
          return new Map();
        },
        quoteClient: quote.client,
        ...clock,
      }),
    () => fake.countStatements('finished_at = now()') > 0,
  );
  // The pass ran to its finished run row on TradingView alone: no state read or failure write of
  // the sources, and no quote session.
  assert.equal(fetches, 1);
  assert.equal(fake.countStatements('insert into public.financials_runs'), 1);
  const sourceStatements = fake.statements.filter(
    (statement) =>
      !isProbe(statement.text) &&
      SOURCE_TABLE_FRAGMENTS.some((fragment) => statement.text.includes(fragment)),
  );
  assert.deepEqual(sourceStatements, []);
  assert.deepEqual(quote.sessions, []);
});

test('with 045 the worker restores the stored pause first, then writes the status rows at every beat', async () => {
  const fake = createFakeDb({
    sources: {
      statusRows: [
        {
          source: 'tradingview-quote',
          state: 'paused',
          reason: 'refused',
          failures: 2,
          last_error: 'refused',
          content_revision: 1,
          paused_offset_ms: 600_000,
          success_offset_ms: -3_600_000,
          failure_offset_ms: -60_000,
        },
      ],
      runRows: [
        { started_offset_ms: -120_000, quote_sessions: 2, quote_symbols: 11, yahoo_requests: 3 },
      ],
    },
  });
  const quote = createQuoteClientDouble();
  await runOnFakeClock(
    NOON_MS,
    (clock) =>
      new FinancialsWorker(fake.db, OPTIONS, {
        sec: { ...disabledSec(), enabled: true },
        quoteClient: quote.client,
        ...clock,
      }),
    () => fake.heartbeats.length >= 41,
  );
  // The probe ran once and holds.
  assert.equal(fake.statements.filter((statement) => isProbe(statement.text)).length, 1);
  assert.deepEqual(quote.restores, [
    {
      status: {
        source: 'tradingview-quote',
        state: 'paused',
        reason: 'refused',
        pausedUntil: NOON_MS + 600_000,
        failures: 2,
        lastSuccessAt: NOON_MS - 3_600_000,
        lastFailureAt: NOON_MS - 60_000,
        lastError: 'refused',
        contentRevision: 1,
      },
      runs: [
        { startedAtMs: NOON_MS - 120_000, quoteSessions: 2, quoteSymbols: 11, yahooRequests: 3 },
      ],
      nowMs: NOON_MS,
    },
  ]);
  const texts = fake.statements.map((statement) => statement.text);
  const firstStatusWrite = texts.findIndex((text) =>
    text.includes('insert into public.financials_source_status'),
  );
  const statusRead = texts.findIndex(
    (text) =>
      text.includes('from public.financials_source_status') && !text.includes('insert into'),
  );
  assert.ok(statusRead >= 0 && statusRead < firstStatusWrite, 'restored before the first write');
  // One status write beside every heartbeat: the quote client's row and a disabled Yahoo row.
  const statusWrites = fake.statements.filter((statement) =>
    statement.text.includes('insert into public.financials_source_status'),
  );
  assert.equal(statusWrites.length, fake.heartbeats.length);
  const [sources, states, reasons, pausedOffsets] = statusWrites[0].params as unknown[][];
  assert.deepEqual(sources, ['tradingview-quote', 'yahoo-dividends']);
  assert.deepEqual(states, ['enabled', 'disabled']);
  assert.deepEqual(reasons, [null, null]);
  assert.deepEqual(pausedOffsets, [null, null]);
  assert.deepEqual(statusWrites[0].params[8], [TRADINGVIEW_QUOTE_CONTENT_REVISION, 1]);

  // The quote trigger runs after the other three, every 10 minutes, while the gate is open.
  const triggerAt = (fragment: string) => texts.findIndex((text) => text.includes(fragment));
  const quoteTrigger = 'now() - make_interval(secs => $1::double precision) < s.last_viewed_at';
  assert.ok(triggerAt("'-infinity', now(), 3") < triggerAt(quoteTrigger));
  assert.equal(fake.countStatements(quoteTrigger), 2, 'at 0 and 10 minutes');
  const trigger = fake.statements.find((statement) => statement.text.includes(quoteTrigger));
  assert.deepEqual(trigger?.params, [
    7 * 24 * 3_600,
    24 * 3_600,
    FINANCIALS_SCHEMA_VERSION,
    TRADINGVIEW_QUOTE_CONTENT_REVISION,
  ]);
});

test('a closed quote gate raises no viewed-stale quote request', async () => {
  const fake = createFakeDb({ sources: {} });
  const quote = createQuoteClientDouble();
  quote.client.available = false;
  await runOnFakeClock(
    NOON_MS,
    (clock) =>
      new FinancialsWorker(fake.db, OPTIONS, {
        sec: disabledSec(),
        quoteClient: quote.client,
        ...clock,
      }),
    () => fake.countStatements("'-infinity', now(), 3") >= 2,
  );
  assert.equal(fake.countStatements('< s.last_viewed_at'), 0);
});

test('a pass with 045 fetches the quote before SEC and records its counts on the run', async () => {
  let claims = 0;
  const fake = createFakeDb({
    claim: (minPriority) => (minPriority === 0 && claims++ === 0 ? [claimRow('AAPL', 0)] : []),
    sources: {
      stateRows: (symbols) =>
        symbols.map((symbol) => ({
          symbol,
          now_ms: NOON_MS,
          scan_status: 'ready',
          pays_dividends: false,
          has_quarterly_estimates: true,
          recent_ex_date_ms: null,
          latest_release_ms: null,
          quote_status: null,
          yahoo_status: null,
          quote_backing_off: false,
          yahoo_backing_off: false,
        })),
    },
  });
  const quote = createQuoteClientDouble();
  await runOnFakeClock(
    NOON_MS,
    (clock) =>
      new FinancialsWorker(fake.db, OPTIONS, {
        sec: disabledSec(),
        fetchHistory: async () => new Map(),
        quoteClient: quote.client,
        normalizeQuote: (ticker) => ({
          document: quoteDocumentFor(ticker),
          groups: quoteDocumentFor(ticker).groups,
        }),
        ...clock,
      }),
    () => fake.countStatements('set quote_sessions = $2') > 0,
  );
  assert.deepEqual(quote.sessions, [['NYSE:AAPL']]);
  const texts = fake.statements.map((statement) => statement.text);
  const at = (fragment: string) => texts.findIndex((text) => text.includes(fragment));
  // The quote document is written and the symbol's backoff cleared before the claim settles.
  const quoteWrite = fake.statements.findIndex(
    (statement) =>
      statement.text.includes('insert into public.financials_documents') &&
      statement.params[2] === 'tradingview-quote',
  );
  assert.ok(quoteWrite >= 0, 'the quote document was written');
  assert.equal(JSON.parse(String(fake.statements[quoteWrite].params[6])).ticker, 'NYSE:AAPL');
  assert.ok(quoteWrite < at('delete from public.financials_source_failures'));
  assert.ok(
    at('delete from public.financials_source_failures') <
      at('locked_until = null,\n            attempts = 0'),
  );
  const counts = fake.statements.find((statement) =>
    statement.text.includes('set quote_sessions = $2'),
  );
  assert.ok(at('finished_at = now()') < texts.indexOf(counts?.text ?? ''));
  assert.deepEqual(counts?.params.slice(1), [1, 1, 0]);
  // The claim completed on TradingView alone: no attempt counted for anything the quote did.
  assert.equal(fake.countStatements('attempts = failed.attempts'), 0);
});

test('an undefined-table error on a status write turns the sources off until the next probe', async () => {
  const errors: unknown[] = [];
  const originalError = console.error;
  const originalWarn = console.warn;
  console.error = (...args: unknown[]) => errors.push(args[0]);
  console.warn = (...args: unknown[]) => errors.push(args[0]);
  const fake = createFakeDb({
    sources: {
      statusWriteError: Object.assign(new Error('relation does not exist'), { code: '42P01' }),
    },
  });
  try {
    await runOnFakeClock(
      NOON_MS,
      (clock) => new FinancialsWorker(fake.db, OPTIONS, { sec: disabledSec(), ...clock }),
      () => fake.heartbeats.length >= 45,
    );
  } finally {
    console.error = originalError;
    console.warn = originalWarn;
  }
  // The first write failed: no status write again until the probe 10 minutes later holds.
  assert.equal(fake.statements.filter((statement) => isProbe(statement.text)).length, 2);
  const writes = fake.statements.filter((statement) =>
    statement.text.includes('insert into public.financials_source_status'),
  );
  assert.equal(writes.length, fake.heartbeats.length - 40 + 1);
  assert.ok(errors.some((line) => String(line).includes('source status write failed')));
});

// ---------------------------------------------------------------------------------------------
// A fund's sources (migration 046)
// ---------------------------------------------------------------------------------------------

const isFundProbe = (text: string): boolean =>
  text.includes("pg_get_constraintdef(oid) like '%''tradingview-fund-series''%'");
const FUND_TRIGGER = "s.view_kind = 'fund'";

const statusWriteSources = (fake: ReturnType<typeof createFakeDb>) =>
  fake.statements
    .filter((statement) => statement.text.includes('insert into public.financials_source_status'))
    .map((statement) => statement.params[0] as string[]);

test('without migration 046 the fund client is never restored, written or triggered', async () => {
  const logs: unknown[] = [];
  const originalLog = console.log;
  console.log = (...args: unknown[]) => {
    logs.push(args[0]);
  };
  const fake = createFakeDb({ sources: {} });
  const fund = createQuoteClientDouble('tradingview-fund');
  try {
    await runOnFakeClock(
      NOON_MS,
      (clock) =>
        new FinancialsWorker(fake.db, OPTIONS, {
          sec: { ...disabledSec(), enabled: true },
          quoteClient: createQuoteClientDouble().client,
          fundClient: fund.client,
          ...clock,
        }),
      () => fake.heartbeats.length >= 81,
    );
  } finally {
    console.log = originalLog;
  }
  // 045 holds after its first probe; 046 is probed again every 10 minutes.
  assert.equal(fake.statements.filter((statement) => isProbe(statement.text)).length, 1);
  assert.equal(fake.statements.filter((statement) => isFundProbe(statement.text)).length, 3);
  assert.equal(
    logs.filter((line) => String(line).includes('migration 046 is not applied')).length,
    3,
  );
  assert.deepEqual(fund.restores, []);
  for (const sources of statusWriteSources(fake)) {
    assert.deepEqual(sources, ['tradingview-quote', 'yahoo-dividends'], 'the 045 check refuses a fund row');
  }
  assert.equal(fake.countStatements(FUND_TRIGGER), 0);
});

test('with 046 the fund client is restored from its own row and runs, then written at every beat', async () => {
  const fake = createFakeDb({
    sources: {
      statusRows: [
        {
          source: 'tradingview-fund',
          state: 'paused',
          reason: 'refused',
          failures: 1,
          last_error: 'refused',
          content_revision: 1,
          paused_offset_ms: 300_000,
          success_offset_ms: null,
          failure_offset_ms: -60_000,
        },
      ],
    },
    fund: {
      runRows: [
        {
          started_offset_ms: -120_000,
          fund_sessions: 1,
          fund_symbols: 9,
          fund_series_sessions: 0,
          fund_series_symbols: 0,
        },
      ],
    },
  });
  const quote = createQuoteClientDouble();
  const fund = createQuoteClientDouble('tradingview-fund');
  await runOnFakeClock(
    NOON_MS,
    (clock) =>
      new FinancialsWorker(fake.db, OPTIONS, {
        sec: { ...disabledSec(), enabled: true },
        quoteClient: quote.client,
        fundClient: fund.client,
        ...clock,
      }),
    () => fake.heartbeats.length >= 41,
  );
  assert.equal(fake.statements.filter((statement) => isFundProbe(statement.text)).length, 1);
  assert.deepEqual(fund.restores, [
    {
      status: {
        source: 'tradingview-fund',
        state: 'paused',
        reason: 'refused',
        pausedUntil: NOON_MS + 300_000,
        failures: 1,
        lastSuccessAt: null,
        lastFailureAt: NOON_MS - 60_000,
        lastError: 'refused',
        contentRevision: 1,
      },
      runs: [
        {
          startedAtMs: NOON_MS - 120_000,
          quoteSessions: 0,
          quoteSymbols: 0,
          yahooRequests: 0,
          fundSessions: 1,
          fundSymbols: 9,
          fundSeriesSessions: 0,
          fundSeriesSymbols: 0,
        },
      ],
      nowMs: NOON_MS,
    },
  ]);
  // The quote client never takes the fund row.
  assert.equal(quote.restores[0].status, null);
  const writes = statusWriteSources(fake);
  assert.equal(writes.length, fake.heartbeats.length);
  for (const sources of writes) {
    assert.deepEqual(sources, [
      'tradingview-quote',
      'yahoo-dividends',
      'tradingview-fund',
      'tradingview-fund-series',
    ]);
  }
  // The fund trigger runs every 10 minutes while the fund gate is open; the series gate is shut.
  assert.equal(fake.countStatements(FUND_TRIGGER), 2, 'at 0 and 10 minutes');
  const trigger = fake.statements.find((statement) => statement.text.includes(FUND_TRIGGER));
  assert.deepEqual(trigger?.params, [
    7 * 24 * 3_600,
    24 * 3_600,
    FINANCIALS_SCHEMA_VERSION,
    true,
    false,
    TRADINGVIEW_FUND_CONTENT_REVISION,
    TRADINGVIEW_FUND_SERIES_CONTENT_REVISION,
  ]);
});

test('a closed fund gate raises no viewed fund request', async () => {
  const fake = createFakeDb({ sources: {}, fund: {} });
  const fund = createQuoteClientDouble('tradingview-fund');
  fund.client.available = false;
  await runOnFakeClock(
    NOON_MS,
    (clock) =>
      new FinancialsWorker(fake.db, OPTIONS, { sec: disabledSec(), fundClient: fund.client, ...clock }),
    () => fake.countStatements("'-infinity', now(), 3") >= 2,
  );
  assert.equal(fake.countStatements(FUND_TRIGGER), 0);
});

test('a pass with 046 asks for the fund scan columns, runs the fund session and records its counts', async () => {
  let claims = 0;
  const historyColumns: unknown[] = [];
  const fake = createFakeDb({
    claim: (minPriority) =>
      minPriority === 0 && claims++ === 0 ? [{ ...claimRow('SPY', 0), view_kind: 'fund' }] : [],
    directoryRow: (symbol) => ({
      symbol,
      exchange: 'AMEX',
      instrument_type: 'fund',
      typespecs: ['etf'],
    }),
    sources: {
      stateRows: (symbols) =>
        symbols.map((symbol) => ({ symbol, now_ms: NOON_MS, scan_status: 'ready' })),
    },
    fund: {},
  });
  const quote = createQuoteClientDouble();
  const fund = createQuoteClientDouble('tradingview-fund');
  await runOnFakeClock(
    NOON_MS,
    (clock) =>
      new FinancialsWorker(fake.db, OPTIONS, {
        sec: disabledSec(),
        fetchHistory: async (_tickers, options) => {
          historyColumns.push(options?.columns);
          return new Map();
        },
        quoteClient: quote.client,
        fundClient: fund.client,
        normalizeFund: (ticker) =>
          normalizeTradingViewFund(ticker, { legal_structure: 'open-ended-fund', issuer: 'Example' }),
        ...clock,
      }),
    () => fake.countStatements('set fund_sessions = $2') > 0,
  );
  assert.deepEqual(historyColumns, [FUND_SCAN_COLUMNS], 'one request, the fund columns');
  assert.deepEqual(quote.sessions, [], 'a fund takes no company quote');
  assert.deepEqual(fund.sessions, [['AMEX:SPY']]);
  const written = fake.statements
    .filter((statement) => statement.text.includes('insert into public.financials_documents'))
    .map((statement) => [statement.params[2], statement.params[4]]);
  assert.deepEqual(written, [
    ['tradingview', 'ready'],
    ['tradingview-fund', 'ready'],
  ]);
  const scan = fake.statements.find(
    (statement) =>
      statement.text.includes('insert into public.financials_documents') &&
      statement.params[2] === 'tradingview',
  );
  assert.equal(JSON.parse(String(scan?.params[6])).kind, 'fund-scan');
  const counts = fake.statements.find((statement) =>
    statement.text.includes('set fund_sessions = $2'),
  );
  assert.deepEqual(counts?.params.slice(1), [1, 1, 0, 0]);
  // Nothing went to the company quote counts.
  assert.equal(fake.countStatements('set quote_sessions = $2'), 0);
});

test('a mixed batch sends the funds\' scan 5 s after the companies\', and not at all after a failed one', async () => {
  const run = async (companiesFail: boolean) => {
    let claims = 0;
    const requests: Array<{ atMs: number; fund: boolean }> = [];
    const fake = createFakeDb({
      claim: (minPriority) =>
        minPriority === 0 && claims++ === 0
          ? [claimRow('AAPL', 0), { ...claimRow('SPY', 0), view_kind: 'fund' }]
          : [],
      directoryRow: (symbol) =>
        symbol === 'SPY'
          ? { symbol, exchange: 'AMEX', instrument_type: 'fund', typespecs: ['etf'] }
          : { symbol, exchange: 'NASDAQ', instrument_type: 'stock', typespecs: ['common'] },
    });
    await runOnFakeClock(
      NOON_MS,
      (clock) =>
        new FinancialsWorker(fake.db, OPTIONS, {
          sec: disabledSec(),
          fetchHistory: async (_tickers, options) => {
            const fund = options?.columns === FUND_SCAN_COLUMNS;
            requests.push({ atMs: clock.now(), fund });
            if (!fund && companiesFail) {
              throw new TradingViewRequestError('HTTP 429', 429, null);
            }
            return new Map();
          },
          ...clock,
        }),
      () => fake.countStatements('finished_at = now()') > 0,
    );
    return { requests, fake };
  };

  const spaced = await run(false);
  assert.deepEqual(
    spaced.requests.map((request) => request.fund),
    [false, true],
  );
  assert.ok(
    spaced.requests[1].atMs - spaced.requests[0].atMs >= 5_000,
    `${spaced.requests[1].atMs - spaced.requests[0].atMs} ms apart`,
  );

  // A 429 on the companies' request pauses TradingView: the fund waits out the same pause.
  const paused = await run(true);
  assert.deepEqual(
    paused.requests.map((request) => request.fund),
    [false],
  );
  const postponed = paused.fake.statements.find((statement) =>
    statement.text.includes(
      'next_attempt_at = now() + make_interval(secs => $2::double precision)',
    ),
  );
  assert.deepEqual(postponed?.params, [['AAPL', 'SPY'], TRADINGVIEW_FAILURE_PAUSE_MS / 1_000]);
});

test('a failed funds\' scan postpones the fund only: the companies\' quote step still runs', async () => {
  let claims = 0;
  const fake = createFakeDb({
    claim: (minPriority) =>
      minPriority === 0 && claims++ === 0
        ? [claimRow('AAPL', 0), { ...claimRow('SPY', 0), view_kind: 'fund' }]
        : [],
    directoryRow: (symbol) =>
      symbol === 'SPY'
        ? { symbol, exchange: 'AMEX', instrument_type: 'fund', typespecs: ['etf'] }
        : { symbol, exchange: 'NASDAQ', instrument_type: 'stock', typespecs: ['common'] },
    sources: {
      stateRows: (symbols) =>
        symbols.map((symbol) => ({ symbol, now_ms: NOON_MS, scan_status: 'ready' })),
    },
    fund: {},
  });
  const quote = createQuoteClientDouble();
  const fund = createQuoteClientDouble('tradingview-fund');
  await runOnFakeClock(
    NOON_MS,
    (clock) =>
      new FinancialsWorker(fake.db, OPTIONS, {
        sec: disabledSec(),
        fetchHistory: async (_tickers, options) => {
          if (options?.columns === FUND_SCAN_COLUMNS) {
            throw new TradingViewRequestError('HTTP 429', 429, null);
          }
          return new Map();
        },
        quoteClient: quote.client,
        fundClient: fund.client,
        normalizeQuote: (ticker) => ({
          document: quoteDocumentFor(ticker),
          groups: quoteDocumentFor(ticker).groups,
        }),
        ...clock,
      }),
    () => fake.countStatements('finished_at = now()') > 0,
  );
  assert.deepEqual(quote.sessions, [['NASDAQ:AAPL']], 'the done company takes its quote');
  assert.deepEqual(fund.sessions, [], 'the postponed fund opens no socket');
  const postponed = fake.statements.find((statement) =>
    statement.text.includes(
      'next_attempt_at = now() + make_interval(secs => $2::double precision)',
    ),
  );
  assert.deepEqual(postponed?.params, [['SPY'], TRADINGVIEW_FAILURE_PAUSE_MS / 1_000]);
  const completed = fake.statements.find((statement) =>
    statement.text.includes('locked_until = null,\n            attempts = 0'),
  );
  assert.deepEqual(completed?.params[0], ['AAPL']);
});

test('SCANNER_FINANCIALS_QUOTE_ENABLED and _YAHOO_ENABLED are on unless exactly 0', async () => {
  const names = ['SCANNER_FINANCIALS_QUOTE_ENABLED', 'SCANNER_FINANCIALS_YAHOO_ENABLED'] as const;
  const originals = names.map((name) => process.env[name]);
  try {
    const cases: Array<[string | undefined, boolean]> = [
      [undefined, true],
      ['', true],
      ['1', true],
      ['0', false],
      [' 0 ', false],
      ['false', true],
    ];
    for (const [index, [value, expected]] of cases.entries()) {
      for (const name of names) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      }
      const { config } = (await import(`../src/config.ts?financials-sources=${index}`)) as {
        config: { financialsQuoteEnabled: boolean; financialsYahooEnabled: boolean };
      };
      assert.equal(config.financialsQuoteEnabled, expected, JSON.stringify(value));
      assert.equal(config.financialsYahooEnabled, expected, JSON.stringify(value));
    }
  } finally {
    names.forEach((name, index) => {
      const original = originals[index];
      if (original === undefined) delete process.env[name];
      else process.env[name] = original;
    });
  }
});

// ---------------------------------------------------------------------------------------------
// createFinancialsWorker with the real quote and Yahoo clients (stubbed socket and fetch)
// ---------------------------------------------------------------------------------------------

/** A captured quote session: its greeting, its session id and each ticker's answer frames. */
interface QuoteCapture {
  sessionId: string;
  greeting: string;
  framesByTicker: Map<string, string[]>;
}

const readQuoteCapture = (file: string): QuoteCapture => {
  const capture = JSON.parse(
    readFileSync(new URL(`./fixtures/financials/${file}`, import.meta.url), 'utf8'),
  ) as { timeline: { dir: 'in' | 'out'; text: string }[] };
  const readPayloads = (dir: 'in' | 'out'): string[] =>
    capture.timeline
      .filter((entry) => entry.dir === dir)
      .flatMap((entry) => decodeQuoteFrames(entry.text).frames);
  const sessionId = (JSON.parse(readPayloads('out')[1]) as { p: [string] }).p[0];
  const [greeting, ...answers] = readPayloads('in');
  const framesByTicker = new Map<string, string[]>();
  for (const payload of answers) {
    const message = JSON.parse(payload) as { p: [string, { n: string } | string] };
    const ticker = typeof message.p[1] === 'string' ? message.p[1] : message.p[1].n;
    framesByTicker.set(ticker, [...(framesByTicker.get(ticker) ?? []), payload]);
  }
  return { sessionId, greeting, framesByTicker };
};

/** The live quote session of 2026-10-11 (`provenance` in the file). */
const companyCapture = readQuoteCapture('tradingview-quote-frames.json');
/** The live fund session of 2026-10-31, content revision 2 (`provenance` in the file). */
const fundCapture = readQuoteCapture('tradingview-fund-frames-revision-2.json');

/**
 * TradingView as captured: each socket opens, greets, and answers every added ticker with the
 * frames sent for it, under the asking session's id; a ticker the capture lacks is
 * `no_such_symbol`. Records each socket's headers, the tickers it was asked, and when it opened.
 */
const createCapturedQuoteSockets = (now: () => number, capture: QuoteCapture = companyCapture) => {
  const sockets: Array<{
    atMs: number;
    headers: Readonly<Record<string, string>>;
    asked: string[];
  }> = [];
  const factory: QuoteSocketFactory = (_url, headers) => {
    const listeners = new Map<string, Array<(event: QuoteSocketEvent) => void>>();
    const emit = (type: string, event: QuoteSocketEvent = {}): void => {
      for (const listener of listeners.get(type) ?? []) listener(event);
    };
    const socket = { atMs: now(), headers, asked: [] as string[] };
    sockets.push(socket);
    setImmediate(() => {
      emit('open');
      emit('message', { data: encodeQuoteFrame(capture.greeting) });
    });
    return {
      addEventListener: (type, listener) => {
        listeners.set(type, [...(listeners.get(type) ?? []), listener]);
      },
      close: () => {},
      send: (data) => {
        for (const payload of decodeQuoteFrames(data).frames) {
          if (payload.startsWith('~h~')) continue;
          const message = JSON.parse(payload) as { m: string; p: string[] };
          if (message.m !== 'quote_add_symbols') continue;
          const [sessionId, ...tickers] = message.p;
          socket.asked.push(...tickers);
          const frames = tickers.flatMap(
            (ticker) =>
              capture.framesByTicker
                .get(ticker)
                ?.map((frame) => frame.replaceAll(capture.sessionId, sessionId)) ?? [
                JSON.stringify({
                  m: 'qsd',
                  p: [sessionId, { n: ticker, s: 'error', errmsg: 'no_such_symbol', v: {} }],
                }),
              ],
          );
          setImmediate(() => emit('message', { data: frames.map(encodeQuoteFrame).join('') }));
        }
      },
    };
  };
  return { factory, sockets };
};

const yahooAppleBody = (
  JSON.parse(
    readFileSync(
      new URL('./fixtures/financials/yahoo-dividends-aapl.json', import.meta.url),
      'utf8',
    ),
  ) as { body: unknown }
).body;

/** A stubbed Yahoo: every symbol answers AAPL's captured chart. Records each URL. */
const createYahooFetchStub = () => {
  const urls: string[] = [];
  const fetchStub = (async (input: string | URL | Request) => {
    urls.push(String(input));
    return new Response(JSON.stringify(yahooAppleBody), {
      headers: { 'content-type': 'application/json' },
    });
  }) as typeof fetch;
  return { fetch: fetchStub, urls };
};

const symbolDescriptionCapture = JSON.parse(
  readFileSync(
    new URL('./fixtures/financials/tradingview-symbol-descriptions.json', import.meta.url),
    'utf8',
  ),
) as { answers: { ticker: string; status: number; body: unknown }[] };

/** TradingView's symbol description as captured; a ticker the capture lacks is a 404. */
const createSymbolDescriptionFetchStub = () => {
  const tickers: string[] = [];
  const fetchStub = (async (input: string | URL | Request) => {
    const ticker = new URL(String(input)).searchParams.get('symbol') ?? '';
    tickers.push(ticker);
    const answer = symbolDescriptionCapture.answers.find((entry) => entry.ticker === ticker);
    return new Response(JSON.stringify(answer?.body ?? { code: 'not_found' }), {
      status: answer?.status ?? 404,
      headers: { 'content-type': 'application/json' },
    });
  }) as typeof fetch;
  return { fetch: fetchStub, tickers };
};

const workerSettings = (
  overrides: Partial<FinancialsWorkerSettings> = {},
): FinancialsWorkerSettings => ({
  ...OPTIONS,
  enabled: true,
  // No User-Agent: SEC stays disabled, so nothing reaches it.
  secUserAgent: undefined,
  secSpacingMs: 400,
  secTimeoutMs: 20_000,
  quoteEnabled: true,
  yahooEnabled: true,
  ...overrides,
});

/** Runs `body` with console.warn and console.error collected instead of printed. */
const collectingWarnings = async (body: () => Promise<unknown>): Promise<string[]> => {
  const lines: string[] = [];
  const originalWarn = console.warn;
  const originalError = console.error;
  console.warn = (...args: unknown[]) => lines.push(String(args[0]));
  console.error = (...args: unknown[]) => lines.push(String(args[0]));
  try {
    await body();
    return lines;
  } finally {
    console.warn = originalWarn;
    console.error = originalError;
  }
};

/** A payer the scan document covers, with no quote or Yahoo document yet. */
const payerStateRow = (symbol: string) => ({
  symbol,
  now_ms: NOON_MS,
  scan_status: 'ready',
  pays_dividends: true,
  has_quarterly_estimates: true,
  recent_ex_date_ms: Date.UTC(2026, 7, 10, 11, 59),
  latest_release_ms: null,
  quote_status: null,
  yahoo_status: null,
  quote_backing_off: false,
  yahoo_backing_off: false,
});

const statusWrites = (fake: ReturnType<typeof createFakeDb>) =>
  fake.statements.filter((statement) =>
    statement.text.includes('insert into public.financials_source_status'),
  );

test('createFinancialsWorker builds both clients, disabled when switched off or without a WebSocket', async () => {
  const cases: Array<{
    settings: Partial<FinancialsWorkerSettings>;
    quoteSocketFactory: QuoteSocketFactory | null;
    states: string[];
    webSocketWarnings: number;
  }> = [
    {
      settings: { quoteEnabled: false, yahooEnabled: false },
      quoteSocketFactory: () => assert.fail('a switched-off quote client opened a socket'),
      states: ['disabled', 'disabled'],
      webSocketWarnings: 0,
    },
    {
      settings: { quoteEnabled: true, yahooEnabled: true },
      quoteSocketFactory: null,
      states: ['disabled', 'enabled'],
      webSocketWarnings: 1,
    },
  ];
  for (const { settings, quoteSocketFactory, states, webSocketWarnings } of cases) {
    const fake = createFakeDb({ sources: {} });
    const lines = await collectingWarnings(() =>
      runOnFakeClock(
        NOON_MS,
        (clock) => {
          const worker = createFinancialsWorker(fake.db, workerSettings(settings), {
            fetchHistory: async () => new Map(),
            quoteSocketFactory,
            yahooFetch: (async () => assert.fail('Yahoo was asked')) as typeof fetch,
            symbolDescriptionFetch: (async () =>
              assert.fail('a symbol description was asked')) as typeof fetch,
            ...clock,
          });
          assert.ok(worker instanceof FinancialsWorker);
          return worker;
        },
        () => fake.heartbeats.length >= 2,
      ),
    );
    const written = statusWrites(fake);
    assert.ok(written.length >= 2);
    for (const statement of written) {
      assert.deepEqual(statement.params[0], ['tradingview-quote', 'yahoo-dividends']);
      assert.deepEqual(statement.params[1], states);
    }
    assert.equal(
      lines.filter((line) => line.includes('no global WebSocket')).length,
      webSocketWarnings,
    );
  }
});

test('a pass of createFinancialsWorker opens one socket for the batch and asks Yahoo for the uncovered payer', async () => {
  let claims = 0;
  let fake: ReturnType<typeof createFakeDb>;
  /** The quote document this pass wrote for `symbol`, as the state read would find it. */
  const writtenQuote = (symbol: string) => {
    const write = fake.statements.find(
      (statement) =>
        statement.text.includes('insert into public.financials_documents') &&
        statement.params[1] === symbol &&
        statement.params[2] === 'tradingview-quote',
    );
    if (write === undefined) return null;
    const document =
      write.params[6] === null
        ? null
        : (JSON.parse(String(write.params[6])) as TradingViewQuoteDocument);
    return {
      quote_status: write.params[4],
      quote_checked_at: new Date(NOON_MS),
      quote_stale: false,
      content_revision: document === null ? null : document.contentRevision,
      dividends_group: document?.groups.dividends ?? null,
      newest_ex_date: document?.dividends.at(-1)?.exDate ?? null,
      quote_groups: document?.groups ?? null,
    };
  };
  fake = createFakeDb({
    claim: (minPriority) =>
      minPriority === 0 && claims++ === 0 ? [claimRow('KO', 0), claimRow('DAL', 0)] : [],
    sources: {
      stateRows: (symbols) =>
        symbols.map((symbol) => ({ ...payerStateRow(symbol), ...writtenQuote(symbol) })),
    },
  });
  const yahoo = createYahooFetchStub();
  const symbolDescriptions = createSymbolDescriptionFetchStub();
  let sockets: ReturnType<typeof createCapturedQuoteSockets>['sockets'] = [];
  await collectingWarnings(() =>
    runOnFakeClock(
      NOON_MS,
      (clock) => {
        const tradingView = createCapturedQuoteSockets(clock.now);
        sockets = tradingView.sockets;
        return createFinancialsWorker(fake.db, workerSettings(), {
          fetchHistory: async () => new Map(),
          quoteSocketFactory: tradingView.factory,
          yahooFetch: yahoo.fetch,
          symbolDescriptionFetch: symbolDescriptions.fetch,
          ...clock,
        })!;
      },
      () => fake.countStatements('set quote_sessions = $2') > 0,
    ),
  );
  // One socket, the Origin header, both tickers in one add.
  assert.deepEqual(
    sockets.map((socket) => ({ headers: socket.headers, asked: socket.asked })),
    [{ headers: { Origin: 'https://www.tradingview.com' }, asked: ['NYSE:KO', 'NYSE:DAL'] }],
  );
  // KO's real document; DAL, unknown to TradingView, settles as empty.
  const ko = writtenQuote('KO');
  assert.equal(ko?.quote_status, 'ready');
  assert.equal(ko?.dividends_group, 'ok');
  assert.equal(ko?.newest_ex_date, '2026-09-15');
  assert.equal(writtenQuote('DAL')?.quote_status, 'empty');
  // One symbol description call, for the one document written. The 2026-10-11 capture has no
  // profile fields, so KO's About and its status come from that call alone.
  assert.deepEqual(symbolDescriptions.tickers, ['NYSE:KO']);
  const koWrite = fake.statements.find(
    (statement) =>
      statement.text.includes('insert into public.financials_documents') &&
      statement.params[1] === 'KO' &&
      statement.params[2] === 'tradingview-quote',
  );
  const koProfile = (JSON.parse(String(koWrite?.params[6])) as TradingViewQuoteDocument).profile;
  assert.equal(koProfile?.status, 'ok');
  assert.equal(koProfile?.about?.length, 793);
  assert.equal(koProfile?.aboutSource, 'symbol-description');
  // KO's payouts are covered by the serving quote; only DAL goes to Yahoo, over the 8-year window.
  assert.equal(yahoo.urls.length, 1);
  const url = new URL(yahoo.urls[0]);
  assert.equal(`${url.origin}${url.pathname}`, `${YAHOO_CHART_BASE}/DAL`);
  assert.equal(url.searchParams.get('period1'), String(Date.UTC(2018, 0, 1) / 1_000));
  assert.equal(url.searchParams.get('interval'), '1d');
  const yahooWrite = fake.statements.find(
    (statement) =>
      statement.text.includes('insert into public.financials_documents') &&
      statement.params[2] === 'yahoo-dividends',
  );
  assert.equal(yahooWrite?.params[1], 'DAL');
  assert.equal(JSON.parse(String(yahooWrite?.params[6])).yahooSymbol, 'DAL');
  // The run row: one socket, two tickers, one Yahoo request.
  const counts = fake.statements.find((statement) =>
    statement.text.includes('set quote_sessions = $2'),
  );
  assert.deepEqual(counts?.params.slice(1), [1, 2, 1]);
  assert.deepEqual(statusWrites(fake).at(-1)?.params[1], ['enabled', 'enabled']);
  // Nothing the sources did touched the claim.
  assert.equal(fake.countStatements('attempts = failed.attempts'), 0);
});

test('a new leader with the real clients keeps the stored quote pause and the seeded Yahoo hour', async () => {
  const fake = createFakeDb({
    claim: (minPriority) => (minPriority === 0 ? [claimRow('KO', 0)] : []),
    sources: {
      statusRows: [
        {
          source: 'tradingview-quote',
          state: 'paused',
          reason: 'refused',
          failures: 2,
          last_error: 'the socket failed before it opened',
          content_revision: 1,
          paused_offset_ms: 600_000,
          success_offset_ms: -3_600_000,
          failure_offset_ms: -60_000,
        },
        {
          source: 'yahoo-dividends',
          state: 'enabled',
          reason: null,
          failures: 0,
          last_error: null,
          content_revision: 1,
          paused_offset_ms: null,
          success_offset_ms: -600_000,
          failure_offset_ms: null,
        },
      ],
      // The previous leader spent Yahoo's hour two minutes ago.
      runRows: [
        { started_offset_ms: -120_000, quote_sessions: 0, quote_symbols: 0, yahoo_requests: 60 },
      ],
      stateRows: (symbols) => symbols.map(payerStateRow),
    },
  });
  const yahoo = createYahooFetchStub();
  let sockets: ReturnType<typeof createCapturedQuoteSockets>['sockets'] = [];
  await collectingWarnings(() =>
    runOnFakeClock(
      NOON_MS,
      (clock) => {
        const tradingView = createCapturedQuoteSockets(clock.now);
        sockets = tradingView.sockets;
        return createFinancialsWorker(fake.db, workerSettings(), {
          fetchHistory: async () => new Map(),
          quoteSocketFactory: tradingView.factory,
          yahooFetch: yahoo.fetch,
          symbolDescriptionFetch: createSymbolDescriptionFetchStub().fetch,
          ...clock,
        })!;
      },
      () => sockets.length > 0,
    ),
  );
  // The first status write already carries both pauses.
  const [first] = statusWrites(fake);
  assert.deepEqual(first.params[1], ['paused', 'paused']);
  assert.deepEqual(first.params[2], ['refused', 'budget']);
  assert.deepEqual(first.params[3], [600_000, 3_600_000 - 120_000]);
  assert.deepEqual(first.params[4], [2, 0]);
  assert.deepEqual(first.params[5], [-3_600_000, -600_000]);
  // KO was claimed every 5 s throughout; the socket opened only once the stored pause ended.
  assert.equal(sockets.length, 1);
  assert.ok(
    sockets[0].atMs >= NOON_MS + 600_000 && sockets[0].atMs <= NOON_MS + 610_000,
    `${(sockets[0].atMs - NOON_MS) / 1_000} s`,
  );
  assert.ok(fake.countStatements('for update skip locked') > 100);
  // Yahoo's hour is still spent: no request.
  assert.deepEqual(yahoo.urls, []);
});

test('the sources coming back after a missing-table error never refill the hour twice', async () => {
  const fake = createFakeDb({
    sources: {
      // The previous leader's last hour: 31 sessions and 31 Yahoo requests.
      runRows: [
        { started_offset_ms: -120_000, quote_sessions: 31, quote_symbols: 31, yahoo_requests: 31 },
      ],
      statusWriteError: Object.assign(new Error('relation does not exist'), { code: '42P01' }),
    },
  });
  await collectingWarnings(() =>
    runOnFakeClock(
      NOON_MS,
      (clock) =>
        createFinancialsWorker(fake.db, workerSettings(), {
          fetchHistory: async () => new Map(),
          quoteSocketFactory: () => assert.fail('nothing was due'),
          yahooFetch: (async () => assert.fail('nothing was due')) as typeof fetch,
          symbolDescriptionFetch: (async () => assert.fail('nothing was due')) as typeof fetch,
          ...clock,
        })!,
      () => statusWrites(fake).length >= 3,
    ),
  );
  // The probe ran again after the error and holds; the runs were read once, so 31 stay 31.
  assert.equal(fake.statements.filter((statement) => isProbe(statement.text)).length, 2);
  assert.equal(
    fake.countStatements('quote_symbols, yahoo_requests\n       from public.financials_runs'),
    1,
  );
  assert.deepEqual(statusWrites(fake).at(-1)?.params[1], ['enabled', 'enabled']);
});

test('createFinancialsWorker gives the fund step its logo lookup while the fund switch is on', async () => {
  for (const fundEnabled of [true, false]) {
    let claims = 0;
    const fake = createFakeDb({
      claim: (minPriority) =>
        minPriority === 0 && claims++ === 0 ? [{ ...claimRow('SPY', 0), view_kind: 'fund' }] : [],
      directoryRow: (symbol) => ({
        symbol,
        exchange: 'AMEX',
        instrument_type: 'fund',
        typespecs: ['etf'],
      }),
      sources: {
        stateRows: (symbols) =>
          symbols.map((symbol) => ({ symbol, now_ms: NOON_MS, scan_status: 'ready' })),
      },
      fund: {},
    });
    const fundWrite = () =>
      fake.statements.find(
        (statement) =>
          statement.text.includes('insert into public.financials_documents') &&
          statement.params[2] === 'tradingview-fund',
      );
    // The global scanner as it answers: every asked listing with a logo id.
    const logoRequests: Array<{ url: string; method: string | undefined; tickers: string[] }> = [];
    const symbolLogoFetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const { symbols } = JSON.parse(String(init?.body)) as { symbols: { tickers: string[] } };
      logoRequests.push({ url: String(input), method: init?.method, tickers: symbols.tickers });
      const data = symbols.tickers.map((ticker) => ({
        s: ticker,
        d: [ticker.toLowerCase().replace(/[^a-z0-9]+/g, '-')],
      }));
      return new Response(JSON.stringify({ totalCount: data.length, data }), {
        headers: { 'content-type': 'application/json' },
      });
    }) as typeof fetch;
    await collectingWarnings(() =>
      runOnFakeClock(
        NOON_MS,
        (clock) =>
          createFinancialsWorker(
            fake.db,
            workerSettings({ quoteEnabled: false, yahooEnabled: false, fundEnabled }),
            {
              fetchHistory: async () => new Map(),
              quoteSocketFactory: createCapturedQuoteSockets(clock.now, fundCapture).factory,
              symbolDescriptionFetch: createSymbolDescriptionFetchStub().fetch,
              symbolLogoFetch,
              ...clock,
            },
          )!,
        // On, the fund document's write; off, the pass's end.
        () =>
          fundEnabled ? fundWrite() !== undefined : fake.countStatements('finished_at = now()') > 0,
      ),
    );
    if (!fundEnabled) {
      assert.deepEqual(logoRequests, [], 'no logo lookup without the fund switch');
      assert.equal(fundWrite(), undefined);
      continue;
    }
    // One POST to the global scanner: every holding, then the issuer; nothing left to ask again.
    assert.deepEqual(
      logoRequests.map(({ url, method }) => [url, method]),
      [[TRADINGVIEW_GLOBAL_SCAN_URL, 'POST']],
    );
    assert.equal(logoRequests[0].tickers.at(-1), 'NYSE:STT');
    const document = JSON.parse(String(fundWrite()?.params[6])) as TradingViewFundDocument;
    assert.equal(document.info.issuerStockSymbol, 'NYSE:STT');
    assert.equal(document.info.issuerLogoId, 'nyse-stt');
    assert.equal(document.holdings.rows.length, 12);
    assert.deepEqual(
      document.holdings.logoIds,
      document.holdings.rows.map(([symbol]) =>
        symbol === null ? null : symbol.toLowerCase().replace(/[^a-z0-9]+/g, '-'),
      ),
    );
  }
});
