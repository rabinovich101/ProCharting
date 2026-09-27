# ProCharts self-hosted GitHub Actions runners

ProCharts uses two repository-scoped runners. They have distinct labels and trust boundaries so CI cannot consume production disk or CPU.

| Runner label | Proxmox guest | Purpose |
| --- | --- | --- |
| `procharts-ci` | VM 104, `procharts-ci` | Trusted CI and VM release-image builds |
| `procharts-vm` | VM 102, `procharts` | Production deployment and the scheduled market-data tail only |

## CI guest

VM 104 is an Ubuntu 24.04 cloud-image guest with four vCPUs, 4 GB guaranteed / 8 GB maximum ballooned RAM, a 40 GB thin-provisioned disk, DHCP on `vmbr0`, and the QEMU guest agent. In practice it runs at the 4 GB floor (`free -m` reports 3.8 GB, no swap): Proxmox's `pvestatd` grows a balloon above its minimum only while host memory use is under the node's `ballooning-target` (default 80%), and the host sits near 85% with production VM 102 fixed at 18 GB. Proxmox firewalling is enabled on its virtual NIC. Guest UFW denies inbound traffic except SSH from the Proxmox bridge gateway and allows outbound traffic required by GitHub, package repositories, and GHCR.

The runner VLAN has IPv4 routing but no routed IPv6. The guest disables IPv6 through `/etc/sysctl.d/60-procharts-ci-ipv4.conf` and uses a loopback `dnsmasq` resolver with `filter-AAAA`; `/etc/resolv.conf` points to `127.0.0.1`. Filtering at DNS is necessary because BuildKit has its own resolver path and otherwise selects unreachable Docker Hub or CloudFront AAAA records. Remove these settings only after adding a working IPv6 default route.

The `runner` account is the SSH administration account. The Actions service runs as the non-login `gha` account from `/opt/actions-runner`; `gha` has Docker access because the repository builds container images, but it has no `sudo` grant. Treat Docker access as root-equivalent and do not schedule untrusted code on this guest.

The CI image requires Docker Engine, Buildx, and Docker Compose v2. On the Ubuntu 24.04 guest these come from matching Ubuntu packages; Compose is `docker-compose-v2`. Verify both `docker buildx version` and `docker compose version` as `gha` after provisioning or upgrading the guest. The market-data socket-contract test exercises Compose and fails before starting containers if the plugin is absent.

The repository runner is registered with the single custom label `procharts-ci`. GitHub executes one job at a time on a runner, so parallel CI jobs queue on this VM. Add another isolated runner VM with the same label if build latency later matters more than capacity.

## Workflow routing

`.github/workflows/ci.yml` routes pushes and same-repository pull requests to `procharts-ci`. A fork pull request resolves to `ubuntu-latest`, so fork-controlled workflow code never reaches the persistent guest. `.github/workflows/deploy-vm.yml` builds images on `procharts-ci`, then deploys on `procharts-vm` only after the build succeeds.

Kubernetes publication and deployment remain GitHub-hosted. Publication verifies provenance with `--deny-self-hosted-runners`, while deployment handles the production kubeconfig. Moving either job would weaken its current trust boundary.

All actions scheduled on the self-hosted runners are pinned to full commit SHAs, and the repository setting `sha_pinning_required` enforces that rule. The repository defaults `GITHUB_TOKEN` to read-only; individual jobs add only the package permissions they require. Registration tokens are short-lived and must never be stored in the repository, Proxmox VM configuration, or cloud-init metadata.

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

### Restart and OOM policy

The unit the runner's `svc.sh` generates sets neither `Restart=` nor
`OOMPolicy=`, so it inherits `Restart=no` and systemd's `DefaultOOMPolicy=stop`.
The runner gives every job step process `oom_score_adj=500`, which makes a job
process in the runner's own cgroup the kernel's first OOM victim. Under
`OOMPolicy=stop`, any such kill therefore stops the whole service, and nothing
starts it again.

That is what happened on 2026-09-27. At 15:38 UTC the `admin-security` job of
run 36329561876 was running the stale-chip Playwright spec. The global OOM killer
first killed the step's `docker` CLI client and `bash`, which freed almost
nothing, and then `next dev`. systemd stopped the runner
(`Failed with result 'oom-kill'`), and every CI and Deploy VM run stayed
`queued` with `runnerName: null` until the service was started by hand at 19:47.

`30-restart.conf` is installed next to `20-ci-cleanup.conf` and sets:

- `OOMPolicy=continue`: an OOM kill fails only the affected step (exit 137). The
  listener keeps running and the job-completed cleanup still runs. `kill` would
  set `memory.oom.group` and take the listener down with the job.
- `Restart=on-failure` with `RestartSec=30s`: the service comes back if the
  listener's parent process dies anyway, or if a start fails. Every restart
  reruns the `20-ci-cleanup.conf` `ExecStartPre` cleanup.
- `TimeoutStartSec=200s`: that cleanup may take up to 190s (180s plus 10s
  kill-after). The 90s default would fail a slow cleanup and loop it.

A clean exit is still final. The runner's `RunnerService.js` exits 0 after a
deregistration, a session conflict, or ten consecutive retryable listener
failures. `systemctl stop` is never undone. If only `Runner.Listener` dies,
`RunnerService.js` relaunches it after 5 seconds without involving systemd.
`KillMode=process` is left as generated: a restart after the main process dies
leaves any surviving listener in place, and the new one then exits on the
session conflict.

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
the unit journal, `NRestarts=1`, and `online` from the runners API.

The policy keeps the runner online; it does not add memory. The guest has
3.76 GiB, no swap, and little headroom. The stale-chip step's container (`next dev`,
the Playwright runner, and Chromium) holds about 2.25 GiB of anonymous memory for
the whole spec. That was 2.24 GiB in the kernel's table at the kill and a 2.25 GiB
peak in a local run of the same image on four CPUs. So the step was at its normal
size, not running away, and a `docker run --memory` cap would not have prevented
this OOM. What varies is `dockerd`: 0.94 GiB at the kill, after `app-image` and
an image pull, and about 0.4 GiB afterwards. The step passed 15 times on this
runner before the failure. More headroom needs a higher balloon floor (for
example 6 GB), which the host can only afford if another guest gives up memory,
or a swap file inside the guest.

The Actions runner updates itself while its installation directory remains owned by `gha`. Apply Ubuntu security updates normally and reboot the guest when `/var/run/reboot-required` appears. The guest contains no durable application data; rebuild it from a fresh checksum-verified cloud image instead of restoring mutable CI state.

To decommission the guest, first remove `procharts-ci` from the repository Actions settings or run `config.sh remove` with a short-lived removal token. Then stop and destroy VM 104. Never delete the VM first and leave an orphaned runner registration online.
