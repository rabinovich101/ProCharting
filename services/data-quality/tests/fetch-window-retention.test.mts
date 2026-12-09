import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { test } from 'node:test';
import { config } from '../src/config.ts';
import type { WorkerState } from '../src/types.ts';
import { QualityWorker } from '../src/worker.ts';

const readConfig = (overrides: Record<string, string> = {}) => {
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (key.startsWith('DATA_QUALITY_FETCH_WINDOW_')) delete env[key];
  }
  return spawnSync(
    process.execPath,
    [
      '--experimental-strip-types',
      '--input-type=module',
      '-e',
      `import { config } from ${JSON.stringify(new URL('../src/config.ts', import.meta.url).href)}; console.log(JSON.stringify(config));`,
    ],
    { env: { ...env, ...overrides }, encoding: 'utf8' },
  );
};

const retention = (overrides: Record<string, string> = {}) => {
  const result = readConfig(overrides);
  assert.equal(result.status, 0, result.stderr);
  const parsed = JSON.parse(result.stdout);
  return [parsed.fetchWindowRetentionDays, parsed.fetchWindowEmptyRetentionDays];
};

test('fetch-window retention is off unless a positive number of days is set', () => {
  assert.deepEqual(retention(), [0, 31]);
  assert.deepEqual(retention({ DATA_QUALITY_FETCH_WINDOW_RETENTION_DAYS: '0' }), [0, 31]);
  assert.deepEqual(retention({ DATA_QUALITY_FETCH_WINDOW_RETENTION_DAYS: '7' }), [7, 31]);
  assert.deepEqual(
    retention({
      DATA_QUALITY_FETCH_WINDOW_RETENTION_DAYS: '1',
      DATA_QUALITY_FETCH_WINDOW_EMPTY_RETENTION_DAYS: '90',
    }),
    [1, 90],
  );
});

test('fetch-window retention refuses an empty retention the 30-day reader still needs', () => {
  for (const settings of [
    {
      DATA_QUALITY_FETCH_WINDOW_RETENTION_DAYS: '7',
      DATA_QUALITY_FETCH_WINDOW_EMPTY_RETENTION_DAYS: '30',
    },
    { DATA_QUALITY_FETCH_WINDOW_RETENTION_DAYS: '-1' },
    { DATA_QUALITY_FETCH_WINDOW_RETENTION_DAYS: '366' },
    { DATA_QUALITY_FETCH_WINDOW_RETENTION_DAYS: 'seven' },
  ]) {
    const result = readConfig(settings);
    assert.notEqual(result.status, 0, JSON.stringify(settings));
    assert.match(result.stderr, /DATA_QUALITY_FETCH_WINDOW_/);
  }
});

const eventually = async (check: () => boolean): Promise<void> => {
  const deadline = Date.now() + 2_000;
  while (!check()) {
    assert.ok(Date.now() < deadline, 'worker did not reach the expected state');
    await delay(5);
  }
};

/**
 * A worker whose database grants the `active-series` lease every time and the
 * `fetch-window-retention` lease once, as a day-long lease would be within the test.
 */
const runWorker = async (retentionDays: number) => {
  const leases: Array<{ name: string; duration: number }> = [];
  const prunes: unknown[][] = [];
  const db = {
    async query(sql: string, params: unknown[] = []) {
      if (sql.includes('insert into public.data_quality_leases')) {
        const name = String(params[0]);
        leases.push({ name, duration: Number(params[1]) });
        const granted =
          name === 'active-series' ||
          (name === 'fetch-window-retention' &&
            leases.filter((lease) => lease.name === name).length === 1);
        return granted ? { rows: [{}], rowCount: 1 } : { rows: [], rowCount: 0 };
      }
      if (sql.includes('delete from public.market_fetch_windows')) {
        prunes.push(params);
        return { rows: [], rowCount: 3 };
      }
      return { rows: [], rowCount: 0 };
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
    {
      ...config,
      pollMs: 5,
      fetchWindowRetentionDays: retentionDays,
      fetchWindowEmptyRetentionDays: 45,
    },
    state,
  );
  worker.start();
  try {
    await eventually(
      () =>
        leases.filter((lease) => lease.name === 'active-series').length >= 3 &&
        (retentionDays === 0 ||
          leases.filter((lease) => lease.name === 'fetch-window-retention').length >= 3),
    );
  } finally {
    await worker.stop();
  }
  return { leases, prunes };
};

test('the fetch-window prune is not started while retention is 0', async () => {
  const { leases, prunes } = await runWorker(0);
  assert.equal(
    leases.some((lease) => lease.name === 'fetch-window-retention'),
    false,
  );
  assert.deepEqual(prunes, []);
});

test('the fetch-window prune runs once a day under its own lease when retention is set', async () => {
  const { leases, prunes } = await runWorker(7);
  const claims = leases.filter((lease) => lease.name === 'fetch-window-retention');
  assert.ok(claims.every((lease) => lease.duration === 86_400_000));
  assert.deepEqual(prunes, [[7, 45, 50_000]], 'one prune per granted lease');
});
