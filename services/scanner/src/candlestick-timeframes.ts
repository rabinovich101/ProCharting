import {
  scannerCandlestickPatternValues,
  type Candle,
} from '../../../packages/scanner-core/src/index.ts';

import type { Venue } from './intervals.ts';
import type { DbQueryExecutor } from './db.ts';

const HOUR_MS = 60 * 60_000;
const DAY_MS = 24 * HOUR_MS;
const REGULAR_SESSION_OPEN_MINUTES = 9 * 60 + 30;
const SESSION_CLOCK = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/New_York',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

const US_SESSION_EXCHANGES = ['NASDAQ', 'NYSE', 'AMEX', 'ARCA', 'NYSEARCA', 'BATS', 'CBOE', 'OTC'];

/** The lake also accepts foreign symbols; only verified US listings share this session clock. */
export const selectScannerUsSessionSymbols = async (
  db: DbQueryExecutor,
  symbols: readonly string[],
): Promise<Set<string>> => {
  if (symbols.length === 0) return new Set();
  const result = await db.query(
    `select symbol from public.symbol_directory
      where symbol = any($1::text[]) and exchange = any($2::text[])`,
    [[...symbols], US_SESSION_EXCHANGES],
  );
  return new Set((result.rows as Array<{ symbol: string }>).map(({ symbol }) => symbol));
};

/**
 * US hourly lake bars start at 09:30 New York time. Derived bars retain that session anchor,
 * including DST and the short 15:30 final bar. Keep a forming trailing bucket, but do not
 * manufacture the open of a leading bucket when the loaded tail begins in its second hour.
 */
export const aggregateScannerSessionCandles = (
  candles: readonly Candle[],
  hours: 2 | 4,
): Candle[] => {
  const buckets = new Map<number, Candle>();
  const sessionOpens = new Map<number, number>();
  let leadingPartialBucket: number | undefined;
  let hasSeenRegularCandle = false;

  for (const candle of candles) {
    const day = Math.floor(candle.time / DAY_MS);
    let sessionOpen = sessionOpens.get(day);
    if (sessionOpen === undefined) {
      const clock = SESSION_CLOCK.formatToParts(candle.time);
      const hour = Number(clock.find((part) => part.type === 'hour')?.value);
      const minute = Number(clock.find((part) => part.type === 'minute')?.value);
      sessionOpen = candle.time - (hour * 60 + minute - REGULAR_SESSION_OPEN_MINUTES) * 60_000;
      sessionOpens.set(day, sessionOpen);
    }
    const sessionHour = (candle.time - sessionOpen) / HOUR_MS;
    if (!Number.isInteger(sessionHour) || sessionHour < 0 || sessionHour > 6) continue;

    const bucketTime = candle.time - (sessionHour % hours) * HOUR_MS;
    if (!hasSeenRegularCandle && sessionHour % hours !== 0) leadingPartialBucket = bucketTime;
    hasSeenRegularCandle = true;
    if (bucketTime === leadingPartialBucket) continue;

    const existing = buckets.get(bucketTime);
    if (existing) {
      existing.high = Math.max(existing.high, candle.high);
      existing.low = Math.min(existing.low, candle.low);
      existing.close = candle.close;
      existing.volume += candle.volume;
    } else {
      buckets.set(bucketTime, { ...candle, time: bucketTime });
    }
  }

  return [...buckets.values()];
};

/** Index series lack exchange-session metadata; absence must not masquerade as hourly results. */
export const scannerSessionCandlestickValues = (
  candles: readonly Candle[],
  venue: Venue,
  limit: number,
): Record<string, number> => {
  if (venue !== 'stocks') return {};
  const values: Record<string, number> = {};
  for (const hours of [2, 4] as const) {
    const aggregated = aggregateScannerSessionCandles(candles, hours).slice(-limit);
    if (aggregated.length > 0) {
      Object.assign(values, scannerCandlestickPatternValues(aggregated, String(hours * 60)));
    }
  }
  return values;
};
