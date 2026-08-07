// Backfill CLI: bulk-collects stock/index history into the lake, walking
// backwards from `--to` (default now) until the upstream is exhausted or the
// `--from` floor is reached. Resumable via public.market_ingestion_state.
//
//   npm run backfill -- --symbols=AAPL,MSFT --intervals=1d,1h --from=2015-01-01
//   npm run backfill -- --symbols=^GSPC --venue=indices --intervals=1d

import { config } from './config.ts';
import {
  createDb,
  getIngestionState,
  updateIngestionState,
  upsertCandles,
} from './db.ts';
import { INTERVALS, INTERVAL_MS, type Interval } from './intervals.ts';
import { fetchStockCandles } from './upstream/stocks.ts';
import { dedupeAndSort, isVenue, type Venue } from './types.ts';

const DAY_MS = 24 * 60 * 60 * 1000;

interface BackfillArgs {
  venue: Venue;
  symbols: string[];
  intervals: Interval[];
  from: number;
  to: number;
  sleepMs: number;
  maxWindows: number;
}

const parseDateArg = (value: string, name: string): number => {
  const time = Date.parse(value);
  if (!Number.isFinite(time)) throw new Error(`Invalid ${name} date "${value}".`);
  return time;
};

const parseArgs = (argv: string[]): BackfillArgs => {
  const options = new Map<string, string>();
  for (const arg of argv) {
    const match = /^--([a-z-]+)=(.*)$/.exec(arg);
    if (match) options.set(match[1]!, match[2]!);
  }

  const venue = options.get('venue') ?? 'stocks';
  if (!isVenue(venue)) throw new Error(`Invalid --venue "${venue}".`);

  const symbols = (options.get('symbols') ?? '')
    .split(',')
    .map((symbol) => symbol.trim().toUpperCase())
    .filter(Boolean);
  if (symbols.length === 0) throw new Error('--symbols=AAPL,MSFT is required.');

  const intervals = (options.get('intervals') ?? '1d')
    .split(',')
    .map((interval) => interval.trim())
    .filter((interval): interval is Interval => (INTERVALS as readonly string[]).includes(interval));
  if (intervals.length === 0) throw new Error('No valid --intervals given.');

  return {
    venue,
    symbols,
    intervals,
    from: options.has('from') ? parseDateArg(options.get('from')!, '--from') : 0,
    to: options.has('to') ? parseDateArg(options.get('to')!, '--to') : Date.now(),
    sleepMs: Number(options.get('sleep-ms') ?? '250') || 250,
    maxWindows: Number(options.get('max-windows') ?? '50') || 50,
  };
};

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const formatDay = (time: number) => new Date(time).toISOString().slice(0, 10);

const backfillSeries = async (
  db: ReturnType<typeof createDb>,
  args: BackfillArgs,
  symbol: string,
  interval: Interval,
): Promise<void> => {
  const state = await getIngestionState(db, args.venue, symbol, interval);
  // Resume where a previous run stopped: only ranges older than the stored
  // minimum still need syncing (plus the always-mutable recent tail).
  let end = state.oldestTime !== null ? state.oldestTime - 1 : args.to;
  let total = 0;

  for (let window = 0; window < args.maxWindows; window += 1) {
    if (end <= args.from) break;

    const start = Math.max(args.from, end - 5 * 365 * DAY_MS);
    const candles = dedupeAndSort(
      await fetchStockCandles(symbol, interval, start, end, 10_000, config.fetchTimeoutMs),
    );
    if (candles.length === 0) break;

    const upserted = await upsertCandles(db, args.venue, symbol, interval, candles);
    await updateIngestionState(
      db,
      args.venue,
      symbol,
      interval,
      candles[0]!.time,
      candles[candles.length - 1]!.time,
    );
    total += upserted;
    console.log(
      `[backfill] ${args.venue}:${symbol} ${interval}: +${candles.length} bars (${formatDay(candles[0]!.time)} → ${formatDay(candles[candles.length - 1]!.time)})`,
    );

    const oldest = candles[0]!.time;
    if (oldest <= args.from + INTERVAL_MS[interval] || oldest >= end) break;
    end = oldest - 1;
    await sleep(args.sleepMs);
  }

  console.log(`[backfill] ${args.venue}:${symbol} ${interval}: done, ${total} rows written`);
};

const main = async () => {
  if (!config.databaseUrl) {
    console.error('[backfill] DATABASE_URL is required.');
    process.exit(1);
  }

  const args = parseArgs(process.argv.slice(2));
  const db = createDb(config.databaseUrl, 2);

  console.log(
    `[backfill] venue=${args.venue} symbols=${args.symbols.join(',')} intervals=${args.intervals.join(',')} from=${formatDay(args.from)} to=${formatDay(args.to)}`,
  );

  try {
    for (const symbol of args.symbols) {
      for (const interval of args.intervals) {
        try {
          await backfillSeries(db, args, symbol, interval);
        } catch (error) {
          console.error(
            `[backfill] ${args.venue}:${symbol} ${interval} failed:`,
            error instanceof Error ? error.message : error,
          );
        }
        await sleep(args.sleepMs);
      }
    }
  } finally {
    await db.end();
  }
};

void main();
