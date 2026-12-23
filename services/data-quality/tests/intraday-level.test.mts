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
    // Built from half-hour bars: an audit's own 512 to 1,536 days need several pages of them.
    ['4h', 400],
    ['8h', 400],
    ['12h', 400],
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

/**
 * A worker over an in-memory database that runs one level pass. `found` holds what each read of a
 * stock's levels returns in turn; an error is thrown.
 */
const runPass = async (
  found: Record<string, (OffLevelSeries[] | Error)[]>,
  answer: (interval: string) => AuditOutcome,
) => {
  const audits: { symbol: string; interval: string; venue: string; start: number; end: number }[] =
    [];
  const saved: { key: string; kind: string }[] = [];
  const resolved: string[] = [];
  const leases: [string, number][] = [];
  let isPassClaimed = false;
  const reads: string[] = [];
  const db = {
    async query(sql: string, params: unknown[] = []) {
      if (sql.includes('insert into public.data_quality_leases')) {
        const [name, durationMs] = params as [string, number];
        if (name !== 'intraday-level') return { rows: [], rowCount: 0 };
        // The claim, and the cadence booked after the pass.
        const isClaim = sql.includes('returning 1');
        if (isClaim && isPassClaimed) return { rows: [], rowCount: 0 };
        isPassClaimed = true;
        leases.push([name, durationMs]);
        return { rows: [{}], rowCount: 1 };
      }
      if (sql.includes('select distinct symbol from public.data_quality_jobs')) {
        const rows = Object.keys(found).map((symbol) => ({ symbol }));
        return { rows, rowCount: rows.length };
      }
      if (sql.includes('with series as materialized')) {
        const symbol = String(params[0]);
        reads.push(symbol);
        const next = found[symbol]!.shift()!;
        if (next instanceof Error) throw next;
        const rows = next.map((series) => ({
          venue: series.venue,
          interval: series.interval,
          sessions: series.sessions,
          // The driver returns a bigint array as text.
          off_times: series.offTimes.map(String),
          daily_close: series.dailyClose,
          intraday_close: series.intradayClose,
        }));
        return { rows, rowCount: rows.length };
      }
      if (sql.includes('insert into public.data_quality_issues')) {
        saved.push({ key: String(params[0]), kind: String(params[2]) });
      }
      if (sql.includes('update public.data_quality_issues'))
        resolved.push(...(params[0] as string[]));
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
      basisProbeEnabled: false,
      pollMs: 1,
      intradayLevelSpacingMs: 1,
      intradayLevelMs: 6 * HOUR,
    },
    state,
    {
      candles: (async (
        _db: unknown,
        job: { symbol: string; interval: string; venue: string; mode: string },
        audit: { window: { start: number; end: number } },
      ) => {
        assert.equal(job.mode, 'history');
        const { symbol, interval, venue } = job;
        audits.push({ symbol, interval, venue, ...audit.window });
        return answer(interval);
      }) as never,
      scanner: (async () => ({ checked: 0, queued: 0, issues: [], complete: true })) as never,
    },
  );
  worker.start();
  const deadline = Date.now() + 5_000;
  // The cadence is booked when the pass is through.
  while (leases.length < 2 && Date.now() < deadline) await delay(5);
  await worker.stop();
  const isLevelKey = (key: string): boolean => key.startsWith('intraday-level:');
  return {
    audits,
    saved: saved.filter(({ key }) => isLevelKey(key)),
    resolved: resolved.filter(isLevelKey),
    leases,
    reads,
  };
};

test('the pass audits every off stretch, resolves what came right and reports the rest', async () => {
  const offTimes = sessionsBack(3);
  const hourly = offSeries('1h', offTimes);
  const extended = offSeries('5m', offTimes, { venue: 'stocks_extended' });
  const pass = await runPass(
    {
      ABTS: [[hourly, extended], []],
      CLEAN: [[]],
      STUCK: [[hourly], [hourly]],
    },
    () => outcome('repaired'),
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
  // Claimed for an hour, and booked for its cadence once it is through.
  assert.deepEqual(pass.leases, [
    ['intraday-level', HOUR],
    ['intraday-level', 6 * HOUR],
  ]);
});

test('a window that changes nothing ends its series, and a failing stock ends nothing', async () => {
  const minute = offSeries('1m', sessionsBack(10));
  const hourly = offSeries('1h', sessionsBack(10));
  const pass = await runPass(
    { AAOG: [[minute, hourly], [minute]], BROKEN: [new Error('canceling statement')], LAST: [[]] },
    (interval) => outcome(interval === '1m' ? 'healthy' : 'repaired'),
  );
  // Ten sessions of 1m bars are five windows or more; the days beside them are the ones left behind.
  assert.deepEqual(
    pass.audits.map(({ interval }) => interval),
    ['1m', '1h'],
  );
  assert.deepEqual(pass.reads, ['AAOG', 'AAOG', 'BROKEN', 'LAST']);
  assert.deepEqual(pass.resolved, ['intraday-level:stocks:LAST']);
  assert.equal(pass.leases.length, 2);
});

test('a window a live chart overtakes is asked again, three times at most', async () => {
  const conflicts: Record<string, number> = { '1h': 2, '5m': 9 };
  const pass = await runPass(
    {
      AAOG: [[offSeries('1h', sessionsBack(3)), offSeries('5m', sessionsBack(3))], []],
    },
    (interval) =>
      (conflicts[interval] = conflicts[interval]! - 1) >= 0
        ? outcome('unresolved', 'concurrent-change')
        : outcome('repaired'),
  );
  assert.deepEqual(
    pass.audits.map(({ interval }) => interval),
    ['1h', '1h', '1h', '5m', '5m', '5m'],
  );
});
