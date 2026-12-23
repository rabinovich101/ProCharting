import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { DbQueryExecutor } from '../src/db.ts';
import type { Interval } from '../src/intervals.ts';
import { levelContestedSessions } from '../src/intraday-level.ts';
import type { SourcedCandle, TradingHours } from '../src/types.ts';
import { fetchStockCandlesForPersistence } from '../src/upstream/stocks.ts';
import {
  CAN,
  dailyBar,
  ENVX,
  extendedBars,
  FGL,
  HOUR,
  isSipDaily,
  isYahoo,
  isYahooDaily,
  ITUB,
  openOf,
  SKYD,
  withProviders,
  type SessionRow,
} from './intraday-providers-stub.mts';

/** A lake with these stored daily rows. */
const lakeOf = (days: readonly SourcedCandle[]): DbQueryExecutor =>
  ({
    query: async (text: string, values: [string, string, string, number, number]) => {
      assert.match(text, /select candle\.time, candle\.open/);
      const [venue, , interval, start, end] = values;
      assert.deepEqual([venue, interval], ['stocks', '1d']);
      return { rows: days.filter(({ time }) => time >= start && time <= end), rowCount: 0 };
    },
  }) as unknown as DbQueryExecutor;
/** A lake that must not be asked. */
const noLake = {
  query: async () => assert.fail('the lake was asked'),
} as unknown as DbQueryExecutor;

const storedDay = (
  row: SessionRow,
  close: number,
  sourceProvider: SourcedCandle['sourceProvider'] = 'alpaca_sip',
  volume = row[5],
): SourcedCandle => ({
  ...dailyBar(row[0], (row[1] * close) / row[2], close, volume),
  sourceProvider,
});
/** Days on Yahoo's price, as the lake holds them. */
const onYahoo = (rows: readonly SessionRow[]): SourcedCandle[] =>
  rows.flatMap((row) => (row[3] === null ? [] : [storedDay(row, row[3])]));

const fetchBars = (
  symbol: string,
  interval: Interval,
  from: string,
  to: string,
  tradingHours: TradingHours = 'regular',
) =>
  fetchStockCandlesForPersistence(
    symbol,
    interval,
    openOf(from) - 9.5 * HOUR,
    openOf(to) + 10.5 * HOUR,
    10_000,
    5_000,
    undefined,
    {},
    tradingHours,
  );
/** The last bar of each session: its date, close and volume. */
const lastBars = (candles: readonly SourcedCandle[]) => {
  const last = new Map<string, SourcedCandle>();
  for (const bar of candles) last.set(new Date(bar.time).toISOString().slice(0, 10), bar);
  return [...last].map(([date, { close, volume }]) => [date, close, volume]);
};

test('bars before a split SIP invented are set apart and stored on the daily price (FGL)', async () => {
  await withProviders({ now: '2026-12-22T09:00:00Z', sessions: FGL }, async () => {
    for (const interval of ['5m', '15m', '30m', '1h', '4h', '12h'] as const) {
      const fetched = await fetchBars('FGLA', interval, '2026-11-24', '2026-11-30');
      // A writer that knows nothing of contested sessions stores none of them.
      assert.deepEqual(lastBars(fetched.candles), [
        ['2026-11-30', 0.5401, fetched.candles.at(-1)!.volume],
      ]);
      assert.equal(fetched.contested!.sessions.length, 3, interval);
      const { candles, contested } = await levelContestedSessions(
        lakeOf(onYahoo(FGL)),
        'FGLA',
        fetched,
      );
      assert.equal(contested, undefined);
      assert.deepEqual(
        lastBars(candles).map(([date, close]) => [date, close]),
        [
          ['2026-11-24', 0.63],
          ['2026-11-25', 0.7],
          ['2026-11-27', 0.68],
          ['2026-11-30', 0.5401],
        ],
        interval,
      );
      assert.ok(candles.every(({ sourceProvider }) => sourceProvider === 'alpaca_sip'));
      assert.ok(candles.every((bar, index) => index === 0 || bar.time > candles[index - 1]!.time));
    }
    // The split moved the volume the other way: ten times as many shares at a tenth of the price.
    const fetched = await fetchBars('FGLA', '5m', '2026-11-24', '2026-11-24');
    const { candles } = await levelContestedSessions(lakeOf(onYahoo(FGL)), 'FGLA', fetched);
    assert.deepEqual(
      candles.map(({ open, close, volume }) => [open, close, volume]),
      [
        [0.6604, 0.6452, 25_935_350],
        [0.6452, 0.6452, 25_935_350],
        [0.6452, 0.63, 25_935_350],
      ],
    );
  });
});

test('bars before a fall SIP adjusted away follow the stored days (SKYD)', async () => {
  await withProviders({ now: '2026-12-22T09:00:00Z', sessions: SKYD }, async () => {
    const fetched = await fetchBars('SKYDA', '5m', '2026-10-12', '2026-10-14');
    assert.equal(fetched.contested!.sessions.length, 2);
    const right = await levelContestedSessions(lakeOf(onYahoo(SKYD)), 'SKYDA', fetched);
    assert.deepEqual(
      right.candles.map(({ close }) => close),
      [9.14492, 9.14492, 9.16, 9.20969, 9.20969, 9.27, 7.33, 7.33, 7.06],
    );
    // A spin-off leaves the volume. Yahoo's differs by its rounding to hundreds.
    const monday = right.candles.slice(0, 3).map(({ volume }) => volume);
    assert.deepEqual(
      monday,
      Array(3).fill(Math.round((22_780_532 / 4) * (22_774_200 / 22_780_532))),
    );
    // Until 2026-12-23 the lake held SIP's days: bars on their price are left as SIP sends them.
    const wrongDays = SKYD.map((row) => storedDay(row, row[2], 'alpaca_sip', row[4]));
    const asSent = await levelContestedSessions(lakeOf(wrongDays), 'SKYDA', fetched);
    assert.deepEqual(asSent.candles, [
      ...fetched.contested!.sessions.flatMap(({ candles }) => candles),
      ...fetched.candles,
    ]);
  });
});

test('a spin-off the price did not follow and a bonus issue SIP lacks (ENVX, ITUB)', async () => {
  for (const [symbol, sessions, changeover] of [
    ['ENVXA', ENVX, '2026-11-13'],
    ['ITUBA', ITUB, '2025-03-19'],
  ] as const) {
    await withProviders({ now: '2026-12-22T09:00:00Z', sessions }, async () => {
      const dates = sessions.map(([date]) => date);
      const fetched = await fetchBars(symbol, '1h', dates[0]!, dates.at(-1)!);
      // Before the audit has replaced the stored rows, their price is SIP's wrong one.
      const stale = sessions.map((row) => storedDay(row, row[2]));
      for (const days of [onYahoo(sessions), stale, []]) {
        const { candles } = await levelContestedSessions(lakeOf(days), symbol, fetched);
        assert.deepEqual(
          lastBars(candles).map(([date, close]) => [date, close]),
          sessions.map(([date, , sip, yahoo]) => [date, date < changeover ? yahoo : sip]),
        );
      }
    });
  }
});

test('a real split moves the bars at once, before the days and after them', async () => {
  const splitDay: SessionRow[] = [
    ['2026-12-15', 21, 21.5, 21.5],
    ['2026-12-16', 21.6, 22, 22],
    ['2026-12-17', 22.1, 21.8, 21.8],
    // 1:20, open for a day.
    ['2026-12-18', 21.7, 20.9, 20.9],
  ];
  for (const [symbol, sessions] of [
    // Both providers have it; Yahoo is weeks late with it.
    ['AAOGA', splitDay],
    ['CANA', CAN],
  ] as const) {
    await withProviders({ now: '2026-12-22T09:00:00Z', sessions }, async () => {
      const dates = sessions.map(([date]) => date);
      const fetched = await fetchBars(symbol, '5m', dates[0]!, dates.at(-1)!);
      assert.equal(fetched.contested, undefined, symbol);
      // Whatever days the lake holds, it is not asked.
      assert.equal(await levelContestedSessions(noLake, symbol, fetched), fetched);
      assert.deepEqual(
        lastBars(fetched.candles).map(([date, close]) => [date, close]),
        sessions.map(([date, , sip]) => [date, sip]),
      );
    });
  }
});

test('the evening before a split the bars keep the price of the day, and move at its open', async () => {
  // Alpaca restates a stock the evening before, its last day included; Yahoo has dropped that day.
  const restated: SessionRow[] = [
    ['2026-12-14', 41, 40, 4],
    ['2026-12-15', 40.5, 42, 4.2],
    ['2026-12-16', 41.5, 41, 4.1],
    ['2026-12-17', 42, 43, null],
  ];
  const before = [4, 4.2, 4.1, 4.3].map((close, index) => storedDay(restated[index]!, close));
  await withProviders({ now: '2026-12-18T02:00:00Z', sessions: restated }, async () => {
    const fetched = await fetchBars('EVEA', '5m', '2026-12-17', '2026-12-17');
    const { candles } = await levelContestedSessions(lakeOf(before), 'EVEA', fetched);
    assert.equal(candles.at(-1)!.close, 4.3);
  });
  // The split is real: the next session opens at the new price, and Yahoo has applied it.
  const opened: SessionRow[] = [
    ...restated.map(([date, open, sip]): SessionRow => [date, open, sip, sip]),
    ['2026-12-18', 43.2, 44, 44],
  ];
  await withProviders({ now: '2026-12-18T15:00:00Z', sessions: opened }, async () => {
    const fetched = await fetchBars('EVEB', '5m', '2026-12-17', '2026-12-17');
    const { candles } = await levelContestedSessions(lakeOf(before), 'EVEB', fetched);
    assert.equal(candles.at(-1)!.close, 43);
  });
});

test('a stock Yahoo does not hold follows its days through a later split, in both orders', async () => {
  // HKIT: Alpaca's word is the only one. After a 1:20 split it serves every session on the new price.
  const sessions: SessionRow[] = [
    ['2026-12-14', 4.1, 4.0, null],
    ['2026-12-15', 4.05, 4.2, null],
    ['2026-12-16', 4.15, 4.1, null],
    ['2026-12-17', 4.2, 4.3, null],
    ['2026-12-18', 4.25, 4.4, null],
  ];
  const days = (closes: readonly number[]) =>
    closes.map((close, index) => storedDay(sessions[index]!, close));
  await withProviders({ now: '2026-12-21T12:00:00Z', sessions }, async () => {
    const fetched = await fetchBars('HKITA', '5m', '2026-12-14', '2026-12-16');
    assert.equal(fetched.contested!.sessions.length, 3);
    const levelOf = async (stored: SourcedCandle[]) =>
      lastBars((await levelContestedSessions(lakeOf(stored), 'HKITA', fetched)).candles).map(
        ([, close]) => close,
      );
    // No split: the lake holds the same days.
    assert.deepEqual(await levelOf(days([4.0, 4.2, 4.1, 4.3, 4.4])), [4.0, 4.2, 4.1]);
    // Nothing of the lake's has moved yet: the bars stay beside their days.
    assert.deepEqual(await levelOf(days([0.2, 0.21, 0.205, 0.215])), [0.2, 0.21, 0.205]);
    // The daily tail has moved the newest days, the walk not yet the older ones: SIP goes on.
    assert.deepEqual(await levelOf(days([0.2, 0.21, 0.205, 4.3, 4.4])), [4.0, 4.2, 4.1]);
    // A smaller step proves nothing, whichever of the two jumps: a spin-off can be SIP's invention.
    // The lake's days stand, and the bars go with them.
    assert.deepEqual(await levelOf(days([5, 5.25, 5.125, 4.3, 4.4])), [5, 5.25, 5.125]);
    // Nor does a day without a trade say what the bars of it cost.
    const still = days([4.0, 4.2, 4.1, 4.3, 4.4]);
    still[1] = { ...still[1]!, open: 5, high: 5, low: 5, close: 5, volume: 0 };
    assert.deepEqual(await levelOf(still), [4.0, 4.2, 4.1]);
  });
});

test('a session without a daily bar to go by stays out', async () => {
  await withProviders({ now: '2026-12-22T09:00:00Z', sessions: SKYD }, async () => {
    const fetched = await fetchBars('SKYDB', '5m', '2026-10-09', '2026-10-14');
    const lake = lakeOf(onYahoo(SKYD.filter(([date]) => date !== '2026-10-13')));
    const { candles, contested } = await levelContestedSessions(lake, 'SKYDB', fetched);
    assert.deepEqual(
      lastBars(candles).map(([date]) => date),
      ['2026-10-09', '2026-10-12', '2026-10-14'],
    );
    assert.deepEqual(
      contested!.sessions.map(({ sipDay }) => sipDay.time),
      [openOf('2026-10-13')],
    );
  });
  // SIP's price is refused and Yahoo has no row: the stored day decides, unless it is SIP's as well.
  const withHole = FGL.map((row): SessionRow => {
    const copy: SessionRow = [...row];
    if (row[0] === '2026-11-25') copy[3] = null;
    return copy;
  });
  await withProviders({ now: '2026-12-22T09:00:00Z', sessions: withHole }, async () => {
    const fetched = await fetchBars('FGLB', '5m', '2026-11-25', '2026-11-25');
    const levelWith = async (close: number) =>
      (await levelContestedSessions(lakeOf([storedDay(FGL[2]!, close)]), 'FGLB', fetched)).candles;
    assert.equal((await levelWith(0.7)).at(-1)!.close, 0.7);
    assert.deepEqual(await levelWith(6.999), []);
  });
});

test("a stored day on Yahoo's price stands: Yahoo rounds a penny stock more", async () => {
  await withProviders({ now: '2026-12-22T09:00:00Z', sessions: FGL }, async () => {
    const fetched = await fetchBars('FGLC', '5m', '2026-11-23', '2026-11-23');
    const levelWith = async (close: number) =>
      (
        await levelContestedSessions(lakeOf([storedDay(FGL[0]!, close)]), 'FGLC', fetched)
      ).candles.at(-1)!.close;
    assert.equal(await levelWith(0.4401), 0.4401);
    // SIP's own false price, before the audit has replaced it.
    assert.equal(await levelWith(4.401), 0.44);
  });
});

test("without Yahoo's answer only bars beside a stored day on their price pass", async () => {
  const healthy: SessionRow[] = CAN.map(([date, open, close]) => [date, open, close, close]);
  const refused = { sessions: healthy, refuse: isYahooDaily };
  await withProviders({ now: '2026-12-22T09:00:00Z', ...refused }, async (requests) => {
    const read = () => fetchBars('FINE', '5m', '2026-12-01', '2026-12-03');
    const fetched = await read();
    const days = healthy.map((row) => storedDay(row, row[2]));
    const level = (stored: SourcedCandle[]) =>
      levelContestedSessions(lakeOf(stored), 'FINE', fetched);
    const { candles, degraded, contested } = await level(days);
    assert.deepEqual(
      candles,
      fetched.contested!.sessions.flatMap((session) => session.candles),
    );
    assert.deepEqual([degraded, contested], [false, undefined]);
    // The days a real split left behind are no reason to move the bars back: nothing is written.
    const old = healthy.map((row) => storedDay(row, row[2] / 25));
    const waiting = await level(old);
    assert.deepEqual([waiting.candles, waiting.degraded], [[], true]);
    assert.equal(waiting.contested!.sessions.length, 3);
    // The lake's newer days have moved: they show the split, and SIP goes on.
    assert.deepEqual((await level([...old.slice(0, 4), ...days.slice(4)])).candles, candles);
    // The next poll of the same stock does not ask again at once.
    await read();
    assert.equal(requests.filter(isYahooDaily).length, 1);
  });
  await withProviders({ now: '2026-12-22T09:01:01Z', ...refused }, async (requests) => {
    await fetchBars('FINE', '5m', '2026-12-01', '2026-12-03');
    assert.equal(requests.filter(isYahooDaily).length, 1);
  });
  // SIP's false prices cannot undo a repair meanwhile, and the lake's own bars stay.
  await withProviders(
    { now: '2026-12-22T09:00:00Z', sessions: FGL, refuse: isYahooDaily },
    async () => {
      const fetched = await fetchBars('FGLD', '5m', '2026-11-25', '2026-11-25');
      const result = await levelContestedSessions(lakeOf(onYahoo(FGL)), 'FGLD', fetched);
      assert.deepEqual([result.candles, result.degraded], [[], true]);
    },
  );
});

test("a Yahoo that hangs does not cost SIP's bars", async () => {
  const sessions: SessionRow[] = CAN.map(([date, open, close]) => [date, open, close, close]);
  // Mid-session: the live read asks both providers and gives up on them after its deadline.
  await withProviders({ now: '2026-12-07T19:00:00Z', sessions, hang: isYahoo }, async () => {
    const timeoutMs = 400;
    const fetched = await fetchStockCandlesForPersistence(
      'HANG',
      '4h',
      openOf('2026-12-03'),
      Date.now(),
      500,
      timeoutMs,
      AbortSignal.timeout(timeoutMs),
    );
    assert.deepEqual([fetched.degraded, fetched.contested!.isYahooRead], [true, false]);
    const days = sessions.map((row) => storedDay(row, row[2]));
    const { candles } = await levelContestedSessions(lakeOf(days), 'HANG', fetched);
    assert.deepEqual(
      lastBars(candles).map(([date, close]) => [date, close]),
      [
        ['2026-12-03', 2.89],
        ['2026-12-04', 2.54],
        // The running session's first bar, settled at SIP.
        ['2026-12-07', 2.125],
      ],
    );
  });
  // A settled window needs Yahoo for its days alone.
  await withProviders({ now: '2026-12-07T19:00:00Z', sessions, hang: isYahoo }, async () => {
    const [start, end] = [openOf('2026-12-03'), openOf('2026-12-04')];
    const fetched = await fetchStockCandlesForPersistence('HANGB', '5m', start, end, 500, 400);
    assert.deepEqual([fetched.degraded, fetched.contested!.sessions.length], [false, 2]);
  });
});

test("without SIP's days its bars are not used", async () => {
  await withProviders(
    { now: '2026-12-22T09:00:00Z', sessions: FGL, refuse: isSipDaily },
    async () => {
      const result = await fetchBars('FGLE', '5m', '2026-11-25', '2026-11-25');
      assert.equal(result.degraded, true);
      assert.equal(result.contested, undefined);
      assert.deepEqual(
        result.candles.map(({ sourceProvider }) => sourceProvider),
        ['yahoo', 'yahoo', 'yahoo'],
      );
    },
  );
});

test('a stock costs one pair of daily requests in ten minutes, and its running session none', async () => {
  const sessions: SessionRow[] = CAN.map(([date, open, close]) => [date, open, close, close]);
  await withProviders({ now: '2026-12-07T19:00:00Z', sessions }, async (requests) => {
    const asked = () => [requests.filter(isSipDaily).length, requests.filter(isYahooDaily).length];
    // From the open of the running session on: its bars are in today's prices.
    const read = (interval: Interval, start: number) =>
      fetchStockCandlesForPersistence('PAIR', interval, start, Date.now(), 500, 5_000);
    await read('5m', openOf('2026-12-07'));
    assert.deepEqual(asked(), [0, 0]);
    for (const interval of ['1m', '5m', '1h', '4h'] as const) {
      await read(interval, openOf('2026-12-04') + 5 * HOUR);
    }
    assert.deepEqual(asked(), [1, 1]);
  });
  // The settled session of the day can be restated the same evening.
  await withProviders({ now: '2026-12-07T23:00:00Z', sessions }, async (requests) => {
    await fetchStockCandlesForPersistence(
      'PAIRB',
      '5m',
      openOf('2026-12-07') + 6 * HOUR,
      Date.now(),
      500,
      5_000,
    );
    assert.equal(requests.filter(isSipDaily).length, 1);
  });
});

test("a live read keeps Yahoo's forming bars and puts SIP's contested ones on the day's price", async () => {
  // Mid-session on 2026-10-14, the day of the fall: the window reaches back into the day before.
  const running = SKYD.filter(([date]) => date <= '2026-10-14');
  await withProviders({ now: '2026-10-14T17:00:00Z', sessions: running }, async () => {
    const fetched = await fetchStockCandlesForPersistence(
      'SKYDC',
      '30m',
      openOf('2026-10-13') + 5 * HOUR,
      Date.now(),
      500,
      5_000,
    );
    const days = onYahoo(SKYD.filter(([date]) => date <= '2026-10-13'));
    const { candles } = await levelContestedSessions(lakeOf(days), 'SKYDC', fetched);
    assert.deepEqual(
      candles.map(({ time, close, sourceProvider }) => [
        new Date(time).toISOString().slice(5, 16),
        close,
        sourceProvider,
      ]),
      [
        ['10-13T19:30', 9.27, 'alpaca_sip'],
        ['10-14T13:30', 7.33, 'alpaca_sip'],
        ['10-14T16:00', 7.33, 'alpaca_sip'],
      ],
    );
  });
  // Minutes after the open SIP has settled no bar of the day: all it has are the contested ones.
  await withProviders({ now: '2026-10-14T13:40:00Z', sessions: running }, async () => {
    const fetched = await fetchStockCandlesForPersistence(
      'SKYDE',
      '30m',
      openOf('2026-10-13') + 5 * HOUR,
      Date.now(),
      500,
      5_000,
    );
    assert.equal(fetched.contested!.sessions.length, 1);
    const days = onYahoo(SKYD.filter(([date]) => date <= '2026-10-13'));
    const { candles } = await levelContestedSessions(lakeOf(days), 'SKYDE', fetched);
    assert.deepEqual(
      candles.map(({ close, sourceProvider }) => [close, sourceProvider]),
      [
        [9.27, 'alpaca_sip'],
        [7.33, 'yahoo'],
      ],
    );
  });
});

test('pre- and post-market bars follow the day of their date', async () => {
  const extended = [
    ...extendedBars('2026-10-13', 6.99, 7.05),
    ...extendedBars('2026-10-14', 7.7, 7.02),
  ];
  await withProviders({ now: '2026-12-22T09:00:00Z', sessions: SKYD, extended }, async () => {
    const fetched = await fetchBars('SKYDD', '30m', '2026-10-13', '2026-10-14', 'extended');
    const { candles } = await levelContestedSessions(lakeOf(onYahoo(SKYD)), 'SKYDD', fetched);
    assert.deepEqual(
      candles.map(({ close }) => close),
      [9.16511, 9.20969, 9.20969, 9.27, 9.24378, 7.7, 7.33, 7.33, 7.06, 7.02],
    );
  });
});
