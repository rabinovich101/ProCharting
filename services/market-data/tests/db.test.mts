import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  clearSeriesUnavailable,
  findRecentEmptyWindowCoveringEnd,
  getIngestionState,
  healthCheck,
  logFetchWindow,
  upsertCandles,
  updateIngestionState,
  wasWindowFetchedRecently,
  type Db,
} from '../src/db.ts';

test('candle upserts reject invalid rows before SQL and preserve zero volume', async () => {
  const calls: Array<{ text: string; values: unknown[] }> = [];
  const db = {
    query: async (text: string, values: unknown[]) => {
      calls.push({ text, values });
      return { rowCount: 1, rows: [] };
    },
  } as unknown as Db;
  const valid = {
    time: 1_700_000_000_000,
    open: 100,
    high: 102,
    low: 99,
    close: 101,
    volume: 0,
  };

  await assert.rejects(
    upsertCandles(db, 'stocks', 'AAPL', '1d', [valid, { ...valid, high: 100 }]),
    /Invalid candle.*high must be greater than or equal/,
  );
  assert.equal(calls.length, 0, 'the whole invalid batch is rejected before issuing SQL');

  assert.equal(await upsertCandles(db, 'stocks', 'AAPL', '1d', [valid]), 1);
  assert.deepEqual(calls[0]!.values[8], [0]);
});

test('readiness verifies market-data and durable backtest schema', async () => {
  const queries: string[] = [];
  const db = {
    query: async (text: string) => {
      queries.push(text);
      return text.includes('pg_catalog.pg_constraint')
        ? {
            rowCount: 1,
            rows: [
              {
                all_timeframes_ready: true,
                date_windows_ready: true,
                large_bar_windows_ready: true,
                strategy_language_column_ready: true,
                lowered_source_column_ready: true,
                strategy_languages_ready: true,
                python_scope_ready: true,
                python_lowering_ready: true,
                python_engine_ready: true,
              },
            ],
          }
        : { rowCount: 0, rows: [] };
    },
  } as unknown as Db;

  assert.equal(await healthCheck(db), true);
  for (const relation of [
    'strategy_backtest_runs',
    'strategy_backtest_targets',
    'strategy_backtest_results',
    'strategy_backtest_trades',
    'market_candles',
    'market_fetch_windows',
    'market_ingestion_state',
  ]) {
    assert.match(queries[0]!, new RegExp(`public\\.${relation}`));
  }
  assert.match(queries[0]!, /run\.engine_version/);
  assert.match(queries[0]!, /run\.strategy_language/);
  assert.match(queries[0]!, /run\.strategy_source/);
  assert.match(queries[0]!, /run\.lowered_strategy_source/);
  assert.match(queries[0]!, /run\.start_time/);
  assert.match(queries[0]!, /run\.end_before/);
  assert.match(queries[0]!, /trade\.trade_ordinal/);
  assert.match(queries[0]!, /trade\.trade/);
  assert.match(queries[1]!, /strategy_backtest_runs_full_daily/);
  assert.match(queries[1]!, /strategy_backtest_runs_date_window/);
  assert.match(queries[1]!, /strategy_backtest_runs_bars_v2/);
  assert.match(queries[1]!, /strategy_backtest_runs_language/);
  assert.match(queries[1]!, /strategy_backtest_runs_python_selected_scope/);
  assert.match(queries[1]!, /strategy_backtest_runs_lowered_source/);
  assert.match(queries[1]!, /strategy_backtest_runs_language_engine/);
  assert.match(queries[1]!, /contype = 'c'/);
  assert.match(queries[1]!, /convalidated/);
  assert.match(queries[1]!, /canonical_definition/);
  assert.match(queries[1]!, /strategy_language_column_ready/);
  assert.match(queries[1]!, /lowered_source_column_ready/);
  assert.match(queries[1]!, /is_nullable = 'NO'/);
  assert.match(queries[1]!, /canonical_default = '''proscript'''/);

  const nullableStrategyLanguageDb = {
    query: async (text: string) =>
      text.includes('pg_catalog.pg_constraint')
        ? {
            rowCount: 1,
            rows: [
              {
                all_timeframes_ready: true,
                date_windows_ready: true,
                large_bar_windows_ready: true,
                strategy_language_column_ready: false,
                lowered_source_column_ready: true,
                strategy_languages_ready: true,
                python_scope_ready: true,
                python_lowering_ready: true,
                python_engine_ready: true,
              },
            ],
          }
        : { rowCount: 0, rows: [] },
  } as unknown as Db;
  assert.equal(await healthCheck(nullableStrategyLanguageDb), false);

  const staleMigrationDb = {
    query: async (text: string) =>
      text.includes('pg_catalog.pg_constraint')
        ? {
            rowCount: 1,
            rows: [
              {
                all_timeframes_ready: false,
                date_windows_ready: true,
                large_bar_windows_ready: true,
                strategy_language_column_ready: true,
                lowered_source_column_ready: true,
                strategy_languages_ready: true,
                python_scope_ready: true,
                python_lowering_ready: true,
                python_engine_ready: true,
              },
            ],
          }
        : { rowCount: 0, rows: [] },
  } as unknown as Db;
  assert.equal(await healthCheck(staleMigrationDb), false);

  const missingDateWindowDb = {
    query: async (text: string) =>
      text.includes('pg_catalog.pg_constraint')
        ? {
            rowCount: 1,
            rows: [
              {
                all_timeframes_ready: true,
                date_windows_ready: false,
                large_bar_windows_ready: true,
                strategy_language_column_ready: true,
                lowered_source_column_ready: true,
                strategy_languages_ready: true,
                python_scope_ready: true,
                python_lowering_ready: true,
                python_engine_ready: true,
              },
            ],
          }
        : { rowCount: 0, rows: [] },
  } as unknown as Db;
  assert.equal(await healthCheck(missingDateWindowDb), false);

  const missingLargeBarWindowDb = {
    query: async (text: string) =>
      text.includes('pg_catalog.pg_constraint')
        ? {
            rowCount: 1,
            rows: [
              {
                all_timeframes_ready: true,
                date_windows_ready: true,
                large_bar_windows_ready: false,
                strategy_language_column_ready: true,
                lowered_source_column_ready: true,
                strategy_languages_ready: true,
                python_scope_ready: true,
                python_lowering_ready: true,
                python_engine_ready: true,
              },
            ],
          }
        : { rowCount: 0, rows: [] },
  } as unknown as Db;
  assert.equal(await healthCheck(missingLargeBarWindowDb), false);

  const missingStrategyLanguageConstraintDb = {
    query: async (text: string) =>
      text.includes('pg_catalog.pg_constraint')
        ? {
            rowCount: 1,
            rows: [
              {
                all_timeframes_ready: true,
                date_windows_ready: true,
                large_bar_windows_ready: true,
                strategy_language_column_ready: true,
                lowered_source_column_ready: true,
                strategy_languages_ready: false,
                python_scope_ready: true,
                python_lowering_ready: true,
                python_engine_ready: true,
              },
            ],
          }
        : { rowCount: 0, rows: [] },
  } as unknown as Db;
  assert.equal(await healthCheck(missingStrategyLanguageConstraintDb), false);

  const missingPythonScopeConstraintDb = {
    query: async (text: string) =>
      text.includes('pg_catalog.pg_constraint')
        ? {
            rowCount: 1,
            rows: [
              {
                all_timeframes_ready: true,
                date_windows_ready: true,
                large_bar_windows_ready: true,
                strategy_language_column_ready: true,
                lowered_source_column_ready: true,
                strategy_languages_ready: true,
                python_scope_ready: false,
                python_lowering_ready: true,
                python_engine_ready: true,
              },
            ],
          }
        : { rowCount: 0, rows: [] },
  } as unknown as Db;
  assert.equal(await healthCheck(missingPythonScopeConstraintDb), false);

  const missingPythonLoweringConstraintDb = {
    query: async (text: string) =>
      text.includes('pg_catalog.pg_constraint')
        ? {
            rowCount: 1,
            rows: [
              {
                all_timeframes_ready: true,
                date_windows_ready: true,
                large_bar_windows_ready: true,
                strategy_language_column_ready: true,
                lowered_source_column_ready: true,
                strategy_languages_ready: true,
                python_scope_ready: true,
                python_lowering_ready: false,
                python_engine_ready: true,
              },
            ],
          }
        : { rowCount: 0, rows: [] },
  } as unknown as Db;
  assert.equal(await healthCheck(missingPythonLoweringConstraintDb), false);

  const missingPythonEngineConstraintDb = {
    query: async (text: string) =>
      text.includes('run_constraints')
        ? {
            rowCount: 1,
            rows: [
              {
                all_timeframes_ready: true,
                date_windows_ready: true,
                large_bar_windows_ready: true,
                strategy_language_column_ready: true,
                lowered_source_column_ready: true,
                strategy_languages_ready: true,
                python_scope_ready: true,
                python_lowering_ready: true,
                python_engine_ready: false,
              },
            ],
          }
        : { rowCount: 0, rows: [] },
  } as unknown as Db;
  assert.equal(await healthCheck(missingPythonEngineConstraintDb), false);

  const failingDb = {
    query: async () => {
      throw new Error('missing relation');
    },
  } as unknown as Db;
  assert.equal(await healthCheck(failingDb), false);
});

test('fetch-window cooldowns and writes carry provider provenance', async () => {
  const calls: Array<{ text: string; values: unknown[] }> = [];
  const db = {
    query: async (text: string, values: unknown[]) => {
      calls.push({ text, values });
      return {
        rowCount: 1,
        rows: [{ window_start: 100, window_end: 200 }],
      };
    },
  } as unknown as Db;

  assert.equal(
    await wasWindowFetchedRecently(db, 'stocks', 'AAPL', '1m', 'alpaca', 100, 200, 1_000),
    true,
  );
  assert.equal(calls[0]!.values[3], 'alpaca');
  assert.match(calls[0]!.text, /provider = \$4/);

  assert.deepEqual(
    await findRecentEmptyWindowCoveringEnd(db, 'stocks', 'AAPL', '1m', 'yahoo', 200, 1_000),
    { start: 100, end: 200 },
  );
  assert.equal(calls[1]!.values[3], 'yahoo');
  assert.match(calls[1]!.text, /provider = \$4/);

  await logFetchWindow(db, 'stocks', 'AAPL', '1m', 'alpaca', 100, 200, 2);
  assert.equal(calls[2]!.values[3], 'alpaca');
  assert.match(calls[2]!.text, /on conflict \(venue, symbol, interval, provider,/);
});

test('ingestion state never infers contiguous progress from global candle extrema', async () => {
  let queryText = '';
  const db = {
    query: async (text: string) => {
      queryText = text;
      return {
        rowCount: 0,
        rows: [],
      };
    },
  } as unknown as Db;

  const state = await getIngestionState(db, 'stocks', 'AAPL', '1d');
  assert.equal(state.oldestTime, null);
  assert.equal(state.newestTime, null);
  assert.equal(state.tailContiguous, true);
  assert.doesNotMatch(queryText, /market_candles/);
});

test('ingestion bounds merge only across provider-certified connected coverage', async () => {
  const calls: Array<{ text: string; values: unknown[] }> = [];
  let rowCount = 0;
  const db = {
    query: async (text: string, values: unknown[]) => {
      calls.push({ text, values });
      return { rowCount, rows: rowCount > 0 ? [{ '?column?': 1 }] : [] };
    },
  } as unknown as Db;

  assert.equal(
    await updateIngestionState(db, 'stocks', 'AAPL', '1m', 190, 200, 150, 210, 60_000),
    false,
  );
  assert.deepEqual(calls[0]!.values, ['stocks', 'AAPL', '1m', 190, 200, 150, 210, 60_000]);
  assert.match(calls[0]!.text, /\$6 <= greatest\(/);
  assert.match(calls[0]!.text, /when market_ingestion_state\.tail_contiguous/);
  assert.match(calls[0]!.text, /market_ingestion_state\.tail_cursor/);
  assert.match(calls[0]!.text, /\$7 >= market_ingestion_state\.oldest_time - \$8/);

  rowCount = 1;
  assert.equal(
    await updateIngestionState(db, 'stocks', 'AAPL', '1m', 190, 200, 150, 210, 60_000),
    true,
  );
});

test('clearing an unavailable marker leaves ingestion bounds untouched', async () => {
  let queryText = '';
  const db = {
    query: async (text: string) => {
      queryText = text;
      return { rowCount: 1, rows: [] };
    },
  } as unknown as Db;

  await clearSeriesUnavailable(db, 'stocks', 'AAPL', '1d');
  assert.match(queryText, /set unavailable_until = null/);
  assert.doesNotMatch(queryText, /oldest_time\s*=/);
  assert.doesNotMatch(queryText, /newest_time\s*=/);
});
