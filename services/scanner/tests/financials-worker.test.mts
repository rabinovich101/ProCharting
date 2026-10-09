import assert from 'node:assert/strict';
import { test } from 'node:test';

import { FINANCIALS_SCHEMA_VERSION } from '../../../packages/scanner-core/src/financials/document.ts';
import {
  TRADINGVIEW_FAILURE_PAUSE_MS,
  type FinancialsSecClient,
} from '../src/financials-refresh.ts';
import { createFinancialsWorker, FinancialsWorker } from '../src/financials-worker.ts';
import { TradingViewRequestError } from '../src/tradingview.ts';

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
});

interface FakeDbOptions {
  /** Rows for a claim of priorities `[min, max]`; called once per claim query. */
  claim?: (minPriority: number, maxPriority: number) => Record<string, unknown>[];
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
          { symbol: params[0], exchange: 'NYSE', instrument_type: 'stock', typespecs: ['common'] },
        ],
        rowCount: 1,
      };
    }
    if (text.includes('insert into public.financials_runs')) {
      return { rows: [{ id: statements.length, started_at: new Date(NOON_MS) }], rowCount: 1 };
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
