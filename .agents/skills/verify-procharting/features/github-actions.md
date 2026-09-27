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
5. Try the Actions UI with an isolated Playwright browser and inspect Console and
   Network/DevTools. A signed-out browser gets HTTP 404 for this private repository;
   record that limitation and use authenticated `gh` API/logs for operational proof.
   Never insert a GitHub token into page content or browser URLs.

No chart, scanner, watchlist, or documentation application route changes here.
Browser navigation alone is not evidence that server cleanup executed. Record
the real job URL, hook result, and disk measurements in `todo.md`; remove owned
browser artifacts and installation staging files afterward.
