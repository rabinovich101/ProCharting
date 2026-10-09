/**
 * Year-over-year change for the statement table's YoY line (design/DESIGN.md § Financials view,
 * Statement table). A period is compared with the same fiscal period one fiscal year earlier, found
 * by its (fiscal year, fiscal period) key, never by column position: filers skip quarters and years.
 */
import type { YoyTone } from '@/features/financials/types';
import { formatSignedPercent, NO_VALUE } from '@/lib/financial-number-format';

export interface YoyFigure {
  text: string;
  tone: YoyTone;
}

/** A column's place in the filer's fiscal calendar: `FY` for a year, `Q1`…`Q4` for a quarter. */
export interface FiscalPeriodKey {
  fiscalYear: number;
  fiscalPeriod: string;
}

const FLAT_NO_VALUE: YoyFigure = { text: NO_VALUE, tone: 'flat' };

const QUARTER_LABEL = /^(\d{4})-(Q[1-4])$/;

/** TradingView's `2025-Q3` quarter label as a fiscal key, `null` for any other shape. */
export const parseQuarterLabel = (label: string): FiscalPeriodKey | null => {
  const match = label.match(QUARTER_LABEL);
  return match ? { fiscalYear: Number(match[1]), fiscalPeriod: match[2] } : null;
};

const toLookupKey = ({ fiscalYear, fiscalPeriod }: FiscalPeriodKey) =>
  `${fiscalYear}|${fiscalPeriod}`;

/**
 * For each period, the index of the same fiscal period a year earlier, or `null` when the columns
 * do not hold it (the oldest column, or a gap in the filings).
 */
export const findPriorYearIndexes = (
  periods: readonly (FiscalPeriodKey | null)[],
): (number | null)[] => {
  const indexByKey = new Map<string, number>();
  periods.forEach((period, index) => {
    if (period) indexByKey.set(toLookupKey(period), index);
  });
  return periods.map((period) => {
    if (!period) return null;
    const prior = indexByKey.get(
      toLookupKey({ fiscalYear: period.fiscalYear - 1, fiscalPeriod: period.fiscalPeriod }),
    );
    return prior ?? null;
  });
};

/**
 * The YoY line under a value, as TradingView prints it:
 * - "—" in ink when either value is missing or the prior value is 0 (no base to grow from);
 * - "—" in ink from a negative base to a positive value (a loss turning into a profit has no
 *   meaningful percentage; TradingView, AAOI cash flow 2016);
 * - "0.00%" unsigned in ink when the change rounds to zero;
 * - otherwise the signed change against the prior value's magnitude, coloured by direction.
 *   Positive to negative is computed (84.53 to −9.78 is −111.57%).
 */
export const computeYoy = (
  current: number | null | undefined,
  previous: number | null | undefined,
): YoyFigure => {
  if (typeof current !== 'number' || !Number.isFinite(current)) return FLAT_NO_VALUE;
  if (typeof previous !== 'number' || !Number.isFinite(previous) || previous === 0) {
    return FLAT_NO_VALUE;
  }
  if (previous < 0 && current > 0) return FLAT_NO_VALUE;
  const change = ((current - previous) / Math.abs(previous)) * 100;
  const text = formatSignedPercent(change);
  if (text === '0.00%') return { text, tone: 'flat' };
  return { text, tone: change > 0 ? 'up' : 'down' };
};
