import type { ChartEarningsTone } from '@/features/chart/lib/chart-earnings';
import {
  EARNINGS_ICON_UNITS,
  EARNINGS_RING_WIDTH,
  EARNINGS_WAVE_GAP,
  EARNINGS_WAVE_PATHS,
  EARNINGS_WAVE_WIDTH,
  getEarningsGlyphRects,
  getEarningsSilhouettePath,
  type EarningsMarkerShape,
} from '@/features/chart/lib/earnings-marker-shape';
import type { ChartCanvasArea, Palette, ThemeName } from '@/features/chart/types/rendering';

/** The marker's box, and its bottom's distance above the plot's bottom edge (TradingView's). */
export const EARNINGS_MARKER_SIZE = 24;
export const EARNINGS_MARKER_BOTTOM_INSET = 2;

/**
 * The marker colours a palette does not carry. Mirrors design/tokens.css: `--chart-earnings-upcoming`
 * and, for a quarter without an estimate, `--fin-ink-muted` per theme (tests/design-token-parity).
 * A beat and a miss paint the palette's own bull and bear.
 */
export const EARNINGS_MARKER_COLORS = {
  upcoming: '#e040fb',
  neutral: { dark: '#8c8c8c', light: '#707070' },
} as const;

export interface EarningsMarkerPaint {
  key: string;
  /** The bar's centre on the canvas. */
  x: number;
  shape: EarningsMarkerShape;
  tone: ChartEarningsTone;
  isDateProjected: boolean;
  isSelected: boolean;
}

export interface EarningsMarkerHitBox {
  key: string;
  tone: ChartEarningsTone;
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export interface EarningsMarkersPaintEnv {
  ctx: CanvasRenderingContext2D;
  markers: readonly EarningsMarkerPaint[];
  chartArea: ChartCanvasArea;
  palette: Palette;
  theme: ThemeName;
  dpr: number;
}

const toneColor = (tone: ChartEarningsTone, palette: Palette, theme: ThemeName) =>
  tone === 'beat'
    ? palette.green
    : tone === 'miss'
      ? palette.red
      : tone === 'upcoming'
        ? EARNINGS_MARKER_COLORS.upcoming
        : EARNINGS_MARKER_COLORS.neutral[theme];

// Built on first paint: Path2D does not exist where the module is imported for its constants.
let silhouettes: Record<EarningsMarkerShape, Path2D> | null = null;
let waves: Path2D[] | null = null;

const readSilhouette = (shape: EarningsMarkerShape) => {
  silhouettes ??= {
    up: new Path2D(getEarningsSilhouettePath('up')),
    down: new Path2D(getEarningsSilhouettePath('down')),
    square: new Path2D(getEarningsSilhouettePath('square')),
  };
  return silhouettes[shape];
};

/**
 * One marker in icon units (design/DESIGN.md § Chart earnings markers): the plot colour inside a
 * 1px halo of it, then the ring and "E" in the marker colour; selected, the shape fills with the
 * colour and the "E" takes the plot colour. A projected date's waves cut the square's left side.
 */
const paintMarker = (
  ctx: CanvasRenderingContext2D,
  marker: EarningsMarkerPaint,
  color: string,
  plot: string,
  pixelUnits: number,
) => {
  const silhouette = readSilhouette(marker.shape);
  const body = marker.isSelected ? color : plot;
  const ink = marker.isSelected ? plot : color;
  const haloWidth = 2 * pixelUnits;

  ctx.fillStyle = plot;
  ctx.strokeStyle = plot;
  ctx.lineWidth = haloWidth;
  ctx.fill(silhouette);
  ctx.stroke(silhouette);
  if (marker.isSelected) {
    ctx.fillStyle = color;
    ctx.fill(silhouette);
  } else {
    // A stroke twice the ring's width, clipped to the shape, leaves the ring inside it.
    ctx.save();
    ctx.clip(silhouette);
    ctx.lineWidth = EARNINGS_RING_WIDTH * 2;
    ctx.strokeStyle = color;
    ctx.stroke(silhouette);
    ctx.restore();
  }

  ctx.fillStyle = ink;
  for (const [x, y, width, height] of getEarningsGlyphRects(marker.shape)) {
    ctx.fillRect(x, y, width, height);
  }

  if (!marker.isDateProjected) return;
  waves ??= EARNINGS_WAVE_PATHS.map((path) => new Path2D(path));
  ctx.fillStyle = body;
  ctx.fillRect(...EARNINGS_WAVE_GAP);
  ctx.strokeStyle = body;
  ctx.lineWidth = EARNINGS_WAVE_WIDTH + haloWidth;
  for (const wave of waves) ctx.stroke(wave);
  ctx.strokeStyle = ink;
  ctx.lineWidth = EARNINGS_WAVE_WIDTH;
  for (const wave of waves) ctx.stroke(wave);
};

/**
 * TradingView's earnings markers along the bottom of the price pane, in the order given (later
 * ones on top), clipped to the plot. Returns each painted marker's box for the pointer handlers,
 * topmost last.
 */
export const drawEarningsMarkers = ({
  ctx,
  markers,
  chartArea,
  palette,
  theme,
  dpr,
}: EarningsMarkersPaintEnv): EarningsMarkerHitBox[] => {
  if (markers.length === 0) return [];
  const scale = EARNINGS_MARKER_SIZE / EARNINGS_ICON_UNITS;
  const plotRight = chartArea.left + chartArea.width;
  const top =
    chartArea.top + chartArea.height - EARNINGS_MARKER_BOTTOM_INSET - EARNINGS_MARKER_SIZE;
  const hitBoxes: EarningsMarkerHitBox[] = [];

  ctx.save();
  ctx.beginPath();
  ctx.rect(chartArea.left, chartArea.top, chartArea.width, chartArea.height);
  ctx.clip();
  for (const marker of markers) {
    // Whole device pixels, so the ring's straight sides stay sharp.
    const left = Math.round((marker.x - EARNINGS_MARKER_SIZE / 2) * dpr) / dpr;
    const right = left + EARNINGS_MARKER_SIZE;
    if (right <= chartArea.left || left >= plotRight) continue;
    ctx.save();
    ctx.translate(left, top);
    ctx.scale(scale, scale);
    paintMarker(
      ctx,
      marker,
      toneColor(marker.tone, palette, theme),
      palette.canvasBottom,
      1 / scale,
    );
    ctx.restore();
    hitBoxes.push({
      key: marker.key,
      tone: marker.tone,
      left,
      top,
      right,
      bottom: top + EARNINGS_MARKER_SIZE,
    });
  }
  ctx.restore();
  return hitBoxes;
};

/** The topmost painted marker under a point, or `null`. */
export const findEarningsMarkerHit = (
  hitBoxes: readonly EarningsMarkerHitBox[] | undefined,
  x: number,
  y: number,
): EarningsMarkerHitBox | null => {
  if (!hitBoxes) return null;
  return (
    hitBoxes.findLast((box) => x >= box.left && x < box.right && y >= box.top && y < box.bottom) ??
    null
  );
};
