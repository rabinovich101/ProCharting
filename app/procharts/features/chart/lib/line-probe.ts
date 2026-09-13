/**
 * The hovered-line value probe: given every line segment painted on a surface and where the
 * pointer is, which line is under the cursor and where does it sit inside the hovered candle's
 * column.
 *
 * Pure screen-space math over already-projected `{ x, y }`, like `drawing-geometry`. It has to
 * be screen space: a trend line is stroked straight between two projected anchors, so on a
 * logarithmic or percent scale its value at a bar is only recoverable by reading the stroke's
 * y back through the surface's own inverse scale. Interpolating the anchor prices would answer
 * a different line than the one the user is pointing at.
 */
import { getDistanceToSegment } from '@/features/chart/lib/drawing-geometry';
import { clamp } from '@/features/chart/lib/math';
import type { ChartCanvasArea } from '@/features/chart/types/rendering';
import type { IndicatorLineSeries, IndicatorSegment } from '@/lib/indicators';

export interface LineProbeSegment {
  start: { x: number; y: number };
  end: { x: number; y: number };
  color: string;
}

export interface LineProbeHit {
  /** The candle column the dot sits in. */
  x: number;
  /** Where the line crosses that column. */
  y: number;
  color: string;
  /** Pointer distance to the winning segment, so callers can pick between surfaces. */
  distance: number;
}

/** Pointer slack for a line to answer the probe, in CSS px. */
export const LINE_PROBE_TOLERANCE = 7;

/**
 * Under this horizontal span a segment is vertical: it crosses a whole column of values at
 * once, so it has no single value to label. Vertical lines and fib time zones land here.
 */
const MIN_PROBE_SEGMENT_WIDTH = 0.5;

/** Indicator plot styles that stroke a connected path. The rest are per-bar marks, not lines. */
const PROBEABLE_INDICATOR_LINE_STYLES = new Set([
  'line',
  'line-breaks',
  'step',
  'step-breaks',
  'step-diamonds',
  'area',
  'area-breaks',
]);

/**
 * Where a segment crosses `x`, or null when it is vertical or does not reach that column.
 * `spanPadding` lets a column just past a line's endpoint still read the endpoint value, which
 * is what keeps the dot alive over the last half bar of a short trend line.
 */
export const getSegmentYAtX = (
  segment: Pick<LineProbeSegment, 'start' | 'end'>,
  x: number,
  spanPadding = 0
): number | null => {
  const deltaX = segment.end.x - segment.start.x;
  if (Math.abs(deltaX) < MIN_PROBE_SEGMENT_WIDTH) return null;

  const minX = Math.min(segment.start.x, segment.end.x);
  const maxX = Math.max(segment.start.x, segment.end.x);
  if (x < minX - spanPadding || x > maxX + spanPadding) return null;

  const y =
    segment.start.y + ((clamp(x, minX, maxX) - segment.start.x) / deltaX) * (segment.end.y - segment.start.y);
  return Number.isFinite(y) ? y : null;
};

/**
 * The nearest line under the pointer, read at `columnX`. Segments the pointer is not close to
 * are ignored, so a chart full of drawings still answers with the one being pointed at.
 */
export const probeLineSegments = (
  segments: readonly LineProbeSegment[],
  pointer: { x: number; y: number },
  columnX: number,
  options: { tolerance?: number; spanPadding?: number } = {}
): LineProbeHit | null => {
  const tolerance = options.tolerance ?? LINE_PROBE_TOLERANCE;
  const spanPadding = options.spanPadding ?? 0;
  let best: LineProbeHit | null = null;

  for (const segment of segments) {
    const distance = getDistanceToSegment(pointer.x, pointer.y, segment.start, segment.end);
    if (distance > tolerance) continue;
    if (best !== null && distance >= best.distance) continue;

    const y = getSegmentYAtX(segment, columnX, spanPadding);
    if (y === null) continue;

    best = { x: columnX, y, color: segment.color, distance };
  }

  return best;
};

/**
 * The two segments an indicator line draws around one bar. Only these matter: the probe reads
 * the hovered column, and the pointer is always within half a bar of it.
 *
 * A per-bar value series makes this exact -- the dot lands on the plotted point itself, not on
 * an interpolation of it, because the column is that point's own x.
 */
export const collectIndicatorLineSegments = (
  lines: readonly IndicatorLineSeries[],
  index: number,
  xForIndex: (index: number) => number,
  valueToY: (value: number) => number
): LineProbeSegment[] => {
  const segments: LineProbeSegment[] = [];

  lines.forEach((line) => {
    if (line.hidden) return;
    if (!PROBEABLE_INDICATOR_LINE_STYLES.has(line.style ?? 'line')) return;

    const value = line.values[index];
    if (value === null || value === undefined || !Number.isFinite(value)) return;

    const point = { x: xForIndex(index), y: valueToY(value) };
    if (!Number.isFinite(point.y)) return;

    const color = line.colors?.[index] ?? line.color;
    ([index - 1, index + 1] as const).forEach((neighbourIndex) => {
      const neighbourValue = line.values[neighbourIndex];
      if (neighbourValue === null || neighbourValue === undefined || !Number.isFinite(neighbourValue)) return;
      // `breakBefore` marks the index the stroke restarts at, so the gap is always before the
      // higher of the two indexes.
      if (line.breakBefore?.[Math.max(index, neighbourIndex)]) return;

      const neighbourY = valueToY(neighbourValue);
      if (!Number.isFinite(neighbourY)) return;

      segments.push({ start: point, end: { x: xForIndex(neighbourIndex), y: neighbourY }, color });
    });
  });

  return segments;
};

/**
 * An indicator's own straight lines -- the connectors a divergence plot strokes between two
 * pivots. They are trend lines drawn by an indicator rather than a per-bar series, so they are
 * collected whole instead of per hovered bar: one segment spans many columns and carries a
 * value in each of them.
 */
export const collectIndicatorSegmentLines = (
  segments: readonly IndicatorSegment[] | undefined,
  xForIndex: (index: number) => number,
  valueToY: (value: number) => number
): LineProbeSegment[] => {
  if (!segments) return [];

  const probeSegments: LineProbeSegment[] = [];
  segments.forEach((segment) => {
    const fromY = valueToY(segment.fromValue);
    const toY = valueToY(segment.toValue);
    if (!Number.isFinite(fromY) || !Number.isFinite(toY)) return;

    probeSegments.push({
      start: { x: xForIndex(segment.fromIndex), y: fromY },
      end: { x: xForIndex(segment.toIndex), y: toY },
      color: segment.color,
    });
  });

  return probeSegments;
};

/**
 * A pane's guide lines -- RSI's 30/70 bands, MACD's zero. They are horizontal lines spanning the
 * whole plot, so they carry the same value in every column; the probe answers them like any
 * other horizontal line the user could have drawn themselves.
 */
export const collectIndicatorGuideLines = (
  guideLines: ReadonlyArray<{ value: number }> | undefined,
  chartArea: ChartCanvasArea,
  valueToY: (value: number) => number,
  color: string
): LineProbeSegment[] => {
  if (!guideLines) return [];

  const probeSegments: LineProbeSegment[] = [];
  guideLines.forEach((guide) => {
    const y = valueToY(guide.value);
    if (!Number.isFinite(y)) return;

    probeSegments.push({
      start: { x: chartArea.left, y },
      end: { x: chartArea.left + chartArea.width, y },
      color,
    });
  });

  return probeSegments;
};
