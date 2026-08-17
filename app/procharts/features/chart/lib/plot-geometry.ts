import type { ChartCanvasArea } from '@/features/chart/types/rendering';

const PLOT_EDGE_STROKE_GUARD = 6;

const alignPlotAreaToDevicePixels = (area: ChartCanvasArea, dpr: number): ChartCanvasArea => {
  const left = Math.ceil(area.left * dpr) / dpr;
  const top = Math.ceil(area.top * dpr) / dpr;
  const right = Math.floor((area.left + area.width) * dpr) / dpr;
  const bottom = Math.floor((area.top + area.height) * dpr) / dpr;

  return {
    left,
    top,
    width: Math.max(0, right - left),
    height: Math.max(0, bottom - top),
  };
};

export const clipToPlotArea = (ctx: CanvasRenderingContext2D, area: ChartCanvasArea, dpr: number) => {
  const alignedArea = alignPlotAreaToDevicePixels(area, dpr);

  ctx.beginPath();
  ctx.rect(alignedArea.left, alignedArea.top, alignedArea.width, alignedArea.height);
  ctx.clip();

  return alignedArea;
};

export const isVerticalPlotStrokeVisible = (x: number, area: ChartCanvasArea, dpr: number) => {
  const edgeGuard = Math.max(PLOT_EDGE_STROKE_GUARD, 1 / dpr);
  return x > area.left + edgeGuard && x < area.left + area.width - edgeGuard;
};
