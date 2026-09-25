import assert from 'node:assert/strict';
import { test } from 'node:test';
import pg from 'pg';

import { SCANNER_ALGO_VERSION } from '../../../packages/scanner-core/src/index.ts';
import { upsertSnapshotRows, type SnapshotRow } from '../src/db.ts';
import { loadScannerTechnicals } from '../src/rows.ts';

const databaseUrl = process.env.SCANNER_SNAPSHOT_TEST_DATABASE_URL;

test(
  'PostgreSQL preserves unchanged snapshots and writes every semantic change',
  {
    skip: !databaseUrl,
  },
  async () => {
    const db = new pg.Client({ connectionString: databaseUrl });
    await db.connect();
    try {
      await db.query('begin');
      const existing = await db.query("select to_regclass('public.scanner_metrics') as existing");
      assert.equal(existing.rows[0].existing, null, 'Use an empty disposable database');
      await db.query(`create table public.scanner_metrics (
      venue text not null, symbol text not null, interval text not null,
      as_of bigint not null, algo_version text not null, candle_revision bigint not null,
      source_revision bigint not null, bars integer not null,
      open double precision not null, high double precision not null,
      low double precision not null, close double precision not null,
      volume double precision not null, values jsonb not null, previous_values jsonb not null,
      updated_at timestamptz not null, primary key (venue, symbol, interval)
    )`);
      let snapshot: SnapshotRow = {
        venue: 'stocks',
        symbol: 'META',
        interval: '1d',
        asOf: Date.UTC(2026, 8, 21),
        algoVersion: SCANNER_ALGO_VERSION,
        candleRevision: 1,
        sourceRevision: 1,
        bars: 1000,
        open: 680,
        high: 690,
        low: 675,
        close: 685,
        volume: 100_000,
        values: { ATLOK: 1, ATLS: 680 },
        previousValues: { SMA50: 670 },
      };
      assert.equal(await upsertSnapshotRows(db, [snapshot]), 1);
      const readStored = async () =>
        (
          await db.query(
            `select ctid::text, updated_at, values, previous_values from public.scanner_metrics
       where symbol = 'META'`,
          )
        ).rows[0];
      const original = await readStored();
      for (let retry = 0; retry < 3; retry += 1) {
        assert.equal(
          await upsertSnapshotRows(db, [{ ...snapshot, values: { ATLS: 680, ATLOK: 1 } }]),
          0,
        );
        assert.deepEqual(
          await readStored(),
          original,
          'identical JSON content must not create a new heap tuple or advance the cache watermark',
        );
      }
      const changes: Array<Partial<SnapshotRow>> = [
        { asOf: snapshot.asOf + 86_400_000 },
        { algoVersion: 'next-algorithm' },
        { candleRevision: 2 },
        { sourceRevision: 2 },
        { bars: 1001 },
        { open: 681 },
        { high: 691 },
        { low: 674 },
        { close: 686 },
        { volume: 100_001 },
        { values: { ATLOK: 1, ATLS: 680, 'ATLOK@8:15000:3:3:0.4:0:15000': 1 } },
        { previousValues: { SMA50: 671 } },
      ];
      for (const change of changes) {
        await db.query("update public.scanner_metrics set updated_at = timestamptz '2000-01-01'");
        const before = await readStored();
        snapshot = { ...snapshot, ...change };
        assert.equal(await upsertSnapshotRows(db, [snapshot]), 1, JSON.stringify(change));
        const updated = await readStored();
        assert.notEqual(updated.ctid, before.ctid, JSON.stringify(change));
        assert.ok(
          updated.updated_at > before.updated_at,
          `the delta-cache watermark advances for ${JSON.stringify(change)}`,
        );
      }
      assert.equal(
        await upsertSnapshotRows(db, [snapshot, { ...snapshot, symbol: 'AAPL' }]),
        1,
        'mixed batches insert new symbols without rewriting unchanged ones',
      );
      snapshot = {
        ...snapshot,
        algoVersion: 'scanner-v10',
        values: { RSI: 55, 'Candle.Doji': 1, 'Candle.Ready': 1 },
      };
      await upsertSnapshotRows(db, [snapshot]);
      const columns = ['RSI', 'Candle.Doji', 'Candle.Ready'];
      const oldPatterns = await loadScannerTechnicals(db, 'stocks', columns, SCANNER_ALGO_VERSION, [
        '1d',
      ]);
      assert.deepEqual(oldPatterns.bySymbol.META, { RSI: 55 });
      assert.ok(oldPatterns.symbolsByInterval.get('1d')?.has('META'));
      await upsertSnapshotRows(db, [{ ...snapshot, algoVersion: SCANNER_ALGO_VERSION }]);
      const correctedPatterns = await loadScannerTechnicals(
        db,
        'stocks',
        columns,
        SCANNER_ALGO_VERSION,
        ['1d'],
      );
      assert.deepEqual(correctedPatterns.bySymbol.META, {
        RSI: 55,
        'Candle.Doji': 1,
        'Candle.Ready': 1,
      });
    } finally {
      await db.query('rollback').catch(() => {});
      await db.end();
    }
  },
);
