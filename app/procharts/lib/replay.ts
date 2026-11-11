// Bar replay: rewind the chart to a chosen bar and step forward through history.
//
// The whole feature rests on one property — replay truncates the candle array from the
// RIGHT, which leaves index space untouched. A view range, a drawing's `logicalIndex`
// anchor and an indicator series all keep meaning; only `candles.length` changes. So the
// chart never needs to know replay exists: the live array stays intact in state, and a
// truncated copy is derived on the way out to the renderer.
//
// The cursor is stored as a TIMESTAMP, never an index. History backfill prepends older
// candles and shifts every index by the page size, and the user can switch timeframe
// mid-replay; a timestamp survives both.

import type { Candle } from './indicators';
import type { TradingHours } from './trading-hours';

export type ReplayStartPointMode = 'bar' | 'date' | 'first' | 'random';

export interface ReplayState {
  /** Time of the bar the replay is currently sitting on. `null` = armed but no start point yet. */
  cursorTime: number | null;
  /**
   * Which sub-bar of the cursor bar is folded in, when an update interval finer than the
   * chart interval is selected. `subStepCount - 1` means the bar is complete. With the
   * chart's own interval there is exactly one sub-bar, so this is always 0.
   */
  subStep: number;
  playing: boolean;
  /** Milliseconds between updates. */
  speedMs: number;
  /** Interval each step advances by. `null` = the chart's own interval. */
  updateInterval: string | null;
  startPointMode: ReplayStartPointMode;
  /** True while the pointer is arming a start point on the chart. */
  picking: boolean;
}

export interface ReplaySpeedOption {
  label: string;
  description: string;
  ms: number;
}

/** Speeds and their copy, read off the reference's REPLAY SPEED menu. */
export const REPLAY_SPEEDS: ReplaySpeedOption[] = [
  { label: '10x', description: '10 upd per 1 sec', ms: 100 },
  { label: '7x', description: '7 upd per 1 sec', ms: 1000 / 7 },
  { label: '5x', description: '5 upd per 1 sec', ms: 200 },
  { label: '3x', description: '3 upd per 1 sec', ms: 1000 / 3 },
  { label: '1x', description: '1 upd per 1 sec', ms: 1000 },
  { label: '0.5x', description: '1 upd per 2 sec', ms: 2000 },
  { label: '0.3x', description: '1 upd per 3 sec', ms: 3000 },
  { label: '0.2x', description: '1 upd per 5 sec', ms: 5000 },
  { label: '0.1x', description: '1 upd per 10 sec', ms: 10000 },
];

export const DEFAULT_REPLAY_SPEED_MS = 200;

export const REPLAY_START_POINT_LABELS: Record<ReplayStartPointMode, string> = {
  bar: 'Select bar',
  date: 'Select date',
  first: 'Select first available date',
  random: 'Select random bar',
};

export const createReplayState = (): ReplayState => ({
  cursorTime: null,
  subStep: 0,
  playing: false,
  speedMs: DEFAULT_REPLAY_SPEED_MS,
  updateInterval: null,
  startPointMode: 'bar',
  picking: true,
});

export const getReplaySpeedLabel = (speedMs: number) =>
  REPLAY_SPEEDS.find((speed) => speed.ms === speedMs)?.label ?? '1x';

/**
 * How many sub-bars of `updateInterval` fit in one chart bar. Always at least 1, so the
 * "no sub-interval" case needs no branch of its own anywhere downstream.
 */
export const getReplaySubStepCount = (chartIntervalMs: number, updateIntervalMs: number | null) => {
  if (!updateIntervalMs || updateIntervalMs <= 0 || updateIntervalMs >= chartIntervalMs) return 1;
  return Math.max(1, Math.round(chartIntervalMs / updateIntervalMs));
};

/**
 * Fold sub-bars `0..subStep` of one chart bar into the partial candle the reference shows
 * while a bar is still forming: the open never moves, the high/low are running extremes,
 * the close is the latest sub-bar's, and volume accumulates.
 *
 * Falls back to the finished bar when the sub-bars are missing — a fetch in flight or a
 * feed that cannot serve the finer interval must not blank the chart.
 */
export const buildFormingCandle = (
  bar: Candle,
  subBars: Candle[] | undefined,
  subStep: number
): Candle => {
  if (!subBars || subBars.length === 0) return bar;

  const upto = Math.min(subStep, subBars.length - 1);
  if (upto < 0) return bar;
  // The last sub-bar closes the real bar, so re-aggregating it would only reintroduce
  // rounding drift against the feed's own OHLC.
  if (upto >= subBars.length - 1) return bar;

  const first = subBars[0]!;
  let high = first.high;
  let low = first.low;
  let volume = 0;
  let takerBuyVolume = 0;
  let hasTakerBuyVolume = false;

  for (let index = 0; index <= upto; index += 1) {
    const subBar = subBars[index]!;
    if (subBar.high > high) high = subBar.high;
    if (subBar.low < low) low = subBar.low;
    volume += subBar.volume;
    const subTakerBuyVolume = (subBar as Candle & { takerBuyVolume?: number }).takerBuyVolume;
    if (Number.isFinite(subTakerBuyVolume)) {
      takerBuyVolume += subTakerBuyVolume as number;
      hasTakerBuyVolume = true;
    }
  }

  const formingCandle: Candle & { takerBuyVolume?: number } = {
    // The chart bar's own open time — a partial bar still occupies its slot on the axis.
    time: bar.time,
    open: first.open,
    high,
    low,
    close: subBars[upto]!.close,
    volume,
  };
  if (hasTakerBuyVolume) formingCandle.takerBuyVolume = takerBuyVolume;

  return formingCandle;
};

/**
 * Binary search for the last candle at or before `time`. Distinct from the chart's
 * `getLogicalIndexAtTime`, which interpolates into the future region for drawing anchors —
 * a replay cursor must always land on a real bar.
 */
export const findReplayCursorIndex = (candles: Candle[], time: number) => {
  if (candles.length === 0) return -1;
  if (time <= candles[0]!.time) return 0;
  if (time >= candles[candles.length - 1]!.time) return candles.length - 1;

  let low = 0;
  let high = candles.length - 1;
  while (low <= high) {
    const mid = (low + high) >> 1;
    const midTime = candles[mid]!.time;
    if (midTime === time) return mid;
    if (midTime < time) low = mid + 1;
    else high = mid - 1;
  }

  return Math.max(0, high);
};

/**
 * Is a replay currently cutting the displayed series short?
 *
 * Narrower than "replay is open". While a start point is being picked the whole series is
 * shown again — the reference veils the future rather than hiding it, so any bar stays
 * pickable — and an armed replay with no cursor has nothing to cut. In both of those the
 * chart is painting live candles with the transport bar up.
 *
 * `getReplayCandles` deliberately ignores `picking` (see its test), so this is the caller's
 * half of that split. Anything that reasons about the *displayed* series must ask this, not
 * `replay !== null`: the legend's Delayed chip suppresses itself on a truncated tail, and
 * suppressing it on a live one would hide a genuinely dead feed for as long as the trader
 * leaves the picker armed.
 */
export const isReplayTruncating = (replay: ReplayState | null): boolean =>
  replay !== null && replay.cursorTime !== null && !replay.picking;

/**
 * The candle array the chart should render: everything up to the cursor, with the cursor
 * bar replaced by its forming state when a finer update interval is in play.
 *
 * Returns the input array unchanged whenever replay is off or has no start point, so the
 * non-replay path costs one comparison and allocates nothing.
 */
export const getReplayCandles = (
  candles: Candle[],
  replay: ReplayState | null,
  subBars: Candle[] | undefined
): Candle[] => {
  if (!replay || replay.cursorTime === null || candles.length === 0) return candles;

  const cursor = findReplayCursorIndex(candles, replay.cursorTime);
  if (cursor < 0) return candles;
  if (cursor >= candles.length - 1 && !subBars) return candles;

  const visible = candles.slice(0, cursor + 1);
  const bar = visible[cursor];
  if (!bar) return visible;

  visible[cursor] = buildFormingCandle(bar, subBars, replay.subStep);
  return visible;
};

export interface ReplayAdvance {
  cursorTime: number;
  subStep: number;
  /** True when the cursor has reached the newest bar and there is nothing left to reveal. */
  atLiveEdge: boolean;
}

/**
 * One step forward: fill in the next sub-bar, or roll onto the next chart bar once the
 * current one is complete.
 */
export const advanceReplay = (
  candles: Candle[],
  replay: ReplayState,
  subStepCount: number
): ReplayAdvance | null => {
  if (replay.cursorTime === null || candles.length === 0) return null;

  const cursor = findReplayCursorIndex(candles, replay.cursorTime);
  if (cursor < 0) return null;

  if (replay.subStep < subStepCount - 1) {
    return {
      cursorTime: replay.cursorTime,
      subStep: replay.subStep + 1,
      atLiveEdge: false,
    };
  }

  const nextIndex = cursor + 1;
  if (nextIndex > candles.length - 1) {
    return { cursorTime: replay.cursorTime, subStep: replay.subStep, atLiveEdge: true };
  }

  return {
    cursorTime: candles[nextIndex]!.time,
    // A fresh bar starts formed when there is no sub-interval, and empty when there is.
    subStep: 0,
    atLiveEdge: nextIndex >= candles.length - 1 && subStepCount === 1,
  };
};

/**
 * Sub-bar cache key. Scoped per feed so a symbol, interval or session switch cannot serve stale
 * bars; a regular key is unchanged.
 */
export const getReplaySubBarKey = (
  symbol: string,
  timeframe: string,
  updateInterval: string,
  barTime: number,
  tradingHours: TradingHours = 'regular'
) =>
  tradingHours === 'extended'
    ? `${symbol}|${timeframe}|${updateInterval}|${barTime}|extended`
    : `${symbol}|${timeframe}|${updateInterval}|${barTime}`;

export interface SavedReplay {
  symbol: string;
  timeframe: string;
  /** Present only when the replay ran on extended-hours bars. */
  tradingHours?: 'extended';
  cursorTime: number;
  subStep: number;
  speedMs: number;
  updateInterval: string | null;
  savedAt: number;
}

export const REPLAY_STORAGE_KEY = 'procharting.replay:v1';

export const isSavedReplay = (value: unknown): value is SavedReplay => {
  if (typeof value !== 'object' || value === null) return false;
  const candidate = value as Record<string, unknown>;

  return (
    typeof candidate.symbol === 'string' &&
    typeof candidate.timeframe === 'string' &&
    Number.isFinite(candidate.cursorTime) &&
    Number.isFinite(candidate.subStep) &&
    Number.isFinite(candidate.speedMs) &&
    (candidate.updateInterval === null || typeof candidate.updateInterval === 'string')
  );
};
