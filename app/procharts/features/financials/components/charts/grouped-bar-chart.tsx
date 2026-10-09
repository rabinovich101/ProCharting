'use client';

import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent,
} from 'react';
import { createPortal } from 'react-dom';

import { FinancialsIcon } from '@/features/financials/components/financials-icons';
import {
  buildBarPath,
  buildValueScale,
  formatScaleTick,
  layoutBarSlots,
  roundCoordinate,
} from '@/features/financials/lib/scale';
import type { StatementChartSeries } from '@/features/financials/types';
import { formatCompactFigure } from '@/lib/financial-number-format';

/** Periods per page; the plot always holds seven column slots. */
export const PERIODS_PER_PAGE = 7;

// Geometry of the large chart (financials-statements.html): a 162px SVG, five rules 32.5 apart,
// x labels centred 16 under the bottom rule, the y labels right-aligned 16 off the plot.
const CHART_HEIGHT = 162;
const RULE_ROWS = [7.5, 40, 72.5, 105, 137.5] as const;
const BAND_HEIGHT = 32.5;
const X_LABEL_ROW = 153.5;
const AXIS_GAP = 16;
const TOOLTIP_OFFSET = 4;

export interface ChartColumn {
  /** `FY2025`, `2025-Q3`. */
  id: string;
  /** The x label: "2025", "Q3 '25". */
  label: string;
}

interface GroupedBarChartProps {
  /** The chart's accessible name before its period range: "Income statement, annual". */
  title: string;
  /** Oldest → newest; each series' values are aligned to it. */
  columns: readonly ChartColumn[];
  series: readonly StatementChartSeries[];
  /** ISO 4217, the unit after each tooltip figure. */
  currency: string;
  /** 0 is the newest page. */
  pageFromNewest: number;
  onPageChange: (pageFromNewest: number) => void;
}

const FISCAL_YEAR_ID = /^FY(\d{4})$/;
const QUARTER_ID = /^(\d{4})-(Q[1-4])$/;

/** "2025" for `FY2025`, "Q3 2025" for `2025-Q3`: the period range in the accessible name. */
const describePeriod = (column: ChartColumn): string => {
  const fiscalYear = column.id.match(FISCAL_YEAR_ID);
  if (fiscalYear) return fiscalYear[1];
  const quarter = column.id.match(QUARTER_ID);
  return quarter ? `${quarter[2]} ${quarter[1]}` : column.label;
};

let measureContext: CanvasRenderingContext2D | null | undefined;

/** Widest rendered label, measured in the font the axis text computes to. */
const measureWidestLabel = (labels: readonly string[], sample: SVGTextElement): number => {
  if (measureContext === undefined) {
    measureContext = document.createElement('canvas').getContext('2d');
  }
  if (!measureContext) return 0;
  const style = getComputedStyle(sample);
  measureContext.font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
  let widest = 0;
  for (const label of labels) {
    widest = Math.max(widest, measureContext.measureText(label).width);
  }
  return Math.ceil(widest * 10) / 10;
};

interface PageWindow {
  /** The page shown, clamped to the pages there are; 0 is the newest. */
  page: number;
  start: number;
  end: number;
  hasEarlier: boolean;
  hasLater: boolean;
}

/** Pages of seven from the newest; the oldest page is filled from the oldest period. */
const resolvePageWindow = (columnCount: number, pageFromNewest: number): PageWindow => {
  const pageCount = Math.max(1, Math.ceil(columnCount / PERIODS_PER_PAGE));
  const page = Math.min(Math.max(pageFromNewest, 0), pageCount - 1);
  const pageEnd = columnCount - page * PERIODS_PER_PAGE;
  const start = Math.max(0, pageEnd - PERIODS_PER_PAGE);
  const end = start === 0 ? Math.min(columnCount, PERIODS_PER_PAGE) : pageEnd;
  return { page, start, end, hasEarlier: start > 0, hasLater: page > 0 };
};

/**
 * The paged grouped bar chart above the statement table (financials-statements.html,
 * financials-charts.html "grouped bars — large"). Hand-built SVG at 1 unit per CSS pixel, so the
 * 12px axis text never scales: the plot is the measured width less the y label column.
 */
export function GroupedBarChart({
  title,
  columns,
  series,
  currency,
  pageFromNewest,
  onPageChange,
}: GroupedBarChartProps) {
  const plotBoxRef = useRef<HTMLDivElement>(null);
  const axisSampleRef = useRef<SVGTextElement>(null);
  const tipRef = useRef<HTMLDivElement>(null);
  const [tipHost, setTipHost] = useState<Element | null>(null);
  const [boxWidth, setBoxWidth] = useState(0);
  const [axisWidth, setAxisWidth] = useState(0);
  const [hoveredSlot, setHoveredSlot] = useState<number | null>(null);

  const pageWindow = resolvePageWindow(columns.length, pageFromNewest);
  const visibleColumns = columns.slice(pageWindow.start, pageWindow.end);
  const firstSlot = PERIODS_PER_PAGE - visibleColumns.length;
  const pageValues = series.flatMap((entry) =>
    entry.values.slice(pageWindow.start, pageWindow.end),
  );
  const hasValues = pageValues.some((value) => value !== null && Number.isFinite(value));
  const scale = buildValueScale(pageValues);
  const tickLabels = scale.ticks.map(formatScaleTick);
  const tickLabelsKey = tickLabels.join('|');

  const hasPlot = boxWidth > 0;
  const plotWidth = hasValues ? Math.max(boxWidth - AXIS_GAP - axisWidth, 0) : boxWidth;
  const pitch = plotWidth / PERIODS_PER_PAGE;
  const zeroY = RULE_ROWS[scale.zeroIndex];
  const pixelsPerUnit = BAND_HEIGHT / scale.step;
  const barSlots = layoutBarSlots(pitch, series.length);
  const hoveredIndex = hoveredSlot === null ? null : pageWindow.start + hoveredSlot - firstSlot;
  const hoveredColumn = hoveredIndex === null ? null : columns[hoveredIndex];

  useLayoutEffect(() => {
    const box = plotBoxRef.current;
    if (!box) return;
    setBoxWidth(box.getBoundingClientRect().width);
    const observer = new ResizeObserver(([entry]) => setBoxWidth(entry.contentRect.width));
    observer.observe(box);
    return () => observer.disconnect();
  }, []);

  // The y label column is the widest label as rendered. Measured again once the web font has
  // loaded: a fallback face is a few px narrower or wider than Rubik.
  useLayoutEffect(() => {
    let isCancelled = false;
    const handleAxisMeasure = () => {
      const sample = axisSampleRef.current;
      if (isCancelled || !sample) return;
      setAxisWidth(measureWidestLabel(tickLabelsKey.split('|'), sample));
    };
    handleAxisMeasure();
    void document.fonts?.ready.then(handleAxisMeasure);
    return () => {
      isCancelled = true;
    };
  }, [tickLabelsKey, hasValues, hasPlot]);

  // The tooltip is the page's floating layer. It renders in the terminal root, where the --fin-*
  // tokens resolve, so the scroller that holds the chart 24px under its top edge cannot clip it.
  useEffect(() => {
    setTipHost(plotBoxRef.current?.closest('.chart-terminal') ?? document.body);
  }, []);

  // left = hovered column centre, top = top rule − 4, in viewport px. The anchor is measured at
  // 0,0 first, so whatever box contains the fixed layer, the offset comes out right.
  useLayoutEffect(() => {
    const tip = tipRef.current;
    const box = plotBoxRef.current;
    if (!tip || !box || hoveredSlot === null) return;
    tip.style.left = '0px';
    tip.style.top = '0px';
    const anchor = tip.getBoundingClientRect();
    const boxRect = box.getBoundingClientRect();
    const anchorX = anchor.left + anchor.width / 2;
    tip.style.left = `${roundCoordinate(boxRect.left + (hoveredSlot + 0.5) * pitch - anchorX)}px`;
    // A chart scrolled partly under the tab bar keeps its tooltip inside the scroller: the layer
    // sits above the topbar's stacking context and would otherwise cover the header.
    const scrollerTop = box.closest('.fin-scroll')?.getBoundingClientRect().top ?? 0;
    const top = Math.max(
      boxRect.top + RULE_ROWS[0] - TOOLTIP_OFFSET - anchor.bottom,
      scrollerTop - anchor.top,
    );
    tip.style.top = `${roundCoordinate(top)}px`;
  }, [hoveredSlot, hoveredIndex, pitch, tipHost]);

  // A fixed layer would stay behind when the page scrolls under the pointer: drop it instead.
  const isHovering = hoveredSlot !== null;
  useEffect(() => {
    if (!isHovering) return;
    const handleHoverDismiss = () => setHoveredSlot(null);
    window.addEventListener('scroll', handleHoverDismiss, { capture: true, passive: true });
    window.addEventListener('resize', handleHoverDismiss);
    return () => {
      window.removeEventListener('scroll', handleHoverDismiss, { capture: true });
      window.removeEventListener('resize', handleHoverDismiss);
    };
  }, [isHovering]);

  const handlePlotPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    if (pitch <= 0) return;
    const offsetX = event.clientX - event.currentTarget.getBoundingClientRect().left;
    const slot = Math.floor(offsetX / pitch);
    const isOverColumn = offsetX < plotWidth && slot >= firstSlot && slot < PERIODS_PER_PAGE;
    setHoveredSlot(isOverColumn ? slot : null);
  };

  const handlePlotPointerLeave = () => setHoveredSlot(null);

  const firstColumn = visibleColumns[0];
  const lastColumn = visibleColumns.at(-1);
  const ariaLabel =
    firstColumn && lastColumn
      ? `${title}, ${describePeriod(firstColumn)} to ${describePeriod(lastColumn)}`
      : title;

  return (
    <>
      <div className="fin-paged">
        <button
          type="button"
          className="fin-pager"
          aria-label="Earlier periods"
          aria-disabled={!pageWindow.hasEarlier}
          onClick={() => {
            if (pageWindow.hasEarlier) onPageChange(pageWindow.page + 1);
          }}
        >
          <FinancialsIcon name="prev" />
        </button>
        <div
          ref={plotBoxRef}
          className="fin-paged-plot"
          onPointerMove={handlePlotPointerMove}
          onPointerLeave={handlePlotPointerLeave}
        >
          <svg
            className="fin-chart is-large"
            width={hasPlot ? roundCoordinate(boxWidth) : undefined}
            height={CHART_HEIGHT}
            viewBox={hasPlot ? `0 0 ${roundCoordinate(boxWidth)} ${CHART_HEIGHT}` : undefined}
            role="img"
            aria-label={ariaLabel}
          >
            {hasPlot ? (
              <>
                {hoveredSlot !== null && hoveredColumn ? (
                  <rect
                    className="fin-band"
                    x={roundCoordinate(hoveredSlot * pitch)}
                    y={RULE_ROWS[0]}
                    width={roundCoordinate(pitch)}
                    height={RULE_ROWS[4] - RULE_ROWS[0]}
                  />
                ) : null}
                {RULE_ROWS.map((row) => (
                  <line
                    key={row}
                    className="fin-grid"
                    x1={0}
                    x2={roundCoordinate(plotWidth)}
                    y1={row}
                    y2={row}
                  />
                ))}
                {hasValues
                  ? visibleColumns.flatMap((column, offset) => {
                      const columnLeft = (firstSlot + offset) * pitch;
                      const columnIndex = pageWindow.start + offset;
                      return series.map((entry, seriesIndex) => {
                        const value = entry.values[columnIndex];
                        const slot = barSlots[seriesIndex];
                        if (value === null || value === undefined || !slot) return null;
                        const path = buildBarPath(
                          columnLeft + slot.x,
                          slot.width,
                          zeroY,
                          zeroY - value * pixelsPerUnit,
                        );
                        return path ? (
                          <path
                            key={`${column.id}:${entry.rowId}`}
                            className="fin-mark"
                            style={{ '--s': `var(${entry.colorVar})` } as CSSProperties}
                            d={path}
                          />
                        ) : null;
                      });
                    })
                  : null}
                {hasValues
                  ? tickLabels.map((label, index) => (
                      <text
                        key={RULE_ROWS[index]}
                        ref={index === 0 ? axisSampleRef : undefined}
                        x={roundCoordinate(boxWidth)}
                        y={RULE_ROWS[index] + 1}
                        textAnchor="end"
                        dominantBaseline="central"
                      >
                        {label}
                      </text>
                    ))
                  : null}
                {visibleColumns.map((column, offset) => (
                  <text
                    key={column.id}
                    x={roundCoordinate((firstSlot + offset + 0.5) * pitch)}
                    y={X_LABEL_ROW}
                    textAnchor="middle"
                    dominantBaseline="central"
                  >
                    {column.label}
                  </text>
                ))}
              </>
            ) : null}
          </svg>
          {tipHost && hoveredIndex !== null && hoveredColumn
            ? createPortal(
                <div ref={tipRef} className="fin-tip">
                  <div className="fin-tooltip has-arrow" role="tooltip">
                    {series.map((entry) => (
                      <ChartTooltipRow
                        key={entry.rowId}
                        label={entry.label}
                        colorVar={entry.colorVar}
                        value={entry.values[hoveredIndex] ?? null}
                        currency={currency}
                      />
                    ))}
                  </div>
                </div>,
                tipHost,
              )
            : null}
        </div>
        <button
          type="button"
          className="fin-pager"
          aria-label="Later periods"
          aria-disabled={!pageWindow.hasLater}
          onClick={() => {
            if (pageWindow.hasLater) onPageChange(pageWindow.page - 1);
          }}
        >
          <FinancialsIcon name="next" />
        </button>
      </div>
      <div className="fin-legend">
        {series.map((entry) => (
          <span key={entry.rowId} className="fin-chip">
            <span
              className="fin-dot"
              style={{ '--s': `var(${entry.colorVar})` } as CSSProperties}
            />
            {entry.label}
          </span>
        ))}
      </div>
    </>
  );
}

interface ChartTooltipRowProps {
  label: string;
  colorVar: string;
  value: number | null;
  currency: string;
}

function ChartTooltipRow({ label, colorVar, value, currency }: ChartTooltipRowProps) {
  return (
    <>
      <span className="label">
        <span className="fin-dot" style={{ '--s': `var(${colorVar})` } as CSSProperties} />
        {label}
      </span>
      <span className="value">
        {formatCompactFigure(value, { fixedSmallFigures: true })}
        {value === null ? null : <span className="fin-unit">{currency}</span>}
      </span>
    </>
  );
}
