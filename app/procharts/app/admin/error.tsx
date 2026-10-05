'use client';

import { useTelemetryError } from '@/lib/browser-telemetry';
import { RouteErrorScreen } from '@/components/route-error-screen';

/**
 * Error boundary for the admin panel.
 * The boundary is scoped to this segment, so the fault does not take the rest of the app with
 * it and `reset()` re-renders only this subtree.
 */
export default function Error({ error, reset }: { error: Error; reset: () => void }) {
  useTelemetryError(error);
  return (
    <RouteErrorScreen
      body="Your session is unaffected. Retrying re-renders this view only."
      label="Admin unavailable"
      onRetry={reset}
      title="Something went wrong loading this view."
    />
  );
}
