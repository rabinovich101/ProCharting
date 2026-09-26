import { expect, test, type Page, type Route } from '@playwright/test';

import { signInAsTestUser } from './support/session';

/**
 * TradingView's breadth symbols (INDEX:S5FI and siblings) as chart symbols: found through
 * Symbol search, charted from `/api/breadth`, and never sent to the stock or crypto quote feeds.
 * The route itself is covered by `tests/market-breadth.test.mts`; here it is mocked.
 */

const DAY_MS = 86_400_000;
const BREADTH_SESSIONS = 600;
// 09:30 New York, the key the lake gives daily stock sessions.
const LAST_SESSION = Date.UTC(2026, 8, 25, 13, 30);
const INTRADAY_MESSAGE = 'S5FI is built from daily closes and charts on 1D, 1W and 1M only.';

const createBreadthCandles = (timeframe: string) => {
  const step = timeframe === '1w' ? 7 * DAY_MS : timeframe === '1M' ? 30 * DAY_MS : DAY_MS;
  return Array.from({ length: BREADTH_SESSIONS }, (_unused, index) => {
    const close = 50 + 30 * Math.sin(index / 17);
    const open = 50 + 30 * Math.sin((index - 1) / 17);
    return [
      LAST_SESSION - (BREADTH_SESSIONS - 1 - index) * step,
      Math.round(open * 100) / 100,
      Math.round(Math.min(100, Math.max(open, close) + 4) * 100) / 100,
      Math.round(Math.max(0, Math.min(open, close) - 4) * 100) / 100,
      Math.round(close * 100) / 100,
      0,
    ];
  });
};

const fulfilJson = (route: Route, body: unknown, status = 200) =>
  route.fulfill({ body: JSON.stringify(body), contentType: 'application/json', status });

const installMocks = async (page: Page) => {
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
  await page.route(
    (url) => url.pathname.endsWith('/tickers'),
    (route) => fulfilJson(route, { tickers: [{ symbol: 'BTCUSDT', base: 'BTC', quote: 'USDT' }] }),
  );
  await page.route(
    (url) => url.pathname === '/api/binance',
    (route) =>
      fulfilJson(
        route,
        createBreadthCandles('1d').map(([time, open, high, low, close]) => [
          time,
          open! + 100,
          high! + 100,
          low! + 100,
          close! + 100,
          10,
        ]),
      ),
  );
  await page.route(
    (url) => url.pathname === '/api/breadth',
    (route) => {
      const url = new URL(route.request().url());
      const timeframe = url.searchParams.get('interval') ?? '1d';
      if (!['1d', '1w', '1M'].includes(timeframe)) {
        return fulfilJson(
          route,
          { error: { code: 'INVALID_INPUT', message: INTRADAY_MESSAGE } },
          400,
        );
      }
      const endTime = Number(url.searchParams.get('endTime') ?? Number.POSITIVE_INFINITY);
      const limit = Number(url.searchParams.get('limit') ?? 300);
      const candles = createBreadthCandles(timeframe).filter(([time]) => time! <= endTime);
      return fulfilJson(route, candles.slice(-limit));
    },
  );
};

const recordRequests = (page: Page) => {
  const urls: URL[] = [];
  page.on('request', (request) => urls.push(new URL(request.url())));
  return urls;
};

const mentionsBreadthTicker = (url: URL) =>
  /(S[1456]|ND|DI|DT|DU|DC|R[123]|MM)(FD|TW|FI|OH|OF|TH)/.test(url.search);
/** The dialog looks the typed text up; that is a search, not a feed for the charted symbol. */
const SEARCH_PATHS = new Set(['/api/symbols/search', '/api/stocks/search']);

/** A breadth symbol has no provider quote, ticker, stream or profile to ask for. */
const findLeakedRequests = (urls: URL[]) =>
  urls.filter(
    (url) =>
      mentionsBreadthTicker(url) &&
      url.pathname !== '/api/breadth' &&
      !SEARCH_PATHS.has(url.pathname) &&
      !url.pathname.startsWith('/_next'),
  );

test('S5FI and DUFI are found in Symbol search and charted from the breadth route', async ({
  page,
}) => {
  await installMocks(page);
  const requests = recordRequests(page);
  await page.goto('/');
  await expect(page.getByLabel('BTC/USDT 1D OHLC legend pane 1')).toBeVisible();

  await page.getByRole('button', { name: 'Symbol search' }).click();
  await page.getByLabel('Search symbols').fill('S5FI');
  const breadthResponse = page.waitForResponse(
    (response) => new URL(response.url()).pathname === '/api/breadth',
  );
  await page.getByRole('option', { name: /S5FI.*S&P 500 Stocks Above 50-Day Average/ }).click();
  const response = await breadthResponse;
  const requestUrl = new URL(response.url());
  expect(requestUrl.searchParams.get('symbol')).toBe('S5FI');
  expect(requestUrl.searchParams.get('interval')).toBe('1d');

  await expect(page.getByRole('button', { name: 'Symbol search' })).toContainText('S5FI');
  await expect(page).toHaveURL(/symbol=INDEX%3AS5FI|symbol=INDEX:S5FI/);
  await expect(page.getByLabel('S5FI 1D OHLC legend pane 1')).toBeVisible();
  await expect(page.locator('[data-loaded-candles]').first()).not.toHaveAttribute(
    'data-loaded-candles',
    '0',
  );

  // Other breadth indexes come from the same catalog.
  await page.getByRole('button', { name: 'Symbol search' }).click();
  await page.getByLabel('Search symbols').fill('S6FI');
  await expect(
    page.getByRole('option', { name: /S6FI.*S&P 600 Stocks Above 50-Day Average/ }),
  ).toBeVisible();
  await page.getByLabel('Search symbols').fill('S4TH');
  await expect(
    page.getByRole('option', { name: /S4TH.*S&P 400 Stocks Above 200-Day Average/ }),
  ).toBeVisible();

  // Real indices outrank breadth rows that match the same way.
  await page.getByRole('tab', { name: 'Indices' }).click();
  await page.getByLabel('Search symbols').fill('NASDAQ');
  await expect(page.getByRole('option', { name: /NDFI/ })).toBeVisible();
  const nasdaqOrder = await page.getByRole('option').allTextContents();
  const nasdaqPosition = (ticker: string) => nasdaqOrder.findIndex((text) => text.includes(ticker));
  expect(nasdaqPosition('IXIC')).toBeGreaterThanOrEqual(0);
  expect(nasdaqPosition('NDX')).toBeGreaterThanOrEqual(0);
  expect(nasdaqPosition('IXIC')).toBeLessThan(nasdaqPosition('NDFI'));
  expect(nasdaqPosition('NDX')).toBeLessThan(nasdaqPosition('NDFI'));

  // Yahoo names the index "NASDAQ-100" and TradingView names the breadth family "Nasdaq 100";
  // either spelling puts the index first, so Enter charts ^NDX rather than NDFD.
  await page.getByLabel('Search symbols').fill('Nasdaq 100');
  await expect(page.getByRole('option').first()).toContainText('NDX');
  await expect(page.getByRole('option', { name: /NDFD/ })).toBeVisible();

  // TradingView abbreviates the Dow labels; the full index name still finds them.
  await page.getByLabel('Search symbols').fill('dow jones');
  await expect(page.getByRole('option').first()).toContainText('DJI');
  await expect(
    page.getByRole('option', { name: /DUFI.*Dow Util Stocks Above 50-Day Average/ }),
  ).toBeVisible();
  const dowResponse = page.waitForResponse((response) => {
    const url = new URL(response.url());
    return url.pathname === '/api/breadth' && url.searchParams.get('symbol') === 'DUFI';
  });
  await page.getByRole('option', { name: /DUFI.*Dow Util Stocks Above 50-Day Average/ }).click();
  await dowResponse;
  await expect(page.getByLabel('DUFI 1D OHLC legend pane 1')).toBeVisible();
  await expect(page).toHaveURL(/symbol=INDEX%3ADUFI|symbol=INDEX:DUFI/);

  expect(findLeakedRequests(requests).map(String)).toEqual([]);
});

test('R2FI and MMTH are found in Symbol search and charted from the breadth route', async ({
  page,
}) => {
  await installMocks(page);
  const requests = recordRequests(page);
  await page.goto('/');
  await expect(page.getByLabel('BTC/USDT 1D OHLC legend pane 1')).toBeVisible();

  // The Russell 2000 index outranks the breadth rows named after it.
  await page.getByRole('button', { name: 'Symbol search' }).click();
  await page.getByRole('tab', { name: 'Indices' }).click();
  await page.getByLabel('Search symbols').fill('russell');
  await expect(page.getByRole('option').first()).toContainText('RUT');
  await page.getByLabel('Search symbols').fill('R2FI');
  const russellResponse = page.waitForResponse((response) => {
    const url = new URL(response.url());
    return url.pathname === '/api/breadth' && url.searchParams.get('symbol') === 'R2FI';
  });
  await page
    .getByRole('option', { name: /R2FI.*Russell 2000 Stocks Above 50-Day Average/ })
    .click();
  expect(new URL((await russellResponse).url()).searchParams.get('interval')).toBe('1d');
  await expect(page.getByLabel('R2FI 1D OHLC legend pane 1')).toBeVisible();
  await expect(page).toHaveURL(/symbol=INDEX%3AR2FI|symbol=INDEX:R2FI/);

  // MM names no index: TradingView's wording and the ticker both find it.
  await page.getByRole('button', { name: 'Symbol search' }).click();
  await page.getByLabel('Search symbols').fill('percent of stocks');
  await expect(
    page.getByRole('option', { name: /MMFI.*Percent of Stocks Above 50-Day Average/ }),
  ).toBeVisible();
  await page.getByLabel('Search symbols').fill('MMTH');
  const allStocksResponse = page.waitForResponse((response) => {
    const url = new URL(response.url());
    return url.pathname === '/api/breadth' && url.searchParams.get('symbol') === 'MMTH';
  });
  await page.getByRole('option', { name: /MMTH.*Percent of Stocks Above 200-Day Average/ }).click();
  expect(new URL((await allStocksResponse).url()).searchParams.get('interval')).toBe('1d');
  await expect(page.getByLabel('MMTH 1D OHLC legend pane 1')).toBeVisible();
  await expect(page).toHaveURL(/symbol=INDEX%3AMMTH|symbol=INDEX:MMTH/);
  await expect(page.locator('[data-loaded-candles]').first()).not.toHaveAttribute(
    'data-loaded-candles',
    '0',
  );

  expect(findLeakedRequests(requests).map(String)).toEqual([]);
});

test('breadth charts weekly bars and explains that intraday is unavailable', async ({ page }) => {
  // Timeframes other than 1D sit behind the account wall.
  await signInAsTestUser(page);
  await installMocks(page);
  await page.goto('/?symbol=INDEX:S4FI');
  await expect(page.getByLabel('S4FI 1D OHLC legend pane 1')).toBeVisible();

  const weekly = page.waitForResponse((response) => {
    const url = new URL(response.url());
    return url.pathname === '/api/breadth' && url.searchParams.get('interval') === '1w';
  });
  await page.getByRole('button', { name: 'Timeframe', exact: true }).click();
  await page.locator('#timeframe-menu [data-menu-value="1w"]').click();
  expect(new URL((await weekly).url()).searchParams.get('symbol')).toBe('S4FI');
  await expect(page.getByLabel('S4FI 1W OHLC legend pane 1')).toBeVisible();

  await page.getByRole('button', { name: 'Symbol search' }).click();
  await page.getByLabel('Search symbols').fill('S5FI');
  await page.getByRole('option', { name: /S5FI.*S&P 500 Stocks Above 50-Day Average/ }).click();
  await page.getByRole('button', { name: 'Timeframe', exact: true }).click();
  await page.locator('#timeframe-menu [data-menu-value="1h"]').click();
  await expect(page.locator('.state-panel')).toContainText(INTRADAY_MESSAGE);
});
