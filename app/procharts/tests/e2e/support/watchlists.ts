import type { Page } from '@playwright/test';
import type { SavedWatchlists } from '../../../types/saved-watchlists';

export const TEST_WATCHLIST_CACHE_KEY =
  'procharting:watchlists:v2:user:00000000-0000-4000-8000-0000000000e2';

/** Existing UI specs start with a representative account list, independent of live services. */
export const mockSavedWatchlists = async (page: Page) => {
  await page.addInitScript(() => {
    if (localStorage.getItem('procharting:watchlist-lists:v1')) return;
    localStorage.setItem(
      'procharting:watchlist-lists:v1',
      JSON.stringify([
        {
          id: 'default',
          name: 'Watchlist',
          shared: false,
          createdAt: 1,
          updatedAt: 1,
          sections: [
            {
              id: 'default-section',
              name: 'Crypto',
              collapsed: false,
              symbols: [
                'BTCUSDT',
                'ETHUSDT',
                'SOLUSDT',
                'BNBUSDT',
                'XRPUSDT',
                'ADAUSDT',
                'DOGEUSDT',
                'AVAXUSDT',
                'LINKUSDT',
                'DOTUSDT',
                'LTCUSDT',
                'TRXUSDT',
              ],
            },
          ],
        },
      ]),
    );
    localStorage.setItem('procharting:watchlist-active:v1', 'default');
  });

  let row: { lists: SavedWatchlists['lists']; active_id: string | null } | null = null;
  await page.route('**/rest/v1/user_watchlists**', async (route) => {
    if (route.request().method() === 'GET') {
      await route.fulfill({ json: row ? [row] : [] });
      return;
    }
    const request = route.request();
    const data = request.postDataJSON() as {
      lists: SavedWatchlists['lists'];
      active_id: string | null;
    };
    if (!row || !request.headers().prefer?.includes('ignore-duplicates')) {
      row = { lists: data.lists, active_id: data.active_id };
    }
    await route.fulfill({ status: 201, body: '' });
  });
};
