/**
 * The hovered-line value probe: a dot on the line inside the hovered candle's column, and a
 * chip naming the value the line carries there.
 *
 * Floating chrome inside the plot, so it rounds and lifts, and it borrows the surface's own
 * palette rather than naming colours of its own — the ring is the plot background, the panel
 * is that background at chip opacity, the hairline is the line's colour.
 */
import { getCanvasFont, getUiFontStack } from '@/features/chart/lib/canvas-text';
import { hexToRgba } from '@/features/chart/lib/color';
import { clamp } from '@/features/chart/lib/math';
import { getDigitCentreOffset } from '@/features/chart/lib/painters/axis-badge';
import { PRICE_SCALE_FONT_WEIGHT } from '@/features/chart/lib/price-axis';
import type { LineProbeHit } from '@/features/chart/lib/line-probe';
import type { ChartCanvasArea, Palette } from '@/features/chart/types/rendering';

export const LINE_PROBE_DOT_RADIUS = 3.5;
export const LINE_PROBE_RING_WIDTH = 2;
const LABEL_FONT_SIZE = 11;
const LABEL_HEIGHT = 18;
const LABEL_RADIUS = 4;
const LABEL_PADDING_X = 6;
/** Clear of the dot and its ring, so the chip never sits on the value it labels. */
const LABEL_GAP = 9;
const LABEL_MAX_WIDTH = 140;
const EDGE_INSET = 4;

export interface LineProbePaintEnv {
  ctx: CanvasRenderingContext2D;
  probe: LineProbeHit;
  /** The value at the probe, already formatted by the surface's own scale. */
  label: string;
  chartArea: ChartCanvasArea;
  palette: Palette;
}

export const drawLineProbe = ({ ctx, probe, label, chartArea, palette }: LineProbePaintEnv) => {
  const right = chartArea.left + chartArea.width;
  const bottom = chartArea.top + chartArea.height;
  if (probe.x < chartArea.left || probe.x > right || probe.y < chartArea.top || probe.y > bottom) return;

  ctx.save();
  ctx.font = getCanvasFont(LABEL_FONT_SIZE, getUiFontStack(), PRICE_SCALE_FONT_WEIGHT);
  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';

  const labelWidth = Math.min(LABEL_MAX_WIDTH, ctx.measureText(label).width + LABEL_PADDING_X * 2);
  // Right of the dot by default; it flips rather than being clamped into the dot, which would
  // hide the line under its own chip near the axis.
  const fitsRight = probe.x + LABEL_GAP + labelWidth <= right - EDGE_INSET;
  const labelX = fitsRight
    ? Math.min(probe.x + LABEL_GAP, right - EDGE_INSET - labelWidth)
    : Math.max(chartArea.left + EDGE_INSET, probe.x - LABEL_GAP - labelWidth);
  const labelTop = clamp(probe.y - LABEL_HEIGHT / 2, chartArea.top + EDGE_INSET, bottom - EDGE_INSET - LABEL_HEIGHT);

  ctx.beginPath();
  if (typeof ctx.roundRect === 'function') {
    ctx.roundRect(labelX, labelTop, labelWidth, LABEL_HEIGHT, LABEL_RADIUS);
  } else {
    ctx.rect(labelX, labelTop, labelWidth, LABEL_HEIGHT);
  }
  ctx.shadowColor = hexToRgba(palette.canvasBottom, 0.55);
  ctx.shadowBlur = 6;
  ctx.shadowOffsetY = 1;
  ctx.fillStyle = hexToRgba(palette.canvasBottom, 0.92);
  ctx.fill();

  ctx.shadowColor = 'transparent';
  ctx.shadowBlur = 0;
  ctx.shadowOffsetY = 0;
  ctx.lineWidth = 1;
  ctx.strokeStyle = hexToRgba(probe.color, 0.72);
  ctx.stroke();

  ctx.fillStyle = palette.textBright;
  ctx.fillText(label, labelX + LABEL_PADDING_X, labelTop + LABEL_HEIGHT / 2 + getDigitCentreOffset(ctx));

  // The dot last: it is the thing being pointed at, and the ring reads only over a background
  // the chip has already finished painting.
  ctx.beginPath();
  ctx.arc(probe.x, probe.y, LINE_PROBE_DOT_RADIUS, 0, Math.PI * 2);
  ctx.fillStyle = probe.color;
  ctx.fill();
  ctx.lineWidth = LINE_PROBE_RING_WIDTH;
  ctx.strokeStyle = palette.canvasBottom;
  ctx.stroke();

  ctx.restore();
};
