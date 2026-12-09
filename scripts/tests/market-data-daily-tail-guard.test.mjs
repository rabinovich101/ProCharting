import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';

import {
  decideDailyTailRun,
  FULL_REFRESH_JOB,
  isNewYorkSessionOpen,
  latestTickAtOrBefore,
  readRunsSince,
  runGuard,
  SETTLED_REFRESH_JOB,
  settledBound,
} from '../market-data-daily-tail-guard.mjs';

const at = (iso) => Date.parse(iso);
const run = (id, event, refresh) => ({ id, event, refresh });

test('the latest tick is the previous weekday 21:30 UTC', () => {
  // Wednesday 2026-12-09.
  assert.equal(latestTickAtOrBefore(at('2026-12-09T21:30:00Z')), at('2026-12-09T21:30:00Z'));
  assert.equal(latestTickAtOrBefore(at('2026-12-09T21:29:59Z')), at('2026-12-08T21:30:00Z'));
  assert.equal(latestTickAtOrBefore(at('2026-12-10T03:00:00Z')), at('2026-12-09T21:30:00Z'));
  // Saturday, Sunday and Monday before the tick all belong to Friday's.
  assert.equal(latestTickAtOrBefore(at('2026-12-12T12:00:00Z')), at('2026-12-11T21:30:00Z'));
  assert.equal(latestTickAtOrBefore(at('2026-12-14T21:00:00Z')), at('2026-12-11T21:30:00Z'));
});

test('the New York session runs from 09:30 to the 16:15 settlement, in EST and EDT', () => {
  // EST (UTC-5): 14:30Z to 21:15Z.
  assert.equal(isNewYorkSessionOpen(at('2026-12-09T14:29:00Z')), false);
  assert.equal(isNewYorkSessionOpen(at('2026-12-09T14:30:00Z')), true);
  assert.equal(isNewYorkSessionOpen(at('2026-12-09T21:14:00Z')), true);
  assert.equal(isNewYorkSessionOpen(at('2026-12-09T21:15:00Z')), false);
  // EDT (UTC-4): 13:30Z to 20:15Z.
  assert.equal(isNewYorkSessionOpen(at('2026-07-08T13:30:00Z')), true);
  assert.equal(isNewYorkSessionOpen(at('2026-07-08T20:15:00Z')), false);
  // 21:30Z, the dispatch time, is after settlement all year.
  assert.equal(isNewYorkSessionOpen(at('2026-07-08T21:30:00Z')), false);
  assert.equal(isNewYorkSessionOpen(at('2026-12-09T21:30:00Z')), false);
  // Weekends are closed whatever the hour.
  assert.equal(isNewYorkSessionOpen(at('2026-12-12T16:00:00Z')), false);
});

test('the settled bound is 1 ms before 09:30 New York, in EST and EDT', () => {
  assert.equal(settledBound(at('2026-12-09T17:00:00Z')), '2026-12-09T14:29:59.999Z');
  assert.equal(settledBound(at('2026-07-08T15:00:00Z')), '2026-07-08T13:29:59.999Z');
  // The day after the November change: EST already.
  assert.equal(settledBound(at('2026-11-02T15:00:00Z')), '2026-11-02T14:29:59.999Z');
  // The day after the March change: EDT already.
  assert.equal(settledBound(at('2026-03-09T14:00:00Z')), '2026-03-09T13:29:59.999Z');
});

const base = { event: 'workflow_dispatch', force: false, runs: [] };

test('the punctual dispatch refreshes up to now', () => {
  const decision = decideDailyTailRun({ ...base, now: at('2026-12-09T21:30:20Z') });
  assert.deepEqual(
    { run: decision.run, to: decision.to, warning: decision.warning },
    { run: true, to: '', warning: undefined },
  );
});

test('while the session is open a run refreshes the settled sessions only, unless forced', () => {
  for (const event of ['schedule', 'workflow_dispatch']) {
    const decision = decideDailyTailRun({ ...base, event, now: at('2026-12-10T15:00:00Z') });
    assert.equal(decision.run, true, event);
    assert.equal(decision.to, '2026-12-10T14:29:59.999Z', event);
    assert.match(decision.reason, /settled sessions only/);
  }
  const forced = decideDailyTailRun({ ...base, force: true, now: at('2026-12-10T15:00:00Z') });
  assert.deepEqual({ run: forced.run, to: forced.to }, { run: true, to: '' });
});

test('a full refresh since the tick satisfies every later run', () => {
  const runs = [run(800, 'workflow_dispatch', 'full')];
  for (const now of ['2026-12-10T05:00:00Z', '2026-12-10T15:00:00Z']) {
    const decision = decideDailyTailRun({ ...base, event: 'schedule', now: at(now), runs });
    assert.equal(decision.run, false, now);
    assert.match(decision.reason, /Run 800 \(workflow_dispatch\) already refreshed since/);
  }
});

test('a settled-only refresh satisfies later settled-only runs, never a full one', () => {
  const runs = [run(810, 'schedule', 'settled')];
  const duringSession = decideDailyTailRun({
    ...base,
    event: 'schedule',
    now: at('2026-12-10T18:00:00Z'),
    runs,
  });
  assert.equal(duringSession.run, false);
  assert.match(duringSession.reason, /already refreshed the settled sessions/);
  // After settlement but before the next tick, the same tick still applies; the settled-only
  // run did not fetch today's session, so this one refreshes in full.
  const afterSettlement = decideDailyTailRun({
    ...base,
    event: 'schedule',
    now: at('2026-12-10T21:20:00Z'),
    runs,
  });
  assert.deepEqual({ run: afterSettlement.run, to: afterSettlement.to }, { run: true, to: '' });
});

test('runs whose refresh did not succeed never count', () => {
  // A failed refresh, and a run the guard skipped (`success`, refresh job skipped), both read as
  // refresh null. The retry of a failed run keeps its id and is excluded when the list is read.
  const runs = [run(800, 'workflow_dispatch', null), run(805, 'schedule', null)];
  const decision = decideDailyTailRun({
    ...base,
    event: 'schedule',
    now: at('2026-12-10T05:00:00Z'),
    runs,
  });
  assert.equal(decision.run, true);
  // The dispatch did arrive, so the fallback does not report it missing.
  assert.equal(decision.warning, undefined);
});

test('a schedule that finds no dispatch refreshes and warns that the dispatch is missing', () => {
  const decision = decideDailyTailRun({
    ...base,
    event: 'schedule',
    now: at('2026-12-10T03:00:00Z'),
  });
  assert.equal(decision.run, true);
  assert.match(decision.warning, /VM 104 dispatch .* did not arrive/);
  // A dispatched run never carries that warning.
  assert.equal(decideDailyTailRun({ ...base, now: at('2026-12-10T03:00:00Z') }).warning, undefined);
});

test('an unreadable run list refreshes with a warning, still bounded while the session is open', () => {
  const night = decideDailyTailRun({ ...base, now: at('2026-12-10T03:00:00Z'), runs: null });
  assert.deepEqual({ run: night.run, to: night.to }, { run: true, to: '' });
  assert.match(night.warning, /could not read earlier runs/);
  const day = decideDailyTailRun({ ...base, now: at('2026-12-10T15:00:00Z'), runs: null });
  assert.equal(day.to, '2026-12-10T14:29:59.999Z');
});

const environment = {
  GITHUB_API_URL: 'https://api.github.com',
  GITHUB_REPOSITORY: 'owner/repo',
  GITHUB_TOKEN: 'fixture-token',
  GITHUB_RUN_ID: '900',
};

const githubFixture = (runs, jobsByRun, requests = []) => {
  return async (url, init) => {
    const parsed = new URL(String(url));
    requests.push({ url: parsed, init });
    const jobsMatch = parsed.pathname.match(/\/actions\/runs\/(\d+)\/jobs$/);
    if (jobsMatch) return new Response(JSON.stringify({ jobs: jobsByRun[jobsMatch[1]] ?? [] }));
    return new Response(JSON.stringify({ workflow_runs: runs }));
  };
};

test('earlier runs are read with their refresh job, excluding this run and older ones', async () => {
  const requests = [];
  const tick = at('2026-12-09T21:30:00Z');
  const runs = await readRunsSince(
    tick,
    environment,
    githubFixture(
      [
        { id: 900, event: 'schedule', created_at: '2026-12-10T01:00:00Z' },
        { id: 801, event: 'workflow_dispatch', created_at: '2026-12-09T21:30:02Z' },
        { id: 802, event: 'schedule', created_at: '2026-12-10T15:00:00Z' },
        { id: 803, event: 'schedule', created_at: '2026-12-10T16:00:00Z' },
        { id: 700, event: 'schedule', created_at: '2026-12-09T08:00:00Z' },
      ],
      {
        801: [
          { name: 'Check the session', conclusion: 'success' },
          { name: FULL_REFRESH_JOB, conclusion: 'success' },
        ],
        802: [
          { name: 'Check the session', conclusion: 'success' },
          { name: SETTLED_REFRESH_JOB, conclusion: 'success' },
        ],
        // Skipped by the guard: the run is `success`, its refresh job is not.
        803: [
          { name: 'Check the session', conclusion: 'success' },
          { name: FULL_REFRESH_JOB, conclusion: 'skipped' },
        ],
      },
      requests,
    ),
  );
  assert.deepEqual(runs, [
    run(801, 'workflow_dispatch', 'full'),
    run(802, 'schedule', 'settled'),
    run(803, 'schedule', null),
  ]);
  const list = requests[0].url;
  assert.equal(
    list.pathname,
    '/repos/owner/repo/actions/workflows/market-data-daily-tail.yml/runs',
  );
  assert.equal(list.searchParams.get('branch'), 'main');
  assert.equal(list.searchParams.get('status'), 'completed');
  assert.equal(list.searchParams.get('created'), '>=2026-12-09T21:30:00.000Z');
  assert.equal(requests[0].init.headers.authorization, 'Bearer fixture-token');
  assert.deepEqual(
    requests.slice(1).map((request) => request.url.pathname),
    [801, 802, 803].map((id) => `/repos/owner/repo/actions/runs/${id}/jobs`),
  );
  assert.equal(requests[1].url.searchParams.get('filter'), 'latest');
});

test('a failed or malformed read is null, never a throw', async () => {
  const tick = at('2026-12-09T21:30:00Z');
  // A refused read is null even when its body parses, or an error page could read as "no runs".
  const refused = new Response(JSON.stringify({ workflow_runs: [] }), { status: 403 });
  assert.equal(await readRunsSince(tick, environment, async () => refused), null);
  assert.equal(await readRunsSince(tick, environment, async () => new Response('{}')), null);
  assert.equal(
    await readRunsSince(tick, environment, async () => {
      throw new TypeError('fetch failed');
    }),
    null,
  );
  // A jobs list that cannot be read makes the whole answer unknown.
  const brokenJobs = async (url) =>
    /\/jobs$/.test(new URL(String(url)).pathname)
      ? new Response('', { status: 502 })
      : new Response(
          JSON.stringify({
            workflow_runs: [
              { id: 801, event: 'workflow_dispatch', created_at: '2026-12-09T21:30:02Z' },
            ],
          }),
        );
  assert.equal(await readRunsSince(tick, environment, brokenJobs), null);
  assert.equal(
    await readRunsSince(tick, {}, async () => assert.fail('no token, no request')),
    null,
  );
});

test('runGuard logs the warning line first and the decision after it', async () => {
  const lines = [];
  const fallback = await runGuard(
    { ...environment, GITHUB_EVENT_NAME: 'schedule' },
    {
      now: at('2026-12-10T03:00:00Z'),
      fetcher: githubFixture([], {}),
      log: (line) => lines.push(line),
    },
  );
  assert.equal(fallback.run, true);
  assert.match(lines[0], /^::warning::No workflow_dispatch run since/);
  assert.equal(lines[1], 'Refreshing up to now.');

  lines.length = 0;
  const skipped = await runGuard(
    { ...environment, GITHUB_EVENT_NAME: 'schedule' },
    {
      now: at('2026-12-10T05:00:00Z'),
      fetcher: githubFixture(
        [{ id: 801, event: 'workflow_dispatch', created_at: '2026-12-09T21:30:02Z' }],
        { 801: [{ name: FULL_REFRESH_JOB, conclusion: 'success' }] },
      ),
      log: (line) => lines.push(line),
    },
  );
  assert.equal(skipped.run, false);
  assert.match(lines.at(-1), /^Skipping the refresh\. Run 801 \(workflow_dispatch\)/);
});

const readWorkflow = () =>
  readFile(new URL('../../.github/workflows/market-data-daily-tail.yml', import.meta.url), 'utf8');

const jobText = (workflow, job, next) =>
  workflow.match(
    new RegExp(`\\n {2}${job}:\\n([\\s\\S]*?)${next ? `\\n {2}${next}:\\n` : '$'}`),
  )?.[1];

// The workflow wiring cannot run before merge (`Require main` refuses a branch), so its text is pinned.
test('the workflow runs the guard first and gates the refresh job on its answer', async () => {
  const workflow = await readWorkflow();
  const guard = jobText(workflow, 'session-guard', 'daily-tail');
  assert.ok(guard, 'session-guard is the job before daily-tail');
  assert.match(guard, /\n {4}runs-on: \[self-hosted, procharts-vm\]\n/);
  assert.match(guard, /\n {6}actions: read\n {6}contents: read\n/);
  assert.match(
    guard,
    /\n {6}run: \$\{\{ steps\.guard\.outputs\.run \}\}\n {6}to: \$\{\{ steps\.guard\.outputs\.to \}\}\n/,
  );
  assert.match(guard, /FORCE: \$\{\{ inputs\.force \}\}/);
  assert.match(guard, /node scripts\/market-data-daily-tail-guard\.mjs/);
  // A guard that cannot run refreshes rather than skipping or failing the run.
  assert.match(guard, /\|\| \{\n.*::warning::.*\n.*echo 'run=true' >> "\$GITHUB_OUTPUT"/);
  assert.match(
    workflow,
    /\n {2}daily-tail:\n(?: {4}#.*\n)* {4}name: .+\n {4}needs: session-guard\n(?: {4}#.*\n)* {4}if: needs\.session-guard\.outputs\.run != 'false'\n/,
  );
  assert.match(
    workflow,
    /\n {6}force:\n {8}description: .+\n {8}type: boolean\n {8}default: false\n/,
  );
});

// Only an explicit `run=false` may skip the refresh. A guard step that exits 0 without writing its
// outputs leaves `run` empty; skipping then would end the run `success` with nothing refreshed,
// and the retry workflow would never fire.
test('the refresh runs unless the guard explicitly answered false', async () => {
  const workflow = await readWorkflow();
  const condition = jobText(workflow, 'daily-tail').match(/\n {4}if: (.+)\n/)?.[1];
  const parsed = condition?.match(/^needs\.session-guard\.outputs\.run (==|!=) '([a-z]*)'$/);
  assert.ok(parsed, `unexpected daily-tail condition: ${condition}`);
  const [, operator, literal] = parsed;
  const refreshes = (output) => (operator === '==' ? output === literal : output !== literal);
  assert.equal(refreshes('true'), true);
  assert.equal(refreshes('false'), false);
  assert.equal(refreshes(''), true, 'an empty output must refresh');
});

test('on any ref but main nothing from the branch runs before Require main refuses it', async () => {
  const workflow = await readWorkflow();
  for (const [job, text] of [
    ['session-guard', jobText(workflow, 'session-guard', 'daily-tail')],
    ['daily-tail', jobText(workflow, 'daily-tail')],
  ]) {
    assert.ok(text, job);
    const steps = text.split(/\n {6}- name: /).slice(1);
    // The first step is the refusal, and it executes nothing from the repository.
    assert.match(steps[0], /^Require main\n/, job);
    assert.doesNotMatch(steps[0], /uses:|scripts\/|services\/|\bnode |\bbash /, job);
    assert.match(steps[0], /WORKFLOW_REF: \$\{\{ github\.ref \}\}/, job);
    assert.match(steps[0], /\[\[ "\$WORKFLOW_REF" == "refs\/heads\/main" \]\] \|\| \{/, job);
    const script = steps[0].match(/\n {8}run: \|\n((?: {10}.*\n?)+)/)?.[1];
    assert.ok(script, job);
    assert.doesNotMatch(script, /\$\{\{/, job);
    // Checkout comes second, before any repository script.
    assert.match(steps[1], /^Checkout\n/, job);
    // Nothing runs ahead of the job's steps.
    assert.doesNotMatch(text.split(/\n {4}steps:\n/)[0], /\n {4}(container|services):/, job);
  }
  // daily-tail never starts unless session-guard, and so its Require main, succeeded.
  assert.match(jobText(workflow, 'daily-tail'), /\n {4}needs: session-guard\n/);
});

test('the refresh job names, the bound and the audit threshold follow the guard', async () => {
  const workflow = await readWorkflow();
  const tail = jobText(workflow, 'daily-tail');
  const name = tail.match(/\n {4}name: (.+)\n/)?.[1];
  assert.equal(
    name,
    `\${{ needs.session-guard.outputs.to != '' && '${SETTLED_REFRESH_JOB}' || '${FULL_REFRESH_JOB}' }}`,
  );
  assert.match(tail, /\n {10}TO: \$\{\{ needs\.session-guard\.outputs\.to \}\}\n/);
  assert.match(
    tail,
    /\n {10}AUDIT_MAX_SESSIONS_BEHIND: \$\{\{ needs\.session-guard\.outputs\.to != '' && '2' \|\| '1' \}\}\n/,
  );
});
