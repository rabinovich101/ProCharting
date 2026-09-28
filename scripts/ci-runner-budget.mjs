#!/usr/bin/env node
// Chooses where ci.yml's heavy jobs run: GitHub-hosted runners while the account's included
// Actions minutes last, VM 104 (`procharts-ci`) once they are nearly used up or GitHub refuses
// to start a hosted job. The choice is written to the CI_RUNNER repository variable, which the
// heavy jobs read in `runs-on`. Runs from .github/workflows/ci-runner.yml on VM 104 only.
import { appendFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

export const githubHostedRunner = 'github-hosted';
export const selfHostedRunner = 'self-hosted';
const runnerModes = new Set(['auto', githubHostedRunner, selfHostedRunner]);
const defaultQuotaMinutes = 1000;
const defaultReserveMinutes = 100;
// A run is re-run at most twice by this monitor, so a job GitHub keeps refusing cannot loop.
const maxRerunAttempt = 2;
const refusedRunWindowMs = 24 * 60 * 60 * 1000;
const billingRefusalPattern = /spending limit|account payments|billing|budget/i;
const manualFallbackHint =
  'run `gh variable set CI_RUNNER --body self-hosted` and replace CI_RUNNER_BUDGET_TOKEN';

class GitHubApiError extends Error {
  constructor(method, path, status, body) {
    super(`${method} ${path} returned HTTP ${status}: ${body}`);
    this.status = status;
  }
}

/** Returns the UTC calendar month as `YYYY-MM`; included minutes reset on the 1st. */
export function formatUtcMonth(date) {
  return date.toISOString().slice(0, 7);
}

/**
 * Sums the account's Actions minutes from the billing usage summary.
 * @throws when the payload has no usage list, so a changed schema never reads as zero usage.
 */
export function summarizeActionsMinutes(summary) {
  if (!Array.isArray(summary?.usageItems)) {
    throw new Error('billing usage summary has no usageItems list');
  }
  let usedMinutes = 0;
  let paidAmount = 0;
  for (const item of summary.usageItems) {
    if (String(item.product).toLowerCase() !== 'actions') continue;
    if (String(item.unitType).toLowerCase() !== 'minutes') continue;
    usedMinutes += Number(item.grossQuantity) || 0;
    paidAmount += Number(item.netAmount) || 0;
  }
  return { usedMinutes, paidAmount };
}

/** A hosted job that never got a runner or ran a single step. */
export function isUnstartedHostedJob(job) {
  return (
    !job.runner_name &&
    (job.steps?.length ?? 0) === 0 &&
    (job.labels ?? []).includes('ubuntu-latest')
  );
}

/**
 * Whether GitHub refused to start a hosted job because the account is out of included minutes
 * and paid usage is blocked. Such a job fails without a runner or a step. A cancelled unstarted
 * job counts only when its annotation names billing: GitHub cancels jobs it cannot place on a
 * hosted runner during an outage ("not acquired by Runner of type hosted"), and those must not
 * pin VM 104 for the month.
 */
export function isRefusedHostedJob(job, annotationText) {
  if (!isUnstartedHostedJob(job)) return false;
  if (job.conclusion === 'failure') return true;
  return job.conclusion === 'cancelled' && billingRefusalPattern.test(annotationText);
}

/** Pure placement decision; every path that cannot prove minutes remain picks VM 104. */
export function chooseRunner({
  mode,
  month,
  exhaustedMonth,
  refusedJobCount,
  usage,
  usageError,
  quotaMinutes,
  reserveMinutes,
}) {
  if (mode === githubHostedRunner || mode === selfHostedRunner) {
    return { runner: mode, exhaustedMonth, reason: `CI_RUNNER_MODE pins ${mode}` };
  }
  if (refusedJobCount > 0) {
    return {
      runner: selfHostedRunner,
      exhaustedMonth: month,
      reason: `GitHub refused to start ${refusedJobCount} hosted job(s) in ${month}`,
    };
  }
  if (exhaustedMonth === month) {
    return {
      runner: selfHostedRunner,
      exhaustedMonth,
      reason: `GitHub minutes ran out earlier in ${month}`,
    };
  }
  if (usageError) {
    return { runner: selfHostedRunner, exhaustedMonth, reason: `usage unavailable: ${usageError}` };
  }
  if (usage.paidAmount > 0) {
    return {
      runner: selfHostedRunner,
      exhaustedMonth: month,
      reason: `paid Actions usage in ${month}: $${usage.paidAmount.toFixed(2)}`,
    };
  }
  const switchAtMinutes = quotaMinutes - reserveMinutes;
  const usedText = `${Math.round(usage.usedMinutes)} of ${quotaMinutes} minutes used in ${month}`;
  if (usage.usedMinutes >= switchAtMinutes) {
    return {
      runner: selfHostedRunner,
      exhaustedMonth,
      reason: `${usedText}; switch point is ${switchAtMinutes}`,
    };
  }
  return {
    runner: githubHostedRunner,
    exhaustedMonth,
    reason: `${usedText}; switch point is ${switchAtMinutes}`,
  };
}

function parseMinutes(value, fallback) {
  if (value === undefined || value.trim() === '') return fallback;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 0) {
    throw new Error(`expected a whole number of minutes, got "${value}"`);
  }
  return parsed;
}

/** Keeps text from GitHub on one log line, so it cannot start a workflow command. */
function toLogLine(text) {
  return String(text).replace(/[\r\n]+/g, ' ');
}

function createGitHubClient(fetchImpl, apiUrl) {
  return async function requestGitHub(token, method, path, body) {
    const response = await fetchImpl(`${apiUrl}${path}`, {
      method,
      headers: {
        accept: 'application/vnd.github+json',
        authorization: `Bearer ${token}`,
        'x-github-api-version': '2022-11-28',
        ...(body ? { 'content-type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    const text = await response.text();
    if (!response.ok) throw new GitHubApiError(method, path, response.status, text.slice(0, 300));
    return text ? JSON.parse(text) : null;
  };
}

/**
 * Lists recent CI runs whose latest attempt has hosted jobs GitHub refused to start, marking
 * which ones are the newest run of their concurrency group and therefore safe to re-run.
 */
async function findRefusedRuns({ requestGitHub, token, repository, now, log }) {
  const since = new Date(now.getTime() - refusedRunWindowMs).toISOString();
  const query = new URLSearchParams({ created: `>=${since}`, per_page: '100' });
  const { workflow_runs: runs } = await requestGitHub(
    token,
    'GET',
    `/repos/${repository}/actions/workflows/ci.yml/runs?${query}`,
  );
  const newestRunByGroup = new Map();
  for (const run of runs) {
    // ci.yml's concurrency group is the ref, which is one per event and branch here.
    const group = `${run.event}:${run.head_branch}`;
    if (!newestRunByGroup.has(group)) newestRunByGroup.set(group, run.id);
  }

  const refusedRuns = [];
  for (const run of runs) {
    if (run.status !== 'completed' || run.conclusion !== 'failure') continue;
    const { jobs } = await requestGitHub(
      token,
      'GET',
      `/repos/${repository}/actions/runs/${run.id}/attempts/${run.run_attempt}/jobs?per_page=100`,
    );
    const refusedJobs = [];
    for (const job of jobs.filter(isUnstartedHostedJob)) {
      // A job's id is also its check-run id.
      const annotations = await requestGitHub(
        token,
        'GET',
        `/repos/${repository}/check-runs/${job.id}/annotations`,
      ).catch(() => []);
      const annotationText = annotations.map((annotation) => annotation.message).join(' | ');
      const refused = isRefusedHostedJob(job, annotationText);
      log(
        toLogLine(
          `Run ${run.id} attempt ${run.run_attempt}: "${job.name}" never started ` +
            `(${job.conclusion}, ${refused ? 'refused' : 'not a refusal'}). ${annotationText}`,
        ),
      );
      if (refused) refusedJobs.push(job);
    }
    if (refusedJobs.length === 0) continue;
    refusedRuns.push({
      run,
      refusedJobs,
      isNewestInGroup: newestRunByGroup.get(`${run.event}:${run.head_branch}`) === run.id,
      isFork: run.head_repository?.full_name !== repository,
    });
  }
  return refusedRuns;
}

async function setRepositoryVariable({ requestGitHub, token, repository, name, value }) {
  try {
    await requestGitHub(token, 'PATCH', `/repos/${repository}/actions/variables/${name}`, {
      name,
      value,
    });
  } catch (error) {
    if (error.status !== 404) throw error;
    await requestGitHub(token, 'POST', `/repos/${repository}/actions/variables`, { name, value });
  }
}

/**
 * Reads usage and refused jobs, writes CI_RUNNER (and CI_RUNNER_EXHAUSTED_MONTH), and re-runs
 * refused CI runs once they can start.
 * @returns {{ decision: object, failed: boolean, reruns: number[] }}
 */
export async function runMonitor({ env, fetchImpl = fetch, now = new Date(), log = console.log }) {
  const repository = env.GITHUB_REPOSITORY;
  if (!repository) throw new Error('GITHUB_REPOSITORY is required');
  const owner = env.GITHUB_REPOSITORY_OWNER || repository.split('/')[0];
  const requestGitHub = createGitHubClient(
    fetchImpl,
    env.GITHUB_API_URL || 'https://api.github.com',
  );
  const budgetToken = env.CI_RUNNER_BUDGET_TOKEN || '';
  const actionsToken = env.GITHUB_TOKEN || '';
  const month = formatUtcMonth(now);
  const storedRunner = env.CI_RUNNER || '';
  const storedExhaustedMonth = env.CI_RUNNER_EXHAUSTED_MONTH || '';
  let failed = false;
  const reportError = (message) => {
    failed = true;
    log(`::error::${toLogLine(message)}`);
  };

  let mode = (env.CI_RUNNER_MODE || 'auto').trim();
  let quotaMinutes = defaultQuotaMinutes;
  let reserveMinutes = defaultReserveMinutes;
  try {
    quotaMinutes = parseMinutes(env.CI_GITHUB_MINUTES_QUOTA, defaultQuotaMinutes);
    reserveMinutes = parseMinutes(env.CI_GITHUB_MINUTES_RESERVE, defaultReserveMinutes);
  } catch (error) {
    reportError(`CI_GITHUB_MINUTES_QUOTA/RESERVE: ${error.message}; staying on VM 104`);
    mode = selfHostedRunner;
  }
  if (!runnerModes.has(mode)) {
    reportError(`CI_RUNNER_MODE must be auto, github-hosted or self-hosted, not "${mode}"`);
    mode = selfHostedRunner;
  }

  let refusedRuns = [];
  if (actionsToken) {
    try {
      refusedRuns = await findRefusedRuns({
        requestGitHub,
        token: actionsToken,
        repository,
        now,
        log,
      });
    } catch (error) {
      reportError(`Could not scan recent CI runs for refused jobs: ${error.message}`);
    }
  } else {
    log('::warning::GITHUB_TOKEN is not set; skipping the scan for jobs GitHub refused to start');
  }
  const isFromEarlierMonth = (run) => formatUtcMonth(new Date(run.created_at)) !== month;
  const refusedJobCount = refusedRuns
    .filter(({ run }) => !isFromEarlierMonth(run))
    .reduce((count, { refusedJobs }) => count + refusedJobs.length, 0);

  let usage = null;
  let usageError = null;
  if (mode === 'auto' && refusedJobCount === 0 && storedExhaustedMonth !== month) {
    if (!budgetToken) {
      usageError = 'CI_RUNNER_BUDGET_TOKEN is not set';
    } else {
      const [year, monthNumber] = month.split('-').map(Number);
      try {
        usage = summarizeActionsMinutes(
          await requestGitHub(
            budgetToken,
            'GET',
            `/users/${owner}/settings/billing/usage/summary?year=${year}&month=${monthNumber}`,
          ),
        );
      } catch (error) {
        usageError = error.message;
        reportError(`Could not read Actions usage: ${usageError}`);
      }
    }
  }

  const decision = chooseRunner({
    mode,
    month,
    exhaustedMonth: storedExhaustedMonth,
    refusedJobCount,
    usage,
    usageError,
    quotaMinutes,
    reserveMinutes,
  });
  log(`CI runner: ${decision.runner} (${decision.reason})`);

  const variableWrites = [];
  if (storedRunner !== decision.runner) variableWrites.push(['CI_RUNNER', decision.runner]);
  if (decision.exhaustedMonth && decision.exhaustedMonth !== storedExhaustedMonth) {
    variableWrites.push(['CI_RUNNER_EXHAUSTED_MONTH', decision.exhaustedMonth]);
  }
  // ci.yml sends every value other than github-hosted to VM 104, unset included.
  let effectiveRunner = storedRunner === githubHostedRunner ? githubHostedRunner : selfHostedRunner;
  // The budget token is the only credential that can write repository variables; without a
  // working one, CI stays wherever CI_RUNNER already sends it.
  const strandedHint = effectiveRunner === githubHostedRunner ? `; ${manualFallbackHint}` : '';
  if (variableWrites.length > 0 && !budgetToken) {
    if (effectiveRunner !== decision.runner) {
      reportError(
        `CI_RUNNER_BUDGET_TOKEN is not set, so CI cannot move to ${decision.runner}${strandedHint}`,
      );
    } else {
      log('::warning::CI_RUNNER_BUDGET_TOKEN is not set; CI stays on VM 104');
    }
  } else {
    for (const [name, value] of variableWrites) {
      try {
        await setRepositoryVariable({ requestGitHub, token: budgetToken, repository, name, value });
        log(`Set ${name}=${value}`);
        if (name === 'CI_RUNNER') effectiveRunner = decision.runner;
      } catch (error) {
        const hint = name === 'CI_RUNNER' ? strandedHint : '';
        reportError(`Could not set ${name}: ${error.message}${hint}`);
      }
    }
  }

  const reruns = [];
  for (const { run, isNewestInGroup, isFork } of refusedRuns) {
    // A run refused under last month's minutes can start on either side now; one refused this
    // month would only be refused again unless CI is on VM 104.
    if (effectiveRunner !== selfHostedRunner && !isFromEarlierMonth(run)) continue;
    // A superseded run would cancel its replacement through ci.yml's concurrency group, and a
    // fork's jobs always resolve to ubuntu-latest, so neither is re-run.
    if (!isNewestInGroup || isFork || run.run_attempt > maxRerunAttempt) continue;
    try {
      await requestGitHub(
        actionsToken,
        'POST',
        `/repos/${repository}/actions/runs/${run.id}/rerun-failed-jobs`,
      );
      reruns.push(run.id);
      log(`Re-ran the failed jobs of run ${run.id}`);
    } catch (error) {
      reportError(`Could not re-run run ${run.id}: ${error.message}`);
    }
  }

  if (env.GITHUB_STEP_SUMMARY) {
    await appendFile(
      env.GITHUB_STEP_SUMMARY,
      [
        '### CI runner',
        '',
        `- Mode: \`${mode}\``,
        `- Runner: \`${decision.runner}\``,
        `- Reason: ${decision.reason}`,
        `- Re-ran: ${reruns.length > 0 ? reruns.join(', ') : 'none'}`,
        '',
      ].join('\n'),
    );
  }
  return { decision, failed, reruns };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const { failed } = await runMonitor({ env: process.env });
  if (failed) process.exitCode = 1;
}
