'use client';

import {
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type PointerEvent,
} from 'react';

import { Skeleton } from '@/components/ui/skeleton';
import { useAxisWidth } from '@/features/financials/components/charts/use-axis-width';
import { useDevicePixelRatio } from '@/features/financials/components/charts/use-device-pixel-ratio';
import { usePlotBoxWidth } from '@/features/financials/components/charts/use-plot-box';
import { FundSection, FundUnavailableLine } from '@/features/financials/components/fund/fund-section';
import type { FundDocumentState } from '@/features/financials/lib/fund/fund-document';
import {
  buildFundBadgePath,
  buildFundTimeTicks,
  buildFundValueScale,
  buildFundValueTicks,
  DEFAULT_FUND_SERIES_RANGE,
  describeFundSeriesChart,
  findFundPointIndex,
  formatFundSeriesDate,
  formatFundSeriesValue,
  FUND_AUM_RANGES,
  FUND_FLOWS_RANGES,
  FUND_SERIES_AXIS_PADDING,
  FUND_SERIES_DOT_RADIUS,
  FUND_SERIES_LAST_POINT_RADIUS,
  FUND_SERIES_PLOT_HEIGHT,
  FUND_SERIES_TIME_ROW_HEIGHT,
  FUND_SERIES_TIP_GAP,
  fundValueToY,
  isFundAumSessionOpen,
  isFundRangeAvailable,
  isFundRangeRising,
  resolveFundAxisWidth,
  resolveFundBadgeBox,
  resolveFundBadgeWidth,
  resolveFundBarSpan,
  resolveFundChartWidth,
  resolveFundPointX,
  resolveFundSlotWidth,
  selectFundRangeWindow,
  toFundSeriesPoints,
  type FundSeriesKind,
  type FundSeriesPoint,
  type FundSeriesRange,
} from '@/features/financials/lib/fund/fund-series-chart';
import { roundCoordinate } from '@/features/financials/lib/scale';

import type { TradingViewFundSeriesDocument } from '../../../../../../packages/scanner-core/src/financials/document.ts';

const CHART_HEIGHT = FUND_SERIES_PLOT_HEIGHT + FUND_SERIES_TIME_ROW_HEIGHT;
const TIME_LABEL_Y = FUND_SERIES_PLOT_HEIGHT + FUND_SERIES_TIME_ROW_HEIGHT / 2;

interface HoverPoint {
  index: number;
  /** The pointer, or the focused point, in px from the chart box's top-left. */
  x: number;
  y: number;
  isKeyboard: boolean;
}

interface FundSeriesChartProps {
  kind: FundSeriesKind;
  title: string;
  points: readonly FundSeriesPoint[];
  range: FundSeriesRange;
}

/**
 * One series chart in TradingView's lightweight-charts grammar: AUM as a 2px line over a fading
 * area with the last value's badge on the axis (and the last point's disc while the AUM session
 * is open), Fund Flows as one bar per session by sign. Hover and keyboard (Left/Right, Home/End)
 * show a 1px crosshair at the point's slot centre, AUM's dot, and the value over its date beside
 * the pointer.
 */
function FundSeriesChart({ kind, title, points: allPoints, range }: FundSeriesChartProps) {
  const gradientId = useId();
  const boxRef = useRef<HTMLDivElement>(null);
  const axisRef = useRef<SVGGElement>(null);
  const badgeRef = useRef<SVGGElement>(null);
  const tipRef = useRef<HTMLDivElement>(null);
  const [hover, setHover] = useState<HoverPoint | null>(null);
  const [tipOffset, setTipOffset] = useState<{ left: number; top: number } | null>(null);
  const [isSessionOpen, setIsSessionOpen] = useState(false);
  const boxWidth = usePlotBoxWidth(boxRef);
  const chartWidth = resolveFundChartWidth(boxWidth);
  const pixelRatio = useDevicePixelRatio();
  const hasPlot = chartWidth > 0;

  // TradingView reads the AUM session once, when the chart's symbol resolves: the disc neither
  // appears nor goes while the chart stays open.
  useLayoutEffect(() => {
    setIsSessionOpen(isFundAumSessionOpen(Date.now()));
  }, []);

  const { points, previousDay } = selectFundRangeWindow(allPoints, range);
  const values = points.map((point) => point.value);
  const isAum = kind === 'aum';
  const scale = buildFundValueScale(values, FUND_SERIES_PLOT_HEIGHT, { includeZero: !isAum });
  const ticks = scale ? buildFundValueTicks(scale) : [];
  const last = points.at(-1) ?? null;
  const badgeText = isAum && last ? formatFundSeriesValue(last.value) : null;
  // TradingView sizes the axis by its first and last label and the badge, not by every label.
  const edgeLabels = ticks.length > 0 ? [ticks[0].label, ticks[ticks.length - 1].label] : [];
  const widestEdgeLabel = useAxisWidth(axisRef, edgeLabels.join('|'), hasPlot);
  const badgeTextWidth = useAxisWidth(badgeRef, badgeText ?? '', hasPlot);
  const axisWidth = resolveFundAxisWidth(Math.max(widestEdgeLabel, badgeTextWidth));
  const plotWidth = Math.max(chartWidth - axisWidth, 0);
  const slot = resolveFundSlotWidth(plotWidth, points.length);
  const timeTicks = buildFundTimeTicks(
    points.map((point) => point.day),
    slot,
    previousDay,
  );
  const colorVar = isAum ? (isFundRangeRising(points) ? '--chart-bull' : '--chart-bear') : null;
  const readY = (value: number) => (scale ? roundCoordinate(fundValueToY(scale, value)) : 0);
  const zeroY = readY(0);
  const linePath = points
    .map((point, index) => `${index === 0 ? 'M' : 'L'}${roundCoordinate(resolveFundPointX(index, slot))} ${readY(point.value)}`)
    .join(' ');
  const firstX = roundCoordinate(resolveFundPointX(0, slot));
  const lastX = roundCoordinate(resolveFundPointX(points.length - 1, slot));
  const hovered = hover === null ? null : (points[hover.index] ?? null);
  const crosshairX = hover === null ? null : roundCoordinate(resolveFundPointX(hover.index, slot));
  const badgeBox = scale && last ? resolveFundBadgeBox(fundValueToY(scale, last.value), pixelRatio) : null;
  const badgeWidth = resolveFundBadgeWidth(badgeTextWidth);

  // The tooltip beside the pointer, flipped left near the right edge and kept inside the box.
  useLayoutEffect(() => {
    const tip = tipRef.current;
    if (!tip || hover === null) {
      setTipOffset(null);
      return;
    }
    const { width, height } = tip.getBoundingClientRect();
    const right = hover.x + FUND_SERIES_TIP_GAP;
    const left = right + width > boxWidth ? hover.x - FUND_SERIES_TIP_GAP - width : right;
    setTipOffset({
      left: roundCoordinate(Math.min(Math.max(left, 0), Math.max(boxWidth - width, 0))),
      top: roundCoordinate(Math.min(Math.max(hover.y - height / 2, 0), CHART_HEIGHT - height)),
    });
  }, [hover, boxWidth]);

  const pointY = (index: number) => {
    const value = points[index]?.value ?? 0;
    return isAum ? readY(value) : Math.min(readY(value), zeroY);
  };

  const handlePointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    const x = event.clientX - box.left;
    if (x < 0 || x >= plotWidth || points.length === 0) {
      setHover(null);
      return;
    }
    setHover({
      index: findFundPointIndex(x, slot, points.length),
      x,
      y: event.clientY - box.top,
      isKeyboard: false,
    });
  };

  const focusPoint = (index: number) => {
    const clamped = Math.min(Math.max(index, 0), points.length - 1);
    setHover({ index: clamped, x: resolveFundPointX(clamped, slot), y: pointY(clamped), isKeyboard: true });
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (points.length === 0) return;
    const current = hover?.index ?? points.length - 1;
    const next =
      event.key === 'ArrowLeft'
        ? current - 1
        : event.key === 'ArrowRight'
          ? current + 1
          : event.key === 'Home'
            ? 0
            : event.key === 'End'
              ? points.length - 1
              : null;
    if (next === null) return;
    event.preventDefault();
    focusPoint(next);
  };

  const ariaLabel = describeFundSeriesChart({ kind, title, range, points });

  return (
    <div
      ref={boxRef}
      className="fin-series"
      tabIndex={0}
      role="group"
      aria-label={ariaLabel}
      onPointerMove={handlePointerMove}
      onPointerLeave={() => setHover((current) => (current?.isKeyboard ? current : null))}
      onKeyDown={handleKeyDown}
      onFocus={(event) => {
        // A click or tap focuses the box too: only a keyboard focus opens on the last point.
        const isKeyboardFocus =
          event.target === event.currentTarget && event.currentTarget.matches(':focus-visible');
        if (isKeyboardFocus && points.length > 0) focusPoint(points.length - 1);
      }}
      onBlur={() => setHover(null)}
    >
      <svg
        className="fin-chart fin-series-chart"
        width={hasPlot ? chartWidth : undefined}
        height={CHART_HEIGHT}
        viewBox={hasPlot ? `0 0 ${chartWidth} ${CHART_HEIGHT}` : undefined}
        aria-hidden="true"
        style={colorVar ? ({ '--s': `var(${colorVar})` } as CSSProperties) : undefined}
      >
        {hasPlot && scale ? (
          <>
            {isAum ? (
              <>
                <defs>
                  <linearGradient
                    id={gradientId}
                    gradientUnits="userSpaceOnUse"
                    x1="0"
                    x2="0"
                    y1="0"
                    y2={FUND_SERIES_PLOT_HEIGHT}
                  >
                    <stop className="fin-area-stop" offset="0" stopOpacity="0.3" />
                    <stop className="fin-area-stop" offset="1" stopOpacity="0" />
                  </linearGradient>
                </defs>
                <path
                  className="fin-area"
                  d={`${linePath} L${lastX} ${FUND_SERIES_PLOT_HEIGHT} L${firstX} ${FUND_SERIES_PLOT_HEIGHT} Z`}
                  style={{ fill: `url(#${gradientId})` }}
                />
                {crosshairX === null ? null : (
                  <line className="fin-series-crosshair" x1={crosshairX} x2={crosshairX} y1={0} y2={FUND_SERIES_PLOT_HEIGHT} />
                )}
                <path className="fin-series-line" d={linePath} />
                {isSessionOpen && last ? (
                  <circle
                    className="fin-series-last"
                    cx={lastX}
                    cy={readY(last.value)}
                    r={FUND_SERIES_LAST_POINT_RADIUS}
                  />
                ) : null}
                {hover === null || !hovered ? null : (
                  <circle className="fin-series-dot" cx={crosshairX ?? 0} cy={readY(hovered.value)} r={FUND_SERIES_DOT_RADIUS} />
                )}
              </>
            ) : (
              <>
                {points.map((point, index) => {
                  const span = resolveFundBarSpan(index, slot, 0);
                  const valueY = readY(point.value);
                  return (
                    <rect
                      key={point.day}
                      className="fin-mark"
                      style={{ '--s': `var(${point.value >= 0 ? '--chart-bull' : '--chart-bear'})` } as CSSProperties}
                      x={span.x}
                      y={Math.min(valueY, zeroY)}
                      width={span.width}
                      height={roundCoordinate(Math.max(1, Math.abs(zeroY - valueY)))}
                    />
                  );
                })}
                {crosshairX === null ? null : (
                  <line className="fin-series-crosshair" x1={crosshairX} x2={crosshairX} y1={0} y2={FUND_SERIES_PLOT_HEIGHT} />
                )}
              </>
            )}
            {ticks.map((tick) => (
              <text
                key={tick.value}
                x={roundCoordinate(plotWidth + FUND_SERIES_AXIS_PADDING)}
                y={roundCoordinate(tick.y)}
                dominantBaseline="central"
              >
                {tick.label}
              </text>
            ))}
            <g ref={axisRef} visibility="hidden">
              {edgeLabels.map((label, index) => (
                <text key={index} x={0} y={0}>
                  {label}
                </text>
              ))}
            </g>
            <g ref={badgeRef} visibility="hidden">
              {badgeText === null ? null : (
                <text x={0} y={0}>
                  {badgeText}
                </text>
              )}
            </g>
            {timeTicks.map((tick) => (
              <text
                key={tick.index}
                className={tick.isBoundary ? 'is-period' : undefined}
                x={roundCoordinate(resolveFundPointX(tick.index, slot))}
                y={TIME_LABEL_Y}
                textAnchor="middle"
                dominantBaseline="central"
              >
                {tick.label}
              </text>
            ))}
          </>
        ) : null}
      </svg>
      {hasPlot && badgeText !== null && badgeBox ? (
        // The axis column over the plot clips the badge at the plot's edges, as TradingView's
        // axis canvas does.
        <div
          className="fin-value-axis"
          style={{ left: roundCoordinate(plotWidth), width: axisWidth, height: FUND_SERIES_PLOT_HEIGHT }}
        >
          <span
            className="fin-value-badge"
            style={
              {
                '--s': `var(${colorVar})`,
                top: badgeBox.top,
                height: badgeBox.height,
                lineHeight: `${badgeBox.lineHeight}px`,
                width: badgeWidth,
              } as CSSProperties
            }
          >
            <svg
              className="fin-value-badge-fill"
              width={badgeWidth}
              height={badgeBox.height}
              aria-hidden="true"
              focusable="false"
            >
              <path d={buildFundBadgePath(badgeWidth, badgeBox.height)} />
            </svg>
            {badgeText}
          </span>
        </div>
      ) : null}
      {hovered === null ? null : (
        <div
          ref={tipRef}
          className="fin-series-tip"
          style={tipOffset ?? { visibility: 'hidden', left: 0, top: 0 }}
        >
          <span className="value">{formatFundSeriesValue(hovered.value)}</span>
          <span className="date">{formatFundSeriesDate(hovered.day)}</span>
        </div>
      )}
      {hover?.isKeyboard && hovered ? (
        <span className="sr-only" aria-live="polite">
          {`${formatFundSeriesValue(hovered.value)}, ${formatFundSeriesDate(hovered.day)}`}
        </span>
      ) : null}
    </div>
  );
}

interface FundSeriesBlockProps {
  kind: FundSeriesKind;
  title: string;
  ranges: readonly FundSeriesRange[];
  series: FundDocumentState<TradingViewFundSeriesDocument>;
}

/**
 * One series section: the chart over its range buttons, opening on 1M. Loading is one 240px block
 * with the range control live (a range chosen meanwhile applies when the series arrives); an
 * unavailable document, or a series TradingView does not hold, is the muted line.
 */
function FundSeriesBlock({ kind, title, ranges, series }: FundSeriesBlockProps) {
  const [range, setRange] = useState<FundSeriesRange>(DEFAULT_FUND_SERIES_RANGE);
  const points =
    series.status === 'ready'
      ? toFundSeriesPoints(kind === 'aum' ? series.document.aum : series.document.flows)
      : [];
  if (series.status === 'unavailable' || (series.status === 'ready' && points.length === 0)) {
    return (
      <FundSection title={title}>
        <FundUnavailableLine />
      </FundSection>
    );
  }
  return (
    <FundSection title={title}>
      {series.status === 'loading' ? (
        <Skeleton className="fin-series-skeleton" width="100%" height={FUND_SERIES_PLOT_HEIGHT} />
      ) : (
        <FundSeriesChart kind={kind} title={title} points={points} range={range} />
      )}
      <div className="fin-range" role="group" aria-label="Range">
        {ranges.map((option) => (
          <button
            key={option}
            type="button"
            className="fin-range-btn"
            aria-pressed={option === range}
            disabled={series.status === 'ready' && !isFundRangeAvailable(points, option)}
            onClick={() => setRange(option)}
          >
            {option}
          </button>
        ))}
      </div>
    </FundSection>
  );
}

/** Assets under management (AUM) and Fund Flows, from the series document. */
export function FundSeriesSections({
  series,
}: {
  series: FundDocumentState<TradingViewFundSeriesDocument>;
}) {
  return (
    <>
      <FundSeriesBlock
        kind="aum"
        title="Assets under management (AUM)"
        ranges={FUND_AUM_RANGES}
        series={series}
      />
      <FundSeriesBlock kind="flows" title="Fund Flows" ranges={FUND_FLOWS_RANGES} series={series} />
    </>
  );
}
