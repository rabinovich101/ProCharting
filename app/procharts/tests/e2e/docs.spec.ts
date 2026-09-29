import {
  expect,
  test,
  type ConsoleMessage,
  type Page,
  type Request,
  type Response,
} from '@playwright/test';

import { signInAsTestUser } from './support/session';

const collectBrowserFailures = (page: Page) => {
  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];
  const failedRequests: string[] = [];
  const failedResponses: string[] = [];

  page.on('console', (message: ConsoleMessage) => {
    if (message.type() === 'error') consoleErrors.push(message.text());
  });
  page.on('pageerror', (error) => pageErrors.push(error.message));
  page.on('requestfailed', (request: Request) => {
    const url = new URL(request.url());
    const errorText = request.failure()?.errorText ?? 'unknown failure';
    if (url.origin === 'http://127.0.0.1:3100' && errorText !== 'net::ERR_ABORTED') {
      failedRequests.push(`${errorText} ${url.pathname}`);
    }
  });
  page.on('response', (response: Response) => {
    const url = new URL(response.url());
    if (url.origin === 'http://127.0.0.1:3100' && response.status() >= 400) {
      failedResponses.push(`${response.status()} ${url.pathname}`);
    }
  });

  return { consoleErrors, failedRequests, failedResponses, pageErrors };
};

const mockBacktesterUniverse = async (page: Page) => {
  await page.route('**/api/backtester/universe**', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        version: 'docs-e2e-v1',
        hash: 'docs-e2e-hash',
        total: 1,
        filteredTotal: 1,
        offset: 0,
        limit: 50,
        nextOffset: null,
        symbols: [
          {
            symbol: 'AAPL',
            name: 'Apple Inc.',
            exchange: 'NASDAQ',
            type: 'Common stock',
          },
        ],
      }),
    });
  });
};

test.describe('ProCharting documentation', () => {
  test.beforeEach(async ({ page }) => {
    await page.route('https://www.googletagmanager.com/**', async (route) => {
      await route.fulfill({ status: 200, contentType: 'application/javascript', body: '' });
    });
    await page.route('https://www.google-analytics.com/**', async (route) => {
      await route.fulfill({ status: 204, body: '' });
    });
  });

  test('connects the Backtester and exposes navigation, search, code, and themes', async ({
    page,
  }) => {
    const failures = collectBrowserFailures(page);
    await signInAsTestUser(page);
    await mockBacktesterUniverse(page);

    await page.goto('/backtester');

    const docsLink = page.getByRole('link', {
      name: 'Open ProCharting documentation',
    });
    await expect(docsLink).toBeVisible();
    await expect(docsLink).toHaveAttribute('href', '/docs');
    await docsLink.click();

    await expect(page).toHaveURL(/\/docs$/, { timeout: 30_000 });
    await expect(page).toHaveTitle('ProCharting Documentation | ProCharting Docs');
    await expect(
      page.getByRole('heading', { level: 1, name: 'ProCharting Documentation' }),
    ).toBeVisible();

    const sidebar = page.locator('aside.nextra-sidebar');
    await expect(sidebar).toBeVisible();
    await expect(
      sidebar.getByRole('link', { name: 'Connect MCP server', exact: true }),
    ).toBeVisible();
    await expect(
      sidebar.getByRole('link', { name: 'Python SDK overview', exact: true }),
    ).toBeVisible();
    await expect(sidebar.getByRole('link', { name: 'SDK reference', exact: true })).toBeVisible();

    const toc = page.getByRole('navigation', { name: 'table of contents' });
    await expect(
      toc.getByRole('link', {
        name: 'Connect an AI client',
        exact: true,
      }),
    ).toBeVisible();
    await expect(page.locator('pre').first()).toContainText(
      'https://procharts.thefiscalwire.com/api/mcp',
    );
    await expect(page.getByRole('button', { name: 'Copy code' }).first()).toBeVisible();
    await expect(page.getByRole('link', { name: 'Edit this page on GitHub' })).toHaveAttribute(
      'href',
      'https://github.com/rabinovich101/ProCharting/tree/main/app/procharts/content/index.mdx',
    );

    await sidebar.getByRole('link', { name: 'Connect MCP server', exact: true }).click();
    await expect(page).toHaveURL(/\/docs\/mcp-server$/);
    await expect(
      page.getByRole('heading', { level: 1, name: 'Connect the ProCharting MCP server' }),
    ).toBeVisible();
    await expect(page.locator('pre').first()).toContainText(
      'https://procharts.thefiscalwire.com/api/mcp',
    );
    await expect(page.getByRole('heading', { level: 2, name: 'Codex' })).toBeVisible();
    await expect(page.getByRole('heading', { level: 2, name: 'Claude Code' })).toBeVisible();
    for (const heading of [
      'Discover scanner capabilities',
      'Build a scanner query',
      'Read results and coverage',
    ]) {
      await expect(page.getByRole('heading', { level: 2, name: heading })).toBeVisible();
    }
    await expect(page.locator('pre').filter({ hasText: '"fields": ["vwap"]' })).toBeVisible();
    await expect(page.locator('pre').filter({ hasText: '"vwapOptions"' })).toContainText(
      '"bandMultiplier": 2',
    );
    await expect(
      page.getByRole('heading', { level: 2, name: 'Any other MCP client' }),
    ).toBeVisible();
    await expect(
      page.getByRole('heading', { level: 2, name: 'Scan any ProScript condition' }),
    ).toBeVisible();
    await expect(
      page.getByRole('listitem').filter({ hasText: 'backtest one symbol synchronously' }),
    ).toContainText(
      'up to 5,000 server-persisted stock/index bars or 1,500 crypto bars (1,000 on Binance spot and Bybit)',
    );
    await expect(page.locator('pre').filter({ hasText: 'SPREAD 50/150 v6' })).toContainText(
      'enter long when FAST >= SLOW and slope_ok and pole_ok',
    );
    await expect(page.getByText(/MCP users receive results, not SSH access/)).toBeVisible();

    await sidebar.getByRole('link', { name: 'Python SDK overview', exact: true }).click();
    await expect(page).toHaveURL(/\/docs\/python-sdk$/);
    await expect(
      page.getByRole('heading', { level: 1, name: 'Python Strategy SDK' }),
    ).toBeVisible();
    await expect(page.locator('pre').first()).toContainText('from procharting import strategy');

    const search = page.getByPlaceholder('Search documentation…').filter({ visible: true });
    await search.fill('trailing stop');
    const searchResult = page.getByRole('option', {
      name: /trailing_stop\(value\)/i,
    });
    await expect(searchResult).toBeVisible();
    await searchResult.click();
    await expect(page).toHaveURL(/\/docs\/sdk-reference#/);
    await expect(
      page.getByRole('heading', { level: 3, name: 'trailing_stop(value)' }),
    ).toBeInViewport();

    for (const [label, path, heading] of [
      ['Getting started', '/docs/getting-started', 'Getting started'],
      ['Execution model', '/docs/execution-model', 'Execution model'],
      ['Indicators', '/docs/indicators', 'Indicators'],
      ['Language and safety', '/docs/language-and-safety', 'Language and safety'],
      ['Examples', '/docs/examples', 'Examples'],
    ] as const) {
      await sidebar.getByRole('link', { name: label, exact: true }).click();
      await expect(page).toHaveURL(new RegExp(`${path}$`));
      await expect(page.getByRole('heading', { level: 1, name: heading })).toBeVisible();
    }

    await page.getByTitle('Change theme').filter({ visible: true }).click();
    await page.getByRole('option', { name: 'Dark', exact: true }).click();
    await expect(page.locator('html')).toHaveClass(/dark/);
    await expect
      .poll(() => page.evaluate(() => window.localStorage.getItem('procharting-docs-theme')))
      .toBe('dark');

    const backtesterLink = page
      .getByRole('link', { name: 'Open Backtester ↗', exact: true })
      .filter({ visible: true });
    await expect(backtesterLink).toHaveAttribute('href', '/backtester');
    await backtesterLink.click();
    await expect(page).toHaveURL(/\/backtester$/);
    await expect(page.locator('html')).not.toHaveClass(/(?:^|\s)(?:dark|light)(?:\s|$)/);

    expect(failures.consoleErrors).toEqual([]);
    expect(failures.failedRequests).toEqual([]);
    expect(failures.pageErrors).toEqual([]);
    expect(failures.failedResponses).toEqual([]);
  });

  test('keeps the documentation usable at 390px', async ({ page }) => {
    const failures = collectBrowserFailures(page);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/docs');

    const menu = page.getByRole('button', { name: 'Menu', exact: true });
    await expect(menu).toBeVisible();
    await menu.click();

    const mobileNav = page.locator('aside.nextra-mobile-nav');
    const mcpLink = mobileNav.getByRole('link', {
      name: 'Connect MCP server',
      exact: true,
    });
    await expect(mcpLink).toBeInViewport();
    await mcpLink.click();

    await expect(page).toHaveURL(/\/docs\/mcp-server$/);
    await expect(
      page.getByRole('heading', { level: 1, name: 'Connect the ProCharting MCP server' }),
    ).toBeVisible();
    await expect(page.locator('pre').first()).toBeVisible();
    await expect(page.getByRole('button', { name: 'Toggle word wrap' }).first()).toBeVisible();
    await expect
      .poll(() =>
        page.evaluate(
          () => document.documentElement.scrollWidth <= document.documentElement.clientWidth,
        ),
      )
      .toBe(true);

    expect(failures.consoleErrors).toEqual([]);
    expect(failures.failedRequests).toEqual([]);
    expect(failures.pageErrors).toEqual([]);
    expect(failures.failedResponses).toEqual([]);
  });
});
