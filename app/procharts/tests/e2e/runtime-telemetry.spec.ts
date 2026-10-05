import fs from 'node:fs/promises';
import path from 'node:path';

import { expect, test } from '@playwright/test';

test('runtime telemetry captures browser failures without text, identity, or URL parameters', async ({
  page,
}) => {
  const payloads: Array<Record<string, unknown>> = [];
  const diagnostics = {
    console: [] as string[],
    runtime: [] as string[],
    requests: [] as number[],
    failedRequests: [] as Array<{ url: string; error: string; cancelled: boolean }>,
  };
  const devtools = await page.context().newCDPSession(page);
  await devtools.send('Network.enable');
  const networkRequests = new Map<string, string>();
  devtools.on('Network.requestWillBeSent', (event) =>
    networkRequests.set(event.requestId, event.request.url),
  );
  devtools.on('Network.loadingFailed', (event) =>
    diagnostics.failedRequests.push({
      url: networkRequests.get(event.requestId) ?? '',
      error: event.errorText,
      cancelled: event.canceled ?? false,
    }),
  );
  await page.route('https://www.googletagmanager.com/**', (route) =>
    route.fulfill({ contentType: 'application/javascript', body: '' }),
  );
  await page.route('https://www.google-analytics.com/**', (route) =>
    route.fulfill({ status: 204 }),
  );
  page.on('console', (message) => {
    if (message.type() === 'error') diagnostics.console.push(message.text());
  });
  page.on('pageerror', (error) => diagnostics.runtime.push(error.name));
  await page.route('**/api/telemetry', async (route) => {
    payloads.push(route.request().postDataJSON());
    await route.fulfill({ status: 204 });
  });
  page.on('requestfinished', (request) => {
    if (new URL(request.url()).pathname === '/api/telemetry') diagnostics.requests.push(204);
  });
  await page.goto('/admin?private=never-upload-this');
  await expect(page.getByLabel('Username')).toBeVisible();
  await expect.poll(() => payloads.some((payload) => payload.event === 'heartbeat')).toBe(true);
  await page.evaluate(() => {
    const error = new TypeError('person@example.test password=never-upload-this');
    window.dispatchEvent(new ErrorEvent('error', { error, message: error.message }));
    window.dispatchEvent(
      new PromiseRejectionEvent('unhandledrejection', {
        reason: error,
        promise: Promise.resolve(),
      }),
    );
    window.dispatchEvent(
      new PromiseRejectionEvent('unhandledrejection', {
        reason: new DOMException('cancelled', 'AbortError'),
        promise: Promise.resolve(),
      }),
    );
  });
  await expect
    .poll(() => payloads.filter((payload) => payload.event === 'runtime_error').length)
    .toBe(1);
  await expect
    .poll(() => payloads.filter((payload) => payload.event === 'unhandled_rejection').length)
    .toBe(1);
  expect(payloads.filter((payload) => payload.event !== 'heartbeat')).toEqual([
    { source: 'web-client', event: 'runtime_error', category: 'TypeError', route: '/admin/[page]' },
    {
      source: 'web-client',
      event: 'unhandled_rejection',
      category: 'TypeError',
      route: '/admin/[page]',
    },
  ]);
  expect(JSON.stringify(payloads)).not.toContain('never-upload-this');
  expect(JSON.stringify(payloads)).not.toContain('person@example.test');
  await page.evaluate(() => {
    for (let index = 0; index < 30; index += 1)
      window.dispatchEvent(new ErrorEvent('error', { error: new Error('bounded event storm') }));
  });
  await expect.poll(() => payloads.length).toBe(12);

  expect(diagnostics.runtime).toEqual([]);
  expect(diagnostics.console).toEqual([]);
  expect(
    diagnostics.failedRequests.filter(
      (failure) => !failure.cancelled || failure.error !== 'net::ERR_ABORTED',
    ),
  ).toEqual([]);
  const directory = path.resolve(process.cwd(), '../../.cache/verification/service-health');
  await fs.mkdir(directory, { recursive: true });
  await fs.writeFile(
    path.join(directory, 'runtime-telemetry.json'),
    JSON.stringify(
      {
        events: payloads.map((payload) => payload.event),
        diagnostics,
        note: 'Synthetic browser errors and mocked ingestion; Chromium may report intercepted 204 keepalive responses as cancelled. Non-cancelled CDP failures are rejected. Real ingress is tested separately.',
      },
      null,
      2,
    ),
  );
});
