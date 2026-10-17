import { expect, test, type Page } from '@playwright/test';

import {
  createFinancialsSequence,
  fulfilFinancialsJson,
  installFinancialsFixtureClock,
  installFinancialsMocks,
  openMetricsRow,
  readFinancialsFixture,
} from './support/financials';
import { signInAsTestUser } from './support/session';

/**
 * The fund Profile (design/DESIGN.md § Fund Profile, Phase 6): Overview and Holdings for an ETF,
 * the ETN layout, the view following the answer's view kind both ways, and the pending states.
 * `/api/financials` answers from the committed SPY, BND and VXX fixtures, which the scanner's real
 * normalizers built from captured TradingView answers.
 */

const financialsView = (page: Page) => page.locator('section.fin-view');
const header = (page: Page) => page.locator('header.chart-topbar .fin-header');
const sectionTabs = (page: Page, kind: 'Financials' | 'Profile') =>
  financialsView(page).getByRole('navigation', { name: `${kind} sections` }).getByRole('tab');
const sectionTitles = (page: Page) => financialsView(page).locator('h2.fin-h2');

const openProfile = async (page: Page, chartKey: string) => {
  await page.goto(`/?symbol=${chartKey}`);
  await expect(page.locator('.wb-details')).toBeVisible();
  await openMetricsRow(page, 'Profile');
  await expect(financialsView(page)).toBeVisible();
};

test.describe('signed in', () => {
  test.beforeEach(async ({ page }) => {
    await signInAsTestUser(page);
    await installFinancialsFixtureClock(page);
  });

  test('SPY: the Overview in TradingView order, and See all holdings opens a sortable Holdings tab', async ({
    page,
  }) => {
    await installFinancialsMocks(page);
    await openProfile(page, 'STOCK:SPY');
    await expect(header(page)).toContainText('• Profile');
    await expect(sectionTitles(page)).toHaveText([
      'Key stats',
      'Fund info',
      'Classification',
      'Returns',
      "What's in the fund",
      'Dividends',
      'Assets under management (AUM)',
      'Fund Flows',
    ]);
    const keyStats = financialsView(page).locator('.fin-section').first();
    await expect(keyStats.locator('.fin-stat-value').first()).toHaveText(/^818\.71\sBUSD$/);
    await expect(financialsView(page).getByRole('list', { name: 'Breakdown by region' }).getByRole('listitem')).toHaveCount(7);
    await expect(financialsView(page).getByRole('table', { name: 'Returns' }).getByRole('row')).toHaveCount(3);

    // Every payout behind Show more.
    const history = financialsView(page).getByRole('table', { name: 'Dividend payout history' });
    await expect(history.getByRole('row')).toHaveCount(8);
    await financialsView(page).getByRole('button', { name: 'Show more', exact: true }).last().click();
    await expect.poll(() => history.getByRole('row').count()).toBeGreaterThan(8);

    // The About keeps the description's line breaks.
    await expect(financialsView(page).locator('.fin-about.is-fund .fin-about-text')).toHaveCSS(
      'white-space',
      'pre-line',
    );

    await financialsView(page).getByRole('button', { name: 'See all holdings' }).click();
    await expect(sectionTabs(page, 'Profile').filter({ hasText: 'Holdings' })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    const table = financialsView(page).getByRole('table', { name: 'Fund composition' });
    await expect(table.getByRole('row')).toHaveCount(506);
    const weightHeader = table.getByRole('columnheader', { name: 'Weight %' });
    await expect(weightHeader).toHaveAttribute('aria-sort', 'descending');
    const sharesHeader = table.getByRole('columnheader', { name: 'Shares' });
    await sharesHeader.getByRole('button').click();
    await expect(sharesHeader).toHaveAttribute('aria-sort', 'descending');
    await expect(weightHeader).not.toHaveAttribute('aria-sort', /./);
    await sharesHeader.getByRole('button').click();
    await expect(sharesHeader).toHaveAttribute('aria-sort', 'ascending');
  });

  test('BND: the Holdings tab lists the 1,000 stored rows and says the list is cut', async ({ page }) => {
    await installFinancialsMocks(page);
    await openProfile(page, 'STOCK:BND');
    await sectionTabs(page, 'Profile').filter({ hasText: 'Holdings' }).click();
    const table = financialsView(page).getByRole('table', {
      name: 'Fund composition, the 1,000 largest of 17,397 holdings',
    });
    await expect(table.getByRole('row')).toHaveCount(1001);
    await expect(financialsView(page).locator('.fin-holdings-note')).toHaveText(
      'Showing the 1,000 largest of 17,397 holdings.',
    );
  });

  test('VXX: an exchange-traded note shows no exposure, classification or holdings', async ({ page }) => {
    await installFinancialsMocks(page);
    await openProfile(page, 'STOCK:VXX');
    await expect(sectionTitles(page)).toHaveText([
      'Key stats',
      'Fund info',
      'Returns',
      'Assets under management (AUM)',
      'Fund Flows',
    ]);
    await sectionTabs(page, 'Profile').filter({ hasText: 'Holdings' }).click();
    await expect(financialsView(page).getByRole('status')).toContainText(
      'VXX is an exchange-traded note: a debt of its issuer that holds no securities.',
    );
  });

  test('an ETF opened as Financials (its asset details failed) becomes a Profile, header included', async ({
    page,
  }) => {
    await installFinancialsMocks(page);
    // No instrument: the Metrics entry cannot tell a fund, so it offers Financials.
    await page.route(
      (url) => url.pathname === '/api/asset-details',
      (route) =>
        fulfilFinancialsJson(route, {
          details: {
            assetType: 'stock',
            base: 'STOCK:SPY',
            currency: 'USD',
            fields: {},
            symbol: 'STOCK:SPY',
            updatedAt: Date.now(),
          },
        }),
    );
    await page.goto('/?symbol=STOCK:SPY');
    await expect(page.locator('.wb-details')).toBeVisible();
    await openMetricsRow(page, 'Financials');
    await expect(header(page)).toContainText('• Profile');
    await expect(sectionTabs(page, 'Profile')).toHaveText(['Overview', 'Holdings']);
    await expect(financialsView(page).getByRole('heading', { name: 'Key stats' })).toBeVisible();
  });

  test('a listing the entry read as a fund whose answer is a company becomes Financials', async ({
    page,
  }) => {
    await installFinancialsMocks(page);
    await page.route(
      (url) => url.pathname === '/api/asset-details',
      (route) =>
        fulfilFinancialsJson(route, {
          details: {
            assetType: 'stock',
            base: 'STOCK:AAOI',
            currency: 'USD',
            fields: {},
            symbol: 'STOCK:AAOI',
            updatedAt: Date.now(),
            instrument: { type: 'fund', typespecs: ['etf'] },
          },
        }),
    );
    await openProfile(page, 'STOCK:AAOI');
    await expect(header(page)).toContainText('• Financials');
    await expect(sectionTabs(page, 'Financials').first()).toHaveText('Overview');
    await expect(sectionTabs(page, 'Financials').filter({ hasText: 'Statements' })).toHaveCount(1);
  });

  test('a fund answers pending until its scan document is stored, then the Profile renders', async ({
    page,
  }) => {
    const pending = {
      status: 'pending',
      symbol: 'SPY',
      sections: { statements: 'unavailable', tradingview: 'pending' },
      retryAfterMs: 1_000,
    };
    await installFinancialsMocks(page, {
      financials: createFinancialsSequence([
        { body: pending, status: 202 },
        { body: readFinancialsFixture('spy') },
      ]),
    });
    await openProfile(page, 'STOCK:SPY');
    await expect(financialsView(page).locator('.fin-preparing')).toBeVisible();
    await expect(financialsView(page).getByRole('heading', { name: 'Key stats' })).toBeVisible({
      timeout: 15_000,
    });
  });

  test('a fund answer from a scanner older than Phase 6 is still being prepared', async ({ page }) => {
    const spy = readFinancialsFixture('spy') as Record<string, unknown> & {
      sections: Record<string, unknown>;
    };
    const older: Record<string, unknown> = {
      ...spy,
      sections: { ...spy.sections, tradingview: 'unavailable' },
    };
    delete older.fundScan;
    delete older.fund;
    delete older.fundSeries;
    delete (older.sections as Record<string, unknown>).fund;
    delete (older.sections as Record<string, unknown>).fundSeries;
    await installFinancialsMocks(page, { financials: createFinancialsSequence([{ body: older }]) });
    await openProfile(page, 'STOCK:SPY');
    await expect(financialsView(page).locator('.fin-preparing')).toBeVisible();
    await expect(financialsView(page).getByRole('heading', { name: 'Key stats' })).toHaveCount(0);
  });
});
