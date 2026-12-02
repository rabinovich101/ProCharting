import type { ChartCanvasArea, Palette } from '@/features/chart/types/rendering';

export interface CandleScenarioBandPaintEnv {
  ctx: CanvasRenderingContext2D;
  palette: Palette;
  chartArea: ChartCanvasArea;
  dpr: number;
  candleSpacing: number;
  xForIndex: (index: number) => number;
  /** Index of the frozen bar. */
  startIndex: number;
  /** Index of the last added bar, or of the frozen bar when none was added. */
  endIndex: number;
}

/** DESIGN.md § What-if candles: `candle-scenario-band` opacity and `candle-scenario-edge` dash. */
const BAND_OPACITY = 0.07;
const EDGE_DASH = [4, 4];

/**
 * The what-if band: one wash behind the frozen bar and the bars added after it, the full height
 * of the plot, with a dashed edge where the real bars end. Edges sit halfway between bars and
 * snap to device pixels, as the session bands do. The caller clips to the plot. Returns whether
 * any of the band is in view.
 */
export const drawCandleScenarioBand = ({
  ctx,
  palette,
  chartArea,
  dpr,
  candleSpacing,
  xForIndex,
  startIndex,
  endIndex,
}: CandleScenarioBandPaintEnv): boolean => {
  const snap = (x: number) => Math.round(x * dpr) / dpr;
  const plotRight = chartArea.left + chartArea.width;
  const edgeX = snap(xForIndex(startIndex) - candleSpacing / 2);
  const left = Math.max(chartArea.left, edgeX);
  const right = Math.min(plotRight, snap(xForIndex(endIndex) + candleSpacing / 2));
  if (right <= left) return false;

  ctx.save();
  ctx.globalAlpha = BAND_OPACITY;
  ctx.fillStyle = palette.text;
  ctx.fillRect(left, chartArea.top, right - left, chartArea.height);
  ctx.restore();

  if (edgeX >= chartArea.left) {
    ctx.save();
    // The replay marks' accent: the strong grid line at full strength.
    ctx.strokeStyle = palette.gridStrong.replace(/[\d.]+\)$/, '1)');
    ctx.lineWidth = 1;
    ctx.setLineDash(EDGE_DASH);
    ctx.beginPath();
    ctx.moveTo(Math.round(edgeX) + 0.5, chartArea.top);
    ctx.lineTo(Math.round(edgeX) + 0.5, chartArea.top + chartArea.height);
    ctx.stroke();
    ctx.restore();
  }
  return true;
};
