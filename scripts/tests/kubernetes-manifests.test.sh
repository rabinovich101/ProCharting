#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
BOOTSTRAP="$ROOT_DIR/infra/kubernetes/bootstrap"
BASE="$ROOT_DIR/infra/kubernetes/base"
PRODUCTION="$ROOT_DIR/infra/kubernetes/overlays/production"
VALIDATOR="$ROOT_DIR/scripts/validate-kubernetes.py"
KUBECONFORM_IMAGE="${KUBECONFORM_IMAGE:-ghcr.io/yannh/kubeconform@sha256:85dbef6b4b312b99133decc9c6fc9495e9fc5f92293d4ff3b7e1b30f5611823c}"
KUBERNETES_SCHEMA_VERSION="${KUBERNETES_SCHEMA_VERSION:-1.29.0}"

command -v kubectl >/dev/null 2>&1 || {
  echo "kubectl is required." >&2
  exit 1
}
REAL_KUBECTL="$(command -v kubectl)"
python3 -c 'import yaml' >/dev/null 2>&1 || {
  echo "PyYAML is required: python3 -m pip install PyYAML==6.0.2" >&2
  exit 1
}

OUTPUT_DIR="$(mktemp -d)"
cleanup() {
  rm -rf "$OUTPUT_DIR"
}
trap cleanup EXIT

"$REAL_KUBECTL" kustomize "$BASE" > "$OUTPUT_DIR/base.yaml"
"$REAL_KUBECTL" kustomize "$PRODUCTION" > "$OUTPUT_DIR/production-source.yaml"
"$REAL_KUBECTL" kustomize "$BOOTSTRAP" > "$OUTPUT_DIR/bootstrap.yaml"
[[ -s "$OUTPUT_DIR/bootstrap.yaml" && -s "$OUTPUT_DIR/base.yaml" && -s "$OUTPUT_DIR/production-source.yaml" ]]

python3 "$VALIDATOR" \
  --mode source \
  --source-tree "$ROOT_DIR/infra/kubernetes" \
  "$OUTPUT_DIR/bootstrap.yaml" \
  "$OUTPUT_DIR/base.yaml" \
  "$OUTPUT_DIR/production-source.yaml"

python3 - "$OUTPUT_DIR/base.yaml" <<'PY'
import sys
from pathlib import Path

import yaml

EXPECTED_POLICIES = {"market-data-egress", "scanner-egress", "data-quality-egress"}
EXPECTED_PORTS = {(5432, "TCP"), (6543, "TCP")}
EXPECTED_EXCEPTIONS = {
    "0.0.0.0/0": {
        "0.0.0.0/8",
        "10.0.0.0/8",
        "100.64.0.0/10",
        "127.0.0.0/8",
        "169.254.0.0/16",
        "172.16.0.0/12",
        "192.0.0.0/29",
        "192.0.0.170/31",
        "192.0.2.0/24",
        "192.88.99.0/24",
        "192.168.0.0/16",
        "198.18.0.0/15",
        "198.51.100.0/24",
        "203.0.113.0/24",
        "224.0.0.0/4",
        "240.0.0.0/4",
    },
    "::/0": {
        "::/96",
        "64:ff9b:1::/48",
        "100::/64",
        "2001:2::/48",
        "2001:10::/28",
        "2001:20::/28",
        "2001:db8::/32",
        "3fff::/20",
        "fc00::/7",
        "fe80::/10",
        "ff00::/8",
    },
}

documents = [
    document
    for document in yaml.safe_load_all(Path(sys.argv[1]).read_text(encoding="utf-8"))
    if isinstance(document, dict)
]
policies = [
    document
    for document in documents
    if document.get("kind") == "NetworkPolicy"
    and document.get("metadata", {}).get("name") in EXPECTED_POLICIES
]
assert sorted(document["metadata"]["name"] for document in policies) == sorted(EXPECTED_POLICIES)

for policy in policies:
    name = policy["metadata"]["name"]
    database_rules = [
        rule
        for rule in policy["spec"]["egress"]
        if any(port.get("port") in {5432, 6543} for port in rule.get("ports", []))
    ]
    assert len(database_rules) == 1, name
    rule = database_rules[0]
    assert {(port["port"], port["protocol"]) for port in rule["ports"]} == EXPECTED_PORTS
    assert all(set(peer) == {"ipBlock"} for peer in rule["to"]), name
    blocks = {peer["ipBlock"]["cidr"]: peer["ipBlock"] for peer in rule["to"]}
    assert set(blocks) == set(EXPECTED_EXCEPTIONS), name
    for cidr, expected in EXPECTED_EXCEPTIONS.items():
        assert set(blocks[cidr]["except"]) == expected, (name, cidr)
PY

python3 - "$OUTPUT_DIR/base.yaml" "$OUTPUT_DIR/unsafe-database-egress.yaml" <<'PY'
import sys
from pathlib import Path

import yaml

documents = [
    document
    for document in yaml.safe_load_all(Path(sys.argv[1]).read_text(encoding="utf-8"))
    if isinstance(document, dict)
]
policies = [
    document
    for document in documents
    if document.get("kind") == "NetworkPolicy"
    and document.get("metadata", {}).get("name")
    in {"market-data-egress", "scanner-egress", "data-quality-egress"}
]
assert len(policies) == 3
for policy in policies:
    database_rule = next(
        rule
        for rule in policy["spec"]["egress"]
        if any(port.get("port") == 5432 for port in rule.get("ports", []))
    )
    public_ipv4 = next(
        peer["ipBlock"]
        for peer in database_rule["to"]
        if peer.get("ipBlock", {}).get("cidr") == "0.0.0.0/0"
    )
    public_ipv4["except"].remove("10.0.0.0/8")
Path(sys.argv[2]).write_text(
    yaml.safe_dump_all(documents, explicit_start=True, sort_keys=False),
    encoding="utf-8",
)
PY
if python3 "$VALIDATOR" --mode source "$OUTPUT_DIR/unsafe-database-egress.yaml" \
  > /dev/null 2> "$OUTPUT_DIR/unsafe-database-egress-errors.txt"; then
  echo "Expected a database egress rule missing a private-range exclusion to be rejected." >&2
  exit 1
fi
for policy in market-data-egress scanner-egress data-quality-egress; do
  grep -Fq \
    "NetworkPolicy/$policy public database block 0.0.0.0/0 must exclude 10.0.0.0/8" \
    "$OUTPUT_DIR/unsafe-database-egress-errors.txt"
done

render_release() {
  local target="$1" output="$2"
  PROCHARTS_RENDER_ONLY=1 \
  PROCHARTS_HOST=charts.test.example \
  PROCHARTS_IMAGE_TAG=sha-1111111111111111111111111111111111111111 \
  PROCHARTS_MANIFEST_REVISION=1111111111111111111111111111111111111111 \
  PROCHARTS_SUPABASE_PROXY_TARGET="$target" \
  PROCHARTS_APP_IMAGE_DIGEST=sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa \
  PROCHARTS_MARKET_DATA_IMAGE_DIGEST=sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb \
  PROCHARTS_SCANNER_IMAGE_DIGEST=sha256:cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc \
  PROCHARTS_DATA_QUALITY_IMAGE_DIGEST=sha256:eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee \
  PROCHARTS_PYTHON_RUNNER_IMAGE_DIGEST=sha256:dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd \
    bash "$ROOT_DIR/scripts/deploy-kubernetes.sh" > "$output"
}

render_release https://supabase.test.example "$OUTPUT_DIR/production-release.yaml"
render_release https://supabase-alt.test.example "$OUTPUT_DIR/production-release-alt-config.yaml"

grep -Fq \
  'image: ghcr.io/rabinovich101/procharting-kubernetes-app@sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' \
  "$OUTPUT_DIR/production-release.yaml"
if grep -Fq 'image: ghcr.io/rabinovich101/procharting-app@' "$OUTPUT_DIR/production-release.yaml"; then
  echo "Kubernetes must not reuse the environment-specific VM app image repository." >&2
  exit 1
fi

python3 "$VALIDATOR" --mode release "$OUTPUT_DIR/production-release.yaml"
python3 "$VALIDATOR" --mode release "$OUTPUT_DIR/production-release-alt-config.yaml"

python3 - "$OUTPUT_DIR/production-release.yaml" "$OUTPUT_DIR/production-release-alt-config.yaml" <<'PY'
import re
import sys
from pathlib import Path

import yaml


def load(path: str) -> list[dict[str, object]]:
    return [
        document
        for document in yaml.safe_load_all(Path(path).read_text(encoding="utf-8"))
        if isinstance(document, dict)
    ]


def app_config_and_reference(path: str) -> tuple[str, str]:
    documents = load(path)
    config = next(
        document
        for document in documents
        if document.get("kind") == "ConfigMap"
        and str(document.get("metadata", {}).get("name", "")).startswith("procharting-app-config-")
    )
    deployment = next(
        document
        for document in documents
        if document.get("kind") == "Deployment"
        and document.get("metadata", {}).get("name") == "procharting-app"
    )
    name = str(config["metadata"]["name"])
    assert re.fullmatch(r"procharting-app-config-[a-z0-9]{10}", name), name
    assert config["data"]["PROCHARTS_ADMIN_CREDENTIALS_READ_ONLY"] == "1"
    assert config["data"]["BACKTESTER_TRUSTED_CLIENT_IP_HEADER"] == "x-real-ip"
    assert config["data"]["PROCHARTS_PUBLIC_ORIGIN"] == "https://charts.test.example"
    app_container = deployment["spec"]["template"]["spec"]["containers"][0]
    references = app_container["envFrom"]
    reference = next(item["configMapRef"]["name"] for item in references if "configMapRef" in item)
    assert next(item for item in app_container["env"] if item["name"] == "NODE_ENV") == {
        "name": "NODE_ENV",
        "value": "production",
    }
    expected_target = next(
        item
        for item in app_container["env"]
        if item["name"] == "PROCHARTS_EXPECTED_SUPABASE_PROXY_TARGET"
    )
    assert expected_target["valueFrom"]["configMapKeyRef"] == {
        "key": "PROCHARTS_EXPECTED_SUPABASE_PROXY_TARGET",
        "name": name,
    }
    startup = "\n".join(app_container["args"])
    assert "/app/.procharts-release-contract.json" in startup
    assert "${PROCHARTS_SUPABASE_PROXY_TARGET}" not in startup
    assert app_container["startupProbe"]["httpGet"]["path"] == "/api/health"
    assert app_container["readinessProbe"]["httpGet"]["path"] == "/api/health"
    assert app_container["livenessProbe"]["httpGet"]["path"] == "/api/health"
    return name, reference


first_name, first_reference = app_config_and_reference(sys.argv[1])
second_name, second_reference = app_config_and_reference(sys.argv[2])
assert first_name == first_reference
assert second_name == second_reference
assert first_name != second_name, "Config-only changes must produce a new pod-template reference"

assert all(document.get("kind") != "Namespace" for document in load(sys.argv[1]))

scanner_worker = next(
    document
    for document in load(sys.argv[1])
    if document.get("kind") == "Deployment"
    and document.get("metadata", {}).get("name") == "scanner-worker"
)
worker_env_from = scanner_worker["spec"]["template"]["spec"]["containers"][0]["envFrom"]
assert {"secretRef": {"name": "procharting-scanner-worker-database"}} in worker_env_from

for deployment in (
    document
    for document in load(sys.argv[1])
    if document.get("kind") == "Deployment"
    and document.get("metadata", {}).get("name")
    in {"market-data", "market-data-worker", "scanner", "scanner-worker"}
):
    container = deployment["spec"]["template"]["spec"]["containers"][0]
    assert container["startupProbe"]["httpGet"]["path"] == "/live"
    assert container["readinessProbe"]["httpGet"]["path"] == "/health"
    assert container["livenessProbe"]["httpGet"]["path"] == "/live"

admin_login_ingress = next(
    document
    for document in load(sys.argv[1])
    if document.get("kind") == "Ingress"
    and document.get("metadata", {}).get("name") == "procharting-admin-login"
)
admin_annotations = admin_login_ingress["metadata"]["annotations"]
assert admin_annotations["nginx.ingress.kubernetes.io/limit-rpm"] == "10"
assert admin_annotations["nginx.ingress.kubernetes.io/limit-burst-multiplier"] == "1"
admin_path = admin_login_ingress["spec"]["rules"][0]["http"]["paths"][0]
assert admin_path["path"] == "/admin/login"
assert admin_path["pathType"] == "Exact"
PY

for rejected_target in \
  http://supabase.test.example \
  http://kong:8000 \
  http://kong.procharting.svc.cluster.local:8000 \
  https://supabase.test.example:443 \
  https://supabase.test.example:8443 \
  http://kong:443 \
  https://10.0.0.1 \
  https://169.254.169.254 \
  https://foo.svc.cluster.local \
  https://metadata.google.internal \
  https://bad..example.com \
  https://UPPER.example.com; do
  if render_release "$rejected_target" /dev/null 2>/dev/null; then
    echo "Expected unsupported Supabase target $rejected_target to be rejected." >&2
    exit 1
  fi
done

if grep -Eq 'port:[[:space:]]+8000' "$OUTPUT_DIR/production-release.yaml"; then
  echo "The app NetworkPolicy must not admit an unmanaged in-namespace Kong service." >&2
  exit 1
fi

printf '%s\n' \
  'apiVersion: v1' \
  'kind: ConfigMap' \
  'metadata:' \
  '  name: leaked-secrets' \
  'data:' \
  '  ALPACA_SECRET_KEY: leaked' \
  '  SUPABASE_SERVICE_ROLE_KEY: leaked' \
  '  PROCHARTS_ADMIN_SESSION_SECRET: leaked' \
  '  SUPABASE_JWT_SECRET: leaked' \
  '  PROCHARTS_TRACKING_SALT: leaked' \
  '  DATABASE_URL: leaked' \
  > "$OUTPUT_DIR/sensitive-config.yaml"
if python3 "$VALIDATOR" --mode source "$OUTPUT_DIR/sensitive-config.yaml" \
  > /dev/null 2> "$OUTPUT_DIR/sensitive-errors.txt"; then
  echo "Expected sensitive ConfigMap keys to be rejected." >&2
  exit 1
fi
for sensitive_name in \
  ALPACA_SECRET_KEY \
  SUPABASE_SERVICE_ROLE_KEY \
  PROCHARTS_ADMIN_SESSION_SECRET \
  SUPABASE_JWT_SECRET \
  PROCHARTS_TRACKING_SALT \
  DATABASE_URL; do
  grep -Fq "$sensitive_name" "$OUTPUT_DIR/sensitive-errors.txt"
done

printf '%s\n' \
  'apiVersion: v1' \
  'kind: ConfigMap' \
  'metadata:' \
  '  name: public-config' \
  'data:' \
  '  NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: public' \
  > "$OUTPUT_DIR/public-config.yaml"
python3 "$VALIDATOR" --mode source "$OUTPUT_DIR/public-config.yaml" >/dev/null

grep -Fq 'export KUBECTL_APPLYSET=true' "$ROOT_DIR/scripts/deploy-kubernetes.sh"
[[ "$(grep -Fc '"${APPLYSET_ARGS[@]}"' "$ROOT_DIR/scripts/deploy-kubernetes.sh")" -eq 2 ]]
if grep -Fq 'PRUNE_ALLOWLIST' "$ROOT_DIR/scripts/deploy-kubernetes.sh"; then
  echo "Legacy allowlist pruning does not track server-side-applied inventory." >&2
  exit 1
fi
if grep -Eq 'kubectl([[:space:]]+-n[[:space:]]+[^[:space:]]+)?[[:space:]]+get[[:space:]]+secrets?([[:space:]]|$)|secret_has_key' \
  "$ROOT_DIR/scripts/deploy-kubernetes.sh"; then
  echo "The release deployer must not read Secret objects." >&2
  exit 1
fi

python3 - "$ROOT_DIR/.github/workflows/deploy-kubernetes.yml" <<'PY'
import sys
from pathlib import Path

import yaml

workflow = yaml.load(Path(sys.argv[1]).read_text(encoding="utf-8"), Loader=yaml.BaseLoader)
inputs = workflow["on"]["workflow_dispatch"]["inputs"]
assert inputs["manifest_revision"]["required"] == "true"

steps = workflow["jobs"]["deploy"]["steps"]
checkout = next(step for step in steps if step.get("name") == "Checkout")
assert checkout["with"]["ref"] == "${{ inputs.manifest_revision }}"
assert checkout["with"]["fetch-depth"] == "0"

trust = next(step for step in steps if step.get("name") == "Verify release commits are on protected main")
assert "git merge-base --is-ancestor" in trust["run"]

kubectl = next(step for step in steps if step.get("name") == "Install kubectl")
assert kubectl["with"]["version"] == "${{ vars.PROCHARTS_KUBECTL_VERSION }}"

deploy = next(step for step in steps if step.get("name") == "Deploy")
assert deploy["env"]["PROCHARTS_MANIFEST_REVISION"] == "${{ inputs.manifest_revision }}"
PY

REAL_DOCKER="$(command -v docker || true)"
FAKE_KUBECTL_CALLS="$OUTPUT_DIR/kubectl-calls.txt"
export REAL_KUBECTL REAL_DOCKER FAKE_KUBECTL_CALLS

git() {
  case "$*" in
    *"rev-parse --verify HEAD")
      printf '%s\n' "$PROCHARTS_MANIFEST_REVISION"
      ;;
    *"status --porcelain --untracked-files=all -- infra/kubernetes scripts/deploy-kubernetes.sh")
      return 0
      ;;
    *)
      echo "Unexpected fake git call: $*" >&2
      return 2
      ;;
  esac
}

kubectl() {
  printf '%s\n' "$*" >> "$FAKE_KUBECTL_CALLS"
  if [[ "${1:-}" == "kustomize" ]]; then
    "$REAL_KUBECTL" "$@"
    return
  fi
  case "$*" in
    "config current-context")
      printf '%s\n' test-context
      ;;
    "version -o yaml")
      printf '%s\n' \
        'clientVersion:' \
        "  minor: \"$FAKE_CLIENT_MINOR\"" \
        'serverVersion:' \
        "  minor: \"$FAKE_SERVER_MINOR\""
      ;;
    "get namespace procharting")
      return 0
      ;;
    "auth can-i "*" secrets --namespace procharting")
      printf '%s\n' "${FAKE_SECRET_ACCESS:-no}"
      ;;
    "get ingressclass nginx" | \
      "get clusterissuer letsencrypt-prod" | \
      "wait --for=condition=Ready clusterissuer/letsencrypt-prod --timeout=2m" | \
      "get --raw /apis/metrics.k8s.io/v1beta1/nodes")
      return 0
      ;;
    "get nodes -o go-template="*)
      printf 'linux-node=v1.%s.0=%s\n' "$FAKE_NODE_MINOR" "$FAKE_NODE_ZONE"
      ;;
    "-n procharting apply "*)
      return 0
      ;;
    *)
      echo "Unexpected fake kubectl call: $*" >&2
      return 2
      ;;
  esac
}

docker() {
  case "$*" in
    "buildx version")
      return 0
      ;;
    "buildx imagetools inspect --raw "*)
      printf '%s\n' \
        '{"manifests":[' \
        '{"digest":"sha256:eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee","platform":{"os":"linux","architecture":"amd64"}},' \
        '{"digest":"sha256:ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff","platform":{"os":"linux","architecture":"arm64"}}]}' | tr -d '\n'
      printf '\n'
      ;;
    "buildx imagetools inspect --format {{json .Image}} "*)
      printf '{"config":{"Labels":{"org.opencontainers.image.revision":"%s"}}}\n' \
        "${PROCHARTS_IMAGE_TAG#sha-}"
      ;;
    *)
      echo "Unexpected fake docker call: $*" >&2
      return 2
      ;;
  esac
}
export -f git kubectl docker

run_fake_dry_run() {
  local client_minor="$1" server_minor="$2" node_minor="${3:-$2}" node_zone="${4-zone-a}"
  FAKE_CLIENT_MINOR="$client_minor" \
  FAKE_SERVER_MINOR="$server_minor" \
  FAKE_NODE_MINOR="$node_minor" \
  FAKE_NODE_ZONE="$node_zone" \
  PROCHARTS_DRY_RUN_ONLY=1 \
  PROCHARTS_KUBE_CONTEXT=test-context \
  PROCHARTS_HOST=charts.test.example \
  PROCHARTS_IMAGE_TAG=sha-1111111111111111111111111111111111111111 \
  PROCHARTS_MANIFEST_REVISION=1111111111111111111111111111111111111111 \
  PROCHARTS_SUPABASE_PROXY_TARGET=https://supabase.test.example \
  PROCHARTS_APP_IMAGE_DIGEST=sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa \
  PROCHARTS_MARKET_DATA_IMAGE_DIGEST=sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb \
  PROCHARTS_SCANNER_IMAGE_DIGEST=sha256:cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc \
  PROCHARTS_DATA_QUALITY_IMAGE_DIGEST=sha256:eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee \
  PROCHARTS_PYTHON_RUNNER_IMAGE_DIGEST=sha256:dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd \
    bash "$ROOT_DIR/scripts/deploy-kubernetes.sh"
}

: > "$FAKE_KUBECTL_CALLS"
run_fake_dry_run 31 32 > /dev/null
grep -Fq -- '--dry-run=server' "$FAKE_KUBECTL_CALLS"
grep -Fq -- '--prune' "$FAKE_KUBECTL_CALLS"
grep -Fq -- '--applyset=configmaps/procharting-release' "$FAKE_KUBECTL_CALLS"
if grep -Fq 'get secret' "$FAKE_KUBECTL_CALLS"; then
  if grep -Fq -- '-n procharting get secret' "$FAKE_KUBECTL_CALLS"; then
    echo "The release preflight must not read Secrets." >&2
    exit 1
  fi
fi

if FAKE_SECRET_ACCESS=yes run_fake_dry_run 31 32 \
  > /dev/null 2> "$OUTPUT_DIR/secret-access-error.txt"; then
  echo "Expected a deployment identity with Secret read access to fail." >&2
  exit 1
fi
grep -Fq 'must not be allowed to get Secrets' "$OUTPUT_DIR/secret-access-error.txt"

if run_fake_dry_run 29 32 > /dev/null 2> "$OUTPUT_DIR/skew-error.txt"; then
  echo "Expected unsupported kubectl/server skew to fail." >&2
  exit 1
fi
grep -Fq 'outside the supported one-minor skew' "$OUTPUT_DIR/skew-error.txt"

if run_fake_dry_run 28 29 > /dev/null 2> "$OUTPUT_DIR/applyset-version-error.txt"; then
  echo "Expected kubectl 1.28 to fail the ApplySet compatibility gate." >&2
  exit 1
fi
grep -Fq 'kubectl 1.29 or newer' "$OUTPUT_DIR/applyset-version-error.txt"

if run_fake_dry_run 29 29 28 > /dev/null 2> "$OUTPUT_DIR/kubelet-error.txt"; then
  echo "Expected an old Linux kubelet to fail the native-sidecar gate." >&2
  exit 1
fi
grep -Fq 'must run kubelet 1.29 or newer' "$OUTPUT_DIR/kubelet-error.txt"

if run_fake_dry_run 29 29 29 '' > /dev/null 2> "$OUTPUT_DIR/zone-error.txt"; then
  echo "Expected a Linux node without a zone label to fail the topology gate." >&2
  exit 1
fi
grep -Fq 'must have topology.kubernetes.io/zone' "$OUTPUT_DIR/zone-error.txt"

if command -v kubeconform >/dev/null 2>&1; then
  kubeconform \
    -strict \
    -summary \
    -exit-on-error \
    -kubernetes-version "$KUBERNETES_SCHEMA_VERSION" \
    "$OUTPUT_DIR/bootstrap.yaml" \
    "$OUTPUT_DIR/base.yaml" \
    "$OUTPUT_DIR/production-source.yaml" \
    "$OUTPUT_DIR/production-release.yaml" \
    "$OUTPUT_DIR/production-release-alt-config.yaml"
elif [[ -n "$REAL_DOCKER" ]] && "$REAL_DOCKER" info >/dev/null 2>&1; then
  "$REAL_DOCKER" run --rm \
    -v "$OUTPUT_DIR:/manifests:ro" \
    "$KUBECONFORM_IMAGE" \
    -strict \
    -summary \
    -exit-on-error \
    -kubernetes-version "$KUBERNETES_SCHEMA_VERSION" \
    /manifests/bootstrap.yaml \
    /manifests/base.yaml \
    /manifests/production-source.yaml \
    /manifests/production-release.yaml \
    /manifests/production-release-alt-config.yaml
else
  echo "kubeconform or a running Docker engine is required for schema validation." >&2
  exit 1
fi

echo "Kubernetes manifest policy and schema checks passed."
