import { expect, test, type Locator, type Page, type Route } from '@playwright/test';

import {
  GUEST_LAYOUT_STORAGE_KEY,
  TEST_ACCOUNT_LAYOUT_STORAGE_KEY,
} from './support/chart-layout-storage';
import { signInAsTestUser } from './support/session';

/**
 * The details pane's Performance / Returns tiles (design/DESIGN.md § Symbol performance).
 *
 * `/api/asset-details` is stubbed per symbol with the payload shape the route returns, so these
 * tests prove the pane's rendering, its Price | Total switch and its pending state -- not the
 * route's arithmetic, which `tests/asset-performance.test.mts` covers. Expected strings are
 * TradingView's own for the same values (SOXX, SPY, SNDK's 1,746.78%).
 */

const MINUS = '−';

type PerformanceValues = Record<string, number | null>;

interface PerformanceFixture {
  name: string;
  exchange: string;
  performance: {
    kind: 'performance' | 'returns';
    price: PerformanceValues;
    total: PerformanceValues | null;
  };
}

const PERFORMANCE_FIXTURES: Record<string, PerformanceFixture> = {
  AAPL: {
    name: 'Apple Inc.',
    exchange: 'NASDAQ',
    performance: {
      kind: 'performance',
      price: { '1W': 0.94, '1M': 9.92, '3M': -7.97, '6M': 34.33, YTD: 9.996, '1Y': 1_746.78 },
      total: null,
    },
  },
  SOXX: {
    name: 'iShares Semiconductor ETF',
    exchange: 'NASDAQ',
    performance: {
      kind: 'returns',
      price: { '1M': 11.83, '3M': -4.78, YTD: 85.6, '1Y': 116.45, '3Y': 270.27, '5Y': 267.3 },
      total: { '1M': 8.95, '3M': -3.03, YTD: 90.49, '1Y': 114.1, '3Y': 276.34, '5Y': 275.34 },
    },
  },
  SPY: {
    name: 'SPDR S&P 500 ETF Trust',
    exchange: 'NYSE Arca',
    performance: {
      kind: 'returns',
      price: { '1M': 0.87, '3M': 5.82, YTD: 12.49, '1Y': 17.24, '3Y': 79.76, '5Y': 74.19 },
      total: { '1M': 0.26, '3M': 5.55, YTD: 14.02, '1Y': 18.51, '3Y': 87.8, '5Y': 85.83 },
    },
  },
  // An ETF the directory has no NAV total return for: no switch.
  CHIP: {
    name: 'Young Semiconductor ETF',
    exchange: 'NYSE Arca',
    performance: {
      kind: 'returns',
      price: { '1M': 1.58, '3M': 1.58, YTD: 1.58, '1Y': 1.58, '3Y': 1.58, '5Y': null },
      total: null,
    },
  },
  // An all-null payload. A real first-session listing still has YTD; TLIE below is that case.
  ADRX: {
    name: 'First Session Holdings',
    exchange: 'NASDAQ',
    performance: {
      kind: 'performance',
      price: { '1W': null, '1M': null, '3M': null, '6M': null, YTD: null, '1Y': null },
      total: null,
    },
  },
  // TradingView's TLIE: first session, YTD exactly 0 (the up/low fill behind a dash).
  TLIE: {
    name: 'First Session Income ETF',
    exchange: 'NYSE Arca',
    performance: {
      kind: 'returns',
      price: { '1M': null, '3M': null, YTD: 0, '1Y': null, '3Y': null, '5Y': null },
      total: null,
    },
  },
};

const STOCK_PERIODS = ['1W', '1M', '3M', '6M', 'YTD', '1Y'];
const FUND_PERIODS = ['1M', '3M', 'YTD', '1Y', '3Y', '5Y'];

const createMockCandles = (base: number) => {
  const start = Date.UTC(2026, 0, 1);
  return Array.from({ length: 180 }, (_unused, index) => {
    const open = base + index * 0.6;
    const close = open + (index % 2 === 0 ? 1.4 : -0.8);
    return [
      start + index * 86_400_000,
      open,
      Math.max(open, close) + 2,
      Math.min(open, close) - 2,
      close,
      950_000,
    ];
  });
};

const fulfilJson = (route: Route, body: unknown, headers?: Record<string, string>) =>
  route.fulfill({
    body: JSON.stringify(body),
    contentType: 'application/json',
    headers,
    status: 200,
  });

const buildStockDetails = (symbol: string) => ({
  assetType: 'stock',
  base: symbol,
  currency: 'USD',
  fields: {},
  symbol,
  updatedAt: Date.now(),
  ...(PERFORMANCE_FIXTURES[symbol]
    ? { performance: PERFORMANCE_FIXTURES[symbol].performance }
    : {}),
});

const CRYPTO_DETAILS = {
  assetType: 'crypto',
  base: 'BTC',
  currency: 'USD',
  fields: { marketCap: 1_290_000_000_000, volume24h: 22_060_000_000 },
  symbol: 'BTCUSDT',
  updatedAt: Date.now(),
};

/**
 * Market mocks in the shape `stock-symbols.spec.ts` uses. `holdDetails` keeps the matching
 * asset-details request open until the returned release is called, to observe the pending state.
 */
const installMocks = async (
  page: Page,
  holdDetails?: (requestUrl: URL) => boolean,
): Promise<() => void> => {
  let releaseDetails!: () => void;
  const detailsGate = new Promise<void>((resolve) => {
    releaseDetails = resolve;
  });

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
  await page.route('https://s3-symbol-logo.tradingview.com/**', (route) =>
    route.fulfill({
      body: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><circle cx="12" cy="12" r="12"/></svg>',
      contentType: 'image/svg+xml',
      status: 200,
    }),
  );

  // An empty account: the layout sync settles, so the local layout is persisted and the theme test
  // can rewrite it.
  await page.route(
    (url) => url.pathname.startsWith('/rest/v1/chart_layouts'),
    (route) => fulfilJson(route, []),
  );
  await page.route(
    (url) => url.pathname.endsWith('/tickers'),
    (route) => fulfilJson(route, { tickers: [{ symbol: 'BTCUSDT', base: 'BTC', quote: 'USDT' }] }),
  );
  await page.route(
    (url) => url.pathname === '/api/binance',
    (route) => fulfilJson(route, createMockCandles(60_000)),
  );
  await page.route(
    (url) => url.pathname === '/api/binance/ticker24',
    (route) => fulfilJson(route, { tickers: [] }),
  );
  await page.route(
    (url) => url.pathname === '/api/crypto/quotes',
    (route) => fulfilJson(route, { tickers: [] }),
  );
  await page.route(
    (url) => url.pathname === '/api/stocks',
    (route) => fulfilJson(route, createMockCandles(190), { 'x-candle-confirmed': 'true' }),
  );
  await page.route(
    (url) => url.pathname === '/api/stocks/snapshots',
    (route) => fulfilJson(route, { tickers: [] }),
  );
  await page.route(
    (url) => url.pathname === '/api/finnhub/profile',
    (route) => {
      const symbol = new URL(route.request().url()).searchParams.get('symbol') ?? '';
      const fixture = PERFORMANCE_FIXTURES[symbol];
      return fulfilJson(route, {
        profile: {
          currency: 'USD',
          exchange: fixture?.exchange ?? 'NASDAQ',
          logo: '',
          name: fixture?.name ?? symbol,
        },
      });
    },
  );

  const fulfilSearch = (route: Route) => {
    const query = new URL(route.request().url()).searchParams.get('q')?.toUpperCase() ?? '';
    const fixture = PERFORMANCE_FIXTURES[query];
    return fulfilJson(route, {
      results: fixture ? [{ symbol: query, name: fixture.name, exchange: fixture.exchange }] : [],
    });
  };
  await page.route((url) => url.pathname === '/api/stocks/search', fulfilSearch);
  await page.route((url) => url.pathname === '/api/symbols/search', fulfilSearch);

  await page.route(
    (url) => url.pathname === '/api/asset-details',
    async (route) => {
      const requestUrl = new URL(route.request().url());
      if (holdDetails?.(requestUrl)) await detailsGate;
      const symbol = requestUrl.searchParams.get('symbol') ?? '';
      await fulfilJson(route, {
        details:
          requestUrl.searchParams.get('venue') === 'stocks'
            ? buildStockDetails(symbol)
            : CRYPTO_DETAILS,
      });
    },
  );

  return releaseDetails;
};

const details = (page: Page) => page.locator('.wb-details');
const perfBlock = (page: Page) => details(page).locator('.wb-details-perf');
const perfTitle = (page: Page) => perfBlock(page).locator('.wb-details-perf-title');
const perfTiles = (page: Page) => perfBlock(page).locator('.wb-details-perf-tile');
const tileValues = (page: Page) => perfTiles(page).locator('dd');

const chooseStock = async (page: Page, symbol: string) => {
  await page.getByRole('button', { name: 'Symbol search' }).click();
  await page.getByRole('tab', { name: 'Stocks' }).click();
  await page.getByLabel('Search symbols').fill(symbol);
  await page
    .getByRole('option', {
      name: new RegExp(`${symbol}.*${PERFORMANCE_FIXTURES[symbol].name}`, 'i'),
    })
    .click();
  await expect(page.getByRole('button', { name: 'Symbol search' })).toContainText(symbol);
};

/**
 * Each tile's box relative to the grid, where its value and label start inside it, and where the
 * grid and the head sit inside the block.
 */
const readTileGeometry = (grid: Locator) =>
  grid.evaluate((element) => {
    const origin = element.getBoundingClientRect();
    const block = element.closest('.wb-details-perf')!;
    return {
      columns: getComputedStyle(element).gridTemplateColumns.split(' ').length,
      gridTop: origin.y - block.getBoundingClientRect().y,
      headHeight: block.querySelector('.wb-details-perf-head')!.getBoundingClientRect().height,
      tiles: Array.from(element.children, (tile) => {
        const box = tile.getBoundingClientRect();
        const value = tile.querySelector('dd')?.getBoundingClientRect();
        const label = tile.querySelector('dt')?.getBoundingClientRect();
        return {
          x: box.x - origin.x,
          y: box.y - origin.y,
          width: box.width,
          height: box.height,
          valueTop: value ? value.y - box.y : null,
          labelTop: label ? label.y - box.y : null,
        };
      }),
    };
  });

const expectTradingViewGrid = async (grid: Locator) => {
  const geometry = await readTileGeometry(grid);
  const { columns, tiles } = geometry;
  expect(columns).toBe(3);
  expect(tiles).toHaveLength(6);
  for (const tile of tiles) expect(tile.height).toBeCloseTo(40, 1);
  // Three per row, 8px column gaps, the second row 8px under the first.
  expect(tiles[1].y).toBeCloseTo(tiles[0].y, 1);
  expect(tiles[2].y).toBeCloseTo(tiles[0].y, 1);
  expect(tiles[3].y - tiles[0].y).toBeCloseTo(48, 1);
  expect(tiles[3].x).toBeCloseTo(tiles[0].x, 1);
  expect(tiles[1].x - (tiles[0].x + tiles[0].width)).toBeCloseTo(8, 1);
  expect(tiles[2].x - (tiles[1].x + tiles[1].width)).toBeCloseTo(8, 1);
  return geometry;
};

test.beforeEach(async ({ page }) => {
  await signInAsTestUser(page);
});

test('a stock gets Performance: six tiles in TradingView order, strings and geometry', async ({
  page,
}) => {
  await installMocks(page);
  await page.goto('/?symbol=STOCK:AAPL');

  await expect(perfTitle(page)).toHaveText('Performance');
  // The DOM text is sentence case; the section band uppercases it.
  await expect(perfBlock(page).locator('.wb-details-perf-head')).toHaveCSS(
    'text-transform',
    'uppercase',
  );
  await expect(perfBlock(page)).toHaveAttribute('role', 'group');
  await expect(details(page).getByRole('group', { name: /performance/i })).toHaveCount(1);
  await expect(perfTiles(page).locator('dt')).toHaveText(STOCK_PERIODS);
  await expect(tileValues(page)).toHaveText([
    '0.94%',
    '9.92%',
    `${MINUS}7.97%`,
    '34.33%',
    '10.00%',
    '1,746.78%',
  ]);
  // Fill from the raw value: 9.996 prints 10.00% but stays medium.
  const tints = await perfTiles(page).evaluateAll((tiles) =>
    tiles.map((tile) => `${tile.getAttribute('data-tone')}/${tile.getAttribute('data-level')}`),
  );
  expect(tints).toEqual(['up/low', 'up/medium', 'down/medium', 'up/high', 'up/medium', 'up/high']);
  await expect(perfBlock(page).getByRole('radiogroup')).toHaveCount(0);
  // A readout, like TradingView's: no tooltips, nothing focusable.
  await expect(perfTiles(page).locator('[title], button, a, [tabindex]')).toHaveCount(0);

  const { tiles } = await expectTradingViewGrid(perfBlock(page).locator('.wb-details-perf-tiles'));
  expect(tiles[0].valueTop).toBeCloseTo(4, 0);
  expect(tiles[0].labelTop).toBeCloseTo(22, 0);
  // No value may overflow its tile at the default widget width.
  const clipped = await tileValues(page).evaluateAll(
    (values) => values.filter((value) => value.scrollWidth > value.clientWidth + 0.5).length,
  );
  expect(clipped).toBe(0);
});

test('an ETF gets Returns with a Price | Total switch that resets on every symbol change', async ({
  page,
}) => {
  await installMocks(page);
  await page.goto('/?symbol=STOCK:SOXX');

  const priceRadio = perfBlock(page).getByRole('radio', { name: 'Price' });
  const totalRadio = perfBlock(page).getByRole('radio', { name: 'Total' });
  const soxxPrice = ['11.83%', `${MINUS}4.78%`, '85.60%', '116.45%', '270.27%', '267.30%'];
  const soxxTotal = ['8.95%', `${MINUS}3.03%`, '90.49%', '114.10%', '276.34%', '275.34%'];

  await expect(perfTitle(page)).toHaveText('Returns');
  await expect(perfTiles(page).locator('dt')).toHaveText(FUND_PERIODS);
  await expect(perfBlock(page).getByRole('radiogroup', { name: 'Return basis' })).toBeVisible();
  await expect(priceRadio).toBeChecked();
  await expect(priceRadio).toHaveAttribute('tabindex', '0');
  await expect(totalRadio).toHaveAttribute('tabindex', '-1');
  await expect(tileValues(page)).toHaveText(soxxPrice);
  await expectTradingViewGrid(perfBlock(page).locator('.wb-details-perf-tiles'));

  await totalRadio.click();
  await expect(totalRadio).toBeChecked();
  await expect(totalRadio).toBeFocused();
  await expect(tileValues(page)).toHaveText(soxxTotal);
  // 8.95 on the Total basis drops the 1M tile from high to medium.
  await expect(perfTiles(page).first()).toHaveAttribute('data-level', 'medium');

  // Arrow keys move the choice and the focus together, wrapping at both ends.
  await page.keyboard.press('ArrowRight');
  await expect(priceRadio).toBeChecked();
  await expect(priceRadio).toBeFocused();
  await expect(tileValues(page)).toHaveText(soxxPrice);
  await page.keyboard.press('ArrowLeft');
  await expect(totalRadio).toBeChecked();
  await expect(totalRadio).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(priceRadio).toBeChecked();
  await page.keyboard.press('ArrowUp');
  await expect(totalRadio).toBeChecked();
  await expect(totalRadio).toHaveAttribute('tabindex', '0');
  await expect(priceRadio).toHaveAttribute('tabindex', '-1');
  // Space and Enter select through the native button, once.
  await priceRadio.focus();
  await page.keyboard.press('Space');
  await expect(priceRadio).toBeChecked();
  await totalRadio.focus();
  await page.keyboard.press('Enter');
  await expect(totalRadio).toBeChecked();
  await expect(tileValues(page)).toHaveText(soxxTotal);

  await chooseStock(page, 'SPY');
  await expect(perfTitle(page)).toHaveText('Returns');
  await expect(priceRadio).toBeChecked();
  await expect(tileValues(page)).toHaveText([
    '0.87%',
    '5.82%',
    '12.49%',
    '17.24%',
    '79.76%',
    '74.19%',
  ]);

  // SPY's first visit unmounts the block while its details load, so the step above resets with or
  // without the key. Between two cached symbols the block stays mounted: leave SPY on Total and go
  // back to SOXX, whose details are cached. Only the `key={activeSymbol}` remount gives Price here.
  await totalRadio.click();
  await expect(totalRadio).toBeChecked();
  await expect(tileValues(page)).toHaveText([
    '0.26%',
    '5.55%',
    '14.02%',
    '18.51%',
    '87.80%',
    '85.83%',
  ]);
  await chooseStock(page, 'SOXX');
  await expect(perfTitle(page)).toHaveText('Returns');
  await expect(priceRadio).toBeChecked();
  await expect(tileValues(page)).toHaveText(soxxPrice);
});

test('an ETF without total-return values has no switch', async ({ page }) => {
  await installMocks(page);
  await page.goto('/?symbol=STOCK:CHIP');

  await expect(perfTitle(page)).toHaveText('Returns');
  await expect(perfBlock(page).getByRole('radiogroup')).toHaveCount(0);
  await expect(perfBlock(page).getByRole('radio')).toHaveCount(0);
  await expect(perfTiles(page).locator('dt')).toHaveText(FUND_PERIODS);
  await expect(perfTiles(page).locator('dd:not([data-empty])')).toHaveText([
    '1.58%',
    '1.58%',
    '1.58%',
    '1.58%',
    '1.58%',
  ]);
  await expect(
    perfTiles(page).last().locator('dd[data-empty="true"] > [aria-hidden="true"]'),
  ).toHaveText(MINUS);
});

test('an all-null result still draws the block, over six dashes', async ({ page }) => {
  await installMocks(page);
  await page.goto('/?symbol=STOCK:ADRX');

  await expect(perfTitle(page)).toHaveText('Performance');
  await expect(perfTiles(page).locator('dt')).toHaveText(STOCK_PERIODS);
  await expect(perfTiles(page).locator('dd[data-empty="true"]')).toHaveCount(6);
  // U+2212, not the em dash the stat rows print, and never read out as "minus".
  await expect(perfTiles(page).locator('dd > [aria-hidden="true"]')).toHaveText(
    Array(6).fill(MINUS),
  );
  await expect(perfTiles(page).locator('dd > .sr-only')).toHaveText(Array(6).fill('no data'));
  await expect(perfTiles(page).and(page.locator('[data-tone]'))).toHaveCount(0);
  await expectTradingViewGrid(perfBlock(page).locator('.wb-details-perf-tiles'));

  // TLIE: five nulls and an exact zero, which keeps the up/low fill behind its dash.
  await chooseStock(page, 'TLIE');
  await expect(perfTitle(page)).toHaveText('Returns');
  await expect(perfTiles(page).locator('dd > [aria-hidden="true"]')).toHaveText(
    Array(6).fill(MINUS),
  );
  await expect(perfTiles(page).locator('dd > .sr-only')).toHaveText([
    'no data',
    'no data',
    '0.00%',
    'no data',
    'no data',
    'no data',
  ]);
  const ytd = perfTiles(page).nth(2);
  await expect(ytd).toHaveAttribute('data-tone', 'up');
  await expect(ytd).toHaveAttribute('data-level', 'low');
  await expect(perfTiles(page).and(page.locator('[data-tone]'))).toHaveCount(1);
});

test('pending details draw six tile-shaped skeletons, then the block lands in place', async ({
  page,
}) => {
  const releaseDetails = await installMocks(
    page,
    (requestUrl) =>
      requestUrl.searchParams.get('venue') === 'stocks' &&
      requestUrl.searchParams.get('symbol') === 'AAPL',
  );
  await page.goto('/?symbol=STOCK:AAPL');

  const pending = perfBlock(page);
  await expect(pending).toHaveAttribute('aria-busy', 'true');
  // No group role: its label would be a skeleton, so the group would have no name.
  await expect(pending).not.toHaveAttribute('role', 'group');
  await expect(pending.locator('.wb-details-perf-title > .skeleton')).toHaveCount(1);
  await expect(pending.locator('.wb-details-perf-tiles')).toHaveAttribute('aria-hidden', 'true');
  await expect(pending.locator('.wb-details-perf-tiles > .skeleton')).toHaveCount(6);
  await expect(pending.getByRole('radiogroup')).toHaveCount(0);
  await expect(pending.locator('dt, dd')).toHaveCount(0);
  const skeletonGrid = await expectTradingViewGrid(pending.locator('.wb-details-perf-tiles'));

  releaseDetails();
  await expect(perfTitle(page)).toHaveText('Performance');
  await expect(perfBlock(page)).not.toHaveAttribute('aria-busy', 'true');
  await expect(perfBlock(page).locator('.skeleton')).toHaveCount(0);
  const landed = await expectTradingViewGrid(perfBlock(page).locator('.wb-details-perf-tiles'));
  // Nothing moves when the values land: the head keeps its 28.72px line box with a title pill in
  // it, so the grid starts at the same offset inside the block and every tile keeps its box.
  expect(skeletonGrid.headHeight).toBeCloseTo(28.72, 1);
  expect(landed.headHeight).toBeCloseTo(skeletonGrid.headHeight, 1);
  expect(landed.gridTop).toBeCloseTo(skeletonGrid.gridTop, 1);
  for (const [index, tile] of landed.tiles.entries()) {
    expect(tile.x).toBeCloseTo(skeletonGrid.tiles[index].x, 1);
    expect(tile.y).toBeCloseTo(skeletonGrid.tiles[index].y, 1);
    expect(tile.width).toBeCloseTo(skeletonGrid.tiles[index].width, 1);
  }
});

test('a crypto symbol has no block, not even while its details are pending', async ({ page }) => {
  const releaseDetails = await installMocks(
    page,
    (requestUrl) => requestUrl.searchParams.get('venue') !== 'stocks',
  );
  await page.goto('/');

  // The sector line's skeleton is the proof the crypto details request is still out.
  await expect(details(page).locator('.wb-details-sector .skeleton')).toBeVisible();
  await expect(perfBlock(page)).toHaveCount(0);

  releaseDetails();
  await expect(details(page).getByText('Crypto key stats')).toBeVisible();
  await expect(details(page).locator('.wb-details-sector')).toHaveText('Crypto · Spot');
  await expect(perfBlock(page)).toHaveCount(0);
});

/** `rgb()` / `rgba()` / `color(srgb …)` as 0-255 channels plus alpha. */
const parseCssColor = (value: string) => {
  const srgb = value.match(/^color\(srgb ([\d.]+) ([\d.]+) ([\d.]+)(?: \/ ([\d.]+))?\)$/);
  if (srgb) {
    const [r, g, b] = srgb.slice(1, 4).map((channel) => Number(channel) * 255);
    return { r, g, b, a: srgb[4] === undefined ? 1 : Number(srgb[4]) };
  }
  const rgb = value.match(/^rgba?\(([\d.]+), ([\d.]+), ([\d.]+)(?:, ([\d.]+))?\)$/);
  if (!rgb) throw new Error(`Unparsed colour: ${value}`);
  const [r, g, b] = rgb.slice(1, 4).map(Number);
  return { r, g, b, a: rgb[4] === undefined ? 1 : Number(rgb[4]) };
};

const hex = (value: string, alpha = 1) => ({
  r: Number.parseInt(value.slice(1, 3), 16),
  g: Number.parseInt(value.slice(3, 5), 16),
  b: Number.parseInt(value.slice(5, 7), 16),
  a: alpha,
});

test('inks resolve to TradingView in light and to the app tokens in dark', async ({ page }) => {
  await installMocks(page);
  await page.goto('/?symbol=STOCK:SOXX');
  await expect(perfTitle(page)).toHaveText('Returns');
  await expect
    .poll(() =>
      page.evaluate(
        (keys) => {
          return keys.some((key) => {
            const snapshot = JSON.parse(localStorage.getItem(key) ?? '{}');
            return Array.isArray(snapshot.layouts) && snapshot.layouts.length > 0;
          });
        },
        [GUEST_LAYOUT_STORAGE_KEY, TEST_ACCOUNT_LAYOUT_STORAGE_KEY],
      ),
    )
    .toBe(true);

  const readInks = () =>
    perfBlock(page).evaluate((block) => {
      const tiles = Array.from(block.querySelectorAll('.wb-details-perf-tile'));
      const style = (element: Element | null | undefined) => getComputedStyle(element as Element);
      return {
        upValue: style(tiles[0]?.querySelector('dd')).color,
        downValue: style(tiles[1]?.querySelector('dd')).color,
        upHighFill: style(tiles[0]).backgroundColor,
        downLowFill: style(tiles[1]).backgroundColor,
        label: style(tiles[0]?.querySelector('dt')).color,
        checked: style(block.querySelector('[role="radio"][aria-checked="true"]')).color,
        checkedLine: style(block.querySelector('[role="radio"][aria-checked="true"]'))
          .borderBottomColor,
        rest: style(block.querySelector('[role="radio"][aria-checked="false"]')).color,
      };
    });

  const inks: Record<string, Awaited<ReturnType<typeof readInks>>> = {};
  for (const theme of ['light', 'dark'] as const) {
    await page.evaluate(
      ({ keys, nextTheme }) => {
        for (const key of keys) {
          const snapshot = JSON.parse(localStorage.getItem(key) ?? '{}') as {
            layouts?: Array<{ theme: string }>;
          };
          if (!Array.isArray(snapshot.layouts)) continue;
          for (const layout of snapshot.layouts) layout.theme = nextTheme;
          localStorage.setItem(key, JSON.stringify(snapshot));
        }
      },
      { keys: [GUEST_LAYOUT_STORAGE_KEY, TEST_ACCOUNT_LAYOUT_STORAGE_KEY], nextTheme: theme },
    );
    await page.reload();
    await expect(page.locator('.chart-terminal')).toHaveAttribute('data-theme', theme);
    await expect(perfTitle(page)).toHaveText('Returns');
    inks[theme] = await readInks();
  }

  const expected = {
    // TradingView's measured light palette (research, § 8).
    light: {
      upValue: hex('#089981'),
      downValue: hex('#f23645'),
      upHighFill: hex('#22ab94', 0.3),
      downLowFill: hex('#f7525f', 0.1),
      label: hex('#0f0f0f'),
      checked: hex('#2962ff'),
      checkedLine: hex('#2962ff'),
      rest: hex('#0f0f0f'),
    },
    // The app's dark tokens, on the 8/16/24% ladder.
    dark: {
      upValue: hex('#c2ef4e'),
      downValue: hex('#fa7faa'),
      upHighFill: hex('#c2ef4e', 0.24),
      downLowFill: hex('#fa7faa', 0.08),
      label: hex('#fffaff'),
      checked: hex('#fffaff'),
      checkedLine: hex('#c2ef4e'),
      rest: hex('#bdb8c0'),
    },
  };
  for (const theme of ['light', 'dark'] as const) {
    for (const [role, want] of Object.entries(expected[theme])) {
      const got = parseCssColor(inks[theme][role as keyof (typeof inks)[typeof theme]]);
      expect.soft(Math.abs(got.r - want.r), `${theme} ${role} red`).toBeLessThanOrEqual(1);
      expect.soft(Math.abs(got.g - want.g), `${theme} ${role} green`).toBeLessThanOrEqual(1);
      expect.soft(Math.abs(got.b - want.b), `${theme} ${role} blue`).toBeLessThanOrEqual(1);
      expect.soft(got.a, `${theme} ${role} alpha`).toBeCloseTo(want.a, 2);
    }
  }
});
