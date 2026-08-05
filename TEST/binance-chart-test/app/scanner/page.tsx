'use client';

import { createClient, type SupabaseClient, type User } from '@supabase/supabase-js';
import {
  ArrowLeft,
  Bookmark,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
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
  SCANNER_MAX_SLOPE_LOOKBACK,
  SCANNER_MOVING_AVERAGE_OPERATORS,
  SCANNER_NUMERIC_FILTER_FIELDS,
  SCANNER_SLOPE_OPERATORS,
  SCANNER_FILTER_TARGETS,
  SCANNER_TARGET_LENGTHS,
  SCANNER_TARGET_LINES,
  isScannerCrossField,
  isScannerCrossOperator,
  isScannerFieldFilterActive,
  isScannerFilterState,
  isScannerIndicatorField,
  isScannerMovingAverageField,
  isScannerPercentOperator,
  isScannerRangeOperator,
  isScannerSlopeField,
  isScannerSlopeFilterActive,
  isScannerTableView,
  parseScannerNumber,
  parseScannerPresetDefinition,
  parseScannerSlopeLookback,
  scannerFilterIdentity,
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
  type ScannerMovingAverageField,
  type ScannerPreset,
  type ScannerResponse,
  type ScannerRow,
  type ScannerSlopeField,
  type ScannerSortKey,
  type ScannerTableView,
} from '@/lib/scanner';
import { getAssetIconFallback } from '@/lib/assetIcons';
import styles from './scanner.module.css';

const PAGE_SIZE = 50;
const MAX_PRESETS = 20;
const PRESET_STORAGE_KEY = 'procharting.scannerPresets';
const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL;
const SUPABASE_PUBLISHABLE_KEY =
  process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ?? process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

const ASSET_LABELS: Record<ScannerAssetGroup, string> = {
  stocks: 'Stocks',
  indices: 'Indices',
  spot: 'Spot crypto',
  futures: 'Perpetual futures',
};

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
  macd: 'Moving Average Convergence Divergence (MACD)',
  macdSignal: 'Moving Average Convergence Divergence Signal (MACD Signal)',
  atr: 'Average True Range (ATR)',
  atrPercent: 'Average True Range Percent (ATR %)',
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

type TableValueFormat =
  | 'analyst'
  | 'change'
  | 'compact'
  | 'compactCurrency'
  | 'percent'
  | 'price'
  | 'ratio'
  | 'text';

interface ScannerTableColumn {
  key: keyof ScannerRow;
  label: string;
  sublabel?: string;
  format: TableValueFormat;
  numeric?: boolean;
  sort?: ScannerSortKey;
  tone?: 'analyst' | 'change';
}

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
    { key: 'marketCap', label: 'Mkt cap', format: 'compactCurrency', numeric: true },
    { key: 'peRatio', label: 'P/E', format: 'ratio', numeric: true },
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
    { key: 'marketCap', label: 'Market cap', format: 'compactCurrency', numeric: true },
    { key: 'enterpriseValue', label: 'Enterprise value', format: 'compactCurrency', numeric: true },
    { key: 'peRatio', label: 'P/E', format: 'ratio', numeric: true },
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

interface MovingAveragePreset {
  id: string;
  title: string;
  description: string;
  filter: Pick<ScannerFieldFilter, 'operator' | 'value' | 'valueTo' | 'target' | 'targetLength'>;
}

/**
 * The comparison averages a preset list offers: TradingView shows the two nearest standard
 * long lengths that are not the one being configured (with length 50 that is 200 and 100).
 */
const PRESET_COMPARISON_LENGTHS = ['200', '100', '50', '20'];

const movingAveragePresets = (
  field: ScannerMovingAverageField,
  length: string,
): MovingAveragePreset[] => {
  const label = INDICATOR_SHORT_LABELS[field];
  const presets: MovingAveragePreset[] = [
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
  presets: readonly MovingAveragePreset[],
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

const createSupabaseClient = (): SupabaseClient | null => {
  if (typeof window === 'undefined' || !SUPABASE_URL || !SUPABASE_PUBLISHABLE_KEY) return null;
  return createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY);
};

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

const formatPrice = (value: number, currency: string) => {
  const absolute = Math.abs(value);
  const maximumFractionDigits = absolute >= 100 ? 2 : absolute >= 1 ? 4 : 8;
  return `${value.toLocaleString('en-US', { maximumFractionDigits })}${currency ? ` ${currency}` : ''}`;
};

const formatChange = (value: number, currency: string) =>
  `${value.toLocaleString('en-US', { maximumFractionDigits: 4 })}${currency ? ` ${currency}` : ''}`;

const formatCompact = (value: number) =>
  Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 2 }).format(value);

const formatPercent = (value: number) => `${value > 0 ? '+' : ''}${value.toFixed(2)}%`;

const formatAnalystRating = (value: number) => {
  if (value <= 1.5) return 'Strong buy';
  if (value <= 2.5) return 'Buy';
  if (value < 3.5) return 'Neutral';
  if (value < 4.5) return 'Sell';
  return 'Strong sell';
};

const formatTableValue = (row: ScannerRow, column: ScannerTableColumn) => {
  const value = row[column.key];
  if (column.key === 'assetGroup') return ASSET_LABELS[row.assetGroup];
  if (value === undefined || value === null || value === '') return '—';
  if (column.format === 'text') return String(value);
  if (typeof value !== 'number') return String(value);
  if (column.format === 'analyst') return formatAnalystRating(value);
  if (column.format === 'change') {
    return `${value > 0 ? '+' : ''}${formatChange(value, row.currency)}`;
  }
  if (column.format === 'compact') return formatCompact(value);
  if (column.format === 'compactCurrency') {
    return `${formatCompact(value)}${row.currency ? ` ${row.currency}` : ''}`;
  }
  if (column.format === 'percent') return formatPercent(value);
  if (column.format === 'price') return formatPrice(value, row.currency);
  return value.toLocaleString('en-US', { maximumFractionDigits: 2 });
};

const tableValueTone = (row: ScannerRow, column: ScannerTableColumn) => {
  const value = row[column.key];
  if (typeof value !== 'number' || !column.tone) return undefined;
  if (column.tone === 'analyst') {
    return value <= 2.5 ? 'positive' : value >= 3.5 ? 'negative' : 'flat';
  }
  return value > 0 ? 'positive' : value < 0 ? 'negative' : 'flat';
};

const scannerParams = (filters: ScannerFilterState, page: number) => {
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
    offset: String(page * PAGE_SIZE),
    limit: String(PAGE_SIZE),
  });
  params.set('filters', JSON.stringify(filters.fieldFilters ?? []));
  return params;
};

export default function ScannerPage() {
  const supabaseRef = useRef<SupabaseClient | null>(null);
  const presetStatusRevisionRef = useRef(0);
  const [filters, setFilters] = useState<ScannerFilterState>({ ...DEFAULT_SCANNER_FILTERS });
  const [rows, setRows] = useState<ScannerRow[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [warnings, setWarnings] = useState<string[]>([]);
  const [updatedAt, setUpdatedAt] = useState(0);
  const [refreshNonce, setRefreshNonce] = useState(0);
  const [presets, setPresets] = useState<ScannerPreset[]>([]);
  const [activePresetId, setActivePresetId] = useState('');
  const [presetName, setPresetName] = useState('');
  const [presetStatus, setPresetStatus] = useState('');
  const [authUser, setAuthUser] = useState<User | null>(null);
  const [filterMenuOpen, setFilterMenuOpen] = useState(false);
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
  const [presetSearch, setPresetSearch] = useState('');
  /** Empty means the chip carries no slope condition. */
  const [editingSlopeOperator, setEditingSlopeOperator] = useState('');
  const [editingSlopeLookback, setEditingSlopeLookback] = useState('');
  const [editingSlopeValue, setEditingSlopeValue] = useState('');
  const [editingSlopeValueTo, setEditingSlopeValueTo] = useState('');

  const markPresetDirty = useCallback(() => {
    if (!activePresetId) return;
    presetStatusRevisionRef.current += 1;
    setPresetStatus('Unsaved changes.');
  }, [activePresetId]);

  const updateFilters = useCallback(
    (patch: Partial<ScannerFilterState>) => {
      setFilters((current) => ({ ...current, ...patch }));
      setPage(0);
      markPresetDirty();
    },
    [markPresetDirty],
  );

  useEffect(() => {
    setPresets(loadLocalPresets());
  }, []);

  useEffect(() => {
    const supabase = createSupabaseClient();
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
      setError('');
      try {
        const response = await fetch(`/api/scanner?${scannerParams(filters, page)}`, {
          signal: controller.signal,
        });
        const data = await response.json();
        if (!response.ok) throw new Error(data?.error || 'Scanner data could not be loaded.');
        const scannerData = data as ScannerResponse;
        setRows(scannerData.rows);
        setTotal(scannerData.total);
        setWarnings(scannerData.warnings);
        setUpdatedAt(scannerData.updatedAt);
      } catch (fetchError) {
        if (controller.signal.aborted) return;
        setRows([]);
        setTotal(0);
        setWarnings([]);
        setError(
          fetchError instanceof Error ? fetchError.message : 'Scanner data could not be loaded.',
        );
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    }, 250);

    return () => {
      controller.abort();
      window.clearTimeout(handle);
    };
  }, [filters, page, refreshNonce]);

  const pageCount = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const resultStart = total === 0 ? 0 : page * PAGE_SIZE + 1;
  const resultEnd = Math.min(total, (page + 1) * PAGE_SIZE);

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
    setPage(0);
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
    setPage(0);
    markPresetDirty();
    setFilterMenuOpen(false);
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

  const openFilterEditor = (field: ScannerFilterField, filterIdentity?: string) => {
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
    // A moving average opens on its preset list; an existing filter that no preset produced
    // reopens straight into the manual setup that built it.
    setEditingManual(
      isScannerMovingAverageField(field)
        ? Boolean(existing) && !matchingPresetId(existing!, movingAveragePresets(field, length))
        : true,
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
    const needsValue = !comparesSeries || isScannerPercentOperator(operator);
    const slope = editingSlope(editingField);
    // A slope can carry the chip on its own, so the main condition may stay empty.
    if (needsValue && !value && !slope) return;
    if (isScannerCrossField(editingField) && editingLength === editingLength2) return;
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

  const applyMovingAveragePreset = (preset: MovingAveragePreset) => {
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

  const applyQuickPriceFilter = (operator: ScannerFilterOperator, value: string, valueTo = '') => {
    setEditingOperator(operator);
    setEditingValue(value);
    setEditingValueTo(valueTo);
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
    return `${FILTER_RAIL_LABELS[filter.field] ?? FILTER_LABELS[filter.field]} ${suffix}`;
  };

  const railFilterIdentities = new Set(
    FILTER_RAIL_FIELDS.flatMap((field) => {
      const filter = activeFieldFilters.find((value) => value.field === field);
      return filter ? [scannerFilterIdentity(filter)] : [];
    }),
  );

  const activePresetName = presets.find((preset) => preset.id === activePresetId)?.name;
  const tableColumns = TABLE_COLUMNS[tableView];

  const movingAverageField: ScannerMovingAverageField | null =
    editingField && isScannerMovingAverageField(editingField) ? editingField : null;
  const editingPresets = movingAverageField
    ? movingAveragePresets(movingAverageField, editingLength).filter((preset) =>
        `${preset.title} ${preset.description}`
          .toLocaleLowerCase()
          .includes(presetSearch.toLocaleLowerCase()),
      )
    : [];
  const editingComparesSeries = movingAverageField !== null && editingTarget !== 'value';
  const editingNeedsValue = !editingComparesSeries || isScannerPercentOperator(editingOperator);
  const slopeField: ScannerSlopeField | null =
    editingField &&
    isScannerSlopeField(editingField) &&
    editingTimeframe === SCANNER_DEFAULT_INDICATOR_TIMEFRAME
      ? editingField
      : null;
  const editingSlopeFilter = editingField ? editingSlope(editingField) : null;
  /** A condition is chosen but its lookback or band is not typed in yet. */
  const editingSlopeIncomplete = Boolean(editingSlopeOperator) && editingSlopeFilter === null;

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
              onClick={() => setRefreshNonce((value) => value + 1)}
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
                  {ASSET_LABELS[group]}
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
              if (filter) {
                return (
                  <div className={styles.activeFilter} key={field}>
                    <button
                      type="button"
                      onClick={() => {
                        setFilterMenuOpen(true);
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
                  onClick={() => {
                    setFilterMenuOpen(true);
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
                    onClick={() => {
                      setFilterMenuOpen(true);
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
                aria-expanded={filterMenuOpen}
                onClick={() => {
                  setFilterMenuOpen((open) => !open);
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
                  className={styles.filterDialog}
                  role="dialog"
                  aria-label={editingField ? `${FILTER_LABELS[editingField]} filter` : 'Filters'}
                >
                  <div className={styles.filterDialogHeader}>
                    {editingField && (
                      <button
                        type="button"
                        aria-label={
                          movingAverageField && editingManual
                            ? 'Back to preset conditions'
                            : 'Back to filter list'
                        }
                        onClick={() => {
                          if (movingAverageField && editingManual) {
                            setEditingManual(false);
                            return;
                          }
                          setEditingField(null);
                          setEditingFilterIdentity(null);
                        }}
                      >
                        <ArrowLeft size={16} />
                      </button>
                    )}
                    <strong>{editingField ? FILTER_LABELS[editingField] : 'Filters'}</strong>
                    <button
                      type="button"
                      aria-label="Close filters"
                      onClick={() => {
                        setFilterMenuOpen(false);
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
                                onClick={() => openFilterEditor(field)}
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
                      {movingAverageField && !editingManual ? (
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
                                onClick={() => applyMovingAveragePreset(preset)}
                              >
                                <strong>{preset.title}</strong>
                                <span>{preset.description}</span>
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
                                }}
                              >
                                Remove
                              </button>
                            )}
                            <button
                              className={styles.manualLink}
                              type="button"
                              onClick={() => setEditingManual(true)}
                            >
                              <SlidersHorizontal size={14} />
                              Manual setup
                            </button>
                          </div>
                        </>
                      ) : (
                        <>
                      {editingField === 'price' && (
                        <div className={styles.quickFilters}>
                          <span>Popular</span>
                          <button type="button" onClick={() => applyQuickPriceFilter('gt', '100')}>
                            Above 100
                          </button>
                          <button
                            type="button"
                            onClick={() => applyQuickPriceFilter('between', '10', '100')}
                          >
                            10 to 100
                          </button>
                          <button type="button" onClick={() => applyQuickPriceFilter('lte', '10')}>
                            10 and below
                          </button>
                          <button type="button" onClick={() => applyQuickPriceFilter('lte', '5')}>
                            5 and below
                          </button>
                        </div>
                      )}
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
                      {NUMERIC_FILTERS.has(editingField) &&
                        !isScannerIndicatorField(editingField) && (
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
          <div className={styles.viewActions}>
            <span>
              {updatedAt
                ? `Updated ${new Date(updatedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`
                : 'Loading market data'}
            </span>
            <button
              type="button"
              aria-label="Refresh scanner results"
              onClick={() => setRefreshNonce((value) => value + 1)}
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
                      <th className={column.numeric ? styles.numeric : undefined} key={column.key}>
                        <span>{column.label}</span>
                        {column.sublabel && <small>{column.sublabel}</small>}
                      </th>
                    ),
                  )}
                </tr>
              </thead>
              <tbody>
                {!loading &&
                  !error &&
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
                              key={column.key}
                            >
                              {formatTableValue(row, column)}
                            </td>
                          );
                        })}
                      </tr>
                    );
                  })}
              </tbody>
            </table>

            {loading && (
              <div className={styles.tableState}>
                <span className={styles.spinner} />
                Scanning selected markets…
              </div>
            )}
            {!loading && error && (
              <div className={styles.tableState} role="alert">
                <strong>Scanner unavailable</strong>
                <span>{error}</span>
                <button type="button" onClick={() => setRefreshNonce((value) => value + 1)}>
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

          <footer className={styles.pagination}>
            <span>
              {resultStart.toLocaleString()}–{resultEnd.toLocaleString()} of{' '}
              {total.toLocaleString()}
            </span>
            <div>
              <button
                type="button"
                aria-label="Previous scanner page"
                disabled={page === 0 || loading}
                onClick={() => setPage((value) => Math.max(0, value - 1))}
              >
                <ChevronLeft size={16} />
              </button>
              <span>
                Page {page + 1} of {pageCount}
              </span>
              <button
                type="button"
                aria-label="Next scanner page"
                disabled={page + 1 >= pageCount || loading}
                onClick={() => setPage((value) => value + 1)}
              >
                <ChevronRight size={16} />
              </button>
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
