#!/usr/bin/env bash
set -euo pipefail

# The caller has loaded app.env. This script never changes that file and never exposes the
# Docker socket to the web application. An unsuccessful candidate leaves the old collector up.
if [[ "${PROCHARTS_OBSERVABILITY_DEPLOY:-}" == off || "${PROCHARTS_OBSERVABILITY_DEPLOY:-}" == false ]]; then
  exit 0
fi

image_namespace="${PROCHARTS_IMAGE_NAMESPACE:-ghcr.io/rabinovich101}"
image="${PROCHARTS_OBSERVABILITY_IMAGE_REPO:-${image_namespace}/procharting-observability}:${PROCHARTS_IMAGE_TAG:?release tag is required}"
network="${PROCHARTS_SUPABASE_NETWORK:-supabase_default}"
candidate=procharts-observability-candidate
current=procharts-observability
previous=procharts-observability-previous
runtime_env="$(mktemp)"
chmod 600 "$runtime_env"
candidate_started=0
previous_renamed=0
cleanup() {
  rm -f "$runtime_env"
  if [[ "$candidate_started" == 1 ]]; then docker rm -f "$candidate" >/dev/null 2>&1 || true; fi
  if [[ "$previous_renamed" == 1 ]]; then docker rename "$previous" "$current" >/dev/null 2>&1 || true; fi
}
trap cleanup EXIT

# Derive a domain-specific token so the admin password is never installed in the collector.
node --input-type=module - "$runtime_env" <<'NODE'
import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
const password = process.env.PROCHARTS_ADMIN_PASSWORD?.trim();
const token = process.env.OBSERVABILITY_TOKEN?.trim() || (password ? createHash('sha256').update(`procharts-observability:${password}`).digest('hex') : '');
if (token.length < 32 || /[\r\n]/.test(token)) process.exit(1);
const values = { OBSERVABILITY_TOKEN: token, REDIS_URL: process.env.REDIS_URL || '', PROCHARTS_PUBLIC_ORIGIN: process.env.PROCHARTS_PUBLIC_ORIGIN || '' };
if (Object.values(values).some((value) => /[\r\n]/.test(value))) process.exit(1);
writeFileSync(process.argv[2], Object.entries(values).map(([key, value]) => `${key}=${value}`).join('\n') + '\n', { mode: 0o600 });
NODE

docker pull "$image" >/dev/null
docker rm -f "$candidate" >/dev/null 2>&1 || true
mounts=(--mount type=bind,src=/var/run/docker.sock,dst=/var/run/docker.sock,readonly)
groups=(--group-add 0)
if [[ -d /var/log/caddy ]]; then
  mounts+=(--mount type=bind,src=/var/log/caddy,dst=/host-caddy,readonly)
  groups+=(--group-add "$(stat -c '%g' /var/log/caddy)")
  if [[ -f /var/log/caddy/procharts.log ]]; then groups+=(--group-add "$(stat -c '%g' /var/log/caddy/procharts.log)"); fi
fi
if [[ -d /var/log/journal ]]; then mounts+=(--mount type=bind,src=/var/log/journal,dst=/host-journal/persistent,readonly); fi
if [[ -d /run/log/journal ]]; then mounts+=(--mount type=bind,src=/run/log/journal,dst=/host-journal/runtime,readonly); fi
docker run --detach --name "$candidate" --restart unless-stopped --network none \
  --add-host host.docker.internal:host-gateway \
  --read-only --cap-drop ALL --security-opt no-new-privileges:true --pids-limit 64 \
  --memory 192m --cpus 0.5 --log-driver json-file --log-opt max-size=10m --log-opt max-file=3 \
  --env-file "$runtime_env" "${mounts[@]}" "${groups[@]}" "$image" >/dev/null
candidate_started=1

ready=0
for ((attempt=1; attempt<=15; attempt+=1)); do
  if [[ "$(docker inspect --format '{{.State.Health.Status}}' "$candidate" 2>/dev/null)" == healthy ]]; then ready=1; break; fi
  sleep 2
done
if [[ "$ready" != 1 ]]; then
  echo 'Observability candidate did not pass its health check; previous collector retained.' >&2
  exit 1
fi

# Prove authentication and the retained Docker log transport, not only process liveness.
docker exec "$candidate" node --input-type=module -e '
  const response = await fetch("http://127.0.0.1:8096/snapshot?service=observability", {
    headers: { "x-procharts-observability-token": process.env.OBSERVABILITY_TOKEN },
    signal: AbortSignal.timeout(12000),
  });
  const snapshot = await response.json();
  const source = snapshot.logs?.sources?.find((item) => item.service === "observability");
  if (!response.ok || source?.status !== "available" || source.detail?.startsWith("Partial")) process.exit(1);
' >/dev/null

# Attach only once its API is ready. The short overlap has two compatible read-only collectors.
docker network disconnect none "$candidate"
docker network connect --alias observability "$network" "$candidate"
if docker inspect "$current" >/dev/null 2>&1; then
  docker rename "$current" "$previous"
  previous_renamed=1
fi
docker rename "$candidate" "$current"
candidate_started=0
previous_renamed=0
docker rm -f "$previous" >/dev/null 2>&1 || true
echo 'Observability collector ready on the internal service network.'
