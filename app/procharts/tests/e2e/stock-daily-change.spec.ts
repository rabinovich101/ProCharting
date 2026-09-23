import { expect, test, type Page } from '@playwright/test';

import { signInAsTestUser } from './support/session';

const DAY_MS = 86_400_000;
const REGULAR_PRICE = 363.46;
const PREVIOUS_CLOSE = 340.74;
const DAILY_CHANGE = REGULAR_PRICE - PREVIOUS_CLOSE;
const DAILY_CHANGE_PERCENT = (DAILY_CHANGE / PREVIOUS_CLOSE) * 100;

const createStockCandles = (timeframe: string) => {
  const interval = timeframe === '1w' ? 7 * DAY_MS : DAY_MS;
  const lastTime = Date.UTC(2026, 8, timeframe === '1w' ? 21 : 22, 13, 30);
  return Array.from({ length: 180 }, (_, index) => {
    const close =
      index === 179 ? REGULAR_PRICE : index === 178 ? PREVIOUS_CLOSE : 280 + index * 0.2;
    const open = index === 179 && timeframe === '1w' ? 309.2 : close - 1;
    return [lastTime - (179 - index) * interval, open, close + 2, open - 2, close, 100_000];
  });
};

const installMarketMocks = async (page: Page) => {
  await page.clock.install({ time: new Date('2026-09-23T10:00:00Z') });
  await page.addInitScript(() => {
    class MockWebSocket extends EventTarget {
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
        super();
        window.setTimeout(() => {
          this.readyState = MockWebSocket.OPEN;
          this.onopen?.(new Event('open'));
        }, 0);
      }

      send() {}
      close() {
        this.readyState = MockWebSocket.CLOSED;
        this.onclose?.(new Event('close'));
      }
    }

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

    Object.assign(window, { EventSource: MockEventSource, WebSocket: MockWebSocket });
  });
  await page.route('**/rest/v1/chart_layouts**', (route) => route.fulfill({ json: [] }));
  await page.route('**/api/**', async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === '/api/stocks') {
      return route.fulfill({
        json: url.searchParams.has('endTime')
          ? []
          : createStockCandles(url.searchParams.get('interval') ?? '1d'),
        headers: { 'x-candle-confirmed': 'true' },
      });
    }
    if (url.pathname === '/api/stocks/snapshots') {
      return route.fulfill({
        json: {
          tickers: [
            {
              symbol: 'ALAB',
              lastPrice: REGULAR_PRICE,
              priceChange: DAILY_CHANGE,
              priceChangePercent: DAILY_CHANGE_PERCENT,
              highPrice: 369.15,
              lowPrice: 340.74,
              volume: 6_000_000,
              quoteVolume: REGULAR_PRICE * 6_000_000,
            },
          ],
        },
      });
    }
    if (url.pathname.endsWith('/search')) {
      return route.fulfill({
        json: { results: [{ symbol: 'ALAB', name: 'Astera Labs, Inc.', exchange: 'NASDAQ' }] },
      });
    }
    if (url.pathname === '/api/indicators') return route.fulfill({ json: { indicators: [] } });
    if (url.pathname === '/api/finnhub/profile') {
      return route.fulfill({
        json: {
          profile: { currency: 'USD', exchange: 'NASDAQ', name: 'Astera Labs, Inc.', logo: '' },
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

test('ALAB shows the daily snapshot change in its watchlist and details across timeframes', async ({
  page,
}) => {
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
    await installMarketMocks(page);
    await page.goto('/?symbol=STOCK:ALAB');
    await expect(page.getByRole('button', { name: 'Symbol search' })).toContainText('ALAB');
    await expect(page.locator('.wb-details-price')).toHaveText('363.46');
    await expect(page.locator('.wb-details-change')).toHaveText('+22.72 +6.67%');

    await page.getByRole('button', { name: 'Add symbol', exact: true }).click();
    await page.getByLabel('Search symbols').fill('ALAB');
    await page.getByRole('option').filter({ hasText: 'Astera Labs' }).click();
    await page.keyboard.press('Escape');
    const row = page.locator('.wb-row', {
      has: page.locator('.wb-row-name', { hasText: /^ALAB$/ }),
    });
    await row.scrollIntoViewIfNeeded();

    for (const [index, timeframe] of ['1d', '1w', '1d'].entries()) {
      if (index > 0) {
        await page.getByRole('button', { name: 'Timeframe', exact: true }).click();
        await page.locator(`#timeframe-menu [data-menu-value="${timeframe}"]`).click();
      }
      await expect(page.locator('canvas.chart-canvas')).toHaveAttribute(
        'aria-label',
        `ALAB ${timeframe} chart pane 1`,
      );
      await expect(page.locator('canvas.chart-canvas')).toHaveAttribute(
        'data-price-scale-current-value',
        '363.46',
      );
      await expect(row.locator('.wb-col-last')).toHaveText('363.46');
      await expect(row.locator('.wb-col-chgpct')).toHaveText('6.67%');
      await expect(page.locator('.wb-details-price')).toHaveText('363.46');
      await expect(page.locator('.wb-details-change')).toHaveText('+22.72 +6.67%');
      await expect(page.locator('.wb-details-change')).not.toContainText('19.85');
      if (timeframe === '1w') {
        await page.screenshot({ path: test.info().outputPath('alab-weekly-daily-change.png') });
      }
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
    await test.info().attach('stock-daily-change-devtools.json', {
      body: JSON.stringify(
        { marketRequests, marketResponses, runtimeErrors, consoleErrors, requestFailures },
        null,
        2,
      ),
      contentType: 'application/json',
    });
    if (!page.isClosed()) await cdp.detach();
  }
});
