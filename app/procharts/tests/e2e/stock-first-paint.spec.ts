import { expect, test, type Page } from '@playwright/test';

import { signInAsTestUser } from './support/session';

// Inside a US regular session: today's daily bar (13:30Z) is still forming, so a copy of
// the series that keeps only closed bars ends on yesterday.
const SESSION_NOW = '2026-09-29T17:00:00Z';
const TODAY_OPEN = Date.UTC(2026, 8, 29, 13, 30);
const DAY_MS = 86_400_000;

const STOCKS = {
  ZUMZ: { name: 'Zumiez Inc.', yesterdayClose: 14.14, todayClose: 13.74 },
  WEYS: { name: 'Weyco Group, Inc.', yesterdayClose: 47.14, todayClose: 47.63 },
} as const;
type StockSymbol = keyof typeof STOCKS;

const createDailyCandles = (symbol: StockSymbol) => {
  const { yesterdayClose, todayClose } = STOCKS[symbol];
  return Array.from({ length: 180 }, (_, index) => {
    const close =
      index === 179 ? todayClose : index === 178 ? yesterdayClose : yesterdayClose + (index % 7);
    return [TODAY_OPEN - (179 - index) * DAY_MS, close, close + 1, close - 1, close, 100_000];
  });
};

interface PaintSample {
  label: string;
  /** The legend's close, or `none` while the pane has no candle to show. */
  close: string;
}

/** The account layout a desktop saved after this device last saved one. */
const createRemoteLayoutRow = (symbol: StockSymbol) => {
  const updatedAt = Date.parse(SESSION_NOW);
  return {
    client_id: 'desktop-layout',
    name: 'Desktop',
    schema_version: 3,
    is_autosave: true,
    deleted_at: null,
    snapshot: {
      id: 'desktop-layout',
      name: 'Desktop',
      createdAt: updatedAt - 60_000,
      updatedAt,
      selectedLayoutId: '1-single',
      activePaneIndex: 0,
      chartStyle: 'candles',
      theme: 'light',
      layoutSync: {},
      chartSettings: {},
      indicators: [],
      panes: [{ symbol: `STOCK:${symbol}`, timeframe: '1d' }],
    },
  };
};

const installMarketMocks = async (
  page: Page,
  held: { symbol: StockSymbol | null },
  remoteLayout: { symbol: StockSymbol; delayMs: number; holdReload: StockSymbol } | null = null,
) => {
  const releases: Array<() => void> = [];
  const traffic = { remoteLayoutsServed: 0, readsBeforeRestore: 0, openingReads: [] as string[] };
  await page.clock.install({ time: new Date(SESSION_NOW) });
  await page.addInitScript(() => {
    class MockWebSocket extends EventTarget {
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
        super();
        window.setTimeout(() => {
          this.readyState = MockWebSocket.OPEN;
          this.onopen?.(new Event('open'));
        }, 0);
      }

      send() {}
      close() {
        this.readyState = MockWebSocket.CLOSED;
        this.onclose?.(new Event('close'));
      }
    }

    class MockEventSource extends EventTarget {
      static readonly CONNECTING = 0;
      static readonly OPEN = 1;
      static readonly CLOSED = 2;

      readyState = MockEventSource.CONNECTING;
      onerror: ((event: Event) => void) | null = null;
      onmessage: ((event: MessageEvent) => void) | null = null;
      onopen: ((event: Event) => void) | null = null;

      constructor(readonly url: string) {
        super();
        window.setTimeout(() => {
          this.readyState = MockEventSource.OPEN;
          const event = new Event('open');
          this.onopen?.(event);
          this.dispatchEvent(event);
        }, 0);
      }

      close() {
        this.readyState = MockEventSource.CLOSED;
      }
    }

    Object.assign(window, { EventSource: MockEventSource, WebSocket: MockWebSocket });

    // Every close the pane's legend shows, frame by frame. A retrying assertion only ever
    // sees the final value; the defect was a price that stood for a few hundred
    // milliseconds. The legend renders from the pane's newest candle and only while it has
    // one, so unlike the canvas dataset it never carries the previous symbol's value.
    const samples: PaintSample[] = [];
    let previous = '';
    const sample = () => {
      const legend = document.querySelector('[aria-label*="OHLC legend pane 1"]');
      const label = legend?.getAttribute('aria-label') ?? '';
      const close = legend?.textContent?.match(/C(\d+(?:\.\d+)?)/)?.[1] ?? 'none';
      if (`${label}|${close}` !== previous) {
        previous = `${label}|${close}`;
        samples.push({ label, close });
      }
      window.requestAnimationFrame(sample);
    };
    window.requestAnimationFrame(sample);
    Object.assign(window, { stockFirstPaintSamples: samples });
  });
  await page.route('**/rest/v1/chart_layouts**', async (route) => {
    if (!remoteLayout || route.request().method() !== 'GET') return route.fulfill({ json: [] });
    // Answer after the chart has painted, as the account fetch does on a real phone.
    await new Promise((resolve) => setTimeout(resolve, remoteLayout.delayMs));
    // Hold the reload the restore starts, so the test inspects the pane while it waits
    // instead of hoping a sampled frame lands inside a short blank.
    held.symbol = remoteLayout.holdReload;
    traffic.readsBeforeRestore = traffic.openingReads.length;
    traffic.remoteLayoutsServed += 1;
    return route.fulfill({ json: [createRemoteLayoutRow(remoteLayout.symbol)] });
  });
  await page.route('**/api/**', async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === '/api/stocks') {
      const symbol = url.searchParams.get('symbol') as StockSymbol;
      if (url.searchParams.has('endTime') || !(symbol in STOCKS)) {
        return route.fulfill({ json: [], headers: { 'x-candle-confirmed': 'true' } });
      }
      if (!url.searchParams.has('confirm')) traffic.openingReads.push(symbol);
      if (held.symbol === symbol) {
        await new Promise<void>((resolve) => releases.push(resolve));
      }
      return route.fulfill({
        json: createDailyCandles(symbol),
        headers: { 'x-candle-confirmed': 'true' },
      });
    }
    if (url.pathname === '/api/stocks/snapshots') return route.fulfill({ json: { tickers: [] } });
    if (url.pathname.endsWith('/search')) {
      const query = (url.searchParams.get('q') ?? '').toUpperCase();
      return route.fulfill({
        json: {
          results: (Object.keys(STOCKS) as StockSymbol[])
            .filter((symbol) => symbol.startsWith(query))
            .map((symbol) => ({ symbol, name: STOCKS[symbol].name, exchange: 'NASDAQ' })),
        },
      });
    }
    if (url.pathname === '/api/indicators') return route.fulfill({ json: { indicators: [] } });
    return route.fulfill({ json: { tickers: [] } });
  });
  for (const origin of [
    'https://www.googletagmanager.com/**',
    'https://static.cloudflareinsights.com/**',
  ]) {
    await page.route(origin, (route) =>
      route.fulfill({ body: '', contentType: 'application/javascript' }),
    );
  }
  await page.route('https://s3-symbol-logo.tradingview.com/**', (route) =>
    route.fulfill({
      body: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><circle cx="12" cy="12" r="12"/></svg>',
      contentType: 'image/svg+xml',
    }),
  );
  return {
    traffic,
    release: () => {
      held.symbol = null;
      for (const release of releases.splice(0)) release();
    },
  };
};

const expectCurrentPrice = async (page: Page, symbol: StockSymbol) => {
  const canvas = page.locator('canvas.chart-canvas');
  await expect(canvas).toHaveAttribute('aria-label', `${symbol} 1d chart pane 1`);
  await expect(canvas).toHaveAttribute(
    'data-price-scale-current-value',
    String(STOCKS[symbol].todayClose),
  );
};

const selectSymbol = async (page: Page, symbol: StockSymbol) => {
  await page.getByRole('button', { name: 'Symbol search' }).click();
  await page.getByLabel('Search symbols').fill(symbol);
  await page.getByRole('option').filter({ hasText: STOCKS[symbol].name }).click();
};

const expectLoadingWithoutPrice = async (page: Page, symbol: StockSymbol) => {
  const canvas = page.locator('canvas.chart-canvas');
  await expect(canvas).toHaveAttribute('aria-label', `${symbol} 1d chart pane 1`);
  await expect(page.getByText('Loading market data')).toBeVisible();
  await expect(canvas).toHaveAttribute('data-candle-count', '0');
};

test('a stock never paints a previous close before its current price', async ({ page }) => {
  const pageErrors: string[] = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));
  const held: { symbol: StockSymbol | null } = { symbol: null };

  await signInAsTestUser(page);
  const market = await installMarketMocks(page, held);
  await page.goto('/?symbol=STOCK:ZUMZ');
  await expectCurrentPrice(page, 'ZUMZ');

  await selectSymbol(page, 'WEYS');
  await expectCurrentPrice(page, 'WEYS');

  // Back to a series read moments ago. The pane used to repaint its cached copy -- closed
  // bars only, so yesterday's close -- while this response was still on the wire.
  held.symbol = 'ZUMZ';
  await selectSymbol(page, 'ZUMZ');
  await expectLoadingWithoutPrice(page, 'ZUMZ');
  market.release();
  await expectCurrentPrice(page, 'ZUMZ');

  const readSamples = () =>
    page.evaluate(
      () => (window as unknown as { stockFirstPaintSamples: PaintSample[] }).stockFirstPaintSamples,
    );
  const samples = await readSamples();

  // A reload (the phone case: a browser that opened this chart before) used to paint the
  // same copy from IndexedDB ahead of the network.
  held.symbol = 'ZUMZ';
  await page.reload({ waitUntil: 'domcontentloaded' });
  await expectLoadingWithoutPrice(page, 'ZUMZ');
  market.release();
  await expectCurrentPrice(page, 'ZUMZ');
  samples.push(...(await readSamples()));

  for (const symbol of Object.keys(STOCKS) as StockSymbol[]) {
    const painted = samples
      .filter(({ label, close }) => label.startsWith(`${symbol} `) && close !== 'none')
      .map(({ close }) => Number(close));
    expect(painted.length, `${symbol} was painted`).toBeGreaterThan(0);
    expect(painted, `${symbol} only ever showed its current price`).toEqual(
      painted.map(() => STOCKS[symbol].todayClose),
    );
  }
  expect(pageErrors).toEqual([]);
});

for (const layoutSymbol of ['ZUMZ', 'WEYS'] as const) {
  test(`a newer layout naming ${layoutSymbol} restores over a deep-linked ZUMZ without blanking`, async ({
    page,
  }) => {
    const pageErrors: string[] = [];
    page.on('pageerror', (error) => pageErrors.push(error.message));

    await signInAsTestUser(page);
    const market = await installMarketMocks(
      page,
      { symbol: null },
      { symbol: layoutSymbol, delayMs: 2_500, holdReload: 'ZUMZ' },
    );
    await page.goto('/?symbol=STOCK:ZUMZ');
    await expectCurrentPrice(page, 'ZUMZ');
    // A layout autosaved later on another device arrives after the chart has painted. The
    // deep link keeps pane 0 on ZUMZ either way, so the restore reloads the series already
    // on screen. It used to rebuild the pane empty first: the plot blanked (and, with the
    // retired cache, repainted yesterday's close) after the current price had shown.
    await expect.poll(() => market.traffic.remoteLayoutsServed).toBe(1);
    await expect
      .poll(() => market.traffic.openingReads.length)
      .toBeGreaterThan(market.traffic.readsBeforeRestore);
    const canvas = page.locator('canvas.chart-canvas');
    await expect(canvas).toHaveAttribute('aria-label', 'ZUMZ 1d chart pane 1');
    await expect(page.getByLabel('ZUMZ 1D OHLC legend pane 1')).toContainText(
      String(STOCKS.ZUMZ.todayClose),
    );
    await expect(canvas).toHaveAttribute('data-candle-count', '180');
    await expect(page.getByText('Loading market data')).toBeHidden();
    market.release();
    await expectCurrentPrice(page, 'ZUMZ');

    const samples = await page.evaluate(
      () => (window as unknown as { stockFirstPaintSamples: PaintSample[] }).stockFirstPaintSamples,
    );
    const shownAfterFirstPaint = samples.slice(samples.findIndex(({ close }) => close !== 'none'));
    expect(shownAfterFirstPaint).toEqual([
      { label: 'ZUMZ 1D OHLC legend pane 1', close: String(STOCKS.ZUMZ.todayClose) },
    ]);
    expect(pageErrors).toEqual([]);
  });
}
