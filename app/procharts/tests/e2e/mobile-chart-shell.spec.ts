import { expect, test, type Page } from '@playwright/test';
import { signInAsTestUser } from './support/session';

/**
 * The phone form of the chart page (design/DESIGN.md § Responsive Behavior).
 *
 * Every assertion here pins a number the shell was built to hit: the document
 * never scrolls, the command bar is one 38px row, the rail is 44px, the widget
 * bar is gone, and the canvas takes literally everything else. They are cheap
 * checks that catch the expensive regression — chrome that grows a second row
 * or a third column silently steals the chart's only screen.
 */

const VIEWPORT = { width: 393, height: 852 };

test.use({ viewport: VIEWPORT, hasTouch: true, isMobile: true });

const installMocks = async (page: Page) => {
  await page.addInitScript(() => {
    class MockWebSocket {
      readyState = 1;
      onclose: ((event: Event) => void) | null = null;
      onerror: ((event: Event) => void) | null = null;
      onmessage: ((event: MessageEvent) => void) | null = null;
      onopen: ((event: Event) => void) | null = null;
      constructor(readonly url: string) {}
      addEventListener() {}
      removeEventListener() {}
      close() {}
      send() {}
    }
    Object.assign(window, { WebSocket: MockWebSocket });
  });

  await page.route((url) => url.pathname === '/api/binance', async (route) => {
    const start = Date.UTC(2026, 0, 1, 0, 0, 0);
    const klines = Array.from({ length: 240 }, (_unused, index) => {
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
    await route.fulfill({ body: JSON.stringify(klines), contentType: 'application/json', status: 200 });
  });

  await page.route('**/api/**', async (route) => {
    if (new URL(route.request().url()).pathname === '/api/binance') return route.fallback();
    await route.fulfill({ body: '[]', contentType: 'application/json', status: 200 });
  });
};

const openChart = async (page: Page) => {
  await installMocks(page);
  await page.goto('/');
  await expect(page.locator('canvas').first()).toBeVisible();
};

/** The bar's height is the chart's rent: whatever it takes, the canvas loses. */
const boxOf = async (page: Page, selector: string) => {
  const box = await page.locator(selector).first().boundingBox();
  expect(box, `${selector} has no box`).not.toBeNull();
  return box!;
};

test('the shell is exactly the viewport and never scrolls', async ({ page }) => {
  await openChart(page);

  const metrics = await page.evaluate(() => ({
    scrollHeight: document.documentElement.scrollHeight,
    scrollWidth: document.documentElement.scrollWidth,
    innerHeight: window.innerHeight,
    innerWidth: window.innerWidth,
    terminalHeight: document.querySelector('.chart-terminal')!.getBoundingClientRect().height,
  }));

  expect(metrics.scrollHeight).toBeLessThanOrEqual(metrics.innerHeight + 1);
  expect(metrics.scrollWidth).toBeLessThanOrEqual(metrics.innerWidth + 1);
  expect(Math.abs(metrics.terminalHeight - metrics.innerHeight)).toBeLessThanOrEqual(1);
});

test('the command bar is one 38px row that fits without scrolling', async ({ page }) => {
  await openChart(page);

  const bar = await boxOf(page, '.chart-topbar');
  expect(bar.height).toBeLessThanOrEqual(40);

  // scrollWidth > clientWidth means the row overflowed — i.e. a control fell off
  // the edge, which is how a wrapped/clipped bar shows up before anyone sees it.
  const row = await page.evaluate(() => {
    const node = document.querySelector('.top-command-bar')!;
    return { scrollWidth: node.scrollWidth, clientWidth: node.clientWidth };
  });
  expect(row.scrollWidth).toBeLessThanOrEqual(row.clientWidth);
});

test('the drawing rail is 44px and every tool is reachable', async ({ page }) => {
  await openChart(page);

  const rail = await boxOf(page, '.drawing-tool-rail');
  expect(rail.width).toBe(44);
  expect(rail.x).toBe(0);

  const reach = await page.evaluate(() => {
    const node = document.querySelector<HTMLElement>('.drawing-tool-rail')!;
    node.scrollTop = node.scrollHeight;
    const buttons = node.querySelectorAll('button');
    const last = buttons[buttons.length - 1]!.getBoundingClientRect();
    const railBox = node.getBoundingClientRect();
    return { scrollable: node.scrollHeight > node.clientHeight, lastVisible: last.bottom <= railBox.bottom + 1 };
  });
  expect(reach.lastVisible).toBe(true);
});

test('the right widget bar is not rendered on a phone', async ({ page }) => {
  await openChart(page);

  await expect(page.locator('.wb-container')).toBeHidden();

  const columns = await page.evaluate(
    () => getComputedStyle(document.querySelector('.chart-stage')!).gridTemplateColumns
  );
  expect(columns.split(' ')).toHaveLength(2);
});

test('the canvas takes every pixel the chrome does not', async ({ page }) => {
  await openChart(page);

  const bar = await boxOf(page, '.chart-topbar');
  const canvas = await boxOf(page, '.chart-canvas');

  expect(Math.abs(canvas.width - (VIEWPORT.width - 44))).toBeLessThanOrEqual(2);
  expect(Math.abs(canvas.height - (VIEWPORT.height - bar.height))).toBeLessThanOrEqual(2);
  expect(Math.abs(canvas.y - bar.height)).toBeLessThanOrEqual(1);
});

test('signed out, both auth buttons stay on screen and tappable', async ({ page }) => {
  await openChart(page);

  for (const name of ['Log in', 'Sign up']) {
    const button = page.getByRole('button', { name, exact: true });
    await expect(button).toBeVisible();
    const box = (await button.boundingBox())!;
    expect(box.height).toBeGreaterThanOrEqual(30);
    expect(box.x + box.width).toBeLessThanOrEqual(VIEWPORT.width);
  }
});

test('signed in, the account button survives the compact header', async ({ page }) => {
  await installMocks(page);
  await signInAsTestUser(page);
  await page.goto('/');
  await expect(page.locator('canvas').first()).toBeVisible();

  const account = page.locator('.tv-account-button');
  await expect(account).toBeVisible();
  const box = (await account.boundingBox())!;
  expect(box.x + box.width).toBeLessThanOrEqual(VIEWPORT.width);
});

test('an open header menu stays inside the viewport', async ({ page }) => {
  await openChart(page);

  await page.locator('.timeframe-dropdown .toolbar-trigger').click();
  const menu = page.locator('.timeframe-dropdown .toolbar-menu');
  await expect(menu).toBeVisible();

  const bar = await boxOf(page, '.chart-topbar');
  const box = (await menu.boundingBox())!;
  expect(box.y).toBeGreaterThanOrEqual(bar.height);
  expect(box.y + box.height).toBeLessThanOrEqual(VIEWPORT.height);
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(VIEWPORT.width);
});

test('a touch drag still pans the chart', async ({ page }) => {
  await openChart(page);

  const canvas = page.locator('.chart-canvas').first();
  const box = (await canvas.boundingBox())!;
  const midY = box.y + box.height / 2;

  const before = await canvas.evaluate((node: HTMLCanvasElement) => node.dataset.viewStart);
  await page.touchscreen.tap(box.x + box.width / 2, midY);
  await page.locator('.chart-canvas').first().dispatchEvent('touchstart', {
    touches: [{ clientX: box.x + box.width * 0.7, clientY: midY, identifier: 0 }],
    changedTouches: [{ clientX: box.x + box.width * 0.7, clientY: midY, identifier: 0 }],
  });
  await page.locator('.chart-canvas').first().dispatchEvent('touchmove', {
    touches: [{ clientX: box.x + box.width * 0.3, clientY: midY, identifier: 0 }],
    changedTouches: [{ clientX: box.x + box.width * 0.3, clientY: midY, identifier: 0 }],
  });
  await page.locator('.chart-canvas').first().dispatchEvent('touchend', {
    touches: [],
    changedTouches: [{ clientX: box.x + box.width * 0.3, clientY: midY, identifier: 0 }],
  });

  await expect
    .poll(async () => canvas.evaluate((node: HTMLCanvasElement) => node.dataset.viewStart))
    .not.toBe(before);
});
