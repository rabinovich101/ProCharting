import fs from 'node:fs/promises';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { expect, test, type Page, type TestInfo } from '@playwright/test';
import type { HealthSnapshot } from '../../features/health/types/health';
import { HealthTokenStoreFixture } from './support/health-token-store';
import { E2E_BASE_URL } from './support/session';

const TOKEN_PAGE = '/admin/health/tokens';
const TOKEN_DATA = '/admin/health/tokens/data';
const HEALTH_API = '/api/observability';
const HEALTH_MCP = '/api/observability/mcp';
const PROOF_DIRECTORY = path.resolve(process.cwd(), '../../.cache/verification/health-tokens');
const ADMIN_CREDENTIALS_FILE =
  process.env.PROCHARTS_ADMIN_CREDENTIALS_FILE ??
  path.join(process.cwd(), 'test-results', 'admin-credentials.json');
const tokenStore = new HealthTokenStoreFixture();

interface TokenMetadata {
  id: string;
  name: string;
  prefix: string;
  expiresAt: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
}

interface BrowserDiagnostics {
  runtimeErrors: string[];
  consoleErrors: string[];
  requestFailures: string[];
  responses: Array<{ pathname: string; method: string; status: number }>;
}

async function loginAsAdmin(page: Page) {
  await page.goto('/admin?next=%2Fadmin%2Fhealth');
  await page.getByLabel('Username').fill('test-admin');
  await page.getByLabel('Password', { exact: true }).fill('test-password');
  await page.getByRole('button', { name: 'Enter admin' }).click();
  await expect(page).toHaveURL(/\/admin\/health$/);
}

async function verifyBrowser(
  page: Page,
  testInfo: TestInfo,
  scenario: (diagnostics: BrowserDiagnostics) => Promise<void>,
  expectedHttpFailures: number[] = [],
) {
  const diagnostics: BrowserDiagnostics = {
    runtimeErrors: [],
    consoleErrors: [],
    requestFailures: [],
    responses: [],
  };
  const devtools = await page.context().newCDPSession(page);
  const requestMethods = new Map<string, string>();
  await devtools.send('Runtime.enable');
  await devtools.send('Network.enable');
  devtools.on('Runtime.exceptionThrown', ({ exceptionDetails }) =>
    diagnostics.runtimeErrors.push(
      exceptionDetails.exception?.description ?? exceptionDetails.text,
    ),
  );
  devtools.on('Network.loadingFailed', ({ errorText, canceled }) => {
    if (!canceled) diagnostics.requestFailures.push(errorText);
  });
  devtools.on('Network.requestWillBeSent', ({ requestId, request }) => {
    const pathname = new URL(request.url).pathname;
    if (pathname === TOKEN_DATA || pathname.startsWith(HEALTH_API)) {
      requestMethods.set(requestId, request.method);
    }
  });
  devtools.on('Network.responseReceived', ({ requestId, response }) => {
    const pathname = new URL(response.url).pathname;
    if (pathname === TOKEN_DATA || pathname.startsWith(HEALTH_API)) {
      diagnostics.responses.push({
        pathname,
        method: requestMethods.get(requestId) ?? 'unknown',
        status: response.status,
      });
    }
  });
  page.on('console', (message) => {
    if (message.type() === 'error') diagnostics.consoleErrors.push(message.text());
  });
  page.on('pageerror', (error) => diagnostics.runtimeErrors.push(error.message));
  try {
    await scenario(diagnostics);
    expect(diagnostics.runtimeErrors).toEqual([]);
    expect(
      diagnostics.consoleErrors.filter(
        (message) =>
          !expectedHttpFailures.some(
            (status) =>
              message.includes('Failed to load resource') && message.includes(`${status}`),
          ),
      ),
    ).toEqual([]);
    expect(diagnostics.requestFailures).toEqual([]);
    expect(
      diagnostics.responses.filter(
        ({ status }) => status >= 400 && !expectedHttpFailures.includes(status),
      ),
    ).toEqual([]);
  } finally {
    await fs.mkdir(PROOF_DIRECTORY, { recursive: true });
    const name = testInfo.title.replace(/[^a-z0-9]+/gi, '-').toLowerCase();
    const proof = JSON.stringify(
      {
        title: testInfo.title,
        url: page.url(),
        fixture: 'PostgREST health_api_tokens table; no browser/API/auth/MCP interception',
        expectedHttpFailures,
        ...diagnostics,
        tableRequests: tokenStore.requests,
      },
      null,
      2,
    );
    await fs.writeFile(path.join(PROOF_DIRECTORY, `${name}.json`), proof);
    if (!page.isClosed()) {
      const aria = (await page.locator('body').ariaSnapshot()).replace(
        /pch_[0-9a-f-]+\.[A-Za-z0-9_-]+/g,
        '[redacted verification token]',
      );
      await fs.writeFile(path.join(PROOF_DIRECTORY, `${name}.aria.txt`), aria);
    }
    await testInfo.attach('health-token-devtools.json', {
      body: proof,
      contentType: 'application/json',
    });
    if (!page.isClosed()) await devtools.detach();
  }
}

test.describe('health API tokens', () => {
  test.beforeAll(async () => tokenStore.start());
  test.afterAll(async () => tokenStore.stop());
  test.beforeEach(async ({ page }) => {
    tokenStore.reset();
    await fs.rm(ADMIN_CREDENTIALS_FILE, { force: true });
    await page.route('https://www.googletagmanager.com/**', (route) =>
      route.fulfill({ contentType: 'application/javascript', body: '' }),
    );
    await page.route('https://www.google-analytics.com/**', (route) =>
      route.fulfill({ status: 204, body: '' }),
    );
    // This fixture verifies token authorization with no telemetry collector configured.
    await page.route('**/api/telemetry', (route) => route.fulfill({ status: 204, body: '' }));
  });
  test.afterEach(async () => fs.rm(ADMIN_CREDENTIALS_FILE, { force: true }));

  test('protects management and read endpoints without exposing health data', async ({
    page,
    request,
  }, testInfo) => {
    await verifyBrowser(page, testInfo, async () => {
      for (const endpoint of [TOKEN_DATA, HEALTH_API, HEALTH_MCP]) {
        const response = await request.get(endpoint);
        expect(response.status()).toBe(401);
        expect(response.headers()['cache-control']).toContain('no-store');
        expect(await response.text()).not.toContain('services');
      }
      for (const method of ['post', 'delete'] as const) {
        const response = await request[method](TOKEN_DATA, {
          headers: { origin: E2E_BASE_URL },
          data: { name: 'Unauthorized', expiresInDays: 30 },
        });
        expect(response.status()).toBe(401);
      }
      const invalid = await request.get(HEALTH_API, {
        headers: { authorization: 'Bearer pch_invalid' },
      });
      expect(invalid.status()).toBe(401);
      await page.goto(TOKEN_PAGE);
      await expect(page).toHaveURL(/\/admin\?next=%2Fadmin%2Fhealth%2Ftokens/);
      await expect(page.getByRole('button', { name: 'Enter admin' })).toBeVisible();
      expect(tokenStore.rows).toHaveLength(0);
    });
  });

  test('creates copies uses and revokes a persistent token through the real UI API and MCP', async ({
    page,
    request,
  }, testInfo) => {
    test.setTimeout(90_000);
    await verifyBrowser(page, testInfo, async (diagnostics) => {
      await loginAsAdmin(page);
      await page.getByRole('link', { name: 'API tokens', exact: true }).click();
      await expect(page).toHaveURL(new RegExp(`${TOKEN_PAGE}$`));
      await expect(
        page.getByRole('heading', { name: 'Health API tokens', exact: true }),
      ).toBeVisible();
      await expect(page.getByText('No tokens yet', { exact: true })).toBeVisible();
      await page.getByLabel('Token name', { exact: true }).fill('Codex verification laptop');
      await page.getByRole('combobox', { name: 'Expires after', exact: true }).selectOption('30');
      const creation = page.waitForResponse(
        (response) => response.url().endsWith(TOKEN_DATA) && response.request().method() === 'POST',
      );
      await page.getByRole('button', { name: 'Generate token', exact: true }).click();
      const creationResponse = await creation;
      expect(creationResponse.status()).toBe(201);
      expect(creationResponse.headers()['cache-control']).toContain('no-store');
      await expect(
        page.getByRole('heading', { name: 'Copy your token now', exact: true }),
      ).toBeVisible();
      const configuration = await page
        .getByLabel('Environment configuration', { exact: true })
        .innerText();
      const secret = configuration.match(/^PROCHARTS_HEALTH_TOKEN=(.+)$/m)?.[1];
      if (!secret) throw new Error('Generated environment configuration omitted the token.');
      expect(configuration).toContain(`PROCHARTS_HEALTH_URL=${E2E_BASE_URL}${HEALTH_API}`);
      const tokenRow = page.getByRole('row').filter({ hasText: 'Codex verification laptop' });
      await expect(tokenRow).toContainText('Active');
      await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
      await page.getByRole('button', { name: 'Copy .env configuration', exact: true }).click();
      await expect(page.getByText('Configuration copied.', { exact: true })).toBeVisible();
      expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(configuration);
      expect(JSON.stringify(tokenStore.rows)).not.toContain(secret);
      expect(tokenStore.rows).toHaveLength(1);
      const expiresAt = Date.parse(String(tokenStore.rows[0].expires_at));
      expect(expiresAt - Date.now()).toBeGreaterThan(29 * 24 * 60 * 60 * 1000);
      expect(expiresAt - Date.now()).toBeLessThanOrEqual(30 * 24 * 60 * 60 * 1000);
      await fs.mkdir(PROOF_DIRECTORY, { recursive: true });
      const computedStyles = await page.evaluate(() =>
        ['.pc-health-token-form', '.pc-health-token-code', '.pc-health-token-table td'].map(
          (selector) => {
            const element = document.querySelector(selector);
            if (!element) throw new Error(`Missing token style target: ${selector}`);
            const style = getComputedStyle(element);
            return {
              selector,
              color: style.color,
              background: style.backgroundColor,
              border: style.borderColor,
              borderRadius: style.borderRadius,
              font: style.fontFamily,
              padding: style.padding,
            };
          },
        ),
      );
      await fs.writeFile(
        path.join(PROOF_DIRECTORY, 'app-computed-styles.json'),
        JSON.stringify(computedStyles, null, 2),
      );
      await page.screenshot({
        path: path.join(PROOF_DIRECTORY, 'tokens-created-desktop.png'),
        fullPage: true,
        mask: [page.getByLabel('Environment configuration', { exact: true })],
      });

      const authorization = `Bearer ${secret}`;
      const snapshotResponse = await request.get(HEALTH_API, { headers: { authorization } });
      expect(snapshotResponse.status()).toBe(200);
      expect(snapshotResponse.headers()['cache-control']).toContain('no-store');
      const snapshot = (await snapshotResponse.json()) as HealthSnapshot;
      expect(snapshot.services.find((service) => service.id === 'app')?.status).toBe('degraded');
      expect(snapshot.logs.entries).toEqual([]);
      expect(snapshot.logs.sources.some((source) => source.status !== 'available')).toBe(true);
      const mcpHeaders = { authorization, accept: 'application/json, text/event-stream' };
      const initialize = await request.post(HEALTH_MCP, {
        headers: mcpHeaders,
        data: {
          jsonrpc: '2.0',
          id: 1,
          method: 'initialize',
          params: {
            protocolVersion: '2025-06-18',
            capabilities: {},
            clientInfo: { name: 'playwright', version: '1' },
          },
        },
      });
      expect(initialize.status()).toBe(200);
      expect((await initialize.json()).result.capabilities.tools).toBeDefined();
      const tools = await request.post(HEALTH_MCP, {
        headers: mcpHeaders,
        data: { jsonrpc: '2.0', id: 2, method: 'tools/list' },
      });
      expect(tools.status()).toBe(200);
      expect(
        (await tools.json()).result.tools.map((tool: { name: string }) => tool.name).sort(),
      ).toEqual(['get_health_logs', 'get_health_status']);
      for (const name of ['get_health_status', 'get_health_logs']) {
        const call = await request.post(HEALTH_MCP, {
          headers: mcpHeaders,
          data: { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name, arguments: {} } },
        });
        expect(call.status()).toBe(200);
        const result = (await call.json()).result;
        expect(result.isError).not.toBe(true);
        expect(result.content[0].type).toBe('text');
        expect(result.structuredContent.checkedAt).toBeDefined();
      }
      const mcpClient = new Client({ name: 'health-token-verification', version: '1.0.0' });
      try {
        await mcpClient.connect(
          new StreamableHTTPClientTransport(new URL(`${E2E_BASE_URL}${HEALTH_MCP}`), {
            requestInit: { headers: { authorization } },
          }),
        );
        expect((await mcpClient.listTools()).tools).toHaveLength(2);
        expect(
          (await mcpClient.callTool({ name: 'get_health_status', arguments: { service: 'app' } }))
            .isError,
        ).not.toBe(true);
      } finally {
        await mcpClient.close();
      }
      const managementWithReadToken = await request.get(TOKEN_DATA, { headers: { authorization } });
      expect(managementWithReadToken.status()).toBe(401);
      const invalidFilter = await request.get(`${HEALTH_API}?level=not-a-level`, {
        headers: { authorization },
      });
      expect(invalidFilter.status()).toBe(400);
      const adminCookieWithoutToken = await page.context().request.get(HEALTH_API);
      expect(adminCookieWithoutToken.status()).toBe(401);
      await page.reload();
      await expect(tokenRow).toContainText('Active');
      await expect(
        page.getByRole('heading', { name: 'Copy your token now', exact: true }),
      ).toHaveCount(0);
      await expect(page.locator('body')).not.toContainText(secret);
      const list = await page.context().request.get(TOKEN_DATA);
      const metadata = (await list.json()) as { tokens: TokenMetadata[] };
      expect(metadata.tokens[0].lastUsedAt).not.toBeNull();
      expect(JSON.stringify(metadata)).not.toContain(secret);
      expect(JSON.stringify(metadata)).not.toContain('token_hash');
      await expect(tokenRow).not.toContainText('Never');
      await page.setViewportSize({ width: 390, height: 844 });
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
        true,
      );
      await page.screenshot({
        path: path.join(PROOF_DIRECTORY, 'tokens-mobile.png'),
        fullPage: true,
      });
      await page
        .getByRole('button', { name: 'Revoke Codex verification laptop', exact: true })
        .click();
      await page.getByRole('button', { name: 'Cancel', exact: true }).click();
      await expect(tokenRow).toContainText('Active');
      await page
        .getByRole('button', { name: 'Revoke Codex verification laptop', exact: true })
        .click();
      await page.getByRole('button', { name: 'Confirm revoke', exact: true }).click();
      await expect(tokenRow).toContainText('Revoked');
      await page.reload();
      await expect(tokenRow).toContainText('Revoked');
      expect((await request.get(HEALTH_API, { headers: { authorization } })).status()).toBe(401);
      expect(
        (
          await request.post(HEALTH_MCP, {
            headers: mcpHeaders,
            data: { jsonrpc: '2.0', id: 4, method: 'tools/list' },
          })
        ).status(),
      ).toBe(401);
      await expect.poll(() => diagnostics.responses.length).toBeGreaterThan(3);
      await page.getByRole('link', { name: 'Back to health', exact: true }).click();
      await expect(page).toHaveURL(/\/admin\/health$/);
    });
  });

  test('recovers from unavailable token storage and clears the secret when the admin session expires', async ({
    page,
  }, testInfo) => {
    await verifyBrowser(
      page,
      testInfo,
      async () => {
        await loginAsAdmin(page);
        tokenStore.isAvailable = false;
        await page.getByRole('link', { name: 'API tokens', exact: true }).click();
        await expect(
          page.getByText('Could not complete token request', { exact: true }),
        ).toBeVisible();
        await expect(
          page.getByRole('button', { name: 'Generate token', exact: true }),
        ).toBeDisabled();
        tokenStore.isAvailable = true;
        await page.getByRole('button', { name: 'Refresh tokens', exact: true }).click();
        await expect(page.getByText('No tokens yet', { exact: true })).toBeVisible();
        await expect(
          page.getByText('Could not complete token request', { exact: true }),
        ).toHaveCount(0);
        await page.getByLabel('Token name', { exact: true }).fill('Session expiry verification');
        await page.getByRole('button', { name: 'Generate token', exact: true }).click();
        await expect(
          page.getByRole('heading', { name: 'Copy your token now', exact: true }),
        ).toBeVisible();
        await page.context().clearCookies();
        await page.getByRole('button', { name: 'Refresh tokens', exact: true }).click();
        await expect(page.getByText('Admin session expired', { exact: true })).toBeVisible();
        await expect(page.getByLabel('Environment configuration', { exact: true })).toHaveCount(0);
        await expect(
          page.getByRole('table', { name: 'Health API tokens', exact: true }),
        ).toHaveCount(0);
        await expect(
          page.getByRole('link', { name: 'Sign in to admin', exact: true }),
        ).toHaveAttribute('href', '/admin?next=%2Fadmin%2Fhealth%2Ftokens');
      },
      [503, 401],
    );
  });

  test('rejects cross-origin management and expired tokens', async ({
    page,
    request,
  }, testInfo) => {
    await verifyBrowser(page, testInfo, async () => {
      await loginAsAdmin(page);
      const adminRequest = page.context().request;
      const rejected = await adminRequest.post(TOKEN_DATA, {
        headers: { origin: 'https://untrusted.example' },
        data: { name: 'Wrong origin', expiresInDays: 30 },
      });
      expect(rejected.status()).toBe(403);
      expect(tokenStore.rows).toHaveLength(0);
      const missingOrigin = await adminRequest.post(TOKEN_DATA, {
        data: { name: 'Missing origin', expiresInDays: 30 },
      });
      expect(missingOrigin.status()).toBe(403);
      const wrongContentType = await adminRequest.post(TOKEN_DATA, {
        headers: { origin: E2E_BASE_URL, 'content-type': 'text/plain' },
        data: JSON.stringify({ name: 'Wrong content type', expiresInDays: 30 }),
      });
      expect(wrongContentType.status()).toBe(415);
      const created = await adminRequest.post(TOKEN_DATA, {
        headers: { origin: E2E_BASE_URL },
        data: { name: 'Expired verification token', expiresInDays: 30 },
      });
      expect(created.status()).toBe(201);
      const { secret } = (await created.json()) as { secret: string };
      // The fixture models elapsed database time; application validation is unchanged.
      tokenStore.rows[0].expires_at = new Date(Date.now() - 60_000).toISOString();
      const headers = {
        authorization: `Bearer ${secret}`,
        accept: 'application/json, text/event-stream',
      };
      expect((await request.get(HEALTH_API, { headers })).status()).toBe(401);
      expect(
        (
          await request.post(HEALTH_MCP, {
            headers,
            data: { jsonrpc: '2.0', id: 1, method: 'tools/list' },
          })
        ).status(),
      ).toBe(401);
      await page.goto(TOKEN_PAGE);
      await expect(
        page.getByRole('row').filter({ hasText: 'Expired verification token' }),
      ).toContainText('Expired');
    });
  });
});
