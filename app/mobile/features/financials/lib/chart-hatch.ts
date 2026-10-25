/**
 * The Financials hatches as stroked lines, since react-native-svg draws no CSS gradient: the
 * forecast zone's `repeating-linear-gradient(-45deg, transparent 0 6px, fill 6px 7px)`
 * (app/procharts/app/globals.css `.fin-forecast`) and the waterfall's 12px `rotate(45)` pattern
 * (`W/components/charts/waterfall-chart.tsx`). Both are "/" lines, `x + y = c`, 1px wide; the
 * caller strokes them at 1 inside a `ClipPath` of the rect. Pure.
 */

export interface HatchRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface DiagonalStripeOptions {
  /** Distance between two lines, measured across them (7 forecast, 12 waterfall). */
  period: number;
  /** A line's centre sits `phase` past every whole period from the origin, across the lines. */
  phase: number;
  /** Where the period count starts, in the rect's coordinates. */
  origin: { x: number; y: number };
}

export interface DiagonalStripe {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

/**
 * The "/" lines `x + y = origin.x + origin.y + √2 (period k + phase)` that touch the rect, each
 * running 1 past the rect on both ends so a 1px stroke clipped to the rect fills its corners.
 * - Forecast zone: the CSS gradient starts at the zone's bottom-right corner and paints the 1px
 *   stripe 6 … 7 of every 7, so period 7, phase 0.5, origin the bottom-right corner.
 * - Waterfall: the pattern's line at x 0.5 of every 12, rotated 45° in the chart's user space, so
 *   period 12, phase 0.5, origin 0, 0.
 */
export const listDiagonalStripes = (
  rect: HatchRect,
  { period, phase, origin }: DiagonalStripeOptions,
): DiagonalStripe[] => {
  if (!(period > 0) || !(rect.width > 0) || !(rect.height > 0)) return [];
  const left = rect.x - 1;
  const top = rect.y - 1;
  const right = rect.x + rect.width + 1;
  const bottom = rect.y + rect.height + 1;
  const spacing = Math.SQRT2 * period;
  const base = origin.x + origin.y + Math.SQRT2 * phase;
  const firstIndex = Math.ceil((left + top - base) / spacing);
  const lastIndex = Math.floor((right + bottom - base) / spacing);
  const stripes: DiagonalStripe[] = [];
  for (let index = firstIndex; index <= lastIndex; index += 1) {
    const sum = base + index * spacing;
    // Along x + y = sum, inside the widened rect: x from the bottom edge (or the left edge) up to
    // the top edge (or the right edge).
    const x1 = Math.max(left, sum - bottom);
    const x2 = Math.min(right, sum - top);
    if (x2 <= x1) continue;
    stripes.push({ x1, y1: sum - x1, x2, y2: sum - x2 });
  }
  return stripes;
};
