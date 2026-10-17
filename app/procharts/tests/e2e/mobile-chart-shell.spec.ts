import { expect, test, type CDPSession, type Locator, type Page } from '@playwright/test';
import { TEST_ACCOUNT_LAYOUT_STORAGE_KEY } from './support/chart-layout-storage';
import { signInAsTestUser } from './support/session';

/**
 * The phone form of the chart page (design/DESIGN.md § Responsive Behavior).
 *
 * Every assertion here pins a number the shell was built to hit: the document
 * never scrolls, the command bar is one 38px row that scrolls sideways rather
 * than hiding anything, the rail is closed until its tab is tapped, the widget
 * bar and the bottom navigation are gone, and the canvas takes literally
 * everything else. They are cheap checks that catch the expensive regression —
 * chrome that grows a second row or a second column silently steals the chart's
 * only screen.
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

/**
 * The rail is closed on every load at phone width, so anything that needs a tool
 * opens it first. Above 767px the tab is not rendered and this is a no-op.
 */
const openDrawingRail = async (page: Page) => {
  const tab = page.getByRole('button', { name: 'Show drawing tools' });
  if (!(await tab.isVisible())) return;
  await tab.click();
  await expect(page.locator('.chart-stage')).toHaveAttribute('data-mobile-rail', 'open');
  // It slides in over 160ms, so callers measure a resting rail, not a moving one.
  await expect
    .poll(async () => (await page.locator('.drawing-tool-rail').boundingBox())?.x)
    .toBe(0);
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

test('the command bar is one 38px row that scrolls instead of hiding commands', async ({
  page,
}) => {
  await openChart(page);

  const bar = await boxOf(page, '.chart-topbar');
  expect(bar.height).toBeLessThanOrEqual(40);

  // The row is allowed to overflow — that is the point — but only sideways. A
  // second row is what actually costs the chart height, so the bar's height is
  // the assertion, not the row's width.
  const row = await page.evaluate(() => {
    const node = document.querySelector<HTMLElement>('.top-command-bar')!;
    return {
      scrollWidth: node.scrollWidth,
      clientWidth: node.clientWidth,
      height: node.getBoundingClientRect().height,
      overflowX: getComputedStyle(node).overflowX,
    };
  });
  expect(row.overflowX).toBe('auto');
  expect(row.height).toBeLessThanOrEqual(38);

  // Nothing may be hidden behind an overflow button at this width.
  await expect(page.locator('.mobile-more-command')).toBeHidden();

  // The menu is pinned: it stays on screen with the row scrolled to either end.
  const menu = page.getByRole('button', { name: 'Menu', exact: true });
  const restingX = (await menu.boundingBox())!.x;
  await page.evaluate(() => {
    const node = document.querySelector<HTMLElement>('.top-command-bar')!;
    node.scrollLeft = node.scrollWidth;
  });
  await expect
    .poll(async () => (await menu.boundingBox())!.x)
    .toBeLessThanOrEqual(restingX + 1);
  await expect(page.locator('.chart-topbar')).toHaveAttribute('data-scroll-start', 'true');
});

test('the command bar travels sideways only, never up or down', async ({ page }) => {
  // Undo and redo are the commands that used to overhang the row, and they are
  // only in the bar with an account.
  await installMocks(page);
  await signInAsTestUser(page);
  await page.goto('/');
  await expect(page.locator('canvas').first()).toBeVisible();

  // A row with even one pixel of vertical overflow is a vertical scroller, and
  // iOS rubber-bands that into a whole row's worth of travel on a finger drag.
  const row = await page.evaluate(() => {
    const node = document.querySelector<HTMLElement>('.top-command-bar')!;
    const style = getComputedStyle(node);
    return {
      clientHeight: node.clientHeight,
      overflowY: style.overflowY,
      scrollHeight: node.scrollHeight,
      touchAction: style.touchAction,
    };
  });
  expect(row.scrollHeight).toBeLessThanOrEqual(row.clientHeight);
  expect(row.overflowY).toBe('hidden');
  expect(row.touchAction).toBe('pan-x');

  // And the drag itself moves nothing: the pinned menu stays where it rests.
  const browserSession = await page.context().newCDPSession(page);
  const menu = page.getByRole('button', { name: 'Menu', exact: true });
  const resting = (await menu.boundingBox())!;
  const x = resting.x + resting.width / 2;
  const y = resting.y + resting.height / 2;
  await dispatchTrustedTouch(browserSession, 'touchStart', [{ clientX: x, clientY: y, identifier: 0 }]);
  for (const offset of [12, 24, 40]) {
    await dispatchTrustedTouch(browserSession, 'touchMove', [
      { clientX: x, clientY: y + offset, identifier: 0 },
    ]);
  }
  await dispatchTrustedTouch(browserSession, 'touchEnd', [
    { clientX: x, clientY: y + 40, identifier: 0 },
  ]);

  expect(await page.evaluate(() => document.querySelector<HTMLElement>('.top-command-bar')!.scrollTop)).toBe(0);
  const after = (await menu.boundingBox())!;
  expect(Math.abs(after.y - resting.y)).toBeLessThanOrEqual(1);
});

test('the rail is closed until its tab is tapped, and then 44px over the chart', async ({
  page,
}) => {
  await openChart(page);

  // Closed on load: the whole rail is off the left edge, and the canvas is not
  // inset by it — the chart owns the full width in both states.
  const stage = page.locator('.chart-stage');
  await expect(stage).toHaveAttribute('data-mobile-rail', 'closed');
  const closedRail = await boxOf(page, '.drawing-tool-rail');
  expect(closedRail.x + closedRail.width).toBeLessThanOrEqual(0);
  const canvasClosed = await boxOf(page, '.chart-canvas');
  expect(Math.abs(canvasClosed.width - VIEWPORT.width)).toBeLessThanOrEqual(2);

  const tab = await boxOf(page, '.mobile-rail-tab');
  expect(tab.width).toBeLessThanOrEqual(16);
  expect(tab.x).toBe(0);

  await openDrawingRail(page);

  const rail = await boxOf(page, '.drawing-tool-rail');
  expect(rail.width).toBe(44);
  expect(rail.x).toBe(0);

  // Opening it does not reflow the plot: the rail floats over the canvas.
  const canvasOpen = await boxOf(page, '.chart-canvas');
  expect(Math.abs(canvasOpen.width - canvasClosed.width)).toBeLessThanOrEqual(1);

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

for (const drawingViewport of [
  { width: 724, height: 948, touch: false },
  { width: 724, height: 400, touch: false },
  { width: 393, height: 852, touch: true },
  { width: 360, height: 640, touch: true },
  { width: 320, height: 568, touch: true },
  { width: 1280, height: 948, touch: false },
]) {
  test.describe(`drawing tools at ${drawingViewport.width}x${drawingViewport.height}`, () => {
    test.use({
      viewport: { width: drawingViewport.width, height: drawingViewport.height },
      hasTouch: drawingViewport.touch,
      isMobile: drawingViewport.touch,
    });

    test('all flyouts are reachable and a selected tool creates a drawing', async ({ page }) => {
      await installMocks(page);
      await page.route('https://cdn.jsdelivr.net/gh/jdecked/twemoji@*/assets/svg/*.svg', async (route) => {
        await route.fulfill({
          body: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><circle cx="12" cy="12" r="10"/></svg>',
          contentType: 'image/svg+xml',
          status: 200,
        });
      });
      await signInAsTestUser(page);
      await page.goto('/');
      const canvas = page.locator('.chart-canvas').first();
      await expect(canvas).toBeVisible();
      await openDrawingRail(page);
      const triggers = page.locator('.drawing-tool-rail button[aria-haspopup="menu"]');
      await expect(triggers).toHaveCount(9);
      // Nothing sits under the chart any more, so the floor is the viewport.
      const bottomLimit = drawingViewport.height;
      const rightLimit = drawingViewport.width;

      for (const trigger of await triggers.all()) {
        await test.step((await trigger.getAttribute('aria-label')) ?? 'Drawing tool menu', async () => {
          if (drawingViewport.touch) await trigger.tap();
          else await trigger.click();
          const menu = page.locator('.drawing-tool-menu');
          await expect(menu).toBeVisible();
          const bounds = await boxOf(page, '.drawing-tool-menu');
          expect(bounds.x).toBeGreaterThanOrEqual(43);
          expect(bounds.x + bounds.width).toBeLessThanOrEqual(rightLimit);
          expect(bounds.y).toBeGreaterThanOrEqual(38);
          expect(bounds.y + bounds.height).toBeLessThanOrEqual(bottomLimit);

          const items = menu.getByRole('menuitemradio');
          for (const item of [items.first(), items.last()]) {
            await item.scrollIntoViewIfNeeded();
            const hitTarget = await item.evaluate((node) => {
              const box = node.getBoundingClientRect();
              const hit = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
              return hit !== null && node.contains(hit);
            });
            expect(hitTarget).toBe(true);
            if (drawingViewport.touch) await item.tap({ trial: true });
            else await item.click({ trial: true });
          }

          const closeTarget =
            (await menu.getAttribute('aria-label')) === 'Trend line tools' ? items.last() : trigger;
          if (drawingViewport.touch) await closeTarget.tap();
          else await closeTarget.click();
          await expect(menu).toBeHidden();
        });
      }

      if (drawingViewport.height === 400) {
        const railScrollTop = await page
          .locator('.drawing-tool-rail')
          .evaluate((node) => node.scrollTop);
        expect(railScrollTop).toBeGreaterThan(0);
      }

      const trendlineTrigger = page.getByRole('button', { name: / drawing tool group$/ }).first();
      if (drawingViewport.touch) await trendlineTrigger.tap();
      else await trendlineTrigger.click();
      const trendline = page.getByRole('menuitemradio', { name: 'Trendline' });
      if (drawingViewport.touch) await trendline.tap();
      else await trendline.click();
      await expect(canvas).toHaveAttribute('data-active-drawing-tool', 'trend-line');

      const bounds = await boxOf(page, '.chart-canvas');
      for (const [xRatio, yRatio] of [
        [0.3, 0.55],
        [0.62, 0.75],
      ]) {
        const position = { x: bounds.width * xRatio, y: bounds.height * yRatio };
        if (drawingViewport.touch) await canvas.tap({ position });
        else await canvas.click({ position });
      }
      await expect(canvas).toHaveAttribute('data-drawings-count', '1');
    });
  });
}

/**
 * Seven price studies, three of them with long parameter strings and one with seven
 * plotted levels — the stack from the bug report, which ran off the right of the phone
 * and under the price scale.
 */
const seedIndicatorStack = async (page: Page) => {
  await installMocks(page);
  // Keep the layout sync hermetic: unrouted, the browser client's `/rest/v1/*` calls fall
  // through the app's Supabase proxy and the local default layout never lands.
  await page.route(
    (url) => url.pathname === '/rest/v1/chart_layouts',
    async (route) => {
      await route.fulfill({ body: '[]', contentType: 'application/json', status: 200 });
    },
  );
  await signInAsTestUser(page);
  await page.goto('/');
  await expect(page.locator('canvas').first()).toBeVisible();
  await expect
    .poll(async () =>
      page.evaluate((storageKey) => {
        const stored = window.localStorage.getItem(storageKey);
        return stored === null ? 0 : (JSON.parse(stored).layouts?.length ?? 0);
      }, TEST_ACCOUNT_LAYOUT_STORAGE_KEY),
    )
    .toBeGreaterThan(0);

  await page.evaluate((storageKey) => {
    const stored = JSON.parse(
      window.localStorage.getItem(storageKey) ?? '{"layouts":[],"activeId":null}',
    );
    const layout = stored.layouts[0];
    const volume = layout.indicators.find(
      (indicator: { definitionId: string }) => indicator.definitionId === 'volume',
    );
    layout.indicators = [
      ...(volume ? [volume] : []),
      { id: 'bb-seed', definitionId: 'bb', visible: true, settings: {} },
      { id: 'sma-seed', definitionId: 'sma', visible: true, settings: { period: 150, source: 'close' } },
      { id: 'emacross-seed', definitionId: 'ema-cross', visible: true, settings: {} },
      { id: 'atl-seed', definitionId: 'auto-trend-lines', visible: true, settings: {} },
      { id: 'srvol-seed', definitionId: 'sr-volume', visible: true, settings: {} },
      { id: 'macd-seed', definitionId: 'macd', visible: true, settings: {} },
    ];
    // A tall oscillator pane, so the price pane ends well above the bottom of the screen
    // and a menu opened on the last row has to reach across the pane divider.
    for (const paneState of layout.panes ?? []) paneState.paneStackPercents = [55, 45];
    layout.updatedAt = Date.now();
    window.localStorage.setItem(
      storageKey,
      JSON.stringify({ layouts: stored.layouts, activeId: stored.activeId }),
    );
  }, TEST_ACCOUNT_LAYOUT_STORAGE_KEY);
  await page.reload();
  await expect(page.locator('.indicator-legend-row').first()).toBeVisible();
};

/**
 * The indicator legend on a touch pointer (design/DESIGN.md § Legends). Every one of
 * these pins a way the old hover-only row failed a finger: its four actions were
 * revealed by a hover that a touch pointer never produces, so none of them could be
 * reached at any size; and a row of values that cannot shrink walked through the plot,
 * under the price scale and off the screen, taking those actions with it.
 *
 * Tablets are here because `(hover: none)` is not a phone-width query — an iPad had
 * exactly the same unreachable cluster at 1024px, where nothing else looked wrong.
 */
for (const legendViewport of [
  { width: 393, height: 852, phone: true },
  { width: 768, height: 1024, phone: false },
  { width: 834, height: 1112, phone: false },
  { width: 1024, height: 768, phone: false },
]) {
  test.describe(`touch indicator legend at ${legendViewport.width}x${legendViewport.height}`, () => {
    test.use({
      viewport: { width: legendViewport.width, height: legendViewport.height },
      hasTouch: true,
      isMobile: legendViewport.width < 800,
    });

    test('every row stays on the plot and keeps one reachable action', async ({ page }) => {
      await seedIndicatorStack(page);

      const layout = await page.evaluate(() => {
        const cell = document.querySelector<HTMLElement>('.chart-layout-cell')!;
        const axis = parseFloat(getComputedStyle(cell).getPropertyValue('--chart-price-axis-width'));
        const plotRight = cell.getBoundingClientRect().right - axis;
        const instrument = document.querySelector<HTMLElement>('.instrument-legend-overlay');
        const firstRow = document.querySelector<HTMLElement>(
          '.indicator-legend-overlay-price .indicator-legend-row',
        );
        return {
          hoverNone: window.matchMedia('(hover: none)').matches,
          instrumentBottom: instrument?.getBoundingClientRect().bottom ?? 0,
          firstRowTop: firstRow?.getBoundingClientRect().top ?? 0,
          rows: Array.from(document.querySelectorAll<HTMLElement>('.indicator-legend-row')).map((row) => {
            const main = row.querySelector<HTMLElement>('.indicator-legend-main')!;
            const more = row.querySelector<HTMLElement>('[data-legend-action="more"]')!;
            const inputs = row.querySelector<HTMLElement>('.indicator-legend-inputs');
            const moreRect = more.getBoundingClientRect();
            return {
              title: row.querySelector('.indicator-legend-title')?.textContent ?? '',
              overflow: main.getBoundingClientRect().right - plotRight,
              moreWidth: Math.round(moreRect.width),
              moreHeight: Math.round(moreRect.height),
              visibleActions: Array.from(row.querySelectorAll<HTMLElement>('.legend-action-button'))
                .filter((button) => getComputedStyle(button).display !== 'none').length,
              inputsShown: inputs === null ? null : getComputedStyle(inputs).display !== 'none',
            };
          }),
        };
      });

      expect(layout.hoverNone).toBe(true);
      expect(layout.rows.length).toBeGreaterThanOrEqual(6);
      // The stack starts below the status line even when a narrow pane wraps it.
      expect(layout.firstRowTop).toBeGreaterThanOrEqual(layout.instrumentBottom);

      for (const row of layout.rows) {
        expect(row.overflow, `${row.title} runs past the plot`).toBeLessThanOrEqual(0);
        // One action, not four: the other three are in its panel.
        expect(row.visibleActions, `${row.title} inline actions`).toBe(1);
        expect(row.moreWidth).toBe(28);
        expect(row.moreHeight).toBe(28);
        // Parameters are dropped at phone width and kept from a tablet up.
        if (row.inputsShown !== null) expect(row.inputsShown).toBe(!legendViewport.phone);
      }
    });

    test('the row menu opens on screen and carries the actions the hover cluster held', async ({ page }) => {
      await seedIndicatorStack(page);

      // The sixth row of seven: low enough in the stack that an absolutely positioned
      // menu was clipped away by the stack's own `overflow-y: auto`.
      const row = page.locator('.indicator-legend-row').filter({ hasText: 'S/R Vol' }).first();
      await row.getByRole('button', { name: /More actions/ }).tap();

      // Not `row.getByRole`: the menu is portalled to the chart root, away from its row.
      const menu = page.getByRole('menu', { name: /actions$/ });
      await expect(menu).toBeVisible();
      expect(await menu.getByRole('menuitem').allInnerTexts()).toEqual([
        'Settings',
        'Hide',
        'Remove',
        'Add to favorites',
        'Duplicate',
        'Move up',
        'Move down',
      ]);

      // `toBeVisible` passes on a box an ancestor's overflow has clipped away, and a
      // centre-only hit test passes on a menu with a hole punched through it — the pane
      // divider (`z-index: 24`) used to slice one that reached past the price pane. Sample
      // the whole height, and check the divider's own band explicitly.
      const painted = await menu.evaluate((element) => {
        const rect = element.getBoundingClientRect();
        const x = rect.left + rect.width / 2;
        const samples = Array.from({ length: 9 }, (_unused, index) => {
          const y = rect.top + 4 + ((rect.height - 8) * index) / 8;
          return element.contains(document.elementFromPoint(x, y));
        });
        const divider = document.querySelector('.chart-pane-resize-handle')?.getBoundingClientRect();
        const crossesDivider =
          divider !== undefined && divider.top > rect.top && divider.bottom < rect.bottom;
        return {
          onScreen:
            rect.top >= 0 &&
            rect.left >= 0 &&
            rect.bottom <= window.innerHeight &&
            rect.right <= window.innerWidth,
          covered: samples.filter((hit) => !hit).length,
          crossesDivider,
          overDivider: crossesDivider
            ? element.contains(
                document.elementFromPoint(x, divider!.top + divider!.height / 2),
              )
            : null,
        };
      });
      expect(painted.onScreen).toBe(true);
      expect(painted.covered, 'something paints over the menu').toBe(0);
      // Whether the menu reaches past the price pane is geometry; that it survives the
      // crossing is not. `menu clears the pane divider` below pins the crossing itself.
      if (painted.crossesDivider) {
        expect(painted.overDivider, 'the pane divider paints through the menu').toBe(true);
      }

      await menu.getByRole('menuitem', { name: 'Hide' }).tap();
      await expect(row).toHaveAttribute('data-visible', 'false');
    });
  });
}

test.describe('legend menu across the pane divider', () => {
  test.use({ viewport: { width: 393, height: 852 }, hasTouch: true, isMobile: true });

  /**
   * The phone case exactly: a MACD pane takes nearly half the screen, so a menu opened on
   * the last legend row has to reach past the price pane. The divider between panes is
   * `z-index: 24` and the legend layer is `12`, so it used to slice the menu in half —
   * the user saw "Move down" cut through. A centre-only hit test does not catch that.
   */
  test('the menu clears the pane divider instead of being sliced by it', async ({ page }) => {
    await seedIndicatorStack(page);

    const row = page.locator('.indicator-legend-row').filter({ hasText: 'S/R Vol' }).first();
    await row.getByRole('button', { name: /More actions/ }).tap();
    const menu = page.getByRole('menu', { name: /actions$/ });
    await expect(menu).toBeVisible();

    const geometry = await menu.evaluate((element) => {
      const rect = element.getBoundingClientRect();
      const divider = document.querySelector('.chart-pane-resize-handle')!.getBoundingClientRect();
      const x = rect.left + rect.width / 2;
      return {
        crosses: divider.top > rect.top && divider.bottom < rect.bottom,
        overDivider: element.contains(document.elementFromPoint(x, divider.top + divider.height / 2)),
        belowDivider: element.contains(document.elementFromPoint(x, divider.bottom + 6)),
      };
    });
    expect(geometry.crosses, 'the fixture no longer exercises the crossing').toBe(true);
    expect(geometry.overDivider).toBe(true);
    expect(geometry.belowDivider).toBe(true);
  });
});

test('the right widget bar is not rendered on a phone', async ({ page }) => {
  await openChart(page);

  await expect(page.locator('.wb-container')).toBeHidden();

  // One track, not two: the rail overlays the chart rather than taking a column.
  const columns = await page.evaluate(
    () => getComputedStyle(document.querySelector('.chart-stage')!).gridTemplateColumns
  );
  expect(columns.split(' ')).toHaveLength(1);
});

test('the canvas takes every pixel the chrome does not', async ({ page }) => {
  await openChart(page);

  const bar = await boxOf(page, '.chart-topbar');
  const canvas = await boxOf(page, '.chart-canvas');
  const stage = await boxOf(page, '.chart-stage');

  // The bar is the only chrome left: no rail column, no bottom navigation.
  expect(Math.abs(canvas.width - VIEWPORT.width)).toBeLessThanOrEqual(2);
  const availableHeight = VIEWPORT.height - bar.height;
  expect(Math.abs(canvas.height - availableHeight)).toBeLessThanOrEqual(2);
  expect(Math.abs(stage.height - availableHeight)).toBeLessThanOrEqual(2);
  expect(Math.abs(stage.y + stage.height - VIEWPORT.height)).toBeLessThanOrEqual(1);
  expect(Math.abs(canvas.y - bar.height)).toBeLessThanOrEqual(1);
});

test('the menu carries the destinations the bottom bar used to', async ({ page }) => {
  await openChart(page);

  await expect(page.locator('.mobile-navigation')).toHaveCount(0);

  const trigger = page.getByRole('button', { name: 'Menu', exact: true });
  await expect(trigger).toBeVisible();
  await trigger.click();

  const menu = page.getByRole('dialog', { name: 'Menu', exact: true });
  await expect(menu).toBeVisible();
  for (const name of ['Watchlist', 'Chart', 'Explore', 'Community']) {
    const destination = menu.getByRole('button', { name, exact: true });
    await expect(destination).toBeVisible();
    const box = (await destination.boundingBox())!;
    expect(box.height).toBeGreaterThanOrEqual(44);
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(VIEWPORT.width);
  }
  // The chart is what the reader is looking at, so it is the marked row.
  await expect(menu.getByRole('button', { name: 'Chart', exact: true })).toHaveAttribute(
    'aria-current',
    'page',
  );
  // A guest can still reach sign-in from here.
  await expect(menu.getByRole('button', { name: 'Log in', exact: true })).toBeVisible();
  await expect(menu.getByRole('button', { name: 'Sign up', exact: true })).toBeVisible();

  await menu.getByRole('button', { name: 'Back', exact: true }).click();
  await expect(menu).toBeHidden();
  await expect(trigger).toBeFocused();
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

test('signed in, every command is in the row and the account ends it', async ({ page }) => {
  await installMocks(page);
  await signInAsTestUser(page);
  await page.goto('/');
  await expect(page.locator('canvas').first()).toBeVisible();

  // The triggers the compact breakpoint hides behind More are all present here.
  for (const name of ['Bar replay', 'Undo', 'Redo', 'Layout setup', 'Settings', 'Take a snapshot']) {
    await expect(page.getByRole('button', { name, exact: true })).toBeAttached();
  }

  const account = page.locator('.tv-account-button');
  await page.evaluate(() => {
    const node = document.querySelector<HTMLElement>('.top-command-bar')!;
    node.scrollLeft = node.scrollWidth;
  });
  await expect(account).toBeVisible();
  const box = (await account.boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(VIEWPORT.width + 1);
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

test('a trusted off-center two-finger pinch zooms smoothly to a close view', async ({ page }) => {
  await openChart(page);

  const browserSession = await page.context().newCDPSession(page);
  const canvas = page.locator('.chart-canvas').first();
  const box = (await canvas.boundingBox())!;
  const y = box.y + box.height * 0.55;
  const startTouches = [
    { clientX: box.x + box.width * 0.26, clientY: y - 8, identifier: 0 },
    { clientX: box.x + box.width * 0.54, clientY: y + 8, identifier: 1 },
  ];
  const movedTouches = [
    [
      { clientX: box.x + box.width * 0.2, clientY: y - 14, identifier: 0 },
      { clientX: box.x + box.width * 0.64, clientY: y + 12, identifier: 1 },
    ],
    [
      { clientX: box.x + box.width * 0.12, clientY: y - 20, identifier: 0 },
      { clientX: box.x + box.width * 0.76, clientY: y + 16, identifier: 1 },
    ],
  ];
  const visibleBars = async () => {
    const start = Number(await canvas.getAttribute('data-view-start'));
    const end = Number(await canvas.getAttribute('data-view-end'));
    return end - start;
  };
  const before = await visibleBars();
  const beforeStart = Number(await canvas.getAttribute('data-view-start'));

  await dispatchTrustedTouch(browserSession, 'touchStart', startTouches);
  await expect(canvas).toHaveAttribute('data-touch-gesture', 'pinch');
  let previousVisibleBars = before;
  for (const touches of movedTouches) {
    await dispatchTrustedTouch(browserSession, 'touchMove', touches);
    await expect.poll(visibleBars).toBeLessThan(previousVisibleBars - 0.1);
    previousVisibleBars = await visibleBars();
  }
  expect(previousVisibleBars).toBeLessThan(before * 0.5);
  const afterStart = Number(await canvas.getAttribute('data-view-start'));
  const priceScaleWidth = Number(await canvas.getAttribute('data-price-scale-width'));
  const chartLeft = 12;
  const chartWidth = box.width - chartLeft - priceScaleWidth;
  const startMidX = box.width * 0.4;
  const currentMidX = box.width * 0.44;
  const anchorIndex = beforeStart + ((startMidX - chartLeft) / chartWidth) * before;
  const expectedStart = anchorIndex - ((currentMidX - chartLeft) / chartWidth) * previousVisibleBars;
  expect(Math.abs(afterStart - expectedStart)).toBeLessThan(0.15);
  await dispatchTrustedTouch(browserSession, 'touchEnd', []);

  // A second natural spread reaches a useful close-up instead of stopping at
  // the previous 18-bar floor.
  const closeStart = [
    { clientX: box.x + box.width * 0.38, clientY: y, identifier: 2 },
    { clientX: box.x + box.width * 0.52, clientY: y, identifier: 3 },
  ];
  const closeEnd = [
    { clientX: box.x + box.width * 0.08, clientY: y, identifier: 2 },
    { clientX: box.x + box.width * 0.92, clientY: y, identifier: 3 },
  ];
  await dispatchTrustedTouch(browserSession, 'touchStart', closeStart);
  await dispatchTrustedTouch(browserSession, 'touchMove', closeEnd);
  await dispatchTrustedTouch(browserSession, 'touchEnd', []);

  if ((await visibleBars()) > 10.01) {
    await dispatchTrustedTouch(browserSession, 'touchStart', closeStart);
    await dispatchTrustedTouch(browserSession, 'touchMove', closeEnd);
    await dispatchTrustedTouch(browserSession, 'touchEnd', []);
  }

  await expect.poll(visibleBars).toBeCloseTo(10, 1);
  await expect(canvas).toHaveAttribute('data-touch-gesture', 'none');
  await browserSession.detach();
});

test('a close two-finger start activates only after stable separation without a jump', async ({ page }) => {
  await openChart(page);

  const browserSession = await page.context().newCDPSession(page);
  const canvas = page.locator('.chart-canvas').first();
  const box = (await canvas.boundingBox())!;
  const y = box.y + box.height * 0.5;
  const readRange = async () => {
    const start = Number(await canvas.getAttribute('data-view-start'));
    const end = Number(await canvas.getAttribute('data-view-end'));
    return { start, visibleBars: end - start };
  };
  const before = await readRange();
  const overlapping = [
    { clientX: box.x + box.width * 0.49, clientY: y, identifier: 0 },
    { clientX: box.x + box.width * 0.51, clientY: y, identifier: 1 },
  ];
  const belowThreshold = [
    { clientX: box.x + box.width * 0.47, clientY: y, identifier: 0 },
    { clientX: box.x + box.width * 0.53, clientY: y, identifier: 1 },
  ];
  const thresholdCrossing = [
    { clientX: box.x + box.width * 0.46, clientY: y, identifier: 0 },
    { clientX: box.x + box.width * 0.54, clientY: y, identifier: 1 },
  ];
  const activeSpread = [
    { clientX: box.x + box.width * 0.42, clientY: y, identifier: 0 },
    { clientX: box.x + box.width * 0.58, clientY: y, identifier: 1 },
  ];

  await dispatchTrustedTouch(browserSession, 'touchStart', overlapping);
  await dispatchTrustedTouch(browserSession, 'touchMove', belowThreshold);
  await expect.poll(readRange).toEqual(before);
  await dispatchTrustedTouch(browserSession, 'touchMove', thresholdCrossing);
  await expect.poll(readRange).toEqual(before);

  await dispatchTrustedTouch(browserSession, 'touchMove', activeSpread);
  await expect.poll(async () => (await readRange()).visibleBars).toBeLessThan(before.visibleBars);
  await dispatchTrustedTouch(browserSession, 'touchEnd', []);
  await browserSession.detach();
});

test('pinch reversal responds immediately after overshooting the zoom-out limit', async ({ page }) => {
  await openChart(page);

  const browserSession = await page.context().newCDPSession(page);
  const canvas = page.locator('.chart-canvas').first();
  const box = (await canvas.boundingBox())!;
  const y = box.y + box.height * 0.52;
  const visibleBars = async () => {
    const start = Number(await canvas.getAttribute('data-view-start'));
    const end = Number(await canvas.getAttribute('data-view-end'));
    return end - start;
  };
  const startTouches = [
    { clientX: box.x + box.width * 0.25, clientY: y, identifier: 0 },
    { clientX: box.x + box.width * 0.75, clientY: y, identifier: 1 },
  ];
  const overshootTouches = [
    { clientX: box.x + box.width * 0.47, clientY: y, identifier: 0 },
    { clientX: box.x + box.width * 0.53, clientY: y, identifier: 1 },
  ];
  const firstReverseTouches = [
    { clientX: box.x + box.width * 0.44, clientY: y, identifier: 0 },
    { clientX: box.x + box.width * 0.56, clientY: y, identifier: 1 },
  ];
  const before = await visibleBars();

  await dispatchTrustedTouch(browserSession, 'touchStart', startTouches);
  await dispatchTrustedTouch(browserSession, 'touchMove', overshootTouches);
  await expect.poll(visibleBars).toBeGreaterThan(before);
  const atLimit = await visibleBars();

  await dispatchTrustedTouch(browserSession, 'touchMove', firstReverseTouches);
  await expect.poll(visibleBars).toBeLessThan(atLimit - 1);
  await dispatchTrustedTouch(browserSession, 'touchEnd', []);
  await browserSession.detach();
});

test('pinch reversal responds immediately after overshooting the 10-bar minimum', async ({ page }) => {
  await openChart(page);

  const browserSession = await page.context().newCDPSession(page);
  const canvas = page.locator('.chart-canvas').first();
  const box = (await canvas.boundingBox())!;
  const y = box.y + box.height * 0.52;
  const visibleBars = async () => {
    const start = Number(await canvas.getAttribute('data-view-start'));
    const end = Number(await canvas.getAttribute('data-view-end'));
    return end - start;
  };
  const startTouches = [
    { clientX: box.x + box.width * 0.38, clientY: y, identifier: 0 },
    { clientX: box.x + box.width * 0.52, clientY: y, identifier: 1 },
  ];
  const closeViewTouches = [
    { clientX: box.x + box.width * 0.08, clientY: y, identifier: 0 },
    { clientX: box.x + box.width * 0.92, clientY: y, identifier: 1 },
  ];
  const overshootTouches = [
    { clientX: box.x + box.width * 0.02, clientY: y, identifier: 0 },
    { clientX: box.x + box.width * 0.98, clientY: y, identifier: 1 },
  ];
  const firstReverseTouches = [
    { clientX: box.x + box.width * 0.05, clientY: y, identifier: 0 },
    { clientX: box.x + box.width * 0.95, clientY: y, identifier: 1 },
  ];

  await dispatchTrustedTouch(browserSession, 'touchStart', startTouches);
  await dispatchTrustedTouch(browserSession, 'touchMove', closeViewTouches);
  await dispatchTrustedTouch(browserSession, 'touchEnd', []);

  await dispatchTrustedTouch(browserSession, 'touchStart', startTouches);
  await dispatchTrustedTouch(browserSession, 'touchMove', closeViewTouches);
  await expect.poll(visibleBars).toBeCloseTo(10, 1);
  await dispatchTrustedTouch(browserSession, 'touchMove', overshootTouches);
  await expect.poll(visibleBars).toBeCloseTo(10, 1);

  await dispatchTrustedTouch(browserSession, 'touchMove', firstReverseTouches);
  await expect.poll(visibleBars).toBeGreaterThan(10.1);
  await dispatchTrustedTouch(browserSession, 'touchEnd', []);
  await browserSession.detach();
});

test('lifting one pinch finger hands off to pan without a jump or long press', async ({ page }) => {
  await openChart(page);

  const browserSession = await page.context().newCDPSession(page);
  const canvas = page.locator('.chart-canvas').first();
  const box = (await canvas.boundingBox())!;
  const y = box.y + box.height * 0.48;
  const startTouches = [
    { clientX: box.x + box.width * 0.3, clientY: y, identifier: 0 },
    { clientX: box.x + box.width * 0.7, clientY: y, identifier: 1 },
  ];
  const pinchTouches = [
    { clientX: box.x + box.width * 0.2, clientY: y, identifier: 0 },
    { clientX: box.x + box.width * 0.8, clientY: y, identifier: 1 },
  ];
  const remainingTouch = pinchTouches[0]!;
  const readRange = async () => {
    const start = Number(await canvas.getAttribute('data-view-start'));
    const end = Number(await canvas.getAttribute('data-view-end'));
    return { start, visibleBars: end - start };
  };
  const beforePinch = await readRange();

  await dispatchTrustedTouch(browserSession, 'touchStart', startTouches);
  await dispatchTrustedTouch(browserSession, 'touchMove', pinchTouches);
  await expect.poll(async () => (await readRange()).visibleBars).toBeLessThan(beforePinch.visibleBars);
  const afterPinch = await readRange();
  await dispatchTrustedTouch(browserSession, 'touchEnd', [remainingTouch]);
  await expect(canvas).toHaveAttribute('data-touch-gesture', 'pan');
  await expect.poll(readRange).toEqual(afterPinch);

  await page.waitForTimeout(400);
  await expect(canvas).toHaveAttribute('data-touch-gesture', 'pan');
  const continuedTouch = { ...remainingTouch, clientX: remainingTouch.clientX + 36 };
  // CDP exposes the trusted partial-end event above, but it cannot keep that one
  // contact active afterward; continue the already-established React touch set.
  await dispatchTouch(canvas, 'touchmove', [continuedTouch]);
  await expect.poll(async () => (await readRange()).start).not.toBe(afterPinch.start);
  expect((await readRange()).visibleBars).toBeCloseTo(afterPinch.visibleBars, 1);

  await dispatchTouch(canvas, 'touchend', [], [continuedTouch]);
  await expect(canvas).toHaveAttribute('data-touch-gesture', 'none');
  await browserSession.detach();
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
  await openDrawingRail(page);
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

test('a trusted finger drag draws the line instead of panning the chart', async ({ page }) => {
  await openChart(page);

  const canvas = page.locator('.chart-canvas').first();
  await openDrawingRail(page);
  await page.getByRole('button', { name: 'Trendline drawing tool group' }).click();
  await page
    .getByRole('menu', { name: 'Trend line tools' })
    .getByRole('menuitemradio', { name: 'Trendline' })
    .click();
  await expect(canvas).toHaveAttribute('data-active-drawing-tool', 'trend-line');

  const box = (await canvas.boundingBox())!;
  const viewStart = await canvas.getAttribute('data-view-start');
  const at = (xRatio: number, yRatio: number) => ({
    clientX: box.x + box.width * xRatio,
    clientY: box.y + box.height * yRatio,
    identifier: 0,
  });

  // A drag is the gesture a finger actually makes, and it is the one the compatibility
  // mouse events never survive: `touchmove` suppresses them, so before the touch path
  // knew about the rail this panned the chart and drew nothing.
  const browserSession = await page.context().newCDPSession(page);
  await dispatchTrustedTouch(browserSession, 'touchStart', [at(0.3, 0.35)]);
  for (const step of [0.4, 0.5, 0.62] as const) {
    await dispatchTrustedTouch(browserSession, 'touchMove', [at(step, step)]);
  }
  await expect(canvas).toHaveAttribute('data-touch-gesture', 'drawing');
  await dispatchTrustedTouch(browserSession, 'touchEnd', []);

  await expect(canvas).toHaveAttribute('data-drawings-count', '1');
  expect(await canvas.getAttribute('data-view-start')).toBe(viewStart);
  await browserSession.detach();
});

test('two fingers still pinch while a drawing tool is armed', async ({ page }) => {
  await openChart(page);

  const canvas = page.locator('.chart-canvas').first();
  await openDrawingRail(page);
  await page.getByRole('button', { name: 'Trendline drawing tool group' }).click();
  await page
    .getByRole('menu', { name: 'Trend line tools' })
    .getByRole('menuitemradio', { name: 'Trendline' })
    .click();
  await expect(canvas).toHaveAttribute('data-active-drawing-tool', 'trend-line');

  const box = (await canvas.boundingBox())!;
  const at = (identifier: number, xRatio: number, yRatio: number) => ({
    clientX: box.x + box.width * xRatio,
    clientY: box.y + box.height * yRatio,
    identifier,
  });
  const candlesPerView = await canvas.getAttribute('data-view-candles-per-view');

  const browserSession = await page.context().newCDPSession(page);
  await dispatchTrustedTouch(browserSession, 'touchStart', [at(0, 0.4, 0.4), at(1, 0.6, 0.6)]);
  await dispatchTrustedTouch(browserSession, 'touchMove', [at(0, 0.25, 0.25), at(1, 0.75, 0.75)]);
  await dispatchTrustedTouch(browserSession, 'touchEnd', []);

  // Zoom has to stay reachable mid-drawing, and the spread must not leave an anchor behind.
  await expect
    .poll(() => canvas.getAttribute('data-view-candles-per-view'))
    .not.toBe(candlesPerView);
  await expect(canvas).toHaveAttribute('data-drawings-count', '0');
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

/**
 * The chart navigation bar (zoom out, zoom in, scroll left, scroll right, reset) on a touch
 * screen. It is hidden at rest as on the desktop; a touch on the pane reveals it and it hides
 * 3s after the last finger lifts. The tap that reveals it must not also press the button that
 * appears under the finger: iOS Safari hit-tests the click after touchend, when the bar is
 * already there.
 */
const NAVIGATION_CONTROLS_HIDE_DELAY_MS = 3000;

const readViewRange = (canvas: Locator) =>
  canvas.evaluate((node: HTMLCanvasElement) => ({
    start: node.dataset.viewStart,
    end: node.dataset.viewEnd,
  }));

const readOpacity = (locator: Locator) =>
  locator.evaluate((node) => getComputedStyle(node).opacity);

const readElementClassAt = (page: Page, x: number, y: number) =>
  page.evaluate(
    ([pointX, pointY]) => document.elementFromPoint(pointX, pointY)?.className ?? '',
    [x, y],
  );

const trustedTap = async (session: CDPSession, clientX: number, clientY: number) => {
  await dispatchTrustedTouch(session, 'touchStart', [{ clientX, clientY, identifier: 0 }]);
  await dispatchTrustedTouch(session, 'touchEnd', []);
};

/** Two fingers 80px apart around the point; `travel` slides both sideways before they lift. */
const trustedTwoFingerTap = async (
  session: CDPSession,
  centerX: number,
  centerY: number,
  travel = 0,
) => {
  const fingers = [
    { clientX: centerX - 40, clientY: centerY, identifier: 0 },
    { clientX: centerX + 40, clientY: centerY, identifier: 1 },
  ];
  await dispatchTrustedTouch(session, 'touchStart', fingers);
  if (travel > 0) {
    await dispatchTrustedTouch(
      session,
      'touchMove',
      fingers.map((finger) => ({ ...finger, clientX: finger.clientX + travel })),
    );
  }
  await dispatchTrustedTouch(session, 'touchEnd', []);
};

const trustedPan = async (session: CDPSession, fromX: number, toX: number, y: number) => {
  await dispatchTrustedTouch(session, 'touchStart', [
    { clientX: fromX, clientY: y, identifier: 0 },
  ]);
  for (const step of [0.25, 0.5, 0.75, 1]) {
    await dispatchTrustedTouch(session, 'touchMove', [
      { clientX: fromX + (toX - fromX) * step, clientY: y, identifier: 0 },
    ]);
  }
  await dispatchTrustedTouch(session, 'touchEnd', []);
};

/** A two-finger tap can pair with one that ended up to 300ms earlier; wait that out. */
const waitOutDoubleTapGap = (page: Page) => page.waitForTimeout(450);

test('the navigation bar is hidden at rest and a tap shows it until 3s after the lift', async ({
  page,
}) => {
  await openChart(page);

  const browserSession = await page.context().newCDPSession(page);
  const canvas = page.locator('.chart-canvas').first();
  const stack = page.locator('.chart-pane-stack').first();
  const controls = page.getByRole('toolbar', { name: 'Chart navigation for pane 1' });
  const box = (await canvas.boundingBox())!;

  await expect(controls).toHaveCSS('opacity', '0');
  await expect(controls).toHaveCSS('pointer-events', 'none');

  await trustedTap(browserSession, box.x + box.width * 0.45, box.y + box.height * 0.4);
  const liftedAt = Date.now();
  await expect(controls).toHaveCSS('opacity', '1');
  await expect(controls).toHaveCSS('pointer-events', 'auto');
  await expect(page.locator('.chart-price-pane-row .chart-pane-controls').first()).toHaveCSS(
    'opacity',
    '1',
  );

  // The mousemove and mouseleave a tap fires after touchend must not undo the reveal.
  await page.waitForTimeout(Math.max(0, 2000 - (Date.now() - liftedAt)));
  await expect(stack).toHaveAttribute('data-nav-controls', 'visible');
  expect(await readOpacity(controls)).toBe('1');

  await expect.poll(() => readOpacity(controls), { intervals: [50], timeout: 5000 }).toBe('0');
  const hiddenAfter = Date.now() - liftedAt;
  expect(hiddenAfter).toBeGreaterThanOrEqual(NAVIGATION_CONTROLS_HIDE_DELAY_MS - 100);
  expect(hiddenAfter).toBeLessThan(NAVIGATION_CONTROLS_HIDE_DELAY_MS + 900);
  await expect(controls).toHaveCSS('pointer-events', 'none');
  // The tapped row keeps :hover, which shows its pane controls on the desktop; after a touch
  // they follow the same timer.
  const priceRow = page.locator('.chart-price-pane-row').first();
  expect(await priceRow.evaluate((node) => node.matches(':hover'))).toBe(true);
  await expect(priceRow.locator('.chart-pane-controls')).toHaveCSS('opacity', '0');
  await expect(priceRow.locator('.chart-pane-controls')).toHaveCSS('pointer-events', 'none');
  await browserSession.detach();
});

test('the tap that reveals the bar does not press it, and a tap on the shown bar does', async ({
  page,
}) => {
  await openChart(page);

  const browserSession = await page.context().newCDPSession(page);
  const canvas = page.locator('.chart-canvas').first();
  const controls = page.getByRole('toolbar', { name: 'Chart navigation for pane 1' });
  const zoomIn = controls.getByRole('button', { name: 'Zoom in' });
  await expect(canvas).not.toHaveAttribute('data-candle-count', '0');

  const hiddenBox = (await zoomIn.boundingBox())!;
  const tapX = hiddenBox.x + hiddenBox.width / 2;
  const tapY = hiddenBox.y + hiddenBox.height / 2;
  // While hidden the bar is not hit-testable, so the finger lands on the canvas.
  expect(await readElementClassAt(page, tapX, tapY)).toContain('chart-canvas');
  const before = await readViewRange(canvas);

  await trustedTap(browserSession, tapX, tapY);
  await expect(controls).toHaveCSS('opacity', '1');
  // The click after touchend did land on the button (it took focus) and was swallowed.
  await expect
    .poll(() => page.evaluate(() => document.activeElement?.getAttribute('aria-label') ?? ''))
    .toBe('Zoom in');
  await page.waitForTimeout(400);
  expect(await readViewRange(canvas)).toEqual(before);

  const shownBox = (await zoomIn.boundingBox())!;
  await trustedTap(
    browserSession,
    shownBox.x + shownBox.width / 2,
    shownBox.y + shownBox.height / 2,
  );
  const liftedAt = Date.now();
  const visibleBars = async () => {
    const range = await readViewRange(canvas);
    return Number(range.end) - Number(range.start);
  };
  await expect.poll(visibleBars).toBeLessThan(Number(before.end) - Number(before.start));

  // A tapped button keeps focus on Android, which must not hold the bar open.
  expect(await page.evaluate(() => document.activeElement?.getAttribute('aria-label'))).toBe(
    'Zoom in',
  );
  await expect.poll(() => readOpacity(controls), { intervals: [50], timeout: 5000 }).toBe('0');
  expect(Date.now() - liftedAt).toBeGreaterThanOrEqual(NAVIGATION_CONTROLS_HIDE_DELAY_MS - 100);

  // Keyboard focus still shows it.
  await page.keyboard.press('Tab');
  await expect(controls).toHaveCSS('opacity', '1');
  await browserSession.detach();
});

test('a tap on a bar that keyboard focus shows presses it the first time', async ({ page }) => {
  await openChart(page);

  const browserSession = await page.context().newCDPSession(page);
  const canvas = page.locator('.chart-canvas').first();
  const stack = page.locator('.chart-pane-stack').first();
  const controls = page.getByRole('toolbar', { name: 'Chart navigation for pane 1' });
  const scrollLeft = controls.getByRole('button', { name: 'Scroll to the left' });
  await expect(canvas).not.toHaveAttribute('data-candle-count', '0');

  // A touch first, so the touch rules are in force, then let the bar hide again.
  const box = (await canvas.boundingBox())!;
  await trustedTap(browserSession, box.x + box.width * 0.45, box.y + box.height * 0.4);
  await expect(stack).toHaveAttribute('data-nav-input', 'touch');
  await expect.poll(() => readOpacity(controls), { intervals: [50], timeout: 5000 }).toBe('0');

  await scrollLeft.focus();
  await page.keyboard.press('Tab');
  await page.keyboard.press('Shift+Tab');
  await expect(scrollLeft).toBeFocused();
  await expect(controls).toHaveCSS('opacity', '1');
  await expect(stack).not.toHaveAttribute('data-nav-controls', 'visible');
  const before = await readViewRange(canvas);

  const shownBox = (await scrollLeft.boundingBox())!;
  await trustedTap(
    browserSession,
    shownBox.x + shownBox.width / 2,
    shownBox.y + shownBox.height / 2,
  );
  await expect.poll(() => readViewRange(canvas)).not.toEqual(before);
  await browserSession.detach();
});

test('a tap on another control opens it and leaves the bar hidden', async ({ page }) => {
  await openChart(page);

  const browserSession = await page.context().newCDPSession(page);
  const canvas = page.locator('.chart-canvas').first();
  const controls = page.getByRole('toolbar', { name: 'Chart navigation for pane 1' });
  const scaleSettings = page.getByRole('button', { name: 'Price scale settings' }).first();
  await expect(canvas).not.toHaveAttribute('data-candle-count', '0');
  await expect(controls).toHaveCSS('opacity', '0');

  // iOS Safari drops the click of a tap that makes content appear, so this tap must not fade
  // the bar in.
  const box = (await scaleSettings.boundingBox())!;
  await trustedTap(browserSession, box.x + box.width / 2, box.y + box.height / 2);
  await expect(scaleSettings).toHaveAttribute('aria-expanded', 'true');
  await expect(page.locator('.chart-pane-stack').first()).toHaveAttribute('data-nav-input', 'touch');
  await page.waitForTimeout(300);
  expect(await readOpacity(controls)).toBe('0');
  await browserSession.detach();
});

test('a two-finger double tap restores the view a pan moved', async ({ page }) => {
  await openChart(page);

  const browserSession = await page.context().newCDPSession(page);
  const canvas = page.locator('.chart-canvas').first();
  await expect(canvas).not.toHaveAttribute('data-candle-count', '0');
  const box = (await canvas.boundingBox())!;
  const centerX = box.x + box.width * 0.45;
  const centerY = box.y + box.height * 0.5;
  for (const x of [centerX - 40, centerX + 40]) {
    expect(await readElementClassAt(page, x, centerY)).toContain('chart-canvas');
  }
  const initial = await readViewRange(canvas);

  await trustedPan(browserSession, box.x + box.width * 0.7, box.x + box.width * 0.3, centerY);
  await expect.poll(() => readViewRange(canvas)).not.toEqual(initial);
  const panned = await readViewRange(canvas);
  await waitOutDoubleTapGap(page);

  // One two-finger tap is not a double tap.
  await trustedTwoFingerTap(browserSession, centerX, centerY);
  await waitOutDoubleTapGap(page);
  expect(await readViewRange(canvas)).toEqual(panned);

  // Nor are two taps more than 300ms apart.
  await trustedTwoFingerTap(browserSession, centerX, centerY);
  await waitOutDoubleTapGap(page);
  await trustedTwoFingerTap(browserSession, centerX, centerY);
  await waitOutDoubleTapGap(page);
  expect(await readViewRange(canvas)).toEqual(panned);

  // Nor is a second tap whose fingers slid 30px: that is a small two-finger pan.
  await trustedTwoFingerTap(browserSession, centerX, centerY);
  await trustedTwoFingerTap(browserSession, centerX, centerY, 30);
  await waitOutDoubleTapGap(page);
  expect(await readViewRange(canvas)).not.toEqual(initial);

  await trustedTwoFingerTap(browserSession, centerX, centerY);
  await trustedTwoFingerTap(browserSession, centerX, centerY);
  await expect.poll(() => readViewRange(canvas)).toEqual(initial);
  await browserSession.detach();
});

test('a two-finger double tap on an indicator pane resets the chart view too', async ({ page }) => {
  await seedIndicatorStack(page);

  const browserSession = await page.context().newCDPSession(page);
  const canvas = page.locator('.chart-canvas').first();
  const indicatorCanvas = page.locator('.chart-indicator-canvas').last();
  await expect(canvas).not.toHaveAttribute('data-candle-count', '0');
  await expect(indicatorCanvas).toBeVisible();
  const initial = await readViewRange(canvas);

  const priceBox = (await canvas.boundingBox())!;
  await trustedPan(
    browserSession,
    priceBox.x + priceBox.width * 0.7,
    priceBox.x + priceBox.width * 0.3,
    priceBox.y + priceBox.height * 0.6,
  );
  await expect.poll(() => readViewRange(canvas)).not.toEqual(initial);
  await waitOutDoubleTapGap(page);

  const indicatorBox = (await indicatorCanvas.boundingBox())!;
  const centerX = indicatorBox.x + indicatorBox.width * 0.45;
  const centerY = indicatorBox.y + indicatorBox.height * 0.55;
  for (const x of [centerX - 40, centerX + 40]) {
    expect(await readElementClassAt(page, x, centerY)).toContain('chart-indicator-canvas');
  }
  await trustedTwoFingerTap(browserSession, centerX, centerY);
  await trustedTwoFingerTap(browserSession, centerX, centerY);
  await expect.poll(() => readViewRange(canvas)).toEqual(initial);
  await browserSession.detach();
});

test.describe('touch on a screen that also has a mouse', () => {
  // A touch laptop reports (hover: hover), so the media query cannot tell a tap from a mouse.
  test.use({ viewport: { width: 1280, height: 800 }, hasTouch: false, isMobile: false });

  test('a tapped button does not hold the bar open past 3s', async ({ page }) => {
    await openChart(page);

    const browserSession = await page.context().newCDPSession(page);
    const canvas = page.locator('.chart-canvas').first();
    const controls = page.getByRole('toolbar', { name: 'Chart navigation for pane 1' });
    const zoomIn = controls.getByRole('button', { name: 'Zoom in' });
    await expect(canvas).not.toHaveAttribute('data-candle-count', '0');
    expect(await page.evaluate(() => matchMedia('(hover: none)').matches)).toBe(false);

    const box = (await canvas.boundingBox())!;
    await trustedTap(browserSession, box.x + box.width * 0.45, box.y + box.height * 0.4);
    await expect(controls).toHaveCSS('opacity', '1');
    const before = await readViewRange(canvas);

    const shownBox = (await zoomIn.boundingBox())!;
    await trustedTap(
      browserSession,
      shownBox.x + shownBox.width / 2,
      shownBox.y + shownBox.height / 2,
    );
    const liftedAt = Date.now();
    await expect.poll(() => readViewRange(canvas)).not.toEqual(before);
    // The tap leaves :hover and focus on the button; neither may keep the bar up.
    expect(
      await zoomIn.evaluate((node) => node.matches(':hover') || node.matches(':focus')),
    ).toBe(true);
    await expect.poll(() => readOpacity(controls), { intervals: [50], timeout: 5000 }).toBe('0');
    expect(Date.now() - liftedAt).toBeGreaterThanOrEqual(NAVIGATION_CONTROLS_HIDE_DELAY_MS - 100);
    await expect(controls).toHaveCSS('pointer-events', 'none');

    // The mouse takes over again: the band reveals the bar as it always did.
    await page.locator('.chart-navigation-controls-trigger').first().hover({ force: true });
    await expect(controls).toHaveCSS('opacity', '1');
    await browserSession.detach();
  });
});
