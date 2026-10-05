'use client';

import { useTelemetryError } from '@/lib/browser-telemetry';
import { RouteErrorScreen } from '@/components/route-error-screen';

/**
 * Error boundary for the chart terminal at /.
 * The boundary is scoped to this segment, so the fault does not take the rest of the app with
 * it and `reset()` re-renders only this subtree.
 */
export default function Error({ error, reset }: { error: Error; reset: () => void }) {
  useTelemetryError(error);
  return (
    <RouteErrorScreen
      body="The rest of the terminal is still running. Retrying re-renders this route only."
      label="Chart unavailable"
      onRetry={reset}
      title="Something went wrong loading this view."
    />
  );
}
