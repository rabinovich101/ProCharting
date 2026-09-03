import { expect, test, type Page } from '@playwright/test';

import { signInAsTestUser } from './support/session';

/**
 * The watchlist's "Extended hours" switch (DESIGN.md § Market session →
 * `watchlist-extended-columns`).
 *
 * Three things are worth holding still here. The switch adds a *pair* of columns, so
 * the grid template has to grow by exactly two tracks. Ext% takes its own sign rather
 * than the row's, which is the whole reason the pair is not just cosmetic. And a
 * symbol with no extended market says so with the em dash, never a zero.
 *
 * The snapshot endpoint is stubbed so the run never depends on a market data provider,
 * and so both a pre-market and a regular-session symbol can be on screen at once.
 */

const HEADER = '.wb-table-header';
// Scoped: the chart's own toolbar carries a "Settings" button too.
const SETTINGS = '.wb-watchlist-settings-anchor button[aria-label="Settings"]';
const SWITCH_ROW = '.wb-wlmenu--settings [role="menuitemcheckbox"]:has(.wb-wlmenu-title:text-is("Extended hours"))';
const EXTENDED_SWITCH = `${SWITCH_ROW} input`;
// The 38×20 pill is drawn by a sibling span that sits over the input, so a real click
// lands on the label — exactly as a user's does.
const EXTENDED_PILL = `${SWITCH_ROW} .wb-wlmenu-switch-wrap`;
const TABLE_VIEW_PILL =
  '.wb-wlmenu--settings [role="menuitemcheckbox"]:has(.wb-wlmenu-title:text-is("Table view")) .wb-wlmenu-switch-wrap';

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
              ...(extended
                ? { extendedPrice: 312.15, extendedChange: 2.77, extendedChangePercent: 0.9 }
                : {}),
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

const toggleExtendedHours = async (page: Page) => {
  await page.click(SETTINGS);
  await page.locator(EXTENDED_PILL).click();
  await page.keyboard.press('Escape');
};

test('the switch adds the Ext / Ext% pair between Chg% and Volume', async ({ page }) => {
  await openWatchlist(page);

  expect(tracks(await headerTemplate(page))).toEqual([73, 68, 60]);
  await expect(page.locator(`${HEADER} .wb-col-ext`)).toHaveCount(0);

  await toggleExtendedHours(page);

  expect(tracks(await headerTemplate(page))).toEqual([73, 68, 60, 73, 60]);
  await expect(page.locator(`${HEADER} .wb-col-ext`)).toHaveText(/^Ext/);
  await expect(page.locator(`${HEADER} .wb-col-extpct`)).toHaveText(/^Ext%/);
});

test('Ext% takes its own sign, and an instrument without one takes the em dash', async ({
  page,
}) => {
  await openWatchlist(page);
  await toggleExtendedHours(page);

  const aapl = page.locator('[data-watchlist-symbol="STOCK:AAPL"]');
  await expect(aapl.locator('.wb-col-ext')).toHaveText('312.15');
  // No leading '+': the same `formatWbPercent` convention as the Chg% column beside it.
  await expect(aapl.locator('.wb-col-extpct')).toHaveText('0.90%');
  // The row is down on the day; the extended print is up. Two different tones, one row.
  await expect(aapl.locator('.wb-col-chgpct')).toHaveClass(/wb-down/);
  await expect(aapl.locator('.wb-col-extpct')).toHaveClass(/wb-up/);

  // A regular session has no extended print, and crypto has no extended market. Both
  // say so with the sentinel rather than a zero, and neither takes a direction tone.
  for (const symbol of ['STOCK:MSFT', 'BTCUSDT']) {
    const row = page.locator(`[data-watchlist-symbol="${symbol}"]`);
    await expect(row.locator('.wb-col-ext')).toHaveText('—');
    await expect(row.locator('.wb-col-extpct')).toHaveText('—');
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
  expect(tracks(await headerTemplate(page))).toHaveLength(5);

  await page.reload();
  await expect(page.locator(HEADER)).toBeVisible();
  expect(tracks(await headerTemplate(page))).toEqual([73, 68, 60, 73, 60]);
  await expect(page.locator(`${HEADER} .wb-col-ext`)).toBeVisible();
});

test('the switch is disabled while Table view is off — there are no columns to add', async ({
  page,
}) => {
  await openWatchlist(page);
  await page.click(SETTINGS);

  await expect(page.locator(SWITCH_ROW)).toHaveAttribute('aria-disabled', 'false');
  await page.locator(TABLE_VIEW_PILL).click();

  await expect(page.locator(SWITCH_ROW)).toHaveAttribute('aria-disabled', 'true');
  await expect(page.locator(EXTENDED_SWITCH)).toBeDisabled();
  await expect(page.locator(SWITCH_ROW)).toHaveAttribute('title', 'Available in Table view');
});
