import fs from 'node:fs/promises';
import path from 'node:path';
import { expect, test, type Page, type TestInfo } from '@playwright/test';
import type { HealthLogEntry, HealthSnapshot } from '../../features/health/types/health';

const PROOF_DIRECTORY = path.resolve(process.cwd(), '../../.cache/verification/service-health');
const HEALTH_DATA_PATH = '/admin/health/data';
const ADMIN_CREDENTIALS_FILE =
  process.env.PROCHARTS_ADMIN_CREDENTIALS_FILE ??
  path.join(process.cwd(), 'test-results', 'admin-credentials.json');

interface BrowserDiagnostics {
  consoleErrors: string[];
  runtimeErrors: string[];
  requestFailures: string[];
  healthRequests: string[];
  healthResponses: Array<{ url: string; status: number }>;
}

const loginAsAdmin = async (page: Page) => {
  await page.goto('/admin');
  await page.getByLabel('Username').fill('test-admin');
  await page.getByLabel('Password', { exact: true }).fill('test-password');
  await page.getByRole('button', { name: 'Enter admin' }).click();
  await expect(page).toHaveURL(/\/admin\/users/);
};

const createHealthSnapshot = (): HealthSnapshot => {
  const timestamp = new Date().toISOString();
  const serviceDefinitions = [
    ['app', 'Web app'],
    ['market-data', 'Market data'],
    ['scanner', 'Scanner'],
    ['data-quality', 'Data quality'],
    ['python-runner', 'Python runner'],
    ['supabase-postgres', 'PostgreSQL'],
    ['supabase-auth', 'Supabase Auth'],
    ['redis', 'Redis'],
    ['caddy', 'Caddy'],
    ['cloudflared', 'Cloudflare Tunnel'],
    ['observability', 'Log collector'],
    ['supabase-storage', 'Supabase Storage'],
  ];
  const entries: HealthLogEntry[] = [
    {
      id: 'scanner-error-1',
      timestamp,
      service: 'scanner',
      instance: 'scanner-test-1',
      level: 'error',
      message: 'Scanner provider request timed out',
      context: { requestId: 'health-browser-test', provider: 'fixture-provider', retryable: true },
    },
    {
      id: 'scanner-info-1',
      timestamp,
      service: 'scanner',
      level: 'info',
      message: 'Scanner refresh completed',
    },
    {
      id: 'scanner-info-old',
      timestamp: new Date(Date.now() - 30 * 60_000).toISOString(),
      service: 'scanner',
      level: 'info',
      message: 'Scanner older retained refresh',
    },
    {
      id: 'web-warn-1',
      timestamp,
      service: 'app',
      level: 'warn',
      message: 'Web cache is warming',
    },
    {
      id: 'storage-unknown-1',
      timestamp,
      service: 'supabase-storage',
      level: 'unknown',
      message: 'Storage worker emitted a plain text entry',
    },
  ];
  return {
    checkedAt: timestamp,
    collection: { status: 'fresh', lastSuccessAt: timestamp },
    checks: [
      {
        id: 'scanner-coverage',
        name: 'Scanner coverage',
        service: 'scanner',
        status: 'degraded',
        detail: 'One interval has incomplete indicator coverage.',
        checkedAt: timestamp,
        latencyMs: 18,
      },
      {
        id: 'app-readiness',
        name: 'App dependency readiness',
        service: 'app',
        status: 'healthy',
        detail: 'Configured dependencies responded.',
        checkedAt: timestamp,
        latencyMs: 8,
      },
    ],
    incidents: ['scanner', 'app'].map((service) => ({
      id: `${service}:${timestamp}`,
      checkId: `${service}-coverage`,
      name: `${service} coverage incident`,
      service,
      status: service === 'scanner' ? 'open' : 'resolved',
      detail: 'Bounded test incident.',
      consecutiveFailures: service === 'scanner' ? 3 : 0,
      consecutiveSuccesses: service === 'scanner' ? 0 : 2,
      firstFailedAt: timestamp,
      openedAt: timestamp,
      updatedAt: timestamp,
      resolvedAt: service === 'scanner' ? null : timestamp,
    })),
    services: serviceDefinitions.map(([id, name]) => ({
      id,
      name,
      description: `${name} service`,
      status: id === 'scanner' ? 'degraded' : id === 'redis' ? 'unavailable' : 'healthy',
      detail:
        id === 'scanner'
          ? 'One provider is responding slowly.'
          : id === 'redis'
            ? 'Connection refused.'
            : 'Service responded successfully.',
      latencyMs: 12,
      uptimeSeconds: 3_661,
    })),
    logs: {
      entries,
      sources: serviceDefinitions.map(([service]) => ({
        service,
        status: service === 'scanner' ? 'partial' : 'available',
        ...(service === 'scanner'
          ? {
              failures: ['One fixture instance is unavailable.'],
              detail: 'One of two log sources is readable.',
            }
          : {}),
      })),
      limit: 500,
      truncated: false,
      retention: 'Fixture logs from the last 24 hours.',
      archive: {
        enabled: true,
        entryCount: 100,
        entryLimit: 10000,
        byteLimit: 1048576,
        retentionHours: 168,
        oldestAt: timestamp,
        newestAt: timestamp,
        lastCollectedAt: timestamp,
        trimmed: false,
      },
    },
  };
};

const mockHealthSnapshot = async (
  page: Page,
  responseState: { status: number; stale?: boolean; archiveStale?: boolean } = { status: 200 },
): Promise<string[]> => {
  const requests: string[] = [];
  await page.route(
    (url) => url.pathname === HEALTH_DATA_PATH,
    async (route) => {
      const url = new URL(route.request().url());
      requests.push(url.search);
      if (responseState.status !== 200) {
        await route.fulfill({
          status: responseState.status,
          json: { error: responseState.status === 401 ? 'Unauthorized' : 'Collector unavailable' },
        });
        return;
      }
      const snapshot = createHealthSnapshot();
      const service = url.searchParams.get('service');
      const level = url.searchParams.get('level');
      const query = url.searchParams.get('query')?.toLowerCase();
      const since = Number(url.searchParams.get('since') ?? 15);
      snapshot.logs.entries = snapshot.logs.entries.filter(
        (entry) =>
          (!service || service === 'all' || entry.service === service) &&
          (!level || level === 'all' || entry.level === level) &&
          Date.parse(entry.timestamp) >= Date.now() - since * 60_000 &&
          (!query || JSON.stringify(entry).toLowerCase().includes(query)),
      );
      if (responseState.stale) {
        snapshot.collection = {
          status: 'stale',
          detail: 'Collector unavailable; retained evidence may be stale.',
        };
        snapshot.logs.entries = responseState.archiveStale
          ? [
              {
                id: 'newly-archived-error',
                timestamp: new Date().toISOString(),
                service: 'scanner',
                level: 'error',
                message: 'Newly archived scanner request failed',
              },
            ]
          : [];
        if (!responseState.archiveStale) delete snapshot.logs.archive;
        snapshot.logs.sources = snapshot.logs.sources.map((source) => ({
          ...source,
          status: 'unavailable',
        }));
      }
      await route.fulfill({ json: snapshot });
    },
  );
  return requests;
};

const verifyBrowser = async (
  page: Page,
  testInfo: TestInfo,
  scenario: (diagnostics: BrowserDiagnostics) => Promise<void>,
  expectedHttpFailures: number[] = [],
) => {
  const diagnostics: BrowserDiagnostics = {
    consoleErrors: [],
    runtimeErrors: [],
    requestFailures: [],
    healthRequests: [],
    healthResponses: [],
  };
  const devtools = await page.context().newCDPSession(page);
  await devtools.send('Runtime.enable');
  await devtools.send('Network.enable');
  devtools.on('Runtime.exceptionThrown', ({ exceptionDetails }) => {
    diagnostics.runtimeErrors.push(
      exceptionDetails.exception?.description ?? exceptionDetails.text,
    );
  });
  devtools.on('Network.requestWillBeSent', ({ request }) => {
    if (new URL(request.url).pathname === HEALTH_DATA_PATH) {
      diagnostics.healthRequests.push(request.url);
    }
  });
  devtools.on('Network.responseReceived', ({ response }) => {
    if (new URL(response.url).pathname === HEALTH_DATA_PATH) {
      diagnostics.healthResponses.push({ url: response.url, status: response.status });
    }
  });
  devtools.on('Network.loadingFailed', ({ errorText, canceled }) => {
    if (!canceled) diagnostics.requestFailures.push(errorText);
  });
  page.on('console', (message) => {
    if (message.type() === 'error') diagnostics.consoleErrors.push(message.text());
  });
  page.on('pageerror', (error) => diagnostics.runtimeErrors.push(error.message));
  try {
    await scenario(diagnostics);
    expect(diagnostics.runtimeErrors).toEqual([]);
    expect(diagnostics.requestFailures).toEqual([]);
    expect(
      diagnostics.consoleErrors.filter(
        (message) =>
          !expectedHttpFailures.some(
            (status) =>
              message.includes('Failed to load resource') && message.includes(`${status}`),
          ),
      ),
    ).toEqual([]);
    expect(
      diagnostics.healthResponses.filter(
        ({ status }) => status >= 400 && !expectedHttpFailures.includes(status),
      ),
    ).toEqual([]);
  } finally {
    await fs.mkdir(PROOF_DIRECTORY, { recursive: true });
    const proofName = testInfo.title.replace(/[^a-z0-9]+/gi, '-').toLowerCase();
    const proof = JSON.stringify(
      { title: testInfo.title, url: page.url(), expectedHttpFailures, ...diagnostics },
      null,
      2,
    );
    await fs.writeFile(path.join(PROOF_DIRECTORY, `${proofName}.json`), proof);
    await fs.writeFile(
      path.join(PROOF_DIRECTORY, `${proofName}.aria.txt`),
      await page.locator('body').ariaSnapshot(),
    );
    await testInfo.attach('admin-health-devtools.json', {
      body: proof,
      contentType: 'application/json',
    });
    if (!page.isClosed()) await devtools.detach();
  }
};

test.describe('admin service health and project logs', () => {
  test.beforeEach(async ({ page }) => {
    await fs.rm(ADMIN_CREDENTIALS_FILE, { force: true });
    await page.route('https://www.googletagmanager.com/**', (route) =>
      route.fulfill({ contentType: 'application/javascript', body: '' }),
    );
    await page.route('https://www.google-analytics.com/**', (route) =>
      route.fulfill({ status: 204, body: '' }),
    );
    // This health fixture has no collector; the dedicated telemetry suite verifies reporting.
    await page.route('**/api/telemetry', (route) => route.fulfill({ status: 204, body: '' }));
  });

  test.afterEach(async () => {
    await fs.rm(ADMIN_CREDENTIALS_FILE, { force: true });
  });

  test('protects the health pages and data endpoint with the admin session', async ({
    page,
    request,
  }, testInfo) => {
    await verifyBrowser(page, testInfo, async () => {
      const response = await request.get(HEALTH_DATA_PATH);
      expect(response.status()).toBe(401);
      for (const healthPath of ['/admin/health', '/admin/health/scanner']) {
        await page.goto(healthPath);
        await expect(page).toHaveURL(new RegExp(`/admin\\?next=${encodeURIComponent(healthPath)}`));
        await expect(page.getByRole('button', { name: 'Enter admin' })).toBeVisible();
      }
    });
  });

  test('shows the real web health and honest local service configuration', async ({
    page,
  }, testInfo) => {
    await verifyBrowser(page, testInfo, async (diagnostics) => {
      await loginAsAdmin(page);
      await page.getByRole('link', { name: /Health/ }).click();
      await expect(page).toHaveURL(/\/admin\/health$/);
      await expect(
        page.getByRole('heading', { name: 'Service health', exact: true }),
      ).toBeVisible();
      await expect(page.getByRole('heading', { name: 'Project logs', exact: true })).toBeVisible();
      await expect(page.getByText('Checking services', { exact: true })).toHaveCount(0);
      const response = await page.context().request.get(HEALTH_DATA_PATH);
      expect(response.status()).toBe(200);
      const snapshot = (await response.json()) as HealthSnapshot;
      expect(snapshot.services.find((service) => service.id === 'app')?.status).toBe('degraded');
      expect(snapshot.services.some((service) => service.status === 'unconfigured')).toBe(true);
      expect(snapshot.logs.sources.some((source) => source.status !== 'available')).toBe(true);
      await expect(page.getByRole('link', { name: /Web app/ })).toBeVisible();
      await expect(page.getByRole('link', { name: /Scanner/ })).toBeVisible();
      // The fallback renders the whole shared inventory, including the alerts project.
      expect(snapshot.services.map((service) => service.id)).toContain('alerts');
      await expect(
        page.getByRole('link', { name: /Chart alert evaluation and email/ }),
      ).toBeVisible();
      await expect.poll(() => diagnostics.healthResponses.length).toBeGreaterThan(0);
      await fs.mkdir(PROOF_DIRECTORY, { recursive: true });
      await fs.writeFile(
        path.join(PROOF_DIRECTORY, 'local-health-response.json'),
        JSON.stringify(snapshot, null, 2),
      );
    });
  });

  test('filters service logs expands context exports visible entries and fits mobile', async ({
    page,
  }, testInfo) => {
    await verifyBrowser(page, testInfo, async () => {
      const healthRequests = await mockHealthSnapshot(page);
      await loginAsAdmin(page);
      await page.getByRole('link', { name: /Health/ }).click();
      await expect(
        page.getByText('Scanner provider request timed out', { exact: true }),
      ).toBeVisible();
      await expect(page.getByText('Web cache is warming', { exact: true })).toBeVisible();
      await expect(page.getByText('Scanner older retained refresh', { exact: true })).toHaveCount(
        0,
      );
      await expect(
        page.getByRole('heading', { name: 'Operational checks', exact: true }),
      ).toBeVisible();
      await expect(
        page.getByRole('heading', { name: 'Incident history', exact: true }),
      ).toBeVisible();
      await expect(page.getByText(/Scanner: partial/)).toBeVisible();
      await expect(page.getByText(/Archive enabled · 100 retained entries/)).toBeVisible();
      await expect(page.getByRole('link', { name: /Supabase Storage/ })).toBeVisible();
      await fs.mkdir(PROOF_DIRECTORY, { recursive: true });
      await page.screenshot({
        path: path.join(PROOF_DIRECTORY, 'overview-desktop.png'),
        fullPage: true,
      });
      const computedStyles = await page.evaluate(() =>
        ['.pc-health-card', '.pc-health-control', '.pc-health-table td'].map((selector) => {
          const element = document.querySelector(selector);
          if (!element) throw new Error(`Missing style target: ${selector}`);
          const style = getComputedStyle(element);
          return {
            selector,
            backgroundColor: style.backgroundColor,
            borderColor: style.borderColor,
            borderRadius: style.borderRadius,
            padding: style.padding,
            fontFamily: style.fontFamily,
          };
        }),
      );
      await fs.writeFile(
        path.join(PROOF_DIRECTORY, 'app-computed-styles.json'),
        JSON.stringify(computedStyles, null, 2),
      );

      await page.getByRole('link', { name: /Scanner/ }).click();
      await expect(page).toHaveURL(/\/admin\/health\/scanner$/);
      await expect(
        page.getByRole('heading', { name: 'Scanner health', exact: true }),
      ).toBeVisible();
      await expect(page.getByRole('heading', { name: 'Scanner logs', exact: true })).toBeVisible();
      await expect(page.getByRole('combobox', { name: 'Service', exact: true })).toHaveValue(
        'scanner',
      );
      await expect(page.getByText('Web cache is warming', { exact: true })).toHaveCount(0);
      await expect(page.locator('section[aria-labelledby="health-services-title"]')).toContainText(
        '0 healthy · 1 degraded · 0 unavailable · 0 unconfigured',
      );
      await expect(page.getByLabel('Operational check results').getByRole('row')).toHaveCount(2);
      await expect(page.getByLabel('Operational check results')).toContainText('Scanner coverage');
      await expect(page.getByLabel('Operational check results')).not.toContainText(
        'App dependency readiness',
      );
      await expect(page.getByLabel('Incident history entries').getByRole('row')).toHaveCount(2);
      await expect(page.getByLabel('Incident history entries')).toContainText(
        'scanner coverage incident',
      );
      await page.getByRole('combobox', { name: 'Time range', exact: true }).selectOption('60');
      await expect(page.getByText('Scanner older retained refresh', { exact: true })).toBeVisible();
      await page.getByRole('combobox', { name: 'Time range', exact: true }).selectOption('15');
      await expect(page.getByText('Scanner older retained refresh', { exact: true })).toHaveCount(
        0,
      );
      await page.getByRole('combobox', { name: 'Level', exact: true }).selectOption('error');
      await page.getByRole('combobox', { name: 'Time range', exact: true }).selectOption('60');
      await page.getByLabel('Search logs', { exact: true }).fill('provider');
      await expect
        .poll(() =>
          healthRequests.some((query) => {
            const parameters = new URLSearchParams(query);
            return (
              parameters.get('service') === 'scanner' &&
              parameters.get('level') === 'error' &&
              parameters.get('since') === '60' &&
              parameters.get('query') === 'provider'
            );
          }),
        )
        .toBe(true);
      await expect(page.getByText('Scanner refresh completed', { exact: true })).toHaveCount(0);
      await page.getByText('Scanner provider request timed out', { exact: true }).click();
      await expect(page.locator('details[open] pre')).toContainText('health-browser-test');
      await expect(page.locator('details[open] pre')).toContainText('scanner-test-1');

      const downloadPromise = page.waitForEvent('download');
      await page.getByRole('button', { name: 'Export visible logs', exact: true }).click();
      const download = await downloadPromise;
      const downloadPath = await download.path();
      if (!downloadPath) throw new Error('The log export did not create a downloaded file.');
      const exportedText = await fs.readFile(downloadPath, 'utf8');
      const exportedEntries = JSON.parse(exportedText) as HealthLogEntry[];
      expect(exportedEntries.map((entry) => entry.id)).toEqual(['scanner-error-1']);
      expect(exportedText).toContain('Scanner provider request timed out');
      expect(exportedText).toContain('health-browser-test');
      expect(exportedText).not.toContain('Scanner refresh completed');
      expect(exportedText).not.toContain('Web cache is warming');
      await download.delete();

      await page.setViewportSize({ width: 390, height: 844 });
      await expect
        .poll(() => page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth))
        .toBe(false);
      const logScroller = page.getByLabel('Project log entries', { exact: true });
      await logScroller.hover();
      await page.mouse.wheel(800, 0);
      await expect
        .poll(() => logScroller.evaluate((element) => element.scrollLeft))
        .toBeGreaterThan(0);
      for (const label of ['Operational check results', 'Incident history entries']) {
        const scroller = page.getByLabel(label, { exact: true });
        await scroller.hover();
        await page.mouse.wheel(800, 0);
        await expect
          .poll(() => scroller.evaluate((element) => element.scrollLeft))
          .toBeGreaterThan(0);
      }
      await page.screenshot({
        path: path.join(PROOF_DIRECTORY, 'scanner-mobile.png'),
        fullPage: true,
      });
      await page.getByLabel('Search logs', { exact: true }).fill('nothing-matches-this');
      await expect(page.getByText('No matching logs', { exact: true })).toBeVisible();
      await page.getByLabel('Search logs', { exact: true }).fill('');
      await page.getByRole('combobox', { name: 'Level', exact: true }).selectOption('all');
      await page.getByRole('combobox', { name: 'Service', exact: true }).selectOption('app');
      await expect(page).toHaveURL(/\/admin\/health\/app$/);
      await expect(
        page.getByRole('heading', { name: 'Web app health', exact: true }),
      ).toBeVisible();
      await expect(page.getByText('Web cache is warming', { exact: true })).toBeVisible();
    });
  });

  test('opens a dedicated health page from every service card', async ({ page }, testInfo) => {
    test.setTimeout(60_000);
    await verifyBrowser(page, testInfo, async () => {
      await mockHealthSnapshot(page);
      await loginAsAdmin(page);
      await page.getByRole('link', { name: /Health/ }).click();
      for (const service of createHealthSnapshot().services) {
        const card = page.locator('.pc-health-card', {
          has: page.getByRole('heading', { name: service.name, exact: true }),
        });
        await expect(card).toHaveAttribute('href', `/admin/health/${service.id}`);
        await card.click();
        await expect(page).toHaveURL(new RegExp(`/admin/health/${service.id}$`));
        await expect(
          page.getByRole('heading', { name: `${service.name} health`, exact: true }),
        ).toBeVisible();
        await expect(page.getByRole('combobox', { name: 'Service', exact: true })).toHaveValue(
          service.id,
        );
        await expect(page.locator('.pc-health-card')).toHaveCount(1);
        await page.getByRole('link', { name: 'All services', exact: true }).click();
        await expect(page).toHaveURL(/\/admin\/health$/);
      }
    });
  });

  test('pauses automatic refresh while keeping manual refresh available', async ({
    page,
  }, testInfo) => {
    await verifyBrowser(page, testInfo, async () => {
      await page.clock.install();
      const healthRequests = await mockHealthSnapshot(page);
      await loginAsAdmin(page);
      await page.getByRole('link', { name: /Health/ }).click();
      await expect(page.getByText('Scanner refresh completed', { exact: true })).toBeVisible();
      await page.getByRole('button', { name: 'Pause', exact: true }).click();
      await expect(page.getByRole('button', { name: 'Resume', exact: true })).toHaveAttribute(
        'aria-pressed',
        'true',
      );
      const pausedRequestCount = healthRequests.length;
      await page.clock.runFor(20_001);
      expect(healthRequests).toHaveLength(pausedRequestCount);
      await page.getByRole('button', { name: 'Refresh', exact: true }).click();
      await expect.poll(() => healthRequests.length).toBe(pausedRequestCount + 1);
      await page.getByRole('button', { name: 'Resume', exact: true }).click();
      await page.clock.runFor(10_001);
      await expect.poll(() => healthRequests.length).toBeGreaterThan(pausedRequestCount + 1);
      await expect(page.getByRole('button', { name: 'Pause', exact: true })).toHaveAttribute(
        'aria-pressed',
        'false',
      );
    });
  });

  test('reports failed refreshes recovers on retry and shows expired sessions', async ({
    page,
  }, testInfo) => {
    await verifyBrowser(
      page,
      testInfo,
      async () => {
        const responseState = { status: 503 };
        await mockHealthSnapshot(page, responseState);
        await loginAsAdmin(page);
        await page.getByRole('link', { name: /Health/ }).click();
        await expect(
          page.getByText('Could not refresh health data', { exact: true }),
        ).toBeVisible();
        responseState.status = 200;
        await page.getByRole('button', { name: 'Refresh', exact: true }).click();
        await expect(page.getByText('Scanner refresh completed', { exact: true })).toBeVisible();
        await expect(page.getByText('Could not refresh health data', { exact: true })).toHaveCount(
          0,
        );
        responseState.status = 401;
        await page.getByRole('button', { name: 'Refresh', exact: true }).click();
        await expect(page.getByText('Admin session expired', { exact: true })).toBeVisible();
      },
      [401, 503],
    );
  });

  test('retains same-filter stale logs clears changed filters and clears expired sessions', async ({
    page,
  }, testInfo) => {
    await verifyBrowser(
      page,
      testInfo,
      async () => {
        const responseState = { status: 200, stale: false, archiveStale: false };
        await mockHealthSnapshot(page, responseState);
        await loginAsAdmin(page);
        await page.goto('/admin/health/scanner');
        await expect(page.getByText('Scanner refresh completed', { exact: true })).toBeVisible();
        await page.getByRole('button', { name: 'Pause', exact: true }).click();
        responseState.stale = true;
        await page.getByRole('button', { name: 'Refresh', exact: true }).click();
        await expect(
          page.getByText('Could not refresh health data', { exact: true }),
        ).toBeVisible();
        await expect(page.getByText('Scanner refresh completed', { exact: true })).toBeVisible();
        await expect(page.getByText(/Last successful collection:/)).toBeVisible();
        responseState.archiveStale = true;
        await page.getByRole('button', { name: 'Refresh', exact: true }).click();
        await expect(
          page.getByText('Newly archived scanner request failed', { exact: true }),
        ).toBeVisible();
        await expect(page.getByText('Scanner refresh completed', { exact: true })).toHaveCount(0);
        responseState.archiveStale = false;
        await page.getByRole('combobox', { name: 'Level', exact: true }).selectOption('error');
        await expect(page.getByText('Scanner refresh completed', { exact: true })).toHaveCount(0);
        await expect(
          page.getByText('Scanner provider request timed out', { exact: true }),
        ).toHaveCount(0);
        await expect(
          page.getByText('Newly archived scanner request failed', { exact: true }),
        ).toHaveCount(0);
        responseState.stale = false;
        await page.getByRole('button', { name: 'Refresh', exact: true }).click();
        await expect(
          page.getByText('Scanner provider request timed out', { exact: true }),
        ).toBeVisible();
        responseState.status = 503;
        await page.getByRole('combobox', { name: 'Level', exact: true }).selectOption('info');
        await expect(
          page.getByText('Could not refresh health data', { exact: true }),
        ).toBeVisible();
        await expect(
          page.getByText('Scanner provider request timed out', { exact: true }),
        ).toHaveCount(0);
        responseState.status = 200;
        await page.getByRole('button', { name: 'Refresh', exact: true }).click();
        await expect(page.getByText('Scanner refresh completed', { exact: true })).toBeVisible();
        responseState.status = 401;
        await page.getByRole('button', { name: 'Refresh', exact: true }).click();
        await expect(page.getByText('Admin session expired', { exact: true })).toBeVisible();
        await expect(page.getByText('Scanner refresh completed', { exact: true })).toHaveCount(0);
        await expect(page.getByLabel('Operational check results')).toHaveCount(0);
        await expect(
          page.getByRole('link', { name: 'Sign in to admin', exact: true }),
        ).toHaveAttribute('href', '/admin?next=%2Fadmin%2Fhealth%2Fscanner');
      },
      [401, 503],
    );
  });
});
