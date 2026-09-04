import type { Candle } from '@/features/chart/types/market';
import type { ChartDrawingAnchor } from '@/features/chart/types/drawings';

/**
 * Projects a drawing anchor between the logical-index axis the chart draws on and the
 * wall-clock time it was stored at. The two directions must stay exact inverses:
 * dragging and duplicating round-trip index -> time -> index.
 */
// Closed sessions never become slots on the logical-index axis, so a bar advances far more
// wall clock than its nominal interval: a US equity 1D bar really steps ~34.8h and a 4H bar
// ~17.2h, not 24h/4h. Extrapolating past either end of the loaded range at the nominal rate
// stretches the projection by a different factor on every timeframe (x1.45 on 1D against
// x4.29 on 4H), which drags a drawing's future anchor off the levels it was drawn on. Measure
// the rate off the bars instead; a continuous market returns exactly intervalMs, so crypto is
// unaffected. Sampled over a trailing window so an old halt or listing change cannot skew the
// current rate. Inside the loaded range both helpers interpolate real bar times and need none
// of this.
const EFFECTIVE_BAR_SPACING_SAMPLE = 200;
const getEffectiveBarSpacingMs = (candles: Candle[], intervalMs: number) => {
  const sampleCount = Math.min(candles.length - 1, EFFECTIVE_BAR_SPACING_SAMPLE);
  if (sampleCount <= 0) return intervalMs;

  const span = candles[candles.length - 1]!.time - candles[candles.length - 1 - sampleCount]!.time;
  return span > 0 ? span / sampleCount : intervalMs;
};
export const getTimeAtVirtualIndex = (index: number, candles: Candle[], intervalMs: number) => {
  if (candles.length === 0) return 0;

  // Must match getLogicalIndexAtTime's spacing exactly: drags and duplicates round-trip
  // index -> time -> index through attachAnchorTime, so the two have to stay inverses.
  const spacingMs = getEffectiveBarSpacingMs(candles, intervalMs);

  if (index < 0) {
    return candles[0].time + index * spacingMs;
  }

  const wholeIndex = Math.floor(index);
  const fraction = index - wholeIndex;

  if (wholeIndex < candles.length) {
    const currentTime = candles[wholeIndex].time;
    // On the last bar there is no next one, so this is the boundary into the future region —
    // it has to use the same spacing as the branch below or the two disagree across index+1.
    const nextTime = candles[wholeIndex + 1]?.time ?? currentTime + spacingMs;

    return currentTime + (nextTime - currentTime) * fraction;
  }

  return candles[candles.length - 1].time + (index - candles.length + 1) * spacingMs;
};
const getLogicalIndexAtTime = (timestamp: number, candles: Candle[], intervalMs: number) => {
  if (candles.length === 0 || !Number.isFinite(timestamp)) return 0;

  const firstCandle = candles[0]!;
  const lastIndex = candles.length - 1;
  const lastCandle = candles[lastIndex]!;
  const spacingMs = getEffectiveBarSpacingMs(candles, intervalMs);

  if (timestamp <= firstCandle.time) {
    return (timestamp - firstCandle.time) / Math.max(1, spacingMs);
  }

  if (timestamp >= lastCandle.time) {
    return lastIndex + (timestamp - lastCandle.time) / Math.max(1, spacingMs);
  }

  let low = 0;
  let high = lastIndex;
  while (low <= high) {
    const mid = Math.floor((low + high) / 2);
    const midTime = candles[mid]!.time;
    if (midTime === timestamp) return mid;
    if (midTime < timestamp) low = mid + 1;
    else high = mid - 1;
  }

  const beforeIndex = Math.max(0, high);
  const afterIndex = Math.min(lastIndex, low);
  const before = candles[beforeIndex]!;
  const after = candles[afterIndex]!;
  const span = Math.max(1, after.time - before.time);

  return beforeIndex + (timestamp - before.time) / span;
};
export const getDrawingAnchorTime = (anchor: ChartDrawingAnchor, candles: Candle[], intervalMs: number) =>
  Number.isFinite(anchor.time)
    ? anchor.time!
    : getTimeAtVirtualIndex(anchor.logicalIndex, candles, intervalMs);
export const getDrawingAnchorLogicalIndex = (anchor: ChartDrawingAnchor, candles: Candle[], intervalMs: number) =>
  Number.isFinite(anchor.time)
    ? getLogicalIndexAtTime(anchor.time!, candles, intervalMs)
    : anchor.logicalIndex;
