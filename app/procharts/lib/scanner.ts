import {
  SCANNER_INDEXES,
  isScannerIndexId,
  type ScannerIndexId,
} from './scannerIndexes.ts';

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
  'marketCap',
  'peRatio',
] as const;
export type ScannerSortKey = (typeof SCANNER_SORT_KEYS)[number];
/** Dynamic sort/export column of a Change % filter on a non-default timeframe (`change|1W`). */
export type ScannerChangePercentColumn = `change|${string}`;
export type ScannerSort = ScannerSortKey | ScannerChangePercentColumn;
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
  'bollingerBands',
  'donchianChannels',
  'keltnerChannels',
  'ichimokuCloud',
  'psar',
  'rsi',
  'macd',
  'macdFourBarDivergence',
  'macdDivergence',
  'adx',
  'atr',
  'atrPercent',
  'supertrend',
  'srResistanceDistance',
  'srSupportDistance',
  'srVolumeResistanceDistance',
  'srVolumeSupportDistance',
  'trendlineResistanceDistance',
  'trendlineSupportDistance',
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
  'bollingerBands',
  'donchianChannels',
  'keltnerChannels',
  'ichimokuCloud',
  'psar',
  'rsi',
  'macd',
  'adx',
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
const SCANNER_MOVING_AVERAGE_FIELD_SET: ReadonlySet<string> = new Set(SCANNER_MOVING_AVERAGE_FIELDS);

export const isScannerMovingAverageField = (
  value: ScannerFilterField,
): value is ScannerMovingAverageField =>
  SCANNER_MOVING_AVERAGE_FIELD_SET.has(value);

/** Indicators that can compare their output against another price or indicator series. */
export const SCANNER_COMPARABLE_INDICATOR_FIELDS = [
  ...SCANNER_MOVING_AVERAGE_FIELDS,
  'bollingerBands',
  'donchianChannels',
  'keltnerChannels',
  'ichimokuCloud',
  'psar',
] as const;
export type ScannerComparableIndicatorField = (typeof SCANNER_COMPARABLE_INDICATOR_FIELDS)[number];
const SCANNER_COMPARABLE_INDICATOR_FIELD_SET: ReadonlySet<string> = new Set(SCANNER_COMPARABLE_INDICATOR_FIELDS);

export const isScannerComparableIndicatorField = (
  value: ScannerFilterField,
): value is ScannerComparableIndicatorField =>
  SCANNER_COMPARABLE_INDICATOR_FIELD_SET.has(value);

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
const SCANNER_INDICATOR_FIELD_SET: ReadonlySet<string> = new Set(SCANNER_INDICATOR_FIELDS);

export const isScannerIndicatorField = (
  value: ScannerFilterField,
): value is ScannerIndicatorField =>
  SCANNER_INDICATOR_FIELD_SET.has(value);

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
 * Two unrelated MACD divergence signals, deliberately kept as separate fields:
 * `macdFourBarDivergence` is the histogram-wave event served full-universe by the lake,
 * `macdDivergence` is the chart indicator's pivot divergence rebuilt from local bars.
 */
export const SCANNER_MACD_DIVERGENCE_FIELDS = [
  'macdFourBarDivergence',
  'macdDivergence',
] as const;
export type ScannerMacdDivergenceField = (typeof SCANNER_MACD_DIVERGENCE_FIELDS)[number];
export const SCANNER_MACD_DIVERGENCE_SIGNALS = ['buy', 'sell'] as const;
export type ScannerMacdDivergenceSignal = (typeof SCANNER_MACD_DIVERGENCE_SIGNALS)[number];
export const SCANNER_MACD_DIVERGENCE_TIMEFRAMES = SCANNER_INDICATOR_TIMEFRAMES;
export type ScannerMacdDivergenceTimeframe = ScannerIndicatorTimeframe;

export const isScannerMacdDivergenceTimeframe = (
  value: string | undefined,
): value is ScannerMacdDivergenceTimeframe =>
  SCANNER_MACD_DIVERGENCE_TIMEFRAMES.includes(value as ScannerMacdDivergenceTimeframe);

export const isScannerMacdDivergenceField = (
  value: ScannerFilterField,
): value is ScannerMacdDivergenceField =>
  SCANNER_MACD_DIVERGENCE_FIELDS.includes(value as ScannerMacdDivergenceField);

/** Served by the canonical market-data lake screen. */
export const isScannerMacdFourBarDivergenceField = (
  value: ScannerFilterField,
): value is 'macdFourBarDivergence' => value === 'macdFourBarDivergence';

/** Rebuilt locally from cached bars, like Supertrend and the level filters. */
export const isScannerMacdPivotDivergenceField = (
  value: ScannerFilterField,
): value is 'macdDivergence' => value === 'macdDivergence';

export type ScannerSupertrendField = 'supertrend';
export type ScannerSupertrendDirection = ScannerCrossDirection;
export const SCANNER_SUPERTREND_DIRECTIONS = SCANNER_CROSS_DIRECTIONS;
export const SCANNER_MAX_SUPERTREND_AGE = 100;

export const isScannerSupertrendField = (
  value: ScannerFilterField,
): value is ScannerSupertrendField => value === 'supertrend';

/** Exact Supertrend age is a whole number of candles; one is the current flip candle. */
export const parseScannerSupertrendAge = (value: string | undefined): number | null => {
  const normalized = (value ?? '').trim();
  if (!/^\d{1,3}$/.test(normalized)) return null;
  const parsed = Number(normalized);
  return parsed >= 1 && parsed <= SCANNER_MAX_SUPERTREND_AGE ? parsed : null;
};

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
  bollingerBands: ['20', '50'],
  donchianChannels: [],
  keltnerChannels: [],
  ichimokuCloud: [],
  psar: [],
  rsi: ['2', '3', '4', '5', '7', '9', '10', '14', '20', '21', '30'],
  macd: [],
  adx: [],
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
  bollingerBands: '20',
  donchianChannels: '',
  keltnerChannels: '',
  ichimokuCloud: '',
  psar: '',
  rsi: '14',
  macd: '',
  adx: '',
  atr: '14',
  atrPercent: '14',
  relativeVolume: '',
};
export const SCANNER_CROSS_DEFAULT_SLOW_LENGTH = '21';

/** Selectable source plots for the provider's multi-line technical indicators. */
export const SCANNER_INDICATOR_LINES: Partial<Record<ScannerIndicatorField, readonly string[]>> = {
  bollingerBands: ['upper', 'basis', 'lower'],
  donchianChannels: ['upper', 'middle', 'lower'],
  keltnerChannels: ['upper', 'basis', 'lower'],
  ichimokuCloud: ['conversion', 'base', 'lead1', 'lead2'],
};

export const SCANNER_INDICATOR_LINE_VALUES = Array.from(
  new Set(Object.values(SCANNER_INDICATOR_LINES).flatMap((lines) => lines ?? [])),
);

export const scannerIndicatorDefaultLine = (field: ScannerIndicatorField): string | undefined =>
  SCANNER_INDICATOR_LINES[field]?.[0];

const SCANNER_LINE_INDICATOR_COLUMNS: Partial<
  Record<ScannerIndicatorField, Record<string, string>>
> = {
  bollingerBands: { upper: 'BB.upper', basis: 'BB.basis', lower: 'BB.lower' },
  donchianChannels: {
    upper: 'DonchCh20.Upper',
    middle: 'DonchCh20.Middle',
    lower: 'DonchCh20.Lower',
  },
  keltnerChannels: {
    upper: 'KltChnl.upper',
    basis: 'KltChnl.basis',
    lower: 'KltChnl.lower',
  },
  ichimokuCloud: {
    conversion: 'Ichimoku.CLine',
    base: 'Ichimoku.BLine',
    lead1: 'Ichimoku.Lead1',
    lead2: 'Ichimoku.Lead2',
  },
};
/**
 * Budget for the extra columns one scan may request. A cross against another average costs
 * four (both sides, current and previous bar), so this is a flat allowance rather than one
 * slot per indicator field.
 */
export const SCANNER_MAX_DYNAMIC_INDICATOR_COLUMNS = 16;

const indicatorTimeframeSuffix = (timeframe?: string) =>
  !timeframe || timeframe === SCANNER_DEFAULT_INDICATOR_TIMEFRAME ? '' : `|${timeframe}`;

/** Distinct series prefixes, so the two divergence signals can be filtered side by side. */
const MACD_DIVERGENCE_COLUMN_PREFIXES: Record<ScannerMacdDivergenceField, string> = {
  macdFourBarDivergence: 'M4D',
  macdDivergence: 'MPD',
};

/** Synthetic local-series key for a latest-bar MACD divergence event. */
export const scannerMacdDivergenceColumn = (
  field: ScannerMacdDivergenceField,
  timeframe?: string,
): string => `${MACD_DIVERGENCE_COLUMN_PREFIXES[field]}${indicatorTimeframeSuffix(timeframe)}`;

/**
 * The TradingView scan column serving a Change % filter on a non-default timeframe
 * (`change|1W` and friends). The default daily change already rides every row as
 * `row.changePercent`, so it needs no extra column.
 */
export const scannerChangePercentColumn = (timeframe?: string): ScannerChangePercentColumn | undefined => {
  const suffix = indicatorTimeframeSuffix(timeframe);
  return suffix ? (`change${suffix}` as ScannerChangePercentColumn) : undefined;
};

/** The dynamic Change % column a sort key names, when it is one (`change|1W`). */
export const scannerSortChangePercentColumn = (
  sort: string,
): ScannerChangePercentColumn | undefined => {
  const separator = sort.indexOf('|');
  if (separator === -1 || sort.slice(0, separator) !== 'change') return undefined;
  const timeframe = sort.slice(separator + 1);
  if (!SCANNER_INDICATOR_TIMEFRAMES.includes(timeframe as ScannerIndicatorTimeframe)) {
    return undefined;
  }
  const column = scannerChangePercentColumn(timeframe);
  return column === sort ? column : undefined;
};

export const scannerIndicatorColumn = (
  field: ScannerIndicatorField,
  length?: string,
  timeframe?: string,
  offset = 0,
  line?: string,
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
  const lineColumns = SCANNER_LINE_INDICATOR_COLUMNS[field];
  if (lineColumns) {
    const resolvedLine = line ?? scannerIndicatorDefaultLine(field) ?? '';
    const base = lineColumns[resolvedLine] ?? lineColumns[scannerIndicatorDefaultLine(field) ?? ''];
    if (base) {
      const bollingerLength = field === 'bollingerBands' && length === '50' ? '_50' : '';
      return `${base}${bollingerLength}${history}${suffix}`;
    }
  }
  if (field === 'psar') return `P.SAR${history}${suffix}`;
  if (field === 'rsi') {
    const resolvedLength = length || SCANNER_INDICATOR_DEFAULT_LENGTH.rsi;
    return `${resolvedLength === '14' ? 'RSI' : `RSI${resolvedLength}`}${history}${suffix}`;
  }
  if (field === 'atr' || field === 'atrPercent') return `ATR${history}${suffix}`;
  if (field === 'relativeVolume') return `relative_volume_10d_calc${history}${suffix}`;
  if (field === 'adx') return `ADX${history}${suffix}`;
  return `MACD.macd${history}${suffix}`;
};

/**
 * What a comparable-indicator filter measures against: a typed number, one of the bar's
 * prices, or another indicator. Mirrors TradingView's `TARGET` list.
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
  bollingerBands: SCANNER_INDICATOR_LENGTHS.bollingerBands,
};

/** Targets that plot several lines; the filter picks which one to compare against. */
export const SCANNER_TARGET_LINES: Partial<Record<ScannerFilterTarget, readonly string[]>> = {
  bollingerBands: SCANNER_INDICATOR_LINES.bollingerBands!,
  donchianChannels: SCANNER_INDICATOR_LINES.donchianChannels!,
  keltnerChannels: SCANNER_INDICATOR_LINES.keltnerChannels!,
  ichimokuCloud: SCANNER_INDICATOR_LINES.ichimokuCloud!,
};

const TARGET_BASE_COLUMNS: Partial<Record<ScannerFilterTarget, string>> = {
  price: 'close',
  open: 'open',
  high: 'high',
  low: 'low',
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
  bollingerBands: 'bollingerBands',
  donchianChannels: 'donchianChannels',
  keltnerChannels: 'keltnerChannels',
  ichimokuCloud: 'ichimokuCloud',
  psar: 'psar',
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
      filter.targetLine || scannerTargetDefaultLine(target),
    );
  }
  const base = TARGET_BASE_COLUMNS[target];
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
  ATR: 'atr',
  relative_volume_10d_calc: 'relativeVolume10d',
};

const scannerIndicatorColumns = (filter: ScannerFieldFilter): string[] => {
  if (!isScannerIndicatorField(filter.field)) return [];
  if (!isScannerCrossField(filter.field)) {
    const columns = [
      scannerIndicatorColumn(filter.field, filter.length, filter.timeframe, 0, filter.line),
    ];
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
        filter.line,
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
  const column = scannerIndicatorColumn(
    filter.field,
    filter.length,
    filter.timeframe,
    0,
    filter.line,
  );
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
  const column = scannerIndicatorColumn(
    filter.field,
    filter.length,
    filter.timeframe,
    1,
    filter.line,
  );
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
    const changeColumn =
      filter.field === 'changePercent' ? scannerChangePercentColumn(filter.timeframe) : undefined;
    if (
      (!isScannerIndicatorField(filter.field) && !changeColumn) ||
      !isScannerFieldFilterActive(filter) ||
      collectedFilters.has(scannerFilterIdentity(filter))
    )
      continue;
    collectedFilters.add(scannerFilterIdentity(filter));
    const nextColumns = (
      changeColumn ? [changeColumn] : scannerDynamicIndicatorColumns(filter)
    ).filter((column) => !columns.has(column));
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
      (isScannerMacdDivergenceField(filter.field) && isScannerFieldFilterActive(filter)) ||
      ((isScannerIndicatorField(filter.field) ||
        SCANNER_LEGACY_INDICATOR_FIELDS.includes(filter.field as ScannerLegacyIndicatorField)) &&
        isScannerFieldFilterActive(filter)) ||
      isScannerSlopeFilterActive(filter) ||
      // A Change % chip on another timeframe is served as a technicals column too.
      (filter.field === 'changePercent' &&
        isScannerFieldFilterActive(filter) &&
        scannerChangePercentColumn(filter.timeframe) !== undefined),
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
  'is',
  'isNot',
  'contains',
  'missing',
] as const;
export type ScannerFilterOperator = (typeof SCANNER_FILTER_OPERATORS)[number];

/** Conditions offered by comparable-indicator filters, in TradingView's own order. */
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
];

/**
 * Conditions an Auto Trend Line filter offers. The numeric band screens how far price sits from
 * the line; the crosses screen the bar price actually goes through it, which the horizontal S/R
 * levels have no equivalent for because their distance already answers "has it broken".
 */
export const SCANNER_TRENDLINE_OPERATORS: readonly ScannerFilterOperator[] = [
  'gt',
  'gte',
  'lt',
  'lte',
  'eq',
  'between',
  'crosses',
  'crossesUp',
  'crossesDown',
];

export const isScannerCrossOperator = (operator: ScannerFilterOperator) =>
  operator === 'crosses' || operator === 'crossesUp' || operator === 'crossesDown';

export const isScannerPercentOperator = (operator: ScannerFilterOperator) =>
  operator === 'abovePercent' || operator === 'belowPercent';

/** Operators that need a second bound typed in (`valueTo`). */
export const isScannerRangeOperator = (operator: ScannerFilterOperator) =>
  operator === 'between' || operator === 'outside';

/**
 * Averages the scanner can compare against their own past: TradingView's columns stop at
 * `[2]`, so both ends of a slope are rebuilt locally from daily closes, and only these two
 * averages are defined by closes alone.
 */
export const SCANNER_SLOPE_FIELDS = ['sma', 'ema'] as const;
export type ScannerSlopeField = (typeof SCANNER_SLOPE_FIELDS)[number];
const SCANNER_SLOPE_FIELD_SET: ReadonlySet<string> = new Set(SCANNER_SLOPE_FIELDS);

export const isScannerSlopeField = (value: ScannerFilterField): value is ScannerSlopeField =>
  SCANNER_SLOPE_FIELD_SET.has(value);

/** Conditions the slope row offers, reusing the vocabulary the chip already speaks. */
export const SCANNER_SLOPE_OPERATORS: readonly ScannerFilterOperator[] = [
  'gt',
  'lt',
  'abovePercent',
  'belowPercent',
];

/** Keeps the daily-close history one slope scan needs bounded. */
export const SCANNER_MAX_SLOPE_LOOKBACK = 400;

/**
 * The S/R Breaks levels, measured against the last price. TradingView serves no pivot column,
 * so both are rebuilt locally from daily bars with the very pivot rule the chart draws, and
 * the filter reads the gap to the level as a signed percentage: positive while the level is
 * still ahead of price, negative once price has broken through it.
 */
export const SCANNER_BREAK_LEVEL_FIELDS = ['srResistanceDistance', 'srSupportDistance'] as const;
export type ScannerBreakLevelField = (typeof SCANNER_BREAK_LEVEL_FIELDS)[number];

export const SCANNER_VOLUME_LEVEL_FIELDS = [
  'srVolumeResistanceDistance',
  'srVolumeSupportDistance',
] as const;
export type ScannerVolumeLevelField = (typeof SCANNER_VOLUME_LEVEL_FIELDS)[number];

/**
 * The Auto Trend Lines levels. Same signed-distance contract as the two S/R families, on the
 * sloped geometry the `auto-trend-lines` indicator draws rather than a horizontal pivot level.
 */
export const SCANNER_TRENDLINE_LEVEL_FIELDS = [
  'trendlineResistanceDistance',
  'trendlineSupportDistance',
] as const;
export type ScannerTrendlineLevelField = (typeof SCANNER_TRENDLINE_LEVEL_FIELDS)[number];

export const SCANNER_LEVEL_FIELDS = [
  ...SCANNER_BREAK_LEVEL_FIELDS,
  ...SCANNER_VOLUME_LEVEL_FIELDS,
  ...SCANNER_TRENDLINE_LEVEL_FIELDS,
] as const;
export type ScannerLevelField = (typeof SCANNER_LEVEL_FIELDS)[number];
const SCANNER_LEVEL_FIELD_SET: ReadonlySet<string> = new Set(SCANNER_LEVEL_FIELDS);
const SCANNER_BREAK_LEVEL_FIELD_SET: ReadonlySet<string> = new Set(SCANNER_BREAK_LEVEL_FIELDS);
const SCANNER_VOLUME_LEVEL_FIELD_SET: ReadonlySet<string> = new Set(SCANNER_VOLUME_LEVEL_FIELDS);
const SCANNER_TRENDLINE_LEVEL_FIELD_SET: ReadonlySet<string> = new Set(SCANNER_TRENDLINE_LEVEL_FIELDS);

export const isScannerLevelField = (value: ScannerFilterField): value is ScannerLevelField =>
  SCANNER_LEVEL_FIELD_SET.has(value);

export const isScannerBreakLevelField = (
  value: ScannerFilterField,
): value is ScannerBreakLevelField =>
  SCANNER_BREAK_LEVEL_FIELD_SET.has(value);

export const isScannerVolumeLevelField = (
  value: ScannerFilterField,
): value is ScannerVolumeLevelField =>
  SCANNER_VOLUME_LEVEL_FIELD_SET.has(value);

export const isScannerTrendlineLevelField = (
  value: ScannerFilterField,
): value is ScannerTrendlineLevelField =>
  SCANNER_TRENDLINE_LEVEL_FIELD_SET.has(value);

export const isScannerResistanceLevelField = (value: ScannerLevelField) =>
  value === 'srResistanceDistance' ||
  value === 'srVolumeResistanceDistance' ||
  value === 'trendlineResistanceDistance';

/** The indicator's own Left Bars / Right Bars defaults, and the cap one scan may ask for. */
export const SCANNER_PIVOT_BARS_DEFAULT = '15';
export const SCANNER_MAX_PIVOT_BARS = 100;

/** Pivot bars are typed, so they are whole bars inside the cap or nothing. */
export const parseScannerPivotBars = (value: string | undefined): number | null => {
  const normalized = (value ?? '').trim();
  if (!/^\d{1,3}$/.test(normalized)) return null;
  const parsed = Number(normalized);
  return parsed >= 1 && parsed <= SCANNER_MAX_PIVOT_BARS ? parsed : null;
};

/**
 * Synthetic `row.technicals` key for a locally rebuilt S/R level. Like the slope keys, the
 * `@` never appears in a TradingView column, so these cannot collide with a fetched one. The
 * timeframe rides in the same `|1W` suffix `scannerIndicatorColumn` uses, and is left off the
 * daily default for the same reason it is there.
 */
export const scannerLevelColumn = (
  field: ScannerBreakLevelField,
  leftBars: string | number = SCANNER_PIVOT_BARS_DEFAULT,
  rightBars: string | number = SCANNER_PIVOT_BARS_DEFAULT,
  timeframe?: string,
): string =>
  `${field === 'srResistanceDistance' ? 'SRR' : 'SRS'}@${leftBars || SCANNER_PIVOT_BARS_DEFAULT}:${
    rightBars || SCANNER_PIVOT_BARS_DEFAULT
  }${indicatorTimeframeSuffix(timeframe)}`;

/** Synthetic keys for the nearest default S/R Vol levels drawn on one timeframe. */
export const scannerVolumeLevelColumn = (
  field: ScannerVolumeLevelField,
  timeframe?: string,
): string =>
  `${field === 'srVolumeResistanceDistance' ? 'SRVR' : 'SRVS'}${indicatorTimeframeSuffix(
    timeframe,
  )}`;

/** Synthetic key for the nearest Auto Trend Line's price at the last bar. */
export const scannerTrendlineColumn = (
  field: ScannerTrendlineLevelField,
  timeframe?: string,
): string =>
  `${field === 'trendlineResistanceDistance' ? 'ATLR' : 'ATLS'}${indicatorTimeframeSuffix(
    timeframe,
  )}`;

/**
 * Synthetic key for the same line one bar back, held as `close − line` rather than as a level.
 * Only its sign is read, by the cross conditions, and keeping the subtraction on the side that
 * owns both numbers means the evaluator never has to pair a stored level with a stored close.
 */
export const scannerTrendlinePreviousColumn = (
  field: ScannerTrendlineLevelField,
  timeframe?: string,
): string =>
  `${field === 'trendlineResistanceDistance' ? 'ATLRX' : 'ATLSX'}${indicatorTimeframeSuffix(
    timeframe,
  )}`;

/** Synthetic keys for the built-in Supertrend's current direction and consecutive-candle age. */
export type ScannerSupertrendDirectionColumn = `STD${string}`;
export type ScannerSupertrendAgeColumn = `STA${string}`;
export type ScannerSupertrendColumn = ScannerSupertrendDirectionColumn | ScannerSupertrendAgeColumn;

export const scannerSupertrendDirectionColumn = (
  timeframe?: string,
): ScannerSupertrendDirectionColumn => `STD${indicatorTimeframeSuffix(timeframe)}`;

export const scannerSupertrendAgeColumn = (timeframe?: string): ScannerSupertrendAgeColumn =>
  `STA${indicatorTimeframeSuffix(timeframe)}`;

/** The lookback is typed, so it is whole bars inside the cap or nothing. */
export const parseScannerSlopeLookback = (value: string | undefined): number | null => {
  const normalized = (value ?? '').trim();
  if (!/^\d{1,3}$/.test(normalized)) return null;
  const parsed = Number(normalized);
  return parsed >= 1 && parsed <= SCANNER_MAX_SLOPE_LOOKBACK ? parsed : null;
};

/**
 * Synthetic `row.technicals` key for a locally rebuilt average, `lookback` bars back. The
 * `@` never appears in a TradingView column, so these cannot collide with a fetched one.
 */
export const scannerSlopeColumn = (
  field: ScannerSlopeField,
  length?: string,
  lookback = 0,
): string =>
  `${field === 'sma' ? 'SMA' : 'EMA'}${length || SCANNER_INDICATOR_DEFAULT_LENGTH[field]}@${lookback}`;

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
  'bollingerBands',
  'donchianChannels',
  'keltnerChannels',
  'ichimokuCloud',
  'psar',
  'rsi',
  'macd',
  'adx',
  'atr',
  'atrPercent',
  'srResistanceDistance',
  'srSupportDistance',
  'srVolumeResistanceDistance',
  'srVolumeSupportDistance',
  'trendlineResistanceDistance',
  'trendlineSupportDistance',
  'analystRating',
];
export const SCANNER_DATE_FILTER_FIELDS: readonly ScannerFilterField[] = [
  'earningsNextDate',
  'earningsDate',
];
// Membership sets for the two lists above. isScannerFieldFilterActive and
// matchesScannerFieldFilter consult them once per row per filter, and
// SCANNER_NUMERIC_FILTER_FIELDS alone is 86 entries, so a linear .includes() there cost
// roughly a million comparisons on a full 20k-row scan.
const SCANNER_NUMERIC_FILTER_FIELD_SET: ReadonlySet<string> = new Set(SCANNER_NUMERIC_FILTER_FIELDS);
const SCANNER_DATE_FILTER_FIELD_SET: ReadonlySet<string> = new Set(SCANNER_DATE_FILTER_FIELDS);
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
  'missing',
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
  /** Selected output plot for a multi-line source indicator. */
  line?: string;
  /** What a comparable indicator is measured against. Defaults to the typed `value`. */
  target?: ScannerFilterTarget;
  /** Period of the target, when the target is a parameterized average. */
  targetLength?: string;
  /** Which line of a multi-line target (band, cloud) to compare against. */
  targetLine?: string;
  /** Extra condition on the average's own past. Set together with `slopeLookback`. */
  slopeOperator?: ScannerFilterOperator;
  /** How many bars back the slope reads, as whole daily bars. */
  slopeLookback?: string;
  /** Lower percentage bound of the move, for the slope's percentage conditions. */
  slopeValue?: string;
  /** Optional upper percentage bound of the move. */
  slopeValueTo?: string;
  /** Exact candles in the current Supertrend direction; one is the flip candle. */
  trendAge?: string;
  /** Requires the chosen Supertrend direction on every supported scanner timeframe. */
  allTimeframes?: true;
}

export interface ScannerSlopeRequest {
  field: ScannerSlopeField;
  length: string;
  lookback: number;
}

/** One pivot geometry a scan has to rebuild. Both levels come out of the same pass. */
export interface ScannerLevelRequest {
  leftBars: number;
  rightBars: number;
  timeframe: ScannerIndicatorTimeframe;
}

export interface ScannerVolumeLevelRequest {
  timeframe: ScannerIndicatorTimeframe;
}

export interface ScannerTrendlineRequest {
  timeframe: ScannerIndicatorTimeframe;
}

export interface ScannerSupertrendRequest {
  timeframe: ScannerIndicatorTimeframe;
}

export interface ScannerMacdDivergenceRequest {
  field: ScannerMacdDivergenceField;
  timeframe: ScannerMacdDivergenceTimeframe;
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
  /** Canonical TradingView index ids this stock belongs to (for example `SP:SPX`). */
  indexIds?: ScannerIndexId[];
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
  /** Optional at the persistence boundary so saved screens from before index filtering remain valid. */
  indexIds?: ScannerIndexId[];
  query: string;
  minPrice: string;
  maxPrice: string;
  minChange: string;
  maxChange: string;
  minVolume: string;
  maxVolume: string;
  fieldFilters?: ScannerFieldFilter[];
  sort: ScannerSort;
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
  indexIds: [],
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

const SCANNER_NUMBER_PATTERN = /^([+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?)\s*([KMBT])?$/i;

/**
 * Parsed filter values, memoized by input string.
 *
 * A scan calls this once per row per filter with the *same* handful of strings — the
 * filter's own value never varies across rows — so on a 20k-row scan the uncached version
 * ran the regex (plus a trim and a replaceAll allocation) hundreds of thousands of times
 * to get a few distinct answers. The key space is user-typed filter text, so the cache is
 * bounded and dropped wholesale rather than grown without limit.
 */
const scannerNumberCache = new Map<string, number | null>();
const SCANNER_NUMBER_CACHE_LIMIT = 512;

export const parseScannerNumber = (value: string): number | null => {
  const cached = scannerNumberCache.get(value);
  if (cached !== undefined) return cached;

  const parsed = parseScannerNumberUncached(value);
  if (scannerNumberCache.size >= SCANNER_NUMBER_CACHE_LIMIT) scannerNumberCache.clear();
  scannerNumberCache.set(value, parsed);
  return parsed;
};

const parseScannerNumberUncached = (value: string): number | null => {
  const normalized = value.trim().replaceAll(',', '');
  if (!normalized) return null;
  const match = normalized.match(SCANNER_NUMBER_PATTERN);
  if (!match) return null;
  const multiplier = match[2] ? SCANNER_NUMBER_MULTIPLIERS[match[2].toLocaleUpperCase()] : 1;
  const parsed = Number(match[1]) * multiplier;
  return Number.isFinite(parsed) ? parsed : null;
};

export function isScannerFieldFilterActive(filter: ScannerFieldFilter): boolean {
  if (filter.operator === 'missing') return true;
  if (isScannerMacdDivergenceField(filter.field)) {
    return (
      filter.operator === 'is' &&
      SCANNER_MACD_DIVERGENCE_SIGNALS.includes(filter.value as ScannerMacdDivergenceSignal)
    );
  }
  if (isScannerSupertrendField(filter.field)) return isScannerSupertrendFilterActive(filter);
  if (isScannerCrossField(filter.field)) {
    return SCANNER_CROSS_DIRECTIONS.includes(filter.value as ScannerCrossDirection);
  }
  // A trend-line cross screens an event, so there is no number to type and nothing to wait for.
  if (isScannerTrendlineLevelField(filter.field) && isScannerCrossOperator(filter.operator)) {
    return true;
  }
  if ((filter.target ?? 'value') !== 'value') {
    // Compared against another series: only the percentage bands still need a number.
    if (!isScannerPercentOperator(filter.operator)) return true;
    return parseScannerNumber(filter.value) !== null;
  }
  if (SCANNER_DATE_FILTER_FIELD_SET.has(filter.field)) {
    return Number.isFinite(Date.parse(filter.value));
  }
  if (SCANNER_NUMERIC_FILTER_FIELD_SET.has(filter.field)) {
    return parseScannerNumber(filter.value) !== null;
  }
  return filter.value.trim().length > 0;
}

export function isScannerSupertrendFilterActive(filter: ScannerFieldFilter): boolean {
  if (!isScannerSupertrendField(filter.field) || filter.operator !== 'is') return false;
  if (!SCANNER_SUPERTREND_DIRECTIONS.includes(filter.value as ScannerSupertrendDirection)) {
    return false;
  }
  if (filter.allTimeframes && filter.trendAge !== undefined) return false;
  return filter.trendAge === undefined || parseScannerSupertrendAge(filter.trendAge) !== null;
}

/**
 * Whether the filter carries a usable slope condition. The lookback is what switches the
 * row on, and daily closes are the only history behind it, so it stays on the daily
 * timeframe.
 */
export function isScannerSlopeFilterActive(filter: ScannerFieldFilter): boolean {
  if (!isScannerSlopeField(filter.field)) return false;
  if (
    (filter.timeframe ?? SCANNER_DEFAULT_INDICATOR_TIMEFRAME) !==
    SCANNER_DEFAULT_INDICATOR_TIMEFRAME
  )
    return false;
  if (parseScannerSlopeLookback(filter.slopeLookback) === null) return false;
  const operator = filter.slopeOperator;
  if (!operator || !SCANNER_SLOPE_OPERATORS.includes(operator)) return false;
  if (!isScannerPercentOperator(operator)) return true;
  return parseScannerNumber(filter.slopeValue ?? '') !== null;
}

/** The averages a query has to rebuild locally, one entry per length and lookback. */
export const collectScannerSlopeRequests = (
  fieldFilters: readonly ScannerFieldFilter[] = [],
): ScannerSlopeRequest[] => {
  const requests = new Map<string, ScannerSlopeRequest>();
  for (const filter of fieldFilters) {
    if (!isScannerSlopeFilterActive(filter)) continue;
    const field = filter.field as ScannerSlopeField;
    const length = filter.length || SCANNER_INDICATOR_DEFAULT_LENGTH[field];
    const lookback = parseScannerSlopeLookback(filter.slopeLookback)!;
    requests.set(`${field}:${length}:${lookback}`, { field, length, lookback });
  }
  return Array.from(requests.values());
};

/** The same filters without their slope halves, for the pass that picks the candidates. */
export const stripScannerSlopes = (
  fieldFilters: readonly ScannerFieldFilter[] = [],
): ScannerFieldFilter[] =>
  fieldFilters.map((filter) => {
    const stripped: ScannerFieldFilter = { ...filter };
    delete stripped.slopeOperator;
    delete stripped.slopeLookback;
    delete stripped.slopeValue;
    delete stripped.slopeValueTo;
    return stripped;
  });

/**
 * Whether the filter screens an S/R level. The pivot bars fall back to the indicator's own
 * defaults, so a chip that types neither still means something.
 */
export const isScannerLevelFilterActive = (filter: ScannerFieldFilter): boolean =>
  isScannerLevelField(filter.field) && isScannerFieldFilterActive(filter);

/** The pivot geometries a query has to rebuild, one entry per left/right/timeframe triple. */
export const collectScannerLevelRequests = (
  fieldFilters: readonly ScannerFieldFilter[] = [],
): ScannerLevelRequest[] => {
  const requests = new Map<string, ScannerLevelRequest>();
  for (const filter of fieldFilters) {
    if (!isScannerBreakLevelField(filter.field) || !isScannerLevelFilterActive(filter)) continue;
    const leftBars = parseScannerPivotBars(filter.length ?? SCANNER_PIVOT_BARS_DEFAULT);
    const rightBars = parseScannerPivotBars(filter.length2 ?? SCANNER_PIVOT_BARS_DEFAULT);
    if (leftBars === null || rightBars === null) continue;
    const timeframe = scannerLevelTimeframe(filter);
    requests.set(`${leftBars}:${rightBars}:${timeframe}`, { leftBars, rightBars, timeframe });
  }
  return Array.from(requests.values());
};

/** S/R Vol uses the chart's shared defaults, so only its timeframe distinguishes a request. */
export const collectScannerVolumeLevelRequests = (
  fieldFilters: readonly ScannerFieldFilter[] = [],
): ScannerVolumeLevelRequest[] => {
  const requests = new Map<ScannerIndicatorTimeframe, ScannerVolumeLevelRequest>();
  for (const filter of fieldFilters) {
    if (!isScannerVolumeLevelField(filter.field) || !isScannerLevelFilterActive(filter)) continue;
    const timeframe = scannerLevelTimeframe(filter);
    requests.set(timeframe, { timeframe });
  }
  return Array.from(requests.values());
};

/** Auto Trend Lines likewise run on the indicator's own defaults, one geometry per timeframe. */
export const collectScannerTrendlineRequests = (
  fieldFilters: readonly ScannerFieldFilter[] = [],
): ScannerTrendlineRequest[] => {
  const requests = new Map<ScannerIndicatorTimeframe, ScannerTrendlineRequest>();
  for (const filter of fieldFilters) {
    if (!isScannerTrendlineLevelField(filter.field) || !isScannerLevelFilterActive(filter)) continue;
    const timeframe = scannerLevelTimeframe(filter);
    requests.set(timeframe, { timeframe });
  }
  return Array.from(requests.values());
};

/** One request per timeframe; an all-timeframe alignment expands to the complete supported set. */
export const scannerSupertrendTimeframes = (
  filter: ScannerFieldFilter,
): readonly ScannerIndicatorTimeframe[] => {
  if (filter.allTimeframes) return SCANNER_INDICATOR_TIMEFRAMES;
  return [
    SCANNER_INDICATOR_TIMEFRAMES.includes(filter.timeframe as ScannerIndicatorTimeframe)
      ? (filter.timeframe as ScannerIndicatorTimeframe)
      : SCANNER_DEFAULT_INDICATOR_TIMEFRAME,
  ];
};

export const collectScannerSupertrendRequests = (
  fieldFilters: readonly ScannerFieldFilter[] = [],
): ScannerSupertrendRequest[] => {
  const requests = new Map<ScannerIndicatorTimeframe, ScannerSupertrendRequest>();
  for (const filter of fieldFilters) {
    if (!isScannerSupertrendFilterActive(filter)) continue;
    for (const timeframe of scannerSupertrendTimeframes(filter)) {
      requests.set(timeframe, { timeframe });
    }
  }
  return Array.from(requests.values());
};

/**
 * One default-settings MACD divergence calculation per requested field and timeframe.
 * `include` narrows to a single signal, because the two are served by different backends.
 */
export const collectScannerMacdDivergenceRequests = (
  fieldFilters: readonly ScannerFieldFilter[] = [],
  include: (field: ScannerFilterField) => boolean = isScannerMacdDivergenceField,
): ScannerMacdDivergenceRequest[] => {
  const requests = new Map<string, ScannerMacdDivergenceRequest>();
  for (const filter of fieldFilters) {
    if (!isScannerMacdDivergenceField(filter.field) || !isScannerFieldFilterActive(filter)) {
      continue;
    }
    if (!include(filter.field)) continue;
    const timeframe = scannerLevelTimeframe(filter);
    if (!isScannerMacdDivergenceTimeframe(timeframe)) continue;
    requests.set(`${filter.field}:${timeframe}`, { field: filter.field, timeframe });
  }
  return Array.from(requests.values());
};

/** The timeframe a level filter reads, defaulting the way every indicator filter does. */
export const scannerLevelTimeframe = (filter: ScannerFieldFilter): ScannerIndicatorTimeframe =>
  SCANNER_INDICATOR_TIMEFRAMES.includes(filter.timeframe as ScannerIndicatorTimeframe)
    ? (filter.timeframe as ScannerIndicatorTimeframe)
    : SCANNER_DEFAULT_INDICATOR_TIMEFRAME;

export const resolveScannerSupertrendDirection = (
  row: ScannerRow,
  timeframe: ScannerIndicatorTimeframe,
): number | undefined => {
  const value = row.technicals?.[scannerSupertrendDirectionColumn(timeframe)];
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
};

export const resolveScannerSupertrendAge = (
  row: ScannerRow,
  timeframe: ScannerIndicatorTimeframe,
): number | undefined => {
  const value = row.technicals?.[scannerSupertrendAgeColumn(timeframe)];
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
};

export const resolveScannerMacdDivergenceSignal = (
  row: ScannerRow,
  field: ScannerMacdDivergenceField,
  timeframe: ScannerIndicatorTimeframe,
): ScannerMacdDivergenceSignal | undefined => {
  const value = row.technicals?.[scannerMacdDivergenceColumn(field, timeframe)];
  return value === 1 ? 'buy' : value === -1 ? 'sell' : undefined;
};

/**
 * The gap between the last price and the level, as a signed percentage of price. Positive
 * while the break is still ahead — resistance above, support below — and negative once price
 * has already crossed it.
 */
export const resolveScannerLevelValue = (
  row: ScannerRow,
  filter: ScannerFieldFilter,
): number | undefined => {
  if (!isScannerLevelField(filter.field)) return undefined;
  let level: number | undefined;
  if (isScannerBreakLevelField(filter.field)) {
    const leftBars = parseScannerPivotBars(filter.length ?? SCANNER_PIVOT_BARS_DEFAULT);
    const rightBars = parseScannerPivotBars(filter.length2 ?? SCANNER_PIVOT_BARS_DEFAULT);
    if (leftBars === null || rightBars === null) return undefined;
    level =
      row.technicals?.[
        scannerLevelColumn(filter.field, leftBars, rightBars, scannerLevelTimeframe(filter))
      ];
  } else if (isScannerTrendlineLevelField(filter.field)) {
    level = row.technicals?.[scannerTrendlineColumn(filter.field, scannerLevelTimeframe(filter))];
  } else {
    level = row.technicals?.[scannerVolumeLevelColumn(filter.field, scannerLevelTimeframe(filter))];
  }
  if (typeof level !== 'number' || !Number.isFinite(level)) return undefined;
  if (!Number.isFinite(row.price) || row.price <= 0) return undefined;
  const distance = isScannerResistanceLevelField(filter.field)
    ? level - row.price
    : row.price - level;
  return (distance / row.price) * 100;
};

/**
 * The bar price goes through the line, rather than how far away it is. Read as the difference
 * `price − line` changing sign between the previous bar and now — the same rule
 * `matchesScannerTargetFilter` applies to `price crosses SMA50`, so a cross means one thing
 * across the whole scanner. Because both sides subtract in that order, `crossesUp` on the
 * resistance line is the breakout and `crossesDown` on the support line is the breakdown.
 *
 * The current side uses the live scanner price against the line at the last bar; the previous
 * side was measured on the bars themselves and stored already differenced.
 */
const matchesScannerTrendlineCross = (row: ScannerRow, filter: ScannerFieldFilter): boolean => {
  if (!isScannerTrendlineLevelField(filter.field)) return false;
  const timeframe = scannerLevelTimeframe(filter);
  const line = row.technicals?.[scannerTrendlineColumn(filter.field, timeframe)];
  const previousDifference =
    row.technicals?.[scannerTrendlinePreviousColumn(filter.field, timeframe)];
  if (typeof line !== 'number' || !Number.isFinite(line)) return false;
  if (typeof previousDifference !== 'number' || !Number.isFinite(previousDifference)) return false;
  if (!Number.isFinite(row.price)) return false;

  const currentDifference = row.price - line;
  const crossedUp = previousDifference <= 0 && currentDifference > 0;
  const crossedDown = previousDifference >= 0 && currentDifference < 0;
  if (filter.operator === 'crossesUp') return crossedUp;
  if (filter.operator === 'crossesDown') return crossedDown;
  return crossedUp || crossedDown;
};

/**
 * The same filters without the halves that need locally rebuilt values, for the pass that
 * picks which rows are worth fetching bars for. Slopes lose their extra condition; level and
 * Supertrend filters have nothing left once their locally rebuilt values are gone, so they drop.
 */
export const stripScannerLocalFilters = (
  fieldFilters: readonly ScannerFieldFilter[] = [],
): ScannerFieldFilter[] =>
  stripScannerSlopes(fieldFilters).filter(
    (filter) =>
      !isScannerLevelField(filter.field) &&
      !isScannerSupertrendField(filter.field) &&
      !isScannerMacdDivergenceField(filter.field),
  );

const matchesScannerSupertrendFilter = (row: ScannerRow, filter: ScannerFieldFilter): boolean => {
  if (!isScannerSupertrendFilterActive(filter)) return false;
  const expectedDirection = filter.value === 'up' ? 1 : -1;
  const expectedAge =
    filter.trendAge === undefined ? null : parseScannerSupertrendAge(filter.trendAge);
  if (filter.trendAge !== undefined && expectedAge === null) return false;
  return scannerSupertrendTimeframes(filter).every((timeframe) => {
    if (resolveScannerSupertrendDirection(row, timeframe) !== expectedDirection) return false;
    return expectedAge === null || resolveScannerSupertrendAge(row, timeframe) === expectedAge;
  });
};

/** Evaluates the average against its own value `slopeLookback` bars back. */
const matchesScannerSlopeCondition = (row: ScannerRow, filter: ScannerFieldFilter): boolean => {
  const field = filter.field as ScannerSlopeField;
  const lookback = parseScannerSlopeLookback(filter.slopeLookback);
  if (lookback === null) return false;
  const current = row.technicals?.[scannerSlopeColumn(field, filter.length, 0)];
  const past = row.technicals?.[scannerSlopeColumn(field, filter.length, lookback)];
  if (typeof current !== 'number' || !Number.isFinite(current)) return false;
  if (typeof past !== 'number' || !Number.isFinite(past)) return false;

  const operator = filter.slopeOperator;
  if (operator === 'gt') return current > past;
  if (operator === 'lt') return current < past;
  if (past === 0) return false;
  const distance = operator === 'abovePercent' ? current - past : past - current;
  const move = (distance / Math.abs(past)) * 100;
  const from = parseScannerNumber(filter.slopeValue ?? '');
  if (from === null) return false;
  const to = parseScannerNumber(filter.slopeValueTo ?? '');
  // An empty upper bound leaves the band open-ended ("rose 10% or more").
  return move >= from && (to === null || move <= to);
};

export function scannerFilterIdentity(filter: ScannerFieldFilter): string {
  if (isScannerMacdDivergenceField(filter.field)) {
    return `${filter.field}:${scannerLevelTimeframe(filter)}`;
  }
  if (isScannerSupertrendField(filter.field)) {
    const timeframe = filter.allTimeframes
      ? 'all'
      : (filter.timeframe ?? SCANNER_DEFAULT_INDICATOR_TIMEFRAME);
    return `${filter.field}:${timeframe}`;
  }
  if (isScannerBreakLevelField(filter.field)) {
    // Two S/R chips differ only by their geometry and timeframe, so both belong to the
    // identity or editing one would reopen — and removing one would delete — the other.
    return [
      filter.field,
      filter.length ?? SCANNER_PIVOT_BARS_DEFAULT,
      filter.length2 ?? SCANNER_PIVOT_BARS_DEFAULT,
      scannerLevelTimeframe(filter),
    ].join(':');
  }
  if (isScannerVolumeLevelField(filter.field) || isScannerTrendlineLevelField(filter.field)) {
    return [filter.field, scannerLevelTimeframe(filter)].join(':');
  }
  if (filter.field === 'changePercent') {
    // A daily chip and a weekly chip are different conditions; the timeframe keeps them apart.
    return `${filter.field}:${filter.timeframe ?? SCANNER_DEFAULT_INDICATOR_TIMEFRAME}`;
  }
  if (!isScannerIndicatorField(filter.field)) return filter.field;
  if (isScannerCrossField(filter.field)) {
    const fastLength = filter.length || SCANNER_INDICATOR_DEFAULT_LENGTH[filter.field];
    const slowLength = filter.length2 || SCANNER_CROSS_DEFAULT_SLOW_LENGTH;
    return `${filter.field}:${fastLength}:${slowLength}:${filter.timeframe || SCANNER_DEFAULT_INDICATOR_TIMEFRAME}`;
  }
  const target = scannerFilterTargetColumn(filter);
  return [
    filter.field,
    scannerIndicatorColumn(filter.field, filter.length, filter.timeframe, 0, filter.line),
    ...(target ? [target] : []),
    // Two chips may screen the same column, one of them on its slope. Keeping the slope in
    // the identity stops the deduplication from swallowing the second condition.
    ...(isScannerSlopeFilterActive(filter) ? [`@${filter.slopeLookback}`] : []),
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
    (candidate.length2 === undefined || typeof candidate.length2 === 'string') &&
    (candidate.line === undefined || typeof candidate.line === 'string') &&
    (candidate.slopeLookback === undefined || typeof candidate.slopeLookback === 'string') &&
    (candidate.slopeValue === undefined || typeof candidate.slopeValue === 'string') &&
    (candidate.slopeValueTo === undefined || typeof candidate.slopeValueTo === 'string') &&
    (candidate.trendAge === undefined || typeof candidate.trendAge === 'string') &&
    (candidate.allTimeframes === undefined || typeof candidate.allTimeframes === 'boolean');
  if (!hasValidShape) return false;
  if (!isScannerSlopedFilter(candidate)) return false;
  const field = candidate.field as ScannerFilterField;
  if (candidate.operator === 'missing' && field !== 'analystRating') return false;
  if (isScannerMacdDivergenceField(field)) {
    if (
      candidate.length !== undefined ||
      candidate.length2 !== undefined ||
      candidate.line !== undefined ||
      candidate.target !== undefined ||
      candidate.targetLength !== undefined ||
      candidate.targetLine !== undefined ||
      candidate.slopeOperator !== undefined ||
      candidate.slopeLookback !== undefined ||
      candidate.slopeValue !== undefined ||
      candidate.slopeValueTo !== undefined ||
      candidate.trendAge !== undefined ||
      candidate.allTimeframes !== undefined
    )
      return false;
    if (
      candidate.timeframe !== undefined &&
      !isScannerMacdDivergenceTimeframe(candidate.timeframe)
    )
      return false;
    return (
      candidate.operator === 'is' &&
      SCANNER_MACD_DIVERGENCE_SIGNALS.includes(
        candidate.value as ScannerMacdDivergenceSignal,
      ) &&
      candidate.valueTo === undefined
    );
  }
  if (isScannerSupertrendField(field)) {
    if (
      candidate.length !== undefined ||
      candidate.length2 !== undefined ||
      candidate.line !== undefined ||
      candidate.target !== undefined ||
      candidate.targetLength !== undefined ||
      candidate.targetLine !== undefined ||
      candidate.slopeOperator !== undefined ||
      candidate.slopeLookback !== undefined ||
      candidate.slopeValue !== undefined ||
      candidate.slopeValueTo !== undefined
    )
      return false;
    if (
      candidate.timeframe !== undefined &&
      !SCANNER_INDICATOR_TIMEFRAMES.includes(candidate.timeframe as ScannerIndicatorTimeframe)
    )
      return false;
    if (candidate.allTimeframes !== undefined && candidate.allTimeframes !== true) return false;
    if (candidate.allTimeframes && candidate.timeframe !== undefined) return false;
    if (candidate.allTimeframes && candidate.trendAge !== undefined) return false;
    if (candidate.trendAge !== undefined && parseScannerSupertrendAge(candidate.trendAge) === null)
      return false;
    if (!isScannerTargetedFilter(candidate)) return false;
    return (
      candidate.operator === 'is' &&
      SCANNER_SUPERTREND_DIRECTIONS.includes(candidate.value as ScannerSupertrendDirection) &&
      candidate.valueTo === undefined
    );
  }
  if (candidate.trendAge !== undefined || candidate.allTimeframes !== undefined) return false;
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
    const lines = SCANNER_INDICATOR_LINES[field];
    if (candidate.line !== undefined && !lines?.includes(candidate.line)) return false;
    if (
      candidate.timeframe !== undefined &&
      !SCANNER_INDICATOR_TIMEFRAMES.includes(candidate.timeframe as ScannerIndicatorTimeframe)
    )
      return false;
  } else if (isScannerBreakLevelField(field)) {
    // The pivot bars are ours to compute, so they are typed rather than picked off a served
    // grid — every whole number inside the cap is a geometry the levels can be rebuilt at.
    if (candidate.length !== undefined && parseScannerPivotBars(candidate.length) === null)
      return false;
    if (candidate.length2 !== undefined && parseScannerPivotBars(candidate.length2) === null)
      return false;
    if (
      candidate.timeframe !== undefined &&
      !SCANNER_INDICATOR_TIMEFRAMES.includes(candidate.timeframe as ScannerIndicatorTimeframe)
    )
      return false;
    if (candidate.line !== undefined) return false;
  } else if (isScannerVolumeLevelField(field) || isScannerTrendlineLevelField(field)) {
    // Both take the indicator exactly as it ships, so a timeframe is the only parameter.
    if (
      candidate.length !== undefined ||
      candidate.length2 !== undefined ||
      candidate.line !== undefined
    )
      return false;
    if (
      candidate.timeframe !== undefined &&
      !SCANNER_INDICATOR_TIMEFRAMES.includes(candidate.timeframe as ScannerIndicatorTimeframe)
    )
      return false;
  } else if (field === 'changePercent') {
    // Change % takes no indicator parameters, only the timeframe of the scan column.
    if (
      candidate.length !== undefined ||
      candidate.length2 !== undefined ||
      candidate.line !== undefined
    )
      return false;
    if (
      candidate.timeframe !== undefined &&
      !SCANNER_INDICATOR_TIMEFRAMES.includes(candidate.timeframe as ScannerIndicatorTimeframe)
    )
      return false;
  } else if (
    candidate.length !== undefined ||
    candidate.length2 !== undefined ||
    candidate.timeframe !== undefined ||
    candidate.line !== undefined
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
        (isScannerComparableIndicatorField(field) &&
          SCANNER_MOVING_AVERAGE_OPERATORS.includes(candidate.operator as ScannerFilterOperator)) ||
        (isScannerTrendlineLevelField(field) &&
          SCANNER_TRENDLINE_OPERATORS.includes(candidate.operator as ScannerFilterOperator))
    : TEXT_FILTER_OPERATORS.has(candidate.operator as ScannerFilterOperator);
};

/**
 * Validates the slope half of a filter: it belongs to the two locally rebuilt averages on
 * the daily timeframe, needs a whole-bar lookback, and only its percentage conditions carry
 * bounds.
 */
const isScannerSlopedFilter = (candidate: Partial<ScannerFieldFilter>): boolean => {
  const operator = candidate.slopeOperator;
  if (
    operator === undefined &&
    candidate.slopeLookback === undefined &&
    candidate.slopeValue === undefined &&
    candidate.slopeValueTo === undefined
  )
    return true;
  if (!isScannerSlopeField(candidate.field as ScannerFilterField)) return false;
  if (
    (candidate.timeframe ?? SCANNER_DEFAULT_INDICATOR_TIMEFRAME) !==
    SCANNER_DEFAULT_INDICATOR_TIMEFRAME
  )
    return false;
  if (operator === undefined || !SCANNER_SLOPE_OPERATORS.includes(operator)) return false;
  if (parseScannerSlopeLookback(candidate.slopeLookback) === null) return false;
  if (!isScannerPercentOperator(operator)) {
    return candidate.slopeValue === undefined && candidate.slopeValueTo === undefined;
  }
  if (parseScannerNumber(candidate.slopeValue ?? '') === null) return false;
  return candidate.slopeValueTo === undefined || parseScannerNumber(candidate.slopeValueTo) !== null;
};

/**
 * Validates the target half of a filter: only comparable indicators may carry one,
 * parameterized targets must stay on their served grid, and percentage bands need a real
 * series to measure against.
 */
const isScannerTargetedFilter = (candidate: Partial<ScannerFieldFilter>): boolean => {
  const field = candidate.field as ScannerFilterField;
  const target = candidate.target;
  const comparableIndicator = isScannerComparableIndicatorField(field);
  if (target !== undefined) {
    if (!comparableIndicator || !SCANNER_FILTER_TARGETS.includes(target)) return false;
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
  // A cross needs two series. For a comparable indicator the second one is the chosen target;
  // for a trend line it is price against the line itself, which the field already names.
  if (
    isScannerCrossOperator(operator) &&
    !comparesSeries &&
    !isScannerTrendlineLevelField(field)
  )
    return false;
  if (isScannerRangeOperator(operator) && comparesSeries) return false;
  return true;
};

export const normalizeScannerFieldFilters = (
  values: readonly unknown[],
  limit = 100,
): ScannerFieldFilter[] => {
  const filters: ScannerFieldFilter[] = [];
  const activeIndicatorFilters = new Set<string>();
  const activeMacdDivergenceFilters = new Set<string>();
  const activeSupertrendFilters = new Set<string>();
  const dynamicIndicatorColumns = new Set<string>();
  for (const candidate of values) {
    if (!isScannerFieldFilter(candidate)) continue;
    if (isScannerMacdDivergenceField(candidate.field)) {
      const identity = scannerFilterIdentity(candidate);
      if (activeMacdDivergenceFilters.has(identity)) continue;
      activeMacdDivergenceFilters.add(identity);
    }
    if (isScannerSupertrendFilterActive(candidate)) {
      const identity = scannerFilterIdentity(candidate);
      if (activeSupertrendFilters.has(identity)) continue;
      activeSupertrendFilters.add(identity);
    }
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
  const requestedIndexIds = (searchParams.get('indexes') ?? '')
    .split(',')
    .filter(isScannerIndexId);

  return {
    assetGroups: requestedGroups.length > 0 ? Array.from(new Set(requestedGroups)) : ['stocks'],
    indexIds: Array.from(new Set(requestedIndexIds)),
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
      : ((requestedSort && scannerSortChangePercentColumn(requestedSort)) || 'quoteVolume'),
    direction: requestedDirection === 'asc' ? 'asc' : 'desc',
    offset: Math.max(0, Math.floor(Number(searchParams.get('offset')) || 0)),
    limit: Math.min(100, Math.max(20, Math.floor(Number(searchParams.get('limit')) || 50))),
  };
};

/** Evaluates a comparable indicator against another series (price, band or average). */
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
    const distance = filter.operator === 'abovePercent' ? source - target : target - source;
    const deviation = (distance / Math.abs(target)) * 100;
    const from = parseScannerNumber(filter.value);
    if (from === null) return false;
    const to = parseScannerNumber(filter.valueTo ?? '');
    // An empty upper bound leaves the band open-ended ("10% or more").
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
  // The slope stacks on top of the chip's own condition, and can also stand on its own.
  if (isScannerSlopeFilterActive(filter) && !matchesScannerSlopeCondition(row, filter)) return false;
  if (!isScannerFieldFilterActive(filter)) return true;
  if (isScannerMacdDivergenceField(filter.field)) {
    return (
      resolveScannerMacdDivergenceSignal(row, filter.field, scannerLevelTimeframe(filter)) ===
      filter.value
    );
  }
  if (isScannerSupertrendField(filter.field)) {
    return matchesScannerSupertrendFilter(row, filter);
  }
  if (isScannerCrossField(filter.field)) {
    return resolveScannerCrossDirection(row, filter) === filter.value;
  }
  if (isScannerTrendlineLevelField(filter.field) && isScannerCrossOperator(filter.operator)) {
    return matchesScannerTrendlineCross(row, filter);
  }
  if ((filter.target ?? 'value') !== 'value') return matchesScannerTargetFilter(row, filter);

  const changeColumn =
    filter.field === 'changePercent' ? scannerChangePercentColumn(filter.timeframe) : undefined;
  const rowValue = isScannerLevelField(filter.field)
    ? resolveScannerLevelValue(row, filter)
    : isScannerIndicatorField(filter.field)
      ? resolveScannerIndicatorValue(row, filter)
      : changeColumn
        ? resolveScannerIndicatorColumnValue(row, changeColumn)
        : row[filter.field];
  if (filter.operator === 'missing') return rowValue === undefined || rowValue === null;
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

  const dateField = SCANNER_DATE_FILTER_FIELD_SET.has(filter.field);
  const parseValue = (value: string) => {
    if (!dateField) return parseScannerNumber(value);
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : null;
  };
  const value = parseValue(filter.value);
  const valueTo = parseValue(filter.valueTo ?? '');
  if (value === null) return true;
  if (dateField) {
    const dayAfter = (timestamp: number) => timestamp + 86_400_000;
    if (filter.operator === 'gt') return rowValue >= dayAfter(value);
    if (filter.operator === 'gte') return rowValue >= value;
    if (filter.operator === 'lt') return rowValue < value;
    if (filter.operator === 'lte') return rowValue < dayAfter(value);
    if (filter.operator === 'eq') return rowValue >= value && rowValue < dayAfter(value);
    if (isScannerRangeOperator(filter.operator)) {
      if (valueTo === null) return filter.operator === 'outside';
      const from = Math.min(value, valueTo);
      const through = dayAfter(Math.max(value, valueTo));
      const inside = rowValue >= from && rowValue < through;
      return filter.operator === 'between' ? inside : !inside;
    }
    return true;
  }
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

/** Every row a query keeps, before sorting and paging. */
export const filterScannerRows = (
  rows: readonly ScannerRow[],
  query: ScannerFilterState,
): ScannerRow[] => {
  const search = query.query.toLocaleUpperCase();
  const minPrice = parseScannerNumber(query.minPrice);
  const maxPrice = parseScannerNumber(query.maxPrice);
  const minChange = parseScannerNumber(query.minChange);
  const maxChange = parseScannerNumber(query.maxChange);
  const minVolume = parseScannerNumber(query.minVolume);
  const maxVolume = parseScannerNumber(query.maxVolume);
  const fieldFilters = query.fieldFilters ?? [];
  const selectedIndexIds = query.indexIds?.length ? new Set(query.indexIds) : null;

  return rows.filter((row) => {
    if (!query.assetGroups.includes(row.assetGroup)) return false;
    if (selectedIndexIds && !row.indexIds?.some((indexId) => selectedIndexIds.has(indexId))) {
      return false;
    }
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
};

export const applyScannerQuery = (
  rows: readonly ScannerRow[],
  query: ScannerQuery,
): { rows: ScannerRow[]; total: number } => {
  const filtered = filterScannerRows(rows, query);

  const direction = query.direction === 'asc' ? 1 : -1;
  // A dynamic Change % column sorts by its technicals value; the fixed keys read row props.
  const sortChangeColumn = scannerSortChangePercentColumn(query.sort);
  const sortValue = (row: ScannerRow) =>
    sortChangeColumn ? row.technicals?.[sortChangeColumn] : row[query.sort as ScannerSortKey];
  filtered.sort((left, right) => {
    if (query.sort === 'symbol') {
      return left.symbol.localeCompare(right.symbol) * direction;
    }
    const leftValue = sortValue(left);
    const rightValue = sortValue(right);
    const leftMissing = typeof leftValue !== 'number' || !Number.isFinite(leftValue);
    const rightMissing = typeof rightValue !== 'number' || !Number.isFinite(rightValue);
    if (leftMissing || rightMissing) {
      if (leftMissing !== rightMissing) return leftMissing ? 1 : -1;
      return left.symbol.localeCompare(right.symbol);
    }
    const difference = leftValue - rightValue;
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
    (candidate.indexIds === undefined ||
      (Array.isArray(candidate.indexIds) &&
        candidate.indexIds.length <= SCANNER_INDEXES.length &&
        candidate.indexIds.every(isScannerIndexId))) &&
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
    (SCANNER_SORT_KEYS.includes(candidate.sort as ScannerSortKey) ||
      (typeof candidate.sort === 'string' &&
        scannerSortChangePercentColumn(candidate.sort) !== undefined)) &&
    (candidate.direction === 'asc' || candidate.direction === 'desc')
  );
};

export const isScannerTableView = (value: unknown): value is ScannerTableView =>
  typeof value === 'string' && SCANNER_TABLE_VIEWS.includes(value as ScannerTableView);

const normalizePersistedScannerFilterState = (value: unknown): ScannerFilterState | null => {
  if (!value || typeof value !== 'object') return null;
  const candidate = value as Partial<ScannerFilterState> & { indexIds?: unknown };
  const normalized = {
    ...candidate,
    ...(Array.isArray(candidate.indexIds)
      ? { indexIds: Array.from(new Set(candidate.indexIds.filter(isScannerIndexId))) }
      : {}),
  };
  return isScannerFilterState(normalized) ? normalized : null;
};

export const parseScannerPresetDefinition = (value: unknown): ScannerPresetDefinition | null => {
  const legacyFilters = normalizePersistedScannerFilterState(value);
  if (legacyFilters) return { filters: legacyFilters, tableView: 'custom' };
  if (!value || typeof value !== 'object') return null;
  const candidate = value as Partial<ScannerPresetDefinition>;
  const filters = normalizePersistedScannerFilterState(candidate.filters);
  if (!filters) return null;
  return {
    filters,
    tableView: isScannerTableView(candidate.tableView) ? candidate.tableView : 'custom',
  };
};

export const serializeScannerPresetDefinition = (
  preset: ScannerPreset,
): ScannerPresetDefinition => ({
  filters: preset.filters,
  tableView: preset.tableView,
});
