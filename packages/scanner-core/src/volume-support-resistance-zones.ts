import {
  calculateVolumeSupportResistance,
  clampValue,
  VOLUME_SUPPORT_RESISTANCE_DEFAULTS,
  type Candle,
  type VolumeSupportResistanceLevel,
  type VolumeSupportResistanceOptions,
} from './indicators.ts';
import {
  aggregateSupportResistanceCandles,
  SNR_TIMEFRAMES,
  type SupportResistanceTimeframe,
} from './multi-timeframe-support-resistance.ts';

/**
 * The timeframes every zone is built from, weakest first. All three are aggregated from one
 * daily history so a zone means the same thing on a 5m chart and on a monthly one.
 */
export const VOLUME_SR_ZONE_TIERS = SNR_TIMEFRAMES;

export const VOLUME_SR_ZONE_TIER_INITIALS: Record<SupportResistanceTimeframe, string> = {
  '1D': 'D',
  '1W': 'W',
  '1M': 'M',
};

export interface VolumeSupportResistanceZone {
  price: number;
  kind: 'support' | 'resistance';
  /** 1-10 on a fixed market-wide scale, so two symbols' zones are directly comparable. */
  score: number;
  /** Which of the three timeframes independently found this zone, weakest first. */
  tiers: SupportResistanceTimeframe[];
  /** 0-1 agreement with Fibonacci levels, taken from the tier that agrees most. */
  fibConfluence: number;
  /** Open time of the earliest bar to visit the zone, so a chart never draws it too early. */
  firstTime: number;
  /** Open time of the latest bar to visit it, which is where the chart hangs the label. */
  lastTime: number;
}

export interface VolumeSupportResistanceZoneOptions extends VolumeSupportResistanceOptions {
  /**
   * How far apart two tiers' levels may sit and still be one zone. Wider than `mergePercent`
   * on purpose: the three tiers measure the same structure with different bars, so a weekly
   * level and the daily level it contains never land on exactly the same price.
   */
  zoneMergePercent: number;
}

export const VOLUME_SR_ZONE_DEFAULTS = {
  ...VOLUME_SUPPORT_RESISTANCE_DEFAULTS,
  zoneMergePercent: 1.5,
} as const;

// Weights fitted by logistic regression on 8 symbols and validated on 3 held out; see
// docs/reports/sr-volume-level-strength-2026-09-15.md. Each term is a measurement that moved
// the held-out hold rate on its own, and each saturation is a threshold rather than a scale --
// re-fitting the saturations to the p90 of each measurement was tried and cost 0.03 of AUC.
const ZONE_WEIGHTS = {
  volume: 0.22,
  occupancy: 0.26,
  rest: 0.22,
  integrity: 0.18,
  rejection: 0.12,
} as const;
/** A band holding 6% of everything traded in the window is as heavy as the term can read. */
const VOLUME_SATURATION = 0.06;
/** Price spending a fifth of the window inside the band is as occupied as the term can read. */
const OCCUPANCY_SATURATION = 0.2;
/** Bars of rest after which an untested level counts as fully rested. */
const REST_SATURATION = 60;
/** Rejection in ATR, matching the cap the per-tier score already uses. */
const REJECTION_SATURATION = 4;
/**
 * What agreement between timeframes is worth, indexed by how many of the three found the zone.
 * Two-tier agreement measured no better than one (66.2% against 65.8%); only unanimity paid,
 * and it paid heavily on supports -- 77.8% against 70.0%.
 */
const CONFLUENCE_LIFT = [0, 0, 0.05, 0.25];
/**
 * The evidence range mapped onto 1-10. Fixed rather than relative to the busiest level on the
 * chart: a per-chart maximum is what made the old score unrankable, because it guaranteed a 10
 * on every symbol however weak its structure. Calibrated so the market's zones use the range.
 */
const SCORE_FLOOR = 0.28;
const SCORE_CEILING = 1;
/** Two zones closer than this multiple of the zone merge distance are one zone to the eye. */
const ZONE_DISPLAY_SEPARATION = 2;
const MAX_ZONES = 20;

const unit = (value: number, saturation: number): number => clampValue(value / saturation, 0, 1);

/** How much a single timeframe's level backs the zone, before confluence and Fibonacci. */
export const volumeLevelEvidence = (level: VolumeSupportResistanceLevel): number =>
  ZONE_WEIGHTS.volume * unit(level.volumeShare, VOLUME_SATURATION) +
  ZONE_WEIGHTS.occupancy * unit(level.occupancy, OCCUPANCY_SATURATION) +
  ZONE_WEIGHTS.rest * unit(level.restBars, REST_SATURATION) +
  ZONE_WEIGHTS.integrity * (1 - clampValue(level.failureRate, 0, 1)) +
  ZONE_WEIGHTS.rejection * unit(level.rejection, REJECTION_SATURATION);

/** Evidence on the fixed 1-10 scale the score and the `Min strength` control both speak. */
export const volumeZoneScore = (evidence: number): number =>
  clampValue(
    Math.round(1 + 9 * clampValue((evidence - SCORE_FLOOR) / (SCORE_CEILING - SCORE_FLOOR), 0, 1)),
    1,
    10,
  );

interface TierLevel {
  price: number;
  tier: SupportResistanceTimeframe;
  evidence: number;
  fibConfluence: number;
  firstTime: number;
  lastTime: number;
}

/**
 * The prices a zone may sit at: everything the bar-counted windows of the daily and weekly tiers
 * have covered, widened by a quarter of that span.
 *
 * The monthly tier's own window is 300 months, so without a bound it contributes levels from
 * prices the symbol left behind decades ago -- SPY at 67 while it trades at 760 -- and those
 * levels then fill the display slots, because a monthly level scores no worse for being ancient.
 * The monthly tier is here to confirm and strengthen zones the tradeable window already sees,
 * not to discover new ones outside it.
 */
const reachableRange = (
  daily: readonly Candle[],
  lookbackBars: number,
): { bottom: number; top: number } => {
  const weekly = aggregateSupportResistanceCandles(daily, '1W');
  const window = weekly.slice(-Math.max(1, Math.round(lookbackBars)));
  let low = Infinity;
  let high = -Infinity;
  for (const candle of window) {
    if (candle.low < low) low = candle.low;
    if (candle.high > high) high = candle.high;
  }
  if (!(high > 0) || !(low > 0)) return { bottom: 0, top: Infinity };
  const pad = (high - low) / 4;
  return { bottom: Math.max(low - pad, 0), top: high + pad };
};

const tierLevels = (
  daily: readonly Candle[],
  options: VolumeSupportResistanceZoneOptions,
): TierLevel[] =>
  VOLUME_SR_ZONE_TIERS.flatMap((tier) => {
    const bars = aggregateSupportResistanceCandles(daily, tier);
    // Every level the tier can see, not the display selection: the zone layer does its own
    // ranking, and a level this tier rated poorly may still be the one that makes a zone
    // unanimous. `minScore` is applied to the zone's score at the end instead.
    return calculateVolumeSupportResistance(bars, {
      ...options,
      maxLevels: MAX_ZONES,
      minScore: 1,
    }).map((level) => ({
      price: level.price,
      tier,
      evidence: volumeLevelEvidence(level),
      fibConfluence: level.fibConfluence,
      firstTime: bars[level.firstIndex]?.time ?? bars[0]?.time ?? 0,
      lastTime: bars[level.lastIndex]?.time ?? bars[bars.length - 1]?.time ?? 0,
    }));
  }).sort((a, b) => a.price - b.price);

/**
 * One set of support and resistance zones, derived from the daily history alone.
 *
 * The three timeframes are aggregated from the same daily bars and their levels merged into
 * shared zones, so the answer does not depend on what timeframe the caller happens to be
 * looking at. Before this the level sets two timeframes drew agreed 23% of the time, because
 * every window in the indicator is counted in bars: 300 bars is twelve days of hourly candles
 * and 5.7 years of weekly ones.
 *
 * A zone is rated by the best evidence any single timeframe has for it, lifted when all three
 * agree and when Fibonacci independently confirms it.
 */
export const calculateVolumeSupportResistanceZones = (
  daily: readonly Candle[],
  options: VolumeSupportResistanceZoneOptions,
): VolumeSupportResistanceZone[] => {
  if (daily.length === 0) return [];
  const levels = tierLevels(daily, options);
  if (levels.length === 0) return [];

  const band = clampValue(options.zoneMergePercent, 0, 100) / 100;
  const groups: TierLevel[][] = [];
  for (const level of levels) {
    const current = groups[groups.length - 1];
    const center = current
      ? current.reduce((sum, member) => sum + member.price, 0) / current.length
      : 0;
    if (current && center > 0 && (level.price - center) / center <= band) {
      current.push(level);
      continue;
    }
    groups.push([level]);
  }

  const lastClose = daily[daily.length - 1].close;
  const fibShare = clampValue(options.fibWeight, 0, 1);
  const zones = groups.map((members): VolumeSupportResistanceZone => {
    const price = members.reduce((sum, member) => sum + member.price, 0) / members.length;
    const tiers = VOLUME_SR_ZONE_TIERS.filter((tier) =>
      members.some((member) => member.tier === tier),
    );
    const evidence = Math.max(...members.map((member) => member.evidence));
    const fibConfluence = Math.max(...members.map((member) => member.fibConfluence));
    const lifted =
      evidence * (1 + (CONFLUENCE_LIFT[tiers.length] ?? 0)) * (1 + fibShare * fibConfluence);
    return {
      price,
      kind: price > lastClose ? 'resistance' : 'support',
      score: volumeZoneScore(lifted),
      tiers,
      fibConfluence,
      firstTime: Math.min(...members.map((member) => member.firstTime)),
      lastTime: Math.max(...members.map((member) => member.lastTime)),
    };
  });

  const floor = clampValue(Math.round(options.minScore), 1, 10);
  const { bottom, top } = reachableRange(daily, options.lookbackBars);
  const ranked = zones
    .filter((zone) => zone.score >= floor && zone.price >= bottom && zone.price <= top)
    // Two zones of equal strength are not equally useful: the one price reaches first is. Tier
    // count deliberately does NOT break the tie -- confluence is already in the score, and
    // sorting on it again promotes the weekly-plus-monthly zones left behind by an old trend
    // over the daily structure price is actually trading against.
    .sort(
      (a, b) =>
        b.score - a.score || Math.abs(a.price - lastClose) - Math.abs(b.price - lastClose),
    );

  const limit = clampValue(Math.round(options.maxLevels), 1, MAX_ZONES);
  const separation = band * ZONE_DISPLAY_SEPARATION;
  const selected: VolumeSupportResistanceZone[] = [];
  const sides = [
    ranked.filter((zone) => zone.kind === 'resistance'),
    ranked.filter((zone) => zone.kind === 'support'),
  ];
  const cursors = [0, 0];
  const takeFrom = (side: number): boolean => {
    while (cursors[side] < sides[side].length) {
      const zone = sides[side][cursors[side]];
      cursors[side] += 1;
      const crowded = selected.some(
        (kept) => Math.abs(kept.price - zone.price) / zone.price <= separation,
      );
      if (!crowded) {
        selected.push(zone);
        return true;
      }
    }
    return false;
  };

  // Alternate sides so the chart answers both questions a trader is asking, and open on the side
  // holding the strongest zone so `Max levels: 1` returns that zone rather than always a
  // resistance.
  let side = (ranked[0]?.kind ?? 'resistance') === 'resistance' ? 0 : 1;
  while (selected.length < limit) {
    if (!takeFrom(side) && !takeFrom(1 - side)) break;
    side = 1 - side;
  }

  return selected.sort((a, b) => b.price - a.price);
};

/** The strongest zone on one side, which is what the scanner's distance filters measure to. */
export const strongestVolumeZone = (
  zones: readonly VolumeSupportResistanceZone[],
  kind: 'support' | 'resistance',
): VolumeSupportResistanceZone | undefined =>
  zones
    .filter((zone) => zone.kind === kind)
    .reduce<VolumeSupportResistanceZone | undefined>(
      (best, zone) =>
        best === undefined ||
        zone.score > best.score ||
        // A tie goes to the zone price would reach first, which is the tradeable one.
        (zone.score === best.score &&
          (kind === 'support' ? zone.price > best.price : zone.price < best.price))
          ? zone
          : best,
      undefined,
    );
