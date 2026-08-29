import { expect, test, type Page } from '@playwright/test';

import { E2E_BASE_URL } from './support/session';

/**
 * Bar density parity with TradingView, measured in `research/tv-candle-load-report.md`
 * across 225 viewport widths:
 *
 *   slots   = ceil(pane_px / 6)
 *   visible = slots - 10
 *   loaded  = max(300, slots - 4)
 *
 * The chart used to request a flat 1000 bars and show every one of them at once (~1.1px
 * per bar), which also left `startIndex` at the head of the series and re-armed the
 * history-paging effect on every page — cascading toward the 50,000-bar cap. The request
 * count assertions below are the regression guard for that.
 */

const TV_BAR_SPACING_PX = 6;
const TV_RIGHT_MARGIN_BARS = 10;
const TV_MIN_LOAD_BARS = 300;
const CANDLE_REQUEST_STEP_BARS = 100;

/** Must exceed any limit under test, so `loaded === requested` rather than `=== fixture`. */
const MOCK_KLINE_COUNT = 2000;

const createMockKlines = (count = MOCK_KLINE_COUNT, endTime?: number) => {
  const step = 60_000;
  const last = endTime ?? Date.UTC(2026, 0, 1, 0, 0, 0) + count * step;

  return Array.from({ length: count }, (_unused, index) => {
    const time = last - (count - index) * step;
    const open = 100 + Math.sin(index / 8) * 6;
    const close = open + Math.cos(index / 5) * 2;

    return [
      time,
      open.toFixed(2),
      (Math.max(open, close) + 1.25).toFixed(2),
      (Math.min(open, close) - 1.1).toFixed(2),
      close.toFixed(2),
      (15_000 + index * 35).toFixed(2),
    ];
  });
};

interface KlineRequest {
  limit: number;
  endTime: number | null;
}

const installChartMocks = async (page: Page, requests: KlineRequest[]) => {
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
      const limit = Number(url.searchParams.get('limit') ?? '0');
      const endTimeParam = url.searchParams.get('endTime');
      const endTime = endTimeParam === null ? null : Number(endTimeParam);

      requests.push({ limit, endTime });

      await route.fulfill({
        body: JSON.stringify(createMockKlines(Math.min(limit, MOCK_KLINE_COUNT), endTime ?? undefined)),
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

  await page.route(
    (url) => url.pathname === '/api/indicators',
    async (route) => {
      await route.fulfill({ body: JSON.stringify({ indicators: [] }), contentType: 'application/json', status: 200 });
    },
  );

  await page.route(
    (url) => url.pathname.startsWith('/rest/v1/'),
    async (route) => {
      await route.fulfill({ body: '[]', contentType: 'application/json', status: 200 });
    },
  );

  await page.route('https://www.googletagmanager.com/gtag/js**', async (route) => {
    await route.fulfill({ body: '', contentType: 'application/javascript', status: 200 });
  });
};

interface DensityReading {
  barSpacing: number;
  plotWidth: number;
  candlesPerView: number;
  startIndex: number;
  loadedCandles: number;
}

const readDensity = async (page: Page, paneIndex = 0): Promise<DensityReading> => {
  const canvas = page.locator('canvas[data-price-scale-min]').nth(paneIndex);
  await expect(canvas).toHaveAttribute('data-bar-spacing', /\d/);

  return canvas.evaluate((element) => {
    const { dataset } = element as HTMLCanvasElement;
    return {
      barSpacing: Number(dataset.barSpacing),
      plotWidth: Number(dataset.plotWidth),
      candlesPerView: Number(dataset.viewCandlesPerView),
      startIndex: Number(dataset.viewStartIndex),
      loadedCandles: Number(dataset.loadedCandles),
    };
  });
};

/** Lets the initial load, the paint, and any top-up settle before counting requests. */
const settle = async (page: Page) => {
  await page.waitForLoadState('networkidle');
  await page.waitForTimeout(2000);
};

const openChart = async (page: Page) => {
  await page.goto(`${E2E_BASE_URL}/?symbol=BINANCE:BTCUSDT`);
  await expect(page.locator('canvas[data-price-scale-min]').first()).toBeVisible();
  await settle(page);
};

const widths = [
  { viewport: 390, label: 'mobile' },
  { viewport: 700, label: 'narrow' },
  { viewport: 1024, label: 'tablet' },
  { viewport: 1440, label: 'desktop' },
  { viewport: 1920, label: 'wide' },
  { viewport: 2400, label: 'ultrawide' },
];

for (const { viewport, label } of widths) {
  test(`bar spacing and load size follow the measured law at ${viewport}px (${label})`, async ({ page }) => {
    const requests: KlineRequest[] = [];
    await installChartMocks(page, requests);
    await page.setViewportSize({ width: viewport, height: 900 });
    await openChart(page);

    const density = await readDensity(page);

    // 1. Spacing is pinned at 6px. `ceil` on the slot count can only make it slightly
    //    less, never more.
    expect(density.barSpacing).toBeGreaterThan(5.94);
    expect(density.barSpacing).toBeLessThanOrEqual(TV_BAR_SPACING_PX);

    // 2. candlesPerView is exactly the slot count for the measured plot width.
    const expectedSlots = Math.ceil(density.plotWidth / TV_BAR_SPACING_PX);
    expect(density.candlesPerView).toBe(expectedSlots);

    // 3. Enough bars loaded to fill the window, and nowhere near the old flat 1000.
    expect(density.loadedCandles).toBeGreaterThanOrEqual(density.candlesPerView - TV_RIGHT_MARGIN_BARS);
    expect(density.loadedCandles).toBeLessThanOrEqual(
      Math.max(TV_MIN_LOAD_BARS, expectedSlots) + CANDLE_REQUEST_STEP_BARS,
    );

    // 4. The newest bar sits the right margin away from the price axis.
    expect(density.startIndex + density.candlesPerView - density.loadedCandles).toBeCloseTo(
      TV_RIGHT_MARGIN_BARS,
      0,
    );

    // 5. THE CASCADE GUARD. At rest the chart must not page history at all: the old
    //    fit-all default left startIndex at the head of the series, which re-armed the
    //    paging effect on every prepend and walked it to the 50,000-bar cap.
    const historyPages = requests.filter((request) => request.endTime !== null);
    expect(historyPages).toHaveLength(0);

    // 6. Every initial request carries one derived, quantized limit — never a flat 1000,
    //    and never two different limits (which would split the request-pool key).
    const limits = new Set(requests.map((request) => request.limit));
    expect(limits.size).toBe(1);
    expect(requests[0]!.limit).toBeLessThanOrEqual(
      Math.max(TV_MIN_LOAD_BARS, expectedSlots) + CANDLE_REQUEST_STEP_BARS,
    );
    expect(requests[0]!.limit % CANDLE_REQUEST_STEP_BARS).toBe(0);
  });
}

test('scrolling back pages history without re-fitting the view', async ({ page }) => {
  const requests: KlineRequest[] = [];
  await installChartMocks(page, requests);
  await page.setViewportSize({ width: 1440, height: 900 });
  await openChart(page);

  const initialRequests = requests.length;
  const before = await readDensity(page);

  // Drag the plot right (revealing older bars) by about 1.5 screens.
  const canvas = page.locator('canvas[data-price-scale-min]').first();
  const box = (await canvas.boundingBox())!;
  const y = box.y + box.height / 2;
  await page.mouse.move(box.x + box.width * 0.25, y);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.95, y, { steps: 24 });
  await page.mouse.up();
  await settle(page);

  const after = await readDensity(page);

  expect(requests.length).toBeGreaterThan(initialRequests);
  const historyRequest = requests.at(-1)!;
  expect(historyRequest.endTime).not.toBeNull();
  expect(historyRequest.limit).toBeGreaterThan(0);
  expect(after.loadedCandles).toBeGreaterThan(before.loadedCandles);

  // The anti-cascade invariant: prepending shifts the window, it does not re-fit it.
  // A re-fit would put startIndex back at the head and re-arm history paging.
  expect(after.candlesPerView).toBe(before.candlesPerView);
  expect(after.startIndex).toBeGreaterThan(0);
});

test('a resize re-pins spacing for an untouched default view', async ({ page }) => {
  const requests: KlineRequest[] = [];
  await installChartMocks(page, requests);
  await page.setViewportSize({ width: 1440, height: 900 });
  await openChart(page);

  const before = await readDensity(page);

  await page.setViewportSize({ width: 1920, height: 900 });
  await settle(page);

  const after = await readDensity(page);

  expect(after.plotWidth).toBeGreaterThan(before.plotWidth);
  expect(after.candlesPerView).toBeGreaterThan(before.candlesPerView);
  expect(after.barSpacing).toBeGreaterThan(5.85);
  expect(after.barSpacing).toBeLessThanOrEqual(TV_BAR_SPACING_PX + 0.05);
});
