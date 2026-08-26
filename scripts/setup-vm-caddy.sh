#!/usr/bin/env bash
# One-time VM preparation for blue-green releases. Run as root on the production
# VM, from a checkout of this repository:
#
#   sudo bash scripts/setup-vm-caddy.sh
#
# Idempotent — safe to re-run. It installs Caddy and gives it the public port the
# Cloudflare Tunnel already targets, with the existing app moved behind it. The
# order is chosen so the site keeps serving throughout: the app must be
# answering on its migration port BEFORE Caddy claims the public port, or the
# tunnel briefly points at nothing.
set -euo pipefail

RUNNER_GROUP="${PROCHARTS_RUNNER_GROUP:-ooo}"
PUBLIC_PORT="${PROCHARTS_PORT:-3000}"
BLUE_PORT="${PROCHARTS_BLUE_PORT:-3001}"
# The outgoing pm2 app gets its OWN port, deliberately not a slot port. Parking
# it on the blue slot would make the first blue-green deploy pick blue, try to
# publish a port pm2 already holds, and fail. From this port it keeps serving
# through Caddy until the first release cuts away from it.
LEGACY_PORT="${PROCHARTS_LEGACY_PORT:-3003}"
CADDYFILE="${PROCHARTS_CADDYFILE:-/etc/caddy/procharts.caddyfile}"
ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
TEMPLATE="$ROOT_DIR/infra/proxy/Caddyfile.tmpl"

[[ "$(id -u)" -eq 0 ]] || {
  echo "Run as root: sudo bash scripts/setup-vm-caddy.sh" >&2
  exit 1
}
getent group "$RUNNER_GROUP" >/dev/null || {
  echo "Group '$RUNNER_GROUP' does not exist. Set PROCHARTS_RUNNER_GROUP to the Actions runner's group." >&2
  exit 1
}
[[ -f "$TEMPLATE" ]] || {
  echo "Missing $TEMPLATE. Run this from a checkout of the repository." >&2
  exit 1
}

echo "==> Installing Caddy"
if command -v caddy >/dev/null 2>&1; then
  echo "    already installed: $(caddy version | head -1)"
else
  # Caddy's documented apt install, verbatim. The sources list is fetched rather
  # than hardcoded so it tracks the distro; Ubuntu uses the same Cloudsmith path
  # as Debian. The two `chmod o+r` calls matter — apt reads these as `_apt` and
  # silently fails to see them otherwise.
  apt-get update -qq
  apt-get install -y -qq debian-keyring debian-archive-keyring apt-transport-https curl gnupg
  curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' |
    gpg --dearmor -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
  curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' \
    > /etc/apt/sources.list.d/caddy-stable.list
  chmod o+r /usr/share/keyrings/caddy-stable-archive-keyring.gpg
  chmod o+r /etc/apt/sources.list.d/caddy-stable.list
  apt-get update -qq
  apt-get install -y -qq caddy
fi

command -v caddy >/dev/null 2>&1 || {
  echo "Caddy install did not produce a caddy binary." >&2
  exit 1
}

echo "==> Rendering $CADDYFILE for the outgoing app (127.0.0.1:${LEGACY_PORT})"
mkdir -p "$(dirname "$CADDYFILE")" /var/log/caddy
chown caddy:caddy /var/log/caddy 2>/dev/null || true
sed "s/__ACTIVE_PORT__/${LEGACY_PORT}/g" "$TEMPLATE" > "$CADDYFILE"
# The deploy rewrites this file on every cutover, so the runner's group needs
# write access. Not world-writable, and it holds no secrets.
chown root:"$RUNNER_GROUP" "$CADDYFILE"
chmod 0664 "$CADDYFILE"
caddy validate --config "$CADDYFILE" --adapter caddyfile >/dev/null
echo "    validated"

echo "==> Pointing the caddy service at it"
mkdir -p /etc/systemd/system/caddy.service.d
cat > /etc/systemd/system/caddy.service.d/override.conf <<UNIT
[Service]
ExecStart=
ExecStart=/usr/bin/caddy run --config ${CADDYFILE} --adapter caddyfile
ExecReload=
ExecReload=/usr/bin/caddy reload --config ${CADDYFILE} --adapter caddyfile --force
UNIT
systemctl daemon-reload

echo "==> Checking the public port is free for Caddy"
command -v ss >/dev/null 2>&1 || {
  echo "ERROR: 'ss' (iproute2) is required to confirm ${PUBLIC_PORT} is free before Caddy binds it." >&2
  exit 1
}
if ss -ltn "sport = :${PUBLIC_PORT}" 2>/dev/null | grep -q LISTEN; then
  echo
  echo "    ${PUBLIC_PORT} is still in use — almost certainly the current pm2 app."
  ss -ltnp "sport = :${PUBLIC_PORT}" 2>/dev/null || true
  cat <<NEXT

    Caddy was installed and configured but NOT started, so the site keeps
    serving exactly as it does now. To finish, move the app to its migration
    port as the Actions runner user (NOT root), then re-run this script.
    ${LEGACY_PORT} is deliberately not a slot port, so the first blue-green
    release can take ${BLUE_PORT} without a collision:

      pm2 delete procharts-app
      cd ${ROOT_DIR}/app/procharts
      pm2 start npm --name procharts-app --time -- start -- -H 127.0.0.1 -p ${LEGACY_PORT}
      pm2 save
      curl -fsS http://127.0.0.1:${LEGACY_PORT}/   # confirm before continuing

      sudo bash ${ROOT_DIR}/scripts/setup-vm-caddy.sh

NEXT
  exit 0
fi

echo "==> Starting Caddy on 127.0.0.1:${PUBLIC_PORT}"
systemctl enable --now caddy
systemctl restart caddy
sleep 2
systemctl --no-pager --lines=5 status caddy || true

echo
if curl -fsS --max-time 5 "http://127.0.0.1:${PUBLIC_PORT}/" >/dev/null 2>&1; then
  echo "==> Caddy is serving the outgoing app through ${PUBLIC_PORT}."
else
  echo "WARNING: Caddy is up but ${PUBLIC_PORT} did not answer /api/health." >&2
  echo "         Check that something is listening on ${LEGACY_PORT}." >&2
fi

cat <<'DONE'

==> Remaining step, as the Actions runner user (not root):

      docker login ghcr.io -u <github-username>

    using a personal access token with read:packages scope.
    Then push to main, or re-run the Deploy VM workflow.

    The first release starts on the blue slot, gates it, points Caddy at it, and
    then removes the pm2 app this script left running. Traffic never drops.
DONE
