#!/usr/bin/env bash
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
CONTAINER_NAME="procharts-supabase-migrations-test-${RANDOM}-$$"
POSTGRES_TEST_PASSWORD="test-only"

cleanup_test_container() {
  case "$CONTAINER_NAME" in
    procharts-supabase-migrations-test-*)
      docker rm -f "$CONTAINER_NAME" >/dev/null 2>&1 || true
      ;;
  esac
}
trap cleanup_test_container EXIT

docker run --name "$CONTAINER_NAME" \
  --env POSTGRES_PASSWORD="$POSTGRES_TEST_PASSWORD" \
  --volume "$REPO_ROOT/infra/supabase:/workspace/infra/supabase:ro" \
  --detach postgres:15-alpine >/dev/null

ready=false
for _ in {1..30}; do
  # The image entrypoint briefly starts an initialization server on the Unix
  # socket before replacing it with the final server. Only the final server
  # listens on TCP, so this cannot succeed during that restart window.
  if docker exec "$CONTAINER_NAME" \
    pg_isready -h 127.0.0.1 -U postgres >/dev/null 2>&1; then
    ready=true
    break
  fi
  sleep 1
done

if [[ "$ready" != true ]]; then
  docker logs "$CONTAINER_NAME" >&2
  exit 1
fi

docker exec --env PGPASSWORD="$POSTGRES_TEST_PASSWORD" "$CONTAINER_NAME" psql \
  -X -h 127.0.0.1 -U postgres -d postgres -v ON_ERROR_STOP=1 \
  -f /workspace/infra/supabase/tests/025_market_candles_intraday_live_quote_cleanup.test.sql

# The replay fixture builds the lake from the real migrations, so it needs a database of its own.
docker exec --env PGPASSWORD="$POSTGRES_TEST_PASSWORD" "$CONTAINER_NAME" createdb \
  -h 127.0.0.1 -U postgres market_candles_replay
docker exec --env PGPASSWORD="$POSTGRES_TEST_PASSWORD" "$CONTAINER_NAME" psql \
  -X -h 127.0.0.1 -U postgres -d market_candles_replay -v ON_ERROR_STOP=1 \
  -f /workspace/infra/supabase/tests/market_candles_replay.test.sql

# Token permissions must be verified against real PostgreSQL roles and RLS.
docker exec --env PGPASSWORD="$POSTGRES_TEST_PASSWORD" "$CONTAINER_NAME" createdb \
  -h 127.0.0.1 -U postgres health_api_tokens
docker exec --env PGPASSWORD="$POSTGRES_TEST_PASSWORD" "$CONTAINER_NAME" psql \
  -X -h 127.0.0.1 -U postgres -d health_api_tokens -v ON_ERROR_STOP=1 \
  -f /workspace/infra/supabase/tests/043_health_api_tokens.test.sql

# The financials migrations commit their own tables, so each test gets a database of its own.
docker exec --env PGPASSWORD="$POSTGRES_TEST_PASSWORD" "$CONTAINER_NAME" createdb \
  -h 127.0.0.1 -U postgres company_financials
docker exec --env PGPASSWORD="$POSTGRES_TEST_PASSWORD" "$CONTAINER_NAME" psql \
  -X -h 127.0.0.1 -U postgres -d company_financials -v ON_ERROR_STOP=1 \
  -f /workspace/infra/supabase/tests/044_company_financials.test.sql

docker exec --env PGPASSWORD="$POSTGRES_TEST_PASSWORD" "$CONTAINER_NAME" createdb \
  -h 127.0.0.1 -U postgres financials_quote_sources
docker exec --env PGPASSWORD="$POSTGRES_TEST_PASSWORD" "$CONTAINER_NAME" psql \
  -X -h 127.0.0.1 -U postgres -d financials_quote_sources -v ON_ERROR_STOP=1 \
  -f /workspace/infra/supabase/tests/045_financials_quote_sources.test.sql

docker exec --env PGPASSWORD="$POSTGRES_TEST_PASSWORD" "$CONTAINER_NAME" createdb \
  -h 127.0.0.1 -U postgres financials_fund_sources
docker exec --env PGPASSWORD="$POSTGRES_TEST_PASSWORD" "$CONTAINER_NAME" psql \
  -X -h 127.0.0.1 -U postgres -d financials_fund_sources -v ON_ERROR_STOP=1 \
  -f /workspace/infra/supabase/tests/046_financials_fund_sources.test.sql

# Chart alerts: RLS, column grants and the claim function, against real roles.
docker exec --env PGPASSWORD="$POSTGRES_TEST_PASSWORD" "$CONTAINER_NAME" createdb \
  -h 127.0.0.1 -U postgres chart_alerts
docker exec --env PGPASSWORD="$POSTGRES_TEST_PASSWORD" "$CONTAINER_NAME" psql \
  -X -h 127.0.0.1 -U postgres -d chart_alerts -v ON_ERROR_STOP=1 \
  -f /workspace/infra/supabase/tests/055_chart_alerts.test.sql

# Unsubscribe and the trigger-state raise for chart alerts.
docker exec --env PGPASSWORD="$POSTGRES_TEST_PASSWORD" "$CONTAINER_NAME" createdb \
  -h 127.0.0.1 -U postgres chart_alert_functions
docker exec --env PGPASSWORD="$POSTGRES_TEST_PASSWORD" "$CONTAINER_NAME" psql \
  -X -h 127.0.0.1 -U postgres -d chart_alert_functions -v ON_ERROR_STOP=1 \
  -f /workspace/infra/supabase/tests/059_chart_alert_unsubscribe_and_trigger_raise.test.sql

echo "Supabase migration tests passed"
