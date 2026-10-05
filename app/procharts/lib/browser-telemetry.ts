'use client';

import { useEffect } from 'react';

import { createTelemetryBudget, errorCategory, telemetryRoute } from './telemetry-event';

const admit = createTelemetryBudget();
let delivery: Promise<void> = Promise.resolve();

export function reportWebTelemetry(
  event: 'heartbeat' | 'runtime_error' | 'unhandled_rejection' | 'render_failed',
  error?: unknown,
): void {
  if (typeof window === 'undefined' || !admit()) return;
  const body = JSON.stringify({
    source: 'web-client',
    event,
    category: errorCategory(error),
    route: telemetryRoute(location.pathname),
  });
  // A burst must not consume the browser's concurrent keepalive request quota.
  delivery = delivery
    .then(async () => {
      const response = await fetch('/api/telemetry', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        credentials: 'same-origin',
        keepalive: true,
        signal: AbortSignal.timeout(2_000),
        body,
      });
      await response.body?.cancel();
    })
    .catch(() => undefined);
}

/** React/Next boundaries consume render errors before window.error can observe them. */
export function useTelemetryError(error: unknown): void {
  useEffect(() => {
    reportWebTelemetry('render_failed', error);
  }, [error]);
}
