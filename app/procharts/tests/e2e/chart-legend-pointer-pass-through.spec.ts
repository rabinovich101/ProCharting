import { expect, test, type Locator, type Page } from '@playwright/test';
import {
  TEST_ACCOUNT_LAYOUT_STORAGE_KEY,
  waitForStoredAccountLayout,
} from './support/chart-layout-storage';
import { signInAsTestUser } from './support/session';

/**
 * The legends at the top of the price pane sit above the canvas. Their containers used to
 * take the pointer across their whole box, so the empty strip beside the logo and the space
 * right of a short indicator row swallowed clicks: a drawing could not be placed there, and a
 * drag that crossed a legend ended, because the canvas ends its drag on `mouseleave`.
 *
 * Now only legend content takes the pointer (the OHLC line, each indicator row, the collapse
 * toggle), nothing in the legends takes it while a drawing tool is armed, and a mouse drag
 * that starts on a canvas keeps the pointer until release.
 */

const PROBE_STEP_PX = 6;

const createMockKlines = () => {
  const start = Date.UTC(2026, 0, 1, 0, 0, 0);

  return Array.from({ length: 240 }, (_unused, index) => {
    const open = 100 + Math.sin(index / 8) * 6 + index * 0.08;
    const close = open + Math.cos(index / 5) * 2;

    return [
      start + index * 60_000,
      open.toFixed(2),
      (Math.max(open, close) + 1.25).toFixed(2),
      (Math.min(open, close) - 1.1).toFixed(2),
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

  // Hermetic layout sync: an empty account, and every write accepted.
  await page.route(
    (url) => url.pathname === '/rest/v1/chart_layouts',
    async (route) => {
      const method = route.request().method();
      if (method === 'GET') {
        await route.fulfill({ body: '[]', contentType: 'application/json', status: 200 });
        return;
      }
      if (method === 'POST') {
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

  await page.route(
    (url) => url.pathname === '/api/indicators',
    async (route) => {
      await route.fulfill({
        body: JSON.stringify({ indicators: [] }),
        contentType: 'application/json',
        status: 200,
      });
    },
  );

  await page.route('https://www.googletagmanager.com/gtag/js**', async (route) => {
    await route.fulfill({ body: '', contentType: 'application/javascript', status: 200 });
  });
};

const openApp = async (page: Page) => {
  await installAppMocks(page);
  await signInAsTestUser(page);
  await page.goto('/');
  // Generous: the first spec of a run pays for Next dev cold-compiling the chart page.
  await expect(page.getByRole('button', { name: 'Trade', exact: true })).toBeVisible({
    timeout: 60_000,
  });
};

/**
 * Seeds `smaCount` SMA rows and one Bollinger Bands row into the price stack. The Bollinger
 * row prints three values, so it is clearly wider than an SMA row and leaves an empty strip
 * right of every SMA row inside the stack's box.
 */
const seedPriceIndicators = async (page: Page, smaCount: number) => {
  await waitForStoredAccountLayout(page);
  await page.evaluate(
    ({ storageKey, total }) => {
      const storedLayoutState = JSON.parse(
        window.localStorage.getItem(storageKey) ?? '{"layouts":[],"activeId":null}',
      );
      const layouts = storedLayoutState.layouts;
      const layout = layouts[0];
      layout.indicators = [
        { id: 'legend-bb', definitionId: 'bb', visible: true, settings: {} },
        ...Array.from({ length: total }, (_unused, index) => ({
          id: `legend-sma-${index}`,
          definitionId: 'sma',
          visible: true,
          settings: { period: 10 + index * 3, source: 'close', color: '#f5c84b' },
        })),
      ];
      layout.updatedAt = Date.now();
      window.localStorage.setItem(
        storageKey,
        JSON.stringify({ layouts, activeId: storedLayoutState.activeId }),
      );
    },
    { storageKey: TEST_ACCOUNT_LAYOUT_STORAGE_KEY, total: smaCount },
  );
  await page.reload();
  await expect(page.locator('#price-indicator-legend-0 .indicator-legend-row')).toHaveCount(
    smaCount + 1,
  );
};

const priceCanvas = (page: Page) => page.locator('[data-pane-row="price"] canvas.chart-canvas');

const boxOf = async (locator: Locator) => {
  const box = await locator.boundingBox();
  if (!box) throw new Error('Expected the element to have a box.');
  return box;
};

/** Parks the mouse on the plot, well below the legends, so no row is in its hover state. */
const parkMouse = async (page: Page) => {
  const box = await boxOf(priceCanvas(page));
  await page.mouse.move(box.x + box.width * 0.4, box.y + box.height * 0.8);
};

interface LegendProbe {
  probed: number;
  canvasHits: number;
  /** `tag.class.list` of every non-canvas element hit, with its count. */
  blocked: Record<string, number>;
}

/**
 * `elementFromPoint` on a grid over the instrument legend and the price indicator stack.
 * A point passes when it reaches the price canvas, or, when `allowContent` is set, when it
 * lands on legend content: the OHLC line, an indicator row or the collapse toggle.
 */
const probeLegends = (page: Page, allowContent: boolean) =>
  page.evaluate(
    ({ step, allowContent: allow }): LegendProbe => {
      const canvas = document.querySelector('[data-pane-row="price"] canvas.chart-canvas');
      const boxes = Array.from(
        document.querySelectorAll(
          '[data-pane-row="price"] .instrument-legend-overlay, #price-indicator-legend-0',
        ),
      ).map((element) => element.getBoundingClientRect());
      const result: LegendProbe = { probed: 0, canvasHits: 0, blocked: {} };

      for (const box of boxes) {
        for (let x = box.left + 1; x < box.right - 1; x += step) {
          for (let y = box.top + 1; y < box.bottom - 1; y += step) {
            result.probed += 1;
            const hit = document.elementFromPoint(x, y);
            if (hit === canvas) {
              result.canvasHits += 1;
              continue;
            }
            if (
              allow &&
              hit?.closest(
                '.instrument-legend-line, .indicator-legend-row, .indicator-legend-toggle-host',
              )
            ) {
              continue;
            }
            const label = hit
              ? [hit.tagName.toLowerCase(), ...Array.from(hit.classList)].join('.')
              : 'null';
            result.blocked[label] = (result.blocked[label] ?? 0) + 1;
          }
        }
      }

      return result;
    },
    { step: PROBE_STEP_PX, allowContent },
  );

/** Whether the element on top at the point is the price canvas. */
const hitsCanvas = (page: Page, point: { x: number; y: number }) =>
  page.evaluate(
    ({ x, y }) =>
      document.elementFromPoint(x, y) ===
      document.querySelector('[data-pane-row="price"] canvas.chart-canvas'),
    point,
  );

const isOverLegend = (page: Page, point: { x: number; y: number }, selector: string) =>
  page.evaluate(
    ({ x, y, selector: legendSelector }) =>
      document.elementFromPoint(x, y)?.closest(legendSelector) != null,
    { ...point, selector },
  );

/** Points with legend geometry worth probing one by one, measured from the live layout. */
const measureLegendPoints = (page: Page) =>
  page.evaluate(() => {
    const rectOf = (selector: string) => {
      const element = document.querySelector(selector);
      if (!element) throw new Error(`Missing ${selector}`);
      return element.getBoundingClientRect();
    };
    const overlay = rectOf('[data-pane-row="price"] .instrument-legend-overlay');
    const badge = rectOf('.chart-brand-badge');
    const toggle = rectOf('.indicator-legend-toggle-host');
    const field = rectOf('.instrument-legend-field');
    const line = rectOf('.instrument-legend-line');
    const rows = Array.from(
      document.querySelectorAll('#price-indicator-legend-0 .indicator-legend-row'),
    ).map((row) => row.getBoundingClientRect());
    const stack = rectOf('#price-indicator-legend-0');
    const shortRow = rows[1];
    const widestRight = Math.max(...rows.map((row) => row.right));

    return {
      overlay: { left: overlay.left, right: overlay.right, top: overlay.top, bottom: overlay.bottom },
      stackRight: stack.right,
      besideLogo: { x: toggle.right + 40, y: badge.top + badge.height / 2 },
      ohlcText: { x: field.left + field.width / 2, y: field.top + field.height / 2 },
      line: { left: line.left, right: line.right, y: line.top + line.height / 2 },
      rightOfShortRow: {
        x: shortRow.right + (widestRight - shortRow.right) / 2,
        y: shortRow.top + shortRow.height / 2,
      },
      shortRowSlack: widestRight - shortRow.right,
      rowGap: { x: rows[1].left + 20, y: (rows[1].bottom + rows[2].top) / 2 },
      rowGapHeight: rows[2].top - rows[1].bottom,
      thirdRow: { x: rows[2].left + 30, y: rows[2].top + rows[2].height / 2 },
      rowsBottom: rows[rows.length - 1].bottom,
      rowsLeft: rows[0].left,
    };
  });

/** The `index,price` pairs at the end of `data-selected-drawing`. */
const readSelectedAnchors = async (page: Page) => {
  const label = await priceCanvas(page).getAttribute('data-selected-drawing');
  if (!label) throw new Error('Expected the new drawing to be selected.');

  return label
    .split('|')
    .filter((entry) => /^-?\d+\.\d{2},-?\d+\.\d{2}$/.test(entry))
    .map((entry) => {
      const [logicalIndex, price] = entry.split(',').map(Number);
      return { logicalIndex, price };
    });
};

/** The first anchor of the one drawing the chart has persisted. */
const readStoredStartAnchor = (page: Page) =>
  page.evaluate(() => {
    const stored = JSON.parse(window.localStorage.getItem('procharting.drawings') ?? '[]') as Array<{
      anchors: Array<{ logicalIndex: number; price: number }>;
    }>;
    return stored.length === 1 ? stored[0].anchors[0] : null;
  });

const readCrosshairIndex = async (page: Page) =>
  Number(await priceCanvas(page).getAttribute('data-crosshair-index'));

const readViewStart = async (page: Page) =>
  Number(await priceCanvas(page).getAttribute('data-view-start'));

const armTrendLine = async (page: Page) => {
  await page.getByRole('button', { name: 'Trendline drawing tool group' }).click();
  await page
    .getByRole('menu', { name: 'Trend line tools' })
    .getByRole('menuitemradio', { name: 'Trendline' })
    .click();
  await expect(priceCanvas(page)).toHaveAttribute('data-active-drawing-tool', 'trend-line');
};

test.describe('chart legends let the pointer through to the canvas', () => {
  test.use({ viewport: { width: 1400, height: 900 } });

  test.beforeEach(async ({ page }) => {
    await openApp(page);
    await seedPriceIndicators(page, 7);
    await expect(page.locator('.chart-brand-badge')).toBeVisible();
    await expect(page.locator('.indicator-legend-toggle')).toHaveAttribute('aria-expanded', 'true');
  });

  test('idle: only legend content takes the pointer', async ({ page }) => {
    await parkMouse(page);

    const probe = await probeLegends(page, true);
    expect(probe.probed).toBeGreaterThan(200);
    expect(probe.blocked, 'elements other than legend content that took the pointer').toEqual({});
    expect(probe.canvasHits).toBeGreaterThan(probe.probed / 4);
    // Read from the served stylesheet: a dev server holding stale CSS fails here, not later.
    expect(
      await page
        .locator('[data-pane-row="price"] .instrument-legend-overlay')
        .evaluate((element) => getComputedStyle(element).pointerEvents),
    ).toBe('none');

    const points = await measureLegendPoints(page);
    // Each probe must sit inside a legend box, or it proves nothing.
    expect(points.besideLogo.x).toBeLessThan(points.overlay.right);
    expect(points.besideLogo.y).toBeLessThan(points.overlay.bottom);
    expect(points.shortRowSlack).toBeGreaterThan(30);
    expect(points.rightOfShortRow.x).toBeLessThan(points.stackRight);
    expect(points.rowGapHeight).toBeGreaterThan(1);

    expect(await hitsCanvas(page, points.besideLogo), 'the strip beside the logo').toBe(true);
    expect(await hitsCanvas(page, points.rightOfShortRow), 'right of a short row').toBe(true);
    expect(await hitsCanvas(page, points.rowGap), 'the gap between two rows').toBe(true);
    expect(await hitsCanvas(page, points.ohlcText), 'the OHLC text').toBe(false);
  });

  test('armed: a trend line is placed on the OHLC text and beside the logo', async ({ page }) => {
    await armTrendLine(page);
    await parkMouse(page);

    const probe = await probeLegends(page, false);
    expect(probe.probed).toBeGreaterThan(200);
    expect(probe.blocked, 'elements that took the pointer from an armed tool').toEqual({});

    const points = await measureLegendPoints(page);
    const canvas = priceCanvas(page);
    await expect(canvas).toHaveAttribute('data-drawings-count', '0');

    await page.mouse.move(points.ohlcText.x, points.ohlcText.y, { steps: 5 });
    const firstIndex = await readCrosshairIndex(page);
    await page.mouse.click(points.ohlcText.x, points.ohlcText.y);

    await page.mouse.move(points.besideLogo.x, points.besideLogo.y, { steps: 10 });
    const secondIndex = await readCrosshairIndex(page);
    await page.mouse.click(points.besideLogo.x, points.besideLogo.y);

    await expect(canvas).toHaveAttribute('data-drawings-count', '1');
    await expect(canvas).toHaveAttribute('data-selected-drawing', /^trend-line\|/);
    const anchors = await readSelectedAnchors(page);
    expect(anchors).toHaveLength(2);
    expect(Math.abs(anchors[0].logicalIndex - firstIndex)).toBeLessThanOrEqual(1);
    expect(Math.abs(anchors[1].logicalIndex - secondIndex)).toBeLessThanOrEqual(1);
    expect(secondIndex).toBeGreaterThan(firstIndex);
    // The OHLC text sits above the logo row, so the first anchor is the higher price.
    expect(anchors[0].price).toBeGreaterThan(anchors[1].price);
  });

  test('an anchor dragged across the legend rows keeps its drag', async ({ page }) => {
    const points = await measureLegendPoints(page);
    const box = await boxOf(priceCanvas(page));
    const canvas = priceCanvas(page);
    const start = { x: points.rowsLeft + 150, y: points.rowsBottom + 80 };
    const end = { x: box.x + box.width * 0.6, y: box.y + box.height * 0.7 };

    await armTrendLine(page);
    await page.mouse.click(start.x, start.y);
    await page.mouse.move(end.x, end.y, { steps: 5 });
    await page.mouse.click(end.x, end.y);
    await expect(canvas).toHaveAttribute('data-drawings-count', '1');
    await expect(canvas).toHaveAttribute('data-active-drawing-tool', '');
    const [startBefore] = await readSelectedAnchors(page);
    await expect.poll(() => readStoredStartAnchor(page)).not.toBeNull();
    const storedBefore = await readStoredStartAnchor(page);

    await page.mouse.move(start.x, start.y, { steps: 3 });
    await expect(canvas).toHaveAttribute('data-drawing-hover-target', 'start');
    await page.mouse.down();

    const target = points.thirdRow;
    expect(await isOverLegend(page, target, '.indicator-legend-row')).toBe(true);
    const steps = 12;
    let stepsOverRows = 0;
    for (let step = 1; step <= steps; step += 1) {
      const point = {
        x: start.x + ((target.x - start.x) * step) / steps,
        y: start.y + ((target.y - start.y) * step) / steps,
      };
      await page.mouse.move(point.x, point.y);
      if (await isOverLegend(page, point, '.indicator-legend-row')) {
        stepsOverRows += 1;
        await expect(canvas).toHaveAttribute('data-drawing-drag-mode', 'start');
      }
    }
    expect(stepsOverRows).toBeGreaterThan(2);
    const releaseIndex = await readCrosshairIndex(page);
    await page.mouse.up();

    // The stored anchor is the proof: it moved all the way to the release point over a row.
    await expect
      .poll(async () => (await readStoredStartAnchor(page))?.price)
      .toBeGreaterThan(storedBefore?.price ?? Infinity);
    const storedAfter = await readStoredStartAnchor(page);
    const [startAfter] = await readSelectedAnchors(page);
    expect(storedAfter?.price).toBeCloseTo(startAfter.price, 1);
    expect(Math.abs(startAfter.logicalIndex - releaseIndex)).toBeLessThanOrEqual(1);
    expect(startAfter.logicalIndex).toBeLessThan(startBefore.logicalIndex);
    expect(startAfter.price).toBeGreaterThan(startBefore.price);
    await expect(canvas).toHaveAttribute('data-drawing-drag-mode', 'none');
  });

  test('a pan dragged across the OHLC line keeps moving the view', async ({ page }) => {
    const points = await measureLegendPoints(page);
    const box = await boxOf(priceCanvas(page));
    const from = { x: box.x + box.width * 0.5, y: box.y + box.height * 0.6 };
    const { line } = points;
    const stride = (line.right - line.left - 40) / 5;

    const viewStartBeforePan = await readViewStart(page);
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(line.right - 20, line.y, { steps: 12 });
    await expect(priceCanvas(page)).toHaveAttribute('data-drag-mode', 'chart-pan');

    const viewStarts: number[] = [];
    for (let step = 0; step <= 5; step += 1) {
      const point = { x: line.right - 20 - step * stride, y: line.y };
      await page.mouse.move(point.x, point.y);
      if (step > 0) {
        expect(await isOverLegend(page, point, '.instrument-legend-line')).toBe(true);
      }
      viewStarts.push(await readViewStart(page));
    }
    await page.mouse.up();

    // After release the view sits where the last move over the line left it.
    expect(await readViewStart(page)).toBe(viewStarts[viewStarts.length - 1]);
    expect(viewStarts[viewStarts.length - 1]).not.toBe(viewStartBeforePan);
    // Every move along the line kept dragging the view.
    for (let step = 1; step < viewStarts.length; step += 1) {
      expect(viewStarts[step], `view start after move ${step}`).not.toBe(viewStarts[step - 1]);
    }
    await expect(priceCanvas(page)).toHaveAttribute('data-drag-mode', 'none');
  });

  test('a drag released over the widget bar ends there', async ({ page }) => {
    const box = await boxOf(priceCanvas(page));
    const widgetBar = await boxOf(page.getByRole('toolbar', { name: 'Widget bar' }));
    const canvas = priceCanvas(page);
    const from = { x: box.x + box.width * 0.5, y: box.y + box.height * 0.6 };
    const outside = { x: widgetBar.x + widgetBar.width / 2, y: from.y };

    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(outside.x, outside.y, { steps: 12 });
    // Captured: the drag goes on past the canvas edge.
    await expect(canvas).toHaveAttribute('data-drag-mode', 'chart-pan');
    await page.mouse.up();
    await expect(canvas).toHaveAttribute('data-drag-mode', 'none');

    const viewStartAfterRelease = await readViewStart(page);
    await page.mouse.move(from.x, from.y, { steps: 12 });
    await page.mouse.move(from.x - 200, from.y, { steps: 6 });
    await expect(canvas).toHaveAttribute('data-drag-mode', 'none');
    expect(await readViewStart(page)).toBe(viewStartAfterRelease);
  });

  test('legend controls still work', async ({ page }) => {
    const points = await measureLegendPoints(page);

    await page.mouse.click(points.ohlcText.x, points.ohlcText.y, { button: 'right' });
    const legendMenu = page.getByRole('menu', { name: 'Legend settings pane 1' });
    await expect(legendMenu).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(legendMenu).toHaveCount(0);

    const toggle = page.locator('.indicator-legend-toggle');
    const priceLegend = page.getByLabel('Price indicators pane 1');
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await expect(priceLegend).toBeHidden();
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-expanded', 'true');
    await expect(priceLegend).toBeVisible();

    const row = page.locator('#price-indicator-legend-0 .indicator-legend-row').nth(2);
    await row.hover();
    await expect(row.locator('.indicator-legend-actions')).toBeVisible();
    await row.getByRole('button', { name: /^Settings for / }).click();
    await expect(page.locator('.indicator-settings-dialog')).toBeVisible();
  });

  // The pane stack's own non-passive wheel listener zooms the chart wherever the wheel turns
  // over the price pane, legend rows included, so the stack is never wheel-scrolled.
  test('a wheel over a legend row still zooms the chart', async ({ page }) => {
    const row = page.locator('#price-indicator-legend-0 .indicator-legend-row').nth(2);
    const viewStart = await readViewStart(page);
    await row.hover();
    await page.mouse.wheel(0, -240);
    await expect.poll(() => readViewStart(page)).not.toBe(viewStart);
  });
});
