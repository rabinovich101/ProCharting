import type { Metadata } from 'next';

import { HealthDashboard } from '@/features/health/components/health-dashboard';
import { requireAdminPageSession } from '@/lib/admin-access';

import { AdminShell, AdminTopbar } from '../../admin-shell';

export const dynamic = 'force-dynamic';

export const metadata: Metadata = {
  title: 'Service Health | ProCharting Admin',
  description: 'Protected health checks and logs for a project service.',
};

export default async function AdminServiceHealthPage({
  params,
}: {
  params: Promise<{ service: string }>;
}) {
  const { service } = await params;
  await requireAdminPageSession(`/admin/health/${encodeURIComponent(service)}`);

  return (
    <AdminShell>
      <AdminTopbar active="health" />
      <HealthDashboard key={service} selectedService={service} />
    </AdminShell>
  );
}
