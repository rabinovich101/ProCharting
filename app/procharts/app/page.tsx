import { ChartWorkspace } from '@/features/chart/components/chart-workspace';

// The root layout publishes this deployment's public Supabase config by reading
// process.env when this route renders. Prerendering would freeze the build-time
// value into the HTML, so this route renders per request. Its server shell is a
// few hundred bytes with no data fetching, and the page is account-personalized
// anyway; /docs keeps its static generation because it needs no auth.
export const dynamic = 'force-dynamic';

export default function ChartPage() {
  return <ChartWorkspace />;
}
