import type { ListingRange } from './upstream/sip-listing.ts';

export const VENUES = [
  'stocks',
  'indices',
  'forex',
  'commodities',
  'bonds',
  'stocks_extended',
] as const;
export type Venue = (typeof VENUES)[number];

export const isVenue = (value: string): value is Venue =>
  (VENUES as readonly string[]).includes(value);

/**
 * Regular trading hours (09:30-16:00 New York for a US stock) or extended trading hours
 * (04:00-20:00: pre-market, regular and post-market), TradingView's RTH and ETH sessions.
 */
export type TradingHours = 'regular' | 'extended';

/**
 * A US stock's extended-hours intraday series. It is stored apart from the regular-session
 * series in `stocks` because the two disagree on every bar that straddles the open: extended
 * bars anchor at the 04:00 session start (an hourly bar runs 09:00-10:00), regular bars at
 * 09:30. The scanner, breadth, the session census and the data-quality audits read their own
 * venue lists, so they never see this one.
 */
export const EXTENDED_HOURS_VENUE = 'stocks_extended' satisfies Venue;

export const tradingHoursForVenue = (venue: Venue): TradingHours =>
  venue === EXTENDED_HOURS_VENUE ? 'extended' : 'regular';

const DAILY_AND_LONGER_INTERVALS: ReadonlySet<string> = new Set(['1d', '1w', '1M']);

/**
 * Whether a venue holds an interval at all. Extended hours apply to intraday bars only, as on
 * TradingView, whose daily bars are the same in both sessions; the daily, weekly and monthly
 * write paths also branch on `venue = 'stocks'` for New York period keys, which an extended
 * series must never reach.
 */
export const venueSupportsInterval = (venue: Venue, interval: string): boolean =>
  venue !== EXTENDED_HOURS_VENUE || !DAILY_AND_LONGER_INTERVALS.has(interval);

/** The venues the daily repair CLIs walk: every venue that holds daily bars. */
export const DAILY_SERIES_VENUES: readonly Venue[] = VENUES.filter((venue) =>
  venueSupportsInterval(venue, '1d'),
);

export const isDailySeriesVenue = (value: string): value is Venue =>
  (DAILY_SERIES_VENUES as readonly string[]).includes(value);

/**
 * Venues whose instruments can legitimately print at or below zero, so the
 * positivity rule below has to stand down for them. This is not hypothetical:
 * WTI crude settled at -$37.63 on 2020-04-20, and a rate series can carry a
 * negative yield. Equities and FX cannot, so they keep the stricter rule --
 * a non-positive price there is a provider defect worth quarantining.
 */
const NON_POSITIVE_PRICE_VENUES: ReadonlySet<Venue> = new Set<Venue>(['commodities', 'bonds']);

export const venueAllowsNonPositivePrices = (venue: Venue): boolean =>
  NON_POSITIVE_PRICE_VENUES.has(venue);

export interface Candle {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export const CANDLE_SOURCE_PROVIDERS = ['legacy', 'external', 'yahoo', 'alpaca_sip'] as const;
export type CandleSourceProvider = (typeof CANDLE_SOURCE_PROVIDERS)[number];

/** A canonical candle plus the whole-row source that supplied its OHLCV tuple. */
export interface SourcedCandle extends Candle {
  sourceProvider: CandleSourceProvider;
  /**
   * A SIP price no second provider proves (upstream/sip-basis.ts). The upsert judges it against the
   * stored series and holds it back where it would put that on two price bases.
   */
  isUnproven?: true;
  /**
   * With `isUnproven`: Yahoo has the session too, on another price basis, or could not be asked. On
   * a week or month also: the stored bar is on another one, and only SIP serves the days behind it
   * (data-quality's period-basis).
   */
  isDisputed?: true;
  /** With `isDisputed`: Yahoo's close, where it could be asked. */
  yahooClose?: number;
  /**
   * On a SIP day without a trade before SIP's first one, of which Yahoo says nothing: the sessions the
   * stock's listing lies between (upstream/sip-listing.ts). The writers ask the lake (pre-listing.ts).
   */
  listing?: ListingRange;
}

export interface ValidateCandleOptions {
  /** Set for venues where a non-positive print is real data, not a defect. */
  allowNonPositivePrices?: boolean;
}

export const validateCandle = (
  candle: Candle,
  options: ValidateCandleOptions = {},
): string | null => {
  if (!Number.isSafeInteger(candle.time) || candle.time <= 0) {
    return 'time must be a safe integer greater than 0';
  }
  for (const field of ['open', 'high', 'low', 'close'] as const) {
    if (!Number.isFinite(candle[field])) {
      return `${field} must be finite`;
    }
    if (!options.allowNonPositivePrices && candle[field] <= 0) {
      return `${field} must be finite and greater than 0`;
    }
  }
  if (!Number.isFinite(candle.volume) || candle.volume < 0) {
    return 'volume must be finite and greater than or equal to 0';
  }
  if (candle.high < Math.max(candle.open, candle.close)) {
    return 'high must be greater than or equal to open and close';
  }
  if (candle.low > Math.min(candle.open, candle.close)) {
    return 'low must be less than or equal to open and close';
  }
  return null;
};

export interface ProviderCandleContext {
  venue: Venue;
  symbol: string;
  interval: string;
  provider: string;
}

export const filterValidProviderCandles = <T extends Candle>(
  candles: readonly T[],
  context: ProviderCandleContext,
): T[] =>
  candles.filter((candle) => {
    const reason = validateCandle(candle, {
      allowNonPositivePrices: venueAllowsNonPositivePrices(context.venue),
    });
    if (reason === null) return true;
    console.warn(
      `[market-data] invalid provider candle omitted venue=${context.venue} symbol=${context.symbol} interval=${context.interval} time=${String(candle.time)} provider=${context.provider} reason=${reason}`,
    );
    return false;
  });

export type CandleTuple = [number, number, number, number, number, number];

export const toTuple = (candle: Candle): CandleTuple => [
  candle.time,
  candle.open,
  candle.high,
  candle.low,
  candle.close,
  candle.volume,
];

export const dedupeAndSort = <T extends Candle>(candles: readonly T[]): T[] =>
  Array.from(new Map(candles.map((candle) => [candle.time, candle])).values()).sort(
    (left, right) => left.time - right.time,
  );
