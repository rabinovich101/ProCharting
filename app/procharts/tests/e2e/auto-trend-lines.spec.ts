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
  page.on('response', (response) => {
    if (response.status() >= 400) errors.push(`HTTP ${response.status()}: ${response.url()}`);
  });
  page.on('requestfailed', (request) => {
    const reason = request.failure()?.errorText;
    if (reason !== 'net::ERR_ABORTED') errors.push(`Request failed: ${request.url()} (${reason})`);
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
    const endpoints = new WeakMap<
      CanvasRenderingContext2D,
      { startX: number; startY: number; endX: number; endY: number }
    >();
    const counts = new WeakMap<CanvasRenderingContext2D, Record<string, number>>();
    const originalBeginPath = prototype.beginPath;
    prototype.beginPath = function () {
      paths.set(this, 0);
      endpoints.delete(this);
      originalBeginPath.call(this);
    };
    const originalMoveTo = prototype.moveTo;
    prototype.moveTo = function (x, y) {
      endpoints.set(this, { startX: x, startY: y, endX: x, endY: y });
      originalMoveTo.call(this, x, y);
    };
    const originalLineTo = prototype.lineTo;
    prototype.lineTo = function (x, y) {
      paths.set(this, (paths.get(this) ?? 0) + 1);
      const endpoint = endpoints.get(this) ?? { startX: x, startY: y, endX: x, endY: y };
      endpoint.endX = x;
      endpoint.endY = y;
      endpoints.set(this, endpoint);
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
        this.canvas.dataset.e2eTrendPaths = '[]';
        this.canvas.dataset.e2ePivotLabels = '{}';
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
        // No trend line is dashed, broken or not. A dashed stroke is keyed apart so a return to
        // the old dashed style cannot pass as the same count.
        const dashed = this.getLineDash().length > 0;
        const key = dashed ? `${color} dashed` : color;
        const frame = counts.get(this) ?? {};
        frame[key] = (frame[key] ?? 0) + 1;
        counts.set(this, frame);
        this.canvas.dataset.e2eTrendStrokes = JSON.stringify(frame);
        const framePaths = JSON.parse(this.canvas.dataset.e2eTrendPaths ?? '[]') as unknown[];
        framePaths.push({ color, dashed, ...endpoints.get(this) });
        this.canvas.dataset.e2eTrendPaths = JSON.stringify(framePaths);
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
  await expect(settings.getByLabel('Maximum line length', { exact: true })).toHaveValue('9999');
  await settings.getByLabel('Maximum line length', { exact: true }).fill('60000');
  await settings.getByLabel('Maximum line length', { exact: true }).press('Tab');
  await expect(settings.getByLabel('Maximum line length', { exact: true })).toHaveValue('50000');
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

const installStockFixture = async (page: Page, relativeFixture: string) => {
  const fixture = JSON.parse(
    readFileSync(resolve(__dirname, '../../../../docs/benchmarks', relativeFixture), 'utf8'),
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
  return fixture;
};

test('AAOI daily keeps its consensus support, the short resistance, and the channel rail under it', async ({
  page,
}) => {
  const { errors } = await installMocks(page);
  await installStockFixture(page, 'auto-trend-consensus-2026-09-12/fixtures/AAOI-1d.json');
  await page.goto('/?symbol=STOCK%3AAAOI');
  await page.getByRole('button', { name: 'Watchlist, details, and news', exact: true }).click();
  await page.getByRole('button', { name: 'Indicators, 2 active', exact: true }).click();
  const picker = page.getByRole('dialog', { name: 'Indicators, metrics, and strategies' });
  await picker.getByRole('searchbox', { name: 'Search indicators' }).fill('Auto Trend Lines');
  await picker.getByRole('menuitemcheckbox', { name: /^Auto Trend Lines/ }).click();
  await picker.getByRole('button', { name: 'Close indicators' }).click();
  // The established support remains exact and the 60-bar falling resistance is independent. The
  // third line is that resistance's channel partner: the lower rail of the May-July decline,
  // eight ATR under price and drawn only because the rail price is pressed against is drawn.
  const values = ['113.62', '103.89', '19.56'];
  const strokes = '{"#f23645":1,"#089981":2}';
  await expect(legendRow(page).locator('.indicator-legend-value')).toHaveText(values);
  const canvas = page.locator('canvas.chart-canvas');
  await expect(canvas).toHaveAttribute('data-e2e-trend-strokes', strokes);

  const bounds = await canvas.boundingBox();
  if (!bounds) throw new Error('The AAOI chart has no visible canvas.');
  await page.mouse.move(bounds.x + bounds.width * 0.9, bounds.y + bounds.height * 0.5);
  await page.mouse.wheel(0, 150);
  await page.mouse.move(0, 0);
  await expect(legendRow(page).locator('.indicator-legend-value')).toHaveText(values);
  await expect(canvas).toHaveAttribute('data-e2e-trend-strokes', strokes);
  await page.screenshot({ path: 'test-results/auto-trend-lines/aaoi-improved.png' });
  expect(errors).toEqual([]);
});

test('COST weekly draws the support the 2026-09-21 low turned on beside both existing supports', async ({
  page,
}, testInfo) => {
  const devtools = await page.context().newCDPSession(page);
  const exceptions: string[] = [];
  devtools.on('Runtime.exceptionThrown', ({ exceptionDetails }) => {
    exceptions.push(exceptionDetails.exception?.description ?? exceptionDetails.text);
  });
  await devtools.send('Runtime.enable');
  const { errors } = await installMocks(page);
  const fixture = await installStockFixture(
    page,
    'auto-trend-forming-contact-2026-10-07/fixtures/COST-1w.json',
  );
  await page.goto('/?symbol=STOCK%3ACOST');
  await page.getByRole('button', { name: 'Watchlist, details, and news', exact: true }).click();
  await page.getByRole('button', { name: 'Timeframe', exact: true }).click();
  await page.locator('#timeframe-menu [data-menu-value="1w"]').click();
  const canvas = page.locator('canvas.chart-canvas');
  await expect(canvas).toHaveAttribute('aria-label', 'COST 1w chart pane 1');
  await page.getByRole('button', { name: 'Indicators, 2 active', exact: true }).click();
  const picker = page.getByRole('dialog', { name: 'Indicators, metrics, and strategies' });
  await picker.getByRole('searchbox', { name: 'Search indicators' }).fill('Auto Trend Lines');
  await picker.getByRole('menuitemcheckbox', { name: /^Auto Trend Lines/ }).click();
  await picker.getByRole('button', { name: 'Close indicators' }).click();

  // The reported settings, with the one extra slot a merged duplicate of the 939.84 support uses.
  const settings = await openSettings(page);
  await settings.getByLabel('Pivot strength', { exact: true }).fill('8');
  await settings.getByLabel('Lookback bars', { exact: true }).fill('15000');
  await settings.getByLabel('Lines per side', { exact: true }).fill('4');
  await settings.getByLabel('Maximum line length', { exact: true }).fill('15000');
  await settings.getByLabel('ATR tolerance', { exact: true }).fill('0.4');
  await settings.getByRole('button', { name: 'Ok', exact: true }).click();
  await page.mouse.move(0, 0);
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
    .toBeCloseTo(fixture.bars.at(-1)?.[4] ?? Number.NaN, 2);

  // 874.26 runs through the 2024-08-05 and 2025-12-15 lows and counts the low two weeks before
  // the last bar, which a confirmed contact would not reach for two more weeks.
  await expect(legendRow(page).locator('.indicator-legend-value')).toHaveText([
    '1.02K',
    '939.84',
    '874.26',
    '914.31',
  ]);
  await expect(canvas).toHaveAttribute('data-e2e-trend-strokes', '{"#f23645":1,"#089981":3}');
  const supports = (await paintedTrendPaths(page)).filter((path) => path.color === '#089981');
  for (const support of supports) expect(support.endY).toBeLessThan(support.startY);
  await page.screenshot({ path: 'test-results/auto-trend-lines/cost-weekly-forming-contact.png' });
  await testInfo.attach('cost-trend-devtools', {
    body: JSON.stringify({ exceptions, errors }),
    contentType: 'application/json',
  });
  await devtools.detach();
  expect(exceptions).toEqual([]);
  expect(errors).toEqual([]);
});

type PaintedTrendPath = {
  color: string;
  /** No trend line is dashed; the recorder keys a dashed stroke apart so one cannot pass unseen. */
  dashed: boolean;
  startX: number;
  startY: number;
  endX: number;
  endY: number;
};

const paintedTrendPaths = async (page: Page): Promise<PaintedTrendPath[]> =>
  JSON.parse(
    (await page.locator('canvas.chart-canvas').getAttribute('data-e2e-trend-paths')) ?? '[]',
  ) as PaintedTrendPath[];

const openFrozenStock = async (page: Page, symbol: string, interval: '1d' | '1w') => {
  const { errors } = await installMocks(page);
  const fixture = await installStockFixture(
    page,
    `auto-trend-generalization-2026-09-12/fixtures/${symbol}-${interval}.json`,
  );
  await page.goto(`/?symbol=STOCK%3A${symbol}`);
  await page.getByRole('button', { name: 'Watchlist, details, and news', exact: true }).click();
  if (interval !== '1d') {
    await page.getByRole('button', { name: 'Timeframe', exact: true }).click();
    await page.locator(`#timeframe-menu [data-menu-value="${interval}"]`).click();
  }
  await expect(page.locator('canvas.chart-canvas')).toHaveAttribute(
    'aria-label',
    `${symbol} ${interval} chart pane 1`,
  );
  await page.getByRole('button', { name: 'Indicators, 2 active', exact: true }).click();
  const picker = page.getByRole('dialog', { name: 'Indicators, metrics, and strategies' });
  await picker.getByRole('searchbox', { name: 'Search indicators' }).fill('Auto Trend Lines');
  await picker.getByRole('menuitemcheckbox', { name: /^Auto Trend Lines/ }).click();
  await picker.getByRole('button', { name: 'Close indicators' }).click();
  await page.evaluate((key) => {
    const state = JSON.parse(localStorage.getItem(key) ?? '{}');
    for (const layout of state.layouts ?? []) layout.theme = 'dark';
    localStorage.setItem(key, JSON.stringify(state));
  }, TEST_ACCOUNT_LAYOUT_STORAGE_KEY);
  await page.reload();
  await expect(page.locator('.chart-terminal')).toHaveAttribute('data-theme', 'dark');
  await page.mouse.move(0, 0);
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
    .toBeCloseTo(fixture.bars.at(-1)?.[4] ?? Number.NaN, 2);
  return { errors, fixture };
};

test('WDC weekly draws the recent rising support shown in the manual reference', async ({
  page,
}) => {
  const { errors } = await openFrozenStock(page, 'WDC', '1w');
  const values = legendRow(page).locator('.indicator-legend-value');
  await expect(values).toHaveCount(1);
  // A recent support must follow the rally into the correction, not the obsolete 21-dollar base.
  await expect.poll(async () => Number(await values.textContent())).toBeGreaterThan(390);
  await expect.poll(async () => Number(await values.textContent())).toBeLessThan(435);
  await expect(page.locator('canvas.chart-canvas')).toHaveAttribute(
    'data-e2e-trend-strokes',
    '{"#089981":1}',
  );
  const [support] = await paintedTrendPaths(page);
  expect(support.endY).toBeLessThan(support.startY);
  await page.screenshot({ path: 'test-results/auto-trend-lines/wdc-weekly-improved.png' });
  expect(errors).toEqual([]);
});

test('VST weekly rejects the rising resistance spanning years without candle contact', async ({
  page,
}) => {
  const { errors } = await openFrozenStock(page, 'VST', '1w');
  await expect.poll(async () => (await paintedTrendPaths(page)).length).toBeGreaterThan(1);
  const paths = await paintedTrendPaths(page);
  const resistances = paths.filter((path) => path.color === '#f23645');
  // Any surviving resistance belongs to the recent decline; the 2017-origin phantom rose.
  expect(resistances.length).toBeGreaterThan(0);
  for (const resistance of resistances) expect(resistance.endY).toBeGreaterThan(resistance.startY);
  expect(paths.filter((path) => path.color === '#089981').length).toBeGreaterThan(0);
  const values = await legendRow(page).locator('.indicator-legend-value').allTextContents();
  expect(values.every((value) => Number(value) < 200)).toBe(true);
  expect(errors).toEqual([]);
});

test('VST daily preserves distinct green supports and separates long from local resistance', async ({
  page,
}) => {
  const { errors } = await openFrozenStock(page, 'VST', '1d');
  const canvas = page.locator('canvas.chart-canvas');
  // The third red stroke is the six-week ceiling price cleared on September 3, kept as the
  // structure that was just given up and drawn like every other line.
  const strokes = '{"#f23645":3,"#089981":3}';
  await expect(canvas).toHaveAttribute('data-e2e-trend-strokes', strokes);
  const bounds = await canvas.boundingBox();
  if (!bounds) throw new Error('The VST chart has no visible canvas.');
  await page.mouse.move(bounds.x + bounds.width * 0.9, bounds.y + bounds.height * 0.5);
  for (let step = 0; step < 3; step += 1) {
    await page.mouse.wheel(0, 300);
    await page.evaluate(() => new Promise(requestAnimationFrame));
  }
  await page.mouse.move(0, 0);
  await expect(canvas).toHaveAttribute('data-e2e-trend-strokes', strokes);
  const paths = await paintedTrendPaths(page);
  const resistances = paths.filter((path) => path.color === '#f23645');
  expect(resistances).toHaveLength(3);
  for (const resistance of resistances) expect(resistance.endY).toBeGreaterThan(resistance.startY);
  const spans = resistances.map((path) => path.endX - path.startX).sort((a, b) => a - b);
  expect(spans[2]).toBeGreaterThan(spans[0] * 1.25);
  const supports = paths.filter((path) => path.color === '#089981');
  expect(supports.filter((path) => path.endY < path.startY)).toHaveLength(2);
  expect(supports.filter((path) => path.endY > path.startY)).toHaveLength(1);
  await page.screenshot({ path: 'test-results/auto-trend-lines/vst-daily-improved.png' });
  expect(errors).toEqual([]);
});

test('ON keeps one rising support with candle-local ATR tolerance across daily and weekly views', async ({
  page,
}, testInfo) => {
  const devtools = await page.context().newCDPSession(page);
  const exceptions: string[] = [];
  devtools.on('Runtime.exceptionThrown', ({ exceptionDetails }) => {
    exceptions.push(exceptionDetails.exception?.description ?? exceptionDetails.text);
  });
  await devtools.send('Runtime.enable');
  await devtools.send('Performance.enable');
  const { errors } = await openFrozenStock(page, 'ON', '1d');
  const canvas = page.locator('canvas.chart-canvas');
  const values = legendRow(page).locator('.indicator-legend-value');

  for (const interval of ['1d', '1w', '1d'] as const) {
    if (!(await canvas.getAttribute('aria-label'))?.includes(` ${interval} `)) {
      await installStockFixture(
        page,
        `auto-trend-generalization-2026-09-12/fixtures/ON-${interval}.json`,
      );
      await page.getByRole('button', { name: 'Timeframe', exact: true }).click();
      await page.locator(`#timeframe-menu [data-menu-value="${interval}"]`).click();
    }
    await expect(canvas).toHaveAttribute('aria-label', `ON ${interval} chart pane 1`);
    await page.mouse.move(0, 0);
    await expect(values).toHaveCount(1);
    await expect.poll(async () => Number(await values.textContent())).toBeGreaterThan(67);
    await expect.poll(async () => Number(await values.textContent())).toBeLessThan(74);
    await expect(canvas).toHaveAttribute('data-e2e-trend-strokes', '{"#089981":1}');
    if (interval === '1d') {
      const bounds = await canvas.boundingBox();
      if (!bounds) throw new Error('The ON chart has no visible canvas.');
      await page.mouse.move(bounds.x + bounds.width * 0.9, bounds.y + bounds.height * 0.5);
      for (let step = 0; step < 3; step += 1) {
        await page.mouse.wheel(0, 300);
        await page.evaluate(() => new Promise(requestAnimationFrame));
      }
      await page.mouse.move(0, 0);
      await expect(values).toHaveCount(1);
      await expect(canvas).toHaveAttribute('data-e2e-trend-strokes', '{"#089981":1}');
    }
    const [support] = await paintedTrendPaths(page);
    expect(support.endY).toBeLessThan(support.startY);
    await page.screenshot({ path: `test-results/auto-trend-lines/on-${interval}.png` });
  }

  const metrics = await devtools.send('Performance.getMetrics');
  await testInfo.attach('on-trend-devtools', {
    body: JSON.stringify({ exceptions, errors, metrics: metrics.metrics }),
    contentType: 'application/json',
  });
  await devtools.detach();
  expect(exceptions).toEqual([]);
  expect(errors).toEqual([]);
});

test('ADBE daily and weekly resistance starts at the major pivot high', async ({
  page,
}, testInfo) => {
  const devtools = await page.context().newCDPSession(page);
  const exceptions: string[] = [];
  devtools.on('Runtime.exceptionThrown', ({ exceptionDetails }) => {
    exceptions.push(exceptionDetails.exception?.description ?? exceptionDetails.text);
  });
  await devtools.send('Runtime.enable');
  await devtools.send('Performance.enable');
  await page.addInitScript(() => {
    const prototype = CanvasRenderingContext2D.prototype;
    const originalFillText = prototype.fillText;
    prototype.fillText = function (text, x, y, maxWidth) {
      if (
        this.canvas.classList.contains('chart-canvas') &&
        this.textAlign === 'center' &&
        ['#f23645', '#089981'].includes(String(this.fillStyle)) &&
        /^\d+\.\d+$/.test(text)
      ) {
        const labels = JSON.parse(this.canvas.dataset.e2ePivotLabels ?? '{}');
        labels[text] = { x, y };
        this.canvas.dataset.e2ePivotLabels = JSON.stringify(labels);
      }
      Reflect.apply(
        originalFillText,
        this,
        maxWidth === undefined ? [text, x, y] : [text, x, y, maxWidth],
      );
    };
  });
  const { errors, fixture } = await openFrozenStock(page, 'ADBE', '1d');
  // The stored weekly fixture ends August 31; aggregate daily bars to include the September recovery.
  const weeklyBars = new Map<number, number[]>();
  const sessions = new Set<number>();
  for (const [time, open, high, low, close, volume] of fixture.bars) {
    const date = new Date(time);
    const session = Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate());
    // The snapshot contains a second September 8 row with an off-session timestamp.
    if (sessions.has(session)) continue;
    sessions.add(session);
    const week = session - ((date.getUTCDay() + 6) % 7) * 86_400_000;
    const candle = weeklyBars.get(week);
    if (candle) {
      candle[2] = Math.max(candle[2], high);
      candle[3] = Math.min(candle[3], low);
      candle[4] = close;
      candle[5] += volume;
    } else {
      weeklyBars.set(week, [week, open, high, low, close, volume]);
    }
  }
  const settings = await openSettings(page);
  await settings.getByLabel('Pivot strength', { exact: true }).fill('9');
  await settings.getByLabel('Lookback bars', { exact: true }).fill('1500');
  await settings.getByLabel('Lines per side', { exact: true }).fill('2');
  await settings.getByRole('button', { name: 'Ok', exact: true }).click();
  await page.getByRole('button', { name: 'Indicators, 3 active', exact: true }).click();
  const picker = page.getByRole('dialog', { name: 'Indicators, metrics, and strategies' });
  await picker.getByRole('searchbox', { name: 'Search indicators' }).fill('Pivot Points High Low');
  await picker.getByRole('menuitemcheckbox', { name: /^Pivot Points High Low/ }).click();
  await picker.getByRole('button', { name: 'Close indicators' }).click();
  const canvas = page.locator('canvas.chart-canvas');
  const observations = [];

  for (const interval of ['1d', '1w'] as const) {
    if (interval === '1w') {
      await page.route('**/api/stocks?**', async (route) => {
        const url = new URL(route.request().url());
        const endTime = Number(url.searchParams.get('endTime') ?? Infinity);
        const startTime = Number(url.searchParams.get('startTime') ?? 0);
        await route.fulfill({
          json: [...weeklyBars.values()].filter((bar) => bar[0] <= endTime && bar[0] >= startTime),
        });
      });
      await page.getByRole('button', { name: 'Timeframe', exact: true }).click();
      await page.locator('#timeframe-menu [data-menu-value="1w"]').click();
    }
    await expect(canvas).toHaveAttribute('aria-label', `ADBE ${interval} chart pane 1`);
    const bounds = await canvas.boundingBox();
    if (!bounds) throw new Error('The ADBE chart has no visible canvas.');
    await page.mouse.move(bounds.x + bounds.width * 0.9, bounds.y + bounds.height * 0.5);
    for (let step = 0; step < (interval === '1d' ? 4 : 1); step += 1) {
      await page.mouse.wheel(0, 300);
      await page.evaluate(() => new Promise(requestAnimationFrame));
    }
    await page.mouse.move(0, 0);
    await expect.poll(async () => (await paintedTrendPaths(page)).length).toBeGreaterThan(0);
    const paths = await paintedTrendPaths(page);
    const pivots = JSON.parse((await canvas.getAttribute('data-e2e-pivot-labels')) ?? '{}') as Record<
      string,
      { x: number; y: number }
    >;
    const peak = pivots['638.25'];
    expect(peak).toBeDefined();
    const resistance = paths.find(
      (path) => path.color === '#f23645' && Math.abs(path.startX - peak.x) < 2,
    );
    if (!resistance) throw new Error('ADBE resistance does not start at the 638.25 pivot high.');
    // Pivot labels sit seven pixels above the wick; the trend must begin on the wick itself.
    expect(Math.abs(resistance.startY - peak.y - 7)).toBeLessThan(2);
    expect(resistance.endY).toBeGreaterThan(resistance.startY);
    observations.push({
      interval,
      values: await legendRow(page).locator('.indicator-legend-value').allTextContents(),
      paths,
      pivots,
    });
    await page.screenshot({ path: `test-results/auto-trend-lines/adbe-${interval}-pivots.png` });
  }
  const metrics = await devtools.send('Performance.getMetrics');
  await testInfo.attach('adbe-trend-devtools', {
    body: JSON.stringify({
      weeklySource:
        'Monday-UTC OHLCV aggregation of session-deduplicated frozen ADBE-1d.json through 2026-09-11',
      observations,
      exceptions,
      errors,
      metrics: metrics.metrics,
    }),
    contentType: 'application/json',
  });
  await devtools.detach();
  expect(exceptions).toEqual([]);
  expect(errors).toEqual([]);
});
