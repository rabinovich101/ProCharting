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
      if (sql.includes('held.modes')) {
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
  // One inventory-derived key a partial pass cannot vouch for, and one the registry check
  // re-evaluates in full on every pass.
  const openIssues = new Set([
    'scanner:scanner_snapshot_stale:stocks:1w',
    'scanner:registry:trendline:stocks:1d:P8',
  ]);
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
        // Mirror the predicate: a partial pass may only recover the pass-independent families.
        const passIndependent = params[1] === true;
        const rows = [...openIssues]
          .filter(
            (key) =>
              !passIndependent ||
              key === 'scanner:fundamentals' ||
              key.startsWith('scanner:registry:'),
          )
          .map((issue_key) => ({ issue_key }));
        return { rows, rowCount: rows.length };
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
    {
      ...config,
      enabled: true,
      quoteAuditEnabled: false,
      pollMs: 1,
      scannerAuditMs: 1_000,
      scannerFullAuditMs: 3_600_000,
    },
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
  assert.ok(
    !resolved.includes('scanner:scanner_snapshot_stale:stocks:1w'),
    'an issue the partial pass never looked at stays open instead of reading as recovered',
  );
  assert.ok(
    resolved.includes('scanner:registry:trendline:stocks:1d:P8'),
    'a registry check runs in full on every pass, so its recovery is not held for the full sweep',
  );
});

test('a full sweep books its cadence only after it completes', async () => {
  const leaseWrites: Array<{ name: string; ms: number; conditional: boolean }> = [];
  let sweeps = 0;
  const run = async (sweep: () => Promise<unknown>): Promise<void> => {
    const db = {
      async query(sql: string, params: unknown[] = []) {
        if (sql.includes('insert into public.data_quality_leases')) {
          leaseWrites.push({
            name: String(params[0]),
            ms: Number(params[1]),
            // The claim is guarded by an expiry; recording a cadence is not.
            conditional: sql.includes('where public.data_quality_leases.locked_until <= now()'),
          });
          return { rows: [{}], rowCount: 1 };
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
        enabled: true,
        quoteAuditEnabled: false,
        pollMs: 1,
        scannerAuditMs: 1_000,
        scannerFullAuditMs: 3_600_000,
      },
      state,
      {
        candles: (async () => {
          throw new Error('candle audits are not part of this test');
        }) as never,
        scanner: (async () => {
          sweeps += 1;
          return sweep();
        }) as never,
      },
    );
    worker.start();
    await eventually(() => sweeps > 0);
    await worker.stop();
  };

  await run(async () => {
    throw new Error('the sweep died mid-flight');
  });
  const afterFailure = leaseWrites.filter((write) => write.name === 'scanner-full');
  assert.ok(afterFailure.length > 0, 'the sweep claims its lease');
  assert.deepEqual(
    [...new Set(afterFailure.map((write) => write.ms))],
    [1_000],
    'a killed sweep must not book the whole cadence and blind the audit for an hour',
  );
  assert.deepEqual(
    [...new Set(afterFailure.map((write) => write.conditional))],
    [true],
    'the claim is still expiry-guarded',
  );

  leaseWrites.length = 0;
  sweeps = 0;
  await run(async () => ({ checked: 1, queued: 0, issues: [], complete: true }));
  const afterSuccess = leaseWrites.filter((write) => write.name === 'scanner-full');
  assert.equal(afterSuccess.at(-1)?.ms, 3_600_000, 'a completed sweep records the full cadence');
  assert.equal(afterSuccess.at(-1)?.conditional, false, 'and does so unconditionally');
});

test('the consistency pass resumes at its cursor and audits a SIP outlier as one session', async () => {
  const monday = Date.parse('2026-02-02T14:30:00Z');
  const pages: string[] = [];
  const cursors: (string | null)[] = [];
  let consistencyClaims = 0;
  const db = {
    async query(sql: string, params: unknown[] = []) {
      if (sql.includes('insert into public.data_quality_leases')) {
        const claimed = params[0] === 'lake-consistency' && consistencyClaims++ === 0;
        return claimed ? { rows: [{}], rowCount: 1 } : { rows: [], rowCount: 0 };
      }
      if (sql.includes('select cursor from public.data_quality_leases')) {
        return { rows: [{ cursor: 'AMC' }], rowCount: 1 };
      }
      if (sql.includes('update public.data_quality_leases set cursor')) {
        cursors.push(params[1] as string | null);
        return { rows: [], rowCount: 1 };
      }
      if (sql.includes("mode = 'tail' and symbol > $1")) {
        pages.push(String(params[0]));
        const rows = params[0] === 'AMC' ? [{ symbol: 'SPY' }] : [];
        return { rows, rowCount: rows.length };
      }
      if (sql.includes('with daily as')) {
        // SPY's week of 2026-02-02 as production held it: the SIP Monday low is the bad print.
        const row = {
          kind: 'period_extreme_mismatch',
          symbol: 'SPY',
          interval: '1w',
          period: '2026-02-02',
          time: String(Date.parse('2026-02-02T05:00:00Z')),
          evidence: {
            high: 696.96,
            low: 675.79,
            dailyHigh: 696.96,
            dailyLow: 69.005,
            dailyHighTime: Date.parse('2026-02-03T14:30:00Z'),
            dailyLowTime: monday,
            dailyHighProvider: 'alpaca_sip',
            dailyLowProvider: 'alpaca_sip',
          },
        };
        return { rows: [row], rowCount: 1 };
      }
      return { rows: [], rowCount: 0 };
    },
  };
  const audits: { job: unknown; window: unknown; storedBasisOnly: unknown }[] = [];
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
    { ...config, enabled: true, quoteAuditEnabled: false, pollMs: 1 },
    state,
    {
      candles: (async (
        _db: unknown,
        job: unknown,
        options: { window?: unknown; storedBasisOnly?: unknown },
      ) => {
        audits.push({ job, window: options.window, storedBasisOnly: options.storedBasisOnly });
        return {
          status: 'healthy',
          checked: 1,
          missing: 0,
          changed: 0,
          remaining: 0,
          nextCursor: null,
          details: {},
        };
      }) as never,
      scanner: (async () => ({ checked: 0, queued: 0, issues: [], complete: true })) as never,
    },
  );
  worker.start();
  try {
    await eventually(() => audits.length > 0);
  } finally {
    // The stop aborts the spacing wait after the re-verify, so the test does not sit through it.
    await worker.stop();
  }

  assert.deepEqual(pages, ['AMC']);
  assert.deepEqual(audits, [
    {
      job: { venue: 'stocks', symbol: 'SPY', interval: '1d', mode: 'tail', cursor: null },
      window: { start: monday, end: monday },
      storedBasisOnly: true,
    },
  ]);
  // The pass was cut short inside its only batch, so the stored position is left for the next.
  assert.deepEqual(cursors, []);
});

test('a SIP re-verify line keeps its own ISO time and names the session sessionTime', async () => {
  const monday = Date.parse('2026-02-02T14:30:00Z');
  const spyWeek = {
    kind: 'period_extreme_mismatch',
    symbol: 'SPY',
    interval: '1w',
    period: '2026-02-02',
    time: String(Date.parse('2026-02-02T05:00:00Z')),
    evidence: {
      high: 696.96,
      low: 675.79,
      dailyHigh: 696.96,
      dailyLow: 69.005,
      dailyHighTime: Date.parse('2026-02-03T14:30:00Z'),
      dailyLowTime: monday,
      dailyHighProvider: 'alpaca_sip',
      dailyLowProvider: 'alpaca_sip',
    } as Record<string, unknown>,
  };
  const savedIssues: { kind: unknown; details: { sessions?: { time: number }[] } }[] = [];
  // One pass over a stock whose week is blamed, with the audit answering as `answer` does.
  const reverifyLine = async (
    answer: (_db: unknown, _job: unknown, options: { window: unknown }) => Promise<unknown>,
    finding = spyWeek,
  ) => {
    let consistencyClaims = 0;
    const db = {
      async query(sql: string, params: unknown[] = []) {
        if (sql.includes('insert into public.data_quality_issues')) {
          savedIssues.push({ kind: params[2], details: JSON.parse(String(params.at(-1))) });
        }
        if (sql.includes('insert into public.data_quality_leases')) {
          const claimed = params[0] === 'lake-consistency' && consistencyClaims++ === 0;
          return claimed ? { rows: [{}], rowCount: 1 } : { rows: [], rowCount: 0 };
        }
        if (sql.includes("mode = 'tail' and symbol > $1")) {
          const rows = params[0] === '' ? [{ symbol: finding.symbol }] : [];
          return { rows, rowCount: rows.length };
        }
        if (sql.includes('with daily as')) return { rows: [finding], rowCount: 1 };
        return { rows: [], rowCount: 0 };
      },
    };
    const worker = new QualityWorker(
      db as never,
      { ...config, enabled: true, quoteAuditEnabled: false, pollMs: 1 },
      {
        startedAt: Date.now(),
        lastProgressAt: Date.now(),
        lastScannerAuditAt: null,
        completed: 0,
        failed: 0,
        stopping: false,
      },
      {
        candles: answer as never,
        scanner: (async () => ({ checked: 0, queued: 0, issues: [], complete: true })) as never,
      },
    );
    const lines: Record<string, unknown>[] = [];
    const write = process.stderr.write;
    process.stderr.write = ((chunk: string) => {
      for (const line of String(chunk).split('\n')) {
        if (line.includes('"event":"sip_daily_reverify"')) lines.push(JSON.parse(line));
      }
      return true;
    }) as typeof process.stderr.write;
    worker.start();
    try {
      await eventually(() => lines.length > 0);
    } finally {
      await worker.stop();
      process.stderr.write = write;
    }
    const { time, durationMs: _durationMs, ...line } = lines[0]!;
    assert.match(String(time), /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/);
    return line;
  };

  assert.deepEqual(
    await reverifyLine(async () => ({
      status: 'unresolved',
      checked: 0,
      missing: 0,
      changed: 0,
      remaining: 0,
      nextCursor: null,
      details: { reason: 'off-stored-basis', offBasisTimes: [monday] },
    })),
    {
      service: 'data-quality',
      level: 'warn',
      event: 'sip_daily_reverify',
      series: 'stocks:SPY:1d',
      sessionTime: monday,
      status: 'unresolved',
      reason: 'off-stored-basis',
      verdicts: [],
      changed: 0,
    },
  );
  assert.deepEqual(
    await reverifyLine(async () => {
      throw Object.assign(new Error('a private database error message'), { code: '57014' });
    }),
    {
      service: 'data-quality',
      level: 'warn',
      event: 'sip_daily_reverify',
      series: 'stocks:SPY:1d',
      sessionTime: monday,
      status: 'failed',
      errorCategory: 'Error',
      errorCode: '57014',
    },
  );

  // The days of KO's week of 2022-03-07 go out as one window. The session off the stored price is the
  // one the price-basis check gets, not the week's first.
  const [first, tuesday, last] = ['07', '08', '11'].map((day) =>
    Date.parse(`2022-03-${day}T14:30:00Z`),
  );
  const windows: unknown[] = [];
  savedIssues.length = 0;
  const line = await reverifyLine(
    async (_db, _job, { window }) => {
      windows.push(window);
      const offBasis = [{ time: tuesday, storedClose: 58.66, providerClose: 29.33 }];
      return {
        status: 'unresolved',
        checked: 0,
        missing: 0,
        changed: 0,
        remaining: 0,
        nextCursor: null,
        details: { reason: 'off-stored-basis', offBasisTimes: [tuesday], offBasis },
      };
    },
    {
      kind: 'period_volume_mismatch',
      symbol: 'KO',
      interval: '1w',
      period: '2022-03-07',
      time: String(Date.parse('2022-03-07T05:00:00Z')),
      evidence: {
        volume: 134_862_982,
        dailyVolume: 107_442_093,
        firstDailyTime: first,
        lastDailyTime: last,
        sessions: 5,
      },
    },
  );
  assert.deepEqual(windows, [{ start: first, end: last }]);
  assert.equal(line.sessionTime, first);
  assert.deepEqual(
    savedIssues
      .filter(({ kind }) => kind === 'stored_basis_mismatch')
      .map(({ details }) => details.sessions?.map(({ time }) => time)),
    [[tuesday]],
  );
});
