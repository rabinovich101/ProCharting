import { expect, test } from '@playwright/test';
import type { Page, Route } from '@playwright/test';

import { buildTestSession, E2E_BASE_URL } from './support/session';

const ACCOUNT_A = { id: '00000000-0000-4000-8000-00000000000a', email: 'layout-a@example.com' };
const ACCOUNT_B = { id: '00000000-0000-4000-8000-00000000000b', email: 'layout-b@example.com' };
const AUTH_STORAGE_KEY = `sb-${new URL(E2E_BASE_URL).hostname.split('.')[0]}-auth-token`;

type TestAccount = typeof ACCOUNT_A;

const createSession = (account: TestAccount) => {
  const session = buildTestSession();
  return {
    ...session,
    access_token: `layout-${account.id}-token`,
    user: { ...session.user, id: account.id, email: account.email },
  };
};

const createLayout = (id: string, name: string, symbol: string, active = true) => ({
  client_id: id,
  name,
  schema_version: 3,
  is_autosave: active,
  deleted_at: null as string | null,
  snapshot: {
    id,
    name,
    createdAt: Date.UTC(2026, 0, 1),
    updatedAt: Date.UTC(2026, 0, 1),
    selectedLayoutId: '1-single',
    activePaneIndex: 0,
    chartStyle: 'candles',
    theme: 'light',
    layoutSync: {},
    chartSettings: {},
    indicators: [],
    panes: [{ symbol, timeframe: '1d' }],
  },
});

type LayoutRow = ReturnType<typeof createLayout>;
type LayoutRequest = {
  method: string;
  accountId: string;
  body: Record<string, unknown> | LayoutRow[] | null;
};

const createRequestGate = () => {
  let release = () => {};
  const waiting = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { waiting, release };
};

const fulfillJson = (route: Route, json: unknown, status = 200) => route.fulfill({ json, status });

/** Keep account transitions and chart requests inside the isolated test server. */
const installMocks = async (
  page: Page,
  options: {
    layouts: Map<string, LayoutRow[]>;
    readGates?: Map<string, Promise<void>>;
    failRead?: boolean;
    deleteGate?: Promise<void>;
    failDelete?: () => boolean;
    legacyLayouts?: LayoutRow[];
  },
) => {
  const requests: LayoutRequest[] = [];
  await page.addInitScript(
    ({ storageKey, session, legacyLayouts }) => {
      if (!sessionStorage.getItem('e2e:layout-session-installed')) {
        localStorage.setItem(storageKey, JSON.stringify(session));
        sessionStorage.setItem('e2e:layout-session-installed', 'true');
        if (legacyLayouts?.length) {
          localStorage.setItem(
            'procharting.chartLayouts',
            JSON.stringify(legacyLayouts.map((row) => row.snapshot)),
          );
          localStorage.setItem('procharting.activeChartLayoutId', legacyLayouts[0].client_id);
        }
      }
      class MockWebSocket extends EventTarget {
        static readonly OPEN = 1;
        static readonly CLOSED = 3;
        readyState = MockWebSocket.OPEN;
        close() {
          this.readyState = MockWebSocket.CLOSED;
        }
        send() {}
      }
      class MockEventSource extends EventTarget {
        static readonly OPEN = 1;
        static readonly CLOSED = 2;
        readyState = MockEventSource.OPEN;
        close() {
          this.readyState = MockEventSource.CLOSED;
        }
      }
      Object.assign(window, { WebSocket: MockWebSocket, EventSource: MockEventSource });
    },
    {
      storageKey: AUTH_STORAGE_KEY,
      session: createSession(ACCOUNT_A),
      legacyLayouts: options.legacyLayouts,
    },
  );
  await page.route('**/auth/v1/**', async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname.endsWith('/token')) {
      const body = route.request().postDataJSON() as { email?: string };
      await fulfillJson(
        route,
        createSession(body.email === ACCOUNT_B.email ? ACCOUNT_B : ACCOUNT_A),
      );
    } else if (url.pathname.endsWith('/user')) {
      const isAccountB = route.request().headers().authorization?.includes(ACCOUNT_B.id);
      await fulfillJson(route, createSession(isAccountB ? ACCOUNT_B : ACCOUNT_A).user);
    } else {
      await route.fulfill({ status: 204, body: '' });
    }
  });
  await page.route('https://www.googletagmanager.com/gtag/js**', (route) =>
    route.fulfill({ body: '', contentType: 'application/javascript' }),
  );
  await page.route(
    (url) => url.pathname.startsWith('/rest/v1/'),
    (route) => fulfillJson(route, []),
  );
  await page.route(
    (url) => url.pathname.startsWith('/api/'),
    (route) => {
      const pathname = new URL(route.request().url()).pathname;
      if (pathname === '/api/binance') {
        const start = Date.UTC(2026, 0, 1);
        return fulfillJson(
          route,
          Array.from({ length: 180 }, (_, index) => [
            start + index * 86_400_000,
            2_400 + index,
            2_410 + index,
            2_390 + index,
            2_405 + index,
            5_000,
          ]),
        );
      }
      if (pathname.endsWith('/tickers')) {
        return fulfillJson(route, {
          tickers: [
            { symbol: 'BTCUSDT', base: 'BTC', quote: 'USDT' },
            { symbol: 'ETHUSDT', base: 'ETH', quote: 'USDT' },
            { symbol: 'SOLUSDT', base: 'SOL', quote: 'USDT' },
          ],
        });
      }
      if (pathname === '/api/indicators') return fulfillJson(route, { indicators: [] });
      return fulfillJson(route, { tickers: [], symbols: [] });
    },
  );
  await page.route(
    (url) => url.pathname === '/rest/v1/chart_layouts',
    async (route) => {
      const url = new URL(route.request().url());
      const method = route.request().method();
      const body = route.request().postDataJSON() as LayoutRequest['body'];
      const accountId =
        url.searchParams.get('user_id')?.replace(/^eq\./, '') ??
        (Array.isArray(body) ? (body[0] as LayoutRow & { user_id?: string })?.user_id : '') ??
        '';
      requests.push({ method, accountId, body });
      if (method === 'GET') {
        const rows = structuredClone(
          (options.layouts.get(accountId) ?? []).filter((row) => row.deleted_at === null),
        );
        await options.readGates?.get(accountId);
        await fulfillJson(
          route,
          options.failRead ? { message: 'Layout service unavailable' } : rows,
          options.failRead ? 503 : 200,
        );
        return;
      }
      if (
        method === 'PATCH' &&
        body &&
        !Array.isArray(body) &&
        typeof body.deleted_at === 'string'
      ) {
        await options.deleteGate;
        if (options.failDelete?.()) {
          await fulfillJson(route, { message: 'Layout deletion unavailable' }, 503);
          return;
        }
        const layoutId = url.searchParams.get('client_id')?.replace(/^eq\./, '');
        for (const row of options.layouts.get(accountId) ?? []) {
          if (row.client_id === layoutId) {
            row.deleted_at = body.deleted_at;
            row.is_autosave = false;
          }
        }
      }
      if (method === 'POST' && Array.isArray(body)) {
        const rows = options.layouts.get(accountId) ?? [];
        for (const row of body) {
          const existingIndex = rows.findIndex((existing) => existing.client_id === row.client_id);
          if (existingIndex >= 0) rows[existingIndex] = structuredClone(row);
          else rows.push(structuredClone(row));
        }
        options.layouts.set(accountId, rows);
      }
      await fulfillJson(route, []);
    },
  );
  return requests;
};

const symbolButton = (page: Page) =>
  page.getByRole('button', { name: 'Symbol search', exact: true });
const mutations = (requests: LayoutRequest[], accountId?: string) =>
  requests.filter(
    (request) =>
      request.method !== 'GET' && (accountId === undefined || request.accountId === accountId),
  );
const deletions = (requests: LayoutRequest[]) =>
  requests.filter(
    (request) =>
      request.method === 'PATCH' &&
      request.body &&
      !Array.isArray(request.body) &&
      typeof request.body.deleted_at === 'string',
  );

const logInAs = async (page: Page, account: TestAccount) => {
  await page.getByRole('button', { name: 'Log in', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Log in' });
  await dialog.getByLabel('Email', { exact: true }).fill(account.email);
  await dialog.locator('#auth-password-input').fill('valid-layout-password');
  await dialog.getByRole('button', { name: 'Log in', exact: true }).click();
  await expect(
    page.getByRole('button', { name: `Signed in as ${account.email}. Sign out` }),
  ).toBeVisible();
};

test('waits for the existing account layout before uploading any browser defaults', async ({
  page,
}) => {
  const read = createRequestGate();
  const requests = await installMocks(page, {
    layouts: new Map([[ACCOUNT_A.id, [createLayout('layout-default', 'Account A', 'ETHUSDT')]]]),
    readGates: new Map([[ACCOUNT_A.id, read.waiting]]),
  });
  await page.goto('/');
  await expect.poll(() => requests.filter((request) => request.method === 'GET').length).toBe(1);
  // Keep the read pending past the 800 ms autosave debounce that caused data loss.
  await page.waitForTimeout(1_200);
  expect(mutations(requests)).toEqual([]);
  read.release();
  await expect(symbolButton(page)).toContainText('ETH');
});

test('does not upload a placeholder when the initial account read fails', async ({ page }) => {
  const requests = await installMocks(page, { layouts: new Map(), failRead: true });
  await page.goto('/');
  await expect
    .poll(() => requests.filter((request) => request.method === 'GET').length)
    .toBeGreaterThan(0);
  await page.waitForTimeout(1_200);
  expect(mutations(requests)).toEqual([]);
  await page.getByRole('button', { name: 'Manage layouts', exact: true }).click();
  await expect(
    page.getByRole('menu', { name: 'Manage layouts' }).locator('.header-panel-status'),
  ).toContainText(/load|sync|retry|unavailable/i);
});

test('switches accounts without uploading the previous account or legacy browser layouts', async ({
  page,
}) => {
  const accountALayouts = [
    createLayout('layout-default', 'Account A', 'BTCUSDT'),
    createLayout('layout-account-a-private', 'A private layout', 'SOLUSDT', false),
  ];
  const readB = createRequestGate();
  const requests = await installMocks(page, {
    layouts: new Map([
      [ACCOUNT_A.id, accountALayouts],
      [ACCOUNT_B.id, [createLayout('layout-default', 'Account B', 'ETHUSDT')]],
    ]),
    readGates: new Map([[ACCOUNT_B.id, readB.waiting]]),
    legacyLayouts: accountALayouts,
  });
  await page.goto('/');
  await expect(symbolButton(page)).toContainText('BTC');
  await expect
    .poll(() =>
      requests.some((request) => request.method === 'GET' && request.accountId === ACCOUNT_A.id),
    )
    .toBe(true);
  await page.waitForTimeout(1_200);
  await page.getByRole('button', { name: 'Manage layouts', exact: true }).click();
  const autosave = page.getByRole('menuitemcheckbox', { name: /^Auto-save/ });
  await autosave.click();
  await expect(autosave).toHaveAttribute('aria-checked', 'true');
  await page.getByRole('button', { name: 'Manage layouts', exact: true }).click();
  await page.getByRole('button', { name: `Signed in as ${ACCOUNT_A.email}. Sign out` }).click();
  await logInAs(page, ACCOUNT_B);
  await expect
    .poll(() =>
      requests.some((request) => request.method === 'GET' && request.accountId === ACCOUNT_B.id),
    )
    .toBe(true);
  await page.waitForTimeout(1_200);
  expect(mutations(requests, ACCOUNT_B.id)).toEqual([]);
  readB.release();
  await expect(symbolButton(page)).toContainText('ETH');
  await page.getByRole('button', { name: 'Manage layouts', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Remove A private layout' })).toHaveCount(0);
  await page.reload();
  await expect(symbolButton(page)).toContainText('ETH');
  await page.waitForTimeout(1_200);
  expect(JSON.stringify(mutations(requests, ACCOUNT_B.id))).not.toContain(
    'layout-account-a-private',
  );
  expect(JSON.stringify(mutations(requests, ACCOUNT_B.id))).not.toContain('BTCUSDT');
});

test('ignores an account read that completes after another account signs in', async ({ page }) => {
  const readA = createRequestGate();
  const requests = await installMocks(page, {
    layouts: new Map([
      [ACCOUNT_A.id, [createLayout('layout-default', 'Account A', 'SOLUSDT')]],
      [ACCOUNT_B.id, [createLayout('layout-default', 'Account B', 'ETHUSDT')]],
    ]),
    readGates: new Map([[ACCOUNT_A.id, readA.waiting]]),
  });
  await page.goto('/');
  await expect.poll(() => requests.some((request) => request.method === 'GET')).toBe(true);
  await page.getByRole('button', { name: `Signed in as ${ACCOUNT_A.email}. Sign out` }).click();
  await logInAs(page, ACCOUNT_B);
  await expect(symbolButton(page)).toContainText('ETH');
  readA.release();
  await page.waitForTimeout(1_200);
  await expect(symbolButton(page)).toContainText('ETH');
  expect(JSON.stringify(mutations(requests, ACCOUNT_B.id))).not.toContain('SOLUSDT');
  await page.reload();
  await expect(symbolButton(page)).toContainText('ETH');
});

test('sends a deletion tombstone and does not restore the deleted layout on reload', async ({
  page,
}) => {
  const layouts = new Map([
    [
      ACCOUNT_A.id,
      [
        createLayout('layout-default', 'Delete me', 'SOLUSDT'),
        createLayout('layout-to-keep', 'Account A', 'ETHUSDT', false),
      ],
    ],
  ]);
  const requests = await installMocks(page, { layouts });
  await page.goto('/');
  await expect(symbolButton(page)).toContainText('SOL');
  await page.getByRole('button', { name: 'Manage layouts', exact: true }).click();
  await page.getByRole('menuitemcheckbox', { name: /^Auto-save/ }).click();
  await expect(page.getByRole('menuitemcheckbox', { name: /^Auto-save/ })).toHaveAttribute(
    'aria-checked',
    'true',
  );
  await page.getByRole('button', { name: 'Remove Delete me', exact: true }).click();
  await expect.poll(() => deletions(requests).length).toBe(1);
  expect(deletions(requests)[0]).toMatchObject({
    accountId: ACCOUNT_A.id,
    body: { is_autosave: false },
  });
  await expect(page.getByRole('button', { name: 'Remove Delete me', exact: true })).toHaveCount(0);
  await expect(symbolButton(page)).toContainText('ETH');
  const survivingUploads = () =>
    mutations(requests)
      .flatMap((request) => (Array.isArray(request.body) ? request.body : []))
      .filter((row) => row.client_id === 'layout-to-keep');
  await expect.poll(() => survivingUploads().length).toBeGreaterThan(0);
  expect(survivingUploads().every((row) => row.snapshot.panes[0].symbol === 'ETHUSDT')).toBe(true);
  await page.reload();
  await expect(symbolButton(page)).toContainText('ETH');
  await page.getByRole('button', { name: 'Manage layouts', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Remove Account A', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Remove Delete me', exact: true })).toHaveCount(0);
});

test('keeps a layout while deletion is pending or fails, then allows a successful retry', async ({
  page,
}) => {
  const deletion = createRequestGate();
  let failDelete = true;
  const requests = await installMocks(page, {
    layouts: new Map([
      [
        ACCOUNT_A.id,
        [
          createLayout('layout-default', 'Account A', 'ETHUSDT'),
          createLayout('layout-to-delete', 'Delete me', 'SOLUSDT', false),
        ],
      ],
    ]),
    deleteGate: deletion.waiting,
    failDelete: () => failDelete,
  });
  await page.goto('/');
  await expect(symbolButton(page)).toContainText('ETH');
  await page.getByRole('button', { name: 'Manage layouts', exact: true }).click();
  const removeButton = page.getByRole('button', { name: 'Remove Delete me', exact: true });
  await removeButton.click();
  await expect.poll(() => deletions(requests).length).toBe(1);
  await expect(removeButton).toBeVisible();
  deletion.release();
  await expect(
    page.getByRole('menu', { name: 'Manage layouts' }).locator('.header-panel-status'),
  ).toHaveText('Could not delete layout. Please try again.');
  await expect(removeButton).toBeVisible();
  failDelete = false;
  await removeButton.click();
  await expect.poll(() => deletions(requests).length).toBe(2);
  await expect(removeButton).toHaveCount(0);
});

test('imports legacy browser layouts only after an explicit account action', async ({ page }) => {
  const requests = await installMocks(page, {
    layouts: new Map([[ACCOUNT_A.id, [createLayout('layout-default', 'Account A', 'ETHUSDT')]]]),
    legacyLayouts: [createLayout('layout-browser-only', 'Browser only', 'SOLUSDT')],
  });
  await page.goto('/');
  await expect(symbolButton(page)).toContainText('ETH');
  await page.waitForTimeout(1_200);
  expect(JSON.stringify(mutations(requests))).not.toContain('Browser only');
  await page.getByRole('button', { name: 'Manage layouts', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Remove Browser only', exact: true })).toHaveCount(
    0,
  );
  await page.getByRole('menuitem', { name: /^Import browser layouts/ }).click();
  await expect(
    page.getByRole('button', { name: 'Remove Browser only', exact: true }),
  ).toBeVisible();
  await expect
    .poll(() => JSON.stringify(mutations(requests, ACCOUNT_A.id)))
    .toContain('Browser only');
});

test('keeps account layouts intact when a malformed browser layout cannot be imported', async ({
  page,
}) => {
  const pageErrors: string[] = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));
  const requests = await installMocks(page, {
    layouts: new Map([[ACCOUNT_A.id, [createLayout('layout-default', 'Account A', 'ETHUSDT')]]]),
    legacyLayouts: [createLayout('layout-browser-only', 'Browser only', 'SOLUSDT')],
  });
  await page.goto('/');
  await expect(symbolButton(page)).toContainText('ETH');
  const malformedCache = await page.evaluate(() => {
    const layouts: Array<{ indicators: unknown[] }> = JSON.parse(
      localStorage.getItem('procharting.chartLayouts') ?? '[]',
    );
    layouts[0].indicators = [null];
    const raw = JSON.stringify(layouts);
    localStorage.setItem('procharting.chartLayouts', raw);
    return raw;
  });

  await page.getByRole('button', { name: 'Manage layouts', exact: true }).click();
  await page.getByRole('menuitem', { name: /^Import browser layouts/ }).click();
  await expect(
    page.getByRole('menu', { name: 'Manage layouts' }).locator('.header-panel-status'),
  ).toHaveText('Could not import browser layouts. Please try again.');
  await expect(symbolButton(page)).toContainText('ETH');
  await expect(page.getByRole('button', { name: 'Remove Browser only', exact: true })).toHaveCount(
    0,
  );
  await expect(page.getByRole('menuitem', { name: /^Import browser layouts/ })).toBeVisible();
  await page.waitForTimeout(1_200);
  expect(JSON.stringify(mutations(requests, ACCOUNT_A.id))).not.toContain('Browser only');
  expect(await page.evaluate(() => localStorage.getItem('procharting.chartLayouts'))).toBe(
    malformedCache,
  );
  expect(pageErrors).toEqual([]);
});
