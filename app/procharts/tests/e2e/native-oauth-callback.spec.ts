import { expect, test } from '@playwright/test';
import { createServer } from 'node:http';

const state = 'ab'.repeat(32);
const outcomes = [
  { name: 'authorization code', query: 'code=14adfce1-e292-4dba-b818-ab87476c3cd0' },
  {
    name: 'provider denial',
    query: 'error=access_denied&error_description=Private+provider+detail',
  },
];

for (const outcome of outcomes) {
  test(`native ${outcome.name} clears the browser's inherited provider fragment`, async ({
    page,
    baseURL,
  }) => {
    const origin = new URL(baseURL!).origin;
    const destination = createServer((_request, response) => {
      response.writeHead(200, { 'Content-Type': 'text/html', Connection: 'close' });
      response.end('<p>Returned to app</p>');
    });
    await new Promise<void>((resolve) => destination.listen(0, '127.0.0.1', resolve));
    const address = destination.address();
    if (!address || typeof address === 'string') throw new Error('Test destination did not start');
    const destinationUrl = `http://127.0.0.1:${address.port}/callback`;
    try {
      const errors: string[] = [];
      const devtools = await page.context().newCDPSession(page);
      devtools.on('Runtime.exceptionThrown', ({ exceptionDetails }) =>
        errors.push(exceptionDetails.text),
      );
      await devtools.send('Runtime.enable');
      await page.route(`${origin}/auth/mobile-callback?**`, async (route) => {
        const response = await route.fetch({ maxRedirects: 0 });
        expect(response.status()).toBe(302);
        const location = response.headers().location;
        expect(location).toMatch(/^procharting:\/\/auth\/callback\?/);
        // Exercise real browser redirect semantics using the route's exact query/fragment,
        // with only the app destination replaced so this test needs no OS scheme handler.
        await route.fulfill({
          response,
          headers: {
            ...response.headers(),
            location: location.replace('procharting://auth/callback', destinationUrl),
          },
        });
      });
      await page.goto(
        `/auth/mobile-callback?state=${state}&${outcome.query}#error=access_denied&error_description=Private-fragment-detail`,
      );
      await expect(page.getByText('Returned to app')).toBeVisible();
      const callback = new URL(page.url());
      expect(callback.hash).toBe('');
      expect(callback.searchParams.get('state')).toBe(state);
      expect(callback.searchParams.has('error_description')).toBe(false);
      expect(callback.href).not.toContain('Private');
      expect(errors).toEqual([]);
      await devtools.detach();
    } finally {
      destination.closeAllConnections();
      await new Promise<void>((resolve, reject) =>
        destination.close((error) => (error ? reject(error) : resolve())),
      );
    }
  });
}
