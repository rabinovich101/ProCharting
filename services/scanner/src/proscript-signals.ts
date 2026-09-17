// Buy and sell markers of a published ProScript study, precomputed for the whole universe.
//
// The study is not ours: it is a row in `public.proscript_indicators` that somebody published to
// the Community library and can delete at any time. That is the whole reason this file looks the
// way it does. It cannot precompute "every study" the way the snapshot precomputes Supertrend --
// there is no finite set -- so it precomputes the studies scans actually name, exactly as
// `trendline-settings.ts` does for Auto Trend Line geometries, and a study nobody has scanned with
// for a week stops costing the worker anything.
//
// Why precomputed at all, rather than rebuilt per scan in `refine.ts`: measured on 51 real stock
// series (114,689 daily bars), the "Boris Roitbreg 50/150" study fires a buy on 14 of them ever,
// and on none of them inside 90 days. Its gates want a 30% pole with contracting volatility, which
// is a small and mid-cap setup by construction. `refine.ts` caps its candidates in traded-value
// order, so it would offer this filter precisely the end of the market where the study never fires
// -- the failure `refine.ts:43-50` already records for "MACD Divergence buy".

import {
  runProScriptIndicator,
  type ProScriptShapeKind,
  type StrategyCandle,
} from '../../../packages/proscript/src/index.ts';
import {
  SCANNER_PROSCRIPT_SOURCE_HASH_LENGTH,
  scannerProScriptReadyColumn,
  scannerProScriptSignalColumn,
  scannerProScriptSignature,
  type ScannerProScriptSignal,
} from '../../../packages/scanner-core/src/index.ts';

import type { DbQueryExecutor } from './db.ts';
import type { Interval, Venue } from './intervals.ts';

/** One study the snapshot maintains, as the registry stores it. */
export interface ProScriptSignalSet {
  indicatorId: string;
  /** `proscript_indicators.source_hash`, truncated the way the stored keys carry it. */
  sourceHash: string;
  /** The ProScript the study is stored as -- always ProScript, even when authored in Python. */
  source: string;
}

/**
 * Which `plotshape` marker means which side.
 *
 * The scanner cannot read intent from a series name: `buy_signal` is just an identifier, and a
 * study is free to call it anything. The marker is the contract instead, and it is the same one
 * the chart paints -- a triangle under the bar is an entry, a triangle over it is an exit. A study
 * drawing several of one kind has them merged: any of them firing is that side firing.
 */
const SIGNAL_BY_SHAPE: Partial<Record<ProScriptShapeKind, ScannerProScriptSignal>> = {
  triangle_up: 'buy',
  triangle_down: 'sell',
};

export const scannerProScriptSignalOfShape = (
  shape: ProScriptShapeKind,
): ScannerProScriptSignal | undefined => SIGNAL_BY_SHAPE[shape];

/**
 * Bars a study is evaluated over. Deep enough that the longest window a filter can name still sits
 * far inside it, and capped because cost grows with the array rather than with the lookback.
 */
export const PROSCRIPT_SIGNAL_WINDOW_BARS = 1_500;

/**
 * How far the second pass shifts its start, to tell a real signal from a warm-up artifact.
 *
 * `compareValues` returns 0, not NaN, for a non-finite operand, and `and` coerces through the same
 * truthiness rule -- so a condition built out of averages that have not filled yet is a *finite
 * zero* on every warm-up bar, and `crossover(state, 0.5)` fires on the first bar the averages go
 * live whether or not anything actually flipped. That artifact sits at a fixed offset from the
 * start of whatever array it is handed, so moving the start moves it to a different calendar day,
 * while a genuine flip stays on its own day. Keeping only the bars both passes agree on is
 * therefore a test of the signal rather than of the study: it needs to know nothing about which
 * averages the script uses or how long they take to fill.
 *
 * Measured against the alternative -- hard-coding "discard the first 179 bars" -- this also
 * survives a study whose warm-up is longer than the one study we happen to have.
 */
const WARMUP_PROBE_SHIFT_BARS = 7;

const lastAgreedTime = (
  full: { indexes: number[]; times: number[] },
  shifted: ReadonlySet<number>,
): number | undefined => {
  for (let index = full.indexes.length - 1; index >= 0; index -= 1) {
    const time = full.times[full.indexes[index]];
    if (shifted.has(time)) return time;
  }
  return undefined;
};

const signalTimes = (
  source: string,
  candles: readonly StrategyCandle[],
): Map<ScannerProScriptSignal, number> | null => {
  if (candles.length <= WARMUP_PROBE_SHIFT_BARS) return null;
  let full;
  let shifted;
  try {
    full = runProScriptIndicator(source, candles);
    shifted = runProScriptIndicator(source, candles.slice(WARMUP_PROBE_SHIFT_BARS));
  } catch {
    // A study that no longer compiles, or candles the runtime rejects. The caller still writes the
    // ready marker: "this study finds nothing here" is an answer, and withholding the marker is
    // what leaves a whole universe reporting itself as permanently mid-calculation.
    return null;
  }

  const times = full.candles.map((candle) => candle.time);
  const agreed = new Map<ScannerProScriptSignal, Set<number>>();
  for (const shape of shifted.shapes) {
    const signal = scannerProScriptSignalOfShape(shape.shape);
    if (signal === undefined) continue;
    const bucket = agreed.get(signal) ?? new Set<number>();
    for (const index of shape.indexes) bucket.add(times[index + WARMUP_PROBE_SHIFT_BARS]);
    agreed.set(signal, bucket);
  }

  const latest = new Map<ScannerProScriptSignal, number>();
  for (const shape of full.shapes) {
    const signal = scannerProScriptSignalOfShape(shape.shape);
    if (signal === undefined) continue;
    const time = lastAgreedTime({ indexes: shape.indexes, times }, agreed.get(signal) ?? new Set());
    if (time === undefined) continue;
    // Several markers of one kind merge: the most recent of them is when that side last fired.
    latest.set(signal, Math.max(latest.get(signal) ?? 0, time));
  }
  return latest;
};

/**
 * The stored values for one series, one key per side plus the marker that says the study ran.
 *
 * The marker is written for every series, including one whose history is too short for the study
 * to say anything. That is deliberate and it is the defect the Auto Trend Lines shipped: a marker
 * guarded behind a history test leaves one thin stock without it, and a single such row holds the
 * entire universe at "still being calculated" for good.
 */
export const scannerProScriptSignalSnapshotValues = (
  candles: readonly StrategyCandle[],
  sets: readonly ProScriptSignalSet[],
): Record<string, number> => {
  const values: Record<string, number> = {};
  if (sets.length === 0) return values;
  const window =
    candles.length > PROSCRIPT_SIGNAL_WINDOW_BARS
      ? candles.slice(-PROSCRIPT_SIGNAL_WINDOW_BARS)
      : candles;

  for (const set of sets) {
    values[scannerProScriptReadyColumn(set.indicatorId, set.sourceHash)] = 1;
    const fired = signalTimes(set.source, window);
    if (fired === null) continue;
    for (const [signal, time] of fired) {
      values[scannerProScriptSignalColumn(signal, set.indicatorId, set.sourceHash)] = time;
    }
  }
  return values;
};

export interface ProScriptSignalSettingsOptions {
  /** Studies one venue/interval may maintain at once, least recently used evicted first. */
  maxSets: number;
  /** A study nothing has scanned with for this long stops costing the worker anything. */
  idleTtlMs: number;
}

/** Same reason as the trend-line registry's: this read sits on the worker's drain loop. */
const CACHE_TTL_MS = 5_000;
const cache = new Map<string, { at: number; sets: ProScriptSignalSet[] }>();

const cacheKey = (venue: Venue, interval: Interval): string => `${venue}|${interval}`;

export const clearProScriptSignalSettingsCache = (): void => {
  cache.clear();
};

/**
 * The studies registered for one venue/interval, joined to their current source.
 *
 * The join is what makes an edit safe. `PATCH /api/indicators/[id]` rewrites `source` under a
 * stable id, where no foreign key and no cascade can see it, so a registry row alone would keep
 * naming a study whose source had moved on. Reading the source and its hash together, and refusing
 * a row whose stored hash no longer matches, means the worker either computes the study that is
 * published now or computes nothing -- never the old one under the new one's name.
 */
export const loadProScriptSignalSets = async (
  db: DbQueryExecutor,
  venue: Venue,
  interval: Interval,
  { bypassCache = false }: { bypassCache?: boolean } = {},
): Promise<ProScriptSignalSet[]> => {
  const key = cacheKey(venue, interval);
  const cached = cache.get(key);
  if (!bypassCache && cached && Date.now() - cached.at < CACHE_TTL_MS) return cached.sets;

  const result = await db.query(
    `select registered.indicator_id::text as indicator_id,
            registered.source_hash,
            indicator.source,
            left(indicator.source_hash, $3::int) as current_hash
       from public.scanner_proscript_signals as registered
       join public.proscript_indicators as indicator
         on indicator.id = registered.indicator_id
      where registered.venue = $1 and registered.interval = $2
      order by registered.last_used_at desc`,
    [venue, interval, SCANNER_PROSCRIPT_SOURCE_HASH_LENGTH],
  );

  const sets: ProScriptSignalSet[] = [];
  for (const raw of result.rows as Array<Record<string, unknown>>) {
    const sourceHash = String(raw.source_hash ?? '');
    if (sourceHash !== String(raw.current_hash ?? '')) continue;
    sets.push({
      indicatorId: String(raw.indicator_id),
      sourceHash,
      source: String(raw.source ?? ''),
    });
  }
  cache.set(key, { at: Date.now(), sets });
  return sets;
};

/**
 * Re-queues every series of one interval, so a newly registered study is computed for all of them.
 *
 * Identical in shape to `enqueueTrendlineSweep`, and for the same reasons: driven from
 * `scanner_metrics` because that is exactly the set of series the scanner can answer for, and
 * conflicting onto `enqueued_at` rather than `do nothing` so a request raised while a worker holds
 * the row outlives that worker's lease instead of being deleted along with it.
 *
 * Note what is *not* here: any `algo_version` predicate. That is what lets a study be added without
 * a `SCANNER_ALGO_VERSION` bump -- the sweep reaches rows already stamped with the current version,
 * which `enqueueStaleSeries` by design never does.
 */
export const enqueueProScriptSweep = async (
  db: DbQueryExecutor,
  venue: Venue,
  interval: Interval,
): Promise<number> => {
  const result = await db.query(
    `insert into public.scanner_refresh_queue as queue (venue, symbol, interval)
     select venue, symbol, interval
       from public.scanner_metrics
      where venue = $1 and interval = $2
     on conflict (venue, symbol, interval) do update set enqueued_at = clock_timestamp()
      where queue.locked_until > now()`,
    [venue, interval],
  );
  return result.rowCount ?? 0;
};

export interface ProScriptSignalRegistration {
  /** Indicator ids the registry still holds afterwards -- the ones the snapshot will carry. */
  active: string[];
}

/**
 * Records that a scan asked for these studies, and reports which survived the cap.
 *
 * `source_hash` is rewritten on conflict, and a changed one clears `swept_at`: an edited study's
 * values were computed from source it no longer has, so they have to be recomputed rather than
 * left in place. The stored keys carry the hash too, so nothing reads the old values in the
 * meantime -- the scan sees no ready marker for the new hash and says the study is still being
 * calculated, which is true.
 */
export const registerProScriptSignalSets = async (
  db: DbQueryExecutor,
  venue: Venue,
  interval: Interval,
  sets: readonly { indicatorId: string; sourceHash: string }[],
  options: ProScriptSignalSettingsOptions,
): Promise<ProScriptSignalRegistration> => {
  if (sets.length === 0) return { active: [] };
  for (const set of sets) {
    // A study that is not published cannot be registered: the insert selects from
    // `proscript_indicators`, so a deleted one simply inserts no row rather than leaving a
    // dangling registration for the worker to fail on.
    await db.query(
      `insert into public.scanner_proscript_signals as stored
              (venue, interval, indicator_id, source_hash)
       select $1, $2, indicator.id, left(indicator.source_hash, $4::int)
         from public.proscript_indicators as indicator
        where indicator.id = $3::uuid
       on conflict (venue, interval, indicator_id) do update set
         last_used_at = clock_timestamp(),
         source_hash = excluded.source_hash,
         swept_at = case
           when stored.source_hash is distinct from excluded.source_hash then null
           else stored.swept_at
         end`,
      [venue, interval, set.indicatorId, SCANNER_PROSCRIPT_SOURCE_HASH_LENGTH],
    );
  }

  await db.query(
    `delete from public.scanner_proscript_signals as stored
      where stored.venue = $1
        and stored.interval = $2
        and (
          stored.last_used_at < clock_timestamp() - make_interval(secs => $3::double precision)
          or stored.indicator_id not in (
            select indicator_id
              from public.scanner_proscript_signals
             where venue = $1 and interval = $2
             order by last_used_at desc
             limit $4
          )
        )`,
    [venue, interval, options.idleTtlMs / 1_000, Math.max(1, options.maxSets)],
  );
  cache.delete(cacheKey(venue, interval));
  return {
    active: (await loadProScriptSignalSets(db, venue, interval)).map((set) => set.indicatorId),
  };
};

/**
 * Claims the right to sweep one study, so exactly one caller does it.
 *
 * The claim is driven by the snapshot's observed state -- a scan that has just seen rows without
 * this study's ready marker -- and never by the registry row being new. A registry row is durable
 * and a sweep is not, so "is this row new" is a question that is only ever right once: a sweep lost
 * to a restart, to a worker lease, or to the five-second settings cache would leave the study dark
 * for good, with every scan reporting it as pending and nothing ever enqueueing another pass.
 */
export const claimProScriptSweep = async (
  db: DbQueryExecutor,
  venue: Venue,
  interval: Interval,
  indicatorIds: readonly string[],
  retryMs: number,
): Promise<string[]> => {
  if (indicatorIds.length === 0) return [];
  const result = await db.query(
    `update public.scanner_proscript_signals
        set swept_at = clock_timestamp()
      where venue = $1
        and interval = $2
        and indicator_id = any($3::uuid[])
        and (
          swept_at is null
          or swept_at < clock_timestamp() - make_interval(secs => $4::double precision)
        )
      returning indicator_id::text as indicator_id`,
    [venue, interval, [...indicatorIds], Math.max(0, retryMs) / 1_000],
  );
  return (result.rows as Array<{ indicator_id: string }>).map((row) => String(row.indicator_id));
};

export interface ProScriptSweepCoverage {
  interval: string;
  indicatorId: string;
  title: string;
  /** Null when no sweep has ever been claimed for this study. */
  sweptAt: string | null;
  /** False when the registered source hash no longer matches the published study. */
  readable: boolean;
  /** Snapshot rows the study's venue/interval holds. */
  symbols: number;
  /** How many of those do not carry the study's ready marker, so a scan cannot see them. */
  missing: number;
}

/**
 * What each registered study has actually reached in the snapshot.
 *
 * Same reason the trend-line registry has one: the failure this exists to make visible has no error
 * in it. A registry row says the snapshot carries a study, so the filter is valid and well-formed,
 * and if the values are not there it simply matches nobody. `missing` is that as a number.
 */
export const selectProScriptSweepCoverage = async (
  db: DbQueryExecutor,
  venue: Venue,
): Promise<ProScriptSweepCoverage[]> => {
  const registry = await db.query(
    `select registered.interval,
            registered.indicator_id::text as indicator_id,
            registered.source_hash,
            registered.swept_at::text as swept_at,
            indicator.title,
            left(indicator.source_hash, $2::int) as current_hash
       from public.scanner_proscript_signals as registered
       join public.proscript_indicators as indicator
         on indicator.id = registered.indicator_id
      where registered.venue = $1
      order by registered.interval, indicator.title`,
    [venue, SCANNER_PROSCRIPT_SOURCE_HASH_LENGTH],
  );
  const rows = registry.rows as Array<Record<string, unknown>>;
  if (rows.length === 0) return [];

  const sets = rows.map((raw) => {
    const sourceHash = String(raw.source_hash ?? '');
    const readable = sourceHash === String(raw.current_hash ?? '');
    return {
      interval: String(raw.interval),
      indicatorId: String(raw.indicator_id),
      title: String(raw.title ?? ''),
      sweptAt: raw.swept_at === null || raw.swept_at === undefined ? null : String(raw.swept_at),
      readable,
      // Built by the same function the writer builds it with, so a checker cannot agree with a
      // broken writer by re-deriving the rule it is meant to be checking.
      readyColumn: readable
        ? scannerProScriptReadyColumn(String(raw.indicator_id), sourceHash)
        : null,
    };
  });

  const readable = sets.filter(
    (set): set is typeof set & { readyColumn: string } => set.readyColumn !== null,
  );
  const counts = new Map<string, { symbols: number; missing: number }>();
  if (readable.length > 0) {
    const result = await db.query(
      `select wanted.interval,
              wanted.ready_column,
              count(*)::int as symbols,
              count(*) filter (where not (metrics.values ? wanted.ready_column))::int as missing
         from unnest($2::text[], $3::text[]) as wanted(interval, ready_column)
         join public.scanner_metrics as metrics
           on metrics.venue = $1 and metrics.interval = wanted.interval
        group by wanted.interval, wanted.ready_column`,
      [venue, readable.map((set) => set.interval), readable.map((set) => set.readyColumn)],
    );
    for (const raw of result.rows as Array<Record<string, unknown>>) {
      counts.set(`${String(raw.interval)}|${String(raw.ready_column)}`, {
        symbols: Number(raw.symbols ?? 0),
        missing: Number(raw.missing ?? 0),
      });
    }
  }

  return sets.map(({ readyColumn, ...set }) => {
    const counted = readyColumn === null ? undefined : counts.get(`${set.interval}|${readyColumn}`);
    return { ...set, symbols: counted?.symbols ?? 0, missing: counted?.missing ?? 0 };
  });
};

/** Kept beside the registry so the signature the keys carry has exactly one definition. */
export const proScriptSignalSignature = scannerProScriptSignature;
