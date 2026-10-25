import { expect, test } from '@playwright/test';

import spyReady from '../../procharts/tests/fixtures/financials/spy-ready.json';
import { installMocks, openSymbol } from './financials-route';

// The native Financials, Profile and Holdings tabs (DESIGN.md "Native app financials and fund
// Profile"). Phase 7 wave 5: the tab row, Key facts, Statements, the fund tabs and the states;
// wave 6 routes the Statistics, Dividends, Earnings and Segments pills to their bodies.

test('a stock names Overview | Financials and asks for financials only once Financials opens', async ({
  page,
}) => {
  const log = await installMocks(page);
  await openSymbol(page, 'AAOI');
  await expect(page.getByTestId('symbol-tab-overview')).toBeVisible();
  await expect(page.getByTestId('symbol-tab-financials')).toBeVisible();
  await expect(page.getByTestId('symbol-chart')).toBeVisible();
  expect(log.assetDetails).toContain('AAOI');
  expect(log.financials).toEqual([]);

  await page.getByTestId('symbol-tab-financials').click();
  await expect(page.getByText('Fundamentals and stats')).toBeVisible();
  await expect(page.getByTestId('financials-key-facts')).toContainText('Key facts');
  await expect(page.getByTestId('financials-key-facts')).toContainText('Market capitalization');
  await expect(page.getByTestId('financials-about')).toContainText('Show more');
  expect(log.financials).toEqual(['STOCK:AAOI']);

  // Back to Overview and Financials again: the document is kept, nothing is asked again.
  await page.getByTestId('symbol-tab-overview').click();
  await expect(page.getByTestId('symbol-chart')).toBeVisible();
  await page.getByTestId('symbol-tab-financials').click();
  await expect(page.getByTestId('financials-key-facts')).toBeVisible();
  expect(log.financials).toEqual(['STOCK:AAOI']);
});

test('Statements draws the statement table on its newest columns and switches statement and period', async ({
  page,
}) => {
  await installMocks(page);
  await openSymbol(page, 'AAOI');
  await page.getByTestId('symbol-tab-financials').click();
  await page.getByTestId('financials-pill-statements').click();

  const table = page.getByTestId('statement-table');
  await expect(table).toContainText('Metrics');
  await expect(table).toContainText('Currency: USD');
  await expect(table).toContainText('Total revenue');
  await expect(table.getByText('TTM', { exact: true })).toBeInViewport();

  await page.getByTestId('statement-pill-balance').click();
  await expect(table).toContainText('Total assets');
  await page.getByTestId('statement-period').getByRole('radio', { name: 'Quarterly' }).click();
  await expect(table).toContainText(/Q[1-4] '\d\d/);
});

test('each report pill opens its body', async ({ page }) => {
  await installMocks(page);
  await openSymbol(page, 'AAOI');
  await page.getByTestId('symbol-tab-financials').click();
  for (const pill of ['statistics', 'dividends', 'earnings', 'segments']) {
    await page.getByTestId(`financials-pill-${pill}`).click();
    await expect(page.getByTestId(`financials-pill-${pill}`)).toHaveAttribute(
      'aria-selected',
      'true',
    );
    // Attached rather than visible: until its wave 6 package draws it, a body is an empty box.
    await expect(page.getByTestId(`financials-${pill}`)).toBeAttached();
  }
  await expect(page.getByTestId('financials-pill-unbuilt')).toHaveCount(0);
});

test('a fund names Overview | Profile | Holdings', async ({ page }) => {
  const log = await installMocks(page);
  await openSymbol(page, 'SPY');
  await expect(page.getByTestId('symbol-tab-profile')).toBeVisible();
  await expect(page.getByTestId('symbol-tab-holdings')).toBeVisible();
  expect(log.financials).toEqual([]);
  await page.getByTestId('symbol-tab-holdings').click();
  await expect(page.getByTestId('financials-page-holdings')).toBeAttached();
  expect(log.financials).toEqual(['STOCK:SPY']);
});

test('signed out, Financials asks the reader to sign in', async ({ page }) => {
  await installMocks(page, {
    financials: () => ({ status: 401, json: { error: 'unauthorized' } }),
  });
  await openSymbol(page, 'AAOI');
  await page.getByTestId('symbol-tab-financials').click();
  await expect(page.getByTestId('financials-signed-out')).toContainText(
    'Sign in to see financial data.',
  );
  await expect(page.getByRole('button', { name: 'Sign in', exact: true })).toBeVisible();
});

test('a failed answer offers Retry, which asks again', async ({ page }) => {
  const log = await installMocks(page, {
    financials: () => ({ status: 503, json: { error: 'unavailable' } }),
  });
  await openSymbol(page, 'AAOI');
  await page.getByTestId('symbol-tab-financials').click();
  const failed = page.getByTestId('financials-failed');
  await expect(failed).toContainText('Financials unavailable');
  await expect(failed).toContainText(
    "Couldn't load financial data for AAOI. The data service didn't answer.",
  );
  await failed.getByRole('button', { name: 'Retry', exact: true }).click();
  await expect.poll(() => log.financials.length).toBe(2);
});

test('a settled answer without financials says so', async ({ page }) => {
  await installMocks(page, {
    financials: () => ({
      status: 200,
      json: { status: 'unavailable', symbol: 'AAOI', reason: 'no-data' },
    }),
  });
  await openSymbol(page, 'AAOI');
  await page.getByTestId('symbol-tab-financials').click();
  await expect(page.getByTestId('financials-unavailable')).toContainText(
    'No financials for this symbol',
  );
});

test('a queued symbol shows the preparing line', async ({ page }) => {
  await installMocks(page, {
    financials: () => ({
      status: 202,
      json: {
        status: 'pending',
        symbol: 'AAOI',
        sections: { statements: 'pending', tradingview: 'pending', prices: 'pending' },
        retryAfterMs: 60_000,
      },
    }),
  });
  await openSymbol(page, 'AAOI');
  await page.getByTestId('symbol-tab-financials').click();
  await expect(page.getByTestId('financials-preparing')).toContainText(
    'Preparing financial data for AAOI. The first open of a symbol takes a few seconds.',
  );
});

test('a fund answer without its scan document is still being prepared', async ({ page }) => {
  // A scanner older than Phase 6 stores no scan document.
  const withoutScan = { ...spyReady, fundScan: null };
  await installMocks(page, { financials: () => ({ status: 200, json: withoutScan }) });
  await openSymbol(page, 'SPY');
  await page.getByTestId('symbol-tab-profile').click();
  await expect(page.getByTestId('financials-preparing')).toContainText(
    'Preparing financial data for SPY.',
  );
});

test('a stock-typed listing whose answer is a fund turns Financials into Profile', async ({
  page,
}) => {
  await installMocks(page, { instruments: { SPY: { type: 'stock', typespecs: ['common'] } } });
  await openSymbol(page, 'SPY');
  await expect(page.getByTestId('symbol-tab-financials')).toBeVisible();
  await expect(page.getByTestId('symbol-tab-profile')).toHaveCount(0);
  await page.getByTestId('symbol-tab-financials').click();
  await expect(page.getByTestId('symbol-tab-profile')).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByTestId('symbol-tab-holdings')).toBeVisible();
  await expect(page.getByTestId('symbol-tab-financials')).toHaveCount(0);
  await expect(page.getByTestId('fund-profile')).toBeVisible();
});

test('See all holdings opens Holdings at its top', async ({ page }) => {
  await installMocks(page);
  await openSymbol(page, 'SPY');
  await page.getByTestId('symbol-tab-profile').click();
  const seeAll = page.getByRole('button', { name: /See all holdings/ });
  await seeAll.scrollIntoViewIfNeeded();
  await seeAll.click();
  await expect(page.getByTestId('symbol-tab-holdings')).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByText('Fund composition', { exact: true })).toBeInViewport();
});

test('expanding a row keeps the statement table where the reader scrolled it', async ({ page }) => {
  await installMocks(page);
  await openSymbol(page, 'AAOI');
  await page.getByTestId('symbol-tab-financials').click();
  await page.getByTestId('financials-pill-statements').click();
  const table = page.getByTestId('statement-table');
  await expect(table.getByText('TTM', { exact: true })).toBeInViewport();
  // Scroll the values to their first (oldest) column.
  await table.evaluate((element) => {
    const scroller = [...element.querySelectorAll<HTMLElement>('div')].find((node) =>
      ['auto', 'scroll'].includes(getComputedStyle(node).overflowX),
    );
    scroller?.scrollTo({ left: 0 });
  });
  await expect(table.getByText('TTM', { exact: true })).not.toBeInViewport();
  await table.getByRole('button', { name: /^Show .* breakdown$/ }).first().click();
  await expect(table.getByRole('button', { name: /^Hide .* breakdown$/ })).toHaveCount(1);
  await expect(table.getByText('TTM', { exact: true })).not.toBeInViewport();
});
