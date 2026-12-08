import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import pg from 'pg';

import {
  scannerProScriptReadyColumn,
  scannerProScriptSignalColumn,
} from '../../../packages/scanner-core/src/index.ts';

import {
  claimProScriptSweep,
  clearProScriptSignalSettingsCache,
  loadProScriptSignalSets,
  registerProScriptSignalSets,
  selectProScriptSweepCoverage,
} from '../src/proscript-signals.ts';
import { clearReadyMarkerTallies } from '../src/ready-marker-tally.ts';

const databaseUrl = process.env.SCANNER_TRENDLINE_TEST_DATABASE_URL;
const MIGRATION = new URL(
  '../../../infra/supabase/migrations/035_scanner_proscript_signals.sql',
  import.meta.url,
);

const STUDY = 'aaaaaaaa-0000-4000-8000-000000000001';
const OTHER = 'bbbbbbbb-0000-4000-8000-000000000002';
const SOURCE = 'indicator "A"\noverlay = true\nx = sma(close, 5)\nplotshape x triangle_up below';
const EDITED = 'indicator "A"\noverlay = true\nx = sma(close, 9)\nplotshape x triangle_up below';

/**
 * The registry against a real PostgreSQL, because every rule worth testing here is the database's
 * rather than the module's: the cascade that is this feature's whole deletion guarantee, the
 * generated `source_hash` an edit moves, the sweep claim's stamp-and-return being one atomic
 * statement, and the LRU cap expressed as a subquery inside its own DELETE. A fake that returns
 * what the code expects proves none of them.
 *
 * Runs against an empty, disposable database; all fixture DDL and rows are rolled back.
 */
test('PostgreSQL binds a registered study to the published one and lets go when it is deleted', {
  skip: !databaseUrl,
}, async () => {
  const db = new pg.Client({ connectionString: databaseUrl });
  await db.connect();
  try {
    await db.query('begin');
    const existing = await db.query(
      "select to_regclass('public.scanner_proscript_signals') as existing",
    );
    assert.equal(existing.rows[0].existing, null, 'Use an empty disposable database');

    // The real generated column, so the hash the registry stores is the one Postgres derives.
    await db.query('create extension if not exists pgcrypto');
    await db.query(`create table public.proscript_indicators (
      id uuid primary key, title text not null, source text not null,
      source_hash text generated always as (encode(digest(source, 'sha256'), 'hex')) stored,
      pane text not null default 'price'
    )`);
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
    // `grant ... to service_role` is not part of what this proves and the role is not created here.
    const migration = (await readFile(MIGRATION, 'utf8'))
      .split('\n')
      .filter((line) => !line.startsWith('grant ') && !line.startsWith('revoke '))
      .join('\n');
    await db.query(migration);

    await db.query('insert into public.proscript_indicators (id, title, source) values ($1,$2,$3)', [
      STUDY, 'A', SOURCE,
    ]);
    await db.query('insert into public.proscript_indicators (id, title, source) values ($1,$2,$3)', [
      OTHER, 'B', SOURCE + '\n',
    ]);
    const published = await db.query(
      'select id::text as id, left(source_hash, 12) as hash from public.proscript_indicators',
    );
    const hashOf = new Map(
      (published.rows as Array<{ id: string; hash: string }>).map((row) => [row.id, row.hash]),
    );

    const settings = { maxSets: 2, idleTtlMs: 7 * 24 * 3_600_000 };
    clearProScriptSignalSettingsCache();

    // Registration stores the hash Postgres derived, not one the caller supplied.
    const first = await registerProScriptSignalSets(
      db, 'stocks', '1d', [{ indicatorId: STUDY, sourceHash: 'ffffffffffff' }], settings,
    );
    assert.deepEqual(first, { active: [STUDY] });
    clearProScriptSignalSettingsCache();
    const loaded = await loadProScriptSignalSets(db, 'stocks', '1d');
    assert.deepEqual(
      loaded.map((set) => [set.indicatorId, set.sourceHash, set.source]),
      [[STUDY, hashOf.get(STUDY), SOURCE]],
      'the worker must run the study that is published now, at the hash the keys will carry',
    );

    // A study nobody published cannot be registered, so the worker never sees a dangling row.
    const ghost = await registerProScriptSignalSets(
      db, 'stocks', '1d',
      [{ indicatorId: 'cccccccc-0000-4000-8000-000000000003', sourceHash: hashOf.get(STUDY)! }],
      settings,
    );
    assert.deepEqual(ghost.active, [STUDY]);

    // The claim is one statement, so of two callers racing for the same study exactly one sweeps.
    const [a, b] = await Promise.all([
      claimProScriptSweep(db, 'stocks', '1d', [STUDY], 300_000),
      claimProScriptSweep(db, 'stocks', '1d', [STUDY], 300_000),
    ]);
    assert.deepEqual([a, b].flat(), [STUDY]);
    assert.deepEqual(
      await claimProScriptSweep(db, 'stocks', '1d', [STUDY], 300_000), [],
      'a sweep inside the retry window must not be re-enqueued by every page of every scan',
    );
    assert.deepEqual(
      await claimProScriptSweep(db, 'stocks', '1d', [STUDY], 0), [STUDY],
      'a lost sweep has to be re-claimable or the study is dark until somebody notices',
    );

    // Editing the study moves its hash under a stable id, which no foreign key can see. The
    // registration that follows must clear `swept_at`, or the values stay computed from source the
    // study no longer has.
    await db.query('update public.scanner_proscript_signals set swept_at = clock_timestamp()');
    await db.query('update public.proscript_indicators set source = $2 where id = $1', [STUDY, EDITED]);
    const editedHash = (
      await db.query('select left(source_hash, 12) as hash from public.proscript_indicators where id = $1', [STUDY])
    ).rows[0].hash as string;
    assert.notEqual(editedHash, hashOf.get(STUDY), 'the fixture must actually change the source');
    await registerProScriptSignalSets(
      db, 'stocks', '1d', [{ indicatorId: STUDY, sourceHash: editedHash }], settings,
    );
    const afterEdit = await db.query(
      'select source_hash, swept_at from public.scanner_proscript_signals where indicator_id = $1', [STUDY],
    );
    assert.equal(afterEdit.rows[0].source_hash, editedHash);
    assert.equal(afterEdit.rows[0].swept_at, null, 'an edited study must be swept again');

    // A registration whose stored hash has gone stale serves nothing rather than the wrong study.
    await db.query('update public.scanner_proscript_signals set source_hash = $1', ['000000000000']);
    clearProScriptSignalSettingsCache();
    assert.deepEqual(await loadProScriptSignalSets(db, 'stocks', '1d'), []);
    const stale = await selectProScriptSweepCoverage(db, 'stocks');
    assert.deepEqual(stale.map((row) => [row.indicatorId, row.readable]), [[STUDY, false]]);
    await registerProScriptSignalSets(
      db, 'stocks', '1d', [{ indicatorId: STUDY, sourceHash: editedHash }], settings,
    );

    // Coverage counts the rows a scan cannot see, which is the only evidence a sweep fell short.
    await db.query(
      `insert into public.scanner_metrics (venue, symbol, interval, values) values
      ('stocks','AAA','1d', $1::jsonb), ('stocks','BBB','1d', $2::jsonb)`,
      [
        JSON.stringify({ [scannerProScriptReadyColumn(STUDY, editedHash)]: 1 }),
        JSON.stringify({
          [`PSOK@${STUDY}:${editedHash}`]: 1,
          [scannerProScriptSignalColumn('buy', STUDY, editedHash)]: Date.now(),
        }),
      ],
    );
    const coverage = await selectProScriptSweepCoverage(db, 'stocks');
    assert.deepEqual(
      coverage.map((row) => [row.indicatorId, row.title, row.readable, row.symbols, row.missing]),
      [[STUDY, 'A', true, 2, 1]],
    );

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
      assert.deepEqual(await selectProScriptSweepCoverage(db, 'stocks', snapshot), coverage);
      const tallyReads: unknown[][] = [];
      const watched = {
        query: (text: string, params: unknown[] = []) => {
          if (text.includes('jsonb_object_keys')) tallyReads.push(params);
          return db.query(text, params);
        },
      };
      assert.deepEqual(await selectProScriptSweepCoverage(watched as never, 'stocks', snapshot), coverage);
      assert.deepEqual(
        tallyReads.filter((params) => snapshot.has(String(params[1]))),
        [],
        'an unchanged interval is not read again',
      );
      clearReadyMarkerTallies();
    }
    await db.query(`update public.scanner_metrics set values = $1::jsonb where symbol = 'BBB'`, [
      JSON.stringify({ [scannerProScriptReadyColumn(STUDY, editedHash)]: 1 }),
    ]);
    const refreshedCoverage = await selectProScriptSweepCoverage(db, 'stocks');
    assert.equal(
      refreshedCoverage[0].missing,
      0,
      'only the current generation completes coverage',
    );

    // Past the cap the least recently used study goes, and the one just registered stays.
    await registerProScriptSignalSets(
      db, 'stocks', '1d', [{ indicatorId: OTHER, sourceHash: hashOf.get(OTHER)! }], settings,
    );
    clearProScriptSignalSettingsCache();
    assert.deepEqual(
      (await loadProScriptSignalSets(db, 'stocks', '1d')).map((set) => set.indicatorId).sort(),
      [STUDY, OTHER].sort(),
    );
    await registerProScriptSignalSets(
      db, 'stocks', '1d', [{ indicatorId: OTHER, sourceHash: hashOf.get(OTHER)! }],
      { ...settings, maxSets: 1 },
    );
    clearProScriptSignalSettingsCache();
    assert.deepEqual(
      (await loadProScriptSignalSets(db, 'stocks', '1d')).map((set) => set.indicatorId),
      [OTHER],
      'the cap keeps the study just scanned with, not the one nobody has asked for',
    );

    // Another interval is budgeted on its own, because it is its own row of work per series.
    await registerProScriptSignalSets(
      db, 'stocks', '1w', [{ indicatorId: STUDY, sourceHash: editedHash }], settings,
    );
    clearProScriptSignalSettingsCache();
    assert.deepEqual(
      (await loadProScriptSignalSets(db, 'stocks', '1w')).map((set) => set.indicatorId), [STUDY],
    );

    // Idle studies stop costing the worker anything.
    await db.query(
      `update public.scanner_proscript_signals set last_used_at = clock_timestamp() - interval '8 days'
        where interval = '1w'`,
    );
    await registerProScriptSignalSets(
      db, 'stocks', '1w', [{ indicatorId: OTHER, sourceHash: hashOf.get(OTHER)! }], settings,
    );
    clearProScriptSignalSettingsCache();
    assert.deepEqual(
      (await loadProScriptSignalSets(db, 'stocks', '1w')).map((set) => set.indicatorId), [OTHER],
    );

    // THE DELETION GUARANTEE. Removing the study from the library removes every registration of
    // it, on every interval, with no application code involved -- which is what makes the filter
    // disappear rather than linger as a valid chip nothing can answer.
    const before = await db.query('select count(*)::int as n from public.scanner_proscript_signals');
    assert.ok(before.rows[0].n > 0);
    await db.query('delete from public.proscript_indicators where id = $1', [STUDY]);
    const after = await db.query(
      'select count(*)::int as n from public.scanner_proscript_signals where indicator_id = $1', [STUDY],
    );
    assert.equal(after.rows[0].n, 0, 'deleting a study must take its registrations with it');
    assert.deepEqual(
      await claimProScriptSweep(db, 'stocks', '1d', [STUDY], 0), [],
      'a deleted study has no row left to stamp, so nothing sweeps an interval for it',
    );
    const remaining = await db.query(
      'select count(*)::int as n from public.scanner_proscript_signals where indicator_id = $1', [OTHER],
    );
    assert.ok(remaining.rows[0].n > 0, 'and it must take only its own registrations');
  } finally {
    await db.query('rollback').catch(() => {});
    await db.end();
  }
});
