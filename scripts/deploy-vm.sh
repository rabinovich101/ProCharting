#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
APP_DIR="${PROCHARTS_APP_DIR:-app/procharts}"
APP_NAME="${PROCHARTS_APP_NAME:-procharts-app}"
LEGACY_APP_NAME="${PROCHARTS_LEGACY_APP_NAME:-procharts-demo}"
HOST="${PROCHARTS_HOST:-127.0.0.1}"
# The public port, now owned by Caddy. Cloudflare Tunnel still targets it, so the
# edge is unchanged; the app itself moved behind Caddy onto the two slot ports.
PORT="${PROCHARTS_PORT:-3000}"
CADDY_PUBLIC_HOST="${PROCHARTS_PUBLIC_HOST:-tradingvoo.com}"
ENV_FILE="${PROCHARTS_ENV_FILE:-/etc/procharts/app.env}"

# --- Blue-green release -------------------------------------------------------
# The app is released as an immutable, SHA-tagged image built in CI. The VM only
# pulls. A deploy starts the new image on whichever slot is idle, gates it on
# readiness, and only then points Caddy at it — so a bad release is a no-op
# instead of an outage, and the previous container is still alive to fall back to.
IMAGE_NAMESPACE="${PROCHARTS_IMAGE_NAMESPACE:-ghcr.io/rabinovich101}"
IMAGE_TAG="${PROCHARTS_IMAGE_TAG:-}"
APP_IMAGE_REPO="${PROCHARTS_APP_IMAGE_REPO:-${IMAGE_NAMESPACE}/procharting-app}"
MARKET_DATA_IMAGE_REPO="${PROCHARTS_MARKET_DATA_IMAGE_REPO:-${IMAGE_NAMESPACE}/procharting-market-data}"
SCANNER_IMAGE_REPO="${PROCHARTS_SCANNER_IMAGE_REPO:-${IMAGE_NAMESPACE}/procharting-scanner}"
DATA_QUALITY_IMAGE_REPO="${PROCHARTS_DATA_QUALITY_IMAGE_REPO:-${IMAGE_NAMESPACE}/procharting-data-quality}"
ALERTS_IMAGE_REPO="${PROCHARTS_ALERTS_IMAGE_REPO:-${IMAGE_NAMESPACE}/procharting-alerts}"
PYTHON_RUNNER_IMAGE_REPO="${PROCHARTS_PYTHON_RUNNER_IMAGE_REPO:-${IMAGE_NAMESPACE}/procharting-python-runner}"
BLUE_PORT="${PROCHARTS_BLUE_PORT:-3001}"
GREEN_PORT="${PROCHARTS_GREEN_PORT:-3002}"
CADDYFILE_TEMPLATE="${PROCHARTS_CADDYFILE_TEMPLATE:-$ROOT_DIR/infra/proxy/Caddyfile.tmpl}"
CADDYFILE="${PROCHARTS_CADDYFILE:-/etc/caddy/procharts.caddyfile}"
CADDY_ADMIN="${PROCHARTS_CADDY_ADMIN:-127.0.0.1:2019}"
# Readiness must pass repeatedly: Next answers 200 while still lazily compiling,
# so a single probe can promote a container that cannot yet serve a real page.
APP_READY_ATTEMPTS="${PROCHARTS_APP_READY_ATTEMPTS:-60}"
APP_READY_CONSECUTIVE="${PROCHARTS_APP_READY_CONSECUTIVE:-3}"
CUTOVER_HEALTH_ATTEMPTS="${PROCHARTS_CUTOVER_HEALTH_ATTEMPTS:-20}"
CUTOVER_HEALTH_CONSECUTIVE="${PROCHARTS_CUTOVER_HEALTH_CONSECUTIVE:-3}"
# Recovery reuses this script once, but must never recursively deploy on failure.
RECOVERY_IN_PROGRESS="${PROCHARTS_RECOVERY_IN_PROGRESS:-0}"
SHARED_SERVICES_CHANGED=0
DATA_QUALITY_ADDED_THIS_DEPLOY=0
DATA_QUALITY_RECOVERY_DISABLED="${PROCHARTS_DATA_QUALITY_RECOVERY_DISABLED:-0}"
# /api/stocks/stream is long-lived SSE. Cutting the old container at flip time
# severs every open stream, so it keeps serving its existing connections for the
# drain window while all new traffic already goes to the new container.
DRAIN_SECONDS="${PROCHARTS_DRAIN_SECONDS:-90}"
SUPABASE_NETWORK="${PROCHARTS_SUPABASE_NETWORK:-supabase_default}"
STATE_FILE="${PROCHARTS_STATE_FILE:-$HOME/.procharts/release}"
IMAGE_RETENTION="${PROCHARTS_IMAGE_RETENTION:-5}"
MARKET_DATA_COMPOSE="$ROOT_DIR/services/market-data/docker-compose.yml"
# One knob for both sides: compose publishes 127.0.0.1:$MARKET_DATA_PORT and the
# app's MARKET_DATA_URL points at it.
MARKET_DATA_PORT="${PROCHARTS_MARKET_DATA_PORT:-8080}"
MARKET_DATA_BUILD_ATTEMPTS="${PROCHARTS_MARKET_DATA_BUILD_ATTEMPTS:-3}"
MARKET_DATA_BUILD_RETRY_DELAY_SECONDS="${PROCHARTS_MARKET_DATA_BUILD_RETRY_DELAY_SECONDS:-5}"
MARKET_DATA_HEALTH_ATTEMPTS="${PROCHARTS_MARKET_DATA_HEALTH_ATTEMPTS:-15}"
HEALTH_RETRY_DELAY_SECONDS="${PROCHARTS_HEALTH_RETRY_DELAY_SECONDS:-1}"
# The candle probe reaches past the app into the lake, Redis and Postgres, so it
# is the one gate step that fails for reasons which clear on their own. Its own
# retry budget, longer-spaced than the health delay above, because what it waits
# on is a cold slot warming rather than a process finishing its boot.
CANDLE_PROBE_ATTEMPTS="${PROCHARTS_CANDLE_PROBE_ATTEMPTS:-5}"
CANDLE_PROBE_RETRY_DELAY_SECONDS="${PROCHARTS_CANDLE_PROBE_RETRY_DELAY_SECONDS:-5}"
# What a shared service has to answer its own /health within to be called healthy
# and reused without recreating it.
#
# This is not a free knob: the app's /api/ready gives each dependency
# READINESS_TIMEOUT_MS (3000) and calls it unreachable after that. An unbounded
# probe here therefore lets this script reuse a lake the app slot it is about to
# gate will refuse, which is exactly the 2026-09-15 rollback of 2b60af5e: the lake
# answered /health for `curl` with no deadline at all, the script printed
# "reusing healthy services", and the new slot then reported
# {"name":"market-data","status":"unreachable","detail":"timeout"} and failed its
# gate. Nothing was wrong with the release. Both sides must judge on the same
# budget, so this defaults to the app's and the recreate path below -- which
# already exists for a failed probe -- is what a slow service gets.
SHARED_HEALTH_TIMEOUT_SECONDS="${PROCHARTS_SHARED_HEALTH_TIMEOUT_SECONDS:-3}"
# How long to let a freshly recreated shared service stop competing with the lake
# before the app gate reads through it, and how many consecutive clean answers
# prove it has.
#
# The budget above is checked when each service is deployed, which is before the
# next one is recreated. Scanner and data-quality then start their own boot work
# -- snapshot queueing, a fundamentals refresh, a symbol classification refresh,
# an audit sweep -- against the same `supabase-db` the lake reads, so the lake can
# be inside the budget when it is deployed and outside it minutes later when the
# app slot gates on it. That is run 35592997945: the script printed "reusing
# healthy services", scanner and data-quality were then recreated, and the new
# slot reported {"name":"market-data","status":"unreachable","detail":"timeout"}
# and failed five candle reads in a row. Nothing was wrong with that release --
# the two before it were documentation-only and failed the same way.
#
# Consecutive answers, not one: a single reply can land between bursts. This never
# fails the deployment on its own; the app gate stays the authority, and a service
# that will not settle is reported and then gated as before.
SHARED_SETTLE_ATTEMPTS="${PROCHARTS_SHARED_SETTLE_ATTEMPTS:-40}"
SHARED_SETTLE_RETRY_DELAY_SECONDS="${PROCHARTS_SHARED_SETTLE_RETRY_DELAY_SECONDS:-3}"
SHARED_SETTLE_CONSECUTIVE="${PROCHARTS_SHARED_SETTLE_CONSECUTIVE:-3}"
DATA_QUALITY_COMPOSE="$ROOT_DIR/services/data-quality/docker-compose.yml"
DATA_QUALITY_PORT="${PROCHARTS_DATA_QUALITY_PORT:-8095}"
DATA_QUALITY_BUILD_ATTEMPTS="${PROCHARTS_DATA_QUALITY_BUILD_ATTEMPTS:-3}"
DATA_QUALITY_BUILD_RETRY_DELAY_SECONDS="${PROCHARTS_DATA_QUALITY_BUILD_RETRY_DELAY_SECONDS:-5}"
DATA_QUALITY_HEALTH_ATTEMPTS="${PROCHARTS_DATA_QUALITY_HEALTH_ATTEMPTS:-15}"
# Redis is a stock image pinned by digest, not a release image: it is pulled once, and an
# unchanged definition leaves the running container, and the state in it, alone.
REDIS_COMPOSE="$ROOT_DIR/infra/redis/docker-compose.yml"
REDIS_SERVICE_URL="redis://redis:6379"
REDIS_WAIT_TIMEOUT_SECONDS="${PROCHARTS_REDIS_WAIT_TIMEOUT_SECONDS:-60}"
SCANNER_COMPOSE="$ROOT_DIR/services/scanner/docker-compose.yml"
# Same one-knob arrangement as the lake: compose publishes 127.0.0.1:$SCANNER_PORT and the app's
# SCANNER_URL points at it.
SCANNER_PORT="${PROCHARTS_SCANNER_PORT:-8090}"
SCANNER_BUILD_ATTEMPTS="${PROCHARTS_SCANNER_BUILD_ATTEMPTS:-3}"
SCANNER_BUILD_RETRY_DELAY_SECONDS="${PROCHARTS_SCANNER_BUILD_RETRY_DELAY_SECONDS:-5}"
APP_PULL_ATTEMPTS="${PROCHARTS_APP_PULL_ATTEMPTS:-3}"
APP_PULL_RETRY_DELAY_SECONDS="${PROCHARTS_APP_PULL_RETRY_DELAY_SECONDS:-5}"
SCANNER_HEALTH_ATTEMPTS="${PROCHARTS_SCANNER_HEALTH_ATTEMPTS:-15}"
# The scanner scan probe. Unlike every other gate step, what it watches for is
# cost rather than death: the engine's /health answers leadership and DB
# connectivity, so a scan that has become too expensive to serve passes it. The
# budget is the line under the app's own abort -- `SCANNER_TIMEOUT_MS`, 20s in
# `app/procharts/lib/scanner-service.ts` -- past which the user gets a 502, and
# the ceiling is that abort itself. Between them is "slow"; beyond it is the
# outage. The attempt ladder is longer and wider-spaced than the candle one
# because an algo-version bump legitimately degrades scan latency until the
# rebuild drains, and that must not cost a good release its cutover.
# The deploy's own restarts do the same: recreating the lake and data-quality
# seconds before this gate pushed scans past the 20s abort for about five
# minutes on 2026-09-29, while data-quality was rewriting ~64k series, and six
# attempts (about three minutes) refused d641a550 and then its rollback to
# 03079ced. Eighteen watch for about nine minutes; one scan inside the budget
# still passes, so a quiet engine costs nothing extra.
SCANNER_PROBE_ATTEMPTS="${PROCHARTS_SCANNER_PROBE_ATTEMPTS:-18}"
SCANNER_PROBE_RETRY_DELAY_SECONDS="${PROCHARTS_SCANNER_PROBE_RETRY_DELAY_SECONDS:-10}"
SCANNER_PROBE_BUDGET_SECONDS="${PROCHARTS_SCANNER_PROBE_BUDGET_SECONDS:-12}"
SCANNER_PROBE_CEILING_SECONDS="${PROCHARTS_SCANNER_PROBE_CEILING_SECONDS:-20}"
# A migration can lose a deadlock or its lock wait to a live service; see run_supabase_migrations.
MIGRATION_RETRY_ATTEMPTS=3
MIGRATION_RETRY_SECONDS="${PROCHARTS_MIGRATION_RETRY_SECONDS:-10}"

configure_caddy_public_host() {
  CADDY_PUBLIC_HOST="${PROCHARTS_PUBLIC_HOST:-tradingvoo.com}"
  [[ "$CADDY_PUBLIC_HOST" =~ ^[A-Za-z0-9.-]+$ ]] || {
    echo "PROCHARTS_PUBLIC_HOST must be a hostname without a scheme, port, or path." >&2
    return 1
  }
}

market_data_deploy_possible() {
  local runtime_dir="${PROCHARTING_SUPABASE_RUNTIME_DIR:-/home/ooo/procharts-supabase/runtime}"

  [[ -f "$runtime_dir/docker-compose.yml" ]] || return 1
  [[ -f "$runtime_dir/.env" ]] || return 1
  command -v docker >/dev/null 2>&1 || return 1
  docker compose version >/dev/null 2>&1 || return 1
  return 0
}

market_data_deploy_disabled() {
  case "${PROCHARTS_MARKET_DATA_DEPLOY:-auto}" in
    false|0|no|off) return 0 ;;
    *) return 1 ;;
  esac
}

# Rewrite a loopback URL to an address that resolves from inside the app
# container. 127.0.0.1 there is the container itself, not the VM, so a loopback
# value is unambiguously wrong once the app is containerized — including one an
# administrator set, because it was written for the old pm2 deployment. Any
# non-loopback host is a deliberate choice and passes through untouched.
containerize_url() {
  local url="$1" replacement="$2"
  case "$url" in
    *//127.0.0.1:*|*//localhost:*) echo "$replacement" ;;
    *) echo "$url" ;;
  esac
}

data_quality_deploy_disabled() {
  case "${PROCHARTS_DATA_QUALITY_DEPLOY:-auto}" in
    false|0|no|off) return 0 ;;
    *) return 1 ;;
  esac
}

# Data quality shares the market-data database prerequisites.
data_quality_deploy_possible() {
  market_data_deploy_possible
}

# Wire the app to the lake. Runs after $ENV_FILE is sourced. An admin-set
# MARKET_DATA_URL still wins on host choice; only a loopback host is rewritten,
# because the app now runs in a container on the Supabase network where the lake
# answers to its Compose service name.
ensure_market_data_url_env() {
  market_data_deploy_disabled && return 0
  market_data_deploy_possible || return 0

  local default_url="http://market-data:8080"

  if [[ -n "${MARKET_DATA_URL:-}" ]]; then
    export MARKET_DATA_URL="$(containerize_url "$MARKET_DATA_URL" "$default_url")"
    return 0
  fi

  export MARKET_DATA_URL="$default_url"
  if [[ -f "$ENV_FILE" && -w "$ENV_FILE" ]]; then
    echo "MARKET_DATA_URL=${MARKET_DATA_URL}" >> "$ENV_FILE"
    echo "Added MARKET_DATA_URL=${MARKET_DATA_URL} to $ENV_FILE"
  else
    echo "NOTE: $ENV_FILE is not writable; MARKET_DATA_URL=${MARKET_DATA_URL} is set for this deploy's app container only. Add it to $ENV_FILE to make it permanent."
  fi
}

scanner_deploy_disabled() {
  case "${PROCHARTS_SCANNER_DEPLOY:-auto}" in
    false|0|no|off) return 0 ;;
    *) return 1 ;;
  esac
}

# The scanner engine reads the same Supabase Postgres the lake writes, so its
# prerequisites are identical.
scanner_deploy_possible() {
  market_data_deploy_possible
}

# Wire the app to the scanner engine, on the same terms as the lake.
ensure_scanner_url_env() {
  scanner_deploy_disabled && return 0
  scanner_deploy_possible || return 0

  local default_url="http://scanner:8090"

  if [[ -n "${SCANNER_URL:-}" ]]; then
    export SCANNER_URL="$(containerize_url "$SCANNER_URL" "$default_url")"
    return 0
  fi

  export SCANNER_URL="$default_url"
  if [[ -f "$ENV_FILE" && -w "$ENV_FILE" ]]; then
    echo "SCANNER_URL=${SCANNER_URL}" >> "$ENV_FILE"
    echo "Added SCANNER_URL=${SCANNER_URL} to $ENV_FILE"
  else
    echo "NOTE: $ENV_FILE is not writable; SCANNER_URL=${SCANNER_URL} is set for this deploy's app container only. Add it to $ENV_FILE to make it permanent."
  fi
}

# The production app is reachable only through Cloudflare Tunnel, which
# overwrites this header at the trusted edge before forwarding to localhost.
# The historical variable name now configures the shared admin-login,
# backtester-admission, and scanner-export client identity contract. Other
# deployments must opt into the one header their own proxy sanitizes.
configure_backtester_client_ip_header() {
  export BACKTESTER_TRUSTED_CLIENT_IP_HEADER="${BACKTESTER_TRUSTED_CLIENT_IP_HEADER:-cf-connecting-ip}"
}

# PROCHARTS_SUPABASE_PROXY_TARGET is deliberately NOT set here. `rewrites()` runs
# during `next build`, so the /auth/v1, /rest/v1, /storage/v1 and /realtime/v1
# destinations are frozen into .next/routes-manifest.json and a run-time value
# cannot move them. It is a build argument, set by the release workflow, and the
# image carries the same value so /api/ready probes the gateway the manifest
# really uses. Overriding it on the container would only make that probe lie.

redis_deploy_disabled() {
  case "${PROCHARTS_REDIS_DEPLOY:-auto}" in
    false|0|no|off) return 0 ;;
    *) return 1 ;;
  esac
}

# Redis joins the Supabase network the lake joins, so its prerequisites are the lake's.
redis_deploy_possible() {
  market_data_deploy_possible
}

# Wire the app to Redis. The deploy runs Redis as a Compose service on the Supabase network
# (infra/redis), so the default and any loopback value become its service name. Any other host
# is an administrator's own Redis and passes through. With the Redis deploy off, a loopback
# value still means a Redis on the VM host, which a container reaches as host.docker.internal.
ensure_redis_url_env() {
  if redis_deploy_disabled || ! redis_deploy_possible; then
    [[ -n "${REDIS_URL:-}" ]] || return 0
    export REDIS_URL="$(containerize_url "$REDIS_URL" "redis://host.docker.internal:6379")"
    return 0
  fi

  export REDIS_URL="$(containerize_url "${REDIS_URL:-$REDIS_SERVICE_URL}" "$REDIS_SERVICE_URL")"
}

app_container_name() {
  echo "procharts-app-$1"
}

slot_port() {
  case "$1" in
    blue) echo "$BLUE_PORT" ;;
    green) echo "$GREEN_PORT" ;;
    *) return 1 ;;
  esac
}

container_running() {
  [[ -n "$(docker ps --quiet --filter "name=^$(app_container_name "$1")$" 2>/dev/null)" ]]
}

# Return the one loopback backend persisted in the Caddyfile. A successful
# cutover keeps this file and Caddy's running config in sync; failed reloads are
# restored below before a target container is eligible for removal.
caddy_backend_port() {
  local ports
  [[ -f "$CADDYFILE" ]] || return 1
  ports="$(
    sed -nE 's/^[[:space:]]*reverse_proxy[[:space:]]+127\.0\.0\.1:([0-9]+)([[:space:]].*)?$/\1/p' \
      "$CADDYFILE"
  )"
  [[ -n "$ports" && "$ports" != *$'\n'* ]] || return 1
  printf '%s\n' "$ports"
}

running_caddy_backend_port() {
  curl -fsS --max-time 5 "http://${CADDY_ADMIN}/config/" 2>/dev/null |
    node -e '
      let data = "";
      process.stdin.on("data", (chunk) => (data += chunk));
      process.stdin.on("end", () => {
        try {
          const ports = new Set();
          const visit = (value) => {
            if (Array.isArray(value)) {
              value.forEach(visit);
              return;
            }
            if (!value || typeof value !== "object") return;
            for (const [key, child] of Object.entries(value)) {
              if (key === "dial" && typeof child === "string") {
                const match = child.match(/^127\.0\.0\.1:([0-9]+)$/);
                if (match) ports.add(match[1]);
              }
              visit(child);
            }
          };
          visit(JSON.parse(data));
          if (ports.size !== 1) process.exit(1);
          process.stdout.write([...ports][0]);
        } catch {
          process.exit(1);
        }
      });
    '
}

current_caddy_backend_port() {
  local persisted running
  persisted="$(caddy_backend_port)" || return 1
  running="$(running_caddy_backend_port)" || return 1
  if [[ "$persisted" != "$running" ]]; then
    echo "ERROR: persisted Caddy backend 127.0.0.1:${persisted} differs from the running backend 127.0.0.1:${running}." >&2
    return 1
  fi
  printf '%s\n' "$running"
}

probe_caddy_public_route() {
  local health page
  health="$(
    curl -fsS --max-time 10 --header "Host: ${CADDY_PUBLIC_HOST}" \
      "http://${HOST}:${PORT}/api/health" 2>/dev/null
  )" || return 1
  printf '%s' "$health" |
    node -e '
      let data = "";
      process.stdin.on("data", (chunk) => (data += chunk));
      process.stdin.on("end", () => {
        try {
          if (JSON.parse(data).status !== "ok") process.exit(1);
        } catch {
          process.exit(1);
        }
      });
    ' || return 1
  page="$(
    curl -fsS --max-time 10 --header "Host: ${CADDY_PUBLIC_HOST}" \
      "http://${HOST}:${PORT}/" 2>/dev/null
  )" || return 1
  [[ -n "$page" ]]
}

# Caddy, not container age or lexical slot order, decides which running slot is
# live. Both containers legitimately coexist during a drain; after an interrupted
# drain they can still coexist on the next deploy. A mismatch is ambiguous, so it
# aborts without deleting either container.
active_slot() {
  local backend_port="${1:-}" blue_running=0 green_running=0
  if [[ -z "$backend_port" ]] && ! backend_port="$(current_caddy_backend_port)"; then
    echo "ERROR: cannot confirm Caddy's persisted and running backend." >&2
    return 1
  fi

  container_running blue && blue_running=1
  container_running green && green_running=1

  case "$backend_port" in
    "$BLUE_PORT")
      if ((blue_running == 0)); then
        echo "ERROR: Caddy points at the blue slot, but its container is not running." >&2
        return 1
      fi
      echo blue
      ;;
    "$GREEN_PORT")
      if ((green_running == 0)); then
        echo "ERROR: Caddy points at the green slot, but its container is not running." >&2
        return 1
      fi
      echo green
      ;;
    *)
      if ((blue_running != 0 || green_running != 0)); then
        echo "ERROR: Caddy points at 127.0.0.1:${backend_port}, but release containers are also running; refusing an ambiguous slot cleanup." >&2
        return 1
      fi
      echo ""
      ;;
  esac
}

preflight_release_target() {
  local backend_port
  if ! backend_port="$(current_caddy_backend_port)"; then
    echo "ERROR: Caddy's persisted and running backends must agree before migrations or services are changed." >&2
    return 1
  fi
  if ! active_slot "$backend_port" >/dev/null; then
    echo "ERROR: Caddy's live release target is not safe to deploy against; migrations and services are unchanged." >&2
    return 1
  fi
  if ! refresh_caddy_backend_config "$backend_port"; then
    echo "ERROR: Caddy could not prove the public route on its existing backend; migrations and services are unchanged." >&2
    return 1
  fi
}

idle_slot() {
  local active
  active="$(active_slot)" || return 1
  case "$active" in
    blue) echo green ;;
    *) echo blue ;;
  esac
}

write_release_state() {
  local active_sha="$1" previous_sha="$2"
  mkdir -p "$(dirname "$STATE_FILE")" 2>/dev/null || return 0
  {
    echo "ACTIVE_TAG=$active_sha"
    echo "PREVIOUS_TAG=$previous_sha"
    echo "RELEASED_AT=$(date -u +%Y-%m-%dT%H:%M:%SZ)"
  } > "$STATE_FILE" 2>/dev/null || echo "NOTE: could not write $STATE_FILE; rollback will need an explicit tag." >&2
}

current_app_tag() {
  local slot="${1:-}"
  if [[ -z "$slot" ]]; then
    slot="$(active_slot)" || return 1
  fi
  [[ -n "$slot" ]] || return 0
  docker inspect --format '{{index .Config.Labels "procharts.release.tag"}}' \
    "$(app_container_name "$slot")" 2>/dev/null || true
}

release_tag_matches_checkout() {
  local source_sha
  source_sha="$(git -C "$ROOT_DIR" rev-parse HEAD 2>/dev/null)" || return 1
  [[ "$IMAGE_TAG" == "sha-${source_sha}" ]]
}

force_deploy_enabled() {
  case "${PROCHARTS_FORCE_DEPLOY:-0}" in
    1|true|yes|on) return 0 ;;
    *) return 1 ;;
  esac
}

validate_app_pull_retry_config() {
  if [[ ! "$APP_PULL_ATTEMPTS" =~ ^[1-9][0-9]*$ ]]; then
    echo "ERROR: PROCHARTS_APP_PULL_ATTEMPTS must be a positive integer." >&2
    return 1
  fi
  if [[ ! "$APP_PULL_RETRY_DELAY_SECONDS" =~ ^[0-9]+$ ]]; then
    echo "ERROR: PROCHARTS_APP_PULL_RETRY_DELAY_SECONDS must be a nonnegative integer." >&2
    return 1
  fi
}

pull_app_image() {
  local image="$1" attempt
  # Deliberately before any app slot or traffic changes: a registry outage or a
  # bad tag must fail while the current release is still serving.
  #
  # Retried like the market-data and scanner pulls. docker also queries the OCI
  # referrers API after the layers land, so a transient DNS or registry blip can
  # fail a pull whose layers all completed -- which is exactly how a deploy of
  # sha-6a41a2d3 failed with an i/o timeout resolving ghcr.io.
  validate_app_pull_retry_config || return 1

  for ((attempt = 1; attempt <= APP_PULL_ATTEMPTS; attempt += 1)); do
    echo "Pulling $image (attempt ${attempt}/${APP_PULL_ATTEMPTS})..."
    if docker pull "$image"; then
      return 0
    fi
    if ((attempt < APP_PULL_ATTEMPTS)); then
      echo "App image pull failed; retrying in ${APP_PULL_RETRY_DELAY_SECONDS}s..." >&2
      sleep "$APP_PULL_RETRY_DELAY_SECONDS"
    fi
  done

  return 1
}

# pm2 inherited the whole sourced environment; a container only receives what it
# is explicitly given, so a hand-maintained --env allowlist would silently drop
# anything added to $ENV_FILE later. Re-emit every run-time key the file defines,
# using the value bash already parsed (so quoting behaves exactly as it did under
# pm2), and nothing else from the runner environment — which also holds the
# Actions token. The one exception is the build-time Supabase rewrite target:
# Docker bakes that into both routes-manifest.json and the image environment, so
# a legacy value in $ENV_FILE must not override only the readiness side at run time.
render_container_env_file() {
  local out="$1" warn_ignored="${2:-true}" key
  : > "$out"
  chmod 600 "$out"
  [[ -f "$ENV_FILE" ]] || return 0

  while IFS= read -r key; do
    [[ -n "$key" ]] || continue
    if [[ "$key" == "PROCHARTS_SUPABASE_PROXY_TARGET" ]]; then
      if [[ "$warn_ignored" == "true" ]]; then
        echo "Ignoring PROCHARTS_SUPABASE_PROXY_TARGET from $ENV_FILE; the app image owns this build-time value." >&2
      fi
      continue
    fi
    printf '%s=%s\n' "$key" "${!key-}" >> "$out"
  done < <(sed -nE 's/^[[:space:]]*(export[[:space:]]+)?([A-Za-z_][A-Za-z0-9_]*)=.*/\2/p' "$ENV_FILE" | sort -u)
}

rendered_env_has_nonempty_value() {
  local rendered_env="$1" line key
  shift

  while IFS= read -r line; do
    for key in "$@"; do
      [[ "$line" == "$key="?* ]] && return 0
    done
  done < "$rendered_env"
  return 1
}

# Auth is required product traffic, and Kong's health route requires the same
# browser-safe key the app sends on normal Supabase requests. Validate the exact
# environment that Docker can receive—not inherited runner variables—before
# migrations or service images move. Configured values are never printed.
validate_runtime_supabase_config() (
  local rendered_env valid=0
  rendered_env="$(mktemp)"
  trap 'rm -f "$rendered_env"' EXIT
  render_container_env_file "$rendered_env" false

  if ! rendered_env_has_nonempty_value \
    "$rendered_env" SUPABASE_PUBLIC_URL NEXT_PUBLIC_SUPABASE_URL; then
    echo "ERROR: $ENV_FILE must define SUPABASE_PUBLIC_URL or NEXT_PUBLIC_SUPABASE_URL." >&2
    valid=1
  fi
  if ! rendered_env_has_nonempty_value \
    "$rendered_env" \
    SUPABASE_PUBLISHABLE_KEY \
    NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY \
    NEXT_PUBLIC_SUPABASE_ANON_KEY; then
    echo "ERROR: $ENV_FILE must define a Supabase publishable or anon key." >&2
    valid=1
  fi
  return "$valid"
)

start_app_container() {
  local slot="$1" image="$2" tag="$3" port env_file admin_supabase_url
  admin_supabase_url=""
  port="$(slot_port "$slot")"
  env_file="$(mktemp)"
  # shellcheck disable=SC2064
  trap "rm -f '$env_file'" RETURN

  render_container_env_file "$env_file"

  # Host-oriented addresses in app.env are not reliable from a container. The
  # app already shares Kong's Docker network, so keep every server-only request
  # on the same explicit in-network endpoint as the image's frozen rewrites.
  if rendered_env_has_nonempty_value "$env_file" SUPABASE_URL; then
    admin_supabase_url="${PROCHARTS_SUPABASE_CONTAINER_URL:-http://kong:8000}"
  fi

  docker rm -f "$(app_container_name "$slot")" >/dev/null 2>&1 || true

  # After removing our own container the slot port must be free. Anything still
  # holding it is a foreign process — most likely a pm2 app parked there during
  # the migration — and `docker run` would fail with a bind error that does not
  # say so.
  if command -v ss >/dev/null 2>&1 && ss -ltn "sport = :${port}" 2>/dev/null | grep -q LISTEN; then
    echo "ERROR: 127.0.0.1:${port} is the $slot slot but something else is listening on it." >&2
    ss -ltnp "sport = :${port}" >&2 2>/dev/null || true
    echo "Move that process off ${port}; the slot ports belong to the release containers." >&2
    return 1
  fi

  echo "Starting $slot slot on 127.0.0.1:${port}..."
  # The explicit --env flags come after --env-file and therefore win: these are
  # the values this deploy computed for the container network, and they must
  # override whatever $ENV_FILE said for the old loopback deployment.
  #
  # NEXT_PUBLIC_* are passed for the SERVER-side reads only (admin, indicators,
  # user-tracking). The browser bundle already had them inlined at build time;
  # setting them here cannot change what the client sees.
  docker run --detach \
    --name "$(app_container_name "$slot")" \
    --restart unless-stopped \
    --network "$SUPABASE_NETWORK" \
    --add-host host.docker.internal:host-gateway \
    --label "procharts.release.tag=${tag}" \
    --publish "127.0.0.1:${port}:3000" \
    --env-file "$env_file" \
    --env "SUPABASE_URL=${admin_supabase_url}" \
    --env "MARKET_DATA_URL=${MARKET_DATA_URL:-}" \
    --env "SCANNER_URL=${SCANNER_URL:-}" \
    --env "REDIS_URL=${REDIS_URL:-}" \
    --env "OBSERVABILITY_URL=${OBSERVABILITY_URL:-http://observability:8096}" \
    --env "BACKTESTER_TRUSTED_CLIENT_IP_HEADER=${BACKTESTER_TRUSTED_CLIENT_IP_HEADER:-}" \
    --env "PROCHARTS_PUBLIC_ORIGIN=https://${CADDY_PUBLIC_HOST}" \
    "$image"
}

# The gate. Readiness must pass APP_READY_CONSECUTIVE times in a row, because
# Next answers 200 while still lazily compiling and a single probe can promote a
# container that cannot yet serve a real page. The SHA check proves the probe is
# talking to the new container rather than something left over on that port.
gate_app_container() {
  local slot="$1" expected_tag="$2" port streak=0 attempt reported_sha
  port="$(slot_port "$slot")"

  for ((attempt = 1; attempt <= APP_READY_ATTEMPTS; attempt += 1)); do
    if curl -fsS --max-time 5 "http://127.0.0.1:${port}/api/ready" >/dev/null 2>&1; then
      reported_sha="$(
        curl -fsS --max-time 5 "http://127.0.0.1:${port}/api/health" 2>/dev/null |
          node -e 'let d="";process.stdin.on("data",c=>d+=c).on("end",()=>{try{process.stdout.write(String(JSON.parse(d).sha??""))}catch{}})' 2>/dev/null || true
      )"
      if [[ -n "$expected_tag" && "$expected_tag" != "sha-${reported_sha}" && "$expected_tag" != "$reported_sha" ]]; then
        echo "Readiness passed but /api/health reports '${reported_sha}', expected '${expected_tag}'." >&2
        streak=0
      else
        streak=$((streak + 1))
        if ((streak >= APP_READY_CONSECUTIVE)); then
          if ! market_data_deploy_disabled && [[ -n "${MARKET_DATA_URL:-}" ]]; then
            gate_stock_candles "http://127.0.0.1:${port}" || return 1
          fi
          # The scan runs here and not in probe_deployed_app: the public probe is
          # re-run on every cutover attempt and again after the drain, and a full
          # scan behind its own retry ladder would multiply through both. Refusing
          # the candidate before the flip is also the cheaper failure -- the old
          # container is still live, so there is nothing to roll back.
          if ! scanner_deploy_disabled && [[ -n "${SCANNER_URL:-}" ]]; then
            gate_scanner_scan "http://127.0.0.1:${port}" || return 1
          fi
          echo "Slot $slot passed readiness ${streak}x at 127.0.0.1:${port}."
          return 0
        fi
      fi
    else
      streak=0
    fi
    sleep "$HEALTH_RETRY_DELAY_SECONDS"
  done

  return 1
}

dump_app_diagnostics() {
  local slot="$1"
  echo "--- app container ($slot) readiness ---" >&2
  curl -sS --max-time 5 "http://127.0.0.1:$(slot_port "$slot")/api/ready" >&2 || true
  echo >&2
  echo "--- app container ($slot) logs ---" >&2
  docker logs --tail=120 "$(app_container_name "$slot")" >&2 || true
}

render_caddy_backend_config() {
  local port="$1" destination="$2"
  [[ -f "$CADDYFILE_TEMPLATE" ]] || {
    echo "ERROR: missing Caddy template at $CADDYFILE_TEMPLATE." >&2
    return 1
  }
  sed "s/__ACTIVE_PORT__/${port}/g" "$CADDYFILE_TEMPLATE" > "$destination" || {
    echo "ERROR: could not render the Caddy candidate config." >&2
    return 1
  }
  # `caddy validate` provisions log writers as the runner user and would fail on
  # Caddy's own /var/log/caddy file. Adapt is the side-effect-free syntax check;
  # the running Caddy process performs full provisioning validation on reload.
  caddy adapt --config "$destination" --adapter caddyfile >/dev/null || {
    echo "ERROR: Caddy rejected the candidate config; the active config is unchanged." >&2
    return 1
  }
}

restore_caddy_config_snapshot() {
  local snapshot="$1" expected_port="$2" persisted_port="" live_port=""
  [[ -f "$snapshot" ]] || return 1
  caddy adapt --config "$snapshot" --adapter caddyfile >/dev/null || {
    echo "ERROR: Caddy rejected the preserved pre-cutover config." >&2
    return 1
  }
  cp "$snapshot" "$CADDYFILE" || {
    echo "ERROR: could not restore the preserved Caddyfile." >&2
    return 1
  }
  caddy reload --config "$CADDYFILE" --adapter caddyfile --address "$CADDY_ADMIN" || {
    echo "ERROR: Caddy did not confirm the preserved config." >&2
    return 1
  }
  persisted_port="$(caddy_backend_port)" || return 1
  live_port="$(running_caddy_backend_port)" || return 1
  if [[ "$persisted_port" != "$expected_port" || "$live_port" != "$expected_port" ]]; then
    echo "ERROR: the restored Caddyfile and live backend do not agree on 127.0.0.1:${expected_port}." >&2
    return 1
  fi
}

# Before any migration or service mutation, render the current backend through
# today's template and prove it with the Host header preserved by cloudflared.
# This safely upgrades older same-backend configs such as a Host-specific site
# label, while preserving the exact prior file if reload or the public probe fails.
refresh_caddy_backend_config() (
  local port="$1" candidate previous confirmed_port=""
  candidate="$(mktemp)"
  previous="$(mktemp)"
  trap 'rm -f "$candidate" "$previous"' EXIT

  cp "$CADDYFILE" "$previous" || {
    echo "ERROR: could not preserve the active Caddy config before its preflight refresh." >&2
    return 1
  }
  render_caddy_backend_config "$port" "$candidate" || return 1

  # Avoid an unnecessary reload when disk and live routing already answer the
  # production Host. If either semantic check is stale, reload the same backend.
  if cmp -s "$candidate" "$CADDYFILE" && probe_caddy_public_route; then
    return 0
  fi

  if cp "$candidate" "$CADDYFILE" &&
    caddy reload --config "$CADDYFILE" --adapter caddyfile --address "$CADDY_ADMIN"; then
    confirmed_port="$(current_caddy_backend_port 2>/dev/null || true)"
    if [[ "$confirmed_port" == "$port" ]] && probe_caddy_public_route; then
      echo "Caddy's public route is healthy on the existing backend (127.0.0.1:${port})."
      return 0
    fi
  fi

  echo "ERROR: the refreshed Caddy config did not pass its public route check; restoring the exact prior config." >&2
  if restore_caddy_config_snapshot "$previous" "$port"; then
    echo "The prior Caddy config was restored." >&2
  else
    echo "ERROR: the prior Caddy config could not be confirmed; no release container was touched." >&2
  fi
  return 1
)

# Render and apply one Caddy backend while keeping the prior persistent and
# running config recoverable. Return 1 when the prior backend was confirmed
# restored (the candidate container is safe to remove), or 2 when Caddy's live
# state could not be confirmed (both candidate and prior backend must stay up).
apply_caddy_backend() (
  local port="$1" description="$2" candidate previous

  if [[ ! -f "$CADDYFILE" ]]; then
    echo "ERROR: missing active Caddy config at $CADDYFILE." >&2
    return 1
  fi

  candidate="$(mktemp)"
  previous="$(mktemp)"
  trap 'rm -f "$candidate" "$previous"' EXIT

  cp "$CADDYFILE" "$previous" || {
    echo "ERROR: could not preserve the active Caddy config before cutover." >&2
    return 1
  }
  render_caddy_backend_config "$port" "$candidate" || return 1

  if ! cp "$candidate" "$CADDYFILE"; then
    echo "ERROR: cannot write $CADDYFILE. It must be writable by the runner user." >&2
    if cp "$previous" "$CADDYFILE"; then
      return 1
    fi
    echo "ERROR: could not restore the persistent Caddy config; keeping both backends running." >&2
    return 2
  fi

  echo "Pointing Caddy at $description (127.0.0.1:${port})..."
  if caddy reload --config "$CADDYFILE" --adapter caddyfile --address "$CADDY_ADMIN"; then
    return 0
  fi

  echo "ERROR: Caddy did not confirm the new config; restoring the prior backend." >&2
  if cp "$previous" "$CADDYFILE" &&
    caddy reload --config "$CADDYFILE" --adapter caddyfile --address "$CADDY_ADMIN"; then
    echo "The prior Caddy backend was restored." >&2
    return 1
  fi

  echo "ERROR: Caddy failback could not be confirmed; keeping both backends running." >&2
  return 2
)

# Point Caddy at the slot that just passed its gate. Caddy's reload is graceful:
# in-flight requests finish against the old configuration.
flip_traffic() {
  local slot="$1"
  apply_caddy_backend "$(slot_port "$slot")" "the $slot slot"
}

validate_cutover_health_config() {
  if [[ ! "$CUTOVER_HEALTH_ATTEMPTS" =~ ^[1-9][0-9]*$ ||
    ! "$CUTOVER_HEALTH_CONSECUTIVE" =~ ^[1-9][0-9]*$ ]] ||
    ((CUTOVER_HEALTH_CONSECUTIVE > CUTOVER_HEALTH_ATTEMPTS)); then
    echo "ERROR: cutover health attempts and consecutive checks must be positive integers, with consecutive checks no greater than attempts." >&2
    return 1
  fi
}

gate_cutover_through_caddy() {
  local required_consecutive="${1:-1}" consecutive=0 attempt reported_sha
  for ((attempt = 1; attempt <= CUTOVER_HEALTH_ATTEMPTS; attempt += 1)); do
    reported_sha="$(
      curl -fsS --max-time 5 --header "Host: ${CADDY_PUBLIC_HOST}" \
        "http://${HOST}:${PORT}/api/health" 2>/dev/null |
        node -e 'let d="";process.stdin.on("data",c=>d+=c).on("end",()=>{try{process.stdout.write(String(JSON.parse(d).sha??""))}catch{}})' 2>/dev/null || true
    )"
    # The two halves are judged apart so the message can name the one that failed.
    # Printing the sha pair whatever went wrong read as a mismatch on 2026-09-15
    # when the sha agreed and it was the candle read behind it that failed -- and
    # the pair differs only by the `sha-` prefix the comparison already allows,
    # so it looked like a bug that was never there.
    local served=0 sha_matches=0
    probe_deployed_app && served=1
    if [[ -n "$reported_sha" ]] &&
      { [[ "$IMAGE_TAG" == "sha-${reported_sha}" ]] || [[ "$IMAGE_TAG" == "$reported_sha" ]]; }; then
      sha_matches=1
    fi
    if ((served == 1 && sha_matches == 1)); then
      consecutive=$((consecutive + 1))
      if ((consecutive >= required_consecutive)); then
        echo "Cutover passed ${consecutive} consecutive end-to-end checks through Caddy."
        return 0
      fi
    else
      consecutive=0
      if ((sha_matches == 0)); then
        if [[ -n "$reported_sha" ]]; then
          echo "Public Caddy check failed: serving '${reported_sha}', expected '${IMAGE_TAG}'." >&2
        fi
      else
        echo "Public Caddy check failed: ${IMAGE_TAG} is being served, but it could not answer the probe." >&2
      fi
    fi
    sleep "$HEALTH_RETRY_DELAY_SECONDS"
  done
  return 1
}

cleanup_legacy_pm2() {
  command -v pm2 >/dev/null 2>&1 || return 0

  local process_name changed=0
  for process_name in "$APP_NAME" "$LEGACY_APP_NAME"; do
    if pm2 describe "$process_name" >/dev/null 2>&1; then
      echo "Removing the legacy pm2 process $process_name; the app now runs as a container behind Caddy."
      pm2 delete "$process_name" || true
      changed=1
    fi
  done
  if ((changed != 0)); then
    pm2 save || true
  fi
}

# Called only after the drain window and final public gates have passed.
stop_app_slot() {
  local slot="$1"
  container_running "$slot" || return 0

  docker rm -f "$(app_container_name "$slot")" >/dev/null 2>&1 || true
  echo "Stopped the $slot slot."
}

# Housekeeping only. Every step is tolerated failing: the release already
# succeeded by the time this runs, and `set -o pipefail` would otherwise let an
# empty `docker images` listing report a successful deploy as a failure.
prune_old_image_tags() {
  local repository="$1" keep="$IMAGE_RETENTION" stale_tags
  stale_tags="$(
    docker images "$repository" --format '{{.Tag}}\t{{.CreatedAt}}' 2>/dev/null |
      grep -v '^latest' |
      sort -k2 -r |
      tail -n "+$((keep + 1))" |
      awk '{print $1}' || true
  )"

  local stale_tag
  while read -r stale_tag; do
    [[ -n "$stale_tag" ]] || continue
    docker rmi "${repository}:${stale_tag}" >/dev/null 2>&1 || true
  done <<< "$stale_tags"

  return 0
}

prune_old_release_images() {
  local repository
  for repository in \
    "$APP_IMAGE_REPO" \
    "$MARKET_DATA_IMAGE_REPO" \
    "$SCANNER_IMAGE_REPO" \
    "$DATA_QUALITY_IMAGE_REPO" \
    "$ALERTS_IMAGE_REPO" \
    "$PYTHON_RUNNER_IMAGE_REPO"; do
    prune_old_image_tags "$repository"
  done
}

# The whole release, in the only order that keeps the site up: pull, start the
# idle slot, gate it, and only then move traffic. Every failure before the flip
# leaves the current release untouched and serving.
deploy_app_blue_green() {
  validate_cutover_health_config || return 1
  if [[ -z "$IMAGE_TAG" ]]; then
    echo "ERROR: PROCHARTS_IMAGE_TAG is required; the VM no longer builds the app." >&2
    return 1
  fi

  local image="${APP_IMAGE_REPO}:${IMAGE_TAG}"
  local target previous previous_tag="" previous_backend_port flip_status cutover_snapshot=""
  if ! previous_backend_port="$(current_caddy_backend_port)"; then
    echo "ERROR: cannot confirm Caddy's current backend; no release container was touched." >&2
    return 1
  fi
  if ! previous="$(active_slot "$previous_backend_port")"; then
    return 1
  fi
  case "$previous" in
    blue) target=green ;;
    *) target=blue ;;
  esac
  if [[ -n "$previous" ]]; then
    previous_tag="$(current_app_tag "$previous")"
  fi

  pull_app_image "$image" || {
    echo "ERROR: could not pull $image; the running release is untouched." >&2
    return 1
  }

  start_app_container "$target" "$image" "$IMAGE_TAG" || {
    echo "ERROR: could not start the $target slot; the running release is untouched." >&2
    return 1
  }

  if ! gate_app_container "$target" "$IMAGE_TAG"; then
    echo "ERROR: the $target slot failed its readiness gate. Traffic was never moved." >&2
    dump_app_diagnostics "$target"
    docker rm -f "$(app_container_name "$target")" >/dev/null 2>&1 || true
    return 1
  fi

  cutover_snapshot="$(mktemp)" || {
    echo "ERROR: could not allocate a pre-cutover Caddy snapshot; traffic was never moved." >&2
    docker rm -f "$(app_container_name "$target")" >/dev/null 2>&1 || true
    return 1
  }
  if ! cp "$CADDYFILE" "$cutover_snapshot"; then
    echo "ERROR: could not preserve the exact pre-cutover Caddyfile; traffic was never moved." >&2
    rm -f "$cutover_snapshot"
    docker rm -f "$(app_container_name "$target")" >/dev/null 2>&1 || true
    return 1
  fi

  if flip_traffic "$target"; then
    :
  else
    flip_status=$?
    echo "ERROR: could not confirm traffic on the $target slot." >&2
    if ((flip_status == 1)); then
      if [[ "$(current_caddy_backend_port 2>/dev/null || true)" == "$previous_backend_port" ]] &&
        probe_caddy_public_route; then
        echo "The exact prior Caddy config and public route are confirmed; removing the failed target." >&2
        docker rm -f "$(app_container_name "$target")" >/dev/null 2>&1 || true
      else
        echo "The prior public route could not be confirmed; leaving both backends running for recovery." >&2
      fi
    else
      echo "Caddy's live backend is ambiguous; leaving both containers running for recovery." >&2
    fi
    rm -f "$cutover_snapshot"
    return 1
  fi

  # Initial success cannot retire the fallback: shared services may fail only
  # after receiving public traffic. Keep the exact config and old app through
  # the drain, then require repeated complete probes before committing release.
  if gate_cutover_through_caddy &&
    sleep "$DRAIN_SECONDS" &&
    gate_cutover_through_caddy "$CUTOVER_HEALTH_CONSECUTIVE"; then
    :
  else
    echo "ERROR: the $target slot failed its end-to-end check through Caddy; restoring the exact pre-cutover config." >&2
    if restore_caddy_config_snapshot "$cutover_snapshot" "$previous_backend_port" &&
      probe_caddy_public_route; then
      echo "The exact prior config and public route were restored; removing the failed target." >&2
      docker rm -f "$(app_container_name "$target")" >/dev/null 2>&1 || true
    else
      echo "Failback could not be confirmed; leaving the target and prior backend running." >&2
    fi
    rm -f "$cutover_snapshot"
    return 1
  fi

  rm -f "$cutover_snapshot"

  write_release_state "$IMAGE_TAG" "${previous_tag:-}"
  # On the first release Caddy's prior backend is the temporary pm2 process on
  # port 3003. It is deliberately retired only after the public Caddy path has
  # proved the new container; until then it remains the failback target.
  cleanup_legacy_pm2

  if [[ -n "$previous" && "$previous" != "$target" ]]; then
    stop_app_slot "$previous"
  fi

  prune_old_release_images
  echo "Released ${IMAGE_TAG} on the $target slot."
}

# Keep the Compose invocation identical for start and failure diagnostics.
market_data_compose_with_images() {
  local market_data_image="$1" python_runner_image="$2"
  shift 2
  local runtime_dir="${PROCHARTING_SUPABASE_RUNTIME_DIR:-/home/ooo/procharts-supabase/runtime}"

  MARKET_DATA_PORT="$MARKET_DATA_PORT" \
    MARKET_DATA_IMAGE="$market_data_image" \
    PYTHON_RUNNER_IMAGE="$python_runner_image" \
    docker compose \
    --env-file "$runtime_dir/.env" \
    -f "$MARKET_DATA_COMPOSE" \
    "$@"
}

# Keep the Compose invocation identical for start and failure diagnostics.
market_data_compose() {
  market_data_compose_with_images \
    "${MARKET_DATA_IMAGE_REPO}:${IMAGE_TAG}" \
    "${PYTHON_RUNNER_IMAGE_REPO}:${IMAGE_TAG}" \
    "$@"
}

scanner_compose_with_image() {
  local scanner_image="$1"
  shift
  local runtime_dir="${PROCHARTING_SUPABASE_RUNTIME_DIR:-/home/ooo/procharts-supabase/runtime}"

  SCANNER_PORT="$SCANNER_PORT" \
    SCANNER_IMAGE="$scanner_image" \
    docker compose \
    --env-file "$runtime_dir/.env" \
    -f "$SCANNER_COMPOSE" \
    "$@"
}

scanner_compose() {
  scanner_compose_with_image "${SCANNER_IMAGE_REPO}:${IMAGE_TAG}" "$@"
}

data_quality_compose_with_image() {
  local data_quality_image="$1"
  shift
  local runtime_dir="${PROCHARTING_SUPABASE_RUNTIME_DIR:-/home/ooo/procharts-supabase/runtime}"

  DATA_QUALITY_PORT="$DATA_QUALITY_PORT" \
    DATA_QUALITY_IMAGE="$data_quality_image" \
    docker compose \
    --env-file "$runtime_dir/.env" \
    -f "$DATA_QUALITY_COMPOSE" \
    "$@"
}

data_quality_compose() {
  data_quality_compose_with_image "${DATA_QUALITY_IMAGE_REPO}:${IMAGE_TAG}" "$@"
}

redis_compose() {
  docker compose -f "$REDIS_COMPOSE" "$@"
}

dump_redis_diagnostics() {
  echo "--- redis compose ps ---" >&2
  redis_compose ps --all >&2 || true
  echo "--- redis logs ---" >&2
  redis_compose logs --tail=120 redis >&2 || true
}

# Redis has to answer before the new app slot starts. With REDIS_URL set, the app's admission
# and admin login fail closed without Redis, and /api/ready does not probe it, so no later gate
# would notice. --wait returns once its `redis-cli ping` healthcheck passes.
#
# `up` leaves an unchanged container running, so its rate windows, leases and lockouts survive
# deploys, rollbacks and recovery. A changed definition is recreated in place, under a live slot
# that already uses it: Compose removes the old container before the new one is healthy, so the
# state is lost and the live slot's admission fails closed until the new Redis answers. Nothing
# can restore the previous definition automatically, because rollbacks run this checkout's
# compose file too, so a failure then says what to do instead of claiming nothing changed.
deploy_redis_service() {
  if redis_deploy_disabled; then
    echo "Redis deploy disabled by PROCHARTS_REDIS_DEPLOY; REDIS_URL stays as configured."
    return 0
  fi
  if ! redis_deploy_possible; then
    echo "Redis deploy skipped: Docker Compose or the Supabase runtime is unavailable."
    return 0
  fi

  local running_container
  running_container="$(running_compose_container redis redis_compose)"
  if [[ -n "$running_container" &&
    "$(container_compose_hash "$running_container")" != "$(compose_service_hash redis redis_compose)" ]]; then
    echo "WARNING: the Redis definition changed. Recreating Redis empties its rate windows, leases and lockouts, and the live slot's admission answers 503 until the new Redis is healthy." >&2
  fi

  echo "Starting Redis..."
  if ! redis_compose up -d --pull missing --wait --wait-timeout "$REDIS_WAIT_TIMEOUT_SECONDS"; then
    if [[ -n "$running_container" ]]; then
      echo "ERROR: Redis did not become healthy. The live slot uses this Redis, so its admission and admin login are failing closed now. Restore Redis by reverting infra/redis and redeploying, or by setting PROCHARTS_REDIS_DEPLOY=off with no REDIS_URL in $ENV_FILE and redeploying." >&2
    else
      echo "ERROR: Redis did not become healthy; the live release does not use it yet and is unchanged." >&2
    fi
    dump_redis_diagnostics
    return 1
  fi
  echo "Redis healthy."
}

compose_service_hash() {
  local service="$1"
  shift
  "$@" config --hash "$service" 2>/dev/null | awk -v service="$service" '
    $1 == service { print $2; found = 1 }
    END { if (!found) exit 1 }
  '
}

running_compose_container() {
  local service="$1"
  shift
  "$@" ps --status running -q "$service" 2>/dev/null | head -n 1
}

container_image_reference() {
  docker inspect --format '{{.Config.Image}}' "$1" 2>/dev/null
}

container_compose_hash() {
  docker inspect --format '{{index .Config.Labels "com.docker.compose.config-hash"}}' "$1" 2>/dev/null
}

image_release_signature() {
  docker image inspect "$1" 2>/dev/null | node -e '
    const { createHash } = require("node:crypto");
    let input = "";
    process.stdin.on("data", (chunk) => { input += chunk; });
    process.stdin.on("end", () => {
      const image = JSON.parse(input)[0];
      const config = image.Config ?? {};
      const labels = { ...(config.Labels ?? {}) };
      delete labels["org.opencontainers.image.revision"];
      const signature = {
        architecture: image.Architecture,
        os: image.Os,
        rootfs: image.RootFS?.Layers ?? [],
        config: {
          env: config.Env ?? [],
          entrypoint: config.Entrypoint ?? [],
          cmd: config.Cmd ?? [],
          user: config.User ?? "",
          workingDir: config.WorkingDir ?? "",
          exposedPorts: config.ExposedPorts ?? {},
          healthcheck: config.Healthcheck ?? null,
          volumes: config.Volumes ?? {},
          stopSignal: config.StopSignal ?? "",
          shell: config.Shell ?? [],
          labels,
        },
      };
      process.stdout.write(createHash("sha256").update(JSON.stringify(signature)).digest("hex"));
    });
  '
}

container_image_matches_image() {
  local container="$1" target_image="$2" running_image_id
  local running_signature target_signature
  running_image_id="$(docker inspect --format '{{.Image}}' "$container" 2>/dev/null)" || return 1
  [[ -n "$running_image_id" ]] || return 1
  running_signature="$(image_release_signature "$running_image_id")" || return 1
  target_signature="$(image_release_signature "$target_image")" || return 1
  [[ -n "$running_signature" && "$running_signature" == "$target_signature" ]]
}

market_data_stack_matches_release() {
  release_tag_matches_checkout || return 1

  local market_container python_container market_current_image python_current_image
  local market_current_hash python_current_hash market_expected_hash python_expected_hash
  local market_target_image="${MARKET_DATA_IMAGE_REPO}:${IMAGE_TAG}"
  local python_target_image="${PYTHON_RUNNER_IMAGE_REPO}:${IMAGE_TAG}"

  market_container="$(running_compose_container market-data market_data_compose)"
  python_container="$(running_compose_container python-runner market_data_compose)"
  [[ -n "$market_container" && -n "$python_container" ]] || return 1

  market_current_image="$(container_image_reference "$market_container")"
  python_current_image="$(container_image_reference "$python_container")"
  [[ -n "$market_current_image" && -n "$python_current_image" ]] || return 1

  market_current_hash="$(container_compose_hash "$market_container")"
  python_current_hash="$(container_compose_hash "$python_container")"
  market_expected_hash="$(
    compose_service_hash market-data market_data_compose_with_images \
      "$market_current_image" "$python_current_image"
  )"
  python_expected_hash="$(
    compose_service_hash python-runner market_data_compose_with_images \
      "$market_current_image" "$python_current_image"
  )"

  [[ -n "$market_current_hash" && "$market_current_hash" == "$market_expected_hash" ]] || return 1
  [[ -n "$python_current_hash" && "$python_current_hash" == "$python_expected_hash" ]] || return 1
  container_image_matches_image "$market_container" "$market_target_image" || return 1
  container_image_matches_image "$python_container" "$python_target_image"
}

scanner_stack_matches_release() {
  release_tag_matches_checkout || return 1

  local scanner_container scanner_current_image scanner_current_hash scanner_expected_hash
  local scanner_target_image="${SCANNER_IMAGE_REPO}:${IMAGE_TAG}"

  scanner_container="$(running_compose_container scanner scanner_compose)"
  [[ -n "$scanner_container" ]] || return 1
  scanner_current_image="$(container_image_reference "$scanner_container")"
  [[ -n "$scanner_current_image" ]] || return 1

  scanner_current_hash="$(container_compose_hash "$scanner_container")"
  scanner_expected_hash="$(
    compose_service_hash scanner scanner_compose_with_image "$scanner_current_image"
  )"
  [[ -n "$scanner_current_hash" && "$scanner_current_hash" == "$scanner_expected_hash" ]] || return 1
  container_image_matches_image "$scanner_container" "$scanner_target_image"
}

dump_scanner_diagnostics() {
  echo "--- scanner compose ps ---" >&2
  scanner_compose ps >&2 || true
  echo "--- scanner logs ---" >&2
  scanner_compose logs --tail=120 scanner >&2 || true
}

# Pulled, never built: the VM no longer compiles anything, so a registry blip
# fails the deploy before the running service is touched.
pull_scanner_image() {
  local attempt
  for ((attempt = 1; attempt <= SCANNER_BUILD_ATTEMPTS; attempt += 1)); do
    if scanner_compose pull; then
      return 0
    fi
    echo "Scanner image pull attempt ${attempt}/${SCANNER_BUILD_ATTEMPTS} failed." >&2
    if (( attempt < SCANNER_BUILD_ATTEMPTS )); then
      sleep "$SCANNER_BUILD_RETRY_DELAY_SECONDS"
    fi
  done
  return 1
}

# Health alone would pass while the snapshot is still empty, so readiness also
# requires the engine to report coverage it could actually answer a scan from.
# Readiness is "can this process serve", which is what /health answers: leadership won and the
# database reachable. It deliberately does NOT ask /coverage. That endpoint runs four aggregates
# over the snapshot to answer "how much of the market is described", which is a data question, not
# a liveness one -- and under a draining refresh queue those reads take tens of seconds while
# /health still answers in milliseconds. Probing it here fails the deploy on load rather than on
# brokenness, and the retries make it worse: curl abandons the request at
# SHARED_HEALTH_TIMEOUT_SECONDS but the server keeps it alive holding a pool connection, so each
# attempt starves the next until /health starts failing too. The data question already has a better
# gate -- gate_scanner_scan runs a real GET /api/scanner pre-cutover and separates slow from broken.
probe_scanner_service() {
  curl -fsS --max-time "$SHARED_HEALTH_TIMEOUT_SECONDS" \
    "http://127.0.0.1:${SCANNER_PORT}/health" >/dev/null || return 1
  return 0
}

deploy_scanner_service() {
  if scanner_deploy_disabled; then
    echo "Skipping scanner deployment (PROCHARTS_SCANNER_DEPLOY=${PROCHARTS_SCANNER_DEPLOY:-auto})."
    return 0
  fi
  if ! scanner_deploy_possible; then
    echo "ERROR: scanner deployment prerequisites are unavailable." >&2
    return 1
  fi

  echo "Deploying scanner engine (port ${SCANNER_PORT})..."
  if ! pull_scanner_image; then
    echo "ERROR: scanner image pull failed after ${SCANNER_BUILD_ATTEMPTS} attempts." >&2
    dump_scanner_diagnostics
    return 1
  fi
  if ! force_deploy_enabled &&
    [[ "${PROCHARTS_SCANNER_DEPLOY:-auto}" == "auto" ]] &&
    scanner_stack_matches_release; then
    if probe_scanner_service; then
      echo "Scanner image and runtime configuration unchanged; reusing healthy service at http://127.0.0.1:${SCANNER_PORT}/"
      return 0
    fi
    echo "Scanner inputs are unchanged, but its health probe failed; recreating it." >&2
  fi
  # --wait blocks on the healthcheck the compose file already defines.
  SHARED_SERVICES_CHANGED=1
  if ! scanner_compose up -d --no-build --pull never --wait; then
    echo "ERROR: scanner Compose start failed." >&2
    dump_scanner_diagnostics
    return 1
  fi

  for ((attempt = 1; attempt <= SCANNER_HEALTH_ATTEMPTS; attempt += 1)); do
    if probe_scanner_service; then
      echo "Scanner engine healthy at http://127.0.0.1:${SCANNER_PORT}/"
      return 0
    fi
    sleep "$HEALTH_RETRY_DELAY_SECONDS"
  done

  echo "ERROR: scanner engine failed readiness." >&2
  dump_scanner_diagnostics
  return 1
}

data_quality_stack_matches_release() {
  release_tag_matches_checkout || return 1

  local data_quality_container data_quality_current_image data_quality_current_hash data_quality_expected_hash
  local data_quality_target_image="${DATA_QUALITY_IMAGE_REPO}:${IMAGE_TAG}"

  data_quality_container="$(running_compose_container data-quality data_quality_compose)"
  [[ -n "$data_quality_container" ]] || return 1
  data_quality_current_image="$(container_image_reference "$data_quality_container")"
  [[ -n "$data_quality_current_image" ]] || return 1

  data_quality_current_hash="$(container_compose_hash "$data_quality_container")"
  data_quality_expected_hash="$(
    compose_service_hash data-quality data_quality_compose_with_image "$data_quality_current_image"
  )"
  [[ -n "$data_quality_current_hash" && "$data_quality_current_hash" == "$data_quality_expected_hash" ]] || return 1
  container_image_matches_image "$data_quality_container" "$data_quality_target_image"
}

dump_data_quality_diagnostics() {
  echo "--- data-quality compose ps ---" >&2
  data_quality_compose ps >&2 || true
  echo "--- data-quality logs ---" >&2
  data_quality_compose logs --tail=120 data-quality >&2 || true
}

# Pulled, never built: the VM no longer compiles anything, so a registry blip
# fails the deploy before the running service is touched.
pull_data_quality_image() {
  local attempt
  for ((attempt = 1; attempt <= DATA_QUALITY_BUILD_ATTEMPTS; attempt += 1)); do
    if data_quality_compose pull; then
      return 0
    fi
    echo "Data-quality image pull attempt ${attempt}/${DATA_QUALITY_BUILD_ATTEMPTS} failed." >&2
    if (( attempt < DATA_QUALITY_BUILD_ATTEMPTS )); then
      sleep "$DATA_QUALITY_BUILD_RETRY_DELAY_SECONDS"
    fi
  done
  return 1
}

# The bounded health check verifies database access without waiting for universe coverage.
probe_data_quality_service() {
  curl -fsS --max-time "$SHARED_HEALTH_TIMEOUT_SECONDS" \
    "http://127.0.0.1:${DATA_QUALITY_PORT}/health" >/dev/null
}

deploy_data_quality_service() {
  if data_quality_deploy_disabled; then
    echo "Skipping data-quality deployment (PROCHARTS_DATA_QUALITY_DEPLOY=${PROCHARTS_DATA_QUALITY_DEPLOY:-auto})."
    return 0
  fi
  if ! data_quality_deploy_possible; then
    echo "ERROR: data-quality deployment prerequisites are unavailable." >&2
    return 1
  fi

  echo "Deploying data-quality engine (port ${DATA_QUALITY_PORT})..."
  if ! pull_data_quality_image; then
    echo "ERROR: data-quality image pull failed after ${DATA_QUALITY_BUILD_ATTEMPTS} attempts." >&2
    dump_data_quality_diagnostics
    return 1
  fi
  if ! force_deploy_enabled &&
    [[ "${PROCHARTS_DATA_QUALITY_DEPLOY:-auto}" == "auto" ]] &&
    data_quality_stack_matches_release; then
    if probe_data_quality_service; then
      echo "Data-quality image and runtime configuration unchanged; reusing healthy service at http://127.0.0.1:${DATA_QUALITY_PORT}/"
      return 0
    fi
    echo "Data-quality inputs are unchanged, but its health probe failed; recreating it." >&2
  fi
  # --wait blocks on the healthcheck the compose file already defines.
  # A release that predates this worker has no matching image to restore.
  if [[ -z "$(running_compose_container data-quality data_quality_compose)" ]]; then
    DATA_QUALITY_ADDED_THIS_DEPLOY=1
  fi
  SHARED_SERVICES_CHANGED=1
  if ! data_quality_compose up -d --no-build --pull never --wait; then
    echo "ERROR: data-quality Compose start failed." >&2
    dump_data_quality_diagnostics
    return 1
  fi

  for ((attempt = 1; attempt <= DATA_QUALITY_HEALTH_ATTEMPTS; attempt += 1)); do
    if probe_data_quality_service; then
      echo "Data-quality engine healthy at http://127.0.0.1:${DATA_QUALITY_PORT}/"
      return 0
    fi
    sleep "$HEALTH_RETRY_DELAY_SECONDS"
  done

  echo "ERROR: data-quality engine failed readiness." >&2
  dump_data_quality_diagnostics
  return 1
}

validate_universe_payload() {
  local universe_file="$ROOT_DIR/services/market-data/symbols/us-stocks.txt"
  local expected_total
  local expected_hash
  local expected_version
  expected_total="$(
    sed -nE "s/^# US-listed symbols \(Yahoo-normalized\), ([0-9]+) total$/\1/p" "$universe_file" |
      head -n 1
  )"
  if [[ ! "$expected_total" =~ ^[1-9][0-9]*$ ]]; then
    echo "The bundled backtest universe has no valid count header." >&2
    return 1
  fi
  expected_hash="$(
    node -e '
      const { createHash } = require("node:crypto");
      const { readFileSync } = require("node:fs");
      process.stdout.write(createHash("sha256").update(readFileSync(process.argv[1])).digest("hex"));
    ' "$universe_file"
  )"
  if [[ ! "$expected_hash" =~ ^[0-9a-f]{64}$ ]]; then
    echo "The bundled backtest universe has no valid content hash." >&2
    return 1
  fi
  expected_version="us-${expected_hash:0:16}"

  node -e '
    let payload;
    try {
      payload = JSON.parse(require("node:fs").readFileSync(0, "utf8"));
    } catch {
      process.exit(1);
    }
    const entries = Array.isArray(payload.items) ? payload.items : payload.symbols;
    if (payload.total !== Number(process.argv[1])) process.exit(1);
    if (!Array.isArray(entries) || entries.length < 1) process.exit(1);
    if (payload.hash !== process.argv[2]) process.exit(1);
    if (payload.version !== process.argv[3]) process.exit(1);
  ' "$expected_total" "$expected_hash" "$expected_version"
}

probe_market_data_service() {
  market_data_compose exec -T market-data node --input-type=module -e '
    const { PythonRunnerClient } = await import("./dist/services/market-data/src/python-runner.js");
    const socketPath = process.env.PYTHON_RUNNER_SOCKET_PATH;
    if (!socketPath) process.exit(1);
    const compiler = new PythonRunnerClient(
      { socketPath },
      { timeoutMs: Number(process.env.PYTHON_RUNNER_TIMEOUT_MS || 2000) },
    );
    const program = await compiler.compile(`from procharting import strategy, enter_long
strategy("Deploy readiness")
enter_long(close > open)`);
    if (program.title !== "Deploy readiness") process.exit(1);
  ' \
      >/dev/null &&
    curl -fsS --max-time "$SHARED_HEALTH_TIMEOUT_SECONDS" \
      "http://127.0.0.1:${MARKET_DATA_PORT}/health" >/dev/null &&
    curl -fsS --max-time "$SHARED_HEALTH_TIMEOUT_SECONDS" \
      "http://127.0.0.1:${MARKET_DATA_PORT}/backtests/universe?q=&offset=0&limit=1" |
      validate_universe_payload
}

dump_market_data_diagnostics() {
  echo "Market-data Compose status:" >&2
  market_data_compose ps >&2 || true
  echo "Market-data logs (last 120 lines):" >&2
  market_data_compose logs --tail=120 market-data >&2 || true
  echo "Python compiler logs (last 120 lines):" >&2
  market_data_compose logs --tail=120 python-runner >&2 || true
}

validate_market_data_build_retry_config() {
  if [[ ! "$MARKET_DATA_BUILD_ATTEMPTS" =~ ^[1-9][0-9]*$ ]]; then
    echo "ERROR: PROCHARTS_MARKET_DATA_BUILD_ATTEMPTS must be a positive integer." >&2
    return 1
  fi
  if [[ ! "$MARKET_DATA_BUILD_RETRY_DELAY_SECONDS" =~ ^[0-9]+$ ]]; then
    echo "ERROR: PROCHARTS_MARKET_DATA_BUILD_RETRY_DELAY_SECONDS must be a nonnegative integer." >&2
    return 1
  fi
}

pull_market_data_images() {
  local attempt

  for ((attempt = 1; attempt <= MARKET_DATA_BUILD_ATTEMPTS; attempt += 1)); do
    echo "Pulling market-data images (attempt ${attempt}/${MARKET_DATA_BUILD_ATTEMPTS})..."
    if market_data_compose pull; then
      return 0
    fi
    if ((attempt < MARKET_DATA_BUILD_ATTEMPTS)); then
      echo "Market-data image pull failed; retrying in ${MARKET_DATA_BUILD_RETRY_DELAY_SECONDS}s..." >&2
      sleep "$MARKET_DATA_BUILD_RETRY_DELAY_SECONDS"
    fi
  done

  return 1
}

# Probe the immutable target image before Compose can replace the active lake.
# This is a behavioral capability gate rather than a commit allowlist, so the
# known-good fix image and every compatible future image remain rollback-safe.
validate_market_data_image_cleanup_capability() {
  local image="${1:-${IMAGE_NAMESPACE}/procharting-market-data:${IMAGE_TAG}}"

  if docker run --rm --network none --read-only --cap-drop ALL \
    --entrypoint node "$image" --input-type=module -e '
      const module = await import("./dist/services/market-data/src/upstream/stocks.js");
      const time = 1_700_000_000_000;
      const candle = { time, open: 100, high: 100, low: 100, close: 100, volume: 0 };
      for (const interval of ["1m", "5m", "15m", "30m", "1h"]) {
        const filtered = module.omitYahooIntradayLiveQuote?.([candle], interval, time / 1000);
        if (!Array.isArray(filtered) || filtered.length !== 0) process.exit(1);
      }
    ' >/dev/null 2>&1; then
    return 0
  fi

  echo "ERROR: target market-data image does not prove Yahoo intraday live-quote canonicalization: $image" >&2
  echo "Refusing to replace the active lake or authorize post-market-data repairs. Use PROCHARTS_MARKET_DATA_DEPLOY=off for an app-only rollback." >&2
  return 1
}

# Starts (or rebuilds) the market-data lake container next to the Supabase
# runtime. Ordinary pre-market-data migrations run first; deferred data repairs
# wait for this canonical writer to pass readiness. Stock OHLCV and /backtester
# both require the lake, so an unhealthy service must fail before app rollout.
deploy_market_data_service() {
  if market_data_deploy_disabled; then
    echo "Skipping market-data lake deploy because PROCHARTS_MARKET_DATA_DEPLOY=${PROCHARTS_MARKET_DATA_DEPLOY}."
    return 0
  fi
  if ! validate_market_data_build_retry_config; then
    return 1
  fi
  if ! market_data_deploy_possible; then
    echo "ERROR: market-data deployment prerequisites are unavailable." >&2
    return 1
  fi

  echo "Deploying market-data lake (port ${MARKET_DATA_PORT})..."
  if ! pull_market_data_images; then
    echo "ERROR: market-data image pull failed after ${MARKET_DATA_BUILD_ATTEMPTS} attempts." >&2
    dump_market_data_diagnostics
    return 1
  fi
  if ! validate_market_data_image_cleanup_capability; then
    return 1
  fi
  if ! force_deploy_enabled &&
    [[ "${PROCHARTS_MARKET_DATA_DEPLOY:-auto}" == "auto" ]] &&
    market_data_stack_matches_release; then
    if probe_market_data_service; then
      echo "Market-data images and runtime configuration unchanged; reusing healthy services at http://127.0.0.1:${MARKET_DATA_PORT}/"
      return 0
    fi
    echo "Market-data inputs are unchanged, but its behavior probe failed; recreating the stack." >&2
  fi
  # --wait blocks on the healthchecks the compose file already defines.
  SHARED_SERVICES_CHANGED=1
  if ! market_data_compose up -d --no-build --pull never --wait; then
    echo "ERROR: market-data Compose start failed." >&2
    dump_market_data_diagnostics
    return 1
  fi

  for ((attempt = 1; attempt <= MARKET_DATA_HEALTH_ATTEMPTS; attempt += 1)); do
    if probe_market_data_service; then
      echo "Market-data lake and backtest universe healthy at http://127.0.0.1:${MARKET_DATA_PORT}/"
      return 0
    fi
    sleep "$HEALTH_RETRY_DELAY_SECONDS"
  done

  echo "ERROR: market-data lake or backtest universe failed readiness." >&2
  dump_market_data_diagnostics
  return 1
}

probe_stock_candles() {
  local origin="$1" series
  # Schema health alone misses reads blocked by adjustment work on existing history.
  for series in 'symbol=AAPL&interval=1d' 'symbol=MNST&interval=5m'; do
    if ! curl -fsS --include --max-time 20 --header "Host: ${CADDY_PUBLIC_HOST}" \
      "${origin}/api/stocks?${series}&limit=5&confirm=true" | node -e '
        let data = "";
        process.stdin.on("data", (chunk) => data += chunk).on("end", () => {
          try {
            const boundary = data.indexOf("\r\n\r\n");
            if (boundary < 0 || !/^x-candle-confirmed:[ \t]*true\r?$/im.test(data.slice(0, boundary))) {
              process.exit(1);
            }
            const rows = JSON.parse(data.slice(boundary + 4));
            if (!Array.isArray(rows) || rows.length === 0 || !rows.every((row) =>
              Array.isArray(row) && row.length >= 6 && row.slice(0, 6).every(Number.isFinite)
            )) process.exit(1);
          } catch { process.exit(1); }
        });
      '; then
      echo "Stock candle read failed at ${origin} (${series})." >&2
      return 1
    fi
  done
}

# One 502 from the candle route says nothing about the release. The route answers
# from Redis or from the lake, and on a slot recreated seconds ago it has neither
# a warm snapshot for the symbol nor, if the lake was just recreated too, a lake
# that has finished answering its own first reads -- so it returns 502 once and
# 200 a few seconds later. Failing the gate on the first try therefore rolls back
# a good image, which is exactly what happened on 2026-09-13 (run 34769015077):
# the slot reported /api/ready ok with every dependency ok, and the single
# unretried AAPL read behind it took the deploy and its rollback down.
#
# Every other gate step already retries. This gives that one the same treatment,
# and only a slot that cannot serve candles across the whole budget fails.
# Wait for the shared services to answer the app's own budget before gating on them.
#
# Judges market-data and scanner on `SHARED_HEALTH_TIMEOUT_SECONDS`, which is the
# app's `READINESS_TIMEOUT_MS`, so this asks exactly the question the slot is about
# to ask. Deliberately advisory: it returns 0 either way, because the app gate is
# the authority on whether a slot may take traffic and this must only remove
# failures caused by measuring during a burst, never add one of its own.
settle_shared_services() {
  local attempt streak=0 probed=0

  for ((attempt = 1; attempt <= SHARED_SETTLE_ATTEMPTS; attempt += 1)); do
    probed=0
    if [[ "${PROCHARTS_MARKET_DATA_DEPLOY:-auto}" != "skip" ]]; then
      probed=1
      if ! curl -fsS --max-time "$SHARED_HEALTH_TIMEOUT_SECONDS" \
        "http://127.0.0.1:${MARKET_DATA_PORT}/health" >/dev/null 2>&1; then
        streak=0
        sleep "$SHARED_SETTLE_RETRY_DELAY_SECONDS"
        continue
      fi
    fi
    if ! scanner_deploy_disabled; then
      probed=1
      if ! probe_scanner_service >/dev/null 2>&1; then
        streak=0
        sleep "$SHARED_SETTLE_RETRY_DELAY_SECONDS"
        continue
      fi
    fi
    if ((probed == 0)); then
      return 0
    fi

    streak=$((streak + 1))
    if ((streak >= SHARED_SETTLE_CONSECUTIVE)); then
      if ((attempt > SHARED_SETTLE_CONSECUTIVE)); then
        echo "Shared services settled after ${attempt} checks; gating the app slot."
      fi
      return 0
    fi
    # Confirming a quiet service is not backing off from a busy one: spacing the
    # repeat probes is only there so one answer between bursts cannot pass for a
    # settled lake. On an already-quiet VM this is the whole cost of the step.
    sleep "$HEALTH_RETRY_DELAY_SECONDS"
  done

  echo "WARNING: shared services never answered ${SHARED_SETTLE_CONSECUTIVE} consecutive health checks within ${SHARED_HEALTH_TIMEOUT_SECONDS}s across ${SHARED_SETTLE_ATTEMPTS} attempts." >&2
  echo "WARNING: the app gate reads through them, so it may fail for that contention rather than for the release." >&2
  return 0
}

gate_stock_candles() {
  local origin="$1" attempt
  for ((attempt = 1; attempt <= CANDLE_PROBE_ATTEMPTS; attempt += 1)); do
    if probe_stock_candles "$origin"; then
      if ((attempt > 1)); then
        echo "Stock candle reads recovered at ${origin} on attempt ${attempt}."
      fi
      return 0
    fi
    if ((attempt < CANDLE_PROBE_ATTEMPTS)); then
      sleep "$CANDLE_PROBE_RETRY_DELAY_SECONDS"
    fi
  done

  echo "ERROR: stock candle reads never succeeded at ${origin} in ${CANDLE_PROBE_ATTEMPTS} attempts." >&2
  return 1
}

# The scanner gate, and the one blind spot the candle gate does not cover.
# `/api/ready`'s scanner dependency asks the engine's own `/health`, which
# reports leadership and database connectivity and nothing at all about what a
# scan costs. So on 2026-09-14 the scanner-v8 algo bump (PR #418) shipped with a
# green "Deploy VM" and `{"name":"scanner","status":"ok"}` throughout, while
# `/api/scanner` answered 502 -- the app's own 20s abort -- for half an hour.
# This runs the query the scanner page actually runs and holds it to a budget
# under that abort, so a release that would time out on users cannot reach
# cutover.
#
# Exit codes are four-valued on purpose: a scan that answers late is a
# different fact from a scan that does not answer, and a scan the engine had no
# room for is a third one. Only the caller can say what to do about each.
#   0  200 inside the budget
#   1  errored: refused, non-200 (202 "still building" included), malformed, or
#      past the abort ceiling, which is the shape the incident took
#   2  slow: a real 200, just later than the budget
#   3  busy: the engine refused the scan because every in-flight scan slot
#      (SCANNER_SCAN_MAX_IN_FLIGHT) was taken
#
# No `curl -f`: it turns every 4xx and 5xx into exit 22 and discards the body,
# which is the only place the reason is written. On 2026-10-02 the gate logged
# eighteen bare failures, and that the last ones were the engine's busy refusal
# -- not a broken release -- had to be inferred from timing afterwards. The
# status line and a one-line excerpt of the body are now printed per attempt.
probe_scanner_scan() {
  local origin="$1" started elapsed response curl_status=0 verdict=0 summary
  started=$SECONDS
  response="$(curl -sS --include --max-time "$SCANNER_PROBE_CEILING_SECONDS" \
    --header "Host: ${CADDY_PUBLIC_HOST}" \
    "${origin}/api/scanner?assets=stocks&limit=20" 2>&1)" || curl_status=$?
  elapsed=$((SECONDS - started))
  if ((curl_status != 0)); then
    if ((curl_status == 28)); then
      echo "Scanner scan at ${origin} got no answer inside the ${SCANNER_PROBE_CEILING_SECONDS}s abort ceiling (${elapsed}s)." >&2
    else
      echo "Scanner scan failed at ${origin} after ${elapsed}s (abort ceiling ${SCANNER_PROBE_CEILING_SECONDS}s): curl exit ${curl_status}: ${response//$'\n'/ }" >&2
    fi
    return 1
  fi
  summary="$(printf '%s' "$response" | node -e '
      let data = "";
      process.stdin.on("data", (chunk) => data += chunk).on("end", () => {
        const boundary = data.indexOf("\r\n\r\n");
        const body = boundary < 0 ? "" : data.slice(boundary + 4);
        const status = Number((data.match(/^HTTP\/[\d.]+ (\d{3})/) || [])[1] || 0);
        let payload = null;
        try { payload = JSON.parse(body); } catch {}
        const verdict = (() => {
          // 202 is the engine still building a condition this scan needs. It is
          // not an answer, so anything but 200 fails here.
          if (status !== 200) {
            const error = payload && payload.error;
            const message =
              typeof error === "string" ? error : String((error && error.message) || "");
            // The engine says busy with a 429 (services/scanner/src/server.ts).
            // The app reports that refusal as a 502 carrying the engine message,
            // and a rollback slot runs whatever app image it was built with, so
            // the body is read as well as the status.
            return status === 429 || (status === 502 && /busy/i.test(message)) ? 3 : 1;
          }
          if (!payload || !Array.isArray(payload.rows) || payload.rows.length === 0) return 1;
          if (typeof payload.total !== "number" || payload.total < payload.rows.length) return 1;
          if (!payload.rows.every((row) =>
            row && typeof row.symbol === "string" && row.symbol.length > 0 &&
            Number.isFinite(row.price)
          )) return 1;
          return 0;
        })();
        if (verdict !== 0) {
          process.stdout.write(`HTTP ${status || "?"} ${body}`.replace(/\s+/g, " ").trim().slice(0, 300));
        }
        process.exitCode = verdict;
      });
    ')" || verdict=$?
  if ((verdict == 3)); then
    echo "Scanner scan at ${origin} was refused as busy after ${elapsed}s: ${summary}" >&2
    return 3
  fi
  if ((verdict != 0)); then
    echo "Scanner scan failed at ${origin} after ${elapsed}s (abort ceiling ${SCANNER_PROBE_CEILING_SECONDS}s): ${summary}" >&2
    return 1
  fi

  if ((elapsed > SCANNER_PROBE_BUDGET_SECONDS)); then
    echo "Scanner scan answered at ${origin} in ${elapsed}s, over the ${SCANNER_PROBE_BUDGET_SECONDS}s budget." >&2
    return 2
  fi
}

# An algo-version bump makes scans legitimately expensive until the rebuild
# drains -- PR #419 shortened that window without closing it -- so a single slow
# scan says nothing about the release. The ladder rides that out, and a release
# is refused only when the whole budget passes without one good scan.
#
# Which failure it was survives into the message, in three verdicts rather than
# two, because a rebuild does not degrade every scan equally. "Slow" means every
# attempt answered, just late: the release would have worked on a quiet engine,
# so wait out the rebuild or widen the budget. "Never succeeded" means no
# attempt answered at all -- the scan path is broken and waiting will not fix
# it. "Intermittent" is the pair together, and it is the shape a draining
# algo-version bump actually makes: prod on 2026-09-15 gave four scans past the
# ceiling, then one that answered at 19s. Reporting that as "never succeeded"
# sends the operator hunting a broken scan path while the engine is serving, so
# any single answered scan -- however late -- rules that verdict out.
#
# A busy refusal is counted apart from both, because it says nothing about this
# release's scan path: the engine never started the scan. It is reported in its
# own words whichever verdict fires. Before the engine released the slot of a
# scan whose client left, the gate's own abandoned attempts were what filled
# the slots on 2026-10-02.
gate_scanner_scan() {
  local origin="$1" attempt status answered=0 errored=0 busy=0 busy_note=""
  for ((attempt = 1; attempt <= SCANNER_PROBE_ATTEMPTS; attempt += 1)); do
    status=0
    probe_scanner_scan "$origin" || status=$?
    if ((status == 0)); then
      if ((attempt > 1)); then
        echo "Scanner scans recovered at ${origin} on attempt ${attempt}."
      fi
      return 0
    fi
    if ((status == 2)); then
      answered=$((answered + 1))
    elif ((status == 3)); then
      busy=$((busy + 1))
    else
      errored=$((errored + 1))
    fi
    if ((attempt < SCANNER_PROBE_ATTEMPTS)); then
      sleep "$SCANNER_PROBE_RETRY_DELAY_SECONDS"
    fi
  done

  if ((busy > 0)); then
    busy_note=" ${busy} of the ${SCANNER_PROBE_ATTEMPTS} attempts were refused as busy: all of the engine's in-flight scan slots (SCANNER_SCAN_MAX_IN_FLIGHT) were held by scans still running, so these never started."
  fi
  if ((answered == 0 && errored == 0)); then
    echo "ERROR: the scanner at ${origin} refused all ${SCANNER_PROBE_ATTEMPTS} scans as busy.${busy_note}" >&2
  elif ((answered == 0)); then
    echo "ERROR: scanner scans never succeeded at ${origin} in ${SCANNER_PROBE_ATTEMPTS} attempts.${busy_note}" >&2
  elif ((errored == 0 && busy == 0)); then
    echo "ERROR: scanner scans at ${origin} answered, but none finished inside the ${SCANNER_PROBE_BUDGET_SECONDS}s budget in ${SCANNER_PROBE_ATTEMPTS} attempts. The engine is serving too slowly for the app's ${SCANNER_PROBE_CEILING_SECONDS}s abort; if a snapshot rebuild is still draining, retry the deploy or raise PROCHARTS_SCANNER_PROBE_BUDGET_SECONDS." >&2
  else
    echo "ERROR: scanner scans at ${origin} were intermittent in ${SCANNER_PROBE_ATTEMPTS} attempts: ${answered} answered but over the ${SCANNER_PROBE_BUDGET_SECONDS}s budget, and ${errored} did not answer inside the ${SCANNER_PROBE_CEILING_SECONDS}s abort. The engine is serving, so this is latency and not a broken scan path -- the shape a draining algo-version rebuild makes. Wait for the rebuild to drain and retry the deploy, or raise PROCHARTS_SCANNER_PROBE_BUDGET_SECONDS.${busy_note}" >&2
  fi
  return 1
}

validate_scanner_probe_config() {
  if [[ ! "$SCANNER_PROBE_ATTEMPTS" =~ ^[1-9][0-9]*$ ]]; then
    echo "ERROR: PROCHARTS_SCANNER_PROBE_ATTEMPTS must be a positive integer." >&2
    return 1
  fi
  if [[ ! "$SCANNER_PROBE_RETRY_DELAY_SECONDS" =~ ^[0-9]+$ ]]; then
    echo "ERROR: PROCHARTS_SCANNER_PROBE_RETRY_DELAY_SECONDS must be a nonnegative integer." >&2
    return 1
  fi
  # A budget at or above the ceiling would make the slow verdict unreachable and
  # the gate blind to exactly the latency it exists to catch.
  if [[ ! "$SCANNER_PROBE_BUDGET_SECONDS" =~ ^[1-9][0-9]*$ ||
    ! "$SCANNER_PROBE_CEILING_SECONDS" =~ ^[1-9][0-9]*$ ]] ||
    ((SCANNER_PROBE_BUDGET_SECONDS >= SCANNER_PROBE_CEILING_SECONDS)); then
    echo "ERROR: the scanner probe budget and abort ceiling must be positive integers, with the budget below the ceiling." >&2
    return 1
  fi
}

probe_deployed_app() {
  probe_caddy_public_route || return 1
  if ! market_data_deploy_disabled && [[ -n "${MARKET_DATA_URL:-}" ]]; then
    curl -fsS --max-time 10 --header "Host: ${CADDY_PUBLIC_HOST}" \
      "http://${HOST}:${PORT}/api/backtester/universe?q=&offset=0&limit=1" |
      validate_universe_payload || return 1
    gate_stock_candles "http://${HOST}:${PORT}" || return 1
  fi
}

run_supabase_migrations() {
  local migration_phase="${1:-all}"
  local migrations_mode="${PROCHARTS_SUPABASE_MIGRATIONS:-auto}"
  local runtime_dir="${PROCHARTING_SUPABASE_RUNTIME_DIR:-/home/ooo/procharts-supabase/runtime}"

  case "$migrations_mode" in
    false|0|no|off)
      echo "Skipping Supabase migrations because PROCHARTS_SUPABASE_MIGRATIONS=$migrations_mode."
      return
      ;;
  esac

  if [[ ! -f "$runtime_dir/docker-compose.yml" ]]; then
    if [[ "$migrations_mode" == "required" || "$migrations_mode" == "true" || "$migrations_mode" == "1" ]]; then
      echo "Expected Supabase runtime at $runtime_dir before applying migrations." >&2
      exit 1
    fi

    echo "No Supabase runtime found at $runtime_dir; skipping Supabase migrations."
    return
  fi

  echo "Applying Supabase $migration_phase migrations with runtime $runtime_dir..."
  local migration_force=0
  if force_deploy_enabled || [[ "$migrations_mode" == "force" ]]; then
    migration_force=1
  fi
  # A migration runs DDL on tables the live services use. PostgreSQL can choose it as a deadlock
  # victim (037 on 2026-09-21 and 2026-09-26), and supabase.sh cancels any statement that waits
  # longer than PROCHARTS_MIGRATION_LOCK_TIMEOUT for a lock. Either way the failing statement rolls
  # back, nothing is recorded and every file is replayable, so the phase runs again from its first
  # unrecorded file. A statement timeout (025's whole-lake sweep) is not retried, and neither is a
  # forced run, whose every attempt repeats every file (006's index rebuild, 025's sweep).
  local migration_output migration_status attempt
  migration_output="$(mktemp)"
  for ((attempt = 1; ; attempt += 1)); do
    migration_status=0
    {
      PROCHARTING_SUPABASE_RUNTIME_DIR="$runtime_dir" \
        PROCHARTS_MIGRATION_FORCE="$migration_force" \
        sh "$ROOT_DIR/infra/supabase/scripts/supabase.sh" migrate "$migration_phase" 2>&1 |
        tee "$migration_output"
      migration_status="${PIPESTATUS[0]}"
    } || true
    if [[ "$migration_status" == 0 ]] || ((migration_force == 1)) ||
      ((attempt >= MIGRATION_RETRY_ATTEMPTS)) ||
      ! grep -Eq 'deadlock detected|canceling statement due to lock timeout' "$migration_output"; then
      break
    fi
    echo "Supabase $migration_phase migrations lost a deadlock or a lock wait; retrying in ${MIGRATION_RETRY_SECONDS}s (attempt $((attempt + 1)) of $MIGRATION_RETRY_ATTEMPTS)..."
    sleep "$MIGRATION_RETRY_SECONDS"
  done
  rm -f "$migration_output"
  return "$migration_status"
}

run_post_market_data_migrations() {
  if market_data_deploy_disabled; then
    echo "Skipping post-market-data migrations because market-data deployment is disabled."
    return
  fi

  run_supabase_migrations post-market-data
}

recover_failed_deployment() {
  local status="$1" previous_tag="$2"
  trap - EXIT
  ((status != 0 && SHARED_SERVICES_CHANGED != 0)) || return 0

  if [[ "$RECOVERY_IN_PROGRESS" == 1 || -z "$previous_tag" ]]; then
    echo "ERROR: shared services changed, but automatic recovery is unavailable or already attempted. Restore a verified release with scripts/rollback-vm.sh sha-<commit>." >&2
    return 0
  fi

  if [[ "$DATA_QUALITY_ADDED_THIS_DEPLOY" == 1 ]]; then
    if ! data_quality_compose stop data-quality; then
      echo "ERROR: could not stop the newly introduced data-quality worker during recovery." >&2
    fi
  fi
  echo "Deployment failed after shared services changed; restoring the prior release ${previous_tag}..." >&2
  if PROCHARTS_RECOVERY_IN_PROGRESS=1 PROCHARTS_SUPABASE_MIGRATIONS=false \
    PROCHARTS_DATA_QUALITY_RECOVERY_DISABLED="$DATA_QUALITY_ADDED_THIS_DEPLOY" \
    PROCHARTS_FORCE_DEPLOY=1 bash "$ROOT_DIR/scripts/rollback-vm.sh" "$previous_tag"; then
    echo "Restored the prior app and shared services from ${previous_tag}; the failed deployment remains failed." >&2
  else
    echo "ERROR: recovery to ${previous_tag} failed. No further automatic rollback will run; inspect the retained app slots and shared-service logs." >&2
  fi
}

main() {
cd "$ROOT_DIR"

if ! command -v docker >/dev/null 2>&1; then
  echo "Docker is required before deployment." >&2
  exit 1
fi

# The app is no longer built here, but the release gates still parse JSON with
# node: validate_universe_payload and the /api/health SHA check.
if ! command -v node >/dev/null 2>&1; then
  echo "Node.js is required before deployment; the release gates parse JSON with it." >&2
  exit 1
fi

if ! command -v caddy >/dev/null 2>&1; then
  cat >&2 <<'CADDY_MISSING'
Caddy is required before deployment: it owns the public port and performs the
traffic cutover, so without it there is nowhere to release to.

This is one-time VM setup. On the VM, from this checkout:

    sudo bash scripts/setup-vm-caddy.sh

It is idempotent. It starts and proves a second pm2 process on the dedicated
migration port before performing the guarded Caddy handoff; if Caddy cannot
serve the app, it restores the original process on the public port.
CADDY_MISSING
  exit 1
fi

if [[ -f "$ENV_FILE" ]]; then
  set -a
  # shellcheck disable=SC1090
  source "$ENV_FILE"
  set +a
fi

# Share the collector's private diagnostic credential with market-data without
# persisting another secret or changing the operator-owned environment file.
OBSERVABILITY_TOKEN="$(python3 - <<'PYTOKEN'
import hashlib
import os
token = os.environ.get('OBSERVABILITY_TOKEN', '').strip()
password = os.environ.get('PROCHARTS_ADMIN_PASSWORD', '').strip()
print(token or (hashlib.sha256(('procharts-observability:' + password).encode()).hexdigest() if password else ''))
PYTOKEN
)"
export OBSERVABILITY_TOKEN

# A sourced runtime setting must not re-enable the migration that recovery is
# trying to escape, or prevent recreation of a shared service that just failed.
if [[ "$RECOVERY_IN_PROGRESS" == 1 ]]; then
  export PROCHARTS_SUPABASE_MIGRATIONS=false PROCHARTS_FORCE_DEPLOY=1
  if [[ "$DATA_QUALITY_RECOVERY_DISABLED" == 1 ]]; then
    export PROCHARTS_DATA_QUALITY_DEPLOY=false
  fi
fi

# Resolve this after sourcing the app env so a generic PUBLIC_HOST entry cannot
# overwrite the already-validated Caddy routing value. A namespaced override in
# the env file remains supported deliberately.
configure_caddy_public_host || exit 1
validate_cutover_health_config || exit 1
validate_scanner_probe_config || exit 1

ensure_market_data_url_env
ensure_scanner_url_env
ensure_redis_url_env
configure_backtester_client_ip_header

preflight_release_target || exit 1
validate_runtime_supabase_config || exit 1

local previous_release_slot previous_release_tag=""
previous_release_slot="$(active_slot)" || exit 1
if [[ -n "$previous_release_slot" ]]; then
  previous_release_tag="$(current_app_tag "$previous_release_slot")" || exit 1
  if [[ ! "$previous_release_tag" =~ ^sha-[0-9a-f]{7,40}$ ]]; then
    echo "ERROR: the live app has no valid immutable release tag; shared services are unchanged." >&2
    exit 1
  fi
fi

# Before migrations and the shared services: Redis needs no database, and a Redis that will not
# start stops the deploy before anything else moves. See deploy_redis_service for what a changed
# Redis definition does to the live slot.
deploy_redis_service || exit 1

run_supabase_migrations pre-market-data || exit 1

SHARED_SERVICES_CHANGED=0
trap 'recover_failed_deployment "$?" "$previous_release_tag"' EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

deploy_market_data_service || exit 1

# Data repairs that depend on a canonicalizing provider run only after the new
# lake is healthy. Ordinary non-deferred migrations remain before its rollout.
run_post_market_data_migrations || exit 1

# After the lake: the engine reads the candles the lake writes, and its readiness
# probe is only meaningful once that side is up.
deploy_scanner_service || exit 1
deploy_data_quality_service || exit 1

# Alerts email is optional, like the collector below: a failure is reported and the release goes
# on. A release older than the service has no alerts image, so a rollback leaves it running.
if ! PROCHARTS_IMAGE_TAG="$IMAGE_TAG" \
  PROCHARTS_ALERTS_IMAGE_REPO="$ALERTS_IMAGE_REPO" \
  PROCHARTS_PUBLIC_ORIGIN="https://${CADDY_PUBLIC_HOST}" \
  bash "$ROOT_DIR/scripts/deploy-alerts.sh"; then
  echo 'Alerts service update unavailable; continuing without it.' >&2
fi

# Observability must not block product recovery, including rollback to a release predating its
# image. Failed candidates retain the previous collector and the admin page reports availability.
if ! PROCHARTS_SUPABASE_NETWORK="$SUPABASE_NETWORK" \
  PROCHARTS_IMAGE_TAG="$IMAGE_TAG" \
  PROCHARTS_PUBLIC_ORIGIN="https://${CADDY_PUBLIC_HOST}" \
  bash "$ROOT_DIR/scripts/deploy-observability.sh"; then
  echo 'Observability update unavailable; continuing with the retained collector if present.' >&2
fi

# Recreating the two engines above puts their boot work on the same database the
# lake reads, so "healthy when deployed" is not "healthy now". Let them quiet down
# before the gate reads through them; this cannot fail the deployment.
settle_shared_services

# The app is released last and behind a readiness gate, so the lake and engine it
# depends on are already healthy before any traffic moves to the new version.
if ! deploy_app_blue_green; then
  exit 1
fi

echo "Deployment, market-data lake, and advanced-backtester universe healthy at http://${HOST}:${PORT}/"
exit 0
}

if [[ "${BASH_SOURCE[0]}" == "$0" ]]; then
  main "$@"
fi
