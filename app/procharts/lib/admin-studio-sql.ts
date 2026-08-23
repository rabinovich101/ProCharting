/**
 * Pure SQL helpers for the admin database studio.
 *
 * Intentionally free of `server-only` and of any transport import so the guard and
 * the query builders stay unit-testable from the node test runner.
 */

export const MAX_ROW_LIMIT = 200;
export const DEFAULT_ROW_LIMIT = 50;
export const MAX_CONSOLE_ROW_LIMIT = 500;
/** Above this estimate the studio trusts the planner instead of running count(*). */
export const EXACT_COUNT_ROW_CEILING = 100_000;

const IDENTIFIER_MAX_LENGTH = 63;

/** Statements the console may run at all. */
const READ_STATEMENT_KEYWORDS = new Set(["select", "with", "explain", "show", "table", "values"]);

/** Statements that produce their own shape and must not be wrapped in a subquery. */
const UNWRAPPABLE_KEYWORDS = new Set(["explain", "show"]);

/** Keywords that can write, change session state, or run maintenance. */
const BLOCKED_KEYWORDS = [
  "alter",
  "begin",
  "call",
  "cluster",
  "comment",
  "commit",
  "copy",
  "create",
  "deallocate",
  "delete",
  "discard",
  "do",
  "drop",
  "execute",
  "grant",
  "import",
  "insert",
  "into",
  "listen",
  "lock",
  "merge",
  "notify",
  "prepare",
  "reassign",
  "refresh",
  "reindex",
  "reset",
  "revoke",
  "rollback",
  "savepoint",
  "security",
  "set",
  "start",
  "truncate",
  "unlisten",
  "update",
  "vacuum",
];

/** Functions that read the host, move data off-database, or stall a connection. */
const BLOCKED_FUNCTIONS = [
  "dblink",
  "lo_export",
  "lo_import",
  "pg_cancel_backend",
  "pg_ls_dir",
  "pg_read_binary_file",
  "pg_read_file",
  "pg_reload_conf",
  "pg_sleep",
  "pg_terminate_backend",
  "set_config",
];

export interface ReadOnlyStatementResult {
  /** The statement to execute, wrapped with a row cap when wrappable. */
  statement: string | null;
  /** Why the statement was rejected, in the operator's words. */
  reason: string | null;
}

export interface TableRowsQueryInput {
  columns: string[];
  descending: boolean;
  limit: number;
  offset: number;
  orderBy: string | null;
  schema: string;
  table: string;
}

/**
 * Quotes a Postgres identifier. Every identifier reaching this function must have
 * come from live introspection, never from a request parameter; the length and
 * NUL checks are the last line of defence, not the first.
 */
export const quoteIdentifier = (value: string): string => {
  if (!value) {
    throw new Error("Identifier must not be empty.");
  }

  if (value.includes("\0")) {
    throw new Error("Identifier must not contain a NUL byte.");
  }

  if (value.length > IDENTIFIER_MAX_LENGTH) {
    throw new Error(`Identifier must be ${IDENTIFIER_MAX_LENGTH} characters or fewer.`);
  }

  return `"${value.replaceAll('"', '""')}"`;
};

export const quoteQualifiedName = (schema: string, table: string): string =>
  `${quoteIdentifier(schema)}.${quoteIdentifier(table)}`;

export const clampInteger = (value: unknown, fallback: number, min: number, max: number): number => {
  const parsed = typeof value === "number" ? value : Number.parseInt(String(value ?? ""), 10);

  if (!Number.isFinite(parsed)) {
    return fallback;
  }

  return Math.min(Math.max(Math.trunc(parsed), min), max);
};

export const clampRowLimit = (value: unknown): number =>
  clampInteger(value, DEFAULT_ROW_LIMIT, 1, MAX_ROW_LIMIT);

export const clampPage = (value: unknown): number => clampInteger(value, 1, 1, 1_000_000);

export const buildTableRowsQuery = (input: TableRowsQueryInput): string => {
  if (input.columns.length === 0) {
    throw new Error("A row query needs at least one column.");
  }

  const target = quoteQualifiedName(input.schema, input.table);
  const projection = input.columns.map((column) => quoteIdentifier(column)).join(", ");
  const limit = clampRowLimit(input.limit);
  const offset = clampInteger(input.offset, 0, 0, Number.MAX_SAFE_INTEGER);
  const order = input.orderBy
    ? ` order by ${quoteIdentifier(input.orderBy)} ${input.descending ? "desc" : "asc"} nulls last`
    : "";

  return `select ${projection} from ${target}${order} limit ${limit} offset ${offset}`;
};

export const quoteLiteral = (value: string): string => `'${value.replaceAll("'", "''")}'`;

export const buildTableCountQuery = (schema: string, table: string): string =>
  `select count(*)::bigint as exact_count from ${quoteQualifiedName(schema, table)}`;

/** Tables at or under this size get an exact count; larger ones keep the planner estimate. */
export const EXACT_COUNT_BYTES_CEILING = 64 * 1024 * 1024;
/** Upper bound on the union-all fan-out, so one schema can never build a giant statement. */
export const MAX_BATCHED_COUNT_TABLES = 60;

/**
 * One statement that counts many tables at once, so the overview needs a single
 * round trip instead of one per table.
 */
export const buildSchemaCountQuery = (
  tables: Array<{ bytes: number; name: string; schema: string }>
): string | null => {
  const countable = tables
    .filter((table) => table.bytes <= EXACT_COUNT_BYTES_CEILING)
    .slice(0, MAX_BATCHED_COUNT_TABLES);

  if (countable.length === 0) {
    return null;
  }

  return countable
    .map(
      (table) =>
        `select ${quoteLiteral(table.name)} as table_name, count(*)::bigint as exact_count from ${quoteQualifiedName(table.schema, table.name)}`
    )
    .join(" union all ");
};

/**
 * Replaces comments and string/dollar-quoted literals with spaces so keyword
 * scanning cannot be fooled by `select 'delete'` or `-- delete`. Length is
 * preserved so offsets stay meaningful for statement splitting.
 */
export const maskSqlLiterals = (sql: string): string => {
  const source = [...sql];
  const masked = [...sql];
  let index = 0;

  const blank = (from: number, to: number) => {
    for (let cursor = from; cursor < to; cursor += 1) {
      if (masked[cursor] !== "\n") {
        masked[cursor] = " ";
      }
    }
  };

  while (index < source.length) {
    const char = source[index];
    const next = source[index + 1];

    if (char === "-" && next === "-") {
      const end = sql.indexOf("\n", index);
      const stop = end === -1 ? source.length : end;
      blank(index, stop);
      index = stop;
      continue;
    }

    if (char === "/" && next === "*") {
      let depth = 1;
      let cursor = index + 2;
      while (cursor < source.length && depth > 0) {
        if (source[cursor] === "/" && source[cursor + 1] === "*") {
          depth += 1;
          cursor += 2;
          continue;
        }
        if (source[cursor] === "*" && source[cursor + 1] === "/") {
          depth -= 1;
          cursor += 2;
          continue;
        }
        cursor += 1;
      }
      blank(index, cursor);
      index = cursor;
      continue;
    }

    if (char === "'" || char === '"') {
      let cursor = index + 1;
      while (cursor < source.length) {
        if (source[cursor] === char && source[cursor + 1] === char) {
          cursor += 2;
          continue;
        }
        if (source[cursor] === char) {
          cursor += 1;
          break;
        }
        cursor += 1;
      }
      blank(index, cursor);
      index = cursor;
      continue;
    }

    if (char === "$") {
      const tagMatch = /^\$[A-Za-z_]*\$/.exec(sql.slice(index));
      if (tagMatch) {
        const tag = tagMatch[0];
        const end = sql.indexOf(tag, index + tag.length);
        const stop = end === -1 ? source.length : end + tag.length;
        blank(index, stop);
        index = stop;
        continue;
      }
    }

    index += 1;
  }

  return masked.join("");
};

const containsWord = (masked: string, word: string): boolean =>
  new RegExp(`(^|[^a-z0-9_])${word}([^a-z0-9_]|$)`, "i").test(masked);

const containsFunctionCall = (masked: string, name: string): boolean =>
  new RegExp(`(^|[^a-z0-9_.])${name}\\s*\\(`, "i").test(masked);

/**
 * Accepts a single read statement and returns it wrapped with a row cap.
 *
 * The console is read-only by contract: this is a keyword guard, not a parser, so
 * it is paired with the admin session gate and a service that only ever runs what
 * this function returns.
 */
export const inspectReadOnlyStatement = (
  raw: string,
  rowLimit: number = MAX_CONSOLE_ROW_LIMIT
): ReadOnlyStatementResult => {
  const trimmed = raw.trim();

  if (!trimmed) {
    return { reason: "Enter a statement to run.", statement: null };
  }

  const masked = maskSqlLiterals(trimmed);
  const statements = masked
    .split(";")
    .map((part) => part.trim())
    .filter((part) => part.length > 0);

  if (statements.length > 1) {
    return { reason: "Run one statement at a time.", statement: null };
  }

  const firstKeyword = /^[a-z]+/i.exec(masked.trim())?.[0]?.toLowerCase() ?? "";

  if (!READ_STATEMENT_KEYWORDS.has(firstKeyword)) {
    return {
      reason: firstKeyword
        ? `"${firstKeyword}" is not a read statement. Allowed: select, with, table, values, explain, show.`
        : "Statement must start with select, with, table, values, explain, or show.",
      statement: null,
    };
  }

  for (const keyword of BLOCKED_KEYWORDS) {
    if (containsWord(masked, keyword)) {
      return { reason: `"${keyword}" is not allowed in the read-only console.`, statement: null };
    }
  }

  // `analyze` executes the plan, which is harmless once writes are already blocked,
  // but only makes sense attached to explain.
  if (containsWord(masked, "analyze") && firstKeyword !== "explain") {
    return { reason: `"analyze" is only allowed as part of explain.`, statement: null };
  }

  for (const name of BLOCKED_FUNCTIONS) {
    if (containsFunctionCall(masked, name)) {
      return { reason: `"${name}()" is not allowed in the read-only console.`, statement: null };
    }
  }

  const body = trimmed.replace(/;\s*$/, "");
  const limit = clampInteger(rowLimit, MAX_CONSOLE_ROW_LIMIT, 1, MAX_CONSOLE_ROW_LIMIT);

  if (UNWRAPPABLE_KEYWORDS.has(firstKeyword)) {
    return { reason: null, statement: body };
  }

  return {
    reason: null,
    statement: `select * from (\n${body}\n) as admin_studio_result limit ${limit}`,
  };
};

/**
 * Columns whose values the studio never renders. The admin already holds the
 * service-role key, so this is not an access control — it stops password hashes and
 * one-time tokens from being shoulder-surfed out of a browsing session.
 */
const SENSITIVE_COLUMN_NAMES = new Set([
  "confirmation_token",
  "decrypted_secret",
  "email_change_token_current",
  "email_change_token_new",
  "encrypted_password",
  "password",
  "phone_change_token",
  "reauthentication_token",
  "recovery_token",
  "secret",
  "secret_key",
  "service_role_key",
  "session_token",
  "token",
]);

export const isSensitiveColumn = (name: string): boolean =>
  SENSITIVE_COLUMN_NAMES.has(name.trim().toLowerCase());

export const SENSITIVE_VALUE_PLACEHOLDER = "••••••••";
