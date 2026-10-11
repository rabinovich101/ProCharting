/**
 * When SEC inputs and lake closes must not be combined (final-architecture §2.7):
 * - split window: the company split after its latest SEC filing. The lake's closes are already on
 *   the new share basis while SEC's shares and per-share figures are not, so every price, share and
 *   per-share figure would be off by the split factor. Those cells show — until the next 10-Q
 *   restates history (MNST, 2-for-1 after its Q2 2026 10-Q);
 * - SEC lag: TradingView already has a quarter SEC's companyfacts does not (KO between its
 *   earnings release and its 10-Q). Current still prices SEC's latest quarter, and Statistics
 *   names that quarter in a note row (`guard-notes.ts`), so no quarter is mixed in silently;
 * - currency: a close in USD over figures in another currency is no ratio.
 *
 * Both TradingView checks need the TradingView document: the caller passes `tradingview: null`
 * when it is not ready, and they are skipped. Neither applies to a TradingView-sourced table (one
 * source) or to a multi-class issuer (no company-wide count to compare).
 */
import {
  readClassSpecificValues,
  findTradingViewYearShift,
} from '@/features/financials/lib/statement-view-model';
import type { StatisticsInputs } from '@/features/financials/lib/statistics/statistics-inputs';
import type { FinancialsReady } from '@/types/financials';

/** Days a TradingView quarter may run ahead of SEC's before Statistics names Current's quarter. */
export const SEC_LAG_DAYS = 45;

/** Forward and reverse split ratios looked for in TradingView's count over SEC's. */
export const SPLIT_FACTORS: readonly number[] = [
  3 / 2,
  2,
  3,
  4,
  5,
  6,
  7,
  8,
  10,
  15,
  20,
  1 / 2,
  1 / 3,
  1 / 4,
  1 / 5,
  1 / 6,
  1 / 8,
  1 / 10,
  1 / 12,
  1 / 15,
  1 / 20,
  1 / 25,
  1 / 30,
  1 / 40,
  1 / 50,
  1 / 100,
];

/** How close the share ratio must sit to a factor. */
const SPLIT_FACTOR_TOLERANCE = 0.01;
/** Same-quarter EPS ratio within this of 1: the counts moved by issuance, not by a split. */
const SPLIT_EPS_TOLERANCE = 0.02;
/** Below a cent the EPS ratio is noise. */
const MIN_CONFIRMING_EPS = 0.01;

const DAY_MS = 86_400_000;

export interface StatisticsGuards {
  splitWindow: { factor: number } | null;
  secLag: { secQuarterId: string; lagDays: number } | null;
  isPriceCurrencyAllowed: boolean;
}

/**
 * A split since the latest SEC filing: TradingView's company count over SEC's latest cover count
 * sits within 1% of a split factor, and the same quarter's EPS does not confirm plain issuance
 * (TradingView restates EPS to the new basis; SEC's is the old one). Without a TradingView EPS for
 * SEC's latest quarter, the window stays open: a dash is never a wrong number.
 */
export const detectSplitWindow = (
  response: FinancialsReady,
  inputs: StatisticsInputs,
): { factor: number } | null => {
  const { statements, tradingview } = response;
  if (inputs.source !== 'sec' || response.multiClassIssuer || !statements || !tradingview) {
    return null;
  }
  const tradingViewShares = tradingview.scalars.total_shares_outstanding_fundamental;
  const latestCover = statements.sharesOutstanding.reduce<{ end: string; value: number } | null>(
    (latest, entry) => (latest === null || entry.end > latest.end ? entry : latest),
    null,
  );
  if (
    typeof tradingViewShares !== 'number' ||
    !(tradingViewShares > 0) ||
    latestCover === null ||
    !(latestCover.value > 0)
  ) {
    return null;
  }
  const ratio = tradingViewShares / latestCover.value;
  const factor = SPLIT_FACTORS.find(
    (candidate) => Math.abs(ratio / candidate - 1) <= SPLIT_FACTOR_TOLERANCE,
  );
  if (factor === undefined) return null;

  const quarterIndex = inputs.periods.quarterly.length - 1;
  const secEps = quarterIndex >= 0 ? inputs.dilutedEps.quarterly[quarterIndex] : null;
  const [tradingViewEps] =
    quarterIndex >= 0
      ? readClassSpecificValues(
          tradingview,
          'eps-diluted',
          [inputs.periods.quarterly[quarterIndex]],
          'quarterly',
          findTradingViewYearShift(statements),
        )
      : [null];
  if (secEps === null || tradingViewEps === null || Math.abs(secEps) < MIN_CONFIRMING_EPS) {
    return { factor };
  }
  return Math.abs(tradingViewEps / secEps - 1) <= SPLIT_EPS_TOLERANCE ? null : { factor };
};

/**
 * TradingView's latest quarter end more than {@link SEC_LAG_DAYS} days after SEC's latest period
 * (its latest year when it has no quarters). Month-end normalisation moves a matched quarter by at
 * most about a week (AAPL 3 days, NVDA 5); a missed quarter is 84 days or more (KO 88).
 */
export const detectSecLag = (response: FinancialsReady): StatisticsGuards['secLag'] => {
  const { statements, tradingview } = response;
  if (!statements || !tradingview) return null;
  const tradingViewEnd = tradingview.scalars.fiscal_period_end_fq;
  const latest = statements.periods.quarterly.at(-1) ?? statements.periods.annual.at(-1);
  if (typeof tradingViewEnd !== 'number' || !Number.isFinite(tradingViewEnd) || !latest)
    return null;
  const lagDays = Math.round((tradingViewEnd - Date.parse(latest.end)) / DAY_MS);
  return lagDays > SEC_LAG_DAYS ? { secQuarterId: latest.id, lagDays } : null;
};

export const buildStatisticsGuards = (
  response: FinancialsReady,
  inputs: StatisticsInputs,
): StatisticsGuards => ({
  splitWindow: detectSplitWindow(response, inputs),
  secLag: inputs.source === 'sec' ? detectSecLag(response) : null,
  isPriceCurrencyAllowed: inputs.currency === 'USD',
});
