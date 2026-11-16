import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  SCANNER_VWAP_ANCHORS,
  SCANNER_VWAP_READY_KEY,
  calculateAnchoredVwap,
  calculateVwapIndicatorSeries,
  calculateVwapValues,
  formatExchangeDate,
  getExchangePeriodKey,
  scannerVwapKey,
  scannerVwapSnapshotValues,
  scannerVwapWaitKey,
  type Candle,
  type ScannerVwapAnchor,
} from '../../../packages/scanner-core/src/index.ts';

const NEW_YORK = 'America/New_York';
const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * MINUTE_MS;

const NEW_YORK_CLOCK = new Intl.DateTimeFormat('en-US', {
  timeZone: NEW_YORK,
  hourCycle: 'h23',
  weekday: 'short',
  hour: 'numeric',
  minute: 'numeric',
});

/** A deterministic walk, so every bar has its own price and a positive volume. */
const priceAt = (index: number): Candle => {
  const base = 100 + 20 * Math.sin(index / 37) + 5 * Math.cos(index / 5.3);
  return {
    time: 0,
    open: base,
    high: base + 1 + (index % 7) * 0.13,
    low: base - 1 - (index % 5) * 0.11,
    close: base + 0.3 * Math.sin(index),
    volume: 1_000 + ((index * 7_919) % 5_000),
  };
};

/**
 * Regular-session 30-minute bars, 09:30 to 16:00 New York, weekdays only -- the shape the lake
 * stores. The range crosses the November DST switch, a quarter end and a year end.
 */
const newYorkSessionBars = (from: number, to: number): Candle[] => {
  const candles: Candle[] = [];
  for (let time = from; time < to; time += 30 * MINUTE_MS) {
    const parts = Object.fromEntries(
      NEW_YORK_CLOCK.formatToParts(time).map((part) => [part.type, part.value]),
    );
    if (parts.weekday === 'Sat' || parts.weekday === 'Sun') continue;
    const minutes = Number(parts.hour) * 60 + Number(parts.minute);
    if (minutes < 9 * 60 + 30 || minutes > 15 * 60 + 30) continue;
    candles.push({ ...priceAt(candles.length), time });
  }
  return candles;
};

/** Daily bars keyed at the 09:30 open, as the lake keys them; weekends skipped. */
const dailyBars = (from: number, to: number): Candle[] => {
  const candles: Candle[] = [];
  for (let day = from; day < to; day += DAY_MS) {
    const weekday = new Date(day).getUTCDay();
    if (weekday === 0 || weekday === 6) continue;
    candles.push({ ...priceAt(candles.length), time: day + 13.5 * 60 * MINUTE_MS });
  }
  return candles;
};

const CALENDAR_ANCHORS = SCANNER_VWAP_ANCHORS.filter(
  (anchor): anchor is Exclude<ScannerVwapAnchor, 'earnings'> => anchor !== 'earnings',
);

/**
 * The property the honest-absence rule exists for, checked against the engine on the whole
 * history rather than against a restatement of the rule.
 *
 * Honest: a value written from a tail is the value Pine plots on the whole history, bit for bit.
 * Complete: when the tail provably contains the period's first bar (the value survives dropping
 * the tail's first bar too), the value is written. The one case left out on purpose is a tail
 * whose very first bar opens the period, which the writer cannot tell from a cut period.
 */
const assertTailsAreHonest = (
  history: readonly Candle[],
  tailLengths: readonly number[],
  anchors: readonly Exclude<ScannerVwapAnchor, 'earnings'>[],
): { written: number; omitted: number } => {
  let written = 0;
  let omitted = 0;
  for (const anchor of anchors) {
    const full = calculateAnchoredVwap(history, { anchor, timeZone: NEW_YORK });
    for (const length of tailLengths) {
      const tail = history.slice(-length);
      const snapshot = scannerVwapSnapshotValues(tail, {
        timeZone: NEW_YORK,
        isCompleteHistory: false,
      });
      const shorter = calculateAnchoredVwap(tail.slice(1), { anchor, timeZone: NEW_YORK });
      for (const [offset, store] of [
        [1, snapshot.values],
        [2, snapshot.previousValues],
      ] as const) {
        const expectedAverage = full.vwap.at(-offset);
        const expectedDeviation = full.stdev.at(-offset);
        const deviation = store[scannerVwapKey(anchor, 'deviation')];
        const average = store[scannerVwapKey(anchor, 'average')];
        const label = `${anchor} tail ${length} bar -${offset}`;
        if (deviation !== undefined) {
          assert.equal(
            deviation,
            expectedDeviation,
            `${label}: deviation must be the full-history value`,
          );
          if (anchor !== 'session') {
            assert.equal(
              average,
              expectedAverage,
              `${label}: average must be the full-history value`,
            );
          }
          written += 1;
        } else {
          omitted += 1;
          const isProvablyInside =
            shorter.vwap.length >= offset &&
            shorter.vwap.at(-offset) === expectedAverage &&
            shorter.stdev.at(-offset) === expectedDeviation;
          assert.ok(
            !isProvablyInside,
            `${label}: the tail holds the period start but nothing was written`,
          );
        }
      }
    }
  }
  return { written, omitted };
};

test('an intraday tail writes an anchor only when it reaches the period start', () => {
  const history = newYorkSessionBars(Date.UTC(2025, 5, 2), Date.UTC(2026, 1, 20));
  const lengths = Array.from({ length: 60 }, (_, index) => 2 + index * 67).filter(
    (length) => length <= history.length,
  );
  const { written, omitted } = assertTailsAreHonest(history, lengths, CALENDAR_ANCHORS);
  // Both branches must actually be exercised, or the property above proves nothing.
  assert.ok(written > 100, `expected many written values, got ${written}`);
  assert.ok(omitted > 100, `expected many omitted values, got ${omitted}`);
});

test('a daily tail reaches Decade and Century only when it holds their boundary', () => {
  const history = dailyBars(Date.UTC(1995, 0, 2), Date.UTC(2026, 8, 25));
  const lengths = [2, 5, 30, 300, 1_000, 2_000, 2_600, 3_000, 6_800, 7_000];
  assertTailsAreHonest(history, lengths, CALENDAR_ANCHORS);
  const decade = scannerVwapSnapshotValues(history.slice(-1_000), {
    timeZone: NEW_YORK,
    isCompleteHistory: false,
  });
  // 1,000 weekdays reach back to late 2022: past the Year boundary, short of 2020.
  assert.notEqual(decade.values['VWAP@Y'], undefined);
  assert.equal(decade.values['VWAP@10Y'], undefined);
  assert.equal(decade.values['VWAP@100Y'], undefined);
  const century = scannerVwapSnapshotValues(history.slice(-7_000), {
    timeZone: NEW_YORK,
    isCompleteHistory: false,
  });
  assert.notEqual(century.values['VWAP@10Y'], undefined);
  assert.notEqual(century.values['VWAP@100Y'], undefined);
});

test('a complete history writes every calendar anchor from its first bar, as Pine does', () => {
  const history = dailyBars(Date.UTC(2024, 2, 4), Date.UTC(2024, 5, 1));
  const snapshot = scannerVwapSnapshotValues(history, {
    timeZone: NEW_YORK,
    isCompleteHistory: true,
  });
  for (const anchor of CALENDAR_ANCHORS) {
    const engine = calculateAnchoredVwap(history, { anchor, timeZone: NEW_YORK });
    assert.equal(snapshot.values[scannerVwapKey(anchor, 'deviation')], engine.stdev.at(-1));
    assert.equal(snapshot.previousValues[scannerVwapKey(anchor, 'deviation')], engine.stdev.at(-2));
    if (anchor === 'session') continue;
    assert.equal(snapshot.values[scannerVwapKey(anchor, 'average')], engine.vwap.at(-1));
    assert.equal(snapshot.previousValues[scannerVwapKey(anchor, 'average')], engine.vwap.at(-2));
  }
  // Session's average is the bare `VWAP` the base metrics write, never a second copy.
  assert.equal(snapshot.values.VWAP, undefined);
  assert.equal(snapshot.values[SCANNER_VWAP_READY_KEY], 1);
});

test('the latest bar opening a period leaves the previous bar to the older period', () => {
  // Thursday 2026-01-01 is a holiday: the tail runs Wed 2025-12-31 into Fri 2026-01-02.
  const history = dailyBars(Date.UTC(2025, 11, 22), Date.UTC(2026, 0, 3)).filter(
    (candle) => formatExchangeDate(candle.time, NEW_YORK) !== '2026-01-01',
  );
  const snapshot = scannerVwapSnapshotValues(history, {
    timeZone: NEW_YORK,
    isCompleteHistory: false,
  });
  // The last bar opens a new Year (and Month, Quarter): its value is one bar deep and exact.
  assert.notEqual(snapshot.values['VWAP@Y'], undefined);
  // The bar before it sits in 2025, whose start this tail never saw.
  assert.equal(snapshot.previousValues['VWAP@Y'], undefined);
  assert.equal(snapshot.previousValues['VWAP@M'], undefined);
  // Its week opened on Monday 2025-12-29, inside the tail.
  assert.notEqual(snapshot.previousValues['VWAP@W'], undefined);
});

test('the new-york session average equals the bare UTC-day VWAP on regular-session bars', () => {
  // The bare `VWAP` resets per UTC day; the anchored engine per New York date. On bars between
  // 09:30 and 16:00 New York both are the same session, so `VWAP.sd` belongs to `VWAP`.
  const history = newYorkSessionBars(Date.UTC(2025, 9, 20), Date.UTC(2025, 10, 20));
  const bare = calculateVwapValues(history, 'hlc3');
  const anchored = calculateAnchoredVwap(history, { anchor: 'session', timeZone: NEW_YORK });
  assert.deepEqual(anchored.vwap, bare);
  // Where they part: an extended-hours bar after 20:00 New York is the next UTC day.
  const evening = [
    { ...priceAt(1), time: Date.UTC(2025, 10, 4, 23, 0) },
    { ...priceAt(2), time: Date.UTC(2025, 10, 5, 0, 30) },
  ];
  assert.notDeepEqual(
    calculateAnchoredVwap(evening, { anchor: 'session', timeZone: NEW_YORK }).vwap,
    calculateVwapValues(evening, 'hlc3'),
  );
});

test('earnings restarts on the report bar and omits the previous bar there', () => {
  const history = dailyBars(Date.UTC(2026, 6, 1), Date.UTC(2026, 8, 25));
  const reportIndex = history.findIndex(
    (candle) => formatExchangeDate(candle.time, NEW_YORK) === '2026-08-26',
  );
  assert.ok(reportIndex > 0);
  // 20:20Z is 16:20 New York: an after-close release, so its bar is the 2026-08-26 session.
  const earningsTime = Date.UTC(2026, 7, 26, 20, 20);
  const engine = calculateAnchoredVwap(history, {
    anchor: 'earnings',
    timeZone: NEW_YORK,
    eventDates: ['2026-08-26'],
  });

  const later = scannerVwapSnapshotValues(history, {
    timeZone: NEW_YORK,
    isCompleteHistory: false,
    earningsTime,
  });
  assert.equal(later.values['VWAP@E'], engine.vwap.at(-1));
  assert.equal(later.previousValues['VWAP@E'], engine.vwap.at(-2));
  assert.equal(later.values['VWAP.sd@E'], engine.stdev.at(-1));

  const onReport = history.slice(0, reportIndex + 1);
  const reportDay = scannerVwapSnapshotValues(onReport, {
    timeZone: NEW_YORK,
    isCompleteHistory: false,
    earningsTime,
  });
  // One bar into the period: the average is that bar's own (H + L + C)/3.
  const reportBar = onReport.at(-1)!;
  assert.equal(reportDay.values['VWAP@E'], (reportBar.high + reportBar.low + reportBar.close) / 3);
  assert.equal(reportDay.previousValues['VWAP@E'], undefined, 'the prior release is unknown');

  const beforeReport = scannerVwapSnapshotValues(history.slice(0, reportIndex), {
    timeZone: NEW_YORK,
    isCompleteHistory: false,
    earningsTime,
  });
  assert.equal(
    beforeReport.values['VWAP@E'],
    undefined,
    'a release after the last bar settles nothing',
  );

  const cut = scannerVwapSnapshotValues(history.slice(reportIndex), {
    timeZone: NEW_YORK,
    isCompleteHistory: false,
    earningsTime,
  });
  assert.equal(
    cut.values['VWAP@E'],
    undefined,
    'a tail starting on the report bar cannot prove it',
  );
  const listing = scannerVwapSnapshotValues(history.slice(reportIndex), {
    timeZone: NEW_YORK,
    isCompleteHistory: true,
    earningsTime,
  });
  assert.notEqual(
    listing.values['VWAP@E'],
    undefined,
    'a complete history accumulates from its first bar',
  );

  const unknown = scannerVwapSnapshotValues(history, {
    timeZone: NEW_YORK,
    isCompleteHistory: true,
  });
  assert.equal(unknown.values['VWAP@E'], undefined, 'no release date, no Earnings period');
});

test('the earnings value from a tail equals the full-history value with every release known', () => {
  const history = newYorkSessionBars(Date.UTC(2025, 3, 1), Date.UTC(2025, 11, 20));
  const releases = ['2025-05-28', '2025-08-27', '2025-11-19'];
  const full = calculateAnchoredVwap(history, {
    anchor: 'earnings',
    timeZone: NEW_YORK,
    eventDates: releases,
  });
  const earningsTime = Date.UTC(2025, 10, 19, 21, 20);
  let written = 0;
  for (let length = 2; length <= history.length; length += 41) {
    const snapshot = scannerVwapSnapshotValues(history.slice(-length), {
      timeZone: NEW_YORK,
      isCompleteHistory: false,
      earningsTime,
    });
    if (snapshot.values['VWAP@E'] === undefined) continue;
    written += 1;
    assert.equal(snapshot.values['VWAP@E'], full.vwap.at(-1));
    assert.equal(snapshot.values['VWAP.sd@E'], full.stdev.at(-1));
    assert.equal(snapshot.previousValues['VWAP@E'], full.vwap.at(-2));
  }
  assert.ok(written > 10);
});

test('a tail the lake can still extend marks the bars whose period its first bar cuts', () => {
  // Weekdays from Monday 2025-11-03 through Friday 2026-01-02, the first session of 2026.
  const candles = dailyBars(Date.UTC(2025, 10, 3), Date.UTC(2026, 0, 2));
  const year = scannerVwapWaitKey('year');
  const decade = scannerVwapWaitKey('decade');
  const marked = scannerVwapSnapshotValues(candles, {
    timeZone: NEW_YORK,
    isCompleteHistory: false,
    markHistoryWaits: true,
  });
  // 2026 opens on the latest bar, inside the tail: a value, no mark. The bar before it belongs to
  // 2025, which opened before the first bar: no value, marked in `previous_values`.
  assert.equal(typeof marked.values[scannerVwapKey('year', 'average')], 'number');
  assert.equal(marked.values[year], undefined);
  assert.equal(marked.previousValues[scannerVwapKey('year', 'average')], undefined);
  assert.equal(marked.previousValues[year], 1);
  // The 2020 decade opened before the first bar on both.
  assert.equal(marked.values[decade], 1);
  assert.equal(marked.previousValues[decade], 1);

  // A release before the first bar: only the latest period is known, so only it waits.
  const earnings = scannerVwapSnapshotValues(candles, {
    timeZone: NEW_YORK,
    isCompleteHistory: false,
    markHistoryWaits: true,
    earningsTime: Date.UTC(2025, 9, 28, 20),
  });
  assert.equal(earnings.values[scannerVwapWaitKey('earnings')], 1);
  assert.equal(earnings.previousValues[scannerVwapWaitKey('earnings')], undefined);

  // A gap no lake history closes (a read limit, a provider's retention) is never marked, and a
  // complete history has nothing to wait for.
  for (const context of [
    { timeZone: NEW_YORK, isCompleteHistory: false },
    { timeZone: NEW_YORK, isCompleteHistory: true, markHistoryWaits: true },
  ]) {
    const values = scannerVwapSnapshotValues(candles, context);
    const keys = [...Object.keys(values.values), ...Object.keys(values.previousValues)];
    assert.deepEqual(
      keys.filter((key) => key.startsWith('VWAPWAIT')),
      [],
    );
  }
});

test('the ready marker is written even when no anchor is reachable', () => {
  const snapshot = scannerVwapSnapshotValues(
    dailyBars(Date.UTC(2026, 0, 5), Date.UTC(2026, 0, 6)),
    {
      timeZone: NEW_YORK,
      isCompleteHistory: false,
    },
  );
  assert.deepEqual(snapshot.values, { [SCANNER_VWAP_READY_KEY]: 1 });
  assert.deepEqual(snapshot.previousValues, {});
  assert.deepEqual(scannerVwapSnapshotValues([], { timeZone: NEW_YORK, isCompleteHistory: true }), {
    values: { [SCANNER_VWAP_READY_KEY]: 1 },
    previousValues: {},
  });
});

/**
 * Native weekly or monthly bars as the lake keys them: at the exchange date their period opens.
 * Only the date matters to the anchors, so the bars are placed at noon UTC, inside that date in New
 * York all year round.
 */
const periodBars = (openDates: readonly string[]): Candle[] =>
  openDates.map((date, index) => ({ ...priceAt(index), time: Date.parse(`${date}T12:00:00Z`) }));

const mondaysFrom = (monday: string, count: number): string[] =>
  Array.from({ length: count }, (_, index) =>
    new Date(Date.parse(`${monday}T00:00:00Z`) + index * 7 * DAY_MS).toISOString().slice(0, 10),
  );

/** Pine's `ta.vwap` on (H + L + C)/3, accumulated from `start` to the last bar. */
const accumulateFrom = (candles: readonly Candle[], start: number): number => {
  let sumVolume = 0;
  let sumPriceVolume = 0;
  for (const candle of candles.slice(start)) {
    sumVolume += candle.volume;
    sumPriceVolume += ((candle.high + candle.low + candle.close) / 3) * candle.volume;
  }
  return sumPriceVolume / sumVolume;
};

const assertClose = (actual: number | undefined, expected: number, label: string): void => {
  assert.equal(typeof actual, 'number', label);
  assert.ok(
    Math.abs(actual! - expected) <= Math.abs(expected) * 1e-12,
    `${label}: ${actual} vs ${expected}`,
  );
};

test('a release restarts earnings on the weekly bar whose week holds it', () => {
  // AAPL's stored release: Thursday 2026-07-30, 16:33 New York. TradingView's weekly chart puts
  // it on the bar of Monday 2026-07-27, not on the next one.
  const earningsTime = Date.parse('2026-07-30T20:33:00Z');
  const weeks = periodBars(mondaysFrom('2026-06-01', 12));
  const reportIndex = weeks.findIndex(
    (candle) => formatExchangeDate(candle.time, NEW_YORK) === '2026-07-27',
  );
  assert.ok(reportIndex > 0);
  const context = {
    timeZone: NEW_YORK,
    isCompleteHistory: false,
    earningsTime,
    barPeriod: 'week' as const,
  };

  const onReport = scannerVwapSnapshotValues(weeks.slice(0, reportIndex + 1), context);
  const reportBar = weeks[reportIndex];
  assertClose(
    onReport.values['VWAP@E'],
    (reportBar.high + reportBar.low + reportBar.close) / 3,
    'one bar into the period',
  );
  assert.ok(onReport.values['VWAP.sd@E']! < 1e-3, 'one bar has no spread');
  assert.equal(onReport.previousValues['VWAP@E'], undefined, 'the prior release is unknown');

  const later = scannerVwapSnapshotValues(weeks, context);
  assertClose(later.values['VWAP@E'], accumulateFrom(weeks, reportIndex), 'latest bar');
  assertClose(
    later.previousValues['VWAP@E'],
    accumulateFrom(weeks.slice(0, -1), reportIndex),
    'previous bar',
  );

  const beforeReport = scannerVwapSnapshotValues(weeks.slice(0, reportIndex), context);
  assert.equal(beforeReport.values['VWAP@E'], undefined, 'the release is after the last bar');
});

test('a weekend release restarts earnings on the next weekly or monthly bar', () => {
  // A Saturday release reaches the market on Monday, as it does on daily bars: the next week.
  const weeks = periodBars(mondaysFrom('2026-06-01', 8));
  const saturday = scannerVwapSnapshotValues(weeks, {
    timeZone: NEW_YORK,
    isCompleteHistory: false,
    earningsTime: Date.parse('2026-06-27T14:00:00Z'),
    barPeriod: 'week',
  });
  const nextMonday = weeks.findIndex(
    (candle) => formatExchangeDate(candle.time, NEW_YORK) === '2026-06-29',
  );
  assertClose(saturday.values['VWAP@E'], accumulateFrom(weeks, nextMonday), 'Saturday release');

  // Sunday 2026-05-31 is past May's last weekday, so the June bar opens the period.
  const months = periodBars(['2026-03-01', '2026-04-01', '2026-05-01', '2026-06-01', '2026-07-01']);
  const sunday = scannerVwapSnapshotValues(months, {
    timeZone: NEW_YORK,
    isCompleteHistory: false,
    earningsTime: Date.parse('2026-05-31T14:00:00Z'),
    barPeriod: 'month',
  });
  assertClose(sunday.values['VWAP@E'], accumulateFrom(months, 3), 'Sunday release');
});

test('a release restarts earnings on the monthly bar whose month holds it', () => {
  const months = periodBars([
    '2026-03-01',
    '2026-04-01',
    '2026-05-01',
    '2026-06-01',
    '2026-07-01',
    '2026-08-01',
  ]);
  const snapshot = scannerVwapSnapshotValues(months, {
    timeZone: NEW_YORK,
    isCompleteHistory: false,
    earningsTime: Date.parse('2026-07-30T20:33:00Z'),
    barPeriod: 'month',
  });
  assertClose(snapshot.values['VWAP@E'], accumulateFrom(months, 4), 'latest bar');
  const july = months[4];
  assertClose(snapshot.previousValues['VWAP@E'], (july.high + july.low + july.close) / 3, 'July');

  // The release in the tail's first month: only a whole history may accumulate from it.
  const cut = scannerVwapSnapshotValues(months.slice(4), {
    timeZone: NEW_YORK,
    isCompleteHistory: false,
    earningsTime: Date.parse('2026-07-30T20:33:00Z'),
    barPeriod: 'month',
  });
  assert.equal(cut.values['VWAP@E'], undefined);
});

test('weekly earnings values from any tail equal the full-history values', () => {
  // The latest release, Thursday 2026-01-29, lands on the week of Monday 2026-01-26.
  const weeks = periodBars(mondaysFrom('2025-01-06', 60));
  const latestReport = weeks.findIndex(
    (candle) => formatExchangeDate(candle.time, NEW_YORK) === '2026-01-26',
  );
  assert.ok(latestReport > 0 && latestReport < weeks.length - 1);
  const earningsTime = Date.parse('2026-01-29T21:00:00Z');
  let written = 0;
  for (let length = 2; length <= weeks.length; length += 1) {
    const tail = weeks.slice(-length);
    const snapshot = scannerVwapSnapshotValues(tail, {
      timeZone: NEW_YORK,
      isCompleteHistory: false,
      earningsTime,
      barPeriod: 'week',
    });
    // Written exactly when the tail holds a bar before the report bar, which proves the report bar
    // opened the period rather than the tail's cut.
    const firstIndex = weeks.length - length;
    assert.equal(
      snapshot.values['VWAP@E'] !== undefined,
      firstIndex < latestReport,
      `tail ${length}`,
    );
    if (snapshot.values['VWAP@E'] === undefined) continue;
    written += 1;
    assertClose(snapshot.values['VWAP@E'], accumulateFrom(weeks, latestReport), `tail ${length}`);
    assertClose(
      snapshot.previousValues['VWAP@E'],
      accumulateFrom(weeks.slice(0, -1), latestReport),
      `tail ${length} previous`,
    );
  }
  assert.ok(written > 5);
});

test('exchange period keys follow the New York week and month', () => {
  // Sunday 23:30 New York is still the week before; the UTC date is already Monday.
  const sundayNight = Date.parse('2026-03-02T04:30:00Z');
  const mondayOpen = Date.parse('2026-03-02T14:30:00Z');
  assert.ok(
    getExchangePeriodKey(sundayNight, 'week', NEW_YORK) <
      getExchangePeriodKey(mondayOpen, 'week', NEW_YORK),
  );
  assert.equal(
    getExchangePeriodKey(Date.parse('2026-03-01T05:00:00Z'), 'month', NEW_YORK),
    getExchangePeriodKey(Date.parse('2026-03-31T19:00:00Z'), 'month', NEW_YORK),
  );
  assert.equal(
    getExchangePeriodKey(Date.parse('2026-03-01T04:30:00Z'), 'month', NEW_YORK),
    getExchangePeriodKey(Date.parse('2026-02-10T15:00:00Z'), 'month', NEW_YORK),
    'Feb 28 23:30 New York is still February',
  );
});

/** The bar a value's accumulation started on: the start whose VWAP to the last bar reproduces it. */
const findAccumulationStart = (candles: readonly Candle[], value: number | null | undefined) =>
  candles.findIndex(
    (_, start) =>
      typeof value === 'number' &&
      Math.abs(accumulateFrom(candles, start) - value) <= Math.abs(value) * 1e-12,
  );

test('the chart engine and the scanner writer restart Earnings on the same weekly and monthly bar', () => {
  const weeks = periodBars(mondaysFrom('2026-06-01', 12));
  const months = periodBars([
    '2026-02-01',
    '2026-03-01',
    '2026-04-01',
    '2026-05-01',
    '2026-06-01',
    '2026-07-01',
    '2026-08-01',
    '2026-09-01',
  ]);
  // A weekly bar closes on its Friday and a monthly bar on its last weekday, so a Wednesday release
  // restarts its own bar and a Saturday release the next one. 2026-05-29 is May's last weekday.
  const weekly = { bars: weeks, chartTimeframe: '1w', barPeriod: 'week' } as const;
  const monthly = { bars: months, chartTimeframe: '1M', barPeriod: 'month' } as const;
  const cases = [
    { ...weekly, release: '2026-07-29', resetOn: '2026-07-27' },
    { ...weekly, release: '2026-08-01', resetOn: '2026-08-03' },
    { ...monthly, release: '2026-07-15', resetOn: '2026-07-01' },
    { ...monthly, release: '2026-05-30', resetOn: '2026-06-01' },
  ];

  for (const { bars, chartTimeframe, barPeriod, release, resetOn } of cases) {
    const label = `${chartTimeframe}, release ${release}`;
    const resetIndex = bars.findIndex(
      (candle) => formatExchangeDate(candle.time, NEW_YORK) === resetOn,
    );
    assert.ok(resetIndex > 0 && resetIndex < bars.length - 1, label);

    const chart = calculateVwapIndicatorSeries(
      bars,
      { vwapAnchor: 'earnings' },
      { timeZone: NEW_YORK, chartTimeframe, eventDates: { earnings: [release] } },
    );
    // Released after the close, 16:30 New York.
    const scanner = scannerVwapSnapshotValues(bars, {
      timeZone: NEW_YORK,
      isCompleteHistory: true,
      earningsTime: Date.parse(`${release}T20:30:00Z`),
      barPeriod,
    });

    assert.equal(findAccumulationStart(bars, chart.vwap.at(-1)), resetIndex, `${label}: chart`);
    assert.equal(
      findAccumulationStart(bars, scanner.values['VWAP@E']),
      resetIndex,
      `${label}: scanner`,
    );
    assert.equal(scanner.values['VWAP@E'], chart.vwap.at(-1), `${label}: latest bar`);
    assert.equal(scanner.previousValues['VWAP@E'], chart.vwap.at(-2), `${label}: previous bar`);
  }
});
