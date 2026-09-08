import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';

import {
  claimFetchWindow,
  createDb,
  getIngestionState,
  logFetchWindow,
  markSeriesUnavailable,
  selectLatestCandles,
  selectRangeCandles,
  updateIngestionState,
  updateTailCursor,
  upsertCandles,
  wasWindowFetchedRecently,
} from '../src/db.ts';
import { getLakeCandles } from '../src/gapfill.ts';
import {
  ensureStockAdjustment,
  verifyFetchedStockAdjustment,
  type StockAdjustmentDependencies,
} from '../src/stock-adjustments.ts';
import { StockAdjustmentPendingError } from '../src/stock-adjustment-types.ts';
import { parseStockSplits, stockSplitSignature } from '../src/stock-splits.ts';
import { createServer } from '../src/server.ts';
import type { SourcedCandle } from '../src/types.ts';

const splitTime = Date.parse('2026-08-11T13:30:00Z');
const now = Date.now();
const split = { time: splitTime, numerator: 2, denominator: 1 };
const payload = (splits: unknown) => ({
  chart: {
    error: null,
    result: [{ meta: { symbol: 'MNST' }, indicators: { quote: [{}] }, events: { splits } }],
  },
});

test('split metadata uses effective dates, canonical ordering, and excludes future actions', () => {
  const parsed = parseStockSplits(
    payload({
      announcement: { date: splitTime / 1000, numerator: 2, denominator: 1 },
      future: { date: now / 1000 + 100, numerator: 1, denominator: 10 },
    }),
    now,
  );
  assert.deepEqual(parsed, [split]);
  assert.equal(stockSplitSignature(parsed), stockSplitSignature([split]));
  assert.notEqual(stockSplitSignature(parsed), stockSplitSignature([{ ...split, numerator: 3 }]));
});

test('empty actions are valid, malformed or ambiguous metadata is not an empty baseline', () => {
  assert.deepEqual(parseStockSplits(payload({}), now), []);
  for (const invalid of [
    null,
    {},
    { chart: { result: [] } },
    payload(null),
    payload({ bad: {} }),
    payload({ bad: { date: splitTime / 1000, numerator: 0, denominator: 1 } }),
    payload({
      a: { date: splitTime / 1000, numerator: 2, denominator: 1 },
      b: { date: splitTime / 1000, numerator: 3, denominator: 1 },
    }),
  ]) {
    assert.throws(() => parseStockSplits(invalid, now));
  }
});

const testDatabaseUrl = process.env.STOCK_ADJUSTMENT_TEST_DATABASE_URL;
test(
  'stock chart cold-deploy recovery uses bounded verified rows in real Postgres',
  {
    skip: !testDatabaseUrl,
  },
  async (t) => {
    const db = createDb(testDatabaseUrl!, 4);
    const existing = await db.query("select to_regclass('public.market_candles') as existing");
    assert.equal(existing.rows[0].existing, null, 'Use an empty, dedicated test database.');
    const originalFetch = globalThis.fetch;
    const originalNow = Date.now;
    const credentialKeys = [
      'ALPACA_API_KEY',
      'ALPACA_API_KEY_ID',
      'ALPACA_SECRET_KEY',
      'ALPACA_API_SECRET_KEY',
    ];
    const credentials = credentialKeys.map((key) => process.env[key]);
    for (const key of credentialKeys) delete process.env[key];
    Date.now = () => now;
    await db.query(`do $$ begin
    if not exists (select 1 from pg_roles where rolname = 'anon') then create role anon; end if;
    if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated; end if;
    if not exists (select 1 from pg_roles where rolname = 'service_role') then create role service_role; end if;
  end $$`);
    for (const migration of [
      '006_market_data_candles.sql',
      '007_market_data_backfill_progress.sql',
      '016_market_fetch_window_claims.sql',
      '017_market_candle_provenance.sql',
      '029_stock_adjustment_epochs.sql',
      '030_stock_candle_adjustment_epochs.sql',
    ]) {
      const sql = await readFile(
        new URL(`../../../infra/supabase/migrations/${migration}`, import.meta.url),
        'utf8',
      );
      const indexOffset = migration.startsWith('030_') ? sql.search(/^create index/im) : -1;
      if (indexOffset < 0) await db.query(sql);
      else {
        await db.query(sql.slice(0, indexOffset));
        await db.query(sql.slice(indexOffset));
      }
    }
    const canonical: SourcedCandle[] = [
      {
        time: Date.parse('2026-09-02T13:30:00Z'),
        open: 45,
        high: 46,
        low: 44,
        close: 45.5,
        volume: 1_000,
        sourceProvider: 'yahoo',
      },
      {
        time: Date.parse('2026-09-03T13:30:00Z'),
        open: 44,
        high: 45,
        low: 43,
        close: 44.5,
        volume: 2_000,
        sourceProvider: 'yahoo',
      },
      {
        time: Date.parse('2026-09-04T13:30:00Z'),
        open: 43.78,
        high: 44.17,
        low: 43.65,
        close: 43.82,
        volume: 3_000,
        sourceProvider: 'yahoo',
      },
    ];
    const dailyEnd = canonical.at(-1)!.time;
    const withoutSource = (rows: SourcedCandle[]) =>
      rows.map(({ sourceProvider: _provider, ...row }) => row);
    let splits = [split];
    let metadataUnavailable = false;
    let metadataChecks = 0;
    const barRequests: string[] = [];
    const dependencies: StockAdjustmentDependencies = {
      now: () => now,
      fetchSplits: async () => {
        metadataChecks += 1;
        if (metadataUnavailable) throw new Error('Metadata temporarily unavailable');
        return splits;
      },
    };
    const checkAdjustment: typeof ensureStockAdjustment = (pool, venue, symbol, signal) =>
      ensureStockAdjustment(pool, venue, symbol, signal, dependencies);
    globalThis.fetch = (async (input) => {
      const url = new URL(String(input));
      assert.match(url.hostname, /yahoo/);
      if (url.searchParams.get('range') === 'max') {
        const events = Object.fromEntries(
          splits.map((event, index) => [
            String(index),
            {
              date: event.time / 1_000,
              numerator: event.numerator,
              denominator: event.denominator,
            },
          ]),
        );
        return new Response(JSON.stringify(payload(events)), { status: 200 });
      }
      const interval = url.searchParams.get('interval') ?? '';
      barRequests.push(interval);
      if (interval !== '1d')
        throw new Error('Historical one-minute data is permanently unavailable');
      return new Response(
        JSON.stringify({
          chart: {
            error: null,
            result: [
              {
                meta: { symbol: 'MNST' },
                timestamp: canonical.map((row) => row.time / 1_000),
                indicators: {
                  quote: [
                    {
                      open: canonical.map((row) => row.open),
                      high: canonical.map((row) => row.high),
                      low: canonical.map((row) => row.low),
                      close: canonical.map((row) => row.close),
                      volume: canonical.map((row) => row.volume),
                    },
                  ],
                },
              },
            ],
          },
        }),
        { status: 200 },
      );
    }) as typeof fetch;
    const rawDaily = async () =>
      (
        await db.query(
          `select time, open, high, low, close, volume, source_provider as "sourceProvider", adjustment_epoch as "adjustmentEpoch"
     from public.market_candles where symbol = 'MNST' and interval = '1d' order by time`,
        )
      ).rows;
    const seed = async () => {
      await db.query(`truncate public.market_candles, public.market_fetch_windows,
      public.market_ingestion_state, public.stock_adjustment_state, public.stock_adjustment_audit`);
      splits = [split];
      metadataUnavailable = false;
      metadataChecks = 0;
      barRequests.length = 0;
      for (const [index, row] of canonical.entries()) {
        const multiplier = index === 1 ? 0.5 : 2;
        await db.query(
          `insert into public.market_candles
        (venue, symbol, interval, time, open, high, low, close, volume, source_provider)
        values ('stocks', 'MNST', '1d', $1, $2, $3, $4, $5, $6, 'alpaca_sip')`,
          [
            row.time,
            row.open * multiplier,
            row.high * multiplier,
            row.low * multiplier,
            row.close * multiplier,
            row.volume,
          ],
        );
      }
      await db.query(
        `insert into public.market_candles
      (venue, symbol, interval, time, open, high, low, close, volume, source_provider)
      values ('stocks', 'MNST', '1m', $1, 20, 21, 19, 20, 100, 'yahoo')`,
        [Date.parse('2010-10-07T13:30:00Z')],
      );
    };
    const request = {
      venue: 'stocks' as const,
      symbol: 'MNST',
      interval: '1d' as const,
      limit: 3,
      end: dailyEnd,
      refreshTail: true,
    };
    try {
      await t.test(
        'cold deploy establishes metadata without fetching any stored interval',
        async () => {
          await seed();
          const before = await rawDaily();
          assert.equal(await checkAdjustment(db, 'stocks', 'MNST'), 1);
          assert.equal(metadataChecks, 1);
          assert.deepEqual(barRequests, []);
          assert.deepEqual(await rawDaily(), before, 'baseline never rewrites all stored history');
          assert.deepEqual(await selectLatestCandles(db, 'stocks', 'MNST', '1d', dailyEnd, 3), []);
          const server = createServer(db, { checkAdjustment });
          server.listen(0, '127.0.0.1');
          await once(server, 'listening');
          try {
            const address = server.address();
            assert.ok(address && typeof address === 'object');
            const response = await originalFetch(
              `http://127.0.0.1:${address.port}/candles?venue=stocks&symbol=MNST&interval=1d&limit=3&endTime=${dailyEnd}&refreshTail=true`,
            );
            assert.equal(response.status, 200);
            assert.equal(response.headers.get('x-stock-adjustment-epoch'), '1');
            assert.equal(response.headers.get('x-market-data-refresh'), 'fresh');
            assert.deepEqual(
              await response.json(),
              canonical.map((row) => [
                row.time,
                row.open,
                row.high,
                row.low,
                row.close,
                row.volume,
              ]),
            );
          } finally {
            await new Promise<void>((resolve) => server.close(() => resolve()));
          }
          assert.deepEqual(
            barRequests,
            ['1d'],
            'unavailable old one-minute history cannot block daily bootstrap',
          );
          assert.deepEqual(
            await rawDaily(),
            canonical.map((row) => ({ ...row, adjustmentEpoch: 1 })),
          );
          assert.equal(
            (
              await db.query(
                `select adjustment_epoch from public.market_candles where interval = '1m'`,
              )
            ).rows[0].adjustment_epoch,
            null,
          );
        },
      );

      await t.test(
        'failed-deploy pending baseline recovers without a whole-symbol candle scan',
        async () => {
          await seed();
          await db.query(
            `insert into public.stock_adjustment_state (symbol, pending) values ('MNST', true)`,
          );
          const result = await getLakeCandles(db, request, checkAdjustment);
          assert.equal(result.adjustmentEpoch, 1);
          assert.deepEqual(result.candles, withoutSource(canonical));
          assert.deepEqual(barRequests, ['1d']);
          assert.deepEqual(
            (await db.query('select epoch, pending from public.stock_adjustment_state')).rows,
            [{ epoch: 1, pending: false }],
          );
        },
      );

      await t.test(
        'old-epoch empty evidence and live claims cannot suppress a fresh daily fetch',
        async () => {
          await seed();
          await logFetchWindow(db, 'stocks', 'MNST', '1d', 'yahoo', -3, -3, 0, 0);
          await logFetchWindow(db, 'stocks', 'MNST', '1d', 'alpaca', -3, -3, 0, 0);
          const priorClaim = await claimFetchWindow(
            db,
            'stocks',
            'MNST',
            '1d',
            'yahoo',
            -3,
            -3,
            now,
            60_000,
            0,
          );
          assert.ok(priorClaim);
          const result = await getLakeCandles(db, request, checkAdjustment);
          assert.deepEqual(result.candles, withoutSource(canonical));
          assert.deepEqual(barRequests, ['1d']);
          const rows = (
            await db.query(`select adjustment_epoch, claim_token from public.market_fetch_windows
        where provider = 'yahoo' and window_start = -3 and window_end = -3`)
          ).rows;
          assert.deepEqual(rows, [{ adjustment_epoch: 1, claim_token: null }]);
          assert.equal(
            await wasWindowFetchedRecently(db, 'stocks', 'MNST', '1d', 'yahoo', -3, -3, 60_000, 1),
            true,
          );
          assert.equal(
            await wasWindowFetchedRecently(db, 'stocks', 'MNST', '1d', 'yahoo', -3, -3, 60_000, 0),
            false,
          );
          await logFetchWindow(db, 'stocks', 'MNST', '1d', 'yahoo', 1, dailyEnd, 3, 0);
          await logFetchWindow(db, 'stocks', 'MNST', '1d', 'yahoo', 1, dailyEnd, 3, 1);
          assert.equal(
            await wasWindowFetchedRecently(
              db,
              'stocks',
              'MNST',
              '1d',
              'yahoo',
              1,
              dailyEnd,
              60_000,
              1,
            ),
            true,
          );
          await logFetchWindow(db, 'stocks', 'MNST', '1d', 'yahoo', 1, dailyEnd, 0, 0);
          assert.equal(
            await wasWindowFetchedRecently(
              db,
              'stocks',
              'MNST',
              '1d',
              'yahoo',
              1,
              dailyEnd,
              60_000,
              1,
            ),
            true,
            'late older evidence cannot downgrade the current epoch',
          );
          const currentClaim = await claimFetchWindow(
            db,
            'stocks',
            'MNST',
            '1d',
            'yahoo',
            2,
            dailyEnd,
            now,
            60_000,
            1,
          );
          assert.ok(currentClaim);
          assert.equal(
            await claimFetchWindow(
              db,
              'stocks',
              'MNST',
              '1d',
              'yahoo',
              2,
              dailyEnd,
              now,
              60_000,
              0,
            ),
            null,
            'a stale worker cannot steal a current-epoch live claim',
          );
        },
      );

      await t.test(
        'old progress and unavailable markers cannot suppress or contaminate verified bounded recovery',
        async () => {
          await seed();
          await db.query(
            `insert into public.market_ingestion_state
        (venue, symbol, interval, oldest_time, newest_time, tail_cursor, tail_provider, tail_contiguous, unavailable_until, adjustment_epoch)
        values ('stocks', 'MNST', '1d', 1, $1, $1, 'yahoo', true, clock_timestamp() + interval '1 day', 0)`,
            [now + 86_400_000],
          );
          await checkAdjustment(db, 'stocks', 'MNST');
          assert.deepEqual(await getIngestionState(db, 'stocks', 'MNST', '1d'), {
            oldestTime: null,
            newestTime: null,
            tailCursor: null,
            tailProvider: null,
            tailContiguous: true,
            unavailableUntil: null,
          });
          const result = await getLakeCandles(db, request, checkAdjustment);
          assert.deepEqual(result.candles, withoutSource(canonical));
          const verified = await getIngestionState(db, 'stocks', 'MNST', '1d');
          assert.equal(verified.oldestTime, canonical[0].time);
          assert.equal(verified.newestTime, dailyEnd);
          assert.equal(verified.unavailableUntil, null);
          await updateTailCursor(db, 'stocks', 'MNST', '1d', now + 86_400_000, 'yahoo', true, 0);
          await markSeriesUnavailable(db, 'stocks', 'MNST', '1d', 'yahoo', now + 86_400_000, 0);
          assert.equal(
            await updateIngestionState(db, 'stocks', 'MNST', '1d', 1, now, 1, now, 86_400_000, 0),
            false,
          );
          assert.deepEqual(
            await getIngestionState(db, 'stocks', 'MNST', '1d'),
            verified,
            'late old workers cannot restore obsolete progress',
          );
        },
      );

      await t.test(
        'a new epoch invalidates old rows and rejects an in-flight previous-epoch write',
        async () => {
          await seed();
          const initial = await getLakeCandles(db, request, checkAdjustment);
          let release: () => void = () => {};
          const gate = new Promise<void>((resolve) => {
            release = resolve;
          });
          const delayedWrite = gate.then(() =>
            upsertCandles(db, 'stocks', 'MNST', '1d', canonical, initial.adjustmentEpoch),
          );
          await db.query(`update public.stock_adjustment_state set checked_at = null`);
          splits = [...splits, { time: now - 1_000, numerator: 3, denominator: 1 }];
          assert.equal(await checkAdjustment(db, 'stocks', 'MNST'), 2);
          assert.deepEqual(await selectRangeCandles(db, 'stocks', 'MNST', '1d', 1, now), []);
          const rejected = assert.rejects(delayedWrite, StockAdjustmentPendingError);
          release();
          await rejected;
          assert.ok((await rawDaily()).every((row) => row.adjustmentEpoch === 1));
          await upsertCandles(db, 'stocks', 'MNST', '1d', canonical, 2);
          assert.deepEqual(
            await selectLatestCandles(db, 'stocks', 'MNST', '1d', dailyEnd, 3),
            withoutSource(canonical),
          );
        },
      );

      await t.test(
        'newly observed splits bypass a fresh metadata TTL without fetching other intervals',
        async () => {
          await seed();
          await getLakeCandles(db, request, checkAdjustment);
          splits = [...splits, { time: now - 1_000, numerator: 3, denominator: 1 }];
          const requestsBefore = barRequests.length;
          await assert.rejects(
            verifyFetchedStockAdjustment(
              db,
              'stocks',
              'MNST',
              1,
              {
                splitEvents: splits,
                splitEventCoverage: { start: 0, end: now },
              },
              undefined,
              dependencies,
            ),
            (error: unknown) =>
              error instanceof StockAdjustmentPendingError && error.adjustmentEpoch === 2,
          );
          assert.equal(barRequests.length, requestsBefore);
          assert.deepEqual(await selectLatestCandles(db, 'stocks', 'MNST', '1d', dailyEnd, 3), []);
        },
      );

      await t.test(
        'metadata outage serves only established current rows as degraded and forbids unverified writes',
        async () => {
          await seed();
          await getLakeCandles(db, request, checkAdjustment);
          const before = await rawDaily();
          const requestsBefore = barRequests.length;
          await db.query(
            `update public.stock_adjustment_state set checked_at = to_timestamp($1 / 1000.0)`,
            [now - 16 * 60_000],
          );
          metadataUnavailable = true;
          const result = await getLakeCandles(db, request, checkAdjustment);
          assert.equal(result.adjustmentEpoch, 1);
          assert.equal(result.refresh, 'degraded');
          assert.deepEqual(result.candles, withoutSource(canonical));
          assert.equal(
            barRequests.length,
            requestsBefore,
            'metadata failure must not fetch or tag new bars',
          );
          await assert.rejects(
            upsertCandles(db, 'stocks', 'MNST', '1d', canonical, 1),
            StockAdjustmentPendingError,
          );
          assert.deepEqual(await rawDaily(), before);
          metadataUnavailable = false;
          assert.equal(
            await checkAdjustment(db, 'stocks', 'MNST'),
            1,
            'metadata recovery does not fabricate a new adjustment',
          );
        },
      );

      await t.test(
        'metadata timeout returns verified cached rows within the gateway budget and releases its lease',
        { timeout: 8_000 },
        async () => {
          await seed();
          await getLakeCandles(db, request, checkAdjustment);
          const before = await rawDaily();
          const requestsBefore = barRequests.length;
          await db.query('update public.stock_adjustment_state set checked_at = null');
          let aborted = false;
          const slowDependencies: StockAdjustmentDependencies = {
            now: () => now,
            fetchSplits: async (_symbol, timeoutMs, _now, signal) => {
              assert.ok(timeoutMs <= 3_000);
              assert.ok(signal);
              return new Promise((_, reject) => {
                signal.addEventListener(
                  'abort',
                  () => {
                    aborted = true;
                    reject(signal.reason);
                  },
                  { once: true },
                );
              });
            },
          };
          const started = performance.now();
          const result = await getLakeCandles(db, request, (pool, venue, symbol, signal) =>
            ensureStockAdjustment(pool, venue, symbol, signal, slowDependencies),
          );
          assert.ok(aborted, 'the metadata operation receives its total deadline signal');
          assert.ok(
            performance.now() - started < 6_000,
            'degraded fallback fits the gateway deadline',
          );
          assert.equal(result.adjustmentEpoch, 1);
          assert.equal(result.refresh, 'degraded');
          assert.deepEqual(result.candles, withoutSource(canonical));
          assert.equal(barRequests.length, requestsBefore);
          assert.deepEqual(await rawDaily(), before);
          assert.deepEqual(
            (
              await db.query(
                'select lease_token, lease_expires_at, pending from public.stock_adjustment_state',
              )
            ).rows,
            [{ lease_token: null, lease_expires_at: null, pending: false }],
          );
        },
      );

      await t.test(
        'late historical-response metadata failure preserves cached rows without persisting new bars',
        async () => {
          await seed();
          await getLakeCandles(db, request, checkAdjustment);
          const before = await rawDaily();
          const requestsBefore = barRequests.length;
          await db.query('truncate public.market_fetch_windows');
          const providerFetch = globalThis.fetch;
          globalThis.fetch = (async (input, init) => {
            const url = new URL(String(input));
            if (url.searchParams.get('range') === 'max') {
              throw new Error('Metadata failed after the historical candle response');
            }
            const response = await providerFetch(input, init);
            const body = await response.json();
            body.chart.result[0].indicators.quote[0].volume = [9_001, 9_002, 9_003];
            return new Response(JSON.stringify(body), { status: 200 });
          }) as typeof fetch;
          try {
            const result = await getLakeCandles(db, request, checkAdjustment);
            assert.equal(result.adjustmentEpoch, 1);
            assert.equal(result.refresh, 'degraded');
            assert.deepEqual(result.candles, withoutSource(canonical));
            assert.ok(
              barRequests.length > requestsBefore,
              'failure occurs after bars were fetched',
            );
            assert.deepEqual(
              await rawDaily(),
              before,
              'unverified fetched volumes are never written',
            );
            const state = (
              await db.query(
                'select pending, checked_at from public.stock_adjustment_state where symbol = $1',
                ['MNST'],
              )
            ).rows[0];
            assert.deepEqual(state, { pending: false, checked_at: null });
          } finally {
            globalThis.fetch = providerFetch;
          }
        },
      );

      await t.test(
        'metadata failure cannot expose unverified legacy rows or a known pending action',
        async () => {
          await seed();
          metadataUnavailable = true;
          await assert.rejects(
            getLakeCandles(db, request, checkAdjustment),
            StockAdjustmentPendingError,
          );
          assert.deepEqual(barRequests, []);
          metadataUnavailable = false;
          await getLakeCandles(db, request, checkAdjustment);
          await db.query(`update public.stock_adjustment_state set pending = true`);
          metadataUnavailable = true;
          await assert.rejects(
            getLakeCandles(db, request, checkAdjustment),
            StockAdjustmentPendingError,
          );
        },
      );

      await t.test(
        'external HTTP writes require a matching verified epoch, including during metadata outage',
        async () => {
          await seed();
          await getLakeCandles(db, request, checkAdjustment);
          const server = createServer(db, {
            checkAdjustment,
            verifyAdjustment: (pool, venue, symbol, epoch, observation, signal) =>
              verifyFetchedStockAdjustment(
                pool,
                venue,
                symbol,
                epoch,
                observation,
                signal,
                dependencies,
              ),
          });
          server.listen(0, '127.0.0.1');
          await once(server, 'listening');
          try {
            const address = server.address();
            assert.ok(address && typeof address === 'object');
            const url = `http://127.0.0.1:${address.port}/ingest`;
            const body = {
              venue: 'stocks',
              symbol: 'MNST',
              interval: '1d',
              candles: [[dailyEnd + 86_400_000, 43, 44, 42, 43, 1_000]],
            };
            const post = (adjustmentEpoch?: number) =>
              originalFetch(url, {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({
                  ...body,
                  ...(adjustmentEpoch === undefined ? {} : { adjustmentEpoch }),
                }),
              });
            assert.equal((await post()).status, 400);
            const stale = await post(0);
            assert.equal(stale.status, 409);
            assert.equal(stale.headers.get('x-stock-adjustment-epoch'), '1');
            await db.query(`update public.stock_adjustment_state set checked_at = null`);
            metadataUnavailable = true;
            const unavailable = await post(1);
            assert.equal(unavailable.status, 503);
            assert.equal(unavailable.headers.get('x-stock-adjustment-pending'), 'true');
            assert.equal(
              (await rawDaily()).length,
              3,
              'no external rows survive an unverified metadata check',
            );
            metadataUnavailable = false;
            assert.equal((await post(1)).status, 200);
            assert.equal((await rawDaily()).at(-1).adjustmentEpoch, 1);
          } finally {
            await new Promise<void>((resolve) => server.close(() => resolve()));
          }
        },
      );

      await t.test(
        'epoch advancement replaces legacy SIP but preserves SIP priority within the current epoch',
        async () => {
          await seed();
          await getLakeCandles(db, request, checkAdjustment);
          const sip = { ...canonical[0], sourceProvider: 'alpaca_sip' as const, volume: 9_999 };
          await upsertCandles(db, 'stocks', 'MNST', '1d', [sip], 1);
          assert.equal(await upsertCandles(db, 'stocks', 'MNST', '1d', [canonical[0]], 1), 0);
          assert.equal((await rawDaily())[0].volume, 9_999);
          await upsertCandles(db, 'stocks', 'MNST', '1d', [{ ...sip, close: sip.close + 0.1 }]);
          assert.equal(
            (await rawDaily())[0].adjustmentEpoch,
            null,
            'unverified maintenance cannot retain a verified tag',
          );
          assert.deepEqual(
            await selectLatestCandles(db, 'stocks', 'MNST', '1d', dailyEnd, 3),
            withoutSource(canonical.slice(1)),
          );
        },
      );
    } finally {
      globalThis.fetch = originalFetch;
      Date.now = originalNow;
      credentialKeys.forEach((key, index) => {
        if (credentials[index] === undefined) delete process.env[key];
        else process.env[key] = credentials[index];
      });
      await db.query(`drop table public.stock_adjustment_audit, public.stock_adjustment_state,
      public.market_candles, public.market_fetch_windows, public.market_ingestion_state`);
      await db.end();
    }
  },
);
