import { WorkbenchShellSkeleton } from '@/components/app-shell-skeleton';

/**
 * Route-level fallback for /backtester while the client bundle streams in.
 *
 * Reuses the workbench shell already drawn in
 * `design/gallery/components/loading-states.html` and specified in
 * `design/DESIGN.md` § States ("The app shell") -- this route introduces no new UI, it
 * mounts the promoted component into Next's loading slot.
 *
 * Deliberately NOT added to `/`: a `loading.tsx` on the chart route changes hydration
 * timing enough to break roughly eleven chart specs. The terminal keeps doing this inside
 * `AuthGate`, where it can gate on `getSession()` rather than on route streaming.
 */
export default function Loading() {
  return <WorkbenchShellSkeleton />;
}
