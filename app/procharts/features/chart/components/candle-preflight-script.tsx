import { buildCandlePreflightScript } from '@/features/chart/lib/candle-preflight';

/**
 * Replays the last chart request before the bundle hydrates.
 *
 * Rendered as the first child of `<body>` so the parser runs it ahead of the
 * React bundle: the candle request then overlaps the download and hydration it
 * would otherwise wait behind. See `features/chart/lib/candle-preflight.ts` for
 * the handoff contract.
 */
export function CandlePreflightScript() {
  return (
    <script
      // The injected string is a compile-time constant assembled from module
      // constants -- no request, user, or storage value is interpolated into it.
      // The one runtime input, the replayed URL, is read from localStorage
      // *inside* the script and rejected there unless it is a same-origin
      // absolute path, so nothing untrusted ever reaches this markup. Same
      // contract as SupabasePublicConfigScript.
      dangerouslySetInnerHTML={{ __html: buildCandlePreflightScript() }}
    />
  );
}
