import { getCanvasFont } from '@/features/chart/lib/canvas-text';
import { maxOf, minOf } from '@/features/chart/lib/math';
import { formatCompact } from '@/features/chart/lib/number-format';
import { clipToPlotArea } from '@/features/chart/lib/plot-geometry';
import { createPriceTicks } from '@/features/chart/lib/price-axis';
import { formatPrice } from '@/features/chart/lib/price-format';
import type { IndexedCandle } from '@/features/chart/lib/painters/series';
import type { Candle } from '@/features/chart/types/market';
import type {
  ChartCanvasArea,
  ChartSettingsState,
  OscillatorPaneArea,
  Palette,
  ThemeName,
  ViewRange,
} from '@/features/chart/types/rendering';
import {
  getIndicatorDefinition,
  type ActiveIndicator,
  type IndicatorComputedSeries,
} from '@/lib/indicators';

/**
 * Everything the indicator painters read out of `drawChart`'s scope — the volume
 * bars under the price plot, and the stacked oscillator panes below them. Same
 * contract as `ChartSeriesPaintEnv` and `ChartChromePaintEnv`: one object built
 * once per draw and destructured by the callee, so a painter can never quietly
 * reach for a variable the caller did not mean to share.
 *
 * Unlike the chrome env this one does not have to split: both blocks run at the
 * same point in the draw order, after the price-axis label stack and before the
 * axis frame.
 */
export interface ChartIndicatorPaintEnv {
  ctx: CanvasRenderingContext2D;
  palette: Palette;
  theme: ThemeName;
  dpr: number;
  chartSettings: ChartSettingsState;

  canvasWidth: number;
  candleWidth: number;
  xForIndex: (index: number) => number;

  candles: Candle[];
  visibleIndexedCandles: IndexedCandle[];
  viewRange: ViewRange;
  firstVisibleIndex: number;

  volumeArea: ChartCanvasArea;
  /** Undefined when the pane has no volume indicator; the caller guards on it. */
  paneVisibleVolumeIndicator: ActiveIndicator | undefined;

  oscillatorPaneAreas: OscillatorPaneArea[];
  activeIndicatorSeries: Record<string, IndicatorComputedSeries>;
  indicatorPaneFontSize: number;
}

export const formatIndicatorNumber = (value: number | null | undefined) => {
  if (value === null || value === undefined || !Number.isFinite(value)) return '-';
  if (Math.abs(value) >= 1000) return formatCompact(value);
  return value.toFixed(Math.abs(value) < 10 ? 2 : 2);
};

type IndicatorComputedLine = IndicatorComputedSeries['lines'][number];

export const lastDrawableIndex = (computed: IndicatorComputedSeries, candleCount: number, viewEndIndex: number) => {
  const longestLine = computed.lines.reduce((max, line) => Math.max(max, line.values.length), candleCount);
  return Math.min(longestLine - 1, Math.ceil(viewEndIndex) - 1);
};

/**
 * The pane's value bounds, with room for badge markers.
 *
 * A badge is drawn outside the bar it marks, in pixels, so without extra value room the plot clip
 * cuts it in half. Only the side a visible badge points to is padded, and the padding is solved in
 * pixels, so a pane whose signals are scrolled out of view keeps its full height for the plot.
 * With no markers this is the plain 8% padding every oscillator pane has always used.
 */
export const getIndicatorPaneValueBounds = (
  computed: IndicatorComputedSeries,
  rawMin: number,
  rawMax: number,
  paneHeight: number,
  startIndex: number,
  endIndex: number
) => {
  const range = rawMax - rawMin || Math.max(1, Math.abs(rawMax) * 0.1);
  const basePadding = range * 0.08;
  const visibleMarkers = computed.markers?.filter(
    (marker) => marker.index >= startIndex && marker.index <= endIndex
  );
  const badgeRoom = Math.min(24, paneHeight * 0.2);
  const topRoom = visibleMarkers?.some((marker) => marker.position === 'above') ? badgeRoom : 0;
  const bottomRoom = visibleMarkers?.some((marker) => marker.position === 'below') ? badgeRoom : 0;
  const innerHeight = Math.max(24, paneHeight - topRoom - bottomRoom);
  const valuePerPixel = (range + basePadding * 2) / innerHeight;

  return {
    minValue: rawMin - basePadding - bottomRoom * valuePerPixel,
    maxValue: rawMax + basePadding + topRoom * valuePerPixel,
  };
};

export const drawIndicatorSeriesLine = (
  ctx: CanvasRenderingContext2D,
  line: IndicatorComputedLine,
  startIndex: number,
  endIndex: number,
  xForIndex: (index: number) => number,
  valueToY: (value: number) => number,
  defaultLineWidth: number
) => {
  if (line.hidden) return;

  const style = line.style ?? 'line';
  const lineWidth = line.lineWidth ?? defaultLineWidth;
  const firstIndex = Math.max(0, startIndex);
  const maxIndex = Math.min(endIndex, line.values.length - 1);
  const getZeroBaseline = () => {
    const zeroY = valueToY(0);
    // Logarithmic scales cannot represent zero. The smallest positive price keeps
    // the fill finite and on the correct side of an inverted scale; the pane clips it.
    return Number.isFinite(zeroY) ? zeroY : valueToY(Number.MIN_VALUE);
  };
  const drawPriceLine = () => {
    if (!line.priceLine) return;
    for (let index = line.values.length - 1; index >= 0; index -= 1) {
      const value = line.values[index];
      if (value === null || value === undefined || !Number.isFinite(value)) continue;
      const y = valueToY(value);
      if (!Number.isFinite(y)) return;
      ctx.save();
      ctx.strokeStyle = line.colors?.[index] ?? line.color;
      ctx.lineWidth = lineWidth;
      ctx.setLineDash([4, 4]);
      ctx.beginPath();
      ctx.moveTo(xForIndex(firstIndex), y);
      ctx.lineTo(xForIndex(endIndex), y);
      ctx.stroke();
      ctx.restore();
      return;
    }
  };

  if (style === 'histogram' || style === 'columns') {
    const baseline = getZeroBaseline();
    if (Number.isFinite(baseline)) {
      for (let index = firstIndex; index <= maxIndex; index += 1) {
        const value = line.values[index];
        if (value === null || value === undefined || !Number.isFinite(value)) continue;
        const x = xForIndex(index);
        const y = valueToY(value);
        if (!Number.isFinite(y)) continue;
        const width =
          style === 'columns'
            ? Math.max(1, Math.abs(xForIndex(index + 1) - x) * 0.7)
            : Math.max(1, lineWidth);
        ctx.fillStyle = line.colors?.[index] ?? line.color;
        ctx.fillRect(x - width / 2, Math.min(y, baseline), width, Math.max(1, Math.abs(baseline - y)));
      }
    }
    drawPriceLine();
    return;
  }

  if (style === 'dots' || style === 'cross') {
    for (let index = firstIndex; index <= maxIndex; index += 1) {
      const value = line.values[index];
      if (value === null || value === undefined || !Number.isFinite(value)) continue;

      const x = xForIndex(index);
      const y = valueToY(value);
      if (!Number.isFinite(y)) continue;
      const pointColor = line.colors?.[index] ?? line.color;

      if (style === 'dots') {
        ctx.fillStyle = pointColor;
        ctx.beginPath();
        ctx.arc(x, y, 1.7, 0, Math.PI * 2);
        ctx.fill();
      } else {
        ctx.strokeStyle = pointColor;
        ctx.lineWidth = 1.4;
        ctx.beginPath();
        ctx.moveTo(x - 3, y);
        ctx.lineTo(x + 3, y);
        ctx.moveTo(x, y - 3);
        ctx.lineTo(x, y + 3);
        ctx.stroke();
      }
    }
    drawPriceLine();
    return;
  }

  const isStep = style === 'step' || style === 'step-breaks' || style === 'step-diamonds';
  const isArea = style === 'area' || style === 'area-breaks';
  const breakOnNull =
    style === 'line-breaks' || style === 'step-breaks' || style === 'area-breaks';
  const connectNulls = !breakOnNull && (line.connectNulls ?? style === 'area');
  let pathColor: string | null = null;
  let pathPoints: Array<{ x: number; y: number }> = [];

  const flushPath = () => {
    if (pathColor !== null && pathPoints.length > 1) {
      if (isArea) {
        const baseline = getZeroBaseline();
        const firstPoint = pathPoints[0];
        const lastPoint = pathPoints[pathPoints.length - 1];
        if (firstPoint && lastPoint && Number.isFinite(baseline)) {
          ctx.save();
          ctx.fillStyle = pathColor;
          ctx.globalAlpha *= 0.18;
          ctx.beginPath();
          ctx.moveTo(firstPoint.x, baseline);
          pathPoints.forEach((point) => ctx.lineTo(point.x, point.y));
          ctx.lineTo(lastPoint.x, baseline);
          ctx.closePath();
          ctx.fill();
          ctx.restore();
        }
      }
      ctx.save();
      if (line.dashed) ctx.setLineDash([5, 4]);
      ctx.strokeStyle = pathColor;
      ctx.lineWidth = lineWidth;
      ctx.lineJoin = 'round';
      ctx.beginPath();
      pathPoints.forEach((point, pointIndex) => {
        if (pointIndex === 0) ctx.moveTo(point.x, point.y);
        else ctx.lineTo(point.x, point.y);
      });
      ctx.stroke();
      ctx.restore();
    }
    pathColor = null;
    pathPoints = [];
  };

  for (let index = firstIndex; index <= maxIndex; index += 1) {
    const value = line.values[index];
    if (value === null || value === undefined || !Number.isFinite(value)) {
      if (!connectNulls) flushPath();
      continue;
    }

    const x = xForIndex(index);
    const y = valueToY(value);
    if (!Number.isFinite(y)) {
      flushPath();
      continue;
    }
    const pointColor = line.colors?.[index] ?? line.color;

    if (pathColor !== null && (pointColor !== pathColor || line.breakBefore?.[index])) {
      // A joined line carries its last point into the new colour, so the segment into this
      // point is drawn, in this point's colour.
      const carriedPoint =
        line.joinColorChanges && !line.breakBefore?.[index] ? pathPoints[pathPoints.length - 1] : undefined;
      flushPath();
      if (carriedPoint) {
        pathColor = pointColor;
        pathPoints.push(carriedPoint);
      }
    }

    if (pathColor === null) {
      pathColor = pointColor;
      pathPoints.push({ x, y });
      continue;
    }

    if (isStep) {
      const previous = pathPoints[pathPoints.length - 1];
      if (previous && previous.y !== y) {
        pathPoints.push({ x, y: previous.y });
      }
    }
    pathPoints.push({ x, y });
  }

  flushPath();
  if (style === 'step-diamonds') {
    for (let index = firstIndex; index <= maxIndex; index += 1) {
      const value = line.values[index];
      if (value === null || value === undefined || !Number.isFinite(value)) continue;
      const x = xForIndex(index);
      const y = valueToY(value);
      if (!Number.isFinite(y)) continue;
      ctx.fillStyle = line.colors?.[index] ?? line.color;
      ctx.beginPath();
      ctx.moveTo(x, y - 3);
      ctx.lineTo(x + 3, y);
      ctx.lineTo(x, y + 3);
      ctx.lineTo(x - 3, y);
      ctx.closePath();
      ctx.fill();
    }
  }
  drawPriceLine();
};

export const drawIndicatorFills = (
  ctx: CanvasRenderingContext2D,
  computed: IndicatorComputedSeries,
  startIndex: number,
  endIndex: number,
  xForIndex: (index: number) => number,
  valueToY: (value: number) => number
) => {
  computed.fills?.forEach((fill) => {
    const upperLine = computed.lines[fill.upper];
    const lowerLine = computed.lines[fill.lower];
    if (!upperLine || !lowerLine) return;

    const firstIndex = Math.max(0, startIndex);
    const maxIndex = Math.min(endIndex, upperLine.values.length - 1, lowerLine.values.length - 1);
    let runColor: string | null = null;
    let topPoints: Array<{ x: number; y: number }> = [];
    let bottomPoints: Array<{ x: number; y: number }> = [];

    const flushRun = () => {
      if (runColor !== null && topPoints.length > 1) {
        ctx.fillStyle = runColor;
        ctx.beginPath();
        topPoints.forEach((point, pointIndex) => {
          if (pointIndex === 0) ctx.moveTo(point.x, point.y);
          else ctx.lineTo(point.x, point.y);
        });
        for (let pointIndex = bottomPoints.length - 1; pointIndex >= 0; pointIndex -= 1) {
          ctx.lineTo(bottomPoints[pointIndex].x, bottomPoints[pointIndex].y);
        }
        ctx.closePath();
        ctx.fill();
      }
      runColor = null;
      topPoints = [];
      bottomPoints = [];
    };

    for (let index = firstIndex; index <= maxIndex; index += 1) {
      const upperValue = upperLine.values[index];
      const lowerValue = lowerLine.values[index];
      if (
        upperValue === null ||
        upperValue === undefined ||
        lowerValue === null ||
        lowerValue === undefined ||
        !Number.isFinite(upperValue) ||
        !Number.isFinite(lowerValue)
      ) {
        // An empty bar ends the fill even where its lines join across it: Pine's fill() leaves
        // gaps unfilled by default (fillgaps = false).
        flushRun();
        continue;
      }

      const color = fill.color ?? (upperValue >= lowerValue ? fill.upColor : fill.downColor);
      if (!color) {
        flushRun();
        continue;
      }

      const upperY = valueToY(upperValue);
      const lowerY = valueToY(lowerValue);
      if (!Number.isFinite(upperY) || !Number.isFinite(lowerY)) {
        flushRun();
        continue;
      }

      const top = { x: xForIndex(index), y: upperY };
      const bottom = { x: xForIndex(index), y: lowerY };

      if (runColor !== null && color !== runColor) {
        topPoints.push(top);
        bottomPoints.push(bottom);
        flushRun();
      }

      if (runColor === null) runColor = color;
      topPoints.push(top);
      bottomPoints.push(bottom);
    }

    flushRun();
  });
};

/**
 * Straight connectors between two bars in the pane's value space — the divergence line joining
 * two MACD pivots. Kept separate from the line painter because neighbouring segments may share a
 * pivot bar, which a single value-per-index series cannot represent.
 */
export const drawIndicatorSegments = (
  ctx: CanvasRenderingContext2D,
  computed: IndicatorComputedSeries,
  startIndex: number,
  endIndex: number,
  xForIndex: (index: number) => number,
  valueToY: (value: number) => number
) => {
  computed.segments?.forEach((segment) => {
    if (segment.toIndex < startIndex || segment.fromIndex > endIndex) return;

    const fromY = valueToY(segment.fromValue);
    const toY = valueToY(segment.toValue);
    if (!Number.isFinite(fromY) || !Number.isFinite(toY)) return;

    ctx.save();
    ctx.strokeStyle = segment.color;
    ctx.lineWidth = segment.lineWidth ?? 1.4;
    if (segment.dashed) ctx.setLineDash([4, 3]);
    ctx.beginPath();
    ctx.moveTo(xForIndex(segment.fromIndex), fromY);
    ctx.lineTo(xForIndex(segment.toIndex), toY);
    ctx.stroke();
    ctx.restore();
  });
};

export const drawIndicatorMarkers = (
  ctx: CanvasRenderingContext2D,
  computed: IndicatorComputedSeries,
  startIndex: number,
  endIndex: number,
  xForIndex: (index: number) => number,
  priceToY: (price: number) => number,
  fontSize: number
) => {
  computed.markers?.forEach((marker) => {
    if (marker.index < startIndex || marker.index > endIndex) return;

    const x = xForIndex(marker.index);
    const baseY = priceToY(marker.price);
    if (!Number.isFinite(baseY)) return;
    ctx.fillStyle = marker.color;

    if (marker.shape === 'triangleUp' || marker.shape === 'triangleDown') {
      const y = marker.position === 'above' ? baseY - 9 : baseY + 9;
      ctx.beginPath();
      if (marker.shape === 'triangleUp') {
        ctx.moveTo(x, y - 3.5);
        ctx.lineTo(x - 4, y + 3.5);
        ctx.lineTo(x + 4, y + 3.5);
      } else {
        ctx.moveTo(x, y + 3.5);
        ctx.lineTo(x - 4, y - 3.5);
        ctx.lineTo(x + 4, y - 3.5);
      }
      ctx.closePath();
      ctx.fill();
      return;
    }

    if (marker.shape === 'arrowUp' || marker.shape === 'arrowDown') {
      // thinkorswim's signal arrow: a 6px head on a 2px shaft, 13px tip to tail, pointing at the
      // bar from 2px beyond the price.
      const toward = marker.position === 'above' ? 1 : -1;
      const tipY = baseY - toward * 2;
      const headBaseY = tipY - toward * 6;
      const tailY = tipY - toward * 13;
      ctx.beginPath();
      ctx.moveTo(x, tipY);
      ctx.lineTo(x + 4, headBaseY);
      ctx.lineTo(x + 1, headBaseY);
      ctx.lineTo(x + 1, tailY);
      ctx.lineTo(x - 1, tailY);
      ctx.lineTo(x - 1, headBaseY);
      ctx.lineTo(x - 4, headBaseY);
      ctx.closePath();
      ctx.fill();
      return;
    }

    if (marker.shape === 'cross') {
      ctx.strokeStyle = marker.color;
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.moveTo(x - 4, baseY);
      ctx.lineTo(x + 4, baseY);
      ctx.moveTo(x, baseY - 4);
      ctx.lineTo(x, baseY + 4);
      ctx.stroke();
      return;
    }

    const text = marker.text ?? formatPrice(marker.price);
    ctx.font = getCanvasFont(Math.max(11, fontSize - 3));

    // A marker that names its text colour is a filled badge, the way Pine draws
    // shape.labelup / shape.labeldown.
    if (marker.textColor) {
      ctx.save();
      const paddingX = 4;
      const paddingY = 3;
      const badgeWidth = ctx.measureText(text).width + paddingX * 2;
      const badgeHeight = Math.max(11, fontSize - 3) + paddingY * 2;
      const badgeX = x - badgeWidth / 2;
      const badgeY = marker.position === 'above' ? baseY - 6 - badgeHeight : baseY + 6;

      ctx.beginPath();
      if (typeof ctx.roundRect === 'function') {
        ctx.roundRect(badgeX, badgeY, badgeWidth, badgeHeight, 3);
      } else {
        ctx.rect(badgeX, badgeY, badgeWidth, badgeHeight);
      }
      ctx.fillStyle = marker.color;
      ctx.fill();

      // The pointer that ties the badge to its bar.
      ctx.beginPath();
      if (marker.position === 'above') {
        ctx.moveTo(x - 3.5, badgeY + badgeHeight);
        ctx.lineTo(x + 3.5, badgeY + badgeHeight);
        ctx.lineTo(x, badgeY + badgeHeight + 4);
      } else {
        ctx.moveTo(x - 3.5, badgeY);
        ctx.lineTo(x + 3.5, badgeY);
        ctx.lineTo(x, badgeY - 4);
      }
      ctx.closePath();
      ctx.fill();

      ctx.fillStyle = marker.textColor;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(text, x, badgeY + badgeHeight / 2);
      ctx.restore();
      return;
    }

    ctx.textAlign = 'center';
    ctx.fillText(text, x, marker.position === 'above' ? baseY - 7 : baseY + 15);
  });
};

/**
 * The volume histogram under the price plot. The caller keeps the
 * `paneShowVolume && volumeArea.height > 0` guard, the way it keeps the replay
 * guard around `drawReplayMarks`.
 */
export const drawVolumeBars = ({
  ctx,
  palette,
  theme,
  volumeArea,
  visibleIndexedCandles,
  candleWidth,
  xForIndex,
  paneVisibleVolumeIndicator,
}: ChartIndicatorPaintEnv) => {
  const maxVolume = maxOf(visibleIndexedCandles.map(({ candle }) => candle.volume), 1);
  const volumeDefinition = paneVisibleVolumeIndicator
    ? getIndicatorDefinition(paneVisibleVolumeIndicator.definitionId)
    : getIndicatorDefinition('volume');
  const volumeUpColor =
    paneVisibleVolumeIndicator?.settings.color ?? volumeDefinition.defaults.color ?? palette.greenSoft;
  const volumeDownColor =
    paneVisibleVolumeIndicator?.settings.secondaryColor ?? volumeDefinition.defaults.secondaryColor ?? palette.redSoft;
  ctx.strokeStyle = palette.grid;
  ctx.beginPath();
  ctx.moveTo(volumeArea.left, volumeArea.top);
  ctx.lineTo(volumeArea.left + volumeArea.width, volumeArea.top);
  ctx.stroke();

  visibleIndexedCandles.forEach(({ candle, index }) => {
    const x = xForIndex(index);
    const barHeight = Math.max(1, (candle.volume / maxVolume) * volumeArea.height);
    ctx.globalAlpha = theme === 'dark' ? 0.42 : 0.34;
    ctx.fillStyle = candle.close >= candle.open ? volumeUpColor : volumeDownColor;
    ctx.fillRect(x - candleWidth / 2, volumeArea.top + volumeArea.height - barHeight, candleWidth, barHeight);
    ctx.globalAlpha = 1;
  });
};

/**
 * The stacked oscillator panes below the volume area — background, guide band,
 * value grid, guide lines, fills, histogram, lines, frame and min/max labels.
 * The loop parameter is an `OscillatorPaneArea`, not a `ChartPaneState`.
 */
export const drawOscillatorPanes = ({
  ctx,
  palette,
  theme,
  dpr,
  chartSettings,
  canvasWidth,
  candleWidth,
  xForIndex,
  candles,
  visibleIndexedCandles,
  viewRange,
  firstVisibleIndex,
  oscillatorPaneAreas,
  activeIndicatorSeries,
  indicatorPaneFontSize,
}: ChartIndicatorPaintEnv) => {
  oscillatorPaneAreas.forEach((pane) => {
    const computed = activeIndicatorSeries[pane.indicator.id];
    const definition = getIndicatorDefinition(pane.indicator.definitionId);
    if (!computed || pane.height <= 0) return;

    const visibleValues = [
      ...computed.lines.filter((line) => !line.hidden).flatMap((line) =>
        visibleIndexedCandles
          .map(({ index }) => line.values[index])
          .filter((value): value is number => value !== null && value !== undefined && Number.isFinite(value))
      ),
      ...(computed.histogram
        ? visibleIndexedCandles
            .map(({ index }) => computed.histogram?.[index])
            .filter((value): value is number => value !== null && value !== undefined && Number.isFinite(value))
        : []),
      ...(computed.guideLines?.map((guide) => guide.value) ?? []),
    ];

    if (computed.noData || visibleValues.length === 0) {
      ctx.save();
      clipToPlotArea(ctx, pane, dpr);
      ctx.fillStyle = theme === 'dark' ? 'rgba(13, 18, 27, 0.46)' : 'rgba(255, 255, 255, 0.42)';
      ctx.fillRect(pane.left, pane.top, pane.width, pane.height);

      if (computed.noData) {
        ctx.fillStyle = palette.text;
        ctx.globalAlpha = 0.66;
        ctx.font = getCanvasFont(indicatorPaneFontSize);
        ctx.textAlign = 'center';
        ctx.fillText(
          'No data available for this symbol',
          pane.left + pane.width / 2,
          pane.top + pane.height / 2 + 4
        );
        ctx.globalAlpha = 1;
      }
      ctx.restore();

      ctx.strokeStyle = palette.axisBorder;
      ctx.beginPath();
      ctx.moveTo(pane.left, pane.top);
      ctx.lineTo(pane.left + pane.width, pane.top);
      ctx.lineTo(pane.left + pane.width, pane.top + pane.height);
      ctx.stroke();
      return;
    }

    const rawMin = computed.min ?? minOf(visibleValues);
    const rawMax = computed.max ?? maxOf(visibleValues);
    const paneEndIndex = lastDrawableIndex(computed, candles.length, viewRange.endIndex);
    const { minValue, maxValue } = getIndicatorPaneValueBounds(
      computed,
      rawMin,
      rawMax,
      pane.height,
      firstVisibleIndex,
      paneEndIndex
    );
    const valueRange = maxValue - minValue || 1;
    const valueToY = (value: number) => pane.top + ((maxValue - value) / valueRange) * pane.height;

    ctx.save();
    clipToPlotArea(ctx, pane, dpr);

    ctx.fillStyle = theme === 'dark' ? 'rgba(13, 18, 27, 0.46)' : 'rgba(255, 255, 255, 0.42)';
    ctx.fillRect(pane.left, pane.top, pane.width, pane.height);

    if (computed.guideBand) {
      const bandTop = valueToY(Math.max(computed.guideBand.from, computed.guideBand.to));
      const bandBottom = valueToY(Math.min(computed.guideBand.from, computed.guideBand.to));
      ctx.fillStyle = computed.guideBand.color;
      ctx.fillRect(pane.left, bandTop, pane.width, Math.max(1, bandBottom - bandTop));
    }

    const tickInfo = createPriceTicks(minValue, maxValue, pane.height);
    if (chartSettings.showGridLines) {
      tickInfo.ticks.forEach((tick) => {
        const y = valueToY(tick);
        if (y < pane.top || y > pane.top + pane.height) return;

        const alignedY = Math.round(y) + 0.5;
        ctx.strokeStyle = palette.grid;
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(pane.left, alignedY);
        ctx.lineTo(pane.left + pane.width, alignedY);
        ctx.stroke();
      });
    }

    computed.guideLines?.forEach((guide) => {
      const y = valueToY(guide.value);
      ctx.strokeStyle = palette.gridStrong;
      ctx.setLineDash([4, 4]);
      ctx.beginPath();
      ctx.moveTo(pane.left, y);
      ctx.lineTo(pane.left + pane.width, y);
      ctx.stroke();
      ctx.setLineDash([]);
    });

    drawIndicatorFills(ctx, computed, firstVisibleIndex, paneEndIndex, xForIndex, valueToY);

    if (computed.histogram) {
      const zeroY = valueToY(0);
      visibleIndexedCandles.forEach(({ index }) => {
        const value = computed.histogram?.[index];
        if (value === null || value === undefined) return;

        const x = xForIndex(index);
        const y = valueToY(value);
        ctx.fillStyle =
          computed.histogramColors?.[index] ??
          (value >= 0
            ? computed.histogramPositive ?? palette.greenSoft
            : computed.histogramNegative ?? palette.redSoft);
        ctx.fillRect(
          x - candleWidth / 2,
          Math.min(zeroY, y),
          Math.max(1, candleWidth),
          Math.max(1, Math.abs(zeroY - y))
        );
      });
    }

    computed.lines.forEach((line) => {
      drawIndicatorSeriesLine(ctx, line, firstVisibleIndex, paneEndIndex, xForIndex, valueToY, 1.35);
    });

    drawIndicatorSegments(ctx, computed, firstVisibleIndex, paneEndIndex, xForIndex, valueToY);
    drawIndicatorMarkers(
      ctx,
      computed,
      firstVisibleIndex,
      Math.min(candles.length - 1, paneEndIndex),
      xForIndex,
      valueToY,
      indicatorPaneFontSize
    );

    ctx.restore();

    ctx.strokeStyle = palette.axisBorder;
    ctx.beginPath();
    ctx.moveTo(pane.left, pane.top);
    ctx.lineTo(pane.left + pane.width, pane.top);
    ctx.lineTo(pane.left + pane.width, pane.top + pane.height);
    ctx.stroke();

    ctx.textAlign = 'right';
    ctx.fillStyle = palette.text;
    ctx.fillText(formatIndicatorNumber(rawMax), canvasWidth - 8, pane.top + indicatorPaneFontSize + 5);
    ctx.fillText(formatIndicatorNumber(rawMin), canvasWidth - 8, pane.top + pane.height - 7);

    if (definition.formula === 'rsi' || definition.formula === 'stochastic') {
      const midLabelY = valueToY(50) + 4;
      if (midLabelY > pane.top + indicatorPaneFontSize + 10 && midLabelY < pane.top + pane.height - 12) {
        ctx.fillText('50.00', canvasWidth - 8, midLabelY);
      }
    }
  });
};
