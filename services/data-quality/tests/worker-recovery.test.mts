import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { test } from 'node:test';
import { config } from '../src/config.ts';
import type { WorkerState } from '../src/types.ts';
import { QualityWorker } from '../src/worker.ts';

const eventually = async (check: () => boolean): Promise<void> => {
  const deadline = Date.now() + 2_000;
  while (!check()) {
    assert.ok(Date.now() < deadline, 'worker did not reach the expected state');
    await delay(5);
  }
};

test('maintenance failures recover only after the same claimed action succeeds', async () => {
  const issues = new Map<string, { status: string; details: Record<string, unknown> }>();
  const resolvedKeys: string[] = [];
  let discoveryAttempts = 0;
  let discoveryClaims = 0;
  let skippedDiscoveryClaims = 0;
  let activeSeriesRuns = 0;
  let allowDiscoveryRetry = false;
  const db = {
    async query(sql: string, params: unknown[] = []) {
      if (sql.includes('insert into public.data_quality_leases')) {
        const name = String(params[0]);
        if (name === 'active-series') return { rows: [{}], rowCount: 1 };
        if (name === 'discovery') {
          if (discoveryClaims === 0 || allowDiscoveryRetry) {
            discoveryClaims += 1;
            allowDiscoveryRetry = false;
            return { rows: [{}], rowCount: 1 };
          }
          skippedDiscoveryClaims += 1;
        }
        return { rows: [], rowCount: 0 };
      }
      if (sql.includes(') instruments') && sql.includes('order by venue, symbol limit 100')) {
        discoveryAttempts += 1;
        if (discoveryAttempts === 1) {
          throw Object.assign(new Error('a private database error message'), { code: '57014' });
        }
        return { rows: [], rowCount: 0 };
      }
      if (sql.includes('with active as')) {
        activeSeriesRuns += 1;
        return { rows: [], rowCount: 0 };
      }
      if (sql.includes('insert into public.data_quality_issues')) {
        issues.set(String(params[0]), {
          status: 'open',
          details: JSON.parse(String(params[7])),
        });
        return { rows: [], rowCount: 1 };
      }
      if (sql.includes('update public.data_quality_issues')) {
        for (const key of params[0] as string[]) {
          resolvedKeys.push(key);
          const issue = issues.get(key);
          if (issue) issue.status = 'resolved';
        }
        return { rows: [], rowCount: 1 };
      }
      if (sql.includes('delete from public.data_quality_jobs')) return { rows: [], rowCount: 0 };
      if (sql.includes('with due as')) return { rows: [], rowCount: 0 };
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
  const worker = new QualityWorker(db as never, { ...config, pollMs: 5 }, state);
  const key = 'service:maintenance:discovery';
  worker.start();
  try {
    await eventually(() => issues.has(key) && activeSeriesRuns >= 2 && skippedDiscoveryClaims >= 2);
    assert.equal(issues.get(key)?.status, 'open');
    assert.equal(discoveryAttempts, 1);
    assert.equal(
      resolvedKeys.includes(key),
      false,
      'unrelated work and skipped claims cannot recover discovery',
    );
    assert.ok(resolvedKeys.includes('service:maintenance:active-series'));
    assert.deepEqual(issues.get(key)?.details, {
      worker: 'maintenance:discovery',
      errorCategory: 'Error',
      errorCode: '57014',
    });
    assert.equal(JSON.stringify(issues.get(key)).includes('private database error'), false);

    allowDiscoveryRetry = true;
    await eventually(() => issues.get(key)?.status === 'resolved');
    assert.equal(
      discoveryAttempts,
      2,
      'successful discovery, including no new rows, confirms recovery',
    );
    assert.equal(resolvedKeys.includes('service:maintenance'), false);
  } finally {
    await worker.stop();
  }
});

test('a partial scanner pass records issues without recovering an unexamined group', async () => {
  const openIssues = new Set(['scanner:scanner_snapshot_stale:stocks:1w']);
  const resolved: string[] = [];
  let fullSweepClaims = 0;
  const passes: Array<number | undefined> = [];
  const db = {
    async query(sql: string, params: unknown[] = []) {
      if (sql.includes('insert into public.data_quality_leases')) {
        const name = String(params[0]);
        // The whole-inventory sweep holds its own lease; deny it so only partial passes run.
        if (name === 'scanner-full') {
          fullSweepClaims += 1;
          return { rows: [], rowCount: 0 };
        }
        return name === 'scanner' ? { rows: [{}], rowCount: 1 } : { rows: [], rowCount: 0 };
      }
      if (sql.includes("source = 'scanner'") && sql.includes('status = ')) {
        return { rows: [...openIssues].map((issue_key) => ({ issue_key })), rowCount: openIssues.size };
      }
      if (sql.includes('update public.data_quality_issues')) {
        for (const key of (params[0] as string[]) ?? []) resolved.push(key);
        return { rows: [], rowCount: 0 };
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
    { ...config, enabled: true, pollMs: 1, scannerAuditMs: 1_000, scannerFullAuditMs: 3_600_000 },
    state,
    {
      candles: (async () => {
        throw new Error('candle audits are not part of this test');
      }) as never,
      scanner: (async (_db: unknown, options: { recentOnlyMs?: number }) => {
        passes.push(options.recentOnlyMs);
        return { checked: 1, queued: 0, issues: [], complete: options.recentOnlyMs === undefined };
      }) as never,
    },
  );
  worker.start();
  await eventually(() => passes.length > 0);
  await worker.stop();

  assert.ok(fullSweepClaims > 0, 'the worker asks for the full sweep lease each turn');
  assert.equal(passes[0], 3_000, 'a denied full sweep audits three turns of changed series');
  // `service:*` keys are the worker's own liveness markers and clear on every successful turn.
  assert.deepEqual(
    resolved.filter((key) => key.startsWith('scanner:')),
    [],
    'an issue the partial pass never looked at stays open instead of reading as recovered',
  );
});
