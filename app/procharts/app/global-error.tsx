'use client';

import { useTelemetryError } from '@/lib/browser-telemetry';
import { RouteErrorScreen } from '@/components/route-error-screen';

import './globals.css';

/**
 * The last boundary: a throw in the root layout itself, which the per-segment `error.tsx`
 * files sit inside and therefore cannot catch. Next replaces the whole document here, so this
 * file must render its own `<html>` and `<body>` and import the stylesheet itself -- the root
 * layout that normally does both is exactly what failed.
 *
 * No `reset()` action is offered. A root-layout fault usually reproduces on re-render, and a
 * retry button that visibly does nothing is worse than a link to a surface known to work.
 */
export default function GlobalError({ error }: { error: Error; reset: () => void }) {
  useTelemetryError(error);
  return (
    <html lang="en">
      <body>
        <RouteErrorScreen
          body="Reload the page, or head back to the chart. If this keeps happening the deployment is likely mid-release."
          label="Application error"
          title="ProCharting failed to start."
        />
      </body>
    </html>
  );
}
