import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';
import { test } from 'node:test';
import { config } from '../src/config.ts';
import { createQualityServer } from '../src/server.ts';
import {
  BASIS_RULE_VERSION,
  STORED_BASIS_DISPUTED,
  STORED_BASIS_MISMATCH,
  STORED_BASIS_UNREPAIRED,
} from '../src/stored-basis.ts';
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
  /** The recorded sessions the lake still stores. */
  sessions: number[];
  walk_cursor: number | null;
  walk_checked_at: string | null;
  walk_status: string | null;
}

/** The lease row of the pass, kept across workers as the database keeps it. */
interface PassLease {
  cursor: string | null;
  lockedUntil: number;
}

/**
 * A worker over an in-memory database: `stocks` is every audited daily stock series, `charted` the
 * ones a chart is asking for, `sessions` what the session pick returns, and `answers` the aimed
 * audit's outcome per session.
 */
const fixture = (
  options: {
    stocks?: string[];
    charted?: string[];
    lease?: PassLease;
    jobs?: AuditJob[];
    sessions?: number[];
    answers?: Record<number, AuditOutcome>;
    /** Holds every aimed audit until the worker stops. */
    hangs?: boolean;
    /** Stocks no provider answers for. */
    failing?: string[];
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
  const stocks = [...(options.stocks ?? [])].sort();
  const charted = options.charted ?? [];
  const lease = options.lease ?? { cursor: null, lockedUntil: 0 };
  let pendingJobs = [...(options.jobs ?? [])];
  let pickFails = options.pickFails ?? false;
  const picks: unknown[][] = [];
  const probed: string[] = [];
  const rebases: unknown[][] = [];
  const periodWalks: unknown[] = [];
  const saved: { key: string; kind: string; status: string; details: Record<string, unknown> }[] =
    [];
  const resolved: string[] = [];
  const completedJobs: string[] = [];
  const db = {
    async query(sql: string, params: unknown[] = []) {
      if (sql.includes('insert into public.data_quality_leases') && params[0] === 'stored-basis') {
        if (lease.lockedUntil > Date.now()) return { rows: [], rowCount: 0 };
        lease.lockedUntil = Date.now() + Number(params[1]);
        return { rows: [{}], rowCount: 1 };
      }
      if (sql.includes('select cursor from public.data_quality_leases')) {
        return { rows: [{ cursor: lease.cursor }], rowCount: 1 };
      }
      if (sql.includes('update public.data_quality_leases set cursor')) {
        assert.equal(params[0], 'stored-basis');
        lease.cursor = params[1] as string | null;
        return { rows: [], rowCount: 1 };
      }
      if (sql.includes('from public.market_fetch_windows')) {
        return { rows: charted.map((symbol) => ({ symbol })), rowCount: charted.length };
      }
      if (sql.includes('select symbol from public.data_quality_jobs')) {
        const next = stocks.find((symbol) => symbol > String(params[0]));
        return { rows: next ? [{ symbol: next }] : [], rowCount: next ? 1 : 0 };
      }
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
        probed.push(String(params[1]));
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
      if (sql.includes('update public.data_quality_jobs as period_job')) {
        periodWalks.push(params[0]);
        return { rows: [], rowCount: 2 };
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
        audit: { window?: { start: number }; storedBasisOnly?: boolean; signal: AbortSignal },
      ) => {
        if (!audit.window) return outcome('healthy');
        sessionAudits.push({
          symbol: job.symbol,
          window: audit.window,
          storedBasisOnly: audit.storedBasisOnly,
        });
        if (options.hangs) await delay(60_000, undefined, { signal: audit.signal });
        if (options.failing?.includes(job.symbol)) {
          return outcome('unavailable', { reason: 'provider-error' });
        }
        return options.answers?.[audit.window.start] ?? outcome('healthy');
      }) as never,
      scanner: (async () => ({ checked: 0, queued: 0, issues: [], complete: true })) as never,
    },
  );
  return {
    worker,
    state,
    lease,
    picks,
    /** Every stock a probe started on, in order. */
    probed,
    rebases,
    /** Stocks whose weekly and monthly walks alone were restarted. */
    periodWalks,
    saved,
    resolved,
    completedJobs,
    sessionAudits,
    /** Issues of the stored-basis kinds only; an audit resolves its own series key. */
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

test('a probe asks for two stored sessions and restarts the walks of a stock off its basis', async () => {
  const before = Date.now();
  const setup = fixture({
    stocks: ['CTVA'],
    // The pass comes round again at once here; one probe is enough.
    overrides: { basisProbeSpacingMs: 60_000 },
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
    rule: BASIS_RULE_VERSION,
    rebaseRequestedAt: '2026-12-21T21:30:00.000Z',
    restarts: 1,
    restartedWalks: 3,
  });
  const probe = setup.state.storedBasisProbe!;
  assert.deepEqual(
    { completed: probe.completed, mismatched: probe.mismatched, failed: probe.failed },
    { completed: 1, mismatched: 1, failed: 0 },
  );
  assert.ok(probe.lastCompletedAt! >= before);
});

test('the pass probes every stock in turn, whatever the tail lane audits, and starts over', async () => {
  const setup = fixture({
    stocks: ['QQQ', 'AAPL', 'SPY', 'MSFT'],
    sessions: [OLDER_SESSION, NEWER_SESSION],
    // A burst of tail audits neither probes these stocks nor holds the pass up.
    jobs: [tailJob('SPY'), tailJob('QQQ'), tailJob('SPY', { mode: 'history' })],
  });
  await run(setup, () => setup.probed.length >= 6);
  assert.deepEqual(setup.probed.slice(0, 6), ['AAPL', 'MSFT', 'QQQ', 'SPY', 'AAPL', 'MSFT']);
  assert.equal(setup.completedJobs.length, 3);
  assert.deepEqual(setup.basisIssues(), []);
  assert.deepEqual(setup.rebases, []);
  assert.ok(setup.state.storedBasisProbe!.completed >= 5);
  assert.equal(setup.state.storedBasisProbe!.mismatched, 0);

  const disabled = fixture({
    stocks: ['SPY'],
    jobs: [tailJob('SPY')],
    overrides: { basisProbeEnabled: false },
  });
  await run(disabled, () => disabled.completedJobs.length === 1);
  assert.deepEqual(disabled.probed, []);
  assert.equal(disabled.state.storedBasisProbe, undefined);
});

test('a restarted worker goes on with the pass where the last one stopped', async () => {
  const lease: PassLease = { cursor: null, lockedUntil: 0 };
  const stocks = ['AAPL', 'MSFT', 'QQQ', 'SPY'];
  const first = fixture({ stocks, lease, sessions: [OLDER_SESSION] });
  await run(first, () => lease.cursor === 'MSFT');
  const reached = lease.cursor!;
  assert.equal(first.state.storedBasisProbe!.passSymbol, reached);

  // Stopped in the middle of a probe: that stock is not counted as done.
  const interrupted = fixture({ stocks, lease, sessions: [OLDER_SESSION], hangs: true });
  await run(interrupted, () => interrupted.sessionAudits.length === 1);
  const cutShort = interrupted.probed[0]!;
  assert.equal(cutShort, stocks[stocks.indexOf(reached) + 1]);
  assert.equal(lease.cursor, reached);
  assert.equal(interrupted.state.storedBasisProbe!.failed, 0);

  const next = fixture({ stocks, lease, sessions: [OLDER_SESSION] });
  await run(next, () => next.probed.length >= 1);
  assert.equal(next.probed[0], cutShort);
});

test('a charted stock is probed ahead of the pass once, and never holds it up', async () => {
  const setup = fixture({
    stocks: ['AAPL', 'MSFT', 'QQQ', 'SNDK'],
    charted: ['SNDK', 'SOXX'],
    sessions: [OLDER_SESSION],
  });
  await run(setup, () => setup.probed.length >= 6);
  // Every other turn is the pass's. SNDK, probed as a chart asked for it, is not repeated on a
  // charted turn, but the pass still reaches it.
  assert.deepEqual(setup.probed.slice(0, 6), ['SNDK', 'AAPL', 'SOXX', 'MSFT', 'QQQ', 'SNDK']);
});

test("an open issue's recorded sessions are asked again beside fresh ones and close it once all match", async () => {
  const setup = fixture({
    stocks: ['CTVA'],
    sessions: [NEWER_SESSION],
    overrides: { basisProbeSpacingMs: 60_000 },
    issue: {
      status: 'open',
      kind: STORED_BASIS_MISMATCH,
      details: {
        sessions: [{ time: OLDER_SESSION, verdict: 'off', storedClose: 61.2, providerClose: 9.18 }],
        rule: BASIS_RULE_VERSION,
        rebaseRequestedAt: new Date(Date.now() - DAY).toISOString(),
        restarts: 1,
      },
      sessions: [OLDER_SESSION],
      walk_cursor: null,
      walk_checked_at: new Date().toISOString(),
      walk_status: 'repaired',
    },
  });
  await run(setup, () => setup.resolved.includes('stored-basis:stocks:CTVA'));
  // The recorded one, because a fresh one could match while it stays off, and the other way round.
  assert.deepEqual(
    setup.sessionAudits.map((audit) => audit.window),
    [
      { start: OLDER_SESSION, end: OLDER_SESSION },
      { start: NEWER_SESSION, end: NEWER_SESSION },
    ],
  );
  assert.deepEqual(setup.basisIssues(), []);
  assert.deepEqual(setup.rebases, []);
  // Its days are right from here on, and its weeks and months follow them.
  assert.deepEqual(setup.periodWalks, ['CTVA']);
});

test('a dispute that settles walks nothing: it moved no days', async () => {
  const setup = fixture({
    stocks: ['CBSH'],
    sessions: [NEWER_SESSION],
    overrides: { basisProbeSpacingMs: 60_000 },
    issue: {
      status: 'open',
      kind: STORED_BASIS_DISPUTED,
      details: {
        sessions: [
          { time: OLDER_SESSION, verdict: 'disputed', storedClose: 73, providerClose: 73 },
        ],
        rule: BASIS_RULE_VERSION,
      },
      sessions: [OLDER_SESSION],
      walk_cursor: null,
      walk_checked_at: null,
      walk_status: 'healthy',
    },
  });
  await run(setup, () => setup.resolved.includes('stored-basis:stocks:CBSH'));
  assert.deepEqual(setup.periodWalks, []);
});

test('a dispute does not hide a later split of the same stock', async () => {
  // CBSH pays a 5% stock dividend every year, which SIP lacks: its older sessions stay disputed.
  const dispute = {
    time: OLDER_SESSION,
    storedClose: 73.15,
    providerClose: 73.15,
    disputed: true,
    yahooClose: 66.35,
  };
  const setup = fixture({
    stocks: ['CBSH'],
    sessions: [NEWER_SESSION],
    overrides: { basisProbeSpacingMs: 60_000 },
    answers: {
      [OLDER_SESSION]: outcome('unresolved', { reason: 'off-stored-basis', offBasis: [dispute] }),
      [NEWER_SESSION]: offBasis(NEWER_SESSION, 52.1, 26.05),
    },
    issue: {
      status: 'open',
      kind: STORED_BASIS_DISPUTED,
      details: { rule: BASIS_RULE_VERSION, rebaseRequestedAt: null, restarts: 0 },
      sessions: [OLDER_SESSION],
      walk_cursor: null,
      walk_checked_at: null,
      walk_status: null,
    },
  });
  await run(setup, () => setup.basisIssues().length > 0);
  assert.deepEqual(setup.rebases, [['CBSH', 2 * DAY]]);
  const [issue] = setup.basisIssues();
  assert.equal(issue!.kind, STORED_BASIS_MISMATCH);
  assert.deepEqual(
    (issue!.details.sessions as { time: number }[]).map(({ time }) => time),
    [NEWER_SESSION, OLDER_SESSION],
  );
});

test('a series still off after its second walk is reported unrepaired and not restarted again', async () => {
  // SUPN: SIP has no bar of the new holder for the session, Yahoo serves it at another price, and
  // the walk cannot put Yahoo's row over the stored SIP row.
  const requestedAt = new Date(Date.now() - 3 * DAY).toISOString();
  const setup = fixture({
    stocks: ['SUPN'],
    answers: { [OLDER_SESSION]: offBasis(OLDER_SESSION, 25.04, 6.65) },
    issue: {
      status: 'open',
      kind: STORED_BASIS_MISMATCH,
      details: {
        sessions: [
          { time: OLDER_SESSION, verdict: 'off', storedClose: 25.04, providerClose: 6.65 },
        ],
        rule: BASIS_RULE_VERSION,
        rebaseRequestedAt: requestedAt,
        restarts: 2,
      },
      sessions: [OLDER_SESSION],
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
    rule: BASIS_RULE_VERSION,
    rebaseRequestedAt: requestedAt,
    restarts: 2,
  });
});

test('a restart the daily walk missed records no request, so the next probe asks again', async () => {
  const setup = fixture({
    stocks: ['CTVA'],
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

test('a stock neither provider proves is reported as disputed and not rewritten', async () => {
  // COSM 2025-10-17: SIP is 20x too high for a split of its own, Yahoo 20x too low after a real one.
  const setup = fixture({
    stocks: ['COSM'],
    sessions: [OLDER_SESSION],
    answers: {
      [OLDER_SESSION]: outcome('unresolved', {
        reason: 'off-stored-basis',
        offBasis: [
          {
            time: OLDER_SESSION,
            storedClose: 414,
            providerClose: 414,
            disputed: true,
            yahooClose: 1.035,
          },
        ],
      }),
    },
  });
  await run(setup, () => setup.basisIssues().length > 0);
  assert.deepEqual(setup.rebases, []);
  const [issue] = setup.basisIssues();
  assert.equal(issue!.kind, STORED_BASIS_DISPUTED);
  assert.deepEqual(issue!.details, {
    sessions: [
      {
        time: OLDER_SESSION,
        verdict: 'disputed',
        storedClose: 414,
        providerClose: 414,
        yahooClose: 1.035,
      },
    ],
    ratios: [1],
    factor: 'unknown',
    rule: BASIS_RULE_VERSION,
    rebaseRequestedAt: null,
    restarts: 0,
  });
  await eventually(() => setup.state.storedBasisProbe!.completed > 0);
  assert.equal(setup.state.storedBasisProbe!.mismatched, 0);
});

test('a charted stock is probed again an hour after a dispute, and a day after any other probe', async (context) => {
  const dispute = outcome('unresolved', {
    reason: 'off-stored-basis',
    offBasis: [
      {
        time: OLDER_SESSION,
        storedClose: 0.265,
        providerClose: 0.9926,
        disputed: true,
        yahooClose: 0.265,
      },
    ],
  });
  const reprobedAfter = async (answer: AuditOutcome, minutes: number): Promise<number> => {
    // FRGT before the open of 2026-12-22, the day of its split. The pass itself stays empty.
    const setup = fixture({
      charted: ['FRGT'],
      sessions: [OLDER_SESSION],
      answers: { [OLDER_SESSION]: answer },
    });
    let skippedMs = 0;
    const realNow = Date.now;
    context.mock.method(Date, 'now', () => realNow() + skippedMs);
    await run(
      setup,
      () => setup.state.storedBasisProbe?.completed === 1,
      async () => {
        skippedMs = minutes * 60_000;
        await delay(60);
      },
    );
    context.mock.restoreAll();
    return setup.probed.length;
  };
  assert.equal(await reprobedAfter(dispute, 50), 1);
  assert.equal(await reprobedAfter(dispute, 61), 2);
  assert.equal(await reprobedAfter(outcome('healthy'), 61), 1);
  assert.equal(await reprobedAfter(outcome('healthy'), 24 * 60 + 1), 2);
});

test('a charted stock that keeps failing does not hold the turns of the others', async () => {
  // Every session of AAA is unreadable; BBB and CCC are charted too, and the pass is empty.
  const setup = fixture({
    charted: ['AAA', 'BBB', 'CCC'],
    sessions: [OLDER_SESSION],
    failing: ['AAA'],
  });
  await run(setup, () => setup.probed.length >= 3);
  assert.deepEqual(setup.probed.slice(0, 3), ['AAA', 'BBB', 'CCC']);
  await eventually(() => setup.state.storedBasisProbe!.completed === 2);
  assert.equal(setup.state.storedBasisProbe!.failed, 1);
});

test('a probe that fails or gets no answer is counted, and the pass goes on and comes back', async () => {
  const setup = fixture({
    stocks: ['MSFT', 'SPY'],
    sessions: [OLDER_SESSION],
    pickFails: true,
  });
  await run(setup, () => setup.probed.length >= 3);
  assert.deepEqual(setup.probed.slice(0, 3), ['MSFT', 'SPY', 'MSFT']);
  assert.equal(setup.state.storedBasisProbe!.failed, 1);
  assert.equal(setup.state.failed, 0, 'the worker itself did not fail');

  // Both providers down: nothing was checked, so nothing is counted as completed.
  const unanswered = fixture({
    stocks: ['MSFT', 'SPY'],
    sessions: [OLDER_SESSION],
    answers: { [OLDER_SESSION]: outcome('unavailable', { reason: 'provider-error' }) },
  });
  await run(unanswered, () => unanswered.probed.length >= 3);
  assert.deepEqual(unanswered.probed.slice(0, 3), ['MSFT', 'SPY', 'MSFT']);
  assert.equal(unanswered.state.storedBasisProbe!.completed, 0);
  assert.equal(unanswered.state.storedBasisProbe!.lastCompletedAt, null);
  assert.ok(unanswered.state.storedBasisProbe!.failed >= 2);
});

test('probes start at least the spacing apart, and none is dropped for it', async () => {
  const setup = fixture({
    stocks: ['QQQ', 'SPY'],
    sessions: [OLDER_SESSION],
    overrides: { basisProbeSpacingMs: 300 },
  });
  const startedAt = Date.now();
  await run(setup, () => setup.probed.length === 2);
  assert.ok(Date.now() - startedAt >= 300);
  assert.deepEqual(setup.probed, ['QQQ', 'SPY']);
});

test('/status reports the probe, its spacing and where its pass is', async () => {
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
    basisProbeSpacingMs: 6_000,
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
      spacingMs: 6_000,
      completed: 0,
      mismatched: 0,
      failed: 0,
      lastCompletedAt: null,
      passSymbol: null,
    });
    state.storedBasisProbe = {
      completed: 41,
      mismatched: 2,
      failed: 1,
      lastCompletedAt: now,
      passSymbol: 'SNDK',
    };
    assert.deepEqual(await read(), {
      enabled: true,
      spacingMs: 6_000,
      completed: 41,
      mismatched: 2,
      failed: 1,
      lastCompletedAt: now,
      passSymbol: 'SNDK',
    });
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
