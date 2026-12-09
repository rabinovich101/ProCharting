import {
  isFibDrawingTool,
  isPatternDrawingTool,
  isShapeDrawingTool,
  isTwoAnchorDrawingTool,
} from '@/features/chart/lib/drawing-tools';
import { clamp } from '@/features/chart/lib/math';
import type { DrawingToolId } from '@/features/chart/types/drawing-tools';
import type { ChartDrawing, DrawingExtendMode } from '@/features/chart/types/drawings';
import type { ChartCanvasArea, DrawingHitTarget } from '@/features/chart/types/rendering';

/**
 * Screen-space geometry for drawings: where a ray leaves the pane, what a channel's
 * two rails are, how a curve samples, and whether a click landed on any of it. Pure
 * point math over an already-projected `{ x, y }` — nothing here knows about candles,
 * prices or React, which is why the painter and the hit tests can share it.
 */
export interface DrawingRenderedSegment {
  start: { x: number; y: number };
  end: { x: number; y: number };
  muted?: boolean;
  // The parallel channel's midline: 1px, dashed, in the full line colour, whatever the rails use.
  midline?: boolean;
}
export const getDistanceToSegment = (
  x: number,
  y: number,
  start: { x: number; y: number },
  end: { x: number; y: number }
) => {
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  const lengthSquared = dx * dx + dy * dy;
  if (lengthSquared === 0) return Math.hypot(x - start.x, y - start.y);

  const t = clamp(((x - start.x) * dx + (y - start.y) * dy) / lengthSquared, 0, 1);
  return Math.hypot(x - (start.x + t * dx), y - (start.y + t * dy));
};
export const isPointInPolygon = (x: number, y: number, polygon: Array<{ x: number; y: number }>) => {
  let inside = false;
  for (let index = 0, previous = polygon.length - 1; index < polygon.length; previous = index, index += 1) {
    const current = polygon[index]!;
    const before = polygon[previous]!;
    if (
      current.y > y !== before.y > y &&
      x < ((before.x - current.x) * (y - current.y)) / (before.y - current.y) + current.x
    ) {
      inside = !inside;
    }
  }
  return inside;
};
export const getRayBoundaryPoint = (
  start: { x: number; y: number },
  control: { x: number; y: number },
  chartArea: ChartCanvasArea
) => {
  const dx = control.x - start.x;
  const dy = control.y - start.y;
  if (Math.hypot(dx, dy) < 0.01) return control;

  const right = chartArea.left + chartArea.width;
  const bottom = chartArea.top + chartArea.height;
  const candidates = [
    dx > 0 ? (right - start.x) / dx : dx < 0 ? (chartArea.left - start.x) / dx : Number.POSITIVE_INFINITY,
    dy > 0 ? (bottom - start.y) / dy : dy < 0 ? (chartArea.top - start.y) / dy : Number.POSITIVE_INFINITY,
  ].filter((value) => Number.isFinite(value) && value >= 1);
  const t = candidates.length > 0 ? Math.min(...candidates) : 1;

  return {
    x: start.x + dx * t,
    y: start.y + dy * t,
  };
};
const getRenderedDrawingLinePoints = (
  drawing: ChartDrawing,
  start: { x: number; y: number },
  second: { x: number; y: number },
  chartArea: ChartCanvasArea
) => {
  if (drawing.kind === 'ray') {
    return {
      start,
      end: getRayBoundaryPoint(start, second, chartArea),
    };
  }

  if (drawing.kind === 'trend-line') {
    return {
      start:
        drawing.extend === 'left' || drawing.extend === 'both'
          ? getRayBoundaryPoint(second, start, chartArea)
          : start,
      end:
        drawing.extend === 'right' || drawing.extend === 'both'
          ? getRayBoundaryPoint(start, second, chartArea)
          : second,
    };
  }

  if (drawing.kind === 'extended-line') {
    return {
      start: getRayBoundaryPoint(second, start, chartArea),
      end: getRayBoundaryPoint(start, second, chartArea),
    };
  }

  return { start, end: second };
};
export const getProjectedChannelOffset = (
  start: { x: number; y: number },
  end: { x: number; y: number },
  control: { x: number; y: number }
) => {
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  const lengthSquared = dx * dx + dy * dy;
  if (lengthSquared < 0.01) {
    return { x: control.x - start.x, y: control.y - start.y };
  }

  const projection = ((control.x - start.x) * dx + (control.y - start.y) * dy) / lengthSquared;
  const projectedPoint = {
    x: start.x + dx * projection,
    y: start.y + dy * projection,
  };

  return {
    x: control.x - projectedPoint.x,
    y: control.y - projectedPoint.y,
  };
};
// The two segments bounding a channel's filled interior. Shared by the painter and the hit
// test so the clickable area is exactly the area that gets filled.
export const getChannelFillSegments = (segments: DrawingRenderedSegment[]) =>
  segments[0] && segments[1] ? [segments[0], segments[1]] : null;
/**
 * A parallel channel's width as a vertical screen offset: how far the third point sits above or
 * below the base line at its own x. TradingView's rails share the base line's two times, so the
 * offset is vertical rather than perpendicular; measuring it at the third point's x means a third
 * point anywhere along the rail describes the same channel.
 */
export const getParallelChannelOffsetY = (
  start: { x: number; y: number },
  end: { x: number; y: number },
  control: { x: number; y: number }
) => {
  const dx = end.x - start.x;
  if (Math.abs(dx) < 0.01) return control.y - start.y;
  return control.y - (start.y + ((end.y - start.y) * (control.x - start.x)) / dx);
};
export type ParallelChannelHandleShape = 'circle' | 'square';
export interface ParallelChannelHandle {
  target: DrawingHitTarget;
  point: { x: number; y: number };
  shape: ParallelChannelHandleShape;
}
/**
 * TradingView's six parallel-channel handles: circles at the four rail ends and rounded squares
 * at the two rail midpoints. The offset rail's left end is the third stored anchor (it sits at
 * the first anchor's time); its right end and both midpoints are derived. The midpoints are left
 * out when the two base anchors share an x, as TradingView disables them there.
 */
export const getParallelChannelHandles = (points: Array<{ x: number; y: number }>): ParallelChannelHandle[] => {
  const [start, end, control] = points;
  if (!start || !end) return [];
  const handles: ParallelChannelHandle[] = [
    { target: 'start', point: start, shape: 'circle' },
    { target: 'end', point: end, shape: 'circle' },
  ];
  if (!control) return handles;

  const offsetY = getParallelChannelOffsetY(start, end, control);
  const upperStart = { x: start.x, y: start.y + offsetY };
  const upperEnd = { x: end.x, y: end.y + offsetY };
  handles.push(
    { target: 'third', point: upperStart, shape: 'circle' },
    { target: 'channel-upper-end', point: upperEnd, shape: 'circle' }
  );
  if (Math.abs(end.x - start.x) >= 0.01) {
    const baseMid = { x: (start.x + end.x) / 2, y: (start.y + end.y) / 2 };
    handles.push(
      { target: 'channel-upper-mid', point: { x: baseMid.x, y: baseMid.y + offsetY }, shape: 'square' },
      { target: 'channel-base-mid', point: baseMid, shape: 'square' }
    );
  }
  return handles;
};
/**
 * The screen form of a regression trend (`computeRegressionTrend` holds the numbers): the base
 * line, the two deviation lines, the band fills between them, and where the handles and the
 * Pearson's R label go. The handles and the label stay at the fitted ends when the lines are
 * extended; the lines and fills run to the pane edge.
 */
export interface RegressionTrendScreenModel {
  base: DrawingRenderedSegment;
  up: DrawingRenderedSegment;
  down: DrawingRenderedSegment;
  upperFill: Array<{ x: number; y: number }>;
  lowerFill: Array<{ x: number; y: number }>;
  baseStart: { x: number; y: number };
  baseEnd: { x: number; y: number };
  upStart: { x: number; y: number };
  upEnd: { x: number; y: number };
  downStart: { x: number; y: number };
}
export const getRegressionTrendScreenModel = (
  lines: {
    base: [{ x: number; y: number }, { x: number; y: number }];
    up: [{ x: number; y: number }, { x: number; y: number }];
    down: [{ x: number; y: number }, { x: number; y: number }];
  },
  extend: DrawingExtendMode,
  chartArea: ChartCanvasArea
): RegressionTrendScreenModel => {
  const extendLeft = extend === 'left' || extend === 'both';
  const extendRight = extend === 'right' || extend === 'both';
  const toSegment = ([start, end]: [{ x: number; y: number }, { x: number; y: number }]) => ({
    start: extendLeft ? getRayBoundaryPoint(end, start, chartArea) : start,
    end: extendRight ? getRayBoundaryPoint(start, end, chartArea) : end,
  });
  const base = toSegment(lines.base);
  const up = toSegment(lines.up);
  const down = toSegment(lines.down);

  return {
    base,
    up,
    down,
    upperFill: [up.start, up.end, base.end, base.start],
    lowerFill: [base.start, base.end, down.end, down.start],
    baseStart: lines.base[0],
    baseEnd: lines.base[1],
    upStart: lines.up[0],
    upEnd: lines.up[1],
    downStart: lines.down[0],
  };
};
const getPolylineHit = (
  points: Array<{ x: number; y: number }>,
  x: number,
  y: number,
  tolerance: number
) => {
  for (let index = 0; index < points.length - 1; index += 1) {
    const start = points[index]!;
    const end = points[index + 1]!;
    if (getDistanceToSegment(x, y, start, end) <= tolerance) return true;
  }

  return false;
};
export const getRectangleCorners = (start: { x: number; y: number }, end: { x: number; y: number }) => [
  { x: start.x, y: start.y },
  { x: end.x, y: start.y },
  { x: end.x, y: end.y },
  { x: start.x, y: end.y },
];
export const getRotatedRectangleCorners = (
  start: { x: number; y: number },
  end: { x: number; y: number },
  control: { x: number; y: number }
) => {
  const offset = getProjectedChannelOffset(start, end, control);
  return [
    start,
    end,
    { x: end.x + offset.x, y: end.y + offset.y },
    { x: start.x + offset.x, y: start.y + offset.y },
  ];
};
const sampleQuadraticCurve = (
  start: { x: number; y: number },
  control: { x: number; y: number },
  end: { x: number; y: number },
  segments = 32
): Array<{ x: number; y: number }> => {
  const points: Array<{ x: number; y: number }> = [];
  for (let index = 0; index <= segments; index += 1) {
    const t = index / segments;
    const inverse = 1 - t;
    points.push({
      x: inverse * inverse * start.x + 2 * inverse * t * control.x + t * t * end.x,
      y: inverse * inverse * start.y + 2 * inverse * t * control.y + t * t * end.y,
    });
  }
  return points;
};
const sampleCubicCurve = (
  start: { x: number; y: number },
  controlA: { x: number; y: number },
  controlB: { x: number; y: number },
  end: { x: number; y: number },
  segments = 36
): Array<{ x: number; y: number }> => {
  const points: Array<{ x: number; y: number }> = [];
  for (let index = 0; index <= segments; index += 1) {
    const t = index / segments;
    const inverse = 1 - t;
    points.push({
      x:
        inverse * inverse * inverse * start.x +
        3 * inverse * inverse * t * controlA.x +
        3 * inverse * t * t * controlB.x +
        t * t * t * end.x,
      y:
        inverse * inverse * inverse * start.y +
        3 * inverse * inverse * t * controlA.y +
        3 * inverse * t * t * controlB.y +
        t * t * t * end.y,
    });
  }
  return points;
};
const getPointAlongWithPerpOffset = (
  start: { x: number; y: number },
  end: { x: number; y: number },
  t: number,
  offsetRatio: number
) => {
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  const length = Math.hypot(dx, dy) || 1;
  const perpX = -dy / length;
  const perpY = dx / length;
  return {
    x: start.x + dx * t + perpX * offsetRatio * length,
    y: start.y + dy * t + perpY * offsetRatio * length,
  };
};
// Default bend handles used while previewing and when a curve completes after its two clicks.
export const getDefaultShapeCurveControls = (
  kind: DrawingToolId,
  start: { x: number; y: number },
  end: { x: number; y: number }
) =>
  kind === 'double-curve'
    ? [
        getPointAlongWithPerpOffset(start, end, 1 / 3, 0.18),
        getPointAlongWithPerpOffset(start, end, 2 / 3, -0.18),
      ]
    : [getPointAlongWithPerpOffset(start, end, 0.5, 0.18)];
// Quadratic curve that PASSES THROUGH the apex point (apex = point on curve at t=0.5).
const sampleQuadraticThroughPoints = (
  start: { x: number; y: number },
  apex: { x: number; y: number },
  end: { x: number; y: number }
) =>
  sampleQuadraticCurve(
    start,
    { x: 2 * apex.x - (start.x + end.x) / 2, y: 2 * apex.y - (start.y + end.y) / 2 },
    end
  );
// Cubic curve that passes through two on-curve handles at t=1/3 and t=2/3.
const sampleCubicThroughPoints = (
  start: { x: number; y: number },
  handleA: { x: number; y: number },
  handleB: { x: number; y: number },
  end: { x: number; y: number }
) =>
  sampleCubicCurve(
    start,
    {
      x: (-5 * start.x + 18 * handleA.x - 9 * handleB.x + 2 * end.x) / 6,
      y: (-5 * start.y + 18 * handleA.y - 9 * handleB.y + 2 * end.y) / 6,
    },
    {
      x: (2 * start.x - 9 * handleA.x + 18 * handleB.x - 5 * end.x) / 6,
      y: (2 * start.y - 9 * handleA.y + 18 * handleB.y - 5 * end.y) / 6,
    },
    end
  );
export const getShapeCurvePoints = (kind: DrawingToolId, points: Array<{ x: number; y: number }>) => {
  const [first, second, third, fourth] = points;
  if (!first || !second) return points;

  if (kind === 'arc') {
    return third ? sampleQuadraticThroughPoints(first, third, second) : points;
  }

  if (kind === 'curve') {
    const apex = third ?? getDefaultShapeCurveControls(kind, first, second)[0]!;
    return sampleQuadraticThroughPoints(first, apex, second);
  }

  if (kind === 'double-curve') {
    const defaults = getDefaultShapeCurveControls(kind, first, second);
    const handleA = third ?? defaults[0]!;
    const handleB = fourth ?? defaults[1]!;
    return sampleCubicThroughPoints(first, handleA, handleB, second);
  }

  return points;
};
export const getArrowMarkerPolygon = (
  from: { x: number; y: number },
  to: { x: number; y: number },
  lineWidth: number
) => {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const length = Math.hypot(dx, dy);
  if (length < 2) return null;

  const dirX = dx / length;
  const dirY = dy / length;
  const perpX = -dirY;
  const perpY = dirX;
  const headLength = clamp(length * 0.42, 8, 18 + lineWidth * 6);
  const tailHalfWidth = Math.max(2, lineWidth * 1.1);
  const baseHalfWidth = Math.max(5.5, lineWidth * 2.8);
  const headHalfWidth = baseHalfWidth * 1.9;
  const baseX = to.x - dirX * headLength;
  const baseY = to.y - dirY * headLength;

  return [
    { x: from.x + perpX * tailHalfWidth, y: from.y + perpY * tailHalfWidth },
    { x: baseX + perpX * baseHalfWidth, y: baseY + perpY * baseHalfWidth },
    { x: baseX + perpX * headHalfWidth, y: baseY + perpY * headHalfWidth },
    { x: to.x, y: to.y },
    { x: baseX - perpX * headHalfWidth, y: baseY - perpY * headHalfWidth },
    { x: baseX - perpX * baseHalfWidth, y: baseY - perpY * baseHalfWidth },
    { x: from.x - perpX * tailHalfWidth, y: from.y - perpY * tailHalfWidth },
  ];
};
/**
 * The two wing ends of TradingView's open (stroked, unfilled) arrowhead at `tip`, pointing
 * away from `tail`. Each wing ends `5 x lineWidth` back along the segment and `5 x lineWidth`
 * to one side, so it meets the line at 45 degrees. Returns null when the two points are
 * less than 1 px apart and so give no direction.
 */
export const getOpenArrowHeadWings = (
  tip: { x: number; y: number },
  tail: { x: number; y: number },
  lineWidth: number
): [{ x: number; y: number }, { x: number; y: number }] | null => {
  const length = Math.hypot(tip.x - tail.x, tip.y - tail.y);
  if (length < 1) return null;

  const unitX = (tip.x - tail.x) / length;
  const unitY = (tip.y - tail.y) / length;
  const normalX = -unitY;
  const normalY = unitX;
  const reach = 5 * lineWidth;

  return [
    { x: tip.x - reach * unitX + reach * normalX, y: tip.y - reach * unitY + reach * normalY },
    { x: tip.x - reach * unitX - reach * normalX, y: tip.y - reach * unitY - reach * normalY },
  ];
};
// Ellipse: first two anchors are the ends of the major axis, third sets the perpendicular radius.
export const getEllipseGeometry = (
  first: { x: number; y: number },
  second: { x: number; y: number },
  third: { x: number; y: number } | undefined
) => {
  const centerX = (first.x + second.x) / 2;
  const centerY = (first.y + second.y) / 2;
  const radiusX = Math.max(1, Math.hypot(second.x - first.x, second.y - first.y) / 2);
  const rotation = Math.atan2(second.y - first.y, second.x - first.x);
  let radiusY = 1;
  if (third) {
    const length = Math.hypot(second.x - first.x, second.y - first.y) || 1;
    radiusY = Math.max(
      1,
      Math.abs(
        ((second.x - first.x) * (first.y - third.y) - (second.y - first.y) * (first.x - third.x)) / length
      )
    );
  }
  return { centerX, centerY, radiusX, radiusY, rotation };
};
export const arePolylinePointsClosed = (points: Array<{ x: number; y: number }>) => {
  if (points.length < 4) return false;
  const first = points[0]!;
  const last = points[points.length - 1]!;
  return Math.hypot(last.x - first.x, last.y - first.y) <= 1.5;
};
const isPointNearEllipse = (
  x: number,
  y: number,
  centerX: number,
  centerY: number,
  radiusX: number,
  radiusY: number,
  tolerance: number
) => {
  if (radiusX < 1 || radiusY < 1) {
    return Math.abs(x - centerX) <= Math.max(radiusX, tolerance) && Math.abs(y - centerY) <= Math.max(radiusY, tolerance);
  }

  const normalizedX = (x - centerX) / radiusX;
  const normalizedY = (y - centerY) / radiusY;
  const normalizedDistance = normalizedX * normalizedX + normalizedY * normalizedY;
  if (normalizedDistance <= 1) return true;

  const edgeDistance = Math.abs(Math.sqrt(normalizedDistance) - 1) * Math.max(radiusX, radiusY);
  return edgeDistance <= tolerance;
};
export const hitTestPolygonBody = (
  polygon: Array<{ x: number; y: number }>,
  x: number,
  y: number,
  tolerance: number
) => {
  if (polygon.length < 3) return false;
  return isPointInPolygon(x, y, polygon) || getPolylineHit([...polygon, polygon[0]!], x, y, tolerance);
};
export const hitTestShapeDrawingAt = (
  drawing: ChartDrawing,
  points: Array<{ x: number; y: number }>,
  x: number,
  y: number,
  tolerance: number
) => {
  const [first, second, third] = points;
  if (!first) return false;

  if (drawing.kind === 'arrow-mark-up' || drawing.kind === 'arrow-mark-down') {
    const sign = drawing.kind === 'arrow-mark-up' ? 1 : -1;
    const top = sign === 1 ? first.y - tolerance : first.y - 22 - tolerance;
    const bottom = sign === 1 ? first.y + 22 + tolerance : first.y + tolerance;
    return Math.abs(x - first.x) <= 11 + tolerance && y >= top && y <= bottom;
  }

  if (drawing.kind === 'brush' || drawing.kind === 'highlighter') {
    return getPolylineHit(points, x, y, Math.max(tolerance, drawing.lineWidth * 0.85));
  }

  if (drawing.kind === 'path') {
    return getPolylineHit(points, x, y, tolerance);
  }

  if (drawing.kind === 'polyline') {
    return arePolylinePointsClosed(points)
      ? hitTestPolygonBody(points.slice(0, -1), x, y, tolerance)
      : getPolylineHit(points, x, y, tolerance);
  }

  if (!second) return false;

  if (drawing.kind === 'arrow-marker') {
    const polygon = getArrowMarkerPolygon(first, second, drawing.lineWidth);
    return polygon ? hitTestPolygonBody(polygon, x, y, tolerance) : Math.hypot(x - first.x, y - first.y) <= tolerance;
  }

  if (drawing.kind === 'arrow') {
    return getDistanceToSegment(x, y, first, second) <= tolerance;
  }

  if (drawing.kind === 'rectangle') {
    return hitTestPolygonBody(getRectangleCorners(first, second), x, y, tolerance);
  }

  if (drawing.kind === 'rotated-rectangle') {
    if (!third) return getDistanceToSegment(x, y, first, second) <= tolerance;
    return hitTestPolygonBody(getRotatedRectangleCorners(first, second, third), x, y, tolerance);
  }

  if (drawing.kind === 'circle') {
    const radius = Math.hypot(second.x - first.x, second.y - first.y);
    return Math.hypot(x - first.x, y - first.y) <= radius + tolerance;
  }

  if (drawing.kind === 'ellipse') {
    if (!third) return getDistanceToSegment(x, y, first, second) <= tolerance;
    const { centerX, centerY, radiusX, radiusY, rotation } = getEllipseGeometry(first, second, third);
    const cos = Math.cos(-rotation);
    const sin = Math.sin(-rotation);
    const localX = (x - centerX) * cos - (y - centerY) * sin;
    const localY = (x - centerX) * sin + (y - centerY) * cos;
    return isPointNearEllipse(localX + centerX, localY + centerY, centerX, centerY, radiusX, radiusY, tolerance);
  }

  if (drawing.kind === 'triangle') {
    if (!third) return getDistanceToSegment(x, y, first, second) <= tolerance;
    return hitTestPolygonBody([first, second, third], x, y, tolerance);
  }

  if (drawing.kind === 'arc') {
    const curvePoints = getShapeCurvePoints(drawing.kind, points);
    if (third && curvePoints.length > 2) {
      return hitTestPolygonBody(curvePoints, x, y, tolerance);
    }
    return getPolylineHit(curvePoints, x, y, tolerance);
  }

  if (drawing.kind === 'curve' || drawing.kind === 'double-curve') {
    return getPolylineHit(getShapeCurvePoints(drawing.kind, points), x, y, tolerance);
  }

  return false;
};
export const getDrawingRenderedSegments = (
  drawing: ChartDrawing,
  points: Array<{ x: number; y: number }>,
  chartArea: ChartCanvasArea
): DrawingRenderedSegment[] => {
  const start = points[0];
  if (!start) return [];

  if (isFibDrawingTool(drawing.kind) || isPatternDrawingTool(drawing.kind) || isShapeDrawingTool(drawing.kind)) return [];

  const right = chartArea.left + chartArea.width;
  const bottom = chartArea.top + chartArea.height;

  if (drawing.kind === 'horizontal-line') {
    return [{ start: { x: chartArea.left, y: start.y }, end: { x: right, y: start.y } }];
  }

  if (drawing.kind === 'horizontal-ray') {
    return [{ start, end: { x: right, y: start.y } }];
  }

  if (drawing.kind === 'vertical-line') {
    return [{ start: { x: start.x, y: chartArea.top }, end: { x: start.x, y: bottom } }];
  }

  if (drawing.kind === 'cross-line') {
    return [
      { start: { x: chartArea.left, y: start.y }, end: { x: right, y: start.y } },
      { start: { x: start.x, y: chartArea.top }, end: { x: start.x, y: bottom } },
    ];
  }

  const second = points[1];
  if (!second) return [];

  if (isTwoAnchorDrawingTool(drawing.kind)) {
    return [getRenderedDrawingLinePoints(drawing, start, second, chartArea)];
  }

  if (drawing.kind === 'flat-top-bottom') {
    const third = points[2];
    if (!third) return [{ start, end: second }];

    const leftX = clamp(Math.min(start.x, second.x), chartArea.left, right);
    const rightX = clamp(Math.max(start.x, second.x), chartArea.left, right);
    const topY = Math.min(start.y, third.y);
    const bottomY = Math.max(start.y, third.y);

    return [
      { start: { x: leftX, y: topY }, end: { x: rightX, y: topY } },
      { start: { x: leftX, y: bottomY }, end: { x: rightX, y: bottomY } },
      { start: { x: leftX, y: topY }, end: { x: leftX, y: bottomY }, muted: true },
      { start: { x: rightX, y: topY }, end: { x: rightX, y: bottomY }, muted: true },
    ];
  }

  if (drawing.kind === 'disjoint-channel') {
    const third = points[2];
    const fourth = points[3];
    if (!third || !fourth) return [{ start, end: second }];

    return [
      { start, end: second },
      { start: third, end: fourth },
      { start, end: third, muted: true },
      { start: second, end: fourth, muted: true },
    ];
  }

  const third = points[2];
  // Before the width click lands there is only a base line to show; returning it keeps the
  // in-progress channel visible instead of blanking the preview.
  if (!third) return [{ start, end: second }];

  // The offset comes from the raw anchors and is vertical: both rails end at the base anchors'
  // times. Each level (base, midline, offset rail) is the base shifted by part of it and is
  // extended across the pane on its own, as TradingView does: extending the base first and
  // shifting its ends would stop the other rail where the base left through the top or bottom.
  const offsetY = getParallelChannelOffsetY(start, second, third);
  const extendStart = drawing.extend === 'left' || drawing.extend === 'both';
  const extendEnd = drawing.extend === 'right' || drawing.extend === 'both';
  const dx = second.x - start.x;
  const getLevel = (shift: number): DrawingRenderedSegment => {
    const levelStart = { x: start.x, y: start.y + shift };
    const levelEnd = { x: second.x, y: second.y + shift };
    if (Math.abs(dx) < 0.01) {
      return {
        start: extendStart ? getRayBoundaryPoint(levelEnd, levelStart, chartArea) : levelStart,
        end: extendEnd ? getRayBoundaryPoint(levelStart, levelEnd, chartArea) : levelEnd,
      };
    }
    const slope = (second.y - start.y) / dx;
    // Carries `point` on to the pane edge on the side away from `from`, never back inside it.
    const toEdge = (point: { x: number; y: number }, from: { x: number; y: number }) => {
      const x = point.x > from.x ? Math.max(point.x, right) : Math.min(point.x, chartArea.left);
      return { x, y: point.y + slope * (x - point.x) };
    };
    return {
      start: extendStart ? toEdge(levelStart, levelEnd) : levelStart,
      end: extendEnd ? toEdge(levelEnd, levelStart) : levelEnd,
    };
  };

  return [
    getLevel(0),
    getLevel(offsetY),
    // TradingView's 0.5 level. `muted` keeps it out of the line probe as before.
    ...(drawing.showMidline ? [{ ...getLevel(offsetY / 2), muted: true, midline: true }] : []),
  ];
};
