import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import pg from 'pg';

import { sessionBarFoldsOver } from '../../../packages/scanner-core/src/index.ts';
import {
  deleteExpiredSessionBars,
  enqueueSessionBarRefreshes,
  selectCandleTails,
  selectFoldingSessionBars,
  selectDailyExtremeWindows,
  upsertSessionBars,
  type SessionBarRow,
} from '../src/db.ts';

const databaseUrl = process.env.SCANNER_SESSION_BARS_TEST_DATABASE_URL;

const DAY = 86_400_000;
// Friday 2026-10-16 09:30 EDT, the session the bars describe, and the keys around it.
const FRIDAY = Date.UTC(2026, 9, 16, 13, 30);
const THURSDAY = Date.UTC(2026, 9, 15, 13, 30);
const PREVIOUS_FRIDAY = Date.UTC(2026, 9, 9, 13, 30);
const FRIDAY_QUOTE_CLOCK = Date.UTC(2026, 9, 16, 20, 0);
const NOW = Date.UTC(2026, 9, 16, 16, 0);
// The clock the first upserts store at: OLD's bar is still current then, so the reads below meet a
// stored bar that has since aged past the limit.
const OLD_BAR_STORED_AT = PREVIOUS_FRIDAY;

const bar = (symbol: string, close: number, time = FRIDAY): SessionBarRow => ({
  symbol,
  time,
  previousTime: time - DAY,
  open: close - 1,
  high: close + 2,
  low: close - 2,
  close,
  volume: 5_000,
});

/**
 * The fold and the pacer against a real PostgreSQL, with the real migration: the predicate the
 * pacer writes in SQL has to pick exactly the rows `sessionBarFoldsOver` would fold, or it either
 * leaves rows on yesterday's bar or spends its budget on rows a recompute cannot change.
 */
test('PostgreSQL folds and paces session bars as the predicate says', { skip: !databaseUrl }, async (t) => {
  const db = new pg.Client({ connectionString: databaseUrl });
  await db.connect();
  try {
    await db.query('begin');
    const existing = await db.query("select to_regclass('public.scanner_session_bars') as existing");
    assert.equal(existing.rows[0].existing, null, 'Use an empty disposable database');
    await db.query(`
      create table public.market_candles (
        venue text not null, symbol text not null, interval text not null, time bigint not null,
        open float8 not null, high float8 not null, low float8 not null, close float8 not null,
        volume float8 not null, primary key (venue, symbol, interval, time));
      create table public.scanner_metrics (
        venue text not null, symbol text not null, interval text not null, as_of bigint,
        open float8, high float8, low float8, close float8, volume float8,
        updated_at timestamptz not null default now(), primary key (venue, symbol, interval));
      create table public.scanner_refresh_queue (
        venue text not null, symbol text not null, interval text not null,
        enqueued_at timestamptz not null default now(), attempts integer not null default 0,
        locked_until timestamptz, last_error text, primary key (venue, symbol, interval));
      create table public.market_ingestion_state (
        venue text not null, symbol text not null, interval text not null,
        oldest_time bigint, newest_time bigint,
        first_trade_time bigint, history_start_time bigint, history_start_verified_at timestamptz,
        primary key (venue, symbol, interval));
    `);
    await db.query(
      await readFile(
        new URL('../../../infra/supabase/migrations/047_scanner_session_bars.sql', import.meta.url),
        'utf8',
      ),
    );

    // Daily history through Thursday for every symbol but STALE, which stopped on Wednesday; MSFT
    // also holds Friday, keyed at Yahoo's quote clock as a single-session window is until its
    // evening restatement.
    for (const symbol of ['AAPL', 'MSFT', 'NVDA', 'TSLA', 'AMD', 'OLD', 'STALE']) {
      for (let back = 3; back >= (symbol === 'STALE' ? 1 : 0); back -= 1) {
        const time = THURSDAY - back * DAY;
        await db.query(
          `insert into public.market_candles values ('stocks', $1, '1d', $2, 100, 101, 99, 100, 1000)`,
          [symbol, time],
        );
      }
    }
    await db.query(
      `insert into public.market_candles values ('stocks', 'MSFT', '1d', $1, 100, 104, 98, 103, 2000)`,
      [FRIDAY_QUOTE_CLOCK],
    );
    // AAPL and STALE list on their first stored candle, as Yahoo's first trade says.
    for (const symbol of ['AAPL', 'STALE']) {
      await db.query(
        `insert into public.market_ingestion_state (venue, symbol, interval, first_trade_time)
         values ('stocks', $1, '1d', $2)`,
        [symbol, THURSDAY - 3 * DAY],
      );
    }
    await db.query(
      `insert into public.market_candles values ('indices', '^GSPC', '1d', $1, 1, 1, 1, 1, 0)`,
      [THURSDAY],
    );
    // Daily rows: most built from Thursday, NVDA already from its Friday bar, MSFT from the lake's
    // Friday. AMD was built last, AAPL first.
    const metric = async (
      symbol: string,
      asOf: number,
      prices: [number, number, number, number, number],
      updatedAt: string,
    ) =>
      db.query(
        `insert into public.scanner_metrics values ('stocks', $1, '1d', $2, $3, $4, $5, $6, $7, $8)`,
        [symbol, asOf, ...prices, updatedAt],
      );
    await metric('AAPL', THURSDAY, [100, 101, 99, 100, 1000], '2026-10-16T13:00:00Z');
    await metric('MSFT', FRIDAY_QUOTE_CLOCK, [100, 104, 98, 103, 2000], '2026-10-16T13:01:00Z');
    await metric('NVDA', FRIDAY, [149, 152, 148, 150, 5000], '2026-10-16T13:02:00Z');
    await metric('TSLA', THURSDAY, [100, 101, 99, 100, 1000], '2026-10-16T13:03:00Z');
    await metric('AMD', THURSDAY, [100, 101, 99, 100, 1000], '2026-10-16T13:04:00Z');
    await metric('OLD', THURSDAY, [100, 101, 99, 100, 1000], '2026-10-16T13:05:00Z');
    await metric('STALE', THURSDAY - DAY, [100, 101, 99, 100, 1000], '2026-10-16T12:00:00Z');

    await t.test('only symbols with a daily row are stored, and only when a bar changes', async () => {
      const bars = [
        bar('AAPL', 120),
        bar('MSFT', 130),
        bar('NVDA', 150),
        bar('TSLA', 110),
        bar('AMD', 90),
        bar('OLD', 50, PREVIOUS_FRIDAY),
        bar('STALE', 70),
        bar('NOROW', 10),
      ];
      assert.equal(await upsertSessionBars(db, bars, OLD_BAR_STORED_AT), 7);
      assert.equal(
        await upsertSessionBars(db, bars, OLD_BAR_STORED_AT),
        0,
        'an unchanged bar is not rewritten',
      );
      assert.equal(await upsertSessionBars(db, [bar('AAPL', 121)], OLD_BAR_STORED_AT), 1);
      assert.equal(await upsertSessionBars(db, [bar('AAPL', 120)], OLD_BAR_STORED_AT), 1);
      const stored = await db.query('select symbol from public.scanner_session_bars order by symbol');
      assert.deepEqual(
        stored.rows.map((row: { symbol: string }) => row.symbol),
        ['AAPL', 'AMD', 'MSFT', 'NVDA', 'OLD', 'STALE', 'TSLA'],
      );
    });

    await t.test('a daily read folds the bar only where the lake lacks its session', async () => {
      const series = await selectCandleTails(
        db,
        'stocks',
        ['AAPL', 'MSFT', 'OLD', 'STALE'],
        '1d',
        3,
        NOW,
      );
      const byName = new Map(series.map((entry) => [entry.symbol, entry.candles]));
      assert.deepEqual(
        byName.get('AAPL')!.map((candle) => [candle.time, candle.close]),
        [
          [THURSDAY - DAY, 100],
          [THURSDAY, 100],
          [FRIDAY, 120],
        ],
        'the bar is appended and the oldest stored bar makes room',
      );
      assert.equal(byName.get('MSFT')!.at(-1)!.time, FRIDAY_QUOTE_CLOCK, 'the lake row wins');
      assert.equal(byName.get('OLD')!.at(-1)!.time, THURSDAY, 'an expired bar is ignored');
      assert.equal(
        byName.get('STALE')!.at(-1)!.time,
        THURSDAY - DAY,
        'a series without the previous session takes no bar',
      );
      const whole = await selectCandleTails(db, 'stocks', ['AAPL'], '1d', null, NOW);
      assert.equal(whole[0].candles.length, 5);
      const index = await selectCandleTails(db, 'indices', ['^GSPC'], '1d', null, NOW);
      assert.deepEqual(index[0].candles.map((candle) => candle.time), [THURSDAY]);
    });

    await t.test('a custom window ending at the bar includes its range', async () => {
      const opened = THURSDAY - 2 * DAY;
      const [folded, lake] = await selectDailyExtremeWindows(
        db,
        'stocks',
        [
          { symbol: 'AAPL', period: '1M', asOf: FRIDAY, opened },
          { symbol: 'MSFT', period: '1M', asOf: FRIDAY_QUOTE_CLOCK, opened },
        ],
        NOW,
      );
      assert.deepEqual(folded, {
        symbol: 'AAPL',
        period: '1M',
        high: 122,
        low: 99,
        complete: true,
        listedInsideWindow: false,
      });
      assert.deepEqual(lake, {
        symbol: 'MSFT',
        period: '1M',
        high: 104,
        low: 98,
        complete: true,
        listedInsideWindow: false,
      });
    });

    await t.test('a listing younger than the window is current only while the bar folds', async () => {
      // Both list three sessions before Thursday, after this window opens. AAPL's bar follows its
      // Thursday; STALE stopped on Wednesday, so its bar folds over nothing.
      const opened = THURSDAY - 10 * DAY;
      const results = await selectDailyExtremeWindows(
        db,
        'stocks',
        ['AAPL', 'STALE'].map((symbol) => ({
          symbol,
          period: '1M' as const,
          asOf: FRIDAY,
          opened,
        })),
        NOW,
      );
      assert.deepEqual(
        results.map(({ symbol, complete, listedInsideWindow }) => ({
          symbol,
          complete,
          listedInsideWindow,
        })),
        [
          { symbol: 'AAPL', complete: false, listedInsideWindow: true },
          { symbol: 'STALE', complete: false, listedInsideWindow: false },
        ],
      );
    });

    await t.test('a window the listing did not trade in is the bar alone', async () => {
      // The window opens after Thursday's candle, so no stored candle lies inside it. AAPL's bar
      // follows its Thursday and is the whole window; STALE stopped on Wednesday, so its bar folds
      // over nothing; a history-only request never reads the window.
      const opened = THURSDAY + 60 * 60_000;
      const results = await selectDailyExtremeWindows(
        db,
        'stocks',
        [
          { symbol: 'AAPL', period: '30D', asOf: FRIDAY, opened },
          { symbol: 'STALE', period: '30D', asOf: FRIDAY, opened },
          { symbol: 'AAPL', period: '1M', asOf: FRIDAY, opened, historyOnly: true },
        ],
        NOW,
      );
      const incomplete = { high: null, low: null, complete: false, listedInsideWindow: false };
      assert.deepEqual(results, [
        { symbol: 'AAPL', period: '30D', high: 122, low: 118, complete: true, listedInsideWindow: false },
        { symbol: 'STALE', period: '30D', ...incomplete },
        { symbol: 'AAPL', period: '1M', ...incomplete },
      ]);
    });

    await t.test('the overlay reads exactly the bars that fold, as sessionBarFoldsOver says', async () => {
      // MSFT's lake holds Friday, OLD's bar expired, STALE lacks Thursday. NVDA's row was built
      // from its bar, which still folds: whether a row shows the bar is the overlay's business.
      const folding = await selectFoldingSessionBars(db, NOW);
      assert.deepEqual(folding.map((row) => row.symbol).sort(), ['AAPL', 'AMD', 'NVDA', 'TSLA']);
      assert.deepEqual(
        folding.find((row) => row.symbol === 'AAPL'),
        { symbol: 'AAPL', time: FRIDAY, previousTime: THURSDAY, open: 119, high: 122, low: 118, close: 120, volume: 5_000 },
      );
      // The same answer from the TypeScript rule over each stored bar and its newest stored candle.
      const stored = await db.query(
        `select bar.symbol, bar.time, bar.previous_time,
                (select max(time) from public.market_candles as candle
                  where candle.venue = 'stocks' and candle.symbol = bar.symbol
                    and candle.interval = '1d') as latest
           from public.scanner_session_bars as bar`,
      );
      const byRule = (stored.rows as Array<{ symbol: string; time: string; previous_time: string; latest: string | null }>)
        .filter((row) =>
          sessionBarFoldsOver(
            { time: Number(row.time), previousTime: Number(row.previous_time) },
            row.latest === null ? null : Number(row.latest),
            NOW,
          ),
        )
        .map((row) => row.symbol)
        .sort();
      assert.deepEqual(byRule, ['AAPL', 'AMD', 'NVDA', 'TSLA']);
    });

    await t.test('the pacer queues the stalest rows a recompute would change, within its budget', async () => {
      await db.query(
        `insert into public.scanner_refresh_queue (venue, symbol, interval, enqueued_at)
         values ('stocks', 'TSLA', '1d', '2026-10-16T12:00:00Z')`,
      );
      // Budget 2 with TSLA already queued leaves one slot. Candidates are AAPL and AMD: MSFT's lake
      // holds Friday, NVDA was built from this bar, OLD's bar expired, STALE lacks Thursday (and is
      // the stalest row, so a looser test would pick it first), TSLA is queued.
      assert.equal(await enqueueSessionBarRefreshes(db, 2, NOW), 1);
      const queue = async () =>
        (
          await db.query(
            `select symbol, enqueued_at from public.scanner_refresh_queue order by symbol`,
          )
        ).rows as Array<{ symbol: string; enqueued_at: Date }>;
      assert.deepEqual((await queue()).map((row) => row.symbol), ['AAPL', 'TSLA']);
      assert.equal(
        (await queue()).find((row) => row.symbol === 'TSLA')!.enqueued_at.toISOString(),
        '2026-10-16T12:00:00.000Z',
        "another producer's request keeps its place",
      );
      assert.equal(await enqueueSessionBarRefreshes(db, 2, NOW), 0, 'the queue is full');
      assert.equal(await enqueueSessionBarRefreshes(db, 10, NOW), 1);
      assert.deepEqual((await queue()).map((row) => row.symbol), ['AAPL', 'AMD', 'TSLA']);

      // Once the lake stores Friday the bar no longer folds, so it stops being a candidate even
      // though the row and the bar still disagree.
      await db.query(`delete from public.scanner_refresh_queue`);
      await db.query(
        `insert into public.market_candles
         select 'stocks', symbol, '1d', $1, 100, 101, 99, 100, 1000
           from unnest(array['AAPL', 'AMD', 'TSLA']) as symbol`,
        [FRIDAY],
      );
      assert.equal(await enqueueSessionBarRefreshes(db, 10, NOW), 0);
    });

    await t.test('expired bars are deleted', async () => {
      assert.equal(await deleteExpiredSessionBars(db, NOW), 1);
      const left = await db.query(`select count(*)::int as count from public.scanner_session_bars`);
      assert.equal(left.rows[0].count, 6);
    });

    await t.test('a bar the expiry would delete is never stored', async () => {
      // OLD has a daily row, so only the age filter keeps the provider's stale bar out; the other
      // bars repeat what is stored, so no row may move.
      const payload = [
        bar('AAPL', 120),
        bar('MSFT', 130),
        bar('NVDA', 150),
        bar('TSLA', 110),
        bar('AMD', 90),
        bar('STALE', 70),
        bar('OLD', 50, PREVIOUS_FRIDAY),
      ];
      const versions = async () =>
        (
          await db.query(
            `select symbol, ctid::text as ctid, xmin::text as xmin
               from public.scanner_session_bars order by symbol`,
          )
        ).rows;
      const count = async () =>
        (await db.query(`select count(*)::int as count from public.scanner_session_bars`)).rows[0]
          .count;
      const before = await versions();
      for (const cycle of [1, 2]) {
        assert.equal(await upsertSessionBars(db, payload, NOW), 0, `cycle ${cycle} writes nothing`);
        assert.equal(await count(), 6, `cycle ${cycle} does not insert OLD`);
        assert.equal(await deleteExpiredSessionBars(db, NOW), 0, `cycle ${cycle} deletes nothing`);
        assert.deepEqual(await versions(), before, `cycle ${cycle} leaves every row in place`);
      }
    });
  } finally {
    await db.query('rollback').catch(() => {});
    await db.end();
  }
});
