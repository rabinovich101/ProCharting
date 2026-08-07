#!/bin/sh
# Prints the export lines that wire the market-data lake to the local Supabase
# runtime (infra/supabase/runtime/.env). Usage:
#
#   eval "$(sh services/market-data/scripts/local-env.sh)"
#
# Exports:
#   POSTGRES_PASSWORD  — needed by docker-compose.yml (container reaches supabase-db:5432)
#   DATABASE_URL       — host-side dev/backfill (reaches the published pooler port)
#
# The password is never echoed beyond the eval'd export lines.
set -eu

ROOT="$(cd "$(dirname "$0")/../../.." && pwd)"
ENV_FILE="${PROCHARTING_SUPABASE_RUNTIME_DIR:-$ROOT/infra/supabase/runtime}/.env"

read_env_value() {
  key="$1"
  grep "^${key}=" "$ENV_FILE" | tail -n 1 | cut -d= -f2-
}

[ -f "$ENV_FILE" ] || {
  echo "Supabase runtime env missing: $ENV_FILE (run: sh infra/supabase/scripts/supabase.sh install)" >&2
  exit 1
}

POSTGRES_PASSWORD="$(read_env_value POSTGRES_PASSWORD)"
POOLER_PORT="$(read_env_value POOLER_PROXY_PORT_SESSION)"
POOLER_TENANT_ID="$(read_env_value POOLER_TENANT_ID)"
[ -n "$POOLER_PORT" ] || POOLER_PORT="5432"

[ -n "$POSTGRES_PASSWORD" ] || {
  echo "POSTGRES_PASSWORD not found in $ENV_FILE" >&2
  exit 1
}
[ -n "$POOLER_TENANT_ID" ] || {
  echo "POOLER_TENANT_ID not found in $ENV_FILE" >&2
  exit 1
}

printf "export POSTGRES_PASSWORD='%s'\n" "$POSTGRES_PASSWORD"
# Host-side connections go through the Supavisor pooler, which requires the
# tenant id in the username (postgres.<tenant>). Containers on supabase_default
# use postgresql://postgres:$POSTGRES_PASSWORD@supabase-db:5432/postgres directly.
printf "export DATABASE_URL='postgresql://postgres.%s:%s@127.0.0.1:%s/postgres'\n" \
  "$POOLER_TENANT_ID" "$POSTGRES_PASSWORD" "$POOLER_PORT"
