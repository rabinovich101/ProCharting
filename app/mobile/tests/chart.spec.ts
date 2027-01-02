import { expect, test } from '@playwright/test';
import type { Locator, Page, Route } from '@playwright/test';

import { routeAssetDetails } from './asset-details-route';
import { installMocks, openSymbol as openAccountSymbol } from './financials-route';
import { waitForSlideIn } from './modal-slide';
import { routeTickers } from './ticker-route';

const HISTORY = /\/api\/(stocks|binance)\?/;

function dailyCandles(count: number, start = 200): number[][] {
  return Array.from({ length: count }, (_entry, index) => {
    const open = start + index;
    return [1_767_225_600_000 + index * 86_400_000, open, open + 2, open - 2, open + 1, 1000];
  });
}

async function stubQuotes(page: Page): Promise<void> {
  await page.route('**/api/auth/config', (route) =>
    route.fulfill({
      json: {
        url: 'https://tradingvoo.com',
        publishableKey: 'sb_publishable_native_e2e_key',
      },
    }),
  );
  await page.route('**/api/stocks/snapshots?**', (route) => {
    const symbols = new URL(route.request().url()).searchParams.get('symbols')?.split(',') ?? [];
    return route.fulfill({
      json: {
        tickers: symbols.map((symbol) => ({
          symbol,
          lastPrice: 212.34,
          priceChange: -1.25,
          priceChangePercent: -0.59,
          session: 'closed',
        })),
      },
    });
  });
  await page.route('**/api/binance/ticker24?**', (route) =>
    route.fulfill({ json: { tickers: [] } }),
  );
  await page.route('**/api/symbols/search?**', (route) =>
    route.fulfill({
      json: {
        results: [
          { symbol: 'BABA', name: 'Alibaba Group Holding Limited', exchange: 'NYSE', kind: 'stock' },
          { symbol: 'SHOP', name: 'Shopify Inc.', exchange: 'NASDAQ', kind: 'stock' },
          { symbol: '^GSPC', name: 'S&P 500', exchange: 'SNP', kind: 'index' },
        ],
        source: 'directory',
      },
    }),
  );
  await page.route('**/api/binance/tickers', (route) =>
    route.fulfill({
      json: {
        tickers: [
          { symbol: 'BABYUSDT', base: 'BABY', quote: 'USDT' },
          { symbol: 'BTCUSDT', base: 'BTC', quote: 'USDT' },
        ],
      },
    }),
  );
  await routeAssetDetails(page);
  await routeTickers(page);
}

/**
 * The plot settles under the tab row only once `/api/asset-details` has named the tabs (the row's
 * 8 + 44 and the 16 under it move the plot down); waiting for the row keeps every box read after.
 */
async function openSymbol(page: Page): Promise<void> {
  await page.goto('/');
  await page.getByRole('button', { name: /^AAPL,/ }).click();
  await waitForSlideIn(page.getByTestId('symbol-screen'));
  await expect(page.getByTestId('symbol-tab-overview')).toBeVisible();
}

async function openChart(page: Page): Promise<void> {
  await openSymbol(page);
  await page.getByTestId('symbol-expand').click();
  await expect(page.getByTestId('chart-screen')).toBeVisible();
}

/**
 * The screens slide in, so a box read the moment a plot exists still moves for a few
 * frames; a press aimed with it lands under the plot once it settles. Wait for two equal reads.
 */
async function settledBox(locator: Locator): Promise<{ x: number; y: number; width: number; height: number }> {
  let previous = await locator.boundingBox();
  for (let attempt = 0; attempt < 40; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 50));
    const next = await locator.boundingBox();
    if (previous && next && previous.x === next.x && previous.y === next.y && previous.height === next.height) {
      return next;
    }
    previous = next;
  }
  throw new Error('plot never settled');
}

test.beforeEach(({ page }) => stubQuotes(page));

test('a tapped ticker opens its symbol page: quote, range return, previous close and candles', async ({
  page,
}) => {
  const requests: URL[] = [];
  await page.route(HISTORY, (route) => {
    requests.push(new URL(route.request().url()));
    return route.fulfill({ json: dailyCandles(66) });
  });
  await openSymbol(page);

  const screen = page.getByTestId('symbol-screen');
  await expect(page.getByTestId('symbol-name')).toHaveText('Apple Inc.');
  await expect(page.getByTestId('symbol-ticker')).toHaveText('AAPL');
  await expect(screen.getByText('Stock', { exact: true })).toBeVisible();
  await expect(screen.getByRole('img', { name: 'Market closed' })).toBeVisible();
  await expect(page.getByTestId('symbol-price')).toHaveText('212.34');
  await expect(screen.getByText('USD', { exact: true })).toBeVisible();
  await expect(page.getByTestId('symbol-change')).toHaveText(/1\.25.*0\.59%/);
  await expect(screen.getByText('today', { exact: true })).toBeVisible();
  // 3M of daily candles is the opening range, 66 bars for a stock.
  expect(requests).toHaveLength(1);
  expect(requests[0]?.searchParams.get('symbol')).toBe('AAPL');
  expect(requests[0]?.searchParams.get('interval')).toBe('1d');
  expect(requests[0]?.searchParams.get('limit')).toBe('66');
  // The range return is the drawn series: first open 200 to last close 266.
  await expect(page.getByTestId('symbol-range-return')).toHaveText('+66.00 +33.00%');
  await expect(screen.getByText('past 3 months', { exact: true })).toBeVisible();

  const chart = page.getByTestId('symbol-chart');
  await expect(chart).toBeVisible();
  await expect(page.getByTestId('chart-message')).toHaveCount(0);
  // One body and one wick per candle, five grid lines, the previous-close rule (213.59
  // sits inside 198..268), and nine axis labels.
  await expect(chart.locator('svg rect')).toHaveCount(66);
  await expect(chart.locator('svg line')).toHaveCount(66 + 5 + 1);
  await expect(chart.locator('svg text')).toHaveCount(9);
  await expect(page.getByRole('radio', { name: '3M' })).toHaveAttribute('aria-checked', 'true');
});

test('a stock opens on Overview under its Overview | Financials row and asks no financials until Financials opens', async ({
  page,
}) => {
  // Signed in: signed out, the page never asks /api/financials, so a zero there proves nothing.
  const log = await installMocks(page);
  await openAccountSymbol(page, 'AAOI');
  const overview = page.getByTestId('symbol-tab-overview');
  const financials = page.getByTestId('symbol-tab-financials');
  await expect(overview).toHaveText('Overview');
  await expect(financials).toHaveText('Financials');
  await expect(page.getByTestId('symbol-tab-profile')).toHaveCount(0);
  await expect(page.getByTestId('symbol-tab-holdings')).toHaveCount(0);
  // Overview is open: the plot, not the scrolling page the other tabs share.
  const chart = page.getByTestId('symbol-chart');
  await expect(chart.locator('svg rect')).toHaveCount(22);
  await expect(page.getByTestId('symbol-page-scroll')).toHaveCount(0);
  expect(log.assetDetails).toContain('AAOI');
  // The plot starts 16 under the tab row's track.
  const tab = await settledBox(overview);
  const plot = await settledBox(chart);
  expect(Math.round(plot.y - (tab.y + tab.height))).toBe(16);
  expect(log.financials).toEqual([]);

  // The count sees the tab's request: opening Financials asks once.
  await financials.click();
  await expect(page.getByTestId('symbol-page-scroll')).toBeVisible();
  await expect.poll(() => log.financials).toEqual(['STOCK:AAOI']);
});

test('every range asks for its own interval and bar count', async ({ page }) => {
  const requests: URL[] = [];
  await page.route(HISTORY, (route) => {
    requests.push(new URL(route.request().url()));
    return route.fulfill({ json: dailyCandles(12) });
  });
  await openSymbol(page);
  await expect(page.getByTestId('symbol-chart').locator('svg rect')).toHaveCount(12);

  const expected = [
    ['1D', '5m', '78'],
    ['5D', '30m', '65'],
    ['1M', '1d', '22'],
    ['1Y', '1d', '252'],
    ['5Y', '1w', '260'],
    ['All', '1M', '240'],
  ] as const;
  for (const [id, interval, limit] of expected) {
    await page.getByRole('radio', { name: id, exact: true }).click();
    await expect.poll(() => requests.at(-1)?.searchParams.get('interval')).toBe(interval);
    expect(requests.at(-1)?.searchParams.get('limit')).toBe(limit);
    await expect(page.getByRole('radio', { name: id, exact: true })).toHaveAttribute(
      'aria-checked',
      'true',
    );
  }
  // 1D has nothing to say beyond the quote; the range line leaves.
  await page.getByRole('radio', { name: '1D', exact: true }).click();
  await expect(page.getByTestId('symbol-range-return')).toHaveCount(0);
  await page.getByRole('radio', { name: 'YTD', exact: true }).click();
  await expect.poll(() => requests.at(-1)?.searchParams.get('interval')).toBe('1d');
  expect(Number(requests.at(-1)?.searchParams.get('limit'))).toBeGreaterThan(1);
  await expect(page.getByTestId('symbol-chart').locator('svg rect')).toHaveCount(12);
});

test('the style toggle swaps candles for an area chart and back', async ({ page }) => {
  await page.route(HISTORY, (route) => route.fulfill({ json: dailyCandles(20) }));
  await openSymbol(page);
  const chart = page.getByTestId('symbol-chart');
  await expect(chart.locator('svg rect')).toHaveCount(20);
  await page.getByRole('button', { name: 'Show area chart' }).click();
  // The fill and the close line; no bodies.
  await expect(chart.locator('svg path')).toHaveCount(2);
  await expect(chart.locator('svg rect')).toHaveCount(0);
  await page.getByRole('button', { name: 'Show candles' }).click();
  await expect(chart.locator('svg rect')).toHaveCount(20);
  await expect(chart.locator('svg path')).toHaveCount(0);
});

test('scrubbing the plot reads the bar under the finger and lets go with it', async ({ page }) => {
  await page.route(HISTORY, (route) => route.fulfill({ json: dailyCandles(10) }));
  await openSymbol(page);
  const chart = page.getByTestId('symbol-chart');
  await expect(chart.locator('svg rect')).toHaveCount(10);
  const box = await settledBox(chart);
  // The plot starts after the 56px gutter; the last column is the last bar (open 209).
  await page.mouse.move(box.x + box.width - 4, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width - 6, box.y + box.height / 2);
  const tooltip = page.getByTestId('chart-tooltip');
  await expect(tooltip).toBeVisible();
  await expect(tooltip).toContainText('209.00');
  await expect(tooltip).toContainText('210.00');
  await expect(tooltip).toContainText('+1.00 +0.48%');
  await expect(tooltip).toContainText(/\d{1,2} [A-Z][a-z]{2} 20\d{2}/);
  // Ten wicks, five grid lines and the crosshair; the previous close (213.59) is outside
  // this range, so there is no rule for it.
  await expect(chart.locator('svg line')).toHaveCount(10 + 5 + 1);
  await page.mouse.up();
  await expect(tooltip).toHaveCount(0);
});

test('an empty history says so instead of drawing an empty plot', async ({ page }) => {
  await page.route(HISTORY, (route) => route.fulfill({ json: [] }));
  await openSymbol(page);
  await expect(page.getByTestId('chart-message')).toHaveText('No price history for this timeframe.');
  await expect(page.getByTestId('symbol-chart').locator('svg')).toHaveCount(0);
  await expect(page.getByTestId('symbol-range-return')).toHaveCount(0);
});

test('a failed history offers a retry that redraws once it succeeds', async ({ page }) => {
  let attempts = 0;
  await page.route(HISTORY, (route: Route) => {
    attempts += 1;
    return attempts === 1
      ? route.fulfill({ status: 502, json: { error: 'Market data is temporarily unavailable.' } })
      : route.fulfill({ json: dailyCandles(20) });
  });
  await openSymbol(page);
  await expect(page.getByTestId('chart-message')).toHaveText('Chart unavailable.');
  await page.getByTestId('chart-retry').click();
  await expect(page.getByTestId('chart-message')).toHaveCount(0);
  await expect(page.getByTestId('symbol-chart').locator('svg rect')).toHaveCount(20);
});

test('the Chart tab draws the full plot with its legend, last-price tag and toolbar', async ({
  page,
}) => {
  const requests: URL[] = [];
  await page.route(HISTORY, (route) => {
    requests.push(new URL(route.request().url()));
    return route.fulfill({ json: dailyCandles(30) });
  });
  await openChart(page);
  await expect.poll(() => requests.at(-1)?.searchParams.get('limit')).toBe('500');
  expect(requests.at(-1)?.searchParams.get('interval')).toBe('1d');

  const screen = page.getByTestId('chart-screen');
  await expect(page.getByTestId('chart-legend-title')).toHaveText('AAPL · 1D');
  await expect(page.getByTestId('chart-legend-value')).toHaveText(/212\.34.*1\.25.*0\.59%/);
  await expect(page.getByTestId('chart-symbol')).toHaveText('AAPL');
  await expect(page.getByTestId('chart-interval')).toHaveText('1D');
  await expect(screen.getByRole('tab', { name: 'Chart', exact: true })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  const chart = screen.getByTestId('candle-chart');
  // Thirty bodies plus the last-price tag; wicks, grid and the dotted last-price rule.
  await expect(chart.locator('svg rect')).toHaveCount(30 + 1);
  await expect(chart.locator('svg line')).toHaveCount(30 + 5 + 1);
  await expect(chart.locator('svg text').last()).toHaveText(/\d{1,2} [A-Z][a-z]{2}/);
  await expect(chart.locator('svg text')).toHaveCount(9 + 1);
});

test('the interval sheet changes the interval, or a date range, and the toolbar follows', async ({
  page,
}) => {
  const requests: URL[] = [];
  await page.route(HISTORY, (route) => {
    requests.push(new URL(route.request().url()));
    return route.fulfill({ json: dailyCandles(12) });
  });
  await openChart(page);
  await page.getByTestId('chart-interval').click();
  const sheet = page.getByTestId('interval-sheet');
  await waitForSlideIn(sheet);
  for (const title of ['Minutes', 'Hours', 'Days']) {
    await expect(sheet.getByRole('heading', { name: title })).toBeVisible();
  }
  await sheet.getByRole('radiogroup', { name: 'Hours' }).getByRole('radio', { name: '4H' }).click();
  await expect(sheet).toHaveCount(0);
  await expect.poll(() => requests.at(-1)?.searchParams.get('interval')).toBe('4h');
  expect(requests.at(-1)?.searchParams.get('limit')).toBe('500');
  await expect(page.getByTestId('chart-interval')).toHaveText('4H');
  await expect(page.getByTestId('chart-legend-title')).toHaveText('AAPL · 4H');

  await page.getByTestId('chart-interval').click();
  await waitForSlideIn(sheet);
  await expect(
    page.getByTestId('interval-sheet').getByRole('radio', { name: '4H' }),
  ).toHaveAttribute('aria-checked', 'true');
  await page
    .getByTestId('interval-sheet')
    .getByRole('radiogroup', { name: 'Date range' })
    .getByRole('radio', { name: '1M' })
    .click();
  await expect.poll(() => requests.at(-1)?.searchParams.get('interval')).toBe('1d');
  expect(requests.at(-1)?.searchParams.get('limit')).toBe('22');
  await expect(page.getByTestId('chart-interval')).toHaveText('1D');
});

test('chart tools switch the chart type and reach the quote details', async ({ page }) => {
  await page.route(HISTORY, (route) => route.fulfill({ json: dailyCandles(15) }));
  await openChart(page);
  const chart = page.getByTestId('chart-screen').getByTestId('candle-chart');
  await expect(chart.locator('svg rect')).toHaveCount(15 + 1);

  await page.getByTestId('chart-tools').click();
  const tools = page.getByTestId('chart-tools-sheet');
  await waitForSlideIn(tools);
  await expect(tools.getByRole('radio', { name: 'Candles' })).toHaveAttribute('aria-checked', 'true');
  await tools.getByRole('radio', { name: 'Line' }).click();
  await expect(tools).toHaveCount(0);
  // The close line, and only the tag is left of the rectangles.
  await expect(chart.locator('svg path')).toHaveCount(1);
  await expect(chart.locator('svg rect')).toHaveCount(1);

  await page.getByTestId('chart-tools').click();
  await waitForSlideIn(tools);
  await page.getByTestId('chart-tools-sheet').getByRole('radio', { name: 'Area' }).click();
  await expect(chart.locator('svg path')).toHaveCount(2);

  await page.getByTestId('chart-tools').click();
  await waitForSlideIn(tools);
  await page.getByTestId('chart-tools-details').click();
  await expect(page.getByText('Yahoo Finance via TradingVoo')).toBeVisible();
  await waitForSlideIn(page.getByRole('button', { name: 'Close quote details' }));
  await page.getByRole('button', { name: 'Close quote details' }).click();
  await expect(page.getByText('Yahoo Finance via TradingVoo')).toHaveCount(0);
});

test('searching charts a symbol the watchlist does not carry, and quotes it', async ({ page }) => {
  const history: URL[] = [];
  const snapshots: string[] = [];
  await page.route(HISTORY, (route) => {
    history.push(new URL(route.request().url()));
    return route.fulfill({ json: dailyCandles(8) });
  });
  page.on('request', (request) => {
    const url = new URL(request.url());
    if (url.pathname === '/api/stocks/snapshots') snapshots.push(url.searchParams.get('symbols') ?? '');
  });
  await openChart(page);
  await page.getByTestId('chart-symbol').click();
  const sheet = page.getByTestId('symbol-search-sheet');
  await waitForSlideIn(sheet);
  await expect(page.getByTestId('search-message')).toHaveText('Type a symbol or company name.');

  await page.getByTestId('symbol-search-input').fill('bab');
  await expect(sheet.getByRole('button', { name: /^BABA, Alibaba/ })).toBeVisible();
  await expect(sheet.getByRole('button', { name: /^GSPC, S&P 500/ })).toBeVisible();
  await expect(sheet.getByRole('button', { name: /^BABYUSDT, BABY \/ USDT, Binance/ })).toBeVisible();
  await sheet.getByRole('tab', { name: 'Crypto' }).click();
  await expect(sheet.getByRole('button', { name: /^BABA, Alibaba/ })).toHaveCount(0);
  await expect(sheet.getByRole('button', { name: /^BABYUSDT/ })).toBeVisible();
  await sheet.getByRole('tab', { name: 'Stocks' }).click();
  await expect(sheet.getByRole('button', { name: /^BABYUSDT/ })).toHaveCount(0);

  // BABA is a watchlist row already: picking it charts that row, with its live quote.
  await sheet.getByRole('button', { name: /^BABA, Alibaba/ }).click();
  await expect(sheet).toHaveCount(0);
  await expect(page.getByTestId('chart-symbol')).toHaveText('BABA');
  await expect(page.getByTestId('chart-legend-title')).toHaveText('BABA · 1D');
  await expect.poll(() => history.at(-1)?.searchParams.get('symbol')).toBe('BABA');
  expect(snapshots.some((symbols) => symbols === 'BABA')).toBe(false);
  await expect(page.getByTestId('chart-legend-value')).toHaveText(/212\.34/);

  // SHOP is not: it is quoted on its own, and its details name the search result.
  await page.getByTestId('chart-symbol').click();
  await waitForSlideIn(sheet);
  await page.getByTestId('symbol-search-input').fill('shop');
  await page.getByTestId('symbol-search-sheet').getByRole('button', { name: /^SHOP, Shopify/ }).click();
  await expect(page.getByTestId('chart-legend-title')).toHaveText('SHOP · 1D');
  await expect.poll(() => history.at(-1)?.searchParams.get('symbol')).toBe('SHOP');
  await expect.poll(() => snapshots.some((symbols) => symbols === 'SHOP')).toBe(true);
  await expect(page.getByTestId('chart-legend-value')).toHaveText(/212\.34/);
  await page.getByTestId('chart-tools').click();
  await waitForSlideIn(page.getByTestId('chart-tools-sheet'));
  await page.getByTestId('chart-tools-details').click();
  await expect(page.getByText('Shopify Inc.')).toBeVisible();
  await waitForSlideIn(page.getByRole('button', { name: 'Close quote details' }));
  await page.getByRole('button', { name: 'Close quote details' }).click();
  // Back on the watchlist, the Chart cell reopens the searched symbol.
  await page.getByTestId('chart-screen').getByRole('tab', { name: 'Watchlist', exact: true }).click();
  await page.getByTestId('watchlist-screen').getByRole('tab', { name: 'Chart', exact: true }).click();
  await expect(page.getByTestId('chart-legend-title')).toHaveText('SHOP · 1D');
});

test('fullscreen hides the bottom bar and keeps the toolbar', async ({ page }) => {
  await page.route(HISTORY, (route) => route.fulfill({ json: dailyCandles(8) }));
  await openChart(page);
  const screen = page.getByTestId('chart-screen');
  await expect(screen.getByRole('tab', { name: 'Watchlist', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Fullscreen' }).click();
  await expect(screen.getByRole('tab', { name: 'Watchlist', exact: true })).toHaveCount(0);
  await expect(page.getByTestId('chart-interval')).toBeVisible();
  await page.getByRole('button', { name: 'Exit fullscreen' }).click();
  await expect(screen.getByRole('tab', { name: 'Watchlist', exact: true })).toBeVisible();
});

test('the Chart cell is live from the start, and always reopens the last charted symbol', async ({
  page,
}) => {
  await page.route(HISTORY, (route) => route.fulfill({ json: dailyCandles(8) }));
  await page.goto('/');
  const watchlist = page.getByTestId('watchlist-screen');
  await expect(watchlist.getByRole('tab', { name: 'Chart, coming later' })).toHaveCount(0);
  // Nothing charted yet: the first row of the collection opens.
  await watchlist.getByRole('tab', { name: 'Chart', exact: true }).click();
  await waitForSlideIn(page.getByTestId('chart-screen'));
  await expect(page.getByTestId('chart-legend-title')).toHaveText('SPX · 1D');
  await page.getByTestId('chart-screen').getByRole('tab', { name: 'Watchlist', exact: true }).click();
  await expect(page.getByTestId('chart-screen')).toHaveCount(0);

  await page.getByRole('button', { name: /^AAPL,/ }).click();
  await waitForSlideIn(page.getByTestId('symbol-screen'));
  await expect(
    page.getByTestId('symbol-screen').getByRole('tab', { name: 'Watchlist', exact: true }),
  ).toHaveAttribute('aria-selected', 'true');
  await page.getByTestId('symbol-screen').getByRole('tab', { name: 'Chart', exact: true }).click();
  await expect(page.getByTestId('chart-screen')).toBeVisible();
  await expect(page.getByTestId('chart-legend-title')).toHaveText('AAPL · 1D');
  await page.getByTestId('chart-screen').getByRole('tab', { name: 'Watchlist', exact: true }).click();
  await expect(page.getByTestId('watchlist-screen')).toBeVisible();
  await watchlist.getByRole('tab', { name: 'Chart', exact: true }).click();
  await expect(page.getByTestId('chart-legend-title')).toHaveText('AAPL · 1D');
});

function viewport(page: Page): Promise<{ start: number; end: number; total: number }> {
  return page
    .getByTestId('chart-viewport')
    .getAttribute('aria-label')
    .then((label) => {
      const match = /Showing bars (\d+) to (\d+) of (\d+)/.exec(label ?? '');
      if (!match) throw new Error(`no viewport in ${label}`);
      return { start: Number(match[1]), end: Number(match[2]), total: Number(match[3]) };
    });
}

test('the Chart tab opens on the newest 150 of 500 bars and a drag pans through them', async ({
  page,
}) => {
  await page.route(HISTORY, (route) => route.fulfill({ json: dailyCandles(500) }));
  await openChart(page);
  const chart = page.getByTestId('chart-screen').getByTestId('candle-chart');
  await expect(chart.locator('svg rect')).toHaveCount(150 + 1);
  expect(await viewport(page)).toEqual({ start: 351, end: 500, total: 500 });
  const box = await settledBox(chart);
  const y = box.y + box.height / 2;

  // Dragging right reveals older bars: the window moves back by about 43 columns.
  await page.mouse.move(box.x + 100, y);
  await page.mouse.down();
  await page.mouse.move(box.x + 150, y, { steps: 4 });
  await page.mouse.move(box.x + 200, y, { steps: 4 });
  await page.mouse.up();
  const panned = await viewport(page);
  expect(panned.total).toBe(500);
  expect(panned.end - panned.start).toBe(149);
  expect(panned.start).toBeLessThan(351);
  expect(panned.start).toBeGreaterThan(280);
  // The last price stays on the axis even though the last bar is off screen.
  await expect(chart.locator('svg rect')).toHaveCount(150 + 1);

  // Dragging left runs past the end, leaving empty space but never fewer than five bars.
  await page.mouse.move(box.x + 300, y);
  await page.mouse.down();
  await page.mouse.move(box.x + 50, y, { steps: 6 });
  await page.mouse.move(box.x + 5, y, { steps: 6 });
  await page.mouse.up();
  await page.mouse.move(box.x + 300, y);
  await page.mouse.down();
  await page.mouse.move(box.x + 5, y, { steps: 6 });
  await page.mouse.up();
  const overscrolled = await viewport(page);
  expect(overscrolled.end).toBe(500);
  expect(overscrolled.start).toBe(496);
  await expect(chart.locator('svg rect')).toHaveCount(5 + 1);
});

test('two fingers pinch the window around their focal point', async ({ page }) => {
  await page.route(HISTORY, (route) => route.fulfill({ json: dailyCandles(500) }));
  await openChart(page);
  const chart = page.getByTestId('chart-screen').getByTestId('candle-chart');
  await expect(chart.locator('svg rect')).toHaveCount(150 + 1);
  const box = await settledBox(chart);
  const y = box.y + box.height / 2;
  const client = await page.context().newCDPSession(page);
  const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', points: number[]) =>
    client.send('Input.dispatchTouchEvent', {
      type,
      touchPoints: points.map((x, index) => ({ x, y, id: index })),
    });

  // Two fingers land 100px apart (the responder is granted on the first, and meets the
  // second on the next move, as on a device), then spread to 300px: three times fewer
  // bars, the middle bar staying put.
  await touch('touchStart', [box.x + 123, box.x + 223]);
  await touch('touchMove', [box.x + 123, box.x + 223]);
  await touch('touchMove', [box.x + 73, box.x + 273]);
  await touch('touchMove', [box.x + 23, box.x + 323]);
  await touch('touchEnd', []);
  const zoomed = await viewport(page);
  expect(zoomed.end - zoomed.start + 1).toBe(50);
  expect(zoomed.start).toBeGreaterThan(351);
  await expect(chart.locator('svg rect')).toHaveCount(50 + 1);

  // Pinch closed from 300px to 20px: fifteen times more bars, which is more than the
  // series has, so the whole 500 come on screen.
  await touch('touchStart', [box.x + 23, box.x + 323]);
  await touch('touchMove', [box.x + 23, box.x + 323]);
  await touch('touchMove', [box.x + 163, box.x + 183]);
  await touch('touchEnd', []);
  expect(await viewport(page)).toEqual({ start: 1, end: 500, total: 500 });
  await expect(chart.locator('svg rect')).toHaveCount(500 + 1);
  // Two years on screen: the axis speaks in months and years (the time labels are drawn last).
  await expect(chart.locator('svg text').last()).toHaveText(/^[A-Z][a-z]{2} 20\d{2}$/);
});

test('a finger held still on the Chart tab becomes the crosshair and reads into the legend', async ({
  page,
}) => {
  await page.route(HISTORY, (route) => route.fulfill({ json: dailyCandles(20) }));
  await openChart(page);
  const chart = page.getByTestId('chart-screen').getByTestId('candle-chart');
  await expect(chart.locator('svg rect')).toHaveCount(20 + 1);
  const box = await settledBox(chart);
  // Twenty bars over the plot: about 17px a column, so 5px in is the first bar.
  await page.mouse.move(box.x + 5, box.y + box.height / 2);
  await page.mouse.down();
  await expect(page.getByTestId('chart-legend-value')).toHaveText(/^O 200\.00\s+H 202\.00\s+L 198\.00\s+C 201\.00$/, {
    timeout: 3_000,
  });
  // Still held: the crosshair follows.
  await page.mouse.move(box.x + 60, box.y + box.height / 2, { steps: 3 });
  await expect(page.getByTestId('chart-legend-value')).toHaveText(/^O 20[2-4]\.00/);
  // Held, the window did not move.
  expect(await viewport(page)).toEqual({ start: 1, end: 20, total: 20 });
  await page.mouse.up();
  await expect(page.getByTestId('chart-legend-value')).toHaveText(/212\.34/);
});

for (const width of [320, 402, 430]) {
  test(`the symbol page and the Chart tab fit ${width}px without overflowing`, async ({ page }) => {
    await page.route(HISTORY, (route) => route.fulfill({ json: dailyCandles(66) }));
    await page.setViewportSize({ width, height: 874 });
    await openSymbol(page);
    await expect(page.getByTestId('symbol-chart').locator('svg')).toBeVisible();
    const overflow = () =>
      page.evaluate(() => ({
        x: document.documentElement.scrollWidth > window.innerWidth,
        y: document.documentElement.scrollHeight > window.innerHeight,
      }));
    await expect.poll(overflow).toEqual({ x: false, y: false });
    // Rounded, because device-pixel scaling reports the 44 as 43.99997.
    for (const id of ['symbol-back', 'symbol-details', 'symbol-expand']) {
      const box = await page.getByTestId(id).boundingBox();
      expect(Math.round(box?.height ?? 0)).toBeGreaterThanOrEqual(44);
    }
    await expect(page.getByRole('radio', { name: 'All', exact: true })).toBeVisible();

    await page.getByTestId('symbol-expand').click();
    await expect(page.getByTestId('chart-screen').getByTestId('candle-chart').locator('svg')).toBeVisible();
    await expect.poll(overflow).toEqual({ x: false, y: false });
    for (const id of ['chart-symbol', 'chart-interval', 'chart-tools', 'chart-fullscreen']) {
      const box = await page.getByTestId(id).boundingBox();
      expect(Math.round(box?.height ?? 0)).toBeGreaterThanOrEqual(44);
    }
  });
}
