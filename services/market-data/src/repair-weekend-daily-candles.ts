/**
 * Delete stored daily rows keyed on a New York Saturday or Sunday that Yahoo never published.
 *
 * Before `isWeekendKeyForNewYorkListing` existed, a future's Sunday-evening session (Monday's,
 * reopened at 18:00 New York) was persisted under Sunday 04:00Z, because Yahoo's current period
 * describes the New York calendar day until midnight. Production held 19 such rows across 16
 * series on 2026-09-20 and 09-27 (GC=F, CL=F, ZN=F, DX-Y.NYB, ...). Nothing else removes them:
 * they sit on the series' canonical 04:00Z phase, so `repair-daily-candles.ts` cannot tell them
 * from a session, and Yahoo republishes their data under Monday, so no restatement ever lands on
 * the Sunday key.
 *
 * A row is deleted only when all of these hold, re-checked against Yahoo on every run:
 *   - it is a `1d` row keyed at New York midnight on a Saturday or Sunday;
 *   - Yahoo's own metadata puts the listing on New York time;
 *   - Yahoo's daily response has no valued row at that key (absent, or a null placeholder);
 *   - the same response holds valued rows on both sides of the key, so it covered that day.
 * Every other candidate is reported and kept. The last rule also keeps a Sunday that is still
 * running, because Yahoo has nothing after it yet.
 *
 * Run it after the ingest fix is deployed, or the live tail can mint the rows again.
 *
 * Usage: npm --prefix services/market-data run repair-weekend-daily -- [--venue=V] [--apply]
 * The runtime image carries only `dist/`, so there it is
 *   node dist/services/market-data/src/repair-weekend-daily-candles.js [same flags]
 * Without --apply it prints the plan and writes nothing. With it, every planned row is deleted
 * in one transaction. The default venues are every Yahoo venue except stocks.
 */
/* eslint-disable no-console -- maintenance CLI prints its plan and per-row proof to stdout. */
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';

import { config } from './config.ts';
import { createDb, type Db } from './db.ts';
import { INTERVAL_MS } from './intervals.ts';
import { isVenue, VENUES, type SourcedCandle, type Venue } from './types.ts';
import { isWeekendKeyForNewYorkListing } from './upstream/stocks.ts';

const LOG_PREFIX = '[repair-weekend-daily]';
const DEFAULT_VENUES: readonly Venue[] = ['indices', 'forex', 'commodities', 'bonds'];
const YAHOO_CHART_BASE = 'https://query2.finance.yahoo.com/v8/finance/chart';
const YAHOO_WINDOW_MARGIN_MS = 7 * INTERVAL_MS['1d'];
const YAHOO_TIMEOUT_MS = 15_000;
const SERIES_SLEEP_MS = 500;

export interface WeekendDailyRow extends SourcedCandle {
  venue: Venue;
  symbol: string;
  /** When the lake last wrote the row, which dates the evening poll that minted it. */
  ingestedAt?: string;
}

export type WeekendDailyVerdict =
  | {
      action: 'delete';
      row: WeekendDailyRow;
      yahooRow: 'absent' | 'null placeholder';
      previousKey: number;
      nextKey: number;
    }
  | { action: 'keep'; row: WeekendDailyRow; reason: string };

interface YahooDailyKeys {
  exchangeTimeZone: unknown;
  /** Every key in Yahoo's `timestamp`, mapped to whether its OHLC is complete. */
  valuedByKey: Map<number, boolean>;
}

const isFiniteAt = (values: unknown, index: number): boolean =>
  Array.isArray(values) && typeof values[index] === 'number' && Number.isFinite(values[index]);

/** Yahoo's raw daily keys. `parseYahooCandles` would already drop the weekend keys asked about. */
export const readYahooDailyKeys = (payload: unknown): YahooDailyKeys | null => {
  const result = (payload as { chart?: { result?: unknown[] } } | null)?.chart?.result?.[0] as
    | {
        meta?: { exchangeTimezoneName?: unknown };
        timestamp?: unknown;
        indicators?: { quote?: Record<string, unknown>[] };
      }
    | undefined;
  const quote = result?.indicators?.quote?.[0];
  if (!result || !Array.isArray(result.timestamp) || !quote) return null;

  const valuedByKey = new Map<number, boolean>();
  result.timestamp.forEach((seconds, index) => {
    if (typeof seconds !== 'number' || !Number.isFinite(seconds)) return;
    valuedByKey.set(
      seconds * 1000,
      (['open', 'high', 'low', 'close'] as const).every((field) => isFiniteAt(quote[field], index)),
    );
  });
  return { exchangeTimeZone: result.meta?.exchangeTimezoneName, valuedByKey };
};

/** Decide every stored weekend row of one series against Yahoo's daily response for it. */
export const planWeekendDailyRepair = (
  rows: readonly WeekendDailyRow[],
  yahooPayload: unknown,
): WeekendDailyVerdict[] => {
  const yahoo = readYahooDailyKeys(yahooPayload);
  const valuedKeys = yahoo
    ? [...yahoo.valuedByKey].filter(([, valued]) => valued).map(([key]) => key)
    : [];

  return rows.map((row): WeekendDailyVerdict => {
    if (!yahoo) return { action: 'keep', row, reason: 'Yahoo returned no daily rows' };
    if (!isWeekendKeyForNewYorkListing(row.time, yahoo.exchangeTimeZone)) {
      return {
        action: 'keep',
        row,
        reason: `not a New York weekend key for a listing on ${String(yahoo.exchangeTimeZone)} time`,
      };
    }
    if (yahoo.valuedByKey.get(row.time) === true) {
      return { action: 'keep', row, reason: 'Yahoo publishes a valued row at this key' };
    }
    const previousKey = Math.max(-Infinity, ...valuedKeys.filter((key) => key < row.time));
    const nextKey = Math.min(Infinity, ...valuedKeys.filter((key) => key > row.time));
    if (!Number.isFinite(previousKey) || !Number.isFinite(nextKey)) {
      return {
        action: 'keep',
        row,
        reason: 'Yahoo has no valued row on both sides of this key, so the day is unproven',
      };
    }
    return {
      action: 'delete',
      row,
      yahooRow: yahoo.valuedByKey.has(row.time) ? 'null placeholder' : 'absent',
      previousKey,
      nextKey,
    };
  });
};

const isoTime = (time: number): string => new Date(time).toISOString();

const NEW_YORK_LABEL = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/New_York',
  weekday: 'short',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

export const formatWeekendDailyVerdict = (verdict: WeekendDailyVerdict): string => {
  const { row } = verdict;
  const stored =
    `${row.venue}:${row.symbol} ${isoTime(row.time)} (${NEW_YORK_LABEL.format(row.time)} New York) ` +
    `stored O=${row.open} H=${row.high} L=${row.low} C=${row.close} V=${row.volume} ` +
    `source=${row.sourceProvider ?? 'unknown'}` +
    (row.ingestedAt ? ` ingested=${row.ingestedAt}` : '');
  return verdict.action === 'delete'
    ? `${LOG_PREFIX} delete ${stored}; Yahoo: ${verdict.yahooRow} between valued rows ` +
        `${isoTime(verdict.previousKey)} and ${isoTime(verdict.nextKey)}`
    : `${LOG_PREFIX} keep ${stored}; ${verdict.reason}`;
};

interface WeekendRepairCliOptions {
  apply: boolean;
  venues: readonly Venue[];
}

export const parseWeekendRepairArgs = (argv: readonly string[]): WeekendRepairCliOptions => {
  let apply = false;
  let venue: Venue | null = null;
  const seen = new Set<string>();
  for (const arg of argv) {
    const [name, ...valueParts] = arg.split('=');
    if (seen.has(name)) throw new Error(`Duplicate option: ${name}.`);
    seen.add(name);
    const value = valueParts.join('=');
    if (name === '--apply' && valueParts.length === 0) apply = true;
    else if (name === '--venue' && isVenue(value)) venue = value;
    else if (name === '--venue') throw new Error(`--venue must be one of ${VENUES.join(', ')}.`);
    else throw new Error(`Unknown or malformed option: ${arg}. Expected --venue=V or --apply.`);
  }
  return { apply, venues: venue ? [venue] : DEFAULT_VENUES };
};

/**
 * The venue's symbols, one primary-key probe each. A single scan filtered on `interval` reads
 * every intraday row of the venue and outran a 60s statement timeout in production.
 */
const selectVenueSymbols = async (db: Db, venue: Venue): Promise<string[]> => {
  const result = await db.query(
    `with recursive series(symbol) as (
        (select symbol from public.market_candles where venue = $1 order by symbol limit 1)
        union all
        select (select candle.symbol from public.market_candles candle
                 where candle.venue = $1 and candle.symbol > series.symbol
                 order by candle.symbol limit 1)
          from series
         where series.symbol is not null
     )
     select symbol from series where symbol is not null`,
    [venue],
  );
  return result.rows.map((row: Record<string, unknown>) => String(row.symbol));
};

/** The series' `1d` rows keyed at New York midnight on a Saturday or Sunday. */
const selectWeekendDailyRows = async (
  db: Db,
  venue: Venue,
  symbol: string,
): Promise<WeekendDailyRow[]> => {
  const result = await db.query(
    `select time, open, high, low, close, volume, source_provider, ingested_at
       from public.market_candles
      where venue = $1 and symbol = $2 and interval = '1d'
        and extract(isodow from to_timestamp(time / 1000.0) at time zone 'America/New_York') in (6, 7)
        and (to_timestamp(time / 1000.0) at time zone 'America/New_York')::time = time '00:00'
      order by time`,
    [venue, symbol],
  );
  return result.rows.map((record: Record<string, unknown>) => ({
    venue,
    symbol,
    time: Number(record.time),
    open: Number(record.open),
    high: Number(record.high),
    low: Number(record.low),
    close: Number(record.close),
    volume: Number(record.volume),
    sourceProvider: record.source_provider as SourcedCandle['sourceProvider'],
    ingestedAt: record.ingested_at instanceof Date ? record.ingested_at.toISOString() : undefined,
  }));
};

const fetchYahooDaily = async (
  symbol: string,
  firstKey: number,
  lastKey: number,
): Promise<unknown> => {
  const url = new URL(`${YAHOO_CHART_BASE}/${encodeURIComponent(symbol)}`);
  url.searchParams.set('period1', String(Math.floor((firstKey - YAHOO_WINDOW_MARGIN_MS) / 1000)));
  url.searchParams.set(
    'period2',
    String(Math.ceil(Math.min(Date.now(), lastKey + YAHOO_WINDOW_MARGIN_MS) / 1000)),
  );
  url.searchParams.set('interval', '1d');
  url.searchParams.set('events', 'div,splits');
  url.searchParams.set('includePrePost', 'false');
  const response = await fetch(url, {
    headers: {
      accept: 'application/json',
      'user-agent': 'Mozilla/5.0 (compatible; ProChartingMarketData/1.0)',
    },
    signal: AbortSignal.timeout(YAHOO_TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`Yahoo returned HTTP ${response.status} for ${symbol}.`);
  return response.json();
};

/** Delete exactly the planned tuples, all or nothing. */
const deleteWeekendDailyRows = async (
  db: Db,
  rows: readonly WeekendDailyRow[],
): Promise<number> => {
  const client = await db.connect();
  let discardClient = false;
  try {
    await client.query('begin');
    let deleted = 0;
    for (const row of rows) {
      const result = await client.query(
        `delete from public.market_candles
          where venue = $1 and symbol = $2 and interval = '1d' and time = $3`,
        [row.venue, row.symbol, row.time],
      );
      deleted += result.rowCount ?? 0;
    }
    await client.query('commit');
    return deleted;
  } catch (error) {
    try {
      await client.query('rollback');
    } catch {
      discardClient = true;
    }
    throw error;
  } finally {
    client.release(discardClient);
  }
};

const main = async (): Promise<void> => {
  const options = parseWeekendRepairArgs(process.argv.slice(2));
  if (!config.databaseUrl) throw new Error('DATABASE_URL is required.');

  const db = createDb(config.databaseUrl, 2);
  try {
    const series: WeekendDailyRow[][] = [];
    let scanned = 0;
    for (const venue of options.venues) {
      for (const symbol of await selectVenueSymbols(db, venue)) {
        scanned += 1;
        const rows = await selectWeekendDailyRows(db, venue, symbol);
        if (rows.length > 0) series.push(rows);
      }
    }
    console.log(
      `${LOG_PREFIX} ${series.flat().length} weekend row(s) in ${series.length} of ${scanned} ` +
        `series (venues: ${options.venues.join(', ')}).`,
    );

    const planned: WeekendDailyRow[] = [];
    let kept = 0;
    let failed = 0;
    for (const rows of series) {
      const { symbol } = rows[0];
      try {
        const payload = await fetchYahooDaily(symbol, rows[0].time, rows[rows.length - 1].time);
        for (const verdict of planWeekendDailyRepair(rows, payload)) {
          console.log(formatWeekendDailyVerdict(verdict));
          if (verdict.action === 'delete') planned.push(verdict.row);
          else kept += 1;
        }
      } catch (error) {
        failed += 1;
        kept += rows.length;
        console.warn(
          `${LOG_PREFIX} ${rows[0].venue}:${symbol} kept; Yahoo check failed:`,
          error instanceof Error ? error.message : error,
        );
      }
      await delay(SERIES_SLEEP_MS);
    }

    const deleted = options.apply && planned.length > 0 ? await deleteWeekendDailyRows(db, planned) : 0;
    console.log(
      `${LOG_PREFIX} ${options.apply ? 'applied' : 'dry-run'} planned=${planned.length} ` +
        `deleted=${deleted} kept=${kept} failed-series=${failed}`,
    );
    if (failed > 0) process.exitCode = 1;
  } finally {
    await db.end();
  }
};

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((error: unknown) => {
    console.error(LOG_PREFIX, error instanceof Error ? error.message : error);
    process.exit(1);
  });
}
