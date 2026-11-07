'use client';

import { useRef, useState, type CSSProperties } from 'react';

import { BarMark } from '@/features/financials/components/charts/bar-mark';
import { CategoryAxis, ChartGrid, ValueAxis } from '@/features/financials/components/charts/chart-axes';
import { ChartLegend } from '@/features/financials/components/charts/chart-legend';
import {
  ChartTooltip,
  SeriesTooltipRow,
} from '@/features/financials/components/charts/chart-tooltip';
import {
  useAxisWidth,
  useWrappedPeriodLabels,
} from '@/features/financials/components/charts/use-axis-width';
import { useChartHover } from '@/features/financials/components/charts/use-chart-hover';
import { useDevicePixelRatio } from '@/features/financials/components/charts/use-device-pixel-ratio';
import { usePlotBoxWidth } from '@/features/financials/components/charts/use-plot-box';
import { DividendPayoutHistory } from '@/features/financials/components/dividend-payout-history';
import { FundSection, FundUnavailableLine } from '@/features/financials/components/fund/fund-section';
import { useColumnGap } from '@/features/financials/hooks/use-column-gap';
import {
  FUND_DIVIDENDS_FRAME,
  resolvePlotSpan,
  TOOLTIP_OFFSET,
  valueToY,
} from '@/features/financials/lib/chart-frame';
import {
  layoutBarColumns,
  resolveBarColumnOptions,
} from '@/features/financials/lib/column-layout';
import type { FundDocumentState } from '@/features/financials/lib/fund/fund-document';
import {
  buildFundDividendColumns,
  buildFundPayoutRows,
  FUND_PAYOUTS_SHOWN,
  type FundDividendColumn,
} from '@/features/financials/lib/fund/fund-payouts';
import {
  buildBoundedValueScale,
  formatScaleTick,
  readBarBox,
  roundCoordinate,
} from '@/features/financials/lib/scale';

import type { TradingViewFundDocument } from '../../../../../../packages/scanner-core/src/financials/document.ts';

const SERIES_LABEL = 'Dividend amount';
const COLOR_VAR = '--viz-series-1';
const MARK_STYLE = { '--s': `var(${COLOR_VAR})` } as CSSProperties;

interface FundDividendsChartProps {
  columns: readonly FundDividendColumn[];
  currency: string | null;
}

/**
 * The newest seven distributions as 80px bars on the zero-based axis, with the Phase 4 column band
 * and the notched tooltip: the ex-date over the amount. A label that no longer fits its column
 * wraps at its space and the chart grows a line, as TradingView's (SPY at 801: "Mar '25" over two
 * lines, "Jun '25" on one, a 179px pane).
 */
function FundDividendsChart({ columns, currency }: FundDividendsChartProps) {
  const frame = FUND_DIVIDENDS_FRAME;
  const boxRef = useRef<HTMLDivElement>(null);
  const axisRef = useRef<SVGGElement>(null);
  const labelSampleRef = useRef<SVGTextElement>(null);
  const boxWidth = usePlotBoxWidth(boxRef);
  const pixelRatio = useDevicePixelRatio();
  const hasPlot = boxWidth > 0;
  const scale = buildBoundedValueScale(columns.map((column) => column.amount));
  const labels = scale.ticks.map((tick) => formatScaleTick(tick, 'ratio', scale.step));
  const axisWidth = useAxisWidth(axisRef, labels.join('|'), hasPlot);
  const plot = resolvePlotSpan(boxWidth, null, axisWidth);
  const pitch = columns.length > 0 ? plot.width / columns.length : 0;
  // The columns as Chromium lays TradingView's out, sized from their bars, with the column gap and
  // spacer floor of its fund Profile for the area (Layout, Phone).
  const columnGap = useColumnGap(boxRef, 'fund');
  const barColumns = layoutBarColumns(
    plot.width,
    columns.length,
    1,
    resolveBarColumnOptions(columnGap, 'content', pixelRatio),
  );
  const zeroY = valueToY(frame, scale, 0);
  const columnCenter = (index: number) => plot.left + (index + 0.5) * pitch;
  const { hoveredSlot, handlePointerMove, handlePointerLeave } = useChartHover({
    pitch,
    plotLeft: plot.left,
    plotWidth: plot.width,
    firstSlot: 0,
    slotCount: columns.length,
  });
  const hovered = hoveredSlot === null ? null : (columns[hoveredSlot] ?? null);
  // "Mar '25" wraps once it no longer fits its column with TradingView's 5px a side.
  const labelLines = useWrappedPeriodLabels(
    columns.map((column) => column.label),
    pitch,
    labelSampleRef,
    hasPlot,
  );
  const lineCount = Math.max(1, ...labelLines.map((lines) => lines.length));
  const height = frame.height + (lineCount - 1) * frame.xLabelLeading;
  const first = columns[0];
  const last = columns.at(-1);
  const ariaLabel =
    first && last
      ? `${SERIES_LABEL} per distribution, ${first.exDateText} to ${last.exDateText}`
      : SERIES_LABEL;

  return (
    <>
      <div
        ref={boxRef}
        className="fin-plot"
        onPointerMove={handlePointerMove}
        onPointerLeave={handlePointerLeave}
      >
        <svg
          className="fin-chart is-large"
          width={hasPlot ? roundCoordinate(boxWidth) : undefined}
          height={height}
          viewBox={hasPlot ? `0 0 ${roundCoordinate(boxWidth)} ${height}` : undefined}
          role="img"
          aria-label={ariaLabel}
        >
          {hasPlot ? (
            <>
              {hoveredSlot === null ? null : (
                <rect
                  className="fin-band"
                  x={roundCoordinate(plot.left + hoveredSlot * pitch)}
                  y={0}
                  width={roundCoordinate(pitch)}
                  height={frame.gridRows[4] + 0.5}
                />
              )}
              <ChartGrid frame={frame} x1={plot.left} x2={plot.left + plot.width} baselineIndex={null} />
              {columns.map((column, index) => {
                const slot = barColumns[index]?.bars[0];
                return slot ? (
                  <BarMark
                    key={column.id}
                    style={MARK_STYLE}
                    box={readBarBox(
                      plot.left + slot.x,
                      slot.width,
                      zeroY,
                      valueToY(frame, scale, column.amount),
                      { pixelRatio },
                    )}
                  />
                ) : null;
              })}
              <g ref={axisRef}>
                <ValueAxis frame={frame} labels={labels} x={boxWidth} boldIndex={null} />
              </g>
              <CategoryAxis
                frame={frame}
                sampleRef={labelSampleRef}
                labels={columns.map((column, index) => ({
                  id: column.id,
                  lines: labelLines[index] ?? [column.label],
                  x: columnCenter(index),
                }))}
              />
            </>
          ) : null}
        </svg>
        <ChartTooltip
          boxRef={boxRef}
          hoverKey={hoveredSlot}
          anchor={
            hoveredSlot === null
              ? null
              : { x: columnCenter(hoveredSlot), y: frame.ruleRows[0] - TOOLTIP_OFFSET }
          }
        >
          {hovered === null ? null : (
            <>
              <span className="label is-heading">{`Ex-date ${hovered.exDateText}`}</span>
              <SeriesTooltipRow
                label={SERIES_LABEL}
                colorVar={COLOR_VAR}
                text={hovered.amountText}
                unit={currency}
              />
            </>
          )}
        </ChartTooltip>
      </div>
      <ChartLegend items={[{ id: 'dividend-amount', label: SERIES_LABEL, colorVar: COLOR_VAR }]} />
    </>
  );
}

interface FundDividendsSectionProps {
  fund: FundDocumentState<TradingViewFundDocument>;
  /** The scan document's currency, the unit of every payout. */
  currency: string | null;
}

/**
 * Dividends (financials-profile.html): the amount per distribution chart and the payout history,
 * seven rows and "Show more" for every distribution. A fund that pays none, or a fund document
 * not stored yet, shows no section; an unavailable one keeps the title over the muted line.
 */
export function FundDividendsSection({ fund, currency }: FundDividendsSectionProps) {
  const [isExpanded, setIsExpanded] = useState(false);
  if (fund.status === 'loading') return null;
  if (fund.status === 'unavailable') {
    return (
      <FundSection title="Dividends">
        <FundUnavailableLine />
      </FundSection>
    );
  }
  const { payouts } = fund.document;
  if (payouts.status !== 'ok' || payouts.rows.length === 0) return null;
  const rows = buildFundPayoutRows(payouts.rows);
  const isCut = rows.length > FUND_PAYOUTS_SHOWN && !isExpanded;
  return (
    <FundSection title="Dividends" className="fin-fund-dividends">
      <FundDividendsChart columns={buildFundDividendColumns(payouts.rows)} currency={currency} />
      <DividendPayoutHistory
        payouts={{
          status: 'ready',
          source: 'tradingview',
          note: null,
          rows: isCut ? rows.slice(0, FUND_PAYOUTS_SHOWN) : rows,
        }}
      />
      {isCut ? (
        <button type="button" className="fin-more-btn" onClick={() => setIsExpanded(true)}>
          Show more
        </button>
      ) : null}
    </FundSection>
  );
}
