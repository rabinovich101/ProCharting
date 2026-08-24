import { expect, test, type Locator, type Page } from '@playwright/test';

import { signInAsTestUser } from './support/session';

const MOMENTUM_SOURCE = `indicator "Community momentum"
overlay = false
value = ema(close, 3)
plot value`;

const PRICE_SOURCE = `indicator "Community price EMA"
overlay = true
value = ema(close, 3)
plot value`;

interface MockSharedIndicator {
  createdAt: number;
  id: string;
  source: string;
}

interface MockSharedCatalog {
  indicators: MockSharedIndicator[];
  postCount: number;
}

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

const installAppMocks = async (page: Page, catalog: MockSharedCatalog) => {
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
    (url) => url.pathname === '/api/indicators',
    async (route) => {
      if (route.request().method() === 'GET') {
        await route.fulfill({
          body: JSON.stringify({ indicators: catalog.indicators }),
          contentType: 'application/json',
          status: 200,
        });
        return;
      }

      catalog.postCount += 1;
      await route.fulfill({
        body: JSON.stringify({ error: 'Log in to publish a community indicator.' }),
        contentType: 'application/json',
        status: 401,
      });
    },
  );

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
    await route.fulfill({ body: '', contentType: 'application/javascript', status: 200 });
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

/**
 * Indicators are account-only — a guest gets a locked trigger labelled
 * "Indicators, account required" instead of the picker — so these tests run
 * signed in unless they are specifically about the guest wall.
 */
const openApp = async (page: Page, catalog: MockSharedCatalog, { signedIn = true } = {}) => {
  await installAppMocks(page, catalog);
  if (signedIn) await signInAsTestUser(page);
  await page.goto('/');

  if (signedIn) {
    // `exact` so this does not also match "Share your idea with the trade community".
    await expect(page.getByRole('button', { name: 'Trade', exact: true })).toBeVisible();
    return;
  }

  await expect(page.getByRole('button', { name: 'Sign up' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Log in' })).toBeVisible();
};

const openIndicatorPicker = async (page: Page, activeCount: number) => {
  await page.getByRole('button', { name: `Indicators, ${activeCount} active` }).click();
  const picker = page.getByRole('dialog', { name: 'Indicators, metrics, and strategies' });
  await expect(picker).toBeVisible();
  return picker;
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

test('authenticated users can add MACD 4-Bar Divergence and inspect its settings', async ({
  page,
}) => {
  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(message.text());
  });
  page.on('pageerror', (error) => pageErrors.push(error.message));

  const catalog: MockSharedCatalog = { indicators: [], postCount: 0 };
  await installAppMocks(page, catalog);
  await signInAsTestUser(page);
  await page.goto('/');

  const picker = await openIndicatorPicker(page, 2);
  await picker.getByRole('searchbox', { name: 'Search indicators' }).fill('MACD 4-Bar Divergence');
  const indicatorOption = picker.getByRole('menuitemcheckbox', {
    name: /MACD 4-Bar Divergence/,
  });
  await expect(indicatorOption).toBeVisible();
  await expect(indicatorOption).toHaveAttribute('aria-checked', 'false');
  await indicatorOption.click();
  await expect(indicatorOption).toHaveAttribute('aria-checked', 'true');
  await expect(page.getByRole('button', { name: 'Indicators, 3 active' })).toBeVisible();
  await picker.getByRole('button', { name: 'Close indicators' }).click();

  const settingsButton = page.getByRole('button', {
    name: 'Settings for MACD 4-Bar Divergence',
  });
  const legendRow = page.locator('.indicator-legend-row').filter({ has: settingsButton });
  await legendRow.hover();
  await expect(legendRow.locator('.indicator-legend-title')).toContainText('MACD 4D 12 26 9');
  await settingsButton.click();

  const settings = page.getByRole('dialog', { name: 'MACD 4D', exact: true });
  await expect(settings.getByLabel('Fast length')).toHaveValue('12');
  await expect(settings.getByLabel('Slow length')).toHaveValue('26');
  await expect(settings.getByLabel('Source')).toHaveValue('close');
  await expect(settings.getByLabel('Oscillator MA type')).toHaveValue('EMA');
  await expect(settings.getByLabel('Signal smoothing')).toHaveValue('9');
  await expect(settings.getByLabel('Signal line MA type')).toHaveValue('EMA');

  await settings.getByRole('tab', { name: 'Style' }).click();
  const bullishStyle = settings.locator('.indicator-style-row').filter({
    hasText: 'Bullish marker color',
  });
  const bearishStyle = settings.locator('.indicator-style-row').filter({
    hasText: 'Bearish marker color',
  });
  await expect(bullishStyle.locator('input[type="color"]')).toHaveValue('#26a69a');
  await expect(bearishStyle.locator('input[type="color"]')).toHaveValue('#ef5350');
  expect(pageErrors).toEqual([]);
  expect(consoleErrors).toEqual([]);
});

test.describe('shared ProScript indicators', () => {
  test('discovers, searches, adds, refreshes, and restores community indicators', async ({
    page,
  }) => {
    const runtimeErrors = captureRuntimeErrors(page);
    const catalog: MockSharedCatalog = {
      indicators: [
        { createdAt: Date.UTC(2026, 6, 21), id: 'shared-momentum', source: MOMENTUM_SOURCE },
      ],
      postCount: 0,
    };
    await openApp(page, catalog);

    let picker = await openIndicatorPicker(page, 2);
    await picker.getByRole('button', { name: 'Community', exact: true }).click();
    const search = picker.getByRole('searchbox', { name: 'Search indicators' });
    await search.fill('community momentum');
    const scriptRow = picker.getByRole('menuitemcheckbox', { name: /Community momentum/ });
    await expect(scriptRow).toBeVisible();
    await expect(scriptRow).toHaveAttribute('aria-checked', 'false');
    await scriptRow.click();

    await expect(page.getByRole('button', { name: 'Indicators, 3 active' })).toBeVisible();
    await expect(
      page.locator('.indicator-legend-overlay[data-visual-pane="oscillator"]', {
        hasText: 'Community momentum',
      }),
    ).toBeVisible();

    await expect
      .poll(() =>
        page.evaluate(() => {
          const rawLayouts = window.localStorage.getItem('procharting.chartLayouts');
          const layouts = rawLayouts ? JSON.parse(rawLayouts) : [];
          const activeLayoutId = window.localStorage.getItem('procharting.activeChartLayoutId');
          const activeLayout = Array.isArray(layouts)
            ? layouts.find((candidate: { id?: string }) => candidate.id === activeLayoutId)
            : null;
          const activeIndicator = activeLayout?.indicators?.find(
            (candidate: { proScript?: { scriptId?: string } }) =>
              candidate.proScript?.scriptId === 'shared-momentum',
          );

          return {
            localCatalog: window.localStorage.getItem('procharting.proscript.indicators.v1'),
            snapshot: activeIndicator
              ? {
                  definitionId: activeIndicator.definitionId,
                  pane: activeIndicator.proScript?.pane,
                  source: activeIndicator.proScript?.source,
                  title: activeIndicator.proScript?.title,
                }
              : null,
          };
        }),
      )
      .toEqual({
        localCatalog: null,
        snapshot: {
          definitionId: 'proscript',
          pane: 'oscillator',
          source: MOMENTUM_SOURCE,
          title: 'Community momentum',
        },
      });

    catalog.indicators.unshift({
      createdAt: Date.UTC(2026, 6, 21, 1),
      id: 'shared-price',
      source: PRICE_SOURCE,
    });
    await picker.getByRole('button', { name: 'Close indicators' }).click();
    picker = await openIndicatorPicker(page, 3);
    await picker.getByRole('button', { name: 'Community', exact: true }).click();
    await picker.getByRole('searchbox', { name: 'Search indicators' }).fill('');
    await expect(
      picker.getByRole('menuitemcheckbox', { name: /Community price EMA/ }),
    ).toBeVisible();

    await page.reload();
    await expect(page.getByRole('button', { name: 'Indicators, 3 active' })).toBeVisible();
    await expect(
      page.locator('.indicator-legend-overlay[data-visual-pane="oscillator"]', {
        hasText: 'Community momentum',
      }),
    ).toBeVisible();

    picker = await openIndicatorPicker(page, 3);
    await picker.getByRole('button', { name: 'Community', exact: true }).click();
    const restoredRow = picker.getByRole('menuitemcheckbox', { name: /Community momentum/ });
    await expect(restoredRow).toHaveAttribute('aria-checked', 'true');
    await restoredRow.click();
    await expect(page.getByRole('button', { name: 'Indicators, 4 active' })).toBeVisible();

    expect(runtimeErrors, runtimeErrors.join('\n')).toEqual([]);
  });

  // The whole picker is account-only now, so the guest wall lands one step
  // earlier than it used to — a guest never reaches "Publish new indicator".
  test('requires an account before the indicator picker and keeps the auth dialog inside mobile bounds', async ({
    page,
  }) => {
    const runtimeErrors = captureRuntimeErrors(page);
    const catalog: MockSharedCatalog = { indicators: [], postCount: 0 };
    await page.setViewportSize({ width: 390, height: 844 });
    await openApp(page, catalog, { signedIn: false });

    await page.getByRole('button', { name: 'Indicators, account required' }).click();

    const authDialog = page.getByRole('dialog', { name: 'Sign up' });
    await expect(authDialog).toBeVisible();
    await expect(authDialog).toContainText('Sign up to use indicators.');
    await expect(page.getByRole('dialog', { name: 'Indicators, metrics, and strategies' })).toHaveCount(0);
    await expect(page.getByRole('dialog', { name: 'Publish indicator' })).toHaveCount(0);
    await expectInsideViewport(page, authDialog);
    await expect
      .poll(() =>
        page.evaluate(
          () => document.documentElement.scrollWidth <= document.documentElement.clientWidth,
        ),
      )
      .toBe(true);
    expect(catalog.postCount).toBe(0);
    expect(runtimeErrors, runtimeErrors.join('\n')).toEqual([]);
  });

  test('ignores malformed records returned by the shared catalog', async ({ page }) => {
    const runtimeErrors = captureRuntimeErrors(page);
    const catalog: MockSharedCatalog = {
      indicators: [{ createdAt: Date.now(), id: 'broken', source: 'not ProScript' }],
      postCount: 0,
    };
    await openApp(page, catalog);

    const picker = await openIndicatorPicker(page, 2);
    await picker.getByRole('button', { name: 'Community', exact: true }).click();
    await expect(picker.getByText('No community indicators yet')).toBeVisible();
    await expect(picker.getByRole('menuitemcheckbox')).toHaveCount(0);
    expect(runtimeErrors, runtimeErrors.join('\n')).toEqual([]);
  });
});
