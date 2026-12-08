import type { Metadata, Viewport } from 'next';

import { ChartAlertUnsubscribePage } from '@/features/chart/components/chart-alert-unsubscribe-page';

export const dynamic = 'force-dynamic';

export const metadata: Metadata = {
  title: 'Stop alert emails | TradingVoo',
  description: 'Stop the emails for one TradingVoo chart alert.',
  robots: { index: false, follow: false },
};

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  maximumScale: 5,
  userScalable: true,
};

export default async function UnsubscribePage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  const read = (key: string) => (typeof params[key] === 'string' ? params[key] : null);
  return <ChartAlertUnsubscribePage alertId={read('alert')} token={read('token')} />;
}
