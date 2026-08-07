export const VENUES = ['stocks', 'indices'] as const;
export type Venue = (typeof VENUES)[number];

export const isVenue = (value: string): value is Venue =>
  (VENUES as readonly string[]).includes(value);

export interface Candle {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export type CandleTuple = [number, number, number, number, number, number];

export const toTuple = (candle: Candle): CandleTuple => [
  candle.time,
  candle.open,
  candle.high,
  candle.low,
  candle.close,
  candle.volume,
];

export const dedupeAndSort = (candles: readonly Candle[]): Candle[] =>
  Array.from(new Map(candles.map((candle) => [candle.time, candle])).values()).sort(
    (left, right) => left.time - right.time,
  );
