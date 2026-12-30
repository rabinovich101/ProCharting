import { expect, test, type BrowserContext, type Page } from '@playwright/test';

import { E2E_BASE_URL, signInAsTestUser } from './support/session';

const DRAWINGS_STORAGE_KEY = 'procharting.drawings';
const DELETED_DRAWING_IDS_STORAGE_KEY = 'procharting.drawings.deletedIds.v1';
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
    (url) => url.pathname === '/api/stocks',
    (route) => route.fulfill({ json: createMockKlines() }),
  );
  await context.route(
    (url) => url.pathname === '/api/stocks/snapshots',
    (route) => route.fulfill({ json: { tickers: [] } }),
  );
  await context.route(
    (url) => url.pathname === '/api/asset-details',
    (route) => route.fulfill({ json: { details: null } }),
  );
  await context.route(
    (url) => url.pathname === '/api/finnhub/profile',
    (route) => route.fulfill({ json: { profile: null } }),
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

const installStorageWriteFailure = (page: Page, storageKey: string, storageValue?: string) =>
  page.evaluate(
    ({ failedKey, failedValue }) => {
      const originalSetItem = Storage.prototype.setItem;
      Storage.prototype.setItem = function (key, value) {
        if (key === failedKey && (failedValue === undefined || value === failedValue)) {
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
    },
    { failedKey: storageKey, failedValue: storageValue },
  );

const openChart = async (page: Page, diagnostics: string[], symbol?: string, drawingCount = 1) => {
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
  await page.goto(symbol ? `/?symbol=${encodeURIComponent(symbol)}` : '/');
  await expect(page.locator('canvas.chart-canvas').first()).toHaveAttribute(
    'data-drawings-count',
    String(drawingCount),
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
          ],
        },
      ],
    },
  });

  test.beforeEach(async ({ context }) => {
    await installAppMocks(context);
  });

  for (const failedStorageKey of [DRAWINGS_STORAGE_KEY, DELETED_DRAWING_IDS_STORAGE_KEY]) {
    test(`retries a deletion on pagehide after ${failedStorageKey} write fails`, async ({
      page,
    }) => {
      const diagnostics: string[] = [];
      await openChart(page, diagnostics);
      await installStorageWriteFailure(page, failedStorageKey);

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
  }

  test('can undo a deletion after its drawing array write fails', async ({ page }) => {
    const diagnostics: string[] = [];
    await openChart(page, diagnostics);
    await installStorageWriteFailure(page, DRAWINGS_STORAGE_KEY);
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
    await expect
      .poll(() =>
        page.evaluate(
          (key) => JSON.parse(localStorage.getItem(key) ?? '[]'),
          DELETED_DRAWING_IDS_STORAGE_KEY,
        ),
      )
      .toEqual([DELETED_DRAWING_ID]);

    await page
      .getByRole('group', { name: 'Chart history' })
      .getByRole('button', { name: /^Undo/ })
      .click();
    await expect(page.locator('canvas.chart-canvas').first()).toHaveAttribute(
      'data-drawings-count',
      '1',
    );
    await page.evaluate(() => window.dispatchEvent(new Event('restore-drawing-storage')));
    await page.reload();

    await expect(page.locator('canvas.chart-canvas').first()).toHaveAttribute(
      'data-drawings-count',
      '1',
    );
    expect(await readPersistedDrawingIds(page)).toEqual([DELETED_DRAWING_ID]);
    expect(diagnostics).toEqual([]);
  });

  test('restores the drawing array before clearing its deletion marker on undo', async ({
    page,
  }) => {
    const diagnostics: string[] = [];
    await openChart(page, diagnostics);
    await deleteSeededDrawing(page);
    await page.evaluate(
      ({ drawingsKey, deletedIdsKey }) => {
        const originalSetItem = Storage.prototype.setItem;
        Storage.prototype.setItem = function (key, value) {
          if (key === deletedIdsKey && value === '[]') {
            const probeKey = 'e2e.drawings-at-marker-clear';
            if (window.localStorage.getItem(probeKey) === null) {
              const drawings: { id: string }[] = JSON.parse(
                window.localStorage.getItem(drawingsKey) ?? '[]',
              );
              originalSetItem.call(this, probeKey, JSON.stringify(drawings.map(({ id }) => id)));
            }
          }
          originalSetItem.call(this, key, value);
        };
      },
      { drawingsKey: DRAWINGS_STORAGE_KEY, deletedIdsKey: DELETED_DRAWING_IDS_STORAGE_KEY },
    );

    await page
      .getByRole('group', { name: 'Chart history' })
      .getByRole('button', { name: /^Undo/ })
      .click();
    await expect
      .poll(() =>
        page.evaluate(() =>
          JSON.parse(localStorage.getItem('e2e.drawings-at-marker-clear') ?? 'null'),
        ),
      )
      .toEqual([DELETED_DRAWING_ID]);
    expect(await readPersistedDrawingIds(page)).toEqual([DELETED_DRAWING_ID]);
    await page.reload();
    await expect(page.locator('canvas.chart-canvas').first()).toHaveAttribute(
      'data-drawings-count',
      '1',
    );
    expect(diagnostics).toEqual([]);
  });

  test('retains a remote addition when retrying an undo whose journal clear failed', async ({
    page,
    context,
  }) => {
    const diagnostics: string[] = [];
    await page.addInitScript(() => {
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
    await openChart(page, diagnostics);
    await deleteSeededDrawing(page);
    const legacyPage = await context.newPage();
    await legacyPage.route('**/__drawing-storage', (route) =>
      route.fulfill({
        body: '<!doctype html><title>Legacy storage writer</title>',
        contentType: 'text/html',
      }),
    );
    await legacyPage.goto('/__drawing-storage');
    const newDrawing = { ...SEEDED_DRAWING, id: 'remote-addition-before-undo' };
    await legacyPage.evaluate(
      ({ key, drawing }) => window.localStorage.setItem(key, JSON.stringify([drawing])),
      { key: DRAWINGS_STORAGE_KEY, drawing: newDrawing },
    );
    await installStorageWriteFailure(page, DELETED_DRAWING_IDS_STORAGE_KEY, '[]');

    await page
      .getByRole('group', { name: 'Chart history' })
      .getByRole('button', { name: /^Undo/ })
      .click();
    await expect
      .poll(() => page.evaluate(() => window.localStorage.getItem('e2e.drawing-write-failed')))
      .toBe('true');
    const expectedIds = [DELETED_DRAWING_ID, newDrawing.id].sort();
    expect((await readPersistedDrawingIds(page)).sort()).toEqual(expectedIds);

    await page.evaluate(() => {
      window.dispatchEvent(new Event('restore-drawing-storage'));
      window.dispatchEvent(new Event('pagehide'));
    });
    await expect
      .poll(() => readPersistedDrawingIds(page).then((drawingIds) => drawingIds.sort()))
      .toEqual(expectedIds);
    await page.reload();
    await expect(page.locator('canvas.chart-canvas').first()).toHaveAttribute(
      'data-drawings-count',
      '2',
    );
    expect((await readPersistedDrawingIds(page)).sort()).toEqual(expectedIds);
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

  test('synchronizes deletion and undo when only the deletion journal changes', async ({
    page,
    context,
  }) => {
    const diagnostics: string[] = [];
    await openChart(page, diagnostics);
    await createTrendline(page);
    await expect.poll(() => readPersistedDrawingIds(page)).toHaveLength(2);
    const originalIds = await readPersistedDrawingIds(page);
    const undo = page
      .getByRole('group', { name: 'Chart history' })
      .getByRole('button', { name: /^Undo/ });
    await expect(undo).toBeEnabled();
    await installStorageWriteFailure(page, DRAWINGS_STORAGE_KEY);
    const legacyPage = await context.newPage();
    await legacyPage.route('**/__drawing-storage', (route) =>
      route.fulfill({
        body: '<!doctype html><title>Storage writer</title>',
        contentType: 'text/html',
      }),
    );
    await legacyPage.goto('/__drawing-storage');

    // A deletion journal can commit before its drawing array. Both the delete
    // and a later explicit undo must synchronize without an array event.
    await legacyPage.evaluate(
      ({ key, id }) => window.localStorage.setItem(key, JSON.stringify([id])),
      { key: DELETED_DRAWING_IDS_STORAGE_KEY, id: DELETED_DRAWING_ID },
    );
    await expect(page.locator('canvas.chart-canvas').first()).toHaveAttribute(
      'data-drawings-count',
      '1',
    );
    await expect(undo).toBeDisabled();
    expect(await readPersistedDrawingIds(page)).toEqual(originalIds);

    await legacyPage.evaluate(
      (key) => window.localStorage.setItem(key, '[]'),
      DELETED_DRAWING_IDS_STORAGE_KEY,
    );
    await expect(page.locator('canvas.chart-canvas').first()).toHaveAttribute(
      'data-drawings-count',
      '2',
    );
    await expect(undo).toBeDisabled();
    await page.evaluate(() => window.dispatchEvent(new Event('restore-drawing-storage')));
    await page.reload();
    await expect(page.locator('canvas.chart-canvas').first()).toHaveAttribute(
      'data-drawings-count',
      '2',
    );
    expect(await readPersistedDrawingIds(page)).toEqual(originalIds);
    expect(diagnostics).toEqual([]);
  });

  test('remembers an APP deletion made by an older deployment before another stale write', async ({
    page,
    context,
  }) => {
    const diagnostics: string[] = [];
    const legacyPage = await context.newPage();
    await legacyPage.route('**/__drawing-storage', (route) =>
      route.fulfill({
        body: '<!doctype html><title>Legacy storage writer</title>',
        contentType: 'text/html',
      }),
    );
    await legacyPage.goto('/__drawing-storage');
    const deletedDrawing = { ...SEEDED_DRAWING, symbol: 'STOCK:APP' };
    await legacyPage.evaluate(
      ({ key, drawing }) => window.localStorage.setItem(key, JSON.stringify([drawing])),
      { key: DRAWINGS_STORAGE_KEY, drawing: deletedDrawing },
    );
    await openChart(page, diagnostics, deletedDrawing.symbol);

    await legacyPage.evaluate(
      (key) => window.localStorage.setItem(key, '[]'),
      DRAWINGS_STORAGE_KEY,
    );
    await expect(page.locator('canvas.chart-canvas').first()).toHaveAttribute(
      'data-drawings-count',
      '0',
    );
    await expect
      .poll(() =>
        page.evaluate(
          (key) => JSON.parse(localStorage.getItem(key) ?? '[]'),
          DELETED_DRAWING_IDS_STORAGE_KEY,
        ),
      )
      .toEqual([DELETED_DRAWING_ID]);
    await page.reload();
    await expect(page.locator('canvas.chart-canvas').first()).toHaveAttribute(
      'data-drawings-count',
      '0',
    );

    const newDrawing = { ...deletedDrawing, id: 'created-after-legacy-deletion' };
    await legacyPage.evaluate(
      ({ key, drawings }) => window.localStorage.setItem(key, JSON.stringify(drawings)),
      { key: DRAWINGS_STORAGE_KEY, drawings: [deletedDrawing, newDrawing] },
    );
    await expect(page.locator('canvas.chart-canvas').first()).toHaveAttribute(
      'data-drawings-count',
      '1',
    );
    await expect.poll(() => readPersistedDrawingIds(page)).toEqual([newDrawing.id]);
    expect(diagnostics).toEqual([]);
  });

  /** One line per name, from back to front. Each has a place of its own on the chart. */
  const createStack = (names: string, symbol = 'BTCUSDT') =>
    [...names].map((id, index) => ({
      ...SEEDED_DRAWING,
      id,
      symbol,
      anchors: SEEDED_DRAWING.anchors.map((anchor) => ({
        ...anchor,
        price: anchor.price + index * 4,
      })),
    }));
  const readStack = async (page: Page, names: string) =>
    (await readPersistedDrawingIds(page)).filter((id) => names.includes(id)).join('');
  /** The place of the line in the object tree counts from the back. */
  const changeOrder = async (
    page: Page,
    place: number,
    command: 'Bring to front' | 'Send to back',
  ) => {
    const rows = page.locator('.wb-tree-row.wb-tree-drawing');
    if (!(await rows.first().isVisible())) {
      await page.getByRole('button', { name: 'Object tree and data window' }).click();
    }
    await rows.nth(place).click();
    await page.getByRole('button', { name: 'More drawing actions' }).click();
    await page.getByRole('menuitem', { name: 'Visual order', exact: true }).hover();
    await page
      .getByRole('menu', { name: 'Visual order', exact: true })
      .getByRole('menuitem', { name: command, exact: true })
      .click();
  };
  const openOrderWriter = async (context: BrowserContext, drawings: unknown[]) => {
    const writer = await context.newPage();
    await writer.route('**/__drawing-storage', (route) =>
      route.fulfill({ body: '<!doctype html>', contentType: 'text/html' }),
    );
    await writer.goto('/__drawing-storage');
    const saveList = (list: unknown[]) =>
      writer.evaluate(([key, value]) => localStorage.setItem(key, value), [
        DRAWINGS_STORAGE_KEY,
        JSON.stringify(list),
      ] as const);
    await saveList(drawings);
    return saveList;
  };

  test('two undos before a save take back a deletion and an order saved before it', async ({
    page,
    context,
  }) => {
    const diagnostics: string[] = [];
    await openOrderWriter(context, createStack('ab'));
    await openChart(page, diagnostics, undefined, 2);
    await changeOrder(page, 0, 'Bring to front');
    await expect.poll(() => readStack(page, 'ab')).toBe('ba');

    await page.getByRole('button', { name: 'Delete drawing', exact: true }).click();
    await page.keyboard.press('ControlOrMeta+z');
    await page.keyboard.press('ControlOrMeta+z');
    await expect(page.locator('canvas.chart-canvas').first()).toHaveAttribute(
      'data-drawings-count',
      '2',
    );
    // Past the save, which must not turn the order around again.
    await page.waitForTimeout(500);
    expect(await readStack(page, 'ab')).toBe('ab');
    await page.reload();
    await expect(page.locator('canvas.chart-canvas').first()).toHaveAttribute(
      'data-drawings-count',
      '2',
    );
    expect(await readStack(page, 'ab')).toBe('ab');
    expect(diagnostics).toEqual([]);
  });

  for (const isPeerSeen of [true, false]) {
    const seen = isPeerSeen ? 'seen by the chart' : 'not seen by the chart yet';
    for (const { change, peerStacks, run, stacks } of [
      {
        change: 'a new line sent to the back',
        peerStacks: ['ba', 'cd'],
        run: async (page: Page) => {
          await createTrendline(page);
          await expect(page.locator('.wb-tree-row.wb-tree-drawing')).toHaveCount(3);
          await changeOrder(page, 2, 'Send to back');
        },
        stacks: { BTCUSDT: ['new', 'b', 'a'], ETHUSDT: ['c', 'd'] },
      },
      {
        change: 'a line brought to the front',
        peerStacks: ['ab', 'dc'],
        run: (page: Page) => changeOrder(page, 0, 'Bring to front'),
        stacks: { BTCUSDT: ['b', 'a'], ETHUSDT: ['d', 'c'] },
      },
    ]) {
      test(`${change} and an order from another tab both hold, ${seen}`, async ({
        page,
        context,
      }) => {
        const diagnostics: string[] = [];
        const [btc, eth] = [createStack('ab'), createStack('cd', 'ETHUSDT')];
        const saveList = await openOrderWriter(context, [...btc, ...eth]);
        await page.addInitScript((blockStorageEvents) => {
          const originalSetTimeout = window.setTimeout.bind(window);
          window.setTimeout = ((handler: TimerHandler, delay?: number, ...args: unknown[]) =>
            delay === 250 ? 0 : originalSetTimeout(handler, delay, ...args)) as typeof setTimeout;
          if (!blockStorageEvents) return;
          window.addEventListener('storage', (event) => event.stopImmediatePropagation(), true);
        }, !isPeerSeen);
        await openChart(page, diagnostics, undefined, 2);
        await page.getByRole('button', { name: 'Object tree and data window' }).click();
        await run(page);
        const undo = page
          .getByRole('group', { name: 'Chart history' })
          .getByRole('button', { name: /^Undo/ });
        await expect(undo).toBeEnabled();

        const byName = new Map([...btc, ...eth].map((line) => [line.id, line]));
        await saveList([...peerStacks.join('')].map((name) => byName.get(name)));
        // A chart that has seen another tab's change clears its history.
        if (isPeerSeen) await expect(undo).toBeDisabled();
        else await expect(undo).toBeEnabled();
        await page.evaluate(() => window.dispatchEvent(new Event('pagehide')));

        const readStacks = () =>
          page.evaluate((key) => {
            const saved: Record<string, string[]> = {};
            const list: Array<{ id: string; symbol: string }> = JSON.parse(localStorage[key]);
            for (const { id, symbol } of list)
              (saved[symbol] ??= []).push(id.length > 1 ? 'new' : id);
            return saved;
          }, DRAWINGS_STORAGE_KEY);
        expect(await readStacks()).toEqual(stacks);
        await page.reload();
        await expect(page.locator('canvas.chart-canvas').first()).toHaveAttribute(
          'data-drawings-count',
          String(stacks.BTCUSDT.length),
        );
        expect(await readStacks()).toEqual(stacks);
        expect(diagnostics).toEqual([]);
      });
    }
  }

  test('undoing the deletion of a drawing brought to the front puts it back in front', async ({
    page,
  }) => {
    const diagnostics: string[] = [];
    // Without the save 250 ms after an edit, `pagehide` saves all of it at once.
    await page.addInitScript(() => {
      const originalSetTimeout = window.setTimeout.bind(window);
      window.setTimeout = ((handler: TimerHandler, delay?: number, ...args: unknown[]) =>
        delay === 250 ? 0 : originalSetTimeout(handler, delay, ...args)) as typeof setTimeout;
    });
    await openChart(page, diagnostics);
    const canvas = page.locator('canvas.chart-canvas').first();
    await createTrendline(page);
    await expect(canvas).toHaveAttribute('data-drawings-count', '2');
    await page.evaluate(() => window.dispatchEvent(new Event('pagehide')));
    const [seededId, newId] = await readPersistedDrawingIds(page);

    await page.getByRole('button', { name: 'Object tree and data window' }).click();
    await page.locator('.wb-tree-row.wb-tree-drawing').first().click();
    await page.getByRole('button', { name: 'More drawing actions' }).click();
    await page.getByRole('menuitem', { name: 'Visual order', exact: true }).hover();
    await page
      .getByRole('menu', { name: 'Visual order', exact: true })
      .getByRole('menuitem', { name: 'Bring to front', exact: true })
      .click();
    await page.getByRole('button', { name: 'Delete drawing', exact: true }).click();
    await expect(canvas).toHaveAttribute('data-drawings-count', '1');
    const undo = page
      .getByRole('group', { name: 'Chart history' })
      .getByRole('button', { name: /^Undo/ });
    await undo.click();
    await expect(canvas).toHaveAttribute('data-drawings-count', '2');
    await page.evaluate(() => window.dispatchEvent(new Event('pagehide')));
    expect(await readPersistedDrawingIds(page)).toEqual([newId, seededId]);

    // Undoing the move as well takes the order back.
    await undo.click();
    await page.evaluate(() => window.dispatchEvent(new Event('pagehide')));
    expect(await readPersistedDrawingIds(page)).toEqual([seededId, newId]);
    expect(diagnostics).toEqual([]);
  });

  for (const delayStorageEvents of [false, true]) {
    test(`a new drawing keeps the stacking order another tab saved, with ${delayStorageEvents ? 'delayed' : 'live'} storage events`, async ({
      page,
      context,
    }) => {
      const diagnostics: string[] = [];
      const [below, above] = ['below', 'above'].map((id) => ({
        ...SEEDED_DRAWING,
        id,
        symbol: 'ETHUSDT',
      }));
      const otherPage = await context.newPage();
      await otherPage.route('**/__drawing-storage', (route) =>
        route.fulfill({ body: '<!doctype html>', contentType: 'text/html' }),
      );
      await otherPage.goto('/__drawing-storage');
      const store = (drawings: unknown[]) =>
        otherPage.evaluate(([key, value]) => localStorage.setItem(key, value), [
          DRAWINGS_STORAGE_KEY,
          JSON.stringify(drawings),
        ] as const);
      await store([SEEDED_DRAWING, below, above]);
      // Without the save 250 ms after an edit, `pagehide` is the first one to merge the two tabs.
      await page.addInitScript((blockStorageEvents) => {
        const originalSetTimeout = window.setTimeout.bind(window);
        window.setTimeout = ((handler: TimerHandler, delay?: number, ...args: unknown[]) =>
          delay === 250 ? 0 : originalSetTimeout(handler, delay, ...args)) as typeof setTimeout;
        if (!blockStorageEvents) return;
        window.addEventListener('storage', (event) => event.stopImmediatePropagation(), true);
      }, delayStorageEvents);
      await openChart(page, diagnostics);
      await createTrendline(page);
      await expect(page.locator('canvas.chart-canvas').first()).toHaveAttribute(
        'data-drawings-count',
        '2',
      );

      const undo = page
        .getByRole('group', { name: 'Chart history' })
        .getByRole('button', { name: /^Undo/ });
      await expect(undo).toBeEnabled();
      await store([SEEDED_DRAWING, above, below]);
      // A chart that has seen another tab's change clears its history.
      if (delayStorageEvents) await expect(undo).toBeEnabled();
      else await expect(undo).toBeDisabled();
      await page.evaluate(() => window.dispatchEvent(new Event('pagehide')));
      await expect.poll(() => readPersistedDrawingIds(page)).toHaveLength(4);
      expect(await readPersistedDrawingIds(page)).toEqual([
        DELETED_DRAWING_ID,
        'above',
        'below',
        expect.stringMatching(/^trend-line-/),
      ]);
      expect(diagnostics).toEqual([]);
    });
  }

  for (const symbol of ['BTCUSDT', 'STOCK:APP']) {
    for (const overwriteWhileClosed of [false, true]) {
      test(`keeps ${symbol} drawings deleted after an older deployment writes ${overwriteWhileClosed ? 'during reload' : 'to an open chart'}`, async ({
        page,
        context,
      }) => {
        const diagnostics: string[] = [];
        const legacyPage = await context.newPage();
        await context.route('**/__drawing-storage', (route) =>
          route.fulfill({
            body: '<!doctype html><title>Legacy storage writer</title>',
            contentType: 'text/html',
          }),
        );
        await legacyPage.goto('/__drawing-storage');
        const deletedDrawing = { ...SEEDED_DRAWING, symbol };
        await legacyPage.evaluate(
          ({ key, drawing }) => window.localStorage.setItem(key, JSON.stringify([drawing])),
          { key: DRAWINGS_STORAGE_KEY, drawing: deletedDrawing },
        );
        await openChart(page, diagnostics, symbol);
        await deleteSeededDrawing(page);
        await page.reload();
        await expect(page.locator('canvas.chart-canvas').first()).toHaveAttribute(
          'data-drawings-count',
          '0',
        );
        if (overwriteWhileClosed) await page.goto('/__drawing-storage');

        // A pre-fix bundle only writes its cached drawing array. Its stale item
        // must stay deleted, while a genuinely new drawing still synchronizes.
        const newDrawing = { ...deletedDrawing, id: 'created-by-older-deployment' };
        await legacyPage.evaluate(
          ({ key, drawings }) => window.localStorage.setItem(key, JSON.stringify(drawings)),
          { key: DRAWINGS_STORAGE_KEY, drawings: [deletedDrawing, newDrawing] },
        );
        if (overwriteWhileClosed) {
          await page.goto(`/?symbol=${encodeURIComponent(symbol)}`);
        }

        await expect(page.locator('canvas.chart-canvas').first()).toHaveAttribute(
          'data-drawings-count',
          '1',
        );
        await expect.poll(() => readPersistedDrawingIds(page)).toEqual([newDrawing.id]);
        await page.reload();
        await expect(page.locator('canvas.chart-canvas').first()).toHaveAttribute(
          'data-drawings-count',
          '1',
        );
        expect(await readPersistedDrawingIds(page)).toEqual([newDrawing.id]);
        expect(diagnostics).toEqual([]);
      });
    }
  }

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
