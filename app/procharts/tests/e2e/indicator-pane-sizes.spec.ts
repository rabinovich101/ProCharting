import { expect, test, type Page } from '@playwright/test';

import { signInAsTestUser } from './support/session';

/**
 * Dragging the RSI/MACD pane divider used to be forgotten on every refresh: the stack
 * percentages lived only in React state. They now ride along in the saved layout snapshot
 * and sync to the account, so these specs cover both halves — the refresh, and the
 * "same account, different machine" case where the browser has no local layouts at all.
 */

interface ChartLayoutSnapshot {
  panes?: Array<{
    paneStackPercents?: number[];
  }>;
}

interface ChartLayoutRow {
  client_id: string;
  name: string;
  snapshot: ChartLayoutSnapshot;
  schema_version: number;
  is_autosave: boolean;
  deleted_at: string | null;
}

interface FakeLayoutServer {
  rows: ChartLayoutRow[];
  upserts: ChartLayoutRow[][];
}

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

const installAppMocks = async (page: Page, server: FakeLayoutServer) => {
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

  // Keep the sync hermetic: without this the browser client's `/rest/v1/*` calls would
  // fall through the app's Supabase proxy rewrite to a real local stack.
  await page.route(
    (url) => url.pathname === '/rest/v1/chart_layouts',
    async (route) => {
      const request = route.request();

      if (request.method() === 'GET') {
        await route.fulfill({ body: JSON.stringify(server.rows), contentType: 'application/json', status: 200 });
        return;
      }

      if (request.method() === 'POST') {
        const body = JSON.parse(request.postData() ?? '[]') as ChartLayoutRow[];
        server.upserts.push(body);
        for (const row of body) {
          server.rows = [...server.rows.filter((existing) => existing.client_id !== row.client_id), row];
        }
        await route.fulfill({ body: '[]', contentType: 'application/json', status: 200 });
        return;
      }

      // PATCH clears the previous active marker.
      await route.fulfill({ body: '', status: 204 });
    },
  );

  await page.route(
    (url) => url.pathname === '/api/binance',
    async (route) => {
      await route.fulfill({ body: JSON.stringify(createMockKlines()), contentType: 'application/json', status: 200 });
    },
  );

  await page.route(
    (url) => url.pathname === '/api/binance/tickers',
    async (route) => {
      await route.fulfill({
        body: JSON.stringify({ tickers: [{ symbol: 'BTCUSDT', base: 'BTC', quote: 'USDT' }] }),
        contentType: 'application/json',
        status: 200,
      });
    },
  );

  await page.route('https://www.googletagmanager.com/gtag/js**', async (route) => {
    await route.fulfill({ body: '', contentType: 'application/javascript', status: 200 });
  });
};

const priceAndOscillatorRows = (page: Page) => page.locator('.chart-pane-row');

const waitForOscillatorPanes = async (page: Page) => {
  await expect(page.locator('.chart-indicator-pane-row')).toHaveCount(2);
  await expect(page.locator('.chart-pane-resize-handle')).toHaveCount(2);
};

const readStackTemplate = (page: Page) =>
  page.evaluate(() => document.querySelector<HTMLElement>('.chart-pane-stack')?.style.gridTemplateRows ?? '');

/**
 * Adds RSI and MACD to the layout the app seeds on first run, so the chart comes back with
 * two oscillator panes. Written straight into the saved layout because the indicator picker
 * is a separate surface with its own coverage.
 */
const addOscillatorIndicators = async (page: Page) => {
  await page.evaluate(() => {
    const layouts = JSON.parse(window.localStorage.getItem('procharting.chartLayouts') ?? '[]');
    const layout = layouts[0];
    layout.indicators = [
      ...layout.indicators.filter(
        (indicator: { definitionId: string }) => indicator.definitionId !== 'rsi' && indicator.definitionId !== 'macd',
      ),
      { id: 'rsi-seed', definitionId: 'rsi', visible: true, settings: { period: 14, source: 'close', color: '#7e57c2' } },
      {
        id: 'macd-seed',
        definitionId: 'macd',
        visible: true,
        settings: { fastPeriod: 12, slowPeriod: 26, signalPeriod: 9, source: 'close', color: '#2962ff' },
      },
    ];
    layout.updatedAt = Date.now();
    window.localStorage.setItem('procharting.chartLayouts', JSON.stringify(layouts));
  });
  await page.reload();
  await waitForOscillatorPanes(page);
};

/** Drags the first divider down, which grows the price pane and shrinks the RSI pane. */
const shrinkRsiPane = async (page: Page, distance = 60) => {
  const handle = page.locator('.chart-pane-resize-handle').first();
  const box = await handle.boundingBox();
  expect(box).not.toBeNull();

  const x = box!.x + box!.width / 2;
  const y = box!.y + box!.height / 2;

  await page.mouse.move(x, y);
  await page.mouse.down();
  // Several steps so the window `pointermove` listener actually runs.
  for (let step = 1; step <= 6; step += 1) {
    await page.mouse.move(x, y + (distance * step) / 6);
  }
  await page.mouse.up();
};

const openApp = async (page: Page, server: FakeLayoutServer) => {
  await installAppMocks(page, server);
  await signInAsTestUser(page);
  await page.goto('/');
  // Generous: the first spec of a run pays for Next dev cold-compiling the chart page.
  await expect(page.getByRole('button', { name: 'Trade', exact: true })).toBeVisible({ timeout: 60_000 });
};

test.describe('indicator pane sizes', () => {
  test('a resized RSI pane survives a refresh', async ({ page }) => {
    const server: FakeLayoutServer = { rows: [], upserts: [] };
    await openApp(page, server);
    await addOscillatorIndicators(page);

    const defaultTemplate = await readStackTemplate(page);
    const rsiHeightBefore = (await priceAndOscillatorRows(page).nth(1).boundingBox())?.height ?? 0;

    await shrinkRsiPane(page);

    const resizedTemplate = await readStackTemplate(page);
    expect(resizedTemplate).not.toBe(defaultTemplate);

    const rsiHeightAfter = (await priceAndOscillatorRows(page).nth(1).boundingBox())?.height ?? 0;
    expect(rsiHeightAfter).toBeLessThan(rsiHeightBefore);

    // The sizes are written into the saved layout, not a side channel.
    const savedPercents = await page.evaluate(
      () => JSON.parse(window.localStorage.getItem('procharting.chartLayouts') ?? '[]')[0]?.panes?.[0]?.paneStackPercents,
    );
    expect(savedPercents).toHaveLength(3);

    await page.reload();
    await waitForOscillatorPanes(page);

    expect(await readStackTemplate(page)).toBe(resizedTemplate);
    const rsiHeightAfterReload = (await priceAndOscillatorRows(page).nth(1).boundingBox())?.height ?? 0;
    expect(Math.round(rsiHeightAfterReload)).toBe(Math.round(rsiHeightAfter));
  });

  test('the resized pane follows the account onto a machine with no local layouts', async ({ page }) => {
    const server: FakeLayoutServer = { rows: [], upserts: [] };
    await openApp(page, server);
    await addOscillatorIndicators(page);
    await shrinkRsiPane(page);

    const resizedTemplate = await readStackTemplate(page);

    // Wait for the debounced push to reach the account with the new percentages.
    await expect
      .poll(
        () =>
          server.rows.find((row) => row.client_id === 'layout-default')?.snapshot?.panes?.[0]?.paneStackPercents
            ?.length ?? 0,
        { timeout: 10_000 },
      )
      .toBe(3);

    const pushed = server.rows.find((row) => row.client_id === 'layout-default');
    expect(pushed?.is_autosave).toBe(true);
    expect(pushed?.deleted_at).toBeNull();

    // A different machine: same session, empty chart storage.
    await page.evaluate(() => {
      Object.keys(window.localStorage)
        .filter((key) => key.startsWith('procharting.'))
        .forEach((key) => window.localStorage.removeItem(key));
    });
    await page.reload();
    await waitForOscillatorPanes(page);

    expect(await readStackTemplate(page)).toBe(resizedTemplate);
  });

  test('a first-run seed never overwrites the layouts already on the account', async ({ page }) => {
    // The seeded default carries `updatedAt = now`, so without the first-run guard
    // last-write-wins would rank it above the account copy and clobber it.
    const accountLayout = {
      id: 'layout-default',
      name: 'Default',
      createdAt: 1_000,
      updatedAt: 2_000,
      selectedLayoutId: 'single',
      activePaneIndex: 0,
      chartStyle: 'candles',
      theme: 'light',
      layoutSync: {},
      chartSettings: {},
      indicators: [
        { id: 'rsi-account', definitionId: 'rsi', visible: true, settings: { period: 14, source: 'close' } },
      ],
      panes: [{ symbol: 'BTCUSDT', timeframe: '1d', manualPriceRange: null, paneStackPercents: [72, 28] }],
    };
    const server: FakeLayoutServer = {
      rows: [
        {
          client_id: 'layout-default',
          name: 'Default',
          snapshot: accountLayout,
          schema_version: 2,
          is_autosave: true,
          deleted_at: null,
        },
      ],
      upserts: [],
    };

    await openApp(page, server);
    await expect(page.locator('.chart-indicator-pane-row')).toHaveCount(1);

    // The account's 72/28 split is adopted rather than the seeded default's.
    const template = await readStackTemplate(page);
    expect(template).toContain('72.000fr');
    expect(template).toContain('28.000fr');

    // And the seed is not pushed back over it.
    const stored = await page.evaluate(
      () => JSON.parse(window.localStorage.getItem('procharting.chartLayouts') ?? '[]')[0]?.panes?.[0]?.paneStackPercents,
    );
    expect(stored).toEqual([72, 28]);
  });
});
