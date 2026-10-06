import type { Page } from '@playwright/test';

export type TelemetryRequest = {
  source?: string;
  event?: string;
  category?: string;
  route?: string;
  authorization?: string;
};

/**
 * Answer the website's telemetry endpoint locally and record what the app sent.
 *
 * A signed-in app posts a heartbeat to `${websiteOrigin}/api/telemetry` on mount, and the
 * mocked auth config points that origin at production. Production rejects a localhost
 * CORS preflight, so an unrouted heartbeat logs a console error about 200ms later --
 * before or after a spec's error check depending on runner speed. Every spec that signs
 * in installs this.
 */
export async function routeTelemetry(page: Page): Promise<TelemetryRequest[]> {
  const telemetry: TelemetryRequest[] = [];
  await page.route('**/api/telemetry', async (route) => {
    const request = route.request();
    if (request.method() === 'POST')
      telemetry.push({ ...request.postDataJSON(), authorization: request.headers().authorization });
    await route.fulfill({ status: 204, body: '' });
  });
  return telemetry;
}
