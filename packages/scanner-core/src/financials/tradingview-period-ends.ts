/**
 * Period-end dates for a TradingView history document, which stores fiscal labels (`2025`,
 * `2026-Q2`) and no period ends. The scanner asks the lake for the closes at these dates when a
 * company has no SEC statements, and the app's ratio tabs look those closes up by the same dates.
 * Pure: `services/scanner` and `app/procharts` both import this file by relative path.
 */
import type { TradingViewHistoryDocument } from './document.ts';

const QUARTER_LABEL = /^(\d{4})-Q([1-4])$/;

interface CalendarDate {
  year: number;
  /** 0-based, as `Date.getUTCMonth`. */
  month: number;
  day: number;
}

/** TradingView's `fiscal_period_end_*` scalars are UTC midnights in epoch milliseconds. */
const readAnchorDate = (epochMs: number | null | undefined): CalendarDate | null => {
  if (typeof epochMs !== 'number' || !Number.isFinite(epochMs) || epochMs <= 0) return null;
  const date = new Date(epochMs);
  return { year: date.getUTCFullYear(), month: date.getUTCMonth(), day: date.getUTCDate() };
};

const countDaysInMonth = (year: number, month: number): number =>
  new Date(Date.UTC(year, month + 1, 0)).getUTCDate();

const formatIsoDate = ({ year, month, day }: CalendarDate): string =>
  `${String(year).padStart(4, '0')}-${String(month + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;

/**
 * The anchor moved back `months` whole months: a month-end anchor stays on month ends (Feb 28 after
 * a May 31 year end's quarter), any other day is clamped to the target month's length.
 */
const shiftMonthsBack = (anchor: CalendarDate, months: number): string | null => {
  if (!Number.isInteger(months) || months < 0) return null;
  const monthIndex = anchor.year * 12 + anchor.month - months;
  const year = Math.floor(monthIndex / 12);
  const month = monthIndex - year * 12;
  const lastDay = countDaysInMonth(year, month);
  const isMonthEnd = anchor.day === countDaysInMonth(anchor.year, anchor.month);
  return formatIsoDate({ year, month, day: isMonthEnd ? lastDay : Math.min(anchor.day, lastDay) });
};

/** `2026-Q2` as year * 4 + (quarter - 1), `null` for any other shape. */
const toQuarterOrdinal = (label: string): number | null => {
  const match = label.match(QUARTER_LABEL);
  return match ? Number(match[1]) * 4 + Number(match[2]) - 1 : null;
};

/**
 * Period-end dates for a TradingView history document, aligned to `annualPeriods` and
 * `quarterlyPeriods`. Anchored on `scalars.fiscal_period_end_fy` / `fiscal_period_end_fq` (epoch
 * ms) and the newest label of each list; older periods step back whole years / three months,
 * keeping month-end alignment when the anchor is a month end and clamping the day otherwise.
 * `null` where the anchor scalar is missing or a label cannot be placed.
 *
 * The quarterly labels run without gaps (the normalizer guarantees it), so the newest quarterly
 * label is the quarter ending `fiscal_period_end_fq`. TradingView normalises 52/53-week year ends
 * to the month end (AAPL's 2025-09-27 year end is stored as 2025-09-30), so such filers come out
 * at month ends: a known limit of the TradingView path.
 */
export const listTradingViewPeriodEnds = (
  document: TradingViewHistoryDocument,
): { annual: (string | null)[]; quarterly: (string | null)[] } => {
  const yearAnchor = readAnchorDate(document.scalars.fiscal_period_end_fy);
  const newestYear = document.annualPeriods.at(-1);
  const annual = document.annualPeriods.map((year) =>
    yearAnchor === null || newestYear === undefined || !Number.isInteger(year)
      ? null
      : shiftMonthsBack(yearAnchor, (newestYear - year) * 12),
  );

  const quarterAnchor = readAnchorDate(document.scalars.fiscal_period_end_fq);
  const newestLabel = document.quarterlyPeriods.at(-1);
  const newestOrdinal = newestLabel === undefined ? null : toQuarterOrdinal(newestLabel);
  const quarterly = document.quarterlyPeriods.map((label) => {
    const ordinal = toQuarterOrdinal(label);
    return quarterAnchor === null || newestOrdinal === null || ordinal === null
      ? null
      : shiftMonthsBack(quarterAnchor, (newestOrdinal - ordinal) * 3);
  });

  return { annual, quarterly };
};
