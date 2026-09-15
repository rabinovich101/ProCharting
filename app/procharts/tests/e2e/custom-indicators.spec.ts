import { expect, test, type Locator, type Page } from '@playwright/test';
import { TEST_ACCOUNT_LAYOUT_STORAGE_KEY } from './support/chart-layout-storage';

import { signInAsTestUser } from './support/session';

const MOMENTUM_SOURCE = `indicator "Community momentum"
overlay = false
value = ema(close, 3)
plot value`;

const PRICE_SOURCE = `indicator "Community price EMA"
overlay = true
value = ema(close, 3)
plot value`;

/** What the author of `MOMENTUM_SOURCE` typed; the library stores the lowering. */
const PYTHON_MOMENTUM_SOURCE = `from procharting import indicator, ema, plot

indicator("Community momentum", overlay=False)
value = ema(close, 3)
plot(value)`;

const RENAMED_MOMENTUM_SOURCE = `indicator "Community momentum v2"
overlay = false
value = ema(close, 3)
plot value`;

interface MockSharedIndicator {
  authored_source?: string;
  createdAt: number;
  id: string;
  language?: string;
  mine?: boolean;
  source: string;
}

interface PublishRequestBody {
  language?: string;
  source?: string;
}

interface MockSharedCatalog {
  indicators: MockSharedIndicator[];
  postCount: number;
  posts: PublishRequestBody[];
  publishReply?: { status: number; body: unknown };
  /** PATCH /api/indicators/<id>: what the route was asked to do, and its answer. */
  edits: { body: PublishRequestBody; id: string }[];
  editReply?: { status: number; body: unknown };
  /** DELETE /api/indicators/<id>: the ids the route was asked to remove. */
  deletes: string[];
  deleteReply?: { status: number; body: unknown };
  catalogAuthorization?: (string | null)[];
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
    (url) => url.pathname.startsWith('/api/indicators/'),
    async (route) => {
      const id = route.request().url().split('/api/indicators/')[1] ?? '';
      if (route.request().method() === 'DELETE') {
        catalog.deletes.push(id);
        const deleteReply = catalog.deleteReply ?? {
          status: 200,
          body: { id, status: 'deleted' },
        };
        await route.fulfill({
          body: JSON.stringify(deleteReply.body),
          contentType: 'application/json',
          status: deleteReply.status,
        });
        return;
      }
      catalog.edits.push({ body: JSON.parse(route.request().postData() ?? '{}'), id });
      const reply = catalog.editReply ?? {
        status: 403,
        body: {
          error: { code: 'FORBIDDEN', message: 'You can only edit indicators you published.' },
        },
      };
      await route.fulfill({
        body: JSON.stringify(reply.body),
        contentType: 'application/json',
        status: reply.status,
      });
    },
  );

  await page.route(
    (url) => url.pathname === '/api/indicators',
    async (route) => {
      if (route.request().method() === 'GET') {
        catalog.catalogAuthorization?.push(
          route.request().headers().authorization ?? null,
        );
        await route.fulfill({
          body: JSON.stringify({ indicators: catalog.indicators }),
          contentType: 'application/json',
          status: 200,
        });
        return;
      }

      catalog.postCount += 1;
      catalog.posts.push(JSON.parse(route.request().postData() ?? '{}'));
      const reply = catalog.publishReply;
      if (reply) {
        await route.fulfill({
          body: JSON.stringify(reply.body),
          contentType: 'application/json',
          status: reply.status,
        });
        return;
      }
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

/**
 * The editor footer's "PUBLISHES AS <name>" readout. Matched on the CSS-module
 * class because the name it holds also appears in the source the author is typing,
 * and `getByText` cannot tell the readout from the textarea.
 */
const publishesAs = (dialog: Locator) => dialog.locator('[class*="nameReadout"] b');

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

test.describe('shared ProScript indicators', () => {
  test('discovers, searches, adds, refreshes, and restores community indicators', async ({
    page,
  }) => {
    const runtimeErrors = captureRuntimeErrors(page);
    const catalog: MockSharedCatalog = {
      indicators: [
        { createdAt: Date.UTC(2026, 6, 21), id: 'shared-momentum', source: MOMENTUM_SOURCE },
      ],
      deletes: [],
      edits: [],
      postCount: 0,
      posts: [],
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
        page.evaluate(
          ({ storageKey }) => {
            const storedLayoutState = JSON.parse(
              window.localStorage.getItem(storageKey) ?? '{"layouts":[],"activeId":null}',
            );
            const layouts = storedLayoutState.layouts;
            const activeLayoutId = storedLayoutState.activeId;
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
          },
          { storageKey: TEST_ACCOUNT_LAYOUT_STORAGE_KEY },
        ),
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
    const catalog: MockSharedCatalog = { deletes: [], edits: [], indicators: [], postCount: 0, posts: [] };
    await page.setViewportSize({ width: 390, height: 844 });
    await openApp(page, catalog, { signedIn: false });

    await page.getByRole('button', { name: 'Indicators, account required' }).click();

    const authDialog = page.getByRole('dialog', { name: 'Sign up' });
    await expect(authDialog).toBeVisible();
    await expect(authDialog).toContainText(/Account access required\s*indicators/i);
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


  test('publishes an indicator written in Python without compiling it in the browser', async ({
    page,
  }) => {
    const runtimeErrors = captureRuntimeErrors(page);
    const catalog: MockSharedCatalog = { deletes: [], edits: [], indicators: [], postCount: 0, posts: [] };
    await openApp(page, catalog);

    const picker = await openIndicatorPicker(page, 2);
    await picker.getByRole('button', { name: 'Publish new indicator' }).click();

    const dialog = page.getByRole('dialog', { name: 'Publish indicator' });
    await expect(dialog).toBeVisible();
    const badge = dialog.locator('header span').first();
    await expect(badge).toHaveText('ProScript v1');

    const languageSwitch = dialog.getByLabel('Language');
    await expect(languageSwitch).toHaveValue('proscript');
    const source = dialog.getByRole('textbox');
    const proscriptSource = await source.inputValue();
    expect(proscriptSource).toContain('indicator "EMA ribbon"');

    await languageSwitch.selectOption('python');
    await expect(badge).toHaveText('Python beta · AST-only');
    await expect(dialog.getByText('Python Beta indicator source')).toBeVisible();
    await expect(source).toHaveValue(/from procharting import indicator, ema, plot/);
    // The footer names the study, so the author sees what the library will call it
    // before publishing rather than after.
    await expect(publishesAs(dialog)).toHaveText('EMA ribbon');
    // The guide swapped to the Python SDK surface too.
    await expect(
      dialog.locator('code', { hasText: 'from procharting import indicator, ema, plot' }),
    ).toBeVisible();
    await expect(dialog.locator('code', { hasText: 'plot(ma)' })).toBeVisible();
    // Markers are part of the taught surface, not a hidden call.
    await expect(
      dialog.locator('code', { hasText: 'plot_shape(buy, shape="triangle_up")' }),
    ).toBeVisible();

    // The Python compiler lives server-side, so an invalid Python source must
    // still reach the route -- the browser has nothing to reject it with.
    await source.fill('indicator("No plot")');
    await expect(publishesAs(dialog)).toHaveText('No plot');
    // No declaration, no name -- and that is not an error yet, just unfinished.
    await source.fill('plot(close)');
    await expect(publishesAs(dialog)).toHaveText('name it: indicator("Name")');
    await source.fill('indicator("No plot")');
    catalog.publishReply = {
      status: 400,
      body: {
        error: {
          code: 'INVALID_INPUT',
          message: 'Add at least one plot() or plot_shape() statement.',
        },
      },
    };
    await dialog.getByRole('button', { name: 'Publish and add to chart' }).click();
    await expect(dialog.getByRole('alert')).toContainText(
      'Add at least one plot() or plot_shape() statement.',
    );
    expect(catalog.posts.at(-1)).toEqual({ language: 'python', source: 'indicator("No plot")' });

    catalog.publishReply = {
      status: 201,
      body: {
        indicator: {
          authored_source: 'indicator("Ribbon")\nplot(close)',
          createdAt: Date.now(),
          id: 'python-ribbon',
          language: 'python',
          mine: true,
          source: PRICE_SOURCE,
        },
        status: 'published',
      },
    };
    await source.fill('indicator("Ribbon")\nplot(close)');
    await dialog.getByRole('button', { name: 'Publish and add to chart' }).click();

    await expect(dialog).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Indicators, 3 active' })).toBeVisible();
    expect(catalog.posts.at(-1)).toEqual({
      language: 'python',
      source: 'indicator("Ribbon")\nplot(close)',
    });
    // The deliberate 400 above is logged by the browser itself; nothing else may be.
    const unexpectedErrors = runtimeErrors.filter(
      (entry) => !entry.includes('status of 400 (Bad Request)'),
    );
    expect(unexpectedErrors, unexpectedErrors.join('\n')).toEqual([]);
  });

  test('keeps a buffer per language and refuses a broken ProScript source in the browser', async ({
    page,
  }) => {
    const runtimeErrors = captureRuntimeErrors(page);
    const catalog: MockSharedCatalog = { deletes: [], edits: [], indicators: [], postCount: 0, posts: [] };
    await openApp(page, catalog);

    const picker = await openIndicatorPicker(page, 2);
    await picker.getByRole('button', { name: 'Publish new indicator' }).click();
    const dialog = page.getByRole('dialog', { name: 'Publish indicator' });
    const languageSwitch = dialog.getByLabel('Language');
    const source = dialog.getByRole('textbox');

    await source.fill('indicator "Mine"\nplot nothing');
    await languageSwitch.selectOption('python');
    await expect(source).toHaveValue(/from procharting import/);
    await source.fill('# my python');
    await languageSwitch.selectOption('proscript');
    await expect(source).toHaveValue('indicator "Mine"\nplot nothing');
    await languageSwitch.selectOption('python');
    await expect(source).toHaveValue('# my python');
    await languageSwitch.selectOption('proscript');

    // ProScript compiles in the browser, so this never becomes a request.
    await dialog.getByRole('button', { name: 'Publish and add to chart' }).click();
    await expect(dialog.getByRole('alert')).toContainText('Unknown plot series');
    expect(catalog.postCount).toBe(0);

    await dialog.getByRole('button', { name: 'Restore example' }).click();
    await expect(source).toHaveValue(/indicator "EMA ribbon"/);
    expect(runtimeErrors, runtimeErrors.join('\n')).toEqual([]);
  });

  test('labels a Python study Python and lets its author rewrite it in Python', async ({
    page,
  }) => {
    const runtimeErrors = captureRuntimeErrors(page);
    const catalog: MockSharedCatalog = {
      catalogAuthorization: [],
      deletes: [],
      edits: [],
      indicators: [
        {
          authored_source: PYTHON_MOMENTUM_SOURCE,
          createdAt: Date.UTC(2026, 6, 22),
          id: 'python-momentum',
          language: 'python',
          mine: true,
          source: MOMENTUM_SOURCE,
        },
        {
          createdAt: Date.UTC(2026, 6, 21),
          id: 'shared-price',
          mine: false,
          source: PRICE_SOURCE,
        },
      ],
      postCount: 0,
      posts: [],
    };
    await openApp(page, catalog);

    let picker = await openIndicatorPicker(page, 2);
    await picker.getByRole('button', { name: 'Community', exact: true }).click();

    // The row says what its author wrote, not what the library stores.
    const pythonRow = picker.getByRole('menuitemcheckbox', { name: /Community momentum/ });
    await expect(pythonRow).toContainText('Community · Python beta · Separate pane');
    await expect(pythonRow).toContainText('Python');
    await expect(
      picker.getByRole('menuitemcheckbox', { name: /Community price EMA/ }),
    ).toContainText('Community · ProScript v1 · Price overlay');

    // The pencil is offered on your own rows and on no others.
    await expect(picker.getByRole('button', { name: 'Edit Community price EMA' })).toHaveCount(0);
    await pythonRow.click();
    await expect(page.getByRole('button', { name: 'Indicators, 3 active' })).toBeVisible();

    // The picker stays open after a row is added, so the pencil is right there.
    await picker.getByRole('button', { name: 'Edit Community momentum' }).click();

    // It reopens in the dialect it was written in, holding the author's own source.
    const dialog = page.getByRole('dialog', { name: 'Edit indicator' });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByLabel('Language')).toHaveValue('python');
    const source = dialog.getByRole('textbox');
    await expect(source).toHaveValue(PYTHON_MOMENTUM_SOURCE);
    await expect(publishesAs(dialog)).toHaveText('Community momentum');

    const editedPython = PYTHON_MOMENTUM_SOURCE.replace(
      'Community momentum',
      'Community momentum v2',
    );
    await source.fill(editedPython);
    await expect(publishesAs(dialog)).toHaveText('Community momentum v2');

    catalog.editReply = {
      status: 200,
      body: {
        indicator: {
          authored_source: editedPython,
          createdAt: Date.UTC(2026, 6, 22),
          id: 'python-momentum',
          language: 'python',
          mine: true,
          source: RENAMED_MOMENTUM_SOURCE,
          updatedAt: Date.UTC(2026, 6, 23),
        },
        status: 'updated',
      },
    };
    await dialog.getByRole('button', { name: 'Save changes' }).click();
    await expect(dialog).toHaveCount(0);

    expect(catalog.edits).toEqual([
      { body: { language: 'python', source: editedPython }, id: 'python-momentum' },
    ]);
    // Nothing was published: an edit rewrites the row it came from.
    expect(catalog.postCount).toBe(0);

    // The chart carries a snapshot of the source, so the edit has to reach it.
    await expect(
      page.locator('.indicator-legend-overlay[data-visual-pane="oscillator"]', {
        hasText: 'Community momentum v2',
      }),
    ).toBeVisible();

    catalog.indicators[0] = {
      authored_source: editedPython,
      createdAt: Date.UTC(2026, 6, 22),
      id: 'python-momentum',
      language: 'python',
      mine: true,
      source: RENAMED_MOMENTUM_SOURCE,
    };
    picker = await openIndicatorPicker(page, 3);
    await picker.getByRole('button', { name: 'Community', exact: true }).click();
    await expect(
      picker.getByRole('menuitemcheckbox', { name: /Community momentum v2/ }),
    ).toBeVisible();
    // Ownership comes from the bearer, so the catalog read has to carry one.
    expect(catalog.catalogAuthorization).toContain('Bearer e2e-access-token');

    expect(runtimeErrors, runtimeErrors.join('\n')).toEqual([]);
  });

  test('lists the reader\'s own studies under My scripts and deletes one after a confirm', async ({
    page,
  }) => {
    const runtimeErrors = captureRuntimeErrors(page);
    const catalog: MockSharedCatalog = {
      deletes: [],
      edits: [],
      indicators: [
        {
          authored_source: PYTHON_MOMENTUM_SOURCE,
          createdAt: Date.UTC(2026, 6, 22),
          id: 'python-momentum',
          language: 'python',
          mine: true,
          source: MOMENTUM_SOURCE,
        },
        {
          createdAt: Date.UTC(2026, 6, 21),
          id: 'shared-price',
          mine: false,
          source: PRICE_SOURCE,
        },
      ],
      postCount: 0,
      posts: [],
    };
    await openApp(page, catalog);

    const picker = await openIndicatorPicker(page, 2);

    // My scripts is the place the answer to "where do I edit mine" lives: it holds
    // the reader's own rows and nobody else's.
    await picker.getByRole('button', { name: 'My scripts', exact: true }).click();
    await expect(picker.getByText('Your published scripts')).toBeVisible();
    const mine = picker.getByRole('menuitemcheckbox', { name: /Community momentum/ });
    await expect(mine).toBeVisible();
    // No "Community ·" prefix in a list where every row is; the space says when instead.
    await expect(mine).toContainText('Python beta · Separate pane · published Jul 22');
    await expect(
      picker.getByRole('menuitemcheckbox', { name: /Community price EMA/ }),
    ).toHaveCount(0);

    // The same row in Community is marked instead, since that list is everybody's.
    await picker.getByRole('button', { name: 'Community', exact: true }).click();
    await expect(picker.getByRole('menuitemcheckbox', { name: /Community momentum/ })).toContainText(
      'Yours',
    );
    await expect(
      picker.getByRole('menuitemcheckbox', { name: /Community price EMA/ }),
    ).not.toContainText('Yours');
    await expect(picker.getByRole('button', { name: 'Delete Community price EMA' })).toHaveCount(0);

    // Put it on the chart first, so the delete has something to clear.
    await picker.getByRole('menuitemcheckbox', { name: /Community momentum/ }).click();
    await expect(page.getByRole('button', { name: 'Indicators, 3 active' })).toBeVisible();

    // The picker closes behind the confirm, exactly as it does behind the editor.
    await picker.getByRole('button', { name: 'Delete Community momentum' }).click();
    const confirm = page.getByRole('alertdialog', { name: 'Delete “Community momentum”?' });
    await expect(confirm).toBeVisible();
    await expect(confirm).toContainText('This cannot be undone.');

    // Cancelling deletes nothing.
    await confirm.getByRole('button', { name: 'Cancel' }).click();
    await expect(confirm).toHaveCount(0);
    expect(catalog.deletes).toEqual([]);
    await expect(page.getByRole('button', { name: 'Indicators, 3 active' })).toBeVisible();

    // A failed delete keeps the row and says why.
    catalog.deleteReply = {
      status: 403,
      body: {
        error: { code: 'FORBIDDEN', message: 'You can only change indicators you published.' },
      },
    };
    await openIndicatorPicker(page, 3);
    await picker.getByRole('button', { name: 'Community', exact: true }).click();
    await picker.getByRole('button', { name: 'Delete Community momentum' }).click();
    await confirm.getByRole('button', { name: 'Delete indicator', exact: true }).click();
    await expect(confirm.getByRole('alert')).toContainText(
      'You can only change indicators you published.',
    );
    await expect(page.getByRole('button', { name: 'Indicators, 3 active' })).toBeVisible();

    catalog.deleteReply = undefined;
    catalog.indicators = catalog.indicators.filter((entry) => entry.id !== 'python-momentum');
    await confirm.getByRole('button', { name: 'Delete indicator', exact: true }).click();
    await expect(confirm).toHaveCount(0);
    expect(catalog.deletes).toEqual(['python-momentum', 'python-momentum']);

    // Gone from the library and off the author's own chart.
    await expect(page.getByRole('button', { name: 'Indicators, 2 active' })).toBeVisible();
    await expect(
      page.locator('.indicator-legend-overlay', { hasText: 'Community momentum' }),
    ).toHaveCount(0);
    await openIndicatorPicker(page, 2);
    await picker.getByRole('button', { name: 'Community', exact: true }).click();
    await expect(
      picker.getByRole('menuitemcheckbox', { name: /Community momentum/ }),
    ).toHaveCount(0);

    await picker.getByRole('button', { name: 'My scripts', exact: true }).click();
    await expect(picker.getByText('You have not published anything yet')).toBeVisible();

    const unexpectedErrors = runtimeErrors.filter(
      (entry) => !entry.includes('status of 403 (Forbidden)'),
    );
    expect(unexpectedErrors, unexpectedErrors.join('\n')).toEqual([]);
  });

  test('ignores malformed records returned by the shared catalog', async ({ page }) => {
    const runtimeErrors = captureRuntimeErrors(page);
    const catalog: MockSharedCatalog = {
      indicators: [{ createdAt: Date.now(), id: 'broken', source: 'not ProScript' }],
      deletes: [],
      edits: [],
      postCount: 0,
      posts: [],
    };
    await openApp(page, catalog);

    const picker = await openIndicatorPicker(page, 2);
    await picker.getByRole('button', { name: 'Community', exact: true }).click();
    await expect(picker.getByText('No community indicators yet')).toBeVisible();
    await expect(picker.getByRole('menuitemcheckbox')).toHaveCount(0);
    expect(runtimeErrors, runtimeErrors.join('\n')).toEqual([]);
  });
});
