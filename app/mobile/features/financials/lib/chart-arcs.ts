/**
 * Donut and sunburst arcs as SVG paths. The web draws them as dashed circles with
 * `pathLength=100`, which react-native-svg passes only to the web (R4 of the wave 6 plan), so the
 * native charts draw each arc as its own path. Pure.
 */
import { roundCoordinate } from './financials-view-models.ts';

/** A share of 100 or more (to the last thousandth) is the whole circle. */
const FULL_CIRCLE_SHARE = 99.999;

/** The point at `share` percent of a turn, clockwise from 12 o'clock. */
const readArcPoint = (
  cx: number,
  cy: number,
  radius: number,
  share: number,
): { x: number; y: number } => {
  const angle = (share / 100) * 2 * Math.PI;
  return {
    x: roundCoordinate(cx + radius * Math.sin(angle)),
    y: roundCoordinate(cy - radius * Math.cos(angle)),
  };
};

/**
 * An arc of `lengthShare` percent of the circle from `startShare` percent, clockwise from 12
 * o'clock: `M start A r r 0 large 1 end`, the large-arc flag on past half a turn. A whole circle
 * (99.999 or more) is two half arcs, since one arc cannot end where it starts. An empty or
 * negative length draws nothing ('').
 */
export const buildArcPath = (
  cx: number,
  cy: number,
  radius: number,
  startShare: number,
  lengthShare: number,
): string => {
  if (!(lengthShare > 0) || !(radius > 0)) return '';
  const start = readArcPoint(cx, cy, radius, startShare);
  const r = roundCoordinate(radius);
  const end = readArcPoint(cx, cy, radius, startShare + lengthShare);
  // A turn so near whole that its rounded ends meet draws as a circle: an arc with equal ends
  // draws nothing.
  const isWholeTurn =
    lengthShare >= FULL_CIRCLE_SHARE || (lengthShare > 50 && end.x === start.x && end.y === start.y);
  if (isWholeTurn) {
    const half = readArcPoint(cx, cy, radius, startShare + 50);
    return `M${start.x} ${start.y}A${r} ${r} 0 0 1 ${half.x} ${half.y}A${r} ${r} 0 0 1 ${start.x} ${start.y}`;
  }
  const largeArc = lengthShare > 50 ? 1 : 0;
  return `M${start.x} ${start.y}A${r} ${r} 0 ${largeArc} 1 ${end.x} ${end.y}`;
};
