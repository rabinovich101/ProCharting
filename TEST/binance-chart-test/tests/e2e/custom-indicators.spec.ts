import { expect, test, type Locator, type Page } from '@playwright/test';

const CUSTOM_INDICATOR_SOURCE = `indicator "Momentum ribbon"
overlay = false
value = ema(close, 3)
plot value`;

const PRICE_INDICATOR_SOURCE = `indicator "Price EMA"
overlay = true
value = ema(close, 3)
plot value`;

const createMockKlines = () => {
  const start = Date.UTC(2026, 0, 1, 0, 0, 0);

  return Array.from({ length: 180 }, (_unused, index) => {
    const open = 100 + Math.sin(index / 8) * 6 + index * 0.08;
    const close = open + Math.cos(index / 5) * 2;
    const high = Math.max(open, close) + 1.25;
    const low = Math.min(open, close) - 1.1;
    const volume = 15_000 + index * 35;

    return [
      start + index * 60_000,
      open.toFixed(2),
      high.toFixed(2),
      low.toFixed(2),
      close.toFixed(2),
      volume.toFixed(2),
    ];
  });
};

const installMarketMocks = async (page: Page) => {
  await page.addInitScript(() => {
    class MockWebSocket {
      static readonly CONNECTING = 0;
      static readonly OPEN = 1;
      static readonly CLOSING = 2;
      static readonly CLOSED = 3;

      readyState = MockWebSocket.CONNECTING;
      onclose: ((event: Event) => void) | null = null;
      onerror: ((event: Event) => void) | null = null;
      onmessage: ((event: MessageEvent) => void) | null = null;
      onopen: ((event: Event) => void) | null = null;

      constructor(readonly url: string) {
        window.setTimeout(() => {
          this.readyState = MockWebSocket.OPEN;
          this.onopen?.(new Event('open'));
        }, 0);
      }

      addEventListener() {}

      close() {
        this.readyState = MockWebSocket.CLOSED;
        this.onclose?.(new Event('close'));
      }

      removeEventListener() {}

      send() {}
    }

    Object.assign(window, { WebSocket: MockWebSocket });
  });

  await page.route(
    (url) => url.pathname === '/api/binance/tickers',
    async (route) => {
      await route.fulfill({
        body: JSON.stringify({
          tickers: [
            { symbol: 'BTCUSDT', base: 'BTC', quote: 'USDT' },
            { symbol: 'SOLUSDT', base: 'SOL', quote: 'USDT' },
            { symbol: 'ETHBTC', base: 'ETH', quote: 'BTC' },
          ],
        }),
        contentType: 'application/json',
        status: 200,
      });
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

  await page.route('https://www.googletagmanager.com/gtag/js**', async (route) => {
    await route.fulfill({
      body: '',
      contentType: 'application/javascript',
      status: 200,
    });
  });
};

const captureRuntimeErrors = (page: Page) => {
  const errors: string[] = [];

  page.on('pageerror', (error) => errors.push(`pageerror: ${error.message}`));
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(`console: ${message.text()}`);
  });

  return errors;
};

const openApp = async (page: Page) => {
  await installMarketMocks(page);
  await page.goto('/');
  await expect(page.getByRole('button', { name: 'Sign up' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Log in' })).toBeVisible();
};

const openIndicatorEditor = async (page: Page) => {
  await page.getByRole('button', { name: 'Indicators, 2 active' }).click();
  const picker = page.getByRole('dialog', { name: 'Indicators, metrics, and strategies' });
  await expect(picker).toBeVisible();
  await picker.getByRole('button', { name: 'Create new indicator' }).click();

  const editor = page.getByRole('dialog', { name: 'Create indicator', exact: true });
  await expect(editor).toBeVisible();
  return editor;
};

const expectInsideViewport = async (page: Page, dialog: Locator) => {
  const viewport = page.viewportSize();
  const box = await dialog.boundingBox();

  expect(viewport).not.toBeNull();
  expect(box).not.toBeNull();
  expect(box!.x).toBeGreaterThanOrEqual(-1);
  expect(box!.y).toBeGreaterThanOrEqual(-1);
  expect(box!.x + box!.width).toBeLessThanOrEqual(viewport!.width + 1);
  expect(box!.y + box!.height).toBeLessThanOrEqual(viewport!.height + 1);
};

test.describe('custom ProScript indicators', () => {
  test('validates, saves, renders, searches, and restores a custom indicator', async ({ page }) => {
    const runtimeErrors = captureRuntimeErrors(page);
    await openApp(page);

    let editor = await openIndicatorEditor(page);
    const firstSave = editor.getByRole('button', { name: 'Save and add to chart' });
    const close = editor.getByRole('button', { name: 'Close Create indicator dialog' });
    await firstSave.focus();
    await page.keyboard.press('Tab');
    await expect(close).toBeFocused();
    await page.keyboard.press('Shift+Tab');
    await expect(firstSave).toBeFocused();

    await page.evaluate(() => {
      const testWindow = window as typeof window & { __indicatorEscapeBubbles?: number };
      testWindow.__indicatorEscapeBubbles = 0;
      document.addEventListener(
        'keydown',
        (event) => {
          if (event.key === 'Escape') testWindow.__indicatorEscapeBubbles! += 1;
        },
        { once: true },
      );
    });
    await page.keyboard.press('Escape');
    await expect(editor).toBeHidden();
    await expect(page.getByRole('button', { name: 'Indicators, 2 active' })).toBeFocused();
    expect(
      await page.evaluate(
        () =>
          (window as typeof window & { __indicatorEscapeBubbles?: number })
            .__indicatorEscapeBubbles,
      ),
    ).toBe(0);

    editor = await openIndicatorEditor(page);
    const source = editor.getByRole('textbox', { name: 'ProScript indicator source' });
    const save = editor.getByRole('button', { name: 'Save and add to chart' });

    await source.fill('indicator "Broken"\nthis is not valid ProScript');
    await save.click();
    await expect(editor.getByRole('alert')).toContainText('Line 2');
    await expect(page.getByRole('button', { name: 'Indicators, 2 active' })).toHaveCount(1);
    await expect(editor).toBeVisible();
    expect(
      await page.evaluate(() => window.localStorage.getItem('procharting.proscript.indicators.v1')),
    ).toBeNull();

    await source.fill(CUSTOM_INDICATOR_SOURCE);
    await save.click();

    await expect(editor).toBeHidden();
    await expect(page.getByRole('button', { name: 'Indicators, 3 active' })).toBeVisible();
    const oscillatorLegend = page.locator(
      '.indicator-legend-overlay[data-visual-pane="oscillator"]',
      { hasText: 'Momentum ribbon' },
    );
    await expect(oscillatorLegend).toBeVisible();
    await expect(oscillatorLegend).toHaveAttribute('data-visual-pane', 'oscillator');

    await page.getByRole('button', { name: 'Indicators, 3 active' }).click();
    const picker = page.getByRole('dialog', { name: 'Indicators, metrics, and strategies' });
    const myScripts = picker.getByRole('button', { name: 'My scripts' });
    await expect(myScripts).toBeEnabled();
    await myScripts.click();

    const search = picker.getByRole('searchbox', { name: 'Search indicators' });
    await search.fill('momentum ribbon');
    const scriptRow = picker.getByRole('menuitemcheckbox', { name: /Momentum ribbon/ });
    await expect(scriptRow).toBeVisible();
    await expect(scriptRow).toHaveAttribute('aria-checked', 'true');

    await expect
      .poll(() =>
        page.evaluate((expectedSource) => {
          const rawScripts = window.localStorage.getItem('procharting.proscript.indicators.v1');
          const scripts = rawScripts ? JSON.parse(rawScripts) : [];
          const script = Array.isArray(scripts)
            ? scripts.find((candidate: { title?: string }) => candidate.title === 'Momentum ribbon')
            : null;

          const rawLayouts = window.localStorage.getItem('procharting.chartLayouts');
          const layouts = rawLayouts ? JSON.parse(rawLayouts) : [];
          const activeLayoutId = window.localStorage.getItem('procharting.activeChartLayoutId');
          const activeLayout = Array.isArray(layouts)
            ? layouts.find((candidate: { id?: string }) => candidate.id === activeLayoutId)
            : null;
          const activeIndicator = activeLayout?.indicators?.find(
            (candidate: { proScript?: { scriptId?: string } }) =>
              candidate.proScript?.scriptId === script?.id,
          );

          return {
            activeIndicator: activeIndicator
              ? {
                  definitionId: activeIndicator.definitionId,
                  pane: activeIndicator.proScript?.pane,
                  paneIndex: activeIndicator.paneIndex,
                  scriptIdMatches: activeIndicator.proScript?.scriptId === script?.id,
                  source: activeIndicator.proScript?.source,
                  title: activeIndicator.proScript?.title,
                }
              : null,
            activeLayoutId,
            savedScript: script
              ? {
                  count: scripts.length,
                  createdAtIsFinite: Number.isFinite(script.createdAt),
                  idIsProScript:
                    typeof script.id === 'string' && script.id.startsWith('proscript-'),
                  pane: script.pane,
                  source: script.source,
                  sourceMatches: script.source === expectedSource,
                  title: script.title,
                }
              : null,
          };
        }, CUSTOM_INDICATOR_SOURCE),
      )
      .toEqual({
        activeIndicator: {
          definitionId: 'proscript',
          pane: 'oscillator',
          paneIndex: 0,
          scriptIdMatches: true,
          source: CUSTOM_INDICATOR_SOURCE,
          title: 'Momentum ribbon',
        },
        activeLayoutId: 'layout-default',
        savedScript: {
          count: 1,
          createdAtIsFinite: true,
          idIsProScript: true,
          pane: 'oscillator',
          source: CUSTOM_INDICATOR_SOURCE,
          sourceMatches: true,
          title: 'Momentum ribbon',
        },
      });

    await page.reload();

    await expect(page.getByRole('button', { name: 'Indicators, 3 active' })).toBeVisible();
    await expect(
      page.locator('.indicator-legend-overlay[data-visual-pane="oscillator"]', {
        hasText: 'Momentum ribbon',
      }),
    ).toBeVisible();

    await page.getByRole('button', { name: 'Indicators, 3 active' }).click();
    const restoredPicker = page.getByRole('dialog', {
      name: 'Indicators, metrics, and strategies',
    });
    await restoredPicker.getByRole('button', { name: 'My scripts' }).click();
    const restoredRow = restoredPicker.getByRole('menuitemcheckbox', { name: /Momentum ribbon/ });
    await expect(restoredRow).toBeVisible();
    await expect(restoredRow).toHaveAttribute('aria-checked', 'true');
    await restoredRow.click();
    await expect(page.getByRole('button', { name: 'Indicators, 4 active' })).toBeVisible();

    expect(runtimeErrors, runtimeErrors.join('\n')).toEqual([]);
  });

  test('keeps the Create indicator dialog within a 390 by 844 viewport', async ({ page }) => {
    const runtimeErrors = captureRuntimeErrors(page);
    await page.setViewportSize({ width: 390, height: 844 });
    await openApp(page);

    const editor = await openIndicatorEditor(page);
    await expectInsideViewport(page, editor);
    await expect
      .poll(() =>
        page.evaluate(
          () => document.documentElement.scrollWidth <= document.documentElement.clientWidth,
        ),
      )
      .toBe(true);

    await editor
      .getByRole('textbox', { name: 'ProScript indicator source' })
      .fill(PRICE_INDICATOR_SOURCE);
    await editor.getByRole('button', { name: 'Save and add to chart' }).click();
    await expect(page.getByRole('button', { name: 'Indicators, 3 active' })).toBeVisible();
    await expect(
      page.locator('.indicator-legend-overlay[data-visual-pane="price"]', { hasText: 'Price EMA' }),
    ).toBeVisible();

    expect(runtimeErrors, runtimeErrors.join('\n')).toEqual([]);
  });

  test('ignores malformed saved custom indicator source', async ({ page }) => {
    const runtimeErrors = captureRuntimeErrors(page);
    await page.addInitScript(() => {
      window.localStorage.setItem(
        'procharting.proscript.indicators.v1',
        JSON.stringify([{ id: 'broken', source: 'not ProScript', createdAt: Date.now() }]),
      );
    });
    await openApp(page);

    await page.getByRole('button', { name: 'Indicators, 2 active' }).click();
    const picker = page.getByRole('dialog', { name: 'Indicators, metrics, and strategies' });
    await picker.getByRole('button', { name: 'My scripts' }).click();
    await expect(picker.getByText('No custom indicators yet')).toBeVisible();
    await expect(picker.getByRole('menuitemcheckbox')).toHaveCount(0);
    expect(runtimeErrors, runtimeErrors.join('\n')).toEqual([]);
  });
});
