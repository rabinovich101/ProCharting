/**
 * Readers of the two Phase 4 documents the route passes through unchecked: `response.quote`
 * (TradingView's quote websocket) and `response.yahooDividends` (Yahoo's payout events). The
 * Earnings, Dividends, Overview, Statistics and Segments view models read them only through here.
 *
 * A document is used only when its section reads `ready` and every part a view reads has the shape
 * of `packages/scanner-core/src/financials/document.ts`. Anything else reads as `null`, which the
 * views treat as unavailable, so a malformed document can never throw in a render. Keys this app
 * does not know are ignored: content revisions only add fields. The revision-2 `profile` and
 * `segments` blocks and the revision-3 `layout`, `capitalStructure`, `history` and
 * `nextReport.annualExactReleasedAt` are checked only by their own state readers, never by
 * `isQuoteDocument`, so an older document keeps serving every earlier view and a malformed block
 * fails alone. Pure.
 */
import type { FinancialsSourceReadiness } from '../types.ts';
import type { FinancialsReady } from '../../../types/financials.ts';

import {
  FINANCIALS_SCHEMA_VERSION,
  TRADINGVIEW_VIEW_MODES,
  type TradingViewEstimatePoint,
  type TradingViewForwardRatio,
  type TradingViewNtmEstimate,
  type TradingViewPayout,
  type TradingViewQuoteDocument,
  type TradingViewQuoteGroup,
  type TradingViewQuoteHistory,
  type TradingViewQuoteLayout,
  type TradingViewQuoteProfile,
  type TradingViewQuoteSegments,
  type TradingViewSegmentBreakdown,
  type YahooDividendsDocument,
} from '../../../../../packages/scanner-core/src/financials/document.ts';
import {
  TRADINGVIEW_QUOTE_CAPITAL_STRUCTURE_FIELDS,
  TRADINGVIEW_QUOTE_HISTORY_FIELDS,
  type TradingViewCapitalStructureField,
} from '../../../../../packages/scanner-core/src/financials/tradingview-quote-fields.ts';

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

// ---------------------------------------------------------------------------------------------
// Content revision 2: the profile and segments blocks
// ---------------------------------------------------------------------------------------------

/**
 * How one revision-2 or revision-3 block reads for rendering:
 * - `loading`: the quote section is pending while the hook polls, or a document below the
 *   block's revision is being refreshed (`refreshing`) while the hook polls;
 * - `unavailable` `not-stored-yet`: a document below the block's revision that is not being
 *   refreshed, or whose poll window ended;
 * - `unavailable` `source-unavailable`: no quote document (unavailable, failed, absent, an older
 *   scanner, malformed), a malformed block, or segments without a currency;
 * - `ready`: the block, shape-checked.
 */
export type QuoteBlockState<Block> =
  | { status: 'loading' }
  | { status: 'unavailable'; reason: 'source-unavailable' | 'not-stored-yet' }
  | { status: 'ready'; block: Block };

/** The segments block with the currency its values are in. */
export interface QuoteSegmentsBlock {
  currency: string;
  segments: TradingViewQuoteSegments;
}

const LOADING_BLOCK = { status: 'loading' } as const;
const SOURCE_UNAVAILABLE_BLOCK = { status: 'unavailable', reason: 'source-unavailable' } as const;
const NOT_STORED_YET_BLOCK = { status: 'unavailable', reason: 'not-stored-yet' } as const;

/** An http(s) URL with no username or password, as the scanner stores `website`; else `null`. */
const parseWebsite = (href: string): URL | null => {
  try {
    const url = new URL(href);
    const isWeb = url.protocol === 'http:' || url.protocol === 'https:';
    return isWeb && url.username === '' && url.password === '' ? url : null;
  } catch {
    return null;
  }
};

/**
 * The host the Website fact prints: `http://www.ao-inc.com/` → `ao-inc.com`. The scheme, a
 * leading `www.` and any path are dropped. `null` for anything but an http(s) URL without
 * credentials. An IDN host prints in its punycode form, as `new URL()` stores it.
 */
export const readWebsiteHost = (href: string): string | null => {
  const url = parseWebsite(href);
  if (url === null) return null;
  const host = url.hostname.replace(/^www\./, '');
  return host === '' ? null : host;
};

const isYearOrNull = (value: unknown): boolean => value === null || Number.isInteger(value);

// The contract's check: null or an http(s) URL. A URL with no host to print ("http://www./") still
// reads; the Website slot prints — and the other profile fields stay.
const isWebsiteOrNull = (value: unknown): boolean =>
  value === null || (typeof value === 'string' && parseWebsite(value) !== null);

const isQuoteProfile = (value: unknown): value is TradingViewQuoteProfile =>
  isRecord(value) &&
  GROUP_STATUSES.has(value.status) &&
  isStringOrNull(value.ceo) &&
  isYearOrNull(value.founded) &&
  isWebsiteOrNull(value.website) &&
  isStringOrNull(value.about);

const isSegmentBreakdown = (value: unknown): value is TradingViewSegmentBreakdown => {
  if (!isRecord(value) || !GROUP_STATUSES.has(value.status)) return false;
  const { periods, series } = value;
  return (
    isArrayOf(periods, isString) &&
    isArrayOf(
      series,
      (item) =>
        isRecord(item) &&
        typeof item.label === 'string' &&
        isArrayOf(item.values, isNumberOrNull) &&
        item.values.length === periods.length,
    )
  );
};

const isQuoteSegments = (value: unknown): value is TradingViewQuoteSegments =>
  isRecord(value) && isSegmentBreakdown(value.bySource) && isSegmentBreakdown(value.byCountry);

/**
 * The checks every block reader shares, in order: a loading section; no usable quote document; a
 * document below the block's revision, which has no block (`refreshing` while the hook polls is
 * loading, else not stored yet). The document and its block when the block is present: the
 * reader's own checks decide.
 */
const readBlockPrecondition = (
  response: FinancialsReady,
  quoteReadiness: FinancialsSourceReadiness,
  isPolling: boolean,
  readBlock: (quote: TradingViewQuoteDocument) => unknown,
): { quote: TradingViewQuoteDocument; block: unknown } | QuoteBlockState<never> => {
  if (quoteReadiness === 'loading') return LOADING_BLOCK;
  const quote = readQuoteDocument(response, quoteReadiness);
  if (quote === null) return SOURCE_UNAVAILABLE_BLOCK;
  const block = readBlock(quote);
  if (block === undefined) {
    return response.refreshing && isPolling ? LOADING_BLOCK : NOT_STORED_YET_BLOCK;
  }
  return { quote, block };
};

/**
 * Key facts Founded, CEO, Website and About. `quoteReadiness` is
 * `readSourceReadiness(response.sections.quote, isPolling)`.
 */
export const readQuoteProfileState = (
  response: FinancialsReady,
  quoteReadiness: FinancialsSourceReadiness,
  isPolling: boolean,
): QuoteBlockState<TradingViewQuoteProfile> => {
  const read = readBlockPrecondition(response, quoteReadiness, isPolling, (quote) => quote.profile);
  if ('status' in read) return read;
  return isQuoteProfile(read.block)
    ? { status: 'ready', block: read.block }
    : SOURCE_UNAVAILABLE_BLOCK;
};

/**
 * Both segment breakdowns, for the Segments tab and the Overview Segment revenue cards, with the
 * quote's currency (the values are in it). A document without a currency is unavailable.
 */
export const readQuoteSegmentsState = (
  response: FinancialsReady,
  quoteReadiness: FinancialsSourceReadiness,
  isPolling: boolean,
): QuoteBlockState<QuoteSegmentsBlock> => {
  const read = readBlockPrecondition(
    response,
    quoteReadiness,
    isPolling,
    (quote) => quote.segments,
  );
  if ('status' in read) return read;
  const { quote, block } = read;
  if (!isQuoteSegments(block) || quote.currency === null) return SOURCE_UNAVAILABLE_BLOCK;
  return { status: 'ready', block: { currency: quote.currency, segments: block } };
};

// ---------------------------------------------------------------------------------------------
// Content revision 3: the annual release time, layout, capital structure and history
// ---------------------------------------------------------------------------------------------

/** Capital structure's latest values with the currency they are in. */
export interface QuoteCapitalStructureBlock {
  currency: string;
  values: Record<TradingViewCapitalStructureField, number | null>;
}

/** The Overview cards' series with the currency their amounts are in (ratios are percent). */
export interface QuoteHistoryBlock {
  currency: string;
  history: TradingViewQuoteHistory;
}

/** `null` or a name of TradingView's view mode enum, as the normalizer stores it. */
const isViewModeOrNull = (value: unknown): boolean =>
  value === null || TRADINGVIEW_VIEW_MODES.some((mode) => mode === value);

const isQuoteLayout = (value: unknown): value is TradingViewQuoteLayout =>
  isRecord(value) && isViewModeOrNull(value.reportType) && isViewModeOrNull(value.viewMode);

const isCapitalStructure = (
  value: unknown,
): value is Record<TradingViewCapitalStructureField, number | null> =>
  isRecord(value) &&
  TRADINGVIEW_QUOTE_CAPITAL_STRUCTURE_FIELDS.every((field) => isNumberOrNull(value[field]));

/** Every series this app knows is aligned to its labels; a later revision's names are ignored. */
const isHistorySeries = (value: unknown, length: number): boolean =>
  isRecord(value) &&
  TRADINGVIEW_QUOTE_HISTORY_FIELDS.every((field) => {
    const series = value[field];
    return series === undefined || (isArrayOf(series, isNumberOrNull) && series.length === length);
  });

const isQuoteHistory = (value: unknown): value is TradingViewQuoteHistory => {
  if (!isRecord(value)) return false;
  const { annualPeriods, quarterlyPeriods } = value;
  return (
    isArrayOf(annualPeriods, isString) &&
    isArrayOf(quarterlyPeriods, isString) &&
    isHistorySeries(value.annual, annualPeriods.length) &&
    isHistorySeries(value.quarterly, quarterlyPeriods.length)
  );
};

/**
 * When the next fiscal-year report comes out, epoch ms (`earnings_release_next_date_fy`): the
 * Earnings card's Annual "Next:" date. `ready` with `null` when TradingView has none.
 */
export const readQuoteAnnualExactReleaseState = (
  response: FinancialsReady,
  quoteReadiness: FinancialsSourceReadiness,
  isPolling: boolean,
): QuoteBlockState<number | null> => {
  const read = readBlockPrecondition(
    response,
    quoteReadiness,
    isPolling,
    (quote) => quote.nextReport.annualExactReleasedAt,
  );
  if ('status' in read) return read;
  return isNumberOrNull(read.block)
    ? { status: 'ready', block: read.block as number | null }
    : SOURCE_UNAVAILABLE_BLOCK;
};

/** TradingView's statement template (`report_type`) and Overview branch (`fund_view_modes`). */
export const readQuoteLayoutState = (
  response: FinancialsReady,
  quoteReadiness: FinancialsSourceReadiness,
  isPolling: boolean,
): QuoteBlockState<TradingViewQuoteLayout> => {
  const read = readBlockPrecondition(response, quoteReadiness, isPolling, (quote) => quote.layout);
  if ('status' in read) return read;
  return isQuoteLayout(read.block)
    ? { status: 'ready', block: read.block }
    : SOURCE_UNAVAILABLE_BLOCK;
};

/**
 * Capital structure's preferred stock, minority interest and bank cash (latest quarter and half
 * year each), with the quote's currency. A document without a currency is unavailable.
 */
export const readQuoteCapitalStructureState = (
  response: FinancialsReady,
  quoteReadiness: FinancialsSourceReadiness,
  isPolling: boolean,
): QuoteBlockState<QuoteCapitalStructureBlock> => {
  const read = readBlockPrecondition(
    response,
    quoteReadiness,
    isPolling,
    (quote) => quote.capitalStructure,
  );
  if ('status' in read) return read;
  const { quote, block } = read;
  if (!isCapitalStructure(block) || quote.currency === null) return SOURCE_UNAVAILABLE_BLOCK;
  return { status: 'ready', block: { currency: quote.currency, values: block } };
};

/**
 * The series TradingView's Overview cards read (Revenue to profit conversion, Financial health),
 * with the quote's currency. A document without a currency is unavailable.
 */
export const readQuoteHistoryState = (
  response: FinancialsReady,
  quoteReadiness: FinancialsSourceReadiness,
  isPolling: boolean,
): QuoteBlockState<QuoteHistoryBlock> => {
  const read = readBlockPrecondition(response, quoteReadiness, isPolling, (quote) => quote.history);
  if ('status' in read) return read;
  const { quote, block } = read;
  if (!isQuoteHistory(block) || quote.currency === null) return SOURCE_UNAVAILABLE_BLOCK;
  return { status: 'ready', block: { currency: quote.currency, history: block } };
};
