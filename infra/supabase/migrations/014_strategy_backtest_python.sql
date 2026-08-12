-- Python backtests use the same durable run records as ProScript while
-- remaining limited to explicitly selected symbols. The scope constraint is
-- enforced in Postgres so API or worker regressions cannot enqueue a
-- full-universe Python execution.

begin;

alter table public.strategy_backtest_runs
  add column if not exists strategy_language text not null default 'proscript',
  add column if not exists lowered_strategy_source text;

-- IF NOT EXISTS intentionally preserves an already-created column, so repair
-- nullable/wrong-default drift explicitly and fail closed on an incompatible
-- type instead of letting CHECK constraints treat NULL as UNKNOWN.
do $columns$
declare
  strategy_language_type oid;
  lowered_source_type oid;
begin
  select attribute.atttypid
    into strategy_language_type
    from pg_catalog.pg_attribute as attribute
   where attribute.attrelid = 'public.strategy_backtest_runs'::regclass
     and attribute.attname = 'strategy_language'
     and not attribute.attisdropped;
  select attribute.atttypid
    into lowered_source_type
    from pg_catalog.pg_attribute as attribute
   where attribute.attrelid = 'public.strategy_backtest_runs'::regclass
     and attribute.attname = 'lowered_strategy_source'
     and not attribute.attisdropped;

  if strategy_language_type <> 'text'::regtype then
    raise exception 'strategy_backtest_runs.strategy_language must be text';
  end if;
  if lowered_source_type <> 'text'::regtype then
    raise exception 'strategy_backtest_runs.lowered_strategy_source must be text';
  end if;
end
$columns$;

update public.strategy_backtest_runs
   set strategy_language = 'proscript'
 where strategy_language is null;

alter table public.strategy_backtest_runs
  alter column strategy_language set default 'proscript',
  alter column strategy_language set not null,
  alter column lowered_strategy_source drop default,
  alter column lowered_strategy_source drop not null;

-- Python admission freezes the exact ProScript accepted by the authoritative
-- engine. Workers and cancellation recovery therefore never depend on a later
-- compiler release, while ordinary ProScript rows cannot carry a second source
-- whose meaning could drift from strategy_source.
do $migration$
declare
  check_name text;
  check_expression text;
  expected_definition text;
  existing_type "char";
  existing_validated boolean;
  existing_definition text;
  constraint_exists boolean;
begin
  for check_name, check_expression, expected_definition in
    select *
      from (values
        (
          'strategy_backtest_runs_language',
          $$strategy_language in ('proscript', 'python')$$,
          $$check(strategy_language=any(array['proscript','python']))$$
        ),
        (
          'strategy_backtest_runs_lowered_source',
          $$
            (
              strategy_language = 'python'
              and lowered_strategy_source is not null
              and btrim(lowered_strategy_source) <> ''
              and octet_length(lowered_strategy_source) between 1 and 100000
            )
            or (
              strategy_language = 'proscript'
              and lowered_strategy_source is null
            )
          $$,
          $$check(strategy_language='python'andlowered_strategy_sourceisnotnullandbtrim(lowered_strategy_source)<>''andoctet_length(lowered_strategy_source)>=1andoctet_length(lowered_strategy_source)<=100000orstrategy_language='proscript'andlowered_strategy_sourceisnull)$$
        ),
        (
          'strategy_backtest_runs_python_selected_scope',
          $$strategy_language <> 'python' or scope = 'selected'$$,
          $$check(strategy_language<>'python'orscope='selected')$$
        ),
        (
          'strategy_backtest_runs_language_engine',
          $$
            (
              strategy_language = 'python'
              and engine_version = 'python-ast-v1+proscript-v2'
            )
            or (
              strategy_language = 'proscript'
              and engine_version in ('proscript-v1', 'proscript-v2')
            )
          $$,
          $$check(strategy_language='python'andengine_version='python-ast-v1+proscript-v2'orstrategy_language='proscript'and(engine_version=any(array['proscript-v1','proscript-v2'])))$$
        )
      ) as checks(name, expression, canonical_definition)
  loop
    select
      constraint_row.contype,
      constraint_row.convalidated,
      regexp_replace(
        regexp_replace(
          lower(pg_catalog.pg_get_constraintdef(constraint_row.oid, true)),
          '::text',
          '',
          'g'
        ),
        '[[:space:]]+',
        '',
        'g'
      )
      into existing_type, existing_validated, existing_definition
      from pg_catalog.pg_constraint as constraint_row
     where constraint_row.conrelid = 'public.strategy_backtest_runs'::regclass
       and constraint_row.conname = check_name;
    constraint_exists := found;

    -- Repair a stale, altered, or NOT VALID same-named constraint instead of
    -- treating its name alone as proof that the security invariant exists.
    if constraint_exists and (
      existing_type <> 'c'
      or not existing_validated
      or existing_definition <> expected_definition
    ) then
      execute format(
        'alter table public.strategy_backtest_runs drop constraint %I',
        check_name
      );
      constraint_exists := false;
    end if;

    if not constraint_exists then
      execute format(
        'alter table public.strategy_backtest_runs add constraint %I check (%s)',
        check_name,
        check_expression
      );
    end if;
  end loop;
end
$migration$;

commit;
