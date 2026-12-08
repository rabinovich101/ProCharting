import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import pg from 'pg';

import { normalizeVolumeZoneOptions } from '../../../packages/scanner-core/src/index.ts';
import {
  claimVolumeZoneSweep,
  clearVolumeZoneSettingsCache,
  enqueueVolumeZoneSweep,
  loadVolumeZoneSettingSets,
  registerVolumeZoneSettingSets,
  selectVolumeZoneSweepCoverage,
} from '../src/volume-zone-settings.ts';
import { clearReadyMarkerTallies } from '../src/ready-marker-tally.ts';

const databaseUrl = process.env.SCANNER_VOLUME_ZONE_TEST_DATABASE_URL;
const MIGRATIONS = ['../../../infra/supabase/migrations/036_scanner_volume_zone_settings.sql'].map(
  (path) => new URL(path, import.meta.url),
);

const set = (overrides: Record<string, number> = {}) => normalizeVolumeZoneOptions(overrides);

const DIALLED = '@20:8:2:300:30:3.31';
const OTHER = '@40:8:1:300:30:0.5';
const THIRD = '@10:8:1:250:30:0.5';

/**
 * The registry against a real PostgreSQL, because its rules are the database's and not the
 * module's: the check constraint that makes the shipped geometry unstorable, the sweep claim's
 * stamp-and-return being one atomic statement, the LRU cap expressed as a subquery inside its own
 * DELETE, and the conflict action that leaves waiting work in place while still recording a
 * request against a row a worker is holding. A fake that returns whatever the code expects proves
 * none of them.
 *
 * Runs against an empty, disposable database; all fixture DDL and rows are rolled back.
 */
test('PostgreSQL keeps the S/R Vol zone registry bounded and reports new geometries exactly once', {
  skip: !databaseUrl,
}, async () => {
  const db = new pg.Client({ connectionString: databaseUrl });
  await db.connect();
  try {
    await db.query('begin');
    const existing = await db.query(
      "select to_regclass('public.scanner_volume_zone_settings') as existing",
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
      primary key (venue, symbol, interval)
    )`);

    const settings = { maxSets: 2, idleTtlMs: 7 * 24 * 3_600_000 };
    clearVolumeZoneSettingsCache();

    // The shipped geometry is not a row that happens to be absent -- the table refuses it. Its
    // values are the bare keys every daily row already carries, so a row here would name keys the
    // worker writes unconditionally and wait on a ready marker nothing ever writes.
    const shipped = await registerVolumeZoneSettingSets(db, 'stocks', [set()], settings);
    assert.deepEqual(shipped, { active: [] });
    assert.equal(
      (await db.query('select count(*)::int as total from public.scanner_volume_zone_settings'))
        .rows[0].total,
      0,
    );
    await db.query('savepoint shipped_geometry');
    await assert.rejects(
      db.query(
        `insert into public.scanner_volume_zone_settings (venue, signature, options)
         values ('stocks', '', '{}'::jsonb)`,
      ),
      /scanner_volume_zone_settings_signature/,
      'a bare-key row would make every scan on the shipped geometry wait for a sweep that writes nothing',
    );
    await db.query('rollback to savepoint shipped_geometry');

    // Registration only ever reports what the registry kept; the sweep is claimed separately.
    const first = await registerVolumeZoneSettingSets(
      db,
      'stocks',
      [set({ pivotBars: 20, minScore: 2, mergePercent: 3.31 })],
      settings,
    );
    assert.deepEqual(first, { active: [DIALLED] });
    const second = await registerVolumeZoneSettingSets(
      db,
      'stocks',
      [set({ pivotBars: 20, minScore: 2, mergePercent: 3.31 })],
      settings,
    );
    assert.deepEqual(second, { active: [DIALLED] });

    // The claim is one statement, so of two callers racing for the same geometry exactly one sweeps.
    const [claimedFirst, claimedSecond] = await Promise.all([
      claimVolumeZoneSweep(db, 'stocks', [DIALLED], 300_000),
      claimVolumeZoneSweep(db, 'stocks', [DIALLED], 300_000),
    ]);
    assert.deepEqual([claimedFirst, claimedSecond].flat(), [DIALLED]);
    assert.deepEqual(
      await claimVolumeZoneSweep(db, 'stocks', [DIALLED], 300_000),
      [],
      'a sweep inside the retry window must not be re-enqueued by every page of every scan',
    );
    // A sweep that was claimed but did not reach the whole snapshot is the case a durable row
    // cannot express on its own: the row exists, so nothing sweeps again and the geometry stays
    // dark for good. Past the retry window the claim is available again, and the repair is
    // automatic.
    assert.deepEqual(
      await claimVolumeZoneSweep(db, 'stocks', [DIALLED], 0),
      [DIALLED],
      'a lost sweep has to be re-claimable or the geometry is dark until somebody notices',
    );

    // Past the cap the least recently used geometry goes, and the one just registered stays.
    await registerVolumeZoneSettingSets(db, 'stocks', [set({ pivotBars: 40 })], settings);
    await registerVolumeZoneSettingSets(db, 'stocks', [set({ lookbackBars: 250 })], settings);
    clearVolumeZoneSettingsCache();
    assert.deepEqual(
      (await loadVolumeZoneSettingSets(db, 'stocks')).map((entry) => entry.signature).sort(),
      [THIRD, OTHER].sort(),
    );

    // Another venue is budgeted on its own. There is no interval in this key: a zone is merged
    // from one daily history, so venue and signature name the work completely.
    await registerVolumeZoneSettingSets(
      db,
      'indices',
      [set({ pivotBars: 20, minScore: 2, mergePercent: 3.31 })],
      settings,
    );
    clearVolumeZoneSettingsCache();
    assert.deepEqual(
      (await loadVolumeZoneSettingSets(db, 'indices')).map((entry) => entry.signature),
      [DIALLED],
    );
    assert.equal(
      (
        await db.query(
          `select count(*)::int as total from public.scanner_volume_zone_settings where venue = 'stocks'`,
        )
      ).rows[0].total,
      2,
      "one venue's registrations must not evict another's",
    );

    // A geometry the cap could not keep is reported as not active, so its caller neither sweeps
    // for it nor waits on values that will never arrive. A zone filter has no refine fallback, so
    // this is the difference between saying the condition was dropped and returning an empty table.
    const evicted = await registerVolumeZoneSettingSets(
      db,
      'indices',
      [set({ pivotBars: 40 }), set({ lookbackBars: 250 })],
      { ...settings, maxSets: 1 },
    );
    assert.deepEqual(evicted.active, [THIRD]);
    assert.deepEqual(
      await claimVolumeZoneSweep(db, 'indices', [DIALLED], 300_000),
      [],
      'a geometry the cap dropped has no row left to stamp, so nothing sweeps for it',
    );

    // Idle geometries stop costing the worker anything.
    await db.query(
      `update public.scanner_volume_zone_settings
          set last_used_at = clock_timestamp() - interval '8 days'
        where venue = 'stocks' and signature = '${OTHER}'`,
    );
    await registerVolumeZoneSettingSets(db, 'stocks', [set({ lookbackBars: 250 })], settings);
    clearVolumeZoneSettingsCache();
    assert.deepEqual(
      (await loadVolumeZoneSettingSets(db, 'stocks')).map((entry) => entry.signature),
      [THIRD],
    );

    // A repair that actually moves the settings invalidates whatever was computed under this
    // signature's keys, because the worker wrote the other geometry there.
    await db.query(
      `update public.scanner_volume_zone_settings
          set swept_at = clock_timestamp(), options = options || '{"pivotBars": 40}'::jsonb
        where venue = 'stocks' and signature = '${THIRD}'`,
    );
    await registerVolumeZoneSettingSets(db, 'stocks', [set({ lookbackBars: 250 })], settings);
    assert.deepEqual(
      await claimVolumeZoneSweep(db, 'stocks', [THIRD], 300_000),
      [THIRD],
      'repairing the settings without invalidating the sweep serves the wrong geometry forever',
    );

    // Settings survive the jsonb round trip as numbers, not as strings the worker would reject,
    // and the float slots keep the precision the signature is built from.
    clearVolumeZoneSettingsCache();
    const [stored] = await loadVolumeZoneSettingSets(db, 'stocks');
    assert.deepEqual(stored.options, set({ lookbackBars: 250 }));
    assert.equal(stored.options.mergePercent, 0.5);

    // The sweep covers the whole daily snapshot, once, without disturbing waiting work.
    await db.query(
      `insert into public.scanner_metrics (venue, symbol, interval)
       values ('stocks','AAPL','1d'), ('stocks','MSFT','1d'), ('stocks','AAPL','1w')`,
    );
    await db.query(
      `insert into public.scanner_refresh_queue (venue, symbol, interval, enqueued_at)
       values ('stocks','AAPL','1d', timestamptz '2020-01-01')`,
    );
    assert.equal(await enqueueVolumeZoneSweep(db, 'stocks'), 1, 'AAPL was already queued');
    const queued = await db.query(
      `select symbol, interval, enqueued_at from public.scanner_refresh_queue order by interval, symbol`,
    );
    assert.deepEqual(
      queued.rows.map((row: { symbol: string; interval: string }) => `${row.symbol} ${row.interval}`),
      ['AAPL 1d', 'MSFT 1d'],
      'a zone is written on the daily row alone, so any other interval is work that writes nothing',
    );
    assert.equal(
      new Date(queued.rows[0].enqueued_at).getUTCFullYear(),
      2020,
      'work already waiting must keep its place in the queue',
    );

    // A series a worker is holding is the one row the sweep must move. Its queue entry is deleted
    // by the completion of that claim, so leaving the entry untouched would drop this request with
    // it -- and that series would never gain the new geometry's values.
    await db.query(
      `update public.scanner_refresh_queue
          set locked_until = now() + interval '2 minutes'
        where interval = '1d' and symbol = 'AAPL'`,
    );
    assert.equal(await enqueueVolumeZoneSweep(db, 'stocks'), 1, 'only the held row moves');
    const held = await db.query(
      `select enqueued_at from public.scanner_refresh_queue
        where interval = '1d' and symbol = 'AAPL'`,
    );
    assert.notEqual(
      new Date(held.rows[0].enqueued_at).getUTCFullYear(),
      2020,
      'a held row keeping its stamp lets its own completion delete this request',
    );

    // What each registered geometry has actually reached in the snapshot. This is the number that
    // separates "the sweep is still draining" from "this filter will match nobody forever", and
    // without it the only way to tell them apart is for somebody to notice an empty screen.
    await db.query(
      `update public.scanner_metrics
          set values = '{"SRVZOK${THIRD}": 1}'::jsonb
        where interval = '1d' and symbol = 'AAPL'`,
    );
    const coverage = await selectVolumeZoneSweepCoverage(db, 'stocks');
    const swept = coverage.find((entry) => entry.signature === THIRD);
    assert.ok(swept, 'the geometry stocks was last registered with is still held');
    assert.equal(swept.readable, true);
    assert.equal(swept.symbols, 2, 'AAPL and MSFT both hold a 1d snapshot row');
    assert.equal(swept.missing, 1, 'MSFT carries no ready marker for this geometry');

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
      assert.deepEqual(await selectVolumeZoneSweepCoverage(db, 'stocks', snapshot), coverage);
      const tallyReads: unknown[][] = [];
      const watched = {
        query: (text: string, params: unknown[] = []) => {
          if (text.includes('jsonb_object_keys')) tallyReads.push(params);
          return db.query(text, params);
        },
      };
      assert.deepEqual(await selectVolumeZoneSweepCoverage(watched as never, 'stocks', snapshot), coverage);
      assert.deepEqual(
        tallyReads.filter((params) => snapshot.has(String(params[1]))),
        [],
        'an unchanged interval is not read again',
      );
      clearReadyMarkerTallies();
    }

    // A row whose stored settings no longer derive its signature names no keys at all, so counting
    // it against the keys it claims would invent a number. It is reported as unreadable instead.
    await db.query(
      `insert into public.scanner_volume_zone_settings (venue, signature, options)
       values ('stocks', '${OTHER}', '{"pivotBars": 20}'::jsonb)`,
    );
    clearVolumeZoneSettingsCache();
    const drifted = (await selectVolumeZoneSweepCoverage(db, 'stocks')).find(
      (entry) => entry.signature === OTHER,
    );
    assert.ok(drifted);
    assert.deepEqual(
      { readable: drifted.readable, symbols: drifted.symbols, missing: drifted.missing, sweptAt: drifted.sweptAt },
      { readable: false, symbols: 0, missing: 0, sweptAt: null },
    );
  } finally {
    await db.query('rollback').catch(() => {});
    await db.end();
    clearVolumeZoneSettingsCache();
  }
});
