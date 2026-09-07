import { expect, test } from '@playwright/test';
import { signInAsTestUser } from './support/session';

const savedList = (name: string) => ({
  id: 'real-list',
  name,
  shared: false,
  createdAt: 1,
  updatedAt: 2,
  sections: [
    { id: 'real-section', name: 'Saved stocks', collapsed: false, symbols: ['STOCK:AAPL'] },
  ],
});

test('account DB replaces browser demo lists, saves edits, and refreshes from another client', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await signInAsTestUser(page);
  let row = { lists: [savedList('My real DB list')], active_id: 'real-list' };
  const writes: unknown[] = [];
  await page.route('**/rest/v1/user_watchlists**', async (route) => {
    const request = route.request();
    if (request.method() === 'GET') {
      expect(new URL(request.url()).searchParams.get('user_id')).toBe(
        'eq.00000000-0000-4000-8000-0000000000e2',
      );
      await route.fulfill({ json: [row] });
      return;
    }
    const body = request.postDataJSON();
    expect(body.user_id).toBe('00000000-0000-4000-8000-0000000000e2');
    writes.push(body);
    row = { lists: body.lists, active_id: body.active_id };
    await route.fulfill({ status: 201, body: '' });
  });
  await page.goto('/');
  await expect(page.locator('.wb-title-text')).toHaveText('My real DB list');
  await expect(page.locator('.wb-row-wrap')).toHaveCount(1);
  expect(writes).toHaveLength(0);

  await page.locator('.wb-section-row').click();
  await expect.poll(() => row.lists[0].sections[0].collapsed).toBe(true);
  await page.reload();
  await expect(page.locator('.wb-section-row')).toHaveAttribute('aria-expanded', 'false');

  row = { lists: [savedList('Updated on another client')], active_id: 'real-list' };
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(page.locator('.wb-title-text')).toHaveText('Updated on another client');
  await expect(page.locator('.wb-row-wrap')).toHaveCount(1);
  expect(errors).toEqual([]);
});

test('legacy website lists migrate once with their active selection', async ({ page }) => {
  await signInAsTestUser(page);
  await page.addInitScript(() => {
    localStorage.setItem(
      'procharting:watchlist-lists:v1',
      JSON.stringify([
        {
          id: 'legacy-real',
          name: 'My existing website watchlist',
          shared: false,
          createdAt: 100,
          updatedAt: 200,
          sections: [{ id: 'legacy-section', name: '', collapsed: false, symbols: ['STOCK:AAPL'] }],
        },
      ]),
    );
    localStorage.setItem('procharting:watchlist-active:v1', 'legacy-real');
  });
  await page.goto('/');
  await expect(page.locator('.wb-title-text')).toHaveText('My existing website watchlist');
  await expect(page.locator('.wb-row-wrap')).toHaveCount(1);
  await page.reload();
  await expect(page.locator('.wb-title-text')).toHaveText('My existing website watchlist');
  await expect(page.locator('.wb-row-wrap')).toHaveCount(1);
});

test('a DB outage shows retry without presenting demo lists or uploading fallback data', async ({
  page,
}) => {
  await signInAsTestUser(page);
  let offline = true;
  let writes = 0;
  await page.route('**/rest/v1/user_watchlists**', async (route) => {
    if (route.request().method() !== 'GET') writes += 1;
    await route.fulfill(
      offline
        ? { status: 503, json: { message: 'Fixture database unavailable' } }
        : { json: [{ lists: [savedList('Recovered account list')], active_id: 'real-list' }] },
    );
  });
  await page.goto('/');
  await expect(
    page.getByRole('status').filter({ hasText: 'Watchlists could not sync' }),
  ).toBeVisible();
  await expect(page.locator('.wb-row-wrap')).toHaveCount(0);
  expect(writes).toBe(0);
  offline = false;
  await page.getByRole('button', { name: 'Retry', exact: true }).click();
  await expect(page.locator('.wb-title-text')).toHaveText('Recovered account list');
  await expect(page.locator('.wb-row-wrap')).toHaveCount(1);
  expect(writes).toBe(0);
});
