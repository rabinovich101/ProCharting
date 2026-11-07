/**
 * What the Statistics engine reads, whichever document supplied it. SEC 10-K/10-Q filers come
 * through `buildSecStatisticsInputs`; companies without SEC statements through the TradingView
 * adapter (`tradingview-inputs.ts`). The engine never touches a document directly.
 */
import type { FinancialPeriod, FinancialsPeriodMode } from '../../types.ts';
import type { FinancialsReady } from '../../../../types/financials.ts';
import {
  findTradingViewYearShift,
  formatQuarterLabel,
  formatSecPeriodLabel,
} from '../statement-view-model.ts';
import {
  buildClassEps,
  buildImpliedClassShares,
  buildWeightedDilutedShares,
  readCurrentCoverShares,
  readListedClassShares,
  readPeriodEndShares,
  readSecRowSeries,
  type PeriodSeries,
} from './share-basis.ts';

export type { PeriodSeries };

export interface StatisticsInputs {
  source: 'sec' | 'tradingview';
  currency: string;
  periods: { annual: readonly FinancialPeriod[]; quarterly: readonly FinancialPeriod[] };
  /** SEC row by id; all null when the row is absent. */
  readRow: (id: string) => PeriodSeries;
  weightedShares: PeriodSeries;
  periodEndShares: PeriodSeries | null;
  /**
   * The Current column's total common shares outstanding: SEC's newest cover count
   * (`readCurrentCoverShares`). `null` shows the latest period's count, as for a filer with a
   * listed class, whose cover sum counts every class. The per-share rows keep the period-end count
   * either way.
   */
  currentShares: number | null;
  /**
   * The listed class's count where the cover counts each class (`readListedClassShares`): Total
   * common shares outstanding shows it in place of `periodEndShares`. `null` for any other filer.
   */
  listedClassShares: PeriodSeries | null;
  /** Unrounded per-period diluted EPS (annual rounded at use); TV EPS for multi-class. */
  dilutedEps: PeriodSeries;
  /**
   * `company`: the source's own counts (SEC's company-wide shares, TradingView's per-ADR figures
   * for a depositary receipt); `tradingview-per-class`: a multi-class issuer's per-class figures
   * from TradingView, which an SEC table badges.
   */
  shareBasis: 'company' | 'tradingview-per-class';
  /**
   * Balances known only for the latest period, keyed by SEC row id (plus
   * `common-shares-outstanding` for the period-end count). They replace the Current column's
   * balance reads: a TradingView document stores equity, cash and the share count as current
   * scalars only. Empty for SEC.
   */
  currentBalances: Readonly<Record<string, number | null>>;
}

/**
 * A period's column label wherever the ratio surfaces print one (Statistics, the Overview cards,
 * the Dividends tab, the guard notes): an SEC period in TradingView's numbering
 * (`formatSecPeriodLabel`: NVDA's FY2026 reads "2025"), a TradingView period as its document
 * labels it.
 */
export const formatRatioPeriodLabel = (
  inputs: Pick<StatisticsInputs, 'source' | 'periods'>,
  period: FinancialPeriod,
  mode: FinancialsPeriodMode,
): string => {
  if (inputs.source === 'sec') {
    return formatSecPeriodLabel(period, mode, findTradingViewYearShift(inputs));
  }
  return mode === 'annual' ? String(period.fiscalYear) : formatQuarterLabel(period);
};

const divideSeries = (
  numerators: readonly (number | null)[],
  denominators: readonly (number | null)[],
): (number | null)[] =>
  numerators.map((numerator, index) => {
    const denominator = denominators[index];
    if (numerator === null || denominator === null || denominator === undefined) return null;
    return denominator > 0 ? numerator / denominator : null;
  });

/**
 * The SEC document as engine inputs, or `null` when the answer has no SEC statements. Diluted EPS
 * is recomputed from net income available to common over the (Q4-derived) weighted shares, to
 * TradingView's precision rather than the two decimals filers tag. A multi-class issuer's weighted
 * shares and EPS are TradingView's per-class figures, and it has no period-end share basis.
 * `response.tradingview` is read as given: the caller passes `null` when TradingView is not ready.
 */
export const buildSecStatisticsInputs = (response: FinancialsReady): StatisticsInputs | null => {
  const statements = response.statements;
  if (!statements) return null;
  const readRow = (id: string) => readSecRowSeries(statements, id);
  const tradingview = response.tradingview;
  const isPerClass = response.multiClassIssuer;
  const nullSeries: PeriodSeries = {
    annual: statements.periods.annual.map(() => null),
    quarterly: statements.periods.quarterly.map(() => null),
  };

  let weightedShares: PeriodSeries;
  let dilutedEps: PeriodSeries;
  if (isPerClass) {
    weightedShares = tradingview ? buildImpliedClassShares(statements, tradingview) : nullSeries;
    dilutedEps = tradingview ? buildClassEps(statements, tradingview) : nullSeries;
  } else {
    weightedShares = buildWeightedDilutedShares(statements);
    const netIncome = readRow('diluted-net-income-available-to-common');
    dilutedEps = {
      annual: divideSeries(netIncome.annual, weightedShares.annual),
      quarterly: divideSeries(netIncome.quarterly, weightedShares.quarterly),
    };
  }

  const periodEndShares = isPerClass ? null : readPeriodEndShares(statements);
  const listedClassShares = isPerClass ? null : readListedClassShares(statements);
  return {
    source: 'sec',
    currency: statements.currency,
    periods: statements.periods,
    readRow,
    weightedShares,
    periodEndShares,
    currentShares:
      periodEndShares === null || listedClassShares !== null
        ? null
        : readCurrentCoverShares(statements),
    listedClassShares,
    dilutedEps,
    shareBasis: isPerClass ? 'tradingview-per-class' : 'company',
    currentBalances: {},
  };
};
