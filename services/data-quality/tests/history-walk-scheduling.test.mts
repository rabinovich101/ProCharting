import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { test } from 'node:test';
import { config } from '../src/config.ts';
import { endsHistoryPriority } from '../src/db.ts';
import type { AuditJob, AuditOutcome, WorkerState } from '../src/types.ts';
import { auditDelayMs, QualityWorker } from '../src/worker.ts';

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
  // A walk stopped at a window the provider cannot verify has ended its cycle.
  assert.equal(
    endsHistoryPriority(history, {
      status: 'unavailable',
      nextCursor: null,
      details: { reason: 'provider-empty-for-stored-history', historyCycleEnded: true },
    }),
    true,
  );
  // Tail priority belongs to the live and census lanes.
  assert.equal(endsHistoryPriority({ mode: 'tail' }, outcome('healthy', null)), false);
});

test('a walk stopped at an unverifiable window starts its next cycle a day later', () => {
  const settings = { pollMs: 1_000, recheckMs: 900_000, historyRecheckMs: 86_400_000 };
  const history = { mode: 'history' as const, attempts: 2 } as AuditJob;
  const stopped: AuditOutcome = {
    status: 'unavailable',
    checked: 0,
    missing: 0,
    changed: 0,
    remaining: 0,
    nextCursor: null,
    details: { reason: 'provider-empty-for-stored-history', historyCycleEnded: true },
  };
  assert.equal(auditDelayMs(history, stopped, settings), 86_400_000);
  // Still retrying the same window: the ordinary backoff.
  const retried = { ...stopped, status: 'unresolved' as const, nextCursor: 5, details: {} };
  assert.equal(auditDelayMs(history, retried, settings), 120_000);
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
