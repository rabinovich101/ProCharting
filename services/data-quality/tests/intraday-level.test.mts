import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { test } from 'node:test';
import { config } from '../src/config.ts';
import {
  buildIntradayLevelIssue,
  INTRADAY_LEVEL_MISMATCH,
  planLevelWindows,
  type OffLevelSeries,
} from '../src/intraday-level.ts';
import type { AuditOutcome, WorkerState } from '../src/types.ts';
import { QualityWorker } from '../src/worker.ts';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
// SIP's history reaches back to 2020-07-27 for a lake with Alpaca access.
process.env.ALPACA_API_KEY = 'test-key';
process.env.ALPACA_SECRET_KEY = 'test-secret';

/** Weekday sessions up to 2026-11-25, newest first, keyed at 14:30 UTC. */
const sessionsBack = (count: number): number[] => {
  const times: number[] = [];
  for (let time = Date.UTC(2026, 10, 25, 14, 30); times.length < count; time -= DAY) {
    const weekday = new Date(time).getUTCDay();
    if (weekday !== 0 && weekday !== 6) times.push(time);
  }
  return times;
};
const offSeries = (
  interval: OffLevelSeries['interval'],
  offTimes: number[],
  overrides: Partial<OffLevelSeries> = {},
): OffLevelSeries => ({
  venue: 'stocks',
  symbol: 'ABTS',
  interval,
  sessions: 1_611,
  offTimes,
  dailyClose: 2.517,
  intradayClose: 0.1115,
  ...overrides,
});
const NOW = Date.UTC(2026, 11, 23, 14);

test('the windows hold whole sessions, newest first, and pass over the right stretches', () => {
  const times = sessionsBack(300);
  // Two stretches of ABTS's hourly bars, with a year between them that was right.
  const offTimes = [...times.slice(0, 40), ...times.slice(290)];
  const windows = planLevelWindows(offSeries('1h', offTimes), NOW);
  assert.deepEqual(
    windows.map(({ start, end }) => [start, end]),
    [
      [times[39]! - 9.5 * HOUR, times[0]! + 14.5 * HOUR - 1],
      [times[299]! - 9.5 * HOUR, times[290]! + 14.5 * HOUR - 1],
    ],
  );
});

test('a window stays inside what one audit can ask for, down to the oldest off session', () => {
  const times = sessionsBack(1_200);
  for (const [interval, longestDays] of [
    ['1m', 2.2],
    ['5m', 10.7],
    ['1h', 128],
    // Built from half-hour bars: an audit's own 512 to 1,536 days can take longer than it may.
    ['4h', 200],
    ['8h', 200],
    ['12h', 200],
  ] as const) {
    const windows = planLevelWindows(offSeries(interval, times), NOW);
    assert.ok(
      windows.every(({ start, end }) => end - start <= longestDays * DAY),
      interval,
    );
    const covered = times.filter((time) =>
      windows.some(({ start, end }) => time - 9.5 * HOUR >= start && time + 10.5 * HOUR <= end),
    );
    assert.equal(covered.length, times.length, interval);
    assert.ok(windows.every(({ end }, index) => index === 0 || end < windows[index - 1]!.start));
  }
});

test('a window ends now at the latest, on a session that is still running after hours', () => {
  const today = Date.UTC(2026, 11, 22, 14, 30);
  const [window] = planLevelWindows(offSeries('5m', [today]), today + 7 * HOUR);
  assert.deepEqual(window, { start: today - 9.5 * HOUR, end: today + 7 * HOUR });
});

test('the issue names every series that is still off, with both closes of its newest session', () => {
  const [newest, , oldest] = sessionsBack(3);
  assert.deepEqual(buildIntradayLevelIssue('ABTS', [offSeries('1h', sessionsBack(3))]), {
    key: 'intraday-level:stocks:ABTS',
    kind: INTRADAY_LEVEL_MISMATCH,
    venue: 'stocks',
    symbol: 'ABTS',
    details: {
      series: [
        {
          venue: 'stocks',
          interval: '1h',
          sessions: 1_611,
          offSessions: 3,
          newestOffTime: newest,
          oldestOffTime: oldest,
          dailyClose: 2.517,
          intradayClose: 0.1115,
        },
      ],
    },
  });
});

const outcome = (status: AuditOutcome['status'], reason?: string): AuditOutcome => ({
  status,
  checked: 1,
  missing: 0,
  changed: 0,
  remaining: 0,
  nextCursor: null,
  details: reason === undefined ? {} : { reason },
});

/** Levels as the database would return them. An error is thrown, for the stock or for one series. */
type Found = (OffLevelSeries | [OffLevelSeries, Error])[] | Error;

/**
 * A worker over an in-memory database that takes some turns of the level check. `found` holds what each
 * comparison of a stock returns in turn, the last one for good.
 */
const runTurns = async (
  found: Record<string, Found[]>,
  answer: (interval: string) => AuditOutcome,
  {
    turns = 1,
    charted = [] as string[],
    moved = undefined as string | undefined,
    /** What the clock moves on from one turn to the next. */
    turnMs = 0,
  } = {},
) => {
  const realNow = Date.now;
  // The windows depend on the time: one ends where what Yahoo keeps of its bars begins.
  let clockOffset = NOW - realNow();
  Date.now = () => realNow() + clockOffset;
  const audits: { symbol: string; interval: string; venue: string; start: number; end: number }[] =
    [];
  const saved: { key: string; kind: string }[] = [];
  const resolved: string[] = [];
  const claims: number[] = [];
  const compared: string[] = [];
  const cursors: (string | null)[] = [];
  /** The levels the running comparison of each stock returns, series by series. */
  const levels = new Map<string, Exclude<Found, Error>>();
  let cursor: string | null = null;
  let isMoveAudited = moved === undefined;
  let isMoveClaimed = isMoveAudited;
  const db = {
    async query(sql: string, params: unknown[] = []) {
      const rowsOf = (rows: unknown[]) => ({ rows, rowCount: rows.length });
      if (sql.includes('insert into public.data_quality_leases')) {
        const [name, durationMs] = params as [string, number];
        // The day of the split is audited before the first turn.
        if (name !== 'intraday-level' || !isMoveAudited || claims.length === turns) {
          return rowsOf([]);
        }
        if (claims.length > 0) clockOffset += turnMs;
        claims.push(durationMs);
        return rowsOf([{}]);
      }
      if (sql.includes('select cursor from')) return rowsOf([{ cursor }]);
      if (sql.includes('update public.data_quality_leases set cursor')) {
        cursor = params[1] as string | null;
        cursors.push(cursor);
      }
      if (sql.includes('from public.market_fetch_windows')) {
        return rowsOf(charted.map((symbol) => ({ symbol })));
      }
      if (sql.includes('select symbol from public.data_quality_jobs')) {
        const next = Object.keys(found).find((symbol) => symbol > String(params[0]));
        return rowsOf(next === undefined ? [] : [{ symbol: next }]);
      }
      if (sql.includes('select venue, interval from public.data_quality_jobs')) {
        const symbol = String(params[0]);
        compared.push(symbol);
        const answers = found[symbol] ?? [[]];
        const next = answers.length > 1 ? answers.shift()! : answers[0]!;
        if (next instanceof Error) throw next;
        levels.set(symbol, next);
        return rowsOf(
          next.map((entry) => {
            const { venue, interval } = Array.isArray(entry) ? entry[0] : entry;
            return { venue, interval };
          }),
        );
      }
      if (sql.includes('with days as materialized')) {
        const [symbol, venue, interval] = params as string[];
        const entry = levels.get(symbol!)!.find((candidate) => {
          const series = Array.isArray(candidate) ? candidate[0] : candidate;
          return series.venue === venue && series.interval === interval;
        })!;
        if (Array.isArray(entry)) throw entry[1];
        const series = entry;
        return rowsOf([
          {
            sessions: series.sessions,
            // The driver returns a bigint array as text.
            off_times: series.offTimes.map(String),
            daily_close: series.dailyClose,
            intraday_close: series.intradayClose,
          },
        ]);
      }
      if (sql.includes('for update skip locked') && !isMoveClaimed) {
        isMoveClaimed = true;
        return rowsOf([
          {
            venue: 'stocks',
            symbol: moved,
            interval: '1d',
            mode: 'tail',
            cursor: null,
            attempts: 0,
          },
        ]);
      }
      if (sql.includes('update public.data_quality_jobs set cursor')) return rowsOf([{}]);
      if (sql.includes('insert into public.data_quality_issues')) {
        saved.push({ key: String(params[0]), kind: String(params[2]) });
      }
      if (sql.includes('update public.data_quality_issues'))
        resolved.push(...(params[0] as string[]));
      return rowsOf([]);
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
      basisProbeEnabled: false,
      pollMs: 1,
      intradayLevelSpacingMs: 1,
      intradayLevelMs: 5 * 60_000,
    },
    state,
    {
      candles: (async (
        _db: unknown,
        job: { symbol: string; interval: string; venue: string; mode: string },
        audit: { window?: { start: number; end: number } },
      ) => {
        const { symbol, interval, venue } = job;
        if (interval === '1d') {
          isMoveAudited = true;
          return { ...outcome('repaired'), changed: 250 };
        }
        assert.equal(job.mode, 'history');
        audits.push({ symbol, interval, venue, ...audit.window! });
        return answer(interval);
      }) as never,
      scanner: (async () => ({ checked: 0, queued: 0, issues: [], complete: true })) as never,
    },
  );
  worker.start();
  const deadline = realNow() + 5_000;
  while (cursors.length < turns && realNow() < deadline) await delay(5);
  await worker.stop();
  Date.now = realNow;
  const isLevelKey = (key: string): boolean => key.startsWith('intraday-level:');
  return {
    audits,
    saved: saved.filter(({ key }) => isLevelKey(key)),
    resolved: resolved.filter(isLevelKey),
    claims,
    compared,
    cursors,
  };
};

test('a turn audits every off stretch, resolves what came right and reports the rest', async () => {
  const offTimes = sessionsBack(3);
  const hourly = offSeries('1h', offTimes);
  const extended = offSeries('5m', offTimes, { venue: 'stocks_extended' });
  const pass = await runTurns(
    {
      ABTS: [[hourly, extended], []],
      CLEAN: [[]],
      STUCK: [[hourly], [hourly]],
    },
    () => outcome('repaired'),
    { turns: 4 },
  );
  assert.deepEqual(
    pass.audits.map(({ symbol, venue, interval }) => [symbol, venue, interval]),
    [
      ['ABTS', 'stocks', '1h'],
      ['ABTS', 'stocks_extended', '5m'],
      ['STUCK', 'stocks', '1h'],
    ],
  );
  assert.deepEqual(pass.resolved, ['intraday-level:stocks:ABTS', 'intraday-level:stocks:CLEAN']);
  assert.deepEqual(pass.saved, [
    { key: 'intraday-level:stocks:STUCK', kind: INTRADAY_LEVEL_MISMATCH },
  ]);
  // One stock a turn; past the last one the pass starts over.
  assert.deepEqual(pass.cursors, ['ABTS', 'CLEAN', 'STUCK', null]);
  assert.deepEqual([...new Set(pass.claims)], [5 * 60_000]);
});

test('neither a window that changes nothing nor a failing stock ends the pass', async () => {
  // The newest stretch stays off for good, and a split left the older one behind.
  const minute = offSeries('1m', sessionsBack(4));
  const hourly = offSeries('1h', sessionsBack(10));
  const pass = await runTurns(
    { AAOG: [[minute, hourly], [minute]], BROKEN: [new Error('canceling statement')], LAST: [[]] },
    (interval) => outcome(interval === '1m' ? 'healthy' : 'repaired'),
    { turns: 3 },
  );
  assert.deepEqual(
    pass.audits.map(({ interval }) => interval),
    [...planLevelWindows(minute, NOW).map(() => '1m'), '1h'],
  );
  assert.ok(pass.audits.length > 2);
  assert.deepEqual(pass.compared, ['AAOG', 'AAOG', 'BROKEN', 'LAST']);
  assert.deepEqual(pass.resolved, ['intraday-level:stocks:LAST']);
  assert.deepEqual(pass.cursors, ['AAOG', 'BROKEN', 'LAST']);
});

test('a stock whose days an audit has moved goes first, then the charted ones, each once', async () => {
  const stocks = { AAA: [[]], BBB: [[]], CCC: [[]], SKYD: [[]] };
  const pass = await runTurns(stocks, () => outcome('repaired'), {
    turns: 3,
    charted: ['CCC', 'SKYD', 'ONLYDAYS'],
    moved: 'SKYD',
  });
  assert.deepEqual(pass.compared, [
    // The first turn. A stock without an intraday series has nothing to compare.
    'SKYD',
    'CCC',
    'ONLYDAYS',
    'AAA',
    // Still charted, and compared a moment ago: the pass goes on.
    'BBB',
    'CCC',
  ]);
});

test('a charted stock comes again after an hour, or after a day where nothing could be repaired', async () => {
  const offTimes = sessionsBack(3);
  const pass = await runTurns(
    {
      FINE: [[]],
      STUCK: [[offSeries('1h', offTimes)]],
      WDC: [[offSeries('4h', offTimes)], []],
    },
    (interval) => outcome(interval === '4h' ? 'repaired' : 'healthy'),
    { turns: 4, charted: ['FINE', 'STUCK', 'WDC'], turnMs: 9 * HOUR },
  );
  const compared = (symbol: string) => pass.compared.filter((entry) => entry === symbol).length;
  assert.equal(compared('FINE'), 4);
  // Twice around its repair, then on every turn.
  assert.equal(compared('WDC'), 5);
  // Before and after its audits: on the first turn, and when the pass reaches it on the second. It stays
  // charted, and is not due again.
  assert.equal(compared('STUCK'), 4);
});

test('what fails costs its own series: a comparison, an audit, a provider without an answer', async () => {
  const offTimes = sessionsBack(10);
  const [minute, five, hourly, fourHours] = (['1m', '5m', '1h', '4h'] as const).map((interval) =>
    offSeries(interval, offTimes),
  ) as [OffLevelSeries, OffLevelSeries, OffLevelSeries, OffLevelSeries];
  const pass = await runTurns(
    { AAOG: [[[hourly, new Error('statement timeout')], minute, five, fourHours], [minute]] },
    (interval) => {
      if (interval === '1m') return outcome('unavailable', 'provider-error');
      if (interval === '5m') throw new Error('canceling statement');
      return outcome('repaired');
    },
  );
  // Ten sessions of 1m and 5m bars are several windows each; the first one ends them.
  assert.deepEqual(
    pass.audits.map(({ interval }) => interval),
    ['1m', '5m', '5m', '5m', '4h'],
  );
  assert.deepEqual(pass.cursors, ['AAOG']);
  assert.equal(pass.saved.length, 1);
});

test('a window repaired but for a row no provider serves right does not end its series', async () => {
  const series = offSeries('1m', sessionsBack(10));
  const pass = await runTurns({ AAOG: [[series], []] }, () => ({
    ...outcome('unresolved', 'provider-invalid-candles'),
    changed: 300,
  }));
  assert.equal(pass.audits.length, planLevelWindows(series, NOW).length);
});

test('a window that is overtaken or fails is asked again, three times at most', async (context) => {
  const logged: Record<string, unknown>[] = [];
  context.mock.method(process.stderr, 'write', (line: string) => {
    logged.push(JSON.parse(line));
    return true;
  });
  const timeout = Object.assign(new Error('canceling statement due to statement timeout'), {
    code: '57014',
  });
  /** What the first tries of a series' window end in: another write, or the busy disk. */
  const tries: Record<string, (AuditOutcome | Error)[]> = {
    '1h': Array(2).fill(outcome('unresolved', 'concurrent-change')),
    '4h': [timeout],
    '5m': Array(9).fill(outcome('unresolved', 'concurrent-change')),
    '15m': Array(9).fill(timeout),
  };
  const pass = await runTurns(
    {
      AAOG: [
        (['1h', '4h', '5m', '15m'] as const).map((interval) =>
          offSeries(interval, sessionsBack(3)),
        ),
        [],
      ],
    },
    (interval) => {
      const next = tries[interval]!.shift() ?? outcome('repaired');
      if (next instanceof Error) throw next;
      return next;
    },
  );
  const triesOf = (interval: string) =>
    pass.audits.filter((audit) => audit.interval === interval).length;
  assert.deepEqual(['1h', '4h', '5m', '15m'].map(triesOf), [3, 2, 3, 3]);
  // The outcome in the turn's own line has no reason for a failure; these lines do.
  const failures = logged.filter(({ event }) => event === 'intraday_level_failed');
  assert.deepEqual(
    failures.map(({ series, errorCode }) => [series, errorCode]),
    ['4h', '15m', '15m', '15m'].map((interval) => [`stocks:AAOG:${interval}`, '57014']),
  );
});
