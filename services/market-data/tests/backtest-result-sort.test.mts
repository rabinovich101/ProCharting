import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';

import {
  BACKTEST_ENGINE_VERSION,
  BACKTEST_MAX_BARS,
  BACKTEST_RESULT_SORTS,
  BACKTEST_TRADE_SORTS,
  getBacktestResults,
  isBacktestResultSort,
  type BacktestResultSort,
} from '../src/backtests.ts';
import { INTERVALS } from '../src/intervals.ts';
import {
  BACKTESTER_MAX_BARS,
  BACKTESTER_RESULT_SORTS,
  BACKTESTER_TIMEFRAMES,
  BACKTESTER_TRADE_SORTS,
} from '../../../app/procharts/lib/mcp/backtesterVocabulary.ts';
import type { Db } from '../src/db.ts';

const RUN_ID = '11111111-1111-4111-8111-111111111111';
const SOURCE = 'strategy "test"\nenter long when close > 0';

const storedRunRow = (): Record<string, unknown> => ({
  id: RUN_ID,
  scope: 'selected',
  status: 'completed',
  strategy_language: 'proscript',
  strategy_source: SOURCE,
  strategy_hash: createHash('sha256').update(SOURCE).digest('hex'),
  engine_version: BACKTEST_ENGINE_VERSION,
  timeframe: '1d',
  requested_bars: 100,
  start_time: null,
  end_before: null,
  as_of: 123_456,
  universe_version: 'test-version',
  target_count: 1,
  completed_count: 1,
  succeeded_count: 1,
  failed_count: 0,
  summary: null,
  error: null,
  cancel_requested_at: null,
  lease_owner: null,
  lease_expires_at: null,
  created_at: new Date('2026-01-01T00:00:00.000Z'),
  started_at: null,
  completed_at: null,
  targets: ['AAPL'],
});

/** Captures the page statement (the one that is not the run lookup or the count). */
const capturingDb = (seen: string[]): Db =>
  ({
    query: async (text: string) => {
      if (text.includes('select * from public.strategy_backtest_runs')) {
        return { rowCount: 1, rows: [storedRunRow()] };
      }
      if (!text.includes('count(*)')) seen.push(text);
      return { rowCount: 0, rows: [] };
    },
  }) as unknown as Db;

const orderClause = (sql: string): string => sql.match(/order by ([^]*?)\n\s*offset/)![1]!.trim();

test('every sortable result column maps to one fixed expression and nothing else does', async () => {
  const columns = Object.keys(BACKTEST_RESULT_SORTS) as BacktestResultSort[];
  assert.deepEqual(columns, [
    'ordinal',
    'symbol',
    'barsUsed',
    'netProfit',
    'netReturnPercent',
    'buyAndHoldReturnPercent',
    'maxDrawdownPercent',
    'totalTrades',
    'winRatePercent',
    'exposurePercent',
    'profitFactor',
  ]);
  // This whitelist is the only thing between a query string and an `order by`,
  // so nothing outside it may pass — including inherited object keys.
  for (const candidate of [
    '',
    'metrics',
    'netReturnPercent desc, 1',
    'NETRETURNPERCENT',
    'toString',
    '__proto__',
  ]) {
    assert.equal(isBacktestResultSort(candidate), false, candidate);
  }
  for (const column of columns) assert.equal(isBacktestResultSort(column), true);

  const seen: string[] = [];
  const db = capturingDb(seen);
  for (const column of columns) {
    await getBacktestResults(db, RUN_ID, 0, 1, '', null, column, 'asc');
  }
  for (const [index, column] of columns.entries()) {
    assert.equal(
      orderClause(seen[index]!),
      `${BACKTEST_RESULT_SORTS[column]} asc nulls last, target.ordinal asc`,
      column,
    );
  }
});

test('an infinite profit factor sorts above every finite one', async () => {
  const seen: string[] = [];
  await getBacktestResults(capturingDb(seen), RUN_ID, 0, 1, '', null, 'profitFactor', 'desc');
  const clause = orderClause(seen[0]!);
  // A plain cast would read the stored `null` that stands in for an infinite
  // factor and bury the best symbols underneath every finite one.
  assert.match(clause, /when 'infinite' then 'Infinity'::double precision/);
  // "No trades" is not "a profit factor of zero" — it belongs with the nulls.
  assert.match(clause, /when 'undefined' then null/);
});

test('queued and errored symbols sink in both directions', async () => {
  for (const direction of ['asc', 'desc'] as const) {
    const seen: string[] = [];
    await getBacktestResults(
      capturingDb(seen),
      RUN_ID,
      0,
      1,
      '',
      null,
      'maxDrawdownPercent',
      direction,
    );
    assert.equal(
      orderClause(seen[0]!),
      `${BACKTEST_RESULT_SORTS.maxDrawdownPercent} ${direction} nulls last, target.ordinal asc`,
    );
  }
});

test('an unsorted results page keeps target order and leaves the count statement alone', async () => {
  const statements: string[] = [];
  const db = {
    query: async (text: string) => {
      if (text.includes('select * from public.strategy_backtest_runs')) {
        return { rowCount: 1, rows: [storedRunRow()] };
      }
      statements.push(text);
      return { rowCount: 1, rows: [{ count: 0 }] };
    },
  } as unknown as Db;

  const unsorted = await getBacktestResults(db, RUN_ID, 0, 25);
  assert.equal(orderClause(statements[1]!), 'target.ordinal asc');
  assert.equal(unsorted.sort, null);
  assert.equal(unsorted.direction, 'asc');

  // The `/backtester` page sends no sort at all, so its count query must not
  // have moved.
  const countSql = statements[0]!;
  await getBacktestResults(db, RUN_ID, 0, 25, '', null, 'netReturnPercent', 'desc');
  assert.equal(statements[2], countSql);
});

test('a sorted results page echoes its sort', async () => {
  const seen: string[] = [];
  const page = await getBacktestResults(
    capturingDb(seen),
    RUN_ID,
    0,
    25,
    '',
    'success',
    'netReturnPercent',
    'desc',
  );
  assert.equal(page.sort, 'netReturnPercent');
  assert.equal(page.direction, 'desc');
  assert.equal(page.statusFilter, 'success');
});

test('the MCP vocabulary matches the service whitelists it duplicates', () => {
  // `app/procharts` cannot import from this service — different tsconfig,
  // different runtime, and the stdio bundler only aliases `@/` into the app. The
  // MCP tool schemas therefore restate these lists, and this is what keeps the
  // restatement honest.
  assert.equal(BACKTESTER_MAX_BARS, BACKTEST_MAX_BARS);
  assert.deepEqual([...BACKTESTER_RESULT_SORTS], Object.keys(BACKTEST_RESULT_SORTS));
  assert.deepEqual([...BACKTESTER_TRADE_SORTS], Object.keys(BACKTEST_TRADE_SORTS));
  assert.deepEqual([...BACKTESTER_TIMEFRAMES], [...INTERVALS]);
});
