/**
 * The page window of the large paged charts (Statements, Statistics, Earnings, Dividends): seven
 * periods a page from the newest, the oldest page filled from the oldest period, and the period
 * range their accessible names end with. Pure.
 */
import type { PageWindow } from '@/features/financials/components/charts/chart-types';
import type { ChartColumn } from '@/features/financials/types';

export type { PageWindow };

/** Periods per page; the plot always holds seven column slots. */
export const PERIODS_PER_PAGE = 7;

/** Pages of seven from the newest; the oldest page is filled from the oldest period. */
export const resolvePageWindow = (columnCount: number, pageFromNewest: number): PageWindow => {
  const pageCount = Math.max(1, Math.ceil(columnCount / PERIODS_PER_PAGE));
  const page = Math.min(Math.max(pageFromNewest, 0), pageCount - 1);
  const pageEnd = columnCount - page * PERIODS_PER_PAGE;
  const start = Math.max(0, pageEnd - PERIODS_PER_PAGE);
  const end = start === 0 ? Math.min(columnCount, PERIODS_PER_PAGE) : pageEnd;
  return { page, start, end, hasEarlier: start > 0, hasLater: page > 0 };
};

/** The slot of the page's first column: a history shorter than a page sits at the right end. */
export const resolveFirstSlot = (pageWindow: PageWindow): number =>
  PERIODS_PER_PAGE - (pageWindow.end - pageWindow.start);

const FISCAL_YEAR_ID = /^FY(\d{4})$/;
const QUARTER_ID = /^(\d{4})-(Q[1-4])$/;

/** "2025" for `FY2025`, "Q3 2025" for `2025-Q3`, otherwise the column's label. */
const describePeriod = (column: ChartColumn): string => {
  const fiscalYear = column.id.match(FISCAL_YEAR_ID);
  if (fiscalYear) return fiscalYear[1];
  const quarter = column.id.match(QUARTER_ID);
  return quarter ? `${quarter[2]} ${quarter[1]}` : column.label;
};

/** "2022 to 2028", "Q4 2025 to Q2 2027": the visible page's range; `null` with no columns. */
export const describePeriodRange = (columns: readonly ChartColumn[]): string | null => {
  const first = columns[0];
  const last = columns.at(-1);
  return first && last ? `${describePeriod(first)} to ${describePeriod(last)}` : null;
};
