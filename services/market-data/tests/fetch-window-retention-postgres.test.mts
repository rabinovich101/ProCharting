import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';

import { claimFetchWindow, createDb, pruneFetchWindows } from '../src/db.ts';

/**
 * `pruneFetchWindows` against the real `market_fetch_windows` schema (migrations 006, 007 and
 * 016). Set FETCH_WINDOW_RETENTION_TEST_DATABASE_URL to an empty, disposable
 * fetch_window_retention_test database.
 */

const databaseUrl = process.env.FETCH_WINDOW_RETENTION_TEST_DATABASE_URL;

interface Receipt {
  label: string;
  start: number;
  end: number;
  bars: number;
  ageHours: number;
  claimed?: boolean;
}

test(
  'PostgreSQL: pruneFetchWindows removes only unclaimed receipts past retention for their kind',
  { skip: !databaseUrl },
  async () => {
    assert.match(
      new URL(databaseUrl!).pathname,
      /\/fetch_window_retention_test$/,
      'Use the dedicated disposable fetch_window_retention_test database.',
    );
    const db = createDb(databaseUrl!, 2);
    try {
      const existing = await db.query(
        "select count(*)::int as count from pg_tables where schemaname = 'public'",
      );
      assert.equal(existing.rows[0].count, 0, 'Use an empty disposable database');
      // Roles are cluster-wide, so a sibling test file may create them at the same moment.
      for (const role of ['anon', 'authenticated', 'service_role']) {
        await db.query(`do $$ begin create role ${role};
          exception when duplicate_object then null; end $$;`);
      }
      for (const migration of [
        '006_market_data_candles.sql',
        '007_market_data_backfill_progress.sql',
        '016_market_fetch_window_claims.sql',
      ]) {
        await db.query(
          await readFile(
            new URL(`../../../infra/supabase/migrations/${migration}`, import.meta.url),
            'utf8',
          ),
        );
      }

      const receipts: Receipt[] = [
        { label: 'bars, 2 h', start: 1_000, end: 2_000, bars: 10, ageHours: 2 },
        { label: 'bars, 8 d', start: 2_000, end: 3_000, bars: 10, ageHours: 8 * 24 },
        { label: 'empty, 8 d', start: 3_000, end: 4_000, bars: 0, ageHours: 8 * 24 },
        { label: 'empty, 32 d', start: 4_000, end: 5_000, bars: 0, ageHours: 32 * 24 },
        {
          label: 'claimed, 40 d',
          start: 5_000,
          end: 6_000,
          bars: 0,
          ageHours: 40 * 24,
          claimed: true,
        },
        { label: 'identity, 8 d', start: 0, end: 0, bars: 5, ageHours: 8 * 24 },
      ];
      for (const receipt of receipts) {
        await db.query(
          `insert into public.market_fetch_windows
             (venue, symbol, interval, provider, window_start, window_end, bars, fetched_at,
              claim_token, claim_bucket_start, claim_expires_at)
           values ('stocks', 'PRUNE', '1d', 'yahoo', $1, $2, $3,
                   now() - $4::double precision * interval '1 hour',
                   $5, $6, case when $5::text is null then null else now() + interval '20 seconds' end)`,
          [
            receipt.start,
            receipt.end,
            receipt.bars,
            receipt.ageHours,
            receipt.claimed ? 'live-owner' : null,
            receipt.claimed ? 1 : null,
          ],
        );
      }

      const kept = async (): Promise<string[]> => {
        const result = await db.query(
          `select window_start from public.market_fetch_windows
            where symbol = 'PRUNE' order by window_start`,
        );
        return result.rows.map(
          (row) => receipts.find((receipt) => receipt.start === Number(row.window_start))!.label,
        );
      };

      assert.equal(await pruneFetchWindows(db, 7, 31, 1_000), 3);
      assert.deepEqual(await kept(), ['bars, 2 h', 'empty, 8 d', 'claimed, 40 d']);
      assert.equal(await pruneFetchWindows(db, 7, 31, 1_000), 0, 'a second run finds nothing');

      // A pruned identity row is recreated by the next claim.
      const token = await claimFetchWindow(
        db,
        'stocks',
        'PRUNE',
        '1d',
        'yahoo',
        0,
        0,
        Date.now(),
        20_000,
      );
      assert.equal(typeof token, 'string');
      const identity = await db.query(
        `select claim_token from public.market_fetch_windows
          where symbol = 'PRUNE' and window_start = 0 and window_end = 0`,
      );
      assert.equal(identity.rows[0]?.claim_token, token);

      // The limit bounds one run.
      await db.query(
        `insert into public.market_fetch_windows
           (venue, symbol, interval, provider, window_start, window_end, bars, fetched_at)
         select 'stocks', 'LIMIT', '1d', 'yahoo', g, g + 1, 1, now() - interval '10 days'
           from generate_series(1, 5) as g`,
      );
      assert.equal(await pruneFetchWindows(db, 7, 31, 2), 2);
      assert.equal(await pruneFetchWindows(db, 7, 31, 1_000), 3);
    } finally {
      // Leaves the disposable database empty for the next run.
      await db.query('drop schema public cascade; create schema public').catch(() => undefined);
      await db.end();
    }
  },
);
