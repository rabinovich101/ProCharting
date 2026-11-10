/**
 * The earnings marker's geometry (design/DESIGN.md § Chart earnings markers), in a 28-unit icon
 * box: the chart paints it at 24px (`lib/painters/earnings.ts`) and the card's title draws it at
 * 28px (`components/earnings-card.tsx`), from the same path data. TradingView's three shapes: a
 * house pointing up for a beat, pointing down for a miss, and a rounded square for a report with
 * no estimate or one still to come.
 */

export type EarningsMarkerShape = 'up' | 'down' | 'square';

export const EARNINGS_ICON_UNITS = 28;

/** The outline, drawn inside the silhouette. */
export const EARNINGS_RING_WIDTH = 1.5;

const CORNER_RADIUS = 2;

/** Each silhouette's corners, clockwise on screen; every corner is rounded by `CORNER_RADIUS`. */
const SILHOUETTE_CORNERS: Record<EarningsMarkerShape, ReadonlyArray<readonly [number, number]>> = {
  up: [
    [3, 26],
    [3, 8.68],
    [14, 1.63],
    [25, 8.68],
    [25, 26],
  ],
  down: [
    [3, 2],
    [25, 2],
    [25, 19.32],
    [14, 26.37],
    [3, 19.32],
  ],
  square: [
    [3, 3],
    [25, 3],
    [25, 25],
    [3, 25],
  ],
};

/** Where the "E" starts, so it sits in the shape's rectangular body. */
const GLYPH_TOP: Record<EarningsMarkerShape, number> = { up: 10, down: 7, square: 9 };

/** `[x, y, width, height]` in icon units. */
export type IconRect = readonly [number, number, number, number];

/**
 * The cut in a square's left side behind the projected-date waves, and the waves' centre lines.
 * A wave is stroked at `EARNINGS_WAVE_WIDTH`.
 */
export const EARNINGS_WAVE_GAP: IconRect = [2.25, 10.2, 2.5, 6.6];
export const EARNINGS_WAVE_PATHS = [
  'M1 12.68C2.55 10.85 4.7 13.85 6.4 12.9C7.05 12.55 7.45 12.2 7.9 11.8',
  'M1 15.93C2.55 14.1 4.7 17.1 6.4 16.15C7.05 15.8 7.45 15.45 7.9 15.05',
] as const;
export const EARNINGS_WAVE_WIDTH = 1.6;

type IconPoint = readonly [number, number];

const formatUnit = (value: number) => String(Math.round(value * 100) / 100);

const toUnitVector = (dx: number, dy: number): IconPoint => {
  const length = Math.hypot(dx, dy);
  return [dx / length, dy / length];
};

/**
 * SVG path data of a convex polygon whose corners are rounded with circular arcs of `radius`:
 * each corner is cut where the arc meets its two sides, `radius / tan(angle / 2)` from the corner.
 */
const toRoundedPolygonPath = (corners: readonly IconPoint[], radius: number): string => {
  const count = corners.length;
  const cuts = corners.map(([x, y], index) => {
    const [previousX, previousY] = corners[(index - 1 + count) % count] ?? [x, y];
    const [nextX, nextY] = corners[(index + 1) % count] ?? [x, y];
    const [toPreviousX, toPreviousY] = toUnitVector(previousX - x, previousY - y);
    const [toNextX, toNextY] = toUnitVector(nextX - x, nextY - y);
    const angle = Math.acos(toPreviousX * toNextX + toPreviousY * toNextY);
    const offset = radius / Math.tan(angle / 2);
    return {
      start: [x + toPreviousX * offset, y + toPreviousY * offset] as const,
      end: [x + toNextX * offset, y + toNextY * offset] as const,
    };
  });
  const point = ([x, y]: IconPoint) => `${formatUnit(x)} ${formatUnit(y)}`;
  const [first, ...rest] = cuts;
  if (!first) return '';
  let path = `M${point(first.end)}`;
  for (const cut of [...rest, first]) {
    path += `L${point(cut.start)}A${radius} ${radius} 0 0 1 ${point(cut.end)}`;
  }
  return `${path}Z`;
};

const SILHOUETTE_PATHS: Record<EarningsMarkerShape, string> = {
  up: toRoundedPolygonPath(SILHOUETTE_CORNERS.up, CORNER_RADIUS),
  down: toRoundedPolygonPath(SILHOUETTE_CORNERS.down, CORNER_RADIUS),
  square: toRoundedPolygonPath(SILHOUETTE_CORNERS.square, CORNER_RADIUS),
};

/** The shape's outer edge as SVG path data in icon units: filled, clipped to, and outlined. */
export const getEarningsSilhouettePath = (shape: EarningsMarkerShape): string =>
  SILHOUETTE_PATHS[shape];

/** The "E": a 1.7-unit stem with three bars, 6.5 × 11 units. */
export const getEarningsGlyphRects = (shape: EarningsMarkerShape): readonly IconRect[] => {
  const top = GLYPH_TOP[shape];
  return [
    [11, top, 1.7, 11],
    [12.7, top, 4.8, 1.7],
    [12.7, top + 4.65, 3.8, 1.7],
    [12.7, top + 9.3, 4.8, 1.7],
  ];
};
