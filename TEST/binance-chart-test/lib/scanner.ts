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
  'hma',
  'vwma',
  'vwap',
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
  'hma',
  'vwma',
  'vwap',
  'rsi',
  'macd',
  'macdSignal',
  'atr',
  'atrPercent',
  'relativeVolume',
] as const;
export type ScannerIndicatorField = (typeof SCANNER_INDICATOR_FIELDS)[number];

/**
 * Averages that expose TradingView's full condition set: they can be compared against a
 * price, another average or a band instead of only a typed number.
 */
export const SCANNER_MOVING_AVERAGE_FIELDS = ['sma', 'ema', 'hma', 'vwma', 'vwap'] as const;
export type ScannerMovingAverageField = (typeof SCANNER_MOVING_AVERAGE_FIELDS)[number];

export const isScannerMovingAverageField = (
  value: ScannerFilterField,
): value is ScannerMovingAverageField =>
  SCANNER_MOVING_AVERAGE_FIELDS.includes(value as ScannerMovingAverageField);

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

/** Hull moving averages are only served at these three lengths; every other one is null. */
const HULL_MOVING_AVERAGE_LENGTHS = ['9', '20', '200'] as const;

export const SCANNER_INDICATOR_LENGTHS: Record<ScannerIndicatorField, readonly string[]> = {
  sma: MOVING_AVERAGE_LENGTHS,
  smaCross: MOVING_AVERAGE_LENGTHS,
  ema: MOVING_AVERAGE_LENGTHS,
  emaCross: MOVING_AVERAGE_LENGTHS,
  hma: HULL_MOVING_AVERAGE_LENGTHS,
  vwma: [],
  vwap: [],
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
  hma: '9',
  vwma: '',
  vwap: '',
  rsi: '14',
  macd: '',
  macdSignal: '',
  atr: '14',
  atrPercent: '14',
  relativeVolume: '',
};
export const SCANNER_CROSS_DEFAULT_SLOW_LENGTH = '21';
/**
 * Budget for the extra columns one scan may request. A cross against another average costs
 * four (both sides, current and previous bar), so this is a flat allowance rather than one
 * slot per indicator field.
 */
export const SCANNER_MAX_DYNAMIC_INDICATOR_COLUMNS = 16;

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
  if (field === 'hma') return `HullMA${length || SCANNER_INDICATOR_DEFAULT_LENGTH.hma}${history}${suffix}`;
  if (field === 'vwma') return `VWMA${history}${suffix}`;
  if (field === 'vwap') return `VWAP${history}${suffix}`;
  if (field === 'rsi') {
    const resolvedLength = length || SCANNER_INDICATOR_DEFAULT_LENGTH.rsi;
    return `${resolvedLength === '14' ? 'RSI' : `RSI${resolvedLength}`}${history}${suffix}`;
  }
  if (field === 'atr' || field === 'atrPercent') return `ATR${history}${suffix}`;
  if (field === 'relativeVolume') return `relative_volume_10d_calc${history}${suffix}`;
  if (field === 'macd') return `MACD.macd${history}${suffix}`;
  return `MACD.signal${history}${suffix}`;
};

/**
 * What a moving-average filter compares against: a typed number, one of the bar's prices,
 * or another indicator. Mirrors TradingView's `TARGET` list.
 */
export const SCANNER_FILTER_TARGETS = [
  'value',
  'open',
  'high',
  'low',
  'price',
  'bollingerBands',
  'donchianChannels',
  'ema',
  'hma',
  'ichimokuCloud',
  'keltnerChannels',
  'psar',
  'sma',
  'vwap',
  'vwma',
] as const;
export type ScannerFilterTarget = (typeof SCANNER_FILTER_TARGETS)[number];

/** Targets that carry their own period, on the same grids the matching filter fields use. */
export const SCANNER_TARGET_LENGTHS: Partial<Record<ScannerFilterTarget, readonly string[]>> = {
  sma: MOVING_AVERAGE_LENGTHS,
  ema: MOVING_AVERAGE_LENGTHS,
  hma: HULL_MOVING_AVERAGE_LENGTHS,
};

/** Targets that plot several lines; the filter picks which one to compare against. */
export const SCANNER_TARGET_LINES: Partial<Record<ScannerFilterTarget, readonly string[]>> = {
  bollingerBands: ['upper', 'basis', 'lower'],
  donchianChannels: ['upper', 'middle', 'lower'],
  keltnerChannels: ['upper', 'basis', 'lower'],
  ichimokuCloud: ['conversion', 'base', 'lead1', 'lead2'],
};

const TARGET_LINE_COLUMNS: Partial<Record<ScannerFilterTarget, Record<string, string>>> = {
  bollingerBands: { upper: 'BB.upper', basis: 'BB.basis', lower: 'BB.lower' },
  donchianChannels: {
    upper: 'DonchCh20.Upper',
    middle: 'DonchCh20.Middle',
    lower: 'DonchCh20.Lower',
  },
  keltnerChannels: { upper: 'KltChnl.upper', basis: 'KltChnl.basis', lower: 'KltChnl.lower' },
  ichimokuCloud: {
    conversion: 'Ichimoku.CLine',
    base: 'Ichimoku.BLine',
    lead1: 'Ichimoku.Lead1',
    lead2: 'Ichimoku.Lead2',
  },
};

const TARGET_BASE_COLUMNS: Partial<Record<ScannerFilterTarget, string>> = {
  price: 'close',
  open: 'open',
  high: 'high',
  low: 'low',
  psar: 'P.SAR',
};

/** Price targets already present on every row, so the default timeframe needs no column. */
const TARGET_ROW_PROPS: Partial<Record<ScannerFilterTarget, keyof ScannerRow>> = {
  price: 'price',
  open: 'open',
  high: 'high',
  low: 'low',
};

const TARGET_INDICATOR_FIELDS: Partial<Record<ScannerFilterTarget, ScannerIndicatorField>> = {
  sma: 'sma',
  ema: 'ema',
  hma: 'hma',
  vwma: 'vwma',
  vwap: 'vwap',
};

export const scannerTargetDefaultLine = (target: ScannerFilterTarget): string | undefined =>
  SCANNER_TARGET_LINES[target]?.[0];

export const scannerTargetDefaultLength = (target: ScannerFilterTarget): string | undefined => {
  const lengths = SCANNER_TARGET_LENGTHS[target];
  if (!lengths || lengths.length === 0) return undefined;
  return lengths.includes('200') ? '200' : lengths[0];
};

/** The TradingView column serving a filter's comparison target, if it needs one. */
export const scannerFilterTargetColumn = (
  filter: ScannerFieldFilter,
  offset = 0,
): string | undefined => {
  const target = filter.target ?? 'value';
  if (target === 'value') return undefined;
  const indicatorField = TARGET_INDICATOR_FIELDS[target];
  if (indicatorField) {
    return scannerIndicatorColumn(
      indicatorField,
      filter.targetLength || scannerTargetDefaultLength(target),
      filter.timeframe,
      offset,
    );
  }
  const lines = TARGET_LINE_COLUMNS[target];
  const base = lines
    ? (lines[filter.targetLine ?? ''] ?? lines[scannerTargetDefaultLine(target) ?? ''])
    : TARGET_BASE_COLUMNS[target];
  if (!base) return undefined;
  return `${base}${offset > 0 ? `[${offset}]` : ''}${indicatorTimeframeSuffix(filter.timeframe)}`;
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
    const columns = [scannerIndicatorColumn(filter.field, filter.length, filter.timeframe)];
    const target = filter.target ?? 'value';
    if (target === 'value') return columns;
    const usesRowValue =
      TARGET_ROW_PROPS[target] !== undefined && !indicatorTimeframeSuffix(filter.timeframe);
    const targetColumn = scannerFilterTargetColumn(filter);
    if (!usesRowValue && targetColumn) columns.push(targetColumn);
    if (isScannerCrossOperator(filter.operator)) {
      const previousSource = scannerIndicatorColumn(
        filter.field,
        filter.length,
        filter.timeframe,
        1,
      );
      const previousTarget = scannerFilterTargetColumn(filter, 1);
      columns.push(previousSource);
      if (previousTarget) columns.push(previousTarget);
    }
    return columns;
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

/** The previous bar's value of the filter's own indicator, used by the cross conditions. */
const resolveScannerPreviousIndicatorValue = (
  row: ScannerRow,
  filter: ScannerFieldFilter,
): number | undefined => {
  if (!isScannerIndicatorField(filter.field) || isScannerCrossField(filter.field)) return undefined;
  const column = scannerIndicatorColumn(filter.field, filter.length, filter.timeframe, 1);
  const value = resolveScannerIndicatorColumnValue(row, column);
  if (value === undefined) return undefined;
  return filter.field === 'atrPercent' ? (row.price > 0 ? (value / row.price) * 100 : undefined) : value;
};

export const resolveScannerTargetValue = (
  row: ScannerRow,
  filter: ScannerFieldFilter,
  offset = 0,
): number | undefined => {
  const target = filter.target ?? 'value';
  if (target === 'value') return undefined;
  const rowProp = TARGET_ROW_PROPS[target];
  if (rowProp && offset === 0 && !indicatorTimeframeSuffix(filter.timeframe)) {
    const value = row[rowProp];
    return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
  }
  const column = scannerFilterTargetColumn(filter, offset);
  return column ? resolveScannerIndicatorColumnValue(row, column) : undefined;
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
  'outside',
  'crosses',
  'crossesUp',
  'crossesDown',
  'abovePercent',
  'belowPercent',
  'betweenPercent',
  'is',
  'isNot',
  'contains',
] as const;
export type ScannerFilterOperator = (typeof SCANNER_FILTER_OPERATORS)[number];

/**
 * Conditions only the moving-average filters offer, in TradingView's own order — with
 * `Between %` appended, which TradingView has no equivalent for.
 */
export const SCANNER_MOVING_AVERAGE_OPERATORS: readonly ScannerFilterOperator[] = [
  'gt',
  'gte',
  'lt',
  'lte',
  'crosses',
  'crossesUp',
  'crossesDown',
  'between',
  'outside',
  'eq',
  'abovePercent',
  'belowPercent',
  'betweenPercent',
];

export const isScannerCrossOperator = (operator: ScannerFilterOperator) =>
  operator === 'crosses' || operator === 'crossesUp' || operator === 'crossesDown';

export const isScannerPercentOperator = (operator: ScannerFilterOperator) =>
  operator === 'abovePercent' ||
  operator === 'belowPercent' ||
  operator === 'betweenPercent';

/**
 * The one percentage condition that needs *both* bounds typed in. `Above %` / `Below %`
 * measure a one-sided distance and leave `to` optional; `Between %` is a signed band, so
 * it is only meaningful once it has a floor and a ceiling.
 */
export const isScannerPercentRangeOperator = (operator: ScannerFilterOperator) =>
  operator === 'betweenPercent';

/** Operators that need a second bound typed in (`valueTo`). */
export const isScannerRangeOperator = (operator: ScannerFilterOperator) =>
  operator === 'between' || operator === 'outside';

/**
 * The deviation bands TradingView offers for `Above %` / `Below %`. An empty `to` means the
 * band is open-ended ("10% or more").
 */
export const SCANNER_PERCENT_RANGES: ReadonlyArray<{ from: string; to: string }> = [
  { from: '0', to: '3' },
  { from: '0', to: '5' },
  { from: '0', to: '10' },
  { from: '0', to: '20' },
  { from: '0', to: '30' },
  { from: '3', to: '' },
  { from: '5', to: '' },
  { from: '10', to: '' },
  { from: '15', to: '' },
  { from: '20', to: '' },
  { from: '30', to: '' },
  { from: '40', to: '' },
  { from: '50', to: '' },
  { from: '60', to: '' },
  { from: '70', to: '' },
  { from: '80', to: '' },
  { from: '90', to: '' },
];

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
  'hma',
  'vwma',
  'vwap',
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
  /** What a moving average is compared against. Defaults to the typed `value`. */
  target?: ScannerFilterTarget;
  /** Period of the target, when the target is a parameterized average. */
  targetLength?: string;
  /** Which line of a multi-line target (band, cloud) to compare against. */
  targetLine?: string;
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
  if ((filter.target ?? 'value') !== 'value') {
    // Compared against another series: only the percentage bands still need a number.
    if (!isScannerPercentOperator(filter.operator)) return true;
    if (parseScannerNumber(filter.value) === null) return false;
    // A half-typed `Between %` band is a no-op rather than a filter that matches nothing.
    return (
      !isScannerPercentRangeOperator(filter.operator) ||
      parseScannerNumber(filter.valueTo ?? '') !== null
    );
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
  const target = scannerFilterTargetColumn(filter);
  return [
    filter.field,
    scannerIndicatorColumn(filter.field, filter.length, filter.timeframe),
    ...(target ? [target] : []),
  ].join(':');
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
  if (!isScannerTargetedFilter(candidate)) return false;
  return NUMERIC_FILTER_FIELDS.has(field)
    ? NUMERIC_FILTER_OPERATORS.has(candidate.operator as ScannerFilterOperator) ||
        (isScannerMovingAverageField(field) &&
          SCANNER_MOVING_AVERAGE_OPERATORS.includes(candidate.operator as ScannerFilterOperator))
    : TEXT_FILTER_OPERATORS.has(candidate.operator as ScannerFilterOperator);
};

/**
 * Validates the target half of a filter: only moving averages may carry one, parameterized
 * targets must stay on their served grid, and the percentage bands need a real series to
 * measure against.
 */
const isScannerTargetedFilter = (candidate: Partial<ScannerFieldFilter>): boolean => {
  const field = candidate.field as ScannerFilterField;
  const target = candidate.target;
  const movingAverage = isScannerMovingAverageField(field);
  if (target !== undefined) {
    if (!movingAverage || !SCANNER_FILTER_TARGETS.includes(target)) return false;
    const lengths = SCANNER_TARGET_LENGTHS[target];
    if (candidate.targetLength !== undefined && !lengths?.includes(candidate.targetLength))
      return false;
    const lines = SCANNER_TARGET_LINES[target];
    if (candidate.targetLine !== undefined && !lines?.includes(candidate.targetLine)) return false;
  } else if (candidate.targetLength !== undefined || candidate.targetLine !== undefined) {
    return false;
  }
  const operator = candidate.operator as ScannerFilterOperator;
  const comparesSeries = target !== undefined && target !== 'value';
  if (isScannerPercentOperator(operator) && !comparesSeries) return false;
  if (isScannerCrossOperator(operator) && !comparesSeries) return false;
  if (isScannerRangeOperator(operator) && comparesSeries) return false;
  return true;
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

/** Evaluates a moving average against another series (price, band or another average). */
const matchesScannerTargetFilter = (row: ScannerRow, filter: ScannerFieldFilter): boolean => {
  const source = resolveScannerIndicatorValue(row, filter);
  const target = resolveScannerTargetValue(row, filter);
  if (source === undefined || target === undefined) return false;

  if (isScannerCrossOperator(filter.operator)) {
    const previousSource = resolveScannerPreviousIndicatorValue(row, filter);
    const previousTarget = resolveScannerTargetValue(row, filter, 1);
    if (previousSource === undefined || previousTarget === undefined) return false;
    const previousDifference = previousSource - previousTarget;
    const currentDifference = source - target;
    const crossedUp = previousDifference <= 0 && currentDifference > 0;
    const crossedDown = previousDifference >= 0 && currentDifference < 0;
    if (filter.operator === 'crossesUp') return crossedUp;
    if (filter.operator === 'crossesDown') return crossedDown;
    return crossedUp || crossedDown;
  }

  if (isScannerPercentOperator(filter.operator)) {
    if (target === 0) return false;
    const from = parseScannerNumber(filter.value);
    if (from === null) return false;
    const to = parseScannerNumber(filter.valueTo ?? '');
    if (isScannerPercentRangeOperator(filter.operator)) {
      // Signed band: positive is above the target, negative below, so one range covers
      // "2% to 7% above" (2→7), "2% to 7% below" (-7→-2) and "within ±3%" (-3→3).
      if (to === null) return false;
      const deviation = ((source - target) / Math.abs(target)) * 100;
      return deviation >= Math.min(from, to) && deviation <= Math.max(from, to);
    }
    const distance = filter.operator === 'abovePercent' ? source - target : target - source;
    const deviation = (distance / Math.abs(target)) * 100;
    return deviation >= from && (to === null || deviation <= to);
  }

  if (filter.operator === 'gt') return source > target;
  if (filter.operator === 'gte') return source >= target;
  if (filter.operator === 'lt') return source < target;
  if (filter.operator === 'lte') return source <= target;
  if (filter.operator === 'eq') return source === target;
  return false;
};

/** One row's verdict for one filter. Shared by the scan API, the MCP tool and the tests. */
export const matchesScannerFieldFilter = (row: ScannerRow, filter: ScannerFieldFilter): boolean => {
  if (!isScannerFieldFilterActive(filter)) return true;
  if (isScannerCrossField(filter.field)) {
    return resolveScannerCrossDirection(row, filter) === filter.value;
  }
  if ((filter.target ?? 'value') !== 'value') return matchesScannerTargetFilter(row, filter);

  const rowValue = isScannerIndicatorField(filter.field)
    ? resolveScannerIndicatorValue(row, filter)
    : row[filter.field];
  if (rowValue === undefined || rowValue === null) return false;
  if (typeof rowValue !== 'number') {
    const normalizedRow = rowValue.toLocaleLowerCase();
    const normalizedValue = filter.value.trim().toLocaleLowerCase();
    if (!normalizedValue) return true;
    if (filter.operator === 'is') return normalizedRow === normalizedValue;
    if (filter.operator === 'isNot') return normalizedRow !== normalizedValue;
    if (filter.operator === 'contains') return normalizedRow.includes(normalizedValue);
    return true;
  }

  const dateField = SCANNER_DATE_FILTER_FIELDS.includes(filter.field);
  const parseValue = (value: string) => {
    if (!dateField) return parseScannerNumber(value);
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : null;
  };
  const value = parseValue(filter.value);
  const valueTo = parseValue(filter.valueTo ?? '');
  if (value === null) return true;
  if (filter.operator === 'gt') return rowValue > value;
  if (filter.operator === 'gte') return rowValue >= value;
  if (filter.operator === 'lt') return rowValue < value;
  if (filter.operator === 'lte') return rowValue <= value;
  if (filter.operator === 'eq') return rowValue === value;
  if (isScannerRangeOperator(filter.operator)) {
    if (valueTo === null) return filter.operator === 'outside';
    const inside =
      rowValue >= Math.min(value, valueTo) && rowValue <= Math.max(value, valueTo);
    return filter.operator === 'between' ? inside : !inside;
  }
  return true;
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
      if (!matchesScannerFieldFilter(row, filter)) return false;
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
