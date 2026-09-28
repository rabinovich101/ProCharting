import { expect, test, type Page, type Response, type Route } from '@playwright/test';
import { GUEST_LAYOUT_STORAGE_KEY } from './support/chart-layout-storage';

import { signInAsTestUser } from './support/session';

const APPLE_STOCK_LOGO_URL = 'https://s3-symbol-logo.tradingview.com/apple--big.svg';
const BERKSHIRE_STOCK_LOGO_URL =
  'https://s3-symbol-logo.tradingview.com/berkshire-hathaway--big.svg';
const STALE_PURE_STORAGE_LOGO_URL =
  'https://static2.finnhub.io/file/publicdatany/finnhubimage/stock_logo/PSTG.png';

const createMockCandles = () => {
  const start = Date.UTC(2026, 0, 1, 0, 0, 0);

  return Array.from({ length: 180 }, (_unused, index) => {
    const open = 190 + index * 0.6;
    const close = open + (index % 2 === 0 ? 1.4 : -0.8);
    const high = Math.max(open, close) + 2.1;
    const low = Math.min(open, close) - 1.7;
    const volume = 950_000 + index * 1_500;

    return [start + index * 86_400_000, open, high, low, close, volume];
  });
};

const expectValidOhlcvResponse = async (response: Response) => {
  expect(response.ok(), 'stock candle response is successful').toBe(true);

  const payload: unknown = await response.json();
  expect(Array.isArray(payload), 'stock candle response is an array').toBe(true);

  const candles = payload as unknown[];
  expect(candles.length, 'stock candle response is non-empty').toBeGreaterThan(0);

  let previousTime = Number.NEGATIVE_INFINITY;
  candles.forEach((candle, index) => {
    expect(Array.isArray(candle), `candle ${index} is an array`).toBe(true);

    const fields = candle as unknown[];
    expect(fields, `candle ${index} has [time, open, high, low, close, volume]`).toHaveLength(6);
    expect(
      fields.every((field) => typeof field === 'number' && Number.isFinite(field)),
      `candle ${index} contains six finite numbers`,
    ).toBe(true);

    const [time, open, high, low, close, volume] = fields as number[];
    expect(time, `candle ${index} is strictly newer than the previous candle`).toBeGreaterThan(
      previousTime,
    );
    expect(
      [open, high, low, close].every((price) => price > 0),
      `candle ${index} has positive OHLC prices`,
    ).toBe(true);
    expect(volume, `candle ${index} has non-negative volume`).toBeGreaterThanOrEqual(0);
    expect(high, `candle ${index} high contains its OHLC envelope`).toBeGreaterThanOrEqual(
      Math.max(open, close, low),
    );
    expect(low, `candle ${index} low contains its OHLC envelope`).toBeLessThanOrEqual(
      Math.min(open, close, high),
    );

    previousTime = time;
  });
};

const installMarketMocks = async (
  page: Page,
  getStockCandles = (_requestUrl: URL) => createMockCandles(),
) => {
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
  });

  await page.route('https://www.googletagmanager.com/gtag/js**', async (route) => {
    await route.fulfill({ body: '', contentType: 'application/javascript', status: 200 });
  });

  await page.route('https://s3-symbol-logo.tradingview.com/**', async (route) => {
    await route.fulfill({
      body: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><circle cx="12" cy="12" r="12" fill="#111827"/></svg>',
      contentType: 'image/svg+xml',
      status: 200,
    });
  });

  await page.route(
    (url) => url.pathname.endsWith('/tickers'),
    async (route) => {
      const requestUrl = new URL(route.request().url());
      const tickers =
        requestUrl.pathname === '/api/binance/futures/tickers'
          ? [
              { symbol: 'BTCUSDT', base: 'BTC', quote: 'USDT' },
              { symbol: 'SKHYNIXUSDT', base: 'SKHYNIX', quote: 'USDT' },
            ]
          : requestUrl.pathname === '/api/binance/tickers'
            ? [
                { symbol: 'BTCUSDT', base: 'BTC', quote: 'USDT' },
                { symbol: 'SKHYNIXUSDT', base: 'SKHYNIX', quote: 'USDT' },
              ]
            : requestUrl.pathname === '/api/bybit/tickers'
              ? [{ symbol: 'BTCUSDT', base: 'BTC', quote: 'USDT' }]
              : [];
      await route.fulfill({
        body: JSON.stringify({ tickers }),
        contentType: 'application/json',
        status: 200,
      });
    },
  );

  await page.route(
    (url) => url.pathname === '/api/binance',
    async (route) => {
      await route.fulfill({
        body: JSON.stringify(createMockCandles()),
        contentType: 'application/json',
        status: 200,
      });
    },
  );

  await page.route(
    (url) => url.pathname === '/api/binance/ticker24',
    async (route) => {
      await route.fulfill({
        body: JSON.stringify({
          tickers: [
            {
              symbol: 'BTCUSDT',
              lastPrice: 100,
              priceChange: 1,
              priceChangePercent: 1,
              highPrice: 102,
              lowPrice: 98,
              volume: 1000,
              quoteVolume: 100_000,
            },
          ],
        }),
        contentType: 'application/json',
        status: 200,
      });
    },
  );

  await page.route(
    (url) => url.pathname === '/api/binance/futures',
    async (route) => {
      await route.fulfill({
        body: JSON.stringify(createMockCandles()),
        contentType: 'application/json',
        status: 200,
      });
    },
  );

  await page.route(
    (url) => url.pathname === '/api/asset-details',
    async (route) => {
      const requestUrl = new URL(route.request().url());
      const venue = requestUrl.searchParams.get('venue');
      const symbol = requestUrl.searchParams.get('symbol') ?? 'AAPL';
      const details =
        venue === 'stocks'
          ? {
              assetType: 'stock',
              base: symbol,
              currency: 'USD',
              // SKHY stays unclassified on purpose: it is the fixture that proves the details pane
              // still falls back to its per-asset-class description.
              ...(symbol === 'SKHY'
                ? {}
                : {
                    classification: {
                      sector: 'Electronic Technology',
                      industry: 'Telecommunications Equipment',
                    },
                  }),
              fields:
                symbol === 'SKHY'
                  ? {}
                  : {
                      marketCap: 4_640_000_000_000,
                      peRatioTtm: 38.25,
                      epsTtm: 8.3,
                      dividendYield: 0.34,
                      beta: 1.25,
                      fiftyTwoWeekHigh: 315.47,
                      fiftyTwoWeekLow: 169.21,
                      sharesOutstanding: 14_670_000_000,
                    },
              symbol,
              updatedAt: Date.now(),
            }
          : venue === 'binance-futures'
            ? {
                assetType: 'futures',
                base: 'BTC',
                currency: 'USDT',
                fields: {
                  volume24h: 2_100_000_000,
                  openInterest: 6_650_000_000,
                  contractType: 'Perpetual',
                  settlementAsset: 'USDT',
                  fundingRate: 0.01,
                  nextFundingTime: Date.UTC(2026, 6, 11, 16),
                  tickSize: 0.1,
                },
                quote: {
                  change: 115.5,
                  changePercent: 0.18,
                  high: 64_800,
                  last: 64_100,
                  low: 62_900,
                  quoteVolume: 2_100_000_000,
                  volume: 32_760,
                },
                symbol: 'BTCUSDT',
                updatedAt: Date.now(),
              }
            : {
                assetType: 'crypto',
                base: 'BTC',
                currency: 'USD',
                fields: {
                  marketCap: 1_290_000_000_000,
                  fullyDilutedMarketCap: 1_350_000_000_000,
                  volume24h: 22_060_000_000,
                  volumeToMarketCap: 0.0212,
                  allTimeHigh: 126_272,
                  circulatingSupply: 20_050_000,
                  totalSupply: 20_050_000,
                  maxSupply: 21_000_000,
                },
                symbol: 'BTCUSDT',
                updatedAt: Date.now(),
              };

      await route.fulfill({
        body: JSON.stringify({ details }),
        contentType: 'application/json',
        status: 200,
      });
    },
  );

  await page.route(
    (url) => url.pathname === '/api/stocks',
    async (route) => {
      const requestUrl = new URL(route.request().url());
      await route.fulfill({
        body: JSON.stringify(getStockCandles(requestUrl)),
        contentType: 'application/json',
        status: 200,
      });
    },
  );

  // Both search endpoints answer from the same table. `/api/symbols/search` is the fast local
  // directory the dialog asks first; `/api/stocks/search` is the Yahoo fallback it asks second when
  // the directory came back thin, and the identity resolver still calls directly.
  const searchResultsFor = (query: string | undefined) => {
    if (query === 'skhy') {
      return [{ symbol: 'SKHY', name: 'SK hynix Inc.', exchange: 'NASDAQ' }];
    }

    const results =
      query === 'apple'
        ? [
            {
              symbol: 'AAPL',
              name: 'Apple Inc.',
              exchange: 'NASDAQ',
              iconUrl: APPLE_STOCK_LOGO_URL,
            },
            {
              symbol: 'APLE',
              name: 'Apple Hospitality REIT, Inc.',
              exchange: 'NYSE',
              iconUrl:
                'https://s3-symbol-logo.tradingview.com/apple-hospitality-reit--big.svg',
            },
            {
              symbol: 'APC.DE',
              name: 'Apple Inc.',
              exchange: 'XETRA',
              iconUrl: APPLE_STOCK_LOGO_URL,
            },
          ]
        : query === 'p'
          ? [
              {
                symbol: 'P',
                name: 'Everpure Inc.',
                exchange: 'NYSE',
                iconUrl: 'https://s3-symbol-logo.tradingview.com/pure-storage--big.svg',
              },
            ]
          : query === 'apc.de'
            ? [
                {
                  symbol: 'APC.DE',
                  name: 'Apple Inc.',
                  exchange: 'XETRA',
                  iconUrl: APPLE_STOCK_LOGO_URL,
                },
              ]
            : query === 'brk.b'
              ? [
                  {
                    symbol: 'BRK-B',
                    name: 'Berkshire Hathaway Inc.',
                    exchange: 'NYSE',
                    iconUrl: BERKSHIRE_STOCK_LOGO_URL,
                  },
                ]
              : query === 's&p'
                ? [{ symbol: '^GSPC', name: 'S&P 500', exchange: 'SNP', kind: 'index' }]
                : [];

    return results;
  };

  const fulfilSearch = async (route: Route) => {
    const query = new URL(route.request().url()).searchParams.get('q')?.toLowerCase();
    await route.fulfill({
      body: JSON.stringify({ results: searchResultsFor(query) }),
      contentType: 'application/json',
      status: 200,
    });
  };

  await page.route((url) => url.pathname === '/api/stocks/search', fulfilSearch);
  await page.route((url) => url.pathname === '/api/symbols/search', fulfilSearch);

  await page.route(
    (url) => url.pathname === '/api/stocks/snapshots',
    async (route) => {
      await route.fulfill({
        body: JSON.stringify({
          tickers: [
            {
              symbol: 'AAPL',
              lastPrice: 313.37,
              priceChange: -1.92,
              priceChangePercent: -0.61,
              highPrice: 315.47,
              lowPrice: 310.18,
              volume: 987_660,
              quoteVolume: 309_548_554,
            },
          ],
        }),
        contentType: 'application/json',
        status: 200,
      });
    },
  );

  await page.route(
    (url) => url.pathname === '/api/finnhub/profile',
    async (route) => {
      const symbol = new URL(route.request().url()).searchParams.get('symbol');
      await route.fulfill({
        body: JSON.stringify({
          profile:
            symbol === 'P'
              ? {
                  currency: 'USD',
                  exchange: 'NYSE',
                  logo: STALE_PURE_STORAGE_LOGO_URL,
                  name: 'Everpure Inc',
                }
              : {
                  currency: 'USD',
                  exchange: 'NASDAQ',
                  logo: '',
                  name: 'Apple Inc',
                },
        }),
        contentType: 'application/json',
        status: 200,
      });
    },
  );
};

const restoreStockSymbol = async (page: Page, symbol: string) => {
  await page.evaluate(
    ({ storageKey, value: restoredSymbol }) => {
      const storedLayoutState = JSON.parse(
        window.localStorage.getItem(storageKey) ?? '{"layouts":[],"activeId":null}',
      );
      const layouts = storedLayoutState.layouts;
      const activeLayoutId = storedLayoutState.activeId;
      const layout = Array.isArray(layouts)
        ? (layouts.find((item: { id?: string }) => item.id === activeLayoutId) ?? layouts[0])
        : null;
      if (!layout?.panes?.[0]) throw new Error('Expected a seeded chart layout.');

      layout.panes[0].symbol = `STOCK:${restoredSymbol}`;
      window.localStorage.setItem(storageKey, JSON.stringify({ layouts, activeId: layout.id }));
      // The chart mirrors its symbol into `?symbol=`, and that param outranks the stored
      // layout on the next load. Clear it so the reload is a layout restore, not a deep link.
      window.history.replaceState(window.history.state, '', window.location.pathname);
    },
    { storageKey: GUEST_LAYOUT_STORAGE_KEY, value: symbol },
  );
};

test('stock symbol selection uses stock-specific display labels', async ({ page }) => {
  await installMarketMocks(page);
  await page.goto('/');
  await expect(page.getByRole('button', { name: 'Sign up' })).toBeVisible();
  await expect(page.getByLabel('BTC/USDT 1D OHLC legend pane 1')).toBeVisible();
  await expect(page.getByText('Loading market data')).toHaveCount(0);

  await page.getByRole('button', { name: 'Symbol search' }).click();
  await page.getByRole('tab', { name: 'Stocks' }).click();
  await page.getByLabel('Search symbols').fill('AAPL');
  const stockResponsePromise = page.waitForResponse(
    (response) => new URL(response.url()).pathname === '/api/stocks',
  );
  await page.getByRole('option', { name: /AAPL.*Apple Inc/i }).click();
  await expectValidOhlcvResponse(await stockResponsePromise);

  await expect(page.getByRole('button', { name: 'Symbol search' })).toContainText('AAPL');
  await expect(page.getByText('STOCK:AAPL')).toHaveCount(0);
  await expect(page.getByText('NASDAQ').first()).toBeVisible();
  await expect(page.getByLabel('AAPL 1D OHLC legend pane 1')).toBeVisible();
  await expect(page.getByText('AAPL/ 1D')).toHaveCount(0);
  await expect(page.getByText('Vol · AAPL', { exact: true })).toBeVisible();
  const symbolBadge = page.locator('.symbol-badge');
  await expect(symbolBadge).toHaveCSS('border-radius', '50%');
  const chartBadge = page.locator('.chart-brand-badge');
  const chartLogo = chartBadge.locator('.chart-brand-logo');
  await expect(chartLogo).toBeVisible();
  await expect(chartLogo).toHaveAttribute('src', '/procharts_logo_transparent_vector.svg');
  await expect
    .poll(() =>
      chartLogo.evaluate(
        (image) => image instanceof HTMLImageElement && image.complete && image.naturalWidth > 0,
      ),
    )
    .toBe(true);
  await expect(chartBadge).toHaveCSS('background-image', 'none');
  await expect(chartBadge).toHaveCSS('border-top-style', 'none');
  await expect(chartBadge).toHaveCSS('box-shadow', 'none');
  await expect
    .poll(() =>
      chartBadge.evaluate((badge) => {
        const glossStyle = getComputedStyle(badge, '::after');
        const maskImage =
          glossStyle.getPropertyValue('mask-image') ||
          glossStyle.getPropertyValue('-webkit-mask-image');
        return maskImage !== '' && maskImage !== 'none';
      }),
    )
    .toBe(true);
  await expect
    .poll(() =>
      chartLogo.evaluate(
        (logo) => (getComputedStyle(logo).filter.match(/drop-shadow\(/g) ?? []).length,
      ),
    )
    .toBeGreaterThanOrEqual(2);
  await expect(page.getByRole('button', { name: /^(?:Buy|Sell) AAPL at/ })).toHaveCount(0);

  await page.emulateMedia({ reducedMotion: 'reduce' });
  await expect
    .poll(() => chartBadge.evaluate((badge) => getComputedStyle(badge, '::after').display))
    .toBe('none');
  await page.emulateMedia({ reducedMotion: 'no-preference' });

  const desktopViewport = page.viewportSize();
  await page.setViewportSize({ width: 360, height: 800 });
  const [badgeBox, indicatorBox] = await Promise.all([
    chartBadge.boundingBox(),
    page.locator('.indicator-legend-overlay-price').boundingBox(),
  ]);
  expect(badgeBox).not.toBeNull();
  expect(indicatorBox).not.toBeNull();
  expect(indicatorBox!.y).toBeGreaterThanOrEqual(badgeBox!.y + badgeBox!.height);
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    ),
  ).toBe(0);
  if (desktopViewport) await page.setViewportSize(desktopViewport);

  await expect(page.getByText('Crypto · Spot')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Indicators, account required' })).toBeVisible();

  await page.getByRole('button', { name: 'Watchlist, details, and news' }).click();
  await expect(page.getByRole('dialog', { name: 'Sign up' })).toBeVisible();
  await expect(page.getByRole('dialog', { name: 'Sign up' })).toContainText(/Account access required\s*watchlists/i);
});

test('TradingView .P search selects a live-catalog perpetual instead of spot', async ({ page }) => {
  await installMarketMocks(page);
  await page.goto('/');

  await page.getByRole('button', { name: 'Symbol search' }).click();
  await page.getByLabel('Search symbols').fill('SKHYNIXUSDT.P');

  await expect(page.getByRole('status').filter({ hasText: '1 matching symbol' })).toBeVisible();
  const result = page.getByRole('option', { name: /SKHYNIXUSDT.*Perpetual.*Binance Futures/i });
  await expect(result).toHaveCount(1);
  await expect(result).not.toContainText('spot');

  await result.click();
  await expect(page.getByRole('button', { name: 'Symbol search' })).toContainText('SKHYNIXUSDT');
  await expect(page.getByLabel('SKHYNIX/USDT 1D OHLC legend pane 1')).toBeVisible();
});

test('SKHY details show the chart listing currency without cross-listing fundamentals', async ({
  page,
}) => {
  await signInAsTestUser(page);
  await installMarketMocks(page);
  await page.goto('/');

  await page.getByRole('button', { name: 'Symbol search' }).click();
  await page.getByRole('tab', { name: 'Stocks' }).click();
  await page.getByLabel('Search symbols').fill('SKHY');
  await page.getByRole('option', { name: /SKHY.*SK hynix Inc/i }).click();

  await expect(page.locator('.wb-details-currency')).toHaveText('USD');
  await expect(page.getByText('KRW', { exact: true })).toHaveCount(0);
  await expect(page.getByText('Market capitalization')).toBeVisible();
  await expect(page.getByText('2.99 M', { exact: true })).toHaveCount(0);
  // Unclassified is not empty: an instrument the directory does not carry keeps the
  // per-asset-class description rather than blanking the line or printing a dash.
  await expect(page.locator('.wb-details-sector')).toHaveText('Stocks · Equity');
});

test('authenticated stock details use stock-specific key stats', async ({ page }) => {
  await signInAsTestUser(page);
  await installMarketMocks(page);
  await page.goto('/');

  await page.getByRole('button', { name: 'Symbol search' }).click();
  await page.getByRole('tab', { name: 'Stocks' }).click();
  await page.getByLabel('Search symbols').fill('AAPL');
  await page.getByRole('option', { name: /AAPL.*Apple Inc/i }).click();

  // The classification line renders the provider's own vocabulary and title case, so it reads
  // exactly as it does on tradingview.com rather than as a per-asset-class constant.
  await expect(
    page.getByText('Electronic Technology · Telecommunications Equipment'),
  ).toBeVisible();
  await expect(page.getByText('Stocks · Equity')).toHaveCount(0);
  await expect(page.getByText('Stock key stats')).toBeVisible();
  await expect(page.getByText('Market capitalization')).toBeVisible();
  await expect(page.getByText('4.64 T USD')).toBeVisible();
  await expect(page.getByText('P/E ratio (TTM)')).toBeVisible();
  await expect(page.getByText('38.25', { exact: true })).toBeVisible();
  await expect(page.getByText('Day high')).toBeVisible();
  await expect(page.getByText('Volume (shares)')).toBeVisible();
  await expect(page.getByText('Dollar volume')).toHaveCount(0);
});

test('switches to 30-minute stocks without an eager history cascade', async ({
  page,
}) => {
  const start = Date.UTC(2025, 0, 1);
  const completeHistory = Array.from({ length: 4200 }, (_unused, index) => {
    const open = 180 + index * 0.01;
    return [start + index * 30 * 60 * 1000, open, open + 1, open - 1, open + 0.5, 1000 + index];
  });
  const historyRequests: Array<{
    count: number;
    endTime: string | null;
    limit: number;
    partial: string | null;
  }> = [];

  await signInAsTestUser(page);
  await installMarketMocks(page, (requestUrl) => {
    if (requestUrl.searchParams.get('interval') !== '30m') return createMockCandles();

    const limit = Number(requestUrl.searchParams.get('limit') ?? '1000');
    const endTime = requestUrl.searchParams.get('endTime');
    const endTimestamp = endTime ? Number(endTime) : Number.POSITIVE_INFINITY;
    const candles = completeHistory
      .filter((candle) => Number(candle[0]) <= endTimestamp)
      .slice(-limit);
    historyRequests.push({
      count: candles.length,
      endTime,
      limit,
      partial: requestUrl.searchParams.get('partial'),
    });
    return candles;
  });
  await page.goto('/');

  await page.getByRole('button', { name: 'Symbol search' }).click();
  await page.getByRole('tab', { name: 'Stocks' }).click();
  await page.getByLabel('Search symbols').fill('AAPL');
  await page.getByRole('option', { name: /AAPL.*Apple Inc/i }).click();
  await page.getByRole('button', { name: 'Timeframe' }).click();
  await page.locator('#timeframe-menu [data-menu-value="30m"]').click();

  await expect(page.locator('canvas.chart-canvas')).toHaveAttribute(
    'aria-label',
    'AAPL 30m chart pane 1',
  );
  // Let any load-triggered effects settle before proving the opening request did
  // not cascade into eager historical pages.
  await page.waitForLoadState('networkidle');
  await page.waitForTimeout(2_000);
  expect(historyRequests).toHaveLength(1);
  expect(historyRequests[0]).toMatchObject({
    count: historyRequests[0]!.limit,
    endTime: null,
    partial: 'true',
  });
  expect(historyRequests[0]!.limit).toBeGreaterThanOrEqual(300);
  expect(historyRequests[0]!.limit).toBeLessThan(1000);
  expect(completeHistory.at(-1)![0] - completeHistory[0]![0]).toBeGreaterThan(60 * 86_400_000);
});

test('company-name search ranks and selects related stock tickers', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await installMarketMocks(page);
  await page.goto('/');
  await expect(page.getByRole('button', { name: 'Symbol search' })).toBeVisible();

  await page.getByRole('button', { name: 'Symbol search' }).click();
  const searchInput = page.getByLabel('Search symbols');
  await searchInput.fill('apple');

  await expect(searchInput).toHaveValue('apple');
  await expect(page.getByRole('status').filter({ hasText: '3 matching symbols' })).toBeVisible();

  const results = page.getByRole('option');
  await expect(results).toHaveCount(3);
  await expect(results.first()).toContainText('AAPL');
  await expect(results.first()).toContainText('Apple Inc.');
  await expect(results.first()).not.toContainText('STOCK:');
  await expect(results.nth(1)).toContainText('APLE');
  await expect(results.last()).toContainText('APC.DE');
  await expect(results.last().locator('.symbol-result-badge img')).toHaveAttribute(
    'src',
    'https://s3-symbol-logo.tradingview.com/apple--big.svg',
  );
  await expect(results.first().locator('.symbol-result-badge img')).toHaveAttribute(
    'src',
    'https://s3-symbol-logo.tradingview.com/apple--big.svg',
  );
  await expect(results.first().locator('.symbol-result-badge img')).toBeVisible();

  const layers = await page.locator('.symbol-search-dialog').evaluate((dialog) => {
    const getLayer = (selector: string) => {
      const element = dialog.querySelector<HTMLElement>(selector);
      if (!element) throw new Error(`Missing ${selector}`);

      const rect = element.getBoundingClientRect();
      return {
        bottom: rect.bottom,
        top: rect.top,
        zIndex: Number(getComputedStyle(element).zIndex),
      };
    };

    return {
      results: getLayer('.symbol-search-results'),
      status: getLayer('.symbol-search-status'),
      tabs: getLayer('.symbol-search-tabs'),
    };
  });

  expect(layers.tabs.bottom).toBeLessThanOrEqual(layers.status.top);
  expect(layers.status.bottom).toBeLessThanOrEqual(layers.results.top);
  expect(layers.tabs.zIndex).toBeGreaterThan(layers.results.zIndex);

  await searchInput.press('ArrowDown');
  await searchInput.press('ArrowDown');
  await expect(results.last()).toHaveAttribute('aria-selected', 'true');
  await searchInput.press('ArrowUp');
  await searchInput.press('ArrowUp');
  await expect(results.first()).toHaveAttribute('aria-selected', 'true');
  await searchInput.press('Enter');

  await expect(page.getByRole('button', { name: 'Symbol search' })).toContainText('AAPL');
  await expect(page.getByLabel('AAPL 1D OHLC legend pane 1')).toBeVisible();
});

test('a slow lookup never claims the symbol was not found', async ({ page }) => {
  await installMarketMocks(page);

  // Both search endpoints hold their answer, so the dialog spends a long, observable window in the
  // state that used to render "No symbols found" over a search that had not finished.
  let releaseDirectory = () => {};
  const directoryHeld = new Promise<void>((resolve) => {
    releaseDirectory = resolve;
  });
  await page.route(
    (url) => url.pathname === '/api/symbols/search' || url.pathname === '/api/stocks/search',
    async (route) => {
      const query = new URL(route.request().url()).searchParams.get('q')?.toLowerCase();
      if (query !== 'pltr') return route.fallback();

      await directoryHeld;
      await route.fulfill({
        body: JSON.stringify({
          results: [{ symbol: 'PLTR', name: 'Palantir Technologies Inc.', exchange: 'NASDAQ' }],
        }),
        contentType: 'application/json',
        status: 200,
      });
    },
  );

  await page.goto('/');
  await expect(page.getByRole('button', { name: 'Symbol search' })).toBeVisible();
  await page.getByRole('button', { name: 'Symbol search' }).click();

  const searchInput = page.getByLabel('Search symbols');
  await searchInput.fill('PLTR');

  const status = page.locator('.symbol-search-status');
  await expect(status).toHaveAttribute('data-pending', 'true');
  await expect(page.locator('.symbol-search-empty')).toHaveText('Searching…');
  await expect(page.getByText('No symbols found')).toHaveCount(0);

  releaseDirectory();

  await expect(status).toHaveAttribute('data-pending', 'false');
  await expect(page.getByRole('option').first()).toContainText('PLTR');
});

test('a query with no match still reports it, once the lookup has finished', async ({ page }) => {
  await installMarketMocks(page);
  await page.goto('/');
  await expect(page.getByRole('button', { name: 'Symbol search' })).toBeVisible();
  await page.getByRole('button', { name: 'Symbol search' }).click();

  const searchInput = page.getByLabel('Search symbols');
  await searchInput.fill('ZZZZQQ');

  await expect(page.locator('.symbol-search-status')).toHaveAttribute('data-pending', 'false');
  await expect(page.locator('.symbol-search-empty')).toHaveText('No symbols found');
});

test('the dialog opens on the recently picked symbols, newest first, across reloads', async ({
  page,
}) => {
  await installMarketMocks(page);
  await page.goto('/');
  await expect(page.getByLabel('BTC/USDT 1D OHLC legend pane 1')).toBeVisible();

  const symbolButton = page.getByRole('button', { name: 'Symbol search' });
  const dialog = page.locator('.symbol-search-dialog');
  const searchInput = page.getByLabel('Search symbols');
  const status = page.locator('.symbol-search-status');
  const options = page.getByRole('option');
  const pick = async (query: string, name: RegExp) => {
    await symbolButton.click();
    await searchInput.fill(query);
    await options.filter({ hasText: name }).first().click();
    await expect(dialog).toBeHidden();
  };

  // Nothing picked yet: the empty query falls back to the curated catalog.
  await symbolButton.click();
  await expect(searchInput).toHaveValue('');
  await expect(status).toHaveText('Search by ticker or company name');
  await page.keyboard.press('Escape');

  await pick('AAPL', /Apple Inc/);
  // The fixture's crypto catalog holds only BTCUSDT and SKHYNIXUSDT.
  await pick('SKHYNIXUSDT.P', /Perpetual/);
  await pick('AAPL', /Apple Inc/);

  await symbolButton.click();
  await expect(searchInput).toHaveValue('');
  await expect(status).toHaveText('Recent searches');
  await expect(options).toHaveCount(2);
  await expect(options.nth(0)).toContainText('AAPL');
  await expect(options.nth(0)).toHaveAttribute('data-current', 'true');
  await expect(options.nth(1)).toContainText('SKHYNIXUSDT');

  // The category tab filters the recent list, and a typed query searches the catalog as before.
  await page.getByRole('tab', { name: 'Stocks' }).click();
  await expect(options).toHaveCount(1);
  await expect(options.first()).toContainText('AAPL');
  await page.getByRole('tab', { name: 'All' }).click();
  await searchInput.fill('BTCUSDT');
  await expect(status).not.toHaveText('Recent searches');
  await expect(options.first()).toContainText('BTCUSDT');
  await page.getByRole('button', { name: 'Clear symbol search' }).click();
  await expect(status).toHaveText('Recent searches');

  // Picking a recent row charts it.
  await options.filter({ hasText: 'SKHYNIXUSDT' }).click();
  await expect(dialog).toBeHidden();
  await expect(symbolButton).toContainText('SKHYNIXUSDT');

  await page.reload();
  await expect(symbolButton).toBeVisible();
  await symbolButton.click();
  await expect(status).toHaveText('Recent searches');
  await expect(options).toHaveCount(2);
  await expect(options.nth(0)).toContainText('SKHYNIXUSDT');
  await expect(options.nth(1)).toContainText('AAPL');
  await expect(options.nth(1)).toContainText('Apple Inc.');
  const storedSymbols = await page.evaluate(() =>
    JSON.parse(window.localStorage.getItem('procharting:symbol-search-recents:v1') ?? '[]').map(
      (option: { symbol: string }) => option.symbol,
    ),
  );
  expect(storedSymbols).toHaveLength(2);
  expect(storedSymbols[0]).toMatch(/SKHYNIXUSDT$/);
  expect(storedSymbols[1]).toBe('STOCK:AAPL');
});

test('a ticker prefix outranks a company whose name merely starts the same way', async ({
  page,
}) => {
  await installMarketMocks(page);

  await page.route(
    (url) => url.pathname === '/api/symbols/search' || url.pathname === '/api/stocks/search',
    async (route) => {
      const query = new URL(route.request().url()).searchParams.get('q')?.toLowerCase();
      if (query !== 'aa') return route.fallback();

      await route.fulfill({
        body: JSON.stringify({
          results: [
            // Deliberately provider-ordered worst-first: relevance must come from the ranking,
            // not from the order the rows happened to arrive in.
            { symbol: 'AARD', name: 'Aardvark Therapeutics, Inc.', exchange: 'NASDAQ', marketCap: 1e8 },
            { symbol: 'AAPL', name: 'Apple Inc.', exchange: 'NASDAQ', marketCap: 3.5e12 },
            { symbol: 'AA', name: 'Alcoa Corporation', exchange: 'NYSE', marketCap: 1e10 },
          ],
        }),
        contentType: 'application/json',
        status: 200,
      });
    },
  );

  await page.goto('/');
  await expect(page.getByRole('button', { name: 'Symbol search' })).toBeVisible();
  await page.getByRole('button', { name: 'Symbol search' }).click();

  const searchInput = page.getByLabel('Search symbols');
  await searchInput.fill('AA');
  await expect(page.locator('.symbol-search-status')).toHaveAttribute('data-pending', 'false');

  const results = page.getByRole('option');
  // Exact ticker, then the ticker prefixes by market cap. The company merely *named* "Aardvark"
  // used to lead this list.
  await expect(results.nth(0)).toContainText('AA');
  await expect(results.nth(0)).toContainText('Alcoa');
  await expect(results.nth(1)).toContainText('AAPL');
  await expect(results.nth(2)).toContainText('AARD');
});

test('restored reused ticker rejects stale company logos', async ({ page }) => {
  await installMarketMocks(page);
  await page.goto('/');
  await expect(page.getByRole('button', { name: 'Symbol search' })).toBeVisible();

  await restoreStockSymbol(page, 'P');

  const searchResponse = page.waitForResponse((response) => {
    const url = new URL(response.url());
    return url.pathname === '/api/stocks/search' && url.searchParams.get('q') === 'P';
  });
  const profileResponse = page.waitForResponse((response) => {
    const url = new URL(response.url());
    return url.pathname === '/api/finnhub/profile' && url.searchParams.get('symbol') === 'P';
  });
  await page.reload();
  await Promise.all([searchResponse, profileResponse]);

  await expect(page.getByRole('button', { name: 'Symbol search' })).toContainText('P');
  await expect(page.locator('.symbol-badge img')).toHaveCount(0);
  await expect(page.locator('.symbol-badge .symbol-logo-fallback-label')).toHaveText('EV');
  await expect(page.locator('.symbol-badge')).toHaveAttribute('data-symbol-logo-kind', 'stocks');
  await expect(page.locator('body')).not.toContainText(/yahoo[\s-]*finance/i);
});

test('restored international stock resolves through exact symbol search', async ({ page }) => {
  await installMarketMocks(page);
  await page.goto('/');
  await expect(page.getByRole('button', { name: 'Symbol search' })).toBeVisible();

  await restoreStockSymbol(page, 'APC.DE');
  const searchResponse = page.waitForResponse((response) => {
    const url = new URL(response.url());
    return url.pathname === '/api/stocks/search' && url.searchParams.get('q') === 'APC.DE';
  });
  await page.reload();
  await searchResponse;

  await expect(page.getByRole('button', { name: 'Symbol search' })).toContainText('APC.DE');
  const activeBadge = page.locator('.symbol-badge');
  const activeLogo = activeBadge.locator('img');
  await expect(activeBadge).toHaveCSS('border-radius', '50%');
  await expect(activeLogo).toHaveAttribute('src', APPLE_STOCK_LOGO_URL);
  await expect(activeLogo).toHaveCSS('border-radius', '50%');
  await expect(activeLogo).toBeVisible();
  await expect(page.locator('.symbol-badge')).toHaveAttribute('data-symbol-logo-kind', 'stocks');
});

test('restored class-share stock accepts the provider symbol separator', async ({ page }) => {
  await installMarketMocks(page);
  await page.goto('/');
  await expect(page.getByRole('button', { name: 'Symbol search' })).toBeVisible();

  await restoreStockSymbol(page, 'BRK.B');
  const searchResponse = page.waitForResponse((response) => {
    const url = new URL(response.url());
    return url.pathname === '/api/stocks/search' && url.searchParams.get('q') === 'BRK.B';
  });
  await page.reload();
  await searchResponse;

  await expect(page.getByRole('button', { name: 'Symbol search' })).toContainText('BRK.B');
  const activeLogo = page.locator('.symbol-badge img');
  await expect(activeLogo).toHaveAttribute('src', BERKSHIRE_STOCK_LOGO_URL);
  await expect(activeLogo).toBeVisible();
  await expect(page.locator('.symbol-badge')).toHaveAttribute('data-symbol-logo-kind', 'stocks');
});

test('symbol search renders supplied SVG assets and the fallback vector', async ({ page }) => {
  await installMarketMocks(page);
  await page.goto('/');

  await page.getByRole('button', { name: 'Symbol search' }).click();
  const searchInput = page.getByLabel('Search symbols');
  await searchInput.fill('BTCUSDT');

  const binanceRow = page.locator('.symbol-search-result').filter({ hasText: 'Binance' }).first();
  const bybitRow = page.locator('.symbol-search-result').filter({ hasText: 'Bybit' }).first();
  const binanceLogo = binanceRow.locator('img.exchange-mark');
  const bybitLogo = bybitRow.locator('img.exchange-mark');
  await expect(binanceLogo).toHaveAttribute('data-exchange-logo', 'binance');
  await expect(binanceLogo).toHaveAttribute('src', '/exchanges/binance.svg');
  await expect(bybitLogo).toHaveAttribute('data-exchange-logo', 'bybit');
  await expect(bybitLogo).toHaveAttribute('src', '/exchanges/bybit.svg');
  await expect
    .poll(() =>
      binanceLogo.evaluate(
        (image) => image instanceof HTMLImageElement && image.complete && image.naturalWidth > 0,
      ),
    )
    .toBe(true);
  await expect
    .poll(() =>
      bybitLogo.evaluate(
        (image) => image instanceof HTMLImageElement && image.complete && image.naturalWidth > 0,
      ),
    )
    .toBe(true);

  await page.getByRole('tab', { name: 'Stocks' }).click();
  await searchInput.fill('apple');

  const results = page.getByRole('option');
  await expect(results).toHaveCount(3);
  const nasdaqLogo = results.first().locator('img.exchange-mark');
  const nyseLogo = results.nth(1).locator('img.exchange-mark');
  await expect(nasdaqLogo).toHaveAttribute('data-exchange-logo', 'nasdaq');
  await expect(nasdaqLogo).toHaveAttribute('src', '/exchanges/nasdaq.svg');
  await expect(nyseLogo).toHaveAttribute('data-exchange-logo', 'nyse');
  await expect(nyseLogo).toHaveAttribute('src', '/exchanges/nyse.svg');
  await expect(results.last().locator('svg.exchange-mark')).toHaveAttribute(
    'data-exchange-logo',
    'generic',
  );
  await expect(results.last().locator('svg.exchange-mark text')).toHaveText('XE');
  await expect(results.last().locator('img.exchange-mark')).toHaveCount(0);
  expect(
    await page
      .locator('.symbol-search-results .exchange-mark')
      .evaluateAll((marks) =>
        marks.every(
          (mark) =>
            mark instanceof SVGSVGElement ||
            (mark instanceof HTMLImageElement &&
              mark.complete &&
              mark.naturalWidth > 0 &&
              mark.src.endsWith('.svg')),
        ),
      ),
  ).toBe(true);
});

test('indices tab exposes benchmarks and selects an index through the stock-data route', async ({ page }) => {
  await signInAsTestUser(page);
  await installMarketMocks(page);
  await page.goto('/');

  await page.getByRole('button', { name: 'Symbol search' }).click();
  await page.getByRole('tab', { name: 'Indices' }).click();
  const searchInput = page.getByLabel('Search symbols');

  await searchInput.fill('');
  await expect(page.getByRole('option', { name: /\^GSPC.*S&P 500/i })).toBeVisible();
  await searchInput.fill('s&p');
  const indexOption = page.getByRole('option', { name: /\^GSPC.*S&P 500/i });
  await expect(indexOption).toBeVisible();
  await expect(indexOption.locator('.symbol-result-badge svg')).toBeVisible();
  await expect(indexOption.locator('.symbol-result-badge')).toHaveAttribute(
    'data-symbol-logo-kind',
    'indices',
  );
  await expect(indexOption.locator('.symbol-result-badge img')).toHaveCount(0);
  await expect(indexOption).not.toContainText(/yahoo[\s-]*finance/i);
  await expect(page.locator('.symbol-search-dialog')).not.toContainText(/yahoo[\s-]*finance/i);
  await indexOption.click();

  await expect(page.getByRole('button', { name: 'Symbol search' })).toContainText('^GSPC');
  await expect(page.getByLabel('^GSPC 1D OHLC legend pane 1')).toBeVisible();
  await expect(page.getByText('Indices · Market')).toBeVisible();
  await expect(page.locator('body')).not.toContainText(/yahoo[\s-]*finance/i);
  await expect(page.getByText('INDEX:^GSPC')).toHaveCount(0);
});

test('crypto spot details use market and tokenomics stats', async ({ page }) => {
  await signInAsTestUser(page);
  await installMarketMocks(page);
  await page.goto('/');

  await expect(page.getByText('Crypto · Spot')).toBeVisible();
  await expect(page.getByText('Crypto key stats')).toBeVisible();
  await expect(page.getByText('1.29 T USD')).toBeVisible();
  await expect(page.getByText('Fully diluted market cap')).toBeVisible();
  await expect(page.getByText('Volume / Market Cap')).toBeVisible();
  await expect(page.getByText('0.0212', { exact: true })).toBeVisible();
  await expect(page.getByText('Max supply')).toBeVisible();
  await expect(page.getByText('21.00 M BTC')).toBeVisible();
});

test('futures details use contract and derivatives stats', async ({ page }) => {
  await signInAsTestUser(page);
  await installMarketMocks(page);
  await page.goto('/');
  await expect(page.getByText('Loading market data')).toHaveCount(0);

  await page.getByRole('button', { name: 'Symbol search' }).click();
  await page.getByRole('tab', { name: 'Futures' }).click();
  await page.getByLabel('Search symbols').fill('BTCUSDT');
  await page.getByRole('option', { name: /BTCUSDT.*Perpetual.*Binance Futures/i }).click();

  // Scope to the details widget. The watchlist next to it prints change percents in
  // the same shape as these stats, so a page-wide '0.01%' match is ambiguous whenever
  // a listed symbol happens to be moving by that much.
  const details = page.locator('.wb-details');
  await expect(details.getByText('Futures · Contract')).toBeVisible();
  await expect(details.getByText('Contract highlights')).toBeVisible();
  await expect(details.getByText('Open interest')).toBeVisible();
  await expect(details.getByText('6.65 B USDT')).toBeVisible();
  await expect(details.getByText('Settlement asset')).toBeVisible();
  await expect(details.getByText('Funding rate')).toBeVisible();
  await expect(details.getByText('0.01%', { exact: true })).toBeVisible();
  await expect(details.getByText('Crypto · Spot')).toHaveCount(0);
});

test('forex, commodity and bond details send no provider request and draw no key-stats band', async ({
  page,
}) => {
  await signInAsTestUser(page);
  await installMarketMocks(page);
  // The stub above answers every venue, so a request the real route would reject with 400 is
  // invisible in the UI. Count the requests instead.
  const requestedVenues: string[] = [];
  page.on('request', (request) => {
    const url = new URL(request.url());
    if (url.pathname === '/api/asset-details') {
      requestedVenues.push(url.searchParams.get('venue') ?? '');
    }
  });
  await page.goto('/');

  const details = page.locator('.wb-details');
  // Positive control: the default crypto chart does ask, so the collector is live.
  await expect(details.getByText('Crypto key stats')).toBeVisible();
  await expect.poll(() => requestedVenues).toContain('binance-spot');

  const pickSymbol = async (tab: string, query: string, option: RegExp) => {
    await page.getByRole('button', { name: 'Symbol search' }).click();
    await page.getByRole('tab', { name: tab }).click();
    await page.getByLabel('Search symbols').fill(query);
    await page.getByRole('option', { name: option }).first().click();
  };

  for (const instrument of [
    { tab: 'Forex', query: 'EURUSD', option: /EURUSD=X.*Euro \/ US Dollar/i, ticker: 'EURUSD=X', market: 'Forex · Spot' },
    { tab: 'Futures', query: 'gold', option: /GC=F.*Gold/i, ticker: 'GC=F', market: 'Commodities · Futures' },
    { tab: 'Bonds', query: 'TNX', option: /\^TNX.*US 10 Year Treasury Yield/i, ticker: '^TNX', market: 'Bonds · Rates' },
  ]) {
    await pickSymbol(instrument.tab, instrument.query, instrument.option);
    await expect(page.getByRole('button', { name: 'Symbol search' })).toContainText(instrument.ticker);
    // Nothing is pending, so the line settles on the asset-class description, not a skeleton.
    await expect(details.locator('.wb-details-sector')).toHaveText(instrument.market);
    // Market data is the only band: no "Stock key stats" heading over a column of dashes.
    await expect(details.locator('.wb-details-stats-title')).toHaveText(['Market data']);
  }

  // Requests leave in order, so once this one is out any forex, commodity or bond request
  // would already have been counted.
  const stockRequest = page.waitForRequest((request) => {
    const url = new URL(request.url());
    return url.pathname === '/api/asset-details' && url.searchParams.get('venue') === 'stocks';
  });
  await pickSymbol('Stocks', 'AAPL', /AAPL.*Apple Inc/i);
  await stockRequest;
  await expect(details.getByText('Stock key stats')).toBeVisible();

  expect(requestedVenues.filter((venue) => ['forex', 'commodities', 'bonds'].includes(venue))).toEqual([]);
});

test('market data prints the day range and volume Yahoo does not publish as dashes', async ({
  page,
}) => {
  await signInAsTestUser(page);
  await installMarketMocks(page);
  // The snapshot route's shape for these three, as live Yahoo fed it on 2026-09-27: the yield's
  // placeholder zeros and the pair's zero volume arrive as null. Registered after the suite's
  // mocks, so it wins over their AAPL-for-everything answer.
  const snapshotsByTicker: Record<string, Record<string, number | string | null>> = {
    '^TNX': {
      lastPrice: 5.184,
      priceChange: 0.022,
      priceChangePercent: 0.43,
      highPrice: null,
      lowPrice: null,
      volume: null,
      quoteVolume: null,
    },
    'EURUSD=X': {
      lastPrice: 1.1401,
      priceChange: 0.0021,
      priceChangePercent: 0.18,
      highPrice: 1.1401,
      lowPrice: 1.14,
      volume: null,
      quoteVolume: null,
    },
    'GC=F': {
      lastPrice: 4321.2,
      priceChange: 23.2,
      priceChangePercent: 0.54,
      highPrice: 4351.6,
      lowPrice: 4289.2,
      volume: 137_070,
      quoteVolume: 592_306_884,
    },
  };
  await page.route(
    (url) => url.pathname === '/api/stocks/snapshots',
    async (route) => {
      const symbols = new URL(route.request().url()).searchParams.get('symbols')?.split(',') ?? [];
      await route.fulfill({
        body: JSON.stringify({
          tickers: symbols
            .filter((symbol) => symbol in snapshotsByTicker)
            .map((symbol) => ({ symbol, session: 'closed', ...snapshotsByTicker[symbol] })),
        }),
        contentType: 'application/json',
        status: 200,
      });
    },
  );

  const details = page.locator('.wb-details');
  for (const [symbol, ticker, price, rows] of [
    // Every figure unavailable, and the label no longer repeats the ticker (`Volume (^TNX)`).
    ['BOND:^TNX', '^TNX', '5.184', [/^Day high\s*—$/, /^Day low\s*—$/, /^Volume\s*—$/]],
    // A real range, and no volume row at all: no forex instrument publishes one.
    ['FOREX:EURUSD=X', 'EURUSD', '1.14010', [/^Day high\s*1\.14010$/, /^Day low\s*1\.14000$/]],
    [
      'COMMODITY:GC=F',
      'GC=F',
      '4,321.20',
      [/^Day high\s*4,351\.60$/, /^Day low\s*4,289\.20$/, /^Volume\s*137\.07\sK$/],
    ],
  ] as const) {
    await page.goto(`/?symbol=${encodeURIComponent(symbol)}`);
    await expect(page.getByRole('button', { name: 'Symbol search' })).toContainText(ticker);
    // The price proves this symbol's snapshot has landed, so a dash below means "unavailable"
    // and not "still loading".
    await expect(details.locator('.wb-details-price')).toHaveText(price);
    await expect(details.locator('.wb-details-stat-row')).toHaveText([...rows]);
  }
});
