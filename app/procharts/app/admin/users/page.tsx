import type { Metadata } from "next";
import Link from "next/link";
import { requireAdminPageSession } from "../../../lib/admin-access";
import { AdminPageHero, AdminShell, AdminTopbar } from "../admin-shell";
import {
  getAdminConfig,
  loadAdminUsers,
  type AdminConfig,
  type AdminSearchParams,
  type AdminUsersResult,
  type SessionSummary,
} from "./admin-users-data";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Admin Users | ProCharting",
  description: "Server-side ProCharting account administration",
};

interface AdminUsersPageProps {
  searchParams?: Promise<AdminSearchParams>;
}

const formatDate = (value: string | null | undefined): string => {
  if (!value) {
    return "Never";
  }

  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return value;
  }

  return new Intl.DateTimeFormat("en", {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: "UTC",
  }).format(date);
};

const formatFingerprint = (value: string | null | undefined): string => {
  if (!value) {
    return "None";
  }

  return `${value.slice(0, 12)}...${value.slice(-6)}`;
};

const formatIpAddress = (value: string | null | undefined): string => value ?? "None";

const formatBrowserContext = (value: Record<string, unknown> | null): string => {
  if (!value) {
    return "No browser context";
  }

  const parts = [
    typeof value.platform === "string" ? value.platform : null,
    typeof value.timezone === "string" ? value.timezone : null,
    typeof value.language === "string" ? value.language : null,
    typeof value.screenWidth === "number" && typeof value.screenHeight === "number"
      ? `${value.screenWidth}x${value.screenHeight}`
      : null,
  ].filter((part): part is string => Boolean(part));

  return parts.length > 0 ? parts.join(" / ") : "No browser context";
};

const formatBoolean = (value: boolean | undefined): string => (value ? "Yes" : "No");

const formatJson = (value: unknown): string => JSON.stringify(value ?? {}, null, 2);

const createPageHref = (page: number, perPage: number): string => `/admin/users?page=${page}&perPage=${perPage}`;

const renderTime = (value: string | null | undefined) => (
  <time dateTime={value ?? undefined} title={value ?? undefined}>
    {formatDate(value)}
  </time>
);

const renderMissingConfig = (config: AdminConfig) => (
  <section className="admin-state-panel" aria-labelledby="admin-config-title">
    <span className="admin-eyebrow">Configuration needed</span>
    <h2 id="admin-config-title">Admin users panel is disabled</h2>
    <p>
      Add the missing server-only environment variables before deploying this route with live account data.
    </p>
    <ul className="admin-chip-list">
      {config.missingKeys.map((key) => (
        <li key={key}>
          <code>{key}</code>
        </li>
      ))}
    </ul>
  </section>
);

const renderLoadError = (error: Error) => (
  <section className="admin-state-panel danger" role="alert">
    <span className="admin-eyebrow">Supabase error</span>
    <h2>User data could not be loaded</h2>
    <p>{error.message}</p>
  </section>
);

const renderPagination = (result: AdminUsersResult) => (
  <nav className="admin-pagination" aria-label="User pages">
    <Link
      aria-disabled={result.page <= 1}
      className={result.page <= 1 ? "disabled" : undefined}
      href={createPageHref(Math.max(1, result.page - 1), result.perPage)}
    >
      Previous
    </Link>
    <span>
      Page {result.page} of {result.lastPage || 1}
    </span>
    <Link
      aria-disabled={!result.nextPage}
      className={!result.nextPage ? "disabled" : undefined}
      href={createPageHref(result.nextPage ?? result.page, result.perPage)}
    >
      Next
    </Link>
  </nav>
);

const AdminStats = ({ result }: { result: AdminUsersResult }) => {
  const activeUsers = result.rows.filter((row) => row.status.label === "Active").length;
  const pendingUsers = result.rows.filter((row) => row.status.label === "Pending confirmation").length;
  const layoutCount = result.rows.reduce((total, row) => total + row.layoutSummary.totalCount, 0);
  const oauthUsers = result.rows.filter((row) => row.providers.length > 0).length;
  const trackedSessions = result.rows.reduce((total, row) => total + row.sessionSummary.totalCount, 0);

  return (
    <section className="admin-stat-grid" aria-label="Current user page summary">
      <article className="admin-stat-card primary">
        <span>Total users</span>
        <strong>{result.total}</strong>
        <small>Supabase Auth accounts</small>
      </article>
      <article className="admin-stat-card">
        <span>Active on page</span>
        <strong>{activeUsers}</strong>
        <small>Signed in at least once</small>
      </article>
      <article className="admin-stat-card">
        <span>Pending on page</span>
        <strong>{pendingUsers}</strong>
        <small>Awaiting confirmation</small>
      </article>
      <article className="admin-stat-card">
        <span>OAuth users on page</span>
        <strong>{oauthUsers}</strong>
        <small>External identity providers</small>
      </article>
      <article className="admin-stat-card">
        <span>Tracked sessions</span>
        <strong>{trackedSessions}</strong>
        <small>Recent browser activity rows</small>
      </article>
      <article className="admin-stat-card">
        <span>Layouts on page</span>
        <strong>{layoutCount}</strong>
        <small>Saved chart states</small>
      </article>
    </section>
  );
};

const AdminSessionCell = ({ summary }: { summary: SessionSummary }) => {
  if (summary.totalCount === 0) {
    return (
      <div className="admin-session-cell empty">
        <span>No tracked sessions</span>
        <small>Activity appears after the user signs in again.</small>
      </div>
    );
  }

  return (
    <div className="admin-session-cell">
      <span className="admin-primary-text">
        {summary.totalCount} recent / {summary.openCount} open
      </span>
      <small>Login IP: {formatIpAddress(summary.latestLoginIpAddress)}</small>
      <small>Last IP: {formatIpAddress(summary.latestLastIpAddress)}</small>
      <code title={summary.latestFingerprintHash ?? undefined}>
        Fingerprint {formatFingerprint(summary.latestFingerprintHash)}
      </code>
      <small>Last seen: {formatDate(summary.latestSeenAt)}</small>

      <details className="admin-session-details">
        <summary>Recent sessions</summary>
        <ol>
          {summary.recentSessions.map((session) => (
            <li key={`${session.auth_session_id}:${session.fingerprint_hash}`}>
              <span>
                {session.last_event_type} / {session.signed_out_at ? "signed out" : "open"}
              </span>
              <small>Signed in: {formatDate(session.signed_in_at)}</small>
              <small>Last seen: {formatDate(session.last_seen_at)}</small>
              <small>Login IP: {formatIpAddress(session.login_ip_address)}</small>
              <small>Last IP: {formatIpAddress(session.last_ip_address)}</small>
              <small>Source: {session.ip_source ?? "Unknown"}</small>
              <small>{formatBrowserContext(session.browser_context)}</small>
              <code title={session.fingerprint_hash}>{formatFingerprint(session.fingerprint_hash)}</code>
              {session.user_agent && <small title={session.user_agent}>UA: {session.user_agent}</small>}
            </li>
          ))}
        </ol>
      </details>
    </div>
  );
};

const AdminUsersTable = ({ result }: { result: AdminUsersResult }) => (
  <section className="admin-panel admin-users-panel" aria-labelledby="admin-users-table-title">
    <div className="admin-panel-header">
      <div>
        <span className="admin-eyebrow">Accounts</span>
        <h2 id="admin-users-table-title">Supabase users</h2>
        <p>Review identities, profiles, and layout activity from the current page of accounts.</p>
      </div>
      {renderPagination(result)}
    </div>

    {result.fetchErrors.length > 0 && (
      <div className="admin-inline-warning" role="status">
        {result.fetchErrors.map((message) => (
          <span key={message}>{message}</span>
        ))}
      </div>
    )}

    <div className="admin-table-shell">
      <table className="admin-users-table">
        <thead>
          <tr>
            <th scope="col">User</th>
            <th scope="col">Status</th>
            <th scope="col">Identity</th>
            <th scope="col">Profile</th>
            <th scope="col">Layouts</th>
            <th scope="col">Timeline</th>
            <th scope="col">Sessions</th>
            <th scope="col">Details</th>
          </tr>
        </thead>
        <tbody>
          {result.rows.map((row) => (
            <tr key={row.user.id}>
              <td>
                <span className="admin-primary-text">{row.user.email ?? row.user.phone ?? "No contact"}</span>
                <code>{row.user.id}</code>
              </td>
              <td>
                <span className={`admin-status-pill ${row.status.tone}`}>{row.status.label}</span>
                <small>Anonymous: {formatBoolean(row.user.is_anonymous)}</small>
                <small>SSO: {formatBoolean(row.user.is_sso_user)}</small>
              </td>
              <td>
                <span>{row.providers.length > 0 ? row.providers.join(", ") : "Email/password"}</span>
                <small>Role: {row.user.role ?? "authenticated"}</small>
                <small>Audience: {row.user.aud}</small>
              </td>
              <td>
                <span>{row.profile?.display_name ?? "No profile name"}</span>
                <small>Profile created: {formatDate(row.profile?.created_at)}</small>
                <small>Profile updated: {formatDate(row.profile?.updated_at)}</small>
              </td>
              <td>
                <span>{row.layoutSummary.totalCount} saved</span>
                <small>Autosaves: {row.layoutSummary.autosaveCount}</small>
                <small>Latest: {row.layoutSummary.latestLayoutName ?? "None"}</small>
              </td>
              <td>
                <span>Created: {renderTime(row.user.created_at)}</span>
                <small>Last sign in: {formatDate(row.user.last_sign_in_at)}</small>
                <small>Updated: {formatDate(row.user.updated_at)}</small>
              </td>
              <td>
                <AdminSessionCell summary={row.sessionSummary} />
              </td>
              <td>
                <details className="admin-user-details">
                  <summary>Open</summary>
                  <dl>
                    <div>
                      <dt>Email confirmed</dt>
                      <dd>{formatDate(row.user.email_confirmed_at)}</dd>
                    </div>
                    <div>
                      <dt>Phone confirmed</dt>
                      <dd>{formatDate(row.user.phone_confirmed_at)}</dd>
                    </div>
                    <div>
                      <dt>Confirmation sent</dt>
                      <dd>{formatDate(row.user.confirmation_sent_at)}</dd>
                    </div>
                    <div>
                      <dt>Recovery sent</dt>
                      <dd>{formatDate(row.user.recovery_sent_at)}</dd>
                    </div>
                    <div>
                      <dt>New email</dt>
                      <dd>{row.user.new_email ?? "None"}</dd>
                    </div>
                    <div>
                      <dt>Banned until</dt>
                      <dd>{formatDate(row.user.banned_until)}</dd>
                    </div>
                    <div>
                      <dt>Latest layout update</dt>
                      <dd>{formatDate(row.layoutSummary.latestUpdatedAt)}</dd>
                    </div>
                  </dl>
                  <pre>{formatJson({
                    app_metadata: row.user.app_metadata,
                    identities: row.user.identities ?? [],
                    profile: row.profile,
                    sessions: row.sessionSummary.recentSessions,
                    user_metadata: row.user.user_metadata,
                  })}</pre>
                </details>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>

    {result.rows.length === 0 && (
      <div className="admin-empty-state" role="status">
        <strong>No users found</strong>
        <span>This Supabase project did not return users for the current page.</span>
      </div>
    )}
  </section>
);

export default async function AdminUsersPage({ searchParams }: AdminUsersPageProps) {
  const resolvedSearchParams = (await searchParams) ?? {};
  await requireAdminPageSession("/admin/users");

  const config = await getAdminConfig();
  const ready = Boolean(config.adminCredentialsConfigured && config.serviceRoleKey && config.supabaseUrl);
  let result: AdminUsersResult | null = null;
  let loadError: Error | null = null;

  if (ready) {
    try {
      result = await loadAdminUsers(
        {
          serviceRoleKey: config.serviceRoleKey!,
          supabaseUrl: config.supabaseUrl!,
        },
        resolvedSearchParams
      );
    } catch (error) {
      loadError = error instanceof Error ? error : new Error("Unknown admin loading error.");
    }
  }

  return (
    <AdminShell>
      <AdminTopbar active="users" />
      <AdminPageHero
        description="Supabase Auth accounts, profile records, and saved chart layout activity in one controlled review surface."
        eyebrow="Server admin"
        meta={[
          { label: "Route", value: "/admin/users" },
          { label: "Access", value: "Service-role only" },
          { label: "Runtime", value: ready ? "Configured" : "Config needed" },
        ]}
        title="User administration"
      />

      {!ready && renderMissingConfig(config)}
      {loadError && renderLoadError(loadError)}
      {result && (
        <>
          <AdminStats result={result} />
          <AdminUsersTable result={result} />
        </>
      )}
    </AdminShell>
  );
}
