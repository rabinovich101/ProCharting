import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { Db } from '../src/db.ts';
import {
  ProScriptScreenValidationError,
  createProScriptScreenApi,
} from '../src/proscript-screen.ts';
import { parseBacktestUniverse } from '../src/universe.ts';

const universe = parseBacktestUniverse(`# US-listed symbols (Yahoo-normalized), 3 total
AAPL
MSFT
STALE
`);

const row = (symbol: string, time: number, close: number) => ({
  symbol,
  time,
  open: close,
  high: close + 1,
  low: close - 1,
  close,
  volume: 1_000,
});

test('ProScript screens evaluate one selected rule on the best-covered common bar', async () => {
  const calls: Array<{ text: string; values: unknown[] }> = [];
  const db = {
    query: async (text: string, values: unknown[]) => {
      calls.push({ text, values });
      if (text.includes('count(*)::int as coverage')) {
        return { rowCount: 1, rows: [{ time: 4, coverage: 2 }] };
      }
      assert.match(text, /cross join lateral/);
      return {
        rowCount: 11,
        rows: [
          row('AAPL', 1, 10),
          row('AAPL', 2, 10),
          row('AAPL', 3, 12),
          row('AAPL', 4, 14),
          row('MSFT', 1, 10),
          row('MSFT', 2, 10),
          row('MSFT', 3, 10),
          row('MSFT', 4, 10),
          row('STALE', 1, 20),
          row('STALE', 2, 20),
          row('STALE', 3, 20),
        ],
      };
    },
  } as unknown as Db;
  const screens = createProScriptScreenApi(db, universe, { now: () => 86_400_099 });

  const result = await screens.scan({
    source: `strategy "MCP condition"
fast = sma(close, 2)
enter long when fast >= 12`,
    signal: 'enterLong',
    timeframe: '1d',
    requestedBars: 300,
    symbols: ['AAPL', 'MSFT', 'STALE'],
    sortBy: 'fast',
    direction: 'desc',
  });

  assert.equal(calls.length, 2);
  assert.deepEqual(calls[0]!.values, ['stocks', ['AAPL', 'MSFT', 'STALE'], '1d', 99]);
  assert.equal(result.asOf, 4);
  assert.deepEqual(result.coverage, {
    withHistory: 3,
    atAsOf: 2,
    evaluated: 2,
    insufficientBars: 0,
    failed: 0,
  });
  assert.equal(result.matched, 1);
  assert.equal(result.rows[0]!.symbol, 'AAPL');
  assert.equal(result.rows[0]!.values.fast, 13);
  assert.deepEqual(result.rows[0]!.matchingRuleLines, [3]);
});

test('ProScript screens reject unknown signals, sort series and oversized universes', async () => {
  const db = {
    query: async () => assert.fail('validation must happen before database work'),
  } as unknown as Db;
  const screens = createProScriptScreenApi(db, universe);
  const source = 'strategy "test"\nenter long when close > 0';

  await assert.rejects(
    screens.scan({ source, signal: 'exitLong', symbols: ['AAPL'] }),
    (error) =>
      error instanceof ProScriptScreenValidationError && /does not declare/.test(error.message),
  );
  await assert.rejects(
    screens.scan({ source, sortBy: 'missing', symbols: ['AAPL'] }),
    /Unknown series: missing/,
  );
  await assert.rejects(
    screens.scan({ source, symbols: Array.from({ length: 3_001 }, (_, index) => `T${index}`) }),
    /1 to 3,000/,
  );
});

test('ProScript screens never select a still-forming monthly candle', async () => {
  const now = Date.UTC(2026, 7, 21, 12);
  const db = {
    query: async (_text: string, values: unknown[]) => {
      assert.equal(values[3], Date.UTC(2026, 7, 1) - 1);
      return { rowCount: 0, rows: [] };
    },
  } as unknown as Db;
  const screens = createProScriptScreenApi(db, universe, { now: () => now });
  const result = await screens.scan({
    source: 'strategy "monthly"\nenter long when close > 0',
    timeframe: '1M',
    symbols: ['AAPL'],
  });
  assert.equal(result.asOf, null);
  assert.equal(result.coverage.evaluated, 0);
});
