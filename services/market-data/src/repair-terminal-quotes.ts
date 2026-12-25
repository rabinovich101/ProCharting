/** Remove persisted Yahoo session-end observations using an authoritative US calendar. */
/* eslint-disable no-console -- maintenance CLI writes its JSONL audit to stdout. */
import { open } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { config } from './config.ts';
import { createDb, logIdleClientErrors, type DbQueryExecutor } from './db.ts';
import { type Interval } from './intervals.ts';
import { validateCandle, type SourcedCandle } from './types.ts';
import { fetchAlpacaCalendar, type AlpacaTradingSession } from './upstream/stocks.ts';

const BATCH_SIZE = 200;
// A `4h` bar starts at a close only in summer (20:00Z); `8h` and `12h` bars never do.
const REPAIR_INTERVALS = ['1m', '5m', '15m', '30m', '1h', '4h'];
const US_EXCHANGES = ['NASDAQ', 'NYSE', 'AMEX', 'ARCA', 'NYSEARCA', 'BATS', 'CBOE'];

export interface TerminalQuoteRow extends SourcedCandle {
  venue: string;
  symbol: string;
  interval: Interval;
  exchange: string;
  // Keep Postgres microseconds; a JavaScript Date would weaken the concurrency guard.
  ingestedAt: string;
}

type TerminalQuoteSnapshot = Omit<
  TerminalQuoteRow,
  'open' | 'high' | 'low' | 'close' | 'volume'
> & {
  open: string;
  high: string;
  low: string;
  close: string;
  volume: string;
};

/** The fields of an EXPLAIN (FORMAT JSON) node that the plan check reads. */
interface QueryPlanNode {
  'Node Type': string;
  'Relation Name'?: string;
  'Index Name'?: string;
  'Index Cond'?: string;
  Plans?: QueryPlanNode[];
}

interface TerminalRepairOptions {
  apply: boolean;
  explain: boolean;
  symbols: string[] | null;
  intervals: string[];
  auditFile: string | undefined;
}

export interface TerminalRepairSummary {
  checked: number;
  planned: number;
  applied: number;
  conflicts: number;
}

type RepairAudit = (event: Record<string, unknown>) => Promise<void>;

export const parseTerminalRepairArgs = (argv: readonly string[]): TerminalRepairOptions => {
  let apply = false;
  let explain = false;
  let symbols: string[] | null = null;
  let intervals = REPAIR_INTERVALS;
  let auditFile: string | undefined;
  const seen = new Set<string>();
  for (const arg of argv) {
    const [name, ...valueParts] = arg.split('=');
    if (seen.has(name)) throw new Error(`Duplicate option: ${name}.`);
    seen.add(name);
    const value = valueParts.join('=');
    if (name === '--apply' && valueParts.length === 0) apply = true;
    else if (name === '--explain' && valueParts.length === 0) explain = true;
    else if (name === '--symbols' && value.length > 0) {
      symbols = [...new Set(value.split(',').map((symbol) => symbol.trim().toUpperCase()))];
      if (symbols.some((symbol) => !/^[A-Z0-9][A-Z0-9.-]*$/.test(symbol))) {
        throw new Error('--symbols requires comma-separated US ticker symbols.');
      }
    } else if (name === '--intervals' && value.length > 0) {
      intervals = [...new Set(value.split(',').map((interval) => interval.trim()))];
      if (!intervals.every((interval) => REPAIR_INTERVALS.includes(interval))) {
        throw new Error(
          `--intervals accepts comma-separated values of ${REPAIR_INTERVALS.join(', ')}.`,
        );
      }
    } else if (name === '--audit-file' && value.length > 0) auditFile = value;
    else throw new Error(`Unknown or malformed option: ${arg}.`);
  }
  if (apply && !auditFile) throw new Error('--apply requires --audit-file=PATH.');
  if (explain && auditFile) throw new Error('--explain takes no --apply and no --audit-file.');
  return { apply, explain, symbols, intervals, auditFile };
};

export const getTerminalRepairHeaders = (
  environment: NodeJS.ProcessEnv = process.env,
): Record<string, string> => {
  const key = environment.ALPACA_API_KEY ?? environment.ALPACA_API_KEY_ID;
  const secret = environment.ALPACA_SECRET_KEY ?? environment.ALPACA_API_SECRET_KEY;
  if (!key?.trim() || !secret?.trim()) throw new Error('Alpaca calendar credentials are required.');
  return { 'APCA-API-KEY-ID': key, 'APCA-API-SECRET-KEY': secret };
};

const isRepairCandidate = (row: TerminalQuoteRow): boolean =>
  row.venue === 'stocks' &&
  REPAIR_INTERVALS.includes(row.interval) &&
  US_EXCHANGES.includes(row.exchange.trim().toUpperCase()) &&
  (row.sourceProvider === 'yahoo' || row.sourceProvider === 'legacy') &&
  validateCandle(row) === null &&
  Number.isFinite(Date.parse(row.ingestedAt)) &&
  row.volume === 0 &&
  row.open === row.high &&
  row.open === row.low &&
  row.open === row.close;

/** A close boundary is proof only when no supplied session admits that candle start. */
export const planTerminalQuoteRepair = (
  rows: readonly TerminalQuoteRow[],
  sessions: readonly AlpacaTradingSession[],
): TerminalQuoteRow[] => {
  if (
    sessions.some(
      (session) =>
        !Number.isSafeInteger(session.openTime) ||
        !Number.isSafeInteger(session.closeTime) ||
        session.openTime <= 0 ||
        session.closeTime <= session.openTime,
    )
  ) {
    throw new Error('Invalid calendar session; refusing terminal-quote repair.');
  }
  const closes = new Set(sessions.map((session) => session.closeTime));
  return rows.filter(
    (row) =>
      isRepairCandidate(row) &&
      closes.has(row.time) &&
      !sessions.some((session) => row.time >= session.openTime && row.time < session.closeTime),
  );
};

const SELECT_ROWS_SQL = `select candle.venue, candle.symbol, candle.interval, candle.time,
            encode(float8send(candle.open), 'hex') as open,
            encode(float8send(candle.high), 'hex') as high,
            encode(float8send(candle.low), 'hex') as low,
            encode(float8send(candle.close), 'hex') as close,
            encode(float8send(candle.volume), 'hex') as volume,
            candle.source_provider as "sourceProvider", candle.ingested_at::text as "ingestedAt",
            directory.exchange
       from public.market_candles as candle
       join public.symbol_directory as directory on directory.symbol = candle.symbol
      where candle.venue = 'stocks' and candle.interval = any($1::text[])
        and candle.source_provider in ('yahoo', 'legacy')
        and candle.volume = 0 and candle.open = candle.high
        and candle.open = candle.low and candle.open = candle.close
        and upper(btrim(directory.exchange)) = any($2::text[])
        and ($3::text[] is null or candle.symbol = any($3::text[]))
      order by candle.time, candle.symbol, candle.interval`;

export const selectTerminalQuoteRows = async (
  db: DbQueryExecutor,
  symbols: readonly string[] | null,
  intervals: readonly string[] = REPAIR_INTERVALS,
): Promise<TerminalQuoteRow[]> => {
  const result = await db.query<TerminalQuoteSnapshot>(SELECT_ROWS_SQL, [
    intervals,
    US_EXCHANGES,
    symbols,
  ]);
  // extra_float_digits=0 truncates float8 text before pg can parse it. Decode the
  // stored bits so the audit and exact DELETE guard retain the original tuple.
  return result.rows.map((row) => ({
    ...row,
    open: Buffer.from(row.open, 'hex').readDoubleBE(),
    high: Buffer.from(row.high, 'hex').readDoubleBE(),
    low: Buffer.from(row.low, 'hex').readDoubleBE(),
    close: Buffer.from(row.close, 'hex').readDoubleBE(),
    volume: Buffer.from(row.volume, 'hex').readDoubleBE(),
  }));
};

/** Plans the statement `selectTerminalQuoteRows` sends, with the same values, and reads no row. */
export const explainTerminalQuoteRows = async (
  db: DbQueryExecutor,
  symbols: readonly string[] | null,
  intervals: readonly string[] = REPAIR_INTERVALS,
): Promise<QueryPlanNode> => {
  const result = await db.query<{ 'QUERY PLAN': { Plan: QueryPlanNode }[] }>(
    `explain (format json) ${SELECT_ROWS_SQL}`,
    [intervals, US_EXCHANGES, symbols],
  );
  return result.rows[0]['QUERY PLAN'][0].Plan;
};

const listPlanNodes = (node: QueryPlanNode): QueryPlanNode[] => [
  node,
  ...(node.Plans ?? []).flatMap(listPlanNodes),
];

const describeScans = (plan: QueryPlanNode): string[] =>
  listPlanNodes(plan)
    .filter((node) => node['Relation Name'] ?? node['Index Name'])
    .map((node) =>
      [node['Node Type'], node['Relation Name'], node['Index Name'], node['Index Cond']]
        .filter(Boolean)
        .join(' | '),
    );

/**
 * Whether an index narrows every read of the candles by interval. Any other plan reads the whole
 * table: in one scan, or stock by stock through the primary key. That key leads with the symbol,
 * so there the condition has to name it as well.
 */
export const isCandleReadBounded = (plan: QueryPlanNode): boolean => {
  const reads = listPlanNodes(plan).filter((node) => node['Relation Name'] === 'market_candles');
  return (
    reads.length > 0 &&
    reads.every((read) => {
      const indexReads = listPlanNodes(read).filter((node) => node['Index Name'] !== undefined);
      return (
        indexReads.length > 0 &&
        indexReads.every(
          ({ 'Index Name': index, 'Index Cond': condition = '' }) =>
            /\binterval\b/.test(condition) &&
            (index === 'market_candles_venue_interval_time_idx' || /\bsymbol\b/.test(condition)),
        )
      );
    })
  );
};

/** One atomic DELETE compares every stored field; a concurrent replacement survives. */
export const applyTerminalQuoteRepair = async (
  db: DbQueryExecutor,
  rows: readonly TerminalQuoteRow[],
  sessions: readonly AlpacaTradingSession[],
): Promise<{ symbol: string; interval: Interval; time: number }[]> => {
  if (rows.length === 0) return [];
  const keys = rows.map((row) => `${row.symbol}:${row.interval}:${row.time}`);
  if (
    rows.length > BATCH_SIZE ||
    new Set(keys).size !== rows.length ||
    planTerminalQuoteRepair(rows, sessions).length !== rows.length
  ) {
    throw new Error('Refusing invalid or oversized terminal-quote repair batch.');
  }
  const result = await db.query<{ symbol: string; interval: Interval; time: number }>(
    `delete from public.market_candles as existing
      using unnest($1::text[], $2::text[], $3::bigint[],
                   $4::float8[], $5::float8[], $6::float8[], $7::float8[], $8::float8[],
                   $9::text[], $10::timestamptz[])
         as original(symbol, interval, time, open, high, low, close, volume,
                     source_provider, ingested_at)
      where existing.venue = 'stocks' and existing.symbol = original.symbol
        and existing.interval = original.interval and existing.time = original.time
        and row(existing.open, existing.high, existing.low, existing.close, existing.volume,
                existing.source_provider, existing.ingested_at)
            is not distinct from
            row(original.open, original.high, original.low, original.close, original.volume,
                original.source_provider, original.ingested_at)
        and exists (select 1 from public.symbol_directory as directory
                     where directory.symbol = existing.symbol
                       and upper(btrim(directory.exchange)) = any($11::text[]))
      returning existing.symbol, existing.interval, existing.time`,
    [
      rows.map((row) => row.symbol),
      rows.map((row) => row.interval),
      rows.map((row) => row.time),
      ...(['open', 'high', 'low', 'close', 'volume'] as const).map((field) =>
        rows.map((row) => row[field]),
      ),
      rows.map((row) => row.sourceProvider),
      rows.map((row) => row.ingestedAt),
      US_EXCHANGES,
    ],
  );
  return result.rows;
};

export const repairTerminalQuotes = async (
  rows: readonly TerminalQuoteRow[],
  sessions: readonly AlpacaTradingSession[],
  dependencies: {
    audit: RepairAudit;
    apply(rows: readonly TerminalQuoteRow[]): Promise<readonly unknown[]>;
  },
  apply = false,
): Promise<TerminalRepairSummary> => {
  const planned = planTerminalQuoteRepair(rows, sessions);
  const summary = { checked: rows.length, planned: planned.length, applied: 0, conflicts: 0 };
  await dependencies.audit({ type: 'calendar', provider: 'alpaca', sessions });
  for (let offset = 0; offset < planned.length; offset += BATCH_SIZE) {
    const batch = planned.slice(offset, offset + BATCH_SIZE);
    await dependencies.audit({ type: 'planned', offset, rows: batch });
    if (apply) {
      const deleted = await dependencies.apply(batch);
      summary.applied += deleted.length;
      summary.conflicts += batch.length - deleted.length;
      await dependencies.audit({ type: 'applied', offset, deleted });
    }
  }
  await dependencies.audit({ type: 'finished', apply, ...summary });
  return summary;
};

/** Exclusive creation and fsync make the original tuples durable before their DELETE. */
export const openTerminalQuoteAudit = async (
  path: string,
): Promise<{ audit: RepairAudit; close(): Promise<void> }> => {
  const file = await open(path, 'wx', 0o600);
  try {
    const directory = await open(dirname(resolve(path)), 'r');
    try {
      await directory.sync();
    } finally {
      await directory.close();
    }
  } catch (error) {
    await file.close();
    throw error;
  }
  return {
    audit: async (event): Promise<void> => {
      const line = JSON.stringify({ at: new Date().toISOString(), ...event });
      await file.writeFile(`${line}\n`);
      await file.sync();
      console.log(line);
    },
    close: (): Promise<void> => file.close(),
  };
};

const main = async (): Promise<void> => {
  const options = parseTerminalRepairArgs(process.argv.slice(2));
  if (!config.databaseUrl) throw new Error('DATABASE_URL is required.');
  const headers = getTerminalRepairHeaders();
  const durableAudit = options.auditFile
    ? await openTerminalQuoteAudit(options.auditFile)
    : undefined;
  const audit: RepairAudit =
    durableAudit?.audit ??
    ((event): Promise<void> => {
      console.log(JSON.stringify({ at: new Date().toISOString(), ...event }));
      return Promise.resolve();
    });
  const db = createDb(config.databaseUrl, 1);
  logIdleClientErrors(db);
  try {
    if (options.explain) {
      const plan = await explainTerminalQuoteRows(db, options.symbols, options.intervals);
      const isBounded = isCandleReadBounded(plan);
      await audit({ type: 'explained', isBounded, scans: describeScans(plan) });
      if (!isBounded)
        throw new Error('This plan can read the whole candle table. Nothing was read.');
      return;
    }
    const rows = await selectTerminalQuoteRows(db, options.symbols, options.intervals);
    const sessions =
      rows.length > 0
        ? await fetchAlpacaCalendar(
            rows[0].time,
            rows[rows.length - 1].time,
            config.fetchTimeoutMs,
            headers,
          )
        : [];
    await audit({
      type: 'started',
      apply: options.apply,
      symbols: options.symbols,
      intervals: options.intervals,
    });
    const summary = await repairTerminalQuotes(
      rows,
      sessions,
      { audit, apply: (batch) => applyTerminalQuoteRepair(db, batch, sessions) },
      options.apply,
    );
    if (summary.conflicts > 0) process.exitCode = 1;
  } finally {
    await db.end();
    await durableAudit?.close();
  }
};

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((error: unknown) => {
    console.error('[repair-terminal-quotes]', error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}
