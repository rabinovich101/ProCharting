import assert from 'node:assert/strict';

import {
  applyScannerQuery,
  isUsdEquivalentQuote,
  parseScannerNumber,
  parseScannerSearchParams,
  type ScannerRow,
} from '../lib/scanner';
import {
  normalizeTradingViewStockRows,
  TRADINGVIEW_STOCK_COLUMNS,
} from '../lib/scannerTradingView';
import {
  getAssetIconFallback,
  getAssetIconUrl,
  getTradingViewAssetIconUrl,
} from '../lib/assetIcons';

const tradingViewFields = (
  values: Partial<Record<(typeof TRADINGVIEW_STOCK_COLUMNS)[number], unknown>>,
) => TRADINGVIEW_STOCK_COLUMNS.map((column) => values[column] ?? null);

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

const tradingViewRows = normalizeTradingViewStockRows({
  totalCount: 3,
  data: [
    {
      s: 'NASDAQ:NVDA',
      d: tradingViewFields({
        name: 'NVDA',
        description: 'NVIDIA Corporation',
        type: 'stock',
        subtype: 'common',
        exchange: 'NASDAQ',
        currency: 'USD',
        close: 211.8,
        change: 4.06,
        change_abs: 8.27,
        high: 212.55,
        low: 203.8,
        open: 205,
        volume: 124_378_464,
        'Value.Traded': 26_343_358_675.2,
        sector: 'Electronic Technology',
        logoid: 'nvidia',
        price_earnings_ttm: 45.6,
        RSI: 61.2,
        earnings_release_next_date: 1_786_752_000,
      }),
    },
    {
      s: 'NYSE:BRK.A',
      d: [
        'BRK.A',
        'Berkshire Hathaway Inc.',
        'stock',
        'common',
        'NYSE',
        'USD',
        737_000,
        -1.05,
        -7_820,
        744_000,
        735_000,
        99,
        72_963_000,
      ],
    },
    {
      s: 'NASDAQ:EMPTY',
      d: [
        'EMPTY',
        'No quote',
        'stock',
        'common',
        'NASDAQ',
        'USD',
        null,
        null,
        null,
        null,
        null,
        null,
        null,
      ],
    },
  ],
});
assert.equal(tradingViewRows.length, 2);
assert.equal(tradingViewRows[0]?.id, 'STOCK:NVDA');
assert.equal(tradingViewRows[0]?.quoteVolume, 26_343_358_675.2);
assert.equal(tradingViewRows[0]?.sector, 'Electronic Technology');
assert.equal(tradingViewRows[0]?.peRatio, 45.6);
assert.equal(tradingViewRows[0]?.rsi, 61.2);
assert.equal(tradingViewRows[0]?.earningsNextDate, 1_786_752_000_000);
assert.equal(tradingViewRows[0]?.iconUrl, 'https://s3-symbol-logo.tradingview.com/nvidia--big.svg');
assert.equal(tradingViewRows[1]?.id, 'STOCK:BRK-A');
assert.equal(tradingViewRows[1]?.symbol, 'BRK.A');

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
    marketCap: 3_100_000_000_000,
    sector: 'Technology Services',
    peRatio: 31.5,
    rsi: 48,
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
    marketCap: 4_200_000_000_000,
    sector: 'Electronic Technology',
    peRatio: 45.6,
    rsi: 61.2,
    earningsNextDate: Date.parse('2026-08-20'),
  },
];

const defaults = parseScannerSearchParams(new URLSearchParams());
assert.deepEqual(defaults.assetGroups, ['stocks']);
assert.equal(defaults.sort, 'quoteVolume');
assert.equal(defaults.limit, 50);

const combined = parseScannerSearchParams(
  new URLSearchParams({
    assets: 'stocks,spot,unknown',
    minChange: '2',
    sort: 'changePercent',
    direction: 'desc',
  }),
);
assert.deepEqual(combined.assetGroups, ['stocks', 'spot']);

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

const invalidDynamicFilters = parseScannerSearchParams(
  new URLSearchParams({
    filters: JSON.stringify([
      { field: 'notAField', operator: 'gt', value: '1' },
      { field: 'market', operator: 'gt', value: 'NASDAQ' },
    ]),
  }),
);
assert.deepEqual(invalidDynamicFilters.fieldFilters, []);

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

const searched = applyScannerQuery(rows, {
  ...defaults,
  assetGroups: ['stocks', 'spot'],
  query: 'apple',
  sort: 'symbol',
  direction: 'asc',
});
assert.equal(searched.total, 1);
assert.equal(searched.rows[0]?.id, 'STOCK:AAPL');

const paged = applyScannerQuery(rows, {
  ...defaults,
  limit: 1,
  offset: 1,
  sort: 'quoteVolume',
  direction: 'desc',
});
assert.equal(paged.total, 2);
assert.equal(paged.rows[0]?.symbol, 'AAPL');

console.log('Scanner query parsing, filtering, sorting, and pagination passed');
