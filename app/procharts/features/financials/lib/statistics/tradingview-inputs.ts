/**
 * Statistics inputs for a company without SEC statements (20-F, ADR, OTC, no CIK): TradingView's
 * headline history, as the Statements tab shows it for these companies (addendum A1, option B).
 *
 * - Periods come from TradingView's fiscal labels, with the period ends the scanner priced
 *   (`listTradingViewPeriodEnds`, the same strings it sends as `$ends`), so a close is found by
 *   its `asOf`.
 * - Rows map to SEC row ids; operating cash flow is free cash flow less capex (capex is stored
 *   negative). Weighted shares are net income over diluted EPS per period.
 * - Equity, cash and the share count exist only as current scalars, so the rows built on them
 *   have a Current value and no history.
 */
import { parseQuarterLabel } from '../yoy.ts';
import type { FinancialPeriod } from '../../types.ts';
import type { FinancialsReady } from '../../../../types/financials.ts';

import type {
  FiscalPeriodKind,
  TradingViewHistoryDocument,
  TradingViewHistoryField,
} from '../../../../../../packages/scanner-core/src/financials/document.ts';
import { listTradingViewPeriodEnds } from '../../../../../../packages/scanner-core/src/financials/tradingview-period-ends.ts';
import type { PeriodSeries, StatisticsInputs } from './statistics-inputs.ts';
import { computeImpliedShares } from './share-basis.ts';

const DAY_MS = 86_400_000;

/** SEC row ids TradingView's history fills one to one. */
const TRADINGVIEW_ROW_FIELDS: ReadonlyMap<string, TradingViewHistoryField> = new Map([
  ['total-revenue', 'total-revenue'],
  ['gross-profit', 'gross-profit'],
  ['net-income', 'net-income'],
  ['ebitda', 'ebitda'],
  ['free-cash-flow', 'free-cash-flow'],
  ['capital-expenditures', 'capital-expenditures'],
  ['total-assets', 'total-assets'],
  ['total-debt', 'total-debt'],
]);

const QUARTER_KINDS: readonly FiscalPeriodKind[] = ['Q1', 'Q2', 'Q3', 'Q4'];

const toNextDay = (isoDate: string): string =>
  new Date(Date.parse(isoDate) + DAY_MS).toISOString().slice(0, 10);

/**
 * TradingView periods carry no start date; a period starts the day after the previous one ends
 * when the labels are adjacent (`ordinals` one apart), otherwise its start is unknown (empty) and
 * no trailing window spans it.
 */
const buildPeriods = (
  keys: readonly {
    id: string;
    fiscalYear: number;
    fiscalPeriod: FiscalPeriodKind;
    ordinal: number;
  }[],
  ends: readonly (string | null)[],
): FinancialPeriod[] =>
  keys.map((key, index) => {
    const previousEnd = index > 0 ? ends[index - 1] : null;
    const previousKey = index > 0 ? keys[index - 1] : undefined;
    const isAdjacent = previousKey !== undefined && key.ordinal - previousKey.ordinal === 1;
    return {
      id: key.id,
      fiscalYear: key.fiscalYear,
      fiscalPeriod: key.fiscalPeriod,
      start: isAdjacent && previousEnd ? toNextDay(previousEnd) : '',
      end: ends[index] ?? '',
      form: '',
      accession: '',
      filed: '',
    };
  });

const readQuarterKeys = (labels: readonly string[]) => {
  const keys = labels.map((label) => {
    const key = parseQuarterLabel(label);
    const quarter = key ? QUARTER_KINDS.indexOf(key.fiscalPeriod as FiscalPeriodKind) : -1;
    const fiscalPeriod = QUARTER_KINDS[quarter];
    return key && fiscalPeriod !== undefined
      ? {
          id: label,
          fiscalYear: key.fiscalYear,
          fiscalPeriod,
          ordinal: key.fiscalYear * 4 + quarter,
        }
      : null;
  });
  // The normalizer writes `2026-Q2` labels only; any other shape leaves the mode without columns.
  return keys.every((key) => key !== null) ? keys : null;
};

const readFieldSeries = (
  document: TradingViewHistoryDocument,
  field: TradingViewHistoryField,
  quarterly: boolean,
): (number | null)[] => {
  const length = quarterly ? document.quarterlyPeriods.length : document.annualPeriods.length;
  const values = (quarterly ? document.quarterly : document.annual)[field];
  return Array.from({ length }, (_unused, index) => values?.[index] ?? null);
};

/** Free cash flow less capex (stored negative): FCF + |capex|. */
const deriveOperatingCashFlow = (
  freeCashFlow: readonly (number | null)[],
  capitalExpenditures: readonly (number | null)[],
): (number | null)[] =>
  freeCashFlow.map((value, index) => {
    const capex = capitalExpenditures[index];
    return value === null || capex === null || capex === undefined ? null : value - capex;
  });

/**
 * The TradingView document as engine inputs, or `null` without annual history (the Statistics gate
 * then reads `no-statements`). `response.tradingview` is read as given: the caller passes it only
 * when TradingView is ready.
 */
export const buildTradingViewStatisticsInputs = (
  response: FinancialsReady,
): StatisticsInputs | null => {
  const document = response.tradingview;
  if (!document || document.annualPeriods.length === 0) return null;
  const ends = listTradingViewPeriodEnds(document);
  const quarterKeys = readQuarterKeys(document.quarterlyPeriods);
  const hasQuarters = quarterKeys !== null;

  const annual = buildPeriods(
    document.annualPeriods.map((year) => ({
      id: `FY${year}`,
      fiscalYear: year,
      fiscalPeriod: 'FY' as const,
      ordinal: year,
    })),
    ends.annual,
  );
  const quarterly = hasQuarters ? buildPeriods(quarterKeys, ends.quarterly) : [];

  const readSeries = (field: TradingViewHistoryField): PeriodSeries => ({
    annual: readFieldSeries(document, field, false),
    quarterly: hasQuarters ? readFieldSeries(document, field, true) : [],
  });
  const series = new Map<string, PeriodSeries>(
    [...TRADINGVIEW_ROW_FIELDS].map(([id, field]) => [id, readSeries(field)]),
  );
  const freeCashFlow = readSeries('free-cash-flow');
  const capitalExpenditures = readSeries('capital-expenditures');
  series.set('cash-from-operating-activities', {
    annual: deriveOperatingCashFlow(freeCashFlow.annual, capitalExpenditures.annual),
    quarterly: deriveOperatingCashFlow(freeCashFlow.quarterly, capitalExpenditures.quarterly),
  });
  const nullSeries: PeriodSeries = {
    annual: annual.map(() => null),
    quarterly: quarterly.map(() => null),
  };

  const netIncome = readSeries('net-income');
  const dilutedEps = readSeries('eps-diluted');
  const impliedShares = (incomes: (number | null)[], eps: (number | null)[]) =>
    incomes.map((income, index) => computeImpliedShares(income, eps[index] ?? null));
  const { scalars } = document;

  return {
    source: 'tradingview',
    currency: document.currency ?? 'USD',
    periods: { annual, quarterly },
    readRow: (id) => series.get(id) ?? nullSeries,
    weightedShares: {
      annual: impliedShares(netIncome.annual, dilutedEps.annual),
      quarterly: impliedShares(netIncome.quarterly, dilutedEps.quarterly),
    },
    periodEndShares: null,
    currentShares: null,
    listedClassShares: null,
    dilutedEps,
    shareBasis: 'company',
    currentBalances: {
      'total-equity': scalars.total_equity_fq ?? null,
      'common-equity': scalars.total_equity_fq ?? null,
      'total-debt': scalars.total_debt_fq ?? null,
      'cash-and-short-term-investments': scalars.cash_n_short_term_invest_fq ?? null,
      'common-shares-outstanding': scalars.total_shares_outstanding_fundamental ?? null,
    },
  };
};
