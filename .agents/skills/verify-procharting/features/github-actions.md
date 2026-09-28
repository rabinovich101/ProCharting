# GitHub Actions runner cleanup and restart policy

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
   minute.
7. After `cleanup.sh` with the Playwright keeper is installed on VM 104, the second CI run
   after that must not pull the image: the stale-chip and mobile steps start with no
   `Unable to find image 'mcr.microsoft.com/playwright…'` line, and the stale-chip step's
   `memory-report.sh` timeline shows no container-less first minute. Its "Largest dockerd
   RSS" line reports the Go heap in use and freed-but-held; compare it with a pulling run
   (run 36388211852: 988 MiB). On the runner, `docker ps --all --filter label=procharts-ci.keep`
   lists one `Created` container `procharts-ci-keep-playwright`, and `docker image ls
   mcr.microsoft.com/playwright` lists one image. `bash scripts/tests/github-runner-cleanup.test.sh`
   covers the keeper's selection (newest by creation date), its replacement, the filtered
   prune, and the run without any Playwright image.
6. Try the Actions UI with an isolated Playwright browser and inspect Console and
   Network/DevTools. A signed-out browser gets HTTP 404 for this private repository;
   record that limitation and use authenticated `gh` API/logs for operational proof.
   Never insert a GitHub token into page content or browser URLs.

No chart, scanner, watchlist, or documentation application route changes here.
Browser navigation alone is not evidence that server cleanup executed. Record
the real job URL, hook result, and disk measurements in `todo.md`; remove owned
browser artifacts and installation staging files afterward.
