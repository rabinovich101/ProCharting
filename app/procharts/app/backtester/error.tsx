'use client';

import { useTelemetryError } from '@/lib/browser-telemetry';
import { RouteErrorScreen } from '@/components/route-error-screen';

/**
 * Error boundary for /backtester.
 * The boundary is scoped to this segment, so the fault does not take the rest of the app with
 * it and `reset()` re-renders only this subtree.
 */
export default function Error({ error, reset }: { error: Error; reset: () => void }) {
  useTelemetryError(error);
  return (
    <RouteErrorScreen
      body="Any run already queued keeps going. Retrying re-renders this view only."
      label="Backtester unavailable"
      onRetry={reset}
      title="Something went wrong loading this view."
    />
  );
}
