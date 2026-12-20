import {
  scannerCompatibleAlgoVersions,
  SCANNER_ACCURATE_EXTREME_VERSIONS,
  SCANNER_ACCURATE_CANDLESTICK_VERSIONS,
  SCANNER_DEFAULT_INDICATOR_TIMEFRAME,
  SCANNER_DEFAULT_MULTI_TIMEFRAME_LEVEL_COLUMNS,
  SCANNER_EXTREME_COLUMNS,
  SCANNER_FROM_LISTING_KEY,
  periodChangePercent,
  type ScannerListingType,
  type ScannerRow,
  type SessionBarOverlayInputs,
} from '../../../packages/scanner-core/src/index.ts';

import type { DbQueryExecutor } from './db.ts';
import { SCANNER_TIMEFRAME_TO_INTERVAL, type SnapshotInterval, type Venue } from './intervals.ts';

/**
 * This module is the local replacement for the two `scanner.tradingview.com/america/scan` calls the
 * app used to make on every request, and it deliberately mirrors their shape:
 *
 *  - `loadScannerBaseRows` replaces the 82-column universe scan: a fixed field set for every
 *    symbol, cacheable as a whole because it does not depend on the query.
 *  - `loadScannerTechnicals` replaces the dynamic technicals scan: only the columns one query's
 *    filters actually name, keyed by the same `SMA50|60` column names the app already builds with
 *    `collectScannerIndicatorColumns()`.
 *
 * Keeping the two boundaries identical is what makes this a substitution rather than a rewrite:
 * the app's filtering, sorting and pagination code sees exactly the row shape it saw before, so
 * there is one filter evaluator in the system, not two that must be kept in agreement.
 */

/** Metric keys that populate the named `ScannerRow` props, mirroring the fixed upstream columns. */
const BASE_METRIC_FIELDS: ReadonlyArray<readonly [keyof ScannerRow, string]> = [
  ['open', 'open'],
  ['averageVolume10d', 'average_volume_10d_calc'],
  ['averageVolume30d', 'average_volume_30d_calc'],
  ['relativeVolume10d', 'relative_volume_10d_calc'],
  ['volatility', 'Volatility.D'],
  ['gapPercent', 'gap'],
  ['changeFromOpenPercent', 'change_from_open'],
  ['performance1w', 'Perf.W'],
  ['performance1m', 'Perf.1M'],
  ['performance3m', 'Perf.3M'],
  ['performance6m', 'Perf.6M'],
  ['performance1y', 'Perf.Y'],
  ['performanceYtd', 'Perf.YTD'],
  ['sma20', 'SMA20'],
  ['sma50', 'SMA50'],
  ['sma200', 'SMA200'],
  ['ema20', 'EMA20'],
  ['ema50', 'EMA50'],
  ['ema200', 'EMA200'],
  ['rsi', 'RSI'],
  ['macd', 'MACD.macd'],
  ['atr', 'ATR'],
];

/**
 * The fixed technical columns every row carries regardless of the query. These are the same
 * columns the upstream universe scan always returned, so a filter naming one of them needs no
 * dynamic fetch -- exactly as `BASE_INDICATOR_COLUMN_PROPS` assumes on the app side.
 */
export const BASE_TECHNICAL_COLUMNS: readonly string[] = [
  ...SCANNER_DEFAULT_MULTI_TIMEFRAME_LEVEL_COLUMNS,
  'SMA20',
  'SMA50',
  'SMA200',
  'EMA20',
  'EMA50',
  'EMA200',
  'RSI',
  'MACD.macd',
  'ATR',
  'relative_volume_10d_calc',
  // The price extremes ride every row for the same reason: they take no parameters, so there is
  // nothing to fetch dynamically, and six filters read the same ten numbers.
  ...SCANNER_EXTREME_COLUMNS,
  // Why a row has no All-time levels: -1 is a listing older than the lake, which never gets them.
  SCANNER_FROM_LISTING_KEY,
];

/** Numeric fundamentals that populate named `ScannerRow` props, keyed by that same prop name. */
const FUNDAMENTAL_FIELDS = [
  'marketCap',
  'enterpriseValue',
  'floatShares',
  'sharesOutstanding',
  'floatSharesPercent',
  'employees',
  'peRatio',
  'pegRatio',
  'earningsYield',
  'priceToBook',
  'priceToSales',
  'priceToFreeCashFlow',
  'evToEbitda',
  'evToRevenue',
  'epsDiluted',
  'epsGrowth',
  'totalRevenue',
  'revenueGrowth',
  'grossProfit',
  'grossProfitGrowth',
  'netIncome',
  'netIncomeGrowth',
  'bookValuePerShare',
  'revenuePerShare',
  'freeCashFlowPerShare',
  'operatingCashFlow',
  'investingCashFlow',
  'financingCashFlow',
  'freeCashFlow',
  'capitalExpenditures',
  'grossMargin',
  'operatingMargin',
  'netMargin',
  'roe',
  'roa',
  'roic',
  'debtToEquity',
  'currentRatio',
  'quickRatio',
  'dividendYield',
  'dividendPerShare',
  'payoutRatio',
  'beta1y',
  'premarketChangePercent',
  'postmarketChangePercent',
  'premarketVolume',
  'postmarketVolume',
  'premarketPrice',
  'premarketOpen',
  'premarketHigh',
  'premarketLow',
  'premarketChange',
  'premarketChangeFromOpen',
  'premarketChangeFromOpenPercent',
  'premarketGapPercent',
  'postmarketPrice',
  'postmarketOpen',
  'postmarketHigh',
  'postmarketLow',
  'postmarketChange',
  'analystRating',
] as const;

const finite = (value: unknown): number | undefined => {
  if (value === null || value === undefined) return undefined;
  const parsed = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(parsed) ? parsed : undefined;
};

const text = (value: unknown): string | undefined => {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
};

/**
 * Daily queued series with no compatible snapshot: the shortfall a scan reports, and the only
 * queue-derived value a base row set carries. Bound as `$1` venue, `$2` interval and `$3` the
 * compatible algo versions. `scan.ts` reads the same expression into the base-row cache identity,
 * so the identity moves exactly when this count does and not on every enqueue.
 */
export const MISSING_SNAPSHOTS_SQL = `(select count(*)::int
               from public.scanner_refresh_queue as queue
               left join public.scanner_metrics as pending_metrics
                      on pending_metrics.venue = queue.venue
                     and pending_metrics.symbol = queue.symbol
                     and pending_metrics.interval = queue.interval
              where queue.venue = $1 and queue.interval = $2
                and (pending_metrics.symbol is null
                     or not (pending_metrics.algo_version = any($3::text[]))))`;

/**
 * TradingView's `relative_volume_10d_calc`: the bar's volume over the mean of the 10 bars before it
 * (`previous_values.average_volume_10d_calc`). A row written before that key keeps its stored value,
 * whose mean includes the bar itself.
 */
const readRelativeVolume = (
  raw: Record<string, unknown>,
  metricValues: Record<string, unknown>,
): number | undefined => {
  const volume = finite(raw.volume);
  const previousAverage = finite(raw.previous_average_volume_10d);
  if (volume !== undefined && previousAverage !== undefined && previousAverage > 0) {
    return volume / previousAverage;
  }
  return finite(metricValues.relative_volume_10d_calc);
};

/**
 * What each base row stored for the session-bar overlay (`overlaySessionBar`) beyond its own
 * fields, keyed by the row object both mappers return, so it follows a row through the cache's
 * patches and leaves the row's shape, which the source shadow compares, untouched.
 */
const overlayInputsByRow = new WeakMap<ScannerRow, SessionBarOverlayInputs>();

export const sessionBarOverlayInputsOf = (row: ScannerRow): SessionBarOverlayInputs =>
  overlayInputsByRow.get(row) ?? {};

const overlayInputs = (
  previousVolume: number | undefined,
  previousAverageVolume10d: number | undefined,
  references: PeriodReferences,
): SessionBarOverlayInputs => ({
  ...(previousVolume === undefined ? {} : { previousVolume }),
  ...(previousAverageVolume10d === undefined ? {} : { previousAverageVolume10d }),
  ...references,
});

/** The closes Chg % 1W and 1M are measured from, for the daily row's own bar. */
interface PeriodReferences {
  previousWeekClose?: number;
  previousMonthClose?: number;
}

/**
 * The daily row's `previous_week_close` / `previous_month_close` (`metrics.ts`, from the daily
 * tail). A row written before those keys has neither until its next daily write.
 */
const readPeriodReferences = (metricValues: Record<string, unknown>): PeriodReferences => {
  const references: PeriodReferences = {};
  const week = finite(metricValues.previous_week_close);
  if (week !== undefined && week > 0) references.previousWeekClose = week;
  const month = finite(metricValues.previous_month_close);
  if (month !== undefined && month > 0) references.previousMonthClose = month;
  return references;
};

/** Chg % 1W and 1M at `price`, keyed as the `ScannerRow` props; absent ones omitted. */
const periodChanges = (
  price: number,
  references: PeriodReferences,
): { changePercent1w?: number; changePercent1m?: number } => {
  const changes: { changePercent1w?: number; changePercent1m?: number } = {};
  const week = periodChangePercent(price, references.previousWeekClose);
  if (week !== undefined) changes.changePercent1w = week;
  const month = periodChangePercent(price, references.previousMonthClose);
  if (month !== undefined) changes.changePercent1m = month;
  return changes;
};

export interface BaseRowsResult {
  rows: ScannerRow[];
  /** Older rows in this exact result whose price extremes were withheld during rollout. */
  upgrading: number;
  /**
   * Which of those rows they were. A delta read sees only the symbols that moved, so the caller
   * cannot recount the universe from `upgrading` alone -- it carries the set forward and adds or
   * removes the symbols this read actually returned.
   */
  upgradingSymbols: string[];
  /** Daily queued series with no compatible snapshot, counted in the same database snapshot. */
  missing: number;
  /** Highest `updated_at` across the snapshot, used as the cache watermark. */
  watermark: string | null;
  asOf: number | null;
}

/**
 * Every symbol in the venue's snapshot at the default timeframe, joined to its fundamentals.
 *
 * A symbol with no fundamentals row still appears: its classification and valuation fields are
 * simply absent, which is what the filters already treat as "does not match" for those fields.
 * Dropping it instead would let a fundamentals outage silently shrink the technical universe. Its
 * market comes from the symbol directory when that lists it, which covers funds and receipts.
 */
/**
 * `since` narrows the read to the rows written at or after that stamp, for the incremental refresh in
 * `scan.ts`. It rides `scanner_metrics_watermark_idx (venue, interval, updated_at desc)`, so a
 * rebuild's batch costs an index range scan instead of the whole universe. The projection, the
 * joins and the queue count are deliberately identical either way: a delta row must map to exactly
 * the row a full read would have produced, or the merged set would disagree with itself.
 *
 * The bound is inclusive on purpose. `updated_at` has microsecond resolution and a worker batch
 * shares one transaction timestamp, so an exclusive bound would silently drop a row written in the
 * same batch as the one that set the stamp. Re-reading the boundary rows is the cheap side.
 */
export const loadScannerBaseRows = async (
  db: DbQueryExecutor,
  venue: Venue,
  algoVersion: string,
  since?: string | null,
): Promise<BaseRowsResult> => {
  const interval = SCANNER_TIMEFRAME_TO_INTERVAL[SCANNER_DEFAULT_INDICATOR_TIMEFRAME] ?? '1d';
  const result = await db.query(
    `select metrics.symbol,
            metrics.algo_version,
            metrics.as_of,
            metrics.close,
            metrics.high,
            metrics.low,
            metrics.volume,
            metrics.previous_values ->> 'volume' as previous_volume,
            metrics.previous_values ->> 'average_volume_10d_calc' as previous_average_volume_10d,
            metrics.quote_volume,
            metrics.values as metric_values,
            metrics.updated_at,
            ${MISSING_SNAPSHOTS_SQL} as missing_snapshots,
            fundamentals.name,
            coalesce(nullif(fundamentals.market, ''), directory.exchange) as market,
            fundamentals.currency,
            fundamentals.sector,
            fundamentals.industry,
            fundamentals.country,
            fundamentals.icon_url,
            fundamentals.index_ids,
            fundamentals.earnings_next_date,
            fundamentals.earnings_date,
            fundamentals.values as fundamental_values,
            directory.instrument_type,
            directory.home_exchange,
            directory.listings_fetched_at is not null as listings_checked
       from public.scanner_metrics as metrics
       left join public.scanner_fundamentals as fundamentals
              on fundamentals.symbol = metrics.symbol
       -- Fundamentals cover the instrument types fetchFundamentals requests (the TradingView Stock
       -- Screener set). The directory supplies the exchange for every other listing; without it
       -- they reached the filters with no market at all.
       left join public.symbol_directory as directory
              on directory.symbol = metrics.symbol and metrics.venue = 'stocks'
      where metrics.venue = $1
        and metrics.interval = $2
        and metrics.algo_version = any($3::text[])${
          since ? '\n        and metrics.updated_at >= $4::timestamptz' : ''
        }`,
    since
      ? [venue, interval, scannerCompatibleAlgoVersions(algoVersion), since]
      : [venue, interval, scannerCompatibleAlgoVersions(algoVersion)],
  );

  let watermark: string | null = null;
  let asOf: number | null = null;
  let upgrading = 0;
  const upgradingSymbols: string[] = [];
  const first = result.rows[0] as { missing_snapshots?: number } | undefined;
  const missing = Number(first?.missing_snapshots ?? 0);
  const assetGroup = venue === 'indices' ? 'indices' : 'stocks';
  const idPrefix = venue === 'indices' ? 'INDEX:' : 'STOCK:';

  const rows = (result.rows as Array<Record<string, unknown>>).map((raw): ScannerRow => {
    const symbol = String(raw.symbol);
    // Only rows whose extremes are withheld below: an additive rebuild must not refuse the New
    // high / New low filters it keeps serving.
    if (!SCANNER_ACCURATE_EXTREME_VERSIONS.includes(String(raw.algo_version))) {
      upgrading += 1;
      upgradingSymbols.push(symbol);
    }
    const metricValues = (raw.metric_values ?? {}) as Record<string, unknown>;
    const fundamentalValues = (raw.fundamental_values ?? {}) as Record<string, unknown>;
    const price = finite(raw.close) ?? 0;
    const volume = finite(raw.volume) ?? 0;
    const updatedAt = raw.updated_at instanceof Date ? raw.updated_at.toISOString() : String(raw.updated_at ?? '');
    if (!watermark || updatedAt > watermark) watermark = updatedAt;
    const rowAsOf = finite(raw.as_of) ?? null;
    if (rowAsOf !== null && (asOf === null || rowAsOf > asOf)) asOf = rowAsOf;

    const technicals: Record<string, number> = {};
    for (const column of BASE_TECHNICAL_COLUMNS) {
      // Compatible versions retain the same base indicators, but a row written before the
      // extremes were corrected may hold none, or the former fixed-day month windows. Held back
      // by the version that wrote them rather than by "not the newest": an additive rebuild must
      // not take the New high / New low filters dark for its whole duration.
      if (
        !SCANNER_ACCURATE_EXTREME_VERSIONS.includes(String(raw.algo_version)) &&
        SCANNER_EXTREME_COLUMNS.includes(column)
      )
        continue;
      const value =
        column === 'relative_volume_10d_calc'
          ? readRelativeVolume(raw, metricValues)
          : finite(metricValues[column]);
      if (value !== undefined) technicals[column] = value;
    }

    const row: ScannerRow = {
      // The lake key as stored, so the chart opens the series this row was scanned from. `BRK.B`
      // and `BRK-B` are separate lake keys and rows; the dot form is the one Alpaca serves, and
      // Yahoo has no `AAC-U` (units are `AAC-UN`) or `F5SIE-DE` (exchange suffixes keep the dot).
      id: `${idPrefix}${symbol}`,
      symbol,
      name: text(raw.name) ?? symbol,
      assetGroup,
      venue,
      market: text(raw.market) ?? '',
      currency: text(raw.currency) ?? 'USD',
      price,
      ...(rowAsOf === null ? {} : { asOf: rowAsOf }),
      change: finite(metricValues.change_abs) ?? 0,
      changePercent: finite(metricValues.change) ?? 0,
      high: finite(raw.high) ?? 0,
      low: finite(raw.low) ?? 0,
      volume,
      quoteVolume: finite(raw.quote_volume) ?? price * volume,
      technicals,
    };

    // Optional props are collected separately and merged, so a value that is genuinely absent stays
    // absent rather than becoming an explicit `undefined` the filters would have to special-case.
    const optional: Record<string, unknown> = {};
    const indexIds = Array.isArray(raw.index_ids) ? raw.index_ids.map(String).filter(Boolean) : [];
    if (indexIds.length > 0) optional.indexIds = indexIds;
    const iconUrl = text(raw.icon_url);
    if (iconUrl) optional.iconUrl = iconUrl;
    for (const key of ['sector', 'industry', 'country'] as const) {
      const value = text(raw[key]);
      if (value !== undefined) optional[key] = value;
    }
    const listingType = resolveScannerListingType(raw);
    if (listingType !== undefined) optional.listingType = listingType;
    for (const [prop, key] of BASE_METRIC_FIELDS) {
      const value =
        prop === 'relativeVolume10d' ? readRelativeVolume(raw, metricValues) : finite(metricValues[key]);
      if (value !== undefined) optional[prop] = value;
    }
    // The absolute moves are read off the bars the snapshot stored, so they need no metric key and no
    // rebuild. A missing or zero open gives no change from open, as for `change_from_open`; a zero
    // previous volume has no percentage, as upstream.
    const close = finite(raw.close);
    const open = finite(metricValues.open);
    if (close !== undefined && open !== undefined && open > 0) optional.changeFromOpen = close - open;
    const lastVolume = finite(raw.volume);
    const previousVolume = finite(raw.previous_volume);
    if (lastVolume !== undefined && previousVolume !== undefined) {
      optional.volumeChange = lastVolume - previousVolume;
      if (previousVolume > 0) {
        optional.volumeChangePercent = ((lastVolume - previousVolume) / previousVolume) * 100;
      }
    }
    const references = readPeriodReferences(metricValues);
    Object.assign(optional, periodChanges(price, references));
    for (const prop of FUNDAMENTAL_FIELDS) {
      const value = finite(fundamentalValues[prop]);
      if (value !== undefined) optional[prop] = value;
    }
    const earningsNextDate = finite(raw.earnings_next_date);
    if (earningsNextDate !== undefined) optional.earningsNextDate = earningsNextDate;
    const earningsDate = finite(raw.earnings_date);
    if (earningsDate !== undefined) optional.earningsDate = earningsDate;

    const mapped = Object.assign(row, optional);
    overlayInputsByRow.set(
      mapped,
      overlayInputs(previousVolume, finite(raw.previous_average_volume_10d), references),
    );
    return mapped;
  });

  return { rows, watermark, asOf, upgrading, upgradingSymbols, missing };
};

/*
 * The same base rows read per source: the snapshot, the fundamentals and the directory each by
 * their own statement, joined in `composeScannerRow`. `scan.ts` holds each part under its own stamp,
 * so a fundamentals refresh re-reads the fundamentals table and not the ~25,000 snapshot documents.
 *
 * `loadScannerBaseRows` above stays as it is: it is the path with `SCANNER_BASE_ROWS_BY_SOURCE=0`
 * and the oracle the shadow comparison checks this path against, so the two share no mapping code.
 * The functions below copy its expressions; the characterization tests hold them equal.
 */

/** The `scanner_metrics` part of a base row, as `loadScannerBaseRows` maps it. */
export interface MetricsBaseRow {
  symbol: string;
  algoVersion: string;
  updatedAt: string;
  asOf: number | null;
  price: number;
  volume: number;
  high: number;
  low: number;
  quoteVolume: number;
  change: number;
  changePercent: number;
  technicals: Record<string, number>;
  /** The `BASE_METRIC_FIELDS` values present, in that array's order. */
  metricProps: Array<readonly [string, number]>;
  changeFromOpen?: number;
  volumeChange?: number;
  volumeChangePercent?: number;
  /** `previous_values`' volume and 10-bar mean, for the session-bar overlay. */
  previousVolume?: number;
  previousAverageVolume10d?: number;
  /** The closes the two props below are measured from (`readPeriodReferences`). */
  previousWeekClose?: number;
  previousMonthClose?: number;
  changePercent1w?: number;
  changePercent1m?: number;
}

/**
 * What a `symbol_directory` row says about its listing. A receipt is named by its type alone. An
 * ordinary share needs a pass that read the global listing table: until one has, it is neither
 * dual-listed nor US only, and the Listing type filter leaves it out instead of guessing.
 */
export const resolveScannerListingType = (raw: {
  instrument_type?: unknown;
  home_exchange?: unknown;
  listings_checked?: unknown;
}): ScannerListingType | undefined => {
  if (raw.instrument_type === 'dr') return 'Depositary receipt';
  if (raw.instrument_type !== 'stock' || raw.listings_checked !== true) return undefined;
  return text(raw.home_exchange) === undefined ? 'US listing only' : 'Dual-listed';
};

/** The `symbol_directory` part of a base row, as `loadScannerBaseRows` maps it. */
export interface DirectoryBaseRow {
  exchange: string | null;
  listingType: ScannerListingType | undefined;
}

/** The `scanner_fundamentals` part of a base row, as `loadScannerBaseRows` maps it. */
export interface FundamentalsBaseRow {
  name: string | undefined;
  /** The stored string, untrimmed: the SQL falls back to the exchange only on exactly `''`. */
  market: string | null;
  currency: string | undefined;
  indexIds: string[];
  iconUrl: string | undefined;
  sector: string | undefined;
  industry: string | undefined;
  country: string | undefined;
  /** The `FUNDAMENTAL_FIELDS` values present, in that array's order. */
  fundamentalProps: Array<readonly [string, number]>;
  earningsNextDate: number | undefined;
  earningsDate: number | undefined;
}

export const toMetricsBaseRow = (raw: Record<string, unknown>): MetricsBaseRow => {
  const symbol = String(raw.symbol);
  const algoVersion = String(raw.algo_version);
  const metricValues = (raw.metric_values ?? {}) as Record<string, unknown>;
  const price = finite(raw.close) ?? 0;
  const volume = finite(raw.volume) ?? 0;
  const updatedAt = raw.updated_at instanceof Date ? raw.updated_at.toISOString() : String(raw.updated_at ?? '');

  const technicals: Record<string, number> = {};
  for (const column of BASE_TECHNICAL_COLUMNS) {
    if (!SCANNER_ACCURATE_EXTREME_VERSIONS.includes(algoVersion) && SCANNER_EXTREME_COLUMNS.includes(column)) {
      continue;
    }
    const value =
      column === 'relative_volume_10d_calc'
        ? readRelativeVolume(raw, metricValues)
        : finite(metricValues[column]);
    if (value !== undefined) technicals[column] = value;
  }

  const metricProps: Array<readonly [string, number]> = [];
  for (const [prop, key] of BASE_METRIC_FIELDS) {
    const value =
      prop === 'relativeVolume10d' ? readRelativeVolume(raw, metricValues) : finite(metricValues[key]);
    if (value !== undefined) metricProps.push([prop, value]);
  }

  const row: MetricsBaseRow = {
    symbol,
    algoVersion,
    updatedAt,
    asOf: finite(raw.as_of) ?? null,
    price,
    volume,
    high: finite(raw.high) ?? 0,
    low: finite(raw.low) ?? 0,
    quoteVolume: finite(raw.quote_volume) ?? price * volume,
    change: finite(metricValues.change_abs) ?? 0,
    changePercent: finite(metricValues.change) ?? 0,
    technicals,
    metricProps,
  };
  const close = finite(raw.close);
  const open = finite(metricValues.open);
  if (close !== undefined && open !== undefined && open > 0) row.changeFromOpen = close - open;
  const lastVolume = finite(raw.volume);
  const previousVolume = finite(raw.previous_volume);
  if (lastVolume !== undefined && previousVolume !== undefined) {
    row.volumeChange = lastVolume - previousVolume;
    if (previousVolume > 0) {
      row.volumeChangePercent = ((lastVolume - previousVolume) / previousVolume) * 100;
    }
  }
  if (previousVolume !== undefined) row.previousVolume = previousVolume;
  const previousAverageVolume10d = finite(raw.previous_average_volume_10d);
  if (previousAverageVolume10d !== undefined) row.previousAverageVolume10d = previousAverageVolume10d;
  const references = readPeriodReferences(metricValues);
  Object.assign(row, references, periodChanges(price, references));
  return row;
};

export const toFundamentalsBaseRow = (raw: Record<string, unknown>): FundamentalsBaseRow => {
  const fundamentalValues = (raw.fundamental_values ?? {}) as Record<string, unknown>;
  const fundamentalProps: Array<readonly [string, number]> = [];
  for (const prop of FUNDAMENTAL_FIELDS) {
    const value = finite(fundamentalValues[prop]);
    if (value !== undefined) fundamentalProps.push([prop, value]);
  }
  return {
    name: text(raw.name),
    market: typeof raw.market === 'string' ? raw.market : null,
    currency: text(raw.currency),
    indexIds: Array.isArray(raw.index_ids) ? raw.index_ids.map(String).filter(Boolean) : [],
    iconUrl: text(raw.icon_url),
    sector: text(raw.sector),
    industry: text(raw.industry),
    country: text(raw.country),
    fundamentalProps,
    earningsNextDate: finite(raw.earnings_next_date),
    earningsDate: finite(raw.earnings_date),
  };
};

/**
 * The row `loadScannerBaseRows` returns for the same three rows, key for key and in the same key
 * order. `fundamentals` is undefined for a symbol with no fundamentals row (the left join's nulls).
 * `directory` is the symbol's directory row, applied only to stocks as the join condition does.
 * Its exchange is used only when the fundamentals market is absent or exactly `''`, as
 * `coalesce(nullif(market, ''), exchange)`.
 */
export const composeScannerRow = (
  venue: Venue,
  metrics: MetricsBaseRow,
  fundamentals: FundamentalsBaseRow | undefined,
  directory: DirectoryBaseRow | undefined,
): ScannerRow => {
  const symbol = metrics.symbol;
  const stockDirectory = venue === 'stocks' ? directory : undefined;
  const market =
    fundamentals?.market != null && fundamentals.market !== ''
      ? fundamentals.market
      : stockDirectory?.exchange;
  const row: ScannerRow = {
    id: `${venue === 'indices' ? 'INDEX:' : 'STOCK:'}${symbol}`,
    symbol,
    name: fundamentals?.name ?? symbol,
    assetGroup: venue === 'indices' ? 'indices' : 'stocks',
    venue,
    market: text(market) ?? '',
    currency: fundamentals?.currency ?? 'USD',
    price: metrics.price,
    ...(metrics.asOf === null ? {} : { asOf: metrics.asOf }),
    change: metrics.change,
    changePercent: metrics.changePercent,
    high: metrics.high,
    low: metrics.low,
    volume: metrics.volume,
    quoteVolume: metrics.quoteVolume,
    technicals: metrics.technicals,
  };

  // The optional props in the order the mapper above adds them: classification, metric props, the
  // absolute moves, fundamental props, earnings dates.
  const optional: Record<string, unknown> = {};
  if (fundamentals) {
    if (fundamentals.indexIds.length > 0) optional.indexIds = [...fundamentals.indexIds];
    if (fundamentals.iconUrl) optional.iconUrl = fundamentals.iconUrl;
    for (const key of ['sector', 'industry', 'country'] as const) {
      const value = fundamentals[key];
      if (value !== undefined) optional[key] = value;
    }
  }
  if (stockDirectory?.listingType !== undefined) optional.listingType = stockDirectory.listingType;
  for (const [prop, value] of metrics.metricProps) optional[prop] = value;
  if (metrics.changeFromOpen !== undefined) optional.changeFromOpen = metrics.changeFromOpen;
  if (metrics.volumeChange !== undefined) optional.volumeChange = metrics.volumeChange;
  if (metrics.volumeChangePercent !== undefined) optional.volumeChangePercent = metrics.volumeChangePercent;
  if (metrics.changePercent1w !== undefined) optional.changePercent1w = metrics.changePercent1w;
  if (metrics.changePercent1m !== undefined) optional.changePercent1m = metrics.changePercent1m;
  if (fundamentals) {
    for (const [prop, value] of fundamentals.fundamentalProps) optional[prop] = value;
    if (fundamentals.earningsNextDate !== undefined) optional.earningsNextDate = fundamentals.earningsNextDate;
    if (fundamentals.earningsDate !== undefined) optional.earningsDate = fundamentals.earningsDate;
  }
  const composed = Object.assign(row, optional);
  overlayInputsByRow.set(
    composed,
    overlayInputs(metrics.previousVolume, metrics.previousAverageVolume10d, {
      ...(metrics.previousWeekClose === undefined ? {} : { previousWeekClose: metrics.previousWeekClose }),
      ...(metrics.previousMonthClose === undefined ? {} : { previousMonthClose: metrics.previousMonthClose }),
    }),
  );
  return composed;
};

export interface MetricsRowsResult {
  rows: MetricsBaseRow[];
  /** As `BaseRowsResult.upgradingSymbols`: the rows in this read whose extremes are withheld. */
  upgradingSymbols: string[];
  /** Daily queued series with no compatible snapshot, counted in the same database snapshot. */
  missing: number;
  asOf: number | null;
}

/**
 * The snapshot part of `loadScannerBaseRows`: the same projection, predicate, `since` bound and
 * queue count, without the two joins.
 */
export const loadScannerMetricsRows = async (
  db: DbQueryExecutor,
  venue: Venue,
  algoVersion: string,
  since?: string | null,
): Promise<MetricsRowsResult> => {
  const interval = SCANNER_TIMEFRAME_TO_INTERVAL[SCANNER_DEFAULT_INDICATOR_TIMEFRAME] ?? '1d';
  const result = await db.query(
    `select metrics.symbol,
            metrics.algo_version,
            metrics.as_of,
            metrics.close,
            metrics.high,
            metrics.low,
            metrics.volume,
            metrics.previous_values ->> 'volume' as previous_volume,
            metrics.previous_values ->> 'average_volume_10d_calc' as previous_average_volume_10d,
            metrics.quote_volume,
            metrics.values as metric_values,
            metrics.updated_at,
            ${MISSING_SNAPSHOTS_SQL} as missing_snapshots
       from public.scanner_metrics as metrics
      where metrics.venue = $1
        and metrics.interval = $2
        and metrics.algo_version = any($3::text[])${
          since ? '\n        and metrics.updated_at >= $4::timestamptz' : ''
        }`,
    since
      ? [venue, interval, scannerCompatibleAlgoVersions(algoVersion), since]
      : [venue, interval, scannerCompatibleAlgoVersions(algoVersion)],
  );
  const first = result.rows[0] as { missing_snapshots?: number } | undefined;
  const upgradingSymbols: string[] = [];
  let asOf: number | null = null;
  const rows = (result.rows as Array<Record<string, unknown>>).map((raw) => {
    const row = toMetricsBaseRow(raw);
    if (!SCANNER_ACCURATE_EXTREME_VERSIONS.includes(row.algoVersion)) upgradingSymbols.push(row.symbol);
    if (row.asOf !== null && (asOf === null || row.asOf > asOf)) asOf = row.asOf;
    return row;
  });
  return { rows, upgradingSymbols, missing: Number(first?.missing_snapshots ?? 0), asOf };
};

/**
 * The tables the first scan after a start reads before it can answer: `scanner_metrics` (the
 * identity read's indexes, the full read's heap and TOAST), `scanner_fundamentals` and
 * `symbol_directory` (each scanned whole). Each comes with its TOAST table, the TOAST index and its
 * own indexes, found through the catalog: TOAST names (`pg_toast.pg_toast_<oid>`) differ between
 * databases. A missing table fails the cast, so a renamed one cannot drop out unnoticed.
 */
const BASE_ROW_RELATIONS_SQL = `with base_table as (
          select tables.oid, tables.reltoastrelid, names.ordinal
            from unnest('{public.scanner_metrics,public.scanner_fundamentals,public.symbol_directory}'::regclass[])
                 with ordinality as names(relation, ordinal)
            join pg_class as tables on tables.oid = names.relation
        )
        select parts.relation::regclass as relation
          from (
            select base_table.oid as relation, base_table.ordinal, 1 as part from base_table
            union all
            select base_table.reltoastrelid, base_table.ordinal, 2
              from base_table
             where base_table.reltoastrelid <> 0
            union all
            select toast_index.indexrelid, base_table.ordinal, 3
              from base_table
              join pg_index as toast_index on toast_index.indrelid = base_table.reltoastrelid
            union all
            select table_index.indexrelid, base_table.ordinal, 4
              from base_table
              join pg_index as table_index on table_index.indrelid = base_table.oid
          ) as parts
         order by parts.ordinal, parts.part`;

/**
 * Reads the base-row relations (`BASE_ROW_RELATIONS_SQL`) whole into shared buffers, in file
 * order, with `extensions.pg_prewarm` (migration 064). Returns the blocks read.
 *
 * On a cold disk every block a read fetches one at a time is a seek:
 * - 2026-12-16: the full metrics read fetched each row's JSONB from the TOAST table in row order,
 *   875 s for 29,816 blocks, while the data disk answered sequential reads at about 55 MB/s.
 * - 2026-12-19, with only `scanner_metrics` warmed (708 MB in 70 s): the identity read before the
 *   warm-up took 52 s, and the fundamentals read after it 177 s for 46,187 blocks of a 394 MB heap.
 *
 * Two passes, each bounded by `timeoutMs`:
 * - `prefetch` asks the kernel for every block at once, so the disk serves long sequential runs
 *   even while other services keep it busy. Builds without `posix_fadvise` refuse it.
 * - `buffer` then loads the blocks into shared buffers.
 *
 * Each pass is one multi-statement query, so it runs in an implicit transaction. `set local`
 * therefore bounds only that pass and ends with it, even when the pass fails.
 */
export const prewarmBaseRowRelations = async (
  db: DbQueryExecutor,
  timeoutMs: number,
): Promise<number> => {
  const pass = async (mode: 'prefetch' | 'buffer'): Promise<number> => {
    // pg answers a multi-statement query with one result per statement.
    const result: unknown = await db.query(
      `set local statement_timeout = ${Math.max(1, Math.trunc(timeoutMs))};
       select coalesce(sum(extensions.pg_prewarm(relation, '${mode}')), 0)::bigint as blocks
         from (${BASE_ROW_RELATIONS_SQL}) as relations`,
    );
    const last = (Array.isArray(result) ? result.at(-1) : result) as
      | { rows?: Array<{ blocks?: unknown }> }
      | undefined;
    return Number(last?.rows?.[0]?.blocks ?? 0);
  };
  // The buffer pass alone still warms the tables; it only reads one readahead window at a time.
  await pass('prefetch').catch(() => 0);
  return pass('buffer');
};

/** Every fundamentals row, keyed by symbol (the table's primary key). */
export const loadScannerFundamentalsRows = async (
  db: DbQueryExecutor,
): Promise<Map<string, FundamentalsBaseRow>> => {
  const result = await db.query(
    `select symbol, name, market, currency, sector, industry, country, icon_url, index_ids,
            earnings_next_date, earnings_date, values as fundamental_values
       from public.scanner_fundamentals`,
  );
  return new Map(
    (result.rows as Array<Record<string, unknown>>).map((raw) => [
      String(raw.symbol),
      toFundamentalsBaseRow(raw),
    ]),
  );
};

/** Every directory row a base row reads, keyed by symbol (the table's primary key). */
export const loadScannerDirectoryRows = async (
  db: DbQueryExecutor,
): Promise<Map<string, DirectoryBaseRow>> => {
  const result = await db.query(
    `select symbol, exchange, instrument_type, home_exchange,
            listings_fetched_at is not null as listings_checked
       from public.symbol_directory`,
  );
  return new Map(
    (result.rows as Array<Record<string, unknown>>).map((raw) => [
      String(raw.symbol),
      {
        exchange: typeof raw.exchange === 'string' ? raw.exchange : null,
        listingType: resolveScannerListingType(raw),
      },
    ]),
  );
};

/** A dynamic technical column decomposed into where its value actually lives. */
export interface TechnicalColumnRequest {
  /** The column name as the app writes it, e.g. `SMA50|60`. */
  column: string;
  interval: SnapshotInterval;
  /** The bare metric key inside that interval's row, e.g. `SMA50`. */
  key: string;
  /** Offset columns (`SMA50[1]`) read the previous settled bar. */
  previous: boolean;
  /** True when the timeframe or the offset is not one the snapshot writes, so it cannot be served. */
  unsupported: boolean;
}

const COLUMN_PATTERN = /^(?<key>.+?)(?<offset>\[\d+\])?(?:\|(?<timeframe>[^|]+))?$/;

/**
 * Splits an app-side column name into the snapshot row and key that hold it. The app builds these
 * names with `scannerIndicatorColumn()`, and the snapshot writes the same bare keys, so this is a
 * decomposition rather than a translation table that could fall out of step.
 */
export const parseTechnicalColumn = (column: string): TechnicalColumnRequest => {
  const match = COLUMN_PATTERN.exec(column);
  const bareKey = match?.groups?.key ?? column;
  const offset = match?.groups?.offset;
  const timeframe = match?.groups?.timeframe ?? SCANNER_DEFAULT_INDICATOR_TIMEFRAME;
  const isSessionCandlestick =
    (timeframe === '120' || timeframe === '240') && bareKey.startsWith('Candle.');
  // Candle patterns on session-anchored 2h and 4h bars are suffixed keys on the `1h` row. Every
  // other `120` column reads the derived `2h` row, and every other `240` one the native 4h row,
  // whose UTC-aligned buckets differ from the session's.
  const interval = isSessionCandlestick ? '1h' : SCANNER_TIMEFRAME_TO_INTERVAL[timeframe];
  const key = isSessionCandlestick ? `${bareKey}|${timeframe}` : bareKey;
  return {
    column,
    interval: interval ?? '1d',
    key,
    // Only `[1]` is ever generated: the cross conditions are the sole readers of an offset, and
    // they compare the current bar with the one before it.
    previous: offset === '[1]',
    unsupported: interval === undefined || (offset !== undefined && offset !== '[1]'),
  };
};

export interface TechnicalsResult {
  /** symbol -> column -> value, in the app's own column key space. */
  bySymbol: Record<string, Record<string, number>>;
  /** Columns this snapshot cannot serve, so the caller can fail closed rather than under-match. */
  unsupported: string[];
  /**
   * interval -> the symbols that have a snapshot row there at all, values or not.
   *
   * An interval the snapshot maintains is still sparse across symbols: a stock with no native
   * weekly series has no `1w` row, so it can never carry a weekly key. That is permanent, and it
   * reads identically to "the key has not been written yet" if all a caller has is a missing
   * value. This set is what separates the two, so a coverage count can be taken over the rows
   * that could actually gain the value rather than over the whole daily universe.
   */
  symbolsByInterval: Map<SnapshotInterval, Set<string>>;
}

/**
 * The dynamic technical columns one query names, for one venue. Replaces the second upstream scan.
 *
 * Columns are grouped by the interval that holds them, so a query mixing daily and hourly
 * conditions costs one read per interval rather than one per column.
 */
export const loadScannerTechnicals = async (
  db: DbQueryExecutor,
  venue: Venue,
  columns: readonly string[],
  algoVersion: string,
  maintainedIntervals: readonly string[],
): Promise<TechnicalsResult> => {
  const bySymbol: Record<string, Record<string, number>> = {};
  const unsupported: string[] = [];
  const symbolsByInterval = new Map<SnapshotInterval, Set<string>>();
  if (columns.length === 0) return { bySymbol, unsupported, symbolsByInterval };

  const byInterval = new Map<SnapshotInterval, TechnicalColumnRequest[]>();
  for (const column of columns) {
    const request = parseTechnicalColumn(column);
    if (request.unsupported || !maintainedIntervals.includes(request.interval)) {
      unsupported.push(column);
      continue;
    }
    const group = byInterval.get(request.interval) ?? [];
    group.push(request);
    byInterval.set(request.interval, group);
  }

  for (const [interval, requests] of byInterval) {
    // Only the named keys are projected, as parameterized jsonb extractions rather than whole
    // documents: a snapshot row carries over a hundred metrics and a query names at most sixteen,
    // so selecting `values` wholesale would move two orders of magnitude more data than the scan
    // can use. The key is a bound parameter, never interpolated.
    const params: unknown[] = [venue, interval, scannerCompatibleAlgoVersions(algoVersion)];
    const candlestickGuard = requests.some((request) => request.key.startsWith('Candle.'))
      ? `algo_version = any($${params.push(SCANNER_ACCURATE_CANDLESTICK_VERSIONS)}::text[])`
      : null;
    const projections = requests.map((request, index) => {
      params.push(request.key);
      const source = request.previous ? 'previous_values' : 'values';
      const stored = `${source} ->> $${params.length}`;
      // Relative volume on TradingView's definition, as `readRelativeVolume` reads the daily one:
      // over the mean of the 10 bars before the bar, while the row carries it. The previous bar's
      // (`[1]`) needs the mean before that bar, which no row stores, so it stays as stored.
      const value =
        request.key === 'relative_volume_10d_calc' && !request.previous
          ? `coalesce(((values ->> 'volume')::float8
                       / nullif((previous_values ->> 'average_volume_10d_calc')::float8, 0))::text,
                      ${stored})`
          : stored;
      return request.key.startsWith('Candle.')
        ? `case when ${candlestickGuard} then ${value} end as "c${index}"`
        : `${value} as "c${index}"`;
    });
    const result = await db.query(
      `select symbol, ${projections.join(', ')}
         from public.scanner_metrics
        where venue = $1 and interval = $2 and algo_version = any($3::text[])`,
      params,
    );
    const present = new Set<string>();
    symbolsByInterval.set(interval, present);
    for (const raw of result.rows as Array<Record<string, unknown>>) {
      const symbol = String(raw.symbol);
      // Before the value check on purpose: a row whose projections are all null is a series the
      // snapshot maintains and has not yet written this key for -- exactly the row a sweep is
      // supposed to fill. Counting presence by value would hide it among the symbols that have no
      // series here at all, which is the one distinction this set exists to make.
      present.add(symbol);
      let target: Record<string, number> | undefined;
      requests.forEach((request, index) => {
        const value = finite(raw[`c${index}`]);
        if (value === undefined) return;
        target ??= bySymbol[symbol] ??= {};
        target[request.column] = value;
      });
    }
  }

  return { bySymbol, unsupported, symbolsByInterval };
};
