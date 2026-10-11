/**
 * Readers of the two Phase 4 documents the route passes through unchecked: `response.quote`
 * (TradingView's quote websocket) and `response.yahooDividends` (Yahoo's payout events). The
 * Earnings, Dividends, Overview and Statistics view models read them only through here.
 *
 * A document is used only when its section reads `ready` and every part a view reads has the shape
 * of `packages/scanner-core/src/financials/document.ts`. Anything else reads as `null`, which the
 * views treat as unavailable, so a malformed document can never throw in a render. Keys this app
 * does not know are ignored: content revisions only add fields. Pure.
 */
import type { FinancialsSourceReadiness } from '@/features/financials/types';
import type { FinancialsReady } from '@/types/financials';

import {
  FINANCIALS_SCHEMA_VERSION,
  type TradingViewEstimatePoint,
  type TradingViewForwardRatio,
  type TradingViewNtmEstimate,
  type TradingViewPayout,
  type TradingViewQuoteDocument,
  type TradingViewQuoteGroup,
  type YahooDividendsDocument,
} from '../../../../../packages/scanner-core/src/financials/document.ts';

const QUOTE_GROUPS: readonly TradingViewQuoteGroup[] = [
  'earnings',
  'reportDates',
  'forward',
  'dividends',
];
const GROUP_STATUSES: ReadonlySet<unknown> = new Set(['ok', 'none', 'absent']);
const FORWARD_RATIOS: readonly TradingViewForwardRatio[] = [
  'price-to-sales',
  'price-to-earnings',
  'price-to-book',
  'enterprise-value-to-ebitda',
  'enterprise-value-to-ebit',
  'enterprise-value-to-revenue',
];
const NTM_ESTIMATES: readonly TradingViewNtmEstimate[] = [
  'revenue',
  'eps',
  'ebitda',
  'ebit',
  'book-value-per-share',
];

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const isFiniteNumber = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value);

const isNumberOrNull = (value: unknown): boolean => value === null || isFiniteNumber(value);

const isStringOrNull = (value: unknown): boolean => value === null || typeof value === 'string';

const isArrayOf = (value: unknown, isItem: (item: unknown) => boolean): value is unknown[] =>
  Array.isArray(value) && value.every(isItem);

const isEstimatePoint = (value: unknown): boolean =>
  isRecord(value) &&
  typeof value.period === 'string' &&
  isNumberOrNull(value.actual) &&
  isNumberOrNull(value.estimate) &&
  typeof value.reported === 'boolean';

const isReportDate = (value: unknown): boolean =>
  isRecord(value) && typeof value.period === 'string' && isFiniteNumber(value.releasedAt);

const isPayout = (value: unknown): boolean =>
  isRecord(value) &&
  typeof value.exDate === 'string' &&
  isStringOrNull(value.recordDate) &&
  isStringOrNull(value.paymentDate) &&
  isFiniteNumber(value.amount) &&
  isStringOrNull(value.frequency);

const isString = (value: unknown): boolean => typeof value === 'string';

/** Every ratio present is aligned to its labels; an absent ratio is unpublished. */
const isRatioSet = (value: unknown, length: number): boolean =>
  isRecord(value) &&
  FORWARD_RATIOS.every((ratio) => {
    const series = value[ratio];
    return series === undefined || (isArrayOf(series, isNumberOrNull) && series.length === length);
  });

const isForward = (value: unknown): boolean => {
  if (!isRecord(value)) return false;
  const { annualPeriods, quarterlyPeriods, ntm } = value;
  return (
    isArrayOf(annualPeriods, isString) &&
    isArrayOf(quarterlyPeriods, isString) &&
    isRatioSet(value.annual, annualPeriods.length) &&
    isRatioSet(value.quarterly, quarterlyPeriods.length) &&
    isRecord(ntm) &&
    NTM_ESTIMATES.every((estimate) => isNumberOrNull(ntm[estimate]))
  );
};

const isQuoteDocument = (value: unknown): value is TradingViewQuoteDocument => {
  if (
    !isRecord(value) ||
    value.source !== 'tradingview-quote' ||
    value.schemaVersion !== FINANCIALS_SCHEMA_VERSION
  ) {
    return false;
  }
  const { groups, reportDates, nextReport } = value;
  return (
    typeof value.ticker === 'string' &&
    isStringOrNull(value.currency) &&
    isRecord(groups) &&
    QUOTE_GROUPS.every((group) => GROUP_STATUSES.has(groups[group])) &&
    isArrayOf(value.annualEarnings, isEstimatePoint) &&
    isArrayOf(value.annualRevenues, isEstimatePoint) &&
    isRecord(reportDates) &&
    isArrayOf(reportDates.quarterly, isReportDate) &&
    isArrayOf(reportDates.annual, isReportDate) &&
    isRecord(nextReport) &&
    isNumberOrNull(nextReport.releasedAt) &&
    isNumberOrNull(nextReport.publicationType) &&
    isNumberOrNull(nextReport.annualReleasedAt) &&
    isForward(value.forward) &&
    isArrayOf(value.dividends, isPayout)
  );
};

const isYahooPayout = (value: unknown): boolean =>
  isRecord(value) && typeof value.exDate === 'string' && isFiniteNumber(value.amount);

const isYahooDividendsDocument = (value: unknown): value is YahooDividendsDocument =>
  isRecord(value) &&
  value.source === 'yahoo-dividends' &&
  value.schemaVersion === FINANCIALS_SCHEMA_VERSION &&
  typeof value.yahooSymbol === 'string' &&
  isStringOrNull(value.currency) &&
  isArrayOf(value.payouts, isYahooPayout);

/**
 * The quote document when `readiness` is `ready` (`readSourceReadiness(sections.quote, …)`) and
 * the document has the shape every reader below relies on; otherwise `null`.
 */
export const readQuoteDocument = (
  response: FinancialsReady,
  readiness: FinancialsSourceReadiness,
): TradingViewQuoteDocument | null =>
  readiness === 'ready' && isQuoteDocument(response.quote) ? response.quote : null;

/** Yahoo's payout document, under the same rules (`sections.yahooDividends`). */
export const readYahooDividendsDocument = (
  response: FinancialsReady,
  readiness: FinancialsSourceReadiness,
): YahooDividendsDocument | null =>
  readiness === 'ready' && isYahooDividendsDocument(response.yahooDividends)
    ? response.yahooDividends
    : null;

/**
 * Annual adjusted EPS (`eps`) or revenue, reported years then forecasts, oldest → newest; `[]`
 * without a document. Labels are TradingView's fiscal years ("2025").
 */
export const readAnnualEarnings = (
  quote: TradingViewQuoteDocument | null,
  metric: 'eps' | 'revenue',
): TradingViewEstimatePoint[] =>
  quote === null ? [] : metric === 'eps' ? quote.annualEarnings : quote.annualRevenues;

/**
 * When each period's results were published: TradingView label ("2026-Q2", "2025") → epoch ms.
 * Join by label, never by index. Empty without a document; at most 8 periods each.
 */
export const readReportDates = (
  quote: TradingViewQuoteDocument | null,
  cadence: 'quarterly' | 'annual',
): ReadonlyMap<string, number> =>
  new Map(
    (quote === null ? [] : quote.reportDates[cadence]).map((date): [string, number] => [
      date.period,
      date.releasedAt,
    ]),
  );

/**
 * The quote's payout rows, oldest → newest, declared future rows included. `null` when it has
 * none to show: no document, `groups.dividends` other than `ok`, or no rows.
 */
export const readQuotePayouts = (
  quote: TradingViewQuoteDocument | null,
): TradingViewPayout[] | null =>
  quote !== null && quote.groups.dividends === 'ok' && quote.dividends.length > 0
    ? quote.dividends
    : null;

/**
 * TradingView's forward ratios: per-label Annual and Quarterly arrays and the NTM estimates that
 * re-price Current. `null` without a document.
 */
export const readForwardRatios = (
  quote: TradingViewQuoteDocument | null,
): TradingViewQuoteDocument['forward'] | null => (quote === null ? null : quote.forward);
