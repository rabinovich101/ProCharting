import { getObservabilityToken } from '../features/health/server/health-snapshot.ts';
import type { ClientTelemetryEvent } from './telemetry-event.ts';

/** Only the app server knows the collector credential; clients send a closed event schema. */
export async function forwardTelemetryEvent(
  event: ClientTelemetryEvent,
  requestId: string,
): Promise<boolean> {
  const base = process.env.OBSERVABILITY_URL?.trim();
  const token = getObservabilityToken(process.env);
  if (!base || !token) return false;
  try {
    const response = await fetch(`${base.replace(/\/$/u, '')}/events`, {
      method: 'POST',
      redirect: 'error',
      headers: { 'content-type': 'application/json', 'x-procharts-observability-token': token },
      signal: AbortSignal.timeout(2_000),
      cache: 'no-store',
      body: JSON.stringify({
        events: [
          {
            service: event.source,
            timestamp: new Date().toISOString(),
            level:
              event.event === 'heartbeat' || event.outcome === 'success'
                ? 'info'
                : event.outcome === 'cancelled' || event.outcome === 'skipped'
                  ? 'warn'
                  : 'error',
            event: event.event,
            message: event.event.replaceAll('_', ' '),
            heartbeat: event.event === 'heartbeat',
            context: {
              category: event.category,
              route: event.route,
              outcome: event.outcome,
              workflow: event.workflow,
              runId: event.runId,
              revision: event.revision,
              requestId,
            },
          },
        ],
      }),
    });
    await response.body?.cancel();
    return response.ok;
  } catch {
    return false;
  }
}
