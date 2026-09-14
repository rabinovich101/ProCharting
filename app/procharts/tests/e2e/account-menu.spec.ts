import { expect, test, type Page, type Route } from '@playwright/test';

import {
  GUEST_LAYOUT_STORAGE_KEY,
  TEST_ACCOUNT_LAYOUT_STORAGE_KEY,
} from './support/chart-layout-storage';
import { buildTestSession, E2E_BASE_URL, E2E_SUPABASE_PUBLISHABLE_KEY } from './support/session';

const VIEWPORT = { width: 393, height: 852 };
const TEST_USER_EMAIL = buildTestSession().user.email;
const TEST_PASSWORD = 'existing-account-password';

test.use({ viewport: VIEWPORT, hasTouch: true, isMobile: true });

interface AuthRequest {
  authorization: string | undefined;
  body: Record<string, unknown> | null;
  method: string;
  pathname: string;
  search: Record<string, string>;
}

const respondWithJson = (route: Route, body: unknown, status = 200) =>
  route.fulfill({ body: JSON.stringify(body), contentType: 'application/json', status });

const installAuthMocks = async (
  page: Page,
  {
    logoutFails = false,
    beforeRecoveryResponse,
  }: { logoutFails?: boolean; beforeRecoveryResponse?: () => Promise<void> } = {},
) => {
  const requests: AuthRequest[] = [];

  await page.route('**/auth/v1/**', async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    requests.push({
      authorization: request.headers().authorization,
      body: request.postData() ? (request.postDataJSON() as Record<string, unknown>) : null,
      method: request.method(),
      pathname: url.pathname,
      search: Object.fromEntries(url.searchParams),
    });

    if (
      request.method() === 'POST' &&
      url.pathname === '/auth/v1/token' &&
      url.searchParams.get('grant_type') === 'password'
    ) {
      await respondWithJson(route, buildTestSession());
      return;
    }

    if (request.method() === 'GET' && url.pathname === '/auth/v1/user') {
      await respondWithJson(route, buildTestSession().user);
      return;
    }

    if (request.method() === 'POST' && url.pathname === '/auth/v1/recover') {
      await beforeRecoveryResponse?.();
      await respondWithJson(route, {});
      return;
    }

    if (request.method() === 'POST' && url.pathname === '/auth/v1/logout') {
      if (logoutFails) {
        await respondWithJson(
          route,
          {
            code: 'server_error',
            message: 'The authentication service is temporarily unavailable.',
          },
          503,
        );
      } else {
        await route.fulfill({ body: '', status: 204 });
      }
      return;
    }

    if (request.method() === 'GET' && url.pathname === '/auth/v1/authorize') {
      // Inspect the actual browser navigation without leaving for an external provider.
      await route.fulfill({ body: '', status: 204 });
      return;
    }

    await respondWithJson(
      route,
      { message: `Unexpected ${request.method()} ${url.pathname}` },
      500,
    );
  });

  return requests;
};

const installMarketMocks = async (page: Page) => {
  await page.addInitScript(() => {
    class MockWebSocket {
      readyState = 1;
      onclose: ((event: Event) => void) | null = null;
      onerror: ((event: Event) => void) | null = null;
      onmessage: ((event: MessageEvent) => void) | null = null;
      onopen: ((event: Event) => void) | null = null;

      constructor(readonly url: string) {}
      addEventListener() {}
      removeEventListener() {}
      close() {}
      send() {}
    }
    Object.assign(window, { WebSocket: MockWebSocket });
  });

  await page.route('**/api/**', async (route) => {
    const { pathname } = new URL(route.request().url());
    if (pathname === '/api/binance') {
      const start = Date.UTC(2026, 0, 1);
      const candles = Array.from({ length: 120 }, (_, index) => [
        start + index * 60_000,
        '100',
        '103',
        '99',
        '102',
        '15000',
      ]);
      await respondWithJson(route, candles);
      return;
    }
    if (pathname === '/api/binance/tickers') {
      await respondWithJson(route, {
        tickers: [{ symbol: 'BTCUSDT', base: 'BTC', quote: 'USDT' }],
      });
      return;
    }
    if (pathname === '/api/indicators') {
      await respondWithJson(route, { indicators: [] });
      return;
    }
    if (pathname === '/api/user-tracking') {
      await route.fulfill({ body: '', status: 204 });
      return;
    }
    await respondWithJson(route, {});
  });

  await page.route('**/rest/v1/**', async (route) => {
    if (route.request().method() === 'GET') {
      await respondWithJson(route, []);
    } else {
      await route.fulfill({ body: '', status: 204 });
    }
  });
  await page.route('https://www.googletagmanager.com/gtag/js**', async (route) => {
    await route.fulfill({ body: '', contentType: 'application/javascript', status: 200 });
  });
};

/** The ☰ at the left end of the command row — the phone's only navigation entry. */
const menuButton = (page: Page) => page.getByRole('button', { name: 'Menu', exact: true });

/** Menu first, then its Log in row: the chooser is one row inside the menu now. */
const openGuestMenu = async (page: Page) => {
  await menuButton(page).click();
  const menu = page.getByRole('dialog', { name: 'Menu', exact: true });
  await expect(menu).toBeVisible();
  await menu.getByRole('button', { name: 'Log in', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Log in', exact: true });
  await expect(dialog).toBeVisible();
  return dialog;
};

const logInThroughMenu = async (page: Page) => {
  const dialog = await openGuestMenu(page);
  await dialog.getByRole('button', { name: 'Email', exact: true }).click();
  await dialog.getByLabel('Email', { exact: true }).fill(TEST_USER_EMAIL);
  await dialog.locator('#auth-password-input').fill(TEST_PASSWORD);
  await dialog.getByRole('button', { name: 'Log in', exact: true }).click();
  await expect(dialog).toBeHidden();
};

test.beforeEach(async ({ page }) => {
  await installMarketMocks(page);
});

test('logs in from the guest chooser, persists the shared session, and stays logged out after reload', async ({
  page,
}) => {
  const requests = await installAuthMocks(page);
  await page.goto('/');
  const chooser = await openGuestMenu(page);
  await expect(chooser.getByRole('heading', { name: 'Welcome to ProCharting' })).toBeVisible();
  for (const name of ['Continue with Google', 'Continue with GitHub', 'Email', 'Sign up']) {
    await expect(chooser.getByRole('button', { name, exact: true })).toBeVisible();
  }
  await expect(chooser.getByLabel('Email', { exact: true })).toBeHidden();

  await chooser.getByRole('button', { name: 'Email', exact: true }).click();
  await chooser.getByLabel('Email', { exact: true }).fill(TEST_USER_EMAIL);
  await chooser.locator('#auth-password-input').fill(TEST_PASSWORD);
  await chooser.getByRole('button', { name: 'Log in', exact: true }).click();
  await expect(chooser).toBeHidden();
  expect(requests.filter(({ pathname }) => pathname === '/auth/v1/token')).toEqual([
    expect.objectContaining({
      authorization: `Bearer ${E2E_SUPABASE_PUBLISHABLE_KEY}`,
      body: expect.objectContaining({ email: TEST_USER_EMAIL, password: TEST_PASSWORD }),
      search: { grant_type: 'password' },
    }),
  ]);

  await page.reload();
  await menuButton(page).click();
  const account = page.getByRole('dialog', { name: 'Menu', exact: true });
  await expect(account).toBeVisible();
  await account.getByRole('button', { name: 'Log out', exact: true }).click();
  // The menu is the navigation surface either way, so logging out swaps the
  // account rows for Log in / Sign up instead of closing it.
  await expect(account).toBeVisible();
  await expect(account.getByRole('button', { name: 'Log in', exact: true })).toBeVisible();
  await expect(account.getByRole('button', { name: 'Log out', exact: true })).toBeHidden();
  expect(requests.filter(({ pathname }) => pathname === '/auth/v1/logout')).toEqual([
    expect.objectContaining({
      authorization: `Bearer ${buildTestSession().access_token}`,
      method: 'POST',
    }),
  ]);

  await page.reload();
  const signedOutMenu = await openGuestMenu(page);
  await expect(signedOutMenu.getByRole('button', { name: 'Email', exact: true })).toBeVisible();
  await expect(page.getByRole('dialog', { name: 'Menu', exact: true })).toBeHidden();
  expect(requests.filter(({ pathname }) => pathname === '/auth/v1/token')).toHaveLength(1);
});

test('reports failed remote logout while keeping the device signed out after reload', async ({
  page,
}) => {
  const requests = await installAuthMocks(page, { logoutFails: true });
  await page.goto('/');
  await logInThroughMenu(page);
  await menuButton(page).click();
  const account = page.getByRole('dialog', { name: 'Menu', exact: true });
  await account.getByRole('button', { name: 'Log out', exact: true }).click();
  // The failure is reported where the action was taken — the menu stays open on
  // its guest rows and carries the notice.
  await expect(account).toBeVisible();
  await expect(account.getByRole('alert')).toHaveText(
    'You are logged out on this device. Other sessions could not be signed out.',
  );
  await expect(account.getByRole('button', { name: 'Log in', exact: true })).toBeEnabled();
  expect(requests.filter(({ pathname }) => pathname === '/auth/v1/logout')).toHaveLength(1);

  await page.reload();
  const signedOutMenu = await openGuestMenu(page);
  await expect(signedOutMenu.getByRole('button', { name: 'Email', exact: true })).toBeVisible();
  await expect(account).toBeHidden();
  expect(requests.filter(({ pathname }) => pathname === '/auth/v1/token')).toHaveLength(1);
});

test('Google login returns to the current chart path and query through the shared auth gateway', async ({
  page,
}) => {
  const requests = await installAuthMocks(page);
  await page.goto('/?symbol=BTCUSDT&source=account-menu');
  const returnUrl = new URL(page.url());
  const chooser = await openGuestMenu(page);
  const authorizationRequest = page.waitForRequest(
    (request) => new URL(request.url()).pathname === '/auth/v1/authorize',
  );
  await chooser.getByRole('button', { name: 'Continue with Google', exact: true }).click();
  const authorizationUrl = new URL((await authorizationRequest).url());
  expect(authorizationUrl.origin).toBe(E2E_BASE_URL);
  expect(authorizationUrl.searchParams.get('provider')).toBe('google');
  expect(authorizationUrl.searchParams.get('redirect_to')).toBe(
    `${returnUrl.origin}${returnUrl.pathname}${returnUrl.search}`,
  );
  expect(requests.some(({ pathname }) => pathname === '/auth/v1/token')).toBe(false);
});

test('menu fills the phone in both themes and preserves keyboard, signup, and recovery access', async ({
  page,
}, testInfo) => {
  test.setTimeout(60_000);
  let releaseRecovery: (() => void) | null = null;
  const requests = await installAuthMocks(page, {
    beforeRecoveryResponse: () =>
      new Promise<void>((resolve) => {
        releaseRecovery = resolve;
      }),
  });
  const runtimeErrors: string[] = [];
  page.on('pageerror', (error) => runtimeErrors.push(error.message));
  const devtools = await page.context().newCDPSession(page);
  devtools.on('Runtime.exceptionThrown', ({ exceptionDetails }) => {
    runtimeErrors.push(exceptionDetails.exception?.description ?? exceptionDetails.text);
  });
  await devtools.send('Runtime.enable');
  await page.goto('/');
  await expect(page.locator('canvas').first()).toBeVisible();

  for (const theme of ['light', 'dark'] as const) {
    await expect
      .poll(() =>
        page.evaluate((key) => {
          const snapshot = JSON.parse(localStorage.getItem(key) ?? '{}');
          return Array.isArray(snapshot.layouts) && snapshot.layouts.length > 0;
        }, GUEST_LAYOUT_STORAGE_KEY),
      )
      .toBe(true);
    await page.evaluate(
      ({ keys, theme }) => {
        for (const key of keys) {
          const snapshot = JSON.parse(localStorage.getItem(key) ?? '{}') as {
            layouts?: Array<{ theme: string }>;
          };
          if (!Array.isArray(snapshot.layouts)) continue;
          for (const layout of snapshot.layouts) layout.theme = theme;
          localStorage.setItem(key, JSON.stringify(snapshot));
        }
      },
      { keys: [GUEST_LAYOUT_STORAGE_KEY, TEST_ACCOUNT_LAYOUT_STORAGE_KEY], theme },
    );
    await page.reload();
    await expect(page.locator('.chart-terminal')).toHaveAttribute('data-theme', theme);

    const trigger = menuButton(page);
    const triggerBox = await trigger.boundingBox();
    expect(triggerBox).not.toBeNull();
    expect(triggerBox!.x).toBeGreaterThanOrEqual(0);
    expect(triggerBox!.y + triggerBox!.height).toBeLessThanOrEqual(VIEWPORT.height);

    const chooser = await openGuestMenu(page);
    await expect.poll(() => chooser.boundingBox()).toEqual({ x: 0, y: 0, ...VIEWPORT });
    await expect(chooser.getByRole('button', { name: 'Continue with Google' })).toBeFocused();
    await page.screenshot({ path: testInfo.outputPath(`account-chooser-${theme}.png`) });
    const back = chooser.getByRole('button', { name: 'Back', exact: true });
    await back.focus();
    await page.keyboard.press('Shift+Tab');
    await expect(chooser.getByRole('button', { name: 'Sign up', exact: true })).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(back).toBeFocused();
    await back.click();
    await expect(menuButton(page)).toBeFocused();

    await openGuestMenu(page);
    await chooser.getByRole('button', { name: 'Email', exact: true }).click();
    await chooser.getByRole('button', { name: 'Create account', exact: true }).click();
    const signup = page.getByRole('dialog', { name: 'Sign up', exact: true });
    await expect(
      signup.getByRole('heading', { name: 'Create your trading account' }),
    ).toBeVisible();
    await expect(signup.getByLabel('Display name (optional)')).toBeFocused();
    await signup.getByRole('button', { name: 'Back', exact: true }).click();
    await chooser.getByRole('button', { name: 'Email', exact: true }).click();
    await chooser.getByRole('button', { name: 'Forgot password?', exact: true }).click();
    const recovery = page.getByRole('dialog', { name: 'Forgot password', exact: true });
    await recovery.getByLabel('Account email', { exact: true }).fill(TEST_USER_EMAIL);
    await recovery.getByRole('button', { name: 'Send reset link', exact: true }).click();
    await expect.poll(() => releaseRecovery !== null).toBe(true);
    try {
      await expect(recovery.getByRole('button', { name: 'Back', exact: true })).toBeDisabled();
    } finally {
      (releaseRecovery as (() => void) | null)?.();
      releaseRecovery = null;
    }
    await expect(recovery.getByRole('button', { name: 'Done', exact: true })).toBeFocused();
    await recovery.getByRole('button', { name: 'Done', exact: true }).click();
    await expect(menuButton(page)).toBeFocused();

    await logInThroughMenu(page);
    await menuButton(page).click();
    const account = page.getByRole('dialog', { name: 'Menu', exact: true });
    await expect(account).toBeVisible();
    await expect(page.locator('.chart-terminal')).toHaveAttribute('data-theme', theme);
    await expect.poll(() => account.boundingBox()).toEqual({ x: 0, y: 0, ...VIEWPORT });
    await page.screenshot({ path: testInfo.outputPath(`account-menu-${theme}.png`) });
    await account.getByRole('button', { name: 'Back', exact: true }).focus();
    await page.keyboard.press('Shift+Tab');
    await expect(account.getByRole('button', { name: 'Log out', exact: true })).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(account.getByRole('button', { name: 'Back', exact: true })).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(account).toBeHidden();
    await expect(menuButton(page)).toBeFocused();

    await menuButton(page).click();
    await account.getByRole('button', { name: 'Log out', exact: true }).click();
    await expect(account.getByRole('button', { name: 'Log in', exact: true })).toBeVisible();
    await account.getByRole('button', { name: 'Back', exact: true }).click();
    await expect(menuButton(page)).toBeFocused();
  }

  expect(requests.filter(({ pathname }) => pathname === '/auth/v1/recover')).toEqual([
    expect.objectContaining({ search: { redirect_to: `${E2E_BASE_URL}/auth/reset-password` } }),
    expect.objectContaining({ search: { redirect_to: `${E2E_BASE_URL}/auth/reset-password` } }),
  ]);
  expect(runtimeErrors).toEqual([]);
  await devtools.detach();
});
