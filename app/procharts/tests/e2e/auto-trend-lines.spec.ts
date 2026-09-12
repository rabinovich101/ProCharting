import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { expect, test, type Page } from '@playwright/test';

import { TEST_ACCOUNT_LAYOUT_STORAGE_KEY } from './support/chart-layout-storage';
import {
  E2E_SUPABASE_PUBLISHABLE_KEY,
  E2E_SUPABASE_URL,
  signInAsTestUser,
} from './support/session';

/** Ten separated swings touch each boundary of one channel; every interval is deterministic. */
const channelKlines = (interval: string) => {
  const duration = interval === '1w' ? 7 * 86_400_000 : interval === '4h' ? 14_400_000 : 86_400_000;
  const slope = interval === '1w' ? -0.2 : interval === '4h' ? 0 : 0.2;
  const end = Date.UTC(2026, 8, 7);
  return Array.from({ length: 240 }, (_, index) => {
    const close = 100 + slope * index + Math.sin((index * Math.PI) / 12) * 5;
    return [end - (239 - index) * duration, close, close + 1, close - 1, close, 10_000];
  });
};

const installMocks = async (page: Page) => {
  const errors: string[] = [];
  const intervals = new Set<string>();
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
      close() {
        this.readyState = MockWebSocket.CLOSED;
      }
    }
    Object.assign(window, { WebSocket: MockWebSocket });

    // These lines live on canvas, so record actual multi-vertex strokes in the latest frame.
    // Candle wicks, grid lines and badges have fewer points and cannot satisfy this assertion.
    const prototype = CanvasRenderingContext2D.prototype;
    const paths = new WeakMap<CanvasRenderingContext2D, number>();
    const counts = new WeakMap<CanvasRenderingContext2D, Record<string, number>>();
    const originalBeginPath = prototype.beginPath;
    prototype.beginPath = function () {
      paths.set(this, 0);
      originalBeginPath.call(this);
    };
    const originalLineTo = prototype.lineTo;
    prototype.lineTo = function (x, y) {
      paths.set(this, (paths.get(this) ?? 0) + 1);
      originalLineTo.call(this, x, y);
    };
    const originalFillRect = prototype.fillRect;
    prototype.fillRect = function (x, y, width, height) {
      const transform = this.getTransform();
      if (
        x <= 0 &&
        y <= 0 &&
        width * transform.a >= this.canvas.width &&
        height * transform.d >= this.canvas.height
      ) {
        counts.set(this, {});
        this.canvas.dataset.e2eTrendStrokes = '{}';
      }
      originalFillRect.call(this, x, y, width, height);
    };
    const originalStroke = prototype.stroke;
    prototype.stroke = function (path?: Path2D) {
      const color = String(this.strokeStyle);
      if (
        this.canvas.classList.contains('chart-canvas') &&
        (paths.get(this) ?? 0) > 20 &&
        ['#089981', '#f23645'].includes(color)
      ) {
        const frame = counts.get(this) ?? {};
        frame[color] = (frame[color] ?? 0) + 1;
        counts.set(this, frame);
        this.canvas.dataset.e2eTrendStrokes = JSON.stringify(frame);
      }
      Reflect.apply(originalStroke, this, path ? [path] : []);
    };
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
    } else if (url.pathname === '/api/binance') {
      const interval = url.searchParams.get('interval') ?? '1d';
      intervals.add(interval);
      const endTime = Number(url.searchParams.get('endTime') ?? Infinity);
      const startTime = Number(url.searchParams.get('startTime') ?? 0);
      const limit = Number(url.searchParams.get('limit') ?? 1000);
      const candles = channelKlines(interval)
        .filter((candle) => candle[0] <= endTime && candle[0] >= startTime)
        .slice(-limit);
      await route.fulfill({ headers: { 'x-candle-confirmed': 'true' }, json: candles });
    } else if (url.pathname.includes('tickers')) {
      await route.fulfill({
        json: { tickers: [{ symbol: 'BTCUSDT', base: 'BTC', quote: 'USDT' }] },
      });
    } else if (url.pathname === '/api/indicators') {
      await route.fulfill({ json: { indicators: [] } });
    } else {
      await route.fulfill({ json: {} });
    }
  });
  return { errors, intervals };
};

const legendRow = (page: Page) =>
  page.locator('.indicator-legend-row').filter({
    has: page.getByRole('button', { name: 'Settings for Auto Trend Lines', exact: true }),
  });

const assertOneLinePerBoundary = async (page: Page) => {
  await expect(legendRow(page).locator('.indicator-legend-value')).toHaveCount(2);
  await expect
    .poll(async () => {
      const data = await page.locator('canvas.chart-canvas').getAttribute('data-e2e-trend-strokes');
      return JSON.parse(data ?? '{}');
    })
    .toEqual({ '#f23645': 1, '#089981': 1 });
};

const openSettings = async (page: Page) => {
  await legendRow(page).hover();
  await page.getByRole('button', { name: 'Settings for Auto Trend Lines', exact: true }).click();
  return page.getByRole('dialog', { name: 'Auto TL', exact: true });
};

test('Auto TL paints one line per channel boundary through daily, weekly and sideways views', async ({
  page,
}) => {
  const { errors, intervals } = await installMocks(page);
  await page.goto('/');
  await page.getByRole('button', { name: 'Indicators, 2 active', exact: true }).click();
  const picker = page.getByRole('dialog', { name: 'Indicators, metrics, and strategies' });
  await picker.getByRole('searchbox', { name: 'Search indicators' }).fill('Auto Trend Lines');
  await picker.getByRole('menuitemcheckbox', { name: /^Auto Trend Lines/ }).click();
  await picker.getByRole('button', { name: 'Close indicators' }).click();
  await assertOneLinePerBoundary(page);

  const settings = await openSettings(page);
  await expect(settings.getByLabel('Lines per side', { exact: true })).toHaveValue('3');
  await settings.getByLabel('Lines per side', { exact: true }).fill('5');
  await settings.getByLabel('Lookback bars', { exact: true }).fill('200');
  await settings.getByLabel('ATR tolerance', { exact: true }).fill('0.5');
  await settings.getByRole('button', { name: 'Ok', exact: true }).click();
  await assertOneLinePerBoundary(page);

  for (const interval of ['1w', '4h', '1d']) {
    await page.getByRole('button', { name: 'Timeframe', exact: true }).click();
    await page.locator(`#timeframe-menu [data-menu-value="${interval}"]`).click();
    await expect(page.locator('canvas.chart-canvas')).toHaveAttribute(
      'aria-label',
      `BTC/USDT ${interval} chart pane 1`,
    );
    await expect.poll(() => intervals.has(interval)).toBe(true);
    await page.mouse.move(0, 0);
    const lastClose = channelKlines(interval).at(-1)?.[4] ?? Number.NaN;
    await expect
      .poll(async () =>
        Number(
          await page
            .locator('.instrument-legend-field')
            .filter({ has: page.getByText('C', { exact: true }) })
            .locator('em')
            .textContent(),
        ),
      )
      .toBeCloseTo(lastClose, 3);
    await assertOneLinePerBoundary(page);
  }

  await page.reload();
  await assertOneLinePerBoundary(page);
  await expect
    .poll(() =>
      page.evaluate((key) => {
        const state = JSON.parse(localStorage.getItem(key) ?? '{}');
        const active = state.layouts?.find(
          (layout: { id: string }) => layout.id === state.activeId,
        );
        return active?.indicators?.find(
          (indicator: { definitionId: string }) => indicator.definitionId === 'auto-trend-lines',
        )?.settings.period4;
      }, TEST_ACCOUNT_LAYOUT_STORAGE_KEY),
    )
    .toBe(5);

  await page.screenshot({ path: 'test-results/auto-trend-lines/one-line-per-boundary.png' });
  expect(errors).toEqual([]);
});

test('Auto TL length bounds filter, persist, validate and reset in both themes', async ({
  page,
}) => {
  const { errors } = await installMocks(page);
  await page.setViewportSize({ width: 1280, height: 945 });
  await page.goto('/');
  await page.getByRole('button', { name: 'Indicators, 2 active', exact: true }).click();
  const picker = page.getByRole('dialog', { name: 'Indicators, metrics, and strategies' });
  await picker.getByRole('searchbox', { name: 'Search indicators' }).fill('Auto Trend Lines');
  await picker.getByRole('menuitemcheckbox', { name: /^Auto Trend Lines/ }).click();
  await picker.getByRole('button', { name: 'Close indicators' }).click();
  await assertOneLinePerBoundary(page);

  let settings = await openSettings(page);
  await expect(settings.getByLabel('Minimum line length', { exact: true })).toHaveValue('0');
  await expect(settings.getByLabel('Maximum line length', { exact: true })).toHaveValue('0');
  await expect(
    settings.getByText(
      'Filters the span in bars between the first and last confirmed touches. Minimum 0 uses Auto; maximum 0 allows any length.',
    ),
  ).toBeVisible();

  // The fixture's confirmed span is 216 bars, so these bounds must remove its lines.
  await settings.getByLabel('Minimum line length', { exact: true }).fill('100');
  await settings.getByLabel('Maximum line length', { exact: true }).fill('150');
  await settings.getByRole('button', { name: 'Ok', exact: true }).click();
  await expect(page.locator('canvas.chart-canvas')).toHaveAttribute('data-e2e-trend-strokes', '{}');
  settings = await openSettings(page);
  await settings.getByLabel('Minimum line length', { exact: true }).fill('150');
  await settings.getByLabel('Maximum line length', { exact: true }).fill('250');
  await settings.getByRole('button', { name: 'Ok', exact: true }).click();
  await assertOneLinePerBoundary(page);
  await expect(legendRow(page)).toContainText('150–250 bars');

  for (const theme of ['dark', 'light']) {
    await page.evaluate(
      ({ key, theme }) => {
        const state = JSON.parse(localStorage.getItem(key) ?? '{}');
        for (const layout of state.layouts ?? []) layout.theme = theme;
        localStorage.setItem(key, JSON.stringify(state));
      },
      { key: TEST_ACCOUNT_LAYOUT_STORAGE_KEY, theme },
    );
    await page.reload();
    await expect(page.locator('.chart-terminal')).toHaveAttribute('data-theme', theme);
    await assertOneLinePerBoundary(page);
    settings = await openSettings(page);
    await expect(settings.getByLabel('Minimum line length', { exact: true })).toHaveValue('150');
    await expect(settings.getByLabel('Maximum line length', { exact: true })).toHaveValue('250');
    await settings.locator('.indicator-settings-note').scrollIntoViewIfNeeded();
    await settings.getByLabel('Minimum line length', { exact: true }).focus();
    await settings.screenshot({
      path: `test-results/auto-trend-lines/length-settings-${theme}.png`,
    });
    await settings.getByRole('button', { name: 'Cancel', exact: true }).click();
  }

  settings = await openSettings(page);
  await settings.getByLabel('Maximum line length', { exact: true }).fill('9999');
  await settings.getByLabel('Maximum line length', { exact: true }).press('Tab');
  await expect(settings.getByLabel('Maximum line length', { exact: true })).toHaveValue('1500');
  await settings.getByLabel('Minimum line length', { exact: true }).fill('-1');
  await settings.getByLabel('Minimum line length', { exact: true }).press('Tab');
  await expect(settings.getByLabel('Minimum line length', { exact: true })).toHaveValue('0');
  await settings.getByRole('button', { name: 'Cancel', exact: true }).click();
  settings = await openSettings(page);
  await expect(settings.getByLabel('Minimum line length', { exact: true })).toHaveValue('150');
  await expect(settings.getByLabel('Maximum line length', { exact: true })).toHaveValue('250');
  await settings.getByRole('button', { name: 'Defaults', exact: true }).click();
  await expect(settings.getByLabel('Minimum line length', { exact: true })).toHaveValue('0');
  await expect(settings.getByLabel('Maximum line length', { exact: true })).toHaveValue('0');
  await settings.getByRole('button', { name: 'Ok', exact: true }).click();
  await assertOneLinePerBoundary(page);
  await expect(legendRow(page)).not.toContainText('150–250 bars');
  expect(errors).toEqual([]);
});

test('AAOI daily keeps the single candle-consensus support from the reported chart', async ({
  page,
}) => {
  const { errors } = await installMocks(page);
  const fixture = JSON.parse(
    readFileSync(
      resolve(
        __dirname,
        '../../../../docs/benchmarks/auto-trend-consensus-2026-09-12/fixtures/AAOI-1d.json',
      ),
      'utf8',
    ),
  ) as { bars: number[][] };
  await page.setViewportSize({ width: 1585, height: 945 });
  await page.addInitScript(() => {
    class MockEventSource extends EventTarget {
      static readonly CONNECTING = 0;
      static readonly OPEN = 1;
      static readonly CLOSED = 2;
      readyState = MockEventSource.OPEN;
      onerror: ((event: Event) => void) | null = null;
      onmessage: ((event: MessageEvent) => void) | null = null;
      onopen: ((event: Event) => void) | null = null;
      constructor(readonly url: string) {
        super();
      }
      close() {
        this.readyState = MockEventSource.CLOSED;
      }
    }
    Object.assign(window, { EventSource: MockEventSource });
  });
  await page.route('**/api/stocks?**', async (route) => {
    const url = new URL(route.request().url());
    const endTime = Number(url.searchParams.get('endTime') ?? Infinity);
    const startTime = Number(url.searchParams.get('startTime') ?? 0);
    await route.fulfill({
      json: fixture.bars.filter((bar) => bar[0] <= endTime && bar[0] >= startTime),
    });
  });
  await page.goto('/?symbol=STOCK%3AAAOI');
  await page.getByRole('button', { name: 'Watchlist, details, and news', exact: true }).click();
  await page.getByRole('button', { name: 'Indicators, 2 active', exact: true }).click();
  const picker = page.getByRole('dialog', { name: 'Indicators, metrics, and strategies' });
  await picker.getByRole('searchbox', { name: 'Search indicators' }).fill('Auto Trend Lines');
  await picker.getByRole('menuitemcheckbox', { name: /^Auto Trend Lines/ }).click();
  await picker.getByRole('button', { name: 'Close indicators' }).click();
  await expect(legendRow(page).locator('.indicator-legend-value')).toHaveText(['99.32']);
  const canvas = page.locator('canvas.chart-canvas');
  await expect(canvas).toHaveAttribute('data-e2e-trend-strokes', '{"#089981":1}');

  const bounds = await canvas.boundingBox();
  if (!bounds) throw new Error('The AAOI chart has no visible canvas.');
  await page.mouse.move(bounds.x + bounds.width * 0.9, bounds.y + bounds.height * 0.5);
  await page.mouse.wheel(0, 150);
  await page.mouse.move(0, 0);
  await expect(legendRow(page).locator('.indicator-legend-value')).toHaveText(['99.32']);
  await expect(canvas).toHaveAttribute('data-e2e-trend-strokes', '{"#089981":1}');
  await page.screenshot({ path: 'test-results/auto-trend-lines/aaoi-improved.png' });
  expect(errors).toEqual([]);
});
