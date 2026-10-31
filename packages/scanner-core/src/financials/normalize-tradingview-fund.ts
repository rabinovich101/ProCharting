/**
 * Turns one fund's quote-websocket answer (every `qsd` `v` of the fund session merged) into the
 * stored `TradingViewFundDocument`. Pure. Every object is a literal in the interface's key order
 * and the merged values are never spread, so the JSON text, and the change-only hash, depends only
 * on the values.
 *
 * Shapes as sent (2026-10-17, SPY, BND, AGG, QQQ, VXX, TLT, GLD, IBIT, USO and nine more):
 * - `etf_asset_type_exposure`: `[{ name, weight, subtypes: [{ name, weight }] }]`, weights in
 *   percent, a negative weight possible (BND's Other / Miscellaneous −0.24);
 * - `etf_region_exposure`: `[{ name, weight }]`, the seven regions plus Cash and N/A;
 * - `top_holdings`: `[{ symbol, name, weight, shares, market_value, iso_currency, … }]`, largest
 *   first, at most 1,000 (BND 1,000 of 17,397); `symbol` is `null` for cash and unlisted bonds;
 * - an ETN (VXX) sends no exposure or holdings fields and empty payout arrays.
 */
import {
  FINANCIALS_SCHEMA_VERSION,
  FUND_HOLDINGS_LIMIT,
  TRADINGVIEW_FUND_CONTENT_REVISION,
} from './document.ts';
import type {
  QuoteGroupStatus,
  TradingViewFundClassification,
  TradingViewFundDocument,
  TradingViewFundExposure,
  TradingViewFundHolding,
  TradingViewFundHoldings,
  TradingViewFundInfo,
  TradingViewFundProfile,
  TradingViewFundRegions,
  TradingViewFundWeight,
} from './document.ts';
import { readTradingViewPayouts, readTradingViewWebsite } from './normalize-tradingview-quote.ts';
import type { TradingViewFundField } from './tradingview-fund-fields.ts';

/** One fund's merged `v`, keyed by field name. */
export type TradingViewFundValues = Readonly<Record<string, unknown>>;

/** The blocks a degraded answer is judged on (I7): a block stored `ok` must not turn `absent`. */
export type TradingViewFundBlock = 'exposure' | 'regions' | 'holdings' | 'payouts';

export interface NormalizedTradingViewFund {
  /** `null` when the answer carries no fund field at all. */
  document: TradingViewFundDocument | null;
  blocks: Record<TradingViewFundBlock, QuoteGroupStatus>;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const toFiniteNumber = (value: unknown): number | null =>
  typeof value === 'number' && Number.isFinite(value) ? value : null;

/** Own keys only: a merged `v` is TradingView's JSON, never trusted for its prototype. */
const readField = (values: TradingViewFundValues, field: TradingViewFundField): unknown =>
  Object.hasOwn(values, field) ? values[field] : undefined;

const readOwn = (record: Record<string, unknown>, key: string): unknown =>
  Object.hasOwn(record, key) ? record[key] : undefined;

/** Trimmed text, or `null` for anything else or blank text. */
const readText = (value: unknown): string | null =>
  typeof value === 'string' && value.trim() !== '' ? value.trim() : null;

/** A classification code: text as sent (trimmed), a number as its digits. */
const readCode = (value: unknown): string | null =>
  toFiniteNumber(value) !== null ? String(value) : readText(value);

/** The UTC day of an epoch-seconds stamp, or `null`. */
const readUtcDay = (value: unknown): string | null => {
  const seconds = toFiniteNumber(value);
  if (seconds === null || seconds <= 0) return null;
  const date = new Date(seconds * 1000);
  return Number.isNaN(date.getTime()) ? null : date.toISOString().slice(0, 10);
};

const readBooleanFlag = (value: unknown): boolean | null => {
  if (value === '1' || value === 1 || value === true) return true;
  if (value === '0' || value === 0 || value === false) return false;
  return null;
};

const readFigi = (value: unknown): string | null => {
  if (!isRecord(value)) return readText(value);
  return readText(readOwn(value, 'country-composite')) ?? readText(readOwn(value, 'exchange-level'));
};

/** Six decimals: a weight's float noise goes, its printed two decimals never move. */
const roundWeight = (value: number | null): number | null =>
  value === null ? null : Number(value.toFixed(6));

/** `absent` for a field not sent or null; `none` for one sent that is not an array. */
const readArrayStatus = (value: unknown): QuoteGroupStatus | 'array' =>
  value === undefined || value === null ? 'absent' : Array.isArray(value) ? 'array' : 'none';

const readWeight = (value: unknown): TradingViewFundWeight | null => {
  if (!isRecord(value)) return null;
  const name = readText(readOwn(value, 'name'));
  return name === null ? null : { name, weight: roundWeight(toFiniteNumber(readOwn(value, 'weight'))) };
};

/** `EXCHANGE:SYMBOL` with no blank (`NYSE:STT`, `LSE:BARC`). */
const LISTED_SYMBOL = /^[A-Z0-9_]+:\S+$/;

const readListedSymbol = (value: unknown): string | null => {
  const text = readText(value);
  return text !== null && LISTED_SYMBOL.test(text) ? text : null;
};

const readInfo = (values: TradingViewFundValues): TradingViewFundInfo => ({
  issuer: readText(readField(values, 'issuer')),
  issuerStockSymbol: readListedSymbol(readField(values, 'issuer_stock_symbol')),
  brand: readText(readField(values, 'brand')),
  homepage: readTradingViewWebsite(readField(values, 'homepage')),
  launchDate: readUtcDay(readField(values, 'launch_date')),
  indexTracked: readText(readField(values, 'index_tracked')),
  replicationMethod: readText(readField(values, 'replication_method')),
  activelyManaged: readBooleanFlag(readField(values, 'actively_managed')),
  dividendTreatment: readText(readField(values, 'dividend_treatment')),
  distributionTaxTreatment: readText(readField(values, 'tax_type_dist')),
  incomeTaxType: readText(readField(values, 'tax_type')),
  maxShortTermCapitalGainsRate: toFiniteNumber(readField(values, 'max_st_capital_gains')),
  maxLongTermCapitalGainsRate: toFiniteNumber(readField(values, 'max_lt_capital_gains')),
  primaryAdvisor: readText(readField(values, 'primary_advisor')),
  distributor: readText(readField(values, 'distributor')),
  isin: readText(readField(values, 'isin')),
  cusip: readText(readField(values, 'cusip')),
  figi: readFigi(readField(values, 'figi')),
  cfiCode: readText(readField(values, 'cfi_code')),
});

const readClassification = (values: TradingViewFundValues): TradingViewFundClassification => ({
  assetClass: readCode(readField(values, 'asset_class')),
  category: readCode(readField(values, 'category')),
  focus: readCode(readField(values, 'focus')),
  niche: readCode(readField(values, 'niche')),
  strategy: readCode(readField(values, 'strategy')),
  geography: readCode(readField(values, 'holdings_region_specific')),
  weightingScheme: readCode(readField(values, 'weighting_scheme')),
  selectionCriteria: readCode(readField(values, 'selection_criteria')),
});

/** Types in the order sent; a type or member needs a name; a type keeps members with names. */
const readExposure = (value: unknown): TradingViewFundExposure => {
  const status = readArrayStatus(value);
  if (status !== 'array') return { status, types: [] };
  const types = (value as unknown[]).flatMap((entry) => {
    const type = readWeight(entry);
    if (type === null) return [];
    const subtypes = readOwn(entry as Record<string, unknown>, 'subtypes');
    const members = Array.isArray(subtypes)
      ? subtypes.flatMap((member) => {
          const read = readWeight(member);
          return read === null ? [] : [read];
        })
      : [];
    return [{ name: type.name, weight: type.weight, members }];
  });
  return { status: types.length > 0 ? 'ok' : 'none', types };
};

const readRegions = (value: unknown): TradingViewFundRegions => {
  const status = readArrayStatus(value);
  if (status !== 'array') return { status, regions: [] };
  const regions = (value as unknown[]).flatMap((entry) => {
    const read = readWeight(entry);
    return read === null ? [] : [read];
  });
  return { status: regions.length > 0 ? 'ok' : 'none', regions };
};

/** Largest weight first (a missing weight last), keeping the order sent among equals. */
const compareHoldings = (
  left: { row: TradingViewFundHolding; index: number },
  right: { row: TradingViewFundHolding; index: number },
): number => {
  const leftWeight = left.row[2] ?? Number.NEGATIVE_INFINITY;
  const rightWeight = right.row[2] ?? Number.NEGATIVE_INFINITY;
  return rightWeight - leftWeight || left.index - right.index;
};

const readHoldings = (values: TradingViewFundValues): TradingViewFundHoldings => {
  const raw = readField(values, 'top_holdings');
  const status = readArrayStatus(raw);
  const total = toFiniteNumber(readField(values, 'etf_holdings_count'));
  const base = {
    asOf: readUtcDay(readField(values, 'holding_report_date')),
    total,
    weightTop10: roundWeight(toFiniteNumber(readField(values, 'weight_top_10'))),
  };
  if (status !== 'array') {
    return { status, ...base, currency: null, rows: [], truncated: false };
  }
  const currencies = new Set<string | null>();
  const read = (raw as unknown[]).flatMap((entry): TradingViewFundHolding[] => {
    if (!isRecord(entry)) return [];
    const symbol = readText(readOwn(entry, 'symbol'));
    const name = readText(readOwn(entry, 'name')) ?? symbol;
    if (name === null) return [];
    currencies.add(readText(readOwn(entry, 'iso_currency')));
    const marketValue = toFiniteNumber(readOwn(entry, 'market_value'));
    return [
      [
        symbol,
        name,
        roundWeight(toFiniteNumber(readOwn(entry, 'weight'))),
        toFiniteNumber(readOwn(entry, 'shares')),
        marketValue === null ? null : Math.round(marketValue),
      ],
    ];
  });
  const rows = read
    .map((row, index) => ({ row, index }))
    .sort(compareHoldings)
    .slice(0, FUND_HOLDINGS_LIMIT)
    .map(({ row }) => row);
  const [currency] = currencies.size === 1 ? [...currencies] : [null];
  return {
    status: rows.length > 0 ? 'ok' : 'none',
    ...base,
    currency: currency ?? null,
    rows,
    truncated: Math.max(total ?? 0, read.length) > rows.length,
  };
};

/** `business_description`; the quote step puts TradingView's symbol description in its place. */
const readProfile = (values: TradingViewFundValues): TradingViewFundProfile => {
  const description = readField(values, 'business_description');
  const about = readText(description);
  return {
    status:
      description === undefined || description === null ? 'absent' : about === null ? 'none' : 'ok',
    about,
  };
};

const readPayoutStatus = (value: unknown): QuoteGroupStatus => {
  const status = readArrayStatus(value);
  if (status !== 'array') return status;
  return (value as unknown[]).length > 0 ? 'ok' : 'none';
};

/**
 * One fund's answer as a document, and its blocks' statuses.
 * @throws when the payout arrays are misaligned (a per-symbol failure: the stored document stays).
 */
export const normalizeTradingViewFund = (
  ticker: string,
  values: TradingViewFundValues,
): NormalizedTradingViewFund => {
  const exposure = readExposure(readField(values, 'etf_asset_type_exposure'));
  const regions = readRegions(readField(values, 'etf_region_exposure'));
  const holdings = readHoldings(values);
  const payoutStatus = readPayoutStatus(readField(values, 'dividend_ex_date_h'));
  const blocks: Record<TradingViewFundBlock, QuoteGroupStatus> = {
    exposure: exposure.status,
    regions: regions.status,
    holdings: holdings.status,
    payouts: payoutStatus,
  };
  const legalStructure = readText(readField(values, 'legal_structure'));
  const info = readInfo(values);
  const classification = readClassification(values);
  const profile = readProfile(values);
  const hasFields =
    legalStructure !== null ||
    Object.values(info).some((value) => value !== null) ||
    Object.values(classification).some((value) => value !== null) ||
    Object.values(blocks).some((status) => status !== 'absent') ||
    profile.status !== 'absent';
  if (!hasFields) return { document: null, blocks };
  const document: TradingViewFundDocument = {
    schemaVersion: FINANCIALS_SCHEMA_VERSION,
    source: 'tradingview-fund',
    contentRevision: TRADINGVIEW_FUND_CONTENT_REVISION,
    ticker,
    legalStructure,
    info,
    classification,
    exposure,
    regions,
    holdings,
    payouts: {
      status: payoutStatus,
      rows: payoutStatus === 'ok' ? readTradingViewPayouts(ticker, values) : [],
    },
    profile,
  };
  return { document, blocks };
};

/** A TradingView logo id, a path on its CDN (`nvidia`, `country/US`): the stocks path's rule. */
const LOGO_ID = /^[a-z0-9/_-]+$/i;

/** How many holdings the Overview's Top 10 holdings card draws. */
export const FUND_TOP_HOLDINGS_COUNT = 10;

/**
 * The listings a fund document's logo lookup asks for, each once: every holding's symbol, largest
 * weight first, then the issuer's.
 */
export const listFundLogoSymbols = (document: TradingViewFundDocument): string[] => [
  ...new Set([
    ...document.holdings.rows.flatMap(([symbol]) => (symbol === null ? [] : [symbol])),
    ...(document.info.issuerStockSymbol ? [document.info.issuerStockSymbol] : []),
  ]),
];

/**
 * The listings of the Top 10 holdings card and the issuer that `answered` (a first lookup's ids)
 * left unresolved. TradingView's scanner answers at most 10 bond rows to an anonymous request
 * (BND: 10 of 573 on 2026-10-31), so the drawn rows get a lookup of their own.
 */
export const listUnresolvedTopLogoSymbols = (
  document: TradingViewFundDocument,
  answered: ReadonlyMap<string, string>,
): string[] => {
  const rows = document.holdings.rows.slice(0, FUND_TOP_HOLDINGS_COUNT);
  const top = listFundLogoSymbols({ ...document, holdings: { ...document.holdings, rows } });
  return top.filter((symbol) => !answered.has(symbol));
};

/**
 * The document with each holding's and the issuer's TradingView logo id from the lookup's answers
 * (`logoid` by `EXCHANGE:SYMBOL`). A listing the lookup did not answer, or answered with an id
 * that is not a CDN path, gets `null`. Pure.
 */
export const withFundLogoIds = (
  document: TradingViewFundDocument,
  logoIds: ReadonlyMap<string, string>,
): TradingViewFundDocument => {
  const readLogoId = (symbol: string | null | undefined): string | null => {
    const logoId = symbol ? logoIds.get(symbol) : undefined;
    return logoId !== undefined && LOGO_ID.test(logoId) ? logoId : null;
  };
  return {
    ...document,
    info: { ...document.info, issuerLogoId: readLogoId(document.info.issuerStockSymbol) },
    holdings: {
      ...document.holdings,
      logoIds: document.holdings.rows.map(([symbol]) => readLogoId(symbol)),
    },
  };
};

/** The document's `as_of`: its holdings date, else `null`. */
export const readTradingViewFundAsOf = (document: TradingViewFundDocument): string | null =>
  document.holdings.asOf;

// The website and the native app read the predicate without this module's normalizers.
export { isExchangeTradedNote } from './document.ts';
