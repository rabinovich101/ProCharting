import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (
      /^\.{1,2}\//.test(specifier) &&
      !/\.[a-z]+$/i.test(specifier) &&
      /\.tsx?$/.test(context.parentURL ?? '')
    ) {
      return nextResolve(`${specifier}.ts`, context);
    }
    return nextResolve(specifier, context);
  },
});

const {
  buildSchemaCountQuery,
  buildTableCountQuery,
  buildTableRowsQuery,
  clampPage,
  clampRowLimit,
  inspectReadOnlyStatement,
  isSensitiveColumn,
  maskSqlLiterals,
  quoteIdentifier,
  quoteLiteral,
  SENSITIVE_VALUE_PLACEHOLDER,
  MAX_CONSOLE_ROW_LIMIT,
  MAX_ROW_LIMIT,
} = await import('../lib/admin-studio-sql.ts');
const { buildErdLayout, buildErdTableId, ERD_GEOMETRY } = await import('../lib/admin-studio-erd.ts');
const { buildStudioHref, formatBytes, formatCellValue, formatRowCount } = await import(
  '../lib/admin-studio-format.ts'
);

// --- identifier and literal quoting -----------------------------------------

assert.equal(quoteIdentifier('chart_layouts'), '"chart_layouts"');
assert.equal(quoteIdentifier('weird"name'), '"weird""name"', 'embedded quotes are doubled');
assert.throws(() => quoteIdentifier(''), /must not be empty/);
assert.throws(() => quoteIdentifier('a\0b'), /NUL/);
assert.throws(() => quoteIdentifier('x'.repeat(64)), /63 characters/);
assert.equal(quoteLiteral("o'brien"), "'o''brien'");

// --- row query builder ------------------------------------------------------

assert.equal(
  buildTableRowsQuery({
    columns: ['id', 'name'],
    descending: false,
    limit: 25,
    offset: 50,
    orderBy: 'name',
    schema: 'public',
    table: 'chart_layouts',
  }),
  'select "id", "name" from "public"."chart_layouts" order by "name" asc nulls last limit 25 offset 50',
);

assert.match(
  buildTableRowsQuery({
    columns: ['id'],
    descending: true,
    limit: 9_999,
    offset: -5,
    orderBy: null,
    schema: 'public',
    table: 't',
  }),
  new RegExp(`limit ${MAX_ROW_LIMIT} offset 0$`),
  'the limit is capped and a negative offset floors at zero',
);

assert.throws(
  () =>
    buildTableRowsQuery({
      columns: [],
      descending: false,
      limit: 10,
      offset: 0,
      orderBy: null,
      schema: 'public',
      table: 't',
    }),
  /at least one column/,
);

assert.equal(
  buildTableCountQuery('auth', 'users'),
  'select count(*)::bigint as exact_count from "auth"."users"',
);

assert.equal(clampRowLimit('abc'), 50, 'a junk limit falls back to the default');
assert.equal(clampRowLimit('0'), 1);
assert.equal(clampPage('-3'), 1);

// --- batched schema counts --------------------------------------------------

const countQuery = buildSchemaCountQuery([
  { bytes: 1_024, name: 'small', schema: 'public' },
  { bytes: 512 * 1024 * 1024, name: 'huge', schema: 'public' },
]);

assert.ok(countQuery);
assert.match(countQuery, /'small' as table_name/);
assert.doesNotMatch(countQuery, /"huge"/, 'tables over the size ceiling keep the planner estimate');
assert.equal(buildSchemaCountQuery([{ bytes: 1024 ** 4, name: 'only-huge', schema: 'public' }]), null);

const manyTables = Array.from({ length: 90 }, (_, index) => ({
  bytes: 1_024,
  name: `t${index}`,
  schema: 'public',
}));
assert.equal(
  (buildSchemaCountQuery(manyTables) ?? '').split('union all').length,
  60,
  'the union-all fan-out is bounded',
);

// --- literal masking --------------------------------------------------------

assert.equal(maskSqlLiterals("select 'delete'").includes('delete'), false);
assert.equal(maskSqlLiterals('select 1 -- delete me').includes('delete'), false);
assert.equal(maskSqlLiterals('select 1 /* drop table x */').includes('drop'), false);
assert.equal(maskSqlLiterals('select $tag$ insert $tag$').includes('insert'), false);
assert.equal(maskSqlLiterals("select 'a''b' as x").length, "select 'a''b' as x".length);

// --- read-only guard --------------------------------------------------------

const accepted = inspectReadOnlyStatement('select 1');
assert.equal(accepted.reason, null);
assert.match(accepted.statement ?? '', /^select \* from \(/);
assert.match(accepted.statement ?? '', new RegExp(`as admin_studio_result limit ${MAX_CONSOLE_ROW_LIMIT}$`));

assert.equal(inspectReadOnlyStatement('explain select 1').statement, 'explain select 1');
assert.equal(inspectReadOnlyStatement('show all').statement, 'show all');
assert.equal(inspectReadOnlyStatement('select 1;').statement?.includes(';'), false);

for (const rejected of [
  'delete from public.chart_layouts',
  'insert into t values (1)',
  'update t set a = 1',
  'drop table t',
  'truncate t',
  'create table t (id int)',
  'alter table t add column c int',
  'grant select on t to anon',
  'set role postgres',
  'begin',
  'select 1 into other_table',
  'with x as (delete from t returning *) select * from x',
  "select pg_read_file('/etc/passwd')",
  'select pg_sleep(30)',
  'select 1; select 2',
  '',
  '   ',
]) {
  const result = inspectReadOnlyStatement(rejected);
  assert.equal(result.statement, null, `must reject: ${rejected}`);
  assert.ok(result.reason, `must explain the rejection: ${rejected}`);
}

assert.ok(
  inspectReadOnlyStatement("select 'delete me' as note").statement,
  'a blocked word inside a string literal is still allowed',
);
assert.ok(
  inspectReadOnlyStatement('select 1 offset 0').statement,
  '"offset" does not trip the "set" rule',
);
assert.equal(inspectReadOnlyStatement('analyze').statement, null);
assert.equal(inspectReadOnlyStatement('explain analyze select 1').statement, 'explain analyze select 1');

// --- sensitive columns and cell formatting ----------------------------------

assert.equal(isSensitiveColumn('encrypted_password'), true);
assert.equal(isSensitiveColumn('  Recovery_Token '), true);
assert.equal(isSensitiveColumn('email'), false);

assert.deepEqual(formatCellValue('email', null), {
  isNull: true,
  isTruncated: false,
  text: 'NULL',
  title: null,
});
assert.equal(formatCellValue('encrypted_password', '$2a$10$abc').text, SENSITIVE_VALUE_PLACEHOLDER);
assert.equal(formatCellValue('metrics', { a: 1 }).text, '{"a":1}');

const longCell = formatCellValue('note', 'x'.repeat(400));
assert.equal(longCell.isTruncated, true);
assert.equal(longCell.text.length, 161, 'the cell is clipped and gains one ellipsis');
assert.equal(longCell.title?.length, 400, 'the full value survives in the tooltip');

assert.equal(formatRowCount(1234, true), '1,234');
assert.equal(formatRowCount(1234, false), '~1,234');
assert.equal(formatBytes(0), '0 B');
assert.equal(formatBytes(2048), '2.0 kB');
assert.equal(formatBytes(28_311_552), '27.0 MB');

assert.equal(buildStudioHref('/admin/database', { schema: 'public' }), '/admin/database?schema=public');
assert.equal(buildStudioHref('/admin/database', { schema: null, sort: '' }), '/admin/database');

// --- ERD layout -------------------------------------------------------------

const erdTables = [
  {
    columns: [
      { isForeignKey: false, isPrimaryKey: true, name: 'id', type: 'uuid' },
      { isForeignKey: false, isPrimaryKey: false, name: 'name', type: 'text' },
    ],
    name: 'runs',
    schema: 'public',
  },
  {
    columns: [
      { isForeignKey: true, isPrimaryKey: true, name: 'run_id', type: 'uuid' },
      { isForeignKey: true, isPrimaryKey: true, name: 'symbol', type: 'text' },
    ],
    name: 'results',
    schema: 'public',
  },
  {
    columns: Array.from({ length: 20 }, (_, index) => ({
      isForeignKey: false,
      isPrimaryKey: index === 0,
      name: `c${index}`,
      type: 'text',
    })),
    name: 'wide',
    schema: 'public',
  },
];

const erdRelations = [
  {
    constraintName: 'results_runs_fk',
    sourceColumns: ['run_id', 'symbol'],
    sourceSchema: 'public',
    sourceTable: 'results',
    targetSchema: 'public',
    targetTable: 'runs',
  },
];

const layout = buildErdLayout(erdTables, erdRelations, 4);

assert.equal(layout.nodes.length, 3);
assert.equal(layout.edges.length, 1, 'a composite key is one edge, not one per column');
assert.equal(layout.edges[0]?.label, 'run_id, symbol');
assert.ok(
  layout.nodes.every((node) => node.x >= 0 && node.y >= 0),
  'nodes stay inside the viewBox',
);
assert.ok(
  layout.edges.every((edge) => edge.labelX >= 0),
  'same-column edge labels stay inside the viewBox',
);
assert.ok(layout.width > 0 && layout.height > 0);

const wide = layout.nodes.find((node) => node.table === 'wide');
assert.equal(wide?.columns.length, ERD_GEOMETRY.maxVisibleColumns);
assert.equal(wide?.hiddenColumnCount, 20 - ERD_GEOMETRY.maxVisibleColumns);
assert.equal(buildErdTableId('public', 'runs'), 'public.runs');

const columned = buildErdLayout(erdTables, erdRelations, 1);
assert.equal(
  new Set(columned.nodes.map((node) => node.x)).size,
  3,
  'one row per column puts every table in its own column',
);

const selfReference = buildErdLayout(
  [erdTables[0]!],
  [
    {
      constraintName: 'self_fk',
      sourceColumns: ['id'],
      sourceSchema: 'public',
      sourceTable: 'runs',
      targetSchema: 'public',
      targetTable: 'runs',
    },
  ],
);
assert.equal(selfReference.edges.length, 0, 'a self-reference draws no edge');

const missingTarget = buildErdLayout(
  [erdTables[0]!],
  [
    {
      constraintName: 'external_fk',
      sourceColumns: ['id'],
      sourceSchema: 'public',
      sourceTable: 'runs',
      targetSchema: 'auth',
      targetTable: 'users',
    },
  ],
);
assert.equal(missingTarget.edges.length, 0, 'an edge to a table outside the schema is skipped');

const emptyLayout = buildErdLayout([], []);
assert.equal(emptyLayout.nodes.length, 0);
assert.equal(emptyLayout.edges.length, 0);
assert.ok(emptyLayout.width > 0 && emptyLayout.height > 0);

const twoConstraints = buildErdLayout(
  [erdTables[0]!, erdTables[1]!],
  [
    erdRelations[0]!,
    {
      constraintName: 'results_runs_second_fk',
      sourceColumns: ['symbol'],
      sourceSchema: 'public',
      sourceTable: 'results',
      targetSchema: 'public',
      targetTable: 'runs',
    },
  ],
  4,
);
assert.equal(twoConstraints.edges.length, 2);
assert.notEqual(
  twoConstraints.edges[0]?.path,
  twoConstraints.edges[1]?.path,
  'two constraints between the same pair are drawn apart',
);

console.log('admin database studio tests passed');
