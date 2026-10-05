'use client';

import { useTelemetryError } from '@/lib/browser-telemetry';
import { RouteErrorScreen } from '@/components/route-error-screen';

/**
 * Error boundary for the auth routes.
 * The boundary is scoped to this segment, so the fault does not take the rest of the app with
 * it and `reset()` re-renders only this subtree.
 */
export default function Error({ error, reset }: { error: Error; reset: () => void }) {
  useTelemetryError(error);
  return (
    <RouteErrorScreen
      body="No account change was made. Retrying re-renders this view only."
      label="Sign-in unavailable"
      onRetry={reset}
      title="Something went wrong loading this view."
    />
  );
}
