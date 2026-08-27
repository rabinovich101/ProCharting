#!/usr/bin/env bash
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
CONTAINER_NAME="procharts-supabase-migrations-test-${RANDOM}-$$"

cleanup_test_container() {
  case "$CONTAINER_NAME" in
    procharts-supabase-migrations-test-*)
      docker rm -f "$CONTAINER_NAME" >/dev/null 2>&1 || true
      ;;
  esac
}
trap cleanup_test_container EXIT

docker run --name "$CONTAINER_NAME" \
  --env POSTGRES_PASSWORD=test-only \
  --volume "$REPO_ROOT/infra/supabase:/workspace/infra/supabase:ro" \
  --detach postgres:15-alpine >/dev/null

ready=false
for _ in {1..30}; do
  if docker exec "$CONTAINER_NAME" pg_isready -U postgres >/dev/null 2>&1; then
    ready=true
    break
  fi
  sleep 1
done

if [[ "$ready" != true ]]; then
  docker logs "$CONTAINER_NAME" >&2
  exit 1
fi

docker exec "$CONTAINER_NAME" psql \
  -X -U postgres -d postgres -v ON_ERROR_STOP=1 \
  -f /workspace/infra/supabase/tests/025_market_candles_intraday_live_quote_cleanup.test.sql

echo "Supabase migration tests passed"
