import { expect, test, type Locator, type Page } from '@playwright/test';
import { signInAsTestUser } from './support/session';

const LIST_NAMES = [
  'Watchlist',
  'Sectors',
  'Asia',
  'governmentBonds',
  'FUTURES',
  'Crypto majors',
  'Earnings week',
];

const seedLists = () =>
  LIST_NAMES.map((name, index) => ({
    id: `list-${index}`,
    name,
    shared: false,
    createdAt: 1 + index,
    updatedAt: 1 + index,
    sections: [{ id: `section-${index}`, name: 'Crypto', collapsed: false, symbols: ['BTCUSDT'] }],
  }));

/** A signed-in account with seven saved lists and no history of opening any of them. */
const openAccountWithLists = async (page: Page) => {
  await signInAsTestUser(page);
  let row = { lists: seedLists(), active_id: 'list-0' as string | null };
  await page.route('**/rest/v1/user_watchlists**', async (route) => {
    const request = route.request();
    if (request.method() === 'GET') {
      await route.fulfill({ json: [row] });
      return;
    }
    const body = request.postDataJSON() as { lists: typeof row.lists; active_id: string | null };
    row = { lists: body.lists, active_id: body.active_id };
    await route.fulfill({ status: 201, body: '' });
  });
  await page.goto('/');
  await expect(page.locator('.wb-title-text')).toHaveText('Watchlist');
};

const menuTrigger = (page: Page) => page.getByRole('button', { name: 'Watchlist', exact: true });
const menu = (page: Page) => page.getByRole('menu', { name: 'Watchlist actions' });
const recentRows = (page: Page) => menu(page).getByRole('menuitemradio');
const recentNames = async (page: Page) => recentRows(page).evaluateAll((rows) => rows.map((row) => row.textContent));

const openMenu = async (page: Page) => {
  await menuTrigger(page).click();
  await expect(menu(page)).toBeVisible();
};

const closeMenu = async (page: Page) => {
  await page.keyboard.press('Escape');
  await expect(menu(page)).toHaveCount(0);
};

/** The way a list reaches the block when it is not in it yet: Open list... dialog. */
const openThroughPicker = async (page: Page, name: string) => {
  await openMenu(page);
  await menu(page).getByRole('menuitem', { name: /^Open list/ }).click();
  const dialog = page.getByRole('dialog', { name: 'Open list' });
  await dialog.locator('.watchlist-open-row', { hasText: name }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.locator('.wb-title-text')).toHaveText(name);
};

const backgroundOf = (row: Locator) => row.evaluate((element) => getComputedStyle(element).backgroundColor);

test('the menu has no Recently used block until a list has been opened', async ({ page }) => {
  await openAccountWithLists(page);
  await openMenu(page);

  await expect(menu(page).getByText('Recently used')).toHaveCount(0);
  await expect(recentRows(page)).toHaveCount(0);
  await expect(menu(page).getByRole('separator')).toHaveCount(2);
  await expect(menu(page).getByRole('menuitem', { name: /^Open list/ })).toBeVisible();
});

test('the Share list switch is visible when off and takes the accent when on', async ({ page }) => {
  await openAccountWithLists(page);
  await openMenu(page);

  const track = menu(page).locator('.layout-sync-switch');
  await expect(track).toHaveCSS('background-color', 'rgb(156, 156, 156)');

  await menu(page).locator('.layout-sync-input').check({ force: true });

  await expect(track).not.toHaveCSS('background-color', 'rgb(156, 156, 156)');
});

test('opened lists fill the block newest first and stop at five', async ({ page }) => {
  await openAccountWithLists(page);
  for (const name of ['Sectors', 'Asia', 'governmentBonds', 'FUTURES', 'Crypto majors', 'Earnings week']) {
    await openThroughPicker(page, name);
  }
  await openMenu(page);

  expect(await recentNames(page)).toEqual([
    'Earnings week',
    'Crypto majors',
    'FUTURES',
    'governmentBonds',
    'Asia',
  ]);
  await expect(menu(page).getByText('Recently used')).toBeVisible();
  // Sectors and Watchlist were pushed out; they stay reachable through Open list...
  await expect(menu(page).getByRole('separator')).toHaveCount(3);
  await expect(menu(page).getByRole('menuitem', { name: /^Open list/ })).toBeVisible();
});

test('the open list is the highlighted row and the others are plain', async ({ page }) => {
  await openAccountWithLists(page);
  await openThroughPicker(page, 'Sectors');
  await openMenu(page);

  const rows = recentRows(page);
  await expect(rows).toHaveCount(2);
  await expect(rows.nth(0)).toHaveText('Sectors');
  await expect(rows.nth(0)).toHaveAttribute('aria-checked', 'true');
  await expect(rows.nth(1)).toHaveAttribute('aria-checked', 'false');
  expect(await backgroundOf(rows.nth(0))).not.toBe(await backgroundOf(rows.nth(1)));
  expect(await backgroundOf(rows.nth(1))).toBe('rgba(0, 0, 0, 0)');
});

test('choosing a recent opens it, closes the menu and moves it to the top', async ({ page }) => {
  await openAccountWithLists(page);
  for (const name of ['Sectors', 'Asia', 'governmentBonds']) await openThroughPicker(page, name);
  await openMenu(page);
  expect(await recentNames(page)).toEqual(['governmentBonds', 'Asia', 'Sectors', 'Watchlist']);

  await recentRows(page).filter({ hasText: 'Sectors' }).click();

  await expect(menu(page)).toHaveCount(0);
  await expect(page.locator('.wb-title-text')).toHaveText('Sectors');
  await openMenu(page);
  expect(await recentNames(page)).toEqual(['Sectors', 'governmentBonds', 'Asia', 'Watchlist']);
});

test('the order survives a reload', async ({ page }) => {
  await openAccountWithLists(page);
  for (const name of ['Sectors', 'Asia', 'FUTURES']) await openThroughPicker(page, name);

  await page.reload();
  await expect(page.locator('.wb-title-text')).toHaveText('FUTURES');
  await openMenu(page);

  expect(await recentNames(page)).toEqual(['FUTURES', 'Asia', 'Sectors', 'Watchlist']);
});

test('deleting a list removes it from the block without refilling it', async ({ page }) => {
  await openAccountWithLists(page);
  for (const name of ['Sectors', 'Asia', 'governmentBonds']) await openThroughPicker(page, name);

  await openMenu(page);
  await menu(page).getByRole('menuitem', { name: /^Open list/ }).click();
  await page.getByRole('button', { name: 'Delete Sectors', exact: true }).click();
  await page.getByRole('button', { name: 'Close menu' }).click();
  await openMenu(page);

  expect(await recentNames(page)).toEqual(['governmentBonds', 'Asia', 'Watchlist']);
});

test('a short window keeps the whole menu on screen and scrollable', async ({ page }) => {
  await openAccountWithLists(page);
  for (const name of ['Sectors', 'Asia', 'governmentBonds', 'FUTURES', 'Crypto majors']) {
    await openThroughPicker(page, name);
  }
  await openMenu(page);

  const natural = await menu(page).boundingBox();
  expect(natural).not.toBeNull();
  const trigger = await menuTrigger(page).boundingBox();
  expect(natural!.y).toBeCloseTo(trigger!.y + trigger!.height + 2, 0);
  const openRow = menu(page).getByRole('menuitem', { name: /^Open list/ });

  // Not enough room below the trigger: the menu slides up until its bottom edge meets the window's.
  const slideHeight = Math.round(natural!.y + natural!.height) - 30;
  await page.setViewportSize({ width: 1440, height: slideHeight });
  await expect
    .poll(async () => {
      const box = await menu(page).boundingBox();
      return box ? Math.round(box.y + box.height) : null;
    })
    .toBe(slideHeight);
  const slid = await menu(page).boundingBox();
  expect(slid!.height).toBeCloseTo(natural!.height, 0);

  // Taller than the window: pinned to the top, window-high, and the rows scroll inside it.
  await page.setViewportSize({ width: 1440, height: 480 });
  await expect.poll(async () => (await menu(page).boundingBox())?.y).toBe(0);
  const pinned = await menu(page).boundingBox();
  expect(pinned!.height).toBe(480);
  const scrolls = await menu(page).evaluate((element) => element.scrollHeight > element.clientHeight);
  expect(scrolls).toBe(true);

  // Pinned at y 0 the menu overlaps the top bar; its first row must still be the topmost thing there.
  const shareRow = menu(page).getByRole('menuitemcheckbox', { name: 'Share list' });
  const shareVisible = await shareRow.evaluate((row) => {
    const box = row.getBoundingClientRect();
    return row.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
  });
  expect(shareVisible).toBe(true);

  await openRow.scrollIntoViewIfNeeded();
  const reached = await openRow.boundingBox();
  expect(reached!.y).toBeGreaterThanOrEqual(0);
  expect(reached!.y + reached!.height).toBeLessThanOrEqual(480);
  await openRow.click();
  await expect(page.getByRole('dialog', { name: 'Open list' })).toBeVisible();
});

test('a second tab adds to the history instead of overwriting it', async ({ page, context }) => {
  await openAccountWithLists(page);
  const second = await context.newPage();
  await openAccountWithLists(second);

  await openThroughPicker(page, 'Sectors');
  await openThroughPicker(second, 'Asia');
  await page.reload();
  await expect(page.locator('.wb-title-text')).toHaveText('Sectors');
  await openMenu(page);

  // Asia was picked last, in the other tab; Sectors, picked first, is not lost.
  expect(await recentNames(page)).toEqual(['Asia', 'Sectors', 'Watchlist']);
});

test('the menu stays above the Financials view and the top bar', async ({ page }) => {
  await openAccountWithLists(page);
  await openMenu(page);

  await page.locator('.chart-stage').evaluate((stage) => stage.setAttribute('data-workspace-view', 'financials'));

  await expect(page.locator('.wb-container')).toHaveCSS('z-index', '100');
});

test.describe('phone drawer', () => {
  test.use({ viewport: { width: 667, height: 375 }, hasTouch: true, isMobile: true });

  test('the menu pins to the window and its first row is not under the top bar', async ({ page }) => {
    await openAccountWithLists(page);
    await page.locator('.mobile-menu-command').first().click();
    await page.locator('button.account-row', { hasText: 'Watchlist' }).click();
    for (const name of ['Sectors', 'Asia']) await openThroughPicker(page, name);
    await openMenu(page);

    const box = await menu(page).boundingBox();
    expect(box!.y).toBe(0);
    expect(box!.height).toBe(375);
    const shareRow = menu(page).getByRole('menuitemcheckbox', { name: 'Share list' });
    const onTop = await shareRow.evaluate((row) => {
      const rect = row.getBoundingClientRect();
      return row.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2));
    });
    expect(onTop).toBe(true);
  });
});
