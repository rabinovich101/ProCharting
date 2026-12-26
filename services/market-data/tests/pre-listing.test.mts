import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { DbQueryExecutor } from '../src/db.ts';
import { omitPreListingDays } from '../src/pre-listing.ts';
import {
  fetchStockCandles,
  fetchStockCandlesForPersistence,
  fetchStockCandlesWithProvider,
} from '../src/upstream/stocks.ts';
import type { Candle } from '../src/types.ts';
import { openOf } from './intraday-providers-stub.mts';
import {
  DV_LISTING,
  DV_TRADED,
  DV_UNTRADED,
  DV_YAHOO_CUT,
  flatDay,
  withListing,
  type DayRow,
  type ListingScenario,
} from './pre-listing-stub.mts';

const DAY = 86_400_000;
const LISTING = openOf(DV_LISTING);
/** The audit's window over DV's listing: from before SIP's first session to March 2022. */
const START = Date.parse('2020-04-03T00:00:00Z');
const END = Date.parse('2022-03-16T00:00:00Z');
const DV_SIP = [...DV_UNTRADED, ...DV_TRADED];
/** Yahoo as it served DV before the cut. */
const DV_YAHOO = { days: DV_TRADED, firstTrade: DV_LISTING };

// Verdicts are cached by symbol for ten minutes.
let symbols = 0;
const nextSymbol = (): string => {
  symbols += 1;
  return `L${String.fromCharCode(65 + Math.floor(symbols / 26), 65 + (symbols % 26))}`;
};
const fetchDays = (symbol: string, start = START, end = END) =>
  fetchStockCandlesForPersistence(symbol, '1d', start, end, 10_000, 5_000);
const untradedOf = (candles: readonly Candle[]): number[] =>
  candles.filter(({ volume, high, low }) => volume === 0 && high === low).map(({ time }) => time);

interface StoredFirst {
  day: { time: number; high: number; low: number; volume: number } | null;
  week: number | null;
  month: number | null;
}
/** A lake that answers with the first bars of a series. */
const lakeOf = (first: StoredFirst): DbQueryExecutor =>
  ({ query: async () => ({ rows: [first] }) }) as unknown as DbQueryExecutor;
const noLake = {
  query: () => Promise.reject(new Error('the lake is not asked')),
} as unknown as DbQueryExecutor;
/** The first bars of DV's three series before 2026-12-26. */
const DV_LAKE: StoredFirst = {
  day: { time: LISTING, high: 38.28, low: 33.04, volume: 10_126_634 },
  week: Date.parse('2021-04-19T04:00:00Z'),
  month: Date.parse('2021-04-01T04:00:00Z'),
};

test('the fixture is the reported state: 185 flat days at 36.90 up to the listing', () => {
  assert.equal(DV_UNTRADED.length, 185);
  assert.deepEqual(DV_UNTRADED[0], ['2020-07-27', 36.9, 36.9, 36.9, 36.9, 0]);
  assert.equal(DV_UNTRADED.at(-1)![0], '2021-04-20');
  assert.equal(DV_TRADED[0]![0], DV_LISTING);
});

test('days before the first trade both providers name are dropped, in any window', async () => {
  await withListing({ sip: DV_SIP, yahoo: DV_YAHOO }, async () => {
    const symbol = nextSymbol();
    const across = await fetchDays(symbol);
    assert.equal(across.candles[0]!.time, LISTING);
    assert.deepEqual(untradedOf(across.candles), []);
    assert.equal(across.degraded, false);
    assert.equal(await omitPreListingDays(noLake, symbol, across), across);

    // A window that ends before the listing is empty, and covered: a walk ends its history there.
    const before = await fetchDays(symbol, openOf('2020-08-03'), openOf('2021-04-16'));
    assert.deepEqual(before.candles, []);
    assert.equal(before.degraded, false);
    assert.ok(before.coverageStart <= openOf('2020-08-03'));
    assert.ok(before.coverageEnd >= openOf('2021-04-16'));

    // The request paths that do not store candles.
    const single = await fetchStockCandlesWithProvider(symbol, '1d', START, END, 10_000, 5_000);
    assert.equal(single.candles[0]!.time, LISTING);
    const plain = await fetchStockCandles(symbol, '1d', START, END, 10_000, 5_000);
    assert.equal(plain[0]!.time, LISTING);
  });
});

test('a live window that reaches back over the listing drops them as well', async () => {
  const scenario = { now: '2021-04-26T18:00:00Z', sip: DV_SIP, yahoo: DV_YAHOO };
  await withListing(scenario, async () => {
    const { candles } = await fetchDays(nextSymbol(), START, Date.parse('2021-04-26T18:00:00Z'));
    assert.equal(candles[0]!.time, LISTING);
  });
});

test("the listing's month opens at its first trade", async () => {
  const april: DayRow = ['2021-04-01', 35, 38.28, 31.43, 35.21, 14_214_800];
  const yahoo = { ...DV_YAHOO, days: DV_TRADED, months: [april] };
  await withListing({ sip: DV_SIP, yahoo }, async () => {
    const { candles } = await fetchStockCandlesForPersistence(
      nextSymbol(),
      '1M',
      Date.parse('2021-04-01T00:00:00Z'),
      Date.parse('2021-05-31T00:00:00Z'),
      100,
      10_000,
    );
    assert.equal(candles[0]!.open, 35);
    // Built from SIP's days, not left as Yahoo's bar.
    assert.equal(candles[0]!.sourceProvider, 'alpaca_sip');
  });
  // Yahoo names no first trade: its bar stays, because SIP's days do not show the open.
  await withListing({ sip: DV_SIP, yahoo: { days: DV_TRADED, months: [april] } }, async () => {
    const { candles } = await fetchStockCandlesForPersistence(
      nextSymbol(),
      '1M',
      Date.parse('2021-04-01T00:00:00Z'),
      Date.parse('2021-05-31T00:00:00Z'),
      100,
      10_000,
    );
    assert.equal(candles[0]!.open, 35);
    assert.equal(candles[0]!.sourceProvider, 'yahoo');
  });
});

test('DV itself: Yahoo has cut its history, and the lake holds the listing', async () => {
  await withListing({ sip: DV_SIP, yahoo: { raw: DV_YAHOO_CUT } }, async () => {
    const symbol = nextSymbol();
    const fetched = await fetchDays(symbol);
    // The providers alone do not prove it.
    assert.equal(untradedOf(fetched.candles).length, 185);
    const { candles } = await omitPreListingDays(lakeOf(DV_LAKE), symbol, fetched);
    assert.deepEqual(untradedOf(candles), []);
    assert.equal(candles.length, DV_TRADED.length);

    const keeps = async (first: StoredFirst): Promise<void> => {
      const kept = await omitPreListingDays(lakeOf(first), symbol, fetched);
      assert.equal(untradedOf(kept.candles).length, 185);
    };
    // An empty lake, and one whose weeks and months are not filled, prove nothing.
    await keeps({ day: null, week: null, month: null });
    await keeps({ ...DV_LAKE, week: null });
    await keeps({ ...DV_LAKE, month: null });
    // Older trades: another company's under the same ticker, or a listing SIP has data missing of.
    await keeps({ ...DV_LAKE, day: { ...DV_LAKE.day!, time: openOf('2019-05-01') } });
    await keeps({ ...DV_LAKE, week: Date.parse('2021-04-12T04:00:00Z') });
    await keeps({ ...DV_LAKE, month: Date.parse('2019-05-01T04:00:00Z') });
    // The three series agree with each other, on a day before SIP's untraded ones or after its first trade.
    for (const date of ['2019-05-01', '2021-10-18']) {
      const time = openOf(date);
      await keeps({ day: { ...DV_LAKE.day!, time }, week: time, month: time });
    }
    // The lake starts later than SIP trades: its history is not filled yet.
    await keeps({ ...DV_LAKE, day: { ...DV_LAKE.day!, time: openOf('2021-10-18') } });
    // Its first day is itself one without a trade, listed by Yahoo.
    await keeps({ ...DV_LAKE, day: { time: LISTING, high: 36, low: 36, volume: 0 } });
  });
});

test('days without a trade stay where a provider knows an older session', async () => {
  const older = DV_UNTRADED.slice(0, 3).map(([date]) => flatDay(date, 36.9));
  const traded2019: DayRow = ['2019-05-01', 30, 31, 29, 30.5, 1_000];
  const cases: Record<string, ListingScenario['yahoo']> = {
    'a listing from before SIP, halted at its start': {
      days: [traded2019, ...DV_TRADED],
      firstTrade: '2019-05-01',
    },
    'only the first trade date is older': { days: DV_TRADED, firstTrade: '2019-05-01' },
    'a reused ticker: the old rows, the new date': {
      days: [traded2019, ...DV_TRADED],
      firstTrade: DV_LISTING,
    },
    'Yahoo lists the untraded days too': {
      days: [...older, ...DV_TRADED],
      firstTrade: DV_LISTING,
    },
    'Yahoo lists a session without prices': {
      days: DV_TRADED,
      nullDays: ['2021-04-20'],
      firstTrade: DV_LISTING,
    },
    'Yahoo traded on a day SIP has flat': {
      days: [['2021-04-20', 36, 37, 35, 36.9, 500], ...DV_TRADED],
      firstTrade: '2021-04-20',
    },
  };
  for (const [name, yahoo] of Object.entries(cases)) {
    await withListing({ sip: DV_SIP, yahoo }, async () => {
      const symbol = nextSymbol();
      const fetched = await fetchDays(symbol, openOf('2020-07-27'));
      assert.equal(untradedOf(fetched.candles).length, 185, name);
      // The lake is not asked either: a provider has said no.
      assert.equal(await omitPreListingDays(noLake, symbol, fetched), fetched, name);
    });
  }
});

test('the providers name different first days: the lake decides', async () => {
  const later = DV_TRADED.slice(2);
  const cases: ListingScenario['yahoo'][] = [
    { days: later, firstTrade: later[0]![0] },
    { days: later, firstTrade: DV_LISTING },
    { days: DV_TRADED },
    { days: DV_TRADED, firstTrade: '2021-04-23' },
    {},
  ];
  for (const yahoo of cases) {
    await withListing({ sip: DV_SIP, yahoo }, async () => {
      const symbol = nextSymbol();
      const fetched = await fetchDays(symbol);
      assert.equal(untradedOf(fetched.candles).length, 185);
      const empty = lakeOf({ day: null, week: null, month: null });
      assert.equal(
        untradedOf((await omitPreListingDays(empty, symbol, fetched)).candles).length,
        185,
      );
    });
  }
});

test('flat bars that are no repeats before a first trade stay', async () => {
  const flats = DV_UNTRADED.slice(1, 20);
  const cases: Record<string, DayRow[]> = {
    // FACT opened with 120 shares at one price.
    'a flat day with volume': [flatDay('2021-04-20', 9.85, 120), ...DV_TRADED],
    'a day with a range whose volume a split rounded to 0': [
      ['2021-04-20', 36, 37, 35, 36.9, 0],
      ...DV_TRADED,
    ],
    'an untraded run after a trade': [['2020-07-27', 36, 37, 35, 36.9, 5], ...flats, ...DV_TRADED],
    'days at different prices': [...flats, flatDay('2021-04-20', 40), ...DV_TRADED],
    'a stock that never traded': flats,
  };
  for (const [name, sip] of Object.entries(cases)) {
    await withListing({ sip, yahoo: DV_YAHOO }, async () => {
      const symbol = nextSymbol();
      const fetched = await fetchDays(symbol, openOf('2020-07-27'));
      assert.equal(fetched.candles.length, sip.length, name);
      assert.equal(await omitPreListingDays(noLake, symbol, fetched), fetched, name);
    });
  }
});

test('an untraded run a window starts in is judged by the whole history', async () => {
  const quiet = DV_TRADED.slice(1, 4).map(([date]) => flatDay(date, 36));
  const sip = [DV_TRADED[0]!, ...quiet, ...DV_TRADED.slice(4)];
  await withListing({ sip, yahoo: DV_YAHOO }, async () => {
    const { candles } = await fetchDays(nextSymbol(), LISTING + DAY, LISTING + 7 * DAY);
    assert.equal(untradedOf(candles).length, 3);
  });
});

test('without an answer the days wait, and the rest is served as incomplete', async () => {
  const scenario = { sip: DV_SIP, yahoo: DV_YAHOO };
  await withListing({ ...scenario, refuse: isWholeHistory }, async () => {
    const symbol = nextSymbol();
    const across = await fetchDays(symbol);
    assert.equal(across.candles[0]!.time, LISTING);
    assert.equal(across.degraded, true);
    // Not an empty history: the days were not judged.
    for (const start of [openOf('2020-08-03'), START]) {
      const before = await fetchDays(symbol, start, openOf('2021-04-16'));
      assert.deepEqual(before.candles, []);
      assert.equal(before.degraded, true);
    }
  });
  // Yahoo answers nothing at all.
  const isYahoo = (url: URL): boolean => url.hostname === 'query2.finance.yahoo.com';
  await withListing({ ...scenario, refuse: isYahoo }, async () => {
    const { candles, degraded } = await fetchDays(nextSymbol());
    assert.deepEqual(untradedOf(candles), []);
    assert.equal(degraded, true);
  });
});

/** Yahoo's request for all it has. */
const isWholeHistory = (url: URL): boolean => Number(url.searchParams.get('period1') ?? DAY) < DAY;
const without = (rows: readonly DayRow[], index: number): DayRow[] =>
  rows.filter((_row, at) => at !== index);
/** What the writers get for DV's window, with Yahoo's history cut. */
const fetchForLake = async (symbol: string, start = START, end = END) =>
  omitPreListingDays(lakeOf(DV_LAKE), symbol, await fetchDays(symbol, start, end));
const DV_CUT = { sip: DV_SIP, yahoo: { raw: DV_YAHOO_CUT } };

test('a whole history that lacks days of the window proves nothing about them, and is read again', async () => {
  const broken: Record<string, (rows: DayRow[]) => DayRow[]> = {
    'one day missing': (rows) => without(rows, 4),
    'an empty answer': () => [],
    'the untraded days missing': (rows) => rows.slice(185),
    'the last untraded day missing': (rows) => without(rows, 184),
    'the first trade missing': (rows) => without(rows, 185),
    'a day on another price': (rows) =>
      rows.map((row, at) => (at === 4 ? flatDay(row[0], 35.5) : row)),
  };
  for (const [name, breakWhole] of Object.entries(broken)) {
    let isBroken = true;
    const changeSip = (rows: DayRow[], isWhole: boolean) =>
      isWhole && isBroken ? breakWhole(rows) : rows;
    await withListing({ ...DV_CUT, changeSip }, async () => {
      const symbol = nextSymbol();
      const waiting = await fetchForLake(symbol);
      assert.deepEqual(untradedOf(waiting.candles), [], name);
      assert.equal(waiting.candles.length, DV_TRADED.length, name);
      assert.equal(waiting.degraded, true, name);
      // Still broken, still not stored.
      assert.deepEqual(untradedOf((await fetchForLake(symbol)).candles), [], name);
      // Answered in full: the next request is settled, with the same days left out.
      isBroken = false;
      const settled = await fetchForLake(symbol);
      assert.equal(settled.degraded, false, name);
      assert.deepEqual(untradedOf(settled.candles), [], name);
      assert.equal(settled.candles.length, DV_TRADED.length, name);
    });
  }
});

test('a trade of the window is served, whatever the whole history says of its day', async () => {
  const traded: DayRow = [DV_UNTRADED[4]![0], 35.1, 40, 30, 36.9, 200];
  let isChanged = true;
  const changeSip = (rows: DayRow[], isWhole: boolean) =>
    isWhole || !isChanged ? rows : rows.map((row) => (row[0] === traded[0] ? traded : row));
  await withListing({ ...DV_CUT, changeSip }, async () => {
    // First read, and with the verdict of a settled one kept.
    for (const isKept of [false, true]) {
      const symbol = nextSymbol();
      if (isKept) {
        isChanged = false;
        assert.equal((await fetchForLake(symbol)).degraded, false);
        isChanged = true;
      }
      const { candles, degraded } = await fetchForLake(symbol);
      const served = candles.find(({ time }) => time === openOf(traded[0]))!;
      assert.deepEqual(
        [served.open, served.high, served.low, served.close, served.volume],
        traded.slice(1),
      );
      assert.deepEqual(untradedOf(candles), []);
      assert.equal(candles.length, DV_TRADED.length + 1);
      assert.equal(degraded, true);
    }
  });
});

test("days the window's own answer lacks or shows untraded wait as well", async () => {
  const listing = DV_SIP[185]!;
  const broken: Record<string, (rows: DayRow[]) => DayRow[]> = {
    'the last untraded day missing': (rows) => without(rows, 184),
    'the first trade missing': (rows) => without(rows, 185),
    'the first trade without volume': (rows) =>
      rows.map((row) => (row === listing ? flatDay(DV_LISTING, 36) : row)),
  };
  for (const [name, breakWindow] of Object.entries(broken)) {
    const changeSip = (rows: DayRow[], isWhole: boolean) => (isWhole ? rows : breakWindow(rows));
    await withListing({ ...DV_CUT, changeSip }, async () => {
      const { candles, degraded } = await fetchForLake(nextSymbol());
      assert.deepEqual(untradedOf(candles), [], name);
      assert.equal(degraded, true, name);
    });
  }
});

test('days without a trade after an older one stay without a word of Yahoo', async () => {
  const quiet = DV_TRADED.slice(1, 4).map(([date]) => flatDay(date, 36));
  const sip = [DV_TRADED[0]!, ...quiet, ...DV_TRADED.slice(4)];
  await withListing({ ...DV_CUT, sip }, async () => {
    const { candles, degraded } = await fetchForLake(
      nextSymbol(),
      LISTING + DAY,
      LISTING + 7 * DAY,
    );
    assert.equal(untradedOf(candles).length, 3);
    assert.equal(degraded, false);
  });
});

test('a whole history that did not match is not kept for another window', async () => {
  const changeSip = (rows: DayRow[], isWhole: boolean) => (isWhole ? without(rows, 4) : rows);
  await withListing({ ...DV_CUT, changeSip }, async (requests) => {
    const symbol = nextSymbol();
    assert.equal((await fetchForLake(symbol)).degraded, true);
    await fetchForLake(symbol, openOf('2021-02-01'));
    assert.equal(requests.filter(isWholeHistory).length, 2);
  });
});

test('a kept history that does not match the window is read again at once', async () => {
  // Kept from a window of later days, which it matched; the older days came to SIP since.
  let isOlder = false;
  const changeSip = (rows: DayRow[]) =>
    isOlder ? rows : rows.filter(([date]) => date > '2021-01-01');
  await withListing({ ...DV_CUT, changeSip }, async (requests) => {
    const symbol = nextSymbol();
    assert.equal((await fetchForLake(symbol, openOf('2021-02-01'))).degraded, false);
    isOlder = true;
    const across = await fetchForLake(symbol);
    assert.deepEqual(untradedOf(across.candles), []);
    assert.equal(across.degraded, false);
    assert.equal(requests.filter(isWholeHistory).length, 2);
  });
});

test('a difference in days nobody filters changes nothing', async () => {
  const changeSip = (rows: DayRow[], isWhole: boolean) =>
    isWhole ? rows.filter(([date]) => date !== '2021-04-23') : rows;
  await withListing({ ...DV_CUT, changeSip }, async () => {
    const { candles, degraded } = await fetchForLake(nextSymbol());
    assert.deepEqual(untradedOf(candles), []);
    assert.equal(candles.length, DV_TRADED.length);
    assert.equal(degraded, false);
  });
});

test('Yahoo or the lake can date the listing on a session SIP lacks', async () => {
  // SIP's first trade is a day late in every answer, and the days before it are all untraded.
  const sip = without(DV_SIP, 185);
  await withListing({ sip, yahoo: DV_YAHOO }, async () => {
    const { candles, degraded } = await fetchDays(
      nextSymbol(),
      openOf('2020-08-03'),
      openOf('2021-04-20'),
    );
    assert.deepEqual(candles, []);
    assert.equal(degraded, false);
  });
  await withListing({ ...DV_CUT, sip }, async () => {
    assert.deepEqual((await fetchForLake(nextSymbol())).candles.length, DV_TRADED.length - 1);
  });
});

test('a stock whose window starts with a trade costs no further request', async () => {
  await withListing({ sip: DV_TRADED, yahoo: DV_YAHOO }, async (requests) => {
    await fetchDays(nextSymbol());
    assert.equal(requests.length, 3);
  });
  await withListing({ sip: DV_SIP, yahoo: DV_YAHOO }, async (requests) => {
    const symbol = nextSymbol();
    await fetchDays(symbol);
    assert.equal(requests.length, 6);
    await fetchDays(symbol);
    assert.equal(requests.length, 9);
  });
});
