import type { Page } from '@playwright/test';
import { mockSavedWatchlists } from './watchlists';

/**
 * The dev server the suite drives, and the `NEXT_PUBLIC_SUPABASE_URL` the browser
 * client is built with. Pointing GoTrue at the app's own origin keeps every
 * Supabase request same-origin, so `page.route()` can intercept all of it and no
 * request can reach a real project.
 */
export const E2E_BASE_URL = 'http://127.0.0.1:3100';

/** Not a real key. `createClient()` only requires a non-empty string. */
export const E2E_SUPABASE_PUBLISHABLE_KEY = 'sb_publishable_e2e_local_only';

export const E2E_SUPABASE_URL = E2E_BASE_URL;

// supabase-js derives this from the URL: `sb-${hostname.split('.')[0]}-auth-token`.
const AUTH_STORAGE_KEY = `sb-${new URL(E2E_SUPABASE_URL).hostname.split('.')[0]}-auth-token`;

const TEST_USER_ID = '00000000-0000-4000-8000-0000000000e2';
const TEST_USER_EMAIL = 'e2e-tester@example.com';

/**
 * The `reader` parameter of the chart's earnings-marker requests to `/api/financials`
 * (`CHART_EARNINGS_READER` in features/chart/lib/use-chart-earnings.ts).
 */
export const CHART_EARNINGS_READER = 'chart-earnings';

/** Pages whose spec answers the chart's earnings requests itself (`installFinancialsMocks`). */
const pagesWithChartEarningsMocks = new WeakSet<Page>();

/** Called by a mock that answers `reader=chart-earnings`: the account's default steps aside. */
export const markChartEarningsMocked = (page: Page) => {
  pagesWithChartEarningsMocks.add(page);
};

/**
 * `AuthGate` and the chart page both read the session through `getSession()`,
 * which returns whatever is in storage as long as it carries an `access_token`,
 * a `refresh_token` and an unexpired `expires_at` — no signature check, and no
 * network call. Dating the token a year out also keeps the auto-refresh ticker
 * asleep for the life of the run.
 */
export const buildTestSession = () => {
  const expiresAt = Math.floor(Date.now() / 1000) + 365 * 24 * 60 * 60;

  return {
    access_token: 'e2e-access-token',
    refresh_token: 'e2e-refresh-token',
    token_type: 'bearer',
    expires_in: 365 * 24 * 60 * 60,
    expires_at: expiresAt,
    user: {
      id: TEST_USER_ID,
      aud: 'authenticated',
      role: 'authenticated',
      email: TEST_USER_EMAIL,
      email_confirmed_at: '2026-01-01T00:00:00.000Z',
      phone: '',
      confirmed_at: '2026-01-01T00:00:00.000Z',
      last_sign_in_at: '2026-01-01T00:00:00.000Z',
      app_metadata: { provider: 'google', providers: ['google'] },
      user_metadata: { email: TEST_USER_EMAIL, full_name: 'E2E Tester' },
      identities: [],
      created_at: '2026-01-01T00:00:00.000Z',
      updated_at: '2026-01-01T00:00:00.000Z',
      is_anonymous: false,
    },
  };
};

/**
 * Signs the page in before it loads, for the surfaces that require an account:
 * `/backtester` and `/scanner` behind `AuthGate`, and the chart page's
 * account-only timeframes and indicators.
 *
 * Accounts are OAuth-only, so there is no form to drive — the session is written
 * straight into the GoTrue storage key, the same shape a real handshake leaves
 * behind. Call it before `page.goto()`.
 */
export const signInAsTestUser = async (page: Page) => {
  await mockSavedWatchlists(page);
  await page.addInitScript(
    ([storageKey, session]) => {
      window.localStorage.setItem(storageKey as string, JSON.stringify(session));
    },
    [AUTH_STORAGE_KEY, buildTestSession()] as const,
  );

  // Nothing should need the network with an unexpired session, but a stray call
  // must not fall through to the app's `/auth/v1/*` rewrite and hang the test.
  await page.route('**/auth/v1/**', async (route) => {
    const url = new URL(route.request().url());

    if (url.pathname.endsWith('/token')) {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(buildTestSession()),
      });
      return;
    }

    if (url.pathname.endsWith('/user')) {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(buildTestSession().user),
      });
      return;
    }

    await route.fulfill({ status: 204, body: '' });
  });

  // Signed in, a stock chart asks `/api/financials` for its earnings markers. The e2e server
  // cannot verify this session's token and would answer 401, a console error in every signed-in
  // stock spec, so the account has no earnings data unless a spec mocks it. A page route that
  // steps aside for `installFinancialsMocks` in whatever order the two are installed. Not a
  // context route: that intercepts the context's other pages too, and scanner.spec's second tab
  // then could not open `/favicon.ico` (net::ERR_ABORTED).
  await page.route(
    (url) =>
      url.pathname === '/api/financials' &&
      url.searchParams.get('reader') === CHART_EARNINGS_READER,
    (route) => {
      if (pagesWithChartEarningsMocks.has(page)) return route.fallback();
      const chartKey = new URL(route.request().url()).searchParams.get('symbol') ?? '';
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        headers: { 'cache-control': 'private, no-store' },
        body: JSON.stringify({
          status: 'unavailable',
          symbol: chartKey.replace(/^STOCK:/, ''),
          reason: 'no-data',
        }),
      });
    },
  );
};
