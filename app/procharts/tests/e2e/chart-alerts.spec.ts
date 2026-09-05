import { expect, test, type Page } from '@playwright/test';
import { TEST_ACCOUNT_LAYOUT_STORAGE_KEY } from './support/chart-layout-storage';

import { signInAsTestUser } from './support/session';

const ALERT_NAME = 'Guaranteed price alert';
const EDITED_ALERT_NAME = 'Guaranteed price alert edited';
const BTC_TAB_ALERT_NAME = 'BTC tab evaluator alert';
const ETH_TAB_ALERT_NAME = 'ETH tab evaluator alert';
const EDITED_ETH_TAB_ALERT_NAME = 'ETH tab evaluator alert edited';
const ALERT_MESSAGE = '{{ticker}} crossed the test threshold at {{close}}';
const EDITED_ALERT_MESSAGE = '{{ticker}} persisted after editing at {{close}}';
const ALERT_STORAGE_KEY = 'procharting.chart-alerts:v1:user:00000000-0000-4000-8000-0000000000e2';
const INITIALIZED_KEY = 'procharting.e2e.chart-alerts.initialized';

const createMockKlines = () => {
  const start = Date.UTC(2026, 0, 1, 0, 0, 0);

  return Array.from({ length: 240 }, (_unused, index) => {
    const open = 100 + index * 0.1;
    const close = open + 1;

    return [
      start + index * 86_400_000,
      open.toFixed(2),
      (close + 1.25).toFixed(2),
      (open - 1.1).toFixed(2),
      close.toFixed(2),
      (15_000 + index * 35).toFixed(2),
    ];
  });
};

const installAppMocks = async (
  page: Page,
  { disableWebLocks = false }: { disableWebLocks?: boolean } = {},
) => {
  await page.addInitScript(
    ({ storageKey, value: [alertStorageKey, initializedKey, shouldDisableWebLocks] }) => {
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
      if (shouldDisableWebLocks) {
        Object.defineProperty(window.navigator, 'locks', {
          configurable: true,
          value: undefined,
        });
      }

      // Init scripts run again on reload. Session storage keeps this destructive setup to the
      // first document so the same test can verify localStorage persistence after navigation.
      if (!window.sessionStorage.getItem(initializedKey)) {
        window.sessionStorage.setItem(initializedKey, 'true');
        window.localStorage.removeItem(storageKey);
        window.localStorage.setItem('procharting.drawings', '[]');
        window.localStorage.removeItem(alertStorageKey);
      }
    },
    {
      storageKey: TEST_ACCOUNT_LAYOUT_STORAGE_KEY,
      value: [ALERT_STORAGE_KEY, INITIALIZED_KEY, disableWebLocks] as const,
    },
  );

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
          ],
        }),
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

const widgetbar = (page: Page) => page.getByRole('toolbar', { name: 'Widget bar' });

const openAlertsWidget = async (page: Page) => {
  const alertsButton = widgetbar(page).getByRole('button', { name: 'Alerts', exact: true });
  if ((await alertsButton.getAttribute('data-active')) !== 'true') await alertsButton.click();
  await expect(page.getByRole('tablist', { name: 'Alerts sections' })).toBeVisible();
};

const openMessageScreen = async (page: Page) => {
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('button', { name: /^Message/ }).click();
  await expect(dialog).toHaveAccessibleName('Edit message');
  await expect(dialog.getByLabel('Alert name')).toBeFocused();
  return dialog;
};

const selectCryptoSymbol = async (page: Page, symbol: string) => {
  await page.getByRole('button', { name: 'Symbol search' }).click();
  await page.getByLabel('Search symbols').fill(symbol);
  const option = page.getByRole('option').filter({ hasText: symbol }).first();
  await expect(option).toBeVisible();
  await option.click();
  await expect(page.getByRole('button', { name: 'Symbol search' })).toContainText(symbol);
  const pairLabel = symbol.endsWith('USDT') ? `${symbol.slice(0, -4)}/USDT` : symbol;
  await expect(page.getByLabel(`${pairLabel} 1D OHLC legend pane 1`)).toBeVisible();
};

const prepareImmediateAlert = async (page: Page, name: string) => {
  await page.getByRole('button', { name: 'Create alert', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Condition 1 operator').selectOption('greater-than');
  await dialog.getByLabel('Condition 1 comparator value').fill('-1');
  await dialog.getByLabel('Alert trigger').selectOption('every-time');
  await openMessageScreen(page);
  await dialog.getByLabel('Alert name').fill(name);
  await dialog.getByRole('button', { name: 'Apply', exact: true }).click();
  return dialog;
};

const readStoredAlertState = (page: Page) =>
  page.evaluate((storageKey) => {
    const stored = JSON.parse(window.localStorage.getItem(storageKey) ?? '{}') as {
      alerts?: Array<{
        name?: string;
        paused?: boolean;
        symbol?: string;
        triggerCount?: number;
      }>;
      logs?: Array<{ alertName?: string; symbol?: string }>;
    };
    return {
      alerts: (stored.alerts ?? [])
        .map(({ name, paused, symbol, triggerCount }) => ({ name, paused, symbol, triggerCount }))
        .sort((left, right) => (left.symbol ?? '').localeCompare(right.symbol ?? '')),
      logs: (stored.logs ?? [])
        .map(({ alertName, symbol }) => ({ alertName, symbol }))
        .sort((left, right) => (left.symbol ?? '').localeCompare(right.symbol ?? '')),
    };
  }, ALERT_STORAGE_KEY);

test.describe('TradingView-style chart alerts', () => {
  test.describe.configure({ timeout: 90_000 });

  test('creates, triggers, manages, persists, edits, and deletes an authenticated alert', async ({
    page,
  }) => {
    await signInAsTestUser(page);
    await installAppMocks(page);
    await page.goto('/');

    const createAlertButton = page.locator('.chart-topbar').getByRole('button', { name: 'Create alert', exact: true });
    await expect(createAlertButton).toBeVisible({ timeout: 60_000 });
    await createAlertButton.click();

    const dialog = page.getByRole('dialog');
    await expect(dialog).toHaveAccessibleName('Create alert on');
    await expect(dialog.getByLabel('Condition 1 source')).toBeFocused();
    await dialog.getByLabel('Condition 1 operator').selectOption('greater-than');
    await dialog.getByLabel('Condition 1 comparator value').fill('-1');
    await dialog.getByLabel('Alert trigger').selectOption('every-time');

    // Escape from a sub-screen returns to the main editor and restores the opener's focus.
    const messageButton = dialog.getByRole('button', { name: /^Message/ });
    await messageButton.click();
    await expect(dialog).toHaveAccessibleName('Edit message');
    await expect(dialog.getByLabel('Alert name')).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveAccessibleName('Create alert on');
    await expect(messageButton).toBeFocused();

    await openMessageScreen(page);
    await dialog.getByLabel('Alert name').fill(ALERT_NAME);
    await dialog.getByRole('textbox', { name: 'Message', exact: true }).fill(ALERT_MESSAGE);
    await dialog.getByRole('button', { name: 'Apply', exact: true }).click();
    await expect(dialog).toHaveAccessibleName('Create alert on');
    await dialog.getByRole('button', { name: 'Create', exact: true }).click();
    await expect(dialog).toHaveCount(0);

    const toast = page.getByRole('status').filter({ hasText: ALERT_NAME });
    await expect(toast).toContainText('BTCUSDT crossed the test threshold at');

    await openAlertsWidget(page);
    const alertRow = page.getByRole('article').filter({ hasText: ALERT_NAME });
    await expect(alertRow).toContainText('Active');
    await expect(alertRow).toContainText('Price Greater Than -1');
    await expect(alertRow).toContainText('Every time');
    await expect(alertRow).toContainText('1 trigger');

    await page.getByRole('tab', { name: 'Log', exact: true }).click();
    const logList = page.getByLabel('Alert trigger log');
    await expect(logList.getByRole('article').filter({ hasText: ALERT_NAME })).toContainText(
      'BTCUSDT crossed the test threshold at',
    );

    await page.getByRole('tab', { name: 'Alerts', exact: true }).click();
    await alertRow.hover();
    await alertRow.getByRole('button', { name: `Pause ${ALERT_NAME}` }).click();
    await expect(alertRow).toContainText('Paused');
    await alertRow.getByRole('button', { name: `Resume ${ALERT_NAME}` }).click();
    await expect(alertRow).toContainText('Active');

    await alertRow.hover();
    await alertRow.getByRole('button', { name: `Edit ${ALERT_NAME}` }).click();
    await expect(dialog).toHaveAccessibleName('Edit alert on');
    await openMessageScreen(page);
    await dialog.getByLabel('Alert name').fill(EDITED_ALERT_NAME);
    await dialog.getByRole('textbox', { name: 'Message', exact: true }).fill(EDITED_ALERT_MESSAGE);
    await dialog.getByRole('button', { name: 'Apply', exact: true }).click();
    await dialog.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(dialog).toHaveCount(0);
    await expect(page.getByRole('article').filter({ hasText: EDITED_ALERT_NAME })).toBeVisible();

    await page.reload();
    await expect(createAlertButton).toBeVisible({ timeout: 60_000 });
    await openAlertsWidget(page);

    const persistedRow = page.getByRole('article').filter({ hasText: EDITED_ALERT_NAME });
    await expect(persistedRow).toContainText('Price Greater Than -1');
    await expect(persistedRow).toContainText('Every time');
    await persistedRow.hover();
    await persistedRow.getByRole('button', { name: `Delete ${EDITED_ALERT_NAME}` }).click();
    await expect(persistedRow).toHaveCount(0);
    await expect(
      page.getByText(
        'Alerts notify you instantly when your conditions are met. Create one to get started.',
        { exact: true },
      ),
    ).toBeVisible();
  });

  test('uses the lease fallback to serialize tabs evaluating different symbols', async ({
    context,
    page,
  }) => {
    await signInAsTestUser(page);
    await installAppMocks(page, { disableWebLocks: true });
    await page.goto('/');
    await expect(page.getByRole('button', { name: 'Create alert', exact: true })).toBeVisible({
      timeout: 60_000,
    });

    const secondPage = await context.newPage();
    await signInAsTestUser(secondPage);
    await installAppMocks(secondPage, { disableWebLocks: true });
    await secondPage.goto('/');
    await expect(secondPage.getByRole('button', { name: 'Create alert', exact: true })).toBeVisible(
      {
        timeout: 60_000,
      },
    );
    await Promise.all([
      expect.poll(() => page.evaluate(() => typeof window.navigator.locks)).toBe('undefined'),
      expect.poll(() => secondPage.evaluate(() => typeof window.navigator.locks)).toBe('undefined'),
    ]);

    await selectCryptoSymbol(secondPage, 'ETHUSDT');
    const [btcDialog, ethDialog] = await Promise.all([
      prepareImmediateAlert(page, BTC_TAB_ALERT_NAME),
      prepareImmediateAlert(secondPage, ETH_TAB_ALERT_NAME),
    ]);
    await Promise.all([
      btcDialog.getByRole('button', { name: 'Create', exact: true }).click(),
      ethDialog.getByRole('button', { name: 'Create', exact: true }).click(),
    ]);
    await Promise.all([expect(btcDialog).toHaveCount(0), expect(ethDialog).toHaveCount(0)]);

    await expect(page.getByRole('status').filter({ hasText: BTC_TAB_ALERT_NAME })).toContainText(
      'BTCUSDT',
    );
    await expect(
      secondPage.getByRole('status').filter({ hasText: ETH_TAB_ALERT_NAME }),
    ).toContainText('ETHUSDT');

    const triggeredState = {
      alerts: [
        { name: BTC_TAB_ALERT_NAME, paused: false, symbol: 'BTCUSDT', triggerCount: 1 },
        { name: ETH_TAB_ALERT_NAME, paused: false, symbol: 'ETHUSDT', triggerCount: 1 },
      ],
      logs: [
        { alertName: BTC_TAB_ALERT_NAME, symbol: 'BTCUSDT' },
        { alertName: ETH_TAB_ALERT_NAME, symbol: 'ETHUSDT' },
      ],
    };
    await expect
      .poll(() => readStoredAlertState(page), { timeout: 15_000 })
      .toEqual(triggeredState);
    await page.waitForTimeout(1_500);
    expect(await readStoredAlertState(page)).toEqual(triggeredState);

    await Promise.all([openAlertsWidget(page), openAlertsWidget(secondPage)]);
    const btcRow = page.getByRole('article').filter({ hasText: BTC_TAB_ALERT_NAME });
    const ethRow = secondPage.getByRole('article').filter({ hasText: ETH_TAB_ALERT_NAME });
    await Promise.all([
      expect(btcRow).toContainText('1 trigger'),
      expect(ethRow).toContainText('1 trigger'),
    ]);

    await ethRow.hover();
    await ethRow.getByRole('button', { name: `Edit ${ETH_TAB_ALERT_NAME}` }).click();
    const editDialog = await openMessageScreen(secondPage);
    await editDialog.getByLabel('Alert name').fill(EDITED_ETH_TAB_ALERT_NAME);
    await editDialog.getByRole('button', { name: 'Apply', exact: true }).click();
    await btcRow.hover();
    await Promise.all([
      btcRow.getByRole('button', { name: `Pause ${BTC_TAB_ALERT_NAME}` }).click(),
      editDialog.getByRole('button', { name: 'Save', exact: true }).click(),
    ]);

    await expect
      .poll(() => readStoredAlertState(page), { timeout: 15_000 })
      .toEqual({
        alerts: [
          { name: BTC_TAB_ALERT_NAME, paused: true, symbol: 'BTCUSDT', triggerCount: 1 },
          {
            name: EDITED_ETH_TAB_ALERT_NAME,
            paused: false,
            symbol: 'ETHUSDT',
            triggerCount: 1,
          },
        ],
        logs: triggeredState.logs,
      });
    await Promise.all([
      expect(btcRow).toContainText('Paused'),
      expect(
        secondPage.getByRole('article').filter({ hasText: EDITED_ETH_TAB_ALERT_NAME }),
      ).toBeVisible(),
    ]);
    await secondPage.close();
  });

  test('keeps the editor open and reports a durable-storage failure', async ({ page }) => {
    await page.addInitScript((alertStorageKey) => {
      const nativeSetItem = Storage.prototype.setItem;
      Storage.prototype.setItem = function setItem(key: string, value: string) {
        if (key === alertStorageKey) {
          throw new DOMException('Storage quota exceeded.', 'QuotaExceededError');
        }
        return nativeSetItem.call(this, key, value);
      };
    }, ALERT_STORAGE_KEY);
    await signInAsTestUser(page);
    await installAppMocks(page);
    await page.goto('/');

    await page.getByRole('button', { name: 'Create alert', exact: true }).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByLabel('Condition 1 operator').selectOption('greater-than');
    await dialog.getByLabel('Condition 1 comparator value').fill('-1');
    await dialog.getByRole('button', { name: 'Create', exact: true }).click();

    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole('alert')).toContainText(
      'Chart alert changes could not be saved in this browser.',
    );
    await expect
      .poll(() => page.evaluate((key) => window.localStorage.getItem(key), ALERT_STORAGE_KEY))
      .toBeNull();
  });

  test('keeps a direct mobile alert entry filling the bar without horizontal overflow', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await signInAsTestUser(page);
    await installAppMocks(page);
    await page.goto('/');

    // The phone command bar is 38px (design/DESIGN.md § Responsive Behavior — the
    // height measured off the TradingView reference), so the entry takes the whole
    // row rather than the 44px square it keeps on a tablet: a 44px child would
    // inflate the bar, and every pixel the bar gains is a pixel of chart lost.
    const mobileAlertButton = page.locator('.mobile-alert-command');
    await expect(mobileAlertButton).toBeVisible({ timeout: 60_000 });
    const buttonBox = await mobileAlertButton.boundingBox();
    const barBox = await page.locator('.chart-topbar').boundingBox();
    expect(buttonBox?.height ?? 0).toBeGreaterThanOrEqual((barBox?.height ?? 0) - 1);
    expect(buttonBox?.width ?? 0).toBeGreaterThanOrEqual(38);
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth === document.documentElement.clientWidth,
      ),
    ).toBe(true);

    await mobileAlertButton.click();
    await expect(page.getByRole('dialog')).toHaveAccessibleName('Create alert on');
    const closeButton = page.getByRole('button', { name: 'Close alert editor' });
    await expect
      .poll(async () => (await closeButton.boundingBox())?.height ?? 0)
      .toBeGreaterThanOrEqual(44);
    await expect
      .poll(async () => (await closeButton.boundingBox())?.width ?? 0)
      .toBeGreaterThanOrEqual(44);
  });
});
