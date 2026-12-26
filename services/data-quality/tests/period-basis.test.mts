import assert from 'node:assert/strict';
import { test } from 'node:test';
import { findLeftBehindPeriods } from '../src/period-basis.ts';
import type { SourcedCandle } from '../../market-data/src/types.ts';

const DAY = 86_400_000;
type Provider = SourcedCandle['sourceProvider'];

const scaled = (candle: SourcedCandle, factor: number): SourcedCandle => ({
  ...candle,
  open: candle.open * factor,
  high: candle.high * factor,
  low: candle.low * factor,
  close: candle.close * factor,
  volume: candle.volume / factor,
});

/**
 * Five sessions a week from a Monday on, drifting by a tenth of a percent a day. Tuesday holds the
 * week's high and Wednesday its low.
 */
const sessionsFrom = (monday: string, weeks: number, price: number): SourcedCandle[] =>
  Array.from({ length: weeks * 5 }, (_, index) => {
    const open = price * 1.001 ** index;
    return {
      time: Date.parse(`${monday}T14:30:00Z`) + (Math.floor(index / 5) * 7 + (index % 5)) * DAY,
      open,
      high: open * (index % 5 === 1 ? 1.05 : 1.02),
      low: open * (index % 5 === 2 ? 0.95 : 0.98),
      close: open * 1.001,
      volume: 1_000,
      sourceProvider: 'alpaca_sip',
    };
  });

/** The bars of those sessions, keyed at New York midnight of the period's first date as stored. */
const barsOf = (
  days: readonly SourcedCandle[],
  sourceProvider: Provider = 'alpaca_sip',
  interval: '1w' | '1M' = '1w',
): SourcedCandle[] => {
  const bars = new Map<string, SourcedCandle>();
  for (const day of days) {
    const date = new Date(day.time);
    if (interval === '1w') date.setUTCDate(date.getUTCDate() - ((date.getUTCDay() + 6) % 7));
    else date.setUTCDate(1);
    const key = `${date.toISOString().slice(0, 10)}T05:00:00Z`;
    const bar = bars.get(key) ?? { ...day, volume: 0 };
    bars.set(key, {
      time: Date.parse(key),
      open: bar.open,
      high: Math.max(bar.high, day.high),
      low: Math.min(bar.low, day.low),
      close: day.close,
      volume: bar.volume + day.volume,
      sourceProvider,
    });
  }
  return [...bars.values()];
};

/** Runs the rule on the lake's days and today's answer for them, and records what it asked for. */
const find = async (
  stored: readonly SourcedCandle[],
  served: readonly SourcedCandle[],
  lakeDays: readonly SourcedCandle[],
  currentDays: readonly SourcedCandle[] | null,
  interval: '1w' | '1M' = '1w',
) => {
  const reads: number[] = [];
  const requests: [number, number][] = [];
  const found = await findLeftBehindPeriods(interval, stored, served, {
    read: async (start) => {
      reads.push(start);
      return lakeDays.filter(({ time }) => time >= start);
    },
    fetch: async (start, end) => {
      requests.push([start, end]);
      return (
        currentDays && {
          days: currentDays.filter(({ time }) => time >= start && time <= end),
          prices: currentDays,
        }
      );
    },
  });
  return { found, reads, requests };
};

const NOTHING = { replacedTimes: [], rebuilt: [] };

test("Yahoo's bar for a disputed week replaces a SIP one its days have left behind", async () => {
  // CIGL after its 1:15: two weeks stayed at a fifteenth of their days' prices.
  const days = sessionsFrom('2026-08-03', 12, 7.5);
  const right = barsOf(days);
  const served = barsOf(days, 'yahoo');
  const stored = right.map((bar, index) => ([1, 9].includes(index) ? scaled(bar, 1 / 15) : bar));
  const { found, reads, requests } = await find(stored, served, days, days);
  assert.deepEqual(found, { replacedTimes: [stored[1]!.time, stored[9]!.time], rebuilt: [] });
  // From the first of them to the last, and no further.
  assert.deepEqual(reads, [Date.parse('2026-08-10T00:00:00Z')]);
  assert.deepEqual(requests, [
    [Date.parse('2026-08-10T00:00:00Z'), Date.parse('2026-10-11T15:00:00Z')],
  ]);

  // A week the split fell in opens on the old price and closes on the new one, or the other way.
  for (const half of [{ open: right[4]!.open / 15 }, { close: right[4]!.close / 15 }]) {
    const mixed = right.map((bar, index) => (index === 4 ? { ...bar, ...half } : bar));
    assert.deepEqual((await find(mixed, served, days, days)).found, {
      replacedTimes: [mixed[4]!.time],
      rebuilt: [],
    });
  }
  // Yahoo's bar is on another price itself, wholly or in part.
  for (const wrong of [
    served.map((bar) => scaled(bar, 5)),
    served.map((bar) => ({ ...bar, close: bar.close * 5 })),
    served.map((bar) => ({ ...bar, high: bar.high * 5 })),
    served.map((bar) => ({ ...bar, low: bar.low / 5 })),
  ]) {
    assert.deepEqual((await find(stored, wrong, days, days)).found, NOTHING);
  }
  // Without Yahoo's bar the lake's days would make it, and one of them is still on the old price.
  const wednesday = days.map((day, index) => (index === 7 ? scaled(day, 1 / 15) : day));
  assert.deepEqual((await find([stored[1]!], [], wednesday, days)).found, NOTHING);
});

test('a bar stays where the market moved back by the factor between it and its days', async () => {
  // Weeks at 10 beside days at 350: both providers applied a 1:35 that did not happen, and the price
  // since then runs on from 10. Yahoo need not record it.
  const before = sessionsFrom('2026-05-04', 4, 10);
  const since = sessionsFrom('2026-06-01', 2, 10.2);
  const stored = barsOf(before);
  const wrong = before.map((day) => scaled(day, 35));
  const answer = [...wrong, ...since];
  assert.deepEqual((await find(stored, barsOf(wrong, 'yahoo'), wrong, answer)).found, NOTHING);
  assert.deepEqual((await find(stored, [], wrong, answer)).found, NOTHING);
  // A day without a trade repeats the old price: the step is from the last trade before it.
  const still = { ...since[0]!, open: 350, high: 350, low: 350, close: 350, volume: 0 };
  assert.deepEqual(
    (await find(stored, [], wrong, [...wrong, still, ...since.slice(1)])).found,
    NOTHING,
  );
  // After a split that happened the price runs on from the days, also over a fall by half.
  for (const factor of [35, 17]) {
    const after = [...wrong, ...since.map((day) => scaled(day, factor))];
    const { found } = await find(stored, barsOf(wrong, 'yahoo'), wrong, after);
    assert.equal(found!.replacedTimes.length, stored.length, String(factor));
  }
});

test('weeks and months Yahoo no longer serves are rebuilt from the days that moved without them', async () => {
  // PASG: Yahoo serves it from 2026-07-17 on, and its older weeks stayed at a sixth. The one further
  // back stands alone.
  const days = sessionsFrom('2026-05-04', 20, 27);
  for (const interval of ['1w', '1M'] as const) {
    const right = barsOf(days, 'alpaca_sip', interval);
    const isOff = (index: number): boolean =>
      index === 0 || (index > 1 && index < right.length - 2);
    const stored = right.map((bar, index) => (isOff(index) ? scaled(bar, 1 / 6) : bar));
    const served = barsOf(days, 'yahoo', interval).slice(-2);
    const { found } = await find(stored, served, days, days, interval);
    // They rank as SIP's, like the stored ones, so nothing is deleted for them.
    assert.deepEqual(found, {
      replacedTimes: [],
      rebuilt: right.filter((_, index) => isOff(index)),
    });
  }
});

test('a bar whose days only SIP serves is left to the stored series', async () => {
  // HKIT, renamed: 40 months at 25 times their days. BSFC's answer looks the same, and there the days
  // are wrong. The upsert tells them apart (selectHeldBackPeriods).
  const days = sessionsFrom('2026-01-05', 20, 27);
  const right = barsOf(days, 'alpaca_sip', '1M');
  const stored = right.map((bar) => scaled(bar, 25));
  // Yahoo holds the days from the middle of March on.
  const today = days.map((day) =>
    day.time < Date.parse('2026-03-16') ? { ...day, isUnproven: true as const } : day,
  );
  const { found } = await find(stored, [], days, today, '1M');
  assert.deepEqual(found!.replacedTimes, []);
  assert.deepEqual(
    found!.rebuilt,
    right.map((bar, index) => (index < 3 ? { ...bar, isUnproven: true, isDisputed: true } : bar)),
  );
  // The stored bars cannot judge a spin-off's factor (SKYD). Those follow the days.
  const beforeSpinOff = right.map((bar) => scaled(bar, 1 / 0.85));
  assert.deepEqual((await find(beforeSpinOff, [], days, today, '1M')).found!.rebuilt, right);
});

test("a rebuilt bar ranks as SIP's whatever provider its days came from", async () => {
  // As a settled week does whose refused SIP days are Yahoo's.
  const days = sessionsFrom('2026-05-04', 3, 27);
  const stored = barsOf(days).map((bar) => scaled(bar, 1 / 6));
  const mixed = days.map((day, index): SourcedCandle => {
    if (index === 0) return { ...day, sourceProvider: 'legacy' };
    return index === 9 ? { ...day, sourceProvider: 'yahoo' } : day;
  });
  assert.deepEqual((await find(stored, [], mixed, days)).found!.rebuilt, barsOf(days));
});

test('right weeks stay where the days of the lake are the ones left behind', async () => {
  // TOVX, had Yahoo cut its history before a walk reached its days: 319 right weeks beside them, and
  // VRME, where Yahoo has not applied the split either and its bars agree with the wrong days.
  const today = sessionsFrom('2026-05-04', 20, 27);
  const behind = today.map((day, index) => (index < 80 ? scaled(day, 1 / 10) : day));
  const right = barsOf(today);
  for (const served of [[], barsOf(today, 'yahoo').slice(-1), barsOf(behind, 'yahoo')]) {
    assert.deepEqual((await find(right, served, behind, today)).found, NOTHING);
    // A few weeks are as far behind as the days: they go with them.
    const mixed = right.map((bar, index) => ([5, 9, 10].includes(index) ? scaled(bar, 0.1) : bar));
    assert.deepEqual((await find(mixed, served, behind, today)).found, NOTHING);
    // INM and HENI: no provider serves those days any more. One they contradict each other on is no
    // answer.
    assert.deepEqual((await find(right, served, behind, today.slice(80))).found, NOTHING);
    const disputed = behind.map((day) => ({
      ...day,
      isUnproven: true as const,
      isDisputed: true as const,
    }));
    assert.deepEqual((await find(right, served, behind, disputed)).found, NOTHING);
  }
});

test('a day the lake lacks at either end of a period is no reason to replace its bar', async () => {
  // The stock moves a fifth on the first and on the last day of the week, and the lake lacks one.
  const [monday, ...rest] = sessionsFrom('2026-08-03', 1, 30);
  const today = [scaled(monday!, 0.8), ...rest.slice(0, 3), scaled(rest[3]!, 1.2)];
  const right = barsOf(today);
  for (const lakeDays of [today.slice(1), today.slice(0, 4)]) {
    const { found, requests } = await find(right, [], lakeDays, today);
    assert.deepEqual([found, requests.length], [NOTHING, 1]);
  }
});

test('the days are read and asked for only where a bar cannot be told right without them', async () => {
  const days = sessionsFrom('2026-05-04', 12, 27);
  const right = barsOf(days);
  const old = right.map((bar) => scaled(bar, 1 / 6));
  const yahoo = barsOf(days, 'yahoo');
  const asYahoo = old.map((bar) => ({ ...bar, sourceProvider: 'yahoo' as const }));
  // The provider confirms the stored bars, or the ordinary write replaces them.
  for (const [stored, served] of [
    [right, yahoo],
    [old, right],
    [asYahoo, yahoo],
    // FIEE: SIP's days have no say over a bar that is not theirs, whether Yahoo still serves it or not.
    [asYahoo, []],
    [[], yahoo],
  ] as const) {
    const { found, reads, requests } = await find(stored, served, days, days);
    assert.deepEqual([found, reads, requests], [NOTHING, [], []]);
  }
  // Yahoo has dropped them, and they are on their days' price, or there are no days.
  for (const lakeDays of [days, []]) {
    const { found, reads, requests } = await find(right, [], lakeDays, days);
    assert.deepEqual(found, NOTHING);
    assert.deepEqual([reads.length, requests.length], [1, 0]);
  }
  // Only the later ones are off: the older days are not asked for.
  const later = right.map((bar, index) => (index < 4 ? bar : scaled(bar, 1 / 6)));
  assert.deepEqual((await find(later, [], days, days)).requests, [
    [Date.parse('2026-06-01T00:00:00Z'), Date.parse('2026-07-26T15:00:00Z')],
  ]);
  // The providers did not answer.
  assert.equal((await find(old, yahoo, days, null)).found, null);
});
