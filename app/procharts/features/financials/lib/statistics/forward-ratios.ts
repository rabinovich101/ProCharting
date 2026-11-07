/**
 * The values of the Statistics forward rows on an SEC table: TradingView's forward ratios from the
 * quote document, joined to the SEC columns by fiscal label, and a Current column re-priced at the
 * page's close. Pure.
 *
 * - Annual, SEC fiscal year N: the value at TradingView's label N − shift
 *   (`findTradingViewYearShift`). The array at a year's label is already that year's forward
 *   ratio.
 * - Quarterly, SEC fiscal year Y quarter k: the value at `${Y − shift}-Qk`.
 * - Current: the settled close over the next-twelve-months estimates, on TradingView's share count
 *   (`market_cap_basic / close`) and its enterprise value terms (`sum_for_enterprise_value`).
 *   TradingView's own Current does not divide this close: in session (AAOI, 2026-10-26) its Price
 *   to earnings forward divided the live last price and P/S and the three EV rows the last regular
 *   close, and on 2026-11-07 no single price recomposed its Current cells from these estimates. So
 *   Current can differ from its page (docs/architecture/financials.md, Forward rows).
 *
 * History is TradingView's own basis, so the EV rows do not recompose from the table's EV row. A
 * label TradingView does not have, an unpublished ratio and TradingView's own blanks read `null`;
 * so does a Current ratio over a missing or non-positive estimate, and all of Current when the
 * estimates are not in the price's currency.
 */
import { readTradingViewShareBasis } from '../overview/overview-tradingview.ts';
import { readForwardRatios } from '../quote-document.ts';
import { findTradingViewYearShift } from '../statement-view-model.ts';
import type { PriceBasis, StatisticsRowId } from '../../types.ts';

import type {
  FinancialPeriod,
  SecStatementsDocument,
  TradingViewForwardRatio,
  TradingViewHistoryDocument,
  TradingViewQuoteDocument,
} from '../../../../../../packages/scanner-core/src/financials/document.ts';
import { divide } from './statistics-engine.ts';

export type ForwardRatioRowId = Extract<StatisticsRowId, `${string}-forward`>;

/** Each row's ratio in the quote document. */
const FORWARD_RATIO_KEYS: Record<ForwardRatioRowId, TradingViewForwardRatio> = {
  'price-to-sales-forward': 'price-to-sales',
  'price-to-earnings-forward': 'price-to-earnings',
  'price-to-book-forward': 'price-to-book',
  'enterprise-value-to-ebitda-forward': 'enterprise-value-to-ebitda',
  'enterprise-value-to-ebit-forward': 'enterprise-value-to-ebit',
  'enterprise-value-to-revenue-forward': 'enterprise-value-to-revenue',
};

const FORWARD_RATIO_ROW_IDS = Object.keys(FORWARD_RATIO_KEYS) as ForwardRatioRowId[];

/** The lake's closes are the listing's: US listings, USD. */
const PRICE_CURRENCY = 'USD';

export interface ForwardRatioInputs {
  /** Aligned to the SEC document's annual periods, the table's Annual columns. */
  annual: Record<ForwardRatioRowId, (number | null)[]>;
  /** Aligned to the SEC document's quarterly periods. */
  quarterly: Record<ForwardRatioRowId, (number | null)[]>;
  current: Record<ForwardRatioRowId, number | null>;
}

export interface ForwardRatioSource {
  statements: SecStatementsDocument;
  /** `readQuoteDocument`'s answer: `null` while the quote is not ready. */
  quote: TradingViewQuoteDocument | null;
  /** The scan document, `null` unless its section is ready: Current's share count and EV terms. */
  tradingview: TradingViewHistoryDocument | null;
  /** The Current column's price (`resolveLakePrice`). */
  price: PriceBasis | null;
}

/** One ratio per row, read through `readRow`. */
const mapRows = <Value>(
  readRow: (id: ForwardRatioRowId) => Value,
): Record<ForwardRatioRowId, Value> =>
  Object.fromEntries(FORWARD_RATIO_ROW_IDS.map((id) => [id, readRow(id)])) as Record<
    ForwardRatioRowId,
    Value
  >;

/** Each SEC period's value at its TradingView label, `null` without one. */
const joinByLabel = (
  periods: readonly FinancialPeriod[],
  labels: readonly string[],
  series: Partial<Record<TradingViewForwardRatio, (number | null)[]>>,
  toLabel: (period: FinancialPeriod) => string,
): Record<ForwardRatioRowId, (number | null)[]> => {
  const indexByLabel = new Map(labels.map((label, index) => [label, index]));
  return mapRows((id) =>
    periods.map((period) => {
      const index = indexByLabel.get(toLabel(period));
      return index === undefined ? null : (series[FORWARD_RATIO_KEYS[id]]?.[index] ?? null);
    }),
  );
};

const readFiniteScalar = (
  document: TradingViewHistoryDocument | null,
  key: string,
): number | null => {
  const value = document?.scalars[key];
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
};

/** The six rows' values, or `null` without a quote document: the table then has no forward rows. */
export const buildForwardRatioInputs = ({
  statements,
  quote,
  tradingview,
  price,
}: ForwardRatioSource): ForwardRatioInputs | null => {
  const forward = readForwardRatios(quote);
  if (quote === null || forward === null) return null;
  const shift = findTradingViewYearShift(statements);

  const close = price?.close ?? null;
  const shares = tradingview === null ? null : readTradingViewShareBasis(tradingview);
  const marketCap = close === null || shares === null ? null : close * shares;
  const forEnterpriseValue = readFiniteScalar(tradingview, 'sum_for_enterprise_value');
  const enterpriseValue =
    marketCap === null || forEnterpriseValue === null ? null : marketCap + forEnterpriseValue;
  const { ntm } = forward;
  // The estimates are in the company's reporting currency; the close is in USD.
  const isSameCurrency = quote.currency === PRICE_CURRENCY;
  const current: Record<ForwardRatioRowId, number | null> = {
    'price-to-sales-forward': divide(marketCap, ntm.revenue),
    'price-to-earnings-forward': divide(close, ntm.eps),
    'price-to-book-forward': divide(close, ntm['book-value-per-share']),
    'enterprise-value-to-ebitda-forward': divide(enterpriseValue, ntm.ebitda),
    'enterprise-value-to-ebit-forward': divide(enterpriseValue, ntm.ebit),
    'enterprise-value-to-revenue-forward': divide(enterpriseValue, ntm.revenue),
  };

  return {
    annual: joinByLabel(
      statements.periods.annual,
      forward.annualPeriods,
      forward.annual,
      (period) => String(period.fiscalYear - shift),
    ),
    quarterly: joinByLabel(
      statements.periods.quarterly,
      forward.quarterlyPeriods,
      forward.quarterly,
      (period) => `${period.fiscalYear - shift}-${period.fiscalPeriod}`,
    ),
    current: isSameCurrency ? current : mapRows(() => null),
  };
};
