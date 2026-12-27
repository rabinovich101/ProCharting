import { canonicalPeriodOpen } from '../../market-data/src/intervals.ts';
import type { Candle, SourcedCandle } from '../../market-data/src/types.ts';
import {
  isSamePriceBasis,
  isSpinOffFactor,
  isSplitFactor,
} from '../../market-data/src/upstream/sip-basis.ts';
import { periodDailyEnd, type ProvenDays } from '../../market-data/src/upstream/stocks.ts';

/**
 * Weeks and months left on an old price after their days moved.
 *
 * After a split the audit rewrites a stock's days from the providers, then its weeks and months. Two
 * kinds of those used to stay behind, as candles at a fraction of the price beside them:
 *
 * - Disputed ones. The provider's bar for a period in which SIP and Yahoo disagree on an extreme is
 *   Yahoo's, which the upsert never puts over a stored SIP one. A reverse split makes such periods,
 *   because it multiplies Yahoo's whole-cent rounding: after CIGL's 1:15 its week of 2026-08-10
 *   stayed at 0.506 beside days of 7.59.
 * - Ones Yahoo no longer serves. It cuts the history of a stock that leaves its exchange: PASG's
 *   starts on 2026-07-17, so 311 older weeks stayed at a sixth of their days after its 1:6.
 *
 * A third kind is on the right price and lacks trades. SIP completes old days later (NYSE stocks on five
 * sessions of 2021-22). The daily walk corrects such a day, but a week Yahoo no longer serves kept the
 * volume of the short one (LEG, AES, AVB, ATKR). See `isShortOfDays` for what has to hold.
 *
 * The lake's days alone do not show it, because they can be the ones left behind: TOVX's weeks were
 * right beside days no walk had reached yet. So the providers are asked for those days again. A week
 * is wrong where their answer and the lake's days agree with each other and not with it. Only a SIP
 * bar is questioned: it was made of SIP's days, so SIP's days of today can correct it. They have no
 * say over a Yahoo bar: FIEE's days of 2020-2023 are another instrument's, beside right weeks.
 */
export interface LeftBehindPeriods {
  /** Times of the stored SIP bars that give way to Yahoo's served ones, which rank below them. */
  replacedTimes: number[];
  /** Bars built from the lake's days, for periods the provider does not serve. */
  rebuilt: SourcedCandle[];
}

/** Where a stock's days come from, oldest first. */
export interface DaySources {
  /** The opens of the exchange's sessions in a range; null when the calendar did not answer. */
  fetchSessions(start: number, end: number): Promise<readonly number[] | null>;
  /** The lake's, from `start` on. */
  read(start: number): Promise<SourcedCandle[]>;
  /**
   * The proven days of what the providers serve today from one time to another, and the stock's days up
   * to now; null when they did not answer.
   */
  fetch(start: number, end: number): Promise<ProvenDays | null>;
}

/** How far an open or close may move by rounding: less than any split or spin-off moves it. */
const SAME_PRICE_TOLERANCE = 0.001;

const isUnmoved = (left: number, right: number): boolean =>
  Math.abs(left / right - 1) <= SAME_PRICE_TOLERANCE;

const sumVolume = (days: readonly Candle[]): number =>
  days.reduce((sum, { volume }) => sum + volume, 0);

/**
 * Whether a stored bar is the bar of its SIP days with trades missing: the same open and close, a range
 * inside theirs, and less volume. An unmoved open and close show that the price basis is the stored one.
 *
 * A bar with exactly the volume of its last days was made without the first ones. They can be from
 * before the listing, or of another company that had the ticker, so it stays.
 */
const isShortOfDays = (bar: Candle, own: Candle, days: readonly SourcedCandle[]): boolean =>
  days.every(({ sourceProvider }) => sourceProvider === 'alpaca_sip') &&
  isUnmoved(bar.open, own.open) &&
  isUnmoved(bar.close, own.close) &&
  bar.high <= own.high &&
  bar.low >= own.low &&
  bar.volume < own.volume &&
  !days.some((_, index) => index > 0 && sumVolume(days.slice(index)) === bar.volume);

/** Whether SIP serves exactly the days the lake holds, undisputed. */
const isServedAlike = (
  days: readonly SourcedCandle[],
  currentDays: readonly SourcedCandle[],
): boolean =>
  days.length === currentDays.length &&
  days.every((day, index) => {
    const current = currentDays[index]!;
    return (
      current.sourceProvider === 'alpaca_sip' &&
      !current.isDisputed &&
      (['time', 'open', 'high', 'low', 'close', 'volume'] as const).every(
        (field) => day[field] === current[field],
      )
    );
  });

/** One bar per week or month from daily ones, keyed by the period's UTC open. */
const foldDays = (
  days: readonly SourcedCandle[],
  interval: '1w' | '1M',
): Map<number, Pick<SourcedCandle, keyof Candle | 'isUnproven'>> => {
  const bars = new Map<number, Pick<SourcedCandle, keyof Candle | 'isUnproven'>>();
  for (const day of days) {
    const time = canonicalPeriodOpen(day.time, interval);
    const bar = bars.get(time) ?? { ...day, volume: 0 };
    bars.set(time, {
      time,
      open: bar.open,
      high: Math.max(bar.high, day.high),
      low: Math.min(bar.low, day.low),
      close: day.close,
      volume: bar.volume + day.volume,
      ...(bar.isUnproven || day.isUnproven ? { isUnproven: true } : {}),
    });
  }
  return bars;
};

const groupByPeriod = (
  days: readonly SourcedCandle[],
  interval: '1w' | '1M',
): Map<number, SourcedCandle[]> => {
  const groups = new Map<number, SourcedCandle[]>();
  for (const day of days) {
    const period = canonicalPeriodOpen(day.time, interval);
    const group = groups.get(period);
    if (group) group.push(day);
    else groups.set(period, [day]);
  }
  return groups;
};

/** Whether two bars of one period open and close on the same price basis. */
export const isSamePriceBar = (left: Candle, right: Candle): boolean =>
  isSamePriceBasis(left.open, right.open) && isSamePriceBasis(left.close, right.close);

/** Whether the high and the low of two bars of one period are on the same price basis as well. */
const isSamePriceRange = (left: Candle, right: Candle): boolean =>
  isSamePriceBar(left, right) &&
  isSamePriceBasis(left.high, right.high) &&
  isSamePriceBasis(left.low, right.low);

/**
 * Whether the market moved back by the factor between a stored bar and its days, in one step since it
 * began: then the stored price is the one that runs on, and the days carry an adjustment that did not
 * happen. Yahoo need not record it. A step counts within a quarter of a split-sized factor.
 */
const isRefutedByMarket = (stored: Candle, own: Candle, prices: readonly Candle[]): boolean => {
  const factors = [Math.log(own.open / stored.open), Math.log(own.close / stored.close)].filter(
    isSplitFactor,
  );
  const days = prices.filter(
    ({ time, open, close }) => time >= stored.time && open > 0 && close > 0,
  );
  return days.some((day, index) => {
    const step = index > 0 ? Math.log(day.open / days[index - 1]!.close) : 0;
    return factors.some((factor) => Math.abs(step + factor) <= Math.abs(factor) / 4);
  });
};

/**
 * The stored settled weeks or months (oldest first) that a split left behind their days, and the bars
 * that replace those the provider does not serve; null when the providers could not say.
 *
 * Most audits end without a read of the days, and most of the others without a request: only a stored
 * bar the ordinary write cannot move, and that is off its days, needs the providers. One that is only
 * short of them is rebuilt where the lake holds every session of the period as SIP serves it today.
 */
export const findLeftBehindPeriods = async (
  interval: '1w' | '1M',
  stored: readonly SourcedCandle[],
  served: readonly SourcedCandle[],
  days: DaySources,
): Promise<LeftBehindPeriods | null> => {
  const leftBehind: LeftBehindPeriods = { replacedTimes: [], rebuilt: [] };
  const periodOf = ({ time }: Candle): number => canonicalPeriodOpen(time, interval);
  const servedBars = new Map(served.map((bar) => [periodOf(bar), bar]));
  const unwritable = stored.filter((bar) => {
    if (bar.sourceProvider !== 'alpaca_sip') return false;
    const servedBar = servedBars.get(periodOf(bar));
    if (!servedBar) return true;
    return servedBar.sourceProvider !== 'alpaca_sip' && !isSamePriceBar(bar, servedBar);
  });
  if (unwritable.length === 0) return leftBehind;

  const ownDays = await days.read(periodOf(unwritable[0]!));
  const ownBars = foldDays(ownDays, interval);
  const ownDaysByPeriod = groupByPeriod(ownDays, interval);
  const offPrice = unwritable.filter((bar) => {
    const own = ownBars.get(periodOf(bar));
    return own !== undefined && !isSamePriceBar(bar, own);
  });
  const shortBars = unwritable.filter((bar) => {
    const own = ownBars.get(periodOf(bar));
    return (
      own !== undefined &&
      !servedBars.has(periodOf(bar)) &&
      isShortOfDays(bar, own, ownDaysByPeriod.get(periodOf(bar))!)
    );
  });
  const questionedBars = [...offPrice, ...shortBars].sort((left, right) => left.time - right.time);
  if (questionedBars.length === 0) return leftBehind;

  // Whole periods, so that a day the lake lacks shows as a difference.
  const currentDays = await days.fetch(
    periodOf(questionedBars[0]!),
    periodDailyEnd(periodOf(questionedBars.at(-1)!), interval),
  );
  if (currentDays === null) return null;
  const { days: provenDays, prices } = currentDays;
  // A day the providers contradict each other on (sip-basis.ts) is no answer.
  const currentBars = foldDays(
    provenDays.filter((day) => !day.isDisputed),
    interval,
  );
  for (const bar of offPrice) {
    const own = ownBars.get(periodOf(bar))!;
    const current = currentBars.get(periodOf(bar));
    if (!current || !isSamePriceBar(own, current)) continue;
    const servedBar = servedBars.get(periodOf(bar));
    // The bar that would be written, with its high and low.
    if (!isSamePriceRange(servedBar ?? own, current)) continue;
    if (isRefutedByMarket(bar, own, prices)) continue;
    if (!servedBar) {
      leftBehind.rebuilt.push({
        ...own,
        time: bar.time,
        sourceProvider: 'alpaca_sip',
        // Where SIP alone serves the days, the lake's are its word as well: BSFC's are wrong in both.
        // The upsert then judges the bar against the stored series, like a disputed one. It cannot
        // tell a spin-off's factor, and there the bar follows the days.
        ...(current.isUnproven && !isSpinOffFactor(Math.log(own.close / bar.close))
          ? { isUnproven: true, isDisputed: true }
          : {}),
      });
    } else if (isSamePriceBar(servedBar, own)) {
      leftBehind.replacedTimes.push(bar.time);
    }
  }

  if (shortBars.length === 0) return leftBehind;
  // SIP can serve different rows depending on the end of the request. A change in volume or range
  // needs the same trades in the bounded answer and the one through today.
  const currentDaysByPeriod = groupByPeriod(provenDays, interval);
  const sipDaysByPeriod = groupByPeriod(currentDays.sipCandles, interval);
  const confirmedBars = shortBars.filter((bar) => {
    const period = periodOf(bar);
    const storedDays = ownDaysByPeriod.get(period)!;
    return (
      isServedAlike(storedDays, currentDaysByPeriod.get(period) ?? []) &&
      isServedAlike(storedDays, sipDaysByPeriod.get(period) ?? [])
    );
  });
  if (confirmedBars.length === 0) return leftBehind;
  // A session both lack shows only in the calendar: a halt, a listing week, a day SIP has lost.
  const sessions = await days.fetchSessions(
    periodOf(confirmedBars[0]!),
    periodDailyEnd(periodOf(confirmedBars.at(-1)!), interval),
  );
  if (sessions === null) return null;
  for (const bar of confirmedBars) {
    const heldTimes = ownDaysByPeriod.get(periodOf(bar))!.map(({ time }) => time);
    const sessionTimes = sessions.filter(
      (time) => canonicalPeriodOpen(time, interval) === periodOf(bar),
    );
    if (
      sessionTimes.length !== heldTimes.length ||
      !sessionTimes.every((time) => heldTimes.includes(time))
    )
      continue;
    leftBehind.rebuilt.push({
      ...ownBars.get(periodOf(bar))!,
      time: bar.time,
      sourceProvider: 'alpaca_sip',
    });
  }
  return leftBehind;
};
