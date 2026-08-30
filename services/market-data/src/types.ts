export const VENUES = ['stocks', 'indices', 'forex', 'commodities', 'bonds'] as const;
export type Venue = (typeof VENUES)[number];

export const isVenue = (value: string): value is Venue =>
  (VENUES as readonly string[]).includes(value);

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
