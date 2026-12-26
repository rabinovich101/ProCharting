import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  auditLakeConsistency,
  consistencyIssueKey,
  selectSipDailyOutliers,
  summarizeConsistency,
  type ConsistencyAuditOptions,
  type ConsistencyFinding,
  type SipDailySession,
} from '../src/lake-consistency.ts';
import type { QualityIssue } from '../src/types.ts';

const spyMonday = Date.parse('2026-02-02T14:30:00Z');
const spyWeek: ConsistencyFinding = {
  symbol: 'SPY',
  kind: 'period_extreme_mismatch',
  interval: '1w',
  period: '2026-02-02',
  time: Date.parse('2026-02-02T05:00:00Z'),
  evidence: { low: 675.79, dailyLow: 69.005 },
};

/** SPY's week as production held it on 2026-10-18, with the providers the sweep now reads. */
const spySipWeek: ConsistencyFinding = {
  ...spyWeek,
  evidence: {
    high: 696.96,
    low: 675.79,
    dailyHigh: 696.96,
    dailyLow: 69.005,
    dailyHighTime: Date.parse('2026-02-03T14:30:00Z'),
    dailyLowTime: spyMonday,
    dailyHighProvider: 'alpaca_sip',
    dailyLowProvider: 'alpaca_sip',
    sessions: 5,
  },
};

test('only a SIP daily extreme beyond its period is sent back through the extreme check', () => {
  const spyMonth: ConsistencyFinding = {
    ...spySipWeek,
    interval: '1M',
    period: '2026-02-01',
    time: Date.parse('2026-02-01T05:00:00Z'),
    evidence: { ...spySipWeek.evidence, high: 697.14, low: 675.78, dailyHigh: 697.14 },
  };
  const yahooDaily: ConsistencyFinding = {
    ...spySipWeek,
    symbol: 'CVX',
    evidence: { ...spySipWeek.evidence, dailyLowProvider: 'yahoo' },
  };
  // XLE 2024-09-02: the weekly bar reaches past its dailies, which the extreme check cannot judge.
  const periodBeyondDaily: ConsistencyFinding = {
    ...spySipWeek,
    symbol: 'XLE',
    evidence: {
      high: 90.94,
      low: 44.2,
      dailyHigh: 44.96,
      dailyLow: 44.2,
      dailyHighProvider: 'alpaca_sip',
      dailyLowProvider: 'alpaca_sip',
    },
  };
  // Its daily low sits under the week's by less than the tolerance: only the high is blamed.
  const tsla: ConsistencyFinding = {
    ...spySipWeek,
    symbol: 'TSLA',
    period: '2021-03-01',
    evidence: {
      high: 239.67,
      low: 179.83,
      dailyHigh: 291.31,
      dailyLow: 179.5,
      dailyHighTime: Date.parse('2021-03-04T14:30:00Z'),
      dailyLowTime: Date.parse('2021-03-05T14:30:00Z'),
      dailyHighProvider: 'alpaca_sip',
      dailyLowProvider: 'alpaca_sip',
    },
  };
  const closeMismatch: ConsistencyFinding = {
    ...spySipWeek,
    symbol: 'AMC',
    kind: 'period_close_mismatch',
  };
  assert.deepEqual(
    selectSipDailyOutliers([
      spySipWeek,
      spyMonth,
      yahooDaily,
      periodBeyondDaily,
      tsla,
      closeMismatch,
    ]),
    [
      { symbol: 'SPY', time: spyMonday },
      { symbol: 'TSLA', time: Date.parse('2021-03-04T14:30:00Z') },
    ],
  );
});

test('a week that holds more volume than its days is read again whole', () => {
  // KO's week of 2022-03-07 on 2026-12-19: rebuilt from the day Alpaca had completed, beside a stored
  // Tuesday that held the closing print alone.
  const koWeek: ConsistencyFinding = {
    symbol: 'KO',
    kind: 'period_volume_mismatch',
    interval: '1w',
    period: '2022-03-07',
    time: Date.parse('2022-03-07T05:00:00Z'),
    evidence: {
      volume: 134_862_982,
      dailyVolume: 107_442_093,
      firstDailyTime: Date.parse('2022-03-07T14:30:00Z'),
      lastDailyTime: Date.parse('2022-03-11T14:30:00Z'),
      sessions: 5,
    },
  };
  assert.deepEqual(selectSipDailyOutliers([koWeek, spySipWeek]), [
    {
      symbol: 'KO',
      time: Date.parse('2022-03-07T14:30:00Z'),
      lastTime: Date.parse('2022-03-11T14:30:00Z'),
    },
    { symbol: 'SPY', time: spyMonday },
  ]);
});

test('findings become one issue per series and kind; clean kinds of checked series resolve', () => {
  const spyMonth: ConsistencyFinding = {
    ...spyWeek,
    interval: '1M',
    period: '2026-02-01',
    time: Date.parse('2026-02-01T05:00:00Z'),
  };
  const { issues, resolvedKeys } = summarizeConsistency(['AAPL', 'SPY'], [spyWeek, spyMonth]);
  assert.deepEqual(issues, [
    {
      key: 'consistency:stocks:SPY:period_extreme_mismatch',
      kind: 'period_extreme_mismatch',
      venue: 'stocks',
      symbol: 'SPY',
      interval: '1d',
      details: {
        count: 2,
        samples: [
          { interval: '1w', period: '2026-02-02', time: spyWeek.time, low: 675.79, dailyLow: 69.005 },
          { interval: '1M', period: '2026-02-01', time: spyMonth.time, low: 675.79, dailyLow: 69.005 },
        ],
      },
    },
  ]);
  assert.deepEqual(resolvedKeys.sort(), [
    consistencyIssueKey('AAPL', 'duplicate_daily_session'),
    consistencyIssueKey('AAPL', 'period_close_mismatch'),
    consistencyIssueKey('AAPL', 'period_extreme_mismatch'),
    consistencyIssueKey('AAPL', 'period_volume_mismatch'),
    consistencyIssueKey('SPY', 'duplicate_daily_session'),
    consistencyIssueKey('SPY', 'period_close_mismatch'),
    consistencyIssueKey('SPY', 'period_volume_mismatch'),
  ]);
});

/** A lake of five daily series where SPY's week holds the SIP bad print. */
const fakeLake = (options: { timeouts?: number; code?: string } = {}) => {
  const universe = ['AAPL', 'AMC', 'QQQ', 'SPY', 'XLE'];
  const pages: string[] = [];
  const reads: string[][] = [];
  let timeouts = options.timeouts ?? 0;
  const db = {
    async query(sql: string, params: unknown[]) {
      if (sql.includes('from public.data_quality_jobs')) {
        const [after, limit] = params as [string, number];
        pages.push(after);
        const rows = universe.filter((symbol) => symbol > after).slice(0, limit);
        return { rows: rows.map((symbol) => ({ symbol })), rowCount: rows.length };
      }
      const symbols = params[0] as string[];
      reads.push(symbols);
      if (symbols.includes('SPY') && timeouts > 0) {
        timeouts -= 1;
        throw Object.assign(new Error('canceling statement due to statement timeout'), {
          code: options.code ?? '57014',
        });
      }
      const rows = symbols.includes('SPY')
        ? [{ ...spySipWeek, time: String(spySipWeek.time) }]
        : [];
      return { rows, rowCount: rows.length };
    },
  };
  return { db: db as never, pages, reads };
};

const recorder = () => {
  const saved: QualityIssue[] = [];
  const resolved: string[] = [];
  const pauses: number[] = [];
  const reverified: SipDailySession[] = [];
  const checkpoints: (string | null)[] = [];
  const options: ConsistencyAuditOptions = {
    batchSize: 2,
    pause: async (elapsed) => {
      pauses.push(elapsed);
    },
    save: async (issue) => {
      saved.push(issue);
    },
    resolve: async (keys) => {
      resolved.push(...keys);
    },
    reverify: async (session) => {
      reverified.push(session);
    },
    checkpoint: async (afterSymbol) => {
      checkpoints.push(afterSymbol);
    },
  };
  return { options, saved, resolved, pauses, reverified, checkpoints };
};

test('the sweep pages through every daily series in key order and pauses between batches', async () => {
  const lake = fakeLake();
  const { options, saved, resolved, pauses, reverified, checkpoints } = recorder();
  const summary = await auditLakeConsistency(lake.db, options);
  assert.deepEqual(lake.pages, ['', 'AMC', 'SPY']);
  assert.equal(pauses.length, 2);
  assert.deepEqual(summary, {
    series: 5,
    issues: 1,
    findings: {
      period_extreme_mismatch: 1,
      period_close_mismatch: 0,
      period_volume_mismatch: 0,
      duplicate_daily_session: 0,
    },
    reverified: 1,
  });
  assert.deepEqual(
    saved.map((issue) => issue.key),
    ['consistency:stocks:SPY:period_extreme_mismatch'],
  );
  assert.equal(saved[0]!.details.samples instanceof Array, true);
  assert.equal((saved[0]!.details.samples as { time: number }[])[0]!.time, spySipWeek.time);
  assert.equal(resolved.length, 5 * 4 - 1);
  assert.deepEqual(reverified, [{ symbol: 'SPY', time: spyMonday }]);
  // Each finished batch is recorded; a completed pass clears the position.
  assert.deepEqual(checkpoints, ['AMC', 'SPY', null]);
});

test('an interrupted pass resumes after the last batch it finished', async () => {
  const lake = fakeLake();
  const { options, checkpoints } = recorder();
  const summary = await auditLakeConsistency(lake.db, { ...options, resumeAfter: 'AMC' });
  assert.deepEqual(lake.pages, ['AMC', 'SPY']);
  assert.equal(summary.series, 3);
  assert.deepEqual(checkpoints, ['SPY', null]);
});

test('a batch read cut by the statement timeout is read again, up to three times', async () => {
  // Cold cache: the first two reads of SPY's batch time out, the third one answers.
  const cold = fakeLake({ timeouts: 2 });
  const first = recorder();
  const summary = await auditLakeConsistency(cold.db, first.options);
  assert.equal(summary.series, 5);
  assert.deepEqual(
    cold.reads.map((symbols) => symbols.join()),
    ['AAPL,AMC', 'QQQ,SPY', 'QQQ,SPY', 'QQQ,SPY', 'XLE'],
  );
  assert.deepEqual(first.reverified, [{ symbol: 'SPY', time: spyMonday }]);

  // A third timeout ends the pass; the recorded position makes the next pass start at that batch.
  const stuck = fakeLake({ timeouts: 3 });
  const second = recorder();
  await assert.rejects(auditLakeConsistency(stuck.db, second.options), { code: '57014' });
  assert.equal(stuck.reads.length, 4);
  assert.deepEqual(second.checkpoints, ['AMC']);
  assert.deepEqual(second.reverified, []);

  // Any other failure is not a cold cache: it ends the pass on the first read.
  const broken = fakeLake({ timeouts: 1, code: '42P01' });
  await assert.rejects(auditLakeConsistency(broken.db, recorder().options), { code: '42P01' });
  assert.equal(broken.reads.length, 2);
});
