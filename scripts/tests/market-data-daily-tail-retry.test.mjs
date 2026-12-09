import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';

const readWorkflow = (file) =>
  readFile(new URL(`../../.github/workflows/${file}`, import.meta.url), 'utf8');

// Nothing evaluates a workflow_run workflow before merge, so these pin its text instead.
test('retry fires on the nightly tail by its exact workflow name', async () => {
  const retry = await readWorkflow('market-data-daily-tail-retry.yml');
  const nightly = await readWorkflow('market-data-daily-tail.yml');
  const nightlyName = nightly.match(/^name: (.+)$/m)?.[1];
  assert.equal(nightlyName, 'Maintain Daily Market Data');
  assert.match(retry, /^on:\n {2}workflow_run:\n(?:\s+#.*\n)*\s+workflows: \[(.+)\]\n\s+types: \[completed\]\n/m);
  assert.equal(retry.match(/^\s+workflows: \[(.+)\]$/m)?.[1], nightlyName);
  assert.doesNotMatch(retry, /^\s+(schedule|workflow_dispatch|push|pull_request):/m);
});

test('retry re-runs only a failed first attempt, on VM 104, with actions write and nothing wider', async () => {
  const retry = await readWorkflow('market-data-daily-tail-retry.yml');
  assert.match(retry, /^permissions: \{\}$/m);
  assert.match(
    retry,
    /\n {4}if: github\.event\.workflow_run\.conclusion == 'failure' && github\.event\.workflow_run\.run_attempt == 1\n/,
  );
  assert.match(retry, /\n {4}runs-on: procharts-ci\n/);
  assert.match(retry, /\n {4}timeout-minutes: 5\n/);
  const permissions = retry.match(/\n {4}permissions:\n((?: {6}.*\n)+)/)?.[1];
  assert.equal(permissions, '      actions: write\n      contents: read\n');
  assert.doesNotMatch(retry, /actions\/checkout/);
  assert.match(retry, /RUN_ID: \$\{\{ github\.event\.workflow_run\.id \}\}/);
  assert.match(retry, /\/actions\/runs\/\$RUN_ID\/rerun-failed-jobs"/);
  const script = retry.match(/\n {8}run: \|\n((?: {10}.*\n)+)/)?.[1];
  assert.ok(script, 'the re-run step has a run block');
  assert.doesNotMatch(script, /\$\{\{/);
});

test('health reporter does not watch the retry', async () => {
  const reporter = await readWorkflow('report-observability.yml');
  assert.doesNotMatch(reporter, /Retry Daily Market Data/);
});

const lookupLines = (text) => {
  const lines = text.split('\n').map((line) => line.trim());
  const start = lines.indexOf('container="$(');
  const end = lines.indexOf('fi', start);
  return start < 0 || end < 0 ? null : lines.slice(start, end + 1);
};

test('nightly tail waits for the lake and the database before the refresh', async () => {
  const nightly = await readWorkflow('market-data-daily-tail.yml');
  const stepNames = (job) => [...job.matchAll(/^ {6}- name: (.+)$/gm)].map((match) => match[1]);
  const [guardJob, tailJob] = nightly.split(/^ {2}daily-tail:$/m);
  assert.ok(tailJob, 'the workflow has a daily-tail job');
  assert.deepEqual(stepNames(guardJob), ['Require main', 'Checkout', 'Decide whether to refresh']);
  assert.deepEqual(stepNames(tailJob), [
    'Require main',
    'Checkout',
    'Wait for the lake and the database',
    'Refresh completed daily candles',
    'Audit bellwether freshness',
  ]);
  const wait = nightly.match(/- name: Wait for the lake and the database\n([\s\S]*?)\n {6}- name:/)?.[1];
  assert.ok(wait);
  assert.match(wait, /^ {8}timeout-minutes: 25$/m);
  assert.match(wait, /deadline=\$\(\(SECONDS \+ 20 \* 60\)\)/);
  assert.match(wait, /sleep 10/);
  assert.match(wait, /health_of supabase-db/);
  assert.doesNotMatch(wait, /docker exec|\$\{\{|^ {8}if:/m);
  // The audit must still run when the wait fails.
  assert.match(
    nightly,
    /- name: Audit bellwether freshness\n {8}if: always\(\) && steps\.require-main\.outcome == 'success'\n/,
  );
  const script = await readFile(
    new URL('../../services/market-data/scripts/backfill-us-market.sh', import.meta.url),
    'utf8',
  );
  const resolver = script.match(/^resolve_deployed_market_data_image\(\) \{\n([\s\S]*?)\n\}$/m)?.[1];
  assert.ok(resolver);
  // Same container the refresh would use: the lookup is a verbatim copy of the script's.
  assert.deepEqual(lookupLines(wait), lookupLines(resolver));
  assert.ok(lookupLines(wait)?.length > 5);
});
