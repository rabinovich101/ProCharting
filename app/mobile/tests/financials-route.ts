import { expect, type Page } from '@playwright/test';

import { routeAssetDetails, type InstrumentStub } from './asset-details-route';
import { openMenu, waitForSlideIn } from './modal-slide';
import { routeTelemetry } from './telemetry-route';
import { routeTickers } from './ticker-route';

/**
 * The native Financials specs' world: a signed-in account (stubbed account services) whose
 * watchlist holds AAOI, SPY, VXX, AAPL, JPM, TSM, BND and BRK.B, `/api/asset-details` naming each
 * listing's kind, and `/api/financials` answered from the website's committed fixtures. Every
 * request to either route is logged.
 */
const WEBSITE = 'https://tradingvoo.com';
const EMAIL = 'financials-native@example.invalid';
const PUBLIC_KEY = 'sb_publishable_native_e2e_key';
const USER = {
  id: '1c6bd0a2-7f53-4b7e-9d0f-3a8c35d1e0aa',
  aud: 'authenticated',
  role: 'authenticated',
  email: EMAIL,
  email_confirmed_at: '2026-09-01T10:00:00Z',
  app_metadata: { provider: 'email', providers: ['email'] },
  user_metadata: {},
  created_at: '2026-09-01T10:00:00Z',
};

/** The listing kinds `/api/asset-details` names, as the website's e2e support has them. */
const INSTRUMENTS: Record<string, InstrumentStub> = {
  AAOI: { type: 'stock', typespecs: ['common'] },
  SPY: { type: 'fund', typespecs: ['etf'] },
  // An ETN as TradingView types it (`structured`, `etn`), which getStockMetricsEntry reads as a fund.
  VXX: { type: 'structured', typespecs: ['etn'] },
  AAPL: { type: 'stock', typespecs: ['common'] },
  JPM: { type: 'stock', typespecs: ['common'] },
  // A depositary receipt: TradingView types an ADR `dr` with no typespecs.
  TSM: { type: 'dr', typespecs: [] },
  BND: { type: 'fund', typespecs: ['etf'] },
  'BRK.B': { type: 'stock', typespecs: ['common'] },
};

/** The watchlist's rows, in order. */
const WATCHLIST_SYMBOLS = [
  'STOCK:AAOI',
  'STOCK:SPY',
  'STOCK:VXX',
  'STOCK:AAPL',
  'STOCK:JPM',
  'STOCK:TSM',
  'STOCK:BND',
  'STOCK:BRK.B',
];

/**
 * The committed ready fixture of a symbol, by path from this app's directory (Playwright's
 * working directory, here and in CI): this project has no Node types, so the spec does not read
 * files itself. The fixtures name a class share with a dash (`BRK.B` serves `brk-b-ready.json`).
 */
const fixturePath = (symbol: string): string =>
  `../procharts/tests/fixtures/financials/${symbol.toLowerCase().replace(/\./g, '-')}-ready.json`;

function session(): Record<string, unknown> {
  const issued = Math.floor(Date.now() / 1000);
  const encode = (value: unknown): string =>
    btoa(JSON.stringify(value)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  return {
    access_token: `${encode({ alg: 'HS256', typ: 'JWT' })}.${encode({ sub: USER.id, role: 'authenticated', email: EMAIL, iat: issued, exp: issued + 3600 })}.financials-test-signature`,
    refresh_token: 'financials-test-refresh-token',
    token_type: 'bearer',
    expires_in: 3600,
    expires_at: issued + 3600,
    user: USER,
  };
}

export interface MockLog {
  financials: string[];
  assetDetails: string[];
}

export async function installMocks(
  page: Page,
  options: {
    financials?: (chartKey: string) => { status: number; json: unknown };
    /** Listing kinds over the defaults (a stock-typed fund for the kind flip). */
    instruments?: Record<string, InstrumentStub>;
  } = {},
): Promise<MockLog> {
  const log: MockLog = { financials: [], assetDetails: [] };
  await routeTelemetry(page);
  await routeTickers(page);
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
  await page.route('**/rest/v1/user_watchlists?**', (route) =>
    route.fulfill({
      json: {
        lists: [
          {
            id: 'financials-list',
            name: 'Financials',
            shared: false,
            createdAt: 1_780_000_000_000,
            updatedAt: 1_780_000_000_000,
            sections: [
              {
                id: 'holdings',
                name: 'Holdings',
                collapsed: false,
                symbols: WATCHLIST_SYMBOLS,
              },
            ],
          },
        ],
        active_id: 'financials-list',
      },
    }),
  );
  await page.route('**/api/stocks/snapshots?**', (route) => {
    const symbols = new URL(route.request().url()).searchParams.get('symbols')?.split(',') ?? [];
    return route.fulfill({
      json: {
        tickers: symbols.map((symbol) => ({
          symbol,
          lastPrice: 67.51,
          priceChange: -0.56,
          priceChangePercent: -0.82,
          session: 'closed',
        })),
      },
    });
  });
  await page.route('**/api/binance/ticker24?**', (route) =>
    route.fulfill({ json: { tickers: [] } }),
  );
  await page.route(/\/api\/(stocks|binance)\?/, (route) =>
    route.fulfill({
      json: Array.from({ length: 22 }, (_entry, index) => {
        const open = 60 + index;
        return [1_767_225_600_000 + index * 86_400_000, open, open + 2, open - 2, open + 1, 1000];
      }),
    }),
  );
  log.assetDetails = await routeAssetDetails(page, { ...INSTRUMENTS, ...options.instruments });
  await page.route('**/api/financials?**', (route) => {
    const chartKey = new URL(route.request().url()).searchParams.get('symbol') ?? '';
    log.financials.push(chartKey);
    if (options.financials) {
      const answer = options.financials(chartKey);
      return route.fulfill({ status: answer.status, json: answer.json });
    }
    return route.fulfill({
      path: fixturePath(chartKey.replace(/^STOCK:/, '')),
      contentType: 'application/json',
      headers: { 'cache-control': 'private, no-store' },
    });
  });
  return log;
}

export async function logIn(page: Page): Promise<void> {
  await openMenu(page);
  await page.getByRole('button', { name: 'Email', exact: true }).click();
  await page.getByRole('textbox', { name: 'Email', exact: true }).fill(EMAIL);
  await page.getByLabel('Password', { exact: true }).fill('financials-test-password');
  await page.getByRole('button', { name: 'Log in', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Log out', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Back', exact: true }).click();
}

export async function openSymbol(page: Page, symbol: string, signIn = true): Promise<void> {
  await page.goto('/');
  if (signIn) await logIn(page);
  await page.getByRole('button', { name: new RegExp(`^${symbol},`) }).click();
  await waitForSlideIn(page.getByTestId('symbol-screen'));
}
