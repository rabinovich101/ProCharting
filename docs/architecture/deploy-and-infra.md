# CI, deployment and infrastructure

How CI gates changes and where jobs run, how a release reaches the production VM and rolls back, the
VM storage layout, and the boundary for a future Kubernetes deployment.

## Continuous Integration

`.github/workflows/ci.yml` runs on pull requests to `main` and pushes to `main`. Trusted pushes and
same-repository PRs run on the self-hosted `procharts-ci` runner (VM 104), or on `ubuntu-latest` for
heavy jobs while hosted minutes remain (see Runner placement). Fork PRs resolve to `ubuntu-latest`
before any job starts, so fork code never runs on the persistent guest. Repository policy requires
every `uses:` to be pinned to a full commit SHA.

### Change gating

The `changes` job diffs the push range, or the merge base with the PR's pinned base SHA (never a
fresh fetch of `main`), with plain `git` and emits one boolean per area: `packages`, `market_data`,
`scanner`, `data_quality`, `app`, `python_runner`, `kubernetes`, `mobile`, `migrations`. Each job is
`if`-gated on its area. Filters use parallel indexed arrays (not `declare -A`) so they behave the
same under macOS bash 3.2, and they map to consumers, not just directories:

- `services/*.ts` and root `package.json` feed all three service areas (`market_data`, `scanner`,
  `data_quality`), whose Dockerfiles copy them; `package.json` also feeds `packages`.
- `packages/proscript/**` feeds `market_data`, `scanner` and `app`, and `packages/scanner-core/**`
  feeds `scanner` and `app`: each imports them by relative path (market-data: `python-runner.ts`,
  `proscript-screen.ts`, `backtests.ts`; app: `lib/strategy.ts`, `lib/indicators.ts`) and its
  Dockerfile copies them; `test:scanner` in `admin-security` covers scanner-core. All of `packages/`
  feeds `data_quality`.
- `market_data` also takes `infra/supabase/**` and `infra/proxy/**`, which its tests read.
- `mobile` also takes `app/procharts/features/auth/lib/**` and `app/procharts/types/**`, which
  `app/mobile` imports by relative path.
- `migrations` gates `admin-security` (its `test:multi-asset-venues` reads every migration) without
  also building the app image.

Every failure mode falls open: a new branch, a force-push, an unfetchable base or any
`.github/workflows/**` edit runs everything. A skipped job never satisfies a required check, so
`ci-required` is the single required context: it always runs, `needs` every job, and treats
`skipped` as a pass. Branch protection must depend on it alone; protecting `main` is an open
`todo.md` item.

Root `package.json` `"type": "module"` decides, under `module: NodeNext`, whether tsc emits
`packages/proscript`, `packages/scanner-core` and `services/graceful-shutdown.ts` as ESM. Without it
tsc exits 0 but emits CommonJS that fails at start (`exports is not defined in ES module scope`),
and `npm test` (`--experimental-strip-types`) only warns. So each service Dockerfile imports
compiled shared code after `npm run build`: market-data `compileProScript`, scanner
`applyScannerQuery`, data-quality `runGracefulShutdown` and `parseScannerTrendlineOptions` (never
its own `index.js`, which starts the server).

### Job invariants

- `build` runs `pnpm typecheck:packages` (enforcing). `app/procharts` is a separate npm project
  outside `pnpm-workspace.yaml`, so it is typechecked in `admin-security` after `npm ci` instead.
- `pnpm lint` (`Lint audit` step) is warning-only until its remaining errors are cleared; count and
  plan in `todo.md` under "Tests, lint and CI coverage".
- `mobile` runs its e2e specs inside `mcr.microsoft.com/playwright`, pinned by manifest-list digest
  to `@playwright/test` 1.60.0 from `app/mobile/package.json`, because
  `playwright install --with-deps` needs sudo and `gha` has none. The container runs as the runner's
  uid so artifacts stay removable. Install, typecheck, lint and Node tests run on the runner, rooted
  at `app/mobile`.
- `admin-security` runs the only web e2e spec in CI, `tests/e2e/pane-stale.spec.ts`, in the same
  image; `app/procharts/package-lock.json` pins the same Playwright, so bump both together. It sets
  `E2E_NEXT_SERVER=production` (`next build` + `next start`) to fit runner memory; local runs keep
  `next dev`.
- `app-image` uses GHA cache scope `ci-app`, separate from `deploy-vm.yml`'s `app` scope because
  they bake different `PROCHARTS_SUPABASE_PROXY_TARGET` values; the `npm ci` layer keys only on
  `package-lock.json` and precedes both build ARGs, so it survives across runs. It asserts the image
  runs as uid 1000, the release contract `/app/.procharts-release-contract.json` is `0:0:444`, and
  env overrides of `PROCHARTS_BUILD_SHA` or `PROCHARTS_SUPABASE_PROXY_TARGET` cannot change it.

### Runner placement

The nine heavy jobs (`build`, `market-data`, `scanner`, `data-quality`, `admin-security`,
`app-image`, `python-runner`, `kubernetes`, `mobile`) read repository variable `CI_RUNNER`:
`github-hosted` sends them to `ubuntu-latest`, anything else keeps them on `procharts-ci`. `changes`
and `ci-required` stay on `procharts-ci` because GitHub bills each job at least a minute.

`.github/workflows/ci-runner.yml` sets `CI_RUNNER`. It runs on `procharts-ci` (it must work when
hosted minutes are gone): hourly, after every CI run while CI is hosted, after failed CI runs
otherwise, and on dispatch. It has no `pull_request` trigger: scheduled and `workflow_run` runs use
the default branch's script and a dispatch runs the ref it names, so budget changes act only after
merge. `scripts/ci-runner-budget.mjs` decides (tested by `scripts/tests/ci-runner-budget.test.mjs`):

- Usage: the UTC month's account-wide minutes from `/users/{owner}/settings/billing/usage/summary`.
  At `CI_GITHUB_MINUTES_QUOTA` minus `CI_GITHUB_MINUTES_RESERVE` (defaults 1000, 100), or any paid
  usage, CI moves to VM 104.
- Refusals: 24 h of failed CI runs are scanned for hosted jobs GitHub refused (no runner, no steps,
  `failure`; a `cancelled` one only if its annotation names billing, since outages cancel the same
  way). One current-month refusal sets `CI_RUNNER_EXHAUSTED_MONTH`, pinning VM 104 for the month;
  earlier-month refusals do not count. The newest same-repository run of that branch and event is
  re-run via `rerun-failed-jobs` (re-runs read variables at re-run time): a current-month refusal
  only once CI is on VM 104, a previous-month one on either side, since the monthly reset restores
  minutes. Older runs (a re-run would cancel the newer one through the concurrency group) and runs
  past attempt 2 are skipped.
- Any read or parse failure picks VM 104 and fails the job. `CI_RUNNER_MODE` (`auto`,
  `github-hosted`, `self-hosted`) is the owner's override.

It needs secret `CI_RUNNER_BUDGET_TOKEN` (fine-grained: account Plan read, repository Variables
read/write); `GITHUB_TOKEN` can do neither. Without a working token `CI_RUNNER` stays put: the job
warns on VM 104 and fails every run while hosted, naming the manual fallback:

```
gh variable set CI_RUNNER --body self-hosted
```

Replace the token before it expires; it shares VM 104 and the `gha` account with the CI jobs, so
reissue it whenever VM 104 is rebuilt. `deploy-vm.yml`'s build always stays on `procharts-ci`: it
is not a check, and a build per push would spend the included minutes on releases. The Kubernetes
workflows are dispatch-only and GitHub-hosted, drawing on the same minutes.

## GitHub Actions runner isolation

Proxmox VM 104 (`procharts-ci`) is the build boundary: Ubuntu 24.04, 4 vCPUs, 4 GB guaranteed / 8 GB
max ballooned RAM (usable memory is the 4 GB floor; the host runs above its 80% balloon target), a
40 GB thin root disk, DHCP on `vmbr0`, QEMU guest agent, no application data. The runner runs from
`/opt/actions-runner` as non-login `gha` with Docker, Buildx and Compose v2 but no `sudo`. UFW
denies inbound except SSH from the Proxmox bridge gateway; Actions traffic is outbound HTTPS. The
VLAN has no routed IPv6, so the guest disables IPv6 and filters AAAA answers through loopback
`dnsmasq` (BuildKit's resolver included). VM 102 keeps the `procharts-vm` label (deploy and
daily-tail jobs); ordinary CI never schedules there. Kubernetes publication stays GitHub-hosted
because it verifies provenance with `--deny-self-hosted-runners`, and deployment because it writes
the production kubeconfig into the job. Procedures: `infra/github-runner/README.md`.

**Cleanup.** Docker state is disposable per job. `ACTIONS_RUNNER_HOOK_JOB_COMPLETED` runs root-owned
scripts from `infra/github-runner/` as `gha` (180 s timeout, shared lock), removing unused
resources, anonymous volumes, action-created Buildx volumes and abandoned builders; other named
volumes, running containers and registry/GHA caches stay. A systemd startup hook covers jobs that
never reach teardown; a daily fallback runs only when listener and worker are both absent.
`cleanup.sh` keeps the newest `mcr.microsoft.com/playwright` image through a never-started container
labelled `procharts-ci.keep`, so jobs do not re-pull 2.7 GB and grow dockerd; installing that keeper
on VM 104 is an open `todo.md` item. Test: `scripts/tests/github-runner-cleanup.test.sh`.

**OOM.** Job steps run at `oom_score_adj=500`. `infra/github-runner/30-restart.conf` sets
`OOMPolicy=continue` (an OOM fails the step, the listener survives), `Restart=on-failure`,
`RestartSec=30s` and `TimeoutStartSec=200s` (startup cleanup takes up to 190 s). Docker starts
containers at 0, which would make the step's `docker` client the victim and leave the container
running, so both Playwright steps pass `--oom-score-adj=1000` and the largest process inside dies
(`next build`/`next start`, `expo start` or Chromium; its EACCES on lowering renderer scores is
harmless). The stale-chip build alone sets `NEXT_WEBPACK_BUILD_WORKER=1`
(`app/procharts/playwright.config.ts`): nextra's `webpack` hook otherwise keeps compile memory in
the main process through the type check. `infra/github-runner/memory-report.sh` wraps the step and
prints lowest `MemAvailable`, dockerd RSS, the container's peak anonymous memory and OOM kills;
measurements are in "What the stale-chip step holds" in `infra/github-runner/README.md`.

## VM deployment

VM 102 serves `procharts.thefiscalwire.com`. Caddy owns `127.0.0.1:3000` and proxies to the live app
container; Cloudflare Tunnel publishes that port with no inbound VM ports. The Caddy label is
host-agnostic `http://:3000` with `bind 127.0.0.1`, because cloudflared keeps the public Host; a
`http://127.0.0.1:3000` label adds a Host matcher that returns an empty 200 to tunnel traffic.
Caddy-path probes send `PROCHARTS_PUBLIC_HOST` (default the production host) and reject empty
bodies. Template `infra/proxy/Caddyfile.tmpl` renders to `/etc/caddy/procharts.caddyfile`.

### Images and workflow

The VM builds nothing. `.github/workflows/deploy-vm.yml` runs on every push to `main`: `build` (on
`procharts-ci`) pushes app, market-data, scanner, data-quality and python-runner images tagged
`sha-<commit>` to `ghcr.io/rabinovich101/procharting-*`; `deploy` runs on
`[self-hosted, procharts-vm]` after a successful build, logs into GHCR with the Actions token and
runs `scripts/deploy-vm.sh`. It shares concurrency group `procharts-vm-deploy` with
`market-data-daily-tail.yml`, never cancelling. Dispatch with `image_tag` (only `sha-` plus a full
40-hex SHA, passed via env) skips the build and re-runs the cutover with migrations in `auto`, since
that input also retries a release that stopped before migrations.

### Release sequence

`scripts/deploy-vm.sh` `main()`:

1. Source `/etc/procharts/app.env`, wire service URLs, validate probe settings.
2. Preflight: the persisted Caddy backend must match Caddy's admin API and any referenced slot must
   run; re-render it through the current template and prove `/api/health` and a non-empty root with
   the production Host (a failed refresh restores the exact file).
3. Require a non-empty public Supabase URL and key in the rendered container env file (runner
   variables do not count; values are never printed).
4. Capture the live app's immutable `sha-` tag as the recovery target; a live slot without a valid
   tag stops the deploy before shared services change (a first deploy proceeds with no target).
5. Apply `pre-market-data` migrations.
6. Market-data: pull the lake images pinned to the release `sha-` tag in a bounded phase
   (`PROCHARTS_MARKET_DATA_BUILD_ATTEMPTS`, 3); a registry failure keeps the old containers, and
   immutable tags leave the previous image for a rollback. The image must pass the offline Yahoo
   intraday canonicalization probe (`validate_market_data_image_cleanup_capability`), then
   `docker compose up -d --no-build --pull never --wait`. A service failure prints Compose status
   and the last 120 log lines instead of a false green. Readiness needs lake `/health` and the
   exact `/backtests/universe` snapshot, direct and through the app; only
   `PROCHARTS_MARKET_DATA_DEPLOY=off` bypasses it. A running lake service is reused only when
   config hash, image content signature and behavior probe (ProScript compile via the
   python-runner) match, with probes bounded by `PROCHARTS_SHARED_HEALTH_TIMEOUT_SECONDS` (3 s, the
   app's `READINESS_TIMEOUT_MS`); rollback tags never reuse.
7. Apply `*.post-market-data.sql` repairs that need the new writer. They must be replay-safe (an
   `image_tag` dispatch runs them again), fail fast rather than wait on a draining scanner's
   queue-row lock, and are skipped when market-data deploy is off.
8. Scanner, then data-quality. An unchanged, healthy service is reused (`PROCHARTS_FORCE_DEPLOY=1`
   recreates it and disables every reuse fast path, market-data's included).
9. `settle_shared_services` (advisory, never fails): up to 40 tries, 3 s after each failure, for 3
   consecutive market-data and scanner health passes within 3 s (the app's readiness timeout).
10. App blue-green release.

### App gate and cutover

The app image is pulled (failure aborts before any slot changes) and started on the idle slot,
`procharts-app-blue` (`127.0.0.1:3001`) or `procharts-app-green` (`:3002`). Caddy's confirmed
backend port is the source of truth for the live slot; mismatches fail closed and
`start_app_container` refuses a slot something foreign listens on. Before traffic moves the slot
must:

- pass `/api/ready` 3 times in a row (`PROCHARTS_APP_READY_CONSECUTIVE`, within 60 tries), since
  Next answers 200 while compiling, and report the release SHA on `/api/health`;
- with market-data on, `gate_stock_candles`: confirmed `AAPL` 1d and `MNST` 5m reads return
  non-empty finite candles with `X-Candle-Confirmed: true`, 5 tries 5 s apart
  (`PROCHARTS_CANDLE_PROBE_ATTEMPTS`, `..._RETRY_DELAY_SECONDS`), because a new slot has no warm
  snapshot: without a `fresh` lake answer `app/procharts/app/api/stocks/route.ts` serves the stored
  rows with `X-Candle-Confirmed: false`, or 502 when the lake call errors or times out;
- with the scanner on, `gate_scanner_scan`: `/api/scanner?assets=stocks&limit=20` returns rows with
  a symbol and finite price. `/api/ready` only asks the engine's `/health`, so this is the gate that
  measures scan cost. Over the 12 s `PROCHARTS_SCANNER_PROBE_BUDGET_SECONDS` it reports slow; over
  the 20 s `PROCHARTS_SCANNER_PROBE_CEILING_SECONDS` (= the app's `SCANNER_TIMEOUT_MS` in
  `app/procharts/lib/scanner-service.ts`), refused, 202 or malformed it reports errored. It names
  which because a slow engine would have worked on a quiet one. A third answer, busy (HTTP 429, or
  the app's 502 carrying the engine's `The scanner is busy` message), is counted apart from both;
  every verdict names the busy count, and a run of only busy answers gets its own verdict (see
  [scanner-engine.md](scanner-engine.md#admission-and-abandoned-scans)). The probe does not use
  `curl -f`, which discards 4xx/5xx bodies: each failed attempt prints its status and a one-line
  body excerpt, and a curl timeout is reported as no answer inside the ceiling.
  `validate_scanner_probe_config` keeps the budget below the ceiling. 18 tries 10 s apart (`PROCHARTS_SCANNER_PROBE_*`), because
  algo-version rebuilds and the deploy's own restarts brown scans out for minutes; only a slot that
  never serves one good scan is refused. It stays out of the public probe, which re-runs on every
  cutover attempt and after the drain. A refusal leaves the old slot serving, but the deploy fails,
  so recovery still restores any recreated shared services.

A failed slot is removed. Otherwise a candidate Caddyfile is rendered, syntax-checked and loaded
with a graceful `caddy reload`, keeping the exact old file. Each public check goes through Caddy
with the production Host: `/api/health` must report the new SHA and `probe_deployed_app` must see
health `ok`, a non-empty root and, with market-data on, the `/api/backtester/universe` payload and
`gate_stock_candles`. A failed reload or public check reloads the snapshot and re-proves it before
removing the candidate, or leaves both backends running if it cannot. Once the public path passes,
the old app and snapshot are held for `PROCHARTS_DRAIN_SECONDS` (90), then 3 consecutive public
checks must pass within 20 (`PROCHARTS_CUTOVER_HEALTH_*`); a late failure restores the old config.
Only then is `$HOME/.procharts/release` written, legacy pm2 removed, the old slot stopped and images
pruned to `PROCHARTS_IMAGE_RETENTION` (5) tags per repository.

### Recovery and rollback

Once Compose starts replacing a shared service, a failure or INT/TERM runs
`recover_failed_deployment`: `rollback-vm.sh` for the captured tag, force-recreating the previous
app, lake, scanner and data-quality (a data-quality worker this deploy introduced is stopped
instead). The child disables migrations after loading settings and cannot recurse; the
original run still exits failed. A hard kill or host failure cannot guarantee recovery, and a first
deployment has no prior tag. `scripts/tests/deploy-vm.test.sh` covers the late-gate, before-app,
post-service migration, termination and failed-recovery paths (background:
`docs/qa/stock-deployment-recovery-2026-09-08.md`). Other contract tests in `scripts/tests/`:
`scanner-rollout-order`, `supabase-migrations`, `setup-vm-caddy`, `caddy-routing`.

`scripts/rollback-vm.sh [sha-<commit>]` releases `PREVIOUS_TAG` from `$HOME/.procharts/release`, or
the given tag, through the same `deploy-vm.sh` path, so every deploy exercises rollback. It defaults
`PROCHARTS_SUPABASE_MIGRATIONS=false`. A market-data rollback must pass the capability probe; an
older app-only rollback must set `PROCHARTS_MARKET_DATA_DEPLOY=off`, which also withholds
post-market-data repairs.

### Migrations

**Migrations must be backward compatible with the previous release.** They run while the old version
serves, both versions serve through the drain, and nothing down-migrates. Add columns nullable;
never rename or drop in the release that stops using them; ship destructive changes one release
later.

They run when a Supabase runtime exists at `PROCHARTING_SUPABASE_RUNTIME_DIR` (default
`/home/ooo/procharts-supabase/runtime`); `PROCHARTS_SUPABASE_MIGRATIONS=required` fails without it,
`false` skips. `infra/supabase/scripts/supabase.sh migrate` applies all phases for local setup;
`pre-market-data` and `post-market-data` are explicit phases. Phase order beats numeric order, so a
pre migration must stay compatible with every pending post repair. The PostgreSQL test fixture waits
on `127.0.0.1:5432` and runs `psql` over TCP, because the image's temporary init server briefly
exposes a Unix socket that passes a socket-only check.

### Runtime configuration

**Public Supabase config comes from `app.env` at request time.** The image holds no public Supabase
values: `/etc/procharts/app.env` is the single source, so rotation needs no rebuild. How the root
layout publishes them per request, why account pages are dynamic, and the production auth URL
(`PROCHARTS_PUBLIC_ORIGIN`) are in
[accounts-and-auth.md](accounts-and-auth.md#browser-auth-boundary).

**`PROCHARTS_SUPABASE_PROXY_TARGET` is build-time.** It backs the Supabase rewrites
([accounts-and-auth.md](accounts-and-auth.md#browser-auth-boundary)) that `next build` freezes into
`.next/routes-manifest.json`. It is a Docker build arg (`http://kong:8000` in production:
`supabase-kong` on `supabase_default`, aliases `kong` and `api-gw`) kept in the image so
`/api/ready` probes the gateway the rewrites use. The deploy never sets it and drops any copy in
`app.env`. Kong key-protects `/auth/v1/health`, so `/api/ready` sends the public key as `apikey` on
that probe only, never to market-data or scanner and never in its response.

**Container env.** `/etc/procharts/app.env` is `root:ooo` `0640` and not writable by the deploy
user; persistent defaults (production holds one `SCANNER_URL=http://scanner:8090`) need a privileged
atomic edit keeping that mode. The deploy re-emits every key it defines, as bash parsed it, into a
`0600` `--env-file`, so no other runner variable (Actions token included) reaches the container;
computed values follow as `--env` overrides. `ensure_market_data_url_env` and
`ensure_scanner_url_env` rewrite loopback URLs, even admin-set ones, to `market-data:8080` and
`scanner:8090` (in a container `127.0.0.1` is the container); other hosts are kept. The app joins
external network `supabase_default`, and a loopback `REDIS_URL` becomes `host.docker.internal`.
`NEXT_PUBLIC_*` in the container serves only server-side reads.
`BACKTESTER_TRUSTED_CLIENT_IP_HEADER` defaults to `cf-connecting-ip`: Caddy is loopback-only, so
cloudflared is the sole client and the header is edge-sanitised; Caddy must never set or rewrite
it. Admin login, backtester admission and scanner export all use it. `restart: unless-stopped`
gives boot persistence.

### App image

The root `Dockerfile` is the production packaging boundary. It emits Next's `output: "standalone"`
server; `outputFileTracingRoot` is pinned to the monorepo root (like `turbopack.root`) or tracing
drops everything above `app/procharts`. The entrypoint is `app/procharts/server.js`, with
`.next/static` and `public` copied beside it. `app/procharts/scripts/create-release-contract.mjs`
validates the rewrite destinations and writes the proxy target and Git SHA to a root-owned read-only
release contract. `dejavu-fonts-ttf` is copied and asserted explicitly because
`app/procharts/lib/scannerReport.server.ts` loads it by a run-time path tracing cannot follow. The
image runs as `node` with a read-only app tree except `app/procharts/.next/cache`, which the build
creates as `node:node` and asserts writable after `USER node`. `.dockerignore` excludes `**/.env*`,
so `app/procharts/.env.local` cannot be inlined into a build.

`docker-compose.yml` is the evaluation and self-hosting stack: it `include`s the market-data,
scanner and data-quality compose files, adds a non-persistent `redis`, and serves the app on port
3000 with `REDIS_URL`, `MARKET_DATA_URL` and `SCANNER_URL` defaulting to the in-network services.
Of the Supabase settings it passes only the public `NEXT_PUBLIC_SUPABASE_*` values, and the
production build takes its auth URL from `PROCHARTS_PUBLIC_ORIGIN` (default
`http://localhost:3000`), so without account infrastructure the app stays signed-out. The README
documents Docker as the only setup path; iframe embedding targets the hosted app or an HTTPS URL in
front of the Docker app, under the proprietary license.

### One-time VM setup

`scripts/setup-vm-caddy.sh` (root, idempotent) installs Caddy, renders
`/etc/caddy/procharts.caddyfile` (`root:ooo` `0664`, rewritten each cutover) and a systemd override.
It hands port 3000 from pm2 to Caddy via a proven pm2 process on migration port `127.0.0.1:3003`
(not a slot port), with failback that never replaces a known-good pm2 dump (if fallback Caddy cannot
prove the Host, an unpersisted emergency pm2 runs on 3000). Only that initial swap has a bind gap;
release cutovers are graceful reloads. The first release's deploy removes it and any
`procharts-app`/`procharts-demo` pm2 process after passing its gates. It checks syntax with
`caddy adapt`, because `caddy validate` creates `/var/log/caddy/procharts.log` as root, and repairs
that file's ownership through an `O_NOFOLLOW` descriptor. On rerun it keeps the live 3001/3002
backend with a refreshed, proven config and never resets a release to 3003.

## VM 102 storage topology

The 32 GiB root disk (30 GiB root filesystem) and 1.59 TiB `/dev/sdb1` capacity disk (one 1,590
GiB ext4 filesystem, `noatime`, mounted at `/home/ooo/procharts-supabase/runtime`) share one
physical Seagate rotating/SSHD device. Only the 50 GiB `scsi2` disk is NVMe-backed; all of it is
the LVM PV for `vg_fast`:

- `container_runtime`: 24 GiB ext4 (UUID `d31401ab-42d8-428a-b528-db764ef1e8f1`) at
  `/srv/container-runtime`; its `containerd` and `docker` directories are bind-mounted at
  `/var/lib/containerd` and `/var/lib/docker`. Systemd `RequiresMountsFor` keeps containerd and
  Docker from starting on empty root-disk directories.
- `postgres_wal`: 8 GiB ext4 (UUID `a1053d62-558f-4ea6-9537-f6e824a77b7a`) at `/srv/postgres-wal`,
  bind-mounted at the data directory's `pg_wal`, required by a WAL-specific Docker drop-in.
- Both mounts are in `/etc/fstab`; about 18 GiB of `vg_fast` is unallocated.

Tables, indexes and Supabase uploads stay on `/dev/sdb1` under
`/home/ooo/procharts-supabase/runtime`. Runbook:
[postgres-wal-storage.md](../runbooks/postgres-wal-storage.md). `scsi2` has discard and SSD hints
and guest trim returns blocks to the shared `local-lvm` thin pool: check thin-pool data and metadata
headroom before extending a guest LV.

## Production Kubernetes boundary

`infra/kubernetes` is a provider-neutral delivery path for a managed or multi-node cluster. It
supplements the VM path and never mutates the VM. The VM host (three CPUs, no cluster) would add a
single-node failure domain, duplicate image storage and a risky move off loopback-only Supabase
networking. Cutover follows `infra/kubernetes/README.md`. Tests:
`scripts/tests/kubernetes-manifests.test.sh`, `scripts/validate-kubernetes.py`.

### Workload ownership and scaling

- The standalone app is the only public workload: HPA 2-8, writable only via bounded `emptyDir` for
  `.next/cache` and `/tmp`.
- Market-data and scanner each split into an API Deployment (HPA 2-6, background loops disabled by
  env) and an un-routed `Recreate` worker at exactly one replica, so rollouts never overlap refresh
  loops; database leases and idempotent writes are the correctness boundary. Scanner worker
  readiness stays degraded until it holds leadership, so a leftover VM leader cannot pass rollout.
  `data-quality` is a singleton `Recreate` worker with no Service or Ingress (port 8095).
- Each market-data pod runs the Python compiler as a native sidecar (Kubernetes 1.29+) over a
  group-readable `emptyDir` Unix socket: no TCP port, AST validation/lowering only.
- Redis: one replica, bounded memory, non-persistent, port 6379 open only to app pods. Response
  caches tolerate loss (per-process fallbacks). `noeviction` is deliberate: at the ceiling cache
  writes may fail, but lockout, rate and admission keys are never evicted early. Admin login uses a
  shared lockout limiter (`app/procharts/lib/admin-login-rate-limit.ts`) that fails closed;
  backtester creation and scanner export use atomic admission (user, trusted client IP, global) with
  expiring sorted-set leases (`distributed-admission.ts`, same directory), never replica-local.
  Scanner export aborts at nine minutes, inside its ten-minute lease. To survive a Redis restart,
  use managed HA Redis, not a PVC.

API Deployments omit `spec.replicas` so the `autoscaling/v2` HPA owns it; market-data scales on Node
and sidecar CPU. Scale-down stabilizes for five minutes, PDBs allow one unavailable API replica, and
zone/hostname spreading is preferred, not required, so a two-node cluster stays schedulable during
a surge.

Pool ceilings (`DB_POOL_MAX`, `infra/kubernetes/base/kustomization.yaml`): 76 slots at steady HPA
maxima (market-data 6×4 + worker 4, scanner 6×6 + worker 6, data-quality concurrency 2 + 4) and 86
with one surge pod per API (`infra/kubernetes/README.md` still says 80). APIs may use transaction
pooling. Scanner-worker's own `procharting-scanner-worker-database` URL must be direct or
session-mode because its advisory lock, heartbeat and unlock share one backend session. data-quality
also holds a session advisory lock but reads the shared `procharting-database` Secret, which the
README points at the transaction pooler: make that Secret session-mode or give data-quality its own.
Leave provider headroom for Supabase internals, migrations and admin work. Fix the scanner HPA (each
replica reloads all base rows) before any cutover (`todo.md`).

### Health, rollout, and security contract

App `/api/health` is the startup, readiness and liveness probe; `/api/ready` stays the stricter
release gate, so a shared outage degrades features without emptying the Service. Market-data and
scanner use `/health` for readiness and dependency-free HTTP `/live` for startup and liveness: it
proves the event loop answers (a TCP check would not) without restarting on PostgreSQL, provider or
leadership outages. Every container has a startup probe. App termination reserves 120 s with a 90 s
`preStop`, matching the VM SSE drain. nginx ingress disables buffering with one-hour timeouts; TLS
comes from ClusterIssuer `letsencrypt-prod`; an exact-path Ingress limits `/admin/login` to 10
requests/minute. Scanner provider calls cap at 15 s, under the worker's 20 s shutdown deadline.

A separate bootstrap layer (`infra/kubernetes/bootstrap/`) creates the namespace with restricted Pod
Security pinned to v1.29; release layers hold no Namespace object, so a release ApplySet never owns
or prunes it. Workloads use numeric non-root users, RuntimeDefault seccomp, no privilege escalation
or capabilities, read-only roots, dedicated ServiceAccounts and no API tokens; the Python socket
uses `fsGroup: 10001`. Pods declare Linux in `spec.os` and node selectors; preflight rejects
schedulable kubelets older than 1.29. Default-deny NetworkPolicies allow ingress-nginx to app, app
to API and cache, DNS, public HTTPS, and public PostgreSQL/pooler on 5432/6543 (non-public ranges
subtracted). A private-VPC or owned in-cluster database needs a separately reviewed additive policy.
An in-namespace Supabase Kong is unsupported: the base neither admits nor isolates it, and
`deploy-kubernetes.sh` requires a public HTTPS `PROCHARTS_SUPABASE_PROXY_TARGET` on 443. The CNI
must enforce NetworkPolicy. Kubernetes uses `X-Real-IP` for client identity, so the ingress
controller must overwrite forwarding data and trust only exact LB/CDN CIDRs; the VM uses
`CF-Connecting-IP`. The app never reads both or accepts a forwarding chain.

### State, configuration, and release identity

Supabase/PostgreSQL is the only durable store and is not installed here. Migration is a separately
approved, backed-up expand/contract pre-deploy step; rollback never down-migrates. Secrets
(`procharting-app-secrets`, `procharting-database`, optional provider credentials, `ghcr-pull`) are
pre-provisioned, never committed; preflight rejects release-credential read/write/delete on Secrets.
Workloads can still reference namespace Secrets, so protected release source and environment
approval stay in the trust boundary; release source holds only synthetic host/digest placeholders.
Missing objects or keys fail rollout. ConfigMaps are Kustomize-hashed, so an `envFrom` change rolls
only its consumers. App pods set `PROCHARTS_ADMIN_CREDENTIALS_READ_ONLY=1`; admin credential changes
are Secret rotation, not pod state. `/api/health`, `/api/ready` and the startup guard read the
image's release contract, not env; `PROCHARTS_EXPECTED_SUPABASE_PROXY_TARGET` comes from a ConfigMap
and the container refuses to start on mismatch, so a Secret cannot forge the SHA or gateway.
`NODE_ENV=production` is explicit to keep admin cookies secure.

`publish-kubernetes-images.yml` builds five multi-arch images (app, market-data, scanner,
data-quality, python-runner) into dedicated `procharting-kubernetes-*` repositories, because VM
images are single-arch with a different baked proxy target and one commit must never overwrite an
immutable `sha-` tag with another origin or platform set. It builds from a digest-addressed Git
context at a protected-main commit, validates platforms, revision labels, max provenance, SPDX
SBOMs and builder identity, and binds digests with GitHub keyless attestations before smoke test
and promotion; an existing SHA tag must match the verified digest. `deploy-kubernetes.yml` and
`scripts/deploy-kubernetes.sh` pair an immutable manifest revision with a signed `sha-<40hex>` tag
and five digests, check a clean checkout, kubectl skew and the ingress, cert-manager and metrics
APIs, then server-side dry-run/apply through an ApplySet with parent
`configmaps/procharting-release` (`kubectl diff` previews changes; the dry-run reports owned
deletions). They verify rollout images and the health SHA through the new Ingress with production
Host/SNI, optionally re-check public DNS, and roll back by reapplying the previous revision with its
recorded tag and digests.

## Open items

In `todo.md` ("Deploy, infrastructure and CI runners"; "Tests, lint and CI coverage"; "Market data:
lake and data-quality reliability"): enforcing `pnpm lint`; protecting `main`; a docs-only path
filter for `deploy-vm.yml`; deploys waiting up to 6 h behind the daily-tail job; splitting lake
liveness from readiness; per-release scan latency and `indices`/`crypto` scanner gates; the VM 104
image keeper and memory decision; a Proxmox thin-pool alert; the Kubernetes scanner HPA.
