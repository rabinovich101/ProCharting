import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import pg from 'pg';
import {
  applyAdjustmentRepair,
  applyAdjustmentRepairWithEpoch,
  MAX_ADJUSTMENT_REPAIR_ROWS,
  parseAdjustmentRepairArgs,
  planAdjustmentRepair,
  repairCandleAdjustments,
  stageAdjustmentRepair,
  type AdjustmentRepairDependencies,
  type AdjustmentRepairKey,
} from '../src/repair-candle-adjustments.ts';
import type { SourcedCandle } from '../src/types.ts';

const key: AdjustmentRepairKey = { symbol: 'HON', interval: '1d' };
const time = Date.UTC(2023, 1, 1, 14, 30);
const candle = (overrides: Partial<SourcedCandle> = {}): SourcedCandle => ({
  time,
  open: 200,
  high: 204,
  low: 198,
  close: 202,
  volume: 1_000,
  sourceProvider: 'alpaca_sip',
  ...overrides,
});
const corrected = candle({ open: 100, high: 102, low: 99, close: 101, volume: 2_000 });

const dependencies = (
  stored: SourcedCandle[] = [candle()],
  fetched: SourcedCandle[] = [corrected],
): AdjustmentRepairDependencies => ({
  load: async (_key, afterTime, limit) =>
    stored.filter((row) => row.time > afterTime).slice(0, limit),
  fetch: async () => fetched,
  apply: async () => {
    throw new Error('Unexpected write');
  },
  audit: async () => {},
  sleep: async () => {},
});

test('canonical SIP replaces every existing source without weakening fallback priority', () => {
  for (const sourceProvider of ['legacy', 'external', 'yahoo', 'alpaca_sip'] as const) {
    const before = candle({ sourceProvider });
    assert.deepEqual(planAdjustmentRepair([before], [corrected]).replacements, [
      { before, after: corrected },
    ]);
  }
});

test('an unavailable key on a later page prevents every write in the series', async () => {
  const stored = Array.from({ length: 1_001 }, (_, index) => candle({ time: time + index }));
  const deps = dependencies(
    stored,
    stored.slice(0, -1).map((row) => ({ ...corrected, time: row.time })),
  );
  let writes = 0;
  deps.apply = async () => {
    writes += 1;
    return [];
  };
  const summary = await repairCandleAdjustments([key], deps, true);
  assert.equal(summary.checked, 1_001);
  assert.equal(summary.changed, 1_000);
  assert.equal(summary.unavailable, 1);
  assert.equal(summary.applied, 0);
  assert.equal(writes, 0);
});

test('more than 50k mixed-source rows are audited before one atomic series apply', async () => {
  const count = 50_001;
  const stored = Array.from({ length: count }, (_, index) =>
    candle({
      time: time + index * 60_000,
      sourceProvider: index % 3 === 0 ? 'alpaca_sip' : index % 3 === 1 ? 'yahoo' : 'legacy',
    }),
  );
  const deps = dependencies();
  deps.load = async (_key, afterTime, limit) =>
    stored.slice(
      Math.max(0, Math.floor((afterTime - time) / 60_000) + 1),
      Math.max(0, Math.floor((afterTime - time) / 60_000) + 1) + limit,
    );
  deps.fetch = async (_key, start, end) =>
    stored
      .slice((start - time) / 60_000, (end - time) / 60_000 + 1)
      .map((row) => ({ ...corrected, time: row.time }));
  let audited = 0;
  let writes = 0;
  deps.audit = async (event) => {
    if (event.type === 'planned') audited += (event.replacements as unknown[]).length;
  };
  deps.apply = async (_key, replacements) => {
    writes += 1;
    assert.equal(audited, count);
    assert.equal(replacements.length, count);
    return replacements.map(({ before }) => before.time);
  };
  const summary = await repairCandleAdjustments([{ ...key, interval: '1m' }], deps, true);
  assert.equal(summary.checked, count);
  assert.equal(summary.applied, count);
  assert.equal(writes, 1);
});

test('staging limit refuses an oversized series before any write', async () => {
  const deps = dependencies();
  const count = MAX_ADJUSTMENT_REPAIR_ROWS + 1;
  deps.load = async (_key, afterTime, limit) => {
    const offset = Math.max(0, Math.floor((afterTime - time) / 60_000) + 1);
    return Array.from({ length: Math.max(0, Math.min(limit, count - offset)) }, (_, index) =>
      candle({ time: time + (offset + index) * 60_000 }),
    );
  };
  deps.fetch = async (_key, start, end) =>
    Array.from({ length: (end - start) / 60_000 + 1 }, (_, index) =>
      candle({ time: start + index * 60_000 }),
    );
  await assert.rejects(stageAdjustmentRepair({ ...key, interval: '1m' }, deps), /staging limit/);
});

test('a shared staging budget counts consumed sparse rows without charging reloaded suffixes', async () => {
  const stored = [0, 1, 2].map((offset) => candle({ time: time + offset * 20_000 * 60_000 }));
  const deps = dependencies(stored, stored);
  const target: AdjustmentRepairKey = { ...key, interval: '1m' };
  assert.equal((await stageAdjustmentRepair(target, deps, 3)).checked, 3);
  await assert.rejects(stageAdjustmentRepair(target, deps, 2), /2-row repair staging limit/);
});

test('repair replaces mixed-source historical split prices and preserves corrected anchors', () => {
  const yahoo = candle({ time: time + 1, sourceProvider: 'yahoo' });
  const external = candle({ time: time + 2, sourceProvider: 'external' });
  const legacy = candle({ time: time + 3, sourceProvider: 'legacy' });
  const stored = [candle(), yahoo, external, legacy, { ...corrected, time: time + 4 }];
  const fetched = stored.map((row) => ({
    ...corrected,
    time: row.time,
    sourceProvider:
      row.sourceProvider === 'alpaca_sip' ? ('alpaca_sip' as const) : ('yahoo' as const),
  }));
  const plan = planAdjustmentRepair(stored, fetched);
  assert.deepEqual(plan, {
    replacements: stored.slice(0, 4).map((before, index) => ({ before, after: fetched[index] })),
    unavailableTimes: [],
    unchanged: 1,
  });
  assert.deepEqual(planAdjustmentRepair(fetched, fetched), {
    replacements: [],
    unavailableTimes: [],
    unchanged: 5,
  });
});

test('missing, fallback, invalid and ambiguous responses never overwrite stored SIP keys', () => {
  const stored = [0, 1, 2, 3].map((offset) => candle({ time: time + offset }));
  const plan = planAdjustmentRepair(stored, [
    candle({ time: time + 1, sourceProvider: 'yahoo' }),
    candle({ time: time + 2, high: 1 }),
    candle({ time: time + 3 }),
    candle({ time: time + 3 }),
    candle({ time: time + 4 }),
  ]);
  assert.deepEqual(plan, {
    replacements: [],
    unavailableTimes: stored.map((row) => row.time),
    unchanged: 0,
  });
});

test('dry run audits original and replacement tuples without writing or filling additional keys', async () => {
  const events: Record<string, unknown>[] = [];
  const deps = dependencies([candle()], [corrected, candle({ time: time + 1 })]);
  deps.audit = async (event) => {
    events.push(event);
  };
  const summary = await repairCandleAdjustments([key], deps);
  assert.equal(summary.checked, 1);
  assert.equal(summary.changed, 1);
  assert.equal(summary.applied, 0);
  assert.deepEqual(events[0], {
    type: 'planned',
    key,
    replacements: [{ before: candle(), after: corrected }],
    unavailableTimes: [],
    unchanged: 0,
  });
});

test('apply waits for durable audit and records concurrent changes without overwriting them', async () => {
  const order: string[] = [];
  const deps = dependencies();
  deps.audit = async (event) => {
    order.push(String(event.type));
  };
  deps.apply = async (_key, replacements) => {
    assert.deepEqual(order, ['planned']);
    assert.equal(replacements.length, 1);
    order.push('write');
    return [];
  };
  const summary = await repairCandleAdjustments([key], deps, true);
  assert.equal(summary.changed, 1);
  assert.equal(summary.applied, 0);
  assert.equal(summary.conflicts, 1);
  assert.deepEqual(order, ['planned', 'write', 'applied', 'series-complete']);
});

test('audit failure prevents writes and provider failure does not stop other series', async () => {
  const deps = dependencies();
  deps.audit = async (event) => {
    if (event.type === 'planned') throw new Error('Disk full');
  };
  let writes = 0;
  deps.apply = async () => {
    writes += 1;
    return [];
  };
  const auditFailure = await repairCandleAdjustments([key], deps, true);
  assert.equal(auditFailure.failed, 1);
  assert.equal(writes, 0);

  const next = dependencies();
  next.fetch = async (series) => {
    if (series.symbol === 'HON') throw new Error('Provider unavailable');
    return [corrected];
  };
  const summary = await repairCandleAdjustments([key, { ...key, symbol: 'AAPL' }], next);
  assert.equal(summary.series, 2);
  assert.equal(summary.failed, 1);
  assert.equal(summary.changed, 1);
});

test('sparse intraday keys use bounded windows so a 10k-bar response cannot truncate a target', async () => {
  const stored = [candle(), candle({ time: time + 20_000 * 60_000 })];
  const windows: number[][] = [];
  const deps = dependencies(stored, stored);
  deps.fetch = async (_key, start, end) => {
    windows.push([start, end]);
    return stored;
  };
  const summary = await repairCandleAdjustments([{ ...key, interval: '1m' }], deps);
  assert.deepEqual(
    windows,
    stored.map((row) => [row.time, row.time]),
  );
  assert.equal(summary.checked, 2);
  assert.equal(summary.unavailable, 0);
});

test('atomic update locks original providers and tuples and requires every target to match', async () => {
  const queries: { sql: string; values: unknown[] }[] = [];
  const db = {
    query: async (sql: string, values: unknown[]) => {
      queries.push({ sql, values });
      return { rows: [{ time }] };
    },
  };
  assert.deepEqual(
    await applyAdjustmentRepair(db as never, key, [{ before: candle(), after: corrected }]),
    [time],
  );
  assert.equal(queries.length, 1);
  assert.match(queries[0].sql, /update public\.market_candles/);
  assert.match(queries[0].sql, /existing\.venue = 'stocks'/);
  assert.match(queries[0].sql, /existing\.source_provider = incoming\.old_provider/);
  assert.match(queries[0].sql, /for update of existing/);
  assert.match(
    queries[0].sql,
    /\(select count\(\*\) from matched\) = cardinality\(\$3::bigint\[\]\)/,
  );
  assert.match(queries[0].sql, /source_provider = incoming\.provider/);
  assert.match(
    queries[0].sql,
    /is not distinct from row\(incoming\.old_o, incoming\.old_h, incoming\.old_l,/,
  );
  assert.deepEqual(queries[0].values, [
    'HON',
    '1d',
    [time],
    [200],
    [204],
    [198],
    [202],
    [1_000],
    [100],
    [102],
    [99],
    [101],
    [2_000],
    ['alpaca_sip'],
    ['alpaca_sip'],
  ]);
});

test('database write boundary refuses source downgrades, key changes and invalid tuples', async () => {
  const db = {
    query: async () => {
      throw new Error('Database must not be reached');
    },
  };
  for (const replacement of [
    {
      before: candle({ sourceProvider: 'yahoo' }),
      after: { ...corrected, sourceProvider: 'legacy' as const },
    },
    { before: candle(), after: { ...corrected, sourceProvider: 'yahoo' as const } },
    { before: candle(), after: { ...corrected, time: time + 1 } },
    { before: candle(), after: { ...corrected, high: 1 } },
  ]) {
    await assert.rejects(applyAdjustmentRepair(db as never, key, [replacement]), /invalid stock/);
  }
});

test('CLI defaults to dry-run and requires an audit file for writes', () => {
  assert.deepEqual(parseAdjustmentRepairArgs([]), {
    apply: false,
    symbols: null,
    auditFile: undefined,
  });
  assert.deepEqual(
    parseAdjustmentRepairArgs(['--symbols=hon,AAPL', '--apply', '--audit-file=/tmp/repair.jsonl']),
    {
      apply: true,
      symbols: ['HON', 'AAPL'],
      auditFile: '/tmp/repair.jsonl',
    },
  );
  assert.throws(() => parseAdjustmentRepairArgs(['--apply']), /requires --audit-file/);
  assert.throws(() => parseAdjustmentRepairArgs(['--symbols=HON,']), /comma-separated/);
  assert.throws(() => parseAdjustmentRepairArgs(['--apply=true']), /malformed/);
  assert.throws(() => parseAdjustmentRepairArgs(['--symbols=HON', '--symbols=AAPL']), /Duplicate/);
});

test('PostgreSQL repairs all sources atomically and publishes the epoch with the same commit', async (context) => {
  const connectionString = process.env.ADJUSTMENT_REPAIR_TEST_DATABASE_URL;
  if (!connectionString) {
    context.skip('ADJUSTMENT_REPAIR_TEST_DATABASE_URL must name an isolated test database.');
    return;
  }
  const db = new pg.Pool({ connectionString });
  try {
    await db.query(`create table public.market_candles (
      venue text, symbol text, interval text, time bigint,
      open float8, high float8, low float8, close float8, volume float8,
      source_provider text, primary key (venue, symbol, interval, time)
    )`);
    await db.query(`create table public.stock_adjustment_state (
      symbol text primary key, signature text, epoch bigint default 0,
      checked_at timestamptz, pending boolean default false,
      lease_token text, lease_expires_at timestamptz
    )`);
    const stored = [
      candle({ sourceProvider: 'legacy' }),
      candle({ time: time + 1, sourceProvider: 'yahoo' }),
      candle({ time: time + 2 }),
    ];
    for (const row of stored) {
      await db.query('insert into public.market_candles values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)', [
        'stocks',
        'MNST',
        '1d',
        row.time,
        row.open,
        row.high,
        row.low,
        row.close,
        row.volume,
        row.sourceProvider,
      ]);
    }
    const repairKey: AdjustmentRepairKey = { symbol: 'MNST', interval: '1d' };
    const replacements = stored.map((before) => ({
      before,
      after: { ...corrected, time: before.time },
    }));
    const writer = await db.connect();
    const repairer = await db.connect();
    await writer.query('begin');
    await writer.query('update public.market_candles set close = close + 1 where time = $1', [
      time + 1,
    ]);
    const {
      rows: [{ pid }],
    } = await repairer.query('select pg_backend_pid() as pid');
    const pendingRepair = applyAdjustmentRepair(repairer, repairKey, replacements);
    try {
      const deadline = Date.now() + 5_000;
      let waiting = false;
      while (!waiting && Date.now() < deadline) {
        const activity = await db.query(
          'select wait_event_type from pg_stat_activity where pid = $1',
          [pid],
        );
        waiting = activity.rows[0]?.wait_event_type === 'Lock';
        if (!waiting) await delay(5);
      }
      assert.equal(waiting, true, 'Repair must wait for the concurrent row writer.');
      await writer.query('commit');
      assert.deepEqual(await pendingRepair, []);
    } finally {
      await writer.query('rollback');
      await pendingRepair;
      writer.release();
      repairer.release();
    }
    assert.deepEqual(await applyAdjustmentRepairWithEpoch(db, repairKey, replacements), []);
    assert.equal(
      (await db.query('select count(*)::int as count from public.market_candles where open = 200'))
        .rows[0].count,
      3,
    );
    assert.equal(
      (await db.query('select count(*)::int as count from public.stock_adjustment_state')).rows[0]
        .count,
      0,
    );
    await db.query(
      'update public.market_candles set close = close - 1, source_provider = $1 where time = $2',
      ['alpaca_sip', time + 1],
    );
    assert.deepEqual(await applyAdjustmentRepairWithEpoch(db, repairKey, replacements), []);
    await db.query('update public.market_candles set source_provider = $1 where time = $2', [
      'yahoo',
      time + 1,
    ]);
    assert.deepEqual(
      (await applyAdjustmentRepairWithEpoch(db, repairKey, replacements)).sort(),
      stored.map((row) => row.time),
    );
    assert.deepEqual(
      (await db.query('select epoch::int, checked_at, pending from public.stock_adjustment_state'))
        .rows,
      [{ epoch: 1, checked_at: null, pending: false }],
    );
    assert.deepEqual(
      (
        await db.query(
          'select open, high, low, close, volume, source_provider from public.market_candles order by time',
        )
      ).rows,
      stored.map(() => ({
        open: 100,
        high: 102,
        low: 99,
        close: 101,
        volume: 2_000,
        source_provider: 'alpaca_sip',
      })),
    );
    assert.deepEqual(await applyAdjustmentRepairWithEpoch(db, repairKey, replacements), []);
    assert.equal(
      (await db.query('select epoch::int from public.stock_adjustment_state')).rows[0].epoch,
      1,
    );
    await db.query(`update public.stock_adjustment_state set pending = true,
      lease_expires_at = clock_timestamp() + interval '1 minute'`);
    await assert.rejects(
      applyAdjustmentRepairWithEpoch(db, repairKey, replacements),
      /repair is active/,
    );
    assert.equal(
      (await db.query('select epoch::int from public.stock_adjustment_state')).rows[0].epoch,
      1,
    );
  } finally {
    await db.end();
  }
});
