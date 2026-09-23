import { expect, test, type Locator, type Page } from '@playwright/test';

import { signInAsTestUser } from './support/session';

/**
 * The parallel channel, regression trend and info line against TradingView's behaviour, driven
 * with real pointer input: placement, the stored model, and the channel's drag rules. The
 * numbers each rule must produce come from TradingView's recording and its shipped defaults.
 */

const CLOSE_AT = (index: number) => 100 + Math.sin((index + 1) / 11) * 6;

/** A calm deterministic series; the regression fit below is computed from the same closes. */
const createMockKlines = () => {
  const start = Date.UTC(2026, 0, 1, 0, 0, 0);

  return Array.from({ length: 240 }, (_unused, index) => {
    const open = 100 + Math.sin(index / 11) * 6;
    const close = CLOSE_AT(index);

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

interface Anchor {
  logicalIndex: number;
  price: number;
}

const readDrawing = (page: Page, kind: string) =>
  page.evaluate((drawingKind) => {
    const saved = JSON.parse(window.localStorage.getItem('procharting.drawings') ?? '[]') as Array<{
      kind: string;
      anchors: Array<{ logicalIndex: number; price: number }>;
      showMidline: boolean;
      stats: { alwaysShow: boolean; position: string };
    }>;
    return saved.find((entry) => entry.kind === drawingKind) ?? null;
  }, kind);

/**
 * Drawings persist to localStorage a beat after the canvas repaints, so wait for the saved
 * record — or, after a drag, for its anchors to differ from `before`.
 */
const waitForDrawing = async (page: Page, kind: string, before?: Anchor[]) => {
  let drawing: Awaited<ReturnType<typeof readDrawing>> = null;
  await expect
    .poll(async () => {
      drawing = await readDrawing(page, kind);
      return drawing !== null && (before === undefined || JSON.stringify(drawing.anchors) !== JSON.stringify(before));
    })
    .toBe(true);
  return drawing!;
};

/**
 * Screen <-> anchor mapping for the price pane, from what the canvas publishes about itself.
 * The plot height comes from where the pane put its own last price, so it needs no layout
 * constant.
 */
const readPlotMapping = async (canvas: Locator) => {
  const box = (await canvas.boundingBox())!;
  const data = await canvas.evaluate((element) => {
    const dataset = (element as HTMLCanvasElement).dataset;
    const plotLeft = getComputedStyle(element.closest('.chart-layout-cell')!).getPropertyValue('--chart-plot-left');
    return {
      plotLeft: Number.parseFloat(plotLeft),
      viewStart: Number(dataset.viewStartIndex),
      barSpacing: Number(dataset.barSpacing),
      min: Number(dataset.priceScaleMin),
      max: Number(dataset.priceScaleMax),
      currentValue: Number(dataset.priceScaleCurrentValue),
      currentY: Number(dataset.currentPriceY),
    };
  });
  const span = data.max - data.min;
  const plotHeight = data.currentY / (1 - (data.currentValue - data.min) / span);
  return {
    x: (logicalIndex: number) => box.x + data.plotLeft + (logicalIndex - data.viewStart) * data.barSpacing,
    y: (price: number) => box.y + (1 - (price - data.min) / span) * plotHeight,
    logicalIndex: (x: number) => (x - box.x - data.plotLeft) / data.barSpacing + data.viewStart,
    price: (y: number) => data.min + (1 - (y - box.y) / plotHeight) * span,
  };
};

const baseAt = ([first, second]: Anchor[], logicalIndex: number) =>
  first!.price + ((second!.price - first!.price) * (logicalIndex - first!.logicalIndex)) / (second!.logicalIndex - first!.logicalIndex);

const openLineTool = async (page: Page, name: string) => {
  await page.getByRole('button', { name: /drawing tool group$/ }).first().click();
  await page.getByRole('menuitemradio', { name: new RegExp(`^${name}`) }).click();
};

test.beforeEach(async ({ page }) => {
  await installAppMocks(page);
  await signInAsTestUser(page);
  await page.goto('/');
  const canvas = page.locator('canvas.chart-canvas').first();
  await expect(canvas).toHaveAttribute('aria-label', 'BTC/USDT 1d chart pane 1');
  await expect(canvas).toHaveAttribute('data-drawings-count', '0');
});

test('the parallel channel keeps TradingView geometry and drag rules', async ({ page }) => {
  const pageErrors: string[] = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));
  const canvas = page.locator('canvas.chart-canvas').first();
  const box = (await canvas.boundingBox())!;

  const first = { x: box.x + box.width * 0.2, y: box.y + box.height * 0.3 };
  const second = { x: box.x + box.width * 0.7, y: box.y + box.height * 0.45 };
  // The width click lands between the midpoint and the right end, as in the recording.
  const third = { x: box.x + box.width * 0.55, y: box.y + box.height * 0.62 };

  await openLineTool(page, 'Parallel channel');
  await page.mouse.click(first.x, first.y);
  await page.mouse.move(second.x, second.y, { steps: 8 });
  await page.mouse.click(second.x, second.y);
  await page.mouse.move(third.x, third.y, { steps: 8 });
  await page.mouse.click(third.x, third.y);
  await expect(canvas).toHaveAttribute('data-drawings-count', '1');

  const placed = await waitForDrawing(page, 'parallel-channel');
  const [p1, p2, p3] = placed.anchors;
  expect(placed.showMidline, "TradingView's dashed midline is on by default").toBe(true);
  expect(p3!.logicalIndex, 'the width point is stored at the first point time').toBeCloseTo(p1!.logicalIndex, 9);

  const map = await readPlotMapping(canvas);
  // The third click lies on the offset rail: the width is vertical, not perpendicular.
  const offset = p3!.price - p1!.price;
  expect(baseAt([p1!, p2!], map.logicalIndex(third.x)) + offset).toBeCloseTo(map.price(third.y), 0);

  // The offset rail's midpoint handle moves only that rail, through the pointer.
  const upperMid = {
    x: map.x((p1!.logicalIndex + p2!.logicalIndex) / 2),
    y: map.y((p1!.price + p2!.price) / 2 + offset),
  };
  await page.mouse.move(upperMid.x, upperMid.y);
  await expect(canvas).toHaveAttribute('data-drawing-hover-target', 'channel-upper-mid');
  expect(await canvas.evaluate((element) => getComputedStyle(element).cursor)).toBe('ns-resize');
  const target = { x: upperMid.x + 60, y: upperMid.y + 40 };
  await page.mouse.down();
  await page.mouse.move(target.x, target.y, { steps: 10 });
  await page.mouse.up();

  const widened = (await waitForDrawing(page, 'parallel-channel', placed.anchors)).anchors;
  expect(widened[0]!.price).toBeCloseTo(p1!.price, 9);
  expect(widened[1]!.price).toBeCloseTo(p2!.price, 9);
  const widenedOffset = widened[2]!.price - widened[0]!.price;
  expect(baseAt(widened, map.logicalIndex(target.x)) + widenedOffset).toBeCloseTo(map.price(target.y), 0);

  // A base corner moves its side's pair and keeps the width.
  await page.mouse.move(map.x(widened[0]!.logicalIndex), map.y(widened[0]!.price));
  await expect(canvas).toHaveAttribute('data-drawing-hover-target', 'start');
  await page.mouse.down();
  await page.mouse.move(first.x - 40, first.y - 30, { steps: 10 });
  await page.mouse.up();

  const moved = (await waitForDrawing(page, 'parallel-channel', widened)).anchors;
  expect(moved[2]!.logicalIndex).toBeCloseTo(moved[0]!.logicalIndex, 9);
  expect(moved[2]!.price - moved[0]!.price).toBeCloseTo(widenedOffset, 6);
  expect(moved[1]!.price).toBeCloseTo(widened[1]!.price, 9);

  expect(pageErrors).toEqual([]);
});

test('the regression trend fits the closes between its two bars', async ({ page }) => {
  const canvas = page.locator('canvas.chart-canvas').first();
  const box = (await canvas.boundingBox())!;

  await openLineTool(page, 'Regression trend');
  await page.mouse.click(box.x + box.width * 0.25, box.y + box.height * 0.2);
  await page.mouse.move(box.x + box.width * 0.7, box.y + box.height * 0.8, { steps: 8 });
  await page.mouse.click(box.x + box.width * 0.7, box.y + box.height * 0.8);
  await expect(canvas).toHaveAttribute('data-drawings-count', '1');

  const drawing = await waitForDrawing(page, 'regression-trend');
  expect(drawing.anchors).toHaveLength(2);
  const [start, end] = drawing.anchors;
  // Both anchors are stored as whole bars, and the click heights are replaced by the fit.
  expect(Number.isInteger(start!.logicalIndex)).toBe(true);
  expect(Number.isInteger(end!.logicalIndex)).toBe(true);

  const from = Math.floor(start!.logicalIndex);
  const to = Math.floor(end!.logicalIndex);
  const closes = Array.from({ length: to - from + 1 }, (_unused, offset) => Number(CLOSE_AT(from + offset).toFixed(2)));
  const meanX = (closes.length - 1) / 2;
  const meanY = closes.reduce((sum, value) => sum + value, 0) / closes.length;
  let sumXX = 0;
  let sumXY = 0;
  closes.forEach((value, offset) => {
    sumXX += (offset - meanX) ** 2;
    sumXY += (offset - meanX) * (value - meanY);
  });
  const slope = sumXY / sumXX;
  const intercept = meanY - slope * meanX;
  expect(start!.price).toBeCloseTo(intercept, 6);
  expect(end!.price).toBeCloseTo(intercept + slope * (closes.length - 1), 6);
});

test('the info line always shows its stats card, and the card grabs the line', async ({ page }) => {
  const canvas = page.locator('canvas.chart-canvas').first();
  const box = (await canvas.boundingBox())!;
  const first = { x: box.x + box.width * 0.2, y: box.y + box.height * 0.25 };
  const second = { x: box.x + box.width * 0.6, y: box.y + box.height * 0.65 };

  await openLineTool(page, 'Info line');
  await page.mouse.click(first.x, first.y);
  await page.mouse.move(second.x, second.y, { steps: 8 });
  await page.mouse.click(second.x, second.y);
  await expect(canvas).toHaveAttribute('data-drawings-count', '1');

  const drawing = await waitForDrawing(page, 'info-line');
  expect(drawing.stats.alwaysShow).toBe(true);
  expect(drawing.stats.position).toBe('center');

  // Deselect, then point at the card: it hangs 12px right of the midpoint and, for a line
  // falling to the right, above it.
  await page.mouse.click(box.x + box.width * 0.9, box.y + box.height * 0.1);
  await expect(canvas).toHaveAttribute('data-selected-drawing', '');
  const cardPoint = { x: (first.x + second.x) / 2 + 40, y: (first.y + second.y) / 2 - 12 - 40 };
  await page.mouse.move(cardPoint.x, cardPoint.y);
  await expect(canvas).toHaveAttribute('data-drawing-hover-target', 'body');
  await page.mouse.click(cardPoint.x, cardPoint.y);
  await expect(canvas).toHaveAttribute('data-selected-drawing', /^info-line\|/);
});
