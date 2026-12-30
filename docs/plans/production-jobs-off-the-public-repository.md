# Plan: production jobs off the public repository

Status: the owner chose the pull on 2026-12-30: VM 102 fetches its own releases. The agent is built
(`infra/release-agent/`). It is not installed on the VM, and production has not been switched.

Goal: no self-hosted runner is registered on `rabinovich101/ProCharting`. A fork's pull request can
then not reach production, whatever `runs-on` it writes.

Not chosen: a small private repository that keeps the runner. It would have kept the Actions logs and
emails, and left runner software and a way to start jobs on the VM.

## How it works after the switch

| Today | After |
| --- | --- |
| `deploy` job on `procharts-vm` | the agent releases the newest built commit within about a minute |
| `market-data-daily-tail.yml` and its retry | the agent runs the refresh from 21:30 UTC, and once more after a failure |
| concurrency group `procharts-vm-deploy` | one lock that every run holds |
| `deploy` needs a successful `build` job | the release record that a complete build writes last |
| a newer run replaces the waiting one | the newest built commit is picked when the deploy starts; a refresh is never dropped |
| Run workflow with an image tag | the branch `production-pin` at the commit to go back to |
| `/admin/health` through `report-observability.yml` | the agent reports there itself |
| GitHub's "Run failed" email | an email from the agent, and a red Deploy VM run when the site does not reach the commit |
| logs in Actions, public | `journalctl -u procharts-release.service`, private |

The logs and the commands need SSH, which reaches the VM only from the home network. A rollback and a
new release do not. A rollback ends a running refresh, so it does not wait for it.

## Steps

1. **This change.** The agent, the refresh script, a release record at the end of every build, tests
   and docs. Merging it deploys as usual. It does not install or enable the agent.
2. **Owner: install it on VM 102** (`infra/release-agent/README.md`, "Install or update"). The timer
   stays off. Its step 6, `procharts-release check`, must say `ok` on every line. That includes the live
   release's record: the record step may fail without failing the build today, so a green Deploy VM run
   is no proof of it. Do not go on without it.
3. **The switch, a second pull request:**
   - `deploy-vm.yml`: the `deploy` job becomes a check on `ubuntu-latest` that waits until
     `https://tradingvoo.com/api/health` shows this commit or a newer one, and fails otherwise. The
     `image_tag` input goes. The record step loses `continue-on-error`, so a build without a record fails.
   - `market-data-daily-tail.yml`, its retry and the GitHub half of the session guard go, with their
     tests. VM 104's daily-tail timer goes; the scanner timer stays.
   - `workflow-runners.test.mjs` allows no self-hosted job.
   - `scripts/deploy-vm.sh`'s recovery message and "Recovery and rollback" in `deploy-and-infra.md`
     name `production-pin` instead of `scripts/rollback-vm.sh`.
4. **Merge it on a weekday between 02:00 and 20:00 UTC**, with no refresh or deploy running. Its own
   push deploys nothing, because the `deploy` job is gone.
5. **Owner: enable the timer**, `sudo systemctl enable --now procharts-release.timer`. The agent
   releases the switch commit within minutes, and the waiting Deploy VM run turns green.
6. **Check that evening:** the refresh starts at 21:30 UTC, `/admin/health` shows its success, and the
   scanner is on the new session the next morning. Try a rollback with `production-pin` at the commit
   before, then delete the branch.
7. **Owner: unregister `procharts-vm`** and remove its service from the VM.
   `gh api repos/rabinovich101/ProCharting/actions/runners` must then list no runner.

Way back until step 7: `sudo systemctl disable --now procharts-release.timer`, then revert the switch.
Never have both on: nothing would keep an Actions deploy and the agent apart.
