/**
 * The Overview's unavailable lines (design/DESIGN.md § Financials view, States; the copies drawn
 * in financials-overview.html). A card keeps its head and shows its line 8 under it; when every
 * card of a section is unavailable for the same reason, the section shows one line instead.
 *
 * Copy is per card and reason: two cards can share a reason and still say different things
 * (Dividend history's `source-unavailable` is a document not rebuilt yet, every TradingView card's
 * is the source being down).
 */
import {
  describeSplitWindow,
  type LatestSecPeriod,
} from '@/features/financials/lib/statistics/guard-notes';
import type { OverviewCard, OverviewUnavailableReason } from '@/features/financials/types';

export const NO_STATEMENTS_COPY = 'No financial statements are available for this company.';
export const TRADINGVIEW_UNAVAILABLE_COPY =
  "TradingView data isn't available for this company right now.";

/** Copies keyed by card, then by the source the card read (SEC statements or TradingView). */
export const OVERVIEW_UNAVAILABLE_COPY = {
  revenueConversionNotReported: {
    sec: "Cost of goods sold and operating income aren't reported for this company.",
    tradingview:
      "Operating expenses and operating income aren't in this company's TradingView figures.",
  },
  financialPositionNotReported: {
    sec: "This company's balance sheet has no current/non-current split.",
    tradingview: "This company's TradingView figures have no current/non-current split.",
  },
  debtCoverageNotReported:
    "Debt and free cash flow can't be derived from this company's SEC statements.",
  dividendHistoryNotReported: "Dividends per share aren't tagged in this company's SEC statements.",
  /** A document stored before content revision 2 (not rebuilt yet), or quarters with no fiscal year. */
  dividendHistoryNotStoredYet: "Dividend history isn't available for this company yet.",
  valuationRatiosPerClass:
    "SEC statements report one share count for the company, so ratios aren't computed for this share class.",
  dividendHistoryPerClass:
    'SEC statements report dividends per share for the company, not for this share class.',
} as const;

/**
 * A split after the latest SEC filing (the split-window guard): the card's figures would mix SEC's
 * old share basis with the lake's new one, so it says when they return instead of drawing empty.
 */
export const buildSplitWindowCopy = (
  card: 'valuation-ratios' | 'dividend-history',
  factor: number,
  period: LatestSecPeriod,
): string =>
  `${describeSplitWindow(factor, period)} ${
    card === 'valuation-ratios' ? 'Ratios return' : 'Dividend history returns'
  } with the next filing.`;

/** Financial health with both cards `not-reported` (the drawn bank frame). */
export const FINANCIAL_HEALTH_NOT_REPORTED_COPY =
  "This company's balance sheet has no current/non-current split, and its debt and free cash flow can't be derived from its SEC statements.";

/**
 * Segment revenue, shared with the Segments tab: the whole section (both breakdowns without
 * data), one card each, and a stored quote document older than revision 2 after polling stops.
 * The quote document unavailable is {@link TRADINGVIEW_UNAVAILABLE_COPY}.
 */
export const SEGMENT_REVENUE_COPY = {
  notReported: "Segment revenue isn't in this company's TradingView figures.",
  bySourceNotReported: "Revenue by source isn't in this company's TradingView figures.",
  byCountryNotReported: "Revenue by country isn't in this company's TradingView figures.",
  notStoredYet: "Segment revenue isn't available for this company yet.",
} as const;

/** Key facts Founded, CEO, Website and About, in each slot and under About. */
export const PROFILE_UNAVAILABLE_COPY = {
  /** A stored quote document older than revision 2 after polling stops. */
  notStoredYet: 'Not available yet',
  /** The quote document unavailable, failed or malformed. */
  sourceUnavailable: 'Not available right now',
} as const;

export type OverviewSectionId =
  | 'key-facts'
  | 'valuation'
  | 'growth-and-profitability'
  | 'segment-revenue'
  | 'earnings'
  | 'dividends'
  | 'financial-health';

export const buildUnavailableCard = <Model>(
  reason: OverviewUnavailableReason,
  message: string,
): OverviewCard<Model> => ({ status: 'unavailable', reason, message });

/**
 * The one line a section shows in place of its cards, or `null` when any card renders, loads, or
 * says something different. Financial health with both SEC cards `not-reported` has its own
 * drawn copy, and so has Segment revenue with neither breakdown reported.
 */
export const buildSectionUnavailableMessage = (
  section: OverviewSectionId,
  cards: readonly OverviewCard<unknown>[],
): string | null => {
  const unavailable = cards.flatMap((card) => (card.status === 'unavailable' ? [card] : []));
  if (unavailable.length === 0 || unavailable.length !== cards.length) return null;
  const [first] = unavailable;
  if (
    section === 'financial-health' &&
    unavailable.every(
      (card) =>
        card.reason === 'not-reported' &&
        (card.message === OVERVIEW_UNAVAILABLE_COPY.debtCoverageNotReported ||
          card.message === OVERVIEW_UNAVAILABLE_COPY.financialPositionNotReported.sec),
    )
  ) {
    return FINANCIAL_HEALTH_NOT_REPORTED_COPY;
  }
  if (
    section === 'segment-revenue' &&
    unavailable.every((card) => card.reason === 'not-reported')
  ) {
    return SEGMENT_REVENUE_COPY.notReported;
  }
  return unavailable.every((card) => card.message === first.message) ? first.message : null;
};
