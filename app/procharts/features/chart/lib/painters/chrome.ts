import {
  fitCanvasText,
  getCanvasFont,
  getFittedCanvasFontSize,
  getUiFontStack,
} from '@/features/chart/lib/canvas-text';
import { clamp } from '@/features/chart/lib/math';
import { isVerticalPlotStrokeVisible } from '@/features/chart/lib/plot-geometry';
import {
  LAST_PRICE_TEXT_COLOR,
  layoutPriceAxisLabels,
  PRICE_AXIS_TEXT_INSET,
  PRICE_SCALE_FONT_WEIGHT,
  PRICE_SCALE_TEXT_COLORS,
  type PriceAxisRenderMetrics,
} from '@/features/chart/lib/price-axis';
import { formatPriceForScale, formatPriceScaleValue } from '@/features/chart/lib/price-format';
import { formatCountdown, formatReplayBadgeDate } from '@/features/chart/lib/time-format';
import type { CursorToolId } from '@/features/chart/state/chart-workspace-store';
import type { Candle } from '@/features/chart/types/market';
import type {
  ChartCanvasArea,
  ChartSettingsState,
  MousePosition,
  Palette,
  PaneHoverState,
  PriceScaleAppearance,
  PriceScaleMode,
  ThemeName,
} from '@/features/chart/types/rendering';
import type { ReplayState } from '@/lib/replay';

/** One time-axis tick, already projected to canvas x by `drawChart`. */
export interface TimelineTickMark {
  x: number;
  label: string;
  emphasis: 'none' | 'month' | 'year';
}

/**
 * The slice the grid needs. Split out because the grid is painted *before* the
 * series, so it runs earlier in `drawChart` than the last-price and high/low
 * markers the rest of the chrome reads — the wider env cannot exist yet.
 */
export interface ChartGridPaintEnv {
  ctx: CanvasRenderingContext2D;
  palette: Palette;
  chartArea: ChartCanvasArea;
  chartSettings: ChartSettingsState;
  priceTickInfo: { ticks: number[] };
  timeTicks: TimelineTickMark[];
  scaleValueToY: (value: number) => number;
}

/**
 * Everything the rest of the chart *chrome* reads out of `drawChart`'s scope —
 * price reference lines, the price-axis label stack, the axis frame and its tick
 * text, the crosshair and the replay marks. Same contract as `ChartSeriesPaintEnv`:
 * one object built once per draw and destructured by the callee, so a painter can
 * never quietly reach for a variable the caller did not mean to share. Extends the
 * grid env rather than restating it, the way `ChartCandlePaintEnv` extends
 * `ChartSeriesPaintEnv`.
 *
 * The three function fields are bound closures rather than raw dependencies, the
 * way `DrawingSurfacePaintEnv.formatValue` already is: `formatTime` and
 * `formatSymbolName` close over component state (`activeTimeframe`, the symbol
 * search options) that has no business in a painter, and `timeForIndex` closes
 * over the pane's candles.
 */
export interface ChartChromePaintEnv extends ChartGridPaintEnv {
  canvas: HTMLCanvasElement;
  canvasHeight: number;
  dpr: number;
  theme: ThemeName;

  crosshairAreas: ChartCanvasArea[];
  timeScaleArea: ChartCanvasArea;
  volumeArea: ChartCanvasArea;
  rightAxisWidth: number;
  priceAxisMetrics: PriceAxisRenderMetrics;
  axisFontSize: number;
  /** False when a stacked indicator pane owns the shared time axis instead. */
  priceOwnsTimeScale: boolean;
  paneShowVolume: boolean;

  priceScaleAppearance: PriceScaleAppearance;
  priceScaleMode: PriceScaleMode;
  priceScaleBase: number;
  priceDecimals: number;

  timeframe: string;
  latestCandle: Candle | null;
  currentPriceY: number;
  currentPriceColor: string;
  currentPriceInside: boolean;
  currentPriceScaleLabel: string;
  previousSessionClose: number | null;
  previousSessionCloseY: number | null;
  visibleHigh: number;
  visibleHighY: number | null;
  visibleLow: number;
  visibleLowY: number | null;

  drawingPriceLabels: Array<{ y: number; price: number; color: string; selected: boolean }>;
  drawingTimeLabels: Array<{ x: number; time: number; color: string }>;

  crosshairPosition: MousePosition | null;
  crosshairPriceLabelTop: number | null;
  /** Whether the active cursor/drawing tool paints a crosshair at all. */
  cursorToolShowsCrosshair: boolean;
  cursorTool: CursorToolId;
  paneHoverState: PaneHoverState | undefined;

  timeForIndex: (index: number) => number;
  formatTime: (timestamp: number, detailed?: boolean) => string;
  formatSymbolName: () => string;
}

/** Price and time grid lines. Painted by the caller inside the plot clip. */
export const drawChartGrid = ({
  ctx,
  palette,
  chartArea,
  chartSettings,
  priceTickInfo,
  timeTicks,
  scaleValueToY,
}: ChartGridPaintEnv) => {
  if (chartSettings.showGridLines) {
    for (const scaleValue of priceTickInfo.ticks) {
      const y = scaleValueToY(scaleValue);
      if (y < chartArea.top || y > chartArea.top + chartArea.height) continue;

      const alignedY = Math.round(y) + 0.5;
      ctx.strokeStyle = palette.grid;
      ctx.beginPath();
      ctx.moveTo(chartArea.left, alignedY);
      ctx.lineTo(chartArea.left + chartArea.width, alignedY);
      ctx.stroke();
    }

    for (const tick of timeTicks) {
      const alignedX = Math.round(tick.x) + 0.5;
      ctx.strokeStyle = palette.grid;
      ctx.beginPath();
      ctx.moveTo(alignedX, chartArea.top);
      ctx.lineTo(alignedX, chartArea.top + chartArea.height);
      ctx.stroke();
    }
  }
};

/** Last price, previous session close and visible high/low. Inside the plot clip. */
export const drawPriceReferenceLines = ({
  ctx,
  palette,
  chartArea,
  chartSettings,
  priceScaleAppearance,
  currentPriceColor,
  currentPriceInside,
  currentPriceY,
  previousSessionCloseY,
  visibleHighY,
  visibleLowY,
}: ChartChromePaintEnv) => {
  const drawPriceReferenceLine = (
    y: number | null,
    color: string,
    dash: number[],
    opacity = 1
  ) => {
    if (y === null || y < chartArea.top || y > chartArea.top + chartArea.height) return;
    ctx.save();
    ctx.globalAlpha = opacity;
    ctx.strokeStyle = color;
    ctx.setLineDash(dash);
    ctx.beginPath();
    ctx.moveTo(chartArea.left, y);
    ctx.lineTo(chartArea.left + chartArea.width, y);
    ctx.stroke();
    ctx.restore();
  };

  if (
    chartSettings.showCurrentPriceLine &&
    priceScaleAppearance.showLastPriceLine &&
    currentPriceInside
  ) {
    ctx.strokeStyle = currentPriceColor;
    ctx.setLineDash([1.5, 3]);
    ctx.beginPath();
    ctx.moveTo(chartArea.left, currentPriceY);
    ctx.lineTo(chartArea.left + chartArea.width, currentPriceY);
    ctx.stroke();
    ctx.setLineDash([]);
  }
  if (priceScaleAppearance.showPreviousCloseLine) {
    drawPriceReferenceLine(previousSessionCloseY, palette.text, [5, 4], 0.72);
  }
  if (priceScaleAppearance.showHighLowLines) {
    drawPriceReferenceLine(visibleHighY, palette.green, [3, 4], 0.72);
    drawPriceReferenceLine(visibleLowY, palette.red, [3, 4], 0.72);
  }
};

/**
 * The price-axis badge stack: drawing labels, the live price (with the bar-close
 * countdown as its subtext), the symbol name, previous close and visible high/low —
 * laid out so they do not overlap each other or the crosshair badge.
 */
export const drawPriceAxisLabels = ({
  ctx,
  canvas,
  palette,
  chartArea,
  chartSettings,
  axisFontSize,
  rightAxisWidth,
  priceAxisMetrics,
  priceScaleAppearance,
  priceScaleMode,
  priceScaleBase,
  priceDecimals,
  timeframe,
  latestCandle,
  currentPriceY,
  currentPriceColor,
  currentPriceInside,
  currentPriceScaleLabel,
  previousSessionClose,
  previousSessionCloseY,
  visibleHigh,
  visibleHighY,
  visibleLow,
  visibleLowY,
  drawingPriceLabels,
  crosshairPriceLabelTop,
  formatSymbolName,
}: ChartChromePaintEnv) => {
  const axisLabelWidth = rightAxisWidth;
  const axisLabels: Array<{
    id: string;
    targetY: number;
    height: number;
    text: string;
    subtext?: string;
    color: string;
    textColor: string;
    fontWeight?: string;
    opacity?: number;
    priority?: number;
  }> = drawingPriceLabels
    .filter((label) => label.y >= chartArea.top && label.y <= chartArea.top + chartArea.height)
    .map((label, index) => ({
      id: `drawing-${index}`,
      targetY: label.y,
      height: 22,
      text: formatPriceForScale(label.price, priceScaleMode, priceScaleBase, priceDecimals),
      color: label.color,
      textColor: '#ffffff',
      opacity: label.selected ? 1 : 0.86,
      priority: label.selected ? 95 : 65,
    }));

  if (
    chartSettings.showCurrentPriceLine &&
    priceScaleAppearance.showLastPriceLabel &&
    currentPriceInside
  ) {
    const countdown = priceScaleAppearance.showCountdown
      ? formatCountdown(timeframe, latestCandle!.time)
      : '';
    axisLabels.push({
      id: 'last-price',
      targetY: currentPriceY,
      height: countdown ? 38 : 30,
      text: currentPriceScaleLabel,
      ...(countdown ? { subtext: countdown } : {}),
      color: currentPriceColor,
      textColor: LAST_PRICE_TEXT_COLOR,
      fontWeight: PRICE_SCALE_FONT_WEIGHT,
      priority: 100,
    });
  }

  if (priceScaleAppearance.showSymbolNameLabel && currentPriceInside) {
    axisLabels.push({
      id: 'symbol-name',
      targetY: currentPriceY,
      height: 22,
      text: formatSymbolName(),
      color: palette.axisBg,
      textColor: palette.textBright,
      priority: 70,
    });
  }

  if (
    priceScaleAppearance.showPreviousCloseLabel &&
    previousSessionClose !== null &&
    previousSessionCloseY !== null &&
    previousSessionCloseY >= chartArea.top &&
    previousSessionCloseY <= chartArea.top + chartArea.height
  ) {
    axisLabels.push({
      id: 'previous-close',
      targetY: previousSessionCloseY,
      height: 22,
      text: `P ${formatPriceForScale(previousSessionClose, priceScaleMode, priceScaleBase, priceDecimals)}`,
      color: palette.axisBg,
      textColor: palette.textBright,
      priority: 55,
    });
  }

  if (priceScaleAppearance.showHighLowLabels) {
    if (visibleHighY !== null && visibleHighY >= chartArea.top && visibleHighY <= chartArea.top + chartArea.height) {
      axisLabels.push({
        id: 'visible-high',
        targetY: visibleHighY,
        height: 22,
        text: `H ${formatPriceForScale(visibleHigh, priceScaleMode, priceScaleBase, priceDecimals)}`,
        color: palette.green,
        textColor: '#ffffff',
        priority: 45,
      });
    }
    if (visibleLowY !== null && visibleLowY >= chartArea.top && visibleLowY <= chartArea.top + chartArea.height) {
      axisLabels.push({
        id: 'visible-low',
        targetY: visibleLowY,
        height: 22,
        text: `L ${formatPriceForScale(visibleLow, priceScaleMode, priceScaleBase, priceDecimals)}`,
        color: palette.red,
        textColor: '#ffffff',
        priority: 45,
      });
    }
  }

  const laidOutAxisLabels = layoutPriceAxisLabels(
    axisLabels,
    chartArea.top,
    chartArea.top + chartArea.height,
    priceScaleAppearance.avoidLabelOverlap
  );
  const positionedAxisLabels =
    priceScaleAppearance.avoidLabelOverlap && crosshairPriceLabelTop !== null
      ? laidOutAxisLabels.filter(
          (label) =>
            label.top + label.height + 2 <= crosshairPriceLabelTop ||
            label.top >= crosshairPriceLabelTop + 24
        )
      : laidOutAxisLabels;
  canvas.dataset.priceScaleLabelCount = positionedAxisLabels.length.toString();
  positionedAxisLabels.forEach((label) => {
    ctx.save();
    ctx.globalAlpha = label.opacity ?? 1;
    ctx.fillStyle = label.color;
    ctx.fillRect(priceAxisMetrics.labelX(axisLabelWidth), label.top, axisLabelWidth, label.height);
    ctx.globalAlpha = 1;
    ctx.fillStyle = label.textColor;
    ctx.font = getCanvasFont(
      axisFontSize,
      getUiFontStack(),
      label.fontWeight ?? PRICE_SCALE_FONT_WEIGHT
    );
    ctx.textAlign = priceAxisMetrics.labelTextAlign;
    ctx.fillText(
      fitCanvasText(ctx, label.text, axisLabelWidth - PRICE_AXIS_TEXT_INSET * 2),
      priceAxisMetrics.labelTextX,
      label.top + (label.subtext ? 18 : Math.min(18, label.height - 7))
    );
    if (label.subtext) {
      ctx.globalAlpha = 0.84;
      const subtextMaxWidth = axisLabelWidth - PRICE_AXIS_TEXT_INSET * 2;
      const subtextFontSize = getFittedCanvasFontSize(
        ctx,
        label.subtext,
        subtextMaxWidth,
        Math.max(12, axisFontSize - 1),
        9,
      );
      ctx.font = getCanvasFont(subtextFontSize);
      ctx.fillText(
        fitCanvasText(ctx, label.subtext, subtextMaxWidth),
        priceAxisMetrics.labelTextX,
        label.top + 33
      );
    }
    ctx.restore();
  });
};

/**
 * The two axis rules, the price tick text, and — when the price pane owns the shared
 * time axis — the time tick text and any drawing time badges.
 */
export const drawAxisFrameAndTicks = ({
  ctx,
  palette,
  theme,
  chartArea,
  canvasHeight,
  timeScaleArea,
  priceAxisMetrics,
  axisFontSize,
  priceOwnsTimeScale,
  priceScaleMode,
  priceScaleBase,
  priceDecimals,
  priceTickInfo,
  timeTicks,
  scaleValueToY,
  drawingTimeLabels,
  formatTime,
}: ChartChromePaintEnv) => {
  ctx.strokeStyle = palette.axisBorder;
  ctx.beginPath();
  ctx.moveTo(priceAxisMetrics.boundaryX, chartArea.top);
  ctx.lineTo(priceAxisMetrics.boundaryX, chartArea.top + chartArea.height);
  ctx.moveTo(chartArea.left + chartArea.width, chartArea.top + chartArea.height);
  ctx.lineTo(chartArea.left, chartArea.top + chartArea.height);
  ctx.stroke();

  ctx.font = getCanvasFont(axisFontSize, getUiFontStack(), PRICE_SCALE_FONT_WEIGHT);
  ctx.textAlign = priceAxisMetrics.tickTextAlign;
  ctx.fillStyle = PRICE_SCALE_TEXT_COLORS[theme];
  for (const scaleValue of priceTickInfo.ticks) {
    const y = scaleValueToY(scaleValue);
    if (y < chartArea.top + 8 || y > chartArea.top + chartArea.height - 8) continue;
    ctx.fillText(
      formatPriceScaleValue(scaleValue, priceScaleMode, priceScaleBase, priceDecimals),
      priceAxisMetrics.tickTextX,
      y + 5
    );
  }

  if (priceOwnsTimeScale) {
    ctx.textAlign = 'center';
    for (const tick of timeTicks) {
      const emphasized = tick.emphasis !== 'none';
      ctx.font = getCanvasFont(axisFontSize, getUiFontStack(), emphasized ? '600' : '400');
      ctx.fillStyle = emphasized ? palette.textBright : palette.text;
      const labelWidth = ctx.measureText(tick.label).width;
      const labelX = clamp(
        tick.x,
        chartArea.left + labelWidth / 2,
        chartArea.left + chartArea.width - labelWidth / 2
      );
      ctx.fillText(tick.label, labelX, canvasHeight - 10);
    }

    drawingTimeLabels.forEach((label) => {
      if (label.x < chartArea.left || label.x > chartArea.left + chartArea.width || timeScaleArea.height <= 0) return;

      const labelText = formatTime(label.time, true);
      const labelWidth = ctx.measureText(labelText).width + 18;
      const labelHeight = 22;
      const labelX = clamp(label.x - labelWidth / 2, chartArea.left, chartArea.left + chartArea.width - labelWidth);
      const labelY = timeScaleArea.top + 4;

      ctx.fillStyle = label.color;
      ctx.fillRect(labelX, labelY, labelWidth, labelHeight);
      ctx.fillStyle = '#ffffff';
      ctx.textAlign = 'center';
      ctx.fillText(labelText, labelX + labelWidth / 2, labelY + 15);
    });
  }
};

/** Crosshair rules plus its price and time badges. */
export const drawCrosshair = ({
  ctx,
  palette,
  dpr,
  chartArea,
  crosshairAreas,
  timeScaleArea,
  chartSettings,
  axisFontSize,
  rightAxisWidth,
  priceAxisMetrics,
  priceOwnsTimeScale,
  priceScaleMode,
  priceScaleBase,
  priceDecimals,
  crosshairPosition,
  crosshairPriceLabelTop,
  cursorToolShowsCrosshair,
  cursorTool,
  paneHoverState,
  timeForIndex,
  formatTime,
}: ChartChromePaintEnv) => {
  const crosshairFromIndicatorPane =
    paneHoverState?.indicatorId !== null && paneHoverState?.indicatorId !== undefined;
  const crosshairXInside =
    chartSettings.showCrosshair &&
    cursorToolShowsCrosshair &&
    crosshairPosition &&
    isVerticalPlotStrokeVisible(crosshairPosition.x, chartArea, dpr);
  const crosshairYInsidePane =
    crosshairPosition &&
    (crosshairFromIndicatorPane ||
      crosshairAreas.some(
        (area) =>
          crosshairPosition.y >= area.top &&
          crosshairPosition.y <= area.top + area.height
      ));
  const crosshairInsidePricePane =
    !crosshairFromIndicatorPane &&
    crosshairPosition &&
    crosshairPosition.y >= chartArea.top &&
    crosshairPosition.y <= chartArea.top + chartArea.height;
  const crosshairInside = crosshairXInside && crosshairYInsidePane;

  if (crosshairInside && crosshairPosition) {
    const crosshairLogicalIndex = crosshairPosition.logicalIndex;

    if (cursorTool === 'demonstration' && !crosshairFromIndicatorPane) {
      if (
        paneHoverState &&
        paneHoverState.pointerArea === 'plot' &&
        paneHoverState.pointerX !== null &&
        paneHoverState.pointerY !== null
      ) {
        ctx.fillStyle = 'rgba(242, 54, 69, 0.25)';
        ctx.beginPath();
        ctx.arc(paneHoverState.pointerX, paneHoverState.pointerY, 15, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    ctx.strokeStyle = palette.crosshair;
    ctx.lineWidth = 1;
    ctx.setLineDash([4, 4]);
    ctx.beginPath();
    crosshairAreas.forEach((area) => {
      ctx.moveTo(crosshairPosition.x, area.top);
      ctx.lineTo(crosshairPosition.x, area.top + area.height);
    });
    ctx.stroke();

    if (crosshairInsidePricePane) {
      ctx.beginPath();
      ctx.moveTo(chartArea.left, crosshairPosition.y);
      ctx.lineTo(chartArea.left + chartArea.width, crosshairPosition.y);
      ctx.stroke();
    }
    ctx.setLineDash([]);

    if (crosshairInsidePricePane) {
      const priceLabel = formatPriceForScale(crosshairPosition.dataY, priceScaleMode, priceScaleBase, priceDecimals);
      const priceLabelTop = crosshairPriceLabelTop ?? crosshairPosition.y - 11;
      ctx.fillStyle = palette.axisBg;
      ctx.fillRect(
        priceAxisMetrics.labelX(rightAxisWidth),
        priceLabelTop,
        rightAxisWidth,
        22
      );
      ctx.fillStyle = palette.textBright;
      ctx.font = getCanvasFont(axisFontSize);
      ctx.textAlign = priceAxisMetrics.labelTextAlign;
      ctx.fillText(
        fitCanvasText(ctx, priceLabel, rightAxisWidth - PRICE_AXIS_TEXT_INSET * 2),
        priceAxisMetrics.labelTextX,
        priceLabelTop + 16
      );
    }

    if (priceOwnsTimeScale) {
      const timeLabel = formatTime(timeForIndex(crosshairLogicalIndex), true);
      const timeLabelWidth = ctx.measureText(timeLabel).width + 18;
      const labelX = clamp(
        crosshairPosition.x - timeLabelWidth / 2,
        chartArea.left,
        chartArea.left + chartArea.width - timeLabelWidth
      );
      ctx.fillStyle = palette.axisBg;
      ctx.fillRect(labelX, timeScaleArea.top + 4, timeLabelWidth, 22);
      ctx.fillStyle = palette.textBright;
      ctx.textAlign = 'center';
      ctx.fillText(timeLabel, labelX + timeLabelWidth / 2, timeScaleArea.top + 19);
    }
  }
};

/**
 * Spec: DESIGN.md § Bar replay. Painted last so they sit over candles and drawings.
 */
export const drawReplayMarks = (
  {
    ctx,
    palette,
    chartArea,
    volumeArea,
    timeScaleArea,
    axisFontSize,
    priceOwnsTimeScale,
    paneShowVolume,
    crosshairPosition,
    timeForIndex,
  }: ChartChromePaintEnv,
  activeReplay: ReplayState
) => {
  const replayAccent = palette.gridStrong.replace(/[\d.]+\)$/, '1)');

  // Start-point picker: veil the future, mark the bar under the pointer.
  if (activeReplay.picking && crosshairPosition && crosshairPosition.x >= chartArea.left) {
    const lineX = Math.round(crosshairPosition.x) + 0.5;
    const veilLeft = Math.min(lineX, chartArea.left + chartArea.width);

    ctx.save();
    ctx.fillStyle = palette.canvasBottom;
    ctx.globalAlpha = 0.62;
    ctx.fillRect(veilLeft, chartArea.top, chartArea.left + chartArea.width - veilLeft, chartArea.height);
    if (paneShowVolume && volumeArea.height > 0) {
      ctx.fillRect(veilLeft, volumeArea.top, chartArea.left + chartArea.width - veilLeft, volumeArea.height);
    }
    ctx.restore();

    ctx.save();
    ctx.strokeStyle = replayAccent;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(lineX, chartArea.top);
    ctx.lineTo(lineX, timeScaleArea.top);
    ctx.stroke();
    ctx.restore();

    if (priceOwnsTimeScale && timeScaleArea.height > 0) {
      const badgeText = `Re: ${formatReplayBadgeDate(timeForIndex(crosshairPosition.logicalIndex))}`;
      ctx.font = getCanvasFont(axisFontSize);
      const badgeWidth = ctx.measureText(badgeText).width + 18;
      const badgeX = clamp(
        crosshairPosition.x - badgeWidth / 2,
        chartArea.left,
        chartArea.left + chartArea.width - badgeWidth
      );
      ctx.fillStyle = replayAccent;
      ctx.fillRect(badgeX, timeScaleArea.top + 4, badgeWidth, 22);
      ctx.fillStyle = palette.canvasBottom;
      ctx.textAlign = 'center';
      ctx.fillText(badgeText, badgeX + badgeWidth / 2, timeScaleArea.top + 19);
    }
  }

  // Watermark: a filled disc with the chevrons knocked out, then the word.
  const watermarkSize = Math.min(64, Math.max(28, chartArea.height * 0.16));
  if (chartArea.width > 220 && chartArea.height > 120) {
    const label = 'Replay';
    ctx.save();
    ctx.globalAlpha = 0.18;
    ctx.fillStyle = palette.text;
    ctx.font = getCanvasFont(Math.round(watermarkSize), getUiFontStack(), '500');
    const labelWidth = ctx.measureText(label).width;
    const discRadius = watermarkSize * 0.37;
    const totalWidth = discRadius * 2 + watermarkSize * 0.22 + labelWidth;
    const centerX = chartArea.left + chartArea.width / 2;
    const centerY = chartArea.top + chartArea.height / 2;
    const discX = centerX - totalWidth / 2 + discRadius;

    ctx.beginPath();
    ctx.arc(discX, centerY, discRadius, 0, Math.PI * 2);
    ctx.fill();

    ctx.strokeStyle = palette.canvasBottom;
    ctx.lineWidth = Math.max(1.5, discRadius * 0.16);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    [-0.26, 0.26].forEach((offset) => {
      const chevronX = discX + discRadius * offset + discRadius * 0.13;
      ctx.beginPath();
      ctx.moveTo(chevronX + discRadius * 0.2, centerY - discRadius * 0.34);
      ctx.lineTo(chevronX - discRadius * 0.18, centerY);
      ctx.lineTo(chevronX + discRadius * 0.2, centerY + discRadius * 0.34);
      ctx.stroke();
    });

    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(label, discX + discRadius + watermarkSize * 0.22, centerY);
    ctx.restore();
  }
};
