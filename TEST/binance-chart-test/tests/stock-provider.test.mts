import assert from 'node:assert/strict';
import {
  ALPACA_HISTORY_START_MS,
  fetchAlpacaIntradayCandles,
  fetchYahooChartData,
  isValidStockSymbol,
  parseTradingViewSearchLogoUrls,
  supportsAlpacaIntradayHistory,
  TRADINGVIEW_STOCK_SCAN_URL,
} from '../app/api/stocks/_lib.ts';

const originalFetch = globalThis.fetch;
const originalAlpacaApiKey = process.env.ALPACA_API_KEY;
const originalAlpacaSecretKey = process.env.ALPACA_SECRET_KEY;
const requestedUrls: string[] = [];
const firstTime = Math.floor(Date.UTC(2026, 0, 2, 0, 0) / 1000);

globalThis.fetch = async (input) => {
  const requestUrl = String(input);
  requestedUrls.push(requestUrl);
  if (requestUrl.startsWith('https://data.alpaca.markets/')) {
    const pageToken = new URL(requestUrl).searchParams.get('page_token');
    return new Response(
      JSON.stringify({
        bars: pageToken
          ? [{ t: '2024-01-01T15:00:00Z', o: 98, h: 101, l: 97, c: 100, v: 5 }]
          : [
              { t: '2024-01-03T15:00:00Z', o: 102, h: 106, l: 101, c: 105, v: 20 },
              { t: '2024-01-02T15:00:00Z', o: 100, h: 104, l: 99, c: 102, v: 10 },
            ],
        next_page_token: pageToken ? null : 'older-page',
        symbol: 'AAPL',
      }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    );
  }

  return new Response(
    JSON.stringify({
      chart: {
        result: [
          {
            meta: { regularMarketPrice: 103 },
            timestamp: [firstTime, firstTime + 60 * 60],
            indicators: {
              quote: [
                {
                  open: [100, 102],
                  high: [104, 105],
                  low: [99, 101],
                  close: [102, 103],
                  volume: [10, 20],
                },
              ],
            },
          },
        ],
      },
    }),
    { status: 200, headers: { 'content-type': 'application/json' } },
  );
};

try {
  process.env.ALPACA_API_KEY = 'test-key';
  process.env.ALPACA_SECRET_KEY = 'test-secret';
  assert.equal(isValidStockSymbol('^GSPC'), true);
  assert.equal(isValidStockSymbol('000001.SS'), true);
  assert.equal(isValidStockSymbol('^GSPC/../../etc'), false);
  assert.equal(supportsAlpacaIntradayHistory('AAPL', '30m'), true);
  assert.equal(supportsAlpacaIntradayHistory('^GSPC', '30m'), false);
  assert.equal(supportsAlpacaIntradayHistory('AAPL', '1d'), false);
  assert.equal(TRADINGVIEW_STOCK_SCAN_URL, 'https://scanner.tradingview.com/global/scan');
  assert.deepEqual(
    parseTradingViewSearchLogoUrls(
      {
        data: [
          { s: 'NASDAQ:AAPL', d: ['AAPL', 'apple'] },
          { s: 'NYSE:APLE', d: ['APLE', 'apple-hospitality-reit'] },
          { s: 'XETR:APC', d: ['APC', 'apple'] },
          { s: 'SIX:AAPL', d: ['AAPL', 'apple'] },
          { s: 'TSE:2788', d: ['2788', 'apple-international-co-ltd'] },
          { s: 'FWB:D90', d: ['D90', 'apple-international-co-ltd'] },
          { s: 'BCBA:AAPLC', d: ['AAPLC', 'apple'] },
          { s: 'NASDAQ:BAD', d: ['BAD', '../unsafe'] },
          { s: 'NASDAQ:OTHER', d: ['OTHER', 'other'] },
        ],
      },
      [
        { symbol: 'AAPL', name: 'Apple Inc.', exchange: 'NASDAQ', kind: 'stock' },
        { symbol: 'APLE', name: 'Apple Hospitality REIT', exchange: 'NYSE', kind: 'stock' },
        { symbol: 'APC.DE', name: 'Apple Inc.', exchange: 'XETRA', kind: 'stock' },
        { symbol: 'AAPL.SW', name: 'Apple Inc.', exchange: 'Swiss', kind: 'stock' },
        { symbol: '2788.T', name: 'Apple International', exchange: 'Tokyo Stock Exchange', kind: 'stock' },
        { symbol: 'D90.F', name: 'Apple International', exchange: 'Frankfurt', kind: 'stock' },
        { symbol: 'AAPLC.BA', name: 'Apple Inc.', exchange: 'Buenos Aires', kind: 'stock' },
        { symbol: '^GSPC', name: 'S&P 500', exchange: 'SNP', kind: 'index' },
      ],
    ),
    {
      AAPL: 'https://s3-symbol-logo.tradingview.com/apple--big.svg',
      'AAPL.SW': 'https://s3-symbol-logo.tradingview.com/apple--big.svg',
      'AAPLC.BA': 'https://s3-symbol-logo.tradingview.com/apple--big.svg',
      APLE: 'https://s3-symbol-logo.tradingview.com/apple-hospitality-reit--big.svg',
      'APC.DE': 'https://s3-symbol-logo.tradingview.com/apple--big.svg',
      '2788.T': 'https://s3-symbol-logo.tradingview.com/apple-international-co-ltd--big.svg',
      'D90.F': 'https://s3-symbol-logo.tradingview.com/apple-international-co-ltd--big.svg',
    },
  );

  const alpacaCandles = await fetchAlpacaIntradayCandles('aapl', '30m', Date.UTC(2024, 1, 1), 3);
  assert.deepEqual(alpacaCandles, [
    {
      time: Date.parse('2024-01-01T15:00:00Z'),
      open: 98,
      high: 101,
      low: 97,
      close: 100,
      volume: 5,
    },
    {
      time: Date.parse('2024-01-02T15:00:00Z'),
      open: 100,
      high: 104,
      low: 99,
      close: 102,
      volume: 10,
    },
    {
      time: Date.parse('2024-01-03T15:00:00Z'),
      open: 102,
      high: 106,
      low: 101,
      close: 105,
      volume: 20,
    },
  ]);
  assert.match(requestedUrls[0]!, /\/v2\/stocks\/AAPL\/bars\?/);
  assert.match(requestedUrls[0]!, /timeframe=30Min/);
  assert.match(requestedUrls[0]!, /feed=iex/);
  assert.match(requestedUrls[0]!, /sort=desc/);
  assert.match(requestedUrls[1]!, /page_token=older-page/);
  assert.deepEqual(await fetchAlpacaIntradayCandles('AAPL', '30m', ALPACA_HISTORY_START_MS), []);

  const data = await fetchYahooChartData('aapl', '4h', Date.UTC(2026, 0, 3), Date.UTC(2026, 0, 1));

  assert.equal(requestedUrls.length, 3);
  assert.match(requestedUrls[2]!, /\/AAPL\?/);
  assert.match(requestedUrls[2]!, /interval=60m/);
  assert.deepEqual(data.candles, [
    {
      time: Date.UTC(2026, 0, 2),
      open: 100,
      high: 105,
      low: 99,
      close: 103,
      volume: 30,
    },
  ]);
  assert.equal(data.meta.regularMarketPrice, 103);
  console.log('Yahoo stock provider parsing passed');
} finally {
  globalThis.fetch = originalFetch;
  if (originalAlpacaApiKey === undefined) delete process.env.ALPACA_API_KEY;
  else process.env.ALPACA_API_KEY = originalAlpacaApiKey;
  if (originalAlpacaSecretKey === undefined) delete process.env.ALPACA_SECRET_KEY;
  else process.env.ALPACA_SECRET_KEY = originalAlpacaSecretKey;
}
