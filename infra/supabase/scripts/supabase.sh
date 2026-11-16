#!/usr/bin/env sh

set -eu

SCRIPT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
SUPABASE_DIR=$(CDPATH= cd -- "$SCRIPT_DIR/.." && pwd)
PROJECT_ROOT=$(CDPATH= cd -- "$SUPABASE_DIR/../.." && pwd)
RUNTIME_DIR="${PROCHARTING_SUPABASE_RUNTIME_DIR:-$SUPABASE_DIR/runtime}"
MIGRATIONS_DIR="$SUPABASE_DIR/migrations"
UPSTREAM_REPO="${SUPABASE_DOCKER_REPO:-https://github.com/supabase/supabase.git}"
SUPPORTED_SUPABASE_DOCKER_REF="172a14fe34d623e2ddaad6156b1251b0990159e8"
SUPPORTED_GOTRUE_IMAGE="supabase/gotrue:v2.189.0"
UPSTREAM_REF="${SUPABASE_DOCKER_REF:-$SUPPORTED_SUPABASE_DOCKER_REF}"
AUTH_POLICY_COMPOSE_FILE="$SUPABASE_DIR/docker-compose.auth-policy.yml"

die() {
  echo "ERROR: $*" >&2
  exit 1
}

require_cmd() {
  command -v "$1" >/dev/null 2>&1 || die "$1 is required."
}

ensure_runtime() {
  [ -f "$RUNTIME_DIR/docker-compose.yml" ] || die "Supabase runtime is missing. Run: sh infra/supabase/scripts/supabase.sh install"
}

set_env_value() {
  key="$1"
  value="$2"
  tmp_file=$(mktemp)

  if [ -f .env ]; then
    awk -v key="$key" -v value="$value" '
      BEGIN { updated = 0 }
      index($0, key "=") == 1 {
        print key "=" value
        updated = 1
        next
      }
      { print }
      END {
        if (updated == 0) {
          print ""
          print key "=" value
        }
      }
    ' .env > "$tmp_file"
  else
    printf '%s=%s\n' "$key" "$value" > "$tmp_file"
  fi

  mv "$tmp_file" .env
}

read_env_value() {
  key="$1"
  file="$2"

  [ -f "$file" ] || return 1

  awk -v key="$key" '
    $0 ~ "^[[:space:]]*#" { next }
    index($0, key "=") == 1 {
      sub(/^[^=]*=/, "")
      print
      exit
    }
  ' "$file"
}

kong_loopback_binding() {
  key="$1"
  default_port="$2"
  configured_binding="$(read_env_value "$key" "$RUNTIME_DIR/.env" || true)"
  [ -n "$configured_binding" ] || configured_binding="$default_port"

  case "$configured_binding" in
    127.0.0.1:*) port="${configured_binding#127.0.0.1:}" ;;
    *) port="$configured_binding" ;;
  esac
  case "$port" in
    ""|*[!0-9]*) die "$key must be a numeric port or an explicit 127.0.0.1:<port> binding." ;;
  esac
  [ "$port" -ge 1 ] && [ "$port" -le 65535 ] || die "$key must be between 1 and 65535."

  printf '127.0.0.1:%s\n' "$port"
}

auth_redirect_url() {
  site_url="$(read_env_value SITE_URL "$RUNTIME_DIR/.env" || true)"
  [ -n "$site_url" ] || die "Missing SITE_URL in $RUNTIME_DIR/.env."

  # Accept conventional dotenv quoting but reject embedded or mismatched
  # quotes. The normalized value is used only as data and is never evaluated.
  case "$site_url" in
    \"*\") site_url="${site_url#\"}" ; site_url="${site_url%\"}" ;;
    \'*\') site_url="${site_url#\'}" ; site_url="${site_url%\'}" ;;
  esac
  case "$site_url" in
    ""|*\"*|*\'*) die "SITE_URL contains invalid quoting." ;;
  esac

  # Redirect configuration is a security boundary. Accept one origin only,
  # then derive the sole application recovery callback instead of carrying a
  # free-form CSV or wildcard from the generated runtime.
  site_url="${site_url%/}"
  case "$site_url" in
    https://*) scheme="https" ; site_authority="${site_url#https://}" ;;
    http://*) scheme="http" ; site_authority="${site_url#http://}" ;;
    *) die "SITE_URL must be an HTTPS origin (HTTP is allowed only for loopback development)." ;;
  esac

  case "$site_authority" in
    ""|*/*|*\\*|*@*|*\?*|*\#*|*,*|*\**|*[[:space:]]*)
      die "SITE_URL must be a single origin without userinfo, a path, query, or fragment: $site_url"
      ;;
  esac

  site_host="$site_authority"
  case "$site_authority" in
    *:*)
      site_host="${site_authority%:*}"
      site_port="${site_authority##*:}"
      case "$site_host" in *:*) die "SITE_URL does not support an IPv6 authority." ;; esac
      case "$site_port" in
        ""|*[!0-9]*) die "SITE_URL port must be numeric: $site_url" ;;
      esac
      [ "$site_port" -ge 1 ] && [ "$site_port" -le 65535 ] || \
        die "SITE_URL port must be between 1 and 65535: $site_url"
      ;;
  esac
  case "$site_host" in
    ""|.*|*.|-*|*-|*..*|*[!A-Za-z0-9.-]*) die "SITE_URL has an invalid host: $site_url" ;;
  esac

  normalized_host="$(printf '%s' "$site_host" | tr '[:upper:]' '[:lower:]')"
  if [ "$scheme" = "http" ]; then
    case "$normalized_host" in
      localhost|127.0.0.1) ;;
      *) die "SITE_URL must use HTTPS outside loopback development: $site_url" ;;
    esac
  fi

  printf '%s/auth/reset-password\n' "$site_url"
}

runtime_compose_files() {
  configured_files="$(read_env_value COMPOSE_FILE "$RUNTIME_DIR/.env" || true)"
  [ -n "$configured_files" ] || configured_files="docker-compose.yml"

  printf '%s:%s\n' "$configured_files" "$AUTH_POLICY_COMPOSE_FILE"
}

auth_policy_status() {
  ensure_runtime
  require_cmd docker

  redirect_url="$(auth_redirect_url)"
  compose_files="$(runtime_compose_files)"
  kong_http_binding="$(kong_loopback_binding KONG_HTTP_PORT 8000)"
  kong_https_binding="$(kong_loopback_binding KONG_HTTPS_PORT 8443)"
  auth_container="$({
    cd "$RUNTIME_DIR"
    COMPOSE_FILE="$compose_files" \
      KONG_HTTP_PORT="$kong_http_binding" \
      KONG_HTTPS_PORT="$kong_https_binding" \
      PROCHARTING_AUTH_REDIRECT_URL="$redirect_url" \
      docker compose ps -q auth
  })"
  kong_container="$({
    cd "$RUNTIME_DIR"
    COMPOSE_FILE="$compose_files" \
      KONG_HTTP_PORT="$kong_http_binding" \
      KONG_HTTPS_PORT="$kong_https_binding" \
      PROCHARTING_AUTH_REDIRECT_URL="$redirect_url" \
      docker compose ps -q kong
  })"

  [ -n "$auth_container" ] || die "Supabase Auth is not running. Start it before checking the live policy."
  [ -n "$kong_container" ] || die "Supabase Kong is not running. Start it before checking the live policy."

  container_environment="$(docker inspect --format='{{range .Config.Env}}{{println .}}{{end}}' "$auth_container")"
  auth_image="$(docker inspect --format='{{.Config.Image}}' "$auth_container")"
  policy_ok=true

  if [ "$auth_image" = "$SUPPORTED_GOTRUE_IMAGE" ]; then
    echo "verified: Auth image is $SUPPORTED_GOTRUE_IMAGE"
  else
    echo "ERROR: live Auth image must be $SUPPORTED_GOTRUE_IMAGE; found: $auth_image" >&2
    policy_ok=false
  fi

  for expected in \
    "GOTRUE_DISABLE_SIGNUP=false" \
    "GOTRUE_EXTERNAL_EMAIL_ENABLED=true" \
    "GOTRUE_EXTERNAL_PHONE_ENABLED=false" \
    "GOTRUE_JWT_EXP=3600" \
    "GOTRUE_MAILER_AUTOCONFIRM=false" \
    "GOTRUE_MAILER_NOTIFICATIONS_PASSWORD_CHANGED_ENABLED=true" \
    "GOTRUE_MAILER_OTP_EXP=3600" \
    "GOTRUE_PASSWORD_MIN_LENGTH=15" \
    "GOTRUE_PASSWORD_HIBP_ENABLED=true" \
    "GOTRUE_PASSWORD_HIBP_FAIL_CLOSED=true" \
    "GOTRUE_SECURITY_UPDATE_PASSWORD_REQUIRE_REAUTHENTICATION=true" \
    "GOTRUE_SMS_AUTOCONFIRM=false" \
    "GOTRUE_URI_ALLOW_LIST=$redirect_url" \
    "GOTRUE_RATE_LIMIT_HEADER=CF-Connecting-IP"
  do
    if printf '%s\n' "$container_environment" | grep -Fqx "$expected"; then
      echo "verified: $expected"
    else
      echo "ERROR: live Auth policy does not contain $expected" >&2
      policy_ok=false
    fi
  done

  for container_port in 8000/tcp 8443/tcp; do
    published_bindings="$(docker port "$kong_container" "$container_port" 2>/dev/null || true)"
    if [ -z "$published_bindings" ] || printf '%s\n' "$published_bindings" | grep -Evq '^127\.0\.0\.1:[0-9]+$'; then
      echo "ERROR: Kong $container_port must be published only on IPv4 loopback; found: ${published_bindings:-none}" >&2
      policy_ok=false
    else
      echo "verified: Kong $container_port is loopback-only"
    fi
  done

  [ "$policy_ok" = true ] || die "Supabase Auth must be recreated with the committed policy."
}

oauth_status() {
  base_url="${1:-}"
  anon_key="${2:-}"

  if [ -z "$base_url" ] || [ -z "$anon_key" ]; then
    ensure_runtime
    env_file="$RUNTIME_DIR/.env"

    if [ -z "$base_url" ]; then
      base_url="$(read_env_value SUPABASE_PUBLIC_URL "$env_file")"
      [ -n "$base_url" ] || base_url="$(read_env_value API_EXTERNAL_URL "$env_file")"
    fi

    if [ -z "$anon_key" ]; then
      anon_key="$(read_env_value ANON_KEY "$env_file")"
      [ -n "$anon_key" ] || anon_key="$(read_env_value SUPABASE_PUBLISHABLE_KEY "$env_file")"
    fi
  fi

  [ -n "$base_url" ] || die "Missing Supabase URL. Pass it as: sh infra/supabase/scripts/supabase.sh oauth-status <url> <anon-key>"
  [ -n "$anon_key" ] || die "Missing Supabase anon/publishable key. Pass it as the second oauth-status argument."

  require_cmd curl

  settings_url="${base_url%/}/auth/v1/settings"
  echo "Checking Supabase Auth settings at $settings_url"
  curl -fsS \
    -H "apikey: $anon_key" \
    -H "Authorization: Bearer $anon_key" \
    "$settings_url"
  printf '\n'
}

import_google_oauth() {
  json_file="${1:-}"
  [ -n "$json_file" ] || die "Missing Google OAuth client JSON path."

  case "$json_file" in
    /*) google_json="$json_file" ;;
    *) google_json="$(pwd)/$json_file" ;;
  esac

  [ -f "$google_json" ] || die "Google OAuth client JSON not found: $json_file"

  ensure_runtime
  require_cmd node

  env_file="$RUNTIME_DIR/.env"
  base_url="$(read_env_value API_EXTERNAL_URL "$env_file")"
  [ -n "$base_url" ] || base_url="$(read_env_value SUPABASE_PUBLIC_URL "$env_file")"
  [ -n "$base_url" ] || die "Missing API_EXTERNAL_URL or SUPABASE_PUBLIC_URL in $env_file."
  expected_callback="${base_url%/}/auth/v1/callback"

  google_data="$(
    node - "$google_json" "$expected_callback" <<'NODE'
const fs = require('fs');

const [jsonPath, expectedCallback] = process.argv.slice(2);
const payload = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
const client = payload.web || payload.installed;

if (!client) {
  throw new Error('Expected a Google OAuth JSON file with a "web" or "installed" client.');
}

if (!client.client_id || !client.client_secret) {
  throw new Error('Google OAuth JSON is missing client_id or client_secret.');
}

const redirectUris = Array.isArray(client.redirect_uris) ? client.redirect_uris : [];

console.log(`CLIENT_ID=${client.client_id}`);
console.log(`CLIENT_SECRET=${client.client_secret}`);
console.log(`HAS_EXPECTED_REDIRECT=${redirectUris.includes(expectedCallback) ? 'true' : 'false'}`);
NODE
  )"

  client_id="$(printf '%s\n' "$google_data" | awk -F= '/^CLIENT_ID=/ { sub(/^[^=]*=/, ""); print; exit }')"
  client_secret="$(printf '%s\n' "$google_data" | awk -F= '/^CLIENT_SECRET=/ { sub(/^[^=]*=/, ""); print; exit }')"
  has_expected_redirect="$(printf '%s\n' "$google_data" | awk -F= '/^HAS_EXPECTED_REDIRECT=/ { sub(/^[^=]*=/, ""); print; exit }')"

  [ -n "$client_id" ] || die "Google OAuth JSON did not provide a client ID."
  [ -n "$client_secret" ] || die "Google OAuth JSON did not provide a client secret."

  (
    cd "$RUNTIME_DIR"
    set_env_value GOOGLE_ENABLED true
    set_env_value GOOGLE_CLIENT_ID "$client_id"
    set_env_value GOOGLE_SECRET "$client_secret"
  )

  echo "Imported Google OAuth client into $env_file."
  echo "Client ID: $client_id"
  echo "Client secret: configured (not printed)."

  if [ "$has_expected_redirect" != "true" ]; then
    echo "WARNING: The Google OAuth JSON does not list $expected_callback in redirect_uris." >&2
    echo "Add that URI in Google Cloud Console before testing production Google sign-in." >&2
  fi

  echo "Apply the Auth policy for the change to take effect:"
  echo "  PROCHARTING_SUPABASE_RUNTIME_DIR=$RUNTIME_DIR sh $SCRIPT_DIR/supabase.sh apply-auth-policy"
}

import_resend_smtp() {
  sender_email="${1:-${RESEND_FROM_EMAIL:-}}"
  sender_name="${2:-${RESEND_FROM_NAME:-}}"
  resend_key="${RESEND_API_KEY:-}"
  root_env_file="${RESEND_ENV_FILE:-$PROJECT_ROOT/.env}"

  ensure_runtime

  env_file="$RUNTIME_DIR/.env"

  if [ -z "$resend_key" ] && [ -f "$root_env_file" ]; then
    resend_key="$(read_env_value RESEND_API_KEY "$root_env_file")"
  fi

  if [ -z "$sender_email" ] && [ -f "$root_env_file" ]; then
    sender_email="$(read_env_value RESEND_FROM_EMAIL "$root_env_file")"
  fi

  if [ -z "$sender_email" ]; then
    current_sender="$(read_env_value SMTP_ADMIN_EMAIL "$env_file" || true)"
    case "$current_sender" in
      ""|admin@example.com|example@example.com)
        sender_email="noreply@thefiscalwire.com"
        ;;
      *)
        sender_email="$current_sender"
        ;;
    esac
  fi

  if [ -z "$sender_name" ] && [ -f "$root_env_file" ]; then
    sender_name="$(read_env_value RESEND_FROM_NAME "$root_env_file")"
  fi

  if [ -z "$sender_name" ]; then
    current_sender_name="$(read_env_value SMTP_SENDER_NAME "$env_file" || true)"
    case "$current_sender_name" in
      ""|fake_sender)
        sender_name="ProCharts"
        ;;
      *)
        sender_name="$current_sender_name"
        ;;
    esac
  fi

  [ -n "$resend_key" ] || die "Missing RESEND_API_KEY. Export it or add it to $root_env_file."
  [ -n "$sender_email" ] || die "Missing sender email."
  [ -n "$sender_name" ] || die "Missing sender name."

  (
    cd "$RUNTIME_DIR"
    set_env_value ENABLE_EMAIL_SIGNUP true
    set_env_value ENABLE_EMAIL_AUTOCONFIRM false
    set_env_value SMTP_ADMIN_EMAIL "$sender_email"
    set_env_value SMTP_HOST smtp.resend.com
    set_env_value SMTP_PORT 587
    set_env_value SMTP_USER resend
    set_env_value SMTP_PASS "$resend_key"
    set_env_value SMTP_SENDER_NAME "$sender_name"
  )

  echo "Imported Resend SMTP settings into $env_file."
  echo "SMTP host: smtp.resend.com"
  echo "SMTP port: 587"
  echo "SMTP user: resend"
  echo "SMTP sender: $sender_name <$sender_email>"
  echo "SMTP password: configured (not printed)."
  echo "Apply the Auth policy for the change to take effect:"
  echo "  PROCHARTING_SUPABASE_RUNTIME_DIR=$RUNTIME_DIR sh $SCRIPT_DIR/supabase.sh apply-auth-policy"
}

fetch_official_docker_bundle() {
  tmp_dir=$(mktemp -d)
  repo_dir="$tmp_dir/supabase"

  mkdir -p "$repo_dir"
  (
    cd "$repo_dir"
    git init >/dev/null
    git remote add origin "$UPSTREAM_REPO"
    git config core.sparseCheckout true
    printf 'docker/*\n' > .git/info/sparse-checkout
    git pull --depth=1 origin "$UPSTREAM_REF"
  )

  mkdir -p "$RUNTIME_DIR"
  cp -R "$repo_dir/docker/." "$RUNTIME_DIR/"
  rm -rf "$tmp_dir"
}

install_runtime() {
  require_cmd git
  require_cmd openssl
  require_cmd docker
  docker compose version >/dev/null 2>&1 || die "Docker Compose v2 is required."

  force_install=false
  if [ "${1:-}" = "--force" ]; then
    force_install=true
  fi

  if [ "$force_install" = true ] && [ -d "$RUNTIME_DIR" ]; then
    rm -rf "$RUNTIME_DIR"
  fi

  if [ ! -f "$RUNTIME_DIR/docker-compose.yml" ]; then
    echo "Fetching official Supabase Docker bundle from $UPSTREAM_REPO ($UPSTREAM_REF)..."
    fetch_official_docker_bundle
  else
    echo "Supabase runtime already exists at $RUNTIME_DIR"
  fi

  (
    cd "$RUNTIME_DIR"
    mkdir -p volumes/functions volumes/snippets

    if [ ! -f .env ]; then
      cp .env.example .env
    fi

    set_env_value SUPABASE_PUBLIC_URL "${SUPABASE_PUBLIC_URL:-http://localhost:8000}"
    set_env_value API_EXTERNAL_URL "${API_EXTERNAL_URL:-http://localhost:8000}"
    set_env_value SITE_URL "${PROCHARTING_SITE_URL:-http://localhost:3000}"
    set_env_value STUDIO_DEFAULT_ORGANIZATION "${STUDIO_DEFAULT_ORGANIZATION:-ProCharting}"
    set_env_value STUDIO_DEFAULT_PROJECT "${STUDIO_DEFAULT_PROJECT:-ProCharting Local}"
    set_env_value POOLER_TENANT_ID "${POOLER_TENANT_ID:-procharting-local}"

    if grep -q 'your-super-secret\|this_password_is_insecure' .env; then
      echo "Generating local Supabase secrets..."
      sh utils/generate-keys.sh --update-env >/dev/null
    fi

    if grep -q '^SUPABASE_PUBLISHABLE_KEY=$' .env || grep -q '^SUPABASE_SECRET_KEY=$' .env; then
      echo "Generating local Supabase auth keys..."
      sh utils/add-new-auth-keys.sh --update-env >/dev/null
    fi
  )

  echo "Supabase Docker runtime is ready at $RUNTIME_DIR"
  echo "Start it with: sh infra/supabase/scripts/supabase.sh start"
}

run_runtime() {
  ensure_runtime
  redirect_url="$(auth_redirect_url)"
  compose_files="$(runtime_compose_files)"
  kong_http_binding="$(kong_loopback_binding KONG_HTTP_PORT 8000)"
  kong_https_binding="$(kong_loopback_binding KONG_HTTPS_PORT 8443)"
  (
    cd "$RUNTIME_DIR"
    COMPOSE_FILE="$compose_files" \
      KONG_HTTP_PORT="$kong_http_binding" \
      KONG_HTTPS_PORT="$kong_https_binding" \
      PROCHARTING_AUTH_REDIRECT_URL="$redirect_url" \
      sh run.sh "$@"
  )
}

migration_matches_phase() {
  selected_phase="$1"
  selected_name="$2"

  case "$selected_phase:$selected_name" in
    pre-market-data:*.post-market-data.sql) return 1 ;;
    post-market-data:*.post-market-data.sql) return 0 ;;
    post-market-data:*) return 1 ;;
    all:*) return 0 ;;
  esac

  return 0
}

sha256_stream() {
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum | awk '{print $1}'
  elif command -v shasum >/dev/null 2>&1; then
    shasum -a 256 | awk '{print $1}'
  else
    require_cmd openssl
    openssl dgst -sha256 | sed 's/^.*= //'
  fi
}

# The fingerprint the phase-replay runner recorded once the first FILE_COUNT files of a phase had
# succeeded. That runner hashed its own bytes too, so they come from
# phase-fingerprint-runner.sh.txt, a byte-for-byte copy of this script from before the per-file
# ledger. The copy is only hashed, never run.
migration_phase_fingerprint() (
  fingerprint_phase="$1"
  fingerprint_file_count="$2"
  {
    printf 'phase=%s\n' "$fingerprint_phase"
    printf 'runner=infra/supabase/scripts/supabase.sh\n'
    cat "$SCRIPT_DIR/phase-fingerprint-runner.sh.txt"

    fingerprint_files_hashed=0
    for fingerprint_migration in "$MIGRATIONS_DIR"/*.sql; do
      [ -f "$fingerprint_migration" ] || continue
      fingerprint_name="$(basename "$fingerprint_migration")"
      migration_matches_phase "$fingerprint_phase" "$fingerprint_name" || continue
      [ "$fingerprint_files_hashed" -lt "$fingerprint_file_count" ] || break
      printf '\nfile=%s\n' "$fingerprint_name"
      cat "$fingerprint_migration"
      fingerprint_files_hashed=$((fingerprint_files_hashed + 1))
    done
  } | sha256_stream
)

migration_db_psql() {
  (
    cd "$RUNTIME_DIR"
    docker compose exec -T db psql -U postgres -d postgres -v ON_ERROR_STOP=1 "$@"
  )
}

ensure_applied_migrations_table() {
  migration_db_psql -q <<'SQL'
create schema if not exists procharting_internal;
revoke all on schema procharting_internal from public;

create table if not exists procharting_internal.applied_migrations (
  file_name text primary key,
  sha256 text not null check (sha256 ~ '^[0-9a-f]{64}$'),
  applied_at timestamptz not null default now()
);

revoke all on table procharting_internal.applied_migrations from public;
SQL
}

# One "file_name sha256" line per applied migration file.
list_applied_migrations() {
  migration_db_psql -qAt <<'SQL'
select file_name || ' ' || sha256
from procharting_internal.applied_migrations
order by file_name;
SQL
}

# Records space-separated "file_name:sha256" entries in one statement, so an interrupted call
# records none of them.
record_applied_migrations() {
  migration_db_psql -q -v applied_migration_entries="$1" <<'SQL'
insert into procharting_internal.applied_migrations (file_name, sha256, applied_at)
select split_part(entry, ':', 1), split_part(entry, ':', 2), now()
from unnest(string_to_array(:'applied_migration_entries', ' ')) as entry
where entry <> ''
on conflict (file_name) do update
set sha256 = excluded.sha256,
    applied_at = excluded.applied_at;
SQL
}

# The phase-replay runner's fingerprint for a phase, or nothing where it never ran.
recorded_migration_phase_fingerprint() {
  migration_db_psql -qAt -v migration_phase="$1" <<'SQL'
select to_regclass('procharting_internal.migration_phase_fingerprints') is not null
  as has_phase_fingerprints \gset
\if :has_phase_fingerprints
select fingerprint
from procharting_internal.migration_phase_fingerprints
where phase = :'migration_phase';
\endif
SQL
}

# A database the phase-replay runner migrated has its fingerprint for the phase and no
# applied_migrations row for any file of it. That runner recorded a fingerprint only after every
# file of the phase succeeded, and files are only appended, so the fingerprint covers some prefix
# of today's files: those are recorded as applied without running them. A fingerprint that
# matches no prefix stops the phase instead of replaying it on a live database.
import_migration_phase_fingerprint() {
  import_phase="$1"
  import_applied_migrations="$2"

  import_file_count=0
  for import_migration in "$MIGRATIONS_DIR"/*.sql; do
    [ -f "$import_migration" ] || continue
    import_name="$(basename "$import_migration")"
    migration_matches_phase "$import_phase" "$import_name" || continue
    if printf '%s\n' "$import_applied_migrations" |
      awk -v name="$import_name" '$1 == name { found = 1 } END { exit !found }'; then
      return 0
    fi
    import_file_count=$((import_file_count + 1))
  done
  [ "$import_file_count" -gt 0 ] || return 0

  import_recorded_fingerprint="$(recorded_migration_phase_fingerprint "$import_phase")" || return 1
  [ -n "$import_recorded_fingerprint" ] || return 0

  import_matched_count="$import_file_count"
  while [ "$import_matched_count" -gt 0 ] &&
    [ "$(migration_phase_fingerprint "$import_phase" "$import_matched_count")" != "$import_recorded_fingerprint" ]; do
    import_matched_count=$((import_matched_count - 1))
  done
  if [ "$import_matched_count" -eq 0 ]; then
    echo "ERROR: the $import_phase fingerprint recorded by the phase-replay runner matches no prefix of today's migration files." >&2
    echo "Nothing was run. Record the files this database has applied in procharting_internal.applied_migrations." >&2
    echo "Forcing every file (PROCHARTS_SUPABASE_MIGRATIONS=force for a deploy, PROCHARTS_MIGRATION_FORCE=1 for supabase.sh) re-runs the whole phase on the live database." >&2
    return 1
  fi

  # All of them in one statement: a partial import would hide the rest of the prefix from the next
  # run, which would then replay those files.
  import_entries=""
  import_recorded_count=0
  for import_migration in "$MIGRATIONS_DIR"/*.sql; do
    [ -f "$import_migration" ] || continue
    import_name="$(basename "$import_migration")"
    migration_matches_phase "$import_phase" "$import_name" || continue
    [ "$import_recorded_count" -lt "$import_matched_count" ] || break
    case "$import_name" in
      *[!A-Za-z0-9_.-]*) die "Unexpected migration file name: $import_name" ;;
    esac
    import_entries="$import_entries $import_name:$(sha256_stream < "$import_migration")"
    import_recorded_count=$((import_recorded_count + 1))
  done
  record_applied_migrations "$import_entries" || return 1
  echo "Recorded $import_matched_count $import_phase migrations from the phase-replay fingerprint without running them."
}

apply_migrations() {
  phase="${1:-all}"
  [ "$#" -le 1 ] || die "migrate accepts at most one phase."
  case "$phase" in
    all|pre-market-data|post-market-data) ;;
    *) die "Unknown migration phase: $phase" ;;
  esac
  # Every migration statement waits at most this long for a lock. A waiting ALTER queues every
  # later reader of its table behind it, so an unbounded wait stalls the lake for as long as the
  # longest open transaction runs (15 minutes on 2026-11-15).
  migration_lock_timeout="${PROCHARTS_MIGRATION_LOCK_TIMEOUT:-5s}"
  case "$migration_lock_timeout" in
    ""|*[!0-9a-z]*) die "PROCHARTS_MIGRATION_LOCK_TIMEOUT must be a PostgreSQL duration such as 5s or 500ms." ;;
  esac

  ensure_runtime
  require_cmd docker

  # Each step is checked explicitly: errexit is off when a caller runs this function inside a
  # condition, and a failed ledger read would otherwise look like an empty ledger and replay
  # every file on a live database.
  ensure_applied_migrations_table || return 1

  if [ "${PROCHARTS_MIGRATION_FORCE:-0}" != "1" ]; then
    applied_migrations="$(list_applied_migrations)" || return 1
    case "$phase" in
      all)
        import_migration_phase_fingerprint pre-market-data "$applied_migrations" || return 1
        import_migration_phase_fingerprint post-market-data "$applied_migrations" || return 1
        ;;
      *) import_migration_phase_fingerprint "$phase" "$applied_migrations" || return 1 ;;
    esac
  fi
  applied_migrations="$(list_applied_migrations)" || return 1

  # Files already applied with their current contents are skipped, so a deploy runs only what it
  # adds. An edited file runs again together with every later file of the phase: later files may
  # have changed what it creates, and re-running them restores their result.
  # PROCHARTS_MIGRATION_FORCE=1 runs every file.
  found=false
  pending_migrations=""
  for migration in "$MIGRATIONS_DIR"/*.sql; do
    [ -f "$migration" ] || continue
    migration_name="$(basename "$migration")"
    migration_matches_phase "$phase" "$migration_name" || continue
    case "$migration_name" in
      *[!A-Za-z0-9_.-]*) die "Unexpected migration file name: $migration_name" ;;
    esac
    found=true
    migration_sha256="$(sha256_stream < "$migration")"
    [ "${#migration_sha256}" -eq 64 ] || die "Could not hash $migration_name."
    if [ -z "$pending_migrations" ] && [ "${PROCHARTS_MIGRATION_FORCE:-0}" != "1" ] &&
      printf '%s\n' "$applied_migrations" | grep -Fqx -- "$migration_name $migration_sha256"; then
      continue
    fi
    pending_migrations="$pending_migrations $migration_name:$migration_sha256"
  done

  if [ "$found" = false ]; then
    echo "No Supabase $phase migrations found."
    return 0
  fi
  if [ -z "$pending_migrations" ]; then
    echo "Supabase $phase migrations unchanged; already applied."
    return 0
  fi

  for pending_migration in $pending_migrations; do
    migration_name="${pending_migration%%:*}"
    echo "Applying $migration_name..."
    # Checked explicitly rather than left to `set -e`: errexit is suppressed
    # whenever a caller runs this function inside a condition, and the ledger
    # below turns a missed failure from "replayed next deploy" into "never
    # applied again".
    if ! (
      cd "$RUNTIME_DIR"
      docker compose exec -T db psql -U postgres -d postgres -v ON_ERROR_STOP=1 \
        -c "set lock_timeout = '$migration_lock_timeout'" -f - < "$MIGRATIONS_DIR/$migration_name"
    ); then
      echo "ERROR: $migration_name failed; not recording the $phase migrations." >&2
      return 1
    fi
  done

  echo "Reloading PostgREST schema cache..."
  if ! (
    cd "$RUNTIME_DIR"
    docker compose exec -T db psql -U postgres -d postgres -v ON_ERROR_STOP=1 -c "notify pgrst, 'reload schema';"
  ); then
    echo "ERROR: PostgREST schema reload failed; not recording the $phase migrations." >&2
    return 1
  fi

  record_applied_migrations "$pending_migrations" || return 1
}

case "${1:-help}" in
  install)
    shift
    install_runtime "$@"
    ;;
  start)
    shift
    run_runtime start "$@"
    ;;
  stop)
    shift
    run_runtime stop "$@"
    ;;
  restart)
    shift
    # Compose `restart` preserves the old container environment and port
    # bindings. Recreate instead so committed policy changes always take effect.
    run_runtime recreate "$@"
    ;;
  status|ps)
    shift
    run_runtime status "$@"
    ;;
  logs)
    shift
    run_runtime logs "$@"
    ;;
  apply-auth-policy)
    shift
    [ "$#" -eq 0 ] || die "apply-auth-policy does not accept arguments."
    run_runtime recreate kong auth
    auth_policy_status
    ;;
  auth-policy-status)
    shift
    [ "$#" -eq 0 ] || die "auth-policy-status does not accept arguments."
    auth_policy_status
    ;;
  oauth-status)
    shift
    oauth_status "$@"
    ;;
  import-google-oauth)
    shift
    import_google_oauth "$@"
    ;;
  import-resend-smtp)
    shift
    import_resend_smtp "$@"
    ;;
  config)
    shift
    run_runtime compose-config "$@"
    ;;
  secrets)
    shift
    run_runtime secrets "$@"
    ;;
  migrate)
    shift
    apply_migrations "$@"
    ;;
  help|-h|--help)
    cat <<EOF
Usage: sh infra/supabase/scripts/supabase.sh <command>

Commands:
  install [--force]  Fetch official Supabase Docker files and generate local secrets.
  start              Start Supabase with Docker Compose.
  stop               Stop Supabase.
  restart            Recreate the stack or selected services so policy changes apply.
  status             Show service status.
  logs [service]     Follow logs.
  apply-auth-policy  Recreate Kong/Auth with the committed ingress and credential policy.
  auth-policy-status Verify the policy on the running Auth container.
  oauth-status [url] [anon-key]
                     Print non-secret Auth settings, including enabled providers.
  import-google-oauth <client-secret.json>
                     Import Google OAuth client ID/secret into runtime/.env.
  import-resend-smtp [sender-email] [sender-name]
                     Import Resend SMTP settings into runtime/.env.
  config             Print resolved Docker Compose config.
  secrets            Print local Supabase credentials from runtime/.env.
  migrate [phase]    Apply project-owned SQL migrations to the running database.
                     phase: all (default), pre-market-data, or post-market-data.

Environment:
  SUPABASE_DOCKER_REPO      Override upstream repo.
  SUPABASE_DOCKER_REF       Override the pinned upstream commit (compatibility testing only).
  PROCHARTING_SITE_URL      Auth site URL. Default: http://localhost:3000.
  SUPABASE_PUBLIC_URL       Public Supabase URL. Default: http://localhost:8000.
  API_EXTERNAL_URL          Auth/API external URL. Default: http://localhost:8000.
  RESEND_API_KEY            Resend API key used as the SMTP password.
  RESEND_ENV_FILE           Env file to read RESEND_API_KEY from. Default: repo .env.
  RESEND_FROM_EMAIL         Optional default SMTP sender email.
  RESEND_FROM_NAME          Optional default SMTP sender name.
EOF
    ;;
  *)
    die "Unknown command: $1"
    ;;
esac
