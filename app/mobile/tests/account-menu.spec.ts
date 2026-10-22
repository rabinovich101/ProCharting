import { expect, test, type Page } from '@playwright/test';

import { routeTelemetry } from './telemetry-route';

const WEBSITE = 'https://procharts.thefiscalwire.com';
const EMAIL = 'native-account@example.invalid';
const PASSWORD = 'old-password';
const PUBLIC_KEY = 'sb_publishable_native_e2e_key';
const USER = {
  id: '0a14de90-5956-40b8-938b-fd7d83ba1cde',
  aud: 'authenticated',
  role: 'authenticated',
  email: EMAIL,
  email_confirmed_at: '2026-09-01T10:00:00Z',
  app_metadata: { provider: 'email', providers: ['email'] },
  user_metadata: { display_name: 'Native account' },
  created_at: '2026-09-01T10:00:00Z',
};

function session(): Record<string, unknown> {
  const issued = Math.floor(Date.now() / 1000);
  const encode = (value: unknown): string =>
    btoa(JSON.stringify(value)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  return {
    access_token: `${encode({ alg: 'HS256', typ: 'JWT' })}.${encode({ sub: USER.id, role: 'authenticated', email: EMAIL, iat: issued, exp: issued + 3600 })}.native-test-signature`,
    refresh_token: 'native-test-refresh-token',
    token_type: 'bearer',
    expires_in: 3600,
    expires_at: issued + 3600,
    user: USER,
  };
}

type AuthRequest = { path: string; query: Record<string, string>; body: unknown; apikey?: string };

async function installMocks(
  page: Page,
  options: { logoutFails?: boolean; loginFails?: boolean } = {},
): Promise<AuthRequest[]> {
  const requests: AuthRequest[] = [];
  await routeTelemetry(page);
  await page.route('**/api/auth/config', (route) =>
    route.fulfill({ json: { url: WEBSITE, publishableKey: PUBLIC_KEY } }),
  );
  await page.route('**/rest/v1/user_watchlists?**', (route) => route.fulfill({ json: null }));
  await page.route('**/api/stocks/snapshots?**', (route) => {
    const symbols = new URL(route.request().url()).searchParams.get('symbols')?.split(',') ?? [];
    return route.fulfill({
      json: {
        tickers: symbols.map((symbol) => ({
          symbol,
          lastPrice: 100,
          priceChange: 1,
          priceChangePercent: 1,
          session: 'closed',
        })),
      },
    });
  });
  await page.route('**/api/binance/ticker24?**', (route) =>
    route.fulfill({ json: { tickers: [] } }),
  );
  await page.route('**/auth/v1/**', async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    requests.push({
      path: url.pathname,
      query: Object.fromEntries(url.searchParams),
      body: request.postData() ? request.postDataJSON() : null,
      apikey: request.headers().apikey,
    });
    if (url.pathname.endsWith('/token')) {
      await route.fulfill(
        options.loginFails
          ? {
              status: 400,
              json: {
                code: 'invalid_credentials',
                error: 'invalid_grant',
                error_description: 'Invalid login credentials',
              },
            }
          : { json: session() },
      );
    } else if (url.pathname.endsWith('/user')) {
      await route.fulfill({ json: USER });
    } else if (url.pathname.endsWith('/signup')) {
      await route.fulfill({
        json: { user: { ...USER, email_confirmed_at: undefined }, session: null },
      });
    } else if (url.pathname.endsWith('/recover')) {
      await route.fulfill({ json: {} });
    } else if (url.pathname.endsWith('/logout')) {
      await route.fulfill(
        options.logoutFails
          ? { status: 503, json: { message: 'Service temporarily unavailable' } }
          : { status: 204, body: '' },
      );
    } else {
      await route.fulfill({ status: 400, json: { message: 'Unexpected test request' } });
    }
  });
  return requests;
}

async function openMenu(page: Page): Promise<void> {
  await page.getByRole('tab', { name: 'Menu', exact: true }).click();
  await expect(page.getByTestId('account-screen')).toBeVisible();
  await expect
    .poll(async () => (await page.getByTestId('account-screen').boundingBox())?.y)
    .toBe(0);
}

async function logIn(page: Page): Promise<void> {
  await openMenu(page);
  await page.getByRole('button', { name: 'Email', exact: true }).click();
  await page.getByRole('textbox', { name: 'Email', exact: true }).fill(EMAIL);
  await page.getByLabel('Password', { exact: true }).fill(PASSWORD);
  await page.getByRole('button', { name: 'Log in', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Log out', exact: true })).toBeVisible();
}

test('native Menu preserves Watchlist state and persists the website account through reload and logout', async ({
  page,
}, testInfo) => {
  const requests = await installMocks(page);
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const devtools = await page.context().newCDPSession(page);
  devtools.on('Runtime.exceptionThrown', ({ exceptionDetails }) =>
    errors.push(exceptionDetails.text),
  );
  await devtools.send('Runtime.enable');
  await page.goto('/');
  await page.getByRole('button', { name: 'Search watchlist' }).click();
  await page.getByPlaceholder('Search symbol or name').fill('apple');
  await openMenu(page);
  await expect(page.getByRole('heading', { name: 'Welcome to ProCharting' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Email', exact: true })).toBeEnabled();
  await page.screenshot({ path: testInfo.outputPath('native-menu.png') });
  await page.getByRole('button', { name: 'Back', exact: true }).click();
  await expect(page.getByPlaceholder('Search symbol or name')).toHaveValue('apple');
  await logIn(page);
  await expect(page.getByText(EMAIL, { exact: true })).toBeVisible();
  expect(requests.find((request) => request.path.endsWith('/token'))).toMatchObject({
    apikey: PUBLIC_KEY,
    query: { grant_type: 'password' },
    body: { email: EMAIL, password: PASSWORD },
  });
  await page.screenshot({ path: testInfo.outputPath('native-account.png') });
  await page.reload();
  await openMenu(page);
  await expect(page.getByText(EMAIL, { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Log out', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Email', exact: true })).toBeVisible();
  await page.reload();
  await openMenu(page);
  await expect(page.getByRole('button', { name: 'Email', exact: true })).toBeVisible();
  expect(requests.filter((request) => request.path.endsWith('/token'))).toHaveLength(1);
  expect(requests.filter((request) => request.path.endsWith('/logout'))).toHaveLength(1);
  expect(errors).toEqual([]);
  await devtools.detach();
});

test('native signup and password recovery use the website confirmation and reset routes', async ({
  page,
}) => {
  const requests = await installMocks(page);
  await page.goto('/');
  await openMenu(page);
  await page.getByRole('button', { name: 'Sign up', exact: true }).click();
  await page.getByLabel('Name (optional)', { exact: true }).fill('Native account');
  await page.getByRole('textbox', { name: 'Email', exact: true }).fill(EMAIL);
  await page.getByLabel('Password', { exact: true }).fill('Cranes!Drift^Mossy26');
  await page.getByRole('button', { name: 'Create account', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Check your email' })).toBeVisible();
  expect(requests.find((request) => request.path.endsWith('/signup'))?.query.redirect_to).toBe(
    `${WEBSITE}/auth/confirm-email`,
  );
  await page.getByRole('button', { name: 'Back to log in' }).click();
  await page.getByRole('button', { name: 'Forgot password?' }).click();
  await page.getByRole('button', { name: 'Send reset link' }).click();
  await expect(page.getByRole('heading', { name: 'Check your email' })).toBeVisible();
  await expect(
    page.getByText('If an account exists for this email, a password reset link is on its way.'),
  ).toBeVisible();
  expect(requests.find((request) => request.path.endsWith('/recover'))?.query.redirect_to).toBe(
    `${WEBSITE}/auth/reset-password`,
  );
  expect(requests.filter((request) => request.path.endsWith('/token'))).toHaveLength(0);
});

test('provider choices explain the browser-preview boundary without starting a broken OAuth flow', async ({
  page,
}) => {
  const requests = await installMocks(page);
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto('/');
  await openMenu(page);
  for (const provider of ['Google', 'GitHub']) {
    const button = page.getByRole('button', { name: `Continue with ${provider}`, exact: true });
    await button.click();
    await expect(page.getByRole('alert')).toContainText(
      'Use the website to sign in from a browser.',
    );
    await expect(button).toBeEnabled();
  }
  expect(requests).toHaveLength(0);
  await page.getByRole('button', { name: 'Email', exact: true }).click();
  await expect(page.getByRole('textbox', { name: 'Email', exact: true })).toBeVisible();
  await expect(page.getByRole('alert')).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('failed remote logout stays logged out locally and reports the remaining remote-session risk', async ({
  page,
}) => {
  await installMocks(page, { logoutFails: true });
  await page.goto('/');
  await logIn(page);
  await page.getByRole('button', { name: 'Log out', exact: true }).click();
  await expect(
    page.getByText('You are logged out on this device. Other sessions could not be signed out.'),
  ).toBeVisible();
  await page.reload();
  await openMenu(page);
  await expect(page.getByRole('button', { name: 'Email', exact: true })).toBeVisible();
});

test('a failed bootstrap can retry and the email form fits a small phone', async ({
  page,
}, testInfo) => {
  await installMocks(page, { loginFails: true });
  let unavailable = true;
  await page.route('**/api/auth/config', (route) =>
    unavailable ? route.fulfill({ status: 503, json: { error: 'Unavailable' } }) : route.fallback(),
  );
  await page.setViewportSize({ width: 320, height: 640 });
  await page.goto('/');
  await openMenu(page);
  await expect(page.getByRole('button', { name: 'Try again', exact: true })).toBeEnabled();
  unavailable = false;
  await page.getByRole('button', { name: 'Try again', exact: true }).click();
  await page.getByRole('button', { name: 'Email', exact: true }).click();
  await page.getByRole('textbox', { name: 'Email', exact: true }).fill(EMAIL);
  await page.getByLabel('Password', { exact: true }).fill(PASSWORD);
  await page.getByRole('button', { name: 'Log in', exact: true }).click();
  await expect(page.getByRole('alert')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Log out', exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Back', exact: true })).toBeInViewport();
  await expect(page.getByRole('button', { name: 'Log in', exact: true })).toBeInViewport();
  const box = await page.getByTestId('account-screen').boundingBox();
  expect(box?.width).toBe(320);
  await page.screenshot({ path: testInfo.outputPath('native-login-small.png') });
});
