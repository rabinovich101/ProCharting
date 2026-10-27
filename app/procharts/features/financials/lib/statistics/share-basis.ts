/**
 * The share counts the ratio tabs divide by (final-architecture §5.1, tv-formulas §3.4):
 * - weighted: the period's diluted weighted-average shares, for flow per-share figures, debt and
 *   cash per share, market cap and EPS. SEC tags no fourth quarter, so Q4 is derived here;
 * - period-end: common shares outstanding at the balance-sheet date (`supplementaryRows`,
 *   content revision 2), for book value, tangible book, working capital and NCAV per share;
 * - a multi-class issuer's per-class figures from TradingView: SEC reports one company-wide count,
 *   which matches neither class's per-share figures.
 */
import { findTradingViewYearShift, readClassSpecificValues } from '../statement-view-model.ts';

import {
  readContentRevision,
  type FinancialPeriod,
  type SecStatementsDocument,
  type StatementRow,
  type TradingViewHistoryDocument,
} from '../../../../../../packages/scanner-core/src/financials/document.ts';
import { countPeriodDays, deriveFourthQuarterShares } from './period-math.ts';

/** One figure per column, aligned to the periods of each mode. */
export interface PeriodSeries {
  annual: (number | null)[];
  quarterly: (number | null)[];
}

/** TradingView's EPS precision: below a cent, NI ÷ EPS is noise, not a share count. */
const MIN_IMPLIED_SHARES_EPS = 0.01;

const buildNullSeries = (periods: SecStatementsDocument['periods']): PeriodSeries => ({
  annual: periods.annual.map(() => null),
  quarterly: periods.quarterly.map(() => null),
});

const findSecRow = (statements: SecStatementsDocument, id: string): StatementRow | undefined =>
  statements.statements.income.find((row) => row.id === id) ??
  statements.statements.balance.find((row) => row.id === id) ??
  statements.statements['cash-flow'].find((row) => row.id === id);

/** A statement row's values by id, all `null` when the document has no such row. */
export const readSecRowSeries = (statements: SecStatementsDocument, id: string): PeriodSeries => {
  const row = findSecRow(statements, id);
  return row
    ? { annual: row.annual, quarterly: row.quarterly }
    : buildNullSeries(statements.periods);
};

const isPositive = (value: number | null | undefined): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value > 0;

/**
 * `diluted-shares-outstanding`, with each missing fourth quarter filled by the day-weighted
 * remainder of its fiscal year (`deriveFourthQuarterShares`).
 */
export const buildWeightedDilutedShares = (statements: SecStatementsDocument): PeriodSeries => {
  const { annual, quarterly } = readSecRowSeries(statements, 'diluted-shares-outstanding');
  const { periods } = statements;
  const quarterIndexByKey = new Map(
    periods.quarterly.map((period, index) => [
      `${period.fiscalYear}|${period.fiscalPeriod}`,
      index,
    ]),
  );
  const filled = periods.quarterly.map((period, index): number | null => {
    const reported = quarterly[index] ?? null;
    if (reported !== null || period.fiscalPeriod !== 'Q4') return reported;
    const yearIndex = periods.annual.findIndex(
      (entry) => entry.fiscalYear === period.fiscalYear && entry.fiscalPeriod === 'FY',
    );
    const yearPeriod = periods.annual[yearIndex];
    const yearShares = annual[yearIndex];
    if (yearPeriod === undefined || !isPositive(yearShares)) return null;
    const earlier: { shares: number; days: number }[] = [];
    for (const fiscalPeriod of ['Q1', 'Q2', 'Q3']) {
      const quarterIndex = quarterIndexByKey.get(`${period.fiscalYear}|${fiscalPeriod}`);
      const quarter = quarterIndex === undefined ? undefined : periods.quarterly[quarterIndex];
      const shares = quarterIndex === undefined ? null : quarterly[quarterIndex];
      if (quarter === undefined || !isPositive(shares)) return null;
      earlier.push({ shares, days: countPeriodDays(quarter) });
    }
    return deriveFourthQuarterShares(
      { shares: yearShares, days: countPeriodDays(yearPeriod) },
      earlier,
      countPeriodDays(period),
    );
  });
  return { annual, quarterly: filled };
};

/**
 * Common shares outstanding at each period end, or `null` below content revision 2 (documents
 * stored before the rows existed: the six period-end rows then show —).
 */
export const readPeriodEndShares = (statements: SecStatementsDocument): PeriodSeries | null => {
  const row = statements.supplementaryRows?.['common-shares-outstanding'];
  if (readContentRevision(statements) < 2 || !row) return null;
  return { annual: row.annual, quarterly: row.quarterly };
};

/**
 * The listed class's count at each period end, for a filer whose cover counts each class (META's
 * Class A), else `null`: TradingView's Total common shares outstanding there, while its per-share
 * rows divide by every class (`readPeriodEndShares`).
 */
export const readListedClassShares = (statements: SecStatementsDocument): PeriodSeries | null => {
  const row = statements.supplementaryRows?.['listed-class-shares-outstanding'];
  return row ? { annual: row.annual, quarterly: row.quarterly } : null;
};

/**
 * The newest cover count (`sharesOutstanding`), when it is dated on or after the latest period's
 * end, else `null`. TradingView's Current share count is the cover's (NVDA 24,100M at 2026-08-21
 * against 24,147M at the quarter end 2026-07-26); its Current per-share rows keep the quarter-end
 * count.
 */
export const readCurrentCoverShares = (statements: SecStatementsDocument): number | null => {
  const { annual, quarterly } = statements.periods;
  const latestEnd = [quarterly.at(-1)?.end, annual.at(-1)?.end]
    .filter((end) => end !== undefined)
    .sort()
    .at(-1);
  const cover = statements.sharesOutstanding.reduce<{ end: string; value: number } | null>(
    (latest, entry) => (latest === null || entry.end > latest.end ? entry : latest),
    null,
  );
  if (latestEnd === undefined || cover === null || cover.end < latestEnd) return null;
  return isPositive(cover.value) ? cover.value : null;
};

const readTradingViewSeries = (
  statements: SecStatementsDocument,
  tradingview: TradingViewHistoryDocument,
  field: 'net-income' | 'eps-diluted',
): PeriodSeries => {
  const yearShift = findTradingViewYearShift(statements);
  const read = (periods: readonly FinancialPeriod[], mode: 'annual' | 'quarterly') =>
    readClassSpecificValues(tradingview, field, periods, mode, yearShift);
  return {
    annual: read(statements.periods.annual, 'annual'),
    quarterly: read(statements.periods.quarterly, 'quarterly'),
  };
};

/**
 * A multi-class issuer's class-equivalent weighted shares: TradingView's net income over its
 * per-class diluted EPS, joined to the SEC periods by fiscal label (BRK.B FY2025: 2,157.3 M).
 * `null` where either is missing, `|EPS| < 0.01`, net income is 0 or the signs differ.
 */
export const buildImpliedClassShares = (
  statements: SecStatementsDocument,
  tradingview: TradingViewHistoryDocument,
): PeriodSeries => {
  const netIncome = readTradingViewSeries(statements, tradingview, 'net-income');
  const eps = readTradingViewSeries(statements, tradingview, 'eps-diluted');
  const divide = (incomes: (number | null)[], perShare: (number | null)[]) =>
    incomes.map((income, index) => computeImpliedShares(income, perShare[index] ?? null));
  return {
    annual: divide(netIncome.annual, eps.annual),
    quarterly: divide(netIncome.quarterly, eps.quarterly),
  };
};

/** Net income ÷ diluted EPS as a share count, under the guards of `buildImpliedClassShares`. */
export const computeImpliedShares = (
  netIncome: number | null,
  eps: number | null,
): number | null => {
  if (netIncome === null || eps === null || netIncome === 0) return null;
  if (Math.abs(eps) < MIN_IMPLIED_SHARES_EPS || Math.sign(netIncome) !== Math.sign(eps))
    return null;
  const shares = netIncome / eps;
  return Number.isFinite(shares) ? shares : null;
};

/** A multi-class issuer's per-class diluted EPS from TradingView, joined by fiscal label. */
export const buildClassEps = (
  statements: SecStatementsDocument,
  tradingview: TradingViewHistoryDocument,
): PeriodSeries => readTradingViewSeries(statements, tradingview, 'eps-diluted');
