import { expect, test, type Locator, type Page } from '@playwright/test';
import {
  TEST_ACCOUNT_LAYOUT_STORAGE_KEY,
  waitForStoredAccountLayout,
} from './support/chart-layout-storage';

import { E2E_BASE_URL, signInAsTestUser } from './support/session';

const COLLAPSED_PANE_ROW_PX_FOR_E2E = 32;

/**
 * Dragging the RSI/MACD pane divider used to be forgotten on every refresh: the stack
 * percentages lived only in React state. They now ride along in the saved layout snapshot
 * and sync to the account, so these specs cover both halves — the refresh, and the
 * "same account, different machine" case where the browser has no local layouts at all.
 */

interface ChartLayoutSnapshot {
  panes?: Array<{
    paneStackPercents?: number[];
    paneStackState?: {
      priceRowIndex?: number;
      collapsedIndicatorIndexes?: number[];
      maximizedRow?: 'price' | number | null;
    };
  }>;
}

interface ChartLayoutRow {
  client_id: string;
  name: string;
  snapshot: ChartLayoutSnapshot;
  schema_version: number;
  is_autosave: boolean;
  deleted_at: string | null;
}

interface FakeLayoutServer {
  rows: ChartLayoutRow[];
  upserts: ChartLayoutRow[][];
}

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

const installAppMocks = async (page: Page, server: FakeLayoutServer) => {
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

  // Keep the sync hermetic: without this the browser client's `/rest/v1/*` calls would
  // fall through the app's Supabase proxy rewrite to a real local stack.
  await page.route(
    (url) => url.pathname === '/rest/v1/chart_layouts',
    async (route) => {
      const request = route.request();

      if (request.method() === 'GET') {
        await route.fulfill({ body: JSON.stringify(server.rows), contentType: 'application/json', status: 200 });
        return;
      }

      if (request.method() === 'POST') {
        const body = JSON.parse(request.postData() ?? '[]') as ChartLayoutRow[];
        server.upserts.push(body);
        for (const row of body) {
          server.rows = [...server.rows.filter((existing) => existing.client_id !== row.client_id), row];
        }
        await route.fulfill({ body: '[]', contentType: 'application/json', status: 200 });
        return;
      }

      // PATCH clears the previous active marker.
      await route.fulfill({ body: '', status: 204 });
    },
  );

  await page.route(
    (url) => url.pathname === '/api/binance',
    async (route) => {
      await route.fulfill({ body: JSON.stringify(createMockKlines()), contentType: 'application/json', status: 200 });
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

const priceAndOscillatorRows = (page: Page) => page.locator('.chart-pane-row');

const waitForOscillatorPanes = async (page: Page) => {
  await expect(page.locator('.chart-indicator-pane-row')).toHaveCount(2);
  await expect(page.locator('.chart-pane-resize-handle')).toHaveCount(2);
};

const readStackTemplate = (page: Page) =>
  page.evaluate(() => document.querySelector<HTMLElement>('.chart-pane-stack')?.style.gridTemplateRows ?? '');

const getVisualRowIds = (page: Page) =>
  page.locator('.chart-pane-row').evaluateAll((rows) =>
    rows
      .map((row) => ({
        id: row.getAttribute('data-pane-row') ?? '',
        top: row.getBoundingClientRect().top,
      }))
      .filter((row) => getComputedStyle(document.querySelector(`[data-pane-row="${row.id}"]`)!).visibility !== 'hidden')
      .sort((left, right) => left.top - right.top)
      .map((row) => row.id),
  );

const hoverPaneRow = async (row: ReturnType<Page['locator']>) => {
  const box = await row.boundingBox();
  expect(box).not.toBeNull();
  await row.hover({ position: { x: box!.width * 0.65, y: Math.min(10, box!.height / 2) } });
};

const expectPaneControls = async (
  row: ReturnType<Page['locator']>,
  expectedTitles: string[],
) => {
  await hoverPaneRow(row);
  const controls = row.getByRole('toolbar', { name: 'Pane controls' });
  await expect(controls).toBeVisible();
  expect(
    await controls
      .getByRole('button')
      .evaluateAll((buttons) => buttons.map((button) => button.getAttribute('aria-label'))),
  ).toEqual(expectedTitles);
};

const parseSrgb = (color: string): [number, number, number] => {
  const channels = color
    .match(/-?(?:\d+\.?\d*|\.\d+)/g)
    ?.slice(0, 3)
    .map(Number);
  if (!channels || channels.length !== 3) {
    throw new Error(`Unsupported computed color: ${color}`);
  }

  const scale = color.startsWith('color(srgb') ? 1 : 255;
  return [channels[0]! / scale, channels[1]! / scale, channels[2]! / scale];
};

const getContrastRatio = (foreground: string, background: string) => {
  const getLuminance = (color: string) => {
    const [red, green, blue] = parseSrgb(color).map((channel) =>
      channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4,
    );
    return 0.2126 * red! + 0.7152 * green! + 0.0722 * blue!;
  };

  const foregroundLuminance = getLuminance(foreground);
  const backgroundLuminance = getLuminance(background);
  return (
    (Math.max(foregroundLuminance, backgroundLuminance) + 0.05) /
    (Math.min(foregroundLuminance, backgroundLuminance) + 0.05)
  );
};

const expectPaneRestoreGlyphContrast = async (row: ReturnType<Page['locator']>) => {
  await hoverPaneRow(row);
  const restoreButton = row.getByRole('button', { name: 'Restore pane' });
  const expectRenderedContrast = async () => {
    const colors = await restoreButton.evaluate((button) => {
      const buttonStyle = getComputedStyle(button);
      const iconPath = button.querySelector<SVGPathElement>('path');
      if (!iconPath) throw new Error('Restore pane button is missing its icon path.');
      const iconStyle = getComputedStyle(iconPath);

      return {
        background: buttonStyle.backgroundColor,
        foreground: buttonStyle.color,
        icon: iconStyle.fill === 'none' ? iconStyle.stroke : iconStyle.fill,
      };
    });

    expect(colors.background).not.toBe('rgba(0, 0, 0, 0)');
    expect(colors.icon).toBe(colors.foreground);
    expect(getContrastRatio(colors.foreground, colors.background)).toBeGreaterThanOrEqual(3);
  };

  await expectRenderedContrast();
  await restoreButton.hover();
  await expectRenderedContrast();
};

const dragResizeHandle = async (page: Page, handleIndex: number, distance: number) => {
  const handle = page.locator('.chart-pane-resize-handle').nth(handleIndex);
  const box = await handle.boundingBox();
  expect(box).not.toBeNull();

  const x = box!.x + box!.width / 2;
  const y = box!.y + box!.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  for (let step = 1; step <= 6; step += 1) {
    await page.mouse.move(x, y + (distance * step) / 6);
  }
  await page.mouse.up();
};

/**
 * Adds RSI and MACD to the layout the app seeds on first run, so the chart comes back with
 * two oscillator panes. Written straight into the saved layout because the indicator picker
 * is a separate surface with its own coverage.
 */
const addOscillatorIndicators = async (page: Page) => {
  await page.evaluate(
    ({ storageKey }) => {
      const storedLayoutState = JSON.parse(
        window.localStorage.getItem(storageKey) ?? '{"layouts":[],"activeId":null}',
      );
      const layouts = storedLayoutState.layouts;
      const layout = layouts[0];
      layout.indicators = [
        ...layout.indicators.filter(
          (indicator: { definitionId: string }) =>
            indicator.definitionId !== 'rsi' && indicator.definitionId !== 'macd',
        ),
        {
          id: 'rsi-seed',
          definitionId: 'rsi',
          visible: true,
          settings: { period: 14, source: 'close', color: '#7e57c2' },
        },
        {
          id: 'macd-seed',
          definitionId: 'macd',
          visible: true,
          settings: {
            fastPeriod: 12,
            slowPeriod: 26,
            signalPeriod: 9,
            source: 'close',
            color: '#2962ff',
          },
        },
      ];
      layout.updatedAt = Date.now();
      window.localStorage.setItem(
        storageKey,
        JSON.stringify({ layouts, activeId: storedLayoutState.activeId }),
      );
    },
    { storageKey: TEST_ACCOUNT_LAYOUT_STORAGE_KEY },
  );
  await page.reload();
  await waitForOscillatorPanes(page);
};

/** Seeds one visible lower-pane indicator and no rows in the price indicator legend. */
const addOscillatorOnlyIndicator = async (page: Page) => {
  await page.evaluate(
    ({ storageKey }) => {
      const storedLayoutState = JSON.parse(
        window.localStorage.getItem(storageKey) ?? '{"layouts":[],"activeId":null}',
      );
      const layouts = storedLayoutState.layouts;
      const layout = layouts[0];
      layout.indicators = [
        {
          id: 'rsi-only-seed',
          definitionId: 'rsi',
          visible: true,
          settings: { period: 14, source: 'close', color: '#7e57c2' },
        },
      ];
      layout.updatedAt = Date.now();
      window.localStorage.setItem(
        storageKey,
        JSON.stringify({ layouts, activeId: storedLayoutState.activeId }),
      );
    },
    { storageKey: TEST_ACCOUNT_LAYOUT_STORAGE_KEY },
  );
  await page.reload();
  await expect(page.locator('.chart-indicator-pane-row')).toHaveCount(1);
};

/** Leaves only Volume while the legend is configured to show inputs that Volume does not have. */
const addInputlessPriceIndicatorWithInputsOnlyLegend = async (page: Page) => {
  await page.evaluate(
    ({ storageKey }) => {
      const storedLayoutState = JSON.parse(
        window.localStorage.getItem(storageKey) ?? '{"layouts":[],"activeId":null}',
      );
      const layouts = storedLayoutState.layouts;
      const layout = layouts[0];
      const volumeIndicator = layout.indicators.find(
        (indicator: { definitionId: string }) => indicator.definitionId === 'volume',
      );
      if (!volumeIndicator) throw new Error('Expected the default layout to contain Volume.');

      layout.indicators = [volumeIndicator];
      layout.chartSettings = {
        ...layout.chartSettings,
        showIndicatorLegend: false,
        showIndicatorLegendTitles: false,
        showIndicatorLegendInputs: true,
      };
      layout.updatedAt = Date.now();
      window.localStorage.setItem(
        storageKey,
        JSON.stringify({ layouts, activeId: storedLayoutState.activeId }),
      );
    },
    { storageKey: TEST_ACCOUNT_LAYOUT_STORAGE_KEY },
  );
  await page.reload();
  await expect(page.getByRole('button', { name: 'Indicators, 1 active' })).toBeVisible();
};

/** Seeds `count` price overlays without adding lower panes, so every row lands in the price stack. */
const addPriceIndicators = async (page: Page, count: number) => {
  await page.evaluate(
    ({ storageKey, value: total }) => {
      const storedLayoutState = JSON.parse(
        window.localStorage.getItem(storageKey) ?? '{"layouts":[],"activeId":null}',
      );
      const layouts = storedLayoutState.layouts;
      const layout = layouts[0];
      layout.indicators = Array.from({ length: total }, (_unused, index) => ({
        id: `legend-sma-${index}`,
        definitionId: 'sma',
        visible: true,
        settings: {
          period: 10 + index * 3,
          source: 'close',
          color: '#f5c84b',
        },
      }));
      layout.updatedAt = Date.now();
      window.localStorage.setItem(
        storageKey,
        JSON.stringify({ layouts, activeId: storedLayoutState.activeId }),
      );
    },
    { storageKey: TEST_ACCOUNT_LAYOUT_STORAGE_KEY, value: count },
  );
  await page.reload();
  await expect(page.locator('#price-indicator-legend-0 .indicator-legend-row')).toHaveCount(count);
};

/** Rows whose box escapes the stack's visible box — the half-drawn legend row this fixes. */
const countClippedLegendRows = (priceLegend: Locator) =>
  priceLegend.evaluate((element) => {
    const stackBottom = element.getBoundingClientRect().bottom;
    return Array.from(element.querySelectorAll('.indicator-legend-row')).filter(
      (row) => row.getBoundingClientRect().bottom > stackBottom + 0.5,
    ).length;
  });

const measureLegendFit = (priceLegend: Locator) =>
  priceLegend.evaluate((element) => ({
    clientHeight: element.clientHeight,
    scrollHeight: element.scrollHeight,
    scrollbarWidth: window.getComputedStyle(element).scrollbarWidth,
  }));

/** Drags the first divider down, which grows the price pane and shrinks the RSI pane. */
const shrinkRsiPane = async (page: Page, distance = 60) => {
  const handle = page.locator('.chart-pane-resize-handle').first();
  const box = await handle.boundingBox();
  expect(box).not.toBeNull();

  const x = box!.x + box!.width / 2;
  const y = box!.y + box!.height / 2;

  await page.mouse.move(x, y);
  await page.mouse.down();
  // Several steps so the window `pointermove` listener actually runs.
  for (let step = 1; step <= 6; step += 1) {
    await page.mouse.move(x, y + (distance * step) / 6);
  }
  await page.mouse.up();
};

const openApp = async (page: Page, server: FakeLayoutServer) => {
  await installAppMocks(page, server);
  await signInAsTestUser(page);
  await page.goto('/');
  // Generous: the first spec of a run pays for Next dev cold-compiling the chart page.
  await expect(page.getByRole('button', { name: 'Trade', exact: true })).toBeVisible({ timeout: 60_000 });
  await waitForStoredAccountLayout(page);
};

test.describe('indicator pane sizes', () => {
  /**
   * The desktop half of the touch legend work (design/DESIGN.md § Legends): a hover
   * pointer must keep the compact row and all four inline actions, and its menu must be
   * painted rather than clipped away by the stack's own `overflow-y: auto` — which is
   * what swallowed the menu of every row past the middle of a tall stack.
   */
  test('a hover pointer keeps the four inline actions and an unclipped menu', async ({ page }) => {
    const server: FakeLayoutServer = { rows: [], upserts: [] };
    await openApp(page, server);
    await addPriceIndicators(page, 9);

    const geometry = await page.evaluate(() => {
      const main = document.querySelector<HTMLElement>('.indicator-legend-main')!;
      const style = getComputedStyle(main);
      return {
        hoverNone: window.matchMedia('(hover: none)').matches,
        // Layout-transparent on a mouse, so the row is laid out as it always was.
        contentDisplay: getComputedStyle(
          document.querySelector<HTMLElement>('.indicator-legend-content')!,
        ).display,
        minHeight: style.minHeight,
        padding: style.padding,
        gap: style.gap,
        actionsAtRest: getComputedStyle(
          document.querySelector<HTMLElement>('.indicator-legend-actions')!,
        ).opacity,
      };
    });
    expect(geometry.hoverNone).toBe(false);
    expect(geometry.contentDisplay).toBe('contents');
    expect(geometry.minHeight).toBe('22px');
    expect(geometry.padding).toBe('1px 4px 1px 5px');
    expect(geometry.gap).toBe('5px');
    expect(geometry.actionsAtRest).toBe('0');

    // The eighth of nine rows: low enough that an absolutely positioned menu fell
    // outside the stack's box.
    const row = page.locator('#price-indicator-legend-0 .indicator-legend-row').nth(7);
    await row.hover();
    expect(
      await row
        .locator('.legend-action-button')
        .evaluateAll((buttons) =>
          buttons.filter((button) => getComputedStyle(button).display !== 'none').length,
        ),
    ).toBe(4);

    await row.getByRole('button', { name: /More actions/ }).click();
    // Not `row.getByRole`: the menu is portalled to the chart root, away from its row.
    const menu = page.getByRole('menu', { name: /actions$/ });
    await expect(menu).toBeVisible();
    // The touch-only entries stay out of a mouse's menu — and out of its a11y tree.
    // The rows are SMAs, which follow a what-if scenario, so the menu offers one.
    expect(await menu.getByRole('menuitem').allInnerTexts()).toEqual([
      'Add to favorites',
      'What-if candles',
      'Duplicate',
      'Move up',
      'Move down',
    ]);
    const painted = await menu.evaluate((element) => {
      const rect = element.getBoundingClientRect();
      return element.contains(
        document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2),
      );
    });
    expect(painted).toBe(true);
  });

  test('nine price indicators stay fully visible and collapse beside the logo', async ({ page }) => {
    const server: FakeLayoutServer = { rows: [], upserts: [] };
    await openApp(page, server);
    await addPriceIndicators(page, 9);

    const priceLegend = page.getByLabel('Price indicators pane 1');
    const legendRows = priceLegend.locator('.indicator-legend-row');
    const toggle = page.locator('.indicator-legend-toggle');
    const priceCanvas = page.locator('.chart-price-pane-row > canvas').first();

    await expect(priceLegend).toBeVisible();
    await expect(legendRows).toHaveCount(9);
    await expect(toggle).toHaveAccessibleName('Collapse indicator legend');
    await expect(toggle).toHaveAttribute('aria-expanded', 'true');
    await expect(toggle.locator('.lucide-chevron-up')).toHaveCount(1);

    // The stack is capped by its pane, which is far taller than nine rows: nothing scrolls
    // and — the bug this pins — no row is drawn half-height at the bottom edge.
    const fit = await measureLegendFit(priceLegend);
    expect(fit.scrollHeight).toBeLessThanOrEqual(fit.clientHeight + 1);
    expect(fit.scrollbarWidth).toBe('none');
    expect(await countClippedLegendRows(priceLegend)).toBe(0);
    await expect(legendRows.last()).toBeVisible();

    const toggleBoxBeforeHover = await toggle.boundingBox();
    expect(toggleBoxBeforeHover).not.toBeNull();
    await legendRows.first().hover();
    await expect(legendRows.first().locator('.indicator-legend-actions')).toBeVisible();
    const toggleBoxAfterHover = await toggle.boundingBox();
    expect(toggleBoxAfterHover).not.toBeNull();
    expect(Math.abs(toggleBoxAfterHover!.x - toggleBoxBeforeHover!.x)).toBeLessThan(1);
    expect(Math.abs(toggleBoxAfterHover!.y - toggleBoxBeforeHover!.y)).toBeLessThan(1);

    await toggle.click({ button: 'right' });
    await expect(page.getByRole('menu', { name: 'Legend settings pane 1' })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('menu', { name: 'Legend settings pane 1' })).toHaveCount(0);

    const canvasBeforeCollapse = await priceCanvas.evaluate((element) =>
      (element as HTMLCanvasElement).toDataURL(),
    );
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await expect(toggle).toHaveAccessibleName('Expand indicator legend');
    await expect(toggle.locator('.lucide-chevron-down')).toHaveCount(1);
    await expect(priceLegend).toBeHidden();
    await expect(page.getByRole('button', { name: 'Indicators, 9 active' })).toBeVisible();
    expect(
      await priceCanvas.evaluate((element) => (element as HTMLCanvasElement).toDataURL()),
    ).toBe(canvasBeforeCollapse);

    await toggle.click();
    await expect(toggle).toHaveAccessibleName('Collapse indicator legend');
    await expect(toggle).toHaveAttribute('aria-expanded', 'true');
    await expect(priceLegend).toBeVisible();
    await expect(legendRows).toHaveCount(9);
  });

  test('twelve price indicators stay fully visible on a large screen', async ({ page }) => {
    const server: FakeLayoutServer = { rows: [], upserts: [] };
    await page.setViewportSize({ width: 1920, height: 1080 });
    await openApp(page, server);
    await addPriceIndicators(page, 12);

    const priceLegend = page.getByLabel('Price indicators pane 1');
    const legendRows = priceLegend.locator('.indicator-legend-row');

    await expect(priceLegend).toBeVisible();
    await expect(page.locator('.indicator-legend-toggle')).toHaveAttribute('aria-expanded', 'true');
    const fit = await measureLegendFit(priceLegend);
    expect(fit.scrollHeight).toBeLessThanOrEqual(fit.clientHeight + 1);
    expect(await countClippedLegendRows(priceLegend)).toBe(0);
    await expect(legendRows.last()).toBeVisible();
    // The stack still ends inside its own pane rather than running past the price scale.
    const spill = await priceLegend.evaluate((element) => {
      const pane = element.parentElement!.getBoundingClientRect();
      return element.getBoundingClientRect().bottom - pane.bottom;
    });
    expect(spill).toBeLessThan(0);
  });

  test('a price legend too long for its pane starts minimized', async ({ page }) => {
    const server: FakeLayoutServer = { rows: [], upserts: [] };
    await openApp(page, server);
    // Far more rows than any pane can hold, so the automatic fit decision has to minimize.
    await addPriceIndicators(page, 40);

    const priceLegend = page.getByLabel('Price indicators pane 1');
    const toggle = page.locator('.indicator-legend-toggle');

    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await expect(toggle).toHaveAccessibleName('Expand indicator legend');
    await expect(priceLegend).toBeHidden();

    // Minimizing is only the default: the chevron still opens it, and it scrolls from there.
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-expanded', 'true');
    await expect(priceLegend).toBeVisible();
    const overflow = await measureLegendFit(priceLegend);
    expect(overflow.scrollHeight).toBeGreaterThan(overflow.clientHeight);
    expect(overflow.scrollbarWidth).toBe('none');
    await priceLegend.evaluate((element) => {
      element.scrollTop = element.scrollHeight;
    });
    expect(await priceLegend.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);

    // The user's choice outranks the measurement: resizing must not re-minimize it.
    await page.setViewportSize({ width: 1280, height: 640 });
    await expect(priceLegend).toBeVisible();
    await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  });

  test('oscillator-only layout does not show a price legend toggle', async ({ page }) => {
    const server: FakeLayoutServer = { rows: [], upserts: [] };
    await openApp(page, server);
    await addOscillatorOnlyIndicator(page);

    await expect(page.locator('.indicator-legend-toggle')).toHaveCount(0);
    await expect(page.getByLabel('Price indicators pane 1')).toHaveCount(0);
    await expect(page.getByLabel('Relative Strength Index pane 1')).toBeVisible();
  });

  test('an idle oscillator settles its legend renders and still responds to pointer input', async ({
    page,
  }) => {
    // All market/session traffic is mocked; no live update can account for repeated renders.
    await page.route(
      (url) => url.origin !== E2E_BASE_URL,
      (route) => route.abort(),
    );
    await page.route('**/api/**', (route) => route.fulfill({ status: 404, body: '{}' }));
    const server: FakeLayoutServer = { rows: [], upserts: [] };
    await openApp(page, server);
    await addOscillatorOnlyIndicator(page);
    await expect(page.getByLabel('Relative Strength Index pane 1')).toBeVisible();
    const readVersion = () =>
      page.locator('.chart-stage').getAttribute('data-legend-version').then(Number);
    const expectSettled = async () => {
      await expect
        .poll(
          async () => {
            const before = await readVersion();
            await page.waitForTimeout(400);
            return (await readVersion()) - before;
          },
          { timeout: 5000 },
        )
        .toBeLessThanOrEqual(2);
    };
    await page.mouse.move(0, 0);
    await expectSettled();
    const beforePointer = await readVersion();
    const chart = page.locator('canvas[aria-label*="chart pane"]').first();
    const bounds = await chart.boundingBox();
    if (!bounds) throw new Error('Price canvas has no visible bounds.');
    await chart.hover({ position: { x: bounds.width * 0.5, y: bounds.height * 0.6 } });
    await expect.poll(readVersion).toBeGreaterThan(beforePointer);
    await page.mouse.move(0, 0);
    await expectSettled();
  });

  test('inputs-only setting does not show a toggle for an empty price legend', async ({ page }) => {
    const server: FakeLayoutServer = { rows: [], upserts: [] };
    await openApp(page, server);
    await addInputlessPriceIndicatorWithInputsOnlyLegend(page);

    await expect(page.locator('.indicator-legend-toggle')).toHaveCount(0);
    await expect(page.getByLabel('Price indicators pane 1')).toHaveCount(0);
    await expect(page.locator('.indicator-legend-row')).toHaveCount(0);
  });

  test('sixteen mixed-timeframe panes remain idle with Volume and RSI', async ({
    page,
  }, testInfo) => {
    test.setTimeout(60_000);
    const intervals = ['1m', '5m', '15m', '30m', '1h', '4h', '8h', '12h', '1d', '1w', '1M'];
    const minutes = [1, 5, 15, 30, 60, 240, 480, 720, 1440, 10080];
    await page.setViewportSize({ width: 1920, height: 1080 });
    await page.route(
      (url) => url.origin !== E2E_BASE_URL,
      (route) => route.abort(),
    );
    await page.route('**/api/**', (route) => route.fulfill({ status: 404, body: '{}' }));
    await openApp(page, { rows: [], upserts: [] });
    await page.route(
      (url) => url.pathname === '/api/binance',
      (route) => {
        const interval = new URL(route.request().url()).searchParams.get('interval') ?? '1m';
        const step = (minutes[intervals.indexOf(interval)] ?? 1) * 60_000;
        const bars = createMockKlines().map((bar, index) => [
          interval === '1M'
            ? Date.UTC(2026, 8 - (239 - index), 1)
            : Date.UTC(2026, 8, 7) - (239 - index) * step,
          ...bar.slice(1),
        ]);
        return route.fulfill({ json: bars, headers: { 'X-Candle-Confirmed': 'true' } });
      },
    );
    await page.evaluate(
      ({ storageKey, timeframes }) => {
        const saved = JSON.parse(window.localStorage.getItem(storageKey) ?? '{}');
        const layout = saved.layouts[0];
        const volume = layout.indicators.find(
          (indicator: { definitionId: string }) => indicator.definitionId === 'volume',
        );
        if (!volume) throw new Error('Volume fixture is missing.');
        layout.selectedLayoutId = '16-4x4';
        layout.layoutSync = { ...layout.layoutSync, interval: false, crosshair: true };
        layout.panes = Array.from({ length: 16 }, (_, index) => ({
          ...layout.panes[0],
          timeframe: timeframes[index % timeframes.length],
        }));
        layout.indicators = [
          { ...volume, paneIndex: 0 },
          {
            id: 'render-control-rsi',
            definitionId: 'rsi',
            visible: true,
            paneIndex: 0,
            settings: { period: 14, source: 'close', color: '#7e57c2' },
          },
        ];
        layout.updatedAt = Date.now();
        window.localStorage.setItem(storageKey, JSON.stringify(saved));
      },
      { storageKey: TEST_ACCOUNT_LAYOUT_STORAGE_KEY, timeframes: intervals },
    );
    await page.reload();
    const canvases = page.locator('canvas[aria-label*="chart pane"]');
    await expect(canvases).toHaveCount(16);
    await expect(page.getByLabel('Relative Strength Index pane 1')).toBeVisible();
    await expect
      .poll(() =>
        canvases.evaluateAll((nodes) =>
          nodes.every(
            (node) => node instanceof HTMLCanvasElement && Number(node.dataset.loadedCandles) > 0,
          ),
        ),
      )
      .toBe(true);
    const legends = await page
      .locator('[aria-label*="OHLC legend pane"]')
      .evaluateAll((nodes) => nodes.map((node) => node.getAttribute('aria-label')));
    expect(new Set(legends.map((label) => label?.split(' OHLC')[0])).size).toBe(11);
    const cdp = await page.context().newCDPSession(page);
    const runtimeErrors: string[] = [];
    await cdp.send('Performance.enable');
    await cdp.send('Runtime.enable');
    cdp.on('Runtime.exceptionThrown', ({ exceptionDetails }) =>
      runtimeErrors.push(exceptionDetails.text),
    );
    const readMetrics = async () => {
      const { metrics } = await cdp.send('Performance.getMetrics');
      const task = metrics.find((metric) => metric.name === 'TaskDuration');
      if (!task) throw new Error('CDP TaskDuration is unavailable.');
      return {
        task: task.value,
        legend: Number(await page.locator('.chart-stage').getAttribute('data-legend-version')),
        at: Date.now(),
      };
    };
    await page.mouse.move(0, 0);
    await page.waitForTimeout(800);
    const beforeIdle = await readMetrics();
    await page.waitForTimeout(2000);
    const afterIdle = await readMetrics();
    if (process.env.PROCHARTS_RENDER_CONTROL_SCREENSHOT) {
      await page.screenshot({ path: process.env.PROCHARTS_RENDER_CONTROL_SCREENSHOT });
    }
    const bounds = await canvases.first().boundingBox();
    if (!bounds) throw new Error('Price canvas has no visible bounds.');
    const beforeInteraction = await readMetrics();
    while (Date.now() - beforeInteraction.at < 2000) {
      await page.mouse.move(bounds.x + bounds.width * 0.3, bounds.y + bounds.height * 0.6, {
        steps: 3,
      });
      await page.mouse.move(bounds.x + bounds.width * 0.7, bounds.y + bounds.height * 0.6, {
        steps: 3,
      });
      await page.mouse.wheel(0, -30);
      await page.mouse.wheel(0, 30);
    }
    const afterInteraction = await readMetrics();
    const summarize = (before: typeof beforeIdle, after: typeof beforeIdle) => ({
      elapsedMs: after.at - before.at,
      taskSeconds: after.task - before.task,
      mainThreadBusyPercent: (100000 * (after.task - before.task)) / (after.at - before.at),
      legendRenders: after.legend - before.legend,
    });
    const evidence = {
      panes: 16,
      intervals,
      legends,
      indicators: 'Volume and RSI on pane 1',
      viewport: page.viewportSize(),
      idle: summarize(beforeIdle, afterIdle),
      interaction: summarize(beforeInteraction, afterInteraction),
      runtimeErrors,
    };
    const body = JSON.stringify(evidence, null, 2);
    await testInfo.attach('rendering-control', { body, contentType: 'application/json' });
    if (process.env.PROCHARTS_RENDER_CONTROL_OUTPUT) {
      const { writeFile } = await import('node:fs/promises');
      await writeFile(process.env.PROCHARTS_RENDER_CONTROL_OUTPUT, body + '\n');
    }
    await cdp.detach();
    expect(runtimeErrors).toEqual([]);
    expect(evidence.idle.legendRenders).toBeLessThanOrEqual(2);
    expect(evidence.interaction.legendRenders).toBeGreaterThan(0);
  });

  test('pane hover controls match TradingView and follow visual row order', async ({ page }) => {
    const server: FakeLayoutServer = { rows: [], upserts: [] };
    await openApp(page, server);
    await addOscillatorIndicators(page);

    const priceRow = page.locator('[data-pane-row="price"]');
    const rsiId = await page.locator('.chart-indicator-pane-row').nth(0).getAttribute('data-indicator-id');
    const macdId = await page.locator('.chart-indicator-pane-row').nth(1).getAttribute('data-indicator-id');
    expect(rsiId).toBeTruthy();
    expect(macdId).toBeTruthy();
    const rsiRow = page.locator(`[data-indicator-id="${rsiId}"]`);
    const macdRow = page.locator(`[data-indicator-id="${macdId}"]`);

    expect(await getVisualRowIds(page)).toEqual(['price', rsiId, macdId]);
    await expectPaneControls(priceRow, ['Move pane down', 'Maximize pane']);
    await expectPaneControls(rsiRow, [
      'Move pane up',
      'Move pane down',
      'Delete pane',
      'Collapse pane',
      'Maximize pane',
    ]);
    await expectPaneControls(macdRow, [
      'Move pane up',
      'Delete pane',
      'Collapse pane',
      'Maximize pane',
    ]);
    await expect(macdRow).toHaveAttribute('data-time-scale-owner', 'true');

    const collapseButton = rsiRow.getByRole('button', { name: 'Collapse pane' });
    const collapseButtonBox = await collapseButton.boundingBox();
    expect(Math.round(collapseButtonBox!.width)).toBe(26);
    expect(Math.round(collapseButtonBox!.height)).toBe(26);
    await hoverPaneRow(rsiRow);
    await collapseButton.hover();
    const collapseTooltip = page.getByRole('tooltip');
    await expect(collapseTooltip).toHaveText(/Collapse pane\s*⌘\s*\+ Double click/);
    const collapseKeycapBox = await collapseTooltip.locator('kbd').boundingBox();
    expect(Math.round(collapseKeycapBox!.width)).toBe(27);
    expect(Math.round(collapseKeycapBox!.height)).toBe(18);

    const maximizeButton = rsiRow.getByRole('button', { name: 'Maximize pane' });
    await expect(maximizeButton).toHaveAttribute('title', 'Maximize pane');
    await maximizeButton.hover();
    await expect(page.getByRole('tooltip')).toHaveText(/Maximize pane\s*Double click/);

    await hoverPaneRow(priceRow);
    await priceRow.getByRole('button', { name: 'Move pane down' }).click();
    expect(await getVisualRowIds(page)).toEqual([rsiId, 'price', macdId]);
    await expectPaneControls(priceRow, ['Move pane up', 'Move pane down', 'Maximize pane']);

    await hoverPaneRow(priceRow);
    await priceRow.getByRole('button', { name: 'Move pane down' }).click();
    expect(await getVisualRowIds(page)).toEqual([rsiId, macdId, 'price']);
    await expect(priceRow).toHaveAttribute('data-time-scale-owner', 'true');
    await expect(macdRow).not.toHaveAttribute('data-time-scale-owner', 'true');

    await hoverPaneRow(macdRow);
    await macdRow.getByRole('button', { name: 'Move pane up' }).click();
    expect(await getVisualRowIds(page)).toEqual([macdId, rsiId, 'price']);
  });

  test('hiding and showing an oscillator preserves the price row position across refresh', async ({ page }) => {
    const server: FakeLayoutServer = { rows: [], upserts: [] };
    await openApp(page, server);
    await addOscillatorIndicators(page);

    const priceRow = page.locator('[data-pane-row="price"]');
    const rsiId = await page.locator('.chart-indicator-pane-row').nth(0).getAttribute('data-indicator-id');
    const macdId = await page.locator('.chart-indicator-pane-row').nth(1).getAttribute('data-indicator-id');
    const rsiRow = page.locator(`[data-indicator-id="${rsiId}"]`);
    const rsiLegend = page.locator('.indicator-legend-row').filter({ hasText: 'RSI' }).first();

    await hoverPaneRow(priceRow);
    await priceRow.getByRole('button', { name: 'Move pane down' }).click();
    expect(await getVisualRowIds(page)).toEqual([rsiId, 'price', macdId]);
    await hoverPaneRow(priceRow);
    await priceRow.getByRole('button', { name: 'Move pane down' }).click();
    expect(await getVisualRowIds(page)).toEqual([rsiId, macdId, 'price']);

    await rsiLegend.hover();
    await rsiLegend.getByRole('button', { name: /^Hide / }).click();
    await expect(rsiRow).toHaveCount(0);
    expect(await getVisualRowIds(page)).toEqual([macdId, 'price']);
    await expect
      .poll(() =>
        page.evaluate(
          ({ storageKey }) => {
            const storedLayoutState = JSON.parse(
              window.localStorage.getItem(storageKey) ?? '{"layouts":[],"activeId":null}',
            );
            const layout = storedLayoutState.layouts[0];
            return layout?.panes?.[0]?.paneStackState?.priceRowIndex;
          },
          { storageKey: TEST_ACCOUNT_LAYOUT_STORAGE_KEY },
        ),
      )
      .toBe(2);

    await page.reload();
    await expect(page.locator('.chart-indicator-pane-row')).toHaveCount(1);
    const restoredMacdId = await page
      .locator('.chart-indicator-pane-row')
      .getAttribute('data-indicator-id');
    expect(restoredMacdId).toBeTruthy();
    expect(await getVisualRowIds(page)).toEqual([restoredMacdId, 'price']);

    const restoredRsiLegend = page.locator('.indicator-legend-row').filter({ hasText: 'RSI' }).first();
    await restoredRsiLegend.hover();
    await restoredRsiLegend.getByRole('button', { name: /^Show / }).click();
    await expect(page.locator('.chart-indicator-pane-row')).toHaveCount(2);
    const restoredRsiId = await page
      .locator('.chart-indicator-pane-row')
      .nth(0)
      .getAttribute('data-indicator-id');
    expect(restoredRsiId).toBeTruthy();
    expect(await getVisualRowIds(page)).toEqual([restoredRsiId, restoredMacdId, 'price']);
  });

  test('an active drawing tool suppresses pane double-click maximize', async ({ page }) => {
    const server: FakeLayoutServer = { rows: [], upserts: [] };
    await openApp(page, server);

    const priceRow = page.locator('[data-pane-row="price"]');
    await page.getByRole('button', { name: 'Trendline drawing tool group' }).click();
    await page
      .getByRole('menu', { name: 'Trend line tools' })
      .getByRole('menuitemradio', { name: 'Trendline' })
      .click();

    await priceRow.locator('canvas').dblclick({ position: { x: 300, y: 180 } });
    await expect(priceRow).not.toHaveAttribute('data-maximized', 'true');
  });

  test('pane state changes close hidden drawing UI without deleting drawings', async ({ page }) => {
    const server: FakeLayoutServer = { rows: [], upserts: [] };
    await openApp(page, server);
    await addOscillatorIndicators(page);

    const priceRow = page.locator('[data-pane-row="price"]');
    const priceCanvas = priceRow.locator('canvas');
    const rsiId = await page.locator('.chart-indicator-pane-row').nth(0).getAttribute('data-indicator-id');
    expect(rsiId).toBeTruthy();
    const rsiRow = page.locator(`[data-indicator-id="${rsiId}"]`);
    const rsiCanvas = rsiRow.locator('canvas');
    const drawingToolbar = page.getByRole('toolbar', { name: 'Selected drawing actions' });

    await page.getByRole('button', { name: 'Trendline drawing tool group' }).click();
    await page
      .getByRole('menu', { name: 'Trend line tools' })
      .getByRole('menuitemradio', { name: 'Trendline' })
      .click();
    const rsiBox = await rsiCanvas.boundingBox();
    expect(rsiBox).not.toBeNull();
    await page.mouse.click(rsiBox!.x + rsiBox!.width * 0.32, rsiBox!.y + rsiBox!.height * 0.35);
    await page.mouse.click(rsiBox!.x + rsiBox!.width * 0.62, rsiBox!.y + rsiBox!.height * 0.62);

    await expect(rsiCanvas).toHaveAttribute('data-drawings-count', '1');
    await expect(priceCanvas).not.toHaveAttribute('data-selected-drawing', '');
    await expect(drawingToolbar).toBeVisible();

    // Stable indicator ids keep both the drawing and its selection attached while moving.
    await hoverPaneRow(rsiRow);
    await rsiRow.getByRole('button', { name: 'Move pane down' }).click();
    await expect(rsiCanvas).toHaveAttribute('data-drawings-count', '1');
    await expect(priceCanvas).not.toHaveAttribute('data-selected-drawing', '');
    await expect(drawingToolbar).toBeVisible();
    await hoverPaneRow(rsiRow);
    await rsiRow.getByRole('button', { name: 'Move pane up' }).click();

    // Hiding the drawing surface closes its transient toolbar but preserves the drawing.
    await hoverPaneRow(rsiRow);
    await rsiRow.getByRole('button', { name: 'Collapse pane' }).click();
    await expect(rsiRow).toHaveAttribute('data-collapsed', 'true');
    await expect(rsiCanvas).toHaveAttribute('data-drawings-count', '1');
    await expect(priceCanvas).toHaveAttribute('data-selected-drawing', '');
    await expect(drawingToolbar).toHaveCount(0);

    await hoverPaneRow(rsiRow);
    await rsiRow.getByRole('button', { name: 'Restore pane' }).click();
    await expect(rsiCanvas).toHaveAttribute('data-drawings-count', '1');
    await expect(priceCanvas).toHaveAttribute('data-selected-drawing', '');

    // The line returns at the same surface-relative geometry and can be selected again.
    const restoredRsiBox = await rsiCanvas.boundingBox();
    expect(restoredRsiBox).not.toBeNull();
    await page.mouse.click(
      restoredRsiBox!.x + restoredRsiBox!.width * 0.47,
      restoredRsiBox!.y + restoredRsiBox!.height * 0.485,
    );
    await expect(priceCanvas).not.toHaveAttribute('data-selected-drawing', '');
    await expect(drawingToolbar).toBeVisible();

    // Maximizing any row changes the toolbar host, so the pane selection is dismissed.
    await hoverPaneRow(priceRow);
    await priceRow.getByRole('button', { name: 'Maximize pane' }).click();
    await expect(rsiRow).toHaveCSS('visibility', 'hidden');
    await expect(rsiCanvas).toHaveAttribute('data-drawings-count', '1');
    await expect(priceCanvas).toHaveAttribute('data-selected-drawing', '');
    await expect(drawingToolbar).toHaveCount(0);

    await hoverPaneRow(priceRow);
    await priceRow.getByRole('button', { name: 'Restore pane' }).click();
    const maximizedRestoreRsiBox = await rsiCanvas.boundingBox();
    expect(maximizedRestoreRsiBox).not.toBeNull();
    await page.mouse.click(
      maximizedRestoreRsiBox!.x + maximizedRestoreRsiBox!.width * 0.47,
      maximizedRestoreRsiBox!.y + maximizedRestoreRsiBox!.height * 0.485,
    );
    await expect(drawingToolbar).toBeVisible();

    // Delete remains destructive for the indicator's drawings and closes their UI.
    await hoverPaneRow(rsiRow);
    await rsiRow.getByRole('button', { name: 'Delete pane' }).click();
    await expect(rsiRow).toHaveCount(0);
    await expect(drawingToolbar).toHaveCount(0);
  });

  test('collapse, maximize, double-click, restore, and delete keep pane state coherent', async ({ page }) => {
    const server: FakeLayoutServer = { rows: [], upserts: [] };
    await openApp(page, server);
    await addOscillatorIndicators(page);

    const stack = page.locator('.chart-pane-stack');
    const priceRow = page.locator('[data-pane-row="price"]');
    const rsiId = await page.locator('.chart-indicator-pane-row').nth(0).getAttribute('data-indicator-id');
    const macdId = await page.locator('.chart-indicator-pane-row').nth(1).getAttribute('data-indicator-id');
    const rsiRow = page.locator(`[data-indicator-id="${rsiId}"]`);
    const macdRow = page.locator(`[data-indicator-id="${macdId}"]`);

    await hoverPaneRow(rsiRow);
    await rsiRow.getByRole('button', { name: 'Collapse pane' }).click();
    await expect(rsiRow).toHaveAttribute('data-collapsed', 'true');
    expect(Math.round((await rsiRow.boundingBox())!.height)).toBe(COLLAPSED_PANE_ROW_PX_FOR_E2E);
    await expect(page.locator('.chart-pane-resize-handle:disabled')).toHaveCount(2);
    await expectPaneControls(rsiRow, [
      'Move pane up',
      'Move pane down',
      'Delete pane',
      'Restore pane',
    ]);
    await rsiRow.getByRole('button', { name: 'Restore pane' }).click();
    await expect(rsiRow).not.toHaveAttribute('data-collapsed', 'true');

    await hoverPaneRow(priceRow);
    await priceRow.getByRole('button', { name: 'Maximize pane' }).click();
    await expect(priceRow).toHaveAttribute('data-maximized', 'true');
    await expectPaneRestoreGlyphContrast(priceRow);
    await priceRow.getByRole('button', { name: 'Restore pane' }).click();
    await expect(priceRow).not.toHaveAttribute('data-maximized', 'true');

    await hoverPaneRow(macdRow);
    await macdRow.getByRole('button', { name: 'Maximize pane' }).click();
    await expect(stack).toHaveAttribute('data-has-maximized', 'true');
    await expect(macdRow).toHaveAttribute('data-maximized', 'true');
    await expect(page.locator('[data-pane-row="price"]')).toHaveCSS('visibility', 'hidden');
    await expect(rsiRow).toHaveCSS('visibility', 'hidden');
    await expectPaneControls(macdRow, [
      'Move pane up',
      'Delete pane',
      'Collapse pane',
      'Restore pane',
    ]);
    await expectPaneRestoreGlyphContrast(macdRow);
    await macdRow.getByRole('button', { name: 'Restore pane' }).click();
    await expect(stack).not.toHaveAttribute('data-has-maximized', 'true');

    await rsiRow.locator('canvas').dblclick({ position: { x: 180, y: 80 } });
    await expect(rsiRow).toHaveAttribute('data-maximized', 'true');
    await rsiRow.locator('canvas').dblclick({ position: { x: 180, y: 80 } });
    await expect(rsiRow).not.toHaveAttribute('data-maximized', 'true');

    await rsiRow.locator('canvas').dblclick({ modifiers: ['Meta'], position: { x: 180, y: 80 } });
    await expect(rsiRow).toHaveAttribute('data-collapsed', 'true');
    await hoverPaneRow(rsiRow);
    await rsiRow.getByRole('button', { name: 'Delete pane' }).click();
    await expect(page.locator('.chart-indicator-pane-row')).toHaveCount(1);

    await hoverPaneRow(macdRow);
    await macdRow.getByRole('button', { name: 'Maximize pane' }).click();
    await hoverPaneRow(macdRow);
    await macdRow.getByRole('button', { name: 'Delete pane' }).click();
    await expect(page.locator('.chart-indicator-pane-row')).toHaveCount(0);
    await expect(stack).not.toHaveAttribute('data-has-maximized', 'true');
  });

  test('collapsed bottom panes stay hoverable and pane/watchlist state survives refresh', async ({ page }) => {
    const server: FakeLayoutServer = { rows: [], upserts: [] };
    const browserIssues: string[] = [];
    const failedRequests: string[] = [];
    const sameOriginHttpErrors: string[] = [];
    page.on('console', (message) => {
      if (message.type() === 'error' || message.type() === 'warning') {
        browserIssues.push(`${message.type()}: ${message.text()}`);
      }
    });
    page.on('pageerror', (error) => browserIssues.push(`pageerror: ${error.message}`));
    page.on('requestfailed', (request) => {
      const failure = request.failure()?.errorText;
      if (request.url().startsWith(E2E_BASE_URL) && failure !== 'net::ERR_ABORTED') {
        failedRequests.push(`${failure ?? 'unknown'} ${request.url()}`);
      }
    });
    page.on('response', (response) => {
      if (response.url().startsWith(E2E_BASE_URL) && response.status() >= 400) {
        sameOriginHttpErrors.push(`${response.status()} ${response.url()}`);
      }
    });
    await openApp(page, server);
    await addOscillatorIndicators(page);

    const widgetbar = page.locator('.wb-container');
    await expect(widgetbar).toHaveAttribute('data-wb-open', 'true');
    await page.getByRole('button', { name: 'Hide widget bar' }).click();
    await expect(widgetbar).toHaveAttribute('data-wb-open', 'false');

    const oscillatorRows = page.locator('.chart-indicator-pane-row');
    const rsiRow = oscillatorRows.nth(0);
    const macdRow = oscillatorRows.nth(1);
    await hoverPaneRow(rsiRow);
    await rsiRow.getByRole('button', { name: 'Collapse pane' }).click();
    await hoverPaneRow(macdRow);
    await macdRow.getByRole('button', { name: 'Collapse pane' }).click();
    await expect(rsiRow).toHaveAttribute('data-collapsed', 'true');
    await expect(macdRow).toHaveAttribute('data-collapsed', 'true');

    // This was the recording's failure: the transparent bottom navigation trigger covered
    // both 32 px rows, so neither row received :hover and the visible toolbar sat inside RSI.
    const triggerBox = await page.locator('.chart-navigation-controls-trigger').boundingBox();
    const rsiBox = await rsiRow.boundingBox();
    const macdBox = await macdRow.boundingBox();
    expect(triggerBox).not.toBeNull();
    expect(rsiBox).not.toBeNull();
    expect(macdBox).not.toBeNull();
    expect(triggerBox!.y + triggerBox!.height).toBeLessThanOrEqual(
      Math.min(rsiBox!.y, macdBox!.y) + 0.5,
    );
    await expectPaneControls(rsiRow, [
      'Move pane up',
      'Move pane down',
      'Delete pane',
      'Restore pane',
    ]);
    await expectPaneControls(macdRow, [
      'Move pane up',
      'Delete pane',
      'Restore pane',
    ]);

    await expect
      .poll(() =>
        page.evaluate(
          ({ storageKey }) => {
            const storedLayoutState = JSON.parse(
              window.localStorage.getItem(storageKey) ?? '{"layouts":[],"activeId":null}',
            );
            const layout = storedLayoutState.layouts[0];
            return layout?.panes?.[0]?.paneStackState?.collapsedIndicatorIndexes ?? [];
          },
          { storageKey: TEST_ACCOUNT_LAYOUT_STORAGE_KEY },
        ),
      )
      .toEqual([0, 1]);
    // The blob also carries the bar's geometry (see `workspace-ui-state.ts`); what this
    // test is about is that closing the bar persisted the page as `null`, and that the
    // untouched sizes are still their defaults rather than something a page write invented.
    expect(
      await page.evaluate(() =>
        JSON.parse(window.localStorage.getItem('procharting:workspace-ui:v1') ?? 'null'),
      ),
    ).toEqual({ widgetbarPage: null, watchlistSplit: 0.5, widgetbarWidth: 302 });

    await page.reload();
    await waitForOscillatorPanes(page);
    await expect(page.locator('.wb-container')).toHaveAttribute('data-wb-open', 'false');
    await expect(page.locator('.chart-indicator-pane-row')).toHaveCount(2);
    await expect(page.locator('.chart-indicator-pane-row').nth(0)).toHaveAttribute(
      'data-collapsed',
      'true',
    );
    await expect(page.locator('.chart-indicator-pane-row').nth(1)).toHaveAttribute(
      'data-collapsed',
      'true',
    );

    // Regenerated indicator ids still restore the correct rows, and each toolbar remains
    // reachable after the reload while another collapsed row stays below it.
    const restoredRsiRow = page.locator('.chart-indicator-pane-row').nth(0);
    const restoredMacdRow = page.locator('.chart-indicator-pane-row').nth(1);
    await expectPaneControls(restoredRsiRow, [
      'Move pane up',
      'Move pane down',
      'Delete pane',
      'Restore pane',
    ]);
    await restoredRsiRow.getByRole('button', { name: 'Restore pane' }).click();
    await expectPaneControls(restoredMacdRow, [
      'Move pane up',
      'Delete pane',
      'Restore pane',
    ]);
    await restoredMacdRow.getByRole('button', { name: 'Restore pane' }).click();

    await hoverPaneRow(restoredMacdRow);
    await restoredMacdRow.getByRole('button', { name: 'Maximize pane' }).click();
    await expect(restoredMacdRow).toHaveAttribute('data-maximized', 'true');
    await expect
      .poll(() =>
        page.evaluate(
          ({ storageKey }) => {
            const storedLayoutState = JSON.parse(
              window.localStorage.getItem(storageKey) ?? '{"layouts":[],"activeId":null}',
            );
            const layout = storedLayoutState.layouts[0];
            return layout?.panes?.[0]?.paneStackState?.maximizedRow;
          },
          { storageKey: TEST_ACCOUNT_LAYOUT_STORAGE_KEY },
        ),
      )
      .toBe(1);

    await page.reload();
    await waitForOscillatorPanes(page);
    await expect(page.locator('.chart-indicator-pane-row').nth(1)).toHaveAttribute(
      'data-maximized',
      'true',
    );
    await expect(page.locator('[data-pane-row="price"]')).toHaveCSS('visibility', 'hidden');
    expect(browserIssues).toEqual([]);
    expect(failedRequests).toEqual([]);
    expect(sameOriginHttpErrors).toEqual([]);
  });

  test('guest enforcement does not overwrite the saved widget-bar page', async ({ page }) => {
    const server: FakeLayoutServer = { rows: [], upserts: [] };
    await installAppMocks(page, server);
    await page.goto('/');
    await expect(page.getByRole('button', { name: 'Log in', exact: true })).toBeVisible({
      timeout: 60_000,
    });
    await page.evaluate(() => {
      window.localStorage.setItem(
        'procharting:workspace-ui:v1',
        JSON.stringify({ widgetbarPage: 'alerts' }),
      );
    });

    await page.reload();
    await expect(page.locator('.wb-container')).toHaveAttribute('data-wb-open', 'false');
    expect(
      await page.evaluate(() =>
        JSON.parse(window.localStorage.getItem('procharting:workspace-ui:v1') ?? 'null'),
      ),
    ).toEqual({ widgetbarPage: 'alerts' });

    await page.reload();
    await expect(page.locator('.wb-container')).toHaveAttribute('data-wb-open', 'false');
    expect(
      await page.evaluate(() =>
        JSON.parse(window.localStorage.getItem('procharting:workspace-ui:v1') ?? 'null'),
      ),
    ).toEqual({ widgetbarPage: 'alerts' });
  });

  test('a reordered divider resizes only its visually adjacent pane ids', async ({ page }) => {
    const server: FakeLayoutServer = { rows: [], upserts: [] };
    await openApp(page, server);
    await addOscillatorIndicators(page);

    const priceRow = page.locator('[data-pane-row="price"]');
    const rsiId = await page.locator('.chart-indicator-pane-row').nth(0).getAttribute('data-indicator-id');
    const macdId = await page.locator('.chart-indicator-pane-row').nth(1).getAttribute('data-indicator-id');
    const rsiRow = page.locator(`[data-indicator-id="${rsiId}"]`);
    const macdRow = page.locator(`[data-indicator-id="${macdId}"]`);

    await hoverPaneRow(priceRow);
    await priceRow.getByRole('button', { name: 'Move pane down' }).click();
    await hoverPaneRow(priceRow);
    await priceRow.getByRole('button', { name: 'Move pane down' }).click();
    expect(await getVisualRowIds(page)).toEqual([rsiId, macdId, 'price']);

    const priceHeightBefore = (await priceRow.boundingBox())!.height;
    const rsiHeightBefore = (await rsiRow.boundingBox())!.height;
    const macdHeightBefore = (await macdRow.boundingBox())!.height;
    await dragResizeHandle(page, 0, 40);

    expect((await rsiRow.boundingBox())!.height).toBeGreaterThan(rsiHeightBefore);
    expect((await macdRow.boundingBox())!.height).toBeLessThan(macdHeightBefore);
    expect(Math.abs((await priceRow.boundingBox())!.height - priceHeightBefore)).toBeLessThan(2);
  });

  test('a resized RSI pane survives a refresh', async ({ page }) => {
    const server: FakeLayoutServer = { rows: [], upserts: [] };
    await openApp(page, server);
    await addOscillatorIndicators(page);

    const defaultTemplate = await readStackTemplate(page);
    const rsiHeightBefore = (await priceAndOscillatorRows(page).nth(1).boundingBox())?.height ?? 0;

    await shrinkRsiPane(page);

    const resizedTemplate = await readStackTemplate(page);
    expect(resizedTemplate).not.toBe(defaultTemplate);

    const rsiHeightAfter = (await priceAndOscillatorRows(page).nth(1).boundingBox())?.height ?? 0;
    expect(rsiHeightAfter).toBeLessThan(rsiHeightBefore);

    // The sizes are written into the saved layout, not a side channel.
    const savedPercents = await page.evaluate(
      ({ storageKey }) => {
        const storedLayoutState = JSON.parse(
          window.localStorage.getItem(storageKey) ?? '{"layouts":[],"activeId":null}',
        );
        return storedLayoutState.layouts[0]?.panes?.[0]?.paneStackPercents;
      },
      { storageKey: TEST_ACCOUNT_LAYOUT_STORAGE_KEY },
    );
    expect(savedPercents).toHaveLength(3);

    await page.reload();
    await waitForOscillatorPanes(page);

    expect(await readStackTemplate(page)).toBe(resizedTemplate);
    const rsiHeightAfterReload = (await priceAndOscillatorRows(page).nth(1).boundingBox())?.height ?? 0;
    expect(Math.round(rsiHeightAfterReload)).toBe(Math.round(rsiHeightAfter));
  });

  test('the resized pane follows the account onto a machine with no local layouts', async ({ page }) => {
    const server: FakeLayoutServer = { rows: [], upserts: [] };
    await openApp(page, server);
    await addOscillatorIndicators(page);
    await shrinkRsiPane(page);

    const resizedTemplate = await readStackTemplate(page);

    // Wait for the debounced push to reach the account with the new percentages.
    await expect
      .poll(
        () =>
          server.rows.find((row) => row.client_id === 'layout-default')?.snapshot?.panes?.[0]?.paneStackPercents
            ?.length ?? 0,
        { timeout: 10_000 },
      )
      .toBe(3);

    const pushed = server.rows.find((row) => row.client_id === 'layout-default');
    expect(pushed?.is_autosave).toBe(true);
    expect(pushed?.deleted_at).toBeNull();

    // A different machine: same session, empty chart storage.
    await page.evaluate(() => {
      Object.keys(window.localStorage)
        .filter((key) => key.startsWith('procharting.'))
        .forEach((key) => window.localStorage.removeItem(key));
    });
    await page.reload();
    await waitForOscillatorPanes(page);

    expect(await readStackTemplate(page)).toBe(resizedTemplate);
  });

  test('pane order and collapsed state follow the account onto a machine with no local layouts', async ({
    page,
  }) => {
    const server: FakeLayoutServer = { rows: [], upserts: [] };
    await openApp(page, server);
    await addOscillatorIndicators(page);

    const priceRow = page.locator('[data-pane-row="price"]');
    const rsiRow = page.locator('.chart-indicator-pane-row').nth(0);
    await hoverPaneRow(priceRow);
    await priceRow.getByRole('button', { name: 'Move pane down' }).click();
    await hoverPaneRow(rsiRow);
    await rsiRow.getByRole('button', { name: 'Collapse pane' }).click();

    await expect
      .poll(
        () =>
          server.rows.find((row) => row.client_id === 'layout-default')?.snapshot?.panes?.[0]
            ?.paneStackState,
        { timeout: 10_000 },
      )
      .toEqual({
        priceRowIndex: 1,
        collapsedIndicatorIndexes: [0],
        maximizedRow: null,
      });

    await page.evaluate(() => {
      Object.keys(window.localStorage)
        .filter((key) => key.startsWith('procharting.'))
        .forEach((key) => window.localStorage.removeItem(key));
    });
    await page.reload();
    await waitForOscillatorPanes(page);

    const restoredRsiRow = page.locator('.chart-indicator-pane-row').nth(0);
    const restoredRsiId = await restoredRsiRow.getAttribute('data-indicator-id');
    const restoredMacdId = await page
      .locator('.chart-indicator-pane-row')
      .nth(1)
      .getAttribute('data-indicator-id');
    expect(await getVisualRowIds(page)).toEqual([restoredRsiId, 'price', restoredMacdId]);
    await expect(restoredRsiRow).toHaveAttribute('data-collapsed', 'true');
  });

  test('a first-run seed never overwrites the layouts already on the account', async ({ page }) => {
    // The seeded default carries `updatedAt = now`, so without the first-run guard
    // last-write-wins would rank it above the account copy and clobber it.
    const accountLayout = {
      id: 'layout-default',
      name: 'Default',
      createdAt: 1_000,
      updatedAt: 2_000,
      selectedLayoutId: 'single',
      activePaneIndex: 0,
      chartStyle: 'candles',
      theme: 'light',
      layoutSync: {},
      chartSettings: {},
      indicators: [
        { id: 'rsi-account', definitionId: 'rsi', visible: true, settings: { period: 14, source: 'close' } },
      ],
      panes: [{ symbol: 'BTCUSDT', timeframe: '1d', manualPriceRange: null, paneStackPercents: [72, 28] }],
    };
    const server: FakeLayoutServer = {
      rows: [
        {
          client_id: 'layout-default',
          name: 'Default',
          snapshot: accountLayout,
          schema_version: 2,
          is_autosave: true,
          deleted_at: null,
        },
      ],
      upserts: [],
    };

    await openApp(page, server);
    await expect(page.locator('.chart-indicator-pane-row')).toHaveCount(1);

    // The account's 72/28 split is adopted rather than the seeded default's.
    const template = await readStackTemplate(page);
    expect(template).toContain('72.000fr');
    expect(template).toContain('28.000fr');

    // And the seed is not pushed back over it.
    const stored = await page.evaluate(
      ({ storageKey }) => {
        const storedLayoutState = JSON.parse(
          window.localStorage.getItem(storageKey) ?? '{"layouts":[],"activeId":null}',
        );
        return storedLayoutState.layouts[0]?.panes?.[0]?.paneStackPercents;
      },
      { storageKey: TEST_ACCOUNT_LAYOUT_STORAGE_KEY },
    );
    expect(stored).toEqual([72, 28]);
  });
});
