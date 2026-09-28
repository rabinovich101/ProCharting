import {
  ASSET_PERFORMANCE_PERIODS,
  type AssetPerformanceKind,
  type AssetPerformancePeriod,
  type AssetPerformanceValues,
} from './assetDetails.ts';

/**
 * TradingView's `Perf.*` returns, recomputed from daily bars.
 *
 * The rule was fitted against TradingView's scanner on 757 cases across eight markets: a window's
 * value is `last close / open of the anchor bar - 1`, where the anchor is found by counting calendar
 * days back from the last session's date. Everything here works on exchange-local session dates,
 * never on timestamps: Yahoo stamps each daily bar at the session open in UTC, so across a DST change
 * the same wall-clock open moves by an hour and a millisecond comparison picks the neighbouring bar.
 */

const DAY_MS = 24 * 60 * 60 * 1000;

/** Yahoo sends `exchangeTimezoneName` for every listing; this is only the fallback for its absence. */
const DEFAULT_EXCHANGE_TIME_ZONE = 'America/New_York';

/**
 * Calendar days each window reaches back from the last session.
 *
 * 3M and 6M are 90 and 180 days, not month fractions of a year; 1Y/3Y/5Y are `floor(k * 365.25)`.
 * Every window but 5Y anchors on the last bar on or before its target; 5Y anchors on the first bar
 * on or after it, which is what TradingView's US ETF values (the recording's SOXX tile) follow.
 */
const WINDOW_DAYS = {
  '1W': 7,
  '1M': 30,
  '3M': 90,
  '6M': 180,
  '1Y': 365,
  '3Y': 1095,
  '5Y': 1826,
} as const satisfies Record<Exclude<AssetPerformancePeriod, 'YTD'>, number>;

/**
 * Days of slack between today and the last session's date that the fetch range must absorb.
 *
 * Anchors are counted from the last session, not from today, so the range has to reach 1826 days
 * before a date that can trail today by a weekend, a holiday cluster (up to about ten days for the
 * week-long closures some foreign venues take) and a day of UTC-versus-exchange-date offset.
 */
const LOOKBACK_MARGIN_DAYS = 14;

/**
 * How far before now the caller must fetch daily bars for every window's anchor to be inside them.
 *
 * The margin is also what makes the since-inception fallback sound. A window whose target falls
 * before the first bar anchors on that bar, which is only right when it is the listing's first
 * session. For a listing older than this range every target lies inside the range, so the fallback
 * never fires; it fires only for a listing younger than the range, whose whole history the response
 * then holds. The known gap is a symbol halted for longer than the margin: its 5Y target falls before
 * the range, and the first fetched bar -- where the range starts, not where the listing starts --
 * stands in for it, a few days late.
 */
export const ASSET_PERFORMANCE_LOOKBACK_MS = (WINDOW_DAYS['5Y'] + LOOKBACK_MARGIN_DAYS) * DAY_MS;

/**
 * TradingView's own block choice from its `type` and `typespecs`.
 *
 * Mirrors the widget's `isEtf(type, typespecs)` term for term. It is why a closed-end fund
 * (`fund` / `closedend`) or a unit trust gets "Performance" while an ETF gets "Returns".
 */
export const getTradingViewPerformanceKind = (
  type: string,
  typespecs: readonly string[],
): AssetPerformanceKind => {
  const has = (spec: string) => typespecs.includes(spec);
  const isEtf =
    (type === 'fund' && (has('etf') || has('mutual'))) ||
    (type === 'stock' && has('fund') && has('etf')) ||
    (type === 'structured' && has('etn'));
  return isEtf ? 'returns' : 'performance';
};

/**
 * The fallback for a symbol the symbol directory cannot type, from Yahoo's `instrumentType`.
 *
 * Yahoo disagrees with TradingView on a few percent of listings (it calls the CHIP and TLIE ETFs
 * `EQUITY` and the MRWAS common stock `MUTUALFUND`), so `getTradingViewPerformanceKind` wins
 * whenever the directory has a row.
 */
export const getAssetPerformanceKind = (
  instrumentType: string | undefined,
): AssetPerformanceKind =>
  instrumentType === 'ETF' || instrumentType === 'MUTUALFUND' ? 'returns' : 'performance';

/** The part of a daily candle the returns need; `StockCandle` satisfies it. */
export interface PerformanceCandle {
  time: number;
  open: number;
  close: number;
}

/** The latest regular-session trade: Yahoo `meta.regularMarketPrice` and its time in ms. */
export interface PerformanceLastPrice {
  price?: number;
  time?: number;
}

interface SessionBar {
  /** Exchange-local session date as whole days since the epoch, so date arithmetic is integer. */
  day: number;
  open: number;
  close: number;
}

const createDateFormatter = (timeZone: string) =>
  new Intl.DateTimeFormat('en-US', { timeZone, year: 'numeric', month: 'numeric', day: 'numeric' });

const createSessionDayReader = (timeZone: string | undefined) => {
  let formatter: Intl.DateTimeFormat;
  try {
    formatter = createDateFormatter(timeZone ?? DEFAULT_EXCHANGE_TIME_ZONE);
  } catch {
    // An unknown zone name throws RangeError; a wrong-by-one date beats no block at all.
    formatter = createDateFormatter(DEFAULT_EXCHANGE_TIME_ZONE);
  }
  return (time: number) => {
    const parts = formatter.formatToParts(time);
    const read = (type: Intl.DateTimeFormatPartTypes) =>
      Number(parts.find((part) => part.type === type)?.value);
    return Date.UTC(read('year'), read('month') - 1, read('day')) / DAY_MS;
  };
};

const findAnchor = (
  bars: readonly SessionBar[],
  period: AssetPerformancePeriod,
): SessionBar | null => {
  const last = bars[bars.length - 1];
  if (period === 'YTD') {
    const yearStart = Date.UTC(new Date(last.day * DAY_MS).getUTCFullYear(), 0, 1) / DAY_MS;
    return bars.find((bar) => bar.day >= yearStart) ?? null;
  }
  // A first-session listing has no earlier price; TradingView shows these windows as missing.
  if (bars.length === 1) return null;

  const target = last.day - WINDOW_DAYS[period];
  if (period === '5Y') return bars.find((bar) => bar.day >= target) ?? null;

  // A listing younger than the window keeps the first bar: TradingView shows since-inception.
  let anchor = bars[0];
  for (const bar of bars) {
    if (bar.day > target) break;
    anchor = bar;
  }
  return anchor;
};

/**
 * Percent return per period of `kind`, every period present (`null` when it has no value).
 *
 * @param candles - Daily candles in any order; rows with a non-finite time, open or close are
 *   skipped. Two rows on one session date keep the later, as TradingView's series does.
 * @param timeZone - The exchange's IANA zone (Yahoo `meta.exchangeTimezoneName`).
 * @param lastPrice - The latest regular-session trade, used as the numerator the way TradingView
 *   uses its live last price; ignored when it predates the last bar or is not a positive number.
 * @returns `null` when no usable candle remains, so the caller can omit the block entirely.
 */
export const computeAssetPerformance = (
  candles: readonly PerformanceCandle[],
  kind: AssetPerformanceKind,
  timeZone?: string,
  lastPrice?: PerformanceLastPrice,
): AssetPerformanceValues | null => {
  const readSessionDay = createSessionDayReader(timeZone);
  const usable = candles
    .filter(
      (candle) =>
        Number.isFinite(candle.time) &&
        Number.isFinite(candle.open) &&
        Number.isFinite(candle.close),
    )
    .sort((left, right) => left.time - right.time);

  const bars: SessionBar[] = [];
  for (const candle of usable) {
    const bar = { day: readSessionDay(candle.time), open: candle.open, close: candle.close };
    if (bars.at(-1)?.day === bar.day) bars[bars.length - 1] = bar;
    else bars.push(bar);
  }
  if (bars.length === 0) return null;

  // TradingView divides by its last price, not by a daily bar's close. Yahoo's bar can hold a
  // rounded close (CHIP: 25.39 against a last price of 25.395, which moved every tile by 0.02), and
  // while a session is trading its row stays null-filled until Yahoo fills it, so the bars end on
  // the previous session. A last price from the last bar's session replaces that close; one from a
  // later session becomes that session, with no open: an open is never read from a quote (Yahoo
  // sends no `regularMarketOpen`), and the only window that would anchor on it, YTD on the year's
  // first session, reads as missing instead of guessed.
  const { price, time } = lastPrice ?? {};
  if (
    price !== undefined &&
    time !== undefined &&
    Number.isFinite(price) &&
    Number.isFinite(time) &&
    price > 0
  ) {
    const quoteDay = readSessionDay(time);
    const previous = bars[bars.length - 1];
    if (quoteDay === previous.day) bars[bars.length - 1] = { ...previous, close: price };
    else if (quoteDay > previous.day) bars.push({ day: quoteDay, open: Number.NaN, close: price });
  }
  const last = bars[bars.length - 1];

  const values: AssetPerformanceValues = {};
  for (const period of ASSET_PERFORMANCE_PERIODS[kind]) {
    const anchor = findAnchor(bars, period);
    const change = anchor && anchor.open > 0 ? (last.close / anchor.open - 1) * 100 : null;
    values[period] = change !== null && Number.isFinite(change) ? change : null;
  }
  return values;
};
