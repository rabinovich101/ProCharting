import { expect, test, type Page } from '@playwright/test';
import { signInAsTestUser } from './support/session';

const DAY_MS = 86_400_000;
const INITIAL_PRICE = 312.66;
const UPDATED_PRICE = 315.25;

const createCandles = (timeframe: string, close: number) => {
  const interval = timeframe === '1w' ? 7 * DAY_MS : DAY_MS;
  const lastTime = Date.UTC(2026, 8, timeframe === '1w' ? 7 : 8, 13, 30);
  return Array.from({ length: 180 }, (_, index) => {
    const value = index === 179 ? close : 280 + index * 0.15;
    return [lastTime - (179 - index) * interval, value - 1, value + 2, value - 2, value, 100_000];
  });
};

const installStreamMocks = async (page: Page) => {
  await page.addInitScript(() => {
    class MockWebSocket {
      static readonly CONNECTING = 0;
      static readonly OPEN = 1;
      static readonly CLOSING = 2;
      static readonly CLOSED = 3;

      readyState = MockWebSocket.CONNECTING;
      onclose: ((event: Event) => void) | null = null;
      onerror: ((event: Event) => void) | null = null;
      onmessage: ((event: MessageEvent) => void) | null = null;
      onopen: ((event: Event) => void) | null = null;

      constructor(readonly url: string) {
        window.setTimeout(() => {
          this.readyState = MockWebSocket.OPEN;
          this.onopen?.(new Event('open'));
        }, 0);
      }

      addEventListener() {}
      removeEventListener() {}
      send() {}
      close() {
        this.readyState = MockWebSocket.CLOSED;
        this.onclose?.(new Event('close'));
      }
    }

    const streams: MockEventSource[] = [];
    class MockEventSource extends EventTarget {
      static readonly CONNECTING = 0;
      static readonly OPEN = 1;
      static readonly CLOSED = 2;

      readyState = MockEventSource.CONNECTING;
      onerror: ((event: Event) => void) | null = null;
      onmessage: ((event: MessageEvent) => void) | null = null;
      onopen: ((event: Event) => void) | null = null;

      constructor(readonly url: string) {
        super();
        streams.push(this);
        window.setTimeout(() => {
          this.readyState = MockEventSource.OPEN;
          const event = new Event('open');
          this.onopen?.(event);
          this.dispatchEvent(event);
        }, 0);
      }

      close() {
        this.readyState = MockEventSource.CLOSED;
      }
    }

    Object.assign(window, {
      EventSource: MockEventSource,
      WebSocket: MockWebSocket,
      weeklyPriceTestStreams: streams,
    });
  });
};

const expectCurrentPrice = async (page: Page, price: number) => {
  const canvas = page.locator('canvas.chart-canvas');
  await expect(canvas).toBeVisible();
  await expect
    .poll(() =>
      canvas.evaluate((node) => ({
        candles: Number(node.dataset.candleCount),
        currentPriceY: Number(node.dataset.currentPriceY),
        price: Number(node.dataset.priceScaleCurrentValue),
        height: node.getBoundingClientRect().height,
      })),
    )
    .toMatchObject({ candles: 180, price });
  const pricePosition = await canvas.evaluate((node) => ({
    y: Number(node.dataset.currentPriceY),
    height: node.getBoundingClientRect().height,
  }));
  expect(pricePosition.y).toBeGreaterThan(0);
  expect(pricePosition.y).toBeLessThan(pricePosition.height);
  await expect(page.getByLabel(/ OHLC legend pane /)).toContainText(price.toFixed(2));
  await expect(page.getByText('No candles returned')).toHaveCount(0);
};

for (const symbol of ['STOCK:APP', 'STOCK:AAPL', 'BTCUSDT']) {
  test(`${symbol} keeps its current price when switching daily to weekly and back`, async ({
    page,
  }) => {
    const runtimeErrors: string[] = [];
    const consoleErrors: string[] = [];
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Runtime.enable');
    cdp.on('Runtime.exceptionThrown', ({ exceptionDetails }) => {
      runtimeErrors.push(exceptionDetails.exception?.description ?? exceptionDetails.text);
    });
    page.on('console', (message) => {
      if (message.type() === 'error') consoleErrors.push(message.text());
    });

    await signInAsTestUser(page);
    await installStreamMocks(page);
    await page.route('**/rest/v1/chart_layouts**', (route) => route.fulfill({ json: [] }));
    let currentPrice = INITIAL_PRICE;
    const requestedTimeframes: string[] = [];
    await page.route('**/api/**', async (route) => {
      const url = new URL(route.request().url());
      if (url.pathname === '/api/stocks' || url.pathname === '/api/binance') {
        const timeframe = url.searchParams.get('interval') ?? '1d';
        requestedTimeframes.push(timeframe);
        await route.fulfill({ json: createCandles(timeframe, currentPrice) });
        return;
      }
      if (url.pathname === '/api/indicators') {
        await route.fulfill({ json: { indicators: [] } });
        return;
      }
      if (url.pathname.endsWith('/tickers')) {
        await route.fulfill({ json: { tickers: [] } });
        return;
      }
      if (url.pathname === '/api/stocks/search' || url.pathname === '/api/symbols/search') {
        await route.fulfill({
          json: {
            results: [
              { symbol: 'APP', name: 'Applovin Corporation', exchange: 'NASDAQ' },
              { symbol: 'AAPL', name: 'Apple Inc.', exchange: 'NASDAQ' },
            ],
          },
        });
        return;
      }
      if (url.pathname === '/api/asset-details' || url.pathname.startsWith('/api/finnhub/')) {
        await route.fulfill({ json: {} });
        return;
      }
      if (url.pathname.endsWith('/ticker24')) {
        await route.fulfill({ json: {} });
        return;
      }
      await route.fallback();
    });
    await page.route('https://www.googletagmanager.com/**', (route) =>
      route.fulfill({ body: '', contentType: 'application/javascript' }),
    );
    await page.route('https://static.cloudflareinsights.com/**', (route) =>
      route.fulfill({ body: '', contentType: 'application/javascript' }),
    );

    await page.goto(`/?symbol=${encodeURIComponent(symbol)}`);
    await expect(page.getByRole('button', { name: 'Timeframe', exact: true })).toHaveText('1D');
    await expectCurrentPrice(page, INITIAL_PRICE);

    await page.getByRole('button', { name: 'Timeframe', exact: true }).click();
    await page.locator('#timeframe-menu [data-menu-value="1w"]').click();
    await expect(page.getByRole('button', { name: 'Timeframe', exact: true })).toHaveText('1W');
    await expectCurrentPrice(page, INITIAL_PRICE);
    expect(requestedTimeframes).toContain('1w');

    if (symbol.startsWith('STOCK:')) {
      const ticker = symbol.slice('STOCK:'.length);
      const candle = createCandles('1w', UPDATED_PRICE).at(-1);
      if (!candle) throw new Error('Expected a weekly candle in the test fixture.');
      currentPrice = UPDATED_PRICE;
      await expect
        .poll(() =>
          page.evaluate(() => {
            const { weeklyPriceTestStreams } = window as unknown as {
              weeklyPriceTestStreams: Array<{ readyState: number }>;
            };
            return weeklyPriceTestStreams.some((stream) => stream.readyState === 1);
          }),
        )
        .toBe(true);
      await page.clock.install();
      const rejectedCount = await page.evaluate(() => {
        const { weeklyPriceTestStreams } = window as unknown as {
          weeklyPriceTestStreams: Array<{
            readyState: number;
            onerror: ((event: Event) => void) | null;
          }>;
        };
        const stream = weeklyPriceTestStreams.findLast((item) => item.readyState === 1);
        if (!stream) throw new Error('Expected an active stock stream.');
        stream.readyState = 2;
        stream.onerror?.(new Event('error'));
        return weeklyPriceTestStreams.length;
      });
      // HTTP rejection leaves a native EventSource CLOSED. Recovery must create
      // a replacement with the same subscriptions and resume canonical updates.
      await page.clock.fastForward(66_001);
      await expect
        .poll(() =>
          page.evaluate(() => {
            const { weeklyPriceTestStreams } = window as unknown as {
              weeklyPriceTestStreams: Array<{ readyState: number }>;
            };
            return weeklyPriceTestStreams.length;
          }),
        )
        .toBe(rejectedCount + 1);
      await expect
        .poll(() =>
          page.evaluate(
            ({ stockSymbol, row }) => {
              const streams = (
                window as unknown as {
                  weeklyPriceTestStreams: Array<{
                    url: string;
                    readyState: number;
                    onmessage: ((event: MessageEvent) => void) | null;
                  }>;
                }
              ).weeklyPriceTestStreams;
              const stream = streams.findLast(
                (item) =>
                  item.readyState === 1 &&
                  new URL(item.url, window.location.origin).searchParams
                    .getAll('series')
                    .includes(`${stockSymbol}|1w`),
              );
              if (!stream?.onmessage) return false;
              stream.onmessage(
                new MessageEvent('message', {
                  data: JSON.stringify({
                    type: 'bars',
                    symbol: stockSymbol,
                    timeframe: '1w',
                    candles: [row],
                  }),
                }),
              );
              return true;
            },
            { stockSymbol: ticker, row: candle },
          ),
        )
        .toBe(true);
      await expectCurrentPrice(page, UPDATED_PRICE);
    }

    await page.screenshot({ path: test.info().outputPath('weekly-price.png') });

    await page.getByRole('button', { name: 'Timeframe', exact: true }).click();
    await page.locator('#timeframe-menu [data-menu-value="1d"]').click();
    await expect(page.getByRole('button', { name: 'Timeframe', exact: true })).toHaveText('1D');
    await expectCurrentPrice(page, currentPrice);
    expect(requestedTimeframes).toContain('1d');
    expect(runtimeErrors).toEqual([]);
    expect(consoleErrors).toEqual([]);
    await cdp.detach();
  });
}
