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

const createMockStockCandles = (basePrice: number) => {
  const start = Date.UTC(2026, 0, 1, 0, 0, 0);

  return Array.from({ length: 240 }, (_unused, index) => {
    const open = basePrice + index * 0.1;
    const close = open + 1;

    return [
      start + index * 86_400_000,
      open,
      Math.max(open, close) + 1.25,
      Math.min(open, close) - 1.1,
      close,
      950_000 + index * 1_500,
    ];
  });
};

const installAppMocks = async (page: Page) => {
  await page.addInitScript(
    ({ storageKey }) => {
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

      class MockEventSource extends EventTarget {
        static readonly CONNECTING = 0;
        static readonly OPEN = 1;
        static readonly CLOSED = 2;

        readyState = MockEventSource.OPEN;
        onerror: ((event: Event) => void) | null = null;
        onmessage: ((event: MessageEvent) => void) | null = null;
        onopen: ((event: Event) => void) | null = null;

        constructor(readonly url: string) {
          super();
          window.setTimeout(() => this.onopen?.(new Event('open')), 0);
        }

        close() {
          this.readyState = MockEventSource.CLOSED;
        }
      }

      Object.assign(window, { EventSource: MockEventSource, WebSocket: MockWebSocket });
      window.localStorage.removeItem(storageKey);
      window.localStorage.setItem('procharting.drawings', '[]');
    },
    { storageKey: TEST_ACCOUNT_LAYOUT_STORAGE_KEY },
  );

  await page.route(
    (url) => url.pathname === '/rest/v1/chart_layouts',
    async (route) => {
      if (route.request().method() === 'GET') {
        await route.fulfill({ body: '[]', contentType: 'application/json', status: 200 });
        return;
      }

      if (route.request().method() === 'POST') {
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
    (url) => url.pathname === '/api/stocks',
    async (route) => {
      const symbol = new URL(route.request().url()).searchParams.get('symbol');
      await route.fulfill({
        body: JSON.stringify(createMockStockCandles(symbol === 'MSFT' ? 500 : 100)),
        contentType: 'application/json',
        status: 200,
      });
    },
  );

  // The dialog asks the local directory first and only falls back to the Yahoo route, so both
  // pathnames need an answer or the second hop reaches the real provider.
  await page.route(
    (url) => url.pathname === '/api/stocks/search' || url.pathname === '/api/symbols/search',
    async (route) => {
      const query = new URL(route.request().url()).searchParams.get('q')?.toUpperCase();
      const results = [
        { symbol: 'AAPL', name: 'Apple Inc.', exchange: 'NASDAQ' },
        { symbol: 'MSFT', name: 'Microsoft Corporation', exchange: 'NASDAQ' },
      ].filter((entry) => entry.symbol.includes(query ?? ''));
      await route.fulfill({
        body: JSON.stringify({ results }),
        contentType: 'application/json',
        status: 200,
      });
    },
  );

  await page.route(
    (url) => url.pathname === '/api/stocks/snapshots',
    async (route) => {
      await route.fulfill({
        body: JSON.stringify({ tickers: [] }),
        contentType: 'application/json',
        status: 200,
      });
    },
  );

  await page.route(
    (url) => url.pathname === '/api/finnhub/profile' || url.pathname === '/api/asset-details',
    async (route) => {
      await route.fulfill({ body: '{}', contentType: 'application/json', status: 200 });
    },
  );

  await page.route('https://www.googletagmanager.com/gtag/js**', async (route) => {
    await route.fulfill({ body: '', contentType: 'application/javascript', status: 200 });
  });
};

const historyGroup = (page: Page) => page.getByRole('group', { name: 'Chart history' });
const undoButton = (page: Page) => historyGroup(page).getByRole('button', { name: /^Undo(?: |$)/ });
const redoButton = (page: Page) => historyGroup(page).getByRole('button', { name: /^Redo(?: |$)/ });

const openSimpleMovingAverageSettings = async (page: Page) => {
  const settingsButton = page.getByRole('button', {
    name: 'Settings for Moving Average Simple',
  });
  const indicatorRow = page.locator('.indicator-legend-row').filter({ has: settingsButton });
  await indicatorRow.hover();
  await settingsButton.click();

  const dialog = page.getByRole('dialog', { name: 'SMA', exact: true });
  await expect(dialog).toBeVisible();
  return dialog;
};

const openScalesAndLinesSettings = async (page: Page) => {
  await page
    .locator('[aria-label="TradingView desktop header controls"]')
    .getByRole('button', { name: 'Settings', exact: true })
    .click();
  const dialog = page.getByRole('dialog', { name: 'Settings', exact: true });
  await expect(dialog).toBeVisible();
  await dialog.getByRole('tab', { name: 'Scales and lines', exact: true }).click();
  return dialog;
};

const readPersistedDrawings = async (page: Page) =>
  page.evaluate(() => {
    const raw = window.localStorage.getItem('procharting.drawings');
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed : [];
  });

const expectPersistedDrawingCount = async (page: Page, expected: number) => {
  await expect.poll(async () => (await readPersistedDrawings(page)).length).toBe(expected);
};

const getReadyPriceCanvas = async (page: Page) => {
  const canvas = page.locator('[data-pane-row="price"] canvas.chart-canvas').first();
  await expect(canvas).toBeVisible();
  await expect
    .poll(async () =>
      canvas.evaluate((node: HTMLCanvasElement) => node.width > 0 && node.height > 0),
    )
    .toBe(true);
  await expect(canvas).toHaveAttribute('data-drawings-count', '0');
  return canvas;
};

const selectTrendlineTool = async (page: Page, canvas: Locator) => {
  await page.getByRole('button', { name: 'Trendline drawing tool group' }).click();
  await page
    .getByRole('menu', { name: 'Trend line tools' })
    .getByRole('menuitemradio', { name: 'Trendline' })
    .click();
  await expect(canvas).toHaveAttribute('data-active-drawing-tool', 'trend-line');
};

const createTrendline = async (
  page: Page,
  canvas: Locator,
  points = {
    start: { x: 0.32, y: 0.35 },
    end: { x: 0.62, y: 0.62 },
  },
) => {
  await selectTrendlineTool(page, canvas);
  const box = await canvas.boundingBox();
  expect(box).not.toBeNull();

  await page.mouse.click(
    box!.x + box!.width * points.start.x,
    box!.y + box!.height * points.start.y,
  );
  await page.mouse.click(box!.x + box!.width * points.end.x, box!.y + box!.height * points.end.y);

  await expect(canvas).toHaveAttribute('data-drawings-count', '1');
  await expect(canvas).not.toHaveAttribute('data-selected-drawing', '');
  await expectPersistedDrawingCount(page, 1);
};

const openApp = async (page: Page) => {
  await installAppMocks(page);
  await signInAsTestUser(page);
  await page.goto('/');
  await expect(page.getByRole('button', { name: 'Trade', exact: true })).toBeVisible({
    timeout: 60_000,
  });
};

const selectStock = async (page: Page, symbol: string, expectedClose: string) => {
  await page.getByRole('button', { name: 'Symbol search' }).click();
  await page.getByLabel('Search symbols').fill(symbol);
  const option = page.getByRole('option').filter({ hasText: symbol }).first();
  await expect(option).toBeVisible();
  await option.click();
  await expect(page.getByRole('button', { name: 'Symbol search' })).toContainText(symbol);
  const legend = page.getByLabel(`${symbol} 1D OHLC legend pane 1`);
  await expect(legend).toBeVisible();
  await expect(legend).toContainText(expectedClose);
};

test.describe('chart undo and redo', () => {
  test.describe.configure({ timeout: 90_000 });

  test.beforeEach(async ({ page }) => {
    await openApp(page);
  });

  test('buttons undo and redo an interactively created trendline', async ({ page }) => {
    const canvas = await getReadyPriceCanvas(page);
    const undo = undoButton(page);
    const redo = redoButton(page);

    await expect(undo).toHaveAccessibleName('Undo');
    await expect(undo).toBeDisabled();
    await expect(redo).toHaveAccessibleName('Redo');
    await expect(redo).toBeDisabled();

    await createTrendline(page, canvas);
    await expect(undo).toHaveAccessibleName('Undo create trendline');
    await expect(undo).toBeEnabled();
    await expect(redo).toBeDisabled();

    await undo.click();
    await expect(canvas).toHaveAttribute('data-drawings-count', '0');
    await expectPersistedDrawingCount(page, 0);
    await expect(undo).toBeDisabled();
    await expect(redo).toHaveAccessibleName('Redo create trendline');
    await expect(redo).toBeEnabled();

    await redo.click();
    await expect(canvas).toHaveAttribute('data-drawings-count', '1');
    await expectPersistedDrawingCount(page, 1);
    await expect(undo).toHaveAccessibleName('Undo create trendline');
    await expect(undo).toBeEnabled();
    await expect(redo).toBeDisabled();
  });

  test('stock navigation participates in the same undo and redo history', async ({ page }) => {
    const undo = undoButton(page);
    const redo = redoButton(page);
    const stockCandleRequests: string[] = [];
    page.on('request', (request) => {
      const url = new URL(request.url());
      if (url.pathname === '/api/stocks') {
        stockCandleRequests.push(url.searchParams.get('symbol') ?? '');
      }
    });

    await selectStock(page, 'AAPL', '124.90');
    await selectStock(page, 'MSFT', '524.90');
    await expect(undo).toHaveAccessibleName('Undo change symbol');
    await expect(redo).toBeDisabled();
    await expect.poll(() => stockCandleRequests).toContain('AAPL');
    await expect.poll(() => stockCandleRequests).toContain('MSFT');

    const appleLoadsBeforeUndo = stockCandleRequests.filter((symbol) => symbol === 'AAPL').length;
    await undo.click();
    await expect(page.getByRole('button', { name: 'Symbol search' })).toContainText('AAPL');
    await expect(page.getByLabel('AAPL 1D OHLC legend pane 1')).toContainText('124.90');
    await expect(redo).toHaveAccessibleName('Redo change symbol');
    await expect
      .poll(() => stockCandleRequests.filter((symbol) => symbol === 'AAPL').length)
      .toBeGreaterThan(appleLoadsBeforeUndo);

    // Re-selecting the current stock is a no-op and must not destroy the redo branch.
    await selectStock(page, 'AAPL', '124.90');
    await expect(redo).toHaveAccessibleName('Redo change symbol');
    await expect(redo).toBeEnabled();

    await redo.click();
    await expect(page.getByRole('button', { name: 'Symbol search' })).toContainText('MSFT');
    await expect(page.getByLabel('MSFT 1D OHLC legend pane 1')).toContainText('524.90');
    await expect(undo).toHaveAccessibleName('Undo change symbol');
    await expect(redo).toBeDisabled();

    await page.keyboard.press('Control+Z');
    await expect(page.getByLabel('AAPL 1D OHLC legend pane 1')).toContainText('124.90');
    await page.keyboard.press('Control+Y');
    await expect(page.getByLabel('MSFT 1D OHLC legend pane 1')).toContainText('524.90');
  });

  test('keyboard shortcuts work outside editable targets and leave editable targets alone', async ({
    page,
  }) => {
    const canvas = await getReadyPriceCanvas(page);
    const undo = undoButton(page);
    const redo = redoButton(page);
    await createTrendline(page, canvas);

    await page.evaluate(() => {
      const input = document.createElement('input');
      input.id = 'history-shortcut-editable-probe';
      input.setAttribute('aria-label', 'History shortcut editable target');
      input.value = 'editable draft';
      document.body.append(input);
      input.focus();
    });
    const editable = page.getByRole('textbox', { name: 'History shortcut editable target' });
    await expect(editable).toBeFocused();

    for (const shortcut of ['Control+Z', 'Control+Y', 'Control+Shift+Z']) {
      await page.keyboard.press(shortcut);
      await expect(canvas).toHaveAttribute('data-drawings-count', '1');
      await expect(undo).toHaveAccessibleName('Undo create trendline');
      await expect(redo).toBeDisabled();
    }
    await expect(editable).toHaveValue('editable draft');

    await canvas.focus();
    await page.keyboard.press('Control+Z');
    await expect(canvas).toHaveAttribute('data-drawings-count', '0');
    await expect(redo).toHaveAccessibleName('Redo create trendline');

    await page.keyboard.press('Control+Y');
    await expect(canvas).toHaveAttribute('data-drawings-count', '1');
    await expect(undo).toHaveAccessibleName('Undo create trendline');

    await page.keyboard.press('Control+Z');
    await expect(canvas).toHaveAttribute('data-drawings-count', '0');
    await page.keyboard.press('Control+Shift+Z');
    await expect(canvas).toHaveAttribute('data-drawings-count', '1');
    await expectPersistedDrawingCount(page, 1);
  });

  test('a new drawing after undo clears the redo branch', async ({ page }) => {
    const canvas = await getReadyPriceCanvas(page);
    const undo = undoButton(page);
    const redo = redoButton(page);
    await createTrendline(page, canvas);

    await undo.click();
    await expect(canvas).toHaveAttribute('data-drawings-count', '0');
    await expect(redo).toHaveAccessibleName('Redo create trendline');
    await expect(redo).toBeEnabled();

    await createTrendline(page, canvas, {
      start: { x: 0.25, y: 0.28 },
      end: { x: 0.55, y: 0.48 },
    });
    await expect(undo).toHaveAccessibleName('Undo create trendline');
    await expect(redo).toHaveAccessibleName('Redo');
    await expect(redo).toBeDisabled();
  });

  test('a pointer drag records one move entry', async ({ page }) => {
    const canvas = await getReadyPriceCanvas(page);
    const undo = undoButton(page);
    await createTrendline(page, canvas);

    const beforeAnchors = (await readPersistedDrawings(page))[0]?.anchors;
    expect(beforeAnchors).toHaveLength(2);

    await page.keyboard.press('Escape');
    await expect(page.getByRole('toolbar', { name: 'Selected drawing actions' })).toHaveCount(0);

    const box = await canvas.boundingBox();
    expect(box).not.toBeNull();
    const start = {
      x: box!.x + box!.width * 0.47,
      y: box!.y + box!.height * 0.485,
    };
    await page.mouse.move(start.x, start.y);
    await page.mouse.down();
    for (let step = 1; step <= 6; step += 1) {
      await page.mouse.move(start.x + (48 * step) / 6, start.y + (24 * step) / 6);
    }
    await page.mouse.up();

    await expect(undo).toHaveAccessibleName('Undo move trendline');
    await expect
      .poll(async () => (await readPersistedDrawings(page))[0]?.anchors)
      .not.toEqual(beforeAnchors);

    await undo.click();
    await expect(undo).toHaveAccessibleName('Undo create trendline');
    await expect
      .poll(async () => (await readPersistedDrawings(page))[0]?.anchors)
      .toEqual(beforeAnchors);
    await expect(canvas).toHaveAttribute('data-drawings-count', '1');

    await undo.click();
    await expect(canvas).toHaveAttribute('data-drawings-count', '0');
    await expectPersistedDrawingCount(page, 0);
  });

  test('a no-op visual-order command does not create a history entry', async ({ page }) => {
    const canvas = await getReadyPriceCanvas(page);
    const undo = undoButton(page);
    await createTrendline(page, canvas);

    const drawingToolbar = page.getByRole('toolbar', { name: 'Selected drawing actions' });
    await drawingToolbar.getByRole('button', { name: 'More drawing actions' }).click();
    await page.getByRole('menuitem', { name: 'Visual order', exact: true }).hover();
    await page
      .getByRole('menu', { name: 'Visual order', exact: true })
      .getByRole('menuitem', { name: 'Bring to front', exact: true })
      .click();

    await expect(undo).toHaveAccessibleName('Undo create trendline');
    await undo.click();
    await expect(canvas).toHaveAttribute('data-drawings-count', '0');
  });

  test('rapid chart-setting toggles remain two real undoable actions', async ({ page }) => {
    const undo = undoButton(page);
    const openGridSetting = async () => {
      const dialog = await openScalesAndLinesSettings(page);
      return {
        dialog,
        gridLines: dialog.getByRole('checkbox', { name: 'Grid lines', exact: true }),
      };
    };

    const { dialog: initialDialog, gridLines } = await openGridSetting();
    const initiallyChecked = await gridLines.isChecked();
    await gridLines.setChecked(!initiallyChecked);
    await expect(gridLines).toBeChecked({ checked: !initiallyChecked });
    await gridLines.setChecked(initiallyChecked);
    await expect(gridLines).toBeChecked({ checked: initiallyChecked });
    await initialDialog.getByRole('button', { name: 'Ok', exact: true }).click();

    await expect(undo).toHaveAccessibleName('Undo change chart settings');
    await undo.click();
    const { dialog: firstUndoDialog, gridLines: afterFirstUndo } = await openGridSetting();
    await expect(afterFirstUndo).toBeChecked({ checked: !initiallyChecked });
    await firstUndoDialog.getByRole('button', { name: 'Ok', exact: true }).click();

    await expect(undo).toHaveAccessibleName('Undo change chart settings');
    await undo.click();
    const { dialog: secondUndoDialog, gridLines: afterSecondUndo } = await openGridSetting();
    await expect(afterSecondUndo).toBeChecked({ checked: initiallyChecked });
    await secondUndoDialog.getByRole('button', { name: 'Ok', exact: true }).click();
    await expect(undo).toBeDisabled();
  });

  test('chart undo works from a focused checkbox and restores price-scale appearance', async ({
    page,
  }) => {
    const undo = undoButton(page);
    const dialog = await openScalesAndLinesSettings(page);
    const lastPriceLabel = dialog.getByRole('checkbox', {
      name: 'Symbol last price label',
      exact: true,
    });
    const initiallyChecked = await lastPriceLabel.isChecked();

    await lastPriceLabel.setChecked(!initiallyChecked);
    await expect(lastPriceLabel).toBeFocused();
    await expect(undo).toHaveAccessibleName('Undo change chart settings');
    await page.keyboard.press('Control+Z');

    await expect(lastPriceLabel).toBeChecked({ checked: initiallyChecked });
    await expect(undo).toBeDisabled();
  });

  test('undo commits an open indicator-settings transaction before traversing history', async ({
    page,
  }) => {
    const canvas = await getReadyPriceCanvas(page);
    const undo = undoButton(page);
    await createTrendline(page, canvas);

    const dialog = await openSimpleMovingAverageSettings(page);
    const period = dialog.getByRole('spinbutton', { name: 'Length', exact: true });
    const initialPeriod = Number(await period.inputValue());
    await period.fill(String(initialPeriod + 1));
    await dialog.getByRole('tab', { name: 'Style', exact: true }).click();

    await page.keyboard.press('Control+Z');
    await expect(dialog).toHaveCount(0);
    await expect(canvas).toHaveAttribute('data-drawings-count', '1');
    await expect(undo).toHaveAccessibleName('Undo create trendline');

    const restoredDialog = await openSimpleMovingAverageSettings(page);
    const restoredPeriod = restoredDialog.getByRole('spinbutton', {
      name: 'Length',
      exact: true,
    });
    await expect(restoredPeriod).toHaveValue(String(initialPeriod));
  });

  test('a cleared indicator Length stays empty while editing and keeps the applied value', async ({
    page,
  }) => {
    await getReadyPriceCanvas(page);
    const dialog = await openSimpleMovingAverageSettings(page);
    const period = dialog.getByRole('spinbutton', { name: 'Length', exact: true });
    const legendTitle = page
      .locator('.indicator-legend-row')
      .filter({ has: page.getByRole('button', { name: 'Settings for Moving Average Simple' }) })
      .locator('.indicator-legend-title');
    const initialPeriod = await period.inputValue();
    await expect(legendTitle).toContainText(new RegExp(`\\bSMA ${initialPeriod}\\b`));
    // No native spinner arrows (DESIGN.md number-input).
    await expect(period).toHaveCSS('appearance', 'textfield');

    await period.selectText();
    await page.keyboard.press('Delete');
    await expect(period).toHaveValue('');
    await expect(legendTitle).toContainText(new RegExp(`\\bSMA ${initialPeriod}\\b`));

    await page.keyboard.type('50');
    await expect(period).toHaveValue('50');
    await expect(legendTitle).toContainText(/\bSMA 50\b/);

    await period.selectText();
    await page.keyboard.press('Backspace');
    await expect(period).toHaveValue('');
    await page.keyboard.press('Tab');
    await expect(period).toHaveValue('50');
    await expect(legendTitle).toContainText(/\bSMA 50\b/);
    await expect(legendTitle).not.toContainText(/\bSMA 1\b/);
  });

  test('signing out clears account-scoped history without removing free drawings', async ({
    page,
  }) => {
    const canvas = await getReadyPriceCanvas(page);
    await createTrendline(page, canvas);

    await page
      .getByRole('button', { name: 'Signed in as e2e-tester@example.com. Sign out' })
      .click();
    await expect(historyGroup(page)).toHaveCount(0);
    await expect(canvas).toHaveAttribute('data-drawings-count', '1');

    await canvas.focus();
    await page.keyboard.press('Control+Z');
    await expect(canvas).toHaveAttribute('data-drawings-count', '1');
    await expectPersistedDrawingCount(page, 1);
  });
});
