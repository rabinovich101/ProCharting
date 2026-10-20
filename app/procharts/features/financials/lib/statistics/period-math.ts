/**
 * Period arithmetic of the ratio tabs: trailing-twelve-month windows over the quarterly columns,
 * and the fourth quarter's diluted share count, which SEC filers never tag (the 10-K reports the
 * full year only). Pure.
 */
import type { FinancialPeriod } from '../../types.ts';

const DAY_MS = 86_400_000;

/**
 * How far a quarter's start may sit from the day after the previous quarter's end. 52/53-week
 * filers move a quarter boundary by up to a week; a skipped quarter moves it by about 90 days.
 */
const QUARTER_SEAM_TOLERANCE_DAYS = 7;

/** Four decimals, half away from zero (TradingView's EPS precision). */
export const round4 = (value: number): number =>
  (Math.sign(value) * Math.round(Math.abs(value) * 1e4)) / 1e4;

/** Calendar days in a period, both ends included (AAOI 2025-Q4: 92). */
export const countPeriodDays = (period: { start: string; end: string }): number =>
  Math.round((Date.parse(period.end) - Date.parse(period.start)) / DAY_MS) + 1;

/** `next` starts the day after `previous` ends, give or take a 52/53-week week. */
export const areConsecutiveQuarters = (
  previous: FinancialPeriod,
  next: FinancialPeriod,
): boolean => {
  const gapDays = Math.round((Date.parse(next.start) - Date.parse(previous.end)) / DAY_MS);
  return Number.isFinite(gapDays) && Math.abs(gapDays - 1) <= QUARTER_SEAM_TOLERANCE_DAYS;
};

/**
 * For each quarterly column, the indexes of its trailing four quarters (oldest first), or `null`
 * when the columns before it do not hold four consecutive quarters.
 */
export const listTrailingWindows = (
  quarters: readonly FinancialPeriod[],
): (readonly number[] | null)[] =>
  quarters.map((_quarter, index) => {
    if (index < 3) return null;
    for (let quarterIndex = index - 2; quarterIndex <= index; quarterIndex += 1) {
      const previous = quarters[quarterIndex - 1];
      const next = quarters[quarterIndex];
      if (!previous || !next || !areConsecutiveQuarters(previous, next)) return null;
    }
    return [index - 3, index - 2, index - 1, index];
  });

/** The sum over a window, `null` when there is no window or any value in it is missing. */
export const sumWindow = (
  values: readonly (number | null)[],
  window: readonly number[] | null,
): number | null => {
  if (window === null) return null;
  let total = 0;
  for (const index of window) {
    const value = values[index];
    if (typeof value !== 'number' || !Number.isFinite(value)) return null;
    total += value;
  }
  return total;
};

/**
 * The fourth quarter's weighted shares as the day-weighted remainder of the fiscal year:
 * `(W_FY × dFY − Σ W_Qi × dQi) / dQ4`. TradingView's implied Q4 counts match it (AAOI 2025:
 * 70,338,361 against TradingView's 70.33 M; the plain `4 × FY − ΣQ` gives 70.59 M). `null` unless
 * all three earlier quarters are present and the four quarters cover the year to within a day.
 */
export const deriveFourthQuarterShares = (
  year: { shares: number; days: number },
  quarters: readonly { shares: number; days: number }[],
  fourthQuarterDays: number,
): number | null => {
  if (quarters.length !== 3 || fourthQuarterDays <= 0) return null;
  const coveredDays = quarters.reduce((total, quarter) => total + quarter.days, fourthQuarterDays);
  if (Math.abs(coveredDays - year.days) > 1) return null;
  const earlierShareDays = quarters.reduce(
    (total, quarter) => total + quarter.shares * quarter.days,
    0,
  );
  const shares = (year.shares * year.days - earlierShareDays) / fourthQuarterDays;
  return Number.isFinite(shares) && shares > 0 ? shares : null;
};
