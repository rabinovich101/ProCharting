import { errorCategory } from '../../procharts/lib/telemetry-event.ts';

export type MobileTelemetryEvent =
  | 'heartbeat'
  | 'runtime_error'
  | 'render_failed'
  | 'unhandled_rejection';

/** React Native's AbortSignal lacks timeout(); use its supported controller and always clear the timer. */
export async function sendMobileTelemetry(
  websiteOrigin: string,
  accessToken: string,
  event: MobileTelemetryEvent,
  error?: unknown,
  dependencies: {
    fetch?: typeof fetch;
    AbortController?: typeof AbortController;
    timeoutMs?: number;
  } = {},
): Promise<void> {
  const Controller = dependencies.AbortController ?? AbortController;
  const controller = new Controller();
  const timeout = setTimeout(() => controller.abort(), dependencies.timeoutMs ?? 2_000);
  try {
    await (dependencies.fetch ?? fetch)(`${websiteOrigin}/api/telemetry`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${accessToken}` },
      body: JSON.stringify({
        source: 'mobile',
        event,
        category: errorCategory(error),
        route: '/[page]',
      }),
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timeout);
  }
}
