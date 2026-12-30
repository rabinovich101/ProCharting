import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { test } from 'node:test';

const workflowsUrl = new URL('../../.github/workflows/', import.meta.url);

// The repository is public, so a job on a self-hosted runner is reachable by anyone whose pull
// request run is approved. These three still need the production VM until
// docs/plans/production-jobs-off-the-public-repository.md is carried out.
const selfHostedJobs = [
  'deploy-vm.yml/deploy',
  'market-data-daily-tail.yml/daily-tail',
  'market-data-daily-tail.yml/session-guard',
];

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
      text.match(/^\s*runs-on:/gm).length,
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
    assert.doesNotMatch(text, /^\s+pull_request(_target)?:/m, file);
  }
});
