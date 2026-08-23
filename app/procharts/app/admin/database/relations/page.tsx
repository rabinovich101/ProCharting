import type { Metadata } from "next";
import Link from "next/link";
import { requireAdminPageSession } from "../../../../lib/admin-access";
import { getStudioConfig } from "../../../../lib/admin-pg-meta";
import { ERD_GEOMETRY } from "../../../../lib/admin-studio-erd";
import { buildStudioHref } from "../../../../lib/admin-studio-format";
import { AdminPageHero, AdminShell, AdminTopbar } from "../../admin-shell";
import {
  getSearchParam,
  loadRelationsView,
  loadSchemaOverview,
  type StudioSearchParams,
} from "../admin-studio-data";
import {
  SchemaPills,
  StudioEmpty,
  StudioErrorPanel,
  StudioMissingConfig,
  StudioPanel,
  StudioSubnav,
} from "../studio-shell";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Admin Relations | ProCharting",
  description: "Foreign-key diagram for the ProCharting Supabase database",
};

interface AdminRelationsPageProps {
  searchParams?: Promise<StudioSearchParams>;
}

export default async function AdminRelationsPage({ searchParams }: AdminRelationsPageProps) {
  await requireAdminPageSession("/admin/database/relations");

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

  let view;
  let schemas;

  try {
    [view, { schemas }] = await Promise.all([
      loadRelationsView(requestedSchema),
      loadSchemaOverview(requestedSchema),
    ]);
  } catch (error) {
    return (
      <AdminShell>
        <AdminTopbar active="database" />
        <StudioSubnav active="relations" />
        <StudioErrorPanel
          message={error instanceof Error ? error.message : "Unknown database error."}
          title="Could not read the relation graph"
        />
      </AdminShell>
    );
  }

  const { layout, relations, schema, tableCount } = view;

  return (
    <AdminShell>
      <AdminTopbar active="database" />

      <AdminPageHero
        description="Every foreign key in the schema, drawn from live constraint metadata. Table boxes list the first columns; keys are highlighted."
        eyebrow="Database studio"
        meta={[
          { label: "Schema", value: schema },
          { label: "Tables", value: String(tableCount) },
          { label: "Foreign keys", value: String(relations.length) },
        ]}
        title="Relations"
      />

      <StudioSubnav active="relations" schema={schema} />
      <SchemaPills activeSchema={schema} basePath="/admin/database/relations" schemas={schemas} />

      <StudioPanel count={`${layout.nodes.length} tables`} title="Entity relationship diagram">
        {layout.nodes.length === 0 ? (
          <StudioEmpty>This schema has no tables to diagram.</StudioEmpty>
        ) : (
          <div className="admin-studio-erd">
            <svg
              aria-label={`Foreign-key diagram for the ${schema} schema`}
              height={layout.height}
              role="img"
              viewBox={`0 0 ${layout.width} ${layout.height}`}
              width={layout.width}
            >
              {layout.edges.map((edge) => (
                <g key={edge.id}>
                  <path className="admin-erd-edge" d={edge.path} />
                  <circle className="admin-erd-dot" cx={edge.sourceX} cy={edge.sourceY} r={3} />
                  <circle className="admin-erd-dot" cx={edge.targetX} cy={edge.targetY} r={3} />
                </g>
              ))}

              {layout.nodes.map((node) => (
                <g key={node.id}>
                  <rect
                    className="admin-erd-box"
                    height={node.height}
                    rx={8}
                    width={node.width}
                    x={node.x}
                    y={node.y}
                  />
                  <path
                    className="admin-erd-box admin-erd-box-head"
                    d={`M${node.x} ${node.y + 8}a8 8 0 0 1 8-8h${node.width - 16}a8 8 0 0 1 8 8v${
                      ERD_GEOMETRY.headerHeight - 8
                    }H${node.x}z`}
                  />
                  <text className="admin-erd-title" x={node.x + 12} y={node.y + 18}>
                    {node.label}
                  </text>
                  {node.columns.map((column, columnIndex) => (
                    <text
                      className={
                        column.isPrimaryKey || column.isForeignKey
                          ? "admin-erd-col admin-erd-col-key"
                          : "admin-erd-col"
                      }
                      key={column.name}
                      x={node.x + 12}
                      y={node.y + ERD_GEOMETRY.headerHeight + 12 + columnIndex * ERD_GEOMETRY.rowHeight}
                    >
                      {column.name} · {column.type}
                      {column.isPrimaryKey ? " (PK)" : column.isForeignKey ? " (FK)" : ""}
                    </text>
                  ))}
                  {node.hiddenColumnCount > 0 ? (
                    <text
                      className="admin-erd-label"
                      x={node.x + 12}
                      y={
                        node.y +
                        ERD_GEOMETRY.headerHeight +
                        12 +
                        node.columns.length * ERD_GEOMETRY.rowHeight
                      }
                    >
                      +{node.hiddenColumnCount} more columns
                    </text>
                  ) : null}
                </g>
              ))}

              {layout.edges.map((edge) => (
                <text
                  className="admin-erd-label"
                  key={`label-${edge.id}`}
                  textAnchor={edge.labelAnchor}
                  x={edge.labelX}
                  y={edge.labelY}
                >
                  {edge.label}
                </text>
              ))}
            </svg>
          </div>
        )}
      </StudioPanel>

      <StudioPanel count={`${relations.length} constraints`} title="Foreign keys">
        {relations.length === 0 ? (
          <StudioEmpty>This schema has no foreign keys.</StudioEmpty>
        ) : (
          <div className="admin-studio-well">
            <table className="admin-studio-table">
              <thead>
                <tr>
                  <th scope="col">Constraint</th>
                  <th scope="col">Source</th>
                  <th scope="col">Target</th>
                  <th scope="col">On update</th>
                  <th scope="col">On delete</th>
                </tr>
              </thead>
              <tbody>
                {relations.map((relation) => (
                  <tr key={relation.constraintName}>
                    <th className="mono" scope="row">
                      {relation.constraintName}
                    </th>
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
                      <Link
                        href={buildStudioHref(
                          `/admin/database/${relation.targetSchema}/${relation.targetTable}`,
                          {}
                        )}
                      >
                        {relation.targetTable}.{relation.targetColumns.join(", ")}
                      </Link>
                    </td>
                    <td className="mono">{relation.updateRule}</td>
                    <td className="mono">{relation.deleteRule}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </StudioPanel>
    </AdminShell>
  );
}
