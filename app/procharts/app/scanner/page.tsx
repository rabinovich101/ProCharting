'use client';

import { type SupabaseClient, type User } from '@supabase/supabase-js';
import {
  ArrowLeft,
  Bookmark,
  Check,
  ChevronDown,
  LineChart,
  MoreHorizontal,
  Plus,
  RotateCw,
  Save,
  Search,
  SlidersHorizontal,
  Table2,
  Trash2,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';

import {
  DEFAULT_SCANNER_FILTERS,
  SCANNER_ASSET_GROUPS,
  SCANNER_CROSS_DEFAULT_SLOW_LENGTH,
  SCANNER_DATE_FILTER_FIELDS,
  SCANNER_DEFAULT_INDICATOR_TIMEFRAME,
  SCANNER_INDICATOR_DEFAULT_LENGTH,
  SCANNER_INDICATOR_LENGTHS,
  SCANNER_INDICATOR_TIMEFRAMES,
  SCANNER_MAX_PIVOT_BARS,
  SCANNER_MAX_SLOPE_LOOKBACK,
  SCANNER_MOVING_AVERAGE_OPERATORS,
  SCANNER_NUMERIC_FILTER_FIELDS,
  SCANNER_PIVOT_BARS_DEFAULT,
  SCANNER_SLOPE_OPERATORS,
  SCANNER_FILTER_TARGETS,
  SCANNER_TARGET_LENGTHS,
  SCANNER_TARGET_LINES,
  isScannerCrossField,
  isScannerCrossOperator,
  isScannerFieldFilterActive,
  isScannerFilterState,
  isScannerIndicatorField,
  isScannerLevelField,
  isScannerLevelFilterActive,
  isScannerMovingAverageField,
  isScannerPercentOperator,
  isScannerRangeOperator,
  isScannerSlopeField,
  isScannerSlopeFilterActive,
  isScannerTableView,
  parseScannerNumber,
  parseScannerPivotBars,
  parseScannerPresetDefinition,
  parseScannerSlopeLookback,
  resolveScannerLevelValue,
  scannerFilterIdentity,
  scannerLevelTimeframe,
  scannerTargetDefaultLength,
  scannerTargetDefaultLine,
  serializeScannerPresetDefinition,
  type ScannerAssetGroup,
  type ScannerFieldFilter,
  type ScannerFilterField,
  type ScannerFilterOperator,
  type ScannerFilterState,
  type ScannerFilterTarget,
  type ScannerIndicatorField,
  type ScannerIndicatorTimeframe,
  type ScannerLevelField,
  type ScannerMovingAverageField,
  type ScannerPreset,
  type ScannerResponse,
  type ScannerRow,
  type ScannerSlopeField,
  type ScannerSortKey,
  type ScannerTableView,
} from '@/lib/scanner';
import { getAssetIconFallback } from '@/lib/assetIcons';
import { AuthGate } from '@/components/auth/AuthGate';
import { getSupabaseBrowserClient } from '@/lib/auth/supabaseBrowserClient';
import {
  SCANNER_ASSET_LABELS,
  formatScannerTableValue,
  scannerColumnValue,
  serializeScannerExportColumns,
  type ScannerTableColumn,
} from '@/lib/scannerTable';
import styles from './scanner.module.css';

const BATCH_SIZE = 100;
const MAX_PRESETS = 20;
const PRESET_STORAGE_KEY = 'procharting.scannerPresets';
type ScannerExportFormat = 'csv' | 'pdf';

const FILTER_LABELS: Record<ScannerFilterField, string> = {
  price: 'Price',
  changePercent: 'Change %',
  change: 'Change',
  volume: 'Volume',
  quoteVolume: 'Traded value',
  high: 'Day high',
  low: 'Day low',
  open: 'Open',
  market: 'Market',
  currency: 'Currency / quote',
  sector: 'Sector',
  industry: 'Industry',
  country: 'Country',
  averageVolume10d: 'Average volume (10D)',
  averageVolume30d: 'Average volume (30D)',
  relativeVolume: 'Relative volume',
  relativeVolume10d: 'Relative volume',
  volatility: 'Volatility (1D)',
  gapPercent: 'Gap %',
  changeFromOpenPercent: 'Change from open %',
  premarketChangePercent: 'Pre-market change %',
  postmarketChangePercent: 'Post-market change %',
  premarketVolume: 'Pre-market volume',
  postmarketVolume: 'Post-market volume',
  marketCap: 'Market capitalization',
  enterpriseValue: 'Enterprise value',
  floatShares: 'Float shares',
  sharesOutstanding: 'Shares outstanding',
  employees: 'Employees',
  peRatio: 'P/E ratio (TTM)',
  priceToBook: 'Price to book',
  priceToSales: 'Price to sales',
  priceToFreeCashFlow: 'Price to free cash flow',
  evToEbitda: 'EV / EBITDA',
  evToRevenue: 'EV / revenue',
  epsDiluted: 'Diluted EPS (TTM)',
  epsGrowth: 'Diluted EPS growth %',
  totalRevenue: 'Revenue',
  revenueGrowth: 'Revenue growth %',
  grossProfit: 'Gross profit',
  grossProfitGrowth: 'Gross profit growth %',
  netIncome: 'Net income',
  netIncomeGrowth: 'Net income growth %',
  grossMargin: 'Gross margin %',
  operatingMargin: 'Operating margin %',
  netMargin: 'Net margin %',
  roe: 'Return on equity %',
  roa: 'Return on assets %',
  roic: 'Return on invested capital %',
  debtToEquity: 'Debt to equity',
  currentRatio: 'Current ratio',
  quickRatio: 'Quick ratio',
  dividendYield: 'Dividend yield %',
  dividendPerShare: 'Dividend per share',
  payoutRatio: 'Dividend payout ratio %',
  beta1y: 'Beta (1Y)',
  performance1w: 'Performance (1W)',
  performance1m: 'Performance (1M)',
  performance3m: 'Performance (3M)',
  performance6m: 'Performance (6M)',
  performance1y: 'Performance (1Y)',
  performanceYtd: 'Performance (YTD)',
  sma20: 'Simple Moving Average (SMA)',
  sma50: 'Simple Moving Average (SMA)',
  sma200: 'Simple Moving Average (SMA)',
  ema20: 'Exponential Moving Average (EMA)',
  ema50: 'Exponential Moving Average (EMA)',
  ema200: 'Exponential Moving Average (EMA)',
  sma: 'Simple Moving Average (SMA)',
  smaCross: 'SMA Cross',
  ema: 'Exponential Moving Average (EMA)',
  emaCross: 'EMA Cross',
  hma: 'Hull Moving Average (HMA)',
  vwma: 'Volume-Weighted Moving Average (VWMA)',
  vwap: 'Volume-Weighted Average Price (VWAP)',
  rsi: 'Relative Strength Index (RSI)',
  macd: 'MACD Level (MACD)',
  macdSignal: 'MACD Signal',
  atr: 'Average True Range (ATR)',
  atrPercent: 'Average True Range Percent (ATR %)',
  srResistanceDistance: 'Distance to resistance (S/R Breaks) %',
  srSupportDistance: 'Distance to support (S/R Breaks) %',
  analystRating: 'Analyst rating',
  earningsNextDate: 'Next earnings date',
  earningsDate: 'Most recent earnings date',
};

const FILTER_CATALOG: Array<{ title: string; fields: ScannerFilterField[] }> = [
  {
    title: 'Security info',
    fields: ['market', 'currency', 'sector', 'industry', 'country'],
  },
  {
    title: 'Market data',
    fields: [
      'price',
      'changePercent',
      'change',
      'open',
      'high',
      'low',
      'volume',
      'quoteVolume',
      'averageVolume10d',
      'averageVolume30d',
      'relativeVolume',
      'volatility',
      'gapPercent',
      'changeFromOpenPercent',
    ],
  },
  {
    title: 'Extended hours · Stocks',
    fields: [
      'premarketChangePercent',
      'premarketVolume',
      'postmarketChangePercent',
      'postmarketVolume',
    ],
  },
  {
    title: 'Performance · Stocks',
    fields: [
      'performance1w',
      'performance1m',
      'performance3m',
      'performance6m',
      'performanceYtd',
      'performance1y',
      'beta1y',
    ],
  },
  {
    title: 'Technicals · Stocks',
    fields: [
      'atr',
      'atrPercent',
      'ema',
      'emaCross',
      'hma',
      'macd',
      'macdSignal',
      'rsi',
      'sma',
      'smaCross',
      'srResistanceDistance',
      'srSupportDistance',
      'vwap',
      'vwma',
    ],
  },
  {
    title: 'Company size · Stocks',
    fields: ['marketCap', 'enterpriseValue', 'floatShares', 'sharesOutstanding', 'employees'],
  },
  {
    title: 'Valuation · Stocks',
    fields: [
      'peRatio',
      'priceToBook',
      'priceToSales',
      'priceToFreeCashFlow',
      'evToEbitda',
      'evToRevenue',
    ],
  },
  {
    title: 'Growth · Stocks',
    fields: [
      'epsDiluted',
      'epsGrowth',
      'totalRevenue',
      'revenueGrowth',
      'grossProfit',
      'grossProfitGrowth',
      'netIncome',
      'netIncomeGrowth',
    ],
  },
  {
    title: 'Profitability · Stocks',
    fields: ['grossMargin', 'operatingMargin', 'netMargin', 'roe', 'roa', 'roic'],
  },
  {
    title: 'Balance sheet · Stocks',
    fields: ['debtToEquity', 'currentRatio', 'quickRatio'],
  },
  {
    title: 'Dividends · Stocks',
    fields: ['dividendYield', 'dividendPerShare', 'payoutRatio'],
  },
  { title: 'Analyst · Stocks', fields: ['analystRating'] },
  {
    title: 'Earnings dates · Stocks',
    fields: ['earningsNextDate', 'earningsDate'],
  },
];

const FILTER_RAIL_FIELDS: ScannerFilterField[] = [
  'price',
  'changePercent',
  'marketCap',
  'peRatio',
  'epsGrowth',
  'dividendYield',
  'sector',
  'analystRating',
  'performance1m',
  'revenueGrowth',
  'roe',
  'beta1y',
  'earningsDate',
  'earningsNextDate',
  'relativeVolume',
  'ema',
  'emaCross',
  'smaCross',
  'atrPercent',
  'srResistanceDistance',
  'srSupportDistance',
];

const FILTER_RAIL_LABELS: Partial<Record<ScannerFilterField, string>> = {
  price: 'Price',
  changePercent: 'Chg %',
  marketCap: 'Mkt cap',
  peRatio: 'P/E',
  epsGrowth: 'EPS dil growth',
  dividendYield: 'Div yield %',
  sector: 'Sector',
  analystRating: 'Analyst rating',
  performance1m: 'Perf %',
  revenueGrowth: 'Revenue growth',
  roe: 'ROE',
  beta1y: 'Beta',
  earningsDate: 'Recent earnings date',
  earningsNextDate: 'Upcoming earnings date',
  relativeVolume: 'Rel vol',
  relativeVolume10d: 'Rel vol',
  ema: 'EMA',
  emaCross: 'EMA Cross',
  smaCross: 'SMA Cross',
  atr: 'ATR',
  atrPercent: 'ATR %',
  srResistanceDistance: '% to R',
  srSupportDistance: '% to S',
};

const TABLE_VIEWS: Array<{ id: ScannerTableView; label: string }> = [
  { id: 'custom', label: 'Custom' },
  { id: 'overview', label: 'Overview' },
  { id: 'performance', label: 'Performance' },
  { id: 'technicals', label: 'Technicals' },
  { id: 'extendedHours', label: 'Extended hours' },
  { id: 'valuation', label: 'Valuation' },
  { id: 'dividends', label: 'Dividends' },
  { id: 'profitability', label: 'Profitability' },
  { id: 'incomeStatement', label: 'Income statement' },
];

const TABLE_COLUMNS: Record<ScannerTableView, ScannerTableColumn[]> = {
  custom: [
    { key: 'symbol', label: 'Symbol', format: 'text', sort: 'symbol' },
    { key: 'price', label: 'Price', format: 'price', numeric: true, sort: 'price' },
    {
      key: 'changePercent',
      label: 'Chg %',
      format: 'percent',
      numeric: true,
      sort: 'changePercent',
      tone: 'change',
    },
    {
      key: 'performance1w',
      label: 'Chg %',
      sublabel: '1W',
      format: 'percent',
      numeric: true,
      tone: 'change',
    },
    {
      key: 'performance1m',
      label: 'Chg %',
      sublabel: '1M',
      format: 'percent',
      numeric: true,
      tone: 'change',
    },
    { key: 'volume', label: 'Vol', format: 'compact', numeric: true, sort: 'volume' },
    { key: 'relativeVolume10d', label: 'Rel vol', format: 'ratio', numeric: true },
    {
      key: 'marketCap',
      label: 'Mkt cap',
      format: 'compactCurrency',
      numeric: true,
      sort: 'marketCap',
    },
    { key: 'peRatio', label: 'P/E', format: 'ratio', numeric: true, sort: 'peRatio' },
    { key: 'epsDiluted', label: 'EPS dil', sublabel: 'TTM', format: 'price', numeric: true },
    { key: 'sector', label: 'Sector', format: 'text' },
    { key: 'analystRating', label: 'Analyst rating', format: 'analyst', tone: 'analyst' },
  ],
  overview: [
    { key: 'symbol', label: 'Symbol', format: 'text', sort: 'symbol' },
    { key: 'assetGroup', label: 'Type', format: 'text' },
    { key: 'market', label: 'Market', format: 'text' },
    { key: 'price', label: 'Price', format: 'price', numeric: true, sort: 'price' },
    {
      key: 'changePercent',
      label: 'Change %',
      format: 'percent',
      numeric: true,
      sort: 'changePercent',
      tone: 'change',
    },
    { key: 'change', label: 'Change', format: 'change', numeric: true, tone: 'change' },
    { key: 'volume', label: 'Volume', format: 'compact', numeric: true, sort: 'volume' },
    {
      key: 'quoteVolume',
      label: 'Traded value',
      format: 'compactCurrency',
      numeric: true,
      sort: 'quoteVolume',
    },
    { key: 'high', label: 'High', format: 'price', numeric: true },
    { key: 'low', label: 'Low', format: 'price', numeric: true },
  ],
  performance: [
    { key: 'symbol', label: 'Symbol', format: 'text', sort: 'symbol' },
    { key: 'price', label: 'Price', format: 'price', numeric: true, sort: 'price' },
    {
      key: 'changePercent',
      label: 'Today',
      format: 'percent',
      numeric: true,
      tone: 'change',
    },
    { key: 'performance1w', label: '1W', format: 'percent', numeric: true, tone: 'change' },
    { key: 'performance1m', label: '1M', format: 'percent', numeric: true, tone: 'change' },
    { key: 'performance3m', label: '3M', format: 'percent', numeric: true, tone: 'change' },
    { key: 'performance6m', label: '6M', format: 'percent', numeric: true, tone: 'change' },
    { key: 'performanceYtd', label: 'YTD', format: 'percent', numeric: true, tone: 'change' },
    { key: 'performance1y', label: '1Y', format: 'percent', numeric: true, tone: 'change' },
  ],
  technicals: [
    { key: 'symbol', label: 'Symbol', format: 'text', sort: 'symbol' },
    { key: 'price', label: 'Price', format: 'price', numeric: true, sort: 'price' },
    { key: 'rsi', label: 'RSI', sublabel: '14', format: 'ratio', numeric: true },
    { key: 'sma20', label: 'SMA', sublabel: '20', format: 'price', numeric: true },
    { key: 'sma50', label: 'SMA', sublabel: '50', format: 'price', numeric: true },
    { key: 'sma200', label: 'SMA', sublabel: '200', format: 'price', numeric: true },
    { key: 'ema20', label: 'EMA', sublabel: '20', format: 'price', numeric: true },
    { key: 'ema50', label: 'EMA', sublabel: '50', format: 'price', numeric: true },
    { key: 'macd', label: 'MACD', format: 'ratio', numeric: true },
    { key: 'macdSignal', label: 'Signal', format: 'ratio', numeric: true },
  ],
  extendedHours: [
    { key: 'symbol', label: 'Symbol', format: 'text', sort: 'symbol' },
    { key: 'price', label: 'Price', format: 'price', numeric: true, sort: 'price' },
    {
      key: 'premarketChangePercent',
      label: 'Pre-market %',
      format: 'percent',
      numeric: true,
      tone: 'change',
    },
    { key: 'premarketVolume', label: 'Pre-market vol', format: 'compact', numeric: true },
    {
      key: 'postmarketChangePercent',
      label: 'Post-market %',
      format: 'percent',
      numeric: true,
      tone: 'change',
    },
    { key: 'postmarketVolume', label: 'Post-market vol', format: 'compact', numeric: true },
  ],
  valuation: [
    { key: 'symbol', label: 'Symbol', format: 'text', sort: 'symbol' },
    { key: 'price', label: 'Price', format: 'price', numeric: true, sort: 'price' },
    {
      key: 'marketCap',
      label: 'Market cap',
      format: 'compactCurrency',
      numeric: true,
      sort: 'marketCap',
    },
    { key: 'enterpriseValue', label: 'Enterprise value', format: 'compactCurrency', numeric: true },
    { key: 'peRatio', label: 'P/E', format: 'ratio', numeric: true, sort: 'peRatio' },
    { key: 'priceToBook', label: 'P/B', format: 'ratio', numeric: true },
    { key: 'priceToSales', label: 'P/S', format: 'ratio', numeric: true },
    { key: 'priceToFreeCashFlow', label: 'P/FCF', format: 'ratio', numeric: true },
    { key: 'evToEbitda', label: 'EV/EBITDA', format: 'ratio', numeric: true },
  ],
  dividends: [
    { key: 'symbol', label: 'Symbol', format: 'text', sort: 'symbol' },
    { key: 'price', label: 'Price', format: 'price', numeric: true, sort: 'price' },
    { key: 'dividendYield', label: 'Dividend yield', format: 'percent', numeric: true },
    { key: 'dividendPerShare', label: 'Dividend/share', format: 'price', numeric: true },
    { key: 'payoutRatio', label: 'Payout ratio', format: 'percent', numeric: true },
  ],
  profitability: [
    { key: 'symbol', label: 'Symbol', format: 'text', sort: 'symbol' },
    { key: 'grossMargin', label: 'Gross margin', format: 'percent', numeric: true },
    { key: 'operatingMargin', label: 'Operating margin', format: 'percent', numeric: true },
    { key: 'netMargin', label: 'Net margin', format: 'percent', numeric: true },
    { key: 'roe', label: 'ROE', format: 'percent', numeric: true },
    { key: 'roa', label: 'ROA', format: 'percent', numeric: true },
    { key: 'roic', label: 'ROIC', format: 'percent', numeric: true },
  ],
  incomeStatement: [
    { key: 'symbol', label: 'Symbol', format: 'text', sort: 'symbol' },
    { key: 'totalRevenue', label: 'Revenue', format: 'compactCurrency', numeric: true },
    { key: 'revenueGrowth', label: 'Revenue growth', format: 'percent', numeric: true },
    { key: 'grossProfit', label: 'Gross profit', format: 'compactCurrency', numeric: true },
    { key: 'grossProfitGrowth', label: 'Gross profit growth', format: 'percent', numeric: true },
    { key: 'netIncome', label: 'Net income', format: 'compactCurrency', numeric: true },
    { key: 'netIncomeGrowth', label: 'Net income growth', format: 'percent', numeric: true },
    { key: 'epsDiluted', label: 'Diluted EPS', format: 'price', numeric: true },
    { key: 'epsGrowth', label: 'EPS growth', format: 'percent', numeric: true },
  ],
};

const NUMERIC_FILTERS = new Set<ScannerFilterField>(SCANNER_NUMERIC_FILTER_FIELDS);
const DATE_FILTERS = new Set<ScannerFilterField>(SCANNER_DATE_FILTER_FIELDS);
const FILTER_DIALOG_ID = 'scanner-filter-dialog';
const COMPARABLE_FILTERS = new Set<ScannerFilterField>([
  ...SCANNER_NUMERIC_FILTER_FIELDS,
  ...SCANNER_DATE_FILTER_FIELDS,
]);

const filterInputType = (field: ScannerFilterField) => (DATE_FILTERS.has(field) ? 'date' : 'text');

const filterInputPlaceholder = (field: ScannerFilterField) =>
  DATE_FILTERS.has(field)
    ? undefined
    : isScannerIndicatorField(field)
      ? 'Enter value'
      : // The S/R distances are already percentages, so the K/M/B hint would only mislead.
        isScannerLevelField(field)
        ? '0, 2, -1…'
        : NUMERIC_FILTERS.has(field)
          ? '0, 1M, 1B…'
          : 'Enter value';

const OPERATOR_LABELS: Record<ScannerFilterOperator, string> = {
  gt: 'Greater than',
  gte: 'Greater than or equal',
  lt: 'Less than',
  lte: 'Less than or equal',
  eq: 'Equal to',
  between: 'Between',
  outside: 'Outside',
  crosses: 'Crosses',
  crossesUp: 'Crosses up',
  crossesDown: 'Crosses down',
  abovePercent: 'Above %',
  belowPercent: 'Below %',
  is: 'Is',
  isNot: 'Is not',
  contains: 'Contains',
  missing: 'Is unavailable',
};

/** The condition wording TradingView uses inside a moving-average filter. */
const MOVING_AVERAGE_OPERATOR_LABELS: Partial<Record<ScannerFilterOperator, string>> = {
  gt: 'Above',
  gte: 'Above or equal',
  lt: 'Below',
  lte: 'Below or equal',
  eq: 'Equal',
};

const operatorLabel = (operator: ScannerFilterOperator, movingAverage: boolean) =>
  (movingAverage ? MOVING_AVERAGE_OPERATOR_LABELS[operator] : undefined) ??
  OPERATOR_LABELS[operator];

/** The slope row's own wording: the average measured against its own past. */
const SLOPE_OPERATOR_LABELS: Partial<Record<ScannerFilterOperator, string>> = {
  gt: 'Higher than it was',
  lt: 'Lower than it was',
  abovePercent: 'Rose by %',
  belowPercent: 'Fell by %',
};

const SLOPE_SUMMARY_LABELS: Partial<Record<ScannerFilterOperator, string>> = {
  gt: 'higher than',
  lt: 'lower than',
  abovePercent: 'up',
  belowPercent: 'down',
};

const TARGET_LABELS: Record<ScannerFilterTarget, string> = {
  value: 'Value',
  open: 'Open',
  high: 'High',
  low: 'Low',
  price: 'Price',
  bollingerBands: 'Bollinger Bands',
  donchianChannels: 'Donchian channels',
  ema: 'Exponential moving average',
  hma: 'Hull moving average',
  ichimokuCloud: 'Ichimoku cloud',
  keltnerChannels: 'Keltner channels',
  psar: 'Parabolic SAR',
  sma: 'Simple moving average',
  vwap: 'Volume-weighted average price',
  vwma: 'Volume-weighted moving average',
};

/** Compact target wording for the filter chips, matching the summary style. */
const TARGET_SHORT_LABELS: Record<ScannerFilterTarget, string> = {
  value: '',
  open: 'open',
  high: 'high',
  low: 'low',
  price: 'price',
  bollingerBands: 'BB',
  donchianChannels: 'Donchian',
  ema: 'EMA',
  hma: 'HMA',
  ichimokuCloud: 'Ichimoku',
  keltnerChannels: 'Keltner',
  psar: 'PSAR',
  sma: 'SMA',
  vwap: 'VWAP',
  vwma: 'VWMA',
};

const TARGET_LINE_LABELS: Record<string, string> = {
  upper: 'Upper',
  basis: 'Basis',
  middle: 'Middle',
  lower: 'Lower',
  conversion: 'Conversion line',
  base: 'Base line',
  lead1: 'Leading span A',
  lead2: 'Leading span B',
};

/** Targets shown first, before the indicator group, exactly as in the reference. */
const PRICE_TARGETS: ScannerFilterTarget[] = ['value', 'open', 'high', 'low', 'price'];

const INDICATOR_SHORT_LABELS: Record<ScannerIndicatorField, string> = {
  sma: 'SMA',
  smaCross: 'SMA Cross',
  ema: 'EMA',
  emaCross: 'EMA Cross',
  hma: 'HMA',
  vwma: 'VWMA',
  vwap: 'VWAP',
  rsi: 'RSI',
  macd: 'MACD',
  macdSignal: 'MACD Signal',
  atr: 'ATR',
  atrPercent: 'ATR %',
  relativeVolume: 'Rel vol',
};

interface FilterPreset {
  id: string;
  title: string;
  description?: string;
  filter: Pick<ScannerFieldFilter, 'operator' | 'value' | 'valueTo' | 'target' | 'targetLength'>;
}

interface FilterPresetSet {
  title: string;
  context?: string;
  presets: FilterPreset[];
  manualLabel?: string;
}

const filterPreset = (
  id: string,
  title: string,
  description: string | undefined,
  operator: ScannerFilterOperator,
  value: string,
  valueTo?: string,
): FilterPreset => ({
  id,
  title,
  description,
  filter: { operator, value, ...(valueTo === undefined ? {} : { valueTo }) },
});

const MOVEMENT_PRESETS: FilterPreset[] = [
  filterPreset('above-30', 'Above 30%', 'Exceptional up', 'gt', '30'),
  filterPreset('above-20', 'Above 20%', 'Very strong up', 'gt', '20'),
  filterPreset('above-10', 'Above 10%', 'Strong up', 'gt', '10'),
  filterPreset('above-5', 'Above 5%', 'Moderate up', 'gt', '5'),
  filterPreset('zero-to-5', '0% to 5%', 'Weak up', 'between', '0', '5'),
  filterPreset('above-0', 'Above 0%', 'Up', 'gt', '0'),
  filterPreset('below-0', 'Below 0%', 'Down', 'lt', '0'),
  filterPreset('minus-5-to-0', '−5% to 0%', 'Weak down', 'between', '-5', '0'),
  filterPreset('below-minus-5', 'Below −5%', 'Moderate down', 'lt', '-5'),
  filterPreset('below-minus-10', 'Below −10%', 'Strong down', 'lt', '-10'),
  filterPreset('below-minus-20', 'Below −20%', 'Severe down', 'lt', '-20'),
  filterPreset('below-minus-30', 'Below −30%', 'Extreme down', 'lt', '-30'),
];

const GROWTH_PRESETS: FilterPreset[] = [
  filterPreset('above-50', 'Above 50%', 'Exceptional growth', 'gt', '50'),
  filterPreset('25-to-50', '25% to 50%', 'Strong growth', 'between', '25', '50'),
  filterPreset('10-to-25', '10% to 25%', 'Moderate growth', 'between', '10', '25'),
  filterPreset('5-to-10', '5% to 10%', 'Low growth', 'between', '5', '10'),
  filterPreset('0-to-5', '0% to 5%', 'Minimal growth', 'between', '0', '5'),
  filterPreset('above-0', 'Above 0%', 'Growth', 'gt', '0'),
  filterPreset('below-0', 'Below 0%', 'Reduction', 'lt', '0'),
];

const SECTOR_OPTIONS = [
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

const STATIC_FILTER_PRESET_SETS: Partial<Record<ScannerFilterField, FilterPresetSet>> = {
  price: {
    title: 'Price',
    manualLabel: 'Manual setup',
    presets: [
      filterPreset('above-100', 'Above 100', 'High-priced stocks', 'gt', '100'),
      filterPreset('10-to-100', '10 to 100', 'Mid-priced', 'between', '10', '100'),
      filterPreset('10-and-below', '10 and below', 'Low-priced', 'lte', '10'),
      filterPreset('5-and-below', '5 and below', 'Penny stocks', 'lte', '5'),
    ],
  },
  changePercent: {
    title: 'Price change %',
    context: '1 day',
    manualLabel: 'Manual setup',
    presets: MOVEMENT_PRESETS,
  },
  marketCap: {
    title: 'Market capitalization',
    manualLabel: 'Manual setup',
    presets: [
      filterPreset('mega', '200 B and above', 'Mega', 'gte', '200B'),
      filterPreset('large', '10 B to 200 B', 'Large', 'between', '10B', '200B'),
      filterPreset('mid', '2 B to 10 B', 'Mid', 'between', '2B', '10B'),
      filterPreset('small', '300 M to 2 B', 'Small', 'between', '300M', '2B'),
      filterPreset('micro', '50 M to 300 M', 'Micro', 'between', '50M', '300M'),
      filterPreset('nano', '50 M and below', 'Nano', 'lte', '50M'),
    ],
  },
  peRatio: {
    title: 'Price to earnings ratio',
    context: 'TTM',
    manualLabel: 'Manual setup',
    presets: [
      filterPreset('50-and-above', '50 and above', 'Extremely high', 'gte', '50'),
      filterPreset('35-to-50', '35 to 50', 'Very high', 'between', '35', '50'),
      filterPreset('25-to-35', '25 to 35', 'High', 'between', '25', '35'),
      filterPreset('15-to-25', '15 to 25', 'Moderate', 'between', '15', '25'),
      filterPreset('5-to-15', '5 to 15', 'Low', 'between', '5', '15'),
      filterPreset('0-to-5', '0 to 5', 'Very low', 'between', '0', '5'),
    ],
  },
  epsGrowth: {
    title: 'Earnings per share diluted growth %',
    context: 'TTM YoY',
    manualLabel: 'Manual setup',
    presets: GROWTH_PRESETS,
  },
  dividendYield: {
    title: 'Dividend yield %',
    context: 'Trailing 12 months',
    manualLabel: 'Manual setup',
    presets: [
      filterPreset('above-15', 'Above 15%', 'Exceptional', 'gt', '15'),
      filterPreset('10-to-15', '10% to 15%', 'Very high', 'between', '10', '15'),
      filterPreset('6-to-10', '6% to 10%', 'High', 'between', '6', '10'),
      filterPreset('4-to-6', '4% to 6%', 'Moderate', 'between', '4', '6'),
      filterPreset('2-to-4', '2% to 4%', 'Low', 'between', '2', '4'),
      filterPreset('0-to-2', '0% to 2%', 'Very low', 'between', '0', '2'),
      filterPreset('no-dividend', '0%', 'No dividend', 'eq', '0'),
    ],
  },
  sector: {
    title: 'Sector',
    presets: SECTOR_OPTIONS.map((sector) =>
      filterPreset(
        sector.toLocaleLowerCase().replaceAll(' ', '-'),
        sector,
        undefined,
        'is',
        sector,
      ),
    ),
  },
  analystRating: {
    title: 'Analyst rating',
    presets: [
      filterPreset('strong-buy', 'Strong buy', undefined, 'lte', '1.5'),
      // TradingView returns recommendation averages with up to six decimals. These are the
      // next representable bounds around the display thresholds, so no score falls in a gap.
      filterPreset('buy', 'Buy', undefined, 'between', '1.5000000000000002', '2.5'),
      filterPreset(
        'neutral',
        'Neutral',
        undefined,
        'between',
        '2.5000000000000004',
        '3.4999999999999996',
      ),
      filterPreset('sell', 'Sell', undefined, 'between', '3.5', '4.499999999999999'),
      filterPreset('strong-sell', 'Strong sell', undefined, 'gte', '4.5'),
      filterPreset('no-rating', 'No rating', undefined, 'missing', ''),
    ],
  },
  performance1m: {
    title: 'Performance %',
    context: '1 month',
    manualLabel: 'Manual setup',
    presets: MOVEMENT_PRESETS,
  },
  revenueGrowth: {
    title: 'Revenue growth %',
    context: 'TTM YoY',
    manualLabel: 'Manual setup',
    presets: [
      ...GROWTH_PRESETS,
      filterPreset('minus-25-to-0', '−25% to 0%', 'Moderate reduction', 'between', '-25', '0'),
      filterPreset(
        'minus-50-to-minus-25',
        '−50% to −25%',
        'Strong reduction',
        'between',
        '-50',
        '-25',
      ),
      filterPreset('below-minus-50', 'Below −50%', 'Severe reduction', 'lt', '-50'),
    ],
  },
  roe: {
    title: 'Return on equity %',
    context: 'Trailing 12 months',
    manualLabel: 'Manual setup',
    presets: [
      filterPreset('above-30', 'Above 30%', 'Very high', 'gt', '30'),
      filterPreset('20-to-30', '20% to 30%', 'High', 'between', '20', '30'),
      filterPreset('10-to-20', '10% to 20%', 'Moderate', 'between', '10', '20'),
      filterPreset('5-to-10', '5% to 10%', 'Low', 'between', '5', '10'),
      filterPreset('0-to-5', '0% to 5%', 'Very low', 'between', '0', '5'),
      filterPreset('above-0', 'Above 0%', 'Positive', 'gt', '0'),
      filterPreset('0-and-below', '0% and below', 'Zero and negative', 'lte', '0'),
      filterPreset('minus-15-to-0', '−15% to 0%', 'Moderate loss', 'between', '-15', '0'),
      filterPreset(
        'minus-30-to-minus-15',
        '−30% to −15%',
        'Substantial loss',
        'between',
        '-30',
        '-15',
      ),
      filterPreset('below-minus-30', 'Below −30%', 'Severe loss', 'lt', '-30'),
    ],
  },
  beta1y: {
    title: 'Beta',
    context: '1 year',
    manualLabel: 'Manual setup',
    presets: [
      filterPreset('above-1-5', 'Above 1.5', 'Very high volatility', 'gt', '1.5'),
      filterPreset('1-1-to-1-5', '1.1 to 1.5', 'High volatility', 'between', '1.1', '1.5'),
      filterPreset('0-9-to-1-1', '0.9 to 1.1', 'Near market volatility', 'between', '0.9', '1.1'),
      filterPreset('0-5-to-0-9', '0.5 to 0.9', 'Low volatility', 'between', '0.5', '0.9'),
      filterPreset('0-to-0-5', '0 to 0.5', 'Very low volatility', 'between', '0', '0.5'),
      filterPreset('above-0', 'Above 0', 'Positive sensitivity', 'gt', '0'),
      filterPreset('below-0', 'Below 0', 'Inverse sensitivity', 'lt', '0'),
    ],
  },
};

const localDate = (date: Date) =>
  `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;

const shiftDate = (date: Date, days: number) =>
  new Date(date.getFullYear(), date.getMonth(), date.getDate() + days);

const mondayOf = (date: Date) => {
  const day = date.getDay() === 0 ? 7 : date.getDay();
  return shiftDate(date, 1 - day);
};

const datePreset = (id: string, title: string, operator: 'eq' | 'between', from: Date, to?: Date) =>
  filterPreset(id, title, undefined, operator, localDate(from), to ? localDate(to) : undefined);

const earningsDatePresetSet = (
  field: 'earningsDate' | 'earningsNextDate',
  now = new Date(),
): FilterPresetSet => {
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const thisMonday = mondayOf(today);
  if (field === 'earningsDate') {
    return {
      title: 'Recent earnings date',
      manualLabel: 'Custom date range',
      presets: [
        datePreset('today', 'Current trading day', 'eq', today),
        datePreset('previous-day', 'Previous day', 'eq', shiftDate(today, -1)),
        datePreset(
          'previous-5-days',
          'Previous 5 days',
          'between',
          shiftDate(today, -5),
          shiftDate(today, -1),
        ),
        datePreset('this-week', 'This week', 'between', thisMonday, today),
        datePreset(
          'previous-week',
          'Previous week',
          'between',
          shiftDate(thisMonday, -7),
          shiftDate(thisMonday, -1),
        ),
        datePreset(
          'this-month',
          'This month',
          'between',
          new Date(today.getFullYear(), today.getMonth(), 1),
          today,
        ),
      ],
    };
  }

  const thisSunday = shiftDate(thisMonday, 6);
  const nextMonday = shiftDate(thisMonday, 7);
  return {
    title: 'Upcoming earnings date',
    manualLabel: 'Custom date range',
    presets: [
      datePreset('today', 'Current trading day', 'eq', today),
      datePreset('next-day', 'Next day', 'eq', shiftDate(today, 1)),
      datePreset(
        'next-5-days',
        'Next 5 days',
        'between',
        shiftDate(today, 1),
        shiftDate(today, 5),
      ),
      datePreset('this-week', 'This week', 'between', today, thisSunday),
      datePreset('next-week', 'Next week', 'between', nextMonday, shiftDate(nextMonday, 6)),
      datePreset(
        'this-month',
        'This month',
        'between',
        today,
        new Date(today.getFullYear(), today.getMonth() + 1, 0),
      ),
    ],
  };
};

const contextualFilterPresetSet = (field: ScannerFilterField): FilterPresetSet | null => {
  if (field === 'earningsDate' || field === 'earningsNextDate') {
    return earningsDatePresetSet(field);
  }
  return STATIC_FILTER_PRESET_SETS[field] ?? null;
};

/**
 * The comparison averages a preset list offers: TradingView shows the two nearest standard
 * long lengths that are not the one being configured (with length 50 that is 200 and 100).
 */
const PRESET_COMPARISON_LENGTHS = ['200', '100', '50', '20'];

const movingAveragePresets = (
  field: ScannerMovingAverageField,
  length: string,
): FilterPreset[] => {
  const label = INDICATOR_SHORT_LABELS[field];
  const presets: FilterPreset[] = [
    {
      id: 'below-price',
      title: 'Below Price',
      description: 'Bullish bias',
      filter: { operator: 'lt', value: '', target: 'price' },
    },
    {
      id: 'below-price-0-10',
      title: 'Below Price by 0% to 10%',
      description: 'Bullish deviation',
      filter: { operator: 'belowPercent', value: '0', valueTo: '10', target: 'price' },
    },
    {
      id: 'below-price-10',
      title: 'Below Price by 10% or more',
      description: 'Large bullish deviation',
      filter: { operator: 'belowPercent', value: '10', target: 'price' },
    },
    {
      id: 'below-price-20',
      title: 'Below Price by 20% or more',
      description: 'Extreme bullish deviation',
      filter: { operator: 'belowPercent', value: '20', target: 'price' },
    },
    {
      id: 'above-price',
      title: 'Above Price',
      description: 'Bearish bias',
      filter: { operator: 'gt', value: '', target: 'price' },
    },
    {
      id: 'above-price-0-10',
      title: 'Above Price by 0% to 10%',
      description: 'Bearish deviation',
      filter: { operator: 'abovePercent', value: '0', valueTo: '10', target: 'price' },
    },
    {
      id: 'above-price-10',
      title: 'Above Price by 10% or more',
      description: 'Large bearish deviation',
      filter: { operator: 'abovePercent', value: '10', target: 'price' },
    },
    {
      id: 'above-price-20',
      title: 'Above Price by 20% or more',
      description: 'Extreme bearish deviation',
      filter: { operator: 'abovePercent', value: '20', target: 'price' },
    },
    {
      id: 'crosses-up-price',
      title: 'Crosses up Price',
      description: 'Bearish crossover',
      filter: { operator: 'crossesUp', value: '', target: 'price' },
    },
    {
      id: 'crosses-down-price',
      title: 'Crosses down Price',
      description: 'Bullish crossover',
      filter: { operator: 'crossesDown', value: '', target: 'price' },
    },
  ];

  const comparisons = SCANNER_TARGET_LENGTHS[field]
    ? PRESET_COMPARISON_LENGTHS.filter(
        (candidate) =>
          candidate !== length && SCANNER_TARGET_LENGTHS[field]?.includes(candidate),
      ).slice(0, 2)
    : [];
  const [slow, medium] = comparisons;
  if (slow) {
    presets.push(
      {
        id: `crosses-up-${slow}`,
        title: `Crosses up ${label}, ${slow}`,
        description: 'Golden cross',
        filter: { operator: 'crossesUp', value: '', target: field, targetLength: slow },
      },
      {
        id: `crosses-down-${slow}`,
        title: `Crosses down ${label}, ${slow}`,
        description: 'Death cross',
        filter: { operator: 'crossesDown', value: '', target: field, targetLength: slow },
      },
    );
  }
  if (medium) {
    presets.push(
      {
        id: `crosses-up-${medium}`,
        title: `Crosses up ${label}, ${medium}`,
        description: 'Intermediate bullish crossover',
        filter: { operator: 'crossesUp', value: '', target: field, targetLength: medium },
      },
      {
        id: `crosses-down-${medium}`,
        title: `Crosses down ${label}, ${medium}`,
        description: 'Intermediate bearish crossover',
        filter: { operator: 'crossesDown', value: '', target: field, targetLength: medium },
      },
      {
        id: `above-${medium}`,
        title: `Above ${label}, ${medium}`,
        description: 'Bullish alignment',
        filter: { operator: 'gt', value: '', target: field, targetLength: medium },
      },
      {
        id: `below-${medium}`,
        title: `Below ${label}, ${medium}`,
        description: 'Bearish alignment',
        filter: { operator: 'lt', value: '', target: field, targetLength: medium },
      },
    );
  }
  return presets;
};

/** "SMA 200", "BB upper", "price" — the compared series, as it reads on a filter chip. */
const targetSummary = (filter: ScannerFieldFilter): string => {
  const target = filter.target ?? 'value';
  const length = SCANNER_TARGET_LENGTHS[target]
    ? (filter.targetLength ?? scannerTargetDefaultLength(target) ?? '')
    : '';
  const line = SCANNER_TARGET_LINES[target]
    ? (TARGET_LINE_LABELS[filter.targetLine ?? scannerTargetDefaultLine(target) ?? ''] ?? '')
    : '';
  return [TARGET_SHORT_LABELS[target], length, line.toLocaleLowerCase()]
    .filter(Boolean)
    .join(' ');
};

const percentSummary = (filter: ScannerFieldFilter) =>
  filter.valueTo ? `${filter.value}%–${filter.valueTo}%` : `${filter.value}% or more`;

/** "15/15" — the pivot geometry an S/R level was built with. */
const pivotBarsSummary = (filter: ScannerFieldFilter) =>
  `${filter.length ?? SCANNER_PIVOT_BARS_DEFAULT}/${filter.length2 ?? SCANNER_PIVOT_BARS_DEFAULT}`;

/** "and higher than 10 bars ago", "and up 2%–5% over 10 bars" — the chip's second half. */
const slopeSummary = (filter: ScannerFieldFilter): string => {
  if (!isScannerSlopeFilterActive(filter)) return '';
  const operator = filter.slopeOperator!;
  const bars = `${filter.slopeLookback} bars`;
  if (!isScannerPercentOperator(operator)) {
    return `and ${SLOPE_SUMMARY_LABELS[operator]} ${bars} ago`;
  }
  const band = filter.slopeValueTo
    ? `${filter.slopeValue}%–${filter.slopeValueTo}%`
    : `${filter.slopeValue}% or more`;
  return `and ${SLOPE_SUMMARY_LABELS[operator]} ${band} over ${bars}`;
};

/** Finds the preset an existing filter came from, so editing reopens the same view. */
const matchingPresetId = (
  filter: ScannerFieldFilter,
  presets: readonly FilterPreset[],
): string | null =>
  presets.find(
    (preset) =>
      preset.filter.operator === filter.operator &&
      preset.filter.target === filter.target &&
      (preset.filter.targetLength ?? '') === (filter.targetLength ?? '') &&
      (preset.filter.value ?? '') === (filter.value ?? '') &&
      (preset.filter.valueTo ?? '') === (filter.valueTo ?? ''),
  )?.id ?? null;

const CROSS_DIRECTION_LABELS = {
  up: 'Crossed up',
  down: 'Crossed down',
} as const;

const INDICATOR_TIMEFRAME_LABELS: Record<ScannerIndicatorTimeframe, string> = {
  '1': '1 minute',
  '5': '5 minutes',
  '15': '15 minutes',
  '30': '30 minutes',
  '60': '1 hour',
  '120': '2 hours',
  '240': '4 hours',
  '1D': '1 day',
  '1W': '1 week',
  '1M': '1 month',
};

const INDICATOR_TIMEFRAME_SUMMARIES: Record<ScannerIndicatorTimeframe, string> = {
  '1': '1m',
  '5': '5m',
  '15': '15m',
  '30': '30m',
  '60': '1h',
  '120': '2h',
  '240': '4h',
  '1D': '1D',
  '1W': '1W',
  '1M': '1M',
};

const LEGACY_INDICATOR_FILTERS: Partial<
  Record<ScannerFilterField, { field: ScannerFilterField; length?: string }>
> = {
  sma20: { field: 'sma', length: '20' },
  sma50: { field: 'sma', length: '50' },
  sma200: { field: 'sma', length: '200' },
  ema20: { field: 'ema', length: '20' },
  ema50: { field: 'ema', length: '50' },
  ema200: { field: 'ema', length: '200' },
  relativeVolume10d: { field: 'relativeVolume' },
};

const migrateScannerFilters = (filters: ScannerFilterState): ScannerFilterState => {
  if ((filters.fieldFilters ?? []).length > 0) {
    const migratedFilters = (filters.fieldFilters ?? []).map((filter) => {
      const legacy = LEGACY_INDICATOR_FILTERS[filter.field];
      return legacy ? { ...filter, ...legacy } : filter;
    });
    const identities = new Set<string>();
    return {
      ...filters,
      fieldFilters: migratedFilters.filter((filter) => {
        const identity = scannerFilterIdentity(filter);
        if (identities.has(identity)) return false;
        identities.add(identity);
        return true;
      }),
    };
  }
  const fieldFilters: ScannerFieldFilter[] = [];
  const addRange = (field: ScannerFilterField, minimum: string, maximum: string) => {
    if (minimum && maximum)
      fieldFilters.push({ field, operator: 'between', value: minimum, valueTo: maximum });
    else if (minimum) fieldFilters.push({ field, operator: 'gte', value: minimum });
    else if (maximum) fieldFilters.push({ field, operator: 'lte', value: maximum });
  };
  addRange('price', filters.minPrice, filters.maxPrice);
  addRange('changePercent', filters.minChange, filters.maxChange);
  addRange('quoteVolume', filters.minVolume, filters.maxVolume);
  return { ...filters, fieldFilters };
};

interface ScannerPresetRow {
  id: string;
  name: string;
  definition: unknown;
  created_at: string;
  updated_at: string;
}

const loadLocalPresets = (): ScannerPreset[] => {
  if (typeof window === 'undefined') return [];
  try {
    const value: unknown = JSON.parse(window.localStorage.getItem(PRESET_STORAGE_KEY) ?? '[]');
    if (!Array.isArray(value)) return [];
    return value
      .flatMap((preset): ScannerPreset[] => {
        if (!preset || typeof preset !== 'object') return [];
        const candidate = preset as Partial<ScannerPreset>;
        if (
          typeof candidate.id !== 'string' ||
          typeof candidate.name !== 'string' ||
          typeof candidate.createdAt !== 'number' ||
          typeof candidate.updatedAt !== 'number' ||
          !isScannerFilterState(candidate.filters)
        ) {
          return [];
        }
        return [
          {
            id: candidate.id,
            name: candidate.name,
            filters: candidate.filters,
            tableView: isScannerTableView(candidate.tableView) ? candidate.tableView : 'custom',
            createdAt: candidate.createdAt,
            updatedAt: candidate.updatedAt,
          },
        ];
      })
      .slice(0, MAX_PRESETS);
  } catch {
    return [];
  }
};

const persistLocalPresets = (presets: ScannerPreset[]) => {
  window.localStorage.setItem(PRESET_STORAGE_KEY, JSON.stringify(presets.slice(0, MAX_PRESETS)));
};

const mergePresets = (left: ScannerPreset[], right: ScannerPreset[]) => {
  const byId = new Map<string, ScannerPreset>();
  for (const preset of [...left, ...right]) {
    const current = byId.get(preset.id);
    if (!current || preset.updatedAt > current.updatedAt) byId.set(preset.id, preset);
  }
  return Array.from(byId.values())
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .slice(0, MAX_PRESETS);
};

const tableValueTone = (row: ScannerRow, column: ScannerTableColumn) => {
  const value = scannerColumnValue(row, column);
  if (typeof value !== 'number' || !column.tone) return undefined;
  if (column.tone === 'analyst') {
    return value <= 2.5 ? 'positive' : value >= 3.5 ? 'negative' : 'flat';
  }
  return value > 0 ? 'positive' : value < 0 ? 'negative' : 'flat';
};

const scannerParams = (filters: ScannerFilterState, offset: number) => {
  const params = new URLSearchParams({
    assets: filters.assetGroups.join(','),
    query: filters.query,
    minPrice: filters.minPrice,
    maxPrice: filters.maxPrice,
    minChange: filters.minChange,
    maxChange: filters.maxChange,
    minVolume: filters.minVolume,
    maxVolume: filters.maxVolume,
    sort: filters.sort,
    direction: filters.direction,
    offset: String(offset),
    limit: String(BATCH_SIZE),
  });
  params.set('filters', JSON.stringify(filters.fieldFilters ?? []));
  return params;
};

const scannerExportFilename = (response: Response, format: ScannerExportFormat) => {
  const disposition = response.headers.get('content-disposition');
  const match = disposition?.match(/filename="?([^";]+)"?/i);
  return match?.[1] ?? `procharts-scanner-results.${format}`;
};

function ScannerWorkspace() {
  const supabaseRef = useRef<SupabaseClient | null>(null);
  const presetStatusRevisionRef = useRef(0);
  const [filters, setFilters] = useState<ScannerFilterState>({ ...DEFAULT_SCANNER_FILTERS });
  const [rows, setRows] = useState<ScannerRow[]>([]);
  const [total, setTotal] = useState(0);
  const [offset, setOffset] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [loadMoreError, setLoadMoreError] = useState('');
  const [warnings, setWarnings] = useState<string[]>([]);
  const [updatedAt, setUpdatedAt] = useState(0);
  const [refreshNonce, setRefreshNonce] = useState(0);
  const [exportFormat, setExportFormat] = useState<ScannerExportFormat | null>(null);
  const [exportError, setExportError] = useState('');
  const [exportStatusMessage, setExportStatusMessage] = useState('');
  const [presets, setPresets] = useState<ScannerPreset[]>([]);
  const [activePresetId, setActivePresetId] = useState('');
  const [presetName, setPresetName] = useState('');
  const [presetStatus, setPresetStatus] = useState('');
  const [authUser, setAuthUser] = useState<User | null>(null);
  const [filterMenuOpen, setFilterMenuOpen] = useState(false);
  const [filterMenuOpener, setFilterMenuOpener] = useState<string | null>(null);
  const [filterSearch, setFilterSearch] = useState('');
  const [tableView, setTableView] = useState<ScannerTableView>('custom');
  const [editingField, setEditingField] = useState<ScannerFilterField | null>(null);
  const [editingFilterIdentity, setEditingFilterIdentity] = useState<string | null>(null);
  const [editingOperator, setEditingOperator] = useState<ScannerFilterOperator>('gte');
  const [editingValue, setEditingValue] = useState('');
  const [editingValueTo, setEditingValueTo] = useState('');
  const [editingLength, setEditingLength] = useState('');
  const [editingLength2, setEditingLength2] = useState('');
  const [editingTimeframe, setEditingTimeframe] = useState<ScannerIndicatorTimeframe>(
    SCANNER_DEFAULT_INDICATOR_TIMEFRAME,
  );
  const [editingTarget, setEditingTarget] = useState<ScannerFilterTarget>('value');
  const [editingTargetLength, setEditingTargetLength] = useState('');
  const [editingTargetLine, setEditingTargetLine] = useState('');
  const [editingManual, setEditingManual] = useState(false);
  const [editingFromCatalog, setEditingFromCatalog] = useState(false);
  const [presetSearch, setPresetSearch] = useState('');
  /** Empty means the chip carries no slope condition. */
  const [editingSlopeOperator, setEditingSlopeOperator] = useState('');
  const [editingSlopeLookback, setEditingSlopeLookback] = useState('');
  const [editingSlopeValue, setEditingSlopeValue] = useState('');
  const [editingSlopeValueTo, setEditingSlopeValueTo] = useState('');
  const loadMoreRef = useRef<HTMLDivElement | null>(null);
  const exportControllerRef = useRef<AbortController | null>(null);

  useEffect(
    () => () => {
      exportControllerRef.current?.abort();
    },
    [],
  );

  useEffect(() => {
    exportControllerRef.current?.abort();
    exportControllerRef.current = null;
    setExportFormat(null);
    setExportError('');
    setExportStatusMessage('');
  }, [filters, tableView]);

  const markPresetDirty = useCallback(() => {
    if (!activePresetId) return;
    presetStatusRevisionRef.current += 1;
    setPresetStatus('Unsaved changes.');
  }, [activePresetId]);

  const updateFilters = useCallback(
    (patch: Partial<ScannerFilterState>) => {
      setFilters((current) => ({ ...current, ...patch }));
      setRows([]);
      setTotal(0);
      setOffset(0);
      setLoadMoreError('');
      markPresetDirty();
    },
    [markPresetDirty],
  );

  useEffect(() => {
    setPresets(loadLocalPresets());
  }, []);

  useEffect(() => {
    const supabase = getSupabaseBrowserClient();
    supabaseRef.current = supabase;
    if (!supabase) return;

    let active = true;
    void supabase.auth.getSession().then(({ data }) => {
      if (active) setAuthUser(data.session?.user ?? null);
    });
    const { data } = supabase.auth.onAuthStateChange((_event, session) => {
      setAuthUser(session?.user ?? null);
    });
    return () => {
      active = false;
      data.subscription.unsubscribe();
    };
  }, []);

  useEffect(() => {
    const supabase = supabaseRef.current;
    if (!supabase || !authUser) return;
    let cancelled = false;

    const syncPresets = async () => {
      const statusRevision = presetStatusRevisionRef.current;
      const { data, error: syncError } = await supabase
        .from('scanner_presets')
        .select('id, name, definition, created_at, updated_at')
        .order('updated_at', { ascending: false })
        .limit(MAX_PRESETS);
      if (cancelled) return;
      if (syncError) {
        if (presetStatusRevisionRef.current === statusRevision) {
          setPresetStatus('Presets are saved locally; account sync is unavailable.');
        }
        return;
      }

      const remote = ((data ?? []) as ScannerPresetRow[]).flatMap((row): ScannerPreset[] => {
        const definition = parseScannerPresetDefinition(row.definition);
        if (!definition) return [];
        return [
          {
            id: row.id,
            name: row.name,
            filters: definition.filters,
            tableView: definition.tableView,
            createdAt: Date.parse(row.created_at),
            updatedAt: Date.parse(row.updated_at),
          },
        ];
      });
      const merged = mergePresets(loadLocalPresets(), remote);
      setPresets(merged);
      persistLocalPresets(merged);

      const rowsToSync = merged.map((preset) => ({
        id: preset.id,
        user_id: authUser.id,
        name: preset.name,
        definition: serializeScannerPresetDefinition(preset),
        created_at: new Date(preset.createdAt).toISOString(),
        updated_at: new Date(preset.updatedAt).toISOString(),
      }));
      if (rowsToSync.length > 0) {
        const { error: upsertError } = await supabase.from('scanner_presets').upsert(rowsToSync);
        if (!cancelled && presetStatusRevisionRef.current === statusRevision) {
          setPresetStatus(
            upsertError
              ? 'Presets are saved locally; account sync is unavailable.'
              : 'Presets synced to your account.',
          );
        }
      }
    };

    void syncPresets();
    return () => {
      cancelled = true;
    };
  }, [authUser]);

  useEffect(() => {
    const controller = new AbortController();
    const handle = window.setTimeout(async () => {
      setLoading(true);
      if (offset === 0) setError('');
      setLoadMoreError('');
      try {
        const response = await fetch(`/api/scanner?${scannerParams(filters, offset)}`, {
          signal: controller.signal,
        });
        const data = await response.json();
        if (!response.ok) throw new Error(data?.error || 'Scanner data could not be loaded.');
        const scannerData = data as ScannerResponse;
        setRows((current) => {
          if (offset === 0) return scannerData.rows;
          const loadedIds = new Set(current.map((row) => row.id));
          return [...current, ...scannerData.rows.filter((row) => !loadedIds.has(row.id))];
        });
        setTotal(
          scannerData.rows.length < BATCH_SIZE
            ? Math.min(scannerData.total, offset + scannerData.rows.length)
            : scannerData.total,
        );
        setWarnings(scannerData.warnings);
        setUpdatedAt(scannerData.updatedAt);
      } catch (fetchError) {
        if (controller.signal.aborted) return;
        const message =
          fetchError instanceof Error ? fetchError.message : 'Scanner data could not be loaded.';
        if (offset === 0) {
          setRows([]);
          setTotal(0);
          setWarnings([]);
          setError(message);
        } else {
          setLoadMoreError(message);
        }
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    }, 250);

    return () => {
      controller.abort();
      window.clearTimeout(handle);
    };
  }, [filters, offset, refreshNonce]);

  const hasMore = rows.length < total;

  useEffect(() => {
    const target = loadMoreRef.current;
    if (!target || !hasMore || loading || loadMoreError) return;

    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting) setOffset(rows.length);
      },
      { rootMargin: '600px 0px' },
    );
    observer.observe(target);
    return () => observer.disconnect();
  }, [hasMore, loadMoreError, loading, rows.length]);

  const refreshScanner = useCallback(() => {
    setRows([]);
    setTotal(0);
    setOffset(0);
    setLoadMoreError('');
    setRefreshNonce((value) => value + 1);
  }, []);

  const toggleAssetGroup = (group: ScannerAssetGroup) => {
    const selected = filters.assetGroups.includes(group);
    if (selected && filters.assetGroups.length === 1) return;
    updateFilters({
      assetGroups: selected
        ? filters.assetGroups.filter((value) => value !== group)
        : SCANNER_ASSET_GROUPS.filter((value) => [...filters.assetGroups, group].includes(value)),
    });
  };

  const changeSort = (sort: ScannerSortKey) => {
    updateFilters({
      sort,
      direction: filters.sort === sort && filters.direction === 'desc' ? 'asc' : 'desc',
    });
  };

  const savePreset = async () => {
    const statusRevision = ++presetStatusRevisionRef.current;
    const name = presetName.trim();
    if (!name) {
      setPresetStatus('Name the preset before saving.');
      return;
    }

    const now = Date.now();
    const existing = activePresetId
      ? presets.find((preset) => preset.id === activePresetId)
      : undefined;
    const preset: ScannerPreset = {
      id: existing?.id ?? crypto.randomUUID(),
      name,
      filters: {
        ...filters,
        assetGroups: [...filters.assetGroups],
        fieldFilters: (filters.fieldFilters ?? []).map((filter) => ({ ...filter })),
      },
      tableView,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };
    const next = mergePresets(
      presets.filter((value) => value.id !== preset.id),
      [preset],
    );
    setPresets(next);
    persistLocalPresets(next);
    setActivePresetId(preset.id);
    setPresetName(preset.name);
    setPresetStatus(
      authUser
        ? 'Preset saved and syncing…'
        : 'Preset saved locally. Sign in from the chart to sync it.',
    );

    const supabase = supabaseRef.current;
    if (supabase && authUser) {
      const { error: syncError } = await supabase.from('scanner_presets').upsert({
        id: preset.id,
        user_id: authUser.id,
        name: preset.name,
        definition: serializeScannerPresetDefinition(preset),
        created_at: new Date(preset.createdAt).toISOString(),
        updated_at: new Date(preset.updatedAt).toISOString(),
      });
      if (presetStatusRevisionRef.current === statusRevision) {
        setPresetStatus(
          syncError
            ? 'Preset saved locally; account sync failed.'
            : 'Preset saved to your account.',
        );
      }
    }
  };

  const applyPreset = (presetId: string) => {
    presetStatusRevisionRef.current += 1;
    setActivePresetId(presetId);
    const preset = presets.find((value) => value.id === presetId);
    if (!preset) {
      setPresetName('');
      setPresetStatus('');
      return;
    }
    setPresetName(preset.name);
    setTableView(preset.tableView);
    const migrated = migrateScannerFilters(preset.filters);
    setFilters({
      ...migrated,
      assetGroups: [...migrated.assetGroups],
      fieldFilters: [...(migrated.fieldFilters ?? [])],
    });
    setRows([]);
    setTotal(0);
    setOffset(0);
    setLoadMoreError('');
    setPresetStatus(`Loaded ${preset.name}.`);
  };

  const deletePreset = async () => {
    if (!activePresetId) return;
    presetStatusRevisionRef.current += 1;
    const next = presets.filter((preset) => preset.id !== activePresetId);
    setPresets(next);
    persistLocalPresets(next);
    const deletingId = activePresetId;
    setActivePresetId('');
    setPresetName('');
    setPresetStatus('Preset deleted.');
    const supabase = supabaseRef.current;
    if (supabase && authUser) {
      await supabase.from('scanner_presets').delete().eq('id', deletingId);
    }
  };

  const resetFilters = () => {
    setFilters({ ...DEFAULT_SCANNER_FILTERS, assetGroups: ['stocks'] });
    setRows([]);
    setTotal(0);
    setOffset(0);
    setLoadMoreError('');
    markPresetDirty();
    setFilterMenuOpen(false);
    setFilterMenuOpener(null);
    setEditingField(null);
    setEditingFilterIdentity(null);
  };

  const changeTableView = (view: ScannerTableView) => {
    if (view === tableView) return;
    setTableView(view);
    markPresetDirty();
  };

  const openChart = (row: ScannerRow) => {
    window.location.assign(`/?symbol=${encodeURIComponent(row.id)}`);
  };

  const activeFieldFilters = filters.fieldFilters ?? [];

  const openFilterEditor = (
    field: ScannerFilterField,
    filterIdentity?: string,
    manualOnCreate = false,
  ) => {
    const existing = filterIdentity
      ? activeFieldFilters.find((filter) => scannerFilterIdentity(filter) === filterIdentity)
      : activeFieldFilters.find((filter) => filter.field === field);
    setEditingField(field);
    setEditingFilterIdentity(existing ? scannerFilterIdentity(existing) : null);
    setEditingOperator(
      existing?.operator ??
        (isScannerCrossField(field) ? 'is' : COMPARABLE_FILTERS.has(field) ? 'gte' : 'is'),
    );
    setEditingValue(existing?.value ?? (isScannerCrossField(field) ? 'up' : ''));
    setEditingValueTo(existing?.valueTo ?? '');
    setPresetSearch('');
    setEditingFromCatalog(manualOnCreate);
    const length = isScannerIndicatorField(field)
      ? (existing?.length ?? SCANNER_INDICATOR_DEFAULT_LENGTH[field])
      : '';
    if (isScannerIndicatorField(field)) {
      setEditingLength(length);
      setEditingLength2(
        isScannerCrossField(field) ? (existing?.length2 ?? SCANNER_CROSS_DEFAULT_SLOW_LENGTH) : '',
      );
      setEditingTimeframe(
        (existing?.timeframe as ScannerIndicatorTimeframe | undefined) ??
          SCANNER_DEFAULT_INDICATOR_TIMEFRAME,
      );
    } else if (isScannerLevelField(field)) {
      // The pivot geometry: Left Bars and Right Bars, on the indicator's own defaults.
      setEditingLength(existing?.length ?? SCANNER_PIVOT_BARS_DEFAULT);
      setEditingLength2(existing?.length2 ?? SCANNER_PIVOT_BARS_DEFAULT);
      setEditingTimeframe(
        (existing?.timeframe as ScannerIndicatorTimeframe | undefined) ??
          SCANNER_DEFAULT_INDICATOR_TIMEFRAME,
      );
    } else {
      setEditingLength('');
      setEditingLength2('');
      setEditingTimeframe(SCANNER_DEFAULT_INDICATOR_TIMEFRAME);
    }
    setEditingSlopeOperator(isScannerSlopeField(field) ? (existing?.slopeOperator ?? '') : '');
    setEditingSlopeLookback(existing?.slopeLookback ?? '');
    setEditingSlopeValue(existing?.slopeValue ?? '');
    setEditingSlopeValueTo(existing?.slopeValueTo ?? '');
    const target = existing?.target ?? 'value';
    setEditingTarget(isScannerMovingAverageField(field) ? target : 'value');
    setEditingTargetLength(existing?.targetLength ?? scannerTargetDefaultLength(target) ?? '');
    setEditingTargetLine(existing?.targetLine ?? scannerTargetDefaultLine(target) ?? '');
    const availablePresets = isScannerMovingAverageField(field)
      ? movingAveragePresets(field, length)
      : (contextualFilterPresetSet(field)?.presets ?? []);
    // Rail fields open on their subject presets. Catalog-created filters keep the raw editor,
    // and any existing custom condition reopens in the same manual view that built it.
    setEditingManual(
      availablePresets.length === 0 ||
        manualOnCreate ||
        (Boolean(existing) && !matchingPresetId(existing!, availablePresets)),
    );
  };

  /**
   * The slope half of the filter being edited, or null when the editor carries none. Daily
   * closes are the history behind it, so it only rides on a 1D moving average.
   */
  const editingSlope = (
    field: ScannerFilterField,
  ): Pick<
    ScannerFieldFilter,
    'slopeOperator' | 'slopeLookback' | 'slopeValue' | 'slopeValueTo'
  > | null => {
    const lookback = editingSlopeLookback.trim();
    const operator = editingSlopeOperator as ScannerFilterOperator;
    if (
      !isScannerSlopeField(field) ||
      editingTimeframe !== SCANNER_DEFAULT_INDICATOR_TIMEFRAME ||
      !editingSlopeOperator ||
      parseScannerSlopeLookback(lookback) === null
    )
      return null;
    if (!isScannerPercentOperator(operator)) {
      return { slopeOperator: operator, slopeLookback: lookback };
    }
    const slopeValue = editingSlopeValue.trim();
    if (parseScannerNumber(slopeValue) === null) return null;
    const slopeValueTo = editingSlopeValueTo.trim();
    if (slopeValueTo && parseScannerNumber(slopeValueTo) === null) return null;
    return {
      slopeOperator: operator,
      slopeLookback: lookback,
      slopeValue,
      ...(slopeValueTo ? { slopeValueTo } : {}),
    };
  };

  /** Switching the slope condition keeps it valid: only the bands carry percentage bounds. */
  const changeEditingSlopeOperator = (operator: string) => {
    setEditingSlopeOperator(operator);
    setEditingSlopeValue('');
    setEditingSlopeValueTo('');
    if (operator && !editingSlopeLookback.trim()) setEditingSlopeLookback('10');
  };

  const applyFieldFilter = (overrides?: Partial<ScannerFieldFilter>) => {
    if (!editingField) return;
    const operator = overrides?.operator ?? editingOperator;
    const target = overrides?.target ?? editingTarget;
    const movingAverage = isScannerMovingAverageField(editingField);
    const comparesSeries = movingAverage && target !== 'value';
    const value = (overrides?.value ?? editingValue).trim();
    const valueTo = (overrides?.valueTo ?? editingValueTo).trim();
    const needsValue =
      operator !== 'missing' && (!comparesSeries || isScannerPercentOperator(operator));
    const slope = editingSlope(editingField);
    // A slope can carry the chip on its own, so the main condition may stay empty.
    if (needsValue && !value && !slope) return;
    if (isScannerCrossField(editingField) && editingLength === editingLength2) return;
    if (
      isScannerLevelField(editingField) &&
      (parseScannerPivotBars(editingLength) === null ||
        parseScannerPivotBars(editingLength2) === null)
    )
      return;
    const keepsSecondBound = isScannerPercentOperator(operator) || isScannerRangeOperator(operator);
    const nextFilter: ScannerFieldFilter = {
      field: editingField,
      operator,
      value: needsValue ? value : '',
      ...(isScannerIndicatorField(editingField)
        ? {
            ...(editingLength ? { length: editingLength } : {}),
            ...(isScannerCrossField(editingField) && editingLength2 ? { length2: editingLength2 } : {}),
            timeframe: editingTimeframe,
          }
        : {}),
      // The pivot bars ride in the same slots as an indicator's lengths, and the levels are
      // rebuilt on whichever timeframe the chip asks for.
      ...(isScannerLevelField(editingField)
        ? { length: editingLength, length2: editingLength2, timeframe: editingTimeframe }
        : {}),
      ...(comparesSeries
        ? {
            target,
            ...(SCANNER_TARGET_LENGTHS[target]
              ? {
                  targetLength:
                    overrides?.targetLength ||
                    editingTargetLength ||
                    scannerTargetDefaultLength(target),
                }
              : {}),
            ...(SCANNER_TARGET_LINES[target]
              ? { targetLine: editingTargetLine || scannerTargetDefaultLine(target) }
              : {}),
          }
        : {}),
      ...(keepsSecondBound && valueTo ? { valueTo } : {}),
      ...(slope ?? {}),
    };
    const nextIdentity = scannerFilterIdentity(nextFilter);
    const remainingFilters = activeFieldFilters.filter((filter) => {
      const identity = scannerFilterIdentity(filter);
      if (editingFilterIdentity) return identity !== editingFilterIdentity;
      return filter.field !== editingField;
    });
    updateFilters({
      fieldFilters: [
        ...remainingFilters.filter((filter) => scannerFilterIdentity(filter) !== nextIdentity),
        nextFilter,
      ],
    });
    setFilterMenuOpen(false);
    setFilterMenuOpener(null);
    setEditingField(null);
    setEditingFilterIdentity(null);
  };

  /** Switching condition keeps the filter valid: crosses and % need a series to compare to. */
  const changeEditingOperator = (operator: ScannerFilterOperator) => {
    setEditingOperator(operator);
    const needsSeries = isScannerCrossOperator(operator) || isScannerPercentOperator(operator);
    if (needsSeries && editingTarget === 'value') changeEditingTarget('price');
    if (isScannerRangeOperator(operator) && editingTarget !== 'value') changeEditingTarget('value');
    // The percentage bounds are typed, so a value carried over from another condition
    // (a price, a raw indicator level) would read as a nonsense percentage.
    if (isScannerPercentOperator(operator)) {
      setEditingValue('');
      setEditingValueTo('');
    }
  };

  /** The slope reads daily bars, so leaving the daily timeframe drops it. */
  const changeEditingTimeframe = (timeframe: ScannerIndicatorTimeframe) => {
    setEditingTimeframe(timeframe);
    if (timeframe !== SCANNER_DEFAULT_INDICATOR_TIMEFRAME) changeEditingSlopeOperator('');
  };

  const changeEditingTarget = (target: ScannerFilterTarget) => {
    setEditingTarget(target);
    setEditingTargetLength(scannerTargetDefaultLength(target) ?? '');
    setEditingTargetLine(scannerTargetDefaultLine(target) ?? '');
  };

  const applyFilterPreset = (preset: FilterPreset) => {
    setEditingOperator(preset.filter.operator);
    setEditingTarget(preset.filter.target ?? 'value');
    setEditingTargetLength(preset.filter.targetLength ?? '');
    setEditingValue(preset.filter.value ?? '');
    setEditingValueTo(preset.filter.valueTo ?? '');
    applyFieldFilter(preset.filter);
  };

  const removeFieldFilter = (field: ScannerFilterField, filterIdentity?: string) => {
    updateFilters({
      fieldFilters: activeFieldFilters.filter((filter) =>
        filterIdentity
          ? scannerFilterIdentity(filter) !== filterIdentity
          : filter.field !== field,
      ),
    });
    if (editingField === field && (!filterIdentity || editingFilterIdentity === filterIdentity)) {
      setEditingField(null);
      setEditingFilterIdentity(null);
    }
  };

  const filterSummary = (filter: ScannerFieldFilter) => {
    if (isScannerCrossField(filter.field)) {
      const fastLength = filter.length ?? SCANNER_INDICATOR_DEFAULT_LENGTH[filter.field];
      const slowLength = filter.length2 ?? SCANNER_CROSS_DEFAULT_SLOW_LENGTH;
      const timeframe =
        (filter.timeframe as ScannerIndicatorTimeframe | undefined) ??
        SCANNER_DEFAULT_INDICATOR_TIMEFRAME;
      const direction =
        CROSS_DIRECTION_LABELS[filter.value as keyof typeof CROSS_DIRECTION_LABELS] ??
        filter.value;
      return `${INDICATOR_SHORT_LABELS[filter.field]} ${fastLength}/${slowLength} ${INDICATOR_TIMEFRAME_SUMMARIES[timeframe]} ${direction.toLocaleLowerCase()}`;
    }
    const label = FILTER_RAIL_LABELS[filter.field] ?? FILTER_LABELS[filter.field];
    if (filter.operator === 'missing') return `${label} no rating`;
    if (filter.field === 'analystRating') {
      const ratingPreset = contextualFilterPresetSet('analystRating')?.presets.find(
        (preset) => matchingPresetId(filter, [preset]) !== null,
      );
      if (ratingPreset) return `${label} ${ratingPreset.title}`;
    }
    const target = filter.target ?? 'value';
    // A slope can stand alone, and then there is no main condition to word.
    const suffix = !isScannerFieldFilterActive(filter)
      ? ''
      : target !== 'value'
        ? isScannerPercentOperator(filter.operator)
          ? `${filter.operator === 'abovePercent' ? 'above' : 'below'} ${targetSummary(filter)} by ${percentSummary(filter)}`
          : `${operatorLabel(filter.operator, true).toLocaleLowerCase()} ${targetSummary(filter)}`
        : isScannerRangeOperator(filter.operator)
          ? `${filter.operator === 'outside' ? 'outside ' : ''}${filter.value}–${filter.valueTo ?? ''}`
          : `${operatorLabel(filter.operator, isScannerMovingAverageField(filter.field)).toLocaleLowerCase()} ${filter.value}`;
    if (isScannerIndicatorField(filter.field)) {
      const length = filter.length ?? SCANNER_INDICATOR_DEFAULT_LENGTH[filter.field];
      const timeframe =
        (filter.timeframe as ScannerIndicatorTimeframe | undefined) ??
        SCANNER_DEFAULT_INDICATOR_TIMEFRAME;
      return [
        INDICATOR_SHORT_LABELS[filter.field],
        length,
        INDICATOR_TIMEFRAME_SUMMARIES[timeframe],
        suffix,
        slopeSummary(filter),
      ]
        .filter(Boolean)
        .join(' ');
    }
    if (isScannerLevelField(filter.field)) {
      return [
        label,
        pivotBarsSummary(filter),
        INDICATOR_TIMEFRAME_SUMMARIES[scannerLevelTimeframe(filter)],
        suffix,
      ]
        .filter(Boolean)
        .join(' ');
    }
    return `${label} ${suffix}`;
  };

  const railFilterIdentities = new Set(
    FILTER_RAIL_FIELDS.flatMap((field) => {
      const filter = activeFieldFilters.find((value) => value.field === field);
      return filter ? [scannerFilterIdentity(filter)] : [];
    }),
  );

  const activePresetName = presets.find((preset) => preset.id === activePresetId)?.name;
  /**
   * A scan for "close to breaking out" is worth little without the distance next to the
   * symbol, and the value is parameterized by the chip's pivot bars, so each active S/R
   * filter contributes its own column to the custom view.
   */
  const levelColumns: ScannerTableColumn[] = activeFieldFilters
    .filter(isScannerLevelFilterActive)
    .map((filter) => ({
      key: filter.field as ScannerLevelField,
      label: FILTER_RAIL_LABELS[filter.field] ?? FILTER_LABELS[filter.field],
      sublabel: `${pivotBarsSummary(filter)} ${INDICATOR_TIMEFRAME_SUMMARIES[scannerLevelTimeframe(filter)]}`,
      format: 'percent' as const,
      numeric: true,
      levelFilterIdentity: scannerFilterIdentity(filter),
      resolve: (row: ScannerRow) => resolveScannerLevelValue(row, filter),
    }));
  const tableColumns =
    tableView === 'custom' && levelColumns.length > 0
      ? [...TABLE_COLUMNS.custom, ...levelColumns]
      : TABLE_COLUMNS[tableView];

  const requestScannerExport = async (format: ScannerExportFormat) => {
    if (rows.length === 0 || error || exportFormat) return;
    const controller = new AbortController();
    exportControllerRef.current?.abort();
    exportControllerRef.current = controller;
    setExportFormat(format);
    setExportError('');
    setExportStatusMessage('');

    try {
      const supabase = supabaseRef.current;
      const { data: sessionData } = supabase
        ? await supabase.auth.getSession()
        : { data: { session: null } };
      const accessToken = sessionData.session?.access_token;
      if (!accessToken) throw new Error('Log in again to export scanner results.');

      const response = await fetch(`/api/scanner/export/${format}`, {
        body: JSON.stringify({
          columns: serializeScannerExportColumns(tableColumns),
          filters,
          title: activePresetName ?? 'All markets',
          view: tableView,
        }),
        cache: 'no-store',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json',
        },
        method: 'POST',
        signal: controller.signal,
      });
      if (!response.ok) {
        const payload = (await response.json().catch(() => null)) as { error?: unknown } | null;
        throw new Error(
          typeof payload?.error === 'string'
            ? payload.error
            : `Scanner export failed with HTTP ${response.status}.`,
        );
      }

      const blob = await response.blob();
      controller.signal.throwIfAborted();
      const objectUrl = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = objectUrl;
      link.download = scannerExportFilename(response, format);
      link.hidden = true;
      document.body.append(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(objectUrl), 0);
      setExportStatusMessage(`${format.toUpperCase()} scanner results downloaded.`);
    } catch (exportFailure) {
      if (exportFailure instanceof DOMException && exportFailure.name === 'AbortError') return;
      setExportError(
        exportFailure instanceof Error
          ? exportFailure.message
          : 'The scanner report could not be downloaded.',
      );
    } finally {
      if (exportControllerRef.current === controller) {
        exportControllerRef.current = null;
        setExportFormat(null);
      }
    }
  };

  const movingAverageField: ScannerMovingAverageField | null =
    editingField && isScannerMovingAverageField(editingField) ? editingField : null;
  const contextualPresetSet =
    editingField && !movingAverageField ? contextualFilterPresetSet(editingField) : null;
  const availableEditingPresets = movingAverageField
    ? movingAveragePresets(movingAverageField, editingLength)
    : (contextualPresetSet?.presets ?? []);
  const editingPresets = availableEditingPresets.filter((preset) =>
    `${preset.title} ${preset.description ?? ''}`
      .toLocaleLowerCase()
      .includes(presetSearch.toLocaleLowerCase()),
  );
  const hasPresetList = availableEditingPresets.length > 0;
  const showingPresetList = hasPresetList && !editingManual;
  const editingExistingFilter = editingFilterIdentity
    ? activeFieldFilters.find((filter) => scannerFilterIdentity(filter) === editingFilterIdentity)
    : undefined;
  const selectedPresetId = editingExistingFilter
    ? matchingPresetId(editingExistingFilter, availableEditingPresets)
    : null;
  const editingDialogTitle =
    contextualPresetSet?.title ?? (editingField ? FILTER_LABELS[editingField] : 'Filters');
  const editingDialogContext = contextualPresetSet?.context;
  const manualLabel = movingAverageField ? 'Manual setup' : contextualPresetSet?.manualLabel;
  const editingComparesSeries = movingAverageField !== null && editingTarget !== 'value';
  const editingNeedsValue =
    editingOperator !== 'missing' &&
    (!editingComparesSeries || isScannerPercentOperator(editingOperator));
  const slopeField: ScannerSlopeField | null =
    editingField &&
    isScannerSlopeField(editingField) &&
    editingTimeframe === SCANNER_DEFAULT_INDICATOR_TIMEFRAME
      ? editingField
      : null;
  const editingSlopeFilter = editingField ? editingSlope(editingField) : null;
  /** A condition is chosen but its lookback or band is not typed in yet. */
  const editingSlopeIncomplete = Boolean(editingSlopeOperator) && editingSlopeFilter === null;
  /** An S/R level is being edited but one of its pivot bars is not a usable whole number. */
  const editingPivotBarsIncomplete = Boolean(
    editingField &&
      isScannerLevelField(editingField) &&
      (parseScannerPivotBars(editingLength) === null ||
        parseScannerPivotBars(editingLength2) === null),
  );

  return (
    <main className={styles.shell}>
      <header className={styles.topbar}>
        <div className={styles.brandLockup}>
          <span className={styles.brandMark} aria-hidden="true">
            P
          </span>
          <div>
            <strong>ProCharting</strong>
            <span>Screener</span>
          </div>
        </div>
        <a className={styles.backLink} href="/" aria-label="Back to chart">
          <ArrowLeft size={16} />
          <span>Back to chart</span>
        </a>
      </header>

      <section className={styles.workspace} aria-labelledby="scanner-title">
        <div className={styles.headingRow}>
          <div className={styles.titleStack}>
            <button className={styles.universeButton} type="button" aria-label="Selected markets">
              Stock Screener
              <ChevronDown size={15} />
            </button>
            <h1 id="scanner-title">{activePresetName ?? 'All markets'}</h1>
          </div>
          <div className={styles.headingActions}>
            <div className={styles.presetRow}>
              <Bookmark size={15} aria-hidden="true" />
              <select
                aria-label="Saved scanner presets"
                value={activePresetId}
                onChange={(event) => applyPreset(event.target.value)}
              >
                <option value="">Saved screens</option>
                {presets.map((preset) => (
                  <option key={preset.id} value={preset.id}>
                    {preset.name}
                  </option>
                ))}
              </select>
              <input
                aria-label="Preset name"
                type="text"
                maxLength={80}
                placeholder="Screen name"
                value={presetName}
                onChange={(event) => {
                  setPresetName(event.target.value);
                  markPresetDirty();
                }}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') void savePreset();
                }}
              />
              <button className={styles.saveButton} type="button" onClick={() => void savePreset()}>
                <Save size={14} />
                Save
              </button>
              <button
                className={styles.iconButton}
                type="button"
                aria-label="Delete selected preset"
                disabled={!activePresetId}
                onClick={() => void deletePreset()}
              >
                <Trash2 size={15} />
              </button>
              <span className={styles.presetStatus} role="status">
                {presetStatus}
              </span>
            </div>
            <span className={styles.syncState} data-synced={authUser ? 'true' : 'false'}>
              <span />
              {authUser ? 'Synced' : 'Local presets'}
            </span>
            <button
              className={styles.refreshButton}
              type="button"
              aria-label="Refresh scanner"
              onClick={refreshScanner}
            >
              <RotateCw size={16} />
            </button>
          </div>
        </div>

        <div className={styles.controlDeck}>
          <div className={styles.assetStrip} aria-label="Asset types">
            {SCANNER_ASSET_GROUPS.map((group) => {
              const checked = filters.assetGroups.includes(group);
              return (
                <button
                  className={styles.assetChip}
                  data-checked={checked ? 'true' : 'false'}
                  type="button"
                  key={group}
                  aria-pressed={checked}
                  onClick={() => toggleAssetGroup(group)}
                >
                  {checked && <Check size={13} strokeWidth={2.5} />}
                  {SCANNER_ASSET_LABELS[group]}
                </button>
              );
            })}
          </div>

          <div className={styles.filterRow}>
            <label className={styles.searchField}>
              <Search size={15} aria-hidden="true" />
              <input
                type="search"
                value={filters.query}
                placeholder="Search symbols"
                onChange={(event) => updateFilters({ query: event.target.value })}
              />
            </label>
            {FILTER_RAIL_FIELDS.map((field) => {
              const filter = activeFieldFilters.find((value) => value.field === field);
              const opener = `rail:${field}`;
              if (filter) {
                return (
                  <div className={styles.activeFilter} key={field}>
                    <button
                      type="button"
                      aria-expanded={filterMenuOpen && filterMenuOpener === opener}
                      aria-controls={FILTER_DIALOG_ID}
                      aria-haspopup="dialog"
                      onClick={() => {
                        setFilterMenuOpen(true);
                        setFilterMenuOpener(opener);
                        openFilterEditor(field, scannerFilterIdentity(filter));
                      }}
                    >
                      {filterSummary(filter)}
                    </button>
                    <button
                      type="button"
                      aria-label={`Remove ${FILTER_LABELS[field]} filter`}
                      onClick={() => removeFieldFilter(field, scannerFilterIdentity(filter))}
                    >
                      <X size={13} />
                    </button>
                  </div>
                );
              }
              return (
                <button
                  className={styles.starterFilter}
                  type="button"
                  key={field}
                  aria-expanded={filterMenuOpen && filterMenuOpener === opener}
                  aria-controls={FILTER_DIALOG_ID}
                  aria-haspopup="dialog"
                  onClick={() => {
                    setFilterMenuOpen(true);
                    setFilterMenuOpener(opener);
                    openFilterEditor(field);
                  }}
                >
                  {FILTER_RAIL_LABELS[field] ?? FILTER_LABELS[field]}
                  <ChevronDown size={13} />
                </button>
              );
            })}
            {activeFieldFilters
              .filter((filter) => !railFilterIdentities.has(scannerFilterIdentity(filter)))
              .map((filter) => (
                <div className={styles.activeFilter} key={scannerFilterIdentity(filter)}>
                  <button
                    type="button"
                    aria-expanded={
                      filterMenuOpen &&
                      filterMenuOpener === `active:${scannerFilterIdentity(filter)}`
                    }
                    aria-controls={FILTER_DIALOG_ID}
                    aria-haspopup="dialog"
                    onClick={() => {
                      setFilterMenuOpen(true);
                      setFilterMenuOpener(`active:${scannerFilterIdentity(filter)}`);
                      openFilterEditor(filter.field, scannerFilterIdentity(filter));
                    }}
                  >
                    {filterSummary(filter)}
                  </button>
                  <button
                    type="button"
                    aria-label={`Remove ${FILTER_LABELS[filter.field]} filter`}
                    onClick={() =>
                      removeFieldFilter(filter.field, scannerFilterIdentity(filter))
                    }
                  >
                    <X size={13} />
                  </button>
                </div>
              ))}
            <div className={styles.filterMenuWrap}>
              <button
                className={styles.addFilterButton}
                type="button"
                aria-expanded={filterMenuOpen && filterMenuOpener === 'catalog'}
                aria-controls={FILTER_DIALOG_ID}
                aria-haspopup="dialog"
                onClick={() => {
                  const opening = !filterMenuOpen;
                  setFilterMenuOpen(opening);
                  setFilterMenuOpener(opening ? 'catalog' : null);
                  setEditingField(null);
                  setEditingFilterIdentity(null);
                  setFilterSearch('');
                }}
              >
                <Plus size={15} />
                Add filter
              </button>
              {filterMenuOpen && (
                <div
                  id={FILTER_DIALOG_ID}
                  className={styles.filterDialog}
                  role="dialog"
                  aria-label={editingField ? `${FILTER_LABELS[editingField]} filter` : 'Filters'}
                >
                  <div className={styles.filterDialogHeader}>
                    {editingField && (
                      <button
                        type="button"
                        aria-label={
                          hasPresetList && editingManual && !editingFromCatalog
                            ? 'Back to preset conditions'
                            : 'Back to filter list'
                        }
                        onClick={() => {
                          if (hasPresetList && editingManual && !editingFromCatalog) {
                            setEditingManual(false);
                            return;
                          }
                          setEditingField(null);
                          setEditingFilterIdentity(null);
                          setEditingFromCatalog(false);
                        }}
                      >
                        <ArrowLeft size={16} />
                      </button>
                    )}
                    <div className={styles.filterDialogTitle}>
                      <strong>{editingDialogTitle}</strong>
                      {editingDialogContext && <span>{editingDialogContext}</span>}
                    </div>
                    <button
                      type="button"
                      aria-label="Close filters"
                      onClick={() => {
                        setFilterMenuOpen(false);
                        setFilterMenuOpener(null);
                        setEditingFilterIdentity(null);
                      }}
                    >
                      <X size={16} />
                    </button>
                  </div>

                  {!editingField ? (
                    <div className={styles.filterCatalog}>
                      <label className={styles.catalogSearch}>
                        <Search size={15} />
                        <input
                          type="search"
                          aria-label="Search available filters"
                          placeholder="Search filters"
                          value={filterSearch}
                          onChange={(event) => setFilterSearch(event.target.value)}
                          autoFocus
                        />
                      </label>
                      {FILTER_CATALOG.map((category) => {
                        const fields = category.fields.filter((field) =>
                          FILTER_LABELS[field]
                            .toLocaleLowerCase()
                            .includes(filterSearch.toLocaleLowerCase()),
                        );
                        if (fields.length === 0) return null;
                        return (
                          <section key={category.title}>
                            <h2>
                              {category.title}
                              <span>{fields.length}</span>
                            </h2>
                            {fields.map((field) => (
                              <button
                                type="button"
                                key={field}
                                onClick={() =>
                                  openFilterEditor(field, undefined, !isScannerMovingAverageField(field))
                                }
                              >
                                <span>{FILTER_LABELS[field]}</span>
                                {activeFieldFilters.some((filter) => filter.field === field) && (
                                  <Check size={15} />
                                )}
                              </button>
                            ))}
                          </section>
                        );
                      })}
                    </div>
                  ) : (
                    <div className={styles.filterEditor}>
                      {isScannerIndicatorField(editingField) && (
                        <div
                          className={styles.indicatorParameters}
                          aria-label="Indicator parameters"
                        >
                          {isScannerCrossField(editingField) ? (
                            <>
                              <label className={styles.parameterField}>
                                <span>Fast length</span>
                                <select
                                  aria-label="Fast length"
                                  value={editingLength}
                                  onChange={(event) => setEditingLength(event.target.value)}
                                >
                                  {SCANNER_INDICATOR_LENGTHS[editingField].map((length) => (
                                    <option key={length} value={length}>
                                      {length}
                                    </option>
                                  ))}
                                </select>
                              </label>
                              <label className={styles.parameterField}>
                                <span>Slow length</span>
                                <select
                                  aria-label="Slow length"
                                  value={editingLength2}
                                  onChange={(event) => setEditingLength2(event.target.value)}
                                >
                                  {SCANNER_INDICATOR_LENGTHS[editingField].map((length) => (
                                    <option key={length} value={length}>
                                      {length}
                                    </option>
                                  ))}
                                </select>
                              </label>
                            </>
                          ) : SCANNER_INDICATOR_LENGTHS[editingField].length > 0 ? (
                            <label className={styles.parameterField}>
                              <span>Length</span>
                              <select
                                aria-label="Length"
                                value={editingLength}
                                onChange={(event) => setEditingLength(event.target.value)}
                              >
                                {SCANNER_INDICATOR_LENGTHS[editingField].map((length) => (
                                  <option key={length} value={length}>
                                    {length}
                                  </option>
                                ))}
                              </select>
                            </label>
                          ) : null}
                          <label className={styles.parameterField}>
                            <span>Timeframe</span>
                            <select
                              aria-label="Timeframe"
                              value={editingTimeframe}
                              onChange={(event) =>
                                changeEditingTimeframe(
                                  event.target.value as ScannerIndicatorTimeframe,
                                )
                              }
                            >
                              {SCANNER_INDICATOR_TIMEFRAMES.map((timeframe) => (
                                <option key={timeframe} value={timeframe}>
                                  {INDICATOR_TIMEFRAME_LABELS[timeframe]}
                                </option>
                              ))}
                            </select>
                          </label>
                        </div>
                      )}
                      {isScannerLevelField(editingField) && (
                        <div className={styles.indicatorParameters} aria-label="Pivot parameters">
                          <label className={styles.parameterField}>
                            <span>Left bars</span>
                            <input
                              type="text"
                              inputMode="numeric"
                              aria-label="Left bars"
                              value={editingLength}
                              onChange={(event) => setEditingLength(event.target.value)}
                            />
                          </label>
                          <label className={styles.parameterField}>
                            <span>Right bars</span>
                            <input
                              type="text"
                              inputMode="numeric"
                              aria-label="Right bars"
                              value={editingLength2}
                              onChange={(event) => setEditingLength2(event.target.value)}
                            />
                          </label>
                          <label className={styles.parameterField}>
                            <span>Timeframe</span>
                            <select
                              aria-label="Timeframe"
                              value={editingTimeframe}
                              onChange={(event) =>
                                setEditingTimeframe(event.target.value as ScannerIndicatorTimeframe)
                              }
                            >
                              {SCANNER_INDICATOR_TIMEFRAMES.map((timeframe) => (
                                <option key={timeframe} value={timeframe}>
                                  {INDICATOR_TIMEFRAME_LABELS[timeframe]}
                                </option>
                              ))}
                            </select>
                          </label>
                        </div>
                      )}
                      {showingPresetList ? (
                        <>
                          <label className={styles.catalogSearch}>
                            <Search size={15} />
                            <input
                              type="search"
                              aria-label="Search conditions"
                              placeholder="Search"
                              value={presetSearch}
                              onChange={(event) => setPresetSearch(event.target.value)}
                              autoFocus
                            />
                          </label>
                          <div className={styles.conditionList} aria-label="Preset conditions">
                            {editingPresets.map((preset) => (
                              <button
                                className={styles.conditionRow}
                                type="button"
                                key={preset.id}
                                aria-pressed={selectedPresetId === preset.id}
                                onClick={() => applyFilterPreset(preset)}
                              >
                                <strong>{preset.title}</strong>
                                {preset.description && <span>{preset.description}</span>}
                                {selectedPresetId === preset.id && <Check size={15} />}
                              </button>
                            ))}
                          </div>
                          <div className={styles.editorActions}>
                            {editingFilterIdentity && (
                              <button
                                className={styles.removeFilterButton}
                                type="button"
                                onClick={() => {
                                  removeFieldFilter(editingField, editingFilterIdentity);
                                  setFilterMenuOpen(false);
                                  setFilterMenuOpener(null);
                                }}
                              >
                                Remove
                              </button>
                            )}
                            {manualLabel && (
                              <button
                                className={styles.manualLink}
                                type="button"
                                onClick={() => setEditingManual(true)}
                              >
                                <SlidersHorizontal size={14} />
                                {manualLabel}
                              </button>
                            )}
                          </div>
                        </>
                      ) : (
                        <>
                      {isScannerCrossField(editingField) ? (
                        <label className={styles.editorField}>
                          <span>Direction</span>
                          <select
                            aria-label="Direction"
                            value={editingValue}
                            onChange={(event) => setEditingValue(event.target.value)}
                            autoFocus
                          >
                            {Object.entries(CROSS_DIRECTION_LABELS).map(([value, label]) => (
                              <option key={value} value={value}>
                                {label}
                              </option>
                            ))}
                          </select>
                        </label>
                      ) : (
                        <>
                          <label className={styles.editorField}>
                            <span>Condition</span>
                            <select
                              value={editingOperator}
                              onChange={(event) =>
                                changeEditingOperator(event.target.value as ScannerFilterOperator)
                              }
                            >
                              {(movingAverageField
                                ? SCANNER_MOVING_AVERAGE_OPERATORS
                                : COMPARABLE_FILTERS.has(editingField)
                                  ? (['gt', 'gte', 'lt', 'lte', 'eq', 'between'] as const)
                                  : (['is', 'isNot', 'contains'] as const)
                              ).map((operator) => (
                                <option key={operator} value={operator}>
                                  {operatorLabel(
                                    operator as ScannerFilterOperator,
                                    movingAverageField !== null,
                                  )}
                                </option>
                              ))}
                            </select>
                          </label>
                          {isScannerPercentOperator(editingOperator) && (
                            <>
                              <div className={styles.valueFields}>
                                <label className={styles.editorField}>
                                  <span>From %</span>
                                  <input
                                    aria-label="From percent"
                                    type="text"
                                    inputMode="decimal"
                                    value={editingValue}
                                    onChange={(event) => setEditingValue(event.target.value)}
                                    placeholder="0"
                                    autoFocus
                                  />
                                </label>
                                <label className={styles.editorField}>
                                  <span>To %</span>
                                  <input
                                    aria-label="To percent"
                                    type="text"
                                    inputMode="decimal"
                                    value={editingValueTo}
                                    onChange={(event) => setEditingValueTo(event.target.value)}
                                    placeholder="Any"
                                  />
                                </label>
                              </div>
                              <p className={styles.numericHint}>
                                How far {movingAverageField ? INDICATOR_SHORT_LABELS[movingAverageField] : 'the average'}{' '}
                                sits {editingOperator === 'abovePercent' ? 'above' : 'below'} the
                                target. Leave To empty to keep the band open-ended.
                              </p>
                            </>
                          )}
                          {movingAverageField && (
                            <div className={styles.targetFields}>
                              <label className={styles.editorField}>
                                <span>Target</span>
                                <select
                                  aria-label="Target"
                                  value={editingTarget}
                                  onChange={(event) =>
                                    changeEditingTarget(event.target.value as ScannerFilterTarget)
                                  }
                                >
                                  <optgroup label="Target">
                                    {PRICE_TARGETS.filter(
                                      (target) =>
                                        target !== 'value' ||
                                        (!isScannerPercentOperator(editingOperator) &&
                                          !isScannerCrossOperator(editingOperator)),
                                    ).map((target) => (
                                      <option key={target} value={target}>
                                        {TARGET_LABELS[target]}
                                      </option>
                                    ))}
                                  </optgroup>
                                  <optgroup label="Indicators">
                                    {SCANNER_FILTER_TARGETS.filter(
                                      (target) => !PRICE_TARGETS.includes(target),
                                    ).map((target) => (
                                      <option key={target} value={target}>
                                        {TARGET_LABELS[target]}
                                      </option>
                                    ))}
                                  </optgroup>
                                </select>
                              </label>
                              {SCANNER_TARGET_LENGTHS[editingTarget] && (
                                <label className={styles.editorField}>
                                  <span>Target length</span>
                                  <select
                                    aria-label="Target length"
                                    value={editingTargetLength}
                                    onChange={(event) => setEditingTargetLength(event.target.value)}
                                  >
                                    {SCANNER_TARGET_LENGTHS[editingTarget]?.map((length) => (
                                      <option key={length} value={length}>
                                        {length}
                                      </option>
                                    ))}
                                  </select>
                                </label>
                              )}
                              {SCANNER_TARGET_LINES[editingTarget] && (
                                <label className={styles.editorField}>
                                  <span>Target line</span>
                                  <select
                                    aria-label="Target line"
                                    value={editingTargetLine}
                                    onChange={(event) => setEditingTargetLine(event.target.value)}
                                  >
                                    {SCANNER_TARGET_LINES[editingTarget]?.map((line) => (
                                      <option key={line} value={line}>
                                        {TARGET_LINE_LABELS[line] ?? line}
                                      </option>
                                    ))}
                                  </select>
                                </label>
                              )}
                            </div>
                          )}
                          {editingNeedsValue && !isScannerPercentOperator(editingOperator) && (
                            <div className={styles.valueFields}>
                              <label className={styles.editorField}>
                                <span>
                                  {isScannerRangeOperator(editingOperator) ? 'From' : 'Value'}
                                </span>
                                <input
                                  type={filterInputType(editingField)}
                                  value={editingValue}
                                  onChange={(event) => setEditingValue(event.target.value)}
                                  placeholder={filterInputPlaceholder(editingField)}
                                  autoFocus
                                />
                              </label>
                              {isScannerRangeOperator(editingOperator) && (
                                <label className={styles.editorField}>
                                  <span>To</span>
                                  <input
                                    type={filterInputType(editingField)}
                                    value={editingValueTo}
                                    onChange={(event) => setEditingValueTo(event.target.value)}
                                    placeholder={filterInputPlaceholder(editingField)}
                                  />
                                </label>
                              )}
                            </div>
                          )}
                        </>
                      )}
                      {slopeField && (
                        <>
                          <div className={styles.valueFields}>
                            <label className={styles.editorField}>
                              <span>And its own slope</span>
                              <select
                                aria-label="Slope"
                                value={editingSlopeOperator}
                                onChange={(event) =>
                                  changeEditingSlopeOperator(event.target.value)
                                }
                              >
                                <option value="">No slope condition</option>
                                {SCANNER_SLOPE_OPERATORS.map((operator) => (
                                  <option key={operator} value={operator}>
                                    {SLOPE_OPERATOR_LABELS[operator]}
                                  </option>
                                ))}
                              </select>
                            </label>
                            {editingSlopeOperator && (
                              <label className={styles.editorField}>
                                <span>Bars ago</span>
                                <input
                                  aria-label="Bars ago"
                                  type="text"
                                  inputMode="numeric"
                                  value={editingSlopeLookback}
                                  onChange={(event) =>
                                    setEditingSlopeLookback(event.target.value)
                                  }
                                  placeholder="10"
                                />
                              </label>
                            )}
                          </div>
                          {editingSlopeOperator &&
                            isScannerPercentOperator(
                              editingSlopeOperator as ScannerFilterOperator,
                            ) && (
                              <div className={styles.valueFields}>
                                <label className={styles.editorField}>
                                  <span>Move from %</span>
                                  <input
                                    aria-label="Slope move from"
                                    type="text"
                                    inputMode="decimal"
                                    value={editingSlopeValue}
                                    onChange={(event) =>
                                      setEditingSlopeValue(event.target.value)
                                    }
                                    placeholder="0"
                                  />
                                </label>
                                <label className={styles.editorField}>
                                  <span>Move to %</span>
                                  <input
                                    aria-label="Slope move to"
                                    type="text"
                                    inputMode="decimal"
                                    value={editingSlopeValueTo}
                                    onChange={(event) =>
                                      setEditingSlopeValueTo(event.target.value)
                                    }
                                    placeholder="Any"
                                  />
                                </label>
                              </div>
                            )}
                          {editingSlopeOperator && (
                            <p className={styles.numericHint}>
                              {INDICATOR_SHORT_LABELS[slopeField]}{' '}
                              {editingLength || SCANNER_INDICATOR_DEFAULT_LENGTH[slopeField]} today
                              against itself {editingSlopeLookback.trim() || '10'} daily bars ago,
                              rebuilt from daily closes. Up to{' '}
                              {SCANNER_MAX_SLOPE_LOOKBACK} bars.
                            </p>
                          )}
                        </>
                      )}
                      {isScannerCrossField(editingField) && editingLength === editingLength2 && (
                        <p className={styles.numericHint}>
                          Fast and slow lengths must be different.
                        </p>
                      )}
                      {isScannerLevelField(editingField) &&
                        (editingPivotBarsIncomplete ? (
                          <p className={styles.numericHint}>
                            Left and right bars must be whole bars, 1–{SCANNER_MAX_PIVOT_BARS}.
                          </p>
                        ) : (
                          <p className={styles.numericHint}>
                            Distance from the last price to the most recent confirmed pivot{' '}
                            {editingField === 'srResistanceDistance' ? 'high' : 'low'}, with{' '}
                            {editingLength} bars left and {editingLength2} right, rebuilt from{' '}
                            {INDICATOR_TIMEFRAME_SUMMARIES[editingTimeframe]} bars exactly as the
                            S/R Breaks indicator draws it. Positive means the level is still{' '}
                            {editingField === 'srResistanceDistance' ? 'above' : 'below'} price;
                            negative means price already broke it.
                          </p>
                        ))}
                      {NUMERIC_FILTERS.has(editingField) &&
                        !isScannerIndicatorField(editingField) &&
                        !isScannerLevelField(editingField) && (
                          <p className={styles.numericHint}>
                            Use K, M, B, or T for thousands, millions, billions, or trillions.
                          </p>
                        )}
                      <div className={styles.editorActions}>
                        {editingFilterIdentity && (
                          <button
                            className={styles.removeFilterButton}
                            type="button"
                            onClick={() => {
                              removeFieldFilter(editingField, editingFilterIdentity);
                              setFilterMenuOpen(false);
                              setFilterMenuOpener(null);
                            }}
                          >
                            Remove
                          </button>
                        )}
                        <button
                          className={styles.applyFilterButton}
                          type="button"
                          disabled={
                            (editingNeedsValue &&
                              !editingValue.trim() &&
                              editingSlopeFilter === null) ||
                            editingSlopeIncomplete ||
                            editingPivotBarsIncomplete ||
                            (isScannerCrossField(editingField) && editingLength === editingLength2) ||
                            (isScannerRangeOperator(editingOperator) && !editingValueTo.trim())
                          }
                          onClick={() => applyFieldFilter()}
                        >
                          Apply
                        </button>
                      </div>
                        </>
                      )}
                    </div>
                  )}
                </div>
              )}
            </div>
            <button
              className={styles.resetButton}
              type="button"
              aria-label="Reset options"
              onClick={resetFilters}
            >
              Reset
            </button>
          </div>
        </div>

        {warnings.length > 0 && (
          <div className={styles.warning} role="status">
            {warnings.join(' ')}
          </div>
        )}

        {exportError && (
          <div className={styles.exportError} role="alert">
            <strong>Export unavailable</strong>
            <span>{exportError}</span>
          </div>
        )}

        <div className={styles.viewBar}>
          <div className={styles.viewMode} aria-label="Result display">
            <button type="button" aria-pressed="true" aria-label="Table view">
              <Table2 size={18} />
            </button>
            <button
              type="button"
              aria-pressed={tableView === 'performance'}
              aria-label="Performance view"
              onClick={() => changeTableView('performance')}
            >
              <LineChart size={18} />
            </button>
          </div>
          <div className={styles.viewTabs} role="tablist" aria-label="Scanner data views">
            {TABLE_VIEWS.map((view) => (
              <button
                type="button"
                role="tab"
                aria-selected={tableView === view.id}
                key={view.id}
                onClick={() => changeTableView(view.id)}
              >
                {view.label}
              </button>
            ))}
          </div>
          {rows.length > 0 && !error && (
            <div className={styles.exportActions} role="group" aria-label="Export scanner results">
              <button
                className={styles.exportButton}
                type="button"
                aria-busy={exportFormat === 'csv'}
                aria-label="Export scanner results as CSV"
                disabled={exportFormat !== null}
                onClick={() => void requestScannerExport('csv')}
              >
                {exportFormat === 'csv' ? 'Preparing…' : 'CSV'}
              </button>
              <button
                className={styles.exportButton}
                type="button"
                aria-busy={exportFormat === 'pdf'}
                aria-label="Export scanner results as PDF"
                disabled={exportFormat !== null}
                onClick={() => void requestScannerExport('pdf')}
              >
                {exportFormat === 'pdf' ? 'Preparing…' : 'PDF'}
              </button>
            </div>
          )}
          <div className={styles.viewActions}>
            <span>
              {updatedAt
                ? `Updated ${new Date(updatedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`
                : 'Loading market data'}
            </span>
            <button
              type="button"
              aria-label="Refresh scanner results"
              onClick={refreshScanner}
            >
              <RotateCw size={16} />
            </button>
            <button
              type="button"
              aria-label="More scanner views"
              onClick={() => changeTableView('overview')}
            >
              <MoreHorizontal size={17} />
            </button>
          </div>
          <span className={styles.srOnly} aria-live="polite">
            {exportStatusMessage}
          </span>
        </div>

        <section className={styles.tablePanel} aria-label="Scanner results">
          <div className={styles.tableViewport} aria-busy={loading}>
            <table className={styles.table}>
              <thead>
                <tr>
                  {tableColumns.map((column) =>
                    column.sort ? (
                      <SortHeader
                        key={column.key}
                        label={column.label}
                        sublabel={
                          column.key === 'symbol' ? total.toLocaleString() : column.sublabel
                        }
                        sort={column.sort}
                        filters={filters}
                        onSort={changeSort}
                        numeric={column.numeric}
                      />
                    ) : (
                      <th
                        className={column.numeric ? styles.numeric : undefined}
                        key={`${column.key}:${column.sublabel ?? ''}`}
                      >
                        <span>{column.label}</span>
                        {column.sublabel && <small>{column.sublabel}</small>}
                      </th>
                    ),
                  )}
                </tr>
              </thead>
              <tbody>
                {!error &&
                  rows.map((row) => {
                    return (
                      <tr
                        key={`${row.venue}:${row.symbol}`}
                        tabIndex={0}
                        role="link"
                        aria-label={`Open ${row.symbol} chart`}
                        onClick={() => openChart(row)}
                        onKeyDown={(event) => {
                          if (event.key === 'Enter' || event.key === ' ') openChart(row);
                        }}
                      >
                        {tableColumns.map((column) => {
                          if (column.key === 'symbol') {
                            return (
                              <td className={styles.symbolCell} key={column.key}>
                                <span
                                  className={styles.assetBadge}
                                  data-asset-icon={row.symbol}
                                  style={
                                    {
                                      '--asset-color': row.color ?? '#5078ff',
                                    } as React.CSSProperties
                                  }
                                >
                                  <span className={styles.assetBadgeFallback}>
                                    {getAssetIconFallback(row.symbol)}
                                  </span>
                                  {row.iconUrl && (
                                    <img
                                      key={row.iconUrl}
                                      src={row.iconUrl}
                                      alt=""
                                      loading="lazy"
                                      decoding="async"
                                      draggable={false}
                                      onError={(event) => {
                                        event.currentTarget.style.display = 'none';
                                      }}
                                    />
                                  )}
                                </span>
                                <span>
                                  <strong>{row.symbol}</strong>
                                  <small>{row.name}</small>
                                </span>
                              </td>
                            );
                          }
                          return (
                            <td
                              className={column.numeric ? styles.numeric : undefined}
                              data-tone={tableValueTone(row, column)}
                              key={`${column.key}:${column.sublabel ?? ''}`}
                            >
                              {formatScannerTableValue(row, column)}
                            </td>
                          );
                        })}
                      </tr>
                    );
                  })}
              </tbody>
            </table>

            {loading && rows.length === 0 && (
              <div className={styles.tableState}>
                <span className={styles.spinner} />
                Scanning selected markets…
              </div>
            )}
            {!loading && error && rows.length === 0 && (
              <div className={styles.tableState} role="alert">
                <strong>Scanner unavailable</strong>
                <span>{error}</span>
                <button type="button" onClick={refreshScanner}>
                  Try again
                </button>
              </div>
            )}
            {!loading && !error && rows.length === 0 && (
              <div className={styles.tableState}>
                <strong>No assets match</strong>
                <span>Broaden the price, change, or traded-value range.</span>
                <button type="button" onClick={resetFilters}>
                  Reset filters
                </button>
              </div>
            )}
          </div>

          <footer className={styles.resultsFooter}>
            <span>
              {rows.length.toLocaleString()} of {total.toLocaleString()} results loaded
            </span>
            <div className={styles.loadMoreStatus} ref={loadMoreRef} aria-live="polite">
              {loading && rows.length > 0 ? (
                <>
                  <span className={styles.spinnerSmall} />
                  Loading more results…
                </>
              ) : loadMoreError ? (
                <>
                  <span role="alert">More results could not be loaded.</span>
                  <button type="button" onClick={() => setRefreshNonce((value) => value + 1)}>
                    Try again
                  </button>
                </>
              ) : hasMore ? (
                <span>Scroll to load more</span>
              ) : total > 0 ? (
                <span>All results loaded</span>
              ) : null}
            </div>
          </footer>
        </section>
      </section>
    </main>
  );
}

function SortHeader({
  label,
  sublabel,
  sort,
  filters,
  onSort,
  numeric = false,
}: {
  label: string;
  sublabel?: string;
  sort: ScannerSortKey;
  filters: ScannerFilterState;
  onSort: (sort: ScannerSortKey) => void;
  numeric?: boolean;
}) {
  const active = filters.sort === sort;
  return (
    <th
      className={numeric ? styles.numeric : undefined}
      aria-sort={active ? (filters.direction === 'asc' ? 'ascending' : 'descending') : 'none'}
    >
      <button type="button" onClick={() => onSort(sort)}>
        <span className={styles.headerLabel}>
          {label}
          {sublabel && <small>{sublabel}</small>}
        </span>
        <span className={styles.sortArrow} aria-hidden="true">
          {active ? (filters.direction === 'asc' ? '↑' : '↓') : '↕'}
        </span>
      </button>
    </th>
  );
}

/**
 * The screener sits outside the free tier — a signed-out visitor gets the daily
 * chart and drawing tools on `/`, and this page behind an account wall.
 */
export default function ScannerPage() {
  return (
    <AuthGate feature="the Screener">
      <ScannerWorkspace />
    </AuthGate>
  );
}
