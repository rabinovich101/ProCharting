#!/usr/bin/env bash
# One-time VM preparation for blue-green releases. Run as root on the production
# VM, from a checkout of this repository:
#
#   sudo bash scripts/setup-vm-caddy.sh
#
# Idempotent — safe to re-run. It installs Caddy and gives it the public port the
# Cloudflare Tunnel already targets, with the app moved to the blue slot behind
# it. The order is chosen so the site keeps serving throughout: the app must be
# answering on the blue slot BEFORE Caddy claims the public port, or the tunnel
# briefly points at nothing.
set -euo pipefail

RUNNER_GROUP="${PROCHARTS_RUNNER_GROUP:-ooo}"
PUBLIC_PORT="${PROCHARTS_PORT:-3000}"
BLUE_PORT="${PROCHARTS_BLUE_PORT:-3001}"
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
  apt-get update -qq
  apt-get install -y -qq debian-keyring debian-archive-keyring apt-transport-https curl gnupg
  curl -fsSL https://dl.cloudsmith.io/public/caddy/stable/gpg.key |
    gpg --dearmor -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
  echo "deb [signed-by=/usr/share/keyrings/caddy-stable-archive-keyring.gpg] https://dl.cloudsmith.io/public/caddy/stable/deb/debian any-version main" \
    > /etc/apt/sources.list.d/caddy-stable.list
  apt-get update -qq
  apt-get install -y -qq caddy
fi

echo "==> Rendering $CADDYFILE for the blue slot (127.0.0.1:${BLUE_PORT})"
mkdir -p "$(dirname "$CADDYFILE")" /var/log/caddy
chown caddy:caddy /var/log/caddy 2>/dev/null || true
sed "s/__ACTIVE_PORT__/${BLUE_PORT}/g" "$TEMPLATE" > "$CADDYFILE"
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
if ss -ltn "sport = :${PUBLIC_PORT}" 2>/dev/null | grep -q LISTEN; then
  echo
  echo "    ${PUBLIC_PORT} is still in use — almost certainly the current pm2 app."
  ss -ltnp "sport = :${PUBLIC_PORT}" 2>/dev/null || true
  cat <<NEXT

    Caddy was installed and configured but NOT started, so the site keeps
    serving exactly as it does now. To finish, move the app to the blue slot as
    the Actions runner user (NOT root), then re-run this script:

      pm2 delete procharts-app
      cd ${ROOT_DIR}/app/procharts
      pm2 start npm --name procharts-app --time -- start -- -H 127.0.0.1 -p ${BLUE_PORT}
      pm2 save
      curl -fsS http://127.0.0.1:${BLUE_PORT}/api/health   # confirm before continuing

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
if curl -fsS --max-time 5 "http://127.0.0.1:${PUBLIC_PORT}/api/health" >/dev/null 2>&1; then
  echo "==> Caddy is serving the blue slot through ${PUBLIC_PORT}."
else
  echo "WARNING: Caddy is up but ${PUBLIC_PORT} did not answer /api/health." >&2
  echo "         Check that something is listening on ${BLUE_PORT}." >&2
fi

cat <<'DONE'

==> Remaining step, as the Actions runner user (not root):

      docker login ghcr.io -u <github-username>

    using a personal access token with read:packages scope.
    Then push to main, or re-run the Deploy VM workflow.
DONE
