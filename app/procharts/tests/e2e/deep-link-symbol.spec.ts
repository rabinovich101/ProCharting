import { expect, test, type Page, type Route } from '@playwright/test';

import { signInAsTestUser } from './support/session';

/**
 * The `?symbol=` deep link against a saved layout that holds a different symbol.
 *
 * The regression this covers: the account-layout sync restores seconds after mount, long
 * after the URL was applied, and used to overwrite pane 0 with the layout's own symbol —
 * leaving the address bar advertising a symbol the chart was not showing.
 */

const LAYOUT_SYMBOL = 'ETHUSDT';
const ACCOUNT_LAYOUT_ID = 'layout-account-eth';

const createMockCandles = () => {
  const start = Date.UTC(2026, 0, 1);

  return Array.from({ length: 180 }, (_unused, index) => {
    const open = 2_400 + index * 3;
    const close = open + (index % 2 === 0 ? 12 : -8);

    return [start + index * 86_400_000, open, Math.max(open, close) + 9, Math.min(open, close) - 7, close, 5_000 + index];
  });
};

/** A layout row exactly as the sync select reads it back, holding a symbol of its own. */
const createAccountLayoutRow = () => ({
  client_id: ACCOUNT_LAYOUT_ID,
  name: 'Account layout',
  schema_version: 2,
  is_autosave: true,
  deleted_at: null,
  snapshot: {
    id: ACCOUNT_LAYOUT_ID,
    name: 'Account layout',
    createdAt: Date.UTC(2026, 0, 1),
    updatedAt: Date.now(),
    selectedLayoutId: '1-single',
    activePaneIndex: 0,
    chartStyle: 'candles',
    theme: 'light',
    layoutSync: {},
    chartSettings: {},
    indicators: [],
    panes: [{ symbol: LAYOUT_SYMBOL, timeframe: '1d' }],
  },
});

const fulfilJson = (route: Route, body: unknown) =>
  route.fulfill({ body: JSON.stringify(body), contentType: 'application/json', status: 200 });

const installMocks = async (page: Page, stockCandles: unknown[] = []) => {
  // The chart opens a live feed per venue; neither belongs in a deep-link test.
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

      constructor(readonly url: string) {
        window.setTimeout(() => this.onopen?.(new Event('open')), 0);
      }

      addEventListener() {}
      close() {
        this.readyState = MockWebSocket.CLOSED;
      }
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

  await page.route('https://www.googletagmanager.com/gtag/js**', (route) =>
    route.fulfill({ body: '', contentType: 'application/javascript', status: 200 }),
  );

  // Registered before the `chart_layouts` handler below, which therefore wins for that
  // table: Playwright matches routes in reverse registration order.
  await page.route((url) => url.pathname.startsWith('/rest/v1/'), (route) => fulfilJson(route, []));
  await page.route(
    (url) => url.pathname.startsWith('/rest/v1/chart_layouts'),
    (route) =>
      fulfilJson(route, route.request().method() === 'GET' ? [createAccountLayoutRow()] : []),
  );

  await page.route((url) => url.pathname === '/api/binance', (route) => fulfilJson(route, createMockCandles()));
  await page.route((url) => url.pathname === '/api/stocks', (route) => fulfilJson(route, stockCandles));
  await page.route((url) => url.pathname.endsWith('/tickers'), (route) =>
    fulfilJson(route, {
      tickers: [
        { symbol: 'BTCUSDT', base: 'BTC', quote: 'USDT' },
        { symbol: 'ETHUSDT', base: 'ETH', quote: 'USDT' },
      ],
    }),
  );
  await page.route((url) => url.pathname === '/api/binance/ticker24', (route) => fulfilJson(route, { tickers: [] }));
  await page.route((url) => url.pathname === '/api/crypto/quotes', (route) => fulfilJson(route, { tickers: [] }));
  await page.route((url) => url.pathname === '/api/stocks/snapshots', (route) => fulfilJson(route, { tickers: [] }));
  await page.route((url) => url.pathname === '/api/finnhub/profile', (route) =>
    fulfilJson(route, { profile: { currency: 'USD', exchange: 'NASDAQ', logo: '', name: 'AMTC' } }),
  );
  await page.route((url) => url.pathname === '/api/asset-details', (route) =>
    fulfilJson(route, { details: { assetType: 'stock', base: 'AMTC', currency: 'USD', fields: {}, symbol: 'AMTC', updatedAt: Date.now() } }),
  );

  const fulfilSearch = (route: Route) => {
    const query = new URL(route.request().url()).searchParams.get('q')?.toLowerCase();
    return fulfilJson(route, {
      results:
        query === 'amtc'
          ? [{ symbol: 'AMTC', name: 'AmeriTrust Corp', exchange: 'NASDAQ' }]
          : [],
    });
  };

  await page.route((url) => url.pathname === '/api/stocks/search', fulfilSearch);
  await page.route((url) => url.pathname === '/api/symbols/search', fulfilSearch);
};

const symbolButton = (page: Page) => page.getByRole('button', { name: 'Symbol search' });

test('a deep-linked symbol outranks the account layout, and the URL keeps saying so', async ({
  page,
}) => {
  await signInAsTestUser(page);
  // AMTC is the reported case: a real ticker the provider answers with zero candles.
  await installMocks(page, []);

  await page.goto('/?symbol=STOCK:AMTC');

  await expect(symbolButton(page)).toContainText('AMTC');
  // The account layout restores a second or so in; the deep link has to survive it.
  await expect(page.locator('.state-panel strong')).toHaveText('No candles returned');
  await page.waitForTimeout(1_500);
  await expect(symbolButton(page)).toContainText('AMTC');
  await expect(symbolButton(page)).not.toContainText('ETH');
  expect(new URL(page.url()).searchParams.get('symbol')).toBe('STOCK:AMTC');
});

test('a cold stock pane paints partial candles before same-depth confirmation', async ({ page }) => {
  await signInAsTestUser(page);
  await installMocks(page);
  const candles = createMockCandles();
  const stockRequests: URL[] = [];
  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];
  let releaseConfirmation!: () => void;
  const confirmationGate = new Promise<void>((resolve) => {
    releaseConfirmation = resolve;
  });
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(message.text());
  });
  page.on('pageerror', (error) => pageErrors.push(error.message));
  await page.route(
    (url) => url.pathname === '/api/stocks',
    async (route) => {
      const url = new URL(route.request().url());
      stockRequests.push(url);
      if (url.searchParams.has('endTime')) {
        await route.fulfill({ body: '[]', contentType: 'application/json', status: 200 });
        return;
      }
      if (url.searchParams.get('confirm') === 'true') await confirmationGate;
      const confirmed = url.searchParams.get('confirm') === 'true';
      await route.fulfill({
        body: JSON.stringify(confirmed ? candles : candles.slice(-40)),
        contentType: 'application/json',
        headers: { 'x-candle-confirmed': String(confirmed) },
        status: 200,
      });
    },
  );

  await page.goto('/?symbol=STOCK:AMTC');
  await expect(page.locator('[aria-label*="OHLC legend pane 1"]')).toBeVisible();
  await expect(page.locator('.chart-overlay')).toBeHidden();
  const openingRequest = stockRequests.find(
    (url) => !url.searchParams.has('endTime') && url.searchParams.get('confirm') !== 'true',
  );
  expect(openingRequest?.searchParams.get('partial')).toBe('true');

  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await expect
    .poll(() => stockRequests.some((url) => url.searchParams.get('confirm') === 'true'))
    .toBe(true);
  const confirmationRequest = stockRequests.find(
    (url) => url.searchParams.get('confirm') === 'true',
  );
  expect(confirmationRequest?.searchParams.has('partial')).toBe(false);
  expect(confirmationRequest?.searchParams.get('limit')).toBe(
    openingRequest?.searchParams.get('limit'),
  );
  expect(confirmationRequest?.searchParams.get('limit')).not.toBe('1000');

  releaseConfirmation();
  await expect(page.getByRole('status', { name: 'Feed live' })).toBeVisible();
  expect(
    consoleErrors.filter((message) => !message.startsWith('Failed to load resource:')),
  ).toEqual([]);
  expect(pageErrors).toEqual([]);
});

test('a successful stock repair clears an earlier HTML gateway error overlay', async ({ page }) => {
  await signInAsTestUser(page);
  await installMocks(page);
  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(message.text());
  });
  page.on('pageerror', (error) => pageErrors.push(error.message));
  await page.route(
    (url) => url.pathname === '/api/stocks',
    (route) => {
      const url = new URL(route.request().url());
      if (url.searchParams.get('confirm') !== 'true') {
        return route.fulfill({
          body: '<!DOCTYPE html><html><body>Bad gateway</body></html>',
          contentType: 'text/html',
          status: 502,
        });
      }
      return route.fulfill({
        body: JSON.stringify(createMockCandles()),
        contentType: 'application/json',
        headers: { 'x-candle-confirmed': 'true' },
        status: 200,
      });
    },
  );

  await page.goto('/?symbol=STOCK:AMTC');
  await expect(page.locator('.state-panel strong')).toHaveText('Market data unavailable');
  await expect(page.locator('.state-panel')).toContainText('Market data request failed with 502.');

  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await expect(page.getByRole('status', { name: 'Feed live' })).toBeVisible();
  await expect(page.locator('.chart-overlay')).toBeHidden();
  await expect(page.locator('[aria-label*="OHLC legend pane 1"]')).toBeVisible();
  expect(consoleErrors.some((message) => message.includes('502'))).toBe(true);
  expect(
    consoleErrors.filter((message) => !message.startsWith('Failed to load resource:')),
  ).toEqual([]);
  expect(pageErrors).toEqual([]);
});

test('the URL follows the symbol the user picks', async ({ page }) => {
  await signInAsTestUser(page);
  await installMocks(page, []);

  await page.goto('/?symbol=STOCK:AMTC');
  await expect(symbolButton(page)).toContainText('AMTC');

  await symbolButton(page).click();
  await page.getByRole('textbox', { name: 'Search symbols' }).fill('BTCUSDT');
  await page.getByRole('option').first().click();

  await expect(symbolButton(page)).toContainText('BTC');
  await expect
    .poll(() => new URL(page.url()).searchParams.get('symbol'))
    .toBe('BTCUSDT');
});

test('a CJK perpetual deep link charts, and the URL keeps it', async ({ page }) => {
  await signInAsTestUser(page);
  await installMocks(page, []);
  const futuresRequests: URL[] = [];
  await page.route(
    (url) => url.pathname === '/api/binance/futures',
    (route) => {
      futuresRequests.push(new URL(route.request().url()));
      return fulfilJson(route, createMockCandles());
    },
  );

  // Binance lists 牛来USDT as a USD-M perpetual; the pattern used to drop it as non-ASCII.
  await page.goto(`/?symbol=${encodeURIComponent('BINANCE_FUTURES:牛来USDT')}`);

  await expect(symbolButton(page)).toContainText('牛来');
  await expect(page.locator('[aria-label*="OHLC legend pane 1"]')).toBeVisible();
  await page.waitForTimeout(1_500);
  await expect(symbolButton(page)).toContainText('牛来');
  expect(futuresRequests[0]?.searchParams.get('symbol')).toBe('牛来USDT');
  expect(new URL(page.url()).searchParams.get('symbol')).toBe('BINANCE_FUTURES:牛来USDT');
});

test('the browser title follows live daily quotes while the watchlist is closed', async ({
  page,
}) => {
  await signInAsTestUser(page);
  await installMocks(page, []);
  await page.addInitScript(() => {
    window.localStorage.setItem(
      'procharting:workspace-ui:v1',
      JSON.stringify({ widgetbarPage: null }),
    );
  });
  await page.route(
    (url) => url.pathname === '/api/crypto/quotes',
    (route) => {
      const ticker = new URL(route.request().url()).searchParams.get('symbols');
      const change = ticker === 'ETHUSDT' ? -29 : 29;
      return fulfilJson(route, {
        tickers: [
          {
            symbol: ticker,
            lastPrice: 2_929,
            priceChange: change,
            priceChangePercent: ticker === 'ETHUSDT' ? -0.98 : 1,
            highPrice: 3_000,
            lowPrice: 2_850,
            volume: 10_000,
            quoteVolume: 29_290_000,
          },
        ],
      });
    },
  );

  await page.goto('/?symbol=BTCUSDT');
  await expect(page).toHaveTitle('BTCUSDT 2,929.00 ▲ +1.00% | ProCharting');

  await symbolButton(page).click();
  await page.getByRole('textbox', { name: 'Search symbols' }).fill('ETHUSDT');
  await page.getByRole('option').first().click();

  await expect(page).toHaveTitle('ETHUSDT 2,929.00 ▼ -0.98% | ProCharting');
});

test('an unknown venue prefix is not charted as a Binance pair', async ({ page }) => {
  await signInAsTestUser(page);
  await installMocks(page, []);

  // `FOO:` matches no venue, and `getSymbolVenue` would fall back to binance-spot: the
  // param has to be rejected outright, leaving the account layout in charge.
  await page.goto('/?symbol=FOO:AAPL');

  await expect(symbolButton(page)).toContainText('ETH');
  await expect
    .poll(() => new URL(page.url()).searchParams.get('symbol'))
    .toBe(LAYOUT_SYMBOL);
});
