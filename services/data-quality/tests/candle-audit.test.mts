import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import {
  auditCandleSeries,
  planCandleAuditWindow,
  stockDailySessionAudit,
  type CandleAuditIo,
  type CandleAuditJob,
} from '../src/candle-audit.ts';
import { endsHistoryPriority } from '../src/db.ts';
import { readBasisSample } from '../src/stored-basis.ts';
import { INTERVALS, INTERVAL_MS, type Interval } from '../../market-data/src/intervals.ts';
import { VENUES, type Candle, type SourcedCandle } from '../../market-data/src/types.ts';
import type { Db } from '../../market-data/src/db.ts';
import {
  aggregateCandles,
  ALPACA_HISTORY_START_MS,
  fetchStockCandlesForPersistence,
  type StockCandleFetchResult,
} from '../../market-data/src/upstream/stocks.ts';
import {
  isYahoo,
  isYahooDaily,
  sessionBars,
  withProviders,
  type SessionRow,
} from '../../market-data/tests/intraday-providers-stub.mts';

const now = Date.UTC(2026, 8, 21, 15, 0);
const day = 86_400_000;
// `now` is Monday 11:00 New York: Friday is the last settled session and Monday's is forming.
const settledSession = Date.UTC(2026, 8, 18, 13, 30);
const formingSession = Date.UTC(2026, 8, 21, 13, 30);
// 16:30 New York: Monday has settled (16:00 close plus the 15-minute SIP delay).
const afterClose = Date.UTC(2026, 8, 21, 20, 30);
const db = {} as Db;
const job: CandleAuditJob = {
  venue: 'stocks',
  symbol: 'AAPL',
  interval: '1d',
  mode: 'tail',
  cursor: null,
};
const indexJob: CandleAuditJob = { ...job, venue: 'indices', symbol: '^GSPC' };
const candle = (time: number, close = 100): SourcedCandle => ({
  time,
  open: 100,
  high: Math.max(101, close),
  low: Math.min(99, close),
  close,
  volume: 1000,
  sourceProvider: 'yahoo',
});

const harness = (expected: SourcedCandle[], initial: Candle[] = [], auditJob = job, at = now) => {
  let stored = initial;
  let reads = 0;
  let writes = 0;
  let receipts = 0;
  let receipt: { coverageEnd: number; times: number[] } | null = null;
  const window = planCandleAuditWindow(auditJob, at);
  const io: CandleAuditIo = {
    fetch: async () => ({
      candles: expected,
      provider: 'yahoo',
      providers: ['yahoo'],
      degraded: false,
      coverageStart: window.start,
      coverageEnd: window.end,
    }),
    read: async () => {
      reads += 1;
      return stored;
    },
    upsert: async (_db, _venue, _symbol, _interval, incoming) => {
      writes += 1;
      const merged = new Map(stored.map((value) => [value.time, value]));
      let changed = 0;
      for (const value of incoming) {
        if (JSON.stringify(merged.get(value.time)) !== JSON.stringify(value)) changed += 1;
        merged.set(value.time, value);
      }
      stored = [...merged.values()].sort((left, right) => left.time - right.time);
      return { changed, rejected: 0 };
    },
    recordCoverage: async (_db, _job, batch, candles) => {
      receipts += 1;
      receipt = { coverageEnd: batch.coverageEnd, times: candles.map((value) => value.time) };
    },
  };
  return { io, window, state: () => ({ stored, reads, writes, receipts, receipt }) };
};

test('repairs an interior missing candle and settled OHLCV revision, then proves storage', async () => {
  const monday = candle(Date.UTC(2026, 8, 14, 13, 30));
  const tuesday = candle(Date.UTC(2026, 8, 15, 13, 30));
  const wednesday = candle(Date.UTC(2026, 8, 16, 13, 30), 102);
  const { io, state } = harness(
    [monday, tuesday, wednesday],
    [monday, { ...wednesday, close: 100 }],
  );
  const result = await auditCandleSeries(db, job, { now, timeoutMs: 1000 }, io);
  assert.equal(result.status, 'repaired');
  assert.equal(result.missing, 1);
  assert.equal(result.changed, 2);
  assert.equal(result.details.revised, 1);
  assert.equal(result.details.defectCount, 2);
  assert.equal(result.remaining, 0);
  assert.equal(state().reads, 2);
  assert.equal(state().receipts, 1);
  assert.deepEqual(state().stored, [monday, tuesday, wednesday]);
});

test('weekends and holidays absent from the provider never become invented holes', async () => {
  const expected = [candle(settledSession), candle(formingSession)];
  const { io } = harness(expected, expected, job, afterClose);
  const result = await auditCandleSeries(db, job, { now: afterClose, timeoutMs: 1000 }, io);
  assert.equal(result.status, 'healthy');
  assert.equal(result.checked, 2);
  assert.equal(result.missing, 0);
});

test('ordinary forming-bar price revisions are persisted without reporting a defect', async () => {
  // An index: a stock's unsettled daily session is not audited at all (see below).
  const old = candle(formingSession);
  const latest = { ...old, close: 102, high: 102, volume: 2000 };
  const { io, state } = harness([latest], [old], indexJob);
  const result = await auditCandleSeries(db, indexJob, { now, timeoutMs: 1000 }, io);
  assert.equal(result.status, 'healthy');
  assert.equal(result.changed, 1);
  assert.equal(result.details.expectedLiveUpdates, 1);
  assert.equal(result.details.defectCount, 0);
  assert.equal(state().stored[0].close, 102);
});

test('a missing newest available candle is still a defect', async () => {
  const { io } = harness([candle(formingSession)], [], indexJob);
  const result = await auditCandleSeries(db, indexJob, { now, timeoutMs: 1000 }, io);
  assert.equal(result.status, 'repaired');
  assert.equal(result.missing, 1);
  assert.equal(result.details.expectedLiveUpdates, 0);
});

test("a stock's unsettled daily session is neither compared nor written, in either mode", async () => {
  for (const mode of ['tail', 'history'] as const) {
    const modeJob = { ...job, mode };
    const thursday = candle(settledSession - day);
    // A chart stored Monday's row earlier; the provider has moved on since.
    const chartRow = candle(formingSession);
    const { io, window, state } = harness(
      [thursday, candle(settledSession), candle(formingSession, 105)],
      [candle(settledSession), chartRow],
      modeJob,
    );
    const result = await auditCandleSeries(db, modeJob, { now, timeoutMs: 1000 }, io);
    assert.equal(window.end, now);
    assert.equal(result.status, 'repaired');
    assert.equal(result.checked, 2);
    assert.equal(result.missing, 1);
    assert.equal(result.details.unsettledSkipped, 1);
    assert.equal(result.details.expectedLiveUpdates, 0);
    assert.equal(result.details.latestProviderTime, settledSession);
    assert.deepEqual(state().stored, [thursday, candle(settledSession), chartRow]);
    // The receipt stops before Monday, so a gap-fill that needs Monday still fetches it.
    assert.deepEqual(state().receipt, {
      coverageEnd: formingSession - 1,
      times: [thursday.time, settledSession],
    });
  }
});

test("a stock's session is audited once it settles, 15 minutes after the close", async () => {
  const beforeSettlement = Date.UTC(2026, 8, 21, 20, 10);
  for (const [at, skipped] of [
    [beforeSettlement, 1],
    [afterClose, 0],
  ] as const) {
    const { io, window, state } = harness(
      [candle(settledSession), candle(formingSession, 105)],
      [candle(settledSession)],
      job,
      at,
    );
    const result = await auditCandleSeries(db, job, { now: at, timeoutMs: 1000 }, io);
    assert.equal(result.status, skipped ? 'healthy' : 'repaired');
    assert.equal(result.details.unsettledSkipped, skipped);
    assert.equal(state().stored.at(-1)?.time, skipped ? settledSession : formingSession);
    assert.equal(state().receipt?.coverageEnd, skipped ? formingSession - 1 : window.end);
  }
});

test('a response holding only an unsettled stock session is no provider failure', async () => {
  // A listing's first day, or a thin name Yahoo serves as one row at its last print.
  const { io, state } = harness([candle(formingSession)]);
  const result = await auditCandleSeries(db, job, { now, timeoutMs: 1000 }, io);
  assert.equal(result.status, 'healthy');
  assert.equal(result.details.reason, 'only-unsettled-candles');
  assert.equal(result.checked, 0);
  assert.equal(state().writes, 0);
  assert.equal(state().receipts, 0);
  const degraded = harness([candle(formingSession)]);
  const fetch = degraded.io.fetch;
  degraded.io.fetch = async (...args) => ({ ...(await fetch(...args)), degraded: true });
  const degradedResult = await auditCandleSeries(db, job, { now, timeoutMs: 1000 }, degraded.io);
  assert.equal(degradedResult.status, 'unresolved');
});

test("an invalid unsettled stock row is the live path's, not an audit failure", async () => {
  const { io } = harness(
    [candle(settledSession), { ...candle(formingSession), high: 90 }],
    [candle(settledSession)],
  );
  const result = await auditCandleSeries(db, job, { now, timeoutMs: 1000 }, io);
  assert.equal(result.status, 'healthy');
  assert.equal(result.details.invalid, 0);
  assert.equal(result.details.unsettledSkipped, 1);
});

test('source-priority or period-regression rejection remains unresolved after re-read', async () => {
  const expected = candle(settledSession, 102);
  const { io, state } = harness([expected], [candle(expected.time)]);
  io.upsert = async (_db, _venue, _symbol, _interval, incoming) => {
    assert.equal(incoming[0].sourceProvider, 'yahoo');
    return { changed: 0, rejected: 1 };
  };
  const result = await auditCandleSeries(db, job, { now, timeoutMs: 1000 }, io);
  assert.equal(result.status, 'unresolved');
  assert.equal(result.remaining, 1);
  assert.equal(result.details.rejected, 1);
  assert.equal(state().reads, 2);
  assert.equal(state().receipts, 0);
});

test('empty provider data is unavailable even when stored data exists', async () => {
  const { io, state } = harness([], [candle(now - day)]);
  const result = await auditCandleSeries(db, job, { now, timeoutMs: 1000 }, io);
  assert.equal(result.status, 'unavailable');
  assert.equal(result.details.reason, 'no-provider-candles');
  assert.equal(state().writes, 0);
  assert.equal(state().receipts, 0);
});

test('provider failure preserves the historical cursor for retry', async () => {
  const historical = { ...job, mode: 'history' as const, cursor: now - 100 * day };
  const { io } = harness([], [], historical);
  io.fetch = async () => {
    throw new Error('HTTP 429');
  };
  const result = await auditCandleSeries(db, historical, { now, timeoutMs: 1000 }, io);
  assert.equal(result.status, 'unavailable');
  assert.equal(result.nextCursor, historical.cursor);
  assert.equal(result.details.reason, 'provider-error');
});

test('revision capture precedes provider IO and a rejected write is never reported repaired', async () => {
  const calls: string[] = [];
  const { io, state } = harness([candle(settledSession)]);
  const fetch = io.fetch;
  io.captureRevision = async () => {
    calls.push('revision');
    return '7';
  };
  io.fetch = async (...args) => {
    calls.push('provider');
    return fetch(...args);
  };
  io.persistAndRead = async (_db, _job, _window, _candles, expectedRevision) => {
    calls.push('persist');
    assert.equal(expectedRevision, '7');
    return { status: 'concurrent-change', conflict: 'revision' };
  };
  const result = await auditCandleSeries(db, job, { now, timeoutMs: 1000 }, io);
  // A writer moved the series: no retry, the step waits for its next turn.
  assert.deepEqual(calls, ['revision', 'provider', 'persist']);
  assert.equal(result.status, 'unresolved');
  assert.equal(result.details.reason, 'concurrent-change');
  assert.equal(result.details.conflict, 'revision');
  assert.equal(result.changed, 0);
  assert.equal(state().writes, 0);
  assert.equal(state().receipts, 0);
});

test('provider exceptions do not expose response bodies, URLs, or credentials', async () => {
  const { io } = harness([]);
  io.fetch = async () => {
    throw new Error('https://upstream.invalid?api_key=SECRET response PRIVATE');
  };
  const result = await auditCandleSeries(db, job, { now, timeoutMs: 1000 }, io);
  assert.equal(result.details.errorCategory, 'request-failed');
  assert.doesNotMatch(JSON.stringify(result), /SECRET|PRIVATE|upstream\.invalid/);
});

test('a fully covered empty historical window verifies absence without creating an incident', async () => {
  const historical = { ...job, mode: 'history' as const, cursor: now - 100 * day };
  const { io, state } = harness([], [], historical);
  const result = await auditCandleSeries(db, historical, { now, timeoutMs: 1000 }, io);
  assert.equal(result.status, 'healthy');
  assert.equal(result.details.providerEmpty, true);
  assert.equal(result.nextCursor, planCandleAuditWindow(historical, now).nextCursor);
  assert.equal(state().writes, 0);
  assert.equal(state().reads, 1);
});

test('a window whose sessions all wait for their daily bar is not taken for an empty one', async () => {
  const walk = {
    ...job,
    interval: '1h' as const,
    mode: 'history' as const,
    cursor: now - 30 * day,
  };
  const { io, state } = harness([], [], walk);
  const { fetch } = io;
  // SIP serves the session, on a refused price, and neither Yahoo nor the lake has its day.
  const sipDay = candle(settledSession - 42 * day);
  io.fetch = async (...request) => ({
    ...(await fetch(...request)),
    contested: { sessions: [{ sipDay, candles: [sipDay] }], days: [], isYahooRead: true },
  });
  const lake = { query: async () => ({ rows: [], rowCount: 0 }) } as unknown as Db;
  const result = await auditCandleSeries(lake, walk, { now, timeoutMs: 1000 }, io);
  assert.equal(result.details.reason, 'sessions-without-day');
  assert.equal(result.details.providerEmpty, false);
  assert.equal(result.details.sessionsWithoutDay, 1);
  // The walk goes on and keeps its priority: this is not the end of the series.
  assert.equal(result.nextCursor, planCandleAuditWindow(walk, now).nextCursor);
  assert.equal(endsHistoryPriority(walk, result), false);
  assert.equal(state().writes, 0);
});

test('an empty daily history window marks the candle the window above vouched for', async () => {
  const walk = { ...job, mode: 'history' as const };
  const first = planCandleAuditWindow({ ...walk, cursor: null }, now);
  const listing = first.start + 10 * day;
  const second = { ...walk, cursor: first.nextCursor, markableFirstTime: listing };
  const audit = async (
    auditJob: CandleAuditJob,
    stored: Candle[] = [],
    aimed?: { start: number; end: number },
    refused: number[] = [],
  ) => {
    const marked: number[] = [];
    const { io } = harness([], stored, auditJob);
    const { fetch } = io;
    io.fetch = async (...request) => ({
      ...(await fetch(...request)),
      refusedSipTimes: new Set(refused),
    });
    io.recordHistoryStart = async (_db, _job, firstTime) => {
      marked.push(firstTime);
    };
    const result = await auditCandleSeries(
      db,
      auditJob,
      { now, timeoutMs: 1000, ...(aimed ? { window: aimed } : {}) },
      io,
    );
    return { reason: result.details.reason, marked, markable: result.details.markableFirstTime };
  };

  // The previous step vouched for the listing; the empty window below it marks that candle and
  // vouches for nothing itself.
  assert.deepEqual(await audit(second), {
    reason: 'verified-empty-history',
    marked: [listing],
    markable: null,
  });
  // The window above vouched for no candle (stored rows the provider did not serve, a SIP-era first
  // row Yahoo does not confirm), or the walk has just started a cycle: nothing is marked.
  assert.deepEqual((await audit({ ...second, markableFirstTime: null })).marked, []);
  assert.deepEqual((await audit({ ...second, cursor: null })).marked, []);
  // SIP has sessions in the window, on a refused basis, and Yahoo has none: no proof of a start.
  assert.deepEqual((await audit(second, [], undefined, [first.start - 5 * day])).marked, []);
  // A weekly window is not marked; only an 819-day daily window rules out a trading halt.
  assert.deepEqual((await audit({ ...second, interval: '1w' })).marked, []);
  // An aimed window is not a step of the walk.
  const planned = planCandleAuditWindow(second, now);
  assert.deepEqual(
    await audit(second, [], { start: planned.end - 10 * day, end: planned.end }),
    { reason: 'verified-empty-history', marked: [], markable: undefined },
  );
});

test('an empty provider response cannot vouch for stored history or unserved ranges', async () => {
  const historical = { ...job, mode: 'history' as const, cursor: now - 100 * day };
  const planned = planCandleAuditWindow(historical, now);
  let fetches = 0;
  const { io } = harness([], [candle(now - 101 * day)], historical);
  const fetchEmpty = io.fetch;
  io.fetch = async (...args) => {
    fetches += 1;
    return fetchEmpty(...args);
  };
  // Asked again twice, then the walk steps past the window unverified, vouching for nothing.
  const contradiction = await auditCandleSeries(db, historical, { now, timeoutMs: 1000 }, io);
  assert.equal(fetches, 3);
  assert.equal(contradiction.status, 'unavailable');
  assert.equal(contradiction.details.reason, 'provider-empty-for-stored-history');
  assert.equal(contradiction.nextCursor, planned.nextCursor);
  assert.equal(contradiction.details.markableFirstTime, null);
  // An aimed window is not a step of the walk: it keeps failing and is not asked again.
  fetches = 0;
  const aimed = await auditCandleSeries(
    db,
    historical,
    { now, timeoutMs: 1000, window: { start: planned.start, end: planned.end } },
    io,
  );
  assert.equal(fetches, 1);
  assert.equal(aimed.status, 'unresolved');
  assert.equal(aimed.nextCursor, historical.cursor);
  const missingCoverage = harness([], [], historical);
  const fetch = missingCoverage.io.fetch;
  missingCoverage.io.fetch = async (...args) => ({ ...(await fetch(...args)), coverageStart: now });
  const unavailable = await auditCandleSeries(
    db,
    historical,
    { now, timeoutMs: 1000 },
    missingCoverage.io,
  );
  assert.equal(unavailable.status, 'unavailable');
  assert.equal(unavailable.nextCursor, historical.cursor);
});

test('degraded and truncated provider batches repair available rows but do not claim coverage', async () => {
  for (const condition of ['degraded', 'truncated'] as const) {
    const { io, state } = harness([candle(settledSession)]);
    const fetch = io.fetch;
    io.fetch = async (...args) => {
      const batch = await fetch(...args);
      return {
        ...batch,
        degraded: condition === 'degraded',
        coverageStart: batch.coverageStart + (condition === 'truncated' ? day : 0),
      };
    };
    const result = await auditCandleSeries(db, job, { now, timeoutMs: 1000 }, io);
    assert.equal(result.status, 'unresolved');
    assert.equal(result.changed, 1);
    assert.equal(state().receipts, 0);
  }
});

test('invalid provider tuples are excluded and remain an explicit quality failure', async () => {
  const { io, state } = harness([
    candle(settledSession),
    { ...candle(settledSession - day), high: 90 },
  ]);
  const result = await auditCandleSeries(db, job, { now, timeoutMs: 1000 }, io);
  assert.equal(result.status, 'unresolved');
  assert.equal(result.checked, 1);
  assert.equal(result.details.invalid, 1);
  assert.equal(state().stored.length, 1);
});

test('venue validation preserves legitimate negative commodity and bond prices', async () => {
  for (const venue of ['commodities', 'bonds', 'stocks', 'forex', 'indices'] as const) {
    const venueJob = { ...job, venue, symbol: venue === 'commodities' ? 'CL=F' : '^TNX' };
    const negative = { ...candle(settledSession), open: -2, high: -1, low: -4, close: -3 };
    const { io } = harness([negative], [], venueJob);
    const result = await auditCandleSeries(db, venueJob, { now, timeoutMs: 1000 }, io);
    assert.equal(
      result.status,
      venue === 'commodities' || venue === 'bonds' ? 'repaired' : 'unavailable',
    );
  }
});

test('all supported venues and intervals have bounded inclusive audit windows', () => {
  for (const venue of VENUES) {
    for (const interval of INTERVALS) {
      for (const mode of ['tail', 'history'] as const) {
        const planned = planCandleAuditWindow({ ...job, venue, interval, mode }, now);
        assert.ok(planned.start > 0);
        assert.equal(planned.end, now);
        assert.ok(planned.start < planned.end);
        assert.ok(planned.end - planned.start <= 9_999 * INTERVAL_MS[interval]);
        if (interval === '1m') assert.ok(planned.end - planned.start <= 7 * day);
      }
    }
  }
});

test('an extended-hours audit reads extended hours, back as far as their Yahoo source reaches', () => {
  const alpacaKeys = [
    'ALPACA_API_KEY',
    'ALPACA_API_KEY_ID',
    'ALPACA_SECRET_KEY',
    'ALPACA_API_SECRET_KEY',
  ];
  const originalAlpaca = new Map(alpacaKeys.map((key) => [key, process.env[key]] as const));
  for (const key of alpacaKeys) delete process.env[key];
  try {
    const history = { ...job, interval: '1h' as const, mode: 'history' as const };
    // Six hours inside what Yahoo keeps, as every request, and one more for the time until it goes out.
    const sevenHours = 7 * 60 * 60_000;
    // Without SIP an hourly regular series reads Yahoo's 60m bars (730 days); an extended one
    // re-buckets its 30m bars, which Yahoo keeps 60 days.
    assert.equal(planCandleAuditWindow(history, now).retentionStart, now - 730 * day + sevenHours);
    assert.equal(
      planCandleAuditWindow({ ...history, venue: 'stocks_extended' }, now).retentionStart,
      now - 60 * day + sevenHours,
    );
  } finally {
    for (const [key, value] of originalAlpaca) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test("an extended-hours audit judges Yahoo rows as the lake merges them, inside SIP's delay", async () => {
  const extendedJob: CandleAuditJob = {
    venue: 'stocks_extended',
    symbol: 'AAPL',
    interval: '5m',
    mode: 'tail',
    cursor: null,
  };
  // `now` is 11:00 New York. A 06:00 pre-market bar the lake stored with volume, which Yahoo
  // restates at volume 0: the upsert keeps the larger volume, so it is no defect.
  const preMarket = now - 5 * 60 * 60_000;
  const storedPreMarket = { ...candle(preMarket), volume: 1_500 };
  // The 10:45 bar SIP has not settled (its 10:50 close plus 15 minutes): Yahoo's forming bar,
  // revised since the lake stored it.
  const unsettled = now - 15 * 60_000;
  const storedUnsettled = candle(unsettled);
  const { io } = harness(
    [{ ...storedPreMarket, volume: 0 }, { ...storedUnsettled, close: 102, high: 102 }],
    [storedPreMarket, storedUnsettled],
    extendedJob,
  );
  let tradingHours: unknown;
  const fetchExtended = io.fetch;
  io.fetch = async (...args) => {
    tradingHours = args[8];
    return fetchExtended(...args);
  };
  const result = await auditCandleSeries(db, extendedJob, { now, timeoutMs: 1000 }, io);
  assert.equal(tradingHours, 'extended');
  assert.equal(result.details.revised, 1);
  assert.equal(result.details.expectedLiveUpdates, 1);
  assert.equal(result.details.defectCount, 0);
  assert.equal(result.status, 'healthy');
});

test('history walks backward without gaps and resets only after reaching provider retention', () => {
  const historical = { ...job, interval: '1m' as const, mode: 'history' as const };
  const first = planCandleAuditWindow(historical, now);
  assert.equal(first.nextCursor, first.start - 1);
  const second = planCandleAuditWindow({ ...historical, cursor: first.nextCursor }, now);
  assert.equal(second.end, first.start - 1);
  const last = planCandleAuditWindow(
    { ...historical, cursor: second.retentionStart + 60_000 },
    now,
  );
  assert.equal(last.start, second.retentionStart);
  assert.equal(last.nextCursor, null);
});

/** 06:07 New York on a Friday: Yahoo's half-hour and its hourly history both end at noon of a session. */
const WALK_NOW = '2026-09-25T10:07:00Z';
/** A session a month since SIP's first, and one every weekday where Yahoo's history ends. */
const walkSessions = Array.from({ length: 2_250 }, (_, index): SessionRow[] => {
  const time = Date.UTC(2020, 6, 27) + index * day;
  const daysBack = Math.floor((Date.parse(WALK_NOW) - time) / day);
  const isWeekday = ![0, 6].includes(new Date(time).getUTCDay());
  const isNearEdge = [60, 730].some((kept) => Math.abs(daysBack - kept + 10) <= 15);
  return isWeekday && daysBack > 0 && (isNearEdge || index % 30 < 1 + (index % 7) / 7)
    ? [[new Date(time).toISOString().slice(0, 10), 100, 101, 101]]
    : [];
}).flat();

interface WalkStep {
  status: string;
  start: number;
  end: number;
  /** The range each provider was asked for its bars, by the provider's name. */
  asked: Partial<Record<'yahoo' | 'alpaca', { start: number; end: number }>>;
  receipt?: { providers: readonly string[]; start: number; end: number };
}

/**
 * Walks a series back from now through the real fetch. The next step comes `pauseMs` later: four days, as
 * in production. A step that keeps its cursor is repeated after an hour, twice at most. The fetch reads the
 * clock 0.6 s after the audit does, as it did in production on 2026-12-22 behind a slow query.
 */
const walkHistory = async (
  walk: Pick<CandleAuditJob, 'venue' | 'symbol' | 'interval'>,
  { isServedByAlpaca = true, pauseMs = 4 * day } = {},
): Promise<{ steps: WalkStep[]; stored: Candle[]; repeated: number; isFinished: boolean }> => {
  const steps: WalkStep[] = [];
  const stored = new Map<number, Candle>();
  let repeated = 0;
  let isFinished = false;
  await withProviders({ now: WALK_NOW, sessions: walkSessions }, async (requests) => {
    let clock = Date.now();
    Date.now = () => clock;
    const answer = globalThis.fetch;
    globalThis.fetch = (async (input, init) => {
      const isSip = new URL(String(input)).hostname === 'data.alpaca.markets';
      const served = await answer(input, init);
      return isSip && !isServedByAlpaca
        ? new Response(JSON.stringify({ bars: null, next_page_token: null }))
        : served;
    }) as typeof fetch;
    let receipt: WalkStep['receipt'];
    const io: CandleAuditIo = {
      fetch: (...request) => {
        clock += 600;
        return fetchStockCandlesForPersistence(...request);
      },
      read: async (_db, _venue, _symbol, _interval, start, end) =>
        [...stored.values()].filter(({ time }) => time >= start && time <= end),
      upsert: async (_db, _venue, _symbol, _interval, candles) => {
        for (const { time, open, high, low, close, volume } of candles) {
          stored.set(time, { time, open, high, low, close, volume });
        }
        return { changed: candles.length, rejected: 0 };
      },
      recordCoverage: async (_db, _job, { providers, coverageStart, coverageEnd }) => {
        receipt = { providers, start: coverageStart, end: coverageEnd };
      },
    };
    let cursor: number | null = null;
    let attempts = 0;
    // The longest walk has 37 windows. One that starts over must fail its test, not hang it.
    while (!isFinished && attempts < 3 && steps.length < 60) {
      requests.length = 0;
      receipt = undefined;
      const auditJob: CandleAuditJob = { ...walk, mode: 'history', cursor };
      const { start, end } = planCandleAuditWindow(auditJob, clock);
      const result = await auditCandleSeries(db, auditJob, { now: clock, timeoutMs: 1000 }, io);
      const asked: WalkStep['asked'] = {};
      for (const url of requests) {
        const read = (name: string): string => url.searchParams.get(name)!;
        if (isYahoo(url) && !isYahooDaily(url)) {
          asked.yahoo = {
            start: Number(read('period1')) * 1000,
            end: Number(read('period2')) * 1000,
          };
        } else if (url.hostname === 'data.alpaca.markets' && read('timeframe') !== '1Day') {
          asked.alpaca = { start: Date.parse(read('start')), end: Date.parse(read('end')) };
        }
      }
      steps.push({ status: result.status, start, end, asked, receipt });
      isFinished = result.details.historyCycleCompleted === true;
      const isKept = !isFinished && result.nextCursor === cursor;
      attempts = isKept ? attempts + 1 : 0;
      repeated += isKept ? 1 : 0;
      cursor = result.nextCursor;
      clock += isKept ? 60 * 60_000 : pauseMs;
    }
  });
  return { steps, stored: [...stored.values()], repeated, isFinished };
};

test('every intraday walk of a stock reaches the start of SIP history', async () => {
  for (const pauseMs of [4 * day, 1000]) {
    for (const venue of ['stocks', 'stocks_extended'] as const) {
      for (const interval of ['30m', '1h', '4h', '8h', '12h'] as const) {
        const walk = { venue, symbol: 'LMT', interval };
        const { steps, stored, repeated, isFinished } = await walkHistory(walk, { pauseMs });
        const name = `${venue} ${interval}, a step every ${pauseMs} ms`;
        assert.ok(isFinished, name);
        assert.equal(repeated, 0, name);
        assert.equal(steps.at(-1)!.start, ALPACA_HISTORY_START_MS, name);
        steps
          .slice(1)
          .forEach(({ end }, index) => assert.equal(end, steps[index]!.start - 1, name));
        const dates = new Set(stored.map(({ time }) => new Date(time).toISOString().slice(0, 10)));
        assert.equal(dates.size, walkSessions.length, name);
      }
    }
  }
});

test('a stock Alpaca has no bars for is walked on whole bars of Yahoo, then past them', async () => {
  const bars = walkSessions.flatMap(([date, open, , close]) =>
    sessionBars(date, open, close!, 1000),
  );
  for (const interval of ['30m', '1h', '4h', '8h', '12h'] as const) {
    const isAggregated = !['30m', '1h'].includes(interval);
    const whole = new Map(
      (isAggregated ? aggregateCandles(bars, INTERVAL_MS[interval]) : bars).map((bar) => [
        bar.time,
        bar,
      ]),
    );
    for (const pauseMs of [4 * day, 1000]) {
      const walk = { venue: 'stocks' as const, symbol: 'OTCQ', interval };
      const options = { isServedByAlpaca: false, pauseMs };
      const { steps, stored, repeated, isFinished } = await walkHistory(walk, options);
      const name = `${interval}, a step every ${pauseMs} ms`;
      assert.ok(isFinished, name);
      assert.equal(steps.at(-1)!.start, ALPACA_HISTORY_START_MS, name);
      // Without a pause a window can end in the last hour Yahoo still keeps. It is asked again until then.
      if (pauseMs > 1000) assert.equal(repeated, 0, name);
      assert.ok(stored.length > 10, name);
      for (const bar of stored) assert.deepEqual(bar, whole.get(bar.time), name);
    }
  }
});

test('a walk records no range as covered that its provider was not asked for', async () => {
  for (const isServedByAlpaca of [true, false]) {
    for (const venue of ['stocks', 'stocks_extended'] as const) {
      for (const interval of ['30m', '12h'] as const) {
        const walk = { venue, symbol: 'LMT', interval };
        const { steps } = await walkHistory(walk, { isServedByAlpaca });
        const receipts = steps.flatMap(({ asked, receipt }) =>
          receipt ? [{ asked, receipt }] : [],
        );
        assert.ok(receipts.length > 0);
        for (const { asked, receipt } of receipts) {
          for (const provider of receipt.providers) {
            const range = asked[provider as 'yahoo' | 'alpaca']!;
            // Yahoo is asked in whole seconds. SIP's last 15 minutes are Yahoo's to answer for.
            assert.ok(range.start < receipt.start + 1000, `${venue} ${interval} ${provider}`);
            assert.ok(range.end >= Math.min(receipt.end, Date.parse(WALK_NOW) - 15 * 60_000));
          }
        }
      }
    }
  }
});

test('a series only Yahoo serves is walked in full, although its request goes out later', async () => {
  for (const [venue, symbol] of [
    ['stocks', 'BRK-B'],
    ['indices', '^GSPC'],
  ] as const) {
    for (const interval of ['30m', '8h', '12h'] as const) {
      const { steps, isFinished } = await walkHistory({ venue, symbol, interval });
      assert.ok(isFinished, `${symbol} ${interval}`);
      assert.equal(steps.length, 1);
      // Six hours inside what Yahoo keeps, as every request, and an hour more.
      const keptDays = interval === '30m' ? 60 : 730;
      assert.equal(steps[0]!.start, Date.parse(WALK_NOW) - keptDays * day + 7 * 60 * 60_000);
    }
  }
});

test("a walk of hours made of Yahoo's 5m rows is one window of what Yahoo keeps of those", async () => {
  // Under an hourly reach of 730 days the walk would plan 128 days, get 60 and ask again for ever.
  for (const [venue, symbol] of [
    ['indices', '^VIX'],
    ['bonds', '^TNX'],
  ] as const) {
    for (const interval of ['1h', '4h', '8h', '12h'] as const) {
      const { steps, repeated, isFinished } = await walkHistory({ venue, symbol, interval });
      const name = `${symbol} ${interval}`;
      assert.ok(isFinished, name);
      assert.equal(repeated, 0, name);
      assert.equal(steps.length, 1, name);
      assert.equal(steps[0]!.start, Date.parse(WALK_NOW) - 60 * day + 7 * 60 * 60_000, name);
      assert.ok(steps[0]!.receipt!.start <= steps[0]!.start, name);
      // A cursor from when the hours came from Yahoo's 60m rows: the walk starts over.
      const walk = { venue, symbol, interval, mode: 'history' as const };
      const cursor = Date.parse(WALK_NOW) - 300 * day;
      assert.deepEqual(
        planCandleAuditWindow({ ...walk, cursor }, now),
        planCandleAuditWindow({ ...walk, cursor: null }, now),
        name,
      );
    }
  }
});

test('a walk leaves an old bar in an hour Yahoo has no rows for, and does not count it', async () => {
  // docs/runbooks/2026-12-26-overlapping-index-hours.sql relies on it: a series with more bars at the new times than
  // `checked` has an old one among them.
  const fixture = '../../market-data/tests/fixtures/yahoo-overlapping-hours-2026-12-24.json';
  const chart = JSON.parse(readFileSync(new URL(fixture, import.meta.url), 'utf8'))['^VIX 5m'];
  const { timestamp, indicators } = chart.chart.result[0];
  const [prices] = indicators.quote as Record<string, (number | null)[]>[];
  const open = Date.parse('2026-12-23T14:30:00Z');
  (timestamp as number[]).forEach((time, index) => {
    if (time * 1000 < open || time * 1000 >= open + 60 * 60_000) return;
    for (const field of ['open', 'high', 'low', 'close']) prices![field]![index] = null;
  });
  const oldBars = [candle(open, 16.41), candle(open + 30 * 60_000, 16.21)];
  await withProviders({ now: '2026-12-26T12:00:00Z', sessions: [] }, async () => {
    globalThis.fetch = (async () => new Response(JSON.stringify(chart))) as typeof fetch;
    const walk: CandleAuditJob = {
      venue: 'indices',
      symbol: '^VIX',
      interval: '1h',
      mode: 'history',
      cursor: null,
    };
    const { io, state } = harness([], oldBars, walk, Date.now());
    const result = await auditCandleSeries(
      db,
      walk,
      { now: Date.now(), timeoutMs: 1000 },
      { ...io, fetch: fetchStockCandlesForPersistence },
    );
    assert.equal(result.status, 'repaired');
    assert.equal(result.details.historyCycleCompleted, true);
    assert.equal(result.checked, 24);
    const { start, latestProviderTime } = result.details as Record<string, number>;
    const atNewTimes = state().stored.filter(
      ({ time }) =>
        time >= start! && time <= latestProviderTime! && [15, 30].includes((time / 60_000) % 60),
    );
    assert.equal(atNewTimes.length, 25);
    assert.deepEqual(
      state().stored.filter(({ time }) => oldBars.some((bar) => bar.time === time)),
      oldBars,
    );
  });
});

test("a history window of SIP's bars is at most 200 days long", async () => {
  await withProviders({ now: WALK_NOW, sessions: [] }, async () => {
    for (const venue of ['stocks', 'stocks_extended'] as const) {
      for (const interval of ['30m', '1h', '4h', '8h', '12h'] as const) {
        for (const cursor of [null, now - 900 * day]) {
          const planned = planCandleAuditWindow(
            { ...job, venue, interval, mode: 'history', cursor },
            now,
          );
          assert.ok(planned.end - planned.start <= 200 * day, `${venue} ${interval}`);
        }
      }
    }
    // One request serves 819 days of daily bars.
    const daily = planCandleAuditWindow({ ...job, mode: 'history' }, now);
    assert.equal(daily.end - daily.start, Math.ceil(512 * 1.6 * day));
  });
});

test('a stored-basis-only audit leaves a row the provider serves on another price basis', async () => {
  // DHY 2026-04-30: the lake holds the pre-split session; the provider now serves it after a 1:10
  // reverse split. Written, it sat at 17.6 between neighbours of 1.76 (2026-10-19).
  const stored: Candle = {
    time: settledSession,
    open: 1.76,
    high: 1.77,
    low: 0.0026,
    close: 1.76,
    volume: 620_236,
  };
  const split: SourcedCandle = {
    time: settledSession,
    open: 17.6,
    high: 17.7,
    low: 17.6,
    close: 17.6,
    volume: 62_023,
    sourceProvider: 'alpaca_sip',
  };
  const options = {
    now,
    timeoutMs: 1000,
    window: { start: settledSession, end: settledSession },
    storedBasisOnly: true,
  };
  const off = harness([split], [stored]);
  const refused = await auditCandleSeries(db, job, options, off.io);
  assert.equal(refused.status, 'unresolved');
  assert.equal(refused.details.reason, 'off-stored-basis');
  assert.deepEqual(refused.details.offBasisTimes, [settledSession]);
  // Both closes, for the stored-basis probe's issue.
  assert.deepEqual(refused.details.offBasis, [
    { time: settledSession, storedClose: 1.76, providerClose: 17.6 },
  ]);
  assert.equal(off.state().writes, 0);
  assert.deepEqual(off.state().stored, [stored]);

  // On the stored basis, the clamped low is written like any revision.
  const clamped: SourcedCandle = { ...split, open: 1.76, high: 1.77, low: 1.75, close: 1.76 };
  const same = harness([clamped], [stored]);
  const repaired = await auditCandleSeries(db, job, options, same.io);
  assert.equal(repaired.status, 'repaired');
  assert.equal(same.state().writes, 1);
  assert.equal(same.state().stored[0]!.low, 1.75);
});

/** FGL 2026-11-20 as SIP served it ten times too high, as the lake held it, and Yahoo's row. */
const fglSession = Date.UTC(2026, 8, 17, 13, 30);
const fglRow = (
  prices: [open: number, high: number, low: number, close: number],
  volume: number,
  sourceProvider: SourcedCandle['sourceProvider'],
): SourcedCandle => {
  const [open, high, low, close] = prices;
  return { time: fglSession, open, high, low, close, volume, sourceProvider };
};
const FGL_REFUSED = fglRow([5.553, 5.842, 3.3, 4.589], 24_779, 'alpaca_sip');
const FGL_STORED = fglRow([0.5553, 0.5842, 0.33, 0.4589], 247_790, 'alpaca_sip');
const FGL_YAHOO = fglRow([0.555, 0.584, 0.33, 0.459], 247_800, 'yahoo');

/** The harness with the served row's SIP basis refused, or the row itself unproven. */
const judged = (
  served: SourcedCandle,
  verdict: 'refused' | 'unproven',
  stored: Candle[],
  batch: Partial<StockCandleFetchResult> = {},
) => {
  const setup = harness(
    [verdict === 'unproven' ? { ...served, isUnproven: true } : served],
    stored,
  );
  const { io } = setup;
  return {
    ...setup,
    io: {
      ...io,
      fetch: async (...request: Parameters<CandleAuditIo['fetch']>) => ({
        ...(await io.fetch(...request)),
        refusedSipTimes: new Set(verdict === 'refused' ? [served.time] : []),
        ...batch,
      }),
    },
  };
};

test("a stored day off Yahoo's word alone is disputed where Yahoo's own prices refute it", async () => {
  // BFLR before 2021-12-28, which SIP does not serve: Yahoo a hundred times higher than the lake.
  const served = fglRow([654, 680, 640, 671], 359, 'yahoo');
  const stored = fglRow([6.54, 6.8, 6.4, 6.71], 35_900, 'yahoo');
  const options = {
    now,
    timeoutMs: 1000,
    window: { start: fglSession, end: fglSession },
    storedBasisOnly: true,
  };
  const probe = async (
    answer: () => Promise<boolean | null>,
    { row = served, lake = stored, refused = [] as number[] } = {},
  ) => {
    const asked: [symbol: string, from: number][] = [];
    const { io, state } = harness([row], [lake]);
    const result = await auditCandleSeries(db, job, options, {
      ...io,
      fetch: async (...request) => ({
        ...(await io.fetch(...request)),
        refusedSipTimes: new Set(refused),
      }),
      hasInventedYahooSplit: async (symbol, from) => {
        asked.push([symbol, from]);
        return answer();
      },
    });
    return { asked, writes: state().writes, sample: readBasisSample(fglSession, result) };
  };
  const invented = await probe(async () => true);
  assert.deepEqual(invented.sample, {
    time: fglSession,
    verdict: 'disputed',
    storedClose: 6.71,
    providerClose: 671,
    yahooClose: 671,
  });
  assert.deepEqual(invented.asked, [[job.symbol, fglSession]]);
  assert.equal(invented.writes, 0);
  // Yahoo's prices bear the split out: the lake has not followed it.
  assert.equal((await probe(async () => false)).sample.verdict, 'off');
  // No answer, or a split whose day has not traded, proves nothing.
  assert.equal((await probe(async () => null)).sample.verdict, 'unknown');
  const failed = await probe(async () => {
    throw new Error('429');
  });
  assert.equal(failed.sample.verdict, 'unknown');
  // Nothing is asked about a day Yahoo and the lake agree on, or one SIP serves, refused or not.
  assert.deepEqual((await probe(async () => true, { lake: served })).asked, []);
  const sip = { ...served, sourceProvider: 'alpaca_sip' as const };
  for (const kind of [{ row: sip }, { refused: [fglSession] }]) {
    const { asked, sample } = await probe(async () => true, kind);
    assert.deepEqual([asked, sample.verdict], [[], 'off']);
  }
});

test('a stored price that differs from one the writer held back is no defect', async () => {
  const options = { now, timeoutMs: 1000 };
  const { io, state } = judged(FGL_REFUSED, 'unproven', [FGL_STORED]);
  const kept = await auditCandleSeries(db, job, options, {
    ...io,
    upsert: async () => ({ changed: 0, rejected: 1, heldBackTimes: new Set([fglSession]) }),
  });
  assert.equal(kept.status, 'healthy');
  assert.equal(kept.remaining, 0);
  assert.equal(kept.details.rejected, 1);
  assert.deepEqual(kept.details.sipBasis, { refused: 0, unproven: 1 });
  assert.deepEqual(state().stored, [FGL_STORED]);

  // One the writer took is compared like any other.
  const moved = await auditCandleSeries(db, job, options, io);
  assert.equal(moved.status, 'repaired');
  assert.deepEqual(state().stored, [{ ...FGL_REFUSED, isUnproven: true }]);
});

test("where SIP is refused, a stored SIP row on Yahoo's basis stands and a Yahoo row is restated", async () => {
  const options = { now, timeoutMs: 1000 };
  // SIP's low can be a print Yahoo does not carry. The close says which basis a day is on.
  for (const low of [FGL_STORED.low, 0.25]) {
    const kept = judged(FGL_YAHOO, 'refused', [{ ...FGL_STORED, low }]);
    const result = await auditCandleSeries(db, job, options, kept.io);
    assert.equal(result.status, 'healthy');
    assert.equal(result.remaining, 0);
    assert.deepEqual(kept.state().stored, [{ ...FGL_STORED, low }]);
  }

  const restated = judged(FGL_YAHOO, 'refused', [{ ...FGL_YAHOO, close: 0.46 }]);
  assert.equal((await auditCandleSeries(db, job, options, restated.io)).status, 'repaired');
  assert.deepEqual(restated.state().stored, [FGL_YAHOO]);
});

test('a day only Yahoo has is audited where the lake stores it, beside SIP days', async () => {
  // FLD, 1:25 on 2026-12-23. SIP has it from 2024-08-02 on, Yahoo since 2022.
  const sessions = [0, 1, 2, 3, 4].map((index) => fglSession - (4 - index) * day);
  const yahoo = (index: number, close: number): SourcedCandle => ({
    ...fglRow([close, close * 1.01, close * 0.99, close], 676, 'yahoo'),
    time: sessions[index]!,
  });
  const sip = { ...yahoo(4, 274.73), sourceProvider: 'alpaca_sip' as const };
  const left = { ...yahoo(0, 10.965), sourceProvider: 'legacy' as const };
  // SIP served this one once. A Yahoo row never replaces it.
  const kept = { ...yahoo(1, 10.96), sourceProvider: 'alpaca_sip' as const };
  const { io, state } = harness([sip], [left, kept, yahoo(3, 10.96), sip]);
  const result = await auditCandleSeries(
    db,
    job,
    { now, timeoutMs: 1000 },
    {
      ...io,
      fetch: async (...request) => ({
        ...(await io.fetch(...request)),
        yahooOnlyDays: [
          yahoo(0, 274.125),
          yahoo(1, 274),
          // Not stored. Yahoo lists days without a trade as well.
          yahoo(2, 274),
          // Refused by the lake's checks: its close is above its high.
          { ...yahoo(3, 274), close: 280 },
        ],
      }),
    },
  );
  assert.equal(result.status, 'repaired');
  assert.equal(result.missing, 0);
  assert.equal(result.details.yahooOnlyDays, 1);
  assert.equal(result.details.revised, 1);
  assert.deepEqual(state().stored, [yahoo(0, 274.125), kept, yahoo(3, 10.96), sip]);
});

test("a stored SIP bar beside Yahoo's of today is kept where both are one bar", async () => {
  const bar = (
    [open, high, low, close, volume]: number[],
    sourceProvider: SourcedCandle['sourceProvider'],
  ): SourcedCandle => ({
    time: 0,
    open: open!,
    high: high!,
    low: low!,
    close: close!,
    volume: volume!,
    sourceProvider,
  });
  // Prices the lake held and Yahoo served on 2026-12-25, rounded. The dates and a volume of 9 are not.
  const cases: [
    symbol: string,
    interval: Interval,
    sip: number[],
    yahoo: number[],
    status: 'healthy' | 'unresolved',
    kept?: number,
  ][] = [
    ['KNDI', '1w', [5.9, 5.937, 3.61, 3.77, 1], [5.9, 5.9, 3.61, 3.77, 9], 'healthy', 1],
    ['FAMI', '1w', [0.0979, 0.1049, 0.0852, 0.0936, 9], [0.1, 0.1, 0.09, 0.09, 9], 'healthy', 1],
    // Yahoo's low is a bad print.
    ['DHY', '1M', [18.8, 19, 17.5, 17.6, 9], [18.8, 19, 0.1, 17.6, 9], 'healthy', 1],
    ['SW', '1M', [40.13, 47.86, 38.16, 46.26, 9], [40.13, 47.86, 38.16, 46.26, 9], 'healthy'],
    // Only the open is on another price, then only the close, then both.
    [
      'PCSA',
      '1M',
      [17_100, 23_580, 15_300, 18_500, 9],
      [44_600, 44_600, 15_300, 18_500, 9],
      'unresolved',
    ],
    ['BURU', '1M', [5.06, 7, 2.884, 2.908, 9], [5.08, 7, 1.24, 2.24, 9], 'unresolved'],
    ['SAFE', '1w', [64.87, 67.305, 63.73, 65.54, 9], [58.65, 60.02, 57.49, 58.41, 9], 'unresolved'],
    // Minute bars are compared exactly, as before.
    ['AAPL', '15m', [100, 101, 99, 100, 1_000], [100, 101, 99, 100, 1_001], 'unresolved'],
  ];
  // A settled bar inside the tail's window.
  const times = { '1w': Date.UTC(2026, 8, 7, 4), '1M': Date.UTC(2026, 7, 1, 4) };
  for (const [symbol, interval, sip, yahoo, status, kept] of cases) {
    const time = interval === '1w' || interval === '1M' ? times[interval] : now - 60 * 60_000;
    const stored = { ...bar(sip, 'alpaca_sip'), time };
    for (const mode of ['history', 'tail'] as const) {
      const barJob: CandleAuditJob = { ...job, symbol, interval, mode };
      const { io } = harness([{ ...bar(yahoo, 'yahoo'), time }], [stored], barJob);
      // The upsert never puts Yahoo's row over a SIP one.
      const upsert = async () => ({ changed: 0, rejected: 1 });
      const result = await auditCandleSeries(
        db,
        barJob,
        { now, timeoutMs: 1000 },
        { ...io, upsert },
      );
      const step = `${symbol} ${interval} ${mode}`;
      assert.equal(result.status, status, step);
      assert.equal(result.details.keptSipBars, kept, step);
    }
  }
});

test('an aimed audit compares a refused session with Yahoo and reports an unproven one', async () => {
  const options = {
    now,
    timeoutMs: 1000,
    window: { start: fglSession, end: fglSession },
    storedBasisOnly: true,
  };
  // The stored row agrees with Yahoo, so SIP's false split is no reason to rewrite the series.
  const right = judged(FGL_YAHOO, 'refused', [FGL_STORED]);
  assert.equal((await auditCandleSeries(db, job, options, right.io)).status, 'healthy');
  assert.deepEqual(right.state().stored, [FGL_STORED]);

  // The lake already holds SIP's false price: Yahoo's is the one it is off.
  const damaged = judged(FGL_YAHOO, 'refused', [FGL_REFUSED]);
  const off = await auditCandleSeries(db, job, options, damaged.io);
  assert.equal(off.details.reason, 'off-stored-basis');
  assert.deepEqual(off.details.offBasis, [
    { time: fglSession, storedClose: 4.589, providerClose: 0.459 },
  ]);
  assert.equal(damaged.state().writes, 0);

  // A stored Yahoo row is compared with Yahoo's at 1%, as everywhere: 8% off is a restatement.
  const restated = judged(FGL_YAHOO, 'refused', [{ ...FGL_YAHOO, close: 0.425 }]);
  const moved = await auditCandleSeries(db, job, options, restated.io);
  assert.equal(moved.details.reason, 'off-stored-basis');
  assert.equal(restated.state().writes, 0);

  // Unproven, and the lake holds one of the two prices: it may be the right one.
  for (const stored of [FGL_REFUSED, FGL_STORED]) {
    const unproven = judged(FGL_REFUSED, 'unproven', [stored], { referenceCandles: [FGL_YAHOO] });
    const disputed = await auditCandleSeries(db, job, options, unproven.io);
    assert.equal(disputed.status, 'unresolved');
    assert.deepEqual(disputed.details.offBasis, [
      {
        time: fglSession,
        storedClose: stored.close,
        providerClose: 4.589,
        disputed: true,
        yahooClose: 0.459,
      },
    ]);
    assert.equal(unproven.state().writes, 0);
  }
  // It holds neither: a later split moved both, and the series needs a walk whoever is right.
  const neither = judged(FGL_REFUSED, 'unproven', [{ ...FGL_STORED, close: 0.0459 }], {
    referenceCandles: [FGL_YAHOO],
  });
  const behind = await auditCandleSeries(db, job, options, neither.io);
  assert.deepEqual(behind.details.offBasis, [
    { time: fglSession, storedClose: 0.0459, providerClose: 4.589 },
  ]);

  // Yahoo holds no row: nothing speaks against a stored price SIP agrees with, and nothing for one
  // it does not.
  const alone = judged(FGL_REFUSED, 'unproven', [FGL_REFUSED]);
  assert.equal((await auditCandleSeries(db, job, options, alone.io)).status, 'healthy');
  const apart = judged(FGL_REFUSED, 'unproven', [FGL_STORED]);
  const alsoOff = await auditCandleSeries(db, job, options, apart.io);
  assert.deepEqual(alsoOff.details.offBasis, [
    { time: fglSession, storedClose: 0.4589, providerClose: 4.589 },
  ]);
  assert.deepEqual(apart.state().stored, [FGL_STORED]);
});

test('a weekly history audit writes the weeks a split left behind, once the providers confirm the days', async () => {
  // Four weeks after a 1:10. The provider serves the last two, the older of them with Yahoo's bar.
  const mondays = [0, 1, 2, 3].map((week) => Date.UTC(2026, 7, 17, 13, 30) + week * 7 * day);
  const row = (
    time: number,
    price: number,
    sourceProvider: SourcedCandle['sourceProvider'],
  ): SourcedCandle => ({
    time,
    open: price,
    high: price * 1.02,
    low: price * 0.98,
    close: price,
    volume: 5_000,
    sourceProvider,
  });
  const days = mondays.map((time, week) => row(time, 50 + week, 'alpaca_sip'));
  const keys = mondays.map((time) => time - 9.5 * 3_600_000);
  const left = [0, 1, 2].map((week) => row(keys[week]!, (50 + week) / 10, 'alpaca_sip'));
  const last = row(keys[3]!, 53, 'alpaca_sip');
  const served = [row(keys[2]!, 52, 'yahoo'), last];
  const audited = async (
    auditJob: CandleAuditJob,
    stored: SourcedCandle[],
    provided: SourcedCandle[],
    answer: () => Partial<StockCandleFetchResult> = () => ({ candles: days }),
    signal?: AbortSignal,
  ) => {
    const { io } = harness(provided, stored, auditJob);
    const reads: string[] = [];
    const requests: unknown[][] = [];
    let written: { candles: readonly SourcedCandle[]; replaced: readonly number[] } | undefined;
    const result = await auditCandleSeries(
      db,
      auditJob,
      { now, timeoutMs: 1000, signal },
      {
        ...io,
        fetch: async (...request: Parameters<CandleAuditIo['fetch']>) => {
          const batch = await io.fetch(...request);
          if (request[1] !== '1d') return batch;
          requests.push(request.slice(0, 5));
          return { ...batch, ...answer() };
        },
        read: async (_db, _venue, _symbol, interval, start) => {
          reads.push(interval);
          return (interval === '1d' ? days : stored).filter(({ time }) => time >= start);
        },
        captureRevision: async () => '7',
        persistAndRead: async (_db, _job, _window, candles, _revision, _signal, replaced = []) => {
          written = { candles, replaced };
          const kept = stored.filter(({ time }) => !replaced.includes(time));
          return {
            status: 'saved',
            initial: stored,
            final: [
              ...kept.filter(({ time }) => !candles.some((c) => c.time === time)),
              ...candles,
            ],
            persisted: { changed: candles.length, rejected: 0 },
          };
        },
      },
    );
    return { result, reads, requests, written: written! };
  };
  const weekly: CandleAuditJob = { ...job, interval: '1w', mode: 'history' };
  const split = await audited(weekly, [...left, last], served);
  assert.equal(split.result.status, 'repaired');
  assert.deepEqual(split.result.details.leftBehind, { replaced: 1, rebuilt: 2 });
  assert.deepEqual(split.written.replaced, [keys[2]]);
  assert.deepEqual(split.written.candles, [
    { ...days[0], time: keys[0] },
    { ...days[1], time: keys[1] },
    ...served,
  ]);
  assert.deepEqual(split.reads, ['1w', '1d']);
  assert.deepEqual(split.requests, [
    ['AAPL', '1d', Date.UTC(2026, 7, 17), Date.UTC(2026, 8, 6, 15), 10_000],
  ]);

  // Nothing to delete, only weeks Yahoo no longer serves.
  const dropped = await audited(weekly, [left[0]!, last], [last]);
  assert.deepEqual(dropped.result.details.leftBehind, { replaced: 0, rebuilt: 1 });
  assert.deepEqual(dropped.written, {
    candles: [{ ...days[0], time: keys[0] }, last],
    replaced: [],
  });

  // No answer for the days: the rest is written, and the window is asked again.
  for (const answer of [
    () => ({ candles: days, degraded: true }),
    () => {
      throw new Error('rate limited');
    },
  ]) {
    const { result, written } = await audited(weekly, [...left, last], served, answer);
    assert.equal(result.status, 'unresolved');
    assert.equal(result.nextCursor, null);
    assert.equal(result.details.leftBehind, 'unanswered');
    assert.deepEqual(written, { candles: served, replaced: [] });
  }
  const stopped = new AbortController();
  await assert.rejects(
    audited(
      weekly,
      [...left, last],
      served,
      () => {
        stopped.abort(new Error('worker stopped'));
        throw new Error('aborted');
      },
      stopped.signal,
    ),
    /worker stopped/,
  );

  // The running week moves with the market. Yahoo's row for it was unusable, and its settled days
  // say nothing about today's price.
  const running = row(now - 11 * 3_600_000, 41, 'alpaca_sip');
  const live = await audited(weekly, [last, running], [last]);
  assert.deepEqual(live.reads, ['1w']);
  assert.deepEqual(live.written, { candles: [last], replaced: [] });

  // A week Yahoo has dropped is checked from SIP's first session on, 2020-07-27, a Monday. An older
  // one costs no read of the days.
  for (const [date, reads] of [
    [20, ['1w']],
    [27, ['1w', '1d']],
  ] as const) {
    const earlier = row(Date.UTC(2020, 6, date, 4), 4, 'alpaca_sip');
    const first = await audited(weekly, [earlier, last], [last]);
    assert.equal(first.result.status, 'healthy');
    assert.deepEqual(first.reads, reads);
  }
  // Every stored week is the provider's.
  const settled = await audited(weekly, [served[0]!, last], served);
  assert.equal(settled.result.status, 'healthy');
  assert.equal(settled.result.details.leftBehind, undefined);
  assert.deepEqual(settled.reads, ['1w']);
  // The tail and other venues are left to the ordinary comparison.
  for (const other of [
    { ...weekly, mode: 'tail' as const },
    { ...weekly, venue: 'indices' as const, symbol: '^GSPC' },
  ]) {
    const { reads, written } = await audited(other, [...left, last], served);
    assert.deepEqual(reads, []);
    assert.deepEqual(written.replaced, []);
  }
});

test("the re-verify's options refuse a forward split and still write a clamped high", async () => {
  const { job: sessionJob, options } = stockDailySessionAudit('CM', settledSession);
  const sip = (open: number, high: number, low: number, close: number): SourcedCandle => ({
    time: settledSession,
    open,
    high,
    low,
    close,
    volume: 1000,
    sourceProvider: 'alpaca_sip',
  });
  // CM 2022-03-28: stored before a 2:1 split, served now at half the price (2026-10-19).
  const stored = sip(125.9, 126.35, 124.3, 124.9);
  const off = harness([sip(62.95, 63.18, 62.15, 62.45)], [stored], sessionJob);
  const refused = await auditCandleSeries(
    db,
    sessionJob,
    { now, timeoutMs: 1000, ...options },
    off.io,
  );
  assert.equal(refused.status, 'unresolved');
  assert.equal(refused.details.reason, 'off-stored-basis');
  assert.deepEqual(off.state().stored, [stored]);
  assert.equal(off.state().writes, 0);
  assert.equal(off.state().receipts, 0);

  // ATMP 2022-07-14: the extreme check clamped a 24.84 high to SIP's intraday 16.65 and left the
  // open and close alone, so the repair is written.
  const clamped = sip(16.65, 16.65, 15.99, 16.405);
  const same = harness([clamped], [sip(16.65, 24.84, 15.99, 16.405)], sessionJob);
  const repaired = await auditCandleSeries(
    db,
    sessionJob,
    { now, timeoutMs: 1000, ...options },
    same.io,
  );
  assert.equal(repaired.status, 'repaired');
  assert.deepEqual(same.state().stored, [clamped]);
});

test('cancellation propagates and prevents persistence', async () => {
  const controller = new AbortController();
  const { io, state } = harness([candle(now - day)]);
  io.fetch = async () => {
    controller.abort();
    throw controller.signal.reason;
  };
  await assert.rejects(
    auditCandleSeries(db, job, { now, timeoutMs: 1000, signal: controller.signal }, io),
  );
  assert.equal(state().writes, 0);
});

test('one audit deadline bounds provider work even if the adapter returns after abort', async () => {
  const { io, state } = harness([candle(now - day)]);
  const fetch = io.fetch;
  io.fetch = async (...args) => {
    await new Promise((resolve) => setTimeout(resolve, 20));
    return fetch(...args);
  };
  const result = await auditCandleSeries(db, job, { now, timeoutMs: 1 }, io);
  assert.equal(result.status, 'unavailable');
  assert.equal(state().writes, 0);
});

test("a weekly audit stores the forming week Yahoo serves impossible, from the session's minutes", async () => {
  // CMI, Monday 2026-10-19 at 14:46Z: Yahoo's day row, which is also the week's first-session row,
  // opened at 536.15 with a high of 535.495. Its own 09:30 minute reached 536.59.
  const session = { start: Date.UTC(2026, 9, 19, 13, 30), end: Date.UTC(2026, 9, 19, 20) };
  const week = Date.UTC(2026, 9, 19, 4);
  const at = session.start + 76 * 60_000;
  const impossible = [536.15, 535.495, 521.39, 522.13, 1_229_909];
  const rowsFor: Record<string, [number, number[]][]> = {
    '1wk': [[week, impossible]],
    '1d': [[session.start, impossible]],
    '1m': [
      [session.start, [536.15, 536.59, 534.08, 535.495, 10_658]],
      [session.start + 75 * 60_000, [522.5, 522.6, 521.39, 522.4, 3_000]],
    ],
  };
  const originalFetch = globalThis.fetch;
  const originalNow = Date.now;
  const alpacaKeys = [
    'ALPACA_API_KEY',
    'ALPACA_API_KEY_ID',
    'ALPACA_SECRET_KEY',
    'ALPACA_API_SECRET_KEY',
  ];
  const originalAlpaca = new Map(alpacaKeys.map((key) => [key, process.env[key]] as const));
  for (const key of alpacaKeys) delete process.env[key];
  Date.now = () => at;
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = new URL(String(input));
    const rows = rowsFor[url.searchParams.get('interval') ?? ''] ?? [];
    return new Response(
      JSON.stringify({
        chart: {
          result: [
            {
              meta: {
                exchangeTimezoneName: 'America/New_York',
                regularMarketTime: (at - 60_000) / 1000,
                currentTradingPeriod: {
                  regular: { start: session.start / 1000, end: session.end / 1000 },
                },
              },
              timestamp: rows.map(([time]) => time / 1000),
              indicators: {
                quote: [
                  {
                    open: rows.map(([, bar]) => bar[0]),
                    high: rows.map(([, bar]) => bar[1]),
                    low: rows.map(([, bar]) => bar[2]),
                    close: rows.map(([, bar]) => bar[3]),
                    volume: rows.map(([, bar]) => bar[4]),
                  },
                ],
              },
            },
          ],
          error: null,
        },
      }),
      { status: 200 },
    );
  }) as typeof fetch;
  const weeklyJob: CandleAuditJob = { ...job, symbol: 'CMI', interval: '1w' };
  const { io, state } = harness([], [], weeklyJob, at);
  try {
    const result = await auditCandleSeries(
      db,
      weeklyJob,
      { now: at, timeoutMs: 12_000 },
      { ...io, fetch: fetchStockCandlesForPersistence },
    );
    assert.equal(result.details.invalid, 0);
    assert.equal(result.status, 'repaired');
    assert.deepEqual(state().stored, [
      {
        time: week,
        open: 536.15,
        high: 536.59,
        low: 521.39,
        close: 522.4,
        volume: 13_658,
        sourceProvider: 'yahoo',
      },
    ]);
  } finally {
    globalThis.fetch = originalFetch;
    Date.now = originalNow;
    for (const [key, value] of originalAlpaca) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

// SRGZ 2015-03-30 as Yahoo serves it: a single print (H=L=C 0.19) whose open is the day before's.
const staleOpen = (time: number): SourcedCandle => ({
  time,
  open: 0.13,
  high: 0.19,
  low: 0.19,
  close: 0.19,
  volume: 1635,
  sourceProvider: 'yahoo',
});
// PTAIY 2010-06-16: a listing day Yahoo lists with no price at all.
const placeholder = (time: number): SourcedCandle => ({
  time,
  open: 0,
  high: 0,
  low: 0,
  close: 0,
  volume: 0,
  sourceProvider: 'yahoo',
});

test('a settled history window passes over rows the provider serves invalid and names them', async () => {
  const historical = { ...job, mode: 'history' as const, cursor: now - 100 * day };
  const planned = planCandleAuditWindow(historical, now);
  const before = candle(planned.end - 3 * day);
  const bad = staleOpen(planned.end - 2 * day);
  const after = candle(planned.end - day);
  const { io, state } = harness([before, bad, after], [before], historical);
  const result = await auditCandleSeries(db, historical, { now, timeoutMs: 1000 }, io);
  assert.equal(result.status, 'repaired');
  assert.equal(result.nextCursor, planned.nextCursor, 'the walk moves on');
  assert.equal(result.details.reason, 'provider-invalid-candles');
  assert.equal(result.details.invalid, 1);
  assert.deepEqual(result.details.invalidTimes, [bad.time]);
  assert.deepEqual(result.details.invalidRules, {
    'low must be less than or equal to open and close': 1,
  });
  assert.equal(state().receipts, 0, 'a window holding an unstorable row is not recorded as covered');
  assert.deepEqual(state().stored, [before, after]);

  // The tail keeps failing on the same row: a recent row can still be restated.
  const tail = harness([candle(settledSession - day), staleOpen(settledSession)]);
  const tailResult = await auditCandleSeries(db, job, { now, timeoutMs: 1000 }, tail.io);
  assert.equal(tailResult.status, 'unresolved');
  assert.equal(tailResult.details.reason, 'provider-invalid-candles');
  assert.equal(tailResult.nextCursor, null);
});

test('invalid rows still hold a history window when they are most of it or the lake holds one', async () => {
  const historical = { ...job, mode: 'history' as const, cursor: now - 100 * day };
  const planned = planCandleAuditWindow(historical, now);
  // A parser or validation regression shows as a window of mostly invalid rows.
  const mostly = harness(
    [candle(planned.end - 3 * day), staleOpen(planned.end - 2 * day), staleOpen(planned.end - day)],
    [],
    historical,
  );
  const regression = await auditCandleSeries(db, historical, { now, timeoutMs: 1000 }, mostly.io);
  assert.equal(regression.status, 'unresolved');
  assert.equal(regression.nextCursor, historical.cursor);
  // A stored row where the provider serves an invalid one is no longer vouched for.
  const bad = staleOpen(planned.end - 2 * day);
  const vouched = harness(
    [candle(planned.end - 3 * day), bad, candle(planned.end - day)],
    [candle(bad.time)],
    historical,
  );
  const stored = await auditCandleSeries(db, historical, { now, timeoutMs: 1000 }, vouched.io);
  assert.equal(stored.status, 'unresolved');
  assert.equal(stored.nextCursor, historical.cursor);
  assert.deepEqual(stored.details.invalidStoredTimes, [bad.time]);
  // Unless the invalid row only stands in for a SIP session on a refused basis: SIP serves that
  // one still, and the walk goes on to the older windows.
  const { fetch } = vouched.io;
  vouched.io.fetch = async (...request) => ({
    ...(await fetch(...request)),
    refusedSipTimes: new Set([bad.time]),
  });
  const refused = await auditCandleSeries(db, historical, { now, timeoutMs: 1000 }, vouched.io);
  assert.equal(refused.nextCursor, planned.nextCursor);
  assert.equal(refused.details.invalidStoredTimes, undefined);
});

test('a history window holding only a priceless placeholder is empty and marks the history start', async () => {
  const walk = { ...job, mode: 'history' as const };
  const first = planCandleAuditWindow({ ...walk, cursor: null }, now);
  const listing = first.start + 10 * day;
  const second = { ...walk, cursor: first.nextCursor, markableFirstTime: listing };
  const planned = planCandleAuditWindow(second, now);
  const audit = async (rows: SourcedCandle[], stored: Candle[] = []) => {
    const marked: number[] = [];
    const { io } = harness(rows, stored, second);
    io.recordHistoryStart = async (_db, _job, firstTime) => {
      marked.push(firstTime);
    };
    const result = await auditCandleSeries(db, second, { now, timeoutMs: 1000 }, io);
    return { result, marked };
  };
  const placeholderOnly = await audit([placeholder(planned.end - day)]);
  assert.equal(placeholderOnly.result.status, 'healthy');
  assert.equal(placeholderOnly.result.details.reason, 'provider-invalid-only');
  assert.equal(placeholderOnly.result.nextCursor, planned.nextCursor);
  assert.deepEqual(placeholderOnly.marked, [listing]);
  // An invalid row with a price is a session the lake lacks: the walk moves on, marking nothing.
  const priced = await audit([staleOpen(planned.end - day)]);
  assert.equal(priced.result.details.reason, 'provider-invalid-only');
  assert.equal(priced.result.nextCursor, planned.nextCursor);
  assert.deepEqual(priced.marked, []);
  // Rows stored where the provider serves nothing storable are not verified by it.
  const storedRows = await audit([placeholder(planned.end - day)], [candle(planned.end - 2 * day)]);
  assert.equal(storedRows.result.status, 'unavailable');
  assert.equal(storedRows.result.details.reason, 'provider-empty-for-stored-history');
  assert.deepEqual(storedRows.marked, []);
});

test('a history window vouches only for a first bar the provider serves with nothing stored before it', async () => {
  const historical = { ...job, mode: 'history' as const, cursor: now - 100 * day };
  const planned = planCandleAuditWindow(historical, now);
  const listing = planned.end - 3 * day;
  const rows = [candle(listing), candle(listing + day), candle(listing + 2 * day)];
  const markable = async (
    provider: SourcedCandle[],
    stored: Candle[] = [],
    auditJob: CandleAuditJob = historical,
    batch: Partial<StockCandleFetchResult> = {},
  ) => {
    const { io } = harness(provider, stored, auditJob);
    const fetch = io.fetch;
    io.fetch = async (...args) => ({ ...(await fetch(...args)), ...batch });
    return (await auditCandleSeries(db, auditJob, { now, timeoutMs: 1000 }, io)).details
      .markableFirstTime;
  };
  assert.equal(await markable(rows), listing);
  // An older stored row the provider does not serve: a reused ticker's old company, legacy rows.
  assert.equal(await markable(rows, [candle(listing - 30 * day)]), null);
  // A priced invalid row before the first valid one: the provider's first priced bar is not stored.
  assert.equal(await markable([staleOpen(listing - day), ...rows]), null);
  // A priceless placeholder before it does not count.
  assert.equal(await markable([placeholder(listing - day), ...rows]), listing);
  // SIP has an earlier session, on a refused basis, and Yahoo no row for it.
  const earlierSip = { refusedSipTimes: new Set([listing - day]) };
  assert.equal(await markable(rows, [], historical, earlierSip), null);
  // A stock's window reaching below SIP's first session, whose first row is SIP's and in which Yahoo
  // served nothing (Yahoo lists LEG only from 2026-07-17), vouches for nothing.
  const sipStart = Date.UTC(2020, 6, 27, 13, 30);
  const straddle = { ...historical, cursor: sipStart + 300 * day };
  const straddleWindow = planCandleAuditWindow(straddle, now);
  assert.ok(straddleWindow.start < sipStart);
  const sipRows = [sipStart + day, sipStart + 2 * day].map((time) => ({
    ...candle(time),
    sourceProvider: 'alpaca_sip' as const,
  }));
  assert.equal(await markable(sipRows, [], straddle, { referenceCandles: [] }), null);
  // The same rows with Yahoo serving the window (a listing after SIP's start) vouch for the first.
  assert.equal(
    await markable(sipRows, [], straddle, { referenceCandles: [candle(sipStart + day)] }),
    sipStart + day,
  );
  // Tail steps vouch for nothing.
  assert.equal(await markable([candle(settledSession)], [], job), undefined);
});

test('a serialization failure is retried at once; the revision check still decides', async () => {
  const settled = candle(settledSession);
  const run = async (conflicts: Array<'serialization' | 'revision'>) => {
    let calls = 0;
    const { io } = harness([settled]);
    io.captureRevision = async () => '3';
    io.persistAndRead = async () => {
      calls += 1;
      const conflict = conflicts[calls - 1];
      if (conflict) return { status: 'concurrent-change', conflict };
      return {
        status: 'saved',
        initial: [],
        final: [settled],
        persisted: { changed: 1, rejected: 0 },
      };
    };
    const result = await auditCandleSeries(db, job, { now, timeoutMs: 1000 }, io);
    return { result, calls };
  };
  const once = await run(['serialization']);
  assert.equal(once.calls, 2);
  assert.equal(once.result.status, 'repaired');
  const always = await run(['serialization', 'serialization', 'serialization']);
  assert.equal(always.calls, 3);
  assert.equal(always.result.details.reason, 'concurrent-change');
  assert.equal(always.result.details.conflict, 'serialization');
  const overtaken = await run(['serialization', 'revision']);
  assert.equal(overtaken.calls, 2);
  assert.equal(overtaken.result.details.conflict, 'revision');
});
