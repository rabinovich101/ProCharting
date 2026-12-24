import { expect, test, type Page } from '@playwright/test';

import { TEST_ACCOUNT_LAYOUT_STORAGE_KEY } from './support/chart-layout-storage';
import { E2E_BASE_URL, signInAsTestUser } from './support/session';

/**
 * Moving Average Distance and EMA 20/50/100/200 share a price fixture and reference averages.
 *
 * Closes follow a rising wave whose step differs per timeframe, so each timeframe, each length and
 * SMA vs EMA print different values. Each bar opens at the previous close, so a Heikin Ashi close
 * (open + high + low + close) / 4 differs from the real close by a varying amount: a pane computed
 * on Heikin Ashi bars would print a different value than one computed on the real bars.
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

/** Pine `ta.sma` / `ta.ema` (seeded with the first SMA) at the last bar. */
const lastAverage = (values: number[], length: number, maType: 'SMA' | 'EMA') => {
  const seed = values.slice(0, length).reduce((sum, value) => sum + value, 0) / length;
  if (maType === 'SMA') {
    return values.slice(-length).reduce((sum, value) => sum + value, 0) / length;
  }
  const alpha = 2 / (length + 1);
  return values.slice(length).reduce((average, value) => alpha * value + (1 - alpha) * average, seed);
};

/** Percent distance of the last close from its average, as the legend prints it. */
const expectedLastDistance = (
  interval: string,
  length: number,
  maType: 'SMA' | 'EMA',
  closeOf: (bar: FixtureBar) => number = (bar) => bar.close,
) => {
  const closes = createBars(interval).map(closeOf);
  const average = lastAverage(closes, length, maType);
  return (((closes.at(-1)! - average) / average) * 100).toFixed(2);
};

const heikinAshiClose = (bar: FixtureBar) => (bar.open + bar.high + bar.low + bar.close) / 4;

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
  await page.route(
    (url) => url.pathname === '/rest/v1/chart_alerts' || url.pathname === '/rest/v1/chart_alert_events',
    (route) => route.fulfill({ json: [] }),
  );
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

const addStudy = async (page: Page, name: string) => {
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
  await picker.getByRole('searchbox', { name: 'Search indicators' }).fill(name);
  const option = picker.getByRole('menuitemcheckbox', { name });
  await expect(option).toBeVisible();
  await option.click();
  await expect(page.getByRole('button', { name: 'Indicators, 3 active' })).toBeVisible();
  await picker.getByRole('button', { name: 'Close indicators' }).click();
  return { consoleErrors, pageErrors };
};

test('EMA 20/50/100/200 overlays four close averages and survives reload', async ({ page }) => {
  const name = 'EMA 20/50/100/200';
  const { consoleErrors, pageErrors } = await addStudy(page, name);
  const settingsButton = page.getByRole('button', { name: `Settings for ${name}` });
  const row = page.locator('.indicator-legend-row').filter({ has: settingsButton });
  const values = row.locator('.indicator-legend-value');
  const closes = createBars('1h').map((bar) => bar.close);
  const lengths = [20, 50, 100, 200];
  const expected = lengths.map((length) => lastAverage(closes, length, 'EMA').toFixed(2));
  await expect(row.locator('.indicator-legend-title')).toHaveText(name);
  await expect(values).toHaveText(expected);
  await expect(page.locator('.chart-indicator-pane-row')).toHaveCount(0);
  await expect(values.nth(0)).toHaveCSS('color', 'rgb(242, 54, 69)');
  await expect(values.nth(1)).toHaveCSS('color', 'rgb(255, 152, 0)');
  await expect(values.nth(2)).toHaveCSS('color', 'rgb(0, 188, 212)');
  await expect(values.nth(3)).toHaveCSS('color', 'rgb(41, 98, 255)');

  await row.hover();
  await settingsButton.click();
  const settings = page.getByRole('dialog', { name: 'EMA', exact: true });
  await expect(settings.getByLabel('Source')).toHaveValue('close', { timeout: 15_000 });
  for (const [index, length] of lengths.entries()) {
    await expect(settings.getByLabel(`Length ${index + 1}`)).toHaveValue(String(length));
  }
  await settings.getByRole('tab', { name: 'Style', exact: true }).click();
  const colors = ['#f23645', '#ff9800', '#00bcd4', '#2962ff'];
  for (const [index, color] of colors.entries()) {
    await expect(settings.getByLabel(`EMA ${index + 1} color`, { exact: true })).toHaveValue(color);
  }
  await settings.getByRole('button', { name: 'Ok' }).click();
  await expect
    .poll(() => page.evaluate((key) => localStorage.getItem(key), TEST_ACCOUNT_LAYOUT_STORAGE_KEY))
    .toContain('ema-ribbon');
  await page.reload();
  await expect(values).toHaveText(expected);
  expect(pageErrors).toEqual([]);
  expect(consoleErrors).toEqual([]);
});

test('Moving Average Distance plots close vs MA percent below the chart on every timeframe', async ({
  page,
}) => {
  const { consoleErrors, pageErrors } = await addStudy(page, 'Moving Average Distance');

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
  await expect(legendValue).toHaveText(expectedLastDistance('1h', 20, 'SMA'));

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
  await expect(legendValue).toHaveText(expectedLastDistance('1h', 10, 'EMA'));
  expect(expectedLastDistance('1h', 10, 'EMA')).not.toBe(expectedLastDistance('1h', 10, 'SMA'));

  for (const timeframe of ['1d', '1w']) {
    await pick(page, 'timeframe', timeframe);
    await expect(legendValue).toHaveText(expectedLastDistance(timeframe, 10, 'EMA'));
  }

  // Other chart types redraw the price pane only; the distance stays on the real closes.
  const realCloseDistance = expectedLastDistance('1w', 10, 'EMA');
  expect(expectedLastDistance('1w', 10, 'EMA', heikinAshiClose)).not.toBe(realCloseDistance);
  for (const chartStyle of ['heikin-ashi', 'line', 'bars', 'renko']) {
    await pick(page, 'chartStyle', chartStyle);
    await expect(paneRow).toHaveCount(1);
    await expect(legendValue).toHaveText(realCloseDistance);
  }

  expect(pageErrors).toEqual([]);
  expect(consoleErrors).toEqual([]);
});
