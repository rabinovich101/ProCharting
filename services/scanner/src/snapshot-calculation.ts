import {
  scannerCandlestickPatternValues,
  scannerDefaultMultiTimeframeLevelValues,
  scannerTrendlineSnapshotValues,
  scannerVolumeLevelSnapshotValues,
  scannerVolumeZoneSnapshotValues,
  scannerVwapSnapshotValues,
  SCANNER_FROM_LISTING_KEY,
  type AutomaticTrendLineOptions,
  type Candle,
  type VolumeZoneOptions,
  type VwapBarPeriod,
} from '../../../packages/scanner-core/src/index.ts';

import {
  aggregateScannerSessionCandles,
  scannerSessionCandlestickValues,
} from './candlestick-timeframes.ts';
import { DERIVED_SNAPSHOT_INTERVALS, type SnapshotInterval, type Venue } from './intervals.ts';
import {
  computeSeriesMetrics,
  previousPeriodCloses,
  type SeriesExtremes,
  type SeriesMetrics,
} from './metrics.ts';
import {
  scannerProScriptSignalSnapshotValues,
  type ProScriptSignalSet,
} from './proscript-signals.ts';

/** Both venues hold US listings, so their sessions and calendar periods are New York's. */
export const VENUE_TIME_ZONES: Record<Venue, string> = {
  stocks: 'America/New_York',
  indices: 'America/New_York',
};

/** Native bars longer than a day. The lake keys them at their week's Monday or month's 1st. */
export const NATIVE_BAR_PERIODS: Partial<Record<SnapshotInterval, VwapBarPeriod>> = {
  '1w': 'week',
  '1M': 'month',
};

/**
 * Everything one symbol's snapshot is computed from. It is plain data so it can cross a worker
 * thread by structured clone. Anything that needs the database -- revisions, the read limit, the
 * first daily bar, the session listing -- is resolved by the caller first.
 */
export interface SnapshotCalculation {
  /**
   * The stored tail: the whole daily history, or the widest window any registered set reads. A
   * derived interval receives its source's tail (`2h` gets the `1h` candles) and regroups it here.
   */
  candles: Candle[];
  venue: Venue;
  interval: SnapshotInterval;
  /** The base metrics' window (`SnapshotWorkerOptions.bars`), not the read limit of the tail. */
  metricBars: number;
  /** Full-history high and low, read for daily rows only. */
  extremes?: SeriesExtremes;
  /** A verified US listing, so its 1h bars can be regrouped into session-aligned 2h and 4h bars. */
  usSession: boolean;
  /** Whether the tail's first bar may open every VWAP period; see `isCompleteVwapHistory`. */
  isCompleteVwapHistory: boolean;
  /**
   * The tail is everything stored and only the lake's proof of the listing is missing, so a VWAP
   * period opening at or before its first bar waits on history (`scannerVwapWaitKey`).
   */
  vwapHistoryWaitsOnLake?: boolean;
  /** A daily row whose listing predates the lake's first storable candle (`FROMLISTING` -1). */
  listingPredatesLake?: boolean;
  /** The latest earnings release, for stocks that have one. */
  earningsTime?: number;
  trendlineOptions: AutomaticTrendLineOptions[];
  /** Registered S/R Vol geometries. Only daily rows write zones. */
  volumeZoneOptions: VolumeZoneOptions[];
  studies: ProScriptSignalSet[];
}

export type SnapshotCalculator = (
  request: SnapshotCalculation,
) => SeriesMetrics | null | Promise<SeriesMetrics | null>;

export type SnapshotCalculationResponse = { metrics: SeriesMetrics | null } | { error: string };

/**
 * The bars a row describes. A derived row regroups its source tail: a `2h` row is the `1h` tail in
 * buckets anchored at the 09:30 New York open, and only a verified US listing's hourly bars run on
 * that clock. Every step below, the one-bar fallback included, reads the regrouped bars, so a `2h`
 * row is written whenever the `1h` row's `Candle.Ready|120` marker says a two-hour bar exists.
 */
const snapshotCandles = (request: SnapshotCalculation): Candle[] => {
  if (request.interval !== '2h') return request.candles;
  if (request.venue !== 'stocks' || !request.usSession) return [];
  return aggregateScannerSessionCandles(request.candles, DERIVED_SNAPSHOT_INTERVALS['2h'].hours);
};

/**
 * Computes one symbol's snapshot values from its captured tail. `null` means too little history
 * to describe anything, and the caller removes the row.
 *
 * Pure and synchronous, so the snapshot worker can run it inline or on a worker thread and get the
 * same object back. The order of the writes below is the order the drain always used; a later
 * write replaces an earlier key.
 */
export const calculateSnapshotMetrics = (request: SnapshotCalculation): SeriesMetrics | null => {
  const candles = snapshotCandles(request);
  const timeZone = VENUE_TIME_ZONES[request.venue];
  let metrics: SeriesMetrics | null = computeSeriesMetrics(
    candles.slice(-request.metricBars),
    request.extremes,
    timeZone,
  );
  if (!metrics && candles.length === 1) {
    const candle = candles[0];
    metrics = {
      asOf: candle.time,
      bars: 1,
      open: candle.open,
      high: candle.high,
      low: candle.low,
      close: candle.close,
      volume: candle.volume,
      values: {
        ...scannerCandlestickPatternValues(candles),
        open: candle.open,
        high: candle.high,
        low: candle.low,
        close: candle.close,
        volume: candle.volume,
      },
      previousValues: {},
    };
  }
  if (!metrics) return null;
  if (request.interval === '1h' && request.usSession) {
    Object.assign(
      metrics.values,
      scannerSessionCandlestickValues(candles, request.venue, request.metricBars),
    );
  }
  if (request.interval === '1d') {
    Object.assign(metrics.values, scannerDefaultMultiTimeframeLevelValues(candles));
    Object.assign(metrics.values, previousPeriodCloses(candles, timeZone));
    // The S/R Vol tiers read the same complete daily tail: the weekly and monthly level
    // sets are aggregated from it, and a monthly pivot needs years the base window lacks.
    Object.assign(metrics.values, scannerVolumeLevelSnapshotValues(candles));
    // A completed calculation with no zone is healthy, including a new listing.
    metrics.values.SRVZOK = 1;
    // The merged zones the filters actually read, in the shipped geometry and in every
    // geometry a scan has registered. The per-tier keys above stay so a reader on an older
    // compatible row still answers while the rebuild enriches the universe.
    Object.assign(
      metrics.values,
      scannerVolumeZoneSnapshotValues(candles, request.volumeZoneOptions),
    );
  }
  // Anchored VWAPs read the whole tail, because a Year or Decade period opens long before the
  // base metrics' window does, and they carry previous-bar values of their own.
  const vwap = scannerVwapSnapshotValues(candles, {
    timeZone,
    isCompleteHistory: request.isCompleteVwapHistory,
    markHistoryWaits: request.vwapHistoryWaitsOnLake === true,
    earningsTime: request.earningsTime,
    barPeriod: NATIVE_BAR_PERIODS[request.interval],
  });
  Object.assign(metrics.values, vwap.values);
  Object.assign(metrics.previousValues, vwap.previousValues);
  // The daily tail is the whole stored series, so whether it is the listing's whole history is
  // exactly whether its VWAP periods may open on its first bar.
  if (request.interval === '1d') {
    metrics.values[SCANNER_FROM_LISTING_KEY] = request.listingPredatesLake
      ? -1
      : request.isCompleteVwapHistory
        ? 1
        : 0;
  }
  // Auto trend lines, for every settings set a scan has registered. They live here rather
  // than in `computeSeriesMetrics` because each set reads its own window out of the tail
  // above, which is wider than the one the base metrics are computed from.
  Object.assign(metrics.values, scannerTrendlineSnapshotValues(candles, request.trendlineOptions));
  // Published ProScript studies, for every study a scan has registered. Written
  // unconditionally: `scannerProScriptSignalSnapshotValues` marks a series it could say
  // nothing about as ready rather than leaving it unmarked, so one short history cannot hold
  // the whole universe at "still being calculated".
  Object.assign(metrics.values, scannerProScriptSignalSnapshotValues(candles, request.studies));
  return metrics;
};
