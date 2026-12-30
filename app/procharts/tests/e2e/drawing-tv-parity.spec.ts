import { expect, test, type Locator, type Page } from '@playwright/test';

import {
  TEST_ACCOUNT_LAYOUT_STORAGE_KEY,
  waitForStoredAccountLayout,
} from './support/chart-layout-storage';
import { setChartThemeThroughLayout } from './support/financials';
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

interface SavedPath {
  id: string;
  anchors: Anchor[];
  leftEnd: string;
  rightEnd: string;
}

const readPaths = (page: Page) =>
  page.evaluate(() =>
    (JSON.parse(window.localStorage.getItem('procharting.drawings') ?? '[]') as Array<SavedPath & { kind: string }>).filter(
      (entry) => entry.kind === 'path',
    ),
  );

const openPathTool = async (page: Page) => {
  await page.getByRole('button', { name: /^(Brush|Path) drawing tool group$/ }).click();
  await page.getByRole('menuitemradio', { name: /^Path/ }).click();
};

/** Places path points with real clicks, moving the pointer between them as a user does. */
const clickPoints = async (page: Page, points: Array<{ x: number; y: number }>) => {
  for (const point of points) {
    await page.mouse.move(point.x, point.y, { steps: 6 });
    await page.mouse.click(point.x, point.y);
  }
};

const expectDistinctAnchors = (anchors: Anchor[]) => {
  const keys = anchors.map((anchor) => `${anchor.logicalIndex.toFixed(4)},${anchor.price.toFixed(4)}`);
  expect(new Set(keys).size, 'no two stored anchors are equal').toBe(keys.length);
};

/**
 * Counts path-blue pixels (the default #2962ff and its anti-aliased tints) in a 3x3 box around
 * each point, given in page coordinates. Two frames are awaited because the render is rAF-gated.
 */
const countBlueInk = (canvas: Locator, box: { x: number; y: number }, points: Array<{ x: number; y: number }>) =>
  canvas.evaluate(
    async (element, [origin, targets]) => {
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const target = element as HTMLCanvasElement;
      const ratio = target.width / target.clientWidth;
      const context = target.getContext('2d')!;
      return targets.map((point) => {
        const data = context.getImageData(
          Math.round((point.x - origin.x) * ratio) - 1,
          Math.round((point.y - origin.y) * ratio) - 1,
          3,
          3,
        ).data;
        let count = 0;
        for (let index = 0; index < data.length; index += 4) {
          if (data[index + 2]! > 180 && data[index + 2]! - data[index]! > 60) count += 1;
        }
        return count;
      });
    },
    [box, points] as const,
  );

/**
 * Two points on each wing of an open arrowhead at `tip` whose last segment runs along x in
 * `direction` (+1 rightward, -1 leftward): 7px back and 7px aside, clear of the 4.5px handle.
 */
const wingProbes = (tip: { x: number; y: number }, direction: 1 | -1) => [
  { x: tip.x - 7 * direction, y: tip.y - 7 },
  { x: tip.x - 7 * direction, y: tip.y + 7 },
];

test('a path finishes on a click at its last point and adds no point for it', async ({ page }) => {
  const canvas = page.locator('canvas.chart-canvas').first();
  const box = (await canvas.boundingBox())!;
  const points = [
    { x: box.x + box.width * 0.2, y: box.y + box.height * 0.6 },
    { x: box.x + box.width * 0.35, y: box.y + box.height * 0.3 },
    { x: box.x + box.width * 0.5, y: box.y + box.height * 0.55 },
  ];

  await openPathTool(page);
  await clickPoints(page, points);
  await expect(canvas).toHaveAttribute('data-drawings-count', '0');
  // A slow second click on the third point finishes the path with the three points placed.
  await page.mouse.click(points[2]!.x, points[2]!.y);
  await expect(canvas).toHaveAttribute('data-drawings-count', '1');
  await expect(canvas).toHaveAttribute('data-active-drawing-tool', '');
  await expect(canvas).toHaveAttribute('data-selected-drawing', /^path\|/);

  await expect.poll(async () => (await readPaths(page))[0]?.anchors.length).toBe(3);
  const [saved] = await readPaths(page);
  expectDistinctAnchors(saved!.anchors);
  expect(saved!.rightEnd, "TradingView's path ends in an arrow").toBe('arrow');
  expect(saved!.leftEnd).toBe('none');
});

test('a double-click adds its point once and finishes the path', async ({ page }) => {
  const canvas = page.locator('canvas.chart-canvas').first();
  const box = (await canvas.boundingBox())!;
  const third = { x: box.x + box.width * 0.55, y: box.y + box.height * 0.4 };

  await openPathTool(page);
  await clickPoints(page, [
    { x: box.x + box.width * 0.2, y: box.y + box.height * 0.6 },
    { x: box.x + box.width * 0.35, y: box.y + box.height * 0.3 },
  ]);
  await page.mouse.move(third.x, third.y, { steps: 6 });
  await page.mouse.dblclick(third.x, third.y);
  await expect(canvas).toHaveAttribute('data-drawings-count', '1');

  await expect.poll(async () => (await readPaths(page))[0]?.anchors.length).toBe(3);
  expectDistinctAnchors((await readPaths(page))[0]!.anchors);
});

test('a path with one point ignores a click on that point, and Escape keeps what is placed', async ({ page }) => {
  const canvas = page.locator('canvas.chart-canvas').first();
  const box = (await canvas.boundingBox())!;
  const first = { x: box.x + box.width * 0.25, y: box.y + box.height * 0.5 };
  const second = { x: box.x + box.width * 0.45, y: box.y + box.height * 0.35 };

  await openPathTool(page);
  await clickPoints(page, [first]);
  await page.mouse.click(first.x, first.y);
  await page.waitForTimeout(200);
  await expect(canvas).toHaveAttribute('data-drawings-count', '0');
  await expect(canvas).toHaveAttribute('data-active-drawing-tool', 'path');

  await clickPoints(page, [second]);
  await page.keyboard.press('Escape');
  await expect(canvas).toHaveAttribute('data-drawings-count', '1');
  await expect.poll(async () => (await readPaths(page))[0]?.anchors.length).toBe(2);
  expectDistinctAnchors((await readPaths(page))[0]!.anchors);
});

test('with the magnet on a path finish stores no duplicate point', async ({ page }) => {
  await page.evaluate(() => window.localStorage.setItem('procharting.drawingMagnetMode', 'strong'));
  await page.reload();
  const canvas = page.locator('canvas.chart-canvas').first();
  await expect(canvas).toHaveAttribute('data-drawings-count', '0');
  const box = (await canvas.boundingBox())!;
  const first = { x: box.x + box.width * 0.2, y: box.y + box.height * 0.6 };
  const second = { x: box.x + box.width * 0.35, y: box.y + box.height * 0.3 };
  const third = { x: box.x + box.width * 0.55, y: box.y + box.height * 0.45 };

  // A double-click: its first click snaps and adds the point, its second finishes.
  await openPathTool(page);
  await clickPoints(page, [first, second]);
  await page.mouse.move(third.x, third.y, { steps: 6 });
  await page.mouse.dblclick(third.x, third.y);
  await expect(canvas).toHaveAttribute('data-drawings-count', '1');
  await expect.poll(async () => (await readPaths(page))[0]?.anchors.length).toBe(3);
  expectDistinctAnchors((await readPaths(page))[0]!.anchors);

  // A slow click at the same pointer position snaps to the same price: it finishes too,
  // even when the snapped point sits away from the pointer.
  await openPathTool(page);
  await clickPoints(page, [
    { x: box.x + box.width * 0.62, y: box.y + box.height * 0.7 },
    { x: box.x + box.width * 0.75, y: box.y + box.height * 0.25 },
  ]);
  await page.mouse.click(box.x + box.width * 0.75, box.y + box.height * 0.25);
  await expect(canvas).toHaveAttribute('data-drawings-count', '2');
  await expect.poll(async () => (await readPaths(page))[1]?.anchors.length).toBe(2);
  expectDistinctAnchors((await readPaths(page))[1]!.anchors);
});

test("a path's toolbar and settings are TradingView's, and its ends can be toggled", async ({ page }) => {
  const pageErrors: string[] = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));
  const canvas = page.locator('canvas.chart-canvas').first();
  const box = (await canvas.boundingBox())!;
  // Horizontal end segments make the arrowhead wings easy to find.
  const y = box.y + box.height * 0.18;
  const first = { x: box.x + box.width * 0.3, y };
  const middle = { x: box.x + box.width * 0.45, y };
  const last = { x: box.x + box.width * 0.6, y };

  await openPathTool(page);
  await clickPoints(page, [first, middle, last]);
  await page.mouse.click(last.x, last.y);
  await expect(canvas).toHaveAttribute('data-selected-drawing', /^path\|/);
  // The pointer would otherwise hold the hover handle over the end being measured.
  await page.mouse.move(box.x + box.width * 0.5, box.y + box.height * 0.9);

  expect(Math.min(...(await countBlueInk(canvas, box, wingProbes(last, 1)))), 'the right arrowhead is painted').toBeGreaterThan(0);
  expect(Math.max(...(await countBlueInk(canvas, box, wingProbes(first, -1)))), 'no left arrowhead').toBe(0);

  await expect(page.getByRole('button', { name: 'Drawing text settings' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: /^Add alert on / })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Drawing line color' })).toBeVisible();

  await page.getByRole('button', { name: 'Drawing settings' }).click();
  const tabs = page.getByRole('tablist', { name: 'Drawing settings tabs' }).getByRole('tab');
  await expect(tabs).toHaveText(['Style', 'Visibility']);
  await expect(tabs.first()).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByText('Price labels', { exact: true })).toHaveCount(0);
  await expect(page.getByText('Stats', { exact: true })).toHaveCount(0);

  await page.getByRole('button', { name: 'Toggle right arrow end' }).click();
  await expect.poll(async () => (await readPaths(page))[0]?.rightEnd).toBe('none');
  await expect.poll(async () => Math.max(...(await countBlueInk(canvas, box, wingProbes(last, 1))))).toBe(0);

  await page.getByRole('button', { name: 'Toggle left arrow end' }).click();
  await expect.poll(async () => (await readPaths(page))[0]?.leftEnd).toBe('arrow');
  await expect
    .poll(async () => Math.min(...(await countBlueInk(canvas, box, wingProbes(first, -1)))))
    .toBeGreaterThan(0);

  expect(pageErrors).toEqual([]);
});

test('while placing, a cursor on the last point shows the arrow there along the segment before it', async ({ page }) => {
  const canvas = page.locator('canvas.chart-canvas').first();
  const box = (await canvas.boundingBox())!;
  const y = box.y + box.height * 0.2;
  const first = { x: box.x + box.width * 0.3, y };
  const second = { x: box.x + box.width * 0.5, y };

  await openPathTool(page);
  await clickPoints(page, [first]);
  // One point placed and the cursor on it: no segment, so no arrow.
  expect(Math.max(...(await countBlueInk(canvas, box, wingProbes(first, 1)))), 'no arrow at one point').toBe(0);
  await clickPoints(page, [second]);
  // The cursor rests on the point just placed: the arrow points along first -> second.
  await expect
    .poll(async () => Math.min(...(await countBlueInk(canvas, box, wingProbes(second, 1)))))
    .toBeGreaterThan(0);
  await expect(canvas).toHaveAttribute('data-drawings-count', '0');
});

test("applying a saved style to a path keeps the path's arrow", async ({ page }) => {
  const canvas = page.locator('canvas.chart-canvas').first();
  const box = (await canvas.boundingBox())!;
  const points = [
    { x: box.x + box.width * 0.3, y: box.y + box.height * 0.5 },
    { x: box.x + box.width * 0.45, y: box.y + box.height * 0.3 },
  ];

  await openPathTool(page);
  await clickPoints(page, points);
  await page.mouse.click(points[1]!.x, points[1]!.y);
  await expect(canvas).toHaveAttribute('data-selected-drawing', /^path\|/);
  await expect.poll(async () => (await readPaths(page))[0]?.rightEnd).toBe('arrow');

  // No style was ever saved, so the preset is the default one, whose right end is 'none'.
  await page.getByRole('button', { name: 'Drawing settings' }).click();
  await page.getByLabel('Drawing template action').selectOption('apply');
  await page.getByRole('button', { name: 'Ok' }).click();
  await page.waitForTimeout(300);
  expect((await readPaths(page))[0]!.rightEnd).toBe('arrow');
  expect((await readPaths(page))[0]!.leftEnd).toBe('none');
});

test('paths saved before the change keep their arrow and the controls they use', async ({ page }) => {
  const canvas = page.locator('canvas.chart-canvas').first();
  const box = (await canvas.boundingBox())!;
  const map = await readPlotMapping(canvas);
  const toAnchor = (point: { x: number; y: number }) => ({
    logicalIndex: map.logicalIndex(point.x),
    price: map.price(point.y),
  });
  // Three legacy paths in separate bands; each ends with a horizontal segment.
  const rows = [0.15, 0.4, 0.65].map((fraction) => box.y + box.height * fraction);
  const plainTip = { x: box.x + box.width * 0.55, y: rows[0]! };
  const doubledTip = { x: box.x + box.width * 0.55, y: rows[1]! };
  const legacy = (id: string, row: number, extra: Record<string, unknown>, doubled = false) => {
    const tip = { x: box.x + box.width * 0.55, y: row };
    const anchors = [
      toAnchor({ x: box.x + box.width * 0.25, y: row + 40 }),
      toAnchor({ x: box.x + box.width * 0.4, y: row }),
      toAnchor(tip),
    ];
    return {
      id,
      kind: 'path',
      paneIndex: 0,
      symbol: 'BTCUSDT',
      anchors: doubled ? [...anchors, toAnchor(tip)] : anchors,
      leftEnd: 'none',
      rightEnd: 'none',
      // Saved well before the ends became settings.
      createdAt: Date.UTC(2026, 9, 1),
      updatedAt: Date.UTC(2026, 9, 1),
      ...extra,
    };
  };
  await page.evaluate(
    (drawings) => window.localStorage.setItem('procharting.drawings', JSON.stringify(drawings)),
    [
      legacy('legacy-plain', rows[0]!, {}),
      // The old double-click stored the last point twice.
      legacy('legacy-doubled', rows[1]!, {}, true),
      legacy('legacy-text-alert', rows[2]!, { showText: true, text: 'Target', alertEnabled: true }),
    ],
  );
  await page.reload();
  await expect(canvas).toHaveAttribute('data-drawings-count', '3');

  expect(Math.min(...(await countBlueInk(canvas, box, wingProbes(plainTip, 1)))), 'legacy path arrow').toBeGreaterThan(0);
  expect(Math.min(...(await countBlueInk(canvas, box, wingProbes(doubledTip, 1)))), 'doubled last point arrow').toBeGreaterThan(0);

  // Select the text-and-alert path on its last segment: it keeps its Text button. The old alert
  // flag never created an alert, and a path is not a line an alert can follow, so no alarm.
  await page.mouse.click(box.x + box.width * 0.47, rows[2]!);
  await expect(canvas).toHaveAttribute('data-selected-drawing', /^path\|/);
  await expect(page.getByRole('button', { name: 'Drawing text settings' })).toBeVisible();
  await expect(page.getByRole('button', { name: /^Add alert on / })).toHaveCount(0);
  await page.getByRole('button', { name: 'Drawing settings' }).click();
  await expect(page.getByRole('tablist', { name: 'Drawing settings tabs' }).getByRole('tab')).toHaveText([
    'Style',
    'Text',
    'Visibility',
  ]);
});

test.describe('path on a touch screen', () => {
  test.use({ hasTouch: true });

  test('a tap whose finger wobbles places one point, and a tap on the last point finishes', async ({ page }) => {
    const canvas = page.locator('canvas.chart-canvas').first();
    const box = (await canvas.boundingBox())!;
    const points = [
      { x: box.x + box.width * 0.3, y: box.y + box.height * 0.6 },
      { x: box.x + box.width * 0.45, y: box.y + box.height * 0.3 },
      { x: box.x + box.width * 0.6, y: box.y + box.height * 0.5 },
    ];
    const client = await page.context().newCDPSession(page);
    // A tap whose finger lifts 6px from where it landed: past the 5px touch-move threshold,
    // inside the 8px radius that finishes a path. Chromium holds back touchmove inside its
    // ~15px slop (iOS Safari does not), so the finger leaves the slop and comes back.
    const wobblyTap = async (point: { x: number; y: number }) => {
      await client.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: point.x, y: point.y }] });
      await client.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: point.x + 20, y: point.y }] });
      await client.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: point.x + 6, y: point.y }] });
      await client.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      // Past the double-tap window, so each tap is a tap of its own.
      await page.waitForTimeout(450);
    };

    await openPathTool(page);
    for (const point of points) await wobblyTap(point);
    await expect(canvas).toHaveAttribute('data-drawings-count', '0');
    await expect(canvas).toHaveAttribute('data-active-drawing-tool', 'path');

    await page.touchscreen.tap(points[2]!.x, points[2]!.y);
    await expect(canvas).toHaveAttribute('data-drawings-count', '1');
    await expect.poll(async () => (await readPaths(page))[0]?.anchors.length).toBe(3);
    expectDistinctAnchors((await readPaths(page))[0]!.anchors);
  });
});

type Rgb = [number, number, number];
type Point = { x: number; y: number };

/** The canvas pixels under viewport points, in the canvas's own backing-store resolution. */
const readCanvasPixels = (canvas: Locator, points: Point[]) =>
  canvas.evaluate((element, viewportPoints) => {
    const target = element as HTMLCanvasElement;
    const rect = target.getBoundingClientRect();
    const context = target.getContext('2d')!;
    return viewportPoints.map(({ x, y }) => {
      const [red, green, blue] = context.getImageData(
        Math.floor((x - rect.left) * (target.width / rect.width)),
        Math.floor((y - rect.top) * (target.height / rect.height)),
        1,
        1,
      ).data;
      return [red!, green!, blue!] as Rgb;
    });
  }, points);

const colourDistance = (left: Rgb, right: Rgb) =>
  Math.abs(left[0] - right[0]) + Math.abs(left[1] - right[1]) + Math.abs(left[2] - right[2]);

/** The handle's fill is the chart ground: `#150f23` dark, white light. */
const HANDLE_FILL: Record<string, Rgb> = { dark: [0x15, 0x0f, 0x23], light: [0xff, 0xff, 0xff] };

/** Waits two frames: the render loop repaints on the frame after the change that dirtied it. */
const settleFrames = (page: Page) =>
  page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));

/** The centre pixel of the anchor: the handle's fill when handles show, the line's ink when not. */
const readAnchorCentre = async (page: Page, canvas: Locator, anchor: Point) => {
  await settleFrames(page);
  return (await readCanvasPixels(canvas, [anchor]))[0]!;
};

/**
 * Places a trend line by two clicks on `canvas`, then deselects it with a click on an empty
 * spot of the same canvas. The line runs diagonally so the crosshair row and column at its
 * midpoint miss both anchors.
 */
const placeDeselectedTrendLine = async (page: Page, canvas: Locator, from: Point, to: Point, empty: Point) => {
  await openLineTool(page, 'Trendline');
  await page.mouse.click(from.x, from.y);
  await page.mouse.move(to.x, to.y, { steps: 6 });
  await page.mouse.click(to.x, to.y);
  await expect(canvas).toHaveAttribute('data-drawings-count', '1');
  await page.mouse.click(empty.x, empty.y);
  await expect(page.locator('canvas.chart-canvas').first()).toHaveAttribute('data-selected-drawing', '');
};

/**
 * Hover: TradingView shows a drawing's handles while the pointer is on it, without selecting it
 * and without changing the line.
 */
const expectHandlesOnHover = async (page: Page, canvas: Locator, from: Point, to: Point, away: Point) => {
  const priceCanvas = page.locator('canvas.chart-canvas').first();
  const theme = (await page.locator('.chart-terminal').getAttribute('data-theme')) ?? 'light';
  const middle = { x: (from.x + to.x) / 2, y: (from.y + to.y) / 2 };

  await page.mouse.move(away.x, away.y);
  const idle = await readAnchorCentre(page, canvas, from);
  // The line's ink runs through the anchor: nothing like the handle's fill.
  expect(colourDistance(idle, HANDLE_FILL[theme]!)).toBeGreaterThan(100);

  await page.mouse.move(middle.x, middle.y, { steps: 4 });
  await expect(canvas).toHaveAttribute('data-drawing-hover-target', 'body');
  await expect.poll(async () => colourDistance(await readAnchorCentre(page, canvas, from), HANDLE_FILL[theme]!)).toBeLessThan(30);
  expect(colourDistance(await readAnchorCentre(page, canvas, to), HANDLE_FILL[theme]!)).toBeLessThan(30);
  await expect(priceCanvas).toHaveAttribute('data-selected-drawing', '');

  await page.mouse.move(away.x, away.y, { steps: 4 });
  await expect.poll(async () => colourDistance(await readAnchorCentre(page, canvas, from), idle)).toBeLessThan(12);
};

test('a drawing under the pointer shows its handles without being selected', async ({ page }) => {
  const canvas = page.locator('canvas.chart-canvas').first();
  const box = (await canvas.boundingBox())!;
  const from = { x: box.x + box.width * 0.3, y: box.y + box.height * 0.62 };
  const to = { x: box.x + box.width * 0.5, y: box.y + box.height * 0.38 };
  const away = { x: box.x + box.width * 0.75, y: box.y + box.height * 0.85 };
  const middle = { x: (from.x + to.x) / 2, y: (from.y + to.y) / 2 };
  await placeDeselectedTrendLine(page, canvas, from, to, away);
  const theme = (await page.locator('.chart-terminal').getAttribute('data-theme')) ?? 'light';
  const showsHandle = async () => colourDistance(await readAnchorCentre(page, canvas, from), HANDLE_FILL[theme]!) < 30;

  await expectHandlesOnHover(page, canvas, from, to, away);

  // An armed tool shows no hover handles: the click would place a point, not grab the line.
  await openLineTool(page, 'Trendline');
  await expect(canvas).toHaveAttribute('data-active-drawing-tool', 'trend-line');
  await page.mouse.move(middle.x, middle.y, { steps: 4 });
  expect(await showsHandle()).toBe(false);
  await page.keyboard.press('Escape');
  await expect(canvas).toHaveAttribute('data-active-drawing-tool', '');

  // A locked drawing cannot be grabbed, so it shows none either.
  await page.mouse.click(middle.x, middle.y);
  await expect(canvas).toHaveAttribute('data-selected-drawing', /^trend-line\|unlocked/);
  await page.getByRole('button', { name: 'Lock drawing' }).click();
  await expect(canvas).toHaveAttribute('data-selected-drawing', /^trend-line\|locked/);
  await page.mouse.click(away.x, away.y);
  await expect(canvas).toHaveAttribute('data-selected-drawing', '');
  await page.mouse.move(middle.x, middle.y, { steps: 4 });
  await expect(canvas).toHaveAttribute('data-drawing-hover-target', 'none');
  expect(await showsHandle()).toBe(false);
});

test('a drawing on an indicator pane shows its handles on hover too', async ({ page }) => {
  await waitForStoredAccountLayout(page);
  await page.evaluate((storageKey) => {
    const stored = JSON.parse(window.localStorage.getItem(storageKey) ?? '{"layouts":[],"activeId":null}');
    const layout = stored.layouts[0];
    layout.indicators = [
      { id: 'rsi-hover', definitionId: 'rsi', visible: true, settings: { period: 14, source: 'close', color: '#7e57c2' } },
    ];
    layout.updatedAt = Date.now();
    window.localStorage.setItem(storageKey, JSON.stringify(stored));
  }, TEST_ACCOUNT_LAYOUT_STORAGE_KEY);
  await page.reload();
  const rsiCanvas = page.locator('.chart-indicator-pane-row canvas.chart-indicator-canvas').first();
  await expect(rsiCanvas).toBeVisible();
  const box = (await rsiCanvas.boundingBox())!;
  // Left of the pane's centred zoom and scroll bar, which takes the pointer over the middle.
  const from = { x: box.x + box.width * 0.1, y: box.y + box.height * 0.62 };
  const to = { x: box.x + box.width * 0.33, y: box.y + box.height * 0.3 };
  const away = { x: box.x + box.width * 0.85, y: box.y + box.height * 0.6 };
  await placeDeselectedTrendLine(page, rsiCanvas, from, to, away);

  await expectHandlesOnHover(page, rsiCanvas, from, to, away);
});

test("every line end's arrowhead is TradingView's open V at 1, 2 and 4px, in both themes", async ({ page }) => {
  const canvas = page.locator('canvas.chart-canvas').first();
  const widths = [1, 2, 4];
  // Ink must change the pixel; air must leave it as the drawing-free frame had it.
  const results: Array<{ theme: string; width: number; kind: string; ink: number[]; air: number[] }> = [];

  for (const theme of ['light', 'dark'] as const) {
    await setChartThemeThroughLayout(page, theme);
    await expect(canvas).toHaveAttribute('data-drawings-count', '0');
    const mapping = await readPlotMapping(canvas);
    const box = (await canvas.boundingBox())!;
    // Tips on pixel centres, so every wing sample lands on one.
    const at = (fractionX: number, fractionY: number) => ({
      x: Math.round(box.x + box.width * fractionX) + 0.5,
      y: Math.round(box.y + box.height * fractionY) + 0.5,
    });
    const rows = widths.map((width, index) => {
      const y = 0.25 + index * 0.22;
      return {
        width,
        trend: [at(0.12, y), at(0.36, y)] as const,
        arrow: [at(0.46, y), at(0.7, y)] as const,
      };
    });
    const toAnchor = (point: Point) => ({ logicalIndex: mapping.logicalIndex(point.x), price: mapping.price(point.y) });
    const seed = rows.flatMap((row) =>
      (['trend', 'arrow'] as const).map((key) => ({
        // Ids differ per theme: clearing storage after the first pass journals its ids as deleted.
        id: `arrow-ends-${theme}-${key}-${row.width}`,
        kind: key === 'trend' ? 'trend-line' : 'arrow',
        paneIndex: 0,
        symbol: 'BTCUSDT',
        anchors: row[key].map(toAnchor),
        lineWidth: row.width,
        leftEnd: 'arrow',
        rightEnd: 'arrow',
        createdAt: 1_700_000_000_000,
        updatedAt: 1_700_000_000_000,
      })),
    );

    // Each tip, with the direction its arrow points: wing samples 4w back and 4w aside (on the
    // wing), 6w back and 6w aside (past the wing's end), and 4w back 2w aside (inside the V, where
    // a filled head would be).
    const samples = rows.flatMap((row) =>
      (['trend', 'arrow'] as const).flatMap((key) =>
        [
          { tip: row[key][1], direction: 1 },
          { tip: row[key][0], direction: -1 },
        ].map(({ tip, direction }) => {
          const w = row.width;
          const back = (distance: number) => tip.x - direction * distance * w;
          return {
            width: w,
            kind: key,
            ink: [
              { x: back(4), y: tip.y - 4 * w },
              { x: back(4), y: tip.y + 4 * w },
            ],
            air: [
              { x: back(4), y: tip.y - 2 * w },
              { x: back(4), y: tip.y + 2 * w },
              { x: back(6), y: tip.y - 6 * w },
              { x: back(6), y: tip.y + 6 * w },
            ],
          };
        }),
      ),
    );

    await page.mouse.move(2, 2);
    await settleFrames(page);
    const groundInk = await readCanvasPixels(canvas, samples.flatMap((sample) => sample.ink));
    const groundAir = await readCanvasPixels(canvas, samples.flatMap((sample) => sample.air));

    await page.evaluate((drawings) => window.localStorage.setItem('procharting.drawings', JSON.stringify(drawings)), seed);
    await page.reload();
    await expect(canvas).toHaveAttribute('data-drawings-count', String(seed.length));
    await page.mouse.move(2, 2);
    await settleFrames(page);
    const inkPixels = await readCanvasPixels(canvas, samples.flatMap((sample) => sample.ink));
    const airPixels = await readCanvasPixels(canvas, samples.flatMap((sample) => sample.air));

    samples.forEach((sample, index) => {
      results.push({
        theme,
        width: sample.width,
        kind: sample.kind,
        ink: [0, 1].map((offset) => colourDistance(inkPixels[index * 2 + offset]!, groundInk[index * 2 + offset]!)),
        air: [0, 1, 2, 3].map((offset) => colourDistance(airPixels[index * 4 + offset]!, groundAir[index * 4 + offset]!)),
      });
    });
    await page.evaluate(() => window.localStorage.setItem('procharting.drawings', '[]'));
  }

  expect(new Set(results.map((result) => result.theme))).toEqual(new Set(['light', 'dark']));
  for (const result of results) {
    for (const ink of result.ink) expect(ink, JSON.stringify(result)).toBeGreaterThan(90);
    for (const air of result.air) expect(air, JSON.stringify(result)).toBeLessThan(24);
  }
});
