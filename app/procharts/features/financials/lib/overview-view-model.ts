/**
 * The Overview tab's cards, built from one `FinancialsReady` answer (design/DESIGN.md § Financials
 * view: Row sources, States; final-architecture §5.4–5.7, addendum A1). Pure: the component
 * memoizes it per response and minute.
 *
 * Each card reads one source and reports its own state: `loading` while that source is still
 * being fetched and the hook polls (the section then shows its skeleton), `unavailable` with the
 * card's line, or `ready`. TradingView feeds Key facts, Ownership, Capital structure, Valuation
 * summary, Earnings and Dividend summary; statements feed the rest. The quote document feeds the
 * profile (Founded, CEO, Website, About) and the Segment revenue cards, and adds the Earnings
 * cards' Annual mode and report dates; the profile is its own field, so Key facts never waits
 * for the quote document.
 */
import { readSourceReadiness } from '@/features/financials/lib/financials-poll';
import {
  buildUnavailableCard,
  TRADINGVIEW_UNAVAILABLE_COPY,
} from '@/features/financials/lib/overview/overview-copy';
import {
  buildDebtCoverageCard,
  buildDividendHistoryCard,
  buildFinancialPositionCard,
  buildPerformanceCard,
  buildRevenueConversionCard,
  buildValuationRatiosCard,
  type StatementCardContext,
} from '@/features/financials/lib/overview/overview-sec';
import {
  buildCapitalStructure,
  buildDividendSummary,
  buildEarningsCards,
  buildKeyFacts,
  buildOwnership,
  buildValuationSummary,
  describeDividendNonPayer,
  isDividendNonPayer,
  type TradingViewCardContext,
} from '@/features/financials/lib/overview/overview-tradingview';
import { buildCompanyProfileCard } from '@/features/financials/lib/overview/overview-profile';
import { buildSegmentRevenueCard } from '@/features/financials/lib/overview/overview-segments';
import {
  readQuoteDocument,
  readQuoteProfileState,
  readQuoteSegmentsState,
} from '@/features/financials/lib/quote-document';
import { resolveOverviewPrice } from '@/features/financials/lib/statistics/price-closes';
import {
  computeAnswerStatistics,
  readRatioSourceReadiness,
} from '@/features/financials/lib/statistics-view-model';
import type {
  DividendsSectionModel,
  OverviewCard,
  OverviewModel,
  OverviewViewModelInput,
} from '@/features/financials/types';
import type { FinancialsReady } from '@/types/financials';

/**
 * The Dividends section: TradingView decides payer or non-payer. A payer shows TradingView's
 * summary beside the statements-built history.
 */
const buildDividendsSection = (
  response: FinancialsReady,
  tradingViewContext: TradingViewCardContext,
  statementContext: StatementCardContext,
  displaySymbol: string,
): OverviewCard<DividendsSectionModel> => {
  if (tradingViewContext.tradingview === 'loading') return { status: 'loading' };
  const document = tradingViewContext.tradingview === 'ready' ? response.tradingview : null;
  if (!document) return buildUnavailableCard('source-unavailable', TRADINGVIEW_UNAVAILABLE_COPY);
  if (isDividendNonPayer(document)) {
    return {
      status: 'ready',
      model: { kind: 'non-payer', message: describeDividendNonPayer(displaySymbol, document) },
    };
  }
  return {
    status: 'ready',
    model: {
      kind: 'payer',
      summary: { status: 'ready', model: buildDividendSummary(document) },
      history: buildDividendHistoryCard(response, statementContext),
    },
  };
};

export const buildOverviewModel = ({
  response,
  isPolling,
  displaySymbol,
  nowMs,
}: OverviewViewModelInput): OverviewModel => {
  const readiness = readRatioSourceReadiness(response, isPolling);
  const priced = readiness.prices === 'ready' ? response : { ...response, prices: null };
  const tradingViewContext: TradingViewCardContext = {
    price: resolveOverviewPrice(priced, nowMs),
    tradingview: readiness.tradingview,
    prices: readiness.prices,
  };
  const statementContext: StatementCardContext = {
    readiness,
    statistics: computeAnswerStatistics(response, readiness, nowMs),
    isPolling,
  };
  const quoteReadiness = readSourceReadiness(response.sections.quote, isPolling);
  const quote = readQuoteDocument(response, quoteReadiness);
  const earnings = buildEarningsCards(response, tradingViewContext, quote);
  const segments = readQuoteSegmentsState(response, quoteReadiness, isPolling);
  return {
    keyFacts: buildKeyFacts(response, tradingViewContext),
    profile: buildCompanyProfileCard(readQuoteProfileState(response, quoteReadiness, isPolling)),
    ownership: buildOwnership(response, tradingViewContext),
    capitalStructure: buildCapitalStructure(response, tradingViewContext),
    valuationSummary: buildValuationSummary(response, tradingViewContext),
    valuationRatios: buildValuationRatiosCard(response, statementContext),
    performance: buildPerformanceCard(response, statementContext),
    revenueConversion: buildRevenueConversionCard(response, statementContext),
    segmentsBySource: buildSegmentRevenueCard(segments, 'bySource'),
    segmentsByCountry: buildSegmentRevenueCard(segments, 'byCountry'),
    earningsRevenue: earnings.revenue,
    earningsEps: earnings.eps,
    dividends: buildDividendsSection(response, tradingViewContext, statementContext, displaySymbol),
    debtCoverage: buildDebtCoverageCard(response, statementContext),
    financialPosition: buildFinancialPositionCard(response, statementContext),
  };
};
