import { expect, test, type Page } from '@playwright/test';

import spyReady from '../../procharts/tests/fixtures/financials/spy-ready.json';
import { installMocks, openSymbol } from './financials-route';

// The native fund Profile tab (DESIGN.md "Native app financials and fund Profile"; gallery
// native-financials.html ?view=profile and ?view=profile-vxx). Phase 7 wave 5: Key stats, Fund
// info, Classification, Returns, What's in the fund and the payout history, from the committed
// SPY and VXX fixtures.

const UP = 'rgb(8, 153, 129)';
const DOWN = 'rgb(242, 54, 69)';
const INK = 'rgb(15, 15, 15)';

const UNAVAILABLE = 'TradingView data isn’t available for this fund right now.';

/** The SPY answer with its fund document's section in another state. */
const spyWithFundSection = (state: 'pending' | 'unavailable'): unknown => ({
  ...spyReady,
  sections: { ...spyReady.sections, fund: state },
});

async function openProfile(
  page: Page,
  symbol: string,
  financials?: (chartKey: string) => { status: number; json: unknown },
): Promise<void> {
  await installMocks(page, financials ? { financials } : {});
  await openSymbol(page, symbol);
  await page.getByTestId('symbol-tab-profile').click();
  await expect(page.getByTestId('fund-profile')).toBeVisible();
}

test('SPY Profile draws each section with its values, and Returns opens on its first period', async ({
  page,
}) => {
  await openProfile(page, 'SPY');

  const keyStats = page.getByTestId('fund-key-stats');
  await expect(keyStats).toContainText('Assets under management (AUM)');
  await expect(keyStats).toContainText('818.71 B');
  await expect(keyStats).toContainText('Expense ratio');
  await expect(keyStats).toContainText('0.09%');

  const info = page.getByTestId('fund-info');
  await expect(info).toContainText('State Street Corp.');
  await expect(info).toContainText('ssga.com');
  await expect(info).toContainText('Unit investment trust');
  await expect(info).toContainText('ISIN US78462F1030');
  await expect(info).toContainText('+2 more');
  await expect(info).toContainText('CEOGEU');
  await expect(page.getByTestId('financials-about')).toContainText('Show more');

  const classification = page.getByTestId('fund-classification');
  await expect(classification).toContainText('Size and style');
  await expect(classification).toContainText('United States');

  const returns = page.getByTestId('fund-returns-table');
  await expect(returns).toContainText('Price performance');
  await expect(returns).toContainText('NAV total return');
  await returns.scrollIntoViewIfNeeded();
  await expect(returns.getByText('1 month', { exact: true })).toBeInViewport();
  await expect(returns.getByText('5 years', { exact: true })).not.toBeInViewport();
  await expect(returns.getByText('+0.49%', { exact: true })).toHaveCSS('color', UP);

  const exposure = page.getByTestId('fund-exposure');
  await expect(exposure).toContainText('As of October 15, 2026');
  await expect(exposure).toContainText('Electronic Technology');
  await expect(exposure).toContainText('29.08%');
  await expect(exposure).toContainText('Bonds, Cash & Other');
  await expect(exposure).toContainText('Breakdown by region');
  await expect(exposure).toContainText('98.02%');
  await expect(exposure).toContainText('NVIDIA Corporation');
  await expect(exposure).toContainText('38.55%');
  await expect(exposure).toContainText('505 total holdings');

  const dividends = page.getByTestId('fund-dividends');
  await expect(dividends).toContainText('Dividend payout history');
  await expect(dividends).toContainText('Ex-dividend date');
  await expect(dividends).toContainText('Sep 18, 2026');
  await expect(dividends).toContainText('1.889');
});

test('See all holdings opens the Holdings tab', async ({ page }) => {
  await openProfile(page, 'SPY');
  await page.getByTestId('fund-see-all-holdings').click();
  // The open tab carries the ink bar (the tab row sets no aria-selected on the web build).
  const tabBar = (id: string) => page.getByTestId(`symbol-tab-${id}`).locator(':scope > div').last();
  await expect(tabBar('holdings')).toHaveCSS('background-color', INK);
  await expect(tabBar('profile')).not.toHaveCSS('background-color', INK);
  await expect(page.getByTestId('financials-page-holdings')).toBeAttached();
  await expect(page.getByTestId('fund-profile')).toHaveCount(0);
});

test('+2 more opens CUSIP and FIGI, a copy button confirms, and Show more lists every payout', async ({
  page,
}) => {
  await openProfile(page, 'SPY');
  const info = page.getByTestId('fund-info');
  await info.getByRole('button', { name: '2 more identifiers' }).click();
  await expect(info).toContainText('CUSIP 78462F103');
  await expect(info).toContainText('FIGI BBG000BDTBL9');
  await info.getByRole('button', { name: 'Copy ISIN' }).click();
  await expect(info.getByRole('button', { name: 'ISIN copied' })).toBeVisible();

  const history = page.getByTestId('fund-payout-history');
  await expect(history).toContainText('Mar 21, 2025');
  await expect(history).not.toContainText('Dec 20, 2024');
  await page.getByTestId('fund-dividends').getByRole('button', { name: 'Show more' }).click();
  await expect(history).toContainText('Dec 20, 2024');
  await expect(page.getByTestId('fund-dividends').getByRole('button', { name: 'Show more' })).toHaveCount(0);
});

test('VXX, an exchange-traded note, draws no Classification, What’s in the fund or Dividends', async ({
  page,
}) => {
  await openProfile(page, 'VXX');
  await expect(page.getByTestId('fund-key-stats')).toContainText('502.95 M');
  await expect(page.getByTestId('fund-info')).toContainText('Exchange-traded note');
  await expect(page.getByTestId('fund-returns-table')).toContainText('Price performance');
  await expect(page.getByTestId('fund-returns-table').getByText('−19.24%', { exact: true })).toHaveCSS(
    'color',
    DOWN,
  );
  await expect(page.getByTestId('fund-classification')).toHaveCount(0);
  await expect(page.getByTestId('fund-exposure')).toHaveCount(0);
  await expect(page.getByTestId('fund-dividends')).toHaveCount(0);
});

test('an unavailable fund document keeps each of its sections over the website’s line', async ({
  page,
}) => {
  await openProfile(page, 'SPY', () => ({ status: 200, json: spyWithFundSection('unavailable') }));
  await expect(page.getByTestId('fund-key-stats')).toContainText('818.71');
  await expect(page.getByTestId('fund-returns-table')).toContainText('+0.49%');
  for (const id of ['fund-info', 'fund-classification', 'fund-exposure', 'fund-dividends']) {
    await expect(page.getByTestId(id)).toContainText(UNAVAILABLE);
  }
});

test('a fund document still loading draws a spinner under each of its titles and no Dividends', async ({
  page,
}) => {
  await openProfile(page, 'SPY', () => ({ status: 200, json: spyWithFundSection('pending') }));
  await expect(page.getByRole('progressbar', { name: 'Loading Fund info' })).toBeVisible();
  await expect(page.getByRole('progressbar', { name: 'Loading Classification' })).toBeAttached();
  await expect(page.getByRole('progressbar', { name: "Loading What's in the fund" })).toBeAttached();
  await expect(page.getByTestId('fund-dividends')).toHaveCount(0);
  await expect(page.getByTestId('fund-key-stats')).toContainText('818.71');
});
