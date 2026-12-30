import {
  getChartAlertLineValueKey,
  type ChartAlertLine,
  type ChartAlertLineRail,
} from '@/features/chart/lib/chart-alert-lines';
import type {
  ChartAlert,
  ChartAlertComparator,
  ChartAlertCondition,
  ChartAlertDrawingComparator,
} from '@/features/chart/lib/chart-alerts';
import { getDrawingAnchorTime } from '@/features/chart/lib/drawing-anchors';
import { shouldRenderDrawingForSymbol } from '@/features/chart/lib/drawing-tools';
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
      // The rail is the base moved by the third point's distance from it, on that point's bar;
      // the midline by half of it. Kept as the point, not as a price: the distance is measured
      // on the bars at hand, as the chart paints it.
      return {
        points: [first, second],
        extendStart,
        extendEnd,
        shift: { time: third.time, price: third.price, fraction: rail === 'middle' ? 0.5 : 1 },
      };
    }
    default:
      return null;
  }
};

export interface DrawingAlertLineOption {
  /** The comparator's frame key, unique per line of a drawing. */
  readonly key: string;
  readonly label: string;
  readonly comparator: ChartAlertDrawingComparator;
}

const averagePrice = (line: ChartAlertLine) =>
  line.points.reduce((sum, point) => sum + point.price, 0) / line.points.length;

/** Which line of a two-line drawing is higher, so the list can say Upper and Lower. */
const RAIL_PAIR_NAMES: Partial<Record<DrawingToolId, readonly [string, string]>> = {
  'parallel-channel': ['Upper', 'Lower'],
  'flat-top-bottom': ['Top', 'Bottom'],
  'disjoint-channel': ['Upper', 'Lower'],
};

/** Alerts compare a price with a line, so only a line on the price pane can have one. */
const isOnPricePane = (drawing: ChartDrawing) => drawing.indicatorId === undefined;

/**
 * The lines an alert on this pane can compare with: every line drawing on the price pane, each
 * line of a channel on its own, named by the drawing's label (numbered when a pane has several
 * of a kind) and, for a channel, led by the line's place in it.
 */
export const getDrawingAlertLineOptions = (
  drawings: readonly ChartDrawing[],
  candles: readonly Candle[],
  intervalMs: number,
  labelFor: (kind: DrawingToolId) => string,
): DrawingAlertLineOption[] => {
  const options: DrawingAlertLineOption[] = [];
  const countByKind = new Map<DrawingToolId, number>();
  const ordered = [...drawings].sort((first, second) => first.createdAt - second.createdAt);
  for (const drawing of ordered) {
    if (!isOnPricePane(drawing)) continue;
    // A channel's midline is offered only while the chart draws it. An alert already on it keeps
    // following it.
    const rails = getDrawingAlertLineRails(drawing.kind).filter(
      (rail) => rail !== 'middle' || drawing.showMidline,
    );
    const lines = rails.flatMap((rail) => {
      const line = getDrawingAlertLine(drawing, rail, candles, intervalMs);
      return line ? [{ rail, line }] : [];
    });
    if (lines.length === 0 || lines.length !== rails.length) continue;

    const count = (countByKind.get(drawing.kind) ?? 0) + 1;
    countByKind.set(drawing.kind, count);
    const name = count === 1 ? labelFor(drawing.kind) : `${labelFor(drawing.kind)} ${count}`;
    const pairNames = RAIL_PAIR_NAMES[drawing.kind];
    const [one, other] = lines.filter(({ rail }) => rail !== 'middle');
    const higher =
      one && other && averagePrice(one.line) < averagePrice(other.line) ? other.rail : one?.rail;

    for (const { rail, line } of lines) {
      const place =
        !pairNames ? null : rail === 'middle' ? 'Middle' : rail === higher ? pairNames[0] : pairNames[1];
      // The place leads, so a field too narrow for the whole name still says which line.
      const label = place ? `${place} · ${name}` : name;
      options.push({
        key: getChartAlertLineValueKey(drawing.id, rail),
        label,
        comparator: { kind: 'drawing', drawingId: drawing.id, rail, label, line },
      });
    }
  }
  return options;
};

/** The drawn lines an alert compares with, from every condition and channel boundary. */
export const getAlertLineComparators = (
  conditions: readonly ChartAlertCondition[],
): ChartAlertDrawingComparator[] =>
  conditions.flatMap((condition) =>
    (condition.kind === 'comparison'
      ? [condition.comparator]
      : condition.kind === 'channel'
        ? [condition.lower, condition.upper]
        : []
    ).filter((comparator): comparator is ChartAlertDrawingComparator => comparator.kind === 'drawing'),
  );

/**
 * The drawings an alert is on: the ones whose lines it reads, on the price pane of its symbol. The
 * id is not enough. An older version names a drawing stored without one by its place in the list,
 * so a line of another symbol or of an indicator can come to have the id of the alert's line.
 */
export const getAlertDrawings = (
  alert: Pick<ChartAlert, 'conditions' | 'symbol'>,
  drawings: readonly ChartDrawing[],
): ChartDrawing[] => {
  const ids = new Set(getAlertLineComparators(alert.conditions).map((line) => line.drawingId));
  if (ids.size === 0) return [];
  return drawings.filter(
    (drawing) =>
      ids.has(drawing.id) &&
      isOnPricePane(drawing) &&
      shouldRenderDrawingForSymbol(drawing, alert.symbol),
  );
};

/**
 * The conditions with every line of `drawing` re-read from it, or null when none changed. An
 * alert on another symbol's series reads the drawing on that series' bars.
 */
export const refreshAlertLines = (
  conditions: readonly ChartAlertCondition[],
  drawing: ChartDrawing,
  candles: readonly Candle[],
  intervalMs: number,
): ChartAlertCondition[] | null => {
  let changed = false;
  const refresh = (comparator: ChartAlertComparator): ChartAlertComparator => {
    if (comparator.kind !== 'drawing' || comparator.drawingId !== drawing.id) return comparator;
    const line = getDrawingAlertLine(drawing, comparator.rail, candles, intervalMs);
    if (!line || JSON.stringify(line) === JSON.stringify(comparator.line)) return comparator;
    changed = true;
    return { ...comparator, line };
  };
  const next = conditions.map((condition): ChartAlertCondition => {
    if (condition.kind === 'comparison') return { ...condition, comparator: refresh(condition.comparator) };
    if (condition.kind === 'channel') {
      return { ...condition, lower: refresh(condition.lower), upper: refresh(condition.upper) };
    }
    return condition;
  });
  return changed ? next : null;
};
