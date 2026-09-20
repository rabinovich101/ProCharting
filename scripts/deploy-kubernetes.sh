#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
OVERLAYS_DIR="$ROOT_DIR/infra/kubernetes/overlays"
NAMESPACE="${PROCHARTS_NAMESPACE:-procharting}"
HOST="${PROCHARTS_HOST:-}"
IMAGE_TAG="${PROCHARTS_IMAGE_TAG:-}"
MANIFEST_REVISION="${PROCHARTS_MANIFEST_REVISION:-}"
EXPECTED_CONTEXT="${PROCHARTS_KUBE_CONTEXT:-}"
SUPABASE_PROXY_TARGET="${PROCHARTS_SUPABASE_PROXY_TARGET:-}"
RENDER_ONLY="${PROCHARTS_RENDER_ONLY:-0}"
DRY_RUN_ONLY="${PROCHARTS_DRY_RUN_ONLY:-0}"
INGRESS_ENDPOINT="${PROCHARTS_INGRESS_ENDPOINT:-}"
VERIFY_PUBLIC_DNS="${PROCHARTS_VERIFY_PUBLIC_DNS:-0}"
VERIFY_GITHUB_ATTESTATIONS="${PROCHARTS_VERIFY_GITHUB_ATTESTATIONS:-0}"
ALLOW_REVISION_MISMATCH="${PROCHARTS_ALLOW_REVISION_MISMATCH:-0}"
APPLIED=0

APP_REPO="ghcr.io/rabinovich101/procharting-kubernetes-app"
MARKET_DATA_REPO="ghcr.io/rabinovich101/procharting-kubernetes-market-data"
SCANNER_REPO="ghcr.io/rabinovich101/procharting-kubernetes-scanner"
DATA_QUALITY_REPO="ghcr.io/rabinovich101/procharting-kubernetes-data-quality"
PYTHON_RUNNER_REPO="ghcr.io/rabinovich101/procharting-kubernetes-python-runner"

# ApplySet records exact membership in a metadata-only ConfigMap. This makes pruning work with
# server-side apply and prevents unrelated Secrets, controller children, or cluster-scoped objects
# from entering the release inventory.
export KUBECTL_APPLYSET=true
APPLYSET_PARENT="configmaps/procharting-release"
APPLYSET_ARGS=(--prune "--applyset=$APPLYSET_PARENT")

print_deployment_diagnostics() {
  echo "Deployment failed; current namespace state follows." >&2
  kubectl -n "$NAMESPACE" get pods,deployments,hpa,ingress >&2 || true
  kubectl -n "$NAMESPACE" get events --sort-by=.lastTimestamp --field-selector type=Warning >&2 || true
}

fail() {
  echo "ERROR: $*" >&2
  if [[ "$APPLIED" == "1" ]]; then
    APPLIED=0
    print_deployment_diagnostics
  fi
  exit 1
}

require_command() {
  command -v "$1" >/dev/null 2>&1 || fail "$1 is required."
}

valid_digest() {
  [[ "$1" =~ ^sha256:[0-9a-f]{64}$ ]]
}

valid_public_dns_name() {
  local host="$1" label
  local labels=()

  [[ ${#host} -le 253 && "$host" == *.* && "$host" != *..* ]] || return 1
  [[ ! "$host" =~ ^[0-9]+(\.[0-9]+){3}$ ]] || return 1
  case "$host" in
    localhost | *.localhost | *.local | *.localdomain | *.internal | *.home.arpa | \
      *.svc)
      return 1
      ;;
  esac

  IFS='.' read -r -a labels <<<"$host"
  for label in "${labels[@]}"; do
    [[ "$label" =~ ^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$ ]] || return 1
  done
}

valid_supabase_proxy_target() {
  local target="$1" host
  if [[ "$target" =~ ^https://([^/:]+)$ ]]; then
    host="${BASH_REMATCH[1]}"
    valid_public_dns_name "$host"
    return $?
  fi
  return 1
}

resolve_digest() {
  local configured="$1" repository="$2" resolved
  if [[ -n "$configured" ]]; then
    valid_digest "$configured" || fail "Invalid sha256 digest configured for $repository."
    printf '%s\n' "$configured"
    return
  fi

  require_command docker
  docker buildx version >/dev/null 2>&1 || fail "Docker Buildx is required to resolve image digests."
  resolved="$(
    docker buildx imagetools inspect \
      --format '{{json .Manifest.Digest}}' \
      "${repository}:${IMAGE_TAG}"
  )" || fail "Could not resolve ${repository}:${IMAGE_TAG}; authenticate to GHCR first."
  resolved="${resolved#\"}"
  resolved="${resolved%\"}"
  valid_digest "$resolved" || fail "Registry returned an invalid digest for $repository."
  printf '%s\n' "$resolved"
}

verify_image_index() {
  local repository="$1" digest="$2" expected_revision="$3"
  local index_json descriptors child_digest platform_os platform_arch image_json revision
  local found_amd64=0 found_arm64=0

  index_json="$(docker buildx imagetools inspect --raw "${repository}@${digest}")" ||
    fail "Could not inspect immutable image index ${repository}@${digest}."
  descriptors="$(python3 -c '
import json, sys
document = json.load(sys.stdin)
manifests = document.get("manifests")
if not isinstance(manifests, list):
    raise SystemExit("image is not a multi-platform index")
for manifest in manifests:
    platform = manifest.get("platform") or {}
    os_name = platform.get("os")
    architecture = platform.get("architecture")
    digest = manifest.get("digest")
    if os_name == "unknown" and architecture == "unknown":
        continue
    if not all(isinstance(value, str) and value for value in (digest, os_name, architecture)):
        raise SystemExit("image index has an invalid platform descriptor")
    print(f"{digest}\t{os_name}\t{architecture}")
' <<<"$index_json")" || fail "${repository}@${digest} has an invalid image index."
  [[ -n "$descriptors" ]] || fail "${repository}@${digest} has no runnable platform manifests."

  while IFS=$'\t' read -r child_digest platform_os platform_arch; do
    [[ "$child_digest" =~ ^sha256:[0-9a-f]{64}$ ]] ||
      fail "${repository}@${digest} contains an invalid child digest."
    [[ "$platform_os" == "linux" ]] ||
      fail "${repository}@${digest} contains unsupported platform ${platform_os}/${platform_arch}."
    case "$platform_arch" in
      amd64) found_amd64=$((found_amd64 + 1)) ;;
      arm64) found_arm64=$((found_arm64 + 1)) ;;
      *) fail "${repository}@${digest} contains unsupported platform linux/${platform_arch}." ;;
    esac

    image_json="$(docker buildx imagetools inspect \
      --format '{{json .Image}}' "${repository}@${child_digest}")" ||
      fail "Could not inspect ${repository}@${child_digest} configuration."
    revision="$(python3 -c '
import json, sys
document = json.load(sys.stdin)
labels = (document.get("config") or {}).get("Labels") or {}
revision = labels.get("org.opencontainers.image.revision")
if not isinstance(revision, str):
    raise SystemExit("revision label missing")
print(revision)
' <<<"$image_json")" || fail "${repository}@${child_digest} lacks revision provenance."
    [[ "$revision" == "$expected_revision" ]] ||
      fail "${repository}@${child_digest} revision $revision does not match $expected_revision."
  done <<<"$descriptors"

  [[ "$found_amd64" == "1" && "$found_arm64" == "1" ]] ||
    fail "${repository}@${digest} must contain exactly one linux/amd64 and one linux/arm64 manifest."
}

verify_github_attestation() {
  local repository="$1" digest="$2"
  gh attestation verify "oci://${repository}@${digest}" \
    --repo rabinovich101/ProCharting \
    --signer-workflow rabinovich101/ProCharting/.github/workflows/publish-kubernetes-images.yml \
    --source-ref refs/heads/main \
    --deny-self-hosted-runners \
    --bundle-from-oci >/dev/null ||
    fail "${repository}@${digest} lacks trusted GitHub build provenance."
}

[[ "$NAMESPACE" == "procharting" ]] || fail "PROCHARTS_NAMESPACE must remain procharting."
valid_public_dns_name "$HOST" ||
  fail "PROCHARTS_HOST must be a public lowercase DNS hostname."
[[ "$IMAGE_TAG" =~ ^sha-[0-9a-f]{40}$ ]] ||
  fail "PROCHARTS_IMAGE_TAG must be sha- followed by a full 40-character commit SHA."
[[ "$MANIFEST_REVISION" =~ ^[0-9a-f]{40}$ ]] ||
  fail "PROCHARTS_MANIFEST_REVISION must be a full 40-character commit SHA."
[[ "$VERIFY_PUBLIC_DNS" == "0" || "$VERIFY_PUBLIC_DNS" == "1" ]] ||
  fail "PROCHARTS_VERIFY_PUBLIC_DNS must be 0 or 1."
[[ "$VERIFY_GITHUB_ATTESTATIONS" == "0" || "$VERIFY_GITHUB_ATTESTATIONS" == "1" ]] ||
  fail "PROCHARTS_VERIFY_GITHUB_ATTESTATIONS must be 0 or 1."
[[ "$ALLOW_REVISION_MISMATCH" == "0" || "$ALLOW_REVISION_MISMATCH" == "1" ]] ||
  fail "PROCHARTS_ALLOW_REVISION_MISMATCH must be 0 or 1."
[[ -z "$INGRESS_ENDPOINT" || "$INGRESS_ENDPOINT" =~ ^[a-zA-Z0-9._:-]+$ ]] ||
  fail "PROCHARTS_INGRESS_ENDPOINT is invalid."
valid_supabase_proxy_target "$SUPABASE_PROXY_TARGET" ||
  fail "PROCHARTS_SUPABASE_PROXY_TARGET must be a public HTTPS origin on port 443."
IMAGE_REVISION="${IMAGE_TAG#sha-}"
if [[ "$IMAGE_REVISION" != "$MANIFEST_REVISION" && "$ALLOW_REVISION_MISMATCH" != "1" ]]; then
  fail "Image and manifest revisions must match unless the protected mismatch override is explicit."
fi
require_command kubectl

APP_DIGEST="$(resolve_digest "${PROCHARTS_APP_IMAGE_DIGEST:-}" "$APP_REPO")"
MARKET_DATA_DIGEST="$(resolve_digest "${PROCHARTS_MARKET_DATA_IMAGE_DIGEST:-}" "$MARKET_DATA_REPO")"
SCANNER_DIGEST="$(resolve_digest "${PROCHARTS_SCANNER_IMAGE_DIGEST:-}" "$SCANNER_REPO")"
DATA_QUALITY_DIGEST="$(resolve_digest "${PROCHARTS_DATA_QUALITY_IMAGE_DIGEST:-}" "$DATA_QUALITY_REPO")"
PYTHON_RUNNER_DIGEST="$(resolve_digest "${PROCHARTS_PYTHON_RUNNER_IMAGE_DIGEST:-}" "$PYTHON_RUNNER_REPO")"

RENDER_DIR="$(mktemp -d "$OVERLAYS_DIR/.render.XXXXXX")"
MANIFEST="$RENDER_DIR/manifest.yaml"
cleanup() {
  rm -rf "$RENDER_DIR"
}
trap cleanup EXIT

{
  printf '%s\n' \
    'apiVersion: kustomize.config.k8s.io/v1beta1' \
    'kind: Kustomization' \
    'resources:' \
    '  - ../production' \
    'commonAnnotations:' \
    "  procharting.io/manifest-revision: \"$MANIFEST_REVISION\"" \
    "  procharting.io/image-tag: \"$IMAGE_TAG\"" \
    'images:' \
    "  - name: $APP_REPO" \
    "    digest: $APP_DIGEST" \
    "  - name: $MARKET_DATA_REPO" \
    "    digest: $MARKET_DATA_DIGEST" \
    "  - name: $SCANNER_REPO" \
    "    digest: $SCANNER_DIGEST" \
    "  - name: $DATA_QUALITY_REPO" \
    "    digest: $DATA_QUALITY_DIGEST" \
    "  - name: $PYTHON_RUNNER_REPO" \
    "    digest: $PYTHON_RUNNER_DIGEST" \
    'patches:' \
    '  - target:' \
    '      group: networking.k8s.io' \
    '      version: v1' \
    '      kind: Ingress' \
    '      name: procharting' \
    '    patch: |-' \
    '      - op: replace' \
    '        path: /spec/rules/0/host' \
    "        value: $HOST" \
    '      - op: replace' \
    '        path: /spec/tls/0/hosts/0' \
    "        value: $HOST" \
    '  - target:' \
    '      group: networking.k8s.io' \
    '      version: v1' \
    '      kind: Ingress' \
    '      name: procharting-admin-login' \
    '    patch: |-' \
    '      - op: replace' \
    '        path: /spec/rules/0/host' \
    "        value: $HOST" \
    '      - op: replace' \
    '        path: /spec/tls/0/hosts/0' \
    "        value: $HOST" \
    'configMapGenerator:' \
    '  - name: procharting-app-config' \
    '    behavior: merge' \
    '    literals:' \
    "      - PROCHARTS_PUBLIC_ORIGIN=https://$HOST" \
    "      - PROCHARTS_EXPECTED_SUPABASE_PROXY_TARGET=$SUPABASE_PROXY_TARGET"
} > "$RENDER_DIR/kustomization.yaml"

kubectl kustomize "$RENDER_DIR" > "$MANIFEST"
[[ -s "$MANIFEST" ]] || fail "Kustomize rendered an empty manifest."

for expected_image in \
  "$APP_REPO@$APP_DIGEST" \
  "$MARKET_DATA_REPO@$MARKET_DATA_DIGEST" \
  "$SCANNER_REPO@$SCANNER_DIGEST" \
  "$DATA_QUALITY_REPO@$DATA_QUALITY_DIGEST" \
  "$PYTHON_RUNNER_REPO@$PYTHON_RUNNER_DIGEST"; do
  grep -Fq "image: $expected_image" "$MANIFEST" ||
    fail "Rendered manifest is missing immutable image $expected_image."
done
if grep -Eq 'charts\.example\.com|supabase\.example\.com|sha-0000000000000000000000000000000000000000|sha256:0{63}[1-5]' "$MANIFEST"; then
  fail "Rendered manifest still contains a source placeholder."
fi
if grep -Eq '^kind:[[:space:]]+Secret[[:space:]]*$' "$MANIFEST"; then
  fail "Rendered manifest must not contain Secret resources."
fi
if grep -Eq '^kind:[[:space:]]+Namespace[[:space:]]*$' "$MANIFEST"; then
  fail "Rendered releases must not contain the bootstrap Namespace."
fi
[[ "$(grep -Fc "host: $HOST" "$MANIFEST")" == "2" ]] ||
  fail "Rendered release must route both Ingress resources through $HOST."
[[ "$(grep -Fc -- "- $HOST" "$MANIFEST")" == "2" ]] ||
  fail "Rendered release must issue both Ingress TLS routes for $HOST."

if [[ "$RENDER_ONLY" == "1" ]]; then
  cat "$MANIFEST"
  exit 0
fi

[[ -n "$EXPECTED_CONTEXT" ]] || fail "PROCHARTS_KUBE_CONTEXT is required outside render-only mode."
require_command git
require_command curl
require_command docker
require_command python3
docker buildx version >/dev/null 2>&1 || fail "Docker Buildx is required to verify image provenance."
verify_image_index "$APP_REPO" "$APP_DIGEST" "$IMAGE_REVISION"
verify_image_index "$MARKET_DATA_REPO" "$MARKET_DATA_DIGEST" "$IMAGE_REVISION"
verify_image_index "$SCANNER_REPO" "$SCANNER_DIGEST" "$IMAGE_REVISION"
verify_image_index "$DATA_QUALITY_REPO" "$DATA_QUALITY_DIGEST" "$IMAGE_REVISION"
verify_image_index "$PYTHON_RUNNER_REPO" "$PYTHON_RUNNER_DIGEST" "$IMAGE_REVISION"
if [[ "$VERIFY_GITHUB_ATTESTATIONS" == "1" ]]; then
  require_command gh
  [[ -n "${GH_TOKEN:-}" ]] || fail "GH_TOKEN is required to verify GitHub build provenance."
  verify_github_attestation "$APP_REPO" "$APP_DIGEST"
  verify_github_attestation "$MARKET_DATA_REPO" "$MARKET_DATA_DIGEST"
  verify_github_attestation "$SCANNER_REPO" "$SCANNER_DIGEST"
  verify_github_attestation "$DATA_QUALITY_REPO" "$DATA_QUALITY_DIGEST"
  verify_github_attestation "$PYTHON_RUNNER_REPO" "$PYTHON_RUNNER_DIGEST"
fi
REPOSITORY_REVISION="$(git -C "$ROOT_DIR" rev-parse --verify HEAD)"
[[ "$REPOSITORY_REVISION" == "$MANIFEST_REVISION" ]] ||
  fail "Checked-out revision $REPOSITORY_REVISION does not match PROCHARTS_MANIFEST_REVISION $MANIFEST_REVISION."
[[ -z "$(git -C "$ROOT_DIR" status --porcelain --untracked-files=all -- infra/kubernetes scripts/deploy-kubernetes.sh)" ]] ||
  fail "Kubernetes release sources must be clean at PROCHARTS_MANIFEST_REVISION."
CURRENT_CONTEXT="$(kubectl config current-context)"
[[ "$CURRENT_CONTEXT" == "$EXPECTED_CONTEXT" ]] ||
  fail "Current context '$CURRENT_CONTEXT' does not match required context '$EXPECTED_CONTEXT'."

KUBERNETES_VERSION="$(kubectl version -o yaml)"
CLIENT_MINOR="$(
  awk '/^clientVersion:/{found=1; next} found && /^[[:space:]]+minor:/{gsub(/[\"+]/, "", $2); print $2; exit}' \
    <<<"$KUBERNETES_VERSION"
)"
SERVER_MINOR="$(
  awk '/^serverVersion:/{found=1; next} found && /^[[:space:]]+minor:/{gsub(/[\"+]/, "", $2); print $2; exit}' \
    <<<"$KUBERNETES_VERSION"
)"
[[ "$CLIENT_MINOR" =~ ^[0-9]+$ && "$SERVER_MINOR" =~ ^[0-9]+$ && "$SERVER_MINOR" -ge 29 ]] ||
  fail "Kubernetes 1.29 or newer is required for native sidecar containers."
((CLIENT_MINOR >= 29)) ||
  fail "kubectl 1.29 or newer is required for compatible ApplySet inventory."
if ((CLIENT_MINOR > SERVER_MINOR + 1 || SERVER_MINOR > CLIENT_MINOR + 1)); then
  fail "kubectl 1.$CLIENT_MINOR is outside the supported one-minor skew from server 1.$SERVER_MINOR."
fi

kubectl get namespace "$NAMESPACE" >/dev/null 2>&1 ||
  fail "Namespace $NAMESPACE must be bootstrapped before deployment; see infra/kubernetes/README.md."
for secret_verb in get list watch create update patch delete deletecollection; do
  SECRET_ACCESS_STATUS=0
  SECRET_ACCESS="$(kubectl auth can-i "$secret_verb" secrets --namespace "$NAMESPACE")" ||
    SECRET_ACCESS_STATUS=$?
  if [[ "$SECRET_ACCESS" == "no" ]] && ((SECRET_ACCESS_STATUS <= 1)); then
    continue
  fi
  if [[ "$SECRET_ACCESS" != "yes" ]] || ((SECRET_ACCESS_STATUS > 1)); then
    fail "Could not verify the deployment identity's Secret permissions."
  fi
  fail "Deployment identity must not be allowed to $secret_verb Secrets in $NAMESPACE."
done
kubectl get ingressclass nginx >/dev/null 2>&1 || fail "IngressClass nginx is not installed."
kubectl get clusterissuer letsencrypt-prod >/dev/null 2>&1 ||
  fail "cert-manager ClusterIssuer letsencrypt-prod is not installed."
kubectl wait --for=condition=Ready clusterissuer/letsencrypt-prod --timeout=2m >/dev/null ||
  fail "cert-manager ClusterIssuer letsencrypt-prod is not Ready."
kubectl get --raw /apis/metrics.k8s.io/v1beta1/nodes >/dev/null 2>&1 ||
  fail "metrics-server is unavailable; HPAs would not be operational."

LINUX_NODE_VERSIONS="$(
  kubectl get nodes \
    -o go-template='{{range .items}}{{if and (not .spec.unschedulable) (eq (index .metadata.labels "kubernetes.io/os") "linux")}}{{.metadata.name}}={{.status.nodeInfo.kubeletVersion}}={{index .metadata.labels "topology.kubernetes.io/zone"}}{{"\n"}}{{end}}{{end}}'
)"
[[ -n "$LINUX_NODE_VERSIONS" ]] || fail "No schedulable Linux nodes are available."
while IFS='=' read -r node_name kubelet_version zone; do
  [[ "$kubelet_version" =~ ^v1\.([0-9]+)\. ]] ||
    fail "Linux node $node_name reports unsupported kubelet version $kubelet_version."
  ((BASH_REMATCH[1] >= 29)) ||
    fail "Linux node $node_name must run kubelet 1.29 or newer for native sidecars."
  [[ -n "$zone" && "$zone" != "<no value>" ]] ||
    fail "Linux node $node_name must have topology.kubernetes.io/zone for API pod spreading."
done <<<"$LINUX_NODE_VERSIONS"

kubectl -n "$NAMESPACE" apply \
  --server-side \
  --dry-run=server \
  --field-manager=procharting-deployer \
  "${APPLYSET_ARGS[@]}" \
  -f "$MANIFEST"

if [[ "$DRY_RUN_ONLY" == "1" ]]; then
  echo "Kubernetes server-side dry-run passed for $CURRENT_CONTEXT."
  exit 0
fi

diagnostics() {
  local status=$?
  if [[ "$APPLIED" == "1" ]]; then
    APPLIED=0
    print_deployment_diagnostics
  fi
  exit "$status"
}
trap diagnostics ERR

diff_status=0
kubectl -n "$NAMESPACE" diff \
  --server-side \
  --field-manager=procharting-diff \
  --force-conflicts \
  -f "$MANIFEST" || diff_status=$?
[[ "$diff_status" -le 1 ]] || fail "kubectl diff failed."

apply_scanner_readers_first() {
  local readers_dir="$RENDER_DIR/scanner-readers"
  mkdir -p "$readers_dir"
  cp "$MANIFEST" "$readers_dir/manifest-source.yaml"
  cat > "$readers_dir/kustomization.yaml" <<'YAML'
apiVersion: kustomize.config.k8s.io/v1beta1
kind: Kustomization
resources:
  - manifest-source.yaml
patches:
  - target:
      kind: Deployment
      name: scanner-worker
    patch: |-
      $patch: delete
      apiVersion: apps/v1
      kind: Deployment
      metadata:
        name: scanner-worker
YAML
  kubectl kustomize "$readers_dir" > "$readers_dir/manifest.yaml" || return
  # Keep the old worker and ApplySet inventory until every reader accepts the new snapshot version.
  # The intermediate apply deliberately does not prune; the complete release below owns pruning.
  kubectl -n "$NAMESPACE" apply --server-side --field-manager=procharting-deployer \
    -f "$readers_dir/manifest.yaml" || return
  kubectl -n "$NAMESPACE" rollout status deployment/scanner --timeout=10m || return
  kubectl -n "$NAMESPACE" apply \
    --server-side \
    --field-manager=procharting-deployer \
    "${APPLYSET_ARGS[@]}" \
    -f "$MANIFEST"
}

APPLIED=1
apply_scanner_readers_first
DEPLOYMENTS=(procharting-app market-data market-data-worker scanner scanner-worker data-quality redis)
ROLLOUT_PIDS=()
for deployment in "${DEPLOYMENTS[@]}"; do
  kubectl -n "$NAMESPACE" rollout status "deployment/$deployment" --timeout=10m &
  ROLLOUT_PIDS+=("$!")
done
rollout_failed=0
for index in "${!ROLLOUT_PIDS[@]}"; do
  if ! wait "${ROLLOUT_PIDS[$index]}"; then
    echo "Rollout failed for deployment/${DEPLOYMENTS[$index]}." >&2
    rollout_failed=1
  fi
done
[[ "$rollout_failed" == "0" ]] || fail "One or more Deployments failed to roll out."

wait_for_available_replicas() {
  local deployment="$1" required="$2" attempts=60 available
  while ((attempts > 0)); do
    available="$(kubectl -n "$NAMESPACE" get deployment "$deployment" -o jsonpath='{.status.availableReplicas}')"
    if [[ "${available:-0}" =~ ^[0-9]+$ && "${available:-0}" -ge "$required" ]]; then
      return 0
    fi
    attempts=$((attempts - 1))
    sleep 5
  done
  fail "Deployment $deployment did not reach $required available replicas."
}

wait_for_available_replicas procharting-app 2
wait_for_available_replicas market-data 2
wait_for_available_replicas scanner 2

assert_deployment_image() {
  local deployment="$1" container_path="$2" expected="$3" actual
  actual="$(kubectl -n "$NAMESPACE" get deployment "$deployment" -o "jsonpath=${container_path}")"
  [[ "$actual" == "$expected" ]] || fail "$deployment is running unexpected image metadata."
}

assert_deployment_image procharting-app \
  '{.spec.template.spec.containers[?(@.name=="app")].image}' \
  "$APP_REPO@$APP_DIGEST"
for deployment in market-data market-data-worker; do
  assert_deployment_image "$deployment" \
    '{.spec.template.spec.containers[?(@.name=="market-data")].image}' \
    "$MARKET_DATA_REPO@$MARKET_DATA_DIGEST"
  assert_deployment_image "$deployment" \
    '{.spec.template.spec.initContainers[?(@.name=="python-runner")].image}' \
    "$PYTHON_RUNNER_REPO@$PYTHON_RUNNER_DIGEST"
done
for deployment in scanner scanner-worker; do
  assert_deployment_image "$deployment" \
    '{.spec.template.spec.containers[?(@.name=="scanner")].image}' \
    "$SCANNER_REPO@$SCANNER_DIGEST"
done
assert_deployment_image data-quality \
  '{.spec.template.spec.containers[?(@.name=="data-quality")].image}' \
  "$DATA_QUALITY_REPO@$DATA_QUALITY_DIGEST"

if [[ -z "$INGRESS_ENDPOINT" ]]; then
  for _ in $(seq 1 60); do
    INGRESS_ENDPOINT="$(
      kubectl -n "$NAMESPACE" get ingress procharting \
        -o jsonpath='{.status.loadBalancer.ingress[0].ip}'
    )"
    if [[ -z "$INGRESS_ENDPOINT" ]]; then
      INGRESS_ENDPOINT="$(
        kubectl -n "$NAMESPACE" get ingress procharting \
          -o jsonpath='{.status.loadBalancer.ingress[0].hostname}'
      )"
    fi
    [[ -n "$INGRESS_ENDPOINT" ]] && break
    sleep 5
  done
fi
[[ -n "$INGRESS_ENDPOINT" && "$INGRESS_ENDPOINT" =~ ^[a-zA-Z0-9._:-]+$ ]] ||
  fail "Ingress has no valid load-balancer endpoint; set PROCHARTS_INGRESS_ENDPOINT explicitly."

CURL_INGRESS_ROUTE=()
if [[ "$INGRESS_ENDPOINT" == *:* ]]; then
  CURL_INGRESS_ROUTE=(--resolve "${HOST}:443:[${INGRESS_ENDPOINT}]")
elif [[ "$INGRESS_ENDPOINT" =~ ^[0-9]+(\.[0-9]+){3}$ ]]; then
  CURL_INGRESS_ROUTE=(--resolve "${HOST}:443:${INGRESS_ENDPOINT}")
else
  CURL_INGRESS_ROUTE=(--connect-to "${HOST}:443:${INGRESS_ENDPOINT}:443")
fi

EXPECTED_SHA="${IMAGE_TAG#sha-}"
health_ok=0
health_deadline=$((SECONDS + 600))
while ((SECONDS < health_deadline)); do
  health="$(curl -fsS --connect-timeout 3 --max-time 8 "${CURL_INGRESS_ROUTE[@]}" "https://${HOST}/api/health" 2>/dev/null || true)"
  ready="$(curl -fsS --connect-timeout 3 --max-time 10 "${CURL_INGRESS_ROUTE[@]}" "https://${HOST}/api/ready" 2>/dev/null || true)"
  if grep -Fq '"status":"ok"' <<<"$health" &&
    grep -Fq "\"sha\":\"${EXPECTED_SHA}\"" <<<"$health" &&
    grep -Fq '"status":"ready"' <<<"$ready" &&
    grep -Fq "\"sha\":\"${EXPECTED_SHA}\"" <<<"$ready"; then
    health_ok=1
    break
  fi
  sleep 5
done
[[ "$health_ok" == "1" ]] ||
  fail "Ingress endpoint $INGRESS_ENDPOINT did not confirm release $IMAGE_TAG for host $HOST."

if [[ "$VERIFY_PUBLIC_DNS" == "1" ]]; then
  public_health="$(curl -fsS --connect-timeout 3 --max-time 8 "https://${HOST}/api/health")" ||
    fail "Public DNS health check failed for $HOST."
  public_ready="$(curl -fsS --connect-timeout 3 --max-time 10 "https://${HOST}/api/ready")" ||
    fail "Public DNS readiness check failed for $HOST."
  grep -Fq '"status":"ok"' <<<"$public_health" &&
    grep -Fq "\"sha\":\"${EXPECTED_SHA}\"" <<<"$public_health" &&
    grep -Fq '"status":"ready"' <<<"$public_ready" &&
    grep -Fq "\"sha\":\"${EXPECTED_SHA}\"" <<<"$public_ready" ||
    fail "Public DNS did not resolve to release $IMAGE_TAG."
fi

echo "Released $IMAGE_TAG with manifests at $MANIFEST_REVISION to $HOST through ingress $INGRESS_ENDPOINT on Kubernetes context $CURRENT_CONTEXT."
