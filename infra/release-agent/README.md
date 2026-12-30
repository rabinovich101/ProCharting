# Release agent (VM 102)

VM 102 fetches its own releases. Every minute `procharts-release.timer` runs `release-agent.mjs`,
which does at most one of two things:

1. **Release.** The newest commit on `main` whose seven images are all in GHCR, if it is newer than
   the live one. It checks that commit out in `~/procharts-release/checkout` and runs its
   `scripts/deploy-vm.sh`, for at most 30 minutes.
2. **Nightly refresh.** `services/market-data/scripts/refresh-daily-tail.sh` from `main`, due from
   21:30 UTC on weekdays, for at most 6 hours.

State: the timer is **not enabled yet**. Until the switch, GitHub Actions still deploys and refreshes
([plan](../../docs/plans/production-jobs-off-the-public-repository.md)).

- **Never at the same time.** Both run in one systemd oneshot service, which never runs twice at once.
  A deploy that waited for a refresh picks the newest commit when its turn comes.
- **A failed release**, including one that could not start, is tried again only after a newer commit is
  built, or after `retry`. One that a reboot interrupted is tried once more by itself; a second
  interruption counts as a failure. `deploy-vm.sh` restores the previous release.
- **A failed refresh**, or one a reboot interrupted, runs once more. While the New York session is
  open it covers the settled sessions only, so no forming daily bar is stored.
- **Reports.** Every result goes to `/admin/health` ("CI and deployments"). A failure is also mailed to
  `RELEASE_AGENT_ALERT_EMAIL`, with the Resend settings of the alerts service in `app.env`. There is
  one email per failed release and per failed refresh attempt, and one when GitHub or the registry
  could not be read for 15 minutes, for example because the registry token expired.
- **What it trusts.** Commits on `main`, and images only the repository's own workflows can push. A
  fork can change neither, and GitHub cannot start anything on the VM.

## Commands

On the VM, as `ooo`:

```bash
procharts-release status     # the live release and what the next run would do; changes nothing
procharts-release retry      # try a failed release again
procharts-release refresh    # run the refresh now, even if tonight's succeeded
journalctl -u procharts-release.service -n 100
```

## Roll back

Create a branch named `production-pin` at an older commit of `main`. It works from any machine:

```bash
gh api repos/rabinovich101/ProCharting/git/refs -f ref=refs/heads/production-pin -f sha=<full commit>
```

The VM releases that commit's images within about a minute, with `main`'s scripts and pending
migrations, and stays there whatever is pushed to `main`. Delete the branch to go back to the newest
commit:

```bash
gh api -X DELETE repos/rabinovich101/ProCharting/git/refs/heads/production-pin
```

A pin to a commit that is not on `main` releases nothing, fails the service, and is mailed after 15
minutes.

## Install or update (owner)

The agent runs from a root-owned copy, so a release cannot change it. Repeat steps 1 and 2 after a
change to this directory, `scripts/market-data-daily-tail-guard.mjs` or
`scripts/report-observability.mjs`.

1. On the workstation, in the main checkout:

   ```bash
   git fetch origin && git archive origin/main infra/release-agent scripts/market-data-daily-tail-guard.mjs scripts/report-observability.mjs | ssh procharts 'rm -rf release-agent-install && mkdir release-agent-install && tar -x -C release-agent-install'
   ```

2. On the VM. The installer does not enable the timer:

   ```bash
   sudo bash release-agent-install/infra/release-agent/install-release-agent.sh && rm -rf release-agent-install
   ```

3. First time only: let it read the images. They are private, and GHCR accepts only a **classic**
   token: GitHub -> **Settings** -> **Developer settings** -> **Tokens (classic)**, scope
   `read:packages` and nothing else. Paste it at the password prompt:

   ```bash
   DOCKER_CONFIG=~/procharts-release/docker docker login ghcr.io -u rabinovich101
   ```

4. First time only: the address for failure emails.

   ```bash
   read -rp 'Email: ' address && printf 'RELEASE_AGENT_ALERT_EMAIL=%s\n' "$address" | sudo install -m 0644 /dev/stdin /etc/procharts/release-agent.env
   ```

5. First time only: a deploy started by the Actions runner also gets the variables in the runner's
   `.env`. List their names. Any `PROCHARTS_*` one belongs in `/etc/procharts/release-agent.env` too:

   ```bash
   cut -d= -f1 ~/actions-runner/procharting/.env
   ```

6. `procharts-release status` must name the live commit and end without an error.
