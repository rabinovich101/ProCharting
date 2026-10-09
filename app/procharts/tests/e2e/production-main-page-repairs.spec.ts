import { expect, test, type Locator, type Page } from '@playwright/test';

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
      if (route.request().method() === 'GET' || route.request().method() === 'POST') {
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
        body: JSON.stringify({
          tickers: [
            { symbol: 'BTCUSDT', base: 'BTC', quote: 'USDT' },
            { symbol: 'ETHUSDT', base: 'ETH', quote: 'USDT' },
            { symbol: 'SOLUSDT', base: 'SOL', quote: 'USDT' },
          ],
        }),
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

const openApp = async (page: Page) => {
  await installAppMocks(page);
  await signInAsTestUser(page);
  await page.goto('/');
  await expect(page.locator('canvas').first()).toBeVisible({ timeout: 60_000 });
  await expect(page.locator('.tv-account-button')).toBeVisible();
};

const openQuickAction = async (page: Page, actionName: string) => {
  await page.getByRole('button', { name: 'More chart actions' }).click();
  const palette = page.getByRole('dialog', { name: 'Search tool or function' });
  await expect(palette).toBeVisible();
  await palette.getByRole('menuitem', { name: new RegExp(`^${actionName}`) }).click();
};

const expectInsideViewport = async (page: Page, locator: Locator) => {
  const box = await locator.boundingBox();
  expect(box).not.toBeNull();

  const viewport = page.viewportSize();
  expect(viewport).not.toBeNull();
  expect(box!.x).toBeGreaterThanOrEqual(-1);
  expect(box!.y).toBeGreaterThanOrEqual(-1);
  expect(box!.x + box!.width).toBeLessThanOrEqual(viewport!.width + 1);
  expect(box!.y + box!.height).toBeLessThanOrEqual(viewport!.height + 1);
};

test.describe('production main-page QA repairs at 1120 x 720', () => {
  test.use({ viewport: { width: 1120, height: 720 } });

  test('QA-01 broker categories work and connection state is explicitly unavailable', async ({
    page,
  }) => {
    await openApp(page);
    await openQuickAction(page, 'Trade');

    const dialog = page.getByRole('dialog', { name: 'Trade with your broker' });
    await expect(dialog).toBeVisible();

    const featured = dialog.getByRole('tab', { name: 'Featured' });
    const crypto = dialog.getByRole('tab', { name: 'Crypto' });
    const futures = dialog.getByRole('tab', { name: 'Futures' });
    await expect(featured).toHaveAttribute('aria-selected', 'true');

    await crypto.click();
    await expect(crypto).toHaveAttribute('aria-selected', 'true');
    await expect(dialog.getByRole('tabpanel', { name: 'Crypto' })).toBeVisible();
    await dialog.getByRole('button', { name: /^OKX Browse only/ }).click();
    await expect(dialog.getByRole('status')).toContainText(
      'OKX selected for browsing. Broker connections are coming soon; no credentials or orders are sent.',
    );

    await crypto.press('ArrowRight');
    await expect(futures).toBeFocused();
    await expect(futures).toHaveAttribute('aria-selected', 'true');
    await expect(dialog.getByRole('tabpanel', { name: 'Futures' })).toBeVisible();

    await expect(
      dialog.getByRole('button', { name: 'Connections coming soon', exact: true }),
    ).toBeDisabled();
    await expect(dialog).toBeVisible();
  });

  test('QA-02 and QA-07 right-rail destinations are honest and Details actions have outcomes', async ({
    page,
  }) => {
    await openApp(page);

    for (const destination of ['Calendars', 'Community', 'Notifications', 'Products']) {
      await page.getByRole('button', { name: destination, exact: true }).click();
      await expect(page.getByRole('button', { name: destination, exact: true })).toHaveAttribute(
        'aria-pressed',
        'true',
      );
      const state = page.getByRole('status').filter({ hasText: destination });
      await expect(state).toContainText('This page is not available yet.');
    }

    await page.getByRole('button', { name: 'Watchlist, details, and news' }).click();
    const details = page.locator('.wb-details');
    await expect(details).toBeVisible();

    await expect(details.getByRole('button', { name: 'Customize (coming soon)' })).toBeDisabled();
    await expect(
      details.getByRole('button', { name: 'More options (coming soon)' }),
    ).toBeDisabled();

    // The details header's grid button is Metrics now; Advanced view stays on the watchlist's own
    // header.
    await page.locator('.wb-watchlist').getByRole('button', { name: 'Advanced view' }).click();
    const advanced = page.getByRole('dialog', { name: 'Advanced view' });
    await expect(advanced).toBeVisible();
    await expect(advanced.getByText('Symbols', { exact: true })).toBeVisible();
    await advanced.getByRole('button', { name: 'Close menu' }).click();

    const help = page.getByRole('link', { name: 'Help' });
    await expect(help).toHaveAttribute('href', '/docs');
    await help.click();
    await expect(page).toHaveURL(/\/docs$/);
  });

  test('QA-04 Volume and SMA visibility toggles respond to pointer and keyboard', async ({
    page,
  }) => {
    await openApp(page);

    for (const [indicatorName, legendPrefix] of [
      ['Volume', 'Vol'],
      ['Moving Average Simple', 'SMA'],
    ] as const) {
      const row = page
        .locator('.indicator-legend-row')
        .filter({ hasText: new RegExp(`^${legendPrefix}`) });
      await expect(row).toHaveCount(1);
      await row.hover();

      await row.getByRole('button', { name: `Hide ${indicatorName}` }).click();
      await expect(row).toHaveAttribute('data-visible', 'false');
      await row.getByRole('button', { name: `Show ${indicatorName}` }).click();
      await expect(row).toHaveAttribute('data-visible', 'true');

      await row.getByRole('button', { name: `Hide ${indicatorName}` }).focus();
      await page.keyboard.press('Enter');
      await expect(row).toHaveAttribute('data-visible', 'false');
      await expect(row.getByRole('button', { name: `Show ${indicatorName}` })).toBeFocused();
      await page.keyboard.press('Space');
      await expect(row).toHaveAttribute('data-visible', 'true');
    }
  });

  test('QA-05, QA-06, and QA-08 pointer menus, layout geometry, and indicator recovery work', async ({
    page,
  }) => {
    await openApp(page);

    const timeframe = page.getByRole('button', { name: 'Timeframe' });
    await timeframe.click();
    await expect(timeframe).toHaveAttribute('aria-expanded', 'true');
    await expect(page.getByRole('menu', { name: 'Timeframe' })).toBeVisible();
    await page.keyboard.press('Escape');

    const chartType = page.getByRole('button', { name: 'Chart type' });
    await chartType.click();
    await expect(chartType).toHaveAttribute('aria-expanded', 'true');
    await expect(page.getByRole('menu', { name: 'Chart type' })).toBeVisible();
    await page.keyboard.press('Escape');

    await openQuickAction(page, 'Layout setup');
    const layoutPanel = page.getByRole('menu', { name: 'Layout setup' });
    await expect(layoutPanel).toBeVisible();
    await expectInsideViewport(page, layoutPanel);
    await page.keyboard.press('Escape');

    await page.getByRole('button', { name: 'Indicators, 2 active' }).click();
    const indicators = page.getByRole('dialog', { name: 'Indicators, metrics, and strategies' });
    const search = indicators.getByRole('searchbox', { name: 'Search indicators' });
    await search.fill('definitely-no-such-indicator');
    await expect(indicators.getByRole('status')).toHaveText('No indicators found');

    await indicators.getByRole('button', { name: 'Clear search' }).click();
    await expect(search).toHaveValue('');
    await expect(search).toBeFocused();
    await expect(indicators.getByText('No indicators found', { exact: true })).toHaveCount(0);
    await expect(indicators.getByRole('menuitemcheckbox').first()).toBeVisible();
  });
});

test.describe('production main-page QA repairs at 390 x 844', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test('QA-03 More exposes chart actions and opens a contained mobile widget drawer', async ({
    page,
  }) => {
    await openApp(page);

    const more = page.getByRole('button', { name: 'More chart actions' });
    await expect(more).toBeVisible();
    await more.click();

    const palette = page.getByRole('dialog', { name: 'Search tool or function' });
    await expect(palette).toBeVisible();
    for (const action of [
      'Manage layouts',
      'Bar replay',
      'Undo chart change',
      'Redo chart change',
      'Save chart',
      'Settings',
      'Chart snapshot',
      'Trade',
      'Publish idea',
      'Fullscreen mode',
      'Watchlist',
    ]) {
      await expect(palette.getByRole('menuitem', { name: new RegExp(`^${action}`) })).toBeVisible();
    }

    await palette.getByRole('menuitem', { name: /^Watchlist/ }).click();
    const widgetbar = page.locator('.wb-container');
    await expect(widgetbar).toHaveAttribute('data-wb-open', 'true');
    const drawerHeader = widgetbar.locator('.wb-mobile-drawer-header');
    await expect(drawerHeader).toBeVisible();
    await expect(widgetbar.locator('.wb-pages')).toBeVisible();
    await expectInsideViewport(page, drawerHeader);
    const closeDrawer = widgetbar.getByRole('button', { name: 'Close widget panel' });
    await expect(closeDrawer).toBeVisible();
    await expect(closeDrawer).toBeFocused();
    const closeDrawerBox = await closeDrawer.boundingBox();
    expect(closeDrawerBox?.width).toBeGreaterThanOrEqual(44);
    expect(closeDrawerBox?.height).toBeGreaterThanOrEqual(44);

    await page.keyboard.press('Escape');
    await expect(widgetbar).toHaveAttribute('data-wb-open', 'false');
    await expect(more).toBeFocused();
  });
});
