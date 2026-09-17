import {
  calculatePivotPointsFromSeries,
  calculateVolumeSupportResistance,
  normalizeVolumeZoneOptions,
  VOLUME_SUPPORT_RESISTANCE_DEFAULTS,
  type Candle,
  type VolumeZoneOptions,
} from './indicators.ts';
import {
  SCANNER_VOLUME_LEVEL_FIELDS,
  SCANNER_VOLUME_LEVEL_TIERS,
  scannerLevelColumn,
  scannerVolumeLevelColumn,
  scannerVolumeLevelScoreColumn,
  scannerVolumeLevelTierMask,
  scannerVolumeZoneColumn,
  scannerVolumeZoneReadyColumn,
  scannerVolumeZoneScoreColumn,
  scannerVolumeZoneTierColumn,
  scannerMultiTimeframeLevelColumn,
  type ScannerLevelRequest,
  type ScannerVolumeLevelRequest,
  type ScannerMultiTimeframeLevelRequest,
} from './query.ts';
import {
  VOLUME_SR_ZONE_DEFAULTS,
  calculateVolumeSupportResistanceZones,
  strongestVolumeZone,
} from './volume-support-resistance-zones.ts';
import {
  aggregateSupportResistanceCandles,
  calculateSupportResistanceSeries,
  SNR_DEFAULT_PERIOD,
  SNR_TIMEFRAMES,
} from './multi-timeframe-support-resistance.ts';
import { SCANNER_MAX_DAILY_BARS } from './slope.ts';

/**
 * The maths behind the S/R Breaks levels: the most recent confirmed pivot high and pivot low
 * of the daily bars. Kept apart from the bar store so it stays a pure function, and computed
 * with the very pivot rule the chart's `sr-breaks` indicator draws its levels with.
 */

/**
 * A pivot needs its own window either side plus the bar that confirms it. Six windows of
 * history is enough that a confirmed pivot exists for all but the youngest listings, and
 * still far short of the cap: the 15/15 default asks for 196 daily bars.
 */
const LEVEL_WINDOWS = 6;

/** The daily bars one set of level requests needs, widest geometry wins. */
export const requiredLevelBars = (requests: readonly ScannerLevelRequest[]): number =>
  requests.reduce((bars, request) => {
    const window = (request.leftBars + request.rightBars + 1) * LEVEL_WINDOWS + 10;
    return Math.max(bars, Math.min(SCANNER_MAX_DAILY_BARS, window));
  }, 0);

/** Extra history lets Wilder ATR settle before the indicator's 300-bar scoring window. */
const VOLUME_LEVEL_WARMUP_BARS = 100;

export const requiredVolumeLevelBars = (requests: readonly ScannerVolumeLevelRequest[]): number =>
  requests.length === 0
    ? 0
    : Math.min(
        SCANNER_MAX_DAILY_BARS,
        VOLUME_SUPPORT_RESISTANCE_DEFAULTS.lookbackBars + VOLUME_LEVEL_WARMUP_BARS,
      );

/**
 * The level a trader can see right now, under the request's synthetic column keys.
 *
 * Pine reads the levels as `fixnan(pivothigh(left, right)[1])`: a pivot at bar p is only
 * knowable at p + right, and the [1] delays it one bar further. So the level in force at the
 * last bar is the most recent pivot with `p + right + 1 <= last`, which drops the newest
 * pivot the search can still find. Matching that lag is what keeps the scanner and the chart
 * from ever quoting different levels.
 */
export const scannerLevelValues = (
  highs: readonly number[],
  lows: readonly number[],
  request: ScannerLevelRequest,
): Record<string, number> => {
  const lastIndex = highs.length - 1;
  if (lastIndex < request.leftBars + request.rightBars + 1) return {};
  const pivots = calculatePivotPointsFromSeries(highs, lows, request.leftBars, request.rightBars);
  const knownNow = (candidates: ReadonlyArray<{ index: number; price: number }>): number | undefined => {
    for (let index = candidates.length - 1; index >= 0; index -= 1) {
      const pivot = candidates[index];
      if (pivot.index + request.rightBars + 1 <= lastIndex) return pivot.price;
    }
    return undefined;
  };

  const values: Record<string, number> = {};
  const resistance = knownNow(pivots.highs);
  const support = knownNow(pivots.lows);
  const column = (field: 'srResistanceDistance' | 'srSupportDistance'): string =>
    scannerLevelColumn(field, request.leftBars, request.rightBars, request.timeframe);
  if (resistance !== undefined) values[column('srResistanceDistance')] = resistance;
  if (support !== undefined) values[column('srSupportDistance')] = support;
  return values;
};

/**
 * The nearest default S/R Vol level on either side of one tier, from exactly the levels the
 * chart draws on that timeframe, and the 1-10 score the indicator rated it. The candles are the
 * tier's own bars: daily for `1D`, and the weekly or monthly aggregation of the same daily
 * history for the other two, which is what the chart shows on those timeframes.
 */
export const scannerVolumeLevelValues = (
  candles: Candle[],
  request: ScannerVolumeLevelRequest,
): Record<string, number> => {
  const defaults = VOLUME_SUPPORT_RESISTANCE_DEFAULTS;
  const levels = calculateVolumeSupportResistance(candles, {
    pivotBars: defaults.pivotBars,
    mergePercent: defaults.mergePercent,
    maxLevels: defaults.maxLevels,
    minScore: defaults.minScore,
    lookbackBars: defaults.lookbackBars,
    fibWeight: defaults.fibWeightPercent / 100,
  });
  const nearest = (kind: 'resistance' | 'support'): (typeof levels)[number] | undefined =>
    levels
      .filter((level) => level.kind === kind)
      .reduce<
        (typeof levels)[number] | undefined
      >((closest, level) => (closest === undefined || (kind === 'resistance' ? level.price < closest.price : level.price > closest.price) ? level : closest), undefined);

  const values: Record<string, number> = {};
  const resistance = nearest('resistance');
  if (resistance !== undefined) {
    values[scannerVolumeLevelColumn('srVolumeResistanceDistance', request.timeframe)] =
      resistance.price;
    values[scannerVolumeLevelScoreColumn('srVolumeResistanceDistance', request.timeframe)] =
      resistance.score;
  }
  const support = nearest('support');
  if (support !== undefined) {
    values[scannerVolumeLevelColumn('srVolumeSupportDistance', request.timeframe)] = support.price;
    values[scannerVolumeLevelScoreColumn('srVolumeSupportDistance', request.timeframe)] =
      support.score;
  }
  return values;
};

/**
 * All three S/R Vol tiers for the daily snapshot row.
 *
 * The weekly and monthly tiers are aggregated from the daily history rather than read from the
 * lake's own weekly and monthly series, for the reason the default SNR levels are: those series
 * cover a fraction of the universe, and a strength screen that only sees the stocks with native
 * weekly bars is not screening the market. Pass the complete daily history: a monthly level set
 * needs many years to have any confirmed 10-bar pivot at all, and the indicator bounds its own
 * window to the last 300 bars of each tier.
 */
export const scannerVolumeLevelSnapshotValues = (daily: Candle[]): Record<string, number> =>
  SCANNER_VOLUME_LEVEL_TIERS.reduce<Record<string, number>>(
    (values, tier) =>
      Object.assign(
        values,
        scannerVolumeLevelValues(aggregateSupportResistanceCandles(daily, tier), {
          timeframe: tier,
        }),
      ),
    {},
  );

/**
 * The strongest S/R Vol zone on each side, and how strong it is.
 *
 * One level set for the whole symbol rather than one per timeframe: the three tiers are merged
 * into shared zones, so a chip's answer no longer moves when its timeframe does. Pass the
 * complete daily history -- the monthly aggregation needs years of it before it can confirm
 * anything, and the engine bounds its own window from there.
 */
export const scannerVolumeZoneSnapshotValues = (
  daily: Candle[],
  sets: readonly Partial<VolumeZoneOptions>[] = [],
): Record<string, number> => {
  const values: Record<string, number> = {};
  // The shipped geometry always, then every settings set a scan has registered. The shipped one
  // is not in the registry and carries no signature, which is what keeps the bare keys -- and the
  // pinned snapshot key set behind them -- exactly as they were.
  for (const set of [undefined, ...sets]) {
    const options = set === undefined ? undefined : normalizeVolumeZoneOptions(set);
    const geometry = options ?? VOLUME_SR_ZONE_DEFAULTS;
    const ready = scannerVolumeZoneReadyColumn(options);
    // Written before any zone is looked for, so a series this function was handed comes back
    // marked searched even when the geometry finds nothing on it. A scan reads absence as "not
    // computed yet", which must only ever be true when it is.
    if (ready !== null) values[ready] = 1;
    const zones = calculateVolumeSupportResistanceZones(daily, {
      pivotBars: geometry.pivotBars,
      mergePercent: geometry.mergePercent,
      maxLevels: geometry.maxLevels,
      minScore: geometry.minScore,
      lookbackBars: geometry.lookbackBars,
      fibWeight: geometry.fibWeightPercent / 100,
      // Not one of the six a trader dials. The chart pins it to the same constant, so widening a
      // zone's merge band here would draw zones the chart does not.
      zoneMergePercent: VOLUME_SR_ZONE_DEFAULTS.zoneMergePercent,
    });
    for (const field of SCANNER_VOLUME_LEVEL_FIELDS) {
      const zone = strongestVolumeZone(
        zones,
        field === 'srVolumeResistanceDistance' ? 'resistance' : 'support',
      );
      if (!zone) continue;
      values[scannerVolumeZoneColumn(field, options)] = zone.price;
      values[scannerVolumeZoneScoreColumn(field, options)] = zone.score;
      values[scannerVolumeZoneTierColumn(field, options)] = scannerVolumeLevelTierMask(zone.tiers);
    }
  }
  return values;
};

/** Latest Pine valuewhen levels, evaluated on the complete available source-timeframe history. */
export const scannerMultiTimeframeLevelValues = (
  candles: Candle[],
  request: ScannerMultiTimeframeLevelRequest,
): Record<string, number> => {
  const series = calculateSupportResistanceSeries(candles, request.period);
  const values: Record<string, number> = {};
  const resistance = series.resistance.at(-1);
  const support = series.support.at(-1);
  if (typeof resistance === 'number' && Number.isFinite(resistance)) {
    values[
      scannerMultiTimeframeLevelColumn(
        'srMultiTimeframeResistanceDistance',
        request.period,
        request.timeframe,
      )
    ] = resistance;
  }
  if (typeof support === 'number' && Number.isFinite(support)) {
    values[
      scannerMultiTimeframeLevelColumn(
        'srMultiTimeframeSupportDistance',
        request.period,
        request.timeframe,
      )
    ] = support;
  }
  return values;
};

/** All six default SNR levels ride the daily snapshot, including markets without native W/M bars. */
export const scannerDefaultMultiTimeframeLevelValues = (daily: Candle[]): Record<string, number> =>
  Object.assign(
    {},
    ...SNR_TIMEFRAMES.map((timeframe) =>
      scannerMultiTimeframeLevelValues(aggregateSupportResistanceCandles(daily, timeframe), {
        period: SNR_DEFAULT_PERIOD,
        timeframe,
      }),
    ),
  );
