import { expect, test, type Page } from '@playwright/test';

import { fetchStockCandlesWithProvider } from '../../../../services/market-data/src/upstream/stocks';
import {
  filterValidProviderCandles,
  type Candle,
} from '../../../../services/market-data/src/types';
import { signInAsTestUser } from './support/session';

const DAY_MS = 86_400_000;
// A Monday: on a week's first session Yahoo's running 1wk row is its day row, impossible or not.
const SESSION_OPEN = Date.parse('2026-09-21T13:30:00Z');
const SESSION_NOW = SESSION_OPEN + 2 * 60_000;
const REGULAR_PRICE = 243.475;
const PREVIOUS_CLOSE = 250.35;
const PRICE_LABEL = '243.48';
const TIMEFRAMES = ['1d', '1w', '1m'] as const;
const STOCKS = [
  { symbol: 'MCD', name: "McDonald's Corporation", exchange: 'NYSE' },
  { symbol: 'AAPL', name: 'Apple Inc.', exchange: 'NASDAQ' },
  { symbol: 'NVDA', name: 'NVIDIA Corporation', exchange: 'NASDAQ' },
] as const;
type TestTimeframe = (typeof TIMEFRAMES)[number];
type TestStock = (typeof STOCKS)[number];

const createHistory = (timeframe: '1d' | '1w'): Candle[] => {
  const interval = timeframe === '1w' ? 7 * DAY_MS : DAY_MS;
  const lastTime = timeframe === '1w' ? Date.parse('2026-09-21T13:30:00Z') : SESSION_OPEN;
  return Array.from({ length: 180 }, (_, index) => {
    const close =
      index === 179 ? REGULAR_PRICE : index === 178 ? PREVIOUS_CLOSE : 210 + index * 0.2;
    return {
      time: lastTime - (179 - index) * interval,
      open: close - 1,
      high: close + 2,
      low: close - 2,
      close,
      volume: 100_000,
    };
  });
};

const createRecoveredProviderFixtures = async (symbol: string) => {
  const dailyCandles = createHistory('1d');
  dailyCandles[179] = {
    time: SESSION_OPEN,
    open: 250.67999,
    high: 250.32,
    low: 242.52,
    close: REGULAR_PRICE,
    volume: 930_000,
  };
  const minuteCandles: Candle[] = [
    { time: SESSION_OPEN, open: 249.81, high: 250.32, low: 246, close: 247, volume: 120_000 },
    {
      time: SESSION_OPEN + 60_000,
      open: 247,
      high: 247.2,
      low: 242.52,
      close: REGULAR_PRICE,
      volume: 210_000,
    },
  ];
  const weeklyCandles = createHistory('1w');
  weeklyCandles[179] = dailyCandles[179];
  const fixtureCandles = { '1d': dailyCandles, '1wk': weeklyCandles, '1m': minuteCandles };
  const providerRequests: string[] = [];
  const originalFetch = globalThis.fetch;
  const originalNow = Date.now;
  const rows = {} as Record<TestTimeframe, number[][]>;
  try {
    Date.now = () => SESSION_NOW;
    globalThis.fetch = async (input) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      expect(url.hostname).toBe('query2.finance.yahoo.com');
      expect(url.pathname).toBe(`/v8/finance/chart/${symbol}`);
      providerRequests.push(url.toString());
      const interval = url.searchParams.get('interval') as keyof typeof fixtureCandles;
      const candles = fixtureCandles[interval];
      if (!candles) throw new Error(`Unexpected provider interval: ${interval}`);
      return Response.json({
        chart: {
          error: null,
          result: [
            {
              meta: {
                exchangeTimezoneName: 'America/New_York',
                regularMarketTime: SESSION_NOW / 1000,
                currentTradingPeriod: {
                  regular: {
                    start: SESSION_OPEN / 1000,
                    end: (SESSION_OPEN + 390 * 60_000) / 1000,
                  },
                },
              },
              timestamp: candles.map((candle) => candle.time / 1000),
              indicators: {
                quote: [
                  {
                    open: candles.map((candle) => candle.open),
                    high: candles.map((candle) => candle.high),
                    low: candles.map((candle) => candle.low),
                    close: candles.map((candle) => candle.close),
                    volume: candles.map((candle) => candle.volume),
                  },
                ],
              },
            },
          ],
        },
      });
    };
    for (const timeframe of TIMEFRAMES) {
      const result = await fetchStockCandlesWithProvider(
        symbol,
        timeframe,
        SESSION_OPEN - 1_300 * DAY_MS,
        SESSION_NOW,
        1_000,
        5_000,
      );
      expect(result.degraded).toBe(false);
      // The rows the lake would store: its persistence boundary drops impossible candles.
      const stored = filterValidProviderCandles(result.candles, {
        venue: 'stocks',
        symbol,
        interval: timeframe,
        provider: result.providers.join('+'),
      });
      rows[timeframe] = stored.map(({ time, open, high, low, close, volume }) => [
        time,
        open,
        high,
        low,
        close,
        volume,
      ]);
    }
    expect(rows['1d'].at(-1)).toEqual([
      SESSION_OPEN,
      249.81,
      250.32,
      242.52,
      REGULAR_PRICE,
      330_000,
    ]);
    expect(rows['1w'].at(-1)).toEqual([
      SESSION_OPEN,
      249.81,
      250.32,
      242.52,
      REGULAR_PRICE,
      330_000,
    ]);
    // The `1wk` fixture's running row is the impossible day row, so the week is rebuilt from
    // the daily bars, whose own forming row is recovered from the minutes again.
    expect(
      providerRequests.map((request) => new URL(request).searchParams.get('interval')),
    ).toEqual(['1d', '1m', '1wk', '1d', '1m', '1m']);
    return { rows, providerRequests };
  } finally {
    globalThis.fetch = originalFetch;
    Date.now = originalNow;
  }
};

const installMarketMocks = async (
  page: Page,
  stock: TestStock,
  rows: Record<TestTimeframe, number[][]>,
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
  // The alerts store reads both tables on load; with no Supabase behind the proxy they answer 500.
  // Only reads are mocked: this account has no alerts, so a write would be a fault and still fails.
  await page.route(
    (url) =>
      url.pathname === '/rest/v1/chart_alerts' || url.pathname === '/rest/v1/chart_alert_events',
    (route) =>
      route.request().method() === 'GET' ? route.fulfill({ json: [] }) : route.fallback(),
  );
  await page.route('**/api/**', async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === '/api/stocks') {
      expect(url.searchParams.get('symbol')).toBe(stock.symbol);
      const timeframe = (url.searchParams.get('interval') ?? '1d') as TestTimeframe;
      return route.fulfill({
        json: url.searchParams.has('endTime') ? [] : rows[timeframe],
        headers: { 'x-candle-confirmed': 'true' },
      });
    }
    if (url.pathname === '/api/stocks/snapshots') {
      return route.fulfill({
        json: {
          tickers: [
            {
              symbol: stock.symbol,
              lastPrice: REGULAR_PRICE,
              priceChange: REGULAR_PRICE - PREVIOUS_CLOSE,
              priceChangePercent: ((REGULAR_PRICE - PREVIOUS_CLOSE) / PREVIOUS_CLOSE) * 100,
              highPrice: 250.32,
              lowPrice: 242.52,
              volume: 930_000,
              quoteVolume: REGULAR_PRICE * 930_000,
            },
          ],
        },
      });
    }
    if (url.pathname.endsWith('/search')) {
      return route.fulfill({
        json: { results: [stock] },
      });
    }
    if (url.pathname === '/api/indicators') return route.fulfill({ json: { indicators: [] } });
    if (url.pathname === '/api/finnhub/profile') {
      return route.fulfill({
        json: {
          profile: { currency: 'USD', exchange: stock.exchange, name: stock.name, logo: '' },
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

for (const stock of STOCKS) {
  test(`${stock.symbol} recovers an impossible opening daily candle and matches its quote across timeframes`, async ({
    page,
  }) => {
    const { rows, providerRequests } = await createRecoveredProviderFixtures(stock.symbol);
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
    try {
      await signInAsTestUser(page);
      await installMarketMocks(page, stock, rows);
      await page.goto(`/?symbol=STOCK:${stock.symbol}`);
      await expect(page.getByRole('button', { name: 'Symbol search' })).toContainText(stock.symbol);
      expect(new URL(page.url()).searchParams.get('symbol')).toBe(`STOCK:${stock.symbol}`);
      await expect(page.locator('.wb-details-symbol-name')).toHaveText(stock.symbol);
      await expect(page.locator('.wb-details-name')).toContainText(stock.name);
      await expect(page.locator('.wb-details-price')).toHaveText(PRICE_LABEL);
      await page.getByRole('button', { name: 'Add symbol', exact: true }).click();
      await page.getByLabel('Search symbols').fill(stock.symbol);
      await page.getByRole('option').filter({ hasText: stock.name }).click();
      await page.keyboard.press('Escape');
      const row = page.locator('.wb-row', {
        has: page.locator('.wb-row-name', { hasText: new RegExp(`^${stock.symbol}$`) }),
      });
      await row.scrollIntoViewIfNeeded();
      for (const [index, timeframe] of [...TIMEFRAMES, '1d' as const].entries()) {
        if (index > 0) {
          await page.getByRole('button', { name: 'Timeframe', exact: true }).click();
          await page.locator(`#timeframe-menu [data-menu-value="${timeframe}"]`).click();
        }
        const canvas = page.locator('canvas.chart-canvas');
        await expect(canvas).toHaveAttribute(
          'aria-label',
          `${stock.symbol} ${timeframe} chart pane 1`,
        );
        await expect(canvas).toHaveAttribute(
          'data-price-scale-current-value',
          String(REGULAR_PRICE),
        );
        await expect(canvas).toHaveAttribute('data-candle-count', String(rows[timeframe].length));
        const viewport = await canvas.evaluate((node) => ({
          currentPriceY: Number(node.dataset.currentPriceY),
          height: node.getBoundingClientRect().height,
          start: Number(node.dataset.viewStartIndex),
          length: Number(node.dataset.viewCandlesPerView),
        }));
        expect(viewport.currentPriceY).toBeGreaterThan(0);
        expect(viewport.currentPriceY).toBeLessThan(viewport.height);
        expect(rows[timeframe].length - 1).toBeGreaterThanOrEqual(viewport.start);
        expect(rows[timeframe].length - 1).toBeLessThan(viewport.start + viewport.length);
        await expect(page.getByLabel(/ OHLC legend pane /)).toContainText(PRICE_LABEL);
        await expect(row.locator('.wb-col-last')).toHaveText(PRICE_LABEL);
        await expect(page.locator('.wb-details-price')).toHaveText(PRICE_LABEL);
        await expect(page.getByText('No candles returned')).toHaveCount(0);
        if (index === 0)
          await page.screenshot({
            path: test.info().outputPath(`${stock.symbol.toLowerCase()}-recovered-daily.png`),
          });
      }
      for (const timeframe of TIMEFRAMES) {
        expect(
          marketRequests.some((request) => {
            const url = new URL(request);
            return (
              url.searchParams.get('symbol') === stock.symbol &&
              url.searchParams.get('interval') === timeframe
            );
          }),
        ).toBe(true);
      }
      expect(
        marketResponses.some(({ url }) => new URL(url).pathname === '/api/stocks/snapshots'),
      ).toBe(true);
      expect(marketResponses.every(({ status }) => status === 200)).toBe(true);
      expect(runtimeErrors).toEqual([]);
      expect(consoleErrors).toEqual([]);
      expect(requestFailures).toEqual([]);
    } finally {
      await test.info().attach('opening-bell-devtools.json', {
        body: JSON.stringify(
          {
            symbol: stock.symbol,
            providerRequests,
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
}
