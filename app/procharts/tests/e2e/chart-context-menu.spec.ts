import { expect, test, type Locator, type Page } from '@playwright/test';
import { TEST_ACCOUNT_LAYOUT_STORAGE_KEY } from './support/chart-layout-storage';

import { signInAsTestUser } from './support/session';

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

const installMocks = async (page: Page) => {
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

  await page.route((url) => url.pathname === '/api/binance', async (route) => {
    await route.fulfill({
      body: JSON.stringify(createMockKlines()),
      contentType: 'application/json',
      status: 200,
    });
  });

  await page.route((url) => url.pathname === '/api/binance/tickers', async (route) => {
    await route.fulfill({
      body: JSON.stringify({ tickers: [{ symbol: 'BTCUSDT', base: 'BTC', quote: 'USDT' }] }),
      contentType: 'application/json',
      status: 200,
    });
  });

  await page.route((url) => url.pathname === '/api/indicators', async (route) => {
    await route.fulfill({
      body: JSON.stringify({ indicators: [] }),
      contentType: 'application/json',
      status: 200,
    });
  });

  await page.route('**/rest/v1/**', async (route) => {
    await route.fulfill({ body: '[]', contentType: 'application/json', status: 200 });
  });

  await page.route('**/api/**', async (route) => {
    const pathname = new URL(route.request().url()).pathname;
    if (
      pathname === '/api/binance' ||
      pathname === '/api/binance/tickers' ||
      pathname === '/api/indicators'
    ) {
      return route.fallback();
    }
    await route.fulfill({ body: '[]', contentType: 'application/json', status: 200 });
  });
};

const getPriceCanvas = (page: Page, paneNumber = 1) =>
  page
    .locator(`canvas[aria-label*="chart pane ${paneNumber}"]:not(.chart-indicator-canvas)`)
    .first();

const openChartMenu = async (page: Page, paneNumber = 1) => {
  const canvas = getPriceCanvas(page, paneNumber);
  await expect(canvas).toBeVisible();
  await expect(canvas).toHaveAttribute('data-candle-count', /[1-9]\d*/);
  await expect
    .poll(async () => Number(await canvas.getAttribute('data-price-scale-base')))
    .toBeGreaterThan(0);
  const box = await canvas.boundingBox();
  expect(box).not.toBeNull();
  await canvas.click({
    button: 'right',
    position: {
      x: Math.min(box!.width * 0.62, box!.width - 80),
      y: Math.min(box!.height * 0.34, box!.height - 80),
    },
  });
  const menu = page.getByRole('menu', { name: /Chart actions for/ });
  await expect(menu).toBeVisible();
  return menu;
};

test.beforeEach(async ({ page }) => {
  await signInAsTestUser(page);
  await installMocks(page);
  await page.goto('/');
  await expect
    .poll(() =>
      page.evaluate(
        (storageKey) =>
          JSON.parse(window.localStorage.getItem(storageKey) ?? '{"layouts":[]}').layouts.length,
        TEST_ACCOUNT_LAYOUT_STORAGE_KEY,
      ),
    )
    .toBeGreaterThan(0);
});

test('main price canvas opens the TradingView chart menu and its template flyout', async ({ page }) => {
  let menu = await openChartMenu(page);

  const labels = await menu.getByRole('menuitem').allTextContents();
  expect(
    labels.map((label) =>
      label.replace(/\s+/g, ' ').replace(/([^\s])([⌥⌘⇧])/g, '$1 $2').trim(),
    ),
  ).toEqual([
    'Reset chart view ⌥ R',
    expect.stringMatching(/^Copy price -?\d/),
    'Paste ⌘ V',
    expect.stringMatching(/^Add alert on BTC\/USDT at -?\d/),
    expect.stringMatching(/^Sell 1 BTC\/USDT @ -?\d+.* (limit|stop) ⌥ ⇧ S$/),
    expect.stringMatching(/^Buy 1 BTC\/USDT @ -?\d+.* (limit|stop)$/),
    expect.stringMatching(/^Add order on BTC\/USDT at -?\d+.* ⇧ T$/),
    'Lock vertical cursor line by time',
    'Table view',
    'Object tree',
    'Chart template',
    expect.stringMatching(/^Remove \d+ drawings?$/),
    expect.stringMatching(/^Remove \d+ indicators?$/),
    'Settings...',
  ]);

  let templateTrigger = menu.getByRole('menuitem', { name: 'Chart template' });
  await expect(templateTrigger).toHaveAttribute('aria-haspopup', 'menu');
  await expect(templateTrigger).toHaveAttribute('aria-expanded', 'false');
  await templateTrigger.hover();
  let templateMenu = page.getByRole('menu', { name: 'Chart template actions' });
  await expect(templateMenu).toBeVisible();
  await expect(templateTrigger).toHaveAttribute('aria-expanded', 'true');
  await expect(templateMenu.getByRole('menuitem', { name: 'Save as...' })).toBeVisible();

  await templateTrigger.focus();
  await page.keyboard.press('ArrowRight');
  await expect(templateMenu.getByRole('menuitem', { name: 'Save as...' })).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(menu).toHaveCount(0);
  await expect(templateMenu).toHaveCount(0);
  await expect
    .poll(() =>
      page.evaluate(
        () => document.activeElement?.closest('[data-chart-context-menu="true"]') !== null,
      ),
    )
    .toBe(false);

  menu = await openChartMenu(page);
  templateTrigger = menu.getByRole('menuitem', { name: 'Chart template' });
  await templateTrigger.focus();
  await page.keyboard.press('ArrowRight');
  templateMenu = page.getByRole('menu', { name: 'Chart template actions' });
  await expect(templateMenu.getByRole('menuitem', { name: 'Save as...' })).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  await expect(menu).toHaveCount(0);
  await expect(templateMenu).toHaveCount(0);
});

test('chart menu actions use existing chart surfaces and dismiss outside', async ({ page }) => {
  let menu = await openChartMenu(page);
  const alertItem = menu.getByRole('menuitem', { name: /^Add alert on/ });
  const alertLabel = await alertItem.innerText();
  const clickedPrice = alertLabel.match(/ at ([\d,.]+)\.\.\./)?.[1]?.replaceAll(',', '');
  expect(clickedPrice).toBeTruthy();
  await alertItem.click();
  const alertDialog = page.getByRole('dialog');
  await expect(alertDialog).toHaveAccessibleName('Create alert on');
  await expect(alertDialog.getByLabel('Condition 1 comparator value')).toHaveValue(clickedPrice!);
  await alertDialog.getByRole('button', { name: 'Close alert editor' }).click();

  menu = await openChartMenu(page);
  await menu.getByRole('menuitem', { name: 'Object tree' }).click();
  await expect(page.getByRole('tab', { name: 'Object tree' })).toBeVisible();
  await expect(menu).toHaveCount(0);

  menu = await openChartMenu(page);
  await menu.getByRole('menuitem', { name: 'Settings...' }).click();
  const settings = page.getByRole('dialog', { name: 'Settings' });
  await expect(settings).toBeVisible();
  await expect(settings.getByRole('tab', { name: 'Status line' })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await settings.getByRole('button', { name: 'Close menu' }).click();

  menu = await openChartMenu(page);
  await page.locator('.chart-topbar').click({ position: { x: 8, y: 8 } });
  await expect(menu).toHaveCount(0);
});

test('indicator canvases never open the chart context menu', async ({ page }) => {
  await page.evaluate(
    ({ storageKey }) => {
      const storedLayoutState = JSON.parse(
        window.localStorage.getItem(storageKey) ?? '{"layouts":[],"activeId":null}',
      );
      const layouts = storedLayoutState.layouts;
      const activeLayoutId = storedLayoutState.activeId;
      const layout =
        layouts.find((candidate: { id?: string }) => candidate.id === activeLayoutId) ?? layouts[0];
      layout.indicators = [
        ...layout.indicators.filter(
          (indicator: { definitionId: string }) => indicator.definitionId !== 'rsi',
        ),
        {
          id: 'rsi-context-menu-test',
          definitionId: 'rsi',
          visible: true,
          settings: { period: 14, source: 'close', color: '#7e57c2' },
        },
      ];
      layout.updatedAt = Date.now();
      window.localStorage.setItem(storageKey, JSON.stringify({ layouts, activeId: layout.id }));
    },
    { storageKey: TEST_ACCOUNT_LAYOUT_STORAGE_KEY },
  );
  await page.reload();

  const indicatorCanvas = page.locator('.chart-indicator-canvas').first();
  await expect(indicatorCanvas).toBeVisible();
  const box = await indicatorCanvas.boundingBox();
  expect(box).not.toBeNull();
  await indicatorCanvas.click({
    button: 'right',
    position: { x: Math.max(20, box!.width / 2), y: Math.min(20, box!.height / 2) },
  });

  await expect(page.getByRole('menu', { name: /Chart actions for/ })).toHaveCount(0);
  await expect(indicatorCanvas).not.toHaveAttribute('data-drag-mode', /.+/);
});

test('removing pane indicators preserves shared indicators on sibling charts in one undo step', async ({
  page,
}) => {
  await page.evaluate(
    ({ storageKey }) => {
      const storedLayoutState = JSON.parse(
        window.localStorage.getItem(storageKey) ?? '{"layouts":[],"activeId":null}',
      );
      const layouts = storedLayoutState.layouts;
      const activeLayoutId = storedLayoutState.activeId;
      const layout =
        layouts.find((candidate: { id?: string }) => candidate.id === activeLayoutId) ?? layouts[0];
      if (!layout?.panes?.[0]) throw new Error('Expected the default chart layout.');
      layout.selectedLayoutId = '2-vertical';
      layout.panes = [layout.panes[0], structuredClone(layout.panes[0])];
      layout.indicators = [
        {
          id: 'shared-sma-context-menu-test',
          definitionId: 'sma',
          visible: true,
          settings: { period: 20, source: 'close', color: '#f5c84b' },
        },
        {
          id: 'shared-rsi-context-menu-test',
          definitionId: 'rsi',
          visible: true,
          settings: { period: 14, source: 'close', color: '#7e57c2' },
        },
      ];
      layout.updatedAt = Date.now();
      window.localStorage.setItem(storageKey, JSON.stringify({ layouts, activeId: layout.id }));
    },
    { storageKey: TEST_ACCOUNT_LAYOUT_STORAGE_KEY },
  );
  await page.reload();

  await expect(getPriceCanvas(page, 1)).toHaveAttribute('data-candle-count', /[1-9]\d*/);
  await expect(getPriceCanvas(page, 2)).toHaveAttribute('data-candle-count', /[1-9]\d*/);

  let menu = await openChartMenu(page, 1);
  await menu.getByRole('menuitem', { name: 'Remove 2 indicators' }).click();

  const undo = page
    .getByRole('group', { name: 'Chart history' })
    .getByRole('button', { name: /^Undo(?: |$)/ });
  await expect(undo).toHaveAccessibleName('Undo remove 2 indicators');

  menu = await openChartMenu(page, 1);
  await expect(menu.getByRole('menuitem', { name: 'Remove 0 indicators' })).toBeDisabled();
  await page.keyboard.press('Escape');

  menu = await openChartMenu(page, 2);
  await expect(menu.getByRole('menuitem', { name: 'Remove 2 indicators' })).toBeEnabled();
  await page.keyboard.press('Escape');

  await expect
    .poll(() =>
      page.evaluate(
        ({ storageKey }) => {
          const storedLayoutState = JSON.parse(
            window.localStorage.getItem(storageKey) ?? '{"layouts":[],"activeId":null}',
          );
          const layouts = storedLayoutState.layouts;
          const activeLayoutId = storedLayoutState.activeId;
          const layout =
            layouts.find((candidate: { id?: string }) => candidate.id === activeLayoutId) ??
            layouts[0];
          return layout?.indicators?.map(
            (indicator: { excludedPaneIndexes?: number[] }) => indicator.excludedPaneIndexes ?? [],
          );
        },
        { storageKey: TEST_ACCOUNT_LAYOUT_STORAGE_KEY },
      ),
    )
    .toEqual([[0], [0]]);

  await undo.click();
  await expect(undo).toBeDisabled();
  menu = await openChartMenu(page, 1);
  await expect(menu.getByRole('menuitem', { name: 'Remove 2 indicators' })).toBeEnabled();
  await page.keyboard.press('Escape');
});

test('empty price canvases cannot expose stale price actions', async ({ page }) => {
  await page.route((url) => url.pathname === '/api/binance', async (route) => {
    await route.fulfill({ body: '[]', contentType: 'application/json', status: 200 });
  });
  await page.reload();

  const canvas = getPriceCanvas(page);
  await expect(canvas).toBeVisible();
  await expect(canvas).toHaveAttribute('data-candle-count', '0');
  const box = await canvas.boundingBox();
  expect(box).not.toBeNull();
  await canvas.dispatchEvent('contextmenu', {
    bubbles: true,
    button: 2,
    clientX: box!.x + box!.width * 0.5,
    clientY: box!.y + box!.height * 0.35,
  });
  await expect(page.getByRole('menu', { name: /Chart actions for/ })).toHaveCount(0);
});

test('macOS control-click cannot start chart or drawing interactions before the menu opens', async ({
  page,
}) => {
  await page.addInitScript(() => {
    Object.defineProperty(window.navigator, 'platform', {
      configurable: true,
      value: 'MacIntel',
    });
  });
  await page.reload();

  const canvas = getPriceCanvas(page);
  await expect(canvas).toHaveAttribute('data-candle-count', /[1-9]\d*/);
  await page.getByRole('button', { name: 'Trendline drawing tool group' }).click();
  await page
    .getByRole('menu', { name: 'Trend line tools' })
    .getByRole('menuitemradio', { name: 'Trendline' })
    .click();
  await expect(canvas).toHaveAttribute('data-active-drawing-tool', 'trend-line');

  const box = await canvas.boundingBox();
  expect(box).not.toBeNull();
  for (const position of [
    { x: box!.x + box!.width * 0.3, y: box!.y + box!.height * 0.35 },
    { x: box!.x + box!.width * 0.6, y: box!.y + box!.height * 0.6 },
  ]) {
    await canvas.dispatchEvent('mousedown', {
      bubbles: true,
      button: 0,
      buttons: 1,
      clientX: position.x,
      clientY: position.y,
      ctrlKey: true,
    });
    await canvas.dispatchEvent('mouseup', {
      bubbles: true,
      button: 0,
      clientX: position.x,
      clientY: position.y,
      ctrlKey: true,
    });
  }

  await expect(canvas).toHaveAttribute('data-drawings-count', '0');
  await expect(canvas).toHaveAttribute('data-drag-mode', 'none');
  await expect
    .poll(() =>
      page.evaluate(
        () => JSON.parse(window.localStorage.getItem('procharting.drawings') ?? '[]').length,
      ),
    )
    .toBe(0);
});

const armTrendline = async (page: Page) => {
  const canvas = getPriceCanvas(page);
  await expect(canvas).toHaveAttribute('data-candle-count', /[1-9]\d*/);
  await page.getByRole('button', { name: 'Trendline drawing tool group' }).click();
  await page
    .getByRole('menu', { name: 'Trend line tools' })
    .getByRole('menuitemradio', { name: 'Trendline' })
    .click();
  await expect(canvas).toHaveAttribute('data-active-drawing-tool', 'trend-line');
};

test('keys typed in the chart menu, the price-scale menu and their flyouts stay there', async ({
  page,
}) => {
  const canvas = getPriceCanvas(page);
  // E is the chart's Extended line hotkey; R, Delete and Ctrl/Cmd+Z take the same path.
  const pressEIn = async (menu: Locator, focusedItem: Locator) => {
    await expect(focusedItem).toBeFocused();
    await page.keyboard.press('e');
    await expect(menu).toBeVisible();
    await expect(canvas).toHaveAttribute('data-active-drawing-tool', '');
  };

  const chartMenu = await openChartMenu(page);
  await pressEIn(chartMenu, chartMenu.getByRole('menuitem', { name: 'Reset chart view' }));
  // The Chart template flyout is a portal beside the menu, so its keys never reach the menu.
  await chartMenu.getByRole('menuitem', { name: 'Chart template' }).focus();
  await page.keyboard.press('ArrowRight');
  const templateMenu = page.getByRole('menu', { name: 'Chart template actions' });
  await pressEIn(templateMenu, templateMenu.getByRole('menuitem', { name: 'Save as...' }));
  await page.keyboard.press('Escape');
  await expect(chartMenu).toHaveCount(0);

  const scaleMenu = page.getByRole('menu', { name: 'Price scale settings for pane 1' });
  await page.getByRole('button', { name: 'Price scale settings' }).first().click();
  await pressEIn(scaleMenu, scaleMenu.getByRole('menuitemradio', { name: 'Regular', exact: true }));
  // The Labels flyout is portalled too, but it is the menu's React child: its keys reach the
  // menu's handler.
  await scaleMenu.getByRole('menuitem', { name: 'Labels', exact: true }).focus();
  await page.keyboard.press('ArrowRight');
  const labelsMenu = page.getByRole('menu', { name: 'Price scale labels' });
  await pressEIn(
    labelsMenu,
    labelsMenu.getByRole('menuitemcheckbox', { name: 'Symbol name label', exact: true }),
  );
});

test('Escape closes the price-scale menu through the dismiss stack and keeps the drawing tool', async ({
  page,
}) => {
  const canvas = getPriceCanvas(page);
  await armTrendline(page);
  const gear = page.getByRole('button', { name: 'Price scale settings' }).first();
  const scaleMenu = page.getByRole('menu', { name: 'Price scale settings for pane 1' });
  const checkedMode = scaleMenu.getByRole('menuitemradio', { name: 'Regular', exact: true });
  const labelsItem = scaleMenu.getByRole('menuitem', { name: 'Labels', exact: true });
  const labelsMenu = page.getByRole('menu', { name: 'Price scale labels' });

  // A flyout's Escape steps back to its row; the menu stays open.
  await gear.click();
  await expect(checkedMode).toBeFocused();
  await labelsItem.focus();
  await page.keyboard.press('ArrowRight');
  await expect(
    labelsMenu.getByRole('menuitemcheckbox', { name: 'Symbol name label', exact: true }),
  ).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(labelsMenu).toHaveCount(0);
  await expect(labelsItem).toBeFocused();
  await expect(canvas).toHaveAttribute('data-active-drawing-tool', 'trend-line');

  // The menu's only Escape is the dismiss stack's popup layer, with focus on a row or on the
  // page, so the workspace's sweep (which disarms the tool) does not run.
  await page.keyboard.press('Escape');
  await expect(scaleMenu).toHaveCount(0);
  await expect(gear).toBeFocused();
  await expect(canvas).toHaveAttribute('data-active-drawing-tool', 'trend-line');
  await gear.click();
  await expect(checkedMode).toBeFocused();
  await page.evaluate(() => {
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
  });
  await page.keyboard.press('Escape');
  await expect(scaleMenu).toHaveCount(0);
  await expect(canvas).toHaveAttribute('data-active-drawing-tool', 'trend-line');
});

test('a modal backdrop covers the price-scale gear', async ({ page }) => {
  await expect(getPriceCanvas(page)).toHaveAttribute('data-candle-count', /[1-9]\d*/);
  await page.getByRole('button', { name: 'Bar replay' }).click();
  await page.locator('.replay-bar').getByRole('button', { name: 'Select starting point' }).click();
  await page.getByRole('menuitemradio', { name: 'Date…' }).click();
  await expect(page.getByRole('dialog', { name: 'Select date' })).toBeVisible();
  const box = await page.getByRole('button', { name: 'Price scale settings' }).first().boundingBox();
  if (!box) throw new Error('The price-scale gear has no box.');
  // The gear's centre is its icon, an SVG element, whose className is not a string.
  const topmostClasses = await page.evaluate(
    ([x, y]) => document.elementFromPoint(x, y)?.getAttribute('class')?.split(/\s+/) ?? [],
    [box.x + box.width / 2, box.y + box.height / 2],
  );
  expect(topmostClasses).toContain('header-modal-backdrop');
});
