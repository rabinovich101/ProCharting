import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  claimFetchWindow,
  clearSeriesUnavailable,
  completeFetchWindowClaim,
  createDb,
  findRecentEmptyWindowCoveringEnd,
  getIngestionState,
  healthCheck,
  isFetchWindowClaimHeld,
  logFetchWindow,
  logIdleClientErrors,
  markHistoryStartVerified,
  releaseFetchWindowClaim,
  selectBestCoveredCandleTime,
  selectBounds,
  selectLatestCandles,
  selectLatestCandlesForSymbols,
  selectLatestCandlesInRange,
  selectLatestMacdScreenCandlesForSymbols,
  selectMarketCandleRevision,
  selectRangeCandles,
  upsertCandles,
  upsertCandlesDetailed,
  updateFirstTradeTime,
  updateIngestionState,
  wasWindowFetchedRecently,
  wasWindowFetchedRecentlyWithBars,
  type Db,
} from '../src/db.ts';
import type { Candle, CandleSourceProvider, SourcedCandle } from '../src/types.ts';

const sourceRankFromUpsertSql = (
  sql: string,
  side: 'excluded' | 'existing',
  provider: CandleSourceProvider,
): number => {
  const block =
    side === 'excluded'
      ? /case excluded\.source_provider([\s\S]*?)end\s*>=/.exec(sql)?.[1]
      : />=\s*case existing\.source_provider([\s\S]*?)end/.exec(sql)?.[1];
  assert.ok(block, `missing ${side} source-provider priority case`);
  const ranks = new Map(
    Array.from(block.matchAll(/when '([^']+)' then (-?\d+)/g), (match) => [
      match[1]!,
      Number(match[2]),
    ]),
  );
  const rank = ranks.get(provider);
  assert.notEqual(rank, undefined, `missing ${provider} rank in ${side} priority case`);
  return rank!;
};

const upsertSqlAllowsSourceReplacement = (
  sql: string,
  incoming: CandleSourceProvider,
  stored: CandleSourceProvider,
): boolean => {
  assert.match(
    sql,
    /where\s+case excluded\.source_provider[\s\S]*?end\s*>=\s*case existing\.source_provider/,
  );
  return (
    sourceRankFromUpsertSql(sql, 'excluded', incoming) >=
    sourceRankFromUpsertSql(sql, 'existing', stored)
  );
};

// pg-pool's idleListener discards a client that fails while idle, then calls
// `pool.emit('error', error, client)`. With no listener Node throws and the process exits.
test('an idle client error on the market-data pool is logged instead of thrown', async (t) => {
  const logged = t.mock.method(console, 'error', () => {});
  const db = createDb('postgresql://localhost/unused', 1);
  logIdleClientErrors(db);
  try {
    const client = {};
    const error = Object.assign(new Error('terminating connection due to administrator command'), {
      code: '57P01',
      client,
    });
    assert.doesNotThrow(() => db.emit('error', error, client));
    assert.doesNotThrow(() => db.emit('error', new Error('Connection terminated unexpectedly'), client));
  } finally {
    await db.end();
  }
  assert.deepEqual(
    logged.mock.calls.map((call) => call.arguments),
    [
      [
        '[market-data] idle database client failed:',
        '57P01',
        'terminating connection due to administrator command',
      ],
      ['[market-data] idle database client failed:', 'Error', 'Connection terminated unexpectedly'],
    ],
  );
});

test('bounded range reads select the newest limit oldest-first without restricting durable reads', async () => {
  const stored = Array.from({ length: 5_001 }, (_, index) => ({
    time: index + 1,
    open: index + 1,
    high: index + 3,
    low: index,
    close: index + 2,
    volume: (index + 1) * 10,
  }));
  const calls: Array<{ text: string; values: unknown[] }> = [];
  const db = {
    query: async (text: string, values: unknown[]) => {
      calls.push({ text, values });
      const start = Number(values[3]);
      const end = Number(values[4]);
      const inRange = stored.filter((candle) => candle.time >= start && candle.time <= end);
      const rows = text.includes('limit $6')
        ? inRange
            .sort((left, right) => right.time - left.time)
            .slice(0, Number(values[5]))
            .sort((left, right) => left.time - right.time)
        : inRange.sort((left, right) => left.time - right.time);
      return { rowCount: rows.length, rows };
    },
  } as unknown as Db;

  const bounded = await selectLatestCandlesInRange(db, 'stocks', 'AAPL', '1h', 1, 5_001, 5_000);
  assert.equal(bounded.length, 5_000);
  assert.equal(bounded[0]!.time, 2);
  assert.equal(bounded.at(-1)!.time, 5_001);
  assert.deepEqual(calls[0]!.values, ['stocks', 'AAPL', '1h', 1, 5_001, 5_000]);
  assert.match(
    calls[0]!.text,
    /from \([\s\S]*order by candle\.time desc[\s\S]*limit \$6[\s\S]*\) as latest[\s\S]*order by time asc/,
  );
  assert.match(calls[0]!.text, /candle\.source_provider in \('yahoo', 'legacy'\)/);
  assert.match(calls[0]!.text, /reference\.source_provider in \('yahoo', 'legacy'\)/);

  const durable = await selectRangeCandles(db, 'stocks', 'AAPL', '1h', 1, 5_001);
  assert.equal(durable.length, 5_001);
  assert.equal(durable[0]!.time, 1);
  assert.equal(durable.at(-1)!.time, 5_001);
  assert.doesNotMatch(calls[1]!.text, /limit \$\d/);
});

test('every persisted intraday candle selector filters Yahoo artifacts before pagination', async () => {
  const calls: string[] = [];
  const db = {
    query: async (text: string) => {
      calls.push(text);
      if (/count\(\*\)::int as count, min\(candle\.time\)/.test(text)) {
        return { rowCount: 1, rows: [{ count: 0, min_time: null, max_time: null }] };
      }
      return { rowCount: 0, rows: [] };
    },
  } as unknown as Db;

  await selectLatestCandles(db, 'stocks', 'SKHY', '30m', 100, 10);
  await selectLatestCandlesInRange(db, 'stocks', 'SKHY', '30m', 1, 100, 10);
  await selectRangeCandles(db, 'stocks', 'SKHY', '30m', 1, 100);
  await selectBounds(db, 'stocks', 'SKHY', '30m', 1, 100);
  await selectBestCoveredCandleTime(db, 'stocks', ['SKHY'], '30m', 100);
  await selectLatestMacdScreenCandlesForSymbols(db, 'stocks', ['SKHY'], '30m', 100, 10);
  await selectLatestCandlesForSymbols(db, 'stocks', ['SKHY'], '30m', 100, 10);

  assert.equal(calls.length, 7);
  for (const text of calls) {
    assert.match(text, /candle\.source_provider in \('yahoo', 'legacy'\)/);
    assert.match(text, /reference\.source_provider in \('yahoo', 'legacy'\)/);
    assert.match(text, /and not exists \(/);
    assert.match(text, /mod\(reference\.time, 1800000\) =\s*mod\(candle\.time, 1800000\)/);
    assert.doesNotMatch(text, /from public\.market_candles as sibling/);
    const pageLimit = Math.max(text.lastIndexOf('limit $5'), text.lastIndexOf('limit $6'));
    if (pageLimit !== -1) {
      assert.ok(
        text.indexOf("candle.source_provider in ('yahoo', 'legacy')") < pageLimit,
        'the provider-qualified artifact predicate must run before the page limit',
      );
    }
  }

  calls.length = 0;
  await selectLatestCandles(db, 'stocks', 'SKHY', '1d', 100, 10);
  assert.doesNotMatch(calls[0]!, /source_provider/);
});

test('MACD revision reads use the venue/interval watermark and fail closed to zero', async () => {
  const calls: Array<{ text: string; values: unknown[] }> = [];
  const revisions: Array<{ revision?: unknown }> = [{ revision: 42 }, { revision: 4.5 }];
  const db = {
    query: async (text: string, values: unknown[]) => {
      calls.push({ text, values });
      return { rowCount: 1, rows: [revisions.shift()] };
    },
  } as unknown as Db;

  assert.equal(await selectMarketCandleRevision(db, 'stocks', '1d'), 42);
  assert.equal(await selectMarketCandleRevision(db, 'stocks', '1d'), 0);
  assert.match(calls[0]!.text, /from public\.market_candle_revisions/);
  assert.deepEqual(calls[0]!.values, ['stocks', '1d']);
});

test('MACD batch reads project only HLC tails and preserve requested symbols with missing history', async () => {
  const calls: Array<{ text: string; values: unknown[] }> = [];
  const db = {
    query: async (text: string, values: unknown[]) => {
      calls.push({ text, values });
      return {
        rowCount: 3,
        rows: [
          { symbol: 'AAPL', time: 100, high: 12, low: 9, close: 11 },
          { symbol: 'AAPL', time: 200, high: 13, low: 10, close: 12 },
          { symbol: 'MSFT', time: 200, high: 22, low: 19, close: 21 },
        ],
      };
    },
  } as unknown as Db;

  const result = await selectLatestMacdScreenCandlesForSymbols(
    db,
    'stocks',
    ['AAPL', 'MISSING', 'MSFT'],
    '1d',
    500,
    250,
  );

  assert.deepEqual(result, [
    {
      symbol: 'AAPL',
      candles: [
        { time: 100, high: 12, low: 9, close: 11 },
        { time: 200, high: 13, low: 10, close: 12 },
      ],
    },
    { symbol: 'MISSING', candles: [] },
    { symbol: 'MSFT', candles: [{ time: 200, high: 22, low: 19, close: 21 }] },
  ]);
  assert.deepEqual(calls[0]!.values, ['stocks', ['AAPL', 'MISSING', 'MSFT'], '1d', 500, 250]);
  assert.match(calls[0]!.text, /select candle\.time, candle\.high, candle\.low, candle\.close/);
  assert.doesNotMatch(calls[0]!.text, /\bcandle\.(?:open|volume)\b/);
});

test('candle upserts reject invalid rows and keep whole-row source arrays aligned', async () => {
  const calls: Array<{ text: string; values: unknown[] }> = [];
  const db = {
    query: async (text: string, values: unknown[]) => {
      calls.push({ text, values });
      return { rowCount: 1, rows: [] };
    },
  } as unknown as Db;
  const candles: SourcedCandle[] = [
    {
      time: 1_700_000_000_000,
      open: 100,
      high: 102,
      low: 99,
      close: 101,
      volume: 0,
      sourceProvider: 'external',
    },
    {
      time: 1_700_086_400_000,
      open: 200,
      high: 205,
      low: 190,
      close: 204,
      volume: 22,
      sourceProvider: 'yahoo',
    },
    {
      time: 1_700_172_800_000,
      open: 300,
      high: 310,
      low: 295,
      close: 306,
      volume: 33,
      sourceProvider: 'alpaca_sip',
    },
  ];

  await assert.rejects(
    upsertCandles(db, 'stocks', 'AAPL', '1d', [candles[0]!, { ...candles[0]!, high: 100 }]),
    /Invalid candle.*high must be greater than or equal/,
  );
  assert.equal(calls.length, 0, 'the whole invalid batch is rejected before issuing SQL');

  assert.equal(await upsertCandles(db, 'stocks', 'AAPL', '1d', candles), 1);
  // The first call reads the stored days Yahoo's row is judged by.
  const [times, opens, highs, lows, closes, volumes, sourceProviders] = calls[1]!.values.slice(
    3,
  ) as Array<Array<number | CandleSourceProvider>>;
  assert.deepEqual(
    times!.map((time, index) => ({
      time,
      open: opens![index],
      high: highs![index],
      low: lows![index],
      close: closes![index],
      volume: volumes![index],
      sourceProvider: sourceProviders![index],
    })),
    candles,
  );
  assert.deepEqual(volumes, [0, 22, 33], 'zero volume remains a valid aligned value');
  assert.deepEqual(sourceProviders, ['external', 'yahoo', 'alpaca_sip']);
});

/** The stored series the writer reads (`days` beside a weekly one), and what it inserts. */
const storedLake = (rows: readonly Candle[], days?: readonly Candle[]) => {
  const written: Pick<Candle, 'time' | 'close'>[] = [];
  const query = async (text: string, values: unknown[] = []) => {
    if (text.includes('insert into public.market_candles')) {
      const [times, closes] = [values[3], values[7]] as number[][];
      written.push(...times!.map((time, index) => ({ time, close: closes![index]! })));
      return { rowCount: times!.length, rows: [] };
    }
    if (text.includes('select candle.time, candle.open')) {
      const [, , interval, start, end] = values as [string, string, string, number, number];
      const series = interval === '1d' ? (days ?? rows) : rows;
      return { rows: series.filter((row) => row.time >= start && row.time <= end), rowCount: 0 };
    }
    return { rows: [], rowCount: 0 };
  };
  const client = { query, on: () => {}, off: () => {}, release: () => undefined };
  return { db: { query, connect: async () => client } as unknown as Db, written };
};
const session = (date: string): number => Date.parse(`${date}T14:30:00Z`);
const day = (date: string, open: number, close: number): Candle => ({
  time: session(date),
  open,
  high: Math.max(open, close),
  low: Math.min(open, close),
  close,
  volume: 1_000,
});
const unprovenSip = (row: Candle): SourcedCandle => ({
  ...row,
  sourceProvider: 'alpaca_sip',
  isUnproven: true,
});
const scaled = (row: Candle, factor: number): Candle => ({
  ...row,
  open: row.open * factor,
  high: row.high * factor,
  low: row.low * factor,
  close: row.close * factor,
});
// HKIT: Alpaca serves it and Yahoo holds a single row, so no price of it is ever proven.
const QUIET_WEEK = [
  day('2026-12-14', 4.1, 4.0),
  day('2026-12-15', 4.05, 4.2),
  day('2026-12-16', 4.15, 4.1),
  day('2026-12-17', 4.2, 4.3),
];
const SPLIT_DAY = day('2026-12-18', 4.25, 4.2);
const NEXT_DAY = day('2026-12-21', 4.3, 4.4);

test('unproven prices replace stored ones a split left behind, and no others', async () => {
  const write = async (stored: readonly Candle[], incoming: readonly Candle[]) => {
    const { db, written } = storedLake(stored);
    const result = await upsertCandlesDetailed(
      db,
      'stocks',
      'HKIT',
      '1d',
      incoming.map(unprovenSip),
    );
    assert.equal(result.rejected, result.heldBackTimes?.size ?? 0);
    return {
      written: written.map(({ time }) => time),
      heldBack: [...(result.heldBackTimes ?? [])],
    };
  };
  const times = (rows: readonly Candle[]) => rows.map(({ time }) => time);
  const restated = [...QUIET_WEEK, SPLIT_DAY];
  const old = QUIET_WEEK.map((row) => scaled(row, 1 / 25));

  // A 1:25 split on 12-18. The stored days before it jump to its open, Alpaca's restated ones do not.
  assert.deepEqual(await write([...old, SPLIT_DAY], restated), {
    written: times(restated),
    heldBack: [],
  });
  // An older window of the walk: the stored rows above it were rewritten first.
  assert.deepEqual((await write([...old, SPLIT_DAY, NEXT_DAY], QUIET_WEEK)).heldBack, []);

  // Before the split day opens nothing shows whether the market follows Alpaca's restatement, nor
  // does the last day before it where the lake lacks that one: Alpaca restated it as well.
  assert.deepEqual(await write(old, QUIET_WEEK), { written: [], heldBack: times(QUIET_WEEK) });
  assert.deepEqual(await write(old, restated), { written: [], heldBack: times(restated) });
  // Another session follows on the new price, or a proven one does.
  assert.deepEqual((await write(old, [...restated, NEXT_DAY])).heldBack, []);
  const { db, written } = storedLake(old);
  await upsertCandlesDetailed(db, 'stocks', 'HR', '1d', [
    ...QUIET_WEEK.map(unprovenSip),
    { ...SPLIT_DAY, sourceProvider: 'yahoo' },
  ]);
  assert.equal(written.length, restated.length);
  // A split both providers applied, before any stored day followed: the proven days lead the way.
  const { db: early, written: moved } = storedLake(old);
  await upsertCandlesDetailed(early, 'stocks', 'COSM', '1d', [
    ...QUIET_WEEK.slice(0, 3).map(unprovenSip),
    { ...QUIET_WEEK[3]!, sourceProvider: 'alpaca_sip' },
  ]);
  assert.equal(moved.length, QUIET_WEEK.length);
  // Alpaca applies a split that did not happen: its rows jump, the stored ones do not.
  const falseSplit = [...old, scaled(SPLIT_DAY, 1 / 250)];
  const right = old.map((row) => scaled(row, 1 / 10));
  assert.deepEqual(await write([...right, falseSplit[4]!], falseSplit), {
    written: [SPLIT_DAY.time],
    heldBack: times(QUIET_WEEK),
  });
  // A correction of a row on its own basis is no move.
  const corrected = { ...right[0]!, volume: 1_001 };
  assert.deepEqual(
    (await write([...right, falseSplit[4]!], [corrected, ...falseSplit.slice(1)])).written,
    [corrected.time, SPLIT_DAY.time],
  );
  // Two sessions behind, a stock Yahoo has other prices for waits for the proof. One Yahoo could
  // not be asked about does not: it may be silent for days.
  for (const yahooClose of [SPLIT_DAY.close / 10, undefined]) {
    const { db: behind, written: behindRows } = storedLake(old);
    await upsertCandlesDetailed(behind, 'stocks', 'FGL', '1d', [
      ...QUIET_WEEK.map(unprovenSip),
      { ...unprovenSip(SPLIT_DAY), isDisputed: true, yahooClose },
      unprovenSip(NEXT_DAY),
    ]);
    assert.equal(behindRows.length, yahooClose ? 0 : restated.length + 1);
  }
  // The same where the lake lacks the last two sessions: the newer one is in today's prices.
  assert.deepEqual(await write(right.slice(0, 3), falseSplit), {
    written: [SPLIT_DAY.time],
    heldBack: times(QUIET_WEEK),
  });
});

test('stored days the batch leaves out still show what lies between its own', async () => {
  // The audit drops refused days whose stored price is right. The stock doubled over them, so
  // without them Alpaca's falsely doubled older days would seem to continue into the newest one.
  const older = QUIET_WEEK.slice(0, 3);
  const between = [day('2026-12-17', 4.2, 5.4), day('2026-12-18', 5.6, 8.1)];
  const newest = day('2026-12-21', 8.2, 8.3);
  const { db, written } = storedLake([...older, ...between, newest]);
  const result = await upsertCandlesDetailed(db, 'stocks', 'CBSH', '1d', [
    ...older.map((row) => unprovenSip(scaled(row, 2))),
    { ...newest, sourceProvider: 'alpaca_sip' },
  ]);
  assert.deepEqual(
    [...result.heldBackTimes!],
    older.map(({ time }) => time),
  );
  assert.deepEqual(
    written.map(({ time }) => time),
    [newest.time],
  );
});

test('an unproven price fills a gap only on the basis of the stored prices around it', async () => {
  const right = [...QUIET_WEEK, SPLIT_DAY];
  const falselySplit = [...QUIET_WEEK.map((row) => scaled(row, 10)), SPLIT_DAY];
  const fill = async (stored: readonly Candle[], incoming: readonly Candle[]) => {
    const { db, written } = storedLake(stored);
    await upsertCandlesDetailed(db, 'stocks', 'HKIT', '1d', incoming.map(unprovenSip));
    return written.map(({ time }) => time);
  };
  const withoutWednesday = right.filter((_, index) => index !== 2);
  assert.ok((await fill(withoutWednesday, right)).includes(QUIET_WEEK[2]!.time));
  assert.deepEqual(await fill(withoutWednesday, falselySplit), [SPLIT_DAY.time]);
  // An empty series has no basis yet. A new session enters with the stored days it agrees with.
  assert.equal((await fill([], falselySplit)).length, falselySplit.length);
  assert.ok((await fill(QUIET_WEEK, right)).includes(SPLIT_DAY.time));
});

test("an unproven week follows the lake's own days, and without any its stored bar", async () => {
  const monday = Date.parse('2026-12-14T05:00:00Z');
  const week: Candle = { time: monday, open: 4.1, high: 4.4, low: 3.9, close: 4.2, volume: 5_000 };
  const days = [...QUIET_WEEK, SPLIT_DAY];
  const heldBack = async (stored: readonly Candle[], lakeDays: readonly Candle[]) => {
    const { db } = storedLake(stored, lakeDays);
    const result = await upsertCandlesDetailed(db, 'stocks', 'HR', '1w', [unprovenSip(week)]);
    return result.heldBackTimes?.has(monday) ?? false;
  };
  const old = scaled(week, 1 / 20);
  // The walk moved the days to a split's new prices: the week moves with them.
  assert.equal(await heldBack([old], days), false);
  // The days stayed: so does the week, whatever key its stored row has.
  const oldDays = days.map((row) => scaled(row, 1 / 20));
  assert.equal(await heldBack([{ ...old, time: monday + 86_400_000 }], oldDays), true);
  // Opening ten times too high is another basis, though the close agrees (FGL's November 2026).
  assert.equal(await heldBack([week], [scaled(days[0]!, 1 / 10), ...days.slice(1)]), true);

  assert.equal(await heldBack([old], []), true);
  assert.equal(await heldBack([week], []), false);
  assert.equal(await heldBack([], []), false);
});

test('a week Yahoo contradicts SIP on is judged by the stored weeks, not by the days', async () => {
  const mondays = [
    '2026-11-16',
    '2026-11-23',
    '2026-11-30',
    '2026-12-07',
    '2026-12-14',
    '2026-12-21',
  ];
  const weeks = mondays.map((date, index): Candle => {
    const open = 30 + index;
    return {
      time: Date.parse(`${date}T05:00:00Z`),
      open,
      high: open + 1,
      low: open - 1,
      close: open + 0.5,
      volume: 5_000,
    };
  });
  const contested = (row: Candle): SourcedCandle => ({ ...unprovenSip(row), isDisputed: true });
  const newest = { ...weeks[5]!, sourceProvider: 'yahoo' as const };
  const write = async (stored: readonly Candle[], sipWeeks: readonly Candle[]) => {
    // The lake's days are SIP's, on SIP's price.
    const lakeDays = sipWeeks.map((row) => ({ ...row, time: row.time + 9.5 * 3_600_000 }));
    const { db, written } = storedLake(stored, lakeDays);
    await upsertCandlesDetailed(db, 'stocks', 'FIEE', '1w', [...sipWeeks.map(contested), newest]);
    return written.map(({ time }) => time);
  };
  const older = weeks.slice(0, 5);
  // FIEE: SIP's older prices are another instrument's. Right weeks stay beside them.
  const another = older.map((row, index) => scaled(row, 4 + index));
  assert.deepEqual(await write(weeks, another), [newest.time]);
  // CBSH: a later split has moved the newest week, and SIP continues into it. The stored ones do not.
  const behind = [...older.map((row) => scaled(row, 10)), weeks[5]!];
  assert.deepEqual(
    await write(behind, older),
    weeks.map(({ time }) => time),
  );
  // VRME: SIP's older weeks are a tenth of the right stored ones, and the newest bar opens there and
  // closes on the right price. Its open would make them look like the ones that go on.
  const straddling = { ...weeks[5]!, open: 3.45, low: 3.4 };
  const { db, written } = storedLake([...older, straddling], []);
  await upsertCandlesDetailed(db, 'stocks', 'VRME', '1w', [
    ...older.map((row) => contested(scaled(row, 1 / 10))),
    { ...straddling, sourceProvider: 'yahoo' },
  ]);
  assert.deepEqual(
    written.map(({ time }) => time),
    [newest.time],
  );
  // The same week under another key: a thin symbol's can sit at its first trade.
  const keyed = weeks.map((row) => ({ ...row, time: row.time + 86_400_000 }));
  assert.deepEqual(await write(keyed, another), [newest.time]);
});

test('a spin-off only Alpaca applied never lowers a stored price Yahoo contradicts it on (SKYD)', async () => {
  // SKYD fell from 9.27 to 7.6 on 2026-10-14. Alpaca lowered the days before by 0.7627, so its own
  // prices run on smoothly, and the stored ones are the ones that jump.
  const right = [
    day('2026-10-07', 9.05, 9.02),
    day('2026-10-08', 9.06, 9.28),
    day('2026-10-09', 9.35, 9.16),
    day('2026-10-12', 9.13, 9.16),
    day('2026-10-13', 9.15, 9.27),
  ];
  const after = [day('2026-10-14', 7.6, 7.06), day('2026-10-15', 7.06, 7.26)];
  const contested = (row: Candle): SourcedCandle => ({
    ...unprovenSip(scaled(row, 0.762685)),
    isDisputed: true,
  });
  const proven = after.map((row): SourcedCandle => ({ ...row, sourceProvider: 'alpaca_sip' }));
  const write = async (stored: readonly Candle[], incoming: readonly SourcedCandle[]) => {
    const { db, written } = storedLake(stored);
    await upsertCandlesDetailed(db, 'stocks', 'SKYD', '1d', incoming);
    return written.map(({ time }) => time);
  };
  const times = (rows: readonly Candle[]) => rows.map(({ time }) => time);
  const lake = [...right, ...after];
  assert.deepEqual(await write(lake, [...right.map(contested), ...proven]), times(after));
  // A window that ends before the fall, and one that starts a session before it.
  assert.deepEqual(await write(lake, right.map(contested)), []);
  assert.deepEqual(await write(lake, [contested(right[4]!), ...proven]), times(after));
  // The last day before the fall can be one the lake lacks, on the night of the fall and later.
  const withoutTuesday = lake.filter((row) => row !== right[4]);
  const night = [...right.map(contested), proven[0]!];
  assert.deepEqual(await write(withoutTuesday.slice(0, 4), night), [after[0]!.time]);
  assert.deepEqual(await write(right, night.slice(4)), [after[0]!.time]);
  assert.deepEqual(await write(withoutTuesday, [...right.map(contested), ...proven]), times(after));
  // A day the lake lacks, and one Yahoo has no row for, stay out with the others.
  const withoutMonday = lake.filter((row) => row !== right[3]);
  const batch = [
    ...right.map((row, index) =>
      index === 2 ? unprovenSip(scaled(row, 0.762685)) : contested(row),
    ),
    ...proven,
  ];
  assert.deepEqual(await write(withoutMonday, batch), times(after));
  // Yahoo leaves the stored price as well: a later 5:4 split both applied moves the contested days.
  const splitDays = [...right.map(contested), ...proven].map(
    (row): SourcedCandle => ({
      ...row,
      ...scaled(row, 0.8),
      ...(row.isDisputed ? { yahooClose: (row.close / 0.762685) * 0.8 } : {}),
    }),
  );
  const splitDay: SourcedCandle = { ...day('2026-10-16', 5.7, 5.6), sourceProvider: 'alpaca_sip' };
  assert.equal((await write([...lake, splitDay], [...splitDays, splitDay])).length, 8);
  const unmoved = right.map((row) => ({ ...contested(row), yahooClose: row.close }));
  assert.deepEqual(await write(lake, [...unmoved, ...proven]), times(after));
  // The newest stored session can be Yahoo's running one, and the stock falls into the close.
  const settled = { ...unprovenSip(scaled(after[1]!, 0.8)), isDisputed: true as const };
  assert.deepEqual(await write(lake, [unprovenSip(after[0]!), settled]), times(after));
  // A later 1:5 split both providers applied moves the days before it, contested or not.
  const split = [...after.map((row) => scaled(row, 5)), day('2026-10-16', 35.7, 34.55)];
  assert.equal(
    (
      await write(
        [...lake, split[2]!],
        [
          ...right.map((row) => contested(scaled(row, 5))),
          ...split.map((row): SourcedCandle => ({ ...row, sourceProvider: 'alpaca_sip' })),
        ],
      )
    ).length,
    right.length + split.length,
  );
  // Yahoo cuts the stock's history after the fall and contradicts nothing any more: Alpaca's word
  // is still the only one.
  const alone = right.map((row) => unprovenSip(scaled(row, 0.762685)));
  assert.deepEqual(await write(lake, [...alone, ...proven]), times(after));
  // It is the only one there is on a warrant, of which Yahoo has the last quote at most. A page
  // from the middle of the series does not show which of the two it is.
  const later = [day('2026-10-16', 7.14, 6.91), day('2026-10-19', 6.89, 6.8)];
  for (const newest of [proven[1]!, unprovenSip(after[1]!)]) {
    const batch = [...alone, unprovenSip(after[0]!), newest];
    assert.equal((await write(lake, batch)).length, lake.length);
    assert.deepEqual(await write([...lake, ...later], batch), times(after));
    // Days without a trade follow its last one.
    const still = later.map((row) => ({ ...row, high: 7, low: 7, open: 7, close: 7, volume: 0 }));
    const quiet = await write([...lake, ...still], [...batch, ...still.map(unprovenSip)]);
    assert.equal(quiet.length, lake.length + still.length);
  }
  // A spin-off both applied to the days Yahoo still has moves the older ones too, in this window of
  // the walk and in the next.
  const witnessed = right.map((row, index): SourcedCandle => {
    const sip = scaled(row, 0.85);
    return index < 3 ? unprovenSip(sip) : { ...sip, sourceProvider: 'alpaca_sip' };
  });
  const newest: SourcedCandle = { ...day('2026-10-14', 7.95, 7.9), sourceProvider: 'alpaca_sip' };
  assert.equal((await write([...right, newest], [...witnessed, newest])).length, 6);
  const newer = right.slice(3).map((row) => scaled(row, 0.85));
  assert.equal(
    (
      await write(
        [...right.slice(0, 3), ...newer],
        right.slice(0, 3).map((row) => unprovenSip(scaled(row, 0.85))),
      )
    ).length,
    3,
  );
});

test("Yahoo's days from before SIP's stay as stored where only the new ones would jump (BFLR)", async () => {
  // Yahoo multiplied BFLR's prices by 100 for a split of 2026-12-18 that did not happen. SIP starts
  // on 2021-12-28.
  const yahoo = (row: Candle): SourcedCandle => ({ ...row, sourceProvider: 'yahoo' });
  const sip = (row: Candle): SourcedCandle => ({ ...row, sourceProvider: 'alpaca_sip' });
  const older = [
    day('2021-12-21', 6.48, 6.6),
    day('2021-12-22', 6.6, 6.5),
    day('2021-12-23', 6.54, 6.71),
    day('2021-12-27', 6.97, 8.1),
  ];
  const newer = [day('2021-12-28', 8.8, 8), day('2021-12-29', 8, 7.8), day('2021-12-30', 7.8, 7.1)];
  const write = async (stored: readonly SourcedCandle[], incoming: readonly SourcedCandle[]) => {
    const { db, written } = storedLake(stored);
    const { rejected, heldBackTimes } = await upsertCandlesDetailed(
      db,
      'stocks',
      'BFLR',
      '1d',
      incoming,
    );
    assert.equal(rejected, heldBackTimes?.size ?? 0);
    return written.map(({ time }) => time);
  };
  const times = (rows: readonly Candle[]) => rows.map(({ time }) => time);
  const lake = [...older.map(yahoo), ...newer.map(sip)];
  const restated = older.map((row) => yahoo(scaled(row, 100)));
  // An older window of the walk, and one that reaches SIP's first days.
  assert.deepEqual(await write(lake, restated), []);
  assert.deepEqual(await write(lake, [...restated, ...newer.map(sip)]), times(newer));
  // One that starts a day or two before them has as much to go by.
  for (const start of [-1, -2]) {
    const batch = [...restated.slice(start), ...newer.map(sip)];
    assert.deepEqual(await write(lake, batch), times(newer));
  }
  // Nor is a day the lake lacks filled on the new price.
  assert.deepEqual(await write(lake.slice(1), restated), []);
  // A real split has moved the newer days first: the older ones follow, by any factor.
  for (const factor of [100, 0.85]) {
    const moved = newer.map((row) => sip(scaled(row, factor)));
    const batch = older.map((row) => yahoo(scaled(row, factor)));
    const behind = [...older.map(yahoo), ...moved];
    assert.deepEqual(await write(behind, batch), times(older));
    assert.deepEqual(await write(behind, batch.slice(-1)), times(older.slice(-1)));
  }
  // On the evening of the split its own day shows which older prices the market went on from.
  assert.deepEqual(await write(older.map(yahoo), [...restated, yahoo(newer[0]!)]), [
    newer[0]!.time,
  ]);
  const followed = [...restated, yahoo(scaled(newer[0]!, 100))];
  assert.deepEqual(await write(older.map(yahoo), followed), times(followed));
  // A stored day that Yahoo has dropped since keeps its old price beside a real one (ACCH).
  const dropped = yahoo(day('2021-12-24', 6.7, 6.9));
  const beside = [
    ...lake.slice(0, 3),
    dropped,
    lake[3]!,
    ...newer.map((row) => sip(scaled(row, 100))),
  ];
  assert.deepEqual(await write(beside, restated), times(older));
  // Below a split's factor the step proves nothing, clear as it is here.
  const spinOff = older.map((row) => yahoo(scaled(row, 0.85)));
  assert.deepEqual(await write(lake, spinOff), times(older));
  // Yahoo withdraws the split: its right prices replace the stored wrong ones.
  assert.deepEqual(await write([...restated, ...newer.map(sip)], older.map(yahoo)), times(older));
  // Nothing newer is stored: Yahoo's word stands, as it does for a stock's first days in the lake.
  assert.deepEqual(await write(older.map(yahoo), restated), times(older));
  assert.deepEqual(await write([], restated), times(older));
  // Yahoo's rows would not replace SIP's stored ones, so beside those they are the ones that jump.
  assert.deepEqual(
    await write(lake, [...restated, ...newer.map((row) => yahoo(scaled(row, 100)))]),
    times(newer),
  );
  // A day missing next to SIP's first one hides neither a false step nor a real one.
  const withoutLast = lake.filter((row) => row.time !== older[3]!.time);
  const longer = [day('2021-12-20', 6.4, 6.45), ...older];
  const longLake = [yahoo(longer[0]!), ...withoutLast];
  assert.deepEqual(
    await write(
      longLake,
      longer.map((row) => yahoo(scaled(row, 100))),
    ),
    [],
  );
  assert.deepEqual(
    await write(
      [...longer.slice(0, 4).map((row) => yahoo(scaled(row, 100))), ...newer.map(sip)],
      longer.map(yahoo),
    ),
    times(longer),
  );
});

test('a week or month a fall splits keeps both ends on the stored price (SKYD)', async () => {
  // SIP's bar of the week of the fall opens on its lowered price and closes on the real one.
  const mondays = ['2026-09-21', '2026-09-28', '2026-10-05', '2026-10-12', '2026-10-19'];
  const bars: [open: number, close: number][] = [
    [9.4, 9.6],
    [9.6, 9.35],
    [9.3, 9.16],
    [9.13, 6.91],
    [6.89, 6.7],
  ];
  const weeks = mondays.map((date, index): Candle => {
    const [open, close] = bars[index]!;
    const time = Date.parse(`${date}T04:00:00Z`);
    return { time, open, high: open + 0.3, low: close - 0.3, close, volume: 5_000 };
  });
  const lowered = weeks.map((row, index): SourcedCandle => {
    if (index === 4) return { ...row, sourceProvider: 'alpaca_sip' };
    const built = scaled(row, 0.762685);
    return {
      ...unprovenSip(index === 3 ? { ...built, close: row.close, low: row.low } : built),
      isDisputed: true,
    };
  });
  const write = async (stored: readonly Candle[], incoming: readonly SourcedCandle[]) => {
    const { db, written } = storedLake(stored, []);
    await upsertCandlesDetailed(db, 'stocks', 'SKYD', '1w', incoming);
    return written.map(({ time }) => time);
  };
  const newest = [weeks[4]!.time];
  assert.deepEqual(await write(weeks, lowered), newest);
  // The tail audit's window can start with that week.
  assert.deepEqual(await write(weeks, lowered.slice(3)), newest);
  // A split inside a week moves the older weeks and with them its open (VRME).
  const old = weeks.map((row, index) =>
    index < 3 ? scaled(row, 1 / 10) : index === 3 ? { ...row, open: 0.913, low: 0.9 } : row,
  );
  const split = weeks.map(
    (row, index): SourcedCandle =>
      index === 4 ? lowered[4]! : { ...unprovenSip(row), isDisputed: true },
  );
  assert.equal((await write(old, split)).length, weeks.length);
});

test("Yahoo's weeks and months stay as stored where only the new ones would jump (BFLR)", async () => {
  const bar = (date: string, open: number, close: number): Candle => ({
    ...day(date, open, close),
    time: Date.parse(`${date}T05:00:00Z`),
  });
  const yahoo = (row: Candle): SourcedCandle => ({ ...row, sourceProvider: 'yahoo' });
  const sip = (row: Candle): SourcedCandle => ({ ...row, sourceProvider: 'alpaca_sip' });
  const older = [
    bar('2021-12-06', 6.2, 6.3),
    bar('2021-12-13', 6.1, 6.4),
    bar('2021-12-20', 6.4, 6.71),
    bar('2021-12-27', 6.97, 7.1),
  ];
  const newer = [bar('2022-01-03', 7.1, 6.5), bar('2022-01-10', 6.5, 6.2)];
  const write = async (
    interval: '1w' | '1M',
    stored: readonly SourcedCandle[],
    incoming: readonly SourcedCandle[],
  ) => {
    // No day is asked: BURUD's stayed behind when Yahoo moved its months alone.
    const { db, written } = storedLake(stored, []);
    await upsertCandlesDetailed(db, 'stocks', 'BFLR', interval, incoming);
    return written.map(({ time }) => time);
  };
  const times = (rows: readonly Candle[]) => rows.map(({ time }) => time);
  const contested = (row: Candle): SourcedCandle => ({ ...unprovenSip(row), isDisputed: true });
  const lake = [...older.map(yahoo), ...newer.map(sip)];
  const restated = older.map((row) => yahoo(scaled(row, 100)));
  assert.deepEqual(await write('1w', lake, [...restated, ...newer.map(contested)]), times(newer));
  assert.deepEqual(await write('1w', lake, restated), []);
  // After a real split the newer weeks have moved, in the lake or with this batch.
  const moved = newer.map((row) => sip(scaled(row, 100)));
  assert.deepEqual(await write('1w', lake, [...restated, ...moved]), times([...older, ...newer]));
  assert.deepEqual(await write('1w', [...older.map(yahoo), ...moved], restated), times(older));
  // The stored weeks are the wrong ones.
  assert.deepEqual(
    await write('1w', [...restated, ...newer.map(sip)], older.map(yahoo)),
    times(older),
  );

  // The month the invented split falls in opens a hundred times higher, wherever it closes by now.
  const [november, december] = [
    bar('2026-11-01', 0.0166, 0.0148),
    bar('2026-12-01', 0.0163, 0.004),
  ];
  const months = [sip(november), yahoo(december)];
  for (const close of [0.004, 0.0035, 0.009]) {
    const invented = yahoo({ ...december, open: 1.6, high: 1.9, close });
    assert.deepEqual(await write('1M', months, [contested(november), invented]), [november.time]);
    assert.deepEqual(await write('1M', months, [invented]), []);
  }
  // On the day of a real one both months move at once, whether Alpaca has the stock or not.
  const split = [november, december].map((row) => scaled(row, 100));
  for (const provider of ['alpaca_sip', 'yahoo'] as const) {
    const stored = [{ ...november, sourceProvider: provider }, yahoo(december)];
    const batch = [{ ...split[0]!, sourceProvider: provider }, yahoo(split[1]!)];
    assert.equal((await write('1M', stored, batch)).length, 2);
  }
  // A running month follows the market by any amount.
  const running = yahoo({ ...december, close: 0.02, high: 0.02 });
  assert.deepEqual(await write('1M', months, [running]), [december.time]);
});

test('unproven weeks read only the days behind them', async () => {
  const reads: unknown[][] = [];
  const query = async (text: string, values: unknown[] = []) => {
    if (text.includes('select candle.time, candle.open')) reads.push(values.slice(2));
    return { rows: [], rowCount: 0 };
  };
  const client = { query, on: () => {}, off: () => {}, release: () => undefined };
  const db = { query, connect: async () => client } as unknown as Db;
  const week = (date: string): Candle => ({
    ...day(date, 30, 31),
    time: Date.parse(`${date}T05:00:00Z`),
  });
  const proven = { ...week('1980-03-17'), sourceProvider: 'yahoo' as const };
  const write = (candles: SourcedCandle[]) =>
    upsertCandlesDetailed(db, 'stocks', 'HR', '1w', [proven, ...candles]);
  // The bars from a month before the batch on, for the one its first bar follows.
  const from1980 = ['1w', Date.parse('1980-02-15T00:00:00Z'), Date.parse('2027-01-14T05:00:00Z')];
  await write([unprovenSip(week('2026-12-07')), unprovenSip(week('2026-12-14'))]);
  assert.deepEqual(reads.splice(0), [
    from1980,
    ['1d', Date.parse('2026-12-07T00:00:00Z'), Date.parse('2027-01-14T05:00:00Z')],
  ]);
  await write([{ ...unprovenSip(week('2026-12-14')), isDisputed: true }]);
  assert.deepEqual(reads, [from1980]);
});

test('candle conflict SQL permits revisions and promotions but rejects SIP downgrades', async () => {
  let sql = '';
  const db = {
    query: async (text: string) => {
      sql = text;
      return { rowCount: 1, rows: [] };
    },
  } as unknown as Db;
  const candle: SourcedCandle = {
    time: 1_700_000_000_000,
    open: 100,
    high: 102,
    low: 99,
    close: 101,
    volume: 10,
    sourceProvider: 'yahoo',
  };

  await upsertCandles(db, 'stocks', 'AAPL', '1d', [candle]);

  assert.match(sql, /insert into public\.market_candles[\s\S]*source_provider/);
  assert.match(sql, /source_provider = excluded\.source_provider/);
  assert.match(
    sql,
    /row\([\s\S]*existing\.open[\s\S]*existing\.source_provider[\s\S]*\) is distinct from row\([\s\S]*excluded\.open[\s\S]*excluded\.source_provider/,
    'byte-identical refreshes must not execute UPDATE and invalidate scanner caches',
  );
  assert.equal(upsertSqlAllowsSourceReplacement(sql, 'yahoo', 'alpaca_sip'), false);
  assert.equal(upsertSqlAllowsSourceReplacement(sql, 'external', 'alpaca_sip'), false);
  assert.equal(upsertSqlAllowsSourceReplacement(sql, 'alpaca_sip', 'yahoo'), true);
  assert.equal(upsertSqlAllowsSourceReplacement(sql, 'yahoo', 'yahoo'), true);
  assert.equal(upsertSqlAllowsSourceReplacement(sql, 'alpaca_sip', 'alpaca_sip'), true);
});

test('weekly key movement is serialized and committed as one transaction', async () => {
  const calls: Array<{ text: string; values?: unknown[] }> = [];
  let releasedWith: Error | boolean | undefined;
  const client = {
    query: async (text: string, values?: unknown[]) => {
      calls.push({ text, values });
      return { rowCount: text.includes('insert into public.market_candles') ? 1 : 0, rows: [] };
    },
    on: () => {},
    off: () => {},
    release: (error?: Error | boolean) => {
      releasedWith = error;
    },
  };
  const db = {
    connect: async () => client,
    query: async () => {
      throw new Error('weekly writes must use the checked-out transaction client');
    },
  } as unknown as Db;
  const candle: SourcedCandle = {
    time: Date.parse('2026-08-24T04:00:00Z'),
    open: 100,
    high: 105,
    low: 99,
    close: 104,
    volume: 1_000,
    sourceProvider: 'yahoo',
  };

  assert.equal(await upsertCandles(db, 'stocks', 'APP', '1w', [candle]), 1);
  assert.deepEqual(
    calls.map(({ text }) => text.trim().split(/\s+/, 1)[0]!.toLowerCase()),
    ['begin', 'select', 'select', 'select', 'delete', 'with', 'insert', 'commit'],
  );
  assert.match(calls[1]!.text, /pg_advisory_xact_lock/);
  assert.match(calls[2]!.text, /select candle\.time, candle\.open/, 'the stored bars');
  assert.match(calls[3]!.text, /with ordinality/);
  assert.match(calls[3]!.text, /incoming\.source_provider = 'yahoo'/);
  assert.match(calls[3]!.text, /incoming\.t > stored\.time/);
  // Only the key move is rejected. A forming period's fields are merged by the
  // upsert instead, because rejecting the whole candle on one regressive field
  // latched the bar until the period rolled over -- see the merge assertions
  // below and the comment on the classification query.
  for (const clause of [
    /incoming\.h < stored\.high/,
    /incoming\.l > stored\.low/,
    /incoming\.v < stored\.volume/,
    /incoming\.o <> stored\.open/,
  ]) {
    assert.doesNotMatch(calls[3]!.text, clause);
  }
  assert.deepEqual(calls[4]!.values, ['stocks', 'APP', '1w', [candle.time], 'week', [], []]);
  assert.match(calls[5]!.text, /update public\.market_candles as stored/, 'the bar a split outdated');
  assert.match(calls[6]!.text, /high = case when .* greatest\(existing\.high, excluded\.high\)/s);
  assert.match(calls[6]!.text, /low = case when .* least\(existing\.low, excluded\.low\)/s);
  assert.match(
    calls[6]!.text,
    /volume = case when .* greatest\(existing\.volume, excluded\.volume\)/s,
  );
  // Close is never gated: no field here orders two snapshots of a forming period,
  // and gating it on volume latches the bar whenever a summed partition inflates it.
  assert.match(calls[6]!.text, /close = excluded\.close/);
  // The change guard compares the merged values: a poorer snapshot that merges back
  // to the stored bar must not become an identical UPDATE that fires every trigger.
  assert.match(
    calls[6]!.text,
    /is distinct from row\(\s*excluded\.open, case when .* greatest\(existing\.high, excluded\.high\)/s,
  );
  assert.equal(releasedWith, false);
});

test('a rejected forming-period snapshot cannot delete or overwrite the stored period', async () => {
  const calls: string[] = [];
  const client = {
    query: async (text: string) => {
      calls.push(text.trim().split(/\s+/, 1)[0]!.toLowerCase());
      return text.includes('with ordinality')
        ? { rowCount: 1, rows: [{ ordinality: 1 }] }
        : { rowCount: 0, rows: [] };
    },
    on: () => {},
    off: () => {},
    release: () => undefined,
  };
  const db = { connect: async () => client } as unknown as Db;
  const mondayOnly: SourcedCandle = {
    time: Date.parse('2026-08-24T04:00:00Z'),
    open: 304.5,
    high: 307,
    low: 297.5,
    close: 298.59,
    volume: 4_579_500,
    sourceProvider: 'yahoo',
  };

  assert.deepEqual(await upsertCandlesDetailed(db, 'stocks', 'APP', '1w', [mondayOnly]), {
    changed: 0,
    rejected: 1,
  });
  assert.deepEqual(
    calls,
    ['begin', 'select', 'select', 'select', 'commit'],
    'classification must stop both stale-key deletion and the insert',
  );
});

test('period snapshot rejection filters delete and insert arrays by ordinality', async () => {
  const calls: Array<{ text: string; values?: unknown[] }> = [];
  const client = {
    query: async (text: string, values?: unknown[]) => {
      calls.push({ text, values });
      if (text.includes('with ordinality')) {
        return { rowCount: 1, rows: [{ ordinality: 2 }] };
      }
      return { rowCount: text.includes('insert into public.market_candles') ? 1 : 0, rows: [] };
    },
    on: () => {},
    off: () => {},
    release: () => undefined,
  };
  const db = { connect: async () => client } as unknown as Db;
  const historical: SourcedCandle = {
    time: Date.parse('2026-08-17T04:00:00Z'),
    open: 315,
    high: 319.42,
    low: 298,
    close: 305.77,
    volume: 24_000_000,
    sourceProvider: 'yahoo',
  };
  const forming: SourcedCandle = {
    time: Date.parse('2026-08-24T04:00:00Z'),
    open: 304.5,
    high: 307,
    low: 297.5,
    close: 298.59,
    volume: 4_579_500,
    sourceProvider: 'yahoo',
  };

  assert.deepEqual(await upsertCandlesDetailed(db, 'stocks', 'APP', '1w', [historical, forming]), {
    changed: 1,
    rejected: 1,
  });
  assert.deepEqual(calls[4]!.values, ['stocks', 'APP', '1w', [historical.time], 'week', [], []]);
  assert.deepEqual(calls[6]!.values?.[3], [historical.time]);
  assert.deepEqual(calls[6]!.values?.[9], ['yahoo']);
});

test('a failed weekly replacement rolls back instead of losing the prior period', async () => {
  const calls: string[] = [];
  let releasedWith: Error | boolean | undefined;
  const client = {
    query: async (text: string) => {
      calls.push(text.trim().split(/\s+/, 1)[0]!.toLowerCase());
      if (text.includes('insert into public.market_candles')) throw new Error('unique violation');
      return { rowCount: 0, rows: [] };
    },
    on: () => {},
    off: () => {},
    release: (error?: Error | boolean) => {
      releasedWith = error;
    },
  };
  const db = { connect: async () => client } as unknown as Db;
  const candle: SourcedCandle = {
    time: Date.parse('2026-08-24T04:00:00Z'),
    open: 100,
    high: 105,
    low: 99,
    close: 104,
    volume: 1_000,
    sourceProvider: 'yahoo',
  };

  await assert.rejects(upsertCandles(db, 'stocks', 'APP', '1w', [candle]), /unique violation/);
  assert.deepEqual(calls, [
    'begin',
    'select',
    'select',
    'select',
    'delete',
    'with',
    'insert',
    'rollback',
  ]);
  assert.equal(releasedWith, false);
});

test('live fetch-window completion preserves its bucket so the next bucket can claim', async () => {
  const calls: Array<{ text: string; values: unknown[] }> = [];
  const claimRowCounts = [1, 0, 1];
  const db = {
    query: async (text: string, values: unknown[]) => {
      calls.push({ text, values });
      return {
        rowCount: text.includes('insert into public.market_fetch_windows')
          ? (claimRowCounts.shift() ?? 0)
          : 1,
        rows: [],
      };
    },
  } as unknown as Db;
  const bucketStart = 1_800_000_000_000;
  const windowPoint = bucketStart - 8 * 24 * 60 * 60 * 1000;

  const first = await claimFetchWindow(
    db,
    'stocks',
    'UI',
    '1d',
    'yahoo',
    windowPoint,
    windowPoint,
    bucketStart,
    20_000,
  );
  assert.ok(first);
  assert.equal(
    await completeFetchWindowClaim(
      db,
      'stocks',
      'UI',
      '1d',
      'yahoo',
      windowPoint,
      windowPoint,
      first,
      bucketStart,
      1,
    ),
    true,
  );
  assert.equal(
    await claimFetchWindow(
      db,
      'stocks',
      'UI',
      '1d',
      'yahoo',
      windowPoint,
      windowPoint,
      bucketStart,
      20_000,
    ),
    null,
  );
  const next = await claimFetchWindow(
    db,
    'stocks',
    'UI',
    '1d',
    'yahoo',
    windowPoint,
    windowPoint,
    bucketStart + 10_000,
    20_000,
  );
  assert.ok(next, 'a completion after the boundary must not suppress the next bucket');

  assert.match(calls[0]!.text, /claim_bucket_start < excluded\.claim_bucket_start/);
  assert.match(calls[0]!.text, /clock_timestamp\(\) \+ \$9/);
  assert.deepEqual(calls[0]!.values.slice(0, 4), ['stocks', 'UI', '1d', 'yahoo']);
  assert.equal(calls[0]!.values[7], bucketStart);
  assert.match(calls[1]!.text, /set bars = \$9/);
  assert.match(calls[1]!.text, /claim_token = \$7 and claim_bucket_start = \$8/);
  assert.doesNotMatch(
    calls[1]!.text.split(/\bwhere\b/)[0]!,
    /claim_bucket_start\s*=/,
    'completion retains the bucket identity',
  );
});

test('stale owners cannot complete or release a replacement live-tail lease', async () => {
  let currentToken: string | null = null;
  const calls: string[] = [];
  const db = {
    query: async (text: string, values: unknown[]) => {
      calls.push(text);
      if (text.includes('insert into public.market_fetch_windows')) {
        currentToken = String(values[6]);
        return { rowCount: 1, rows: [] };
      }
      const ownsClaim = currentToken === values[6];
      if (ownsClaim) currentToken = null;
      return { rowCount: ownsClaim ? 1 : 0, rows: [] };
    },
  } as unknown as Db;
  const bucketStart = 1_800_000_000_000;
  const windowPoint = bucketStart - 60_000;

  const staleOwner = await claimFetchWindow(
    db,
    'stocks',
    'UI',
    '1d',
    'yahoo',
    windowPoint,
    windowPoint,
    bucketStart,
    20_000,
  );
  const replacementOwner = await claimFetchWindow(
    db,
    'stocks',
    'UI',
    '1d',
    'yahoo',
    windowPoint,
    windowPoint,
    bucketStart + 10_000,
    20_000,
  );
  assert.ok(staleOwner);
  assert.ok(replacementOwner);

  assert.equal(
    await completeFetchWindowClaim(
      db,
      'stocks',
      'UI',
      '1d',
      'yahoo',
      windowPoint,
      windowPoint,
      staleOwner,
      bucketStart,
      1,
    ),
    false,
  );
  assert.equal(
    await releaseFetchWindowClaim(
      db,
      'stocks',
      'UI',
      '1d',
      'yahoo',
      windowPoint,
      windowPoint,
      staleOwner,
      bucketStart,
    ),
    false,
  );
  assert.equal(
    await completeFetchWindowClaim(
      db,
      'stocks',
      'UI',
      '1d',
      'yahoo',
      windowPoint,
      windowPoint,
      replacementOwner,
      bucketStart + 10_000,
      1,
    ),
    true,
  );
  assert.equal(currentToken, null);
  const failedOwner = await claimFetchWindow(
    db,
    'stocks',
    'UI',
    '1d',
    'yahoo',
    windowPoint,
    windowPoint,
    bucketStart + 20_000,
    20_000,
  );
  assert.ok(failedOwner);
  assert.equal(
    await releaseFetchWindowClaim(
      db,
      'stocks',
      'UI',
      '1d',
      'yahoo',
      windowPoint,
      windowPoint,
      failedOwner,
      bucketStart + 20_000,
    ),
    true,
  );
  assert.ok(
    await claimFetchWindow(
      db,
      'stocks',
      'UI',
      '1d',
      'yahoo',
      windowPoint,
      windowPoint,
      bucketStart + 20_000,
      20_000,
    ),
    'the released bucket is immediately retryable',
  );
  assert.match(calls[3]!, /claim_token = \$7 and claim_bucket_start = \$8/);
  assert.match(calls[4]!, /update public\.market_fetch_windows/);
  assert.doesNotMatch(calls[4]!, /delete from/);
  assert.match(calls[6]!, /set claim_token = null,[\s\S]*claim_bucket_start = null/);
  assert.doesNotMatch(calls[6]!, /delete from/);
});

test('a live claim reads as held only for an unexpired owner of that exact window', async () => {
  const calls: Array<{ text: string; values: unknown[] }> = [];
  const rowCounts = [1, 0];
  const db = {
    query: async (text: string, values: unknown[]) => {
      calls.push({ text, values });
      return { rowCount: rowCounts.shift() ?? 0, rows: [] };
    },
  } as unknown as Db;

  assert.equal(await isFetchWindowClaimHeld(db, 'stocks', 'UI', '1d', 'yahoo', 0, 0), true);
  assert.equal(await isFetchWindowClaimHeld(db, 'stocks', 'UI', '1d', 'yahoo', 0, 0), false);

  assert.deepEqual(calls[0]!.values, ['stocks', 'UI', '1d', 'yahoo', 0, 0]);
  assert.match(calls[0]!.text, /window_start = \$5 and window_end = \$6/);
  assert.match(calls[0]!.text, /claim_token is not null/);
  // The lease is judged on the database clock, the same test `claimFetchWindow` uses to
  // decide an owner is gone, so a waiter never outlives an owner the claim has given up on.
  assert.match(calls[0]!.text, /claim_expires_at > clock_timestamp\(\)/);
  assert.doesNotMatch(calls[0]!.text, /\bnow\(\)/);
});

test('readiness verifies market-data and durable backtest schema', async () => {
  const queries: string[] = [];
  const db = {
    query: async (text: string) => {
      queries.push(text);
      return text.includes('pg_catalog.pg_constraint')
        ? {
            rowCount: 1,
            rows: [
              {
                all_timeframes_ready: true,
                date_windows_ready: true,
                large_bar_windows_ready: true,
                strategy_language_column_ready: true,
                lowered_source_column_ready: true,
                strategy_languages_ready: true,
                python_scope_ready: true,
                python_lowering_ready: true,
                python_engine_ready: true,
                candle_revision_triggers_ready: true,
                series_revision_triggers_ready: true,
                breadth_marks_ready: true,
              },
            ],
          }
        : { rowCount: 0, rows: [] };
    },
  } as unknown as Db;

  assert.equal(await healthCheck(db), true);
  for (const relation of [
    'strategy_backtest_runs',
    'strategy_backtest_targets',
    'strategy_backtest_results',
    'strategy_backtest_trades',
    'market_candles',
    'market_candle_revisions',
    'market_fetch_windows',
    'market_ingestion_state',
    'market_series_revisions',
    'market_breadth_universes',
    'market_breadth_sessions',
    'market_breadth_leases',
  ]) {
    assert.match(queries[0]!, new RegExp(`public\\.${relation}`));
  }
  assert.match(queries[0]!, /series_revision\.changed_from/);
  assert.match(queries[0]!, /run\.engine_version/);
  assert.match(queries[0]!, /run\.strategy_language/);
  assert.match(queries[0]!, /run\.strategy_source/);
  assert.match(queries[0]!, /run\.lowered_strategy_source/);
  assert.match(queries[0]!, /run\.start_time/);
  assert.match(queries[0]!, /run\.end_before/);
  assert.match(queries[0]!, /trade\.trade_ordinal/);
  assert.match(queries[0]!, /trade\.trade/);
  assert.match(queries[0]!, /fetch_window\.claim_token/);
  assert.match(queries[0]!, /fetch_window\.claim_bucket_start/);
  assert.match(queries[0]!, /fetch_window\.claim_expires_at/);
  assert.match(queries[0]!, /candle\.source_provider/);
  assert.match(queries[0]!, /candle_revision\.revision/);
  assert.match(queries[0]!, /candle_revision\.updated_at/);
  assert.match(queries[1]!, /strategy_backtest_runs_full_daily/);
  assert.match(queries[1]!, /strategy_backtest_runs_date_window/);
  assert.match(queries[1]!, /strategy_backtest_runs_bars_v2/);
  assert.match(queries[1]!, /strategy_backtest_runs_language/);
  assert.match(queries[1]!, /strategy_backtest_runs_python_selected_scope/);
  assert.match(queries[1]!, /strategy_backtest_runs_lowered_source/);
  assert.match(queries[1]!, /strategy_backtest_runs_language_engine/);
  assert.match(queries[1]!, /contype = 'c'/);
  assert.match(queries[1]!, /convalidated/);
  assert.match(queries[1]!, /canonical_definition/);
  assert.match(queries[1]!, /strategy_language_column_ready/);
  assert.match(queries[1]!, /lowered_source_column_ready/);
  assert.match(queries[1]!, /is_nullable = 'NO'/);
  assert.match(queries[1]!, /canonical_default = '''proscript'''/);
  assert.match(queries[1]!, /market_candles_revision_insert/);
  assert.match(queries[1]!, /market_candles_revision_update/);
  assert.match(queries[1]!, /market_candles_revision_delete/);
  assert.match(queries[1]!, /candle_revision_triggers_ready/);
  assert.match(queries[1]!, /market_series_revision_insert/);
  assert.match(queries[1]!, /market_series_revision_update/);
  assert.match(queries[1]!, /market_series_revision_delete/);
  assert.match(queries[1]!, /tgfoid = 'public\.record_market_series_revision'::regproc/);
  assert.match(
    queries[1]!,
    /pg_get_functiondef\('public\.record_market_series_revision'::regproc\)/,
  );
  assert.match(queries[1]!, /'changed_from'/);

  const nullableStrategyLanguageDb = {
    query: async (text: string) =>
      text.includes('pg_catalog.pg_constraint')
        ? {
            rowCount: 1,
            rows: [
              {
                all_timeframes_ready: true,
                date_windows_ready: true,
                large_bar_windows_ready: true,
                strategy_language_column_ready: false,
                lowered_source_column_ready: true,
                strategy_languages_ready: true,
                python_scope_ready: true,
                python_lowering_ready: true,
                python_engine_ready: true,
                candle_revision_triggers_ready: true,
                series_revision_triggers_ready: true,
                breadth_marks_ready: true,
              },
            ],
          }
        : { rowCount: 0, rows: [] },
  } as unknown as Db;
  assert.equal(await healthCheck(nullableStrategyLanguageDb), false);

  const staleMigrationDb = {
    query: async (text: string) =>
      text.includes('pg_catalog.pg_constraint')
        ? {
            rowCount: 1,
            rows: [
              {
                all_timeframes_ready: false,
                date_windows_ready: true,
                large_bar_windows_ready: true,
                strategy_language_column_ready: true,
                lowered_source_column_ready: true,
                strategy_languages_ready: true,
                python_scope_ready: true,
                python_lowering_ready: true,
                python_engine_ready: true,
                candle_revision_triggers_ready: true,
                series_revision_triggers_ready: true,
                breadth_marks_ready: true,
              },
            ],
          }
        : { rowCount: 0, rows: [] },
  } as unknown as Db;
  assert.equal(await healthCheck(staleMigrationDb), false);

  const missingDateWindowDb = {
    query: async (text: string) =>
      text.includes('pg_catalog.pg_constraint')
        ? {
            rowCount: 1,
            rows: [
              {
                all_timeframes_ready: true,
                date_windows_ready: false,
                large_bar_windows_ready: true,
                strategy_language_column_ready: true,
                lowered_source_column_ready: true,
                strategy_languages_ready: true,
                python_scope_ready: true,
                python_lowering_ready: true,
                python_engine_ready: true,
                candle_revision_triggers_ready: true,
                series_revision_triggers_ready: true,
                breadth_marks_ready: true,
              },
            ],
          }
        : { rowCount: 0, rows: [] },
  } as unknown as Db;
  assert.equal(await healthCheck(missingDateWindowDb), false);

  const missingLargeBarWindowDb = {
    query: async (text: string) =>
      text.includes('pg_catalog.pg_constraint')
        ? {
            rowCount: 1,
            rows: [
              {
                all_timeframes_ready: true,
                date_windows_ready: true,
                large_bar_windows_ready: false,
                strategy_language_column_ready: true,
                lowered_source_column_ready: true,
                strategy_languages_ready: true,
                python_scope_ready: true,
                python_lowering_ready: true,
                python_engine_ready: true,
                candle_revision_triggers_ready: true,
                series_revision_triggers_ready: true,
                breadth_marks_ready: true,
              },
            ],
          }
        : { rowCount: 0, rows: [] },
  } as unknown as Db;
  assert.equal(await healthCheck(missingLargeBarWindowDb), false);

  const missingStrategyLanguageConstraintDb = {
    query: async (text: string) =>
      text.includes('pg_catalog.pg_constraint')
        ? {
            rowCount: 1,
            rows: [
              {
                all_timeframes_ready: true,
                date_windows_ready: true,
                large_bar_windows_ready: true,
                strategy_language_column_ready: true,
                lowered_source_column_ready: true,
                strategy_languages_ready: false,
                python_scope_ready: true,
                python_lowering_ready: true,
                python_engine_ready: true,
                candle_revision_triggers_ready: true,
                series_revision_triggers_ready: true,
                breadth_marks_ready: true,
              },
            ],
          }
        : { rowCount: 0, rows: [] },
  } as unknown as Db;
  assert.equal(await healthCheck(missingStrategyLanguageConstraintDb), false);

  const missingPythonScopeConstraintDb = {
    query: async (text: string) =>
      text.includes('pg_catalog.pg_constraint')
        ? {
            rowCount: 1,
            rows: [
              {
                all_timeframes_ready: true,
                date_windows_ready: true,
                large_bar_windows_ready: true,
                strategy_language_column_ready: true,
                lowered_source_column_ready: true,
                strategy_languages_ready: true,
                python_scope_ready: false,
                python_lowering_ready: true,
                python_engine_ready: true,
                candle_revision_triggers_ready: true,
                series_revision_triggers_ready: true,
                breadth_marks_ready: true,
              },
            ],
          }
        : { rowCount: 0, rows: [] },
  } as unknown as Db;
  assert.equal(await healthCheck(missingPythonScopeConstraintDb), false);

  const missingPythonLoweringConstraintDb = {
    query: async (text: string) =>
      text.includes('pg_catalog.pg_constraint')
        ? {
            rowCount: 1,
            rows: [
              {
                all_timeframes_ready: true,
                date_windows_ready: true,
                large_bar_windows_ready: true,
                strategy_language_column_ready: true,
                lowered_source_column_ready: true,
                strategy_languages_ready: true,
                python_scope_ready: true,
                python_lowering_ready: false,
                python_engine_ready: true,
                candle_revision_triggers_ready: true,
                series_revision_triggers_ready: true,
                breadth_marks_ready: true,
              },
            ],
          }
        : { rowCount: 0, rows: [] },
  } as unknown as Db;
  assert.equal(await healthCheck(missingPythonLoweringConstraintDb), false);

  const missingPythonEngineConstraintDb = {
    query: async (text: string) =>
      text.includes('run_constraints')
        ? {
            rowCount: 1,
            rows: [
              {
                all_timeframes_ready: true,
                date_windows_ready: true,
                large_bar_windows_ready: true,
                strategy_language_column_ready: true,
                lowered_source_column_ready: true,
                strategy_languages_ready: true,
                python_scope_ready: true,
                python_lowering_ready: true,
                python_engine_ready: false,
                candle_revision_triggers_ready: true,
                series_revision_triggers_ready: true,
                breadth_marks_ready: true,
              },
            ],
          }
        : { rowCount: 0, rows: [] },
  } as unknown as Db;
  assert.equal(await healthCheck(missingPythonEngineConstraintDb), false);

  const missingCandleRevisionTriggersDb = {
    query: async (text: string) =>
      text.includes('pg_catalog.pg_constraint')
        ? {
            rowCount: 1,
            rows: [
              {
                all_timeframes_ready: true,
                date_windows_ready: true,
                large_bar_windows_ready: true,
                strategy_language_column_ready: true,
                lowered_source_column_ready: true,
                strategy_languages_ready: true,
                python_scope_ready: true,
                python_lowering_ready: true,
                python_engine_ready: true,
                candle_revision_triggers_ready: false,
                series_revision_triggers_ready: true,
                breadth_marks_ready: true,
              },
            ],
          }
        : { rowCount: 0, rows: [] },
  } as unknown as Db;
  assert.equal(await healthCheck(missingCandleRevisionTriggersDb), false);

  // Market breadth needs the marks the edited 037 trigger body writes: a disabled or repointed
  // series trigger, or the old body, leaves the worker blind to candle changes.
  for (const flag of ['series_revision_triggers_ready', 'breadth_marks_ready']) {
    const missingBreadthMarksDb = {
      query: async (text: string) =>
        text.includes('pg_catalog.pg_constraint')
          ? {
              rowCount: 1,
              rows: [
                {
                  all_timeframes_ready: true,
                  date_windows_ready: true,
                  large_bar_windows_ready: true,
                  strategy_language_column_ready: true,
                  lowered_source_column_ready: true,
                  strategy_languages_ready: true,
                  python_scope_ready: true,
                  python_lowering_ready: true,
                  python_engine_ready: true,
                  candle_revision_triggers_ready: true,
                  series_revision_triggers_ready: true,
                  breadth_marks_ready: true,
                  [flag]: false,
                },
              ],
            }
          : { rowCount: 0, rows: [] },
    } as unknown as Db;
    assert.equal(await healthCheck(missingBreadthMarksDb), false, flag);
  }

  const failingDb = {
    query: async () => {
      throw new Error('missing relation');
    },
  } as unknown as Db;
  assert.equal(await healthCheck(failingDb), false);
});

test('fetch-window cooldowns and writes carry provider provenance', async () => {
  const calls: Array<{ text: string; values: unknown[] }> = [];
  const db = {
    query: async (text: string, values: unknown[]) => {
      calls.push({ text, values });
      return {
        rowCount: 1,
        rows: [{ window_start: 100, window_end: 200 }],
      };
    },
  } as unknown as Db;

  assert.equal(
    await wasWindowFetchedRecently(db, 'stocks', 'AAPL', '1m', 'alpaca', 100, 200, 1_000),
    true,
  );
  assert.equal(calls[0]!.values[3], 'alpaca');
  assert.match(calls[0]!.text, /provider = \$4/);

  assert.deepEqual(
    await findRecentEmptyWindowCoveringEnd(db, 'stocks', 'AAPL', '1m', 'yahoo', 200, 1_000),
    { start: 100, end: 200 },
  );
  assert.equal(calls[1]!.values[3], 'yahoo');
  assert.match(calls[1]!.text, /provider = \$4/);

  await logFetchWindow(db, 'stocks', 'AAPL', '1m', 'alpaca', 100, 200, 2);
  assert.equal(calls[2]!.values[3], 'alpaca');
  assert.match(calls[2]!.text, /on conflict \(venue, symbol, interval, provider,/);
});

test('the shared tail receipt counts only completions that obtained a bar', async () => {
  // `wasWindowFetchedRecently` selects with no `bars` predicate, so a replica that completed
  // the bucket with zero rows -- the empty-chart outage itself -- reads as recently fetched.
  // The receipt a deferred refresh consults must not.
  const calls: Array<{ text: string; values: unknown[] }> = [];
  const db = {
    query: async (text: string, values: unknown[]) => {
      calls.push({ text, values });
      return { rowCount: 0, rows: [] };
    },
  } as unknown as Db;

  assert.equal(
    await wasWindowFetchedRecentlyWithBars(db, 'stocks', 'AAPL', '1d', 'yahoo', 0, 0, 30_000),
    false,
  );
  assert.match(calls[0]!.text, /bars > 0/);
  assert.match(calls[0]!.text, /fetched_at > now\(\)/);
  assert.deepEqual(calls[0]!.values, ['stocks', 'AAPL', '1d', 'yahoo', 0, 0, 30_000]);
  assert.doesNotMatch(
    await (async () => {
      calls.length = 0;
      await wasWindowFetchedRecently(db, 'stocks', 'AAPL', '1d', 'yahoo', 0, 0, 30_000);
      return calls[0]!.text;
    })(),
    /bars/,
  );
});

test('ingestion state never infers contiguous progress from global candle extrema', async () => {
  let queryText = '';
  const db = {
    query: async (text: string) => {
      queryText = text;
      return {
        rowCount: 0,
        rows: [],
      };
    },
  } as unknown as Db;

  const state = await getIngestionState(db, 'stocks', 'AAPL', '1d');
  assert.equal(state.oldestTime, null);
  assert.equal(state.newestTime, null);
  assert.equal(state.tailContiguous, true);
  assert.doesNotMatch(queryText, /market_candles/);
});

test('ingestion bounds merge only across provider-certified connected coverage', async () => {
  const calls: Array<{ text: string; values: unknown[] }> = [];
  let rowCount = 0;
  const db = {
    query: async (text: string, values: unknown[]) => {
      calls.push({ text, values });
      return { rowCount, rows: rowCount > 0 ? [{ '?column?': 1 }] : [] };
    },
  } as unknown as Db;

  assert.equal(
    await updateIngestionState(db, 'stocks', 'AAPL', '1m', 190, 200, 150, 210, 60_000),
    false,
  );
  assert.deepEqual(calls[0]!.values, ['stocks', 'AAPL', '1m', 190, 200, 150, 210, 60_000]);
  assert.match(calls[0]!.text, /\$6 <= greatest\(/);
  assert.match(calls[0]!.text, /when market_ingestion_state\.tail_contiguous/);
  assert.match(calls[0]!.text, /market_ingestion_state\.tail_cursor/);
  assert.match(calls[0]!.text, /\$7 >= market_ingestion_state\.oldest_time - \$8/);

  rowCount = 1;
  assert.equal(
    await updateIngestionState(db, 'stocks', 'AAPL', '1m', 190, 200, 150, 210, 60_000),
    true,
  );
});

test('clearing an unavailable marker leaves ingestion bounds untouched', async () => {
  let queryText = '';
  const db = {
    query: async (text: string) => {
      queryText = text;
      return { rowCount: 1, rows: [] };
    },
  } as unknown as Db;

  await clearSeriesUnavailable(db, 'stocks', 'AAPL', '1d');
  assert.match(queryText, /set unavailable_until = null/);
  assert.doesNotMatch(queryText, /oldest_time\s*=/);
  assert.doesNotMatch(queryText, /newest_time\s*=/);
});

test('inception markers update an existing state row and never move its bounds', async () => {
  const calls: Array<{ text: string; values: unknown[] }> = [];
  const db = {
    query: async (text: string, values: unknown[]) => {
      calls.push({ text, values });
      return { rowCount: 0, rows: [] };
    },
  } as unknown as Db;

  await updateFirstTradeTime(db, 'stocks', 'AAPL', '1d', -1_325_583_000_000);
  await markHistoryStartVerified(db, 'stocks', 'AAPL', '1d', 1_500);
  const [firstTrade, historyStart] = calls;
  // An insert would create a state row with null bounds, which discovery reads as a series.
  for (const call of calls) {
    assert.match(call.text, /^\s*update public\.market_ingestion_state/);
    assert.doesNotMatch(call.text, /insert|oldest_time|newest_time|tail_cursor/);
  }
  assert.deepEqual(firstTrade!.values, ['stocks', 'AAPL', '1d', -1_325_583_000_000]);
  // The nightly sweep and the tail audit restate the same value on every pass.
  assert.match(firstTrade!.text, /first_trade_time is distinct from \$4/);
  assert.deepEqual(historyStart!.values, ['stocks', 'AAPL', '1d', 1_500]);
  assert.match(historyStart!.text, /order by time\s+limit 1/);
  // Only the candle the window above vouched for, while it is still the first stored one.
  assert.match(historyStart!.text, /first_candle\.time = \$4/);
});
