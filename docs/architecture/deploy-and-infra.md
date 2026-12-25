# CI, deployment and infrastructure

How CI gates changes and where jobs run, how a release reaches the production VM and rolls back, the
VM storage layout, and the boundary for a future Kubernetes deployment.

## Continuous Integration

`.github/workflows/ci.yml` runs on pull requests to `main` and pushes to `main`, on the self-hosted
`procharts-ci` runner (VM 104) or, for heavy jobs, `ubuntu-latest` (see Runner placement). Fork PRs
resolve to `ubuntu-latest` before any job starts, so fork code never runs on the persistent guest.
Every `uses:` is pinned to a full commit SHA.

- `changes` diffs the push range, or the merge base with the PR's pinned base SHA, and emits one
  boolean per area: `packages`, `market_data`, `scanner`, `data_quality`, `app`, `python_runner`,
  `kubernetes`, `mobile`, `migrations`. Filters map to consumers, not directories (a shared path
  feeds every area that copies, imports or tests it; `migrations` gates `admin-security`, whose
  `test:multi-asset-venues` reads every migration), and must run under macOS bash 3.2 (indexed
  arrays, no `declare -A`).
- Every failure mode falls open: a new branch, a force-push, an unfetchable base or any
  `.github/workflows/**` edit runs everything. A skipped job never satisfies a required check, so
  `ci-required` (always runs, `needs` every job, treats `skipped` as a pass) is the only context
  branch protection may require.
- Root `package.json` `"type": "module"` makes tsc emit the shared packages as ESM; without it tsc
  exits 0 but emits CommonJS that fails at start, and `npm test` only warns. So service Dockerfiles
  import compiled shared code after `npm run build`, never the service's own `index.js` (it starts
  the server).
- `build` runs the enforcing `pnpm typecheck:packages`; its `pnpm lint` (Lint audit step) is
  warning-only, while `mobile`'s lint fails the job. `app/procharts` is a separate npm project
  outside `pnpm-workspace.yaml`, typechecked in `admin-security`, which also runs its `npm test`
  scripts as an explicit list ([repository.md](repository.md), "Typecheck, lint and CI").
- Playwright runs inside `mcr.microsoft.com/playwright`, pinned by digest, because
  `playwright install --with-deps` needs sudo and `gha` has none; bump the image with
  `@playwright/test` in `app/mobile/package.json` and `app/procharts/package-lock.json`. The only
  web e2e spec in CI, `tests/e2e/pane-stale.spec.ts`, uses `E2E_NEXT_SERVER=production` for memory;
  local runs keep `next dev`.
- `app-image` names GHA cache scope `ci-app`, but its log shows no cache import or export: the
  flags have no effect in that `run:` step, so it always builds cold (~4 min). It asserts uid 1000
  and a `0:0:444` release contract that env overrides cannot change.

### Runner placement

Repository variable `CI_RUNNER` places the nine heavy jobs: `github-hosted` on `ubuntu-latest`,
anything else on `procharts-ci`. Except for fork PRs, `changes` and `ci-required` stay on
`procharts-ci` (GitHub bills each job at least a minute), as does `deploy-vm.yml`'s build: it is not
a check, and a build per push would spend the included minutes, which the GitHub-hosted Kubernetes
workflows also draw on.

`.github/workflows/ci-runner.yml` sets `CI_RUNNER` hourly, after every CI run while CI is hosted,
after failed CI runs otherwise, and on dispatch. It runs on `procharts-ci` because it must work when
hosted minutes are gone, and has no `pull_request` trigger, so budget changes act only after merge.
`scripts/ci-runner-budget.mjs` decides (test: `scripts/tests/ci-runner-budget.test.mjs`):

- At `CI_GITHUB_MINUTES_QUOTA` minus `CI_GITHUB_MINUTES_RESERVE` (defaults 1000, 100) of the UTC
  month's account-wide minutes, or any paid usage, CI moves to VM 104.
- A hosted job GitHub refused this month (a `cancelled` one only if its annotation names billing,
  since outages cancel the same way) sets `CI_RUNNER_EXHAUSTED_MONTH`, pinning VM 104 for the month.
  The newest run of that branch and event is re-run once CI is on VM 104 (a previous-month refusal
  on either side); re-runs read variables at re-run time.
- Any read or parse failure picks VM 104 and fails the job. `CI_RUNNER_MODE` (`auto`,
  `github-hosted`, `self-hosted`) is the owner's override.

Secret `CI_RUNNER_BUDGET_TOKEN` (fine-grained: account Plan read, repository Variables read/write;
`GITHUB_TOKEN` can do neither) must be replaced before it expires and, since it shares VM 104 and
the `gha` account with CI jobs, whenever VM 104 is rebuilt. Without it `CI_RUNNER` stays put and
the job fails while hosted; the fallback is `gh variable set CI_RUNNER --body self-hosted`.

`CI_RUNNER_MODE` is `self-hosted` since 2026-12-07. The account's 2,000 included minutes for
December 2026 were used by 2026-12-04, by this repository's hosted CI on Dec 1-2 and by the
account's other private repository. GitHub then refused every hosted job, with the annotation "The
job was not started because recent account payments have failed or your spending limit needs to be
increased." In `auto` mode the monitor moves CI back to hosted runners on the 1st of each month;
`gh variable set CI_RUNNER_MODE --body auto` restores that. In pinned mode the script reads no usage.

Outside `ci.yml`, `report-observability.yml`'s `report` job and the `monitor` and pull-request
`test` jobs of `scanner-availability.yml` and `domain-registration.yml` run on `procharts-ci`. The
two `test` jobs use the `changes` job's fork condition. What still resolves to `ubuntu-latest`:
every job of a fork PR (CI and the two `test` jobs), Deploy Kubernetes and Publish Kubernetes
Images (see GitHub Actions runner isolation). The two Kubernetes workflows cannot start while the
account's included minutes are used.

## GitHub Actions runner isolation

Proxmox VM 104 (`procharts-ci`) is the build boundary: 4 GB usable RAM, no application data, the
runner in `/opt/actions-runner` as non-login `gha` with Docker but no `sudo`, and inbound SSH only
from the Proxmox bridge gateway. The VLAN has no routed IPv6, so the guest disables IPv6 and filters
AAAA answers through loopback `dnsmasq`. VM 102 keeps the `procharts-vm` label (deploy and
daily-tail jobs); ordinary CI never schedules there. Kubernetes publication stays GitHub-hosted
because it verifies provenance with `--deny-self-hosted-runners`, and deployment because it writes
the production kubeconfig into the job. Procedures: `infra/github-runner/README.md`.

Secret `PROCHARTS_TELEMETRY_TOKEN` reaches VM 104 in the environment of `report-observability.yml`'s
`report` job and shares the `gha` account with CI jobs, like `CI_RUNNER_BUDGET_TOKEN`; replace it
whenever VM 104 is rebuilt. The app accepts it as the ingestion bearer of `POST /api/telemetry`
when it equals `OBSERVABILITY_INGEST_TOKEN` or, if that is unset, SHA-256 of `procharts-telemetry:`
plus the trimmed admin password (observability.md); in the second form the secret is derived from
the admin password. In `/api/telemetry` it admits events of the closed schema from the `ci` and
`mcp-client` sources, rate-limited per minute. It is not a health-read token.

Docker state is disposable per job (test: `scripts/tests/github-runner-cleanup.test.sh`).
`cleanup.sh` keeps the newest Playwright image via a never-started `procharts-ci.keep` container;
until that keeper is installed on VM 104 (`todo.md`), jobs re-pull 2.7 GB and grow dockerd.
`infra/github-runner/30-restart.conf` sets `OOMPolicy=continue` (an OOM fails the step, the
listener survives) and `TimeoutStartSec=200s`, above the startup cleanup's 190 s. Both Playwright
steps pass `--oom-score-adj=1000` so the container, not the `docker` client, is the victim. The image
build (root `Dockerfile`, so also deploy-vm.yml's production image) and the stale-chip build
(`app/procharts/playwright.config.ts`) set `NEXT_WEBPACK_BUILD_WORKER=1`: nextra otherwise keeps
compile memory in the main process, which OOM-killed app-image's buildx client on 2026-10-11 (a bare
exit 255). `memory-report.sh` (same directory) wraps the stale-chip step and app-image's
`docker buildx build`, where it samples the BuildKit container; measurements are in the README's
"What the stale-chip step holds" and "The app-image build".
`ci.yml` sets `SEGMENT_DOWNLOAD_TIMEOUT_MINS: 3` for every job: a GitHub cache restore can stall
near 100% until the toolkit's 10-minute default, which on 2026-10-21 cost admin-security its
15-minute budget in setup-node's npm cache restore. A stall now falls through to a cache miss.

## VM deployment

VM 102 serves `tradingvoo.com`. Caddy owns `127.0.0.1:3000` and proxies to the live app
container; Cloudflare Tunnel publishes that port with no inbound VM ports. The Caddy label must be
host-agnostic `http://:3000` with `bind 127.0.0.1`: cloudflared keeps the public Host, and a
`http://127.0.0.1:3000` label returns an empty 200 to tunnel traffic. Caddy-path probes send
`PROCHARTS_PUBLIC_HOST` and reject empty bodies. Template `infra/proxy/Caddyfile.tmpl` renders the
live `/etc/caddy/procharts.caddyfile` (`root:ooo` `0664`), rewritten each cutover.

The VM builds nothing. `.github/workflows/deploy-vm.yml` runs on every push to `main`: `build`
pushes app, market-data, scanner, data-quality and python-runner images tagged `sha-<commit>` to
`ghcr.io/rabinovich101/procharting-*`, and `deploy` runs `scripts/deploy-vm.sh` on VM 102 in
concurrency group `procharts-vm-deploy` (shared with `market-data-daily-tail.yml`, never
cancelling). Dispatch with `image_tag` (`sha-` + 40 hex) skips the build and re-runs the cutover
with migrations in `auto`, because it also retries a release that stopped before migrations.

The app image builds with no GHA cache. Uploads from `procharts-ci` to the Actions cache
have run at ~0.14 MB/s since about 2026-10-22, against 2.7-3.8 MB/s on 2026-10-21; downloads
still run at ~3.6 MB/s. BuildKit's gha exporter uploads one layer at a time, has no deadline on
that upload, and holds the step until it ends, even after the image is in GHCR. The app's
`mode=max` export grew the step from 2-13 min to 19-22 min, and after the 2026-10-31 base-image
update (~1.1 GB to upload) run 41217683979 hit the 45-minute job timeout twice; `deploy` was
skipped both times and the old release kept serving. The cache never paid for itself: the
`npm run build` layer changes on every commit, and the deps-stage hit took 88-104 s against
62-69 s for npm ci. The service images keep `mode=max`, since `deploy-vm.sh` reuses a running
service only when its image layers are identical. A service export is seconds on a normal deploy,
but after a base-image update it uploads the new base and every service layer (~210 MB, ~25 min
at that rate). An `image_tag` dispatch cannot rescue a build that stopped after the app image:
every service is pulled at the same tag, and those images were never pushed.

Both jobs start with `Require main`, which fails the job when `github.ref` is not `refs/heads/main`,
before Checkout. A dispatch from another branch or a tag therefore neither builds nor deploys, and
a rollback must be dispatched from `main`; from there it still takes any existing `sha-` tag. The
other dispatchable workflow on `procharts-vm`, `market-data-daily-tail.yml`, starts both of its
jobs (`session-guard`, then `daily-tail`) with the same `Require main` step. A schedule always runs on `main` and passes it. The job's
`Audit bellwether freshness` step runs under `always()`, so it also requires that guard to have
succeeded: after a refused ref Checkout is skipped, and the script on disk would be whatever an
earlier job left in the runner's persistent workspace. A dispatch runs the dispatched ref's copy of
the workflow, so each guard holds only on refs that carry it. A branch cut before a workflow's
guard still runs its own unguarded copy when dispatched, until it is deleted or updated from
`main`, and merged branches are not deleted automatically here.

### Daily tail retry

GitHub creates the 21:30 UTC scheduled run of `market-data-daily-tail.yml` hours late: the 30 runs
before 2026-12-09 started between 00:54 and 21:02 UTC the next day. A run takes about 2 h 35 min,
and the [VM 102 daily reboot](#vm-102-daily-reboot) at 06:00 UTC (winter) takes its runner away:
the step ends with "The operation was canceled" and the run concludes `failure` at about 06:00:20.
7 of those 30 runs ended that way (11-10, 11-17, 11-24 to 11-27, 12-09); on 12-09 7,634 of about
24,000 active stocks were left a session behind, and nothing retried until the next night.

`.github/workflows/market-data-daily-tail-retry.yml` ("Retry Daily Market Data") runs on
`workflow_run` `completed` of that workflow, on `procharts-ci` (VM 104, which does not reboot with
VM 102), with `actions: write` and `contents: read`. When the run concluded `failure` on attempt 1
it POSTs `/repos/{owner}/{repo}/actions/runs/{run_id}/rerun-failed-jobs` with `curl` and
`GITHUB_TOKEN`, the same call `scripts/ci-runner-budget.mjs` makes on that runner. Any
first-attempt failure is re-run, whatever the cause, because the sweep is idempotent and resumable
(`REFRESH=1 TAIL_ONLY=1` under a `flock`). The re-run is attempt 2 and is never re-run again.

- The re-run keeps the original run's `GITHUB_REF` and `GITHUB_SHA` (GitHub's re-run docs), so a
  scheduled run's re-run is on `refs/heads/main` and passes `Require main`. It checks out that
  first attempt's commit, not the current `main`.
- It waits for a `procharts-vm` runner, which returns once VM 102 has booted, and for the
  `procharts-vm-deploy` group. The group holds one pending run: a deploy queued while the re-run is
  pending cancels the re-run (which is then not retried), and a re-run queued while a deploy is
  pending cancels that deploy. The scheduled run already behaves this way.
- Not re-run: a nightly run still pending in `procharts-vm-deploy` when another run queues in that
  group is cancelled by GitHub (the group's default `queue: single` keeps one pending run and
  cancels the one it replaces) and concludes `cancelled`. Re-running `cancelled` would also re-run
  a run the owner cancelled by hand, so the condition stays `failure`.
- After the reboot the `procharts-vm` runner returns before the services, and the refresh would
  fail at once: `backfill-us-market.sh` exits 2 with no running market-data container, and
  `backfill.ts` exits 2 when its first database query fails. So `market-data-daily-tail.yml` runs
  `Wait for the lake and the database` between Checkout and the refresh. Every 10 s it checks
  that the market-data container the script picks (its lookup, copied verbatim and kept equal by
  `scripts/tests/market-data-daily-tail-retry.test.mjs`) and `supabase-db` both have Docker
  health `healthy`. Normally that holds on the first poll. After 20 minutes it names whichever is
  not ready and fails, which skips the refresh; `Audit bellwether freshness` still runs. Postgres
  has taken from 42 s to about 8 min to accept connections after a reboot. market-data's own
  health check (`/health`) already fails while the database refuses connections. The wait also
  covers a first attempt that GitHub starts just after the reboot.
- Not covered: the data disk stays saturated for about 40 minutes after the reboot, so a re-run
  started then runs slower. A failed attempt 2 is not re-run. It is still reported, because
  `report-observability.yml` watches `Maintain Daily Market Data` (not this retry workflow), and
  on the health page the scanner snapshot stays a session behind.
- A dispatch from a branch other than `main` fails `Require main` and is re-run once, failing the
  same way.
- The late start itself is not fixed: the trigger is still GitHub's schedule. A run that starts
  after about 03:25 UTC still loses its first attempt to the reboot, and one that starts during the
  US session stores the forming day's Yahoo bar, which the next sweep replaces with the settled one.

### Release sequence

`scripts/deploy-vm.sh` `main()`:

1. Load `/etc/procharts/app.env`, wire service URLs, validate probe settings.
2. Preflight: the persisted Caddy backend must match Caddy's admin API and its slot must run; the
   config is re-rendered and proven with the production Host, or the exact file is restored.
3. Require a public Supabase URL and key in the rendered container env file (runner variables do
   not count; values are never printed).
4. Capture the live app's `sha-` tag as the recovery target; a live slot without one stops the
   deploy before shared services change.
5. Redis (`infra/redis`): `compose up --wait` on its `redis-cli ping` healthcheck.
   - An unchanged container keeps running, so rate windows, leases and lockouts survive deploys,
     rollbacks and recovery.
   - A changed definition is recreated in place, under a live slot that already uses it. The
     state is lost, and live admission fails closed until the new Redis answers.
   - A Redis that will not start stops the deploy. On the first deploy the live slot does not use
     Redis yet and is unchanged. After that, its admission is failing closed, and the error says
     how to restore it.
   - `PROCHARTS_REDIS_DEPLOY=off` skips the step.
6. Apply `pre-market-data` migrations: the files that are new or edited since the last deploy
   ([Migrations](#migrations)).
7. Market-data: pull the release-tag lake images (`PROCHARTS_MARKET_DATA_BUILD_ATTEMPTS`, 3; a
   registry failure keeps the old containers), require the offline Yahoo canonicalization probe,
   then lake `/health` and the exact `/backtests/universe` snapshot, direct and through the app. A
   running service is reused only when config, image and behavior probe match, never for a rollback
   tag. Probes are bounded by `PROCHARTS_SHARED_HEALTH_TIMEOUT_SECONDS` (3 s, the app's
   `READINESS_TIMEOUT_MS`). `PROCHARTS_MARKET_DATA_DEPLOY=off` is the only bypass.
8. Apply `*.post-market-data.sql`, the phase for repairs that need the new market-data writer. They
   must be replay-safe (an edit, a failed attempt or a forced deploy runs them again) and fail fast
   rather than wait on a draining scanner's lock.
9. Scanner, then data-quality, each reused when unchanged and healthy. Then the alerts service
   (`scripts/deploy-alerts.sh`): pull, `compose up --wait`, `/health`; a failure is reported and
   never fails the deploy ([alerts.md](alerts.md#deploy)). Then the observability
   collector (`scripts/deploy-observability.sh`), reused when its image signature, rendered env,
   run options and network are unchanged and it is healthy and active. Otherwise a passive
   candidate replaces it, and a failed candidate keeps the old collector without failing the
   deploy ([observability.md](observability.md)). `PROCHARTS_FORCE_DEPLOY=1` recreates services
   and disables every reuse fast path.
10. Advisory wait (never fails) for consecutive market-data and scanner health passes.
11. App blue-green release.

### Scanner availability monitoring

`.github/workflows/scanner-availability.yml` checks the public stock scan every five
minutes and on manual dispatch. It runs on `procharts-ci` (VM 104), separately from
the application on VM 102. The fixed self-hosted runner avoids consuming the private
repository's hosted-minute allowance. A runner or shared-host outage can queue checks.

`scripts/scanner-availability-monitor.mjs` requires HTTP 200, nonempty valid rows, and
a response within 12 seconds, with a 20-second deadline including body parsing.
Three unsuccessful probes, ten seconds apart, open one GitHub issue. The workflow
assigns the repository owner, or `SCANNER_MONITOR_ASSIGNEE` when configured. GitHub
notification preferences determine email delivery. An open incident needs two
consecutive healthy probes to close; recurrence reopens the same issue. Unchanged
failures do not add comments. A marker and direct paginated issue listing reconcile
an uncertain create response without blindly retrying it. A GitHub read that answers 5xx
is retried once after 5 s; a write is never repeated. On 2026-12-18 at 19:08 UTC a run
failed on one 503 from the issue listing.

VM 102 reboots at 08:00 Asia/Jerusalem every day ([VM 102 daily reboot](#vm-102-daily-reboot)),
and the first run after that fails while the VM restarts. A check that fails from 08:00 to 08:12
local time counts as that planned reboot: 06:00-06:12 UTC in winter, 05:00-05:12 UTC in summer.
The script reads the time after the probes and computes the local time with `Intl`, so the
window follows daylight saving time.
- Such a run writes its probes and a `Planned reboot (08:00-08:12 Asia/Jerusalem)` line to the
  job summary, opens or reopens no issue, and passes.
- An issue that is already open stays open on a failure. Two consecutive healthy probes still
  close it.
- The 08:13 run is the first that can alert. It starts with no open issue, so one healthy probe
  of its three passes it, and it fails only if scans still fail at about 08:14.
- On 2026-12-21 the 08:03 run failed and scans answered again by about 08:08. On 2026-12-20,
  before the warm-up fix, the 08:13 run's third probe was healthy, so that morning would also
  have passed. A morning with Postgres crash recovery has not been measured since the fix
  (todo.md).
- A real outage that starts in the window is reported by the 08:13 run, about ten minutes
  later than at any other time.

GitHub drops most runs of the `3-58/5` schedule:

- It created 3 scheduled runs between 2026-10-05 19:00Z and 2026-10-06 07:00Z (19:11Z,
  00:47Z and 06:53Z), none during the 05:00–05:39Z scanner outage, so no issue opened.
- On 2026-10-19 it created runs at 00:33Z, 05:12Z and 10:45Z. The 05:12Z run reopened
  the issue at 05:14Z. Scans recovered at about 05:28Z, but the issue stayed open until
  the 10:45Z run closed it at 10:46Z.

`procharts-ci-scanner-dispatch.timer` on VM 104 therefore sends a `workflow_dispatch`
event at the cron's minutes (`OnCalendar=*:03/5`). GitHub does not shed dispatch events
the way it sheds scheduled runs; the run list after installation is to confirm that
(todo.md). The job, its per-run `issues: write` token and its concurrency group are
unchanged. The schedule stays as the fallback: a dead timer or an expired token degrades
to the sparse schedule rather than to no checks. Units, installer and token setup are in
`infra/github-runner/` ([README](../../infra/github-runner/README.md), "Workflow
dispatch timers"). Limits:

- A dispatched run waits behind any CI job on the one runner. The concurrency group keeps
  one pending run and cancels the older one, so during a CI job longer than five minutes
  dispatches are dropped on purpose, and five minutes holds only while the runner is idle.
- A VM 104 outage stops both the timer and the runner. The absence of an issue therefore
  does not show the scanner was available.
- Each run ends with the runner's job-completed cleanup (`cleanup.sh --job-completed`: a
  full `docker system prune` and the Playwright keeper), so that runs about 288 times a day
  instead of 3-8. CI already prunes after every job, so no CI job depends on what it removes.
- The run's actor is the token owner, and a failing check fails the run outside the planned
  reboot window, so during an outage GitHub also sends a "run failed" email about every five
  minutes, beside the issue.
- About 288 runs a day appear in the Actions list. On 2026-10-19 a healthy run took 14 s,
  a recovery run 29 s and a failing run 93 s.
- `report-observability.yml` starts after every monitor run. Its `report` job was
  GitHub-hosted until 2026-12-07 and billed as a full minute: at 288 runs a day about 8,600
  minutes a month, against a CI budget of 1,000 (Runner placement). That is why the job is
  skipped for a Scanner availability run that concluded `success` or `cancelled` (a dispatch
  superseded while the runner was busy). It now runs on `procharts-ci`, and the skip stays
  because each report would queue a second job on the one runner; a failed run is still
  reported. A run that passes in the planned reboot window concluded `success`, so it is not
  reported either. The skipped reporter runs appear in the Actions list and start no job. The health
  collector needs no success events from the
  monitor: its `ci` source goes stale after 48 hours without any workflow event, and CI and
  CI runner events arrive far more often.
- A stopped timer is reported by the scheduled runs. The timer stayed uninstalled from #660
  (2026-10-19) to at least 2026-12-02 (`systemctl status` on VM 104: unit not found; no
  `workflow_dispatch` run in between) with no alert, and the schedule alone produced 2 to 4
  runs a day in late November 2026. GitHub sheds the hourly `ci-runner.yml` cron the same
  way (1 to 4 runs a day). Since then:
  - A run started by the `schedule` event lists this workflow's newest `workflow_dispatch`
    run on `main` (`actions: read`). None, or none in the last 20 minutes (four missed
    ticks), opens or reopens a second issue, `[Scanner] Five-minute checks stopped: VM 104
    dispatch is not running`, with its own marker and the same assignee. A scheduled run that
    finds a fresh one closes it. It covers a timer that was never installed, is stopped, or
    whose token expired or was revoked.
  - The check runs after the scanner incident is settled and does not fail the run, so the
    reporter still skips it and only the issue alerts. A lookup error does fail the run.
  - It runs only when GitHub's schedule fires, so it opens and closes hours late, as sparse as
    the fallback itself. A dispatched run proves its own dispatch and skips the check.
  - A manual `gh workflow run` counts as a dispatch for 20 minutes. A VM 104 outage stops the
    runner too, so no run reports it.

Dispatch needs a stored credential, which the job itself never did:

- **Token.** A fine-grained token for this repository with **Actions: read and write**,
  the narrowest permission that can create a dispatch event. It lives on VM 104 at
  `/etc/procharts-ci/scanner-dispatch.token` (root, 0600), never in the repository, a unit
  file or GitHub secrets. `LoadCredential=` hands it to a `DynamicUser=` service, and the
  script passes it to `curl` on stdin, not in its arguments.
- **What a leak allows.** The permission can dispatch any workflow on any existing branch,
  cancel or re-run runs, and disable workflows. It cannot push, so whatever it runs is code
  already on a branch of the repository.
  - `deploy-vm.yml` (#662) and `market-data-daily-tail.yml` (#665) refuse a dispatch from
    any ref but `main`, but a dispatch runs the named branch's copy of the file. A branch cut
    before a guard still builds and deploys, or runs its daily-tail scripts on VM 102, until
    it is deleted or updated from `main`. List them with `git fetch --prune origin && git
    branch -r --no-contains 96a9e60f` (#665's squash, which also contains #662's guard). The
    check follows commits, so a squash-merged PR's own branch is listed too.
  - From `main` it can still release any existing `sha-` image tag, and re-run a past
    deploy.
- **Who can read it.** `gha` is in the `docker` group, which is root-equivalent, so every
  CI job on VM 104 can read the file. VM 104 is already inside the production trust
  boundary: `deploy-vm.yml`'s `build` job runs there with `packages: write` and pushes the
  images VM 102 releases. The token adds no new boundary, but it is a credential that
  keeps working off the VM until it expires or is revoked.
- **Rejected alternative.** A timer that runs the monitor script itself with an
  issues-only token would leak less. It would need Node and a copy of the script on the
  host, reinstalled with sudo after every change. It would lose the run link and run logs,
  and its issue writes would sit outside the concurrency group.

The job uses its own `issues: write` token and does not depend on the optional
data-quality webhook or GitHub token in production. Outages and notification errors
fail the workflow. The scan checks default stock availability, not every filter,
market, account flow, or data-freshness guarantee. See
[`scanner-availability-incident.md`](../verification/scanner-availability-incident.md)
for the incident evidence and maintenance plan.

### Daily tail dispatch

`market-data-daily-tail.yml` ("Maintain Daily Market Data") has cron `30 21 * * 1-5`. GitHub
created its last 30 scheduled runs (late October to 2026-12-09) 3.5 to 23.5 hours late, the delay
growing over that time. Every run's `createdAt` equals its `startedAt`, so GitHub creates the event
late; the `procharts-vm` runner does not hold it. A refresh takes about 2 h 35 min. A late run
leaves the scanner a session behind for up to a day, some runs fell inside the New York session,
and 7 of the 30 were killed by VM 102's 06:00 UTC reboot.

`procharts-ci-daily-tail-dispatch.timer` on VM 104 dispatches the workflow on `main` at 21:30 UTC
on weekdays (`OnCalendar=Mon..Fri *-*-* 21:30:00 UTC`, `Persistent=true`). It shares the scanner
timer's script and token; units, installer and the owner's install steps are in
`infra/github-runner/` ([README](../../infra/github-runner/README.md), "Workflow dispatch
timers"). The job still runs on `procharts-vm` inside `procharts-vm-deploy`, so its logs, the
bellwether audit, the failure email, `report-observability.yml` and `Retry Daily Market Data`
work as before. The schedule stays as the fallback.

21:30 UTC is the earliest start that is right all year. A run while the session is open stores
today's forming bar for every stock: without `--to` the window ends now (`backfill.ts:171`); a
window ending inside the SIP delay fetches Yahoo and SIP together (`stocks.ts:2770`); only settled
SIP bars, from the close plus 15 minutes, replace Yahoo's rows (`stocks.ts:1000-1010`, `:2744`);
Yahoo's daily response keeps the forming day (`realignYahooDailyLiveQuote`); and a 1d row is
replaced outright by the next write (`db.ts:381`, `:428-446`). The bar settles at 16:15 New York,
21:15 UTC in EST and 20:15 UTC in EDT.

A `session-guard` job (`scripts/market-data-daily-tail-guard.mjs`) runs first on `procharts-vm`
with `actions: read` and decides whether `daily-tail` runs, and up to when:

- While the New York session is open (weekdays 09:30 to 16:15 `America/New_York`; holidays count
  as open days) the run refreshes the settled sessions only. The guard outputs `to` = 1 ms before
  today's 09:30 New York open; `daily-tail` passes it as `TO` to `backfill-us-market.sh`, which
  passes `--to` to `backfill.ts` (`parseArgs`, `backfill.ts:171`). The Yahoo fetch keeps keys up
  to and including its end (`stocks.ts:2688`) and today's stock key is the open itself, hence the
  1 ms. `stocks-upstream.test.mts` ("a daily persistence fetch ending 1 ms before today's open
  stores no forming bar") proves it with a Yahoo response that carries today's live row. The job
  is then named `Refresh settled 1D candles`, and its bellwether audit uses
  `AUDIT_MAX_SESSIONS_BEHIND=2`, because a bellwether a user viewed already holds today's forming
  bar.
  - Forex, commodities and bonds are Yahoo only, and their daily keys fall before 09:30 New York,
    so the bound does not drop their forming row. They store it as every run does today: both
    markets are still trading at 21:30 UTC.
  - A stock that already holds today's forming bar (a user viewed it) is past the bound, so the
    settled-only run leaves it alone (`backfill.ts:355`); the next full run refreshes it.
- It skips when another run's refresh job succeeded since the latest weekday 21:30 UTC tick. The
  guard reads each earlier run's jobs (`/actions/runs/{id}/jobs`) and tells the two refreshes
  apart by job name: `Refresh 1D candles` (full) satisfies every later run; `Refresh settled 1D
  candles` satisfies only a later settled-only run, because it did not fetch today's session. A
  run the guard skipped concludes `success` with its refresh job skipped, so it never counts, and
  neither does a failed refresh. `Retry Daily Market Data` re-runs the same run id, which the
  guard excludes, and a re-run of failed jobs keeps the guard job's first answer.
- A `schedule` run that finds no `workflow_dispatch` run since that tick refreshes and prints a
  `::warning::` that the VM 104 dispatch did not arrive.
- The dispatch input `force` refreshes up to now, bypassing both. A run list or jobs list GitHub
  will not return, or a guard that cannot run, refreshes with a warning: a duplicate refresh costs
  less than a lost session. (A guard that cannot run at all outputs no bound, so that run fetches
  up to now.) `daily-tail` runs unless the guard answered `run=false`
  (`needs.session-guard.outputs.run != 'false'`): a guard step that exits 0 without writing its
  outputs refreshes instead of ending the run `success` with nothing refreshed, which the retry
  would never see. A failed guard job still skips `daily-tail` through the implicit `success()`.
- A skip leaves `daily-tail` skipped and the run `success`, so nothing re-runs it.
- On any ref but `main`, `Require main` is the first step of `session-guard` and `daily-tail`
  needs `session-guard`, so nothing from the branch runs beyond the refusal
  (`market-data-daily-tail-guard.test.mjs` pins the order). Once #785 is on `main`, a refused
  branch dispatch is re-run once by `Retry Daily Market Data`, so it shows two failed attempts.

Limits:

- With the token missing, expired or revoked, or VM 104 down, the dispatch never arrives and the
  refresh starts as late as before; the guard only bounds the late runs that fall inside the
  session to the settled sessions. Nothing alerts at once: the warning sits in the late run, and `/admin/health` shows a
  stale daily session through the scanner coverage check.
- GitHub's handling of `workflow_dispatch` events under load is unmeasured here: before this, the
  repository had 3 dispatch runs in total, all manual.
- The stocks leg now runs from about 21:30 to 00:05 UTC, so forex, commodities and bonds (Yahoo
  only) run after about 00:05 UTC instead of whenever the schedule fired.

### Outage monitoring

On 2026-10-21 the Proxmox host's only NVMe hung at 01:35Z (see "Proxmox host NVMe" below). VMs
101, 102 and 104 died together, and both sites served Cloudflare 530 (error 1033) for about 8
hours. Nothing alerted: the scanner monitor and its dispatch timer run on VM 104, and the
scheduled fallback queued for 5 hours. A host-wide outage needs a checker that runs off the host.

`infra/outage-monitor/` ([README](../../infra/outage-monitor/README.md)) is a Cloudflare Worker.
It is not deployed yet: deploying waits on the owner's GitHub App and `wrangler login` (todo.md).

- **Probes.** Its cron (`* * * * *`) probes `https://tradingvoo.com/api/ready` and
  `https://thefiscalwire.com/api/health` from Cloudflare's edge. Only HTTP 200 counts as up.
  Redirects are not followed, and the probe deadline is 10 s.
- **Down episodes.** A site's episode starts at its first failed probe. Only a pass of 2 minutes
  ends it, so a site that fails 9 minutes in every 10 still alerts.
- **Open.** An episode reaching 10 minutes opens the GitHub issue (`[Outage] Public site
  unreachable`), assigned to `rabinovich101`. A later episode reopens the same issue with an
  @-mention: a recurrence, a second site failing while the issue is open, or a failure after
  the issue was closed by hand. Each episode notifies once.
- **Close.** The issue closes once every site has been up for 2 minutes. An issue already
  closed by hand, deleted or transferred is left alone, and the monitor's own state is cleared.
  The issue is found again by its marker among the App's issues, never by a stored number, so a
  deleted issue cannot block the next alert.
- **The 08:00 reboot.** VM 102's reboot takes the page down for about 1.5 minutes.
  - `/api/ready` fails until Postgres accepts connections and the scanner is back: about 2.5
    minutes after a clean or fast recovery (2026-10-06), so the 10-minute wait absorbs it.
  - A crash recovery like 2026-10-01's (about 8 minutes) leaves about 2 minutes of margin. A
    slower one opens the issue, which then closes 2 minutes after recovery.
- **State.** Per-site up/down changes, down episodes, the episodes already reported and the
  last check time live in one SQLite-backed Durable Object.
  - A Workers KV read can miss a write made a minute or more earlier, which would keep restarting
    the 10-minute clock.
  - After more than 3 minutes without a check (a failed deploy, a Cloudflare gap) every clock
    restarts, so the first check back can neither open nor close the issue.
- **Identity.** It authenticates as a GitHub App limited to Issues on this repository, so the
  issue author is `<app>[bot]` and the assignment or mention notifies the owner under their
  notification settings.
  - By default GitHub sends no email about a person's own activity ("Your own updates" is off),
    so an issue opened with the owner's own token would normally reach no one.
- **Credentials.** A missing client ID or key fails every check (`ok:false` in Workers Logs)
  rather than only the first outage's. Cloudflare emails no one about a failed cron
  invocation, so check `wrangler tail` after each deploy.
- **Cost.** It fits the Workers Free plan: 1,440 invocations and Durable Object writes a day, a
  few milliseconds of CPU each, and GitHub calls only when an episode is reported or the issue
  closes.

Rejected alternatives:
- **A GitHub-hosted scheduled workflow.**
  - GitHub sheds scheduled runs: 3 in 12 hours for the scanner's 5-minute cron, above.
  - Every hosted job bills at least one minute, so a 15-minute check is about 3,000 minutes a
    month. October 2026 had used 1,653 by the 21st (CI runner log), and hosted jobs are refused
    once the included minutes run out.
- **A Cloudflare Tunnel Health Alert.** It would add no code, but it fires on each tunnel status
  change and has no minimum-duration setting. VM 102's tunnel drops during the 08:00 reboot, so
  watching it would mail every morning.

Limits:
- It sees what a visitor sees. It cannot tell a dead host from a dead tunnel; the issue's
  first step is `ssh proxmox 'qm list; lsblk'`.
- It checks `/api/ready`, which fails on a missing market-data, scanner or Supabase dependency
  too, not the scanner's latency or data.
- A Cloudflare-wide outage takes the monitor down with the sites.
- Nothing deploys it on merge: redeploy by hand after changing it.
- What is proven so far: unit tests (33, in CI's market-data job) cover a 530 opening the issue
  and the episode rules above. The [alert drill](../../infra/outage-monitor/README.md#alert-drill)
  will prove the deployed path (cron, Durable Object, App token, issue, email) against a 404
  path, with no production outage. It has not run yet.
- Whether a Worker's subrequest sees 530 while every tunnel is down stays unverified until a real
  outage. The Worker has no route on the thefiscalwire.com zone, so each probe enters that zone
  the way an outside client's request does, and Cloudflare answers any client 530 then.
  `global_fetch_strictly_public` only matters for a zone the Worker is routed on; it is kept so
  that a future route cannot make the probes skip the tunnel.
- Whether its probes would see a delegation loss is unverified. When `thefiscalwire.com` expired
  on 2026-12-01, Cloudflare's edge kept serving both sites to any client that reached it (see
  "Domain registration" below), and a Worker's subrequest may reach the edge the same way. The
  domain registration monitor reads the registry instead.

### Domain registration

ProCharts lives at `tradingvoo.com` since 2026-12-02: registered at Namecheap on
2026-12-02 09:54:51Z for one year at a time, delegated to Cloudflare's `ben.ns.cloudflare.com` and
`itzel.ns.cloudflare.com`. The apex is a proxied CNAME to the `tradingvoo` tunnel
(`d87ddb4c-18fc-44bc-8895-6c8c26977ac6.cfargotunnel.com`), whose one route sends `tradingvoo.com`
to `http://127.0.0.1:3000`. VM 102's `cloudflared` service runs that tunnel's token. Before the
move it served `procharts.thefiscalwire.com`; the news site stays on `thefiscalwire.com`, which the
monitor below no longer watches. An expired registration or a changed delegation takes the site
down while every server stays healthy. Owner steps, symptoms and the Cloudflare deadlines:
[docs/runbooks/domain-expiry.md](../runbooks/domain-expiry.md).

Naming since 2026-12-02: users see the product as **TradingVoo** (page titles, sign-in, docs pages,
PDF and CSV exports, the mobile app's labels, the auth mail sender name). The repository, package
scopes (`@procharting/*`), the Python SDK module (`procharting`), environment variables
(`PROCHARTS_*`, `PROCHARTING_*`), browser storage keys, cookies, the mobile URL scheme and bundle id,
runner labels and image names keep the old name: renaming any of them breaks saved data, sign-in
or deploys.

Incident that led to the move: `thefiscalwire.com` expired on 2026-12-01 (below). It was renewed on
2026-12-02 08:25Z, but its delegation still pointed at Namecheap's parking pair, and the owner moved
ProCharts to the new domain instead.

Incident, 2026-12-01 (UTC):
- **15:04:51.** The registration expired.
- **15:19:49.** The registry's "last changed" time. Namecheap replaced the delegation with its
  parking pair `dns101/dns102.registrar-servers.com`, which answer `ns1/ns2.lander.d.parity.domains`
  and serve a parking page. TLS to both sites failed from then on.
- **19:17.** Read by hand, the registry record still showed expiration 2026-12-01T15:04:51Z and
  `client transfer prohibited`. `curl --resolve` to Cloudflare's edge (104.21.1.1) got 200 from
  `/api/ready` and `/api/health`, so nothing on our side had failed.
- **Why no alert.** No check read the registration or the delegation. The outage Worker is not
  deployed. GitHub created no scheduled scanner monitor run between 03:58Z and 19:27Z, and the
  VM 104 dispatch timer is not installed. Workflow-failure reports go to `PROCHARTS_TELEMETRY_URL`,
  which is on the same domain.

`.github/workflows/domain-registration.yml` runs `scripts/domain-registration-monitor.mjs` on
`procharts-ci` at 04:37Z and 16:37Z and on dispatch. GitHub drops many scheduled runs; with a
30-day lead two attempts a day are enough.
- **Source.** One GET to `https://rdap.verisign.com/com/v1/domain/<domain>` (15 s deadline). It
  reads the `expiration` event and `nameservers[].ldhName`, compared with the expected pair
  case-insensitively as a set. It never reads our own domain, so it works while the domain is
  down.
- **Healthy** needs both: more than 30 days to expiry and the expected nameservers. A renewed date
  with the parking nameservers stays unhealthy.
- **Unreadable** (network error, non-200, no expiration event or date, no nameservers) fails the
  run and changes no issue: the registry is read before any GitHub call.
- **Incident.** One issue by `github-actions[bot]`, found by its marker, assigned to
  `DOMAIN_REGISTRATION_ASSIGNEE` or the repository owner. Stages are announced once each in a
  comment that @-mentions the assignee: 30, 14, 7, 3 and 1 days left, expired, and delegation
  changed. A run announces only a stage more severe than any already announced, so a first run
  that finds the domain expired posts one comment. The stages already announced are read from
  the issue's marker comments, open or closed, since the last "Recovered" comment, whose reset
  marker ends an episode; the monitor keeps no other state. The body is rewritten when a stage is
  announced or the registry's date or nameservers change.
- **Close.** The first healthy check comments "Recovered" and closes the issue; the next year's
  30-day stage reopens it. An issue closed by hand stays closed until a new stage is due (a more
  severe expiry stage, or a delegation change not yet announced), which then reopens it once.
  If the domain is healthy again while the issue is closed by hand, the "Recovered" comment is
  posted on the closed issue so the next episode announces every stage again.
- **Exit code.** A readable registry exits 0 even when unhealthy; the issue is the alert. A red
  run means the registry or GitHub could not be read or written.
- **Settings.** Repository variables `DOMAIN_REGISTRATION_DOMAIN` (a `.com` name; default
  `tradingvoo.com`) and `DOMAIN_REGISTRATION_NAMESERVERS` (default the Cloudflare pair), and a
  `dry_run` dispatch input that prints the decision and writes nothing.
- **Limits.** It runs on VM 104, so a VM 104 outage stops it. It checks one `.com` domain at
  Verisign's RDAP service, not certificates or other domains.

### App gate and cutover

The app image is pulled (failure aborts before any slot changes) and started on the idle slot,
`procharts-app-blue` (`127.0.0.1:3001`) or `procharts-app-green` (`:3002`). Caddy's confirmed
backend port is the source of truth for the live slot; mismatches fail closed, and a slot a foreign
process listens on is refused. Before traffic moves the slot must:

- pass `/api/ready` 3 times in a row (`PROCHARTS_APP_READY_CONSECUTIVE`), since Next answers 200
  while compiling, and report the release SHA on `/api/health`;
- with market-data on, serve confirmed `AAPL` 1d and `MNST` 5m candles (`PROCHARTS_CANDLE_PROBE_*`),
  because a new slot has no warm snapshot;
- with the scanner on, serve a real `/api/scanner?assets=stocks` scan, the only gate that measures
  scan cost: slow over `PROCHARTS_SCANNER_PROBE_BUDGET_SECONDS` (12 s, which must stay below the
  ceiling); errored when refused, malformed or over `PROCHARTS_SCANNER_PROBE_CEILING_SECONDS` (20 s,
  equal to `SCANNER_TIMEOUT_MS`); busy counted apart
  ([scanner-engine.md](scanner-engine.md#admission-and-abandoned-scans)). It retries, because
  rebuilds and the deploy's own restarts brown scans out for minutes; a slot that never serves one
  good scan is refused, which fails the deploy and leaves the old slot serving. It stays out of the
  public probe, which re-runs on every cutover attempt and after the drain.

Caddy then switches with a graceful `caddy reload`, keeping the exact old file. Public checks
through Caddy must see the new SHA, health `ok`, a non-empty root and, with market-data on, the
backtester universe and candles. A failure reloads and re-proves the old file before removing the
candidate, or leaves both backends running if it cannot. After `PROCHARTS_DRAIN_SECONDS` (90), 3
consecutive checks must pass (`PROCHARTS_CUTOVER_HEALTH_*`) or the old config is restored; only then
is `$HOME/.procharts/release` written, the old slot stopped and images pruned to
`PROCHARTS_IMAGE_RETENTION` (5) tags per repository.

### Recovery and rollback

Once Compose starts replacing a shared service, a failure or INT/TERM runs `rollback-vm.sh` for the
captured tag, force-recreating the previous app, lake, scanner and data-quality (a data-quality
worker this deploy introduced is stopped instead; Redis is left running) without migrations; the child cannot recurse, and
the run still exits failed. A hard kill or host failure cannot guarantee recovery, and a first
deployment has no prior tag. `scripts/rollback-vm.sh [sha-<commit>]` releases `PREVIOUS_TAG` from
`$HOME/.procharts/release`, or the given tag, through the same `deploy-vm.sh` path, so every deploy
exercises rollback. A market-data rollback must pass the capability probe; an older app-only
rollback must set `PROCHARTS_MARKET_DATA_DEPLOY=off`, which also withholds post-market-data repairs.
Tests in `scripts/tests/`: `deploy-vm.test.sh` (background:
`docs/qa/stock-deployment-recovery-2026-09-08.md`), `scanner-rollout-order`, `supabase-migrations`,
`supabase-migration-runner`, `setup-vm-caddy`, `caddy-routing`.
`runbook-apply-gate.test.sh` holds the repair scripts in `docs/runbooks/` to their gate: they commit only with
exactly `-v apply=1`. psql's `:{?apply}` tests existence and is true for `apply=0`, so a script compares
the value first (`is_apply_confirmed`) and every commit point tests that. Add a new script to the test.

### Migrations

**Migrations must be backward compatible with the previous release.** They run while the old version
serves, both versions serve through the drain, and nothing down-migrates. Add columns nullable;
never rename or drop in the release that stops using them; ship destructive changes one release
later. Phase order beats numeric order, so a `pre-market-data` migration must stay compatible with
every pending `post-market-data` repair.

They run when a Supabase runtime exists at `PROCHARTING_SUPABASE_RUNTIME_DIR` (default
`/home/ooo/procharts-supabase/runtime`); `PROCHARTS_SUPABASE_MIGRATIONS=required` fails without it,
`false` (rollback's default) skips. Local `infra/supabase/scripts/supabase.sh migrate` applies all
phases at once. The PostgreSQL test fixture checks readiness over TCP: the image's temporary init
server briefly exposes a Unix socket that passes a socket-only check.

**A deploy runs only the migrations it adds.** `supabase.sh migrate` records each applied file's
SHA-256 in `procharting_internal.applied_migrations` after its phase and the PostgREST schema
reload succeed. A phase runs from its first file that is missing from that table or has changed, to
the end of the phase. A new migration that takes the next number runs alone; one numbered below an
applied file, a renamed file or an edited one runs again with every later file of its phase. A
failed phase records nothing, so its retry and the next deploy run every unrecorded file again,
including statements that succeeded before the failure. A forced deploy (`PROCHARTS_FORCE_DEPLOY=1`,
or `PROCHARTS_SUPABASE_MIGRATIONS=force`) runs every file and takes the old files' strong locks
again: 006 rebuilds an index that 007 drops, under SHARE, which blocks lake writes for the whole
build, and post-market-data's 025 sweeps the whole lake under a 10-minute statement timeout that is
not retried, after market-data has been replaced, so a timeout there fails the deploy into recovery.

**Each migration statement waits at most 5 s for a lock** (`PROCHARTS_MIGRATION_LOCK_TIMEOUT`).
A statement waiting for ACCESS EXCLUSIVE queues every later statement on its table, readers
included, so an unbounded wait stalls the lake for as long as the longest open transaction on that
table. `run_supabase_migrations` runs a phase again when it fails with `deadlock detected` or
`canceling statement due to lock timeout`, up to three attempts 10 s apart
(`PROCHARTS_MIGRATION_RETRY_SECONDS`), then fails the deploy; the pre-market-data phase fails before
any shared service changes. A statement timeout and a forced run are not retried. The timeout
bounds waiting, not holding: DDL that holds a strong lock while it works (an index build, a
constraint added without `NOT VALID`) blocks for its whole run, so new files guard DDL by the
catalog and validate constraints separately, as 048, 049 and 053 do. A `CREATE INDEX CONCURRENTLY`
sets its own `lock_timeout`: cancelled by the 5 s default, it leaves an invalid index that
`if not exists` skips on every later run (see 038).

**A database with no `applied_migrations` row runs every file once:** a fresh install, or a local
database migrated by the earlier phase-replay runner, which re-ran every file of a phase whenever
any file changed. Its `procharting_internal.migration_phase_fingerprints` table is no longer read;
production's ledger was imported from it without running any file.

### Runtime configuration

**Public Supabase config comes from `app.env` at request time.** The image holds none, so rotation
needs no rebuild ([accounts-and-auth.md](accounts-and-auth.md#browser-auth-boundary)).

**`PROCHARTS_SUPABASE_PROXY_TARGET` is build-time.** `next build` freezes the Supabase rewrites it
backs. It is a Docker build arg (`http://kong:8000` on external network `supabase_default` in
production), kept in the image so `/api/ready` probes the gateway the rewrites use; the deploy
drops any copy in `app.env`. `/api/ready` sends the public key only to Kong's `/auth/v1/health`,
never to market-data or scanner and never in its response.

**Container env.** `app.env` is `root:ooo` `0640`; persistent defaults need a privileged atomic edit
keeping that mode. The deploy forwards every key `app.env` defines (no allowlist) through a `0600`
`--env-file` plus computed `--env` overrides, so no other runner variable reaches the container.
Loopback market-data and scanner URLs, even admin-set ones, become `market-data:8080` and
`scanner:8090` (other hosts are kept). `REDIS_URL` defaults to the deploy's own Redis,
`redis://redis:6379`, and a loopback value is rewritten to it; with `PROCHARTS_REDIS_DEPLOY=off` a
loopback value means a host Redis and becomes `host.docker.internal`.
`NEXT_PUBLIC_*` in `app.env` serves server-side reads only; the browser bundle inlined it at build.
`restart: unless-stopped` gives boot persistence. `BACKTESTER_TRUSTED_CLIENT_IP_HEADER` (admin
login, backtester admission, scanner export) defaults to `cf-connecting-ip`: cloudflared is Caddy's
only client and the header is edge-sanitised, so Caddy must never set or rewrite it.

**Scanner env.** The scanner gets only the variables `services/scanner/docker-compose.yml` names.
The deploy sources `app.env` with `set -a` before it runs compose. Compose interpolates each
`${NAME:-default}` from that shell, and a shell value wins over the Supabase runtime `--env-file`.
So a scanner setting in `app.env` reaches the scanner, while the rest of `app.env` does not.

- **`SCANNER_FINANCIALS_WORKER_ENABLED`** defaults to `1` in the compose file, although the
  service's own default is off. A deploy with this compose file therefore starts the financials
  worker. It prewarms the 500 largest stocks at one batch of 10 a minute
  ([financials.md](financials.md#worker)); `SCANNER_FINANCIALS_PREWARM_COUNT=0` in `app.env` turns
  prewarming off.
- **`SEC_EDGAR_USER_AGENT`** must be in `app.env` (a contact, for example
  `ProCharting ops@example.com`) before such a deploy. Without it:
  - the worker refreshes TradingView financials only;
  - its heartbeat reads `sec-disabled`;
  - filers' statements fall back to TradingView history.

  Adding it later needs no cleanup: the CIKs of companies refreshed meanwhile were never looked
  up, so after the next deploy the views and the worker's triggers look them up and fetch the SEC
  statements.

  The app reads the same variable for `/api/stocks/events`.
- **`SCANNER_FINANCIALS_PRICES_ENABLED=0`** in `app.env` stops `GET /financials` reading lake
  closes: `sections.prices` answers `unavailable` and the ratio tabs show their price rows empty
  ([financials.md](financials.md)). Empty or unset keeps the read on. It needs no new build, but
  like any scanner value it applies only once the scanner container is recreated, by the next
  deploy (below) or a compose up of the scanner; a `docker restart` keeps the old environment.
- **`SCANNER_READY_MARKER_TALLY_ENABLED=0`** in `app.env` makes `/coverage` run the full
  ready-marker count statements on every call instead of the in-process tally
  ([scanner-engine.md](scanner-engine.md)). `SCANNER_READY_MARKER_TALLY_SHADOW_EVERY` (default 40,
  `0` off) sets how often the tally is compared with those statements. Both apply once the scanner
  container is recreated, as above.
- **`SCANNER_FINANCIALS_QUOTE_ENABLED=0`** in `app.env` stops the financials worker's TradingView
  quote websocket. Stored quote documents are still served, and the source's
  `financials_source_status` row reads `disabled`
  ([financials.md](financials.md#tradingview-quote-websocket)).
- **`SCANNER_FINANCIALS_YAHOO_ENABLED=0`** in `app.env` stops its Yahoo dividend requests, the
  payout fallback ([financials.md](financials.md#yahoo-payout-fallback)).
- Both switches are on unless the value is exactly `0`. The compose `environment:` block passes
  each as `'${NAME:-}'`, so empty or unset keeps the source on. Both apply only when the scanner
  container is recreated, as above. Run by hand, the compose up needs the deploy's environment:
  `app.env` sourced with `set -a`, the Supabase runtime `.env` as `--env-file`, and `SCANNER_IMAGE`
  and `SCANNER_PORT` set (`scanner_compose` in `scripts/deploy-vm.sh`).
- **A changed scanner value in `app.env`** takes effect at the next deploy, even one that keeps the
  same image (an `image_tag` dispatch). The value changes the compose config hash, so the deploy
  recreates the scanner instead of reusing it. Until then the running scanner keeps the old value.

**Redis is one instance for both slots, and it fails closed.**

- **Definition.** `infra/redis/docker-compose.yml` mirrors the Kubernetes Redis (the same image
  digest, no persistence, `noeviction`), but with a 512 MB ceiling instead of 192 MB.
  `scripts/tests/redis-compose.test.sh` holds the two to the same image and eviction policy.
- **Network.** It runs on `supabase_default` with no host port and no password. That is the same
  trust boundary market-data and scanner have.
- **Fail closed.** With `REDIS_URL` set, an unreachable Redis makes every distributed-admission
  user answer 503:
  - stock stream and stock events;
  - financials;
  - backtester runs and ProScript screens;
  - scanner export;
  - MCP;
  - browser and mobile telemetry;
  - Python indicator compiles;
  - health-token management.

  Admin login is refused too. The cache only misses.
- **No readiness probe.** `/api/ready` does not check Redis, which is why the deploy waits on
  Redis itself.
- **At the ceiling** (measured on the pinned image):
  - cache writes are refused;
  - acquire and release still work, because acquire's first write is not deny-oom, and the
    real-Redis test pins this;
  - lease renewals are refused and the leases lapse, which admits rather than blocks;
  - a failed admin login can no longer be recorded.

  Nothing bounds the 7-day candle snapshots, so the risk is an open item.
- **State loss.** A reboot or a recreate starts Redis empty, which resets rate windows, leases and
  lockouts.
- **Stream leases.** They last 60 s and every heartbeat renews them. So the leases of a slot the
  deploy removed with `docker rm -f` lapse within a minute
  ([chart-data-loading.md](chart-data-loading.md)). A failed renewal command never marks Redis
  unavailable for the process. A renewal that has to reconnect and cannot sets the same 5 s
  connect backoff as an admission would.
- **Rolling back past this release.** Older app images hold 15-minute stream leases. Rolling back
  to one brings back up to 15 minutes of 429s after each deploy for an address with four or more
  streams open.

### App image

The root `Dockerfile` emits Next's `output: "standalone"` server; `outputFileTracingRoot` is pinned
to the monorepo root, or tracing drops everything above `app/procharts`.
`app/procharts/scripts/create-release-contract.mjs` writes the proxy target and Git SHA to the
read-only release contract. `dejavu-fonts-ttf` is copied explicitly because
`app/procharts/lib/scannerReport.server.ts` loads it by a path tracing cannot follow. The image runs
as `node`, read-only except `.next/cache`; `.dockerignore` excludes `**/.env*`. `docker-compose.yml`
is the self-hosting stack and the README's only setup path. Of the Supabase settings it passes only
`NEXT_PUBLIC_SUPABASE_*`, and the auth URL comes from `PROCHARTS_PUBLIC_ORIGIN` (default
`http://localhost:3000`), so without account infrastructure the app stays signed-out.

One-time VM setup is `scripts/setup-vm-caddy.sh` (root, idempotent). It hands port 3000 from pm2 to
Caddy via a pm2 process on migration port `127.0.0.1:3003` (never a slot port); only that initial
swap has a bind gap. A rerun keeps the live 3001/3002 backend with a refreshed, proven config. It
checks syntax with `caddy adapt` because `caddy validate` creates the Caddy log file as root.

## VM 102 storage topology

The root disk and the 1.59 TiB `/dev/sdb1` capacity disk (`/home/ooo/procharts-supabase/runtime`:
tables, indexes, Supabase uploads) share one rotating/SSHD device. Only the 50 GiB `scsi2` disk is
NVMe-backed, all of it LVM `vg_fast` (about 18 GiB free): `container_runtime` (24 GiB, UUID
`d31401ab-42d8-428a-b528-db764ef1e8f1`) bind-mounted at `/var/lib/containerd` and
`/var/lib/docker`, and `postgres_wal` (8 GiB, UUID in the runbook) bind-mounted at `pg_wal`, both in
`/etc/fstab`. Systemd `RequiresMountsFor` keeps containerd and Docker off empty root-disk
directories, and a WAL drop-in makes Docker require the WAL mount. Runbook:
[postgres-wal-storage.md](../runbooks/postgres-wal-storage.md). Guest trim on `scsi2` returns blocks
to the shared `local-lvm` thin pool: check its headroom before extending a guest LV.

### Proxmox host NVMe

The host's only NVMe is a Samsung PM961 (`MZVLW256HEHP-000H1`, PCI `144d:a804`, firmware
`CXB73H1Q`, `acl` 7). It holds everything the host needs to boot and every VM's fast storage:
- the host root, `/boot/efi` and the 8 GiB swap;
- the `local-lvm` thin pool (64 KiB chunks, zeroing on, discards passed down), which holds VM 101
  and VM 104 whole, the stopped VMs 100 (52 GiB) and 103 (40 GiB), and VM 102's `scsi2`
  (`pg_wal`, Docker).

On 2026-10-21 the controller stopped completing commands. Evidence:
`~/Documents/ooo/procharts-incident-2026-10-21/`.
- **Sequence.**
  - The first stuck command, one 16 KB write, was issued at about 01:35:24Z and timed out at
    01:35:54Z (`io_timeout` 30 s). Seven 64 KB writes, the thin pool's chunk size, followed
    about 3 s later. The queue was not saturated.
  - The 8 aborts the log shows are the `acl` limit, so later timeouts went unlogged. The drive
    never answered them (`0x371` means the host cancelled them).
  - The drive ignored `CC.EN=0` (`CSTS=0x1`). Its registers still read, so the PCIe link was up
    until the FLR, and the log has no IOMMU faults.
  - When the disable failed, v6.17 fell back to a plain FLR (`pcie_reset_flr`), and the drive
    never came back from it. The kernel's PM961 quirk (disable before FLR) could not have
    helped, because the disable itself had failed.
  - The running VMs (101, 102, 104) exited.
  - The persistent journal on this disk ends at 01:35:00Z. Kernel lines stamped 04:39:39 IDT are
    the time journald received them after its watchdog restart, not the time they happened.
- **Context.** It came about 1 h 36 min into the market-data-daily-tail run. That is a weekday
  cron (`30 21 * * 1-5`); Tuesday's run started late, at 23:59Z. The job is paced (one request
  about every 0.7 s), so it likely leaves idle gaps of 100 ms or more, but no one has measured
  them. The timing favors neither cause below.
- **Recovery.** A cold power cycle (power and charger out) revived it. No warm reboot was tried,
  although SSH kept working for about 8 hours.
- **SMART** is clean: 21% used, 0 media errors. The warning and critical temperature-time
  counters are 0, but they track the composite sensor only, not sensor 2.
- **Earlier boots** (back to 2025-12-16) logged no NVMe timeout, but a hang would take its own
  log with it. Every earlier end that was not a clean shutdown has another explanation:
  - restarts within minutes, on install day and during maintenance;
  - the 2026-10-02 power-key power-off at 01:12, which the journal recorded cleanly and which
    left the host down until 08:38;
  - the repaste that morning.
  This is the only known hang.

What failed is well supported: the controller stalled while the link stayed up. What triggered
it is not known. Three independent reviews (2026-10-21) rate two triggers as about equally
likely: an APST power-state transition, and a lockup independent of power states. They rate a
link fault (ASPM L1.2), heat and wear as unlikely. The upstream APST quirks for this controller
describe a different signature: the drive dropping off the bus (`CSTS=0xffffffff`).

- **APST is off**, applied 2026-10-21, as a test of the first trigger, not a proven fix.
  - Live: per device (`/sys/class/nvme/nvme0/power/pm_qos_latency_tolerance_us` = 0) and as the
    module default (`/sys/module/nvme_core/parameters/default_ps_max_latency_us` = 0), so a
    re-probe keeps it off too.
  - Next boot: `nvme_core.default_ps_max_latency_us=0` in `/etc/default/grub`, with
    `update-grub` (backup `/root/grub.default.before-apst-2026-10-21`). `/boot/grub/grub.cfg`
    carries it in both entries. The host has not rebooted since.
  - Check: `nvme get-feature /dev/nvme0 -f 0x0c -H` shows `APSTE: Disabled`. After a reboot, also
    check `/proc/cmdline` and the module parameter.
  - What the default table did: v6.17's APST table sent this drive from every active state to
    PS4 (5 mW, 6 ms exit) after 100 ms idle. PS4's 8.2 ms round trip fits the 15 ms primary
    tolerance, so PS3 was never used.
  - Proving it takes time. This boot had 12 clean weekday runs before the hang, and about 21 ran
    since `pg_wal` moved to the NVMe (2026-09-21). With one event as the rate, a clean record
    means something only after about 60 runs, roughly 12 weeks.
  - Cost: the idle drive no longer drops to milliwatts, so the cost is heat. At a steady daytime
    load (18:11 IDT) the composite read 43 °C and sensor 2 61 °C. The 68 °C warning and 71 °C
    critical thresholds apply to the composite. An earlier reading taken 30 minutes after the
    change overlapped VM 102's restart, so it is not a clean before/after.
  - Fallback: if the composite nears 68 °C during a weekday run, set
    `default_ps_max_latency_us=5500`. That keeps PS3 (40 mW) and bars only PS4; upstream found
    barring PS4 alone too weak for this controller. "Always on AC" is assumed: the kernel logs
    the adapter state only at boot.
- **Firmware.** `CXB73H1Q` is HP SoftPaq SP87543 (2018, listed for ZBook G4 models). No newer
  HP-channel build was found. Other OEMs' CXB7 builds reportedly exist, but HP's firmware refuses
  a cross-flash, and this is the only boot disk. Do not flash it.
- **ASPM is untouched**, so that a recurrence can tell the causes apart. Do not use a global
  switch:
  - `pcie_aspm=off` disables nothing. It leaves the firmware's settings, including L1.2 on this
    link, and hides the per-link controls.
  - `pcie_aspm.policy=performance` turns ASPM off on every link, the passed-through GPU
    included.
- **If it hangs again:**
  1. Do not cut power first; the host stays up over SSH. Save the evidence off the host:
     - `journalctl -k -o short-monotonic`. It reads the runtime journal, which still worked
       last time, while uncached binaries such as `dmesg` failed with I/O errors.
     - `lspci -vvv -s 3b:00.0 -s 00:1d.0` and `setpci -s 3b:00.0 VENDOR_ID.l`.
     - The two APST values above.
  2. Read the signature:
     - `CSTS=0x1` again, with APST off: APST is not required for the hang. Replace the drive at
       once.
     - `CSTS=0xffffffff`, or the kernel's power-saving hint: the link dropped. Set
       `link/l1_aspm=0` on `0000:3b:00.0` (a udev rule), which also stops L1.1 and CLKREQ#
       gating, and suspect the slot or board.
  3. Try one warm reboot before a cold power cycle, and record whether the drive comes back.
- **Replacement.** Plan one within weeks; it is not an emergency, and wear is not the reason.
  The reasons:
  - The trigger is unknown, and APST off needs months to prove itself.
  - There is no firmware path.
  - Each recurrence needs someone at the laptop.
  - This disk holds everything listed above.
  There are no VM backups (the owner declined them on 2026-10-21; procharts' market data can be
  re-fetched), so the replacement has to move all of it itself, ESP and stopped VMs included:
  for example, clone the disk through a USB NVMe enclosure, or move the PVs.
  - Choose a current drive whose PCI ID has no quirk entry in `drivers/nvme/host/pci.c`.
  - Keep the APST-off parameter at first.
  - A different controller in the same slot also tests the platform: if it hangs too, suspect
    the board.
- **Proposed host changes** (not applied; each needs the owner's yes):
  - forward kernel messages to `/mnt/hdd-backup` (the SSHD), so the next hang keeps its log;
  - a 5-minute log of this link's `lspci` error and status registers (firmware keeps AER);
  - a udev rule that logs AC adapter changes;
  - smartd temperature logging for `nvme0`.
- **Root fs check.** After the hang the root fs only replayed its journal: the superblock write
  that would have flagged the error failed. `e2scrub /dev/pve/root` ran a full `e2fsck -f` on an
  LVM snapshot with no downtime and found no errors, so "Last checked" now reads 2026-10-21.
  - The weekly `e2scrub_all.timer` does nothing until `/etc/e2scrub.conf` sets
    `periodic_e2scrub=1` (Debian's default is 0).
  - The snapshot needs 256 MiB free in VG `pve`, which has 460 MiB.

## VM 102 daily reboot

Root's crontab on VM 102 runs `/usr/sbin/reboot` every day at 08:00 Asia/Jerusalem: 05:00 UTC
in summer (IDT) and 06:00 UTC in winter (IST, from 2026-10-25). The entry is not in `/etc/crontab`,
`/etc/cron.d` or this repo. `last -x reboot` shows an 08:00 boot every day since 2026-06-06, the
first full day in wtmp. `journalctl -t CRON | grep /usr/sbin/reboot` confirms it without sudo, and
`sudo crontab -l -u root` shows the entry. Every reboot is a full cold start. On 2026-10-19 the
user decided to keep the cron as it is, so the cold start below recurs every morning.

Measured on 2026-10-06 (UTC):

| Time           | Event                                                                                                                                                             |
| -------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 05:00:01       | Every container receives its stop signal                                                                                                                          |
| 05:00:11       | Docker SIGKILLs `supabase-db` after its 10 s stop timeout                                                                                                         |
| 05:01:31       | Caddy is back                                                                                                                                                     |
| 05:01:40       | The app is back                                                                                                                                                   |
| 05:02:28       | Postgres finishes crash recovery and accepts connections                                                                                                          |
| 05:02:41       | The scanner and data-quality hold their database connections, after 9 restarts each. Leadership and startup failures are fatal while Postgres refuses connections |
| 05:03 to 05:40 | The `/dev/sdb1` data disk runs at about 90% utilization with 62-67% iowait (`sar`); see below                                                                     |
| 05:38:22       | The scanner's last pool timeout                                                                                                                                   |
| 05:39:28       | The first scan after that, slow (12 s); the next ones succeed                                                                                                     |

During the 05:03 to 05:40 window:

- Breadth tail passes in market-data hit their 60 s `statement_timeout` until 05:23.
- Data-quality queries hit theirs until 05:43.
- From about 05:06 to 05:38 both connections of the scanner's API pool stayed checked out:
  `min(2, DB_POOL_MAX - 2)`, with no `statement_timeout`.
  - Every `/health` probe failed with `timeout exceeded when trying to connect`, and so did
    every `/coverage` probe and every scan.
  - The only scans in the window were monitoring probes. The app logged three `/api/scanner`
    failures: 05:01:46 (503) and 05:05:41 and 05:06:56 (500).
  - An external probe at 05:06:52 saw `/api/ready` 503, with the scanner unreachable.
  - The scanner log shows the shape. Every 75 s the observability probe sent `/api/ready`
    (`/health`), a stock scan (abandoned after about 9.7 s) and `/coverage` (8 s client timeout).
    Docker's healthcheck added a `/health` every 8 s. Both connections were busy from 05:03:02.
    Failures paused from 05:05:13 to 05:05:41 and from 05:05:53 to 05:06:15, so a connection was
    free then. From 05:06:05 to about 05:38:15 none came back: any release would have let a waiting
    `/health` through, and the 8 s failure cadence has no gap. That is 317 pool timeouts in all.
  - Which statements held them is not retained: `log_connections` is off and the Postgres log has
    no durations. The candidates are the scan's shared watermark read and cold base-row read, which
    run on after an abandoned scan, and the `/coverage` reads, which did too.
  - The same shape reproduces locally against PostgreSQL 15. A lock on `scanner_metrics` stands
    in for the disk. One abandoned probe scan and one abandoned `/coverage` hold both connections,
    and every `/health` fails with the same error.
  - Fixed since: `/health` has its own connection, and each `/coverage` read is bounded to 8 s and
    stops after its client leaves ([scanner-engine.md](scanner-engine.md)). The scan's shared reads
    stay unbounded by design.

`pg_stat_statements` (Supabase installs it in `extensions`) can name the holders until its counters
are next cleared. A crash restart starts them empty, and `stats_reset` shows when they began; it
reads 05:02 on 2026-10-06 unless a later crash restart cleared them. Statements cancelled by a
timeout are not recorded, and the scanner's were not cancelled. Read-only:

```sql
set default_transaction_read_only = on;
select pg_postmaster_start_time(), stats_reset from extensions.pg_stat_statements_info;
select round(max_exec_time / 1000) as max_s, calls,
       left(regexp_replace(query, $$\s+$$, $$ $$, $$g$$), 100) as query
  from extensions.pg_stat_statements
 where max_exec_time > 600000 order by max_exec_time desc;
```

After a reboot, sample every 15 s from 05:03 to 05:40 UTC (06:03 to 06:40 in winter). Rows that
stay for 30 minutes are the holders; after the fix, a `/coverage` read never lasts past 8 s:

```sql
set default_transaction_read_only = on;
select now()::time(0), pid, client_addr, wait_event_type, wait_event,
       (now() - query_start)::interval(0) as running,
       left(regexp_replace(query, $$\s+$$, $$ $$, $$g$$), 90) as query
  from pg_stat_activity
 where datname = 'postgres' and backend_type = 'client backend' and state <> 'idle'
   and now() - query_start > interval '10 seconds' and pid <> pg_backend_pid()
 order by query_start;
```

What this means in practice:

- The reboot takes the whole site down for about 1.5 minutes every morning. The 40-minute scanner
  outage was measured once, on 2026-10-06. `sar` shows the same `sdb` saturation after the
  2026-10-01, 10-03 and 10-05 reboots, and older scanner logs are not retained.
- `deploy-vm.yml` has no docs-only filter, so any merge to `main` deploys. Do not merge or deploy
  between 08:00 and about 09:30 local.
- The scanner's financials worker keeps a quiet window from 07:55 to 08:50 local
  (`services/scanner/src/quiet-window.ts`, computed in Asia/Jerusalem so it follows daylight saving
  time).
  - It makes no SEC or TradingView call in that window, so no pass is killed mid-write at 08:00 or
    competes with the disk recovery.
  - Its heartbeat keeps beating once a minute, so neither `/financials` nor the data-quality audit
    reads the window as a dead worker ([financials.md](financials.md#quiet-window)).
- The Postgres SIGKILL is the 10 s Compose stop timeout described in
  [postgres-wal-storage.md](../runbooks/postgres-wal-storage.md). Clean shutdowns (2026-10-04 and
  2026-10-05) skip crash recovery. On 2026-10-01 recovery took about 8 minutes.
- Since `shared_buffers` went to 4 GB (2026-12-09), every reboot hits that timeout: 2026-12-10, 11
  and 12 each ran crash recovery (about 1, 3 and 5 minutes). A crash restart also empties the
  cumulative statistics and `pg_stat_statements`, so autovacuum and autoanalyze count from zero
  each morning. [postgres-stop-grace-period.md](../runbooks/postgres-stop-grace-period.md) gives
  `db` a 75 s stop grace period.

Measured on 2026-12-16 (UTC), with the scanner monitor running every five minutes:

| Time           | Event                                                                                                   |
| -------------- | ------------------------------------------------------------------------------------------------------- |
| 06:00:02       | The scanner stops                                                                                       |
| 06:01:54       | Postgres starts and runs crash recovery: VM 102 still has no stop grace period                          |
| about 06:05    | Postgres accepts connections, and the scanner takes leadership                                          |
| 06:06:54       | The first scan starts the cold full metrics read                                                        |
| 06:07 to 06:24 | Every scan is abandoned at its client's deadline: about 10 s for the observability probe, 20 s for the monitor |
| 06:28          | The monitor's run passes, with scans answering in 2.4 s                                                 |

- `pg_stat_statements` named the slow read: the full `scanner_metrics` read, 875 s for 29,816 block
  reads, one TOAST block at a time. The fundamentals read after it took 68 s. Its heap held 394 MB
  for 13,335 rows, re-bloated since the 2026-10-05 reclaim
  ([scanner-fundamentals-bloat-reclaim.md](../runbooks/scanner-fundamentals-bloat-reclaim.md)).
- From 08:10 to 08:40 local, `sar` showed `sdb` 94-96% busy, about 115 reads per second, 42 ms
  await and a queue of about 5. An hour later, `dd` read 55 MB/s sequentially from it.
- Since migration 064 the scanner reads the table, its TOAST table and the TOAST index into
  shared buffers, in file order, before that read
  ([scanner-engine.md](scanner-engine.md#base-row-cache-scants)).
- `scanner-availability.yml` catches every reboot since VM 104 started dispatching it every five
  minutes (2026-12-12). Each morning from 2026-12-13 to 2026-12-16 gave 4-5 failed runs, each one a
  "Run failed" email, plus the reopening and closing of issue #636.
- The 06:03 run failed while Postgres crash-recovered. The stop grace period went in at
  2026-12-16 09:21 UTC, with a clean stop that kept the statistics
  ([postgres-stop-grace-period.md](../runbooks/postgres-stop-grace-period.md)).

Measured on 2026-12-19 (UTC), the third reboot with the warm-up and the 75 s stop grace period:

| Time           | Event                                                                                              |
| -------------- | -------------------------------------------------------------------------------------------------- |
| 06:00:01       | Every container receives its stop signal                                                           |
| 06:01:16       | Docker SIGKILLs `supabase-db`: "failed to exit within 1m15s of signal 2"                           |
| 06:03:15       | Postgres starts crash recovery ("Hot standby mode is disabled"); the 06:03 run gets three 503s     |
| 06:06:22       | Postgres accepts connections, and the scanner takes leadership                                     |
| 06:07:03       | The first scan starts: identity read 52 s, then the `scanner_metrics` warm-up (708 MB in 70 s)     |
| 06:09:22       | The warm-up ends; the fundamentals read follows (177 s, 46,187 blocks of a 394 MB heap)            |
| about 06:12:20 | The first session-bar overlay read starts (424 s: two `market_candles` probes per bar)              |
| 06:19:43       | The last abandoned scan                                                                            |
| 06:23:27       | The monitor's run passes (2.8 s and 1.8 s) and closes #636                                         |

- `pg_stat_statements` (empty from the 06:03:17 crash restart) gave each of those reads as one
  cold call: calls times mean equals the maximum.
- The 75 s grace period was not always enough. Docker killed `supabase-db` at 75 s on 12-17 and
  12-19. On 12-18 the whole Docker stop took 33 s and Postgres stopped cleanly. The shutdown
  checkpoint's length is not logged: `log_min_messages` is `fatal`, so `log_checkpoints` prints
  nothing.
- A clean stop alone did not shorten the outage: on 12-18 #636 still reopened at 06:04 and closed
  at 06:18, as on 12-17 (06:03 to 06:18).
- Since the fix the first scan waits for one warm-up of all three base-row tables before its
  identity read (about 1.2 GB), and an interactive scan waits at most 3 s for the first
  session-bar read, then answers from the stored rows with a warning
  ([scanner-engine.md](scanner-engine.md#base-row-cache-scants)).

Measured on 2026-12-21 (UTC), the first reboot with that fix:

| Time              | Event                                                                                       |
| ----------------- | ------------------------------------------------------------------------------------------- |
| 06:00:02          | The scanner stops; Postgres ends its sessions at 06:00:04                                   |
| 06:03:04          | Postgres starts and accepts connections about 4 s later; the scanner takes leadership at 06:03:08 |
| 06:03:12-06:04:33 | The 06:03 run's three probes time out at 20 s each; #636 reopens                            |
| 06:04:56          | `[scanner] base-row prewarm: 152720 blocks in 108319 ms`                                    |
| 06:05:47          | The last abandoned scan (9.6 s, another client)                                             |
| 06:08:33          | The 06:08 run passes (6.0 s and 5.0 s) and closes #636                                      |

- Scans answered about two minutes after Postgres accepted connections, as the fix expected.
  #636 closed at 06:08:33, against 06:18-06:23 from 2026-12-17 to 2026-12-20.
- Whether Docker killed `supabase-db` at 75 s that morning is not checked (`journalctl -b -1 -u
  docker` on VM 102). No morning with crash recovery has been measured since the fix. On
  2026-12-19 recovery put Postgres about 3 min later than on 2026-12-21.
- The 06:03 run still fails while the VM reboots. Since 2026-12-22 the monitor counts a failure
  from 08:00 to 08:12 local as this reboot and opens no issue
  ([Scanner availability monitoring](#scanner-availability-monitoring)).

## Production Kubernetes boundary

`infra/kubernetes` is a provider-neutral delivery path for a managed or multi-node cluster; it
supplements the VM path and never mutates the VM. The VM host (three CPUs, no cluster) is not a
target: it would add a single-node failure domain, duplicate image storage and a risky move off
loopback-only Supabase networking. Cutover and cluster prerequisites: `infra/kubernetes/README.md`.
Tests: `scripts/tests/kubernetes-manifests.test.sh`, `scripts/validate-kubernetes.py`.

- The app is the only public workload. Market-data and scanner each split into an API Deployment
  (the HPA owns `spec.replicas`) and an un-routed `Recreate` worker at exactly one replica, so
  rollouts never overlap refresh loops; database leases and idempotent writes are the correctness
  boundary. Scanner worker readiness stays degraded until it holds leadership, so a leftover VM
  leader cannot pass rollout. `data-quality` is a Service-less singleton `Recreate` worker;
  market-data pods run the Python compiler as a Unix-socket sidecar. PDBs allow one unavailable API
  replica and spreading is only preferred, so a two-node cluster stays schedulable during a surge.
- Redis is one non-persistent replica with deliberate `noeviction`: cache writes may fail at the
  ceiling, but lockout, rate and admission keys are never evicted early. The admin lockout limiter
  fails closed, backtester and scanner-export admission uses shared Redis leases (never
  replica-local), and scanner export aborts at nine minutes, inside its ten-minute lease. Use
  managed HA Redis, not a PVC, to survive a Redis restart.
- Scanner worker flags: the API ConfigMap sets every one to `0`, the classification and financials
  flags included; the worker ConfigMap sets them to `1`.
  - The worker ConfigMap (`procharting-scanner-worker-config`) also sets
    `SCANNER_FINANCIALS_QUOTE_ENABLED=1` and `SCANNER_FINANCIALS_YAHOO_ENABLED=1`. The API
    ConfigMap carries neither: API pods never open a socket or ask Yahoo, and they read each
    source's state from `financials_source_status`.
  - The scanner reads both at start. `configMapGenerator` names the ConfigMap by its content hash,
    so applying a changed value rolls the worker pod.
  - Nothing in the manifests supplies `SEC_EDGAR_USER_AGENT`, so the cluster's financials worker
    would refresh TradingView history only. Its heartbeat would read `sec-disabled`, and SEC
    filers' statements would come from TradingView.
  - A cutover needs a contact User-Agent in the worker's environment first.
- APIs may use the transaction pooler; the scanner worker's database URL must be direct or
  session-mode, since its advisory lock, heartbeat and unlock share one backend session.
  data-quality also holds a session advisory lock but reads the shared `procharting-database`
  Secret, which the README points at the transaction pooler: make that Secret session-mode or give
  data-quality its own. `DB_POOL_MAX` (`infra/kubernetes/base/kustomization.yaml`) totals 86 with
  one surge pod per API (the README says 80); leave headroom for Supabase internals and migrations.
- App `/api/health` is the Kubernetes probe and `/api/ready` stays the release gate, so a shared
  outage degrades features without emptying the Service. Market-data and scanner liveness is
  dependency-free `/live`, so database, provider or leadership outages do not restart them. App
  termination reserves 120 s with a 90 s `preStop`, matching the VM drain; the ingress disables
  buffering with one-hour timeouts for SSE and limits `/admin/login` to 10 requests/minute.
- `infra/kubernetes/bootstrap/` creates the namespace and release layers hold none, so a release
  ApplySet never owns or prunes it. Default-deny NetworkPolicies (the CNI must enforce them) reach
  databases only on public PostgreSQL/pooler ports (a private-VPC or in-cluster database needs a
  separately reviewed policy); an in-namespace Supabase Kong is unsupported. Client identity is
  `X-Real-IP`: the ingress must overwrite forwarding data and trust only exact LB/CDN CIDRs. The VM
  uses `CF-Connecting-IP`; the app never reads both.
- Supabase/PostgreSQL, the only durable store, is not installed here, and the deploy runs no
  migrations: they are a separately approved, backed-up expand/contract step. Health routes read
  the image's release contract, not env, and the container refuses to start when the ConfigMap's
  `PROCHARTS_EXPECTED_SUPABASE_PROXY_TARGET` disagrees, so a Secret cannot forge the SHA or gateway.
  Workloads can still reference namespace Secrets, so protected release source and environment
  approval stay in the trust boundary. App pods set `PROCHARTS_ADMIN_CREDENTIALS_READ_ONLY=1`
  (admin credentials rotate via Secrets); explicit `NODE_ENV=production` keeps admin cookies secure.
- `publish-kubernetes-images.yml` builds attested multi-arch images from protected-main commits into
  dedicated `procharting-kubernetes-*` repositories: VM images are single-arch with a different
  baked proxy target, and an existing `sha-` tag must match the verified digest, never be
  overwritten. `scripts/deploy-kubernetes.sh` (`deploy-kubernetes.yml`) rolls back by reapplying the
  previous revision with its recorded tag and digests.

## Open items

In `todo.md` ("Deploy, infrastructure and CI runners"; "Tests, lint and CI coverage"; "Market data:
lake and data-quality reliability"): enforcing `pnpm lint`; protecting `main`; a docs-only path
filter for `deploy-vm.yml`; deploys waiting up to 6 h behind the daily-tail job; splitting lake
liveness from readiness; per-release scan latency and `indices`/`crypto` scanner gates; the VM 104
image keeper and memory decision; a Proxmox thin-pool alert; the Kubernetes scanner HPA (each
replica reloads all base rows; fix it before any cutover); a `supabase-db` stop grace period
(the daily reboot stays, decided 2026-10-19); a scanner-availability probe on a timer GitHub
does not drop; the one `noeviction` ceiling Redis's cache and admission share.
