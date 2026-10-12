/**
 * Donut arcs (design/gallery/components/financials-overview.html, financials-charts.html § donuts):
 * where each arc starts and how long it is, in hundredths of the circle clockwise from 12 o'clock
 * (the circles draw with `pathLength="100"`), the ring sizes, and which arc a pointer is over.
 * Pure, so the specimens are unit-tested.
 */

export type DonutLayout = 'segments' | 'rings';

/**
 * By default a non-zero share is drawn at least this long, so it stays visible (−0.63% draws as
 * 1). The Segment revenue donuts pass 0: TradingView draws their exact shares.
 */
export const MIN_ARC_SHARE = 1;

export interface DonutArc {
  id: string;
  /** Index into the input arcs: a `rings` donut draws arc n on ring n. */
  index: number;
  /** Where the arc starts, in hundredths of the circle clockwise from 12 o'clock. */
  start: number;
  length: number;
}

/**
 * `segments` lays the arcs end to end from 12 o'clock (Ownership: 94.85 then 5.15 from 94.85);
 * `rings` starts every arc at 12 o'clock on its own ring (Valuation summary). A negative share
 * runs counter-clockwise, ending at 12 o'clock (net income −0.63% → 99 … 100). Shares are
 * percents, clamped to `minArcShare` … 100; null and zero shares draw nothing.
 */
export const layoutDonutArcs = (
  arcs: readonly { id: string; share: number | null }[],
  layout: DonutLayout,
  minArcShare: number = MIN_ARC_SHARE,
): DonutArc[] => {
  const placed: DonutArc[] = [];
  let cursor = 0;
  for (const [index, { id, share }] of arcs.entries()) {
    if (share === null || !Number.isFinite(share) || share === 0) continue;
    const length = Math.min(Math.max(Math.abs(share), minArcShare), 100);
    if (share < 0) {
      placed.push({ id, index, start: 100 - length, length });
      continue;
    }
    const start = layout === 'segments' ? cursor : 0;
    const fitted = layout === 'segments' ? Math.min(length, 100 - start) : length;
    if (fitted <= 0) continue;
    placed.push({ id, index, start, length: fitted });
    if (layout === 'segments') cursor = start + fitted;
  }
  return placed;
};

export interface DonutRing {
  radius: number;
  width: number;
}

export interface DonutGeometry {
  center: number;
  track: DonutRing;
  /** One ring for `segments`; outer then inner for `rings`. */
  rings: DonutRing[];
}

/**
 * Ownership: r 68, 24 wide in 160. Dividend payout: r 51, 18 wide in 120. Valuation summary: a
 * 32-wide track at r 64 holding two 16-wide rings, r 72 and r 56 (a 120 one scales by 0.75).
 */
export const resolveDonutGeometry = (layout: DonutLayout, size: 160 | 120): DonutGeometry => {
  const center = size / 2;
  if (layout === 'segments') {
    const ring = size === 160 ? { radius: 68, width: 24 } : { radius: 51, width: 18 };
    return { center, track: ring, rings: [ring] };
  }
  const scale = size / 160;
  return {
    center,
    track: { radius: 64 * scale, width: 32 * scale },
    rings: [
      { radius: 72 * scale, width: 16 * scale },
      { radius: 56 * scale, width: 16 * scale },
    ],
  };
};

/** The pointer's angle as hundredths of the circle clockwise from 12 o'clock (dy grows down). */
export const readPointerShare = (dx: number, dy: number): number =>
  ((Math.atan2(dx, -dy) / (2 * Math.PI)) * 100 + 100) % 100;

export type DonutHit = { kind: 'arc'; arc: DonutArc } | { kind: 'track' };

const isOnRing = (ring: DonutRing, distance: number) =>
  Math.abs(distance - ring.radius) <= ring.width / 2;

const isOnArc = (arc: DonutArc, share: number) =>
  share >= arc.start && share < arc.start + arc.length;

/**
 * What the pointer at (dx, dy) from the centre is over: an arc, the track (a `rings` donut's
 * market-cap track, when it has a tooltip), or nothing (the centre, outside, a segment gap).
 */
export const findDonutHit = (
  geometry: DonutGeometry,
  layout: DonutLayout,
  arcs: readonly DonutArc[],
  dx: number,
  dy: number,
  hasTrackHit: boolean,
): DonutHit | null => {
  const distance = Math.hypot(dx, dy);
  const share = readPointerShare(dx, dy);
  if (layout === 'segments') {
    if (!isOnRing(geometry.track, distance)) return null;
    const arc = arcs.find((candidate) => isOnArc(candidate, share));
    return arc ? { kind: 'arc', arc } : null;
  }
  const ringIndex = geometry.rings.findIndex((ring) => isOnRing(ring, distance));
  const arc = arcs.find((candidate) => candidate.index === ringIndex && isOnArc(candidate, share));
  if (arc) return { kind: 'arc', arc };
  return hasTrackHit && isOnRing(geometry.track, distance) ? { kind: 'track' } : null;
};
