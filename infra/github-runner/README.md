# ProCharts self-hosted GitHub Actions runners

ProCharts uses two repository-scoped runners. They have distinct labels and trust boundaries so CI cannot consume production disk or CPU.

| Runner label | Proxmox guest | Purpose |
| --- | --- | --- |
| `procharts-ci` | VM 104, `procharts-ci` | Trusted CI, VM release-image builds, the scanner and domain monitors, and the workflow health reporter |
| `procharts-vm` | VM 102, `procharts` | Production deployment and the nightly market-data tail only |

## CI guest

VM 104 is an Ubuntu 24.04 cloud-image guest with four vCPUs, 4 GB guaranteed / 8 GB maximum ballooned RAM, a 40 GB thin-provisioned disk, DHCP on `vmbr0`, and the QEMU guest agent. In practice it runs at the 4 GB floor (`free -m` reports 3.8 GB, no swap): Proxmox's `pvestatd` grows a balloon above its minimum only while host memory use is under the node's `ballooning-target` (default 80%), and the host sits near 85% with production VM 102 fixed at 18 GB. Proxmox firewalling is enabled on its virtual NIC. Guest UFW denies inbound traffic except SSH from the Proxmox bridge gateway and allows outbound traffic required by GitHub, package repositories, and GHCR.

The runner VLAN has IPv4 routing but no routed IPv6. The guest disables IPv6 through `/etc/sysctl.d/60-procharts-ci-ipv4.conf` and uses a loopback `dnsmasq` resolver with `filter-AAAA`; `/etc/resolv.conf` points to `127.0.0.1`. Filtering at DNS is necessary because BuildKit has its own resolver path and otherwise selects unreachable Docker Hub or CloudFront AAAA records. Remove these settings only after adding a working IPv6 default route.

The `runner` account is the SSH administration account. The Actions service runs as the non-login `gha` account from `/opt/actions-runner`; `gha` has Docker access because the repository builds container images, but it has no `sudo` grant. Treat Docker access as root-equivalent and do not schedule untrusted code on this guest.

The CI image requires Docker Engine, Buildx, and Docker Compose v2. On the Ubuntu 24.04 guest these come from matching Ubuntu packages; Compose is `docker-compose-v2`. Verify both `docker buildx version` and `docker compose version` as `gha` after provisioning or upgrading the guest. The market-data socket-contract test exercises Compose and fails before starting containers if the plugin is absent.

The repository runner is registered with the single custom label `procharts-ci`. GitHub executes one job at a time on a runner, so parallel CI jobs queue on this VM. Add another isolated runner VM with the same label if build latency later matters more than capacity.

## Workflow routing

`.github/workflows/ci.yml` routes pushes and same-repository pull requests to `procharts-ci`. A fork pull request resolves to `ubuntu-latest`, so fork-controlled workflow code never reaches the persistent guest. `.github/workflows/deploy-vm.yml` builds images on `procharts-ci`, then deploys on `procharts-vm` only after the build succeeds.

The nine heavy CI jobs run on `ubuntu-latest` instead while the repository variable `CI_RUNNER` is `github-hosted`. `.github/workflows/ci-runner.yml` runs on `procharts-ci` and sets it: `github-hosted` while the account's included Actions minutes last, `self-hosted` once `CI_GITHUB_MINUTES_QUOTA - CI_GITHUB_MINUTES_RESERVE` are used or GitHub refuses to start a hosted job. It then re-runs the refused run here. `changes`, `ci-required` and the monitor itself always run on `procharts-ci`, so VM 104 must stay online in both modes. `docs/architecture/deploy-and-infra.md` § Runner placement has the full rules.

`CI_RUNNER_MODE` is pinned to `self-hosted` since 2026-12-07, so the heavy jobs stay on VM 104 every month. The account's 2,000 included minutes for December 2026 were used by 2026-12-04, by this repository's hosted CI and the account's other private repository, and GitHub then refused every hosted job ("The job was not started because recent account payments have failed or your spending limit needs to be increased."). To return to minute-based placement, run `gh variable set CI_RUNNER_MODE --repo rabinovich101/ProCharting --body auto` and then `gh workflow run ci-runner.yml --repo rabinovich101/ProCharting`.

Other workflows on `procharts-ci`: `report-observability.yml`'s `report` job, and the `monitor` and pull-request `test` jobs of `scanner-availability.yml` and `domain-registration.yml`. The two `test` jobs use the same fork condition as `ci.yml`. Only fork pull requests, Deploy Kubernetes and Publish Kubernetes Images still resolve to `ubuntu-latest`.

| Setting | Kind | Meaning |
| --- | --- | --- |
| `CI_RUNNER` | variable, written by the monitor | `github-hosted` or `self-hosted`; unset means `procharts-ci` |
| `CI_RUNNER_MODE` | variable | `auto` (default); `github-hosted` or `self-hosted` pins one side |
| `CI_GITHUB_MINUTES_QUOTA` | variable | included Linux minutes per month; default 1000 |
| `CI_GITHUB_MINUTES_RESERVE` | variable | minutes left unused as a margin for usage-report lag; default 100 |
| `CI_RUNNER_EXHAUSTED_MONTH` | variable, written by the monitor | `YYYY-MM` in which GitHub refused a job; VM 104 until the month changes |
| `CI_RUNNER_BUDGET_TOKEN` | secret | fine-grained token: account **Plan: read**, this repository's **Variables: read and write** |

Check the current placement and the monitor's last decisions with:

```bash
gh variable list --repo rabinovich101/ProCharting
gh run list --repo rabinovich101/ProCharting --workflow ci-runner.yml --limit 5
```

To keep CI on VM 104 regardless of minutes, set `CI_RUNNER_MODE` to `self-hosted` and run the workflow once (`gh workflow run ci-runner.yml`), and set `CI_RUNNER` to `self-hosted` directly if the change must apply before that run finishes. In `auto` mode the monitor overwrites a hand-set `CI_RUNNER` on its next run.

`CI_RUNNER_BUDGET_TOKEN` is the only credential that can change `CI_RUNNER`. If the **CI runner** workflow fails with HTTP 401 or 403, or says the token is not set, while `CI_RUNNER` is `github-hosted`, CI stays on GitHub until someone acts: run `gh variable set CI_RUNNER --repo rabinovich101/ProCharting --body self-hosted`, then replace the token with `gh secret set CI_RUNNER_BUDGET_TOKEN --repo rabinovich101/ProCharting`. Replace it before its expiry date, and whenever VM 104 is rebuilt.

Kubernetes publication and deployment remain GitHub-hosted. Publication verifies provenance with `--deny-self-hosted-runners`, while deployment handles the production kubeconfig. Moving either job would weaken its current trust boundary.

All actions scheduled on the self-hosted runners are pinned to full commit SHAs, and the repository setting `sha_pinning_required` enforces that rule. The repository defaults `GITHUB_TOKEN` to read-only; individual jobs add only the package permissions they require, except `ci-runner.yml`'s `choose` job, which adds `actions: write` to re-run refused CI runs and `checks: read` for their annotations. Registration tokens are short-lived and must never be stored in the repository, Proxmox VM configuration, or cloud-init metadata.

## Operations

Check runner state from an authenticated workstation:

```bash
gh api repos/rabinovich101/ProCharting/actions/runners \
  --jq '.runners[] | [.name,.status,.busy,.version] | @tsv'
```

Find the DHCP address through the guest agent, then connect through the existing Proxmox jump host:

```bash
ssh proxmox 'qm guest cmd 104 network-get-interfaces'
ssh -J proxmox runner@<guest-ip>
```

The service and recent logs are:

```bash
sudo systemctl status actions.runner.rabinovich101-ProCharting.procharts-ci.service
sudo journalctl -u actions.runner.rabinovich101-ProCharting.procharts-ci.service -n 100
```

### Disk cleanup

Install or update the tracked cleanup scripts and the runner's systemd drop-ins
(see [Restart and OOM policy](#restart-and-oom-policy)) on VM 104 as root, from
a copy of this directory. Wait until its current Actions job finishes first:

```bash
sudo bash infra/github-runner/install-cleanup.sh
```

The installer refuses other hostnames and an active `Runner.Worker`. It stops the
idle listener, saves the previous configuration under
`/var/backups/procharts-ci-cleanup/`, installs root-owned scripts, configures the
runner's `/opt/actions-runner/.env`, and restarts the service. It does not change
the repository's `.env` or production VM 102.

`ACTIONS_RUNNER_HOOK_JOB_COMPLETED` runs `job-completed.sh` as `gha` after every
job's post-job actions, including failed jobs that reach normal runner teardown.
This hook is synchronous: the next job cannot start until cleanup returns.
Cleanup has a three-minute timeout and a shared file lock. Failures appear in
the job's **Complete runner** step.

`cleanup.sh` pins Docker to the VM's local socket, overriding job-supplied remote
Docker settings. It removes abandoned action-created Buildx containers, stopped
containers, unused Docker images/networks/build cache, unused anonymous test
volumes, and unused action-created Buildx volumes. Other named volumes and
ordinary running containers remain. Local Docker cache is intentionally
disposable; registry/GitHub Actions caches are unaffected. This policy assumes
one runner on this dedicated CI VM with no application data.

One image is kept on purpose: the newest `mcr.microsoft.com/playwright` image, which
the stale-chip and mobile steps run in. Before each prune, `cleanup.sh` creates a
container named `procharts-ci-keep-playwright` from it, never started and labelled
`procharts-ci.keep`, and prunes with `--filter label!=procharts-ci.keep`. Prune never
removes an image a container uses, so that image stays and everything else goes as
before. The newest image is picked by creation date on every run, so a Playwright bump
moves the hold to the new image and the old one is pruned in the same cleanup. With no
Playwright image present, no keeper is created. The kept image costs 3.72 GB of the
40 GB disk under the containerd image store (compressed content plus the unpacked
snapshot). See [Keeping the Playwright image](#keeping-the-playwright-image) for why.

A runner systemd `ExecStartPre` runs the same cleanup before accepting jobs,
covering interrupted jobs and reboots that never reach the completion hook.
`procharts-ci-cleanup.timer` remains a daily fallback while the runner is stopped.
Its `--idle` mode refuses cleanup while either `Runner.Worker` or `Runner.Listener`
exists, so it cannot race a newly accepted job. Starting the cleanup service
while the runner is online therefore logs a deferral; it is not a forced prune.

Check the installation and remaining space with:

```bash
systemctl list-timers procharts-ci-cleanup.timer
systemctl cat actions.runner.rabinovich101-ProCharting.procharts-ci.service
grep '^ACTIONS_RUNNER_HOOK_JOB_COMPLETED=' /opt/actions-runner/.env
df -h /
docker system df
```

For manual cleanup, wait for the active job to finish, stop the Actions service,
run `sudo systemctl start procharts-ci-cleanup.service`, then start Actions again.
Do not stop an active worker merely to make disk maintenance run.

On 2026-09-20 the 40 GB root disk filled because the old seven-day prune omitted
unused volumes and running orphaned builders. Recovery removed four abandoned
builders and their unused Docker state, reducing root usage from 100% to 21%
(about 30 GB free). The SSH administrator remains `runner`, using the existing
workstation key through `proxmox`; `runner` and `root` have locked passwords.
The guest IP is DHCP-managed, so discover it with the guest agent rather than
the obsolete workstation `104vm` alias.

### Workflow dispatch timers

GitHub creates the scheduled runs of two workflows late or not at all (see "Scanner availability
monitoring" and "Daily tail dispatch" in `docs/architecture/deploy-and-infra.md`). Two timers on
this VM send a `workflow_dispatch` event for each one on `main` instead:

| Timer | When | Workflow | Runs on |
| --- | --- | --- | --- |
| `procharts-ci-scanner-dispatch.timer` | minutes 03, 08, ..., 58 | `scanner-availability.yml` | this runner |
| `procharts-ci-daily-tail-dispatch.timer` | 21:30 UTC, Monday to Friday | `market-data-daily-tail.yml` | `procharts-vm` (VM 102) |

Both services run `scanner-dispatch.sh`, which takes the workflow file as its argument and refuses
any other workflow. The workflows keep their schedules as a fallback, so the timers can be absent:
with no timers, or with a missing or expired token, the scanner monitor runs only on GitHub's
sparse schedule and the daily tail starts hours late, as before. A dead daily-tail timer shows up
as a `::warning::` in the late scheduled run ("the VM 104 dispatch ... did not arrive") and on
`/admin/health` through the scanner coverage check. The daily-tail timer has `Persistent=true`: a
tick missed while this VM was off is sent at boot. The workflow's session guard skips it after
that night's refresh already succeeded, and while the New York session is open it refreshes only
the settled sessions, so no forming daily bar is stored. The timers do not touch
the runner service, so they can be installed while a job runs. Each scanner monitor job also runs
the job-completed cleanup above, so the prune runs about every five minutes while the runner is
otherwise idle.

Both services read one fine-grained token, **Actions: Read and write** on `ProCharting` only, from
`/etc/procharts-ci/scanner-dispatch.token` (root, 0600). They run as a systemd `DynamicUser`, not
`gha`: `LoadCredential=` copies the token into a directory only that service can read, and the
script sends it to `curl` on stdin, so it never appears in a process's arguments. Docker access
makes `gha` root-equivalent, so file permissions do not hide the token from CI jobs.
`deploy-and-infra.md` lists what a leaked token allows. `report-observability.yml` skips its job
for a healthy or superseded Scanner availability run; keep that skip while the scanner timer is
installed, or each of its 288 runs a day queues a second job on this one runner.

#### Install (owner)

1. On the workstation, in the main checkout. It must print nothing; a dispatch runs the named
   branch's copy of a workflow, so delete or update from `main` any branch it lists:

   ```bash
   git fetch --prune origin && git branch -r --no-contains 96a9e60f
   ```

2. GitHub -> **Settings** -> **Developer settings** -> **Fine-grained tokens** -> **Generate new
   token**: resource owner `rabinovich101`, **Only select repositories** -> `ProCharting`,
   repository permission **Actions: Read and write** (nothing else), and an expiry date.
3. Copy this directory from `origin/main` to VM 104 and open a shell there:

   ```bash
   vm104=$(ssh proxmox 'qm guest cmd 104 network-get-interfaces' | python3 -c 'import json,sys; print(next(a["ip-address"] for i in json.load(sys.stdin) if i["name"] == "eth0" for a in i["ip-addresses"] if a["ip-address-type"] == "ipv4"))')
   git archive origin/main infra/github-runner | ssh -J proxmox "runner@$vm104" 'rm -rf procharts-install && mkdir procharts-install && tar -x -C procharts-install'
   ssh -t -J proxmox "runner@$vm104"
   ```

4. On VM 104, paste the token at the prompt, then install. The installer dispatches the scanner
   monitor once, so a rejected token fails it there; it never dispatches the daily tail.

   ```bash
   read -rsp 'Token: ' token && printf '%s\n' "$token" | sudo install -D -m 0600 /dev/stdin /etc/procharts-ci/scanner-dispatch.token; unset token
   sudo bash procharts-install/infra/github-runner/install-scanner-dispatch.sh
   rm -rf procharts-install
   ```

5. Ten minutes later, on the workstation: monitor runs about five minutes apart, and the
   reporter runs after healthy ones `skipped`:

   ```bash
   gh run list --repo rabinovich101/ProCharting --workflow scanner-availability.yml --event workflow_dispatch --limit 6
   gh run list --repo rabinovich101/ProCharting --workflow report-observability.yml --limit 6 --json conclusion,createdAt
   ```

6. After the next weekday 21:30 UTC: a `workflow_dispatch` run created within a minute or two of
   21:30:

   ```bash
   gh run list --repo rabinovich101/ProCharting --workflow market-data-daily-tail.yml --limit 3 --json event,createdAt,conclusion
   ```

The installer refuses other hostnames and a token file that is missing, empty, or not root-owned
with mode 0600. It installs the script under `/usr/local/lib/procharts-ci/` and the four units
under `/etc/systemd/system/`, then enables both timers.

#### Check, rotate, remove

```bash
systemctl list-timers 'procharts-ci-*-dispatch.timer'
journalctl -u procharts-ci-scanner-dispatch.service -u procharts-ci-daily-tail-dispatch.service -n 20
```

Each tick logs `Dispatched <workflow> on main.` A rejected token (HTTP 401 or 403) fails the
service, prints GitHub's message in the journal, and shows in `systemctl --failed`. Until it is
replaced, both workflows fall back to their schedules. For the scanner, the first scheduled run
that finds no dispatched run from the last 20 minutes opens the issue `[Scanner] Five-minute checks
stopped: VM 104 dispatch is not running`, and a scheduled run closes it once dispatches resume,
which can take hours. For the daily tail, the late scheduled run warns that the dispatch did not
arrive.

To rotate, write the new token with the same `read ... install` line, prove it with
`sudo systemctl start procharts-ci-scanner-dispatch.service`, then revoke the old token. Replace it
before its expiry date, and reinstall both token and timers whenever VM 104 is rebuilt. To remove
the timers, run `sudo systemctl disable --now procharts-ci-scanner-dispatch.timer
procharts-ci-daily-tail-dispatch.timer`, delete the four units, the script and the token file, run
`sudo systemctl daemon-reload`, and revoke the token.

### Restart and OOM policy

The unit the runner's `svc.sh` generates sets neither `Restart=` nor
`OOMPolicy=`, so it inherits `Restart=no` and systemd's `DefaultOOMPolicy=stop`.
The runner gives every job step process `oom_score_adj=500`, which makes a job
process in the runner's own cgroup the kernel's first OOM victim. Under
`OOMPolicy=stop`, any such kill therefore stops the whole service, and nothing
starts it again.

That is what happened twice on 2026-09-27, both times in the `admin-security`
job's stale-chip Playwright step. At 15:38 UTC (run 36329561876) the global OOM
killer first killed the step's `docker` CLI client and `bash`, which freed
almost nothing, and then `next dev`. systemd stopped the runner
(`Failed with result 'oom-kill'`), and every CI and Deploy VM run stayed
`queued` with `runnerName: null` until the service was started by hand at 19:47.
At 20:48:45 (run 36335345244) it killed only the `docker` client, and the old
policy stopped the runner again. The installer for this drop-in was waiting for
an idle runner at that moment, so it installed and started the service at
20:49:14.

`30-restart.conf` is installed next to `20-ci-cleanup.conf` and sets:

- `OOMPolicy=continue`: the kill fails the step it hit (exit 137). The listener
  keeps running and the job-completed cleanup still runs. `kill` would set
  `memory.oom.group` and take the listener down with the job. Which process
  the kernel kills is set by `oom_score_adj`, not by this drop-in; see
  [Which process an OOM kills](#which-process-an-oom-kills).
- `Restart=on-failure` with `RestartSec=30s`: the service comes back if
  `runsvc.sh` or its node process dies, or if a start fails. Every restart
  reruns the `20-ci-cleanup.conf` `ExecStartPre` cleanup. A cleanup that keeps
  failing, for example while Docker is down, restarts every 30 seconds plus the
  cleanup time. The start limit (5 starts in 10s) never trips, so nothing
  escalates. Watch `NRestarts`.
- `TimeoutStartSec=200s`: that cleanup may take up to 190s (180s plus 10s
  kill-after). The 90s default would fail a slow cleanup and loop it.

A clean exit is still final. The runner's `RunnerService.js` exits 0 after any
listener exit 0, a terminated error (exit 1), a session conflict (exit 5), or
ten consecutive retryable listener failures. `systemctl stop` is never undone.
If only `Runner.Listener` dies, `RunnerService.js` relaunches it after 5 seconds
without involving systemd. `KillMode=process` is left as generated. If the main
process dies alone, a listener may survive it; the restart's cleanup then defers
because a listener exists, and the new listener exits on the session conflict.

A listener that dies abruptly leaves its session registered at GitHub. Its
replacement retries every 30 seconds and gives up after 4 minutes, which is a
clean exit that `Restart=on-failure` does not repeat. So far the conflict has
always cleared first:
- in 1.5 to 3.3 minutes after the 2026-09-19 and 2026-09-20 listener crashes;
- in 1 minute 38 seconds in the restart proof below.

If a restart ends with the unit `inactive` and the listener log shows
`Stop retry on SessionConflictException`, start the service again.

Check the effective settings, and after an OOM, the kernel's victim table:

```bash
systemctl show actions.runner.rabinovich101-ProCharting.procharts-ci.service \
  -p OOMPolicy -p Restart -p RestartUSec -p TimeoutStartUSec -p NRestarts
sudo journalctl -k --since '-1 day' | grep -E 'invoked oom-killer|Killed process'
```

To prove a restart, wait until no job is running and kill every process in the
unit with `sudo systemctl kill -s SIGKILL <unit>`. Do not use
`--kill-whom=main`: with `KillMode=process`, the orphaned listener survives,
the relaunched listener stops on the session conflict, and the restart looks
like a failure. Expect `auto-restart` for 30 seconds, then the cleanup lines in
the unit journal, `NRestarts=1`, the session conflict retries, and `online` from
the runners API.

The drop-in was installed on 2026-09-27 at 20:49 UTC from PR #533 (head
`f28a817a`); the previous configuration is in
`/var/backups/procharts-ci-cleanup/20260927T204912Z`. That backup has no
`30-restart.conf`, because none existed. To roll back, delete
`/etc/systemd/system/<unit>.d/30-restart.conf` and run `systemctl daemon-reload`.

The restart proof ran at 21:10:12 UTC on an idle runner:

| Time (UTC) | Event |
| --- | --- |
| 21:10:12 | SIGKILL to every process in the unit; `Failed with result 'signal'` |
| 21:10:42 | systemd scheduled the restart (counter 1) and reran the cleanup |
| 21:10:43 | The unit started |
| 21:10:47 to 21:11:52 | Three session conflict retries |
| 21:12:25 | `Runner reconnected`, `Listening for Jobs` |
| 21:12:27 | The next job started |

The runner was offline for 2 minutes 12 seconds.

#### Which process an OOM kills

The runner starts every job step process at `oom_score_adj=500`, and Docker
starts a container's processes at 0. The kernel ranks OOM candidates by their
memory plus `oom_score_adj` thousandths of the guest's memory. On 3.76 GiB the
500 is worth 1.88 GiB, more than `next dev` at 1.4 to 1.7 GiB. Both 2026-09-27
OOMs therefore killed the stale-chip step's 8 MB `docker` client first. That
freed nothing and failed the step with exit 137, while the container kept
running on its own: at 20:48 it outlived its step by 27 seconds. `cleanup.sh`
leaves running containers alone, so the next job could start while that memory
was still in use.

With PR #535 the two Playwright steps in `.github/workflows/ci.yml`
(`admin-security`'s stale-chip spec and the `mobile` job's end-to-end specs) run
their container with `--oom-score-adj=1000`:

- Every process in the container starts at 1000. Nothing else on the guest is
  above 500 (the step's `bash` and `docker`), so the kernel kills a container
  process, and among those the largest: in the stale-chip step the `next build`
  worker or `next start` (see
  [the production server](#what-the-stale-chip-step-holds-and-the-production-server)),
  in the mobile step `expo start`, or Chromium. That frees real memory.
- The `docker` client is still attached. It waits until the container has
  exited and been removed, then exits non-zero and fails the step. Nothing is
  left running for the next job.
- `dockerd` applies the value as root, so it works although `gha` is not root.
- Chromium tries to move its renderers down to 200 and 300. An unprivileged
  process cannot lower its `oom_score_adj` below the value a privileged process
  (here runc) set, so those writes fail with EACCES. Chromium logs
  `Failed to adjust OOM score of renderer with pid N: Permission denied (13)`
  and carries on, and the renderers stay at 1000.

This adds no memory: an OOM still fails the step. Give any new step that runs a
large container the same flag. After an OOM, the `Killed process` line should
end in `oom_score_adj:1000`; a victim at 500 is a step's own process.

This was verified on 2026-09-27 (UTC) in a lab that runs the step exactly as
`ci.yml` does. Docker 29.1.5 and runc 1.3.4 (VM 104 has 29.1.3 and 1.3.4) ran in a
privileged `docker:29.1-dind` container limited to 3000 MiB without swap and to
4 CPUs. A non-root `gha` in the `docker` group ran the step at
`oom_score_adj=500`, with `dockerd` and `containerd` at -500. The limit makes
the OOM a memory-cgroup one, which ranks candidates with the same formula as a
global OOM, the limit taking the place of the guest's memory. In the two
pressure runs, 800 MiB of tmpfs that no process owns stood in for `dockerd`'s
0.7 to 0.9 GiB. Chromium's stderr, where the EACCES lines appear, was captured
with `DEBUG=pw:browser`; CI does not set it.

| Run | Result |
| --- | --- |
| Without the flag | 8 passed in 30.4 s; renderers at 200 and 300 |
| With the flag | 8 passed in 29.9 s; every container process at 1000; one EACCES line from Chromium per renderer (9) |
| Without the flag, 800 MiB pressure | First kill: `docker` (8 MB anonymous, 500), step exit 137. The container ran on for 118 s; `next-server` (0) and a renderer (300) were killed 114 s after the client. |
| With the flag, 800 MiB pressure | One kill: `next-server` (1.30 GiB anonymous, 1000). The client exited 1 after 3.4 s, with the container already removed. |

On VM 104 itself, in CI run 36359285486 (2026-09-27 23:36 UTC), both steps
passed with the flag, and every container process read 1000 during the step:
`next-server`, `chrome-headless`, the Playwright runner, and Metro in the mobile
step. The step's `bash` and `docker` read 500.

The policy keeps the runner online; it does not add memory. The guest has
3.76 GiB, no swap, and little headroom. The stale-chip step's container (`next dev`,
the Playwright runner, and Chromium) held 2.24 GiB at the 15:38 OOM and 2.52 GiB at
20:48, where `next dev` alone was 1.69 GiB. A local run of the same image on four
CPUs peaked at 2.25 GiB. `dockerd` held 0.94 GiB and 0.68 GiB at the two kills and
about 0.4 GiB when idle. Both the step and the daemon vary by about 0.3 GiB, and
either can tip the guest over.
While `CI_RUNNER` is `github-hosted` (see [Workflow routing](#workflow-routing)),
`admin-security` and the other heavy jobs run on `ubuntu-latest`, so this step
reaches VM 104 only after CI switches back. The Deploy VM image build still runs
here.

A `docker run --memory` cap set at the step's own size would fail the runs where
it grows. It would not have prevented these two OOMs.
The step passed 15 times on this runner before the first failure, and again at
20:58 after the install.

More headroom needs one of these:
- a higher balloon floor (for example 6 GB), which the host can only afford if
  another guest gives up memory;
- a swap file inside the guest.

#### What the stale-chip step holds, and the production server

Under `next dev`, the step's memory is mostly the dev server's compiler. `next dev`
compiles the chart page on the first request and keeps that compiler resident for the
whole spec. With PR #540 the step sets `E2E_NEXT_SERVER=production`: the Playwright
config's webServer runs `next build --no-lint && exec next start`
(`app/procharts/playwright.config.ts`), so the compile finishes before Chromium starts
and the tests run against `next start`.

The build needs Next's build worker. nextra adds a custom `webpack` hook to the config,
and Next then compiles in the build's main process, which keeps its compile memory
through the type check that follows. `NEXT_WEBPACK_BUILD_WORKER=1`, which the e2e
webServer and (since 2026-10-11) the root `Dockerfile`'s `npm run build` set, turns
`experimental.webpackBuildWorker` on in `next.config.ts`. Unset, as in a local
`npm run build`, the value stays `undefined`. With and without the worker, the output
differs only in values that also differ between two builds without it, plus
`webpackBuildWorker: true` in the embedded config (see
[The app-image build](#the-app-image-build)).

Lab measurements (pinned Playwright image, arm64 Docker Desktop, container anonymous
memory, largest 1 s sample):

| Step | 4-CPU quota (14 CPUs visible) | 4 pinned CPUs, `CIRCLE_NODE_TOTAL=4` |
| --- | --- | --- |
| `next dev` (before) | 2313 MiB; `next-server` 1458 MiB for the whole run | 2398 MiB; `next-server` 2218 MiB while compiling, 1485 MiB after |
| `next build`, no build worker | 2886-2973 MiB (compile 1.8 GiB kept through a 1.25 GiB type check) | not measured |
| Production step (after) | 1598 MiB during the build, about 0.8 GiB during the tests | 2343 MiB during the build (compile worker 2136 MiB), about 0.8 GiB during the tests |

The two CPU setups disagree about the build. `next-server` under the quota matches what
VM 104 recorded for `next dev` (1.36 to 1.69 GiB), and the no-worker `app-image` build
passed in 48 of 50 jobs on VM 104 from 2026-10-06 to 2026-10-11, which the pinned figures
would not allow. One of the two failures was a guest OOM during that build (see
[The app-image build](#the-app-image-build)). Neither
`NODE_OPTIONS=--max-old-space-size=1024` nor `webpackMemoryOptimizations` lowered the
compile worker: over 1 GiB of it is native memory (SWC, buffers) that the V8 heap limit
does not bound. Under a 2000 MiB container cap, `next dev` lost `next-server` to the OOM
killer and all 8 tests failed; the production step passed 8/8.

On VM 104, CI run 36383295194 (2026-09-28, still on `next dev`, with `memory-report.sh`):

| Time in step | MemAvailable | dockerd | Container | Largest processes |
| --- | --- | --- | --- | --- |
| 0 s | 2749 MiB | 403 MiB | pulling the image | |
| 50 s | 2200 MiB | 966 MiB | pulling the image | |
| 100 s | 110 MiB | 937 MiB | 2111 MiB | `next-server` 1331, Chromium 329 |
| 160 s | 32 MiB | 911 MiB | 2254 MiB | `next-server` 1409, Playwright 359, Chromium 281 |

The lowest MemAvailable was 8 MiB. Nothing was OOM-killed: the guest has no swap, so it
evicted its page cache instead, and the step slowed until tests 1 and 8 timed out. That is
the "test 1 fails on this runner" pattern of 2026-09-27 and 2026-09-28. dockerd grew by
about 560 MiB while pulling the 2.7 GB Playwright image and kept it. The image is pulled
in every job because `cleanup.sh` prunes all unused images after each job.

With the production server, CI run 36388211852 (same day, same runner):

| | `next dev` (run 36383295194) | Production server (run 36388211852) |
| --- | --- | --- |
| Lowest MemAvailable | 8 MiB | 390 MiB |
| Container's largest anonymous memory | 2295 MiB (`next-server` 1348) | 1742 MiB at 98 s (the build's compile worker 1571) |
| Container during the tests | 2.1-2.3 GiB | 0.5-0.7 GiB |
| dockerd's largest RSS | 967 MiB | 988 MiB |
| Result | 6 passed, 2 timed out (tests 1 and 8) | 8 passed (test 1 in 5.0 s) |
| Step | 230 s, of which the image pull 70 s | 204 s, of which the image pull 62 s |

The build's compile worker on VM 104 (1571 MiB) sits between the lab's quota and pinned
figures. The peak moved from the tests, where it lasted the whole spec, to about 60 s of
build before Chromium starts.

The production build downloads the Google Fonts that `app/layout.tsx` imports. A failed
download fails `next build`, where `next dev` falls back to a system font, so a Google
Fonts outage fails this step as it already fails `app-image`.

#### The app-image build

`app-image` (ci.yml) and the Deploy VM `build` job build the root `Dockerfile` on this
runner. Until 2026-10-11 its `npm run build` ran without the build worker. In CI run
38115022815 (job 114400080267, PR #617) the build compiled in 41 s, printed
`Linting and checking validity of types ...` at 05:51:43 UTC, and 26 s later the step ended
with `##[error]Process completed with exit code 255.` and nothing else. The
`⨯ ESLint must be installed` line before it is printed by every passing build.

The guest kernel log shows a global OOM at 05:52:09. It killed `docker-buildx`
(`oom_score_adj:500`, the step's own client). At that moment `next build`'s main process
held about 1721 MiB and its type-check worker about 990 MiB, in a 3845 MiB guest without
swap. Docker CLI 29.1.3 reports a plugin killed by SIGKILL as exit 255 with an empty
message. Main's passing `app-image` ran at the same minute-level memory (about 3.6 of
3.75 GiB), so the margin was close to zero. The guest has 3845 MiB because of the balloon:
`qm config 104` is memory 8192, balloon 4096, and the host sits above Proxmox's 80% target,
so the balloon stays at its floor. To read the guest kernel log (read-only; the guest
journal is UTC):

```bash
ssh -J proxmox runner@10.10.10.133 'journalctl -k --utc --since "2026-10-11 05:51:30" --until "2026-10-11 05:52:30"'
```

The Dockerfile now sets `NEXT_WEBPACK_BUILD_WORKER=1` on that one `RUN`. The variable only
changes how `next build` runs. It is not `NEXT_PUBLIC_`, and the runtime stage never sees
it. The same Dockerfile serves Deploy VM, `publish-kubernetes-images.yml` and Compose, so
all of them build with the worker.

Lab comparison, 2026-10-11. These were native macOS arm64 builds of the Dockerfile's build
context: the files the build stage copies, `npm ci`, `.next` removed before each build, and
the same `PROCHARTS_SUPABASE_PROXY_TARGET` as `app-image`. They were not image builds: Docker
Desktop had 2.3 GB free on a disk shared with the local Supabase stack. RSS was sampled every
1 s on 14 CPUs, so the absolute numbers are not VM 104's:

| | No worker (two builds) | Worker |
| --- | --- | --- |
| `next build` main process while compiling | 1965 / 1993 MiB | 207 MiB (compile child 1712 MiB, gone before the type check) |
| Main process during the type check | 1958 / 1598 MiB | 187 MiB |
| Type-check worker | 1085 / 1119 MiB | 1256 MiB |
| Main plus children during the type check | 2685 / 2611 MiB | 1407 MiB |
| Main plus children, whole build | 3385 / 2803 MiB | 1918 MiB |
| Build time | 46 / 43 s | 42 s |

Output, compared against the first no-worker build:

- **Byte-identical:** `routes-manifest.json` and the release contract, in all three builds.
- **Nearly the same set of differing files:** a second no-worker build and the worker build
  each differ in 98 of 2377 same-named files under `.next/standalone`, `.next/static` and
  `public/_pagefind`, 96 of them shared. The worker build's other two are `server.js` and
  `required-server-files.json` (the config key below). The second control's other two are
  HTML pages that carry its BUILD_ID in a second spelling (`-` written as `_`). Each build
  renames the same 5 chunks.
- **What differs, once numbers and hex ids are masked and order is ignored:**
  - BUILD_ID;
  - the preview-mode keys in `prerender-manifest.json` and `middleware-manifest.json`;
  - the server-action encryption key;
  - for the worker build only, `"webpackBuildWorker":true` in the config embedded in
    `server.js` and `required-server-files.json`.
- **The 5 renamed chunks:** in the worker build, every one matches its counterpart under the
  same masking. In the second no-worker build four do; the fifth, the admin SQL page chunk,
  has one minifier variable rename (`a` against `i`, same size).

Run 38115022815 had no `memory-report.sh`. `app-image` now wraps its `docker buildx build` in
it (see the next section), so the next tight run shows its margin in the job log.

#### Reading `memory-report.sh`

`.github/workflows/ci.yml` wraps two commands in `memory-report.sh`: the stale-chip step's
`docker run`, and `app-image`'s `docker buildx build`. For the build, the step first writes
the id of the builder's BuildKit container (`buildx_buildkit_<builder>0`) to the cidfile.
The script samples every 2 s from outside the container and prints, whether or not anything
was killed:

- a timeline, one row per 10 s, in a collapsed group;
- the lowest `MemAvailable` on the guest, which decides whether the step is killed;
- dockerd's largest RSS;
- the container's largest anonymous memory and the processes holding it;
- the guest's OOM kills during the step, from `/proc/vmstat`. A kill during the build
  ends the container at once, and `--rm` removes its cgroup, so the container's own
  `memory.events` can vanish before a sample reads it.

A kill of the `next build` worker fails the step with "Process from config.webServer was
not able to start" (exit 1), not 137, so check the OOM line before reading a build
failure as a code problem. In `app-image` on 2026-10-11 the kernel picked the step's
`docker-buildx` client (500) over `next build`'s 1721 MiB main process, and the step ended
in a bare exit 255.

The processes are collected from the container's whole cgroup subtree. BuildKit keeps
`buildkitd` in an `init` child cgroup and runs each build step in a child of `buildkit`, so
the container's own `cgroup.procs` is empty. `memory.stat` already includes the children.
This was checked in a Docker Desktop lab on 2026-10-11: during a build step holding 300 MiB,
the report showed `container 343 MiB  dd 300 MiB, buildkitd 60 MiB, ...`.

Next to dockerd's RSS, each row and the "Largest dockerd RSS" line give dockerd's Go
heap from `GET /debug/vars` on the Docker socket, which dockerd serves whatever its
debug setting: the MiB in use, and the MiB freed but not yet returned to the kernel.

#### Keeping the Playwright image

Until the keeper in `cleanup.sh`, every job pulled the 2.7 GB Playwright image again,
because the prune after each job removed it. This applies to jobs on VM 104; while `CI_RUNNER` is
`github-hosted` the two Playwright jobs run on `ubuntu-latest`, which starts every job
without the image. On VM 104 the pull took 70 s of the
stale-chip step in run 36383295194 and 62 s in run 36388211852, and the mobile job pays it
too. dockerd grew during those pulls, before the container existed, from 403 to 966 MiB
and from 632 to 988 MiB, and stayed there for the rest of the step. In the first run
MemAvailable then fell to 8 MiB.

What that growth is, measured on Docker 29.1.5 with the containerd image store (VM 104
runs 29.1.3 with the same store), in a `docker:29.1-dind` lab sampling every second:

- The pull is dockerd's work. Under the containerd image store dockerd fetches the
  layers itself and streams them into containerd, which unpacks them. dockerd went from
  67 to 201 MiB, with 136 MiB of Go heap in use at the end. Starting a container from
  the image once it was present moved dockerd by 1 MiB.
- That heap is not given back while the step runs. dockerd is idle after a pull, and
  Go only collects on its two-minute forced GC; until then the heap stayed in use and
  RSS stayed at 201 MiB. After that GC, 72 MiB was still in use and 66 MiB was freed but
  kept by the runtime under the default `GOGC=100`, and RSS was still 197 MiB.
- Docker has no call that makes it return that memory. `GOMEMLIMIT=120MiB` in dockerd's
  environment lowered the peak to 164 MiB and let the runtime return 57 MiB after the
  forced GC (RSS 110 MiB), but only after the two minutes had passed. It is not
  installed; keeping the image avoids the pull, so there is nothing to give back.

The lab's growth (134 MiB) is smaller than VM 104's (356-563 MiB), which also starts
from a larger idle dockerd; the mechanism is what the lab establishes. Two CI runs
after the installation below give VM 104's figures without the pull: in the second,
the stale-chip step must show no `Unable to find image` line, and its "Largest dockerd
RSS" line gives dockerd's size with no pull.

To install on VM 104, from a checkout or copy of this branch's `infra/github-runner/`
(the installer exits without changes while a job is running; run it again after):

```bash
sudo bash infra/github-runner/install-cleanup.sh
```

It reinstalls `cleanup.sh`, `job-completed.sh` and both drop-ins, backs up the previous
configuration under `/var/backups/procharts-ci-cleanup/<timestamp>/`, and restarts the
runner. The first job after it still pulls the image; its completion hook creates the
keeper, and from the second job on the image is present. To roll back, reinstall the
previous `cleanup.sh` from that backup and remove the keeper with
`docker rm procharts-ci-keep-playwright`; the next prune then removes the image.

The Actions runner updates itself while its installation directory remains owned by `gha`. Apply Ubuntu security updates normally and reboot the guest when `/var/run/reboot-required` appears. The guest contains no durable application data; rebuild it from a fresh checksum-verified cloud image instead of restoring mutable CI state.

To decommission the guest, first remove `procharts-ci` from the repository Actions settings or run `config.sh remove` with a short-lived removal token. Then stop and destroy VM 104. Never delete the VM first and leave an orphaned runner registration online.
