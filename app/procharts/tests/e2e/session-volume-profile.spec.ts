import { expect, test, type Page } from '@playwright/test';

import { E2E_BASE_URL, signInAsTestUser } from './support/session';

/**
 * The Session Volume Profile chart style, end to end. The committed suite never switched chart
 * style before this spec, so the painters had no coverage at all
 * (docs/architecture/chart-controls.md § Painters); these assertions read canvas ink rather than
 * the DOM, because the whole feature is painted.
 *
 * Three things are worth guarding and none of them are visible to a DOM assertion:
 * - the style paints profiles and NO candles;
 * - above 1D it falls back to candles instead of leaving an empty canvas, while keeping the
 *   style selected so dropping back to 1D restores the profiles;
 * - the hourly source series is fetched independently of the pane's timeframe.
 */

/**
 * TradingView's two profile hues as they land on the canvas: `#26c6da` and `#ec407a` at the
 * 0.75 a value-area row uses, composited over the light canvas. Rows outside the value area
 * use 0.5 and come out at `#8de1eb` / `#f09ebb`, far enough away that the tolerance below does
 * not catch them — so these counts are value-area rows only, which is all the assertions need.
 */
const PROFILE_UP = { red: 0x59, green: 0xd3, blue: 0xe3 };
const PROFILE_DOWN = { red: 0xee, green: 0x6f, blue: 0x9b };
/** `PALETTES.*.green` — a bullish candle body, and nothing a profile ever paints. */
const CANDLE_UP = { red: 0x08, green: 0x99, blue: 0x81 };
/**
 * A painted price series covers tens of thousands of pixels in this green; with no series the
 * only thing left in it is the dashed visible-high reference line (`painters/chrome.ts`), which
 * is chart chrome and measures a few hundred. Two thresholds two orders of magnitude apart, so
 * neither verdict rests on an exact count.
 */
const SERIES_INK = 10_000;
const CHROME_ONLY_INK = 1_000;
/**
 * Profile ink is counted in the same window but covers less of it than a candle series does,
 * and only value-area rows are counted, so it gets its own floors. Measured around 8,700 up and
 * 1,850 down with profiles, and exactly 0 of either without.
 */
const PROFILE_INK = 3_000;
const PROFILE_DOWN_INK = 800;

const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;
/** A whole UTC day boundary, so every session in the fixture is complete and deterministic. */
const LAST_DAY_START = Date.UTC(2026, 8, 21);

/**
 * One deterministic hourly bar. Price walks up through the session and drifts slowly across
 * days, so a session's own range stays a large share of the visible range — otherwise every
 * profile collapses into a couple of pixels and the assertions stop meaning anything.
 * A hump around midday concentrates volume into the middle rows, giving each session an
 * unambiguous point of control and a value area narrower than its range.
 */
const createHourBar = (time: number) => {
  const hourOfDay = Math.floor((time % DAY_MS) / HOUR_MS);
  const dayIndex = Math.floor(time / DAY_MS);
  const open = 30_000 + Math.round(Math.sin(dayIndex / 6) * 700) + hourOfDay * 18;
  // Direction alternates so neither series is uniformly bullish or bearish.
  const close = open + (Math.floor(time / HOUR_MS) % 3 === 0 ? -30 : 34);

  return {
    time,
    open,
    high: Math.max(open, close) + 12,
    low: Math.min(open, close) - 12,
    close,
    volume: 400 + Math.max(0, 240 - Math.abs(hourOfDay - 12) * 26) + (dayIndex % 7) * 15,
  };
};

/**
 * Coarser intervals aggregate the same hourly bars rather than inventing their own. A daily bar
 * whose range disagreed with its own session's hourly bars would put the last price outside the
 * profile it belongs to, which no real feed does.
 */
const createBar = (time: number, intervalMs: number) => {
  const hours = Array.from({ length: Math.max(1, Math.round(intervalMs / HOUR_MS)) }, (_unused, index) =>
    createHourBar(time + index * HOUR_MS),
  );
  const first = hours[0]!;
  const last = hours[hours.length - 1]!;

  return {
    time,
    open: first.open,
    high: Math.max(...hours.map((hour) => hour.high)),
    low: Math.min(...hours.map((hour) => hour.low)),
    close: last.close,
    volume: hours.reduce((sum, hour) => sum + hour.volume, 0),
  };
};

/**
 * The newest bar of each interval ends on the same instant, so the last session is complete at
 * every resolution: a daily series stops at that day's 00:00, an hourly one at its 23:00.
 */
const lastBarStart = (intervalMs: number) =>
  intervalMs >= DAY_MS ? LAST_DAY_START : LAST_DAY_START + DAY_MS - intervalMs;

const createKlines = (intervalMs: number, count: number, endTime?: number) => {
  const last =
    endTime === undefined ? lastBarStart(intervalMs) : Math.floor(endTime / intervalMs) * intervalMs;

  return Array.from({ length: count }, (_unused, index) => {
    const bar = createBar(last - (count - 1 - index) * intervalMs, intervalMs);

    return [
      bar.time,
      bar.open.toFixed(2),
      bar.high.toFixed(2),
      bar.low.toFixed(2),
      bar.close.toFixed(2),
      bar.volume.toFixed(3),
      bar.time + intervalMs - 1,
      (bar.volume * bar.open).toFixed(2),
      120,
      (bar.volume * 0.55).toFixed(3),
      (bar.volume * bar.open * 0.55).toFixed(2),
      '0',
    ];
  });
};

const INTERVAL_MS: Record<string, number> = {
  '1h': HOUR_MS,
  '1d': DAY_MS,
  '1w': 7 * DAY_MS,
};

interface KlineRequest {
  interval: string;
  limit: number;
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
      const interval = url.searchParams.get('interval') ?? '1d';
      const limit = Number(url.searchParams.get('limit') ?? '0');
      const endTimeParam = url.searchParams.get('endTime');
      requests.push({ interval, limit });

      const intervalMs = INTERVAL_MS[interval] ?? DAY_MS;
      // Second and later pages walk backwards; answering them empty ends the walk.
      const body =
        endTimeParam !== null && Number(endTimeParam) < LAST_DAY_START - 400 * DAY_MS
          ? []
          : createKlines(
              intervalMs,
              Math.min(limit, 900),
              endTimeParam === null ? undefined : Number(endTimeParam),
            );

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

/**
 * Counts pixels near `color` inside the price PLOT. Two regions of this canvas are excluded on
 * purpose: the volume histogram at the bottom, which paints in the same green as a bullish
 * candle, and the price axis on the right, whose last-price badge does too. Counting either
 * would make "no candles are drawn" unfalsifiable.
 */
const PLOT_HEIGHT_FRACTION = 0.6;

const countInk = (page: Page, color: { red: number; green: number; blue: number }, tolerance = 26) =>
  page.evaluate(
    ({ target, allowance, heightFraction }) => {
      const canvas = document.querySelector<HTMLCanvasElement>('canvas.chart-canvas');
      if (!canvas) throw new Error('The price pane canvas is missing.');

      const context = canvas.getContext('2d');
      if (!context) throw new Error('The price pane canvas has no 2d context.');

      const scale = canvas.width / canvas.getBoundingClientRect().width;
      const plotWidth = Number(canvas.dataset.plotWidth);
      if (!Number.isFinite(plotWidth) || plotWidth <= 0) throw new Error('The plot width is unknown.');

      const width = Math.min(canvas.width, Math.round(plotWidth * scale));
      const height = Math.floor(canvas.height * heightFraction);
      const { data } = context.getImageData(0, 0, width, height);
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
    { target: color, allowance: tolerance, heightFraction: PLOT_HEIGHT_FRACTION },
  );

const openMenu = async (page: Page, menuKey: 'timeframe' | 'chartStyle') => {
  await page.click(`button[aria-label="${menuKey === 'timeframe' ? 'Timeframe' : 'Chart type'}"]`);
  await expect(page.locator(`#${menuKey}-menu`)).toBeVisible();
};

const pick = async (page: Page, menuKey: 'timeframe' | 'chartStyle', value: string) => {
  await openMenu(page, menuKey);
  await page.locator(`#${menuKey}-menu [data-menu-value="${value}"]`).click();
  await expect(page.locator(`#${menuKey}-menu`)).toBeHidden();
};

const openChart = async (page: Page, requests: KlineRequest[]) => {
  await signInAsTestUser(page);
  await installChartMocks(page, requests);
  await page.goto(`${E2E_BASE_URL}/?symbol=BTCUSDT`);
  await expect(page.locator('canvas.chart-canvas').first()).toBeVisible();
  await page.waitForTimeout(2500);
};

test.describe('session volume profile chart style', () => {
  test('paints volume profiles and no candles, then restores candles on the way back', async ({ page }) => {
    const requests: KlineRequest[] = [];
    await openChart(page, requests);

    expect(await countInk(page, CANDLE_UP)).toBeGreaterThan(SERIES_INK);

    await pick(page, 'chartStyle', 'session-volume-profile');
    await page.waitForTimeout(3000);

    expect(await countInk(page, PROFILE_UP)).toBeGreaterThan(PROFILE_INK);
    expect(await countInk(page, PROFILE_DOWN)).toBeGreaterThan(PROFILE_DOWN_INK);
    // The style replaces the price series outright; a candle body would mean it painted twice.
    expect(await countInk(page, CANDLE_UP)).toBeLessThan(CHROME_ONLY_INK);

    await pick(page, 'chartStyle', 'candles');
    await page.waitForTimeout(1500);

    expect(await countInk(page, CANDLE_UP)).toBeGreaterThan(SERIES_INK);
    expect(await countInk(page, PROFILE_UP)).toBe(0);
  });

  test('reads an hourly source series independent of the pane timeframe', async ({ page }) => {
    const requests: KlineRequest[] = [];
    await openChart(page, requests);

    expect(requests.some((request) => request.interval === '1h')).toBe(false);

    await pick(page, 'chartStyle', 'session-volume-profile');
    await page.waitForTimeout(3000);

    // A 1d pane cannot resolve 24 rows from its own bars, so it borrows hourly ones.
    expect(requests.some((request) => request.interval === '1h')).toBe(true);
    expect(requests.some((request) => request.interval === '1d')).toBe(true);
  });

  test('marks itself unavailable above 1D and keeps the selection across the round trip', async ({ page }) => {
    const requests: KlineRequest[] = [];
    await openChart(page, requests);

    await pick(page, 'chartStyle', 'session-volume-profile');
    await page.waitForTimeout(3000);
    expect(await countInk(page, PROFILE_UP)).toBeGreaterThan(PROFILE_INK);

    await pick(page, 'timeframe', '1w');
    await page.waitForTimeout(3000);

    // A weekly bar spans several sessions, so there is no profile to draw. Candles rather than
    // an empty canvas, and the style stays selected.
    expect(await countInk(page, PROFILE_UP)).toBe(0);
    expect(await countInk(page, CANDLE_UP)).toBeGreaterThan(SERIES_INK);
    await expect(page.locator('button[aria-label="Chart type"] .trigger-label')).toHaveText('SVP');

    await openMenu(page, 'chartStyle');
    const row = page.locator('#chartStyle-menu [data-menu-value="session-volume-profile"]');
    await expect(row).toHaveAttribute('data-unavailable', 'true');
    await expect(row).toHaveAttribute('aria-disabled', 'true');
    await expect(row).toContainText('Not available above 1D');
    await page.keyboard.press('Escape');

    await pick(page, 'timeframe', '1d');
    await page.waitForTimeout(3000);

    expect(await countInk(page, PROFILE_UP)).toBeGreaterThan(PROFILE_INK);
    expect(await countInk(page, CANDLE_UP)).toBeLessThan(CHROME_ONLY_INK);
  });

  test('reports the hovered profile row as up, down and total instead of OHLC', async ({ page }) => {
    const requests: KlineRequest[] = [];
    await openChart(page, requests);

    const legend = page.locator('.instrument-legend-overlay').first();
    await expect(legend).toContainText('O');

    await pick(page, 'chartStyle', 'session-volume-profile');
    await page.waitForTimeout(3000);

    const readout = legend.locator('.instrument-legend-profile-row');
    await expect(readout).toBeVisible();
    await expect(readout.locator('em')).toHaveCount(3);

    const values = await readout.locator('em').allInnerTexts();
    expect(values.every((value) => value.trim().length > 0)).toBe(true);
  });
});
