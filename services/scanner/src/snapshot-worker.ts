import {
  AUTOMATIC_TREND_LINE_DEFAULT_OPTIONS,
  SCANNER_ALGO_VERSION,
  SCANNER_FROM_LISTING_KEY,
  getExchangePeriodKey,
  requiredTrendlineBars,
  type Candle,
} from '../../../packages/scanner-core/src/index.ts';

import {
  claimRefreshBatch,
  completeRefresh,
  deleteSnapshotRows,
  releaseRefresh,
  selectCandleRevision,
  selectCandleSourceRevisions,
  selectCandleTails,
  selectFirstDailyCandleTimes,
  selectFirstTradedPeriodBars,
  selectLatestEarningsTimes,
  selectListingInceptionMarkers,
  selectStoredFromListing,
  enqueueListingDependents,
  upsertSnapshotRows,
  waitsOnLakeHistory,
  type ClaimedSeries,
  type Db,
  type SeriesKey,
  type SnapshotKey,
  type SnapshotRow,
} from './db.ts';
import { CancellableSleep } from './cancellable-sleep.ts';
import { selectScannerUsSessionSymbols } from './candlestick-timeframes.ts';
import { DERIVED_SNAPSHOT_INTERVALS, type Interval, type Venue } from './intervals.ts';
import {
  NO_FIRST_TRADED_PERIOD_BARS,
  NO_LISTING_INCEPTION_MARKER,
  listingPredatesLake,
  reachesListingInception,
} from './listing-inception.ts';
import type { SeriesExtremes, SeriesMetrics } from './metrics.ts';
import {
  loadProScriptSignalSets,
  PROSCRIPT_SIGNAL_WINDOW_BARS,
  type ProScriptSignalSet,
} from './proscript-signals.ts';
import {
  NATIVE_BAR_PERIODS,
  VENUE_TIME_ZONES,
  calculateSnapshotMetrics,
  type SnapshotCalculator,
} from './snapshot-calculation.ts';
import { SnapshotCalculationPool } from './snapshot-calculation-pool.ts';
import { loadTrendlineSettingSets, type TrendlineSettingSet } from './trendline-settings.ts';
import {
  loadVolumeZoneSettingSets,
  type VolumeZoneSettingSet,
} from './volume-zone-settings.ts';

export interface SnapshotWorkerOptions {
  intervals: readonly string[];
  bars: number;
  batchSize: number;
  concurrency: number;
  /**
   * Worker threads that run the per-symbol calculation. Clamped to 1..`concurrency`; defaults to
   * 1. Only `SnapshotWorker` uses it: `drainSnapshotQueue` takes its calculator as an argument.
   */
  cpuWorkers?: number;
  idlePollMs: number;
  leaseMs: number;
}

const groupKey = (venue: string, interval: string): string => `${venue}|${interval}`;

/** A stock's `1h` job also writes its derived `2h` row, from the same tail. */
const writesTwoHourRows = (venue: Venue, interval: Interval): boolean =>
  venue === 'stocks' && interval === DERIVED_SNAPSHOT_INTERVALS['2h'].source;

/** Daily, weekly and monthly rows depend on whether the daily series starts at the listing. */
const readsListingInception = (interval: Interval): boolean =>
  interval === '1d' || NATIVE_BAR_PERIODS[interval] !== undefined;

/** The shipped default set, always computed, ahead of every set a scan has registered. */
const withDefaultTrendlineSet = (registered: readonly TrendlineSettingSet[]): TrendlineSettingSet[] => [
  { signature: '', options: AUTOMATIC_TREND_LINE_DEFAULT_OPTIONS },
  ...registered.filter((set) => set.signature !== ''),
];

/**
 * The `last_error` of claims released because the worker stopped. An interrupted batch is not a
 * failed one; the rows are simply claimed again by the next leader.
 */
const STOPPED_RELEASE_NOTE = 'released: snapshot worker stopped';

/**
 * Whether a series' tail is everything the lake stores back to where its daily series starts, so
 * its first bar may open every VWAP period once the daily series is proven to start at the listing
 * (`reachesListingInception`). Without that proof the tail is not the whole history, but the gap is
 * the lake's to close.
 *
 * - 1d: the read has no limit, so the tail is the whole stored daily series.
 * - 1w/1M: market-data backfills them in five-year windows and pages further back only when a
 *   chart asks, so a read shorter than its limit proves only that nothing more is stored. The tail
 *   counts when it is everything stored and its first bar's week or month holds the first daily
 *   bar, so both series start at the same place. A weekly or monthly series that starts earlier
 *   proves the daily one is not the whole history (^GSPC on the local lake: 1w from April 2025, 1d
 *   from five bars in August 2026), which leaves nothing to measure the weekly one against.
 * - Intraday: capped by the provider's retention (30 days of 1m, 60 of 5m-30m, 730 of 1h-12h;
 *   `YAHOO_MAX_LOOKBACK_MS` in services/market-data), so the first stored bar is not the listing's.
 */
const isWholeStoredVwapHistory = (
  interval: Interval,
  candles: readonly Candle[],
  readLimit: number,
  firstDailyTime: number | undefined,
  timeZone: string,
): boolean => {
  if (interval === '1d') return true;
  const barPeriod = NATIVE_BAR_PERIODS[interval];
  if (barPeriod === undefined || firstDailyTime === undefined) return false;
  if (candles.length === 0 || candles.length >= readLimit) return false;
  return (
    getExchangePeriodKey(candles[0].time, barPeriod, timeZone) ===
    getExchangePeriodKey(firstDailyTime, barPeriod, timeZone)
  );
};

/**
 * The highest high and lowest low of a daily tail, which is the whole stored series plus a folded
 * session bar (`selectCandleTails` with a null limit): the All-time levels. A loop rather than a
 * spread, because a series holds up to ~15,000 candles. No candles, or a non-finite result, gives
 * no extremes, so the row's `All` keys are not written.
 */
export const seriesExtremes = (candles: readonly Candle[]): SeriesExtremes | undefined => {
  if (candles.length === 0) return undefined;
  let high = -Infinity;
  let low = Infinity;
  // Math.max and Math.min carry a NaN through, as SQL's max and min do, so it ends in undefined.
  for (const candle of candles) {
    high = Math.max(high, candle.high);
    low = Math.min(low, candle.low);
  }
  return Number.isFinite(high) && Number.isFinite(low) ? { high, low } : undefined;
};

const chunksOf = <T>(values: readonly T[], size: number): T[][] => {
  const chunks: T[][] = [];
  for (let index = 0; index < values.length; index += size) {
    chunks.push(values.slice(index, index + size));
  }
  return chunks;
};

const mapConcurrent = async <T>(
  values: readonly T[],
  concurrency: number,
  work: (value: T) => Promise<void>,
): Promise<void> => {
  let cursor = 0;
  const workers = Array.from({ length: Math.min(concurrency, values.length) }, async () => {
    while (cursor < values.length) {
      const index = cursor;
      cursor += 1;
      await work(values[index]);
    }
  });
  await Promise.all(workers);
};

export interface DrainSummary {
  claimed: number;
  written: number;
  removed: number;
  failed: number;
}

/**
 * Drains the refresh queue into the snapshot.
 *
 * A dirty series is recomputed from its stored tail rather than advanced from persisted recursive
 * state, which removes the possibility of a persisted EMA drifting from the candles behind it. See
 * migration 021 for the full reasoning and the condition (1m/5m ingestion) that would make the
 * incremental path worth its complexity.
 *
 * The recomputation is not cheap: a daily row reads the whole history for VWAP, levels and zones,
 * and a long trend-line lookback reads 15,000 bars. `calculate` is therefore injectable. The
 * running worker passes a worker-thread pool, so the event loop that answers scans and sends the
 * leadership heartbeat never runs it. Reads, revisions, writes and queue completion stay here. The
 * default runs the same function inline.
 *
 * `signal` aborts the drain on stop: units not yet started skip their reads, and every claim not
 * finished is released for the next leader.
 */
export const drainSnapshotQueue = async (
  db: Db,
  options: SnapshotWorkerOptions,
  calculate: SnapshotCalculator = calculateSnapshotMetrics,
  signal?: AbortSignal,
): Promise<DrainSummary> => {
  const claimed = await claimRefreshBatch(db, options.intervals, options.batchSize, options.leaseMs);
  const summary: DrainSummary = { claimed: claimed.length, written: 0, removed: 0, failed: 0 };
  if (claimed.length === 0) return summary;

  // One revision read per venue/interval, taken before the candles are read. Stamping the row with
  // the revision it was computed *from* is what lets a later restatement be detected as newer.
  const groups = new Map<string, { venue: Venue; interval: Interval; series: ClaimedSeries[] }>();
  for (const key of claimed) {
    const id = groupKey(key.venue, key.interval);
    const group = groups.get(id) ?? { venue: key.venue, interval: key.interval, series: [] };
    group.series.push(key);
    groups.set(id, group);
  }

  const revisions = new Map<string, number>();
  // Trend-line settings are read once per group, not per series: the registry is small and the
  // answer is the same for every symbol of one venue/interval.
  const trendlineSets = new Map<string, TrendlineSettingSet[]>();
  // Zone geometries have no interval -- they are written on the daily row only -- so they are read
  // once per venue rather than once per group.
  const zoneSets = new Map<string, VolumeZoneSettingSet[]>();
  const proscriptSets = new Map<string, ProScriptSignalSet[]>();
  // The derived `2h` rows' own sets, read for the groups that write those rows.
  const twoHourTrendlineSets = new Map<string, TrendlineSettingSet[]>();
  for (const [id, group] of groups) {
    revisions.set(id, await selectCandleRevision(db, group.venue, group.interval));
    trendlineSets.set(
      id,
      withDefaultTrendlineSet(await loadTrendlineSettingSets(db, group.venue, group.interval)),
    );
    if (writesTwoHourRows(group.venue, group.interval)) {
      twoHourTrendlineSets.set(
        id,
        withDefaultTrendlineSet(await loadTrendlineSettingSets(db, group.venue, '2h')),
      );
    }
    proscriptSets.set(id, await loadProScriptSignalSets(db, group.venue, group.interval));
    if (!zoneSets.has(group.venue)) {
      zoneSets.set(group.venue, await loadVolumeZoneSettingSets(db, group.venue));
    }
  }

  const done: ClaimedSeries[] = [];
  const gone: SnapshotKey[] = [];
  const failures = new Map<string, { keys: SeriesKey[]; error: string }>();

  const units = [...groups.values()].flatMap((group) =>
    chunksOf(group.series, 50).map((series) => ({ ...group, series })),
  );

  // Units compute concurrently, but their upserts run one at a time. Each upsert stamps
  // `updated_at = now()`, the statement's start, so two overlapping upserts can commit in the
  // opposite order to their stamps. The scanner's base-row cache reads `max(updated_at)` and then
  // patches in rows stamped at or after it: a row that commits after a reader saw a later stamp
  // would sit below that bound and never be read. Serialized, a statement starts only after the
  // previous one committed, so a visible stamp implies every earlier stamp is visible too.
  let writing: Promise<unknown> = Promise.resolve();
  const writeInOrder = <T>(write: () => Promise<T>): Promise<T> => {
    const result = writing.then(write);
    writing = result.catch(() => {});
    return result;
  };

  await mapConcurrent(units, options.concurrency, async (unit) => {
    const keys = unit.series;
    const symbols = unit.series.map((entry) => entry.symbol);
    const sets = trendlineSets.get(groupKey(unit.venue, unit.interval)) ?? [];
    const studies = proscriptSets.get(groupKey(unit.venue, unit.interval)) ?? [];
    const twoHourSets = twoHourTrendlineSets.get(groupKey(unit.venue, unit.interval));
    const trendlineOptions = sets.map((set) => set.options);
    const volumeZoneOptions = (zoneSets.get(unit.venue) ?? []).map((set) => set.options);
    // A trend-line set with a longer lookback than the snapshot's own window needs more history
    // than the base metrics do. Reading the widest requirement once keeps a stored value identical
    // to the one a per-scan rebuild produced from the same candles.
    const bars = Math.max(
      options.bars,
      // Four source hours per derived bar, plus a possibly truncated leading bucket.
      ...(unit.interval === '1h' && unit.venue === 'stocks' ? [options.bars * 4 + 4] : []),
      ...sets.map((set) => requiredTrendlineBars([{ timeframe: '1D', options: set.options }])),
      // A `2h` set counts two-hour bars: two source hours each, plus a truncated leading bucket.
      ...(twoHourSets ?? []).map(
        (set) => 2 * requiredTrendlineBars([{ timeframe: '1D', options: set.options }]) + 2,
      ),
      // A study reads its own window, which is wider than the base metrics'. Without this an
      // intraday tail would be read too short and the study would answer off a fraction of the
      // history the same study sees on the chart.
      ...(studies.length > 0 ? [PROSCRIPT_SIGNAL_WINDOW_BARS] : []),
    );
    try {
      signal?.throwIfAborted();
      const sourceRevisions = await selectCandleSourceRevisions(
        db,
        unit.venue,
        symbols,
        unit.interval,
      );
      signal?.throwIfAborted();
      // Price-extreme filters always read daily base rows, so only daily rows carry All-time
      // extremes. The daily tail is already the whole series, so they come from it and no second
      // read is made. A failed read must not release the claim while its sibling queries still
      // occupy the pool.
      const reads = await Promise.allSettled([
        selectCandleTails(db, unit.venue, symbols, unit.interval, unit.interval === '1d' ? null : bars),
        unit.interval === '1h' && unit.venue === 'stocks'
          ? selectScannerUsSessionSymbols(db, symbols)
          : undefined,
        // Only listed companies report earnings; an index has no release to anchor on.
        unit.venue === 'stocks' ? selectLatestEarningsTimes(db, symbols) : undefined,
        // How far back the daily series reaches, which a weekly or monthly tail must match before
        // its first bar may open a VWAP period.
        NATIVE_BAR_PERIODS[unit.interval] === undefined
          ? undefined
          : selectFirstDailyCandleTimes(db, unit.venue, symbols),
        // Whether the daily series starts at the listing, which the All-time extremes and every
        // VWAP period opening before the first stored bar need.
        readsListingInception(unit.interval)
          ? selectListingInceptionMarkers(db, unit.venue, symbols)
          : undefined,
        // The daily answer stored before this recompute, which weekly and monthly rows follow.
        unit.interval === '1d' ? selectStoredFromListing(db, unit.venue, symbols) : undefined,
      ]);
      const readValue = <T>(result: PromiseSettledResult<T>): T => {
        if (result.status === 'rejected') throw result.reason;
        return result.value;
      };
      const series = readValue(reads[0]);
      const usSessionSymbols = readValue(reads[1]);
      const earningsTimes = readValue(reads[2]);
      const dailyStarts = readValue(reads[3]);
      const inceptionMarkers = readValue(reads[4]);
      const storedFromListing = readValue(reads[5]);
      signal?.throwIfAborted();
      // The daily series' first stored candle: the unlimited daily tail's own first bar, or the
      // probe a weekly or monthly row makes. A folded session bar is appended, never first.
      const firstDailyTimes = new Map<string, number>();
      for (const entry of series) {
        const time =
          unit.interval === '1d' ? entry.candles[0]?.time : dailyStarts?.get(entry.symbol);
        if (time !== undefined) firstDailyTimes.set(entry.symbol, time);
      }
      // An older weekly or monthly trade can only overturn a marker's proof, so only the series a
      // marker proves are probed for one: after the tail read, which holds a daily row's first bar.
      const markerProvenStarts = new Map(
        [...firstDailyTimes].filter(
          ([symbol, time]) =>
            inceptionMarkers !== undefined &&
            reachesListingInception(
              time,
              inceptionMarkers.get(symbol) ?? NO_LISTING_INCEPTION_MARKER,
              NO_FIRST_TRADED_PERIOD_BARS,
            ),
        ),
      );
      const tradedPeriodBars = await selectFirstTradedPeriodBars(db, unit.venue, markerProvenStarts);
      signal?.throwIfAborted();
      const rows: SnapshotRow[] = [];
      for (const entry of series) {
        const usSession = usSessionSymbols?.has(entry.symbol) ?? false;
        const marker = inceptionMarkers?.get(entry.symbol) ?? NO_LISTING_INCEPTION_MARKER;
        const firstDailyTime = firstDailyTimes.get(entry.symbol);
        const dailyReachesListing = reachesListingInception(
          firstDailyTime,
          marker,
          tradedPeriodBars.get(entry.symbol) ?? NO_FIRST_TRADED_PERIOD_BARS,
        );
        // The walk verified that Yahoo's daily endpoint has nothing earlier, so no daily history
        // will arrive. A listing before 1970, or one whose weekly or monthly bars traded earlier,
        // then misses inception for good.
        const providerHasNoEarlierDailyBars =
          firstDailyTime !== undefined && firstDailyTime === marker.historyStartTime;
        const wholeStored = isWholeStoredVwapHistory(
          unit.interval,
          entry.candles,
          bars,
          dailyStarts?.get(entry.symbol),
          VENUE_TIME_ZONES[unit.venue],
        );
        const metrics = await calculate({
          candles: entry.candles,
          venue: unit.venue,
          interval: unit.interval,
          metricBars: options.bars,
          // A history that may not start at the listing has no All-time extremes. The row then
          // reads as incomplete for an All-time filter, not as a shorter history's levels.
          extremes:
            unit.interval === '1d' && dailyReachesListing
              ? seriesExtremes(entry.candles)
              : undefined,
          usSession,
          isCompleteVwapHistory: wholeStored && dailyReachesListing,
          vwapHistoryWaitsOnLake:
            wholeStored && !dailyReachesListing && !providerHasNoEarlierDailyBars,
          listingPredatesLake: unit.interval === '1d' && listingPredatesLake(marker),
          earningsTime: earningsTimes?.get(entry.symbol),
          trendlineOptions,
          volumeZoneOptions,
          studies,
        });
        // Both rows of one symbol carry its source's stamps, which is how a reader tells a `2h`
        // row written beside its `1h` row from one left behind.
        const toRow = (key: SnapshotKey, computed: SeriesMetrics): SnapshotRow => ({
          ...key,
          asOf: computed.asOf,
          algoVersion: SCANNER_ALGO_VERSION,
          candleRevision: revisions.get(groupKey(unit.venue, unit.interval)) ?? 0,
          sourceRevision: sourceRevisions.get(entry.symbol) ?? 0,
          bars: computed.bars,
          open: computed.open,
          high: computed.high,
          low: computed.low,
          close: computed.close,
          volume: computed.volume,
          values: computed.values,
          previousValues: computed.previousValues,
        });
        const key = { venue: unit.venue, symbol: entry.symbol, interval: unit.interval };
        // No stored candle to describe, so the row goes. A series that stopped keeps its row at its
        // last bar instead, and scans leave it out (`SCANNER_INACTIVE_AFTER_MS` in scan.ts).
        if (metrics) rows.push(toRow(key, metrics));
        else gone.push(key);
        if (twoHourSets) {
          // Awaited after the `1h` calculation rather than beside it: the pool runs one
          // calculation per concurrency slot. A listing with no two-hour bars -- not a verified US
          // listing, or no bucket on the 09:30 grid -- loses any `2h` row it had.
          const twoHourKey = { venue: unit.venue, symbol: entry.symbol, interval: '2h' as const };
          const twoHour =
            metrics && usSession
              ? await calculate({
                  candles: entry.candles,
                  venue: unit.venue,
                  interval: twoHourKey.interval,
                  metricBars: options.bars,
                  usSession,
                  // Like every intraday row, a two-hour bar has no native period to complete.
                  isCompleteVwapHistory: false,
                  earningsTime: earningsTimes?.get(entry.symbol),
                  trendlineOptions: twoHourSets.map((set) => set.options),
                  volumeZoneOptions: [],
                  studies: [],
                })
              : null;
          if (twoHour) rows.push(toRow(twoHourKey, twoHour));
          else gone.push(twoHourKey);
        }
      }
      if (rows.length > 0) {
        // Read-modify-write across an await loses updates when workers interleave: `x += await f()`
        // captures `x` before suspending. The count is resolved first, then applied.
        const written = await writeInOrder(() => upsertSnapshotRows(db, rows));
        summary.written += written;
      }
      if (storedFromListing) {
        // The answer also moves when only the wait marks do: a walk that verifies a start which
        // older weekly or monthly trades disprove keeps `FROMLISTING` at 0 and drops the marks.
        const moved = rows
          .filter((row) => {
            if (row.interval !== '1d') return false;
            const stored = storedFromListing.get(row.symbol);
            return (
              stored === undefined ||
              stored.fromListing !== row.values[SCANNER_FROM_LISTING_KEY] ||
              stored.waitsOnHistory !== waitsOnLakeHistory(row.values)
            );
          })
          .map((row) => row.symbol);
        await enqueueListingDependents(db, unit.venue, moved);
      }
      done.push(...keys);
    } catch (error) {
      const message = signal?.aborted
        ? STOPPED_RELEASE_NOTE
        : error instanceof Error
          ? error.message
          : 'snapshot batch failed';
      failures.set(`${unit.venue}|${unit.interval}|${symbols[0] ?? ''}`, { keys, error: message });
      summary.failed += keys.length;
    }
  });

  if (gone.length > 0) {
    const removed = await deleteSnapshotRows(db, gone);
    summary.removed += removed;
  }
  // A removed series is still finished work: it leaves the queue with everything else.
  if (done.length > 0) await completeRefresh(db, done);
  for (const failure of failures.values()) {
    await releaseRefresh(db, failure.keys, failure.error);
  }

  return summary;
};

/**
 * Long-running drain loop. Backs off when the queue is empty and when every claimed series failed.
 */
export class SnapshotWorker {
  private running = false;
  private active: Promise<void> | null = null;
  private readonly idleSleep = new CancellableSleep();
  private calculationPool: SnapshotCalculationPool | null = null;
  private calculationAbort: AbortController | null = null;
  // Plain fields rather than constructor parameter properties: `node --experimental-strip-types`
  // is strip-only and cannot emit the assignments a parameter property implies.
  private readonly db: Db;
  private readonly options: SnapshotWorkerOptions;

  constructor(db: Db, options: SnapshotWorkerOptions) {
    this.db = db;
    this.options = options;
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    this.idleSleep.reset();
    // Threads start on the first calculation, not here, so taking leadership costs nothing extra.
    // Capacity is `concurrency` because `mapConcurrent` never has more units in flight than that,
    // and each unit awaits one calculation at a time.
    const concurrency = Math.max(1, this.options.concurrency);
    const pool = new SnapshotCalculationPool(
      Math.min(Math.max(1, this.options.cpuWorkers ?? 1), concurrency),
      concurrency,
    );
    const controller = new AbortController();
    this.calculationPool = pool;
    this.calculationAbort = controller;
    this.active = this.loop((request) => pool.calculate(request), controller.signal);
  }

  async stop(): Promise<void> {
    this.running = false;
    this.idleSleep.cancel();
    // Abort first so no unit starts a new read, then terminate the threads so a long calculation
    // cannot hold up a leadership handover. The drain then releases what it had not finished.
    this.calculationAbort?.abort(new Error('Snapshot worker is stopped.'));
    await this.calculationPool?.close();
    await this.active?.catch(() => {});
    this.calculationPool = null;
    this.calculationAbort = null;
    this.active = null;
  }

  private async loop(calculate: SnapshotCalculator, signal: AbortSignal): Promise<void> {
    while (this.running) {
      try {
        const summary = await drainSnapshotQueue(this.db, this.options, calculate, signal);
        // A stop fails every unfinished unit on purpose; that is not worth a warning.
        if (!this.running) return;
        if (summary.claimed === 0) {
          await this.idleSleep.wait(this.options.idlePollMs);
          continue;
        }
        if (summary.failed > 0) {
          console.warn(
            `[scanner] snapshot drain: ${summary.written} written, ${summary.removed} removed, ${summary.failed} failed`,
          );
        }
        // Every claim failed, for example because the calculation worker cannot start. Released
        // rows are claimed again at once (the claim orders by `enqueued_at`), so without this pause
        // the loop would re-read the same full histories as fast as the database can serve them.
        if (summary.failed === summary.claimed) {
          await this.idleSleep.wait(this.options.idlePollMs);
        }
      } catch (error) {
        console.error('[scanner] snapshot drain failed:', error);
        await this.idleSleep.wait(this.options.idlePollMs);
      }
    }
  }
}
