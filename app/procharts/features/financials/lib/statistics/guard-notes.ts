/**
 * The words a guard puts on screen (design/DESIGN.md § Financials view, Guard notes and the price
 * date; financials-statistics.html, guard notes). Statistics shows them as note rows, and the
 * Overview's Valuation ratios and Dividend history say the split in their unavailable line.
 */
import { formatQuarterLabel } from '@/features/financials/lib/statement-view-model';
import type { StatisticsInputs } from '@/features/financials/lib/statistics/statistics-inputs';

/** The SEC period the Current column is computed from: its latest quarter, else its latest year. */
export interface LatestSecPeriod {
  /** "Q1 '26" or "2025", as the period columns label them. */
  label: string;
  noun: 'quarter' | 'fiscal year';
}

export const readLatestSecPeriod = (inputs: StatisticsInputs): LatestSecPeriod | null => {
  const quarter = inputs.periods.quarterly.at(-1);
  if (quarter) return { label: formatQuarterLabel(quarter), noun: 'quarter' };
  const year = inputs.periods.annual.at(-1);
  return year ? { label: String(year.fiscalYear), noun: 'fiscal year' } : null;
};

/**
 * A factor of `SPLIT_FACTORS` as a split ratio: 2 → "2-for-1", 3/2 → "3-for-2", 1/10 → "1-for-10".
 * Rounded, so a reverse factor's float (1 / (1/3) = 3.0000000000000004) prints whole.
 */
export const formatSplitFactor = (factor: number): string => {
  if (factor < 1) return `1-for-${Math.round(1 / factor)}`;
  const whole = Math.round(factor);
  return Math.abs(factor - whole) < 1e-9 ? `${whole}-for-1` : `${Math.round(factor * 2)}-for-2`;
};

/** "Current uses Q1 '26, the latest quarter in SEC filings." */
export const buildSecLagNote = (period: LatestSecPeriod): string =>
  `Current uses ${period.label}, the latest ${period.noun} in SEC filings.`;

/** "SEC filings through Q2 '26 predate a 2-for-1 split." The guard knows no split date. */
export const describeSplitWindow = (factor: number, period: LatestSecPeriod): string =>
  `SEC filings through ${period.label} predate a ${formatSplitFactor(factor)} split.`;

/** The Statistics note: every cell that uses a share count is — in every column. */
export const buildSplitWindowNote = (factor: number, period: LatestSecPeriod): string =>
  `${describeSplitWindow(factor, period)} Share-based figures show — until the next filing.`;
