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

`procharts-ci-cleanup.timer` runs daily. It defers while `Runner.Worker` is active, prunes Docker objects older than seven days, clears stale runner temporary files, and caps journal storage. Check it with:

```bash
systemctl list-timers procharts-ci-cleanup.timer
sudo systemctl start procharts-ci-cleanup.service
df -h /
docker system df
```

The Actions runner updates itself while its installation directory remains owned by `gha`. Apply Ubuntu security updates normally and reboot the guest when `/var/run/reboot-required` appears. The guest contains no durable application data; rebuild it from a fresh checksum-verified cloud image instead of restoring mutable CI state.

To decommission the guest, first remove `procharts-ci` from the repository Actions settings or run `config.sh remove` with a short-lived removal token. Then stop and destroy VM 104. Never delete the VM first and leave an orphaned runner registration online.
