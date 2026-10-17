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
import { usePlotBoxWidth } from '@/features/financials/components/charts/use-plot-box';
import { FundSection, FundUnavailableLine } from '@/features/financials/components/fund/fund-section';
import type { FundDocumentState } from '@/features/financials/lib/fund/fund-document';
import {
  buildFundTimeTicks,
  buildFundValueScale,
  buildFundValueTicks,
  DEFAULT_FUND_SERIES_RANGE,
  findFundPointIndex,
  findRangeStartDay,
  formatFundSeriesDate,
  formatFundSeriesValue,
  FUND_AUM_RANGES,
  FUND_FLOWS_RANGES,
  fundValueToY,
  isFundRangeRising,
  resolveFundBarSpan,
  resolveFundPointX,
  resolveFundSlotWidth,
  selectRangePoints,
  type FundSeriesPoint,
  type FundSeriesRange,
} from '@/features/financials/lib/fund/fund-series-chart';
import { roundCoordinate } from '@/features/financials/lib/scale';

import type {
  TradingViewFundDailySeries,
  TradingViewFundSeriesDocument,
} from '../../../../../../packages/scanner-core/src/financials/document.ts';

/** The plot over its 28px time row (financials-profile.html § AUM, Fund Flows). */
const PLOT_HEIGHT = 240;
const TIME_ROW_HEIGHT = 28;
const CHART_HEIGHT = PLOT_HEIGHT + TIME_ROW_HEIGHT;
const TIME_LABEL_Y = PLOT_HEIGHT + TIME_ROW_HEIGHT / 2;
/** The value axis column: its widest label (the last value included on AUM) plus 10 a side. */
const AXIS_PADDING = 10;
const BADGE_HALF_HEIGHT = 8;
const DOT_RADIUS = 4.5;
/** The tooltip sits this far from the pointer, on its right unless that crosses the chart edge. */
const TIP_GAP = 12;

const RANGE_PHRASES: Readonly<Record<FundSeriesRange, string>> = {
  '1M': 'last month',
  '3M': 'last 3 months',
  '6M': 'last 6 months',
  YTD: 'year to date',
  '1Y': 'last year',
  '5Y': 'last 5 years',
  ALL: 'all history',
};

type FundSeriesKind = 'aum' | 'flows';

const toPoints = (series: TradingViewFundDailySeries): FundSeriesPoint[] =>
  series.days.map((day, index) => ({ day, value: series.values[index] }));

/** A range whose first day precedes the series has no history for its span; ALL always has. */
const isRangeAvailable = (points: readonly FundSeriesPoint[], range: FundSeriesRange): boolean => {
  const first = points[0];
  const last = points.at(-1);
  if (!first || !last) return false;
  const start = findRangeStartDay(range, last.day);
  return start === null || start >= first.day;
};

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
 * area with the last value's badge on the axis, Fund Flows as one bar per session by sign. Hover
 * and keyboard (Left/Right, Home/End) show a 1px crosshair at the point's slot centre, AUM's dot,
 * and the value over its date beside the pointer.
 */
function FundSeriesChart({ kind, title, points: allPoints, range }: FundSeriesChartProps) {
  const gradientId = useId();
  const boxRef = useRef<HTMLDivElement>(null);
  const axisRef = useRef<SVGGElement>(null);
  const tipRef = useRef<HTMLDivElement>(null);
  const [hover, setHover] = useState<HoverPoint | null>(null);
  const [tipOffset, setTipOffset] = useState<{ left: number; top: number } | null>(null);
  const boxWidth = usePlotBoxWidth(boxRef);
  const hasPlot = boxWidth > 0;

  const points = selectRangePoints(allPoints, range);
  const firstIndex = allPoints.length - points.length;
  const previousDay = firstIndex > 0 ? allPoints[firstIndex - 1].day : null;
  const values = points.map((point) => point.value);
  const isAum = kind === 'aum';
  const scale = buildFundValueScale(values, PLOT_HEIGHT, { includeZero: !isAum });
  const ticks = scale ? buildFundValueTicks(scale) : [];
  const last = points.at(-1) ?? null;
  const badgeText = isAum && last ? formatFundSeriesValue(last.value) : null;
  const axisLabelsKey = [...ticks.map((tick) => tick.label), badgeText ?? ''].join('|');
  const widestLabel = useAxisWidth(axisRef, axisLabelsKey, hasPlot);
  const axisWidth = widestLabel + 2 * AXIS_PADDING;
  const plotWidth = Math.max(boxWidth - axisWidth, 0);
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

  // The tooltip beside the pointer, flipped left near the right edge and kept inside the box.
  useLayoutEffect(() => {
    const tip = tipRef.current;
    if (!tip || hover === null) {
      setTipOffset(null);
      return;
    }
    const { width, height } = tip.getBoundingClientRect();
    const right = hover.x + TIP_GAP;
    const left = right + width > boxWidth ? hover.x - TIP_GAP - width : right;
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

  const ariaLabel =
    points.length === 0
      ? title
      : isAum
        ? `${title}, ${RANGE_PHRASES[range]}, ${formatFundSeriesValue(Math.min(...values))} to ${formatFundSeriesValue(Math.max(...values))}`
        : `Daily fund flows, ${RANGE_PHRASES[range]}, inflows up and outflows down`;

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
        width={hasPlot ? roundCoordinate(boxWidth) : undefined}
        height={CHART_HEIGHT}
        viewBox={hasPlot ? `0 0 ${roundCoordinate(boxWidth)} ${CHART_HEIGHT}` : undefined}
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
                    y2={PLOT_HEIGHT}
                  >
                    <stop className="fin-area-stop" offset="0" stopOpacity="0.3" />
                    <stop className="fin-area-stop" offset="1" stopOpacity="0" />
                  </linearGradient>
                </defs>
                <path
                  className="fin-area"
                  d={`${linePath} L${lastX} ${PLOT_HEIGHT} L${firstX} ${PLOT_HEIGHT} Z`}
                  style={{ fill: `url(#${gradientId})` }}
                />
                {crosshairX === null ? null : (
                  <line className="fin-series-crosshair" x1={crosshairX} x2={crosshairX} y1={0} y2={PLOT_HEIGHT} />
                )}
                <path className="fin-series-line" d={linePath} />
                {hover === null || !hovered ? null : (
                  <circle className="fin-series-dot" cx={crosshairX ?? 0} cy={readY(hovered.value)} r={DOT_RADIUS} />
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
                  <line className="fin-series-crosshair" x1={crosshairX} x2={crosshairX} y1={0} y2={PLOT_HEIGHT} />
                )}
              </>
            )}
            <g ref={axisRef}>
              {ticks.map((tick) => (
                <text
                  key={tick.value}
                  x={roundCoordinate(plotWidth + AXIS_PADDING)}
                  y={roundCoordinate(tick.y)}
                  dominantBaseline="central"
                >
                  {tick.label}
                </text>
              ))}
              {badgeText === null ? null : (
                <text x={roundCoordinate(plotWidth + AXIS_PADDING)} y={0} visibility="hidden">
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
      {hasPlot && scale && badgeText !== null && last ? (
        <span
          className="fin-value-badge"
          style={
            {
              '--s': `var(${colorVar})`,
              left: roundCoordinate(plotWidth),
              top: roundCoordinate(readY(last.value) - BADGE_HALF_HEIGHT),
            } as CSSProperties
          }
        >
          {badgeText}
        </span>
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
    series.status === 'ready' ? toPoints(kind === 'aum' ? series.document.aum : series.document.flows) : [];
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
        <Skeleton className="fin-series-skeleton" width="100%" height={PLOT_HEIGHT} />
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
            disabled={series.status === 'ready' && !isRangeAvailable(points, option)}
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
