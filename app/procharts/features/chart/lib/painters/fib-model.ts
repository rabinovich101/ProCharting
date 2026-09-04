import {
  getDistanceToSegment,
  getProjectedChannelOffset,
  getRayBoundaryPoint,
} from '@/features/chart/lib/drawing-geometry';
import {
  FIB_DEFAULT_TREND_COLOR,
  formatFibLevelValue,
} from '@/features/chart/lib/drawing-tools';
import { formatPrice } from '@/features/chart/lib/price-format';
import type { ChartDrawing } from '@/features/chart/types/drawings';
import type { ChartCanvasArea } from '@/features/chart/types/rendering';

/**
 * The Fibonacci tools' render model: every fib variant reduces to the same bag of
 * lines, polygons, arcs, bands, polylines and labels in screen space. Building it is
 * separate from painting it so the hit test can ask the identical question the painter
 * answered — one geometry, two readers.
 */
export interface FibModelPoint {
  x: number;
  y: number;
}
export interface FibModelLabel {
  text: string;
  x: number;
  y: number;
  align: CanvasTextAlign;
  baseline: CanvasTextBaseline;
  color: string;
}
export interface FibModelLine {
  start: FibModelPoint;
  end: FibModelPoint;
  color: string;
  dashed?: boolean;
  muted?: boolean;
}
export interface FibModelPolygon {
  points: FibModelPoint[];
  color: string;
}
export interface FibModelArc {
  cx: number;
  cy: number;
  radius: number;
  startAngle: number;
  endAngle: number;
  color: string;
}
interface FibModelBand {
  cx: number;
  cy: number;
  innerRadius: number;
  outerRadius: number;
  startAngle: number;
  endAngle: number;
  color: string;
}
export interface FibModelPolyline {
  points: FibModelPoint[];
  color: string;
}
export interface FibRenderModel {
  connectors: FibModelLine[];
  lines: FibModelLine[];
  polygons: FibModelPolygon[];
  arcs: FibModelArc[];
  bands: FibModelBand[];
  polylines: FibModelPolyline[];
  labels: FibModelLabel[];
}

const FIB_GOLDEN_RATIO = (1 + Math.sqrt(5)) / 2;
const createEmptyFibModel = (): FibRenderModel => ({
  connectors: [],
  lines: [],
  polygons: [],
  arcs: [],
  bands: [],
  polylines: [],
  labels: [],
});
const buildFibLevelLabelText = (drawing: ChartDrawing, value: number, price: number | null) => {
  if (!drawing.fibShowLevelLabels) return null;

  // TradingView labels the trend-based extension in percents ("61.80% (53.52)") and every
  // other fib in bare coefficients.
  const asPercent = drawing.kind === 'fib-extension';
  const valueText = asPercent ? `${(value * 100).toFixed(2)}%` : formatFibLevelValue(value);
  if (price === null || !drawing.fibShowPriceLabels) return valueText;

  return asPercent ? `${valueText} (${formatPrice(price)})` : `${valueText}(${formatPrice(price)})`;
};
const getSortedEnabledFibLevels = (drawing: ChartDrawing) =>
  drawing.fibLevels.filter((level) => level.enabled).slice().sort((first, second) => first.value - second.value);
export const getFibRenderModel = (
  drawing: ChartDrawing,
  points: FibModelPoint[],
  chartArea: ChartCanvasArea
): FibRenderModel => {
  const model = createEmptyFibModel();
  const first = points[0];
  const second = points[1];
  if (!first || !second) return model;

  const chartLeft = chartArea.left;
  const chartRight = chartArea.left + chartArea.width;
  const chartTop = chartArea.top;
  const chartBottom = chartArea.top + chartArea.height;
  const enabledLevels = getSortedEnabledFibLevels(drawing);
  const anchors = drawing.anchors;
  const firstPrice = anchors[0]?.price ?? 0;
  const secondPrice = anchors[1]?.price ?? 0;
  const extendLeft = drawing.extend === 'left' || drawing.extend === 'both';
  const extendRight = drawing.extend === 'right' || drawing.extend === 'both';
  const pushHorizontalLevelLabel = (
    text: string | null,
    xLeft: number,
    xRight: number,
    y: number,
    color: string,
    side: 'left' | 'right'
  ) => {
    if (!text) return;

    if (side === 'right') {
      // `extend: 'right'` pins xRight to the chart edge, so fold the label back inside there.
      if (chartRight - xRight < 84) {
        model.labels.push({ text, x: xRight - 6, y, align: 'right', baseline: 'middle', color });
      } else {
        model.labels.push({ text, x: xRight + 6, y, align: 'left', baseline: 'middle', color });
      }
      return;
    }

    if (xLeft - chartLeft < 84) {
      model.labels.push({ text, x: xLeft + 6, y: y - 4, align: 'left', baseline: 'bottom', color });
    } else {
      model.labels.push({ text, x: xLeft - 8, y, align: 'right', baseline: 'middle', color });
    }
  };
  const pushHorizontalLevels = (
    levelOrigin: FibModelPoint,
    priceOrigin: number,
    deltaY: number,
    deltaPrice: number,
    xLeftRaw: number,
    xRightRaw: number,
    labelSide: 'left' | 'right' = 'left'
  ) => {
    const xLeft = extendLeft ? chartLeft : Math.min(xLeftRaw, xRightRaw);
    const xRight = extendRight ? chartRight : Math.max(xLeftRaw, xRightRaw);
    const levelLines = enabledLevels.map((level) => ({
      level,
      y: levelOrigin.y + deltaY * level.value,
      price: priceOrigin + deltaPrice * level.value,
    }));

    levelLines.forEach((line) => {
      model.lines.push({
        start: { x: xLeft, y: line.y },
        end: { x: xRight, y: line.y },
        color: line.level.color,
      });
      pushHorizontalLevelLabel(
        buildFibLevelLabelText(drawing, line.level.value, line.price),
        xLeft,
        xRight,
        line.y,
        line.level.color,
        labelSide
      );
    });

    if (drawing.fibBackground) {
      for (let index = 0; index < levelLines.length - 1; index += 1) {
        const current = levelLines[index]!;
        const next = levelLines[index + 1]!;
        model.polygons.push({
          points: [
            { x: xLeft, y: current.y },
            { x: xRight, y: current.y },
            { x: xRight, y: next.y },
            { x: xLeft, y: next.y },
          ],
          color: next.level.color,
        });
      }
    }
  };
  const pushVerticalLevels = (origin: FibModelPoint, unit: number) => {
    if (Math.abs(unit) < 0.01) return;

    enabledLevels.forEach((level) => {
      const x = origin.x + unit * level.value;
      if (x < chartLeft - 1 || x > chartRight + 1) return;

      model.lines.push({
        start: { x, y: chartTop },
        end: { x, y: chartBottom },
        color: level.color,
      });
      if (drawing.fibShowLevelLabels) {
        model.labels.push({
          text: formatFibLevelValue(level.value),
          x: x + 4,
          y: chartBottom - 6,
          align: 'left',
          baseline: 'bottom',
          color: level.color,
        });
      }
    });
  };

  if (drawing.kind === 'fib-retracement') {
    const zeroPoint = drawing.fibReverse ? first : second;
    const onePoint = drawing.fibReverse ? second : first;
    const zeroPrice = drawing.fibReverse ? firstPrice : secondPrice;
    const onePrice = drawing.fibReverse ? secondPrice : firstPrice;

    model.connectors.push({ start: first, end: second, color: drawing.color, dashed: true, muted: true });
    pushHorizontalLevels(
      zeroPoint,
      zeroPrice,
      onePoint.y - zeroPoint.y,
      onePrice - zeroPrice,
      Math.min(first.x, second.x),
      Math.max(first.x, second.x)
    );
    return model;
  }

  if (drawing.kind === 'fib-extension') {
    // The 1 -> 2 leg previews on its own between the first and second click, the way it does
    // on TradingView, so this connector is pushed before the third anchor exists.
    model.connectors.push({ start: first, end: second, color: drawing.color, dashed: true, muted: true });

    const third = points[2];
    const thirdPrice = anchors[2]?.price ?? 0;
    if (!third) return model;

    const moveStart = drawing.fibReverse ? second : first;
    const moveEnd = drawing.fibReverse ? first : second;
    const moveStartPrice = drawing.fibReverse ? secondPrice : firstPrice;
    const moveEndPrice = drawing.fibReverse ? firstPrice : secondPrice;

    model.connectors.push({ start: second, end: third, color: drawing.color, dashed: true, muted: true });
    // TradingView spans the levels from the second anchor to the third, leaving the first
    // outside the box, and prints the labels past the box's right edge.
    pushHorizontalLevels(
      third,
      thirdPrice,
      moveEnd.y - moveStart.y,
      moveEndPrice - moveStartPrice,
      second.x,
      third.x,
      'right'
    );
    return model;
  }

  if (drawing.kind === 'fib-channel') {
    const third = points[2];
    if (!third) return model;

    const offset = getProjectedChannelOffset(first, second, third);
    const levelEnds = enabledLevels.map((level) => {
      const startPoint = { x: first.x + offset.x * level.value, y: first.y + offset.y * level.value };
      const endPoint = { x: second.x + offset.x * level.value, y: second.y + offset.y * level.value };
      return { level, startPoint, endPoint };
    });

    levelEnds.forEach(({ level, startPoint, endPoint }) => {
      const renderStart = extendLeft ? getRayBoundaryPoint(endPoint, startPoint, chartArea) : startPoint;
      const renderEnd = extendRight ? getRayBoundaryPoint(startPoint, endPoint, chartArea) : endPoint;
      model.lines.push({ start: renderStart, end: renderEnd, color: level.color });
      if (drawing.fibShowLevelLabels) {
        const labelPoint = renderStart.x <= renderEnd.x ? renderStart : renderEnd;
        model.labels.push({
          text: formatFibLevelValue(level.value),
          x: Math.max(labelPoint.x - 8, chartLeft + 6),
          y: labelPoint.y,
          align: labelPoint.x - 8 <= chartLeft + 6 ? 'left' : 'right',
          baseline: 'middle',
          color: level.color,
        });
      }
    });

    if (drawing.fibBackground) {
      for (let index = 0; index < levelEnds.length - 1; index += 1) {
        const current = levelEnds[index]!;
        const next = levelEnds[index + 1]!;
        const currentStart = extendLeft ? getRayBoundaryPoint(current.endPoint, current.startPoint, chartArea) : current.startPoint;
        const currentEnd = extendRight ? getRayBoundaryPoint(current.startPoint, current.endPoint, chartArea) : current.endPoint;
        const nextStart = extendLeft ? getRayBoundaryPoint(next.endPoint, next.startPoint, chartArea) : next.startPoint;
        const nextEnd = extendRight ? getRayBoundaryPoint(next.startPoint, next.endPoint, chartArea) : next.endPoint;
        model.polygons.push({
          points: [currentStart, currentEnd, nextEnd, nextStart],
          color: next.level.color,
        });
      }
    }
    return model;
  }

  if (drawing.kind === 'fib-time-zone') {
    model.connectors.push({ start: first, end: second, color: drawing.color, dashed: true, muted: true });
    pushVerticalLevels(first, second.x - first.x);
    return model;
  }

  if (drawing.kind === 'fib-trend-time') {
    const third = points[2];
    if (!third) return model;

    model.connectors.push({ start: first, end: second, color: drawing.color, dashed: true, muted: true });
    model.connectors.push({ start: second, end: third, color: drawing.color, dashed: true, muted: true });
    pushVerticalLevels(third, second.x - first.x);
    return model;
  }

  if (drawing.kind === 'fib-speed-fan') {
    const spanX = second.x - first.x;
    const spanY = second.y - first.y;
    if (Math.abs(spanX) < 0.01 || Math.abs(spanY) < 0.01) {
      model.connectors.push({ start: first, end: second, color: drawing.color, dashed: true, muted: true });
      return model;
    }

    const gridColor = FIB_DEFAULT_TREND_COLOR;
    const yMin = Math.min(first.y, second.y);
    const yMax = Math.max(first.y, second.y);
    const xMin = Math.min(first.x, second.x);
    const xMax = Math.max(first.x, second.x);
    enabledLevels.forEach((level) => {
      const x = first.x + spanX * level.value;
      const y = first.y + spanY * level.value;
      model.lines.push({ start: { x, y: yMin }, end: { x, y: yMax }, color: gridColor, muted: true });
      model.lines.push({ start: { x: xMin, y }, end: { x: xMax, y }, color: gridColor, muted: true });
    });

    const priceFanTargets = enabledLevels.map((level) => ({
      level,
      point: { x: second.x, y: first.y + spanY * level.value },
    }));
    priceFanTargets.forEach(({ level, point }) => {
      model.lines.push({ start: first, end: point, color: level.color });
      if (drawing.fibShowLevelLabels) {
        model.labels.push({
          text: formatFibLevelValue(level.value),
          x: point.x + (spanX >= 0 ? 6 : -6),
          y: point.y,
          align: spanX >= 0 ? 'left' : 'right',
          baseline: 'middle',
          color: level.color,
        });
      }
    });
    enabledLevels.forEach((level) => {
      const point = { x: first.x + spanX * level.value, y: second.y };
      model.lines.push({ start: first, end: point, color: level.color });
      if (drawing.fibShowLevelLabels) {
        model.labels.push({
          text: formatFibLevelValue(level.value),
          x: point.x,
          y: point.y + (spanY >= 0 ? 6 : -6),
          align: 'center',
          baseline: spanY >= 0 ? 'top' : 'bottom',
          color: level.color,
        });
      }
    });

    if (drawing.fibBackground) {
      for (let index = 0; index < priceFanTargets.length - 1; index += 1) {
        const current = priceFanTargets[index]!;
        const next = priceFanTargets[index + 1]!;
        model.polygons.push({
          points: [first, current.point, next.point],
          color: next.level.color,
        });
      }
    }
    return model;
  }

  if (drawing.kind === 'fib-circles') {
    const cx = (first.x + second.x) / 2;
    const cy = (first.y + second.y) / 2;
    const baseRadius = Math.hypot(second.x - first.x, second.y - first.y) / 2;
    if (baseRadius < 0.5) return model;

    model.connectors.push({ start: first, end: second, color: drawing.color, dashed: true, muted: true });
    const radii = enabledLevels.map((level) => ({ level, radius: baseRadius * level.value }));
    radii.forEach(({ level, radius }) => {
      if (radius <= 0) return;

      model.arcs.push({ cx, cy, radius, startAngle: 0, endAngle: Math.PI * 2, color: level.color });
      if (drawing.fibShowLevelLabels) {
        model.labels.push({
          text: formatFibLevelValue(level.value),
          x: cx,
          y: cy + radius + 4,
          align: 'center',
          baseline: 'top',
          color: level.color,
        });
      }
    });

    if (drawing.fibBackground) {
      for (let index = 0; index < radii.length - 1; index += 1) {
        const current = radii[index]!;
        const next = radii[index + 1]!;
        model.bands.push({
          cx,
          cy,
          innerRadius: Math.max(0, current.radius),
          outerRadius: next.radius,
          startAngle: 0,
          endAngle: Math.PI * 2,
          color: next.level.color,
        });
      }
    }
    return model;
  }

  if (drawing.kind === 'fib-spiral') {
    const baseRadius = Math.hypot(second.x - first.x, second.y - first.y);
    model.connectors.push({ start: first, end: second, color: drawing.color, dashed: true, muted: true });
    if (baseRadius < 2) return model;

    const baseAngle = Math.atan2(second.y - first.y, second.x - first.x);
    const rotationDirection = drawing.fibReverse ? -1 : 1;
    const maxRadius = Math.hypot(chartArea.width, chartArea.height) * 1.2;
    const spiralPoints: FibModelPoint[] = [];
    for (let theta = -6 * Math.PI; theta <= 4 * Math.PI; theta += 0.06) {
      const radius = baseRadius * FIB_GOLDEN_RATIO ** (theta / (Math.PI / 2));
      if (radius > maxRadius) break;

      spiralPoints.push({
        x: first.x + Math.cos(baseAngle + rotationDirection * theta) * radius,
        y: first.y + Math.sin(baseAngle + rotationDirection * theta) * radius,
      });
    }
    model.polylines.push({ points: spiralPoints, color: drawing.color });
    return model;
  }

  if (drawing.kind === 'fib-arcs') {
    const baseRadius = Math.hypot(second.x - first.x, second.y - first.y);
    if (baseRadius < 0.5) return model;

    model.connectors.push({ start: first, end: second, color: drawing.color, dashed: true, muted: true });
    const faceAngle = Math.atan2(first.y - second.y, first.x - second.x);
    const startAngle = faceAngle - Math.PI / 2;
    const endAngle = faceAngle + Math.PI / 2;
    const radii = enabledLevels.map((level) => ({ level, radius: baseRadius * level.value }));
    radii.forEach(({ level, radius }) => {
      if (radius <= 0) return;

      model.arcs.push({ cx: second.x, cy: second.y, radius, startAngle, endAngle, color: level.color });
      if (drawing.fibShowLevelLabels) {
        model.labels.push({
          text: formatFibLevelValue(level.value),
          x: second.x + Math.cos(faceAngle) * radius,
          y: second.y + Math.sin(faceAngle) * radius - 4,
          align: 'center',
          baseline: 'bottom',
          color: level.color,
        });
      }
    });

    if (drawing.fibBackground) {
      for (let index = 0; index < radii.length - 1; index += 1) {
        const current = radii[index]!;
        const next = radii[index + 1]!;
        model.bands.push({
          cx: second.x,
          cy: second.y,
          innerRadius: Math.max(0, current.radius),
          outerRadius: next.radius,
          startAngle,
          endAngle,
          color: next.level.color,
        });
      }
    }
    return model;
  }

  if (drawing.kind === 'fib-wedge') {
    const third = points[2];
    if (!third) return model;

    const radius = Math.hypot(second.x - first.x, second.y - first.y);
    if (radius < 0.5) return model;

    const firstRayAngle = Math.atan2(second.y - first.y, second.x - first.x);
    const secondRayAngleRaw = Math.atan2(third.y - first.y, third.x - first.x);
    let sweep = secondRayAngleRaw - firstRayAngle;
    while (sweep > Math.PI) sweep -= Math.PI * 2;
    while (sweep < -Math.PI) sweep += Math.PI * 2;
    const startAngle = sweep >= 0 ? firstRayAngle : firstRayAngle + sweep;
    const endAngle = sweep >= 0 ? firstRayAngle + sweep : firstRayAngle;

    model.lines.push({ start: first, end: second, color: drawing.color });
    model.lines.push({
      start: first,
      end: { x: first.x + Math.cos(secondRayAngleRaw) * radius, y: first.y + Math.sin(secondRayAngleRaw) * radius },
      color: drawing.color,
    });

    const radii = enabledLevels.map((level) => ({ level, radius: radius * level.value }));
    radii.forEach((entry) => {
      if (entry.radius <= 0) return;

      model.arcs.push({
        cx: first.x,
        cy: first.y,
        radius: entry.radius,
        startAngle,
        endAngle,
        color: entry.level.color,
      });
      if (drawing.fibShowLevelLabels) {
        const labelDistance = entry.radius + 8;
        model.labels.push({
          text: formatFibLevelValue(entry.level.value),
          x: first.x + Math.cos(secondRayAngleRaw) * labelDistance,
          y: first.y + Math.sin(secondRayAngleRaw) * labelDistance,
          align: 'center',
          baseline: 'middle',
          color: entry.level.color,
        });
      }
    });

    if (drawing.fibBackground) {
      for (let index = 0; index < radii.length - 1; index += 1) {
        const current = radii[index]!;
        const next = radii[index + 1]!;
        model.bands.push({
          cx: first.x,
          cy: first.y,
          innerRadius: Math.max(0, current.radius),
          outerRadius: next.radius,
          startAngle,
          endAngle,
          color: next.level.color,
        });
      }
    }
    return model;
  }

  return model;
};
export const isAngleWithinFibArc = (angle: number, startAngle: number, endAngle: number) => {
  const sweep = endAngle - startAngle;
  if (sweep >= Math.PI * 2 - 0.0001) return true;

  const normalized = ((angle - startAngle) % (Math.PI * 2) + Math.PI * 2) % (Math.PI * 2);
  return normalized <= sweep;
};
export const hitTestFibRenderModel = (model: FibRenderModel, x: number, y: number, tolerance: number) => {
  if (
    [...model.lines, ...model.connectors].some(
      (line) => getDistanceToSegment(x, y, line.start, line.end) <= tolerance
    )
  ) {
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
