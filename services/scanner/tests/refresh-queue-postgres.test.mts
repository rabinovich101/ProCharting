import assert from 'node:assert/strict';
import { test } from 'node:test';
import pg from 'pg';

import {
  claimRefreshBatch,
  completeRefresh,
  enqueueStaleSeries,
  releaseRefresh,
} from '../src/db.ts';

const databaseUrl = process.env.SCANNER_QUEUE_TEST_DATABASE_URL;

/**
 * The queue's completion rule against a real PostgreSQL, because the whole rule is a comparison
 * the database performs: `enqueued_at` as the claim saw it against `enqueued_at` as it stands now.
 *
 * The claim is a lease, so the row it claims stays in the queue while the work runs -- and every
 * producer re-raises a request by moving `enqueued_at` on exactly that row: the ingestion trigger
 * on each new candle, `enqueueStaleSeries` on a version rollout, `enqueueTrendlineSweep` on a
 * settings set the snapshot does not yet carry. Deleting on completion without comparing the stamp
 * threw all of those away. A candle that landed while its series was being snapshotted was never
 * snapshotted; a trend-line settings set stayed permanently dark for whichever series a worker
 * happened to be holding when it was registered, because nothing sweeps an interval twice.
 */
test('PostgreSQL keeps a request raised during a claim', { skip: !databaseUrl }, async () => {
  const db = new pg.Client({ connectionString: databaseUrl });
  await db.connect();
  try {
    await db.query('begin');
    const existing = await db.query(
      "select to_regclass('public.scanner_refresh_queue') as existing",
    );
    assert.equal(existing.rows[0].existing, null, 'Use an empty disposable database');
    // The module's SQL names `public.scanner_refresh_queue` outright, so a temporary table of the
    // same name would not be the one it reads. Created here and rolled back with everything else.
    await db.query(`create table public.scanner_refresh_queue (
      venue text not null, symbol text not null, interval text not null,
      enqueued_at timestamptz not null default now(), attempts integer not null default 0,
      locked_until timestamptz, last_error text,
      primary key (venue, symbol, interval)
    )`);
    await db.query(
      `insert into public.scanner_refresh_queue (venue, symbol, interval)
       values ('stocks','AAPL','1d'), ('stocks','MSFT','1d'), ('stocks','NVDA','1d')`,
    );

    const claimed = await claimRefreshBatch(db, ['1d'], 10, 120_000);
    assert.equal(claimed.length, 3);
    assert.ok(
      claimed.every((entry) => /^\d{4}-\d{2}-\d{2}T[\d:.]+Z$/.test(entry.enqueuedAt)),
      'the stamp has to be UTC and microsecond, or the delete compares two renderings of one time',
    );

    // A new candle for AAPL arrives while the worker holds it, exactly as the ingestion trigger
    // writes it.
    await db.query(
      `insert into public.scanner_refresh_queue (venue, symbol, interval, enqueued_at)
       values ('stocks','AAPL','1d', clock_timestamp())
       on conflict (venue, symbol, interval) do update set
         enqueued_at = excluded.enqueued_at, locked_until = null, attempts = 0`,
    );

    await completeRefresh(db, claimed.filter((entry) => entry.symbol !== 'NVDA'));
    await releaseRefresh(db, claimed.filter((entry) => entry.symbol === 'NVDA'), 'boom');

    const left = await db.query(
      `select symbol, locked_until from public.scanner_refresh_queue order by symbol`,
    );
    assert.deepEqual(
      left.rows.map((row: { symbol: string }) => row.symbol),
      ['AAPL', 'NVDA'],
      'MSFT was done and nothing re-raised it; AAPL was re-raised and NVDA failed',
    );

    // And the survivor is claimable again rather than stuck behind the lease it outlived. The
    // claim is oldest-first, so the failure that kept its original stamp is retried ahead of the
    // request raised a moment ago -- re-raising work does not let it jump the queue.
    assert.deepEqual(
      (await claimRefreshBatch(db, ['1d'], 10, 120_000)).map((entry) => entry.symbol),
      ['NVDA', 'AAPL'],
    );
  } finally {
    await db.query('rollback').catch(() => {});
    await db.end();
  }
});

/**
 * The stale-series sweep runs on every leader start, on the lock session. It used to group
 * `market_candles` to list the series: a sequential scan of the whole heap that held the disk for
 * 25-60 minutes after each deploy and after the daily reboot (2026-11-16: over an hour, behind
 * the v14 rebuild). It now lists them from `market_series_revisions`, one row per series. This
 * database has no `market_candles` table at all, so a sweep that still reads it fails here.
 */
test(
  'the stale-series sweep lists series from the revisions table, never from the candles',
  { skip: !databaseUrl },
  async () => {
    const db = new pg.Client({ connectionString: databaseUrl });
    await db.connect();
    try {
      await db.query('begin');
      const existing = await db.query(
        `select to_regclass('public.scanner_refresh_queue') as queue,
                to_regclass('public.market_candles') as candles`,
      );
      assert.equal(existing.rows[0].queue, null, 'Use an empty disposable database');
      assert.equal(existing.rows[0].candles, null, 'The sweep must not need the candle table');
      await db.query(`create table public.scanner_refresh_queue (
        venue text not null, symbol text not null, interval text not null,
        enqueued_at timestamptz not null default now(), attempts integer not null default 0,
        locked_until timestamptz, last_error text,
        primary key (venue, symbol, interval)
      )`);
      // Migration 037's shape; its candle triggers write one row per series on every change.
      await db.query(`create table public.market_series_revisions (
        venue text not null, symbol text not null, interval text not null,
        revision bigint not null default 1,
        updated_at timestamptz not null default clock_timestamp(),
        changed_from bigint,
        primary key (venue, symbol, interval)
      )`);
      await db.query(`create table public.scanner_metrics (
        venue text not null, symbol text not null, interval text not null,
        algo_version text not null,
        primary key (venue, symbol, interval)
      )`);
      await db.query(
        `insert into public.market_series_revisions (venue, symbol, interval) values
           ('stocks', 'AAPL', '1d'), ('stocks', 'MSFT', '1d'), ('stocks', 'NVDA', '1d'),
           ('indices', 'SPX', '1d'), ('stocks', 'NVDA', '1m'), ('crypto', 'BTCUSDT', '1d')`,
      );
      await db.query(
        `insert into public.scanner_metrics (venue, symbol, interval, algo_version) values
           ('stocks', 'AAPL', '1d', 'v-current'), ('stocks', 'MSFT', '1d', 'v-old')`,
      );
      // A lease a stopped leader left behind is lifted, as the sweep always did.
      await db.query(
        `insert into public.scanner_refresh_queue
           (venue, symbol, interval, enqueued_at, attempts, locked_until)
         values ('stocks', 'MSFT', '1d', now() - interval '1 hour', 3, now() + interval '1 hour')`,
      );

      assert.equal(await enqueueStaleSeries(db, ['1d', '1w'], 'v-current'), 3);

      const queue = await db.query(
        `select venue, symbol, interval, attempts, locked_until, enqueued_at = now() as raised
           from public.scanner_refresh_queue order by venue, symbol, interval`,
      );
      assert.deepEqual(
        queue.rows.map((row: { venue: string; symbol: string; interval: string }) =>
          `${row.venue}:${row.symbol}:${row.interval}`,
        ),
        ['indices:SPX:1d', 'stocks:MSFT:1d', 'stocks:NVDA:1d'],
        'AAPL is current, NVDA 1m is outside the intervals and crypto is not a lake venue',
      );
      const msft = queue.rows.find((row: { symbol: string }) => row.symbol === 'MSFT');
      assert.deepEqual(
        { attempts: msft.attempts, lockedUntil: msft.locked_until, raised: msft.raised },
        { attempts: 0, lockedUntil: null, raised: true },
      );
    } finally {
      await db.query('rollback').catch(() => {});
      await db.end();
    }
  },
);
