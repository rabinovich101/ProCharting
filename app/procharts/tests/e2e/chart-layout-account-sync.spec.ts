import { expect, test } from '@playwright/test';
import type { Locator, Page, Route } from '@playwright/test';

import { getChartLayoutStorageKey } from '../../features/chart/lib/chart-layout-storage';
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
    indicators: [] as Array<Record<string, unknown>>,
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
    weeklyBars?: Promise<void>;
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
    async (route) => {
      const { pathname, searchParams } = new URL(route.request().url());
      if (pathname === '/api/binance') {
        // Every interval ends on the same Monday, so one bar index is another date on each.
        const isWeekly = searchParams.get('interval') === '1w';
        if (isWeekly) await options.weeklyBars;
        const barMs = (isWeekly ? 7 : 1) * 86_400_000;
        // ETH trades far below BTC, so a price carried over from the other symbol stands out.
        const base = searchParams.get('symbol') === 'ETHUSDT' ? 400 : 2_400;
        const start = Date.UTC(2026, 5, 29) - 179 * barMs;
        return fulfillJson(
          route,
          Array.from({ length: 180 }, (_, index) => [
            start + index * barMs,
            base + index,
            base + 10 + index,
            base - 10 + index,
            base + 5 + index,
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

const accountLayoutStorageKey = getChartLayoutStorageKey(ACCOUNT_A.id);

/** The app stores the account's layouts right after it has read them, before it restores one. */
const waitForAccountRead = async (page: Page) => {
  await expect
    .poll(() => page.evaluate((key) => localStorage.getItem(key), accountLayoutStorageKey))
    .not.toBeNull();
  // Two frames: the restore that follows the read has rendered and painted.
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      ),
  );
};

/** Opens the chart with the account read still pending. */
const openChartBeforeAccountRead = async (
  page: Page,
  rows: LayoutRow[],
  weeklyBars?: Promise<void>,
) => {
  const read = createRequestGate();
  const requests = await installMocks(page, {
    layouts: new Map([[ACCOUNT_A.id, rows]]),
    readGates: new Map([[ACCOUNT_A.id, read.waiting]]),
    weeklyBars,
  });
  await page.goto('/');
  await expect.poll(() => requests.filter((request) => request.method === 'GET').length).toBe(1);
  const canvas = page.locator('[data-pane-row="price"] canvas.chart-canvas').first();
  await expect(canvas).toHaveAttribute('data-candle-count', '180');
  return { canvas, read };
};

const selectLineTool = async (page: Page, canvas: Locator, name: string, id: string) => {
  await page
    .getByRole('button', { name: /^(Trendline|Parallel channel) drawing tool group$/ })
    .click();
  await page
    .getByRole('menu', { name: 'Trend line tools' })
    .getByRole('menuitemradio', { name })
    .click();
  await expect(canvas).toHaveAttribute('data-active-drawing-tool', id);
};

const selectTrendline = (page: Page, canvas: Locator) =>
  selectLineTool(page, canvas, 'Trendline', 'trend-line');

interface StoredDrawing {
  symbol: string;
  indicatorId?: string;
  indicatorScope?: string;
  anchors: Array<{ logicalIndex: number; price: number; time: number }>;
}

const readDrawings = (page: Page): Promise<StoredDrawing[]> =>
  page.evaluate(() => JSON.parse(localStorage.getItem('procharting.drawings') ?? '[]'));

const clickPlot = async (page: Page, canvas: Locator, x: number, y: number) => {
  const box = await canvas.boundingBox();
  expect(box).not.toBeNull();
  await page.mouse.click(box!.x + box!.width * x, box!.y + box!.height * y);
};

const movePlot = async (page: Page, canvas: Locator, x: number, y: number) => {
  const box = await canvas.boundingBox();
  expect(box).not.toBeNull();
  await page.mouse.move(box!.x + box!.width * x, box!.y + box!.height * y, { steps: 5 });
};

const createWeeklyBtcLayout = () => {
  const row = createLayout('layout-default', 'Account A', 'BTCUSDT');
  row.snapshot.panes[0].timeframe = '1w';
  return row;
};

const expectWeeklyBtc = async (page: Page, canvas: Locator) => {
  await expect(page.getByLabel('BTC/USDT 1W OHLC legend pane 1')).toBeVisible();
  await expect(canvas).toHaveAttribute('data-candle-count', '180');
};

const expectEth = async (page: Page, canvas: Locator) => {
  await expect(symbolButton(page)).toContainText('ETH');
  await expect(canvas).toHaveAttribute('data-candle-count', '180');
};

test('an account without layouts keeps the drawing in progress and its undo history', async ({
  page,
}) => {
  const { canvas, read } = await openChartBeforeAccountRead(page, []);
  await selectTrendline(page, canvas);
  await clickPlot(page, canvas, 0.3, 0.35);
  await clickPlot(page, canvas, 0.45, 0.6);
  await expect(canvas).toHaveAttribute('data-drawings-count', '1');
  await selectTrendline(page, canvas);
  await clickPlot(page, canvas, 0.55, 0.35);

  read.release();
  await waitForAccountRead(page);
  await expect(canvas).toHaveAttribute('data-active-drawing-tool', 'trend-line');
  await clickPlot(page, canvas, 0.7, 0.6);
  await expect(canvas).toHaveAttribute('data-drawings-count', '2');

  const undo = page
    .getByRole('group', { name: 'Chart history' })
    .getByRole('button', { name: 'Undo create trendline' });
  await undo.click();
  await expect(canvas).toHaveAttribute('data-drawings-count', '1');
  await undo.click();
  await expect(canvas).toHaveAttribute('data-drawings-count', '0');
});

for (const { tool, id, placed } of [
  { tool: 'Trendline', id: 'trend-line', placed: 1 },
  { tool: 'Parallel channel', id: 'parallel-channel', placed: 2 },
]) {
  test(`a ${tool} drawing in progress keeps its dates when the layout restores another timeframe`, async ({
    page,
  }) => {
    const { canvas, read } = await openChartBeforeAccountRead(page, [createWeeklyBtcLayout()]);
    const points = [
      [0.45, 0.35],
      [0.6, 0.5],
    ] as const;
    // A finished line through the same points says which dates and prices they name.
    await selectLineTool(page, canvas, 'Trendline', 'trend-line');
    for (const [x, y] of points) await clickPlot(page, canvas, x, y);
    await expect(canvas).toHaveAttribute('data-drawings-count', '1');
    await selectLineTool(page, canvas, tool, id);
    for (const [x, y] of points.slice(0, placed)) await clickPlot(page, canvas, x, y);

    read.release();
    await expectWeeklyBtc(page, canvas);
    await expect(canvas).toHaveAttribute('data-active-drawing-tool', id);
    await clickPlot(page, canvas, 0.7, 0.7);
    await expect(canvas).toHaveAttribute('data-drawings-count', '2');

    await expect.poll(async () => (await readDrawings(page)).length).toBe(2);
    const [control, finished] = await readDrawings(page);
    for (let index = 0; index < placed; index += 1) {
      const expected = control!.anchors[index]!;
      const actual = finished!.anchors[index]!;
      expect(Math.abs(actual.time - expected.time)).toBeLessThan(1);
      expect(actual.price).toBeCloseTo(expected.price, 6);
    }
  });
}

test('restoring another symbol keeps the drawing tool but drops the point placed on the old one', async ({
  page,
}) => {
  const { canvas, read } = await openChartBeforeAccountRead(page, [
    createLayout('layout-default', 'Account A', 'ETHUSDT'),
  ]);
  await selectTrendline(page, canvas);
  await clickPlot(page, canvas, 0.3, 0.35);

  read.release();
  await expectEth(page, canvas);
  await expect(canvas).toHaveAttribute('data-active-drawing-tool', 'trend-line');
  await clickPlot(page, canvas, 0.45, 0.35);
  // The first click on the new symbol starts a line; it does not finish the old one.
  await expect(canvas).toHaveAttribute('data-active-drawing-tool', 'trend-line');
  await expect(canvas).toHaveAttribute('data-drawings-count', '0');
  await clickPlot(page, canvas, 0.7, 0.6);
  await expect(canvas).toHaveAttribute('data-drawings-count', '1');
  await expect
    .poll(async () => (await readDrawings(page)).map((drawing) => drawing.symbol))
    .toEqual(['ETHUSDT']);
});

test('opening a layout by hand still clears the drawing tool', async ({ page }) => {
  const { canvas, read } = await openChartBeforeAccountRead(page, [
    createLayout('layout-default', 'Account A', 'BTCUSDT'),
    createLayout('layout-other', 'Other layout', 'BTCUSDT', false),
  ]);
  read.release();
  await waitForAccountRead(page);
  await selectTrendline(page, canvas);
  await clickPlot(page, canvas, 0.3, 0.35);
  await page.getByRole('button', { name: 'Manage layouts', exact: true }).click();
  await expect(canvas).toHaveAttribute('data-active-drawing-tool', 'trend-line');
  await page.getByRole('menuitem', { name: /Other layout/ }).click();
  await expect(canvas).toHaveAttribute('data-active-drawing-tool', '');
});

const startEndpointDrag = async (page: Page, canvas: Locator) => {
  await selectTrendline(page, canvas);
  await clickPlot(page, canvas, 0.35, 0.35);
  await clickPlot(page, canvas, 0.66, 0.6);
  await expect.poll(async () => (await readDrawings(page)).length).toBe(1);
  const [before] = await readDrawings(page);
  await movePlot(page, canvas, 0.66, 0.6);
  await page.mouse.down();
  return before!;
};

test('restoring another symbol ends the drag of a drawing on the old one', async ({ page }) => {
  const { canvas, read } = await openChartBeforeAccountRead(page, [
    createLayout('layout-default', 'Account A', 'ETHUSDT'),
  ]);
  const before = await startEndpointDrag(page, canvas);

  read.release();
  await expectEth(page, canvas);
  await movePlot(page, canvas, 0.73, 0.45);
  await page.mouse.up();
  // A line drawn on the new symbol is stored after anything the drag could have written.
  await selectTrendline(page, canvas);
  await clickPlot(page, canvas, 0.3, 0.35);
  await clickPlot(page, canvas, 0.5, 0.6);
  await expect.poll(async () => (await readDrawings(page)).length).toBe(2);
  const after = (await readDrawings(page)).find((drawing) => drawing.symbol === 'BTCUSDT');
  expect(after?.anchors).toEqual(before.anchors);
});

test('a drag of a drawing keeps the date of the other end when the timeframe changes', async ({
  page,
}) => {
  const { canvas, read } = await openChartBeforeAccountRead(page, [createWeeklyBtcLayout()]);
  const before = await startEndpointDrag(page, canvas);

  read.release();
  await expectWeeklyBtc(page, canvas);
  await movePlot(page, canvas, 0.73, 0.45);
  await page.mouse.up();
  await expect
    .poll(async () => (await readDrawings(page))[0]?.anchors[1]?.price)
    .not.toBe(before.anchors[1]!.price);
  const [after] = await readDrawings(page);
  expect(Math.abs(after!.anchors[0]!.time - before.anchors[0]!.time)).toBeLessThan(1);
  expect(after!.anchors[0]!.price).toBeCloseTo(before.anchors[0]!.price, 6);
});

const openContentDialog = async (page: Page, canvas: Locator, name: string, id: string) => {
  await page.getByRole('button', { name: 'Text drawing tool group' }).click();
  await page.getByRole('menuitemradio', { name }).click();
  await expect(canvas).toHaveAttribute('data-active-drawing-tool', id);
  await clickPlot(page, canvas, 0.35, 0.35);
  const dialog = page.getByRole('dialog', { name: `Add ${id}`, exact: true });
  await expect(dialog).toBeVisible();
  return dialog;
};

test('restoring another symbol drops an idea that was being written for the old one', async ({
  page,
}) => {
  const { canvas, read } = await openChartBeforeAccountRead(page, [
    createLayout('layout-default', 'Account A', 'ETHUSDT'),
  ]);
  const dialog = await openContentDialog(page, canvas, 'Idea', 'idea');
  await dialog.getByLabel('Idea title').fill('Buy the dip');

  read.release();
  await expectEth(page, canvas);
  await expect(dialog).toHaveCount(0);
  await expect(canvas).toHaveAttribute('data-drawings-count', '0');
});

test('restoring another timeframe keeps an idea that is being written, and its date', async ({
  page,
}) => {
  const { canvas, read } = await openChartBeforeAccountRead(page, [createWeeklyBtcLayout()]);
  await selectTrendline(page, canvas);
  await clickPlot(page, canvas, 0.35, 0.35);
  await clickPlot(page, canvas, 0.6, 0.6);
  // Deselect the line, so that the click for the idea is not one on its handle.
  await page.keyboard.press('Escape');
  const dialog = await openContentDialog(page, canvas, 'Idea', 'idea');
  await dialog.getByLabel('Idea title').fill('Buy the dip');

  read.release();
  await expectWeeklyBtc(page, canvas);
  await dialog.getByLabel('Idea title').press('Enter');
  await expect.poll(async () => (await readDrawings(page)).length).toBe(2);
  const [line, idea] = await readDrawings(page);
  expect(Math.abs(idea!.anchors[0]!.time - line!.anchors[0]!.time)).toBeLessThan(1);
  expect(idea!.anchors[0]!.price).toBeCloseTo(line!.anchors[0]!.price, 6);
});

test('an image still being read when another symbol is restored is not placed on it', async ({
  page,
}) => {
  // Holds the file read until the test lets it finish.
  await page.addInitScript(() => {
    const readAsDataURL = FileReader.prototype.readAsDataURL;
    FileReader.prototype.readAsDataURL = function (blob) {
      Object.assign(window, {
        finishImageRead: () =>
          new Promise<void>((resolve) => {
            this.addEventListener('loadend', () => setTimeout(resolve, 300));
            readAsDataURL.call(this, blob);
          }),
      });
    };
  });
  const { canvas, read } = await openChartBeforeAccountRead(page, [
    createLayout('layout-default', 'Account A', 'ETHUSDT'),
  ]);
  const dialog = await openContentDialog(page, canvas, 'Image', 'image');
  await dialog.locator('input[type="file"]').setInputFiles({
    name: 'pixel.png',
    mimeType: 'image/png',
    buffer: Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
      'base64',
    ),
  });

  read.release();
  await expectEth(page, canvas);
  await page.evaluate(() =>
    (window as unknown as { finishImageRead: () => Promise<void> }).finishImageRead(),
  );
  await expect(canvas).toHaveAttribute('data-drawings-count', '0');
  expect(await readDrawings(page)).toEqual([]);
});

for (const tool of ['Brush', 'Measure']) {
  test(`a ${tool} stroke takes no points while the restored timeframe has no bars`, async ({
    page,
  }) => {
    const weekly = createRequestGate();
    const { canvas, read } = await openChartBeforeAccountRead(
      page,
      [createWeeklyBtcLayout()],
      weekly.waiting,
    );
    if (tool === 'Measure') {
      await page.getByRole('button', { name: 'Measure', exact: true }).click();
    } else {
      await page.getByRole('button', { name: 'Brush drawing tool group' }).click();
      await page.getByRole('menuitemradio', { name: 'Brush' }).click();
    }
    await expect(canvas).toHaveAttribute('data-active-drawing-tool', tool.toLowerCase());
    await movePlot(page, canvas, 0.33, 0.4);
    await page.mouse.down();
    await movePlot(page, canvas, 0.47, 0.43);

    read.release();
    await expect(canvas).toHaveAttribute('data-candle-count', '0');
    await movePlot(page, canvas, 0.61, 0.59);
    await page.mouse.up();
    weekly.release();
    await expectWeeklyBtc(page, canvas);
    await expect.poll(async () => (await readDrawings(page)).length).toBe(1);
    const [drawing] = await readDrawings(page);
    expect(drawing!.anchors.length).toBeGreaterThanOrEqual(2);
    // The daily bars run from 2026-01-01 to 2026-06-29, and the stroke stayed inside them.
    for (const anchor of drawing!.anchors) {
      expect(anchor.time).toBeGreaterThan(Date.UTC(2026, 0, 1));
      expect(anchor.time).toBeLessThan(Date.UTC(2026, 5, 29));
    }
  });
}

const createRsi = (id: string) => ({
  id,
  definitionId: 'rsi',
  visible: true,
  settings: { period: 14, source: 'close', color: '#7e57c2' },
});

const createRsiLayout = (id: string, name: string, rsiIds: string[], active = true) => {
  const row = createLayout(id, name, 'BTCUSDT', active);
  return { ...row, snapshot: { ...row.snapshot, indicators: rsiIds.map(createRsi) } };
};

const rsiCanvases = (page: Page) =>
  page.locator('.chart-indicator-pane-row canvas.chart-indicator-canvas');

const drawTrendlineOn = async (page: Page, canvas: Locator) => {
  await selectTrendline(page, page.locator('canvas.chart-canvas').first());
  await clickPlot(page, canvas, 0.35, 0.3);
  await clickPlot(page, canvas, 0.6, 0.7);
  await expect(canvas).toHaveAttribute('data-drawings-count', '1');
};

const openLayout = async (page: Page, name: string) => {
  const menu = page.getByRole('menu', { name: 'Manage layouts' });
  await page.getByRole('button', { name: 'Manage layouts', exact: true }).click();
  await menu
    .locator('.saved-layout-row')
    .filter({ has: page.getByText(name, { exact: true }) })
    .getByRole('menuitem')
    .click();
  await expect(menu).toHaveCount(0);
};

const removeRsi = async (page: Page) => {
  const removeButton = page.getByRole('button', { name: /^Remove Relative Strength Index/ });
  await page.locator('.indicator-legend-row').filter({ has: removeButton }).hover();
  await removeButton.click();
  await expect(rsiCanvases(page)).toHaveCount(0);
};

const openRsiLayouts = async (page: Page, rows: LayoutRow[]) => {
  await installMocks(page, { layouts: new Map([[ACCOUNT_A.id, rows]]) });
  await page.goto('/');
  await waitForAccountRead(page);
  const price = page.locator('canvas.chart-canvas').first();
  await expect(price).toHaveAttribute('data-candle-count', '180');
  await expect(rsiCanvases(page).first()).toBeVisible();
  return price;
};

test('a drawing on one of two RSI panes is still on that pane after a reload', async ({ page }) => {
  const price = await openRsiLayouts(page, [
    createRsiLayout('layout-default', 'Account A', ['rsi-a', 'rsi-b']),
  ]);
  await drawTrendlineOn(page, price);
  await drawTrendlineOn(page, rsiCanvases(page).nth(1));
  await expect.poll(async () => (await readDrawings(page)).length).toBe(2);

  await page.reload();
  await expect(price).toHaveAttribute('data-candle-count', '180');
  await expect(rsiCanvases(page)).toHaveCount(2);
  await expect(rsiCanvases(page).nth(0)).toHaveAttribute('data-drawings-count', '0');
  await expect(rsiCanvases(page).nth(1)).toHaveAttribute('data-drawings-count', '1');
  // The price canvas counts every drawing of the pane, the ones on its indicators included.
  await expect(price).toHaveAttribute('data-drawings-count', '2');
  const stored = await readDrawings(page);
  expect(stored.filter((drawing) => drawing.indicatorId === undefined)).toHaveLength(1);
  expect(stored.filter((drawing) => drawing.indicatorId === 'rsi-b')).toHaveLength(1);
});

test('unrelated layouts with the same RSI id do not share its drawings', async ({ page }) => {
  await openRsiLayouts(page, [
    createRsiLayout('layout-default', 'First', ['rsi-a']),
    createRsiLayout('layout-second', 'Second', ['rsi-a'], false),
  ]);
  await drawTrendlineOn(page, rsiCanvases(page).first());

  await openLayout(page, 'Second');
  await expect(rsiCanvases(page).first()).toHaveAttribute('data-drawings-count', '0');
  await removeRsi(page);
  await openLayout(page, 'First');
  await expect(rsiCanvases(page).first()).toHaveAttribute('data-drawings-count', '1');
});

test('a copied layout shows the RSI drawings, and removing its RSI keeps them on the original', async ({
  page,
}) => {
  await openRsiLayouts(page, [createRsiLayout('layout-default', 'Original', ['rsi-a'])]);
  await drawTrendlineOn(page, rsiCanvases(page).first());
  await page.getByRole('button', { name: 'Manage layouts', exact: true }).click();
  await page.getByRole('menuitem', { name: /^Make a copy/ }).click();
  await expect(page.getByRole('button', { name: 'Remove Original copy' })).toBeVisible();
  await page.reload();
  await openLayout(page, 'Original copy');
  await expect(rsiCanvases(page).first()).toHaveAttribute('data-drawings-count', '1');

  await removeRsi(page);
  await openLayout(page, 'Original');
  await expect(rsiCanvases(page).first()).toHaveAttribute('data-drawings-count', '1');

  // No other layout has that RSI now, so its drawings go with it.
  await removeRsi(page);
  await expect.poll(async () => (await readDrawings(page)).length).toBe(0);
});

test('an RSI drawing saved without its layout is kept but not put on any RSI', async ({ page }) => {
  const price = await openRsiLayouts(page, [
    createRsiLayout('layout-default', 'Account A', ['rsi-a']),
  ]);
  await drawTrendlineOn(page, rsiCanvases(page).first());
  await expect.poll(async () => (await readDrawings(page)).length).toBe(1);
  await page.evaluate(() => {
    const [drawing] = JSON.parse(localStorage.getItem('procharting.drawings') ?? '[]');
    delete drawing.indicatorScope;
    localStorage.setItem('procharting.drawings', JSON.stringify([drawing]));
  });

  await page.reload();
  await expect(price).toHaveAttribute('data-candle-count', '180');
  await expect(rsiCanvases(page).first()).toHaveAttribute('data-drawings-count', '0');
  await drawTrendlineOn(page, rsiCanvases(page).first());
  await expect
    .poll(async () => (await readDrawings(page)).map((drawing) => Boolean(drawing.indicatorScope)))
    .toEqual([false, true]);
});

for (const tool of ['Path', 'Polyline']) {
  for (const pane of ['RSI', 'price']) {
    test(`a ${tool} finished with Escape stays on the ${pane} pane, also after a reload`, async ({
      page,
    }) => {
      const price = await openRsiLayouts(page, [
        createRsiLayout('layout-default', 'Account A', ['rsi-a']),
      ]);
      const rsi = rsiCanvases(page).first();
      const canvas = pane === 'RSI' ? rsi : price;
      await page.getByRole('button', { name: 'Brush drawing tool group' }).click();
      await page.getByRole('menuitemradio', { name: tool }).click();
      await expect(price).toHaveAttribute('data-active-drawing-tool', tool.toLowerCase());
      await clickPlot(page, canvas, 0.35, 0.3);
      await clickPlot(page, canvas, 0.6, 0.7);
      await page.keyboard.press('Escape');

      const expectOnItsPane = async () => {
        await expect(rsi).toHaveAttribute('data-drawings-count', pane === 'RSI' ? '1' : '0');
        // Counts the drawings of every pane, so it is 1 for both.
        await expect(price).toHaveAttribute('data-drawings-count', '1');
        await expect.poll(async () => (await readDrawings(page)).length).toBe(1);
        const [drawing] = await readDrawings(page);
        expect(drawing!.anchors).toHaveLength(2);
        expect([drawing!.indicatorId, drawing!.indicatorScope]).toEqual(
          pane === 'RSI' ? ['rsi-a', `${ACCOUNT_A.id}:layout-default`] : [undefined, undefined],
        );
      };
      await expectOnItsPane();
      await page.reload();
      await expect(price).toHaveAttribute('data-candle-count', '180');
      await expect(rsi).toBeVisible();
      await expectOnItsPane();
    });
  }
}

test('restoring a newer copy of the layout keeps a drawing in progress on its RSI pane', async ({
  page,
}) => {
  const row = createRsiLayout('layout-default', 'Account A', ['rsi-a']);
  const readGates = new Map<string, Promise<void>>();
  await installMocks(page, { layouts: new Map([[ACCOUNT_A.id, [row]]]), readGates });
  await page.goto('/');
  await expect(rsiCanvases(page)).toHaveCount(1);
  await waitForAccountRead(page);

  // Another device has saved the layout since; the chart opens from this browser's copy first.
  row.snapshot.updatedAt += 1;
  row.snapshot.panes[0].timeframe = '1w';
  const read = createRequestGate();
  readGates.set(ACCOUNT_A.id, read.waiting);
  await page.reload();
  const price = page.locator('canvas.chart-canvas').first();
  await expect(rsiCanvases(page)).toHaveCount(1);
  await expect(price).toHaveAttribute('data-candle-count', '180');
  await selectTrendline(page, price);
  await clickPlot(page, rsiCanvases(page).first(), 0.35, 0.3);
  read.release();
  await expectWeeklyBtc(page, price);
  await clickPlot(page, rsiCanvases(page).first(), 0.6, 0.7);
  await expect(rsiCanvases(page).first()).toHaveAttribute('data-drawings-count', '1');
});

const manageLayouts = async (page: Page, item: RegExp) => {
  await page.getByRole('button', { name: 'Manage layouts', exact: true }).click();
  await page.getByRole('menuitem', { name: item }).click();
};

test('removing all drawings from a copy without the RSI keeps the ones on the original', async ({
  page,
}) => {
  const price = await openRsiLayouts(page, [
    createRsiLayout('layout-default', 'Original', ['rsi-a']),
  ]);
  await drawTrendlineOn(page, rsiCanvases(page).first());
  await manageLayouts(page, /^Make a copy/);
  await expect(page.getByRole('button', { name: 'Remove Original copy' })).toBeVisible();
  await removeRsi(page);
  await expect(price).toHaveAttribute('data-drawings-count', '0');

  await drawTrendlineOn(page, price);
  await page.keyboard.press('Escape');
  await price.click({ button: 'right', position: { x: 300, y: 60 } });
  await page.getByRole('menuitem', { name: 'Remove 1 drawing' }).click();
  await expect(price).toHaveAttribute('data-drawings-count', '0');
  await openLayout(page, 'Original');
  await expect(rsiCanvases(page).first()).toHaveAttribute('data-drawings-count', '1');
});

for (const [kind, ids] of [
  ['duplicate', ['rsi-same', 'rsi-same']],
  ['missing', ['', '']],
] as const) {
  test(`a copy of a layout with ${kind} RSI ids protects the drawings of the original`, async ({
    page,
  }) => {
    await openRsiLayouts(page, [createRsiLayout('layout-default', 'Original', [...ids])]);
    await expect(rsiCanvases(page)).toHaveCount(2);
    await drawTrendlineOn(page, rsiCanvases(page).nth(1));
    await manageLayouts(page, /^Make a copy/);
    await expect(page.getByRole('button', { name: 'Remove Original copy' })).toBeVisible();
    await page.keyboard.press('Escape');

    for (const left of [1, 0]) {
      const removeButton = page
        .getByRole('button', { name: /^Remove Relative Strength Index/ })
        .last();
      await page.locator('.indicator-legend-row').filter({ has: removeButton }).last().hover();
      await removeButton.click();
      await expect(rsiCanvases(page)).toHaveCount(left);
    }
    await openLayout(page, 'Original');
    await expect(rsiCanvases(page).nth(0)).toHaveAttribute('data-drawings-count', '0');
    await expect(rsiCanvases(page).nth(1)).toHaveAttribute('data-drawings-count', '1');
  });
}

const saveLayoutAs = async (page: Page, item: RegExp, name: string) => {
  await manageLayouts(page, item);
  const dialog = page.getByRole('dialog', { name: 'Save chart layout' });
  await dialog.getByRole('textbox').fill(name);
  await dialog.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(dialog).toHaveCount(0);
};

test('a new layout made from the chart starts without the RSI drawings', async ({ page }) => {
  await openRsiLayouts(page, [createRsiLayout('layout-default', 'Original', ['rsi-a'])]);
  await drawTrendlineOn(page, rsiCanvases(page).first());
  await saveLayoutAs(page, /^Create new layout/, 'Separate');
  await expect(rsiCanvases(page).first()).toHaveAttribute('data-drawings-count', '0');

  await removeRsi(page);
  await openLayout(page, 'Original');
  await expect(rsiCanvases(page).first()).toHaveAttribute('data-drawings-count', '1');
});

for (const failRead of [false, true]) {
  test(`an RSI removed ${failRead ? 'after a failed account read' : 'before the account read'} keeps its drawings until the copies are known`, async ({
    page,
  }) => {
    const original = createRsiLayout('layout-default', 'Original', ['rsi-a']);
    const readGates = new Map<string, Promise<void>>();
    const options = {
      layouts: new Map([[ACCOUNT_A.id, [original]]]),
      readGates,
      failRead: false,
    };
    await installMocks(page, options);
    await page.goto('/');
    await expect(rsiCanvases(page)).toHaveCount(1);
    await waitForAccountRead(page);
    await drawTrendlineOn(page, rsiCanvases(page).first());
    await expect.poll(async () => (await readDrawings(page)).length).toBe(1);

    if (!failRead) {
      // Another device has made a copy that this browser has not read yet.
      const copy = createRsiLayout('layout-copy', 'Remote copy', ['rsi-a'], false);
      Object.assign(copy.snapshot, { indicatorScope: `${ACCOUNT_A.id}:layout-default` });
      options.layouts.get(ACCOUNT_A.id)!.push(copy);
    }
    const read = createRequestGate();
    readGates.set(ACCOUNT_A.id, read.waiting);
    options.failRead = failRead;
    await page.reload();
    await expect(rsiCanvases(page).first()).toHaveAttribute('data-drawings-count', '1');
    if (failRead) read.release();
    await removeRsi(page);
    await expect(page.locator('canvas.chart-canvas').first()).toHaveAttribute(
      'data-drawings-count',
      '0',
    );
    await page.waitForTimeout(300);
    expect(await readDrawings(page)).toHaveLength(1);

    if (failRead) {
      // The retry shows that no other layout has the RSI, so its drawing goes with it.
      options.failRead = false;
      await manageLayouts(page, /^Retry sync/);
      await expect.poll(async () => (await readDrawings(page)).length).toBe(0);
    } else {
      read.release();
      await openLayout(page, 'Remote copy');
      await expect(rsiCanvases(page).first()).toHaveAttribute('data-drawings-count', '1');
    }
  });
}

test('the first click in a new layout does not finish a line started in the first one', async ({
  page,
}) => {
  const price = await openRsiLayouts(page, [
    createRsiLayout('layout-default', 'Original', ['rsi-a']),
  ]);
  const rsi = rsiCanvases(page).first();
  await selectTrendline(page, price);
  await clickPlot(page, rsi, 0.3, 0.3);

  await saveLayoutAs(page, /^Create new layout/, 'Independent');
  await expect(price).toHaveAttribute('data-active-drawing-tool', 'trend-line');
  await clickPlot(page, rsi, 0.5, 0.6);
  // Still armed: that click placed a first point, not the last one.
  await expect(price).toHaveAttribute('data-active-drawing-tool', 'trend-line');
  await expect(rsi).toHaveAttribute('data-drawings-count', '0');
  await clickPlot(page, rsi, 0.7, 0.4);
  await expect(rsi).toHaveAttribute('data-drawings-count', '1');
  await expect.poll(async () => (await readDrawings(page)).length).toBe(1);
});

test('undo in a new layout stops at its own drawings and leaves the first layout alone', async ({
  page,
}) => {
  await openRsiLayouts(page, [createRsiLayout('layout-default', 'Original', ['rsi-a'])]);
  const history = page.getByRole('group', { name: 'Chart history' });
  const undo = history.getByRole('button', { name: /^Undo/ });
  const redo = history.getByRole('button', { name: /^Redo/ });
  await drawTrendlineOn(page, rsiCanvases(page).first());

  // Renaming the open layout is not a new one: its history stays.
  await saveLayoutAs(page, /^Rename/, 'First');
  await expect(undo).toBeEnabled();
  await undo.click();
  await expect(rsiCanvases(page).first()).toHaveAttribute('data-drawings-count', '0');
  await redo.click();
  await expect(rsiCanvases(page).first()).toHaveAttribute('data-drawings-count', '1');

  await saveLayoutAs(page, /^Create new layout/, 'Independent');
  await expect(undo).toBeDisabled();
  await expect(redo).toBeDisabled();
  await drawTrendlineOn(page, rsiCanvases(page).first());
  await undo.click();
  await expect(rsiCanvases(page).first()).toHaveAttribute('data-drawings-count', '0');
  await expect(undo).toBeDisabled();
  await expect.poll(async () => (await readDrawings(page)).length).toBe(1);

  await page.reload();
  await openLayout(page, 'First');
  await expect(rsiCanvases(page).first()).toHaveAttribute('data-drawings-count', '1');
});

for (const { peer, assignment, kept } of [
  { peer: 'on the other chart only', assignment: { paneIndex: 1 }, kept: 0 },
  { peer: 'that leaves out this chart', assignment: { excludedPaneIndexes: [0] }, kept: 0 },
  { peer: 'on this chart', assignment: { paneIndex: 0 }, kept: 1 },
]) {
  test(`removing the RSI with a copy that has it ${peer} keeps ${kept} drawings`, async ({
    page,
  }) => {
    const copy = createRsiLayout('layout-copy', 'Peer', ['rsi-a'], false);
    Object.assign(copy.snapshot, {
      selectedLayoutId: '2-vertical',
      indicatorScope: `${ACCOUNT_A.id}:layout-default`,
      panes: [copy.snapshot.panes[0], { ...copy.snapshot.panes[0] }],
    });
    Object.assign(copy.snapshot.indicators[0]!, assignment);
    await openRsiLayouts(page, [createRsiLayout('layout-default', 'Original', ['rsi-a']), copy]);
    await drawTrendlineOn(page, rsiCanvases(page).first());
    await expect.poll(async () => (await readDrawings(page)).length).toBe(1);

    await removeRsi(page);
    // Stored a moment after the pane is gone, so wait for a drawing made later as well.
    await drawTrendlineOn(page, page.locator('canvas.chart-canvas').first());
    await expect
      .poll(async () => (await readDrawings(page)).map((drawing) => Boolean(drawing.indicatorId)))
      .toEqual([...Array.from({ length: kept }, () => true), false]);
    await openLayout(page, 'Peer');
    await expect(page.locator('[data-pane-index="1"] canvas.chart-indicator-canvas')).toHaveCount(
      kept,
    );
    if (kept > 0) {
      await expect(
        page.locator('[data-pane-index="1"] canvas.chart-indicator-canvas'),
      ).toHaveAttribute('data-drawings-count', '1');
    }
  });
}
