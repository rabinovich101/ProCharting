# GitHub Actions runner cleanup, restart policy, placement and scanner dispatch

No workflow uses the `procharts-ci` runner any more. Steps 1 to 5 and 7 below apply only while it is
still registered (`infra/github-runner/README.md`, "Unregister the CI runner").

## Entry points

- Repository **Actions** -> a trusted CI run -> a completed job -> **Complete runner**.
- **Settings** -> **Actions** -> **Runners** -> `procharts-ci`.
- SSH administration of Proxmox VM 104, documented in `infra/github-runner/README.md`.

## Verification

1. Run `rtk proxy bash scripts/tests/github-runner-cleanup.test.sh`. It checks
   production/context refusal, idle listener/worker exclusion, lock contention,
   cleanup scope, Docker failure propagation, and shell syntax without touching Docker.
   It also checks `30-restart.conf` (`OOMPolicy=continue`, `Restart=on-failure`,
   `RestartSec=30s`, a `TimeoutStartSec` longer than the startup cleanup's 190s limit,
   no `ExecStartPre`) and that the installer backs it up and installs it. Where
   `systemd-analyze` exists, as on the CI runner, it parses both drop-ins over a
   fixture unit and fails on any warning. On macOS that part prints `SKIP`.
2. On VM 104, validate systemd units and confirm `gha` owns the cleanup lock while
   installed scripts remain root-owned. Do not prune a live job for testing.
   `systemctl show <unit> -p OOMPolicy -p Restart -p RestartUSec -p TimeoutStartUSec`
   must print `continue`, `on-failure`, `30s`, and `3min 20s`. Prove a restart only
   while idle, with `systemctl kill -s SIGKILL <unit>` (never `--kill-whom=main`).
   Expect `auto-restart`, cleanup lines in the unit journal 30 seconds later,
   `NRestarts=1`, one to four minutes of "A session for this runner already exists"
   retries, then `Listening for Jobs` and the runner `online` again (2 min 12 s in
   total on 2026-09-27).
3. Inspect an actual completed GitHub job. **Complete runner** must succeed and
   log the cleanup invocation and remaining root-disk space. Include a job that
   builds containers; a metadata-only job does not prove reclaimed build space.
4. Confirm a subsequent job starts, the runner stays online, and disk use remains
   bounded. Verify the separate production runner remains online.
5. For the two Playwright steps in `ci.yml` (`admin-security` stale-chip spec,
   `mobile` end-to-end specs), read `/proc/<pid>/oom_score_adj` on VM 104 while the
   step runs: every container process (`next-server` or `expo start`, the Playwright
   runner, `headless_shell`) must be 1000, and the step's `bash` and `docker` 500.
   Never induce an OOM on VM 104 or VM 102. To prove victim selection, run the step
   in a memory-limited `docker:29.1-dind` lab as a non-root `docker`-group user at
   500; see "Which process an OOM kills" in `infra/github-runner/README.md`. After a
   real OOM, the `Killed process` line must end in `oom_score_adj:1000`.
6. In a completed `admin-security` job, open the "Run the stale-chip end-to-end spec"
   step. The `[WebServer]` lines must show `next build` finishing and then `next start`
   warning about `output: standalone`, followed by `8 passed`. After the test summary,
   `infra/github-runner/memory-report.sh` must print its collapsed timeline and the
   summary lines: the lowest `MemAvailable`, dockerd's largest RSS, the container's
   largest anonymous memory with its processes, and `OOM kills on the runner during this
   step: 0`. A nonzero OOM count with a "Process from config.webServer was not able to
   start" failure is a build-phase OOM, not a code failure. To reproduce locally, run the
   spec with `E2E_NEXT_SERVER=production` in `app/procharts`; the build takes about a
   minute. The `app-image` job's build step prints the same report for the builder's
   BuildKit container after the image build. Its process lists must name `node` (the
   `next build` processes), and the build log must show `✓ webpackBuildWorker` under
   `▲ Next.js`. A bare `exit code 255` with a nonzero OOM count is a guest OOM that killed
   the `docker-buildx` client, not a build error.
7. After `cleanup.sh` with the Playwright keeper is installed on VM 104, the second CI run
   on VM 104 after that must not pull the image (hosted runners always pull it): the stale-chip and mobile steps start with no
   `Unable to find image 'mcr.microsoft.com/playwright…'` line, and the stale-chip step's
   `memory-report.sh` timeline shows no container-less first minute. Its "Largest dockerd
   RSS" line reports the Go heap in use and freed-but-held; compare it with a pulling run
   (run 36388211852: 988 MiB). On the runner, `docker ps --all --filter label=procharts-ci.keep`
   lists one `Created` container `procharts-ci-keep-playwright`, and `docker image ls
   mcr.microsoft.com/playwright` lists one image. `bash scripts/tests/github-runner-cleanup.test.sh`
   covers the keeper's selection (newest by creation date), its replacement, the filtered
   prune, and the run without any Playwright image.
8. Try the Actions UI with an isolated Playwright browser and inspect Console and
   Network/DevTools. The repository is public, so a signed-out browser shows runs and
   jobs; job logs need a sign-in, so read them with authenticated `gh`.
   Never insert a GitHub token into page content or browser URLs.

No chart, scanner, watchlist, or documentation application route changes here.
Browser navigation alone is not evidence that server cleanup executed. Record
the real job URL, hook result, and disk measurements in the pull request; remove owned
browser artifacts and installation staging files afterward.

## Runner placement

Entry points: **Settings** -> **Actions** -> **Runners**, and the runner name in any job's log.

1. Run `node --test scripts/tests/workflow-runners.test.mjs`. Every job must be on `ubuntu-latest`
   except `deploy` (`deploy-vm.yml`), `session-guard` and `daily-tail`
   (`market-data-daily-tail.yml`), and neither of those two files may start from a pull request.
   A new self-hosted job, or a `runs-on` the test cannot read, fails it.
2. On a real CI run, every job reports a `GitHub Actions <n>` runner:
   `gh api repos/rabinovich101/ProCharting/actions/runs/<id>/jobs --jq '.jobs[] | [.name,.runner_name] | @tsv'`.
   Deploy VM's `Build and push images` job must too; its `Deploy ProCharts App` job reports
   `procharts-vm`.
3. Never test the fork path with a real fork pull request while a self-hosted runner is registered.
   `gh api repos/rabinovich101/ProCharting/actions/runners --jq '.runners[].name'` lists what a fork
   could name.
4. A new job that calls the site from a hosted runner: check that Cloudflare does not challenge it
   (no `cf-mitigated` response header). On 2026-12-30 five hosted runners got 20 healthy scans, and
   the registry (`rdap.verisign.com`) answered 200 to each.

## Release agent

Entry points: `infra/release-agent/` (`release-agent.mjs`, `procharts-release.{service,timer}`,
`install-release-agent.sh`), `services/market-data/scripts/refresh-daily-tail.sh`, the branch
`production-pin`, and `procharts-release status` on VM 102.

1. Run `node --test scripts/tests/release-agent.test.mjs`. With a real git repository and state files,
   and stand-ins for Docker, the time limit and the network, it covers: the newest commit with a
   complete build wins and nothing older takes its place, after a failure either; a build needs its
   release record and unchanged digests; the serving app or its
   container, never the state file, says what is live; a folder the agent did not create is never
   touched; the refresh does not start beside a container it cannot remove; two
   runs from the command line cannot overlap; a rollback through `production-pin` survives a push and
   ends with the branch; a pin that is outside `main`'s first-parent history, has no complete
   build or cannot be read releases nothing; a failed release, one that
   cannot start and one interrupted twice each end as a failure with one alert, until `retry` or a
   newer commit; a registry that stays unreadable for 15 minutes is mailed once;
   a hanging git or registry call is ended; a release waits for the services after a reboot; a rollback
   ends a running refresh; a release replaced by hand is left alone; the refresh's tick, retry, New York bound
   and independence from GitHub; `status` changing nothing; the refresh script's venues, `TO` and
   audit; and that every imported file is installed and every pushed image is waited for.
2. Run the same file on Ubuntu 24.04 with its own Node 18, which is what VM 102 has, and
   `systemd-analyze verify` on both units.
3. After a merge to `main`, open the Deploy VM run's `Record the completed build` step: it may have
   failed although the job is green.
4. On VM 102, `procharts-release status` and `check` are read-only. Before the switch every line of
   `check` must say `ok` (README, step 6). Never start the service there before the switch: GitHub Actions still
   deploys, and nothing keeps the two apart.

## Deploy VM main-only dispatch

Entry point: **Actions -> Deploy VM -> Run workflow** (branch picker and `image_tag`).

1. Parse `.github/workflows/deploy-vm.yml` and compare it with main's copy. Step 0 of both `build`
   and `deploy` must be `Require main`, before Checkout, with `WORKFLOW_REF: ${{ github.ref }}`
   in `env:` and no `${{` in its `run:`. The job `if:`, `needs:`, triggers and remaining steps
   must be unchanged. Run each extracted `run:` with `bash -e`: `refs/heads/main` exits 0; another
   branch, `refs/heads/main-x`, a tag and an empty ref exit 1.
2. Live, only from a branch that carries the guard. First confirm the `procharts-vm-deploy` group
   is idle: `gh run list --workflow <file> --status queued` and `--status in_progress` for
   `deploy-vm.yml` and `market-data-daily-tail.yml` must be empty. A new pending run cancels an
   older pending one, so a test can cancel a real deploy.
3. Rollback path first, with a tag that cannot validate:
   `gh workflow run deploy-vm.yml --ref <branch> -f image_tag=not-a-tag`. `build` must be
   `skipped` and `deploy` must fail at `Require main`, with Checkout and every later step
   skipped. If the guard were wrong, `Resolve release tag` would still reject the tag before
   `deploy-vm.sh`.
4. Then the build path, `gh workflow run deploy-vm.yml --ref <branch>`. `build` must fail at `Require main` and `deploy` must be `skipped`. Cancel the run if
   `Require main` has not failed once the job starts: a build past it pushes `:latest`.
5. Read conclusions with `gh run view <id> --json jobs --jq '.jobs[] | [.name, .conclusion,
   (.steps[] | "\(.name)=\(.conclusion)")] | @tsv'`. Never dispatch from `main` to test: that is
   a production release. The next push to main must show `Require main` succeeding in both jobs.

Done for #662 on 2026-10-19: push run 39254054860 (guard succeeded in both jobs, release
succeeded), rollback-path run 39256116051 and build-path run 39265517616 (both failed at
`Require main` with every later step skipped).

## Daily tail main-only dispatch

Entry point: **Actions -> Maintain Daily Market Data -> Run workflow** (branch picker, `force`
checkbox).

1. Parse `.github/workflows/market-data-daily-tail.yml` (`ruby -ryaml`; Psych reads `on:` as
   `true`) and compare it with main's copy. Step 0 of both `session-guard` and `daily-tail` must
   be `Require main`, before Checkout, with `WORKFLOW_REF: ${{ github.ref }}` in `env:` and no
   `${{` in its `run:`; in `daily-tail` it has `id: require-main`. `Audit bellwether freshness` must have
   `if: always() && steps.require-main.outcome == 'success'`. Triggers, concurrency and the other
   steps must be unchanged. Run the extracted `run:` with `bash --noprofile --norc -eo pipefail`:
   `refs/heads/main` exits 0; another branch, `refs/heads/main-x`, a tag and an empty ref exit 1.
2. Live, only from a branch that carries the guard, and only while the `procharts-vm-deploy`
   group is idle (the same `gh run list` checks as Deploy VM step 2). A scheduled run can start
   hours after its 21:30 UTC cron and runs for hours, so the idle check decides, not the clock.
3. `gh workflow run market-data-daily-tail.yml --ref <branch>`. `session-guard` must fail at
   `Require main` with its Checkout and `Decide whether to refresh` `skipped`, and `daily-tail`
   must be `skipped` whole. Read conclusions with the `gh run view` command in Deploy VM step 5.
4. Never dispatch from `main` to test: that runs the real 1D refresh, which takes hours and holds
   the deploy group. The first run after a change to the guard whose `Check the session` job
   logs `Refreshing.` must show `Require main` `success` and `Audit bellwether freshness` run:
   `success` or `failure`, never `skipped`. A skipped audit in a refreshing run means its `if:`
   never passes, and the audit is silently off. A run the session guard skipped has the whole
   `daily-tail` job `skipped`, audit included, and that is expected.

## Daily tail dispatch and session guard

Entry points: `infra/github-runner/procharts-ci-daily-tail-dispatch.{service,timer}`,
`scanner-dispatch.sh market-data-daily-tail.yml`, the `session-guard` job of
`.github/workflows/market-data-daily-tail.yml` (`scripts/market-data-daily-tail-guard.mjs`), and
**Actions -> Maintain Daily Market Data** runs with event `workflow_dispatch`.

1. Run `node --test scripts/tests/market-data-daily-tail-guard.test.mjs`. It covers the latest
   weekday 21:30 UTC tick, the 09:30-16:15 New York window and the settled bound (1 ms before
   09:30 New York) in EST, EDT and the days after each change, a settled-only run while the
   session is open and `force` refreshing up to now, a full refresh satisfying every later run
   and a settled-only one only later settled-only runs, a failed or guard-skipped refresh never
   counting, the missing-dispatch warning on a `schedule` run, unreadable run or jobs lists
   refreshing, the run-list and jobs requests, and the workflow text: `Require main` first in
   both jobs with nothing from the repository before it, `daily-tail` needing `session-guard`
   and running unless the guard answered `run=false` (an empty output refreshes),
   the refresh job's two names matching the guard's constants, `TO` and the audit threshold.
   On 2026-12-09 each of 8 mutations of the guard (settled counted as full, bound at the open,
   a renamed job, own run counted, completed-status filter dropped, any non-failure counted,
   settlement at 16:00, refused read accepted) and 3 of the workflow (Checkout before `Require
   main`, `needs` dropped, gate back to `== 'true'`) failed it. Run the guard as the workflow does,
   from the repository root with no token: `GITHUB_OUTPUT=$(mktemp) GITHUB_EVENT_NAME=schedule
   node scripts/market-data-daily-tail-guard.mjs`, then read the file: it must hold a `run=` and a
   `to=` line. Production's runner has Node 18.19.1; on 2026-12-09 this passed under 18.19.1 and
   22.22.
   `services/market-data`: `node --experimental-strip-types --test tests/stocks-upstream.test.mts`
   ("a daily persistence fetch ending 1 ms before today's open stores no forming bar"; moving the
   range check to `endTime + 1` fails it), `tests/backfill-runner.test.mts` (`TO` reaches every
   interval as `--to`, and a malformed `TO` stops before Docker) and `tests/backfill.test.mts`
   (`parseArgs` reads the ISO bound).
2. Run `bash scripts/tests/github-runner-scanner-dispatch.test.sh`. It checks the daily-tail
   request (`{"ref":"main"}` to `market-data-daily-tail.yml/dispatches`), the allowlist refusing
   any other workflow, `OnCalendar=Mon..Fri *-*-* 21:30:00 UTC` against the workflow's cron,
   `Persistent=true`, the credential delivery, and that the installer enables both timers and
   never starts the daily-tail service. On 2026-12-09 it passed under Ubuntu 24.04's systemd 255
   in Docker (apt cache on tmpfs), and 6 mutations failed it.
3. The guard cannot run live before merge: `Require main` refuses a branch dispatch, and a
   dispatch from `main` starts the real refresh. Never dispatch from `main` to test it.
4. After the owner installs the timer: on VM 104, `systemctl list-timers
   procharts-ci-daily-tail-dispatch.timer` shows the next weekday 21:30 UTC. After that tick,
   `gh run list --repo rabinovich101/ProCharting --workflow market-data-daily-tail.yml --limit 3
   --json event,createdAt,conclusion` shows a `workflow_dispatch` run created within a minute or
   two of 21:30, and the late `schedule` run's `Check the session` job logs `Skipping the
   refresh. Run <id> (workflow_dispatch) already refreshed since ...` with `Refresh 1D candles`
   skipped and the run `success`.
5. Without the timer, a `schedule` run's `Check the session` log starts with `::warning::No
   workflow_dispatch run since`. One that starts between 14:30 and 21:15 UTC (13:30-20:15 in EDT)
   logs `The New York session is open (09:30-16:15), so this refreshes the settled sessions only,
   up to <date>T14:29:59.999Z`, its refresh job is named `Refresh settled 1D candles`, and the
   `daily tail — stocks` group logs `[us-backfill] fetch window ends at <that time>`. Read the newest 1d row of a
   stock nobody viewed: it is the previous session, never today's.

## Workflow health reporter: action policy and delivery retries

Entry point: **Actions → Report workflow health** (`.github/workflows/report-observability.yml`).
The organization requires every external action reference to use a complete 40-character commit
SHA. Match the checkout and setup-node pins in `ci.yml`; tags such as `@v4` fail before a job
starts, as seen in [run 37353214013](https://github.com/rabinovich101/ProCharting/actions/runs/37353214013).

Before release, parse the workflow YAML and check these hold:

- every `uses` reference is fully pinned;
- checkout still selects the repository default branch, with persisted credentials disabled;
- Node remains 22, and permissions remain `contents: read`;
- `timeout-minutes` stays at 2 or more, because the reporter's retry schedule is sized to it
  (worst case about 75 s plus about 10 s of setup);
- the completion trigger invokes `scripts/report-observability.mjs`;
- after merge, `gh api repos/rabinovich101/ProCharting/actions/runs/<id>/jobs
  --jq '.jobs[] | [.name, .runner_name, .conclusion] | @tsv'` on a reporter run prints `report`,
  a `GitHub Actions <n>` runner and `success`;
- the `report` job's `if` skips a Scanner availability run that concluded `success` or
  `cancelled` and nothing else. `node --test scripts/tests/scanner-availability-monitor.test.mjs`
  pins the expression's exact text, and `scanner-availability.yml`'s PR trigger runs it
  when the reporter workflow changes. After merge, a healthy monitor run must be followed by a
  **Report workflow health** run whose `report` job is `skipped`, and a failed one by a job
  that ran.

`npm run test:health` in `app/procharts` covers the reporter's retry rules in
`tests/telemetry.test.mts`. CI runs it in the app job, which `ci.yml` also selects when
`scripts/report-observability.mjs` changes:

- 5xx and network failures are retried after 5, 10 and 20 s;
- 3xx, 4xx and 429 fail on their first attempt;
- a malformed-token error prints fixed text, and an errored body is still retried.

To reproduce the collector gap locally, run the real `node scripts/report-observability.mjs`
against an HTTPS stand-in for `/api/telemetry`. The stand-in uses `parseTelemetryEvent` and
`forwardTelemetryEvent`, in front of a `createObservabilityServer` started with `passive: true`
and sent `POST /activate` a few seconds later. Set `NODE_EXTRA_CA_CERTS` to the stand-in's
self-signed certificate. Expect one "HTTP 503. Retrying in 5 s." line, then
`Observability: reported`, and the event in the archive. The pre-fix script exits 1 at once.

After merge, inspect a new authenticated Actions run. Setup must proceed past action-policy
validation, and the reporter must confirm bounded event delivery. Retry warnings followed by
`Observability: reported` count as delivery. A failed run names the HTTP status or network
error code. Only a 3xx or a 4xx other than 429 points at endpoint or token configuration. Static
validation does not prove the configured ingestion endpoint accepted an event.
No application UI behavior changes for action-pin-only fixes, so use Actions job/annotation
and authenticated delivery evidence rather than rerunning chart or admin browser suites.

## Scanner monitor dispatch timer

Entry points: `infra/github-runner/` (`procharts-ci-scanner-dispatch.timer`, `.service`,
`scanner-dispatch.sh`, `install-scanner-dispatch.sh`, which also installs the daily-tail timer:
see "Daily tail dispatch and session guard"), **Actions -> Scanner availability**
runs with event `workflow_dispatch`, and VM 104 administration.

1. Run `rtk proxy bash scripts/tests/github-runner-scanner-dispatch.test.sh`. With a fake
   `curl` it covers the refusals (no credential directory, missing, empty, two-line or spaced
   token), the exact dispatch request (`{"ref":"main"}` to the workflow's `dispatches`
   endpoint, `--fail-with-body`, `--proto =https`), the token arriving on stdin and never in
   curl's arguments, and a failed request failing the script. It also checks that the timer's
   `OnCalendar=*:03/5` matches the workflow's `3-58/5` cron, that the service gets the token
   through `LoadCredential=` as a `DynamicUser` with no `User=` or `Environment=`, that no
   token literal is committed, and that the installer installs what the units run, keeps its
   root/hostname guard and mode check, and leaves the runner service alone. Where
   `systemd-analyze` exists it parses both units and fails on any warning; on macOS that part
   prints `SKIP`. On 2026-10-19 it passed under Ubuntu 24.04's systemd 255.4 in Docker, and
   each of 11 mutations (unknown key, bad value, token in argv, no token check, `User=gha`,
   cadence drift, wrong ref, no fail flag, failure logged as success, installer dropping the
   timer or the mode check) failed it.
2. Whether it is installed at all: on VM 104 (`ssh -J proxmox runner@<guest-agent IP>`),
   `systemctl is-active procharts-ci-scanner-dispatch.timer` prints `active`. `Unit ... could
   not be found` with no `workflow_dispatch` runs means only GitHub's sparse schedule checks the
   scanner (the state from 2026-10-19 to at least 2026-12-02). Scheduled runs report that
   state themselves: their job summary has a `Dispatch: stopped; newest ...` line, and the
   issue `[Scanner] Five-minute checks stopped: VM 104 dispatch is not running` is open.
   `node --test scripts/tests/scanner-availability-monitor.test.mjs` covers the 20-minute
   boundary, a list with no dispatch, open/keep/close/reopen, the lost-create recovery, and
   that only `schedule` runs check while a stopped dispatch never fails the run.
   After the user installs it on VM 104: `systemctl list-timers
   procharts-ci-scanner-dispatch.timer` shows the next tick at a minute ending in 3 or 8, and
   `journalctl -u procharts-ci-scanner-dispatch.service` logs `Dispatched
   scanner-availability.yml on main.` per tick.
3. From a workstation, `gh run list --repo rabinovich101/ProCharting --workflow
   scanner-availability.yml --event workflow_dispatch --limit 12 --json createdAt,conclusion`
   must show runs about five minutes apart, each with a `monitor` job on a `GitHub Actions <n>`
   runner. Issue writes still come from `github-actions[bot]`, so the issue
   timeline does not change actor.
4. Do not manufacture a scanner outage. The live test is the next VM 102 reboot at 08:00
   Asia/Jerusalem (05:00Z in summer, 06:00Z in winter). A run that fails before 08:12 local
   passes: its job summary has its three probes and a `Planned reboot (08:00-08:12
   Asia/Jerusalem)` line, and the incident issue does not reopen. A failure from 08:12 on
   reopens it within about ten minutes of the first failing scan, and it closes within about
   ten minutes of recovery. Record the runs' probe lines (`gh run view <id> --log`) and the
   issue timeline (`gh api repos/rabinovich101/ProCharting/issues/636/timeline`) in the pull request.
   `node --test scripts/tests/scanner-availability-monitor.test.mjs` covers the window's
   edges in summer and winter time, an open issue inside it, and the dispatch check of a
   scheduled run inside it.
5. A rejected token shows as a failed `procharts-ci-scanner-dispatch.service` with GitHub's
   message in its journal. Never paste the token into a browser, URL or log to test this.

## Domain registration monitor

Entry points: **Actions -> Domain registration** (`.github/workflows/domain-registration.yml`),
`scripts/domain-registration-monitor.mjs`, repository variables `DOMAIN_REGISTRATION_DOMAIN`,
`DOMAIN_REGISTRATION_NAMESERVERS`, `DOMAIN_REGISTRATION_ASSIGNEE`, and the issue
`[Domain] tradingvoo.com registration needs attention`. Runbook:
`docs/runbooks/domain-expiry.md`.

1. Run `node --test scripts/tests/domain-registration-monitor.test.mjs`. Against the registry's
   real answer from 2026-12-01 (`scripts/tests/fixtures/rdap-thefiscalwire-com-expired.json`) and
   a fake GitHub it covers each stage boundary, a far expiry with the parking nameservers staying
   unhealthy, one comment per stage, recovery closing the issue, the yearly reopen, a hand-closed
   issue staying closed until the next stage and a recovery seen only after a hand close, an
   unreadable registry answer touching no issue, and the dry run.
2. Locally, with no token: `DOMAIN_REGISTRATION_DRY_RUN=1 node
   scripts/domain-registration-monitor.mjs` prints the registry facts, the stages and the planned
   action, and writes nothing. With `GITHUB_REPOSITORY` and `GITHUB_TOKEN` set it also reads the
   existing issue and its comments.
3. After merge, dispatch the workflow with `dry_run` ticked and read the job log: the job runs on
   `ubuntu-latest` and prints the same summary. A dispatch without `dry_run` writes the issue.
4. No browser flow applies: the monitor has no UI. Read the issue and its comments with
   `gh issue view <n> --comments`.
