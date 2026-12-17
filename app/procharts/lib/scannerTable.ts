import {
  SCANNER_INDICATOR_TIMEFRAMES,
  SCANNER_MAX_SUPERTREND_AGE,
  SCANNER_TIMEFRAME_PERCENT_FIELDS,
  SCANNER_VOLUME_LEVEL_FIELDS,
  collectScannerSupertrendRequests,
  formatScannerVolumeLevelStrength,
  isScannerLevelField,
  parseScannerPriceRangeColumn,
  resolveScannerLevelValue,
  resolveScannerPriceRange,
  resolveScannerSupertrendAge,
  resolveScannerSupertrendDirection,
  resolveScannerVolumeLevelStrength,
  scannerFilterIdentity,
  scannerPriceRangePeriods,
  scannerSupertrendAgeColumn,
  scannerSupertrendDirectionColumn,
  scannerTimeframePercentColumn,
  scannerVolumeLevelStrengthColumn,
  scannerVolumeLevelStrengthField,
  type ScannerAssetGroup,
  type ScannerFieldFilter,
  type ScannerLevelField,
  type ScannerPriceRangeColumn,
  type ScannerRow,
  type ScannerSort,
  type ScannerSupertrendColumn,
  type ScannerTimeframePercentColumn,
  type ScannerVolumeLevelStrengthColumn,
} from '@/lib/scanner';
import { MINUS_SIGN } from '@/lib/financial-number-format';

export const SCANNER_ASSET_LABELS: Record<ScannerAssetGroup, string> = {
  stocks: 'Stocks',
  indices: 'Indices',
  spot: 'Spot crypto',
  futures: 'Perpetual futures',
};

export const SCANNER_TABLE_VALUE_FORMATS = [
  'analyst',
  'change',
  'compact',
  'compactCurrency',
  'levelStrength',
  'percent',
  'perShare',
  'price',
  'ratio',
  'text',
  'trendAge',
  'trendDirection',
] as const;

export type ScannerTableValueFormat = (typeof SCANNER_TABLE_VALUE_FORMATS)[number];

export interface ScannerTableColumn {
  key:
    | keyof ScannerRow
    | ScannerLevelField
    | ScannerVolumeLevelStrengthColumn
    | ScannerSupertrendColumn
    | ScannerTimeframePercentColumn
    | ScannerPriceRangeColumn;
  label: string;
  sublabel?: string;
  format: ScannerTableValueFormat;
  numeric?: boolean;
  sort?: ScannerSort;
  tone?: 'analyst' | 'change';
  /** Reads a value that is not a direct ScannerRow property. */
  resolve?: (row: ScannerRow) => number | undefined;
  /** Reconnects a serialized S/R column to the filter that resolves its value. */
  levelFilterIdentity?: string;
}

export interface ScannerExportColumn {
  key: string;
  label: string;
  sublabel?: string;
  format: ScannerTableValueFormat;
  levelFilterIdentity?: string;
}

const SCANNER_EXPORT_COLUMN_KEYS = [
  'analystRating',
  'assetGroup',
  'change',
  'changePercent',
  'changePercent1m',
  'changePercent1w',
  'country',
  'dividendPerShare',
  'dividendYield',
  'ema20',
  'ema50',
  'enterpriseValue',
  'epsDiluted',
  'epsGrowth',
  'evToEbitda',
  'gapPercent',
  'grossMargin',
  'grossProfit',
  'grossProfitGrowth',
  'high',
  'listingType',
  'low',
  'macd',
  'market',
  'marketCap',
  'name',
  'netIncome',
  'netIncomeGrowth',
  'netMargin',
  'operatingMargin',
  'payoutRatio',
  'pegRatio',
  'peRatio',
  'performance1m',
  'performance1w',
  'performance1y',
  'performance3m',
  'performance6m',
  'performanceYtd',
  'postmarketChangePercent',
  'postmarketPrice',
  'postmarketVolume',
  'premarketChangePercent',
  'premarketGapPercent',
  'premarketPrice',
  'premarketVolume',
  'price',
  'priceToBook',
  'priceToFreeCashFlow',
  'priceToSales',
  'quoteVolume',
  'relativeVolume10d',
  'revenueGrowth',
  'roa',
  'roe',
  'roic',
  'rsi',
  'sma20',
  'sma50',
  'sma200',
  'srResistanceDistance',
  'srSupportDistance',
  'srVolumeResistanceDistance',
  'srVolumeSupportDistance',
  'srMultiTimeframeResistanceDistance',
  'srMultiTimeframeSupportDistance',
  'trendlineResistanceDistance',
  'trendlineSupportDistance',
  'sector',
  'symbol',
  'totalRevenue',
  'volume',
  'volumeChangePercent',
] as const satisfies ReadonlyArray<keyof ScannerRow | ScannerLevelField>;

type ScannerExportColumnKey = (typeof SCANNER_EXPORT_COLUMN_KEYS)[number];

/**
 * Export formatting is a server-owned contract. The browser may choose which visible keys to
 * include, but it cannot reinterpret provider text as a numeric cell or change report semantics.
 */
const SCANNER_EXPORT_COLUMN_FORMATS = {
  analystRating: 'analyst',
  assetGroup: 'text',
  change: 'change',
  changePercent: 'percent',
  changePercent1m: 'percent',
  changePercent1w: 'percent',
  country: 'text',
  dividendPerShare: 'perShare',
  dividendYield: 'percent',
  ema20: 'price',
  ema50: 'price',
  enterpriseValue: 'compactCurrency',
  epsDiluted: 'perShare',
  epsGrowth: 'percent',
  evToEbitda: 'ratio',
  gapPercent: 'percent',
  grossMargin: 'percent',
  grossProfit: 'compactCurrency',
  grossProfitGrowth: 'percent',
  high: 'price',
  listingType: 'text',
  low: 'price',
  macd: 'ratio',
  market: 'text',
  marketCap: 'compactCurrency',
  name: 'text',
  netIncome: 'compactCurrency',
  netIncomeGrowth: 'percent',
  netMargin: 'percent',
  operatingMargin: 'percent',
  payoutRatio: 'percent',
  pegRatio: 'ratio',
  peRatio: 'ratio',
  performance1m: 'percent',
  performance1w: 'percent',
  performance1y: 'percent',
  performance3m: 'percent',
  performance6m: 'percent',
  performanceYtd: 'percent',
  postmarketChangePercent: 'percent',
  postmarketPrice: 'price',
  postmarketVolume: 'compact',
  premarketChangePercent: 'percent',
  premarketGapPercent: 'percent',
  premarketPrice: 'price',
  premarketVolume: 'compact',
  price: 'price',
  priceToBook: 'ratio',
  priceToFreeCashFlow: 'ratio',
  priceToSales: 'ratio',
  quoteVolume: 'compactCurrency',
  relativeVolume10d: 'ratio',
  revenueGrowth: 'percent',
  roa: 'percent',
  roe: 'percent',
  roic: 'percent',
  rsi: 'ratio',
  sma20: 'price',
  sma50: 'price',
  sma200: 'price',
  srResistanceDistance: 'percent',
  srSupportDistance: 'percent',
  srVolumeResistanceDistance: 'percent',
  srVolumeSupportDistance: 'percent',
  srMultiTimeframeResistanceDistance: 'percent',
  srMultiTimeframeSupportDistance: 'percent',
  trendlineResistanceDistance: 'percent',
  trendlineSupportDistance: 'percent',
  sector: 'text',
  symbol: 'text',
  totalRevenue: 'compactCurrency',
  volume: 'compact',
  volumeChangePercent: 'percent',
} as const satisfies Record<ScannerExportColumnKey, ScannerTableValueFormat>;

/** Every validated field filter may contribute one visible S/R column. */
const MAX_EXPORT_COLUMNS = 128;
export const SCANNER_PDF_MAX_COLUMNS = 16;
const MAX_EXPORT_LABEL_LENGTH = 80;
const SCANNER_EXPORT_ROW_LIMITS = { csv: 50_000, pdf: 2_000 } as const;
const SCANNER_EXPORT_CELL_LIMITS = { csv: 2_000_000, pdf: 80_000 } as const;
const exportColumnKeys = new Set<string>(SCANNER_EXPORT_COLUMN_KEYS);
const tableValueFormats = new Set<string>(SCANNER_TABLE_VALUE_FORMATS);

const supertrendExportColumns = new Map<
  ScannerSupertrendColumn,
  Pick<ScannerTableColumn, 'format' | 'resolve'>
>();
for (const timeframe of SCANNER_INDICATOR_TIMEFRAMES) {
  const directionKey = scannerSupertrendDirectionColumn(timeframe);
  const ageKey = scannerSupertrendAgeColumn(timeframe);
  exportColumnKeys.add(directionKey);
  exportColumnKeys.add(ageKey);
  supertrendExportColumns.set(directionKey, {
    format: 'trendDirection',
    resolve: (row) => resolveScannerSupertrendDirection(row, timeframe),
  });
  supertrendExportColumns.set(ageKey, {
    format: 'trendAge',
    resolve: (row) => resolveScannerSupertrendAge(row, timeframe),
  });
}

/** A Change % or Gap % filter on a non-default timeframe contributes its own exportable column. */
const timeframePercentExportColumns = new Map<
  ScannerTimeframePercentColumn,
  Pick<ScannerTableColumn, 'format' | 'resolve'>
>();
for (const field of SCANNER_TIMEFRAME_PERCENT_FIELDS) {
  for (const timeframe of SCANNER_INDICATOR_TIMEFRAMES) {
    const percentKey = scannerTimeframePercentColumn(field, timeframe);
    if (!percentKey) continue;
    exportColumnKeys.add(percentKey);
    timeframePercentExportColumns.set(percentKey, {
      format: 'percent',
      resolve: (row) => {
        const value = row.technicals?.[percentKey];
        return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
      },
    });
  }
}

// The strength column an S/R Vol chip adds beside its distance is reconnected to that chip the
// way the distance column is, through the filter identity, because the tier floor it reads is
// the chip's own.
for (const field of SCANNER_VOLUME_LEVEL_FIELDS) {
  exportColumnKeys.add(scannerVolumeLevelStrengthColumn(field));
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const boundedLabel = (value: unknown) =>
  typeof value === 'string' && value.trim().length > 0 && value.length <= MAX_EXPORT_LABEL_LENGTH
    ? value.trim()
    : null;

export const scannerExportRowLimit = (format: 'csv' | 'pdf', columnCount: number) => {
  const safeColumnCount = Math.max(1, Math.floor(columnCount));
  return Math.min(
    SCANNER_EXPORT_ROW_LIMITS[format],
    Math.floor(SCANNER_EXPORT_CELL_LIMITS[format] / safeColumnCount),
  );
};

export const scannerColumnValue = (row: ScannerRow, column: ScannerTableColumn) => {
  if (column.resolve) return column.resolve(row);
  return column.key in row ? row[column.key as keyof ScannerRow] : undefined;
};

// Constructing an Intl.NumberFormat is one of the most expensive calls in this file, and
// every formatter below runs once per cell per row per render — a few thousand times for
// one scanner table. They are pure functions of their options, so they are built once at
// module scope, the way features/backtester/resultPresentation.ts already does it.
// `toLocaleString` has the same cost as an inline constructor, hence the price/change ones.
const PRICE_FORMATTERS: Record<number, Intl.NumberFormat> = {
  2: new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 }),
  4: new Intl.NumberFormat('en-US', { maximumFractionDigits: 4 }),
  8: new Intl.NumberFormat('en-US', { maximumFractionDigits: 8 }),
};
// A stock prints at TradingView's pricescale for US listings: two decimals from 1 up, four below.
const STOCK_PRICE_FORMATTER = new Intl.NumberFormat('en-US', {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});
const SUB_DOLLAR_STOCK_PRICE_FORMATTER = new Intl.NumberFormat('en-US', {
  minimumFractionDigits: 4,
  maximumFractionDigits: 4,
});
// Per-share amounts (EPS, dividend per share) print two decimals, as TradingView's screener does.
const PER_SHARE_FORMATTER = new Intl.NumberFormat('en-US', {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
  signDisplay: 'negative',
});
const CHANGE_FORMATTER = new Intl.NumberFormat('en-US', { maximumFractionDigits: 4 });
const COMPACT_FORMATTER = new Intl.NumberFormat('en-US', {
  notation: 'compact',
  maximumFractionDigits: 2,
});

const withCurrency = (text: string, currency: string) => `${text}${currency ? ` ${currency}` : ''}`;

const formatPrice = (value: number, row: ScannerRow) => {
  const absolute = Math.abs(value);
  if (row.assetGroup === 'stocks') {
    const formatter = absolute >= 1 ? STOCK_PRICE_FORMATTER : SUB_DOLLAR_STOCK_PRICE_FORMATTER;
    return withCurrency(formatter.format(value), row.currency);
  }
  const maximumFractionDigits = absolute >= 100 ? 2 : absolute >= 1 ? 4 : 8;
  const formatter = PRICE_FORMATTERS[maximumFractionDigits] ?? CHANGE_FORMATTER;
  return withCurrency(formatter.format(value), row.currency);
};

const formatChange = (value: number, currency: string) =>
  `${CHANGE_FORMATTER.format(value)}${currency ? ` ${currency}` : ''}`;

const formatCompact = (value: number) => COMPACT_FORMATTER.format(value);

const formatPercent = (value: number) => `${value > 0 ? '+' : ''}${value.toFixed(2)}%`;

/** TradingView's labels for its 1 to 3 recommendation mark; each lower bound is inclusive. */
const formatAnalystRating = (value: number) => {
  if (value < 1.25) return 'Strong buy';
  if (value < 1.75) return 'Buy';
  if (value < 2.25) return 'Neutral';
  if (value < 2.75) return 'Sell';
  return 'Strong sell';
};

const isMissingValue = (value: unknown) => value === undefined || value === null || value === '';

const formatScannerNumber = (value: number, row: ScannerRow, column: ScannerTableColumn) => {
  if (column.format === 'analyst') return formatAnalystRating(value);
  if (column.format === 'change') {
    return `${value > 0 ? '+' : ''}${formatChange(value, row.currency)}`;
  }
  if (column.format === 'compact') return formatCompact(value);
  if (column.format === 'compactCurrency') {
    return `${formatCompact(value)}${row.currency ? ` ${row.currency}` : ''}`;
  }
  if (column.format === 'percent') return formatPercent(value);
  if (column.format === 'price') return formatPrice(value, row);
  if (column.format === 'perShare') {
    return withCurrency(PER_SHARE_FORMATTER.format(value), row.currency);
  }
  if (column.format === 'trendDirection') {
    return value === 1 ? 'Up' : value === -1 ? 'Down' : '—';
  }
  if (column.format === 'trendAge') {
    return value > SCANNER_MAX_SUPERTREND_AGE
      ? `${SCANNER_MAX_SUPERTREND_AGE}+`
      : Math.trunc(value).toLocaleString('en-US');
  }
  if (column.format === 'levelStrength') return formatScannerVolumeLevelStrength(value) ?? '—';
  return value.toLocaleString('en-US', { maximumFractionDigits: 2 });
};

export const formatScannerTableValue = (row: ScannerRow, column: ScannerTableColumn) => {
  const value = scannerColumnValue(row, column);
  if (column.key === 'assetGroup') return SCANNER_ASSET_LABELS[row.assetGroup];
  if (isMissingValue(value)) {
    // TradingView names an uncovered stock; other asset groups have no analyst coverage at all.
    return column.format === 'analyst' && row.assetGroup === 'stocks' ? 'No rating' : '—';
  }
  if (column.format === 'text' || typeof value !== 'number') return String(value);
  // A negative figure prints U+2212, as TradingView and the app's financials and watchlist
  // tables do. CSV turns it back into a hyphen-minus (`scannerReport.server.ts`).
  return formatScannerNumber(value, row, column).replace(/^-/u, MINUS_SIGN);
};

/**
 * The table prints a sector the way TradingView's screener does, in sentence case ("Health
 * technology", "Non-energy minerals"); the provider stores title case. All 21 provider sectors
 * read correctly under this rule. Exports, filters and the API keep the stored text.
 */
const sentenceCaseSector = (sector: string) =>
  `${sector.charAt(0).toLocaleUpperCase('en-US')}${sector.slice(1).toLocaleLowerCase('en-US')}`;

/** A table cell's text: the shared value format plus display-only rewording. */
export const formatScannerTableCell = (row: ScannerRow, column: ScannerTableColumn) =>
  column.key === 'sector' && typeof row.sector === 'string' && row.sector
    ? sentenceCaseSector(row.sector)
    : formatScannerTableValue(row, column);

export const serializeScannerExportColumns = (
  columns: readonly ScannerTableColumn[],
): ScannerExportColumn[] =>
  columns.flatMap((column) => {
    const serialized: ScannerExportColumn = {
      key: column.key,
      label: column.label,
      format: column.format,
      ...(column.sublabel ? { sublabel: column.sublabel } : {}),
      ...(column.levelFilterIdentity ? { levelFilterIdentity: column.levelFilterIdentity } : {}),
    };
    return column.key === 'symbol'
      ? [serialized, { key: 'name', label: 'Name', format: 'text' }]
      : [serialized];
  });

export const parseScannerExportColumns = (
  value: unknown,
  fieldFilters: readonly ScannerFieldFilter[],
): ScannerTableColumn[] | null => {
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_EXPORT_COLUMNS) {
    return null;
  }

  const filtersByIdentity = new Map(
    fieldFilters.map((filter) => [scannerFilterIdentity(filter), filter] as const),
  );
  const allowedSupertrendColumnKeys = new Set(
    collectScannerSupertrendRequests(fieldFilters).flatMap(({ timeframe }) => [
      scannerSupertrendDirectionColumn(timeframe),
      scannerSupertrendAgeColumn(timeframe),
    ]),
  );
  const allowedTimeframePercentColumnKeys = new Set(
    fieldFilters.flatMap((filter) => {
      const column = scannerTimeframePercentColumn(filter.field, filter.timeframe);
      return column ? [column] : [];
    }),
  );
  const allowedPriceRangePeriods = new Set(scannerPriceRangePeriods(fieldFilters));
  const columns: ScannerTableColumn[] = [];

  for (const entry of value) {
    if (!isRecord(entry)) return null;
    // A Price range column is keyed by whatever window its chip names, so it is matched by shape
    // rather than listed, and only a window an applied chip loads may be exported.
    const priceRangePeriod =
      typeof entry.key === 'string' ? parseScannerPriceRangeColumn(entry.key) : undefined;
    if (!priceRangePeriod && !exportColumnKeys.has(String(entry.key))) return null;
    const label = boundedLabel(entry.label);
    const sublabel = entry.sublabel === undefined ? undefined : boundedLabel(entry.sublabel);
    if (!label || (entry.sublabel !== undefined && !sublabel)) return null;
    if (typeof entry.format !== 'string' || !tableValueFormats.has(entry.format)) return null;
    if (priceRangePeriod) {
      if (!allowedPriceRangePeriods.has(priceRangePeriod) || entry.format !== 'percent') {
        return null;
      }
      columns.push({
        key: entry.key as ScannerPriceRangeColumn,
        label,
        format: 'percent',
        ...(sublabel ? { sublabel } : {}),
        resolve: (row) => resolveScannerPriceRange(row, priceRangePeriod),
      });
      continue;
    }

    const key = entry.key as
      | ScannerExportColumnKey
      | ScannerSupertrendColumn
      | ScannerTimeframePercentColumn;
    const supertrendColumn = supertrendExportColumns.get(key as ScannerSupertrendColumn);
    if (supertrendColumn && !allowedSupertrendColumnKeys.has(key as ScannerSupertrendColumn)) {
      return null;
    }
    if (supertrendColumn && entry.format !== supertrendColumn.format) return null;
    const percentColumn = timeframePercentExportColumns.get(key as ScannerTimeframePercentColumn);
    if (
      percentColumn &&
      !allowedTimeframePercentColumnKeys.has(key as ScannerTimeframePercentColumn)
    ) {
      return null;
    }
    if (percentColumn && entry.format !== percentColumn.format) return null;
    const dynamicColumn = supertrendColumn ?? percentColumn;
    const column: ScannerTableColumn = {
      key,
      label,
      format: dynamicColumn?.format ?? SCANNER_EXPORT_COLUMN_FORMATS[key as ScannerExportColumnKey],
      ...(sublabel ? { sublabel } : {}),
      ...(dynamicColumn?.resolve ? { resolve: dynamicColumn.resolve } : {}),
    };

    if (!supertrendColumn && isScannerLevelField(key as ScannerLevelField)) {
      if (typeof entry.levelFilterIdentity !== 'string') return null;
      const filter = filtersByIdentity.get(entry.levelFilterIdentity);
      if (!filter || filter.field !== key) return null;
      column.levelFilterIdentity = entry.levelFilterIdentity;
      column.resolve = (row) => resolveScannerLevelValue(row, filter);
    }

    const strengthField = scannerVolumeLevelStrengthField(key);
    if (strengthField) {
      if (typeof entry.levelFilterIdentity !== 'string' || entry.format !== 'levelStrength') {
        return null;
      }
      const filter = filtersByIdentity.get(entry.levelFilterIdentity);
      if (!filter || filter.field !== strengthField) return null;
      column.format = 'levelStrength';
      column.levelFilterIdentity = entry.levelFilterIdentity;
      column.resolve = (row) => resolveScannerVolumeLevelStrength(row, filter);
    }

    columns.push(column);
  }

  return columns;
};
