import type { Metadata } from "next";
import Link from "next/link";
import { requireAdminPageSession } from "../../../lib/admin-access";
import { getStudioConfig } from "../../../lib/admin-pg-meta";
import { buildStudioHref, formatBytes, formatRowCount } from "../../../lib/admin-studio-format";
import { AdminPageHero, AdminShell, AdminTopbar } from "../admin-shell";
import {
  getSearchParam,
  loadSchemaOverview,
  type StudioSearchParams,
} from "./admin-studio-data";
import {
  SchemaPills,
  StudioEmpty,
  StudioErrorPanel,
  StudioMissingConfig,
  StudioPanel,
  StudioPill,
  StudioSubnav,
} from "./studio-shell";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Admin Database | ProCharting",
  description: "Table, relation, and feature explorer for the ProCharting Supabase database",
};

interface AdminDatabasePageProps {
  searchParams?: Promise<StudioSearchParams>;
}

export default async function AdminDatabasePage({ searchParams }: AdminDatabasePageProps) {
  await requireAdminPageSession("/admin/database");

  const resolvedSearchParams = (await searchParams) ?? {};
  const requestedSchema = getSearchParam(resolvedSearchParams, "schema");
  const config = getStudioConfig();

  if (config.missingKeys.length > 0) {
    return (
      <AdminShell>
        <AdminTopbar active="database" />
        <StudioMissingConfig missingKeys={config.missingKeys} />
      </AdminShell>
    );
  }

  let overview;

  try {
    overview = await loadSchemaOverview(requestedSchema);
  } catch (error) {
    return (
      <AdminShell>
        <AdminTopbar active="database" />
        <StudioSubnav active="overview" />
        <StudioErrorPanel
          message={error instanceof Error ? error.message : "Unknown database error."}
          title="Could not read the database"
        />
      </AdminShell>
    );
  }

  const {
    database,
    foreignKeyCountByTable,
    relationCount,
    rlsDisabledCount,
    rowCounts,
    schema,
    schemas,
    tables,
    totalBytes,
  } = overview;

  return (
    <AdminShell>
      <AdminTopbar active="database" />

      <AdminPageHero
        description="Every table in the running Supabase database with its size, row estimate, row-level security state, and relations — read directly from postgres-meta."
        eyebrow="Database studio"
        meta={[
          { label: "Database", value: database.databaseName },
          { label: "Postgres", value: database.serverVersion },
          { label: "Size on disk", value: database.databaseSize },
        ]}
        title="Tables"
      />

      <StudioSubnav active="overview" schema={schema} />
      <SchemaPills activeSchema={schema} basePath="/admin/database" schemas={schemas} />

      <div className="admin-stat-grid">
        <article className="admin-stat-card">
          <span>Tables in {schema}</span>
          <strong>{tables.length}</strong>
        </article>
        <article className="admin-stat-card">
          <span>Schema size</span>
          <strong>{formatBytes(totalBytes)}</strong>
        </article>
        <article className="admin-stat-card">
          <span>Foreign keys</span>
          <strong>{relationCount}</strong>
        </article>
        <article className="admin-stat-card">
          <span>Tables without RLS</span>
          <strong>{rlsDisabledCount}</strong>
        </article>
      </div>

      <StudioPanel count={`${tables.length} tables`} title={`${schema} schema`}>
        {tables.length === 0 ? (
          <StudioEmpty>This schema has no tables.</StudioEmpty>
        ) : (
          <ul className="admin-studio-cards">
            {tables.map((table) => (
              <li key={table.id}>
                <Link
                  className="admin-studio-card"
                  href={buildStudioHref(`/admin/database/${schema}/${table.name}`, {})}
                >
                  <span className="admin-studio-card-head">
                    <strong>{table.name}</strong>
                    {table.rls_enabled ? (
                      <StudioPill tone="good">RLS on</StudioPill>
                    ) : (
                      <StudioPill tone="warn">RLS off</StudioPill>
                    )}
                  </span>
                  <dl>
                    <div>
                      <dt>Rows</dt>
                      <dd>
                        {formatRowCount(
                          rowCounts.get(table.name)?.value ?? table.live_rows_estimate,
                          rowCounts.get(table.name)?.isExact ?? false
                        )}
                      </dd>
                    </div>
                    <div>
                      <dt>Size</dt>
                      <dd>{table.size}</dd>
                    </div>
                    <div>
                      <dt>Cols</dt>
                      <dd>{table.columns.length}</dd>
                    </div>
                  </dl>
                  {(foreignKeyCountByTable.get(table.name) ?? 0) > 0 ? (
                    <StudioPill tone="info">
                      {foreignKeyCountByTable.get(table.name)} relation
                      {foreignKeyCountByTable.get(table.name) === 1 ? "" : "s"}
                    </StudioPill>
                  ) : (
                    <StudioPill>No relations</StudioPill>
                  )}
                </Link>
              </li>
            ))}
          </ul>
        )}
      </StudioPanel>
    </AdminShell>
  );
}
