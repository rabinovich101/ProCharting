import type { Metadata } from "next";
import { requireAdminPageSession } from "../../../../lib/admin-access";
import { getStudioConfig } from "../../../../lib/admin-pg-meta";
import { AdminPageHero, AdminShell, AdminTopbar } from "../../admin-shell";
import { getSearchParam, resolveSchema, type StudioSearchParams } from "../admin-studio-data";
import { StudioMissingConfig, StudioPanel, StudioSubnav } from "../studio-shell";
import { SqlConsole } from "./sql-console";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Admin SQL | ProCharting",
  description: "Read-only SQL console for the ProCharting Supabase database",
};

interface AdminSqlPageProps {
  searchParams?: Promise<StudioSearchParams>;
}

export default async function AdminSqlPage({ searchParams }: AdminSqlPageProps) {
  await requireAdminPageSession("/admin/database/sql");

  const resolvedSearchParams = (await searchParams) ?? {};
  const config = getStudioConfig();

  if (config.missingKeys.length > 0) {
    return (
      <AdminShell>
        <AdminTopbar active="database" />
        <StudioMissingConfig missingKeys={config.missingKeys} />
      </AdminShell>
    );
  }

  let schema = getSearchParam(resolvedSearchParams, "schema") ?? "public";

  try {
    schema = await resolveSchema(schema);
  } catch {
    // The console still works when schema introspection is unavailable.
  }

  return (
    <AdminShell>
      <AdminTopbar active="database" />

      <AdminPageHero
        description="Run read statements against the live database. Writes, DDL, session changes, and multi-statement scripts are rejected before they reach Postgres."
        eyebrow="Database studio"
        meta={[
          { label: "Mode", value: "Read only" },
          { label: "Row cap", value: "500" },
          { label: "Schema", value: schema },
        ]}
        title="SQL console"
      />

      <StudioSubnav active="sql" schema={schema} />

      <StudioPanel title="Console">
        <SqlConsole initialStatement="" />
      </StudioPanel>
    </AdminShell>
  );
}
