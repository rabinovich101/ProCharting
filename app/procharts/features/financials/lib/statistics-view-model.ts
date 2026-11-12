/**
 * The Statistics tab's table and chart, built from one `FinancialsReady` answer
 * (design/DESIGN.md § Financials view: Row sources, States; final-architecture §5.7, addendum A1).
 *
 * - SEC 10-K/10-Q filers: computed from SEC statements, SEC share counts and lake closes. Free
 *   float, employees and shareholders are TradingView's Current values, badged; a multi-class
 *   issuer's weighted-share rows rest on TradingView's per-class figures, badged. The six forward
 *   rows are TradingView's forward ratios, badged, present only while the quote document is ready.
 * - Companies without SEC statements: TradingView's headline history, one source, no badges, only
 *   the rows its figures support.
 * - Neither: unavailable. While a source the table needs is still loading: the tab skeleton.
 */
import type {
  ChartColumn,
  FinancialsPeriodMode,
  FinancialsSourceReadiness,
  PriceBasis,
  StatementChartSeries,
  StatisticsBadge,
  StatisticsColumn,
  StatisticsGroup,
  StatisticsGroupId,
  StatisticsRow,
  StatisticsTabModel,
  StatisticsValueFormat,
  StatisticsViewModelInput,
} from '../types.ts';
import {
  formatCalendarDate,
  formatCompactCount,
  formatCompactFigure,
} from '../../../lib/financial-number-format.ts';
import type { FinancialsReady } from '../../../types/financials.ts';
import { readSourceReadiness } from './financials-poll.ts';
import { readQuoteDocument } from './quote-document.ts';
import { formatPeriodEndLabel, formatSecPeriodDateLabel } from './statement-view-model.ts';
import {
  buildSecLagNote,
  buildSplitWindowNote,
  readLatestSecPeriod,
} from './statistics/guard-notes.ts';
import { buildForwardRatioInputs, type ForwardRatioInputs } from './statistics/forward-ratios.ts';
import { buildPeriodCloseIndex, resolveLakePrice } from './statistics/price-closes.ts';
import { buildStatisticsGuards, type StatisticsGuards } from './statistics/statistics-guards.ts';
import {
  STATISTICS_ROW_SPECS,
  computeStatistics,
  type StatisticsRowSpec,
  type StatisticsValues,
} from './statistics/statistics-engine.ts';
import {
  buildSecStatisticsInputs,
  formatRatioPeriodLabel,
  type StatisticsInputs,
} from './statistics/statistics-inputs.ts';
import { buildTradingViewStatisticsInputs } from './statistics/tradingview-inputs.ts';

/** The badge's title and accessible name (DESIGN § Financials view, Row sources). */
export const STATISTICS_BADGE_TITLES: Record<StatisticsBadge, string> = {
  'tradingview-current': 'Current value from TradingView',
  'tradingview-per-class': 'Per-class figure from TradingView',
  'tradingview-forward': 'Forward ratio from TradingView',
};

const GROUP_LABELS: Record<StatisticsGroupId, string> = {
  'key-stats': 'Key stats',
  valuation: 'Valuation ratios',
  profitability: 'Profitability ratios',
  liquidity: 'Liquidity ratios',
  solvency: 'Solvency ratios',
  'per-share': 'Per share metrics',
};

/** Charted rows in series order (the gallery's defaults, as TradingView's): `--viz-series-n`. */
const CHARTED_ROW_IDS: readonly StatisticsRowSpec['id'][] = [
  'price-to-earnings',
  'price-to-cash-flow',
];

const formatCell = (value: number | null, format: StatisticsValueFormat): string =>
  format === 'count'
    ? formatCompactCount(value)
    : formatCompactFigure(value, { fixedSmallFigures: true });

const listAvailablePeriods = (inputs: StatisticsInputs): FinancialsPeriodMode[] => {
  const modes: FinancialsPeriodMode[] = [];
  if (inputs.periods.annual.length > 0) modes.push('annual');
  if (inputs.periods.quarterly.length > 0) modes.push('quarterly');
  return modes.length > 0 ? modes : ['annual'];
};

const resolveBadge = (
  spec: StatisticsRowSpec,
  inputs: StatisticsInputs,
): StatisticsBadge | null => {
  if (inputs.source === 'tradingview') return null;
  if (spec.isTradingViewCurrent) return 'tradingview-current';
  if (spec.isForwardRatio) return 'tradingview-forward';
  return inputs.shareBasis === 'tradingview-per-class' && spec.shareBasis === 'weighted'
    ? 'tradingview-per-class'
    : null;
};

/** The row's cells in column order: the mode's periods, then Current. */
const readRowValues = (
  spec: StatisticsRowSpec,
  values: StatisticsValues,
  period: FinancialsPeriodMode,
  inputs: StatisticsInputs,
): (number | null)[] => {
  const history = values[period][spec.id];
  // A TradingView table shows these rows' Current value only: their inputs are current scalars.
  const isCurrentOnly =
    inputs.source === 'tradingview' && spec.tradingviewAvailability === 'current';
  return [...(isCurrentOnly ? history.map(() => null) : history), values.current[spec.id]];
};

const isRowShown = (
  spec: StatisticsRowSpec,
  statistics: AnswerStatistics,
  period: FinancialsPeriodMode,
) =>
  (period === 'annual' || spec.isQuarterly) &&
  (statistics.inputs.source === 'sec' || spec.tradingviewAvailability !== 'hidden') &&
  (!spec.isForwardRatio || statistics.forward !== null);

const buildGroups = (
  statistics: AnswerStatistics,
  period: FinancialsPeriodMode,
): StatisticsGroup[] => {
  const { inputs, values } = statistics;
  const groups: StatisticsGroup[] = [];
  for (const spec of STATISTICS_ROW_SPECS) {
    if (!isRowShown(spec, statistics, period)) continue;
    let group = groups.at(-1);
    if (group?.id !== spec.group) {
      group = { id: spec.group, label: GROUP_LABELS[spec.group], rows: [] };
      groups.push(group);
    }
    const chartIndex = CHARTED_ROW_IDS.indexOf(spec.id);
    const rowValues = readRowValues(spec, values, period, inputs);
    group.rows.push({
      id: spec.id,
      label: spec.label,
      format: spec.format,
      badge: resolveBadge(spec, inputs),
      chartSeries: chartIndex === -1 ? null : chartIndex,
      isBeforeCharted: false,
      cells: rowValues.map((value) => ({ value, text: formatCell(value, spec.format) })),
    });
  }
  // TradingView's beforeSelected: the row just above a charted row, across a group caption too.
  const rows = groups.flatMap((group) => group.rows);
  rows.forEach((row: StatisticsRow, index) => {
    row.isBeforeCharted = (rows[index + 1]?.chartSeries ?? null) !== null;
  });
  return groups;
};

const buildColumns = (
  inputs: StatisticsInputs,
  period: FinancialsPeriodMode,
  price: PriceBasis | null,
): StatisticsColumn[] => [
  ...inputs.periods[period].map(
    (entry): StatisticsColumn => ({
      id: entry.id,
      kind: 'period',
      label: formatRatioPeriodLabel(inputs, entry, period),
      // An SEC period reads the month TradingView files it under, as Statements; a TradingView
      // period's end is month-anchored (listTradingViewPeriodEnds): "Dec 2025" too.
      dateLabel:
        inputs.source === 'sec'
          ? formatSecPeriodDateLabel(entry.end)
          : formatPeriodEndLabel(entry.end),
    }),
  ),
  {
    id: 'current',
    kind: 'current',
    label: 'Current',
    // Current is priced at the settled close; its New York trading date sits under the name.
    dateLabel: price?.date ? formatCalendarDate(price.date) : null,
  },
];

/** The note rows a guard adds: the split window's first, then the SEC lag's. */
const buildGuardNotes = (inputs: StatisticsInputs, guards: StatisticsGuards): string[] => {
  const period = readLatestSecPeriod(inputs);
  if (!period) return [];
  const notes: string[] = [];
  if (guards.splitWindow) notes.push(buildSplitWindowNote(guards.splitWindow.factor, period));
  if (guards.secLag) notes.push(buildSecLagNote(period));
  return notes;
};

/** How the three sources a ratio surface reads (statements, TradingView, prices) render. */
export interface RatioSourceReadiness {
  statements: FinancialsSourceReadiness;
  tradingview: FinancialsSourceReadiness;
  prices: FinancialsSourceReadiness;
}

export const readRatioSourceReadiness = (
  response: FinancialsReady,
  isPolling: boolean,
): RatioSourceReadiness => ({
  statements: readSourceReadiness(response.sections.statements, isPolling),
  tradingview: readSourceReadiness(response.sections.tradingview, isPolling),
  prices: readSourceReadiness(response.sections.prices, isPolling),
});

export interface AnswerStatistics {
  inputs: StatisticsInputs;
  values: StatisticsValues;
  /** The forward rows' values; `null` hides the rows (no quote document, or no SEC table). */
  forward: ForwardRatioInputs | null;
  /** The Current column's price. */
  price: PriceBasis | null;
  /** The period-end closes the history columns were priced at. */
  closes: ReadonlyMap<string, number>;
  guards: StatisticsGuards;
}

/**
 * The Statistics numbers for an answer: SEC statements when the answer has them (whatever
 * `statementSource` says: a quarters-only filer has SEC quarters and a TradingView table), else
 * TradingView's history when it is ready; `null` with neither. TradingView's figures, cells and
 * guards count only when its section is ready: past the poll cap or on a stale copy the numbers
 * are computed without them (documented). The Overview's ratio cards read the same numbers.
 *
 * The forward rows need the quote document: an SEC table gets them when `quoteReadiness` is
 * `ready`. The quote is not a ratio source: the table never waits for it. The Overview's callers
 * pass nothing.
 */
export const computeAnswerStatistics = (
  response: FinancialsReady,
  readiness: RatioSourceReadiness,
  nowMs: number,
  quoteReadiness: FinancialsSourceReadiness = 'unavailable',
): AnswerStatistics | null => {
  const tradingview = readiness.tradingview === 'ready' ? response.tradingview : null;
  const sourced = { ...response, tradingview };
  const inputs =
    buildSecStatisticsInputs(sourced) ??
    (tradingview ? buildTradingViewStatisticsInputs(sourced) : null);
  if (!inputs) return null;
  const prices = readiness.prices === 'ready' ? response.prices : null;
  const price = resolveLakePrice(prices, nowMs);
  const closes = buildPeriodCloseIndex(prices);
  const guards = buildStatisticsGuards(sourced, inputs);
  const forward =
    inputs.source === 'sec' && response.statements
      ? buildForwardRatioInputs({
          statements: response.statements,
          quote: readQuoteDocument(response, quoteReadiness),
          tradingview,
          price,
        })
      : null;
  const values = computeStatistics(inputs, { closes, price, guards, tradingview, forward });
  return { inputs, values, forward, price, closes, guards };
};

/**
 * The tab for one answer and period mode. Pure; the component memoizes it per response, mode and
 * minute (`nowMs` only decides whether the latest close is too old to be Current's price).
 */
export const buildStatisticsTabModel = ({
  response,
  period,
  isPolling,
  nowMs,
}: StatisticsViewModelInput): StatisticsTabModel => {
  const readiness = readRatioSourceReadiness(response, isPolling);
  if (Object.values(readiness).includes('loading')) return { kind: 'loading' };
  const statistics = computeAnswerStatistics(
    response,
    readiness,
    nowMs,
    readSourceReadiness(response.sections.quote, isPolling),
  );
  if (!statistics) return { kind: 'unavailable', reason: 'no-statements' };
  const { inputs, price, guards } = statistics;

  const availablePeriods = listAvailablePeriods(inputs);
  const activePeriod = availablePeriods.includes(period)
    ? period
    : (availablePeriods[0] ?? 'annual');
  const columns = buildColumns(inputs, activePeriod, price);
  const groups = buildGroups(statistics, activePeriod);
  const periodColumns = columns.filter((column) => column.kind === 'period');
  const chartRows = groups
    .flatMap((group) => group.rows)
    .filter((row) => row.chartSeries !== null)
    .sort((left, right) => (left.chartSeries ?? 0) - (right.chartSeries ?? 0));

  return {
    kind: 'ready',
    table: {
      source: inputs.source,
      period: activePeriod,
      availablePeriods,
      currency: inputs.currency,
      columns,
      groups,
      chartColumns: periodColumns.map(({ id, label }): ChartColumn => ({ id, label })),
      chartSeries: chartRows.map(
        (row): StatementChartSeries => ({
          rowId: row.id,
          label: row.label,
          colorVar: `--viz-series-${(row.chartSeries ?? 0) + 1}`,
          values: row.cells.slice(0, periodColumns.length).map((cell) => cell.value),
        }),
      ),
      // TradingView prints only "Currency: USD" over an ADR's table: its figures are per ADR.
      unitNote: null,
      guardNotes: buildGuardNotes(inputs, guards),
      price,
    },
  };
};
