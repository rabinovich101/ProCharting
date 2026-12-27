import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { test } from 'node:test';
import { config } from '../src/config.ts';
import { endsHistoryPriority } from '../src/db.ts';
import type { AuditJob, AuditOutcome, WorkerState } from '../src/types.ts';
import { auditDelayMs, carryMarkableFirstTime, QualityWorker } from '../src/worker.ts';

const outcome = (
  status: AuditOutcome['status'],
  nextCursor: number | null,
  reason?: string,
): Pick<AuditOutcome, 'status' | 'nextCursor' | 'details'> => ({
  status,
  nextCursor,
  details: reason ? { reason } : {},
});

test('a history walk keeps its priority until it passes below its stored history', () => {
  const history = { mode: 'history' as const };
  // Step 1 of a restarted walk repairs the newest window; the walk continues prioritized.
  assert.equal(endsHistoryPriority(history, outcome('repaired', 1_700_000_000_000)), false);
  assert.equal(endsHistoryPriority(history, outcome('healthy', 1_700_000_000_000)), false);
  // Step 2 of a young listing: empty at the provider and in storage, the marker's step.
  assert.equal(
    endsHistoryPriority(history, outcome('healthy', 1_600_000_000_000, 'verified-empty-history')),
    true,
  );
  // The cycle ended at the provider's retention start or epoch.
  assert.equal(endsHistoryPriority(history, outcome('healthy', null)), true);
  assert.equal(endsHistoryPriority(history, outcome('repaired', null)), true);
  // A failed first window keeps its null cursor and its priority: it has verified nothing.
  assert.equal(endsHistoryPriority(history, outcome('unavailable', null, 'provider-error')), false);
  assert.equal(endsHistoryPriority(history, outcome('unresolved', null)), false);
  // A window holding only a priceless placeholder is below the stored history too.
  assert.equal(
    endsHistoryPriority(history, outcome('healthy', 1_600_000_000_000, 'provider-invalid-only')),
    true,
  );
  // Tail priority belongs to the live and census lanes.
  assert.equal(endsHistoryPriority({ mode: 'tail' }, outcome('healthy', null)), false);
});

test('backoff retries one window; a step that moved the cursor continues at once', () => {
  const settings = { pollMs: 1_000, recheckMs: 900_000, historyRecheckMs: 86_400_000 };
  const history = { mode: 'history' as const, cursor: 5_000, attempts: 2 } as AuditJob;
  const failure = (nextCursor: number | null): AuditOutcome => ({
    status: 'unavailable',
    checked: 0,
    missing: 0,
    changed: 0,
    remaining: 0,
    nextCursor,
    details: { reason: 'provider-empty-for-stored-history' },
  });
  // Stepped past a window the provider could not verify: the next window is due at once.
  assert.equal(auditDelayMs(history, failure(4_000), settings), 1_000);
  // Still on the same window: the ordinary backoff.
  assert.equal(auditDelayMs(history, failure(5_000), settings), 120_000);
});

test('a retry of the same window keeps the candle the window above vouched for', () => {
  const history = { mode: 'history' as const, cursor: 5_000, markableFirstTime: 6_000 } as AuditJob;
  const outcome = (nextCursor: number | null, details: Record<string, unknown> = {}): AuditOutcome => ({
    status: 'unavailable',
    checked: 0,
    missing: 0,
    changed: 0,
    remaining: 0,
    nextCursor,
    details,
  });
  const retried = outcome(5_000, { reason: 'provider-error' });
  carryMarkableFirstTime(history, retried);
  assert.equal(retried.details.markableFirstTime, 6_000);
  // A step that moved on records what its own window vouches for.
  const moved = outcome(4_000, { markableFirstTime: null });
  carryMarkableFirstTime(history, moved);
  assert.equal(moved.details.markableFirstTime, null);
  const tail = outcome(null);
  carryMarkableFirstTime({ ...history, mode: 'tail', cursor: null }, tail);
  assert.equal('markableFirstTime' in tail.details, false);
});

test('the history turn claims prioritized walks first, then the ordinary queue, then the tail', async () => {
  const claims: Array<{ mode: string; prioritizedOnly: boolean }> = [];
  const db = {
    async query(sql: string, params: unknown[] = []) {
      if (sql.includes('with due as')) {
        claims.push({ mode: String(params[0]), prioritizedOnly: params[4] === true });
        return { rows: [], rowCount: 0 };
      }
      // Every maintenance lease is refused, so only the candle loop runs.
      if (sql.includes('insert into public.data_quality_leases')) return { rows: [], rowCount: 0 };
      if (sql.includes('update public.data_quality_issues')) return { rows: [], rowCount: 0 };
      throw new Error(`Unexpected worker query: ${sql}`);
    },
  };
  const state: WorkerState = {
    startedAt: Date.now(),
    lastProgressAt: Date.now(),
    lastScannerAuditAt: null,
    completed: 0,
    failed: 0,
    stopping: false,
  };
  const worker = new QualityWorker(
    db as never,
    { ...config, pollMs: 1, quoteAuditEnabled: false },
    state,
  );
  worker.start();
  try {
    const deadline = Date.now() + 2_000;
    while (claims.length < 10) {
      assert.ok(Date.now() < deadline, 'the candle loop did not complete four turns');
      await delay(2);
    }
  } finally {
    await worker.stop();
  }
  assert.deepEqual(claims.slice(0, 10), [
    // Turns 0 and 1: charted and census-suspect tail series, then the ordinary tail.
    { mode: 'tail', prioritizedOnly: true },
    { mode: 'tail', prioritizedOnly: false },
    { mode: 'history', prioritizedOnly: false },
    { mode: 'tail', prioritizedOnly: true },
    { mode: 'tail', prioritizedOnly: false },
    { mode: 'history', prioritizedOnly: false },
    // Turn 2: the ordinary tail rotation.
    { mode: 'tail', prioritizedOnly: false },
    { mode: 'history', prioritizedOnly: false },
    // Turn 3: new and restarted history walks, then the ordinary history queue.
    { mode: 'history', prioritizedOnly: true },
    { mode: 'history', prioritizedOnly: false },
  ]);
});

test('a healthy audit that kept a SIP bar leaves a log line, any other healthy one none', async (context) => {
  const logged: Record<string, unknown>[] = [];
  const write = process.stdout.write.bind(process.stdout);
  context.mock.method(process.stdout, 'write', (chunk: string) => {
    // The test runner reports over the same stream.
    if (!String(chunk).includes('"event":"candle_audit"')) return write(chunk);
    logged.push(JSON.parse(chunk));
    return true;
  });
  const due = ['FLD', 'KO'].map(
    (symbol): AuditJob => ({
      venue: 'stocks',
      symbol,
      interval: '1d',
      mode: 'history',
      cursor: null,
      attempts: 0,
      token: symbol,
    }),
  );
  const db = {
    async query(sql: string, params: unknown[] = []) {
      const rows = sql.includes('with due as') && params[0] === 'history' ? due.splice(0) : [];
      const isSaved = sql.includes('update public.data_quality_jobs set cursor');
      return { rows: isSaved ? [{}] : rows, rowCount: isSaved ? 1 : rows.length };
    },
  };
  const state: WorkerState = {
    startedAt: Date.now(),
    lastProgressAt: Date.now(),
    lastScannerAuditAt: null,
    completed: 0,
    failed: 0,
    stopping: false,
  };
  const worker = new QualityWorker(
    db as never,
    { ...config, pollMs: 1, quoteAuditEnabled: false },
    state,
    {
      candles: async (_db, { symbol }) => ({
        ...outcome('healthy', null),
        checked: 563,
        missing: 0,
        changed: 0,
        remaining: 0,
        details: symbol === 'FLD' ? { keptSipBars: 1 } : {},
      }),
      scanner: async () => ({ checked: 0, queued: 0, issues: [], complete: true }),
    },
  );
  worker.start();
  try {
    const deadline = Date.now() + 2_000;
    while (state.completed < 2) {
      assert.ok(Date.now() < deadline, 'the two audits did not complete');
      await delay(2);
    }
  } finally {
    await worker.stop();
  }
  assert.deepEqual(
    logged.map((line) => [line.level, line.series, line.status, line.keptSipBars]),
    [['info', 'stocks:FLD:1d:history', 'healthy', 1]],
  );
});
