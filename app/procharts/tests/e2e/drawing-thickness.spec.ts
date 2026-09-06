import { expect, test, type Page } from '@playwright/test';

import { signInAsTestUser } from './support/session';

/** The default drawing blue every trend line and anchor handle is stroked with. */
const DRAWING_BLUE = { red: 41, green: 98, blue: 255 };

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

test('every line drawing exposes its thickness in the settings dialog', async ({ page }) => {
  const pageErrors: string[] = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));

  await installAppMocks(page);
  await signInAsTestUser(page);
  await page.goto('/');

  const canvas = page.locator('canvas.chart-canvas').first();
  await expect(canvas).toHaveAttribute('aria-label', 'BTC/USDT 1d chart pane 1');
  await expect(canvas).toHaveAttribute('data-drawings-count', '0');

  const box = (await canvas.boundingBox())!;
  // A horizontal leg, so a vertical ink column crosses the stroke exactly once and its
  // height is the stroke's thickness.
  const first = { x: box.x + box.width * 0.2, y: box.y + box.height * 0.45 };
  const second = { x: box.x + box.width * 0.6, y: box.y + box.height * 0.45 };

  await page.getByRole('button', { name: 'Trendline drawing tool group' }).click();
  await page.getByRole('menuitemradio', { name: 'Trendline' }).click();
  await page.mouse.click(first.x, first.y);
  await page.mouse.move(second.x, second.y, { steps: 10 });
  await page.mouse.click(second.x, second.y);
  await expect(canvas).toHaveAttribute('data-drawings-count', '1');

  // Clear of both anchor handles, so the column only carries the line itself.
  const probeX = (first.x + second.x) / 2 - box.x;
  const thinInk = await countColumnInk(page, probeX, DRAWING_BLUE);
  expect(thinInk, 'the fresh trend line must paint a stroke to measure').toBeGreaterThan(0);

  const pane = page.locator('[data-selected-drawing]').first();
  await expect(pane).toHaveAttribute('data-selected-drawing', /trend-line/);
  await expect(pane).toHaveAttribute('data-selected-drawing', /\|2px\|/);

  await page.getByRole('button', { name: 'Drawing settings' }).click();
  const thickness = page.getByLabel('Thickness');
  await expect(thickness, 'the Style tab must offer a thickness control').toBeVisible();
  await expect(thickness).toHaveValue('2');
  await expect(thickness.locator('option')).toHaveText(['1px', '2px', '3px', '4px', '5px', '6px']);

  await thickness.selectOption('6');
  await expect(pane).toHaveAttribute('data-selected-drawing', /\|6px\|/);

  await page.getByRole('button', { name: 'Ok' }).click();
  await expect
    .poll(async () => countColumnInk(page, probeX, DRAWING_BLUE), {
      message: 'a 6px trend line must lay down more ink than the 2px one it replaced',
    })
    .toBeGreaterThan(thinInk);

  expect(pageErrors).toEqual([]);
});

test('the highlighter keeps its 20px default and can reach the 24px freehand maximum', async ({ page }) => {
  const pageErrors: string[] = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));

  await installAppMocks(page);
  await signInAsTestUser(page);
  await page.goto('/');

  const canvas = page.locator('canvas.chart-canvas').first();
  await expect(canvas).toHaveAttribute('data-drawings-count', '0');

  const box = (await canvas.boundingBox())!;
  await page.getByRole('button', { name: 'Brush drawing tool group' }).click();
  await page.getByRole('menuitemradio', { name: 'Highlighter' }).click();

  await page.mouse.move(box.x + box.width * 0.25, box.y + box.height * 0.5);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.55, box.y + box.height * 0.5, { steps: 20 });
  await page.mouse.up();
  await expect(canvas).toHaveAttribute('data-drawings-count', '1');

  const pane = page.locator('[data-selected-drawing]').first();
  await expect(pane).toHaveAttribute('data-selected-drawing', /highlighter/);
  // The 1-6px picker used to be the only way in, so touching width clamped 20px down to 6px.
  await expect(pane).toHaveAttribute('data-selected-drawing', /\|20px\|/);

  await page.getByRole('button', { name: 'Drawing settings' }).click();
  const thickness = page.getByLabel('Thickness');
  await expect(thickness).toHaveValue('20');
  await expect(thickness.locator('option')).toHaveText(['2px', '4px', '8px', '12px', '16px', '20px', '24px']);

  await thickness.selectOption('24');
  await expect(pane).toHaveAttribute('data-selected-drawing', /\|24px\|/);

  expect(pageErrors).toEqual([]);
});

test('thickness follows the painter: a rectangle offers it, a volume profile does not', async ({ page }) => {
  const pageErrors: string[] = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));

  await installAppMocks(page);
  await signInAsTestUser(page);
  await page.goto('/');

  const canvas = page.locator('canvas.chart-canvas').first();
  await expect(canvas).toHaveAttribute('data-drawings-count', '0');

  const box = (await canvas.boundingBox())!;
  const drawTwoAnchors = async (offset: number) => {
    await page.mouse.click(box.x + box.width * (0.15 + offset), box.y + box.height * 0.35);
    await page.mouse.move(box.x + box.width * (0.3 + offset), box.y + box.height * 0.6, { steps: 10 });
    await page.mouse.click(box.x + box.width * (0.3 + offset), box.y + box.height * 0.6);
  };

  // A shape, drawn through the same shared Style tab as the line tools.
  await page.getByRole('button', { name: 'Brush drawing tool group' }).click();
  await page.getByRole('menuitemradio', { name: 'Rectangle', exact: true }).click();
  await drawTwoAnchors(0);
  await expect(canvas).toHaveAttribute('data-drawings-count', '1');

  await page.getByRole('button', { name: 'Drawing settings' }).click();
  await expect(page.getByLabel('Thickness')).toBeVisible();
  await page.getByRole('button', { name: 'Ok' }).click();

  // The volume profile paints histogram rows at fixed weights and never reads lineWidth,
  // so neither the dialog nor the toolbar should pretend it has a thickness.
  await page.getByRole('button', { name: 'Long position drawing tool group' }).click();
  await page.getByRole('menuitemradio', { name: 'Fixed range volume profile' }).click();
  await drawTwoAnchors(0.4);
  await expect(canvas).toHaveAttribute('data-drawings-count', '2');

  const pane = page.locator('[data-selected-drawing]').first();
  await expect(pane).toHaveAttribute('data-selected-drawing', /fixed-volume-profile/);
  await expect(page.getByRole('button', { name: 'Drawing line width' })).toHaveCount(0);

  await page.getByRole('button', { name: 'Drawing settings' }).click();
  await expect(page.getByLabel('Thickness')).toHaveCount(0);

  expect(pageErrors).toEqual([]);
});
