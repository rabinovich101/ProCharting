# Plan: no ProCharting job on GitHub-hosted runners

Status: done 2026-12-07 (PR #757, merge commit 766063e7), and undone on 2026-12-30. The repository
became public, so GitHub-hosted runners are free, and every job this plan put on VM 104 is back on
`ubuntu-latest` (`docs/architecture/deploy-and-infra.md`, "Runner placement").

Correction: this plan treats the fork condition in `runs-on` as a barrier. It is not one. A fork's
pull request runs its own copy of the workflow file and can name `procharts-ci` or `procharts-vm`
itself. While the repository was private, that needed read access to it.

Goal: GitHub stops refusing ProCharting jobs for billing, the "Run failed: Report workflow
health" emails stop, and the repository spends none of the account's included Actions minutes in
normal operation.

## What was found (2026-12-07)

- Every email is `[rabinovich101/ProCharting] Run failed: Report workflow health`. The job has no
  runner and no steps. Its annotation: `The job was not started because recent account payments
  have failed or your spending limit needs to be increased. Please check the 'Billing & plans'
  section in your settings`.
- The account's included minutes for December are used. `ci-runner.yml` log, run 47848507808:
  `CI runner: self-hosted (2000 of 1000 minutes used in 2026-12; switch point is 900)`. 2,000 is
  the whole monthly allowance. `CI_GITHUB_MINUTES_QUOTA=1000` is only ProCharting's share.
- Who spent them: ProCharting's nine heavy CI jobs ran hosted on Dec 1–2 (`CI_RUNNER_MODE=auto`)
  until the monitor moved them at 900 minutes (`CI_RUNNER=self-hosted` since
  2026-12-02T15:33Z). The other private repository on the account, `rabinovich101/SaveTheCat`,
  ran 180 successful `Checks` runs on `ubuntu-latest` from Dec 1 to Dec 4 12:31Z (about 1,100
  wall-clock minutes) and has failed with the same annotation since.
- `Report workflow health` succeeded last on 2026-12-04T07:44Z and has failed on every run since
  (42 by Dec 7). No CI telemetry event has reached the health collector since Dec 4.
- In `auto` mode this repeats monthly: on the 1st the monitor moves CI back to hosted runners.
- Both self-hosted runners are online: `procharts-ci` (VM 104) and `procharts-vm` (VM 102).

Jobs that still name `ubuntu-latest`:

| Workflow / job | When | Decision |
| --- | --- | --- |
| `report-observability.yml` / `report` | after every completed workflow run | move to `procharts-ci` |
| `scanner-availability.yml` / `test` | PRs touching its paths | `procharts-ci`; forks stay hosted |
| `domain-registration.yml` / `test` | PRs touching its paths | `procharts-ci`; forks stay hosted |
| `ci.yml` nine heavy jobs | while `CI_RUNNER=github-hosted` | pin `CI_RUNNER_MODE=self-hosted` |
| `ci.yml` all jobs, fork PRs | fork PRs only | keep (this does not stop a fork from naming VM 104 itself) |
| `deploy-kubernetes.yml`, `publish-kubernetes-images.yml` | manual dispatch; no run since Nov 1 | keep: see below |

## Decisions

1. **The reporter runs on `procharts-ci`.** `workflow_run` always runs `main`'s copy of the
   workflow file and the job checks out the default branch, so no pull-request code runs in it,
   on either runner.
2. **The reporter keeps its skip** for a Scanner availability run that concluded `success` or
   `cancelled`. The reason changes: it was the billed minute; it is now a second job per tick on
   the one runner (288 a day once the dispatch timer is installed). The `if:` text does not
   change, and the test that pins it keeps passing.
3. **The two PR `test` jobs use the same expression as `ci.yml`'s `changes` job**, so a fork PR
   whose workflow file is unchanged still resolves to `ubuntu-latest`.
4. **`CI_RUNNER_MODE` becomes `self-hosted`.** A repository variable, no code change. The budget
   monitor (`ci-runner.yml`, `scripts/ci-runner-budget.mjs`) stays; `auto` is one
   `gh variable set` away. In pinned mode the script needs no usage read
   (`ci-runner-budget.mjs:85-86`, `:290`).
5. **Kubernetes publication and deployment stay GitHub-hosted.** Publication verifies provenance
   with `--deny-self-hosted-runners`; deployment writes the production kubeconfig into the job.
   Neither has run since November. They cannot start until minutes reset on 2027-01-01.
6. **Nothing is installed on a VM.** No SSH, no runner registration, no systemd unit.
7. **`rabinovich101/SaveTheCat` is not touched.** It is another repository; the owner decides.
8. **Issue #751 (VM 104 dispatch timer not installed) is not part of this.** It needs a token
   only the owner can create (`todo.md`, "Deploy, infrastructure and CI runners").

## Steps

### A. Repository variable (no PR needed; CI is already on VM 104)

- [x] `gh variable set CI_RUNNER_MODE --repo rabinovich101/ProCharting --body self-hosted`
- [x] `gh workflow run ci-runner.yml --repo rabinovich101/ProCharting`, wait for the run, then
      read its "Choose the runner" log. Expected line:
      `CI runner: self-hosted (CI_RUNNER_MODE pins self-hosted)`. `gh variable list` must show
      `CI_RUNNER=self-hosted`, `CI_RUNNER_MODE=self-hosted`.

### B. `.github/workflows/report-observability.yml`

Only comments and `runs-on` change. `on:`, `permissions:`, the `if:` expression,
`timeout-minutes: 2` and every step stay byte-identical.

- [x] Replace the comment above `if:` with:

  ```yaml
    # A healthy or superseded Scanner availability run is not reported. The VM 104 dispatch
    # timer makes about 288 of them a day, and each report would queue a second job on the one
    # runner. The health collector needs no success events from the monitor.
  ```

- [x] Replace `# Never execute code or artifacts from the triggering pull request.` and
      `runs-on: ubuntu-latest` with:

  ```yaml
    # VM 104, not a GitHub-hosted runner: GitHub refuses hosted jobs once the account's included
    # minutes are used, and this job follows every workflow run. workflow_run runs main's copy
    # of this file and Checkout selects the default branch, so no pull-request code or artifact
    # runs here.
    runs-on: procharts-ci
  ```

  The comment lines after the `if:` block must keep four-space indentation: the test's regex
  ends the condition at the first line not indented six spaces.

### C. `.github/workflows/scanner-availability.yml` and `domain-registration.yml`, job `test`

- [x] In both files replace the `test` job's `runs-on: ubuntu-latest` with (comment first):

  ```yaml
    # VM 104 for this repository's pull requests.
    runs-on: ${{ github.event_name == 'pull_request' && github.event.pull_request.head.repo.full_name != github.repository && 'ubuntu-latest' || 'procharts-ci' }}
  ```

  The expression is copied from `ci.yml:31`. Nothing else in either file changes. The `monitor`
  jobs already run on `procharts-ci`.

### D. Tests

- [x] `scripts/tests/scanner-availability-monitor.test.mjs`, test at about line 307:
  - rename to `'health reporter runs on VM 104 and skips a healthy or superseded monitor run'`;
  - replace `assert.match(reporter, /runs-on: ubuntu-latest/);` with
    `assert.match(reporter, /\n    runs-on: procharts-ci\n/);` and
    `assert.doesNotMatch(reporter, /ubuntu-latest/);`.
- [x] Same file, in the test that already reads `scanner-availability.yml` into `workflow` (it
      ends at about line 305), add:

  ```js
  assert.match(
    workflow,
    /\n  test:\n\s+if: github.event_name == 'pull_request'\n(?:\s+#.*\n)*\s+runs-on: \$\{\{ github\.event_name == 'pull_request' && github\.event\.pull_request\.head\.repo\.full_name != github\.repository && 'ubuntu-latest' \|\| 'procharts-ci' \}\}\n/,
  );
  ```

- [x] `scripts/tests/domain-registration-monitor.test.mjs`, test at about line 510: replace the
      `test:` assertion (`.../runs-on: ubuntu-latest/`) with the same regex as above, without the
      leading `\n  ` if the existing assertion has none. Rename the test only if its name states
      a runner for the unit-test job (today it does not).
- [x] Run, each file named explicitly (zsh passes an unquoted list variable as one argument):
  `node --test scripts/tests/scanner-availability-monitor.test.mjs scripts/tests/domain-registration-monitor.test.mjs`
  and `bash scripts/tests/github-runner-scanner-dispatch.test.sh` (it reads
  `scanner-availability.yml`). All must pass.
- [x] Parse the three edited workflows as YAML and confirm, per file, that only `runs-on` of the
      named job differs from `origin/main` (compare the parsed objects, not the text).
- [x] `grep -rn "ubuntu-latest" .github/workflows` must list only: `ci.yml` (11 fork-conditional
      expressions), the two new `test` expressions, `deploy-kubernetes.yml` and
      `publish-kubernetes-images.yml`.

### E. Documentation

State what is true after the change; do not narrate the session. Read each passage before
editing and change only the sentences named.

- [x] `docs/architecture/deploy-and-infra.md`
  - "Runner placement": add that `CI_RUNNER_MODE` is `self-hosted` since 2026-12-07 and why (the
    2,000 included minutes were used by 2026-12-04 by this repository's hosted CI and the
    account's other private repository; GitHub then refused every hosted job; quote the
    annotation). List what still resolves to `ubuntu-latest`: fork PRs, Deploy Kubernetes,
    Publish Kubernetes Images. State that `report-observability.yml`'s `report` job and the PR
    `test` jobs of `scanner-availability.yml` and `domain-registration.yml` run on
    `procharts-ci`, the two `test` jobs with the fork condition.
  - Lines 220–227 (the bullet starting "`report-observability.yml` starts after every monitor
    run"): the job is no longer GitHub-hosted or billed. Keep the 8,600-minute figure as the
    history of why the skip was added; give the current reason from Decision 2; "bill nothing"
    becomes "start no job".
  - "GitHub Actions runner isolation": `PROCHARTS_TELEMETRY_TOKEN` now reaches VM 104 in the
    `report` job's environment and shares the `gha` account with CI jobs, like
    `CI_RUNNER_BUDGET_TOKEN`; replace it when VM 104 is rebuilt. Say what the token permits only
    after reading `docs/architecture/observability.md` and the ingest route; do not guess.
- [x] `docs/architecture/observability.md:253-256`: the reporter's job runs on `procharts-ci`;
      "costs no hosted minutes while healthy" becomes the Decision 2 reason.
- [x] `infra/github-runner/README.md`
  - runner table, `procharts-ci` purpose: add the monitors and the workflow health reporter;
  - "Workflow routing": the same facts as "Runner placement" above, in the README's wording,
    including that `CI_RUNNER_MODE` is pinned and how to return to `auto`;
  - lines 170–172 ("skips its GitHub-hosted job ... bill about 8,600 hosted minutes a month"):
    rewrite to the current reason. The instruction to keep the skip stays.
- [x] `.agents/skills/verify-procharting/features/github-actions.md`
  - "Runner placement (GitHub-hosted until the free minutes run out)": retitle to match the
    pinned mode; add the check `gh variable list` shows `CI_RUNNER_MODE=self-hosted` and a CI
    run's jobs all report `procharts-ci`;
  - "Workflow health reporter": add to the list that `runs-on` is `procharts-ci`, and that after
    merge the `report` job's `runner_name` is `procharts-ci`. Record the run ids from step G.
  - Record the refused-job shape observed on 2026-12-07 for run 47880590721, job `report`:
    conclusion `failure`, `runner_name` empty, no steps, label `ubuntu-latest`, the annotation
    above. It was a reporter job, not a CI job; say so.
- [x] `ARCHITECTURE.md`: change only if a row's description becomes wrong. No row became wrong.
- [x] `todo.md`: append a section `# GitHub Actions: no ProCharting job on hosted runners
      (2026-12-07)` with this checklist and a `## Review`. In "Deploy, infrastructure and CI
      runners", update the open item about finding a refused hosted CI job at month-end (about
      line 841) with what was observed; leave it open if it still asks for a refused *CI* job.

### F. Pull request

- [x] One commit, branch from this worktree's branch. `git fetch origin && git merge-base
      --is-ancestor origin/main HEAD` before pushing; rebase on `origin/main` if it moved.
- [x] Open the PR. It edits `.github/workflows/**`, so `ci.yml` runs all nine heavy jobs on VM
      104, in sequence. Expect about an hour.
- [x] On the PR, the `Scanner availability` and `Domain registration` runs each have one `test`
      job. Prove both ran here:
      `gh api repos/rabinovich101/ProCharting/actions/runs/<id>/jobs --jq '.jobs[] | [.name, .runner_name, .conclusion] | @tsv'`
      must print `procharts-ci` and `success`. Done on head a4c2dcfd: runs 47887263983 (Scanner
      availability) and 47887264012 (Domain registration).
- [x] Until merge, `Report workflow health` still fails after each run: `workflow_run` uses
      `main`'s copy. That is expected and is not a reason to re-run anything.
- [x] Merge when `CI required` is green (the repository does not allow auto-merge). If the merge
      command is refused, stop and report; do not retry or work around it. Not done as written:
      the owner said "Merge now" and #757 was squash-merged at 2026-12-07T18:24:03Z while its nine
      heavy CI jobs (run 47887263992) were still queued; only the two `test` jobs had run.

### G. After merge

- [x] The push to `main` starts `CI` and `Deploy VM`. After each completes, the following
      `Report workflow health` run must conclude `success` with the `report` job on
      `procharts-ci`:
      `gh run list --workflow report-observability.yml --limit 6 --json databaseId,conclusion,createdAt`
      and the `jobs` call above. Run 47893813093 (2026-12-07T18:42:31Z, the first after the
      merge): `report`, `procharts-ci`, `success`. Run 47893834194 also succeeded.
- [x] Open that job's log: "Forward bounded workflow outcome" must not print a retry warning that
      ends in failure. The step printed `Observability: reported` and no retry.
- [x] Health collector: confirm a `ci` event dated after the merge (health API:
      `PROCHARTS_HEALTH_URL` / `PROCHARTS_HEALTH_TOKEN` in the main checkout's `.env`; read the
      memory note "Health API = door to logs" first). Record the timestamp. `ci` source: last
      event 2026-12-07T18:52:16.755Z (`workflow_completed`, revision 766063e7). The `.env` URL
      still names the old domain and fails TLS; the query went to
      `https://tradingvoo.com/api/observability`.
- [ ] A scheduled `Scanner availability` run that succeeded must still be followed by a reporter
      run whose job is `skipped`. Open: none has completed since the merge (GitHub starts 2 to 4 a
      day). The `if:` text is unchanged and its test pins it.
- [x] Delete the merged branch and its worktree. Remove any scratch files.

## Done when

- `Report workflow health` succeeds on `procharts-ci` after a run on `main`, and the collector
  shows the event.
- Both PR `test` jobs ran on `procharts-ci`.
- `CI_RUNNER_MODE=self-hosted`, `CI_RUNNER=self-hosted`.
- Docs, feature map and `todo.md` say what is true now.

## Not changed by this plan

- `SaveTheCat` `Checks` keep failing until 2027-01-01, and its own pace (about 280 minutes a day)
  would use 2,000 minutes in about a week of any month.
- The VM 104 dispatch timer (#751) is still uninstalled.
- VM 104 remains the single CI runner; a reporter job waits behind queued CI jobs.
