/** Re-fetch stored SIP tuples after changing their adjustment or verification policy. */
/* eslint-disable no-console -- This maintenance CLI writes its JSONL audit to stdout. */
import { open } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { config } from './config.ts';
import { createDb, logIdleClientErrors, type DbQueryExecutor } from './db.ts';
import { INTERVAL_MS, isInterval, type Interval } from './intervals.ts';
import { validateCandle, venueAllowsNonPositivePrices, type SourcedCandle } from './types.ts';
import { fetchStockCandlesForPersistence } from './upstream/stocks.ts';

const BATCH_SIZE = 1_000;
const FETCH_LIMIT = 10_000;
const FIELDS = ['open', 'high', 'low', 'close', 'volume'] as const;

export interface AdjustmentRepairKey {
  symbol: string;
  interval: Interval;
}

export interface AdjustmentReplacement {
  before: SourcedCandle;
  after: SourcedCandle;
}

export interface AdjustmentRepairPlan {
  replacements: AdjustmentReplacement[];
  unavailableTimes: number[];
  unchanged: number;
}

interface AdjustmentRepairOptions {
  apply: boolean;
  symbols: string[] | null;
  intervals: Interval[] | null;
  auditFile: string | undefined;
}

export interface AdjustmentRepairSummary {
  series: number;
  checked: number;
  changed: number;
  applied: number;
  unavailable: number;
  conflicts: number;
  failed: number;
}

export interface AdjustmentRepairDependencies {
  load(key: AdjustmentRepairKey, afterTime: number, limit: number): Promise<SourcedCandle[]>;
  fetch(key: AdjustmentRepairKey, startTime: number, endTime: number): Promise<SourcedCandle[]>;
  apply(
    key: AdjustmentRepairKey,
    replacements: readonly AdjustmentReplacement[],
  ): Promise<number[]>;
  audit(event: Record<string, unknown>): Promise<void>;
  sleep(ms: number): Promise<void>;
}

export const parseAdjustmentRepairArgs = (argv: readonly string[]): AdjustmentRepairOptions => {
  let apply = false;
  let symbols: string[] | null = null;
  let intervals: Interval[] | null = null;
  let auditFile: string | undefined;
  const seen = new Set<string>();
  for (const arg of argv) {
    const [name, ...valueParts] = arg.split('=');
    if (seen.has(name)) throw new Error(`Duplicate option: ${name}.`);
    seen.add(name);
    const value = valueParts.join('=');
    if (name === '--apply' && valueParts.length === 0) apply = true;
    else if (name === '--symbols' && value.length > 0) {
      symbols = [...new Set(value.split(',').map((symbol) => symbol.trim().toUpperCase()))];
      if (symbols.some((symbol) => !/^[A-Z0-9][A-Z0-9.-]*$/.test(symbol))) {
        throw new Error('--symbols must contain comma-separated stock symbols.');
      }
    } else if (name === '--intervals' && value.length > 0) {
      const names = [...new Set(value.split(',').map((interval) => interval.trim()))];
      if (!names.every(isInterval)) {
        throw new Error('--intervals must contain comma-separated lake intervals.');
      }
      intervals = names;
    } else if (name === '--audit-file' && value.length > 0) auditFile = value;
    else throw new Error(`Unknown or malformed option: ${arg}.`);
  }
  if (apply && !auditFile)
    throw new Error('--apply requires --audit-file=PATH for original tuples.');
  return { apply, symbols, intervals, auditFile };
};

/** Exact-key, whole-tuple repair; absent, ambiguous and fallback rows cannot replace SIP. */
export const planAdjustmentRepair = (
  stored: readonly SourcedCandle[],
  fetched: readonly SourcedCandle[],
): AdjustmentRepairPlan => {
  const plan: AdjustmentRepairPlan = { replacements: [], unavailableTimes: [], unchanged: 0 };
  const candidates = new Map<number, SourcedCandle>();
  const duplicates = new Set<number>();
  for (const candle of fetched) {
    if (candidates.has(candle.time)) duplicates.add(candle.time);
    candidates.set(candle.time, candle);
  }
  for (const before of stored) {
    if (before.sourceProvider !== 'alpaca_sip') continue;
    const after = candidates.get(before.time);
    if (
      !after ||
      duplicates.has(before.time) ||
      after.sourceProvider !== 'alpaca_sip' ||
      after.isUnproven ||
      validateCandle(after) !== null
    ) {
      plan.unavailableTimes.push(before.time);
    } else if (
      FIELDS.every((field) => before[field] === after[field]) ||
      // An adjustment moves every price. Only a stored row the extreme check clamped differs
      // from SIP's bar by narrower extremes alone; a fetch that could not run the check must
      // not restore the refused print (see upsertCandlesWithExecutor in db.ts).
      (before.open === after.open &&
        before.close === after.close &&
        before.volume === after.volume &&
        after.low <= before.low &&
        after.high >= before.high)
    ) {
      plan.unchanged += 1;
    } else {
      plan.replacements.push({ before, after });
    }
  }
  return plan;
};

/** Each UPDATE is atomic and compares the fetched snapshot before replacing any tuple. */
export const applyAdjustmentRepair = async (
  db: DbQueryExecutor,
  key: AdjustmentRepairKey,
  replacements: readonly AdjustmentReplacement[],
): Promise<number[]> => {
  if (replacements.length === 0) return [];
  const times = new Set<number>();
  for (const { before, after } of replacements) {
    if (
      before.sourceProvider !== 'alpaca_sip' ||
      after.sourceProvider !== 'alpaca_sip' ||
      before.time !== after.time ||
      times.has(before.time) ||
      validateCandle(after) !== null
    )
      throw new Error('Refusing an invalid SIP adjustment replacement.');
    times.add(before.time);
  }
  const result = await db.query(
    `update public.market_candles as existing
        set open = incoming.o, high = incoming.h, low = incoming.l,
            close = incoming.c, volume = incoming.v
       from unnest(
         $3::bigint[], $4::float8[], $5::float8[], $6::float8[], $7::float8[], $8::float8[],
         $9::float8[], $10::float8[], $11::float8[], $12::float8[], $13::float8[]
       ) as incoming(t, old_o, old_h, old_l, old_c, old_v, o, h, l, c, v)
      where existing.venue = 'stocks' and existing.symbol = $1 and existing.interval = $2
        and existing.time = incoming.t and existing.source_provider = 'alpaca_sip'
        and row(existing.open, existing.high, existing.low, existing.close, existing.volume)
            is not distinct from row(incoming.old_o, incoming.old_h, incoming.old_l,
                                     incoming.old_c, incoming.old_v)
      returning existing.time`,
    [
      key.symbol,
      key.interval,
      replacements.map(({ before }) => before.time),
      ...FIELDS.map((field) => replacements.map(({ before }) => before[field])),
      ...FIELDS.map((field) => replacements.map(({ after }) => after[field])),
    ],
  );
  return result.rows.map((row: { time: number }) => Number(row.time));
};

export const repairCandleAdjustments = async (
  keys: readonly AdjustmentRepairKey[],
  dependencies: AdjustmentRepairDependencies,
  apply = false,
): Promise<AdjustmentRepairSummary> => {
  const summary = {
    series: 0,
    checked: 0,
    changed: 0,
    applied: 0,
    unavailable: 0,
    conflicts: 0,
    failed: 0,
  };
  for (const key of keys) {
    summary.series += 1;
    try {
      let afterTime = 0;
      for (;;) {
        const loaded = await dependencies.load(key, afterTime, BATCH_SIZE);
        if (loaded.length === 0) break;
        if (loaded.some((row, index) => row.time <= (loaded[index - 1]?.time ?? afterTime))) {
          throw new Error('Stored repair rows must be strictly ascending.');
        }
        // Sparse SIP history can span years. Bound the calendar window so the
        // provider's 10k canonical-bar limit cannot truncate an earlier target.
        const endTime = loaded[0].time + INTERVAL_MS[key.interval] * (FETCH_LIMIT - 2);
        const stored = loaded.filter((row) => row.time <= endTime);
        afterTime = stored[stored.length - 1].time;
        const fetched = await dependencies.fetch(key, stored[0].time, afterTime);
        const plan = planAdjustmentRepair(stored, fetched);
        summary.checked += stored.filter((row) => row.sourceProvider === 'alpaca_sip').length;
        summary.changed += plan.replacements.length;
        summary.unavailable += plan.unavailableTimes.length;
        if (plan.replacements.length > 0 || plan.unavailableTimes.length > 0) {
          await dependencies.audit({ type: 'planned', key, ...plan });
        }
        if (apply && plan.replacements.length > 0) {
          const appliedTimes = await dependencies.apply(key, plan.replacements);
          summary.applied += appliedTimes.length;
          summary.conflicts += plan.replacements.length - appliedTimes.length;
          await dependencies.audit({ type: 'applied', key, appliedTimes });
        }
        await dependencies.sleep(25);
      }
      await dependencies.audit({ type: 'series-complete', key, summary: { ...summary } });
    } catch (error) {
      summary.failed += 1;
      await dependencies.audit({
        type: 'failed',
        key,
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }
  return summary;
};

const main = async (): Promise<void> => {
  const options = parseAdjustmentRepairArgs(process.argv.slice(2));
  if (!config.databaseUrl) throw new Error('DATABASE_URL is required.');
  // Exclusive creation protects earlier repair evidence from an accidental rerun.
  const auditFile = options.auditFile ? await open(options.auditFile, 'wx', 0o600) : undefined;
  const audit = async (event: Record<string, unknown>): Promise<void> => {
    const line = JSON.stringify({ timestamp: new Date().toISOString(), ...event });
    if (auditFile) {
      await auditFile.writeFile(`${line}\n`);
      await auditFile.sync();
    }
    console.log(line);
  };
  const db = createDb(config.databaseUrl, 2);
  logIdleClientErrors(db);
  try {
    const selected = await db.query(
      `select distinct symbol, interval from public.market_candles
        where venue = 'stocks' and source_provider = 'alpaca_sip'
          and ($1::text[] is null or symbol = any($1::text[]))
          and ($2::text[] is null or interval = any($2::text[]))
        order by symbol, interval`,
      [options.symbols, options.intervals],
    );
    const keys = selected.rows.map(
      (row: { symbol: string; interval: string }): AdjustmentRepairKey => {
        if (!isInterval(row.interval))
          throw new Error(`Unsupported stored interval: ${row.interval}.`);
        return { symbol: row.symbol, interval: row.interval };
      },
    );
    await audit({ type: 'started', apply: options.apply, series: keys.length });
    const summary = await repairCandleAdjustments(
      keys,
      {
        load: async (key, afterTime, limit) => {
          const result = await db.query(
            `select time, open, high, low, close, volume, source_provider as "sourceProvider"
             from public.market_candles
            where venue = 'stocks' and symbol = $1 and interval = $2
              and source_provider = 'alpaca_sip' and time > $3
            order by time limit $4`,
            [key.symbol, key.interval, afterTime, limit],
          );
          return result.rows as SourcedCandle[];
        },
        fetch: async (key, startTime, endTime) =>
          (
            await fetchStockCandlesForPersistence(
              key.symbol,
              key.interval,
              startTime,
              endTime,
              FETCH_LIMIT,
              config.fetchTimeoutMs,
              undefined,
              { allowNonPositivePrices: venueAllowsNonPositivePrices('stocks') },
            )
          ).candles,
        apply: (key, replacements) => applyAdjustmentRepair(db, key, replacements),
        audit,
        sleep: (ms) => delay(ms),
      },
      options.apply,
    );
    await audit({ type: 'finished', apply: options.apply, ...summary });
    if (summary.unavailable > 0 || summary.conflicts > 0 || summary.failed > 0)
      process.exitCode = 1;
  } finally {
    await db.end();
    await auditFile?.close();
  }
};

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((error: unknown) => {
    console.error('[repair-adjustments]', error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}
