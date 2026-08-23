import "server-only";

import {
  findTable,
  getDatabaseSummary,
  listExtensions,
  listFunctions,
  listIndexes,
  listPolicies,
  listPublications,
  listRoles,
  listSchemas,
  listTables,
  listTriggers,
  listForeignKeys,
  listTypes,
  listViews,
  pgMetaQuery,
  PgMetaError,
  type DatabaseSummary,
  type ForeignKey,
  type PgMetaExtension,
  type PgMetaFunction,
  type PgMetaIndex,
  type PgMetaPolicy,
  type PgMetaPublication,
  type PgMetaRole,
  type PgMetaSchema,
  type PgMetaTable,
  type PgMetaTrigger,
  type PgMetaType,
  type PgMetaView,
} from "../../../lib/admin-pg-meta";
import {
  buildSchemaCountQuery,
  buildTableCountQuery,
  buildTableRowsQuery,
  clampPage,
  clampRowLimit,
  EXACT_COUNT_ROW_CEILING,
  inspectReadOnlyStatement,
  MAX_CONSOLE_ROW_LIMIT,
} from "../../../lib/admin-studio-sql";
import { buildErdLayout, type ErdLayout, type ErdRelationInput } from "../../../lib/admin-studio-erd";

export const DEFAULT_SCHEMA = "public";

/** Schemas that exist only to hold Supabase plumbing, hidden behind "show all". */
const SECONDARY_SCHEMAS = new Set([
  "extensions",
  "graphql",
  "graphql_public",
  "pgbouncer",
  "pgsodium",
  "pgsodium_masks",
  "supabase_functions",
  "supabase_migrations",
  "vault",
]);

export type SearchParamValue = string | string[] | undefined;
export type StudioSearchParams = Record<string, SearchParamValue>;

export const getSearchParam = (params: StudioSearchParams, key: string): string | undefined => {
  const value = params[key];
  return Array.isArray(value) ? value[0] : value;
};

export interface SchemaSummary {
  isPrimary: boolean;
  name: string;
  tableCount: number;
}

export interface SchemaOverview {
  database: DatabaseSummary;
  foreignKeyCountByTable: Map<string, number>;
  relationCount: number;
  rlsDisabledCount: number;
  rowCounts: Map<string, RowCount>;
  schema: string;
  schemas: SchemaSummary[];
  tables: PgMetaTable[];
  totalBytes: number;
}

export interface RowCount {
  isExact: boolean;
  value: number;
}

export interface TableView {
  columnNames: string[];
  count: RowCount;
  incomingRelations: ForeignKey[];
  indexes: PgMetaIndex[];
  outgoingRelations: ForeignKey[];
  page: number;
  pageCount: number;
  perPage: number;
  policies: PgMetaPolicy[];
  rows: Array<Record<string, unknown>>;
  sortColumn: string | null;
  sortDescending: boolean;
  table: PgMetaTable;
  triggers: PgMetaTrigger[];
}

export interface RelationsView {
  layout: ErdLayout;
  relations: ForeignKey[];
  schema: string;
  tableCount: number;
}

export interface ConsoleResult {
  columns: string[];
  error: string | null;
  executedStatement: string | null;
  rows: Array<Record<string, unknown>>;
}

export interface FeatureInventory {
  extensions: PgMetaExtension[];
  functions: PgMetaFunction[];
  indexCount: number;
  policies: PgMetaPolicy[];
  publications: PgMetaPublication[];
  roles: PgMetaRole[];
  schema: string;
  triggers: PgMetaTrigger[];
  types: PgMetaType[];
  views: PgMetaView[];
}

const toSchemaSummaries = async (schemas: PgMetaSchema[]): Promise<SchemaSummary[]> => {
  const counts = await Promise.all(
    schemas.map(async (schema) => {
      try {
        const tables = await listTables(schema.name);
        return { name: schema.name, tableCount: tables.length };
      } catch {
        return { name: schema.name, tableCount: 0 };
      }
    })
  );

  return counts
    .map((entry) => ({ ...entry, isPrimary: !SECONDARY_SCHEMAS.has(entry.name) }))
    .sort((a, b) => {
      if (a.name === DEFAULT_SCHEMA) return -1;
      if (b.name === DEFAULT_SCHEMA) return 1;
      if (a.isPrimary !== b.isPrimary) return a.isPrimary ? -1 : 1;
      return a.name.localeCompare(b.name);
    });
};

export const resolveSchema = async (requested: string | undefined): Promise<string> => {
  const schemas = await listSchemas();

  if (requested && schemas.some((schema) => schema.name === requested)) {
    return requested;
  }

  if (schemas.some((schema) => schema.name === DEFAULT_SCHEMA)) {
    return DEFAULT_SCHEMA;
  }

  return schemas[0]?.name ?? DEFAULT_SCHEMA;
};

/**
 * Planner estimates read 0 on a database that has never been analyzed, which is the
 * normal state for a young deployment, so the overview counts small tables exactly in
 * one batched statement and falls back to the estimate for anything large.
 */
const countSchemaRows = async (tables: PgMetaTable[]): Promise<Map<string, RowCount>> => {
  const counts = new Map<string, RowCount>(
    tables.map((table) => [table.name, { isExact: false, value: table.live_rows_estimate }])
  );
  const query = buildSchemaCountQuery(tables);

  if (!query) {
    return counts;
  }

  try {
    const rows = await pgMetaQuery<{ exact_count: number | string; table_name: string }>(query);

    for (const row of rows) {
      const value = Number(row.exact_count);

      if (Number.isFinite(value)) {
        counts.set(row.table_name, { isExact: true, value });
      }
    }
  } catch {
    // Estimates already populate the map; a failed count must not blank the page.
  }

  return counts;
};

export const loadSchemaOverview = async (requestedSchema: string | undefined): Promise<SchemaOverview> => {
  const schema = await resolveSchema(requestedSchema);
  const [schemas, tables, database, foreignKeys] = await Promise.all([
    listSchemas(),
    listTables(schema),
    getDatabaseSummary(),
    listForeignKeys(schema),
  ]);
  const foreignKeyCountByTable = new Map<string, number>();

  for (const key of foreignKeys) {
    for (const [tableSchema, tableName] of [
      [key.sourceSchema, key.sourceTable],
      [key.targetSchema, key.targetTable],
    ]) {
      if (tableSchema === schema) {
        foreignKeyCountByTable.set(tableName, (foreignKeyCountByTable.get(tableName) ?? 0) + 1);
      }
    }
  }

  return {
    database,
    foreignKeyCountByTable,
    relationCount: foreignKeys.filter((key) => key.sourceSchema === schema).length,
    rlsDisabledCount: tables.filter((table) => !table.rls_enabled).length,
    rowCounts: await countSchemaRows(tables),
    schema,
    schemas: await toSchemaSummaries(schemas),
    tables,
    totalBytes: tables.reduce((total, table) => total + table.bytes, 0),
  };
};

const countRows = async (table: PgMetaTable): Promise<RowCount> => {
  if (table.live_rows_estimate > EXACT_COUNT_ROW_CEILING) {
    return { isExact: false, value: table.live_rows_estimate };
  }

  try {
    const rows = await pgMetaQuery<{ exact_count: number | string }>(
      buildTableCountQuery(table.schema, table.name)
    );
    const value = Number(rows[0]?.exact_count ?? 0);
    return { isExact: Number.isFinite(value), value: Number.isFinite(value) ? value : table.live_rows_estimate };
  } catch {
    return { isExact: false, value: table.live_rows_estimate };
  }
};

export const loadTableView = async (
  schema: string,
  tableName: string,
  params: StudioSearchParams
): Promise<TableView | null> => {
  const table = await findTable(schema, tableName);

  if (!table) {
    return null;
  }

  const columnNames = [...table.columns]
    .sort((a, b) => a.ordinal_position - b.ordinal_position)
    .map((column) => column.name);
  const requestedSort = getSearchParam(params, "sort");
  const sortColumn = requestedSort && columnNames.includes(requestedSort) ? requestedSort : null;
  const sortDescending = getSearchParam(params, "dir") === "desc";
  const perPage = clampRowLimit(getSearchParam(params, "perPage"));
  const page = clampPage(getSearchParam(params, "page"));
  const count = await countRows(table);
  const pageCount = Math.max(1, Math.ceil(count.value / perPage));
  const safePage = Math.min(page, pageCount);

  const [rows, indexes, policies, triggers, foreignKeys] = await Promise.all([
    columnNames.length > 0
      ? pgMetaQuery<Record<string, unknown>>(
          buildTableRowsQuery({
            columns: columnNames,
            descending: sortDescending,
            limit: perPage,
            offset: (safePage - 1) * perPage,
            orderBy: sortColumn,
            schema,
            table: tableName,
          })
        )
      : Promise.resolve([]),
    listIndexes(schema),
    listPolicies(schema),
    listTriggers(schema),
    listForeignKeys(schema),
  ]);

  const outgoingRelations = foreignKeys.filter(
    (key) => key.sourceSchema === schema && key.sourceTable === tableName
  );
  const incomingRelations = foreignKeys.filter(
    (key) =>
      key.targetSchema === schema &&
      key.targetTable === tableName &&
      !(key.sourceSchema === schema && key.sourceTable === tableName)
  );

  return {
    columnNames,
    count,
    incomingRelations,
    indexes: indexes.filter((index) => index.table_id === table.id),
    outgoingRelations,
    page: safePage,
    pageCount,
    perPage,
    policies: policies.filter((policy) => policy.table === tableName),
    rows,
    sortColumn,
    sortDescending,
    table,
    triggers: triggers.filter((trigger) => trigger.table === tableName),
  };
};

export const loadRelationsView = async (requestedSchema: string | undefined): Promise<RelationsView> => {
  const schema = await resolveSchema(requestedSchema);
  const [tables, relations] = await Promise.all([listTables(schema), listForeignKeys(schema)]);
  const relationInputs: ErdRelationInput[] = relations.map((relation) => ({
    constraintName: relation.constraintName,
    sourceColumns: relation.sourceColumns,
    sourceSchema: relation.sourceSchema,
    sourceTable: relation.sourceTable,
    targetSchema: relation.targetSchema,
    targetTable: relation.targetTable,
  }));

  const layout = buildErdLayout(
    tables.map((table) => {
      const primaryKeyNames = new Set(table.primary_keys.map((key) => key.name));
      const foreignKeyNames = new Set(
        relations
          .filter((relation) => relation.sourceSchema === schema && relation.sourceTable === table.name)
          .flatMap((relation) => relation.sourceColumns)
      );

      return {
        columns: [...table.columns]
          .sort((a, b) => a.ordinal_position - b.ordinal_position)
          .map((column) => ({
            isForeignKey: foreignKeyNames.has(column.name),
            isPrimaryKey: primaryKeyNames.has(column.name),
            name: column.name,
            type: column.format,
          })),
        name: table.name,
        schema: table.schema,
      };
    }),
    relationInputs
  );

  return { layout, relations, schema, tableCount: tables.length };
};

export const runConsoleQuery = async (raw: string): Promise<ConsoleResult> => {
  const guard = inspectReadOnlyStatement(raw, MAX_CONSOLE_ROW_LIMIT);

  if (!guard.statement) {
    return { columns: [], error: guard.reason, executedStatement: null, rows: [] };
  }

  try {
    const rows = await pgMetaQuery<Record<string, unknown>>(guard.statement);
    const columns = rows.length > 0 ? Object.keys(rows[0]) : [];
    return { columns, error: null, executedStatement: guard.statement, rows };
  } catch (error) {
    return {
      columns: [],
      error: error instanceof PgMetaError ? error.message : "The statement could not be executed.",
      executedStatement: guard.statement,
      rows: [],
    };
  }
};

export const loadFeatureInventory = async (
  requestedSchema: string | undefined
): Promise<FeatureInventory> => {
  const schema = await resolveSchema(requestedSchema);
  const [extensions, functions, indexes, policies, publications, roles, triggers, types, views] =
    await Promise.all([
      listExtensions(),
      listFunctions(schema),
      listIndexes(schema),
      listPolicies(schema),
      listPublications(),
      listRoles(),
      listTriggers(schema),
      listTypes(schema),
      listViews(schema),
    ]);

  return {
    extensions,
    functions,
    indexCount: indexes.length,
    policies,
    publications,
    roles,
    schema,
    triggers,
    types,
    views,
  };
};
