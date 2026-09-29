import { expect, test, type Page, type Route } from '@playwright/test';
import { GUEST_LAYOUT_STORAGE_KEY } from './support/chart-layout-storage';

const DAY_MS = 24 * 60 * 60 * 1_000;

const createMockCandles = () => {
  const end = Math.floor(Date.now() / DAY_MS) * DAY_MS - 2 * DAY_MS;
  const start = end - 119 * DAY_MS;
  return Array.from({ length: 120 }, (_unused, index) => {
    const open = 70_000 + index * 25;
    const close = open + (index % 2 === 0 ? 40 : -30);
    return [
      start + index * DAY_MS,
      String(open),
      String(Math.max(open, close) + 20),
      String(Math.min(open, close) - 20),
      String(close),
      String(1_000 + index),
    ];
  });
};

const fulfillJson = (route: Route, value: unknown) =>
  route.fulfill({ body: JSON.stringify(value), contentType: 'application/json', status: 200 });

const installMarketMocks = async (
  page: Page,
  options: {
    beforeCandleResponse?: () => Promise<void> | void;
    onCandleRequest?: (url: URL) => void;
  } = {},
) => {
  await page.addInitScript(
    ({ storageKey }) => {
      const sockets: MockWebSocket[] = [];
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
          sockets.push(this);
          window.setTimeout(() => {
            this.readyState = MockWebSocket.OPEN;
            this.onopen?.(new Event('open'));
          }, 0);
        }

        addEventListener() {}

        close() {
          if (this.readyState === MockWebSocket.CLOSED) return;
          this.readyState = MockWebSocket.CLOSED;
        }

        disconnect() {
          if (this.readyState === MockWebSocket.CLOSED) return;
          this.readyState = MockWebSocket.CLOSED;
          this.onclose?.(new Event('close'));
        }

        emitDailyCandle(time: number) {
          this.onmessage?.(
            new MessageEvent('message', {
              data: JSON.stringify({
                s: 'BTCUSDT',
                k: {
                  t: time,
                  i: '1d',
                  o: '73000',
                  h: '73200',
                  l: '72800',
                  c: '73100',
                  v: '1200',
                  V: '600',
                  x: true,
                },
              }),
            }),
          );
        }

        removeEventListener() {}

        send(serialized: string) {
          const payload = JSON.parse(serialized) as { id?: number; method?: string };
          if (payload.method !== 'SUBSCRIBE' || payload.id === undefined) return;
          window.setTimeout(() => {
            this.onmessage?.(
              new MessageEvent('message', {
                data: JSON.stringify({ id: payload.id, result: null }),
              }),
            );
          }, 0);
        }
      }

      Object.assign(window, { WebSocket: MockWebSocket, __candleTestSockets: sockets });
      if (window.localStorage.getItem('procharting.candleTestInitialized') !== 'true') {
        window.localStorage.setItem('procharting.candleTestInitialized', 'true');
        window.localStorage.removeItem(storageKey);
      }
    },
    { storageKey: GUEST_LAYOUT_STORAGE_KEY },
  );

  await page.route('https://www.googletagmanager.com/gtag/js**', (route) =>
    route.fulfill({ body: '', contentType: 'application/javascript', status: 200 }),
  );
  await page.route(
    (url) => url.pathname.startsWith('/rest/v1/'),
    (route) => fulfillJson(route, []),
  );
  await page.route(
    (url) => url.pathname === '/api/binance',
    async (route) => {
      options.onCandleRequest?.(new URL(route.request().url()));
      await options.beforeCandleResponse?.();
      await fulfillJson(route, createMockCandles());
    },
  );
  await page.route(
    (url) => url.pathname.endsWith('/tickers'),
    (route) =>
      fulfillJson(route, {
        tickers: [{ symbol: 'BTCUSDT', base: 'BTC', quote: 'USDT' }],
      }),
  );
  await page.route(
    (url) => url.pathname === '/api/crypto/quotes',
    (route) => fulfillJson(route, { tickers: [] }),
  );
  await page.route(
    (url) => url.pathname === '/api/stocks/snapshots',
    (route) => fulfillJson(route, { tickers: [] }),
  );
  await page.route(
    (url) => url.pathname === '/api/indicators',
    (route) => fulfillJson(route, { indicators: [] }),
  );
  await page.route(
    (url) => url.pathname === '/api/finnhub/profile' || url.pathname === '/api/asset-details',
    (route) => fulfillJson(route, {}),
  );
};

test('visibility resume reconciles the active crypto series before returning live', async ({
  page,
}) => {
  let candleRequests = 0;
  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];

  page.on('request', (request) => {
    if (new URL(request.url()).pathname === '/api/binance') candleRequests += 1;
  });
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(message.text());
  });
  page.on('pageerror', (error) => pageErrors.push(error.message));

  await installMarketMocks(page);
  await page.goto('/');
  await expect(page.getByRole('status', { name: 'Feed live' })).toBeVisible();

  const requestsBeforeResume = candleRequests;
  await page.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      value: 'hidden',
    });
    document.dispatchEvent(new Event('visibilitychange'));
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      value: 'visible',
    });
    document.dispatchEvent(new Event('visibilitychange'));
  });

  await expect.poll(() => candleRequests).toBeGreaterThan(requestsBeforeResume);
  await expect(page.getByRole('status', { name: 'Feed live' })).toBeVisible();
  expect(consoleErrors).toEqual([]);
  expect(pageErrors).toEqual([]);
});

test('reload waits for the network instead of painting a stored series', async ({ page }) => {
  let blockCandles = false;
  let releaseBlockedRequests: (() => void)[] = [];
  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(message.text());
  });
  page.on('pageerror', (error) => pageErrors.push(error.message));

  await installMarketMocks(page, {
    beforeCandleResponse: () =>
      blockCandles
        ? new Promise<void>((resolve) => {
            releaseBlockedRequests.push(resolve);
          })
        : undefined,
  });
  await page.goto('/');
  await expect(page.getByRole('status', { name: 'Feed live' })).toBeVisible();

  // The retired snapshot cache held only closed bars, so a reload painted the
  // previous bar's close before the network delivered the current one. Leave a
  // database of the old shape behind, as a returning visitor's browser would have.
  await page.evaluate(
    () =>
      new Promise<void>((resolve, reject) => {
        const request = indexedDB.open('procharting-candle-snapshots', 1);
        request.onupgradeneeded = () => request.result.createObjectStore('snapshots');
        request.onsuccess = () => {
          request.result.close();
          resolve();
        };
        request.onerror = () => reject(request.error);
      }),
  );

  blockCandles = true;
  await page.reload({ waitUntil: 'domcontentloaded' });
  await expect(page.getByText('Loading market data')).toBeVisible();
  await expect(page.getByLabel('BTC/USDT 1D OHLC legend pane 1')).toBeHidden();
  await expect(page.locator('canvas.chart-canvas')).toHaveAttribute('data-candle-count', '0');
  await expect
    .poll(() =>
      page.evaluate(async () =>
        (await indexedDB.databases()).some(({ name }) => name === 'procharting-candle-snapshots'),
      ),
    )
    .toBe(false);
  blockCandles = false;
  for (const release of releaseBlockedRequests) release();
  releaseBlockedRequests = [];
  await expect(page.getByLabel('BTC/USDT 1D OHLC legend pane 1')).toBeVisible();
  await expect(page.getByRole('status', { name: 'Feed live' })).toBeVisible();
  expect(consoleErrors).toEqual([]);
  expect(pageErrors).toEqual([]);
});

test('duplicate panes share bootstrap work', async ({ page }) => {
  let candleRequests = 0;
  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(message.text());
  });
  page.on('pageerror', (error) => pageErrors.push(error.message));

  await installMarketMocks(page, {
    onCandleRequest: (url) => {
      if (!url.searchParams.has('endTime')) candleRequests += 1;
    },
  });
  await page.goto('/');
  await expect(page.getByRole('status', { name: 'Feed live' })).toBeVisible();

  await page.evaluate(
    ({ storageKey }) => {
      const storedLayoutState = JSON.parse(
        window.localStorage.getItem(storageKey) ?? '{"layouts":[],"activeId":null}',
      );
      const layouts = storedLayoutState.layouts;
      const layout = layouts[0];
      if (!layout?.panes?.[0]) throw new Error('Expected the default chart layout.');
      layout.selectedLayoutId = '2-vertical';
      layout.panes = [layout.panes[0], structuredClone(layout.panes[0])];
      layout.updatedAt = Date.now();
      window.localStorage.setItem(storageKey, JSON.stringify({ layouts, activeId: layout.id }));
    },
    { storageKey: GUEST_LAYOUT_STORAGE_KEY },
  );
  candleRequests = 0;
  await page.reload();
  await expect(page.locator('canvas.chart-canvas')).toHaveCount(2);
  await expect(page.getByRole('status', { name: 'Feed live' })).toBeVisible();
  expect(candleRequests).toBeLessThanOrEqual(2);
  expect(consoleErrors).toEqual([]);
  expect(pageErrors).toEqual([]);
});

test('socket loss, online resume, and an unexpected gap each reconcile before live', async ({
  page,
}) => {
  let candleRequests = 0;
  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(message.text());
  });
  page.on('pageerror', (error) => pageErrors.push(error.message));
  await installMarketMocks(page, {
    onCandleRequest: () => {
      candleRequests += 1;
    },
  });
  await page.goto('/');
  await expect(page.getByRole('status', { name: 'Feed live' })).toBeVisible();

  const beforeDisconnect = candleRequests;
  await page.evaluate(() => {
    const sockets = (
      window as typeof window & {
        __candleTestSockets?: Array<{ disconnect(): void }>;
      }
    ).__candleTestSockets;
    sockets?.at(-1)?.disconnect();
  });
  await expect(page.getByRole('status', { name: 'Feed offline' })).toBeVisible();
  await expect.poll(() => candleRequests).toBeGreaterThan(beforeDisconnect);
  await expect(page.getByRole('status', { name: 'Feed live' })).toBeVisible();

  const beforeOnline = candleRequests;
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await expect.poll(() => candleRequests).toBeGreaterThan(beforeOnline);
  await expect(page.getByRole('status', { name: 'Feed live' })).toBeVisible();

  const beforeGap = candleRequests;
  await page.evaluate(
    (gapTime) => {
      const sockets = (
        window as typeof window & {
          __candleTestSockets?: Array<{ emitDailyCandle(time: number): void }>;
        }
      ).__candleTestSockets;
      sockets?.at(-1)?.emitDailyCandle(gapTime);
    },
    Math.floor(Date.now() / DAY_MS) * DAY_MS,
  );
  await expect.poll(() => candleRequests).toBeGreaterThan(beforeGap);
  await expect(page.getByRole('status', { name: 'Feed live' })).toBeVisible();
  expect(consoleErrors).toEqual([]);
  expect(pageErrors).toEqual([]);
});
