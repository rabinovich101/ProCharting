import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import pg from 'pg';

import {
  normalizeAutomaticTrendLineOptions,
  SCANNER_ALGO_VERSION,
} from '../../../packages/scanner-core/src/index.ts';
import {
  claimTrendlineSweep,
  clearTrendlineSettingsCache,
  enqueueTrendlineSweep,
  loadTrendlineSettingSets,
  registerTrendlineSettingSets,
  selectTrendlineSweepCoverage,
} from '../src/trendline-settings.ts';
import { clearReadyMarkerTallies } from '../src/ready-marker-tally.ts';

const databaseUrl = process.env.SCANNER_TRENDLINE_TEST_DATABASE_URL;
const MIGRATIONS = [
  '../../../infra/supabase/migrations/031_scanner_trendline_settings.sql',
  '../../../infra/supabase/migrations/032_scanner_trendline_sweep_state.sql',
].map((path) => new URL(path, import.meta.url));

const set = (overrides: Record<string, number> = {}) => normalizeAutomaticTrendLineOptions(overrides);

/**
 * The registry against a real PostgreSQL, because its rules are the database's and not the
 * module's: the sweep claim's stamp-and-return being one atomic statement, the LRU cap expressed
 * as a subquery inside its own DELETE, and the conflict action that leaves waiting work in place
 * while still recording a request against a row a worker is holding. A fake that returns whatever
 * the code expects proves none of them.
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
    for (const migration of MIGRATIONS) await db.query(await readFile(migration, 'utf8'));
    await db.query(`create table public.scanner_refresh_queue (
      venue text not null, symbol text not null, interval text not null,
      enqueued_at timestamptz not null default now(), attempts integer not null default 0,
      locked_until timestamptz, last_error text,
      primary key (venue, symbol, interval)
    )`);
    await db.query(`create table public.scanner_metrics (
      venue text not null, symbol text not null, interval text not null,
      values jsonb not null default '{}'::jsonb,
      algo_version text not null default '${SCANNER_ALGO_VERSION}',
      source_revision bigint not null default 0,
      primary key (venue, symbol, interval)
    )`);

    await db.query(`create table public.market_series_revisions (
      venue text not null, symbol text not null, interval text not null,
      revision bigint not null, primary key (venue, symbol, interval)
    )`);
    const settings = { maxSets: 2, idleTtlMs: 7 * 24 * 3_600_000 };
    clearTrendlineSettingsCache();

    // Registration only ever reports what the registry kept; the sweep is claimed separately.
    const first = await registerTrendlineSettingSets(db, 'stocks', '1d', [set()], settings);
    assert.deepEqual(first, { active: [''] });
    const second = await registerTrendlineSettingSets(db, 'stocks', '1d', [set()], settings);
    assert.deepEqual(second, { active: [''] });

    // The claim is one statement, so of two callers racing for the same set exactly one sweeps.
    const [claimedFirst, claimedSecond] = await Promise.all([
      claimTrendlineSweep(db, 'stocks', '1d', [''], 300_000),
      claimTrendlineSweep(db, 'stocks', '1d', [''], 300_000),
    ]);
    assert.deepEqual([claimedFirst, claimedSecond].flat(), ['']);
    assert.deepEqual(
      await claimTrendlineSweep(db, 'stocks', '1d', [''], 300_000),
      [],
      'a sweep inside the retry window must not be re-enqueued by every page of every scan',
    );
    // A sweep that was claimed but did not reach the whole interval is the case the old registry
    // could not express: the row existed, so nothing swept again and the set stayed dark for good.
    // Past the retry window the claim is available again, and the repair is automatic.
    assert.deepEqual(
      await claimTrendlineSweep(db, 'stocks', '1d', [''], 0),
      [''],
      'a lost sweep has to be re-claimable or the set is dark until somebody notices',
    );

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
    assert.deepEqual(
      await claimTrendlineSweep(db, 'stocks', '1M', [''], 300_000),
      [],
      'a set the cap dropped has no row left to stamp, so nothing sweeps the interval for it',
    );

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

    // A repair that actually moves the settings invalidates whatever was computed under this
    // signature's keys, because the worker wrote the other geometry there.
    await db.query(
      `update public.scanner_trendline_settings
          set swept_at = clock_timestamp(), options = options || '{"pivotBars": 9}'::jsonb
        where interval = '1d' and signature = '@5:1500:3:3:0.35:0:0'`,
    );
    await registerTrendlineSettingSets(db, 'stocks', '1d', [set({ lookbackBars: 1_500 })], settings);
    assert.deepEqual(
      await claimTrendlineSweep(db, 'stocks', '1d', ['@5:1500:3:3:0.35:0:0'], 300_000),
      ['@5:1500:3:3:0.35:0:0'],
      'repairing the settings without invalidating the sweep serves the wrong geometry forever',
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
    assert.equal(await enqueueTrendlineSweep(db, 'stocks', '1d', ['']), 1, 'AAPL was already queued');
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

    // A series a worker is holding is the one row the sweep must move. Its queue entry is deleted
    // by the completion of that claim, so leaving the entry untouched would drop this request with
    // it -- and that series would never gain the new set's values.
    await db.query(
      `update public.scanner_refresh_queue
          set locked_until = now() + interval '2 minutes', attempts = 4, last_error = 'older failure'
        where interval = '1d' and symbol = 'AAPL'`,
    );
    const lease = (await db.query(
      `select locked_until, attempts, last_error from public.scanner_refresh_queue
       where interval = '1d' and symbol = 'AAPL'`,
    )).rows[0];
    assert.equal(await enqueueTrendlineSweep(db, 'stocks', '1d', ['']), 1, 'only the held row moves');
    const held = await db.query(
      `select enqueued_at from public.scanner_refresh_queue
        where interval = '1d' and symbol = 'AAPL'`,
    );
    assert.notEqual(
      new Date(held.rows[0].enqueued_at).getUTCFullYear(),
      2020,
      'a held row keeping its stamp lets its own completion delete this request',
    );
    assert.deepEqual(
      (await db.query(
        `select locked_until, attempts, last_error from public.scanner_refresh_queue
         where interval = '1d' and symbol = 'AAPL'`,
      )).rows[0],
      lease,
      'a sweep preserves the active lease and retry state',
    );

    // What each registered set has actually reached in the snapshot. This is the number that
    // separates "the sweep is still draining" from "this filter will match nobody forever", and
    // before it existed the only way to tell them apart was for somebody to notice an empty screen.
    await db.query(
      `update public.scanner_metrics
          set values = '{"ATLOK": 1}'::jsonb
        where interval = '1d' and symbol = 'AAPL'`,
    );
    await registerTrendlineSettingSets(db, 'stocks', '1d', [set()], settings);
    const coverage = await selectTrendlineSweepCoverage(db, 'stocks');
    const defaults = coverage.find(
      (entry) => entry.interval === '1d' && entry.signature === '',
    );
    assert.ok(defaults, 'the shipped defaults are registered on 1d');
    assert.equal(defaults.readable, true);
    assert.equal(defaults.symbols, 2, 'AAPL and MSFT both hold a 1d snapshot row');
    assert.equal(defaults.missing, 1, 'MSFT carries no ready marker for this set');

    // With the snapshot's identity the same numbers come from the ready-marker tally, and an
    // interval whose identity has not moved is answered again without reading its rows.
    {
      clearReadyMarkerTallies();
      const snapshot = new Map(
        (await db.query(
          `select interval, count(*)::int as symbols from public.scanner_metrics
            where venue = 'stocks' group by interval`,
        )).rows.map((row) => [
          String(row.interval),
          { symbols: Number(row.symbols), newestUpdate: '2026-12-08 00:00:00+00' },
        ]),
      );
      assert.deepEqual(await selectTrendlineSweepCoverage(db, 'stocks', snapshot), coverage);
      const tallyReads: unknown[][] = [];
      const watched = {
        query: (text: string, params: unknown[] = []) => {
          if (text.includes('jsonb_object_keys')) tallyReads.push(params);
          return db.query(text, params);
        },
      };
      assert.deepEqual(await selectTrendlineSweepCoverage(watched as never, 'stocks', snapshot), coverage);
      assert.deepEqual(
        tallyReads.filter((params) => snapshot.has(String(params[1]))),
        [],
        'an unchanged interval is not read again',
      );
      clearReadyMarkerTallies();
    }

    await db.query('delete from public.scanner_refresh_queue');
    assert.equal(await enqueueTrendlineSweep(db, 'stocks', '1d', ['']), 1);
    assert.deepEqual(
      (await db.query('select symbol from public.scanner_refresh_queue')).rows,
      [{ symbol: 'MSFT' }],
      'a retry does not reinsert AAPL after its marker was completed',
    );
    await db.query(`update public.scanner_metrics set values = '{"ATLOK": 1}'::jsonb
      where interval = '1d' and symbol = 'MSFT'`);
    await db.query('delete from public.scanner_refresh_queue');
    assert.equal(
      await enqueueTrendlineSweep(db, 'stocks', '1d', ['']),
      0,
      'ready snapshots with no line are complete, so repeated sweeps write no queue rows',
    );

    const customSignature = '@8:15000:3:3:0.4:0:15000';
    await db.query(
      `update public.scanner_metrics set values = values || jsonb_build_object($1::text, 1)
       where interval = '1d' and symbol = 'AAPL'`,
      [`ATLOK${customSignature}`],
    );
    assert.equal(await enqueueTrendlineSweep(db, 'stocks', '1d', ['', customSignature]), 1);
    assert.deepEqual(
      (await db.query('select symbol from public.scanner_refresh_queue')).rows,
      [{ symbol: 'MSFT' }],
      'only a missing claimed geometry is queued when several settings were requested',
    );

    await db.query('delete from public.scanner_refresh_queue');
    await db.query(`insert into public.market_series_revisions
      values ('stocks', 'AAPL', '1d', 1)`);
    await db.query(`update public.scanner_metrics set algo_version = 'older-algorithm'
      where interval = '1d' and symbol = 'MSFT'`);
    assert.equal(await enqueueTrendlineSweep(db, 'stocks', '1d', ['']), 2);
    assert.deepEqual(
      (await db.query('select symbol from public.scanner_refresh_queue order by symbol')).rows,
      [{ symbol: 'AAPL' }, { symbol: 'MSFT' }],
      'a ready marker does not suppress source-revision or algorithm repairs',
    );

    // A row whose stored settings no longer derive its signature names no keys at all, so counting
    // it against the keys it claims would invent a number. It is reported as unreadable instead.
    await db.query(
      `insert into public.scanner_trendline_settings (venue, interval, signature, options)
       values ('stocks', '1w', '@5:750:3:3:0.35:0:0', '{"pivotBars": 5}'::jsonb)`,
    );
    clearTrendlineSettingsCache();
    const drifted = (await selectTrendlineSweepCoverage(db, 'stocks')).find(
      (entry) => entry.interval === '1w' && entry.signature === '@5:750:3:3:0.35:0:0',
    );
    assert.ok(drifted);
    assert.deepEqual(
      { readable: drifted.readable, symbols: drifted.symbols, missing: drifted.missing },
      { readable: false, symbols: 0, missing: 0 },
    );
  } finally {
    await db.query('rollback').catch(() => {});
    await db.end();
    clearTrendlineSettingsCache();
  }
});
