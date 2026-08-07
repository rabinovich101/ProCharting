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

const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * MINUTE_MS;

export const INTERVAL_MS: Record<Interval, number> = {
  '1m': MINUTE_MS,
  '5m': 5 * MINUTE_MS,
  '15m': 15 * MINUTE_MS,
  '30m': 30 * MINUTE_MS,
  '1h': 60 * MINUTE_MS,
  '4h': 4 * 60 * MINUTE_MS,
  '8h': 8 * 60 * MINUTE_MS,
  '12h': 12 * 60 * MINUTE_MS,
  '1d': DAY_MS,
  '1w': 7 * DAY_MS,
  // A calendar month is irregular; 31 days is only used to size fetch windows,
  // never to align candle times.
  '1M': 31 * DAY_MS,
};
