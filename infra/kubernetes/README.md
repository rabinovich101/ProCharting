# ProCharting production Kubernetes runbook

This package deploys the ProCharting web app, market-data API and worker, scanner API and worker,
the data-quality worker, Python compiler sidecar, and an ephemeral Redis cache into the `procharting` namespace. It does
not provision PostgreSQL or Supabase. The existing external Supabase/PostgreSQL system remains the
durable system of record.

Commands below are run from the repository root. Replace only values explicitly shown as shell
variables. The production application hostname in the checked-in example is
`charts.example.com`.

## Prerequisites

- Kubernetes 1.29 or newer and a `kubectl` context with permission to read Nodes and create
  namespaced workloads, Services, Ingresses, HPAs, PDBs, NetworkPolicies, and the metadata-only
  ApplySet ConfigMap. Every schedulable Linux node must run kubelet 1.29+ with the default-enabled
  `SidecarContainers` feature available because the Python compiler uses native sidecar lifecycle
  ordering, and must carry `topology.kubernetes.io/zone` because API pods use zone spreading. The
  CNI must enforce standard Kubernetes NetworkPolicy. A managed or multi-node cluster is strongly
  recommended.
- Bash, `curl`, Git, and `kubectl` 1.29+ with built-in Kustomize support. The kubectl client must be
  within one minor of the production API server; the 1.29 floor also avoids incompatible early
  ApplySet inventory formats. Docker Buildx is required when the deployer is not given all five
  image digests explicitly.
- [ingress-nginx](https://kubernetes.github.io/ingress-nginx/) installed with IngressClass
  `nginx` in namespace `ingress-nginx` (the ingress NetworkPolicy selects that namespace). The
  public load balancer must accept ports 80 and 443. The controller must derive `X-Real-IP` only
  from the actual client address or a forwarded address supplied by a trusted upstream. When a
  load balancer or CDN is in front of nginx, enable real-IP/forwarded-header processing and set
  `proxy-real-ip-cidr` to that provider's exact current CIDRs; never trust `0.0.0.0/0` or `::/0`.
  This is a security and availability prerequisite because admin login, backtester creation, and
  scanner-export limits are keyed by the sanitized `X-Real-IP`: a spoofable header bypasses the
  limits, while a shared load-balancer IP can collapse every caller into one bucket. The dedicated
  exact-path `/admin/login` Ingress also enforces ten requests per minute per nginx client identity
  before the shared Redis limiter runs.
- [cert-manager](https://cert-manager.io/) installed with a Ready production `ClusterIssuer` named
  `letsencrypt-prod`, matching the production Ingress annotation.
- [metrics-server](https://github.com/kubernetes-sigs/metrics-server) serving the resource metrics
  API; the HPAs cannot operate without it.
- DNS control for `charts.example.com`.
- An external Supabase gateway and PostgreSQL database. Cluster nodes/pods must resolve and reach
  the gateway over HTTPS and PostgreSQL over TLS. Allowlist the cluster's stable egress addresses
  where the provider requires it. Backups and point-in-time recovery must be enabled before
  migration. The package does not create a `kong` Service. The provider-neutral base supports only
  a public HTTPS gateway and publicly routed PostgreSQL/pooler endpoints on TCP 5432/6543. A private
  gateway or database requires a separately reviewed additive NetworkPolicy overlay: use exact
  destination CIDRs for VPC endpoints, or a `namespaceSelector` and `podSelector` in the same peer
  for an owned in-cluster service. Never broaden the base rules to enable one environment.
- Four existing GHCR repositories and release images tagged exactly `sha-<40 lowercase hex>`.
  They are `procharting-kubernetes-app`, `procharting-kubernetes-market-data`,
  `procharting-kubernetes-scanner`, `procharting-kubernetes-data-quality`, and `procharting-kubernetes-python-runner`. Do not reuse the VM
  repositories: the app's baked origin differs and the VM publisher can otherwise overwrite a
  Kubernetes tag with a single-platform artifact. The release process must never overwrite a tag;
  deployment resolves it and pins the resulting multi-architecture index digest. The pull token
  needs only `read:packages`; builders also need `write:packages`.

Check the cluster dependencies before a release:

```bash
kubectl config current-context
kubectl version
kubectl cluster-info
kubectl get nodes -L kubernetes.io/os -o wide
kubectl get ingressclass nginx
kubectl get clusterissuer letsencrypt-prod
kubectl wait --for=condition=Ready clusterissuer/letsencrypt-prod --timeout=2m
kubectl get apiservice v1beta1.metrics.k8s.io
kubectl top nodes
```

Select the intended context explicitly and inspect it before continuing. Never deploy merely
because the current context happens to be reachable.

Use a dedicated deployment identity, not a cluster-admin kubeconfig. In `procharting`, it needs
`get/list/watch/create/update/patch/delete` on the release kinds (ConfigMaps, ServiceAccounts,
Services, Deployments, HPAs, PDBs, Ingresses, and NetworkPolicies), plus read-only access to Pods
and Events for rollout diagnostics. Cluster-wide reads are limited to the target Namespace, Nodes,
the `nginx` IngressClass, the `letsencrypt-prod` ClusterIssuer, and the resource-metrics discovery
endpoint. `kubectl auth can-i` also needs permission to create
SelfSubjectAccessReviews. Grant no Secret verbs: the deployer explicitly rejects
`get/list/watch/create/update/patch/delete/deletecollection` before server-side apply.
Bootstrap/secret-management remains a
separate identity. Creating workloads is inherently privileged because a workload can reference
namespace Secrets, so protected-main ancestry, environment approval, and the immutable checkout are
still mandatory even with this narrower RBAC boundary.

## Required Secrets

No `Secret` object or credential is committed by this package. Provision these names in namespace
`procharting` before deploying workloads:

| Secret                    | Required keys                                                      | Consumers                                     |
| ------------------------- | ------------------------------------------------------------------ | --------------------------------------------- |
| `procharting-app-secrets` | `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` | Web app only, through `envFrom`               |
| `procharting-database`    | `DATABASE_URL`                                                     | Market-data API/worker, scanner API, and data-quality pods   |
| `procharting-scanner-worker-database` | `DATABASE_URL`                                      | Scanner worker; direct/session-mode URL only  |
| `ghcr-pull`               | `.dockerconfigjson` (type `kubernetes.io/dockerconfigjson`)        | All GHCR workload pods via `imagePullSecrets` |

`procharting-market-data-secrets` is optional. When Alpaca data is enabled it must contain the
preferred keys `ALPACA_API_KEY` and `ALPACA_SECRET_KEY`; it is consumed by market-data and data-quality pods.
Do not create blank provider keys.

`procharting-data-quality-secrets` is optional. Set `DATA_QUALITY_GITHUB_TOKEN` there to enable
issue notifications in the configured `DATA_QUALITY_GITHUB_REPOSITORY` (default
`rabinovich101/ProCharting`). The token needs issue write access to that repository. An optional
`DATA_QUALITY_ALERT_WEBHOOK_URL` enables webhook notifications. Without either delivery credential,
quality incidents remain available through the service's persistent issue ledger and JSON logs.
The worker exposes `/live`, bounded `/health`, `/status`, `/issues`, and `/metrics` on port 8095;
there is no public Service or Ingress. Inspect it with `kubectl port-forward deployment/data-quality 8095:8095`. The default concurrency is two, with a six-connection database pool. Apply migration
`037_data_quality.sql` before starting the worker. It continuously audits every configured interval;
`DATA_QUALITY_INTERVALS` and `SCANNER_SNAPSHOT_INTERVALS` can narrow coverage deliberately.

The app Secret may also carry only the server-side keys required by enabled features, for example
`SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `PROCHARTS_ADMIN_USERNAME`,
`PROCHARTS_ADMIN_PASSWORD`, `PROCHARTS_ADMIN_SESSION_SECRET`, `PROCHARTS_TRACKING_SALT`,
`FINNHUB_API_KEY`, `ALPACA_API_KEY`, and `ALPACA_SECRET_KEY`. Prefer the canonical names shown;
never expose service-role, admin, or provider credentials through `NEXT_PUBLIC_*` keys. The two
keys in the table remain the minimum deployment contract.

`SEC_EDGAR_USER_AGENT` is optional and not a secret, but it belongs in the same app environment.
It is the User-Agent `/api/stocks/events` sends to SEC EDGAR for the VWAP Earnings anchor, and
defaults to `ProCharting/1.0`. Set it to `<App name> <contact email>` in production:
`www.sec.gov` refuses requests without a contact, while `data.sec.gov` and `efts.sec.gov` accept
the default.

Bootstrap the namespace separately from application releases. This is the only layer that needs
permission to create or update the cluster-scoped Namespace, and its restricted Pod Security
labels are pinned to Kubernetes v1.29 so control-plane upgrades cannot silently change policy:

```bash
kubectl apply -k infra/kubernetes/bootstrap
```

Prefer a cluster-integrated secret manager. For a manual bootstrap, export values in the operator's
shell and create Secrets without putting values in source control:

```bash
: "${NEXT_PUBLIC_SUPABASE_URL:?required}"
: "${NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY:?required}"
: "${DATABASE_URL:?required}"
: "${SCANNER_WORKER_DATABASE_URL:?required direct or session-mode PostgreSQL URL}"
: "${GHCR_USERNAME:?required}"
: "${GHCR_TOKEN:?required}"

kubectl -n procharting create secret generic procharting-app-secrets \
  --from-literal=NEXT_PUBLIC_SUPABASE_URL="${NEXT_PUBLIC_SUPABASE_URL}" \
  --from-literal=NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY="${NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY}"

kubectl -n procharting create secret generic procharting-database \
  --from-literal=DATABASE_URL="${DATABASE_URL}"

kubectl -n procharting create secret generic procharting-scanner-worker-database \
  --from-literal=DATABASE_URL="${SCANNER_WORKER_DATABASE_URL}"

kubectl -n procharting create secret docker-registry ghcr-pull \
  --docker-server=ghcr.io \
  --docker-username="${GHCR_USERNAME}" \
  --docker-password="${GHCR_TOKEN}"

kubectl -n procharting create secret generic procharting-market-data-secrets \
  --from-literal=ALPACA_API_KEY="${ALPACA_API_KEY}" \
  --from-literal=ALPACA_SECRET_KEY="${ALPACA_SECRET_KEY}"
```

The last command is unnecessary when Alpaca is disabled. Use your secret manager's rotation path
or an idempotent `kubectl create ... --dry-run=client -o yaml | kubectl apply -f -` pipeline for
updates. Environment variables from a Secret do not update a running container, so restart only
its consumers after rotation and wait for readiness.

The release credential deliberately has no `get`, `list`, or `watch` access to Secrets. The
deployer never reads Secret objects or values: a missing Secret prevents pod creation, and missing
required keys prevent startup or readiness, so the ordinary rollout and public readiness gates
fail the release. Validate key names with the separately authorized bootstrap/secret-management
identity before deployment. Kubernetes also sets `PROCHARTS_ADMIN_CREDENTIALS_READ_ONLY=1`; rotate
admin credentials through the external Secret and restart the app rather than writing divergent
per-replica credential files.

```bash
# App Secret rotation
kubectl -n procharting rollout restart deployment/procharting-app

# Database Secret rotation
kubectl -n procharting rollout restart \
  deployment/market-data deployment/market-data-worker \
  deployment/scanner

# Direct/session-mode scanner worker database Secret rotation
kubectl -n procharting rollout restart deployment/scanner-worker

# Optional market-data provider Secret rotation
kubectl -n procharting rollout restart deployment/market-data deployment/market-data-worker
```

With the separately authorized secret-management identity, list key names without disclosing their
values:

```bash
kubectl -n procharting get secret procharting-app-secrets \
  -o go-template='{{range $key, $value := .data}}{{$key}}{{"\n"}}{{end}}'
kubectl -n procharting get secret procharting-database \
  -o go-template='{{range $key, $value := .data}}{{$key}}{{"\n"}}{{end}}'
kubectl -n procharting get secret procharting-scanner-worker-database \
  -o go-template='{{range $key, $value := .data}}{{$key}}{{"\n"}}{{end}}'
kubectl -n procharting get secret ghcr-pull \
  -o jsonpath='{.type}{"\n"}'
```

## Build and publish immutable images

Production images are published only by the protected manual
`.github/workflows/publish-kubernetes-images.yml` workflow. Configure its
`kubernetes-production` environment with required approval and restrict deployments to protected
`main`. Dispatch it from `main` with the exact protected-main commit and the canonical public
Supabase origin:

```bash
export GIT_SHA="$(git rev-parse --verify HEAD)"
[[ "${GIT_SHA}" =~ ^[0-9a-f]{40}$ ]]
git merge-base --is-ancestor "${GIT_SHA}" origin/main
: "${PROCHARTS_SUPABASE_PROXY_TARGET:?required}"

gh workflow run publish-kubernetes-images.yml \
  --ref main \
  -f revision="${GIT_SHA}" \
  -f supabase_proxy_target="${PROCHARTS_SUPABASE_PROXY_TARGET}"
```

The web image has one critical build-time input:
`PROCHARTS_SUPABASE_PROXY_TARGET`. Next.js freezes the `/auth/v1`, `/rest/v1`, `/storage/v1`, and
`/realtime/v1` rewrite destinations into `.next/routes-manifest.json`. Setting or changing this
variable only on the Kubernetes Deployment does **not** change those routes. Build the web image
with the exact Supabase gateway URL that pods can resolve and reach; never ship the default
`http://127.0.0.1:8000`. The build validates all four actual rewrite destinations and emits the
Git SHA and baked gateway into the root-owned, read-only
`/app/.procharts-release-contract.json`. Health, readiness, and the Deployment startup guard read
that image-owned file, so keys injected through `procharting-app-secrets` cannot forge build
identity or redirect only the readiness probe. The startup guard also requires the contract target
to equal the cluster's explicit ConfigMap value. `NODE_ENV=production` is also an explicit pod
environment entry, so a colliding Secret key cannot downgrade secure admin session cookies. The
target value is a non-secret origin with no
credentials, path, query, or fragment and must use a lowercase public DNS name with `https://host`
only. Explicit/default ports, HTTP, IP literals, and cluster-local/reserved DNS suffixes are
rejected so build and deployment canonicalization cannot diverge. A
private or in-cluster Supabase deployment needs a separately reviewed overlay with selectors and
policies for that owned gateway; this package deliberately does not isolate or modify an existing
Kong installation.

The publisher builds `linux/amd64` and `linux/arm64` from digest-addressed remote Git contexts at
that exact commit, passes `GIT_SHA` to all five Dockerfiles, and enables maximum BuildKit provenance
plus SPDX SBOMs. It captures each candidate digest once, validates the exact platform/attestation
layout, revision label, source commit, Dockerfile, build arguments, resolved dependencies, and
builder identity, then creates a GitHub keyless artifact attestation. Only digest references are
verified and smoke-tested before promotion. A pre-existing signed candidate is reused only after
the same checks; a pre-existing final `sha-<40hex>` tag must already name that exact digest or the
workflow refuses to overwrite it.

The workflow summary records the five immutable repository digests. Preserve that summary with the
release and supply those digests to deployment when an explicit handoff is required. Never publish
production Kubernetes images with an operator-local `docker buildx --push`: that bypasses protected
source, signed provenance, SBOM validation, and the immutable-tag collision gate. Local single-
platform builds are suitable only for tests and must use non-release tags.

## Database migration gate

The scanner worker's PostgreSQL advisory lock is session-scoped. Its dedicated
`procharting-scanner-worker-database` URL must resolve to direct PostgreSQL (normally port 5432) or
a pooler explicitly configured for session mode. Never point it at Supavisor/PgBouncer transaction
mode on port 6543: consecutive lock, heartbeat, and unlock queries could reach different backends.
The other API/market-data workloads should normally use the transaction pooler through
`procharting-database`.

Scanner fundamentals and symbol-directory provider calls are capped at 15 seconds. Keep both
timeouts below the worker's 20-second application shutdown deadline; otherwise a terminating
leader may consume the entire deadline before stopping its loops and releasing the lock session.

Review connection capacity before migration. At configured HPA maxima, application pool ceilings
total 76 logical client slots in steady state: market-data `6×4` plus its worker `4`, and scanner
API `6×6` plus its worker `6`. One rollout surge for each API raises that ceiling to 80. A
transaction pooler can multiplex the first 70 logical slots, but the scanner worker's six-slot
session/direct pool consumes real PostgreSQL capacity, including its dedicated leadership session.
Size the provider/pooler limits for those ceilings plus Supabase internals, migrations, admin work,
and failure headroom; do not assume a typical 100-connection database is sufficient without a
reviewed budget.

Schema migration is a release prerequisite, not an application startup task. Use a dedicated
migration principal with DDL rights; the runtime `DATABASE_URL` should retain only the rights the
services need. Before any migration:

1. Confirm a recent restorable backup/PITR point and test database connectivity over TLS.
2. Determine which numbered files are already applied. On an existing production database, apply
   only pending files; do not blindly replay the directory.
3. Apply only pending ordinary migrations (files that do not end in
   `.post-market-data.sql`) once in ascending numeric order with `ON_ERROR_STOP=1`. In particular,
   `023_market_candles_period_dedupe.sql` must complete before
   `024_market_candles_period_unique.sql`. A pre-rollout migration must not depend on a deferred
   repair's data side effects.
4. Verify the schema and reload the Supabase/PostgREST schema cache where required.
5. Deploy and readiness-gate the market-data image and its direct dependencies. Do not start the
   scanner, remaining application/API consumers, or singleton workers yet.
6. After the new market-data rollout is healthy and no old writer remains, apply each reviewed
   pending `.post-market-data.sql` repair with `ON_ERROR_STOP=1`, verify its post-condition, and
   reload the schema cache. Do not consider the release complete until this phase succeeds.
7. Deploy the scanner and remaining application/API images; start singleton workers last.

For an operator-controlled `psql` run, populate the array with only the reviewed pending files:

```bash
: "${MIGRATION_DATABASE_URL:?required}"
export PGSSLMODE=verify-full
PENDING_MIGRATIONS=(
  # Add only reviewed pending file paths here, in ascending numeric order.
)
(( ${#PENDING_MIGRATIONS[@]} > 0 ))

for migration in "${PENDING_MIGRATIONS[@]}"; do
  [[ "$migration" != *.post-market-data.sql ]]
  psql "${MIGRATION_DATABASE_URL}" -v ON_ERROR_STOP=1 -f "${migration}"
done
psql "${MIGRATION_DATABASE_URL}" -v ON_ERROR_STOP=1 \
  -c "notify pgrst, 'reload schema';"
```

Do not proceed with an empty or inferred list: establish the actual applied state first.
Populate a separate reviewed post-rollout list for `.post-market-data.sql` files and run it only
after market-data readiness and before scanner/application rollout. The default all-phase local
command is not a production rollout gate.

The repository's `infra/supabase/scripts/supabase.sh migrate` command targets the repository's
local Docker Compose Supabase runtime. Do not use it against a managed/external database. Use the
provider's migration runner or `psql` from a controlled operator host. Production schema changes
must follow expand/contract rules so both the previous and new SHA can run during rollout and
rollback. Database down-migrations are not part of an application rollback.

## Render and deploy

The checked-in production overlay intentionally contains synthetic digest placeholders and a
placeholder Supabase origin; it is safe to render for schema review but must never be applied
directly. The deployment script runs from an explicitly selected, clean 40-character manifest
revision, creates a temporary Kustomize layer over that checkout, replaces `charts.example.com`
with the operator-supplied host, injects the exact Supabase origin and four real registry digests,
renders and validates that Kustomize layer, shows the diff, applies it, waits for rollouts, checks
running images, and probes the public endpoints. Source files remain unchanged. The script
deliberately rejects the checked-in `charts.example.com` and Supabase placeholder values.

Runtime ConfigMaps are produced by `configMapGenerator` with content hashes. Kustomize rewrites
the consumers' `envFrom` names, so every config change updates the pod template and rolls its exact
consumers. Server-side dry-run and apply use Kubernetes ApplySet inventory with the metadata-only
`configmaps/procharting-release` parent. Only objects previously recorded in that exact set are
pruned when absent from the selected manifest; Secrets, the bootstrap Namespace, Pods, ReplicaSets,
and other controller-created resources never enter it. The `app.kubernetes.io/part-of=procharting`
label remains an organizational label, not the deletion boundary.

The current system has no prior Kubernetes release, so the first production apply starts a clean
ApplySet. If these manifests are ever adopted into a cluster previously managed by plain or legacy
label-pruned `kubectl apply`, inventory and remove any stale objects explicitly once; ApplySet will
not claim removed objects that were absent from its first render.

The production overlay uses `letsencrypt-prod`. Its release-time
`PROCHARTS_EXPECTED_SUPABASE_PROXY_TARGET` must equal the target baked into the app image. The
checked-in layers should always render for static validation:

```bash
kubectl kustomize infra/kubernetes/bootstrap >/dev/null
kubectl kustomize infra/kubernetes/base >/dev/null
kubectl kustomize infra/kubernetes/overlays/production >/dev/null
```

Prepare a release by full Git SHA and an explicitly named context:

```bash
export PROCHARTS_MANIFEST_REVISION="$(git rev-parse --verify HEAD)"
[[ "${PROCHARTS_MANIFEST_REVISION}" =~ ^[0-9a-f]{40}$ ]]
[[ -z "$(git status --porcelain --untracked-files=all -- infra/kubernetes scripts/deploy-kubernetes.sh)" ]]
export PROCHARTS_KUBE_CONTEXT="your-production-context"
: "${PRODUCTION_HOST:?set the real host; charts.example.com is the documentation placeholder}"
export PROCHARTS_HOST="${PRODUCTION_HOST}"
export IMAGE_TAG="sha-${PROCHARTS_MANIFEST_REVISION}"
export PROCHARTS_IMAGE_TAG="${IMAGE_TAG}"
: "${PROCHARTS_SUPABASE_PROXY_TARGET:?required and must match the app image build}"
export PROCHARTS_VERIFY_GITHUB_ATTESTATIONS=1
: "${GH_TOKEN:?required for GitHub build-provenance verification}"
```

The tag must match `sha-<40 lowercase hex>`. To avoid a registry lookup by the deployer, CI may
provide all five verified digest variables; each must match `sha256:<64 lowercase hex>`:

```bash
export PROCHARTS_APP_IMAGE_DIGEST="${APP_IMAGE_DIGEST}"
export PROCHARTS_MARKET_DATA_IMAGE_DIGEST="${MARKET_DATA_IMAGE_DIGEST}"
export PROCHARTS_SCANNER_IMAGE_DIGEST="${SCANNER_IMAGE_DIGEST}"
export PROCHARTS_DATA_QUALITY_IMAGE_DIGEST="${DATA_QUALITY_IMAGE_DIGEST}"
export PROCHARTS_PYTHON_RUNNER_IMAGE_DIGEST="${PYTHON_RUNNER_IMAGE_DIGEST}"
```

When a digest variable is omitted, the script resolves that repository's immutable tag with
authenticated `docker buildx imagetools inspect`; Docker must already be logged into GHCR. Never
carry digest variables forward from another tag. Review the exact release render and server-side
dry-run before applying:

```bash
PROCHARTS_RENDER_ONLY=1 bash scripts/deploy-kubernetes.sh \
  > /tmp/procharting-release.yaml
rm -f /tmp/procharting-release.yaml

PROCHARTS_DRY_RUN_ONLY=1 bash scripts/deploy-kubernetes.sh
bash scripts/deploy-kubernetes.sh
```

The dry-run path performs and reports the full server-side ApplySet operation, including its owned
prune inventory. The deploy path generates a fresh equivalent render and runs `kubectl diff` for
additions and updates; exit code 1 means changes exist and is expected. It then applies the exact
render with the same field manager and `configmaps/procharting-release` ApplySet, waits for
rollouts, verifies digests, and probes health/readiness through the new Ingress load-balancer
address while preserving the production Host and TLS SNI. `kubectl diff` does not yet expose the
alpha ApplySet flag, so it uses a dry-run-only field manager to preserve the live ApplySet
membership label; use the preceding ApplySet dry-run output to review deletions. Do not apply the
rendered file with a plain `kubectl apply`, because that bypasses owned-resource pruning. The same
rollout commands are useful during an incident:

```bash
kubectl -n procharting rollout status deployment/procharting-app --timeout=10m
kubectl -n procharting rollout status deployment/market-data --timeout=10m
kubectl -n procharting rollout status deployment/market-data-worker --timeout=10m
kubectl -n procharting rollout status deployment/scanner --timeout=10m
kubectl -n procharting rollout status deployment/scanner-worker --timeout=10m
kubectl -n procharting rollout status deployment/data-quality --timeout=10m
kubectl -n procharting rollout status deployment/redis --timeout=10m
```

The protected manual workflow at `.github/workflows/deploy-kubernetes.yml` runs the same script and
deploys existing images only. Configure environment `kubernetes-production` with required approval,
restrict that GitHub environment's deployment branches/tags to protected `main` only, and configure
secret `KUBE_CONFIG_B64`, and variables `PROCHARTS_KUBE_CONTEXT`,
`PROCHARTS_KUBERNETES_HOST`, `PROCHARTS_SUPABASE_PROXY_TARGET`, and an exact
`PROCHARTS_KUBECTL_VERSION` whose minor matches production. Optionally set
`PROCHARTS_KUBERNETES_INGRESS_ENDPOINT` when Ingress status does not publish the new load-balancer
address. Every dispatch requires the full immutable `manifest_revision`; the workflow requires both
that commit and the selected image-tag commit to be ancestors of `origin/main` before running the
deployer. The image tag defaults to `sha-<manifest_revision>` but can be selected independently when
a reviewed manifest/image pairing requires it. Use `dry_run` first;
leave `verify_public_dns` false before cutover and set it true after DNS moves. Runtime
application/database credentials remain pre-provisioned Kubernetes Secrets and never enter the
workflow.

The direct Ingress probe prevents a pre-cutover check from accidentally validating the old VM even
when it runs the same Git SHA. Confirm every running image uses the intended immutable digest; the
public endpoint checks below become a separate post-cutover gate:

```bash
kubectl -n procharting get pods \
  -o custom-columns='POD:.metadata.name,READY:.status.containerStatuses[*].ready,IMAGE:.spec.containers[*].image'
kubectl -n procharting get ingress,certificate
curl --fail --show-error --silent "https://${PROCHARTS_HOST}/api/health"
curl --fail --show-error --silent "https://${PROCHARTS_HOST}/api/ready"
```

Treat `/api/health` as process health and the app pod's local Kubernetes readiness check.
`/api/ready` is the stricter dependency and release gate; it verifies the configured market-data,
scanner, and exact baked Supabase target, but is deliberately not a pod readiness probe. A shared
downstream outage must not remove the frontend and its graceful fallback paths from every Service
endpoint. Do not shift traffic until `/api/ready` succeeds through the public Ingress.

Backtester creation and scanner export use atomic Redis admission across every app replica. User,
trusted-client-IP, global rate, and concurrent-work limits are acquired together, and expiring
leases recover capacity after a pod crash. Those expensive operations fail with 503 if Redis is
unavailable in Kubernetes; they never silently fall back to per-pod limits. Ordinary pages and
graceful data fallbacks remain available. Use a managed/high-availability Redis service when those
operations must survive a cache pod restart. The app ConfigMap explicitly selects `x-real-ip` via
the historically named `BACKTESTER_TRUSTED_CLIENT_IP_HEADER`; admin login, backtester admission,
and scanner export all consume that same validated single-header contract. Scanner export combines
caller cancellation with a nine-minute server deadline, leaving one minute to unwind and release
its ten-minute admission lease.

Before enabling admin access, verify the ingress controller's real-IP configuration (substitute
the controller ConfigMap name when the installation uses another name):

```bash
kubectl -n ingress-nginx get configmap ingress-nginx-controller -o yaml
```

For the common HTTP load-balancer path, `use-forwarded-headers` and `enable-real-ip` should be
`"true"`, `forwarded-for-header` must name the header written by the trusted edge, and
`proxy-real-ip-cidr` must contain only that edge's CIDRs. Provider-native proxy protocol is also
acceptable when its listener and trusted CIDRs are configured together. From two genuinely
different external source addresses, submit five invalid logins for the same synthetic username:
the first source must then redirect with `error=rate`, while a first invalid attempt from the
second source must still redirect with `error=credentials`. Delete no production Redis keys for
this check; the synthetic entry expires automatically. Do not perform the test by manually adding
forwarding headers—nginx must overwrite untrusted client input.

## Routine operations

### Status, events, and logs

```bash
kubectl -n procharting get deploy,pod,svc,ingress,hpa,pdb,networkpolicy
kubectl -n procharting get events --sort-by=.lastTimestamp

kubectl -n procharting logs deployment/procharting-app -c app --since=30m -f
kubectl -n procharting logs deployment/market-data -c market-data --since=30m -f
kubectl -n procharting logs deployment/market-data -c python-runner --since=30m -f
kubectl -n procharting logs deployment/market-data-worker -c market-data --since=30m -f
kubectl -n procharting logs deployment/scanner -c scanner --since=30m -f
kubectl -n procharting logs deployment/scanner-worker -c scanner --since=30m -f
kubectl -n procharting logs deployment/data-quality -c data-quality --since=30m -f
```

Use `--previous` after a container restart. The Python compiler is a Unix-socket sidecar and has no
TCP Service; inspect it through the market-data pod.

### Scaling

```bash
kubectl -n procharting get hpa
kubectl -n procharting top pods --containers
kubectl -n procharting describe hpa
```

The HPAs own replica counts for the web app, market-data API, and scanner API. Change their
`minReplicas`, `maxReplicas`, or resource requests declaratively in the production overlay; a
manual `kubectl scale` is temporary and will be reconciled by the HPA. The
`market-data-worker`, `scanner-worker`, and `data-quality` Deployments are singleton `Recreate` workloads. Keep each
at one replica; never scale them horizontally without first proving the worker leases and provider
rate limits support concurrency.

For a controlled worker pause or resume:

```bash
kubectl -n procharting scale deployment/market-data-worker deployment/scanner-worker --replicas=0
kubectl -n procharting scale deployment/market-data-worker deployment/scanner-worker --replicas=1
```

### Debugging

```bash
kubectl -n procharting get pods -o wide
kubectl -n procharting describe pod <pod-name>
kubectl -n procharting get endpointslice
kubectl -n procharting describe ingress procharting
kubectl -n procharting describe certificate

kubectl -n procharting port-forward service/procharting-app 3000:3000
curl --fail --show-error "http://127.0.0.1:3000/api/health"
curl --fail --show-error "http://127.0.0.1:3000/api/ready"
```

When a pod is Pending, inspect events, resource requests, topology constraints, Pod Security, and
the `ghcr-pull` Secret. When an app pod is Running but not Ready, inspect `/api/health` and its
image-owned release contract. For market-data or scanner, inspect `/live`, database-aware
`/health`, DNS, the external PostgreSQL allowlist, and NetworkPolicy. Use `/api/ready` separately to
diagnose shared dependencies. Do not weaken the default-deny policies as a first diagnostic step.
A 502/504 at the public host usually calls for checking Ingress endpoints and readiness before
changing nginx timeouts.

## Rollback

Rollback the whole release, not only its images: select the previous known-good manifest commit and
image tag/digests, then run that revision's `scripts/deploy-kubernetes.sh` from a clean checkout.
This restores ConfigMaps, Ingress, policies, and workload definitions together. Keep the database
at the forward schema version; migrations must be compatible with that previous image.

```bash
export PROCHARTS_KUBE_CONTEXT="your-production-context"
: "${PRODUCTION_HOST:?set the real host; charts.example.com is the documentation placeholder}"
export PROCHARTS_HOST="${PRODUCTION_HOST}"
export PROCHARTS_MANIFEST_REVISION="${PREVIOUS_RELEASE_MANIFEST_COMMIT}"
[[ "$(git rev-parse --verify HEAD)" == "${PROCHARTS_MANIFEST_REVISION}" ]]
[[ -z "$(git status --porcelain --untracked-files=all -- infra/kubernetes scripts/deploy-kubernetes.sh)" ]]
export PREVIOUS_GIT_SHA="${PREVIOUS_RELEASE_COMMIT}"
[[ "${PREVIOUS_GIT_SHA}" =~ ^[0-9a-f]{40}$ ]]
export PROCHARTS_IMAGE_TAG="sha-${PREVIOUS_GIT_SHA}"
: "${PROCHARTS_SUPABASE_PROXY_TARGET:?required and must match the previous app image build}"
unset PROCHARTS_APP_IMAGE_DIGEST PROCHARTS_MARKET_DATA_IMAGE_DIGEST \
  PROCHARTS_SCANNER_IMAGE_DIGEST PROCHARTS_DATA_QUALITY_IMAGE_DIGEST PROCHARTS_PYTHON_RUNNER_IMAGE_DIGEST
bash scripts/deploy-kubernetes.sh
```

The `unset` makes the deployer resolve the previous tag. If the previous five digests were recorded,
export those instead. The protected workflow performs the same rollback when dispatched with the
previous `manifest_revision` and image tag. Do not use `kubectl rollout undo`: pruning intentionally
removes superseded hashed ConfigMaps, so only reapplying the previous immutable manifest recreates
the complete runnable release. Do not roll back Redis data: it is an intentionally private,
unauthenticated, non-persistent cache and can be recreated.

## Zero-downtime migration from the current VM

The current VM is deliberately not a Kubernetes target. It has no cluster, only three CPUs, and
about 2.8 GiB free on a 30 GiB root filesystem while it runs the live Docker/Supabase stack.
Installing Kubernetes there would compete with production, add a single-node failure domain, and
leave too little safe disk headroom. Keep it unchanged until cutover is proven.

Use a blue/green cutover:

1. Provision the new cluster, controllers, Secrets, GHCR access, and external database networking
   without changing the VM. Lower the DNS TTL at least one previous-TTL interval before cutover.
   Obtain the production certificate in the new cluster with DNS-01, securely pre-provision the
   existing valid TLS Secret, or route only the HTTP-01 challenge path to the new solver; HTTP-01
   cannot validate against the new Ingress while all hostname traffic still resolves to the VM.
2. Keep the current external Supabase/PostgreSQL system of record. Back it up, apply only pending
   backward-compatible migrations, and validate from the cluster network.
3. Build and publish the five immutable images with the cluster-reachable Supabase proxy target.
4. Prevent duplicate background execution: stop the legacy market-data/scanner workers immediately
   before starting the two Kubernetes singleton workers. The legacy web/API path can continue
   serving throughout this worker handoff.
5. Deploy Kubernetes, warm caches, test the Ingress without public DNS (a temporary local host
   mapping or load-balancer request with host `charts.example.com`), and require health, readiness,
   TLS, login, chart data, scanner, backtester, and SSE checks to pass.
6. Shift traffic gradually at the DNS/load-balancer layer while watching error rate, latency,
   readiness, worker logs, database connections, and provider rate limits. Keep the VM available
   and prevent it from restarting its workers.
7. If gates fail, route traffic back to the VM, scale both Kubernetes workers to zero, verify they
   stopped, and only then restart the legacy workers; do not reverse the database schema. If gates
   hold beyond the agreed observation window, disable VM restart jobs, take a final backup, and
   decommission it under a separate approved change.

At no point should two worker sets own scheduled refresh loops concurrently. At no point should a
failed Kubernetes readiness check force the still-healthy VM out of service.
