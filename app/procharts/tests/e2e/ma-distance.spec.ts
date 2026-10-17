import { expect, test, type Page } from '@playwright/test';

import { E2E_BASE_URL, signInAsTestUser } from './support/session';

/**
 * Moving Average Distance end to end: its own pane below the chart, the Length / Source / MA type
 * inputs, and one value per bar on every timeframe and chart type.
 *
 * Closes rise by a fixed step per bar, so every average lags the close by a known amount and the
 * expected percent is exact: an SMA(n) lags by step * (n - 1) / 2, a converged EMA(n) by
 * step * (n - 1) / 2 too. The step differs per timeframe, so each timeframe shows its own value.
 */

const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;
const LAST_DAY_START = Date.UTC(2026, 8, 21);
const BAR_COUNT = 300;

const INTERVAL_MS: Record<string, number> = {
  '1h': HOUR_MS,
  '1d': DAY_MS,
  '1w': 7 * DAY_MS,
};
const CLOSE_STEP: Record<string, number> = { '1h': 0.5, '1d': 1, '1w': 2 };

const lastBarStart = (intervalMs: number) =>
  intervalMs >= DAY_MS ? LAST_DAY_START : LAST_DAY_START + DAY_MS - intervalMs;

const createKlines = (interval: string, endTime?: number) => {
  const intervalMs = INTERVAL_MS[interval] ?? HOUR_MS;
  const step = CLOSE_STEP[interval] ?? 0.5;
  const last = lastBarStart(intervalMs);
  const first = last - (BAR_COUNT - 1) * intervalMs;

  return Array.from({ length: BAR_COUNT }, (_unused, index) => {
    const time = first + index * intervalMs;
    const close = 100 + step * index;
    const open = close - step;
    return [
      time,
      open.toFixed(2),
      (close + 1).toFixed(2),
      (open - 1).toFixed(2),
      close.toFixed(2),
      '1000.000',
      time + intervalMs - 1,
      (1000 * close).toFixed(2),
      120,
      '550.000',
      (550 * close).toFixed(2),
      '0',
    ];
  }).filter(([time]) => endTime === undefined || Number(time) <= endTime);
};

/** Percent distance of the last close from its average, as the legend prints it. */
const expectedLastDistance = (interval: string, length: number) => {
  const step = CLOSE_STEP[interval] ?? 0.5;
  const lastClose = 100 + step * (BAR_COUNT - 1);
  const average = lastClose - (step * (length - 1)) / 2;
  return (((lastClose - average) / average) * 100).toFixed(2);
};

const installChartMocks = async (page: Page) => {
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

  await page.route(
    (url) => url.pathname === '/api/binance',
    async (route) => {
      const url = new URL(route.request().url());
      const interval = url.searchParams.get('interval') ?? '1h';
      const endTimeParam = url.searchParams.get('endTime');
      const body = createKlines(interval, endTimeParam === null ? undefined : Number(endTimeParam));
      await route.fulfill({ body: JSON.stringify(body), contentType: 'application/json', status: 200 });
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

  await page.route('**/api/indicators', (route) => route.fulfill({ json: { indicators: [] } }));
  // No collector runs in the e2e environment; unanswered, the heartbeat logs a 503.
  await page.route('**/api/telemetry', (route) => route.fulfill({ status: 204, body: '' }));

  // Without this the browser client's `/rest/v1/*` calls fall through the app's Supabase
  // proxy rewrite and 401, which would show up as console noise rather than a real failure.
  await page.route(
    (url) => url.pathname === '/rest/v1/chart_layouts',
    async (route) => {
      const method = route.request().method();
      if (method === 'GET' || method === 'POST') {
        await route.fulfill({ body: '[]', contentType: 'application/json', status: 200 });
        return;
      }
      await route.fulfill({ body: '', status: 204 });
    },
  );

  await page.route('https://www.googletagmanager.com/gtag/js**', async (route) => {
    await route.fulfill({ body: '', contentType: 'application/javascript', status: 200 });
  });
};

const pick = async (page: Page, menuKey: 'timeframe' | 'chartStyle', value: string) => {
  await page.click(`button[aria-label="${menuKey === 'timeframe' ? 'Timeframe' : 'Chart type'}"]`);
  await expect(page.locator(`#${menuKey}-menu`)).toBeVisible();
  await page.locator(`#${menuKey}-menu [data-menu-value="${value}"]`).click();
  await expect(page.locator(`#${menuKey}-menu`)).toBeHidden();
};

test('Moving Average Distance plots close vs MA percent below the chart on every timeframe', async ({
  page,
}) => {
  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(message.text());
  });
  page.on('pageerror', (error) => pageErrors.push(error.message));

  await installChartMocks(page);
  await signInAsTestUser(page);
  await page.goto(`${E2E_BASE_URL}/?symbol=BTCUSDT`);
  await expect(page.locator('canvas.chart-canvas').first()).toBeVisible();
  await pick(page, 'timeframe', '1h');

  await page.getByRole('button', { name: 'Indicators, 2 active' }).click();
  const picker = page.getByRole('dialog', { name: 'Indicators, metrics, and strategies' });
  await picker.getByRole('searchbox', { name: 'Search indicators' }).fill('Moving Average Distance');
  const option = picker.getByRole('menuitemcheckbox', { name: /^Moving Average Distance/ });
  await expect(option).toBeVisible();
  await option.click();
  await expect(page.getByRole('button', { name: 'Indicators, 3 active' })).toBeVisible();
  await picker.getByRole('button', { name: 'Close indicators' }).click();

  const paneRow = page.locator('.chart-indicator-pane-row');
  await expect(paneRow).toHaveCount(1);
  await expect(paneRow.locator('canvas')).toHaveAttribute(
    'aria-label',
    'MA Distance % 20 close SMA indicator pane',
  );
  const priceRowBottom = await page
    .locator('.chart-price-pane-row')
    .evaluate((row) => row.getBoundingClientRect().bottom);
  const paneTop = await paneRow.evaluate((row) => row.getBoundingClientRect().top);
  expect(paneTop).toBeGreaterThanOrEqual(priceRowBottom - 1);

  const settingsButton = page.getByRole('button', { name: 'Settings for Moving Average Distance' });
  const legendRow = page.locator('.indicator-legend-row').filter({ has: settingsButton });
  const legendValue = legendRow.locator('.indicator-legend-value');
  await expect(legendRow.locator('.indicator-legend-title')).toContainText('MA Distance % 20 close SMA');
  await expect(legendValue).toHaveText(expectedLastDistance('1h', 20));

  await legendRow.hover();
  await settingsButton.click();
  const settings = page.getByRole('dialog', { name: 'MA Distance %', exact: true });
  // A cold development server compiles the lazy settings chunk on its first open.
  await expect(settings.getByLabel('Length')).toHaveValue('20', { timeout: 15_000 });
  await expect(settings.getByLabel('Source')).toHaveValue('close');
  const maType = settings.getByLabel('MA type');
  await expect(maType).toHaveValue('SMA');
  await expect(maType.locator('option')).toHaveText(['RMA', 'SMA', 'EMA', 'WMA']);

  await settings.getByLabel('Length').fill('10');
  await maType.selectOption('EMA');
  await settings.getByRole('button', { name: 'Ok' }).click();
  await expect(settings).toBeHidden();

  await expect(legendRow.locator('.indicator-legend-title')).toContainText('MA Distance % 10 close EMA');
  await expect(paneRow.locator('canvas')).toHaveAttribute(
    'aria-label',
    'MA Distance % 10 close EMA indicator pane',
  );
  await expect(legendValue).toHaveText(expectedLastDistance('1h', 10));

  for (const timeframe of ['1d', '1w']) {
    await pick(page, 'timeframe', timeframe);
    await expect(legendValue).toHaveText(expectedLastDistance(timeframe, 10));
  }

  // Other chart types redraw the price pane only; the distance is still close vs MA per bar.
  for (const chartStyle of ['heikin-ashi', 'line', 'bars', 'renko']) {
    await pick(page, 'chartStyle', chartStyle);
    await expect(paneRow).toHaveCount(1);
    await expect(legendValue).toHaveText(expectedLastDistance('1w', 10));
  }

  expect(pageErrors).toEqual([]);
  expect(consoleErrors).toEqual([]);
});
