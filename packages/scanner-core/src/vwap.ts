// Anchored VWAP with standard-deviation or percentage bands, following TradingView's built-in
// "Volume Weighted Average Price" (STD;VWAP, Pine v6; source saved as
// design/qa/2026-09-26-vwap/tv-vwap-builtin.pine). The chart and the scanner share it, so it has
// no runtime imports outside this package: exchange-local dates come from Intl alone.
//
// The Timeframe input aggregates the chart's own bars (`aggregateTimeframeCandles`). The bucket
// rule is data the caller passes in, and these rules reproduce the app's native bar boundaries:
//
//   Crypto, { timeZone: 'Etc/UTC' }: 1m-12h UTC epoch floors, 1d UTC date, 1w Monday 00:00 UTC,
//   1M UTC calendar month. Matches Binance klines.
//
//   US stocks, { timeZone: 'America/New_York', sessionOpenMinutes: 570 }: 5m/15m/30m epoch floors
//   (09:30 is on a 30-minute boundary); 1h counted from the 09:30 open; 4h/8h/12h are the UTC floor
//   of that session hour, as services/market-data/src/upstream/stocks.ts and
//   app/procharts/app/api/stocks/_lib.ts build them; 1d/1w/1M are the New York date, the Monday
//   week and the calendar month. The session hour is derived only from chart bars of 1h or less:
//   native 4h/8h bars are already keyed at those UTC floors, so they are floored directly.
//
// Only nesting pairs are accepted (`getCalculationTimeframeStatus`): a chart bar must sit inside
// one calculation bar, so 8h -> 12h and 1w -> 1M are refused rather than approximated.
//
// Boundaries match; values match native bars only as far as the provider's shorter bars sum to its
// longer ones (a consolidated daily volume includes prints that regular-session hourly bars omit).
// Not modelled: a trading day that opens the evening before (forex and futures at 17:00 New York)
// and exchange holiday calendars. Session and 1d use the exchange-local calendar date.

import {
  DAY_MS,
  INDICATOR_SOURCE_OPTIONS,
  emptySeries,
  getSourceValue,
  sanitizeFloat,
  sanitizePeriod,
  type Candle,
  type IndicatorSettings,
  type IndicatorSource,
  type Series,
} from './indicators.ts';

export const VWAP_ANCHORS = [
  'session',
  'week',
  'month',
  'quarter',
  'year',
  'decade',
  'century',
  'earnings',
  'dividends',
  'splits',
] as const;
export type VwapAnchor = (typeof VWAP_ANCHORS)[number];

/** Anchors that restart on a corporate event instead of a calendar boundary. */
export const VWAP_EVENT_ANCHORS = ['earnings', 'dividends', 'splits'] as const;
export type VwapEventAnchor = (typeof VWAP_EVENT_ANCHORS)[number];

/** TradingView's Anchor Period labels, also the legend's input text ("VWAP Year"). */
export const VWAP_ANCHOR_LABELS: Record<VwapAnchor, string> = {
  session: 'Session',
  week: 'Week',
  month: 'Month',
  quarter: 'Quarter',
  year: 'Year',
  decade: 'Decade',
  century: 'Century',
  earnings: 'Earnings',
  dividends: 'Dividends',
  splits: 'Splits',
};

export const VWAP_BANDS_MODES = ['stdev', 'percent'] as const;
export type VwapBandsMode = (typeof VWAP_BANDS_MODES)[number];

/** The Timeframe value that computes on the chart's own bars. */
export const VWAP_CHART_TIMEFRAME = 'chart';
/** Largest plot shift either way. Pine's Offset has no bound; this keeps the series allocation sane. */
export const VWAP_MAX_PLOT_OFFSET = 500;
export const VWAP_MAX_BAND_MULTIPLIER = 1e12;

/** Exchange-local event dates, 'YYYY-MM-DD', per event anchor. */
export type VwapEventDates = Partial<Record<VwapEventAnchor, readonly string[]>>;

type VwapSettingKey =
  | 'vwapAnchor'
  | 'source'
  | 'plotOffset'
  | 'vwapBandsMode'
  | 'isVwapBand1Enabled'
  | 'vwapBand1Multiplier'
  | 'isVwapBand2Enabled'
  | 'vwapBand2Multiplier'
  | 'isVwapBand3Enabled'
  | 'vwapBand3Multiplier'
  | 'calculationTimeframe'
  | 'shouldWaitForTimeframeCloses'
  | 'isHiddenOnDailyPlus';

/** TradingView's defaults for every VWAP input. */
export const VWAP_DEFAULT_SETTINGS: Required<Pick<IndicatorSettings, VwapSettingKey>> = {
  vwapAnchor: 'session',
  source: 'hlc3',
  plotOffset: 0,
  vwapBandsMode: 'stdev',
  isVwapBand1Enabled: true,
  vwapBand1Multiplier: 1,
  isVwapBand2Enabled: false,
  vwapBand2Multiplier: 2,
  isVwapBand3Enabled: false,
  vwapBand3Multiplier: 3,
  calculationTimeframe: VWAP_CHART_TIMEFRAME,
  shouldWaitForTimeframeCloses: true,
  isHiddenOnDailyPlus: false,
};

export interface VwapBandSettings {
  isEnabled: boolean;
  multiplier: number;
}

export interface ResolvedVwapSettings {
  anchor: VwapAnchor;
  source: IndicatorSource;
  plotOffset: number;
  bandsMode: VwapBandsMode;
  bands: [VwapBandSettings, VwapBandSettings, VwapBandSettings];
  calculationTimeframe: string;
  shouldWaitForTimeframeCloses: boolean;
  isHiddenOnDailyPlus: boolean;
}

const isVwapAnchor = (value: unknown): value is VwapAnchor =>
  (VWAP_ANCHORS as readonly unknown[]).includes(value);

const isVwapBandsMode = (value: unknown): value is VwapBandsMode =>
  (VWAP_BANDS_MODES as readonly unknown[]).includes(value);

export const isVwapEventAnchor = (anchor: VwapAnchor): anchor is VwapEventAnchor =>
  (VWAP_EVENT_ANCHORS as readonly string[]).includes(anchor);

// ---------------------------------------------------------------------------------------------
// Timeframes

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;

type TimeframeUnit = 'minute' | 'hour' | 'day' | 'week' | 'month';

interface ParsedTimeframe {
  unit: TimeframeUnit;
  count: number;
  /** Nominal length, for ordering only: a month counts as 31 days. */
  durationMs: number;
}

const TIMEFRAME_PATTERN = /^(\d*)([mhHdDwWM])$/;
const DAILY_OR_ABOVE_PATTERN = /^\d*[dDwWM]$/;

/**
 * Chart timeframe strings ('1m', '4h', '1d', '1w', '1M') and TradingView's uppercase forms ('1D',
 * '1W'). Lowercase `m` is minutes and uppercase `M` is months. Multi-day, multi-week and
 * multi-month bars have no native counterpart here and are rejected.
 */
const parseTimeframe = (timeframe: string): ParsedTimeframe | null => {
  const match = timeframe.match(TIMEFRAME_PATTERN);
  if (!match) return null;
  const count = match[1] === '' ? 1 : Number(match[1]);
  if (!Number.isInteger(count) || count < 1) return null;
  switch (match[2]) {
    case 'm':
      return { unit: 'minute', count, durationMs: count * MINUTE_MS };
    case 'h':
    case 'H':
      return { unit: 'hour', count, durationMs: count * HOUR_MS };
    case 'd':
    case 'D':
      return count === 1 ? { unit: 'day', count, durationMs: DAY_MS } : null;
    case 'w':
    case 'W':
      return count === 1 ? { unit: 'week', count, durationMs: 7 * DAY_MS } : null;
    default:
      return count === 1 ? { unit: 'month', count, durationMs: 31 * DAY_MS } : null;
  }
};

/**
 * TradingView's `timeframe.isdwm`: true for daily, weekly and monthly timeframes in either case
 * convention ('1d', '1D', '1w', '1W', '1M'). '1m' is one minute.
 */
export const isDailyOrAboveTimeframe = (timeframe: string): boolean =>
  DAILY_OR_ABOVE_PATTERN.test(timeframe);

const isIntradayUnit = (unit: TimeframeUnit): boolean => unit === 'minute' || unit === 'hour';

/**
 * Whether every chart bar lies inside one bar of the requested timeframe. Intraday bars are epoch
 * floors (or session hours that start on one), so an intraday target must be a whole multiple of
 * the chart's length and a day must be too. A week can straddle a month end, so a month cannot be
 * built from weeks.
 */
const isNestingTimeframe = (chart: ParsedTimeframe, requested: ParsedTimeframe): boolean => {
  if (isIntradayUnit(chart.unit)) {
    if (isIntradayUnit(requested.unit)) return requested.durationMs % chart.durationMs === 0;
    return DAY_MS % chart.durationMs === 0;
  }
  if (chart.unit === 'day') return requested.unit === 'week' || requested.unit === 'month';
  return false;
};

/**
 * - `chart`: compute on the chart's own bars.
 * - `available`: aggregate the chart's bars into this timeframe.
 * - `not-above-chart`: at or below the chart's timeframe, so it cannot be built from its bars.
 * - `not-nesting`: longer, but a chart bar can straddle two of its bars (8h -> 12h, 1w -> 1M).
 * - `unsupported`: not a timeframe this module can bucket ('3D', '45s').
 */
export type CalculationTimeframeStatus =
  | 'chart'
  | 'available'
  | 'not-above-chart'
  | 'not-nesting'
  | 'unsupported';

export const getCalculationTimeframeStatus = (
  calculationTimeframe: string,
  chartTimeframe: string | undefined,
): CalculationTimeframeStatus => {
  if (calculationTimeframe === VWAP_CHART_TIMEFRAME) return 'chart';
  const requested = parseTimeframe(calculationTimeframe);
  if (!requested) return 'unsupported';
  const chart = chartTimeframe === undefined ? null : parseTimeframe(chartTimeframe);
  if (!chart) return 'available';
  if (requested.durationMs <= chart.durationMs) return 'not-above-chart';
  return isNestingTimeframe(chart, requested) ? 'available' : 'not-nesting';
};

/**
 * The timeframe to aggregate to, or null to compute on the chart's own bars. A timeframe that
 * cannot be built exactly from the chart's bars falls back to the chart, like 'chart'.
 */
export const resolveCalculationTimeframe = (
  calculationTimeframe: string,
  chartTimeframe: string | undefined,
): string | null =>
  getCalculationTimeframeStatus(calculationTimeframe, chartTimeframe) === 'available'
    ? calculationTimeframe
    : null;

// ---------------------------------------------------------------------------------------------
// Settings

const resolveBandSettings = (
  isEnabled: boolean | undefined,
  multiplier: number | undefined,
  fallbackEnabled: boolean,
  fallbackMultiplier: number,
): VwapBandSettings => ({
  isEnabled: isEnabled ?? fallbackEnabled,
  multiplier: sanitizeFloat(multiplier, fallbackMultiplier, 0, VWAP_MAX_BAND_MULTIPLIER),
});

const isIndicatorSource = (value: unknown): value is IndicatorSource =>
  (INDICATOR_SOURCE_OPTIONS as readonly unknown[]).includes(value);

/**
 * Fill every VWAP input from sparse persisted settings. Stored settings may be `{}` after a reset
 * or hold only `{ source, color }` from before the anchor existed, and values written by older or
 * foreign clients are not trusted: an unknown anchor, source, mode or timeframe falls back to the
 * default.
 */
export const resolveVwapSettings = (
  settings: IndicatorSettings,
  defaults: IndicatorSettings = VWAP_DEFAULT_SETTINGS,
): ResolvedVwapSettings => {
  const base = VWAP_DEFAULT_SETTINGS;
  const anchor = settings.vwapAnchor ?? defaults.vwapAnchor;
  const source = settings.source ?? defaults.source;
  const bandsMode = settings.vwapBandsMode ?? defaults.vwapBandsMode;
  const timeframe = settings.calculationTimeframe ?? defaults.calculationTimeframe;
  const isKnownTimeframe =
    timeframe !== undefined &&
    (timeframe === VWAP_CHART_TIMEFRAME || parseTimeframe(timeframe) !== null);
  return {
    anchor: isVwapAnchor(anchor) ? anchor : base.vwapAnchor,
    source: isIndicatorSource(source) ? source : base.source,
    // Pine's Offset takes any whole number: negative shifts the plot left.
    plotOffset: sanitizePeriod(
      settings.plotOffset,
      defaults.plotOffset ?? base.plotOffset,
      -VWAP_MAX_PLOT_OFFSET,
      VWAP_MAX_PLOT_OFFSET,
    ),
    bandsMode: isVwapBandsMode(bandsMode) ? bandsMode : base.vwapBandsMode,
    bands: [
      resolveBandSettings(
        settings.isVwapBand1Enabled,
        settings.vwapBand1Multiplier,
        defaults.isVwapBand1Enabled ?? base.isVwapBand1Enabled,
        defaults.vwapBand1Multiplier ?? base.vwapBand1Multiplier,
      ),
      resolveBandSettings(
        settings.isVwapBand2Enabled,
        settings.vwapBand2Multiplier,
        defaults.isVwapBand2Enabled ?? base.isVwapBand2Enabled,
        defaults.vwapBand2Multiplier ?? base.vwapBand2Multiplier,
      ),
      resolveBandSettings(
        settings.isVwapBand3Enabled,
        settings.vwapBand3Multiplier,
        defaults.isVwapBand3Enabled ?? base.isVwapBand3Enabled,
        defaults.vwapBand3Multiplier ?? base.vwapBand3Multiplier,
      ),
    ],
    calculationTimeframe: isKnownTimeframe ? timeframe : VWAP_CHART_TIMEFRAME,
    shouldWaitForTimeframeCloses:
      settings.shouldWaitForTimeframeCloses ??
      defaults.shouldWaitForTimeframeCloses ??
      base.shouldWaitForTimeframeCloses,
    isHiddenOnDailyPlus:
      settings.isHiddenOnDailyPlus ?? defaults.isHiddenOnDailyPlus ?? base.isHiddenOnDailyPlus,
  };
};

// ---------------------------------------------------------------------------------------------
// Exchange-local calendar

const UTC_TIME_ZONES = new Set(['UTC', 'Etc/UTC', 'GMT', 'Etc/GMT']);

/**
 * Every IANA offset and every DST transition falls on a 15-minute boundary, so one offset lookup
 * per 15-minute bucket is exact and a minute pane pays one `Intl` call per 15 bars.
 */
const OFFSET_BUCKET_MS = 15 * MINUTE_MS;
const MAX_CACHED_OFFSETS = 200_000;

/** Milliseconds to add to a UTC instant to read the exchange's wall clock. */
type ExchangeOffsetResolver = (time: number) => number;

const exchangeOffsetResolvers = new Map<string, ExchangeOffsetResolver>();

const readZeroOffset: ExchangeOffsetResolver = () => 0;

const createExchangeOffsetResolver = (timeZone: string): ExchangeOffsetResolver => {
  if (UTC_TIME_ZONES.has(timeZone)) return readZeroOffset;
  let formatter: Intl.DateTimeFormat;
  try {
    formatter = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: 'numeric',
      minute: 'numeric',
    });
  } catch {
    // An unknown zone must not take the chart down; UTC dates are right for crypto.
    return readZeroOffset;
  }
  const offsets = new Map<number, number>();
  return (time) => {
    const bucket = Math.floor(time / OFFSET_BUCKET_MS);
    const cached = offsets.get(bucket);
    if (cached !== undefined) return cached;
    const bucketStart = bucket * OFFSET_BUCKET_MS;
    const wallClock = { year: 0, month: 0, day: 0, hour: 0, minute: 0 };
    for (const part of formatter.formatToParts(bucketStart)) {
      if (part.type in wallClock)
        wallClock[part.type as keyof typeof wallClock] = Number(part.value);
    }
    const offset =
      Date.UTC(
        wallClock.year,
        wallClock.month - 1,
        wallClock.day,
        wallClock.hour,
        wallClock.minute,
      ) - bucketStart;
    if (offsets.size >= MAX_CACHED_OFFSETS) offsets.clear();
    offsets.set(bucket, offset);
    return offset;
  };
};

const getExchangeOffsetResolver = (timeZone = 'Etc/UTC'): ExchangeOffsetResolver => {
  let resolver = exchangeOffsetResolvers.get(timeZone);
  if (!resolver) {
    resolver = createExchangeOffsetResolver(timeZone);
    exchangeOffsetResolvers.set(timeZone, resolver);
  }
  return resolver;
};

/** The exchange-local date of each bar, as days since 1970-01-01. */
export const resolveExchangeDays = (candles: readonly Candle[], timeZone?: string): number[] => {
  const readOffset = getExchangeOffsetResolver(timeZone);
  return candles.map((candle) => Math.floor((candle.time + readOffset(candle.time)) / DAY_MS));
};

/** 1970-01-01 was a Thursday, three days after a Monday. */
const getMondayOf = (day: number): number => day - ((((day + 3) % 7) + 7) % 7);

const getCalendarMonth = (day: number): { year: number; month: number } => {
  const date = new Date(day * DAY_MS);
  return { year: date.getUTCFullYear(), month: date.getUTCMonth() };
};

/** 1970-01-01 was a Thursday: Sunday is 0 and Saturday 6, as `Date.getUTCDay` counts them. */
const isWeekend = (day: number): boolean => {
  const weekday = (((day + 4) % 7) + 7) % 7;
  return weekday === 0 || weekday === 6;
};

/** The calendar span of a native bar longer than a day: a 1w bar's week or a 1M bar's month. */
export type VwapBarPeriod = 'week' | 'month';

/** The span of one native bar of `timeframe`, or undefined for daily and shorter bars. */
const getBarPeriod = (timeframe: string | undefined): VwapBarPeriod | undefined => {
  const unit = timeframe === undefined ? undefined : parseTimeframe(timeframe)?.unit;
  return unit === 'week' || unit === 'month' ? unit : undefined;
};

/**
 * The last trading date each bar covers, without an exchange holiday calendar: the bar's own date
 * for daily and intraday bars, the Friday of a weekly bar and the last weekday of a monthly bar.
 * Native weekly and monthly bars are keyed at their period's open, so an event inside the period
 * lands on that bar, and one on a weekend lands on the next bar, as it does on daily bars.
 */
export const resolveBarCloseDays = (
  openDays: readonly number[],
  barPeriod: VwapBarPeriod | undefined,
): readonly number[] => {
  if (barPeriod === undefined) return openDays;
  return openDays.map((day) => {
    if (barPeriod === 'week') return getMondayOf(day) + 4;
    const { year, month } = getCalendarMonth(day);
    let lastDay = Date.UTC(year, month + 1, 0) / DAY_MS;
    while (isWeekend(lastDay)) lastDay -= 1;
    return lastDay;
  });
};

const EVENT_DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;

/** Sorted day numbers of the valid 'YYYY-MM-DD' entries; anything else is skipped. */
const parseEventDays = (dates: readonly string[] | undefined): number[] => {
  const days: number[] = [];
  for (const date of dates ?? []) {
    const match = date.match(EVENT_DATE_PATTERN);
    if (!match) continue;
    const time = Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
    if (Number.isFinite(time)) days.push(time / DAY_MS);
  }
  return days.sort((left, right) => left - right);
};

/**
 * The calendar period a date falls in under a calendar anchor: the day itself for Session, the
 * Monday for Week, and a year-based count for the rest. Keys of one anchor order the same way as
 * the periods, so they can be compared.
 */
export const getCalendarPeriodKey = (day: number, anchor: VwapAnchor): number => {
  if (anchor === 'session') return day;
  if (anchor === 'week') return getMondayOf(day);
  const { year, month } = getCalendarMonth(day);
  if (anchor === 'month') return year * 12 + month;
  if (anchor === 'quarter') return year * 4 + Math.floor(month / 3);
  return year;
};

/**
 * Pine's `isNewPeriod` per bar.
 *
 * Calendar anchors compare each bar's opening date with the previous bar's, and the first bar
 * always opens a period (`na(src[1])`). Decade and Century need the year to change into a multiple
 * of 10 or 100, exactly as `timeframe.change("12M") and year % 10 == 0`.
 *
 * Event anchors open a period on the first bar whose closing date reaches the next pending event,
 * so an event on a weekend or holiday lands on the next bar, and several events between two bars
 * open one period. The first bar never opens one: accumulation simply starts there.
 */
export const markPeriodStarts = (
  openDays: readonly number[],
  closeDays: readonly number[],
  anchor: VwapAnchor,
  eventDays: readonly number[],
): boolean[] => {
  const starts = new Array<boolean>(openDays.length).fill(false);
  if (openDays.length === 0) return starts;

  if (isVwapEventAnchor(anchor)) {
    let pending = 0;
    // Events up to the first bar would only restart a period that has not accumulated anything.
    while (pending < eventDays.length && eventDays[pending] <= closeDays[0]) pending += 1;
    for (let index = 1; index < closeDays.length && pending < eventDays.length; index += 1) {
      if (eventDays[pending] > closeDays[index]) continue;
      starts[index] = true;
      while (pending < eventDays.length && eventDays[pending] <= closeDays[index]) pending += 1;
    }
    return starts;
  }

  starts[0] = true;
  const isYearMultipleAnchor = anchor === 'decade' || anchor === 'century';
  const yearDivisor = anchor === 'century' ? 100 : 10;
  let previousKey = getCalendarPeriodKey(openDays[0], anchor);
  for (let index = 1; index < openDays.length; index += 1) {
    const key = getCalendarPeriodKey(openDays[index], anchor);
    starts[index] = key !== previousKey && (!isYearMultipleAnchor || key % yearDivisor === 0);
    previousKey = key;
  }
  return starts;
};

// ---------------------------------------------------------------------------------------------
// VWAP and bands

export interface AnchoredVwapSeries {
  vwap: Series;
  /** Volume-weighted standard deviation of the source since the anchor. */
  stdev: Series;
}

/**
 * Pine's `ta.vwap(src, anchor, 1)` accumulation. The operation order is TradingView's and is
 * load-bearing: `price * price * volume`, evaluated left to right, matches its output bit for bit,
 * while `volume * price * price` misses on 45 of 300 NVDA daily bands, by up to 2.7e-6.
 */
const accumulateAnchoredVwap = (
  candles: readonly Candle[],
  source: IndicatorSource,
  periodStarts: readonly boolean[],
): AnchoredVwapSeries => {
  const vwap = emptySeries(candles.length);
  const stdev = emptySeries(candles.length);
  let sumVolume = 0;
  let sumPriceVolume = 0;
  let sumSquaredPriceVolume = 0;

  for (let index = 0; index < candles.length; index += 1) {
    const candle = candles[index];
    const price = getSourceValue(candle, source);
    const volume = candle.volume;
    if (periodStarts[index]) {
      sumVolume = 0;
      sumPriceVolume = 0;
      sumSquaredPriceVolume = 0;
    }
    sumVolume += volume;
    sumPriceVolume += price * volume;
    sumSquaredPriceVolume += price * price * volume;
    if (!(sumVolume > 0)) continue;

    const average = sumPriceVolume / sumVolume;
    const variance = sumSquaredPriceVolume / sumVolume - average * average;
    vwap[index] = average;
    stdev[index] = Math.sqrt(variance < 0 ? 0 : variance);
  }

  return { vwap, stdev };
};

export interface AnchoredVwapOptions {
  source?: IndicatorSource;
  anchor?: VwapAnchor;
  /** IANA zone of the exchange; calendar anchors follow its local dates. Omitted means UTC. */
  timeZone?: string;
  /** Exchange-local 'YYYY-MM-DD' dates for an event anchor. Without any, it never restarts. */
  eventDates?: readonly string[];
  /** The span of native weekly or monthly bars (`resolveBarCloseDays`); omit for shorter ones. */
  barPeriod?: VwapBarPeriod;
}

/** VWAP and its standard deviation since each anchor, on the given bars. */
export const calculateAnchoredVwap = (
  candles: readonly Candle[],
  options: AnchoredVwapOptions = {},
): AnchoredVwapSeries => {
  const anchor = options.anchor ?? VWAP_DEFAULT_SETTINGS.vwapAnchor;
  const days = resolveExchangeDays(candles, options.timeZone);
  const periodStarts = markPeriodStarts(
    days,
    resolveBarCloseDays(days, options.barPeriod),
    anchor,
    parseEventDays(options.eventDates),
  );
  return accumulateAnchoredVwap(
    candles,
    options.source ?? VWAP_DEFAULT_SETTINGS.source,
    periodStarts,
  );
};

export interface VwapBandValues {
  upper: Series;
  lower: Series;
}

/**
 * One band pair, written as the Pine script writes it. `ta.vwap(src, anchor, 1)` returns the
 * one-deviation upper band, and the script subtracts the average back out to get the distance;
 * that round trip is kept because it changes the low bits TradingView plots.
 */
export const calculateVwapBand = (
  anchored: AnchoredVwapSeries,
  mode: VwapBandsMode,
  multiplier: number,
): VwapBandValues => {
  const upper = emptySeries(anchored.vwap.length);
  const lower = emptySeries(anchored.vwap.length);
  for (let index = 0; index < anchored.vwap.length; index += 1) {
    const average = anchored.vwap[index];
    const deviation = anchored.stdev[index];
    if (average === null || deviation === null) continue;
    const oneDeviationUpper = average + deviation * 1;
    const basis = mode === 'stdev' ? oneDeviationUpper - average : average * 0.01;
    upper[index] = average + basis * multiplier;
    lower[index] = average - basis * multiplier;
  }
  return { upper, lower };
};

// ---------------------------------------------------------------------------------------------
// Calculation timeframe

/** How a venue cuts its bars. See the table at the top of this file. */
export interface CandleBucketRule {
  /** IANA zone of the exchange: 1d, 1w and 1M follow its local calendar. */
  timeZone: string;
  /**
   * Minutes after local midnight when the regular session opens (570 = 09:30). Hours are counted
   * from it. Omit for venues whose hours start on the UTC hour.
   */
  sessionOpenMinutes?: number;
}

export interface TimeframeAggregation {
  /** One bar per bucket. Intraday buckets are keyed at their start, longer ones at their first bar. */
  candles: Candle[];
  /** For each chart bar, the index of the bucket it belongs to. */
  bucketIndexes: number[];
  /** Exchange-local date that opens each bucket (its Monday, its 1st), in days since 1970-01-01. */
  bucketOpenDays: number[];
  /** Exchange-local date of each bucket's last chart bar, in days since 1970-01-01. */
  bucketCloseDays: number[];
}

/**
 * Aggregate chart bars into a longer timeframe with the venue's native bucket boundaries, so a
 * VWAP on the result equals one on the provider's own bars. Bars must be sorted by time. Returns
 * null for a timeframe string that has no native bucket.
 *
 * `chartTimeframe` names the bars' own length. Bars of several hours are already the venue's UTC
 * floors, so they are floored by the target length; without it every bar is read as 1h or less.
 */
export const aggregateTimeframeCandles = (
  candles: readonly Candle[],
  timeframe: string,
  rule: CandleBucketRule,
  chartTimeframe?: string,
): TimeframeAggregation | null => {
  const parsed = parseTimeframe(timeframe);
  if (!parsed) return null;
  const chart = chartTimeframe === undefined ? null : parseTimeframe(chartTimeframe);
  const isMultiHourChart = chart?.unit === 'hour' && chart.count > 1;
  const readOffset = getExchangeOffsetResolver(rule.timeZone);
  const sessionOpenMs =
    rule.sessionOpenMinutes === undefined || isMultiHourChart
      ? undefined
      : rule.sessionOpenMinutes * MINUTE_MS;
  const aggregation: TimeframeAggregation = {
    candles: [],
    bucketIndexes: [],
    bucketOpenDays: [],
    bucketCloseDays: [],
  };
  let previousKey: number | undefined;

  for (const candle of candles) {
    const offset = readOffset(candle.time);
    const day = Math.floor((candle.time + offset) / DAY_MS);
    let key: number;
    let openDay = day;
    let isIntraday = true;
    switch (parsed.unit) {
      case 'minute':
        key = Math.floor(candle.time / parsed.durationMs) * parsed.durationMs;
        break;
      case 'hour': {
        let hourStart = Math.floor(candle.time / HOUR_MS) * HOUR_MS;
        if (sessionOpenMs !== undefined) {
          const wallClock = candle.time + offset;
          const sessionOpen = day * DAY_MS + sessionOpenMs;
          hourStart =
            sessionOpen + Math.floor((wallClock - sessionOpen) / HOUR_MS) * HOUR_MS - offset;
        }
        key =
          parsed.count === 1
            ? hourStart
            : Math.floor(hourStart / parsed.durationMs) * parsed.durationMs;
        break;
      }
      case 'day':
        key = day;
        isIntraday = false;
        break;
      case 'week':
        key = getMondayOf(day);
        openDay = key;
        isIntraday = false;
        break;
      default: {
        const { year, month } = getCalendarMonth(day);
        key = year * 12 + month;
        openDay = Date.UTC(year, month, 1) / DAY_MS;
        isIntraday = false;
      }
    }

    const last = aggregation.candles.at(-1);
    if (last && key === previousKey) {
      last.high = Math.max(last.high, candle.high);
      last.low = Math.min(last.low, candle.low);
      last.close = candle.close;
      last.volume += candle.volume;
      aggregation.bucketCloseDays[aggregation.bucketCloseDays.length - 1] = day;
    } else {
      aggregation.candles.push({ ...candle, time: isIntraday ? key : candle.time });
      aggregation.bucketOpenDays.push(openDay);
      aggregation.bucketCloseDays.push(day);
      previousKey = key;
    }
    aggregation.bucketIndexes.push(aggregation.candles.length - 1);
  }

  return aggregation;
};

/**
 * Map per-bucket values back onto chart bars without lookahead, as `request.security` does with
 * `lookahead_off`. A bucket's value appears on its last chart bar. Before that, the bar is empty
 * when waiting for timeframe closes, and otherwise holds the last completed bucket's value.
 *
 * The final chart bar always shows its bucket's value, completed or still forming: the buckets are
 * built from the chart's own bars, so a forming bucket holds nothing the chart has not shown, and
 * without an exchange calendar a Friday bar cannot tell that it completes its week.
 */
export const mapTimeframeSeries = (
  values: Series,
  bucketIndexes: readonly number[],
  shouldWaitForTimeframeCloses: boolean,
): Series => {
  const mapped = emptySeries(bucketIndexes.length);
  for (let index = 0; index < bucketIndexes.length; index += 1) {
    const bucket = bucketIndexes[index];
    const isBucketClose = index === bucketIndexes.length - 1 || bucketIndexes[index + 1] !== bucket;
    if (isBucketClose) mapped[index] = values[bucket] ?? null;
    else if (!shouldWaitForTimeframeCloses && bucket > 0)
      mapped[index] = values[bucket - 1] ?? null;
  }
  return mapped;
};

/**
 * Pine's plot `offset`, by whole bars. A positive count shifts the plot right: the series grows by
 * that count, and the painter draws the slots past the last candle into the future, as it does for
 * Ichimoku's leading spans. A negative count shifts it left: the length stays the same, the first
 * values fall off the start and the last bars are empty.
 */
export const shiftSeries = (values: Series, barCount: number): Series => {
  if (barCount === 0 || values.length === 0) return values;
  if (barCount > 0) {
    const shifted = emptySeries(values.length + barCount);
    for (let index = 0; index < values.length; index += 1)
      shifted[index + barCount] = values[index];
    return shifted;
  }
  const shifted = emptySeries(values.length);
  for (let index = -barCount; index < values.length; index += 1) {
    shifted[index + barCount] = values[index];
  }
  return shifted;
};

// ---------------------------------------------------------------------------------------------
// Chart indicator

export interface VwapIndicatorContext {
  /** IANA zone of the symbol's exchange. Omitted means UTC, which is right for crypto. */
  timeZone?: string;
  /** Minutes after local midnight when the regular session opens; see `CandleBucketRule`. */
  sessionOpenMinutes?: number;
  /** The pane's timeframe. Without it, Timeframe cannot be validated and Hide never applies. */
  chartTimeframe?: string;
  eventDates?: VwapEventDates;
}

export interface VwapBandSeries extends VwapBandValues {
  isEnabled: boolean;
}

export interface VwapIndicatorSeries {
  vwap: Series;
  /** Bands #1-#3. Disabled bands are computed too, so line indexes never move. */
  bands: [VwapBandSeries, VwapBandSeries, VwapBandSeries];
  /** Hide VWAP on 1D or Above applied: every series is empty. */
  isHiddenByTimeframe: boolean;
  /** The timeframe the values were computed on, or null for the chart's own bars. */
  calculationTimeframe: string | null;
  /** Bars every series is shifted by: the value computed on candle i sits at i + plotOffset. */
  plotOffset: number;
}

/**
 * Every VWAP plot for one pane, already mapped from the calculation timeframe and shifted by the
 * plot offset. Series are `candles.length + max(plotOffset, 0)` long, each its own array.
 */
export const calculateVwapIndicatorSeries = (
  candles: readonly Candle[],
  settings: IndicatorSettings,
  context: VwapIndicatorContext = {},
): VwapIndicatorSeries => {
  const resolved = resolveVwapSettings(settings);
  const calculationTimeframe = resolveCalculationTimeframe(
    resolved.calculationTimeframe,
    context.chartTimeframe,
  );
  const hidingTimeframe = calculationTimeframe ?? context.chartTimeframe;
  const isHiddenByTimeframe =
    resolved.isHiddenOnDailyPlus &&
    hidingTimeframe !== undefined &&
    isDailyOrAboveTimeframe(hidingTimeframe);

  if (isHiddenByTimeframe) {
    const createEmpty = (): Series =>
      emptySeries(candles.length + Math.max(resolved.plotOffset, 0));
    const createEmptyBand = (band: VwapBandSettings): VwapBandSeries => ({
      upper: createEmpty(),
      lower: createEmpty(),
      isEnabled: band.isEnabled,
    });
    return {
      vwap: createEmpty(),
      bands: [
        createEmptyBand(resolved.bands[0]),
        createEmptyBand(resolved.bands[1]),
        createEmptyBand(resolved.bands[2]),
      ],
      isHiddenByTimeframe,
      calculationTimeframe,
      plotOffset: resolved.plotOffset,
    };
  }

  const timeZone = context.timeZone ?? 'Etc/UTC';
  const aggregation =
    calculationTimeframe === null
      ? null
      : aggregateTimeframeCandles(
          candles,
          calculationTimeframe,
          { timeZone, sessionOpenMinutes: context.sessionOpenMinutes },
          context.chartTimeframe,
        );
  const openDays = aggregation?.bucketOpenDays ?? resolveExchangeDays(candles, timeZone);
  // Aggregation only ever groups daily or shorter chart bars (`isNestingTimeframe`), whose own
  // date is the one they close on, so only native weekly and monthly bars need their span.
  const closeDays =
    aggregation?.bucketCloseDays ??
    resolveBarCloseDays(openDays, getBarPeriod(context.chartTimeframe));
  const eventDays = isVwapEventAnchor(resolved.anchor)
    ? parseEventDays(context.eventDates?.[resolved.anchor])
    : [];
  const anchored = accumulateAnchoredVwap(
    aggregation?.candles ?? candles,
    resolved.source,
    markPeriodStarts(openDays, closeDays, resolved.anchor, eventDays),
  );

  const placeOnChart = (values: Series): Series =>
    shiftSeries(
      aggregation
        ? mapTimeframeSeries(
            values,
            aggregation.bucketIndexes,
            resolved.shouldWaitForTimeframeCloses,
          )
        : values,
      resolved.plotOffset,
    );
  const placeBand = (band: VwapBandSettings): VwapBandSeries => {
    const values = calculateVwapBand(anchored, resolved.bandsMode, band.multiplier);
    return {
      upper: placeOnChart(values.upper),
      lower: placeOnChart(values.lower),
      isEnabled: band.isEnabled,
    };
  };

  return {
    vwap: placeOnChart(anchored.vwap),
    bands: [
      placeBand(resolved.bands[0]),
      placeBand(resolved.bands[1]),
      placeBand(resolved.bands[2]),
    ],
    isHiddenByTimeframe,
    calculationTimeframe,
    plotOffset: resolved.plotOffset,
  };
};
