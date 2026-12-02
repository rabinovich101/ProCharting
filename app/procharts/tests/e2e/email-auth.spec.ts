import { expect, test, type Page, type Route } from '@playwright/test';

import {
  EMAIL_CONFIRMATION_PATH,
  PENDING_EMAIL_CONFIRMATION_STORAGE_KEY,
} from '../../features/auth/lib/pendingEmailConfirmation';
import { E2E_BASE_URL, E2E_SUPABASE_PUBLISHABLE_KEY } from './support/session';

const AUTH_STORAGE_KEY = 'sb-127-auth-token';
const TEST_USER_EMAIL = 'e2e-email@example.com';
const TEST_USER_ID = '00000000-0000-4000-8000-0000000000e3';
const RECOVERY_REFRESH_TOKEN = 'e2e-recovery-refresh-token';
const RECOVERY_ACCESS_TOKEN = [
  Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url'),
  Buffer.from(JSON.stringify({ exp: 4_102_444_800, sub: TEST_USER_ID })).toString('base64url'),
  Buffer.from('e2e-signature').toString('base64url'),
].join('.');

const TEST_USER = {
  id: TEST_USER_ID,
  aud: 'authenticated',
  role: 'authenticated',
  email: TEST_USER_EMAIL,
  email_confirmed_at: '2026-01-01T00:00:00.000Z',
  phone: '',
  confirmed_at: '2026-01-01T00:00:00.000Z',
  last_sign_in_at: '2026-01-01T00:00:00.000Z',
  app_metadata: { provider: 'email', providers: ['email'] },
  user_metadata: {
    display_name: 'E2E Email User',
    email: TEST_USER_EMAIL,
    email_verified: true,
  },
  identities: [],
  created_at: '2026-01-01T00:00:00.000Z',
  updated_at: '2026-01-01T00:00:00.000Z',
  is_anonymous: false,
};

const UNCONFIRMED_TEST_USER = {
  ...TEST_USER,
  confirmed_at: null,
  email_confirmed_at: null,
  last_sign_in_at: null,
  user_metadata: {
    ...TEST_USER.user_metadata,
    email_verified: false,
  },
};

const PASSWORD_SESSION = {
  access_token: 'e2e-password-access-token',
  refresh_token: 'e2e-password-refresh-token',
  token_type: 'bearer',
  expires_in: 60 * 60,
  user: TEST_USER,
};

const NORMAL_BROWSER_SESSION = {
  access_token: 'e2e-existing-browser-access-token',
  refresh_token: 'e2e-existing-browser-refresh-token',
  token_type: 'bearer',
  expires_in: 60 * 60,
  expires_at: 4_102_444_800,
  user: {
    ...TEST_USER,
    id: '00000000-0000-4000-8000-0000000000e4',
    email: 'existing-session@example.com',
    user_metadata: {
      display_name: 'Existing Browser Session',
      email: 'existing-session@example.com',
      email_verified: true,
    },
  },
};

const UNCONFIRMED_BROWSER_SESSION = {
  access_token: 'e2e-unconfirmed-access-token',
  refresh_token: 'e2e-unconfirmed-refresh-token',
  token_type: 'bearer',
  expires_in: 60 * 60,
  expires_at: 4_102_444_800,
  user: UNCONFIRMED_TEST_USER,
};

const CONFIRMED_PENDING_BROWSER_SESSION = {
  ...NORMAL_BROWSER_SESSION,
  access_token: 'e2e-confirmed-pending-access-token',
  refresh_token: 'e2e-confirmed-pending-refresh-token',
  user: TEST_USER,
};

interface CapturedAuthRequest {
  authorization: string | null;
  body: Record<string, unknown> | null;
  method: string;
  pathname: string;
  search: Record<string, string>;
}

interface AuthMockOptions {
  abortPasswordLoginRequest?: boolean;
  abortRecoveryUserRequest?: boolean;
  logoutDelayMs?: number;
  logoutFailures?: number;
  passwordLoginRequiresConfirmation?: boolean;
  recoveryIdentityMissing?: boolean;
  recoveryUserDelayMs?: number;
}

const jsonResponse = (route: Route, body: unknown, status = 200) =>
  route.fulfill({
    body: JSON.stringify(body),
    contentType: 'application/json',
    status,
  });

const installAuthMocks = async (
  page: Page,
  options: AuthMockOptions = {},
): Promise<CapturedAuthRequest[]> => {
  const requests: CapturedAuthRequest[] = [];
  let logoutFailuresRemaining = options.logoutFailures ?? 0;

  await page.route('**/auth/v1/**', async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const postData = request.postData();
    let body: Record<string, unknown> | null = null;
    if (postData) {
      body = request.postDataJSON() as Record<string, unknown>;
    }

    requests.push({
      authorization: request.headers().authorization ?? null,
      body,
      method: request.method(),
      pathname: url.pathname,
      search: Object.fromEntries(url.searchParams),
    });

    if (request.method() === 'POST' && url.pathname === '/auth/v1/signup') {
      await jsonResponse(route, TEST_USER);
      return;
    }

    if (
      request.method() === 'POST' &&
      url.pathname === '/auth/v1/token' &&
      url.searchParams.get('grant_type') === 'password'
    ) {
      if (options.abortPasswordLoginRequest) {
        await route.abort('connectionfailed');
        return;
      }
      if (options.passwordLoginRequiresConfirmation) {
        await jsonResponse(
          route,
          { code: 'email_not_confirmed', message: 'Email not confirmed' },
          400,
        );
        return;
      }
      await jsonResponse(route, PASSWORD_SESSION);
      return;
    }

    if (request.method() === 'POST' && url.pathname === '/auth/v1/resend') {
      await jsonResponse(route, {});
      return;
    }

    if (request.method() === 'POST' && url.pathname === '/auth/v1/recover') {
      // Unlike logout, resetPasswordForEmail always parses a JSON response.
      if (options.recoveryIdentityMissing) {
        await jsonResponse(route, { code: 'user_not_found', message: 'User not found' }, 400);
        return;
      }
      await jsonResponse(route, {});
      return;
    }

    if (request.method() === 'GET' && url.pathname === '/auth/v1/user') {
      if (options.abortRecoveryUserRequest) {
        await route.abort('connectionfailed');
        return;
      }
      if (options.recoveryUserDelayMs) {
        await new Promise((resolve) => setTimeout(resolve, options.recoveryUserDelayMs));
      }
      await jsonResponse(route, TEST_USER);
      return;
    }

    if (request.method() === 'PUT' && url.pathname === '/auth/v1/user') {
      await jsonResponse(route, TEST_USER);
      return;
    }

    if (request.method() === 'POST' && url.pathname === '/auth/v1/logout') {
      if (options.logoutDelayMs) {
        await new Promise((resolve) => setTimeout(resolve, options.logoutDelayMs));
      }
      if (logoutFailuresRemaining > 0) {
        logoutFailuresRemaining -= 1;
        await jsonResponse(
          route,
          {
            code: 'server_error',
            message: 'The authentication service is temporarily unavailable.',
          },
          503,
        );
        return;
      }
      await route.fulfill({ body: '', status: 204 });
      return;
    }

    await jsonResponse(
      route,
      { code: 'unexpected_auth_request', message: `${request.method()} ${url.pathname}` },
      500,
    );
  });

  return requests;
};

const createMockKlines = () => {
  const start = Date.UTC(2026, 0, 1, 0, 0, 0);
  return Array.from({ length: 120 }, (_unused, index) => {
    const open = 100 + Math.sin(index / 8) * 6 + index * 0.08;
    const close = open + Math.cos(index / 5) * 2;
    return [
      start + index * 60_000,
      open.toFixed(2),
      (Math.max(open, close) + 1.25).toFixed(2),
      (Math.min(open, close) - 1.1).toFixed(2),
      close.toFixed(2),
      (15_000 + index * 35).toFixed(2),
    ];
  });
};

const installChartMocks = async (page: Page) => {
  await page.addInitScript(() => {
    class MockWebSocket {
      static readonly CONNECTING = 0;
      static readonly OPEN = 1;
      static readonly CLOSING = 2;
      static readonly CLOSED = 3;

      readyState = MockWebSocket.CONNECTING;
      onclose: ((event: Event) => void) | null = null;
      onerror: ((event: Event) => void) | null = null;
      onmessage: ((event: MessageEvent) => void) | null = null;
      onopen: ((event: Event) => void) | null = null;

      constructor(readonly url: string) {
        window.setTimeout(() => {
          this.readyState = MockWebSocket.OPEN;
          this.onopen?.(new Event('open'));
        }, 0);
      }

      addEventListener() {}
      removeEventListener() {}
      send() {}

      close() {
        this.readyState = MockWebSocket.CLOSED;
        this.onclose?.(new Event('close'));
      }
    }

    Object.assign(window, { WebSocket: MockWebSocket });
  });

  await page.route(
    (url) => url.pathname === '/api/binance/tickers',
    async (route) => {
      await jsonResponse(route, {
        tickers: [
          { symbol: 'BTCUSDT', base: 'BTC', quote: 'USDT' },
          { symbol: 'ETHUSDT', base: 'ETH', quote: 'USDT' },
        ],
      });
    },
  );
  await page.route(
    (url) => url.pathname === '/api/binance',
    async (route) => {
      await jsonResponse(route, createMockKlines());
    },
  );
  await page.route(
    (url) => url.pathname === '/api/indicators',
    async (route) => {
      await jsonResponse(route, { indicators: [] });
    },
  );
  await page.route(
    (url) => url.pathname === '/api/user-tracking',
    async (route) => {
      await route.fulfill({ body: '', status: 204 });
    },
  );
  await page.route(
    (url) => url.pathname.startsWith('/rest/v1/'),
    async (route) => {
      if (route.request().method() === 'GET') {
        await jsonResponse(route, []);
        return;
      }
      await route.fulfill({ body: '', status: 204 });
    },
  );
  await page.route('https://www.googletagmanager.com/gtag/js**', async (route) => {
    await route.fulfill({ body: '', contentType: 'application/javascript', status: 200 });
  });
};

const openChart = async (page: Page) => {
  await installChartMocks(page);
  await page.goto('/');
  await expect(page.getByRole('button', { name: 'Sign up' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Log in' })).toBeVisible();
};

const findAuthRequests = (requests: CapturedAuthRequest[], method: string, pathname: string) =>
  requests.filter((request) => request.method === method && request.pathname === pathname);

const seedNormalBrowserSession = async (page: Page) => {
  await page.addInitScript(
    ([storageKey, session]) => {
      window.localStorage.setItem(storageKey as string, JSON.stringify(session));
    },
    [AUTH_STORAGE_KEY, NORMAL_BROWSER_SESSION] as const,
  );
};

const seedPendingEmailConfirmation = async (page: Page, email = TEST_USER_EMAIL) => {
  await page.addInitScript(
    ([storageKey, pendingEmail]) => {
      window.localStorage.setItem(
        storageKey as string,
        JSON.stringify({ email: pendingEmail, version: 1 }),
      );
    },
    [PENDING_EMAIL_CONFIRMATION_STORAGE_KEY, email] as const,
  );
};

const seedUnconfirmedBrowserSession = async (page: Page) => {
  await page.addInitScript(
    ([storageKey, session]) => {
      window.localStorage.setItem(storageKey as string, JSON.stringify(session));
    },
    [AUTH_STORAGE_KEY, UNCONFIRMED_BROWSER_SESSION] as const,
  );
};

const seedConfirmedPendingBrowserSession = async (page: Page) => {
  await page.addInitScript(
    ([storageKey, session]) => {
      window.localStorage.setItem(storageKey as string, JSON.stringify(session));
    },
    [AUTH_STORAGE_KEY, CONFIRMED_PENDING_BROWSER_SESSION] as const,
  );
};

const recoveryUrl = (overrides: Record<string, string> = {}) => {
  const fragment = new URLSearchParams({
    access_token: RECOVERY_ACCESS_TOKEN,
    refresh_token: RECOVERY_REFRESH_TOKEN,
    type: 'recovery',
    ...overrides,
  });
  return `/auth/reset-password#${fragment.toString()}`;
};

test.describe('email authentication', () => {
  test('enforces signup policy and locks the new account at the confirmation checkpoint', async ({
    page,
  }) => {
    const authRequests = await installAuthMocks(page);
    await openChart(page);

    await page.getByRole('button', { name: 'Sign up' }).click();
    const dialog = page.getByRole('dialog', { name: 'Sign up' });
    await dialog
      .getByRole('textbox', { name: 'Display name (optional)', exact: true })
      .fill('Chart Tester');
    await dialog
      .getByRole('textbox', { name: 'Email', exact: true })
      .fill('chart-tester@example.com');
    await dialog.getByRole('textbox', { name: 'Password', exact: true }).fill('testing-password');
    await dialog.getByRole('button', { name: 'Sign up', exact: true }).click();

    await expect(dialog.getByText('Secure password missing:')).toBeVisible();
    expect(findAuthRequests(authRequests, 'POST', '/auth/v1/signup')).toHaveLength(0);

    await dialog.getByRole('button', { name: 'Generate secure password' }).click();
    const generatedPassword = await dialog
      .getByRole('textbox', { name: 'Password', exact: true })
      .inputValue();
    expect(generatedPassword.length).toBeGreaterThanOrEqual(15);
    expect(generatedPassword.length).toBeLessThanOrEqual(128);
    await expect(dialog.locator('.auth-password-requirements li.missing')).toHaveCount(0);

    await dialog.getByRole('button', { name: 'Sign up', exact: true }).click();
    await expect(page).toHaveURL(`${E2E_BASE_URL}${EMAIL_CONFIRMATION_PATH}`);
    await expect(page.getByRole('heading', { name: 'Check your inbox' })).toBeVisible();
    await expect(page.getByText('chart-tester@example.com', { exact: true })).toBeVisible();

    const signupRequests = findAuthRequests(authRequests, 'POST', '/auth/v1/signup');
    expect(signupRequests).toHaveLength(1);
    expect(signupRequests[0]).toMatchObject({
      authorization: `Bearer ${E2E_SUPABASE_PUBLISHABLE_KEY}`,
      body: {
        data: { display_name: 'Chart Tester' },
        email: 'chart-tester@example.com',
        password: generatedPassword,
      },
      search: { redirect_to: `${E2E_BASE_URL}${EMAIL_CONFIRMATION_PATH}` },
    });
    await expect
      .poll(() =>
        page.evaluate((storageKey) => window.localStorage.getItem(storageKey), AUTH_STORAGE_KEY),
      )
      .toBeNull();
    await expect
      .poll(() =>
        page.evaluate(
          (storageKey) => window.localStorage.getItem(storageKey),
          PENDING_EMAIL_CONFIRMATION_STORAGE_KEY,
        ),
      )
      .toBe(JSON.stringify({ email: 'chart-tester@example.com', version: 1 }));

    const resendButton = page.getByRole('button', { name: 'Resend confirmation' });
    await resendButton.click();
    await expect(page.getByText(/If confirmation is still required/i)).toBeVisible();
    await expect(resendButton).toBeFocused();
    const resendRequests = findAuthRequests(authRequests, 'POST', '/auth/v1/resend');
    expect(resendRequests).toHaveLength(1);
    expect(resendRequests[0]).toMatchObject({
      authorization: `Bearer ${E2E_SUPABASE_PUBLISHABLE_KEY}`,
      body: { email: 'chart-tester@example.com', type: 'signup' },
      search: { redirect_to: `${E2E_BASE_URL}${EMAIL_CONFIRMATION_PATH}` },
    });

    await page.goto('/scanner');
    await expect(page).toHaveURL(`${E2E_BASE_URL}${EMAIL_CONFIRMATION_PATH}`);
    await page.reload();
    await expect(page.getByRole('heading', { name: 'Check your inbox' })).toBeVisible();
  });

  test('logs in an existing account without applying the new-password policy', async ({ page }) => {
    const authRequests = await installAuthMocks(page);
    await openChart(page);

    await page.getByRole('button', { name: 'Log in' }).click();
    const dialog = page.getByRole('dialog', { name: 'Log in' });
    await dialog.getByRole('textbox', { name: 'Email', exact: true }).fill(TEST_USER_EMAIL);
    await dialog.getByRole('textbox', { name: 'Password', exact: true }).fill('legacy-pass');
    await dialog.getByRole('button', { name: 'Log in', exact: true }).click();

    await expect(
      page.getByRole('button', { name: `Signed in as ${TEST_USER_EMAIL}. Sign out` }),
    ).toBeVisible();

    const loginRequests = findAuthRequests(authRequests, 'POST', '/auth/v1/token');
    expect(loginRequests).toHaveLength(1);
    expect(loginRequests[0]).toMatchObject({
      authorization: `Bearer ${E2E_SUPABASE_PUBLISHABLE_KEY}`,
      body: {
        email: TEST_USER_EMAIL,
        password: 'legacy-pass',
      },
      search: { grant_type: 'password' },
    });
    await expect
      .poll(async () => {
        const stored = await page.evaluate(
          (storageKey) => window.localStorage.getItem(storageKey),
          AUTH_STORAGE_KEY,
        );
        return stored ? JSON.parse(stored).access_token : null;
      })
      .toBe(PASSWORD_SESSION.access_token);
  });

  test('returns an unconfirmed password login to the persistent checkpoint', async ({ page }) => {
    await installAuthMocks(page, { passwordLoginRequiresConfirmation: true });
    await openChart(page);

    await page.getByRole('button', { name: 'Log in' }).click();
    const dialog = page.getByRole('dialog', { name: 'Log in' });
    await dialog.getByRole('textbox', { name: 'Email', exact: true }).fill(TEST_USER_EMAIL);
    await dialog.getByRole('textbox', { name: 'Password', exact: true }).fill('legacy-pass');
    await dialog.getByRole('button', { name: 'Log in', exact: true }).click();

    await expect(page).toHaveURL(`${E2E_BASE_URL}${EMAIL_CONFIRMATION_PATH}`);
    await expect(page.getByText(TEST_USER_EMAIL, { exact: true })).toBeVisible();
    await expect(page.getByText('Email or password is incorrect.')).toHaveCount(0);
    await expect
      .poll(() =>
        page.evaluate(
          (storageKey) => window.localStorage.getItem(storageKey),
          PENDING_EMAIL_CONFIRMATION_STORAGE_KEY,
        ),
      )
      .toBe(JSON.stringify({ email: TEST_USER_EMAIL, version: 1 }));
  });

  test('keeps the checkpoint after sign-out and restores it on a later visit', async ({ page }) => {
    await installAuthMocks(page);
    await seedUnconfirmedBrowserSession(page);
    await page.goto('/');

    await expect(page).toHaveURL(`${E2E_BASE_URL}${EMAIL_CONFIRMATION_PATH}`);
    await expect
      .poll(() =>
        page.evaluate(
          (storageKey) => window.localStorage.getItem(storageKey),
          PENDING_EMAIL_CONFIRMATION_STORAGE_KEY,
        ),
      )
      .toBe(JSON.stringify({ email: TEST_USER_EMAIL, version: 1 }));

    await page.getByRole('button', { name: `Sign out of ${TEST_USER_EMAIL}` }).click();
    await expect(
      page.getByText('Signed out. This confirmation checkpoint will remain when you return.'),
    ).toBeVisible();
    await expect(page.getByRole('status')).toBeFocused();
    await expect
      .poll(() =>
        page.evaluate((storageKey) => window.localStorage.getItem(storageKey), AUTH_STORAGE_KEY),
      )
      .toBeNull();

    await page.goto('/');
    await expect(page).toHaveURL(`${E2E_BASE_URL}${EMAIL_CONFIRMATION_PATH}`);
    await expect(page.getByText(TEST_USER_EMAIL, { exact: true })).toBeVisible();
  });

  test('reports a failed remote sign-out while this device stays signed out', async ({ page }) => {
    const authRequests = await installAuthMocks(page, { logoutFailures: 1 });
    await seedUnconfirmedBrowserSession(page);
    await page.goto('/');

    await expect(page).toHaveURL(`${E2E_BASE_URL}${EMAIL_CONFIRMATION_PATH}`);
    await expect
      .poll(() =>
        page.evaluate(
          (storageKey) => window.localStorage.getItem(storageKey),
          PENDING_EMAIL_CONFIRMATION_STORAGE_KEY,
        ),
      )
      .toBe(JSON.stringify({ email: TEST_USER_EMAIL, version: 1 }));
    await page.getByRole('button', { name: `Sign out of ${TEST_USER_EMAIL}` }).click();
    const notice = page.getByRole('region', { name: 'Check your inbox' }).getByRole('alert');
    await expect(notice).toHaveText(
      'You are logged out on this device. Other sessions could not be signed out.',
    );
    await expect(notice).toBeFocused();
    await expect(page.getByRole('button', { name: `Sign out of ${TEST_USER_EMAIL}` })).toHaveCount(0);
    expect(findAuthRequests(authRequests, 'POST', '/auth/v1/logout')).toHaveLength(1);
    expect(
      await page.evaluate((storageKey) => window.localStorage.getItem(storageKey), AUTH_STORAGE_KEY),
    ).toBeNull();
    expect(
      await page.evaluate(
        (storageKey) => window.localStorage.getItem(storageKey),
        PENDING_EMAIL_CONFIRMATION_STORAGE_KEY,
      ),
    ).toBe(JSON.stringify({ email: TEST_USER_EMAIL, version: 1 }));
  });

  test('clears the checkpoint when a confirmed session returns', async ({ page }) => {
    await installAuthMocks(page);
    await installChartMocks(page);
    await seedPendingEmailConfirmation(page);
    await seedConfirmedPendingBrowserSession(page);
    await page.goto(EMAIL_CONFIRMATION_PATH);

    await expect.poll(() => new URL(page.url()).pathname).toBe('/');
    await expect(
      page.getByRole('button', { name: `Signed in as ${TEST_USER_EMAIL}. Sign out` }),
    ).toBeVisible();
    await expect
      .poll(() =>
        page.evaluate(
          (storageKey) => window.localStorage.getItem(storageKey),
          PENDING_EMAIL_CONFIRMATION_STORAGE_KEY,
        ),
      )
      .toBeNull();
  });

  test('retains the pending checkpoint for a different confirmed account', async ({ page }) => {
    await installAuthMocks(page);
    await seedPendingEmailConfirmation(page);
    await seedNormalBrowserSession(page);
    await page.goto('/');

    await expect(page).toHaveURL(`${E2E_BASE_URL}${EMAIL_CONFIRMATION_PATH}`);
    await expect(page.getByText(TEST_USER_EMAIL, { exact: true })).toBeVisible();
    await expect(
      page.getByRole('button', { name: 'Sign out of existing-session@example.com' }),
    ).toBeVisible();
    await expect
      .poll(() =>
        page.evaluate(
          (storageKey) => window.localStorage.getItem(storageKey),
          PENDING_EMAIL_CONFIRMATION_STORAGE_KEY,
        ),
      )
      .toBe(JSON.stringify({ email: TEST_USER_EMAIL, version: 1 }));
  });

  test('locks an already-open tab when registration starts in another tab', async ({
    context,
    page,
  }) => {
    await installAuthMocks(page);
    await installChartMocks(page);
    await page.goto('/');
    await expect(page.getByRole('button', { name: 'Sign up' })).toBeVisible();

    const otherPage = await context.newPage();
    await installAuthMocks(otherPage);
    await installChartMocks(otherPage);
    await otherPage.goto('/');
    await expect(otherPage.getByRole('button', { name: 'Sign up' })).toBeVisible();

    await page.evaluate(
      ([storageKey, email]) => {
        window.localStorage.setItem(storageKey, JSON.stringify({ email, version: 1 }));
      },
      [PENDING_EMAIL_CONFIRMATION_STORAGE_KEY, TEST_USER_EMAIL] as const,
    );

    await expect(otherPage).toHaveURL(`${E2E_BASE_URL}${EMAIL_CONFIRMATION_PATH}`);
    await expect(otherPage.getByText(TEST_USER_EMAIL, { exact: true })).toBeVisible();
  });

  test('consumes the confirmation link before unlocking the workspace', async ({ page }) => {
    await installAuthMocks(page);
    await installChartMocks(page);
    await seedPendingEmailConfirmation(page);
    const callback = new URLSearchParams({
      access_token: RECOVERY_ACCESS_TOKEN,
      expires_in: '3600',
      refresh_token: RECOVERY_REFRESH_TOKEN,
      token_type: 'bearer',
      type: 'signup',
    });

    await page.goto(`${EMAIL_CONFIRMATION_PATH}#${callback.toString()}`);

    await expect.poll(() => new URL(page.url()).pathname).toBe('/');
    await expect.poll(() => new URL(page.url()).hash).toBe('');
    await expect(
      page.getByRole('button', { name: `Signed in as ${TEST_USER_EMAIL}. Sign out` }),
    ).toBeVisible();
    await expect
      .poll(() =>
        page.evaluate(
          (storageKey) => window.localStorage.getItem(storageKey),
          PENDING_EMAIL_CONFIRMATION_STORAGE_KEY,
        ),
      )
      .toBeNull();
  });

  test('reports an auth-service outage without blaming the submitted credentials', async ({
    page,
  }) => {
    await installAuthMocks(page, { abortPasswordLoginRequest: true });
    await openChart(page);

    await page.getByRole('button', { name: 'Log in' }).click();
    const dialog = page.getByRole('dialog', { name: 'Log in' });
    await dialog.getByRole('textbox', { name: 'Email', exact: true }).fill(TEST_USER_EMAIL);
    await dialog.getByRole('textbox', { name: 'Password', exact: true }).fill('legacy-pass');
    await dialog.getByRole('button', { name: 'Log in', exact: true }).click();

    await expect(
      dialog.getByText(
        'Secure sign-in is temporarily unavailable. Check your connection and try again.',
      ),
    ).toBeVisible();
    await expect(dialog.getByText('Email or password is incorrect.')).toHaveCount(0);
    await expect(dialog.getByRole('button', { name: 'Log in', exact: true })).toBeEnabled();
  });

  test('sends an enumeration-safe forgot-password request to the dedicated reset route', async ({
    page,
  }) => {
    const authRequests = await installAuthMocks(page, { recoveryIdentityMissing: true });
    await openChart(page);

    await page.getByRole('button', { name: 'Log in' }).click();
    await page
      .getByRole('dialog', { name: 'Log in' })
      .getByRole('button', {
        name: 'Forgot password?',
      })
      .click();
    const dialog = page.getByRole('dialog', { name: 'Forgot password' });
    await dialog
      .getByRole('textbox', { name: 'Account email', exact: true })
      .fill('possibly-registered@example.com');
    await dialog.getByRole('button', { name: 'Send reset link' }).click();

    await expect(
      dialog.getByText(
        /If an account exists for possibly-registered@example\.com, a secure reset link is on its way/i,
      ),
    ).toBeVisible();
    await expect(dialog.getByText('Recovery request recorded')).toBeVisible();

    const recoverRequests = findAuthRequests(authRequests, 'POST', '/auth/v1/recover');
    expect(recoverRequests).toHaveLength(1);
    expect(recoverRequests[0]).toMatchObject({
      authorization: `Bearer ${E2E_SUPABASE_PUBLISHABLE_KEY}`,
      body: { email: 'possibly-registered@example.com' },
      search: { redirect_to: `${E2E_BASE_URL}/auth/reset-password` },
    });
  });
});

test.describe('authentication accessibility and responsive behavior', () => {
  test('recaptures escaped focus, closes on Escape, and restores the opener', async ({ page }) => {
    await installAuthMocks(page);
    await openChart(page);

    const loginOpener = page.locator('.top-command-bar').getByRole('button', { name: 'Log in' });
    await loginOpener.click();
    const dialog = page.getByRole('dialog', { name: 'Log in' });
    const closeButton = dialog.getByRole('button', { name: 'Close account access' });
    await expect(dialog.getByRole('textbox', { name: 'Email', exact: true })).toBeFocused();

    await page.evaluate(() => {
      const outsideButton = document.createElement('button');
      outsideButton.id = 'e2e-outside-modal-focus';
      outsideButton.textContent = 'Outside modal';
      document.body.append(outsideButton);
      outsideButton.focus();
    });
    await page.keyboard.press('Tab');
    await expect(closeButton).toBeFocused();

    await page.locator('#e2e-outside-modal-focus').focus();
    await page.keyboard.press('Shift+Tab');
    await expect(dialog.getByRole('button', { name: 'Log in', exact: true })).toBeFocused();

    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await expect(loginOpener).toBeFocused();
  });

  test('moves focus to Done after an enumeration-safe recovery request succeeds', async ({
    page,
  }) => {
    await installAuthMocks(page);
    await openChart(page);

    await page.getByRole('button', { name: 'Log in' }).click();
    await page
      .getByRole('dialog', { name: 'Log in' })
      .getByRole('button', { name: 'Forgot password?' })
      .click();
    const dialog = page.getByRole('dialog', { name: 'Forgot password' });
    await dialog
      .getByRole('textbox', { name: 'Account email', exact: true })
      .fill('possibly-registered@example.com');
    await dialog.getByRole('button', { name: 'Send reset link' }).click();

    await expect(dialog.getByRole('button', { name: 'Done' })).toBeFocused();
  });

  test('exposes only the account dialog when it opens over an account gate', async ({ page }) => {
    await installAuthMocks(page);
    await installChartMocks(page);
    await page.goto('/scanner');

    const gate = page.getByRole('dialog', { name: 'Sign in to use the Screener' });
    await expect(gate).toBeVisible();
    await gate.getByRole('button', { name: 'Log in' }).click();

    await expect(page.getByRole('dialog', { name: 'Log in' })).toBeVisible();
    await expect(page.getByRole('dialog')).toHaveCount(1);
    await expect(page.locator('.auth-gate-veil')).toHaveAttribute('aria-hidden', 'true');
    await expect(page.locator('.auth-gate-veil')).toHaveAttribute('inert', '');

    await page
      .getByRole('dialog', { name: 'Log in' })
      .getByRole('button', { name: 'Close account access' })
      .click();
    await expect(page.getByRole('dialog', { name: 'Log in' })).toHaveCount(0);
    await expect(page.getByRole('dialog', { name: 'Sign in to use the Screener' })).toBeVisible();
    await expect(page.locator('.auth-gate-veil')).not.toHaveAttribute('aria-hidden', 'true');
    await expect(page.locator('.auth-gate-veil')).not.toHaveAttribute('inert', '');
  });

  test('contains the full signup surface at a 320px mobile viewport', async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 568 });
    await installAuthMocks(page);
    await openChart(page);

    await page.getByRole('button', { name: 'Sign up' }).click();
    const dialog = page.getByRole('dialog', { name: 'Sign up' });
    await expect(dialog).toBeVisible();

    const containment = await dialog.evaluate((element) => {
      const bounds = element.getBoundingClientRect();
      return {
        bottom: bounds.bottom,
        documentClientWidth: document.documentElement.clientWidth,
        documentScrollWidth: document.documentElement.scrollWidth,
        left: bounds.left,
        right: bounds.right,
        top: bounds.top,
        viewportHeight: window.innerHeight,
        viewportWidth: window.innerWidth,
      };
    });
    expect(containment.left).toBeGreaterThanOrEqual(0);
    expect(containment.right).toBeLessThanOrEqual(containment.viewportWidth);
    expect(containment.top).toBeGreaterThanOrEqual(0);
    expect(containment.bottom).toBeLessThanOrEqual(containment.viewportHeight);
    expect(containment.documentScrollWidth).toBeLessThanOrEqual(containment.documentClientWidth);
  });

  test('keeps the confirmation page accessible on mobile and with reduced motion', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 320, height: 568 });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await installAuthMocks(page);
    await seedPendingEmailConfirmation(page);
    await page.goto(EMAIL_CONFIRMATION_PATH);

    const heading = page.getByRole('heading', { name: 'Check your inbox' });
    const card = page.locator('.email-confirmation-card');
    await expect(heading).toBeFocused();
    await expect(page.getByRole('button', { name: 'Resend confirmation' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Log in after confirming' })).toBeVisible();

    const layout = await card.evaluate((element) => {
      const bounds = element.getBoundingClientRect();
      return {
        animationName: getComputedStyle(element).animationName,
        documentClientWidth: document.documentElement.clientWidth,
        documentScrollWidth: document.documentElement.scrollWidth,
        left: bounds.left,
        pulseAnimationName: getComputedStyle(document.querySelector('.email-confirmation-pulse')!)
          .animationName,
        right: bounds.right,
        viewportContent: document.querySelector('meta[name="viewport"]')?.getAttribute('content'),
        viewportWidth: window.innerWidth,
      };
    });

    expect(layout.left).toBeGreaterThanOrEqual(0);
    expect(layout.right).toBeLessThanOrEqual(layout.viewportWidth);
    expect(layout.documentScrollWidth).toBeLessThanOrEqual(layout.documentClientWidth);
    expect(layout.animationName).toBe('none');
    expect(layout.pulseAnimationName).toBe('none');
    expect(layout.viewportContent).toContain('maximum-scale=5');
  });
});

test.describe('password recovery', () => {
  test('isolates the recovery session, updates the password, closes it globally, and scrubs history', async ({
    page,
  }) => {
    const authRequests = await installAuthMocks(page);
    await seedNormalBrowserSession(page);
    await page.goto('/auth/reset-password?history=before');
    await expect(page.getByText(/This recovery link is invalid or expired/i)).toBeVisible();

    await page.goto(recoveryUrl());
    const newPasswordInput = page.getByRole('textbox', { name: 'New password', exact: true });
    const confirmationInput = page.getByRole('textbox', {
      name: 'Confirm new password',
      exact: true,
    });
    await expect(newPasswordInput).toBeVisible();
    await expect(page.getByText(/Recovery session verified/i)).toBeVisible();
    expect(new URL(page.url()).hash).toBe('');

    const recoveryUserRequests = findAuthRequests(authRequests, 'GET', '/auth/v1/user');
    expect(recoveryUserRequests).toHaveLength(1);
    expect(recoveryUserRequests[0]?.authorization).toBe(`Bearer ${RECOVERY_ACCESS_TOKEN}`);

    await newPasswordInput.fill('testing-password');
    await confirmationInput.fill('testing-password');
    await expect(confirmationInput).not.toHaveAttribute('aria-invalid', 'true');
    await expect(confirmationInput).not.toHaveAttribute('aria-describedby');
    await expect(confirmationInput).not.toHaveAttribute('aria-errormessage');

    await confirmationInput.fill('mismatched-password');
    const confirmationError = page.getByText('Passwords do not match yet.');
    await expect(confirmationError).toHaveAttribute('id', 'reset-password-confirmation-error');
    await expect(confirmationInput).toHaveAttribute('aria-invalid', 'true');
    await expect(confirmationInput).toHaveAttribute(
      'aria-describedby',
      'reset-password-confirmation-error',
    );
    await expect(confirmationInput).toHaveAttribute(
      'aria-errormessage',
      'reset-password-confirmation-error',
    );

    await confirmationInput.fill('testing-password');
    await expect(confirmationInput).not.toHaveAttribute('aria-invalid');
    await expect(confirmationInput).not.toHaveAttribute('aria-describedby');
    await expect(confirmationInput).not.toHaveAttribute('aria-errormessage');
    await page.getByRole('button', { name: 'Update password' }).click();
    await expect(page.getByText('Secure password missing:')).toBeVisible();
    expect(findAuthRequests(authRequests, 'PUT', '/auth/v1/user')).toHaveLength(0);

    await page.getByRole('button', { name: 'Generate secure password' }).click();
    const generatedPassword = await newPasswordInput.inputValue();
    await confirmationInput.fill(generatedPassword);
    await page.getByRole('button', { name: 'Update password' }).click();

    await expect(page.getByText('Credential rotation complete')).toBeVisible();
    const updateRequests = findAuthRequests(authRequests, 'PUT', '/auth/v1/user');
    const logoutRequests = findAuthRequests(authRequests, 'POST', '/auth/v1/logout');
    expect(updateRequests).toHaveLength(1);
    expect(updateRequests[0]).toMatchObject({
      authorization: `Bearer ${RECOVERY_ACCESS_TOKEN}`,
      body: { password: generatedPassword },
    });
    expect(logoutRequests).toHaveLength(1);
    expect(logoutRequests[0]).toMatchObject({
      authorization: `Bearer ${RECOVERY_ACCESS_TOKEN}`,
      search: { scope: 'global' },
    });
    expect(authRequests.indexOf(updateRequests[0]!)).toBeLessThan(
      authRequests.indexOf(logoutRequests[0]!),
    );

    const storedSession = await page.evaluate(
      (storageKey) => window.localStorage.getItem(storageKey),
      AUTH_STORAGE_KEY,
    );
    expect(storedSession ? JSON.parse(storedSession) : null).toEqual(NORMAL_BROWSER_SESSION);

    await page.goBack();
    expect(page.url()).not.toContain(RECOVERY_ACCESS_TOKEN);
    expect(page.url()).not.toContain(RECOVERY_REFRESH_TOKEN);
    await page.goForward();
    expect(new URL(page.url()).hash).toBe('');
    expect(page.url()).not.toContain(RECOVERY_ACCESS_TOKEN);
    expect(page.url()).not.toContain(RECOVERY_REFRESH_TOKEN);
  });

  test('does not authorize an incomplete recovery callback from an existing browser session', async ({
    page,
  }) => {
    const authRequests = await installAuthMocks(page);
    await seedNormalBrowserSession(page);
    await page.goto(recoveryUrl({ access_token: RECOVERY_ACCESS_TOKEN, refresh_token: '' }));

    await expect(page.getByText(/This recovery link is invalid or expired/i)).toBeVisible();
    await expect(page.getByRole('textbox', { name: 'New password', exact: true })).toHaveCount(0);
    expect(findAuthRequests(authRequests, 'GET', '/auth/v1/user')).toHaveLength(0);
    const storedSession = await page.evaluate(
      (storageKey) => window.localStorage.getItem(storageKey),
      AUTH_STORAGE_KEY,
    );
    expect(storedSession ? JSON.parse(storedSession) : null).toEqual(NORMAL_BROWSER_SESSION);
  });

  test('fails closed when the recovery-session validation request is rejected', async ({
    page,
  }) => {
    const authRequests = await installAuthMocks(page, { abortRecoveryUserRequest: true });
    await page.goto(recoveryUrl());

    await expect(page.getByText(/This recovery link is invalid or expired/i)).toBeVisible();
    await expect(page.getByRole('textbox', { name: 'New password', exact: true })).toHaveCount(0);
    expect(findAuthRequests(authRequests, 'GET', '/auth/v1/user')).toHaveLength(1);
    expect(findAuthRequests(authRequests, 'PUT', '/auth/v1/user')).toHaveLength(0);
    expect(new URL(page.url()).hash).toBe('');
  });

  test('retries only secure sign-out when password update succeeds but logout initially fails', async ({
    page,
  }) => {
    const authRequests = await installAuthMocks(page, {
      logoutDelayMs: 500,
      logoutFailures: 1,
    });
    await page.goto(recoveryUrl());
    const newPasswordInput = page.getByRole('textbox', { name: 'New password', exact: true });
    const confirmationInput = page.getByRole('textbox', {
      name: 'Confirm new password',
      exact: true,
    });
    await expect(newPasswordInput).toBeVisible();

    await page.getByRole('button', { name: 'Generate secure password' }).click();
    const generatedPassword = await newPasswordInput.inputValue();
    await confirmationInput.fill(generatedPassword);
    await page.getByRole('button', { name: 'Update password' }).click();

    await expect(page.getByRole('button', { name: 'Revoking sessions…' })).toBeFocused();
    await expect(page.getByRole('button', { name: 'Revoking sessions…' })).toHaveAttribute(
      'aria-disabled',
      'true',
    );
    await expect(page.getByRole('button', { name: 'Retry secure sign-out' })).toBeFocused();
    await expect(
      page.getByText(/Password updated, but refresh sessions could not be revoked/i),
    ).toBeVisible();
    expect(findAuthRequests(authRequests, 'PUT', '/auth/v1/user')).toHaveLength(1);
    expect(findAuthRequests(authRequests, 'POST', '/auth/v1/logout')).toHaveLength(1);

    await page.getByRole('button', { name: 'Retry secure sign-out' }).click();
    await expect(page.getByRole('button', { name: 'Revoking sessions…' })).toBeFocused();
    await expect(page.getByText('Credential rotation complete')).toBeVisible();
    await expect(page.getByRole('link', { name: 'Return to market desk' })).toBeFocused();
    expect(findAuthRequests(authRequests, 'PUT', '/auth/v1/user')).toHaveLength(1);
    expect(findAuthRequests(authRequests, 'POST', '/auth/v1/logout')).toHaveLength(2);
  });

  test('retries recovery logout with the current token after an expired session refreshes', async ({
    page,
  }) => {
    const authRequests = await installAuthMocks(page, { logoutFailures: 1 });
    const refreshTime = 4_102_444_860;
    const refreshedAccessToken = [
      RECOVERY_ACCESS_TOKEN.split('.')[0],
      Buffer.from(JSON.stringify({ exp: refreshTime + 3600, sub: TEST_USER_ID })).toString(
        'base64url',
      ),
      Buffer.from('e2e-refreshed-signature').toString('base64url'),
    ].join('.');
    const refreshRequests: Record<string, unknown>[] = [];
    await page.route(
      (url) =>
        url.pathname === '/auth/v1/token' && url.searchParams.get('grant_type') === 'refresh_token',
      async (route) => {
        refreshRequests.push(route.request().postDataJSON() as Record<string, unknown>);
        await jsonResponse(route, {
          ...PASSWORD_SESSION,
          access_token: refreshedAccessToken,
          refresh_token: 'e2e-refreshed-recovery-refresh-token',
        });
      },
    );
    await page.goto(recoveryUrl());
    const newPasswordInput = page.getByRole('textbox', { name: 'New password', exact: true });
    await expect(newPasswordInput).toBeVisible();
    await page.getByRole('button', { name: 'Generate secure password' }).click();
    await page
      .getByRole('textbox', { name: 'Confirm new password', exact: true })
      .fill(await newPasswordInput.inputValue());

    // Expire the initially validated JWT while leaving browser timers running.
    await page.clock.setFixedTime(new Date(refreshTime * 1000));
    await page.getByRole('button', { name: 'Update password' }).click();
    const retry = page.getByRole('button', { name: 'Retry secure sign-out' });
    await expect(retry).toBeVisible();
    await retry.click();
    await expect(page.getByText('Credential rotation complete')).toBeVisible();

    expect(refreshRequests).toEqual([{ refresh_token: RECOVERY_REFRESH_TOKEN }]);
    expect(findAuthRequests(authRequests, 'PUT', '/auth/v1/user')).toEqual([
      expect.objectContaining({ authorization: `Bearer ${refreshedAccessToken}` }),
    ]);
    expect(findAuthRequests(authRequests, 'POST', '/auth/v1/logout')).toEqual([
      expect.objectContaining({
        authorization: `Bearer ${refreshedAccessToken}`,
        search: { scope: 'global' },
      }),
      expect.objectContaining({
        authorization: `Bearer ${refreshedAccessToken}`,
        search: { scope: 'global' },
      }),
    ]);
  });

  test('stops recovery animation for reduced motion and keeps browser zoom enabled', async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await installAuthMocks(page, { recoveryUserDelayMs: 750 });
    await page.goto(recoveryUrl());

    const spinner = page.locator('.auth-recovery-spinner');
    await expect(spinner).toBeVisible();
    await expect
      .poll(() => spinner.evaluate((element) => getComputedStyle(element).animationName))
      .toBe('none');

    const viewport = await page.locator('meta[name="viewport"]').getAttribute('content');
    expect(viewport).toMatch(/width=device-width/i);
    expect(viewport).toMatch(/user-scalable=yes/i);
    expect(viewport).not.toMatch(/maximum-scale=1|user-scalable=no/i);
    await expect(page.getByText(/Recovery session verified/i)).toBeVisible();
  });

  test('scrubs query callback credentials and fails closed without a hash session', async ({
    page,
  }) => {
    const authRequests = await installAuthMocks(page);
    const query = new URLSearchParams({
      access_token: RECOVERY_ACCESS_TOKEN,
      provider_token: 'e2e-provider-token',
      refresh_token: RECOVERY_REFRESH_TOKEN,
      type: 'recovery',
    });

    await page.goto(`/auth/reset-password?${query.toString()}`);

    await expect(page.getByText(/This recovery link is invalid or expired/i)).toBeVisible();
    expect(new URL(page.url()).search).toBe('');
    expect(page.url()).not.toContain(RECOVERY_ACCESS_TOKEN);
    expect(page.url()).not.toContain(RECOVERY_REFRESH_TOKEN);
    expect(page.url()).not.toContain('e2e-provider-token');
    expect(findAuthRequests(authRequests, 'GET', '/auth/v1/user')).toHaveLength(0);
  });

  test('defers analytics until callback cleanup and never loads it on auth routes', async ({
    page,
  }) => {
    const analyticsRequests: string[] = [];
    page.on('request', (request) => {
      if (
        request.url().includes('googletagmanager.com') ||
        request.url().includes('google-analytics.com')
      ) {
        analyticsRequests.push(request.url());
      }
    });
    await installAuthMocks(page);
    await installChartMocks(page);

    await page.goto('/?token_hash=e2e-callback&type=recovery');
    await expect(page.getByRole('button', { name: 'Sign up' })).toBeVisible();
    await expect(
      page.locator('script[src*="googletagmanager.com"], #google-analytics'),
    ).toHaveCount(0);
    expect(analyticsRequests).toEqual([]);

    // auth-js can scrub an OAuth callback with history.replaceState, which does
    // not emit popstate/hashchange. The bounded safety recheck should enable GA
    // only after the last callback key is gone.
    await page.evaluate(() => window.history.replaceState(window.history.state, '', '/'));
    await expect(page.locator('#google-analytics')).toHaveCount(1);
    await expect.poll(() => analyticsRequests.length).toBeGreaterThan(0);
    analyticsRequests.length = 0;

    const response = await page.goto('/auth/reset-password');
    expect(response).not.toBeNull();
    await expect(page.getByText(/This recovery link is invalid or expired/i)).toBeVisible();
    await expect(
      page.locator('script[src*="googletagmanager.com"], #google-analytics'),
    ).toHaveCount(0);
    expect(analyticsRequests).toEqual([]);

    const headers = response!.headers();
    expect(headers['cache-control']).toContain('no-store');
    expect(headers['content-security-policy']).toContain("frame-ancestors 'none'");
    expect(headers['cross-origin-opener-policy']).toBe('same-origin');
    expect(headers['cross-origin-resource-policy']).toBe('same-origin');
    expect(headers['permissions-policy']).toContain('camera=()');
    expect(headers['referrer-policy']).toBe('no-referrer');
    expect(headers['x-content-type-options']).toBe('nosniff');
    expect(headers['x-frame-options']).toBe('DENY');
  });
});

test.describe('OAuth sign-in', () => {
  test('signs in after an earlier OAuth redirect failed in the same tab', async ({ page }) => {
    const authRequests = await installAuthMocks(page);
    const redirectTargets: string[] = [];
    const callbackFragment = new URLSearchParams({
      access_token: PASSWORD_SESSION.access_token,
      expires_in: '3600',
      refresh_token: PASSWORD_SESSION.refresh_token,
      token_type: 'bearer',
    });
    // Registered after the catch-all, so it wins. Stands in for a successful GoTrue
    // callback: back to `redirect_to` with the session in the fragment.
    await page.route('**/auth/v1/authorize**', async (route) => {
      const redirectTo = new URL(route.request().url()).searchParams.get('redirect_to') ?? '';
      redirectTargets.push(redirectTo);
      await route.fulfill({
        headers: { location: `${redirectTo}#${callbackFragment}` },
        status: 302,
      });
    });
    await installChartMocks(page);

    // Where GoTrue sends the browser when the code exchange fails: the error in the
    // query and again in the fragment, next to the page's own params.
    const failure = new URLSearchParams({
      error: 'server_error',
      error_code: 'unexpected_failure',
      error_description: 'Unable to exchange external code: 4/0Ab',
    });
    await page.goto(`/?${failure}&symbol=ETHUSDT#${failure}&sb=`);
    // Gone from the address bar once auth-js has read it, so a reload does not repeat it.
    await expect.poll(() => page.url()).toBe(`${E2E_BASE_URL}/?symbol=ETHUSDT`);

    await page.getByRole('button', { name: 'Log in' }).click();
    await page
      .getByRole('dialog', { name: 'Log in' })
      .getByRole('button', { name: 'Continue with Google' })
      .click();

    await expect(
      page.getByRole('button', { name: `Signed in as ${TEST_USER_EMAIL}. Sign out` }),
    ).toBeVisible();
    expect(redirectTargets).toEqual([`${E2E_BASE_URL}/?symbol=ETHUSDT`]);
    expect(findAuthRequests(authRequests, 'GET', '/auth/v1/user')).toHaveLength(1);
  });
});
