import Link from "next/link";
import type { ReactNode } from "react";
import { buildStudioHref } from "../../../lib/admin-studio-format";
import type { SchemaSummary } from "./admin-studio-data";

export type StudioSection = "overview" | "relations" | "sql" | "features";

const STUDIO_NAV_ITEMS: Array<{ href: string; id: StudioSection; label: string }> = [
  { href: "/admin/database", id: "overview", label: "Tables" },
  { href: "/admin/database/relations", id: "relations", label: "Relations" },
  { href: "/admin/database/sql", id: "sql", label: "SQL" },
  { href: "/admin/database/features", id: "features", label: "Features" },
];

export function StudioSubnav({ active, schema }: { active: StudioSection; schema?: string }) {
  return (
    <nav aria-label="Database studio sections" className="admin-studio-subnav">
      {STUDIO_NAV_ITEMS.map((item) => (
        <Link
          aria-current={active === item.id ? "page" : undefined}
          href={buildStudioHref(item.href, { schema })}
          key={item.id}
        >
          {item.label}
        </Link>
      ))}
    </nav>
  );
}

export function SchemaPills({
  activeSchema,
  basePath,
  schemas,
}: {
  activeSchema: string;
  basePath: string;
  schemas: SchemaSummary[];
}) {
  return (
    <div aria-label="Schemas" className="admin-studio-schemas" role="group">
      {schemas.map((schema) => (
        <Link
          aria-current={schema.name === activeSchema ? "true" : undefined}
          className="admin-studio-schema"
          href={buildStudioHref(basePath, { schema: schema.name })}
          key={schema.name}
        >
          {schema.name} <b>{schema.tableCount}</b>
        </Link>
      ))}
    </div>
  );
}

export function StudioPill({
  children,
  tone,
}: {
  children: ReactNode;
  tone?: "good" | "warn" | "danger" | "info";
}) {
  return (
    <span className="admin-studio-pill" data-tone={tone}>
      {children}
    </span>
  );
}

export function StudioBadge({ children, kind }: { children: ReactNode; kind?: "pk" | "fk" | "unique" }) {
  return (
    <span className="admin-studio-badge" data-kind={kind}>
      {children}
    </span>
  );
}

export function StudioNotice({
  children,
  tone = "info",
}: {
  children: ReactNode;
  tone?: "info" | "warn" | "danger";
}) {
  return (
    <p className="admin-studio-notice" data-tone={tone}>
      {children}
    </p>
  );
}

export function StudioPanel({
  children,
  count,
  title,
}: {
  children: ReactNode;
  count?: string;
  title: string;
}) {
  return (
    <section className="admin-panel">
      <header className="admin-panel-header">
        <h2>{title}</h2>
        {count ? <span className="admin-eyebrow">{count}</span> : null}
      </header>
      {children}
    </section>
  );
}

export function StudioEmpty({ children }: { children: ReactNode }) {
  return <p className="admin-studio-empty">{children}</p>;
}

export function StudioErrorPanel({ message, title }: { message: string; title: string }) {
  return (
    <section aria-labelledby="admin-studio-error-title" className="admin-state-panel">
      <span className="admin-eyebrow">Database unreachable</span>
      <h2 id="admin-studio-error-title">{title}</h2>
      <p>{message}</p>
      <p className="admin-primary-text">
        The studio reads the running Supabase stack through <code>postgres-meta</code>. Start it with{" "}
        <code>sh infra/supabase/scripts/supabase.sh start</code>, then reload this page.
      </p>
    </section>
  );
}

export function StudioMissingConfig({ missingKeys }: { missingKeys: string[] }) {
  return (
    <section aria-labelledby="admin-studio-config-title" className="admin-state-panel">
      <span className="admin-eyebrow">Configuration needed</span>
      <h2 id="admin-studio-config-title">Database studio is disabled</h2>
      <p>Add the missing server-only environment variables before using this section.</p>
      <ul className="admin-chip-list">
        {missingKeys.map((key) => (
          <li key={key}>{key}</li>
        ))}
      </ul>
    </section>
  );
}
