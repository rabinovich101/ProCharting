import { expect, test, type BrowserContext, type Page } from '@playwright/test';

import { createDrawingContentId } from '../../features/chart/lib/drawing-storage';
import { E2E_BASE_URL, signInAsTestUser } from './support/session';

const DRAWINGS_STORAGE_KEY = 'procharting.drawings';
const DELETED_DRAWING_IDS_STORAGE_KEY = 'procharting.drawings.deletedIds.v1';
const DRAWING_METADATA_STORAGE_KEY = 'procharting.drawings.metadata.v1';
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

/**
 * The deletion journal hides a drawing that an older version wrote back; the stored list drops it
 * with the next edit, not before, because a write without one could undo another tab's.
 */
const expectEditToRemoveDeletedDrawing = async (page: Page, keptId: string) => {
  await createTrendline(page);
  await expect.poll(() => readPersistedDrawingIds(page)).not.toContain(DELETED_DRAWING_ID);
  const drawingIds = await readPersistedDrawingIds(page);
  expect(drawingIds).toContain(keptId);
  expect(drawingIds).toHaveLength(2);
};

/** A page of the app's origin without the chart: writes storage as another tab or version would. */
const openStorageWriter = async (context: BrowserContext, stored: Record<string, unknown>) => {
  const writer = await context.newPage();
  await writer.route('**/__drawing-storage', (route) =>
    route.fulfill({ body: '<!doctype html>', contentType: 'text/html' }),
  );
  await writer.goto('/__drawing-storage');
  const write = (values: Record<string, unknown>) =>
    writer.evaluate(
      (entries) => entries.forEach(([key, value]) => window.localStorage.setItem(key, value)),
      Object.entries(values).map(([key, value]) => [key, JSON.stringify(value)] as const),
    );
  await write(stored);
  return { writer, write };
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

  // Every line has a place of its own, so that each can be told from the others on the chart.
  const lineAt = (id: string, start: number, end: number, price: number) => ({
    ...SEEDED_DRAWING,
    id,
    anchors: [
      { logicalIndex: start, price, time: FIXTURE_START + start * 86_400_000 },
      { logicalIndex: end, price: price + 6, time: FIXTURE_START + end * 86_400_000 },
    ],
  });
  const ADDED_DRAWING = lineAt('added-in-another-tab', 130, 210, 104);
  const OLD_DRAWING = { ...lineAt('old', 150, 220, 122), createdAt: FIXTURE_START + 1 };
  /** Selects every line in the object tree: the chart has to show exactly these. */
  const expectSelectableLines = async (
    page: Page,
    lines: ReadonlyArray<Pick<typeof SEEDED_DRAWING, 'anchors'>>,
  ) => {
    const treeButton = page.getByRole('button', { name: 'Object tree and data window' });
    const rows = page.locator('.wb-tree-row.wb-tree-drawing');
    if (!(await page.locator('.wb-tree').isVisible())) await treeButton.click();
    await expect(rows).toHaveCount(lines.length);
    const canvas = page.locator('canvas.chart-canvas').first();
    const selected: string[] = [];
    for (let index = 0; index < lines.length; index += 1) {
      await rows.nth(index).click();
      await expect(rows.nth(index)).toHaveAttribute('data-selected', 'true');
      await expect(canvas).not.toHaveAttribute('data-selected-drawing', selected.at(-1) ?? '');
      selected.push((await canvas.getAttribute('data-selected-drawing')) ?? '');
    }
    const placeOf = ({ anchors }: Pick<typeof SEEDED_DRAWING, 'anchors'>) =>
      anchors
        .map(({ logicalIndex, price }) => `${logicalIndex.toFixed(2)},${price.toFixed(2)}`)
        .join('|');
    expect(selected.map((label) => label.split('|').slice(-2).join('|')).sort()).toEqual(
      lines.map(placeOf).sort(),
    );
    // Selecting is no edit. Nothing stays selected for the steps that follow.
    await page.keyboard.press('Escape');
  };
  const { id: _oldId, ...DRAWING_WITHOUT_ID } = OLD_DRAWING;
  const olderTabCases = [
    { change: 'a deletion', seed: [SEEDED_DRAWING], stored: [] },
    { change: 'an addition', seed: [SEEDED_DRAWING], stored: [SEEDED_DRAWING, ADDED_DRAWING] },
    // The chart has something to clean up in each of these; it waits for an edit to do it.
    {
      change: 'an addition next to a drawing deleted earlier',
      seed: [SEEDED_DRAWING, OLD_DRAWING],
      deletedIds: [OLD_DRAWING.id],
      stored: [SEEDED_DRAWING, ADDED_DRAWING],
    },
    {
      change: 'an addition next to a drawing without an id',
      seed: [SEEDED_DRAWING, DRAWING_WITHOUT_ID],
      drawingCount: 2,
      stored: [SEEDED_DRAWING, ADDED_DRAWING],
    },
    {
      change: 'an addition next to a drawing stored twice',
      seed: [SEEDED_DRAWING, SEEDED_DRAWING],
      stored: [SEEDED_DRAWING, ADDED_DRAWING],
    },
  ];
  for (const { trigger, change, seed, deletedIds, drawingCount, stored } of [
    'startup save',
    'pagehide',
  ].flatMap((trigger) =>
    olderTabCases.map((olderTabCase) => ({
      trigger,
      deletedIds: [] as string[],
      drawingCount: 1,
      ...olderTabCase,
    })),
  )) {
    test(`a chart without edits keeps ${change} that an older tab stores during its ${trigger}`, async ({
      page,
      context,
    }) => {
      const diagnostics: string[] = [];
      const storedByOlderTab = JSON.stringify(stored);
      // Puts the older tab's write between the chart's read of the stored drawings and its
      // write, where the chart cannot see it. Only on the first load: the reload is a normal one.
      await page.addInitScript(
        ({ storageKey, seedValue, deletionsKey, deletions, olderValue, holdStartupSave }) => {
          if (window.sessionStorage.getItem('e2e.drawing-writes') !== null) return;
          window.sessionStorage.setItem('e2e.drawing-writes', '0');
          window.localStorage.setItem(storageKey, seedValue);
          window.localStorage.setItem(deletionsKey, deletions);
          const originalSetItem = Storage.prototype.setItem;
          Storage.prototype.setItem = function (key, value) {
            if (this === window.localStorage && key === storageKey) {
              const writes = Number(window.sessionStorage.getItem('e2e.drawing-writes')) + 1;
              originalSetItem.call(window.sessionStorage, 'e2e.drawing-writes', String(writes));
              originalSetItem.call(this, key, olderValue);
            }
            originalSetItem.call(this, key, value);
          };
          if (!holdStartupSave) return;
          const originalSetTimeout = window.setTimeout.bind(window);
          // The save is debounced by 250 ms; without it `pagehide` is the first one to write.
          window.setTimeout = ((handler: TimerHandler, delay?: number, ...args: unknown[]) =>
            delay === 250 ? 0 : originalSetTimeout(handler, delay, ...args)) as typeof setTimeout;
        },
        {
          storageKey: DRAWINGS_STORAGE_KEY,
          seedValue: JSON.stringify(seed),
          deletionsKey: DELETED_DRAWING_IDS_STORAGE_KEY,
          deletions: JSON.stringify(deletedIds),
          olderValue: storedByOlderTab,
          holdStartupSave: trigger === 'pagehide',
        },
      );
      await openChart(page, diagnostics, undefined, drawingCount);
      if (trigger === 'pagehide') {
        await page.evaluate(() => window.dispatchEvent(new Event('pagehide')));
      } else {
        await page.waitForTimeout(600);
      }
      const writes = await page.evaluate(() => sessionStorage.getItem('e2e.drawing-writes'));
      if (writes === '0') {
        const shown = seed.filter(
          (line) => !('id' in line) || !deletedIds.includes(String(line.id)),
        );
        await expectSelectableLines(page, shown.slice(0, drawingCount));
      }

      if (writes === '0') {
        const legacyPage = await context.newPage();
        await legacyPage.route('**/__drawing-storage', (route) =>
          route.fulfill({ body: '<!doctype html>', contentType: 'text/html' }),
        );
        await legacyPage.goto('/__drawing-storage');
        await legacyPage.evaluate(
          ({ storageKey, olderValue }) => window.localStorage.setItem(storageKey, olderValue),
          { storageKey: DRAWINGS_STORAGE_KEY, olderValue: storedByOlderTab },
        );
      }
      await page.reload();
      await expect(page.locator('canvas.chart-canvas').first()).toHaveAttribute(
        'data-candle-count',
        '240',
      );
      await expect(page.locator('canvas.chart-canvas').first()).toHaveAttribute(
        'data-drawings-count',
        String(stored.length),
      );
      expect(await readPersistedDrawingIds(page)).toEqual(stored.map((drawing) => drawing.id));
      await expectSelectableLines(page, stored);
      expect(writes).toBe('0');
      expect(diagnostics).toEqual([]);
    });
  }

  const { symbol: _symbol, ...DRAWING_WITHOUT_SYMBOL } = SEEDED_DRAWING;
  const DRAWING_WITHOUT_TIMES = {
    ...SEEDED_DRAWING,
    anchors: SEEDED_DRAWING.anchors.map(({ logicalIndex, price }) => ({ logicalIndex, price })),
  };
  for (const { missing, stored } of [
    { missing: 'symbol', stored: DRAWING_WITHOUT_SYMBOL },
    { missing: 'anchor times', stored: DRAWING_WITHOUT_TIMES },
  ]) {
    test(`filling in ${missing} does not write over another tab's newer drawing`, async ({
      page,
      context,
    }) => {
      const diagnostics: string[] = [];
      const { writer, write } = await openStorageWriter(context, {
        [DRAWINGS_STORAGE_KEY]: [{ ...stored, color: '#f23645', updatedAt: 123 }],
      });
      await openChart(page, diagnostics);
      // The chart has filled the field in; it keeps it apart from the drawings.
      await expect
        .poll(() =>
          writer.evaluate((key) => localStorage.getItem(key), DRAWING_METADATA_STORAGE_KEY),
        )
        .toContain(SEEDED_DRAWING.id);
      await page.waitForTimeout(400);
      expect(
        await writer.evaluate((key) => JSON.parse(localStorage[key])[0], DRAWINGS_STORAGE_KEY),
      ).toEqual({ ...stored, color: '#f23645', updatedAt: 123 });

      const newer = { ...SEEDED_DRAWING, color: '#2962ff', updatedAt: 321 };
      await write({ [DRAWINGS_STORAGE_KEY]: [newer] });
      await page.evaluate(() => window.dispatchEvent(new Event('pagehide')));
      await page.reload();
      await expect(page.locator('canvas.chart-canvas').first()).toHaveAttribute(
        'data-drawings-count',
        '1',
      );
      expect(
        await writer.evaluate((key) => JSON.parse(localStorage[key]), DRAWINGS_STORAGE_KEY),
      ).toEqual([newer]);
      expect(diagnostics).toEqual([]);
    });
  }

  test('an anchor without a time gets a new one after an older version moves it', async ({
    page,
    context,
  }) => {
    const diagnostics: string[] = [];
    const [start, end] = SEEDED_DRAWING.anchors;
    const withStartAt = (logicalIndex: number, updatedAt: number) => ({
      ...SEEDED_DRAWING,
      anchors: [{ logicalIndex, price: start!.price }, end],
      updatedAt,
    });
    const { writer, write } = await openStorageWriter(context, {
      [DRAWINGS_STORAGE_KEY]: [withStartAt(112, 123)],
    });
    const readMetadata = () =>
      writer.evaluate((key) => localStorage.getItem(key), DRAWING_METADATA_STORAGE_KEY);
    await openChart(page, diagnostics);
    await expect.poll(readMetadata).toContain('"logicalIndex":112');

    await write({ [DRAWINGS_STORAGE_KEY]: [withStartAt(132, 321)] });
    await page.reload();
    await expect.poll(readMetadata).toContain('"logicalIndex":132');
    await createTrendline(page);
    await expect.poll(async () => (await readPersistedDrawingIds(page)).length).toBe(2);
    const saved = await writer.evaluate(
      (key) => JSON.parse(localStorage[key])[0],
      DRAWINGS_STORAGE_KEY,
    );
    expect(saved.updatedAt).toBe(321);
    expect(saved.anchors).toEqual([
      { logicalIndex: 132, price: start!.price, time: FIXTURE_START + 132 * 86_400_000 },
      end,
    ]);
    expect(diagnostics).toEqual([]);
  });

  test('a drawing without a symbol stays with the first symbol it was shown on', async ({
    page,
    context,
  }) => {
    const diagnostics: string[] = [];
    const { writer } = await openStorageWriter(context, {
      [DRAWINGS_STORAGE_KEY]: [DRAWING_WITHOUT_SYMBOL],
    });
    await openChart(page, diagnostics);
    await expect
      .poll(() => writer.evaluate((key) => localStorage.getItem(key), DRAWING_METADATA_STORAGE_KEY))
      .toContain('BTCUSDT');
    await page.goto('/?symbol=ETHUSDT');
    const canvas = page.locator('canvas.chart-canvas').first();
    await expect(page.getByRole('button', { name: 'Symbol search' })).toContainText('ETH');
    await expect(canvas).toHaveAttribute('data-candle-count', '240');
    await expect(canvas).toHaveAttribute('data-drawings-count', '0');
    expect(diagnostics).toEqual([]);
  });

  const { id: _id, createdAt: _createdAt, ...UNDATED_DRAWING } = SEEDED_DRAWING;
  const OTHER_DRAWING = { ...SEEDED_DRAWING, id: 'other' };
  for (const { dated, drawing } of [
    { dated: 'a creation date', drawing: { ...UNDATED_DRAWING, createdAt: 123 } },
    { dated: 'no creation date', drawing: UNDATED_DRAWING },
  ]) {
    test(`a deleted drawing with no id and ${dated} stays deleted when an older tab writes it back elsewhere in the list`, async ({
      page,
      context,
    }) => {
      const diagnostics: string[] = [];
      const { write } = await openStorageWriter(context, { [DRAWINGS_STORAGE_KEY]: [drawing] });
      await openChart(page, diagnostics);
      await deleteSeededDrawing(page);
      await page.close();

      await write({ [DRAWINGS_STORAGE_KEY]: [OTHER_DRAWING, drawing] });
      const reopened = await context.newPage();
      await openChart(reopened, diagnostics);
      await expect(reopened.locator('canvas.chart-canvas').first()).toHaveAttribute(
        'data-candle-count',
        '240',
      );
      await expect(reopened.locator('canvas.chart-canvas').first()).toHaveAttribute(
        'data-drawings-count',
        '1',
      );
      expect(diagnostics).toEqual([]);
    });
  }

  for (const index of [0, 1]) {
    test(`honors an earlier version's deletion marker for a drawing without an id at position ${index}`, async ({
      page,
      context,
    }) => {
      const diagnostics: string[] = [];
      const deleted = { ...UNDATED_DRAWING, createdAt: 123 };
      // The same kind and date, but it has an id: the marker is not about this one.
      const identified = { ...deleted, id: 'identified' };
      const marker = `trend-line-123-${index}`;
      const { writer, write } = await openStorageWriter(context, {
        [DRAWINGS_STORAGE_KEY]: index === 0 ? [deleted, identified] : [identified, deleted],
        [DELETED_DRAWING_IDS_STORAGE_KEY]: [marker],
      });
      await openChart(page, diagnostics);
      const canvas = page.locator('canvas.chart-canvas').first();

      // The marker's position no longer fits, first in an open chart and then after a reload.
      await write({ [DRAWINGS_STORAGE_KEY]: [OTHER_DRAWING, identified, identified, deleted] });
      await expect(canvas).toHaveAttribute('data-drawings-count', '2');
      await page.reload();
      await expect(canvas).toHaveAttribute('data-candle-count', '240');
      await expect(canvas).toHaveAttribute('data-drawings-count', '2');
      expect(
        await writer.evaluate(
          (key) => JSON.parse(localStorage[key]),
          DELETED_DRAWING_IDS_STORAGE_KEY,
        ),
        // Its content too, as stored and with the fields sorted.
      ).toEqual([
        marker,
        expect.stringMatching(/^trend-line-123-/),
        expect.stringMatching(/^trend-line-123-/),
      ]);
      expect(diagnostics).toEqual([]);
    });
  }

  /** Holds a page's candles and gives it its own bars. Returns the release. */
  const holdCandles = async (page: Page, start: number) => {
    let release = () => {};
    const released = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route(
      (url) => url.pathname === '/api/binance',
      async (route) => {
        await released;
        const klines = createMockKlines().map(([time, ...rest]) => [
          Number(time) - FIXTURE_START + start,
          ...rest,
        ]);
        await route.fulfill({ json: klines });
      },
    );
    return release;
  };
  const DAY = 86_400_000;
  const canvasOf = (page: Page) => page.locator('canvas.chart-canvas').first();
  /** The save 250 ms after a change does not run, so `pagehide` is the first one. */
  const holdAutosave = (page: Page) =>
    page.addInitScript(() => {
      const originalSetTimeout = window.setTimeout.bind(window);
      window.setTimeout = ((handler: TimerHandler, delay?: number, ...args: unknown[]) =>
        delay === 250 ? 0 : originalSetTimeout(handler, delay, ...args)) as typeof setTimeout;
    });
  const blockStorageEvents = (page: Page) =>
    page.addInitScript(() =>
      window.addEventListener('storage', (event) => event.stopImmediatePropagation(), true),
    );
  const flush = (page: Page) => page.evaluate(() => window.dispatchEvent(new Event('pagehide')));

  for (const delayed of [false, true]) {
    test(`two charts agree on the symbol and dates of an old drawing, with ${delayed ? 'delayed' : 'live'} storage events`, async ({
      page: btcPage,
      context,
    }) => {
      const diagnostics: string[] = [];
      const { symbol: _none, ...withoutSymbol } = DRAWING_WITHOUT_TIMES;
      const { writer } = await openStorageWriter(context, {
        [DRAWINGS_STORAGE_KEY]: [withoutSymbol],
      });
      const ethPage = await context.newPage();
      if (delayed) await blockStorageEvents(ethPage);
      const releaseBtc = await holdCandles(btcPage, FIXTURE_START);
      const releaseEth = await holdCandles(ethPage, FIXTURE_START - 30 * DAY);
      await openChart(btcPage, diagnostics);
      await openChart(ethPage, diagnostics, 'ETHUSDT');

      releaseBtc();
      await expect
        .poll(() =>
          writer.evaluate((key) => localStorage.getItem(key), DRAWING_METADATA_STORAGE_KEY),
        )
        .toContain('BTCUSDT');
      releaseEth();
      await expect(canvasOf(ethPage)).toHaveAttribute('data-candle-count', '240');
      await expect(canvasOf(ethPage)).toHaveAttribute('data-drawings-count', '0');
      await createTrendline(ethPage);
      await flush(ethPage);
      await expect.poll(async () => (await readPersistedDrawingIds(ethPage)).length).toBe(2);
      const [old, added] = await writer.evaluate(
        (key) => JSON.parse(localStorage[key]),
        DRAWINGS_STORAGE_KEY,
      );
      expect([old.id, old.symbol, added.symbol]).toEqual([
        DELETED_DRAWING_ID,
        'BTCUSDT',
        'ETHUSDT',
      ]);
      expect(old.anchors.map((anchor: { time: number }) => anchor.time)).toEqual(
        SEEDED_DRAWING.anchors.map((anchor) => anchor.time),
      );
      for (const chart of [btcPage, ethPage]) {
        await chart.reload();
        await expect(canvasOf(chart)).toHaveAttribute('data-candle-count', '240');
        await expect(canvasOf(chart)).toHaveAttribute('data-drawings-count', '1');
      }
      expect(diagnostics).toEqual([]);
    });
  }

  test('anchor times are never read from the bars of another symbol', async ({ page, context }) => {
    const diagnostics: string[] = [];
    const { writer } = await openStorageWriter(context, {
      [DRAWINGS_STORAGE_KEY]: [DRAWING_WITHOUT_TIMES],
    });
    const readMetadata = () =>
      writer.evaluate((key) => localStorage.getItem(key), DRAWING_METADATA_STORAGE_KEY);
    const ethPage = await context.newPage();
    (await holdCandles(ethPage, FIXTURE_START - 30 * DAY))();
    await openChart(ethPage, diagnostics, 'ETHUSDT', 0);
    await expect(canvasOf(ethPage)).toHaveAttribute('data-candle-count', '240');
    await ethPage.waitForTimeout(400);
    expect(await readMetadata()).toBeNull();

    await openChart(page, diagnostics);
    await expect.poll(readMetadata).toContain('BTCUSDT');
    await createTrendline(page);
    await expect.poll(async () => (await readPersistedDrawingIds(page)).length).toBe(2);
    expect(
      await writer.evaluate(
        (key) =>
          JSON.parse(localStorage[key])[0].anchors.map((anchor: { time: number }) => anchor.time),
        DRAWINGS_STORAGE_KEY,
      ),
    ).toEqual(SEEDED_DRAWING.anchors.map((anchor) => anchor.time));
    expect(diagnostics).toEqual([]);
  });

  const DATED_DRAWING = { ...UNDATED_DRAWING, createdAt: 123 };
  const POSITION_ID = 'trend-line-123-0';
  for (const delayed of [false, true]) {
    test(`a deletion holds when an older tab gives the drawing its id first, with ${delayed ? 'delayed' : 'live'} storage events`, async ({
      page,
      context,
    }) => {
      const diagnostics: string[] = [];
      const { write } = await openStorageWriter(context, {
        [DRAWINGS_STORAGE_KEY]: [DATED_DRAWING],
      });
      await holdAutosave(page);
      if (delayed) await blockStorageEvents(page);
      await openChart(page, diagnostics);
      await page.getByRole('button', { name: 'Object tree and data window' }).click();
      await page.locator('.wb-tree-row.wb-tree-drawing').first().click();
      await page.getByRole('button', { name: 'Delete drawing', exact: true }).click();
      await expect(canvasOf(page)).toHaveAttribute('data-drawings-count', '0');

      // What the earlier version's own save on opening makes of the same drawing.
      await write({
        [DRAWINGS_STORAGE_KEY]: [
          { ...DATED_DRAWING, id: POSITION_ID, locked: false, visible: true, text: '' },
          { ...DATED_DRAWING, id: 'identified' },
        ],
      });
      await flush(page);
      await expect.poll(() => readPersistedDrawingIds(page)).toEqual(['identified']);
      await expect(canvasOf(page)).toHaveAttribute('data-drawings-count', '1');
      await page.reload();
      await expect(canvasOf(page)).toHaveAttribute('data-candle-count', '240');
      await expect(canvasOf(page)).toHaveAttribute('data-drawings-count', '1');
      expect(diagnostics).toEqual([]);
    });
  }

  for (const delayed of [false, true]) {
    test(`an edited drawing and a new one that an older app put in its place are both kept, with ${delayed ? 'delayed' : 'live'} storage events`, async ({
      page,
      context,
    }) => {
      const diagnostics: string[] = [];
      const { write } = await openStorageWriter(context, {
        [DRAWINGS_STORAGE_KEY]: [DATED_DRAWING],
      });
      await holdAutosave(page);
      if (delayed) await blockStorageEvents(page);
      await openChart(page, diagnostics);
      await page.getByRole('button', { name: 'Object tree and data window' }).click();
      await page.locator('.wb-tree-row.wb-tree-drawing').first().click();
      await page.getByRole('button', { name: 'Lock drawing', exact: true }).click();
      await expect(page.getByRole('button', { name: 'Unlock drawing', exact: true })).toBeVisible();

      const anchors = DATED_DRAWING.anchors.map((anchor) => ({
        ...anchor,
        price: anchor.price + 8,
      }));
      await write({ [DRAWINGS_STORAGE_KEY]: [{ ...DATED_DRAWING, anchors }, DATED_DRAWING] });
      if (!delayed) await expect(canvasOf(page)).toHaveAttribute('data-drawings-count', '2');
      await flush(page);

      const readPrices = () =>
        page.evaluate(
          (key) =>
            JSON.parse(localStorage[key]).map(
              (drawing: { locked: boolean; anchors: Array<{ price: number }> }) => [
                drawing.locked,
                ...drawing.anchors.map((anchor) => anchor.price),
              ],
            ),
          DRAWINGS_STORAGE_KEY,
        );
      const expected = [
        [false, ...anchors.map((anchor) => anchor.price)],
        [true, ...DATED_DRAWING.anchors.map((anchor) => anchor.price)],
      ];
      expect(await readPrices()).toEqual(expected);
      await page.reload();
      await expect(canvasOf(page)).toHaveAttribute('data-drawings-count', '2');
      expect(await readPrices()).toEqual(expected);
      expect(diagnostics).toEqual([]);
    });
  }

  const { anchors: DATED_ANCHORS, ...DATED_FIELDS } = DATED_DRAWING;
  /** The same drawing with its fields in another order. */
  const REORDERED_DRAWING = { anchors: DATED_ANCHORS, ...DATED_FIELDS };
  const moveUp = <Drawing extends { anchors: typeof DATED_ANCHORS }>(
    drawing: Drawing,
    by: number,
  ) => ({
    ...drawing,
    anchors: drawing.anchors.map((anchor) => ({ ...anchor, price: anchor.price + by })),
  });
  const NEW_DRAWING = moveUp(DATED_DRAWING, 8);
  const IDENTIFIED_DRAWING = moveUp(OTHER_DRAWING, 4);
  /** Which drawings are left, by their prices: selects one, edits it and reads what is saved. */
  const expectDrawingsLeft = async (page: Page, drawings: Array<typeof DATED_DRAWING>) => {
    const count = String(drawings.length);
    await expect(canvasOf(page)).toHaveAttribute('data-candle-count', '240');
    await expect(canvasOf(page)).toHaveAttribute('data-drawings-count', count);
    // It stays open across a reload.
    const row = page.locator('.wb-tree-row.wb-tree-drawing').first();
    if (!(await row.isVisible())) {
      await page.getByRole('button', { name: 'Object tree and data window' }).click();
    }
    await row.click();
    await page.getByRole('button', { name: 'Lock drawing', exact: true }).click();
    const readSaved = () =>
      page.evaluate((key) => {
        const saved: Array<{ locked?: boolean; anchors: Array<{ price: number }> }> = JSON.parse(
          localStorage[key],
        );
        return {
          locked: saved.filter((drawing) => drawing.locked).length,
          prices: saved.map((drawing) => drawing.anchors.map((anchor) => anchor.price)),
        };
      }, DRAWINGS_STORAGE_KEY);
    await expect.poll(readSaved).toEqual({
      locked: 1,
      prices: drawings.map((drawing) => drawing.anchors.map((anchor) => anchor.price)),
    });
  };

  for (const { rewrite, stored, left } of [
    {
      rewrite: 'an app writes its fields in another order',
      stored: [IDENTIFIED_DRAWING, REORDERED_DRAWING],
      left: IDENTIFIED_DRAWING,
    },
    {
      rewrite: 'an older app writes it back with its id behind a new one without',
      stored: [NEW_DRAWING, { ...DATED_DRAWING, id: POSITION_ID }],
      left: NEW_DRAWING,
    },
  ]) {
    test(`a deleted drawing stays deleted, and only that one, when ${rewrite}`, async ({
      page,
      context,
    }) => {
      const diagnostics: string[] = [];
      const { write } = await openStorageWriter(context, {
        [DRAWINGS_STORAGE_KEY]: [DATED_DRAWING],
      });
      await openChart(page, diagnostics);
      await deleteSeededDrawing(page);
      await page.close();

      await write({ [DRAWINGS_STORAGE_KEY]: stored });
      const reopened = await context.newPage();
      await openChart(reopened, diagnostics);
      await flush(reopened);
      await reopened.reload();
      await expectDrawingsLeft(reopened, [left]);
      expect(diagnostics).toEqual([]);
    });
  }

  for (const { copies, stored, left } of [
    {
      copies: 'is stored in two field orders',
      stored: [IDENTIFIED_DRAWING, REORDERED_DRAWING, DATED_DRAWING],
      left: [IDENTIFIED_DRAWING],
    },
    {
      // Its marker is only for the order it had, so it shows, but the new one is not lost for it.
      copies: 'comes back only in another field order, with a new one in its place',
      stored: [NEW_DRAWING, REORDERED_DRAWING],
      left: [NEW_DRAWING, REORDERED_DRAWING],
    },
  ]) {
    test(`a deletion saved by the version before holds when the drawing ${copies}`, async ({
      page,
      context,
    }) => {
      const diagnostics: string[] = [];
      const contentId = createDrawingContentId(DATED_DRAWING);
      await openStorageWriter(context, {
        [DRAWINGS_STORAGE_KEY]: stored,
        [DELETED_DRAWING_IDS_STORAGE_KEY]: [POSITION_ID, contentId],
        [DRAWING_METADATA_STORAGE_KEY]: { [POSITION_ID]: { contentIds: [contentId] } },
      });
      await openChart(page, diagnostics, undefined, left.length);
      await flush(page);
      await page.reload();
      await expectDrawingsLeft(page, left);
      expect(diagnostics).toEqual([]);
    });
  }

  const SORTED_DRAWING = Object.fromEntries(
    Object.entries(DATED_DRAWING).sort(([one], [other]) => (one < other ? -1 : 1)),
  ) as typeof DATED_DRAWING;
  for (const { deleted, live, order } of [
    { deleted: SORTED_DRAWING, live: DATED_DRAWING, order: 'sorted' },
    { deleted: REORDERED_DRAWING, live: DATED_DRAWING, order: 'unsorted' },
  ]) {
    test(`of two copies that the version before showed, the one left stays when the other was deleted, ${order} fields`, async ({
      page,
      context,
    }) => {
      const diagnostics: string[] = [];
      const [deletedId, liveId] = [deleted, live].map(createDrawingContentId);
      const { write } = await openStorageWriter(context, {
        // Read on its own first, the deleted copy must not leave a marker that hides the other.
        [DRAWINGS_STORAGE_KEY]: [IDENTIFIED_DRAWING, deleted],
        [DELETED_DRAWING_IDS_STORAGE_KEY]: [POSITION_ID, deletedId],
        [DRAWING_METADATA_STORAGE_KEY]: {
          [POSITION_ID]: { contentIds: [deletedId] },
          'trend-line-123-1': { contentIds: [liveId] },
        },
      });
      await openChart(page, diagnostics, undefined, 1);
      await expect(canvasOf(page)).toHaveAttribute('data-candle-count', '240');
      await flush(page);
      for (const list of [[live], [deleted, live], [live, deleted]]) {
        await write({ [DRAWINGS_STORAGE_KEY]: [IDENTIFIED_DRAWING, ...list] });
        await expect(canvasOf(page)).toHaveAttribute('data-drawings-count', '2');
        await flush(page);
        await page.reload();
        await expect(canvasOf(page)).toHaveAttribute('data-candle-count', '240');
        await expect(canvasOf(page)).toHaveAttribute('data-drawings-count', '2');
      }
      await expectDrawingsLeft(page, [IDENTIFIED_DRAWING, live]);
      expect(await readPersistedDrawingIds(page)).toEqual(['other', 'trend-line-123-1']);
      expect(diagnostics).toEqual([]);
    });
  }

  test('a copy whose id another drawing has taken stays when the other copy was deleted', async ({
    page,
    context,
  }) => {
    const diagnostics: string[] = [];
    const [deletedId, liveId] = [SORTED_DRAWING, DATED_DRAWING].map(createDrawingContentId);
    const owner = { ...NEW_DRAWING, id: 'trend-line-123-1' };
    const { write } = await openStorageWriter(context, {
      [DRAWINGS_STORAGE_KEY]: [SORTED_DRAWING, DATED_DRAWING, owner],
      [DELETED_DRAWING_IDS_STORAGE_KEY]: [POSITION_ID, deletedId],
      [DRAWING_METADATA_STORAGE_KEY]: {
        [POSITION_ID]: { contentIds: [deletedId] },
        [owner.id]: { contentIds: [liveId] },
      },
    });
    await openChart(page, diagnostics, undefined, 2);
    await flush(page);
    await page.reload();
    await expect(canvasOf(page)).toHaveAttribute('data-candle-count', '240');
    await expect(canvasOf(page)).toHaveAttribute('data-drawings-count', '2');

    // Without the owner the copy is still there.
    await write({ [DRAWINGS_STORAGE_KEY]: [DATED_DRAWING] });
    await expect(canvasOf(page)).toHaveAttribute('data-drawings-count', '1');
    await flush(page);
    await page.reload();
    await expectDrawingsLeft(page, [DATED_DRAWING]);
    expect(diagnostics).toEqual([]);
  });

  for (const isReadInParts of [false, true]) {
    test(`a drawing known in two field orders stays one when another drawing takes its id${isReadInParts ? ', the orders read one after the other' : ''}`, async ({
      page,
      context,
    }) => {
      const diagnostics: string[] = [];
      const owner = { ...NEW_DRAWING, id: POSITION_ID };
      const both = { [DRAWINGS_STORAGE_KEY]: [SORTED_DRAWING, DATED_DRAWING, owner] };
      const { writer, write } = await openStorageWriter(context, {
        [DRAWINGS_STORAGE_KEY]: [DATED_DRAWING],
      });
      await openChart(page, diagnostics);
      await expect
        .poll(() => writer.evaluate((key) => localStorage[key], DRAWING_METADATA_STORAGE_KEY))
        .toContain(createDrawingContentId(SORTED_DRAWING));

      const reopen = async (count: string) => {
        await flush(page);
        await page.reload();
        await expect(canvasOf(page)).toHaveAttribute('data-candle-count', '240');
        await expect(canvasOf(page)).toHaveAttribute('data-drawings-count', count);
      };
      if (isReadInParts) {
        await write({ [DRAWINGS_STORAGE_KEY]: [SORTED_DRAWING, owner] });
        await expect(canvasOf(page)).toHaveAttribute('data-drawings-count', '2');
        await reopen('2');
      }
      await write(both);
      await reopen('2');

      // Deleting it deletes both orders of it.
      await page.getByRole('button', { name: 'Object tree and data window' }).click();
      await page.locator('.wb-tree-row.wb-tree-drawing').first().click();
      await page.getByRole('button', { name: 'Delete drawing', exact: true }).click();
      await expect(canvasOf(page)).toHaveAttribute('data-drawings-count', '1');
      await flush(page);
      expect(await readPersistedDrawingIds(page)).toEqual([POSITION_ID]);
      await write(both);
      await reopen('1');
      await expectDrawingsLeft(page, [owner]);
      expect(diagnostics).toEqual([]);
    });
  }

  test('a deletion marker that could not be saved while opening is saved later', async ({
    page,
    context,
  }) => {
    const diagnostics: string[] = [];
    const { writer, write } = await openStorageWriter(context, {
      [DRAWINGS_STORAGE_KEY]: [DATED_DRAWING],
      [DELETED_DRAWING_IDS_STORAGE_KEY]: [POSITION_ID],
    });
    await holdAutosave(page);
    // `next dev` opens the chart twice, so the failure lasts until the test ends it.
    await page.addInitScript((journalKey) => {
      const originalSetItem = Storage.prototype.setItem;
      Storage.prototype.setItem = function (key, value) {
        if (key === journalKey && window.sessionStorage.getItem('e2e.journal-writable') === null) {
          throw new DOMException('Injected journal failure', 'QuotaExceededError');
        }
        originalSetItem.call(this, key, value);
      };
    }, DELETED_DRAWING_IDS_STORAGE_KEY);
    await openChart(page, diagnostics, undefined, 0);
    await expect(canvasOf(page)).toHaveAttribute('data-candle-count', '240');
    await flush(page);
    await page.evaluate(() => sessionStorage.setItem('e2e.journal-writable', 'true'));
    await flush(page);
    await expect
      .poll(() =>
        writer.evaluate(
          (key) => JSON.parse(localStorage[key]).length,
          DELETED_DRAWING_IDS_STORAGE_KEY,
        ),
      )
      .toBe(3);

    await write({ [DRAWINGS_STORAGE_KEY]: [OTHER_DRAWING, DATED_DRAWING] });
    await expect(canvasOf(page)).toHaveAttribute('data-drawings-count', '1');
    await page.reload();
    await expect(canvasOf(page)).toHaveAttribute('data-candle-count', '240');
    await expect(canvasOf(page)).toHaveAttribute('data-drawings-count', '1');
    expect(diagnostics).toEqual([]);
  });

  for (const savedElsewhere of [false, true]) {
    test(`a symbol that could not be saved is ${savedElsewhere ? 'replaced by the one another tab saved' : 'saved with the next save'}`, async ({
      page,
      context,
    }) => {
      const diagnostics: string[] = [];
      const { writer, write } = await openStorageWriter(context, {
        [DRAWINGS_STORAGE_KEY]: [DRAWING_WITHOUT_SYMBOL],
      });
      const readMetadata = () =>
        writer.evaluate((key) => localStorage.getItem(key), DRAWING_METADATA_STORAGE_KEY);
      await holdAutosave(page);
      await blockStorageEvents(page);
      await page.addInitScript((metadataKey) => {
        if (window.sessionStorage.getItem('e2e.metadata-failed') !== null) return;
        const originalSetItem = Storage.prototype.setItem;
        Storage.prototype.setItem = function (key, value) {
          if (
            key === metadataKey &&
            window.sessionStorage.getItem('e2e.metadata-failed') === null
          ) {
            originalSetItem.call(window.sessionStorage, 'e2e.metadata-failed', 'true');
            throw new DOMException('Injected metadata failure', 'QuotaExceededError');
          }
          originalSetItem.call(this, key, value);
        };
      }, DRAWING_METADATA_STORAGE_KEY);
      await openChart(page, diagnostics);
      await expect
        .poll(() => page.evaluate(() => sessionStorage.getItem('e2e.metadata-failed')))
        .toBe('true');
      expect(await readMetadata()).toBeNull();
      const symbol = savedElsewhere ? 'ETHUSDT' : 'BTCUSDT';
      if (savedElsewhere) {
        await write({ [DRAWING_METADATA_STORAGE_KEY]: { [DELETED_DRAWING_ID]: { symbol } } });
      }

      await flush(page);
      await expect.poll(readMetadata).toContain(symbol);
      await expect(canvasOf(page)).toHaveAttribute(
        'data-drawings-count',
        savedElsewhere ? '0' : '1',
      );
      expect(
        await writer.evaluate((key) => JSON.parse(localStorage[key]), DRAWINGS_STORAGE_KEY),
      ).toEqual([DRAWING_WITHOUT_SYMBOL]);
      for (const [opened, count] of [
        ['ETHUSDT', savedElsewhere ? '1' : '0'],
        ['BTCUSDT', savedElsewhere ? '0' : '1'],
      ] as const) {
        await page.goto(`/?symbol=${opened}`);
        await expect(canvasOf(page)).toHaveAttribute('data-candle-count', '240');
        await expect(canvasOf(page)).toHaveAttribute('data-drawings-count', count);
      }
      expect(diagnostics).toEqual([]);
    });
  }

  const LEGACY_LAYOUTS_STORAGE_KEY = 'procharting.chartLayouts';
  for (const trigger of ['startup save', 'pagehide']) {
    test(`importing drawings from old layouts leaves a list another tab has just made alone, ${trigger}`, async ({
      page,
      context,
    }) => {
      const diagnostics: string[] = [];
      const { writer } = await openStorageWriter(context, {
        [LEGACY_LAYOUTS_STORAGE_KEY]: [{ drawings: [SEEDED_DRAWING] }],
      });
      await writer.evaluate((key) => localStorage.removeItem(key), DRAWINGS_STORAGE_KEY);
      if (trigger === 'pagehide') await holdAutosave(page);
      // The other tab saves its list after the chart has found none and while it reads the layouts.
      await page.addInitScript(
        ({ drawingsKey, layoutsKey, list }) => {
          if (window.sessionStorage.getItem('e2e.list-made') !== null) return;
          const originalGetItem = Storage.prototype.getItem;
          let foundNone = false;
          Storage.prototype.getItem = function (key) {
            const value = originalGetItem.call(this, key);
            if (key === drawingsKey && value === null) foundNone = true;
            if (
              key === layoutsKey &&
              foundNone &&
              originalGetItem.call(window.sessionStorage, 'e2e.list-made') === null
            ) {
              window.sessionStorage.setItem('e2e.list-made', 'true');
              window.localStorage.setItem(drawingsKey, list);
            }
            return value;
          };
        },
        {
          drawingsKey: DRAWINGS_STORAGE_KEY,
          layoutsKey: LEGACY_LAYOUTS_STORAGE_KEY,
          list: JSON.stringify([OTHER_DRAWING]),
        },
      );
      await openChart(page, diagnostics);
      expect(await page.evaluate(() => sessionStorage.getItem('e2e.list-made'))).toBe('true');
      if (trigger === 'pagehide') await flush(page);
      else await page.waitForTimeout(500);
      expect(await readPersistedDrawingIds(page)).toEqual([OTHER_DRAWING.id]);
      await page.reload();
      await expect(canvasOf(page)).toHaveAttribute('data-candle-count', '240');
      await expect(canvasOf(page)).toHaveAttribute('data-drawings-count', '1');
      expect(await readPersistedDrawingIds(page)).toEqual([OTHER_DRAWING.id]);
      expect(diagnostics).toEqual([]);
    });
  }

  /** Lets the first uses of a storage key fail, until the test ends it. */
  const failStorage = async (page: Page, method: 'getItem' | 'setItem', failedKey: string) => {
    await page.addInitScript(
      ({ name, key: brokenKey }) => {
        const original = Storage.prototype[name] as (...args: string[]) => string | null;
        Storage.prototype[name] = function (this: Storage, ...args: string[]) {
          if (
            args[0] === brokenKey &&
            !document.documentElement?.hasAttribute('data-e2e-storage-works')
          ) {
            throw new DOMException('Injected storage failure', 'QuotaExceededError');
          }
          return original.apply(this, args);
        } as never;
      },
      { name: method, key: failedKey },
    );
    return () =>
      page.evaluate(() => document.documentElement.setAttribute('data-e2e-storage-works', ''));
  };

  for (const delayed of [false, true]) {
    for (const { peer, list } of [
      { peer: 'an empty list', list: [] },
      { peer: 'a newer copy', list: [{ ...SEEDED_DRAWING, color: '#2962ff', updatedAt: 321 }] },
    ]) {
      test(`after a failed import, ${peer} from another tab counts, with ${delayed ? 'delayed' : 'live'} storage events`, async ({
        page,
        context,
      }) => {
        const diagnostics: string[] = [];
        const { writer, write } = await openStorageWriter(context, {
          [LEGACY_LAYOUTS_STORAGE_KEY]: [
            { drawings: [{ ...SEEDED_DRAWING, color: '#f23645', updatedAt: 123 }] },
          ],
        });
        await writer.evaluate((key) => localStorage.removeItem(key), DRAWINGS_STORAGE_KEY);
        await holdAutosave(page);
        if (delayed) await blockStorageEvents(page);
        const repairStorage = await failStorage(page, 'setItem', DRAWINGS_STORAGE_KEY);
        await openChart(page, diagnostics);
        await expect(canvasOf(page)).toHaveAttribute('data-candle-count', '240');
        await repairStorage();
        // A line the user draws in the meantime is kept.
        await createTrendline(page);
        await expect(canvasOf(page)).toHaveAttribute('data-drawings-count', '2');

        await write({ [DRAWINGS_STORAGE_KEY]: list });
        await flush(page);
        await expect
          .poll(async () => (await readPersistedDrawingIds(page)).length)
          .toBe(list.length + 1);
        const stored = await writer.evaluate(
          (key) => JSON.parse(localStorage[key]),
          DRAWINGS_STORAGE_KEY,
        );
        expect(
          stored
            .filter((drawing: { id: string }) => drawing.id === DELETED_DRAWING_ID)
            .map(({ color, updatedAt }: { color: string; updatedAt: number }) => [
              color,
              updatedAt,
            ]),
        ).toEqual(list.map(({ color, updatedAt }) => [color, updatedAt]));
        await expect(canvasOf(page)).toHaveAttribute(
          'data-drawings-count',
          String(list.length + 1),
        );
        expect(diagnostics).toEqual([]);
      });
    }
  }

  test('a list made after the chart has read the old layouts is not replaced by the import', async ({
    page,
    context,
  }) => {
    const diagnostics: string[] = [];
    const { writer } = await openStorageWriter(context, {
      [LEGACY_LAYOUTS_STORAGE_KEY]: [{ drawings: [SEEDED_DRAWING] }],
    });
    await writer.evaluate((key) => localStorage.removeItem(key), DRAWINGS_STORAGE_KEY);
    await page.addInitScript(
      ({ drawingsKey, layoutsKey, metadataKey, list }) => {
        const originalGetItem = Storage.prototype.getItem;
        if (originalGetItem.call(window.sessionStorage, 'e2e.list-made') !== null) return;
        let hasReadLayouts = false;
        Storage.prototype.getItem = function (key) {
          if (key === drawingsKey && originalGetItem.call(this, key) === null) {
            hasReadLayouts ||= originalGetItem.call(window.sessionStorage, 'layouts') !== null;
          }
          if (key === layoutsKey) window.sessionStorage.setItem('layouts', 'read');
          if (
            key === metadataKey &&
            hasReadLayouts &&
            originalGetItem.call(window.sessionStorage, 'e2e.list-made') === null
          ) {
            window.sessionStorage.setItem('e2e.list-made', 'true');
            window.localStorage.setItem(drawingsKey, list);
          }
          return originalGetItem.call(this, key);
        };
      },
      {
        drawingsKey: DRAWINGS_STORAGE_KEY,
        layoutsKey: LEGACY_LAYOUTS_STORAGE_KEY,
        metadataKey: DRAWING_METADATA_STORAGE_KEY,
        list: JSON.stringify([OTHER_DRAWING]),
      },
    );
    await openChart(page, diagnostics);
    expect(await page.evaluate(() => sessionStorage.getItem('e2e.list-made'))).toBe('true');
    await flush(page);
    expect(await readPersistedDrawingIds(page)).toEqual([OTHER_DRAWING.id]);
    expect(diagnostics).toEqual([]);
  });

  for (const broken of ['malformed', 'unreadable'] as const) {
    test(`${broken} metadata does not keep a new drawing from being saved`, async ({
      page,
      context,
    }) => {
      const diagnostics: string[] = [];
      const metadata = { unrelated: { contentIds: 'old' }, other: { symbol: 'ETHUSDT' } };
      const { writer } = await openStorageWriter(context, {
        [DRAWINGS_STORAGE_KEY]: [DRAWING_WITHOUT_SYMBOL],
        [DRAWING_METADATA_STORAGE_KEY]: metadata,
      });
      const readMetadata = () =>
        writer.evaluate((key) => JSON.parse(localStorage[key]), DRAWING_METADATA_STORAGE_KEY);
      await holdAutosave(page);
      const repairStorage =
        broken === 'unreadable'
          ? await failStorage(page, 'getItem', DRAWING_METADATA_STORAGE_KEY)
          : null;
      await openChart(page, diagnostics);
      await expect(canvasOf(page)).toHaveAttribute('data-candle-count', '240');
      await createTrendline(page);
      await expect(canvasOf(page)).toHaveAttribute('data-drawings-count', '2');
      await flush(page);
      await expect.poll(async () => (await readPersistedDrawingIds(page)).length).toBe(2);
      if (repairStorage) {
        // What could not be read was not written over; the chart's own answer follows later.
        expect(await readMetadata()).toEqual(metadata);
        await repairStorage();
        await flush(page);
      }
      await expect
        .poll(async () => (await readMetadata())[DELETED_DRAWING_ID]?.symbol)
        .toBe('BTCUSDT');
      expect((await readMetadata()).other).toEqual({ symbol: 'ETHUSDT' });
      expect(diagnostics).toEqual([]);
    });
  }

  for (const isDeleted of [true, false]) {
    test(`a drawing without an id in an old layout is ${isDeleted ? 'not imported after an earlier version deleted it' : 'imported'}`, async ({
      page,
      context,
    }) => {
      const diagnostics: string[] = [];
      const { writer } = await openStorageWriter(context, {
        [LEGACY_LAYOUTS_STORAGE_KEY]: [{ drawings: [DATED_DRAWING] }],
        [DELETED_DRAWING_IDS_STORAGE_KEY]: isDeleted ? [POSITION_ID] : [],
      });
      await writer.evaluate((key) => localStorage.removeItem(key), DRAWINGS_STORAGE_KEY);
      const drawingCount = isDeleted ? 0 : 1;
      await openChart(page, diagnostics, undefined, drawingCount);
      await page.waitForTimeout(500);
      await flush(page);
      expect(await readPersistedDrawingIds(page)).toEqual(isDeleted ? [] : [POSITION_ID]);
      await page.reload();
      await expect(canvasOf(page)).toHaveAttribute('data-candle-count', '240');
      await expect(canvasOf(page)).toHaveAttribute('data-drawings-count', String(drawingCount));
      expect(diagnostics).toEqual([]);
    });
  }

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
    await expectEditToRemoveDeletedDrawing(page, newDrawing.id);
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
        await page.reload();
        await expect(page.locator('canvas.chart-canvas').first()).toHaveAttribute(
          'data-drawings-count',
          '1',
        );
        await expectEditToRemoveDeletedDrawing(page, newDrawing.id);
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
