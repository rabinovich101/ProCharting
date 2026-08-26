#!/usr/bin/env bash
# One-time VM preparation for blue-green releases. Run as root on production,
# from the self-hosted runner checkout:
#
#   sudo bash scripts/setup-vm-caddy.sh
#
# The legacy Next process cannot share 127.0.0.1:3000 with Caddy. The script
# therefore starts and proves a second pm2 process on the dedicated migration
# port first, then performs the port-owner swap in one guarded operation. If
# Caddy does not serve the app, it restores the original pm2 process on 3000.
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
RUNNER_GROUP="${PROCHARTS_RUNNER_GROUP:-ooo}"
RUNNER_USER="${PROCHARTS_RUNNER_USER:-${SUDO_USER:-$RUNNER_GROUP}}"
PUBLIC_PORT="${PROCHARTS_PORT:-3000}"
CADDY_PUBLIC_HOST="${PROCHARTS_PUBLIC_HOST:-procharts.thefiscalwire.com}"
BLUE_PORT="${PROCHARTS_BLUE_PORT:-3001}"
GREEN_PORT="${PROCHARTS_GREEN_PORT:-3002}"
LEGACY_PORT="${PROCHARTS_LEGACY_PORT:-3003}"
APP_NAME="${PROCHARTS_APP_NAME:-procharts-app}"
LEGACY_APP_NAME="${PROCHARTS_LEGACY_APP_NAME:-procharts-demo}"
APP_DIR="${PROCHARTS_APP_DIR:-$ROOT_DIR/app/procharts}"
ENV_FILE="${PROCHARTS_ENV_FILE:-/etc/procharts/app.env}"
TEMPLATE="${PROCHARTS_CADDYFILE_TEMPLATE:-$ROOT_DIR/infra/proxy/Caddyfile.tmpl}"
CADDYFILE="${PROCHARTS_CADDYFILE:-/etc/caddy/procharts.caddyfile}"
CADDY_ADMIN="${PROCHARTS_CADDY_ADMIN:-127.0.0.1:2019}"
CADDY_OVERRIDE="${PROCHARTS_CADDY_OVERRIDE:-/etc/systemd/system/caddy.service.d/override.conf}"
CADDY_LOG_DIR="${PROCHARTS_CADDY_LOG_DIR:-/var/log/caddy}"
CADDY_LOG_FILE="$CADDY_LOG_DIR/procharts.log"
MIGRATION_READY_ATTEMPTS="${PROCHARTS_MIGRATION_READY_ATTEMPTS:-40}"
PUBLIC_READY_ATTEMPTS="${PROCHARTS_PUBLIC_READY_ATTEMPTS:-20}"
HANDOFF_RETRY_DELAY_SECONDS="${PROCHARTS_HANDOFF_RETRY_DELAY_SECONDS:-0.25}"

require_command() {
  command -v "$1" >/dev/null 2>&1 || {
    echo "ERROR: '$1' is required for the Caddy migration." >&2
    return 1
  }
}

require_prerequisites() {
  [[ "$(id -u)" -eq 0 ]] || {
    echo "Run as root: sudo bash scripts/setup-vm-caddy.sh" >&2
    return 1
  }
  getent group "$RUNNER_GROUP" >/dev/null || {
    echo "Group '$RUNNER_GROUP' does not exist. Set PROCHARTS_RUNNER_GROUP to the Actions runner's group." >&2
    return 1
  }
  getent passwd "$RUNNER_USER" >/dev/null || {
    echo "User '$RUNNER_USER' does not exist. Set PROCHARTS_RUNNER_USER to the Actions runner user." >&2
    return 1
  }
  [[ "$RUNNER_USER" != root ]] || {
    echo "ERROR: the legacy app must run as the Actions runner user, not root." >&2
    return 1
  }
  [[ -f "$TEMPLATE" ]] || {
    echo "Missing $TEMPLATE. Run this from a checkout of the repository." >&2
    return 1
  }
  [[ "$MIGRATION_READY_ATTEMPTS" =~ ^[1-9][0-9]*$ ]] || {
    echo "ERROR: PROCHARTS_MIGRATION_READY_ATTEMPTS must be a positive integer." >&2
    return 1
  }
  [[ "$PUBLIC_READY_ATTEMPTS" =~ ^[1-9][0-9]*$ ]] || {
    echo "ERROR: PROCHARTS_PUBLIC_READY_ATTEMPTS must be a positive integer." >&2
    return 1
  }
  [[ "$HANDOFF_RETRY_DELAY_SECONDS" =~ ^[0-9]+([.][0-9]+)?$ ]] || {
    echo "ERROR: PROCHARTS_HANDOFF_RETRY_DELAY_SECONDS must be a nonnegative number." >&2
    return 1
  }
  [[ "$CADDY_PUBLIC_HOST" =~ ^[A-Za-z0-9.-]+$ ]] || {
    echo "ERROR: PROCHARTS_PUBLIC_HOST must be a hostname without a scheme, port, or path." >&2
    return 1
  }
  require_command curl || return 1
  require_command node || return 1
  require_command ps || return 1
  require_command ss || return 1
  require_command sudo || return 1
  require_command systemctl || return 1
}

install_caddy() {
  local installed_version=""
  echo "==> Installing Caddy"
  if command -v caddy >/dev/null 2>&1; then
    installed_version="$(caddy version | head -1)" || return 1
    echo "    already installed: $installed_version"
    return
  fi

  # Caddy's documented apt install. Fetching debian.deb.txt keeps the source
  # distro-aware (Ubuntu shares this path), and both files must be readable by
  # `_apt` or apt can silently ignore the repository.
  apt-get update -qq || return 1
  apt-get install -y -qq debian-keyring debian-archive-keyring apt-transport-https curl gnupg || return 1
  curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' |
    gpg --dearmor --yes -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg || return 1
  curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' \
    > /etc/apt/sources.list.d/caddy-stable.list || return 1
  chmod o+r /usr/share/keyrings/caddy-stable-archive-keyring.gpg || return 1
  chmod o+r /etc/apt/sources.list.d/caddy-stable.list || return 1
  apt-get update -qq || return 1
  apt-get install -y -qq caddy || return 1

  command -v caddy >/dev/null 2>&1 || {
    echo "Caddy install did not produce a caddy binary." >&2
    return 1
  }
}

port_is_listening() {
  local port="$1"
  ss -ltn "sport = :${port}" 2>/dev/null | grep -q LISTEN
}

caddy_owns_public_port() {
  ss -ltnp "sport = :${PUBLIC_PORT}" 2>/dev/null | grep -q 'users:(("caddy"'
}

show_listener() {
  ss -ltnp "sport = :$1" >&2 2>/dev/null || true
}

probe_app_port() {
  curl -fsS --max-time 5 "http://127.0.0.1:$1/" >/dev/null 2>&1
}

wait_for_app_port() {
  local port="$1" attempts="$2" attempt
  for ((attempt = 1; attempt <= attempts; attempt += 1)); do
    if probe_app_port "$port"; then
      return 0
    fi
    sleep "$HANDOFF_RETRY_DELAY_SECONDS"
  done
  return 1
}

probe_caddy_public() {
  local response
  response="$(
    curl -fsS --max-time 5 --header "Host: ${CADDY_PUBLIC_HOST}" \
      "http://127.0.0.1:${PUBLIC_PORT}/api/health" 2>/dev/null
  )" || return 1
  printf '%s' "$response" |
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
    '
}

wait_for_caddy_public() {
  local attempts="$1" attempt
  for ((attempt = 1; attempt <= attempts; attempt += 1)); do
    if probe_caddy_public; then
      return 0
    fi
    sleep "$HANDOFF_RETRY_DELAY_SECONDS"
  done
  return 1
}

wait_for_port_free() {
  local port="$1" attempts="$2" attempt
  for ((attempt = 1; attempt <= attempts; attempt += 1)); do
    if ! port_is_listening "$port"; then
      return 0
    fi
    sleep "$HANDOFF_RETRY_DELAY_SECONDS"
  done
  return 1
}

run_as_runner() {
  sudo -u "$RUNNER_USER" -H -- "$@"
}

runner_has_pm2() {
  run_as_runner bash -c 'command -v pm2 >/dev/null 2>&1'
}

pm2_process_exists() {
  run_as_runner pm2 describe "$1" >/dev/null 2>&1
}

listener_pid() {
  ss -ltnp "sport = :$1" 2>/dev/null |
    sed -nE 's/.*pid=([0-9]+).*/\1/p' |
    head -n 1
}

process_is_descendant_of() {
  local child="$1" ancestor="$2" parent="" depth
  [[ "$child" =~ ^[1-9][0-9]*$ && "$ancestor" =~ ^[1-9][0-9]*$ ]] || return 1

  for ((depth = 0; depth < 32; depth += 1)); do
    [[ "$child" == "$ancestor" ]] && return 0
    parent="$(ps -o ppid= -p "$child" 2>/dev/null | tr -d '[:space:]')"
    [[ "$parent" =~ ^[1-9][0-9]*$ && "$parent" != "$child" ]] || return 1
    child="$parent"
  done
  return 1
}

pm2_owns_port() {
  local process_name="$1" port="$2" process_pid="" socket_pid=""
  pm2_process_exists "$process_name" || return 1
  process_pid="$(run_as_runner pm2 pid "$process_name" 2>/dev/null | head -n 1)"
  socket_pid="$(listener_pid "$port")"
  process_is_descendant_of "$socket_pid" "$process_pid"
}

start_pm2_app() {
  local process_name="$1" port="$2" persist="${3:-true}"

  if pm2_process_exists "$process_name"; then
    run_as_runner pm2 delete "$process_name" >/dev/null || return 1
  fi

  if ! run_as_runner bash -c '
    set -eo pipefail
    env_file="$1"
    app_dir="$2"
    process_name="$3"
    listen_port="$4"
    if [[ -f "$env_file" ]]; then
      set -a
      # shellcheck disable=SC1090
      source "$env_file"
      set +a
    fi
    cd "$app_dir"
    exec pm2 start npm --name "$process_name" --time -- start -- -H 127.0.0.1 -p "$listen_port"
  ' bash "$ENV_FILE" "$APP_DIR" "$process_name" "$port"; then
    return 1
  fi
  [[ "$persist" == false ]] && return 0
  run_as_runner pm2 save >/dev/null || {
    echo "ERROR: pm2 could not persist $process_name for reboot." >&2
    return 1
  }
}

stop_pm2_app() {
  local process_name="$1"
  if pm2_process_exists "$process_name"; then
    run_as_runner pm2 delete "$process_name" >/dev/null || return 1
    run_as_runner pm2 save >/dev/null || {
      echo "ERROR: pm2 removed $process_name in memory but could not persist that removal." >&2
      return 1
    }
  fi
}

validate_caddyfile() {
  # Full validation provisions configured outputs. Because setup runs as root,
  # that would create the access log as root before the caddy service can open
  # it. Adapt is the side-effect-free syntax check; systemd start performs the
  # full provisioning check as the real service user.
  caddy adapt --config "$1" --adapter caddyfile >/dev/null
}

prepare_caddy_log_path() {
  mkdir -p "$CADDY_LOG_DIR" || return 1
  chown caddy:caddy "$CADDY_LOG_DIR" || return 1
  chmod 0755 "$CADDY_LOG_DIR" || return 1

  repair_caddy_log_file
}

repair_caddy_log_file() {
  local caddy_uid caddy_gid
  caddy_uid="$(id -u caddy)" || return 1
  caddy_gid="$(id -g caddy)" || return 1
  repair_regular_file_owner "$CADDY_LOG_FILE" "$caddy_uid" "$caddy_gid"
}

repair_regular_file_owner() {
  local file_path="$1" owner_uid="$2" owner_gid="$3"

  # Use O_NOFOLLOW plus descriptor-based ownership/mode changes. The log
  # directory is writable by caddy for rotation, so pathname checks followed by
  # root chown/chmod would leave a symlink-swap race.
  node - "$file_path" "$owner_uid" "$owner_gid" <<'NODE'
const fs = require("node:fs");

const [filePath, uidText, gidText] = process.argv.slice(2);
const uid = Number(uidText);
const gid = Number(gidText);
const baseFlags =
  fs.constants.O_RDWR | fs.constants.O_NONBLOCK | fs.constants.O_NOFOLLOW;
let descriptor;

try {
  for (let attempt = 0; attempt < 3 && descriptor === undefined; attempt += 1) {
    try {
      descriptor = fs.openSync(filePath, baseFlags);
    } catch (error) {
      if (error?.code !== "ENOENT") throw error;
      try {
        descriptor = fs.openSync(
          filePath,
          baseFlags | fs.constants.O_CREAT | fs.constants.O_EXCL,
          0o640,
        );
      } catch (createError) {
        if (createError?.code !== "EEXIST") throw createError;
      }
    }
  }

  if (descriptor === undefined) throw new Error("log path changed repeatedly");
  const metadata = fs.fstatSync(descriptor);
  if (!metadata.isFile()) throw new Error("log path is not a regular file");
  fs.fchownSync(descriptor, uid, gid);
  fs.fchmodSync(descriptor, 0o640);
} catch (error) {
  process.stderr.write(`ERROR: cannot safely prepare ${filePath}: ${error.message}\n`);
  process.exitCode = 1;
} finally {
  if (descriptor !== undefined) fs.closeSync(descriptor);
}
NODE
}

caddyfile_backend_port() {
  sed -nE 's/^[[:space:]]*reverse_proxy[[:space:]]+127[.]0[.]0[.]1:([0-9]+).*/\1/p' "$1" |
    head -n 1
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
            if (Array.isArray(value)) return value.forEach(visit);
            if (!value || typeof value !== "object") return;
            for (const [key, child] of Object.entries(value)) {
              if (key === "dial" && typeof child === "string") {
                const match = child.match(/^127[.]0[.]0[.]1:([0-9]+)$/);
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

healthy_caddyfile_backend() {
  local config="$1" backend_port=""
  [[ -f "$config" ]] || return 1
  validate_caddyfile "$config" || return 1
  backend_port="$(caddyfile_backend_port "$config")"
  [[ "$backend_port" =~ ^[0-9]+$ ]] || return 1
  probe_app_port "$backend_port" || return 1
  printf '%s\n' "$backend_port"
}

render_caddy_backend_file() {
  local backend_port="$1" destination="$2"
  sed "s/__ACTIVE_PORT__/${backend_port}/g" "$TEMPLATE" > "$destination" || return 1
  validate_caddyfile "$destination"
}

render_legacy_caddyfile() (
  local candidate previous had_existing=0
  candidate="$(mktemp)"
  previous="$(mktemp)"
  trap 'rm -f "$candidate" "$previous"' EXIT

  echo "==> Rendering $CADDYFILE for the outgoing app (127.0.0.1:${LEGACY_PORT})"
  if ! mkdir -p "$(dirname "$CADDYFILE")"; then
    return 1
  fi
  if [[ -f "$CADDYFILE" ]]; then
    cp "$CADDYFILE" "$previous" || return 1
    had_existing=1
  fi
  if ! render_caddy_backend_file "$LEGACY_PORT" "$candidate"; then
    return 1
  fi

  if ! install -o root -g "$RUNNER_GROUP" -m 0664 "$candidate" "$CADDYFILE"; then
    if ((had_existing != 0)); then
      install -o root -g "$RUNNER_GROUP" -m 0664 "$previous" "$CADDYFILE" ||
        echo "ERROR: failed legacy render also could not restore the exact prior Caddyfile." >&2
    else
      rm -f "$CADDYFILE"
    fi
    return 1
  fi
  echo "    validated"
)

configure_caddy_service() {
  mkdir -p "$(dirname "$CADDY_OVERRIDE")" || return 1
  if ! cat > "$CADDY_OVERRIDE" <<UNIT
[Service]
ExecStart=
ExecStart=/usr/bin/caddy run --config ${CADDYFILE} --adapter caddyfile
ExecReload=
ExecReload=/usr/bin/caddy reload --config ${CADDYFILE} --adapter caddyfile --force
UNIT
  then
    return 1
  fi
  systemctl daemon-reload || return 1
}

prepare_migration_app() {
  if port_is_listening "$LEGACY_PORT"; then
    if pm2_owns_port "$LEGACY_APP_NAME" "$LEGACY_PORT" && probe_app_port "$LEGACY_PORT"; then
      echo "==> Reusing healthy $LEGACY_APP_NAME on 127.0.0.1:${LEGACY_PORT}"
      return 0
    fi
    echo "ERROR: port ${LEGACY_PORT} is occupied by something other than a healthy $LEGACY_APP_NAME process." >&2
    show_listener "$LEGACY_PORT"
    return 1
  fi

  runner_has_pm2 || {
    echo "ERROR: pm2 is not installed for runner user '$RUNNER_USER'." >&2
    return 1
  }
  [[ -f "$APP_DIR/package.json" && -f "$APP_DIR/.next/BUILD_ID" ]] || {
    echo "ERROR: no built Next app exists at $APP_DIR; refusing to stop the live process." >&2
    return 1
  }
  [[ -f "$ENV_FILE" ]] && run_as_runner test -r "$ENV_FILE" || {
    echo "ERROR: $ENV_FILE is not readable; the migration app would start without its runtime config." >&2
    return 1
  }

  echo "==> Starting a second pm2 app on 127.0.0.1:${LEGACY_PORT} while ${PUBLIC_PORT} stays live"
  if ! start_pm2_app "$LEGACY_APP_NAME" "$LEGACY_PORT"; then
    run_as_runner pm2 delete "$LEGACY_APP_NAME" >/dev/null 2>&1 || true
    return 1
  fi
  if ! wait_for_app_port "$LEGACY_PORT" "$MIGRATION_READY_ATTEMPTS"; then
    echo "ERROR: $LEGACY_APP_NAME never served a page on port ${LEGACY_PORT}; the live app was not touched." >&2
    stop_pm2_app "$LEGACY_APP_NAME"
    return 1
  fi
  echo "    migration app is healthy"
}

start_caddy() {
  systemctl enable caddy >/dev/null || return 1
  systemctl restart caddy || return 1
}

refresh_running_caddy_config() (
  local backend_port="$1" candidate previous live_backend_port="" persisted_backend_port=""
  candidate="$(mktemp)"
  previous="$(mktemp)"
  trap 'rm -f "$candidate" "$previous"' EXIT

  cp "$CADDYFILE" "$previous" || return 1
  render_caddy_backend_file "$backend_port" "$candidate" || return 1
  if cmp -s "$candidate" "$CADDYFILE" && probe_caddy_public; then
    return 0
  fi

  if install -o root -g "$RUNNER_GROUP" -m 0664 "$candidate" "$CADDYFILE" &&
    systemctl reload caddy &&
    probe_caddy_public; then
    live_backend_port="$(running_caddy_backend_port 2>/dev/null || true)"
    if [[ "$live_backend_port" == "$backend_port" &&
      "$(caddyfile_backend_port "$CADDYFILE")" == "$backend_port" ]]; then
      echo "==> Refreshed Caddy's public route without changing backend 127.0.0.1:${backend_port}"
      return 0
    fi
  fi

  echo "ERROR: refreshed Caddy config did not pass its public route check; restoring the exact prior file." >&2
  if install -o root -g "$RUNNER_GROUP" -m 0664 "$previous" "$CADDYFILE" &&
    systemctl reload caddy; then
    live_backend_port="$(running_caddy_backend_port 2>/dev/null || true)"
    persisted_backend_port="$(caddyfile_backend_port "$CADDYFILE" 2>/dev/null || true)"
    if cmp -s "$previous" "$CADDYFILE" &&
      [[ "$live_backend_port" == "$backend_port" && "$persisted_backend_port" == "$backend_port" ]]; then
      echo "    exact prior Caddy config restored" >&2
      return 1
    fi
  fi
  echo "ERROR: prior Caddy config could not be confirmed; its backend process was left running." >&2
  return 1
)

start_caddy_from_persisted_backend() (
  local backend_port="$1" candidate previous live_backend_port="" was_enabled=0
  candidate="$(mktemp)"
  previous="$(mktemp)"
  trap 'rm -f "$candidate" "$previous"' EXIT

  cp "$CADDYFILE" "$previous" || return 1
  render_caddy_backend_file "$backend_port" "$candidate" || return 1
  if ! install -o root -g "$RUNNER_GROUP" -m 0664 "$candidate" "$CADDYFILE"; then
    if ! install -o root -g "$RUNNER_GROUP" -m 0664 "$previous" "$CADDYFILE" ||
      ! cmp -s "$previous" "$CADDYFILE"; then
      echo "ERROR: failed stopped-Caddy install also could not restore the exact prior config." >&2
    fi
    return 1
  fi
  if systemctl is-enabled caddy >/dev/null 2>&1; then
    was_enabled=1
  fi

  if systemctl restart caddy && wait_for_caddy_public "$PUBLIC_READY_ATTEMPTS"; then
    live_backend_port="$(running_caddy_backend_port 2>/dev/null || true)"
    if [[ "$live_backend_port" == "$backend_port" ]] && systemctl enable caddy >/dev/null; then
      return 0
    fi
  fi

  systemctl stop caddy >/dev/null 2>&1 || true
  if ((was_enabled == 0)); then
    systemctl disable caddy >/dev/null 2>&1 || {
      echo "ERROR: stopped-Caddy recovery failed and the unit's prior disabled state could not be restored." >&2
    }
  fi
  if ! install -o root -g "$RUNNER_GROUP" -m 0664 "$previous" "$CADDYFILE" ||
    ! cmp -s "$previous" "$CADDYFILE"; then
    echo "ERROR: stopped-Caddy recovery failed and its exact persisted config could not be restored." >&2
  fi
  return 1
)

restart_caddy_fallback() {
  local live_backend_port=""
  echo "==> Returning traffic to Caddy and the proven ${LEGACY_PORT} fallback" >&2
  # The restoration process is deliberately started without saving it. The
  # existing pm2 dump therefore still contains only the proven 3003 fallback,
  # and deleting this in-memory candidate must not replace that known-good dump.
  if pm2_process_exists "$APP_NAME"; then
    run_as_runner pm2 delete "$APP_NAME" >/dev/null 2>&1 || true
  fi
  if ! wait_for_port_free "$PUBLIC_PORT" "$PUBLIC_READY_ATTEMPTS"; then
    if probe_app_port "$PUBLIC_PORT"; then
      echo "       The restored pm2 process still owns ${PUBLIC_PORT}; leaving both boot paths intact." >&2
    else
      echo "ERROR: ${PUBLIC_PORT} is occupied but not healthy; Caddy could not reclaim it." >&2
    fi
    return 1
  fi
  if systemctl enable caddy >/dev/null &&
    systemctl restart caddy &&
    wait_for_caddy_public "$PUBLIC_READY_ATTEMPTS"; then
    live_backend_port="$(running_caddy_backend_port 2>/dev/null || true)"
    if [[ "$live_backend_port" == "$LEGACY_PORT" ]]; then
      echo "    Caddy fallback restored" >&2
      return 0
    fi
  fi

  # Caddy is the preferred fallback, but never discard the only process that
  # can still own the public port merely because its restart or Host probe
  # failed. Recreate an unpersisted pm2 candidate as the tertiary live path;
  # the reboot dump continues to retain the proven 3003 fallback for Caddy.
  echo "ERROR: Caddy could not prove the migration fallback; restoring an emergency pm2 process on ${PUBLIC_PORT}." >&2
  systemctl stop caddy >/dev/null 2>&1 || true
  if wait_for_port_free "$PUBLIC_PORT" "$PUBLIC_READY_ATTEMPTS" &&
    start_pm2_app "$APP_NAME" "$PUBLIC_PORT" false &&
    wait_for_app_port "$PUBLIC_PORT" "$MIGRATION_READY_ATTEMPTS"; then
    echo "    emergency pm2 process is serving ${PUBLIC_PORT}; setup still requires attention" >&2
  else
    echo "ERROR: neither Caddy nor the emergency pm2 process could reclaim ${PUBLIC_PORT}." >&2
  fi
  return 1
}

restore_original_pm2() {
  echo "==> Restoring $APP_NAME on 127.0.0.1:${PUBLIC_PORT}" >&2
  systemctl stop caddy >/dev/null 2>&1 || true
  wait_for_port_free "$PUBLIC_PORT" "$PUBLIC_READY_ATTEMPTS" || {
    echo "ERROR: port ${PUBLIC_PORT} did not become free during recovery." >&2
    show_listener "$PUBLIC_PORT"
    return 1
  }

  if ! start_pm2_app "$APP_NAME" "$PUBLIC_PORT" false ||
    ! wait_for_app_port "$PUBLIC_PORT" "$MIGRATION_READY_ATTEMPTS"; then
    echo "ERROR: the original pm2 service could not be restored; keeping Caddy enabled for fallback." >&2
    restart_caddy_fallback || true
    return 1
  fi

  if ! run_as_runner pm2 save >/dev/null; then
    echo "ERROR: the healthy original pm2 service could not be persisted; keeping Caddy enabled for fallback." >&2
    restart_caddy_fallback || true
    return 1
  fi

  # Caddy remains enabled until pm2 is running, saved and probed. A reboot at
  # any earlier point therefore returns to the already-proven 3003 fallback.
  if ! systemctl disable caddy >/dev/null 2>&1; then
    echo "ERROR: Caddy could not be disabled for reboot; keeping the migration fallback persisted." >&2
    return 1
  fi
  stop_pm2_app "$LEGACY_APP_NAME" || return 1
  echo "    original pm2 service restored" >&2
}

handoff_pm2_to_caddy() {
  local live_backend_port=""
  pm2_owns_port "$APP_NAME" "$PUBLIC_PORT" || {
    echo "ERROR: ${PUBLIC_PORT} is not owned by the pm2 process '$APP_NAME'." >&2
    show_listener "$PUBLIC_PORT"
    return 1
  }
  probe_app_port "$PUBLIC_PORT" || {
    echo "ERROR: the current app on ${PUBLIC_PORT} is not serving /; refusing the handoff." >&2
    return 1
  }

  prepare_migration_app || return 1

  # Recheck after preparing the duplicate. Nothing is removed unless both the
  # public process and its replacement are answering immediately beforehand.
  probe_app_port "$PUBLIC_PORT" && probe_app_port "$LEGACY_PORT" || {
    echo "ERROR: an app stopped answering before the handoff; the public process was not removed." >&2
    return 1
  }

  echo "==> Moving port ${PUBLIC_PORT} from pm2 to Caddy"
  if ! stop_pm2_app "$APP_NAME"; then
    restore_original_pm2 || true
    return 1
  fi
  if ! wait_for_port_free "$PUBLIC_PORT" "$PUBLIC_READY_ATTEMPTS"; then
    echo "ERROR: port ${PUBLIC_PORT} stayed occupied after stopping $APP_NAME." >&2
    show_listener "$PUBLIC_PORT"
    restore_original_pm2 || true
    return 1
  fi

  if start_caddy && wait_for_caddy_public "$PUBLIC_READY_ATTEMPTS"; then
    live_backend_port="$(running_caddy_backend_port 2>/dev/null || true)"
  fi
  if [[ "$live_backend_port" != "$LEGACY_PORT" ]]; then
    echo "ERROR: Caddy did not serve the migration app; rolling back to pm2." >&2
    restore_original_pm2 || true
    return 1
  fi

  echo "==> Caddy is serving $LEGACY_APP_NAME through 127.0.0.1:${PUBLIC_PORT}."
}

print_next_step() {
  cat <<DONE

==> VM setup is complete.

    Re-run the failed Deploy VM workflow. Its GHCR login step already succeeded,
    so no persistent personal token is required for an Actions release.

    The first release starts on blue (${BLUE_PORT}), gates it, points Caddy at it,
    and removes the two legacy pm2 process names only after the public probe passes.
DONE
}

main() {
  local existing_backend_port="" live_backend_port=""
  require_prerequisites || return 1
  install_caddy || return 1
  # This is deliberately top-level rather than part of fresh rendering: a
  # recovery rerun may reuse an existing 3001/3002/3003 backend and restart
  # Caddy without rendering a new file.
  prepare_caddy_log_path || return 1

  existing_backend_port="$(healthy_caddyfile_backend "$CADDYFILE" 2>/dev/null || true)"

  # Idempotency must be checked before rendering. Once a real release is live,
  # the persistent Caddyfile points at 3001/3002 and the migration process has
  # been removed. Overwriting it with 3003 would create an outage on restart.
  if caddy_owns_public_port; then
    [[ "$existing_backend_port" =~ ^[0-9]+$ ]] || {
      echo "ERROR: $CADDYFILE does not name a healthy loopback backend; refusing to treat setup as complete." >&2
      return 1
    }
    live_backend_port="$(running_caddy_backend_port)" || {
      echo "ERROR: Caddy owns ${PUBLIC_PORT}, but its live backend cannot be read from ${CADDY_ADMIN}." >&2
      return 1
    }
    [[ "$live_backend_port" == "$existing_backend_port" ]] || {
      echo "ERROR: persisted Caddy backend ${existing_backend_port} differs from live backend ${live_backend_port}." >&2
      return 1
    }
    configure_caddy_service || {
      echo "ERROR: Caddy is live but its service override could not be refreshed safely." >&2
      return 1
    }
    refresh_running_caddy_config "$existing_backend_port" || {
      echo "ERROR: Caddy owns ${PUBLIC_PORT}, but its public route could not be repaired and proved." >&2
      return 1
    }
    systemctl enable caddy >/dev/null || {
      echo "ERROR: Caddy is live but could not be enabled for reboot." >&2
      return 1
    }
    echo "==> Caddy already owns 127.0.0.1:${PUBLIC_PORT}; leaving its live backend unchanged."
    print_next_step
    return 0
  fi

  # A stopped Caddy after a real release is a recovery case, not a fresh
  # migration. Reuse the healthy persisted 3001/3002 backend; never rewrite it
  # to the retired 3003 process merely because the service is currently down.
  if [[ "$existing_backend_port" =~ ^[0-9]+$ ]]; then
    echo "==> Reusing healthy persisted Caddy backend 127.0.0.1:${existing_backend_port}"
    configure_caddy_service || return 1
    if port_is_listening "$PUBLIC_PORT"; then
      if [[ "$existing_backend_port" != "$LEGACY_PORT" ]]; then
        echo "ERROR: ${PUBLIC_PORT} is occupied while the persisted release backend is ${existing_backend_port}; refusing an ambiguous handoff." >&2
        show_listener "$PUBLIC_PORT"
        return 1
      fi
      # Caddy is stopped and pm2 still owns the public port. Refresh the same
      # persisted legacy backend before the guarded handoff starts Caddy.
      render_legacy_caddyfile || return 1
      handoff_pm2_to_caddy || return 1
    else
      start_caddy_from_persisted_backend "$existing_backend_port" || {
        echo "ERROR: Caddy did not recover the healthy persisted backend." >&2
        return 1
      }
    fi
    print_next_step
    return 0
  fi

  if ! port_is_listening "$PUBLIC_PORT"; then
    echo "ERROR: ${PUBLIC_PORT} is free and $CADDYFILE has no healthy backend; refusing to overwrite recovery state." >&2
    return 1
  fi

  # Prove and persist the duplicate before arming Caddy's systemd override. If
  # this step fails, a reboot still starts only the original pm2 process on 3000;
  # no service has been configured to claim its port.
  prepare_migration_app || return 1
  render_legacy_caddyfile || return 1
  configure_caddy_service || return 1
  handoff_pm2_to_caddy || return 1

  print_next_step
}

if [[ "${BASH_SOURCE[0]}" == "$0" ]]; then
  main "$@"
fi
