import { RouteErrorScreen } from '@/components/route-error-screen';

export const metadata = { title: 'Page not found | ProCharting' };

/**
 * 404. Uses the dashed `empty-state` card rather than `route-error`'s negative one --
 * design/DESIGN.md § States: "A 404 is not an error. The page is absent; nothing broke, and
 * dressing it in negative ink overstates what happened." No retry button for the same reason:
 * re-requesting a URL that does not exist is not a recovery.
 */
export default function NotFound() {
  return (
    <RouteErrorScreen
      body="Check the address, or head back to the chart."
      title="This page does not exist."
      tone="empty"
    />
  );
}
