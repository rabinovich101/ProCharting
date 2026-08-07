import pg from 'pg';
import type { Candle, Venue } from './types.ts';
import type { Interval } from './intervals.ts';

const { Pool } = pg;

// int8 (time columns) comes back as a string by default; epoch-millisecond
// values fit safely in a JS number.
pg.types.setTypeParser(20, (value: string) => Number(value));

export type Db = pg.Pool;

export const createDb = (databaseUrl: string, max: number): Db =>
  new Pool({
    connectionString: databaseUrl,
    max,
    connectionTimeoutMillis: 5000,
    idleTimeoutMillis: 30_000,
  });

export const healthCheck = async (db: Db): Promise<boolean> => {
  try {
    await db.query('select 1');
    return true;
  } catch {
    return false;
  }
};

export const upsertCandles = async (
  db: Db,
  venue: Venue,
  symbol: string,
  interval: Interval,
  candles: readonly Candle[],
): Promise<number> => {
  if (candles.length === 0) return 0;

  const times: number[] = [];
  const opens: number[] = [];
  const highs: number[] = [];
  const lows: number[] = [];
  const closes: number[] = [];
  const volumes: number[] = [];
  for (const candle of candles) {
    times.push(candle.time);
    opens.push(candle.open);
    highs.push(candle.high);
    lows.push(candle.low);
    closes.push(candle.close);
    volumes.push(candle.volume);
  }

  // Restated tails (a still-forming bar, corrected prints) self-repair on the
  // conflict path instead of keeping the first cached copy forever.
  const result = await db.query(
    `insert into public.market_candles (venue, symbol, interval, time, open, high, low, close, volume)
     select $1, $2, $3, t, o, h, l, c, v
       from unnest($4::bigint[], $5::float8[], $6::float8[], $7::float8[], $8::float8[], $9::float8[])
         as rows(t, o, h, l, c, v)
     on conflict (venue, symbol, interval, time) do update set
       open = excluded.open,
       high = excluded.high,
       low = excluded.low,
       close = excluded.close,
       volume = excluded.volume`,
    [venue, symbol, interval, times, opens, highs, lows, closes, volumes],
  );
  return result.rowCount ?? 0;
};

export const selectLatestCandles = async (
  db: Db,
  venue: Venue,
  symbol: string,
  interval: Interval,
  end: number,
  limit: number,
): Promise<Candle[]> => {
  const result = await db.query(
    `select time, open, high, low, close, volume
       from public.market_candles
      where venue = $1 and symbol = $2 and interval = $3 and time <= $4
      order by time desc
      limit $5`,
    [venue, symbol, interval, end, limit],
  );
  return (result.rows as Candle[]).reverse();
};

export const selectRangeCandles = async (
  db: Db,
  venue: Venue,
  symbol: string,
  interval: Interval,
  start: number,
  end: number,
): Promise<Candle[]> => {
  const result = await db.query(
    `select time, open, high, low, close, volume
       from public.market_candles
      where venue = $1 and symbol = $2 and interval = $3 and time >= $4 and time <= $5
      order by time asc`,
    [venue, symbol, interval, start, end],
  );
  return result.rows as Candle[];
};

export interface CandleBounds {
  count: number;
  minTime: number | null;
  maxTime: number | null;
}

export const selectBounds = async (
  db: Db,
  venue: Venue,
  symbol: string,
  interval: Interval,
  start: number,
  end: number,
): Promise<CandleBounds> => {
  const result = await db.query(
    `select count(*)::int as count, min(time) as min_time, max(time) as max_time
       from public.market_candles
      where venue = $1 and symbol = $2 and interval = $3 and time >= $4 and time <= $5`,
    [venue, symbol, interval, start, end],
  );
  const row = result.rows[0] as { count: number; min_time: number | null; max_time: number | null };
  return { count: row.count, minTime: row.min_time, maxTime: row.max_time };
};

export const wasWindowFetchedRecently = async (
  db: Db,
  venue: Venue,
  symbol: string,
  interval: Interval,
  start: number,
  end: number,
  cooldownMs: number,
): Promise<boolean> => {
  const result = await db.query(
    `select 1
       from public.market_fetch_windows
      where venue = $1 and symbol = $2 and interval = $3
        and window_start <= $4 and window_end >= $5
        and fetched_at > $6
      limit 1`,
    [venue, symbol, interval, start, end, new Date(Date.now() - cooldownMs)],
  );
  return result.rowCount !== null && result.rowCount > 0;
};

export const logFetchWindow = async (
  db: Db,
  venue: Venue,
  symbol: string,
  interval: Interval,
  start: number,
  end: number,
  bars: number,
): Promise<void> => {
  await db.query(
    `insert into public.market_fetch_windows (venue, symbol, interval, window_start, window_end, bars)
     values ($1, $2, $3, $4, $5, $6)
     on conflict (venue, symbol, interval, window_start, window_end) do update set
       fetched_at = now(),
       bars = excluded.bars`,
    [venue, symbol, interval, start, end, bars],
  );
};

export interface IngestionState {
  oldestTime: number | null;
  newestTime: number | null;
}

export const getIngestionState = async (
  db: Db,
  venue: Venue,
  symbol: string,
  interval: Interval,
): Promise<IngestionState> => {
  const result = await db.query(
    `select oldest_time, newest_time
       from public.market_ingestion_state
      where venue = $1 and symbol = $2 and interval = $3`,
    [venue, symbol, interval],
  );
  const row = result.rows[0] as { oldest_time: number | null; newest_time: number | null } | undefined;
  return { oldestTime: row?.oldest_time ?? null, newestTime: row?.newest_time ?? null };
};

export const updateIngestionState = async (
  db: Db,
  venue: Venue,
  symbol: string,
  interval: Interval,
  oldestTime: number,
  newestTime: number,
): Promise<void> => {
  await db.query(
    `insert into public.market_ingestion_state (venue, symbol, interval, oldest_time, newest_time)
     values ($1, $2, $3, $4, $5)
     on conflict (venue, symbol, interval) do update set
       oldest_time = least(market_ingestion_state.oldest_time, excluded.oldest_time),
       newest_time = greatest(market_ingestion_state.newest_time, excluded.newest_time),
       updated_at = now()`,
    [venue, symbol, interval, oldestTime, newestTime],
  );
};
