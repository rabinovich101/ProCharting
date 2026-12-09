import { getCanvasFont, getUiFontStack } from '@/features/chart/lib/canvas-text';
import { hexToRgba } from '@/features/chart/lib/color';
import {
  createDefaultDrawingStatsForKind,
  createDefaultDrawingTimeframeVisibility,
  createDefaultFibLevels,
  DRAWING_DEFAULT_COLOR,
  DRAWING_DEFAULT_LINE_STYLE,
  DRAWING_DEFAULT_TEXT_COLOR,
  DRAWING_HANDLE_RADIUS,
  DRAWING_TV_DASH_PATTERN,
  FIB_DEFAULT_TREND_COLOR,
  formatPositionQty,
  getChannelFillColor,
  getDefaultDrawingBackgroundTransparency,
  getDefaultDrawingColor,
  getDefaultDrawingLeftEnd,
  getDefaultDrawingLineWidth,
  getDefaultDrawingOpacity,
  getDefaultDrawingRightEnd,
  getDefaultDrawingShowMidline,
  getRequiredDrawingAnchorCount,
  getTextDrawingImage,
  isChannelDrawingTool,
  isFibDrawingTool,
  isForecastDrawingTool,
  isFreehandDrawingTool,
  isMeasureDrawingTool,
  isMultiAnchorDrawingTool,
  isOneAnchorDrawingTool,
  isPatternDrawingTool,
  isPositionDrawingTool,
  isShapeDrawingTool,
  isTextDrawingTool,
  isVerticalDrawingTool,
  MEASURE_DOWN_COLOR,
  MEASURE_UP_COLOR,
  POSITION_PRICE_TICK,
  POSITION_RISK_AMOUNT,
  REGRESSION_TREND_DEVIATION,
  shouldRenderDrawingForSymbol,
  shouldRenderDrawingForTimeframe,
} from '@/features/chart/lib/drawing-tools';
import {
  arePolylinePointsClosed,
  getArrowMarkerPolygon,
  getChannelFillSegments,
  getDrawingRenderedSegments,
  getEllipseGeometry,
  getOpenArrowHeadWings,
  getParallelChannelHandles,
  getRectangleCorners,
  getRegressionTrendScreenModel,
  getRotatedRectangleCorners,
  getShapeCurvePoints,
  type ParallelChannelHandleShape,
} from '@/features/chart/lib/drawing-geometry';
import {
  buildGhostFeedCandles,
  buildProjectionSectorPolygon,
  captureBarsPatternData,
  computeAnchoredVwap,
  computeRegressionTrend,
  computeVolumeProfile,
  sampleForecastCurve,
} from '@/features/chart/lib/drawing-analytics';
import {
  getDrawingAnchorLogicalIndex,
  getDrawingAnchorTime,
  getTimeAtVirtualIndex,
} from '@/features/chart/lib/drawing-anchors';
import {
  buildDrawingStatsRows,
  DRAWING_STATS_CARD_COLORS,
  DRAWING_STATS_CARD_FONT_SIZE,
  DRAWING_STATS_CARD_ICON_SIZE,
  DRAWING_STATS_CARD_RADIUS,
  getDrawingStatsCardLayout,
  type DrawingStatsIcon,
} from '@/features/chart/lib/drawing-stats';
import { clamp } from '@/features/chart/lib/math';
import { formatCompact } from '@/features/chart/lib/number-format';
import { getFibRenderModel } from '@/features/chart/lib/painters/fib-model';
import { getPatternRenderModel } from '@/features/chart/lib/painters/pattern-model';
import { isDailyPlusTimeframe } from '@/features/chart/lib/timeframes';
import type { LineProbeSegment } from '@/features/chart/lib/line-probe';
import type { DrawingToolId } from '@/features/chart/types/drawing-tools';
import {
  TEXT_DRAWING_CARD_BORDER,
  getTextDrawingRenderModel,
} from '@/features/chart/lib/text-drawing-model';
import type {
  ChartDrawing,
  ChartDrawingAnchor,
  DrawingArrowEnd,
  DrawingTextEditorState,
  PendingDrawing,
} from '@/features/chart/types/drawings';
import type { Candle } from '@/features/chart/types/market';
import type {
  ChartCanvasArea,
  Palette,
  ThemeName,
  ViewRange,
} from '@/features/chart/types/rendering';

/**
 * Paints every drawing that belongs to one surface — the price pane
 * (`surfaceId` null) or a separate indicator sub-pane (`surfaceId` = indicator id).
 * One painter for all drawing tools, so the price chart and the indicator panes
 * cannot drift apart.
 *
 * Everything it needs arrives in `DrawingSurfacePaintEnv`. It closes over nothing:
 * the drawings, the selection, the in-progress drawing and the theme are values the
 * caller reads, not state this module reaches for.
 */
export interface DrawingSurfacePaintEnv {
  ctx: CanvasRenderingContext2D;
  paneIndex: number;
  surfaceId: string | null;
  /**
   * The pane's own symbol. Each pane is filtered against it, so a layout showing
   * different instruments side by side keeps every drawing on the chart it was drawn on.
   */
  paneSymbol: string;
  theme: ThemeName;
  palette: Palette;
  drawings: ChartDrawing[];
  selectedDrawingId: string | null;
  pendingDrawing: PendingDrawing | null;
  drawingTextEditor: DrawingTextEditorState | null;
  chartArea: ChartCanvasArea;
  candles: Candle[];
  intervalMs: number;
  viewRange: ViewRange;
  candleSpacing: number;
  priceToY: (price: number) => number;
  /** The inverse of `priceToY`, unclamped: names the price at a derived point such as a channel corner. */
  yToPrice: (y: number) => number;
  /** The pane's minimum price step, for the stats card's tick count. */
  priceTick?: number;
  xForIndex: (index: number) => number;
  formatValue: (value: number) => string;
  timeframe: string;
  drawingPriceLabels: Array<{ y: number; price: number; color: string; selected: boolean }>;
  drawingTimeLabels: Array<{ x: number; time: number; color: string }>;
  /**
   * Also hand back the straight lines these drawings painted, for the hovered-line value probe.
   * Off by default: the probe only needs them while the pointer idles over the plot, and the
   * geometry is re-derived, not free.
   */
  collectProbeSegments?: boolean;
}

type ProbePoint = { x: number; y: number };

/**
 * The straight edges of a shape drawing, as pairs to stroke between.
 *
 * `getDrawingRenderedSegments` returns nothing for shapes because they are hit-tested as areas,
 * but a shape's edges are still lines the user drew, and a straight one carries a single value
 * in each bar column. Only the straight-edged shapes are listed: a circle, ellipse, arc or curve
 * crosses a column at two heights, so no one value belongs to that column. Vertical edges are
 * kept -- the probe drops them itself, as the piece that knows a column has no value.
 */
const getShapeProbeOutline = (
  kind: DrawingToolId,
  points: ProbePoint[]
): Array<[ProbePoint, ProbePoint]> => {
  const [first, second, third] = points;
  if (!first) return [];

  const chain = (corners: ReadonlyArray<ProbePoint>, close: boolean): Array<[ProbePoint, ProbePoint]> => {
    const edges: Array<[ProbePoint, ProbePoint]> = [];
    corners.forEach((corner, index) => {
      const next = corners[index + 1];
      if (next) edges.push([corner, next]);
    });
    const last = corners[corners.length - 1];
    if (close && last && corners.length > 2) edges.push([last, corners[0]!]);

    return edges;
  };

  // Straight one-segment shapes: an arrow is a trend line wearing an arrowhead.
  if (kind === 'arrow' || kind === 'arrow-marker') return second ? [[first, second]] : [];
  if (kind === 'rectangle') return second ? chain(getRectangleCorners(first, second), true) : [];
  if (kind === 'rotated-rectangle') {
    return third ? chain(getRotatedRectangleCorners(first, second!, third), true) : [];
  }
  if (kind === 'triangle') return third ? chain([first, second!, third], true) : [];
  if (kind === 'polyline') {
    return arePolylinePointsClosed(points)
      ? chain(points.slice(0, -1), true)
      : chain(points, false);
  }
  if (kind === 'path') return chain(points, false);

  return [];
};

// Paints every drawing that belongs to one surface — the price pane
// (surfaceId null) or a separate indicator sub-pane (surfaceId = indicator id).
// Extracted verbatim from drawChart so the price chart and the indicator panes
// share a single painter for all drawing tools.
export const paintDrawingsOnSurface = (env: DrawingSurfacePaintEnv): LineProbeSegment[] => {
  const {
    ctx,
    paneIndex,
    surfaceId,
    paneSymbol,
    theme,
    palette,
    drawings,
    selectedDrawingId,
    pendingDrawing,
    drawingTextEditor,
    chartArea,
    candles,
    intervalMs,
    viewRange,
    candleSpacing,
    priceToY,
    yToPrice,
    priceTick = POSITION_PRICE_TICK,
    xForIndex,
    formatValue,
    timeframe,
    drawingPriceLabels,
    drawingTimeLabels,
    collectProbeSegments = false,
  } = env;
  const logicalIndexForDrawingAnchor = (anchor: ChartDrawingAnchor) =>
    getDrawingAnchorLogicalIndex(anchor, candles, intervalMs);
  const timeForDrawingAnchor = (anchor: ChartDrawingAnchor) =>
    getDrawingAnchorTime(anchor, candles, intervalMs);
  const pointForDrawingAnchor = (anchor: ChartDrawingAnchor) => ({
    x:
      chartArea.left +
      ((logicalIndexForDrawingAnchor(anchor) - viewRange.startIndex) / Math.max(1, viewRange.candlesPerView)) *
        chartArea.width,
    y: priceToY(anchor.price),
  });
  const applyDrawingLineStyle = (drawing: ChartDrawing) => {
    if (drawing.lineStyle === 'dashed') {
      ctx.setLineDash([drawing.lineWidth * 4, drawing.lineWidth * 2.5]);
    } else if (drawing.lineStyle === 'dotted') {
      ctx.setLineDash([drawing.lineWidth, drawing.lineWidth * 2.4]);
    } else {
      ctx.setLineDash([]);
    }
  };
  const getDrawingStrokeColor = (drawing: ChartDrawing) => hexToRgba(drawing.color, drawing.opacity);
  const drawDrawingArrowEnd = (
    drawing: ChartDrawing,
    tip: { x: number; y: number },
    tail: { x: number; y: number },
    endType: DrawingArrowEnd
  ) => {
    if (endType !== 'arrow') return;

    const angle = Math.atan2(tip.y - tail.y, tip.x - tail.x);
    const size = Math.max(8, drawing.lineWidth * 4.2);
    ctx.save();
    ctx.fillStyle = getDrawingStrokeColor(drawing);
    ctx.beginPath();
    ctx.moveTo(tip.x, tip.y);
    ctx.lineTo(tip.x - Math.cos(angle - Math.PI / 6) * size, tip.y - Math.sin(angle - Math.PI / 6) * size);
    ctx.lineTo(tip.x - Math.cos(angle + Math.PI / 6) * size, tip.y - Math.sin(angle + Math.PI / 6) * size);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  };
  // TradingView's path end: an open V stroked like the line, never filled. The wings are sized
  // from the drawing's own width; `strokeWidth` is the width the path itself was stroked with.
  const drawDrawingOpenArrowEnd = (
    drawing: ChartDrawing,
    tip: { x: number; y: number },
    tail: { x: number; y: number },
    strokeWidth: number
  ) => {
    const wings = getOpenArrowHeadWings(tip, tail, drawing.lineWidth);
    if (!wings) return;

    ctx.save();
    ctx.strokeStyle = getDrawingStrokeColor(drawing);
    ctx.lineWidth = strokeWidth;
    ctx.lineJoin = 'miter';
    ctx.lineCap = 'butt';
    ctx.setLineDash([]);
    ctx.beginPath();
    ctx.moveTo(wings[0].x, wings[0].y);
    ctx.lineTo(tip.x, tip.y);
    ctx.lineTo(wings[1].x, wings[1].y);
    ctx.stroke();
    ctx.restore();
  };
  const drawDrawingHandle = (
    point: { x: number; y: number },
    selected: boolean,
    shape: ParallelChannelHandleShape = 'circle'
  ) => {
    if (!selected) return;

    ctx.fillStyle = theme === 'dark' ? '#150f23' : '#ffffff';
    ctx.strokeStyle = DRAWING_DEFAULT_COLOR;
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    if (shape === 'square') {
      // TradingView's rail-midpoint handle: a rounded square as wide as the circle handles.
      const side = DRAWING_HANDLE_RADIUS * 2;
      if (typeof ctx.roundRect === 'function') {
        ctx.roundRect(point.x - side / 2, point.y - side / 2, side, side, 2.5);
      } else {
        ctx.rect(point.x - side / 2, point.y - side / 2, side, side);
      }
    } else {
      ctx.arc(point.x, point.y, DRAWING_HANDLE_RADIUS, 0, Math.PI * 2);
    }
    ctx.fill();
    ctx.stroke();
  };
  // The small rings TradingView puts on a selected regression trend's upper-line ends. They are
  // not grab targets.
  const drawDrawingMinorHandle = (point: { x: number; y: number }) => {
    ctx.fillStyle = theme === 'dark' ? '#150f23' : '#ffffff';
    ctx.strokeStyle = palette.text;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.arc(point.x, point.y, DRAWING_HANDLE_RADIUS - 1, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
  };
  const getDrawingStatsLines = (drawing: ChartDrawing) => {
    if (drawing.anchors.length < 2 || isOneAnchorDrawingTool(drawing.kind) || !drawing.anchors[0] || !drawing.anchors[1]) {
      return [];
    }

    const [firstAnchor, secondAnchor] = drawing.anchors;
    const firstIndex = logicalIndexForDrawingAnchor(firstAnchor);
    const secondIndex = logicalIndexForDrawingAnchor(secondAnchor);
    const priceDelta = secondAnchor.price - firstAnchor.price;
    const barsDelta = secondIndex - firstIndex;
    const percentDelta = firstAnchor.price !== 0 ? (priceDelta / firstAnchor.price) * 100 : 0;
    const dateTimeDelta = Math.abs(timeForDrawingAnchor(secondAnchor) - timeForDrawingAnchor(firstAnchor));
    const days = Math.floor(dateTimeDelta / 86_400_000);
    const hours = Math.floor((dateTimeDelta % 86_400_000) / 3_600_000);
    const minutes = Math.round((dateTimeDelta % 3_600_000) / 60_000);
    const distance = Math.hypot(barsDelta, priceDelta);
    const angle = Math.atan2(priceDelta, Math.max(0.0001, Math.abs(barsDelta))) * (180 / Math.PI);

    return [
      drawing.stats.priceRange ? `Range ${formatValue(Math.abs(priceDelta))}` : null,
      drawing.stats.percentChange ? `${percentDelta >= 0 ? '+' : ''}${percentDelta.toFixed(2)}%` : null,
      drawing.stats.change ? `Change ${priceDelta >= 0 ? '+' : ''}${formatValue(priceDelta)}` : null,
      drawing.stats.barsRange ? `${Math.abs(barsDelta).toFixed(1)} bars` : null,
      drawing.stats.dateTimeRange
        ? `Time ${days > 0 ? `${days}d ` : ''}${hours > 0 ? `${hours}h ` : ''}${minutes}m`
        : null,
      drawing.stats.distance ? `Distance ${distance.toFixed(2)}` : null,
      drawing.stats.angle ? `Angle ${angle.toFixed(1)}deg` : null,
    ].filter((line): line is string => line !== null);
  };
  const drawDrawingStats = (
    drawing: ChartDrawing,
    start: { x: number; y: number },
    end: { x: number; y: number },
    selected: boolean
  ) => {
    if (!selected && !drawing.stats.alwaysShow) return;

    const lines = getDrawingStatsLines(drawing);
    if (lines.length === 0) return;

    ctx.font = getCanvasFont(11);
    const paddingX = 8;
    const paddingY = 6;
    const lineHeight = 15;
    const labelWidth = Math.min(260, Math.max(...lines.map((line) => ctx.measureText(line).width)) + paddingX * 2);
    const labelHeight = lines.length * lineHeight + paddingY * 2;
    const midX = (start.x + end.x) / 2;
    const midY = (start.y + end.y) / 2;
    const labelX = clamp(
      drawing.stats.position === 'right' ? midX + 14 : midX - labelWidth / 2,
      chartArea.left + 4,
      chartArea.left + chartArea.width - labelWidth - 4
    );
    const labelY = clamp(
      drawing.stats.position === 'above'
        ? midY - labelHeight - 14
        : drawing.stats.position === 'right'
          ? midY - labelHeight / 2
          : midY + 14,
      chartArea.top + 4,
      chartArea.top + chartArea.height - labelHeight - 4
    );

    ctx.fillStyle = theme === 'dark' ? 'rgba(15, 23, 42, 0.86)' : 'rgba(255, 255, 255, 0.92)';
    ctx.fillRect(labelX, labelY, labelWidth, labelHeight);
    ctx.strokeStyle = hexToRgba(drawing.color, 0.72);
    ctx.strokeRect(labelX, labelY, labelWidth, labelHeight);
    ctx.fillStyle = theme === 'dark' ? '#f8fafc' : '#1f2937';
    lines.forEach((line, index) => {
      ctx.fillText(line, labelX + paddingX, labelY + paddingY + 11 + index * lineHeight);
    });
  };
  const DAY_MS = 86_400_000;
  // TradingView's three stats icons, drawn into an 18px box in the card's ink.
  const drawStatsIcon = (icon: DrawingStatsIcon, left: number, centerY: number, color: string) => {
    const cx = left + DRAWING_STATS_CARD_ICON_SIZE / 2;
    ctx.save();
    ctx.strokeStyle = color;
    ctx.fillStyle = color;
    ctx.lineWidth = 1;
    ctx.lineCap = 'round';
    ctx.beginPath();
    if (icon === 'price-range') {
      // Bars at the top and bottom of the range, a double-headed arrow between them.
      const top = centerY - 7;
      const bottom = centerY + 7;
      ctx.moveTo(cx - 5, top);
      ctx.lineTo(cx + 5, top);
      ctx.moveTo(cx - 5, bottom);
      ctx.lineTo(cx + 5, bottom);
      ctx.moveTo(cx, top + 2.5);
      ctx.lineTo(cx, bottom - 2.5);
      ctx.moveTo(cx - 2.5, top + 5);
      ctx.lineTo(cx, top + 2.5);
      ctx.lineTo(cx + 2.5, top + 5);
      ctx.moveTo(cx - 2.5, bottom - 5);
      ctx.lineTo(cx, bottom - 2.5);
      ctx.lineTo(cx + 2.5, bottom - 5);
      ctx.stroke();
    } else if (icon === 'bars-range') {
      // Two bars at the ends of the span, a double-headed arrow between them.
      ctx.moveTo(cx - 7.5, centerY - 6);
      ctx.lineTo(cx - 7.5, centerY + 6);
      ctx.moveTo(cx + 7.5, centerY - 6);
      ctx.lineTo(cx + 7.5, centerY + 6);
      ctx.moveTo(cx - 4.5, centerY);
      ctx.lineTo(cx + 4.5, centerY);
      ctx.moveTo(cx - 2, centerY - 2.5);
      ctx.lineTo(cx - 4.5, centerY);
      ctx.lineTo(cx - 2, centerY + 2.5);
      ctx.moveTo(cx + 2, centerY - 2.5);
      ctx.lineTo(cx + 4.5, centerY);
      ctx.lineTo(cx + 2, centerY + 2.5);
      ctx.lineWidth = 1.5;
      ctx.stroke();
    } else {
      // An angle: a base, a leg rising to the right, and the arc between them.
      const vertexX = cx - 6;
      const vertexY = centerY + 6;
      ctx.moveTo(vertexX + 12, vertexY);
      ctx.lineTo(vertexX, vertexY);
      ctx.lineTo(vertexX + 7, vertexY - 12);
      ctx.moveTo(vertexX + 6, vertexY);
      ctx.arc(vertexX, vertexY, 6, 0, Math.atan2(-12, 7), true);
      ctx.stroke();
    }
    ctx.restore();
  };
  /**
   * TradingView's stats card for the trend line and the info line: see `drawing-stats.ts` for the
   * rows and the placement. `start` and `end` are the two anchors on screen.
   */
  const drawTrendStatsCard = (
    drawing: ChartDrawing,
    start: { x: number; y: number },
    end: { x: number; y: number },
    selected: boolean
  ) => {
    if (!selected && !drawing.stats.alwaysShow) return;
    const [firstAnchor, secondAnchor] = drawing.anchors;
    if (!firstAnchor || !secondAnchor) return;

    const firstBar = Math.floor(logicalIndexForDrawingAnchor(firstAnchor));
    const secondBar = Math.floor(logicalIndexForDrawingAnchor(secondAnchor));
    const rows = buildDrawingStatsRows({
      stats: drawing.stats,
      firstPrice: firstAnchor.price,
      secondPrice: secondAnchor.price,
      firstBar,
      secondBar,
      spanMs:
        getTimeAtVirtualIndex(secondBar, candles, intervalMs) - getTimeAtVirtualIndex(firstBar, candles, intervalMs),
      spanInDays: intervalMs >= DAY_MS,
      start,
      end,
      priceTick,
      formatPrice: formatValue,
    });
    if (rows.length === 0) return;

    ctx.save();
    ctx.font = getCanvasFont(DRAWING_STATS_CARD_FONT_SIZE);
    const layout = getDrawingStatsCardLayout(
      rows.map((row) => ctx.measureText(row.text).width),
      start,
      end,
      drawing.stats.position,
      chartArea
    );
    if (!layout) {
      ctx.restore();
      return;
    }
    const colors = DRAWING_STATS_CARD_COLORS[theme];
    ctx.fillStyle = colors.background;
    ctx.beginPath();
    if (typeof ctx.roundRect === 'function') {
      ctx.roundRect(layout.x, layout.y, layout.width, layout.height, DRAWING_STATS_CARD_RADIUS);
    } else {
      ctx.rect(layout.x, layout.y, layout.width, layout.height);
    }
    ctx.fill();
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    rows.forEach((row, index) => {
      const rowLayout = layout.rows[index]!;
      drawStatsIcon(row.icon, rowLayout.iconX, rowLayout.centerY, colors.ink);
      ctx.fillStyle = colors.ink;
      ctx.fillText(row.text, rowLayout.textX, rowLayout.centerY);
    });
    ctx.restore();
  };
  const drawDrawingText = (drawing: ChartDrawing, start: { x: number; y: number }, end: { x: number; y: number }) => {
    const text = drawing.showText ? drawing.text.trim() : '';
    if (!text) return;

    const textAnchorRatio = drawing.textAlignment === 'left' ? 0.18 : drawing.textAlignment === 'right' ? 0.82 : 0.5;
    ctx.save();
    ctx.font = `${drawing.textItalic ? 'italic ' : ''}${drawing.textBold ? '700' : '500'} ${drawing.textSize}px ${getUiFontStack()}`;
    const paddingX = 6;
    const paddingY = 5;
    const textWidth = Math.min(220, ctx.measureText(text).width + paddingX * 2);
    const textHeight = drawing.textSize + paddingY * 2;
    const anchorX = start.x + (end.x - start.x) * textAnchorRatio;
    const anchorY = start.y + (end.y - start.y) * textAnchorRatio;
    const lineDeltaX = end.x - start.x;
    const lineDeltaY = end.y - start.y;
    const lineLength = Math.hypot(lineDeltaX, lineDeltaY) || 1;
    const normalX = -lineDeltaY / lineLength;
    const normalY = lineDeltaX / lineLength;
    const aboveNormalX = normalY <= 0 ? normalX : -normalX;
    const aboveNormalY = normalY <= 0 ? normalY : -normalY;
    const verticalDistance =
      drawing.textVerticalAlignment === 'top'
        ? textHeight / 2 + 8
        : drawing.textVerticalAlignment === 'bottom'
          ? -(textHeight / 2 + 8)
          : 0;
    const labelCenterX = anchorX + aboveNormalX * verticalDistance;
    const labelCenterY = anchorY + aboveNormalY * verticalDistance;
    const unclampedLabelX =
      drawing.textAlignment === 'left'
        ? labelCenterX + 4
        : drawing.textAlignment === 'right'
          ? labelCenterX - textWidth - 4
          : labelCenterX - textWidth / 2;
    const labelX = clamp(
      unclampedLabelX,
      chartArea.left + 4,
      chartArea.left + chartArea.width - textWidth - 4
    );
    const labelY = clamp(
      labelCenterY - textHeight / 2,
      chartArea.top + 4,
      chartArea.top + chartArea.height - textHeight - 4
    );

    ctx.fillStyle = theme === 'dark' ? 'rgba(15, 23, 42, 0.82)' : 'rgba(255, 255, 255, 0.92)';
    ctx.fillRect(labelX, labelY, textWidth, textHeight);
    ctx.fillStyle = drawing.textColor;
    ctx.fillText(text, labelX + paddingX, labelY + paddingY + drawing.textSize, textWidth - paddingX * 2);
    ctx.restore();
  };
  const drawFibDrawing = (drawing: ChartDrawing, points: Array<{ x: number; y: number }>, selected: boolean) => {
    const model = getFibRenderModel(drawing, points, chartArea);
    const fillAlpha = clamp(drawing.opacity * 0.14, 0.04, 0.4);

    model.polygons.forEach((polygon) => {
      if (polygon.points.length < 3) return;

      ctx.fillStyle = hexToRgba(polygon.color, fillAlpha);
      ctx.beginPath();
      polygon.points.forEach((point, index) => {
        if (index === 0) {
          ctx.moveTo(point.x, point.y);
        } else {
          ctx.lineTo(point.x, point.y);
        }
      });
      ctx.closePath();
      ctx.fill();
    });

    model.bands.forEach((band) => {
      if (band.outerRadius <= band.innerRadius) return;

      ctx.fillStyle = hexToRgba(band.color, fillAlpha);
      ctx.beginPath();
      ctx.arc(band.cx, band.cy, band.outerRadius, band.startAngle, band.endAngle);
      ctx.arc(band.cx, band.cy, band.innerRadius, band.endAngle, band.startAngle, true);
      ctx.closePath();
      ctx.fill();
    });

    model.connectors.forEach((line) => {
      ctx.strokeStyle = hexToRgba(line.color, drawing.opacity * 0.62);
      ctx.lineWidth = Math.max(1, drawing.lineWidth - 1);
      ctx.setLineDash([4, 4]);
      ctx.beginPath();
      ctx.moveTo(line.start.x, line.start.y);
      ctx.lineTo(line.end.x, line.end.y);
      ctx.stroke();
      ctx.setLineDash([]);
    });

    model.lines.forEach((line) => {
      ctx.strokeStyle = hexToRgba(line.color, line.muted ? drawing.opacity * 0.38 : drawing.opacity);
      ctx.lineWidth = line.muted ? 1 : selected ? drawing.lineWidth + 0.6 : drawing.lineWidth;
      if (line.muted) {
        ctx.setLineDash([]);
      } else {
        applyDrawingLineStyle(drawing);
      }
      ctx.beginPath();
      ctx.moveTo(line.start.x, line.start.y);
      ctx.lineTo(line.end.x, line.end.y);
      ctx.stroke();
      ctx.setLineDash([]);
    });

    model.arcs.forEach((arc) => {
      ctx.strokeStyle = hexToRgba(arc.color, drawing.opacity);
      ctx.lineWidth = selected ? drawing.lineWidth + 0.6 : drawing.lineWidth;
      applyDrawingLineStyle(drawing);
      ctx.beginPath();
      ctx.arc(arc.cx, arc.cy, arc.radius, arc.startAngle, arc.endAngle);
      ctx.stroke();
      ctx.setLineDash([]);
    });

    model.polylines.forEach((polyline) => {
      if (polyline.points.length < 2) return;

      ctx.strokeStyle = hexToRgba(polyline.color, drawing.opacity);
      ctx.lineWidth = selected ? drawing.lineWidth + 0.6 : drawing.lineWidth;
      applyDrawingLineStyle(drawing);
      ctx.beginPath();
      polyline.points.forEach((point, index) => {
        if (index === 0) {
          ctx.moveTo(point.x, point.y);
        } else {
          ctx.lineTo(point.x, point.y);
        }
      });
      ctx.stroke();
      ctx.setLineDash([]);
    });

    if (model.labels.length > 0) {
      ctx.save();
      ctx.font = getCanvasFont(10);
      model.labels.forEach((label) => {
        ctx.fillStyle = hexToRgba(label.color, Math.min(1, drawing.opacity + 0.2));
        ctx.textAlign = label.align;
        ctx.textBaseline = label.baseline;
        ctx.fillText(label.text, label.x, label.y);
      });
      ctx.restore();
    }

    points.forEach((point) => drawDrawingHandle(point, selected));

    if (drawing.showPriceLabels || selected) {
      drawing.anchors.forEach((anchor, index) => {
        const point = points[index];
        if (!point) return;

        drawingPriceLabels.push({ y: point.y, price: anchor.price, color: drawing.color, selected });
      });
    }

    const connectorStart = points[0]!;
    const connectorEnd = points[1] ?? connectorStart;
    drawDrawingText(drawing, connectorStart, connectorEnd);
    drawDrawingStats(drawing, connectorStart, connectorEnd, selected);
  };
  const drawPatternDrawing = (drawing: ChartDrawing, points: Array<{ x: number; y: number }>, selected: boolean) => {
    const model = getPatternRenderModel(drawing, points, chartArea);
    const fillAlpha = clamp(drawing.opacity * 0.16, 0.05, 0.4);

    model.polygons.forEach((polygon) => {
      if (polygon.points.length < 3) return;

      ctx.fillStyle = hexToRgba(polygon.color, fillAlpha);
      ctx.beginPath();
      polygon.points.forEach((point, index) => {
        if (index === 0) {
          ctx.moveTo(point.x, point.y);
        } else {
          ctx.lineTo(point.x, point.y);
        }
      });
      ctx.closePath();
      ctx.fill();
    });

    model.lines.forEach((line) => {
      ctx.strokeStyle = hexToRgba(line.color, line.dashed ? drawing.opacity * 0.72 : drawing.opacity);
      ctx.lineWidth = line.dashed ? Math.max(1, drawing.lineWidth - 1) : selected ? drawing.lineWidth + 0.6 : drawing.lineWidth;
      if (line.dashed) {
        ctx.setLineDash([5, 4]);
      } else {
        applyDrawingLineStyle(drawing);
      }
      ctx.beginPath();
      ctx.moveTo(line.start.x, line.start.y);
      ctx.lineTo(line.end.x, line.end.y);
      ctx.stroke();
      ctx.setLineDash([]);
    });

    model.arcs.forEach((arc) => {
      ctx.strokeStyle = hexToRgba(arc.color, drawing.opacity);
      ctx.lineWidth = selected ? drawing.lineWidth + 0.6 : drawing.lineWidth;
      applyDrawingLineStyle(drawing);
      ctx.beginPath();
      ctx.arc(arc.cx, arc.cy, arc.radius, arc.startAngle, arc.endAngle);
      ctx.stroke();
      ctx.setLineDash([]);
    });

    model.polylines.forEach((polyline) => {
      if (polyline.points.length < 2) return;

      ctx.strokeStyle = hexToRgba(polyline.color, polyline.muted ? drawing.opacity * 0.4 : drawing.opacity);
      ctx.lineWidth = polyline.muted ? 1 : selected ? drawing.lineWidth + 0.6 : drawing.lineWidth;
      applyDrawingLineStyle(drawing);
      ctx.beginPath();
      polyline.points.forEach((point, index) => {
        if (index === 0) {
          ctx.moveTo(point.x, point.y);
        } else {
          ctx.lineTo(point.x, point.y);
        }
      });
      ctx.stroke();
      ctx.setLineDash([]);
    });

    if (model.labels.length > 0) {
      ctx.save();
      ctx.font = getCanvasFont(10);
      model.labels.forEach((label) => {
        ctx.fillStyle = hexToRgba(label.color, Math.min(1, drawing.opacity + 0.2));
        ctx.textAlign = label.align;
        ctx.textBaseline = label.baseline;
        ctx.fillText(label.text, label.x, label.y);
      });
      ctx.restore();
    }

    points.forEach((point) => drawDrawingHandle(point, selected));

    if (drawing.showPriceLabels || selected) {
      drawing.anchors.forEach((anchor, index) => {
        const point = points[index];
        if (!point) return;

        drawingPriceLabels.push({ y: point.y, price: anchor.price, color: drawing.color, selected });
      });
    }

    const connectorStart = points[0]!;
    const connectorEnd = points[points.length - 1] ?? connectorStart;
    drawDrawingText(drawing, connectorStart, connectorEnd);
    drawDrawingStats(drawing, connectorStart, connectorEnd, selected);
  };
  const getShapeFillStyle = (drawing: ChartDrawing) =>
    hexToRgba(drawing.color, clamp(drawing.opacity * 0.2, 0.05, 0.4));
  const drawShapePath = (
    drawing: ChartDrawing,
    points: Array<{ x: number; y: number }>,
    selected: boolean,
    smooth: boolean
  ) => {
    if (points.length < 2) return;

    ctx.save();
    ctx.strokeStyle = getDrawingStrokeColor(drawing);
    ctx.lineWidth = selected ? drawing.lineWidth + 0.6 : drawing.lineWidth;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    applyDrawingLineStyle(drawing);
    ctx.beginPath();
    ctx.moveTo(points[0]!.x, points[0]!.y);
    if (smooth && points.length > 2) {
      for (let index = 1; index < points.length - 1; index += 1) {
        const current = points[index]!;
        const next = points[index + 1]!;
        ctx.quadraticCurveTo(current.x, current.y, (current.x + next.x) / 2, (current.y + next.y) / 2);
      }
      const last = points[points.length - 1]!;
      ctx.lineTo(last.x, last.y);
    } else {
      points.slice(1).forEach((point) => ctx.lineTo(point.x, point.y));
    }
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.restore();
  };
  const drawShapePolygon = (
    drawing: ChartDrawing,
    polygon: Array<{ x: number; y: number }>,
    selected: boolean
  ) => {
    if (polygon.length < 3) return;

    ctx.save();
    ctx.fillStyle = getShapeFillStyle(drawing);
    ctx.strokeStyle = getDrawingStrokeColor(drawing);
    ctx.lineWidth = selected ? drawing.lineWidth + 0.6 : drawing.lineWidth;
    applyDrawingLineStyle(drawing);
    ctx.beginPath();
    polygon.forEach((point, index) => {
      if (index === 0) {
        ctx.moveTo(point.x, point.y);
      } else {
        ctx.lineTo(point.x, point.y);
      }
    });
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.restore();
  };
  // Arrow mark glyph: the TIP sits exactly at the anchor (up arrow hangs below it, down arrow sits above it).
  const drawShapeArrowMarkGlyph = (
    drawing: ChartDrawing,
    point: { x: number; y: number },
    selected: boolean,
    direction: 'up' | 'down'
  ) => {
    const height = selected ? 22 : 20;
    const width = height * 0.78;
    const sign = direction === 'up' ? 1 : -1;

    ctx.save();
    ctx.translate(point.x, point.y);
    ctx.fillStyle = getDrawingStrokeColor(drawing);
    ctx.strokeStyle = getDrawingStrokeColor(drawing);
    ctx.lineWidth = 1;
    ctx.lineJoin = 'round';
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.lineTo(sign * (width / 2), sign * (height * 0.45));
    ctx.lineTo(sign * (width * 0.2), sign * (height * 0.45));
    ctx.lineTo(sign * (width * 0.2), sign * height);
    ctx.lineTo(sign * (-width * 0.2), sign * height);
    ctx.lineTo(sign * (-width * 0.2), sign * (height * 0.45));
    ctx.lineTo(sign * (-width / 2), sign * (height * 0.45));
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    ctx.restore();
  };
  // Arrow marker: fat solid tapered arrow from the first anchor to the second.
  const drawShapeArrowMarkerArrow = (
    drawing: ChartDrawing,
    from: { x: number; y: number },
    to: { x: number; y: number },
    selected: boolean
  ) => {
    const polygon = getArrowMarkerPolygon(from, to, selected ? drawing.lineWidth + 0.6 : drawing.lineWidth);
    if (!polygon) return;

    ctx.save();
    ctx.fillStyle = getDrawingStrokeColor(drawing);
    ctx.strokeStyle = getDrawingStrokeColor(drawing);
    ctx.lineWidth = 1;
    ctx.lineJoin = 'round';
    ctx.beginPath();
    polygon.forEach((point, index) => {
      if (index === 0) {
        ctx.moveTo(point.x, point.y);
      } else {
        ctx.lineTo(point.x, point.y);
      }
    });
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    ctx.restore();
  };
  const drawShapeDrawing = (
    drawing: ChartDrawing,
    points: Array<{ x: number; y: number }>,
    selected: boolean,
    pending = false
  ) => {
    const [first, second, third] = points;
    if (!first) return;

    const drawSegmentPreview = (from: { x: number; y: number }, to: { x: number; y: number }) => {
      ctx.save();
      ctx.strokeStyle = getDrawingStrokeColor(drawing);
      ctx.lineWidth = selected ? drawing.lineWidth + 0.6 : drawing.lineWidth;
      ctx.lineCap = 'round';
      applyDrawingLineStyle(drawing);
      ctx.beginPath();
      ctx.moveTo(from.x, from.y);
      ctx.lineTo(to.x, to.y);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.restore();
    };

    if (drawing.kind === 'brush' || drawing.kind === 'highlighter') {
      drawShapePath(drawing, points, selected, true);
    } else if (drawing.kind === 'path') {
      drawShapePath(drawing, points, selected, false);
      // Each arrow points along its end segment. A path finished by the old double-click
      // stored its last point twice, so the direction comes from the nearest point that is
      // not on top of the tip.
      const strokeWidth = selected ? drawing.lineWidth + 0.6 : drawing.lineWidth;
      const findTail = (tip: { x: number; y: number }, candidates: Array<{ x: number; y: number }>) =>
        candidates.find((point) => Math.hypot(point.x - tip.x, point.y - tip.y) >= 1);
      if (drawing.leftEnd === 'arrow') {
        const tail = findTail(first, points.slice(1));
        if (tail) drawDrawingOpenArrowEnd(drawing, first, tail, strokeWidth);
      }
      // While placing, a cursor resting on the last placed point gives the preview segment no
      // direction: the arrow sits on that point along the segment before it, as TradingView's.
      const cursor = points[points.length - 1]!;
      const lastPlaced = points[points.length - 2];
      const tip =
        pending && lastPlaced && Math.hypot(cursor.x - lastPlaced.x, cursor.y - lastPlaced.y) < 1
          ? lastPlaced
          : cursor;
      if (drawing.rightEnd === 'arrow') {
        const tail = findTail(tip, points.slice(0, points.indexOf(tip)).reverse());
        if (tail) drawDrawingOpenArrowEnd(drawing, tip, tail, strokeWidth);
      }
    } else if (drawing.kind === 'polyline') {
      if (arePolylinePointsClosed(points)) {
        drawShapePolygon(drawing, points.slice(0, -1), selected);
      } else {
        drawShapePath(drawing, points, selected, false);
      }
    } else if (drawing.kind === 'arrow-mark-up') {
      drawShapeArrowMarkGlyph(drawing, first, selected, 'up');
    } else if (drawing.kind === 'arrow-mark-down') {
      drawShapeArrowMarkGlyph(drawing, first, selected, 'down');
    } else if (drawing.kind === 'arrow-marker' && second) {
      drawShapeArrowMarkerArrow(drawing, first, second, selected);
    } else if (drawing.kind === 'arrow' && second) {
      drawSegmentPreview(first, second);
      drawDrawingArrowEnd(drawing, first, second, drawing.leftEnd);
      drawDrawingArrowEnd(drawing, second, first, drawing.rightEnd);
    } else if (drawing.kind === 'rectangle' && second) {
      drawShapePolygon(drawing, getRectangleCorners(first, second), selected);
    } else if (drawing.kind === 'rotated-rectangle' && second) {
      if (third) {
        drawShapePolygon(drawing, getRotatedRectangleCorners(first, second, third), selected);
      } else {
        drawSegmentPreview(first, second);
      }
    } else if (drawing.kind === 'circle' && second) {
      const radius = Math.hypot(second.x - first.x, second.y - first.y);
      ctx.save();
      ctx.fillStyle = getShapeFillStyle(drawing);
      ctx.strokeStyle = getDrawingStrokeColor(drawing);
      ctx.lineWidth = selected ? drawing.lineWidth + 0.6 : drawing.lineWidth;
      applyDrawingLineStyle(drawing);
      ctx.beginPath();
      ctx.arc(first.x, first.y, Math.max(1, radius), 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.restore();
    } else if (drawing.kind === 'ellipse' && second) {
      if (third) {
        const { centerX, centerY, radiusX, radiusY, rotation } = getEllipseGeometry(first, second, third);
        ctx.save();
        ctx.fillStyle = getShapeFillStyle(drawing);
        ctx.strokeStyle = getDrawingStrokeColor(drawing);
        ctx.lineWidth = selected ? drawing.lineWidth + 0.6 : drawing.lineWidth;
        applyDrawingLineStyle(drawing);
        ctx.beginPath();
        ctx.ellipse(centerX, centerY, radiusX, radiusY, rotation, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.restore();
      } else {
        drawSegmentPreview(first, second);
      }
    } else if (drawing.kind === 'triangle' && second) {
      if (third) {
        drawShapePolygon(drawing, [first, second, third], selected);
      } else {
        drawSegmentPreview(first, second);
      }
    } else if (drawing.kind === 'arc' && second) {
      if (third) {
        const curvePoints = getShapeCurvePoints(drawing.kind, points);
        ctx.save();
        ctx.fillStyle = getShapeFillStyle(drawing);
        ctx.beginPath();
        curvePoints.forEach((point, index) => {
          if (index === 0) {
            ctx.moveTo(point.x, point.y);
          } else {
            ctx.lineTo(point.x, point.y);
          }
        });
        ctx.closePath();
        ctx.fill();
        ctx.restore();
        drawShapePath(drawing, curvePoints, selected, false);
      } else {
        drawSegmentPreview(first, second);
      }
    } else if ((drawing.kind === 'curve' || drawing.kind === 'double-curve') && second) {
      drawShapePath(drawing, getShapeCurvePoints(drawing.kind, points), selected, false);
    }

    if (isFreehandDrawingTool(drawing.kind)) {
      drawDrawingHandle(first, selected);
      const last = points[points.length - 1];
      if (last && last !== first) drawDrawingHandle(last, selected);
    } else {
      // A path being placed shows handles on its placed points only, not at the cursor.
      const handlePoints = pending && drawing.kind === 'path' ? points.slice(0, -1) : points;
      handlePoints.forEach((point) => drawDrawingHandle(point, selected));
    }

    if (drawing.showPriceLabels && !isFreehandDrawingTool(drawing.kind)) {
      drawing.anchors.forEach((anchor, index) => {
        const point = points[index];
        if (!point) return;
        drawingPriceLabels.push({ y: point.y, price: anchor.price, color: drawing.color, selected });
      });
    }

    const connectorStart = first;
    const connectorEnd = points[points.length - 1] ?? { x: first.x + 1, y: first.y };
    const textEnd = connectorStart === connectorEnd ? { x: connectorStart.x + 1, y: connectorStart.y } : connectorEnd;
    drawDrawingText(drawing, connectorStart, textEnd);
    drawDrawingStats(drawing, connectorStart, textEnd, selected);
  };
  const traceTextDrawingRoundedRect = (rect: { x: number; y: number; w: number; h: number }, radius: number) => {
    const r = Math.min(radius, rect.w / 2, rect.h / 2);
    ctx.beginPath();
    ctx.moveTo(rect.x + r, rect.y);
    ctx.lineTo(rect.x + rect.w - r, rect.y);
    ctx.arcTo(rect.x + rect.w, rect.y, rect.x + rect.w, rect.y + r, r);
    ctx.lineTo(rect.x + rect.w, rect.y + rect.h - r);
    ctx.arcTo(rect.x + rect.w, rect.y + rect.h, rect.x + rect.w - r, rect.y + rect.h, r);
    ctx.lineTo(rect.x + r, rect.y + rect.h);
    ctx.arcTo(rect.x, rect.y + rect.h, rect.x, rect.y + rect.h - r, r);
    ctx.lineTo(rect.x, rect.y + r);
    ctx.arcTo(rect.x, rect.y, rect.x + r, rect.y, r);
    ctx.closePath();
  };
  const drawTextDrawing = (drawing: ChartDrawing, points: Array<{ x: number; y: number }>, selected: boolean) => {
    const editor = drawingTextEditor && drawingTextEditor.drawingId === drawing.id ? drawingTextEditor : null;
    const model = getTextDrawingRenderModel(drawing, points, {
      mutedTextColor: theme === 'dark' ? '#787b86' : '#9598a1',
      popupVisible: selected || editor !== null,
      editingCell:
        editor && editor.cellRow !== undefined && editor.cellCol !== undefined
          ? { row: editor.cellRow, col: editor.cellCol }
          : null,
    });

    ctx.save();
    if (drawing.kind === 'image' && model.selectionRect) {
      const rect = model.selectionRect;
      const bitmap = drawing.imageSrc ? getTextDrawingImage(drawing.imageSrc) : null;
      if (bitmap) {
        ctx.save();
        ctx.globalAlpha = clamp(drawing.opacity, 0.1, 1);
        ctx.drawImage(bitmap, rect.x, rect.y, rect.w, rect.h);
        ctx.restore();
      } else {
        ctx.fillStyle = hexToRgba('#787b86', 0.12);
        ctx.fillRect(rect.x, rect.y, rect.w, rect.h);
        ctx.strokeStyle = TEXT_DRAWING_CARD_BORDER;
        ctx.lineWidth = 1;
        ctx.strokeRect(rect.x, rect.y, rect.w, rect.h);
      }
    }
    model.lines.forEach((line) => {
      ctx.strokeStyle = line.color;
      ctx.lineWidth = line.width;
      ctx.setLineDash(line.dash ?? []);
      ctx.beginPath();
      ctx.moveTo(line.start.x, line.start.y);
      ctx.lineTo(line.end.x, line.end.y);
      ctx.stroke();
      ctx.setLineDash([]);
    });
    model.boxes.forEach((box) => {
      if (box.shadow) {
        ctx.save();
        ctx.shadowColor = 'rgba(15, 23, 42, 0.18)';
        ctx.shadowBlur = 10;
        ctx.shadowOffsetY = 2;
      }
      traceTextDrawingRoundedRect(box, box.r);
      if (box.fill) {
        ctx.fillStyle = box.fill;
        ctx.fill();
      }
      if (box.shadow) ctx.restore();
      if (box.stroke) {
        traceTextDrawingRoundedRect(box, box.r);
        ctx.strokeStyle = box.stroke;
        ctx.lineWidth = box.strokeWidth ?? 1;
        ctx.stroke();
      }
    });
    if (model.gridLines.length > 0) {
      ctx.strokeStyle = TEXT_DRAWING_CARD_BORDER;
      ctx.lineWidth = 1;
      ctx.beginPath();
      model.gridLines.forEach((line) => {
        ctx.moveTo(line.start.x, line.start.y);
        ctx.lineTo(line.end.x, line.end.y);
      });
      ctx.stroke();
    }
    model.polygons.forEach((polygon) => {
      if (polygon.points.length < 3) return;
      ctx.beginPath();
      polygon.points.forEach((point, index) => {
        if (index === 0) ctx.moveTo(point.x, point.y);
        else ctx.lineTo(point.x, point.y);
      });
      ctx.closePath();
      if (polygon.fill) {
        ctx.fillStyle = polygon.fill;
        ctx.fill();
      }
      if (polygon.stroke) {
        ctx.strokeStyle = polygon.stroke;
        ctx.lineWidth = 1;
        ctx.stroke();
      }
    });
    model.circles.forEach((circle) => {
      ctx.beginPath();
      ctx.arc(circle.x, circle.y, circle.r, 0, Math.PI * 2);
      if (circle.fill) {
        ctx.fillStyle = circle.fill;
        ctx.fill();
      }
      if (circle.stroke) {
        ctx.strokeStyle = circle.stroke;
        ctx.lineWidth = circle.strokeWidth ?? 1;
        ctx.stroke();
      }
    });
    model.images.forEach((img) => {
      const bitmap = getTextDrawingImage(img.src);
      if (bitmap) {
        ctx.drawImage(bitmap, img.x, img.y, img.w, img.h);
      } else if (img.fallbackText) {
        // Twemoji SVG not decoded yet — show the native glyph for this frame.
        ctx.font = img.fallbackFont ?? ctx.font;
        ctx.fillStyle = img.fallbackColor ?? '#000000';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(img.fallbackText, img.x + img.w / 2, img.y + img.h / 2);
        ctx.textAlign = 'left';
        ctx.textBaseline = 'alphabetic';
      }
    });
    model.texts.forEach((block, index) => {
      // The inline textarea overlay replaces this block while editing.
      if (editor && model.editorTextIndex === index) return;
      if (block.placeholder && !selected && !editor) return;
      ctx.font = block.font;
      ctx.fillStyle = block.color;
      ctx.textAlign = block.align === 'center' ? 'center' : 'left';
      ctx.textBaseline = 'alphabetic';
      block.lines.forEach((line, lineIndex) => {
        ctx.fillText(line, block.x, block.y + lineIndex * block.lineHeight + block.lineHeight * 0.78);
      });
      ctx.textAlign = 'left';
    });
    if ((selected || editor) && model.selectionRect) {
      const outline = {
        x: model.selectionRect.x - 3,
        y: model.selectionRect.y - 3,
        w: model.selectionRect.w + 6,
        h: model.selectionRect.h + 6,
      };
      traceTextDrawingRoundedRect(outline, 5);
      ctx.strokeStyle = DRAWING_DEFAULT_COLOR;
      ctx.lineWidth = 1;
      ctx.stroke();
    }
    ctx.restore();

    points.forEach((point) => drawDrawingHandle(point, selected));
  };
  const forecastPillTextColor = theme === 'dark' ? '#150f23' : '#ffffff';
  const drawForecastPill = (
    lines: string[],
    centerX: number,
    edgeY: number,
    background: string,
    placement: 'above' | 'below',
    textColor = forecastPillTextColor
  ) => {
    if (lines.length === 0) return null;

    ctx.save();
    ctx.font = getCanvasFont(11);
    const paddingX = 8;
    const paddingY = 5;
    const lineHeight = 14;
    const pillWidth = Math.max(...lines.map((line) => ctx.measureText(line).width)) + paddingX * 2;
    const pillHeight = lines.length * lineHeight + paddingY * 2;
    const pillX = clamp(centerX - pillWidth / 2, chartArea.left + 4, chartArea.left + chartArea.width - pillWidth - 4);
    const pillY = placement === 'above' ? edgeY - pillHeight - 6 : edgeY + 6;

    ctx.beginPath();
    if (typeof ctx.roundRect === 'function') {
      ctx.roundRect(pillX, pillY, pillWidth, pillHeight, 4);
    } else {
      ctx.rect(pillX, pillY, pillWidth, pillHeight);
    }
    ctx.fillStyle = background;
    ctx.fill();
    ctx.fillStyle = textColor;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    lines.forEach((line, index) => {
      ctx.fillText(line, pillX + pillWidth / 2, pillY + paddingY + lineHeight * index + lineHeight / 2);
    });
    ctx.restore();

    return { x: pillX, y: pillY, width: pillWidth, height: pillHeight };
  };
  const formatForecastDate = (ms: number) => {
    const date = new Date(ms);
    const datePart = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(
      date.getDate()
    ).padStart(2, '0')}`;
    if (isDailyPlusTimeframe(timeframe)) return datePart;

    return `${datePart} ${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
  };
  const drawForecastCandle = (
    centerX: number,
    bar: { open: number; high: number; low: number; close: number },
    width: number,
    bullColor: string,
    bearColor: string,
    alpha: number,
    hollow: boolean
  ) => {
    const isBullish = bar.close >= bar.open;
    const color = isBullish ? bullColor : bearColor;
    const highY = priceToY(bar.high);
    const lowY = priceToY(bar.low);
    const openY = priceToY(bar.open);
    const closeY = priceToY(bar.close);
    const bodyTop = Math.min(openY, closeY);
    const bodyHeight = Math.max(1, Math.abs(closeY - openY));

    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.strokeStyle = color;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(centerX, highY);
    ctx.lineTo(centerX, lowY);
    ctx.stroke();
    if (hollow) {
      ctx.fillStyle = hexToRgba(color.startsWith('#') ? color : DRAWING_DEFAULT_COLOR, 0.24);
      ctx.fillRect(centerX - width / 2, bodyTop, width, bodyHeight);
      ctx.strokeRect(centerX - width / 2, bodyTop, width, bodyHeight);
    } else {
      ctx.fillStyle = color;
      ctx.fillRect(centerX - width / 2, bodyTop, width, bodyHeight);
    }
    ctx.restore();
  };
  const drawPositionDrawing = (drawing: ChartDrawing, points: Array<{ x: number; y: number }>, selected: boolean) => {
    const [entry, entryEnd, target, stop] = points;
    const entryAnchor = drawing.anchors[0];
    const targetAnchor = drawing.anchors[2];
    const stopAnchor = drawing.anchors[3];
    if (!entry || !entryEnd || !target || !stop || !entryAnchor || !targetAnchor || !stopAnchor) return;

    const isLong = drawing.kind === 'long-position';
    const left = Math.min(entry.x, entryEnd.x);
    const right = Math.max(entry.x, entryEnd.x);
    const zoneWidth = Math.max(1, right - left);

    ctx.save();
    ctx.fillStyle = palette.greenSoft;
    ctx.fillRect(left, Math.min(entry.y, target.y), zoneWidth, Math.max(1, Math.abs(target.y - entry.y)));
    ctx.fillStyle = palette.redSoft;
    ctx.fillRect(left, Math.min(entry.y, stop.y), zoneWidth, Math.max(1, Math.abs(stop.y - entry.y)));

    ctx.lineWidth = selected ? drawing.lineWidth + 0.6 : drawing.lineWidth;
    ctx.strokeStyle = hexToRgba(FIB_DEFAULT_TREND_COLOR, Math.min(1, drawing.opacity + 0.1));
    ctx.beginPath();
    ctx.moveTo(left, entry.y);
    ctx.lineTo(right, entry.y);
    ctx.stroke();
    ctx.lineWidth = 1.4;
    ctx.strokeStyle = palette.green;
    ctx.beginPath();
    ctx.moveTo(left, target.y);
    ctx.lineTo(right, target.y);
    ctx.stroke();
    ctx.strokeStyle = palette.red;
    ctx.beginPath();
    ctx.moveTo(left, stop.y);
    ctx.lineTo(right, stop.y);
    ctx.stroke();
    ctx.restore();

    const targetDelta = Math.abs(targetAnchor.price - entryAnchor.price);
    const stopDelta = Math.abs(entryAnchor.price - stopAnchor.price);
    const qty = stopDelta > 0 ? POSITION_RISK_AMOUNT / stopDelta : 0;
    const ratio = stopDelta > 0 ? targetDelta / stopDelta : 0;
    const lastClose = candles[candles.length - 1]?.close ?? entryAnchor.price;
    const openPnl = (lastClose - entryAnchor.price) * qty * (isLong ? 1 : -1);
    const centerX = (left + right) / 2;

    if (selected) {
      const targetPercent = entryAnchor.price !== 0 ? (targetDelta / entryAnchor.price) * 100 : 0;
      const stopPercent = entryAnchor.price !== 0 ? (stopDelta / entryAnchor.price) * 100 : 0;
      const targetTicks = Math.round(targetDelta / POSITION_PRICE_TICK).toLocaleString();
      const stopTicks = Math.round(stopDelta / POSITION_PRICE_TICK).toLocaleString();
      const zoneTop = Math.min(target.y, stop.y);
      const zoneBottom = Math.max(target.y, stop.y);

      drawForecastPill(
        [`Target: ${formatValue(targetDelta)} (${targetPercent.toFixed(2)}%) ${targetTicks}, Amount: ${formatValue(
          qty * targetDelta
        )}`],
        centerX,
        isLong ? zoneTop : zoneBottom,
        palette.green,
        isLong ? 'above' : 'below'
      );
      drawForecastPill(
        [`Stop: ${formatValue(stopDelta)} (${stopPercent.toFixed(2)}%) ${stopTicks}, Amount: ${formatValue(
          qty * stopDelta
        )}`],
        centerX,
        isLong ? zoneBottom : zoneTop,
        palette.red,
        isLong ? 'below' : 'above'
      );
      drawForecastPill(
        [`Open PnL: ${formatValue(openPnl)}, Qty: ${formatPositionQty(qty)}`, `Risk/reward ratio: ${ratio.toFixed(2)}`],
        centerX,
        entry.y,
        openPnl >= 0 ? palette.green : palette.red,
        'below'
      );

      drawingPriceLabels.push({ y: entry.y, price: entryAnchor.price, color: FIB_DEFAULT_TREND_COLOR, selected });
      drawingPriceLabels.push({ y: target.y, price: targetAnchor.price, color: palette.green, selected });
      drawingPriceLabels.push({ y: stop.y, price: stopAnchor.price, color: palette.red, selected });
    }

    points.forEach((point) => drawDrawingHandle(point, selected));
  };
  const drawForecastArrowDrawing = (
    drawing: ChartDrawing,
    points: Array<{ x: number; y: number }>,
    selected: boolean
  ) => {
    const [start, end] = points;
    const startAnchor = drawing.anchors[0];
    const endAnchor = drawing.anchors[1] ?? startAnchor;
    if (!start || !end || !startAnchor || !endAnchor) return;

    const curve = sampleForecastCurve(start, end);
    ctx.save();
    ctx.strokeStyle = getDrawingStrokeColor(drawing);
    ctx.lineWidth = selected ? drawing.lineWidth + 0.6 : drawing.lineWidth;
    applyDrawingLineStyle(drawing);
    ctx.beginPath();
    curve.forEach((point, index) => {
      if (index === 0) {
        ctx.moveTo(point.x, point.y);
      } else {
        ctx.lineTo(point.x, point.y);
      }
    });
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.fillStyle = getDrawingStrokeColor(drawing);
    [start, end].forEach((point) => {
      ctx.beginPath();
      ctx.arc(point.x, point.y, 2.6, 0, Math.PI * 2);
      ctx.fill();
    });
    ctx.restore();

    drawForecastPill(
      [formatValue(startAnchor.price), formatForecastDate(timeForDrawingAnchor(startAnchor))],
      start.x,
      start.y,
      drawing.color,
      'below',
      '#ffffff'
    );

    const priceDelta = endAnchor.price - startAnchor.price;
    const percentDelta = startAnchor.price !== 0 ? (priceDelta / startAnchor.price) * 100 : 0;
    const startIndex = logicalIndexForDrawingAnchor(startAnchor);
    const endIndex = logicalIndexForDrawingAnchor(endAnchor);
    const timeDelta = Math.abs(timeForDrawingAnchor(endAnchor) - timeForDrawingAnchor(startAnchor));
    const dayCount = Math.round(timeDelta / 86_400_000);
    const barCount = Math.round(Math.abs(endIndex - startIndex));
    const durationText = dayCount >= 1 ? `${dayCount}d` : `${barCount} bars`;
    const sign = priceDelta >= 0 ? '' : '-';
    const targetPill = drawForecastPill(
      [
        `${sign}${formatValue(Math.abs(priceDelta))} (${percentDelta.toFixed(2)}%) in ${durationText}`,
        `${formatValue(endAnchor.price)} · ${formatForecastDate(timeForDrawingAnchor(endAnchor))}`,
      ],
      end.x,
      end.y,
      drawing.color,
      'above',
      '#ffffff'
    );

    const lastIndex = candles.length - 1;
    if (endIndex <= lastIndex + 0.0001 && lastIndex >= 0) {
      const fromIndex = Math.max(0, Math.ceil(Math.min(startIndex, endIndex)));
      const toIndex = Math.min(lastIndex, Math.floor(Math.max(startIndex, endIndex)));
      const isUp = endAnchor.price >= startAnchor.price;
      let reached = false;
      for (let index = fromIndex; index <= toIndex; index += 1) {
        const candle = candles[index];
        if (!candle) continue;
        if (isUp ? candle.high >= endAnchor.price : candle.low <= endAnchor.price) {
          reached = true;
          break;
        }
      }
      const badgeEdgeY = (targetPill ? targetPill.y : end.y) - 4;
      drawForecastPill([reached ? 'SUCCESS' : 'FAILURE'], end.x, badgeEdgeY, reached ? palette.green : palette.red, 'above');
    }

    points.forEach((point) => drawDrawingHandle(point, selected));
  };
  const drawBarsPatternDrawing = (
    drawing: ChartDrawing,
    points: Array<{ x: number; y: number }>,
    selected: boolean
  ) => {
    const [start, end] = points;
    const firstAnchor = drawing.anchors[0];
    const secondAnchor = drawing.anchors[1];
    if (!start || !end || !firstAnchor || !secondAnchor) return;

    const firstIndex = logicalIndexForDrawingAnchor(firstAnchor);
    const secondIndex = logicalIndexForDrawingAnchor(secondAnchor);
    const baseAnchor = firstIndex <= secondIndex ? firstAnchor : secondAnchor;
    const bars =
      drawing.patternBars && drawing.patternBars.length > 0
        ? drawing.patternBars
        : captureBarsPatternData(
            candles,
            drawing.anchors.map((anchor) => ({ ...anchor, logicalIndex: logicalIndexForDrawingAnchor(anchor) }))
          );
    const leftX = Math.min(start.x, end.x);
    const rightX = Math.max(start.x, end.x);

    if (bars.length === 0) {
      ctx.save();
      ctx.strokeStyle = hexToRgba(drawing.color, drawing.opacity * 0.6);
      ctx.setLineDash([4, 3]);
      ctx.beginPath();
      ctx.moveTo(start.x, start.y);
      ctx.lineTo(end.x, end.y);
      ctx.stroke();
      ctx.restore();
    } else {
      const step = (rightX - leftX) / bars.length;
      const barWidth = clamp(step * 0.64, 1, 12);
      bars.forEach((bar, index) => {
        drawForecastCandle(
          leftX + step * (index + 0.5),
          {
            open: baseAnchor.price + bar.open,
            high: baseAnchor.price + bar.high,
            low: baseAnchor.price + bar.low,
            close: baseAnchor.price + bar.close,
          },
          barWidth,
          drawing.color,
          drawing.color,
          Math.min(1, drawing.opacity + 0.1),
          true
        );
      });
    }

    points.forEach((point) => drawDrawingHandle(point, selected));
  };
  const drawGhostFeedDrawing = (
    drawing: ChartDrawing,
    points: Array<{ x: number; y: number }>,
    selected: boolean
  ) => {
    const ghostCandles = buildGhostFeedCandles(
      drawing.anchors.map((anchor) => ({ ...anchor, logicalIndex: logicalIndexForDrawingAnchor(anchor) })),
      drawing.seed ?? 7
    );
    const ghostWidth = clamp(candleSpacing * 0.64, 1, 12);

    ghostCandles.forEach((bar) => {
      drawForecastCandle(xForIndex(bar.logicalIndex), bar, ghostWidth, palette.green, palette.red, 0.45, false);
    });

    ctx.save();
    ctx.strokeStyle = hexToRgba(FIB_DEFAULT_TREND_COLOR, selected ? 0.9 : 0.55);
    ctx.lineWidth = 1;
    ctx.beginPath();
    points.forEach((point, index) => {
      if (index === 0) {
        ctx.moveTo(point.x, point.y);
      } else {
        ctx.lineTo(point.x, point.y);
      }
    });
    ctx.stroke();
    ctx.restore();

    points.forEach((point) => drawDrawingHandle(point, selected));
  };
  const drawProjectionDrawing = (
    drawing: ChartDrawing,
    points: Array<{ x: number; y: number }>,
    selected: boolean
  ) => {
    const [apex, first, second] = points;
    if (!apex || !first) return;

    ctx.save();
    if (!second) {
      ctx.strokeStyle = hexToRgba(drawing.color, drawing.opacity * 0.7);
      ctx.setLineDash([4, 3]);
      ctx.beginPath();
      ctx.moveTo(apex.x, apex.y);
      ctx.lineTo(first.x, first.y);
      ctx.stroke();
      ctx.restore();
      points.forEach((point) => drawDrawingHandle(point, selected));
      return;
    }

    const polygon = buildProjectionSectorPolygon(apex, first, second);
    ctx.fillStyle = hexToRgba(drawing.color, clamp(drawing.opacity * 0.16, 0.05, 0.4));
    ctx.beginPath();
    polygon.forEach((point, index) => {
      if (index === 0) {
        ctx.moveTo(point.x, point.y);
      } else {
        ctx.lineTo(point.x, point.y);
      }
    });
    ctx.closePath();
    ctx.fill();

    ctx.strokeStyle = getDrawingStrokeColor(drawing);
    ctx.lineWidth = selected ? drawing.lineWidth + 0.6 : drawing.lineWidth;
    applyDrawingLineStyle(drawing);
    ctx.beginPath();
    polygon.forEach((point, index) => {
      if (index === 0) {
        ctx.moveTo(point.x, point.y);
      } else {
        ctx.lineTo(point.x, point.y);
      }
    });
    ctx.closePath();
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.restore();

    points.forEach((point) => drawDrawingHandle(point, selected));
  };
  const drawAnchoredVwapDrawing = (
    drawing: ChartDrawing,
    points: Array<{ x: number; y: number }>,
    selected: boolean
  ) => {
    const anchor = drawing.anchors[0];
    const anchorPoint = points[0];
    if (!anchor || !anchorPoint) return;

    const series = computeAnchoredVwap(candles, logicalIndexForDrawingAnchor(anchor));
    ctx.save();
    ctx.strokeStyle = getDrawingStrokeColor(drawing);
    ctx.lineWidth = selected ? drawing.lineWidth + 0.6 : drawing.lineWidth;
    applyDrawingLineStyle(drawing);
    ctx.beginPath();
    series.forEach((sample, index) => {
      const x = xForIndex(sample.logicalIndex);
      const y = priceToY(sample.value);
      if (index === 0) {
        ctx.moveTo(x, y);
      } else {
        ctx.lineTo(x, y);
      }
    });
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.fillStyle = getDrawingStrokeColor(drawing);
    ctx.beginPath();
    ctx.arc(anchorPoint.x, anchorPoint.y, 2.6, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    points.forEach((point) => drawDrawingHandle(point, selected));
  };
  const drawVolumeProfileDrawing = (
    drawing: ChartDrawing,
    points: Array<{ x: number; y: number }>,
    selected: boolean
  ) => {
    const firstAnchor = drawing.anchors[0];
    if (!firstAnchor || points.length === 0) return;

    const anchoredToEnd = drawing.kind === 'anchored-volume-profile';
    const secondAnchor = anchoredToEnd ? null : drawing.anchors[1];
    if (!anchoredToEnd && !secondAnchor) return;

    const fromIndex = logicalIndexForDrawingAnchor(firstAnchor);
    const toIndex = anchoredToEnd ? candles.length - 1 : logicalIndexForDrawingAnchor(secondAnchor!);
    const profile = computeVolumeProfile(candles, fromIndex, toIndex);
    const leftX = anchoredToEnd
      ? points[0]!.x
      : Math.min(points[0]!.x, points[1]!.x);
    const rightX = anchoredToEnd
      ? xForIndex(candles.length - 1) + candleSpacing / 2
      : Math.max(points[0]!.x, points[1]!.x);

    ctx.save();
    ctx.strokeStyle = hexToRgba(FIB_DEFAULT_TREND_COLOR, 0.7);
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(leftX, chartArea.top);
    ctx.lineTo(leftX, chartArea.top + chartArea.height);
    if (!anchoredToEnd) {
      ctx.moveTo(rightX, chartArea.top);
      ctx.lineTo(rightX, chartArea.top + chartArea.height);
    }
    ctx.stroke();

    if (profile && rightX - leftX > 2) {
      const topY = priceToY(profile.maxPrice);
      const bottomY = priceToY(profile.minPrice);
      if (!anchoredToEnd) {
        ctx.strokeStyle = hexToRgba(drawing.color, 0.35);
        ctx.strokeRect(leftX, topY, rightX - leftX, bottomY - topY);
      }

      profile.rows.forEach((row, index) => {
        const rowTotal = row.upVolume + row.downVolume;
        if (rowTotal <= 0) return;

        const rowTop = priceToY(row.priceHigh);
        const rowBottom = priceToY(row.priceLow);
        const rowHeight = Math.max(1, rowBottom - rowTop - 1);
        const rowWidth = (rowTotal / profile.maxRowVolume) * (rightX - leftX);
        const upWidth = rowWidth * (row.upVolume / rowTotal);
        const inValueArea = index >= profile.valueAreaLow && index <= profile.valueAreaHigh;
        const alpha = inValueArea ? 0.5 : 0.24;

        ctx.fillStyle = hexToRgba(palette.green, alpha);
        ctx.fillRect(leftX, rowTop, upWidth, rowHeight);
        ctx.fillStyle = hexToRgba(palette.red, alpha);
        ctx.fillRect(leftX + upWidth, rowTop, rowWidth - upWidth, rowHeight);
      });

      const pocRow = profile.rows[profile.pocIndex]!;
      const pocY = priceToY((pocRow.priceLow + pocRow.priceHigh) / 2);
      ctx.strokeStyle = palette.ma;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(leftX, pocY);
      ctx.lineTo(rightX, pocY);
      ctx.stroke();
    }
    ctx.restore();

    points.forEach((point) => drawDrawingHandle(point, selected));
  };
  const drawMeasureArrowHead = (
    tip: { x: number; y: number },
    angle: number,
    color: string
  ) => {
    const size = 8;
    ctx.save();
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.moveTo(tip.x, tip.y);
    ctx.lineTo(tip.x - Math.cos(angle - Math.PI / 6) * size, tip.y - Math.sin(angle - Math.PI / 6) * size);
    ctx.lineTo(tip.x - Math.cos(angle + Math.PI / 6) * size, tip.y - Math.sin(angle + Math.PI / 6) * size);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  };
  const drawMeasureLabel = (
    lines: string[],
    centerX: number,
    edgeY: number,
    placement: 'above' | 'below',
    color: string,
    variant: 'default' | 'measure' = 'default'
  ) => {
    if (lines.length === 0) return;

    ctx.save();
    ctx.font = getCanvasFont(variant === 'measure' ? 12 : 11);
    const paddingX = 9;
    const paddingY = 6;
    const lineHeight = 15;
    const labelWidth = Math.max(...lines.map((line) => ctx.measureText(line).width)) + paddingX * 2;
    const labelHeight = lines.length * lineHeight + paddingY * 2;
    const labelX = clamp(centerX - labelWidth / 2, chartArea.left + 4, chartArea.left + chartArea.width - labelWidth - 4);
    const labelY = clamp(
      placement === 'above' ? edgeY - labelHeight - 8 : edgeY + 8,
      chartArea.top + 4,
      chartArea.top + chartArea.height - labelHeight - 4
    );

    ctx.beginPath();
    if (typeof ctx.roundRect === 'function') {
      ctx.roundRect(labelX, labelY, labelWidth, labelHeight, 4);
    } else {
      ctx.rect(labelX, labelY, labelWidth, labelHeight);
    }
    ctx.fillStyle =
      variant === 'measure'
        ? hexToRgba(color, 0.96)
        : theme === 'dark'
          ? 'rgba(15, 23, 42, 0.86)'
          : 'rgba(255, 255, 255, 0.94)';
    ctx.fill();
    if (variant === 'default') {
      ctx.strokeStyle = hexToRgba(color, 0.72);
      ctx.lineWidth = 1;
      ctx.stroke();
    }
    ctx.fillStyle = variant === 'measure' ? '#ffffff' : theme === 'dark' ? '#f8fafc' : '#1f2937';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    lines.forEach((line, index) => {
      ctx.fillText(line, labelX + labelWidth / 2, labelY + paddingY + lineHeight * index + lineHeight / 2);
    });
    ctx.restore();
  };
  const drawMeasureDrawing = (drawing: ChartDrawing, points: Array<{ x: number; y: number }>, selected: boolean) => {
    const [start, end] = points;
    const startAnchor = drawing.anchors[0];
    const endAnchor = drawing.anchors[1];
    if (!start || !end || !startAnchor || !endAnchor) return;

    const left = Math.min(start.x, end.x);
    const right = Math.max(start.x, end.x);
    const top = Math.min(start.y, end.y);
    const bottom = Math.max(start.y, end.y);
    const centerX = (left + right) / 2;
    const centerY = (top + bottom) / 2;
    const fullMeasure = isMeasureDrawingTool(drawing.kind);
    // Measure tints its body by direction (blue up / red down) like TradingView; the other range
    // tools keep their own color. Axis labels below stay drawing.color so they read blue either way.
    const measureBodyColor = fullMeasure
      ? endAnchor.price >= startAnchor.price
        ? MEASURE_UP_COLOR
        : MEASURE_DOWN_COLOR
      : drawing.color;
    const strokeColor = fullMeasure ? hexToRgba(measureBodyColor, drawing.opacity) : getDrawingStrokeColor(drawing);
    const includesPrice = drawing.kind === 'price-range' || drawing.kind === 'date-price-range' || fullMeasure;
    const includesTime = drawing.kind === 'date-range' || drawing.kind === 'date-price-range' || fullMeasure;

    ctx.save();
    ctx.fillStyle = hexToRgba(measureBodyColor, fullMeasure ? 0.18 : 0.12);
    ctx.fillRect(left, top, Math.max(1, right - left), Math.max(1, bottom - top));
    ctx.strokeStyle = strokeColor;
    ctx.lineWidth = selected ? drawing.lineWidth + 0.6 : drawing.lineWidth;
    applyDrawingLineStyle(drawing);

    if (includesPrice) {
      if (drawing.kind === 'price-range') {
        ctx.beginPath();
        ctx.moveTo(left, start.y);
        ctx.lineTo(right, start.y);
        ctx.moveTo(left, end.y);
        ctx.lineTo(right, end.y);
        ctx.stroke();
      }
      ctx.beginPath();
      ctx.moveTo(centerX, start.y);
      ctx.lineTo(centerX, end.y);
      ctx.stroke();
      drawMeasureArrowHead({ x: centerX, y: end.y }, end.y >= start.y ? Math.PI / 2 : -Math.PI / 2, strokeColor);
    }
    if (includesTime) {
      if (drawing.kind === 'date-range') {
        ctx.beginPath();
        ctx.moveTo(start.x, top);
        ctx.lineTo(start.x, bottom);
        ctx.moveTo(end.x, top);
        ctx.lineTo(end.x, bottom);
        ctx.stroke();
      }
      ctx.beginPath();
      ctx.moveTo(start.x, centerY);
      ctx.lineTo(end.x, centerY);
      ctx.stroke();
      drawMeasureArrowHead({ x: end.x, y: centerY }, end.x >= start.x ? 0 : Math.PI, strokeColor);
    }
    ctx.setLineDash([]);
    ctx.restore();

    const priceDelta = endAnchor.price - startAnchor.price;
    const percentDelta = startAnchor.price !== 0 ? (priceDelta / startAnchor.price) * 100 : 0;
    const priceSign = priceDelta >= 0 ? '' : '-';
    const startIndex = logicalIndexForDrawingAnchor(startAnchor);
    const endIndex = logicalIndexForDrawingAnchor(endAnchor);
    const signedTimeDelta = timeForDrawingAnchor(endAnchor) - timeForDrawingAnchor(startAnchor);
    // Measure keeps the sign on ticks/bars/duration (negative on a down or backwards drag) to match
    // TradingView; the other range tools keep reporting absolute spans.
    const tickCount = Math.round(Math.abs(priceDelta) / POSITION_PRICE_TICK);
    const ticks = `${fullMeasure && priceDelta < 0 ? '-' : ''}${tickCount.toLocaleString()}`;
    const barsDelta = fullMeasure ? Math.round(endIndex - startIndex) : Math.round(Math.abs(endIndex - startIndex));
    const timeDelta = Math.abs(signedTimeDelta);
    const dayCount = Math.floor(timeDelta / 86_400_000);
    const hourCount = Math.floor((timeDelta % 86_400_000) / 3_600_000);
    const minuteCount = Math.round((timeDelta % 3_600_000) / 60_000);
    const durationCore =
      dayCount >= 1 ? `${dayCount}d` : hourCount >= 1 ? `${hourCount}h ${minuteCount}m` : `${minuteCount}m`;
    const durationText = `${fullMeasure && signedTimeDelta < 0 ? '-' : ''}${durationCore}`;
    const volumeFrom = clamp(Math.ceil(Math.min(startIndex, endIndex)), 0, candles.length - 1);
    const volumeTo = clamp(Math.floor(Math.max(startIndex, endIndex)), 0, candles.length - 1);
    let rangeVolume = 0;
    for (let index = volumeFrom; index <= volumeTo; index += 1) {
      rangeVolume += candles[index]?.volume ?? 0;
    }

    const priceLine = `${priceSign}${formatValue(Math.abs(priceDelta))} (${percentDelta.toFixed(2)}%) ${ticks}`;
    const dateLine = `${barsDelta} bars, ${durationText}`;
    const volumeLine = `Vol ${formatCompact(rangeVolume)}`;
    const labelLines =
      drawing.kind === 'price-range'
        ? [priceLine]
        : drawing.kind === 'date-range'
          ? [dateLine, volumeLine]
          : [priceLine, dateLine, volumeLine];
    const placement: 'above' | 'below' = end.y <= start.y ? 'above' : 'below';
    drawMeasureLabel(
      labelLines,
      centerX,
      placement === 'above' ? top : bottom,
      placement,
      measureBodyColor,
      fullMeasure ? 'measure' : 'default'
    );

    if (fullMeasure) {
      drawingPriceLabels.push(
        { y: start.y, price: startAnchor.price, color: drawing.color, selected: true },
        { y: end.y, price: endAnchor.price, color: drawing.color, selected: true }
      );
      drawingTimeLabels.push(
        { x: start.x, time: timeForDrawingAnchor(startAnchor), color: drawing.color },
        { x: end.x, time: timeForDrawingAnchor(endAnchor), color: drawing.color }
      );
    }

    points.forEach((point) => drawDrawingHandle(point, selected));
  };
  const drawForecastDrawing = (drawing: ChartDrawing, points: Array<{ x: number; y: number }>, selected: boolean) => {
    if (isPositionDrawingTool(drawing.kind)) {
      drawPositionDrawing(drawing, points, selected);
    } else if (drawing.kind === 'forecast') {
      drawForecastArrowDrawing(drawing, points, selected);
    } else if (drawing.kind === 'bars-pattern') {
      drawBarsPatternDrawing(drawing, points, selected);
    } else if (drawing.kind === 'ghost-feed') {
      drawGhostFeedDrawing(drawing, points, selected);
    } else if (drawing.kind === 'projection') {
      drawProjectionDrawing(drawing, points, selected);
    } else if (drawing.kind === 'anchored-vwap') {
      drawAnchoredVwapDrawing(drawing, points, selected);
    } else if (drawing.kind === 'fixed-volume-profile' || drawing.kind === 'anchored-volume-profile') {
      drawVolumeProfileDrawing(drawing, points, selected);
    } else if (
      drawing.kind === 'price-range' ||
      drawing.kind === 'date-range' ||
      drawing.kind === 'date-price-range'
    ) {
      drawMeasureDrawing(drawing, points, selected);
    }
  };
  // A regression trend's fit, projected. Recomputed on every paint from the pane's candles, so a
  // forming bar moves it live; nothing is written back to the stored anchors.
  const getRegressionTrendModel = (drawing: ChartDrawing) => {
    const [firstAnchor, secondAnchor] = drawing.anchors;
    if (!firstAnchor || !secondAnchor) return null;
    const regression = computeRegressionTrend(
      candles,
      logicalIndexForDrawingAnchor(firstAnchor),
      logicalIndexForDrawingAnchor(secondAnchor)
    );
    if (!regression) return null;

    const band = REGRESSION_TREND_DEVIATION * regression.deviation;
    const at = (index: number, price: number) => pointForDrawingAnchor({ logicalIndex: index + 0.5, price });
    const { startIndex, endIndex, startPrice, endPrice } = regression;
    return {
      regression,
      screen: getRegressionTrendScreenModel(
        {
          base: [at(startIndex, startPrice), at(endIndex, endPrice)],
          up: [at(startIndex, startPrice + band), at(endIndex, endPrice + band)],
          down: [at(startIndex, startPrice - band), at(endIndex, endPrice - band)],
        },
        drawing.extend,
        chartArea
      ),
    };
  };
  // TradingView prints Pearson's R with its alphabetic baseline this far below the lower line's
  // left end (measured in its recording).
  const REGRESSION_PEARSON_BASELINE_OFFSET = 21;
  const drawRegressionTrendDrawing = (
    drawing: ChartDrawing,
    points: Array<{ x: number; y: number }>,
    selected: boolean
  ) => {
    const model = getRegressionTrendModel(drawing);
    if (!model) {
      points.forEach((point) => drawDrawingHandle(point, selected));
      return;
    }
    const { regression, screen } = model;
    const strokeSegment = (segment: { start: { x: number; y: number }; end: { x: number; y: number } }) => {
      ctx.beginPath();
      ctx.moveTo(segment.start.x, segment.start.y);
      ctx.lineTo(segment.end.x, segment.end.y);
      ctx.stroke();
    };
    const fillPolygon = (polygon: Array<{ x: number; y: number }>, color: string) => {
      ctx.fillStyle = color;
      ctx.beginPath();
      polygon.forEach((point, index) => (index === 0 ? ctx.moveTo(point.x, point.y) : ctx.lineTo(point.x, point.y)));
      ctx.closePath();
      ctx.fill();
    };

    ctx.save();
    // TradingView fills the upper band in the line colour and the lower band in the base
    // line's red, both at the drawing's transparency (70 by default, so 30% opacity).
    if (drawing.fillBackground) {
      const fillAlpha = clamp(1 - drawing.backgroundTransparency / 100, 0, 1) * drawing.opacity;
      fillPolygon(screen.upperFill, hexToRgba(drawing.color, fillAlpha));
      fillPolygon(screen.lowerFill, hexToRgba(palette.red, fillAlpha));
    }
    ctx.strokeStyle = getDrawingStrokeColor(drawing);
    ctx.lineWidth = drawing.lineWidth;
    applyDrawingLineStyle(drawing);
    strokeSegment(screen.up);
    strokeSegment(screen.down);
    ctx.strokeStyle = hexToRgba(palette.red, drawing.opacity);
    ctx.lineWidth = 1;
    ctx.setLineDash(DRAWING_TV_DASH_PATTERN);
    strokeSegment(screen.base);
    ctx.setLineDash([]);

    // Pearson's R, unrounded as TradingView prints it, centred under the lower line's start.
    ctx.font = getCanvasFont(12);
    ctx.fillStyle = getDrawingStrokeColor(drawing);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'alphabetic';
    ctx.fillText(
      String(regression.pearson),
      screen.baseStart.x,
      screen.downStart.y + REGRESSION_PEARSON_BASELINE_OFFSET
    );
    ctx.restore();

    if (selected) {
      drawDrawingMinorHandle(screen.upStart);
      drawDrawingMinorHandle(screen.upEnd);
    }
    drawDrawingHandle(screen.baseStart, selected);
    drawDrawingHandle(screen.baseEnd, selected);

    if (drawing.showPriceLabels || selected) {
      drawingPriceLabels.push({ y: screen.baseStart.y, price: regression.startPrice, color: drawing.color, selected });
      drawingPriceLabels.push({ y: screen.baseEnd.y, price: regression.endPrice, color: drawing.color, selected });
    }
  };
  // While a regression trend is being placed TradingView shows no channel yet: a grey guide down
  // the pane at each bar, a grey segment between the two points, and the two handles. The anchors
  // are bar indices, so each point moves to its bar's centre.
  const drawRegressionTrendPlacement = (anchorPoints: Array<{ x: number; y: number }>) => {
    const points = anchorPoints.map((point) => ({ x: point.x + candleSpacing / 2, y: point.y }));
    ctx.save();
    ctx.strokeStyle = palette.text;
    ctx.lineWidth = 1;
    ctx.setLineDash([]);
    ctx.beginPath();
    points.forEach((point) => {
      const x = Math.round(point.x) + 0.5;
      ctx.moveTo(x, chartArea.top);
      ctx.lineTo(x, chartArea.top + chartArea.height);
    });
    if (points[0] && points[1]) {
      ctx.moveTo(points[0].x, points[0].y);
      ctx.lineTo(points[1].x, points[1].y);
    }
    ctx.stroke();
    ctx.restore();
    points.forEach((point) => drawDrawingHandle(point, true));
  };
  const drawDrawing = (drawing: ChartDrawing, selected: boolean, pending = false) => {
    const points = drawing.anchors.map(pointForDrawingAnchor);
    if (drawing.kind === 'regression-trend') {
      if (points.length < 2) return;

      if (pending) drawRegressionTrendPlacement(points);
      else drawRegressionTrendDrawing(drawing, points, selected);
      return;
    }
    if (isPatternDrawingTool(drawing.kind)) {
      if (points.length < 2) return;

      drawPatternDrawing(drawing, points, selected);
      return;
    }
    if (isForecastDrawingTool(drawing.kind)) {
      if (points.length < Math.min(2, getRequiredDrawingAnchorCount(drawing.kind))) return;

      drawForecastDrawing(drawing, points, selected);
      return;
    }
    if (isShapeDrawingTool(drawing.kind)) {
      // Shape tools render stage previews (e.g. the baseline of an ellipse) before all anchors exist.
      if (points.length < Math.min(2, getRequiredDrawingAnchorCount(drawing.kind))) return;

      drawShapeDrawing(drawing, points, selected, pending);
      return;
    }

    if (isTextDrawingTool(drawing.kind)) {
      if (points.length < 1) return;

      drawTextDrawing(drawing, points, selected);
      return;
    }

    // Channels preview their base line, and the trend-based fib extension its 1 -> 2 leg,
    // from the second click - the same staged way the shape and forecast tools above do.
    const minimumDrawingPoints =
      isChannelDrawingTool(drawing.kind) || drawing.kind === 'fib-extension'
        ? Math.min(2, getRequiredDrawingAnchorCount(drawing.kind))
        : getRequiredDrawingAnchorCount(drawing.kind);
    if (points.length < minimumDrawingPoints) return;

    if (isMeasureDrawingTool(drawing.kind)) {
      drawMeasureDrawing(drawing, points, selected);
      return;
    }

    if (isFibDrawingTool(drawing.kind)) {
      drawFibDrawing(drawing, points, selected);
      return;
    }

    const renderedSegments = getDrawingRenderedSegments(drawing, points, chartArea);
    const primarySegment = renderedSegments[0];
    if (!primarySegment) return;

    if (isChannelDrawingTool(drawing.kind) && drawing.fillBackground) {
      const fillSegments = getChannelFillSegments(renderedSegments);
      if (fillSegments) {
        ctx.save();
        ctx.fillStyle = getChannelFillColor(drawing);
        ctx.beginPath();
        ctx.moveTo(fillSegments[0].start.x, fillSegments[0].start.y);
        ctx.lineTo(fillSegments[0].end.x, fillSegments[0].end.y);
        ctx.lineTo(fillSegments[1].end.x, fillSegments[1].end.y);
        ctx.lineTo(fillSegments[1].start.x, fillSegments[1].start.y);
        ctx.closePath();
        ctx.fill();
        ctx.restore();
      }
    }

    renderedSegments.forEach((segment) => {
      if (segment.midline) {
        // TradingView's 0.5 level: 1px and dashed in the full line colour, whatever the rails use.
        ctx.strokeStyle = getDrawingStrokeColor(drawing);
        ctx.lineWidth = 1;
        ctx.setLineDash(DRAWING_TV_DASH_PATTERN);
        ctx.beginPath();
        ctx.moveTo(segment.start.x, segment.start.y);
        ctx.lineTo(segment.end.x, segment.end.y);
        ctx.stroke();
        ctx.setLineDash([]);
        return;
      }
      ctx.strokeStyle = segment.muted ? hexToRgba(drawing.color, drawing.opacity * 0.56) : getDrawingStrokeColor(drawing);
      ctx.lineWidth = selected ? drawing.lineWidth + 0.6 : drawing.lineWidth;
      applyDrawingLineStyle(drawing);
      if (segment.muted && drawing.lineStyle === 'solid') {
        ctx.setLineDash([drawing.lineWidth * 2.5, drawing.lineWidth * 2.5]);
      }
      ctx.beginPath();
      ctx.moveTo(segment.start.x, segment.start.y);
      ctx.lineTo(segment.end.x, segment.end.y);
      ctx.stroke();
      ctx.setLineDash([]);
    });

    if (!isChannelDrawingTool(drawing.kind)) {
      drawDrawingArrowEnd(drawing, primarySegment.start, primarySegment.end, drawing.leftEnd);
      drawDrawingArrowEnd(drawing, primarySegment.end, primarySegment.start, drawing.rightEnd);
    }

    if (drawing.kind === 'parallel-channel') {
      // TradingView shows no handles until the base line is placed, and no midpoints until the
      // width is.
      getParallelChannelHandles(points)
        .filter((handle) => !pending || (points.length >= 3 && handle.shape === 'circle'))
        .forEach((handle) => drawDrawingHandle(handle.point, selected, handle.shape));
    } else if (pending && drawing.kind === 'info-line') {
      // The info line's moving end has no handle while it is being placed.
      if (points[0]) drawDrawingHandle(points[0], selected);
    } else {
      points.forEach((point) => drawDrawingHandle(point, selected));
    }
    // The channel's own midpoint handles replace the generic middle point.
    if (drawing.showMiddlePoint && drawing.kind !== 'parallel-channel' && points[0] && points[1]) {
      drawDrawingHandle({ x: (points[0].x + points[1].x) / 2, y: (points[0].y + points[1].y) / 2 }, true);
    }

    if ((drawing.showPriceLabels || (selected && !isVerticalDrawingTool(drawing.kind))) && !isVerticalDrawingTool(drawing.kind)) {
      if (drawing.kind === 'parallel-channel' && points.length >= 3) {
        // One label per corner, as TradingView does; the offset rail's prices are read off the
        // scale because only its left end is stored.
        getParallelChannelHandles(points)
          .filter((handle) => handle.shape === 'circle')
          .forEach((handle) => {
            const price =
              handle.target === 'start'
                ? drawing.anchors[0]!.price
                : handle.target === 'end'
                  ? drawing.anchors[1]!.price
                  : yToPrice(handle.point.y);
            drawingPriceLabels.push({ y: handle.point.y, price, color: drawing.color, selected });
          });
      } else {
        drawing.anchors.forEach((anchor, index) => {
          const point = points[index];
          if (!point) return;
          drawingPriceLabels.push({ y: point.y, price: anchor.price, color: drawing.color, selected });
        });
      }
    }

    drawDrawingText(drawing, primarySegment.start, primarySegment.end);
    if ((drawing.kind === 'info-line' || drawing.kind === 'trend-line') && points[0] && points[1]) {
      drawTrendStatsCard(drawing, points[0], points[1], selected);
    } else {
      drawDrawingStats(drawing, primarySegment.start, primarySegment.end, selected);
    }
  };

  const visiblePaneDrawings = drawings.filter(
    (drawing) =>
      drawing.paneIndex === paneIndex &&
      (drawing.indicatorId ?? null) === surfaceId &&
      shouldRenderDrawingForSymbol(drawing, paneSymbol) &&
      shouldRenderDrawingForTimeframe(drawing, timeframe)
  );

  visiblePaneDrawings
    .forEach((drawing) => drawDrawing(drawing, drawing.id === selectedDrawingId));

  if (
    pendingDrawing &&
    isMultiAnchorDrawingTool(pendingDrawing.tool) &&
    pendingDrawing.paneIndex === paneIndex &&
    (pendingDrawing.indicatorId ?? null) === surfaceId
  ) {
    drawDrawing(
      {
        id: `pending-${pendingDrawing.tool}`,
        kind: pendingDrawing.tool,
        paneIndex,
        symbol: paneSymbol,
        anchors: [...pendingDrawing.anchors, pendingDrawing.preview],
        locked: false,
        visible: true,
        color: getDefaultDrawingColor(pendingDrawing.tool),
        opacity: getDefaultDrawingOpacity(pendingDrawing.tool),
        lineWidth: getDefaultDrawingLineWidth(pendingDrawing.tool),
        lineStyle: DRAWING_DEFAULT_LINE_STYLE,
        extend: 'none',
        leftEnd: getDefaultDrawingLeftEnd(pendingDrawing.tool),
        rightEnd: getDefaultDrawingRightEnd(pendingDrawing.tool),
        text: '',
        showText: false,
        textColor: DRAWING_DEFAULT_TEXT_COLOR,
        textSize: 12,
        textBold: false,
        textItalic: false,
        textAlignment: 'center',
        textVerticalAlignment: 'top',
        showMiddlePoint: false,
        showMidline: getDefaultDrawingShowMidline(pendingDrawing.tool),
        fillBackground: true,
        backgroundTransparency: getDefaultDrawingBackgroundTransparency(pendingDrawing.tool),
        showPriceLabels: false,
        fibLevels: createDefaultFibLevels(pendingDrawing.tool),
        fibShowLevelLabels: true,
        fibShowPriceLabels: true,
        fibBackground: true,
        fibReverse: false,
        stats: createDefaultDrawingStatsForKind(pendingDrawing.tool),
        timeframeVisibility: createDefaultDrawingTimeframeVisibility(),
        alertEnabled: false,
        alertCondition: 'crossing',
        alertFrequency: 'only-once',
        alertMessage: '',
        visibility: 'all',
        syncInLayout: false,
        syncGlobally: false,
        createdAt: 0,
        updatedAt: 0,
      },
      true,
      true
    );
  }

  if (!collectProbeSegments) return [];

  // Every straight line these drawings put on the surface, in the same screen space they were
  // stroked in. Fib levels and pattern legs come from their own models because
  // `getDrawingRenderedSegments` deliberately returns nothing for them. Vertical lines are left
  // in: the probe drops them itself, since it is the thing that knows a column has no value.
  const probeSegments: LineProbeSegment[] = [];
  visiblePaneDrawings.forEach((drawing) => {
    const points = drawing.anchors.map(pointForDrawingAnchor);
    if (points.length < getRequiredDrawingAnchorCount(drawing.kind)) return;

    // The drawing's own colour at full strength, not its stroke colour: the probe is a
    // highlight, and a line set to 30% opacity still deserves a legible dot.
    const color = drawing.color;
    if (isFibDrawingTool(drawing.kind)) {
      getFibRenderModel(drawing, points, chartArea).lines.forEach((line) => {
        probeSegments.push({ start: line.start, end: line.end, color: line.color });
      });
      return;
    }
    if (isPatternDrawingTool(drawing.kind)) {
      getPatternRenderModel(drawing, points, chartArea).lines.forEach((line) => {
        probeSegments.push({ start: line.start, end: line.end, color: line.color });
      });
      return;
    }

    if (isShapeDrawingTool(drawing.kind)) {
      getShapeProbeOutline(drawing.kind, points).forEach(([from, to]) => {
        probeSegments.push({ start: from, end: to, color });
      });
      return;
    }
    if (drawing.kind === 'regression-trend') {
      const model = getRegressionTrendModel(drawing);
      if (!model) return;
      probeSegments.push({ ...model.screen.up, color });
      probeSegments.push({ ...model.screen.down, color });
      probeSegments.push({ ...model.screen.base, color: palette.red });
      return;
    }

    getDrawingRenderedSegments(drawing, points, chartArea).forEach((segment) => {
      if (segment.muted) return;

      probeSegments.push({ start: segment.start, end: segment.end, color });
    });
  });

  return probeSegments;
};
