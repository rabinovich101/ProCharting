import { expect, test, type Page, type Response } from '@playwright/test';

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
  getEarningsEvents: (_requestUrl: URL) => unknown[] = () => [],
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
          ? [{ symbol: 'BTCUSDT', base: 'BTC', quote: 'USDT' }]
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
      const details =
        venue === 'stocks'
          ? {
              assetType: 'stock',
              base: 'AAPL',
              currency: 'USD',
              fields: {
                marketCap: 4_640_000_000_000,
                peRatioTtm: 38.25,
                epsTtm: 8.3,
                dividendYield: 0.34,
                beta: 1.25,
                fiftyTwoWeekHigh: 315.47,
                fiftyTwoWeekLow: 169.21,
                sharesOutstanding: 14_670_000_000,
              },
              symbol: 'AAPL',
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

  await page.route(
    (url) => url.pathname === '/api/stocks/earnings',
    async (route) => {
      const requestUrl = new URL(route.request().url());
      await route.fulfill({
        body: JSON.stringify({ events: getEarningsEvents(requestUrl) }),
        contentType: 'application/json',
        status: 200,
      });
    },
  );

  await page.route(
    (url) => url.pathname === '/api/stocks/search',
    async (route) => {
      const query = new URL(route.request().url()).searchParams.get('q')?.toLowerCase();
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

      await route.fulfill({
        body: JSON.stringify({ results }),
        contentType: 'application/json',
        status: 200,
      });
    },
  );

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
  await page.evaluate((restoredSymbol) => {
    const rawLayouts = window.localStorage.getItem('procharting.chartLayouts');
    const layouts = rawLayouts ? JSON.parse(rawLayouts) : [];
    const activeLayoutId = window.localStorage.getItem('procharting.activeChartLayoutId');
    const layout = Array.isArray(layouts)
      ? layouts.find((item: { id?: string }) => item.id === activeLayoutId) ?? layouts[0]
      : null;
    if (!layout?.panes?.[0]) throw new Error('Expected a seeded chart layout.');

    layout.panes[0].symbol = `STOCK:${restoredSymbol}`;
    window.localStorage.setItem('procharting.chartLayouts', JSON.stringify(layouts));
    window.localStorage.setItem('procharting.activeChartLayoutId', layout.id);
  }, symbol);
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
  await expect(page.getByText('Sign up to use watchlists.')).toBeVisible();
});

test('stock earnings markers cross TradingView two-pixel zoom boundary', async ({ page }) => {
  const start = Date.UTC(2023, 0, 2);
  const candles = Array.from({ length: 480 }, (_unused, index) => {
    const open = 80 + index * 0.04;
    const close = open + (index % 2 === 0 ? 0.8 : -0.5);
    return [
      start + index * 86_400_000,
      open,
      Math.max(open, close) + 1,
      Math.min(open, close) - 1,
      close,
      900_000 + index * 100,
    ];
  });
  const eventDate = new Date(candles[400]![0]!).toISOString().slice(0, 10);
  const eventYear = Number(eventDate.slice(0, 4));

  await installMarketMocks(
    page,
    () => candles,
    () => [
      {
        id: `AAPL:${eventDate}:${eventYear}:1`,
        symbol: 'AAPL',
        date: eventDate,
        hour: 'amc',
        epsActual: 1.25,
        epsEstimate: 1.1,
        revenueActual: 1_250_000_000,
        revenueEstimate: 1_180_000_000,
        year: eventYear,
        quarter: 1,
      },
    ],
  );
  await page.goto('/');
  await expect(page.getByRole('button', { name: 'Show widget bar' })).toBeVisible();

  await page.getByRole('button', { name: 'Symbol search' }).click();
  await page.getByRole('tab', { name: 'Stocks' }).click();
  await page.getByLabel('Search symbols').fill('AAPL');
  await page.getByRole('option', { name: /AAPL.*Apple Inc/i }).click();

  const markerLayer = page.locator('[data-earnings-markers="true"]');
  const marker = page.locator('[data-earnings-marker="true"]');
  await expect(markerLayer).toHaveAttribute('data-markers-visible', 'true');
  expect(Number(await markerLayer.getAttribute('data-bar-spacing'))).toBeGreaterThan(2);
  await expect(marker).toHaveCount(1);
  await expect(marker).toHaveAttribute('data-event-state', 'positive');

  const [markerBox, priceRowBox] = await Promise.all([
    marker.boundingBox(),
    page.locator('.chart-price-pane-row').first().boundingBox(),
  ]);
  expect(markerBox).not.toBeNull();
  expect(priceRowBox).not.toBeNull();
  expect(markerBox!.width).toBe(22);
  expect(markerBox!.height).toBe(22);
  const plotBottom = Number(await markerLayer.getAttribute('data-plot-bottom'));
  expect(
    Math.abs(markerBox!.y + markerBox!.height - (priceRowBox!.y + plotBottom - 2)),
  ).toBeLessThanOrEqual(1);

  await marker.focus();
  await expect(marker).toBeFocused();
  await expect(marker).toHaveAttribute('aria-expanded', 'true');
  const tooltip = page.getByRole('tooltip');
  await expect(tooltip).toBeVisible();
  await expect(tooltip).toContainText('Earnings & Revenue');
  await expect(tooltip).toContainText('After market close');
  await expect(tooltip).toContainText('EPS');
  await expect(tooltip).toContainText('Revenue');
  await expect(tooltip).toContainText('1.25');
  await page.keyboard.press('Escape');
  await expect(tooltip).toHaveCount(0);

  await marker.click();
  await expect(tooltip).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(tooltip).toHaveCount(0);

  const navigationToolbar = page.getByRole('toolbar', { name: /Chart navigation for pane/ });
  const initialSpacing = Number(await markerLayer.getAttribute('data-bar-spacing'));
  await navigationToolbar.getByRole('button', { name: 'Zoom out' }).click({ force: true });
  await expect(markerLayer).toHaveAttribute('data-markers-visible', 'false');
  const hiddenSpacing = Number(await markerLayer.getAttribute('data-bar-spacing'));

  expect(initialSpacing).toBeGreaterThanOrEqual(2);
  expect(hiddenSpacing).toBeLessThan(2);
  await expect(marker).toHaveCount(0);

  await navigationToolbar.getByRole('button', { name: 'Zoom in' }).click({ force: true });
  await expect(markerLayer).toHaveAttribute('data-markers-visible', 'true');
  expect(Number(await markerLayer.getAttribute('data-bar-spacing'))).toBeGreaterThanOrEqual(2);
  await expect(marker).toHaveCount(1);

  const markerWheelBox = await marker.boundingBox();
  expect(markerWheelBox).not.toBeNull();
  await page.mouse.move(
    markerWheelBox!.x + markerWheelBox!.width * 0.5,
    markerWheelBox!.y + markerWheelBox!.height * 0.5,
  );
  const spacingBeforeWheel = Number(await markerLayer.getAttribute('data-bar-spacing'));
  await page.mouse.wheel(0, 1_000);
  await expect
    .poll(async () => Number(await markerLayer.getAttribute('data-bar-spacing')))
    .not.toBe(spacingBeforeWheel);
  await expect(markerLayer).toHaveAttribute('data-markers-visible', 'false');
  await expect(marker).toHaveCount(0);

  await page.mouse.wheel(0, -1_000);
  await expect(markerLayer).toHaveAttribute('data-markers-visible', 'true');
  await expect(marker).toHaveCount(1);

  const plotBottomBeforeResize = Number(await markerLayer.getAttribute('data-plot-bottom'));
  const viewport = page.viewportSize();
  expect(viewport).not.toBeNull();
  await page.setViewportSize({
    width: viewport!.width + 160,
    height: viewport!.height + 100,
  });
  await expect
    .poll(async () => Number(await markerLayer.getAttribute('data-plot-bottom')))
    .not.toBe(plotBottomBeforeResize);
  const [resizedMarkerBox, resizedPriceRowBox] = await Promise.all([
    marker.boundingBox(),
    page.locator('.chart-price-pane-row').first().boundingBox(),
  ]);
  expect(resizedMarkerBox).not.toBeNull();
  expect(resizedPriceRowBox).not.toBeNull();
  expect(resizedMarkerBox!.width).toBe(22);
  expect(resizedMarkerBox!.height).toBe(22);
  const resizedPlotBottom = Number(await markerLayer.getAttribute('data-plot-bottom'));
  expect(
    Math.abs(
      resizedMarkerBox!.y +
        resizedMarkerBox!.height -
        (resizedPriceRowBox!.y + resizedPlotBottom - 2),
    ),
  ).toBeLessThanOrEqual(1);
});

test('authenticated stock details use stock-specific key stats', async ({ page }) => {
  await signInAsTestUser(page);
  await installMarketMocks(page);
  await page.goto('/');

  await page.getByRole('button', { name: 'Symbol search' }).click();
  await page.getByRole('tab', { name: 'Stocks' }).click();
  await page.getByLabel('Search symbols').fill('AAPL');
  await page.getByRole('option', { name: /AAPL.*Apple Inc/i }).click();

  await expect(page.getByText('Stocks · Equity')).toBeVisible();
  await expect(page.getByText('Stock key stats')).toBeVisible();
  await expect(page.getByText('Market capitalization')).toBeVisible();
  await expect(page.getByText('4.64 T USD')).toBeVisible();
  await expect(page.getByText('P/E ratio (TTM)')).toBeVisible();
  await expect(page.getByText('38.25', { exact: true })).toBeVisible();
  await expect(page.getByText('Day high')).toBeVisible();
  await expect(page.getByText('Volume (shares)')).toBeVisible();
  await expect(page.getByText('Dollar volume')).toHaveCount(0);
});

test('loads complete paginated 30-minute stock history beyond Yahoo intraday range', async ({
  page,
}) => {
  const start = Date.UTC(2025, 0, 1);
  const completeHistory = Array.from({ length: 4200 }, (_unused, index) => {
    const open = 180 + index * 0.01;
    return [start + index * 30 * 60 * 1000, open, open + 1, open - 1, open + 0.5, 1000 + index];
  });
  const historyRequests: Array<{ count: number; endTime: string | null }> = [];

  await signInAsTestUser(page);
  await installMarketMocks(page, (requestUrl) => {
    if (requestUrl.searchParams.get('interval') !== '30m') return createMockCandles();

    const limit = Number(requestUrl.searchParams.get('limit') ?? '1000');
    const endTime = requestUrl.searchParams.get('endTime');
    const endTimestamp = endTime ? Number(endTime) : Number.POSITIVE_INFINITY;
    const candles = completeHistory
      .filter((candle) => Number(candle[0]) <= endTimestamp)
      .slice(-limit);
    historyRequests.push({ count: candles.length, endTime });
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
  await expect.poll(() => historyRequests.at(-1)?.count).toBe(0);
  expect(historyRequests.map((request) => request.count)).toEqual([1000, 1000, 1000, 1000, 200, 0]);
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
