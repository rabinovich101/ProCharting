# ProCharts self-hosted GitHub Actions runners

ProCharts uses two repository-scoped runners. They have distinct labels and trust boundaries so CI cannot consume production disk or CPU.

| Runner label | Proxmox guest | Purpose |
| --- | --- | --- |
| `procharts-ci` | VM 104, `procharts-ci` | Trusted CI and VM release-image builds |
| `procharts-vm` | VM 102, `procharts` | Production deployment and the scheduled market-data tail only |

## CI guest

VM 104 is an Ubuntu 24.04 cloud-image guest with four vCPUs, 4 GB guaranteed / 8 GB maximum ballooned RAM, a 40 GB thin-provisioned disk, DHCP on `vmbr0`, and the QEMU guest agent. Proxmox firewalling is enabled on its virtual NIC. Guest UFW denies inbound traffic except SSH from the Proxmox bridge gateway and allows outbound traffic required by GitHub, package repositories, and GHCR.

The runner VLAN has IPv4 routing but no routed IPv6. The guest disables IPv6 through `/etc/sysctl.d/60-procharts-ci-ipv4.conf` and uses a loopback `dnsmasq` resolver with `filter-AAAA`; `/etc/resolv.conf` points to `127.0.0.1`. Filtering at DNS is necessary because BuildKit has its own resolver path and otherwise selects unreachable Docker Hub or CloudFront AAAA records. Remove these settings only after adding a working IPv6 default route.

The `runner` account is the SSH administration account. The Actions service runs as the non-login `gha` account from `/opt/actions-runner`; `gha` has Docker access because the repository builds container images, but it has no `sudo` grant. Treat Docker access as root-equivalent and do not schedule untrusted code on this guest.

The CI image requires Docker Engine, Buildx, and Docker Compose v2. On the Ubuntu 24.04 guest these come from matching Ubuntu packages; Compose is `docker-compose-v2`. Verify both `docker buildx version` and `docker compose version` as `gha` after provisioning or upgrading the guest. The market-data socket-contract test exercises Compose and fails before starting containers if the plugin is absent.

The repository runner is registered with the single custom label `procharts-ci`. GitHub executes one job at a time on a runner, so parallel CI jobs queue on this VM. Add another isolated runner VM with the same label if build latency later matters more than capacity.

## Workflow routing

`.github/workflows/ci.yml` routes pushes and same-repository pull requests to `procharts-ci`. A fork pull request resolves to `ubuntu-latest`, so fork-controlled workflow code never reaches the persistent guest. `.github/workflows/deploy-vm.yml` builds images on `procharts-ci`, then deploys on `procharts-vm` only after the build succeeds.

The nine heavy CI jobs run on `ubuntu-latest` instead while the repository variable `CI_RUNNER` is `github-hosted`. `.github/workflows/ci-runner.yml` runs on `procharts-ci` and sets it: `github-hosted` while the account's included Actions minutes last, `self-hosted` once `CI_GITHUB_MINUTES_QUOTA - CI_GITHUB_MINUTES_RESERVE` are used or GitHub refuses to start a hosted job. It then re-runs the refused run here. `changes`, `ci-required` and the monitor itself always run on `procharts-ci`, so VM 104 must stay online in both modes. ARCHITECTURE.md §1.0 **Runner placement** has the full rules.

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

Install or update the tracked cleanup scripts on VM 104 as root, from a copy of
this directory. Wait until its current Actions job finishes first:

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

The Actions runner updates itself while its installation directory remains owned by `gha`. Apply Ubuntu security updates normally and reboot the guest when `/var/run/reboot-required` appears. The guest contains no durable application data; rebuild it from a fresh checksum-verified cloud image instead of restoring mutable CI state.

To decommission the guest, first remove `procharts-ci` from the repository Actions settings or run `config.sh remove` with a short-lived removal token. Then stop and destroy VM 104. Never delete the VM first and leave an orphaned runner registration online.
