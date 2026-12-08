import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { test } from 'node:test';
import { config } from '../src/config.ts';
import { discoverAuditJobs } from '../src/db.ts';
import type { WorkerState } from '../src/types.ts';
import { discoveryPauseMs, QualityWorker } from '../src/worker.ts';

/** 150 instruments: one read, then an insert batch of 100 and one of 50. */
const DISCOVERY_INSTRUMENTS = Array.from({ length: 150 }, (_, index) => ({
  venue: 'stocks',
  symbol: `SYM${String(index).padStart(3, '0')}`,
}));

/**
 * Answers both instrument reads: the probe with `incomplete` (every instrument unless given) and
 * the full list with all 150, recording which one discovery sent.
 */
const discoveryFixture = (
  insertedPerBatch: number,
  incomplete: readonly { venue: string; symbol: string }[] = DISCOVERY_INSTRUMENTS,
) => {
  const state = {
    reads: 0,
    readKinds: [] as Array<'probe' | 'every'>,
    completedInserts: 0,
    batchSizes: [] as number[],
  };
  const db = {
    async query(sql: string, params: unknown[] = []) {
      if (sql.includes('held.modes')) {
        state.reads += 1;
        state.readKinds.push('probe');
        return { rows: incomplete, rowCount: incomplete.length };
      }
      if (sql.includes(') instruments') && sql.includes('order by venue, symbol')) {
        state.reads += 1;
        state.readKinds.push('every');
        return { rows: DISCOVERY_INSTRUMENTS, rowCount: DISCOVERY_INSTRUMENTS.length };
      }
      if (sql.includes('insert into public.data_quality_jobs')) {
        state.batchSizes.push((JSON.parse(String(params[0])) as unknown[]).length);
        state.completedInserts += 1;
        return { rows: [], rowCount: insertedPerBatch };
      }
      throw new Error(`Unexpected discovery query: ${sql}`);
    },
  };
  return { db, state };
};

test('discovery reads the list once and pauses after each committed insert', async () => {
  const { db, state } = discoveryFixture(2);
  let releasePause!: () => void;
  let notifyPaused!: () => void;
  const gate = new Promise<void>((resolve) => {
    releasePause = resolve;
  });
  const paused = new Promise<void>((resolve) => {
    notifyPaused = resolve;
  });
  const elapsed: number[] = [];
  const discovery = discoverAuditJobs(db as never, ['1d'], ['1d'], undefined, async (databaseElapsedMs) => {
    elapsed.push(databaseElapsedMs);
    if (elapsed.length === 1) {
      notifyPaused();
      await gate;
    }
  });
  await paused;
  try {
    assert.equal(
      state.completedInserts,
      1,
      'the next batch must wait until the production pause ends',
    );
  } finally {
    releasePause();
  }
  assert.equal(await discovery, 4);
  assert.equal(state.reads, 1, 'the instrument list is read once per pass');
  assert.deepEqual(state.batchSizes, [100, 50]);
  assert.equal(elapsed.length, 2, 'each productive insert yields once');
  assert.ok(elapsed.every((value) => Number.isFinite(value) && value >= 0));
});

test('already-seeded discovery batches have no productive-batch pauses', async () => {
  const { db, state } = discoveryFixture(0);
  let pauses = 0;
  assert.equal(
    await discoverAuditJobs(db as never, ['1d'], ['1d'], undefined, async () => {
      pauses += 1;
    }),
    0,
  );
  assert.equal(state.reads, 1);
  assert.equal(state.completedInserts, 2);
  assert.equal(pauses, 0);
});

test('a fully seeded universe issues no insert', async () => {
  const { db, state } = discoveryFixture(0, []);
  assert.equal(await discoverAuditJobs(db as never, ['1d'], ['1d']), 0);
  assert.equal(state.completedInserts, 0);
  assert.deepEqual(state.readKinds, ['probe'], 'a probe pass reads only the incomplete instruments');
});

test('a full pass reads every instrument and inserts every slice', async () => {
  const { db, state } = discoveryFixture(0, []);
  assert.equal(
    await discoverAuditJobs(db as never, ['1d'], ['1d'], undefined, undefined, true),
    0,
  );
  assert.deepEqual(state.readKinds, ['every'], 'a full pass skips the probe');
  assert.deepEqual(state.batchSizes, [100, 50]);
});

test('production discovery pauses at least five seconds and four times elapsed database work', () => {
  assert.equal(discoveryPauseMs(0), 5_000);
  assert.equal(discoveryPauseMs(1_000), 5_000);
  assert.equal(discoveryPauseMs(2_000), 8_000);
  assert.equal(discoveryPauseMs(2_000.2), 8_001);
});

test(
  'worker shutdown interrupts the productive discovery pause without starting another batch',
  { timeout: 2_000 },
  async () => {
    const discovery = discoveryFixture(2);
    let discoveryClaimed = false;
    const resolutions: string[] = [];
    const db = {
      async query(sql: string, params: unknown[] = []) {
        if (sql.includes('insert into public.data_quality_leases')) {
          if (params[0] === 'discovery' && !discoveryClaimed) {
            discoveryClaimed = true;
            return { rows: [{}], rowCount: 1 };
          }
          return { rows: [], rowCount: 0 };
        }
        if (sql.includes('with due as')) return { rows: [], rowCount: 0 };
        if (sql.includes('update public.data_quality_issues')) {
          resolutions.push(...(params[0] as string[]));
          return { rows: [], rowCount: 0 };
        }
        return discovery.db.query(sql, params);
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
    const worker = new QualityWorker(db as never, { ...config, pollMs: 5 }, state);
    worker.start();
    try {
      const deadline = Date.now() + 500;
      while (discovery.state.completedInserts === 0) {
        assert.ok(Date.now() < deadline, 'discovery did not commit its first batch');
        await delay(5);
      }
      await delay(20);
      assert.equal(
        discovery.state.completedInserts,
        1,
        'the worker is waiting after its committed batch',
      );
      const stoppingAt = performance.now();
      await worker.stop();
      assert.ok(
        performance.now() - stoppingAt < 500,
        'shutdown must interrupt the five-second pause',
      );
      assert.equal(discovery.state.completedInserts, 1, 'shutdown starts no further batch');
      assert.equal(discovery.state.reads, 1);
      assert.equal(
        resolutions.includes('service:maintenance:discovery'),
        false,
        'a cancelled partial pass cannot claim discovery recovered',
      );
      assert.equal(state.failed, 0);
    } finally {
      await worker.stop();
    }
  },
);
