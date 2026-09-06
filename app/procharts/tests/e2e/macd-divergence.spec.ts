import { expect, test, type Page } from '@playwright/test';

import { signInAsTestUser } from './support/session';

const BULLISH_COLOR = { red: 8, green: 153, blue: 129 };
const BEARISH_COLOR = { red: 242, green: 54, blue: 69 };

/**
 * A seeded random walk whose MACD prints one regular bullish and one regular bearish
 * divergence inside the last 30 bars, so both BUY and SELL badges land in the default view.
 * The generator is the fixture: change the seed and the signals move.
 */
const createMockKlines = () => {
  let state = 230 >>> 0;
  const random = () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 0xffffffff;
  };

  const start = Date.UTC(2026, 0, 1, 0, 0, 0);
  let price = 100;

  return Array.from({ length: 240 }, (_unused, index) => {
    const open = price;
    const close = Math.max(20, open + (random() - 0.5) * 4);
    const high = Math.max(open, close) + random() * 1.5;
    const low = Math.min(open, close) - random() * 1.5;
    price = close;

    return [
      start + index * 60_000,
      open.toFixed(2),
      high.toFixed(2),
      low.toFixed(2),
      close.toFixed(2),
      (15_000 + index * 35).toFixed(2),
    ];
  });
};

const installAppMocks = async (page: Page) => {
  await page.route('**/api/indicators', (route) => route.fulfill({ json: { indicators: [] } }));
  await page.addInitScript(() => {
    class MockWebSocket {
      static readonly CONNECTING = 0;
      static readonly OPEN = 1;
      static readonly CLOSING = 2;
      static readonly CLOSED = 3;

      readyState = MockWebSocket.OPEN;
      onclose: ((event: Event) => void) | null = null;
      onerror: ((event: Event) => void) | null = null;
      onmessage: ((event: MessageEvent) => void) | null = null;
      onopen: ((event: Event) => void) | null = null;

      constructor(readonly url: string) {}

      addEventListener() {}
      close() {}
      removeEventListener() {}
      send() {}
    }

    Object.assign(window, { WebSocket: MockWebSocket });
  });

  // Without this the browser client's `/rest/v1/*` calls fall through the app's Supabase
  // proxy rewrite and 401, which would show up as console noise rather than a real failure.
  await page.route(
    (url) => url.pathname === '/rest/v1/chart_layouts',
    async (route) => {
      const method = route.request().method();
      if (method === 'GET') {
        await route.fulfill({ body: '[]', contentType: 'application/json', status: 200 });
        return;
      }
      if (method === 'POST') {
        await route.fulfill({ body: '[]', contentType: 'application/json', status: 200 });
        return;
      }
      await route.fulfill({ body: '', status: 204 });
    },
  );

  await page.route(
    (url) => url.pathname === '/api/binance',
    async (route) => {
      await route.fulfill({
        body: JSON.stringify(createMockKlines()),
        contentType: 'application/json',
        status: 200,
      });
    },
  );

  await page.route(
    (url) => url.pathname === '/api/binance/tickers',
    async (route) => {
      await route.fulfill({
        body: JSON.stringify({ tickers: [{ symbol: 'BTCUSDT', base: 'BTC', quote: 'USDT' }] }),
        contentType: 'application/json',
        status: 200,
      });
    },
  );

  await page.route('https://www.googletagmanager.com/gtag/js**', async (route) => {
    await route.fulfill({ body: '', contentType: 'application/javascript', status: 200 });
  });
};

/**
 * Counts pixels close to a colour on the indicator pane's own canvas. The BUY/SELL badges and
 * their divergence connectors are canvas fills with no DOM of their own, so the pixels are the
 * only evidence they were painted. The tolerance stays tight enough to exclude the histogram,
 * whose up/down colours (#26a69a / #ef5350) sit near the signal colours.
 */
const countCanvasPixels = async (
  page: Page,
  color: { red: number; green: number; blue: number },
  tolerance = 12,
) =>
  page.evaluate(
    ({ target, allowance }) => {
      const canvas = document.querySelector<HTMLCanvasElement>('.chart-indicator-canvas');
      if (!canvas) throw new Error('The MACD Divergence pane canvas is missing.');

      const context = canvas.getContext('2d');
      if (!context) throw new Error('The MACD Divergence pane canvas has no 2d context.');

      const { data } = context.getImageData(0, 0, canvas.width, canvas.height);
      let matches = 0;
      for (let offset = 0; offset < data.length; offset += 4) {
        if (data[offset + 3]! < 200) continue;
        if (
          Math.abs(data[offset]! - target.red) <= allowance &&
          Math.abs(data[offset + 1]! - target.green) <= allowance &&
          Math.abs(data[offset + 2]! - target.blue) <= allowance
        ) {
          matches += 1;
        }
      }
      return matches;
    },
    { target: color, allowance: tolerance },
  );

test('MACD Divergence stacks below the chart and prints BUY and SELL signals', async ({ page }) => {
  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(message.text());
  });
  page.on('pageerror', (error) => pageErrors.push(error.message));

  await installAppMocks(page);
  await signInAsTestUser(page);
  await page.goto('/');

  await page.getByRole('button', { name: 'Indicators, 2 active' }).click();
  const picker = page.getByRole('dialog', { name: 'Indicators, metrics, and strategies' });
  await picker.getByRole('searchbox', { name: 'Search indicators' }).fill('MACD Divergence');
  const option = picker.getByRole('menuitemcheckbox', { name: /^MACD Divergence/ });
  await expect(option).toBeVisible();
  await option.click();
  await expect(page.getByRole('button', { name: 'Indicators, 3 active' })).toBeVisible();
  await picker.getByRole('button', { name: 'Close indicators' }).click();

  // It gets its own row under the price pane, exactly like RSI or the regular MACD.
  const paneRow = page.locator('.chart-indicator-pane-row');
  await expect(paneRow).toHaveCount(1);
  await expect(paneRow.locator('canvas')).toHaveAttribute(
    'aria-label',
    'MACD Div 12 26 9 5 5 indicator pane',
  );

  const priceRowBottom = await page
    .locator('.chart-price-pane-row')
    .evaluate((row) => row.getBoundingClientRect().bottom);
  const paneTop = await paneRow.evaluate((row) => row.getBoundingClientRect().top);
  expect(paneTop).toBeGreaterThanOrEqual(priceRowBottom - 1);

  const settingsButton = page.getByRole('button', { name: 'Settings for MACD Divergence' });
  const legendRow = page.locator('.indicator-legend-row').filter({ has: settingsButton });
  await legendRow.hover();
  await expect(legendRow.locator('.indicator-legend-title')).toContainText('MACD Div 12 26 9 5 5');

  // The BUY badge, its connector, the SELL badge and its connector are all on the pane canvas.
  await expect.poll(() => countCanvasPixels(page, BULLISH_COLOR)).toBeGreaterThan(60);
  await expect.poll(() => countCanvasPixels(page, BEARISH_COLOR)).toBeGreaterThan(60);

  await settingsButton.click();
  const settings = page.getByRole('dialog', { name: 'MACD Div', exact: true });
  // A cold development server compiles the lazy settings chunk on its first open.
  await expect(settings.getByLabel('Pivot lookback left')).toHaveValue('5', { timeout: 15_000 });
  await expect(settings.getByLabel('Pivot lookback right')).toHaveValue('5');
  await expect(settings.getByLabel('Min lookback range')).toHaveValue('5');
  await expect(settings.getByLabel('Max lookback range')).toHaveValue('60');
  await expect(settings.getByLabel('Fast length')).toHaveValue('12');
  await expect(settings.getByLabel('Slow length')).toHaveValue('26');
  await expect(settings.getByLabel('Signal smoothing')).toHaveValue('9');

  await settings.getByRole('tab', { name: 'Style' }).click();
  await expect(
    settings.locator('.indicator-style-row').filter({ hasText: 'Bullish (BUY) color' }).locator('input[type="color"]'),
  ).toHaveValue('#089981');
  await expect(
    settings.locator('.indicator-style-row').filter({ hasText: 'Bearish (SELL) color' }).locator('input[type="color"]'),
  ).toHaveValue('#f23645');

  expect(pageErrors).toEqual([]);
  expect(consoleErrors).toEqual([]);
});
