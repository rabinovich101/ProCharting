import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { requireAdminPageSession } from "../../../../../lib/admin-access";
import { getStudioConfig } from "../../../../../lib/admin-pg-meta";
import {
  buildStudioHref,
  formatCellValue,
  formatRowCount,
} from "../../../../../lib/admin-studio-format";
import { AdminPageHero, AdminShell, AdminTopbar } from "../../../admin-shell";
import { loadTableView, type StudioSearchParams } from "../../admin-studio-data";
import {
  StudioBadge,
  StudioEmpty,
  StudioErrorPanel,
  StudioMissingConfig,
  StudioPanel,
  StudioPill,
  StudioSubnav,
} from "../../studio-shell";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Admin Table | ProCharting",
  description: "Columns, relations, policies, and rows for one database table",
};

interface AdminTablePageProps {
  params: Promise<{ schema: string; table: string }>;
  searchParams?: Promise<StudioSearchParams>;
}

const formatDefault = (value: unknown): string =>
  value === null || value === undefined ? "—" : String(value);

export default async function AdminTablePage({ params, searchParams }: AdminTablePageProps) {
  const { schema, table } = await params;
  await requireAdminPageSession(`/admin/database/${schema}/${table}`);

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

  let view;

  try {
    view = await loadTableView(schema, table, resolvedSearchParams);
  } catch (error) {
    return (
      <AdminShell>
        <AdminTopbar active="database" />
        <StudioSubnav active="overview" schema={schema} />
        <StudioErrorPanel
          message={error instanceof Error ? error.message : "Unknown database error."}
          title={`Could not read ${schema}.${table}`}
        />
      </AdminShell>
    );
  }

  if (!view) {
    notFound();
  }

  const basePath = `/admin/database/${schema}/${table}`;
  const primaryKeyNames = new Set(view.table.primary_keys.map((key) => key.name));
  const foreignKeysByColumn = new Map(
    view.outgoingRelations.flatMap((relation) =>
      relation.sourceColumns.map((column, columnIndex) => [
        column,
        {
          relation,
          targetColumn: relation.targetColumns[columnIndex] ?? relation.targetColumns[0] ?? column,
        },
      ])
    ) as Array<[string, { relation: (typeof view.outgoingRelations)[number]; targetColumn: string }]>
  );
  const sortedColumns = [...view.table.columns].sort((a, b) => a.ordinal_position - b.ordinal_position);
  const rangeStart = view.rows.length === 0 ? 0 : (view.page - 1) * view.perPage + 1;
  const rangeEnd = rangeStart === 0 ? 0 : rangeStart + view.rows.length - 1;

  const sortHref = (column: string): string =>
    buildStudioHref(basePath, {
      dir: view.sortColumn === column && !view.sortDescending ? "desc" : "asc",
      perPage: view.perPage,
      sort: column,
    });

  return (
    <AdminShell>
      <AdminTopbar active="database" />

      <AdminPageHero
        description={view.table.comment ?? `Live rows and structure for ${schema}.${table}.`}
        eyebrow="Database studio"
        meta={[
          { label: "Rows", value: formatRowCount(view.count.value, view.count.isExact) },
          { label: "Size", value: view.table.size },
          { label: "RLS", value: view.table.rls_enabled ? "Enabled" : "Disabled" },
        ]}
        title={`${schema}.${table}`}
        titleVariant="identifier"
      />

      <StudioSubnav active="overview" schema={schema} />

      <div className="admin-studio-schemas">
        <Link className="admin-studio-schema" href={buildStudioHref("/admin/database", { schema })}>
          ← All {schema} tables
        </Link>
        <Link
          className="admin-studio-schema"
          href={buildStudioHref("/admin/database/relations", { schema })}
        >
          Relations diagram
        </Link>
      </div>

      <StudioPanel count={`${sortedColumns.length} columns`} title="Columns">
        <div className="admin-studio-well">
          <table className="admin-studio-table">
            <thead>
              <tr>
                <th scope="col">Column</th>
                <th scope="col">Type</th>
                <th scope="col">Nullable</th>
                <th scope="col">Default</th>
                <th scope="col">Keys</th>
              </tr>
            </thead>
            <tbody>
              {sortedColumns.map((column) => {
                const foreignKey = foreignKeysByColumn.get(column.name);

                return (
                  <tr key={column.id}>
                    <th className="mono" scope="row">
                      {column.name}
                    </th>
                    <td className="mono">{column.format}</td>
                    <td>{column.is_nullable ? "Yes" : "No"}</td>
                    <td className="mono">{formatDefault(column.default_value)}</td>
                    <td>
                      {primaryKeyNames.has(column.name) ? <StudioBadge kind="pk">PK</StudioBadge> : null}
                      {foreignKey ? (
                        <Link
                          href={buildStudioHref(
                            `/admin/database/${foreignKey.relation.targetSchema}/${foreignKey.relation.targetTable}`,
                            {}
                          )}
                        >
                          <StudioBadge kind="fk">
                            FK → {foreignKey.relation.targetTable}.{foreignKey.targetColumn}
                          </StudioBadge>
                        </Link>
                      ) : null}
                      {column.is_unique ? <StudioBadge kind="unique">Unique</StudioBadge> : null}
                      {column.is_identity ? <StudioBadge>Identity</StudioBadge> : null}
                      {column.is_generated ? <StudioBadge>Generated</StudioBadge> : null}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </StudioPanel>

      <StudioPanel
        count={`${formatRowCount(view.count.value, view.count.isExact)} rows`}
        title="Data"
      >
        {view.rows.length === 0 ? (
          <StudioEmpty>This table has no rows yet.</StudioEmpty>
        ) : (
          <>
            <div className="admin-studio-well">
              <table className="admin-studio-table">
                <thead>
                  <tr>
                    {view.columnNames.map((name) => {
                      const column = sortedColumns.find((entry) => entry.name === name);
                      const isSorted = view.sortColumn === name;

                      return (
                        <th
                          aria-sort={
                            isSorted ? (view.sortDescending ? "descending" : "ascending") : "none"
                          }
                          key={name}
                          scope="col"
                        >
                          <Link className="admin-studio-sort" href={sortHref(name)}>
                            {name}
                            {isSorted ? (view.sortDescending ? " ↓" : " ↑") : ""}
                          </Link>
                          <small>{column?.format ?? ""}</small>
                        </th>
                      );
                    })}
                  </tr>
                </thead>
                <tbody>
                  {view.rows.map((row, rowIndex) => (
                    <tr key={rowIndex}>
                      {view.columnNames.map((name) => {
                        const cell = formatCellValue(name, row[name]);

                        return (
                          <td
                            className={cell.isNull ? "mono admin-studio-null" : "mono"}
                            key={name}
                            title={cell.title ?? undefined}
                          >
                            {cell.text}
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="admin-studio-pager">
              {view.page > 1 ? (
                <Link
                  href={buildStudioHref(basePath, {
                    dir: view.sortDescending ? "desc" : null,
                    page: view.page - 1,
                    perPage: view.perPage,
                    sort: view.sortColumn,
                  })}
                >
                  Previous
                </Link>
              ) : (
                <span aria-disabled="true">Previous</span>
              )}
              {view.page < view.pageCount ? (
                <Link
                  href={buildStudioHref(basePath, {
                    dir: view.sortDescending ? "desc" : null,
                    page: view.page + 1,
                    perPage: view.perPage,
                    sort: view.sortColumn,
                  })}
                >
                  Next
                </Link>
              ) : (
                <span aria-disabled="true">Next</span>
              )}
              <span>
                Rows {rangeStart}–{rangeEnd} of {formatRowCount(view.count.value, view.count.isExact)} ·
                page {view.page} of {view.pageCount}
              </span>
            </div>
          </>
        )}
      </StudioPanel>

      <StudioPanel
        count={`${view.outgoingRelations.length} out · ${view.incomingRelations.length} in`}
        title="Relations"
      >
        {view.outgoingRelations.length === 0 && view.incomingRelations.length === 0 ? (
          <StudioEmpty>No foreign keys touch this table.</StudioEmpty>
        ) : (
          <div className="admin-studio-well">
            <table className="admin-studio-table">
              <thead>
                <tr>
                  <th scope="col">Direction</th>
                  <th scope="col">From</th>
                  <th scope="col">To</th>
                  <th scope="col">On delete</th>
                  <th scope="col">Constraint</th>
                </tr>
              </thead>
              <tbody>
                {view.outgoingRelations.map((relation) => (
                  <tr key={`out-${relation.constraintName}`}>
                    <td>
                      <StudioPill tone="info">References</StudioPill>
                    </td>
                    <td className="mono">
                      {relation.sourceTable}.{relation.sourceColumns.join(", ")}
                    </td>
                    <td className="mono">
                      <Link
                        href={buildStudioHref(
                          `/admin/database/${relation.targetSchema}/${relation.targetTable}`,
                          {}
                        )}
                      >
                        {relation.targetTable}.{relation.targetColumns.join(", ")}
                      </Link>
                    </td>
                    <td className="mono">{relation.deleteRule}</td>
                    <td className="mono">{relation.constraintName}</td>
                  </tr>
                ))}
                {view.incomingRelations.map((relation) => (
                  <tr key={`in-${relation.constraintName}`}>
                    <td>
                      <StudioPill>Referenced by</StudioPill>
                    </td>
                    <td className="mono">
                      <Link
                        href={buildStudioHref(
                          `/admin/database/${relation.sourceSchema}/${relation.sourceTable}`,
                          {}
                        )}
                      >
                        {relation.sourceTable}.{relation.sourceColumns.join(", ")}
                      </Link>
                    </td>
                    <td className="mono">
                      {relation.targetTable}.{relation.targetColumns.join(", ")}
                    </td>
                    <td className="mono">{relation.deleteRule}</td>
                    <td className="mono">{relation.constraintName}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </StudioPanel>

      <div className="admin-settings-grid">
        <StudioPanel count={`${view.policies.length}`} title="Row-level security policies">
          {view.policies.length === 0 ? (
            <StudioEmpty>
              {view.table.rls_enabled
                ? "RLS is enabled with no policies — every non-service role is denied."
                : "RLS is disabled on this table."}
            </StudioEmpty>
          ) : (
            <div className="admin-studio-well">
              <table className="admin-studio-table">
                <thead>
                  <tr>
                    <th scope="col">Policy</th>
                    <th scope="col">Command</th>
                    <th scope="col">Roles</th>
                    <th scope="col">Using</th>
                  </tr>
                </thead>
                <tbody>
                  {view.policies.map((policy) => (
                    <tr key={policy.id}>
                      <th className="mono" scope="row">
                        {policy.name}
                      </th>
                      <td>{policy.command}</td>
                      <td className="mono">{policy.roles.join(", ")}</td>
                      <td className="mono wrap">{policy.definition ?? policy.check ?? "—"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </StudioPanel>

        <StudioPanel count={`${view.indexes.length}`} title="Indexes">
          {view.indexes.length === 0 ? (
            <StudioEmpty>No indexes on this table.</StudioEmpty>
          ) : (
            <div className="admin-studio-well">
              <table className="admin-studio-table">
                <thead>
                  <tr>
                    <th scope="col">Definition</th>
                    <th scope="col">Method</th>
                    <th scope="col">Flags</th>
                  </tr>
                </thead>
                <tbody>
                  {view.indexes.map((index) => (
                    <tr key={index.id}>
                      <td className="mono wrap">{index.index_definition}</td>
                      <td className="mono">{index.access_method}</td>
                      <td>
                        {index.is_primary ? <StudioBadge kind="pk">Primary</StudioBadge> : null}
                        {index.is_unique ? <StudioBadge kind="unique">Unique</StudioBadge> : null}
                        {index.is_valid ? null : <StudioBadge>Invalid</StudioBadge>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </StudioPanel>
      </div>

      {view.triggers.length > 0 ? (
        <StudioPanel count={`${view.triggers.length}`} title="Triggers">
          <div className="admin-studio-well">
            <table className="admin-studio-table">
              <thead>
                <tr>
                  <th scope="col">Trigger</th>
                  <th scope="col">Timing</th>
                  <th scope="col">Events</th>
                  <th scope="col">Function</th>
                </tr>
              </thead>
              <tbody>
                {view.triggers.map((trigger) => (
                  <tr key={trigger.id}>
                    <th className="mono" scope="row">
                      {trigger.name}
                    </th>
                    <td>
                      {trigger.activation} {trigger.orientation}
                    </td>
                    <td className="mono">{trigger.events.join(", ")}</td>
                    <td className="mono">
                      {trigger.function_schema}.{trigger.function_name}()
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </StudioPanel>
      ) : null}
    </AdminShell>
  );
}
