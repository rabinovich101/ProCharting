/**
 * Restore stored weekday daily rows that hold the next session's evening instead of their own day.
 *
 * Futures reopen at 18:00 New York for the next trade date, while Yahoo's current period still
 * describes the New York calendar day until midnight. Before the ingest stopped it, every evening
 * poll wrote the next session's first hours over the current day's settled bar. Yahoo restates
 * the day after midnight and the next poll heals the row, unless Yahoo serves that day as a null
 * placeholder: GC=F 2026-09-28 holds Tuesday's open 4150.1 while Yahoo's continuous series has
 * no Monday at all. Its specific contract, GCZ26.CMX, publishes Monday (O 4315, C 4168.4), and it
 * equals GC=F on every session since the 07-31 roll.
 *
 * A row is replaced only when all of these hold, re-checked against Yahoo on every run:
 *   - it is a `1d` row keyed at New York midnight on a weekday of a listing on New York time;
 *   - Yahoo's continuous daily response has no valued row at that key (absent, or a null
 *     placeholder), so no restatement will ever reach it;
 *   - the stored row is a prefix of the next valued session: the same open, a range inside its
 *     range and no more volume;
 *   - that next session has settled, so both neighbours below are final;
 *   - one futures contract (`<root><month code><yy>.<exchange>`, within twelve months of the key)
 *     has a valid row at the key and equals the continuous series exactly on the nearest valued
 *     rows before and after it, so the continuous series tracked that contract across the key.
 * Every other candidate is reported and kept.
 *
 * The replacement is the contract's own daily row, not a fold of the 1h or 1m feed: Yahoo's
 * daily close is the settlement price and its daily volume includes prints the intraday feed
 * lacks (GC=F 09-22: settle 4376.4, last trade 4396.2).
 *
 * Usage: npm --prefix services/market-data run repair-evening-daily -- [--venue=V] [--apply]
 * The runtime image carries only `dist/`, so there it is
 *   node dist/services/market-data/src/repair-evening-daily-candles.js [same flags]
 * Without --apply it prints the plan and writes nothing. With it, every planned row is updated in
 * one transaction, and only while it still holds the stored values the plan proved. The default
 * venues are every Yahoo venue; under stocks only `=F` symbols are read.
 */
/* eslint-disable no-console -- maintenance CLI prints its plan and per-row proof to stdout. */
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';

import { config } from './config.ts';
import { createDb, logHeldClientErrors, logIdleClientErrors, type Db } from './db.ts';
import { INTERVAL_MS } from './intervals.ts';
import {
  DAILY_SERIES_VENUES,
  isDailySeriesVenue,
  validateCandle,
  venueAllowsNonPositivePrices,
  type Candle,
  type SourcedCandle,
  type Venue,
} from './types.ts';

const LOG_PREFIX = '[repair-evening-daily]';
const NEW_YORK_TIME_ZONE = 'America/New_York';
const CONTRACT_MONTH_CODES = 'FGHJKMNQUVXZ';
const CONTRACT_SEARCH_MONTHS = 12;
const YAHOO_CHART_BASE = 'https://query2.finance.yahoo.com/v8/finance/chart';
const YAHOO_WINDOW_MARGIN_MS = 7 * INTERVAL_MS['1d'];
const YAHOO_TIMEOUT_MS = 15_000;
const REQUEST_SLEEP_MS = 500;

export interface EveningDailyRow extends SourcedCandle {
  venue: Venue;
  symbol: string;
}

export type EveningDailyVerdict =
  | {
      action: 'replace';
      row: EveningDailyRow;
      replacement: Candle;
      contract: string;
      yahooRow: 'absent' | 'null placeholder';
      previousKey: number;
      nextSession: Candle;
    }
  | { action: 'keep'; row: EveningDailyRow; reason: string };

export type FetchYahooDaily = (symbol: string, firstKey: number, lastKey: number) => Promise<unknown>;

interface YahooDaily {
  exchangeTimeZone: unknown;
  exchangeName: unknown;
  /** Start of the period Yahoo still counts as forming, in epoch milliseconds. */
  periodStart: number | null;
  /** Every key in Yahoo's `timestamp`: its candle, or null for a placeholder. */
  rows: Map<number, Candle | null>;
}

const finiteAt = (values: unknown, index: number): number | null =>
  Array.isArray(values) && typeof values[index] === 'number' && Number.isFinite(values[index])
    ? values[index]
    : null;

/** Yahoo's raw daily rows. `parseYahooCandles` drops the placeholders this repair is about. */
export const readYahooDaily = (payload: unknown): YahooDaily | null => {
  const result = (payload as { chart?: { result?: unknown[] } } | null)?.chart?.result?.[0] as
    | {
        meta?: {
          exchangeTimezoneName?: unknown;
          exchangeName?: unknown;
          currentTradingPeriod?: { regular?: { start?: unknown } };
        };
        timestamp?: unknown;
        indicators?: { quote?: Record<string, unknown>[] };
      }
    | undefined;
  const quote = result?.indicators?.quote?.[0];
  if (!result || !Array.isArray(result.timestamp) || !quote) return null;

  const rows = new Map<number, Candle | null>();
  result.timestamp.forEach((seconds, index) => {
    if (typeof seconds !== 'number' || !Number.isFinite(seconds)) return;
    const [open, high, low, close] = (['open', 'high', 'low', 'close'] as const).map((field) =>
      finiteAt(quote[field], index),
    );
    rows.set(
      seconds * 1000,
      open === null || high === null || low === null || close === null
        ? null
        : { time: seconds * 1000, open, high, low, close, volume: finiteAt(quote.volume, index) ?? 0 },
    );
  });
  const periodStart = result.meta?.currentTradingPeriod?.regular?.start;
  return {
    exchangeTimeZone: result.meta?.exchangeTimezoneName,
    exchangeName: result.meta?.exchangeName,
    periodStart: typeof periodStart === 'number' ? periodStart * 1000 : null,
    rows,
  };
};

const NEW_YORK_YEAR_MONTH = new Intl.DateTimeFormat('en-US', {
  timeZone: NEW_YORK_TIME_ZONE,
  year: 'numeric',
  month: 'numeric',
});

/**
 * Yahoo's symbols for the contracts a continuous future can track at `time`: the root, a month
 * code and a two-digit year, on the continuous listing's exchange (GC=F -> GCZ26.CMX).
 */
export const contractSymbolsFor = (symbol: string, exchangeName: unknown, time: number): string[] => {
  const root = symbol.match(/^([A-Z0-9]+)=F$/)?.[1];
  if (!root || typeof exchangeName !== 'string' || !/^[A-Z]+$/.test(exchangeName)) return [];
  const parts = new Map(NEW_YORK_YEAR_MONTH.formatToParts(time).map((part) => [part.type, part.value]));
  const firstMonth = Number(parts.get('year')) * 12 + Number(parts.get('month')) - 1;
  return Array.from({ length: CONTRACT_SEARCH_MONTHS }, (_, offset) => {
    const month = firstMonth + offset;
    const year = String(Math.floor(month / 12) % 100).padStart(2, '0');
    return `${root}${CONTRACT_MONTH_CODES[month % 12]}${year}.${exchangeName}`;
  });
};

const sameCandle = (left: Candle | null | undefined, right: Candle | null | undefined): boolean =>
  !!left &&
  !!right &&
  left.open === right.open &&
  left.high === right.high &&
  left.low === right.low &&
  left.close === right.close &&
  left.volume === right.volume;

const isoTime = (time: number): string => new Date(time).toISOString();

/** Decide every stored weekday row of one series that Yahoo's continuous series leaves unvalued. */
export const planEveningDailyRepair = async (
  rows: readonly EveningDailyRow[],
  fetchDaily: FetchYahooDaily,
  sleepMs = REQUEST_SLEEP_MS,
): Promise<EveningDailyVerdict[]> => {
  if (rows.length === 0) return [];
  const { symbol, venue } = rows[0];
  const continuous = readYahooDaily(
    await fetchDaily(symbol, rows[0].time, rows[rows.length - 1].time),
  );
  if (!continuous) return rows.map((row) => ({ action: 'keep', row, reason: 'Yahoo returned no daily rows' }));
  if (continuous.exchangeTimeZone !== NEW_YORK_TIME_ZONE) return [];
  const valued = [...continuous.rows.values()]
    .filter((candle): candle is Candle => candle !== null)
    .sort((left, right) => left.time - right.time);

  const verdicts: EveningDailyVerdict[] = [];
  for (const row of rows) {
    if (continuous.rows.get(row.time)) continue;
    const keep = (reason: string): void => {
      verdicts.push({ action: 'keep', row, reason });
    };
    const previous = valued.filter((candle) => candle.time < row.time).at(-1);
    const next = valued.find((candle) => candle.time > row.time);
    if (!previous || !next) {
      keep('Yahoo has no valued row on both sides of this key, so the day is unproven');
      continue;
    }
    if (continuous.periodStart === null || next.time >= continuous.periodStart) {
      keep(`the next session ${isoTime(next.time)} is still forming; rerun once it settles`);
      continue;
    }
    if (
      row.open !== next.open ||
      row.high > next.high ||
      row.low < next.low ||
      row.volume > next.volume
    ) {
      keep(`not a prefix of the next session ${isoTime(next.time)}`);
      continue;
    }

    const contracts = contractSymbolsFor(symbol, continuous.exchangeName, row.time);
    let proven: { contract: string; candle: Candle } | null = null;
    for (const contract of contracts) {
      await delay(sleepMs);
      const daily = readYahooDaily(await fetchDaily(contract, previous.time, next.time));
      const candle = daily?.rows.get(row.time);
      if (
        candle &&
        validateCandle(candle, { allowNonPositivePrices: venueAllowsNonPositivePrices(venue) }) === null &&
        sameCandle(daily?.rows.get(previous.time), previous) &&
        sameCandle(daily?.rows.get(next.time), next)
      ) {
        proven = { contract, candle };
        break;
      }
    }
    if (!proven) {
      keep(
        contracts.length === 0
          ? 'no futures contract to restore it from'
          : `no contract equals ${symbol} on ${isoTime(previous.time)} and ${isoTime(next.time)} ` +
              `(tried ${contracts.join(', ')})`,
      );
      continue;
    }
    verdicts.push({
      action: 'replace',
      row,
      replacement: proven.candle,
      contract: proven.contract,
      yahooRow: continuous.rows.has(row.time) ? 'null placeholder' : 'absent',
      previousKey: previous.time,
      nextSession: next,
    });
  }
  return verdicts;
};

const NEW_YORK_LABEL = new Intl.DateTimeFormat('en-US', {
  timeZone: NEW_YORK_TIME_ZONE,
  weekday: 'short',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

const formatOhlcv = ({ open, high, low, close, volume }: Candle): string =>
  `O=${open} H=${high} L=${low} C=${close} V=${volume}`;

export const formatEveningDailyVerdict = (verdict: EveningDailyVerdict): string => {
  const { row } = verdict;
  const stored =
    `${row.venue}:${row.symbol} ${isoTime(row.time)} (${NEW_YORK_LABEL.format(row.time)} New York) ` +
    `stored ${formatOhlcv(row)} source=${row.sourceProvider}`;
  return verdict.action === 'replace'
    ? `${LOG_PREFIX} replace ${stored}; Yahoo ${row.symbol}: ${verdict.yahooRow}; stored is a prefix ` +
        `of the next session ${isoTime(verdict.nextSession.time)} (${formatOhlcv(verdict.nextSession)}); ` +
        `${verdict.contract} has ${formatOhlcv(verdict.replacement)} and equals ${row.symbol} on ` +
        `${isoTime(verdict.previousKey)} and ${isoTime(verdict.nextSession.time)}`
    : `${LOG_PREFIX} keep ${stored}; ${verdict.reason}`;
};

interface EveningRepairCliOptions {
  apply: boolean;
  venues: readonly Venue[];
}

export const parseEveningRepairArgs = (argv: readonly string[]): EveningRepairCliOptions => {
  let apply = false;
  let venue: Venue | null = null;
  const seen = new Set<string>();
  for (const arg of argv) {
    const [name, ...valueParts] = arg.split('=');
    if (seen.has(name)) throw new Error(`Duplicate option: ${name}.`);
    seen.add(name);
    const value = valueParts.join('=');
    if (name === '--apply' && valueParts.length === 0) apply = true;
    else if (name === '--venue' && isDailySeriesVenue(value)) venue = value;
    else if (name === '--venue') throw new Error(`--venue must be one of ${DAILY_SERIES_VENUES.join(', ')}.`);
    else throw new Error(`Unknown or malformed option: ${arg}. Expected --venue=V or --apply.`);
  }
  return { apply, venues: venue ? [venue] : DAILY_SERIES_VENUES };
};

/** Yahoo's daily payload around the keys. An unlisted contract's `Not Found` body has no rows. */
const fetchYahooDaily: FetchYahooDaily = async (symbol, firstKey, lastKey) => {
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
  if (!response.ok && response.status !== 404) {
    throw new Error(`Yahoo returned HTTP ${response.status} for ${symbol}.`);
  }
  return response.json();
};

/** The venue's daily series from the trigger-maintained inventory; stocks holds futures as `=F`. */
const selectDailySymbols = async (db: Db, venue: Venue): Promise<string[]> => {
  const result = await db.query(
    `select symbol from public.market_series_revisions
      where venue = $1 and interval = '1d' and ($1 <> 'stocks' or symbol like '%=F')
      order by symbol`,
    [venue],
  );
  return result.rows.map((row: Record<string, unknown>) => String(row.symbol));
};

/** The series' `1d` rows keyed at New York midnight on a weekday. */
const selectWeekdayMidnightRows = async (
  db: Db,
  venue: Venue,
  symbol: string,
): Promise<EveningDailyRow[]> => {
  const result = await db.query(
    `select time, open, high, low, close, volume, source_provider
       from public.market_candles
      where venue = $1 and symbol = $2 and interval = '1d'
        and extract(isodow from to_timestamp(time / 1000.0) at time zone 'America/New_York') between 1 and 5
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
  }));
};

/** Replace exactly the planned rows, each only while it still holds the proven stored tuple. */
export const replaceEveningDailyRows = async (
  db: Db,
  verdicts: readonly Extract<EveningDailyVerdict, { action: 'replace' }>[],
): Promise<number> => {
  const client = await db.connect();
  const stopLoggingClientErrors = logHeldClientErrors(client);
  let discardClient = false;
  try {
    await client.query('begin');
    for (const { row, replacement } of verdicts) {
      const result = await client.query(
        `update public.market_candles
            set open = $4, high = $5, low = $6, close = $7, volume = $8, source_provider = 'yahoo'
          where venue = $1 and symbol = $2 and interval = '1d' and time = $3
            and open = $9 and high = $10 and low = $11 and close = $12 and volume = $13
            and source_provider = $14`,
        [
          row.venue,
          row.symbol,
          row.time,
          replacement.open,
          replacement.high,
          replacement.low,
          replacement.close,
          replacement.volume,
          row.open,
          row.high,
          row.low,
          row.close,
          row.volume,
          row.sourceProvider,
        ],
      );
      if (result.rowCount !== 1) {
        throw new Error(
          `${row.venue}:${row.symbol} ${isoTime(row.time)} changed since it was proven; nothing written.`,
        );
      }
    }
    await client.query('commit');
    return verdicts.length;
  } catch (error) {
    try {
      await client.query('rollback');
    } catch {
      discardClient = true;
    }
    throw error;
  } finally {
    stopLoggingClientErrors();
    client.release(discardClient);
  }
};

const main = async (): Promise<void> => {
  const options = parseEveningRepairArgs(process.argv.slice(2));
  if (!config.databaseUrl) throw new Error('DATABASE_URL is required.');

  const db = createDb(config.databaseUrl, 2);
  logIdleClientErrors(db);
  try {
    const planned: Extract<EveningDailyVerdict, { action: 'replace' }>[] = [];
    let scanned = 0;
    let kept = 0;
    let failed = 0;
    for (const venue of options.venues) {
      for (const symbol of await selectDailySymbols(db, venue)) {
        const rows = await selectWeekdayMidnightRows(db, venue, symbol);
        if (rows.length === 0) continue;
        scanned += 1;
        try {
          for (const verdict of await planEveningDailyRepair(rows, fetchYahooDaily)) {
            console.log(formatEveningDailyVerdict(verdict));
            if (verdict.action === 'replace') planned.push(verdict);
            else kept += 1;
          }
        } catch (error) {
          failed += 1;
          console.warn(
            `${LOG_PREFIX} ${venue}:${symbol} kept; Yahoo check failed:`,
            error instanceof Error ? error.message : error,
          );
        }
        await delay(REQUEST_SLEEP_MS);
      }
    }

    const replaced =
      options.apply && planned.length > 0 ? await replaceEveningDailyRows(db, planned) : 0;
    console.log(
      `${LOG_PREFIX} ${options.apply ? 'applied' : 'dry-run'} series=${scanned} ` +
        `planned=${planned.length} replaced=${replaced} kept=${kept} failed-series=${failed}`,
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
