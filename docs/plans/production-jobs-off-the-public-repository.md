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

- One of deploy and refresh runs at a time, and a running one is never cancelled. Today this is the
  concurrency group `procharts-vm-deploy`. A group covers one repository only, so deploy and refresh
  must move together, into one queue.
- When several deploys wait, the newest commit wins and the older ones are not released after it.
  Today a newer run replaces the waiting one, which also means that a refresh can cancel a waiting
  deploy and a deploy can cancel a waiting refresh.
- Only code on `main` reaches the VM.
- A failed deploy or refresh is visible, reported to `/admin/health`, and a refresh that failed on
  its first attempt runs once more.
- Rollback to an existing `sha-` image tag.

## Option A: a small private repository (recommended)

The runner of VM 102 is registered on a new private repository that holds only these workflows.
Nobody else can open a pull request there.

- **Deploy.** `deploy-vm.yml` keeps `build`. Its `deploy` job moves to `ubuntu-latest`: it dispatches
  the private `deploy.yml` with the commit, or with the image tag of a rollback, and waits for that
  run.
- **Private `deploy.yml`.** Picks the commit to release (below), checks that it is on the public
  `main`, checks out the public repository at it, and runs the same `scripts/deploy-vm.sh`.
- **One queue, in the private repository only.** The private deploy and refresh share the group
  `procharts-vm-deploy` with `queue: max` and no `cancel-in-progress`. Runs then wait in order (up to
  100) and none replaces another, so a refresh is never lost to a deploy or the reverse.
- **No group around the public `deploy` job.** A caller that waits inside a public group would hold
  back the next push, and both releases would run one after the other. The workflow-level group goes.
  `build` gets a job-level group of its own, so images are still built one push at a time.
- **The newest deploy wins when it starts, not when it is queued.** An automatic deploy that reaches
  the front of the queue looks up the newest commit on `main` whose `Build and push images` job
  succeeded and releases that one. If that commit is already live, it ends without a release. A
  rollback names its tag and releases exactly that.

  Example: a refresh runs, push A is waiting, push B builds and queues behind it. When the refresh
  ends, A's run releases B. B's run then finds B live and ends. A alone is never released.
- **Result of the public run.** Green when the private run ended with that commit or a newer one live,
  red when it failed. A hosted job ends after 6 hours. A deploy that waits longer than that behind a
  refresh still runs, but its public run ends red.
- **Refresh and retry.** Both workflow files move with their text almost unchanged. They check out
  the public `main`. The session guard reads its own repository's runs, so it works there. The retry
  runs on the VM's runner: it waits through the 08:00 reboot and then re-runs the refresh.
- **Health report of the refresh.** `workflow_run` events stay inside one repository, so the public
  `report-observability.yml` stops seeing Maintain Daily Market Data. The private repository gets its
  own reporter for that workflow. It checks out the public `main` and runs the same
  `scripts/report-observability.mjs`, without `WORKFLOW_SHA`, which would be a commit of the private
  repository. It does not report deploys: the public Deploy VM run is still reported here. It runs on
  the VM's runner, outside the group. The receiving `/api/telemetry` is on the same VM, so a hosted
  job could not deliver during an outage either, and it could be refused when the account's included
  minutes are used up, as in December 2026.
- **Timer.** VM 104's daily-tail timer dispatches the private workflow instead, with its own token.
  `infra/github-runner/scanner-dispatch.sh` names this repository today and has to learn the other.
- **Logs.** The deploy and refresh logs, public today, become private.

New credentials, both fine-grained and limited to the private repository with **Actions: read and
write**: one for the public `deploy` job, in a GitHub environment that only `main` can use, and one
for VM 104's timer. A leaked one can start a deploy of a commit already on `main`, or a refresh. It
cannot run other code. The private repository also needs the secret `PROCHARTS_TELEMETRY_TOKEN` and
the variable `PROCHARTS_TELEMETRY_URL` for its reporter.

Costs: GitHub announced a charge of $0.002 a minute for self-hosted runners in private repositories
in December 2025 and postponed it without a new date. The refresh runs about 3,400 minutes a month,
so that charge would be about $7 a month.

Owner steps: create the repository; give it read access to the seven private `procharting-*`
packages; create the two tokens; set the telemetry secret and variable; register VM 102's runner
there; remove `procharts-vm` here.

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
| New code | a dispatch-and-wait step, a commit check, the newest-commit lookup, a reporter | a deploy agent |
| Way back | register the runner here again | the same, after removing the timers |

A is recommended because it closes the same hole and keeps the parts that are already proven: the
group, the guard, the retry and the release script.

## Steps for A

Every step on GitHub's settings or on a VM is the owner's, or needs the owner's yes.

1. Private repository with `deploy.yml`, the refresh, the retry and the reporter, and package read
   access. The refresh has no schedule yet, so nothing starts by itself.
2. Register a second runner of VM 102 on it, beside the current one. Prove it with a job that only
   reads: `docker ps`, a pull of the running tag, a checkout of the public `main`.
3. Prove the health report with a failed refresh. Dispatch the private refresh from a test branch:
   `Require main` refuses it before anything touches the VM, and the run ends `failure`. `/admin/health`
   must then show an error entry under "CI and deployments" with workflow `market-data` and that run's
   id, and a second one for the retry's attempt. Checked locally on 2026-12-30 with the real reporter,
   event parser, forwarder and collector: a failed run without a commit arrives as that error entry.
4. Prove the queue with two private test runs in the group that only sleep, and a third behind them:
   all three must run, in order.
5. Pull request here: `deploy` dispatches and waits; the refresh and retry files go, and
   `report-observability.yml` stops naming the refresh; the tests that read them move;
   `scripts/tests/workflow-runners.test.mjs` allows no self-hosted job. Merge it outside
   21:30-00:10 UTC. While both repositories can start jobs, the shared group does not
   protect the VM, so first check that no refresh is running here.
6. Its own merge is the first deploy through the private repository. Check the release, then the
   rollback path with the tag that is already running.
7. The same day, before 21:30 UTC: add the refresh's schedule and point VM 104's timer at the private
   workflow, or that night has no refresh. Check the 21:30 UTC run, and its `success` entry on the health page.
8. Remove `procharts-vm` from this repository. `gh api repos/rabinovich101/ProCharting/actions/runners`
   must list no runner.
