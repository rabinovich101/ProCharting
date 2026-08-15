import assert from 'node:assert/strict';
import {
  ALPACA_HISTORY_START_MS,
  deriveMarketSessionQuote,
  fetchAlpacaIntradayCandles,
  fetchYahooChartData,
  getMarketSession,
  isExtendedHoursCandle,
  isValidStockSymbol,
  parseTradingViewSearchLogoUrls,
  supportsAlpacaIntradayHistory,
  TRADINGVIEW_STOCK_SCAN_URL,
  type StockCandle,
  type YahooChartData,
} from '../app/api/stocks/_lib.ts';
import {
  isStockLogoIdentityMatch,
  stockCompanyNamesMatch,
  stockSymbolsMatch,
} from '../lib/stockIdentity.ts';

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
  assert.equal(
    isStockLogoIdentityMatch(
      'https://static2.finnhub.io/file/publicdatany/finnhubimage/stock_logo/PSTG.png',
      'P',
      'Everpure Inc.',
    ),
    false,
  );
  assert.equal(
    isStockLogoIdentityMatch(
      'https://s3-symbol-logo.tradingview.com/at-and-t--big.svg',
      'T',
      'AT&T Inc.',
    ),
    true,
  );
  assert.equal(
    isStockLogoIdentityMatch(
      'https://s3-symbol-logo.tradingview.com/3m--big.svg',
      'MMM',
      '3M Company',
    ),
    true,
  );
  assert.equal(
    isStockLogoIdentityMatch(
      'https://s3-symbol-logo.tradingview.com/hp--big.svg',
      'HPQ',
      'HP Inc.',
    ),
    true,
  );
  assert.equal(
    isStockLogoIdentityMatch(
      'https://s3-symbol-logo.tradingview.com/exxon--big.svg',
      'XOM',
      'Exxonmobil Holdings Corporation',
    ),
    true,
  );
  assert.equal(
    isStockLogoIdentityMatch(
      'https://s3-symbol-logo.tradingview.com/procter-and-gamble--big.svg',
      'PG',
      'The Procter & Gamble Company',
    ),
    true,
  );
  assert.equal(
    isStockLogoIdentityMatch(
      'https://s3-symbol-logo.tradingview.com/ford--big.svg',
      'F',
      'Ford Motor Company',
    ),
    true,
  );
  assert.equal(
    isStockLogoIdentityMatch(
      'https://s3-symbol-logo.tradingview.com/unity--big.svg',
      'U',
      'Unity Software Inc.',
    ),
    true,
  );
  assert.equal(
    isStockLogoIdentityMatch('https://example.com/assets/logo.png', 'PNG', 'PNG Energy Inc.'),
    false,
  );
  assert.equal(stockCompanyNamesMatch('Everpure Inc. Class A', 'Everpure Inc'), true);
  assert.equal(stockCompanyNamesMatch('Everpure Inc.', 'Pandora Media, Inc.'), false);
  assert.equal(stockCompanyNamesMatch('AT&T Inc.', 'AT&T Corporation'), true);
  assert.equal(stockCompanyNamesMatch('3M Company', '3M Co.'), true);
  assert.equal(stockCompanyNamesMatch('HP Inc.', 'HP Incorporated'), true);
  assert.equal(
    stockCompanyNamesMatch('Exxonmobil Holdings Corporation', 'Exxon Mobil Corporation'),
    true,
  );
  assert.equal(stockSymbolsMatch('BRK.B', 'BRK-B'), true);
  assert.equal(stockSymbolsMatch('APC.DE', 'APC-DE'), false);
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
          { s: 'NYSE:P', d: ['P', 'pure-storage'] },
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
        { symbol: 'P', name: 'Everpure Inc.', exchange: 'NYSE', kind: 'stock' },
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

  // ----- market session + extended-hours quote (pre/post-market readout) -----
  // Windows mirror a US session: pre 09:00–13:30, regular 13:30–20:00, post 20:00–24:00 UTC.
  const preStart = Date.UTC(2026, 7, 5, 9);
  const regularStart = Date.UTC(2026, 7, 5, 13, 30);
  const regularEnd = Date.UTC(2026, 7, 5, 20);
  const postEnd = Date.UTC(2026, 7, 6);
  const windows = {
    pre: { start: preStart, end: regularStart },
    regular: { start: regularStart, end: regularEnd },
    post: { start: regularEnd, end: postEnd },
  };
  const candle = (time: number, close: number): StockCandle => ({
    time,
    open: close,
    high: close,
    low: close,
    close,
    volume: 1,
  });
  const sessionChart = (candles: StockCandle[], regularMarketPrice?: number): YahooChartData => ({
    candles,
    meta: { regularMarketPrice, hasPrePostMarketData: true, tradingWindows: windows },
  });

  assert.equal(getMarketSession(windows, Date.UTC(2026, 7, 5, 10)), 'pre');
  assert.equal(getMarketSession(windows, Date.UTC(2026, 7, 5, 15)), 'regular');
  assert.equal(getMarketSession(windows, Date.UTC(2026, 7, 5, 22)), 'post');
  assert.equal(getMarketSession(windows, Date.UTC(2026, 7, 5, 3)), 'closed');
  // Instruments Yahoo gives no windows for stay neutral instead of claiming "closed".
  assert.equal(getMarketSession(undefined, Date.UTC(2026, 7, 5, 3)), 'regular');

  assert.equal(isExtendedHoursCandle(candle(Date.UTC(2026, 7, 5, 10), 1), windows), true);
  assert.equal(isExtendedHoursCandle(candle(Date.UTC(2026, 7, 5, 15), 1), windows), false);
  assert.equal(isExtendedHoursCandle(candle(Date.UTC(2026, 7, 5, 21), 1), windows), true);
  // Yesterday's extended prints match on time of day, so a 24h poll cannot leak them
  // into the candle series just because Yahoo only reports today's boundaries.
  assert.equal(isExtendedHoursCandle(candle(Date.UTC(2026, 7, 4, 21), 1), windows), true);
  assert.equal(isExtendedHoursCandle(candle(Date.UTC(2026, 7, 4, 11), 1), windows), true);
  assert.equal(isExtendedHoursCandle(candle(Date.UTC(2026, 7, 4, 19, 59), 1), windows), false);

  // Pre-market: the change is quoted against the last regular close, not the bar open.
  const preQuote = deriveMarketSessionQuote(
    sessionChart(
      [candle(Date.UTC(2026, 7, 5, 9, 30), 311), candle(Date.UTC(2026, 7, 5, 10), 312.15)],
      309.38,
    ),
    Date.UTC(2026, 7, 5, 10, 1),
  );
  assert.equal(preQuote.session, 'pre');
  assert.equal(preQuote.extendedPrice, 312.15);
  assert.equal(Number(preQuote.extendedChange?.toFixed(2)), 2.77);
  assert.equal(Number(preQuote.extendedChangePercent?.toFixed(2)), 0.9);
  assert.equal(preQuote.extendedTime, Date.UTC(2026, 7, 5, 10));

  // Post-market falls back to the last regular candle when meta carries no close.
  const postQuote = deriveMarketSessionQuote(
    sessionChart([candle(Date.UTC(2026, 7, 5, 19, 59), 400), candle(Date.UTC(2026, 7, 5, 21), 396)]),
    Date.UTC(2026, 7, 5, 21, 30),
  );
  assert.equal(postQuote.session, 'post');
  assert.equal(postQuote.extendedPrice, 396);
  assert.equal(postQuote.extendedChange, -4);
  assert.equal(Number(postQuote.extendedChangePercent?.toFixed(2)), -1);

  // Inside regular hours, and for symbols with no extended prints, only the session ships.
  assert.deepEqual(
    deriveMarketSessionQuote(
      sessionChart([candle(Date.UTC(2026, 7, 5, 15), 305)], 305),
      Date.UTC(2026, 7, 5, 15, 1),
    ),
    { session: 'regular' },
  );
  assert.deepEqual(
    deriveMarketSessionQuote(
      sessionChart([candle(Date.UTC(2026, 7, 5, 15), 305)], 305),
      Date.UTC(2026, 7, 5, 10),
    ),
    { session: 'pre' },
  );

  requestedUrls.length = 0;
  await fetchYahooChartData('aapl', '1m', Date.UTC(2026, 0, 3), Date.UTC(2026, 0, 2), {
    includePrePost: true,
  });
  assert.match(requestedUrls[0]!, /includePrePost=true/);

  let abortFetchCalls = 0;
  globalThis.fetch = ((_input, init) => {
    abortFetchCalls += 1;
    const signal = init?.signal;
    return new Promise<Response>((_resolve, reject) => {
      if (!signal) {
        reject(new Error('Expected an upstream abort signal.'));
        return;
      }
      const rejectAbort = () => reject(signal.reason);
      if (signal.aborted) rejectAbort();
      else signal.addEventListener('abort', rejectAbort, { once: true });
    });
  }) as typeof fetch;

  const alpacaAbort = new AbortController();
  const pendingAlpaca = fetchAlpacaIntradayCandles(
    'AAPL',
    '1m',
    Date.UTC(2026, 0, 3),
    100,
    alpacaAbort.signal,
  );
  alpacaAbort.abort();
  await assert.rejects(
    pendingAlpaca,
    (error) => error instanceof Error && error.name === 'AbortError',
  );
  assert.equal(abortFetchCalls, 1, 'caller cancellation aborts the active Alpaca request');

  const yahooAbort = new AbortController();
  const pendingYahoo = fetchYahooChartData(
    'AAPL',
    '1d',
    Date.UTC(2026, 0, 3),
    Date.UTC(2026, 0, 2),
    { signal: yahooAbort.signal },
  );
  yahooAbort.abort();
  await assert.rejects(
    pendingYahoo,
    (error) => error instanceof Error && error.name === 'AbortError',
  );
  assert.equal(abortFetchCalls, 2, 'caller cancellation aborts the active Yahoo request');

  console.log('Yahoo stock provider parsing passed');
} finally {
  globalThis.fetch = originalFetch;
  if (originalAlpacaApiKey === undefined) delete process.env.ALPACA_API_KEY;
  else process.env.ALPACA_API_KEY = originalAlpacaApiKey;
  if (originalAlpacaSecretKey === undefined) delete process.env.ALPACA_SECRET_KEY;
  else process.env.ALPACA_SECRET_KEY = originalAlpacaSecretKey;
}
