/**
 * The Segments tab (design/DESIGN.md § Financials view, Segments tab; financials-segments.html):
 * the quote document's two revenue breakdowns, By source and By country. Each is a paged stacked
 * chart over a table of every fiscal year it holds, or one line under its title when the document
 * has none of it. The whole tab is one line when neither breakdown has data, when the quote
 * document is unavailable, or when the stored document predates the segments (revision 2).
 *
 * The breakdowns are read through `quote-document.ts` and the shared rules of `segment-series.ts`:
 * a negative value is no value (not drawn, not in the axis or tooltip, "—" in the table), a label
 * with no value ≥ 0 has no row, the stored series order is TradingView's legend order, and series n
 * takes TradingView's colour n. Pure.
 */
import { readSourceReadiness } from '@/features/financials/lib/financials-poll';
import {
  SEGMENT_REVENUE_COPY,
  TRADINGVIEW_UNAVAILABLE_COPY,
} from '@/features/financials/lib/overview/overview-copy';
import { readQuoteSegmentsState } from '@/features/financials/lib/quote-document';
import {
  readChartedSegments,
  resolveSeriesColorVar,
} from '@/features/financials/lib/segment-series';
import type {
  SegmentBlockId,
  SegmentBlockModel,
  SegmentBlockTitle,
  SegmentsTabModel,
  StatementChartSeries,
} from '@/features/financials/types';
import { formatCompactFigure } from '@/lib/financial-number-format';
import type { FinancialsReady } from '@/types/financials';

import type {
  TradingViewQuoteSegments,
  TradingViewSegmentBreakdown,
} from '../../../../../packages/scanner-core/src/financials/document.ts';

interface SegmentBlockDefinition {
  title: SegmentBlockTitle;
  breakdown: keyof TradingViewQuoteSegments;
  /** The table's accessible name. */
  tableLabel: string;
  missingMessage: string;
}

/** Tab order: By source, then By country. */
export const SEGMENT_BLOCK_IDS: readonly [SegmentBlockId, SegmentBlockId] = ['source', 'country'];

const SEGMENT_BLOCKS: Record<SegmentBlockId, SegmentBlockDefinition> = {
  source: {
    title: 'By source',
    breakdown: 'bySource',
    tableLabel: 'Revenue by source',
    missingMessage: SEGMENT_REVENUE_COPY.bySourceNotReported,
  },
  country: {
    title: 'By country',
    breakdown: 'byCountry',
    tableLabel: 'Revenue by country',
    missingMessage: SEGMENT_REVENUE_COPY.byCountryNotReported,
  },
};

/** The block titles in tab order, for the loading frame. */
export const SEGMENT_BLOCK_TITLES = SEGMENT_BLOCK_IDS.map((id) => SEGMENT_BLOCKS[id].title);

/** A segment figure: "245.12 M", "490.00 K", "0.00", "—" for no value. */
const formatSegmentFigure = (value: number | null) =>
  formatCompactFigure(value, { fixedSmallFigures: true });

/**
 * One breakdown's block: every stored fiscal year as a column (oldest → newest), the series in
 * stored order, each charted with its colour, and the table with every row charted. A breakdown
 * that is not `ok`, or whose values are all negative, is the block's line.
 */
export const buildSegmentBlock = (
  id: SegmentBlockId,
  breakdown: TradingViewSegmentBreakdown,
  currency: string,
): SegmentBlockModel => {
  const { title, tableLabel, missingMessage } = SEGMENT_BLOCKS[id];
  const charted = breakdown.status === 'ok' ? readChartedSegments(breakdown) : null;
  if (charted === null || charted.series.length === 0) {
    return { status: 'unavailable', id, title, message: missingMessage };
  }
  const columns = charted.periods.map((period) => ({ id: `FY${period}`, label: period }));
  // Index ids: TradingView's labels are not guaranteed unique.
  const series: StatementChartSeries[] = charted.series.map((entry, index) => ({
    rowId: `${id}-${index + 1}`,
    label: entry.label,
    colorVar: resolveSeriesColorVar(index + 1),
    values: entry.values,
  }));
  return {
    status: 'ready',
    id,
    title,
    columns,
    series,
    currency,
    table: {
      ariaLabel: tableLabel,
      currency,
      columns,
      rows: series.map((entry) => ({
        id: entry.rowId,
        label: entry.label,
        colorVar: entry.colorVar,
        cells: entry.values.map((value) => ({ text: formatSegmentFigure(value), tone: null })),
      })),
      unitNote: null,
    },
  };
};

export interface SegmentsTabInput {
  response: FinancialsReady;
  isPolling: boolean;
}

/**
 * The tab from the quote document's segments block (`readQuoteSegmentsState`): loading while it
 * is pending or a revision-1 document is refreshed under the poll; one line when it is
 * unavailable, not stored yet, or has no breakdown with data; otherwise both blocks.
 */
export const buildSegmentsTabModel = ({
  response,
  isPolling,
}: SegmentsTabInput): SegmentsTabModel => {
  const quoteReadiness = readSourceReadiness(response.sections.quote, isPolling);
  const state = readQuoteSegmentsState(response, quoteReadiness, isPolling);
  if (state.status === 'loading') return { kind: 'loading' };
  if (state.status === 'unavailable') {
    return {
      kind: 'unavailable',
      message:
        state.reason === 'not-stored-yet'
          ? SEGMENT_REVENUE_COPY.notStoredYet
          : TRADINGVIEW_UNAVAILABLE_COPY,
    };
  }
  const { currency, segments } = state.block;
  const blocks = SEGMENT_BLOCK_IDS.map((id) =>
    buildSegmentBlock(id, segments[SEGMENT_BLOCKS[id].breakdown], currency),
  );
  if (blocks.every((block) => block.status === 'unavailable')) {
    return { kind: 'unavailable', message: SEGMENT_REVENUE_COPY.notReported };
  }
  return { kind: 'ready', blocks: [blocks[0], blocks[1]] };
};
