// Duplicated from `services/market-data` on purpose: each service must stay independently
// deployable, which is the same reason the market-data upstream adapters duplicate the app's.

export const INTERVALS = [
  '1m',
  '5m',
  '15m',
  '30m',
  '1h',
  '4h',
  '8h',
  '12h',
  '1d',
  '1w',
  '1M',
] as const;
export type Interval = (typeof INTERVALS)[number];

export const isInterval = (value: string): value is Interval =>
  (INTERVALS as readonly string[]).includes(value);

export const VENUES = ['stocks', 'indices'] as const;
export type Venue = (typeof VENUES)[number];

export const isVenue = (value: string): value is Venue =>
  (VENUES as readonly string[]).includes(value);

/**
 * The scanner's timeframe vocabulary is TradingView's (`1`, `60`, `1D`); the lake's is its own
 * (`1m`, `1h`, `1d`). `120` has no stored interval and is derived from `1h` sources, exactly as the
 * canonical two-hour grouping in `packages/proscript` does.
 */
export const SCANNER_TIMEFRAME_TO_INTERVAL: Record<string, Interval> = {
  '1': '1m',
  '5': '5m',
  '15': '15m',
  '30': '30m',
  '60': '1h',
  '120': '1h',
  '240': '4h',
  '1D': '1d',
  '1W': '1w',
  '1M': '1M',
};

/** Timeframes whose snapshot row is derived from a shorter stored interval rather than stored. */
export const DERIVED_SCANNER_TIMEFRAMES = new Set(['120']);
