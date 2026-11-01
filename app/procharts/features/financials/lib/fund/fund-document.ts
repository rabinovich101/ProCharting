/**
 * Readers of a fund answer's three documents: `response.fundScan` (the scan, `sections.tradingview`),
 * `response.fund` (the quote websocket's fund session, `sections.fund`) and `response.fundSeries`
 * (the chart websocket's AUM and flows, `sections.fundSeries`). The fund Profile reads them only
 * through here.
 *
 * A document is used only when its section reads `ready` and every part a view reads has the shape
 * of `packages/scanner-core/src/financials/document.ts`; anything else reads as unavailable, so a
 * malformed document never throws in a render. A section pending while the hook polls reads as
 * loading. Keys this app does not know are ignored: content revisions only add fields. The
 * revision-2 issuer listing and logo ids are read only by their own readers below, so a malformed
 * one fails alone. Pure.
 */
import { readSourceReadiness } from '../financials-poll.ts';
import type { FinancialsReady, FinancialsSectionState } from '../../../../types/financials.ts';

import {
  FINANCIALS_SCHEMA_VERSION,
  type FundReturnPeriod,
  type TradingViewFundDailySeries,
  type TradingViewFundDocument,
  type TradingViewFundScanDocument,
  type TradingViewFundSeriesDocument,
} from '../../../../../../packages/scanner-core/src/financials/document.ts';

/** How one fund document reads for rendering. */
export type FundDocumentState<Document> =
  | { status: 'loading' }
  | { status: 'unavailable' }
  | { status: 'ready'; document: Document };

const LOADING = { status: 'loading' } as const;
const UNAVAILABLE = { status: 'unavailable' } as const;
const GROUP_STATUSES: ReadonlySet<unknown> = new Set(['ok', 'none', 'absent']);
const RETURN_PERIODS: readonly FundReturnPeriod[] = ['1M', '3M', 'YTD', '1Y', '3Y', '5Y'];

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const isFiniteNumber = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value);

const isNumberOrNull = (value: unknown): boolean => value === null || isFiniteNumber(value);

const isStringOrNull = (value: unknown): boolean => value === null || typeof value === 'string';

const isBooleanOrNull = (value: unknown): boolean => value === null || typeof value === 'boolean';

const isArrayOf = (value: unknown, isItem: (item: unknown) => boolean): value is unknown[] =>
  Array.isArray(value) && value.every(isItem);

const hasNumbersOrNull = (value: unknown, keys: readonly string[]): boolean =>
  isRecord(value) && keys.every((key) => isNumberOrNull(value[key]));

const hasStringsOrNull = (value: unknown, keys: readonly string[]): boolean =>
  isRecord(value) && keys.every((key) => isStringOrNull(value[key]));

const isEnvelope = (value: unknown, source: string): value is Record<string, unknown> =>
  isRecord(value) &&
  value.source === source &&
  value.schemaVersion === FINANCIALS_SCHEMA_VERSION &&
  typeof value.ticker === 'string';

const isFundScanDocument = (value: unknown): value is TradingViewFundScanDocument => {
  if (!isEnvelope(value, 'tradingview') || value.kind !== 'fund-scan') return false;
  const { returns } = value;
  return (
    isStringOrNull(value.currency) &&
    hasNumbersOrNull(value.keyStats, [
      'aum',
      'fundFlows1Y',
      'dividendYieldIndicated',
      'navDiscountPremium',
      'sharesOutstanding',
      'expenseRatio',
    ]) &&
    isRecord(returns) &&
    hasNumbersOrNull(returns.price, RETURN_PERIODS) &&
    hasNumbersOrNull(returns.navTotal, RETURN_PERIODS)
  );
};

const isWeight = (value: unknown): boolean =>
  isRecord(value) && typeof value.name === 'string' && isNumberOrNull(value.weight);

const isHolding = (value: unknown): boolean =>
  Array.isArray(value) &&
  value.length === 5 &&
  isStringOrNull(value[0]) &&
  typeof value[1] === 'string' &&
  isNumberOrNull(value[2]) &&
  isNumberOrNull(value[3]) &&
  isNumberOrNull(value[4]);

const isPayout = (value: unknown): boolean =>
  isRecord(value) &&
  typeof value.exDate === 'string' &&
  isStringOrNull(value.recordDate) &&
  isStringOrNull(value.paymentDate) &&
  isFiniteNumber(value.amount) &&
  isStringOrNull(value.frequency);

const isFundDocument = (value: unknown): value is TradingViewFundDocument => {
  if (!isEnvelope(value, 'tradingview-fund')) return false;
  const { info, exposure, regions, holdings, payouts, profile } = value;
  return (
    isStringOrNull(value.legalStructure) &&
    hasStringsOrNull(info, [
      'issuer',
      'brand',
      'homepage',
      'launchDate',
      'indexTracked',
      'replicationMethod',
      'dividendTreatment',
      'distributionTaxTreatment',
      'incomeTaxType',
      'primaryAdvisor',
      'distributor',
      'isin',
      'cusip',
      'figi',
      'cfiCode',
    ]) &&
    isBooleanOrNull((info as Record<string, unknown>).activelyManaged) &&
    hasNumbersOrNull(info, ['maxShortTermCapitalGainsRate', 'maxLongTermCapitalGainsRate']) &&
    hasStringsOrNull(value.classification, [
      'assetClass',
      'category',
      'focus',
      'niche',
      'strategy',
      'geography',
      'weightingScheme',
      'selectionCriteria',
    ]) &&
    isRecord(exposure) &&
    GROUP_STATUSES.has(exposure.status) &&
    isArrayOf(
      exposure.types,
      (type) => isWeight(type) && isArrayOf((type as Record<string, unknown>).members, isWeight),
    ) &&
    isRecord(regions) &&
    GROUP_STATUSES.has(regions.status) &&
    isArrayOf(regions.regions, isWeight) &&
    isRecord(holdings) &&
    GROUP_STATUSES.has(holdings.status) &&
    isStringOrNull(holdings.asOf) &&
    isNumberOrNull(holdings.total) &&
    isNumberOrNull(holdings.weightTop10) &&
    isStringOrNull(holdings.currency) &&
    isArrayOf(holdings.rows, isHolding) &&
    typeof holdings.truncated === 'boolean' &&
    isRecord(payouts) &&
    GROUP_STATUSES.has(payouts.status) &&
    isArrayOf(payouts.rows, isPayout) &&
    isRecord(profile) &&
    GROUP_STATUSES.has(profile.status) &&
    isStringOrNull(profile.about)
  );
};

const isDailySeries = (value: unknown): value is TradingViewFundDailySeries =>
  isRecord(value) &&
  GROUP_STATUSES.has(value.status) &&
  isArrayOf(value.days, Number.isInteger) &&
  isArrayOf(value.values, isFiniteNumber) &&
  value.days.length === value.values.length;

const isFundSeriesDocument = (value: unknown): value is TradingViewFundSeriesDocument =>
  isEnvelope(value, 'tradingview-fund-series') &&
  isStringOrNull(value.currency) &&
  isDailySeries(value.aum) &&
  isDailySeries(value.flows);

const readState = <Document>(
  section: FinancialsSectionState | undefined,
  isPolling: boolean,
  value: unknown,
  isDocument: (value: unknown) => value is Document,
): FundDocumentState<Document> => {
  const readiness = readSourceReadiness(section, isPolling);
  if (readiness === 'loading') return LOADING;
  return readiness === 'ready' && isDocument(value) ? { status: 'ready', document: value } : UNAVAILABLE;
};

/** Key stats and Returns: the fund's scan document. */
export const readFundScanState = (
  response: FinancialsReady,
  isPolling: boolean,
): FundDocumentState<TradingViewFundScanDocument> =>
  readState(response.sections.tradingview, isPolling, response.fundScan, isFundScanDocument);

/** Fund info, About, Classification, What's in the fund, holdings and payouts. */
export const readFundDocumentState = (
  response: FinancialsReady,
  isPolling: boolean,
): FundDocumentState<TradingViewFundDocument> =>
  readState(response.sections.fund, isPolling, response.fund, isFundDocument);

/** The AUM and Fund Flows charts. */
export const readFundSeriesState = (
  response: FinancialsReady,
  isPolling: boolean,
): FundDocumentState<TradingViewFundSeriesDocument> =>
  readState(response.sections.fundSeries, isPolling, response.fundSeries, isFundSeriesDocument);

// ---------------------------------------------------------------------------------------------
// Content revision 2: the issuer's listing and the logo ids
// ---------------------------------------------------------------------------------------------

/** The issuer's own listing (`issuer_stock_symbol`) and its TradingView logo id. */
export interface FundIssuerListing {
  /** `EXCHANGE:SYMBOL` (`NYSE:STT`). */
  symbol: string;
  /** `null` when the logo lookup found none, or had no answer. */
  logoId: string | null;
}

/**
 * The issuer's listing: `undefined` below content revision 2 (not stored yet), `null` when the
 * issuer has none (BND's Vanguard) or the field is malformed.
 */
export const readFundIssuerListing = (
  document: TradingViewFundDocument,
): FundIssuerListing | null | undefined => {
  const { issuerStockSymbol, issuerLogoId } = document.info;
  if (issuerStockSymbol === undefined) return undefined;
  if (typeof issuerStockSymbol !== 'string') return null;
  const logoId = typeof issuerLogoId === 'string' ? issuerLogoId : null;
  return { symbol: issuerStockSymbol, logoId };
};

/**
 * Each holding row's TradingView logo id, aligned to `holdings.rows`; `null` for a row without
 * one. `null` as a whole when the document has none (below content revision 2, or the lookup had
 * no answer for its first write) or the array is malformed.
 */
export const readFundHoldingLogoIds = (
  document: TradingViewFundDocument,
): (string | null)[] | null => {
  const { logoIds, rows } = document.holdings;
  return isArrayOf(logoIds, isStringOrNull) && logoIds.length === rows.length
    ? (logoIds as (string | null)[])
    : null;
};
