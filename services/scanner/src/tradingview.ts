import { FINANCIALS_HISTORY_COLUMNS } from '../../../packages/scanner-core/src/financials/tradingview-fields.ts';
import {
  isNewYorkSessionOpenKey,
  isScannerIndexId,
  type SessionBar,
} from '../../../packages/scanner-core/src/index.ts';

import {
  readNavTotalReturn,
  type FundamentalsRow,
  type SessionBarRow,
  type SymbolClassificationRow,
  type SymbolDirectoryRow,
} from './db.ts';

/**
 * The TradingView scanner REST client. `tradingview-quote.ts` is the quote websocket client. Both
 * run only in leader-only workers, never on a user request.
 *
 * The fundamentals, directory and classification workers run on a fixed cadence. The financials
 * worker is demand driven: it fetches statement history for the symbols users open (plus a prewarm
 * list), batched and paced, and a page view only reads what that worker stored. Everything fetched
 * here is a fundamental, classification, fund NAV or statement field -- figures that cannot be
 * derived from OHLC, which is why they still have an external source while every price, volume and
 * technical value now comes from the local candle lake.
 */
const SCAN_URL = 'https://scanner.tradingview.com/america/scan';
/** Every market's listings. Read for foreign listings only: row identity stays on `SCAN_URL`. */
const GLOBAL_SCAN_URL = 'https://scanner.tradingview.com/global/scan';

/**
 * Only the columns OHLC cannot produce, plus the identity needed to join them to a snapshot row.
 * The price, volume, performance and technical columns the app used to request here are gone: the
 * snapshot owns them now, and asking for both would create a second answer to the same question.
 */
export const FUNDAMENTAL_COLUMNS = [
  'name',
  'description',
  'type',
  'exchange',
  'currency',
  'logoid',
  'indexes',
  'sector',
  'industry',
  'country',
  'market_cap_basic',
  'enterprise_value_fq',
  'float_shares_outstanding',
  'total_shares_outstanding_fundamental',
  'float_shares_percent_current',
  'number_of_employees',
  'price_earnings_ttm',
  'price_earnings_growth_ttm',
  'earnings_yield',
  'price_book_ratio',
  'price_sales_ratio',
  'price_free_cash_flow_ttm',
  'enterprise_value_ebitda_ttm',
  'enterprise_value_to_revenue_ttm',
  'earnings_per_share_diluted_ttm',
  'earnings_per_share_diluted_yoy_growth_ttm',
  'total_revenue',
  'total_revenue_yoy_growth_ttm',
  'gross_profit',
  'gross_profit_yoy_growth_ttm',
  'net_income',
  'net_income_yoy_growth_ttm',
  'book_value_per_share_fq',
  'revenue_per_share_ttm',
  'free_cash_flow_per_share_ttm',
  'cash_f_operating_activities_ttm',
  'cash_f_investing_activities_ttm',
  'cash_f_financing_activities_ttm',
  'free_cash_flow_ttm',
  // The positive capex figure TradingView's screener shows; `capital_expenditures_ttm` is its
  // negative twin.
  'neg_capital_expenditures_ttm',
  'gross_margin',
  'operating_margin',
  'net_margin',
  'return_on_equity',
  'return_on_assets',
  'return_on_invested_capital',
  'debt_to_equity',
  'current_ratio',
  'quick_ratio',
  'dividends_yield_current',
  'dividends_per_share_fq',
  'dividend_payout_ratio_ttm',
  'beta_1_year',
  'recommendation_mark',
  'earnings_release_next_date',
  'earnings_release_date',
  // Extended-hours quotes have no canonical home in the lake: the candle series deliberately
  // excludes pre- and post-market rows so an intraday bar cannot be polluted by them.
  'premarket_change',
  'postmarket_change',
  'premarket_volume',
  'postmarket_volume',
  'premarket_close',
  'premarket_open',
  'premarket_high',
  'premarket_low',
  'premarket_change_abs',
  'premarket_change_from_open_abs',
  'premarket_change_from_open',
  'premarket_gap',
  'postmarket_close',
  'postmarket_open',
  'postmarket_high',
  'postmarket_low',
  'postmarket_change_abs',
] as const;

type FundamentalColumn = (typeof FUNDAMENTAL_COLUMNS)[number];
const COLUMN_INDEX = new Map<FundamentalColumn, number>(
  FUNDAMENTAL_COLUMNS.map((column, index) => [column, index]),
);

/** Upstream column name -> the `ScannerRow` prop the app reads it as. */
const NUMERIC_FIELDS: ReadonlyArray<readonly [FundamentalColumn, string]> = [
  ['market_cap_basic', 'marketCap'],
  ['enterprise_value_fq', 'enterpriseValue'],
  ['float_shares_outstanding', 'floatShares'],
  ['total_shares_outstanding_fundamental', 'sharesOutstanding'],
  ['float_shares_percent_current', 'floatSharesPercent'],
  ['number_of_employees', 'employees'],
  ['price_earnings_ttm', 'peRatio'],
  ['price_earnings_growth_ttm', 'pegRatio'],
  ['earnings_yield', 'earningsYield'],
  ['price_book_ratio', 'priceToBook'],
  ['price_sales_ratio', 'priceToSales'],
  ['price_free_cash_flow_ttm', 'priceToFreeCashFlow'],
  ['enterprise_value_ebitda_ttm', 'evToEbitda'],
  ['enterprise_value_to_revenue_ttm', 'evToRevenue'],
  ['earnings_per_share_diluted_ttm', 'epsDiluted'],
  ['earnings_per_share_diluted_yoy_growth_ttm', 'epsGrowth'],
  ['total_revenue', 'totalRevenue'],
  ['total_revenue_yoy_growth_ttm', 'revenueGrowth'],
  ['gross_profit', 'grossProfit'],
  ['gross_profit_yoy_growth_ttm', 'grossProfitGrowth'],
  ['net_income', 'netIncome'],
  ['net_income_yoy_growth_ttm', 'netIncomeGrowth'],
  ['book_value_per_share_fq', 'bookValuePerShare'],
  ['revenue_per_share_ttm', 'revenuePerShare'],
  ['free_cash_flow_per_share_ttm', 'freeCashFlowPerShare'],
  ['cash_f_operating_activities_ttm', 'operatingCashFlow'],
  ['cash_f_investing_activities_ttm', 'investingCashFlow'],
  ['cash_f_financing_activities_ttm', 'financingCashFlow'],
  ['free_cash_flow_ttm', 'freeCashFlow'],
  ['neg_capital_expenditures_ttm', 'capitalExpenditures'],
  ['gross_margin', 'grossMargin'],
  ['operating_margin', 'operatingMargin'],
  ['net_margin', 'netMargin'],
  ['return_on_equity', 'roe'],
  ['return_on_assets', 'roa'],
  ['return_on_invested_capital', 'roic'],
  ['debt_to_equity', 'debtToEquity'],
  ['current_ratio', 'currentRatio'],
  ['quick_ratio', 'quickRatio'],
  ['dividends_yield_current', 'dividendYield'],
  ['dividends_per_share_fq', 'dividendPerShare'],
  ['dividend_payout_ratio_ttm', 'payoutRatio'],
  ['beta_1_year', 'beta1y'],
  ['recommendation_mark', 'analystRating'],
  ['premarket_change', 'premarketChangePercent'],
  ['postmarket_change', 'postmarketChangePercent'],
  ['premarket_volume', 'premarketVolume'],
  ['postmarket_volume', 'postmarketVolume'],
  ['premarket_close', 'premarketPrice'],
  ['premarket_open', 'premarketOpen'],
  ['premarket_high', 'premarketHigh'],
  ['premarket_low', 'premarketLow'],
  ['premarket_change_abs', 'premarketChange'],
  ['premarket_change_from_open_abs', 'premarketChangeFromOpen'],
  ['premarket_change_from_open', 'premarketChangeFromOpenPercent'],
  ['premarket_gap', 'premarketGapPercent'],
  ['postmarket_close', 'postmarketPrice'],
  ['postmarket_open', 'postmarketOpen'],
  ['postmarket_high', 'postmarketHigh'],
  ['postmarket_low', 'postmarketLow'],
  ['postmarket_change_abs', 'postmarketChange'],
];

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const textValue = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');

const numberValue = (value: unknown): number | undefined => {
  if (value === null || value === undefined || value === '') return undefined;
  const parsed = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(parsed) ? parsed : undefined;
};

const epochMilliseconds = (value: unknown): number | null => {
  const parsed = numberValue(value);
  if (parsed === undefined || parsed <= 0) return null;
  return parsed < 1_000_000_000_000 ? parsed * 1000 : parsed;
};

const indexIdsValue = (value: unknown): string[] => {
  if (!Array.isArray(value)) return [];
  const ids = value.flatMap((entry): string[] => {
    if (!isRecord(entry) || typeof entry.proname !== 'string') return [];
    return isScannerIndexId(entry.proname) ? [entry.proname] : [];
  });
  return Array.from(new Set(ids));
};

/**
 * The instruments whose fundamentals the scanner stores: common and preferred stock plus depositary
 * receipts (ASML, ARM, PDD), which TradingView's Stock Screener lists and its indexes contain.
 * Funds stay out: the screen is a stock screen.
 */
const FUNDAMENTALS_TYPES = ['stock', 'dr'] as const;

export const normalizeFundamentalsPayload = (payload: unknown): FundamentalsRow[] => {
  if (!isRecord(payload) || !Array.isArray(payload.data)) {
    throw new Error('The fundamentals provider returned an unexpected payload.');
  }

  const allowedTypes = new Set<unknown>(FUNDAMENTALS_TYPES);
  const rows = new Map<string, FundamentalsRow>();
  for (const entry of payload.data) {
    if (!isRecord(entry) || !Array.isArray(entry.d)) continue;
    const fields = entry.d;
    const field = (column: FundamentalColumn): unknown => fields[COLUMN_INDEX.get(column) ?? -1];
    const symbol = textValue(field('name')).toUpperCase();
    // The snapshot keys stocks by their upstream display ticker, so the join is exact. A fund
    // sharing a ticker must not overwrite the stock's fundamentals. When a ticker appears twice the
    // request's market-cap sort puts the larger listing first, and the first row wins.
    if (!/^[A-Z0-9][A-Z0-9.^-]{0,29}$/.test(symbol) || !allowedTypes.has(field('type'))) continue;
    if (rows.has(symbol)) continue;

    const values: Record<string, number> = {};
    for (const [column, prop] of NUMERIC_FIELDS) {
      const value = numberValue(field(column));
      if (value !== undefined) values[prop] = value;
    }

    const logoId = textValue(field('logoid'));
    rows.set(symbol, {
      symbol,
      name: textValue(field('description')) || symbol,
      market: textValue(field('exchange')),
      currency: textValue(field('currency')) || 'USD',
      sector: textValue(field('sector')) || null,
      industry: textValue(field('industry')) || null,
      country: textValue(field('country')) || null,
      iconUrl: /^[a-z0-9/_-]+$/i.test(logoId)
        ? `https://s3-symbol-logo.tradingview.com/${logoId}--big.svg`
        : null,
      indexIds: indexIdsValue(field('indexes')),
      earningsNextDate: epochMilliseconds(field('earnings_release_next_date')),
      earningsDate: epochMilliseconds(field('earnings_release_date')),
      values,
    });
  }

  if (rows.size === 0) throw new Error('The fundamentals provider returned no stock rows.');
  return Array.from(rows.values());
};

export interface FundamentalsFetch {
  rows: FundamentalsRow[];
  /**
   * The provider returned every row its filter matched. Its `totalCount` is the full match count
   * whatever `range` asked for, so a capped or cut-short page reads as incomplete. Measured on the
   * raw rows: normalization drops duplicate and malformed tickers, which is not truncation. A
   * payload without the count is incomplete, so the prune never runs on an unproven fetch.
   */
  complete: boolean;
}

export const fetchFundamentals = async (timeoutMs: number): Promise<FundamentalsFetch> => {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(SCAN_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        filter: [{ left: 'type', operation: 'in_range', right: FUNDAMENTALS_TYPES }],
        options: { lang: 'en' },
        markets: ['america'],
        symbols: { query: { types: [] }, tickers: [] },
        columns: FUNDAMENTAL_COLUMNS,
        sort: { sortBy: 'market_cap_basic', sortOrder: 'desc' },
        range: [0, 20_000],
      }),
      // Node's fetch has no HTTP cache, so there is nothing to opt out of here.
      signal: controller.signal,
    });
    if (!response.ok) {
      throw new Error(`The fundamentals provider returned HTTP ${response.status}.`);
    }
    const payload: unknown = await response.json();
    const rows = normalizeFundamentalsPayload(payload);
    const complete =
      isRecord(payload) &&
      Array.isArray(payload.data) &&
      typeof payload.totalCount === 'number' &&
      payload.data.length >= payload.totalCount;
    return { rows, complete };
  } finally {
    clearTimeout(timeout);
  }
};

/**
 * Columns for the searchable symbol directory. Deliberately far narrower than
 * `FUNDAMENTAL_COLUMNS`: search needs a ticker, a name, somewhere to show, a logo and one number to
 * rank by. Everything else would be a second, drifting copy of the fundamentals snapshot.
 *
 * The one addition beyond identity is a fund's NAV total return per period, for the details pane's
 * "Returns" Total toggle. It is NAV based with distributions reinvested, so no OHLC series can
 * reproduce it, and it is published for funds only -- which this pass already covers and the
 * stock-only fundamentals snapshot does not. It rides this 6h pass rather than the 48h
 * classification pass because the figures move every trading day, and in this request rather than
 * a fund-only second one because it cost about 1.4x the response size when added.
 *
 * `typespecs` is the instrument subtype, and it is what decides Performance vs Returns in the
 * details pane: `type = 'fund'` alone also covers closed-end funds, unit trusts and a REIT, so
 * TradingView's own ETF rule reads `type` and `typespecs` together. It is appended last so the
 * index of every earlier column stays put.
 *
 * `isin` is how an ordinary share is matched to its listings on other markets
 * (`home-listings.ts`). Every US row carries one.
 */
export const SYMBOL_DIRECTORY_COLUMNS = [
  'name',
  'description',
  'type',
  'exchange',
  'currency',
  'country',
  'logoid',
  'market_cap_basic',
  'nav_total_return.1M',
  'nav_total_return.3M',
  'nav_total_return.YTD',
  'nav_total_return.1Y',
  'nav_total_return.3Y',
  'nav_total_return.5Y',
  'typespecs',
  'isin',
] as const;

type SymbolDirectoryColumn = (typeof SYMBOL_DIRECTORY_COLUMNS)[number];

const DIRECTORY_COLUMN_INDEX = new Map<SymbolDirectoryColumn, number>(
  SYMBOL_DIRECTORY_COLUMNS.map((column, index) => [column, index]),
);

/**
 * The instrument classes a user can actually chart and therefore expects to find. `fund` is why
 * this directory exists separately from the fundamentals snapshot -- that one filters to `stock`
 * and would hide every ETF, including SPY and QQQ.
 */
const DIRECTORY_TYPES = ['stock', 'fund', 'dr'] as const;

/**
 * The subtype tokens, e.g. `['etf']`, `['closedend']`, `['common']`. Depositary receipts come back
 * as `['']`, so blanks are dropped and they read as `[]`. A token holding a comma is dropped too:
 * the upsert sends each row's list as one comma-joined string, and a comma inside a token would
 * split it in two. None has one today.
 */
const typespecsValue = (value: unknown): string[] =>
  Array.isArray(value)
    ? value.map(textValue).filter((token) => token.length > 0 && !token.includes(','))
    : [];

export const normalizeSymbolDirectoryPayload = (payload: unknown): SymbolDirectoryRow[] => {
  if (!isRecord(payload) || !Array.isArray(payload.data)) {
    throw new Error('The symbol directory provider returned an unexpected payload.');
  }

  const allowedTypes = new Set<string>(DIRECTORY_TYPES);
  const rows = new Map<string, SymbolDirectoryRow>();
  for (const entry of payload.data) {
    if (!isRecord(entry) || !Array.isArray(entry.d)) continue;
    const fields = entry.d;
    const field = (column: SymbolDirectoryColumn): unknown => fields[DIRECTORY_COLUMN_INDEX.get(column) ?? -1];
    const symbol = textValue(field('name')).toUpperCase();
    const instrumentType = textValue(field('type'));
    // Same symbol guard the fundamentals snapshot uses, so a directory hit always maps to a symbol
    // the rest of the stack can route. First row wins: the provider sorts by market cap, so a
    // duplicated ticker keeps its most prominent listing.
    if (!/^[A-Z0-9][A-Z0-9.^-]{0,29}$/.test(symbol) || !allowedTypes.has(instrumentType)) continue;
    if (rows.has(symbol)) continue;

    const logoId = textValue(field('logoid'));
    rows.set(symbol, {
      symbol,
      name: textValue(field('description')) || symbol,
      exchange: textValue(field('exchange')),
      instrumentType,
      typespecs: typespecsValue(field('typespecs')),
      currency: textValue(field('currency')) || 'USD',
      country: textValue(field('country')) || null,
      iconUrl: /^[a-z0-9/_-]+$/i.test(logoId)
        ? `https://s3-symbol-logo.tradingview.com/${logoId}--big.svg`
        : null,
      marketCap: numberValue(field('market_cap_basic')) ?? null,
      navTotalReturn: readNavTotalReturn(
        (period) => numberValue(field(`nav_total_return.${period}`)) ?? null,
      ),
      isin: textValue(field('isin')) || null,
    });
  }

  if (rows.size === 0) throw new Error('The symbol directory provider returned no rows.');
  return Array.from(rows.values());
};

export const fetchSymbolDirectory = async (timeoutMs: number): Promise<SymbolDirectoryRow[]> => {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(SCAN_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        filter: [{ left: 'type', operation: 'in_range', right: DIRECTORY_TYPES }],
        options: { lang: 'en' },
        markets: ['america'],
        symbols: { query: { types: [] }, tickers: [] },
        columns: SYMBOL_DIRECTORY_COLUMNS,
        sort: { sortBy: 'market_cap_basic', sortOrder: 'desc' },
        range: [0, 25_000],
      }),
      signal: controller.signal,
    });
    if (!response.ok) {
      throw new Error(`The symbol directory provider returned HTTP ${response.status}.`);
    }
    return normalizeSymbolDirectoryPayload((await response.json()));
  } finally {
    clearTimeout(timeout);
  }
};

/** One listing of an ordinary share on a market other than the US. */
export interface ForeignListing {
  isin: string;
  exchange: string;
  /** The provider's market code for the exchange, e.g. `israel` for TASE. */
  market: string;
  /** The company's country, the same on every listing of it. Not the exchange's. */
  country: string | null;
  /** Whether the provider treats this listing as the security's primary one. */
  isPrimary: boolean;
}

export const FOREIGN_LISTING_COLUMNS = [
  'isin',
  'exchange',
  'market',
  'country',
  'is_primary',
] as const;

type ForeignListingColumn = (typeof FOREIGN_LISTING_COLUMNS)[number];

const FOREIGN_LISTING_COLUMN_INDEX = new Map<ForeignListingColumn, number>(
  FOREIGN_LISTING_COLUMNS.map((column, index) => [column, index]),
);

/** The provider's market code for US listings, which `SCAN_URL` already covers. */
const US_MARKET = 'america';

export const normalizeForeignListingsPayload = (payload: unknown): ForeignListing[] => {
  if (!isRecord(payload) || !Array.isArray(payload.data)) {
    throw new Error('The listings provider returned an unexpected payload.');
  }
  // A cut-short table would read as "no foreign listing" for every share it dropped.
  if (typeof payload.totalCount !== 'number' || payload.data.length < payload.totalCount) {
    throw new Error('The listings provider returned an incomplete table.');
  }

  const listings: ForeignListing[] = [];
  for (const entry of payload.data) {
    if (!isRecord(entry) || !Array.isArray(entry.d)) continue;
    const fields = entry.d;
    const field = (column: ForeignListingColumn): unknown =>
      fields[FOREIGN_LISTING_COLUMN_INDEX.get(column) ?? -1];
    const isin = textValue(field('isin'));
    const exchange = textValue(field('exchange'));
    const market = textValue(field('market'));
    if (!isin || !exchange || !market || market === US_MARKET) continue;
    listings.push({
      isin,
      exchange,
      market,
      country: textValue(field('country')) || null,
      isPrimary: field('is_primary') === true,
    });
  }

  if (listings.length === 0) throw new Error('The listings provider returned no foreign listings.');
  return listings;
};

/**
 * Every ordinary-share listing outside the US, about 90,000 rows in one response. Depositary
 * receipts are left out: a receipt has its own ISIN, so it never matches the share it represents.
 */
export const fetchForeignListings = async (timeoutMs: number): Promise<ForeignListing[]> => {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(GLOBAL_SCAN_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        filter: [{ left: 'type', operation: 'equal', right: 'stock' }],
        options: { lang: 'en' },
        columns: FOREIGN_LISTING_COLUMNS,
        range: [0, 250_000],
      }),
      signal: controller.signal,
    });
    if (!response.ok) {
      throw new Error(`The listings provider returned HTTP ${response.status}.`);
    }
    return normalizeForeignListingsPayload(await response.json());
  } finally {
    clearTimeout(timeout);
  }
};

/**
 * Columns for the forming daily bar (`session-bar-worker.ts`). Anonymous scans of US listings are
 * 15 minutes delayed (`update_mode` is `delayed_streaming_900` on every row). `time` is the
 * session's 09:30 New York open, the key the lake gives the same day. This is the one place a
 * TradingView price reaches the scanner, and only for a session the lake does not hold yet.
 */
export const SESSION_BAR_COLUMNS = [
  'name',
  'type',
  'time',
  'open',
  'high',
  'low',
  'close',
  'volume',
  // The previous daily bar's key; the stored series must hold that session for the bar to follow it.
  'time[1]',
] as const;

type SessionBarColumn = (typeof SESSION_BAR_COLUMNS)[number];

const SESSION_BAR_COLUMN_INDEX = new Map<SessionBarColumn, number>(
  SESSION_BAR_COLUMNS.map((column, index) => [column, index]),
);

/**
 * A bar the lake would accept as a US session's daily candle: keyed at a 09:30 New York open after
 * a previous bar keyed the same way, with positive prices inside their own range and a non-negative
 * volume. Anything else is dropped rather than repaired, as the lake's validation boundary drops a
 * bad provider bar. A first-day listing has no previous bar, and so no session bar.
 */
const readSessionBar = (field: (column: SessionBarColumn) => unknown): SessionBar | null => {
  const time = numberValue(field('time'));
  const previousTime = numberValue(field('time[1]'));
  const open = numberValue(field('open'));
  const high = numberValue(field('high'));
  const low = numberValue(field('low'));
  const close = numberValue(field('close'));
  const volume = numberValue(field('volume'));
  if (
    time === undefined ||
    previousTime === undefined ||
    open === undefined ||
    high === undefined ||
    low === undefined ||
    close === undefined ||
    volume === undefined
  ) {
    return null;
  }
  const key = time * 1000;
  const previousKey = previousTime * 1000;
  if (!isNewYorkSessionOpenKey(key) || !isNewYorkSessionOpenKey(previousKey) || previousKey >= key) {
    return null;
  }
  if (!(open > 0 && high > 0 && low > 0 && close > 0) || volume < 0) return null;
  if (high < Math.max(open, close, low) || low > Math.min(open, close, high)) return null;
  return { time: key, previousTime: previousKey, open, high, low, close, volume };
};

export const normalizeSessionBarPayload = (payload: unknown): SessionBarRow[] => {
  if (!isRecord(payload) || !Array.isArray(payload.data)) {
    throw new Error('The session bar provider returned an unexpected payload.');
  }

  const allowedTypes = new Set<string>(DIRECTORY_TYPES);
  const seen = new Set<string>();
  const rows: SessionBarRow[] = [];
  for (const entry of payload.data) {
    if (!isRecord(entry) || !Array.isArray(entry.d)) continue;
    const fields = entry.d;
    const field = (column: SessionBarColumn): unknown =>
      fields[SESSION_BAR_COLUMN_INDEX.get(column) ?? -1];
    const symbol = textValue(field('name')).toUpperCase();
    // The directory's symbol guard and its first-row rule (the request sorts by market cap), so a
    // bar lands on the listing the directory and the lake key carry.
    if (!/^[A-Z0-9][A-Z0-9.^-]{0,29}$/.test(symbol) || !allowedTypes.has(textValue(field('type')))) {
      continue;
    }
    if (seen.has(symbol)) continue;
    seen.add(symbol);
    const bar = readSessionBar(field);
    if (bar) rows.push({ symbol, ...bar });
  }

  if (rows.length === 0) throw new Error('The session bar provider returned no bars.');
  return rows;
};

/**
 * A short or partial answer is still usable: each bar stands alone, and a symbol missing from one
 * fetch keeps its stored bar until the next fetch or the age limit. Nothing is pruned by absence.
 */
export const fetchSessionBars = async (timeoutMs: number): Promise<SessionBarRow[]> => {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(SCAN_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        filter: [{ left: 'type', operation: 'in_range', right: DIRECTORY_TYPES }],
        options: { lang: 'en' },
        markets: ['america'],
        symbols: { query: { types: [] }, tickers: [] },
        columns: SESSION_BAR_COLUMNS,
        sort: { sortBy: 'market_cap_basic', sortOrder: 'desc' },
        // 20,302 listings matched on 2026-10-18, past the fundamentals request's 20,000.
        range: [0, 30_000],
      }),
      signal: controller.signal,
    });
    if (!response.ok) {
      throw new Error(`The session bar provider returned HTTP ${response.status}.`);
    }
    return normalizeSessionBarPayload(await response.json());
  } finally {
    clearTimeout(timeout);
  }
};

/**
 * Classification-only columns.
 *
 * Narrower than either list above on purpose. Sector and industry ride their own 48h pass rather
 * than the 6h directory refresh: a listing's name, venue and market cap turn over in hours, but a
 * company's sector effectively never changes, so asking for it six times a day would be provider
 * traffic buying nothing. `name` is the join key and `type` is the same instrument-class guard the
 * directory applies, so a row that cannot map to a directory symbol is dropped before the write.
 */
export const SYMBOL_CLASSIFICATION_COLUMNS = ['name', 'type', 'sector', 'industry'] as const;

type SymbolClassificationColumn = (typeof SYMBOL_CLASSIFICATION_COLUMNS)[number];

const CLASSIFICATION_COLUMN_INDEX = new Map<SymbolClassificationColumn, number>(
  SYMBOL_CLASSIFICATION_COLUMNS.map((column, index) => [column, index]),
);

export const normalizeSymbolClassificationPayload = (
  payload: unknown,
): SymbolClassificationRow[] => {
  if (!isRecord(payload) || !Array.isArray(payload.data)) {
    throw new Error('The symbol classification provider returned an unexpected payload.');
  }

  const allowedTypes = new Set<string>(DIRECTORY_TYPES);
  const rows = new Map<string, SymbolClassificationRow>();
  for (const entry of payload.data) {
    if (!isRecord(entry) || !Array.isArray(entry.d)) continue;
    const fields = entry.d;
    const field = (column: SymbolClassificationColumn): unknown =>
      fields[CLASSIFICATION_COLUMN_INDEX.get(column) ?? -1];
    const symbol = textValue(field('name')).toUpperCase();
    // Same guards the directory writer uses, so a classification row always maps onto a directory
    // row. First row wins for the same reason: the provider sorts by market cap, so a duplicated
    // ticker keeps its most prominent listing -- the one the directory kept too.
    if (!/^[A-Z0-9][A-Z0-9.^-]{0,29}$/.test(symbol)) continue;
    if (!allowedTypes.has(textValue(field('type')))) continue;
    if (rows.has(symbol)) continue;

    const sector = textValue(field('sector')) || null;
    const industry = textValue(field('industry')) || null;
    // A row with neither field is not a classification; writing it would only cost an UPDATE and
    // move `classification_fetched_at` forward on a symbol that still has nothing to show.
    if (sector === null && industry === null) continue;

    rows.set(symbol, { symbol, sector, industry });
  }

  if (rows.size === 0) throw new Error('The symbol classification provider returned no rows.');
  return Array.from(rows.values());
};

export const fetchSymbolClassification = async (
  timeoutMs: number,
): Promise<SymbolClassificationRow[]> => {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(SCAN_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        filter: [{ left: 'type', operation: 'in_range', right: DIRECTORY_TYPES }],
        options: { lang: 'en' },
        markets: ['america'],
        symbols: { query: { types: [] }, tickers: [] },
        columns: SYMBOL_CLASSIFICATION_COLUMNS,
        sort: { sortBy: 'market_cap_basic', sortOrder: 'desc' },
        range: [0, 25_000],
      }),
      signal: controller.signal,
    });
    if (!response.ok) {
      throw new Error(`The symbol classification provider returned HTTP ${response.status}.`);
    }
    return normalizeSymbolClassificationPayload((await response.json()));
  } finally {
    clearTimeout(timeout);
  }
};

/** Tickers per financials POST. The worker claims small batches; this caps a caller's mistake. */
export const FINANCIALS_HISTORY_TICKER_LIMIT = 50;

export interface FinancialsHistoryFetchOptions {
  timeoutMs: number;
  /** Aborts the request with the caller, e.g. when the worker loses leadership. */
  signal?: AbortSignal;
  /** Injected in tests. */
  fetch?: typeof fetch;
  /** `FINANCIALS_HISTORY_COLUMNS` by default; a fund's scan asks `FUND_SCAN_COLUMNS`. */
  columns?: readonly string[];
}

/** TradingView refused or failed a financials request with an HTTP error. */
export class TradingViewRequestError extends Error {
  readonly status: number;
  /** The raw `Retry-After` header, or `null` when the answer had none. */
  readonly retryAfter: string | null;

  constructor(message: string, status: number, retryAfter: string | null) {
    super(message);
    this.name = 'TradingViewRequestError';
    this.status = status;
    this.retryAfter = retryAfter;
  }
}

const readFinancialsHistoryRows = (payload: unknown, columnCount: number): Map<string, unknown[]> => {
  if (!isRecord(payload) || !Array.isArray(payload.data)) {
    throw new Error('The financials history provider returned an unexpected payload.');
  }
  const rows = new Map<string, unknown[]>();
  for (const entry of payload.data) {
    if (!isRecord(entry) || typeof entry.s !== 'string' || !Array.isArray(entry.d)) continue;
    // A row of another length would put every value under the wrong column.
    if (entry.d.length !== columnCount) continue;
    rows.set(entry.s, entry.d);
  }
  return rows;
};

/**
 * One POST for up to 50 `EXCHANGE:SYMBOL` tickers. Rows come back keyed by the ticker TradingView
 * returns, values in the order of the columns asked (`FINANCIALS_HISTORY_COLUMNS` by default). A ticker the scanner does not know is left
 * out of its answer, so it is absent here too: that means "no data", not a failure, and an answer
 * with no rows at all is valid.
 *
 * @throws on more than 50 tickers, a non-200 answer (`TradingViewRequestError`), a payload
 * without a `data` array, a timeout or the caller's abort.
 */
export const fetchFinancialsHistory = async (
  tickers: string[],
  options: FinancialsHistoryFetchOptions,
): Promise<Map<string, unknown[]>> => {
  if (tickers.length > FINANCIALS_HISTORY_TICKER_LIMIT) {
    throw new Error(
      `At most ${FINANCIALS_HISTORY_TICKER_LIMIT} tickers per financials request, got ${tickers.length}.`,
    );
  }
  // The scanner reads an empty ticker list as "every symbol", which is how fetchFundamentals pulls
  // the whole market. Here it would be a 13,000-row download nobody asked for.
  if (tickers.length === 0) return new Map();
  const columns = options.columns ?? FINANCIALS_HISTORY_COLUMNS;

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), options.timeoutMs);
  const signal = options.signal
    ? AbortSignal.any([controller.signal, options.signal])
    : controller.signal;
  try {
    const response = await (options.fetch ?? fetch)(SCAN_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        symbols: { tickers, query: { types: [] } },
        columns,
      }),
      signal,
    });
    if (!response.ok) {
      throw new TradingViewRequestError(
        `The financials history provider returned HTTP ${response.status}.`,
        response.status,
        response.headers.get('retry-after'),
      );
    }
    return readFinancialsHistoryRows(await response.json(), columns.length);
  } finally {
    clearTimeout(timeout);
  }
};
