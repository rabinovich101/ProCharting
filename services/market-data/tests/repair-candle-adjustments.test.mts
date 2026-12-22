import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  applyAdjustmentRepair,
  parseAdjustmentRepairArgs,
  planAdjustmentRepair,
  repairCandleAdjustments,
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

test('repair replaces the complete SIP tuple, preserves other sources, and is idempotent', () => {
  const yahoo = candle({ time: time + 1, sourceProvider: 'yahoo' });
  const external = candle({ time: time + 2, sourceProvider: 'external' });
  const legacy = candle({ time: time + 3, sourceProvider: 'legacy' });
  const plan = planAdjustmentRepair(
    [candle(), yahoo, external, legacy],
    [corrected, ...[yahoo, external, legacy].map((row) => ({ ...corrected, time: row.time }))],
  );
  assert.deepEqual(plan, {
    replacements: [{ before: candle(), after: corrected }],
    unavailableTimes: [],
    unchanged: 0,
  });
  assert.deepEqual(planAdjustmentRepair([corrected], [corrected]), {
    replacements: [],
    unavailableTimes: [],
    unchanged: 1,
  });
});

test('missing, fallback, invalid, ambiguous and unproven responses never overwrite stored SIP keys', () => {
  const stored = [0, 1, 2, 3, 4].map((offset) => candle({ time: time + offset }));
  const plan = planAdjustmentRepair(stored, [
    candle({ time: time + 1, sourceProvider: 'yahoo' }),
    candle({ time: time + 2, high: 1 }),
    candle({ time: time + 3 }),
    candle({ time: time + 3 }),
    { ...corrected, time: time + 4, isUnproven: true },
    candle({ time: time + 5 }),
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

test('database repair is one guarded update of exact SIP keys and all five original values', async () => {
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
  assert.match(queries[0].sql, /^update public\.market_candles/);
  assert.match(queries[0].sql, /existing\.venue = 'stocks'/);
  assert.match(
    queries[0].sql,
    /existing\.time = incoming\.t and existing\.source_provider = 'alpaca_sip'/,
  );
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
  ]);
});

test('database write boundary independently refuses source changes, key changes and invalid tuples', async () => {
  const db = {
    query: async () => {
      throw new Error('Database must not be reached');
    },
  };
  for (const replacement of [
    { before: candle({ sourceProvider: 'yahoo' }), after: corrected },
    { before: candle(), after: { ...corrected, sourceProvider: 'yahoo' as const } },
    { before: candle(), after: { ...corrected, time: time + 1 } },
    { before: candle(), after: { ...corrected, high: 1 } },
  ]) {
    await assert.rejects(applyAdjustmentRepair(db as never, key, [replacement]), /invalid SIP/);
  }
});

test('CLI defaults to dry-run and requires an audit file for writes', () => {
  assert.deepEqual(parseAdjustmentRepairArgs([]), {
    apply: false,
    symbols: null,
    intervals: null,
    auditFile: undefined,
  });
  assert.deepEqual(
    parseAdjustmentRepairArgs([
      '--symbols=hon,AAPL',
      '--intervals=1d',
      '--apply',
      '--audit-file=/tmp/repair.jsonl',
    ]),
    {
      apply: true,
      symbols: ['HON', 'AAPL'],
      intervals: ['1d'],
      auditFile: '/tmp/repair.jsonl',
    },
  );
  assert.throws(() => parseAdjustmentRepairArgs(['--intervals=1d,2d']), /lake intervals/);
  assert.throws(() => parseAdjustmentRepairArgs(['--apply']), /requires --audit-file/);
  assert.throws(() => parseAdjustmentRepairArgs(['--symbols=HON,']), /comma-separated/);
  assert.throws(() => parseAdjustmentRepairArgs(['--apply=true']), /malformed/);
  assert.throws(() => parseAdjustmentRepairArgs(['--symbols=HON', '--symbols=AAPL']), /Duplicate/);
});
