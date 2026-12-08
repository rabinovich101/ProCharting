import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  SESSION_BAR_MAX_AGE_MS,
  foldSessionBar,
  isNewYorkSessionOpenKey,
  sessionBarFoldsOver,
  type Candle,
} from '../../../packages/scanner-core/src/index.ts';
import { selectCandleTails, selectDailyExtremeWindows, type DbQueryExecutor } from '../src/db.ts';
import { isSessionBarFetchWindow, refreshSessionBars } from '../src/session-bar-worker.ts';
import { normalizeSessionBarPayload } from '../src/tradingview.ts';

const HOUR = 3_600_000;
const DAY = 86_400_000;
// Friday 2026-10-16 09:30 EDT and the Thursday before it, the keys the lake and TradingView use.
const FRIDAY = Date.UTC(2026, 9, 16, 13, 30);
const THURSDAY = Date.UTC(2026, 9, 15, 13, 30);
const FRIDAY_NOON = Date.UTC(2026, 9, 16, 16, 0);

const candle = (time: number, close = 100): Candle => ({
  time,
  open: close,
  high: close + 1,
  low: close - 1,
  close,
  volume: 1_000,
});

test('a session bar key is the 09:30 New York open in either season', () => {
  assert.equal(isNewYorkSessionOpenKey(FRIDAY), true);
  assert.equal(isNewYorkSessionOpenKey(Date.UTC(2026, 11, 1, 14, 30)), true, 'EST open');
  assert.equal(isNewYorkSessionOpenKey(Date.UTC(2026, 11, 1, 13, 30)), false, '08:30 EST');
  assert.equal(isNewYorkSessionOpenKey(FRIDAY + 1_000), false);
  assert.equal(isNewYorkSessionOpenKey(Date.UTC(2026, 9, 16, 20, 0)), false, 'quote clock');
  assert.equal(isNewYorkSessionOpenKey(FRIDAY + 0.5), false);
});

const FRIDAY_BAR = { time: FRIDAY, previousTime: THURSDAY };

test('a bar folds only onto a series that holds the previous session and not its own', () => {
  assert.equal(sessionBarFoldsOver(FRIDAY_BAR, THURSDAY, FRIDAY_NOON), true);
  // Thursday 23:59 New York is still Thursday's session, whatever its UTC date.
  assert.equal(sessionBarFoldsOver(FRIDAY_BAR, Date.UTC(2026, 9, 16, 3, 59), FRIDAY_NOON), true);
  // The lake holds Friday: at the open, at Yahoo's quote clock, or restated after midnight UTC.
  assert.equal(sessionBarFoldsOver(FRIDAY_BAR, FRIDAY, FRIDAY_NOON), false);
  assert.equal(sessionBarFoldsOver(FRIDAY_BAR, Date.UTC(2026, 9, 16, 20, 0), FRIDAY_NOON), false);
  assert.equal(sessionBarFoldsOver(FRIDAY_BAR, Date.UTC(2026, 9, 17, 1, 20), FRIDAY_NOON), false);
  // A series that stopped before the previous session: the bar would turn a multi-day move into
  // one session's change.
  assert.equal(sessionBarFoldsOver(FRIDAY_BAR, THURSDAY - DAY, FRIDAY_NOON), false);
  // A listing that did not trade Thursday: the provider's previous bar is Wednesday and the lake's
  // flat Thursday row is newer than it.
  assert.equal(
    sessionBarFoldsOver({ time: FRIDAY, previousTime: THURSDAY - DAY }, THURSDAY, FRIDAY_NOON),
    true,
  );
  // A bar alone never makes a row.
  assert.equal(sessionBarFoldsOver(FRIDAY_BAR, undefined, FRIDAY_NOON), false);
  assert.equal(sessionBarFoldsOver(FRIDAY_BAR, null, FRIDAY_NOON), false);
});

test('a bar from the future or older than the age limit does not fold', () => {
  assert.equal(sessionBarFoldsOver(FRIDAY_BAR, THURSDAY, FRIDAY - HOUR), false);
  assert.equal(sessionBarFoldsOver(FRIDAY_BAR, THURSDAY, FRIDAY + SESSION_BAR_MAX_AGE_MS), true);
  assert.equal(sessionBarFoldsOver(FRIDAY_BAR, THURSDAY, FRIDAY + SESSION_BAR_MAX_AGE_MS + 1), false);
});

test('folding appends the bar and keeps a limited read at its length', () => {
  const stored = [candle(THURSDAY - 2 * DAY), candle(THURSDAY - DAY), candle(THURSDAY)];
  const bar = { ...candle(FRIDAY, 120), previousTime: THURSDAY };
  const appended = candle(FRIDAY, 120);
  assert.deepEqual(foldSessionBar(stored, bar, FRIDAY_NOON), [...stored, appended]);
  assert.deepEqual(foldSessionBar(stored, bar, FRIDAY_NOON, 3), [stored[1], stored[2], appended]);
  assert.deepEqual(foldSessionBar(stored, bar, FRIDAY_NOON, 1), [appended]);
  assert.deepEqual(foldSessionBar(stored, bar, FRIDAY_NOON, 10), [...stored, appended]);
  assert.deepEqual(foldSessionBar(stored, undefined, FRIDAY_NOON), stored);
  assert.deepEqual(foldSessionBar([], bar, FRIDAY_NOON), []);
  const withFriday = [...stored, candle(FRIDAY, 110)];
  assert.deepEqual(foldSessionBar(withFriday, bar, FRIDAY_NOON), withFriday, 'the lake wins');
  const stopped = stored.slice(0, 2);
  assert.deepEqual(foldSessionBar(stopped, bar, FRIDAY_NOON), stopped, 'Thursday is missing');
});

test('the provider payload keeps valid New York session bars in milliseconds', () => {
  const seconds = FRIDAY / 1_000;
  const previous = THURSDAY / 1_000;
  const rows = normalizeSessionBarPayload({
    totalCount: 10,
    data: [
      { s: 'NASDAQ:AAPL', d: ['AAPL', 'stock', seconds, 346.085, 347.82, 340.46, 343.46, 59946184, previous] },
      { s: 'AMEX:SPY', d: ['SPY', 'fund', seconds, 773.24, 773.25, 760.64, 763.25, 64384579, previous] },
      { s: 'NYSE:TSM', d: ['TSM', 'dr', seconds, 421.22, 421.5, 410.58, 412.61, 16674788, previous] },
      // A second listing of a ticker loses to the first, which the request sorts by market cap.
      { s: 'OTC:AAPL', d: ['AAPL', 'stock', seconds, 1, 1, 1, 1, 1, previous] },
      { s: 'NYSE:XBOND', d: ['XBOND', 'bond', seconds, 10, 10, 10, 10, 10, previous] },
      { s: 'NYSE:LATE', d: ['LATE', 'stock', seconds + 3_600, 10, 11, 9, 10, 10, previous] },
      { s: 'NYSE:WIDE', d: ['WIDE', 'stock', seconds, 10, 9, 8, 10, 10, previous] },
      { s: 'NYSE:NULL', d: ['NULL', 'stock', seconds, null, 11, 9, 10, 10, previous] },
      // A first-day listing has no previous bar.
      { s: 'NYSE:IPO', d: ['IPO', 'stock', seconds, 10, 11, 9, 10, 10, null] },
      { s: 'NYSE:SAME', d: ['SAME', 'stock', seconds, 10, 11, 9, 10, 10, seconds] },
    ],
  });
  const base = { time: FRIDAY, previousTime: THURSDAY };
  assert.deepEqual(rows, [
    { symbol: 'AAPL', ...base, open: 346.085, high: 347.82, low: 340.46, close: 343.46, volume: 59946184 },
    { symbol: 'SPY', ...base, open: 773.24, high: 773.25, low: 760.64, close: 763.25, volume: 64384579 },
    { symbol: 'TSM', ...base, open: 421.22, high: 421.5, low: 410.58, close: 412.61, volume: 16674788 },
  ]);
  assert.throws(() => normalizeSessionBarPayload({ data: [] }), /no bars/);
  assert.throws(() => normalizeSessionBarPayload({}), /unexpected payload/);
});

const recordingDb = (failOn?: string) => {
  const statements: string[] = [];
  const bindings: unknown[][] = [];
  const db: DbQueryExecutor = {
    query: (async (sql: string, params: unknown[] = []) => {
      statements.push(sql);
      bindings.push(params);
      if (failOn && sql.includes(failOn)) throw new Error('write failed');
      if (sql.includes('count(*)::int as queued')) return { rows: [{ queued: 0 }], rowCount: 1 };
      return { rows: [], rowCount: 2 };
    }) as never,
  };
  return { db, statements, bindings };
};

test('a refresh stores bars, drops expired ones and queues moved rows, in that order', async () => {
  const { db, statements } = recordingDb();
  const summary = await refreshSessionBars(db, {
    refreshMs: 60_000,
    timeoutMs: 1_000,
    refreshPerCycle: 100,
    fetchBars: async () => [{ symbol: 'AAPL', ...candle(FRIDAY), previousTime: THURSDAY }],
    now: () => FRIDAY_NOON,
  });
  assert.deepEqual(summary, { status: 'succeeded', fetched: 1, written: 2, expired: 2, queued: 2 });
  assert.match(statements[0], /insert into public\.scanner_session_bars/);
  assert.match(statements[1], /delete from public\.scanner_session_bars/);
  assert.match(statements[2], /count\(\*\)::int as queued/);
  assert.match(statements[3], /insert into public\.scanner_refresh_queue/);
});

test('a refresh never stores a bar the expiry would delete', async () => {
  const { db, statements, bindings } = recordingDb();
  const expiredTime = FRIDAY_NOON - SESSION_BAR_MAX_AGE_MS - 1;
  await refreshSessionBars(db, {
    refreshMs: 60_000,
    timeoutMs: 1_000,
    refreshPerCycle: 100,
    fetchBars: async () => [
      { symbol: 'GONE', ...candle(expiredTime), previousTime: expiredTime - DAY },
      { symbol: 'AAPL', ...candle(FRIDAY), previousTime: THURSDAY },
    ],
    now: () => FRIDAY_NOON,
  });
  const upsert = statements.findIndex((sql) =>
    sql.includes('insert into public.scanner_session_bars'),
  );
  assert.notEqual(upsert, -1);
  assert.deepEqual(bindings[upsert][0], ['AAPL']);
  assert.deepEqual(bindings[upsert][1], [FRIDAY]);
});

test('a refresh with only expired bars issues no upsert and still expires and queues', async () => {
  const { db, statements } = recordingDb();
  const expiredTime = FRIDAY_NOON - SESSION_BAR_MAX_AGE_MS - 1;
  const summary = await refreshSessionBars(db, {
    refreshMs: 60_000,
    timeoutMs: 1_000,
    refreshPerCycle: 100,
    fetchBars: async () => [
      { symbol: 'GONE', ...candle(expiredTime), previousTime: expiredTime - DAY },
    ],
    now: () => FRIDAY_NOON,
  });
  assert.equal(summary.written, 0);
  assert.ok(!statements.some((sql) => sql.includes('insert into public.scanner_session_bars')));
  assert.ok(statements.some((sql) => sql.includes('delete from public.scanner_session_bars')));
  assert.ok(statements.some((sql) => sql.includes('insert into public.scanner_refresh_queue')));
});

test('a failed fetch keeps the stored bars and still queues', async () => {
  const { db, statements } = recordingDb();
  const summary = await refreshSessionBars(db, {
    refreshMs: 60_000,
    timeoutMs: 1_000,
    refreshPerCycle: 100,
    fetchBars: async () => {
      throw new Error('HTTP 503');
    },
    now: () => FRIDAY_NOON,
  });
  assert.equal(summary.status, 'failed');
  assert.equal(summary.error, 'HTTP 503');
  assert.equal(summary.queued, 2);
  assert.ok(!statements.some((sql) => sql.includes('insert into public.scanner_session_bars')));
  assert.ok(statements.some((sql) => sql.includes('insert into public.scanner_refresh_queue')));
});

test('a failed database write fails the cycle without throwing', async () => {
  const { db } = recordingDb('delete from public.scanner_session_bars');
  const summary = await refreshSessionBars(db, {
    refreshMs: 60_000,
    timeoutMs: 1_000,
    refreshPerCycle: 100,
    fetchBars: async () => [{ symbol: 'AAPL', ...candle(FRIDAY), previousTime: THURSDAY }],
    now: () => FRIDAY_NOON,
  });
  assert.deepEqual(summary, {
    status: 'failed',
    fetched: 1,
    written: 0,
    expired: 0,
    queued: 0,
    error: 'write failed',
  });
});

test('a zero refresh budget queues nothing and reads no queue depth', async () => {
  const { db, statements } = recordingDb();
  const summary = await refreshSessionBars(db, {
    refreshMs: 60_000,
    timeoutMs: 1_000,
    refreshPerCycle: 0,
    fetchBars: async () => [{ symbol: 'AAPL', ...candle(FRIDAY), previousTime: THURSDAY }],
    now: () => FRIDAY_NOON,
  });
  assert.equal(summary.queued, 0);
  assert.ok(!statements.some((sql) => sql.includes('scanner_refresh_queue')));
});

/** Answers a tail read with the given rows, which may include the flagged session bar. */
const tailDb = (rows: Array<Record<string, unknown>>) => {
  const statements: string[] = [];
  const db: DbQueryExecutor = {
    query: (async (sql: string) => {
      statements.push(sql);
      return { rows };
    }) as never,
  };
  return { db, statements };
};

test('a stocks daily tail read folds the session bar the lake lacks', async () => {
  const bar = { symbol: 'AAPL', ...candle(FRIDAY, 120), session_bar: true, previous_time: THURSDAY };
  const { db, statements } = tailDb([
    { symbol: 'AAPL', ...candle(THURSDAY - DAY), session_bar: false },
    { symbol: 'AAPL', ...candle(THURSDAY), session_bar: false },
    bar,
  ]);
  const [series] = await selectCandleTails(db, 'stocks', ['AAPL'], '1d', 2, FRIDAY_NOON);
  assert.deepEqual(series.candles, [candle(THURSDAY), candle(FRIDAY, 120)]);
  assert.match(statements[0], /from public\.scanner_session_bars/);
});

test('a tail read that already holds the session ignores the bar', async () => {
  const { db } = tailDb([
    { symbol: 'AAPL', ...candle(THURSDAY), session_bar: false },
    { symbol: 'AAPL', ...candle(FRIDAY, 110), session_bar: false },
    { symbol: 'AAPL', ...candle(FRIDAY, 120), session_bar: true, previous_time: THURSDAY },
  ]);
  const [series] = await selectCandleTails(db, 'stocks', ['AAPL'], '1d', null, FRIDAY_NOON);
  assert.deepEqual(series.candles, [candle(THURSDAY), candle(FRIDAY, 110)]);
});

test('only stocks daily reads ask for session bars', async () => {
  for (const [venue, interval] of [
    ['indices', '1d'],
    ['stocks', '1h'],
    ['stocks', '1w'],
  ] as const) {
    const { db, statements } = tailDb([]);
    await selectCandleTails(db, venue, ['X'], interval, 10, FRIDAY_NOON);
    assert.doesNotMatch(statements[0], /scanner_session_bars/, `${venue} ${interval}`);
  }
});

test('a custom window ending at a folded bar includes it and is complete', async () => {
  const opened = THURSDAY - 30 * DAY;
  const { db, statements } = tailDb([
    {
      symbol: 'AAPL',
      period: '1M',
      high: 150,
      low: 90,
      complete: false,
      as_of: FRIDAY,
      opened,
      latest: THURSDAY,
      bar_time: FRIDAY,
      bar_previous_time: THURSDAY,
      bar_high: 160,
      bar_low: 95,
    },
    {
      // The bar has moved to a later key than the row was built from, so the row is simply behind.
      symbol: 'MSFT',
      period: '1M',
      high: 150,
      low: 90,
      complete: false,
      as_of: FRIDAY,
      opened,
      latest: THURSDAY,
      bar_time: FRIDAY + DAY,
      bar_previous_time: FRIDAY,
      bar_high: 160,
      bar_low: 80,
    },
  ]);
  const results = await selectDailyExtremeWindows(
    db,
    'stocks',
    [
      { symbol: 'AAPL', period: '1M', asOf: FRIDAY, opened },
      { symbol: 'MSFT', period: '1M', asOf: FRIDAY, opened },
    ],
    FRIDAY_NOON,
  );
  assert.deepEqual(results, [
    {
      symbol: 'AAPL',
      period: '1M',
      high: 160,
      low: 90,
      complete: true,
      listedInsideWindow: false,
    },
    {
      symbol: 'MSFT',
      period: '1M',
      high: 150,
      low: 90,
      complete: false,
      listedInsideWindow: false,
    },
  ]);
  assert.match(statements[0], /left join public\.scanner_session_bars/);
});

test('a window the listing did not trade in is the folded bar alone', async () => {
  // The series' last stored candle is before the window opens, and the row's snapshot time is
  // Friday's session bar. The window read found no stored candle inside the window.
  const lastTrade = THURSDAY - 9 * DAY;
  const opened = THURSDAY - 8 * DAY;
  const empty = {
    period: '30D',
    high: null,
    low: null,
    complete: false,
    predates: true,
    reached: lastTrade,
    history_only: false,
    as_of: FRIDAY,
    opened,
    latest: null,
    bar_time: FRIDAY,
    bar_previous_time: lastTrade,
    bar_high: 160,
    bar_low: 95,
  };
  const { db } = tailDb([
    { ...empty, symbol: 'SPARSE' },
    // The provider traded a session after the lake's newest candle, so the lake missed it.
    { ...empty, symbol: 'GAPPED', bar_previous_time: THURSDAY },
    // A history-only request never read the window, so its empty range proves nothing.
    { ...empty, symbol: 'PRESET', history_only: true },
    // The lake stored the bar's own session, so the stored window stands and the bar is not used.
    { ...empty, symbol: 'STORED', high: 150, low: 90, complete: true, latest: FRIDAY },
  ]);
  const requests = ['SPARSE', 'GAPPED', 'PRESET', 'STORED'].map((symbol) => ({
    symbol,
    period: '30D' as const,
    asOf: FRIDAY,
    opened,
  }));
  const incomplete = { period: '30D', high: null, low: null, complete: false };
  assert.deepEqual(await selectDailyExtremeWindows(db, 'stocks', requests, FRIDAY_NOON), [
    { symbol: 'SPARSE', period: '30D', high: 160, low: 95, complete: true, listedInsideWindow: false },
    { symbol: 'GAPPED', ...incomplete, listedInsideWindow: false },
    { symbol: 'PRESET', ...incomplete, listedInsideWindow: false },
    { symbol: 'STORED', period: '30D', high: 150, low: 90, complete: true, listedInsideWindow: false },
  ]);
  const expired = await selectDailyExtremeWindows(
    db,
    'stocks',
    requests,
    FRIDAY + SESSION_BAR_MAX_AGE_MS + 1,
  );
  assert.deepEqual(expired[0], { symbol: 'SPARSE', ...incomplete, listedInsideWindow: false });
});

test('a listing younger than the window is current while the folded bar continues it', async () => {
  const opened = THURSDAY - 30 * DAY;
  // Both series list inside the window, as the lake's marker proves, and were last stored on
  // Thursday. The row's snapshot time is Friday's session bar, which no stored candle carries.
  const startsInside = {
    period: '1M',
    high: null,
    low: null,
    complete: false,
    predates: false,
    newest: THURSDAY,
    first_time: THURSDAY - 7 * DAY,
    first_trade_time: THURSDAY - 7 * DAY,
    history_start_time: null,
    as_of: FRIDAY,
    opened,
    latest: null,
    bar_high: 160,
    bar_low: 95,
  };
  const { db } = tailDb([
    { ...startsInside, symbol: 'IPO', bar_time: FRIDAY, bar_previous_time: THURSDAY },
    // The bar has moved past the row's snapshot time, so the row is simply behind.
    { ...startsInside, symbol: 'LAGGING', bar_time: FRIDAY + DAY, bar_previous_time: FRIDAY },
  ]);
  const results = await selectDailyExtremeWindows(
    db,
    'stocks',
    [
      { symbol: 'IPO', period: '1M', asOf: FRIDAY, opened },
      { symbol: 'LAGGING', period: '1M', asOf: FRIDAY, opened },
    ],
    FRIDAY_NOON,
  );
  assert.deepEqual(
    results.map(({ symbol, complete, listedInsideWindow }) => ({
      symbol,
      complete,
      listedInsideWindow,
    })),
    [
      { symbol: 'IPO', complete: false, listedInsideWindow: true },
      { symbol: 'LAGGING', complete: false, listedInsideWindow: false },
    ],
  );
});

test('the provider is asked only while a New York session can move the bar', () => {
  assert.equal(isSessionBarFetchWindow(Date.UTC(2026, 9, 16, 13, 29)), false, '09:29 EDT');
  assert.equal(isSessionBarFetchWindow(Date.UTC(2026, 9, 16, 13, 30)), true, '09:30 EDT');
  assert.equal(isSessionBarFetchWindow(Date.UTC(2026, 9, 16, 20, 30)), true, '16:30 EDT');
  assert.equal(isSessionBarFetchWindow(Date.UTC(2026, 9, 16, 20, 31)), false, '16:31 EDT');
  assert.equal(isSessionBarFetchWindow(Date.UTC(2026, 11, 1, 14, 30)), true, '09:30 EST');
  assert.equal(isSessionBarFetchWindow(Date.UTC(2026, 11, 1, 13, 30)), false, '08:30 EST');
  assert.equal(isSessionBarFetchWindow(Date.UTC(2026, 9, 17, 16, 0)), false, 'Saturday');
  assert.equal(isSessionBarFetchWindow(Date.UTC(2026, 9, 18, 16, 0)), false, 'Sunday');
});

test('outside the fetch window a cycle reads no provider but still expires and queues', async () => {
  const { db, statements } = recordingDb();
  let fetches = 0;
  const summary = await refreshSessionBars(db, {
    refreshMs: 60_000,
    timeoutMs: 1_000,
    refreshPerCycle: 100,
    fetchBars: async () => {
      fetches += 1;
      return [];
    },
    now: () => Date.UTC(2026, 9, 17, 16, 0),
  });
  assert.equal(fetches, 0);
  assert.equal(summary.status, 'succeeded');
  assert.ok(statements.some((sql) => sql.includes('delete from public.scanner_session_bars')));
  assert.ok(statements.some((sql) => sql.includes('insert into public.scanner_refresh_queue')));
});
