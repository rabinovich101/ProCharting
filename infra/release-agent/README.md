# Release agent (VM 102)

VM 102 fetches its own releases. Every minute `procharts-release.timer` runs `release-agent.mjs`,
which does at most one of two things:

1. **Release.** The newest commit on `main` with a complete build, if it is newer than the live one. It checks that commit out in `~/procharts-release/checkout` and runs its
   `scripts/deploy-vm.sh`, for at most 30 minutes.
2. **Nightly refresh.** `services/market-data/scripts/refresh-daily-tail.sh` from `main`, due from
   21:30 UTC on weekdays, for at most 6 hours.

State: the timer is **not enabled yet**. Until the switch, GitHub Actions still deploys and refreshes
([plan](../../docs/plans/production-jobs-off-the-public-repository.md)).

- **Never at the same time.** A run holds one lock (`~/procharts-release/lock`) from its first to its
  last step, also when it was started by hand. A release or refresh that outlives a killed agent still
  holds it. A second run does nothing and exits with 75. A deploy that waited for a refresh picks the
  newest commit when its turn comes.
- **A complete build** has a release record: `deploy-vm.yml`'s last build step writes
  `procharting-release:sha-<commit>`, which names the digest of all seven images. A release starts only
  if every tag has its recorded digest at that moment. That refuses a build that is unfinished or
  failed, but it is a check and not a guarantee: see "Known limits".
- **What is live** is what the serving app answers on `127.0.0.1:3000/api/health`, which is built into
  its image. While the app is down, it is the release label of its container, if there is exactly one.
  `~/.procharts/release` is never used, because it can be old. If the live release is not certain, or
  `main` has never pointed at it, only `production-pin` is released.
- **Its checkout** is a clone the agent made and marked. Any other folder at
  `~/procharts-release/checkout` is an error, and nothing in it is changed.
- **Which commits count:** the first-parent history of `main`, so not the commits a merge brought in.
  The search goes back to the live commit, over at most 100 commits; more is an error.
- **A failed release**, including one that could not start, is tried again only after a newer commit is
  built, or after `retry`. Nothing older is released in its place. One that a reboot interrupted is tried once more by itself; a second
  interruption counts as a failure. `deploy-vm.sh` restores the previous release.
- **After a reboot** a release waits until the database and the lake are healthy, for 20 minutes at most.
- **A failed refresh**, or one a reboot interrupted, runs once more. While the New York session is
  open it covers the settled sessions only, so no forming daily bar is stored.
- **Reports.** Every result goes to `/admin/health` ("CI and deployments"). A failure is also mailed to
  `RELEASE_AGENT_ALERT_EMAIL`, with the Resend settings of the alerts service in `app.env`. There is
  one email per failed release and per failed refresh attempt, and one when it could not decide on a
  release for 15 minutes, for example because the registry token expired. An email that cannot be sent
  is tried again every 5 minutes for 24 hours.
- **What it trusts.** Commits of `main`, and images only the repository's own workflows can push. A
  fork can change neither, and GitHub cannot start anything on the VM.

## Commands

On the VM, as `ooo`:

```bash
procharts-release status     # the live release and what the next run would do; changes nothing
procharts-release check      # whether everything a run needs works; sends nothing
procharts-release retry      # try a failed release again
procharts-release refresh    # run the refresh now, even if tonight's succeeded
journalctl -u procharts-release.service -n 100
```

## Roll back

Create a branch named `production-pin` at an older commit of `main`. It works from any machine:

```bash
gh api repos/rabinovich101/ProCharting/git/refs -f ref=refs/heads/production-pin -f sha=<full commit>
```

It also works when the live release is not certain. The VM starts the rollback within about two
minutes. It uses that commit's images with `main`'s
scripts and pending migrations, and stays there whatever is pushed to `main`. A running refresh is
ended and runs again afterwards; a running release finishes first, within 30 minutes. Delete the branch to go back to the newest
commit:

```bash
gh api -X DELETE repos/rabinovich101/ProCharting/git/refs/heads/production-pin
```

Use `production-pin`, not `scripts/rollback-vm.sh`. That script can overlap the agent. If it has to be
used, stop the agent first with `sudo systemctl stop procharts-release.timer procharts-release.service`.
After the timer is started again, the agent leaves the release that was replaced by hand alone and
continues with the next commit.

A pin releases nothing, fails the service and is mailed after 15 minutes when its commit was never the
tip of `main`, or has no complete build. Commits from before release records are the one exception: they
need the five images `deploy-vm.sh` cannot do without, and may lack `alerts` and `observability`. A pin
that git cannot read is an error, never "no pin".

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

6. Run the check with the service's own user and settings. Every line must say `ok`:

   ```bash
   sudo systemd-run --quiet --wait --pipe -p User=ooo -p EnvironmentFile=-/etc/procharts/release-agent.env /usr/local/bin/procharts-release check
   ```

   It reads a private image and the live release's record, and starts, changes and sends nothing. The
   failure email itself is not tried.

## Known limits

- **The images are checked and then pulled by tag, not by digest.** A tag can change in between: when
  the same commit is built again, or an image is pushed by hand. The release can then hold images that
  were never checked, or a mix of two builds. Production is not switched to the agent before
  `deploy-vm.sh` pulls the digests from the record
  ([plan](../../docs/plans/production-jobs-off-the-public-repository.md), step 3).
- The email and the health report need the internet. If the disk is full, the agent cannot note that it
  sent an alert, and sends none.
