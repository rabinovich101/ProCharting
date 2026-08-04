export const SCANNER_ASSET_GROUPS = ['stocks', 'indices', 'spot', 'futures'] as const;
const USD_EQUIVALENT_QUOTES = new Set(['USD', 'USDT', 'USDC', 'FDUSD', 'TUSD', 'DAI']);
export type ScannerAssetGroup = (typeof SCANNER_ASSET_GROUPS)[number];

export const isUsdEquivalentQuote = (quote: string) =>
  USD_EQUIVALENT_QUOTES.has(quote.toUpperCase());

export const SCANNER_SORT_KEYS = [
  'symbol',
  'price',
  'changePercent',
  'volume',
  'quoteVolume',
] as const;
export type ScannerSortKey = (typeof SCANNER_SORT_KEYS)[number];
export type ScannerSortDirection = 'asc' | 'desc';

export const SCANNER_TABLE_VIEWS = [
  'custom',
  'overview',
  'performance',
  'technicals',
  'extendedHours',
  'valuation',
  'dividends',
  'profitability',
  'incomeStatement',
] as const;
export type ScannerTableView = (typeof SCANNER_TABLE_VIEWS)[number];

export const SCANNER_FILTER_FIELDS = [
  'price',
  'changePercent',
  'change',
  'volume',
  'quoteVolume',
  'high',
  'low',
  'open',
  'market',
  'currency',
  'sector',
  'industry',
  'country',
  'averageVolume10d',
  'averageVolume30d',
  'relativeVolume',
  'relativeVolume10d',
  'volatility',
  'gapPercent',
  'changeFromOpenPercent',
  'premarketChangePercent',
  'postmarketChangePercent',
  'premarketVolume',
  'postmarketVolume',
  'marketCap',
  'enterpriseValue',
  'floatShares',
  'sharesOutstanding',
  'employees',
  'peRatio',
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
  'performance1w',
  'performance1m',
  'performance3m',
  'performance6m',
  'performance1y',
  'performanceYtd',
  'sma20',
  'sma50',
  'sma200',
  'ema20',
  'ema50',
  'ema200',
  'sma',
  'smaCross',
  'ema',
  'emaCross',
  'rsi',
  'macd',
  'macdSignal',
  'atr',
  'atrPercent',
  'analystRating',
  'earningsNextDate',
  'earningsDate',
] as const;
export type ScannerFilterField = (typeof SCANNER_FILTER_FIELDS)[number];

export const SCANNER_INDICATOR_FIELDS = [
  'sma',
  'smaCross',
  'ema',
  'emaCross',
  'rsi',
  'macd',
  'macdSignal',
  'atr',
  'atrPercent',
  'relativeVolume',
] as const;
export type ScannerIndicatorField = (typeof SCANNER_INDICATOR_FIELDS)[number];

export const SCANNER_CROSS_DIRECTIONS = ['up', 'down'] as const;
export type ScannerCrossDirection = (typeof SCANNER_CROSS_DIRECTIONS)[number];
export type ScannerCrossField = 'smaCross' | 'emaCross';

export const isScannerCrossField = (value: ScannerFilterField): value is ScannerCrossField =>
  value === 'smaCross' || value === 'emaCross';

export const SCANNER_LEGACY_INDICATOR_FIELDS = [
  'sma20',
  'sma50',
  'sma200',
  'ema20',
  'ema50',
  'ema200',
  'relativeVolume10d',
] as const;
export type ScannerLegacyIndicatorField = (typeof SCANNER_LEGACY_INDICATOR_FIELDS)[number];

export const isScannerIndicatorField = (
  value: ScannerFilterField,
): value is ScannerIndicatorField =>
  SCANNER_INDICATOR_FIELDS.includes(value as ScannerIndicatorField);

export const SCANNER_INDICATOR_TIMEFRAMES = [
  '1',
  '5',
  '15',
  '30',
  '60',
  '120',
  '240',
  '1D',
  '1W',
  '1M',
] as const;
export type ScannerIndicatorTimeframe = (typeof SCANNER_INDICATOR_TIMEFRAMES)[number];
export const SCANNER_DEFAULT_INDICATOR_TIMEFRAME: ScannerIndicatorTimeframe = '1D';

/**
 * Every moving-average length TradingView serves, in order. The provider returns `null`
 * for any other length (33, 175, >300), and exposes no parameterized column syntax, so
 * this grid is the full set the scanner can offer. It is identical for SMA and EMA and on
 * every indicator timeframe.
 */
const MOVING_AVERAGE_LENGTHS = [
  '2',
  '3',
  '5',
  '6',
  '7',
  '8',
  '9',
  '10',
  '12',
  '13',
  '14',
  '15',
  '20',
  '21',
  '25',
  '26',
  '30',
  '34',
  '40',
  '50',
  '55',
  '60',
  '75',
  '89',
  '100',
  '120',
  '144',
  '150',
  '200',
  '250',
  '300',
] as const;

export const SCANNER_INDICATOR_LENGTHS: Record<ScannerIndicatorField, readonly string[]> = {
  sma: MOVING_AVERAGE_LENGTHS,
  smaCross: MOVING_AVERAGE_LENGTHS,
  ema: MOVING_AVERAGE_LENGTHS,
  emaCross: MOVING_AVERAGE_LENGTHS,
  rsi: ['2', '3', '4', '5', '7', '9', '10', '14', '20', '21', '30'],
  macd: [],
  macdSignal: [],
  atr: ['14'],
  atrPercent: ['14'],
  relativeVolume: [],
};

export const SCANNER_INDICATOR_DEFAULT_LENGTH: Record<ScannerIndicatorField, string> = {
  sma: '20',
  smaCross: '9',
  ema: '20',
  emaCross: '9',
  rsi: '14',
  macd: '',
  macdSignal: '',
  atr: '14',
  atrPercent: '14',
  relativeVolume: '',
};
export const SCANNER_CROSS_DEFAULT_SLOW_LENGTH = '21';
export const SCANNER_MAX_DYNAMIC_INDICATOR_COLUMNS = SCANNER_INDICATOR_FIELDS.length;

const indicatorTimeframeSuffix = (timeframe?: string) =>
  !timeframe || timeframe === SCANNER_DEFAULT_INDICATOR_TIMEFRAME ? '' : `|${timeframe}`;

export const scannerIndicatorColumn = (
  field: ScannerIndicatorField,
  length?: string,
  timeframe?: string,
  offset = 0,
): string => {
  const suffix = indicatorTimeframeSuffix(timeframe);
  const history = offset > 0 ? `[${offset}]` : '';
  if (field === 'sma' || field === 'smaCross')
    return `SMA${length || SCANNER_INDICATOR_DEFAULT_LENGTH[field]}${history}${suffix}`;
  if (field === 'ema' || field === 'emaCross')
    return `EMA${length || SCANNER_INDICATOR_DEFAULT_LENGTH[field]}${history}${suffix}`;
  if (field === 'rsi') {
    const resolvedLength = length || SCANNER_INDICATOR_DEFAULT_LENGTH.rsi;
    return `${resolvedLength === '14' ? 'RSI' : `RSI${resolvedLength}`}${history}${suffix}`;
  }
  if (field === 'atr' || field === 'atrPercent') return `ATR${history}${suffix}`;
  if (field === 'relativeVolume') return `relative_volume_10d_calc${history}${suffix}`;
  if (field === 'macd') return `MACD.macd${history}${suffix}`;
  return `MACD.signal${history}${suffix}`;
};

const BASE_INDICATOR_COLUMN_PROPS: Record<string, keyof ScannerRow> = {
  SMA20: 'sma20',
  SMA50: 'sma50',
  SMA200: 'sma200',
  EMA20: 'ema20',
  EMA50: 'ema50',
  EMA200: 'ema200',
  RSI: 'rsi',
  'MACD.macd': 'macd',
  'MACD.signal': 'macdSignal',
  ATR: 'atr',
  relative_volume_10d_calc: 'relativeVolume10d',
};

const scannerIndicatorColumns = (filter: ScannerFieldFilter): string[] => {
  if (!isScannerIndicatorField(filter.field)) return [];
  if (!isScannerCrossField(filter.field)) {
    return [scannerIndicatorColumn(filter.field, filter.length, filter.timeframe)];
  }
  const averageField = filter.field === 'smaCross' ? 'sma' : 'ema';
  const fastLength = filter.length || SCANNER_INDICATOR_DEFAULT_LENGTH[filter.field];
  const slowLength = filter.length2 || SCANNER_CROSS_DEFAULT_SLOW_LENGTH;
  return [
    scannerIndicatorColumn(averageField, fastLength, filter.timeframe),
    scannerIndicatorColumn(averageField, slowLength, filter.timeframe),
    scannerIndicatorColumn(averageField, fastLength, filter.timeframe, 1),
    scannerIndicatorColumn(averageField, slowLength, filter.timeframe, 1),
  ];
};

const scannerDynamicIndicatorColumns = (filter: ScannerFieldFilter) =>
  scannerIndicatorColumns(filter).filter((column) => !(column in BASE_INDICATOR_COLUMN_PROPS));

const resolveScannerIndicatorColumnValue = (
  row: ScannerRow,
  column: string,
): number | undefined => {
  const fromTechnicals = row.technicals?.[column];
  const baseProp = BASE_INDICATOR_COLUMN_PROPS[column];
  const baseValue = baseProp ? row[baseProp] : undefined;
  return typeof fromTechnicals === 'number' && Number.isFinite(fromTechnicals)
    ? fromTechnicals
    : typeof baseValue === 'number' && Number.isFinite(baseValue)
      ? baseValue
      : undefined;
};

export const resolveScannerIndicatorValue = (
  row: ScannerRow,
  filter: ScannerFieldFilter,
): number | undefined => {
  if (!isScannerIndicatorField(filter.field) || isScannerCrossField(filter.field)) return undefined;
  const column = scannerIndicatorColumn(filter.field, filter.length, filter.timeframe);
  const value = resolveScannerIndicatorColumnValue(row, column);
  if (value === undefined) return undefined;
  if (filter.field === 'atrPercent') {
    return row.price > 0 ? (value / row.price) * 100 : undefined;
  }
  return value;
};

export const resolveScannerCrossDirection = (
  row: ScannerRow,
  filter: ScannerFieldFilter,
): ScannerCrossDirection | undefined => {
  if (!isScannerCrossField(filter.field)) return undefined;
  const [currentFastColumn, currentSlowColumn, previousFastColumn, previousSlowColumn] =
    scannerIndicatorColumns(filter);
  const currentFast = resolveScannerIndicatorColumnValue(row, currentFastColumn!);
  const currentSlow = resolveScannerIndicatorColumnValue(row, currentSlowColumn!);
  const previousFast = resolveScannerIndicatorColumnValue(row, previousFastColumn!);
  const previousSlow = resolveScannerIndicatorColumnValue(row, previousSlowColumn!);
  if (
    currentFast === undefined ||
    currentSlow === undefined ||
    previousFast === undefined ||
    previousSlow === undefined
  )
    return undefined;
  const previousDifference = previousFast - previousSlow;
  const currentDifference = currentFast - currentSlow;
  if (previousDifference <= 0 && currentDifference > 0) return 'up';
  if (previousDifference >= 0 && currentDifference < 0) return 'down';
  return undefined;
};

export const collectScannerIndicatorColumns = (
  fieldFilters: readonly ScannerFieldFilter[] = [],
): string[] => {
  const columns = new Set<string>();
  const collectedFilters = new Set<string>();
  for (const filter of fieldFilters) {
    if (
      !isScannerIndicatorField(filter.field) ||
      !isScannerFieldFilterActive(filter) ||
      collectedFilters.has(scannerFilterIdentity(filter))
    )
      continue;
    collectedFilters.add(scannerFilterIdentity(filter));
    const nextColumns = scannerDynamicIndicatorColumns(filter).filter(
      (column) => !columns.has(column),
    );
    if (columns.size + nextColumns.length > SCANNER_MAX_DYNAMIC_INDICATOR_COLUMNS) continue;
    nextColumns.forEach((column) => columns.add(column));
    if (columns.size === SCANNER_MAX_DYNAMIC_INDICATOR_COLUMNS) break;
  }
  return Array.from(columns);
};

export const hasActiveScannerIndicatorFilters = (
  fieldFilters: readonly ScannerFieldFilter[] = [],
) =>
  fieldFilters.some(
    (filter) =>
      (isScannerIndicatorField(filter.field) ||
        SCANNER_LEGACY_INDICATOR_FIELDS.includes(
          filter.field as ScannerLegacyIndicatorField,
        )) &&
      isScannerFieldFilterActive(filter),
  );

export const SCANNER_FILTER_OPERATORS = [
  'gt',
  'gte',
  'lt',
  'lte',
  'eq',
  'between',
  'is',
  'isNot',
  'contains',
] as const;
export type ScannerFilterOperator = (typeof SCANNER_FILTER_OPERATORS)[number];

export const SCANNER_NUMERIC_FILTER_FIELDS: readonly ScannerFilterField[] = [
  'price',
  'changePercent',
  'change',
  'volume',
  'quoteVolume',
  'high',
  'low',
  'open',
  'averageVolume10d',
  'averageVolume30d',
  'relativeVolume',
  'relativeVolume10d',
  'volatility',
  'gapPercent',
  'changeFromOpenPercent',
  'premarketChangePercent',
  'postmarketChangePercent',
  'premarketVolume',
  'postmarketVolume',
  'marketCap',
  'enterpriseValue',
  'floatShares',
  'sharesOutstanding',
  'employees',
  'peRatio',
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
  'performance1w',
  'performance1m',
  'performance3m',
  'performance6m',
  'performance1y',
  'performanceYtd',
  'sma20',
  'sma50',
  'sma200',
  'ema20',
  'ema50',
  'ema200',
  'sma',
  'ema',
  'rsi',
  'macd',
  'macdSignal',
  'atr',
  'atrPercent',
  'analystRating',
];
export const SCANNER_DATE_FILTER_FIELDS: readonly ScannerFilterField[] = [
  'earningsNextDate',
  'earningsDate',
];
const NUMERIC_FILTER_FIELDS = new Set<ScannerFilterField>([
  ...SCANNER_NUMERIC_FILTER_FIELDS,
  ...SCANNER_DATE_FILTER_FIELDS,
]);
const NUMERIC_FILTER_OPERATORS = new Set<ScannerFilterOperator>([
  'gt',
  'gte',
  'lt',
  'lte',
  'eq',
  'between',
]);
const TEXT_FILTER_OPERATORS = new Set<ScannerFilterOperator>(['is', 'isNot', 'contains']);

export interface ScannerFieldFilter {
  field: ScannerFilterField;
  operator: ScannerFilterOperator;
  value: string;
  valueTo?: string;
  /** Indicator period, only for parameterized fields that expose a length. */
  length?: string;
  /** Second indicator period, used by moving-average cross filters. */
  length2?: string;
  /** Indicator timeframe, including Relative Volume. Defaults to 1D. */
  timeframe?: string;
}

export interface ScannerRow {
  id: string;
  symbol: string;
  name: string;
  assetGroup: ScannerAssetGroup;
  venue: string;
  market: string;
  currency: string;
  price: number;
  change: number;
  changePercent: number;
  high: number;
  low: number;
  volume: number;
  quoteVolume: number;
  open?: number;
  sector?: string;
  industry?: string;
  country?: string;
  averageVolume10d?: number;
  averageVolume30d?: number;
  relativeVolume10d?: number;
  volatility?: number;
  gapPercent?: number;
  changeFromOpenPercent?: number;
  premarketChangePercent?: number;
  postmarketChangePercent?: number;
  premarketVolume?: number;
  postmarketVolume?: number;
  marketCap?: number;
  enterpriseValue?: number;
  floatShares?: number;
  sharesOutstanding?: number;
  employees?: number;
  peRatio?: number;
  priceToBook?: number;
  priceToSales?: number;
  priceToFreeCashFlow?: number;
  evToEbitda?: number;
  evToRevenue?: number;
  epsDiluted?: number;
  epsGrowth?: number;
  totalRevenue?: number;
  revenueGrowth?: number;
  grossProfit?: number;
  grossProfitGrowth?: number;
  netIncome?: number;
  netIncomeGrowth?: number;
  grossMargin?: number;
  operatingMargin?: number;
  netMargin?: number;
  roe?: number;
  roa?: number;
  roic?: number;
  debtToEquity?: number;
  currentRatio?: number;
  quickRatio?: number;
  dividendYield?: number;
  dividendPerShare?: number;
  payoutRatio?: number;
  beta1y?: number;
  performance1w?: number;
  performance1m?: number;
  performance3m?: number;
  performance6m?: number;
  performance1y?: number;
  performanceYtd?: number;
  sma20?: number;
  sma50?: number;
  sma200?: number;
  ema20?: number;
  ema50?: number;
  ema200?: number;
  rsi?: number;
  macd?: number;
  macdSignal?: number;
  atr?: number;
  /** Extra technical values keyed by TradingView scan column (e.g. "SMA50|60"). */
  technicals?: Record<string, number>;
  analystRating?: number;
  earningsNextDate?: number;
  earningsDate?: number;
  color?: string;
  iconUrl?: string;
}

export interface ScannerFilterState {
  assetGroups: ScannerAssetGroup[];
  query: string;
  minPrice: string;
  maxPrice: string;
  minChange: string;
  maxChange: string;
  minVolume: string;
  maxVolume: string;
  fieldFilters?: ScannerFieldFilter[];
  sort: ScannerSortKey;
  direction: ScannerSortDirection;
}

export interface ScannerPreset {
  id: string;
  name: string;
  filters: ScannerFilterState;
  tableView: ScannerTableView;
  createdAt: number;
  updatedAt: number;
}

export interface ScannerPresetDefinition {
  filters: ScannerFilterState;
  tableView: ScannerTableView;
}

export interface ScannerQuery extends ScannerFilterState {
  offset: number;
  limit: number;
}

export interface ScannerResponse {
  rows: ScannerRow[];
  total: number;
  offset: number;
  limit: number;
  updatedAt: number;
  warnings: string[];
}

export const DEFAULT_SCANNER_FILTERS: ScannerFilterState = {
  assetGroups: ['stocks'],
  query: '',
  minPrice: '',
  maxPrice: '',
  minChange: '',
  maxChange: '',
  minVolume: '',
  maxVolume: '',
  fieldFilters: [],
  sort: 'quoteVolume',
  direction: 'desc',
};

const SCANNER_NUMBER_MULTIPLIERS: Record<string, number> = {
  K: 1_000,
  M: 1_000_000,
  B: 1_000_000_000,
  T: 1_000_000_000_000,
};

export const parseScannerNumber = (value: string): number | null => {
  const normalized = value.trim().replaceAll(',', '');
  if (!normalized) return null;
  const match = normalized.match(/^([+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?)\s*([KMBT])?$/i);
  if (!match) return null;
  const multiplier = match[2] ? SCANNER_NUMBER_MULTIPLIERS[match[2].toLocaleUpperCase()] : 1;
  const parsed = Number(match[1]) * multiplier;
  return Number.isFinite(parsed) ? parsed : null;
};

export function isScannerFieldFilterActive(filter: ScannerFieldFilter): boolean {
  if (isScannerCrossField(filter.field)) {
    return SCANNER_CROSS_DIRECTIONS.includes(filter.value as ScannerCrossDirection);
  }
  if (SCANNER_DATE_FILTER_FIELDS.includes(filter.field)) {
    return Number.isFinite(Date.parse(filter.value));
  }
  if (SCANNER_NUMERIC_FILTER_FIELDS.includes(filter.field)) {
    return parseScannerNumber(filter.value) !== null;
  }
  return filter.value.trim().length > 0;
}

export function scannerFilterIdentity(filter: ScannerFieldFilter): string {
  if (!isScannerIndicatorField(filter.field)) return filter.field;
  if (isScannerCrossField(filter.field)) {
    const fastLength = filter.length || SCANNER_INDICATOR_DEFAULT_LENGTH[filter.field];
    const slowLength = filter.length2 || SCANNER_CROSS_DEFAULT_SLOW_LENGTH;
    return `${filter.field}:${fastLength}:${slowLength}:${filter.timeframe || SCANNER_DEFAULT_INDICATOR_TIMEFRAME}`;
  }
  return `${filter.field}:${scannerIndicatorColumn(filter.field, filter.length, filter.timeframe)}`;
}

export const isScannerFieldFilter = (value: unknown): value is ScannerFieldFilter => {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as Partial<ScannerFieldFilter>;
  const hasValidShape =
    SCANNER_FILTER_FIELDS.includes(candidate.field as ScannerFilterField) &&
    SCANNER_FILTER_OPERATORS.includes(candidate.operator as ScannerFilterOperator) &&
    typeof candidate.value === 'string' &&
    (candidate.valueTo === undefined || typeof candidate.valueTo === 'string') &&
    (candidate.length2 === undefined || typeof candidate.length2 === 'string');
  if (!hasValidShape) return false;
  const field = candidate.field as ScannerFilterField;
  if (isScannerIndicatorField(field)) {
    const lengths = SCANNER_INDICATOR_LENGTHS[field];
    if (candidate.length !== undefined && !lengths.includes(candidate.length)) return false;
    if (isScannerCrossField(field)) {
      if (candidate.length2 !== undefined && !lengths.includes(candidate.length2)) return false;
      const fastLength = candidate.length || SCANNER_INDICATOR_DEFAULT_LENGTH[field];
      const slowLength = candidate.length2 || SCANNER_CROSS_DEFAULT_SLOW_LENGTH;
      if (fastLength === slowLength) return false;
    } else if (candidate.length2 !== undefined) {
      return false;
    }
    if (
      candidate.timeframe !== undefined &&
      !SCANNER_INDICATOR_TIMEFRAMES.includes(candidate.timeframe as ScannerIndicatorTimeframe)
    )
      return false;
  } else if (
    candidate.length !== undefined ||
    candidate.length2 !== undefined ||
    candidate.timeframe !== undefined
  ) {
    return false;
  }
  if (isScannerCrossField(field)) {
    return (
      candidate.operator === 'is' &&
      SCANNER_CROSS_DIRECTIONS.includes(candidate.value as ScannerCrossDirection) &&
      candidate.valueTo === undefined
    );
  }
  return NUMERIC_FILTER_FIELDS.has(field)
    ? NUMERIC_FILTER_OPERATORS.has(candidate.operator as ScannerFilterOperator)
    : TEXT_FILTER_OPERATORS.has(candidate.operator as ScannerFilterOperator);
};

export const normalizeScannerFieldFilters = (
  values: readonly unknown[],
  limit = 100,
): ScannerFieldFilter[] => {
  const filters: ScannerFieldFilter[] = [];
  const activeIndicatorFilters = new Set<string>();
  const dynamicIndicatorColumns = new Set<string>();
  for (const candidate of values) {
    if (!isScannerFieldFilter(candidate)) continue;
    if (isScannerIndicatorField(candidate.field) && isScannerFieldFilterActive(candidate)) {
      const identity = scannerFilterIdentity(candidate);
      if (activeIndicatorFilters.has(identity)) continue;
      const nextColumns = scannerDynamicIndicatorColumns(candidate).filter(
        (column) => !dynamicIndicatorColumns.has(column),
      );
      if (dynamicIndicatorColumns.size + nextColumns.length > SCANNER_MAX_DYNAMIC_INDICATOR_COLUMNS)
        continue;
      nextColumns.forEach((column) => dynamicIndicatorColumns.add(column));
      activeIndicatorFilters.add(identity);
    }
    filters.push(candidate);
    if (filters.length === limit) break;
  }
  return filters;
};

const parseFieldFilters = (value: string | null): ScannerFieldFilter[] => {
  if (!value) return [];
  try {
    const parsed: unknown = JSON.parse(value);
    return Array.isArray(parsed) ? normalizeScannerFieldFilters(parsed) : [];
  } catch {
    return [];
  }
};

export const parseScannerSearchParams = (searchParams: URLSearchParams): ScannerQuery => {
  const requestedGroups = (searchParams.get('assets') ?? '')
    .split(',')
    .filter((value): value is ScannerAssetGroup =>
      SCANNER_ASSET_GROUPS.includes(value as ScannerAssetGroup),
    );
  const requestedSort = searchParams.get('sort');
  const requestedDirection = searchParams.get('direction');

  return {
    assetGroups: requestedGroups.length > 0 ? Array.from(new Set(requestedGroups)) : ['stocks'],
    query: (searchParams.get('query') ?? '').trim().slice(0, 80),
    minPrice: searchParams.get('minPrice') ?? '',
    maxPrice: searchParams.get('maxPrice') ?? '',
    minChange: searchParams.get('minChange') ?? '',
    maxChange: searchParams.get('maxChange') ?? '',
    minVolume: searchParams.get('minVolume') ?? '',
    maxVolume: searchParams.get('maxVolume') ?? '',
    fieldFilters: parseFieldFilters(searchParams.get('filters')),
    sort: SCANNER_SORT_KEYS.includes(requestedSort as ScannerSortKey)
      ? (requestedSort as ScannerSortKey)
      : 'quoteVolume',
    direction: requestedDirection === 'asc' ? 'asc' : 'desc',
    offset: Math.max(0, Math.floor(Number(searchParams.get('offset')) || 0)),
    limit: Math.min(100, Math.max(20, Math.floor(Number(searchParams.get('limit')) || 50))),
  };
};

export const applyScannerQuery = (
  rows: readonly ScannerRow[],
  query: ScannerQuery,
): { rows: ScannerRow[]; total: number } => {
  const search = query.query.toLocaleUpperCase();
  const minPrice = parseScannerNumber(query.minPrice);
  const maxPrice = parseScannerNumber(query.maxPrice);
  const minChange = parseScannerNumber(query.minChange);
  const maxChange = parseScannerNumber(query.maxChange);
  const minVolume = parseScannerNumber(query.minVolume);
  const maxVolume = parseScannerNumber(query.maxVolume);
  const fieldFilters = query.fieldFilters ?? [];

  const filtered = rows.filter((row) => {
    if (!query.assetGroups.includes(row.assetGroup)) return false;
    if (
      search &&
      !`${row.symbol} ${row.name} ${row.market} ${row.currency}`
        .toLocaleUpperCase()
        .includes(search)
    )
      return false;
    if (minPrice !== null && row.price < minPrice) return false;
    if (maxPrice !== null && row.price > maxPrice) return false;
    if (minChange !== null && row.changePercent < minChange) return false;
    if (maxChange !== null && row.changePercent > maxChange) return false;
    if (minVolume !== null && row.quoteVolume < minVolume) return false;
    if (maxVolume !== null && row.quoteVolume > maxVolume) return false;
    for (const filter of fieldFilters) {
      if (!isScannerFieldFilterActive(filter)) continue;
      if (isScannerCrossField(filter.field)) {
        if (resolveScannerCrossDirection(row, filter) !== filter.value) return false;
        continue;
      }
      const rowValue = isScannerIndicatorField(filter.field)
        ? resolveScannerIndicatorValue(row, filter)
        : row[filter.field];
      if (rowValue === undefined || rowValue === null) return false;
      if (typeof rowValue === 'number') {
        const dateField = SCANNER_DATE_FILTER_FIELDS.includes(filter.field);
        const parseValue = (value: string) => {
          if (!dateField) return parseScannerNumber(value);
          const parsed = Date.parse(value);
          return Number.isFinite(parsed) ? parsed : null;
        };
        const value = parseValue(filter.value);
        const valueTo = parseValue(filter.valueTo ?? '');
        if (value === null) continue;
        if (filter.operator === 'gt' && !(rowValue > value)) return false;
        if (filter.operator === 'gte' && !(rowValue >= value)) return false;
        if (filter.operator === 'lt' && !(rowValue < value)) return false;
        if (filter.operator === 'lte' && !(rowValue <= value)) return false;
        if (filter.operator === 'eq' && rowValue !== value) return false;
        if (
          filter.operator === 'between' &&
          (valueTo === null ||
            rowValue < Math.min(value, valueTo) ||
            rowValue > Math.max(value, valueTo))
        )
          return false;
      } else {
        const normalizedRow = rowValue.toLocaleLowerCase();
        const normalizedValue = filter.value.trim().toLocaleLowerCase();
        if (!normalizedValue) continue;
        if (filter.operator === 'is' && normalizedRow !== normalizedValue) return false;
        if (filter.operator === 'isNot' && normalizedRow === normalizedValue) return false;
        if (filter.operator === 'contains' && !normalizedRow.includes(normalizedValue))
          return false;
      }
    }
    return true;
  });

  const direction = query.direction === 'asc' ? 1 : -1;
  filtered.sort((left, right) => {
    if (query.sort === 'symbol') {
      return left.symbol.localeCompare(right.symbol) * direction;
    }
    const difference = left[query.sort] - right[query.sort];
    return (difference === 0 ? left.symbol.localeCompare(right.symbol) : difference) * direction;
  });

  return {
    total: filtered.length,
    rows: filtered.slice(query.offset, query.offset + query.limit),
  };
};

export const isScannerFilterState = (value: unknown): value is ScannerFilterState => {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as Partial<ScannerFilterState>;
  return (
    Array.isArray(candidate.assetGroups) &&
    candidate.assetGroups.length > 0 &&
    candidate.assetGroups.every((group) => SCANNER_ASSET_GROUPS.includes(group)) &&
    typeof candidate.query === 'string' &&
    typeof candidate.minPrice === 'string' &&
    typeof candidate.maxPrice === 'string' &&
    typeof candidate.minChange === 'string' &&
    typeof candidate.maxChange === 'string' &&
    typeof candidate.minVolume === 'string' &&
    typeof candidate.maxVolume === 'string' &&
    (candidate.fieldFilters === undefined ||
      (Array.isArray(candidate.fieldFilters) &&
        candidate.fieldFilters.every(isScannerFieldFilter))) &&
    SCANNER_SORT_KEYS.includes(candidate.sort as ScannerSortKey) &&
    (candidate.direction === 'asc' || candidate.direction === 'desc')
  );
};

export const isScannerTableView = (value: unknown): value is ScannerTableView =>
  typeof value === 'string' && SCANNER_TABLE_VIEWS.includes(value as ScannerTableView);

export const parseScannerPresetDefinition = (value: unknown): ScannerPresetDefinition | null => {
  if (isScannerFilterState(value)) return { filters: value, tableView: 'custom' };
  if (!value || typeof value !== 'object') return null;
  const candidate = value as Partial<ScannerPresetDefinition>;
  if (!isScannerFilterState(candidate.filters)) return null;
  return {
    filters: candidate.filters,
    tableView: isScannerTableView(candidate.tableView) ? candidate.tableView : 'custom',
  };
};

export const serializeScannerPresetDefinition = (
  preset: ScannerPreset,
): ScannerPresetDefinition => ({
  filters: preset.filters,
  tableView: preset.tableView,
});
