import assert from 'node:assert/strict';
import { test } from 'node:test';

import { createPostgresBacktestExportSource } from '../src/backtest-export.ts';
import type { Db } from '../src/db.ts';

const runId = '11111111-1111-4111-8111-111111111111';

interface QueryCall {
  sql: string;
  values: readonly unknown[];
}

const createMockDb = (
  respond: (call: QueryCall, index: number) => readonly unknown[],
): {
  db: Db;
  queryCalls: QueryCall[];
  connectCalls: () => number;
} => {
  const queryCalls: QueryCall[] = [];
  let connectCallCount = 0;
  const db = {
    connect: () => {
      connectCallCount += 1;
      throw new Error('Export pagination must not reserve a dedicated database connection.');
    },
    query: async (sql: string, values: readonly unknown[] = []) => {
      const call = { sql, values };
      queryCalls.push(call);
      return { rows: [...respond(call, queryCalls.length - 1)] };
    },
  } as unknown as Db;

  return { db, queryCalls, connectCalls: () => connectCallCount };
};

const resultRow = (ordinal: number, symbol: string) => ({
  bars_used: 250,
  error: null,
  history_end: 1_735_603_200_000,
  history_start: 1_704_067_200_000,
  metrics: {
    buyAndHoldReturnPercent: 4,
    maxDrawdownPercent: -2,
    netProfitPercent: 10,
    profitFactor: 1.5,
    totalTrades: 1,
    winRatePercent: 100,
  },
  ordinal,
  status: 'success',
  symbol,
});

const tradePayload = () => ({
  entryPrice: 100,
  entryTime: 1_704_067_200_000,
  exitPrice: 101,
  exitReason: 'target',
  exitTime: 1_704_153_600_000,
  netPnl: 0.9,
  quantity: 1,
  side: 'long',
  totalCommission: 0.1,
});

const tradeRow = (targetOrdinal: number, tradeOrdinal: number, symbol: string) => ({
  symbol,
  target_ordinal: targetOrdinal,
  trade: tradePayload(),
  trade_ordinal: tradeOrdinal,
});

const collect = async <Row,>(rows: AsyncIterable<Row>): Promise<Row[]> => {
  const collected: Row[] = [];
  for await (const row of rows) collected.push(row);
  return collected;
};

test('Postgres export source pages results and trades with deterministic keyset queries', async () => {
  const resultPages = new Map<number, readonly unknown[]>([
    [-1, [resultRow(0, 'AAPL'), resultRow(2, 'MSFT')]],
    [2, [resultRow(5, 'NVDA')]],
    [5, []],
  ]);
  const tradePages = new Map<string, readonly unknown[]>([
    ['-1:-1', [tradeRow(0, 0, 'AAPL'), tradeRow(0, 2, 'AAPL')]],
    ['0:2', [tradeRow(2, 0, 'MSFT')]],
    ['2:0', []],
  ]);
  const mock = createMockDb(({ sql, values }) => {
    if (sql.includes('left join public.strategy_backtest_results')) {
      const afterOrdinal = Number(values[1]);
      assert.ok(resultPages.has(afterOrdinal), `Unexpected result cursor ${afterOrdinal}.`);
      return resultPages.get(afterOrdinal)!;
    }
    if (sql.includes('from public.strategy_backtest_trades as trade')) {
      const cursor = `${String(values[1])}:${String(values[2])}`;
      assert.ok(tradePages.has(cursor), `Unexpected trade cursor ${cursor}.`);
      return tradePages.get(cursor)!;
    }
    assert.fail(`Unexpected export query: ${sql}`);
  });
  const source = createPostgresBacktestExportSource(mock.db, runId);
  const signal = new AbortController().signal;

  const results = await collect(source.results(signal));
  const trades = await collect(source.trades(signal));

  assert.deepEqual(
    results.map(({ ordinal, symbol }) => ({ ordinal, symbol })),
    [
      { ordinal: 0, symbol: 'AAPL' },
      { ordinal: 2, symbol: 'MSFT' },
      { ordinal: 5, symbol: 'NVDA' },
    ],
  );
  assert.deepEqual(
    trades.map(({ symbol, tradeOrdinal }) => ({ symbol, tradeOrdinal })),
    [
      { symbol: 'AAPL', tradeOrdinal: 0 },
      { symbol: 'AAPL', tradeOrdinal: 2 },
      { symbol: 'MSFT', tradeOrdinal: 0 },
    ],
  );

  const resultCalls = mock.queryCalls.filter((call) =>
    call.sql.includes('left join public.strategy_backtest_results'),
  );
  assert.deepEqual(
    resultCalls.map(({ values }) => values),
    [
      [runId, -1, 1_000],
      [runId, 2, 1_000],
      [runId, 5, 1_000],
    ],
  );
  for (const { sql } of resultCalls) {
    assert.match(sql, /target\.ordinal > \$2/u);
    assert.match(sql, /order by target\.ordinal asc/u);
  }

  const tradeCalls = mock.queryCalls.filter((call) =>
    call.sql.includes('from public.strategy_backtest_trades as trade'),
  );
  assert.deepEqual(
    tradeCalls.map(({ values }) => values),
    [
      [runId, -1, -1, 1_000],
      [runId, 0, 2, 1_000],
      [runId, 2, 0, 1_000],
    ],
  );
  for (const { sql } of tradeCalls) {
    assert.match(sql, /\(target\.ordinal, trade\.trade_ordinal\) > \(\$2, \$3\)/u);
    assert.match(sql, /order by target\.ordinal asc, trade\.trade_ordinal asc/u);
  }
  assert.equal(mock.connectCalls(), 0, 'pool.query should be used without a dedicated client');
});

test('aborting between result pages prevents another database query', async () => {
  const mock = createMockDb(({ sql, values }) => {
    assert.ok(sql.includes('left join public.strategy_backtest_results'));
    if (values[1] === -1) return [resultRow(0, 'AAPL')];
    assert.fail('The next result page must not be queried after cancellation.');
  });
  const source = createPostgresBacktestExportSource(mock.db, runId);
  const controller = new AbortController();
  const iterator = source.results(controller.signal)[Symbol.asyncIterator]();

  assert.deepEqual(await iterator.next(), {
    done: false,
    value: {
      bars: 250,
      buyHoldReturnPercent: 4,
      error: null,
      excessReturnPercent: 6,
      historyEnd: 1_735_603_200_000,
      historyStart: 1_704_067_200_000,
      maxDrawdownPercent: -2,
      netReturnPercent: 10,
      ordinal: 0,
      profitFactor: 1.5,
      status: 'success',
      symbol: 'AAPL',
      totalTrades: 1,
      winRatePercent: 100,
    },
  });
  controller.abort();

  await assert.rejects(iterator.next(), { name: 'AbortError' });
  assert.equal(mock.queryCalls.length, 1);
  assert.equal(mock.connectCalls(), 0);
});

test('aborting between trade pages prevents another database query', async () => {
  const mock = createMockDb(({ sql, values }) => {
    assert.ok(sql.includes('from public.strategy_backtest_trades as trade'));
    if (values[1] === -1 && values[2] === -1) return [tradeRow(0, 0, 'AAPL')];
    assert.fail('The next trade page must not be queried after cancellation.');
  });
  const source = createPostgresBacktestExportSource(mock.db, runId);
  const controller = new AbortController();
  const iterator = source.trades(controller.signal)[Symbol.asyncIterator]();

  assert.equal((await iterator.next()).value?.tradeOrdinal, 0);
  controller.abort();

  await assert.rejects(iterator.next(), { name: 'AbortError' });
  assert.equal(mock.queryCalls.length, 1);
  assert.equal(mock.connectCalls(), 0);
});

test('malformed stored trade payload fails export instead of omitting the row', async () => {
  const malformed = tradeRow(0, 0, 'AAPL');
  malformed.trade = { ...malformed.trade, exitReason: '' };
  const mock = createMockDb(({ sql }) => {
    assert.ok(sql.includes('from public.strategy_backtest_trades as trade'));
    return [malformed];
  });
  const source = createPostgresBacktestExportSource(mock.db, runId);

  await assert.rejects(
    collect(source.trades(new AbortController().signal)),
    /Stored backtest trade AAPL #0 has an invalid payload\./u,
  );
  assert.equal(mock.queryCalls.length, 1);
});

test('non-advancing result pagination fails explicitly', async () => {
  const mock = createMockDb(({ sql }) => {
    assert.ok(sql.includes('left join public.strategy_backtest_results'));
    return [resultRow(-1, 'AAPL')];
  });
  const source = createPostgresBacktestExportSource(mock.db, runId);

  await assert.rejects(
    collect(source.results(new AbortController().signal)),
    /Backtest result export pagination did not advance\./u,
  );
  assert.equal(mock.queryCalls.length, 1);
});

test('non-advancing trade pagination fails explicitly', async () => {
  const mock = createMockDb(({ sql }) => {
    assert.ok(sql.includes('from public.strategy_backtest_trades as trade'));
    return [tradeRow(-1, -1, 'AAPL')];
  });
  const source = createPostgresBacktestExportSource(mock.db, runId);

  await assert.rejects(
    collect(source.trades(new AbortController().signal)),
    /Backtest trade export pagination did not advance\./u,
  );
  assert.equal(mock.queryCalls.length, 1);
});
