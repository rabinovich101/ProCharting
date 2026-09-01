import { expect, test, type Page } from '@playwright/test';

import { signInAsTestUser } from './support/session';

/**
 * The 38.2% level's colour. It is the only orange in a default chart — the candles, volume
 * and crosshair never paint it — so a column carrying this ink is proof the fib extension's
 * level box reaches that x, and a column without it is proof the box does not.
 */
const LEVEL_38_COLOR = { red: 255, green: 152, blue: 0 };

/** The ring every drawing anchor handle is stroked with. */
const ANCHOR_HANDLE_COLOR = { red: 41, green: 98, blue: 255 };

/** A calm deterministic series; the fib box's geometry comes from the clicks, not the bars. */
const createMockKlines = () => {
  const start = Date.UTC(2026, 0, 1, 0, 0, 0);

  return Array.from({ length: 240 }, (_unused, index) => {
    const open = 100 + Math.sin(index / 11) * 6;
    const close = 100 + Math.sin((index + 1) / 11) * 6;

    return [
      start + index * 60_000,
      open.toFixed(2),
      (Math.max(open, close) + 0.8).toFixed(2),
      (Math.min(open, close) - 0.8).toFixed(2),
      close.toFixed(2),
      (15_000 + index * 35).toFixed(2),
    ];
  });
};

const installAppMocks = async (page: Page) => {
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

/** Backing-store pixels per CSS pixel, so click coordinates can address `getImageData`. */
const readCanvasScale = (page: Page) =>
  page.evaluate(() => {
    const canvas = document.querySelector<HTMLCanvasElement>('canvas.chart-canvas');
    if (!canvas) throw new Error('The price pane canvas is missing.');

    return canvas.width / canvas.getBoundingClientRect().width;
  });

/** Counts pixels near `color` in one vertical strip of the price canvas, in CSS pixels. */
const countColumnInk = async (
  page: Page,
  cssX: number,
  color: { red: number; green: number; blue: number },
  tolerance = 24,
) =>
  page.evaluate(
    ({ x, target, allowance }) => {
      const canvas = document.querySelector<HTMLCanvasElement>('canvas.chart-canvas');
      if (!canvas) throw new Error('The price pane canvas is missing.');

      const context = canvas.getContext('2d');
      if (!context) throw new Error('The price pane canvas has no 2d context.');

      const scale = canvas.width / canvas.getBoundingClientRect().width;
      const left = Math.round(x * scale);
      const width = Math.max(1, Math.round(2 * scale));
      const { data } = context.getImageData(left, 0, width, canvas.height);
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
    { x: cssX, target: color, allowance: tolerance },
  );

/** Counts pixels near `color` inside one rectangle of the price canvas, in CSS pixels. */
const countRegionInk = async (
  page: Page,
  region: { x: number; y: number; width: number; height: number },
  color: { red: number; green: number; blue: number },
  tolerance = 24,
) =>
  page.evaluate(
    ({ box, target, allowance }) => {
      const canvas = document.querySelector<HTMLCanvasElement>('canvas.chart-canvas');
      if (!canvas) throw new Error('The price pane canvas is missing.');

      const context = canvas.getContext('2d');
      if (!context) throw new Error('The price pane canvas has no 2d context.');

      const scale = canvas.width / canvas.getBoundingClientRect().width;
      const { data } = context.getImageData(
        Math.round(box.x * scale),
        Math.round(box.y * scale),
        Math.round(box.width * scale),
        Math.round(box.height * scale),
      );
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
    { box: region, target: color, allowance: tolerance },
  );

test('the trend-based fib extension spans its second anchor to its third, the way TradingView does', async ({
  page,
}) => {
  const pageErrors: string[] = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));

  await installAppMocks(page);
  await signInAsTestUser(page);
  await page.goto('/');

  const canvas = page.locator('canvas.chart-canvas').first();
  await expect(canvas).toHaveAttribute('aria-label', 'BTC/USDT 1d chart pane 1');
  await expect(canvas).toHaveAttribute('data-drawings-count', '0');

  const box = (await canvas.boundingBox())!;
  expect(box.width, 'the price pane needs room for three well-separated anchors').toBeGreaterThan(500);

  // Laid out like the recording: the trend leg 1 -> 2 sits well left of the retrace leg
  // 2 -> 3, so the old box (which started at anchor 3) and the new one are disjoint.
  const first = { x: box.x + box.width * 0.1, y: box.y + box.height * 0.3 };
  const second = { x: box.x + box.width * 0.34, y: box.y + box.height * 0.72 };
  const third = { x: box.x + box.width * 0.68, y: box.y + box.height * 0.45 };

  await page.getByRole('button', { name: 'Fib retracement drawing tool group' }).click();
  await page.getByRole('menuitemradio', { name: 'Trend-based fib extension' }).click();

  // The pending drawing paints a handle on every point it has, so a handle tracking the
  // cursor is proof the 1 -> 2 leg previews from the first click the way TradingView's does.
  // The old renderer bailed out before three anchors existed and painted neither.
  const previewHandle = { x: second.x - box.x - 30, y: second.y - box.y - 30, width: 60, height: 60 };

  await page.mouse.click(first.x, first.y);
  // Stepped, because the preview anchor follows the pointer one move behind.
  await page.mouse.move(second.x, second.y, { steps: 10 });
  await expect
    .poll(async () => countRegionInk(page, previewHandle, ANCHOR_HANDLE_COLOR), {
      message: 'the 1 -> 2 leg should preview from the first click, as it does on TradingView',
    })
    .toBeGreaterThan(0);

  await page.mouse.click(second.x, second.y);
  await page.mouse.move(third.x, third.y, { steps: 10 });
  await page.mouse.click(third.x, third.y);
  await expect(canvas).toHaveAttribute('data-drawings-count', '1');

  const scale = await readCanvasScale(page);
  expect(scale, 'the probe assumes the canvas is addressable in CSS pixels').toBeGreaterThan(0);

  const insideBox = await countColumnInk(page, (second.x + third.x) / 2 - box.x, LEVEL_38_COLOR);
  const beforeSecondAnchor = await countColumnInk(page, (first.x + second.x) / 2 - box.x, LEVEL_38_COLOR);
  // Far enough right to clear the level labels, which are orange too and sit just outside
  // the box, but still inside the strip the old renderer painted.
  const pastThirdAnchor = await countColumnInk(page, third.x - box.x + 150, LEVEL_38_COLOR);

  expect(insideBox, 'the levels must run between the second and third anchors').toBeGreaterThan(0);
  expect(beforeSecondAnchor, 'the first anchor sits outside the level box').toBe(0);
  expect(pastThirdAnchor, 'the box must stop on the third anchor, not overhang it').toBe(0);

  // TradingView lists 1.618 upwards but leaves them unchecked, so a fresh extension draws
  // nothing past 100%.
  await expect
    .poll(async () =>
      page.evaluate(() => {
        const saved = window.localStorage.getItem('procharting.drawings');
        const drawing = (JSON.parse(saved ?? '[]') as Array<Record<string, unknown>>).find(
          (entry) => entry.kind === 'fib-extension',
        );
        if (!drawing) return null;

        return (drawing.fibLevels as Array<{ value: number; enabled: boolean }>)
          .filter((level) => level.enabled)
          .map((level) => level.value);
      }),
    )
    .toEqual([0, 0.236, 0.382, 0.5, 0.618, 0.786, 1]);

  expect(pageErrors).toEqual([]);
});
