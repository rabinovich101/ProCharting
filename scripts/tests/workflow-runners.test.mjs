import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { test } from 'node:test';

const workflowsUrl = new URL('../../.github/workflows/', import.meta.url);

// The repository is public, so a job on a self-hosted runner is reachable by anyone whose pull
// request run is approved. These three stay until production is switched to
// infra/release-agent (docs/plans/production-jobs-off-the-public-repository.md).
const selfHostedJobs = [
  'deploy-vm.yml/deploy',
  'market-data-daily-tail.yml/daily-tail',
  'market-data-daily-tail.yml/session-guard',
];

const withoutCommentLines = (text) => text.replace(/^\s*#.*\n/gm, '');

/**
 * Whether a workflow names a pull request event anywhere in its `on:` section. GitHub accepts a
 * single event, a list and a mapping, each in more than one YAML style, so this reads the section's
 * text up to the next top-level key instead of one style. An alias could hide the event, so it counts.
 */
function startsFromPullRequest(text) {
  const section = withoutCommentLines(text).match(
    /^(['"]?)on\1\s*:([\s\S]*?)(?=^['"]?[\w-]+['"]?\s*:|(?![\s\S]))/m,
  )?.[2];
  assert.ok(section?.trim(), 'the workflow has an on: section');
  return /pull_request|\*[a-z_]/i.test(section);
}

/** Reads every job's `runs-on` text, keyed by `file/job`. */
async function readJobRunners() {
  const runners = new Map();
  for (const file of await readdir(workflowsUrl)) {
    const text = await readFile(new URL(file, workflowsUrl), 'utf8');
    const jobs = text.split(/^jobs:\n/m)[1];
    assert.ok(jobs, `${file} has a jobs block`);
    for (const [, job, body] of jobs.matchAll(/^ {2}([\w-]+):\n((?:(?: {3,}.*| *#.*|)\n)*)/gm)) {
      const runner = body.match(/^ {4}runs-on: (.+)$/m)?.[1];
      assert.ok(runner, `${file}/${job} names its runner on one line`);
      runners.set(`${file}/${job}`, runner);
    }
    assert.equal(
      [...runners.keys()].filter((key) => key.startsWith(`${file}/`)).length,
      withoutCommentLines(jobs).match(/runs-on/g)?.length,
      `${file}: every runs-on belongs to a job this test read`,
    );
  }
  return runners;
}

test('every job runs on ubuntu-latest except the three that need the production VM', async () => {
  const runners = await readJobRunners();
  const selfHosted = [...runners].filter(([, runner]) => runner !== 'ubuntu-latest');
  assert.deepEqual(
    selfHosted.sort(),
    selfHostedJobs.map((job) => [job, '[self-hosted, procharts-vm]']),
  );
});

test('no workflow that runs the production VM starts from a pull request', async () => {
  for (const file of new Set(selfHostedJobs.map((job) => job.split('/')[0]))) {
    const text = await readFile(new URL(file, workflowsUrl), 'utf8');
    assert.equal(startsFromPullRequest(text), false, file);
  }
});

test('a pull request trigger is found in every form GitHub accepts', () => {
  const rest = "\npermissions:\n  contents: read\njobs:\n  deploy:\n    runs-on: ubuntu-latest\n";
  for (const event of ['pull_request', 'pull_request_target']) {
    for (const trigger of [
      `on: ${event}`,
      `on: '${event}'`,
      `"on": "${event}"`,
      `on:\n  ${event}`,
      `on: [push, ${event}]`,
      `on: ['${event}', push]`,
      `on: [\n  push,\n  ${event},\n]`,
      `on:\n  - push\n  - ${event}`,
      `on:\n- push\n# a comment\n- "${event}"`,
      `on:\n  push:\n    branches: [main]\n  ${event}:`,
      `on:\n  ${event}:\n    paths:\n      - scripts/**`,
      `on:\n  '${event}':\n    branches: [main]`,
      `on: { push: { branches: [main] }, ${event}: {} }`,
    ]) {
      assert.equal(startsFromPullRequest(`name: Deploy\n${trigger}${rest}`), true, trigger);
      assert.equal(startsFromPullRequest(`${rest.trimStart()}${trigger}\n`), true, `last: ${trigger}`);
    }
  }
  assert.equal(startsFromPullRequest(`x: &events [pull_request]\non: *events${rest}`), true);
  for (const trigger of [
    'on: push',
    'on: [push, workflow_dispatch]',
    'on:\n  - push',
    "on:\n  # not pull_request\n  schedule:\n    - cron: '30 21 * * 1-5'\n  workflow_dispatch:",
  ]) {
    assert.equal(startsFromPullRequest(`${trigger}${rest}`), false, trigger);
  }
  // A mention outside the on: section, as in an expression, is not a trigger.
  assert.equal(
    startsFromPullRequest(`on: push${rest}    if: github.event_name != 'pull_request'\n`),
    false,
  );
});
