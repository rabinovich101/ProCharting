import { expect, type Page } from '@playwright/test';
import { getChartLayoutStorageKey } from '../../../features/chart/lib/chart-layout-storage';
import { buildTestSession } from './session';

export const TEST_ACCOUNT_LAYOUT_STORAGE_KEY = getChartLayoutStorageKey(buildTestSession().user.id);
export const GUEST_LAYOUT_STORAGE_KEY = getChartLayoutStorageKey(null);

/**
 * Waits until the app has written the signed-in account's layouts to `localStorage`. It does so
 * only after it has read `chart_layouts`, which is later than the first paint of the page, so a
 * spec that edits the stored layout must wait for this first.
 */
export const waitForStoredAccountLayout = async (page: Page) => {
  await expect
    .poll(() =>
      page.evaluate(
        (storageKey) =>
          JSON.parse(window.localStorage.getItem(storageKey) ?? '{"layouts":[]}').layouts.length,
        TEST_ACCOUNT_LAYOUT_STORAGE_KEY,
      ),
    )
    .toBeGreaterThan(0);
};
