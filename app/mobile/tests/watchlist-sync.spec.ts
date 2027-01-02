import { expect, test, type Page } from '@playwright/test';

import { openMenu, waitForSlideIn } from './modal-slide';
import { routeTelemetry, type TelemetryRequest } from './telemetry-route';
import { routeTickers, type TickerSocket } from './ticker-route';

const WEBSITE = 'https://tradingvoo.com';
const EMAIL = 'watchlist-sync@example.invalid';
const PUBLIC_KEY = 'sb_publishable_native_e2e_key';
const USER = {
  id: '7be367ec-53cb-4633-8418-bdd1c09cd292',
  aud: 'authenticated',
  role: 'authenticated',
  email: EMAIL,
  email_confirmed_at: '2026-09-01T10:00:00Z',
  app_metadata: { provider: 'email', providers: ['email'] },
  user_metadata: {},
  created_at: '2026-09-01T10:00:00Z',
};

type SavedList = {
  id: string;
  name: string;
  shared: boolean;
  createdAt: number;
  updatedAt: number;
  sections: { id: string; name: string; collapsed: boolean; symbols: string[] }[];
};
type SavedRow = { lists: SavedList[]; active_id: string } | null;
type DatabaseState = { row: SavedRow; failing: boolean; completed: number; wait?: Promise<void> };
type DatabaseRequest = { query: Record<string, string>; authorization?: string; apikey?: string };

function savedList(name = 'My investments', symbols = ['STOCK:CRM']): SavedList {
  return {
    id: 'saved-primary',
    name,
    shared: false,
    createdAt: 1_780_000_000_000,
    updatedAt: 1_780_000_000_000,
    sections: [{ id: 'holdings', name: 'Long-term holdings', collapsed: false, symbols }],
  };
}

function session(): Record<string, unknown> {
  const issued = Math.floor(Date.now() / 1000);
  const encode = (value: unknown): string =>
    btoa(JSON.stringify(value)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  return {
    access_token: `${encode({ alg: 'HS256', typ: 'JWT' })}.${encode({ sub: USER.id, role: 'authenticated', email: EMAIL, iat: issued, exp: issued + 3600 })}.watchlist-test-signature`,
    refresh_token: 'watchlist-test-refresh-token',
    token_type: 'bearer',
    expires_in: 3600,
    expires_at: issued + 3600,
    user: USER,
  };
}

async function installMocks(page: Page): Promise<{
  database: DatabaseState;
  requests: DatabaseRequest[];
  quotes: { path: string; symbols: string[] }[];
  telemetry: TelemetryRequest[];
  sockets: TickerSocket[];
}> {
  const database: DatabaseState = {
    row: { lists: [savedList()], active_id: 'saved-primary' },
    failing: false,
    completed: 0,
  };
  const requests: DatabaseRequest[] = [];
  const quotes: { path: string; symbols: string[] }[] = [];
  const telemetry = await routeTelemetry(page);
  const sockets = await routeTickers(page);
  await page.route('**/api/auth/config', (route) =>
    route.fulfill({ json: { url: WEBSITE, publishableKey: PUBLIC_KEY } }),
  );
  await page.route('**/auth/v1/**', async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith('/token')) await route.fulfill({ json: session() });
    else if (path.endsWith('/user')) await route.fulfill({ json: USER });
    else if (path.endsWith('/logout')) await route.fulfill({ status: 204, body: '' });
    else await route.fulfill({ status: 400, json: { message: 'Unexpected test request' } });
  });
  await page.route('**/rest/v1/user_watchlists?**', async (route) => {
    const request = route.request();
    requests.push({
      query: Object.fromEntries(new URL(request.url()).searchParams),
      authorization: request.headers().authorization,
      apikey: request.headers().apikey,
    });
    await database.wait;
    await route.fulfill(
      database.failing
        ? { status: 503, json: { message: 'Database unavailable' } }
        : { json: database.row },
    );
    database.completed++;
  });
  for (const provider of ['stocks/snapshots', 'binance/ticker24']) {
    await page.route(`**/api/${provider}?**`, (route) => {
      const url = new URL(route.request().url());
      const symbols = url.searchParams.get('symbols')?.split(',') ?? [];
      quotes.push({ path: url.pathname, symbols });
      return route.fulfill({
        json: {
          tickers: symbols.map((symbol) => ({
            symbol,
            lastPrice: provider === 'binance/ticker24' ? 65432.1 : 212.34,
            priceChange: 1,
            priceChangePercent: 0.5,
            session: 'closed',
          })),
        },
      });
    });
  }
  return { database, requests, quotes, telemetry, sockets };
}

async function logIn(page: Page): Promise<void> {
  await openMenu(page);
  await page.getByRole('button', { name: 'Email', exact: true }).click();
  await page.getByRole('textbox', { name: 'Email', exact: true }).fill(EMAIL);
  await page.getByLabel('Password', { exact: true }).fill('watchlist-test-password');
  await page.getByRole('button', { name: 'Log in', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Log out', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Back', exact: true }).click();
}

async function expectNoSampleLists(page: Page): Promise<void> {
  for (const name of ['Watchlist list', 'Stocks list', 'Crypto list', 'ETFs list']) {
    await expect(page.getByRole('button', { name, exact: true })).toHaveCount(0);
  }
  await expect(page.getByText('Sample watchlist · Sign in to sync your account')).toHaveCount(0);
}

test('an account with one saved watchlist shows only that list after login and reload', async ({
  page,
}) => {
  const { requests, telemetry } = await installMocks(page);
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text());
  });
  const devtools = await page.context().newCDPSession(page);
  devtools.on('Runtime.exceptionThrown', ({ exceptionDetails }) =>
    errors.push(exceptionDetails.text),
  );
  await devtools.send('Runtime.enable');
  await page.goto('/');
  await expect(page.getByText('Sample watchlist · Sign in to sync your account')).toBeVisible();
  expect(requests).toHaveLength(0);
  await logIn(page);
  await expect(
    page.getByRole('button', { name: 'My investments list', exact: true }),
  ).toBeVisible();
  await expect(page.getByRole('button', { name: /^CRM,/ })).toContainText('212.34');
  await expectNoSampleLists(page);
  expect(requests[0]).toMatchObject({
    query: { select: 'lists,active_id', user_id: `eq.${USER.id}` },
    apikey: PUBLIC_KEY,
  });
  expect(requests[0]?.authorization).toMatch(/^Bearer /);
  await page.reload();
  await expect(
    page.getByRole('button', { name: 'My investments list', exact: true }),
  ).toBeVisible();
  await expect(page.getByTestId('quote-row')).toHaveCount(1);
  await expectNoSampleLists(page);
  expect(requests.length).toBeGreaterThanOrEqual(2);
  await expect
    .poll(() =>
      telemetry.some(
        (sent) =>
          sent.source === 'mobile' &&
          sent.event === 'heartbeat' &&
          sent.authorization?.startsWith('Bearer '),
      ),
    )
    .toBe(true);
  expect(errors).toEqual([]);
  await devtools.detach();
});

test('saved sections and mixed-asset order survive with the correct quote providers', async ({
  page,
}) => {
  const { database, quotes } = await installMocks(page);
  const list = savedList('Across markets', ['STOCK:CRM', 'BTCUSDT', 'INDEX:^GSPC']);
  list.sections.push({
    id: 'other-venue',
    name: 'Other venue',
    collapsed: false,
    symbols: ['BYBIT:BTCUSDT'],
  });
  const inactiveList = {
    ...savedList('Another saved list', ['STOCK:ORCL']),
    id: 'saved-secondary',
  };
  database.row = { lists: [inactiveList, list], active_id: list.id };
  await page.goto('/');
  // The signed-out sample collection spans both venues; let it settle and drop its reads so
  // the provider assertions below describe the account collection alone.
  await expect(page.getByRole('button', { name: /^BTCUSDT,/ })).toContainText('65,432.10');
  quotes.length = 0;
  await logIn(page);
  await expect(
    page.getByRole('button', { name: 'Another saved list list', exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole('button', { name: 'Across markets list', exact: true }),
  ).toBeVisible();
  await expect(page.getByText('Long-term holdings', { exact: true })).toBeVisible();
  await expect(page.getByText('Other venue', { exact: true })).toBeVisible();
  await expect(page.getByTestId('quote-row')).toHaveCount(4);
  const rows = page.getByTestId('quote-row');
  await expect(rows.nth(0)).toHaveAttribute('aria-label', /^CRM,/);
  await expect(rows.nth(1)).toHaveAttribute('aria-label', /^BTCUSDT,/);
  await expect(rows.nth(2)).toHaveAttribute('aria-label', /^\^GSPC,/);
  await expect(rows.nth(3)).toContainText('Not supported');
  await expect(rows.nth(0)).toContainText('212.34');
  await expect(rows.nth(1)).toContainText('65,432.10');
  const accountStocks = quotes.filter((request) => request.symbols.includes('CRM'));
  expect(accountStocks).toHaveLength(1);
  expect(accountStocks[0]).toEqual({ path: '/api/stocks/snapshots', symbols: ['CRM', '^GSPC'] });
  expect(quotes.filter((request) => request.path === '/api/binance/ticker24')).toEqual([
    { path: '/api/binance/ticker24', symbols: ['BTCUSDT'] },
  ]);
  expect(quotes.flatMap((request) => request.symbols)).not.toContain('BYBIT:BTCUSDT');
  expect(quotes.flatMap((request) => request.symbols)).not.toContain('ORCL');
});

test('refresh applies website additions and deletions, including an empty saved account', async ({
  page,
}) => {
  const { database } = await installMocks(page);
  await page.goto('/');
  await logIn(page);
  await expect(page.getByRole('button', { name: /^CRM,/ })).toBeVisible();
  database.row = {
    lists: [savedList('Updated on website', ['STOCK:ORCL'])],
    active_id: 'saved-primary',
  };
  await page.getByRole('button', { name: 'Refresh quotes' }).click();
  await expect(
    page.getByRole('button', { name: 'Updated on website list', exact: true }),
  ).toBeVisible();
  await expect(page.getByRole('button', { name: /^ORCL,/ })).toBeVisible();
  await expect(page.getByRole('button', { name: /^CRM,/ })).toHaveCount(0);
  database.row = { lists: [savedList('Updated on website', [])], active_id: 'saved-primary' };
  await page.getByRole('button', { name: 'Refresh quotes' }).click();
  await expect(page.getByText('This watchlist is empty', { exact: true })).toBeVisible();
  await expect(page.getByTestId('quote-row')).toHaveCount(0);
  database.row = { lists: [], active_id: '' };
  await page.getByRole('button', { name: 'Refresh quotes' }).click();
  await expect(page.getByText('No saved watchlists', { exact: true })).toBeVisible();
  await expect(
    page.getByRole('button', { name: 'Updated on website list', exact: true }),
  ).toHaveCount(0);
  await expectNoSampleLists(page);
  database.row = null;
  await page.reload();
  await expect(page.getByText('No saved watchlists', { exact: true })).toBeVisible();
  await expect(page.getByTestId('quote-row')).toHaveCount(0);
  await expectNoSampleLists(page);
});

test('returning to the foreground fetches website watchlist changes', async ({ page }) => {
  const { database } = await installMocks(page);
  await page.goto('/');
  await logIn(page);
  await expect(page.getByRole('button', { name: /^CRM,/ })).toContainText('212.34');
  database.row = {
    lists: [savedList('Changed while away', ['STOCK:ORCL'])],
    active_id: 'saved-primary',
  };
  await page.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
    document.dispatchEvent(new Event('visibilitychange'));
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await expect(
    page.getByRole('button', { name: 'Changed while away list', exact: true }),
  ).toBeVisible();
  await expect(page.getByRole('button', { name: /^ORCL,/ })).toBeVisible();
  await expect(page.getByRole('button', { name: /^CRM,/ })).toHaveCount(0);
});

test('a database failure offers refresh and never substitutes sample watchlists', async ({
  page,
}) => {
  const { database } = await installMocks(page);
  database.failing = true;
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto('/');
  await logIn(page);
  await expect(
    page.getByText('Could not sync watchlists. Check your connection and refresh.', {
      exact: true,
    }),
  ).toBeVisible();
  await expect(page.getByTestId('quote-row')).toHaveCount(0);
  await expectNoSampleLists(page);
  database.failing = false;
  await page.getByRole('button', { name: 'Refresh quotes' }).click();
  await expect(
    page.getByRole('button', { name: 'My investments list', exact: true }),
  ).toBeVisible();
  await expect(page.getByRole('button', { name: /^CRM,/ })).toBeVisible();
  await expect(
    page.getByText('Could not sync watchlists. Check your connection and refresh.', {
      exact: true,
    }),
  ).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('logging out removes account data and ignores a database response already in flight', async ({
  page,
}) => {
  const { database, requests } = await installMocks(page);
  await page.goto('/');
  await logIn(page);
  await expect(page.getByRole('button', { name: /^CRM,/ })).toBeVisible();
  let release: () => void = () => undefined;
  database.wait = new Promise<void>((resolve) => {
    release = resolve;
  });
  const previousRequests = requests.length;
  const previousCompleted = database.completed;
  await page.getByRole('button', { name: 'Refresh quotes' }).click();
  await expect.poll(() => requests.length).toBeGreaterThan(previousRequests);
  await openMenu(page);
  await page.getByRole('button', { name: 'Log out', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Email', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Back', exact: true }).click();
  await expect(page.getByText('Sample watchlist · Sign in to sync your account')).toBeVisible();
  await expect(page.getByRole('button', { name: /^CRM,/ })).toHaveCount(0);
  release();
  await expect.poll(() => database.completed).toBeGreaterThan(previousCompleted);
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      ),
  );
  await expect(page.getByRole('button', { name: 'My investments list', exact: true })).toHaveCount(
    0,
  );
  await expect(page.getByRole('button', { name: /^CRM,/ })).toHaveCount(0);
  await expect(page.getByText('Sample watchlist · Sign in to sync your account')).toBeVisible();
});

test('a list of 251 pairs shares one ticker socket, subscribed in two messages', async ({
  page,
}) => {
  const { database, sockets } = await installMocks(page);
  const symbols = Array.from({ length: 251 }, (_entry, index) => `T${index}USDT`);
  database.row = { lists: [savedList('Many pairs', symbols)], active_id: 'saved-primary' };
  await page.goto('/');
  await logIn(page);
  await expect(page.getByRole('button', { name: /^T0USDT,/ })).toContainText('65,432.1');
  await expect
    .poll(() => sockets.map(({ subscriptions }) => subscriptions.map(({ length }) => length)))
    .toEqual([[250, 1]]);
  expect(sockets[0]?.subscriptions.flat()).toEqual(
    symbols.map((symbol) => `${symbol.toLowerCase()}@ticker`),
  );

  await page.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await expect.poll(() => sockets.length).toBe(0);
});

test('Biggest gainers holds the order of a saved list until a refresh', async ({ page }) => {
  const { database, sockets } = await installMocks(page);
  const symbols = ['BTCUSDT', 'ETHUSDT', 'SOLUSDT'];
  database.row = { lists: [savedList('Pairs', symbols)], active_id: 'saved-primary' };
  // Binance answers every pair but SOLUSDT, so that row has no quote until its first tick.
  await page.route('**/api/binance/ticker24?**', (route) => {
    const asked = new URL(route.request().url()).searchParams.get('symbols')?.split(',') ?? [];
    return route.fulfill({
      json: {
        tickers: asked
          .filter((symbol) => symbol !== 'SOLUSDT')
          .map((symbol) => ({
            symbol,
            lastPrice: 100,
            priceChange: 1,
            priceChangePercent: symbol === 'ETHUSDT' ? 2 : 1,
          })),
      },
    });
  });
  const rows = page.getByTestId('quote-row');
  const order = (): Promise<string[]> =>
    rows.evaluateAll((entries) =>
      entries.map((entry) => entry.getAttribute('aria-label')?.split(',')[0] ?? ''),
    );
  await page.goto('/');
  await logIn(page);
  await expect(page.getByRole('button', { name: /^ETHUSDT,/ })).toContainText('+2.00%');
  expect(await order()).toEqual(symbols);

  await page.getByRole('button', { name: 'Watchlist options' }).click();
  await waitForSlideIn(page.getByRole('radio', { name: 'Biggest gainers' }));
  await page.getByRole('radio', { name: 'Biggest gainers' }).click();
  await expect.poll(order).toEqual(['ETHUSDT', 'BTCUSDT', 'SOLUSDT']);

  const sol = page.getByRole('button', { name: /^SOLUSDT,/ });
  await expect(sol).toContainText('Unavailable');
  await expect.poll(() => sockets.length).toBe(1);
  sockets[0]?.send(
    JSON.stringify({ e: '24hrTicker', s: 'SOLUSDT', c: '110', p: '10', P: '10' }),
  );
  await expect(sol).toContainText('+10.00%');
  expect(await order()).toEqual(['ETHUSDT', 'BTCUSDT', 'SOLUSDT']);

  await page.getByRole('button', { name: 'Refresh quotes' }).click();
  await expect.poll(order).toEqual(['SOLUSDT', 'ETHUSDT', 'BTCUSDT']);
});
