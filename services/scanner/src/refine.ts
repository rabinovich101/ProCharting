import {
  collectScannerLevelRequests,
  collectScannerMultiTimeframeLevelRequests,
  collectScannerSlopeRequests,
  collectScannerTrendlineRequests,
  filterScannerRows,
  requiredDailyBars,
  requiredLevelBars,
  requiredTrendlineBars,
  scannerLevelValues,
  SCANNER_MULTI_TIMEFRAME_PERIOD_DEFAULT,
  scannerSlopeValues,
  scannerTrendlineValues,
  scannerTrendlineColumn,
  stripScannerLocalFilters,
  type Candle,
  type ScannerIndicatorTimeframe,
  type ScannerQuery,
  type ScannerRow,
} from '../../../packages/scanner-core/src/index.ts';

import {
  aggregateScannerSessionCandles,
  selectScannerUsSessionSymbols,
} from './candlestick-timeframes.ts';
import { selectCandleTails, type DbQueryExecutor } from './db.ts';
import {
  DERIVED_SNAPSHOT_INTERVALS,
  SCANNER_TIMEFRAME_TO_INTERVAL,
  isDerivedSnapshotInterval,
  snapshotSourceInterval,
  type Interval,
  type SnapshotInterval,
  type Venue,
} from './intervals.ts';
import {
  clearScannerMultiTimeframeLevelCache,
  loadScannerMultiTimeframeLevelValues,
} from './multi-timeframe-levels.ts';
import { trendlineSetKey } from './trendline-settings.ts';

/**
 * The conditions that cannot be precomputed into the snapshot: an average against its own past N
 * bars, and pivot support/resistance. Each has a parameter the filter exposes -- a lookback, a pivot
 * width -- so there is no finite set of values to store and they are rebuilt per scan from candle
 * history.
 *
 * Automatic trend lines expose settings too, but they are no longer rebuilt here: the snapshot
 * maintains the settings sets scans register (`trendline-settings.ts`), which is what lets that
 * filter reach the whole universe instead of the few hundred symbols the budget below can afford
 * -- at 4.7ms per symbol on the shipped 750-bar lookback, a full pass is a minute of work. What
 * still arrives here is a set whose lookback is wider than the snapshot accepts; it is capped, and
 * the caller is told so.
 *
 * Supertrend, the MACD pivot divergence and the volume-scored S/R levels deliberately do NOT belong
 * here. They have no filter-facing parameter and are cheap, so they are precomputed into the snapshot
 * and reach the whole universe. Evaluated here they were subject to the candidate cap below, which is
 * ordered by traded value -- and that cap does not sample the market, it biases it. A bullish
 * divergence lives in beaten-down, thinly traded names, which silently made "MACD Divergence buy"
 * look like it had no matches at all; distance to a volume-scored support level is likewise
 * uncorrelated with turnover, so the cap hid exactly the mid- and small-caps such a screen is for.
 *
 * They used to be rebuilt in the Next app from a direct Alpaca request per scan. Reading the lake
 * instead removes the last third-party call from the scan path and means these conditions see the
 * same candles the chart draws, rather than a second provider's view of the same bars.
 */

export class RefineLimitError extends Error {}

/**
 * Roughly what one symbol of each rebuilt condition costs, in milliseconds, measured on 1,000 daily
 * bars (Node 22). These are not all in the same league, which is the whole reason the budget is
 * expressed in time rather than in a symbol count: trend lines cost about seventy times what a slope
 * does, so a single flat cap either starves the cheap conditions or over-serves the expensive one.
 * The previous flat 600 did both at once -- it hid ~85% of the market from a slope scan to save
 * three hundredths of a second, while still letting a trend-line scan block the event loop for two.
 *
 * Re-measure with `scannerSlopeValues` / `scannerLevelValues` / `scannerTrendlineValues` if any of
 * those geometries changes materially.
 */
const COST_PER_SYMBOL_MS = {
  slope: 0.03,
  level: 0.05,
  trendline: 3.3,
} as const;

/** The history `COST_PER_SYMBOL_MS.trendline` was measured on. */
const TRENDLINE_COST_REFERENCE_BARS = 1_000;

/**
 * How long one interactive scan may spend rebuilding conditions. This is single-threaded work on the
 * request path, so it is a latency budget the user feels directly, not a throughput figure.
 */
const DEFAULT_INTERACTIVE_BUDGET_MS = 1_500;

/**
 * Never resolve fewer than this, however expensive the geometry. A scan that answers on a handful of
 * symbols is worse than useless -- it looks like a complete answer with almost nothing in it.
 */
const MIN_INTERACTIVE_SYMBOLS = 200;

/**
 * Candles one history batch may hold per concurrency slot: the 100 symbols this used to batch
 * unconditionally, times the default trend-line window of 850 bars.
 */
const BATCH_CANDLE_BUDGET = 85_000;

const SYMBOL_PATTERN = /^[A-Z][A-Z0-9.]{0,9}$/;
const VALUE_CACHE_MAX_ENTRIES = 20_000;

/**
 * Computed values keyed by the exact series they came from. These geometries are deterministic
 * functions of the candles and the request, and the candles only move at a candle close, so a
 * repeated scan -- or the next page of the same scan -- recomputes nothing.
 */
const valueCache = new Map<string, Record<string, number>>();

const readValueCache = (key: string): Record<string, number> | undefined => {
  const cached = valueCache.get(key);
  if (!cached) return undefined;
  valueCache.delete(key);
  valueCache.set(key, cached);
  return cached;
};

const writeValueCache = (key: string, values: Record<string, number>): void => {
  valueCache.set(key, values);
  while (valueCache.size > VALUE_CACHE_MAX_ENTRIES) {
    const oldest = valueCache.keys().next().value;
    if (oldest === undefined) break;
    valueCache.delete(oldest);
  }
};

export const clearScannerRefineCache = (): void => {
  valueCache.clear();
  clearScannerMultiTimeframeLevelCache();
};

const chunksOf = <T>(values: readonly T[], size: number): T[][] => {
  const chunks: T[][] = [];
  for (let index = 0; index < values.length; index += size) {
    chunks.push(values.slice(index, index + size));
  }
  return chunks;
};

export interface RefineOptions {
  venue: Venue;
  maintainedIntervals: readonly string[];
  concurrency: number;
  /** HTTP callers poll a shared custom calculation before an edge proxy can time out. */
  pendingAfterMs?: number;
  complete?: boolean;
  /**
   * Hard ceiling on how many symbols may have their history read, whichever conditions are asked
   * for. The cost model below can lower it but never raise it: it bounds the candle read itself,
   * which the per-symbol CPU figures say nothing about.
   */
  maxCandidates: number;
  /**
   * Trend-line settings signatures the snapshot already carries. Their requests are dropped here:
   * evaluating them again would read history for values the row already has, and would put the
   * whole scan back under the candidate cap those columns exist to escape.
   */
  snapshotTrendlineSignatures?: readonly string[];
}

/**
 * How much of the market the rebuilt conditions actually saw. Reported as numbers rather than only
 * as prose so callers can render the shortfall honestly -- and so a result set that is knowingly
 * partial can never be presented as complete.
 */
export interface RefineCoverage {
  /** Rows that passed every other condition and were therefore eligible for history work. */
  candidates: number;
  /** How many of those actually had their history read. */
  evaluated: number;
  /**
   * False when a budget or missing candle history prevented any eligible symbol evaluation.
   * Symbols the lake holds no series for at a requested interval are excluded from `candidates`
   * rather than counted against this: that gap is permanent, so a scan is complete without them.
   */
  complete: boolean;
}

export interface RefineResult {
  rows: ScannerRow[];
  warnings: string[];
  coverage: RefineCoverage;
}

/** Candidates one interactive scan can afford, given the conditions it actually asks for. */
const interactiveBudget = (
  costPerSymbolMs: number,
  ceiling: number,
): number => {
  if (costPerSymbolMs <= 0) return ceiling;
  const affordable = Math.floor(DEFAULT_INTERACTIVE_BUDGET_MS / costPerSymbolMs);
  return Math.max(MIN_INTERACTIVE_SYMBOLS, Math.min(ceiling, affordable));
};

const COMPLETE_COVERAGE: RefineCoverage = { candidates: 0, evaluated: 0, complete: true };

/**
 * Attaches every locally rebuilt value a query needs to the rows that can carry it.
 *
 * Only the rows the rest of the query already keeps are resolved, most-traded first, so the cost
 * follows what the scan is about to show rather than the size of the market. Work is grouped by
 * timeframe because a series is only comparable with itself: a one-hour pivot must never read a
 * daily bar.
 */
export const refineScannerRows = async (
  db: DbQueryExecutor,
  rows: readonly ScannerRow[],
  query: ScannerQuery,
  options: RefineOptions,
): Promise<RefineResult> => {
  const slopeRequests = collectScannerSlopeRequests(query.fieldFilters);
  const levelRequests = collectScannerLevelRequests(query.fieldFilters);
  const allMultiTimeframeRequests = collectScannerMultiTimeframeLevelRequests(query.fieldFilters);
  const multiTimeframeRequests = allMultiTimeframeRequests.filter(
    (request) => request.period !== Number(SCANNER_MULTI_TIMEFRAME_PERIOD_DEFAULT),
  );
  const snapshotSignatures = new Set(options.snapshotTrendlineSignatures ?? []);
  const trendlineRequests = collectScannerTrendlineRequests(query.fieldFilters).filter((request) => {
    const interval = SCANNER_TIMEFRAME_TO_INTERVAL[request.timeframe];
    return interval === undefined || !snapshotSignatures.has(trendlineSetKey(interval, request.options));
  });
  if (
    slopeRequests.length === 0 &&
    levelRequests.length === 0 &&
    trendlineRequests.length === 0 &&
    multiTimeframeRequests.length === 0
  ) {
    return { rows: [...rows], warnings: [], coverage: COMPLETE_COVERAGE };
  }

  // Narrowing by everything except these conditions first is what keeps the history read
  // proportional to the answer rather than to the universe.
  const candidates = filterScannerRows(rows, {
    ...query,
    fieldFilters: stripScannerLocalFilters(query.fieldFilters),
  })
    .filter(
      (row) =>
        row.assetGroup === options.venue &&
        (allMultiTimeframeRequests.length > 0 || SYMBOL_PATTERN.test(row.symbol)),
    )
    .sort((left, right) => right.quoteVolume - left.quoteVolume);
  if (candidates.length === 0) return { rows: [], warnings: [], coverage: COMPLETE_COVERAGE };

  const bars = new Map<ScannerIndicatorTimeframe, number | null>();
  const need = (timeframe: ScannerIndicatorTimeframe, count: number): void => {
    bars.set(timeframe, Math.max(bars.get(timeframe) ?? 0, count));
  };
  // Slopes are defined on daily closes alone, which is why they carry no timeframe of their own.
  if (slopeRequests.length > 0) need('1D', requiredDailyBars(slopeRequests));
  for (const request of levelRequests) need(request.timeframe, requiredLevelBars([request]));
  for (const request of trendlineRequests) need(request.timeframe, requiredTrendlineBars([request]));

  // SNR higher timeframes derive from the daily source, whose actual coverage spans the universe.
  if (multiTimeframeRequests.length > 0) need('1D', 0);

  const warnings: string[] = [];
  const unmaintained: string[] = [];
  const timeframes = new Map<
    ScannerIndicatorTimeframe,
    {
      /** The snapshot interval the timeframe names, which also labels its gaps. */
      snapshotInterval: SnapshotInterval;
      /** The lake interval read: the snapshot interval's own, or a derived one's source. */
      interval: Interval;
      bars: number | null;
      /** Source rows to read for `bars` bars, which a derived timeframe regroups. */
      readBars: number | null;
      derivedHours?: 2 | 4;
    }
  >();
  for (const [timeframe, count] of bars) {
    const snapshotInterval = SCANNER_TIMEFRAME_TO_INTERVAL[timeframe];
    const interval = snapshotInterval && snapshotSourceInterval(snapshotInterval);
    if (!snapshotInterval || !interval || !options.maintainedIntervals.includes(interval)) {
      unmaintained.push(timeframe);
      continue;
    }
    const derivedHours = isDerivedSnapshotInterval(snapshotInterval)
      ? DERIVED_SNAPSHOT_INTERVALS[snapshotInterval].hours
      : undefined;
    timeframes.set(timeframe, {
      snapshotInterval,
      interval,
      bars: count,
      // Two source hours per two-hour bar, plus a leading bucket the tail may cut in half.
      readBars: derivedHours && count ? count * derivedHours + derivedHours : count,
      derivedHours,
    });
  }
  if (unmaintained.length > 0) {
    const message = `The candle lake does not cover the ${unmaintained.join(', ')} timeframe, so those conditions cannot be evaluated.`;
    if (options.complete) throw new RefineLimitError(message);
    warnings.push(message);
    return {
      rows: [],
      warnings,
      coverage: { candidates: candidates.length, evaluated: 0, complete: false },
    };
  }

  if (
    options.complete &&
    allMultiTimeframeRequests.length === 0 &&
    candidates.length > options.maxCandidates
  ) {
    throw new RefineLimitError(
      `This technical scan has ${candidates.length.toLocaleString('en-US')} historical-series candidates. Narrow the other filters to ${options.maxCandidates.toLocaleString('en-US')} stocks or fewer before exporting.`,
    );
  }

  // Trend-line cost follows the history each request asks for: past its reference window the
  // geometry is linear in bars, so a 50 000-bar lookback costs about fifty times the measured
  // figure. Charging it flat would let one such condition spend a minute on the request path.
  // Requests at or under the reference window are charged exactly as they were.
  const trendlineCostMs = trendlineRequests.reduce(
    (total, request) =>
      total +
      COST_PER_SYMBOL_MS.trendline *
        Math.max(1, requiredTrendlineBars([request]) / TRENDLINE_COST_REFERENCE_BARS),
    0,
  );
  // What this query costs per symbol, from the conditions it actually named. A slope scan and a
  // trend-line scan are not the same request wearing different filters, and budgeting them the same
  // way is what made the old flat cap wrong in both directions at once.
  const costPerSymbolMs =
    (slopeRequests.length > 0 ? COST_PER_SYMBOL_MS.slope : 0) +
    levelRequests.length * COST_PER_SYMBOL_MS.level +
    trendlineCostMs;

  const limit = interactiveBudget(costPerSymbolMs, options.maxCandidates);
  // SNR must screen the entire eligible universe, including the least-traded names.
  const resolved =
    options.complete || allMultiTimeframeRequests.length > 0
      ? candidates
      : candidates.slice(0, limit);
  const coverage: RefineCoverage = {
    candidates: candidates.length,
    evaluated: resolved.length,
    complete: resolved.length >= candidates.length,
  };
  if (!coverage.complete) {
    warnings.push(
      `These conditions were evaluated on the ${resolved.length.toLocaleString('en-US')} most-traded of ${candidates.length.toLocaleString('en-US')} candidates. Narrow the other filters to cover the rest.`,
    );
    // Truncation is ordered by traded value, so it does not sample the market evenly -- it hides the
    // least liquid names first. That is invisible in the response, so it is logged: without this the
    // only evidence a scan under-reported is a user noticing.
    console.warn(
      `[scanner] refine truncated: ${resolved.length}/${candidates.length} candidates, ` +
        `cost=${costPerSymbolMs.toFixed(2)}ms/symbol, limit=${limit}, ` +
        `fields=${[
          ...(slopeRequests.length > 0 ? ['slope'] : []),
          ...(levelRequests.length > 0 ? ['pivotLevel'] : []),
          ...(trendlineRequests.length > 0 ? ['trendline'] : []),
        ].join(',')}`,
    );
  }
  const multiTimeframeValues = await loadScannerMultiTimeframeLevelValues(
    db,
    resolved.map((row) => row.symbol),
    multiTimeframeRequests,
    options,
  );
  const output: ScannerRow[] = [];
  // One batch holds `symbols × bars` candles per concurrency slot, so the batch shrinks as the
  // requested history grows: 100 symbols at the default trend-line window, fewer past it. A
  // 50 000-bar lookback on a minute timeframe would otherwise hold millions of candles at once.
  const widestHistoryBars = Math.max(
    0,
    ...[...timeframes.values()].map((spec) => spec.readBars ?? 0),
  );
  // Complete SNR histories are released after each bounded batch, never retained for the universe.
  const historyBatchSize =
    multiTimeframeRequests.length > 0
      ? 10
      : Math.max(
          1,
          Math.min(100, Math.floor(BATCH_CANDLE_BUDGET / Math.max(1, widestHistoryBars))),
        );
  // interval -> the resolved symbols the lake holds no series for there at all. Kept across
  // batches because the history read is batched but the disclosure is about the whole scan.
  const sparseByInterval = new Map<SnapshotInterval, Set<string>>();
  for (const resolvedBatch of chunksOf(
    resolved,
    historyBatchSize * Math.max(1, options.concurrency),
  )) {
    const symbols = resolvedBatch.map((row) => row.symbol);

    const series = new Map<ScannerIndicatorTimeframe, Map<string, Candle[]>>();
    for (const [timeframe, spec] of timeframes) {
      if (spec.bars === 0) continue;
      const loaded = new Map<string, Candle[]>();
      // Derived bars group by the 09:30 New York open, so only a verified US listing's hourly
      // series can be regrouped. Any other symbol has no series here, the gap disclosed below.
      const sessionSymbols =
        spec.derivedHours === undefined
          ? undefined
          : await selectScannerUsSessionSymbols(db, symbols);
      for (const batch of chunksOf(
        chunksOf(symbols, historyBatchSize),
        Math.max(1, options.concurrency),
      )) {
        const results = await Promise.all(
          batch.map((chunk) =>
            selectCandleTails(db, options.venue, chunk, spec.interval, spec.readBars),
          ),
        );
        for (const result of results) {
          for (const entry of result) {
            if (spec.derivedHours === undefined) {
              loaded.set(entry.symbol, entry.candles);
              continue;
            }
            if (!sessionSymbols?.has(entry.symbol)) continue;
            const derived = aggregateScannerSessionCandles(entry.candles, spec.derivedHours);
            loaded.set(entry.symbol, spec.bars === null ? derived : derived.slice(-spec.bars));
          }
        }
      }
      series.set(timeframe, loaded);
    }

    output.push(
      ...resolvedBatch.flatMap((row): ScannerRow[] => {
        if (multiTimeframeRequests.length > 0 && !multiTimeframeValues.has(row.symbol)) return [];
        const values: Record<string, number> = { ...multiTimeframeValues.get(row.symbol) };
        // Presence first, before any geometry. A symbol the lake holds no series for at an interval
        // can never carry a value from it, and that is permanent -- counted as history still on its
        // way, it is a wait that never ends. The read above already answers this, so nothing extra
        // is asked of the lake. Every timeframe is examined rather than bailing at the first gap, so
        // a query naming both a 1D slope and a 1W trend line reports each interval honestly.
        let sparse = false;
        for (const [timeframe, spec] of timeframes) {
          if (spec.bars === 0) continue;
          if ((series.get(timeframe)?.get(row.symbol)?.length ?? 0) > 0) continue;
          const missing = sparseByInterval.get(spec.snapshotInterval) ?? new Set<string>();
          missing.add(row.symbol);
          sparseByInterval.set(spec.snapshotInterval, missing);
          sparse = true;
        }
        if (sparse) return [];
        for (const [timeframe, spec] of timeframes) {
          if (spec.bars === 0) continue;
          const candles = series.get(timeframe)?.get(row.symbol);
          // A row has to carry every series its filters read, or a condition would silently pass on a
          // timeframe that never loaded. Unreachable after the presence pass above; kept as the
          // guard that makes that invariant local to the loop that depends on it.
          if (!candles || candles.length === 0) return [];
          const latest = candles.at(-1);
          const stamp = `${options.venue}|${row.symbol}|${timeframe}|${candles.length}|${candles[0].time}|${latest?.time ?? 0}|${latest?.high}|${latest?.low}|${latest?.close}`;

          const compute = (signature: string, work: () => Record<string, number>): void => {
            const key = `${stamp}|${signature}`;
            const cached = readValueCache(key);
            if (cached) {
              Object.assign(values, cached);
              return;
            }
            const computed = work();
            writeValueCache(key, computed);
            Object.assign(values, computed);
          };

          if (timeframe === '1D') {
            for (const request of slopeRequests) {
              compute(`slope:${request.field}:${request.length}:${request.lookback}`, () =>
                scannerSlopeValues(
                  candles.map((candle) => candle.close),
                  request,
                ),
              );
            }
          }
          for (const request of levelRequests) {
            if (request.timeframe !== timeframe) continue;
            compute(`level:${request.leftBars}:${request.rightBars}`, () =>
              scannerLevelValues(
                candles.map((candle) => candle.high),
                candles.map((candle) => candle.low),
                request,
              ),
            );
          }
          for (const request of trendlineRequests) {
            if (request.timeframe !== timeframe) continue;
            compute(
              scannerTrendlineColumn('trendlineResistanceDistance', timeframe, request.options),
              () => scannerTrendlineValues(candles, request),
            );
          }
        }
        return [{ ...row, technicals: { ...row.technicals, ...values } }];
      }),
    );
  }

  // Rows excluded for good, counted once however many intervals they are missing.
  const sparse = new Set<string>();
  for (const symbols of sparseByInterval.values()) {
    for (const symbol of symbols) sparse.add(symbol);
  }
  coverage.candidates = Math.max(0, coverage.candidates - sparse.size);
  coverage.evaluated = output.length;
  coverage.complete = output.length >= coverage.candidates;
  for (const [interval, symbols] of sparseByInterval) {
    // Disclosed, never refused -- the call the snapshot's own sparsity check makes. Strict mode
    // exists to stop a scan answering a condition it could not *yet* evaluate; refusing here would
    // fail every weekly export for good, which is the never-ending wait in a different costume.
    // The denominator is the resolved set, the only rows presence was read for; candidates beyond
    // it are already disclosed by the truncation warning above.
    warnings.push(
      isDerivedSnapshotInterval(interval)
        ? `2-hour bars cannot be derived for ${symbols.size} of ${resolved.length} candidates: ` +
            'they are built only from a US listing’s regular-session hourly bars, so these ' +
            'conditions cannot match them.'
        : `The candle lake holds no ${interval} series for ${symbols.size} of ${resolved.length} ` +
            'candidates, so these conditions cannot match them.',
    );
  }
  // What is left is a row that holds every series it was asked for and still produced nothing --
  // an anomaly rather than sparsity, and the one case here that is genuinely waiting on history.
  const unexplained = resolved.length - output.length - sparse.size;
  if (unexplained > 0) {
    const message = `Candle history is unavailable for ${unexplained} of ${coverage.candidates} candidates. Results are incomplete until their history is available.`;
    if (options.complete) throw new RefineLimitError(message);
    warnings.push(message);
  }
  return { rows: output, warnings, coverage };
};
