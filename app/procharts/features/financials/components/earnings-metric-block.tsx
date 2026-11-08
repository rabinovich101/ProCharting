'use client';

import { useLayoutEffect, useRef, useState, type RefObject } from 'react';

import { ChartGrid } from '@/features/financials/components/charts/chart-axes';
import { ChartLegend } from '@/features/financials/components/charts/chart-legend';
import { SeriesTooltipRow } from '@/features/financials/components/charts/chart-tooltip';
import { GroupedBarChart } from '@/features/financials/components/charts/grouped-bar-chart';
import {
  PeriodMetricsTable,
  PeriodMetricsTableSkeleton,
} from '@/features/financials/components/period-metrics-table';
import { PeriodToggle } from '@/features/financials/components/period-toggle';
import { LARGE_FRAME } from '@/features/financials/lib/chart-frame';
import {
  EARNINGS_FORECAST_QUARTERS,
  EARNINGS_REPORTED_QUARTERS,
  listEarningsPeriods,
  listEarningsRows,
  resolveEarningsPeriod,
  type EarningsBlockModel,
  type EarningsColumnTooltip,
  type EarningsMetric,
  type EarningsMetricModel,
} from '@/features/financials/lib/earnings-view-model';
import type { FinancialsPeriodMode } from '@/features/financials/types';
import { NO_VALUE } from '@/lib/financial-number-format';

/** The loading table's period heads: the drawn frame's twelve, a full Quarterly window. */
const LOADING_PERIOD_COUNT = EARNINGS_REPORTED_QUARTERS + EARNINGS_FORECAST_QUARTERS;

/** Each metric's chosen mode. */
export type EarningsPeriodSelection = Readonly<Record<EarningsMetric, FinancialsPeriodMode>>;

/** The tab opens on Annual. */
export const DEFAULT_EARNINGS_PERIOD_SELECTION: EarningsPeriodSelection = {
  eps: 'annual',
  revenue: 'annual',
};

/**
 * The segment button focused as the loading frame gave way: its metric and its place in the
 * segment. Every head draws Annual then Quarterly, so the place is the mode.
 */
export interface EarningsSegmentFocus {
  metric: EarningsMetric;
  buttonIndex: number;
}

/**
 * The view holds the chosen modes above the tab's loading frame, so a switch made there is the
 * block's mode once the figures arrive.
 */
export interface EarningsPeriodControl {
  selectedPeriods: EarningsPeriodSelection;
  onPeriodChange: (metric: EarningsMetric, period: FinancialsPeriodMode) => void;
  /**
   * Written by the loading frame as it gives way with a segment button focused, and read by the
   * head that replaces it in the same commit (the block's, or the next frame's). The view clears
   * it after every commit.
   */
  handedSegmentFocusRef: RefObject<EarningsSegmentFocus | null>;
}

/**
 * As a head mounts, takes the focus the loading frame handed on for its metric: the button in the
 * same place, or the pressed one when that one is disabled. It acts only while focus has dropped
 * to the page.
 */
export function useHandedSegmentFocus(
  metric: EarningsMetric,
  headRef: RefObject<HTMLDivElement | null>,
  handedSegmentFocusRef: RefObject<EarningsSegmentFocus | null>,
) {
  useLayoutEffect(() => {
    const handed = handedSegmentFocusRef.current;
    const head = headRef.current;
    if (handed?.metric !== metric || head === null) return;
    handedSegmentFocusRef.current = null;
    const active = document.activeElement;
    if (active !== null && active !== document.body) return;
    const button = head.querySelectorAll('button').item(handed.buttonIndex);
    const target =
      button !== null && !button.disabled
        ? button
        : head.querySelector<HTMLButtonElement>('button[aria-pressed="true"]');
    target?.focus();
  }, [handedSegmentFocusRef, headRef, metric]);
}

interface EarningsTooltipRowsProps {
  tooltip: EarningsColumnTooltip;
  model: EarningsMetricModel;
}

/**
 * The hovered column's rows (financials-earnings-dividends.html, interaction states): Date (no dot,
 * only when a report date is known), Reported and Estimate with their series dots, then Surprise
 * in the beat or miss colour with its percent in brackets. A missing figure prints — with no unit.
 */
export function EarningsTooltipRows({ tooltip, model }: EarningsTooltipRowsProps) {
  const [reported, estimate] = model.series;
  const { currency } = model;
  return (
    <>
      {tooltip.dateText === null ? null : (
        <SeriesTooltipRow label="Date" colorVar={null} text={tooltip.dateText} unit={null} />
      )}
      <SeriesTooltipRow
        label={reported.label}
        colorVar={reported.colorVar}
        text={tooltip.reportedText ?? NO_VALUE}
        unit={tooltip.reportedText === null ? null : currency}
      />
      <SeriesTooltipRow
        label={estimate.label}
        colorVar={estimate.colorVar}
        text={tooltip.estimateText ?? NO_VALUE}
        unit={tooltip.estimateText === null ? null : currency}
      />
      {tooltip.surprise === null ? null : (
        <SeriesTooltipRow
          label="Surprise"
          colorVar={null}
          text={tooltip.surprise.text}
          unit={currency}
          shareText={tooltip.surprise.percentText}
          tone={tooltip.surprise.tone}
        />
      )}
    </>
  );
}

/**
 * A block whose figures have not arrived (tv-21): the chart's five full-width grid rules with no
 * pagers, axes or marks, the real legend, and the table frame with its real row labels.
 */
export function EarningsMetricLoading({ metric }: { metric: EarningsMetric }) {
  const rows = listEarningsRows(metric);
  return (
    <>
      <div className="fin-metric-chart">
        <svg
          className="fin-chart is-large is-loading"
          height={LARGE_FRAME.height}
          aria-hidden="true"
        >
          <ChartGrid frame={LARGE_FRAME} x1={0} x2={null} baselineIndex={null} />
        </svg>
        <ChartLegend
          items={rows.flatMap((row) =>
            row.colorVar === null ? [] : [{ id: row.id, label: row.label, colorVar: row.colorVar }],
          )}
        />
      </div>
      <PeriodMetricsTableSkeleton
        rowLabels={rows}
        columnCount={LOADING_PERIOD_COUNT}
        keepsNarrowLastRule
      />
    </>
  );
}

interface EarningsMetricContentProps {
  title: string;
  model: EarningsMetricModel;
  chartPage: number;
  onPageChange: (pageFromNewest: number) => void;
}

/** The paged reported-and-estimate chart under the forecast hatch, then its table. */
function EarningsMetricContent({
  title,
  model,
  chartPage,
  onPageChange,
}: EarningsMetricContentProps) {
  return (
    <>
      <div className="fin-metric-chart">
        <GroupedBarChart
          title={`${title}, ${model.mode}, reported and estimate`}
          columns={model.columns}
          series={model.series}
          currency={model.currency}
          pageFromNewest={chartPage}
          onPageChange={onPageChange}
          forecastFromIndex={model.forecastFromIndex}
          renderTooltip={(columnIndex) => {
            const tooltip = model.tooltips[columnIndex];
            return tooltip ? <EarningsTooltipRows tooltip={tooltip} model={model} /> : null;
          }}
        />
      </div>
      <PeriodMetricsTable
        table={model.table}
        resetKey={`${model.mode}|${model.columns.length}`}
        keepsNarrowLastRule
      />
    </>
  );
}

interface EarningsMetricBlockProps {
  block: EarningsBlockModel;
  /** The mode chosen for this metric, held by the view. */
  selectedPeriod: FinancialsPeriodMode;
  onPeriodChange: (period: FinancialsPeriodMode) => void;
  handedSegmentFocusRef: EarningsPeriodControl['handedSegmentFocusRef'];
}

/**
 * One metric of the Earnings tab: its title and Annual | Quarterly segment, then the chart and the
 * table of the mode shown. The block shows the chosen mode (the tab opens on Annual) and keeps its
 * own page; a mode that cannot be shown is disabled and the block shows the other. A mode still
 * loading stays selectable and draws the loading shape under an sr-only status. With neither mode,
 * the title keeps one muted line.
 */
export function EarningsMetricBlock({
  block,
  selectedPeriod,
  onPeriodChange,
  handedSegmentFocusRef,
}: EarningsMetricBlockProps) {
  const [chartPage, setChartPage] = useState(0);
  const periods = listEarningsPeriods(block);
  const mode = resolveEarningsPeriod(selectedPeriod, block);

  // Any change of the mode shown, chosen or resolved (Annual arriving or giving way), returns the
  // chart to its newest page; the table's reset key does the same for its scroll.
  const [pagedMode, setPagedMode] = useState(mode);
  if (pagedMode !== mode) {
    setPagedMode(mode);
    setChartPage(0);
  }

  // A segment button disabled under focus (Annual giving way at the poll cap or on a failed quote)
  // drops focus to the page; hand it to the button now pressed. Its blur, whenever the browser
  // sends it, does not count as focus leaving the segment.
  const headRef = useRef<HTMLDivElement>(null);
  const segmentHasFocusRef = useRef(false);
  const periodsKey = periods.join(' ');
  useLayoutEffect(() => {
    const head = headRef.current;
    // A block whose segment unmounted holds no focus.
    if (head === null || !segmentHasFocusRef.current) {
      segmentHasFocusRef.current = false;
      return;
    }
    const active = document.activeElement;
    if (active instanceof HTMLButtonElement && head.contains(active) && !active.disabled) return;
    head.querySelector<HTMLButtonElement>('button[aria-pressed="true"]')?.focus();
  }, [periodsKey]);
  // The block replacing the loading frame takes its focus; the head's onFocus marks it held.
  useHandedSegmentFocus(block.metric, headRef, handedSegmentFocusRef);

  if (periods.length === 0) {
    return (
      <div className="fin-metric-block">
        <div className="fin-tab-head">
          <h2 className="fin-h3">{block.title}</h2>
        </div>
        <p className="fin-unavailable">{block.unavailableMessage}</p>
      </div>
    );
  }

  const state = block[mode];
  return (
    <div className="fin-metric-block" aria-busy={state.status === 'loading' ? true : undefined}>
      <div
        ref={headRef}
        className="fin-tab-head"
        onFocus={() => {
          segmentHasFocusRef.current = true;
        }}
        onBlur={(event) => {
          if (event.target instanceof HTMLButtonElement && event.target.disabled) return;
          segmentHasFocusRef.current = event.currentTarget.contains(event.relatedTarget);
        }}
      >
        <h2 className="fin-h3">{block.title}</h2>
        <PeriodToggle value={mode} availablePeriods={periods} onPeriodChange={onPeriodChange} />
      </div>
      {state.status === 'ready' ? (
        <EarningsMetricContent
          title={block.title}
          model={state.model}
          chartPage={chartPage}
          onPageChange={setChartPage}
        />
      ) : state.status === 'loading' ? (
        <>
          <span className="sr-only" role="status">
            {`Loading ${mode} ${block.title}`}
          </span>
          <EarningsMetricLoading metric={block.metric} />
        </>
      ) : null}
    </div>
  );
}
