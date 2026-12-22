import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';
import { test } from 'node:test';
import { config } from '../src/config.ts';
import { createQualityServer } from '../src/server.ts';
import { STORED_BASIS_MISMATCH, STORED_BASIS_UNREPAIRED } from '../src/stored-basis.ts';
import type { AuditJob, AuditOutcome, WorkerState } from '../src/types.ts';
import { QualityWorker } from '../src/worker.ts';

const DAY = 86_400_000;
// CTVA 2026-12-21: stored closes from before its 2026-10-01 spin-off adjustment, and what SIP
// serves for the same sessions now.
const OLDER_SESSION = Date.UTC(2023, 2, 14, 13, 30);
const NEWER_SESSION = Date.UTC(2026, 5, 15, 13, 30);
/** The database's clock when the rebase statement ran. */
const REBASE_TIME = Date.UTC(2026, 11, 21, 21, 30);

const eventually = async (check: () => boolean): Promise<void> => {
  const deadline = Date.now() + 2_000;
  while (!check()) {
    assert.ok(Date.now() < deadline, 'worker did not reach expected state');
    await delay(5);
  }
};

const outcome = (
  status: AuditOutcome['status'],
  details: Record<string, unknown> = {},
): AuditOutcome => ({
  status,
  checked: 1,
  missing: 0,
  changed: 0,
  remaining: 0,
  nextCursor: null,
  details,
});

const offBasis = (time: number, storedClose: number, providerClose: number): AuditOutcome =>
  outcome('unresolved', {
    reason: 'off-stored-basis',
    offBasisTimes: [time],
    offBasis: [{ time, storedClose, providerClose }],
  });

const tailJob = (symbol: string, overrides: Partial<AuditJob> = {}): AuditJob => ({
  venue: 'stocks',
  symbol,
  interval: '1d',
  mode: 'tail',
  cursor: null,
  attempts: 0,
  token: symbol,
  ...overrides,
});

interface IssueRow {
  status: 'open' | 'resolved';
  kind: string;
  details: Record<string, unknown>;
  walk_cursor: number | null;
  walk_checked_at: string | null;
  walk_status: string | null;
}

/**
 * A worker over an in-memory database: `jobs` are claimed once each, `sessions` is what the
 * session pick returns, and `answers` is the aimed audit's outcome per session.
 */
const fixture = (
  options: {
    jobs?: AuditJob[];
    sessions?: number[];
    answers?: Record<number, AuditOutcome>;
    tail?: AuditOutcome;
    issue?: IssueRow;
    /** The history jobs the rebase restarts; the daily walk by default. */
    restarted?: { venue: string; interval: string }[];
    overrides?: Partial<typeof config>;
    pickFails?: boolean;
  } = {},
) => {
  const state: WorkerState = {
    startedAt: Date.now(),
    lastProgressAt: Date.now(),
    lastScannerAuditAt: null,
    completed: 0,
    failed: 0,
    stopping: false,
  };
  let pendingJobs = [...(options.jobs ?? [])];
  let pickFails = options.pickFails ?? false;
  const picks: unknown[][] = [];
  const rebases: unknown[][] = [];
  const saved: { key: string; kind: string; status: string; details: Record<string, unknown> }[] =
    [];
  const resolved: string[] = [];
  const completedJobs: string[] = [];
  const stateReads: string[] = [];
  const db = {
    async query(sql: string, params: unknown[] = []) {
      if (sql.includes('with due as')) {
        const claimed = pendingJobs.filter((job) => job.mode === params[0]);
        pendingJobs = pendingJobs.filter((job) => job.mode !== params[0]);
        return { rows: claimed, rowCount: claimed.length };
      }
      if (sql.includes('update public.data_quality_jobs set cursor')) {
        completedJobs.push(`${String(params[1])}:${String(params[2])}:${String(params[3])}`);
        return { rows: [{}], rowCount: 1 };
      }
      if (sql.includes('from public.data_quality_issues as issue')) {
        stateReads.push(String(params[1]));
        return options.issue ? { rows: [options.issue], rowCount: 1 } : { rows: [], rowCount: 0 };
      }
      if (sql.includes('cross join unnest($5::float8[]) as share')) {
        if (pickFails) {
          pickFails = false;
          throw new Error('canceling statement due to statement timeout');
        }
        picks.push(params);
        const rows = (options.sessions ?? []).map((time) => ({ time }));
        return { rows, rowCount: rows.length };
      }
      if (sql.includes('update public.data_quality_jobs as job')) {
        rebases.push(params);
        const rows = (
          options.restarted ?? [
            { venue: 'stocks', interval: '1d' },
            { venue: 'stocks', interval: '1w' },
            { venue: 'stocks', interval: '1M' },
          ]
        ).map((row) => ({ ...row, requested_at: REBASE_TIME }));
        return { rows, rowCount: rows.length };
      }
      if (sql.includes('insert into public.data_quality_issues')) {
        saved.push({
          key: String(params[0]),
          kind: String(params[2]),
          status: String(params[6]),
          details: JSON.parse(String(params[7])) as Record<string, unknown>,
        });
        return { rows: [], rowCount: 1 };
      }
      if (sql.includes('update public.data_quality_issues')) {
        resolved.push(...(params[0] as string[]));
        return { rows: [], rowCount: 1 };
      }
      return { rows: [], rowCount: 0 };
    },
  };
  const sessionAudits: { symbol: string; window: unknown; storedBasisOnly: unknown }[] = [];
  const worker = new QualityWorker(
    db as never,
    {
      ...config,
      enabled: true,
      quoteAuditEnabled: false,
      pollMs: 1,
      // The spacing between probes has its own test.
      basisProbeSpacingMs: 1,
      ...options.overrides,
    },
    state,
    {
      candles: (async (
        _db: unknown,
        job: { symbol: string },
        audit: { window?: { start: number }; storedBasisOnly?: boolean },
      ) => {
        if (!audit.window) return options.tail ?? outcome('healthy');
        sessionAudits.push({
          symbol: job.symbol,
          window: audit.window,
          storedBasisOnly: audit.storedBasisOnly,
        });
        return options.answers?.[audit.window.start] ?? outcome('healthy');
      }) as never,
      scanner: (async () => ({ checked: 0, queued: 0, issues: [], complete: true })) as never,
    },
  );
  return {
    worker,
    state,
    picks,
    rebases,
    saved,
    resolved,
    completedJobs,
    stateReads,
    sessionAudits,
    addJobs: (...jobs: AuditJob[]) => {
      pendingJobs.push(...jobs);
    },
    /** Issues of the stored-basis kinds only; the tail audit resolves its own series key. */
    basisIssues: () => saved.filter((issue) => issue.key.startsWith('stored-basis:')),
  };
};

const run = async (
  setup: ReturnType<typeof fixture>,
  until: () => boolean,
  then?: () => Promise<void>,
): Promise<void> => {
  setup.worker.start();
  try {
    await eventually(until);
    await then?.();
  } finally {
    await setup.worker.stop();
  }
};

test("a stock's daily tail audit probes two stored sessions and restarts the walks of one off its basis", async () => {
  const before = Date.now();
  const setup = fixture({
    jobs: [tailJob('CTVA')],
    sessions: [OLDER_SESSION, NEWER_SESSION],
    answers: {
      [OLDER_SESSION]: offBasis(OLDER_SESSION, 61.2, 9.18),
      [NEWER_SESSION]: offBasis(NEWER_SESSION, 73.4, 11.01),
    },
  });
  await run(setup, () => setup.basisIssues().length > 0);

  // One session from each half of the stored history, both older than the live tail's rewrite.
  assert.equal(setup.picks.length, 1);
  const [venue, symbol, interval, settledBefore, shares] = setup.picks[0] as [
    string,
    string,
    string,
    number,
    number[],
  ];
  assert.deepEqual([venue, symbol, interval], ['stocks', 'CTVA', '1d']);
  assert.ok(settledBefore <= Date.now() - 10 * DAY && settledBefore >= before - 10 * DAY - 1_000);
  assert.ok(shares[0]! >= 0 && shares[0]! < 0.5 && shares[1]! >= 0.5 && shares[1]! < 1);
  assert.deepEqual(setup.sessionAudits, [
    {
      symbol: 'CTVA',
      window: { start: OLDER_SESSION, end: OLDER_SESSION },
      storedBasisOnly: true,
    },
    {
      symbol: 'CTVA',
      window: { start: NEWER_SESSION, end: NEWER_SESSION },
      storedBasisOnly: true,
    },
  ]);
  assert.deepEqual(setup.rebases, [['CTVA', 2 * DAY]]);
  const [issue] = setup.basisIssues();
  assert.equal(issue!.key, 'stored-basis:stocks:CTVA');
  assert.equal(issue!.kind, STORED_BASIS_MISMATCH);
  assert.equal(issue!.status, 'open');
  assert.deepEqual(issue!.details, {
    sessions: [
      { time: OLDER_SESSION, verdict: 'off', storedClose: 61.2, providerClose: 9.18 },
      { time: NEWER_SESSION, verdict: 'off', storedClose: 73.4, providerClose: 11.01 },
    ],
    ratios: [0.15, 0.15],
    factor: 'constant',
    rebaseRequestedAt: '2026-12-21T21:30:00.000Z',
    restartedWalks: 3,
  });
  const probe = setup.state.storedBasisProbe!;
  assert.deepEqual(
    { completed: probe.completed, mismatched: probe.mismatched, failed: probe.failed },
    { completed: 1, mismatched: 1, failed: 0 },
  );
  assert.ok(probe.lastCompletedAt! >= before);
});

test('a stock is probed once per cadence, and sessions on the stored basis open nothing', async () => {
  const setup = fixture({
    jobs: [tailJob('SPY')],
    sessions: [OLDER_SESSION, NEWER_SESSION],
  });
  await run(
    setup,
    () => setup.state.storedBasisProbe?.completed === 1,
    async () => {
      assert.equal(setup.sessionAudits.length, 2);
      // The live lane audits a charted series again seconds later.
      setup.addJobs(tailJob('SPY'));
      await eventually(() => setup.completedJobs.length === 2);
    },
  );
  assert.equal(setup.sessionAudits.length, 2, 'the second tail audit did not probe');
  assert.equal(setup.picks.length, 1);
  assert.deepEqual(setup.basisIssues(), []);
  assert.deepEqual(setup.rebases, []);
  assert.equal(setup.state.storedBasisProbe!.mismatched, 0);
});

test('only a daily stock tail audit that reached its provider is probed', async () => {
  const setup = fixture({
    jobs: [
      tailJob('EURUSD', { venue: 'forex' }),
      tailJob('^GSPC', { venue: 'indices' }),
      tailJob('SPY', { interval: '1h' }),
      tailJob('SPY', { venue: 'stocks_extended', interval: '5m' }),
      tailJob('SPY', { mode: 'history' }),
    ],
    sessions: [OLDER_SESSION],
  });
  await run(setup, () => setup.completedJobs.length === 5);
  assert.deepEqual(setup.stateReads, []);
  assert.deepEqual(setup.picks, []);

  // The provider did not answer the tail audit: the probe would ask the same provider.
  const unavailable = fixture({
    jobs: [tailJob('SPY')],
    sessions: [OLDER_SESSION],
    tail: outcome('unavailable', { reason: 'provider-error' }),
  });
  await run(unavailable, () => unavailable.completedJobs.length === 1);
  assert.deepEqual(unavailable.picks, []);

  // A tail the audit could not reconcile had its provider's answer, so the probe still runs.
  const unresolved = fixture({
    jobs: [tailJob('SPY')],
    sessions: [OLDER_SESSION],
    tail: { ...outcome('unresolved'), remaining: 6 },
  });
  await run(unresolved, () => unresolved.state.storedBasisProbe?.completed === 1);
  assert.equal(unresolved.picks.length, 1);

  const disabled = fixture({
    jobs: [tailJob('SPY')],
    sessions: [OLDER_SESSION],
    overrides: { basisProbeEnabled: false },
  });
  await run(disabled, () => disabled.completedJobs.length === 1);
  assert.deepEqual(disabled.stateReads, []);
  assert.equal(disabled.state.storedBasisProbe, undefined);
});

test("an open issue's recorded sessions are asked again and close it once they match", async () => {
  const setup = fixture({
    jobs: [tailJob('CTVA')],
    sessions: [NEWER_SESSION],
    issue: {
      status: 'open',
      kind: STORED_BASIS_MISMATCH,
      details: {
        sessions: [{ time: OLDER_SESSION, verdict: 'off', storedClose: 61.2, providerClose: 9.18 }],
        rebaseRequestedAt: new Date(Date.now() - DAY).toISOString(),
      },
      walk_cursor: null,
      walk_checked_at: new Date().toISOString(),
      walk_status: 'repaired',
    },
  });
  await run(setup, () => setup.resolved.includes('stored-basis:stocks:CTVA'));
  // The recorded session, not a fresh pick: a fresh one could match while the recorded stays off.
  assert.deepEqual(setup.picks, []);
  assert.deepEqual(
    setup.sessionAudits.map((audit) => audit.window),
    [{ start: OLDER_SESSION, end: OLDER_SESSION }],
  );
  assert.deepEqual(setup.basisIssues(), []);
  assert.deepEqual(setup.rebases, []);
});

test('a series still off after its walk finished is reported unrepaired and not restarted again', async () => {
  // SUPN: SIP has no bar of the new holder for the session, Yahoo serves it at another price, and
  // the walk cannot put Yahoo's row over the stored SIP row.
  const requestedAt = new Date(Date.now() - 3 * DAY).toISOString();
  const setup = fixture({
    jobs: [tailJob('SUPN')],
    answers: { [OLDER_SESSION]: offBasis(OLDER_SESSION, 25.04, 6.65) },
    issue: {
      status: 'open',
      kind: STORED_BASIS_MISMATCH,
      details: {
        sessions: [
          { time: OLDER_SESSION, verdict: 'off', storedClose: 25.04, providerClose: 6.65 },
        ],
        rebaseRequestedAt: requestedAt,
      },
      walk_cursor: null,
      walk_checked_at: new Date(Date.now() - 2 * DAY).toISOString(),
      walk_status: 'healthy',
    },
  });
  await run(setup, () => setup.basisIssues().length > 0);
  assert.deepEqual(setup.rebases, []);
  const [issue] = setup.basisIssues();
  assert.equal(issue!.kind, STORED_BASIS_UNREPAIRED);
  assert.deepEqual(issue!.details, {
    sessions: [{ time: OLDER_SESSION, verdict: 'off', storedClose: 25.04, providerClose: 6.65 }],
    ratios: [0.265575],
    factor: 'unknown',
    rebaseRequestedAt: requestedAt,
  });
});

test('a restart the daily walk missed records no request, so the next probe asks again', async () => {
  const setup = fixture({
    jobs: [tailJob('CTVA')],
    sessions: [OLDER_SESSION],
    answers: { [OLDER_SESSION]: offBasis(OLDER_SESSION, 61.2, 9.18) },
    // A worker held the daily walk's lease.
    restarted: [{ venue: 'stocks', interval: '1w' }],
  });
  await run(setup, () => setup.basisIssues().length > 0);
  const [issue] = setup.basisIssues();
  assert.equal(issue!.kind, STORED_BASIS_MISMATCH);
  assert.equal(issue!.details.rebaseRequestedAt, null);
  assert.equal(issue!.details.restartedWalks, 1);
});

test('a probe that fails is counted, leaves the audit turn running and is tried at the next tail audit', async () => {
  const setup = fixture({
    jobs: [tailJob('SPY')],
    sessions: [OLDER_SESSION],
    pickFails: true,
  });
  await run(
    setup,
    () => setup.state.storedBasisProbe?.failed === 1,
    async () => {
      assert.equal(setup.state.storedBasisProbe!.completed, 0);
      assert.equal(setup.state.storedBasisProbe!.lastCompletedAt, null);
      await eventually(() => setup.completedJobs.length === 1);
      setup.addJobs(tailJob('SPY'));
      await eventually(() => setup.state.storedBasisProbe?.completed === 1);
    },
  );
  assert.equal(setup.sessionAudits.length, 1);
  assert.equal(setup.state.failed, 0, 'the tail audit itself did not fail');
});

test('probes of all stocks start at least the spacing apart, and a stock passed over is probed at its next tail audit', async () => {
  // After the nightly sweep the lane audits about 22 daily stock tails a minute; both of a turn's
  // jobs reach the probe together.
  const setup = fixture({
    jobs: [tailJob('SPY'), tailJob('QQQ')],
    sessions: [OLDER_SESSION],
    overrides: { basisProbeSpacingMs: 400 },
  });
  await run(
    setup,
    () => setup.completedJobs.length === 2,
    async () => {
      await eventually(() => setup.state.storedBasisProbe?.completed === 1);
      assert.equal(setup.picks.length, 1, 'one of the two was probed');
      const probed = String(setup.picks[0]![1]);
      const passedOver = probed === 'SPY' ? 'QQQ' : 'SPY';
      // Inside the spacing nothing is probed, whichever stock comes.
      setup.addJobs(tailJob(passedOver));
      await eventually(() => setup.completedJobs.length === 3);
      assert.equal(setup.picks.length, 1);
      // Past it, the stock passed over is probed: it was never marked as probed.
      await delay(450);
      setup.addJobs(tailJob(passedOver));
      await eventually(() => setup.picks.length === 2);
      assert.equal(setup.picks[1]![1], passedOver);
    },
  );
  assert.equal(setup.state.storedBasisProbe!.completed, 2);
  assert.equal(setup.state.storedBasisProbe!.failed, 0);
});

test('/status reports the probe beside its cadence', async () => {
  const now = Date.now();
  const state: WorkerState = {
    startedAt: now,
    lastProgressAt: now,
    lastScannerAuditAt: null,
    completed: 0,
    failed: 0,
    stopping: false,
  };
  const coverage = {
    intervals: ['1d' as const],
    catalogueIntervals: ['1d' as const],
    unsuspectedDeferMs: 21_600_000,
    unsuspectedFloorMs: 86_400_000,
    tailSweepSloMs: 345_600_000,
    historySweepSloMs: 604_800_000,
    basisProbeEnabled: true,
    basisProbeMs: 86_400_000,
  };
  const server = createQualityServer(
    { query: async () => ({ rows: [] }) } as never,
    state,
    true,
    coverage,
  );
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const read = async (): Promise<Record<string, unknown>> => {
    const response = await fetch(
      `http://127.0.0.1:${(server.address() as AddressInfo).port}/status`,
    );
    const body = (await response.json()) as {
      verification: { storedBasis: Record<string, unknown> };
    };
    return body.verification.storedBasis;
  };
  try {
    assert.deepEqual(await read(), {
      enabled: true,
      cadenceMs: 86_400_000,
      completed: 0,
      mismatched: 0,
      failed: 0,
      lastCompletedAt: null,
    });
    state.storedBasisProbe = { completed: 41, mismatched: 2, failed: 1, lastCompletedAt: now };
    assert.deepEqual(await read(), {
      enabled: true,
      cadenceMs: 86_400_000,
      completed: 41,
      mismatched: 2,
      failed: 1,
      lastCompletedAt: now,
    });
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
