import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import type { ChartAlert } from '../../features/chart/lib/chart-alerts';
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

/** A once-only Price Crossing 8.75 alert on a weekly chart, as the account stores it. */
const createWeeklyAlertDefinition = (
  symbol: string,
  name: string,
  emailEnabled: boolean,
  createdAt: number,
) => ({
  version: 1,
  symbol,
  exchange: 'Stocks',
  interval: '1w',
  currency: 'USD',
  conditions: [
    {
      kind: 'comparison',
      source: { id: 'price.close', label: 'Price', kind: 'price' },
      operator: 'crossing',
      comparator: { kind: 'value', value: 8.75 },
    },
  ],
  trigger: 'once',
  expiration: 'open-ended',
  expiresAt: null,
  schedule: { kind: 'always' },
  notifications: {
    browser: false,
    inApp: true,
    sound: { enabled: true, cadence: 'once' },
    webhookUrl: null,
    email: emailEnabled,
    alternativeEmail: false,
  },
  name,
  message: '',
  createdAt,
});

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

  test('syncs alerts with the account and fires only triggers the account records', async ({
    page,
  }) => {
    type Row = {
      id: string;
      client_id: string;
      definition: Record<string, unknown>;
      time_zone: string;
      paused: boolean;
      client_updated_at: string;
      trigger_count: number;
      last_triggered_at: string | null;
      created_at: string;
      deleted_at: string | null;
    };
    const userId = '00000000-0000-4000-8000-0000000000e2';
    const rows = new Map<string, Row>();
    const events: { id: string; triggered_at: string; alert_name: string; symbol: string;
      condition_summary: string; message: string; chart_alerts: { client_id: string } }[] = [];
    const upserts: Row[] = [];
    const tombstones: string[] = [];
    let refuseClaims = false;
    let claimCount = 0;
    let uuidCounter = 0;
    const nextUuid = () =>
      `00000000-0000-4000-8000-${(++uuidCounter).toString().padStart(12, '0')}`;

    // An alert another device saved: every-time, always true, so it fires on the first bar.
    const accountOnlyAt = new Date(Date.now() - 60_000).toISOString();
    rows.set('alert:account-only', {
      id: nextUuid(),
      client_id: 'alert:account-only',
      definition: {
        version: 1,
        symbol: 'BTCUSDT',
        exchange: 'Binance',
        interval: '1d',
        currency: 'USDT',
        conditions: [
          {
            kind: 'comparison',
            source: { id: 'price.close', label: 'Price', kind: 'price' },
            operator: 'greater-than',
            comparator: { kind: 'value', value: -1 },
          },
        ],
        trigger: 'every-time',
        expiration: 'open-ended',
        expiresAt: null,
        schedule: { kind: 'always' },
        notifications: {
          browser: false,
          inApp: true,
          sound: { enabled: false, cadence: 'once' },
          webhookUrl: null,
          email: false,
          alternativeEmail: false,
        },
        name: 'Saved on another device',
        message: 'From the account',
        createdAt: Date.parse(accountOnlyAt),
      },
      time_zone: 'UTC',
      paused: false,
      client_updated_at: accountOnlyAt,
      trigger_count: 0,
      last_triggered_at: null,
      created_at: accountOnlyAt,
      deleted_at: null,
    });

    await signInAsTestUser(page);
    await installAppMocks(page);
    // A once alert this browser fired before account sync existed (on a symbol not on screen).
    const firedAt = Date.now() - 3_600_000;
    await page.addInitScript(
      ({ storageKey, firedAt: firedTime }) => {
        if (window.sessionStorage.getItem('procharting.e2e.fired-once-seeded')) return;
        window.sessionStorage.setItem('procharting.e2e.fired-once-seeded', 'true');
        window.localStorage.setItem(
          storageKey,
          JSON.stringify({
            version: 1,
            alerts: [
              {
                version: 1,
                id: 'alert:fired-once',
                symbol: 'ETHUSDT',
                exchange: 'Binance',
                interval: '1d',
                currency: 'USDT',
                conditions: [
                  {
                    kind: 'comparison',
                    source: { id: 'price.close', label: 'Price', kind: 'price' },
                    operator: 'greater-than',
                    comparator: { kind: 'value', value: 1 },
                  },
                ],
                trigger: 'once',
                expiration: 'open-ended',
                expiresAt: null,
                schedule: { kind: 'always' },
                notifications: {
                  browser: false,
                  inApp: true,
                  sound: { enabled: false, cadence: 'once' },
                  webhookUrl: null,
                  email: false,
                  alternativeEmail: false,
                },
                name: 'Fired before sync',
                message: '',
                paused: false,
                createdAt: firedTime - 1_000,
                updatedAt: firedTime - 1_000,
                triggerCount: 1,
                lastTriggeredAt: firedTime,
              },
            ],
            logs: [],
          }),
        );
      },
      { storageKey: ALERT_STORAGE_KEY, firedAt },
    );
    const raises: Record<string, unknown>[] = [];
    await page.route(
      (url) => url.pathname === '/rest/v1/rpc/raise_chart_alert_trigger_state',
      async (route) => {
        raises.push(route.request().postDataJSON() as Record<string, unknown>);
        await route.fulfill({ json: true });
      },
    );
    await page.route(
      (url) => url.pathname === '/rest/v1/chart_alerts',
      async (route) => {
        const request = route.request();
        if (request.method() === 'GET') {
          await route.fulfill({ json: [...rows.values()] });
          return;
        }
        if (request.method() === 'POST') {
          const body = request.postDataJSON() as Row | Row[];
          const payload = Array.isArray(body) ? body[0]! : body;
          const existing = rows.get(payload.client_id);
          const row: Row = {
            ...payload,
            id: existing?.id ?? nextUuid(),
            trigger_count: existing?.trigger_count ?? 0,
            last_triggered_at: existing?.last_triggered_at ?? null,
            created_at: existing?.created_at ?? new Date().toISOString(),
          };
          rows.set(row.client_id, row);
          upserts.push(row);
          await route.fulfill({ json: [row], status: 201 });
          return;
        }
        if (request.method() === 'PATCH') {
          const clientId = new URL(request.url()).searchParams.get('client_id')?.replace(/^eq\./, '');
          const patch = request.postDataJSON() as Partial<Row>;
          const row = clientId ? rows.get(clientId) : undefined;
          if (row && clientId) {
            rows.set(clientId, { ...row, ...patch });
            tombstones.push(clientId);
          }
          await route.fulfill({ status: 204, body: '' });
          return;
        }
        await route.fulfill({ status: 405, body: '' });
      },
    );
    await page.route(
      (url) => url.pathname === '/rest/v1/chart_alert_events',
      async (route) => {
        if (route.request().method() === 'DELETE') {
          events.length = 0;
          await route.fulfill({ status: 204, body: '' });
          return;
        }
        await route.fulfill({ json: [...events].reverse() });
      },
    );
    await page.route(
      (url) => url.pathname === '/rest/v1/rpc/claim_chart_alert_trigger',
      async (route) => {
        const body = route.request().postDataJSON() as {
          p_alert_id: string;
          p_alert_name: string;
          p_condition_summary: string;
          p_message: string;
        };
        claimCount += 1;
        const row = [...rows.values()].find((candidate) => candidate.id === body.p_alert_id);
        if (!row) {
          await route.fulfill({ json: null });
          return;
        }
        // A refused claim stands for another device that recorded the trigger first.
        row.trigger_count += 1;
        row.last_triggered_at = new Date().toISOString();
        if (refuseClaims) {
          await route.fulfill({ json: null });
          return;
        }
        const id = nextUuid();
        events.push({
          id,
          triggered_at: row.last_triggered_at,
          alert_name: body.p_alert_name,
          symbol: String(row.definition.symbol),
          condition_summary: body.p_condition_summary,
          message: body.p_message,
          chart_alerts: { client_id: row.client_id },
        });
        await route.fulfill({ json: id });
      },
    );

    await page.goto('/');
    await expect(page.getByRole('button', { name: 'Create alert', exact: true })).toBeVisible({
      timeout: 60_000,
    });

    // The imported alert that already fired raises the account's copy of the same version.
    await expect.poll(() => raises.length).toBeGreaterThanOrEqual(1);
    expect(raises[0]).toEqual({
      p_alert_id: rows.get('alert:fired-once')?.id,
      p_client_updated_at: new Date(firedAt - 1_000).toISOString(),
      p_trigger_count: 1,
      p_last_triggered_at: new Date(firedAt).toISOString(),
    });

    // The account's alert is adopted and fires through a claim the account recorded.
    await expect(
      page.getByRole('status').filter({ hasText: 'Saved on another device' }),
    ).toContainText('From the account');
    expect(claimCount).toBeGreaterThanOrEqual(1);
    expect(events.map((event) => event.alert_name)).toContain('Saved on another device');
    await openAlertsWidget(page);
    await expect(page.getByRole('article').filter({ hasText: 'Saved on another device' })).toBeVisible();
    const storedLogIds = await page.evaluate(
      (storageKey) =>
        (JSON.parse(window.localStorage.getItem(storageKey) ?? '{}') as { logs?: { id: string }[] })
          .logs?.map((log) => log.id) ?? [],
      ALERT_STORAGE_KEY,
    );
    expect(storedLogIds).toContain(events[0]!.id);

    // A new alert is saved to the account with this browser's id and time zone. The account
    // refuses its trigger, so this browser shows nothing for it.
    refuseClaims = true;
    await page.getByLabel('Chart controls').getByRole('button', { name: 'Create alert' }).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByLabel('Condition 1 operator').selectOption('greater-than');
    await dialog.getByLabel('Condition 1 comparator value').fill('-1');
    await dialog.getByLabel('Alert trigger').selectOption('every-time');
    await openMessageScreen(page);
    await dialog.getByLabel('Alert name').fill('Refused by the account');
    await dialog.getByRole('button', { name: 'Apply', exact: true }).click();
    await dialog.getByRole('button', { name: 'Create', exact: true }).click();
    await expect(dialog).toHaveCount(0);
    await expect
      .poll(() => upserts.find((row) => row.definition.name === 'Refused by the account'))
      .toBeTruthy();
    const saved = upserts.find((row) => row.definition.name === 'Refused by the account')!;
    expect(saved.client_id).toMatch(/^alert:/);
    expect(saved.time_zone.length).toBeGreaterThan(0);
    expect(Object.keys(saved.definition)).not.toContain('triggerCount');
    await expect.poll(() => rows.get(saved.client_id)?.trigger_count ?? 0).toBeGreaterThanOrEqual(1);
    await page.waitForTimeout(2_000);
    await expect(page.getByRole('status').filter({ hasText: 'Refused by the account' })).toHaveCount(0);
    await expect
      .poll(async () => (await readStoredAlertState(page)).alerts.find(
        (alert) => alert.name === 'Refused by the account',
      )?.triggerCount)
      .toBeGreaterThanOrEqual(1);
    // Nothing was recorded for it here: the account's log has no entry, and neither does this
    // browser's (a toast would only queue behind the first alert's, so the log is the check).
    expect(
      (await readStoredAlertState(page)).logs.filter((log) => log.alertName === 'Refused by the account'),
    ).toEqual([]);

    // Deleting tombstones the account's row.
    const row = page.getByRole('article').filter({ hasText: 'Refused by the account' });
    await row.hover();
    await row.getByRole('button', { name: 'Delete Refused by the account' }).click();
    await expect(row).toHaveCount(0);
    await expect.poll(() => tombstones).toContain(saved.client_id);
    expect(rows.get(saved.client_id)?.deleted_at).toBeTruthy();
    expect(userId).toBe(ALERT_STORAGE_KEY.split(':user:')[1]);
  });

  test('Send email can be switched on for a price alert and is unavailable for an indicator alert', async ({
    page,
  }) => {
    await signInAsTestUser(page);
    await installAppMocks(page);
    await page.goto('/');
    const createAlertButton = page.locator('.chart-topbar').getByRole('button', { name: 'Create alert', exact: true });
    await expect(createAlertButton).toBeVisible({ timeout: 60_000 });

    await createAlertButton.click();
    const dialog = page.getByRole('dialog');
    await dialog.getByLabel('Condition 1 operator').selectOption('greater-than');
    await dialog.getByLabel('Condition 1 comparator value').fill('1000000');
    await dialog.getByRole('button', { name: /^Notifications/ }).click();
    const email = dialog.getByRole('checkbox', { name: /^Send email Sends to your account email/ });
    await expect(email).toBeEnabled();
    await expect(email).not.toBeChecked();
    await email.check();
    await dialog.getByRole('button', { name: 'Apply', exact: true }).click();
    await expect(dialog.getByRole('button', { name: /^Notifications/ })).toContainText('Email');
    await dialog.getByRole('button', { name: 'Create', exact: true }).click();
    await expect(dialog).toHaveCount(0);
    const stored = await page.evaluate(
      (storageKey) =>
        (JSON.parse(window.localStorage.getItem(storageKey) ?? '{}') as {
          alerts?: { notifications: { email: boolean } }[];
        }).alerts?.map((alert) => alert.notifications.email),
      ALERT_STORAGE_KEY,
    );
    expect(stored).toEqual([true]);

    // An indicator source: the server cannot compute it, so email is off and says why.
    await createAlertButton.click();
    const source = dialog.getByLabel('Condition 1 source');
    const indicatorValue = await source.evaluate((select) => {
      const option = [...(select as HTMLSelectElement).options].find((entry) => entry.textContent?.includes('·'));
      return option?.value ?? null;
    });
    expect(indicatorValue, 'the default chart has an indicator line').not.toBeNull();
    await source.selectOption(indicatorValue!);
    await dialog.getByRole('button', { name: /^Notifications/ }).click();
    const unavailable = dialog.getByRole('checkbox', { name: /^Send email — unavailable/ });
    await expect(unavailable).toBeDisabled();
    await expect(unavailable).not.toBeChecked();
    await expect(dialog).toContainText(
      'Email works for price, volume and drawn-line conditions. This alert reads an indicator.',
    );
  });

  test('an alert the alerts service evaluates is Active with its chart closed', async ({
    page,
  }) => {
    // The chart opens on BTCUSDT, so no pane has any of these symbols.
    const savedAt = Date.now() - 60_000;
    const createAccountRow = (id: string, symbol: string, name: string, emailEnabled: boolean) => ({
      id,
      client_id: `alert:${id}`,
      definition: createWeeklyAlertDefinition(symbol, name, emailEnabled, savedAt),
      time_zone: 'UTC',
      paused: false,
      client_updated_at: new Date(savedAt).toISOString(),
      trigger_count: 0,
      last_triggered_at: null,
      created_at: new Date(savedAt).toISOString(),
      deleted_at: null,
    });
    const rows = [
      createAccountRow(
        '10000000-0000-4000-8000-000000000001',
        'STOCK:INNV',
        'INNV with email',
        true,
      ),
      createAccountRow(
        '10000000-0000-4000-8000-000000000002',
        'STOCK:BEAM',
        'BEAM without email',
        false,
      ),
      createAccountRow(
        '10000000-0000-4000-8000-000000000003',
        'BTCUSDT/ETHUSDT',
        'Ratio with email',
        true,
      ),
    ];
    // Saves are answered but never added to the pull, so only a save can mark a new alert.
    const savedNames: string[] = [];
    await signInAsTestUser(page);
    await installAppMocks(page);
    await page.route(
      (url) => url.pathname === '/rest/v1/chart_alerts',
      async (route) => {
        const request = route.request();
        if (request.method() === 'GET') {
          await route.fulfill({ json: rows });
          return;
        }
        if (request.method() === 'POST') {
          const body = request.postDataJSON() as unknown;
          const payload = (Array.isArray(body) ? body[0] : body) as {
            definition: { name: string };
          };
          savedNames.push(payload.definition.name);
          await route.fulfill({
            json: [
              {
                ...payload,
                id: '10000000-0000-4000-8000-000000000004',
                trigger_count: 0,
                last_triggered_at: null,
                created_at: new Date().toISOString(),
              },
            ],
            status: 201,
          });
          return;
        }
        await route.fulfill({ status: 405, body: '' });
      },
    );
    await page.route(
      (url) => url.pathname === '/rest/v1/chart_alert_events',
      async (route) => {
        await route.fulfill({ json: [] });
      },
    );

    await page.goto('/');
    await expect(page.getByRole('button', { name: 'Create alert', exact: true })).toBeVisible({
      timeout: 60_000,
    });
    await openAlertsWidget(page);

    // Price only, a symbol the service can request: the service watches it, email on or off.
    await expect(page.getByRole('article', { name: 'INNV with email, Active' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Pause INNV with email' })).toBeEnabled();
    await expect(page.getByRole('article', { name: 'BEAM without email, Active' })).toBeVisible();
    // Email on, but the service cannot request a ratio series.
    await expect(
      page.getByRole('article', { name: 'Ratio with email, Unmonitored' }),
    ).toBeVisible();

    // The reported flow: create an alert with Send email on, then leave its chart.
    await page
      .locator('.chart-topbar')
      .getByRole('button', { name: 'Create alert', exact: true })
      .click();
    const dialog = page.getByRole('dialog');
    await dialog.getByLabel('Condition 1 operator').selectOption('greater-than');
    await dialog.getByLabel('Condition 1 comparator value').fill('1000000');
    await dialog.getByRole('button', { name: /^Notifications/ }).click();
    await dialog.getByRole('checkbox', { name: /^Send email Sends to your account email/ }).check();
    await dialog.getByRole('button', { name: 'Apply', exact: true }).click();
    await openMessageScreen(page);
    await dialog.getByLabel('Alert name').fill('Created with email');
    await dialog.getByRole('button', { name: 'Apply', exact: true }).click();
    await dialog.getByRole('button', { name: 'Create', exact: true }).click();
    await expect(dialog).toHaveCount(0);
    await expect.poll(() => savedNames).toContain('Created with email');
    await selectCryptoSymbol(page, 'ETHUSDT');
    await expect(page.getByRole('article', { name: 'Created with email, Active' })).toBeVisible();
  });

  test('an email alert stays Unmonitored while the account cannot be reached', async ({ page }) => {
    const savedAt = Date.now() - 60_000;
    await signInAsTestUser(page);
    await installAppMocks(page);
    await page.addInitScript(
      ({ storageKey, alert }) => {
        if (window.sessionStorage.getItem('procharting.e2e.email-alert-seeded')) return;
        window.sessionStorage.setItem('procharting.e2e.email-alert-seeded', 'true');
        window.localStorage.setItem(
          storageKey,
          JSON.stringify({ version: 1, alerts: [alert], logs: [] }),
        );
      },
      {
        storageKey: ALERT_STORAGE_KEY,
        alert: {
          ...createWeeklyAlertDefinition('STOCK:INNV', 'INNV with email', true, savedAt),
          id: 'alert:local-only',
          paused: false,
          updatedAt: savedAt,
          triggerCount: 0,
        },
      },
    );
    // No route for /rest/v1/chart_alerts: the dev server answers 404, so the pull fails.
    const pull = page.waitForResponse((response) =>
      new URL(response.url()).pathname.endsWith('/rest/v1/chart_alerts'),
    );

    await page.goto('/');
    await expect(page.getByRole('button', { name: 'Create alert', exact: true })).toBeVisible({
      timeout: 60_000,
    });
    expect((await pull).ok()).toBe(false);
    await openAlertsWidget(page);
    await expect(page.getByRole('article', { name: 'INNV with email, Unmonitored' })).toContainText(
      'Open STOCK:INNV · 1w with this source to monitor it.',
    );
  });

  test('a trigger the alerts service records is announced once across tabs, with its sound', async ({
    context,
    page,
  }) => {
    const savedAt = Date.now() - 3_600_000;
    const iso = (time: number) => new Date(time).toISOString();
    const createAccountRow = (
      id: string,
      name: string,
      symbol: string,
      fired: { count: number; at: string | null },
    ) => ({
      id,
      client_id: `alert:${id}`,
      // Toast and sound on, email off: before the change only an open chart of it watched it.
      definition: createWeeklyAlertDefinition(symbol, name, false, savedAt),
      time_zone: 'UTC',
      paused: false,
      client_updated_at: iso(savedAt),
      trigger_count: fired.count,
      last_triggered_at: fired.at,
      created_at: iso(savedAt),
      deleted_at: null,
    });
    const firedEarlierAt = iso(Date.now() - 1_800_000);
    const rows = [
      createAccountRow(
        '10000000-0000-4000-8000-0000000000b1',
        'BEAM toast and sound',
        'STOCK:BEAM',
        {
          count: 0,
          at: null,
        },
      ),
      createAccountRow('10000000-0000-4000-8000-0000000000b2', 'ONDS fired earlier', 'STOCK:ONDS', {
        count: 1,
        at: firedEarlierAt,
      }),
    ];
    const serverEvent = (id: string, row: (typeof rows)[number], triggeredAt: string) => ({
      id,
      triggered_at: triggeredAt,
      alert_name: row.definition.name,
      symbol: row.definition.symbol,
      condition_summary: 'Price Crossing 8.75',
      message: `${row.definition.symbol} crossed 8.75`,
      chart_alerts: { client_id: row.client_id },
    });
    // Recorded half an hour ago while no browser was open: it joins the Log, unannounced.
    const events = [serverEvent('20000000-0000-4000-8000-000000000001', rows[1]!, firedEarlierAt)];

    // Both tabs share the account, so its routes are the context's.
    await context.route(
      (url) => url.pathname === '/rest/v1/chart_alerts',
      async (route) => {
        if (route.request().method() === 'GET') {
          await route.fulfill({ json: rows });
          return;
        }
        await route.fulfill({ status: 405, body: '' });
      },
    );
    await context.route(
      (url) => url.pathname === '/rest/v1/chart_alert_events',
      async (route) => {
        const newestFirst = [...events].sort((first, second) =>
          second.triggered_at.localeCompare(first.triggered_at),
        );
        await route.fulfill({ json: newestFirst });
      },
    );
    // Sounds are counted, not played: an oscillator start is one sound.
    await context.addInitScript(() => {
      const counter = window as typeof window & { __alertSounds?: number };
      counter.__alertSounds = 0;
      const param = { setValueAtTime() {}, exponentialRampToValueAtTime() {} };
      class CountingAudioContext {
        state = 'running';
        currentTime = 0;
        destination = {};
        resume() {
          return Promise.resolve();
        }
        close() {
          return Promise.resolve();
        }
        createGain() {
          return { gain: param, connect() {} };
        }
        createOscillator() {
          return {
            type: 'sine',
            frequency: param,
            connect() {},
            start() {
              counter.__alertSounds = (counter.__alertSounds ?? 0) + 1;
            },
            stop() {},
          };
        }
      }
      Object.assign(window, { AudioContext: CountingAudioContext });
    });

    await signInAsTestUser(page);
    await installAppMocks(page);
    await page.goto('/');
    await expect(page.getByRole('button', { name: 'Create alert', exact: true })).toBeVisible({
      timeout: 60_000,
    });
    // The chart shows BTCUSDT: no pane has either alert's symbol, and email is off.
    await openAlertsWidget(page);
    await expect(page.getByRole('article', { name: 'BEAM toast and sound, Active' })).toBeVisible();
    await expect
      .poll(async () => (await readStoredAlertState(page)).logs)
      .toEqual([{ alertName: 'ONDS fired earlier', symbol: 'STOCK:ONDS' }]);

    const secondPage = await context.newPage();
    await signInAsTestUser(secondPage);
    await installAppMocks(secondPage);
    await secondPage.goto('/');
    // It opens with the Alerts panel the first tab left open: the chart's own button.
    await expect(
      secondPage.getByLabel('Chart controls').getByRole('button', { name: 'Create alert' }),
    ).toBeVisible({ timeout: 60_000 });
    const pages = [page, secondPage];
    const toastsOf = (title: string) =>
      Promise.all(
        pages.map((tab) => tab.getByRole('status').filter({ hasText: title }).count()),
      ).then((counts) => counts.reduce((sum, count) => sum + count, 0));
    const soundsPlayed = () =>
      Promise.all(
        pages.map((tab) =>
          tab.evaluate(
            () => (window as typeof window & { __alertSounds?: number }).__alertSounds ?? 0,
          ),
        ),
      ).then((counts) => counts.reduce((sum, count) => sum + count, 0));
    expect(await toastsOf('ONDS fired earlier')).toBe(0);

    // The alerts service records a BEAM crossing while no chart of it is open.
    const firedNowAt = iso(Date.now());
    rows[0]!.trigger_count = 1;
    rows[0]!.last_triggered_at = firedNowAt;
    events.push(serverEvent('20000000-0000-4000-8000-000000000002', rows[0]!, firedNowAt));

    // The 15 s event check finds it with no focus or reload; one tab announces it.
    await expect.poll(() => toastsOf('BEAM toast and sound'), { timeout: 30_000 }).toBe(1);
    const announcing = (await page
      .getByRole('status')
      .filter({ hasText: 'BEAM toast and sound' })
      .count())
      ? page
      : secondPage;
    const toast = announcing.getByRole('status').filter({ hasText: 'BEAM toast and sound' });
    await expect(toast).toContainText('STOCK:BEAM crossed 8.75');
    await expect.poll(soundsPlayed).toBe(1);
    await toast.getByRole('button', { name: 'Dismiss BEAM toast and sound alert' }).click();

    // Full syncs in both tabs bring the same event again: nothing is announced twice.
    await Promise.all(
      pages.map((tab) => tab.evaluate(() => window.dispatchEvent(new Event('focus')))),
    );
    await page.waitForTimeout(3_000);
    expect(await toastsOf('BEAM toast and sound')).toBe(0);
    expect(await toastsOf('ONDS fired earlier')).toBe(0);
    expect(await soundsPlayed()).toBe(1);
    expect((await readStoredAlertState(page)).logs).toEqual([
      { alertName: 'BEAM toast and sound', symbol: 'STOCK:BEAM' },
      { alertName: 'ONDS fired earlier', symbol: 'STOCK:ONDS' },
    ]);
    await secondPage.close();
  });

  test('the unsubscribe link opens a confirm page, and only its button stops the emails', async ({ page }) => {
    const alertId = '30000000-0000-4000-8000-000000000001';
    const statusLine = page.locator('.auth-recovery-card .auth-dialog-status');
    const posts: string[] = [];
    page.on('request', (request) => {
      if (request.method() === 'POST' && new URL(request.url()).pathname === '/api/alerts/unsubscribe') {
        posts.push(request.url());
      }
    });

    // The link from the email: GET changes nothing and lands on the confirm page.
    // Relative, so behind the proxy it stays on the address the email link opened.
    const redirect = await page.request.get(`/api/alerts/unsubscribe?alert=${alertId}&token=abc`, {
      maxRedirects: 0,
    });
    expect(redirect.status()).toBe(303);
    expect(redirect.headers().location).toBe(`/alerts/unsubscribe?alert=${alertId}&token=abc`);
    await page.goto(`/api/alerts/unsubscribe?alert=${alertId}&token=abc`);
    await expect(page).toHaveURL(new RegExp(`/alerts/unsubscribe\\?alert=${alertId}&token=abc$`));
    await expect(page.getByRole('heading', { name: 'Stop emails for this alert' })).toBeVisible();
    expect(posts).toEqual([]);

    // This dev server has no ALERTS_UNSUBSCRIBE_SECRET: the real route answers 503.
    await page.getByRole('button', { name: 'Stop emails' }).click();
    await expect(statusLine).toHaveAttribute('data-tone', 'error');
    await expect(statusLine).toContainText('Unsubscribing is not available right now.');
    expect(posts).toHaveLength(1);

    await page.route(
      (url) => url.pathname === '/api/alerts/unsubscribe',
      (route) =>
        route.fulfill({ status: 200, json: { ok: true, message: 'Emails for this alert are off.' } }),
    );
    await page.getByRole('button', { name: 'Try again' }).click();
    await expect(statusLine).toHaveAttribute('data-tone', 'success');
    await expect(statusLine).toContainText('Emails for this alert are off.');
    await expect(page.getByRole('button', { name: /Stop emails|Try again/ })).toHaveCount(0);
    await expect(page.getByRole('link', { name: 'Return to market desk' })).toBeVisible();

    // A link without its token says so and offers nothing to press.
    await page.goto('/alerts/unsubscribe');
    await expect(statusLine).toContainText('This unsubscribe link is incomplete.');
    await expect(page.getByRole('button', { name: 'Stop emails' })).toHaveCount(0);
  });

  test('an alert on a drawn line fires on it, follows it when it moves, and goes with it', async ({
    page,
  }) => {
    const lineId = 'horizontal-line-e2e-alert';
    await signInAsTestUser(page);
    await installAppMocks(page);
    // The mock's last close is 124.9; the line starts below it.
    await page.addInitScript(
      ({ id, time }) => {
        if (window.sessionStorage.getItem('e2e.line-alert.seeded')) return;
        window.sessionStorage.setItem('e2e.line-alert.seeded', 'true');
        window.localStorage.setItem(
          'procharting.drawings',
          JSON.stringify([
            {
              id,
              kind: 'horizontal-line',
              paneIndex: 0,
              symbol: 'BTCUSDT',
              anchors: [{ logicalIndex: 200, price: 120, time }],
              createdAt: time,
              updatedAt: time,
            },
          ]),
        );
      },
      { id: lineId, time: Date.UTC(2026, 0, 1) + 200 * 86_400_000 },
    );
    await page.goto('/');
    const canvas = page.locator('[data-pane-row="price"] canvas.chart-canvas').first();
    await expect(canvas).toHaveAttribute('data-drawings-count', '1', { timeout: 60_000 });

    const readLineAlerts = () =>
      page.evaluate((storageKey) => {
        const stored = JSON.parse(window.localStorage.getItem(storageKey) ?? '{}') as {
          alerts?: Array<{
            triggerCount: number;
            conditions: Array<{ comparator: { kind: string; drawingId?: string; line?: { points: Array<{ price: number }> } } }>;
          }>;
        };
        return (stored.alerts ?? []).map((alert) => ({
          kind: alert.conditions[0]?.comparator.kind,
          drawingId: alert.conditions[0]?.comparator.drawingId,
          price: alert.conditions[0]?.comparator.line?.points[0]?.price,
          triggerCount: alert.triggerCount,
        }));
      }, ALERT_STORAGE_KEY);

    await page.getByRole('button', { name: 'Object tree and data window' }).click();
    await page.locator('.wb-tree-row.wb-tree-drawing').first().click();
    const alarm = page.getByRole('button', { name: 'Add alert on Horizontal line' });
    await expect(alarm).toHaveAttribute('data-active', 'false');
    await alarm.click();

    const dialog = page.getByRole('dialog');
    await expect(dialog).toHaveAccessibleName('Create alert on');
    const comparator = dialog.getByLabel('Condition 1 comparator type');
    await expect(comparator).toHaveValue(`drawing:${lineId}:base`);
    await expect(comparator.locator('option:checked')).toHaveText('Horizontal line');
    await expect(dialog.getByLabel('Condition 1 operator')).toHaveValue('crossing');
    await expect(dialog.getByLabel('Condition 1 comparator value')).toHaveCount(0);
    await dialog.getByRole('button', { name: /^Notifications/ }).click();
    await expect(dialog.getByRole('checkbox', { name: /^Send email Sends to your account email/ })).toBeEnabled();
    await dialog.getByRole('button', { name: 'Back' }).click();
    await dialog.getByLabel('Condition 1 operator').selectOption('greater-than');
    await dialog.getByLabel('Alert trigger').selectOption('every-time');
    await dialog.getByRole('button', { name: 'Create', exact: true }).click();
    await expect(dialog).toBeHidden();

    // 124.9 is above the line at 120, so it fires.
    await expect
      .poll(readLineAlerts)
      .toEqual([{ kind: 'drawing', drawingId: lineId, price: 120, triggerCount: 1 }]);

    // Moving the line to 130 moves the alert: it re-arms, and 124.9 is below the new line.
    await page.locator('.wb-tree-row.wb-tree-drawing').first().click();
    await expect(alarm).toHaveAttribute('data-active', 'true');
    await page.getByRole('button', { name: 'Drawing settings' }).click();
    await page.getByRole('tab', { name: 'Coordinates' }).click();
    await page.getByLabel('Point 1 price').fill('130');
    await page.getByRole('button', { name: 'Ok', exact: true }).click();
    await expect
      .poll(readLineAlerts)
      .toEqual([{ kind: 'drawing', drawingId: lineId, price: 130, triggerCount: 0 }]);
    await page.waitForTimeout(1_500);
    expect((await readLineAlerts())[0]?.triggerCount).toBe(0);

    // Deleting the line deletes its alert.
    await page.locator('.wb-tree-row.wb-tree-drawing').first().click();
    await page.getByRole('button', { name: 'Delete drawing', exact: true }).click();
    await expect(canvas).toHaveAttribute('data-drawings-count', '0');
    await expect.poll(readLineAlerts).toEqual([]);
  });

  const LINE_CREATED_AT = 1_784_505_600_000;
  // Stored without an id, so every version names it by kind, date and position.
  const createLine = (symbol: string, price: number, updatedAt: number) => ({
    kind: 'horizontal-line',
    paneIndex: 0,
    symbol,
    anchors: [{ logicalIndex: 200, price, time: Date.UTC(2026, 0, 1) + 200 * 86_400_000 }],
    createdAt: LINE_CREATED_AT,
    updatedAt,
  });
  /** A tab of the same browser that writes the drawing list as an older version does. */
  const openOlderTab = async (context: BrowserContext) => {
    const olderTab = await context.newPage();
    await olderTab.route('**/__older-tab', (route) =>
      route.fulfill({ body: '<!doctype html>', contentType: 'text/html' }),
    );
    await olderTab.goto('/__older-tab');
    return (lines: unknown[]) =>
      olderTab.evaluate(
        (value) => localStorage.setItem('procharting.drawings', value),
        JSON.stringify(lines),
      );
  };
  const readLineAlerts = (page: Page) =>
    page.evaluate((storageKey) => {
      const { alerts = [] } = JSON.parse(localStorage.getItem(storageKey) ?? '{}');
      return alerts.map((alert: ChartAlert) => {
        const [condition] = alert.conditions;
        const line =
          condition?.kind === 'comparison' && condition.comparator.kind === 'drawing'
            ? condition.comparator
            : null;
        return {
          symbol: alert.symbol,
          drawingId: line?.drawingId,
          price: line?.line.points[0].price,
          triggerCount: alert.triggerCount,
        };
      });
    }, ALERT_STORAGE_KEY);

  const installPriceFeed = (page: Page) =>
    page.addInitScript(() => {
      const sockets: MockWebSocket[] = [];
      class MockWebSocket {
        static readonly CONNECTING = 0;
        static readonly OPEN = 1;
        static readonly CLOSING = 2;
        static readonly CLOSED = 3;
        readyState = MockWebSocket.CONNECTING;
        onmessage: ((event: MessageEvent) => void) | null = null;
        onopen: ((event: Event) => void) | null = null;
        constructor(readonly url: string) {
          sockets.push(this);
          window.setTimeout(() => {
            this.readyState = MockWebSocket.OPEN;
            this.onopen?.(new Event('open'));
          }, 0);
        }
        addEventListener() {}
        close() {
          this.readyState = MockWebSocket.CLOSED;
        }
        removeEventListener() {}
        send(serialized: string) {
          const { id, method } = JSON.parse(serialized) as { id?: number; method?: string };
          if (method !== 'SUBSCRIBE') return;
          window.setTimeout(() => this.emit({ id, result: null }), 0);
        }
        emit(message: unknown) {
          this.onmessage?.(new MessageEvent('message', { data: JSON.stringify(message) }));
        }
      }
      Object.assign(window, {
        WebSocket: MockWebSocket,
        __emitClose: (close: number) => {
          const t = Date.UTC(2026, 0, 1) + 239 * 86_400_000;
          const k = {
            t,
            i: '1d',
            o: '123.9',
            h: '127',
            l: '122.8',
            c: String(close),
            v: '24000',
          };
          sockets
            .filter((socket) => socket.readyState === MockWebSocket.OPEN)
            .forEach((socket) => socket.emit({ e: 'kline', E: Date.now(), s: 'BTCUSDT', k }));
        },
      });
    });
  const emitClose = (page: Page, price: number) =>
    page.evaluate(
      (close) => (window as unknown as { __emitClose: (close: number) => void }).__emitClose(close),
      price,
    );
  /** An every-time Crossing alert on the first line of the object tree. */
  const alertOnFirstLine = async (page: Page, lineId: string) => {
    test.slow();
    await page.getByRole('button', { name: 'Object tree and data window' }).click();
    await page.locator('.wb-tree-row.wb-tree-drawing').first().click();
    await page.getByRole('button', { name: 'Add alert on Horizontal line' }).click();
    const dialog = page.getByRole('dialog');
    // A cold `next dev` compiles the dialog when it is first opened.
    await expect(dialog.getByLabel('Condition 1 operator')).toHaveValue('crossing', {
      timeout: 30_000,
    });
    await expect(dialog.getByLabel('Condition 1 comparator type')).toHaveValue(
      `drawing:${lineId}:base`,
    );
    await dialog.getByLabel('Alert trigger').selectOption('every-time');
    await dialog.getByRole('button', { name: 'Create', exact: true }).click();
  };

  for (const isNewer of [true, false]) {
    test(`an alert keeps its line when an older tab gives the id to a line of another symbol, edited ${isNewer ? 'after' : 'before'} the alert`, async ({
      page,
      context,
    }) => {
      const lineId = `horizontal-line-${LINE_CREATED_AT}-0`;
      const otherLine = { ...createLine('BTCUSDT', 110, LINE_CREATED_AT), id: 'another-line' };
      await signInAsTestUser(page);
      await installAppMocks(page);
      await installPriceFeed(page);
      const writeLines = await openOlderTab(context);

      await page.goto('/');
      const canvas = page.locator('[data-pane-row="price"] canvas.chart-canvas').first();
      await expect(canvas).toHaveAttribute('data-drawings-count', '0', { timeout: 60_000 });
      await writeLines([createLine('BTCUSDT', 125.5, LINE_CREATED_AT), otherLine]);
      await expect(canvas).toHaveAttribute('data-drawings-count', '2');

      const alert = { symbol: 'BTCUSDT', drawingId: lineId, price: 125.5, triggerCount: 0 };
      const rows = page.locator('.wb-tree-row.wb-tree-drawing');
      const alarm = page.getByRole('button', { name: 'Add alert on Horizontal line' });

      await alertOnFirstLine(page, lineId);
      await expect.poll(() => readLineAlerts(page)).toEqual([alert]);

      // An edit of the same line in the older tab still moves the alert.
      await writeLines([createLine('BTCUSDT', 125.2, Date.now() + 1_000), otherLine]);
      await expect.poll(() => readLineAlerts(page)).toEqual([{ ...alert, price: 125.2 }]);
      await writeLines([createLine('BTCUSDT', 125.5, Date.now() + 60_000), otherLine]);
      await expect.poll(() => readLineAlerts(page)).toEqual([alert]);

      await writeLines([
        createLine('ETHUSDT', 128.5, isNewer ? Date.now() + 120_000 : LINE_CREATED_AT),
        otherLine,
      ]);
      await expect(canvas).toHaveAttribute('data-drawings-count', '1');
      // Longer than an alert waits before it follows its line.
      await page.waitForTimeout(1_500);
      expect(await readLineAlerts(page)).toEqual([alert]);
      await page.reload();
      await expect(canvas).toHaveAttribute('data-candle-count', '240');
      await expect(canvas).toHaveAttribute('data-drawings-count', '1');
      await page.waitForTimeout(1_500);
      expect(await readLineAlerts(page)).toEqual([alert]);

      // The last close is 124.9.
      await emitClose(page, 126);
      await expect.poll(() => readLineAlerts(page)).toEqual([{ ...alert, triggerCount: 1 }]);

      // On its own symbol the other line has no alert, and deleting it leaves this one alone.
      await selectCryptoSymbol(page, 'ETHUSDT');
      await expect(canvas).toHaveAttribute('data-drawings-count', '1');
      if (!(await rows.first().isVisible())) {
        await page.getByRole('button', { name: 'Object tree and data window' }).click();
      }
      await rows.first().click();
      await expect.soft(alarm).toHaveAttribute('data-active', 'false');
      await page.getByRole('button', { name: 'Delete drawing', exact: true }).click();
      await expect(canvas).toHaveAttribute('data-drawings-count', '0');
      await page.waitForTimeout(1_000);
      expect(await readLineAlerts(page)).toEqual([{ ...alert, triggerCount: 1 }]);
    });
  }

  test('an alert on a price line is not on an indicator pane line that has got its id', async ({
    page,
    context,
  }) => {
    const lineId = `horizontal-line-${LINE_CREATED_AT}-0`;
    const alert = { symbol: 'BTCUSDT', drawingId: lineId, price: 125.5, triggerCount: 0 };
    const otherLine = { ...createLine('BTCUSDT', 110, LINE_CREATED_AT), id: 'another-line' };
    await signInAsTestUser(page);
    await installAppMocks(page);
    await installPriceFeed(page);
    const writeLines = await openOlderTab(context);
    await page.goto('/');
    const canvas = page.locator('[data-pane-row="price"] canvas.chart-canvas').first();
    await expect(canvas).toHaveAttribute('data-drawings-count', '0', { timeout: 60_000 });
    await writeLines([createLine('BTCUSDT', 125.5, LINE_CREATED_AT), otherLine]);
    await expect(canvas).toHaveAttribute('data-drawings-count', '2');
    await alertOnFirstLine(page, lineId);
    await expect.poll(() => readLineAlerts(page)).toEqual([alert]);

    // Lines of indicators that are not on the chart: from before layouts were stored with them,
    // and from a layout of another account.
    for (const scope of [{}, { indicatorScope: 'other-account:other-layout' }]) {
      await writeLines([
        {
          ...createLine('BTCUSDT', 52.5, Date.now() + 60_000),
          indicatorId: 'legacy-rsi',
          ...scope,
        },
        otherLine,
      ]);
      await page.waitForTimeout(1_500);
      expect(await readLineAlerts(page)).toEqual([alert]);
    }
    await page.reload();
    await expect(canvas).toHaveAttribute('data-candle-count', '240');
    await page.waitForTimeout(1_500);
    expect(await readLineAlerts(page)).toEqual([alert]);
    await emitClose(page, 126);
    await expect.poll(() => readLineAlerts(page)).toEqual([{ ...alert, triggerCount: 1 }]);

    // A line on an indicator pane of this chart: it offers no alarm, and deleting it leaves the
    // alert alone.
    await page.getByRole('button', { name: /^Indicators, \d+ active$/ }).click();
    const picker = page.getByRole('dialog', { name: 'Indicators, metrics, and strategies' });
    await picker
      .getByRole('searchbox', { name: 'Search indicators' })
      .fill('Relative Strength Index');
    await picker.getByRole('menuitemcheckbox', { name: /^Relative Strength Index/ }).click();
    await picker.getByRole('button', { name: 'Close indicators' }).click();
    const rsi = page.locator('.chart-indicator-pane-row canvas.chart-indicator-canvas').first();
    await page.getByRole('button', { name: 'Trendline drawing tool group' }).click();
    await page
      .getByRole('menu', { name: 'Trend line tools' })
      .getByRole('menuitemradio', { name: 'Horizontal line' })
      .click();
    await rsi.click();
    await expect(rsi).toHaveAttribute('data-drawings-count', '1');
    const readRsiLine = () =>
      page.evaluate(() =>
        JSON.parse(localStorage['procharting.drawings']).find(
          (drawing: { indicatorId?: string }) =>
            drawing.indicatorId !== undefined && drawing.indicatorId !== 'legacy-rsi',
        ),
      );
    await expect.poll(readRsiLine).toBeTruthy();
    const { id: _id, ...rsiLine } = await readRsiLine();
    await writeLines([
      { ...rsiLine, createdAt: LINE_CREATED_AT, updatedAt: Date.now() + 120_000 },
      otherLine,
    ]);
    await expect(rsi).toHaveAttribute('data-drawings-count', '1');
    // The object tree lists only price pane drawings. The line runs through the middle of the pane.
    await page.keyboard.press('Escape');
    await rsi.click();
    await expect(page.getByRole('button', { name: 'Delete drawing', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: /^Add alert on/ })).toHaveCount(0);
    await page.getByRole('button', { name: 'Delete drawing', exact: true }).click();
    await expect(rsi).toHaveAttribute('data-drawings-count', '0');
    await page.waitForTimeout(1_000);
    expect(await readLineAlerts(page)).toEqual([{ ...alert, triggerCount: 1 }]);
  });

  test('an alert on a line of another symbol that shows on every symbol follows it and goes with it', async ({
    page,
    context,
  }) => {
    const sharedLine = { ...createLine('BTCUSDT', 110, LINE_CREATED_AT), syncGlobally: true };
    await signInAsTestUser(page);
    await installAppMocks(page);
    const writeLines = await openOlderTab(context);
    await page.goto('/?symbol=ETHUSDT');
    const canvas = page.locator('[data-pane-row="price"] canvas.chart-canvas').first();
    await expect(canvas).toHaveAttribute('data-drawings-count', '0', { timeout: 60_000 });
    await writeLines([sharedLine]);
    await expect(canvas).toHaveAttribute('data-drawings-count', '1');

    await page.getByRole('button', { name: 'Object tree and data window' }).click();
    const row = page.locator('.wb-tree-row.wb-tree-drawing').first();
    await row.click();
    const alarm = page.getByRole('button', { name: 'Add alert on Horizontal line' });
    await alarm.click();
    await page.getByRole('dialog').getByRole('button', { name: 'Create', exact: true }).click();
    const alert = {
      symbol: 'ETHUSDT',
      drawingId: `horizontal-line-${LINE_CREATED_AT}-0`,
      price: 110,
      triggerCount: 0,
    };
    await expect.poll(() => readLineAlerts(page)).toEqual([alert]);

    await writeLines([{ ...createLine('BTCUSDT', 112, Date.now() + 1_000), syncGlobally: true }]);
    await expect.poll(() => readLineAlerts(page)).toEqual([{ ...alert, price: 112 }]);
    await row.click();
    await expect(alarm).toHaveAttribute('data-active', 'true');
    await page.getByRole('button', { name: 'Delete drawing', exact: true }).click();
    await expect.poll(() => readLineAlerts(page)).toEqual([]);
  });

  test('every line drawing: alarm, dialog, follow and delete; other drawings offer no alarm', async ({
    page,
  }) => {
    test.setTimeout(180_000);
    const day = (bar: number) => Date.UTC(2026, 0, 1) + bar * 86_400_000;
    const anchor = (bar: number, price: number) => ({ logicalIndex: bar, price, time: day(bar) });
    const lines: Array<{ kind: string; anchors: ReturnType<typeof anchor>[]; extend?: string }> = [
      { kind: 'horizontal-line', anchors: [anchor(200, 118)] },
      { kind: 'horizontal-ray', anchors: [anchor(200, 119)] },
      { kind: 'cross-line', anchors: [anchor(205, 120)] },
      { kind: 'trend-line', anchors: [anchor(190, 112), anchor(230, 126)], extend: 'right' },
      { kind: 'ray', anchors: [anchor(190, 113), anchor(220, 121)] },
      { kind: 'extended-line', anchors: [anchor(180, 110), anchor(220, 122)] },
      { kind: 'info-line', anchors: [anchor(195, 114), anchor(235, 124)] },
      { kind: 'trend-angle', anchors: [anchor(196, 115), anchor(236, 123)] },
      { kind: 'arrow', anchors: [anchor(197, 116), anchor(237, 127)] },
      { kind: 'regression-trend', anchors: [anchor(180, 117), anchor(230, 122)] },
      { kind: 'parallel-channel', anchors: [anchor(185, 110), anchor(225, 120), anchor(185, 104)], extend: 'right' },
      { kind: 'flat-top-bottom', anchors: [anchor(185, 126), anchor(235, 121), anchor(210, 116)] },
      { kind: 'disjoint-channel', anchors: [anchor(185, 110), anchor(230, 124), anchor(188, 104), anchor(232, 116)] },
    ];
    const others = [
      { kind: 'vertical-line', anchors: [anchor(210, 115)] },
      { kind: 'rectangle', anchors: [anchor(190, 110), anchor(220, 120)] },
      { kind: 'fib-retracement', anchors: [anchor(190, 110), anchor(220, 125)] },
    ];
    const seeded = [...lines, ...others].map((drawing, index) => ({
      ...drawing,
      id: `${drawing.kind}-e2e-${index}`,
      paneIndex: 0,
      symbol: 'BTCUSDT',
      createdAt: day(1) + index,
      updatedAt: day(1) + index,
    }));
    await signInAsTestUser(page);
    await installAppMocks(page);
    await page.addInitScript((drawings) => {
      if (window.sessionStorage.getItem('e2e.every-line.seeded')) return;
      window.sessionStorage.setItem('e2e.every-line.seeded', 'true');
      window.localStorage.setItem('procharting.drawings', JSON.stringify(drawings));
    }, seeded);
    await page.goto('/');
    const canvas = page.locator('[data-pane-row="price"] canvas.chart-canvas').first();
    await expect(canvas).toHaveAttribute('data-drawings-count', String(seeded.length), { timeout: 60_000 });

    const readAlerts = () =>
      page.evaluate((storageKey) => {
        const stored = JSON.parse(window.localStorage.getItem(storageKey) ?? '{}') as {
          alerts?: Array<{ conditions: Array<{ comparator: { drawingId?: string; rail?: string; line?: unknown } }> }>;
        };
        return (stored.alerts ?? []).map(({ conditions: [condition] }) => ({
          drawingId: condition?.comparator.drawingId,
          rail: condition?.comparator.rail,
          line: JSON.stringify(condition?.comparator.line),
        }));
      }, ALERT_STORAGE_KEY);

    await page.getByRole('button', { name: 'Object tree and data window' }).click();
    const rows = page.locator('.wb-tree-row.wb-tree-drawing');
    await expect(rows).toHaveCount(seeded.length);
    const dialog = page.getByRole('dialog');

    for (const [index, drawing] of seeded.entries()) {
      await rows.nth(index).click();
      const label = (await rows.nth(index).locator('.wb-tree-label').textContent())!;
      const alarm = page.getByRole('button', { name: `Add alert on ${label}` });
      if (index >= lines.length) {
        await expect(page.getByRole('button', { name: 'Delete drawing', exact: true })).toBeVisible();
        await expect(page.getByRole('button', { name: /^Add alert on / }), `${drawing.kind}: no alarm`).toHaveCount(0);
        continue;
      }
      await expect(alarm, `${drawing.kind}: alarm`).toHaveAttribute('data-active', 'false');
      await alarm.click();
      await expect(dialog).toHaveAccessibleName('Create alert on');
      const comparator = dialog.getByLabel('Condition 1 comparator type');
      await expect(comparator, drawing.kind).toHaveValue(new RegExp(`^drawing:${drawing.id}:`));
      await expect(comparator.locator('option:checked'), drawing.kind).toContainText(label);
      await expect(dialog.getByLabel('Condition 1 operator')).toHaveValue('crossing');
      await dialog.getByRole('button', { name: 'Create', exact: true }).click();
      await expect(dialog).toBeHidden();
      await expect.poll(async () => (await readAlerts()).length).toBe(index + 1);

      // Moving the line moves its alert. A regression trend refits its prices, so it moves by bar.
      const before = (await readAlerts()).find((alert) => alert.drawingId === drawing.id)!.line;
      await rows.nth(index).click();
      await expect(alarm).toHaveAttribute('data-active', 'true');
      await page.getByRole('button', { name: 'Drawing settings' }).click();
      await page.getByRole('tab', { name: 'Coordinates' }).click();
      if (drawing.kind === 'regression-trend') {
        await page.getByLabel('Point 1 bar').fill('175');
      } else {
        await page.getByLabel('Point 1 price').fill(String(drawing.anchors[0]!.price + 1.5));
      }
      await page.getByRole('button', { name: 'Ok', exact: true }).click();
      await expect
        .poll(async () => (await readAlerts()).find((alert) => alert.drawingId === drawing.id)!.line, drawing.kind)
        .not.toBe(before);
    }
    expect((await readAlerts()).map(({ drawingId }) => drawingId).sort()).toEqual(
      seeded.slice(0, lines.length).map(({ id }) => id).sort(),
    );

    // Deleting one line deletes its alert; Remove drawings deletes the rest with their alerts.
    await rows.first().click();
    await page.getByRole('button', { name: 'Delete drawing', exact: true }).click();
    await expect.poll(async () => (await readAlerts()).length).toBe(lines.length - 1);
    await page.keyboard.press('Escape');
    const box = (await canvas.boundingBox())!;
    await canvas.click({ button: 'right', position: { x: box.width * 0.2, y: box.height * 0.9 } });
    await page.getByRole('menu', { name: /Chart actions for/ }).getByRole('menuitem', { name: /^Remove \d+ drawings?$/ }).click();
    await expect(canvas).toHaveAttribute('data-drawings-count', '0');
    await expect.poll(readAlerts).toEqual([]);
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
