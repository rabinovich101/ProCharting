-- What a published indicator was *written* in, next to what it is *stored* as.
--
-- Every community indicator is stored as ProScript: the Python dialect is lowered by the
-- AST-only compiler and the lowered source is what the chart compiles and draws. Until now
-- that was the only thing kept, so a study written in Python came back labelled ProScript
-- and its author could never read their own source again -- which also made editing one
-- impossible in the language it was written in.
--
-- `language` + `authored_source` close that, in the shape 014_strategy_backtest_python.sql
-- already uses for backtests: one column names the dialect, the other holds the half of the
-- pair that is not in `source`. There it was the lowered ProScript that needed a home
-- because `strategy_source` held the Python; here it is the other way round -- `source`
-- must stay the ProScript every reader compiles -- so `authored_source` holds the Python and
-- is NULL for a study that was written in ProScript, where `source` is already the authored
-- text. The check is what keeps the two from drifting into a row that claims Python and
-- carries nothing, or claims ProScript and carries a second source whose meaning nobody
-- checks.
--
-- `updated_at` exists because a published indicator can now be edited in place: the row is
-- the library entry everyone sees, so an edit updates it rather than forking a second copy.

begin;

alter table public.proscript_indicators
  add column if not exists language text not null default 'proscript',
  add column if not exists authored_source text,
  add column if not exists updated_at timestamptz not null default now();

-- IF NOT EXISTS keeps an already-created column as it is, so repair nullable/type drift
-- explicitly and fail closed on an incompatible type rather than letting a CHECK treat NULL
-- as UNKNOWN (014_strategy_backtest_python.sql makes the same move for the same reason).
do $columns$
declare
  language_type oid;
  authored_source_type oid;
  updated_at_type oid;
begin
  select attribute.atttypid into language_type
    from pg_catalog.pg_attribute as attribute
   where attribute.attrelid = 'public.proscript_indicators'::regclass
     and attribute.attname = 'language'
     and not attribute.attisdropped;
  select attribute.atttypid into authored_source_type
    from pg_catalog.pg_attribute as attribute
   where attribute.attrelid = 'public.proscript_indicators'::regclass
     and attribute.attname = 'authored_source'
     and not attribute.attisdropped;
  select attribute.atttypid into updated_at_type
    from pg_catalog.pg_attribute as attribute
   where attribute.attrelid = 'public.proscript_indicators'::regclass
     and attribute.attname = 'updated_at'
     and not attribute.attisdropped;

  if language_type <> 'text'::regtype then
    raise exception 'proscript_indicators.language must be text';
  end if;
  if authored_source_type <> 'text'::regtype then
    raise exception 'proscript_indicators.authored_source must be text';
  end if;
  if updated_at_type <> 'timestamptz'::regtype then
    raise exception 'proscript_indicators.updated_at must be timestamptz';
  end if;
end
$columns$;

update public.proscript_indicators
   set language = 'proscript'
 where language is null;
update public.proscript_indicators
   set updated_at = created_at
 where updated_at is null;

alter table public.proscript_indicators
  alter column language set default 'proscript',
  alter column language set not null,
  alter column authored_source drop default,
  alter column authored_source drop not null,
  alter column updated_at set default now(),
  alter column updated_at set not null;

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
          'proscript_indicators_language',
          $$language in ('proscript', 'python')$$,
          $$check(language=any(array['proscript','python']))$$
        ),
        (
          'proscript_indicators_authored_source',
          $$
            (
              language = 'python'
              and authored_source is not null
              and btrim(authored_source) <> ''
              and char_length(authored_source) <= 20000
            )
            or (
              language = 'proscript'
              and authored_source is null
            )
          $$,
          $$check(language='python'andauthored_sourceisnotnullandbtrim(authored_source)<>''andchar_length(authored_source)<=20000orlanguage='proscript'andauthored_sourceisnull)$$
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
     where constraint_row.conrelid = 'public.proscript_indicators'::regclass
       and constraint_row.conname = check_name;
    constraint_exists := found;

    -- A same-named constraint is not proof the invariant holds: repair a stale, altered or
    -- NOT VALID one instead of trusting its name.
    if constraint_exists and (
      existing_type <> 'c'
      or not existing_validated
      or existing_definition <> expected_definition
    ) then
      execute format(
        'alter table public.proscript_indicators drop constraint %I',
        check_name
      );
      constraint_exists := false;
    end if;

    if not constraint_exists then
      execute format(
        'alter table public.proscript_indicators add constraint %I check (%s)',
        check_name,
        check_expression
      );
    end if;
  end loop;
end
$migration$;

comment on column public.proscript_indicators.language is
  'The dialect the author wrote in. `source` is always the ProScript every reader compiles.';
comment on column public.proscript_indicators.authored_source is
  'The Python the author wrote; NULL for ProScript, where `source` is already the authored text.';

-- An author can now edit the study they published, so the service role needs UPDATE. It still
-- has no DELETE: nothing in the product removes a published indicator, and a grant nothing
-- uses is a grant that can only be misused.
grant update on public.proscript_indicators to service_role;

-- The picker lists the library newest-first and the owner's own rows are read out of the same
-- list, so ownership is a filter on that read.
create index if not exists proscript_indicators_creator_idx
  on public.proscript_indicators (creator_user_id, created_at desc);

commit;
