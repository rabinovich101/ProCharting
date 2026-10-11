/**
 * The Earnings tab, built from one `FinancialsReady` answer (design/DESIGN.md § Financials view:
 * Charts, Next report date, Row sources, States; financials-earnings-dividends.html).
 *
 * - Key facts: the scanner document's next report date and its first forecast quarter. The quote
 *   document's publication type marks the date only when both documents name the same instant.
 * - Two blocks, EPS (adjusted) and Revenue, each with its own Annual | Quarterly mode:
 *   - Quarterly: the scanner document's `earnings` / `revenues`, every reported quarter and the
 *     next 4 forecasts.
 *   - Annual: the quote document's `annualEarnings` / `annualRevenues`, every reported year and at
 *     most 4 forecast years. Loading while the quote document is pending; unavailable without it,
 *     without a reported year, or in another currency than the scanner document's.
 * - Labels are TradingView's fiscal labels (NVDA's "2025" is SEC fiscal 2026), as on the Overview
 *   Earnings cards.
 *
 * Pure: the clock is injected (`nowMs`).
 */
import { readSourceReadiness } from '@/features/financials/lib/financials-poll';
import { TRADINGVIEW_UNAVAILABLE_COPY } from '@/features/financials/lib/overview/overview-copy';
import {
  readAnnualEarnings,
  readQuoteDocument,
  readReportDates,
} from '@/features/financials/lib/quote-document';
import { formatQuarterLabel } from '@/features/financials/lib/statement-view-model';
import { toNewYorkDate } from '@/features/financials/lib/statistics/price-closes';
import { parseQuarterLabel } from '@/features/financials/lib/yoy';
import type {
  ChartColumn,
  FinancialsPeriodMode,
  FinancialsSourceReadiness,
  PeriodMetricsCell,
  PeriodMetricsTableModel,
  StatementChartSeries,
  TabFact,
} from '@/features/financials/types';
import {
  NO_VALUE,
  formatCompactFigure,
  formatEpochDate,
  formatFiscalPeriodName,
  formatPercentFigure,
  formatPerShareFigure,
  formatSignedPercent,
} from '@/lib/financial-number-format';
import type {
  FinancialsReady,
  TradingViewHistoryDocument,
  TradingViewQuoteDocument,
} from '@/types/financials';

import type { TradingViewEstimatePoint } from '../../../../../packages/scanner-core/src/financials/document.ts';

/**
 * The loading frame's reported quarters: its table draws eight and the four forecasts
 * (financials-earnings-dividends.html, Earnings loading). The Quarterly window itself holds every
 * reported quarter.
 */
export const EARNINGS_REPORTED_QUARTERS = 8;
export const EARNINGS_FORECAST_QUARTERS = 4;
export const EARNINGS_FORECAST_YEARS = 4;

/** The scanner document's currency when it has none, as on the Overview Earnings cards. */
const DEFAULT_CURRENCY = 'USD';
const DAY_MS = 86_400_000;
/** Fewer calendar days away than this, the next report date prints relative ("In 4 days"). */
const RELATIVE_DATE_DAYS = 7;

/** `earnings_publication_type_next_fq`: how TradingView marks the next report date. */
const PUBLICATION_TYPE = {
  projected: 10,
  beforeOpen: 11,
  afterClose: 12,
} as const;

export type EarningsMetric = 'eps' | 'revenue';

export const EARNINGS_METRIC_TITLES: Record<EarningsMetric, 'EPS (adjusted)' | 'Revenue'> = {
  eps: 'EPS (adjusted)',
  revenue: 'Revenue',
};

const METRIC_UNAVAILABLE_COPY: Record<EarningsMetric, string> = {
  eps: "Adjusted earnings per share aren't in this company's TradingView figures.",
  revenue: "Revenue isn't in this company's TradingView figures.",
};

/** The reported bar's colour; the estimate bar is `--viz-estimate` under a `--viz-estimate-mark` accent. */
const REPORTED_COLOR_VARS: Record<EarningsMetric, string> = {
  eps: '--viz-reported-eps',
  revenue: '--viz-reported-revenue',
};
const ESTIMATE_MARK_COLOR_VAR = '--viz-estimate-mark';
const ESTIMATE_BAR_COLOR_VAR = '--viz-estimate';

/** A block's table rows, ready or loading: Reported and Estimate (charted, with their accent), then Surprise. */
export const listEarningsRows = (metric: EarningsMetric) =>
  [
    { id: 'reported', label: 'Reported', colorVar: REPORTED_COLOR_VARS[metric] },
    { id: 'estimate', label: 'Estimate', colorVar: ESTIMATE_MARK_COLOR_VAR },
    { id: 'surprise', label: 'Surprise', colorVar: null },
  ] as const;

/** The four key facts in TradingView's order and copy. */
const FACT_LABELS = {
  'next-report-date': 'Next report date',
  'report-period': 'Report period',
  'eps-estimate': 'EPS estimate',
  'revenue-estimate': 'Revenue estimate',
} as const;

type EarningsFactId = keyof typeof FACT_LABELS;

/** The hovered column's tooltip: Date, Reported, Estimate, Surprise. */
export interface EarningsColumnTooltip {
  /** "Feb 26, 2026"; `null` when no report date is known (no Date row). */
  dateText: string | null;
  /** `null` prints — with no unit (a forecast period). */
  reportedText: string | null;
  estimateText: string | null;
  /**
   * Reported less estimate on unrounded figures: the amount (a positive one unsigned), the percent
   * of the estimate's magnitude (`null` at an estimate of 0), and the beat or miss colour (a tie is
   * a beat). `null` unless the period has both figures.
   */
  surprise: { text: string; percentText: string | null; tone: 'up' | 'down' } | null;
}

/** One block in one mode: the paged chart, its table and its tooltips, all aligned to `columns`. */
export interface EarningsMetricModel {
  mode: FinancialsPeriodMode;
  /** ISO 4217, after every figure. */
  currency: string;
  /** Oldest → newest: ids `FY2025` / `2025-Q3`, labels "2025" / "Q3 '25". */
  columns: ChartColumn[];
  /** The first forecast column: the hatch and the FORECAST chip start there. `null`: none. */
  forecastFromIndex: number | null;
  /** Reported, then Estimate. */
  series: StatementChartSeries[];
  /** Reported, Estimate and Surprise. */
  table: PeriodMetricsTableModel;
  tooltips: EarningsColumnTooltip[];
}

export type EarningsMetricState =
  | { status: 'loading' }
  | { status: 'unavailable' }
  | { status: 'ready'; model: EarningsMetricModel };

export interface EarningsBlockModel {
  metric: EarningsMetric;
  title: 'EPS (adjusted)' | 'Revenue';
  annual: EarningsMetricState;
  quarterly: EarningsMetricState;
  /** The line under the title when neither mode has figures. */
  unavailableMessage: string;
}

export type EarningsTabModel =
  | { kind: 'loading' }
  | { kind: 'unavailable'; message: string }
  | {
      kind: 'ready';
      facts: TabFact[];
      blocks: readonly [EarningsBlockModel, EarningsBlockModel];
    };

export interface EarningsTabModelInput {
  response: FinancialsReady;
  isPolling: boolean;
  /** Now, for the next report date's distance. */
  nowMs: number;
}

/** A period still to be reported that analysts estimate: the forecast columns and the key facts. */
const isForecast = (
  point: TradingViewEstimatePoint,
): point is TradingViewEstimatePoint & { estimate: number } =>
  !point.reported && point.estimate !== null;

/**
 * Every reported period and the first `forecastCount` forecasts after the newest reported period.
 * An unreported period without an estimate is no forecast, so a company without analyst coverage
 * has no forecast columns.
 */
const selectWindow = (
  points: readonly TradingViewEstimatePoint[],
  forecastCount: number,
): TradingViewEstimatePoint[] => {
  const lastReportedIndex = points.findLastIndex((point) => point.reported);
  const reported = points.slice(0, lastReportedIndex + 1).filter((point) => point.reported);
  const forecasts = points
    .slice(lastReportedIndex + 1)
    .filter(isForecast)
    .slice(0, forecastCount);
  return [...reported, ...forecasts];
};

/** Quarterly: every reported quarter and the next 4 forecasts (AAOI: Q1 '21 to Q2 '27, 22 + 4). */
export const selectQuarterlyWindow = (
  points: readonly TradingViewEstimatePoint[],
): TradingViewEstimatePoint[] => selectWindow(points, EARNINGS_FORECAST_QUARTERS);

/** Annual: every reported year and at most 4 forecast years (AAPL: 2017 to 2029). */
export const selectAnnualWindow = (
  points: readonly TradingViewEstimatePoint[],
): TradingViewEstimatePoint[] => selectWindow(points, EARNINGS_FORECAST_YEARS);

const formatMetricFigure = (metric: EarningsMetric, value: number): string =>
  metric === 'eps'
    ? formatPerShareFigure(value)
    : formatCompactFigure(value, { fixedSmallFigures: true });

/** `FY2025` / "2025" for a fiscal year; `2025-Q3` / "Q3 '25" for a quarter. */
const toColumn = (mode: FinancialsPeriodMode, period: string): ChartColumn => {
  if (mode === 'annual') return { id: `FY${period}`, label: period };
  const quarter = parseQuarterLabel(period);
  return { id: period, label: quarter ? formatQuarterLabel(quarter) : period };
};

/** Reported less estimate, both unrounded; `null` unless the period has both figures. */
const readSurprise = (point: TradingViewEstimatePoint) => {
  const { actual, estimate, reported } = point;
  if (!reported || actual === null || estimate === null) return null;
  return {
    amount: actual - estimate,
    percent: estimate === 0 ? null : ((actual - estimate) / Math.abs(estimate)) * 100,
    isBeat: actual >= estimate,
  };
};

/** The table's Surprise cell: a signed percent, coloured unless it prints "0.00%" or —. */
const buildSurpriseCell = (percent: number | null): PeriodMetricsCell => {
  const text = formatSignedPercent(percent);
  const tone =
    percent === null || text === NO_VALUE || text === '0.00%' ? null : percent > 0 ? 'up' : 'down';
  return { text, tone, isFigureLine: true };
};

export interface EarningsMetricModelInput {
  metric: EarningsMetric;
  mode: FinancialsPeriodMode;
  /** The window, oldest → newest (`selectAnnualWindow` / `selectQuarterlyWindow`). */
  points: readonly TradingViewEstimatePoint[];
  /** Report date by TradingView label (epoch ms), for the reported columns' tooltip Date. */
  reportDates: ReadonlyMap<string, number>;
  /** The first forecast column's tooltip Date (epoch ms). */
  nextReportDate: number | null;
  currency: string;
}

export const buildEarningsMetricModel = ({
  metric,
  mode,
  points,
  reportDates,
  nextReportDate,
  currency,
}: EarningsMetricModelInput): EarningsMetricModel => {
  const columns = points.map((point) => toColumn(mode, point.period));
  const firstForecastIndex = points.findIndex(isForecast);
  const forecastFromIndex = firstForecastIndex === -1 ? null : firstForecastIndex;
  const reported = points.map((point) => (point.reported ? point.actual : null));
  const estimates = points.map((point) => point.estimate);
  const surprises = points.map(readSurprise);
  const formatCell = (value: number | null): PeriodMetricsCell => ({
    text: value === null ? NO_VALUE : formatMetricFigure(metric, value),
    tone: null,
  });

  const tooltips = points.map((point, index): EarningsColumnTooltip => {
    const dateMs =
      index === forecastFromIndex ? nextReportDate : (reportDates.get(point.period) ?? null);
    const reportedValue = reported[index];
    const surprise = surprises[index];
    return {
      dateText: dateMs === null ? null : formatEpochDate(dateMs),
      reportedText: reportedValue === null ? null : formatMetricFigure(metric, reportedValue),
      estimateText: point.estimate === null ? null : formatMetricFigure(metric, point.estimate),
      surprise:
        surprise === null
          ? null
          : {
              text: formatMetricFigure(metric, surprise.amount),
              percentText: surprise.percent === null ? null : formatPercentFigure(surprise.percent),
              tone: surprise.isBeat ? 'up' : 'down',
            },
    };
  });

  const [reportedRow, estimateRow, surpriseRow] = listEarningsRows(metric);
  return {
    mode,
    currency,
    columns,
    forecastFromIndex,
    series: [
      {
        rowId: reportedRow.id,
        label: reportedRow.label,
        colorVar: reportedRow.colorVar,
        values: reported,
      },
      {
        rowId: estimateRow.id,
        label: estimateRow.label,
        colorVar: estimateRow.colorVar,
        barColorVar: ESTIMATE_BAR_COLOR_VAR,
        values: estimates,
      },
    ],
    table: {
      ariaLabel: EARNINGS_METRIC_TITLES[metric],
      currency,
      columns,
      rows: [
        { ...reportedRow, cells: reported.map(formatCell) },
        { ...estimateRow, cells: estimates.map(formatCell) },
        {
          ...surpriseRow,
          cells: surprises.map((surprise) => buildSurpriseCell(surprise?.percent ?? null)),
        },
      ],
      unitNote: null,
    },
    tooltips,
  };
};

const hasFigures = (points: readonly TradingViewEstimatePoint[]): boolean =>
  points.some((point) => point.actual !== null || point.estimate !== null);

const buildQuarterlyState = (
  metric: EarningsMetric,
  document: TradingViewHistoryDocument,
  quote: TradingViewQuoteDocument | null,
): EarningsMetricState => {
  const points = selectQuarterlyWindow(metric === 'eps' ? document.earnings : document.revenues);
  if (!hasFigures(points)) return { status: 'unavailable' };
  // Every reported quarter from the quote document's report dates; the newest from the scanner's
  // own date when the quote document lacks it (or is absent: Phase 3 dated only that one).
  const reportDates = new Map(readReportDates(quote, 'quarterly'));
  const newestReported = points.findLast((point) => point.reported);
  if (
    newestReported &&
    !reportDates.has(newestReported.period) &&
    document.earningsReleaseDate !== null
  ) {
    reportDates.set(newestReported.period, document.earningsReleaseDate);
  }
  return {
    status: 'ready',
    model: buildEarningsMetricModel({
      metric,
      mode: 'quarterly',
      points,
      reportDates,
      nextReportDate: document.earningsReleaseNextDate,
      currency: document.currency ?? DEFAULT_CURRENCY,
    }),
  };
};

/**
 * Annual comes only from the quote document. Unavailable without it, without a reported year, or
 * when its figures are in another currency than the scanner document's.
 */
const buildAnnualState = (
  metric: EarningsMetric,
  document: TradingViewHistoryDocument,
  quote: TradingViewQuoteDocument | null,
  quoteReadiness: FinancialsSourceReadiness,
): EarningsMetricState => {
  if (quoteReadiness === 'loading') return { status: 'loading' };
  if (!quote || quote.currency === null || quote.currency !== document.currency) {
    return { status: 'unavailable' };
  }
  const points = selectAnnualWindow(readAnnualEarnings(quote, metric));
  if (!points.some((point) => point.reported)) return { status: 'unavailable' };
  return {
    status: 'ready',
    model: buildEarningsMetricModel({
      metric,
      mode: 'annual',
      points,
      reportDates: readReportDates(quote, 'annual'),
      nextReportDate: quote.nextReport.annualReleasedAt,
      currency: quote.currency,
    }),
  };
};

const buildBlock = (
  metric: EarningsMetric,
  document: TradingViewHistoryDocument,
  quote: TradingViewQuoteDocument | null,
  quoteReadiness: FinancialsSourceReadiness,
): EarningsBlockModel => ({
  metric,
  title: EARNINGS_METRIC_TITLES[metric],
  annual: buildAnnualState(metric, document, quote, quoteReadiness),
  quarterly: buildQuarterlyState(metric, document, quote),
  unavailableMessage: METRIC_UNAVAILABLE_COPY[metric],
});

/** A fact with no mark: a figure and its unit, or — with none. */
const buildPlainFact = (id: EarningsFactId, text: string, unit: string | null): TabFact => ({
  id,
  label: FACT_LABELS[id],
  text,
  unit,
  srPrefix: null,
});

/** The loading frame's facts: the real labels; `TabKeyFacts` draws a skeleton for each value. */
export const EARNINGS_LOADING_FACTS: readonly TabFact[] = (
  Object.keys(FACT_LABELS) as EarningsFactId[]
).map((id) => buildPlainFact(id, NO_VALUE, null));

/** Calendar days from `earlier` to `later`, both `YYYY-MM-DD`. */
const countDaysBetween = (earlier: string, later: string): number =>
  Math.round((Date.parse(later) - Date.parse(earlier)) / DAY_MS);

/** "Today", "Tomorrow", "In 4 days" under 7 days away; otherwise `null` (print the date). */
const describeNearDate = (days: number): string | null => {
  if (days < 0 || days >= RELATIVE_DATE_DAYS) return null;
  if (days === 0) return 'Today';
  return days === 1 ? 'Tomorrow' : `In ${days} days`;
};

/**
 * Next report date, as TradingView prints it. The marks come from the quote document's
 * publication type and apply only when its next date is the scanner document's instant: 10 is
 * not confirmed ("≈ "), 11 confirmed before the open (sun), 12 after the close (moon), 13 or none
 * carry no mark. Fewer than 7 calendar days away the value is relative and in the negative ink.
 *
 * Days are counted from New York's date now to the report's UTC calendar date. The report's day
 * is the day the view prints (`formatEpochDate`, UTC, as every report date here): TradingView
 * stamps a projected date at 12:00Z, a confirmed one at its release time (10:00Z–22:00Z for US
 * listings, the same New York day) and a fiscal-year date at 00:00Z, so the UTC day is the day it
 * means. Today is New York's, the listing exchange's calendar: the same for every viewer, and
 * "Tomorrow" stays true through a US evening, when the UTC date has already turned.
 */
const buildNextReportFact = (
  document: TradingViewHistoryDocument,
  quote: TradingViewQuoteDocument | null,
  nowMs: number,
): TabFact => {
  const fact = buildPlainFact('next-report-date', NO_VALUE, null);
  const releasedAt = document.earningsReleaseNextDate;
  if (releasedAt === null) return fact;

  const reportDay = new Date(releasedAt).toISOString().slice(0, 10);
  const nearText = describeNearDate(countDaysBetween(toNewYorkDate(nowMs), reportDay));
  const type =
    quote !== null && quote.nextReport.releasedAt === releasedAt
      ? quote.nextReport.publicationType
      : null;
  const session =
    type === PUBLICATION_TYPE.beforeOpen
      ? 'before-open'
      : type === PUBLICATION_TYPE.afterClose
        ? 'after-close'
        : null;
  return {
    ...fact,
    text: nearText ?? formatEpochDate(releasedAt),
    srPrefix: type === PUBLICATION_TYPE.projected ? 'approximately ' : null,
    isSoon: nearText !== null,
    session,
  };
};

/**
 * Next report date, Report period ("Q3 2026"), EPS estimate and Revenue estimate: the scanner
 * document's next date and the first forecast quarter, the one the Quarterly hatch starts at; —
 * without one.
 */
export const buildEarningsFacts = (
  document: TradingViewHistoryDocument,
  quote: TradingViewQuoteDocument | null,
  nowMs: number,
): TabFact[] => {
  const currency = document.currency ?? DEFAULT_CURRENCY;
  const epsForecast = selectQuarterlyWindow(document.earnings).find(isForecast);
  const revenueForecast = selectQuarterlyWindow(document.revenues).find(isForecast);
  const reportPeriod = (epsForecast ?? revenueForecast)?.period;
  return [
    buildNextReportFact(document, quote, nowMs),
    buildPlainFact(
      'report-period',
      reportPeriod === undefined ? NO_VALUE : formatFiscalPeriodName(reportPeriod),
      null,
    ),
    epsForecast
      ? buildPlainFact('eps-estimate', formatMetricFigure('eps', epsForecast.estimate), currency)
      : buildPlainFact('eps-estimate', NO_VALUE, null),
    revenueForecast
      ? buildPlainFact(
          'revenue-estimate',
          formatMetricFigure('revenue', revenueForecast.estimate),
          currency,
        )
      : buildPlainFact('revenue-estimate', NO_VALUE, null),
  ];
};

/**
 * The tab for one answer. TradingView loading: the tab skeleton; no TradingView document: one
 * line, even with the quote document ready, since the key facts and Quarterly need it.
 */
export const buildEarningsTabModel = ({
  response,
  isPolling,
  nowMs,
}: EarningsTabModelInput): EarningsTabModel => {
  const tradingviewReadiness = readSourceReadiness(response.sections.tradingview, isPolling);
  if (tradingviewReadiness === 'loading') return { kind: 'loading' };
  const document = tradingviewReadiness === 'ready' ? response.tradingview : null;
  if (!document) return { kind: 'unavailable', message: TRADINGVIEW_UNAVAILABLE_COPY };

  const quoteReadiness = readSourceReadiness(response.sections.quote, isPolling);
  const quote = readQuoteDocument(response, quoteReadiness);
  return {
    kind: 'ready',
    facts: buildEarningsFacts(document, quote, nowMs),
    blocks: [
      buildBlock('eps', document, quote, quoteReadiness),
      buildBlock('revenue', document, quote, quoteReadiness),
    ],
  };
};

/** The modes a block can show, Annual first: a loading mode is selectable, an unavailable one not. */
export const listEarningsPeriods = (block: EarningsBlockModel): FinancialsPeriodMode[] =>
  (['annual', 'quarterly'] as const).filter((mode) => block[mode].status !== 'unavailable');

/** The selected mode while it is available, else the one the block has. */
export const resolveEarningsPeriod = (
  selected: FinancialsPeriodMode,
  block: EarningsBlockModel,
): FinancialsPeriodMode => {
  const periods = listEarningsPeriods(block);
  return periods.includes(selected) ? selected : (periods[0] ?? selected);
};
