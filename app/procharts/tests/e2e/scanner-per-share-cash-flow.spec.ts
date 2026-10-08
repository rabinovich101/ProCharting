import { expect, test, type Page, type Route } from '@playwright/test';

import { matchesScannerFieldFilter, type ScannerFieldFilter, type ScannerRow } from '../../lib/scanner';
import { refuseInvalidScannerRequest } from './support/scanner-request-validation';
import { signInAsTestUser } from './support/session';

/**
 * Fundamentals are TradingView's own `america/scan` values for these symbols on 2026-09-25, and
 * the market-data moves are what the scanner service derives from the same session's bars.
 * Ford has no P/E, so its negative earnings yield is the case `1 / peRatio` could not produce.
 */
const rows = [
  {
    id: 'STOCK:AAPL', symbol: 'AAPL', name: 'Apple Inc.', assetGroup: 'stocks', venue: 'stocks',
    market: 'NASDAQ', currency: 'USD', price: 341.07, change: 5.14, changePercent: 1.53,
    high: 344, low: 335, volume: 30_000_000, quoteVolume: 10_230_000_000, open: 336.04,
    changeFromOpen: 5.03, volumeChange: 5_269_366, volumeChangePercent: 21.305,
    earningsYield: 2.5576, bookValuePerShare: 7.35987, revenuePerShare: 31.725,
    freeCashFlowPerShare: 9.2889, floatSharesPercent: 99.8811,
    operatingCashFlow: 146_720_000_000, investingCashFlow: -21_400_000_000,
    financingCashFlow: -122_050_000_000, freeCashFlow: 136_683_000_000,
    capitalExpenditures: 10_040_000_000,
  },
  {
    id: 'STOCK:NVDA', symbol: 'NVDA', name: 'NVIDIA Corporation', assetGroup: 'stocks', venue: 'stocks',
    market: 'NASDAQ', currency: 'USD', price: 225.07, change: 0.49, changePercent: 0.22,
    high: 227, low: 223, volume: 89_950_000, quoteVolume: 20_240_000_000, open: 225.13,
    changeFromOpen: -0.06, volumeChange: 12_477_751, volumeChangePercent: 16.107,
    earningsYield: 3.5147, bookValuePerShare: 9.48292, revenuePerShare: 12.4756,
    freeCashFlowPerShare: 5.2298, floatSharesPercent: 96.2109,
    operatingCashFlow: 134_360_000_000, investingCashFlow: -75_010_000_000,
    financingCashFlow: -48_550_000_000, freeCashFlow: 127_006_000_000,
    capitalExpenditures: 7_350_000_000,
  },
  {
    id: 'STOCK:JPM', symbol: 'JPM', name: 'JPMorgan Chase & Co.', assetGroup: 'stocks', venue: 'stocks',
    market: 'NYSE', currency: 'USD', price: 312.5, change: 2.3, changePercent: 0.74,
    high: 314, low: 309, volume: 11_464_000, quoteVolume: 3_580_000_000, open: 310.205,
    changeFromOpen: 2.295, volumeChange: 4_522_365, volumeChangePercent: 65.148,
    earningsYield: 6.8043, bookValuePerShare: 133.0072, revenuePerShare: 73.9678,
    freeCashFlowPerShare: 50.6392, floatSharesPercent: 99.5703,
    operatingCashFlow: 153_750_000_000, investingCashFlow: -502_080_000_000,
    financingCashFlow: 248_150_000_000, freeCashFlow: 153_750_000_000,
    // A bank reports no capex; TradingView returns 0, not an empty value.
    capitalExpenditures: 0,
  },
  {
    id: 'STOCK:F', symbol: 'F', name: 'Ford Motor Company', assetGroup: 'stocks', venue: 'stocks',
    market: 'NYSE', currency: 'USD', price: 11.2, change: -0.1, changePercent: -0.88,
    high: 11.4, low: 11.1, volume: 35_100_000, quoteVolume: 393_000_000, open: 11.3,
    changeFromOpen: -0.1, volumeChange: -17_202_893, volumeChangePercent: -32.894,
    earningsYield: -13.62,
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
  // Delegate to the real engine so the mock cannot drift from production semantics.
  const filtered = rows.filter((row) =>
    fieldFilters.every((filter) => matchesScannerFieldFilter(row as unknown as ScannerRow, filter)),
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

const openCatalog = async (page: Page) => {
  await page.getByRole('button', { name: 'Add filter' }).click();
  const catalog = page.getByRole('dialog', { name: 'Filters' });
  await expect(catalog).toBeVisible();
  return catalog;
};

const expectVisibleCompanies = async (page: Page, visible: string[]) => {
  for (const name of ['Apple Inc.', 'NVIDIA Corporation', 'JPMorgan Chase & Co.', 'Ford Motor Company']) {
    if (visible.includes(name)) await expect(page.getByText(name)).toBeVisible();
    else await expect(page.getByText(name)).toHaveCount(0);
  }
};

test('the catalog lists the new filters under TradingView names', async ({ page }) => {
  await installMocks(page);
  await page.goto('/scanner');
  await expect(page.getByText('Apple Inc.')).toBeVisible();

  const catalog = await openCatalog(page);
  for (const name of [
    'Change from open',
    'Volume change %',
    'Volume change',
    'Free float %',
    'Earnings yield %',
    'Cash flow from operating activities',
    'Cash flow from investing activities',
    'Cash flow from financing activities',
    'Free cash flow',
    'Capital expenditures',
    'Book value per share',
    'Revenue per share',
    'Free cash flow per share',
  ]) {
    await expect(catalog.getByRole('button', { name, exact: true })).toBeVisible();
  }
  // Group headings carry their field count.
  await expect(catalog.getByRole('heading', { name: 'Cash flow · Stocks 5' })).toBeVisible();
  await expect(catalog.getByRole('heading', { name: 'Per share · Stocks 3' })).toBeVisible();
});

test('Earnings yield opens on the live chip bands and keeps negative yields', async ({ page }) => {
  await installMocks(page);
  await page.goto('/scanner');
  await expect(page.getByText('Apple Inc.')).toBeVisible();

  const catalog = await openCatalog(page);
  await catalog.getByRole('button', { name: 'Earnings yield %', exact: true }).click();

  // The popover, verbatim from TradingView's Earnings yield % chip.
  const editor = page.getByRole('dialog', { name: 'Earnings yield % filter' });
  await expect(editor.getByText('Trailing 12 months')).toBeVisible();
  for (const [title, description] of [
    ['20% and above', 'Exceptional'],
    ['6.67% to 20%', 'Very high'],
    ['4% to 6.67%', 'High'],
    ['2.86% to 4%', 'Moderate'],
    ['2% to 2.86%', 'Low'],
    ['0% to 2%', 'Very low'],
  ]) {
    await expect(editor.getByRole('button', { name: new RegExp(`^${title}`) })).toContainText(description);
  }

  // "2.86% to 4%" keeps NVDA (3.51) and drops AAPL (2.56), JPM (6.80) and Ford (-13.62).
  await editor.getByRole('button', { name: /^2\.86% to 4%/ }).click();
  await expectVisibleCompanies(page, ['NVIDIA Corporation']);
});

test('a loss-maker screens on a negative earnings yield', async ({ page }) => {
  await installMocks(page);
  await page.goto('/scanner');
  await expect(page.getByText('Apple Inc.')).toBeVisible();

  const catalog = await openCatalog(page);
  await catalog.getByRole('button', { name: 'Earnings yield %', exact: true }).click();
  const editor = page.getByRole('dialog', { name: 'Earnings yield % filter' });
  await editor.getByRole('button', { name: 'Manual setup', exact: true }).click();
  await editor.getByRole('combobox', { name: 'Condition' }).selectOption('lt');
  await editor.getByRole('textbox', { name: 'Value' }).fill('0');
  await editor.getByRole('button', { name: 'Apply' }).click();
  await expectVisibleCompanies(page, ['Ford Motor Company']);
});

test('Free cash flow filters in compact USD and skips symbols without a value', async ({ page }) => {
  await installMocks(page);
  await page.goto('/scanner');
  await expect(page.getByText('Apple Inc.')).toBeVisible();

  const catalog = await openCatalog(page);
  await catalog.getByRole('button', { name: 'Free cash flow', exact: true }).click();
  const editor = page.getByRole('dialog', { name: 'Free cash flow filter' });
  const manualSetup = editor.getByRole('button', { name: 'Manual setup', exact: true });
  if ((await manualSetup.count()) > 0) await manualSetup.click();
  await expect(editor.locator('[data-value-unit="USD"]')).toHaveText('USD');
  await expect(
    editor.getByText('Use K, M, B, or T for thousands, millions, billions, or trillions.'),
  ).toBeVisible();
  // "Less than" is the condition that would catch a missing value read as 0.
  await editor.getByRole('combobox', { name: 'Condition' }).selectOption('lt');
  await editor.getByRole('textbox', { name: 'Value' }).fill('130B');
  await editor.getByRole('button', { name: 'Apply' }).click();

  // NVDA 127.01B passes; AAPL 136.68B and JPM 153.75B do not; Ford has no cash-flow data.
  await expectVisibleCompanies(page, ['NVIDIA Corporation']);
});

test('Volume change % uses the Change % bands', async ({ page }) => {
  await installMocks(page);
  await page.goto('/scanner');
  await expect(page.getByText('Apple Inc.')).toBeVisible();

  const catalog = await openCatalog(page);
  await catalog.getByRole('button', { name: 'Volume change %', exact: true }).click();
  const editor = page.getByRole('dialog', { name: 'Volume change % filter' });
  await expect(editor.getByRole('button', { name: /^Above 30%/ })).toContainText('Exceptional up');
  await editor.getByRole('button', { name: /^Above 20%/ }).click();

  // AAPL +21.3% and JPM +65.1% pass; NVDA +16.1% and Ford −32.9% do not.
  await expectVisibleCompanies(page, ['Apple Inc.', 'JPMorgan Chase & Co.']);
});

test('Change from open screens on the absolute move', async ({ page }) => {
  await installMocks(page);
  await page.goto('/scanner');
  await expect(page.getByText('Apple Inc.')).toBeVisible();

  const catalog = await openCatalog(page);
  await catalog.getByRole('button', { name: 'Change from open', exact: true }).click();
  const editor = page.getByRole('dialog', { name: 'Change from open filter' });
  const manualSetup = editor.getByRole('button', { name: 'Manual setup', exact: true });
  if ((await manualSetup.count()) > 0) await manualSetup.click();
  await expect(editor.locator('[data-value-unit="USD"]')).toHaveText('USD');
  await editor.getByRole('combobox', { name: 'Condition' }).selectOption('lt');
  await editor.getByRole('textbox', { name: 'Value' }).fill('0');
  await editor.getByRole('button', { name: 'Apply' }).click();

  // NVDA −0.06 and Ford −0.10 opened higher than they trade now.
  await expectVisibleCompanies(page, ['NVIDIA Corporation', 'Ford Motor Company']);
});
