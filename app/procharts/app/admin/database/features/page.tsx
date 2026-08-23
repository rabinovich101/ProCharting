import type { Metadata } from "next";
import { requireAdminPageSession } from "../../../../lib/admin-access";
import { getStudioConfig } from "../../../../lib/admin-pg-meta";
import { AdminPageHero, AdminShell, AdminTopbar } from "../../admin-shell";
import {
  getSearchParam,
  loadFeatureInventory,
  loadSchemaOverview,
  type StudioSearchParams,
} from "../admin-studio-data";
import {
  SchemaPills,
  StudioBadge,
  StudioEmpty,
  StudioErrorPanel,
  StudioMissingConfig,
  StudioPanel,
  StudioPill,
  StudioSubnav,
} from "../studio-shell";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Admin Database Features | ProCharting",
  description: "Extensions, functions, policies, publications, roles, and types behind the database",
};

interface AdminFeaturesPageProps {
  searchParams?: Promise<StudioSearchParams>;
}

export default async function AdminFeaturesPage({ searchParams }: AdminFeaturesPageProps) {
  await requireAdminPageSession("/admin/database/features");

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

  let inventory;
  let schemas;

  try {
    [inventory, { schemas }] = await Promise.all([
      loadFeatureInventory(requestedSchema),
      loadSchemaOverview(requestedSchema),
    ]);
  } catch (error) {
    return (
      <AdminShell>
        <AdminTopbar active="database" />
        <StudioSubnav active="features" />
        <StudioErrorPanel
          message={error instanceof Error ? error.message : "Unknown database error."}
          title="Could not read the feature inventory"
        />
      </AdminShell>
    );
  }

  const installedExtensions = inventory.extensions.filter((extension) => extension.installed_version);
  const availableExtensions = inventory.extensions.filter((extension) => !extension.installed_version);
  const loginRoles = inventory.roles.filter((role) => role.can_login);

  return (
    <AdminShell>
      <AdminTopbar active="database" />

      <AdminPageHero
        description="What ships with this database beyond its tables: installed extensions, functions, triggers, security policies, realtime publications, roles, and custom types."
        eyebrow="Database studio"
        meta={[
          { label: "Schema", value: inventory.schema },
          { label: "Extensions", value: `${installedExtensions.length} installed` },
          { label: "Roles", value: String(inventory.roles.length) },
        ]}
        title="Features"
      />

      <StudioSubnav active="features" schema={inventory.schema} />
      <SchemaPills
        activeSchema={inventory.schema}
        basePath="/admin/database/features"
        schemas={schemas}
      />

      <div className="admin-stat-grid">
        <article className="admin-stat-card">
          <span>Installed extensions</span>
          <strong>{installedExtensions.length}</strong>
        </article>
        <article className="admin-stat-card">
          <span>Functions in {inventory.schema}</span>
          <strong>{inventory.functions.length}</strong>
        </article>
        <article className="admin-stat-card">
          <span>RLS policies</span>
          <strong>{inventory.policies.length}</strong>
        </article>
        <article className="admin-stat-card">
          <span>Indexes</span>
          <strong>{inventory.indexCount}</strong>
        </article>
      </div>

      <StudioPanel count={`${installedExtensions.length} of ${inventory.extensions.length}`} title="Extensions">
        <div className="admin-studio-well">
          <table className="admin-studio-table">
            <thead>
              <tr>
                <th scope="col">Extension</th>
                <th scope="col">Version</th>
                <th scope="col">Schema</th>
                <th scope="col">What it does</th>
              </tr>
            </thead>
            <tbody>
              {installedExtensions.map((extension) => (
                <tr key={extension.name}>
                  <th className="mono" scope="row">
                    {extension.name}
                  </th>
                  <td className="mono">
                    <StudioPill tone="good">{extension.installed_version}</StudioPill>
                  </td>
                  <td className="mono">{extension.schema ?? "—"}</td>
                  <td className="wrap">{extension.comment ?? "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="admin-eyebrow">{availableExtensions.length} more available but not installed</p>
      </StudioPanel>

      <div className="admin-settings-grid">
        <StudioPanel count={`${inventory.publications.length}`} title="Realtime publications">
          {inventory.publications.length === 0 ? (
            <StudioEmpty>No publications on this database.</StudioEmpty>
          ) : (
            <div className="admin-studio-well">
              <table className="admin-studio-table">
                <thead>
                  <tr>
                    <th scope="col">Publication</th>
                    <th scope="col">Events</th>
                    <th scope="col">Tables</th>
                  </tr>
                </thead>
                <tbody>
                  {inventory.publications.map((publication) => (
                    <tr key={publication.id}>
                      <th className="mono" scope="row">
                        {publication.name}
                      </th>
                      <td>
                        {publication.publish_insert ? <StudioBadge>Insert</StudioBadge> : null}
                        {publication.publish_update ? <StudioBadge>Update</StudioBadge> : null}
                        {publication.publish_delete ? <StudioBadge>Delete</StudioBadge> : null}
                        {publication.publish_truncate ? <StudioBadge>Truncate</StudioBadge> : null}
                      </td>
                      <td className="mono">
                        {publication.tables && publication.tables.length > 0
                          ? publication.tables.map((table) => table.name).join(", ")
                          : "All tables"}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </StudioPanel>

        <StudioPanel count={`${loginRoles.length} can log in`} title="Roles">
          <div className="admin-studio-well">
            <table className="admin-studio-table">
              <thead>
                <tr>
                  <th scope="col">Role</th>
                  <th scope="col">Capabilities</th>
                  <th scope="col">Connections</th>
                </tr>
              </thead>
              <tbody>
                {inventory.roles.map((role) => (
                  <tr key={role.id}>
                    <th className="mono" scope="row">
                      {role.name}
                    </th>
                    <td>
                      {role.is_superuser ? <StudioBadge kind="pk">Superuser</StudioBadge> : null}
                      {role.can_bypass_rls ? <StudioBadge kind="fk">Bypass RLS</StudioBadge> : null}
                      {role.can_create_db ? <StudioBadge>Create DB</StudioBadge> : null}
                      {role.can_create_role ? <StudioBadge>Create role</StudioBadge> : null}
                      {role.can_login ? <StudioBadge kind="unique">Login</StudioBadge> : null}
                    </td>
                    <td className="mono">{role.active_connections}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </StudioPanel>
      </div>

      <StudioPanel count={`${inventory.policies.length}`} title={`Row-level security in ${inventory.schema}`}>
        {inventory.policies.length === 0 ? (
          <StudioEmpty>No policies in this schema.</StudioEmpty>
        ) : (
          <div className="admin-studio-well">
            <table className="admin-studio-table">
              <thead>
                <tr>
                  <th scope="col">Policy</th>
                  <th scope="col">Table</th>
                  <th scope="col">Command</th>
                  <th scope="col">Roles</th>
                  <th scope="col">Using</th>
                </tr>
              </thead>
              <tbody>
                {inventory.policies.map((policy) => (
                  <tr key={policy.id}>
                    <th className="mono" scope="row">
                      {policy.name}
                    </th>
                    <td className="mono">{policy.table}</td>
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

      <div className="admin-settings-grid">
        <StudioPanel count={`${inventory.functions.length}`} title="Functions">
          {inventory.functions.length === 0 ? (
            <StudioEmpty>No functions in this schema.</StudioEmpty>
          ) : (
            <div className="admin-studio-well">
              <table className="admin-studio-table">
                <thead>
                  <tr>
                    <th scope="col">Function</th>
                    <th scope="col">Returns</th>
                    <th scope="col">Language</th>
                    <th scope="col">Flags</th>
                  </tr>
                </thead>
                <tbody>
                  {inventory.functions.map((entry) => (
                    <tr key={entry.id}>
                      <th className="mono" scope="row">
                        {entry.name}({entry.identity_argument_types})
                      </th>
                      <td className="mono">{entry.return_type}</td>
                      <td className="mono">{entry.language}</td>
                      <td>
                        <StudioBadge>{entry.behavior}</StudioBadge>
                        {entry.security_definer ? <StudioBadge kind="pk">Definer</StudioBadge> : null}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </StudioPanel>

        <StudioPanel count={`${inventory.triggers.length}`} title="Triggers">
          {inventory.triggers.length === 0 ? (
            <StudioEmpty>No triggers in this schema.</StudioEmpty>
          ) : (
            <div className="admin-studio-well">
              <table className="admin-studio-table">
                <thead>
                  <tr>
                    <th scope="col">Trigger</th>
                    <th scope="col">Table</th>
                    <th scope="col">Events</th>
                  </tr>
                </thead>
                <tbody>
                  {inventory.triggers.map((trigger) => (
                    <tr key={trigger.id}>
                      <th className="mono" scope="row">
                        {trigger.name}
                      </th>
                      <td className="mono">{trigger.table}</td>
                      <td className="mono">
                        {trigger.activation} {trigger.events.join(", ")}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </StudioPanel>
      </div>

      {inventory.views.length > 0 || inventory.types.length > 0 ? (
        <div className="admin-settings-grid">
          <StudioPanel count={`${inventory.views.length}`} title="Views">
            {inventory.views.length === 0 ? (
              <StudioEmpty>No views in this schema.</StudioEmpty>
            ) : (
              <div className="admin-studio-well">
                <table className="admin-studio-table">
                  <thead>
                    <tr>
                      <th scope="col">View</th>
                      <th scope="col">Updatable</th>
                    </tr>
                  </thead>
                  <tbody>
                    {inventory.views.map((view) => (
                      <tr key={view.id}>
                        <th className="mono" scope="row">
                          {view.name}
                        </th>
                        <td>{view.is_updatable ? "Yes" : "No"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </StudioPanel>

          <StudioPanel count={`${inventory.types.length}`} title="Custom types">
            {inventory.types.length === 0 ? (
              <StudioEmpty>No custom types in this schema.</StudioEmpty>
            ) : (
              <div className="admin-studio-well">
                <table className="admin-studio-table">
                  <thead>
                    <tr>
                      <th scope="col">Type</th>
                      <th scope="col">Values</th>
                    </tr>
                  </thead>
                  <tbody>
                    {inventory.types.map((type) => (
                      <tr key={type.id}>
                        <th className="mono" scope="row">
                          {type.name}
                        </th>
                        <td className="mono wrap">{type.enums.join(", ") || "composite"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </StudioPanel>
        </div>
      ) : null}
    </AdminShell>
  );
}
