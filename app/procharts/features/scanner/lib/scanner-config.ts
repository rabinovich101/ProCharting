import {
  SCANNER_CANDLESTICK_PATTERNS,
  SCANNER_DATE_FILTER_FIELDS,
  SCANNER_DEFAULT_INDICATOR_TIMEFRAME,
  SCANNER_EXTREME_PERIODS,
  SCANNER_LISTING_TYPES,
  SCANNER_NUMERIC_FILTER_FIELDS,
  SCANNER_PIVOT_BARS_DEFAULT,
  SCANNER_MULTI_TIMEFRAME_PERIOD_DEFAULT,
  SCANNER_SECTORS,
  SCANNER_TARGET_LENGTHS,
  SCANNER_TARGET_LINES,
  isScannerBreakLevelField,
  isScannerVolumeLevelField,
  isScannerTrendlineLevelField,
  isScannerMultiTimeframeLevelField,
  isScannerIndicatorField,
  isScannerPercentOperator,
  isScannerSlopeFilterActive,
  scannerTargetDefaultLength,
  scannerTargetDefaultLine,
  type ScannerExtremeDistanceField,
  type ScannerPrecomputedExtremePeriod,
  SCANNER_VOLUME_LEVEL_STRENGTH_DEFAULT,
  scannerVolumeLevelStrengthFloor,
  type ScannerFieldFilter,
  type ScannerFilterField,
  type ScannerFilterOperator,
  type ScannerFilterTarget,
  type ScannerIndicatorField,
  type ScannerIndicatorTimeframe,
  type ScannerMacdDivergenceField,
  type ScannerMacdDivergenceSignal,
  type ScannerProScriptSignal,
  type ScannerMovingAverageField,
  type ScannerTableView,
} from '@/lib/scanner';
import type { ScannerTableColumn } from '@/lib/scannerTable';
import { SCANNER_COUNTRIES } from './scanner-countries';
import { extremePeriodText, extremeSide } from './scanner-extreme-editor';
import { showsCustomTrendlineGeometry, trendlineOptionDraft } from './scanner-trendline-editor';
import { volumeZoneParametersSummary } from './scanner-volume-zone-editor';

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
  listingType: 'Listing type',
  averageVolume10d: 'Average volume (10D)',
  averageVolume30d: 'Average volume (30D)',
  relativeVolume: 'Relative volume',
  relativeVolume10d: 'Relative volume',
  volatility: 'Volatility (1D)',
  gapPercent: 'Gap %',
  changeFromOpenPercent: 'Change from open %',
  changeFromOpen: 'Change from open',
  volumeChange: 'Volume change',
  volumeChangePercent: 'Volume change %',
  changePercent1w: 'Change % (1W)',
  changePercent1m: 'Change % (1M)',
  premarketChangePercent: 'Pre-market change %',
  postmarketChangePercent: 'Post-market change %',
  premarketVolume: 'Pre-market volume',
  postmarketVolume: 'Post-market volume',
  premarketPrice: 'Pre-market price',
  premarketOpen: 'Pre-market open',
  premarketHigh: 'Pre-market high',
  premarketLow: 'Pre-market low',
  premarketChange: 'Pre-market change',
  premarketChangeFromOpen: 'Pre-market change from open',
  premarketChangeFromOpenPercent: 'Pre-market change from open %',
  premarketGapPercent: 'Pre-market gap %',
  postmarketPrice: 'Post-market price',
  postmarketOpen: 'Post-market open',
  postmarketHigh: 'Post-market high',
  postmarketLow: 'Post-market low',
  postmarketChange: 'Post-market change',
  marketCap: 'Market capitalization',
  enterpriseValue: 'Enterprise value',
  floatShares: 'Float shares',
  sharesOutstanding: 'Shares outstanding',
  floatSharesPercent: 'Free float %',
  employees: 'Employees',
  peRatio: 'P/E ratio (TTM)',
  pegRatio: 'Price to earning to growth',
  earningsYield: 'Earnings yield %',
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
  bookValuePerShare: 'Book value per share',
  revenuePerShare: 'Revenue per share',
  freeCashFlowPerShare: 'Free cash flow per share',
  operatingCashFlow: 'Cash flow from operating activities',
  investingCashFlow: 'Cash flow from investing activities',
  financingCashFlow: 'Cash flow from financing activities',
  freeCashFlow: 'Free cash flow',
  capitalExpenditures: 'Capital expenditures',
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
  bollingerBands: 'Bollinger Bands',
  donchianChannels: 'Donchian Channels',
  keltnerChannels: 'Keltner Channels',
  ichimokuCloud: 'Ichimoku Cloud',
  psar: 'Parabolic SAR',
  rsi: 'Relative Strength Index (RSI)',
  macd: 'Moving Average Convergence Divergence (MACD)',
  macdDivergence: 'MACD Divergence',
  proscriptSignal: 'Strategy signal',
  candlestickPattern: 'Candlestick pattern',
  adx: 'Average Directional Index (ADX)',
  atr: 'Average True Range (ATR)',
  atrPercent: 'Average True Range Percent (ATR %)',
  cci: 'Commodity Channel Index (CCI)',
  dmi: 'Directional Movement Index (DMI)',
  stochastic: 'Stochastic',
  stochasticRsi: 'Stochastic RSI',
  mfi: 'Money Flow Index (MFI)',
  supertrend: 'Supertrend',
  srResistanceDistance: 'Distance to resistance (S/R Breaks) %',
  srSupportDistance: 'Distance to support (S/R Breaks) %',
  srVolumeResistanceDistance: 'Distance to resistance (S/R Vol) %',
  srVolumeSupportDistance: 'Distance to support (S/R Vol) %',
  srMultiTimeframeResistanceDistance: 'SNR resistance distance',
  srMultiTimeframeSupportDistance: 'SNR support distance',
  trendlineResistanceDistance: 'Distance to support/resistance (Auto Trend Lines) %',
  trendlineSupportDistance: 'Distance to support/resistance (Auto Trend Lines) %',
  newHigh: 'New high',
  newLow: 'New low',
  percentOfHigh: 'New high',
  percentOffHigh: 'New high',
  percentAboveHigh: 'New high',
  percentAboveLow: 'New low',
  percentBelowLow: 'New low',
  percentOfLow: 'New low',
  priceRangePercent: 'Price range',
  analystRating: 'Analyst rating',
  earningsNextDate: 'Next earnings date',
  earningsDate: 'Most recent earnings date',
};

/** The catalog group of Community strategies, which the Strategies control also opens alone. */
const STRATEGY_GROUP_TITLE = 'Strategies · Stocks';

const FILTER_CATALOG: Array<{ title: string; fields: ScannerFilterField[] }> = [
  {
    title: 'Security info',
    fields: ['market', 'currency', 'sector', 'industry', 'country', 'listingType'],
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
      'volumeChangePercent',
      'volumeChange',
      'quoteVolume',
      'averageVolume10d',
      'averageVolume30d',
      'relativeVolume',
      'volatility',
      'gapPercent',
      'changeFromOpenPercent',
      'changeFromOpen',
    ],
  },
  {
    title: 'Extended hours · Stocks',
    fields: [
      'premarketPrice',
      'premarketChangePercent',
      'premarketChange',
      'premarketOpen',
      'premarketHigh',
      'premarketLow',
      'premarketVolume',
      'premarketGapPercent',
      'premarketChangeFromOpenPercent',
      'premarketChangeFromOpen',
      'postmarketPrice',
      'postmarketChangePercent',
      'postmarketChange',
      'postmarketOpen',
      'postmarketHigh',
      'postmarketLow',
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
      'newHigh',
      'newLow',
      'priceRangePercent',
    ],
  },
  {
    title: 'Technicals · Stocks',
    fields: [
      'atr',
      'atrPercent',
      'adx',
      'bollingerBands',
      'candlestickPattern',
      'cci',
      'dmi',
      'donchianChannels',
      'ema',
      'emaCross',
      'hma',
      'ichimokuCloud',
      'keltnerChannels',
      'macdDivergence',
      'macd',
      'mfi',
      'psar',
      'rsi',
      'sma',
      'smaCross',
      'srResistanceDistance',
      'srSupportDistance',
      'srVolumeResistanceDistance',
      'srVolumeSupportDistance',
      'srMultiTimeframeResistanceDistance',
      'srMultiTimeframeSupportDistance',
      'stochastic',
      'stochasticRsi',
      'supertrend',
      'trendlineResistanceDistance',
      'vwap',
      'vwma',
    ],
  },
  {
    // Its own group rather than a line in Technicals: what this screens is not one of the app's
    // indicators, it is whatever the Community library happens to hold when the menu opens. The
    // screen renders one row per strategy here instead of one row for the field.
    title: STRATEGY_GROUP_TITLE,
    fields: ['proscriptSignal'],
  },
  {
    title: 'Company size · Stocks',
    fields: [
      'marketCap',
      'enterpriseValue',
      'floatShares',
      'floatSharesPercent',
      'sharesOutstanding',
      'employees',
    ],
  },
  {
    title: 'Valuation · Stocks',
    fields: [
      'peRatio',
      'pegRatio',
      'earningsYield',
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
    title: 'Cash flow · Stocks',
    fields: [
      'operatingCashFlow',
      'investingCashFlow',
      'financingCashFlow',
      'freeCashFlow',
      'capitalExpenditures',
    ],
  },
  {
    title: 'Per share · Stocks',
    fields: ['bookValuePerShare', 'revenuePerShare', 'freeCashFlowPerShare'],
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
  'adx',
  'supertrend',
  'macdDivergence',
  'bollingerBands',
  'srResistanceDistance',
  'srSupportDistance',
  'srVolumeResistanceDistance',
  'srVolumeSupportDistance',
  'srMultiTimeframeResistanceDistance',
  'srMultiTimeframeSupportDistance',
  'trendlineResistanceDistance',
];

const FILTER_RAIL_LABELS: Partial<Record<ScannerFilterField, string>> = {
  price: 'Price',
  changePercent: 'Chg %',
  marketCap: 'Mkt cap',
  peRatio: 'P/E',
  epsGrowth: 'EPS dil growth',
  pegRatio: 'PEG',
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
  adx: 'ADX',
  supertrend: 'Supertrend',
  macdDivergence: 'MACD Div',
  proscriptSignal: 'Signal',
  bollingerBands: 'BB',
  donchianChannels: 'Donchian',
  keltnerChannels: 'Keltner',
  ichimokuCloud: 'Ichimoku',
  psar: 'PSAR',
  srResistanceDistance: '% to R',
  srSupportDistance: '% to S',
  srVolumeResistanceDistance: 'Vol % to R',
  srVolumeSupportDistance: 'Vol % to S',
  srMultiTimeframeResistanceDistance: 'SNR resistance',
  srMultiTimeframeSupportDistance: 'SNR support',
  trendlineResistanceDistance: 'Trend % to R',
  trendlineSupportDistance: 'Trend % to S',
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
      key: 'changePercent1w',
      label: 'Chg %',
      sublabel: '1W',
      format: 'percent',
      numeric: true,
      sort: 'changePercent1w',
      tone: 'change',
    },
    {
      key: 'changePercent1m',
      label: 'Chg %',
      sublabel: '1M',
      format: 'percent',
      numeric: true,
      sort: 'changePercent1m',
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
    { key: 'epsDiluted', label: 'EPS dil', sublabel: 'TTM', format: 'perShare', numeric: true },
    { key: 'sector', label: 'Sector', format: 'text' },
    { key: 'analystRating', label: 'Analyst rating', format: 'analyst', tone: 'analyst' },
  ],
  overview: [
    { key: 'symbol', label: 'Symbol', format: 'text', sort: 'symbol' },
    { key: 'assetGroup', label: 'Type', format: 'text' },
    { key: 'market', label: 'Market', format: 'text' },
    { key: 'country', label: 'Country', format: 'text' },
    { key: 'listingType', label: 'Listing type', format: 'text' },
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
  ],
  // TradingView's Extended hours column set, in its order and with its short titles.
  extendedHours: [
    { key: 'symbol', label: 'Symbol', format: 'text', sort: 'symbol' },
    {
      key: 'premarketPrice',
      label: 'Pre-mkt price',
      format: 'price',
      numeric: true,
      sort: 'premarketPrice',
    },
    {
      key: 'premarketChangePercent',
      label: 'Pre-mkt chg %',
      format: 'percent',
      numeric: true,
      sort: 'premarketChangePercent',
      tone: 'change',
    },
    {
      key: 'premarketGapPercent',
      label: 'Pre-mkt gap %',
      format: 'percent',
      numeric: true,
      sort: 'premarketGapPercent',
      tone: 'change',
    },
    {
      key: 'premarketVolume',
      label: 'Pre-mkt vol',
      format: 'compact',
      numeric: true,
      sort: 'premarketVolume',
    },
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
      key: 'gapPercent',
      label: 'Gap %',
      format: 'percent',
      numeric: true,
      sort: 'gapPercent',
      tone: 'change',
    },
    { key: 'volume', label: 'Vol', format: 'compact', numeric: true, sort: 'volume' },
    {
      key: 'volumeChangePercent',
      label: 'Vol chg %',
      format: 'percent',
      numeric: true,
      sort: 'volumeChangePercent',
      tone: 'change',
    },
    {
      key: 'postmarketPrice',
      label: 'Post-mkt price',
      format: 'price',
      numeric: true,
      sort: 'postmarketPrice',
    },
    {
      key: 'postmarketChangePercent',
      label: 'Post-mkt chg %',
      format: 'percent',
      numeric: true,
      sort: 'postmarketChangePercent',
      tone: 'change',
    },
    {
      key: 'postmarketVolume',
      label: 'Post-mkt vol',
      format: 'compact',
      numeric: true,
      sort: 'postmarketVolume',
    },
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
    {
      key: 'pegRatio',
      label: 'PEG',
      sublabel: 'TTM',
      format: 'ratio',
      numeric: true,
      sort: 'pegRatio',
    },
    { key: 'priceToBook', label: 'P/B', format: 'ratio', numeric: true },
    { key: 'priceToSales', label: 'P/S', format: 'ratio', numeric: true },
    { key: 'priceToFreeCashFlow', label: 'P/FCF', format: 'ratio', numeric: true },
    { key: 'evToEbitda', label: 'EV/EBITDA', format: 'ratio', numeric: true },
  ],
  dividends: [
    { key: 'symbol', label: 'Symbol', format: 'text', sort: 'symbol' },
    { key: 'price', label: 'Price', format: 'price', numeric: true, sort: 'price' },
    { key: 'dividendYield', label: 'Dividend yield', format: 'percent', numeric: true },
    { key: 'dividendPerShare', label: 'Dividend/share', format: 'perShare', numeric: true },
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
    { key: 'epsDiluted', label: 'Diluted EPS', format: 'perShare', numeric: true },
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
  DATE_FILTERS.has(field) ? undefined : 'Enter value';

/**
 * Manual values keep TradingView's neutral prompt while the trailing unit explains what the
 * selected field produces. Keep this record exhaustive so a newly added technical indicator must
 * choose a meaningful unit instead of silently inheriting an unrelated placeholder.
 */
const INDICATOR_INPUT_UNITS: Record<ScannerIndicatorField, string | undefined> = {
  sma: 'USD',
  smaCross: undefined,
  ema: 'USD',
  emaCross: undefined,
  hma: 'USD',
  vwma: 'USD',
  vwap: 'USD',
  bollingerBands: 'USD',
  donchianChannels: 'USD',
  keltnerChannels: 'USD',
  ichimokuCloud: 'USD',
  psar: 'USD',
  // An oscillator's reading has no unit -- "0-100" is a range, not one, and a MACD level is a
  // difference between two averages whose currency changes with the venue. The reference
  // screener leaves both blank and marks only the one value that really is a percentage.
  rsi: undefined,
  macd: undefined,
  // Same species as RSI: a 0-100 reading is a range, not a unit.
  // The Commodity channel index is the exception -- it is unbounded, so there is no range to
  // state; its ±100 lines are conventions, not limits.
  cci: undefined,
  dmi: '0–100',
  stochastic: undefined,
  stochasticRsi: undefined,
  mfi: undefined,
  adx: '0–100',
  atr: 'USD',
  atrPercent: '%',
  relativeVolume: 'x',
};

const FILTER_INPUT_UNITS: Partial<Record<ScannerFilterField, string>> = {
  price: 'USD',
  changePercent: '%',
  change: 'USD',
  volume: 'units',
  quoteVolume: 'USD',
  high: 'USD',
  low: 'USD',
  open: 'USD',
  averageVolume10d: 'units',
  averageVolume30d: 'units',
  relativeVolume10d: 'x',
  volatility: '%',
  gapPercent: '%',
  changeFromOpenPercent: '%',
  changeFromOpen: 'USD',
  volumeChange: 'units',
  volumeChangePercent: '%',
  changePercent1w: '%',
  changePercent1m: '%',
  percentOfHigh: '%',
  percentOffHigh: '%',
  percentAboveLow: '%',
  percentOfLow: '%',
  priceRangePercent: '%',
  premarketChangePercent: '%',
  postmarketChangePercent: '%',
  premarketVolume: 'units',
  postmarketVolume: 'units',
  premarketPrice: 'USD',
  premarketOpen: 'USD',
  premarketHigh: 'USD',
  premarketLow: 'USD',
  premarketChange: 'USD',
  premarketChangeFromOpen: 'USD',
  premarketChangeFromOpenPercent: '%',
  premarketGapPercent: '%',
  postmarketPrice: 'USD',
  postmarketOpen: 'USD',
  postmarketHigh: 'USD',
  postmarketLow: 'USD',
  postmarketChange: 'USD',
  marketCap: 'USD',
  enterpriseValue: 'USD',
  floatShares: 'shares',
  sharesOutstanding: 'shares',
  floatSharesPercent: '%',
  employees: 'people',
  peRatio: 'x',
  pegRatio: 'x',
  earningsYield: '%',
  priceToBook: 'x',
  priceToSales: 'x',
  priceToFreeCashFlow: 'x',
  evToEbitda: 'x',
  evToRevenue: 'x',
  epsDiluted: 'USD',
  epsGrowth: '%',
  totalRevenue: 'USD',
  revenueGrowth: '%',
  grossProfit: 'USD',
  grossProfitGrowth: '%',
  netIncome: 'USD',
  netIncomeGrowth: '%',
  bookValuePerShare: 'USD',
  revenuePerShare: 'USD',
  freeCashFlowPerShare: 'USD',
  operatingCashFlow: 'USD',
  investingCashFlow: 'USD',
  financingCashFlow: 'USD',
  freeCashFlow: 'USD',
  capitalExpenditures: 'USD',
  grossMargin: '%',
  operatingMargin: '%',
  netMargin: '%',
  roe: '%',
  roa: '%',
  roic: '%',
  debtToEquity: 'x',
  currentRatio: 'x',
  quickRatio: 'x',
  dividendYield: '%',
  dividendPerShare: 'USD',
  payoutRatio: '%',
  beta1y: 'x',
  performance1w: '%',
  performance1m: '%',
  performance3m: '%',
  performance6m: '%',
  performance1y: '%',
  performanceYtd: '%',
  sma20: 'USD',
  sma50: 'USD',
  sma200: 'USD',
  ema20: 'USD',
  ema50: 'USD',
  ema200: 'USD',
  srResistanceDistance: '%',
  srSupportDistance: '%',
  srVolumeResistanceDistance: '%',
  srVolumeSupportDistance: '%',
  srMultiTimeframeResistanceDistance: '%',
  srMultiTimeframeSupportDistance: '%',
  trendlineResistanceDistance: '%',
  trendlineSupportDistance: '%',
  analystRating: '1–3',
};

const filterInputUnit = (field: ScannerFilterField) =>
  isScannerIndicatorField(field) ? INDICATOR_INPUT_UNITS[field] : FILTER_INPUT_UNITS[field];

const COMPACT_NUMBER_INPUT_HINT =
  'Use K, M, B, or T for thousands, millions, billions, or trillions.';

/**
 * Compact notation is useful for large totals, not for every numeric value. Keep this allowlist
 * narrow so percentages, prices, ratios, oscillators, ratings, and technical values never inherit
 * quantity guidance just because their input is numeric.
 */
const COMPACT_NUMBER_HINT_FIELDS = new Set<ScannerFilterField>([
  'volume',
  'volumeChange',
  'quoteVolume',
  'averageVolume10d',
  'averageVolume30d',
  'premarketVolume',
  'postmarketVolume',
  'marketCap',
  'enterpriseValue',
  'floatShares',
  'sharesOutstanding',
  'employees',
  'totalRevenue',
  'grossProfit',
  'netIncome',
  'operatingCashFlow',
  'investingCashFlow',
  'financingCashFlow',
  'freeCashFlow',
  'capitalExpenditures',
]);

/** A large total: it takes K/M/B/T, and a plain number typed into it is rewritten that way. */
const isCompactQuantityField = (field: ScannerFilterField) => COMPACT_NUMBER_HINT_FIELDS.has(field);

const filterInputHint = (field: ScannerFilterField) =>
  isCompactQuantityField(field) ? COMPACT_NUMBER_INPUT_HINT : undefined;

const OPERATOR_LABELS: Record<ScannerFilterOperator, string> = {
  near: 'Near line',
  touches: 'Touching line',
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
  atrPercent: 'Average true range %',
  bollingerBands: 'Bollinger Bands',
  donchianChannels: 'Donchian channels',
  ema: 'Exponential moving average',
  hma: 'Hull moving average',
  ichimokuCloud: 'Ichimoku cloud',
  keltnerChannels: 'Keltner channels',
  adx: 'Average directional index',
  cci: 'Commodity channel index',
  dmi: 'Directional movement index',
  macd: 'Moving average convergence divergence',
  mfi: 'Money flow index',
  psar: 'Parabolic SAR',
  rsi: 'Relative strength index',
  sma: 'Simple moving average',
  stochastic: 'Stochastic',
  stochasticRsi: 'Stochastic RSI',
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
  atrPercent: 'ATR %',
  bollingerBands: 'BB',
  donchianChannels: 'Donchian',
  ema: 'EMA',
  hma: 'HMA',
  ichimokuCloud: 'Ichimoku',
  keltnerChannels: 'Keltner',
  adx: 'ADX',
  cci: 'CCI',
  dmi: 'DMI',
  macd: 'MACD',
  mfi: 'MFI',
  psar: 'PSAR',
  rsi: 'RSI',
  sma: 'SMA',
  stochastic: 'Stoch',
  stochasticRsi: 'Stoch RSI',
  vwap: 'VWAP',
  vwma: 'VWMA',
};

const TARGET_LINE_LABELS: Record<string, string> = {
  level: 'Level',
  signal: 'Signal',
  upper: 'Upper',
  basis: 'Basis',
  middle: 'Middle',
  lower: 'Lower',
  conversion: 'Conversion line',
  base: 'Base line',
  lead1: 'Leading span A',
  lead2: 'Leading span B',
  plusDi: 'Positive',
  minusDi: 'Negative',
  k: '%K',
  d: '%D',
  srK: 'K',
  srD: 'D',
};

/**
 * Plot spellings for the chips, where every other line label is lowercased into the sentence.
 * A plot named `%K` is a symbol rather than a word, so lowercasing it would misname it.
 */
const TARGET_LINE_SUMMARY_LABELS: Record<string, string> = {
  k: '%K',
  d: '%D',
  srK: 'K',
  srD: 'D',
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
  bollingerBands: 'BB',
  donchianChannels: 'Donchian',
  keltnerChannels: 'Keltner',
  ichimokuCloud: 'Ichimoku',
  psar: 'PSAR',
  rsi: 'RSI',
  macd: 'MACD',
  adx: 'ADX',
  atr: 'ATR',
  atrPercent: 'ATR %',
  cci: 'CCI',
  dmi: 'DMI',
  stochastic: 'Stoch',
  stochasticRsi: 'Stoch RSI',
  mfi: 'MFI',
  relativeVolume: 'Rel vol',
};

interface FilterPreset {
  id: string;
  title: string;
  description?: string;
  filter: Pick<
    ScannerFieldFilter,
    | 'operator'
    | 'value'
    | 'valueTo'
    | 'line'
    | 'target'
    | 'targetLength'
    | 'targetLine'
    | 'targetTimeframe'
  >;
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

/**
 * The Auto Trend Line conditions worth one tap. The distance is signed the way every level
 * filter is — positive while the line is still ahead of price, negative once price is through
 * it — so approaching, crossing, and just-broken are three bands of one number plus the cross.
 * The indicator deletes a line once price sustains a break, which is why the "past the line"
 * bands stop at 5%: beyond that the geometry no longer exists to be measured against.
 */
const trendlinePresets = (kind: 'resistance' | 'support'): FilterPreset[] => [
  filterPreset('touching', 'Touching line', 'Latest candle touches a retained line', 'touches', ''),
  filterPreset('near-1', 'Near line within 1%', 'Either side of the line', 'near', '1'),
  filterPreset('near-2', 'Near line within 2%', 'Either side of the line', 'near', '2'),
  filterPreset('within-1', 'Within 1% of the line', 'About to test it', 'between', '0', '1'),
  filterPreset('within-2', 'Within 2% of the line', 'Approaching', 'between', '0', '2'),
  filterPreset('within-5', 'Within 5% of the line', 'In range', 'between', '0', '5'),
  filterPreset(
    'crossing',
    kind === 'resistance' ? 'Breaking out now' : 'Breaking down now',
    'Crossing on this bar',
    kind === 'resistance' ? 'crossesUp' : 'crossesDown',
    '',
  ),
  filterPreset('just-through', 'Just broke through', 'Up to 3% past', 'between', '-3', '0'),
  filterPreset('1-to-5-through', '1% to 5% past the line', 'Break has run', 'between', '-5', '-1'),
  filterPreset('not-reached', 'Has not reached it', 'Line still ahead', 'gt', '0'),
];

/**
 * The S/R Vol conditions worth one tap. The distance is signed the same way — positive while the
 * zone is still ahead of price, negative once price has crossed it — so the same bands read here.
 * A zone is rated, not sloped: the field validates only the six plain numeric conditions, so the
 * "either side" rule is a symmetric range rather than the trend line's `near`, and there is no
 * crossing rule because no bar-level cross column is written for a zone. The strength floor sits
 * above this list and applies to whichever condition is tapped.
 */
const volumeLevelPresets = (): FilterPreset[] => [
  filterPreset(
    'near-1',
    'Near the zone within 1%',
    'Either side of the zone',
    'between',
    '-1',
    '1',
  ),
  filterPreset(
    'near-2',
    'Near the zone within 2%',
    'Either side of the zone',
    'between',
    '-2',
    '2',
  ),
  filterPreset('within-1', 'Within 1% of the zone', 'About to test it', 'between', '0', '1'),
  filterPreset('within-2', 'Within 2% of the zone', 'Approaching', 'between', '0', '2'),
  filterPreset('within-5', 'Within 5% of the zone', 'In range', 'between', '0', '5'),
  filterPreset('just-through', 'Just crossed the zone', 'Up to 3% past', 'between', '-3', '0'),
  filterPreset(
    '1-to-5-through',
    '1% to 5% past the zone',
    'Cross has run',
    'between',
    '-5',
    '-1',
  ),
  filterPreset('not-reached', 'Has not reached it', 'Zone still ahead', 'gt', '0'),
];

/**
 * The eight one-tap Stochastic rules, which the Stochastic and the Stochastic RSI share exactly.
 * Only the plot ids and their spelling differ -- the reference writes `%K`/`%D` for the one and
 * `K`/`D` for the other -- so the wording is built from the labels rather than duplicated.
 */
const stochasticPresets = (
  target: Extract<ScannerFilterTarget, 'stochastic' | 'stochasticRsi'>,
): FilterPreset[] => {
  const [k, d] = SCANNER_TARGET_LINES[target] ?? [];
  const kLabel = TARGET_LINE_LABELS[k ?? ''] ?? '';
  const dLabel = TARGET_LINE_LABELS[d ?? ''] ?? '';
  const crossover = (
    id: string,
    operator: 'crossesUp' | 'crossesDown',
    description: string,
  ): FilterPreset => ({
    id,
    title: `${kLabel} ${operator === 'crossesUp' ? 'crosses up' : 'crosses down'} ${dLabel}`,
    description,
    filter: { line: k, operator, value: '', target, targetLine: d },
  });
  const level = (
    id: string,
    operator: ScannerFilterOperator,
    line: string,
    lineLabel: string,
    wording: string,
    value: string,
    description: string,
  ): FilterPreset => ({
    id,
    title: `${lineLabel} ${wording} ${value}`,
    description,
    filter: { line, operator, value },
  });
  // The captions name the plot `%K`/`%D` on both indicators, even where the titles write the
  // Stochastic RSI's plots bare. That is the reference screener's own inconsistency, kept.
  return [
    level('k-above-80', 'gt', k, kLabel, 'above', '80', 'Overbought (%K)'),
    level('d-above-80', 'gt', d, dLabel, 'above', '80', 'Overbought (%D)'),
    level('k-crosses-down-80', 'crossesDown', k, kLabel, 'crosses down', '80', 'Leaving overbought'),
    crossover('k-crosses-up-d', 'crossesUp', 'Bullish crossover'),
    crossover('k-crosses-down-d', 'crossesDown', 'Bearish crossover'),
    level('k-crosses-up-20', 'crossesUp', k, kLabel, 'crosses up', '20', 'Leaving oversold'),
    level('k-below-20', 'lt', k, kLabel, 'below', '20', 'Oversold (%K)'),
    level('d-below-20', 'lt', d, dLabel, 'below', '20', 'Oversold (%D)'),
  ];
};

/**
 * The four one-tap Directional movement index rules. Each is the same comparison -- the two plots
 * against each other -- so the wording is built from the plot labels rather than typed twice.
 */
const dmiPresets = (): FilterPreset[] => {
  const [positive, negative] = SCANNER_TARGET_LINES.dmi ?? [];
  const positiveLabel = TARGET_LINE_LABELS[positive ?? ''] ?? '';
  const negativeLabel = TARGET_LINE_LABELS[negative ?? ''] ?? '';
  const rule = (
    id: string,
    operator: ScannerFilterOperator,
    wording: string,
    description: string,
  ): FilterPreset => ({
    id,
    title: `${positiveLabel} ${wording} ${negativeLabel}`,
    description,
    filter: { line: positive, operator, value: '', target: 'dmi', targetLine: negative },
  });
  return [
    rule('positive-above-negative', 'gt', 'above', 'Bullish directional bias'),
    rule('positive-crosses-up-negative', 'crossesUp', 'crosses up', 'Bullish crossover'),
    rule('positive-crosses-down-negative', 'crossesDown', 'crosses down', 'Bearish crossover'),
    rule('positive-below-negative', 'lt', 'below', 'Bearish directional bias'),
  ];
};

/**
 * How each lookback window is written, in the reference screener's own wording and order. One
 * table serves the New high/New low list, the distance editor's Period control and the chips, so
 * a window is never spelled two ways in the same screen.
 */
const EXTREME_PERIOD_LABELS: Record<ScannerPrecomputedExtremePeriod, string> = {
  '52W': '52 weeks',
  '1M': '1 month',
  '3M': '3 months',
  '6M': '6 months',
  All: 'All Time',
};

const extremePeriodLabel = extremePeriodText;

/**
 * Keep the reference's one-tap windows alongside the requested custom percentage editor.
 */
const newExtremePresetSet = (kind: 'high' | 'low'): FilterPresetSet => ({
  title: kind === 'high' ? 'New high' : 'New low',
  presets: SCANNER_EXTREME_PERIODS.map((period) =>
    filterPreset(period, EXTREME_PERIOD_LABELS[period], undefined, 'is', period),
  ),
  manualLabel: 'Custom…',
});

const newExtremeFieldForDistance = (field: ScannerExtremeDistanceField): 'newHigh' | 'newLow' =>
  extremeSide(field) === 'high' ? 'newHigh' : 'newLow';

/** The rows one checklist filter offers, and the word its chip and labels count them by. */
interface ChecklistFilterSpec {
  options: readonly string[];
  plural: string;
}

/**
 * The filters edited as a checklist: one chip, matched when a row equals any ticked value.
 * Sector's rows are the shared list the MCP capability catalog also offers.
 */
const CHECKLIST_FILTER_SPECS: Partial<Record<ScannerFilterField, ChecklistFilterSpec>> = {
  sector: { options: SCANNER_SECTORS, plural: 'sectors' },
  country: { options: SCANNER_COUNTRIES, plural: 'countries' },
  listingType: { options: SCANNER_LISTING_TYPES, plural: 'types' },
};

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
  pegRatio: {
    title: 'Price to earning to growth',
    context: 'Trailing 12 months',
    manualLabel: 'Manual setup',
    presets: [
      filterPreset('above-3', 'Above 3', 'Extremely high', 'gt', '3'),
      filterPreset('2-to-3', '2 to 3', 'Very high', 'between', '2', '3'),
      filterPreset('1.5-to-2', '1.5 to 2', 'High', 'between', '1.5', '2'),
      filterPreset('1-to-1.5', '1 to 1.5', 'Moderate', 'between', '1', '1.5'),
      filterPreset('0.5-to-1', '0.5 to 1', 'Low', 'between', '0.5', '1'),
      filterPreset('0-to-0.5', '0 to 0.5', 'Very low', 'between', '0', '0.5'),
      filterPreset('below-0', 'Below 0', 'Negative', 'lt', '0'),
    ],
  },
  earningsYield: {
    title: 'Earnings yield %',
    context: 'Trailing 12 months',
    manualLabel: 'Manual setup',
    presets: [
      filterPreset('20-and-above', '20% and above', 'Exceptional', 'gte', '20'),
      filterPreset('6.67-to-20', '6.67% to 20%', 'Very high', 'between', '6.67', '20'),
      filterPreset('4-to-6.67', '4% to 6.67%', 'High', 'between', '4', '6.67'),
      filterPreset('2.86-to-4', '2.86% to 4%', 'Moderate', 'between', '2.86', '4'),
      filterPreset('2-to-2.86', '2% to 2.86%', 'Low', 'between', '2', '2.86'),
      filterPreset('0-to-2', '0% to 2%', 'Very low', 'between', '0', '2'),
    ],
  },
  // TradingView's Volume change % chip shares Change %'s bands and descriptions.
  volumeChangePercent: {
    title: 'Volume change %',
    manualLabel: 'Manual setup',
    presets: MOVEMENT_PRESETS,
  },
  // TradingView's four extended-hours percent chips also share Change %'s bands and descriptions.
  premarketChangePercent: {
    title: 'Pre-market change %',
    manualLabel: 'Manual setup',
    presets: MOVEMENT_PRESETS,
  },
  premarketGapPercent: {
    title: 'Pre-market gap %',
    manualLabel: 'Manual setup',
    presets: MOVEMENT_PRESETS,
  },
  premarketChangeFromOpenPercent: {
    title: 'Pre-market change from open %',
    manualLabel: 'Manual setup',
    presets: MOVEMENT_PRESETS,
  },
  postmarketChangePercent: {
    title: 'Post-market change %',
    manualLabel: 'Manual setup',
    presets: MOVEMENT_PRESETS,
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
  analystRating: {
    title: 'Analyst rating',
    presets: [
      // TradingView's recommendation mark runs 1 to 3 and is labelled in half-point bands from
      // 1.25 to 2.75, each lower bound inclusive. An upper bound is the double just below the
      // next band's lower bound, so no mark falls in a gap and none matches two presets.
      filterPreset('strong-buy', 'Strong buy', undefined, 'lte', '1.2499999999999998'),
      filterPreset('buy', 'Buy', undefined, 'between', '1.25', '1.7499999999999998'),
      filterPreset('neutral', 'Neutral', undefined, 'between', '1.75', '2.2499999999999996'),
      filterPreset('sell', 'Sell', undefined, 'between', '2.25', '2.7499999999999996'),
      filterPreset('strong-sell', 'Strong sell', undefined, 'gte', '2.75'),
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
  rsi: {
    title: 'Relative strength index',
    manualLabel: 'Manual setup',
    presets: [
      filterPreset('above-90', 'Above 90', 'Extremely overbought', 'gt', '90'),
      filterPreset('above-80', 'Above 80', 'Strong overbought', 'gt', '80'),
      filterPreset('above-70', 'Above 70', 'Overbought', 'gt', '70'),
      filterPreset('above-60', 'Above 60', 'Slightly overbought', 'gt', '60'),
      filterPreset('below-40', 'Below 40', 'Slightly oversold', 'lt', '40'),
      filterPreset('below-30', 'Below 30', 'Oversold', 'lt', '30'),
      filterPreset('below-20', 'Below 20', 'Strong oversold', 'lt', '20'),
      filterPreset('below-10', 'Below 10', 'Extremely oversold', 'lt', '10'),
    ],
  },
  macd: {
    title: 'Moving average convergence divergence',
    manualLabel: 'Manual setup',
    // Every one-tap MACD rule reads the MACD line itself; the signal line is where it is
    // measured against, which is why the crossovers carry a target and the levels do not.
    presets: [
      {
        id: 'level-above-0',
        title: 'Level above 0',
        description: 'Bullish momentum',
        filter: { line: 'level', operator: 'gt', value: '0' },
      },
      {
        id: 'level-crosses-up-0',
        title: 'Level crosses up 0',
        description: 'Bullish zero-line crossover',
        filter: { line: 'level', operator: 'crossesUp', value: '0' },
      },
      {
        id: 'level-crosses-up-signal',
        title: 'Level crosses up Signal',
        description: 'Bullish signal-line crossover',
        filter: {
          line: 'level',
          operator: 'crossesUp',
          value: '',
          target: 'macd',
          targetLine: 'signal',
        },
      },
      {
        id: 'level-crosses-down-signal',
        title: 'Level crosses down Signal',
        description: 'Bearish signal-line crossover',
        filter: {
          line: 'level',
          operator: 'crossesDown',
          value: '',
          target: 'macd',
          targetLine: 'signal',
        },
      },
      {
        id: 'level-crosses-down-0',
        title: 'Level crosses down 0',
        description: 'Bearish zero-line crossover',
        filter: { line: 'level', operator: 'crossesDown', value: '0' },
      },
      {
        id: 'level-below-0',
        title: 'Level below 0',
        description: 'Bearish momentum',
        filter: { line: 'level', operator: 'lt', value: '0' },
      },
    ],
  },
  cci: {
    title: 'Commodity channel index',
    manualLabel: 'Manual setup',
    // ±100 rather than the 20/80 of a bounded oscillator: the index has no ceiling, so the
    // one-tap rules read the two conventional bands and the zero line it swings around.
    presets: [
      filterPreset('above-100', 'Above 100', 'Overbought', 'gt', '100'),
      filterPreset('crosses-down-100', 'Crosses down 100', 'Leaving overbought', 'crossesDown', '100'),
      filterPreset('crosses-down-0', 'Crosses down 0', 'Zero-line crossover down', 'crossesDown', '0'),
      filterPreset('crosses-up-0', 'Crosses up 0', 'Zero-line crossover up', 'crossesUp', '0'),
      filterPreset('crosses-up-minus-100', 'Crosses up −100', 'Leaving oversold', 'crossesUp', '-100'),
      filterPreset('below-minus-100', 'Below −100', 'Oversold', 'lt', '-100'),
    ],
  },
  dmi: {
    title: 'Directional movement index',
    manualLabel: 'Manual setup',
    presets: dmiPresets(),
  },
  stochastic: {
    title: 'Stochastic',
    manualLabel: 'Manual setup',
    presets: stochasticPresets('stochastic'),
  },
  stochasticRsi: {
    title: 'Stochastic RSI',
    manualLabel: 'Manual setup',
    presets: stochasticPresets('stochasticRsi'),
  },
  mfi: {
    title: 'Money flow index',
    manualLabel: 'Manual setup',
    presets: [
      filterPreset('above-90', 'Above 90', 'Extremely overbought', 'gt', '90'),
      filterPreset('above-80', 'Above 80', 'Overbought', 'gt', '80'),
      filterPreset('above-70', 'Above 70', 'Slightly overbought', 'gt', '70'),
      filterPreset('below-30', 'Below 30', 'Slightly oversold', 'lt', '30'),
      filterPreset('below-20', 'Below 20', 'Oversold', 'lt', '20'),
      filterPreset('below-10', 'Below 10', 'Extremely oversold', 'lt', '10'),
    ],
  },
  atrPercent: {
    title: 'Average true range %',
    manualLabel: 'Manual setup',
    presets: [
      filterPreset('above-1', 'Above 1%', undefined, 'gt', '1'),
      filterPreset('above-2', 'Above 2%', undefined, 'gt', '2'),
      filterPreset('above-5', 'Above 5%', undefined, 'gt', '5'),
      filterPreset('above-10', 'Above 10%', undefined, 'gt', '10'),
      filterPreset('above-20', 'Above 20%', undefined, 'gt', '20'),
      filterPreset('above-50', 'Above 50%', undefined, 'gt', '50'),
      filterPreset('above-100', 'Above 100%', undefined, 'gt', '100'),
    ],
  },
  newHigh: newExtremePresetSet('high'),
  newLow: newExtremePresetSet('low'),
  srVolumeResistanceDistance: {
    title: 'Distance to the resistance zone',
    context: 'S/R Vol',
    manualLabel: 'Adjust condition',
    presets: volumeLevelPresets(),
  },
  srVolumeSupportDistance: {
    title: 'Distance to the support zone',
    context: 'S/R Vol',
    manualLabel: 'Adjust condition',
    presets: volumeLevelPresets(),
  },
  trendlineResistanceDistance: {
    title: 'Distance to the resistance trend line',
    context: 'Auto Trend Lines',
    manualLabel: 'Adjust condition & trend lines',
    presets: trendlinePresets('resistance'),
  },
  trendlineSupportDistance: {
    title: 'Distance to the support trend line',
    context: 'Auto Trend Lines',
    manualLabel: 'Adjust condition & trend lines',
    presets: trendlinePresets('support'),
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
      datePreset('next-5-days', 'Next 5 days', 'between', shiftDate(today, 1), shiftDate(today, 5)),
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

const movingAveragePresets = (field: ScannerMovingAverageField, length: string): FilterPreset[] => {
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
        (candidate) => candidate !== length && SCANNER_TARGET_LENGTHS[field]?.includes(candidate),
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

/** Bollinger's reference presets choose the source plot as part of the one-click rule. */
const bollingerBandsPresets = (length: string): FilterPreset[] => [
  {
    id: 'upper-below-price',
    title: 'Upper below Price',
    description: 'Upper band proximity',
    filter: { line: 'upper', operator: 'lt', value: '', target: 'price' },
  },
  {
    id: 'upper-below-price-0-5',
    title: 'Upper below Price by 0% to 5%',
    description: 'Mild upper band proximity',
    filter: {
      line: 'upper',
      operator: 'belowPercent',
      value: '0',
      valueTo: '5',
      target: 'price',
    },
  },
  {
    id: 'upper-crosses-down-price',
    title: 'Upper crosses down Price',
    description: 'Overbought re-entry',
    filter: { line: 'upper', operator: 'crossesDown', value: '', target: 'price' },
  },
  {
    id: 'basis-below-price',
    title: 'Basis below Price',
    description: 'Bullish bias',
    filter: { line: 'basis', operator: 'lt', value: '', target: 'price' },
  },
  {
    id: 'basis-above-price',
    title: 'Basis above Price',
    description: 'Bearish bias',
    filter: { line: 'basis', operator: 'gt', value: '', target: 'price' },
  },
  {
    id: 'lower-crosses-up-price',
    title: 'Lower crosses up Price',
    description: 'Oversold re-entry',
    filter: { line: 'lower', operator: 'crossesUp', value: '', target: 'price' },
  },
  {
    id: 'lower-above-price-0-5',
    title: 'Lower above Price by 0% to 5%',
    description: 'Lower band proximity',
    filter: {
      line: 'lower',
      operator: 'abovePercent',
      value: '0',
      valueTo: '5',
      target: 'price',
    },
  },
  {
    id: 'lower-above-price',
    title: 'Lower above Price',
    description: 'Lower band overextension',
    filter: { line: 'lower', operator: 'gt', value: '', target: 'price' },
  },
  {
    id: 'upper-above-lower-100',
    title: 'Upper above Lower by 100% or more',
    description: 'High volatility',
    filter: {
      line: 'upper',
      operator: 'abovePercent',
      value: '100',
      target: 'bollingerBands',
      targetLength: length,
      targetLine: 'lower',
    },
  },
  {
    id: 'upper-above-lower-0-20',
    title: 'Upper above Lower by 0% to 20%',
    description: 'Compressed volatility',
    filter: {
      line: 'upper',
      operator: 'abovePercent',
      value: '0',
      valueTo: '20',
      target: 'bollingerBands',
      targetLength: length,
      targetLine: 'lower',
    },
  },
];

/** "SMA 200", "BB upper", "RSI 14 1W" — the compared series, as it reads on a filter chip. */
const targetSummary = (filter: ScannerFieldFilter): string => {
  const target = filter.target ?? 'value';
  const length = SCANNER_TARGET_LENGTHS[target]
    ? (filter.targetLength ?? scannerTargetDefaultLength(target) ?? '')
    : '';
  const targetLine = filter.targetLine ?? scannerTargetDefaultLine(target) ?? '';
  const line = SCANNER_TARGET_LINES[target]
    ? (TARGET_LINE_SUMMARY_LABELS[targetLine] ??
      (TARGET_LINE_LABELS[targetLine] ?? '').toLocaleLowerCase())
    : '';
  // Only named when the two sides differ, so the common same-interval comparison stays short.
  const timeframe =
    filter.targetTimeframe && filter.targetTimeframe !== (filter.timeframe ?? SCANNER_DEFAULT_INDICATOR_TIMEFRAME)
      ? (INDICATOR_TIMEFRAME_SUMMARIES[filter.targetTimeframe as ScannerIndicatorTimeframe] ?? '')
      : '';
  return [TARGET_SHORT_LABELS[target], length, line, timeframe].filter(Boolean).join(' ');
};

const percentSummary = (filter: ScannerFieldFilter) =>
  filter.valueTo ? `${filter.value}%–${filter.valueTo}%` : `${filter.value}% or more`;

/** "15/15" — the pivot geometry an S/R level was built with. */
const pivotBarsSummary = (filter: ScannerFieldFilter) =>
  `${filter.length ?? SCANNER_PIVOT_BARS_DEFAULT}/${filter.length2 ?? SCANNER_PIVOT_BARS_DEFAULT}`;

/** Parameterized levels include their geometry in chips and exported columns. */
const trendlineParametersSummary = (filter: ScannerFieldFilter): string => {
  if (!showsCustomTrendlineGeometry(filter)) return '';
  const options = trendlineOptionDraft(filter.trendlineOptions);
  return `P${options.pivotBars} · ${options.lookbackBars} bars · ${options.minTouches} touches · ${options.maxLinesPerSide} lines · ${options.atrTolerance} ATR · ${options.minLengthBars}–${options.maxLengthBars === '0' ? '∞' : options.maxLengthBars} bars`;
};

/** What the chip shows for its strength floor. The default floor screens nothing out. */
const volumeLevelStrengthSummary = (filter: ScannerFieldFilter): string => {
  const floor = scannerVolumeLevelStrengthFloor(filter);
  return floor <= SCANNER_VOLUME_LEVEL_STRENGTH_DEFAULT ? '' : `\u2265${floor}`;
};

const levelParametersSummary = (filter: ScannerFieldFilter) =>
  isScannerTrendlineLevelField(filter.field)
    ? trendlineParametersSummary(filter)
    : isScannerVolumeLevelField(filter.field)
      ? volumeZoneParametersSummary(filter)
      : isScannerMultiTimeframeLevelField(filter.field)
        ? (filter.length ?? SCANNER_MULTI_TIMEFRAME_PERIOD_DEFAULT)
        : isScannerBreakLevelField(filter.field)
          ? pivotBarsSummary(filter)
          : '';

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
      (preset.filter.line ?? '') === (filter.line ?? '') &&
      preset.filter.target === filter.target &&
      (preset.filter.targetLength ?? '') === (filter.targetLength ?? '') &&
      (preset.filter.targetLine ?? '') === (filter.targetLine ?? '') &&
      (preset.filter.targetTimeframe ?? '') === (filter.targetTimeframe ?? '') &&
      (preset.filter.value ?? '') === (filter.value ?? '') &&
      (preset.filter.valueTo ?? '') === (filter.valueTo ?? ''),
  )?.id ?? null;

const CROSS_DIRECTION_LABELS = {
  up: 'Crossed up',
  down: 'Crossed down',
} as const;

const PROSCRIPT_SIGNAL_LABELS: Record<ScannerProScriptSignal, string> = {
  buy: 'Buy signal',
  sell: 'Sell signal',
};

/**
 * What the two sides mean, said in terms of the chart rather than of the scanner.
 *
 * A study declares its markers with `plotshape`, and the marker is the contract: a triangle under
 * the bar is a buy and one over it is a sell, which is exactly what the chart paints. Saying so
 * here is what stops the filter looking as though it knows what a series called `buy_signal` means.
 */
const PROSCRIPT_SIGNAL_HINT =
  'Matches stocks where the chosen Community strategy drew that marker inside the window \u2014 a ' +
  'triangle below the bar is a buy, one above it is a sell. The window counts calendar days back ' +
  'from the last session, whichever timeframe the signal is read on.';

const MACD_DIVERGENCE_SIGNAL_LABELS: Record<ScannerMacdDivergenceSignal, string> = {
  buy: 'Buy signal now',
  sell: 'Sell signal now',
};

const MACD_DIVERGENCE_HINTS: Record<ScannerMacdDivergenceField, string> = {
  macdDivergence:
    "Matches only when the MACD Divergence indicator's BUY or SELL badge first confirms on the latest candle — a lower price low against a higher MACD low, or a higher price high against a lower MACD high. Uses the built-in defaults: close, 12/26/9, EMA/EMA, pivots 5/5, 5-60 bars apart.",
};

/**
 * Indicators the scanner serves at one fixed parameterization, shown the way the reference
 * screener shows its editable ones but stated rather than offered. The snapshot precomputes MACD
 * at the chart's shipped 12/26/9 only, so a hit here describes exactly the MACD the chart draws.
 */
const INDICATOR_FIXED_PARAMETERS: Partial<Record<ScannerIndicatorField, string>> = {
  // Fast and slow only, as the reference states them. The 9-period signal smoothing is a
  // property of the Signal plot rather than of the pair this row names.
  macd: '12, 26',
  // Written the reference's way round: %K smoothing, %D smoothing, RSI length, Stochastic length.
  stochasticRsi: '3,3,14,14',
  mfi: '14',
  // Both are served at one period, which `SCANNER_TARGET_LENGTHS` already names for the target
  // row. Stating it from that same list is what keeps the header and the target from drifting.
  cci: SCANNER_TARGET_LENGTHS.cci?.[0],
  dmi: SCANNER_TARGET_LENGTHS.dmi?.[0],
};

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

/**
 * How strong a zone the S/R Vol chip will answer with. A zone is rated 1-10 on one fixed scale
 * across the whole market, so the number means the same thing on every symbol; the three
 * anchors are named because a bare "7" says nothing about how selective it is.
 */
const VOLUME_LEVEL_STRENGTH_LABELS: Record<number, string> = {
  1: 'Any zone',
  2: '2 or stronger',
  3: '3 or stronger',
  4: '4 or stronger',
  5: '5 or stronger (above average)',
  6: '6 or stronger',
  7: '7 or stronger',
  8: '8 or stronger (strong)',
  9: '9 or stronger',
  10: '10 only (strongest)',
};

/**
 * A field is found by its own name and by the conditions it offers. That second half is what
 * makes typing "52" reach New high: the window is the condition's name, and the reference
 * screener lists it that way round -- "52 weeks", captioned "New high".
 */
/** Words traders search by that a filter's label does not contain. */
const FILTER_SEARCH_TERMS: Partial<Record<ScannerFilterField, readonly string[]>> = {
  priceRangePercent: ['consolidation', 'sideways', 'tight range'],
  listingType: ['adr', 'gdr', 'dual listed', 'cross listed', 'foreign listing'],
};

const filterFieldMatchesSearch = (field: ScannerFilterField, search: string): boolean => {
  const needle = search.trim().toLocaleLowerCase();
  if (!needle) return true;
  if (FILTER_LABELS[field].toLocaleLowerCase().includes(needle)) return true;
  if (FILTER_SEARCH_TERMS[field]?.some((term) => term.includes(needle))) return true;
  if (field === 'candlestickPattern') {
    return SCANNER_CANDLESTICK_PATTERNS.some((pattern) =>
      pattern.label.toLocaleLowerCase().includes(needle),
    );
  }
  const checklistOptions = CHECKLIST_FILTER_SPECS[field]?.options;
  if (checklistOptions) {
    return checklistOptions.some((option) => option.toLocaleLowerCase().includes(needle));
  }
  return (contextualFilterPresetSet(field)?.presets ?? []).some((preset) =>
    preset.title.toLocaleLowerCase().includes(needle),
  );
};

export {
  COMPARABLE_FILTERS,
  CROSS_DIRECTION_LABELS,
  FILTER_CATALOG,
  FILTER_DIALOG_ID,
  FILTER_LABELS,
  FILTER_RAIL_FIELDS,
  FILTER_RAIL_LABELS,
  INDICATOR_FIXED_PARAMETERS,
  INDICATOR_SHORT_LABELS,
  INDICATOR_TIMEFRAME_LABELS,
  INDICATOR_TIMEFRAME_SUMMARIES,
  VOLUME_LEVEL_STRENGTH_LABELS,
  volumeLevelStrengthSummary,
  EXTREME_PERIOD_LABELS,
  newExtremeFieldForDistance,
  extremePeriodLabel,
  filterFieldMatchesSearch,
  MACD_DIVERGENCE_HINTS,
  MACD_DIVERGENCE_SIGNAL_LABELS,
  PROSCRIPT_SIGNAL_HINT,
  PROSCRIPT_SIGNAL_LABELS,
  NUMERIC_FILTERS,
  PRICE_TARGETS,
  CHECKLIST_FILTER_SPECS,
  SLOPE_OPERATOR_LABELS,
  STRATEGY_GROUP_TITLE,
  TABLE_COLUMNS,
  TABLE_VIEWS,
  TARGET_LABELS,
  TARGET_LINE_LABELS,
  TARGET_LINE_SUMMARY_LABELS,
  contextualFilterPresetSet,
  filterInputPlaceholder,
  filterInputHint,
  filterInputType,
  filterInputUnit,
  isCompactQuantityField,
  matchingPresetId,
  bollingerBandsPresets,
  movingAveragePresets,
  operatorLabel,
  percentSummary,
  levelParametersSummary,
  pivotBarsSummary,
  slopeSummary,
  targetSummary,
  type ChecklistFilterSpec,
  type FilterPreset,
};
