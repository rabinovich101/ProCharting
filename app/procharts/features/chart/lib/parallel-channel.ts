import type { ChartDrawingAnchor } from '@/features/chart/types/drawings';
import type { DrawingDragMode } from '@/features/chart/types/rendering';

/**
 * TradingView's parallel channel in anchor space. The channel is three stored anchors: the base
 * line p1 -> p2 and a third point p3 that sets the width. The width is a vertical offset, so both
 * rails end at the same two times and the ends are vertical (a parallelogram, not a strip cut
 * perpendicular to the rails). TradingView stores p3 at p1's time; the other rail end and both
 * rail midpoints are derived.
 *
 * Everything here works in price-scale space (price, log, percent) through `ChannelScale`: the
 * rails are straight on screen, so they are straight in scale space and interpolate linearly
 * there, while price space would bend them on a log scale.
 */
export interface ChannelScale {
  toScale: (price: number) => number;
  fromScale: (value: number) => number;
}

const LINEAR_SCALE: ChannelScale = { toScale: (price) => price, fromScale: (value) => value };
// A log scale has no value for a price at or below zero; fall back to price space rather than
// write NaN into an anchor, as `translatePriceByScaleDelta` does for a body drag.
const getUsableScale = (anchors: ChartDrawingAnchor[], scale: ChannelScale) =>
  anchors.every((anchor) => Number.isFinite(scale.toScale(anchor.price))) ? scale : LINEAR_SCALE;

const baseScaleAt = (
  first: ChartDrawingAnchor,
  second: ChartDrawingAnchor,
  logicalIndex: number,
  scale: ChannelScale
) => {
  const firstValue = scale.toScale(first.price);
  const span = second.logicalIndex - first.logicalIndex;
  if (Math.abs(span) < 1e-9) return firstValue;
  const secondValue = scale.toScale(second.price);
  return firstValue + ((secondValue - firstValue) * (logicalIndex - first.logicalIndex)) / span;
};

const shiftAnchor = (
  anchor: ChartDrawingAnchor,
  logicalIndex: number,
  offset: number,
  scale: ChannelScale
): ChartDrawingAnchor => ({
  logicalIndex,
  price: scale.fromScale(scale.toScale(anchor.price) + offset),
});

/**
 * Moves p3 to p1's time, keeping the rail it defines. A p3 placed anywhere along the rail (a
 * click, or a channel saved before p3 was normalised) describes the same channel.
 */
export const normalizeParallelChannelAnchors = (
  anchors: ChartDrawingAnchor[],
  scale: ChannelScale
): ChartDrawingAnchor[] => {
  const [first, second, third] = anchors;
  if (!first || !second || !third) return anchors;

  const usableScale = getUsableScale(anchors, scale);
  const offset = usableScale.toScale(third.price) - baseScaleAt(first, second, third.logicalIndex, usableScale);
  return [first, second, shiftAnchor(first, first.logicalIndex, offset, usableScale)];
};

/**
 * Applies a handle drag to normalised start anchors, with `pointer` as the anchor under the
 * pointer. TradingView's rules, confirmed frame by frame in its recording:
 * - p1 or p2 moves that end of the base line; the other rail's end at that time follows at the
 *   same offset, so a corner drag never changes the width.
 * - The offset rail's corners move the matching base end the same way.
 * - A rail midpoint moves only that rail, vertically, so it passes through the pointer.
 */
export const dragParallelChannelHandle = (
  startAnchors: ChartDrawingAnchor[],
  target: DrawingDragMode,
  pointer: ChartDrawingAnchor,
  channelScale: ChannelScale
): ChartDrawingAnchor[] => {
  const scale = getUsableScale([...startAnchors, pointer], channelScale);
  const [first, second, third] = normalizeParallelChannelAnchors(startAnchors, scale);
  if (!first || !second || !third) return startAnchors;

  const offset = scale.toScale(third.price) - scale.toScale(first.price);
  switch (target) {
    case 'start': {
      const nextFirst = { logicalIndex: pointer.logicalIndex, price: pointer.price };
      return [nextFirst, second, shiftAnchor(nextFirst, nextFirst.logicalIndex, offset, scale)];
    }
    case 'end':
      return [first, { logicalIndex: pointer.logicalIndex, price: pointer.price }, third];
    case 'third': {
      const nextThird = { logicalIndex: pointer.logicalIndex, price: pointer.price };
      return [shiftAnchor(nextThird, nextThird.logicalIndex, -offset, scale), second, nextThird];
    }
    case 'channel-upper-end':
      return [first, shiftAnchor(pointer, pointer.logicalIndex, -offset, scale), third];
    case 'channel-upper-mid': {
      const nextOffset = scale.toScale(pointer.price) - baseScaleAt(first, second, pointer.logicalIndex, scale);
      return [first, second, shiftAnchor(first, first.logicalIndex, nextOffset, scale)];
    }
    case 'channel-base-mid': {
      const delta = scale.toScale(pointer.price) - baseScaleAt(first, second, pointer.logicalIndex, scale);
      return [
        shiftAnchor(first, first.logicalIndex, delta, scale),
        shiftAnchor(second, second.logicalIndex, delta, scale),
        third,
      ];
    }
    default:
      return [first, second, third];
  }
};
