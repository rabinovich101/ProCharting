import assert from 'node:assert/strict';

import {
  DEFAULT_SCANNER_FILTERS,
  SCANNER_ATR_PERCENT_OPERATORS,
  SCANNER_INDICATOR_DEFAULT_LENGTH,
  SCANNER_INDICATOR_LENGTHS,
  SCANNER_INDICATOR_LINES,
  SCANNER_INDICATOR_TIMEFRAMES,
  SCANNER_MAX_SLOPE_LOOKBACK,
  SCANNER_TARGET_LENGTHS,
  SCANNER_TARGET_LINES,
  applyScannerQuery,
  collectScannerIndicatorColumns,
  collectScannerLevelRequests,
  collectScannerSlopeRequests,
  collectScannerTrendlineRequests,
  collectScannerVolumeLevelRequests,
  compactScannerNumber,
  createScannerSortValueResolver,
  formatScannerVolumeLevelStrength,
  hasActiveScannerIndicatorFilters,
  isScannerFieldFilter,
  isScannerFieldFilterActive,
  isScannerFilterState,
  isScannerLevelFilterActive,
  matchesScannerFieldFilter,
  isScannerSlopeFilterActive,
  isScannerSort,
  isUsdEquivalentQuote,
  normalizeScannerFieldFilters,
  normalizeScannerSort,
  parseScannerNumber,
  parseScannerPresetDefinition,
  parseScannerSearchParams,
  resolveScannerExtremeDistance,
  resolveScannerLevelValue,
  resolveScannerVolumeLevel,
  resolveScannerVolumeLevelStrength,
  scannerFilterIdentity,
  scannerFilterOperatorsFor,
  scannerFilterTargetColumn,
  scannerFilterTargetsFor,
  scannerIndicatorColumn,
  scannerLevelColumn,
  scannerLevelSort,
  scannerSortLevelFilter,
  scannerSortSupertrendAgeTimeframe,
  scannerSortTimeframePercentColumn,
  scannerSupertrendAgeColumn,
  scannerSupertrendDirectionColumn,
  scannerTargetDefaultLength,
  scannerTimeframePercentColumn,
  scannerTrendlineColumn,
  scannerTrendlinePreviousColumn,
  scannerVolumeLevelColumn,
  scannerVolumeLevelStrengthFloor,
  scannerVolumeLevelTierMask,
  scannerVolumeLevelTiersFromMask,
  scannerVolumeZoneColumn,
  scannerVolumeZoneColumns,
  scannerVolumeZoneScoreColumn,
  scannerVolumeZoneTierColumn,
  scannerVolumeLevelScoreColumn,
  scannerVolumeLevelStrength,
  scannerVolumeLevelStrengthSort,
  scannerSlopeColumn,
  stripScannerLocalFilters,
  stripScannerSlopes,
  ScannerQueryError,
  scannerFieldFilterError,
  scannerFilterStateError,
  type ScannerFieldFilter,
  type ScannerRow,
} from '../lib/scanner.ts';
import {
  getAssetIconFallback,
  getAssetIconUrl,
  getTradingViewAssetIconUrl,
} from '../lib/assetIcons.ts';
import {
  extremeDraftError,
  extremeDraftFromFilter,
  extremeFilterFromDraft,
  extremeFilterSummary,
} from '../features/scanner/lib/scanner-extreme-editor.ts';
import { dropUnreadableScannerFilters } from '../features/scanner/lib/scanner-unreadable-filters.ts';
import { scannerValueError } from '../features/scanner/lib/scanner-value-error.ts';


assert.equal(isUsdEquivalentQuote('USDT'), true);
assert.equal(isUsdEquivalentQuote('usd'), true);
assert.equal(isUsdEquivalentQuote('BTC'), false);
assert.equal(isUsdEquivalentQuote('JPY'), false);
assert.equal(parseScannerNumber('1K'), 1_000);
assert.equal(parseScannerNumber('1M'), 1_000_000);
assert.equal(parseScannerNumber('1.5B'), 1_500_000_000);
assert.equal(parseScannerNumber('1T'), 1_000_000_000_000);
assert.equal(parseScannerNumber('2.5m'), 2_500_000);
assert.equal(parseScannerNumber('-2.5M'), -2_500_000);
assert.equal(parseScannerNumber('1,000'), 1_000);
assert.equal(parseScannerNumber('1e6'), 1_000_000);
assert.equal(parseScannerNumber('1MM'), null);
assert.equal(parseScannerNumber('hello'), null);
// The suffix shifts the decimal point, so a compact bound is exactly the number it names.
assert.equal(parseScannerNumber('32.093K'), 32_093);
assert.equal(parseScannerNumber('1.23456789B'), 1_234_567_890);
assert.equal(parseScannerNumber('1.5e3K'), 1_500_000);
assert.equal(parseScannerNumber('1C'), null);
assert.equal(parseScannerNumber('1e400'), null);
assert.equal(compactScannerNumber('1000000000'), '1B');
assert.equal(compactScannerNumber('1,500,000,000'), '1.5B');
assert.equal(compactScannerNumber('2000000000000'), '2T');
assert.equal(compactScannerNumber('1234567890'), '1.23456789B');
assert.equal(compactScannerNumber('-5000000000'), '-5B');
assert.equal(compactScannerNumber('32093'), '32.093K');
assert.equal(compactScannerNumber('1e9'), '1B');
// The division's float noise never reaches the field, and no exponent form is written.
assert.equal(compactScannerNumber('61390.8'), '61.3908K');
assert.equal(compactScannerNumber('1e33'), '1e33');
// Below a thousand, already compact, or not a number: left as typed.
assert.equal(compactScannerNumber('999'), '999');
assert.equal(compactScannerNumber('1500M'), '1500M');
assert.equal(compactScannerNumber('1C'), '1C');
assert.equal(compactScannerNumber(''), '');
for (const digits of ['1000', '65863768', '527410013632073', '2039758829681', '67304740474899']) {
  assert.equal(parseScannerNumber(compactScannerNumber(digits)), Number(digits), digits);
}
// The manual editor refuses text the scan would ignore, naming the bound it is about.
assert.deepEqual(scannerValueError('marketCap', 'gte', '1C', ''), {
  bound: 'value',
  message: 'Value must be a number.',
});
assert.deepEqual(scannerValueError('marketCap', 'between', '1B', '1C'), {
  bound: 'valueTo',
  message: 'To must be a number.',
});
assert.deepEqual(scannerValueError('marketCap', 'between', 'x', '5B'), {
  bound: 'value',
  message: 'From must be a number.',
});
assert.deepEqual(scannerValueError('sma', 'abovePercent', '5%', ''), {
  bound: 'value',
  message: 'From % must be a number.',
});
assert.deepEqual(scannerValueError('sma', 'belowPercent', '5', '1O'), {
  bound: 'valueTo',
  message: 'To % must be a number.',
});
assert.deepEqual(scannerValueError('atrPercent', 'outside', '1', 'x'), {
  bound: 'valueTo',
  message: 'To must be a number.',
});
assert.equal(scannerValueError('marketCap', 'gte', '1.5T', ''), null);
assert.equal(scannerValueError('marketCap', 'between', '1,000,000', '2e9'), null);
// An empty bound is the editor's required check, and an open-ended band is valid.
assert.equal(scannerValueError('marketCap', 'gte', '', ''), null);
assert.equal(scannerValueError('sma', 'abovePercent', '5', ''), null);
// A second bound only matters to a range or a band.
assert.equal(scannerValueError('marketCap', 'gte', '1B', 'stale'), null);
// Words and dates are not typed numbers.
assert.equal(scannerValueError('industry', 'contains', 'Software', ''), null);
assert.equal(scannerValueError('earningsDate', 'gte', '2026-10-08', ''), null);
assert.equal(getAssetIconUrl('BTC'), 'https://assets.coincap.io/assets/icons/btc@2x.png');
assert.equal(getAssetIconUrl('1000PEPE'), 'https://assets.coincap.io/assets/icons/pepe@2x.png');
assert.equal(getAssetIconUrl(''), undefined);
assert.equal(
  getTradingViewAssetIconUrl('1000PEPE'),
  'https://s3-symbol-logo.tradingview.com/crypto/XTVC1000PEPE--big.svg',
);
assert.equal(getTradingViewAssetIconUrl('BTC/USDT'), undefined);
assert.equal(getTradingViewAssetIconUrl(''), undefined);
assert.equal(getAssetIconFallback('BTC'), 'BT');
assert.equal(getAssetIconFallback('^GSPC'), 'GS');
assert.equal(getAssetIconFallback('', ''), '?');
assert.deepEqual(SCANNER_INDICATOR_TIMEFRAMES, [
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
]);
// Pinned to the lengths TradingView actually serves: it returns null for anything else
// (33, 175, >300) and offers no parameterized column syntax, so this grid is the full set
// the scanner can offer. It is the same for SMA and EMA and on every indicator timeframe.
const TRADINGVIEW_MOVING_AVERAGE_LENGTHS = [
  '2', '3', '5', '6', '7', '8', '9', '10', '12', '13', '14', '15', '20', '21', '25', '26',
  '30', '34', '40', '50', '55', '60', '75', '89', '100', '120', '144', '150', '200', '250',
  '300',
];
for (const field of ['sma', 'ema', 'smaCross', 'emaCross'] as const) {
  assert.deepEqual(
    [...SCANNER_INDICATOR_LENGTHS[field]],
    TRADINGVIEW_MOVING_AVERAGE_LENGTHS,
    `${field} must offer every TradingView-supported moving-average length`,
  );
}
assert.equal(scannerIndicatorColumn('sma', '150', '1D'), 'SMA150');
assert.equal(scannerIndicatorColumn('ema', '150', '60'), 'EMA150|60');
assert.equal(
  isScannerFieldFilter({ field: 'sma', operator: 'gt', value: '100', length: '150' }),
  true,
);
assert.equal(
  isScannerFieldFilter({ field: 'ema', operator: 'gt', value: '100', length: '33' }),
  false,
);

assert.equal(scannerIndicatorColumn('sma', '34', '60'), 'SMA34|60');
assert.equal(scannerIndicatorColumn('smaCross', '9', '60', 1), 'SMA9[1]|60');
assert.equal(scannerIndicatorColumn('ema', '13', '1W'), 'EMA13|1W');
assert.equal(scannerIndicatorColumn('ema', '9', '1D', 1), 'EMA9[1]');
assert.equal(scannerIndicatorColumn('ema', '9', '60', 1), 'EMA9[1]|60');
assert.equal(scannerIndicatorColumn('rsi', '21', '1M'), 'RSI21|1M');
assert.equal(scannerIndicatorColumn('rsi', '14', '1D'), 'RSI');
assert.equal(scannerIndicatorColumn('macd', undefined, '5'), 'MACD.macd|5');
assert.equal(scannerIndicatorColumn('adx', undefined, '1D'), 'ADX');
assert.equal(scannerIndicatorColumn('adx', undefined, '1W'), 'ADX|1W');
assert.equal(scannerIndicatorColumn('atrPercent', '14', '120'), 'ATR|120');
assert.equal(
  scannerIndicatorColumn('relativeVolume', undefined, '60'),
  'relative_volume_10d_calc|60',
);
assert.deepEqual(
  collectScannerIndicatorColumns([
    { field: 'sma', operator: 'gt', value: '100', length: '34', timeframe: '60' },
    { field: 'sma', operator: 'lt', value: '200', length: '50', timeframe: '1W' },
    { field: 'sma', operator: 'lt', value: '150', length: '34', timeframe: '60' },
    { field: 'ema', operator: 'gt', value: '100', length: '13', timeframe: '1W' },
    { field: 'rsi', operator: 'gte', value: '50', length: '21', timeframe: '1M' },
    { field: 'atr', operator: 'lt', value: '10', length: '14', timeframe: '120' },
    { field: 'atrPercent', operator: 'lt', value: '5', length: '14', timeframe: '120' },
    { field: 'macd', operator: 'gt', value: '0', timeframe: '5' },
    { field: 'sma', operator: 'gt', value: '100', length: '20', timeframe: '1D' },
    { field: 'price', operator: 'gt', value: '100' },
  ]),
  ['SMA34|60', 'SMA50|1W', 'EMA13|1W', 'RSI21|1M', 'ATR|120', 'MACD.macd|5'],
);
assert.deepEqual(
  collectScannerIndicatorColumns([
    { field: 'relativeVolume', operator: 'gte', value: '1', timeframe: '1D' },
    { field: 'relativeVolume', operator: 'gte', value: '2', timeframe: '60' },
    { field: 'relativeVolume', operator: 'lt', value: '4', timeframe: '60' },
  ]),
  ['relative_volume_10d_calc|60'],
);
assert.deepEqual(
  collectScannerIndicatorColumns([
    {
      field: 'smaCross',
      operator: 'is',
      value: 'up',
      length: '9',
      length2: '21',
      timeframe: '1D',
    },
  ]),
  ['SMA9', 'SMA21', 'SMA9[1]', 'SMA21[1]'],
);
assert.deepEqual(
  collectScannerIndicatorColumns([
    {
      field: 'emaCross',
      operator: 'is',
      value: 'up',
      length: '9',
      length2: '21',
      timeframe: '1D',
    },
  ]),
  ['EMA9', 'EMA21', 'EMA9[1]', 'EMA21[1]'],
);
assert.deepEqual(
  collectScannerIndicatorColumns([
    {
      field: 'emaCross',
      operator: 'is',
      value: 'down',
      length: '12',
      length2: '26',
      timeframe: '60',
    },
  ]),
  ['EMA12|60', 'EMA26|60', 'EMA12[1]|60', 'EMA26[1]|60'],
);
assert.equal(
  hasActiveScannerIndicatorFilters([
    { field: 'rsi', operator: 'lt', value: '', length: '21', timeframe: '60' },
  ]),
  false,
);
assert.equal(
  hasActiveScannerIndicatorFilters([
    { field: 'rsi', operator: 'lt', value: '30', length: '14', timeframe: '1D' },
  ]),
  true,
);
assert.equal(
  hasActiveScannerIndicatorFilters([{ field: 'sma20', operator: 'gt', value: '100' }]),
  true,
);
assert.equal(
  hasActiveScannerIndicatorFilters([
    { field: 'relativeVolume', operator: 'gte', value: '1.5', timeframe: '60' },
  ]),
  true,
);
assert.equal(
  hasActiveScannerIndicatorFilters([{ field: 'relativeVolume10d', operator: 'gte', value: '1.5' }]),
  true,
);
assert.equal(
  isScannerFieldFilterActive({ field: 'rsi', operator: 'lt', value: 'not-a-number' }),
  false,
);
assert.equal(isScannerFieldFilterActive({ field: 'emaCross', operator: 'is', value: 'up' }), true);
assert.equal(isScannerFieldFilterActive({ field: 'emaCross', operator: 'is', value: '' }), false);
assert.equal(isScannerFieldFilterActive({ field: 'smaCross', operator: 'is', value: 'down' }), true);
assert.equal(isScannerFieldFilterActive({ field: 'smaCross', operator: 'is', value: 'above' }), false);
assert.deepEqual(
  normalizeScannerFieldFilters([
    {
      field: 'smaCross',
      operator: 'is',
      value: 'up',
      length: '9',
      length2: '21',
      timeframe: '60',
    },
    {
      field: 'smaCross',
      operator: 'is',
      value: 'down',
      length: '9',
      length2: '21',
      timeframe: '60',
    },
    {
      field: 'smaCross',
      operator: 'is',
      value: 'up',
      length: '21',
      length2: '21',
      timeframe: '1D',
    },
  ]),
  [
    {
      field: 'smaCross',
      operator: 'is',
      value: 'up',
      length: '9',
      length2: '21',
      timeframe: '60',
    },
  ],
);
assert.deepEqual(
  normalizeScannerFieldFilters([
    {
      field: 'emaCross',
      operator: 'is',
      value: 'up',
      length: '9',
      length2: '21',
      timeframe: '60',
    },
    {
      field: 'emaCross',
      operator: 'is',
      value: 'down',
      length: '9',
      length2: '21',
      timeframe: '60',
    },
    {
      field: 'emaCross',
      operator: 'is',
      value: 'sideways',
      length: '12',
      length2: '26',
      timeframe: '1D',
    },
    {
      field: 'emaCross',
      operator: 'is',
      value: 'up',
      length: '21',
      length2: '21',
      timeframe: '1D',
    },
    { field: 'ema', operator: 'gt', value: '100', length: '20', length2: '50' },
  ]),
  [
    {
      field: 'emaCross',
      operator: 'is',
      value: 'up',
      length: '9',
      length2: '21',
      timeframe: '60',
    },
  ],
);
assert.deepEqual(
  normalizeScannerFieldFilters(
    [
      { field: 'sma', operator: 'gt', value: '100', length: '20', timeframe: '60' },
      { field: 'sma', operator: 'lt', value: '200', length: '50', timeframe: '60' },
      { field: 'sma', operator: 'gte', value: '120', length: '20', timeframe: '60' },
    ],
    20,
  ),
  [
    { field: 'sma', operator: 'gt', value: '100', length: '20', timeframe: '60' },
    { field: 'sma', operator: 'lt', value: '200', length: '50', timeframe: '60' },
  ],
);
assert.deepEqual(
  normalizeScannerFieldFilters([
    { field: 'relativeVolume', operator: 'gte', value: '1.5', timeframe: '60' },
    { field: 'relativeVolume', operator: 'lt', value: '3', timeframe: '60' },
    { field: 'relativeVolume', operator: 'gte', value: '1', length: '10', timeframe: '1D' },
    { field: 'relativeVolume', operator: 'gte', value: '1', timeframe: '4H' },
    { field: 'relativeVolume10d', operator: 'gte', value: '1.25' },
  ]),
  [
    { field: 'relativeVolume', operator: 'gte', value: '1.5', timeframe: '60' },
    { field: 'relativeVolume10d', operator: 'gte', value: '1.25' },
  ],
);
assert.equal(
  normalizeScannerFieldFilters([
    { field: 'sma', operator: 'gt', value: '1', length: '20', timeframe: '1D' },
    { field: 'sma', operator: 'gt', value: '1', length: '50', timeframe: '1D' },
    { field: 'sma', operator: 'gt', value: '1', length: '200', timeframe: '1D' },
    { field: 'ema', operator: 'gt', value: '1', length: '20', timeframe: '1D' },
    { field: 'ema', operator: 'gt', value: '1', length: '50', timeframe: '1D' },
    { field: 'ema', operator: 'gt', value: '1', length: '200', timeframe: '1D' },
    { field: 'rsi', operator: 'gt', value: '1', length: '14', timeframe: '1D' },
    { field: 'macd', operator: 'gt', value: '0', timeframe: '1D' },
  ]).length,
  8,
);

// The upstream row and technicals normalizers moved to `services/scanner`, which is now the only
// code that parses a provider payload; their coverage moved with them to that service's tests.

const rows: ScannerRow[] = [
  {
    id: 'STOCK:AAPL',
    symbol: 'AAPL',
    name: 'Apple Inc.',
    assetGroup: 'stocks',
    venue: 'stocks',
    market: 'NASDAQ',
    currency: 'USD',
    price: 210,
    change: 3,
    changePercent: 1.45,
    high: 212,
    low: 205,
    volume: 50_000_000,
    quoteVolume: 10_500_000_000,
    indexIds: ['SP:SPX'],
    marketCap: 3_100_000_000_000,
    sector: 'Technology Services',
    peRatio: 31.5,
    rsi: 48,
    relativeVolume10d: 1.8,
    earningsNextDate: Date.parse('2026-08-01'),
  },
  {
    id: 'BTCUSDT',
    symbol: 'BTCUSDT',
    name: 'BTC / USDT',
    assetGroup: 'spot',
    venue: 'binance-spot',
    market: 'Binance',
    currency: 'USDT',
    price: 65_000,
    change: -1_000,
    changePercent: -1.51,
    high: 67_000,
    low: 64_500,
    volume: 20_000,
    quoteVolume: 1_300_000_000,
  },
  {
    id: 'STOCK:NVDA',
    symbol: 'NVDA',
    name: 'NVIDIA Corporation',
    assetGroup: 'stocks',
    venue: 'stocks',
    market: 'NASDAQ',
    currency: 'USD',
    price: 180,
    change: 6,
    changePercent: 3.45,
    high: 182,
    low: 174,
    volume: 80_000_000,
    quoteVolume: 14_400_000_000,
    indexIds: ['NASDAQ:NDX'],
    marketCap: 4_200_000_000_000,
    sector: 'Electronic Technology',
    peRatio: 45.6,
    rsi: 61.2,
    relativeVolume10d: 0.8,
    earningsNextDate: Date.parse('2026-08-20'),
  },
];

const defaults = parseScannerSearchParams(new URLSearchParams());
assert.deepEqual(defaults.assetGroups, ['stocks']);
assert.equal(defaults.sort, 'quoteVolume');
assert.equal(defaults.limit, 50);

const indexFilters = parseScannerSearchParams(
  new URLSearchParams({
    assets: 'stocks,spot',
    indexes: 'SP:SPX,NOT:A_REAL_INDEX,NASDAQ:NDX,SP:SPX',
  }),
);
assert.deepEqual(indexFilters.indexIds, ['SP:SPX', 'NASDAQ:NDX']);
assert.deepEqual(
  applyScannerQuery(rows, indexFilters).rows.map((row) => row.symbol),
  ['NVDA', 'AAPL'],
);
assert.deepEqual(
  parseScannerPresetDefinition({
    filters: {
      ...defaults,
      indexIds: ['SP:SPX', 'RETIRED:INDEX', 'SP:SPX'],
    },
    tableView: 'overview',
  })?.filters.indexIds,
  ['SP:SPX'],
);

// ADX is TradingView's fixed native series: timeframe changes the column, but no invented
// length parameter is accepted.
const adxRows: ScannerRow[] = [
  { ...rows[0]!, technicals: { ADX: 18, 'ADX|1W': 27 } },
  { ...rows[2]!, technicals: { ADX: 32, 'ADX|1W': 22 } },
];
const strongAdx = { field: 'adx', operator: 'gte', value: '25', timeframe: '1D' } as const;
assert.equal(isScannerFieldFilter(strongAdx), true);
assert.equal(isScannerFieldFilter({ ...strongAdx, length: '14' }), false);
assert.deepEqual(collectScannerIndicatorColumns([strongAdx]), ['ADX']);
assert.deepEqual(collectScannerIndicatorColumns([{ ...strongAdx, timeframe: '1W' }]), ['ADX|1W']);
assert.deepEqual(
  applyScannerQuery(adxRows, { ...defaults, fieldFilters: [strongAdx] }).rows.map(
    (row) => row.symbol,
  ),
  ['NVDA'],
);
assert.deepEqual(
  applyScannerQuery(adxRows, {
    ...defaults,
    fieldFilters: [{ ...strongAdx, timeframe: '1W' }],
  }).rows.map((row) => row.symbol),
  ['AAPL'],
);

const combined = parseScannerSearchParams(
  new URLSearchParams({
    assets: 'stocks,spot,unknown',
    minChange: '2',
    sort: 'changePercent',
    direction: 'desc',
  }),
);
assert.deepEqual(combined.assetGroups, ['stocks', 'spot']);

for (const sort of [
  'marketCap',
  'peRatio',
  'performance1w',
  'grossMargin',
  'premarketVolume',
  'premarketGapPercent',
  'postmarketPrice',
] as const) {
  assert.equal(parseScannerSearchParams(new URLSearchParams({ sort })).sort, sort);
}

const numericSortRows: ScannerRow[] = [
  { ...rows[0]!, performance1w: 8 },
  { ...rows[1]!, performance1w: -3 },
  { ...rows[2]!, performance1w: undefined },
];
assert.deepEqual(
  applyScannerQuery(numericSortRows, {
    ...defaults,
    assetGroups: ['stocks', 'spot'],
    sort: 'performance1w',
  }).rows.map((row) => row.symbol),
  ['AAPL', 'BTCUSDT', 'NVDA'],
);
assert.deepEqual(
  applyScannerQuery(numericSortRows, {
    ...defaults,
    assetGroups: ['stocks', 'spot'],
    sort: 'performance1w',
    direction: 'asc',
  }).rows.map((row) => row.symbol),
  ['BTCUSDT', 'AAPL', 'NVDA'],
  'missing numeric values stay last in either direction',
);

const indicatorParameterFilters = parseScannerSearchParams(
  new URLSearchParams({
    filters: JSON.stringify([
      { field: 'sma', operator: 'gt', value: '100', length: '34', timeframe: '60' },
      { field: 'rsi', operator: 'lt', value: '70', length: '21', timeframe: '1M' },
      { field: 'atrPercent', operator: 'lt', value: '5', length: '14', timeframe: '1W' },
      { field: 'macd', operator: 'gt', value: '0', timeframe: '5' },
      { field: 'rsi', operator: 'gt', value: '20', length: '20', timeframe: '1W' },
    ]),
  }),
);
assert.deepEqual(indicatorParameterFilters.fieldFilters, [
  { field: 'sma', operator: 'gt', value: '100', length: '34', timeframe: '60' },
  { field: 'rsi', operator: 'lt', value: '70', length: '21', timeframe: '1M' },
  { field: 'atrPercent', operator: 'lt', value: '5', length: '14', timeframe: '1W' },
  { field: 'macd', operator: 'gt', value: '0', timeframe: '5' },
  { field: 'rsi', operator: 'gt', value: '20', length: '20', timeframe: '1W' },
]);
// Parameters the panel never offers are refused, not dropped: a dropped filter widens the scan.
for (const unsupported of [
  { field: 'rsi', operator: 'lt', value: '70', length: '6', timeframe: '1D' },
  { field: 'ema', operator: 'gt', value: '100', length: '20', timeframe: '4H' },
  { field: 'macd', operator: 'gt', value: '0', length: '12', timeframe: '1D' },
  { field: 'price', operator: 'gt', value: '100', timeframe: '60' },
]) {
  assert.throws(
    () =>
      parseScannerSearchParams(
        new URLSearchParams({
          filters: JSON.stringify([{ field: 'rsi', operator: 'gt', value: '20' }, unsupported]),
        }),
      ),
    (error: unknown) =>
      error instanceof ScannerQueryError &&
      error.message ===
        'filters[1] is not a valid scanner filter. Check its field, operator and settings.',
    JSON.stringify(unsupported),
  );
}

const emaCrossFilters = parseScannerSearchParams(
  new URLSearchParams({
    filters: JSON.stringify([
      {
        field: 'emaCross',
        operator: 'is',
        value: 'down',
        length: '12',
        length2: '26',
        timeframe: '60',
      },
    ]),
  }),
);
assert.deepEqual(emaCrossFilters.fieldFilters, [
  {
    field: 'emaCross',
    operator: 'is',
    value: 'down',
    length: '12',
    length2: '26',
    timeframe: '60',
  },
]);

const smaCrossFilters = parseScannerSearchParams(
  new URLSearchParams({
    filters: JSON.stringify([
      {
        field: 'smaCross',
        operator: 'is',
        value: 'up',
        length: '12',
        length2: '26',
        timeframe: '1W',
      },
    ]),
  }),
);
assert.deepEqual(smaCrossFilters.fieldFilters, [
  {
    field: 'smaCross',
    operator: 'is',
    value: 'up',
    length: '12',
    length2: '26',
    timeframe: '1W',
  },
]);

// Change % and Gap % are the plain fields that take a timeframe: the daily default keeps reading
// the row value, while any other timeframe is served as a `change|<tf>` technicals column.
assert.equal(isScannerFieldFilter({ field: 'changePercent', operator: 'gte', value: '2' }), true);
assert.equal(
  isScannerFieldFilter({ field: 'changePercent', operator: 'gte', value: '2', timeframe: '1W' }),
  true,
);
assert.equal(
  isScannerFieldFilter({ field: 'changePercent', operator: 'gte', value: '2', timeframe: '4H' }),
  false,
);
assert.equal(
  isScannerFieldFilter({ field: 'changePercent', operator: 'gte', value: '2', length: '14' }),
  false,
);
assert.equal(scannerTimeframePercentColumn('changePercent', '1W'), 'change|1W');
assert.equal(scannerTimeframePercentColumn('changePercent', '1D'), undefined);
assert.equal(scannerTimeframePercentColumn('changePercent', undefined), undefined);
assert.deepEqual(
  collectScannerIndicatorColumns([
    { field: 'changePercent', operator: 'gte', value: '2', timeframe: '1W' },
  ]),
  ['change|1W'],
);
assert.deepEqual(
  collectScannerIndicatorColumns([{ field: 'changePercent', operator: 'gte', value: '2' }]),
  [],
);
assert.equal(
  hasActiveScannerIndicatorFilters([
    { field: 'changePercent', operator: 'gte', value: '2', timeframe: '60' },
  ]),
  true,
);
assert.equal(
  hasActiveScannerIndicatorFilters([{ field: 'changePercent', operator: 'gte', value: '2' }]),
  false,
);
assert.notEqual(
  scannerFilterIdentity({ field: 'changePercent', operator: 'gte', value: '2' }),
  scannerFilterIdentity({ field: 'changePercent', operator: 'gte', value: '2', timeframe: '1W' }),
);
const changeTimeframeFilters = parseScannerSearchParams(
  new URLSearchParams({
    filters: JSON.stringify([
      { field: 'changePercent', operator: 'gte', value: '2', timeframe: '1W' },
    ]),
  }),
);
assert.deepEqual(changeTimeframeFilters.fieldFilters, [
  { field: 'changePercent', operator: 'gte', value: '2', timeframe: '1W' },
]);
assert.throws(
  () =>
    parseScannerSearchParams(
      new URLSearchParams({
        filters: JSON.stringify([
          { field: 'changePercent', operator: 'gte', value: '2', timeframe: '1W' },
          { field: 'changePercent', operator: 'lte', value: '-3', timeframe: '4H' },
        ]),
      }),
    ),
  (error: unknown) =>
    error instanceof ScannerQueryError &&
    error.message.startsWith('filters[1] is not a valid scanner filter.'),
);
const changeTimeframeRows: ScannerRow[] = [
  { ...rows[0]!, technicals: { 'change|1W': 4.2 } },
  { ...rows[1]!, technicals: { 'change|1W': -6.5 } },
];
assert.equal(
  createScannerSortValueResolver('change|1W', changeTimeframeFilters.fieldFilters)(
    changeTimeframeRows[0]!,
  ),
  4.2,
  'the shared resolver exposes the computed value used for ordering',
);
assert.deepEqual(
  applyScannerQuery(changeTimeframeRows, {
    ...defaults,
    assetGroups: ['stocks', 'spot'],
    fieldFilters: [{ field: 'changePercent', operator: 'gte', value: '2', timeframe: '1W' }],
  }).rows.map((row) => row.symbol),
  ['AAPL'],
);
// Without a timeframe the filter still reads the daily row value, crypto rows included.
assert.deepEqual(
  applyScannerQuery(changeTimeframeRows, {
    ...defaults,
    assetGroups: ['stocks', 'spot'],
    fieldFilters: [{ field: 'changePercent', operator: 'lt', value: '0' }],
  }).rows.map((row) => row.symbol),
  ['BTCUSDT'],
);

// The per-timeframe Change % column is a first-class sort key: `change|<tf>` parses, unknown
// timeframes fall back to the default sort, and sorting reads the technicals value.
assert.equal(scannerSortTimeframePercentColumn('change|1W'), 'change|1W');
assert.equal(scannerSortTimeframePercentColumn('change|4H'), undefined);
assert.equal(scannerSortTimeframePercentColumn('changePercent'), undefined);
assert.equal(scannerSortTimeframePercentColumn('change|1W|extra'), undefined);
assert.equal(
  parseScannerSearchParams(new URLSearchParams({ sort: 'change|1W' })).sort,
  'quoteVolume',
);
assert.equal(
  parseScannerSearchParams(
    new URLSearchParams({
      filters: JSON.stringify(changeTimeframeFilters.fieldFilters),
      sort: 'change|1W',
    }),
  ).sort,
  'change|1W',
);
assert.equal(
  parseScannerSearchParams(new URLSearchParams({ sort: 'change|4H' })).sort,
  'quoteVolume',
);
assert.deepEqual(
  applyScannerQuery(changeTimeframeRows, {
    ...defaults,
    assetGroups: ['stocks', 'spot'],
    sort: 'change|1W',
  }).rows.map((row) => row.symbol),
  ['AAPL', 'BTCUSDT'],
);
assert.deepEqual(
  applyScannerQuery(changeTimeframeRows, {
    ...defaults,
    assetGroups: ['stocks', 'spot'],
    sort: 'change|1W',
    direction: 'asc',
  }).rows.map((row) => row.symbol),
  ['BTCUSDT', 'AAPL'],
);
// Rows missing the technicals value sort last regardless of direction.
assert.deepEqual(
  applyScannerQuery([...changeTimeframeRows, rows[2]!], {
    ...defaults,
    assetGroups: ['stocks', 'spot'],
    sort: 'change|1W',
  }).rows.map((row) => row.symbol),
  ['AAPL', 'BTCUSDT', 'NVDA'],
);

// Gap % takes the same timeframe as Change %: the daily default reads `row.gapPercent`, any other
// timeframe the snapshot's `gap|<tf>` column, which is the bar's open against the prior close.
const gapWeeklyFilter: ScannerFieldFilter = {
  field: 'gapPercent',
  operator: 'gte',
  value: '1',
  timeframe: '1W',
};
assert.equal(isScannerFieldFilter(gapWeeklyFilter), true);
assert.equal(isScannerFieldFilter({ ...gapWeeklyFilter, timeframe: '4H' }), false);
assert.equal(isScannerFieldFilter({ ...gapWeeklyFilter, length: '14' }), false);
assert.equal(scannerTimeframePercentColumn('gapPercent', '1W'), 'gap|1W');
assert.equal(scannerTimeframePercentColumn('gapPercent', '1D'), undefined);
assert.equal(scannerTimeframePercentColumn('rsi', '1W'), undefined);
assert.deepEqual(collectScannerIndicatorColumns([gapWeeklyFilter]), ['gap|1W']);
assert.deepEqual(
  collectScannerIndicatorColumns([{ field: 'gapPercent', operator: 'gte', value: '1' }]),
  [],
);
assert.equal(hasActiveScannerIndicatorFilters([gapWeeklyFilter]), true);
assert.equal(
  hasActiveScannerIndicatorFilters([{ field: 'gapPercent', operator: 'gte', value: '1' }]),
  false,
);
assert.notEqual(
  scannerFilterIdentity({ field: 'gapPercent', operator: 'gte', value: '1' }),
  scannerFilterIdentity(gapWeeklyFilter),
);
assert.equal(scannerSortTimeframePercentColumn('gap|1W'), 'gap|1W');
assert.equal(scannerSortTimeframePercentColumn('gap|1D'), undefined);
assert.equal(scannerSortTimeframePercentColumn('gap|4H'), undefined);
assert.equal(scannerSortTimeframePercentColumn('gapPercent'), undefined);
const gapTimeframeFilters = parseScannerSearchParams(
  new URLSearchParams({ filters: JSON.stringify([gapWeeklyFilter]), sort: 'gap|1W' }),
);
assert.deepEqual(gapTimeframeFilters.fieldFilters, [gapWeeklyFilter]);
assert.equal(gapTimeframeFilters.sort, 'gap|1W');
// A weekly gap sort is only valid while a weekly Gap % chip produces it, not a weekly Change % one.
assert.equal(
  parseScannerSearchParams(
    new URLSearchParams({
      filters: JSON.stringify(changeTimeframeFilters.fieldFilters),
      sort: 'gap|1W',
    }),
  ).sort,
  'quoteVolume',
);
const gapTimeframeRows: ScannerRow[] = [
  { ...rows[0]!, gapPercent: -0.5, technicals: { 'gap|1W': 2.4 } },
  { ...rows[2]!, gapPercent: 1.2, technicals: { 'gap|1W': -0.8 } },
];
assert.deepEqual(
  applyScannerQuery(gapTimeframeRows, {
    ...defaults,
    fieldFilters: [gapWeeklyFilter],
  }).rows.map((row) => row.symbol),
  ['AAPL'],
);
assert.deepEqual(
  applyScannerQuery(gapTimeframeRows, {
    ...defaults,
    fieldFilters: [{ field: 'gapPercent', operator: 'gte', value: '1' }],
  }).rows.map((row) => row.symbol),
  ['NVDA'],
);
assert.deepEqual(
  applyScannerQuery(gapTimeframeRows, {
    ...defaults,
    sort: 'gap|1W',
    direction: 'asc',
  }).rows.map((row) => row.symbol),
  ['NVDA', 'AAPL'],
);
assert.equal(
  createScannerSortValueResolver('gap|1W', [gapWeeklyFilter])(gapTimeframeRows[1]!),
  -0.8,
);
// A preset may persist a dynamic sort key.
assert.equal(
  isScannerFilterState({
    ...defaults,
    fieldFilters: changeTimeframeFilters.fieldFilters,
    sort: 'change|1W',
  }),
  true,
);
assert.equal(isScannerFilterState({ ...defaults, sort: 'change|1W' }), false);
assert.equal(
  isScannerFilterState({ ...defaults, sort: 'change|4H' }),
  false,
);
const activeChangeSort = {
  ...defaults,
  fieldFilters: changeTimeframeFilters.fieldFilters,
  sort: 'change|1W',
  direction: 'asc',
} as const;
assert.equal(normalizeScannerSort(activeChangeSort), activeChangeSort);
assert.deepEqual(
  normalizeScannerSort({ ...defaults, sort: 'change|1W', direction: 'asc' }),
  { ...defaults, sort: 'quoteVolume', direction: 'desc' },
);
assert.deepEqual(
  normalizeScannerSort({
    ...defaults,
    fieldFilters: [
      { field: 'changePercent', operator: 'gte', value: '2', timeframe: '60' },
    ],
    sort: 'change|1W',
    direction: 'asc',
  }),
  {
    ...defaults,
    fieldFilters: [
      { field: 'changePercent', operator: 'gte', value: '2', timeframe: '60' },
    ],
    sort: 'quoteVolume',
    direction: 'desc',
  },
);

const weeklySupertrendFilter = {
  field: 'supertrend',
  operator: 'is',
  value: 'up',
  timeframe: '1W',
} as const;
const weeklySupertrendAgeSort = scannerSupertrendAgeColumn('1W');
assert.equal(scannerSortSupertrendAgeTimeframe(weeklySupertrendAgeSort), '1W');
assert.equal(scannerSortSupertrendAgeTimeframe('STA|4H'), undefined);
assert.equal(
  parseScannerSearchParams(
    new URLSearchParams({
      filters: JSON.stringify([weeklySupertrendFilter]),
      sort: weeklySupertrendAgeSort,
    }),
  ).sort,
  weeklySupertrendAgeSort,
);
assert.equal(
  parseScannerSearchParams(new URLSearchParams({ sort: weeklySupertrendAgeSort })).sort,
  'quoteVolume',
  'a computed sort without its column-producing filter is stale',
);
assert.equal(
  isScannerFilterState({
    ...defaults,
    fieldFilters: [weeklySupertrendFilter],
    sort: weeklySupertrendAgeSort,
  }),
  true,
);
assert.equal(isScannerFilterState({ ...defaults, sort: weeklySupertrendAgeSort }), false);
assert.deepEqual(
  normalizeScannerSort({ ...defaults, sort: weeklySupertrendAgeSort, direction: 'asc' }),
  { ...defaults, sort: 'quoteVolume', direction: 'desc' },
  'removing a computed column also removes its stale sort',
);
assert.deepEqual(
  normalizeScannerSort({
    ...defaults,
    fieldFilters: [{ ...weeklySupertrendFilter, timeframe: '1D' }],
    sort: weeklySupertrendAgeSort,
  }),
  {
    ...defaults,
    fieldFilters: [{ ...weeklySupertrendFilter, timeframe: '1D' }],
    sort: 'quoteVolume',
    direction: 'desc',
  },
  'editing a computed column identity resets its sort',
);

const supertrendAgeRows: ScannerRow[] = [
  {
    ...rows[0]!,
    technicals: {
      [scannerSupertrendDirectionColumn('1W')]: 1,
      [weeklySupertrendAgeSort]: 3,
    },
  },
  {
    ...rows[2]!,
    technicals: {
      [scannerSupertrendDirectionColumn('1W')]: 1,
      [weeklySupertrendAgeSort]: 9,
    },
  },
  {
    ...rows[1]!,
    technicals: { [scannerSupertrendDirectionColumn('1W')]: 1 },
  },
];
assert.deepEqual(
  applyScannerQuery(supertrendAgeRows, {
    ...defaults,
    assetGroups: ['stocks', 'spot'],
    fieldFilters: [weeklySupertrendFilter],
    sort: weeklySupertrendAgeSort,
  }).rows.map((row) => row.symbol),
  ['NVDA', 'AAPL', 'BTCUSDT'],
);
assert.deepEqual(
  applyScannerQuery(supertrendAgeRows, {
    ...defaults,
    assetGroups: ['stocks', 'spot'],
    fieldFilters: [weeklySupertrendFilter],
    sort: weeklySupertrendAgeSort,
    direction: 'asc',
  }).rows.map((row) => row.symbol),
  ['AAPL', 'NVDA', 'BTCUSDT'],
  'missing Supertrend ages stay last in either direction',
);

const filtered = applyScannerQuery(rows, combined);
assert.equal(filtered.total, 1);
assert.equal(filtered.rows[0]?.symbol, 'NVDA');

const dynamicFilters = parseScannerSearchParams(
  new URLSearchParams({
    assets: 'stocks,spot',
    filters: JSON.stringify([
      { field: 'price', operator: 'between', value: '175', valueTo: '220' },
      { field: 'market', operator: 'is', value: 'NASDAQ' },
    ]),
  }),
);
const dynamicallyFiltered = applyScannerQuery(rows, dynamicFilters);
assert.deepEqual(
  dynamicallyFiltered.rows.map((row) => row.symbol),
  ['NVDA', 'AAPL'],
);

const indicatorRows: ScannerRow[] = [
  {
    ...rows[0]!,
    technicals: {
      'SMA34|60': 205,
      'ATR|60': 10.5,
      'relative_volume_10d_calc|60': 2.4,
    },
  },
  {
    ...rows[2]!,
    technicals: {
      'SMA34|60': 170,
      'ATR|60': 3.6,
      'relative_volume_10d_calc|60': 0.7,
    },
  },
];
const parameterizedIndicatorFilters = parseScannerSearchParams(
  new URLSearchParams({
    filters: JSON.stringify([
      { field: 'sma', operator: 'gt', value: '200', length: '34', timeframe: '60' },
      {
        field: 'atrPercent',
        operator: 'gt',
        value: '4.5',
        length: '14',
        timeframe: '60',
      },
    ]),
  }),
);
assert.deepEqual(
  applyScannerQuery(indicatorRows, parameterizedIndicatorFilters).rows.map((row) => row.symbol),
  ['AAPL'],
);
const relativeVolumeFilters = parseScannerSearchParams(
  new URLSearchParams({
    filters: JSON.stringify([
      { field: 'relativeVolume', operator: 'gte', value: '2', timeframe: '60' },
    ]),
  }),
);
assert.deepEqual(
  applyScannerQuery(indicatorRows, relativeVolumeFilters).rows.map((row) => row.symbol),
  ['AAPL'],
);

const emaCrossRows: ScannerRow[] = [
  {
    ...rows[0]!,
    technicals: {
      EMA9: 101,
      EMA21: 100,
      'EMA9[1]': 99,
      'EMA21[1]': 100,
    },
  },
  {
    ...rows[2]!,
    technicals: {
      EMA9: 99,
      EMA21: 100,
      'EMA9[1]': 101,
      'EMA21[1]': 100,
    },
  },
];
assert.deepEqual(
  applyScannerQuery(emaCrossRows, {
    ...defaults,
    fieldFilters: [
      {
        field: 'emaCross',
        operator: 'is',
        value: 'up',
        length: '9',
        length2: '21',
        timeframe: '1D',
      },
    ],
  }).rows.map((row) => row.symbol),
  ['AAPL'],
);
assert.deepEqual(
  applyScannerQuery(emaCrossRows, {
    ...defaults,
    fieldFilters: [
      {
        field: 'emaCross',
        operator: 'is',
        value: 'down',
        length: '9',
        length2: '21',
        timeframe: '1D',
      },
    ],
  }).rows.map((row) => row.symbol),
  ['NVDA'],
);
const smaCrossRows: ScannerRow[] = [
  {
    ...rows[0]!,
    technicals: {
      SMA9: 101,
      SMA21: 100,
      'SMA9[1]': 99,
      'SMA21[1]': 100,
    },
  },
  {
    ...rows[2]!,
    technicals: {
      SMA9: 99,
      SMA21: 100,
      'SMA9[1]': 101,
      'SMA21[1]': 100,
    },
  },
];
assert.deepEqual(
  applyScannerQuery(smaCrossRows, {
    ...defaults,
    fieldFilters: [{ field: 'smaCross', operator: 'is', value: 'up' }],
  }).rows.map((row) => row.symbol),
  ['AAPL'],
);
assert.deepEqual(
  applyScannerQuery(smaCrossRows, {
    ...defaults,
    fieldFilters: [{ field: 'smaCross', operator: 'is', value: 'down' }],
  }).rows.map((row) => row.symbol),
  ['NVDA'],
);
const equalityCrossRow: ScannerRow = {
  ...rows[0]!,
  technicals: {
    EMA9: 101,
    EMA21: 100,
    'EMA9[1]': 100,
    'EMA21[1]': 100,
  },
};
assert.equal(
  applyScannerQuery([equalityCrossRow], {
    ...defaults,
    fieldFilters: [{ field: 'emaCross', operator: 'is', value: 'up' }],
  }).total,
  1,
);
const ongoingTrendRow: ScannerRow = {
  ...rows[0]!,
  technicals: {
    EMA9: 103,
    EMA21: 101,
    'EMA9[1]': 102,
    'EMA21[1]': 100,
  },
};
assert.equal(
  applyScannerQuery([ongoingTrendRow], {
    ...defaults,
    fieldFilters: [{ field: 'emaCross', operator: 'is', value: 'up' }],
  }).total,
  0,
);
assert.deepEqual(
  applyScannerQuery(indicatorRows, {
    ...defaults,
    fieldFilters: [{ field: 'relativeVolume', operator: 'gte', value: '1', timeframe: '1D' }],
  }).rows.map((row) => row.symbol),
  ['AAPL'],
);
assert.deepEqual(
  applyScannerQuery(indicatorRows, {
    ...defaults,
    fieldFilters: [{ field: 'relativeVolume10d', operator: 'gte', value: '1' }],
  }).rows.map((row) => row.symbol),
  ['AAPL'],
);

// --- Moving averages compared against another series (TradingView's SMA filter model) ---

assert.deepEqual([...SCANNER_INDICATOR_LENGTHS.hma], ['9', '20', '200']);
assert.deepEqual([...SCANNER_INDICATOR_LENGTHS.vwma], []);
assert.deepEqual([...SCANNER_INDICATOR_LENGTHS.vwap], []);
assert.equal(scannerIndicatorColumn('hma', '20', '60'), 'HullMA20|60');
assert.equal(scannerIndicatorColumn('vwma', undefined, '1W'), 'VWMA|1W');
assert.equal(scannerIndicatorColumn('vwap', undefined, '1D'), 'VWAP');

const goldenCross = {
  field: 'sma',
  operator: 'crossesUp',
  value: '',
  length: '50',
  target: 'sma',
  targetLength: '200',
  timeframe: '1D',
} as const;
assert.equal(isScannerFieldFilter(goldenCross), true);
assert.equal(isScannerFieldFilterActive(goldenCross), true);
// A cross needs both sides on both bars; a plain number target cannot express one.
assert.equal(
  isScannerFieldFilter({ field: 'sma', operator: 'crossesUp', value: '100', length: '50' }),
  false,
);
// Only moving averages carry a target, and only on a length their provider serves.
assert.equal(
  isScannerFieldFilter({ field: 'rsi', operator: 'gt', value: '50', target: 'price' }),
  false,
);
assert.equal(
  isScannerFieldFilter({ ...goldenCross, targetLength: '33' }),
  false,
);
assert.equal(
  isScannerFieldFilter({ field: 'sma', operator: 'between', value: '1', valueTo: '2', target: 'price' }),
  false,
);
// SMA50 and SMA200 already ride along in the base stock scan, so only the previous-bar
// columns have to be requested on top.
assert.deepEqual(collectScannerIndicatorColumns([goldenCross]).sort(), [
  'SMA200[1]',
  'SMA50[1]',
]);
assert.deepEqual(
  collectScannerIndicatorColumns([
    { ...goldenCross, length: '34', targetLength: '89' },
  ]).sort(),
  ['SMA34', 'SMA34[1]', 'SMA89', 'SMA89[1]'],
);
// Price targets on the default timeframe read straight off the row, so only the previous
// bar needs a column of its own.
assert.deepEqual(
  collectScannerIndicatorColumns([
    { field: 'sma', operator: 'crossesDown', value: '', length: '20', target: 'price' },
  ]).sort(),
  ['SMA20[1]', 'close[1]'],
);
assert.deepEqual(
  collectScannerIndicatorColumns([
    { field: 'ema', operator: 'gt', value: '', length: '20', target: 'bollingerBands', targetLine: 'upper', timeframe: '60' },
  ]).sort(),
  ['BB.upper|60', 'EMA20|60'],
);

const crossRows: ScannerRow[] = [
  {
    ...rows[0]!,
    technicals: { SMA50: 101, SMA200: 100, 'SMA50[1]': 99, 'SMA200[1]': 100 },
  },
  {
    ...rows[2]!,
    technicals: { SMA50: 99, SMA200: 100, 'SMA50[1]': 101, 'SMA200[1]': 100 },
  },
];
assert.deepEqual(
  applyScannerQuery(crossRows, { ...defaults, fieldFilters: [goldenCross] }).rows.map(
    (row) => row.symbol,
  ),
  ['AAPL'],
);
assert.deepEqual(
  applyScannerQuery(crossRows, {
    ...defaults,
    fieldFilters: [{ ...goldenCross, operator: 'crossesDown' }],
  }).rows.map((row) => row.symbol),
  ['NVDA'],
);
// "Crosses" is direction-agnostic, so both rows qualify.
assert.equal(
  applyScannerQuery(crossRows, {
    ...defaults,
    fieldFilters: [{ ...goldenCross, operator: 'crosses' }],
  }).total,
  2,
);
// Above/below against another average, no crossing required.
assert.deepEqual(
  applyScannerQuery(crossRows, {
    ...defaults,
    fieldFilters: [{ ...goldenCross, operator: 'gt' }],
  }).rows.map((row) => row.symbol),
  ['AAPL'],
);

// --- Oscillators: RSI, MACD and ATR % speak TradingView's full condition vocabulary. ---

// MACD's two plots, and the signal line the snapshot always stored but nothing could reach.
assert.equal(scannerIndicatorColumn('macd', undefined, '1D'), 'MACD.macd');
assert.equal(scannerIndicatorColumn('macd', undefined, '1D', 0, 'level'), 'MACD.macd');
assert.equal(scannerIndicatorColumn('macd', undefined, '1D', 0, 'signal'), 'MACD.signal');
assert.equal(scannerIndicatorColumn('macd', undefined, '1W', 1, 'signal'), 'MACD.signal[1]|1W');

// A field only offers its own targets. RSI against another band is not a condition the panel
// can produce, so a hand-written query must not reach it either.
assert.deepEqual(scannerFilterTargetsFor('rsi'), ['value', 'rsi']);
assert.deepEqual(scannerFilterTargetsFor('macd'), ['value', 'macd']);
assert.deepEqual(scannerFilterTargetsFor('atrPercent'), ['value', 'atrPercent']);
assert.ok(scannerFilterTargetsFor('sma').includes('bollingerBands'));
assert.equal(
  isScannerFieldFilter({
    field: 'rsi',
    operator: 'gt',
    value: '',
    target: 'sma',
    targetLength: '200',
  }),
  false,
);
assert.equal(
  isScannerFieldFilter({
    field: 'rsi',
    operator: 'gt',
    value: '',
    target: 'rsi',
    targetLength: '21',
    targetTimeframe: '1W',
  }),
  true,
);
// A target interval has to be one the scanner serves, and only an indicator target has one.
assert.equal(
  isScannerFieldFilter({
    field: 'rsi',
    operator: 'gt',
    value: '',
    target: 'rsi',
    targetTimeframe: '3D',
  }),
  false,
);
assert.equal(
  isScannerFieldFilter({ field: 'rsi', operator: 'gt', value: '50', targetTimeframe: '1W' }),
  false,
);

// ATR % is the short list: no crossover, no percentage band, but Outside is its own.
assert.deepEqual(scannerFilterOperatorsFor('atrPercent'), SCANNER_ATR_PERCENT_OPERATORS);
assert.deepEqual(
  [...SCANNER_ATR_PERCENT_OPERATORS],
  ['gt', 'lt', 'between', 'outside', 'eq'],
);
assert.equal(
  isScannerFieldFilter({ field: 'atrPercent', operator: 'outside', value: '1', valueTo: '5' }),
  true,
);
assert.equal(
  isScannerFieldFilter({ field: 'atrPercent', operator: 'crossesUp', value: '5' }),
  false,
);
assert.equal(isScannerFieldFilter({ field: 'atrPercent', operator: 'gte', value: '5' }), false);
// RSI and MACD keep the full twelve.
assert.equal(scannerFilterOperatorsFor('rsi').length, 12);
assert.equal(scannerFilterOperatorsFor('macd').length, 12);

// RSI 14 closes at 61.2 on NVDA and 48 on AAPL, and both were above 30 on the bar before, so
// only NVDA's 28 -> 48 is a cross up through 30.
const oscillatorRows: ScannerRow[] = [
  { ...rows[0]!, technicals: { RSI: 48, 'RSI[1]': 28, 'RSI|1W': 55 } },
  { ...rows[2]!, technicals: { RSI: 61.2, 'RSI[1]': 44, 'RSI|1W': 70 } },
];
const rsiCrossesUp30 = {
  field: 'rsi',
  operator: 'crossesUp',
  value: '30',
  length: '14',
  timeframe: '1D',
} as const;
assert.equal(isScannerFieldFilter(rsiCrossesUp30), true);
// The current bar's RSI already rides every row, so only the previous bar is fetched.
assert.deepEqual(collectScannerIndicatorColumns([rsiCrossesUp30]), ['RSI[1]']);
assert.deepEqual(
  applyScannerQuery(oscillatorRows, { ...defaults, fieldFilters: [rsiCrossesUp30] }).rows.map(
    (row) => row.symbol,
  ),
  ['AAPL'],
);
assert.deepEqual(
  applyScannerQuery(oscillatorRows, {
    ...defaults,
    fieldFilters: [{ ...rsiCrossesUp30, operator: 'crossesDown', value: '50' }],
  }).rows.map((row) => row.symbol),
  [],
);

// Daily RSI against the same symbol's weekly RSI, one chip, two intervals.
const rsiAgainstWeekly = {
  field: 'rsi',
  operator: 'gt',
  value: '',
  length: '14',
  timeframe: '1D',
  target: 'rsi',
  targetLength: '14',
  targetTimeframe: '1W',
} as const;
assert.deepEqual(collectScannerIndicatorColumns([rsiAgainstWeekly]), ['RSI|1W']);
assert.deepEqual(
  applyScannerQuery(oscillatorRows, { ...defaults, fieldFilters: [rsiAgainstWeekly] }).rows.map(
    (row) => row.symbol,
  ),
  [],
);
assert.deepEqual(
  applyScannerQuery(oscillatorRows, {
    ...defaults,
    fieldFilters: [{ ...rsiAgainstWeekly, operator: 'lt' }],
  }).rows.map((row) => row.symbol),
  // Default order is by traded value, so NVDA leads.
  ['NVDA', 'AAPL'],
);

// MACD level crossing its own signal line — the bullish crossover preset.
const macdRows: ScannerRow[] = [
  {
    ...rows[0]!,
    technicals: {
      'MACD.macd': 1.2,
      'MACD.signal': 0.9,
      'MACD.macd[1]': 0.4,
      'MACD.signal[1]': 0.6,
    },
  },
  {
    ...rows[2]!,
    technicals: {
      'MACD.macd': -0.5,
      'MACD.signal': 0.2,
      'MACD.macd[1]': 0.3,
      'MACD.signal[1]': 0.1,
    },
  },
];
const macdCrossesUpSignal = {
  field: 'macd',
  operator: 'crossesUp',
  value: '',
  line: 'level',
  timeframe: '1D',
  target: 'macd',
  targetLine: 'signal',
} as const;
assert.equal(isScannerFieldFilter(macdCrossesUpSignal), true);
assert.deepEqual(
  collectScannerIndicatorColumns([macdCrossesUpSignal]).sort(),
  ['MACD.macd[1]', 'MACD.signal', 'MACD.signal[1]'],
);
assert.deepEqual(
  applyScannerQuery(macdRows, { ...defaults, fieldFilters: [macdCrossesUpSignal] }).rows.map(
    (row) => row.symbol,
  ),
  ['AAPL'],
);
assert.deepEqual(
  applyScannerQuery(macdRows, {
    ...defaults,
    fieldFilters: [{ ...macdCrossesUpSignal, operator: 'crossesDown' }],
  }).rows.map((row) => row.symbol),
  ['NVDA'],
);
// The zero-line crossover reads the level against a typed constant, no second series.
assert.deepEqual(
  applyScannerQuery(macdRows, {
    ...defaults,
    fieldFilters: [
      { field: 'macd', operator: 'crossesDown', value: '0', line: 'level', timeframe: '1D' },
    ],
  }).rows.map((row) => row.symbol),
  ['NVDA'],
);
// Reading the signal plot directly, rather than comparing against it.
assert.deepEqual(
  applyScannerQuery(macdRows, {
    ...defaults,
    fieldFilters: [
      { field: 'macd', operator: 'lt', value: '0.5', line: 'signal', timeframe: '1D' },
    ],
  }).rows.map((row) => row.symbol),
  ['NVDA'],
);

// ATR % derives from the shared absolute ATR column on both sides of a comparison. AAPL at 210
// with ATR 6.3 is 3%, and its weekly ATR 10.5 is 5%; NVDA at 180 with ATR 9 is 5% against a
// weekly 5.4 -> 3%.
const atrRows: ScannerRow[] = [
  { ...rows[0]!, technicals: { ATR: 6.3, 'ATR|1W': 10.5 } },
  { ...rows[2]!, technicals: { ATR: 9, 'ATR|1W': 5.4 } },
];
assert.deepEqual(
  applyScannerQuery(atrRows, {
    ...defaults,
    fieldFilters: [{ field: 'atrPercent', operator: 'gt', value: '4', length: '14', timeframe: '1D' }],
  }).rows.map((row) => row.symbol),
  ['NVDA'],
);
const atrAgainstWeekly = {
  field: 'atrPercent',
  operator: 'gt',
  value: '',
  length: '14',
  timeframe: '1D',
  target: 'atrPercent',
  targetLength: '14',
  targetTimeframe: '1W',
} as const;
assert.equal(isScannerFieldFilter(atrAgainstWeekly), true);
assert.deepEqual(collectScannerIndicatorColumns([atrAgainstWeekly]), ['ATR|1W']);
assert.deepEqual(
  applyScannerQuery(atrRows, { ...defaults, fieldFilters: [atrAgainstWeekly] }).rows.map(
    (row) => row.symbol,
  ),
  ['NVDA'],
);

// Two chips on the same field differing only by the target's interval stay separate conditions.
assert.notEqual(
  scannerFilterIdentity(rsiAgainstWeekly),
  scannerFilterIdentity({ ...rsiAgainstWeekly, targetTimeframe: '1M' }),
);

// AAPL closes at 210 with SMA 20 at 189 — 10% below price; NVDA closes at 180 with its
// SMA 20 at 178.2, only 1% below.
const percentRows: ScannerRow[] = [
  { ...rows[0]!, technicals: { SMA20: 189 } },
  { ...rows[2]!, technicals: { SMA20: 178.2 } },
];
const belowPriceBand = {
  field: 'sma',
  operator: 'belowPercent',
  value: '5',
  length: '20',
  target: 'price',
  timeframe: '1D',
} as const;
assert.deepEqual(
  applyScannerQuery(percentRows, { ...defaults, fieldFilters: [belowPriceBand] }).rows.map(
    (row) => row.symbol,
  ),
  ['AAPL'],
);
assert.deepEqual(
  applyScannerQuery(percentRows, {
    ...defaults,
    fieldFilters: [{ ...belowPriceBand, value: '0', valueTo: '3' }],
  }).rows.map((row) => row.symbol),
  ['NVDA'],
);
// A percentage band still needs its lower bound to be a number.
assert.equal(isScannerFieldFilterActive({ ...belowPriceBand, value: '' }), false);
// The bounds are typed rather than picked off a list, so any number has to work — including
// fractions and bands that no preset ever offered.
assert.deepEqual(
  applyScannerQuery(percentRows, {
    ...defaults,
    fieldFilters: [{ ...belowPriceBand, value: '0.5', valueTo: '1.5' }],
  }).rows.map((row) => row.symbol),
  ['NVDA'],
);
assert.deepEqual(
  applyScannerQuery(percentRows, {
    ...defaults,
    fieldFilters: [{ ...belowPriceBand, value: '8', valueTo: '12' }],
  }).rows.map((row) => row.symbol),
  ['AAPL'],
);
// An empty upper bound keeps the band open-ended, the way the preset list's "or more" did.
assert.equal(
  applyScannerQuery(percentRows, {
    ...defaults,
    fieldFilters: [{ ...belowPriceBand, value: '0.5', valueTo: '' }],
  }).total,
  2,
);
// Above % measures the other side: neither average sits above its price.
assert.equal(
  applyScannerQuery(percentRows, {
    ...defaults,
    fieldFilters: [{ ...belowPriceBand, operator: 'abovePercent', value: '0' }],
  }).total,
  0,
);
// A typed band costs no extra columns beyond the average itself.
assert.deepEqual(collectScannerIndicatorColumns([belowPriceBand]), []);

// --- Overlay indicators compared against price and one another --------------------------

// Bollinger's 20-period columns are TradingView's bare names, while its 50-period variant
// inserts `_50` before history and timeframe suffixes. The selected source plot is independent
// of the period, timeframe, and historical bar.
assert.equal(scannerIndicatorColumn('bollingerBands', '20', '1D', 0, 'upper'), 'BB.upper');
assert.equal(scannerIndicatorColumn('bollingerBands', '20', '1W', 0, 'basis'), 'BB.basis|1W');
assert.equal(scannerIndicatorColumn('bollingerBands', '50', '60', 1, 'lower'), 'BB.lower_50[1]|60');
assert.equal(scannerIndicatorColumn('bollingerBands', undefined, '1D'), 'BB.upper');

// The remaining overlays use TradingView's fixed provider columns, including their exact
// capitalization. They still accept the scanner's timeframe and history suffixes.
assert.equal(
  scannerIndicatorColumn('donchianChannels', undefined, '60', 0, 'middle'),
  'DonchCh20.Middle|60',
);
assert.equal(
  scannerIndicatorColumn('donchianChannels', undefined, '1W', 1, 'lower'),
  'DonchCh20.Lower[1]|1W',
);
assert.equal(
  scannerIndicatorColumn('keltnerChannels', undefined, '120', 0, 'basis'),
  'KltChnl.basis|120',
);
assert.equal(
  scannerIndicatorColumn('ichimokuCloud', undefined, '1D', 0, 'conversion'),
  'Ichimoku.CLine',
);
assert.equal(scannerIndicatorColumn('ichimokuCloud', undefined, '1D', 0, 'base'), 'Ichimoku.BLine');
assert.equal(
  scannerIndicatorColumn('ichimokuCloud', undefined, '240', 0, 'lead1'),
  'Ichimoku.Lead1|240',
);
assert.equal(
  scannerIndicatorColumn('ichimokuCloud', undefined, '1W', 1, 'lead2'),
  'Ichimoku.Lead2[1]|1W',
);
assert.equal(scannerIndicatorColumn('psar', undefined, '1D'), 'P.SAR');
assert.equal(scannerIndicatorColumn('psar', undefined, '60', 1), 'P.SAR[1]|60');

// Only Bollinger exposes a selectable length, and every multi-line source validates its own
// plot. Single-line P.SAR does not accept a stray source plot.
assert.equal(
  isScannerFieldFilter({
    field: 'bollingerBands',
    operator: 'gt',
    value: '100',
    length: '50',
    line: 'lower',
  }),
  true,
);
assert.equal(
  isScannerFieldFilter({
    field: 'bollingerBands',
    operator: 'gt',
    value: '100',
    length: '21',
    line: 'upper',
  }),
  false,
);
assert.equal(
  isScannerFieldFilter({
    field: 'bollingerBands',
    operator: 'gt',
    value: '100',
    length: '20',
    line: 'middle',
  }),
  false,
);
assert.equal(
  isScannerFieldFilter({
    field: 'donchianChannels',
    operator: 'gt',
    value: '100',
    length: '20',
    line: 'upper',
  }),
  false,
);
assert.equal(
  isScannerFieldFilter({ field: 'psar', operator: 'gt', value: '100', line: 'value' }),
  false,
);

const lowerBandVsUpperBand = {
  field: 'bollingerBands',
  operator: 'lt',
  value: '',
  length: '20',
  line: 'lower',
  target: 'bollingerBands',
  targetLength: '50',
  targetLine: 'upper',
  timeframe: '60',
} as const;
assert.equal(isScannerFieldFilter(lowerBandVsUpperBand), true);
// `line` selects the source and `targetLine` selects the target; neither leaks into the other.
assert.deepEqual(collectScannerIndicatorColumns([lowerBandVsUpperBand]), [
  'BB.lower|60',
  'BB.upper_50|60',
]);
// Both bars of the source come first, then both bars of the target.
assert.deepEqual(
  collectScannerIndicatorColumns([{ ...lowerBandVsUpperBand, operator: 'crossesUp' }]),
  ['BB.lower|60', 'BB.lower[1]|60', 'BB.upper_50|60', 'BB.upper_50[1]|60'],
);

assert.deepEqual(
  collectScannerIndicatorColumns([
    {
      field: 'bollingerBands',
      operator: 'gt',
      value: '0',
      length: '50',
      line: 'basis',
      timeframe: '1W',
    },
    {
      field: 'donchianChannels',
      operator: 'gt',
      value: '0',
      line: 'lower',
      timeframe: '60',
    },
    {
      field: 'keltnerChannels',
      operator: 'gt',
      value: '0',
      line: 'basis',
      timeframe: '120',
    },
    {
      field: 'ichimokuCloud',
      operator: 'gt',
      value: '0',
      line: 'lead2',
      timeframe: '1D',
    },
    { field: 'psar', operator: 'gt', value: '0', timeframe: '1W' },
  ]),
  ['BB.basis_50|1W', 'DonchCh20.Lower|60', 'KltChnl.basis|120', 'Ichimoku.Lead2', 'P.SAR|1W'],
);

const overlayRows: ScannerRow[] = [
  {
    ...rows[0]!,
    technicals: {
      'BB.lower|60': 190,
      'BB.upper_50|60': 205,
      'BB.lower[1]|60': 210,
      'BB.upper_50[1]|60': 205,
      'DonchCh20.Middle': 205,
      'KltChnl.lower': 198,
      'Ichimoku.Lead2': 202,
      'P.SAR': 203,
    },
  },
  {
    ...rows[2]!,
    technicals: {
      'BB.lower|60': 215,
      'BB.upper_50|60': 205,
      'BB.lower[1]|60': 200,
      'BB.upper_50[1]|60': 205,
      'DonchCh20.Middle': 195,
      'KltChnl.lower': 190,
      'Ichimoku.Lead2': 207,
      'P.SAR': 212,
    },
  },
];

// Current-bar comparisons and both cross directions read the separately selected plots.
assert.deepEqual(
  applyScannerQuery(overlayRows, {
    ...defaults,
    fieldFilters: [lowerBandVsUpperBand],
  }).rows.map((row) => row.symbol),
  ['AAPL'],
);
assert.deepEqual(
  applyScannerQuery(overlayRows, {
    ...defaults,
    fieldFilters: [{ ...lowerBandVsUpperBand, operator: 'crossesDown' }],
  }).rows.map((row) => row.symbol),
  ['AAPL'],
);
assert.deepEqual(
  applyScannerQuery(overlayRows, {
    ...defaults,
    fieldFilters: [{ ...lowerBandVsUpperBand, operator: 'crossesUp' }],
  }).rows.map((row) => row.symbol),
  ['NVDA'],
);

// Fixed-column overlays resolve from the technicals map just like parameterized indicators.
for (const filter of [
  { field: 'donchianChannels', operator: 'gt', value: '200', line: 'middle' },
  { field: 'keltnerChannels', operator: 'gt', value: '195', line: 'lower' },
  { field: 'ichimokuCloud', operator: 'lt', value: '205', line: 'lead2' },
  { field: 'psar', operator: 'lt', value: '210' },
] as const) {
  assert.deepEqual(
    applyScannerQuery(overlayRows, { ...defaults, fieldFilters: [filter] }).rows.map(
      (row) => row.symbol,
    ),
    ['AAPL'],
  );
}

// Source plot, source length, and target plot are all part of identity, while a changed
// threshold/operator on the same two series is still a duplicate chip.
assert.notEqual(
  scannerFilterIdentity(lowerBandVsUpperBand),
  scannerFilterIdentity({ ...lowerBandVsUpperBand, line: 'upper' }),
);
assert.notEqual(
  scannerFilterIdentity(lowerBandVsUpperBand),
  scannerFilterIdentity({ ...lowerBandVsUpperBand, length: '50' }),
);
assert.notEqual(
  scannerFilterIdentity(lowerBandVsUpperBand),
  scannerFilterIdentity({ ...lowerBandVsUpperBand, targetLine: 'lower' }),
);
assert.equal(
  scannerFilterIdentity({ ...lowerBandVsUpperBand, line: 'upper' }),
  scannerFilterIdentity({ ...lowerBandVsUpperBand, line: undefined }),
);
assert.deepEqual(
  normalizeScannerFieldFilters([
    lowerBandVsUpperBand,
    { ...lowerBandVsUpperBand, operator: 'gt', value: '1' },
    { ...lowerBandVsUpperBand, line: 'upper' },
  ]),
  [lowerBandVsUpperBand, { ...lowerBandVsUpperBand, line: 'upper' }],
);

// The browser's JSON URL state preserves source and target plots independently.
assert.deepEqual(
  parseScannerSearchParams(new URLSearchParams({ filters: JSON.stringify([lowerBandVsUpperBand]) }))
    .fieldFilters,
  [lowerBandVsUpperBand],
);

// --- Slope: the average against its own past -------------------------------------------
// TradingView serves an average at the current bar and at [1]/[2] only, so both ends of a
// slope are rebuilt from daily closes and carried under synthetic `@bars` keys. Apple's
// SMA 150 is 3 points higher than ten bars ago (+1.5%); NVIDIA's is 4 lower (-2%).
const slopeRows: ScannerRow[] = [
  { ...rows[0]!, technicals: { SMA20: 189, 'SMA150@0': 203, 'SMA150@10': 200 } },
  { ...rows[2]!, technicals: { SMA20: 178.2, 'SMA150@0': 196, 'SMA150@10': 200 } },
];
const risingSma150 = {
  field: 'sma',
  operator: 'gte',
  value: '',
  length: '150',
  timeframe: '1D',
  slopeOperator: 'gt',
  slopeLookback: '10',
} as const;
assert.equal(scannerSlopeColumn('sma', '150', 10), 'SMA150@10');
assert.equal(scannerSlopeColumn('ema', undefined, 0), 'EMA20@0');
assert.equal(isScannerSlopeFilterActive(risingSma150), true);
// A slope needs no other condition to carry the chip.
assert.deepEqual(
  applyScannerQuery(slopeRows, { ...defaults, fieldFilters: [risingSma150] }).rows.map(
    (row) => row.symbol,
  ),
  ['AAPL'],
);
assert.deepEqual(
  applyScannerQuery(slopeRows, {
    ...defaults,
    fieldFilters: [{ ...risingSma150, slopeOperator: 'lt' }],
  }).rows.map((row) => row.symbol),
  ['NVDA'],
);
// The percentage conditions measure the move against the older value: +1.5% and -2%.
assert.deepEqual(
  applyScannerQuery(slopeRows, {
    ...defaults,
    fieldFilters: [
      { ...risingSma150, slopeOperator: 'abovePercent', slopeValue: '1', slopeValueTo: '2' },
    ],
  }).rows.map((row) => row.symbol),
  ['AAPL'],
);
assert.equal(
  applyScannerQuery(slopeRows, {
    ...defaults,
    fieldFilters: [
      { ...risingSma150, slopeOperator: 'abovePercent', slopeValue: '2', slopeValueTo: '5' },
    ],
  }).total,
  0,
);
// An empty upper bound leaves the band open-ended, as everywhere else in the scanner.
assert.deepEqual(
  applyScannerQuery(slopeRows, {
    ...defaults,
    fieldFilters: [{ ...risingSma150, slopeOperator: 'belowPercent', slopeValue: '1.5' }],
  }).rows.map((row) => row.symbol),
  ['NVDA'],
);
// A row whose history never arrived cannot pass a slope condition.
assert.equal(
  applyScannerQuery([{ ...rows[0]!, technicals: { 'SMA150@0': 203 } }], {
    ...defaults,
    fieldFilters: [risingSma150],
  }).total,
  0,
);

// The user's own scan: SMA 150 sitting 5-10% under price and higher than ten bars ago.
// Apple qualifies on both halves; NVIDIA's SMA 150 is falling, so the band alone is not
// enough. Both conditions live on one chip.
const slopedBand = {
  ...belowPriceBand,
  length: '150',
  value: '5',
  valueTo: '10',
  slopeOperator: 'gt',
  slopeLookback: '10',
} as const;
const bandRows: ScannerRow[] = [
  { ...slopeRows[0]!, technicals: { ...slopeRows[0]!.technicals, SMA150: 196 } },
  { ...slopeRows[1]!, technicals: { ...slopeRows[1]!.technicals, SMA150: 168 } },
];
assert.deepEqual(
  applyScannerQuery(bandRows, { ...defaults, fieldFilters: [slopedBand] }).rows.map(
    (row) => row.symbol,
  ),
  ['AAPL'],
);
// Without the slope both rows clear the 5-10% band, so the slope is what narrows it.
assert.equal(
  applyScannerQuery(bandRows, { ...defaults, fieldFilters: stripScannerSlopes([slopedBand]) })
    .total,
  2,
);
assert.deepEqual(stripScannerSlopes([slopedBand])[0], {
  field: 'sma',
  operator: 'belowPercent',
  value: '5',
  valueTo: '10',
  length: '150',
  target: 'price',
  timeframe: '1D',
});

// One request per length and lookback, however many chips ask for it.
assert.deepEqual(collectScannerSlopeRequests([slopedBand, risingSma150]), [
  { field: 'sma', length: '150', lookback: 10 },
]);
assert.deepEqual(
  collectScannerSlopeRequests([
    slopedBand,
    { ...risingSma150, field: 'ema', slopeLookback: '20' },
  ]),
  [
    { field: 'sma', length: '150', lookback: 10 },
    { field: 'ema', length: '150', lookback: 20 },
  ],
);
// A slope costs no TradingView column: its two ends are ours. The band still needs the
// average itself, and a chip that is nothing but a slope needs nothing at all.
assert.deepEqual(collectScannerIndicatorColumns([slopedBand]), ['SMA150']);
assert.deepEqual(
  collectScannerIndicatorColumns([slopedBand]),
  collectScannerIndicatorColumns(stripScannerSlopes([slopedBand])),
);
assert.deepEqual(collectScannerIndicatorColumns([risingSma150]), []);
// Two chips can screen the same average, one of them on its slope, without colliding.
assert.notEqual(scannerFilterIdentity(slopedBand), scannerFilterIdentity(stripScannerSlopes([slopedBand])[0]!));
assert.equal(normalizeScannerFieldFilters([slopedBand, risingSma150]).length, 2);

// Validation: the slope belongs to the two locally rebuilt averages, on the daily
// timeframe, with a whole-bar lookback inside the cap.
assert.equal(isScannerFieldFilter(risingSma150), true);
assert.equal(isScannerFieldFilter({ ...risingSma150, field: 'hma', length: '9' }), false);
assert.equal(isScannerFieldFilter({ ...risingSma150, field: 'rsi', length: '14' }), false);
assert.equal(isScannerFieldFilter({ ...risingSma150, timeframe: '60' }), false);
assert.equal(isScannerFieldFilter({ ...risingSma150, slopeOperator: 'crossesUp' }), false);
assert.equal(isScannerFieldFilter({ ...risingSma150, slopeLookback: '0' }), false);
assert.equal(isScannerFieldFilter({ ...risingSma150, slopeLookback: '2.5' }), false);
assert.equal(isScannerFieldFilter({ ...risingSma150, slopeLookback: '' }), false);
assert.equal(
  isScannerFieldFilter({ ...risingSma150, slopeLookback: String(SCANNER_MAX_SLOPE_LOOKBACK) }),
  true,
);
assert.equal(
  isScannerFieldFilter({
    ...risingSma150,
    slopeLookback: String(SCANNER_MAX_SLOPE_LOOKBACK + 1),
  }),
  false,
);
// A lookback with no condition, or a condition with no lookback, is not half a filter.
assert.equal(isScannerFieldFilter({ ...risingSma150, slopeOperator: undefined }), false);
assert.equal(isScannerFieldFilter({ ...risingSma150, slopeLookback: undefined }), false);
// Only the percentage conditions carry bounds, and they need the lower one.
assert.equal(isScannerFieldFilter({ ...risingSma150, slopeValue: '5' }), false);
assert.equal(
  isScannerFieldFilter({ ...risingSma150, slopeOperator: 'abovePercent', slopeValue: '' }),
  false,
);
assert.equal(
  isScannerFieldFilter({ ...risingSma150, slopeOperator: 'abovePercent', slopeValue: '2.5' }),
  true,
);
assert.equal(
  isScannerFieldFilter({
    ...risingSma150,
    slopeOperator: 'belowPercent',
    slopeValue: '2',
    slopeValueTo: 'lots',
  }),
  false,
);
// A slope filter is an indicator filter, so it still asks for the stock-only data path.
assert.equal(hasActiveScannerIndicatorFilters([risingSma150]), true);
// It also survives the URL round trip the browser uses.
assert.deepEqual(
  parseScannerSearchParams(
    new URLSearchParams({ filters: JSON.stringify([slopedBand]) }),
  ).fieldFilters,
  [slopedBand],
);

// --- S/R Breaks levels: how far price is from the break point ---------------------------
// TradingView serves no pivot column, so both levels are rebuilt locally from daily bars and
// carried under synthetic `@left:right` keys. Apple at 210 has resistance at 220.5 (+5%) and
// support at 199.5 (-5%); NVIDIA at 180 has already broken its 178.2 resistance (-1%) and
// sits 10% above a 162 support.
const levelRows: ScannerRow[] = [
  {
    ...rows[0]!,
    technicals: { 'SRR@15:15': 220.5, 'SRS@15:15': 199.5, 'SRR@5:5': 212.1 },
  },
  { ...rows[2]!, technicals: { 'SRR@15:15': 178.2, 'SRS@15:15': 162 } },
];
assert.equal(scannerLevelColumn('srResistanceDistance', 15, 15), 'SRR@15:15');
assert.equal(scannerLevelColumn('srSupportDistance', '3', '8'), 'SRS@3:8');
// Left at the defaults, a chip still names the geometry the indicator ships with.
assert.equal(scannerLevelColumn('srSupportDistance'), 'SRS@15:15');
// The timeframe rides in the same suffix an indicator column uses, and the daily default
// stays bare, so a weekly level can never be read out of the daily series.
assert.equal(scannerLevelColumn('srResistanceDistance', 15, 15, '1W'), 'SRR@15:15|1W');
assert.equal(scannerLevelColumn('srResistanceDistance', 15, 15, '60'), 'SRR@15:15|60');
assert.equal(scannerLevelColumn('srResistanceDistance', 15, 15, '1D'), 'SRR@15:15');

const nearResistance = {
  field: 'srResistanceDistance',
  operator: 'between',
  value: '0',
  valueTo: '2',
} as const;
assert.equal(isScannerLevelFilterActive(nearResistance), true);

/** The distance is a full-precision ratio, so it is compared to the percent it means. */
const assertDistance = (actual: number | undefined, expected: number, what: string) =>
  assert.ok(
    actual !== undefined && Math.abs(actual - expected) < 1e-9,
    `${what}: expected ${expected}, got ${actual}`,
  );

// The signed distance itself: positive while the break is ahead, negative once through it.
assertDistance(resolveScannerLevelValue(levelRows[0]!, nearResistance), 5, 'AAPL to resistance');
assertDistance(resolveScannerLevelValue(levelRows[1]!, nearResistance), -1, 'NVDA past resistance');
assertDistance(
  resolveScannerLevelValue(levelRows[0]!, { ...nearResistance, field: 'srSupportDistance' }),
  5,
  'AAPL to support',
);
assertDistance(
  resolveScannerLevelValue(levelRows[1]!, { ...nearResistance, field: 'srSupportDistance' }),
  10,
  'NVDA to support',
);
// The pivot bars pick the level, so the same row reads differently under a tighter geometry.
assertDistance(
  resolveScannerLevelValue(levelRows[0]!, { ...nearResistance, length: '5', length2: '5' }),
  1,
  'AAPL to its 5/5 resistance',
);
// A geometry nobody resolved, and a row with no history at all, both read as no value.
assert.equal(
  resolveScannerLevelValue(levelRows[1]!, { ...nearResistance, length: '5', length2: '5' }),
  undefined,
);
assert.equal(resolveScannerLevelValue(rows[0]!, nearResistance), undefined);

const sortableResistance = { ...nearResistance, value: '-10', valueTo: '10' } as const;
const resistanceSort = scannerLevelSort(sortableResistance);
assert.equal(resistanceSort, 'level:srResistanceDistance:15:15:1D');
assert.equal(scannerSortLevelFilter(resistanceSort, [sortableResistance]), sortableResistance);
assert.equal(
  scannerSortLevelFilter(resistanceSort, [
    { ...sortableResistance, length: '5', length2: '5' },
  ]),
  undefined,
  'a level sort only reconnects to the exact geometry and timeframe',
);
assert.equal(
  parseScannerSearchParams(
    new URLSearchParams({
      filters: JSON.stringify([sortableResistance]),
      sort: resistanceSort,
    }),
  ).sort,
  resistanceSort,
);
assert.equal(
  parseScannerSearchParams(new URLSearchParams({ sort: resistanceSort })).sort,
  'quoteVolume',
);
assert.equal(
  isScannerFilterState({
    ...defaults,
    fieldFilters: [sortableResistance],
    sort: resistanceSort,
  }),
  true,
);
assert.equal(isScannerFilterState({ ...defaults, sort: resistanceSort }), false);
assert.deepEqual(
  applyScannerQuery(levelRows, {
    ...defaults,
    fieldFilters: [sortableResistance],
    sort: resistanceSort,
  }).rows.map((row) => row.symbol),
  ['AAPL', 'NVDA'],
);
assert.deepEqual(
  applyScannerQuery(levelRows, {
    ...defaults,
    fieldFilters: [sortableResistance],
    sort: resistanceSort,
    direction: 'asc',
  }).rows.map((row) => row.symbol),
  ['NVDA', 'AAPL'],
);

// "Within 2% of breaking out" catches the tight geometry, not the wide one.
assert.deepEqual(
  applyScannerQuery(levelRows, {
    ...defaults,
    fieldFilters: [{ ...nearResistance, length: '5', length2: '5' }],
  }).rows.map((row) => row.symbol),
  ['AAPL'],
);
// A row whose level never arrived cannot pass a level condition.
assert.equal(
  applyScannerQuery(rows, { ...defaults, fieldFilters: [nearResistance] }).total,
  0,
);
// Negative bounds are how "just broke out" is asked for, and they exclude the ones that have not.
assert.deepEqual(
  applyScannerQuery(levelRows, {
    ...defaults,
    fieldFilters: [{ ...nearResistance, value: '-2', valueTo: '0' }],
  }).rows.map((row) => row.symbol),
  ['NVDA'],
);
// Plain comparisons work the same way: everything closer than 6% to its support.
assert.deepEqual(
  applyScannerQuery(levelRows, {
    ...defaults,
    fieldFilters: [{ field: 'srSupportDistance', operator: 'lt', value: '6' }],
  }).rows.map((row) => row.symbol),
  ['AAPL'],
);

// The candidate pass runs before any level exists, so a level filter drops out of it whole
// while a slope only loses its extra condition.
assert.deepEqual(stripScannerLocalFilters([nearResistance]), []);
assert.deepEqual(stripScannerLocalFilters([slopedBand, nearResistance]), stripScannerSlopes([slopedBand]));

// One pass per geometry and timeframe, however many chips ask for it, and both sides of the
// same pass share it.
assert.deepEqual(
  collectScannerLevelRequests([
    nearResistance,
    { ...nearResistance, field: 'srSupportDistance' },
    { ...nearResistance, length: '3', length2: '8' },
    { ...nearResistance, timeframe: '1W' },
  ]),
  [
    { leftBars: 15, rightBars: 15, timeframe: '1D' },
    { leftBars: 3, rightBars: 8, timeframe: '1D' },
    { leftBars: 15, rightBars: 15, timeframe: '1W' },
  ],
);
// A chip with no condition typed in yet buys no fetch.
assert.deepEqual(collectScannerLevelRequests([{ ...nearResistance, value: '' }]), []);

// A weekly chip reads the weekly series, and never the daily one that shares its geometry.
const weeklyRows: ScannerRow[] = [
  { ...rows[0]!, technicals: { 'SRR@15:15': 220.5, 'SRR@15:15|1W': 214.2 } },
];
assertDistance(
  resolveScannerLevelValue(weeklyRows[0]!, { ...nearResistance, timeframe: '1W' }),
  2,
  'AAPL to its weekly resistance',
);
assertDistance(resolveScannerLevelValue(weeklyRows[0]!, nearResistance), 5, 'and its daily one');
// A timeframe nobody resolved reads as no value rather than falling back to another series.
assert.equal(
  resolveScannerLevelValue(weeklyRows[0]!, { ...nearResistance, timeframe: '60' }),
  undefined,
);
assert.deepEqual(
  applyScannerQuery(weeklyRows, {
    ...defaults,
    fieldFilters: [{ ...nearResistance, timeframe: '1W', value: '0', valueTo: '3' }],
  }).rows.map((row) => row.symbol),
  ['AAPL'],
);

// Two chips on one field differ only by geometry and timeframe, so both belong to the
// identity — otherwise editing one would reopen the other.
assert.notEqual(
  scannerFilterIdentity(nearResistance),
  scannerFilterIdentity({ ...nearResistance, timeframe: '1W' }),
);
assert.notEqual(
  scannerFilterIdentity(nearResistance),
  scannerFilterIdentity({ ...nearResistance, length: '5', length2: '5' }),
);
assert.equal(
  scannerFilterIdentity(nearResistance),
  scannerFilterIdentity({ ...nearResistance, value: '1', valueTo: '4' }),
);

// Validation: the pivot bars are whole bars inside the cap, the timeframe is one the scanner
// serves, and nothing else rides along.
assert.equal(isScannerFieldFilter(nearResistance), true);
assert.equal(isScannerFieldFilter({ ...nearResistance, length: '1', length2: '100' }), true);
assert.equal(isScannerFieldFilter({ ...nearResistance, length: '0' }), false);
assert.equal(isScannerFieldFilter({ ...nearResistance, length: '2.5' }), false);
assert.equal(isScannerFieldFilter({ ...nearResistance, length2: '101' }), false);
for (const timeframe of SCANNER_INDICATOR_TIMEFRAMES) {
  assert.equal(isScannerFieldFilter({ ...nearResistance, timeframe }), true);
}
assert.equal(isScannerFieldFilter({ ...nearResistance, timeframe: '3' }), false);
assert.equal(isScannerFieldFilter({ ...nearResistance, target: 'price' }), false);
assert.equal(isScannerFieldFilter({ ...nearResistance, operator: 'abovePercent' }), false);
assert.equal(isScannerFieldFilter({ ...nearResistance, operator: 'crossesUp' }), false);
assert.equal(isScannerFieldFilter({ ...nearResistance, operator: 'missing' }), false);
// The levels are ours, not TradingView's, so they buy no scan column and trigger no
// technicals fetch — only the daily-bar pass they share with the slopes.
assert.deepEqual(collectScannerIndicatorColumns([nearResistance]), []);
assert.equal(hasActiveScannerIndicatorFilters([nearResistance]), false);
// And it survives the URL round trip the browser uses.
assert.deepEqual(
  parseScannerSearchParams(
    new URLSearchParams({ filters: JSON.stringify([nearResistance]) }),
  ).fieldFilters,
  [nearResistance],
);

// --- S/R Vol zones: the STRONGEST volume-scored level on either side ----------------------
// One merged level set per symbol. `SRVZS`/`SRVZR` are the strongest zone on each side, beside
// its 1-10 strength and the bitmask of the timeframes that found it (D=1, W=2, M=4). The
// per-tier `@W`/`@M` keys stay written so a row from before the rework still answers.
const volumeLevelRows: ScannerRow[] = [
  {
    ...rows[0]!,
    technicals: {
      SRVZR: 214.2,
      'SRVZR.score': 4,
      'SRVZR.tiers': 1,
      SRVZS: 201.6,
      'SRVZS.score': 9,
      'SRVZS.tiers': 7,
      SRVR: 214.2,
      'SRVR.score': 4,
      SRVS: 201.6,
      'SRVS.score': 6,
    },
  },
  // A row written before the zone rework: per-tier keys only, no merged zone.
  { ...rows[2]!, technicals: { SRVR: 176.4, SRVS: 171 } },
  // A current row whose engine found a resistance zone and no support. The per-tier keys are
  // still written beside the zones, so a support read here must not fall back to them.
  {
    ...rows[2]!,
    technicals: {
      SRVZR: 176.4,
      'SRVZR.score': 7,
      'SRVZR.tiers': 3,
      SRVR: 176.4,
      'SRVR.score': 5,
      'SRVS@W': 171,
      'SRVS.score@W': 8,
    },
  },
];
const nearVolumeResistance = {
  field: 'srVolumeResistanceDistance',
  operator: 'between',
  value: '0',
  valueTo: '3',
} as const;
const nearVolumeSupport = { ...nearVolumeResistance, field: 'srVolumeSupportDistance' } as const;
assert.equal(scannerVolumeZoneColumn('srVolumeResistanceDistance'), 'SRVZR');
assert.equal(scannerVolumeZoneColumn('srVolumeSupportDistance'), 'SRVZS');
assert.equal(scannerVolumeZoneScoreColumn('srVolumeSupportDistance'), 'SRVZS.score');
assert.equal(scannerVolumeZoneTierColumn('srVolumeSupportDistance'), 'SRVZS.tiers');
assert.equal(scannerVolumeZoneColumns().length, 6);
// The legacy per-tier keys keep their shape; they are still written and still read mid-rebuild.
assert.equal(scannerVolumeLevelColumn('srVolumeResistanceDistance', '1W'), 'SRVR@W');
assert.equal(scannerVolumeLevelScoreColumn('srVolumeSupportDistance', '1M'), 'SRVS.score@M');
assert.equal(isScannerLevelFilterActive(nearVolumeResistance), true);

// The chip measures to the zone, and it measures to the STRONGEST one, not the nearest.
assertDistance(
  resolveScannerLevelValue(volumeLevelRows[0]!, nearVolumeResistance),
  2,
  'AAPL to its strongest S/R Vol resistance',
);
assertDistance(
  resolveScannerLevelValue(volumeLevelRows[0]!, nearVolumeSupport),
  4,
  'AAPL to its strongest S/R Vol support',
);
assert.deepEqual(
  resolveScannerVolumeLevel(volumeLevelRows[0]!, nearVolumeSupport),
  { price: 201.6, tiers: ['1D', '1W', '1M'], score: 9 },
  'the zone names every timeframe that found it',
);

// The strength floor qualifies the row: a weak zone is no answer at all.
assert.equal(
  resolveScannerVolumeLevel(volumeLevelRows[0]!, { ...nearVolumeResistance, minStrength: '5' }),
  undefined,
  'a resistance rated 4 cannot answer a chip asking for 5 or stronger',
);
assert.deepEqual(
  resolveScannerVolumeLevel(volumeLevelRows[0]!, { ...nearVolumeSupport, minStrength: '9' }),
  { price: 201.6, tiers: ['1D', '1W', '1M'], score: 9 },
  'a zone exactly on the floor still answers',
);
assert.equal(
  resolveScannerVolumeLevel(volumeLevelRows[0]!, { ...nearVolumeSupport, minStrength: '10' }),
  undefined,
);
// A chip saved against the old tier floor reopens on the strength that floor stood for.
assert.equal(scannerVolumeLevelStrengthFloor(nearVolumeSupport), 1);
assert.equal(scannerVolumeLevelStrengthFloor({ ...nearVolumeSupport, timeframe: '1W' }), 5);
assert.equal(scannerVolumeLevelStrengthFloor({ ...nearVolumeSupport, timeframe: '1M' }), 8);
assert.equal(
  scannerVolumeLevelStrengthFloor({ ...nearVolumeSupport, timeframe: '1M', minStrength: '3' }),
  3,
  'an explicit floor wins over the legacy tier it was migrated from',
);

// A legacy row answers from its tiers while the rebuild is still enriching the universe.
assert.deepEqual(
  resolveScannerVolumeLevel(volumeLevelRows[1]!, nearVolumeResistance),
  { price: 176.4, tiers: ['1D'] },
);
assert.equal(
  resolveScannerVolumeLevel(volumeLevelRows[1]!, { ...nearVolumeResistance, minStrength: '5' }),
  undefined,
  'a legacy score is on the old unrankable scale, so a raised floor withholds the row',
);

// A rewritten row with a zone on one side only says nothing about the other, rather than
// reaching past the zones for a per-tier level the chart has stopped drawing.
assert.deepEqual(
  resolveScannerVolumeLevel(volumeLevelRows[2]!, nearVolumeResistance),
  { price: 176.4, tiers: ['1D', '1W'], score: 7 },
);
assert.equal(
  resolveScannerVolumeLevel(volumeLevelRows[2]!, nearVolumeSupport),
  undefined,
  'no support zone is no support, not the deprecated SRVS@W beside it',
);
assert.equal(resolveScannerLevelValue(volumeLevelRows[2]!, nearVolumeSupport), undefined);
const completedEmptyVolumeZones: ScannerRow = {
  ...volumeLevelRows[1]!,
  technicals: { ...volumeLevelRows[1]!.technicals, SRVZOK: 1 },
};
for (const filter of [nearVolumeSupport, nearVolumeResistance]) {
  assert.equal(
    resolveScannerVolumeLevel(completedEmptyVolumeZones, filter),
    undefined,
    'a completed calculation with no zones cannot reuse legacy levels on either side',
  );
  assert.equal(resolveScannerLevelValue(completedEmptyVolumeZones, filter), undefined);
}

// Strength sorts by score first and the confirming timeframes second: the tier no longer leads.
assert.equal(scannerVolumeLevelStrength(['1D', '1W', '1M'], 8), 807);
assert.equal(scannerVolumeLevelStrength(['1M'], 8), 804);
assert.equal(scannerVolumeLevelStrength(['1W'], 10), 1002);
assert.ok(
  scannerVolumeLevelStrength(['1W'], 10) > scannerVolumeLevelStrength(['1M'], 8),
  'a zone rated 10 outranks one rated 8 whatever timeframe found it',
);
assert.equal(formatScannerVolumeLevelStrength(807), '8 DWM');
assert.equal(formatScannerVolumeLevelStrength(804), '8 M');
assert.equal(formatScannerVolumeLevelStrength(1002), '10 W');
assert.equal(formatScannerVolumeLevelStrength(800), undefined, 'no timeframe, no strength');
assert.equal(formatScannerVolumeLevelStrength(1101), undefined, 'no zone scores 11');
assert.equal(scannerVolumeLevelTierMask(['1D', '1M']), 5);
assert.deepEqual(scannerVolumeLevelTiersFromMask(5), ['1D', '1M']);
assert.equal(resolveScannerVolumeLevelStrength(volumeLevelRows[0]!, nearVolumeSupport), 907);
assert.equal(
  resolveScannerVolumeLevelStrength(volumeLevelRows[1]!, nearVolumeResistance),
  undefined,
  'a row from before the scores were stored has a level but no strength',
);

assert.deepEqual(
  applyScannerQuery(volumeLevelRows, {
    ...defaults,
    fieldFilters: [nearVolumeResistance],
  }).rows.map((row) => row.symbol),
  ['AAPL'],
);
assert.deepEqual(
  applyScannerQuery(volumeLevelRows, {
    ...defaults,
    fieldFilters: [{ ...nearVolumeResistance, minStrength: '5' }],
  }).rows.map((row) => row.symbol),
  [],
  'raising the floor above the zone strength drops the row entirely',
);
// The strength column sorts through the same resolver the level distance does.
const strengthSort = scannerVolumeLevelStrengthSort(nearVolumeResistance);
assert.equal(strengthSort, 'levelStrength:srVolumeResistanceDistance:1');
assert.equal(isScannerSort(strengthSort, [nearVolumeResistance]), true);
assert.equal(isScannerSort(strengthSort, []), false, 'no chip, no strength column to sort by');
assert.equal(
  createScannerSortValueResolver(strengthSort, [nearVolumeResistance])(volumeLevelRows[0]!),
  401,
);
// One merged level set means one snapshot request, however many chips or floors are active.
assert.deepEqual(
  collectScannerVolumeLevelRequests([
    nearVolumeResistance,
    nearVolumeSupport,
    { ...nearVolumeResistance, minStrength: '8' },
  ]),
  [{ timeframe: '1D' }],
);
assert.deepEqual(collectScannerVolumeLevelRequests([]), []);
// Unlike the pivot S/R levels, the zone keys are precomputed into the snapshot, so the row
// already carries them when the candidate pass runs and the filter has to survive the strip --
// dropping it would let that pass pick candidates without this condition applied.
assert.deepEqual(stripScannerLocalFilters([nearVolumeResistance]), [nearVolumeResistance]);
assert.deepEqual(stripScannerLocalFilters([nearVolumeResistance, nearResistance]), [
  nearVolumeResistance,
]);
assert.notEqual(
  scannerFilterIdentity(nearVolumeResistance),
  scannerFilterIdentity({ ...nearVolumeResistance, minStrength: '8' }),
);
assert.equal(
  isScannerFieldFilter({ ...nearVolumeResistance, minStrength: '8' }),
  true,
);
assert.equal(
  isScannerFieldFilter({ ...nearVolumeResistance, minStrength: '11' }),
  false,
  'the floor is a 1-10 strength, not an arbitrary number',
);
assert.equal(
  isScannerFieldFilter({ ...nearResistance, minStrength: '8' }),
  false,
  'only the S/R Vol fields carry a strength floor',
);
assert.equal(
  scannerFilterIdentity(nearVolumeResistance),
  scannerFilterIdentity({ ...nearVolumeResistance, value: '1', valueTo: '4' }),
);
assert.equal(isScannerFieldFilter(nearVolumeResistance), true);
assert.equal(isScannerFieldFilter({ ...nearVolumeResistance, timeframe: '1M' }), true);
assert.equal(isScannerFieldFilter({ ...nearVolumeResistance, timeframe: '3' }), false);
// Before the tiers existed the chip picked the bars the levels were rebuilt on, so saved chips
// and presets carry intraday values. There is no hourly tier to read one as, but refusing it
// deletes the chip -- and `isScannerFilterState` then rejects the whole preset holding it -- so
// it stays valid and screens on no strength floor at all.
assert.equal(isScannerFieldFilter({ ...nearVolumeResistance, timeframe: '60' }), true);
assert.equal(scannerVolumeLevelStrengthFloor({ ...nearVolumeSupport, timeframe: '60' }), 1);
assert.deepEqual(
  normalizeScannerFieldFilters([{ ...nearVolumeSupport, timeframe: '240' }]),
  [{ ...nearVolumeSupport, timeframe: '240' }],
  'a chip saved on an intraday timeframe survives normalization rather than screening nothing',
);
assert.equal(
  isScannerFilterState({
    ...defaults,
    fieldFilters: [{ ...nearVolumeSupport, timeframe: '60' }],
  }),
  true,
  'one legacy S/R Vol chip must not invalidate the saved preset that holds it',
);
assert.equal(isScannerFieldFilter({ ...nearVolumeResistance, length: '10' }), false);
assert.equal(isScannerFieldFilter({ ...nearVolumeResistance, length2: '8' }), false);
assert.equal(isScannerFieldFilter({ ...nearVolumeResistance, line: 'upper' }), false);
assert.equal(isScannerFieldFilter({ ...nearVolumeResistance, target: 'price' }), false);
assert.equal(isScannerFieldFilter({ ...nearVolumeResistance, operator: 'crossesUp' }), false);
assert.deepEqual(collectScannerIndicatorColumns([nearVolumeResistance]), []);
assert.equal(hasActiveScannerIndicatorFilters([nearVolumeResistance]), false);
assert.deepEqual(
  parseScannerSearchParams(new URLSearchParams({ filters: JSON.stringify([nearVolumeResistance]) }))
    .fieldFilters,
  [nearVolumeResistance],
);

// --- Auto Trend Lines: the same signed distance, plus the bar the line is broken ------------

// AAPL sits under a resistance line it has not reached; NVDA is through one it was below last
// bar. The `…X` companion is the previous bar's `close − line`, so its sign says which side
// price came from.
const trendlineRows: ScannerRow[] = [
  {
    ...rows[0]!,
    technicals: { ATLR: 220.5, ATLS: 199.5, ATLRX: 1.4, ATLSX: 8.2, 'ATLR|1W': 231 },
  },
  { ...rows[2]!, technicals: { ATLR: 178.2, ATLS: 162, ATLRX: -0.6, ATLSX: 14.5 } },
];
const nearTrendlineResistance = {
  field: 'trendlineResistanceDistance',
  operator: 'between',
  value: '0',
  valueTo: '2',
} as const;
assert.equal(scannerTrendlineColumn('trendlineResistanceDistance'), 'ATLR');
assert.equal(scannerTrendlineColumn('trendlineSupportDistance'), 'ATLS');
assert.equal(scannerTrendlineColumn('trendlineResistanceDistance', '1W'), 'ATLR|1W');
assert.equal(scannerTrendlineColumn('trendlineResistanceDistance', '1D'), 'ATLR');
assert.equal(scannerTrendlinePreviousColumn('trendlineResistanceDistance'), 'ATLRX');
assert.equal(scannerTrendlinePreviousColumn('trendlineSupportDistance', '60'), 'ATLSX|60');

// The distance reads exactly as the two S/R families do.
assertDistance(
  resolveScannerLevelValue(trendlineRows[0]!, nearTrendlineResistance),
  5,
  'AAPL to its resistance trend line',
);
assertDistance(
  resolveScannerLevelValue(trendlineRows[1]!, nearTrendlineResistance),
  -1,
  'NVDA through its resistance trend line',
);
assertDistance(
  resolveScannerLevelValue(trendlineRows[0]!, {
    ...nearTrendlineResistance,
    field: 'trendlineSupportDistance',
  }),
  5,
  'AAPL to its support trend line',
);
assert.deepEqual(
  applyScannerQuery(trendlineRows, {
    ...defaults,
    fieldFilters: [{ ...nearTrendlineResistance, value: '-2', valueTo: '0' }],
  }).rows.map((row) => row.symbol),
  ['NVDA'],
  'a negative band is how a fresh break is asked for',
);

// The cross fires only on the bar the difference changes sign. NVDA was below its resistance
// line and is now above it; AAPL was above its support line and has not left it.
const trendlineBreakout = {
  field: 'trendlineResistanceDistance',
  operator: 'crossesUp',
  value: '',
} as const;
assert.equal(isScannerFieldFilterActive(trendlineBreakout), true, 'a cross needs no typed value');
assert.deepEqual(
  applyScannerQuery(trendlineRows, { ...defaults, fieldFilters: [trendlineBreakout] }).rows.map(
    (row) => row.symbol,
  ),
  ['NVDA'],
);
assert.deepEqual(
  applyScannerQuery(trendlineRows, {
    ...defaults,
    fieldFilters: [{ ...trendlineBreakout, operator: 'crossesDown' }],
  }).rows.map((row) => row.symbol),
  ['AAPL'],
  'AAPL sits below the resistance line it was above last bar',
);
assert.deepEqual(
  applyScannerQuery(trendlineRows, {
    ...defaults,
    fieldFilters: [{ ...trendlineBreakout, operator: 'crosses' }],
  }).rows.map((row) => row.symbol),
  ['NVDA', 'AAPL'],
  'either direction counts',
);
// Support crosses read off the support line, which neither row is through.
assert.equal(
  applyScannerQuery(trendlineRows, {
    ...defaults,
    fieldFilters: [{ ...trendlineBreakout, field: 'trendlineSupportDistance' }],
  }).total,
  0,
);
assert.deepEqual(
  applyScannerQuery(trendlineRows, {
    ...defaults,
    fieldFilters: [
      { ...trendlineBreakout, field: 'trendlineSupportDistance', operator: 'crossesDown' },
    ],
  }).rows.map((row) => row.symbol),
  [],
  'a line price is still above has not been broken down',
);

// Sitting exactly on the line last bar still counts as coming from below, the same rule the
// moving-average crosses use for a cross that departs from equality.
assert.deepEqual(
  applyScannerQuery(
    [{ ...trendlineRows[1]!, technicals: { ...trendlineRows[1]!.technicals, ATLRX: 0 } }],
    { ...defaults, fieldFilters: [trendlineBreakout] },
  ).rows.map((row) => row.symbol),
  ['NVDA'],
);
// Without the previous bar there is no sign change to see, so nothing passes on a guess.
assert.equal(
  applyScannerQuery([{ ...rows[2]!, technicals: { ATLR: 178.2 } }], {
    ...defaults,
    fieldFilters: [trendlineBreakout],
  }).total,
  0,
);
// A weekly cross reads weekly keys only, so it cannot borrow the daily answer.
assert.equal(
  applyScannerQuery(trendlineRows, {
    ...defaults,
    fieldFilters: [{ ...trendlineBreakout, timeframe: '1W' }],
  }).total,
  0,
);

assert.deepEqual(
  collectScannerTrendlineRequests([
    nearTrendlineResistance,
    { ...nearTrendlineResistance, field: 'trendlineSupportDistance' },
    { ...nearTrendlineResistance, timeframe: '1W' },
    trendlineBreakout,
  ]),
  [{ timeframe: '1D' }, { timeframe: '1W' }],
  'one geometry per timeframe, crosses included',
);
assert.deepEqual(stripScannerLocalFilters([nearTrendlineResistance, trendlineBreakout]), []);
assert.notEqual(
  scannerFilterIdentity(nearTrendlineResistance),
  scannerFilterIdentity({ ...nearTrendlineResistance, timeframe: '1W' }),
);
assert.equal(
  scannerFilterIdentity(nearTrendlineResistance),
  scannerFilterIdentity(trendlineBreakout),
  'one chip per field and timeframe, whatever condition it carries',
);

// Validation: the crosses are the only operators these fields add, and there is still nothing
// to parameterize beyond the timeframe.
assert.equal(isScannerFieldFilter(nearTrendlineResistance), true);
assert.equal(isScannerFieldFilter(trendlineBreakout), true);
assert.equal(isScannerFieldFilter({ ...trendlineBreakout, operator: 'crossesDown' }), true);
assert.equal(isScannerFieldFilter({ ...trendlineBreakout, operator: 'crosses' }), true);
assert.equal(isScannerFieldFilter({ ...nearTrendlineResistance, timeframe: '1M' }), true);
assert.equal(isScannerFieldFilter({ ...nearTrendlineResistance, timeframe: '3' }), false);
assert.equal(isScannerFieldFilter({ ...nearTrendlineResistance, length: '10' }), false);
assert.equal(isScannerFieldFilter({ ...nearTrendlineResistance, length2: '8' }), false);
assert.equal(isScannerFieldFilter({ ...nearTrendlineResistance, line: 'upper' }), false);
assert.equal(isScannerFieldFilter({ ...nearTrendlineResistance, target: 'price' }), false);
assert.equal(isScannerFieldFilter({ ...trendlineBreakout, operator: 'outside' }), false);
assert.equal(isScannerFieldFilter({ ...trendlineBreakout, operator: 'abovePercent' }), false);

// The values are rebuilt locally, so they cost no TradingView column budget.
assert.deepEqual(collectScannerIndicatorColumns([nearTrendlineResistance, trendlineBreakout]), []);
assert.equal(hasActiveScannerIndicatorFilters([trendlineBreakout]), false);
assert.deepEqual(
  parseScannerSearchParams(
    new URLSearchParams({ filters: JSON.stringify([nearTrendlineResistance, trendlineBreakout]) }),
  ).fieldFilters,
  [nearTrendlineResistance, trendlineBreakout],
);

// Outside is the complement of between, on plain values.
assert.deepEqual(
  applyScannerQuery(percentRows, {
    ...defaults,
    fieldFilters: [{ field: 'sma', operator: 'outside', value: '180', valueTo: '500', length: '20' }],
  }).rows.map((row) => row.symbol),
  ['NVDA'],
);

const inactiveIndicatorFilter = applyScannerQuery(rows, {
  ...defaults,
  assetGroups: ['stocks', 'spot'],
  fieldFilters: [{ field: 'rsi', operator: 'lt', value: '', length: '21', timeframe: '60' }],
});
assert.equal(inactiveIndicatorFilter.total, 3);

const shorthandMarketCapFilters = parseScannerSearchParams(
  new URLSearchParams({
    filters: JSON.stringify([{ field: 'marketCap', operator: 'gte', value: '4T' }]),
  }),
);
assert.deepEqual(
  applyScannerQuery(rows, shorthandMarketCapFilters).rows.map((row) => row.symbol),
  ['NVDA'],
);

const shorthandVolumeRangeFilters = parseScannerSearchParams(
  new URLSearchParams({
    filters: JSON.stringify([
      { field: 'volume', operator: 'between', value: '45M', valueTo: '55m' },
    ]),
  }),
);
assert.deepEqual(
  applyScannerQuery(rows, shorthandVolumeRangeFilters).rows.map((row) => row.symbol),
  ['AAPL'],
);

for (const invalidFilter of [
  { field: 'notAField', operator: 'gt', value: '1' },
  { field: 'market', operator: 'gt', value: 'NASDAQ' },
]) {
  assert.throws(
    () =>
      parseScannerSearchParams(
        new URLSearchParams({ filters: JSON.stringify([invalidFilter]) }),
      ),
    (error: unknown) =>
      error instanceof ScannerQueryError &&
      error.message ===
        'filters[0] is not a valid scanner filter. Check its field, operator and settings.',
  );
}

const fundamentalFilters = parseScannerSearchParams(
  new URLSearchParams({
    assets: 'stocks,spot',
    filters: JSON.stringify([
      { field: 'peRatio', operator: 'between', value: '30', valueTo: '40' },
      { field: 'sector', operator: 'contains', value: 'technology' },
      { field: 'rsi', operator: 'lt', value: '50' },
      { field: 'earningsNextDate', operator: 'lte', value: '2026-08-10' },
    ]),
  }),
);
const fundamentallyFiltered = applyScannerQuery(rows, fundamentalFilters);
assert.deepEqual(
  fundamentallyFiltered.rows.map((row) => row.symbol),
  ['AAPL'],
);

// The scanner service maps a stock with no fundamentals row to `market: ''`. It has no market, so
// no market condition matches it -- `is not OTC` included -- the same as an absent sector.
const unclassifiedRows: ScannerRow[] = [rows[0]!, { ...rows[0]!, id: 'STOCK:NOFUND', symbol: 'NOFUND', market: '' }];
for (const operator of ['is', 'isNot', 'contains'] as const) {
  const marketFilter = parseScannerSearchParams(
    new URLSearchParams({
      filters: JSON.stringify([{ field: 'market', operator, value: operator === 'is' ? 'NASDAQ' : 'OTC' }]),
    }),
  );
  assert.deepEqual(
    applyScannerQuery(unclassifiedRows, marketFilter).rows.map((row) => row.symbol),
    operator === 'contains' ? [] : ['AAPL'],
    `market ${operator}`,
  );
}

const timedEarningsRows: ScannerRow[] = [
  { ...rows[0]!, earningsNextDate: Date.parse('2026-08-10T20:30:00Z') },
  { ...rows[2]!, earningsNextDate: Date.parse('2026-08-11T12:00:00Z') },
];
const sameEarningsDay = parseScannerSearchParams(
  new URLSearchParams({
    filters: JSON.stringify([
      { field: 'earningsNextDate', operator: 'eq', value: '2026-08-10' },
    ]),
  }),
);
assert.deepEqual(
  applyScannerQuery(timedEarningsRows, sameEarningsDay).rows.map((row) => row.symbol),
  ['AAPL'],
);
const inclusiveEarningsRange = parseScannerSearchParams(
  new URLSearchParams({
    filters: JSON.stringify([
      {
        field: 'earningsNextDate',
        operator: 'between',
        value: '2026-08-09',
        valueTo: '2026-08-10',
      },
    ]),
  }),
);
assert.deepEqual(
  applyScannerQuery(timedEarningsRows, inclusiveEarningsRange).rows.map((row) => row.symbol),
  ['AAPL'],
);

const missingAnalystRatingFilters = parseScannerSearchParams(
  new URLSearchParams({
    filters: JSON.stringify([{ field: 'analystRating', operator: 'missing', value: '' }]),
  }),
);
assert.deepEqual(missingAnalystRatingFilters.fieldFilters, [
  { field: 'analystRating', operator: 'missing', value: '' },
]);
assert.equal(isScannerFieldFilter({ field: 'peRatio', operator: 'missing', value: '' }), false);
const analystRatingRows: ScannerRow[] = [{ ...rows[0]!, analystRating: 1 }, { ...rows[2]! }];
assert.deepEqual(
  applyScannerQuery(analystRatingRows, missingAnalystRatingFilters).rows.map((row) => row.symbol),
  ['NVDA'],
);

const missingFundamental = applyScannerQuery(rows, {
  ...defaults,
  assetGroups: ['stocks', 'spot'],
  fieldFilters: [{ field: 'peRatio', operator: 'lt', value: '100' }],
});
assert.equal(missingFundamental.total, 2);
assert.equal(
  missingFundamental.rows.some((row) => row.symbol === 'BTCUSDT'),
  false,
);

// The thirteen extended-hours fields read off TradingView's america/scan are plain numbers, so
// each offers exactly the conditions Pre-market change % already did. A field left out of
// SCANNER_NUMERIC_FILTER_FIELDS falls through to the text operators and fails here.
const EXTENDED_HOURS_FIELDS = [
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
] as const;
assert.deepEqual(
  scannerFilterOperatorsFor('premarketChangePercent'),
  scannerFilterOperatorsFor('peRatio'),
);
for (const field of EXTENDED_HOURS_FIELDS) {
  assert.deepEqual(
    scannerFilterOperatorsFor(field),
    scannerFilterOperatorsFor('premarketChangePercent'),
    `${field} must offer the numeric conditions`,
  );
}

// Live america/scan values at 2026-10-01 14:22Z: AAPL premarket_gap -0.10210, NVDA 0.87573.
// 8,354 of the 11,669 stocks in that scan had no pre-market print, so the third row has no gap.
const premarketGapRows: ScannerRow[] = [
  { ...rows[0]!, premarketGapPercent: -0.1021 },
  { ...rows[2]!, premarketGapPercent: 0.87573 },
  { ...rows[0]!, id: 'STOCK:QUIET', symbol: 'QUIET', name: 'No pre-market trade' },
];
const negativePremarketGap = parseScannerSearchParams(
  new URLSearchParams({
    filters: JSON.stringify([{ field: 'premarketGapPercent', operator: 'lt', value: '0' }]),
  }),
);
assert.deepEqual(negativePremarketGap.fieldFilters, [
  { field: 'premarketGapPercent', operator: 'lt', value: '0' },
]);
assert.deepEqual(
  applyScannerQuery(premarketGapRows, negativePremarketGap).rows.map((row) => row.symbol),
  ['AAPL'],
);
// `lt 0` would drop a missing value read as zero too, so `lt 1` is the case that proves a
// missing gap is not zero: both real gaps pass and the row without one still does not.
const smallPremarketGap = parseScannerSearchParams(
  new URLSearchParams({
    filters: JSON.stringify([{ field: 'premarketGapPercent', operator: 'lt', value: '1' }]),
  }),
);
assert.deepEqual(
  applyScannerQuery(premarketGapRows, smallPremarketGap).rows.map((row) => row.symbol),
  ['NVDA', 'AAPL'],
);

const searched = applyScannerQuery(rows, {
  ...defaults,
  assetGroups: ['stocks', 'spot'],
  query: 'apple',
  sort: 'symbol',
  direction: 'asc',
});
assert.equal(searched.total, 1);
assert.equal(searched.rows[0]?.id, 'STOCK:AAPL');

for (const sort of ['marketCap', 'peRatio'] as const) {
  const ascending = applyScannerQuery(rows, {
    ...defaults,
    assetGroups: ['stocks', 'spot'],
    sort,
    direction: 'asc',
  });
  assert.deepEqual(
    ascending.rows.map((row) => row.symbol),
    ['AAPL', 'NVDA', 'BTCUSDT'],
  );

  const descending = applyScannerQuery(rows, {
    ...defaults,
    assetGroups: ['stocks', 'spot'],
    sort,
    direction: 'desc',
  });
  assert.deepEqual(
    descending.rows.map((row) => row.symbol),
    ['NVDA', 'AAPL', 'BTCUSDT'],
  );
}

const paged = applyScannerQuery(rows, {
  ...defaults,
  limit: 1,
  offset: 1,
  sort: 'quoteVolume',
  direction: 'desc',
});
assert.equal(paged.total, 2);
assert.equal(paged.rows[0]?.symbol, 'AAPL');


// --- Price extremes: New high / New low and custom percentage distances -----------------------

// One row whose 52-week range is 60..120 and whose last bar printed the high but not the low.
const extremeRow: ScannerRow = {
  id: 'STOCK:EXT',
  symbol: 'EXT',
  name: 'Extremes Inc.',
  assetGroup: 'stocks',
  venue: 'stocks',
  market: 'NASDAQ',
  currency: 'USD',
  price: 96,
  change: 1,
  changePercent: 1,
  high: 120,
  low: 95,
  volume: 1_000_000,
  quoteVolume: 96_000_000,
  technicals: {
    'High.52W': 120,
    'Low.52W': 60,
    'High.3M': 100,
    'Low.3M': 80,
    'High.All': 300,
    'Low.All': 10,
    'High.50W': 480,
    'Low.50W': 72,
  },
};

const matchesExtreme = (filter: ScannerFieldFilter, row: ScannerRow = extremeRow): boolean =>
  matchesScannerFieldFilter(row, filter);

// Preset event periods and custom calendar periods use the same validated contract.
for (const period of ['52W', '1M', '3M', '6M', 'All', '50W', '3650D', '520W', '120M', '10Y']) {
  assert.equal(isScannerFieldFilter({ field: 'newHigh', operator: 'is', value: period }), true);
  assert.equal(isScannerFieldFilter({ field: 'newLow', operator: 'is', value: period }), true);
}
for (const period of ['0Y', '11Y', '3651D', '521W', '121M', '-1W', '1.5W', 'NaNW']) {
  assert.equal(isScannerFieldFilter({ field: 'newHigh', operator: 'is', value: period }), false);
}
assert.equal(isScannerFieldFilter({ field: 'newHigh', operator: 'gt', value: '52W' }), false);
// A new high takes no parameters at all: the window is the condition, not a length.
assert.equal(
  isScannerFieldFilter({ field: 'newHigh', operator: 'is', value: '52W', length: '52W' }),
  false,
);
assert.equal(
  isScannerFieldFilter({ field: 'newHigh', operator: 'is', value: '52W', timeframe: '1W' }),
  false,
);
assert.equal(
  isScannerFieldFilter({ field: 'newHigh', operator: 'is', value: '52W', target: 'sma' }),
  false,
);
assert.deepEqual(scannerFilterOperatorsFor('newHigh'), ['is']);
assert.deepEqual(scannerFilterOperatorsFor('newLow'), ['is']);

// The distance fields are plain numeric conditions carrying the window as a parameter.
assert.deepEqual(scannerFilterOperatorsFor('percentOfHigh'), scannerFilterOperatorsFor('peRatio'));
assert.equal(
  isScannerFieldFilter({ field: 'percentOfHigh', operator: 'gte', value: '81', length: '3M' }),
  true,
);
assert.equal(
  isScannerFieldFilter({ field: 'percentOfHigh', operator: 'gte', value: '81', length: '2Y' }),
  true,
);
// The window is wall-clock, so it is never a timeframe -- offering both would be two answers.
assert.equal(
  isScannerFieldFilter({ field: 'percentOfHigh', operator: 'gte', value: '81', timeframe: '1W' }),
  false,
);
assert.equal(
  isScannerFieldFilter({ field: 'percentOffHigh', operator: 'is', value: '5' }),
  false,
  'a distance reading is a number, so it does not offer the categorical conditions',
);

// Two windows of the same reading are two chips, not one overwriting the other.
assert.notEqual(
  scannerFilterIdentity({ field: 'percentOfHigh', operator: 'gte', value: '81', length: '3M' }),
  scannerFilterIdentity({ field: 'percentOfHigh', operator: 'gte', value: '81', length: '52W' }),
);
// An omitted window is the default one, so a saved chip and a freshly built one are the same chip.
assert.equal(
  scannerFilterIdentity({ field: 'percentOfHigh', operator: 'gte', value: '81' }),
  scannerFilterIdentity({ field: 'percentOfHigh', operator: 'gte', value: '81', length: '52W' }),
);

// Converting a saved ratio must not merge two independent bounds on the same reference.
const lowerExtremeBound: ScannerFieldFilter = {
  field: 'percentOffHigh', operator: 'gte', value: '10', length: '52W',
};
const upperExtremeBound: ScannerFieldFilter = {
  field: 'percentOffHigh', operator: 'lte', value: '19', length: '52W',
};
assert.notEqual(scannerFilterIdentity(lowerExtremeBound), scannerFilterIdentity(upperExtremeBound));
assert.deepEqual(normalizeScannerFieldFilters([
  lowerExtremeBound, upperExtremeBound, { ...lowerExtremeBound, value: '10.0' },
]), [lowerExtremeBound, upperExtremeBound]);

// New high reads the bar, which printed 120 against a 52-week high of 120.
assert.equal(matchesExtreme({ field: 'newHigh', operator: 'is', value: '52W' }), true);
// ... and the bar's low of 95 is nowhere near the 52-week low of 60.
assert.equal(matchesExtreme({ field: 'newLow', operator: 'is', value: '52W' }), false);
// The all-time high is 300, so touching the 52-week high is not touching that.
assert.equal(matchesExtreme({ field: 'newHigh', operator: 'is', value: 'All' }), false);
// A window the snapshot never wrote cannot match; it does not fall back to a shorter one.
assert.equal(matchesExtreme({ field: 'newHigh', operator: 'is', value: '6M' }), false);
assert.equal(
  matchesExtreme({ field: 'percentOfHigh', operator: 'gte', value: '0', length: '6M' }),
  false,
);

// Distance retains its sign, so a comparison works correctly even beyond the reference.
const distance = (field: string, length = '52W'): number | undefined =>
  resolveScannerExtremeDistance(extremeRow, {
    field: field as ScannerFieldFilter['field'],
    operator: 'gte',
    value: '0',
    length,
  });
assert.equal(distance('percentOfHigh'), 80); //  96 / 120
assert.equal(distance('percentOffHigh'), 20); // (120 - 96) / 120
assert.equal(distance('percentAboveLow'), 60); // (96 - 60) / 60
assert.equal(distance('percentAboveHigh'), -20); // (96 - 120) / 120
assert.equal(distance('percentBelowLow'), -60); // (60 - 96) / 60
assert.equal(distance('percentOfLow'), 160); //  96 / 60
// The window really is a parameter: the same row reads differently over three months.
assert.equal(distance('percentOfHigh', '3M'), 96); // 96 / 100
assert.equal(distance('percentAboveLow', '3M'), 20); // (96 - 80) / 80

// The user's two screens, phrased the way they were asked for.
assert.equal(matchesExtreme({ field: 'percentOfHigh', operator: 'gte', value: '81' }), false);
assert.equal(matchesExtreme({ field: 'percentOfHigh', operator: 'gte', value: '80' }), true);
assert.equal(matchesExtreme({ field: 'percentAboveLow', operator: 'lte', value: '3' }), false);
assert.equal(
  matchesScannerFieldFilter(
    { ...extremeRow, price: 61.5 },
    { field: 'percentAboveLow', operator: 'lte', value: '3' },
  ),
  true,
);

// These are percentages away from the reference, not ratios of the reference price.
assert.equal(matchesExtreme({ field: 'percentOffHigh', operator: 'eq', value: '80', length: '50W' }), true);
assert.equal(matchesExtreme({ field: 'percentAboveLow', operator: 'between', value: '30', valueTo: '35', length: '50W' }), true);
assert.equal(matchesExtreme({ field: 'percentAboveLow', operator: 'between', value: '30', valueTo: '35', length: '52W' }), false);

for (const direction of [
  { field: 'percentOffHigh', price: 96, percentage: '20' },
  { field: 'percentAboveHigh', price: 144, percentage: '20' },
  { field: 'percentAboveLow', price: 72, percentage: '20' },
  { field: 'percentBelowLow', price: 48, percentage: '20' },
] as const) {
  const row = { ...extremeRow, price: direction.price };
  for (const [operator, expected] of [
    ['lt', false], ['lte', true], ['eq', true], ['gte', true], ['gt', false], ['between', true],
  ] as const) {
    const filter: ScannerFieldFilter = {
      field: direction.field, operator, value: direction.percentage,
      ...(operator === 'between' ? { valueTo: direction.percentage } : {}), length: '52W',
    };
    assert.equal(isScannerFieldFilter(filter), true);
    assert.equal(matchesScannerFieldFilter(row, filter), expected, `${direction.field} ${operator}`);
  }
}

// Floating-point division must not lose either inclusive end of a percentage band.
for (const price of [93.6, 97.2]) {
  assert.equal(matchesScannerFieldFilter({ ...extremeRow, price }, {
    field: 'percentAboveLow', operator: 'between', value: '30', valueTo: '35', length: '50W',
  }), true);
}
for (const price of [93.59, 97.21]) {
  assert.equal(matchesScannerFieldFilter({ ...extremeRow, price }, {
    field: 'percentAboveLow', operator: 'between', value: '30', valueTo: '35', length: '50W',
  }), false);
}

// An across-reference range includes both endpoints and both sides of the high.
for (const price of [114, 120, 132]) {
  assert.equal(matchesScannerFieldFilter({ ...extremeRow, price }, {
    field: 'percentOfHigh', operator: 'between', value: '95', valueTo: '110', length: '52W',
  }), true);
}
for (const price of [113.99, 132.01]) {
  assert.equal(matchesScannerFieldFilter({ ...extremeRow, price }, {
    field: 'percentOfHigh', operator: 'between', value: '95', valueTo: '110', length: '52W',
  }), false);
}

// A row the snapshot has no level for answers nothing, rather than answering zero.
const bareRow: ScannerRow = { ...extremeRow, technicals: {} };
assert.equal(matchesExtreme({ field: 'newHigh', operator: 'is', value: '52W' }, bareRow), false);
assert.equal(
  matchesExtreme({ field: 'percentOfHigh', operator: 'gte', value: '0' }, bareRow),
  false,
);
assert.equal(
  matchesExtreme({ field: 'percentOffHigh', operator: 'lte', value: '100' }, bareRow),
  false,
);

// An incomplete chip still passes every row, the way every other unfinished condition does.
assert.equal(isScannerFieldFilterActive({ field: 'newHigh', operator: 'is', value: '' }), false);
assert.equal(matchesExtreme({ field: 'newHigh', operator: 'is', value: '' }), true);

// The whole path through the public query surface, including the catalog and the two chips.
{
  const query = parseScannerSearchParams(
    new URLSearchParams({
      filters: JSON.stringify([
        { field: 'newHigh', operator: 'is', value: '52W' },
        { field: 'percentOffHigh', operator: 'lte', value: '25', length: '3M' },
      ]),
    }),
  );
  assert.equal(query.fieldFilters?.length, 2);
  assert.deepEqual(
    applyScannerQuery([extremeRow, bareRow], { ...query, assetGroups: ['stocks'] }).rows.map(
      (row) => row.symbol,
    ),
    ['EXT'],
  );
}

// Saved ratios must preserve their result sets when converted to the new distance editor.
for (const field of ['percentOfHigh', 'percentOfLow'] as const) {
  for (const operator of ['lt', 'lte', 'eq', 'gte', 'gt', 'between'] as const) {
    for (const [value, valueTo] of [['80', '90'], ['95', '105'], ['100', '120'], ['120', '150']]) {
      assert.ok(value);
      const original: ScannerFieldFilter = {
        field, operator, value,
        ...(operator === 'between' ? { valueTo } : {}), length: '50W',
      };
      const untouched = JSON.stringify(original);
      const draft = extremeDraftFromFilter(original);
      const converted = extremeFilterFromDraft(draft);
      if (draft.field === 'percentAboveHigh' || draft.field === 'percentBelowLow') {
        assert.equal(converted, null, 'unavailable directions cannot be reapplied');
        assert.match(extremeDraftError(draft), /includes the current daily candle/);
        assert.equal(JSON.stringify(original), untouched, 'saved filters remain unchanged');
        continue;
      }
      assert.ok(converted, `${field} ${operator} ${value} must remain editable`);
      assert.equal(JSON.stringify(original), untouched, 'opening the editor does not mutate saved filters');
      for (const price of [1, 79.9999, 80, 80.0001, 90, 95, 100, 105, 120, 150, 151]) {
        const row: ScannerRow = {
          ...extremeRow, price, technicals: { 'High.50W': 100, 'Low.50W': 100 },
        };
        assert.equal(matchesScannerFieldFilter(row, converted), matchesScannerFieldFilter(row, original),
          `${field} ${operator} ${value}..${valueTo} at price ${price}`);
      }
    }
  }
}
assert.equal(extremeFilterSummary({ field: 'percentOffHigh', operator: 'gte', value: '80', length: '52W' }),
  'New high · 52 weeks · ≥80% below');
assert.equal(extremeFilterSummary({ field: 'percentAboveLow', operator: 'between', value: '30', valueTo: '35', length: '50W' }),
  'New low · 50 weeks · 30–35% above');

console.log('Scanner query parsing, filtering, sorting, and pagination passed');

// ---------------------------------------------------------------------------
// Stochastic, Stochastic RSI and Money Flow Index
//
// Pinned against a capture of TradingView's live "+ Add filter" dialog (2026-09-06): the input
// sets, the plots, the conditions, the target lists and the one-tap rules are what the reference
// screener offers, so a drift here is a parity regression rather than a style choice.
// ---------------------------------------------------------------------------

// The five input sets, in the reference's own order and spelling.
assert.deepEqual(SCANNER_INDICATOR_LENGTHS.stochastic, [
  '5,3,3',
  '6,3,3',
  '8,3,3',
  '14,1,3',
  '14,3,3',
]);
// Both of the others state one parameterization rather than offering a grid.
assert.deepEqual(SCANNER_INDICATOR_LENGTHS.stochasticRsi, []);
assert.deepEqual(SCANNER_INDICATOR_LENGTHS.mfi, []);
assert.equal(SCANNER_INDICATOR_DEFAULT_LENGTH.stochastic, '14,1,3');
assert.deepEqual(SCANNER_INDICATOR_LINES.stochastic, ['k', 'd']);
assert.deepEqual(SCANNER_INDICATOR_LINES.stochasticRsi, ['srK', 'srD']);
// Money Flow plots one line, so its editor has no Plot row at all.
assert.equal(SCANNER_INDICATOR_LINES.mfi, undefined);

// An oscillator is measured against itself or a typed number, never against a price or a band.
assert.deepEqual(scannerFilterTargetsFor('stochastic'), ['value', 'stochastic']);
assert.deepEqual(scannerFilterTargetsFor('stochasticRsi'), ['value', 'stochasticRsi']);
assert.deepEqual(scannerFilterTargetsFor('mfi'), ['value', 'mfi']);

// The twelve conditions the reference lists, in its order. All three share the list every
// comparable indicator already offers, so this asserts they joined that family rather than
// acquiring a list of their own.
for (const field of ['stochastic', 'stochasticRsi', 'mfi'] as const) {
  assert.deepEqual(scannerFilterOperatorsFor(field), [
    'gt', 'gte', 'lt', 'lte', 'crosses', 'crossesUp', 'crossesDown',
    'between', 'outside', 'eq', 'abovePercent', 'belowPercent',
  ]);
}

// The column keys are TradingView's, verbatim. Its bare `Stoch.K` is the 14,3,3 oscillator while
// its screener defaults the *filter* to 14,1,3, served as `Stoch.K_14_1_3` — two different
// questions, and our snapshot answers each under the key the reference uses for it. Verified
// against a live scan on 2026-09-06: AAPL `Stoch.K` 77.9738, `Stoch.K_14_1_3` 56.7611.
assert.equal(scannerIndicatorColumn('stochastic', '14,3,3', undefined, 0, 'k'), 'Stoch.K');
assert.equal(scannerIndicatorColumn('stochastic', '14,3,3', undefined, 0, 'd'), 'Stoch.D');
assert.equal(scannerIndicatorColumn('stochastic', '14,1,3', undefined, 0, 'k'), 'Stoch.K_14_1_3');
// No length is the filter's default, which is 14,1,3 and not the bare column.
assert.equal(scannerIndicatorColumn('stochastic', undefined, undefined, 0, 'd'), 'Stoch.D_14_1_3');
assert.equal(scannerIndicatorColumn('stochastic', '5,3,3', undefined, 0, 'k'), 'Stoch.K_5_3_3');
assert.equal(scannerIndicatorColumn('stochastic', '8,3,3', '1W', 1, 'd'), 'Stoch.D_8_3_3[1]|1W');
assert.equal(scannerIndicatorColumn('stochasticRsi', undefined, undefined, 0, 'srK'), 'Stoch.RSI.K');
assert.equal(scannerIndicatorColumn('stochasticRsi', undefined, '60', 1, 'srD'), 'Stoch.RSI.D[1]|60');
assert.equal(scannerIndicatorColumn('mfi'), 'MoneyFlow');
assert.equal(scannerIndicatorColumn('mfi', undefined, '240', 1), 'MoneyFlow[1]|240');
// The parameter suffix replaced a Bollinger-only special case; its keys must not have moved.
assert.equal(scannerIndicatorColumn('bollingerBands', '20', undefined, 0, 'upper'), 'BB.upper');
assert.equal(scannerIndicatorColumn('bollingerBands', '50', undefined, 0, 'upper'), 'BB.upper_50');
assert.equal(scannerIndicatorColumn('bollingerBands', '50', '1W', 1, 'lower'), 'BB.lower_50[1]|1W');

{
  const oscillatorRow: ScannerRow = {
    id: 'STOCK:OSC',
    symbol: 'OSC',
    name: 'Oscillator Test',
    assetGroup: 'stocks',
    venue: 'stocks',
    market: 'NASDAQ',
    currency: 'USD',
    price: 100,
    change: 1,
    changePercent: 1,
    high: 101,
    low: 99,
    volume: 1_000_000,
    quoteVolume: 100_000_000,
    technicals: {
      'Stoch.K_14_1_3': 85,
      'Stoch.D_14_1_3': 78,
      'Stoch.K_14_1_3[1]': 74,
      'Stoch.D_14_1_3[1]': 81,
      'Stoch.K_5_3_3': 12,
      'Stoch.K_5_3_3[1]': 25,
      'Stoch.RSI.K': 15,
      'Stoch.RSI.D': 24,
      'Stoch.RSI.K[1]': 31,
      'Stoch.RSI.D[1]': 26,
      MoneyFlow: 92,
      'MoneyFlow[1]': 88,
    },
  };
  const matches = (filter: ScannerFieldFilter) => matchesScannerFieldFilter(oscillatorRow, filter);

  // Every filter the three preset lists produce must be a filter the validator accepts and the
  // matcher can answer, so the one-tap rules and the manual editor cannot diverge.
  const presets: Array<[string, ScannerFieldFilter, boolean]> = [
    ['%K above 80', { field: 'stochastic', line: 'k', operator: 'gt', value: '80' }, true],
    ['%D above 80', { field: 'stochastic', line: 'd', operator: 'gt', value: '80' }, false],
    // 74 -> 85 never touches 80 downwards, but 81 -> 78 does on the %D.
    ['%K crosses down 80', { field: 'stochastic', line: 'k', operator: 'crossesDown', value: '80' }, false],
    ['%D crosses down 80', { field: 'stochastic', line: 'd', operator: 'crossesDown', value: '80' }, true],
    // %K went from below %D (74 < 81) to above it (85 > 78): the bullish crossover.
    ['%K crosses up %D', { field: 'stochastic', line: 'k', operator: 'crossesUp', value: '', target: 'stochastic', targetLine: 'd' }, true],
    ['%K crosses down %D', { field: 'stochastic', line: 'k', operator: 'crossesDown', value: '', target: 'stochastic', targetLine: 'd' }, false],
    ['%K crosses up 20', { field: 'stochastic', line: 'k', operator: 'crossesUp', value: '20' }, false],
    ['%K below 20', { field: 'stochastic', line: 'k', operator: 'lt', value: '20' }, false],
    ['%D below 20', { field: 'stochastic', line: 'd', operator: 'lt', value: '20' }, false],
    // The 5,3,3 set reads its own column, which is the whole point of the parameter suffix.
    ['5,3,3 %K below 20', { field: 'stochastic', length: '5,3,3', line: 'k', operator: 'lt', value: '20' }, true],
    // 25 -> 12 on the 5,3,3 set, while the default set never leaves the eighties.
    ['5,3,3 %K crosses down 20', { field: 'stochastic', length: '5,3,3', line: 'k', operator: 'crossesDown', value: '20' }, true],
    ['14,1,3 %K crosses down 20', { field: 'stochastic', line: 'k', operator: 'crossesDown', value: '20' }, false],
    ['K above 80', { field: 'stochasticRsi', line: 'srK', operator: 'gt', value: '80' }, false],
    ['K below 20', { field: 'stochasticRsi', line: 'srK', operator: 'lt', value: '20' }, true],
    ['D below 20', { field: 'stochasticRsi', line: 'srD', operator: 'lt', value: '20' }, false],
    // 31 > 26 then 15 < 24: the bearish crossover.
    ['K crosses down D', { field: 'stochasticRsi', line: 'srK', operator: 'crossesDown', value: '', target: 'stochasticRsi', targetLine: 'srD' }, true],
    ['K crosses up D', { field: 'stochasticRsi', line: 'srK', operator: 'crossesUp', value: '', target: 'stochasticRsi', targetLine: 'srD' }, false],
    ['MFI above 90', { field: 'mfi', operator: 'gt', value: '90' }, true],
    ['MFI above 80', { field: 'mfi', operator: 'gt', value: '80' }, true],
    ['MFI below 30', { field: 'mfi', operator: 'lt', value: '30' }, false],
    ['MFI crosses up 90', { field: 'mfi', operator: 'crossesUp', value: '90' }, true],
    ['MFI between 90 and 95', { field: 'mfi', operator: 'between', value: '90', valueTo: '95' }, true],
    ['MFI outside 90 and 95', { field: 'mfi', operator: 'outside', value: '90', valueTo: '95' }, false],
  ];
  for (const [label, filter, expected] of presets) {
    assert.ok(isScannerFieldFilter(filter), `${label} must validate`);
    assert.equal(isScannerFieldFilterActive(filter), true, `${label} must be an active condition`);
    assert.equal(matches(filter), expected, label);
  }

  // A row that has not been refreshed since these metrics were added has no key to read, and
  // must not match rather than matching on a missing number.
  const staleRow: ScannerRow = { ...oscillatorRow, technicals: {} };
  for (const [label, filter] of presets) {
    assert.equal(
      matchesScannerFieldFilter(staleRow, filter),
      false,
      `${label} must not match a row without the metric`,
    );
  }

  // The two plots and the two input sets are separate conditions, so a screen can hold both.
  const identities = new Set(
    presets.map(([, filter]) => scannerFilterIdentity(filter)),
  );
  assert.equal(identities.has(scannerFilterIdentity(presets[0][1])), true);
  assert.notEqual(
    scannerFilterIdentity({ field: 'stochastic', line: 'k', operator: 'gt', value: '80' }),
    scannerFilterIdentity({ field: 'stochastic', line: 'd', operator: 'gt', value: '80' }),
  );
  assert.notEqual(
    scannerFilterIdentity({ field: 'stochastic', line: 'k', operator: 'gt', value: '80' }),
    scannerFilterIdentity({ field: 'stochastic', length: '5,3,3', line: 'k', operator: 'gt', value: '80' }),
  );
  // The bare column is a served set of its own, so it is a distinct chip from the default too.
  assert.notEqual(
    scannerFilterIdentity({ field: 'stochastic', line: 'k', operator: 'gt', value: '80' }),
    scannerFilterIdentity({ field: 'stochastic', length: '14,3,3', line: 'k', operator: 'gt', value: '80' }),
  );

  // A cross fetches the previous bar too, and a target fetches both of its own.
  assert.deepEqual(
    collectScannerIndicatorColumns([
      { field: 'stochastic', line: 'k', operator: 'crossesUp', value: '', target: 'stochastic', targetLine: 'd' },
    ]),
    ['Stoch.K_14_1_3', 'Stoch.K_14_1_3[1]', 'Stoch.D_14_1_3', 'Stoch.D_14_1_3[1]'],
  );
  assert.deepEqual(
    collectScannerIndicatorColumns([{ field: 'mfi', operator: 'gt', value: '80', timeframe: '1W' }]),
    ['MoneyFlow|1W'],
  );

  // A plot that does not belong to the field, and a parameter set that is not served, are both
  // rejected rather than silently falling back to the default column.
  assert.equal(isScannerFieldFilter({ field: 'stochastic', line: 'srK', operator: 'gt', value: '80' }), false);
  assert.equal(isScannerFieldFilter({ field: 'stochasticRsi', line: 'k', operator: 'gt', value: '80' }), false);
  assert.equal(isScannerFieldFilter({ field: 'mfi', line: 'k', operator: 'gt', value: '80' }), false);
  assert.equal(isScannerFieldFilter({ field: 'stochastic', length: '9,3,3', operator: 'gt', value: '80' }), false);
  assert.equal(isScannerFieldFilter({ field: 'stochasticRsi', length: '14', operator: 'gt', value: '80' }), false);
  assert.equal(isScannerFieldFilter({ field: 'mfi', length: '14', operator: 'gt', value: '80' }), false);
  // Cross-field targets are not on offer either.
  assert.equal(
    isScannerFieldFilter({ field: 'mfi', operator: 'gt', value: '', target: 'stochastic' }),
    false,
  );
}

console.log('Stochastic, Stochastic RSI and Money Flow Index filters passed');

// ---------------------------------------------------------------------------
// Commodity Channel Index, Directional Movement Index, and the Average Directional Index
// as a comparison target.
//
// Pinned against a capture of TradingView's live "+ Add filter" dialog (2026-09-06,
// `Screen Recording 2026-09-06 at 13.27.11.mov`): the stated parameters, the plots, the
// conditions, the target lists and the one-tap rules are what the reference screener offers.
// ---------------------------------------------------------------------------

// Both state one period rather than offering a grid, exactly as the reference prints them as
// plain text beside the interval.
assert.deepEqual(SCANNER_INDICATOR_LENGTHS.cci, []);
assert.deepEqual(SCANNER_INDICATOR_LENGTHS.dmi, []);
assert.deepEqual(SCANNER_TARGET_LENGTHS.cci, ['20']);
assert.deepEqual(SCANNER_TARGET_LENGTHS.dmi, ['14']);
// The average shares the directional index's period because it is smoothed from it.
assert.deepEqual(SCANNER_TARGET_LENGTHS.adx, ['14']);
assert.equal(scannerTargetDefaultLength('cci'), '20');
assert.equal(scannerTargetDefaultLength('dmi'), '14');
assert.equal(scannerTargetDefaultLength('adx'), '14');

// Two plots on the directional index, spelled the reference's way; the index itself plots one
// line, so its editor has no Plot row at all.
assert.deepEqual(SCANNER_INDICATOR_LINES.dmi, ['plusDi', 'minusDi']);
assert.deepEqual(SCANNER_TARGET_LINES.dmi, ['plusDi', 'minusDi']);
assert.equal(SCANNER_INDICATOR_LINES.cci, undefined);
assert.equal(SCANNER_TARGET_LINES.cci, undefined);
assert.equal(SCANNER_TARGET_LINES.adx, undefined);

// The target lists the reference offers, in its order. The directional index is the only filter
// that reaches a second indicator, and it reaches the average it feeds.
assert.deepEqual(scannerFilterTargetsFor('cci'), ['value', 'cci']);
assert.deepEqual(scannerFilterTargetsFor('dmi'), ['value', 'adx', 'dmi']);

// The twelve conditions, in the reference's order — the list every comparable indicator shares.
for (const field of ['cci', 'dmi'] as const) {
  assert.deepEqual(scannerFilterOperatorsFor(field), [
    'gt', 'gte', 'lt', 'lte', 'crosses', 'crossesUp', 'crossesDown',
    'between', 'outside', 'eq', 'abovePercent', 'belowPercent',
  ]);
}
// The average is reachable as a target but its own filter is still a plain number, because the
// recording never opens its panel and widening it would be invention.
assert.deepEqual(scannerFilterOperatorsFor('adx'), ['gt', 'gte', 'lt', 'lte', 'eq', 'between']);
assert.equal(isScannerFieldFilter({ field: 'adx', operator: 'gt', value: '', target: 'adx' }), false);
assert.equal(isScannerFieldFilter({ field: 'adx', operator: 'crossesUp', value: '20' }), false);

// The column keys are TradingView's own, verbatim, so a stored value means what a reader
// comparing it against a TradingView scan expects. Verified against a live scan on 2026-09-06:
// AAPL `CCI20` 103.8237, `ADX+DI` 25.3591, `ADX-DI` 20.7548, `ADX` 14.8499.
assert.equal(scannerIndicatorColumn('cci'), 'CCI20');
assert.equal(scannerIndicatorColumn('cci', undefined, '1W', 1), 'CCI20[1]|1W');
assert.equal(scannerIndicatorColumn('dmi', undefined, undefined, 0, 'plusDi'), 'ADX+DI');
assert.equal(scannerIndicatorColumn('dmi', undefined, undefined, 0, 'minusDi'), 'ADX-DI');
assert.equal(scannerIndicatorColumn('dmi', undefined, '240', 1, 'minusDi'), 'ADX-DI[1]|240');
// No plot named falls back to the first, which is the positive line the presets all read.
assert.equal(scannerIndicatorColumn('dmi'), 'ADX+DI');
// A stated period is decoration on the target row, never part of the key.
assert.equal(scannerIndicatorColumn('cci', '20'), 'CCI20');
assert.equal(scannerIndicatorColumn('adx', '14'), 'ADX');

{
  const baseRow: Omit<ScannerRow, 'technicals'> = {
    id: 'STOCK:DIR',
    symbol: 'DIR',
    name: 'Directional Test',
    assetGroup: 'stocks',
    venue: 'stocks',
    market: 'NASDAQ',
    currency: 'USD',
    price: 100,
    change: 1,
    changePercent: 1,
    high: 101,
    low: 99,
    volume: 1_000_000,
    quoteVolume: 100_000_000,
  };
  const rowWith = (technicals: Record<string, number>): ScannerRow => ({ ...baseRow, technicals });

  // The six one-tap Commodity channel index rules, as filters, in the reference's order.
  const cciPresets: Array<[string, ScannerFieldFilter]> = [
    ['above-100', { field: 'cci', operator: 'gt', value: '100' }],
    ['crosses-down-100', { field: 'cci', operator: 'crossesDown', value: '100' }],
    ['crosses-down-0', { field: 'cci', operator: 'crossesDown', value: '0' }],
    ['crosses-up-0', { field: 'cci', operator: 'crossesUp', value: '0' }],
    ['crosses-up-minus-100', { field: 'cci', operator: 'crossesUp', value: '-100' }],
    ['below-minus-100', { field: 'cci', operator: 'lt', value: '-100' }],
  ];
  // One row per shape of move, naming exactly which rules it must trip. An unbounded index has
  // no ceiling to bump against, so the interesting cases are the two bands and the zero line.
  const cciCases: Array<[string, number, number, string[]]> = [
    ['deep in overbought', 120, 95, ['above-100']],
    ['leaving overbought', 60, 130, ['crosses-down-100']],
    ['losing the zero line into oversold', -130, 40, ['crosses-down-0', 'below-minus-100']],
    ['reclaiming the zero line', 30, -20, ['crosses-up-0']],
    ['leaving oversold', -40, -160, ['crosses-up-minus-100']],
  ];
  for (const [label, current, previous, expected] of cciCases) {
    const row = rowWith({ CCI20: current, 'CCI20[1]': previous });
    for (const [id, filter] of cciPresets) {
      assert.ok(isScannerFieldFilter(filter), `${id} must validate`);
      assert.equal(isScannerFieldFilterActive(filter), true, `${id} must be an active condition`);
      assert.equal(
        matchesScannerFieldFilter(row, filter),
        expected.includes(id),
        `${label}: ${id}`,
      );
    }
  }

  // The four one-tap Directional movement index rules. Every one compares the two plots, which
  // is why each carries a target rather than a typed number.
  const dmiPresets: Array<[string, ScannerFieldFilter]> = [
    ['positive-above-negative', { field: 'dmi', line: 'plusDi', operator: 'gt', value: '', target: 'dmi', targetLine: 'minusDi' }],
    ['positive-crosses-up-negative', { field: 'dmi', line: 'plusDi', operator: 'crossesUp', value: '', target: 'dmi', targetLine: 'minusDi' }],
    ['positive-crosses-down-negative', { field: 'dmi', line: 'plusDi', operator: 'crossesDown', value: '', target: 'dmi', targetLine: 'minusDi' }],
    ['positive-below-negative', { field: 'dmi', line: 'plusDi', operator: 'lt', value: '', target: 'dmi', targetLine: 'minusDi' }],
  ];
  const dmiCases: Array<[string, Record<string, number>, string[]]> = [
    [
      'bullish crossover',
      { 'ADX+DI': 30, 'ADX-DI': 15, 'ADX+DI[1]': 18, 'ADX-DI[1]': 22 },
      ['positive-above-negative', 'positive-crosses-up-negative'],
    ],
    [
      'bearish crossover',
      { 'ADX+DI': 14, 'ADX-DI': 25, 'ADX+DI[1]': 26, 'ADX-DI[1]': 19 },
      ['positive-below-negative', 'positive-crosses-down-negative'],
    ],
    [
      'a bias already established, with no crossing bar',
      { 'ADX+DI': 31, 'ADX-DI': 12, 'ADX+DI[1]': 29, 'ADX-DI[1]': 14 },
      ['positive-above-negative'],
    ],
  ];
  for (const [label, technicals, expected] of dmiCases) {
    const row = rowWith(technicals);
    for (const [id, filter] of dmiPresets) {
      assert.ok(isScannerFieldFilter(filter), `${id} must validate`);
      assert.equal(isScannerFieldFilterActive(filter), true, `${id} must be an active condition`);
      assert.equal(matchesScannerFieldFilter(row, filter), expected.includes(id), `${label}: ${id}`);
    }
  }

  // The comparison the recording's own chip reads: `DMI, 14, Positive ≥ ADX, 14`. It is the one
  // question the directional pair could never answer before, because the average it is smoothed
  // from was a filter and not a target.
  const positiveAgainstAverage: ScannerFieldFilter = {
    field: 'dmi', line: 'plusDi', operator: 'gte', value: '', target: 'adx', targetLength: '14',
  };
  assert.ok(isScannerFieldFilter(positiveAgainstAverage));
  assert.equal(scannerFilterTargetColumn(positiveAgainstAverage), 'ADX');
  assert.equal(
    matchesScannerFieldFilter(rowWith({ 'ADX+DI': 30, ADX: 27 }), positiveAgainstAverage),
    true,
  );
  assert.equal(
    matchesScannerFieldFilter(rowWith({ 'ADX+DI': 22, ADX: 27 }), positiveAgainstAverage),
    false,
  );
  // Either side may sit on its own interval, which is what the target's own timeframe control is
  // for; the column names follow.
  assert.equal(
    scannerFilterTargetColumn({ ...positiveAgainstAverage, targetTimeframe: '1W' }),
    'ADX|1W',
  );
  assert.equal(
    scannerFilterTargetColumn({
      field: 'dmi', line: 'plusDi', operator: 'gt', value: '',
      target: 'dmi', targetLine: 'minusDi', targetTimeframe: '1W',
    }),
    'ADX-DI|1W',
  );
  // A cross fetches the previous bar of both sides.
  assert.deepEqual(
    collectScannerIndicatorColumns([
      { field: 'dmi', line: 'plusDi', operator: 'crossesUp', value: '', target: 'adx' },
    ]),
    ['ADX+DI', 'ADX+DI[1]', 'ADX', 'ADX[1]'],
  );
  assert.deepEqual(
    collectScannerIndicatorColumns([{ field: 'cci', operator: 'gt', value: '100', timeframe: '1W' }]),
    ['CCI20|1W'],
  );

  // A row not yet rewritten by the worker has no key to read, and must not match rather than
  // matching on a missing number.
  const stale = rowWith({});
  for (const [id, filter] of [...cciPresets, ...dmiPresets, ['dmi-vs-adx', positiveAgainstAverage] as const]) {
    assert.equal(matchesScannerFieldFilter(stale, filter), false, `${id} must not match a stale row`);
  }

  // The two plots are separate conditions, so a screen can hold both at once.
  assert.notEqual(
    scannerFilterIdentity({ field: 'dmi', line: 'plusDi', operator: 'gt', value: '20' }),
    scannerFilterIdentity({ field: 'dmi', line: 'minusDi', operator: 'gt', value: '20' }),
  );

  // Parameters the panel never offers are rejected rather than silently falling back.
  assert.equal(isScannerFieldFilter({ field: 'cci', line: 'plusDi', operator: 'gt', value: '100' }), false);
  assert.equal(isScannerFieldFilter({ field: 'dmi', line: 'k', operator: 'gt', value: '20' }), false);
  assert.equal(isScannerFieldFilter({ field: 'cci', length: '20', operator: 'gt', value: '100' }), false);
  assert.equal(isScannerFieldFilter({ field: 'dmi', length: '14', operator: 'gt', value: '20' }), false);
  // Cross-field targets are not on offer: an index has no business reading a directional line.
  assert.equal(isScannerFieldFilter({ field: 'cci', operator: 'gt', value: '', target: 'dmi' }), false);
  assert.equal(isScannerFieldFilter({ field: 'cci', operator: 'gt', value: '', target: 'adx' }), false);
  // The average carries no plot, so naming one is a rejection rather than a silent fallback.
  assert.equal(
    isScannerFieldFilter({ field: 'dmi', line: 'plusDi', operator: 'gt', value: '', target: 'adx', targetLine: 'plusDi' }),
    false,
  );
  // And the only period each target is served at is the only one it accepts.
  assert.equal(
    isScannerFieldFilter({ field: 'dmi', line: 'plusDi', operator: 'gt', value: '', target: 'adx', targetLength: '20' }),
    false,
  );
}

console.log('Commodity Channel Index, Directional Movement Index and ADX-target filters passed');

{
  // The scan reads a condition it cannot parse as inactive, and an inactive filter passes every
  // row. A Between whose To does not parse passes none, and a percentage band's is open-ended.
  const unreadableMarketCap: ScannerFieldFilter = { field: 'marketCap', operator: 'gt', value: '1C' };
  assert.equal(rows.every((row) => matchesScannerFieldFilter(row, unreadableMarketCap)), true);

  const NUMBER = 'Use digits with an optional K, M, B or T suffix, such as 2.5B.';
  const refusal = (params: Record<string, string>): string | null => {
    try {
      parseScannerSearchParams(new URLSearchParams(params));
      return null;
    } catch (error) {
      assert.ok(error instanceof ScannerQueryError, String(error));
      return error.message;
    }
  };
  const withFilters = (...filters: unknown[]) => ({ filters: JSON.stringify(filters) });
  const percentBand = {
    field: 'sma',
    operator: 'abovePercent',
    value: '10',
    target: 'price',
    length: '50',
  };
  const slopeOnly = {
    field: 'sma',
    operator: 'gt',
    value: '',
    length: '50',
    slopeLookback: '5',
    slopeOperator: 'gt',
  };

  for (const [params, message] of [
    [
      withFilters(unreadableMarketCap),
      `filters[0] has no active condition: value "1C" is not a number. ${NUMBER}`,
    ],
    [
      withFilters({ field: 'marketCap', operator: 'between', value: '1B', valueTo: '1C' }),
      'filters[0].valueTo is required for between and must be a valid bound.',
    ],
    [
      withFilters({ field: 'marketCap', operator: 'between', value: '1B' }),
      'filters[0].valueTo is required for between and must be a valid bound.',
    ],
    [
      withFilters({ field: 'sma', operator: 'outside', value: '100', valueTo: '1C', length: '50' }),
      'filters[0].valueTo is required for outside and must be a valid bound.',
    ],
    [
      withFilters({ ...percentBand, valueTo: '20C' }),
      'filters[0].valueTo "20C" is not a number. Leave it empty for an open-ended band.',
    ],
    [
      withFilters({ field: 'earningsNextDate', operator: 'gte', value: '2026-13-45' }),
      'filters[0] has no active condition: value "2026-13-45" is not a date.',
    ],
    [
      withFilters({ field: 'rsi', operator: 'gte', value: '' }),
      'filters[0] has no active condition. Provide a valid value or slope condition.',
    ],
    // The slope alone would be screened, and the typed value silently ignored.
    [
      withFilters({ ...slopeOnly, value: '1C' }),
      `filters[0] has no active condition: value "1C" is not a number. ${NUMBER}`,
    ],
    // The position is the one the caller sent.
    [
      withFilters({ field: 'price', operator: 'gte', value: '5' }, unreadableMarketCap),
      `filters[1] has no active condition: value "1C" is not a number. ${NUMBER}`,
    ],
    [{ filters: '[{"field":' }, 'filters must be a JSON array of filter objects.'],
    [{ filters: '{"field":"price"}' }, 'filters must be a JSON array of filter objects.'],
    [
      withFilters({ field: 'price', operator: 'greaterThan', value: '5' }),
      'filters[0] is not a valid scanner filter. Check its field, operator and settings.',
    ],
    [{ minPrice: '5C' }, `minPrice "5C" is not a number. ${NUMBER}`],
    [{ maxVolume: 'lots' }, `maxVolume "lots" is not a number. ${NUMBER}`],
  ] as const) {
    assert.equal(refusal(params), message, JSON.stringify(params));
  }

  for (const params of [
    {},
    { filters: '' },
    { minPrice: '', maxPrice: ' ', minChange: '2', minVolume: '1.5M' },
    withFilters({ field: 'marketCap', operator: 'between', value: '1B', valueTo: '10B' }),
    withFilters({ field: 'earningsNextDate', operator: 'between', value: '2026-01-01', valueTo: '2026-02-01' }),
    // An empty upper bound is the documented open-ended band.
    withFilters({ ...percentBand, valueTo: '' }),
    withFilters({ ...percentBand, valueTo: '20' }),
    withFilters(slopeOnly),
    withFilters({ field: 'analystRating', operator: 'missing', value: '' }),
    withFilters({ field: 'sector', operator: 'is', value: '', values: ['Finance'] }),
  ]) {
    assert.equal(refusal(params), null, JSON.stringify(params));
  }

  // The scanner service and the export route check a saved filter state with the same rules.
  assert.equal(scannerFilterStateError(DEFAULT_SCANNER_FILTERS), null);
  assert.equal(
    scannerFilterStateError({ ...DEFAULT_SCANNER_FILTERS, fieldFilters: [unreadableMarketCap] }),
    `filters[0] has no active condition: value "1C" is not a number. ${NUMBER}`,
  );
  assert.equal(
    scannerFilterStateError({ ...DEFAULT_SCANNER_FILTERS, minChange: '2%' }),
    `minChange "2%" is not a number. ${NUMBER}`,
  );
  assert.equal(scannerFieldFilterError({ field: 'price', operator: 'gte', value: '5' }, 'x'), null);

  // A saved screen loads without what the scan would refuse, and names what was taken out.
  const readablePrice: ScannerFieldFilter = { field: 'price', operator: 'gte', value: '5' };
  const weeklyChange: ScannerFieldFilter = {
    field: 'changePercent',
    operator: 'between',
    value: '1',
    valueTo: '1C',
    timeframe: '1W',
  };
  const saved = {
    ...DEFAULT_SCANNER_FILTERS,
    minPrice: '5C',
    fieldFilters: [unreadableMarketCap, readablePrice, weeklyChange],
    // Valid as saved, since the weekly chip is active; it goes with the chip.
    sort: 'change|1W',
  };
  assert.equal(isScannerFilterState(saved), true, 'such a screen still loads from storage');
  const repaired = dropUnreadableScannerFilters(saved);
  assert.deepEqual(repaired.droppedFilters, [unreadableMarketCap, weeklyChange]);
  assert.deepEqual(repaired.clearedBounds, ['minPrice']);
  assert.deepEqual(repaired.filters.fieldFilters, [readablePrice]);
  assert.equal(repaired.filters.minPrice, '');
  assert.equal(repaired.filters.sort, 'quoteVolume');
  assert.equal(scannerFilterStateError(repaired.filters), null);
  const untouched = { ...DEFAULT_SCANNER_FILTERS, fieldFilters: [readablePrice] };
  assert.equal(dropUnreadableScannerFilters(untouched).filters, untouched);
}

console.log('Unreadable scanner conditions are refused at the request boundary');
