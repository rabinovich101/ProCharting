import { expect, test, type Page } from '@playwright/test';

import { E2E_BASE_URL, signInAsTestUser } from './support/session';

/**
 * Average True Range Percent end to end: its own pane below the chart, the Length / Smoothing
 * inputs, and the last bar's ATR as a percent of the last close on every timeframe and chart type.
 *
 * Each bar opens at the previous close and its range is the body plus one on each side, so the true
 * range follows the body of a rising wave and differs per bar, per timeframe and per smoothing.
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

interface FixtureBar {
  open: number;
  high: number;
  low: number;
  close: number;
}

const createBars = (interval: string): FixtureBar[] => {
  const step = CLOSE_STEP[interval] ?? 0.5;
  const bars: FixtureBar[] = [];
  for (let index = 0; index < BAR_COUNT; index += 1) {
    const close = Number((100 + step * index + 6 * step * Math.sin(index / 4)).toFixed(2));
    const open = bars[index - 1]?.close ?? close - step;
    bars.push({ open, high: Math.max(open, close) + 1, low: Math.min(open, close) - 1, close });
  }
  return bars;
};

const lastBarStart = (intervalMs: number) =>
  intervalMs >= DAY_MS ? LAST_DAY_START : LAST_DAY_START + DAY_MS - intervalMs;

const createKlines = (interval: string, endTime?: number) => {
  const intervalMs = INTERVAL_MS[interval] ?? HOUR_MS;
  const first = lastBarStart(intervalMs) - (BAR_COUNT - 1) * intervalMs;

  return createBars(interval)
    .map((bar, index) => {
      const time = first + index * intervalMs;
      return [
        time,
        bar.open.toFixed(2),
        bar.high.toFixed(2),
        bar.low.toFixed(2),
        bar.close.toFixed(2),
        '1000.000',
        time + intervalMs - 1,
        (1000 * bar.close).toFixed(2),
        120,
        '550.000',
        (550 * bar.close).toFixed(2),
        '0',
      ];
    })
    .filter(([time]) => endTime === undefined || Number(time) <= endTime);
};

const trueRanges = (bars: FixtureBar[]) =>
  bars.map((bar, index) => {
    if (index === 0) return bar.high - bar.low;
    const previousClose = bars[index - 1].close;
    return Math.max(bar.high - bar.low, Math.abs(bar.high - previousClose), Math.abs(bar.low - previousClose));
  });

/** Pine `ta.rma` / `ta.ema` (both seeded with the first SMA) at the last bar. */
const lastAverage = (values: number[], length: number, smoothing: 'RMA' | 'EMA') => {
  const seed = values.slice(0, length).reduce((sum, value) => sum + value, 0) / length;
  const alpha = smoothing === 'RMA' ? 1 / length : 2 / (length + 1);
  return values.slice(length).reduce((average, value) => alpha * value + (1 - alpha) * average, seed);
};

/** The last bar's ATR as a percent of the last close, as the legend prints it. */
const expectedLastAtrPercent = (interval: string, length: number, smoothing: 'RMA' | 'EMA') => {
  const bars = createBars(interval);
  return ((lastAverage(trueRanges(bars), length, smoothing) / bars.at(-1)!.close) * 100).toFixed(2);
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

  // The alerts store pulls the user's alerts on load; with no Supabase behind the proxy it 500s.
  await page.route(
    (url) => url.pathname === '/rest/v1/chart_alerts' || url.pathname === '/rest/v1/chart_alert_events',
    (route) => route.fulfill({ body: '[]', contentType: 'application/json', status: 200 }),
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

test('ATR % plots the ATR as a percent of the close below the chart on every timeframe', async ({ page }) => {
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
  await picker.getByRole('searchbox', { name: 'Search indicators' }).fill('ATR %');
  const option = picker.getByRole('menuitemcheckbox', { name: /^Average True Range Percent/ });
  await expect(option).toBeVisible();
  await option.click();
  await expect(page.getByRole('button', { name: 'Indicators, 3 active' })).toBeVisible();
  await picker.getByRole('button', { name: 'Close indicators' }).click();

  const paneRow = page.locator('.chart-indicator-pane-row');
  await expect(paneRow).toHaveCount(1);
  await expect(paneRow.locator('canvas')).toHaveAttribute('aria-label', 'ATR % 14 RMA indicator pane');
  const priceRowBottom = await page
    .locator('.chart-price-pane-row')
    .evaluate((row) => row.getBoundingClientRect().bottom);
  const paneTop = await paneRow.evaluate((row) => row.getBoundingClientRect().top);
  expect(paneTop).toBeGreaterThanOrEqual(priceRowBottom - 1);

  const settingsButton = page.getByRole('button', { name: 'Settings for Average True Range Percent' });
  const legendRow = page.locator('.indicator-legend-row').filter({ has: settingsButton });
  const legendValue = legendRow.locator('.indicator-legend-value');
  await expect(legendRow.locator('.indicator-legend-title')).toContainText('ATR % 14 RMA');
  await expect(legendValue).toHaveText(expectedLastAtrPercent('1h', 14, 'RMA'));

  await legendRow.hover();
  await settingsButton.click();
  const settings = page.getByRole('dialog', { name: 'ATR %', exact: true });
  // A cold development server compiles the lazy settings chunk on its first open.
  await expect(settings.getByLabel('Length')).toHaveValue('14', { timeout: 15_000 });
  const smoothing = settings.getByLabel('Smoothing');
  await expect(smoothing).toHaveValue('RMA');

  await settings.getByLabel('Length').fill('7');
  await smoothing.selectOption('EMA');
  await settings.getByRole('button', { name: 'Ok' }).click();
  await expect(settings).toBeHidden();

  await expect(legendRow.locator('.indicator-legend-title')).toContainText('ATR % 7 EMA');
  await expect(paneRow.locator('canvas')).toHaveAttribute('aria-label', 'ATR % 7 EMA indicator pane');
  await expect(legendValue).toHaveText(expectedLastAtrPercent('1h', 7, 'EMA'));
  expect(expectedLastAtrPercent('1h', 7, 'EMA')).not.toBe(expectedLastAtrPercent('1h', 7, 'RMA'));

  for (const timeframe of ['1d', '1w']) {
    await pick(page, 'timeframe', timeframe);
    await expect(legendValue).toHaveText(expectedLastAtrPercent(timeframe, 7, 'EMA'));
  }

  // Other chart types redraw the price pane only; ATR % stays on the real bars.
  const realBarsValue = expectedLastAtrPercent('1w', 7, 'EMA');
  for (const chartStyle of ['heikin-ashi', 'line', 'bars', 'renko']) {
    await pick(page, 'chartStyle', chartStyle);
    await expect(paneRow).toHaveCount(1);
    await expect(legendValue).toHaveText(realBarsValue);
  }

  expect(pageErrors).toEqual([]);
  expect(consoleErrors).toEqual([]);
});
