#!/usr/bin/env bash
set -euo pipefail

# `supabase.sh migrate` against a real PostgreSQL: the per-file ledger, the import of a
# phase-replay fingerprint, and the lock timeout that keeps a migration from queueing every
# reader of a table behind a long transaction (006 on 2026-11-15).

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
TEST_ROOT="$(mktemp -d)"
CONTAINER_NAME="procharts-migration-runner-test-${RANDOM}-$$"
REAL_DOCKER="$(command -v docker)"
HOLDER_PID=""

cleanup() {
  if [[ -n "$HOLDER_PID" ]]; then
    kill "$HOLDER_PID" >/dev/null 2>&1 || true
  fi
  case "$CONTAINER_NAME" in
    procharts-migration-runner-test-*)
      "$REAL_DOCKER" rm -f "$CONTAINER_NAME" >/dev/null 2>&1 || true
      ;;
  esac
  rm -rf "$TEST_ROOT"
}
trap cleanup EXIT

fail() {
  echo "$*" >&2
  exit 1
}

# The data directory lives in memory: the test needs no volume and leaves nothing on disk.
"$REAL_DOCKER" run --name "$CONTAINER_NAME" \
  --env POSTGRES_PASSWORD=test-only \
  --tmpfs /var/lib/postgresql/data:rw,size=512m \
  --detach postgres:15-alpine >/dev/null

ready=false
for _ in {1..30}; do
  # Only the final server listens on TCP; the entrypoint's initialization server
  # answers on the Unix socket alone, so this cannot pass during that restart.
  if "$REAL_DOCKER" exec "$CONTAINER_NAME" pg_isready -h 127.0.0.1 -U postgres >/dev/null 2>&1; then
    ready=true
    break
  fi
  sleep 1
done
[[ "$ready" == true ]] || fail "PostgreSQL did not become ready."

# A working copy of infra/supabase, so migration files can be added and edited.
mkdir -p "$TEST_ROOT/supabase" "$TEST_ROOT/runtime" "$TEST_ROOT/bin"
cp -R "$REPO_ROOT/infra/supabase/scripts" "$REPO_ROOT/infra/supabase/migrations" "$TEST_ROOT/supabase/"
touch "$TEST_ROOT/runtime/docker-compose.yml"
RUNNER="$TEST_ROOT/supabase/scripts/supabase.sh"
MIGRATIONS="$TEST_ROOT/supabase/migrations"

# The runner reaches PostgreSQL through `docker compose exec -T db psql ...`; run that psql in the
# test container instead.
cat > "$TEST_ROOT/bin/docker" <<SHIM
#!/bin/sh
if [ "\$1" = compose ] && [ "\$2" = exec ] && [ "\$3" = -T ] && [ "\$4" = db ]; then
  shift 4
  exec "$REAL_DOCKER" exec -i "$CONTAINER_NAME" "\$@"
fi
echo "docker shim: unexpected command: \$*" >&2
exit 2
SHIM
chmod +x "$TEST_ROOT/bin/docker"

migrate() {
  PATH="$TEST_ROOT/bin:$PATH" PROCHARTING_SUPABASE_RUNTIME_DIR="$TEST_ROOT/runtime" \
    sh "$RUNNER" migrate "$@"
}

sql() {
  "$REAL_DOCKER" exec -i "$CONTAINER_NAME" \
    psql -X -q -At -U postgres -d postgres -v ON_ERROR_STOP=1 "$@"
}

applying_count() {
  grep -c '^Applying ' <<< "$1" || true
}

# The roles and the slice of Supabase Auth the migrations reference.
sql <<'SQL'
create role anon nologin;
create role authenticated nologin;
create role service_role nologin;
create schema auth;
create table auth.users (id uuid primary key, email text, raw_user_meta_data jsonb);
create function auth.uid() returns uuid
  language sql stable
  as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
SQL

pre_count=0
for migration in "$MIGRATIONS"/*.sql; do
  [[ "$migration" == *.post-market-data.sql ]] || pre_count=$((pre_count + 1))
done

# A fresh database runs every file once and records each one.
output="$(migrate pre-market-data)"
[[ "$(applying_count "$output")" == "$pre_count" ]] ||
  fail "Expected a fresh database to run all $pre_count pre-market-data files."
output="$(migrate post-market-data)"
[[ "$output" == *"Applying 025_market_candles_intraday_live_quote_cleanup.post-market-data.sql..."* ]] ||
  fail "Expected a fresh database to run 025."
[[ "$(sql -c 'select count(*) from procharting_internal.applied_migrations')" == "$((pre_count + 1))" ]] ||
  fail "Expected every applied file to be recorded."

# A long statement holds ACCESS SHARE on market_candles, like the scanner's 22-minute
# `insert ... select from market_candles` after the 2026-11-15 reboot.
sql -c "select pg_sleep(30), (select count(*) from public.market_candles)" >/dev/null 2>&1 &
HOLDER_PID=$!
holder_backend=""
for _ in {1..50}; do
  holder_backend="$(sql -c "select pid from pg_stat_activity where query like 'select pg_sleep(30)%' and state = 'active'")"
  [[ -n "$holder_backend" ]] && break
  sleep 0.2
done
[[ -n "$holder_backend" ]] || fail "The lock holder did not start."

# An unchanged phase runs nothing, so it finishes while the holder still runs.
output="$(migrate pre-market-data)"
[[ "$output" == *"Supabase pre-market-data migrations unchanged; already applied."* &&
  "$(applying_count "$output")" == 0 ]] ||
  fail "Expected an unchanged phase to run no file."
[[ "$(sql -c "select count(*) from pg_stat_activity where pid = $holder_backend and state = 'active'")" == 1 ]] ||
  fail "Expected the unchanged phase to finish without waiting for the holder."

# A new file that needs ACCESS EXCLUSIVE on market_candles: the statement that waited 15 minutes
# on 2026-11-15. It gives up after its 4 s lock timeout, and a reader that arrives while it waits
# queues behind it for at most that long instead of until the holder finishes.
printf 'alter table public.market_candles enable row level security;\n' > "$MIGRATIONS/999_lock_probe.sql"
migrate_status=0
PROCHARTS_MIGRATION_LOCK_TIMEOUT=4s migrate pre-market-data > "$TEST_ROOT/probe.out" 2>&1 &
migrate_pid=$!
alter_waiting=0
for _ in {1..100}; do
  alter_waiting="$(sql -c "select count(*) from pg_stat_activity
                           where wait_event_type = 'Lock' and query like 'alter table public.market_candles%'")"
  [[ "$alter_waiting" == 1 ]] && break
  sleep 0.1
done
[[ "$alter_waiting" == 1 ]] || fail "The probe's ALTER never waited for its lock."
reader_wait_seconds="$(sql -c "select round(extract(epoch from clock_timestamp() - statement_timestamp()))::int
                                 from (select count(*) from public.market_candles) as candles")"
wait "$migrate_pid" || migrate_status=$?
(( migrate_status != 0 )) || fail "Expected the new file to fail on its lock timeout."
grep -Fq 'canceling statement due to lock timeout' "$TEST_ROOT/probe.out" ||
  fail "Expected a lock timeout, got: $(cat "$TEST_ROOT/probe.out")"
grep -Fq 'ERROR: 999_lock_probe.sql failed; not recording the pre-market-data migrations.' "$TEST_ROOT/probe.out" ||
  fail "Expected the runner to name the failed file."
(( reader_wait_seconds >= 1 && reader_wait_seconds <= 5 )) ||
  fail "Expected the reader to queue behind the ALTER for at most its 4 s lock timeout, waited ${reader_wait_seconds}s."
[[ "$(sql -c "select count(*) from pg_stat_activity where pid = $holder_backend and state = 'active'")" == 1 ]] ||
  fail "Expected the holder to outlast the bounded wait."
[[ "$(sql -c "select count(*) from procharting_internal.applied_migrations where file_name = '999_lock_probe.sql'")" == 0 ]] ||
  fail "A file that failed on its lock timeout was recorded."

sql -c "select pg_terminate_backend($holder_backend)" >/dev/null
wait "$HOLDER_PID" || true
HOLDER_PID=""

# Without the holder, the next deploy runs only the new file.
output="$(migrate pre-market-data)"
[[ "$(applying_count "$output")" == 1 && "$output" == *"Applying 999_lock_probe.sql..."* ]] ||
  fail "Expected only the new file to run once the lock was free."
[[ "$(sql -c "select count(*) from procharting_internal.applied_migrations where file_name = '999_lock_probe.sql'")" == 1 ]] ||
  fail "Expected the new file to be recorded."

# A database the phase-replay runner migrated has its fingerprint and no ledger rows. The
# fingerprint covers every file but the newest, so only that one runs.
covered_count="$pre_count"
covered_fingerprint="$(
  # shellcheck disable=SC1090
  source "$RUNNER" help >/dev/null
  SCRIPT_DIR="$TEST_ROOT/supabase/scripts"
  MIGRATIONS_DIR="$MIGRATIONS"
  migration_phase_fingerprint pre-market-data "$covered_count"
)"
sql <<SQL
truncate procharting_internal.applied_migrations;
create table procharting_internal.migration_phase_fingerprints (
  phase text primary key,
  fingerprint text not null,
  applied_at timestamptz not null default now()
);
insert into procharting_internal.migration_phase_fingerprints (phase, fingerprint)
values ('pre-market-data', '$covered_fingerprint');
SQL
output="$(migrate pre-market-data)"
[[ "$output" == *"Recorded $covered_count pre-market-data migrations from the phase-replay fingerprint without running them."* &&
  "$(applying_count "$output")" == 1 && "$output" == *"Applying 999_lock_probe.sql..."* ]] ||
  fail "Expected the fingerprint's files to be recorded and only the newer file to run, got: $output"
[[ "$(sql -c 'select count(*) from procharting_internal.applied_migrations')" == "$((pre_count + 1))" ]] ||
  fail "Expected every pre-market-data file to be recorded after the import."

# A fingerprint that matches no prefix of today's files stops the phase and runs nothing.
sql <<SQL
truncate procharting_internal.applied_migrations;
update procharting_internal.migration_phase_fingerprints set fingerprint = repeat('0', 64);
SQL
migrate_status=0
output="$(migrate pre-market-data 2>&1)" || migrate_status=$?
(( migrate_status != 0 )) || fail "Expected an unknown fingerprint to stop the phase."
[[ "$output" == *"matches no prefix of today's migration files"* && "$(applying_count "$output")" == 0 ]] ||
  fail "Expected an unknown fingerprint to run nothing, got: $output"
[[ "$(sql -c 'select count(*) from procharting_internal.applied_migrations')" == 0 ]] ||
  fail "An unknown fingerprint recorded files."

# The force control runs every file and records the ledger.
output="$(PROCHARTS_MIGRATION_FORCE=1 migrate pre-market-data)"
[[ "$(applying_count "$output")" == "$((pre_count + 1))" ]] ||
  fail "Expected the force control to run every file."

# An edited file runs again with every later file of its phase, and nothing before it.
printf '\n-- edited\n' >> "$MIGRATIONS/006_market_data_candles.sql"
output="$(migrate pre-market-data)"
[[ "$output" == *"Applying 006_market_data_candles.sql..."* &&
  "$output" == *"Applying 999_lock_probe.sql..."* &&
  "$output" != *"Applying 005_proscript_indicators.sql..."* ]] ||
  fail "Expected the edited file and every later file to run, got: $output"
output="$(migrate pre-market-data)"
[[ "$output" == *"unchanged; already applied."* ]] ||
  fail "Expected the edited file to be recorded."

echo "Supabase migration runner tests passed"
