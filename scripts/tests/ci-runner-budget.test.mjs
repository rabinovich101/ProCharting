import assert from 'node:assert/strict';
import test from 'node:test';

import {
  chooseRunner,
  isRefusedHostedJob,
  runMonitor,
  summarizeActionsMinutes,
} from '../ci-runner-budget.mjs';

const repository = 'owner/repo';
const defaultNow = new Date('2026-09-28T12:00:00Z');
const baseEnv = {
  GITHUB_REPOSITORY: repository,
  GITHUB_REPOSITORY_OWNER: 'owner',
  GITHUB_TOKEN: 'actions-token',
  CI_RUNNER_BUDGET_TOKEN: 'budget-token',
  CI_GITHUB_MINUTES_QUOTA: '1000',
  CI_GITHUB_MINUTES_RESERVE: '100',
};
const spendingLimitMessage =
  "The job was not started because recent account payments have failed or your spending limit needs to be increased. Please check the 'Billing & plans' section of your settings";
const outageMessage =
  'The job was not acquired by Runner of type hosted even after multiple attempts';

function usageSummary(grossQuantity, netAmount = 0) {
  return {
    usageItems: [
      { product: 'Actions', sku: 'actions_linux', unitType: 'minutes', grossQuantity, netAmount },
      { product: 'Actions', sku: 'actions_storage', unitType: 'GigabyteHours', grossQuantity: 999 },
      { product: 'Copilot', sku: 'copilot', unitType: 'minutes', grossQuantity: 5000 },
    ],
  };
}

const refusedJob = {
  id: 501,
  name: 'app-image',
  conclusion: 'failure',
  runner_name: null,
  steps: [],
  labels: ['ubuntu-latest'],
};

function ciRun(overrides) {
  return {
    id: 1,
    event: 'pull_request',
    head_branch: 'feature',
    status: 'completed',
    conclusion: 'failure',
    run_attempt: 1,
    created_at: '2026-09-28T11:00:00Z',
    head_repository: { full_name: repository },
    ...overrides,
  };
}

/** Fake GitHub API: routes are `METHOD path-prefix` -> response body or { status, body }. */
function createFakeGitHub(routes) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    const path = url.replace('https://api.github.com', '');
    const token = init.headers.authorization.replace('Bearer ', '');
    calls.push({
      method: init.method,
      path,
      token,
      body: init.body ? JSON.parse(init.body) : null,
    });
    const key = Object.keys(routes).find((route) => {
      const [method, prefix] = route.split(' ');
      return method === init.method && path.startsWith(prefix);
    });
    const route = key === undefined ? { status: 404, body: { message: 'Not Found' } } : routes[key];
    const { status, body } =
      route && typeof route === 'object' && 'status' in route
        ? route
        : { status: 200, body: route };
    return new Response(body === undefined ? null : JSON.stringify(body), { status });
  };
  return { calls, fetchImpl };
}

function runWith(env, routes, now = defaultNow) {
  const logs = [];
  const github = createFakeGitHub(routes);
  return runMonitor({
    env: { ...baseEnv, ...env },
    fetchImpl: github.fetchImpl,
    now,
    log: (line) => logs.push(line),
  }).then((result) => ({ ...result, logs, calls: github.calls }));
}

const noRecentRuns = {
  'GET /repos/owner/repo/actions/workflows/ci.yml/runs': { workflow_runs: [] },
};
const readsUsage = ({ calls }) => calls.some(({ path }) => path.includes('/billing/'));
const writes = ({ calls }) => calls.filter(({ method }) => method !== 'GET');

test('summarizes only Actions minutes', () => {
  assert.deepEqual(summarizeActionsMinutes(usageSummary(420.5, 1.25)), {
    usedMinutes: 420.5,
    paidAmount: 1.25,
  });
  assert.throws(() => summarizeActionsMinutes({}), /no usageItems/);
});

test('recognizes a hosted job GitHub refused to start', () => {
  assert.equal(isRefusedHostedJob(refusedJob, ''), true);
  assert.equal(isRefusedHostedJob({ ...refusedJob, runner_name: 'GitHub Actions 7' }, ''), false);
  assert.equal(isRefusedHostedJob({ ...refusedJob, steps: [{ name: 'Set up job' }] }, ''), false);
  assert.equal(isRefusedHostedJob({ ...refusedJob, labels: ['procharts-ci'] }, ''), false);
  const cancelled = { ...refusedJob, conclusion: 'cancelled' };
  assert.equal(isRefusedHostedJob(cancelled, ''), false, 'a superseded PR run');
  assert.equal(isRefusedHostedJob(cancelled, outageMessage), false, 'a hosted-runner outage');
  assert.equal(isRefusedHostedJob(cancelled, spendingLimitMessage), true);
});

test('chooses GitHub below the switch point and VM 104 at it', () => {
  const input = {
    mode: 'auto',
    month: '2026-09',
    exhaustedMonth: '',
    refusedJobCount: 0,
    usageError: null,
    quotaMinutes: 1000,
    reserveMinutes: 100,
  };
  assert.equal(
    chooseRunner({ ...input, usage: { usedMinutes: 899, paidAmount: 0 } }).runner,
    'github-hosted',
  );
  const atSwitch = chooseRunner({ ...input, usage: { usedMinutes: 900, paidAmount: 0 } });
  assert.equal(atSwitch.runner, 'self-hosted');
  assert.equal(atSwitch.exhaustedMonth, '');
  const paid = chooseRunner({ ...input, usage: { usedMinutes: 10, paidAmount: 0.01 } });
  assert.deepEqual([paid.runner, paid.exhaustedMonth], ['self-hosted', '2026-09']);
  assert.equal(
    chooseRunner({ ...input, exhaustedMonth: '2026-09', usage: null }).runner,
    'self-hosted',
  );
  assert.equal(
    chooseRunner({ ...input, exhaustedMonth: '2026-08', usage: { usedMinutes: 0, paidAmount: 0 } })
      .runner,
    'github-hosted',
  );
  assert.equal(
    chooseRunner({ ...input, usage: null, usageError: 'HTTP 404' }).runner,
    'self-hosted',
  );
  assert.equal(
    chooseRunner({ ...input, mode: 'github-hosted', refusedJobCount: 3, usage: null }).runner,
    'github-hosted',
  );
});

test('moves CI to GitHub while minutes remain', async () => {
  const result = await runWith(
    { CI_RUNNER: 'self-hosted' },
    {
      ...noRecentRuns,
      'GET /users/owner/settings/billing/usage/summary': usageSummary(120),
      'PATCH /repos/owner/repo/actions/variables/CI_RUNNER': { status: 204 },
    },
  );
  assert.equal(result.failed, false);
  assert.equal(result.decision.runner, 'github-hosted');
  const usageCall = result.calls.find(({ path }) => path.includes('/billing/'));
  assert.equal(usageCall.path, '/users/owner/settings/billing/usage/summary?year=2026&month=9');
  assert.equal(usageCall.token, 'budget-token');
  const write = result.calls.find(({ method }) => method === 'PATCH');
  assert.deepEqual(write.body, { name: 'CI_RUNNER', value: 'github-hosted' });
  assert.equal(write.token, 'budget-token');
});

test('creates the variable when it does not exist yet', async () => {
  const result = await runWith(
    {},
    {
      ...noRecentRuns,
      'GET /users/owner/settings/billing/usage/summary': usageSummary(0),
      'POST /repos/owner/repo/actions/variables': { status: 201, body: {} },
    },
  );
  assert.equal(result.failed, false);
  const create = result.calls.find(({ method }) => method === 'POST');
  assert.deepEqual(create.body, { name: 'CI_RUNNER', value: 'github-hosted' });
});

test('moves CI back to VM 104 at the switch point without writing unchanged values', async () => {
  const result = await runWith(
    { CI_RUNNER: 'github-hosted' },
    {
      ...noRecentRuns,
      'GET /users/owner/settings/billing/usage/summary': usageSummary(950),
      'PATCH /repos/owner/repo/actions/variables/CI_RUNNER': { status: 204 },
    },
  );
  assert.equal(result.decision.runner, 'self-hosted');
  assert.deepEqual(
    result.calls.filter(({ method }) => method === 'PATCH').map(({ body }) => body.value),
    ['self-hosted'],
  );

  const unchanged = await runWith(
    { CI_RUNNER: 'self-hosted' },
    { ...noRecentRuns, 'GET /users/owner/settings/billing/usage/summary': usageSummary(950) },
  );
  assert.equal(unchanged.failed, false);
  assert.equal(writes(unchanged).length, 0);
});

test('a refused job pins VM 104 for the month and re-runs only the newest same-repo run', async () => {
  const runs = [
    ciRun({ id: 30, head_branch: 'feature' }),
    ciRun({ id: 20, head_branch: 'feature' }),
    ciRun({ id: 11, head_branch: 'second', run_attempt: 2 }),
    ciRun({ id: 10, head_branch: 'other', run_attempt: 3 }),
    ciRun({ id: 9, head_branch: 'fork-branch', head_repository: { full_name: 'fork/repo' } }),
    ciRun({ id: 8, head_branch: 'green', conclusion: 'success' }),
  ];
  const result = await runWith(
    { CI_RUNNER: 'github-hosted' },
    {
      'GET /repos/owner/repo/actions/workflows/ci.yml/runs': { workflow_runs: runs },
      'GET /repos/owner/repo/actions/runs/': { jobs: [refusedJob] },
      'GET /repos/owner/repo/check-runs/501/annotations': [
        { message: `${spendingLimitMessage}\n::stop-commands::token` },
      ],
      'PATCH /repos/owner/repo/actions/variables/': { status: 204 },
      'POST /repos/owner/repo/actions/runs/': { status: 201, body: {} },
    },
  );
  assert.equal(result.failed, false);
  assert.equal(result.decision.runner, 'self-hosted');
  assert.equal(result.decision.exhaustedMonth, '2026-09');
  assert.equal(readsUsage(result), false, 'a refused job is proof enough; usage is not read');
  assert.deepEqual(
    result.calls.filter(({ method }) => method === 'PATCH').map(({ body }) => body),
    [
      { name: 'CI_RUNNER', value: 'self-hosted' },
      { name: 'CI_RUNNER_EXHAUSTED_MONTH', value: '2026-09' },
    ],
  );
  assert.deepEqual(result.reruns, [30, 11], 'not a superseded run, a third attempt, or a fork');
  const rerun = result.calls.find(({ method }) => method === 'POST');
  assert.equal(rerun.path, '/repos/owner/repo/actions/runs/30/rerun-failed-jobs');
  assert.equal(rerun.token, 'actions-token');
  assert.equal(
    result.calls.some(({ path }) => path.includes('/runs/8/')),
    false,
    'successful runs are not inspected',
  );
  assert.ok(result.logs.some((line) => line.includes('spending limit')));
  assert.equal(
    result.logs.some((line) => /[\r\n]/.test(line)),
    false,
    'annotation text cannot open a new log line and start a workflow command',
  );
});

test('a run cancelled by a hosted-runner outage is neither a refusal nor re-run', async () => {
  const result = await runWith(
    { CI_RUNNER: 'github-hosted' },
    {
      'GET /repos/owner/repo/actions/workflows/ci.yml/runs': { workflow_runs: [ciRun({ id: 30 })] },
      'GET /repos/owner/repo/actions/runs/': { jobs: [{ ...refusedJob, conclusion: 'cancelled' }] },
      'GET /repos/owner/repo/check-runs/501/annotations': [{ message: outageMessage }],
      'GET /users/owner/settings/billing/usage/summary': usageSummary(200),
    },
  );
  assert.equal(result.failed, false);
  assert.equal(result.decision.runner, 'github-hosted');
  assert.equal(readsUsage(result), true);
  assert.deepEqual(writes(result), []);
});

test('a run refused just before the month reset is re-run on GitHub after it', async () => {
  const result = await runWith(
    { CI_RUNNER: 'github-hosted', CI_RUNNER_EXHAUSTED_MONTH: '2026-09' },
    {
      'GET /repos/owner/repo/actions/workflows/ci.yml/runs': {
        workflow_runs: [ciRun({ id: 40, created_at: '2026-09-30T23:49:00Z' })],
      },
      'GET /repos/owner/repo/actions/runs/': { jobs: [refusedJob] },
      'GET /users/owner/settings/billing/usage/summary': usageSummary(4),
      'POST /repos/owner/repo/actions/runs/40/rerun-failed-jobs': { status: 201, body: {} },
    },
    new Date('2026-10-01T00:07:00Z'),
  );
  assert.equal(result.failed, false);
  assert.equal(result.decision.runner, 'github-hosted', "September's refusal does not pin October");
  assert.equal(result.decision.exhaustedMonth, '2026-09');
  assert.deepEqual(result.reruns, [40]);
  assert.equal(result.calls.filter(({ method }) => method === 'PATCH').length, 0);
});

test('stays on VM 104 for the rest of an exhausted month without reading usage', async () => {
  const result = await runWith(
    { CI_RUNNER: 'self-hosted', CI_RUNNER_EXHAUSTED_MONTH: '2026-09' },
    noRecentRuns,
  );
  assert.equal(result.failed, false);
  assert.equal(result.decision.runner, 'self-hosted');
  assert.equal(result.calls.length, 1);
});

test('an unreadable usage report fails the job and falls back to VM 104', async () => {
  const result = await runWith(
    { CI_RUNNER: 'github-hosted' },
    {
      ...noRecentRuns,
      'GET /users/owner/settings/billing/usage/summary': { status: 404, body: { message: 'x' } },
      'PATCH /repos/owner/repo/actions/variables/CI_RUNNER': { status: 204 },
    },
  );
  assert.equal(result.failed, true);
  assert.equal(result.decision.runner, 'self-hosted');
  assert.ok(result.calls.some(({ method }) => method === 'PATCH'));
});

test('a dead budget token leaves CI on GitHub and says how to move it by hand', async () => {
  const result = await runWith(
    { CI_RUNNER: 'github-hosted' },
    {
      'GET /repos/owner/repo/actions/workflows/ci.yml/runs': { workflow_runs: [ciRun({ id: 30 })] },
      'GET /repos/owner/repo/actions/runs/': { jobs: [refusedJob] },
      'PATCH /repos/owner/repo/actions/variables/': { status: 401, body: { message: 'Bad' } },
    },
  );
  assert.equal(result.failed, true);
  assert.equal(result.decision.runner, 'self-hosted');
  assert.deepEqual(result.reruns, [], 'a re-run would land on GitHub and be refused again');
  assert.ok(
    result.logs.some((line) => /^::error::Could not set CI_RUNNER: .*gh variable set/.test(line)),
  );
});

test('without the budget token CI stays where ci.yml already puts it', async () => {
  const unset = await runWith({ CI_RUNNER_BUDGET_TOKEN: '' }, noRecentRuns);
  assert.equal(unset.failed, false, 'an unset CI_RUNNER already means VM 104');
  assert.equal(unset.decision.runner, 'self-hosted');
  assert.deepEqual(writes(unset), []);

  const stranded = await runWith(
    { CI_RUNNER_BUDGET_TOKEN: '', CI_RUNNER: 'github-hosted' },
    noRecentRuns,
  );
  assert.equal(stranded.failed, true, 'CI would stay on GitHub with nothing to move it back');
  assert.ok(stranded.logs.some((line) => line.includes('gh variable set CI_RUNNER')));
});

test('a pinned mode skips usage and invalid settings fall back to VM 104', async () => {
  const pinned = await runWith(
    { CI_RUNNER_MODE: 'github-hosted', CI_RUNNER: 'github-hosted' },
    noRecentRuns,
  );
  assert.equal(pinned.decision.runner, 'github-hosted');
  assert.equal(pinned.calls.length, 1);

  // Usage has room and writes succeed, so only the validation can pick VM 104 here.
  const healthy = {
    ...noRecentRuns,
    'GET /users/owner/settings/billing/usage/summary': usageSummary(0),
    'PATCH /repos/owner/repo/actions/variables/': { status: 204 },
  };
  const control = await runWith({ CI_RUNNER: 'self-hosted' }, healthy);
  assert.deepEqual([control.failed, control.decision.runner], [false, 'github-hosted']);

  const unknown = await runWith({ CI_RUNNER_MODE: 'github', CI_RUNNER: 'self-hosted' }, healthy);
  assert.deepEqual([unknown.failed, unknown.decision.runner], [true, 'self-hosted']);
  assert.ok(unknown.logs.some((line) => line.startsWith('::error::CI_RUNNER_MODE')));
  assert.equal(readsUsage(unknown), false);

  const badQuota = await runWith(
    { CI_GITHUB_MINUTES_QUOTA: 'lots', CI_RUNNER: 'self-hosted' },
    healthy,
  );
  assert.deepEqual([badQuota.failed, badQuota.decision.runner], [true, 'self-hosted']);
  assert.ok(badQuota.logs.some((line) => line.startsWith('::error::CI_GITHUB_MINUTES_QUOTA')));
  assert.equal(readsUsage(badQuota), false);
});
