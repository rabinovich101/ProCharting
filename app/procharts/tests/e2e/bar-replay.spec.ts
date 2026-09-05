import { expect, test, type Page } from '@playwright/test';
import { TEST_ACCOUNT_LAYOUT_STORAGE_KEY } from './support/chart-layout-storage';
import { signInAsTestUser } from './support/session';

/**
 * Bar replay rewinds the chart to a chosen bar and steps forward. The property that
 * matters is that the chart genuinely stops at the cursor: the legend, the indicators and
 * the price scale must all reflect a truncated series, not the live one.
 *
 * The fixture is a deterministic daily series so every bar's OHLC is known ahead of time —
 * the assertions compare the legend against the fixture, not against the app's own idea of
 * where the cursor is.
 */

const DAY_MS = 86_400_000;
const BAR_COUNT = 240;
const START = Date.UTC(2024, 0, 1);

const barAt = (index: number) => {
  const open = 100 + Math.sin(index / 11) * 8 + index * 0.05;
  const close = open + Math.cos(index / 6) * 2.5;

  return {
    time: START + index * DAY_MS,
    open,
    high: Math.max(open, close) + 1.5,
    low: Math.min(open, close) - 1.5,
    close,
    volume: 18_000 + index * 30,
  };
};

const KLINES = Array.from({ length: BAR_COUNT }, (_unused, index) => {
  const bar = barAt(index);

  return [
    bar.time,
    bar.open.toFixed(2),
    bar.high.toFixed(2),
    bar.low.toFixed(2),
    bar.close.toFixed(2),
    bar.volume.toFixed(2),
  ];
});

/** How the legend renders a price: grouped thousands, two decimals. */
const formatLegendPrice = (value: number) =>
  Number(value.toFixed(2)).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

const expectedLegendOhlc = (index: number) => {
  const [, open, high, low, close] = KLINES[index]!;

  return [open, high, low, close].map((value) => formatLegendPrice(Number(value)));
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

    Object.assign(window, { WebSocket: MockWebSocket });
  });

  await page.route(
    (url) => url.pathname === '/api/binance/tickers',
    async (route) => {
      await route.fulfill({
        body: JSON.stringify({ tickers: [{ symbol: 'BTCUSDT', base: 'BTC', quote: 'USDT' }] }),
        contentType: 'application/json',
        status: 200,
      });
    }
  );

  await page.route(
    (url) => url.pathname === '/api/binance',
    async (route) => {
      const url = new URL(route.request().url());
      // A replay sub-interval request must not be answered with daily bars, or the
      // forming-candle path would silently aggregate the wrong series.
      const body = url.searchParams.get('interval') === '1d' ? KLINES : [];
      await route.fulfill({ body: JSON.stringify(body), contentType: 'application/json', status: 200 });
    }
  );

  await page.route('https://www.googletagmanager.com/gtag/js**', async (route) => {
    await route.fulfill({ body: '', contentType: 'application/javascript', status: 200 });
  });
};

const openChart = async (page: Page) => {
  await installMarketMocks(page);
  await signInAsTestUser(page);
  await page.addInitScript(
    (storageKey) => window.localStorage.removeItem(storageKey),
    TEST_ACCOUNT_LAYOUT_STORAGE_KEY,
  );
  await page.goto('/');
  await expect(page.locator('canvas.chart-canvas').first()).toBeVisible();
};

const replayBar = (page: Page) => page.locator('.replay-bar');
const legendText = (page: Page) => page.locator('.instrument-legend-overlay');

/** Park the pointer off the plot so the legend reads the cursor bar, not a hovered one. */
const clearChartHover = async (page: Page) => {
  await page.mouse.move(5, 5);
};

const readLatestCandleRatio = (page: Page) =>
  page.locator('canvas.chart-canvas').first().evaluate((node) => {
    const candleCount = Number(node.dataset.candleCount);
    const viewStart = Number(node.dataset.viewStart);
    const viewEnd = Number(node.dataset.viewEnd);

    return (candleCount - 0.5 - viewStart) / (viewEnd - viewStart);
  });

const readLegendOhlc = async (page: Page) => {
  const text = (await legendText(page).innerText()).replace(/\n/g, ' ');
  const match = text.match(/O\s*([\d,.]+)\s*H\s*([\d,.]+)\s*L\s*([\d,.]+)\s*C\s*([\d,.]+)/);
  expect(match, `legend should expose OHLC, got: ${text}`).toBeTruthy();

  return match!.slice(1, 5);
};

test.describe('bar replay', () => {
  test('selecting a replay bar with a double-click does not maximize the pane', async ({ page }) => {
    await openChart(page);

    await page.getByRole('button', { name: 'Bar replay' }).click();
    await expect(replayBar(page)).toBeVisible();

    const priceRow = page.locator('[data-pane-row="price"]');
    await priceRow.locator('canvas').dblclick({ position: { x: 320, y: 220 } });

    await expect(replayBar(page).getByRole('button', { name: 'Forward', exact: true })).toBeEnabled();
    await expect(priceRow).not.toHaveAttribute('data-maximized', 'true');
  });

  test('truncates the series at the start point and steps forward', async ({ page }) => {
    await openChart(page);

    await page.getByRole('button', { name: 'Bar replay' }).click();
    await expect(replayBar(page)).toBeVisible();

    // Nothing to play until a start point exists.
    await expect(replayBar(page).getByRole('button', { name: 'Forward', exact: true })).toBeDisabled();
    await expect(replayBar(page).getByRole('button', { name: 'Play', exact: true })).toBeDisabled();

    await replayBar(page).getByRole('button', { name: 'Select starting point' }).click();
    await page.getByRole('menuitemradio', { name: 'First available date' }).click();

    await expect(replayBar(page).getByRole('button', { name: 'Forward', exact: true })).toBeEnabled();
    await expect.poll(() => readLatestCandleRatio(page)).toBeCloseTo(0.8, 2);

    // The oldest bar is the cursor, so the chart shows exactly one bar.
    await clearChartHover(page);
    await expect
      .poll(async () => readLegendOhlc(page), { message: 'legend should show the first bar' })
      .toEqual(expectedLegendOhlc(0));

    // Three steps forward reveal three more bars.
    for (let step = 0; step < 3; step += 1) {
      await replayBar(page).getByRole('button', { name: 'Forward', exact: true }).click();
    }
    await expect.poll(() => readLatestCandleRatio(page)).toBeCloseTo(0.8, 2);
    await clearChartHover(page);
    await expect
      .poll(async () => readLegendOhlc(page), { message: 'stepping should advance one bar at a time' })
      .toEqual(expectedLegendOhlc(3));
  });

  test('plays and pauses, and the keyboard drives the same transport', async ({ page }) => {
    await openChart(page);

    await page.getByRole('button', { name: 'Bar replay' }).click();
    await replayBar(page).getByRole('button', { name: 'Select starting point' }).click();
    await page.getByRole('menuitemradio', { name: 'First available date' }).click();
    await expect(replayBar(page).getByRole('button', { name: 'Play', exact: true })).toBeEnabled();

    await replayBar(page).getByRole('button', { name: 'Play', exact: true }).click();
    await expect(replayBar(page).getByRole('button', { name: 'Pause', exact: true })).toBeVisible();

    // Playback is a timer, so the cursor must move on its own.
    await clearChartHover(page);
    await expect
      .poll(async () => (await readLegendOhlc(page))[3], { message: 'playback should advance the cursor' })
      .not.toEqual(expectedLegendOhlc(0)[3]);

    await replayBar(page).getByRole('button', { name: 'Pause', exact: true }).click();
    await expect(replayBar(page).getByRole('button', { name: 'Play', exact: true })).toBeVisible();

    await clearChartHover(page);
    const pausedAt = await readLegendOhlc(page);

    // Shift+Right steps, Shift+Down toggles play — the reference's own shortcuts.
    await page.keyboard.press('Shift+ArrowRight');
    await clearChartHover(page);
    await expect
      .poll(async () => readLegendOhlc(page), { message: 'Shift+Right should step one bar' })
      .not.toEqual(pausedAt);

    await page.keyboard.press('Shift+ArrowDown');
    await expect(replayBar(page).getByRole('button', { name: 'Pause', exact: true })).toBeVisible();
    await page.keyboard.press('Shift+ArrowDown');
    await expect(replayBar(page).getByRole('button', { name: 'Play', exact: true })).toBeVisible();
  });

  test('offers the reference speeds and the intervals that divide the chart bar', async ({ page }) => {
    await openChart(page);

    await page.getByRole('button', { name: 'Bar replay' }).click();
    await replayBar(page).getByRole('button', { name: 'Select starting point' }).click();
    await page.getByRole('menuitemradio', { name: 'First available date' }).click();

    await replayBar(page).getByRole('button', { name: 'Replay speed' }).click();
    await expect(page.locator('.replay-menu-speed .replay-menu-item')).toHaveCount(9);
    await page.getByRole('menuitemradio', { name: '10x' }).click();
    await expect(replayBar(page).getByRole('button', { name: 'Replay speed' })).toHaveText('10x');

    // A daily chart can be replayed at any interval that divides a day.
    await replayBar(page).getByRole('button', { name: 'Update interval' }).click();
    await expect(page.getByRole('menuitemradio', { name: '1 day' })).toBeVisible();
    await expect(page.getByRole('menuitemradio', { name: '1 hour' })).toBeVisible();
    await expect(page.getByRole('menuitemradio', { name: '1 minute' })).toBeVisible();
    await page.getByRole('menuitemradio', { name: '1 hour' }).click();
    await expect(replayBar(page).getByRole('button', { name: 'Update interval' })).toHaveText('1h');
  });

  test('saves on leave and resumes where it left off', async ({ page }) => {
    await openChart(page);

    await page.getByRole('button', { name: 'Bar replay' }).click();
    await replayBar(page).getByRole('button', { name: 'Select starting point' }).click();
    await page.getByRole('menuitemradio', { name: 'First available date' }).click();
    for (let step = 0; step < 4; step += 1) {
      await replayBar(page).getByRole('button', { name: 'Forward', exact: true }).click();
    }

    await replayBar(page).getByRole('button', { name: 'Close replay' }).click();
    await expect(page.getByRole('dialog', { name: 'Leave current replay?' })).toBeVisible();
    await page.getByRole('button', { name: 'Leave' }).click();
    await expect(replayBar(page)).toBeHidden();

    // Reopening restores the same cursor rather than starting over.
    await page.getByRole('button', { name: 'Bar replay' }).click();
    await expect(replayBar(page)).toBeVisible();
    await clearChartHover(page);
    await expect
      .poll(async () => readLegendOhlc(page), { message: 'the saved cursor should be restored' })
      .toEqual(expectedLegendOhlc(4));
  });

  test('jump to real-time leaves replay and restores the live series', async ({ page }) => {
    await openChart(page);
    await clearChartHover(page);
    const liveOhlc = await readLegendOhlc(page);
    expect(liveOhlc).toEqual(expectedLegendOhlc(BAR_COUNT - 1));

    await page.getByRole('button', { name: 'Bar replay' }).click();
    await replayBar(page).getByRole('button', { name: 'Select starting point' }).click();
    await page.getByRole('menuitemradio', { name: 'First available date' }).click();
    await clearChartHover(page);
    await expect.poll(async () => readLegendOhlc(page)).toEqual(expectedLegendOhlc(0));

    await replayBar(page).getByRole('button', { name: 'Jump to real-time chart' }).click();
    await expect(replayBar(page)).toBeHidden();

    await clearChartHover(page);
    await expect
      .poll(async () => readLegendOhlc(page), { message: 'the whole series should be back' })
      .toEqual(liveOhlc);
  });

  test('stays behind the account wall for signed-out visitors', async ({ page }) => {
    await installMarketMocks(page);
    await page.goto('/');
    await expect(page.locator('canvas.chart-canvas').first()).toBeVisible();

    // Replay is account-only, and the header cluster that carries it only renders for a
    // signed-in user — so for a guest the entry point is absent, not merely inert.
    await expect(page.getByRole('button', { name: 'Bar replay' })).toHaveCount(0);
    await expect(replayBar(page)).toBeHidden();
  });
});
