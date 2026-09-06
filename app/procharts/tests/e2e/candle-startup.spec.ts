import { expect, test, type Page } from '@playwright/test';

import { signInAsTestUser } from './support/session';

const candles = Array.from({ length: 300 }, (_, index) => [
  Date.UTC(2025, 9, 1) + index * 86_400_000,
  100,
  102,
  99,
  101,
  10_000,
]);

const installMarketMocks = async (page: Page) => {
  await page.routeWebSocket(/.*/, (socket) => socket.close());
  await page.route('**/api/**', async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === '/api/binance') {
      await route.fulfill({ json: candles });
    } else if (url.pathname.endsWith('/tickers')) {
      await route.fulfill({
        json: { tickers: [{ symbol: 'BTCUSDT', base: 'BTC', quote: 'USDT' }] },
      });
    } else if (url.pathname === '/api/indicators') {
      await route.fulfill({ json: { indicators: [] } });
    } else {
      await route.fulfill({ json: { tickers: [] } });
    }
  });
};

test('a new homepage starts candle history before its JavaScript bundle can execute', async ({
  page,
}) => {
  await installMarketMocks(page);
  let releaseScripts: () => void = () => {};
  const scriptsHeld = new Promise<void>((resolve) => {
    releaseScripts = resolve;
  });
  await page.route('**/_next/static/**/*.js*', async (route) => {
    await scriptsHeld;
    await route.continue();
  });

  const history = page.waitForResponse((response) => {
    const url = new URL(response.url());
    return url.pathname === '/api/binance' && url.searchParams.get('limit') === '300';
  });
  const navigation = page.goto('/', { waitUntil: 'domcontentloaded' });
  try {
    const response = await history;
    expect(response.ok()).toBe(true);
    await expect(page.locator('canvas.chart-canvas')).toHaveCount(0);
  } finally {
    releaseScripts();
  }
  await navigation;
  await expect(page.locator('canvas[data-price-scale-min]').first()).toBeVisible();
});

test('chart settings still open and update the canvas after loading on demand', async ({
  page,
}) => {
  await installMarketMocks(page);
  await signInAsTestUser(page);
  await page.route('**/rest/v1/chart_layouts**', (route) => route.fulfill({ json: [] }));
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto('/');
  await page.locator('button[title="Settings"][aria-label="Settings"]').click();
  const settings = page.getByRole('dialog', { name: 'Settings', exact: true });
  await settings.getByRole('tab', { name: 'Canvas', exact: true }).click();
  await settings.getByRole('button', { name: 'Dark', exact: true }).click();
  await expect(settings.getByRole('button', { name: 'Dark', exact: true })).toHaveAttribute(
    'data-active',
    'true',
  );
  await settings.getByRole('button', { name: 'Ok', exact: true }).click();
  await expect(settings).toHaveCount(0);
  await expect(page.locator('canvas[data-price-scale-min]').first()).toBeVisible();
  expect(errors).toEqual([]);
});

test('a saved chart request does not fetch candles on another route', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem(
      'procharting.candlePreflight',
      '/api/binance?symbol=BTCUSDT&interval=1d&limit=300',
    );
  });
  let candleRequests = 0;
  page.on('request', (request) => {
    if (new URL(request.url()).pathname === '/api/binance') candleRequests += 1;
  });
  await page.goto('/docs/getting-started');
  await expect(page.getByRole('main')).toBeVisible();
  expect(candleRequests).toBe(0);
});
