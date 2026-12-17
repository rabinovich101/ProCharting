import {
  AUTOMATIC_TREND_LINE_DEFAULT_OPTIONS,
  AUTOMATIC_TREND_LINE_INPUT_LIMITS,
  VOLUME_SUPPORT_RESISTANCE_DEFAULTS,
  VOLUME_ZONE_INPUT_LIMITS,
  isVolumeZoneIntegerOption,
  normalizeAutomaticTrendLineOptions,
  normalizeVolumeZoneOptions,
  type AutomaticTrendLineOptions,
  type VolumeZoneOptionKey,
  type VolumeZoneOptions,
} from './indicators.ts';
import { SCANNER_INDEXES, isScannerIndexId, type ScannerIndexId } from './indexes.ts';
import { SNR_DEFAULT_PERIOD, SNR_TIMEFRAMES } from './multi-timeframe-support-resistance.ts';
import {
  SCANNER_CANDLESTICK_PATTERNS,
  isScannerCandlestickPattern,
  scannerCandlestickPatternColumn,
  scannerCandlestickReadyColumn,
  type ScannerCandlestickPattern,
} from './candlestick-patterns.ts';
import { VWAP_BANDS_MODES, calculateVwapBand, type VwapBandsMode } from './vwap.ts';
import {
  SCANNER_VWAP_READY_KEY,
  isScannerVwapAnchor,
  scannerVwapKey,
  scannerVwapWaitKey,
  type ScannerVwapAnchor,
  type ScannerVwapStatistic,
} from './vwap-snapshot.ts';

export const SCANNER_ASSET_GROUPS = ['stocks', 'indices', 'spot', 'futures'] as const;
const USD_EQUIVALENT_QUOTES = new Set(['USD', 'USDT', 'USDC', 'FDUSD', 'TUSD', 'DAI']);
export type ScannerAssetGroup = (typeof SCANNER_ASSET_GROUPS)[number];

export const isUsdEquivalentQuote = (quote: string): boolean =>
  USD_EQUIVALENT_QUOTES.has(quote.toUpperCase());

export type ScannerRowNumericKey = {
  [Key in keyof ScannerRow]-?: Exclude<ScannerRow[Key], undefined> extends number ? Key : never;
}[keyof ScannerRow];

export const SCANNER_SORT_KEYS = [
  'symbol',
  'price',
  'change',
  'changePercent',
  'high',
  'low',
  'volume',
  'quoteVolume',
  'open',
  'averageVolume10d',
  'averageVolume30d',
  'relativeVolume10d',
  'volatility',
  'gapPercent',
  'changeFromOpenPercent',
  'changeFromOpen',
  'volumeChange',
  'volumeChangePercent',
  'changePercent1w',
  'changePercent1m',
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
  'rsi',
  'macd',
  'atr',
  'analystRating',
  'earningsNextDate',
  'earningsDate',
] as const satisfies ReadonlyArray<'symbol' | ScannerRowNumericKey>;
export type ScannerSortKey = (typeof SCANNER_SORT_KEYS)[number];
/**
 * Dynamic sort/export column of a Change % or Gap % filter on a non-default timeframe
 * (`change|1W`, `gap|1W`).
 */
export type ScannerTimeframePercentColumn = `${'change' | 'gap'}|${string}`;
/** Sort/export column of a Price range chip, one per window (`priceRange|30D`). */
export type ScannerPriceRangeColumn = `priceRange|${string}`;
/** Parameterized level sorts reconnect to the exact active filter that resolves the cell value. */
export type ScannerLevelSort = `level:${string}`;
/** The strength column of an S/R Vol chip sorts by the tier and score of the level it found. */
export type ScannerLevelStrengthSort = `levelStrength:${string}`;
export type ScannerSort =
  | ScannerSortKey
  | ScannerTimeframePercentColumn
  | ScannerPriceRangeColumn
  | ScannerSupertrendAgeColumn
  | ScannerLevelSort
  | ScannerLevelStrengthSort;
export type ScannerSortDirection = 'asc' | 'desc';

const SCANNER_SORT_KEYS_COVER_ALL_NUMERIC_FIELDS: Exclude<
  ScannerRowNumericKey,
  ScannerSortKey | 'asOf'
> extends never
  ? true
  : never = true;
const SCANNER_SORT_KEY_SET: ReadonlySet<string> = new Set(SCANNER_SORT_KEYS);
export const isScannerSortKey = (value: string): value is ScannerSortKey =>
  SCANNER_SORT_KEYS_COVER_ALL_NUMERIC_FIELDS && SCANNER_SORT_KEY_SET.has(value);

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
  'listingType',
  'averageVolume10d',
  'averageVolume30d',
  'relativeVolume',
  'relativeVolume10d',
  'volatility',
  'gapPercent',
  'changeFromOpenPercent',
  'changeFromOpen',
  'volumeChange',
  'volumeChangePercent',
  'changePercent1w',
  'changePercent1m',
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
  'macdDivergence',
  'adx',
  'atr',
  'atrPercent',
  'cci',
  'dmi',
  'stochastic',
  'stochasticRsi',
  'mfi',
  'supertrend',
  'candlestickPattern',
  'proscriptSignal',
  'srResistanceDistance',
  'srSupportDistance',
  'srVolumeResistanceDistance',
  'srVolumeSupportDistance',
  'srMultiTimeframeResistanceDistance',
  'srMultiTimeframeSupportDistance',
  'trendlineResistanceDistance',
  'trendlineSupportDistance',
  'newHigh',
  'newLow',
  'percentOfHigh',
  'percentOffHigh',
  'percentAboveHigh',
  'percentAboveLow',
  'percentBelowLow',
  'percentOfLow',
  'priceRangePercent',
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
  'cci',
  'dmi',
  'stochastic',
  'stochasticRsi',
  'mfi',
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

/**
 * Indicators that can compare their output against another price or indicator series.
 *
 * The oscillators at the end compare only against themselves (see `SCANNER_FIELD_TARGETS`):
 * an RSI is a bounded 0-100 reading and a MACD is a price difference, so measuring either
 * against a price or a band would produce a number with no meaning.
 */
export const SCANNER_COMPARABLE_INDICATOR_FIELDS = [
  ...SCANNER_MOVING_AVERAGE_FIELDS,
  'bollingerBands',
  'donchianChannels',
  'keltnerChannels',
  'ichimokuCloud',
  'psar',
  'rsi',
  'macd',
  'atrPercent',
  'cci',
  'dmi',
  'stochastic',
  'stochasticRsi',
  'mfi',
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

export const SCANNER_CANDLESTICK_TIMEFRAMES = SCANNER_INDICATOR_TIMEFRAMES;
export const isScannerCandlestickPatternField = (
  field: ScannerFilterField,
): field is 'candlestickPattern' => field === 'candlestickPattern';

/** Selected patterns share one snapshot read per timeframe, including its readiness marker. */
export const collectScannerCandlestickColumns = (
  filters: readonly ScannerFieldFilter[] = [],
): string[] => {
  const columns = new Set<string>();
  for (const filter of filters) {
    if (filter.field !== 'candlestickPattern' || !isScannerFieldFilterActive(filter)) continue;
    columns.add(scannerCandlestickReadyColumn(filter.timeframe));
    for (const pattern of filter.patterns ?? []) {
      columns.add(scannerCandlestickPatternColumn(pattern, filter.timeframe));
    }
  }
  return [...columns];
};

/** The chart indicator's pivot divergence, rebuilt from local bars. */
export const SCANNER_MACD_DIVERGENCE_FIELDS = ['macdDivergence'] as const;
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

/**
 * Buy and sell markers a published ProScript study draws with `plotshape`.
 *
 * Every other field here screens something the app ships. This one screens a Community indicator
 * out of `proscript_indicators`, named by id at scan time, so the set of things it can look for
 * grows and shrinks as people publish and delete studies. The field id is still a fixed literal,
 * because `ScannerFilterField` is a compile-time union and a row id cannot join one: the study
 * rides on the filter instead, the way `trendlineOptions` carries an Auto Trend Line's geometry.
 */
export const SCANNER_PROSCRIPT_SIGNAL_FIELDS = ['proscriptSignal'] as const;
export type ScannerProScriptSignalField = (typeof SCANNER_PROSCRIPT_SIGNAL_FIELDS)[number];

export const SCANNER_PROSCRIPT_SIGNALS = ['buy', 'sell'] as const;
export type ScannerProScriptSignal = (typeof SCANNER_PROSCRIPT_SIGNALS)[number];

/**
 * Which `plotshape` marker means which side.
 *
 * The scanner cannot read intent from a series name: `buy_signal` is just an identifier, and a
 * study is free to call it anything. The marker is the contract instead, and it is the same one
 * the chart paints -- a triangle under the bar is an entry, a triangle over it is an exit. The
 * snapshot worker computes values with it, and the screen uses it to list only studies that can
 * fire at all, so both read this one definition.
 */
export const scannerProScriptSignalOfShape = (shape: string): ScannerProScriptSignal | undefined =>
  shape === 'triangle_up' ? 'buy' : shape === 'triangle_down' ? 'sell' : undefined;

/**
 * Only the two timeframes a study can honestly be evaluated on.
 *
 * A `plotshape` condition is worth nothing until every series feeding it is finite, and the studies
 * this serves reach back a long way -- the 50/150 one needs 179 bars before its first real flip.
 * That is under nine months of daily bars, about three and a half years of weekly ones, and fifteen
 * years of native monthly ones. Monthly and the intraday intervals are therefore left out rather
 * than offered and left to match nobody, which is the failure this file has shipped before.
 */
export const SCANNER_PROSCRIPT_SIGNAL_TIMEFRAMES = ['1D', '1W'] as const;
export type ScannerProScriptSignalTimeframe = (typeof SCANNER_PROSCRIPT_SIGNAL_TIMEFRAMES)[number];

export const isScannerProScriptSignalField = (
  value: ScannerFilterField,
): value is ScannerProScriptSignalField => value === 'proscriptSignal';

export const isScannerProScriptSignalTimeframe = (
  value: string | undefined,
): value is ScannerProScriptSignalTimeframe =>
  SCANNER_PROSCRIPT_SIGNAL_TIMEFRAMES.includes(value as ScannerProScriptSignalTimeframe);

/** The published study a filter names. Format only -- see `parseScannerProScriptIndicatorId`. */
const PROSCRIPT_INDICATOR_ID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Validates the id's shape and nothing else.
 *
 * This module is synchronous, pure, and shared with `services/scanner`, so it can never ask whether
 * a study still exists -- and it must not want to. `isScannerFilterState` accepts a saved filter set
 * only when *every* filter in it validates, so a rule that rejected a deleted study's id would
 * delete the whole preset along with it. A filter naming a study nobody publishes any more simply
 * reads a key no row carries and matches nothing; the picker stops offering it, and the registry row
 * is already gone with the study.
 */
export const parseScannerProScriptIndicatorId = (value: string | undefined): string | null =>
  typeof value === 'string' && PROSCRIPT_INDICATOR_ID_PATTERN.test(value)
    ? value.toLowerCase()
    : null;

/**
 * The stored source's fingerprint, as the filter carries it: the first 12 hex characters of
 * `proscript_indicators.source_hash`.
 *
 * It is part of the identity because `PATCH /api/indicators/[id]` rewrites a study's source under a
 * stable id, where no foreign key and no cascade can see it. Without the fingerprint in the key, an
 * edited study would keep answering from values computed off the source it no longer has until a
 * sweep caught up. With it, the edited study reads keys nothing carries yet and the scan says so.
 */
const PROSCRIPT_SOURCE_HASH_PATTERN = /^[0-9a-f]{12}$/i;

export const SCANNER_PROSCRIPT_SOURCE_HASH_LENGTH = 12;

export const parseScannerProScriptSourceHash = (value: string | undefined): string | null =>
  typeof value === 'string' && PROSCRIPT_SOURCE_HASH_PATTERN.test(value)
    ? value.toLowerCase()
    : null;

/** How far back a signal may have fired, in calendar days. */
export const SCANNER_PROSCRIPT_WITHIN_DAYS_DEFAULT = '30';
export const SCANNER_PROSCRIPT_WITHIN_DAYS_MAX = 730;

export const parseScannerProScriptWithinDays = (value: string | undefined): number | null => {
  if (value === undefined) return null;
  if (!/^\d{1,4}$/.test(value.trim())) return null;
  const days = Number(value.trim());
  return days >= 1 && days <= SCANNER_PROSCRIPT_WITHIN_DAYS_MAX ? days : null;
};

export type ScannerSupertrendField = 'supertrend';
export type ScannerSupertrendDirection = ScannerCrossDirection;
export const SCANNER_SUPERTREND_DIRECTIONS = SCANNER_CROSS_DIRECTIONS;
export const SCANNER_MAX_SUPERTREND_AGE = 100;

export const isScannerSupertrendField = (
  value: ScannerFilterField,
): value is ScannerSupertrendField => value === 'supertrend';

/**
 * The lookback windows the price-extreme filters offer, in the reference screener's own order.
 * They are calendar windows rather than bar counts, so "52 weeks" means the same span whichever
 * interval the scan runs on -- the same reason the performance columns are windowed by clock.
 * `All` is every candle the lake holds for the series, which reaches further back than the tail
 * the snapshot reads, so it is aggregated separately.
 */
export const SCANNER_EXTREME_PERIODS = ['52W', '1M', '3M', '6M', 'All'] as const;
export type ScannerPrecomputedExtremePeriod = (typeof SCANNER_EXTREME_PERIODS)[number];
export const SCANNER_EXTREME_PERIOD_LIMITS = { D: 3650, W: 520, M: 120, Y: 10 } as const;
export type ScannerExtremePeriodUnit = keyof typeof SCANNER_EXTREME_PERIOD_LIMITS;
export type ScannerExtremePeriod = `${number}${ScannerExtremePeriodUnit}` | 'All';
export const SCANNER_DEFAULT_EXTREME_PERIOD: ScannerExtremePeriod = '52W';

/** Canonical positive calendar counts, bounded to approximately ten years of stored history. */
export const parseScannerExtremePeriod = (
  value: string | undefined,
): { count: number; unit: ScannerExtremePeriodUnit } | null => {
  const match = /^([1-9]\d{0,3})([DWMY])$/.exec(value ?? '');
  if (!match) return null;
  const count = Number(match[1]);
  const unit = match[2] as ScannerExtremePeriodUnit;
  return count <= SCANNER_EXTREME_PERIOD_LIMITS[unit] ? { count, unit } : null;
};

export const isScannerExtremePeriod = (value: string | undefined): value is ScannerExtremePeriod =>
  value === 'All' || parseScannerExtremePeriod(value) !== null;

export const isScannerPrecomputedExtremePeriod = (
  value: string | undefined,
): value is ScannerPrecomputedExtremePeriod =>
  SCANNER_EXTREME_PERIODS.includes(value as ScannerPrecomputedExtremePeriod);

/** Calendar months and years retain the UTC day, clamped for shorter months and leap years. */
export const scannerExtremeWindowStart = (
  asOf: number,
  period: ScannerExtremePeriod,
): number | null => {
  const parsed = parseScannerExtremePeriod(period);
  if (!parsed || !Number.isFinite(asOf)) return null;
  if (parsed.unit === 'D' || parsed.unit === 'W') {
    return asOf - parsed.count * (parsed.unit === 'W' ? 7 : 1) * 86_400_000;
  }
  const start = new Date(asOf);
  const day = start.getUTCDate();
  start.setUTCDate(1);
  start.setUTCMonth(start.getUTCMonth() - parsed.count * (parsed.unit === 'Y' ? 12 : 1));
  const monthEnd = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + 1, 0));
  start.setUTCDate(Math.min(day, monthEnd.getUTCDate()));
  return start.getTime();
};

/** Screens the bar that reaches the window's own high or low -- a new high, a new low. */
export const SCANNER_NEW_EXTREME_FIELDS = ['newHigh', 'newLow'] as const;
export type ScannerNewExtremeField = (typeof SCANNER_NEW_EXTREME_FIELDS)[number];

/** Screens how far the last price sits from that high or low, as a percentage. */
export const SCANNER_EXTREME_DISTANCE_FIELDS = [
  'percentOfHigh',
  'percentOffHigh',
  'percentAboveHigh',
  'percentAboveLow',
  'percentBelowLow',
  'percentOfLow',
] as const;
export type ScannerExtremeDistanceField = (typeof SCANNER_EXTREME_DISTANCE_FIELDS)[number];

/**
 * Screens how wide the window's high-low band is: the consolidation question, "the last 30 days
 * stayed within 10%". It reads both stored levels of the window and no price, so it has no side.
 */
export type ScannerPriceRangeField = 'priceRangePercent';

export const isScannerPriceRangeField = (
  field: ScannerFilterField,
): field is ScannerPriceRangeField => field === 'priceRangePercent';

export type ScannerExtremeField =
  | ScannerNewExtremeField
  | ScannerExtremeDistanceField
  | ScannerPriceRangeField;

const SCANNER_NEW_EXTREME_FIELD_SET: ReadonlySet<string> = new Set(SCANNER_NEW_EXTREME_FIELDS);
const SCANNER_EXTREME_DISTANCE_FIELD_SET: ReadonlySet<string> = new Set(
  SCANNER_EXTREME_DISTANCE_FIELDS,
);

export const isScannerNewExtremeField = (
  field: ScannerFilterField,
): field is ScannerNewExtremeField => SCANNER_NEW_EXTREME_FIELD_SET.has(field);

export const isScannerExtremeDistanceField = (
  field: ScannerFilterField,
): field is ScannerExtremeDistanceField => SCANNER_EXTREME_DISTANCE_FIELD_SET.has(field);

export const isScannerExtremeField = (field: ScannerFilterField): field is ScannerExtremeField =>
  isScannerNewExtremeField(field) ||
  isScannerExtremeDistanceField(field) ||
  isScannerPriceRangeField(field);

/** The extreme readings that measure the price against one side of the window. */
export type ScannerOneSidedExtremeField = ScannerNewExtremeField | ScannerExtremeDistanceField;

/** Every reading for the same side uses one stored level. */
const SCANNER_EXTREME_SIDES: Readonly<Record<ScannerOneSidedExtremeField, 'high' | 'low'>> = {
  newHigh: 'high',
  newLow: 'low',
  percentOfHigh: 'high',
  percentOffHigh: 'high',
  percentAboveHigh: 'high',
  percentAboveLow: 'low',
  percentBelowLow: 'low',
  percentOfLow: 'low',
};

/**
 * Snapshot key for the rolling high or low of one calendar window. There is no timeframe suffix
 * on purpose: the window is wall-clock, so one stored value answers a scan on any interval.
 */
export const scannerExtremeColumn = (side: 'high' | 'low', period: ScannerExtremePeriod): string =>
  `${side === 'high' ? 'High' : 'Low'}.${period}`;

/** Every extreme key the snapshot writes, which is also what every base row carries. */
export const SCANNER_EXTREME_COLUMNS: readonly string[] = (['high', 'low'] as const).flatMap(
  (side) => SCANNER_EXTREME_PERIODS.map((period) => scannerExtremeColumn(side, period)),
);

const SCANNER_PRICE_RANGE_COLUMN_PREFIX = 'priceRange|';

/**
 * The table and export column a Price range chip adds for its window, which is also its sort key.
 * Keyed by the window alone: two chips on one window read the same band.
 */
export const scannerPriceRangeColumn = (period: ScannerExtremePeriod): ScannerPriceRangeColumn =>
  `${SCANNER_PRICE_RANGE_COLUMN_PREFIX}${period}`;

/** The window a Price range column or sort key names, if the value is one. */
export const parseScannerPriceRangeColumn = (value: string): ScannerExtremePeriod | undefined => {
  if (!value.startsWith(SCANNER_PRICE_RANGE_COLUMN_PREFIX)) return undefined;
  const period = value.slice(SCANNER_PRICE_RANGE_COLUMN_PREFIX.length);
  return isScannerExtremePeriod(period) ? period : undefined;
};

/** A new high or new low is an event, so the only condition it offers is "is". */
export const SCANNER_NEW_EXTREME_OPERATORS: readonly ScannerFilterOperator[] = ['is'];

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

/**
 * The Stochastic input sets the reference screener offers, written as it writes them:
 * `%K length, %K smoothing, %D smoothing`. The chart's shipped 14/1/3 is the default here too,
 * so a hit describes the very oscillator the chart draws.
 */
const STOCHASTIC_PARAMETER_SETS = ['5,3,3', '6,3,3', '8,3,3', '14,1,3', '14,3,3'] as const;

/**
 * The two plots each stochastic oscillator draws. Distinct ids per indicator because the
 * reference screener spells them `%K`/`%D` on the Stochastic and `K`/`D` on the Stochastic RSI,
 * and one label table serves both.
 */
const STOCHASTIC_LINES = ['k', 'd'] as const;
const STOCHASTIC_RSI_LINES = ['srK', 'srD'] as const;

/**
 * The single period each of these is served at. The reference screener writes them as plain text
 * on the filter's own header rather than offering a grid, but a target row still names the period
 * of the series being compared against -- so one constant feeds the panel's stated parameters,
 * the target's own control and the worker's maths.
 *
 * The Directional movement index and the Average directional index share a period because they
 * are one calculation: the DI pair and the ADX smoothed from them.
 */
export const SCANNER_CCI_LENGTH = '20';
export const SCANNER_DMI_LENGTH = '14';

/** The two plots a Directional movement index draws, spelled as the reference spells them. */
const DMI_LINES = ['plusDi', 'minusDi'] as const;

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
  // Both are stated rather than offered, so their grids are empty and the panel prints
  // `SCANNER_CCI_LENGTH` / `SCANNER_DMI_LENGTH` instead.
  cci: [],
  dmi: [],
  stochastic: STOCHASTIC_PARAMETER_SETS,
  // Stochastic RSI and Money Flow are served at their shipped parameters only, which
  // `INDICATOR_FIXED_PARAMETERS` states in the panel rather than offering as a choice.
  stochasticRsi: [],
  mfi: [],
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
  cci: '',
  dmi: '',
  stochastic: '14,1,3',
  stochasticRsi: '',
  mfi: '',
  relativeVolume: '',
};
export const SCANNER_CROSS_DEFAULT_SLOW_LENGTH = '21';

/**
 * The parameter set an indicator's unsuffixed column names, where that is not the set the filter
 * opens on. TradingView's `Stoch.K` is the 14,3,3 oscillator while its screener defaults the
 * filter to 14,1,3 (served as `Stoch.K_14_1_3`), so the two are genuinely different questions.
 * Keeping our snapshot on the same key space means a value stored under `Stoch.K` means what a
 * reader comparing it against a TradingView scan expects it to mean.
 */
const SCANNER_INDICATOR_BARE_COLUMN_LENGTH: Partial<Record<ScannerIndicatorField, string>> = {
  stochastic: '14,3,3',
};

/** Selectable source plots for the provider's multi-line technical indicators. */
export const SCANNER_INDICATOR_LINES: Partial<Record<ScannerIndicatorField, readonly string[]>> = {
  bollingerBands: ['upper', 'basis', 'lower'],
  donchianChannels: ['upper', 'middle', 'lower'],
  keltnerChannels: ['upper', 'basis', 'lower'],
  ichimokuCloud: ['conversion', 'base', 'lead1', 'lead2'],
  // `level` is first, so the default resolves to the same `MACD.macd` column every saved
  // filter already names; the signal line was always in the snapshot, just unreachable.
  macd: ['level', 'signal'],
  dmi: DMI_LINES,
  stochastic: STOCHASTIC_LINES,
  stochasticRsi: STOCHASTIC_RSI_LINES,
  // `vwap` is first, so a saved chip without a line keeps screening the average itself. The bands
  // are derived at evaluation time from the average and its deviation; see `resolveScannerVwapValue`.
  vwap: ['vwap', 'upper', 'lower'],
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
  macd: { level: 'MACD.macd', signal: 'MACD.signal' },
  dmi: { plusDi: 'ADX+DI', minusDi: 'ADX-DI' },
  stochastic: { k: 'Stoch.K', d: 'Stoch.D' },
  stochasticRsi: { srK: 'Stoch.RSI.K', srD: 'Stoch.RSI.D' },
};
/**
 * Budget for the extra columns one scan may request. A cross against another average costs
 * four (both sides, current and previous bar), so this is a flat allowance rather than one
 * slot per indicator field.
 */
export const SCANNER_MAX_DYNAMIC_INDICATOR_COLUMNS = 16;

const indicatorTimeframeSuffix = (timeframe?: string): string =>
  !timeframe || timeframe === SCANNER_DEFAULT_INDICATOR_TIMEFRAME ? '' : `|${timeframe}`;

/**
 * Separates the parameter sets of an indicator the snapshot serves at more than one. The default
 * set keeps the bare key every saved filter already names -- `BB.upper`, `Stoch.K` -- and the
 * others append their own parameters with the commas flattened, so the key stays a plain
 * identifier the jsonb projection and `parseTechnicalColumn` can both carry unchanged.
 */
const indicatorParameterSuffix = (field: ScannerIndicatorField, length?: string): string => {
  if (SCANNER_INDICATOR_LENGTHS[field].length < 2) return '';
  const resolved = length || SCANNER_INDICATOR_DEFAULT_LENGTH[field];
  const bare = SCANNER_INDICATOR_BARE_COLUMN_LENGTH[field] ?? SCANNER_INDICATOR_DEFAULT_LENGTH[field];
  return resolved === bare ? '' : `_${resolved.replaceAll(',', '_')}`;
};

/** Its own series prefix, kept distinct from every other local-series family. */
const MACD_DIVERGENCE_COLUMN_PREFIXES: Record<ScannerMacdDivergenceField, string> = {
  macdDivergence: 'MPD',
};

/** Synthetic local-series key for a latest-bar MACD divergence event. */
export const scannerMacdDivergenceColumn = (
  field: ScannerMacdDivergenceField,
  timeframe?: string,
): string => `${MACD_DIVERGENCE_COLUMN_PREFIXES[field]}${indicatorTimeframeSuffix(timeframe)}`;

/**
 * How one study/source pair is named wherever it is stored or asked for.
 *
 * Both halves are load-bearing. The id is what the cascade deletes with the study; the source hash
 * is what a `PATCH` changes without touching any key the database can see.
 */
export const scannerProScriptSignature = (indicatorId: string, sourceHash: string): string =>
  `${indicatorId.toLowerCase()}:${sourceHash.toLowerCase()}`;

/**
 * Where the snapshot keeps the bar time of a study's most recent marker.
 *
 * A time rather than a flag, because the filter's window is typed by the person scanning: storing
 * "did it fire" would pin the snapshot to one lookback, while storing "when it last fired" answers
 * every lookback from the same value.
 */
export const scannerProScriptSignalColumn = (
  signal: ScannerProScriptSignal,
  indicatorId: string,
  sourceHash: string,
  timeframe?: string,
): string =>
  `PSS${signal === 'buy' ? 'B' : 'S'}@${scannerProScriptSignature(indicatorId, sourceHash)}` +
  indicatorTimeframeSuffix(timeframe);

/**
 * The marker that separates "this study found nothing here" from "nobody has run it here yet".
 *
 * Written for every series the worker completes, including one with too little history to produce
 * a signal at all. Guarding it behind a history test is the defect the Auto Trend Lines shipped:
 * one thin stock with no marker holds the whole universe at "still calculating" for good.
 *
 * Generation 2 reads the published study's markers without the shifted-history intersection.
 * Older readiness markers trigger the existing study sweep before their signals can be read.
 */
export const scannerProScriptReadyColumn = (
  indicatorId: string,
  sourceHash: string,
  timeframe?: string,
): string =>
  `PSOK2@${scannerProScriptSignature(indicatorId, sourceHash)}${indicatorTimeframeSuffix(timeframe)}`;

/** The plain percent fields that take a timeframe, each read from one snapshot metric. */
export const SCANNER_TIMEFRAME_PERCENT_FIELDS = ['changePercent', 'gapPercent'] as const;
export type ScannerTimeframePercentField = (typeof SCANNER_TIMEFRAME_PERCENT_FIELDS)[number];
const SCANNER_TIMEFRAME_PERCENT_METRICS: Record<ScannerTimeframePercentField, 'change' | 'gap'> = {
  changePercent: 'change',
  gapPercent: 'gap',
};

export const isScannerTimeframePercentField = (
  field: ScannerFilterField,
): field is ScannerTimeframePercentField =>
  (SCANNER_TIMEFRAME_PERCENT_FIELDS as readonly string[]).includes(field);

/**
 * The scan column serving a Change % or Gap % filter on a non-default timeframe (`change|1W`,
 * `gap|1W` and friends). The daily values already ride every row as `row.changePercent` and
 * `row.gapPercent`, so the default timeframe needs no extra column.
 */
export const scannerTimeframePercentColumn = (
  field: ScannerFilterField,
  timeframe?: string,
): ScannerTimeframePercentColumn | undefined => {
  const suffix = indicatorTimeframeSuffix(timeframe);
  return isScannerTimeframePercentField(field) && suffix
    ? (`${SCANNER_TIMEFRAME_PERCENT_METRICS[field]}${suffix}` as ScannerTimeframePercentColumn)
    : undefined;
};

/** The dynamic Change % or Gap % column a sort key names, when it is one (`change|1W`). */
export const scannerSortTimeframePercentColumn = (
  sort: string,
): ScannerTimeframePercentColumn | undefined => {
  const separator = sort.indexOf('|');
  if (separator === -1) return undefined;
  const field = SCANNER_TIMEFRAME_PERCENT_FIELDS.find(
    (candidate) => SCANNER_TIMEFRAME_PERCENT_METRICS[candidate] === sort.slice(0, separator),
  );
  const timeframe = sort.slice(separator + 1);
  if (!field || !SCANNER_INDICATOR_TIMEFRAMES.includes(timeframe as ScannerIndicatorTimeframe)) {
    return undefined;
  }
  const column = scannerTimeframePercentColumn(field, timeframe);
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
      return `${base}${indicatorParameterSuffix(field, length)}${history}${suffix}`;
    }
  }
  if (field === 'psar') return `P.SAR${history}${suffix}`;
  if (field === 'rsi') {
    const resolvedLength = length || SCANNER_INDICATOR_DEFAULT_LENGTH.rsi;
    return `${resolvedLength === '14' ? 'RSI' : `RSI${resolvedLength}`}${history}${suffix}`;
  }
  if (field === 'mfi') return `MoneyFlow${history}${suffix}`;
  if (field === 'cci') return `CCI${SCANNER_CCI_LENGTH}${history}${suffix}`;
  if (field === 'atr' || field === 'atrPercent') return `ATR${history}${suffix}`;
  if (field === 'relativeVolume') return `relative_volume_10d_calc${history}${suffix}`;
  if (field === 'adx') return `ADX${history}${suffix}`;
  return `MACD.macd${history}${suffix}`;
};

/**
 * The VWAP chart settings a scanner filter can screen: which period the average restarts on, and
 * how its bands are drawn. Source is always (H + L + C)/3, the only one the snapshot stores.
 */
export interface ScannerVwapOptions {
  anchor: ScannerVwapAnchor;
  bandsMode: VwapBandsMode;
  /** Band width, in standard deviations or in percent of the VWAP by `bandsMode`. */
  bandMultiplier: number;
}

/** TradingView's defaults, and what a filter without `vwapOptions` means. */
export const SCANNER_VWAP_DEFAULT_OPTIONS: ScannerVwapOptions = {
  anchor: 'session',
  bandsMode: 'stdev',
  bandMultiplier: 1,
};

const SCANNER_VWAP_OPTION_KEYS: readonly string[] = ['anchor', 'bandsMode', 'bandMultiplier'];

/**
 * Reject malformed settings instead of screening something else. Absent is legal and means the
 * defaults, and so is an absent field inside the object. The multiplier takes any finite number
 * from 0 up: TradingView's 0.5 is only its stepper's increment.
 */
export const parseScannerVwapOptions = (value: unknown): ScannerVwapOptions | null => {
  if (value === undefined) return { ...SCANNER_VWAP_DEFAULT_OPTIONS };
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null;
  const options = value as Record<string, unknown>;
  if (!Object.keys(options).every((key) => SCANNER_VWAP_OPTION_KEYS.includes(key))) return null;
  const anchor = options.anchor ?? SCANNER_VWAP_DEFAULT_OPTIONS.anchor;
  const bandsMode = options.bandsMode ?? SCANNER_VWAP_DEFAULT_OPTIONS.bandsMode;
  const bandMultiplier = options.bandMultiplier ?? SCANNER_VWAP_DEFAULT_OPTIONS.bandMultiplier;
  if (!isScannerVwapAnchor(anchor)) return null;
  if (!(VWAP_BANDS_MODES as readonly unknown[]).includes(bandsMode)) return null;
  if (typeof bandMultiplier !== 'number' || !Number.isFinite(bandMultiplier) || bandMultiplier < 0)
    return null;
  return { anchor, bandsMode: bandsMode as VwapBandsMode, bandMultiplier };
};

/** Validation has already refused anything unreadable, so evaluation only fills the defaults. */
const resolveScannerVwapOptions = (value: unknown): ScannerVwapOptions =>
  parseScannerVwapOptions(value) ?? SCANNER_VWAP_DEFAULT_OPTIONS;

export const isScannerVwapBandLine = (line: string | undefined): line is 'upper' | 'lower' =>
  line === 'upper' || line === 'lower';

/** One stored VWAP statistic on one bar and interval: `VWAP.sd@Y[1]|1W`. */
export const scannerVwapColumn = (
  anchor: ScannerVwapAnchor,
  statistic: ScannerVwapStatistic,
  timeframe?: string,
  offset = 0,
): string =>
  `${scannerVwapKey(anchor, statistic)}${offset > 0 ? `[${offset}]` : ''}${indicatorTimeframeSuffix(timeframe)}`;

/**
 * The stored columns one VWAP filter's plot is built from, on one bar. The deviation is read only
 * for a band in Standard Deviation mode; a Percentage band is the average times a constant.
 */
const scannerVwapSourceColumns = (filter: ScannerFieldFilter, offset: number): string[] => {
  const options = resolveScannerVwapOptions(filter.vwapOptions);
  const average = scannerVwapColumn(options.anchor, 'average', filter.timeframe, offset);
  return isScannerVwapBandLine(filter.line) && options.bandsMode === 'stdev'
    ? [average, scannerVwapColumn(options.anchor, 'deviation', filter.timeframe, offset)]
    : [average];
};

/**
 * The marker a VWAP filter has to find before a missing value can mean "no match", or null for a
 * filter that reads only the bare `VWAP` key, which every row has carried for longer than the
 * marker has existed.
 */
export const scannerVwapReadyColumn = (filter: ScannerFieldFilter): string | null => {
  if (filter.field !== 'vwap') return null;
  const bare = scannerIndicatorColumn('vwap', undefined, filter.timeframe);
  return scannerVwapSourceColumns(filter, 0).some((column) => column !== bare)
    ? `${SCANNER_VWAP_READY_KEY}${indicatorTimeframeSuffix(filter.timeframe)}`
    : null;
};

/**
 * The markers that a VWAP filter's value waits on lake history (`scannerVwapWaitKey`): on the
 * latest bar, and on the bar before it, which a cross reads. Null for a filter with no ready marker.
 */
export const scannerVwapWaitColumns = (
  filter: ScannerFieldFilter,
): { current: string; previous: string } | null => {
  if (scannerVwapReadyColumn(filter) === null) return null;
  const key = scannerVwapWaitKey(resolveScannerVwapOptions(filter.vwapOptions).anchor);
  const suffix = indicatorTimeframeSuffix(filter.timeframe);
  return { current: `${key}${suffix}`, previous: `${key}[1]${suffix}` };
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
  'adx',
  'atrPercent',
  'bollingerBands',
  'cci',
  'dmi',
  'donchianChannels',
  'ema',
  'hma',
  'ichimokuCloud',
  'keltnerChannels',
  'macd',
  'mfi',
  'psar',
  'rsi',
  'sma',
  'stochastic',
  'stochasticRsi',
  'vwap',
  'vwma',
] as const;
export type ScannerFilterTarget = (typeof SCANNER_FILTER_TARGETS)[number];

/**
 * The targets one field actually offers, when that is narrower than the whole list.
 * TradingView shows an oscillator only itself, because comparing a 0-100 reading or a price
 * difference against a price or a band answers nothing. Everything absent from this map keeps
 * the full list, which is what the moving averages and the bands want.
 */
export const SCANNER_FIELD_TARGETS: Partial<
  Record<ScannerComparableIndicatorField, readonly ScannerFilterTarget[]>
> = {
  rsi: ['value', 'rsi'],
  macd: ['value', 'macd'],
  atrPercent: ['value', 'atrPercent'],
  cci: ['value', 'cci'],
  // The Directional movement index reads against the average it feeds as well as against its
  // own other plot, which is the comparison the reference leads with.
  dmi: ['value', 'adx', 'dmi'],
  stochastic: ['value', 'stochastic'],
  stochasticRsi: ['value', 'stochasticRsi'],
  mfi: ['value', 'mfi'],
};

/** The target list a filter field offers, for the panel and for validation alike. */
export const scannerFilterTargetsFor = (
  field: ScannerFilterField,
): readonly ScannerFilterTarget[] =>
  (isScannerComparableIndicatorField(field) ? SCANNER_FIELD_TARGETS[field] : undefined) ??
  SCANNER_FILTER_TARGETS;

/** Targets that carry their own period, on the same grids the matching filter fields use. */
export const SCANNER_TARGET_LENGTHS: Partial<Record<ScannerFilterTarget, readonly string[]>> = {
  sma: MOVING_AVERAGE_LENGTHS,
  ema: MOVING_AVERAGE_LENGTHS,
  hma: HULL_MOVING_AVERAGE_LENGTHS,
  bollingerBands: SCANNER_INDICATOR_LENGTHS.bollingerBands,
  rsi: SCANNER_INDICATOR_LENGTHS.rsi,
  atrPercent: SCANNER_INDICATOR_LENGTHS.atrPercent,
  // One entry each: the reference still names the period of the series being compared against,
  // even where that period is the only one served.
  adx: [SCANNER_DMI_LENGTH],
  cci: [SCANNER_CCI_LENGTH],
  dmi: [SCANNER_DMI_LENGTH],
  stochastic: SCANNER_INDICATOR_LENGTHS.stochastic,
};

/** Targets that plot several lines; the filter picks which one to compare against. */
export const SCANNER_TARGET_LINES: Partial<Record<ScannerFilterTarget, readonly string[]>> = {
  bollingerBands: SCANNER_INDICATOR_LINES.bollingerBands!,
  donchianChannels: SCANNER_INDICATOR_LINES.donchianChannels!,
  keltnerChannels: SCANNER_INDICATOR_LINES.keltnerChannels!,
  ichimokuCloud: SCANNER_INDICATOR_LINES.ichimokuCloud!,
  macd: SCANNER_INDICATOR_LINES.macd!,
  dmi: DMI_LINES,
  stochastic: STOCHASTIC_LINES,
  stochasticRsi: STOCHASTIC_RSI_LINES,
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
  rsi: 'rsi',
  macd: 'macd',
  adx: 'adx',
  atrPercent: 'atrPercent',
  cci: 'cci',
  dmi: 'dmi',
  stochastic: 'stochastic',
  stochasticRsi: 'stochasticRsi',
  mfi: 'mfi',
};

/** Whether a target names an indicator, so it carries its own interval and parameters. */
export const isScannerIndicatorTarget = (target: ScannerFilterTarget): boolean =>
  TARGET_INDICATOR_FIELDS[target] !== undefined;

export const scannerTargetDefaultLine = (target: ScannerFilterTarget): string | undefined =>
  SCANNER_TARGET_LINES[target]?.[0];

export const scannerTargetDefaultLength = (target: ScannerFilterTarget): string | undefined => {
  const lengths = SCANNER_TARGET_LENGTHS[target];
  if (!lengths || lengths.length === 0) return undefined;
  // An indicator target opens on its own shipped period -- RSI 14, not the shortest one it
  // is served at. Only the averages default to the long 200, which is the comparison a
  // moving-average filter is nearly always reaching for.
  const indicatorField = TARGET_INDICATOR_FIELDS[target];
  const indicatorDefault = indicatorField
    ? SCANNER_INDICATOR_DEFAULT_LENGTH[indicatorField]
    : undefined;
  if (indicatorDefault && lengths.includes(indicatorDefault) && !lengths.includes('200')) {
    return indicatorDefault;
  }
  return lengths.includes('200') ? '200' : lengths[0];
};

/**
 * The interval the compared series is read on. A target may sit on its own timeframe -- the
 * reference screener lets one side be daily while the other is weekly -- and falls back to the
 * filter's own interval when it does not.
 */
export const scannerFilterTargetTimeframe = (filter: ScannerFieldFilter): string | undefined =>
  filter.targetTimeframe ?? filter.timeframe;

/** The TradingView column serving a filter's comparison target, if it needs one. */
export const scannerFilterTargetColumn = (
  filter: ScannerFieldFilter,
  offset = 0,
): string | undefined => {
  const target = filter.target ?? 'value';
  if (target === 'value') return undefined;
  const timeframe = scannerFilterTargetTimeframe(filter);
  const indicatorField = TARGET_INDICATOR_FIELDS[target];
  if (indicatorField) {
    return scannerIndicatorColumn(
      indicatorField,
      filter.targetLength || scannerTargetDefaultLength(target),
      timeframe,
      offset,
      filter.targetLine || scannerTargetDefaultLine(target),
    );
  }
  const base = TARGET_BASE_COLUMNS[target];
  if (!base) return undefined;
  return `${base}${offset > 0 ? `[${offset}]` : ''}${indicatorTimeframeSuffix(timeframe)}`;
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

/** The columns the filter's own plot is read from, on the current (0) or previous (1) bar. */
const scannerSourceColumns = (filter: ScannerFieldFilter, offset: number): string[] =>
  filter.field === 'vwap'
    ? scannerVwapSourceColumns(filter, offset)
    : [
        scannerIndicatorColumn(
          filter.field as ScannerIndicatorField,
          filter.length,
          filter.timeframe,
          offset,
          filter.line,
        ),
      ];

const scannerIndicatorColumns = (filter: ScannerFieldFilter): string[] => {
  if (!isScannerIndicatorField(filter.field)) return [];
  if (!isScannerCrossField(filter.field)) {
    const columns = scannerSourceColumns(filter, 0);
    // Every cross needs the bar before it, whether the other side is a series or a constant.
    if (isScannerCrossOperator(filter.operator)) {
      columns.push(...scannerSourceColumns(filter, 1));
    }
    const target = filter.target ?? 'value';
    if (target === 'value') return columns;
    const usesRowValue =
      TARGET_ROW_PROPS[target] !== undefined &&
      !indicatorTimeframeSuffix(scannerFilterTargetTimeframe(filter));
    const targetColumn = scannerFilterTargetColumn(filter);
    if (!usesRowValue && targetColumn) columns.push(targetColumn);
    if (isScannerCrossOperator(filter.operator)) {
      const previousTarget = scannerFilterTargetColumn(filter, 1);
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

const scannerDynamicIndicatorColumns = (filter: ScannerFieldFilter): string[] =>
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

/**
 * A VWAP filter's plot on one bar: the average, or a band built from it exactly as the chart's
 * engine builds it, so a hit is the line the chart draws with the same settings.
 */
const resolveScannerVwapValue = (
  row: ScannerRow,
  filter: ScannerFieldFilter,
  offset: number,
): number | undefined => {
  const options = resolveScannerVwapOptions(filter.vwapOptions);
  const average = resolveScannerIndicatorColumnValue(
    row,
    scannerVwapColumn(options.anchor, 'average', filter.timeframe, offset),
  );
  if (average === undefined || !isScannerVwapBandLine(filter.line)) return average;
  // Percentage mode never reads the deviation, which is why it is not requested for it either.
  const deviation =
    options.bandsMode === 'stdev'
      ? resolveScannerIndicatorColumnValue(
          row,
          scannerVwapColumn(options.anchor, 'deviation', filter.timeframe, offset),
        )
      : 0;
  if (deviation === undefined) return undefined;
  const band = calculateVwapBand(
    { vwap: [average], stdev: [deviation] },
    options.bandsMode,
    options.bandMultiplier,
  );
  return (filter.line === 'upper' ? band.upper[0] : band.lower[0]) ?? undefined;
};

export const resolveScannerIndicatorValue = (
  row: ScannerRow,
  filter: ScannerFieldFilter,
): number | undefined => {
  if (!isScannerIndicatorField(filter.field) || isScannerCrossField(filter.field)) return undefined;
  if (filter.field === 'vwap') return resolveScannerVwapValue(row, filter, 0);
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
export const resolveScannerPreviousIndicatorValue = (
  row: ScannerRow,
  filter: ScannerFieldFilter,
): number | undefined => {
  if (!isScannerIndicatorField(filter.field) || isScannerCrossField(filter.field)) return undefined;
  if (filter.field === 'vwap') return resolveScannerVwapValue(row, filter, 1);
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
  // The row's own price only answers for the default interval. A target on its own timeframe
  // has to go to that interval's column, or a weekly comparison would read today's price.
  if (
    rowProp &&
    offset === 0 &&
    !indicatorTimeframeSuffix(scannerFilterTargetTimeframe(filter))
  ) {
    const value = row[rowProp];
    return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
  }
  const column = scannerFilterTargetColumn(filter, offset);
  const value = column ? resolveScannerIndicatorColumnValue(row, column) : undefined;
  if (value === undefined) return undefined;
  // ATR is stored absolute and shares its column with ATR %, so the percentage is derived on
  // both sides of a comparison, exactly as `resolveScannerIndicatorValue` derives the source.
  if (target === 'atrPercent') return row.price > 0 ? (value / row.price) * 100 : undefined;
  return value;
};

export const resolveScannerCrossDirection = (
  row: ScannerRow,
  filter: ScannerFieldFilter,
): ScannerCrossDirection | undefined => {
  if (!isScannerCrossField(filter.field)) return undefined;
  const [currentFastColumn, currentSlowColumn, previousFastColumn, previousSlowColumn] =
    scannerIndicatorColumns(filter);
  const currentFast = resolveScannerIndicatorColumnValue(row, currentFastColumn);
  const currentSlow = resolveScannerIndicatorColumnValue(row, currentSlowColumn);
  const previousFast = resolveScannerIndicatorColumnValue(row, previousFastColumn);
  const previousSlow = resolveScannerIndicatorColumnValue(row, previousSlowColumn);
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
    const percentColumn = scannerTimeframePercentColumn(filter.field, filter.timeframe);
    if (
      (!isScannerIndicatorField(filter.field) && !percentColumn) ||
      !isScannerFieldFilterActive(filter) ||
      collectedFilters.has(scannerFilterIdentity(filter))
    )
      continue;
    collectedFilters.add(scannerFilterIdentity(filter));
    const nextColumns = (
      percentColumn ? [percentColumn] : scannerDynamicIndicatorColumns(filter)
    ).filter((column) => !columns.has(column));
    if (columns.size + nextColumns.length > SCANNER_MAX_DYNAMIC_INDICATOR_COLUMNS) continue;
    nextColumns.forEach((column) => columns.add(column));
    if (columns.size === SCANNER_MAX_DYNAMIC_INDICATOR_COLUMNS) break;
  }
  return Array.from(columns);
};

export const hasActiveScannerIndicatorFilters = (
  fieldFilters: readonly ScannerFieldFilter[] = [],
): boolean =>
  fieldFilters.some(
    (filter) =>
      (filter.field === 'candlestickPattern' && isScannerFieldFilterActive(filter)) ||
      (isScannerMacdDivergenceField(filter.field) && isScannerFieldFilterActive(filter)) ||
      ((isScannerIndicatorField(filter.field) ||
        SCANNER_LEGACY_INDICATOR_FIELDS.includes(filter.field as ScannerLegacyIndicatorField)) &&
        isScannerFieldFilterActive(filter)) ||
      isScannerSlopeFilterActive(filter) ||
      // A Change % or Gap % chip on another timeframe is served as a technicals column too.
      (isScannerFieldFilterActive(filter) &&
        scannerTimeframePercentColumn(filter.field, filter.timeframe) !== undefined),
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
  'near',
  'touches',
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

/** Near screens either side of a line; touch and cross screen the candle interaction. */
export const SCANNER_TRENDLINE_OPERATORS: readonly ScannerFilterOperator[] = [
  'near',
  'touches',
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

/**
 * Average true range % offers a shorter list than the other comparable indicators, matching the
 * reference screener: it is read as a plain volatility band, so it has no crossover or
 * percentage-deviation wording.
 */
export const SCANNER_ATR_PERCENT_OPERATORS: readonly ScannerFilterOperator[] = [
  'gt',
  'lt',
  'between',
  'outside',
  'eq',
];

/** The plain numeric conditions, for fields that are only ever a number. */
export const SCANNER_NUMERIC_OPERATORS: readonly ScannerFilterOperator[] = [
  'gt',
  'gte',
  'lt',
  'lte',
  'eq',
  'between',
];

/** The conditions a text field offers. */
export const SCANNER_TEXT_OPERATORS: readonly ScannerFilterOperator[] = ['is', 'isNot', 'contains'];

/**
 * Text fields whose one chip may hold several accepted values (`values`), matched when the row
 * equals any of them -- the reference screener's checklist.
 */
const SCANNER_MULTI_VALUE_FIELDS = ['sector', 'country', 'listingType'] as const;
type ScannerMultiValueField = (typeof SCANNER_MULTI_VALUE_FIELDS)[number];

const isScannerMultiValueField = (field: ScannerFilterField): field is ScannerMultiValueField =>
  (SCANNER_MULTI_VALUE_FIELDS as readonly ScannerFilterField[]).includes(field);

/**
 * TradingView's US sectors, in its own alphabetical order and sentence case: the names the
 * Sector checklist and the MCP capability catalog offer. Rows hold the provider's title case.
 */
export const SCANNER_SECTORS = [
  'Commercial services',
  'Communications',
  'Consumer durables',
  'Consumer non-durables',
  'Consumer services',
  'Distribution services',
  'Electronic technology',
  'Energy minerals',
  'Finance',
  'Government',
  'Health services',
  'Health technology',
  'Industrial services',
  'Miscellaneous',
  'Non-energy minerals',
  'Process industries',
  'Producer manufacturing',
  'Retail trade',
  'Technology services',
  'Transportation',
  'Utilities',
] as const;

/**
 * How a US listing relates to the company's other listings, as the Listing type checklist names
 * it and a row carries it:
 * - a depositary receipt stands for shares held abroad (TSM, ASML);
 * - a dual-listed ordinary share also trades, under the same ISIN, on its primary exchange or one
 *   in the company's home country (TSEM in Tel Aviv, RY in Toronto);
 * - any other ordinary share is a US listing only.
 * A row with none of these is a fund, or a share no listing pass has checked yet.
 */
export const SCANNER_LISTING_TYPES = [
  'Depositary receipt',
  'Dual-listed',
  'US listing only',
] as const;
export type ScannerListingType = (typeof SCANNER_LISTING_TYPES)[number];

/**
 * Bounds on a `values` list. The names are the data provider's vocabulary, not checked against
 * `SCANNER_SECTORS`, so the size and the length of each entry are what the boundary can hold to.
 * The size leaves room for every country ticked at once, which is how "all but the United States"
 * is built; the provider lists about 75.
 */
const SCANNER_FILTER_VALUES_LIMIT = 128;
const SCANNER_FILTER_VALUE_MAX_LENGTH = 80;

export const isScannerCrossOperator = (operator: ScannerFilterOperator): boolean =>
  operator === 'crosses' || operator === 'crossesUp' || operator === 'crossesDown';

export const isScannerPercentOperator = (operator: ScannerFilterOperator): boolean =>
  operator === 'abovePercent' || operator === 'belowPercent';

/** Operators that need a second bound typed in (`valueTo`). */
export const isScannerRangeOperator = (operator: ScannerFilterOperator): boolean =>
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
 * The strength tiers of the S/R Vol levels, weakest first. A level is as strong as the
 * timeframe that drew it -- a monthly level outranks any weekly one, a weekly level any daily
 * one -- and only inside a tier does the indicator's own 1-10 score order them. All three tiers
 * are derived from the daily history, so every stock the snapshot describes has all three.
 */
export const SCANNER_VOLUME_LEVEL_TIERS = SNR_TIMEFRAMES;
export type ScannerVolumeLevelTier = (typeof SCANNER_VOLUME_LEVEL_TIERS)[number];
export const SCANNER_DEFAULT_VOLUME_LEVEL_TIER: ScannerVolumeLevelTier = '1D';
export const isScannerVolumeLevelTier = (value: unknown): value is ScannerVolumeLevelTier =>
  (SCANNER_VOLUME_LEVEL_TIERS as readonly unknown[]).includes(value);

/**
 * The minimum tier a filter reads. The chip's `timeframe` is the floor, not an exact bar
 * size: `1D` sees every level, `1W` the weekly and monthly ones, `1M` only the monthly ones,
 * so raising it screens for stocks sitting at their stronger levels.
 */
export const scannerVolumeLevelTier = (filter: ScannerFieldFilter): ScannerVolumeLevelTier =>
  isScannerVolumeLevelTier(filter.timeframe) ? filter.timeframe : SCANNER_DEFAULT_VOLUME_LEVEL_TIER;

/** The tiers a filter at this floor reads, strongest first so a tie goes to the stronger level. */
export const scannerVolumeLevelTiersFrom = (
  tier: ScannerVolumeLevelTier,
): ScannerVolumeLevelTier[] =>
  SCANNER_VOLUME_LEVEL_TIERS.slice(SCANNER_VOLUME_LEVEL_TIERS.indexOf(tier)).reverse();

/** Bit per timeframe, so the set that confirms a zone survives as one number in the snapshot. */
export const SCANNER_VOLUME_LEVEL_TIER_BITS: Record<ScannerVolumeLevelTier, number> = {
  '1D': 1,
  '1W': 2,
  '1M': 4,
};

export const scannerVolumeLevelTierMask = (tiers: readonly ScannerVolumeLevelTier[]): number =>
  tiers.reduce((mask, tier) => mask | SCANNER_VOLUME_LEVEL_TIER_BITS[tier], 0);

export const scannerVolumeLevelTiersFromMask = (mask: number): ScannerVolumeLevelTier[] =>
  SCANNER_VOLUME_LEVEL_TIERS.filter((tier) => (mask & SCANNER_VOLUME_LEVEL_TIER_BITS[tier]) !== 0);

/**
 * One number that sorts by strength first and the confirming timeframes second: `score * 100`
 * plus the tier mask, so `807` is a zone scoring 8 that all three timeframes found.
 *
 * Score first, deliberately. The tier used to lead -- `M8` outranked `W10` -- on the assumption
 * that a monthly level is stronger than a weekly one. Measured, it is not: a monthly-only zone
 * held 65.1% against 65.8% for a daily-only one. Only unanimity predicted anything, and that is
 * already priced into the score, so the mask is a tie-break and a label, not a rank.
 */
export const scannerVolumeLevelStrength = (
  tiers: readonly ScannerVolumeLevelTier[],
  score: number,
): number => score * 100 + scannerVolumeLevelTierMask(tiers);

export const SCANNER_VOLUME_LEVEL_TIER_INITIALS: Record<ScannerVolumeLevelTier, string> = {
  '1D': 'D',
  '1W': 'W',
  '1M': 'M',
};

/**
 * The lowest strength a chip accepts, 1-10 on the zone engine's fixed market-wide scale.
 *
 * It qualifies the row rather than choosing the level: the filter always measures to the
 * strongest zone on its side, and this decides whether that zone is strong enough to screen on.
 */
export const SCANNER_VOLUME_LEVEL_STRENGTH_DEFAULT = 1;
export const SCANNER_VOLUME_LEVEL_STRENGTHS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10] as const;

export const isScannerVolumeLevelStrength = (value: unknown): value is string =>
  typeof value === 'string' &&
  (SCANNER_VOLUME_LEVEL_STRENGTHS as readonly number[]).includes(Number(value));

/**
 * Chips saved before the zone rework carry a tier floor instead. The tiers are gone -- all three
 * timeframes now merge into one level set -- so the nearest surviving meaning is how selective
 * the chip was asking to be, and an unreadable value screens nothing out.
 */
const LEGACY_TIER_STRENGTH: Record<ScannerVolumeLevelTier, number> = { '1D': 1, '1W': 5, '1M': 8 };

export const scannerVolumeLevelStrengthFloor = (filter: ScannerFieldFilter): number => {
  const parsed = Number(filter.minStrength);
  if (Number.isInteger(parsed) && parsed >= 1 && parsed <= 10) return parsed;
  if (filter.minStrength !== undefined) return SCANNER_VOLUME_LEVEL_STRENGTH_DEFAULT;
  return isScannerVolumeLevelTier(filter.timeframe)
    ? LEGACY_TIER_STRENGTH[filter.timeframe]
    : SCANNER_VOLUME_LEVEL_STRENGTH_DEFAULT;
};

/**
 * Synthetic key for the strongest S/R Vol zone on one side, and for its 1-10 strength.
 *
 * Deliberately carries no tier suffix. A zone is derived from the daily, weekly and monthly
 * aggregations of one daily history at once, so unlike the `SRVS@W` keys it replaces there is
 * no timeframe for the key to name -- which is the whole point: the answer no longer depends on
 * what timeframe the caller is looking at.
 */
const SCANNER_VOLUME_ZONE_OPTION_KEYS = Object.keys(VOLUME_ZONE_INPUT_LIMITS) as VolumeZoneOptionKey[];

/**
 * Reject malformed geometry instead of silently screening something else.
 *
 * Absent is legal and means the shipped geometry, which is what the bare `SRVZS`/`SRVZR` keys
 * hold. The fixed-point test at the end is what enforces the rounding rules without restating
 * them: a value normalize would have changed is refused rather than quietly changed.
 */
export const parseScannerVolumeZoneOptions = (value: unknown): VolumeZoneOptions | null => {
  if (value === undefined) return normalizeVolumeZoneOptions({});
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null;
  const options = value as Record<string, unknown>;
  for (const key of Object.keys(options)) {
    if (!SCANNER_VOLUME_ZONE_OPTION_KEYS.includes(key as VolumeZoneOptionKey)) return null;
    const setting = options[key];
    const limits = VOLUME_ZONE_INPUT_LIMITS[key as VolumeZoneOptionKey];
    if (typeof setting !== 'number' || !Number.isFinite(setting)) return null;
    if (setting < limits.min || setting > limits.max) return null;
    if (isVolumeZoneIntegerOption(key as VolumeZoneOptionKey) && !Number.isInteger(setting)) {
      return null;
    }
  }
  const requested = { ...VOLUME_SUPPORT_RESISTANCE_DEFAULTS, ...options };
  const normalized = normalizeVolumeZoneOptions(requested);
  return SCANNER_VOLUME_ZONE_OPTION_KEYS.every((key) => requested[key] === normalized[key])
    ? normalized
    : null;
};

/**
 * The settings signature a zone's column keys carry.
 *
 * Empty for the shipped geometry, which is the whole reason every row, saved scan and saved sort
 * written before adjustable zones keeps working: the bare `SRVZS`/`SRVZR` keys are the default
 * set's keys. A dialled geometry reads `@20:8:2:300:30:3.31`, in the dialog's own order.
 */
export const scannerVolumeZoneOptionsSuffix = (
  options: Partial<VolumeZoneOptions> = {},
): string => {
  const normalized = normalizeVolumeZoneOptions(options);
  if (
    SCANNER_VOLUME_ZONE_OPTION_KEYS.every(
      (key) => normalized[key] === VOLUME_SUPPORT_RESISTANCE_DEFAULTS[key],
    )
  ) return '';
  return `@${SCANNER_VOLUME_ZONE_OPTION_KEYS.map((key) => normalized[key]).join(':')}`;
};

export const scannerVolumeZoneColumn = (
  field: ScannerVolumeLevelField,
  options?: Partial<VolumeZoneOptions>,
): string =>
  `${field === 'srVolumeResistanceDistance' ? 'SRVZR' : 'SRVZS'}${scannerVolumeZoneOptionsSuffix(options)}`;

export const scannerVolumeZoneScoreColumn = (
  field: ScannerVolumeLevelField,
  options?: Partial<VolumeZoneOptions>,
): string => `${scannerVolumeZoneColumn(field, options)}.score`;

/** Bitmask of the timeframes that found the zone, so the table can show which ones agreed. */
export const scannerVolumeZoneTierColumn = (
  field: ScannerVolumeLevelField,
  options?: Partial<VolumeZoneOptions>,
): string => `${scannerVolumeZoneColumn(field, options)}.tiers`;

/**
 * Written for a dialled geometry only, and the difference between "searched, no zone on this
 * side" and "this geometry has not been computed for this symbol yet".
 *
 * A newly registered set has values on no row at all until its sweep lands, and without a marker
 * the filter would be valid, well-formed and silently matching nobody -- the defect this project
 * has now shipped three times. The shipped geometry writes no marker because it needs none: its
 * keys have been on every row since before this existed, and adding one would change the pinned
 * snapshot key set and force a version bump, which is a planned outage rather than a rolling
 * change.
 */
export const scannerVolumeZoneReadyColumn = (
  options?: Partial<VolumeZoneOptions>,
): string | null => {
  const suffix = scannerVolumeZoneOptionsSuffix(options);
  return suffix === '' ? null : `SRVZOK${suffix}`;
};

/** Every zone key a scan may read. Both sides, price, strength and confirming timeframes. */
export const scannerVolumeZoneColumns = (options?: Partial<VolumeZoneOptions>): string[] => {
  const ready = scannerVolumeZoneReadyColumn(options);
  return [
    ...(ready === null ? [] : [ready]),
    ...SCANNER_VOLUME_LEVEL_FIELDS.flatMap((field) => [
      scannerVolumeZoneColumn(field, options),
      scannerVolumeZoneScoreColumn(field, options),
      scannerVolumeZoneTierColumn(field, options),
    ]),
  ];
};

/** `807` reads as `8 DWM`; a value no zone produced reads as nothing. */
export const formatScannerVolumeLevelStrength = (strength: number): string | undefined => {
  const score = Math.floor(strength / 100);
  const tiers = scannerVolumeLevelTiersFromMask(strength % 100);
  if (!Number.isInteger(score) || score < 1 || score > 10 || tiers.length === 0) return undefined;
  return `${score} ${tiers.map((tier) => SCANNER_VOLUME_LEVEL_TIER_INITIALS[tier]).join('')}`;
};

export const SCANNER_MULTI_TIMEFRAME_LEVEL_FIELDS = [
  'srMultiTimeframeResistanceDistance',
  'srMultiTimeframeSupportDistance',
] as const;
export type ScannerMultiTimeframeLevelField = (typeof SCANNER_MULTI_TIMEFRAME_LEVEL_FIELDS)[number];
export const SCANNER_MULTI_TIMEFRAME_LEVEL_TIMEFRAMES = SNR_TIMEFRAMES;
export const SCANNER_MULTI_TIMEFRAME_PERIOD_DEFAULT = String(SNR_DEFAULT_PERIOD);
export const SCANNER_MAX_MULTI_TIMEFRAME_PERIOD = 500;

/** Pine requires a positive lookback; zero does not define a highest/lowest window. */
export const parseScannerMultiTimeframePeriod = (value: string | undefined): number | null => {
  const normalized = (value ?? '').trim();
  if (!/^\d{1,3}$/.test(normalized)) return null;
  const parsed = Number(normalized);
  return parsed >= 1 && parsed <= SCANNER_MAX_MULTI_TIMEFRAME_PERIOD ? parsed : null;
};

export const isScannerMultiTimeframeLevelField = (
  value: ScannerFilterField,
): value is ScannerMultiTimeframeLevelField =>
  value === 'srMultiTimeframeResistanceDistance' || value === 'srMultiTimeframeSupportDistance';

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
  ...SCANNER_MULTI_TIMEFRAME_LEVEL_FIELDS,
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

export const isScannerResistanceLevelField = (value: ScannerLevelField): boolean =>
  value === 'srResistanceDistance' ||
  value === 'srVolumeResistanceDistance' ||
  value === 'srMultiTimeframeResistanceDistance' ||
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

/**
 * All three tiers live in the daily snapshot row, so the tier rides an `@` suffix of its own
 * rather than the `|1W` interval suffix, which would send the read to the weekly row instead.
 * The daily tier keeps the bare key every stored row already carries.
 */
const volumeLevelTierSuffix = (
  tier: ScannerVolumeLevelTier = SCANNER_DEFAULT_VOLUME_LEVEL_TIER,
): string =>
  tier === SCANNER_DEFAULT_VOLUME_LEVEL_TIER ? '' : `@${SCANNER_VOLUME_LEVEL_TIER_INITIALS[tier]}`;

/** Synthetic key for the nearest default S/R Vol level one tier draws on one side. */
export const scannerVolumeLevelColumn = (
  field: ScannerVolumeLevelField,
  tier?: ScannerVolumeLevelTier,
): string =>
  `${field === 'srVolumeResistanceDistance' ? 'SRVR' : 'SRVS'}${volumeLevelTierSuffix(tier)}`;

/** The 1-10 score of that same level, so the strength of what a screen found can be shown. */
export const scannerVolumeLevelScoreColumn = (
  field: ScannerVolumeLevelField,
  tier?: ScannerVolumeLevelTier,
): string =>
  `${field === 'srVolumeResistanceDistance' ? 'SRVR' : 'SRVS'}.score${volumeLevelTierSuffix(tier)}`;

/** Every snapshot key a filter at this floor may read: both sides, level and score, per tier. */
export const scannerVolumeLevelColumns = (tier: ScannerVolumeLevelTier): string[] =>
  scannerVolumeLevelTiersFrom(tier).flatMap((candidate) =>
    SCANNER_VOLUME_LEVEL_FIELDS.flatMap((field) => [
      scannerVolumeLevelColumn(field, candidate),
      scannerVolumeLevelScoreColumn(field, candidate),
    ]),
  );

/** Table and export column carrying the strength (`M8`) of the level a distance chip measured. */
export type ScannerVolumeLevelStrengthColumn = `${ScannerVolumeLevelField}:strength`;
export const scannerVolumeLevelStrengthColumn = (
  field: ScannerVolumeLevelField,
): ScannerVolumeLevelStrengthColumn => `${field}:strength`;
export const scannerVolumeLevelStrengthField = (
  column: string,
): ScannerVolumeLevelField | undefined =>
  SCANNER_VOLUME_LEVEL_FIELDS.find((field) => scannerVolumeLevelStrengthColumn(field) === column);

/** Both retained event levels share the chart calculation and the existing distance contract. */
export const scannerMultiTimeframeLevelColumn = (
  field: ScannerMultiTimeframeLevelField,
  period: string | number = SCANNER_MULTI_TIMEFRAME_PERIOD_DEFAULT,
  timeframe?: string,
): string =>
  `${field === 'srMultiTimeframeResistanceDistance' ? 'SNRR' : 'SNRS'}@${period}${indicatorTimeframeSuffix(timeframe)}`;

export const SCANNER_DEFAULT_MULTI_TIMEFRAME_LEVEL_COLUMNS = SNR_TIMEFRAMES.flatMap((timeframe) =>
  SCANNER_MULTI_TIMEFRAME_LEVEL_FIELDS.map((field) =>
    scannerMultiTimeframeLevelColumn(field, SNR_DEFAULT_PERIOD, timeframe),
  ),
);

const SCANNER_TRENDLINE_OPTION_KEYS = Object.keys(AUTOMATIC_TREND_LINE_INPUT_LIMITS) as Array<
  keyof AutomaticTrendLineOptions
>;

/** Reject malformed settings instead of silently changing a saved or API-submitted scan. */
export const parseScannerTrendlineOptions = (value: unknown): AutomaticTrendLineOptions | null => {
  if (value === undefined) return normalizeAutomaticTrendLineOptions({});
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null;
  const options = value as Record<string, unknown>;
  for (const key of Object.keys(options)) {
    if (!SCANNER_TRENDLINE_OPTION_KEYS.includes(key as keyof AutomaticTrendLineOptions)) return null;
    const setting = options[key];
    const limits = AUTOMATIC_TREND_LINE_INPUT_LIMITS[key as keyof AutomaticTrendLineOptions];
    if (typeof setting !== 'number' || !Number.isFinite(setting)) return null;
    if (setting < limits.min || setting > limits.max) return null;
    if (key !== 'atrTolerance' && !Number.isInteger(setting)) return null;
  }
  const requested = { ...AUTOMATIC_TREND_LINE_DEFAULT_OPTIONS, ...options };
  const normalized = normalizeAutomaticTrendLineOptions(requested);
  return SCANNER_TRENDLINE_OPTION_KEYS.every((key) => requested[key] === normalized[key])
    ? normalized
    : null;
};

/** Equivalent partial settings share keys; defaults keep the original saved-sort identities. */
export const scannerTrendlineOptionsSuffix = (
  options: Partial<AutomaticTrendLineOptions> = {},
): string => {
  const normalized = normalizeAutomaticTrendLineOptions(options);
  if (
    SCANNER_TRENDLINE_OPTION_KEYS.every(
      (key) => normalized[key] === AUTOMATIC_TREND_LINE_DEFAULT_OPTIONS[key],
    )
  ) return '';
  return `@${SCANNER_TRENDLINE_OPTION_KEYS.map((key) => normalized[key]).join(':')}`;
};

/** Synthetic key for the nearest Auto Trend Line's price at the last bar. */
export const scannerTrendlineColumn = (
  field: ScannerTrendlineLevelField,
  timeframe?: string,
  options?: Partial<AutomaticTrendLineOptions>,
): string =>
  `${field === 'trendlineResistanceDistance' ? 'ATLR' : 'ATLS'}${scannerTrendlineOptionsSuffix(options)}${indicatorTimeframeSuffix(timeframe)}`;

/** Previous close minus the same line, used to detect a cross without mixing candle times. */
export const scannerTrendlinePreviousColumn = (
  field: ScannerTrendlineLevelField,
  timeframe?: string,
  options?: Partial<AutomaticTrendLineOptions>,
): string =>
  `${field === 'trendlineResistanceDistance' ? 'ATLRX' : 'ATLSX'}${scannerTrendlineOptionsSuffix(options)}${indicatorTimeframeSuffix(timeframe)}`;

/** One when the latest timeframe candle intersects any retained line on the selected side. */
export const scannerTrendlineTouchColumn = (
  field: ScannerTrendlineLevelField,
  timeframe?: string,
  options?: Partial<AutomaticTrendLineOptions>,
): string =>
  `${field === 'trendlineResistanceDistance' ? 'ATLRT' : 'ATLST'}${scannerTrendlineOptionsSuffix(options)}${indicatorTimeframeSuffix(timeframe)}`;

/**
 * Marks a series as having been through the trend-line maths for one settings set.
 *
 * A stock with no valid trend line and a stock the snapshot has not reached yet both store no
 * level, so without this the scan cannot tell "searched, nothing there" from "not searched". The
 * marker is written whenever the geometry ran, lines or no lines, which is what lets a scan report
 * fill progress honestly instead of quietly under-matching.
 */
export const scannerTrendlineReadyColumn = (
  timeframe?: string,
  options?: Partial<AutomaticTrendLineOptions>,
): string => `ATLOK${scannerTrendlineOptionsSuffix(options)}${indicatorTimeframeSuffix(timeframe)}`;

/** Retained line candidate used by near scans to choose against the live quote. */
export const scannerTrendlineCandidateColumn = (
  field: ScannerTrendlineLevelField,
  timeframe?: string,
  options?: Partial<AutomaticTrendLineOptions>,
  index = 0,
): string =>
  `${field === 'trendlineResistanceDistance' ? 'ATLRC' : 'ATLSC'}${index}${scannerTrendlineOptionsSuffix(options)}${indicatorTimeframeSuffix(timeframe)}`;

/** Synthetic keys for the built-in Supertrend's current direction and consecutive-candle age. */
export type ScannerSupertrendDirectionColumn = `STD${string}`;
export type ScannerSupertrendAgeColumn = `STA${string}`;
export type ScannerSupertrendColumn = ScannerSupertrendDirectionColumn | ScannerSupertrendAgeColumn;

export const scannerSupertrendDirectionColumn = (
  timeframe?: string,
): ScannerSupertrendDirectionColumn => `STD${indicatorTimeframeSuffix(timeframe)}`;

export const scannerSupertrendAgeColumn = (timeframe?: string): ScannerSupertrendAgeColumn =>
  `STA${indicatorTimeframeSuffix(timeframe)}`;

const SCANNER_SUPERTREND_AGE_SORT_TIMEFRAMES: ReadonlyMap<
  ScannerSupertrendAgeColumn,
  ScannerIndicatorTimeframe
> = new Map(
  SCANNER_INDICATOR_TIMEFRAMES.map(
    (timeframe): [ScannerSupertrendAgeColumn, ScannerIndicatorTimeframe] => [
      scannerSupertrendAgeColumn(timeframe),
      timeframe,
    ],
  ),
);

/** The timeframe encoded by a supported Supertrend-age table sort, if any. */
export const scannerSortSupertrendAgeTimeframe = (
  sort: string,
): ScannerIndicatorTimeframe | undefined =>
  SCANNER_SUPERTREND_AGE_SORT_TIMEFRAMES.get(sort as ScannerSupertrendAgeColumn);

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
  'changeFromOpen',
  'volumeChange',
  'volumeChangePercent',
  'changePercent1w',
  'changePercent1m',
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
  'cci',
  'dmi',
  'stochastic',
  'stochasticRsi',
  'mfi',
  'srResistanceDistance',
  'srSupportDistance',
  'srVolumeResistanceDistance',
  'srVolumeSupportDistance',
  'srMultiTimeframeResistanceDistance',
  'srMultiTimeframeSupportDistance',
  'trendlineResistanceDistance',
  'trendlineSupportDistance',
  'percentOfHigh',
  'percentOffHigh',
  'percentAboveHigh',
  'percentAboveLow',
  'percentBelowLow',
  'percentOfLow',
  'priceRangePercent',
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
/**
 * The conditions one field offers, in the order the panel lists them. One source for the
 * editor's dropdown and for the validation that has to agree with it.
 */
export const scannerFilterOperatorsFor = (
  field: ScannerFilterField,
): readonly ScannerFilterOperator[] => {
  if (field === 'candlestickPattern') return ['is'];
  if (field === 'atrPercent') return SCANNER_ATR_PERCENT_OPERATORS;
  if (isScannerNewExtremeField(field)) return SCANNER_NEW_EXTREME_OPERATORS;
  if (isScannerComparableIndicatorField(field)) return SCANNER_MOVING_AVERAGE_OPERATORS;
  if (isScannerTrendlineLevelField(field)) return SCANNER_TRENDLINE_OPERATORS;
  if (NUMERIC_FILTER_FIELDS.has(field)) return SCANNER_NUMERIC_OPERATORS;
  return SCANNER_TEXT_OPERATORS;
};

/**
 * Oscillators whose reading crosses a typed constant rather than another series -- "MACD level
 * crosses up 0", "RSI crosses down 30". An average crossing a fixed price is meaningless, so this
 * stays a short, explicit list rather than a property of every comparable indicator.
 */
const SCANNER_CONSTANT_CROSS_FIELDS: ReadonlySet<string> = new Set([
  'rsi',
  'macd',
  'atrPercent',
  'cci',
  'dmi',
  'stochastic',
  'stochasticRsi',
  'mfi',
]);

export const isScannerConstantCrossField = (field: ScannerFilterField): boolean =>
  SCANNER_CONSTANT_CROSS_FIELDS.has(field);

export interface ScannerFieldFilter {
  field: ScannerFilterField;
  operator: ScannerFilterOperator;
  value: string;
  /** Any selected candlestick pattern may match the latest bar of this filter's timeframe. */
  patterns?: ScannerCandlestickPattern[];
  /**
   * Several accepted values of one text field (sector), with `operator: 'is'` and an empty
   * `value`. A row matches when it equals any of them, ignoring case.
   */
  values?: string[];
  valueTo?: string;
  /** Indicator period, only for parameterized fields that expose a length. */
  length?: string;
  /** Second indicator period, used by moving-average cross filters. */
  length2?: string;
  /** Indicator timeframe, including Relative Volume. Defaults to 1D. */
  timeframe?: string;
  /** Lowest S/R Vol zone strength a row may answer with, 1-10. Defaults to 1. */
  minStrength?: string;
  /** Auto Trend Lines calculation settings, shared with the chart indicator. */
  trendlineOptions?: Partial<AutomaticTrendLineOptions>;
  /** S/R Vol zone calculation settings, shared with the chart's `sr-volume` study. */
  volumeZoneOptions?: Partial<VolumeZoneOptions>;
  /** VWAP anchor and band settings, shared with the chart's `vwap` study. Absent means Session. */
  vwapOptions?: Partial<ScannerVwapOptions>;
  /** Selected output plot for a multi-line source indicator. */
  line?: string;
  /** What a comparable indicator is measured against. Defaults to the typed `value`. */
  target?: ScannerFilterTarget;
  /** Period of the target, when the target is a parameterized average. */
  targetLength?: string;
  /** Which line of a multi-line target (band, cloud) to compare against. */
  targetLine?: string;
  /** Interval the target is read on, when it differs from the filter's own. Defaults to it. */
  targetTimeframe?: string;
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
  /** Which published ProScript study a signal filter screens, by `proscript_indicators.id`. */
  indicatorId?: string;
  /** That study's source fingerprint, so an edited study stops answering from the old one. */
  indicatorHash?: string;
  /** How recently the signal must have fired, in calendar days ending at the row's own `asOf`. */
  withinDays?: string;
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

/** The minimum tier a query reads; the snapshot carries every tier, so this only sizes the read. */
export interface ScannerVolumeLevelRequest {
  timeframe: ScannerVolumeLevelTier;
}

/**
 * One zone geometry a scan reads. Unlike the level request it has no timeframe, because a zone is
 * merged from all three at once -- the geometry is the only thing that distinguishes two answers.
 */
export interface ScannerVolumeZoneRequest {
  options?: VolumeZoneOptions;
}

export interface ScannerMultiTimeframeLevelRequest {
  period: number;
  timeframe: (typeof SNR_TIMEFRAMES)[number];
}

export interface ScannerTrendlineRequest {
  timeframe: ScannerIndicatorTimeframe;
  options?: AutomaticTrendLineOptions;
}

export interface ScannerSupertrendRequest {
  timeframe: ScannerIndicatorTimeframe;
}

/** One study the snapshot has to run, per source and interval. */
export interface ScannerProScriptSignalRequest {
  indicatorId: string;
  sourceHash: string;
  timeframe: ScannerProScriptSignalTimeframe;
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
  /** Daily snapshot candle time, keeping custom calendar windows aligned with this price. */
  asOf?: number;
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
  /** The company's home country, not where the row trades: every stock row is a US listing. */
  country?: string;
  listingType?: ScannerListingType;
  averageVolume10d?: number;
  averageVolume30d?: number;
  relativeVolume10d?: number;
  volatility?: number;
  gapPercent?: number;
  changeFromOpenPercent?: number;
  /** Session close minus open, in price units. */
  changeFromOpen?: number;
  /** Volume minus the previous daily bar's volume. */
  volumeChange?: number;
  volumeChangePercent?: number;
  /**
   * TradingView's `change|1W` / `change|1M`: the price against the close of the last completed
   * week or month before the one the row's bar falls in, in percent. Not the rolling
   * `performance1w` / `performance1m` (`Perf.W` / `Perf.1M`).
   */
  changePercent1w?: number;
  changePercent1m?: number;
  premarketChangePercent?: number;
  postmarketChangePercent?: number;
  premarketVolume?: number;
  postmarketVolume?: number;
  /** Latest pre-market trade, held through the regular session after the open. */
  premarketPrice?: number;
  premarketOpen?: number;
  premarketHigh?: number;
  premarketLow?: number;
  /** Pre-market price minus the previous session close, in price units. */
  premarketChange?: number;
  /** Pre-market price minus the pre-market open, in price units. */
  premarketChangeFromOpen?: number;
  premarketChangeFromOpenPercent?: number;
  /** Pre-market open against the previous session close, in percent. */
  premarketGapPercent?: number;
  /** Latest post-market trade. TradingView's post-market columns are empty during the regular session. */
  postmarketPrice?: number;
  postmarketOpen?: number;
  postmarketHigh?: number;
  postmarketLow?: number;
  /** Post-market change in price units, TradingView's `postmarket_change_abs`. */
  postmarketChange?: number;
  marketCap?: number;
  enterpriseValue?: number;
  floatShares?: number;
  sharesOutstanding?: number;
  floatSharesPercent?: number;
  employees?: number;
  peRatio?: number;
  pegRatio?: number;
  earningsYield?: number;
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
  bookValuePerShare?: number;
  revenuePerShare?: number;
  freeCashFlowPerShare?: number;
  operatingCashFlow?: number;
  investingCashFlow?: number;
  financingCashFlow?: number;
  freeCashFlow?: number;
  /** Positive, as TradingView shows it. */
  capitalExpenditures?: number;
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

/**
 * How much of the market the per-scan rebuilt conditions actually saw. Carried as numbers rather
 * than only as a prose warning so the UI can never present a knowingly partial result as complete.
 */
export interface ScannerLocalSeriesCoverage {
  candidates: number;
  evaluated: number;
  complete: boolean;
}

export interface ScannerResponse {
  rows: ScannerRow[];
  total: number;
  offset: number;
  limit: number;
  updatedAt: number;
  warnings: string[];
  /** Absent when no scan in this response rebuilt any condition. */
  localSeries?: ScannerLocalSeriesCoverage;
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

/** Largest first, so the compact formatter picks the biggest unit a value reaches. */
const SCANNER_NUMBER_SUFFIXES = [
  { suffix: 'T', exponent: 12 },
  { suffix: 'B', exponent: 9 },
  { suffix: 'M', exponent: 6 },
  { suffix: 'K', exponent: 3 },
] as const;

const SCANNER_NUMBER_SUFFIX_EXPONENTS: Record<string, number> = Object.fromEntries(
  SCANNER_NUMBER_SUFFIXES.map(({ suffix, exponent }) => [suffix, exponent]),
);

/** Mantissa, optional exponent, optional K/M/B/T suffix. */
const SCANNER_NUMBER_PATTERN = /^([+-]?(?:\d+(?:\.\d*)?|\.\d+))(?:e([+-]?\d+))?\s*([KMBT])?$/i;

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
  // The suffix moves the decimal point rather than multiplying a float, so "32.093K" is exactly
  // 32093: `32.093 * 1000` is 32093.000000000004 and would drop a row sitting on that bound.
  const exponent =
    Number(match[2] ?? 0) +
    (match[3] ? SCANNER_NUMBER_SUFFIX_EXPONENTS[match[3].toLocaleUpperCase()] : 0);
  const parsed = Number(`${match[1]}e${exponent}`);
  return Number.isFinite(parsed) ? parsed : null;
};

/**
 * The inverse of `parseScannerNumber` for large totals: "1000000000" becomes "1B" and
 * "2500000000000" becomes "2.5T". Text that is not a plain number of at least one thousand comes
 * back unchanged, as does any value whose compact form would not parse back to exactly the same
 * number, so rewriting a condition never changes what it matches.
 */
export const compactScannerNumber = (value: string): string => {
  const match = value.trim().replaceAll(',', '').match(SCANNER_NUMBER_PATTERN);
  // Already written with a suffix: the user's own notation stays.
  if (!match || match[3]) return value;
  const parsed = parseScannerNumber(value);
  if (parsed === null) return value;
  const unit = SCANNER_NUMBER_SUFFIXES.find(({ exponent }) => Math.abs(parsed) >= 10 ** exponent);
  if (!unit) return value;
  // 15 significant digits drop the division's float noise (61390.8 / 1000 is
  // 61.390800000000006); a value that needs more fails the round trip below and stays as typed.
  const mantissa = String(Number((parsed / 10 ** unit.exponent).toPrecision(15)));
  if (mantissa.includes('e')) return value;
  const compact = `${mantissa}${unit.suffix}`;
  return parseScannerNumber(compact) === parsed ? compact : value;
};

export function isScannerFieldFilterActive(filter: ScannerFieldFilter): boolean {
  if (filter.field === 'candlestickPattern') {
    return filter.operator === 'is' && (filter.patterns?.length ?? 0) > 0;
  }
  // Ahead of the text rule at the bottom: a list chip carries an empty `value` by design.
  if (filter.values !== undefined) {
    return filter.operator === 'is' && filter.values.length > 0;
  }
  if (isScannerExtremeDistanceField(filter.field) || isScannerPriceRangeField(filter.field)) {
    return isScannerExtremeDistanceFilterActive(filter);
  }
  if (filter.operator === 'missing') return true;
  if (isScannerMacdDivergenceField(filter.field)) {
    return (
      filter.operator === 'is' &&
      SCANNER_MACD_DIVERGENCE_SIGNALS.includes(filter.value as ScannerMacdDivergenceSignal)
    );
  }
  if (isScannerNewExtremeField(filter.field)) {
    return filter.operator === 'is' && isScannerExtremePeriod(filter.value);
  }
  if (isScannerProScriptSignalField(filter.field)) {
    return isScannerProScriptSignalFilterActive(filter);
  }
  if (isScannerSupertrendField(filter.field)) return isScannerSupertrendFilterActive(filter);
  if (isScannerCrossField(filter.field)) {
    return SCANNER_CROSS_DIRECTIONS.includes(filter.value as ScannerCrossDirection);
  }
  // Geometry that no longer parses stops the chip screening rather than screening something else.
  if (
    isScannerVolumeLevelField(filter.field) &&
    parseScannerVolumeZoneOptions(filter.volumeZoneOptions) === null
  ) {
    return false;
  }
  if (filter.field === 'vwap' && parseScannerVwapOptions(filter.vwapOptions) === null) {
    return false;
  }
  if (isScannerTrendlineLevelField(filter.field)) {
    if (parseScannerTrendlineOptions(filter.trendlineOptions) === null) return false;
    if (isScannerCrossOperator(filter.operator) || filter.operator === 'touches') return true;
    if (filter.operator === 'near') {
      const distance = parseScannerNumber(filter.value);
      return distance !== null && distance >= 0;
    }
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

/**
 * Distance and Price range bounds describe nonnegative percentages of positive price levels.
 * Only a distance below a level stops at 100%; a band can be wider than its own low.
 */
const isScannerExtremeDistanceFilterActive = (filter: ScannerFieldFilter): boolean => {
  if (!SCANNER_NUMERIC_OPERATORS.includes(filter.operator)) return false;
  if (filter.length !== undefined && !isScannerExtremePeriod(filter.length)) return false;
  const maximum =
    filter.field === 'percentOffHigh' || filter.field === 'percentBelowLow' ? 100 : Infinity;
  const value = parseScannerNumber(filter.value);
  if (value === null || value < 0 || value > maximum) return false;
  if (filter.operator !== 'between') return true;
  const valueTo = parseScannerNumber(filter.valueTo ?? '');
  return valueTo !== null && valueTo >= value && valueTo <= maximum;
};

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

/**
 * S/R Vol reads the chart's shared defaults and one merged level set, so every active chip asks
 * for the same work however its strength floor is set.
 */
export const collectScannerVolumeLevelRequests = (
  fieldFilters: readonly ScannerFieldFilter[] = [],
): ScannerVolumeLevelRequest[] =>
  fieldFilters.some(
    (filter) => isScannerVolumeLevelField(filter.field) && isScannerLevelFilterActive(filter),
  )
    ? [{ timeframe: SCANNER_DEFAULT_VOLUME_LEVEL_TIER }]
    : [];

/**
 * One request per distinct zone geometry the active chips name, whichever side asked for it.
 *
 * Both sides come out of the same zone set, so a resistance chip and a support chip on the same
 * settings are one piece of work; two different settings are two. Deduped by signature, which is
 * also the string the stored keys carry.
 */
export const collectScannerVolumeZoneRequests = (
  fieldFilters: readonly ScannerFieldFilter[] = [],
): ScannerVolumeZoneRequest[] => {
  const requests = new Map<string, ScannerVolumeZoneRequest>();
  for (const filter of fieldFilters) {
    if (!isScannerVolumeLevelField(filter.field) || !isScannerLevelFilterActive(filter)) continue;
    const options = parseScannerVolumeZoneOptions(filter.volumeZoneOptions);
    if (options === null) continue;
    const signature = scannerVolumeZoneOptionsSuffix(options);
    // The shipped geometry names the bare keys, which every row already carries, so it registers
    // nothing and is stored as an absent `options` the way an absent filter key reads.
    if (!requests.has(signature)) {
      requests.set(signature, signature === '' ? {} : { options });
    }
  }
  return [...requests.values()];
};

/** One shared calculation per lookback and source timeframe, regardless of the selected side. */
export const collectScannerMultiTimeframeLevelRequests = (
  fieldFilters: readonly ScannerFieldFilter[] = [],
): ScannerMultiTimeframeLevelRequest[] => {
  const requests = new Map<string, ScannerMultiTimeframeLevelRequest>();
  for (const filter of fieldFilters) {
    if (!isScannerMultiTimeframeLevelField(filter.field) || !isScannerLevelFilterActive(filter))
      continue;
    const period = parseScannerMultiTimeframePeriod(
      filter.length ?? SCANNER_MULTI_TIMEFRAME_PERIOD_DEFAULT,
    );
    const timeframe = filter.timeframe ?? '1D';
    if (period === null || (timeframe !== '1D' && timeframe !== '1W' && timeframe !== '1M'))
      continue;
    requests.set(`${period}:${timeframe}`, { period, timeframe });
  }
  return Array.from(requests.values());
};

/** Rebuild each timeframe and settings combination once, shared by both selected sides. */
export const collectScannerTrendlineRequests = (
  fieldFilters: readonly ScannerFieldFilter[] = [],
): ScannerTrendlineRequest[] => {
  const requests = new Map<string, ScannerTrendlineRequest>();
  for (const filter of fieldFilters) {
    if (!isScannerTrendlineLevelField(filter.field) || !isScannerLevelFilterActive(filter)) continue;
    const timeframe = scannerLevelTimeframe(filter);
    const options = parseScannerTrendlineOptions(filter.trendlineOptions);
    if (options === null) continue;
    const signature = scannerTrendlineOptionsSuffix(options);
    requests.set(`${timeframe}${signature}`, { timeframe, ...(signature ? { options } : {}) });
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

/**
 * A signal chip means something only once it names all four of its parts: which study, which of its
 * sources, which marker, and how far back. None of them has a safe default -- a study id cannot be
 * guessed, and a missing window would silently mean "ever".
 */
export function isScannerProScriptSignalFilterActive(filter: ScannerFieldFilter): boolean {
  if (!isScannerProScriptSignalField(filter.field) || filter.operator !== 'is') return false;
  if (!SCANNER_PROSCRIPT_SIGNALS.includes(filter.value as ScannerProScriptSignal)) return false;
  if (parseScannerProScriptIndicatorId(filter.indicatorId) === null) return false;
  if (parseScannerProScriptSourceHash(filter.indicatorHash) === null) return false;
  if (parseScannerProScriptWithinDays(filter.withinDays) === null) return false;
  return isScannerProScriptSignalTimeframe(
    filter.timeframe ?? SCANNER_DEFAULT_INDICATOR_TIMEFRAME,
  );
}

/**
 * The studies a query makes the snapshot responsible for, one entry per source and interval.
 *
 * Deduped on the signature rather than on the chip, because a Buy chip and a Sell chip on the same
 * study are one calculation that writes both keys.
 */
export const collectScannerProScriptSignalRequests = (
  fieldFilters: readonly ScannerFieldFilter[] = [],
): ScannerProScriptSignalRequest[] => {
  const requests = new Map<string, ScannerProScriptSignalRequest>();
  for (const filter of fieldFilters) {
    if (!isScannerProScriptSignalFilterActive(filter)) continue;
    const indicatorId = parseScannerProScriptIndicatorId(filter.indicatorId)!;
    const sourceHash = parseScannerProScriptSourceHash(filter.indicatorHash)!;
    const timeframe = (filter.timeframe ?? SCANNER_DEFAULT_INDICATOR_TIMEFRAME) as
      ScannerProScriptSignalTimeframe;
    requests.set(`${scannerProScriptSignature(indicatorId, sourceHash)}:${timeframe}`, {
      indicatorId,
      sourceHash,
      timeframe,
    });
  }
  return Array.from(requests.values());
};

/** Whether the snapshot has run this study here at all -- see `scannerProScriptReadyColumn`. */
export const hasScannerProScriptSignalValues = (
  row: ScannerRow,
  filter: ScannerFieldFilter,
): boolean => {
  const indicatorId = parseScannerProScriptIndicatorId(filter.indicatorId);
  const sourceHash = parseScannerProScriptSourceHash(filter.indicatorHash);
  if (indicatorId === null || sourceHash === null) return false;
  const timeframe = filter.timeframe ?? SCANNER_DEFAULT_INDICATOR_TIMEFRAME;
  return (
    row.technicals?.[scannerProScriptReadyColumn(indicatorId, sourceHash, timeframe)] === 1
  );
};

/** When the study last drew this marker here, as a bar time; undefined when it never did. */
export const resolveScannerProScriptSignalTime = (
  row: ScannerRow,
  filter: ScannerFieldFilter,
): number | undefined => {
  const indicatorId = parseScannerProScriptIndicatorId(filter.indicatorId);
  const sourceHash = parseScannerProScriptSourceHash(filter.indicatorHash);
  if (indicatorId === null || sourceHash === null) return undefined;
  const value = row.technicals?.[
    scannerProScriptSignalColumn(
      filter.value as ScannerProScriptSignal,
      indicatorId,
      sourceHash,
      filter.timeframe ?? SCANNER_DEFAULT_INDICATOR_TIMEFRAME,
    )
  ];
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined;
};

/**
 * Whether the study drew this marker inside the window the chip names.
 *
 * The window ends at one timestamp captured for the scan. Daily and weekly chips both count
 * elapsed calendar days, so an inactive symbol cannot keep an old signal inside its own window.
 * The row's daily `asOf` only bounds which signals its snapshot could have observed.
 */
const matchesScannerProScriptSignalFilter = (
  row: ScannerRow,
  filter: ScannerFieldFilter,
  scanTime: number,
): boolean => {
  if (!hasScannerProScriptSignalValues(row, filter)) return false;
  const firedAt = resolveScannerProScriptSignalTime(row, filter);
  if (firedAt === undefined) return false;
  const days = parseScannerProScriptWithinDays(filter.withinDays);
  if (days === null) return false;
  const asOf = row.asOf ?? 0;
  if (!Number.isFinite(scanTime) || scanTime <= 0 || !Number.isFinite(asOf) || asOf <= 0) {
    return false;
  }
  const from = scannerExtremeWindowStart(scanTime, `${days}D`);
  return from !== null && firedAt >= from && firedAt <= Math.min(scanTime, asOf);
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

/** Old rows expose only a base level; newer near scans compare every retained candidate. */
const nearestScannerTrendlineCandidate = (
  row: ScannerRow,
  filter: ScannerFieldFilter,
): number | undefined => {
  if (!isScannerTrendlineLevelField(filter.field)) return undefined;
  const technicals = row.technicals ?? {};
  const timeframe = scannerLevelTimeframe(filter);
  let hasCandidates = false;
  let nearest: number | undefined;
  for (let index = 0; index < AUTOMATIC_TREND_LINE_INPUT_LIMITS.maxLinesPerSide.max; index += 1) {
    const key = scannerTrendlineCandidateColumn(filter.field, timeframe, filter.trendlineOptions, index);
    if (!(key in technicals)) continue;
    hasCandidates = true;
    const candidate = technicals[key];
    if (!Number.isFinite(candidate)) continue;
    if (nearest === undefined || Math.abs(row.price - candidate) < Math.abs(row.price - nearest)) {
      nearest = candidate;
    }
  }
  return hasCandidates
    ? nearest
    : technicals[scannerTrendlineColumn(filter.field, timeframe, filter.trendlineOptions)];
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
  if (isScannerMultiTimeframeLevelField(filter.field)) {
    const period = parseScannerMultiTimeframePeriod(
      filter.length ?? SCANNER_MULTI_TIMEFRAME_PERIOD_DEFAULT,
    );
    if (period === null) return undefined;
    level =
      row.technicals?.[
        scannerMultiTimeframeLevelColumn(filter.field, period, scannerLevelTimeframe(filter))
      ];
  } else if (isScannerBreakLevelField(filter.field)) {
    const leftBars = parseScannerPivotBars(filter.length ?? SCANNER_PIVOT_BARS_DEFAULT);
    const rightBars = parseScannerPivotBars(filter.length2 ?? SCANNER_PIVOT_BARS_DEFAULT);
    if (leftBars === null || rightBars === null) return undefined;
    level =
      row.technicals?.[
        scannerLevelColumn(filter.field, leftBars, rightBars, scannerLevelTimeframe(filter))
      ];
  } else if (isScannerTrendlineLevelField(filter.field)) {
    level = filter.operator === 'near'
      ? nearestScannerTrendlineCandidate(row, filter)
      : row.technicals?.[
          scannerTrendlineColumn(filter.field, scannerLevelTimeframe(filter), filter.trendlineOptions)
        ];
  } else {
    level = resolveScannerVolumeLevel(row, filter)?.price;
  }
  if (typeof level !== 'number' || !Number.isFinite(level)) return undefined;
  if (!Number.isFinite(row.price) || row.price <= 0) return undefined;
  const distance = isScannerResistanceLevelField(filter.field)
    ? level - row.price
    : row.price - level;
  return (distance / row.price) * 100;
};

export interface ScannerVolumeLevel {
  price: number;
  /** The timeframes that independently found this zone; a legacy row names the one tier it read. */
  tiers: ScannerVolumeLevelTier[];
  /** The 1-10 strength of the zone, when the row carries it. */
  score?: number;
}

/**
 * The strongest S/R Vol zone on the chip's side, or nothing when it does not clear the floor.
 *
 * Strongest, not nearest. The nearest level is whatever price happens to be drifting toward,
 * and the old score could not tell a strong one from a weak one -- measured over 11 symbols it
 * ranked outcomes at AUC 0.498, a coin flip. The zone strength does rank (0.58), so the useful
 * question is how far price is from the level actually worth acting on.
 *
 * Rows written before the zone rework carry only the per-tier keys, so the tiers answer while a
 * version rebuild is still enriching the universe. Those rows quote the nearest level of the
 * strongest tier they have, which is the best the old snapshot can say.
 */
export const resolveScannerVolumeLevel = (
  row: ScannerRow,
  filter: ScannerFieldFilter,
): ScannerVolumeLevel | undefined => {
  if (!isScannerVolumeLevelField(filter.field)) return undefined;
  const floor = scannerVolumeLevelStrengthFloor(filter);
  const options = filter.volumeZoneOptions;
  const zonePrice = row.technicals?.[scannerVolumeZoneColumn(filter.field, options)];
  if (typeof zonePrice === 'number' && Number.isFinite(zonePrice)) {
    const zoneScore = row.technicals?.[scannerVolumeZoneScoreColumn(filter.field, options)];
    const score = typeof zoneScore === 'number' && Number.isFinite(zoneScore) ? zoneScore : undefined;
    if (score !== undefined && score < floor) return undefined;
    const mask = row.technicals?.[scannerVolumeZoneTierColumn(filter.field, options)];
    return {
      price: zonePrice,
      tiers: typeof mask === 'number' ? scannerVolumeLevelTiersFromMask(mask) : [],
      ...(score === undefined ? {} : { score }),
    };
  }

  // A dialled geometry answers from its own keys or not at all. Its ready marker is what
  // distinguishes "this geometry found no zone on this side" from "the sweep has not reached this
  // symbol yet", and neither case may fall through: the per-tier keys below hold the shipped
  // geometry's levels, so quoting them here would answer a question nobody asked.
  if (scannerVolumeZoneReadyColumn(options) !== null) return undefined;

  // Only a row written before the rework may answer from the per-tier keys, and a row carrying
  // either zone is not one -- it is a current row whose engine found no zone on this side, and
  // the honest answer there is none. Deciding on this side's key alone read a symbol with a
  // resistance zone and no support as legacy, and quoted a support the chart no longer draws.
  // The marker also identifies a completed calculation with no zones on either side.
  const rewritten =
    row.technicals?.SRVZOK === 1 ||
    SCANNER_VOLUME_LEVEL_FIELDS.some((field) => {
      const price = row.technicals?.[scannerVolumeZoneColumn(field)];
      return typeof price === 'number' && Number.isFinite(price);
    });
  if (rewritten) return undefined;

  const resistance = isScannerResistanceLevelField(filter.field);
  let nearest: ScannerVolumeLevel | undefined;
  for (const tier of scannerVolumeLevelTiersFrom(SCANNER_DEFAULT_VOLUME_LEVEL_TIER)) {
    const price = row.technicals?.[scannerVolumeLevelColumn(filter.field, tier)];
    if (typeof price !== 'number' || !Number.isFinite(price)) continue;
    if (nearest && (resistance ? price >= nearest.price : price <= nearest.price)) continue;
    const score = row.technicals?.[scannerVolumeLevelScoreColumn(filter.field, tier)];
    nearest = {
      price,
      tiers: [tier],
      ...(typeof score === 'number' && Number.isFinite(score) ? { score } : {}),
    };
  }
  // A legacy row's per-tier score is on the old, unrankable scale, so a floor above the default
  // cannot be honoured from it. Withholding the row is the honest answer until it is rewritten.
  if (nearest && floor > SCANNER_VOLUME_LEVEL_STRENGTH_DEFAULT) return undefined;
  return nearest;
};

/** The strength (`308` for `M8`) of the level the chip measured, for the table and its sort. */
export const resolveScannerVolumeLevelStrength = (
  row: ScannerRow,
  filter: ScannerFieldFilter,
): number | undefined => {
  const level = resolveScannerVolumeLevel(row, filter);
  return level?.score === undefined || level.tiers.length === 0
    ? undefined
    : scannerVolumeLevelStrength(level.tiers, level.score);
};

/**
 * The window's high or low as the snapshot stored it. Absent -- rather than zero -- when the
 * series does not reach back that far, so a listing six months old cannot answer a 52-week
 * screen with a number nothing backs. Zero and negative levels are refused for the same reason:
 * every reading below divides by this.
 */
export const resolveScannerExtremeLevel = (
  row: ScannerRow,
  field: ScannerOneSidedExtremeField,
  period: ScannerExtremePeriod,
): number | undefined => {
  const level = row.technicals?.[scannerExtremeColumn(SCANNER_EXTREME_SIDES[field], period)];
  return typeof level === 'number' && Number.isFinite(level) && level > 0 ? level : undefined;
};

/**
 * The window's band as a percentage of its low: (high - low) / low x 100. Both levels are the
 * stored daily wicks New high and New low read, the current daily candle included. The reading is
 * absent wherever either side is, and a pair whose high sits below its low is refused rather than
 * read as a negative band.
 */
export const resolveScannerPriceRange = (
  row: ScannerRow,
  period: ScannerExtremePeriod,
): number | undefined => {
  const high = row.technicals?.[scannerExtremeColumn('high', period)];
  const low = row.technicals?.[scannerExtremeColumn('low', period)];
  if (typeof high !== 'number' || typeof low !== 'number') return undefined;
  if (!Number.isFinite(high) || !Number.isFinite(low) || low <= 0 || high < low) return undefined;
  return ((high - low) / low) * 100;
};

/** The window a distance chip reads, defaulting to the 52 weeks the panel opens on. */
export const scannerExtremePeriodOf = (filter: ScannerFieldFilter): ScannerExtremePeriod => {
  const period = isScannerNewExtremeField(filter.field) ? filter.value : filter.length;
  return isScannerExtremePeriod(period) ? period : SCANNER_DEFAULT_EXTREME_PERIOD;
};

/**
 * Whether the row carries the stored levels an extreme chip reads -- both sides for a Price range.
 * Without them the row is unevaluated rather than a non-match: its history does not reach back
 * that far, or the scan has not loaded that window yet.
 */
export const hasScannerExtremeLevels = (row: ScannerRow, filter: ScannerFieldFilter): boolean => {
  const period = scannerExtremePeriodOf(filter);
  if (isScannerPriceRangeField(filter.field)) {
    return resolveScannerPriceRange(row, period) !== undefined;
  }
  return (
    (isScannerNewExtremeField(filter.field) || isScannerExtremeDistanceField(filter.field)) &&
    resolveScannerExtremeLevel(row, filter.field, period) !== undefined
  );
};

/** The windows of the applied Price range chips, once each, in chip order. */
export const scannerPriceRangePeriods = (
  fieldFilters: readonly ScannerFieldFilter[] = [],
): ScannerExtremePeriod[] => [
  ...new Set(
    fieldFilters
      .filter(
        (filter) => isScannerPriceRangeField(filter.field) && isScannerFieldFilterActive(filter),
      )
      .map(scannerExtremePeriodOf),
  ),
];

/** Periods absent from the snapshot, deduplicated so the service reads each window only once. */
export const collectScannerCustomExtremePeriods = (
  filters: readonly ScannerFieldFilter[] = [],
): ScannerExtremePeriod[] => [
  ...new Set(
    filters
      .filter((filter) => isScannerExtremeField(filter.field) && isScannerFieldFilterActive(filter))
      .map(scannerExtremePeriodOf)
      .filter((period) => !isScannerPrecomputedExtremePeriod(period)),
  ),
];

/**
 * Where the last price sits inside the window, as a percentage. All readings come off the
 * one stored level, so they can never disagree about where the high is -- only about how to say
 * it. `% of` is the price as a share of the extreme (100 = sitting on the 52-week high); `% off`
 * and `% above` are the gap from it, and are zero at the extreme.
 *
 * The close is the reading, not the bar's own high: "how far is this from its high" is a
 * question about the price, and reading the bar's high would answer it with 0% on any day the
 * high was touched intraday and given straight back.
 */
export const resolveScannerExtremeDistance = (
  row: ScannerRow,
  filter: ScannerFieldFilter,
): number | undefined => {
  if (!isScannerExtremeDistanceField(filter.field)) return undefined;
  const level = resolveScannerExtremeLevel(row, filter.field, scannerExtremePeriodOf(filter));
  if (level === undefined) return undefined;
  if (!Number.isFinite(row.price) || row.price <= 0) return undefined;
  if (filter.field === 'percentOffHigh' || filter.field === 'percentBelowLow') {
    return ((level - row.price) / level) * 100;
  }
  if (filter.field === 'percentAboveLow' || filter.field === 'percentAboveHigh') {
    return ((row.price - level) / level) * 100;
  }
  return (row.price / level) * 100;
};

/** Floating-point slack for an equality that is really "the bar reached the stored level". */
const SCANNER_EXTREME_EPSILON = 1e-9;

const matchesScannerExtremeDistance = (row: ScannerRow, filter: ScannerFieldFilter): boolean => {
  const distance = resolveScannerExtremeDistance(row, filter);
  return distance !== undefined && matchesScannerExtremePercentage(distance, filter);
};

const matchesScannerPriceRange = (row: ScannerRow, filter: ScannerFieldFilter): boolean => {
  const range = resolveScannerPriceRange(row, scannerExtremePeriodOf(filter));
  return range !== undefined && matchesScannerExtremePercentage(range, filter);
};

/** Avoid losing a percentage boundary solely to floating-point division noise. */
const matchesScannerExtremePercentage = (reading: number, filter: ScannerFieldFilter): boolean => {
  const value = parseScannerNumber(filter.value);
  if (value === null) return false;
  const compare = (boundary: number): number => {
    const difference = reading - boundary;
    return Math.abs(difference) <= SCANNER_EXTREME_EPSILON ? 0 : difference;
  };
  const difference = compare(value);
  if (filter.operator === 'gt') return difference > 0;
  if (filter.operator === 'gte') return difference >= 0;
  if (filter.operator === 'lt') return difference < 0;
  if (filter.operator === 'lte') return difference <= 0;
  if (filter.operator === 'eq') return difference === 0;
  const valueTo = parseScannerNumber(filter.valueTo ?? '');
  return filter.operator === 'between' && valueTo !== null && difference >= 0 && compare(valueTo) <= 0;
};

/**
 * The stored level already includes the bar being screened, so a symbol printing a new high sits
 * exactly on it and this is an equality in all but floating-point noise.
 *
 * It reads the bar's own high where the distance fields read the close, and that is the
 * difference between the two questions: a new high is an event the bar either printed or did
 * not, and a stock that traded through its 52-week high and closed under it still made one.
 */
const matchesScannerNewExtreme = (row: ScannerRow, filter: ScannerFieldFilter): boolean => {
  if (!isScannerNewExtremeField(filter.field)) return false;
  if (!isScannerExtremePeriod(filter.value)) return false;
  const level = resolveScannerExtremeLevel(row, filter.field, filter.value);
  if (level === undefined) return false;
  if (filter.field === 'newHigh') {
    return Number.isFinite(row.high) && row.high >= level * (1 - SCANNER_EXTREME_EPSILON);
  }
  return (
    Number.isFinite(row.low) && row.low > 0 && row.low <= level * (1 + SCANNER_EXTREME_EPSILON)
  );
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
  const line =
    row.technicals?.[scannerTrendlineColumn(filter.field, timeframe, filter.trendlineOptions)];
  const previousDifference =
    row.technicals?.[scannerTrendlinePreviousColumn(filter.field, timeframe, filter.trendlineOptions)];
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
 * The same filters without the halves that still need locally rebuilt values, for the pass that
 * picks which rows are worth fetching bars for. Slopes lose their extra condition; pivot S/R and
 * trend-line filters have nothing left once their rebuilt values are gone, so they drop.
 *
 * Everything else stays, and that matters: Supertrend, the MACD pivot divergence and the
 * volume-scored S/R levels are precomputed into the snapshot and are already on the row before this
 * pass runs. Stripping them anyway -- as this did while they were still rebuilt per scan -- inflates
 * the candidate count and lets the traded-value cap fill its budget with rows chosen without those
 * conditions applied, so a scan could drop rows that would have survived.
 *
 * Published ProScript studies are the exception among the precomputed conditions, for the same
 * reason trend lines are: their values exist only once a sweep has run, and the count of rows still
 * missing them is what *asks* for that sweep. Left in, the condition matches nothing on a study
 * registered a moment ago, the candidate set is empty, nothing is reported as pending, no sweep is
 * ever claimed -- and the study stays dark for good while its filter looks perfectly valid. That
 * failure has shipped here three times already; this is the fourth shape of it.
 */
export const stripScannerLocalFilters = (
  fieldFilters: readonly ScannerFieldFilter[] = [],
): ScannerFieldFilter[] =>
  stripScannerSlopes(fieldFilters).filter(
    (filter) =>
      !isScannerBreakLevelField(filter.field) &&
      !isScannerMultiTimeframeLevelField(filter.field) &&
      !isScannerProScriptSignalField(filter.field) &&
      !isScannerTrendlineLevelField(filter.field),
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
  if (filter.field === 'candlestickPattern') {
    return `${filter.field}:${scannerLevelTimeframe(filter)}`;
  }
  if (isScannerProScriptSignalField(filter.field)) {
    // No source hash: refreshing a chip's fingerprint after its study was edited must edit that
    // chip, not leave the stale one behind and open a second one beside it. Buy and Sell on one
    // study stay separate because the value is part of the identity here.
    return [
      filter.field,
      filter.indicatorId ?? '',
      filter.value,
      filter.timeframe ?? SCANNER_DEFAULT_INDICATOR_TIMEFRAME,
    ].join(':');
  }
  if (isScannerMacdDivergenceField(filter.field)) {
    return `${filter.field}:${scannerLevelTimeframe(filter)}`;
  }
  if (isScannerSupertrendField(filter.field)) {
    const timeframe = filter.allTimeframes
      ? 'all'
      : (filter.timeframe ?? SCANNER_DEFAULT_INDICATOR_TIMEFRAME);
    return `${filter.field}:${timeframe}`;
  }
  if (isScannerMultiTimeframeLevelField(filter.field)) {
    return [
      filter.field,
      filter.length ?? SCANNER_MULTI_TIMEFRAME_PERIOD_DEFAULT,
      scannerLevelTimeframe(filter),
    ].join(':');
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
  if (isScannerTrendlineLevelField(filter.field)) {
    return `${filter.field}:${scannerLevelTimeframe(filter)}${scannerTrendlineOptionsSuffix(filter.trendlineOptions)}`;
  }
  if (isScannerVolumeLevelField(filter.field)) {
    return [filter.field, scannerVolumeLevelStrengthFloor(filter)].join(':');
  }
  if (isScannerTimeframePercentField(filter.field)) {
    // A daily chip and a weekly chip are different conditions; the timeframe keeps them apart.
    return `${filter.field}:${filter.timeframe ?? SCANNER_DEFAULT_INDICATOR_TIMEFRAME}`;
  }
  if (isScannerExtremeDistanceField(filter.field) || isScannerPriceRangeField(filter.field)) {
    // Legacy ratio chips can become the same offset field as a complementary bound. Keep both
    // constraints distinct when editing; only identical percentage conditions are duplicates.
    // Price range chips on two windows are two conditions for the same reason.
    return [
      filter.field,
      filter.length ?? SCANNER_DEFAULT_EXTREME_PERIOD,
      filter.operator,
      parseScannerNumber(filter.value),
      filter.operator === 'between' ? parseScannerNumber(filter.valueTo ?? '') : '',
    ].join(':');
  }
  if (!isScannerIndicatorField(filter.field)) return filter.field;
  if (isScannerCrossField(filter.field)) {
    const fastLength = filter.length || SCANNER_INDICATOR_DEFAULT_LENGTH[filter.field];
    const slowLength = filter.length2 || SCANNER_CROSS_DEFAULT_SLOW_LENGTH;
    return `${filter.field}:${fastLength}:${slowLength}:${filter.timeframe || SCANNER_DEFAULT_INDICATOR_TIMEFRAME}`;
  }
  const target = scannerFilterTargetColumn(filter);
  const vwapOptions =
    filter.field === 'vwap' ? resolveScannerVwapOptions(filter.vwapOptions) : undefined;
  return [
    filter.field,
    // The anchor rides in the column. A band's width is no column at all, so it is spelled out:
    // two chips that differ only by their multiplier are two conditions, not one. A chip on the
    // average itself keeps the bare identity every saved Session chip already has.
    vwapOptions
      ? scannerVwapColumn(vwapOptions.anchor, 'average', filter.timeframe)
      : scannerIndicatorColumn(filter.field, filter.length, filter.timeframe, 0, filter.line),
    ...(vwapOptions && isScannerVwapBandLine(filter.line)
      ? [`${filter.line}@${vwapOptions.bandsMode}*${vwapOptions.bandMultiplier}`]
      : []),
    ...(target ? [target] : []),
    // Two chips may screen the same column, one of them on its slope. Keeping the slope in
    // the identity stops the deduplication from swallowing the second condition.
    ...(isScannerSlopeFilterActive(filter) ? [`@${filter.slopeLookback}`] : []),
  ].join(':');
}

const SCANNER_LEVEL_SORT_PREFIX = 'level:';

/** Stable sort key for one parameterized S/R table column. */
export const scannerLevelSort = (filter: ScannerFieldFilter): ScannerLevelSort =>
  `${SCANNER_LEVEL_SORT_PREFIX}${scannerFilterIdentity(filter)}`;

/** Reconnects a level sort key to the active filter that calculates its displayed distance. */
export const scannerSortLevelFilter = (
  sort: string,
  fieldFilters: readonly ScannerFieldFilter[] = [],
): ScannerFieldFilter | undefined => {
  if (!sort.startsWith(SCANNER_LEVEL_SORT_PREFIX)) return undefined;
  const identity = sort.slice(SCANNER_LEVEL_SORT_PREFIX.length);
  return fieldFilters.find(
    (filter) => isScannerLevelFilterActive(filter) && scannerFilterIdentity(filter) === identity,
  );
};

const SCANNER_LEVEL_STRENGTH_SORT_PREFIX = 'levelStrength:';

/** Sort key of the strength column an S/R Vol chip adds beside its distance. */
export const scannerVolumeLevelStrengthSort = (
  filter: ScannerFieldFilter,
): ScannerLevelStrengthSort =>
  `${SCANNER_LEVEL_STRENGTH_SORT_PREFIX}${scannerFilterIdentity(filter)}`;

/** Reconnects a strength sort key to the active S/R Vol chip whose level it rates. */
export const scannerSortVolumeLevelStrengthFilter = (
  sort: string,
  fieldFilters: readonly ScannerFieldFilter[] = [],
): ScannerFieldFilter | undefined => {
  if (!sort.startsWith(SCANNER_LEVEL_STRENGTH_SORT_PREFIX)) return undefined;
  const identity = sort.slice(SCANNER_LEVEL_STRENGTH_SORT_PREFIX.length);
  return fieldFilters.find(
    (filter) =>
      isScannerVolumeLevelField(filter.field) &&
      isScannerLevelFilterActive(filter) &&
      scannerFilterIdentity(filter) === identity,
  );
};

/** Runtime boundary shared by URL parsing, saved presets, and the scanner service. */
export const isScannerSort = (
  value: unknown,
  fieldFilters: readonly ScannerFieldFilter[] = [],
): value is ScannerSort => {
  if (typeof value !== 'string') return false;
  if (isScannerSortKey(value)) return true;
  const percentColumn = scannerSortTimeframePercentColumn(value);
  if (
    percentColumn &&
    fieldFilters.some(
      (filter) =>
        isScannerFieldFilterActive(filter) &&
        scannerTimeframePercentColumn(filter.field, filter.timeframe) === percentColumn,
    )
  ) {
    return true;
  }
  // A custom window's levels exist only in a scan whose chip names that window.
  const priceRangePeriod = parseScannerPriceRangeColumn(value);
  if (priceRangePeriod && scannerPriceRangePeriods(fieldFilters).includes(priceRangePeriod)) {
    return true;
  }
  const supertrendTimeframe = scannerSortSupertrendAgeTimeframe(value);
  if (
    supertrendTimeframe &&
    fieldFilters.some(
      (filter) =>
        isScannerSupertrendFilterActive(filter) &&
        scannerSupertrendTimeframes(filter).includes(supertrendTimeframe),
    )
  ) {
    return true;
  }
  return (
    scannerSortLevelFilter(value, fieldFilters) !== undefined ||
    scannerSortVolumeLevelStrengthFilter(value, fieldFilters) !== undefined
  );
};

/** Drops a computed sort when its column-producing filter was removed or edited. */
export const normalizeScannerSort = (filters: ScannerFilterState): ScannerFilterState =>
  isScannerSort(filters.sort, filters.fieldFilters)
    ? filters
    : { ...filters, sort: 'quoteVolume', direction: 'desc' };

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
    (candidate.targetTimeframe === undefined || typeof candidate.targetTimeframe === 'string') &&
    (candidate.trendAge === undefined || typeof candidate.trendAge === 'string') &&
    (candidate.allTimeframes === undefined || typeof candidate.allTimeframes === 'boolean');
  if (!hasValidShape) return false;
  if (candidate.patterns !== undefined && candidate.field !== 'candlestickPattern') return false;
  if (candidate.values !== undefined) {
    // The checklist's shape and nothing else. The names are not checked against a fixed list:
    // they are the provider's vocabulary, and one renamed sector must not take down every saved
    // screen holding the chip, which is what a rejected filter does to its preset.
    const allowedKeys = new Set(['field', 'operator', 'value', 'values']);
    return (
      isScannerMultiValueField(candidate.field as ScannerFilterField) &&
      Object.keys(candidate).every((key) => allowedKeys.has(key)) &&
      candidate.operator === 'is' &&
      candidate.value === '' &&
      Array.isArray(candidate.values) &&
      candidate.values.length <= SCANNER_FILTER_VALUES_LIMIT &&
      candidate.values.every(
        (entry) =>
          typeof entry === 'string' &&
          entry.trim().length > 0 &&
          entry.length <= SCANNER_FILTER_VALUE_MAX_LENGTH,
      ) &&
      new Set(candidate.values.map((entry) => entry.trim().toLocaleLowerCase())).size ===
        candidate.values.length
    );
  }
  if (candidate.field === 'candlestickPattern') {
    const allowedKeys = new Set(['field', 'operator', 'value', 'patterns', 'timeframe']);
    return (
      Object.keys(candidate).every((key) => allowedKeys.has(key)) &&
      candidate.operator === 'is' &&
      candidate.value === '' &&
      (candidate.timeframe === undefined ||
        SCANNER_CANDLESTICK_TIMEFRAMES.includes(candidate.timeframe as ScannerIndicatorTimeframe)) &&
      (candidate.patterns === undefined ||
        (Array.isArray(candidate.patterns) &&
          candidate.patterns.length <= SCANNER_CANDLESTICK_PATTERNS.length &&
          candidate.patterns.every(isScannerCandlestickPattern) &&
          new Set(candidate.patterns).size === candidate.patterns.length))
    );
  }
  if (!isScannerSlopedFilter(candidate)) return false;
  const field = candidate.field as ScannerFilterField;
  if (
    candidate.trendlineOptions !== undefined &&
    (!isScannerTrendlineLevelField(field) ||
      parseScannerTrendlineOptions(candidate.trendlineOptions) === null)
  ) return false;
  // Only the S/R Vol fields are rated, so only they may carry a strength floor.
  if (
    candidate.minStrength !== undefined &&
    !(isScannerVolumeLevelField(field) && isScannerVolumeLevelStrength(candidate.minStrength))
  )
    return false;
  if (
    candidate.volumeZoneOptions !== undefined &&
    (!isScannerVolumeLevelField(field) ||
      parseScannerVolumeZoneOptions(candidate.volumeZoneOptions) === null)
  ) return false;
  // Only guarded when present: a saved VWAP chip from before the settings existed carries none,
  // and refusing it would drop every saved preset holding one (`isScannerFilterState`).
  if (
    candidate.vwapOptions !== undefined &&
    (field !== 'vwap' || parseScannerVwapOptions(candidate.vwapOptions) === null)
  )
    return false;
  if (candidate.operator === 'near' || candidate.operator === 'touches') {
    if (!isScannerTrendlineLevelField(field) || candidate.valueTo !== undefined) return false;
    if (candidate.operator === 'near' && candidate.value?.trim()) {
      const distance = parseScannerNumber(candidate.value);
      if (distance === null || distance < 0) return false;
    }
  }
  if (candidate.operator === 'missing' && field !== 'analystRating') return false;
  if (
    (candidate.indicatorId !== undefined ||
      candidate.indicatorHash !== undefined ||
      candidate.withinDays !== undefined) &&
    !isScannerProScriptSignalField(field)
  )
    return false;
  if (isScannerProScriptSignalField(field)) {
    if (
      candidate.length !== undefined ||
      candidate.length2 !== undefined ||
      candidate.line !== undefined ||
      candidate.target !== undefined ||
      candidate.targetLength !== undefined ||
      candidate.targetLine !== undefined ||
      candidate.targetTimeframe !== undefined ||
      candidate.slopeOperator !== undefined ||
      candidate.slopeLookback !== undefined ||
      candidate.slopeValue !== undefined ||
      candidate.slopeValueTo !== undefined ||
      candidate.trendAge !== undefined ||
      candidate.allTimeframes !== undefined ||
      candidate.valueTo !== undefined
    )
      return false;
    if (candidate.timeframe !== undefined && !isScannerProScriptSignalTimeframe(candidate.timeframe))
      return false;
    return (
      candidate.operator === 'is' &&
      SCANNER_PROSCRIPT_SIGNALS.includes(candidate.value as ScannerProScriptSignal) &&
      parseScannerProScriptIndicatorId(candidate.indicatorId) !== null &&
      parseScannerProScriptSourceHash(candidate.indicatorHash) !== null &&
      parseScannerProScriptWithinDays(candidate.withinDays) !== null
    );
  }
  if (isScannerMacdDivergenceField(field)) {
    if (
      candidate.length !== undefined ||
      candidate.length2 !== undefined ||
      candidate.line !== undefined ||
      candidate.target !== undefined ||
      candidate.targetLength !== undefined ||
      candidate.targetLine !== undefined ||
      candidate.targetTimeframe !== undefined ||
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
      candidate.targetTimeframe !== undefined ||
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
  } else if (isScannerMultiTimeframeLevelField(field)) {
    if (
      candidate.length !== undefined &&
      (typeof candidate.length !== 'string' ||
        parseScannerMultiTimeframePeriod(candidate.length) === null)
    )
      return false;
    if (candidate.length2 !== undefined || candidate.line !== undefined) return false;
    if (
      candidate.timeframe !== undefined &&
      candidate.timeframe !== '1D' &&
      candidate.timeframe !== '1W' &&
      candidate.timeframe !== '1M'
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
    // Trend-line geometry lives in its own settings object; neither level uses indicator lengths.
    if (
      candidate.length !== undefined ||
      candidate.length2 !== undefined ||
      candidate.line !== undefined
    )
      return false;
    // An S/R Vol zone is derived from all three timeframes at once, so the chip has no timeframe
    // of its own any more. Saved chips still carry one, and every value the field has ever
    // offered stays readable: `scannerVolumeLevelStrengthFloor` reads a tier as the strength
    // floor it stood for and anything else as no floor at all. Refusing the intraday values the
    // field accepted before the tiers existed would not screen anything out -- it would delete
    // the chip, and with it any saved preset holding one, because `isScannerFilterState` requires
    // every filter to validate.
    if (
      candidate.timeframe !== undefined &&
      !SCANNER_INDICATOR_TIMEFRAMES.includes(candidate.timeframe as ScannerIndicatorTimeframe)
    )
      return false;
  } else if (isScannerExtremeDistanceField(field) || isScannerPriceRangeField(field)) {
    // The window is a parameter, not a timeframe. These are wall-clock windows, so the scan's
    // own interval never changes what "52 weeks" measures and a timeframe here would be a lie.
    if (candidate.length !== undefined && !isScannerExtremePeriod(candidate.length)) return false;
    if (
      candidate.length2 !== undefined ||
      candidate.timeframe !== undefined ||
      candidate.line !== undefined
    )
      return false;
  } else if (isScannerTimeframePercentField(field)) {
    // Change % and Gap % take no indicator parameters, only the timeframe of the scan column.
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
  if (isScannerNewExtremeField(field)) {
    // The window rides in `value` because it is the whole condition -- there is no second number
    // to type, exactly as the reference screener presents it.
    return (
      candidate.operator === 'is' &&
      isScannerExtremePeriod(candidate.value) &&
      candidate.valueTo === undefined &&
      candidate.target === undefined &&
      candidate.targetLength === undefined &&
      candidate.targetLine === undefined &&
      candidate.targetTimeframe === undefined
    );
  }
  if (!isScannerTargetedFilter(candidate)) return false;
  if (isScannerExtremeDistanceField(field) || isScannerPriceRangeField(field)) {
    return isScannerExtremeDistanceFilterActive(candidate as ScannerFieldFilter);
  }
  // The panel's own list is the whole rule, so a query cannot reach a condition the editor
  // never offers -- an ATR % crossover, say, which the reference screener does not have either.
  // `missing` survived the guard above only for the one field that offers it.
  const operator = candidate.operator as ScannerFilterOperator;
  return operator === 'missing' || scannerFilterOperatorsFor(field).includes(operator);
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
    // The field's own list, not the whole catalog: a hand-written query must not compare an
    // RSI to a Bollinger band the panel never offered.
    if (!comparableIndicator || !scannerFilterTargetsFor(field).includes(target)) return false;
    const lengths = SCANNER_TARGET_LENGTHS[target];
    if (candidate.targetLength !== undefined && !lengths?.includes(candidate.targetLength))
      return false;
    const lines = SCANNER_TARGET_LINES[target];
    if (candidate.targetLine !== undefined && !lines?.includes(candidate.targetLine)) return false;
  } else if (
    candidate.targetLength !== undefined ||
    candidate.targetLine !== undefined ||
    candidate.targetTimeframe !== undefined
  ) {
    return false;
  }
  if (candidate.targetTimeframe !== undefined) {
    // Only an indicator target has an interval of its own; a bar price rides the filter's.
    if (target === undefined || !isScannerIndicatorTarget(target)) return false;
    if (
      !SCANNER_INDICATOR_TIMEFRAMES.includes(
        candidate.targetTimeframe as ScannerIndicatorTimeframe,
      )
    )
      return false;
  }
  const operator = candidate.operator as ScannerFilterOperator;
  const comparesSeries = target !== undefined && target !== 'value';
  if (isScannerPercentOperator(operator) && !comparesSeries) return false;
  // A cross needs a second reading. For a comparable indicator that is the chosen target; for a
  // trend line it is price against the line itself; and an oscillator may cross a typed level.
  if (
    isScannerCrossOperator(operator) &&
    !comparesSeries &&
    !isScannerTrendlineLevelField(field) &&
    !isScannerConstantCrossField(field)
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
  const activeCandlestickFilters = new Set<string>();
  const activeMacdDivergenceFilters = new Set<string>();
  const activeSupertrendFilters = new Set<string>();
  const activeExtremeFilters = new Set<string>();
  const dynamicIndicatorColumns = new Set<string>();
  for (const candidate of values) {
    if (!isScannerFieldFilter(candidate)) continue;
    if (candidate.field === 'candlestickPattern') {
      const identity = scannerFilterIdentity(candidate);
      if (activeCandlestickFilters.has(identity)) continue;
      activeCandlestickFilters.add(identity);
    }
    if (
      (isScannerExtremeDistanceField(candidate.field) ||
        isScannerPriceRangeField(candidate.field)) &&
      isScannerFieldFilterActive(candidate)
    ) {
      const identity = scannerFilterIdentity(candidate);
      if (activeExtremeFilters.has(identity)) continue;
      activeExtremeFilters.add(identity);
    }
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

/** A scan request that cannot be applied as written. `/api/scanner` answers it with a 400. */
export class ScannerQueryError extends Error {}

/** The price, change and volume bounds that predate field filters. Empty means no bound. */
export const SCANNER_LEGACY_BOUND_KEYS = [
  'minPrice',
  'maxPrice',
  'minChange',
  'maxChange',
  'minVolume',
  'maxVolume',
] as const;

export type ScannerLegacyBoundKey = (typeof SCANNER_LEGACY_BOUND_KEYS)[number];

const SCANNER_NUMBER_GRAMMAR = 'Use digits with an optional K, M, B or T suffix, such as 2.5B.';

/** Why a legacy bound cannot be read, or null. The scan skips a bound it cannot parse. */
export const scannerLegacyBoundError = (key: ScannerLegacyBoundKey, value: string): string | null =>
  value.trim() && parseScannerNumber(value) === null
    ? `${key} ${JSON.stringify(value)} is not a number. ${SCANNER_NUMBER_GRAMMAR}`
    : null;

/**
 * Why a filter that passed `isScannerFieldFilter` would not screen what it says, or null when it
 * would. The scan treats a condition it cannot read as inactive, which passes every row; a
 * Between whose To does not parse matches no row and an Outside every row; and a percentage
 * band whose To does not parse is open-ended. Every boundary that accepts a scan refuses these
 * instead: MCP `scan_market`, `/api/scanner`, its export and the scanner service. `label` names
 * the filter in the message, such as `filters[2]`.
 */
export const scannerFieldFilterError = (filter: ScannerFieldFilter, label: string): string | null => {
  if (!isScannerFieldFilterActive(filter)) {
    // A slope can stand alone, with no main value. A main value that is present but unreadable
    // is still refused, or the chip would screen the slope alone.
    if (isScannerSlopeFilterActive(filter) && !filter.value.trim()) return null;
    const readsNumber =
      isScannerPercentOperator(filter.operator) ||
      ((filter.target ?? 'value') === 'value' && SCANNER_NUMERIC_FILTER_FIELD_SET.has(filter.field));
    if (readsNumber && filter.value.trim() && parseScannerNumber(filter.value) === null) {
      return `${label} has no active condition: value ${JSON.stringify(filter.value)} is not a number. ${SCANNER_NUMBER_GRAMMAR}`;
    }
    if (SCANNER_DATE_FILTER_FIELD_SET.has(filter.field) && filter.value.trim()) {
      return `${label} has no active condition: value ${JSON.stringify(filter.value)} is not a date.`;
    }
    return `${label} has no active condition. Provide a valid value or slope condition.`;
  }
  if (isScannerRangeOperator(filter.operator)) {
    const upper = SCANNER_DATE_FILTER_FIELD_SET.has(filter.field)
      ? Date.parse(filter.valueTo ?? '')
      : parseScannerNumber(filter.valueTo ?? '');
    if (upper === null || !Number.isFinite(upper)) {
      return `${label}.valueTo is required for ${filter.operator} and must be a valid bound.`;
    }
  }
  if (
    isScannerPercentOperator(filter.operator) &&
    filter.valueTo?.trim() &&
    parseScannerNumber(filter.valueTo) === null
  ) {
    return `${label}.valueTo ${JSON.stringify(filter.valueTo)} is not a number. Leave it empty for an open-ended band.`;
  }
  return null;
};

/**
 * The first legacy bound or filter of a state the scan could not apply as written, or null.
 * Expects a state whose filters already passed `isScannerFieldFilter`.
 */
export const scannerFilterStateError = (
  state: Pick<ScannerFilterState, ScannerLegacyBoundKey | 'fieldFilters'>,
): string | null => {
  for (const key of SCANNER_LEGACY_BOUND_KEYS) {
    const error = scannerLegacyBoundError(key, state[key]);
    if (error) return error;
  }
  for (const [index, filter] of (state.fieldFilters ?? []).entries()) {
    const error = scannerFieldFilterError(filter, `filters[${index}]`);
    if (error) return error;
  }
  return null;
};

const parseFieldFilters = (value: string | null): ScannerFieldFilter[] => {
  if (!value) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    parsed = undefined;
  }
  if (!Array.isArray(parsed)) {
    throw new ScannerQueryError('filters must be a JSON array of filter objects.');
  }
  const invalid = parsed.findIndex((filter) => !isScannerFieldFilter(filter));
  if (invalid !== -1) {
    throw new ScannerQueryError(
      `filters[${invalid}] is not a valid scanner filter. Check its field, operator and settings.`,
    );
  }
  return parsed;
};

/** Throws `ScannerQueryError` for a filter or bound the scan would otherwise widen or empty on. */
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
  const requestedFilters = parseFieldFilters(searchParams.get('filters'));
  const bounds = Object.fromEntries(
    SCANNER_LEGACY_BOUND_KEYS.map((key) => [key, searchParams.get(key) ?? '']),
  ) as Record<ScannerLegacyBoundKey, string>;
  // Before normalizing, so a message's `filters[i]` is the position the caller sent.
  const error = scannerFilterStateError({ ...bounds, fieldFilters: requestedFilters });
  if (error) throw new ScannerQueryError(error);
  const fieldFilters = normalizeScannerFieldFilters(requestedFilters);

  return {
    assetGroups: requestedGroups.length > 0 ? Array.from(new Set(requestedGroups)) : ['stocks'],
    indexIds: Array.from(new Set(requestedIndexIds)),
    query: (searchParams.get('query') ?? '').trim().slice(0, 80),
    ...bounds,
    fieldFilters,
    sort: isScannerSort(requestedSort, fieldFilters) ? requestedSort : 'quoteVolume',
    direction: requestedDirection === 'asc' ? 'asc' : 'desc',
    offset: Math.max(0, Math.floor(Number(searchParams.get('offset')) || 0)),
    limit: Math.min(100, Math.max(20, Math.floor(Number(searchParams.get('limit')) || 50))),
  };
};

/**
 * One crossing verdict from the gap between the two readings, before and on this bar. Touching
 * the level counts as being on it, so a series that sits exactly on the level and then moves off
 * it has crossed -- the same convention the chart's own crossover indicators draw.
 */
const matchesScannerCross = (
  operator: ScannerFilterOperator,
  previousDifference: number,
  currentDifference: number,
): boolean => {
  const crossedUp = previousDifference <= 0 && currentDifference > 0;
  const crossedDown = previousDifference >= 0 && currentDifference < 0;
  if (operator === 'crossesUp') return crossedUp;
  if (operator === 'crossesDown') return crossedDown;
  return crossedUp || crossedDown;
};

/**
 * An oscillator crossing a typed level: "MACD level crosses up 0", "RSI crosses down 30". The
 * second reading is a constant rather than a series, so only the indicator's own previous bar
 * is needed.
 */
const matchesScannerConstantCross = (row: ScannerRow, filter: ScannerFieldFilter): boolean => {
  const level = parseScannerNumber(filter.value);
  if (level === null) return false;
  const source = resolveScannerIndicatorValue(row, filter);
  const previousSource = resolveScannerPreviousIndicatorValue(row, filter);
  if (source === undefined || previousSource === undefined) return false;
  return matchesScannerCross(filter.operator, previousSource - level, source - level);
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
    return matchesScannerCross(
      filter.operator,
      previousSource - previousTarget,
      source - target,
    );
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

/**
 * A `values` list lowercased once per filter. A scan asks once per row with the same filter
 * object, and a checklist can hold every sector. Keyed by identity: filters are never mutated
 * once built -- the editor, the URL parser and the service each make new ones.
 */
const scannerFilterValuesCache = new WeakMap<ScannerFieldFilter, ReadonlySet<string>>();

const normalizedScannerFilterValues = (filter: ScannerFieldFilter): ReadonlySet<string> => {
  const cached = scannerFilterValuesCache.get(filter);
  if (cached) return cached;
  const normalized = new Set(
    (filter.values ?? []).map((entry) => entry.trim().toLocaleLowerCase()),
  );
  scannerFilterValuesCache.set(filter, normalized);
  return normalized;
};

/** One row's verdict for one filter. Shared by the scan API, the MCP tool and the tests. */
export const matchesScannerFieldFilter = (
  row: ScannerRow,
  filter: ScannerFieldFilter,
  scanTime = Date.now(),
): boolean => {
  // The slope stacks on top of the chip's own condition, and can also stand on its own.
  if (isScannerSlopeFilterActive(filter) && !matchesScannerSlopeCondition(row, filter)) return false;
  if (!isScannerFieldFilterActive(filter)) return true;
  if (filter.field === 'candlestickPattern') {
    return (filter.patterns ?? []).some(
      (pattern) => row.technicals?.[scannerCandlestickPatternColumn(pattern, filter.timeframe)] === 1,
    );
  }
  if (filter.values !== undefined) {
    if (!isScannerMultiValueField(filter.field)) return false;
    // The list carries the picker's sentence case, the rows the provider's title case.
    const rowValue = row[filter.field];
    return (
      typeof rowValue === 'string' &&
      normalizedScannerFilterValues(filter).has(rowValue.toLocaleLowerCase())
    );
  }
  if (isScannerProScriptSignalField(filter.field)) {
    return matchesScannerProScriptSignalFilter(row, filter, scanTime);
  }
  if (isScannerMacdDivergenceField(filter.field)) {
    return (
      resolveScannerMacdDivergenceSignal(row, filter.field, scannerLevelTimeframe(filter)) ===
      filter.value
    );
  }
  if (isScannerNewExtremeField(filter.field)) {
    return matchesScannerNewExtreme(row, filter);
  }
  if (isScannerExtremeDistanceField(filter.field)) {
    return matchesScannerExtremeDistance(row, filter);
  }
  if (isScannerPriceRangeField(filter.field)) {
    return matchesScannerPriceRange(row, filter);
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
  if (isScannerTrendlineLevelField(filter.field) && filter.operator === 'touches') {
    return row.technicals?.[
      scannerTrendlineTouchColumn(filter.field, scannerLevelTimeframe(filter), filter.trendlineOptions)
    ] === 1;
  }
  if ((filter.target ?? 'value') !== 'value') return matchesScannerTargetFilter(row, filter);
  if (isScannerConstantCrossField(filter.field) && isScannerCrossOperator(filter.operator)) {
    return matchesScannerConstantCross(row, filter);
  }

  const percentColumn = scannerTimeframePercentColumn(filter.field, filter.timeframe);
  const rowValue = isScannerLevelField(filter.field)
    ? resolveScannerLevelValue(row, filter)
    : isScannerIndicatorField(filter.field)
      ? resolveScannerIndicatorValue(row, filter)
      : percentColumn
        ? resolveScannerIndicatorColumnValue(row, percentColumn)
        : row[filter.field];
  if (filter.operator === 'missing') return rowValue === undefined || rowValue === null;
  if (rowValue === undefined || rowValue === null) return false;
  if (typeof rowValue !== 'number') {
    const normalizedRow = rowValue.toLocaleLowerCase();
    const normalizedValue = filter.value.trim().toLocaleLowerCase();
    if (!normalizedValue) return true;
    // An empty text is no value: the scanner service maps a stock with no fundamentals row to
    // `market: ''`. It must not match `is not OTC` any more than an absent sector would.
    if (!normalizedRow) return false;
    if (filter.operator === 'is') return normalizedRow === normalizedValue;
    if (filter.operator === 'isNot') return normalizedRow !== normalizedValue;
    if (filter.operator === 'contains') return normalizedRow.includes(normalizedValue);
    return true;
  }

  const dateField = SCANNER_DATE_FILTER_FIELD_SET.has(filter.field);
  const parseValue = (value: string): number | null => {
    if (!dateField) return parseScannerNumber(value);
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : null;
  };
  const value = parseValue(filter.value);
  const valueTo = parseValue(filter.valueTo ?? '');
  if (value === null) return true;
  if (dateField) {
    const dayAfter = (timestamp: number): number => timestamp + 86_400_000;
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
  if (filter.operator === 'near') return Math.abs(rowValue) <= value;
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
  scanTime = Date.now(),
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
      if (!matchesScannerFieldFilter(row, filter, scanTime)) return false;
    }
    return true;
  });
};

/** Builds the one row-value resolver shared by ordering and result serialization. */
export const createScannerSortValueResolver = (
  sort: ScannerSort,
  fieldFilters: readonly ScannerFieldFilter[] = [],
): ((row: ScannerRow) => string | number | undefined) => {
  const sortPercentColumn = scannerSortTimeframePercentColumn(sort);
  const sortPriceRangePeriod = parseScannerPriceRangeColumn(sort);
  const sortSupertrendTimeframe = scannerSortSupertrendAgeTimeframe(sort);
  const sortLevelFilter = scannerSortLevelFilter(sort, fieldFilters);
  const sortStrengthFilter = scannerSortVolumeLevelStrengthFilter(sort, fieldFilters);
  return (row: ScannerRow) =>
    sortLevelFilter
      ? resolveScannerLevelValue(row, sortLevelFilter)
      : sortStrengthFilter
        ? resolveScannerVolumeLevelStrength(row, sortStrengthFilter)
        : sortSupertrendTimeframe
          ? resolveScannerSupertrendAge(row, sortSupertrendTimeframe)
          : sortPercentColumn
            ? row.technicals?.[sortPercentColumn]
            : sortPriceRangePeriod
              ? resolveScannerPriceRange(row, sortPriceRangePeriod)
              : row[sort as ScannerSortKey];
};

export const applyScannerQuery = (
  rows: readonly ScannerRow[],
  query: ScannerQuery,
  scanTime = Date.now(),
): { rows: ScannerRow[]; total: number } => {
  const filtered = filterScannerRows(rows, query, scanTime);

  const direction = query.direction === 'asc' ? 1 : -1;
  // Computed columns use the same resolver as their table cell; fixed numeric keys read row props.
  const sortValue = createScannerSortValueResolver(query.sort, query.fieldFilters);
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
    isScannerSort(candidate.sort, candidate.fieldFilters ?? []) &&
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
