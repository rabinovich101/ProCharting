import type { Metadata } from 'next';

import { HealthDashboard } from '@/features/health/components/health-dashboard';
import { requireAdminPageSession } from '@/lib/admin-access';

import { AdminShell, AdminTopbar } from '../admin-shell';

export const dynamic = 'force-dynamic';

export const metadata: Metadata = {
  title: 'Service Health | ProCharting Admin',
  description: 'Protected service health checks and project logs.',
};

export default async function AdminHealthPage() {
  await requireAdminPageSession('/admin/health');

  return (
    <AdminShell>
      <AdminTopbar active="health" />
      <HealthDashboard />
    </AdminShell>
  );
}
