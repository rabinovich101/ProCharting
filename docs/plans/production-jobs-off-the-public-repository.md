# Plan: production jobs off the public repository

Status: waiting for the owner's choice between A and B. Nothing below is built.

Goal: no self-hosted runner is registered on `rabinovich101/ProCharting`. A fork's pull request can
then not reach production, whatever `runs-on` it writes.

## What has to move

| Job | Workflow | Why it needs VM 102 |
| --- | --- | --- |
| `deploy` | `deploy-vm.yml` | runs `scripts/deploy-vm.sh` against the VM's Docker, Caddy and Postgres |
| `session-guard`, `daily-tail` | `market-data-daily-tail.yml` | the refresh runs in the VM's market-data image, about 2 h 35 min |
| `rerun` | `market-data-daily-tail-retry.yml` | runs on `ubuntu-latest` already, but `workflow_run` and the re-run only work inside one repository, so it follows the refresh |

The image build stays here, on `ubuntu-latest`.

## What must stay the same

- One of deploy and refresh runs at a time. One more waits, and a newer one replaces the waiting
  one. A running one is never cancelled. Today this is the concurrency group `procharts-vm-deploy`,
  and a group covers one repository only, so deploy and refresh must move together.
- Only code on `main` reaches the VM.
- A failed deploy or refresh is visible, reported to `/admin/health`, and a refresh that failed on
  its first attempt runs once more.
- Rollback to an existing `sha-` image tag.

## Option A: a small private repository (recommended)

The runner of VM 102 is registered on a new private repository that holds only these workflows.
Nobody else can open a pull request there.

- **Deploy.** `deploy-vm.yml` keeps `build`. Its `deploy` job moves to `ubuntu-latest`: it dispatches
  the private `deploy.yml` with the commit and the image tag, waits for it, and takes over its result.
  The public run stays green or red as today, and the failure email and the health report keep working.
- **Private `deploy.yml`.** Checks that the commit is on the public `main`, checks out the public
  repository at that commit, and runs the same `scripts/deploy-vm.sh`.
- **Refresh and retry.** Both workflow files move with their text almost unchanged. They check out
  the public `main`. The session guard reads its own repository's runs, so it works there. The retry
  runs on the VM's runner: it waits through the 08:00 reboot and then re-runs the refresh.
- **Concurrency.** The private deploy and refresh share the group `procharts-vm-deploy`. The public
  Deploy VM keeps the group too, so a newer push still replaces a waiting one. If a refresh replaces a
  waiting deploy, the public run reports a cancelled deploy, as today.
- **Timer.** VM 104's daily-tail timer dispatches the private workflow instead.
- **Logs.** The deploy and refresh logs, public today, become private.

New credentials, both fine-grained and limited to the private repository with **Actions: read and
write**: one for the public `deploy` job, in a GitHub environment that only `main` can use, and one
for VM 104's timer. A leaked one can start a deploy of a commit already on `main`, or a refresh. It
cannot run other code.

Costs: GitHub announced a charge of $0.002 a minute for self-hosted runners in private repositories
in December 2025 and postponed it without a new date. The refresh runs about 3,400 minutes a month,
so that charge would be about $7 a month.

Owner steps: create the repository; give it read access to the seven private `procharting-*`
packages; create the two tokens; register VM 102's runner there; remove `procharts-vm` here.

## Option B: the VM pulls

VM 102 gets two systemd timers and no runner.

- **Deploy.** Every minute a script asks GitHub for the newest commit on `main` whose image build
  succeeded. If it is not the running one, the script checks it out and runs `scripts/deploy-vm.sh`.
- **Refresh.** A timer at 21:30 UTC on weekdays runs the refresh, and once more if it fails.
- **Concurrency.** Both take one lock file. A waiting deploy always picks the newest commit when it
  gets the lock, so nothing needs to be replaced.

GitHub can then start nothing on the VM. In return, these have to be written and kept up:

- the polling script and its tests;
- failure alerts, because no workflow run fails any more;
- log access, because logs stay in the VM's journal;
- the session guard, which reads GitHub's run list today;
- rollback, which becomes a command over SSH that also has to pause the polling.

It also needs a read-only GitHub token on the VM to pull the private images.

## Comparison

| | A: private repository | B: pull from the VM |
| --- | --- | --- |
| Fork code can reach the VM | no | no |
| Someone with the owner's GitHub account can run code on the VM | yes | yes, by pushing to `main` |
| Runner software on the VM | stays | removed |
| Logs, emails, retry, rollback button | as today | rebuilt |
| New code | small: one dispatch-and-wait step, one commit check | a deploy agent |
| Way back | register the runner here again | the same, after removing the timers |

A is recommended because it closes the same hole and keeps the parts that are already proven: the
group, the guard, the retry and the release script.

## Steps for A

Every step on GitHub's settings or on a VM is the owner's, or needs the owner's yes.

1. Private repository with `deploy.yml`, the refresh and the retry, and package read access. Nothing
   triggers it yet.
2. Register a second runner of VM 102 on it, beside the current one. Prove it with a job that only
   reads: `docker ps`, a pull of the running tag, a checkout of the public `main`.
3. Pull request here: `deploy` dispatches and waits; the refresh and retry files go; the tests that
   read them move; `scripts/tests/workflow-runners.test.mjs` allows no self-hosted job. Merge it
   outside 21:30-00:10 UTC. While both repositories can start jobs, the shared group does not
   protect the VM, so first check that no refresh is running here.
4. Its own merge is the first deploy through the private repository. Check the release, then the
   rollback path with the tag that is already running.
5. Point VM 104's timer at the private workflow and check the next 21:30 UTC run and the health page.
6. Remove `procharts-vm` from this repository. `gh api repos/rabinovich101/ProCharting/actions/runners`
   must list no runner.
