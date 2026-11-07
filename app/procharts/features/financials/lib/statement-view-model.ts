/**
 * The Statements tab's table and chart, built from one `FinancialsReady` answer
 * (design/DESIGN.md § Financials view: Statement table, Row sources). Pure, so the rules below are
 * unit-tested against real normalizer output (tests/financials-view-model.test.mts).
 *
 * - One source per table: the SEC statements document for 10-K/10-Q filers, TradingView's headline
 *   history otherwise. The only rows from the other source are a multi-class issuer's per-share
 *   rows, which carry the "TV" badge.
 * - An SEC table follows TradingView's template for the company (`readStatementTemplate`): a bank
 *   whose document has the banking rows draws them, with their own charted and YoY rows; every
 *   other filer, and a bank while its quote is not ready, the industrial rows.
 * - A row with no value in the current period mode is hidden. A missing value is never 0, and a
 *   row of dashes says nothing the reader can use.
 */
import type {
  ChartColumn,
  FinancialsPeriodMode,
  FinancialsRowSource,
  StatementCell,
  StatementChartSeries,
  StatementColumn,
  StatementTableModel,
  StatementTableRow,
  StatementTemplate,
  StatementViewModelInput,
} from '../types.ts';
import { formatCompactFigure, formatPerShareFigure } from '../../../lib/financial-number-format.ts';
import type { FinancialsReady } from '../../../types/financials.ts';

import type {
  FinancialPeriod,
  SecStatementsDocument,
  StatementKind,
  StatementRow,
  StatementRowUnit,
  TradingViewHistoryDocument,
  TradingViewHistoryField,
} from '../../../../../packages/scanner-core/src/financials/document.ts';
import { listTradingViewPeriodEnds } from '../../../../../packages/scanner-core/src/financials/tradingview-period-ends.ts';
import { readSourceReadiness } from './financials-poll.ts';
import { readQuoteLayoutState } from './quote-document.ts';
import {
  computeYoy,
  findPriorYearIndexes,
  parseQuarterLabel,
  type FiscalPeriodKey,
} from './yoy.ts';

export const SEC_STATEMENT_KINDS: readonly StatementKind[] = ['income', 'balance', 'cash-flow'];

/** The statement pills' labels, also the table's and the chart's accessible names. */
export const STATEMENT_LABELS: Record<StatementKind, string> = {
  income: 'Income statement',
  balance: 'Balance sheet',
  'cash-flow': 'Cash flow',
};
const TRADINGVIEW_STATEMENT_KINDS: readonly StatementKind[] = ['income'];

/** The statements the tab offers for an answer: SEC has three, TradingView one headline table. */
export const listStatementKinds = (response: FinancialsReady): readonly StatementKind[] =>
  response.statementSource === 'tradingview' ? TRADINGVIEW_STATEMENT_KINDS : SEC_STATEMENT_KINDS;

/**
 * The period modes the answer has columns for, Annual first. A filer with only 10-Qs so far (a
 * recent listing, a new holding company) has quarters and no fiscal year.
 */
export const listPeriodModes = (response: FinancialsReady): FinancialsPeriodMode[] => {
  const counts =
    response.statementSource === 'tradingview'
      ? [response.tradingview?.annualPeriods.length, response.tradingview?.quarterlyPeriods.length]
      : [response.statements?.periods.annual.length, response.statements?.periods.quarterly.length];
  const modes: FinancialsPeriodMode[] = [];
  if (counts[0]) modes.push('annual');
  if (counts[1]) modes.push('quarterly');
  return modes.length > 0 ? modes : ['annual'];
};

/**
 * TradingView's template for this company's SEC statements: banking when its quote document's
 * `report_type` is `banking` (TradingView's own rule: JPM and USB banking, SCHW other, BRK.B
 * industrial), industrial for every other value and while the quote is pending, failed or older
 * than revision 3. The table then reshapes when the quote arrives; it never waits for it.
 */
export const readStatementTemplate = (response: FinancialsReady): StatementTemplate => {
  const quoteReadiness = readSourceReadiness(response.sections.quote, false);
  const layout = readQuoteLayoutState(response, quoteReadiness, false);
  return layout.status === 'ready' && layout.block.reportType === 'banking'
    ? 'banking'
    : 'industrial';
};

/** Rows that carry a YoY line, per template and statement. */
const INDUSTRIAL_YOY_ROWS: Record<StatementKind, ReadonlySet<string>> = {
  income: new Set([
    'total-revenue',
    'gross-profit',
    'operating-income',
    'pretax-income',
    'net-income',
    'earnings-per-share-basic',
    'earnings-per-share-diluted',
    'ebitda',
    'ebit',
  ]),
  balance: new Set(['total-assets', 'total-liabilities', 'total-equity']),
  'cash-flow': new Set([
    'cash-from-operating-activities',
    'cash-from-investing-activities',
    'cash-from-financing-activities',
    'free-cash-flow',
  ]),
};

/** TradingView's banking YoY lines (NYSE:JPM, 2026-11-01: rows 56 high, the others 40). */
const BANKING_YOY_ROWS: Record<StatementKind, ReadonlySet<string>> = {
  income: new Set(['bank-net-revenue', 'bank-net-income']),
  balance: new Set([
    'bank-total-assets',
    'bank-total-liabilities',
    'bank-total-liabilities-and-equity',
  ]),
  'cash-flow': new Set([
    'bank-cash-from-operating-activities',
    'bank-cash-from-investing-activities',
    'bank-cash-from-financing-activities',
    'bank-free-cash-flow',
  ]),
};

const SEC_YOY_ROWS: Record<StatementTemplate, Record<StatementKind, ReadonlySet<string>>> = {
  industrial: INDUSTRIAL_YOY_ROWS,
  banking: BANKING_YOY_ROWS,
};

/** Charted rows in series order; the n-th entry takes `--viz-series-n` wherever it is drawn. */
const SEC_CHARTED_ROWS: Record<StatementTemplate, Record<StatementKind, readonly string[]>> = {
  industrial: {
    income: ['total-revenue', 'gross-profit', 'operating-income', 'pretax-income', 'net-income'],
    balance: ['total-assets', 'total-liabilities'],
    'cash-flow': [
      'cash-from-operating-activities',
      'cash-from-investing-activities',
      'cash-from-financing-activities',
    ],
  },
  // TradingView's banking chart legend (NYSE:JPM, 2026-11-01).
  banking: {
    income: [
      'bank-net-revenue',
      'bank-net-revenue-after-provisions',
      'bank-net-operating-profit',
      'bank-pretax-income',
      'bank-net-income',
    ],
    balance: ['bank-total-assets', 'bank-total-liabilities'],
    'cash-flow': [
      'bank-cash-from-operating-activities',
      'bank-cash-from-investing-activities',
      'bank-cash-from-financing-activities',
    ],
  },
};

/** A multi-class issuer's per-share rows, read per class from TradingView. */
const CLASS_SPECIFIC_ROWS: ReadonlyMap<string, TradingViewHistoryField> = new Map([
  ['earnings-per-share-basic', 'eps-basic'],
  ['earnings-per-share-diluted', 'eps-diluted'],
  ['bank-earnings-per-share-basic', 'eps-basic'],
  ['bank-earnings-per-share-diluted', 'eps-diluted'],
]);

/** The document's banking rows when every statement has them; else `null` (industrial). */
const readBankStatements = (
  document: SecStatementsDocument,
): Record<StatementKind, StatementRow[]> | null => {
  const bank = document.bankStatements;
  return bank &&
    SEC_STATEMENT_KINDS.every((kind) => Array.isArray(bank[kind]) && bank[kind].length > 0)
    ? bank
    : null;
};

interface TradingViewHeadlineRow {
  field: TradingViewHistoryField;
  label: string;
  unit: StatementRowUnit;
  hasYoy: boolean;
  /** The `scalars` key of the row's trailing twelve months; balance rows and rows without one: none. */
  trailingScalar: string | null;
}

/** TradingView holds full history for these nine rows only (the TSM specimen). */
const TRADINGVIEW_HEADLINE_ROWS: readonly TradingViewHeadlineRow[] = [
  {
    field: 'total-revenue',
    label: 'Total revenue',
    unit: 'currency',
    hasYoy: true,
    trailingScalar: 'total_revenue_ttm',
  },
  {
    field: 'gross-profit',
    label: 'Gross profit',
    unit: 'currency',
    hasYoy: true,
    trailingScalar: 'gross_profit_ttm',
  },
  {
    field: 'net-income',
    label: 'Net income',
    unit: 'currency',
    hasYoy: true,
    trailingScalar: 'net_income_ttm',
  },
  { field: 'ebitda', label: 'EBITDA', unit: 'currency', hasYoy: true, trailingScalar: null },
  {
    field: 'eps-diluted',
    label: 'Diluted earnings per share (diluted EPS)',
    unit: 'per-share',
    hasYoy: true,
    trailingScalar: null,
  },
  {
    field: 'free-cash-flow',
    label: 'Free cash flow',
    unit: 'currency',
    hasYoy: true,
    trailingScalar: null,
  },
  {
    field: 'capital-expenditures',
    label: 'Capital expenditures',
    unit: 'currency',
    hasYoy: false,
    trailingScalar: null,
  },
  {
    field: 'total-assets',
    label: 'Total assets',
    unit: 'currency',
    hasYoy: true,
    trailingScalar: null,
  },
  {
    field: 'total-debt',
    label: 'Total debt',
    unit: 'currency',
    hasYoy: false,
    trailingScalar: null,
  },
];

const MONTH_ABBREVIATIONS = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
];

const TTM_COLUMN: StatementColumn = {
  id: 'ttm',
  kind: 'ttm',
  label: 'TTM',
  dateLabel: null,
  filingUrl: null,
};

/** "Q3 '25" for the third quarter of fiscal 2025. */
export const formatQuarterLabel = ({ fiscalYear, fiscalPeriod }: FiscalPeriodKey): string =>
  `${fiscalPeriod} '${String(fiscalYear % 100).padStart(2, '0')}`;

/** "Dec 2025" from an ISO date, read from the string so no time zone can move it a month. */
export const formatPeriodEndLabel = (isoDate: string): string | null => {
  const [year, month] = isoDate.split('-');
  const monthName = MONTH_ABBREVIATIONS[Number(month) - 1];
  return year && monthName ? `${monthName} ${year}` : null;
};

/** The SEC EDGAR filing index of an accession, e.g. …/data/1158114/000143774926005875/… */
export const buildFilingUrl = (cik: string, accession: string): string | null => {
  const filer = Number(cik);
  if (!accession || !Number.isFinite(filer) || filer <= 0) return null;
  return `https://www.sec.gov/Archives/edgar/data/${filer}/${accession.replaceAll('-', '')}/${accession}-index.htm`;
};

const formatValue = (value: number | null, unit: StatementRowUnit): string =>
  unit === 'per-share'
    ? formatPerShareFigure(value)
    : formatCompactFigure(value, { fixedSmallFigures: true });

const hasAnyValue = (values: readonly (number | null)[]): boolean =>
  values.some((value) => value !== null);

/** One table row before visibility and nesting are resolved. */
interface RowDraft {
  id: string;
  label: string;
  parentId: string | null;
  unit: StatementRowUnit;
  /** Aligned to the period columns. */
  values: (number | null)[];
  /** `undefined` when the table has no TTM column. */
  trailing: number | null | undefined;
  hasYoy: boolean;
  badgeSource: FinancialsRowSource | null;
  /** 1-based `--viz-series-n`, or `null` when not charted. */
  seriesNumber: number | null;
}

interface PeriodAxis {
  columns: StatementColumn[];
  priorIndexes: (number | null)[];
}

const buildCells = (draft: RowDraft, axis: PeriodAxis): StatementCell[] => {
  const cells: StatementCell[] = draft.values.map((value, index) => {
    const priorIndex = axis.priorIndexes[index] ?? null;
    return {
      value,
      text: formatValue(value, draft.unit),
      yoy: draft.hasYoy
        ? computeYoy(value, priorIndex === null ? null : (draft.values[priorIndex] ?? null))
        : null,
    };
  });
  if (draft.trailing !== undefined) {
    cells.push({ value: draft.trailing, text: formatValue(draft.trailing, draft.unit), yoy: null });
  }
  return cells;
};

/**
 * Drops rows with no value in any period column (a TTM figure alone does not keep a row: BRK's
 * quarterly basic EPS has none per quarter) and resolves nesting among the rows that stay: a row
 * whose parent was dropped hangs from its nearest kept ancestor (top level when none is kept), so
 * its figures stay reachable. `hasChildren` counts kept children only.
 */
const resolveRows = (drafts: readonly RowDraft[], axis: PeriodAxis): StatementTableRow[] => {
  const draftById = new Map(drafts.map((draft) => [draft.id, draft]));
  const kept = drafts.filter((draft) => hasAnyValue(draft.values));
  const keptIds = new Set(kept.map((draft) => draft.id));
  const keptParentOf = (draft: RowDraft): string | null => {
    let parentId = draft.parentId;
    while (parentId !== null && !keptIds.has(parentId)) {
      parentId = draftById.get(parentId)?.parentId ?? null;
    }
    return parentId;
  };
  const parentById = new Map(kept.map((draft) => [draft.id, keptParentOf(draft)]));
  const parentIdsWithChildren = new Set(
    [...parentById.values()].filter((parentId): parentId is string => parentId !== null),
  );
  const depthOf = (id: string): number => {
    let depth = 0;
    for (let parentId = parentById.get(id) ?? null; parentId !== null; depth += 1) {
      parentId = parentById.get(parentId) ?? null;
    }
    return depth;
  };
  const chartedNumbers = kept
    .map((draft) => draft.seriesNumber)
    .filter((seriesNumber): seriesNumber is number => seriesNumber !== null)
    .sort((left, right) => left - right);
  return kept.map((draft) => ({
    id: draft.id,
    label: draft.label,
    depth: depthOf(draft.id),
    parentId: parentById.get(draft.id) ?? null,
    hasChildren: parentIdsWithChildren.has(draft.id),
    hasYoy: draft.hasYoy,
    chartSeries: draft.seriesNumber === null ? null : chartedNumbers.indexOf(draft.seriesNumber),
    badgeSource: draft.badgeSource,
    cells: buildCells(draft, axis),
  }));
};

const buildChartSeries = (
  rows: readonly StatementTableRow[],
  drafts: readonly RowDraft[],
): StatementChartSeries[] => {
  const draftById = new Map(drafts.map((draft) => [draft.id, draft]));
  return rows
    .filter((row) => row.chartSeries !== null)
    .sort((left, right) => (left.chartSeries ?? 0) - (right.chartSeries ?? 0))
    .flatMap((row) => {
      const draft = draftById.get(row.id);
      if (!draft || draft.seriesNumber === null) return [];
      return [
        {
          rowId: row.id,
          label: row.label,
          colorVar: `--viz-series-${draft.seriesNumber}`,
          values: draft.values,
        },
      ];
    });
};

// ---------------------------------------------------------------------------------------------
// SEC statements
// ---------------------------------------------------------------------------------------------

/**
 * The month TradingView files a period ending on `end` (an ISO date) under, `month` 1-based; `null`
 * for a date it cannot read. A period ending in a month's first seven days is filed under the
 * month before, as SEC numbers its fiscal years. TradingView's Statements and Statistics read on
 * 2026-11-07: NVDA's quarters to 2021-05-02, 2021-08-01 and 2022-05-01 over "Apr 2021", "Jul 2021"
 * and "Apr 2022", KO's to 2026-04-03 over "Mar 2026", AAPL's to 2023-04-01 over "Mar 2023".
 */
const readTradingViewFiledMonth = (end: string): { year: number; month: number } | null => {
  const [endYear = NaN, endMonth = NaN, endDay = NaN] = end.split('-').map(Number);
  if (!Number.isInteger(endYear) || !Number.isInteger(endMonth) || !Number.isInteger(endDay)) {
    return null;
  }
  if (endDay > 7) return { year: endYear, month: endMonth };
  return endMonth === 1 ? { year: endYear - 1, month: 12 } : { year: endYear, month: endMonth - 1 };
};

/**
 * An SEC period's date line, the month TradingView files it under (`readTradingViewFiledMonth`):
 * NVDA's quarter to 2021-05-02 reads "Apr 2021", Snap-on's year to 2026-01-03 "Dec 2025".
 */
export const formatSecPeriodDateLabel = (end: string): string | null => {
  const filed = readTradingViewFiledMonth(end);
  const monthName = filed ? MONTH_ABBREVIATIONS[filed.month - 1] : undefined;
  return filed && monthName ? `${monthName} ${filed.year}` : null;
};

/**
 * The year TradingView labels a fiscal year ending on `end` (an ISO date) with; `null` for a date
 * it cannot read. TradingView labels a year filed under January to May
 * (`readTradingViewFiledMonth`) as the calendar year before. TradingView's Statements read on
 * 2026-11-07, each year end taken from the filer's own calendar: NVDA's year to 2026-01-25 reads
 * "2025" (SEC's FY2026), Snap-on's 53 weeks to 2026-01-03 "2025" over "Dec 2025" (SEC's FY2025),
 * Medtronic's year to 2026-04-24 and Oracle's to 2026-05-31 "2025", and Cal-Maine's to 2024-06-01
 * "2023" over "May 2024" (SEC's FY2024).
 */
export const readTradingViewFiscalYear = (end: string): number | null => {
  const filed = readTradingViewFiledMonth(end);
  if (!filed) return null;
  return filed.month <= 5 ? filed.year - 1 : filed.year;
};

/** The periods a filer's year shift is read from: its SEC document or the Statistics inputs. */
interface FiscalPeriods {
  periods: { annual: readonly FinancialPeriod[]; quarterly: readonly FinancialPeriod[] };
}

/**
 * How many years SEC's fiscal-year number runs ahead of TradingView's for this filer: 1 for NVDA,
 * whose year to 2026-01-25 is SEC's FY2026 and TradingView's 2025 and whose 2026-07-26 quarter is
 * SEC's 2027-Q2 and TradingView's Q2 '26 (`readTradingViewFiscalYear`). Read from the newest fiscal
 * year end, since a quarter's own end date does not tell which fiscal year it closes; a
 * quarters-only filer falls back to its last fourth quarter.
 */
export const findTradingViewYearShift = (document: FiscalPeriods): number => {
  const yearEnd =
    document.periods.annual.at(-1) ??
    document.periods.quarterly.findLast((entry) => entry.fiscalPeriod === 'Q4');
  const tradingViewYear = yearEnd ? readTradingViewFiscalYear(yearEnd.end) : null;
  return yearEnd && tradingViewYear !== null ? yearEnd.fiscalYear - tradingViewYear : 0;
};

/**
 * An SEC period's column label in TradingView's numbering, as its Statements and our Earnings tab
 * print it. A year reads its own end date (`readTradingViewFiscalYear`), so a filer that moved its
 * year end keeps its older years right; a quarter reads its fiscal year less the filer's
 * `yearShift` (`findTradingViewYearShift`). NVDA's FY2026 reads "2025" and its 2027-Q2 "Q2 '26";
 * the column ids, the joins and the filing links keep SEC's period.
 */
export const formatSecPeriodLabel = (
  period: FinancialPeriod,
  mode: FinancialsPeriodMode,
  yearShift: number,
): string =>
  mode === 'annual'
    ? String(readTradingViewFiscalYear(period.end) ?? period.fiscalYear - yearShift)
    : formatQuarterLabel({
        fiscalYear: period.fiscalYear - yearShift,
        fiscalPeriod: period.fiscalPeriod,
      });

const buildSecAxis = (
  document: SecStatementsDocument,
  periods: readonly FinancialPeriod[],
  period: FinancialsPeriodMode,
  statement: StatementKind,
): PeriodAxis => {
  const yearShift = findTradingViewYearShift(document);
  const columns = periods.map(
    (entry): StatementColumn => ({
      id: entry.id,
      kind: 'period',
      label: formatSecPeriodLabel(entry, period, yearShift),
      dateLabel: formatSecPeriodDateLabel(entry.end),
      filingUrl: buildFilingUrl(document.cik, entry.accession),
    }),
  );
  if (statement !== 'balance') columns.push(TTM_COLUMN);
  return { columns, priorIndexes: findPriorYearIndexes(periods) };
};

/**
 * A multi-class issuer's per-share values from TradingView, matched to the SEC periods by fiscal
 * year (annual) or by the `2025-Q3` label (quarterly), never by position: the two documents start
 * in different years. `yearShift` turns SEC's fiscal-year number into TradingView's.
 */
export const readClassSpecificValues = (
  tradingview: TradingViewHistoryDocument,
  field: TradingViewHistoryField,
  periods: readonly FinancialPeriod[],
  period: FinancialsPeriodMode,
  yearShift: number,
): (number | null)[] => {
  const series = period === 'annual' ? tradingview.annual[field] : tradingview.quarterly[field];
  if (!series) return periods.map(() => null);
  const indexByKey = new Map<string, number>(
    period === 'annual'
      ? tradingview.annualPeriods.map((year, index) => [String(year), index])
      : tradingview.quarterlyPeriods.map((label, index) => [label, index]),
  );
  return periods.map((entry) => {
    const tradingViewYear = entry.fiscalYear - yearShift;
    const key =
      period === 'annual' ? String(tradingViewYear) : `${tradingViewYear}-${entry.fiscalPeriod}`;
    const index = indexByKey.get(key);
    return index === undefined ? null : (series[index] ?? null);
  });
};

const CLASS_SPECIFIC_TRAILING_SCALARS: ReadonlyMap<TradingViewHistoryField, string> = new Map([
  ['eps-basic', 'earnings_per_share_basic_ttm'],
]);

const buildSecModel = (
  response: FinancialsReady,
  document: SecStatementsDocument,
  statement: StatementKind,
  period: FinancialsPeriodMode,
  template: StatementTemplate,
): StatementTableModel => {
  const periods = period === 'annual' ? document.periods.annual : document.periods.quarterly;
  const axis = buildSecAxis(document, periods, period, statement);
  const hasTrailing = statement !== 'balance';
  const bankStatements = template === 'banking' ? readBankStatements(document) : null;
  const drawn: StatementTemplate = bankStatements ? 'banking' : 'industrial';
  const chartedRows = SEC_CHARTED_ROWS[drawn][statement];
  const yoyRows = SEC_YOY_ROWS[drawn][statement];
  const tradingview = response.multiClassIssuer ? response.tradingview : null;
  const yearShift = tradingview ? findTradingViewYearShift(document) : 0;

  const statementRows = (bankStatements ?? document.statements)[statement];
  const drafts = statementRows.map((row: StatementRow): RowDraft => {
    const classField = tradingview ? CLASS_SPECIFIC_ROWS.get(row.id) : undefined;
    const chartIndex = chartedRows.indexOf(row.id);
    const base = {
      id: row.id,
      label: row.label,
      parentId: row.parentId,
      unit: row.unit,
      hasYoy: yoyRows.has(row.id),
      seriesNumber: chartIndex === -1 ? null : chartIndex + 1,
    };
    if (tradingview && classField) {
      const trailingScalar = CLASS_SPECIFIC_TRAILING_SCALARS.get(classField);
      return {
        ...base,
        values: readClassSpecificValues(tradingview, classField, periods, period, yearShift),
        trailing: hasTrailing
          ? trailingScalar
            ? (tradingview.scalars[trailingScalar] ?? null)
            : null
          : undefined,
        badgeSource: 'tradingview',
      };
    }
    return {
      ...base,
      values: period === 'annual' ? row.annual : row.quarterly,
      trailing: hasTrailing ? row.trailing : undefined,
      badgeSource: null,
    };
  });

  const rows = resolveRows(drafts, axis);
  return {
    source: 'sec',
    currency: document.currency,
    statements: SEC_STATEMENT_KINDS,
    columns: axis.columns,
    rows,
    chartColumns: axis.columns.filter((column) => column.kind === 'period').map(({ id }) => id),
    chartSeries: buildChartSeries(rows, drafts),
    unitNote: null,
  };
};

// ---------------------------------------------------------------------------------------------
// TradingView headline history (20-F, ADR, OTC, no CIK)
// ---------------------------------------------------------------------------------------------

const buildTradingViewAxis = (
  document: TradingViewHistoryDocument,
  period: FinancialsPeriodMode,
): PeriodAxis => {
  const keys: (FiscalPeriodKey | null)[] =
    period === 'annual'
      ? document.annualPeriods.map((year) => ({ fiscalYear: year, fiscalPeriod: 'FY' }))
      : document.quarterlyPeriods.map(parseQuarterLabel);
  const ids =
    period === 'annual'
      ? document.annualPeriods.map((year) => `FY${year}`)
      : document.quarterlyPeriods;
  const ends = listTradingViewPeriodEnds(document)[period];
  const columns = ids.map((id, index): StatementColumn => {
    const key = keys[index] ?? null;
    const end = ends[index];
    return {
      id,
      kind: 'period',
      label:
        key === null ? id : period === 'annual' ? String(key.fiscalYear) : formatQuarterLabel(key),
      // The month-anchored period end, as on Statistics; there is no filing to link.
      dateLabel: end ? formatPeriodEndLabel(end) : null,
      filingUrl: null,
    };
  });
  columns.push(TTM_COLUMN);
  return { columns, priorIndexes: findPriorYearIndexes(keys) };
};

const buildTradingViewModel = (
  document: TradingViewHistoryDocument,
  period: FinancialsPeriodMode,
  isDepositaryReceipt: boolean,
): StatementTableModel => {
  const axis = buildTradingViewAxis(document, period);
  const periodCount = axis.columns.length - 1;
  const drafts = TRADINGVIEW_HEADLINE_ROWS.map(
    (row): RowDraft => ({
      id: row.field,
      label: row.label,
      parentId: null,
      unit: row.unit,
      values:
        (period === 'annual' ? document.annual[row.field] : document.quarterly[row.field]) ??
        Array.from({ length: periodCount }, () => null),
      trailing: row.trailingScalar ? (document.scalars[row.trailingScalar] ?? null) : null,
      hasYoy: row.hasYoy,
      badgeSource: null,
      seriesNumber: null,
    }),
  );
  const currency = document.currency ?? 'USD';
  return {
    source: 'tradingview',
    currency,
    statements: TRADINGVIEW_STATEMENT_KINDS,
    columns: axis.columns,
    rows: resolveRows(drafts, axis),
    chartColumns: axis.columns.filter((column) => column.kind === 'period').map(({ id }) => id),
    // TradingView's ADR table is drawn without a chart (financials-statements.html, TSM).
    chartSeries: [],
    unitNote: isDepositaryReceipt ? `${currency} · per ADR` : null,
  };
};

const buildEmptyModel = (source: FinancialsRowSource): StatementTableModel => ({
  source,
  currency: 'USD',
  statements: source === 'sec' ? SEC_STATEMENT_KINDS : TRADINGVIEW_STATEMENT_KINDS,
  columns: [],
  rows: [],
  chartColumns: [],
  chartSeries: [],
  unitNote: null,
});

/**
 * The statement table and its chart for one statement and period mode. A TradingView-sourced
 * answer has one headline table, so `statement` and `template` are ignored for it.
 */
export const buildStatementTableModel = ({
  response,
  statement,
  period,
  isDepositaryReceipt,
  template,
}: StatementViewModelInput): StatementTableModel => {
  if (response.statementSource === 'tradingview') {
    return response.tradingview
      ? buildTradingViewModel(response.tradingview, period, isDepositaryReceipt)
      : buildEmptyModel('tradingview');
  }
  return response.statements
    ? buildSecModel(response, response.statements, statement, period, template)
    : buildEmptyModel('sec');
};

/**
 * The chart's x axis: each charted column id with its table column's label ("2025", "Q3 '25"); an
 * id with no table column prints itself.
 */
export const listStatementChartColumns = (model: StatementTableModel): ChartColumn[] => {
  const labelById = new Map(model.columns.map((column) => [column.id, column.label]));
  return model.chartColumns.map((id) => ({ id, label: labelById.get(id) ?? id }));
};

// ---------------------------------------------------------------------------------------------
// Rows on screen
// ---------------------------------------------------------------------------------------------

export interface DisplayedStatementRow {
  row: StatementTableRow;
  isExpanded: boolean;
  /** The next row on screen is charted, so this row's rule takes the page tone. */
  isBeforeCharted: boolean;
}

/**
 * The rows the table draws: a child shows only while every ancestor is expanded. Rows arrive in
 * document order, parents before their children.
 */
export const listDisplayedRows = (
  rows: readonly StatementTableRow[],
  expandedRowIds: ReadonlySet<string>,
): DisplayedStatementRow[] => {
  const openRowIds = new Set<string>();
  const shown = rows.filter((row) => {
    const isShown = row.parentId === null || openRowIds.has(row.parentId);
    if (isShown && row.hasChildren && expandedRowIds.has(row.id)) openRowIds.add(row.id);
    return isShown;
  });
  return shown.map((row, index) => ({
    row,
    isExpanded: openRowIds.has(row.id),
    isBeforeCharted: (shown[index + 1]?.chartSeries ?? null) !== null,
  }));
};
