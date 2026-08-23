import "server-only";

import { cache } from "react";
import { quoteLiteral } from "./admin-studio-sql";
import {
  getAdminSupabaseConfig,
  resolveAdminSupabaseConfig,
  type AdminSupabaseConfig,
  type ResolvedAdminSupabaseConfig,
} from "./admin-supabase-config";

/**
 * Transport for the admin database studio.
 *
 * Talks to the `postgres-meta` service that already runs beside Supabase — the same
 * introspection engine Supabase Studio uses — through Kong at `${SUPABASE_URL}/pg/*`.
 * Kong guards that route with `key-auth` plus the `admin` ACL group, which the
 * server-only service-role key satisfies. Nothing here may ever run in the browser.
 */

const REQUEST_TIMEOUT_MS = 20_000;

export class PgMetaError extends Error {
  readonly status: number | null;

  constructor(message: string, status: number | null = null) {
    super(message);
    this.name = "PgMetaError";
    this.status = status;
  }
}

export interface PgMetaColumn {
  check: string | null;
  comment: string | null;
  data_type: string;
  default_value: unknown;
  enums: string[];
  format: string;
  id: string;
  identity_generation: string | null;
  is_generated: boolean;
  is_identity: boolean;
  is_nullable: boolean;
  is_unique: boolean;
  is_updatable: boolean;
  name: string;
  ordinal_position: number;
  schema: string;
  table: string;
  table_id: number;
}

export interface PgMetaPrimaryKey {
  name: string;
  schema: string;
  table_id: number;
  table_name: string;
}

export interface PgMetaRelationship {
  constraint_name: string;
  id: number;
  source_column_name: string;
  source_schema: string;
  source_table_name: string;
  target_column_name: string;
  target_table_name: string;
  target_table_schema: string;
}

export interface PgMetaTable {
  bytes: number;
  columns: PgMetaColumn[];
  comment: string | null;
  dead_rows_estimate: number;
  id: number;
  live_rows_estimate: number;
  name: string;
  primary_keys: PgMetaPrimaryKey[];
  relationships: PgMetaRelationship[];
  replica_identity: string;
  rls_enabled: boolean;
  rls_forced: boolean;
  schema: string;
  size: string;
}

export interface PgMetaSchema {
  id: number;
  name: string;
  owner: string;
}

export interface PgMetaPolicy {
  action: string;
  check: string | null;
  command: string;
  definition: string | null;
  id: number;
  name: string;
  roles: string[];
  schema: string;
  table: string;
}

export interface PgMetaIndex {
  access_method: string;
  id: number;
  index_definition: string;
  is_primary: boolean;
  is_unique: boolean;
  is_valid: boolean;
  schema: string;
  table_id: number;
}

export interface PgMetaTrigger {
  activation: string;
  condition: string | null;
  enabled_mode: string;
  events: string[];
  function_name: string;
  function_schema: string;
  id: number;
  name: string;
  orientation: string;
  schema: string;
  table: string;
}

export interface PgMetaFunction {
  args: unknown[];
  behavior: string;
  id: number;
  identity_argument_types: string;
  language: string;
  name: string;
  return_type: string;
  schema: string;
  security_definer: boolean;
}

export interface PgMetaExtension {
  comment: string | null;
  default_version: string;
  installed_version: string | null;
  name: string;
  schema: string | null;
}

export interface PgMetaPublication {
  id: number;
  name: string;
  owner: string;
  publish_delete: boolean;
  publish_insert: boolean;
  publish_truncate: boolean;
  publish_update: boolean;
  tables: Array<{ id: number; name: string; schema: string }> | null;
}

export interface PgMetaType {
  attributes: unknown[];
  comment: string | null;
  enums: string[];
  format: string;
  id: number;
  name: string;
  schema: string;
}

export interface PgMetaRole {
  active_connections: number;
  can_bypass_rls: boolean;
  can_create_db: boolean;
  can_create_role: boolean;
  can_login: boolean;
  connection_limit: number;
  id: number;
  inherit_role: boolean;
  is_replication_role: boolean;
  is_superuser: boolean;
  name: string;
}

export interface PgMetaView {
  columns?: PgMetaColumn[];
  comment: string | null;
  id: number;
  is_updatable: boolean;
  name: string;
  schema: string;
}

export const getStudioConfig = (): AdminSupabaseConfig => getAdminSupabaseConfig();

const requireConfig = (): ResolvedAdminSupabaseConfig => {
  const resolved = resolveAdminSupabaseConfig(getAdminSupabaseConfig());

  if (!resolved) {
    throw new PgMetaError("Supabase is not configured for this deployment.");
  }

  return resolved;
};

const buildRequestUrl = (config: ResolvedAdminSupabaseConfig, path: string): string =>
  `${config.supabaseUrl.replace(/\/+$/, "")}/pg/${path.replace(/^\/+/, "")}`;

const readErrorMessage = async (response: Response): Promise<string> => {
  const body = await response.text();

  try {
    const parsed = JSON.parse(body) as { error?: unknown; message?: unknown };
    const error = parsed.error;

    if (typeof error === "string") {
      return error;
    }

    if (error && typeof error === "object" && "message" in error) {
      return String((error as { message: unknown }).message);
    }

    if (typeof parsed.message === "string") {
      return parsed.message;
    }
  } catch {
    // Fall through to the raw body below.
  }

  return body.slice(0, 400) || `postgres-meta responded ${response.status}`;
};

const pgMetaRequest = async <T>(path: string, init?: RequestInit): Promise<T> => {
  const config = requireConfig();

  let response: Response;

  try {
    response = await fetch(buildRequestUrl(config, path), {
      ...init,
      cache: "no-store",
      headers: {
        Accept: "application/json",
        apikey: config.serviceRoleKey,
        Authorization: `Bearer ${config.serviceRoleKey}`,
        "X-Client-Info": "procharting-admin-studio",
        ...init?.headers,
      },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new PgMetaError(
      `Could not reach the database service at ${config.supabaseUrl}/pg (${reason}). Is the Supabase runtime up?`
    );
  }

  if (!response.ok) {
    throw new PgMetaError(await readErrorMessage(response), response.status);
  }

  return (await response.json()) as T;
};

const withSchemaFilter = (path: string, schema: string | null): string =>
  schema ? `${path}${path.includes("?") ? "&" : "?"}included_schemas=${encodeURIComponent(schema)}` : path;

/** Runs a statement that the caller has already proved is read-only. */
export const pgMetaQuery = async <T = Record<string, unknown>>(sql: string): Promise<T[]> => {
  const result = await pgMetaRequest<T[] | Record<string, unknown>>("query", {
    body: JSON.stringify({ query: sql }),
    headers: { "Content-Type": "application/json" },
    method: "POST",
  });

  return Array.isArray(result) ? result : [];
};

export const listSchemas = cache(async (): Promise<PgMetaSchema[]> => {
  const schemas = await pgMetaRequest<PgMetaSchema[]>("schemas");
  return [...schemas].sort((a, b) => a.name.localeCompare(b.name));
});

export const listTables = cache(async (schema: string): Promise<PgMetaTable[]> => {
  const tables = await pgMetaRequest<PgMetaTable[]>(withSchemaFilter("tables", schema));
  return [...tables].sort((a, b) => a.name.localeCompare(b.name));
});

export const findTable = async (schema: string, table: string): Promise<PgMetaTable | null> => {
  const tables = await listTables(schema);
  return tables.find((candidate) => candidate.name === table) ?? null;
};

export const listPolicies = cache(async (schema: string): Promise<PgMetaPolicy[]> => {
  const policies = await pgMetaRequest<PgMetaPolicy[]>(withSchemaFilter("policies", schema));
  return policies.filter((policy) => policy.schema === schema);
});

export const listIndexes = cache(async (schema: string): Promise<PgMetaIndex[]> => {
  const indexes = await pgMetaRequest<PgMetaIndex[]>(withSchemaFilter("indexes", schema));
  return indexes.filter((index) => index.schema === schema);
});

export const listTriggers = cache(async (schema: string): Promise<PgMetaTrigger[]> => {
  const triggers = await pgMetaRequest<PgMetaTrigger[]>(withSchemaFilter("triggers", schema));
  return triggers.filter((trigger) => trigger.schema === schema);
});

export const listFunctions = cache(async (schema: string): Promise<PgMetaFunction[]> => {
  const functions = await pgMetaRequest<PgMetaFunction[]>(withSchemaFilter("functions", schema));
  return functions
    .filter((entry) => entry.schema === schema)
    .sort((a, b) => a.name.localeCompare(b.name));
});

export const listViews = cache(async (schema: string): Promise<PgMetaView[]> => {
  const views = await pgMetaRequest<PgMetaView[]>(withSchemaFilter("views", schema));
  return views.filter((view) => view.schema === schema);
});

export const listTypes = cache(async (schema: string): Promise<PgMetaType[]> => {
  const types = await pgMetaRequest<PgMetaType[]>(withSchemaFilter("types", schema));
  return types.filter((type) => type.schema === schema);
});

export const listExtensions = cache(async (): Promise<PgMetaExtension[]> => {
  const extensions = await pgMetaRequest<PgMetaExtension[]>("extensions");
  return [...extensions].sort((a, b) => a.name.localeCompare(b.name));
});

export const listPublications = cache(
  async (): Promise<PgMetaPublication[]> => pgMetaRequest<PgMetaPublication[]>("publications")
);

export const listRoles = cache(async (): Promise<PgMetaRole[]> => {
  const roles = await pgMetaRequest<PgMetaRole[]>("roles");
  return [...roles].sort((a, b) => a.name.localeCompare(b.name));
});

/**
 * `array_agg` comes back as a parsed array from the driver, or as the raw Postgres
 * array literal (`{a,b}`) when the driver has no parser for the element type.
 */
const toColumnList = (value: unknown): string[] => {
  if (Array.isArray(value)) {
    return value.map((entry) => String(entry));
  }

  if (typeof value !== "string") {
    return [];
  }

  const inner = value.startsWith("{") && value.endsWith("}") ? value.slice(1, -1) : value;

  return inner
    .split(",")
    .map((entry) => entry.trim().replace(/^"(.*)"$/, "$1"))
    .filter((entry) => entry.length > 0);
};

export interface ForeignKey {
  constraintName: string;
  deleteRule: string;
  sourceColumns: string[];
  sourceSchema: string;
  sourceTable: string;
  targetColumns: string[];
  targetSchema: string;
  targetTable: string;
  updateRule: string;
}

/**
 * postgres-meta's `table.relationships` cannot be used for this: it reports both
 * directions on every table and expands a composite key into the cross-product of its
 * columns. Reading pg_constraint directly gives one row per constraint with the
 * column pairs in their real order.
 */
export const listForeignKeys = cache(async (schema: string): Promise<ForeignKey[]> => {
  const rows = await pgMetaQuery<{
    constraint_name: string;
    delete_rule: string;
    source_columns: unknown;
    source_schema: string;
    source_table: string;
    target_columns: unknown;
    target_schema: string;
    target_table: string;
    update_rule: string;
  }>(`select con.conname as constraint_name,
             source_namespace.nspname as source_schema,
             source_table.relname as source_table,
             target_namespace.nspname as target_schema,
             target_table.relname as target_table,
             array_agg(source_column.attname::text order by key.ord) as source_columns,
             array_agg(target_column.attname::text order by key.ord) as target_columns,
             case con.confupdtype when 'a' then 'NO ACTION' when 'r' then 'RESTRICT'
               when 'c' then 'CASCADE' when 'n' then 'SET NULL' when 'd' then 'SET DEFAULT'
               else con.confupdtype::text end as update_rule,
             case con.confdeltype when 'a' then 'NO ACTION' when 'r' then 'RESTRICT'
               when 'c' then 'CASCADE' when 'n' then 'SET NULL' when 'd' then 'SET DEFAULT'
               else con.confdeltype::text end as delete_rule
      from pg_constraint con
      join pg_class source_table on source_table.oid = con.conrelid
      join pg_namespace source_namespace on source_namespace.oid = source_table.relnamespace
      join pg_class target_table on target_table.oid = con.confrelid
      join pg_namespace target_namespace on target_namespace.oid = target_table.relnamespace
      join lateral unnest(con.conkey, con.confkey) with ordinality as key(source_attnum, target_attnum, ord)
        on true
      join pg_attribute source_column
        on source_column.attrelid = con.conrelid and source_column.attnum = key.source_attnum
      join pg_attribute target_column
        on target_column.attrelid = con.confrelid and target_column.attnum = key.target_attnum
      where con.contype = 'f'
        and (source_namespace.nspname = ${quoteLiteral(schema)}
             or target_namespace.nspname = ${quoteLiteral(schema)})
      group by con.oid, con.conname, source_namespace.nspname, source_table.relname,
               target_namespace.nspname, target_table.relname, con.confupdtype, con.confdeltype
      order by con.conname`);

  return rows.map((row) => ({
    constraintName: row.constraint_name,
    deleteRule: row.delete_rule,
    sourceColumns: toColumnList(row.source_columns),
    sourceSchema: row.source_schema,
    sourceTable: row.source_table,
    targetColumns: toColumnList(row.target_columns),
    targetSchema: row.target_schema,
    targetTable: row.target_table,
    updateRule: row.update_rule,
  }));
});

export interface DatabaseSummary {
  databaseName: string;
  databaseSize: string;
  serverVersion: string;
  startedAt: string | null;
}

export const getDatabaseSummary = cache(async (): Promise<DatabaseSummary> => {
  const rows = await pgMetaQuery<{
    database_name: string;
    database_size: string;
    server_version: string;
    started_at: string | null;
  }>(
    `select current_database() as database_name,
            pg_size_pretty(pg_database_size(current_database())) as database_size,
            current_setting('server_version') as server_version,
            to_char(pg_postmaster_start_time() at time zone 'utc', 'YYYY-MM-DD HH24:MI:SS') as started_at`
  );

  const row = rows[0];

  return {
    databaseName: row?.database_name ?? "unknown",
    databaseSize: row?.database_size ?? "unknown",
    serverVersion: row?.server_version ?? "unknown",
    startedAt: row?.started_at ?? null,
  };
});
