import { expect, test, type Page } from '@playwright/test';

const createMockCandles = () => {
  const start = Date.UTC(2026, 0, 1, 0, 0, 0);

  return Array.from({ length: 180 }, (_unused, index) => {
    const open = 190 + index * 0.6;
    const close = open + (index % 2 === 0 ? 1.4 : -0.8);
    const high = Math.max(open, close) + 2.1;
    const low = Math.min(open, close) - 1.7;
    const volume = 950_000 + index * 1_500;

    return [start + index * 86_400_000, open, high, low, close, volume];
  });
};

const installMarketMocks = async (page: Page) => {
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
      close() {
        this.readyState = MockWebSocket.CLOSED;
        this.onclose?.(new Event('close'));
      }
      removeEventListener() {}
      send() {}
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

  await page.route('https://www.googletagmanager.com/gtag/js**', async (route) => {
    await route.fulfill({ body: '', contentType: 'application/javascript', status: 200 });
  });

  await page.route((url) => url.pathname.endsWith('/tickers'), async (route) => {
    await route.fulfill({ body: JSON.stringify({ tickers: [] }), contentType: 'application/json', status: 200 });
  });

  await page.route((url) => url.pathname === '/api/binance', async (route) => {
    await route.fulfill({
      body: JSON.stringify(createMockCandles()),
      contentType: 'application/json',
      status: 200,
    });
  });

  await page.route((url) => url.pathname === '/api/binance/ticker24', async (route) => {
    await route.fulfill({
      body: JSON.stringify({
        tickers: [
          {
            symbol: 'BTCUSDT',
            lastPrice: 100,
            priceChange: 1,
            priceChangePercent: 1,
            highPrice: 102,
            lowPrice: 98,
            volume: 1000,
            quoteVolume: 100_000,
          },
        ],
      }),
      contentType: 'application/json',
      status: 200,
    });
  });

  await page.route((url) => url.pathname === '/api/stocks', async (route) => {
    await route.fulfill({
      body: JSON.stringify(createMockCandles()),
      contentType: 'application/json',
      status: 200,
    });
  });

  await page.route((url) => url.pathname === '/api/stocks/search', async (route) => {
    await route.fulfill({
      body: JSON.stringify({ results: [] }),
      contentType: 'application/json',
      status: 200,
    });
  });

  await page.route((url) => url.pathname === '/api/stocks/snapshots', async (route) => {
    await route.fulfill({
      body: JSON.stringify({
        tickers: [
          {
            symbol: 'AAPL',
            lastPrice: 313.37,
            priceChange: -1.92,
            priceChangePercent: -0.61,
            highPrice: 315.47,
            lowPrice: 310.18,
            volume: 987_660,
            quoteVolume: 309_548_554,
          },
        ],
      }),
      contentType: 'application/json',
      status: 200,
    });
  });

  await page.route((url) => url.pathname === '/api/finnhub/profile', async (route) => {
    await route.fulfill({
      body: JSON.stringify({
        profile: {
          currency: 'USD',
          exchange: 'NASDAQ',
          logo: '',
          name: 'Apple Inc',
        },
      }),
      contentType: 'application/json',
      status: 200,
    });
  });
};

test('stock symbol selection uses stock-specific display labels', async ({ page }) => {
  await installMarketMocks(page);
  await page.goto('/');
  await expect(page.getByRole('button', { name: 'Sign up' })).toBeVisible();
  await expect(page.getByText('BTC/USDT 1D')).toBeVisible();
  await expect(page.getByText('Loading market data')).toHaveCount(0);

  await page.getByRole('button', { name: 'Symbol search' }).click();
  await page.getByRole('tab', { name: 'Stocks' }).click();
  await page.getByLabel('Search symbols').fill('AAPL');
  await page.getByRole('option', { name: /STOCK:AAPL.*Apple Inc/i }).click();

  await expect(page.getByText('STOCK:AAPL')).toBeVisible();
  await expect(page.getByText('NASDAQ').first()).toBeVisible();
  await expect(page.getByText('AAPL 1D')).toBeVisible();
  await expect(page.getByText('AAPL/ 1D')).toHaveCount(0);
  await expect(page.getByText('Stocks · Equity')).toBeVisible();
  await expect(page.getByText('Crypto · Spot')).toHaveCount(0);
  await expect(page.getByText('Volume (shares)')).toBeVisible();
  await expect(page.getByText('Dollar volume')).toBeVisible();
});
