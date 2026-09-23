import { expect, test, type Page } from '@playwright/test';

import { GET } from '../../app/api/stocks/snapshots/route';
import { signInAsTestUser } from './support/session';

const DAY_MS = 86_400_000;
const SESSION_OPEN = Date.parse('2026-09-23T13:30:00Z');
const SESSION_NOW = Date.parse('2026-09-23T14:53:48Z');
const STOCKS = [
  {
    symbol: 'ALAB',
    name: 'Astera Labs, Inc.',
    exchange: 'NASDAQ',
    price: 356.56,
    olderClose: 340.739990234375,
    previousClose: 363.46,
    priceLabel: '356.56',
    percentLabel: '−1.90%',
    changeLabel: '−6.90 −1.90%',
  },
  {
    symbol: 'MSFT',
    name: 'Microsoft Corporation',
    exchange: 'NASDAQ',
    price: 499.575,
    olderClose: 501.6099853515625,
    previousClose: 498,
    priceLabel: '499.58',
    percentLabel: '0.32%',
    changeLabel: '+1.57 +0.32%',
  },
  {
    symbol: 'MCD',
    name: "McDonald's Corporation",
    exchange: 'NYSE',
    price: 239.54,
    olderClose: 247.8800048828125,
    previousClose: 250.35,
    priceLabel: '239.54',
    percentLabel: '−4.32%',
    changeLabel: '−10.81 −4.32%',
  },
] as const;
type TestStock = (typeof STOCKS)[number];
interface SnapshotTicker {
  symbol: string;
  lastPrice: number;
  previousClose: number;
  previousCloseTime: number | null;
  priceChange: number;
  priceChangePercent: number;
}

const createRouteSnapshots = async () => {
  const originalFetch = globalThis.fetch;
  const originalNow = Date.now;
  const originalRedisUrl = process.env.REDIS_URL;
  const providerRequests: string[] = [];
  try {
    delete process.env.REDIS_URL;
    Date.now = () => SESSION_NOW;
    globalThis.fetch = async (input) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      expect(url.hostname).toMatch(/^query[12]\.finance\.yahoo\.com$/);
      const symbol = decodeURIComponent(url.pathname.split('/').at(-1) ?? '');
      const stock = STOCKS.find((candidate) => candidate.symbol === symbol);
      if (!stock) throw new Error(`Unexpected provider symbol: ${symbol}`);
      providerRequests.push(url.toString());
      const interval = url.searchParams.get('interval');
      expect(['1d', '60m']).toContain(interval);
      const isDaily = interval === '1d';
      const timestamps = isDaily
        ? [SESSION_OPEN - 2 * DAY_MS, SESSION_OPEN - DAY_MS, SESSION_OPEN]
        : [SESSION_OPEN, SESSION_NOW];
      const closes = isDaily ? [stock.olderClose, null, stock.price] : [stock.price, stock.price];
      return Response.json({
        chart: {
          error: null,
          result: [
            {
              meta: {
                currency: 'USD',
                instrumentType: 'EQUITY',
                exchangeTimezoneName: 'America/New_York',
                regularMarketPrice: stock.price,
                regularMarketTime: SESSION_NOW / 1000,
                regularMarketDayHigh: stock.price + 2,
                regularMarketDayLow: stock.price - 2,
                regularMarketVolume: 1_000_000,
                ...(!isDaily ? { previousClose: stock.previousClose } : {}),
                chartPreviousClose: stock.olderClose - 50,
                currentTradingPeriod: {
                  regular: {
                    start: SESSION_OPEN / 1000,
                    end: (SESSION_OPEN + 390 * 60_000) / 1000,
                  },
                },
              },
              timestamp: timestamps.map((timestamp) => timestamp / 1000),
              indicators: {
                quote: [
                  {
                    open: closes,
                    high: closes,
                    low: closes,
                    close: closes,
                    volume: closes.map((close) => (close === null ? null : 100_000)),
                  },
                ],
              },
            },
          ],
        },
      });
    };
    const response = await GET(
      new Request(
        `http://127.0.0.1:3100/api/stocks/snapshots?symbols=${STOCKS.map(({ symbol }) => symbol).join(',')}`,
      ),
    );
    expect(response.status).toBe(200);
    const snapshot = (await response.json()) as { tickers: SnapshotTicker[] };
    expect(snapshot.tickers).toHaveLength(STOCKS.length);
    for (const stock of STOCKS) {
      const ticker = snapshot.tickers.find(({ symbol }) => symbol === stock.symbol);
      expect(ticker?.lastPrice).toBe(stock.price);
      expect(ticker?.previousClose).toBe(stock.previousClose);
      expect(ticker?.previousCloseTime).toBeNull();
      expect(ticker?.priceChange).toBeCloseTo(stock.price - stock.previousClose, 8);
      expect(ticker?.priceChangePercent).toBeCloseTo(
        ((stock.price - stock.previousClose) / stock.previousClose) * 100,
        8,
      );
    }
    expect(providerRequests).toHaveLength(STOCKS.length * 2);
    return { snapshot, providerRequests };
  } finally {
    globalThis.fetch = originalFetch;
    Date.now = originalNow;
    if (originalRedisUrl === undefined) delete process.env.REDIS_URL;
    else process.env.REDIS_URL = originalRedisUrl;
  }
};

const createStockCandles = (stock: TestStock, timeframe: string) => {
  const interval = timeframe === '1w' ? 7 * DAY_MS : DAY_MS;
  const lastTime = timeframe === '1w' ? SESSION_OPEN - 2 * DAY_MS : SESSION_OPEN;
  return Array.from({ length: 180 }, (_, index) => {
    const close = index === 179 ? stock.price : stock.olderClose;
    return [lastTime - (179 - index) * interval, close - 1, close + 2, close - 2, close, 100_000];
  });
};

const installMarketMocks = async (
  page: Page,
  snapshot: Awaited<ReturnType<typeof createRouteSnapshots>>['snapshot'],
) => {
  await page.clock.install({ time: new Date(SESSION_NOW) });
  await page.addInitScript(() => {
    class MockTransport extends EventTarget {
      static readonly CONNECTING = 0;
      static readonly OPEN = 1;
      static readonly CLOSING = 2;
      static readonly CLOSED = 3;
      readyState = MockTransport.CONNECTING;
      onclose: ((event: Event) => void) | null = null;
      onerror: ((event: Event) => void) | null = null;
      onmessage: ((event: MessageEvent) => void) | null = null;
      onopen: ((event: Event) => void) | null = null;
      constructor(readonly url: string) {
        super();
        window.setTimeout(() => {
          this.readyState = MockTransport.OPEN;
          const event = new Event('open');
          this.onopen?.(event);
          this.dispatchEvent(event);
        }, 0);
      }
      send() {}
      close() {
        this.readyState = MockTransport.CLOSED;
        this.onclose?.(new Event('close'));
      }
    }
    Object.assign(window, { EventSource: MockTransport, WebSocket: MockTransport });
  });
  await page.route('**/rest/v1/chart_layouts**', (route) => route.fulfill({ json: [] }));
  await page.route('**/api/**', async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === '/api/stocks') {
      const stock = STOCKS.find(({ symbol }) => symbol === url.searchParams.get('symbol'));
      if (!stock) throw new Error(`Unexpected chart symbol: ${url.searchParams.get('symbol')}`);
      return route.fulfill({
        json: url.searchParams.has('endTime')
          ? []
          : createStockCandles(stock, url.searchParams.get('interval') ?? '1d'),
        headers: { 'x-candle-confirmed': 'true' },
      });
    }
    if (url.pathname === '/api/stocks/snapshots') return route.fulfill({ json: snapshot });
    if (url.pathname.endsWith('/search')) {
      return route.fulfill({
        json: { results: STOCKS.map(({ symbol, name, exchange }) => ({ symbol, name, exchange })) },
      });
    }
    if (url.pathname === '/api/indicators') return route.fulfill({ json: { indicators: [] } });
    if (url.pathname === '/api/finnhub/profile') {
      const stock = STOCKS.find(({ symbol }) => symbol === url.searchParams.get('symbol'));
      return route.fulfill({
        json: {
          profile: { currency: 'USD', exchange: stock?.exchange, name: stock?.name, logo: '' },
        },
      });
    }
    return route.fulfill({ json: { tickers: [] } });
  });
  for (const origin of [
    'https://www.googletagmanager.com/**',
    'https://static.cloudflareinsights.com/**',
  ]) {
    await page.route(origin, (route) =>
      route.fulfill({ body: '', contentType: 'application/javascript' }),
    );
  }
  await page.route('https://s3-symbol-logo.tradingview.com/**', (route) =>
    route.fulfill({
      body: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><circle cx="12" cy="12" r="12"/></svg>',
      contentType: 'image/svg+xml',
    }),
  );
};

test('watchlist and selected details use the exact prior close when Yahoo daily OHLC is missing', async ({
  page,
}) => {
  const { snapshot, providerRequests } = await createRouteSnapshots();
  const runtimeErrors: string[] = [];
  const consoleErrors: string[] = [];
  const marketRequests: string[] = [];
  const marketResponses: Array<{ url: string; status: number }> = [];
  const requestFailures: string[] = [];
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Runtime.enable');
  await cdp.send('Network.enable');
  cdp.on('Runtime.exceptionThrown', ({ exceptionDetails }) => {
    runtimeErrors.push(exceptionDetails.exception?.description ?? exceptionDetails.text);
  });
  cdp.on('Network.requestWillBeSent', ({ request }) => {
    if (new URL(request.url).pathname.startsWith('/api/stocks')) marketRequests.push(request.url);
  });
  cdp.on('Network.responseReceived', ({ response }) => {
    if (new URL(response.url).pathname.startsWith('/api/stocks')) {
      marketResponses.push({ url: response.url, status: response.status });
    }
  });
  cdp.on('Network.loadingFailed', ({ errorText, canceled }) => {
    if (!canceled) requestFailures.push(errorText);
  });
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(message.text());
  });
  const rowFor = (symbol: string) =>
    page.locator('.wb-row', {
      has: page.locator('.wb-row-name', { hasText: new RegExp(`^${symbol}$`) }),
    });
  try {
    await signInAsTestUser(page);
    await installMarketMocks(page, snapshot);
    await page.goto('/?symbol=STOCK:ALAB');
    await expect(page.getByRole('button', { name: 'Symbol search' })).toContainText('ALAB');
    for (const stock of STOCKS) {
      await page.getByRole('button', { name: 'Add symbol', exact: true }).click();
      await page.getByLabel('Search symbols').fill(stock.symbol);
      await page.getByRole('option').filter({ hasText: stock.name }).click();
      await page.keyboard.press('Escape');
      await expect(page.getByRole('button', { name: 'Symbol search' })).toContainText('ALAB');
      await expect(rowFor(stock.symbol).locator('.wb-col-chgpct')).toHaveText(stock.percentLabel);
    }
    expect(
      marketRequests.some((request) => {
        const url = new URL(request);
        return url.pathname === '/api/stocks' && url.searchParams.get('symbol') !== 'ALAB';
      }),
    ).toBe(false);

    for (const [index, timeframe] of ['1d', '1w', '1d'].entries()) {
      if (index > 0) {
        await page.getByRole('button', { name: 'Timeframe', exact: true }).click();
        await page.locator(`#timeframe-menu [data-menu-value="${timeframe}"]`).click();
      }
      await expect(page.locator('canvas.chart-canvas')).toHaveAttribute(
        'aria-label',
        `ALAB ${timeframe} chart pane 1`,
      );
      await expect(page.locator('.wb-details-change')).toHaveText(STOCKS[0].changeLabel);
      for (const stock of STOCKS) {
        await expect(rowFor(stock.symbol).locator('.wb-col-last')).toHaveText(stock.priceLabel);
        await expect(rowFor(stock.symbol).locator('.wb-col-chgpct')).toHaveText(stock.percentLabel);
      }
      if (timeframe === '1w') {
        await page.screenshot({ path: test.info().outputPath('alab-weekly-previous-close.png') });
      }
    }
    for (const stock of STOCKS.slice(1)) {
      await rowFor(stock.symbol).click();
      await expect(page.getByRole('button', { name: 'Symbol search' })).toContainText(stock.symbol);
      await expect(page.locator('.wb-details-symbol-name')).toHaveText(stock.symbol);
      await expect(page.locator('.wb-details-price')).toHaveText(stock.priceLabel);
      await expect(page.locator('.wb-details-change')).toHaveText(stock.changeLabel);
      await expect(page.locator('.wb-details-change')).toHaveClass(
        new RegExp(stock.price >= stock.previousClose ? 'wb-up' : 'wb-down'),
      );
      await page.screenshot({
        path: test.info().outputPath(`${stock.symbol.toLowerCase()}-selected-previous-close.png`),
      });
    }
    expect(
      marketRequests.some((request) => new URL(request).searchParams.get('interval') === '1w'),
    ).toBe(true);
    expect(
      marketResponses.some(({ url }) => new URL(url).pathname === '/api/stocks/snapshots'),
    ).toBe(true);
    expect(marketResponses.every(({ status }) => status === 200)).toBe(true);
    expect(runtimeErrors).toEqual([]);
    expect(consoleErrors).toEqual([]);
    expect(requestFailures).toEqual([]);
  } finally {
    await test.info().attach('watchlist-previous-close-devtools.json', {
      body: JSON.stringify(
        {
          providerRequests,
          snapshot,
          marketRequests,
          marketResponses,
          runtimeErrors,
          consoleErrors,
          requestFailures,
        },
        null,
        2,
      ),
      contentType: 'application/json',
    });
    if (!page.isClosed()) await cdp.detach();
  }
});
