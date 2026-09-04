import { getDistanceToSegment } from '@/features/chart/lib/drawing-geometry';
import {
  getRequiredDrawingAnchorCount,
  PATTERN_POINT_LABELS,
} from '@/features/chart/lib/drawing-tools';
import {
  isAngleWithinFibArc,
  type FibModelArc,
  type FibModelLabel,
  type FibModelLine,
  type FibModelPoint,
  type FibModelPolygon,
  type FibModelPolyline,
} from '@/features/chart/lib/painters/fib-model';
import type { ChartDrawing } from '@/features/chart/types/drawings';
import type { ChartCanvasArea } from '@/features/chart/types/rendering';

/**
 * The harmonic-pattern and cycle tools' render model. Same shape as the fib model and
 * built from its primitives, but the geometry is leg ratios and repeated cycles rather
 * than retracement levels, so it gets its own builder and its own hit test.
 */
interface PatternModelPolyline extends FibModelPolyline {
  muted?: boolean;
}
export interface PatternRenderModel {
  lines: FibModelLine[];
  polygons: FibModelPolygon[];
  arcs: FibModelArc[];
  polylines: PatternModelPolyline[];
  labels: FibModelLabel[];
}

const PATTERN_CYCLE_REPEAT_LIMIT = 400;
const formatPatternRatio = (numerator: number, denominator: number): string | null => {
  if (!Number.isFinite(numerator) || !Number.isFinite(denominator)) return null;
  if (Math.abs(denominator) < 1e-9) return null;

  const ratio = Math.abs(numerator) / Math.abs(denominator);
  if (!Number.isFinite(ratio)) return null;

  return String(Math.round(ratio * 1000) / 1000);
};
export const getPatternRenderModel = (
  drawing: ChartDrawing,
  points: FibModelPoint[],
  chartArea: ChartCanvasArea
): PatternRenderModel => {
  const model: PatternRenderModel = { lines: [], polygons: [], arcs: [], polylines: [], labels: [] };
  const color = drawing.color;
  const anchors = drawing.anchors;
  const chartLeft = chartArea.left;
  const chartRight = chartArea.left + chartArea.width;
  const chartTop = chartArea.top;
  const chartBottom = chartArea.top + chartArea.height;
  const first = points[0];
  const second = points[1];
  if (!first) return model;

  const pushPointLabel = (index: number, text: string | null | undefined) => {
    const point = points[index];
    if (!point || !text) return;

    const previous = points[index - 1];
    const next = points[index + 1];
    const neighborYs = [previous?.y, next?.y].filter((value): value is number => Number.isFinite(value));
    const above =
      neighborYs.length > 0
        ? neighborYs.reduce((sum, value) => sum + value, 0) / neighborYs.length >= point.y
        : true;
    model.labels.push({
      text,
      x: point.x,
      y: above ? point.y - 9 : point.y + 9,
      align: 'center',
      baseline: above ? 'bottom' : 'top',
      color,
    });
  };
  const pushPointLabels = () => {
    const labels = PATTERN_POINT_LABELS[drawing.kind];
    if (!labels) return;

    labels.forEach((text, index) => pushPointLabel(index, text));
  };
  const pushZigzag = (zigzagPoints: FibModelPoint[], muted = false) => {
    if (zigzagPoints.length < 2) return;

    model.polylines.push({ points: zigzagPoints, color, muted });
  };
  const pushRatioLabel = (
    start: FibModelPoint,
    end: FibModelPoint,
    numerator: number | null,
    denominator: number | null
  ) => {
    if (numerator === null || denominator === null) return;

    const text = formatPatternRatio(numerator, denominator);
    if (!text) return;

    model.labels.push({
      text,
      x: (start.x + end.x) / 2,
      y: (start.y + end.y) / 2 - 5,
      align: 'center',
      baseline: 'bottom',
      color,
    });
  };
  const priceDelta = (firstIndex: number, secondIndex: number): number | null => {
    const firstAnchor = anchors[firstIndex];
    const secondAnchor = anchors[secondIndex];
    if (!firstAnchor || !secondAnchor) return null;

    return secondAnchor.price - firstAnchor.price;
  };

  switch (drawing.kind) {
    case 'xabcd-pattern':
    case 'cypher-pattern': {
      pushZigzag(points.slice(0, 5));
      const [pointX, pointA, pointB, pointC, pointD] = points;
      if (pointX && pointA && pointB) {
        model.lines.push({ start: pointX, end: pointB, color, dashed: true });
        model.polygons.push({ points: [pointX, pointA, pointB], color });
        pushRatioLabel(pointX, pointB, priceDelta(1, 2), priceDelta(0, 1));
      }
      if (pointB && pointC && pointD) {
        model.lines.push({ start: pointB, end: pointD, color, dashed: true });
        model.polygons.push({ points: [pointB, pointC, pointD], color });
        pushRatioLabel(pointB, pointD, priceDelta(3, 4), priceDelta(2, 3));
      }
      pushPointLabels();
      break;
    }
    case 'abcd-pattern': {
      const [pointA, pointB, pointC, pointD] = points;
      if (pointA && pointB) model.lines.push({ start: pointA, end: pointB, color });
      if (pointB && pointC) {
        model.lines.push({ start: pointB, end: pointC, color, dashed: true });
        pushRatioLabel(pointB, pointC, priceDelta(1, 2), priceDelta(0, 1));
      }
      if (pointC && pointD) model.lines.push({ start: pointC, end: pointD, color });
      pushPointLabels();
      break;
    }
    case 'triangle-pattern': {
      const [pointA, pointB, pointC, pointD] = points;
      if (pointA && pointB && pointC && pointD) {
        const minX = Math.min(pointA.x, pointB.x, pointC.x, pointD.x);
        const maxX = Math.max(pointA.x, pointB.x, pointC.x, pointD.x);
        const lineYAt = (start: FibModelPoint, end: FibModelPoint, x: number) => {
          const run = end.x - start.x;
          if (Math.abs(run) < 0.01) return start.y;

          return start.y + ((end.y - start.y) / run) * (x - start.x);
        };
        const upperStart = { x: minX, y: lineYAt(pointA, pointC, minX) };
        const upperEnd = { x: maxX, y: lineYAt(pointA, pointC, maxX) };
        const lowerStart = { x: minX, y: lineYAt(pointB, pointD, minX) };
        const lowerEnd = { x: maxX, y: lineYAt(pointB, pointD, maxX) };
        model.polygons.push({ points: [upperStart, upperEnd, lowerEnd, lowerStart], color });
        model.lines.push({ start: upperStart, end: upperEnd, color });
        model.lines.push({ start: lowerStart, end: lowerEnd, color });
        pushZigzag(points.slice(0, 4), true);
      } else {
        pushZigzag(points.slice(0, 4));
      }
      pushPointLabels();
      break;
    }
    case 'three-drives-pattern': {
      pushZigzag(points.slice(0, 7));
      pushPointLabels();
      break;
    }
    case 'head-and-shoulders': {
      pushZigzag(points.slice(0, 7));
      const leftTrough = points[2];
      const rightTrough = points[4];
      if (leftTrough && rightTrough) {
        const minX = Math.min(...points.map((point) => point.x));
        const maxX = Math.max(...points.map((point) => point.x));
        const run = rightTrough.x - leftTrough.x;
        const slope = Math.abs(run) < 0.01 ? 0 : (rightTrough.y - leftTrough.y) / run;
        const neckYAt = (x: number) => leftTrough.y + slope * (x - leftTrough.x);
        model.lines.push({
          start: { x: minX, y: neckYAt(minX) },
          end: { x: maxX, y: neckYAt(maxX) },
          color,
          dashed: true,
        });
        if (points.length >= 7) {
          model.polygons.push({ points: points.slice(0, 7), color });
        }
      }
      pushPointLabels();
      break;
    }
    case 'elliott-impulse-wave':
    case 'elliott-correction-wave':
    case 'elliott-triangle-wave':
    case 'elliott-double-combo-wave':
    case 'elliott-triple-combo-wave': {
      pushZigzag(points.slice(0, getRequiredDrawingAnchorCount(drawing.kind)));
      pushPointLabels();
      break;
    }
    case 'cyclic-lines': {
      if (!second) {
        model.lines.push({ start: { x: first.x, y: chartTop }, end: { x: first.x, y: chartBottom }, color });
        break;
      }

      const interval = second.x - first.x;
      if (Math.abs(interval) < 2) {
        model.lines.push({ start: { x: first.x, y: chartTop }, end: { x: first.x, y: chartBottom }, color });
        break;
      }

      const step = Math.abs(interval);
      const startX = Math.min(first.x, second.x);
      for (let index = 0; index < PATTERN_CYCLE_REPEAT_LIMIT; index += 1) {
        const x = startX + step * index;
        if (x > chartRight) break;
        if (x < chartLeft) continue;

        model.lines.push({ start: { x, y: chartTop }, end: { x, y: chartBottom }, color });
      }
      break;
    }
    case 'time-cycles': {
      if (!second) break;

      const width = Math.abs(second.x - first.x);
      if (width < 4) break;

      const baselineY = first.y;
      const startX = Math.min(first.x, second.x);
      for (let index = 0; index < PATTERN_CYCLE_REPEAT_LIMIT; index += 1) {
        const segmentLeft = startX + width * index;
        if (segmentLeft > chartRight) break;
        if (segmentLeft + width < chartLeft) continue;

        model.arcs.push({
          cx: segmentLeft + width / 2,
          cy: baselineY,
          radius: width / 2,
          startAngle: Math.PI,
          endAngle: Math.PI * 2,
          color,
        });
      }
      break;
    }
    case 'sine-line': {
      if (!second) break;

      const halfPeriod = second.x - first.x;
      if (Math.abs(halfPeriod) < 2) break;

      const midY = (first.y + second.y) / 2;
      const amplitude = (first.y - second.y) / 2;
      const sampleStep = 3;
      const wavePoints: FibModelPoint[] = [];
      for (let x = chartLeft; x <= chartRight; x += sampleStep) {
        wavePoints.push({ x, y: midY + amplitude * Math.cos((Math.PI * (x - first.x)) / halfPeriod) });
      }
      model.polylines.push({ points: wavePoints, color });
      break;
    }
    default:
      break;
  }

  return model;
};
export const hitTestPatternRenderModel = (model: PatternRenderModel, x: number, y: number, tolerance: number) => {
  if (model.lines.some((line) => getDistanceToSegment(x, y, line.start, line.end) <= tolerance)) {
    return true;
  }

  if (
    model.arcs.some((arc) => {
      const distance = Math.hypot(x - arc.cx, y - arc.cy);
      if (Math.abs(distance - arc.radius) > tolerance) return false;

      return isAngleWithinFibArc(Math.atan2(y - arc.cy, x - arc.cx), arc.startAngle, arc.endAngle);
    })
  ) {
    return true;
  }

  return model.polylines.some((polyline) => {
    for (let index = 0; index < polyline.points.length - 1; index += 1) {
      if (getDistanceToSegment(x, y, polyline.points[index]!, polyline.points[index + 1]!) <= tolerance) {
        return true;
      }
    }
    return false;
  });
};
