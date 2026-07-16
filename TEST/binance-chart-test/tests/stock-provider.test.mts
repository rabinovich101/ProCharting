import assert from 'node:assert/strict';
import {
  fetchYahooChartData,
  isValidStockSymbol,
  parseTradingViewSearchLogoUrls,
} from '../app/api/stocks/_lib';

const originalFetch = globalThis.fetch;
const requestedUrls: string[] = [];
const firstTime = Math.floor(Date.UTC(2026, 0, 2, 0, 0) / 1000);

globalThis.fetch = async (input) => {
  requestedUrls.push(String(input));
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
  assert.equal(isValidStockSymbol('^GSPC'), true);
  assert.equal(isValidStockSymbol('000001.SS'), true);
  assert.equal(isValidStockSymbol('^GSPC/../../etc'), false);
  assert.deepEqual(
    parseTradingViewSearchLogoUrls(
      {
        data: [
          { s: 'NASDAQ:AAPL', d: ['AAPL', 'apple'] },
          { s: 'NYSE:APLE', d: ['APLE', 'apple-hospitality-reit'] },
          { s: 'NASDAQ:BAD', d: ['BAD', '../unsafe'] },
          { s: 'NASDAQ:OTHER', d: ['OTHER', 'other'] },
        ],
      },
      [
        { symbol: 'AAPL', name: 'Apple Inc.', exchange: 'NASDAQ', kind: 'stock' },
        { symbol: 'APLE', name: 'Apple Hospitality REIT', exchange: 'NYSE', kind: 'stock' },
        { symbol: '^GSPC', name: 'S&P 500', exchange: 'SNP', kind: 'index' },
      ],
    ),
    {
      AAPL: 'https://s3-symbol-logo.tradingview.com/apple--big.svg',
      APLE: 'https://s3-symbol-logo.tradingview.com/apple-hospitality-reit--big.svg',
    },
  );

  const data = await fetchYahooChartData('aapl', '4h', Date.UTC(2026, 0, 3), Date.UTC(2026, 0, 1));

  assert.equal(requestedUrls.length, 1);
  assert.match(requestedUrls[0]!, /\/AAPL\?/);
  assert.match(requestedUrls[0]!, /interval=60m/);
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
}
