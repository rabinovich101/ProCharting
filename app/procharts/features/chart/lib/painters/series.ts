import { hexToRgba } from '@/features/chart/lib/color';
import { clamp, maxOf, minOf } from '@/features/chart/lib/math';
import type { Candle } from '@/features/chart/types/market';
import type { ChartCanvasArea, Palette } from '@/features/chart/types/rendering';
import type { Brick, KagiPoint, PFColumn } from '@/lib/chartTypes';

export interface ChartPoint {
  x: number;
  y: number;
}

export interface IndexedCandle {
  candle: Candle;
  index: number;
}

/**
 * Everything the price-series painters read out of `drawChart`'s scope. Same shape
 * of contract as `DrawingSurfacePaintEnv`: one object, destructured by the caller,
 * so a painter can never quietly reach for a variable the caller did not mean to
 * share.
 */
export interface ChartSeriesPaintEnv {
  ctx: CanvasRenderingContext2D;
  palette: Palette;
  chartArea: ChartCanvasArea;
  candleWidth: number;
  /** The series actually being painted — Heikin Ashi substitutes its own candles. */
  renderCandles: Candle[];
  closePoints: ChartPoint[];
  visibleIndexedCandles: IndexedCandle[];
  priceToY: (price: number) => number;
  xForIndex: (index: number) => number;
}

export const drawLinePath = (
  ctx: CanvasRenderingContext2D,
  points: ChartPoint[],
  strokeStyle: string,
  lineWidth = 2
) => {
  if (points.length < 2) return;

  ctx.strokeStyle = strokeStyle;
  ctx.lineWidth = lineWidth;
  ctx.beginPath();
  points.forEach((point, index) => {
    if (index === 0) {
      ctx.moveTo(point.x, point.y);
    } else {
      ctx.lineTo(point.x, point.y);
    }
  });
  ctx.stroke();
};

export const drawAreaFill = (
  { ctx, chartArea }: ChartSeriesPaintEnv,
  points: ChartPoint[],
  topColor: string,
  lineColor: string
) => {
  if (points.length === 0) return;
  const areaFill = ctx.createLinearGradient(0, chartArea.top, 0, chartArea.top + chartArea.height);
  areaFill.addColorStop(0, topColor);
  areaFill.addColorStop(1, hexToRgba(topColor, 0));

  ctx.fillStyle = areaFill;
  ctx.beginPath();
  points.forEach((point, index) => {
    if (index === 0) {
      ctx.moveTo(point.x, point.y);
    } else {
      ctx.lineTo(point.x, point.y);
    }
  });
  ctx.lineTo(points[points.length - 1].x, chartArea.top + chartArea.height);
  ctx.lineTo(points[0].x, chartArea.top + chartArea.height);
  ctx.closePath();
  ctx.fill();
  drawLinePath(ctx, points, lineColor, 2.2);
};

export const drawHighLow = (
  { ctx, palette, candleWidth, priceToY, xForIndex }: ChartSeriesPaintEnv,
  items: IndexedCandle[]
) => {
  ctx.strokeStyle = palette.line;
  ctx.lineWidth = Math.max(1.4, candleWidth * 0.3);
  items.forEach(({ candle, index }) => {
    const x = xForIndex(index);
    ctx.beginPath();
    ctx.moveTo(x, priceToY(candle.high));
    ctx.lineTo(x, priceToY(candle.low));
    ctx.stroke();
  });
};

export const drawColumns = (
  { ctx, palette, chartArea, candleWidth, renderCandles, priceToY, xForIndex }: ChartSeriesPaintEnv,
  items: IndexedCandle[]
) => {
  const bottomY = chartArea.top + chartArea.height;
  items.forEach(({ candle, index }) => {
    const x = xForIndex(index);
    const prevClose = renderCandles[index - 1]?.close ?? candle.open;
    const isBullish = candle.close >= prevClose;
    const closeY = priceToY(candle.close);
    ctx.fillStyle = hexToRgba(isBullish ? palette.green : palette.red, 0.6);
    ctx.fillRect(
      x - candleWidth / 2,
      Math.min(closeY, bottomY),
      candleWidth,
      Math.abs(bottomY - closeY)
    );
  });
};

export const drawSteppedOrMarkerLine = (
  { ctx, palette }: ChartSeriesPaintEnv,
  points: ChartPoint[],
  mode: 'step' | 'markers'
) => {
  if (points.length === 0) return;
  if (mode === 'step') {
    const stepped: ChartPoint[] = [];
    points.forEach((point, index) => {
      if (index > 0) stepped.push({ x: point.x, y: points[index - 1].y });
      stepped.push(point);
    });
    drawLinePath(ctx, stepped, palette.line, 2.2);
  } else {
    drawLinePath(ctx, points, palette.line, 2.2);
    ctx.fillStyle = palette.line;
    points.forEach((point) => {
      ctx.beginPath();
      ctx.arc(point.x, point.y, 2.6, 0, Math.PI * 2);
      ctx.fill();
    });
  }
};

export const drawHlcArea = ({
  ctx,
  palette,
  closePoints,
  visibleIndexedCandles,
  priceToY,
  xForIndex,
}: ChartSeriesPaintEnv) => {
  if (visibleIndexedCandles.length === 0) return;
  const highPoints = visibleIndexedCandles.map(({ candle, index }) => ({
    x: xForIndex(index),
    y: priceToY(candle.high),
  }));
  const lowPoints = visibleIndexedCandles.map(({ candle, index }) => ({
    x: xForIndex(index),
    y: priceToY(candle.low),
  }));

  ctx.fillStyle = hexToRgba(palette.line, 0.14);
  ctx.beginPath();
  highPoints.forEach((point, index) =>
    index === 0 ? ctx.moveTo(point.x, point.y) : ctx.lineTo(point.x, point.y)
  );
  for (let index = lowPoints.length - 1; index >= 0; index -= 1)
    ctx.lineTo(lowPoints[index].x, lowPoints[index].y);
  ctx.closePath();
  ctx.fill();

  drawLinePath(ctx, highPoints, palette.green, 1.3);
  drawLinePath(ctx, lowPoints, palette.red, 1.3);
  drawLinePath(ctx, closePoints, palette.line, 2);
};

export const drawBaseline = ({
  ctx,
  palette,
  chartArea,
  closePoints,
  visibleIndexedCandles,
  priceToY,
}: ChartSeriesPaintEnv) => {
  if (closePoints.length === 0) return;
  const visiblePrices = visibleIndexedCandles.map(({ candle }) => candle.close);
  const baselinePrice = (maxOf(visiblePrices) + minOf(visiblePrices)) / 2;
  const baselineY = priceToY(baselinePrice);
  const topY = chartArea.top;
  const bottomY = chartArea.top + chartArea.height;

  const drawHalf = (farEdgeY: number, color: string) => {
    ctx.save();
    ctx.beginPath();
    ctx.rect(
      chartArea.left,
      Math.min(farEdgeY, baselineY),
      chartArea.width,
      Math.abs(farEdgeY - baselineY)
    );
    ctx.clip();

    const gradient = ctx.createLinearGradient(0, farEdgeY, 0, baselineY);
    gradient.addColorStop(0, hexToRgba(color, 0.32));
    gradient.addColorStop(1, hexToRgba(color, 0.03));
    ctx.fillStyle = gradient;
    ctx.beginPath();
    closePoints.forEach((point, index) =>
      index === 0 ? ctx.moveTo(point.x, point.y) : ctx.lineTo(point.x, point.y)
    );
    ctx.lineTo(closePoints[closePoints.length - 1].x, baselineY);
    ctx.lineTo(closePoints[0].x, baselineY);
    ctx.closePath();
    ctx.fill();

    drawLinePath(ctx, closePoints, color, 2.2);
    ctx.restore();
  };

  drawHalf(topY, palette.green);
  drawHalf(bottomY, palette.red);

  ctx.save();
  ctx.strokeStyle = hexToRgba(palette.text, 0.4);
  ctx.setLineDash([4, 3]);
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(chartArea.left, baselineY);
  ctx.lineTo(chartArea.left + chartArea.width, baselineY);
  ctx.stroke();
  ctx.restore();
};

export const drawBrickSeries = (
  { ctx, palette, chartArea, priceToY }: ChartSeriesPaintEnv,
  bricks: Brick[]
) => {
  if (bricks.length === 0) return;
  const spacing = chartArea.width / Math.max(1, bricks.length);
  const width = clamp(spacing * 0.7, 1, 26);

  bricks.forEach((brick, i) => {
    const x = chartArea.left + (i + 0.5) * spacing;
    const isBullish = brick.close >= brick.open;
    const color = isBullish ? palette.green : palette.red;
    const highY = priceToY(brick.high);
    const lowY = priceToY(brick.low);
    const openY = priceToY(brick.open);
    const closeY = priceToY(brick.close);

    ctx.strokeStyle = color;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(x, highY);
    ctx.lineTo(x, lowY);
    ctx.stroke();

    const bodyHeight = Math.max(1, Math.abs(closeY - openY));
    const bodyY = Math.min(openY, closeY);
    ctx.fillStyle = color;
    ctx.fillRect(x - width / 2, bodyY, width, bodyHeight);
  });
};

export const drawKagiLine = (
  { ctx, palette, chartArea, priceToY }: ChartSeriesPaintEnv,
  points: KagiPoint[]
) => {
  if (points.length < 2) return;
  const spacing = chartArea.width / Math.max(1, points.length - 1);
  const xAt = (i: number) => chartArea.left + i * spacing;

  for (let i = 1; i < points.length; i += 1) {
    const prev = points[i - 1];
    const current = points[i];
    const prevY = priceToY(prev.price);
    const currentY = priceToY(current.price);

    ctx.strokeStyle = current.yang ? palette.green : palette.red;
    ctx.lineWidth = current.yang ? 2.4 : 1.4;
    ctx.beginPath();
    ctx.moveTo(xAt(i - 1), prevY);
    ctx.lineTo(xAt(i), prevY);
    ctx.lineTo(xAt(i), currentY);
    ctx.stroke();
  }
};

export const drawPointFigureColumns = (
  { ctx, palette, chartArea, priceToY }: ChartSeriesPaintEnv,
  columns: PFColumn[],
  boxSize: number
) => {
  if (columns.length === 0 || boxSize <= 0) return;
  const spacing = chartArea.width / Math.max(1, columns.length);
  const colWidth = clamp(spacing * 0.8, 4, 30);

  columns.forEach((column, i) => {
    const x = chartArea.left + (i + 0.5) * spacing;
    const color = column.type === 'X' ? palette.green : palette.red;
    ctx.strokeStyle = color;
    ctx.lineWidth = Math.max(1.2, colWidth * 0.09);

    column.boxes.forEach((boxPrice) => {
      const y = priceToY(boxPrice);
      const nextBoxY = priceToY(boxPrice + boxSize);
      if (!Number.isFinite(y) || !Number.isFinite(nextBoxY)) return;
      const boxPixelHeight = Math.max(2, Math.abs(nextBoxY - y));
      const half = Math.min(colWidth, boxPixelHeight) * 0.36;
      ctx.beginPath();
      if (column.type === 'X') {
        ctx.moveTo(x - half, y - half);
        ctx.lineTo(x + half, y + half);
        ctx.moveTo(x + half, y - half);
        ctx.lineTo(x - half, y + half);
      } else {
        ctx.arc(x, y, half, 0, Math.PI * 2);
      }
      ctx.stroke();
    });
  });
};
