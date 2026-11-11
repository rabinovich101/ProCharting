/**
 * Fold the off-phase daily rows Yahoo's live-quote clock left behind.
 *
 * Before `realignYahooDailyLiveQuote` existed, a `1d` response whose forming day was keyed
 * at `regularMarketTime` was persisted under that moving key. Nothing collapsed it: the
 * two-level defence for `1w`/`1M` does not run for daily, `omitYahooIntradayLiveQuote`
 * only covers intraday, and `canonicalCandlePredicate` degrades to `true` because there is
 * no `LEGACY_YAHOO_INTRADAY_INTERVAL_MS['1d']`.
 *
 * Every US symbol sampled in production carried the residue -- `2026-08-24T20:00:00Z`
 * beside a real `2026-08-24T13:30:00Z` on SPY, NVDA, AAPL and nine others; VST also at
 * `2026-08-12T14:16:41Z` and `18:44:04Z`. Charts painted two candles for one day. Ingest
 * no longer mints them, but the stored rows stay until this runs.
 *
 * Three outcomes per off-phase row:
 *   - its day already has a canonical bar: delete the off-phase row. The canonical bar is
 *     the later, settled observation of the same cumulative session (and increasingly an
 *     `alpaca_sip` row), so merging could only regress it. MRNA's junk row carried
 *     18,498,650 shares against the canonical row's 18,570,700.
 *   - its day has no canonical bar at all: the moving key won outright and this row is the
 *     only record of that session. Re-key it, then delete the original.
 *   - its day's canonical bar is Yahoo's untraded placeholder (flat, zero volume) and this
 *     row carries volume: a thin name's session reached the lake only under the quote clock.
 *     AFJKR 2026-09-18 held `13:30Z 0.15 v0` beside `20:00:00Z 0.1234 v907`; Nasdaq's
 *     record is 0.1234 on 794 shares (907 is 09-11's volume, carried in Yahoo's rollup), so
 *     the twin holds the session's only real price. The row replaces the placeholder at the
 *     canonical key instead of being deleted. A SIP placeholder is kept, as AFJKR's turned
 *     out to be in the 2026-09-29 run. Where Yahoo publishes a settled row for that day the
 *     next refresh restates it: CXCQ 09-24 was replaced (416 shares) and went back to Yahoo's
 *     flat zero-volume row within the hour.
 *
 * The canonical phase is read from the series rather than assumed, because this table also
 * holds indices, forex, commodities and bonds, whose daily bars do not sit on New York's
 * 13:30Z. `inferCanonicalPhases` preserves a supported one-hour seasonal phase while the
 * per-row planner removes or re-keys quote-clock observations around those anchors.
 *
 * Usage: npm --prefix services/market-data run repair-daily --
 *   [--venue=V] [--limit=N] [--sleep-ms=N] [--dry-run]
 * The runtime image carries only `dist/`, so there it is
 *   node dist/services/market-data/src/repair-daily-candles.js [same flags]
 */
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';

import { config } from './config.ts';
import {
  createDb,
  logHeldClientErrors,
  logIdleClientErrors,
  upsertCandlesInTransactionDetailed,
  type Db,
  type DbQueryExecutor,
} from './db.ts';
import { INTERVAL_MS } from './intervals.ts';
import {
  DAILY_SERIES_VENUES,
  isDailySeriesVenue,
  isVenue,
  type SourcedCandle,
  type Venue,
} from './types.ts';

const DAY_MS = INTERVAL_MS['1d'];
const MINUTE_MS = INTERVAL_MS['1m'];
const DEFAULT_SLEEP_MS = 25;

export interface DailySeriesKey {
  venue: Venue;
  symbol: string;
}

export interface DailyRepairPlan {
  /** Off-phase keys to remove. Every one is either redundant or superseded by `rekeyed`. */
  deleteTimes: number[];
  /** Sole records of a session, moved onto the series' own phase. */
  rekeyed: SourcedCandle[];
}

export interface DailyRepairRekeyMapping {
  sourceTime: number;
  targetTime: number;
}

export interface DailyRepairPreview {
  plan: DailyRepairPlan;
  rekeyMappings: DailyRepairRekeyMapping[];
}

export interface DailyRepairDependencies {
  load(key: DailySeriesKey): Promise<SourcedCandle[]>;
  apply(key: DailySeriesKey, plan: DailyRepairPlan): Promise<DailyRepairPlan | void>;
  sleep(ms: number): Promise<void>;
}

export interface DailyRepairSummary {
  series: number;
  repaired: number;
  deleted: number;
  rekeyed: number;
  skipped: number;
  failed: number;
}

const isoTime = (time: number): string => new Date(time).toISOString();

/**
 * Describe every row a dry run would remove and the exact source-to-target moves selected
 * by the planner. Validate the provenance before printing so the preview cannot invent,
 * omit or mislabel a write target if the planner's shape changes later.
 */
export const formatDailyRepairDryRun = (
  key: DailySeriesKey,
  plan: DailyRepairPlan,
  rekeyMappings: readonly DailyRepairRekeyMapping[],
): string => {
  const deleteTimes = new Set(plan.deleteTimes);
  const targetTimes = new Set(plan.rekeyed.map((row) => row.time));
  const sourceTimes = new Set<number>();
  const mappedTargets = new Set<number>();
  for (const mapping of rekeyMappings) {
    if (
      sourceTimes.has(mapping.sourceTime) ||
      !deleteTimes.has(mapping.sourceTime) ||
      !targetTimes.has(mapping.targetTime)
    ) {
      throw new Error(`Invalid re-key preview for ${key.venue}:${key.symbol}.`);
    }
    sourceTimes.add(mapping.sourceTime);
    mappedTargets.add(mapping.targetTime);
  }
  if ([...targetTimes].some((targetTime) => !mappedTargets.has(targetTime))) {
    throw new Error(`Cannot describe every re-key target for ${key.venue}:${key.symbol}.`);
  }

  const sortedMappings = [...rekeyMappings].sort(
    (left, right) => left.sourceTime - right.sourceTime || left.targetTime - right.targetTime,
  );

  return (
    `[repair-daily] would drop ${plan.deleteTimes.length} and re-key ` +
    `${plan.rekeyed.length} row(s) for ${key.venue}:${key.symbol}: ` +
    `delete-times=${plan.deleteTimes.map(isoTime).join(', ')}; ` +
    `re-key-mappings=${
      sortedMappings.length > 0
        ? sortedMappings
            .map(({ sourceTime, targetTime }) => `${isoTime(sourceTime)} -> ${isoTime(targetTime)}`)
            .join(', ')
        : 'none'
    }`
  );
};

interface DailyRepairCliOptions {
  limit: number | null;
  sleepMs: number;
  dryRun: boolean;
  venue: Venue | null;
}

const parsePositiveInteger = (
  value: string | undefined,
  name: string,
  fallback: number,
  minimum: number,
): number => {
  if (value === undefined) return fallback;
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < minimum) {
    throw new Error(`${name} must be an integer >= ${minimum}.`);
  }
  return parsed;
};

export const parseDailyRepairArgs = (argv: string[]): DailyRepairCliOptions => {
  const options = new Map<string, string>();
  let dryRun = false;
  for (const arg of argv) {
    if (arg === '--dry-run') {
      dryRun = true;
      continue;
    }
    const match = /^--(limit|sleep-ms|venue)=(.*)$/.exec(arg);
    if (!match) {
      throw new Error(
        `Unknown or malformed option: ${arg}. Expected --limit=N, --sleep-ms=N, --venue=V or --dry-run.`,
      );
    }
    if (options.has(match[1])) throw new Error(`Duplicate option: --${match[1]}.`);
    options.set(match[1], match[2]);
  }

  const venue = options.get('venue');
  if (venue !== undefined && !isDailySeriesVenue(venue)) {
    throw new Error(`--venue must be one of ${DAILY_SERIES_VENUES.join(', ')}.`);
  }

  return {
    limit:
      options.get('limit') === undefined
        ? null
        : parsePositiveInteger(options.get('limit'), '--limit', 1, 1),
    sleepMs: parsePositiveInteger(options.get('sleep-ms'), '--sleep-ms', DEFAULT_SLEEP_MS, 0),
    dryRun,
    venue: venue ?? null,
  };
};

/**
 * Model safety constraints used before any row can be classified as foreign.
 *
 * Minute-aligned Yahoo and legacy rows vote on the dominant phase; SIP rows are explicit
 * anchors, while other external rows never vote. A weak non-seasonal plurality fails closed.
 * A repeated off-canonical phase is repairable only when every occurrence has a canonical
 * twin; otherwise it may be a real non-hour schedule regime. An unproven one-hour sibling
 * may be deleted when its canonical twin exists, but is never re-keyed speculatively.
 */
const HOUR_MS = 60 * MINUTE_MS;
const MIN_NON_SEASONAL_PHASE_DOMINANCE = 3;

const isRepairableYahooSource = (row: SourcedCandle): boolean =>
  row.sourceProvider === 'yahoo' || row.sourceProvider === 'legacy';

/** Yahoo's row for a session with no prints: flat at the previous close, zero volume. */
const isUntradedPlaceholder = (row: SourcedCandle): boolean =>
  row.volume === 0 && row.open === row.high && row.open === row.low && row.open === row.close;

const isPhaseModelSource = (row: SourcedCandle): boolean =>
  isRepairableYahooSource(row) || row.sourceProvider === 'alpaca_sip';

const phaseDistance = (left: number, right: number): number => {
  const distance = Math.abs(left - right);
  return Math.min(distance, DAY_MS - distance);
};

const projectToPhase = (time: number, phase: number): number =>
  Math.floor((time - phase) / DAY_MS) * DAY_MS + phase;

/**
 * Infer only phases strong enough to protect as canonical.
 *
 * Alpaca SIP rows are authoritative anchors. Other external rows remain protected from
 * repair, but never vote on what Yahoo's canonical phase is. Yahoo-only series use the
 * dominant minute-aligned phase. A one-hour sibling is protected only when it has enough
 * evidence to be a seasonal regime: two observations, the newest minute-aligned tail, or
 * an explicit SIP anchor. A weak non-seasonal plurality makes the series ambiguous, so the
 * repair does nothing.
 */
const inferCanonicalPhases = (rows: readonly SourcedCandle[]): Set<number> | null => {
  const counts = new Map<number, number>();
  const authoritative = new Set<number>();
  let finalMinuteAlignedPhase: number | undefined;

  for (const row of rows) {
    const phase = row.time % DAY_MS;
    if (row.sourceProvider === 'alpaca_sip') authoritative.add(phase);
    if (isPhaseModelSource(row) && row.time % MINUTE_MS === 0) {
      counts.set(phase, (counts.get(phase) ?? 0) + 1);
      finalMinuteAlignedPhase = phase;
    }
  }

  const ranked = [...counts.entries()].sort(
    ([leftPhase, leftCount], [rightPhase, rightCount]) =>
      rightCount - leftCount || leftPhase - rightPhase,
  );
  const primary = ranked[0];
  if (authoritative.size === 0 && primary !== undefined) {
    const [primaryPhase, primaryCount] = primary;
    const competing = ranked
      .slice(1)
      .some(
        ([phase, count]) => phaseDistance(primaryPhase, phase) !== HOUR_MS && count >= primaryCount,
      );
    if (competing) return null;

    const weakPlurality = ranked
      .slice(1)
      .some(
        ([phase, count]) =>
          phaseDistance(primaryPhase, phase) !== HOUR_MS &&
          primaryCount < count * MIN_NON_SEASONAL_PHASE_DOMINANCE,
      );
    if (weakPlurality) return null;
  }

  const anchors = new Set(authoritative);
  if (authoritative.size === 0 && primary !== undefined) anchors.add(primary[0]);
  const canonical = new Set(anchors);
  for (const [phase, count] of counts) {
    const isSeasonalSibling = [...anchors].some(
      (anchor) => phaseDistance(anchor, phase) === HOUR_MS,
    );
    const hasRegimeEvidence =
      count >= 2 || phase === finalMinuteAlignedPhase || authoritative.has(phase);
    if (isSeasonalSibling && hasRegimeEvidence) {
      canonical.add(phase);
    }
  }
  return canonical;
};

/**
 * Decide what one ascending daily series needs, without touching a database.
 *
 * Returns an empty plan when nothing is foreign, so a clean or too-short series is left
 * exactly as it is.
 *
 * A forex orphan is deleted, never re-keyed. Yahoo keys FX bars only at London midnight
 * Monday to Friday (Sun-Thu 23:00Z under BST, Mon-Fri 00:00Z under GMT, every pair over two
 * years), and every forex orphan the lake held on 2026-09-28 -- 23 of them -- was a quote
 * stamped between Friday's close and Monday's bar: a stale quote while FX was shut, or a
 * Sunday-evening tick after the reopen. Projected, they became bars Yahoo never publishes
 * (EURUSD=X 2026-09-20T21:45:07Z onto 2026-09-19T23:00Z, a London Sunday). A weekday quote
 * row no longer becomes an orphan: `realignYahooDailyLiveQuote` keys the current session's at
 * the period start and drops an earlier session's. Commodities and bonds keep the projection:
 * Yahoo keys their special days off-phase for real (GC=F 2025-11-28 at 14:30Z), and the
 * unpaired-phase rule above leaves every one of those series untouched.
 */
export const planDailyCandleRepairPreview = (
  rows: readonly SourcedCandle[],
  venue?: Venue,
): DailyRepairPreview => {
  const plan: DailyRepairPlan = { deleteTimes: [], rekeyed: [] };
  const rekeyMappings: DailyRepairRekeyMapping[] = [];
  const canonicalPhases = inferCanonicalPhases(rows);
  if (canonicalPhases === null || canonicalPhases.size === 0) {
    return { plan, rekeyMappings };
  }

  const canonical = rows.map((row) => canonicalPhases.has(row.time % DAY_MS));
  const canonicalRows = rows.filter((_row, index) => canonical[index]);
  const canonicalByTime = new Map(canonicalRows.map((row) => [row.time, row]));
  const occupied = new Set(canonicalByTime.keys());
  const previousCanonical: Array<SourcedCandle | undefined> = [];
  const nextCanonical: Array<SourcedCandle | undefined> = [];
  const rekeyedByTime = new Map<number, SourcedCandle>();

  let anchor: SourcedCandle | undefined;
  for (const [index, row] of rows.entries()) {
    previousCanonical[index] = anchor;
    if (canonical[index]) anchor = row;
  }
  anchor = undefined;
  for (let index = rows.length - 1; index >= 0; index -= 1) {
    nextCanonical[index] = anchor;
    if (canonical[index]) anchor = rows[index];
  }

  const occupiedTargetsFor = (row: SourcedCandle): Set<number> => {
    const targets = new Set<number>();
    for (const phase of canonicalPhases) {
      const target = projectToPhase(row.time, phase);
      if (occupied.has(target)) targets.add(target);
    }
    return targets;
  };

  const offCanonicalByPhase = new Map<number, SourcedCandle[]>();
  for (const [index, row] of rows.entries()) {
    if (!isRepairableYahooSource(row) || canonical[index]) continue;
    const phase = row.time % DAY_MS;
    const phaseRows = offCanonicalByPhase.get(phase) ?? [];
    phaseRows.push(row);
    offCanonicalByPhase.set(phase, phaseRows);
  }
  const hasSupportedUnpairedPhase = [...offCanonicalByPhase.values()].some(
    (phaseRows) =>
      phaseRows.length >= 2 && phaseRows.some((row) => occupiedTargetsFor(row).size === 0),
  );
  if (hasSupportedUnpairedPhase) return { plan, rekeyMappings };

  const queueRekey = (row: SourcedCandle, target: number): void => {
    rekeyMappings.push({ sourceTime: row.time, targetTime: target });
    const existing = rekeyedByTime.get(target);
    rekeyedByTime.set(
      target,
      existing === undefined
        ? { ...row, time: target }
        : {
            ...row,
            time: target,
            open: existing.open,
            high: Math.max(existing.high, row.high),
            low: Math.min(existing.low, row.low),
            volume: Math.max(existing.volume, row.volume),
          },
    );
  };

  for (const [index, row] of rows.entries()) {
    if (!isRepairableYahooSource(row) || canonical[index]) continue;

    const occupiedTargets = occupiedTargetsFor(row);

    if (occupiedTargets.size === 1) {
      const [target] = occupiedTargets;
      const canonicalRow = canonicalByTime.get(target);
      plan.deleteTimes.push(row.time);
      // The upsert only replaces a row of equal or lower rank, so a legacy twin never
      // lands on a Yahoo placeholder; it would refuse and roll back the whole series.
      if (
        row.volume > 0 &&
        canonicalRow !== undefined &&
        isRepairableYahooSource(canonicalRow) &&
        (row.sourceProvider === 'yahoo' || canonicalRow.sourceProvider === 'legacy') &&
        isUntradedPlaceholder(canonicalRow)
      ) {
        queueRekey(row, target);
      }
      continue;
    }
    if (occupiedTargets.size > 1) continue;

    const isUnprovenSeasonalPhase = [...canonicalPhases].some(
      (phase) => phaseDistance(row.time % DAY_MS, phase) === HOUR_MS,
    );
    if (isUnprovenSeasonalPhase) continue;

    const before = previousCanonical[index];
    const after = nextCanonical[index];
    if (!before || !after) continue;
    const neighbour = row.time - before.time <= after.time - row.time ? before : after;
    const target = projectToPhase(row.time, neighbour.time % DAY_MS);
    if (target <= before.time || target >= after.time) continue;

    plan.deleteTimes.push(row.time);
    if (venue === 'forex') continue;
    queueRekey(row, target);
  }

  plan.rekeyed = [...rekeyedByTime.values()];
  const rekeyTargets = new Set(plan.rekeyed.map((row) => row.time));
  plan.deleteTimes = plan.deleteTimes.filter((time) => !rekeyTargets.has(time));
  return { plan, rekeyMappings };
};

export const planDailyCandleRepair = (
  rows: readonly SourcedCandle[],
  venue?: Venue,
): DailyRepairPlan => planDailyCandleRepairPreview(rows, venue).plan;

export const repairDailyCandles = async (
  keys: readonly DailySeriesKey[],
  dependencies: DailyRepairDependencies,
  sleepMs = DEFAULT_SLEEP_MS,
): Promise<DailyRepairSummary> => {
  const summary: DailyRepairSummary = {
    series: 0,
    repaired: 0,
    deleted: 0,
    rekeyed: 0,
    skipped: 0,
    failed: 0,
  };

  for (const key of keys) {
    summary.series += 1;
    try {
      const plan = planDailyCandleRepair(await dependencies.load(key), key.venue);
      if (plan.deleteTimes.length === 0) {
        summary.skipped += 1;
        console.warn(
          `[repair-daily] ${key.venue}:${key.symbol} skipped; phase anomaly has no safe repair plan.`,
        );
      } else {
        const appliedPlan = (await dependencies.apply(key, plan)) ?? plan;
        if (appliedPlan.deleteTimes.length === 0) {
          summary.skipped += 1;
          console.warn(`[repair-daily] ${key.venue}:${key.symbol} skipped after locked re-plan.`);
        } else {
          summary.repaired += 1;
          summary.deleted += appliedPlan.deleteTimes.length;
          summary.rekeyed += appliedPlan.rekeyed.length;
        }
      }
    } catch (error) {
      summary.failed += 1;
      console.warn(
        `[repair-daily] ${key.venue}:${key.symbol} failed:`,
        error instanceof Error ? error.message : error,
      );
    }
    if (sleepMs > 0) await dependencies.sleep(sleepMs);
  }

  return summary;
};

/**
 * Broadly queue series with a repairable local phase break. The in-memory planner remains
 * the final authority and intentionally returns no work when the evidence is ambiguous.
 */
export const selectDailyRepairKeys = async (
  db: Db,
  limit: number | null,
  venue: Venue | null = null,
): Promise<DailySeriesKey[]> => {
  const result = await db.query(
    `with marked as (
        select venue, symbol, time, source_provider,
              mod(time, $2::bigint) as phase,
              lag(mod(time, $2::bigint)) over series as previous_phase,
              lead(mod(time, $2::bigint)) over series as next_phase
         from public.market_candles
        where interval = '1d' and ($4::text is null or venue = $4)
       window series as (partition by venue, symbol order by time)
     )
      select venue, symbol
      from marked
      group by venue, symbol
      having bool_or(
        source_provider in ('yahoo', 'legacy')
        and
        previous_phase is not null
              and previous_phase <> phase
              and (mod(time, $3::bigint) <> 0 or (next_phase is not null and next_phase <> phase))
            )
      order by venue, symbol
      limit $1`,
    [limit, DAY_MS, MINUTE_MS, venue],
  );

  return result.rows.flatMap((row: Record<string, unknown>) => {
    const venue = String(row.venue);
    return isVenue(venue) ? [{ venue, symbol: String(row.symbol) }] : [];
  });
};

const loadDailySeries = async (
  db: DbQueryExecutor,
  key: DailySeriesKey,
): Promise<SourcedCandle[]> => {
  const result = await db.query(
    `select time, open, high, low, close, volume, source_provider
       from public.market_candles
      where venue = $1 and symbol = $2 and interval = '1d'
      order by time asc`,
    [key.venue, key.symbol],
  );

  return result.rows.map((row: Record<string, unknown>) => ({
    time: Number(row.time),
    open: Number(row.open),
    high: Number(row.high),
    low: Number(row.low),
    close: Number(row.close),
    volume: Number(row.volume),
    sourceProvider: row.source_provider as SourcedCandle['sourceProvider'],
  }));
};

/**
 * Write the moved rows and drop the originals together. Split across two statements, a
 * failure between them would delete the only record of a session.
 */
export const applyDailyRepair = async (db: Db, key: DailySeriesKey): Promise<DailyRepairPlan> => {
  const client = await db.connect();
  const stopLoggingClientErrors = logHeldClientErrors(client);
  let discardClient = false;
  try {
    await client.query('begin');
    await client.query('lock table public.market_candles in share row exclusive mode');
    const plan = planDailyCandleRepair(await loadDailySeries(client, key), key.venue);
    if (plan.deleteTimes.length > 0) {
      await client.query(
        `delete from public.market_candles
         where venue = $1 and symbol = $2 and interval = '1d' and time = any($3::bigint[])`,
        [key.venue, key.symbol, plan.deleteTimes],
      );
      if (plan.rekeyed.length > 0) {
        const result = await upsertCandlesInTransactionDetailed(
          client,
          key.venue,
          key.symbol,
          '1d',
          plan.rekeyed,
        );
        if (result.rejected > 0 || result.changed !== plan.rekeyed.length) {
          throw new Error(
            `refused partial re-key (${result.changed} changed, ${result.rejected} rejected)`,
          );
        }
      }
    }
    await client.query('commit');
    return plan;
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
  const options = parseDailyRepairArgs(process.argv.slice(2));
  if (!config.databaseUrl) throw new Error('DATABASE_URL is required.');

  const db = createDb(config.databaseUrl, 2);
  logIdleClientErrors(db);
  try {
    const keys = await selectDailyRepairKeys(db, options.limit, options.venue);
    console.log(`[repair-daily] ${keys.length} series queued.`);

    if (options.dryRun) {
      let repaired = 0;
      let deleted = 0;
      let rekeyed = 0;
      let skipped = 0;
      for (const key of keys) {
        const { plan, rekeyMappings } = planDailyCandleRepairPreview(
          await loadDailySeries(db, key),
          key.venue,
        );
        if (plan.deleteTimes.length === 0) {
          skipped += 1;
          console.warn(
            `[repair-daily] ${key.venue}:${key.symbol} skipped; phase anomaly has no safe repair plan.`,
          );
          continue;
        }
        repaired += 1;
        deleted += plan.deleteTimes.length;
        rekeyed += plan.rekeyed.length;
        console.log(formatDailyRepairDryRun(key, plan, rekeyMappings));
      }
      console.log(
        `[repair-daily] dry-run series=${keys.length} repaired=${repaired} ` +
          `deleted=${deleted} rekeyed=${rekeyed} skipped=${skipped}`,
      );
      return;
    }

    const summary = await repairDailyCandles(
      keys,
      {
        load: (key) => loadDailySeries(db, key),
        apply: (key) => applyDailyRepair(db, key),
        sleep: (ms) => delay(ms),
      },
      options.sleepMs,
    );

    console.log(
      `[repair-daily] series=${summary.series} repaired=${summary.repaired} ` +
        `deleted=${summary.deleted} rekeyed=${summary.rekeyed} ` +
        `skipped=${summary.skipped} failed=${summary.failed}`,
    );
    if (summary.failed > 0) process.exitCode = 1;
  } finally {
    await db.end();
  }
};

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((error: unknown) => {
    console.error('[repair-daily]', error instanceof Error ? error.message : error);
    process.exit(1);
  });
}
