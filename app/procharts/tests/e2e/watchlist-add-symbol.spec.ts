import { expect, test, type Page } from '@playwright/test';

import { signInAsTestUser } from './support/session';
import { TEST_WATCHLIST_CACHE_KEY } from './support/watchlists';

/**
 * The watchlist's "+" — adding a symbol to the saved list, and taking one back out.
 *
 * Worth a spec because the "+" shares the chart's symbol-search dialog, and the two
 * verbs it can carry look identical on screen: for a long time picking a result here
 * silently swapped the *charted* symbol and added nothing. So every test below asserts
 * the negative too — the chart must not move.
 *
 * The dialog is driven against the **bundled** catalog only: the remote lookups are
 * stubbed empty so the run never depends on a market data provider answering.
 */

const ADD_BUTTON = 'button[aria-label="Add symbol"]';
const RESULT = '.symbol-search-result';
const CHARTED_SYMBOL = 'button[aria-label="Symbol search"]';

const stubRemoteSymbolSearch = async (page: Page) => {
  await page.route('**/api/symbols/search**', (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: '{"results":[],"source":"stub"}' }),
  );
  await page.route('**/api/stocks/search**', (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: '{"results":[],"source":"stub"}' }),
  );
};

const watchlistSymbols = (page: Page) =>
  page.evaluate((storageKey) => {
    const raw = window.localStorage.getItem(storageKey);
    if (!raw) return null;
    const { snapshot } = JSON.parse(raw) as {
      snapshot: { lists: { id: string; sections: { symbols: string[] }[] }[]; activeId: string };
    };
    const list = snapshot.lists.find((entry) => entry.id === snapshot.activeId) ?? snapshot.lists[0];
    return list.sections.flatMap((section) => section.symbols);
  }, TEST_WATCHLIST_CACHE_KEY);

const openWatchlist = async (page: Page) => {
  await signInAsTestUser(page);
  await stubRemoteSymbolSearch(page);
  await page.goto('/');
  await expect(page.locator(ADD_BUTTON)).toBeVisible();
};

const addSymbol = async (page: Page, query: string) => {
  await page.fill('input[aria-label="Search symbols"]', query);
  const row = page.locator(RESULT).first();
  await expect(row).toBeVisible();
  await row.click();
};

test('the + adds the picked symbol to the list without charting it', async ({ page }) => {
  await openWatchlist(page);

  const chartedBefore = await page.locator(CHARTED_SYMBOL).innerText();
  await page.click(ADD_BUTTON);

  // An add flow opens on an empty query — the charted symbol is the answer to
  // "what do I want to chart", not to "what do I want to add".
  await expect(page.locator('input[aria-label="Search symbols"]')).toHaveValue('');
  await expect(page.locator('.header-modal-title strong')).toHaveText('Add symbol to “Watchlist”');

  await addSymbol(page, 'MSFT');

  await expect.poll(async () => (await watchlistSymbols(page))?.at(-1)).toBe('STOCK:MSFT');
  await expect(page.locator('.wb-row-name', { hasText: /^MSFT$/ })).toBeVisible();
  expect(await page.locator(CHARTED_SYMBOL).innerText()).toBe(chartedBefore);
});

test('the dialog stays open so several symbols can be added in a run', async ({ page }) => {
  await openWatchlist(page);
  await page.click(ADD_BUTTON);

  await addSymbol(page, 'MSFT');
  // Still open, and reset ready for the next one, with the pick at the top of the recent list.
  await expect(page.locator('.symbol-search-dialog')).toBeVisible();
  await expect(page.locator('input[aria-label="Search symbols"]')).toHaveValue('');
  await expect(page.locator('.symbol-search-status')).toHaveText('Recent searches');
  await expect(page.locator(RESULT).first()).toHaveAttribute(
    'aria-label',
    'MSFT on NASDAQ is already in Watchlist',
  );

  await addSymbol(page, 'GOOGL');

  await expect.poll(async () => (await watchlistSymbols(page))?.slice(-2)).toEqual([
    'STOCK:MSFT',
    'STOCK:GOOGL',
  ]);
});

test('a symbol already on the list is marked and cannot be added twice', async ({ page }) => {
  await openWatchlist(page);
  await page.click(ADD_BUTTON);
  await addSymbol(page, 'MSFT');

  await page.fill('input[aria-label="Search symbols"]', 'MSFT');
  const row = page.locator(RESULT).first();
  await expect(row).toHaveAttribute('data-current', 'true');
  await expect(row).toHaveAttribute('aria-label', 'MSFT on NASDAQ is already in Watchlist');

  await row.click();

  const symbols = (await watchlistSymbols(page)) ?? [];
  expect(symbols.filter((symbol) => symbol === 'STOCK:MSFT')).toHaveLength(1);
});

test('an added symbol survives a reload, name and all', async ({ page }) => {
  await openWatchlist(page);
  await page.click(ADD_BUTTON);
  await addSymbol(page, 'MSFT');
  await page.keyboard.press('Escape');

  await page.reload();

  // The catalog row behind a hand-added symbol is cached alongside the list, so the
  // row comes back as "MSFT / Microsoft Corporation", not as a bare ticker.
  await expect.poll(async () => (await watchlistSymbols(page))?.at(-1)).toBe('STOCK:MSFT');
  await expect(page.locator('.wb-row-name', { hasText: /^MSFT$/ })).toHaveCount(1);
  const meta = await page.evaluate(() =>
    JSON.parse(window.localStorage.getItem('procharting:watchlist-symbol-meta:v1') ?? '[]'),
  );
  expect(meta).toContainEqual(expect.objectContaining({ symbol: 'STOCK:MSFT', name: 'Microsoft Corporation' }));
});

test('a row hands back a remove control on hover, and the chart stays put', async ({ page }) => {
  await openWatchlist(page);
  await page.click(ADD_BUTTON);
  await addSymbol(page, 'MSFT');
  await page.keyboard.press('Escape');

  const chartedBefore = await page.locator(CHARTED_SYMBOL).innerText();
  const remove = page.locator('button[aria-label="Remove MSFT from Watchlist"]');

  // The control costs the row no width until the row is pointed at.
  await expect(remove).toBeHidden();

  const row = page.locator('.wb-row-wrap', { has: page.locator('.wb-row-name', { hasText: /^MSFT$/ }) });
  await row.hover();
  await expect(remove).toBeVisible();
  await remove.click();

  await expect.poll(async () => (await watchlistSymbols(page))?.includes('STOCK:MSFT')).toBe(false);
  await expect(page.locator('.wb-row-name', { hasText: /^MSFT$/ })).toHaveCount(0);
  expect(await page.locator(CHARTED_SYMBOL).innerText()).toBe(chartedBefore);
});
