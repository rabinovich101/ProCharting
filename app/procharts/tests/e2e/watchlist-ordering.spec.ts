import { expect, test, type Page } from '@playwright/test';

import { signInAsTestUser } from './support/session';
import { TEST_WATCHLIST_CACHE_KEY } from './support/watchlists';

const WATCHLIST_LISTS_STORAGE_KEY = 'procharting:watchlist-lists:v1';
const ACTIVE_WATCHLIST_STORAGE_KEY = 'procharting:watchlist-active:v1';
const SEEDED_STORAGE_KEY = 'procharting:e2e-watchlist-ordering-seeded';

const seededSections = [
  {
    id: 'technology',
    name: 'Technology',
    collapsed: false,
    symbols: ['STOCK:AAPL', 'STOCK:MSFT'],
  },
  {
    id: 'crypto',
    name: 'Crypto',
    collapsed: false,
    symbols: ['BTCUSDT', 'ETHUSDT'],
  },
  {
    id: 'empty',
    name: 'Empty',
    collapsed: false,
    symbols: [],
  },
];

const openSeededWatchlist = async (page: Page) => {
  await signInAsTestUser(page);
  await page.addInitScript(
    ([listsKey, activeKey, seededKey, sections]) => {
      if (window.localStorage.getItem(seededKey) === 'true') return;
      window.localStorage.setItem(
        listsKey,
        JSON.stringify([
          {
            id: 'ordering-test',
            name: 'Ordering test',
            shared: false,
            createdAt: 1,
            updatedAt: 1,
            sections,
          },
        ]),
      );
      window.localStorage.setItem(activeKey, 'ordering-test');
      window.localStorage.setItem(seededKey, 'true');
    },
    [
      WATCHLIST_LISTS_STORAGE_KEY,
      ACTIVE_WATCHLIST_STORAGE_KEY,
      SEEDED_STORAGE_KEY,
      seededSections,
    ] as const,
  );
  await page.goto('/');
  await expect(
    page.locator('.wb-section-row[data-watchlist-section-id="technology"]'),
  ).toBeVisible();
};

const savedSections = (page: Page) =>
  page.evaluate((storageKey) => {
    const lists = JSON.parse(window.localStorage.getItem(storageKey) ?? '{}').snapshot?.lists as {
      id: string;
      sections: { id: string; collapsed: boolean; symbols: string[] }[];
    }[];
    return lists?.find((list) => list.id === 'ordering-test')?.sections ?? [];
  }, TEST_WATCHLIST_CACHE_KEY);

const symbolRow = (page: Page, symbol: string) =>
  page.locator(`.wb-row-wrap[data-watchlist-symbol="${symbol}"]`);

test('stock rows drag within and across sections and persist after reload', async ({ page }) => {
  await openSeededWatchlist(page);

  const microsoft = symbolRow(page, 'STOCK:MSFT');
  const apple = symbolRow(page, 'STOCK:AAPL');
  const microsoftBounds = await microsoft.boundingBox();
  expect(microsoftBounds).not.toBeNull();
  await apple.dragTo(microsoft, {
    targetPosition: { x: 20, y: Math.max(1, (microsoftBounds?.height ?? 2) - 1) },
  });

  await expect
    .poll(async () => (await savedSections(page))[0]?.symbols)
    .toEqual(['STOCK:MSFT', 'STOCK:AAPL']);

  const bitcoin = symbolRow(page, 'BTCUSDT');
  await apple.dragTo(bitcoin, { targetPosition: { x: 20, y: 1 } });

  await expect
    .poll(async () => (await savedSections(page)).map((section) => section.symbols))
    .toEqual([['STOCK:MSFT'], ['STOCK:AAPL', 'BTCUSDT', 'ETHUSDT'], []]);

  await page.reload();
  await expect
    .poll(async () =>
      page
        .locator('.wb-row-wrap')
        .evaluateAll((rows) => rows.map((row) => row.getAttribute('data-watchlist-symbol'))),
    )
    .toEqual(['STOCK:MSFT', 'STOCK:AAPL', 'BTCUSDT', 'ETHUSDT']);
});

test('section headers drag into a new order and persist after reload', async ({ page }) => {
  await openSeededWatchlist(page);

  const technology = page.locator('.wb-section-row[data-watchlist-section-id="technology"]');
  const crypto = page.locator('.wb-section-row[data-watchlist-section-id="crypto"]');
  await crypto.dragTo(technology, { targetPosition: { x: 20, y: 1 } });

  await expect
    .poll(async () => (await savedSections(page)).map((section) => section.id))
    .toEqual(['crypto', 'technology', 'empty']);

  const dataTransfer = await page.evaluateHandle(() => new DataTransfer());
  const technologyBounds = await technology.boundingBox();
  expect(technologyBounds).not.toBeNull();
  await crypto.dispatchEvent('dragstart', { dataTransfer });
  await technology.dispatchEvent('dragover', {
    dataTransfer,
    clientX: (technologyBounds?.x ?? 0) + 20,
    clientY: (technologyBounds?.y ?? 0) + (technologyBounds?.height ?? 1) - 1,
  });

  const technologyGroup = page.locator(
    '.wb-section-group[data-watchlist-section-id="technology"]',
  );
  await expect(technologyGroup).toHaveAttribute('data-drop-position', 'after');

  await page.locator('.wb-watchlist-body').dispatchEvent('dragover', { dataTransfer });
  await expect(technologyGroup).not.toHaveAttribute('data-drop-position');

  await technology.dispatchEvent('dragover', {
    dataTransfer,
    clientX: (technologyBounds?.x ?? 0) + 20,
    clientY: (technologyBounds?.y ?? 0) + (technologyBounds?.height ?? 1) - 1,
  });

  // Hovering the dragged section itself must clear the previous valid target.
  await crypto.dispatchEvent('dragover', { dataTransfer });
  await expect(technologyGroup).not.toHaveAttribute('data-drop-position');

  await technology.dispatchEvent('dragover', {
    dataTransfer,
    clientX: (technologyBounds?.x ?? 0) + 20,
    clientY: (technologyBounds?.y ?? 0) + (technologyBounds?.height ?? 1) - 1,
  });
  await technology.dispatchEvent('drop', { dataTransfer });
  await expect
    .poll(async () => (await savedSections(page)).map((section) => section.id))
    .toEqual(['technology', 'crypto', 'empty']);

  await page.reload();
  await expect
    .poll(async () =>
      page
        .locator('.wb-section-row')
        .evaluateAll((rows) => rows.map((row) => row.getAttribute('data-watchlist-section-id'))),
    )
    .toEqual(['technology', 'crypto', 'empty']);
});

test('Alt+Arrow reorders the focused stock or section and announces the result', async ({ page }) => {
  await openSeededWatchlist(page);

  const appleButton = symbolRow(page, 'STOCK:AAPL').locator('.wb-row');
  await appleButton.focus();
  await appleButton.press('Alt+ArrowDown');

  await expect
    .poll(async () => (await savedSections(page))[0]?.symbols)
    .toEqual(['STOCK:MSFT', 'STOCK:AAPL']);
  await expect(appleButton).toBeFocused();
  await expect(page.locator('[aria-live="polite"]')).toContainText('Moved AAPL');

  const technology = page.locator('.wb-section-row[data-watchlist-section-id="technology"]');
  await technology.focus();
  await technology.press('Alt+ArrowDown');

  await expect
    .poll(async () => (await savedSections(page)).map((section) => section.id))
    .toEqual(['crypto', 'technology', 'empty']);
  await expect(technology).toBeFocused();
  await expect(page.locator('[aria-live="polite"]')).toContainText('Moved Technology');
});
