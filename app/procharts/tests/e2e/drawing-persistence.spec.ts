import { expect, test, type BrowserContext, type Page } from '@playwright/test';

import { E2E_BASE_URL, signInAsTestUser } from './support/session';

const DRAWINGS_STORAGE_KEY = 'procharting.drawings';
const DELETED_DRAWING_ID = 'deleted-in-another-tab';
const FIXTURE_START = Date.UTC(2026, 0, 1);
const SEEDED_DRAWING = {
  id: DELETED_DRAWING_ID,
  kind: 'trend-line',
  paneIndex: 0,
  symbol: 'BTCUSDT',
  anchors: [
    { logicalIndex: 100, price: 110, time: FIXTURE_START + 100 * 86_400_000 },
    { logicalIndex: 180, price: 118, time: FIXTURE_START + 180 * 86_400_000 },
  ],
  createdAt: FIXTURE_START,
  updatedAt: FIXTURE_START,
};

const createMockKlines = () =>
  Array.from({ length: 240 }, (_unused, index) => {
    const open = 100 + Math.sin(index / 8) * 6 + index * 0.08;
    const close = open + Math.cos(index / 5) * 2;
    return [
      FIXTURE_START + index * 86_400_000,
      open.toFixed(2),
      (Math.max(open, close) + 1.25).toFixed(2),
      (Math.min(open, close) - 1.1).toFixed(2),
      close.toFixed(2),
      (15_000 + index * 35).toFixed(2),
    ];
  });

const installAppMocks = async (context: BrowserContext) => {
  await context.addInitScript(() => {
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
  });
  await context.route(
    (url) => url.pathname === '/rest/v1/chart_layouts',
    (route) => route.fulfill({ json: [] }),
  );
  await context.route(
    (url) => url.pathname === '/api/binance',
    (route) => route.fulfill({ json: createMockKlines() }),
  );
  await context.route(
    (url) => url.pathname === '/api/binance/tickers',
    (route) =>
      route.fulfill({ json: { tickers: [{ symbol: 'BTCUSDT', base: 'BTC', quote: 'USDT' }] } }),
  );
  await context.route('https://www.googletagmanager.com/gtag/js**', (route) =>
    route.fulfill({ body: '', contentType: 'application/javascript', status: 200 }),
  );
};

const readPersistedDrawingIds = (page: Page) =>
  page.evaluate((storageKey) => {
    const drawings: { id: string }[] = JSON.parse(window.localStorage.getItem(storageKey) ?? '[]');
    return drawings.map((drawing) => drawing.id);
  }, DRAWINGS_STORAGE_KEY);

const openChart = async (page: Page, diagnostics: string[]) => {
  const devtools = await page.context().newCDPSession(page);
  await devtools.send('Runtime.enable');
  devtools.on('Runtime.exceptionThrown', ({ exceptionDetails }) => {
    diagnostics.push(exceptionDetails.exception?.description ?? exceptionDetails.text);
  });
  devtools.on('Runtime.consoleAPICalled', ({ type, args }) => {
    if (type === 'error') {
      diagnostics.push(args.map((argument) => argument.value ?? argument.description).join(' '));
    }
  });
  await signInAsTestUser(page);
  await page.goto('/');
  await expect(page.locator('canvas.chart-canvas').first()).toHaveAttribute(
    'data-drawings-count',
    '1',
  );
};

const deleteSeededDrawing = async (page: Page) => {
  await page.getByRole('button', { name: 'Object tree and data window' }).click();
  await page.locator('.wb-tree-row.wb-tree-drawing').first().click();
  await page.getByRole('button', { name: 'Delete drawing', exact: true }).click();
  await expect(page.locator('canvas.chart-canvas').first()).toHaveAttribute(
    'data-drawings-count',
    '0',
  );
  await expect.poll(() => readPersistedDrawingIds(page)).toEqual([]);
};

const createTrendline = async (page: Page) => {
  const canvas = page.locator('[data-pane-row="price"] canvas.chart-canvas').first();
  await page.getByRole('button', { name: 'Trendline drawing tool group' }).click();
  await page
    .getByRole('menu', { name: 'Trend line tools' })
    .getByRole('menuitemradio', { name: 'Trendline' })
    .click();
  await expect(canvas).toHaveAttribute('data-active-drawing-tool', 'trend-line');
  const box = await canvas.boundingBox();
  expect(box).not.toBeNull();
  await page.mouse.click(box!.x + box!.width * 0.32, box!.y + box!.height * 0.35);
  await page.mouse.click(box!.x + box!.width * 0.62, box!.y + box!.height * 0.62);
};

test.describe('drawing persistence across tabs', () => {
  // Browser-context storageState seeds once, including for new pages. An init
  // script would reinsert the fixture on reload and conceal the real writer.
  test.use({
    storageState: {
      cookies: [],
      origins: [
        {
          origin: E2E_BASE_URL,
          localStorage: [
            { name: DRAWINGS_STORAGE_KEY, value: JSON.stringify([SEEDED_DRAWING]) },
            { name: 'procharting.chartLayouts', value: '[]' },
          ],
        },
      ],
    },
  });

  test.beforeEach(async ({ context }) => {
    await installAppMocks(context);
  });

  test('retries a deletion on pagehide after a storage write fails', async ({ page }) => {
    const diagnostics: string[] = [];
    await openChart(page, diagnostics);
    await page.evaluate((storageKey) => {
      const originalSetItem = Storage.prototype.setItem;
      Storage.prototype.setItem = function (key, value) {
        if (key === storageKey) {
          originalSetItem.call(this, 'e2e.drawing-write-failed', 'true');
          throw new DOMException('Injected drawing storage failure', 'QuotaExceededError');
        }
        originalSetItem.call(this, key, value);
      };
      window.addEventListener(
        'restore-drawing-storage',
        () => {
          Storage.prototype.setItem = originalSetItem;
        },
        { once: true },
      );
    }, DRAWINGS_STORAGE_KEY);

    await page.getByRole('button', { name: 'Object tree and data window' }).click();
    await page.locator('.wb-tree-row.wb-tree-drawing').first().click();
    await page.getByRole('button', { name: 'Delete drawing', exact: true }).click();
    await expect(page.locator('canvas.chart-canvas').first()).toHaveAttribute(
      'data-drawings-count',
      '0',
    );
    await expect
      .poll(() => page.evaluate(() => window.localStorage.getItem('e2e.drawing-write-failed')))
      .toBe('true');
    expect(await readPersistedDrawingIds(page)).toEqual([DELETED_DRAWING_ID]);
    await page.evaluate(() => window.dispatchEvent(new Event('restore-drawing-storage')));

    await page.reload();

    await expect(page.locator('canvas.chart-canvas').first()).toHaveAttribute(
      'data-drawings-count',
      '0',
    );
    await expect.poll(() => readPersistedDrawingIds(page)).toEqual([]);
    expect(diagnostics).toEqual([]);
  });

  test('honors an empty drawing snapshot written by an older app version', async ({
    page,
    context,
  }) => {
    const diagnostics: string[] = [];
    const olderPage = await context.newPage();
    await openChart(olderPage, diagnostics);
    // This same-origin page models a legacy writer that only knows the drawing
    // array, without mounting another workspace or writing new sync metadata.
    await page.route('**/__drawing-storage', (route) =>
      route.fulfill({
        body: '<!doctype html><title>Legacy storage writer</title>',
        contentType: 'text/html',
      }),
    );
    await page.goto('/__drawing-storage');
    await page.evaluate(
      (storageKey) => window.localStorage.setItem(storageKey, '[]'),
      DRAWINGS_STORAGE_KEY,
    );

    await olderPage.reload();

    await expect(olderPage.locator('canvas.chart-canvas').first()).toHaveAttribute(
      'data-drawings-count',
      '0',
    );
    await expect.poll(() => readPersistedDrawingIds(page)).toEqual([]);
    expect(diagnostics).toEqual([]);
  });

  for (const delayStorageEvents of [false, true]) {
    test.describe(
      delayStorageEvents ? 'with delayed storage events' : 'with live storage events',
      () => {
        const openOlderChart = async (context: BrowserContext, diagnostics: string[]) => {
          const olderPage = await context.newPage();
          if (delayStorageEvents) {
            // A suspended/background tab can act before its queued storage event.
            // Block notification so the test exercises the fresh read at flush.
            await olderPage.addInitScript(() => {
              window.addEventListener(
                'storage',
                (event) => {
                  if (event.key === null || event.key.startsWith('procharting.drawings')) {
                    event.stopImmediatePropagation();
                  }
                },
                true,
              );
            });
          }
          await openChart(olderPage, diagnostics);
          return olderPage;
        };

        test('keeps a deletion when an older tab reloads and flushes on pagehide', async ({
          page,
          context,
        }) => {
          const diagnostics: string[] = [];
          await openChart(page, diagnostics);
          const olderPage = await openOlderChart(context, diagnostics);
          await deleteSeededDrawing(page);
          if (!delayStorageEvents) {
            await expect(olderPage.locator('canvas.chart-canvas').first()).toHaveAttribute(
              'data-drawings-count',
              '0',
            );
          }

          await olderPage.reload();

          await expect(olderPage.locator('canvas.chart-canvas').first()).toHaveAttribute(
            'data-drawings-count',
            '0',
          );
          await expect.poll(() => readPersistedDrawingIds(page)).toEqual([]);
          await page.reload();
          await expect(page.locator('canvas.chart-canvas').first()).toHaveAttribute(
            'data-drawings-count',
            '0',
          );
          expect(diagnostics).toEqual([]);
        });

        test('keeps a deletion when an older tab creates another drawing', async ({
          page,
          context,
        }) => {
          const diagnostics: string[] = [];
          await openChart(page, diagnostics);
          const olderPage = await openOlderChart(context, diagnostics);
          await deleteSeededDrawing(page);

          await createTrendline(olderPage);

          await expect.poll(() => readPersistedDrawingIds(olderPage)).toEqual([expect.any(String)]);
          const persistedIds = await readPersistedDrawingIds(olderPage);
          expect(persistedIds).not.toContain(DELETED_DRAWING_ID);
          await page.reload();
          await expect(page.locator('canvas.chart-canvas').first()).toHaveAttribute(
            'data-drawings-count',
            '1',
          );
          expect(await readPersistedDrawingIds(page)).toEqual(persistedIds);
          expect(diagnostics).toEqual([]);
        });
      },
    );
  }
});
