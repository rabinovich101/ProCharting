import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';

import {
  decideDailyTailRun,
  isNewYorkSessionOpen,
  latestTickAtOrBefore,
  readRunsSince,
  runGuard,
} from '../market-data-daily-tail-guard.mjs';

const at = (iso) => Date.parse(iso);
const run = (id, event, conclusion, created_at) => ({ id, event, conclusion, created_at });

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

const base = { event: 'workflow_dispatch', force: false, runId: '900', runs: [] };

test('the punctual dispatch refreshes', () => {
  const decision = decideDailyTailRun({ ...base, now: at('2026-12-09T21:30:20Z') });
  assert.equal(decision.run, true);
  assert.equal(decision.warning, undefined);
});

test('a run while the session is open is skipped unless forced', () => {
  for (const event of ['schedule', 'workflow_dispatch']) {
    const decision = decideDailyTailRun({ ...base, event, now: at('2026-12-10T15:00:00Z') });
    assert.equal(decision.run, false, event);
    assert.match(decision.reason, /session is open/);
  }
  assert.equal(
    decideDailyTailRun({ ...base, force: true, now: at('2026-12-10T15:00:00Z') }).run,
    true,
  );
});

test('a late schedule after the night already succeeded is skipped', () => {
  const decision = decideDailyTailRun({
    ...base,
    event: 'schedule',
    now: at('2026-12-10T05:00:00Z'),
    runs: [run(800, 'workflow_dispatch', 'success', '2026-12-09T21:30:02Z')],
  });
  assert.equal(decision.run, false);
  assert.match(decision.reason, /Run 800 \(workflow_dispatch\) already refreshed/);
});

test('an earlier failure does not count, so the retry and the fallback still refresh', () => {
  const runs = [run(800, 'workflow_dispatch', 'failure', '2026-12-09T21:30:02Z')];
  const fallback = decideDailyTailRun({
    ...base,
    event: 'schedule',
    now: at('2026-12-10T05:00:00Z'),
    runs,
  });
  assert.equal(fallback.run, true);
  // The dispatch did arrive, so the fallback does not report it missing.
  assert.equal(fallback.warning, undefined);
  // Retry Daily Market Data re-runs the same run id; the run itself never counts as earlier.
  const rerun = decideDailyTailRun({
    ...base,
    runId: '800',
    now: at('2026-12-10T06:10:00Z'),
    runs: [run(800, 'workflow_dispatch', 'success', '2026-12-09T21:30:02Z')],
  });
  assert.equal(rerun.run, true);
});

test('a success before the latest tick belongs to an earlier night', () => {
  const decision = decideDailyTailRun({
    ...base,
    event: 'workflow_dispatch',
    now: at('2026-12-09T21:30:20Z'),
    runs: [run(700, 'schedule', 'success', '2026-12-09T08:00:00Z')],
  });
  assert.equal(decision.run, true);
});

test('a schedule that finds no dispatch refreshes and warns that the dispatch is missing', () => {
  const decision = decideDailyTailRun({
    ...base,
    event: 'schedule',
    now: at('2026-12-10T03:00:00Z'),
    runs: [],
  });
  assert.equal(decision.run, true);
  assert.match(decision.warning, /VM 104 dispatch .* did not arrive/);
});

test('an unreadable run list refreshes with a warning', () => {
  const decision = decideDailyTailRun({ ...base, now: at('2026-12-10T03:00:00Z'), runs: null });
  assert.equal(decision.run, true);
  assert.match(decision.warning, /could not read earlier runs/);
});

const environment = {
  GITHUB_API_URL: 'https://api.github.com',
  GITHUB_REPOSITORY: 'owner/repo',
  GITHUB_TOKEN: 'fixture-token',
};

test('the run list is this workflow on main since the tick, read with the job token', async () => {
  let request;
  const runs = await readRunsSince(at('2026-12-09T21:30:00Z'), environment, async (url, init) => {
    request = { url: String(url), init };
    return new Response(JSON.stringify({ workflow_runs: [run(1, 'schedule', 'success', 'x')] }));
  });
  assert.equal(runs.length, 1);
  const url = new URL(request.url);
  assert.equal(url.pathname, '/repos/owner/repo/actions/workflows/market-data-daily-tail.yml/runs');
  assert.equal(url.searchParams.get('branch'), 'main');
  assert.equal(url.searchParams.get('created'), '>=2026-12-09T21:30:00.000Z');
  assert.equal(request.init.headers.authorization, 'Bearer fixture-token');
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
  assert.equal(
    await readRunsSince(tick, {}, async () => assert.fail('no token, no request')),
    null,
  );
});

test('runGuard skips the API while the session is open and logs the warning line', async () => {
  const lines = [];
  const skipped = await runGuard(
    { ...environment, GITHUB_EVENT_NAME: 'schedule', GITHUB_RUN_ID: '5' },
    {
      now: at('2026-12-10T15:00:00Z'),
      fetcher: async () => assert.fail('no read while the session is open'),
      log: (line) => lines.push(line),
    },
  );
  assert.equal(skipped.run, false);
  assert.match(lines.at(-1), /^Skipping the refresh\./);

  lines.length = 0;
  const fallback = await runGuard(
    { ...environment, GITHUB_EVENT_NAME: 'schedule', GITHUB_RUN_ID: '5' },
    {
      now: at('2026-12-10T03:00:00Z'),
      fetcher: async () => new Response(JSON.stringify({ workflow_runs: [] })),
      log: (line) => lines.push(line),
    },
  );
  assert.equal(fallback.run, true);
  assert.match(lines[0], /^::warning::No workflow_dispatch run since/);
});

// The workflow wiring cannot run before merge (`Require main` refuses a branch), so its text is pinned.
test('the workflow runs the guard first and skips the refresh job on its answer', async () => {
  const workflow = await readFile(
    new URL('../../.github/workflows/market-data-daily-tail.yml', import.meta.url),
    'utf8',
  );
  const guard = workflow.match(/\n {2}session-guard:\n([\s\S]*?)\n {2}daily-tail:\n/)?.[1];
  assert.ok(guard, 'session-guard is the job before daily-tail');
  assert.match(guard, /\n {4}runs-on: \[self-hosted, procharts-vm\]\n/);
  assert.match(guard, /\n {6}actions: read\n {6}contents: read\n/);
  assert.match(guard, /\n {6}run: \$\{\{ steps\.guard\.outputs\.run \}\}\n/);
  const steps = [...guard.matchAll(/^ {6}- name: (.+)$/gm)].map((match) => match[1]);
  assert.deepEqual(steps, ['Require main', 'Checkout', 'Decide whether to refresh']);
  assert.match(guard, /FORCE: \$\{\{ inputs\.force \}\}/);
  assert.match(guard, /node scripts\/market-data-daily-tail-guard\.mjs/);
  // A guard that cannot run refreshes rather than skipping or failing the run.
  assert.match(guard, /\|\| \{\n.*::warning::.*\n.*echo 'run=true' >> "\$GITHUB_OUTPUT"/);
  assert.match(
    workflow,
    /\n {2}daily-tail:\n {4}name: Refresh 1D candles\n {4}needs: session-guard\n {4}if: needs\.session-guard\.outputs\.run == 'true'\n/,
  );
  assert.match(
    workflow,
    /\n {6}force:\n {8}description: .+\n {8}type: boolean\n {8}default: false\n/,
  );
});
