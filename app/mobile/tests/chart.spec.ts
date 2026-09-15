import { expect, test } from '@playwright/test';
import type { Page, Route } from '@playwright/test';

const HISTORY = /\/api\/stocks\?/;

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
        url: 'https://procharts.thefiscalwire.com',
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
}

async function openChart(page: Page): Promise<void> {
  await page.goto('/');
  await page.getByRole('button', { name: /^AAPL,/ }).click();
  await expect(page.getByTestId('chart-screen')).toBeVisible();
}

test.beforeEach(({ page }) => stubQuotes(page));

test('a tapped ticker opens its chart and draws candles', async ({ page }) => {
  const requests: URL[] = [];
  await page.route(HISTORY, (route) => {
    requests.push(new URL(route.request().url()));
    return route.fulfill({ json: dailyCandles(66) });
  });
  await openChart(page);

  const screen = page.getByTestId('chart-screen');
  await expect(page.getByTestId('chart-title')).toHaveText('AAPL');
  await expect(screen.getByText('Apple Inc.')).toBeVisible();
  await expect(page.getByTestId('chart-price')).toHaveText('212.34');
  // 3M of daily candles is the opening timeframe.
  expect(requests).toHaveLength(1);
  expect(requests[0]?.searchParams.get('symbol')).toBe('AAPL');
  expect(requests[0]?.searchParams.get('interval')).toBe('1d');
  expect(requests[0]?.searchParams.get('limit')).toBe('66');

  const chart = page.getByTestId('candle-chart');
  await expect(chart).toBeVisible();
  await expect(page.getByTestId('chart-message')).toHaveCount(0);
  // One body and one wick per candle, plus five grid lines and nine axis labels.
  await expect(chart.locator('svg rect')).toHaveCount(66);
  await expect(chart.locator('svg line')).toHaveCount(66 + 5);
  await expect(chart.locator('svg text')).toHaveCount(9);
});

test('every timeframe asks for its own interval and redraws', async ({ page }) => {
  const requests: URL[] = [];
  await page.route(HISTORY, (route) => {
    requests.push(new URL(route.request().url()));
    return route.fulfill({ json: dailyCandles(12) });
  });
  await openChart(page);
  await expect(page.getByTestId('candle-chart').locator('svg rect')).toHaveCount(12);

  const expected = [
    ['1D', '5m', '96'],
    ['1W', '30m', '120'],
    ['1M', '1d', '24'],
    ['1Y', '1d', '252'],
    ['5Y', '1w', '260'],
  ] as const;
  for (const [id, interval, limit] of expected) {
    await page.getByRole('tab', { name: id, exact: true }).click();
    await expect
      .poll(() => requests.at(-1)?.searchParams.get('interval'))
      .toBe(interval);
    expect(requests.at(-1)?.searchParams.get('limit')).toBe(limit);
    await expect(page.getByRole('tab', { name: id, exact: true })).toHaveAttribute(
      'aria-selected',
      'true',
    );
  }
  await expect(page.getByTestId('candle-chart').locator('svg rect')).toHaveCount(12);
});

test('an empty history says so instead of drawing an empty plot', async ({ page }) => {
  await page.route(HISTORY, (route) => route.fulfill({ json: [] }));
  await openChart(page);
  await expect(page.getByTestId('chart-message')).toHaveText('No price history for this timeframe.');
  await expect(page.getByTestId('candle-chart').locator('svg')).toHaveCount(0);
});

test('a failed history offers a retry that redraws once it succeeds', async ({ page }) => {
  let attempts = 0;
  await page.route(HISTORY, (route: Route) => {
    attempts += 1;
    return attempts === 1
      ? route.fulfill({ status: 502, json: { error: 'Market data is temporarily unavailable.' } })
      : route.fulfill({ json: dailyCandles(20) });
  });
  await openChart(page);
  await expect(page.getByTestId('chart-message')).toHaveText('Chart unavailable.');

  await page.getByTestId('chart-retry').click();
  await expect(page.getByTestId('chart-message')).toHaveCount(0);
  await expect(page.getByTestId('candle-chart').locator('svg rect')).toHaveCount(20);
});

test('back returns to the watchlist and the Chart tab reopens the last symbol', async ({
  page,
}) => {
  await page.route(HISTORY, (route) => route.fulfill({ json: dailyCandles(30) }));
  await page.goto('/');

  // Chart is unavailable until a symbol has been opened.
  await expect(page.getByRole('tab', { name: 'Chart, coming later' })).toBeVisible();

  await page.getByRole('button', { name: /^AAPL,/ }).click();
  await expect(page.getByTestId('chart-screen')).toBeVisible();
  await expect(
    page.getByTestId('chart-screen').getByRole('tab', { name: 'Chart', exact: true }),
  ).toHaveAttribute('aria-selected', 'true');

  await page.getByTestId('chart-back').click();
  await expect(page.getByTestId('watchlist-screen')).toBeVisible();
  await expect(page.getByTestId('chart-screen')).toHaveCount(0);

  // The watchlist's Chart cell is live now, and reopens the symbol last charted.
  const watchlistChartTab = page
    .getByTestId('watchlist-screen')
    .getByRole('tab', { name: 'Chart', exact: true });
  await expect(
    page.getByTestId('watchlist-screen').getByRole('tab', { name: 'Chart, coming later' }),
  ).toHaveCount(0);
  await watchlistChartTab.click();
  await expect(page.getByTestId('chart-screen')).toBeVisible();
  await expect(page.getByTestId('chart-title')).toHaveText('AAPL');
});

for (const width of [320, 402, 430]) {
  test(`the chart fits ${width}px without overflowing the document`, async ({ page }) => {
    await page.route(HISTORY, (route) => route.fulfill({ json: dailyCandles(66) }));
    await page.setViewportSize({ width, height: 874 });
    await openChart(page);
    await expect(page.getByTestId('candle-chart').locator('svg')).toBeVisible();

    await expect
      .poll(() =>
        page.evaluate(() => ({
          x: document.documentElement.scrollWidth > window.innerWidth,
          y: document.documentElement.scrollHeight > window.innerHeight,
        })),
      )
      .toEqual({ x: false, y: false });

    // The back and overflow controls keep a 44px target at every width. Rounded, because
    // device-pixel scaling reports the 44 as 43.99997.
    for (const id of ['chart-back', 'chart-details']) {
      const box = await page.getByTestId(id).boundingBox();
      expect(Math.round(box?.height ?? 0)).toBeGreaterThanOrEqual(44);
    }
  });
}
