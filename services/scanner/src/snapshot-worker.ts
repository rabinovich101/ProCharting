import {
  AUTOMATIC_TREND_LINE_DEFAULT_OPTIONS,
  SCANNER_ALGO_VERSION,
  requiredTrendlineBars,
  scannerCandlestickPatternValues,
  scannerDefaultMultiTimeframeLevelValues,
  scannerTrendlineSnapshotValues,
  scannerVolumeLevelSnapshotValues,
  scannerVolumeZoneSnapshotValues,
} from '../../../packages/scanner-core/src/index.ts';

import {
  claimRefreshBatch,
  completeRefresh,
  deleteSnapshotRows,
  releaseRefresh,
  selectCandleRevision,
  selectCandleSourceRevisions,
  selectCandleExtremes,
  selectCandleTails,
  upsertSnapshotRows,
  type ClaimedSeries,
  type Db,
  type SeriesKey,
  type SnapshotRow,
} from './db.ts';
import { CancellableSleep } from './cancellable-sleep.ts';
import {
  scannerSessionCandlestickValues,
  selectScannerUsSessionSymbols,
} from './candlestick-timeframes.ts';
import type { Interval, Venue } from './intervals.ts';
import { computeSeriesMetrics, type SeriesMetrics } from './metrics.ts';
import {
  loadProScriptSignalSets,
  scannerProScriptSignalSnapshotValues,
  PROSCRIPT_SIGNAL_WINDOW_BARS,
  type ProScriptSignalSet,
} from './proscript-signals.ts';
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
  idlePollMs: number;
  leaseMs: number;
}

const groupKey = (venue: string, interval: string): string => `${venue}|${interval}`;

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
 * state. That costs a few milliseconds per series and, at the intervals this maintains, keeps the
 * whole universe current for a fraction of one core -- while removing the possibility of a
 * persisted EMA drifting from the candles behind it. See migration 021 for the full reasoning and
 * the condition (1m/5m ingestion) that would make the incremental path worth its complexity.
 */
export const drainSnapshotQueue = async (
  db: Db,
  options: SnapshotWorkerOptions,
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
  for (const [id, group] of groups) {
    revisions.set(id, await selectCandleRevision(db, group.venue, group.interval));
    const registeredSets = await loadTrendlineSettingSets(db, group.venue, group.interval);
    trendlineSets.set(id, [
      { signature: '', options: AUTOMATIC_TREND_LINE_DEFAULT_OPTIONS },
      ...registeredSets.filter((set) => set.signature !== ''),
    ]);
    proscriptSets.set(id, await loadProScriptSignalSets(db, group.venue, group.interval));
    if (!zoneSets.has(group.venue)) {
      zoneSets.set(group.venue, await loadVolumeZoneSettingSets(db, group.venue));
    }
  }

  const done: ClaimedSeries[] = [];
  const gone: SeriesKey[] = [];
  const failures = new Map<string, { keys: SeriesKey[]; error: string }>();

  const units = [...groups.values()].flatMap((group) =>
    chunksOf(group.series, 50).map((series) => ({ ...group, series })),
  );

  await mapConcurrent(units, options.concurrency, async (unit) => {
    const keys = unit.series;
    const symbols = unit.series.map((entry) => entry.symbol);
    const sets = trendlineSets.get(groupKey(unit.venue, unit.interval)) ?? [];
    const studies = proscriptSets.get(groupKey(unit.venue, unit.interval)) ?? [];
    // A trend-line set with a longer lookback than the snapshot's own window needs more history
    // than the base metrics do. Reading the widest requirement once keeps a stored value identical
    // to the one a per-scan rebuild produced from the same candles.
    const bars = Math.max(
      options.bars,
      // Four source hours per derived bar, plus a possibly truncated leading bucket.
      ...(unit.interval === '1h' && unit.venue === 'stocks' ? [options.bars * 4 + 4] : []),
      ...sets.map((set) => requiredTrendlineBars([{ timeframe: '1D', options: set.options }])),
      // A study reads its own window, which is wider than the base metrics'. Without this an
      // intraday tail would be read too short and the study would answer off a fraction of the
      // history the same study sees on the chart.
      ...(studies.length > 0 ? [PROSCRIPT_SIGNAL_WINDOW_BARS] : []),
    );
    try {
      const sourceRevisions = await selectCandleSourceRevisions(
        db,
        unit.venue,
        symbols,
        unit.interval,
      );
      // Price-extreme filters always read daily base rows. Aggregating the unused intraday
      // histories on every refresh adds a full-history read to the hottest queue entries.
      const [series, allTime, usSessionSymbols] = await Promise.all([
        selectCandleTails(db, unit.venue, symbols, unit.interval, unit.interval === '1d' ? null : bars),
        unit.interval === '1d'
          ? selectCandleExtremes(db, unit.venue, symbols, unit.interval)
          : undefined,
        unit.interval === '1h' && unit.venue === 'stocks'
          ? selectScannerUsSessionSymbols(db, symbols)
          : undefined,
      ]);
      const rows: SnapshotRow[] = [];
      for (const entry of series) {
        let metrics: SeriesMetrics | null = computeSeriesMetrics(
          entry.candles.slice(-options.bars),
          allTime?.get(entry.symbol),
        );
        if (!metrics && entry.candles.length === 1) {
          const candle = entry.candles[0];
          metrics = {
            asOf: candle.time,
            bars: 1,
            open: candle.open,
            high: candle.high,
            low: candle.low,
            close: candle.close,
            volume: candle.volume,
            values: {
              ...scannerCandlestickPatternValues(entry.candles),
              open: candle.open,
              high: candle.high,
              low: candle.low,
              close: candle.close,
              volume: candle.volume,
            },
            previousValues: {},
          };
        }
        const key = { venue: unit.venue, symbol: entry.symbol, interval: unit.interval };
        // Too little history to describe anything. Removing the row is deliberate: a stale snapshot
        // for a delisted or emptied series would keep answering scans with numbers nothing backs.
        if (!metrics) {
          gone.push(key);
          continue;
        }
        if (unit.interval === '1h' && usSessionSymbols?.has(entry.symbol)) {
          Object.assign(
            metrics.values,
            scannerSessionCandlestickValues(entry.candles, unit.venue, options.bars),
          );
        }
        if (unit.interval === '1d') {
          Object.assign(metrics.values, scannerDefaultMultiTimeframeLevelValues(entry.candles));
          // The S/R Vol tiers read the same complete daily tail: the weekly and monthly level
          // sets are aggregated from it, and a monthly pivot needs years the base window lacks.
          Object.assign(metrics.values, scannerVolumeLevelSnapshotValues(entry.candles));
          // A completed calculation with no zone is healthy, including a new listing.
          metrics.values.SRVZOK = 1;
          // The merged zones the filters actually read, in the shipped geometry and in every
          // geometry a scan has registered. The per-tier keys above stay so a reader on an older
          // compatible row still answers while the rebuild enriches the universe.
          Object.assign(
            metrics.values,
            scannerVolumeZoneSnapshotValues(
              entry.candles,
              (zoneSets.get(unit.venue) ?? []).map((set) => set.options),
            ),
          );
        }
        // Auto trend lines, for every settings set a scan has registered. They live here rather
        // than in `computeSeriesMetrics` because each set reads its own window out of the tail
        // above, which is wider than the one the base metrics are computed from.
        Object.assign(
          metrics.values,
          scannerTrendlineSnapshotValues(
            entry.candles,
            sets.map((set) => set.options),
          ),
        );
        // Published ProScript studies, for every study a scan has registered. Written
        // unconditionally: `scannerProScriptSignalSnapshotValues` marks a series it could say
        // nothing about as ready rather than leaving it unmarked, so one short history cannot hold
        // the whole universe at "still being calculated".
        Object.assign(metrics.values, scannerProScriptSignalSnapshotValues(entry.candles, studies));
        rows.push({
          ...key,
          asOf: metrics.asOf,
          algoVersion: SCANNER_ALGO_VERSION,
          candleRevision: revisions.get(groupKey(unit.venue, unit.interval)) ?? 0,
          sourceRevision: sourceRevisions.get(entry.symbol) ?? 0,
          bars: metrics.bars,
          open: metrics.open,
          high: metrics.high,
          low: metrics.low,
          close: metrics.close,
          volume: metrics.volume,
          values: metrics.values,
          previousValues: metrics.previousValues,
        });
      }
      if (rows.length > 0) {
        // Read-modify-write across an await loses updates when workers interleave: `x += await f()`
        // captures `x` before suspending. The count is resolved first, then applied.
        const written = await upsertSnapshotRows(db, rows);
        summary.written += written;
      }
      done.push(...keys);
    } catch (error) {
      const message = error instanceof Error ? error.message : 'snapshot batch failed';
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

/** Long-running drain loop. Backs off only when the queue is empty. */
export class SnapshotWorker {
  private running = false;
  private active: Promise<void> | null = null;
  private readonly idleSleep = new CancellableSleep();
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
    this.active = this.loop();
  }

  async stop(): Promise<void> {
    this.running = false;
    this.idleSleep.cancel();
    await this.active?.catch(() => {});
    this.active = null;
  }

  private async loop(): Promise<void> {
    while (this.running) {
      try {
        const summary = await drainSnapshotQueue(this.db, this.options);
        if (summary.claimed === 0) {
          await this.idleSleep.wait(this.options.idlePollMs);
          continue;
        }
        if (summary.failed > 0) {
          console.warn(
            `[scanner] snapshot drain: ${summary.written} written, ${summary.removed} removed, ${summary.failed} failed`,
          );
        }
      } catch (error) {
        console.error('[scanner] snapshot drain failed:', error);
        await this.idleSleep.wait(this.options.idlePollMs);
      }
    }
  }
}
