import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import pg from 'pg';

import { normalizeAutomaticTrendLineOptions } from '../../../packages/scanner-core/src/index.ts';
import {
  clearTrendlineSettingsCache,
  enqueueTrendlineSweep,
  loadTrendlineSettingSets,
  registerTrendlineSettingSets,
} from '../src/trendline-settings.ts';

const databaseUrl = process.env.SCANNER_TRENDLINE_TEST_DATABASE_URL;
const MIGRATION = new URL(
  '../../../infra/supabase/migrations/031_scanner_trendline_settings.sql',
  import.meta.url,
);

const set = (overrides: Record<string, number> = {}) => normalizeAutomaticTrendLineOptions(overrides);

/**
 * The registry against a real PostgreSQL, because three of its rules are the database's and not
 * the module's: `xmax = 0` telling an insert from a touch, the LRU cap expressed as a subquery
 * inside its own DELETE, and `do nothing` leaving queued work where it already was. A fake that
 * returns whatever the code expects proves none of them.
 *
 * Runs against an empty, disposable database; all fixture DDL and rows are rolled back.
 */
test('PostgreSQL keeps the trend-line registry bounded and reports new sets exactly once', {
  skip: !databaseUrl,
}, async () => {
  const db = new pg.Client({ connectionString: databaseUrl });
  await db.connect();
  try {
    await db.query('begin');
    const existing = await db.query(
      "select to_regclass('public.scanner_trendline_settings') as existing",
    );
    assert.equal(existing.rows[0].existing, null, 'Use an empty disposable database');
    await db.query(await readFile(MIGRATION, 'utf8'));
    await db.query(`create table public.scanner_refresh_queue (
      venue text not null, symbol text not null, interval text not null,
      enqueued_at timestamptz not null default now(), attempts integer not null default 0,
      locked_until timestamptz, last_error text,
      primary key (venue, symbol, interval)
    )`);
    await db.query(`create table public.scanner_metrics (
      venue text not null, symbol text not null, interval text not null,
      primary key (venue, symbol, interval)
    )`);

    const settings = { maxSets: 2, idleTtlMs: 7 * 24 * 3_600_000 };
    clearTrendlineSettingsCache();

    // A first registration is new; the same set again is only a touch, so nothing sweeps twice.
    const first = await registerTrendlineSettingSets(db, 'stocks', '1d', [set()], settings);
    assert.deepEqual(first, { registered: [''], active: [''] });
    const second = await registerTrendlineSettingSets(db, 'stocks', '1d', [set()], settings);
    assert.deepEqual(second, { registered: [], active: [''] });

    // Past the cap the least recently used set goes, and the one just registered stays.
    await registerTrendlineSettingSets(db, 'stocks', '1d', [set({ lookbackBars: 1_500 })], settings);
    await registerTrendlineSettingSets(db, 'stocks', '1d', [set({ pivotBars: 7 })], settings);
    clearTrendlineSettingsCache();
    assert.deepEqual(
      (await loadTrendlineSettingSets(db, 'stocks', '1d')).map((entry) => entry.signature).sort(),
      ['@5:1500:3:3:0.35:0:0', '@7:750:3:3:0.35:0:0'],
    );

    // Another interval is budgeted on its own, because it is its own row of work per series.
    await registerTrendlineSettingSets(db, 'stocks', '1w', [set()], settings);
    clearTrendlineSettingsCache();
    assert.deepEqual(
      (await loadTrendlineSettingSets(db, 'stocks', '1w')).map((entry) => entry.signature),
      [''],
    );

    // A set the cap could not keep is reported as neither new nor active, so its caller neither
    // sweeps for it nor waits on values that will never arrive.
    const evicted = await registerTrendlineSettingSets(db, 'stocks', '1M', [set(), set({ pivotBars: 9 })], {
      ...settings,
      maxSets: 1,
    });
    assert.deepEqual(evicted.active, ['@9:750:3:3:0.35:0:0']);
    assert.deepEqual(evicted.registered, ['@9:750:3:3:0.35:0:0']);

    // Idle sets stop costing the worker anything.
    await db.query(
      `update public.scanner_trendline_settings
          set last_used_at = clock_timestamp() - interval '8 days'
        where interval = '1d' and signature = '@7:750:3:3:0.35:0:0'`,
    );
    await registerTrendlineSettingSets(db, 'stocks', '1d', [set({ lookbackBars: 1_500 })], settings);
    clearTrendlineSettingsCache();
    assert.deepEqual(
      (await loadTrendlineSettingSets(db, 'stocks', '1d')).map((entry) => entry.signature),
      ['@5:1500:3:3:0.35:0:0'],
    );

    // Settings survive the jsonb round trip as numbers, not as strings the worker would reject.
    const [stored] = await loadTrendlineSettingSets(db, 'stocks', '1d');
    assert.equal(stored.options.lookbackBars, 1_500);
    assert.equal(stored.options.pivotBars, 5);

    // The sweep covers the interval's whole snapshot, once, without disturbing waiting work.
    await db.query(
      `insert into public.scanner_metrics (venue, symbol, interval)
       values ('stocks','AAPL','1d'), ('stocks','MSFT','1d'), ('stocks','AAPL','1w')`,
    );
    await db.query(
      `insert into public.scanner_refresh_queue (venue, symbol, interval, enqueued_at)
       values ('stocks','AAPL','1d', timestamptz '2020-01-01')`,
    );
    assert.equal(await enqueueTrendlineSweep(db, 'stocks', '1d'), 1, 'AAPL was already queued');
    const queued = await db.query(
      `select symbol, enqueued_at from public.scanner_refresh_queue where interval = '1d' order by symbol`,
    );
    assert.deepEqual(
      queued.rows.map((row: { symbol: string }) => row.symbol),
      ['AAPL', 'MSFT'],
    );
    assert.equal(
      new Date(queued.rows[0].enqueued_at).getUTCFullYear(),
      2020,
      'work already waiting must keep its place in the queue',
    );
  } finally {
    await db.query('rollback').catch(() => {});
    await db.end();
    clearTrendlineSettingsCache();
  }
});
