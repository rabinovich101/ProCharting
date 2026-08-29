import { expect, test, type CDPSession, type Locator, type Page } from '@playwright/test';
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

interface TestTouchPoint {
  clientX: number;
  clientY: number;
  identifier: number;
}

const dispatchTouch = async (
  canvas: Locator,
  type: 'touchstart' | 'touchmove' | 'touchend' | 'touchcancel',
  touches: TestTouchPoint[],
  changedTouches: TestTouchPoint[] = touches,
) => {
  await canvas.dispatchEvent(type, { touches, changedTouches });
};

const dispatchTrustedTouch = async (
  session: CDPSession,
  type: 'touchStart' | 'touchMove' | 'touchEnd' | 'touchCancel',
  touches: TestTouchPoint[],
) => {
  await session.send('Input.dispatchTouchEvent', {
    type,
    touchPoints: touches.map(({ clientX: x, clientY: y, identifier: id }) => ({ id, x, y })),
  });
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

test('a two-finger pinch still zooms around its midpoint', async ({ page }) => {
  await openChart(page);

  const canvas = page.locator('.chart-canvas').first();
  const box = (await canvas.boundingBox())!;
  const y = box.y + box.height * 0.55;
  const startTouches = [
    { clientX: box.x + box.width * 0.35, clientY: y, identifier: 0 },
    { clientX: box.x + box.width * 0.65, clientY: y, identifier: 1 },
  ];
  const movedTouches = [
    { clientX: box.x + box.width * 0.2, clientY: y, identifier: 0 },
    { clientX: box.x + box.width * 0.8, clientY: y, identifier: 1 },
  ];
  const visibleBars = async () => {
    const start = Number(await canvas.getAttribute('data-view-start'));
    const end = Number(await canvas.getAttribute('data-view-end'));
    return end - start;
  };
  const before = await visibleBars();

  await dispatchTouch(canvas, 'touchstart', startTouches);
  await expect(canvas).toHaveAttribute('data-touch-gesture', 'pinch');
  await dispatchTouch(canvas, 'touchmove', movedTouches);
  await expect.poll(visibleBars).toBeLessThan(before);
  await dispatchTouch(canvas, 'touchend', [], movedTouches);
});

test('a long press pins and scrubs the crosshair without panning', async ({ page }) => {
  await openChart(page);

  const browserSession = await page.context().newCDPSession(page);
  const canvas = page.locator('.chart-canvas').first();
  const legend = page.locator('.instrument-legend-overlay').first();
  const box = (await canvas.boundingBox())!;
  const start = {
    clientX: box.x + box.width * 0.24,
    clientY: box.y + box.height * 0.55,
    identifier: 0,
  };
  const scrub = {
    clientX: box.x + box.width * 0.5,
    clientY: start.clientY,
    identifier: 0,
  };
  const holdJitter = {
    ...start,
    clientX: start.clientX + 2,
    clientY: start.clientY + 1,
  };
  const viewStart = await canvas.getAttribute('data-view-start');
  const latestLegend = await legend.innerText();

  await dispatchTrustedTouch(browserSession, 'touchStart', [start]);
  await dispatchTrustedTouch(browserSession, 'touchMove', [holdJitter]);
  await expect(canvas).toHaveAttribute('data-touch-gesture', 'crosshair', { timeout: 1_000 });
  await expect.poll(() => legend.innerText()).not.toBe(latestLegend);
  const heldLegend = await legend.innerText();
  const heldCrosshairIndex = await canvas.getAttribute('data-crosshair-index');
  const heldLegendVersion = await page.locator('.chart-stage').getAttribute('data-legend-version');

  await dispatchTrustedTouch(browserSession, 'touchMove', [scrub]);
  await expect.poll(() => canvas.getAttribute('data-crosshair-index')).not.toBe(heldCrosshairIndex);
  await expect
    .poll(() => page.locator('.chart-stage').getAttribute('data-legend-version'), {
      message: 'legend render should follow the tracked crosshair',
    })
    .not.toBe(heldLegendVersion);
  const scrubbedCrosshairIndex = await canvas.getAttribute('data-crosshair-index');
  await expect
    .poll(() => legend.innerText(), {
      message: `legend should follow crosshair index ${heldCrosshairIndex} -> ${scrubbedCrosshairIndex}`,
    })
    .not.toBe(heldLegend);
  expect(await canvas.getAttribute('data-view-start')).toBe(viewStart);

  await canvas.dispatchEvent('contextmenu', {
    button: 2,
    clientX: scrub.clientX,
    clientY: scrub.clientY,
  });
  await expect(page.locator('[data-chart-context-menu="true"]')).toHaveCount(0);

  await dispatchTrustedTouch(browserSession, 'touchEnd', []);
  await expect(canvas).toHaveAttribute('data-touch-gesture', 'crosshair');

  const pinnedLegend = await legend.innerText();
  const nextTouch = {
    clientX: box.x + box.width * 0.7,
    clientY: start.clientY,
    identifier: 1,
  };
  const nextScrub = {
    ...nextTouch,
    clientX: nextTouch.clientX + 35,
  };
  await dispatchTrustedTouch(browserSession, 'touchStart', [nextTouch]);
  await dispatchTrustedTouch(browserSession, 'touchMove', [nextScrub]);
  await expect.poll(() => legend.innerText()).not.toBe(pinnedLegend);
  await dispatchTrustedTouch(browserSession, 'touchEnd', []);
  expect(await canvas.getAttribute('data-view-start')).toBe(viewStart);
  await expect(canvas).toHaveAttribute('data-touch-gesture', 'crosshair');

  await dispatchTrustedTouch(browserSession, 'touchStart', [nextTouch]);
  await dispatchTrustedTouch(browserSession, 'touchEnd', []);
  await expect(canvas).toHaveAttribute('data-touch-gesture', 'none');
  await expect.poll(() => legend.innerText()).toBe(latestLegend);
  await page.mouse.move(nextTouch.clientX, nextTouch.clientY);
  await expect.poll(() => canvas.getAttribute('data-crosshair-index')).toBeNull();
  await browserSession.detach();
});

test('trusted finger taps still place drawing anchors', async ({ page }) => {
  await openChart(page);

  const canvas = page.locator('.chart-canvas').first();
  await page.getByRole('button', { name: 'Trendline drawing tool group' }).click();
  await page
    .getByRole('menu', { name: 'Trend line tools' })
    .getByRole('menuitemradio', { name: 'Trendline' })
    .click();
  await expect(canvas).toHaveAttribute('data-active-drawing-tool', 'trend-line');

  const box = (await canvas.boundingBox())!;
  const browserSession = await page.context().newCDPSession(page);
  for (const [identifier, xRatio, yRatio] of [
    [0, 0.3, 0.35],
    [1, 0.62, 0.6],
  ] as const) {
    const point = {
      clientX: box.x + box.width * xRatio,
      clientY: box.y + box.height * yRatio,
      identifier,
    };
    await dispatchTrustedTouch(browserSession, 'touchStart', [point]);
    await dispatchTrustedTouch(browserSession, 'touchEnd', []);
  }

  await expect(canvas).toHaveAttribute('data-drawings-count', '1');
  await browserSession.detach();
});

test('the chart owns a phone hold instead of native text selection', async ({ page }) => {
  await openChart(page);

  const interactionStyles = await page.locator('.chart-layout-cell').first().evaluate((node) => {
    const style = getComputedStyle(node);
    return {
      tapHighlight: style.getPropertyValue('-webkit-tap-highlight-color'),
      userSelect: style.userSelect,
      webkitUserSelect: style.getPropertyValue('-webkit-user-select'),
    };
  });

  expect(interactionStyles.userSelect).toBe('none');
  expect(interactionStyles.webkitUserSelect).toBe('none');
  expect(interactionStyles.tapHighlight).toBe('rgba(0, 0, 0, 0)');

  const editableStyles = await page.locator('.chart-layout-cell').first().evaluate((node) => {
    const input = document.createElement('input');
    input.type = 'text';
    node.append(input);
    const style = getComputedStyle(input);
    const result = {
      touchCallout: style.getPropertyValue('-webkit-touch-callout'),
      userSelect: style.userSelect,
      webkitUserSelect: style.getPropertyValue('-webkit-user-select'),
    };
    input.remove();
    return result;
  });

  expect(editableStyles.userSelect).toBe('text');
  expect(editableStyles.webkitUserSelect).toBe('text');
  expect(editableStyles.touchCallout).not.toBe('none');
});

test('disabling long-press values leaves the touch gesture as pan', async ({ page }) => {
  await page.addInitScript(() => {
    window.localStorage.setItem('procharting.valuesTooltipOnLongPress', 'false');
  });
  await openChart(page);

  const canvas = page.locator('.chart-canvas').first();
  const box = (await canvas.boundingBox())!;
  const start = {
    clientX: box.x + box.width * 0.7,
    clientY: box.y + box.height * 0.55,
    identifier: 0,
  };
  const end = {
    ...start,
    clientX: box.x + box.width * 0.3,
  };
  const viewStart = await canvas.getAttribute('data-view-start');

  await dispatchTouch(canvas, 'touchstart', [start]);
  await page.waitForTimeout(450);
  await expect(canvas).toHaveAttribute('data-touch-gesture', 'pan');
  await dispatchTouch(canvas, 'touchmove', [end]);
  await expect
    .poll(() => canvas.getAttribute('data-view-start'))
    .not.toBe(viewStart);
  await dispatchTouch(canvas, 'touchend', [], [end]);
});
