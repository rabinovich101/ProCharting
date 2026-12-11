import { getLogicalIndexAtTime } from '@/features/chart/lib/bar-index';
import type { ChartAlertLine, ChartAlertLineRail } from '@/features/chart/lib/chart-alert-lines';
import { getDrawingAnchorTime } from '@/features/chart/lib/drawing-anchors';
import type { DrawingToolId } from '@/features/chart/types/drawing-tools';
import type { ChartDrawing } from '@/features/chart/types/drawings';
import type { Candle } from '@/features/chart/types/market';

/**
 * The lines of a drawing an alert can compare with, in the geometry `getDrawingRenderedSegments`
 * paints (`drawing-geometry.ts`). A channel offers each of its lines.
 */
const DRAWING_ALERT_LINE_RAILS: Partial<Record<DrawingToolId, readonly ChartAlertLineRail[]>> = {
  'horizontal-line': ['base'],
  'horizontal-ray': ['base'],
  'cross-line': ['base'],
  'trend-line': ['base'],
  ray: ['base'],
  'extended-line': ['base'],
  'info-line': ['base'],
  'trend-angle': ['base'],
  arrow: ['base'],
  'regression-trend': ['base'],
  'parallel-channel': ['base', 'offset', 'middle'],
  'flat-top-bottom': ['first', 'second'],
  'disjoint-channel': ['first', 'second'],
};

export const getDrawingAlertLineRails = (kind: DrawingToolId): readonly ChartAlertLineRail[] =>
  DRAWING_ALERT_LINE_RAILS[kind] ?? [];

/**
 * One line of a drawing as the points an alert stores, on the series the alert reads. `candles`
 * and `intervalMs` are that series' bars: they place an anchor stored without a time, and a
 * parallel channel's width, which is measured on the bar of its third anchor.
 */
export const getDrawingAlertLine = (
  drawing: ChartDrawing,
  rail: ChartAlertLineRail,
  candles: readonly Candle[],
  intervalMs: number,
): ChartAlertLine | null => {
  if (!getDrawingAlertLineRails(drawing.kind).includes(rail)) return null;
  const points = drawing.anchors.map((anchor) => ({
    time: getDrawingAnchorTime(anchor, candles as Candle[], intervalMs),
    price: anchor.price,
  }));
  const [first, second, third, fourth] = points;
  if (!first || !points.every((point) => Number.isFinite(point.time) && Number.isFinite(point.price))) {
    return null;
  }

  switch (drawing.kind) {
    case 'horizontal-line':
    case 'cross-line':
      return { points: [first], extendStart: true, extendEnd: true };
    case 'horizontal-ray':
      return { points: [first], extendStart: false, extendEnd: true };
    default:
      break;
  }
  if (!second) return null;

  switch (drawing.kind) {
    case 'trend-line':
      return {
        points: [first, second],
        extendStart: drawing.extend === 'left' || drawing.extend === 'both',
        extendEnd: drawing.extend === 'right' || drawing.extend === 'both',
      };
    case 'ray':
      return { points: [first, second], extendStart: false, extendEnd: true };
    case 'extended-line':
      return { points: [first, second], extendStart: true, extendEnd: true };
    case 'info-line':
    case 'trend-angle':
    case 'arrow':
    case 'regression-trend':
      return { points: [first, second], extendStart: false, extendEnd: false };
    case 'flat-top-bottom': {
      if (!third) return null;
      const price = rail === 'first' ? first.price : third.price;
      return {
        points: [
          { time: first.time, price },
          { time: second.time, price },
        ],
        extendStart: false,
        extendEnd: false,
      };
    }
    case 'disjoint-channel': {
      if (rail === 'first') return { points: [first, second], extendStart: false, extendEnd: false };
      if (!third || !fourth) return null;
      return { points: [third, fourth], extendStart: false, extendEnd: false };
    }
    case 'parallel-channel': {
      if (!third) return null;
      const extendStart = drawing.extend === 'left' || drawing.extend === 'both';
      const extendEnd = drawing.extend === 'right' || drawing.extend === 'both';
      if (rail === 'base') return { points: [first, second], extendStart, extendEnd };
      // The rail is the base shifted by the third anchor's distance from it on that anchor's
      // bar; the midline by half of it.
      const firstIndex = getLogicalIndexAtTime(first.time, candles, intervalMs);
      const secondIndex = getLogicalIndexAtTime(second.time, candles, intervalMs);
      const thirdIndex = getLogicalIndexAtTime(third.time, candles, intervalMs);
      const span = secondIndex - firstIndex;
      const baseAtThird =
        Math.abs(span) < 1e-9
          ? first.price
          : first.price + ((second.price - first.price) * (thirdIndex - firstIndex)) / span;
      const shift = (third.price - baseAtThird) * (rail === 'middle' ? 0.5 : 1);
      return {
        points: [
          { time: first.time, price: first.price + shift },
          { time: second.time, price: second.price + shift },
        ],
        extendStart,
        extendEnd,
      };
    }
    default:
      return null;
  }
};
