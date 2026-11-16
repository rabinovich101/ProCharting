// The scanner's anchored VWAP keys and the snapshot writer that fills them.
//
// Only the source TradingView defaults to, (H + L + C)/3, is stored: every price source is linear
// in O/H/L/C, but the band needs a second moment per source, so eight sources would cost eight
// times the keys for a choice the chart's legend rarely changes. Bands are not stored either: a
// band is `vwap +- basis * multiplier`, so the average and its standard deviation answer every
// Bands Calculation Mode and every multiplier at evaluation time (`resolveScannerVwapValue`).
//
// The bare `VWAP` key predates this file and is still written by `computeSeriesMetrics`
// (`calculateVwapValues`, UTC-day sessions); this writer adds everything else.

import { DAY_MS, type Candle } from './indicators.ts';
import {
  calculateAnchoredVwap,
  getCalendarPeriodKey,
  markPeriodStarts,
  resolveBarCloseDays,
  resolveExchangeDays,
  type VwapAnchor,
  type VwapBarPeriod,
} from './vwap.ts';

/**
 * The anchors a scanner filter may name. Dividends and Splits are absent because the lake holds
 * no dividend or split history, so no snapshot could ever answer them.
 */
export const SCANNER_VWAP_ANCHORS = [
  'session',
  'week',
  'month',
  'quarter',
  'year',
  'decade',
  'century',
  'earnings',
] as const satisfies readonly VwapAnchor[];
export type ScannerVwapAnchor = (typeof SCANNER_VWAP_ANCHORS)[number];

export const isScannerVwapAnchor = (value: unknown): value is ScannerVwapAnchor =>
  (SCANNER_VWAP_ANCHORS as readonly unknown[]).includes(value);

/**
 * Session carries no suffix, so its average is the bare `VWAP` key every saved filter already
 * names. `|` and `[` are reserved by the column grammar (`parseTechnicalColumn`), `@` is not.
 */
const SCANNER_VWAP_ANCHOR_SUFFIXES: Record<ScannerVwapAnchor, string> = {
  session: '',
  week: '@W',
  month: '@M',
  quarter: '@Q',
  year: '@Y',
  decade: '@10Y',
  century: '@100Y',
  earnings: '@E',
};

/** The average itself, or the volume-weighted standard deviation the bands are built from. */
export type ScannerVwapStatistic = 'average' | 'deviation';

/** The snapshot key of one statistic under one anchor: `VWAP`, `VWAP.sd`, `VWAP@Y`, `VWAP.sd@Y`. */
export const scannerVwapKey = (
  anchor: ScannerVwapAnchor,
  statistic: ScannerVwapStatistic,
): string =>
  `${statistic === 'deviation' ? 'VWAP.sd' : 'VWAP'}${SCANNER_VWAP_ANCHOR_SUFFIXES[anchor]}`;

/**
 * Written on every row this writer ran on, whether or not any anchor had enough history.
 *
 * It separates "this row was computed and the anchor is out of its reach" from "this row was
 * written by an older algo version and has not been recomputed yet", which a missing value alone
 * cannot. During the rebuild after a version bump every row is the second kind, and a filter on a
 * new key would otherwise match nobody without saying why.
 */
export const SCANNER_VWAP_READY_KEY = 'VWAPOK';

/**
 * Written on daily rows: whether the stored daily series reaches the listing's first bar, as the
 * lake's listing-inception marker proves. 1 when it does; 0 when the lake has not proven it yet;
 * -1 when it never can, because the listing predates the lake's first storable candle (1970). A row
 * at -1 has no All-time levels and never will, so an All-time chip discloses it rather than waiting.
 */
export const SCANNER_FROM_LISTING_KEY = 'FROMLISTING';

/**
 * The marker that an anchor's value on this bar waits on lake history: its period opens at or
 * before the tail's first bar, and the lake could still prove or extend that history. Written in
 * `values` for the latest bar and in `previous_values` for the bar before it, only where the
 * snapshot was told the gap can close (`markHistoryWaits`). A scan counts such a row as incomplete
 * rather than as one the condition cannot match.
 */
export const scannerVwapWaitKey = (anchor: ScannerVwapAnchor): string =>
  `VWAPWAIT${SCANNER_VWAP_ANCHOR_SUFFIXES[anchor]}`;

export interface ScannerVwapSnapshotContext {
  /** IANA zone of the venue's exchange. Sessions and calendar periods follow its local dates. */
  timeZone: string;
  /**
   * The bars are the instrument's whole history, so the first one opens every period, as Pine's
   * `na(src[1])` does. False for a tail cut by a read limit or by a provider's retention window.
   */
  isCompleteHistory: boolean;
  /**
   * The tail is everything stored and only the lake's proof of the listing is missing, so a period
   * opening at or before its first bar waits on history rather than being out of reach for good:
   * write `scannerVwapWaitKey` for it. False for a tail cut by a read limit or a provider's
   * retention window, which no lake history extends.
   */
  markHistoryWaits?: boolean;
  /** Epoch milliseconds of the most recent earnings release, when known. */
  earningsTime?: number | null;
  /**
   * Set for native weekly or monthly bars, which are keyed at their period's open but cover the
   * whole period, so a release inside it lands on that bar. Omitted for daily and intraday bars,
   * whose own date is the date they close on.
   */
  barPeriod?: VwapBarPeriod;
}

export interface ScannerVwapSnapshotValues {
  values: Record<string, number>;
  previousValues: Record<string, number>;
}

const exchangeDateFormatters = new Map<string, Intl.DateTimeFormat>();

/** The exchange-local calendar date of an instant, as 'YYYY-MM-DD'. */
export const formatExchangeDate = (time: number, timeZone: string): string => {
  let formatter = exchangeDateFormatters.get(timeZone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    });
    exchangeDateFormatters.set(timeZone, formatter);
  }
  return formatter.format(time);
};

/** Days since 1970-01-01 of an exchange-local 'YYYY-MM-DD' date. */
const parseDay = (date: string): number => Date.parse(`${date}T00:00:00Z`) / DAY_MS;

/**
 * The exchange-local week (its Monday) or month (`year * 12 + month`) an instant falls in. Keys of
 * one period kind order the same way as the periods, so they can be compared.
 */
export const getExchangePeriodKey = (
  time: number,
  period: VwapBarPeriod,
  timeZone: string,
): number => getCalendarPeriodKey(parseDay(formatExchangeDate(time, timeZone)), period);

type ScannerVwapCalendarAnchor = Exclude<ScannerVwapAnchor, 'earnings'>;

/**
 * Which of the last two bars hold the value Pine would plot on the full history.
 *
 * A VWAP accumulates from its period's first bar, so a value is exact only when that bar is inside
 * the tail. The engine starts a period on the tail's first bar whatever happened before it, so a
 * period that opened earlier than the tail looks complete and is not. The two bars are checked
 * separately because the latest bar may itself open a period, leaving the one before it in an older
 * period that began further back.
 */
interface ReachableBars {
  isCurrentReachable: boolean;
  isPreviousReachable: boolean;
}

const findReachableCalendarBars = (
  days: readonly number[],
  anchor: ScannerVwapCalendarAnchor,
  isCompleteHistory: boolean,
): ReachableBars => {
  const last = days.length - 1;
  if (isCompleteHistory) return { isCurrentReachable: true, isPreviousReachable: last >= 1 };
  // The engine's own period starts. The first bar always opens one, so the latest start at or
  // before a bar is 0 when no period opens inside the tail.
  const starts = markPeriodStarts(days, days, anchor, []);
  const currentStart = starts.lastIndexOf(true, last);
  const previousStart = currentStart < last ? currentStart : starts.lastIndexOf(true, last - 1);
  return {
    isCurrentReachable: currentStart >= 1,
    isPreviousReachable: last >= 1 && previousStart >= 1,
  };
};

/**
 * The Earnings anchor restarts on the report's bar: the first bar whose last trading date reaches
 * the release date. An after-close release restarts on its own session, as TradingView plots it,
 * and on weekly and monthly bars the release restarts the bar whose week or month holds it.
 * Returns -1 when the release is after the last bar.
 */
const findEarningsReportBar = (closeDays: readonly number[], eventDay: number): number =>
  closeDays.findIndex((day) => day >= eventDay);

/**
 * Only the most recent release is known, which settles the latest period and nothing before it.
 * On the report bar itself the previous bar belongs to the period of the release before, which is
 * unknown, so that value is left out rather than accumulated across the report.
 */
const findReachableEarningsBars = (
  reportBar: number,
  last: number,
  isCompleteHistory: boolean,
): ReachableBars => {
  if (reportBar === -1) return { isCurrentReachable: false, isPreviousReachable: false };
  // A release on or before the first bar: the engine accumulates from that bar, which is Pine's
  // answer only when nothing earlier exists.
  if (reportBar === 0) {
    return {
      isCurrentReachable: isCompleteHistory,
      isPreviousReachable: isCompleteHistory && last >= 1,
    };
  }
  return { isCurrentReachable: true, isPreviousReachable: reportBar <= last - 1 };
};

const putFinite = (
  target: Record<string, number>,
  key: string,
  value: number | null | undefined,
): void => {
  if (typeof value === 'number' && Number.isFinite(value)) target[key] = value;
};

/**
 * Every anchored VWAP key one snapshot row carries, for its latest and previous bar.
 *
 * Session writes only its standard deviation: the average is the bare `VWAP` the base metrics
 * already hold, and on the regular-session bars the lake stores the UTC day and the exchange day
 * are the same session, so the two accumulations agree. Earnings is written only when a release
 * date is supplied. `SCANNER_VWAP_READY_KEY` is always written.
 */
export const scannerVwapSnapshotValues = (
  candles: readonly Candle[],
  context: ScannerVwapSnapshotContext,
): ScannerVwapSnapshotValues => {
  const values: Record<string, number> = { [SCANNER_VWAP_READY_KEY]: 1 };
  const previousValues: Record<string, number> = {};
  if (candles.length === 0) return { values, previousValues };

  // Read through the engine's own exchange calendar, so both sides agree on every date.
  const days = resolveExchangeDays(candles, context.timeZone);
  const last = candles.length - 1;
  const earningsDate =
    typeof context.earningsTime === 'number' && Number.isFinite(context.earningsTime)
      ? formatExchangeDate(context.earningsTime, context.timeZone)
      : null;
  const earningsReportBar =
    earningsDate === null
      ? null
      : findEarningsReportBar(resolveBarCloseDays(days, context.barPeriod), parseDay(earningsDate));

  for (const anchor of SCANNER_VWAP_ANCHORS) {
    let reachable: ReachableBars;
    // The bars whose period opens at or before the tail's first bar, which only history answers.
    let waits: { current: boolean; previous: boolean };
    if (anchor === 'earnings') {
      if (earningsReportBar === null) continue;
      reachable = findReachableEarningsBars(earningsReportBar, last, context.isCompleteHistory);
      // A release on or before the first bar. The bar before the report belongs to the release
      // before it, which is unknown however deep the history, so it never waits.
      waits = { current: earningsReportBar === 0 && !context.isCompleteHistory, previous: false };
    } else {
      reachable = findReachableCalendarBars(days, anchor, context.isCompleteHistory);
      waits = {
        current: !reachable.isCurrentReachable,
        previous: last >= 1 && !reachable.isPreviousReachable,
      };
    }
    if (context.markHistoryWaits) {
      if (waits.current) values[scannerVwapWaitKey(anchor)] = 1;
      if (waits.previous) previousValues[scannerVwapWaitKey(anchor)] = 1;
    }
    if (!reachable.isCurrentReachable && !reachable.isPreviousReachable) continue;

    const series = calculateAnchoredVwap(candles, {
      source: 'hlc3',
      anchor,
      timeZone: context.timeZone,
      // The same close dates as above, so the engine restarts on `earningsReportBar`.
      barPeriod: context.barPeriod,
      ...(anchor === 'earnings' && earningsDate !== null ? { eventDates: [earningsDate] } : {}),
    });
    const averageKey = scannerVwapKey(anchor, 'average');
    const deviationKey = scannerVwapKey(anchor, 'deviation');
    // Session's average is the bare key `computeSeriesMetrics` writes; see the note above.
    const writesAverage = anchor !== 'session';
    if (reachable.isCurrentReachable) {
      if (writesAverage) putFinite(values, averageKey, series.vwap[last]);
      putFinite(values, deviationKey, series.stdev[last]);
    }
    if (reachable.isPreviousReachable && last >= 1) {
      if (writesAverage) putFinite(previousValues, averageKey, series.vwap[last - 1]);
      putFinite(previousValues, deviationKey, series.stdev[last - 1]);
    }
  }

  return { values, previousValues };
};
