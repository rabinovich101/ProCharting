import { expect, test, type Page, type Route } from '@playwright/test';

import { matchesScannerFieldFilter, type ScannerFieldFilter, type ScannerRow } from '../../lib/scanner';
import { refuseInvalidScannerRequest } from './support/scanner-request-validation';
import { signInAsTestUser } from './support/session';

/**
 * PEG values are TradingView's own `price_earnings_growth_ttm` for these symbols, so the
 * chip's preset bands are exercised against the numbers the screener actually shows.
 */
const rows = [
  {
    id: 'STOCK:AAPL', symbol: 'AAPL', name: 'Apple Inc.', assetGroup: 'stocks', venue: 'stocks',
    market: 'NASDAQ', currency: 'USD', price: 334.41, change: 2.1, changePercent: 0.64,
    high: 336, low: 330, volume: 25_090_000, quoteVolume: 8_390_000_000,
    marketCap: 4_880_000_000_000, peRatio: 38.39, pegRatio: 1.1680726456324142,
  },
  {
    id: 'STOCK:NVDA', symbol: 'NVDA', name: 'NVIDIA Corporation', assetGroup: 'stocks', venue: 'stocks',
    market: 'NASDAQ', currency: 'USD', price: 212.26, change: -6, changePercent: -2.76,
    high: 219, low: 211, volume: 90_480_000, quoteVolume: 19_200_000_000,
    marketCap: 5_120_000_000_000, peRatio: 26.85, pegRatio: 0.22049463723428017,
  },
  {
    id: 'STOCK:TSLA', symbol: 'TSLA', name: 'Tesla, Inc.', assetGroup: 'stocks', venue: 'stocks',
    market: 'NASDAQ', currency: 'USD', price: 360.41, change: -5, changePercent: -1.38,
    high: 366, low: 359, volume: 24_890_000, quoteVolume: 8_970_000_000,
    marketCap: 1_420_000_000_000, peRatio: 334.28,
  },
];

const fulfillApi = async (route: Route) => {
  const url = new URL(route.request().url());
  if (url.pathname !== '/api/scanner') {
    await route.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
    return;
  }
  if (await refuseInvalidScannerRequest(route, url)) return;
  const fieldFilters = JSON.parse(url.searchParams.get('filters') ?? '[]') as ScannerFieldFilter[];
  const sort = url.searchParams.get('sort') ?? 'quoteVolume';
  const direction = url.searchParams.get('direction') === 'asc' ? 1 : -1;
  // Delegate to the real engine so the mock cannot drift from production semantics.
  const filtered = rows
    .filter((row) =>
      fieldFilters.every((filter) => matchesScannerFieldFilter(row as unknown as ScannerRow, filter)),
    )
    .sort((left, right) =>
      sort === 'symbol'
        ? left.symbol.localeCompare(right.symbol) * direction
        : (Number(left[sort as keyof typeof left]) - Number(right[sort as keyof typeof right])) * direction,
    );
  await route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({
      rows: filtered, total: filtered.length, offset: 0, limit: 100, updatedAt: Date.now(), warnings: [],
    }),
  });
};

const installMocks = async (page: Page) => {
  await signInAsTestUser(page);
  await page.route('https://www.googletagmanager.com/gtag/js**', (route) =>
    route.fulfill({ status: 200, body: '' }),
  );
  await page.route('**/api/**', fulfillApi);
};

test('PEG is a Valuation filter whose presets and column match TradingView', async ({ page }) => {
  await installMocks(page);
  await page.goto('/scanner');
  await expect(page.getByText('Apple Inc.')).toBeVisible();

  await page.getByRole('button', { name: 'Add filter' }).click();
  const catalog = page.getByRole('dialog', { name: 'Filters' });
  await expect(catalog).toBeVisible();
  await catalog.getByRole('button', { name: 'Price to earning to growth', exact: true }).click();

  // The chip's popover, verbatim from the live TradingView PEG chip.
  const editor = page.getByRole('dialog', { name: 'Price to earning to growth filter' });
  await expect(editor).toBeVisible();
  await expect(editor.getByText('Trailing 12 months')).toBeVisible();
  for (const [title, description] of [
    ['Above 3', 'Extremely high'],
    ['2 to 3', 'Very high'],
    ['1.5 to 2', 'High'],
    ['1 to 1.5', 'Moderate'],
    ['0.5 to 1', 'Low'],
    ['0 to 0.5', 'Very low'],
    ['Below 0', 'Negative'],
  ]) {
    await expect(editor.getByRole('button', { name: new RegExp(`^${title}\\b`) })).toContainText(description);
  }

  // "0 to 0.5" keeps NVDA (0.2205) and drops AAPL (1.1681) and TSLA (no PEG).
  await editor.getByRole('button', { name: /^0 to 0\.5\b/ }).click();
  await expect(page.getByText('NVIDIA Corporation')).toBeVisible();
  await expect(page.getByText('Apple Inc.')).toHaveCount(0);
  await expect(page.getByText('Tesla, Inc.')).toHaveCount(0);

  // The chip carries TradingView's short label.
  await expect(page.getByRole('button', { name: 'PEG 0\u20130.5' })).toBeVisible();

  // The Valuation column set shows PEG (TTM) with the upstream value.
  await page.getByRole('tab', { name: 'Valuation', exact: true }).click();
  const pegHeader = page.getByRole('columnheader', { name: /PEG/ });
  await expect(pegHeader).toBeVisible();
  await expect(pegHeader).toContainText('TTM');
  await expect(page.getByRole('link', { name: 'Open NVDA chart' }).getByRole('cell')).toContainText([
    /NVDA/, '212.26 USD', '5.12T USD', '—', '26.85', '0.22',
  ]);
});
