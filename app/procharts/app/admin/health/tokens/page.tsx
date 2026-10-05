import type { Metadata } from 'next';

import { HealthTokenDashboard } from '@/features/health/components/health-token-dashboard';
import { requireAdminPageSession } from '@/lib/admin-access';

import { AdminShell, AdminTopbar } from '../../admin-shell';

export const dynamic = 'force-dynamic';

export const metadata: Metadata = {
  title: 'Health API Tokens | ProCharting Admin',
  description: 'Manage read-only access to service health and project logs.',
};

export default async function AdminHealthTokensPage() {
  await requireAdminPageSession('/admin/health/tokens');

  return (
    <AdminShell>
      <AdminTopbar active="health" />
      <HealthTokenDashboard />
    </AdminShell>
  );
}
