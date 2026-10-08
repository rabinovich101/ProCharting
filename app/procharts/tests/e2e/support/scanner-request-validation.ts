import type { Route } from '@playwright/test';

import { parseScannerSearchParams, ScannerQueryError } from '../../../lib/scanner';

/**
 * Answers a mocked `/api/scanner` request with the route's own 400 when the route's parser would
 * refuse it, and returns whether it did. The scanner specs fulfill the route themselves, so
 * without this a UI flow that sends a condition the route rejects would pass here and show users
 * an error in production.
 */
export const refuseInvalidScannerRequest = async (route: Route, url: URL): Promise<boolean> => {
  try {
    parseScannerSearchParams(url.searchParams);
    return false;
  } catch (error) {
    if (!(error instanceof ScannerQueryError)) throw error;
    await route.fulfill({
      status: 400,
      contentType: 'application/json',
      body: JSON.stringify({ error: { code: 'INVALID_INPUT', message: error.message } }),
    });
    return true;
  }
};
