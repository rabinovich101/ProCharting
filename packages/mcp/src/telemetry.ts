import {
  createTelemetryBudget,
  errorCategory,
  type TelemetryEventName,
} from '../../../app/procharts/lib/telemetry-event.ts';

const admit = createTelemetryBudget();

/** Opt-in destination uses the app's dedicated ingest token, never the user's tool credentials. */
export async function reportMcpTelemetry(
  event: TelemetryEventName,
  error?: unknown,
): Promise<void> {
  const endpoint = process.env.PROCHARTS_TELEMETRY_URL?.trim();
  const token = process.env.PROCHARTS_TELEMETRY_TOKEN?.trim();
  if (!endpoint || !token || !admit()) return;
  try {
    const url = new URL(endpoint);
    if (
      url.protocol !== 'https:' &&
      !(url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))
    )
      return;
    if (url.username || url.password || url.search || url.hash) return;
    const response = await fetch(url, {
      method: 'POST',
      redirect: 'error',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
      body: JSON.stringify({ source: 'mcp-client', event, category: errorCategory(error) }),
      signal: AbortSignal.timeout(2_000),
    });
    await response.body?.cancel();
  } catch {
    /* stdout belongs exclusively to the JSON-RPC transport. */
  }
}

export function startMcpTelemetry(): () => void {
  void reportMcpTelemetry('heartbeat');
  const interval = setInterval(() => {
    void reportMcpTelemetry('heartbeat');
  }, 300_000);
  interval.unref();
  const monitor = (error: Error): void => {
    void reportMcpTelemetry('runtime_error', error);
  };
  process.on('uncaughtExceptionMonitor', monitor);
  return () => {
    clearInterval(interval);
    process.off('uncaughtExceptionMonitor', monitor);
  };
}
