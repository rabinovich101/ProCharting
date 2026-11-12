/**
 * The page window of the large paged charts (Statements, Statistics, Earnings, Dividends,
 * Segments): seven periods a page from the newest, the oldest page filled from the oldest period,
 * pagers only when the history holds more than a page, and the period range their accessible
 * names end with. Pure.
 */
import type { ChartColumn, PageWindow } from '../types.ts';

export type { PageWindow };

/** Periods per page: TradingView's `visibleItems`. */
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

export interface ChartWindow {
  pageWindow: PageWindow;
  /** Column slots across the plot: seven a page, or every column of a history that fits one. */
  slotCount: number;
  /** More than seven columns: the pagers frame the plot. */
  isPaged: boolean;
}

/**
 * TradingView's filmstrip rule (`hasOverflow`: more columns than its seven `visibleItems`): more
 * than seven columns page by seven from the newest between the two pagers; seven or fewer draw no
 * pagers, the plot takes their space and the columns divide it (CRWV's four years are 4 x 356.66
 * at 1916, ACHR's one year one column across the plot).
 */
export const resolveChartWindow = (columnCount: number, pageFromNewest: number): ChartWindow => {
  const isPaged = columnCount > PERIODS_PER_PAGE;
  return {
    pageWindow: resolvePageWindow(columnCount, pageFromNewest),
    slotCount: isPaged ? PERIODS_PER_PAGE : Math.max(columnCount, 1),
    isPaged,
  };
};

/**
 * The native large charts' first slot (until G5e): they keep seven slots, so a history shorter
 * than a page sits at the right end. The web charts start every page at slot 0.
 */
export const resolveFirstSlot = (pageWindow: PageWindow): number =>
  PERIODS_PER_PAGE - (pageWindow.end - pageWindow.start);

const QUARTER_ID = /^(\d{4})-(Q[1-4])$/;
const QUARTER_LABEL = /^Q[1-4] '(\d\d)$/;

/**
 * A column as its label reads, the year written out: "Q3 2025" for `2025-Q3` ("Q3 '25"), and
 * "Q2 2026" for NVDA's `2027-Q2`, whose label runs a year behind its SEC id ("Q2 '26"); any other
 * column, a year included ("2025" for NVDA's `FY2026`), its label.
 */
const describePeriod = (column: ChartColumn): string => {
  const quarter = column.id.match(QUARTER_ID);
  if (!quarter) return column.label;
  const idYear = Number(quarter[1]);
  const labelYear = column.label.match(QUARTER_LABEL)?.[1];
  const year = labelYear === undefined ? idYear : idYear - ((idYear - Number(labelYear)) % 100);
  return `${quarter[2]} ${year}`;
};

/** "2022 to 2028", "Q4 2025 to Q2 2027": the visible page's range; `null` with no columns. */
export const describePeriodRange = (columns: readonly ChartColumn[]): string | null => {
  const first = columns[0];
  const last = columns.at(-1);
  return first && last ? `${describePeriod(first)} to ${describePeriod(last)}` : null;
};
