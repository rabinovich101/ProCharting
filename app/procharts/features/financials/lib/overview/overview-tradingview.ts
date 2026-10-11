/**
 * The Overview cards TradingView feeds (final-architecture §5.5): Key facts, Ownership, Capital
 * structure, Valuation summary, Earnings and Dividend summary. The Earnings cards' Annual mode and
 * their report dates come from TradingView's quote document.
 *
 * Price-dependent values are re-priced at the page's price (the settled lake close, else the
 * document's capture `close`) on TradingView's own company share basis, `market_cap_basic / close`:
 * every price on the page is then one dated price, and a multi-class issuer's market cap stays
 * company-wide (GOOGL 4.28 T, not price × class shares). When the page's price and the capture
 * price are more than a split apart, the re-priced values show —.
 */
import {
  buildUnavailableCard,
  TRADINGVIEW_UNAVAILABLE_COPY,
} from '@/features/financials/lib/overview/overview-copy';
import { readAnnualEarnings, readReportDates } from '@/features/financials/lib/quote-document';
import { formatQuarterLabel } from '@/features/financials/lib/statement-view-model';
import { parseQuarterLabel } from '@/features/financials/lib/yoy';
import type {
  CapitalStructureModel,
  DividendSummaryModel,
  DonutSegment,
  EarningsCardModel,
  EarningsPoint,
  FinancialsFigure,
  FinancialsSourceReadiness,
  KeyFact,
  KeyFactsModel,
  OverviewCard,
  OwnershipModel,
  PeriodModels,
  PriceBasis,
  ValuationSummaryModel,
} from '@/features/financials/types';
import {
  NO_VALUE,
  formatCalendarDate,
  formatCompactCount,
  formatCompactFigure,
  formatEpochDate,
  formatMultiple,
  formatPercentFigure,
  formatPerShareFigure,
} from '@/lib/financial-number-format';
import type { FinancialsReady } from '@/types/financials';

import type {
  TradingViewEstimatePoint,
  TradingViewHistoryDocument,
  TradingViewQuoteDocument,
} from '../../../../../../packages/scanner-core/src/financials/document.ts';

/**
 * Page price over capture price outside this range: a 2-for-1 (or larger) split happened between
 * TradingView's capture and the view, so its per-share figures are on another basis.
 */
export const PRICE_BASIS_RATIO_RANGE: readonly [number, number] = [0.6, 1.67];

/** Dividend frequencies the indicated yield snaps to. */
const DIVIDEND_FREQUENCIES = [1, 2, 4, 12] as const;
const DIVIDEND_FREQUENCY_TOLERANCE = 0.1;

/** Overview prices and cards are in the listing's currency: US listings, USD. */
const PRICE_CURRENCY = 'USD';

/** What every TradingView card reads besides the response. */
export interface TradingViewCardContext {
  /** `resolveOverviewPrice`. */
  price: PriceBasis | null;
  tradingview: FinancialsSourceReadiness;
  prices: FinancialsSourceReadiness;
}

const readScalar = (document: TradingViewHistoryDocument, key: string): number | null => {
  const value = document.scalars[key];
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
};

const toFigure = (
  value: number | null,
  format: (value: number | null) => string,
): FinancialsFigure => ({
  value,
  text: format(value),
});

const formatAmount = (value: number | null) =>
  formatCompactFigure(value, { fixedSmallFigures: true });

/** TradingView's company-wide share count: market cap over the capture price. */
export const readTradingViewShareBasis = (
  tradingview: TradingViewHistoryDocument,
): number | null => {
  const marketCap = readScalar(tradingview, 'market_cap_basic');
  const close = readScalar(tradingview, 'close');
  return marketCap !== null && close !== null && marketCap > 0 && close > 0
    ? marketCap / close
    : null;
};

/**
 * Payments per year: TradingView's indicated yield back-solved against the latest dividend
 * (`dividends_yield × close / 100 / dividend_amount_recent`), snapped to 1, 2, 4 or 12 within 10%.
 */
export const inferDividendFrequency = (
  scalars: Record<string, number | null>,
): 1 | 2 | 4 | 12 | null => {
  const yieldPercent = scalars.dividends_yield;
  const close = scalars.close;
  const amount = scalars.dividend_amount_recent;
  if (
    typeof yieldPercent !== 'number' ||
    typeof close !== 'number' ||
    typeof amount !== 'number' ||
    !(amount > 0) ||
    !(close > 0)
  ) {
    return null;
  }
  const raw = (yieldPercent * close) / 100 / amount;
  return (
    DIVIDEND_FREQUENCIES.find(
      (frequency) => Math.abs(raw / frequency - 1) <= DIVIDEND_FREQUENCY_TOLERANCE,
    ) ?? null
  );
};

/** The figures every price-dependent card shares, re-priced once. */
interface RepricedFigures {
  price: number | null;
  /** The page's price and the capture price are on the same share basis. */
  isBasisOk: boolean;
  marketCap: number | null;
}

const reprice = (
  document: TradingViewHistoryDocument,
  price: PriceBasis | null,
): RepricedFigures => {
  const close = readScalar(document, 'close');
  const ratio = price !== null && close !== null && close > 0 ? price.close / close : null;
  const isBasisOk =
    ratio !== null && ratio >= PRICE_BASIS_RATIO_RANGE[0] && ratio <= PRICE_BASIS_RATIO_RANGE[1];
  const shareBasis = readTradingViewShareBasis(document);
  return {
    price: isBasisOk && price ? price.close : null,
    isBasisOk,
    marketCap: isBasisOk && price && shareBasis !== null ? price.close * shareBasis : null,
  };
};

/** `price / perShare` when both are positive. */
const divideByPerShare = (price: number | null, perShare: number | null): number | null =>
  price === null || perShare === null || perShare <= 0 ? null : price / perShare;

/**
 * The card a TradingView-fed section shows: loading while TradingView (or, for price-dependent
 * cards, the lake price) is still being fetched, unavailable when TradingView is not there.
 */
const buildTradingViewCard = <Model>(
  response: FinancialsReady,
  context: TradingViewCardContext,
  needsPrice: boolean,
  build: (document: TradingViewHistoryDocument) => Model,
): OverviewCard<Model> => {
  if (context.tradingview === 'loading' || (needsPrice && context.prices === 'loading')) {
    return { status: 'loading' };
  }
  const document = context.tradingview === 'ready' ? response.tradingview : null;
  if (!document) return buildUnavailableCard('source-unavailable', TRADINGVIEW_UNAVAILABLE_COPY);
  return { status: 'ready', model: build(document) };
};

export const buildKeyFacts = (
  response: FinancialsReady,
  context: TradingViewCardContext,
): OverviewCard<KeyFactsModel> =>
  buildTradingViewCard(response, context, true, (document) => {
    const { price, marketCap } = reprice(document, context.price);
    const frequency = inferDividendFrequency(document.scalars);
    const amount = readScalar(document, 'dividend_amount_recent');
    const indicatedYield =
      frequency !== null && amount !== null && price !== null
        ? ((frequency * amount) / price) * 100
        : null;
    const priceToEarnings = divideByPerShare(
      price,
      readScalar(document, 'earnings_per_share_diluted_ttm'),
    );
    const employees = readScalar(document, 'number_of_employees');
    const facts: KeyFact[] = [
      {
        id: 'market-cap',
        label: 'Market capitalization',
        text: formatAmount(marketCap),
        unit: marketCap === null ? null : PRICE_CURRENCY,
        linkTab: null,
      },
      {
        id: 'dividend-yield-indicated',
        label: 'Dividend yield (indicated)',
        text: formatPercentFigure(indicatedYield),
        unit: null,
        linkTab: 'dividends',
      },
      {
        id: 'price-to-earnings-ttm',
        label: 'Price to earnings Ratio (TTM)',
        text: formatAmount(priceToEarnings),
        unit: null,
        linkTab: 'statistics',
      },
      {
        id: 'basic-eps-ttm',
        label: 'Basic EPS (TTM)',
        text: formatPerShareFigure(readScalar(document, 'earnings_per_share_basic_ttm')),
        unit: readScalar(document, 'earnings_per_share_basic_ttm') === null ? null : PRICE_CURRENCY,
        linkTab: 'statements',
      },
      {
        id: 'employees',
        label: 'Employees (FY)',
        text: formatCompactCount(employees),
        unit: null,
        linkTab: 'statistics',
      },
    ];
    const priceDate = context.price?.date ?? null;
    return {
      facts,
      price: context.price,
      priceDateLabel: priceDate === null ? null : formatCalendarDate(priceDate),
    };
  });

const buildSegment = (
  id: string,
  label: string,
  colorVar: string,
  value: number | null,
  total: number | null,
): DonutSegment => {
  const share =
    value === null || total === null || total <= 0 ? null : Math.round((value / total) * 1e4) / 100;
  return {
    id,
    label,
    colorVar,
    value,
    share,
    valueText: formatAmount(value),
    shareText: formatPercentFigure(share),
  };
};

export const buildOwnership = (
  response: FinancialsReady,
  context: TradingViewCardContext,
): OverviewCard<OwnershipModel> =>
  buildTradingViewCard(response, context, false, (document) => {
    const total = readScalar(document, 'total_shares_outstanding_fundamental');
    const float = readScalar(document, 'float_shares_outstanding');
    // Without both counts the card keeps its grammar with every value "—" (BRK.B has no float).
    const isComplete = total !== null && float !== null;
    const freeFloat = isComplete ? float : null;
    const closelyHeld = isComplete ? total - float : null;
    return {
      totalText: isComplete ? formatAmount(total) : NO_VALUE,
      segments: [
        buildSegment(
          'free-float',
          'Free Float shares',
          '--viz-series-12',
          freeFloat,
          isComplete ? total : null,
        ),
        buildSegment(
          'closely-held',
          'Closely held shares',
          '--viz-series-6',
          closelyHeld,
          isComplete ? total : null,
        ),
      ],
    };
  });

export const buildCapitalStructure = (
  response: FinancialsReady,
  context: TradingViewCardContext,
): OverviewCard<CapitalStructureModel> =>
  buildTradingViewCard(response, context, true, (document) => {
    const { marketCap } = reprice(document, context.price);
    const forEnterpriseValue = readScalar(document, 'sum_for_enterprise_value');
    return {
      currency: PRICE_CURRENCY,
      marketCap: toFigure(marketCap, formatAmount),
      debt: toFigure(readScalar(document, 'total_debt_fq'), formatAmount),
      cash: toFigure(readScalar(document, 'cash_n_short_term_invest_fq'), formatAmount),
      // TradingView's exact EV: debt, minority interest and preferred less cash and short-term
      // investments, on top of the market cap.
      enterpriseValue: toFigure(
        marketCap === null || forEnterpriseValue === null ? null : marketCap + forEnterpriseValue,
        formatAmount,
      ),
    };
  });

export const buildValuationSummary = (
  response: FinancialsReady,
  context: TradingViewCardContext,
): OverviewCard<ValuationSummaryModel> =>
  buildTradingViewCard(response, context, true, (document) => {
    const { price, marketCap } = reprice(document, context.price);
    const revenue = readScalar(document, 'total_revenue_ttm');
    const netIncome = readScalar(document, 'net_income_ttm');
    const shareOf = (value: number | null) =>
      value === null || marketCap === null || marketCap <= 0 ? null : (value / marketCap) * 100;
    return {
      currency: PRICE_CURRENCY,
      marketCap: toFigure(marketCap, formatAmount),
      revenueTtm: toFigure(revenue, formatAmount),
      netIncomeTtm: toFigure(netIncome, formatAmount),
      revenueShare: shareOf(revenue),
      netIncomeShare: shareOf(netIncome),
      priceToEarnings: toFigure(
        divideByPerShare(price, readScalar(document, 'earnings_per_share_diluted_ttm')),
        formatMultiple,
      ),
      priceToSales: toFigure(
        divideByPerShare(price, readScalar(document, 'revenue_per_share_ttm')),
        formatMultiple,
      ),
    };
  });

/** "Q3 '26" from TradingView's `2026-Q3`. */
const formatEstimateLabel = (period: string): string => {
  const key = parseQuarterLabel(period);
  return key ? formatQuarterLabel(key) : period;
};

const buildEarningsPoint = (
  point: TradingViewEstimatePoint,
  dateMs: number | null,
  formatValue: (value: number | null) => string,
): EarningsPoint => {
  const { actual, estimate, reported } = point;
  const hasSurprise = reported && actual !== null && estimate !== null;
  const surprise = hasSurprise ? actual - estimate : null;
  const surprisePercent =
    hasSurprise && estimate !== 0 ? ((actual - estimate) / Math.abs(estimate)) * 100 : null;
  return {
    period: point.period,
    label: formatEstimateLabel(point.period),
    actual: reported ? actual : null,
    estimate,
    isReported: reported,
    dateText: dateMs === null ? null : formatEpochDate(dateMs),
    actualText: reported && actual !== null ? formatValue(actual) : null,
    estimateText: estimate === null ? null : formatValue(estimate),
    surprise: surprise === null ? null : toFigure(surprise, formatValue),
    surprisePercent:
      surprisePercent === null ? null : toFigure(surprisePercent, formatPercentFigure),
    isBeat: hasSurprise ? actual >= estimate : null,
  };
};

/** One mode of an Earnings card: its series and when each period was or will be reported. */
interface EarningsCardSource {
  series: readonly TradingViewEstimatePoint[];
  /** TradingView label → report date (`readReportDates`). */
  reportDates: ReadonlyMap<string, number>;
  /** The newest reported period's date when `reportDates` has none for it. */
  latestReleaseDate: number | null;
  /** The upcoming period's date. */
  nextReleaseDate: number | null;
}

/** The last four reported periods and the first unreported one after them. */
const buildEarningsCard = (
  document: TradingViewHistoryDocument,
  metric: 'revenue' | 'eps',
  { series, reportDates, latestReleaseDate, nextReleaseDate }: EarningsCardSource,
): EarningsCardModel => {
  const lastReported = series.findLastIndex((point) => point.reported);
  const reported = series
    .slice(0, lastReported + 1)
    .filter((point) => point.reported)
    .slice(-4);
  const upcoming = series.slice(lastReported + 1).find((point) => !point.reported);
  const formatValue = metric === 'revenue' ? formatAmount : formatPerShareFigure;
  const points = reported.map((point, index) =>
    buildEarningsPoint(
      point,
      reportDates.get(point.period) ?? (index === reported.length - 1 ? latestReleaseDate : null),
      formatValue,
    ),
  );
  if (upcoming) points.push(buildEarningsPoint(upcoming, nextReleaseDate, formatValue));
  return {
    metric,
    currency: document.currency ?? PRICE_CURRENCY,
    points,
    // The EPS card's meta, the same in both modes.
    nextReleaseText:
      metric === 'eps' && document.earningsReleaseNextDate !== null
        ? `Next: ${formatEpochDate(document.earningsReleaseNextDate)}`
        : null,
  };
};

/**
 * Quarterly, from the scan document. With the quote document every reported quarter has its
 * report date; without it only the latest reported quarter and the upcoming one have a date.
 */
const buildQuarterlyEarningsCard = (
  document: TradingViewHistoryDocument,
  metric: 'revenue' | 'eps',
  quote: TradingViewQuoteDocument | null,
): EarningsCardModel =>
  buildEarningsCard(document, metric, {
    series: metric === 'revenue' ? document.revenues : document.earnings,
    reportDates: readReportDates(quote, 'quarterly'),
    latestReleaseDate: document.earningsReleaseDate,
    nextReleaseDate: document.earningsReleaseNextDate,
  });

/**
 * Annual, from the quote document: fiscal years labelled as TradingView labels them, dated by
 * their report dates and the next year's expected release. `null` (the mode disabled) without the
 * document, without a reported year, or when the quote reports in another currency than the scan
 * document the card's unit comes from.
 */
const buildAnnualEarningsCard = (
  document: TradingViewHistoryDocument,
  metric: 'revenue' | 'eps',
  quote: TradingViewQuoteDocument | null,
): EarningsCardModel | null => {
  if (quote === null || quote.currency !== document.currency) return null;
  const series = readAnnualEarnings(quote, metric);
  if (!series.some((point) => point.reported)) return null;
  return buildEarningsCard(document, metric, {
    series,
    reportDates: readReportDates(quote, 'annual'),
    latestReleaseDate: null,
    nextReleaseDate: quote.nextReport.annualReleasedAt,
  });
};

/**
 * The Revenue and Earnings cards. `quote` is `readQuoteDocument`'s answer: while it is `null`
 * (pending, unavailable or absent) Annual is disabled and Quarterly is dated as the scan document
 * alone allows.
 */
export const buildEarningsCards = (
  response: FinancialsReady,
  context: TradingViewCardContext,
  quote: TradingViewQuoteDocument | null,
): Record<'revenue' | 'eps', OverviewCard<PeriodModels<EarningsCardModel>>> => {
  const buildCard = (metric: 'revenue' | 'eps') =>
    buildTradingViewCard(response, context, false, (document) => ({
      annual: buildAnnualEarningsCard(document, metric, quote),
      quarterly: buildQuarterlyEarningsCard(document, metric, quote),
    }));
  return { revenue: buildCard('revenue'), eps: buildCard('eps') };
};

/**
 * A company that never paid and has not announced a dividend: no recent or upcoming amount and
 * every annual dividend per share 0 or missing (TradingView's history covers about 20 years).
 */
export const isDividendNonPayer = (document: TradingViewHistoryDocument): boolean =>
  readScalar(document, 'dividend_amount_recent') === null &&
  readScalar(document, 'dividend_amount_upcoming') === null &&
  (document.annual['dividends-per-share'] ?? []).every((value) => value === null || value === 0);

/**
 * The non-payer sentence of the Dividends tab and the Overview quiet card. It is bounded by
 * TradingView's annual history, so it claims nothing outside it: from the first fiscal year with a
 * dividend per share (0 included) to the newest fiscal year. Without one, no window is named.
 */
export const describeDividendNonPayer = (
  displaySymbol: string,
  document: TradingViewHistoryDocument,
): string => {
  const dividends = document.annual['dividends-per-share'] ?? [];
  const firstIndex = dividends.findIndex((value) => value !== null);
  const first = firstIndex < 0 ? undefined : document.annualPeriods[firstIndex];
  const last = document.annualPeriods.at(-1);
  if (first === undefined || last === undefined) {
    return `${displaySymbol} has not announced a dividend.`;
  }
  return (
    `${displaySymbol} paid no dividends in fiscal years ${first} to ${last} ` +
    'and has not announced one.'
  );
};

export const buildDividendSummary = (
  document: TradingViewHistoryDocument,
): DividendSummaryModel => {
  const payout = readScalar(document, 'dividend_payout_ratio_ttm');
  const readDate = (key: string) => {
    const value = readScalar(document, key);
    return value === null ? NO_VALUE : formatEpochDate(value);
  };
  return {
    payoutShare: payout,
    payoutText: formatPercentFigure(payout),
    retainedText: formatPercentFigure(payout === null ? null : 100 - payout),
    yieldTtmText: formatPercentFigure(readScalar(document, 'dividends_yield_current')),
    lastPaymentText: formatPerShareFigure(readScalar(document, 'dividend_amount_recent')),
    lastExDateText: readDate('dividend_ex_date_recent'),
    lastPaymentDateText: readDate('dividend_payment_date_recent'),
  };
};
