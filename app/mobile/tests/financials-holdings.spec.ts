import { expect, test, type Page } from '@playwright/test';

import { installMocks, openSymbol } from './financials-route';

// The fund Holdings tab (DESIGN.md "Native app financials and fund Profile"; gallery
// native-financials.html ?view=holdings and ?view=holdings-vxx): Fund composition over its as-of
// date, the sortable holdings table, and an ETN's settled "No holdings" fact. SPY's committed
// fixture holds 505 rows dated 2026-10-15; the expected orders are its rows through the website's
// sortFundHoldingRows.

const openHoldings = async (page: Page, symbol: string): Promise<void> => {
  await installMocks(page);
  await openSymbol(page, symbol);
  await page.getByTestId('symbol-tab-holdings').click();
};

const firstSymbols = async (page: Page, count: number): Promise<string[]> =>
  (await page.getByTestId('fund-holdings-symbol').allTextContents()).slice(0, count);

test('SPY Holdings shows the as-of line and the first holdings, sorted by weight', async ({
  page,
}) => {
  await openHoldings(page, 'SPY');
  const holdings = page.getByTestId('fund-holdings');
  await expect(holdings).toContainText('Fund composition');
  await expect(holdings).toContainText('As of October 15, 2026');

  const table = page.getByTestId('fund-holdings-table');
  await expect(table).toBeVisible();
  await expect(page.getByTestId('fund-holdings-symbol')).toHaveCount(505);
  expect(await firstSymbols(page, 3)).toEqual(['NVDA', 'AAPL', 'MSFT']);
  await expect(table).toContainText('7.86%');
  await expect(table).toContainText('298.49 M');
  await expect(page.getByTestId('fund-holdings-sort-weight')).toHaveAccessibleName(
    'Weight %, sorted descending',
  );
  // The name stays readable after the ticker chip.
  await expect(page.getByLabel('NVDA, NVIDIA Corporation', { exact: true })).toHaveText('NVDA');
});

test('tapping a sort header reorders the rows', async ({ page }) => {
  await openHoldings(page, 'SPY');
  await expect(page.getByTestId('fund-holdings-table')).toBeVisible();

  // Another column opens A to Z for Symbol; the same column flips.
  await page.getByTestId('fund-holdings-sort-symbol').click();
  await expect(page.getByTestId('fund-holdings-sort-symbol')).toHaveAccessibleName(
    'Symbol, sorted ascending',
  );
  expect(await firstSymbols(page, 3)).toEqual(['A', 'AAPL', 'ABBV']);
  await page.getByTestId('fund-holdings-sort-symbol').click();
  expect(await firstSymbols(page, 3)).toEqual(['ZTS', 'ZBRA', 'ZBH']);

  // Shares opens largest first: the cash line, which has no ticker, shows its name.
  await page.getByTestId('fund-holdings-sort-shares').click();
  expect(await firstSymbols(page, 2)).toEqual(['U.S. Dollar', 'NVDA']);

  // Back to Weight %, then smallest first.
  await page.getByTestId('fund-holdings-sort-weight').click();
  expect(await firstSymbols(page, 3)).toEqual(['NVDA', 'AAPL', 'MSFT']);
  await page.getByTestId('fund-holdings-sort-weight').click();
  expect(await firstSymbols(page, 3)).toEqual([
    'Blackstone Inc. Contingent Value Right',
    'SKYD',
    'NWS',
  ]);
});

test('VXX Holdings shows "No holdings" and why', async ({ page }) => {
  await installMocks(page);
  await openSymbol(page, 'VXX');
  await page.getByTestId('symbol-tab-holdings').click();
  const empty = page.getByTestId('fund-holdings-empty');
  await expect(empty).toContainText('No holdings');
  await expect(empty).toContainText(
    'VXX is an exchange-traded note: a debt of its issuer that holds no securities.',
  );
  await expect(page.getByTestId('fund-holdings-table')).toHaveCount(0);
});
