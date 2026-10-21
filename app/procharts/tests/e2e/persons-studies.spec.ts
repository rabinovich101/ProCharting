import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { expect, test, type Page } from '@playwright/test';

import { E2E_SUPABASE_PUBLISHABLE_KEY, E2E_SUPABASE_URL, signInAsTestUser } from './support/session';

/**
 * John Person's PMC and PPS on SKHY 1D, against thinkorswim's own chart of 10/21/26
 * (tests/fixtures/thinkorswim-persons-skhy-1d.json): the chart reads SKHY and SPY bars through
 * /api/stocks, and the legends print thinkorswim's values in thinkorswim's colours.
 */

type BarRow = [number, number, number, number, number, number];

const fixture = JSON.parse(
  readFileSync(resolve(__dirname, '../fixtures/thinkorswim-persons-skhy-1d.json'), 'utf8'),
) as { skhy: BarRow[]; spy: BarRow[] };

const BARS_BY_SYMBOL: Record<string, BarRow[]> = { SKHY: fixture.skhy, SPY: fixture.spy };

const installMocks = async (page: Page) => {
  const errors: string[] = [];
  const stockRequests: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text());
  });
  await signInAsTestUser(page);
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
      removeEventListener() {}
      send() {}
      close() {}
    }
    // Stock panes subscribe to the relay over SSE; keep it open and silent.
    class MockEventSource extends EventTarget {
      readyState = 1;
      onerror: ((event: Event) => void) | null = null;
      onmessage: ((event: MessageEvent) => void) | null = null;
      onopen: ((event: Event) => void) | null = null;
      constructor(readonly url: string) {
        super();
      }
      close() {
        this.readyState = 2;
      }
    }
    Object.assign(window, { WebSocket: MockWebSocket, EventSource: MockEventSource });
  });
  await page.route('https://www.googletagmanager.com/gtag/js**', (route) =>
    route.fulfill({ status: 200, body: '' }),
  );
  await page.route('**/rest/v1/chart_layouts**', (route) => route.fulfill({ json: [] }));
  await page.route('**/api/**', async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === '/api/auth/config') {
      await route.fulfill({
        json: { url: E2E_SUPABASE_URL, publishableKey: E2E_SUPABASE_PUBLISHABLE_KEY },
      });
    } else if (url.pathname === '/api/stocks') {
      const symbol = url.searchParams.get('symbol') ?? '';
      stockRequests.push(`${symbol} ${url.searchParams.get('interval')}`);
      const endTime = Number(url.searchParams.get('endTime') ?? Infinity);
      const limit = Number(url.searchParams.get('limit') ?? 1000);
      await route.fulfill({
        headers: { 'x-candle-confirmed': 'true' },
        json: (BARS_BY_SYMBOL[symbol] ?? []).filter(([time]) => time <= endTime).slice(-limit),
      });
    } else if (url.pathname === '/api/stocks/snapshots') {
      await route.fulfill({ json: { tickers: [] } });
    } else if (url.pathname === '/api/stocks/events') {
      await route.fulfill({ json: { earnings: [], dividends: [], splits: [] } });
    } else if (url.pathname === '/api/indicators') {
      await route.fulfill({ json: { indicators: [] } });
    } else if (url.pathname === '/api/telemetry') {
      await route.fulfill({ status: 204, body: '' });
    } else {
      await route.fulfill({ json: {} });
    }
  });
  return { errors, stockRequests };
};

const addIndicator = async (page: Page, activeBefore: number, query: string, option: RegExp) => {
  await page
    .getByRole('button', { name: `Indicators, ${activeBefore} active`, exact: true })
    .click();
  const picker = page.getByRole('dialog', { name: 'Indicators, metrics, and strategies' });
  await picker.getByRole('searchbox', { name: 'Search indicators' }).fill(query);
  await picker.getByRole('menuitemcheckbox', { name: option }).click();
  await picker.getByRole('button', { name: 'Close indicators' }).click();
  await expect(
    page.getByRole('button', { name: `Indicators, ${activeBefore + 1} active`, exact: true }),
  ).toBeVisible();
};

const legendRow = (page: Page, name: string) =>
  page.locator('.indicator-legend-row').filter({
    has: page.getByRole('button', { name: `Settings for ${name}`, exact: true }),
  });

test('PMC and PPS on SKHY 1D print thinkorswim values in thinkorswim colours', async ({ page }) => {
  test.setTimeout(90_000);
  const { errors, stockRequests } = await installMocks(page);
  await page.goto('/?symbol=STOCK%3ASKHY');
  await expect(page.getByRole('button', { name: 'Timeframe' })).toContainText('1D');

  await addIndicator(page, 2, 'Persons Market Catcher', /^Persons Market Catcher/);
  await addIndicator(page, 3, "Person's Pivot Study", /^Person's Pivot Study/);

  const pmc = legendRow(page, 'Persons Market Catcher');
  await expect(pmc.locator('.indicator-legend-title')).toContainText('PMC SPY 20 7');
  await expect(page.locator('.chart-indicator-pane-row canvas')).toHaveAttribute(
    'aria-label',
    'PMC SPY 20 7 indicator pane',
  );
  // thinkorswim: Diff -25.3317 (red, lagging), DiffMA -21.6603 (blue, falling).
  const pmcValues = pmc.locator('.indicator-legend-value');
  await expect(pmcValues).toHaveText(['-21.66', '-25.33']);
  await expect(pmcValues.nth(0)).toHaveCSS('color', 'rgb(0, 0, 255)');
  await expect(pmcValues.nth(1)).toHaveCSS('color', 'rgb(255, 0, 0)');
  expect(stockRequests).toContain('SPY 1d');

  // thinkorswim: slowAvg 144.58 (cyan), fastAvg 141.15 (gold).
  const pps = legendRow(page, "Person's Pivot Study");
  await expect(pps.locator('.indicator-legend-title')).toContainText('PPS 4 7');
  const ppsValues = pps.locator('.indicator-legend-value');
  await expect(ppsValues).toHaveText(['144.58', '141.15']);
  await expect(ppsValues.nth(0)).toHaveCSS('color', 'rgb(85, 255, 255)');
  await expect(ppsValues.nth(1)).toHaveCSS('color', 'rgb(231, 198, 0)');

  expect(errors).toEqual([]);
});
