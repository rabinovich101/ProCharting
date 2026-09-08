/** Re-fetch complete stock history after changing corporate-action adjustment policy. */
/* eslint-disable no-console -- This maintenance CLI writes its JSONL audit to stdout. */
import { open } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { config } from './config.ts';
import { createDb, type Db, type DbQueryExecutor } from './db.ts';
import { INTERVAL_MS, isInterval, type Interval } from './intervals.ts';
import { CANDLE_SOURCE_PROVIDERS, validateCandle, type SourcedCandle } from './types.ts';
import { fetchStockCandlesForPersistence } from './upstream/stocks.ts';

const BATCH_SIZE = 1_000;
const FETCH_LIMIT = 10_000;
const FIELDS = ['open', 'high', 'low', 'close', 'volume'] as const;
/** Bound staging memory; larger series fail before applying any replacements. */
export const MAX_ADJUSTMENT_REPAIR_ROWS = 250_000;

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

export interface StagedAdjustmentRepair extends AdjustmentRepairPlan {
  checked: number;
}

interface AdjustmentRepairOptions {
  apply: boolean;
  symbols: string[] | null;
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
  /** Apply every replacement atomically, or return no times on a comparison conflict. */
  apply(
    key: AdjustmentRepairKey,
    replacements: readonly AdjustmentReplacement[],
  ): Promise<number[]>;
  audit(event: Record<string, unknown>): Promise<void>;
  sleep(ms: number): Promise<void>;
}

const canReplaceAdjustment = (before: SourcedCandle, after: SourcedCandle): boolean =>
  CANDLE_SOURCE_PROVIDERS.includes(before.sourceProvider) &&
  (after.sourceProvider === 'alpaca_sip' ||
    (after.sourceProvider === 'yahoo' && before.sourceProvider !== 'alpaca_sip'));

export const parseAdjustmentRepairArgs = (argv: readonly string[]): AdjustmentRepairOptions => {
  let apply = false;
  let symbols: string[] | null = null;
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
    } else if (name === '--audit-file' && value.length > 0) auditFile = value;
    else throw new Error(`Unknown or malformed option: ${arg}.`);
  }
  if (apply && !auditFile)
    throw new Error('--apply requires --audit-file=PATH for original tuples.');
  return { apply, symbols, auditFile };
};

/** Exact-key, whole-tuple repair; provider fallbacks never downgrade stored SIP. */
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
  const storedTimes = new Set<number>();
  for (const candle of stored) {
    if (storedTimes.has(candle.time)) duplicates.add(candle.time);
    storedTimes.add(candle.time);
  }
  for (const before of stored) {
    const after = candidates.get(before.time);
    if (
      !after ||
      duplicates.has(before.time) ||
      !canReplaceAdjustment(before, after) ||
      validateCandle(after) !== null
    ) {
      plan.unavailableTimes.push(before.time);
    } else if (FIELDS.every((field) => before[field] === after[field])) {
      plan.unchanged += 1;
    } else {
      plan.replacements.push({ before, after });
    }
  }
  return plan;
};

/** Lock and compare every original tuple; any conflict prevents the entire series update. */
export const applyAdjustmentRepair = async (
  db: DbQueryExecutor,
  key: AdjustmentRepairKey,
  replacements: readonly AdjustmentReplacement[],
): Promise<number[]> => {
  if (replacements.length === 0) return [];
  const times = new Set<number>();
  for (const { before, after } of replacements) {
    if (
      !canReplaceAdjustment(before, after) ||
      before.time !== after.time ||
      times.has(before.time) ||
      validateCandle(after) !== null
    )
      throw new Error('Refusing an invalid stock adjustment replacement.');
    times.add(before.time);
  }
  const result = await db.query(
    `with incoming as materialized (
       select * from unnest(
         $3::bigint[], $4::float8[], $5::float8[], $6::float8[], $7::float8[], $8::float8[],
         $9::float8[], $10::float8[], $11::float8[], $12::float8[], $13::float8[],
         $14::text[], $15::text[]
       ) as tuples(t, old_o, old_h, old_l, old_c, old_v, o, h, l, c, v,
                   old_provider, provider)
     ), matched as materialized (
       select existing.time from public.market_candles as existing
       join incoming on existing.time = incoming.t
       where existing.venue = 'stocks' and existing.symbol = $1 and existing.interval = $2
         and existing.source_provider = incoming.old_provider
         and row(existing.open, existing.high, existing.low, existing.close, existing.volume)
             is not distinct from row(incoming.old_o, incoming.old_h, incoming.old_l,
                                      incoming.old_c, incoming.old_v)
       order by existing.time for update of existing
     )
     update public.market_candles as existing
        set open = incoming.o, high = incoming.h, low = incoming.l,
            close = incoming.c, volume = incoming.v, source_provider = incoming.provider, adjustment_epoch = null
       from incoming join matched on matched.time = incoming.t
      where existing.venue = 'stocks' and existing.symbol = $1 and existing.interval = $2
        and existing.time = incoming.t
        and (select count(*) from matched) = cardinality($3::bigint[])
      returning existing.time`,
    [
      key.symbol,
      key.interval,
      replacements.map(({ before }) => before.time),
      ...FIELDS.map((field) => replacements.map(({ before }) => before[field])),
      ...FIELDS.map((field) => replacements.map(({ after }) => after[field])),
      replacements.map(({ before }) => before.sourceProvider),
      replacements.map(({ after }) => after.sourceProvider),
    ],
  );
  return result.rows.map((row: { time: number }) => Number(row.time));
};

/** Publish CLI repairs with their cache epoch and respect an active automatic repair lease. */
export const applyAdjustmentRepairWithEpoch = async (
  db: Db,
  key: AdjustmentRepairKey,
  replacements: readonly AdjustmentReplacement[],
): Promise<number[]> => {
  if (replacements.length === 0) return [];
  const client = await db.connect();
  let discardClient = false;
  try {
    await client.query('begin');
    await client.query(
      `insert into public.stock_adjustment_state (symbol) values ($1)
      on conflict (symbol) do nothing`,
      [key.symbol],
    );
    const state = await client.query<{ busy: boolean | null }>(
      `select pending and lease_expires_at > clock_timestamp() as busy
      from public.stock_adjustment_state where symbol = $1 for update`,
      [key.symbol],
    );
    if (state.rows[0]?.busy === true)
      throw new Error(`An adjustment repair is active for ${key.symbol}.`);
    const applied = await applyAdjustmentRepair(client, key, replacements);
    if (applied.length !== replacements.length) {
      await client.query('rollback');
      return [];
    }
    await client.query(
      `update public.stock_adjustment_state
      set epoch = epoch + 1, checked_at = null where symbol = $1`,
      [key.symbol],
    );
    await client.query('commit');
    return applied;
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

/** Stage and audit bounded provider windows without writing a partially repaired series. */
export const stageAdjustmentRepair = async (
  key: AdjustmentRepairKey,
  dependencies: Pick<AdjustmentRepairDependencies, 'load' | 'fetch' | 'audit' | 'sleep'>,
  maximumRows = MAX_ADJUSTMENT_REPAIR_ROWS,
): Promise<StagedAdjustmentRepair> => {
  if (
    !Number.isSafeInteger(maximumRows) ||
    maximumRows < 0 ||
    maximumRows > MAX_ADJUSTMENT_REPAIR_ROWS
  ) {
    throw new Error('Invalid adjustment repair staging limit.');
  }
  const staged: StagedAdjustmentRepair = {
    replacements: [],
    unavailableTimes: [],
    unchanged: 0,
    checked: 0,
  };
  let afterTime = 0;
  for (;;) {
    const loaded = await dependencies.load(key, afterTime, BATCH_SIZE);
    if (loaded.length === 0) return staged;
    if (
      loaded.length > BATCH_SIZE ||
      loaded.some((row, index) => row.time <= (loaded[index - 1]?.time ?? afterTime))
    ) {
      throw new Error('Stored repair pages must be bounded and strictly ascending.');
    }
    // Sparse history can span years; calendar bounds prevent provider-limit truncation.
    const endTime = loaded[0].time + INTERVAL_MS[key.interval] * (FETCH_LIMIT - 2);
    const stored = loaded.filter((row) => row.time <= endTime);
    staged.checked += stored.length;
    if (staged.checked > maximumRows) {
      throw new Error(`Series exceeds the ${maximumRows}-row repair staging limit.`);
    }
    afterTime = stored[stored.length - 1].time;
    const fetched = await dependencies.fetch(key, stored[0].time, afterTime);
    const plan = planAdjustmentRepair(stored, fetched);
    staged.replacements.push(...plan.replacements);
    staged.unavailableTimes.push(...plan.unavailableTimes);
    staged.unchanged += plan.unchanged;
    if (plan.replacements.length > 0 || plan.unavailableTimes.length > 0) {
      await dependencies.audit({ type: 'planned', key, ...plan });
    }
    await dependencies.sleep(25);
  }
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
      const plan = await stageAdjustmentRepair(key, dependencies);
      summary.checked += plan.checked;
      summary.changed += plan.replacements.length;
      summary.unavailable += plan.unavailableTimes.length;
      if (apply && plan.unavailableTimes.length === 0 && plan.replacements.length > 0) {
        const appliedTimes = await dependencies.apply(key, plan.replacements);
        summary.applied += appliedTimes.length;
        summary.conflicts += plan.replacements.length - appliedTimes.length;
        await dependencies.audit({ type: 'applied', key, appliedTimes });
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
  try {
    const selected = await db.query(
      `select distinct symbol, interval from public.market_candles
        where venue = 'stocks'
          and ($1::text[] is null or symbol = any($1::text[]))
        order by symbol, interval`,
      [options.symbols],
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
              and time > $3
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
            )
          ).candles,
        apply: (key, replacements) => applyAdjustmentRepairWithEpoch(db, key, replacements),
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
