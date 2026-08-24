import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { Db, MacdScreenCandle } from '../src/db.ts';
import {
  MacdDivergenceScreenUnavailableError,
  createMacdDivergenceScreenApi,
} from '../src/macd-divergence-screen.ts';
import { parseBacktestUniverse } from '../src/universe.ts';
import { latestMacdFourBarDivergenceValue } from '../../../packages/proscript/src/macd-four-bar-divergence.ts';

const HOUR_MS = 60 * 60 * 1_000;
const DAY_MS = 24 * HOUR_MS;
const NOW = Date.UTC(2026, 7, 21, 21);
const FRESH_DAILY_TIME = Date.UTC(2026, 7, 21, 13, 30);
const FRESH_HOURLY_TIME = Date.UTC(2026, 7, 21, 19, 30);
const db = {} as Db;

type ScreenOptions = NonNullable<Parameters<typeof createMacdDivergenceScreenApi>[2]>;
type LoadBatch = NonNullable<ScreenOptions['loadBatch']>;

const universeFor = (symbols: readonly string[]) =>
  parseBacktestUniverse(
    `# US-listed symbols (Yahoo-normalized), ${symbols.length} total\n${symbols.join('\n')}\n`,
  );

const neutralCandles = (count: number, latestTime: number, spacing = DAY_MS): MacdScreenCandle[] =>
  Array.from({ length: count }, (_, index) => ({
    time: latestTime - (count - 1 - index) * spacing,
    high: 101,
    low: 99,
    close: 100,
  }));

const generatedCandles = (
  count: number,
  latestTime: number,
  spacing: number,
  seed: number,
): MacdScreenCandle[] => {
  let state = seed;
  const random = () => {
    state = (state * 1_664_525 + 1_013_904_223) >>> 0;
    return state / 4_294_967_296;
  };
  let price = 100;
  return Array.from({ length: count }, (_, index) => {
    price = Math.max(5, price + (random() - 0.5) * 8);
    const close = Number(price.toFixed(3));
    return {
      time: latestTime - (count - 1 - index) * spacing,
      close,
      high: Number((close + random() * 4 + 0.1).toFixed(3)),
      low: Number(Math.max(0.1, close - random() * 4 - 0.1).toFixed(3)),
    };
  });
};

/** Fixed deterministic fixture whose final bar confirms a bullish divergence. */
const bullishCandles = (latestTime: number, spacing = DAY_MS): MacdScreenCandle[] =>
  generatedCandles(60, latestTime, spacing, 1_740);

const loaderFrom =
  (
    histories: ReadonlyMap<string, readonly MacdScreenCandle[]>,
    calls: Array<{ symbols: string[]; end: number; limit: number }> = [],
  ): LoadBatch =>
  async (_db, _venue, symbols, _interval, end, limit) => {
    calls.push({ symbols: [...symbols], end, limit });
    return symbols.map((symbol) => ({
      symbol,
      candles: [...(histories.get(symbol) ?? [])]
        .filter((candle) => candle.time <= end)
        .slice(-limit),
    }));
  };

test('MACD screens evaluate every bounded batch and retain a match beyond symbol 200', async () => {
  const symbols = Array.from({ length: 205 }, (_, index) => `S${String(index).padStart(3, '0')}`);
  const histories = new Map(
    symbols.map((symbol) => [symbol, neutralCandles(60, FRESH_DAILY_TIME)] as const),
  );
  histories.set(symbols.at(-1)!, bullishCandles(FRESH_DAILY_TIME));
  const calls: Array<{ symbols: string[]; end: number; limit: number }> = [];
  const screens = createMacdDivergenceScreenApi(db, universeFor(symbols), {
    now: () => NOW,
    loadBatch: loaderFrom(histories, calls),
    readRevision: async () => 7,
    batchSize: 100,
    dbConcurrency: 1,
  });

  const result = await screens.scan({ timeframe: '1D', endTime: NOW });

  assert.deepEqual(
    calls.map((call) => call.symbols.length),
    [100, 100, 5],
  );
  assert.ok(calls.every((call) => call.end === FRESH_DAILY_TIME && call.limit === 250));
  assert.equal(result.universe.total, 205);
  assert.equal(result.asOf, FRESH_DAILY_TIME);
  assert.equal(result.coverage.evaluated, 205);
  assert.equal(result.values.length, 205);
  assert.deepEqual(result.values.at(-1), [symbols.at(-1), 1]);
});

test('MACD screens distinguish 43 bars and missing history from an evaluated neutral 44-bar tail', async () => {
  const symbols = ['SHORT', 'NEUTRAL', 'MISSING'];
  const histories = new Map<string, readonly MacdScreenCandle[]>([
    ['SHORT', neutralCandles(43, FRESH_DAILY_TIME)],
    ['NEUTRAL', neutralCandles(44, FRESH_DAILY_TIME)],
    ['MISSING', []],
  ]);
  const screens = createMacdDivergenceScreenApi(db, universeFor(symbols), {
    now: () => NOW,
    loadBatch: loaderFrom(histories),
    readRevision: async () => 1,
    dbConcurrency: 1,
  });

  const result = await screens.scan({ timeframe: '1D', endTime: NOW });

  assert.equal(result.asOf, FRESH_DAILY_TIME);
  assert.deepEqual(result.coverage, {
    withHistory: 2,
    insufficientBars: 1,
    stale: 0,
    eligible: 1,
    atAsOf: 1,
    evaluated: 1,
    failed: 0,
  });
  assert.deepEqual(result.values, [['NEUTRAL', 0]]);
  assert.equal(new Map(result.values).has('MISSING'), false);
  assert.equal(new Map(result.values).get('NEUTRAL'), 0);
});

test('a stale plurality cannot outvote a smaller fresh MACD cohort across batches', async () => {
  const symbols = ['STALE1', 'STALE2', 'STALE3', 'FRESH1', 'FRESH2'];
  const staleTime = FRESH_DAILY_TIME - DAY_MS;
  const histories = new Map<string, readonly MacdScreenCandle[]>(
    symbols.map((symbol) => [
      symbol,
      neutralCandles(44, symbol.startsWith('STALE') ? staleTime : FRESH_DAILY_TIME),
    ]),
  );
  const screens = createMacdDivergenceScreenApi(db, universeFor(symbols), {
    now: () => NOW,
    loadBatch: loaderFrom(histories),
    readRevision: async () => 1,
    batchSize: 2,
    dbConcurrency: 1,
  });

  const result = await screens.scan({ timeframe: '1D', endTime: NOW });

  assert.equal(result.diagnosticAsOf, staleTime);
  assert.equal(result.asOf, FRESH_DAILY_TIME);
  assert.equal(result.coverage.stale, 3);
  assert.equal(result.coverage.eligible, 2);
  assert.deepEqual(result.values, [
    ['FRESH1', 0],
    ['FRESH2', 0],
  ]);
});

test('120-minute MACD screens load 500 hourly bars and drop incomplete middle UTC buckets', async () => {
  const derivedAsOf = Date.UTC(2026, 7, 21, 18);
  const derivedCandles = bullishCandles(derivedAsOf);
  const completeHourly = derivedCandles.flatMap((candle) => [
    { ...candle, time: candle.time + HOUR_MS / 2 },
    { ...candle, time: candle.time + (3 * HOUR_MS) / 2 },
  ]);
  const incompleteMiddle: MacdScreenCandle = {
    time: derivedAsOf - (3 * HOUR_MS) / 2,
    high: 101,
    low: 99,
    close: 100,
  };
  const hourlyHistory = [...completeHourly, incompleteMiddle].sort(
    (left, right) => left.time - right.time,
  );
  const calls: Array<{
    venue: string;
    symbols: string[];
    interval: string;
    end: number;
    limit: number;
  }> = [];
  const loadBatch: LoadBatch = async (_database, venue, symbols, interval, end, limit) => {
    calls.push({ venue, symbols: [...symbols], interval, end, limit });
    return [
      {
        symbol: symbols[0]!,
        candles: hourlyHistory.filter((candle) => candle.time <= end).slice(-limit),
      },
    ];
  };
  const screens = createMacdDivergenceScreenApi(db, universeFor(['AAPL']), {
    now: () => NOW,
    loadBatch,
    readRevision: async () => 1,
    dbConcurrency: 1,
  });

  const result = await screens.scan({ timeframe: '120', endTime: NOW });

  assert.deepEqual(calls, [
    {
      venue: 'stocks',
      symbols: ['AAPL'],
      interval: '1h',
      end: FRESH_HOURLY_TIME,
      limit: 500,
    },
  ]);
  assert.equal(result.settledEndTime, FRESH_HOURLY_TIME);
  assert.equal(result.asOf, derivedAsOf);
  assert.equal(result.diagnosticAsOf, derivedAsOf);
  assert.deepEqual(result.coverage, {
    withHistory: 1,
    insufficientBars: 0,
    stale: 0,
    eligible: 1,
    atAsOf: 1,
    evaluated: 1,
    failed: 0,
  });
  assert.deepEqual(result.values, [['AAPL', 1]]);
});

test('global MACD voting aligns newer tails to the plurality candle and prefers the newest tie', async () => {
  const olderTime = FRESH_HOURLY_TIME - 2 * HOUR_MS;
  const pluralityTime = FRESH_HOURLY_TIME - HOUR_MS;
  const symbols = ['OLDER1', 'OLDER2', 'COHORT1', 'COHORT2', 'COHORT3', 'NEWER1', 'NEWER2'];
  const histories = new Map<string, readonly MacdScreenCandle[]>([
    ['OLDER1', neutralCandles(44, olderTime, HOUR_MS)],
    ['OLDER2', neutralCandles(44, olderTime, HOUR_MS)],
    ['COHORT1', neutralCandles(44, pluralityTime, HOUR_MS)],
    ['COHORT2', neutralCandles(44, pluralityTime, HOUR_MS)],
    ['COHORT3', neutralCandles(44, pluralityTime, HOUR_MS)],
    ['NEWER1', neutralCandles(45, FRESH_HOURLY_TIME, HOUR_MS)],
    ['NEWER2', neutralCandles(45, FRESH_HOURLY_TIME, HOUR_MS)],
  ]);
  const screens = createMacdDivergenceScreenApi(db, universeFor(symbols), {
    now: () => NOW,
    loadBatch: loaderFrom(histories),
    readRevision: async () => 1,
    batchSize: 2,
    dbConcurrency: 1,
  });

  const result = await screens.scan({ timeframe: '60', endTime: NOW });

  assert.equal(result.asOf, pluralityTime);
  assert.equal(result.coverage.atAsOf, 3);
  assert.equal(result.coverage.evaluated, 5);
  assert.deepEqual(
    result.values.map(([symbol]) => symbol),
    ['COHORT1', 'COHORT2', 'COHORT3', 'NEWER1', 'NEWER2'],
  );

  const tieSymbols = ['EARLY1', 'EARLY2', 'LATEST1', 'LATEST2'];
  const tieHistories = new Map<string, readonly MacdScreenCandle[]>([
    ['EARLY1', neutralCandles(44, pluralityTime, HOUR_MS)],
    ['EARLY2', neutralCandles(44, pluralityTime, HOUR_MS)],
    ['LATEST1', neutralCandles(44, FRESH_HOURLY_TIME, HOUR_MS)],
    ['LATEST2', neutralCandles(44, FRESH_HOURLY_TIME, HOUR_MS)],
  ]);
  const tieScreens = createMacdDivergenceScreenApi(db, universeFor(tieSymbols), {
    now: () => NOW,
    loadBatch: loaderFrom(tieHistories),
    readRevision: async () => 1,
    batchSize: 2,
    dbConcurrency: 1,
  });
  const tieResult = await tieScreens.scan({ timeframe: '60', endTime: NOW });

  assert.equal(tieResult.asOf, FRESH_HOURLY_TIME);
  assert.deepEqual(tieResult.values, [
    ['LATEST1', 0],
    ['LATEST2', 0],
  ]);
});

test('stored-timeframe alignment queries a full tail ending at the global asOf', async () => {
  const asOf = FRESH_HOURLY_TIME - HOUR_MS;
  const newerCandles = generatedCandles(251, FRESH_HOURLY_TIME, HOUR_MS, 9);
  const directTail = newerCandles.filter((candle) => candle.time <= asOf).slice(-250);
  const directValue = latestMacdFourBarDivergenceValue(directTail);
  assert.equal(directTail.length, 250);
  assert.equal(directValue, -1, 'the deterministic direct asOf tail confirms a sell signal');

  const symbols = ['COHORT1', 'COHORT2', 'NEWER'];
  const histories = new Map<string, readonly MacdScreenCandle[]>([
    ['COHORT1', neutralCandles(44, asOf, HOUR_MS)],
    ['COHORT2', neutralCandles(44, asOf, HOUR_MS)],
    ['NEWER', newerCandles],
  ]);
  const calls: Array<{ symbols: string[]; interval: string; end: number; limit: number }> = [];
  const loadBatch: LoadBatch = async (database, venue, batch, interval, end, limit) => {
    calls.push({ symbols: [...batch], interval, end, limit });
    return loaderFrom(histories)(database, venue, batch, interval, end, limit);
  };
  const screens = createMacdDivergenceScreenApi(db, universeFor(symbols), {
    now: () => NOW,
    loadBatch,
    readRevision: async () => 1,
    dbConcurrency: 1,
  });

  const result = await screens.scan({ timeframe: '60', endTime: NOW });

  assert.equal(result.asOf, asOf);
  assert.equal(new Map(result.values).get('NEWER'), directValue);
  assert.deepEqual(calls, [
    { symbols, interval: '1h', end: FRESH_HOURLY_TIME, limit: 250 },
    { symbols: ['NEWER'], interval: '1h', end: asOf, limit: 250 },
  ]);
});

test('MACD screens retry one revision race and fail closed when both snapshots change', async () => {
  const histories = new Map([['AAPL', neutralCandles(44, FRESH_DAILY_TIME)]]);
  const revisions = [1, 1, 2, 2, 2, 2];
  let revisionReads = 0;
  let loadCalls = 0;
  const screens = createMacdDivergenceScreenApi(db, universeFor(['AAPL']), {
    now: () => NOW,
    loadBatch: async (...args) => {
      loadCalls += 1;
      return loaderFrom(histories)(...args);
    },
    readRevision: async () => revisions[revisionReads++]!,
    dbConcurrency: 1,
  });

  const result = await screens.scan({ timeframe: '1D', endTime: NOW });
  assert.equal(result.candleRevision, 2);
  assert.equal(revisionReads, 6);
  assert.equal(loadCalls, 2);

  const changingRevisions = [10, 10, 11, 12, 12, 13];
  let changingReads = 0;
  const unstable = createMacdDivergenceScreenApi(db, universeFor(['AAPL']), {
    now: () => NOW,
    loadBatch: loaderFrom(histories),
    readRevision: async () => changingRevisions[changingReads++]!,
    dbConcurrency: 1,
  });
  await assert.rejects(
    unstable.scan({ timeframe: '1D', endTime: NOW }),
    (error) =>
      error instanceof MacdDivergenceScreenUnavailableError && /changing/.test(error.message),
  );
  assert.equal(changingReads, 6);
});

test('concurrent identical MACD scans share both revision-race attempts and resolve together', async () => {
  const histories = new Map([['AAPL', neutralCandles(44, FRESH_DAILY_TIME)]]);
  const revisions = [1, 1, 1, 2, 2, 2, 2, 2];
  let revisionReads = 0;
  let loadCalls = 0;
  const screens = createMacdDivergenceScreenApi(db, universeFor(['AAPL']), {
    now: () => NOW,
    loadBatch: async (...args) => {
      loadCalls += 1;
      return loaderFrom(histories)(...args);
    },
    readRevision: async () => revisions[revisionReads++]!,
    dbConcurrency: 1,
  });

  const first = screens.scan({ timeframe: '1D', endTime: NOW });
  const second = screens.scan({ timeframe: '1D', endTime: NOW });
  const [firstResult, secondResult] = await Promise.all([first, second]);

  assert.strictEqual(firstResult, secondResult, 'both callers share the successful retry promise');
  assert.equal(firstResult.candleRevision, 2);
  assert.deepEqual(firstResult.values, [['AAPL', 0]]);
  assert.equal(loadCalls, 2, 'one database load is shared per revision attempt');
  assert.equal(
    revisionReads,
    8,
    'both callers retry while each attempt shares its start and final revision reads',
  );
});

test('an in-flight MACD scan ignores TTL age and starts its cache lifetime when it settles', async () => {
  const histories = new Map([['AAPL', neutralCandles(44, FRESH_DAILY_TIME)]]);
  const cacheMs = 100;
  let clock = NOW;
  let loadCalls = 0;
  let markLoadStarted!: () => void;
  let releaseLoad!: () => void;
  const loadStarted = new Promise<void>((resolve) => {
    markLoadStarted = resolve;
  });
  const loadReleased = new Promise<void>((resolve) => {
    releaseLoad = resolve;
  });
  const loadBatch: LoadBatch = async (...args) => {
    loadCalls += 1;
    if (loadCalls === 1) {
      markLoadStarted();
      await loadReleased;
    }
    return loaderFrom(histories)(...args);
  };
  const screens = createMacdDivergenceScreenApi(db, universeFor(['AAPL']), {
    now: () => clock,
    loadBatch,
    readRevision: async () => 1,
    cacheMs,
    dbConcurrency: 1,
  });

  const first = screens.scan({ timeframe: '1D', endTime: NOW });
  await loadStarted;
  clock += cacheMs + 1;
  const second = screens.scan({ timeframe: '1D', endTime: NOW });
  await new Promise<void>((resolve) => setImmediate(resolve));
  releaseLoad();
  const [firstResult, secondResult] = await Promise.all([first, second]);

  assert.strictEqual(firstResult, secondResult, 'the over-age in-flight promise remains shared');
  assert.equal(loadCalls, 1);

  const settledAt = clock;
  clock = settledAt + cacheMs - 1;
  const withinTtl = await screens.scan({ timeframe: '1D', endTime: NOW });
  assert.strictEqual(withinTtl, firstResult);
  assert.equal(loadCalls, 1, 'the settled result remains cached for the full configured TTL');

  clock = settledAt + cacheMs + 1;
  const afterTtl = await screens.scan({ timeframe: '1D', endTime: NOW });
  assert.notStrictEqual(afterTtl, firstResult);
  assert.equal(loadCalls, 2, 'a new scan starts only after the settlement-based TTL expires');
});

test('completed weekly and monthly periods reuse one stable full-universe screen', async () => {
  const weeklyTime = Date.UTC(2026, 7, 17);
  const weeklyCalls: Array<{ symbols: string[]; end: number; limit: number }> = [];
  const weeklyScreens = createMacdDivergenceScreenApi(db, universeFor(['AAPL']), {
    now: () => Date.UTC(2026, 7, 22, 12),
    loadBatch: loaderFrom(new Map([['AAPL', neutralCandles(44, weeklyTime, 7 * DAY_MS)]]), weeklyCalls),
    readRevision: async () => 1,
    dbConcurrency: 1,
  });

  const weeklyFirst = await weeklyScreens.scan({
    timeframe: '1W',
    endTime: Date.UTC(2026, 7, 21, 20, 16),
  });
  const weeklySecond = await weeklyScreens.scan({
    timeframe: '1W',
    endTime: Date.UTC(2026, 7, 22, 12),
  });

  assert.strictEqual(weeklySecond, weeklyFirst);
  assert.equal(weeklyCalls.length, 1, 'post-close requests in one settled week share one scan');
  assert.equal(weeklyCalls[0]!.end, Date.UTC(2026, 7, 21, 20));

  const monthlyTime = Date.UTC(2026, 7, 1);
  const monthlyCalls: Array<{ symbols: string[]; end: number; limit: number }> = [];
  const monthlyScreens = createMacdDivergenceScreenApi(db, universeFor(['AAPL']), {
    now: () => Date.UTC(2026, 7, 31, 22),
    loadBatch: loaderFrom(
      new Map([['AAPL', neutralCandles(44, monthlyTime, 31 * DAY_MS)]]),
      monthlyCalls,
    ),
    readRevision: async () => 1,
    dbConcurrency: 1,
  });

  const monthlyFirst = await monthlyScreens.scan({
    timeframe: '1M',
    endTime: Date.UTC(2026, 7, 31, 20, 16),
  });
  const monthlySecond = await monthlyScreens.scan({
    timeframe: '1M',
    endTime: Date.UTC(2026, 7, 31, 22),
  });

  assert.strictEqual(monthlySecond, monthlyFirst);
  assert.equal(monthlyCalls.length, 1, 'post-close requests in one settled month share one scan');
  assert.equal(monthlyCalls[0]!.end, Date.UTC(2026, 7, 31, 20));
});

test('a queued cold scan rechecks its revision before loading candle batches', async () => {
  const dailyHistories = new Map([['AAPL', neutralCandles(44, FRESH_DAILY_TIME)]]);
  const weeklyHistories = new Map([
    ['AAPL', neutralCandles(44, Date.UTC(2026, 7, 17), 7 * DAY_MS)],
  ]);
  let weeklyRevision = 1;
  let weeklyLoads = 0;
  let markDailyStarted!: () => void;
  let releaseDaily!: () => void;
  const dailyStarted = new Promise<void>((resolve) => {
    markDailyStarted = resolve;
  });
  const dailyReleased = new Promise<void>((resolve) => {
    releaseDaily = resolve;
  });
  const loadBatch: LoadBatch = async (database, venue, batch, interval, end, limit) => {
    if (interval === '1d') {
      markDailyStarted();
      await dailyReleased;
      return loaderFrom(dailyHistories)(database, venue, batch, interval, end, limit);
    }
    weeklyLoads += 1;
    return loaderFrom(weeklyHistories)(database, venue, batch, interval, end, limit);
  };
  const screens = createMacdDivergenceScreenApi(db, universeFor(['AAPL']), {
    now: () => NOW,
    loadBatch,
    readRevision: async (_database, _venue, interval) =>
      interval === '1w' ? weeklyRevision : 1,
    dbConcurrency: 1,
  });

  const daily = screens.scan({ timeframe: '1D', endTime: NOW });
  await dailyStarted;
  const weekly = screens.scan({ timeframe: '1W', endTime: NOW });
  await new Promise<void>((resolve) => setImmediate(resolve));
  weeklyRevision = 2;
  releaseDaily();

  await daily;
  const weeklyResult = await weekly;
  assert.equal(weeklyResult.candleRevision, 2);
  assert.equal(
    weeklyLoads,
    1,
    'the obsolete queued revision is rejected before a full-universe DB read begins',
  );
});

test('a failed DB batch is atomic, shared by waiters, and evicted before retry', async () => {
  const symbols = ['AAPL', 'MSFT', 'NVDA'];
  const histories = new Map(
    symbols.map((symbol) => [symbol, neutralCandles(44, FRESH_DAILY_TIME)] as const),
  );
  const calls = new Map<string, number>();
  let fail = true;
  let markFailureStarted!: () => void;
  let releaseFailure!: () => void;
  const failureStarted = new Promise<void>((resolve) => {
    markFailureStarted = resolve;
  });
  const failureReleased = new Promise<void>((resolve) => {
    releaseFailure = resolve;
  });
  const loadBatch: LoadBatch = async (_db, _venue, batch, _interval, end, limit) => {
    const symbol = batch[0]!;
    calls.set(symbol, (calls.get(symbol) ?? 0) + 1);
    if (symbol === 'MSFT' && fail) {
      markFailureStarted();
      await failureReleased;
      fail = false;
      throw new Error('synthetic batch failure');
    }
    return batch.map((value) => ({
      symbol: value,
      candles: [...(histories.get(value) ?? [])]
        .filter((candle) => candle.time <= end)
        .slice(-limit),
    }));
  };
  const screens = createMacdDivergenceScreenApi(db, universeFor(symbols), {
    now: () => NOW,
    loadBatch,
    readRevision: async () => 1,
    batchSize: 1,
    dbConcurrency: 1,
  });

  const first = screens.scan({ timeframe: '1D', endTime: NOW });
  const second = screens.scan({ timeframe: '1D', endTime: NOW });
  await failureStarted;
  releaseFailure();
  await Promise.all([
    assert.rejects(first, /synthetic batch failure/),
    assert.rejects(second, /synthetic batch failure/),
  ]);
  assert.deepEqual(Object.fromEntries(calls), { AAPL: 1, MSFT: 1 });

  const recovered = await screens.scan({ timeframe: '1D', endTime: NOW });
  assert.equal(recovered.coverage.evaluated, 3);
  assert.deepEqual(recovered.values, [
    ['AAPL', 0],
    ['MSFT', 0],
    ['NVDA', 0],
  ]);
  assert.deepEqual(Object.fromEntries(calls), { AAPL: 2, MSFT: 2, NVDA: 1 });

  await screens.scan({ timeframe: '1D', endTime: NOW });
  assert.deepEqual(
    Object.fromEntries(calls),
    { AAPL: 2, MSFT: 2, NVDA: 1 },
    'the successful replacement remains cached',
  );
});

test('a failed worker drains active DB reads before releasing the global cold-scan gate', async () => {
  const symbols = ['BLOCK1', 'BLOCK2', 'FAIL', 'LATE1', 'LATE2'];
  const dailyHistories = new Map(
    symbols.map((symbol) => [symbol, neutralCandles(44, FRESH_DAILY_TIME)] as const),
  );
  const weeklyTime = Date.UTC(2026, 7, 17);
  const weeklyHistories = new Map(
    symbols.map((symbol) => [symbol, neutralCandles(44, weeklyTime, 7 * DAY_MS)] as const),
  );
  const started: Array<{ interval: string; symbol: string }> = [];
  let blocked = 0;
  let markBlockersStarted!: () => void;
  let releaseBlockers!: () => void;
  let markFailureTriggered!: () => void;
  const blockersStarted = new Promise<void>((resolve) => {
    markBlockersStarted = resolve;
  });
  const blockersReleased = new Promise<void>((resolve) => {
    releaseBlockers = resolve;
  });
  const failureTriggered = new Promise<void>((resolve) => {
    markFailureTriggered = resolve;
  });
  const loadBatch: LoadBatch = async (database, venue, batch, interval, end, limit) => {
    const symbol = batch[0]!;
    started.push({ interval, symbol });
    if (interval === '1d') {
      if (symbol.startsWith('BLOCK')) {
        blocked += 1;
        if (blocked === 2) markBlockersStarted();
        await blockersReleased;
      } else if (symbol === 'FAIL') {
        await blockersStarted;
        markFailureTriggered();
        throw new Error('synthetic concurrent batch failure');
      }
      return loaderFrom(dailyHistories)(database, venue, batch, interval, end, limit);
    }
    return loaderFrom(weeklyHistories)(database, venue, batch, interval, end, limit);
  };
  const screens = createMacdDivergenceScreenApi(db, universeFor(symbols), {
    now: () => NOW,
    loadBatch,
    readRevision: async () => 1,
    batchSize: 1,
    dbConcurrency: 3,
  });

  let firstSettled = false;
  const first = screens.scan({ timeframe: '1D', endTime: NOW }).then(
    () => {
      firstSettled = true;
      throw new Error('expected the first scan to fail');
    },
    (error: unknown) => {
      firstSettled = true;
      return error;
    },
  );
  await failureTriggered;
  const second = screens.scan({ timeframe: '1W', endTime: NOW });
  await new Promise<void>((resolve) => setImmediate(resolve));

  assert.equal(firstSettled, false, 'the failed scan waits for already-active reads to settle');
  assert.deepEqual(started, [
    { interval: '1d', symbol: 'BLOCK1' },
    { interval: '1d', symbol: 'BLOCK2' },
    { interval: '1d', symbol: 'FAIL' },
  ]);

  releaseBlockers();
  const firstError = await first;
  assert.match(String(firstError), /synthetic concurrent batch failure/);
  const secondResult = await second;
  assert.equal(secondResult.coverage.evaluated, symbols.length);
  assert.equal(
    started.some(({ interval, symbol }) => interval === '1d' && symbol.startsWith('LATE')),
    false,
    'no new batches start after the first worker failure',
  );
});
