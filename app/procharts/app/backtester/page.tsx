import type { Metadata } from 'next';
import { BacktesterClient } from '@/features/backtester/components/BacktesterClient';

// The root layout publishes this deployment's public Supabase config by reading
// process.env when this route renders. Prerendering would freeze the build-time
// value into the HTML, so this route renders per request. Its server shell is a
// few hundred bytes with no data fetching, and the page is account-personalized
// anyway; /docs keeps its static generation because it needs no auth.
export const dynamic = 'force-dynamic';

export const metadata: Metadata = {
  title: 'Advanced Backtesting | ProCharting',
  description:
    'Run ProScript strategies across selected stocks or the US-listed universe, plus sandboxed Python beta strategies on selected symbols.',
};

export default function BacktesterPage() {
  return <BacktesterClient />;
}
