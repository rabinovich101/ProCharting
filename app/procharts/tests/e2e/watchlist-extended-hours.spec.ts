import { expect, test, type Page } from '@playwright/test';

import { signInAsTestUser } from './support/session';

/**
 * The watchlist's "Extended hours change %" column (DESIGN.md § Market session →
 * `watchlist-extended-column`).
 *
 * It is an ordinary entry in the ⋯ menu's Customize columns list, like Volume, so the
 * two things worth holding still are the ones specific to it: Ext% takes its own sign
 * rather than the row's, and a symbol with no extended market says so with the muted em
 * dash rather than a zero.
 *
 * The snapshot endpoint is stubbed so the run never depends on a market data provider,
 * and so both a pre-market and a regular-session symbol can be on screen at once.
 */

const HEADER = '.wb-table-header';
// Scoped: the chart's own toolbar carries a "Settings" button too.
const SETTINGS = '.wb-watchlist-settings-anchor button[aria-label="Settings"]';
const EXTENDED_ROW =
  '.wb-wlmenu--settings .wb-wlmenu-checkbox-row:has(.wb-wlmenu-title:text-is("Ext. hours change %"))';
const EXTENDED_CHECKBOX = `${EXTENDED_ROW} input`;
const COLUMN_ROWS = '.wb-wlmenu--settings .wb-wlmenu-checkbox-row .wb-wlmenu-title';

const LIST = [
  { id: 'sec-1', name: 'Stocks', collapsed: false, symbols: ['STOCK:AAPL', 'STOCK:MSFT', 'BTCUSDT'] },
];

/** Seeds a deterministic list so the run does not depend on the default catalog. */
const seedWatchlist = async (page: Page) => {
  await page.addInitScript((sections) => {
    window.localStorage.setItem(
      'procharting:watchlist-lists:v1',
      JSON.stringify([
        {
          id: 'wl-1',
          name: 'Watchlist',
          shared: false,
          createdAt: 1,
          updatedAt: 1,
          sections,
        },
      ]),
    );
    window.localStorage.setItem('procharting:watchlist-active:v1', 'wl-1');
  }, LIST);
};

/**
 * AAPL is mid-pre-market and up on the extended print while down on the day — the case
 * that proves Ext% is not inheriting the row's tone. MSFT is in its regular session and
 * therefore has no extended print at all.
 */
const stubSnapshots = async (page: Page) => {
  await page.route(
    (url) => url.pathname === '/api/stocks/snapshots',
    async (route) => {
      const extended = new URL(route.request().url()).searchParams.get('extended') === '1';
      await route.fulfill({
        contentType: 'application/json',
        status: 200,
        body: JSON.stringify({
          tickers: [
            {
              symbol: 'AAPL',
              lastPrice: 309.38,
              priceChange: -5.96,
              priceChangePercent: -1.89,
              highPrice: 315.47,
              lowPrice: 301.32,
              volume: 987_660,
              quoteVolume: 309_548_554,
              session: 'pre',
              ...(extended ? { extendedChangePercent: 0.9 } : {}),
            },
            {
              symbol: 'MSFT',
              lastPrice: 521.04,
              priceChange: 1.2,
              priceChangePercent: 0.23,
              highPrice: 522.1,
              lowPrice: 517.4,
              volume: 400_000,
              quoteVolume: 208_416_000,
              session: 'regular',
            },
          ],
        }),
      });
    },
  );
};

const openWatchlist = async (page: Page) => {
  await signInAsTestUser(page);
  await seedWatchlist(page);
  await stubSnapshots(page);
  await page.goto('/');
  await expect(page.locator(HEADER)).toBeVisible();
};

const tracks = (template: string) =>
  template
    .split(' ')
    .filter((track) => track.endsWith('px') && track !== '12px')
    .map((track) => Number.parseInt(track, 10));

const headerTemplate = (page: Page) =>
  page.evaluate(
    (selector) => document.querySelector<HTMLElement>(selector)!.style.gridTemplateColumns,
    HEADER,
  );

// The menu is dismissed by its scrim, not by Escape — leaving it open blocks every
// later click on the header behind it.
const closeSettings = (page: Page) => page.locator('.wb-menu-scrim').click();

const toggleExtendedHours = async (page: Page) => {
  await page.click(SETTINGS);
  await page.locator(EXTENDED_CHECKBOX).click();
  await closeSettings(page);
};

test('it is a Customize columns checkbox that adds one track between Chg% and Volume', async ({
  page,
}) => {
  await openWatchlist(page);

  expect(tracks(await headerTemplate(page))).toEqual([73, 68, 60]);
  await expect(page.locator(`${HEADER} .wb-col-extpct`)).toHaveCount(0);

  await page.click(SETTINGS);
  // It lives in the column list beside the other four, not in a section of its own.
  await expect(page.locator(COLUMN_ROWS)).toHaveText([
    'Last',
    'Change',
    'Change %',
    'Ext. hours change %',
    'Volume',
    'Logo',
    'Symbol',
    'Name',
  ]);
  await expect(page.locator(EXTENDED_CHECKBOX)).not.toBeChecked();
  await page.locator(EXTENDED_CHECKBOX).click();
  await expect(page.locator(EXTENDED_CHECKBOX)).toBeChecked();
  await closeSettings(page);

  expect(tracks(await headerTemplate(page))).toEqual([73, 68, 60, 60]);
  await expect(page.locator(`${HEADER} .wb-col-extpct`)).toHaveText(/^Ext%/);
});

test('Ext% takes its own sign, and an instrument without one takes the em dash', async ({
  page,
}) => {
  await openWatchlist(page);
  await toggleExtendedHours(page);

  const aapl = page.locator('[data-watchlist-symbol="STOCK:AAPL"]');
  // No leading '+': the same `formatWbPercent` convention as the Chg% column beside it.
  await expect(aapl.locator('.wb-col-extpct')).toHaveText('0.90%');
  // The row is down on the day; the extended print is up. Two different tones, one row.
  await expect(aapl.locator('.wb-col-chgpct')).toHaveClass(/wb-down/);
  await expect(aapl.locator('.wb-col-extpct')).toHaveClass(/wb-up/);

  // A regular session has no extended print, and crypto has no extended market. Both
  // say so with the sentinel rather than a zero, and neither takes a direction tone.
  for (const symbol of ['STOCK:MSFT', 'BTCUSDT']) {
    const row = page.locator(`[data-watchlist-symbol="${symbol}"]`);
    await expect(row.locator('.wb-col-extpct')).toHaveText('—');
    await expect(row.locator('.wb-col-extpct')).toHaveClass(/wb-none/);
    await expect(row.locator('.wb-col-extpct')).not.toHaveClass(/wb-up|wb-down/);
  }
});

test('the poll only asks for extended data once the switch is on', async ({ page }) => {
  const requests: string[] = [];
  await openWatchlist(page);
  page.on('request', (request) => {
    if (request.url().includes('/api/stocks/snapshots')) requests.push(request.url());
  });

  await expect(page.locator('[data-watchlist-symbol="STOCK:AAPL"] .wb-col-last')).toHaveText('309.38');
  expect(requests.every((url) => !url.includes('extended=1'))).toBe(true);

  await toggleExtendedHours(page);
  await expect.poll(() => requests.some((url) => url.includes('extended=1'))).toBe(true);
});

test('the preference survives a reload', async ({ page }) => {
  await openWatchlist(page);
  await toggleExtendedHours(page);
  expect(tracks(await headerTemplate(page))).toHaveLength(4);

  await page.reload();
  await expect(page.locator(HEADER)).toBeVisible();
  expect(tracks(await headerTemplate(page))).toEqual([73, 68, 60, 60]);
  await expect(page.locator(`${HEADER} .wb-col-extpct`)).toBeVisible();
});
