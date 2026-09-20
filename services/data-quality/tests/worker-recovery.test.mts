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
