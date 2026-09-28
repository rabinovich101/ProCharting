import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  auditLakeConsistency,
  consistencyIssueKey,
  summarizeConsistency,
  type ConsistencyFinding,
} from '../src/lake-consistency.ts';
import type { QualityIssue } from '../src/types.ts';

const spyWeek: ConsistencyFinding = {
  symbol: 'SPY',
  kind: 'period_extreme_mismatch',
  interval: '1w',
  period: '2026-02-02',
  time: Date.parse('2026-02-02T05:00:00Z'),
  evidence: { low: 675.79, dailyLow: 69.005 },
};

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
    consistencyIssueKey('SPY', 'duplicate_daily_session'),
    consistencyIssueKey('SPY', 'period_close_mismatch'),
  ]);
});

test('the sweep pages through every daily series in key order and pauses between batches', async () => {
  const universe = ['AAPL', 'AMC', 'QQQ', 'SPY', 'XLE'];
  const pages: string[] = [];
  const db = {
    async query(sql: string, params: unknown[]) {
      if (sql.includes('from public.data_quality_jobs')) {
        const [after, limit] = params as [string, number];
        pages.push(after);
        const rows = universe.filter((symbol) => symbol > after).slice(0, limit);
        return { rows: rows.map((symbol) => ({ symbol })), rowCount: rows.length };
      }
      const symbols = params[0] as string[];
      const rows = symbols.includes('SPY') ? [{ ...spyWeek, time: String(spyWeek.time) }] : [];
      return { rows, rowCount: rows.length };
    },
  };
  const saved: QualityIssue[] = [];
  const resolved: string[] = [];
  const pauses: number[] = [];
  const summary = await auditLakeConsistency(db as never, {
    now: Date.parse('2026-09-28T18:00:00Z'),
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
  });
  assert.deepEqual(pages, ['', 'AMC', 'SPY']);
  assert.equal(pauses.length, 2);
  assert.deepEqual(summary, {
    series: 5,
    issues: 1,
    findings: { period_extreme_mismatch: 1, period_close_mismatch: 0, duplicate_daily_session: 0 },
  });
  assert.deepEqual(
    saved.map((issue) => issue.key),
    ['consistency:stocks:SPY:period_extreme_mismatch'],
  );
  assert.equal(saved[0]!.details.samples instanceof Array, true);
  assert.equal((saved[0]!.details.samples as { time: number }[])[0]!.time, spyWeek.time);
  assert.equal(resolved.length, 5 * 3 - 1);
});
