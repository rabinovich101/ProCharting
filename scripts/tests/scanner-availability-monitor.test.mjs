import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

import {
  DISPATCH_INCIDENT_MARKER,
  INCIDENT_MARKER,
  checkScannerAvailability,
  createGitHubClient,
  findLatestDispatch,
  findScannerIncident,
  isInPlannedRebootWindow,
  probeScanner,
  runScannerMonitor,
  shouldFailRun,
  syncDispatchIncident,
  syncScannerIncident,
} from '../scanner-availability-monitor.mjs';

const healthyRow = { symbol: 'AAPL', price: 200, assetGroup: 'stocks', venue: 'stocks' };
const healthyPayload = { total: 25, rows: [healthyRow] };
const healthyProbe = { healthy: true, reason: 'healthy', status: 200, elapsedMs: 500 };
const failedProbe = { healthy: false, reason: 'http_error', status: 502, elapsedMs: 20_001 };
const checkedAt = '2026-10-05T10:00:00.000Z';
const runUrl = 'https://github.com/owner/repository/actions/runs/42';
const noWait = async () => {};
const openIncident = { number: 7, state: 'open', body: `${INCIDENT_MARKER}\nOriginal incident.` };

function probeResponse(payload, status = 200, elapsedMs = 500) {
  let timeReads = 0;
  return probeScanner({
    fetchImpl: async () => new Response(JSON.stringify(payload), { status }),
    nowMs: () => (timeReads++ === 0 ? 0 : elapsedMs),
  });
}

test('accepts a stock scan only within the response budget', async () => {
  assert.deepEqual(await probeResponse(healthyPayload), healthyProbe);
  assert.equal((await probeResponse(healthyPayload, 200, 12_000)).healthy, true);
  assert.deepEqual(await probeResponse(healthyPayload, 200, 12_001), {
    healthy: false,
    reason: 'slow',
    status: 200,
    elapsedMs: 12_001,
  });
});

test('rejects pending, busy, server error and malformed or empty successful responses', async () => {
  for (const status of [202, 429, 502, 503]) {
    const result = await probeResponse(healthyPayload, status);
    assert.equal(result.reason, 'http_error');
    assert.equal(result.status, status);
  }
  for (const payload of [
    null,
    {},
    { total: 0, rows: [] },
    { total: 0, rows: healthyPayload.rows },
    { total: '25', rows: healthyPayload.rows },
    { total: 1, rows: [{ ...healthyRow, symbol: '' }] },
    { total: 1, rows: [{ ...healthyRow, price: '200' }] },
    { total: 1, rows: [{ ...healthyRow, price: null }] },
    { total: 1, rows: [{ ...healthyRow, assetGroup: 'indices' }] },
    { total: 1, rows: [{ ...healthyRow, venue: 'crypto' }] },
    { total: 1, rows: [{ symbol: 'AAPL', price: 200 }] },
    { total: 21, rows: Array.from({ length: 21 }, () => healthyRow) },
    { total: 1, rows: [null] },
  ]) {
    assert.equal((await probeResponse(payload)).reason, 'invalid_rows');
  }
  assert.equal(
    (await probeScanner({ fetchImpl: async () => new Response('<html>bad gateway</html>') }))
      .reason,
    'invalid_json',
  );
  assert.equal(
    (
      await probeScanner({
        fetchImpl: async () => {
          throw new TypeError('connection refused');
        },
      })
    ).reason,
    'network_error',
  );
});

test('native fetch deadline also cancels a response whose JSON body never completes', async () => {
  let connectionClosed;
  const server = createServer((request, response) => {
    connectionClosed = once(response, 'close');
    response.writeHead(200, { 'Content-Type': 'application/json' });
    response.write('{"rows":');
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const result = await probeScanner({
      url: `http://127.0.0.1:${server.address().port}/scanner`,
      timeoutMs: 100,
      budgetMs: 50,
    });
    assert.equal(result.reason, 'timeout');
    assert.equal(result.healthy, false);
    assert.equal(result.status, 200);
    await connectionClosed;
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
});

test('requires three failures to open an incident and accepts a transient recovery', async () => {
  let probes = 0;
  const waits = [];
  const failed = await checkScannerAvailability({
    probe: async () => {
      probes += 1;
      return failedProbe;
    },
    wait: async (duration) => waits.push(duration),
  });
  assert.equal(failed.healthy, false);
  assert.equal(probes, 3);
  assert.deepEqual(waits, [10_000, 10_000]);
  const results = [failedProbe, healthyProbe];
  const recovered = await checkScannerAvailability({
    probe: async () => results.shift(),
    wait: noWait,
  });
  assert.equal(recovered.healthy, true);
  assert.equal(recovered.attempts.length, 2);
});

test('an open incident requires two consecutive healthy probes before recovery', async () => {
  for (const [results, expected] of [
    [[failedProbe, healthyProbe, healthyProbe], true],
    [[healthyProbe, failedProbe, healthyProbe], false],
    [[failedProbe, failedProbe, healthyProbe], false],
  ]) {
    const result = await checkScannerAvailability({
      needsRecovery: true,
      probe: async () => results.shift(),
      wait: noWait,
    });
    assert.equal(result.healthy, expected);
  }
});

test('incident lookup paginates REST issues, ignores pull requests, and includes closed incidents', async () => {
  const calls = [];
  const incident = await findScannerIncident(async (method, path) => {
    calls.push({ method, path });
    if (path.endsWith('page=1')) {
      return Array.from({ length: 100 }, (_, index) => ({
        number: index + 100,
        body: INCIDENT_MARKER,
        pull_request: {},
      }));
    }
    return [{ ...openIncident, state: 'closed' }];
  });
  assert.equal(incident.number, 7);
  assert.equal(incident.state, 'closed');
  assert.equal(calls.length, 2);
  assert.ok(calls.every(({ path }) => path.includes('state=all')));
});

test('ongoing failure does not update or duplicate the existing issue', async () => {
  const update = await syncScannerIncident({
    github: async () => assert.fail('unchanged incident must not write'),
    incident: openIncident,
    result: { healthy: false, attempts: [failedProbe, failedProbe, failedProbe] },
    checkedAt,
    runUrl,
  });
  assert.deepEqual(update, { action: 'unchanged', number: 7 });
});

test('verified recovery closes the same issue and recurrence reopens it', async () => {
  const calls = [];
  const github = async (method, path, body) => {
    calls.push({ method, path, body });
    return {};
  };
  const recovered = await syncScannerIncident({
    github,
    incident: openIncident,
    result: { healthy: true, attempts: [healthyProbe, healthyProbe] },
    checkedAt,
    runUrl,
  });
  assert.deepEqual(recovered, { action: 'closed', number: 7 });
  assert.equal(calls[0].body.state, 'closed');
  assert.equal(calls[0].body.state_reason, 'completed');
  assert.ok(calls[0].body.body.includes('two consecutive healthy scans'));
  const reopened = await syncScannerIncident({
    github,
    incident: { ...openIncident, state: 'closed' },
    result: { healthy: false, attempts: [failedProbe, failedProbe, failedProbe] },
    checkedAt,
    runUrl,
    assignee: 'owner',
  });
  assert.deepEqual(reopened, { action: 'reopened', number: 7 });
  assert.equal(calls[1].method, 'PATCH');
  assert.equal(calls[1].path, '/issues/7');
  assert.equal(calls[1].body.state, 'open');
  assert.deepEqual(calls[1].body.assignees, ['owner']);
});

test('lost create response is recovered through listing without a second POST', async () => {
  const calls = [];
  const update = await syncScannerIncident({
    github: async (method, path, body) => {
      calls.push({ method, path, body });
      if (method === 'POST') throw new TypeError('response lost after creation');
      return [openIncident];
    },
    incident: null,
    result: { healthy: false, attempts: [failedProbe, failedProbe, failedProbe] },
    checkedAt,
    runUrl,
  });
  assert.deepEqual(update, { action: 'recovered', number: 7 });
  assert.equal(calls.filter(({ method }) => method === 'POST').length, 1);
  assert.equal(calls[0].body.assignees, undefined, 'no recipient is invented');
});

test('failed creation without a recoverable issue surfaces notification failure', async () => {
  await assert.rejects(
    syncScannerIncident({
      github: async (method) => {
        if (method === 'POST') throw new Error('GitHub HTTP 403');
        return [];
      },
      incident: null,
      result: { healthy: false, attempts: [failedProbe, failedProbe, failedProbe] },
      checkedAt,
    }),
    /GitHub HTTP 403/,
  );
});

test('complete monitor opens one incident, keeps it, then closes after two healthy responses', async () => {
  let incident = null;
  let scannerHealthy = false;
  let scannerCalls = 0;
  const writes = [];
  const fetchImpl = async (url, init) => {
    if (url.startsWith('https://tradingvoo.com/')) {
      scannerCalls += 1;
      assert.equal(init.headers.Authorization, undefined, 'GitHub token never reaches the scanner');
      return new Response(
        JSON.stringify(scannerHealthy ? healthyPayload : { error: 'unavailable' }),
        {
          status: scannerHealthy ? 200 : 502,
        },
      );
    }
    assert.ok(url.startsWith('https://api.github.com/repos/owner/repository/'));
    assert.equal(init.headers.Authorization, 'Bearer test-token');
    if (init.method === 'GET') return new Response(JSON.stringify(incident ? [incident] : []));
    const body = JSON.parse(init.body);
    writes.push({ method: init.method, body });
    incident = { ...incident, ...body, number: 7 };
    return new Response(JSON.stringify(incident), { status: init.method === 'POST' ? 201 : 200 });
  };
  const options = {
    env: { GITHUB_REPOSITORY: 'owner/repository', GITHUB_TOKEN: 'test-token', GITHUB_RUN_ID: '42' },
    fetchImpl,
    wait: noWait,
    nowMs: () => Date.parse(checkedAt),
    log: () => {},
  };
  assert.equal((await runScannerMonitor(options)).incident.action, 'created');
  assert.equal((await runScannerMonitor(options)).incident.action, 'unchanged');
  assert.equal(writes.length, 1);
  assert.equal(scannerCalls, 6);
  scannerHealthy = true;
  assert.equal((await runScannerMonitor(options)).incident.action, 'closed');
  assert.equal(scannerCalls, 8);
  assert.equal(writes.length, 2);
  assert.equal(incident.state, 'closed');
  assert.equal((await runScannerMonitor(options)).incident.action, 'none');
  assert.equal(scannerCalls, 9);
  assert.equal(writes.length, 2);
});

test('workflow isolates PR tests and fixes monitoring to the separate runner VM without hosted quota', async () => {
  const workflow = await readFile(
    new URL('../../.github/workflows/scanner-availability.yml', import.meta.url),
    'utf8',
  );
  assert.match(workflow, /cron: '3-58\/5 \* \* \* \*'/);
  assert.match(workflow, /monitor:\n\s+if: github.event_name != 'pull_request'/);
  assert.match(workflow, /runs-on: procharts-ci/);
  assert.match(workflow, /issues: write/);
  assert.match(workflow, /^\s+actions: read$/m);
  assert.match(workflow, /cancel-in-progress: false/);
  assert.match(
    workflow,
    /SCANNER_MONITOR_ASSIGNEE: \$\{\{ vars.SCANNER_MONITOR_ASSIGNEE \|\| github.repository_owner \}\}/,
  );
  assert.match(workflow, /^\s+- '\.github\/workflows\/report-observability\.yml'$/m);
  assert.match(
    workflow,
    /\n  test:\n\s+if: github.event_name == 'pull_request'\n(?:\s+#.*\n)*\s+runs-on: \$\{\{ github\.event_name == 'pull_request' && github\.event\.pull_request\.head\.repo\.full_name != github\.repository && 'ubuntu-latest' \|\| 'procharts-ci' \}\}\n/,
  );
});

test('health reporter runs on VM 104 and skips a healthy or superseded monitor run', async () => {
  const reporter = await readFile(
    new URL('../../.github/workflows/report-observability.yml', import.meta.url),
    'utf8',
  );
  const condition = reporter.match(/\n  report:\n(?:\s+#.*\n)*\s+if: >-\n((?:\s{6}.*\n)+)/)?.[1];
  // Exact text: nothing before merge evaluates a workflow_run expression.
  assert.equal(
    condition?.trim().replace(/\s+/g, ' '),
    "github.event.workflow_run.name != 'Scanner availability' || " +
      "(github.event.workflow_run.conclusion != 'success' && " +
      "github.event.workflow_run.conclusion != 'cancelled')",
  );
  assert.match(reporter, /\n    runs-on: procharts-ci\n/);
  assert.doesNotMatch(reporter, /ubuntu-latest/);
});

const dispatchRuns = (createdAt) => ({
  total_count: createdAt ? 1 : 0,
  workflow_runs: createdAt ? [{ created_at: createdAt }] : [],
});

test('latest dispatch reads one dispatched run on main and rejects a malformed list', async () => {
  const paths = [];
  const latest = await findLatestDispatch(async (method, path) => {
    paths.push(`${method} ${path}`);
    return dispatchRuns('2026-10-05T09:58:00Z');
  });
  assert.equal(latest, '2026-10-05T09:58:00Z');
  assert.deepEqual(paths, [
    'GET /actions/workflows/scanner-availability.yml/runs?event=workflow_dispatch&branch=main&per_page=1',
  ]);
  assert.equal(await findLatestDispatch(async () => dispatchRuns(null)), null);
  await assert.rejects(
    findLatestDispatch(async () => ({})),
    /invalid run list/,
  );
  await assert.rejects(
    findLatestDispatch(async () => dispatchRuns('yesterday')),
    /invalid run/,
  );
});

test('a dispatch older than 20 minutes, or none, opens the dispatch issue; a fresh one closes it', async () => {
  let latest = null;
  let issue = null;
  const writes = [];
  const github = async (method, path, body) => {
    if (path.startsWith('/actions/')) return dispatchRuns(latest);
    if (method === 'GET') return issue ? [issue] : [];
    writes.push({ method, path, body });
    issue = { ...issue, ...body, number: 9 };
    return issue;
  };
  const sync = () => syncDispatchIncident({ github, checkedAt, runUrl, assignee: 'owner' });

  const never = await sync();
  assert.equal(never.action, 'created');
  assert.equal(never.healthy, false);
  assert.ok(writes[0].body.body.startsWith(DISPATCH_INCIDENT_MARKER));
  assert.ok(!writes[0].body.body.includes(INCIDENT_MARKER), 'never mistaken for the scanner issue');
  assert.ok(writes[0].body.body.includes('Newest: none.'));
  assert.match(writes[0].body.title, /dispatch is not running/);
  assert.deepEqual(writes[0].body.assignees, ['owner']);

  latest = '2026-10-05T09:39:59.000Z'; // 20 min 1 s before checkedAt
  assert.equal((await sync()).action, 'unchanged');
  assert.equal(writes.length, 1);

  latest = '2026-10-05T09:40:00.000Z'; // exactly 20 min
  const fresh = await sync();
  assert.deepEqual([fresh.action, fresh.healthy], ['closed', true]);
  assert.equal(writes[1].body.state, 'closed');
  assert.ok(writes[1].body.body.includes('Dispatch verified at 2026-10-05T10:00:00.000Z'));

  assert.equal((await sync()).action, 'none');
  latest = '2026-10-05T09:00:00Z';
  assert.equal((await sync()).action, 'reopened');
  assert.equal(writes[2].body.state, 'open');
});

test('only scheduled runs check the dispatch, after the scanner incident and without failing it', async () => {
  const calls = [];
  const issues = [];
  const fetchImpl = async (url, init) => {
    if (url.startsWith('https://tradingvoo.com/'))
      return new Response(JSON.stringify(healthyPayload));
    calls.push(
      `${init.method} ${url.replace('https://api.github.com/repos/owner/repository', '')}`,
    );
    if (url.includes('/actions/')) return new Response(JSON.stringify(dispatchRuns(null)));
    if (init.method === 'GET') return new Response(JSON.stringify(issues));
    const created = { ...JSON.parse(init.body), number: 11 };
    issues.push(created);
    return new Response(JSON.stringify(created), { status: 201 });
  };
  const run = (eventName) =>
    runScannerMonitor({
      env: {
        GITHUB_REPOSITORY: 'owner/repository',
        GITHUB_TOKEN: 'test-token',
        ...(eventName ? { GITHUB_EVENT_NAME: eventName } : {}),
      },
      fetchImpl,
      wait: noWait,
      nowMs: () => Date.parse(checkedAt),
      log: () => {},
    });

  for (const eventName of ['workflow_dispatch', undefined]) {
    const result = await run(eventName);
    assert.equal(result.dispatch, undefined);
  }
  assert.ok(calls.every((call) => !call.includes('/actions/')));

  calls.length = 0;
  const scheduled = await run('schedule');
  assert.equal(scheduled.healthy, true, 'a stopped dispatch does not fail the scanner check');
  assert.equal(scheduled.incident.action, 'none');
  assert.equal(scheduled.dispatch.action, 'created');
  assert.ok(
    calls.indexOf(
      'GET /actions/workflows/scanner-availability.yml/runs?event=workflow_dispatch&branch=main&per_page=1',
    ) > calls.findIndex((call) => call.startsWith('GET /issues')),
  );
  assert.deepEqual(
    calls.filter((call) => !call.startsWith('GET')),
    ['POST /issues'],
  );
});

test('a lost dispatch-issue create recovers only an issue with the dispatch marker', async () => {
  const lostCreate = (listed) => async (method, path) => {
    if (path.startsWith('/actions/')) return dispatchRuns(null);
    if (method === 'POST') throw new TypeError('response lost after creation');
    return listed.shift() ?? [];
  };
  await assert.rejects(
    syncDispatchIncident({ github: lostCreate([[], [openIncident]]), checkedAt }),
    /response lost/,
  );
  const dispatchIssue = { number: 9, state: 'open', body: `${DISPATCH_INCIDENT_MARKER}\nStopped.` };
  const recovered = await syncDispatchIncident({
    github: lostCreate([[], [dispatchIssue]]),
    checkedAt,
  });
  assert.deepEqual([recovered.action, recovered.number], ['recovered', 9]);
});

test('the planned reboot window is 08:00 to 08:12 Asia/Jerusalem in winter and summer time', () => {
  for (const [iso, expected] of [
    // IST (UTC+2): the reboot is at 06:00 UTC.
    ['2026-12-21T05:59:59.999Z', false],
    ['2026-12-21T06:00:00.000Z', true],
    ['2026-12-21T06:11:59.999Z', true],
    ['2026-12-21T06:12:00.000Z', false],
    ['2026-12-21T05:04:33.000Z', false],
    // IDT (UTC+3): the reboot is at 05:00 UTC.
    ['2026-07-15T04:59:59.999Z', false],
    ['2026-07-15T05:00:00.000Z', true],
    ['2026-07-15T05:11:59.999Z', true],
    ['2026-07-15T05:12:00.000Z', false],
    ['2026-07-15T06:04:33.000Z', false],
    // The clocks change at 02:00 local, so the window keeps its local time on those days.
    ['2026-03-27T05:00:00.000Z', true],
    ['2026-10-25T05:00:00.000Z', false],
    ['2026-10-25T06:00:00.000Z', true],
  ]) {
    assert.equal(isInPlannedRebootWindow(Date.parse(iso)), expected, iso);
  }
});

/** One monitor run at `iso`. Every GitHub write is recorded and, unless allowed, fails the test. */
async function runMonitorAt(
  iso,
  { incident = null, scannerHealthy = false, allowWrites = false, env = {} } = {},
) {
  const writes = [];
  const logs = [];
  const fetchImpl = async (url, init) => {
    if (url.startsWith('https://tradingvoo.com/')) {
      return scannerHealthy
        ? new Response(JSON.stringify(healthyPayload))
        : new Response(JSON.stringify({ error: 'unavailable' }), { status: 503 });
    }
    if (url.includes('/actions/')) return new Response(JSON.stringify(dispatchRuns(iso)));
    if (init.method === 'GET') return new Response(JSON.stringify(incident ? [incident] : []));
    writes.push({ method: init.method, url, body: JSON.parse(init.body) });
    if (!allowWrites) assert.fail(`unexpected GitHub ${init.method} ${url}`);
    return new Response(JSON.stringify({ ...incident, number: 7 }));
  };
  const result = await runScannerMonitor({
    env: { GITHUB_REPOSITORY: 'owner/repository', GITHUB_TOKEN: 'test-token', ...env },
    fetchImpl,
    wait: noWait,
    nowMs: () => Date.parse(iso),
    log: (line) => logs.push(line),
  });
  return { result, writes, summary: logs.join('\n') };
}

test('a failure in the planned reboot window opens no incident and passes the run', async () => {
  for (const iso of ['2026-12-21T06:04:33.000Z', '2026-07-15T05:04:33.000Z']) {
    for (const incident of [null, { ...openIncident, state: 'closed' }]) {
      const { result, writes, summary } = await runMonitorAt(iso, { incident });
      assert.equal(result.healthy, false, iso);
      assert.equal(result.plannedReboot, true, iso);
      assert.equal(shouldFailRun(result), false, iso);
      assert.deepEqual(result.incident, { action: 'skipped', number: incident?.number ?? null });
      assert.equal(writes.length, 0);
      assert.equal(result.attempts.length, 3, 'all three probes still run and are logged');
      assert.match(summary, /\nPlanned reboot \(08:00-08:12 Asia\/Jerusalem\): /);
    }
  }
});

test('the same failure outside the window reopens the incident and fails the run', async () => {
  for (const iso of [
    '2026-12-21T05:59:59.999Z',
    '2026-12-21T06:12:00.000Z',
    '2026-07-15T06:04:33.000Z',
  ]) {
    const { result, writes, summary } = await runMonitorAt(iso, {
      incident: { ...openIncident, state: 'closed' },
      allowWrites: true,
    });
    assert.equal(result.plannedReboot, false, iso);
    assert.equal(shouldFailRun(result), true, iso);
    assert.deepEqual(result.incident, { action: 'reopened', number: 7 });
    assert.equal(writes.length, 1);
    assert.equal(writes[0].body.state, 'open');
    assert.doesNotMatch(summary, /Planned reboot/);
  }
});

test('an incident already open in the window stays open on a failure and closes on recovery', async () => {
  const iso = '2026-12-21T06:08:33.000Z';
  const failing = await runMonitorAt(iso, { incident: openIncident });
  assert.deepEqual(failing.result.incident, { action: 'unchanged', number: 7 });
  assert.equal(failing.writes.length, 0);
  assert.equal(shouldFailRun(failing.result), false);

  const recovered = await runMonitorAt(iso, {
    incident: openIncident,
    scannerHealthy: true,
    allowWrites: true,
  });
  assert.equal(recovered.result.healthy, true);
  assert.equal(recovered.result.plannedReboot, false);
  assert.equal(recovered.result.attempts.length, 2, 'still two consecutive healthy probes');
  assert.deepEqual(recovered.result.incident, { action: 'closed', number: 7 });
  assert.equal(recovered.writes[0].body.state, 'closed');
  assert.equal(shouldFailRun(recovered.result), false);
});

test('a scheduled run in the planned reboot window still checks the dispatch', async () => {
  const { result } = await runMonitorAt('2026-12-21T06:04:33.000Z', {
    env: { GITHUB_EVENT_NAME: 'schedule' },
  });
  assert.equal(result.plannedReboot, true);
  assert.deepEqual([result.dispatch.healthy, result.dispatch.action], [true, 'none']);
});

/** A GitHub client whose responses come from `statuses`, in order, recording calls and waits. */
function githubClientAnswering(statuses) {
  const calls = [];
  const waits = [];
  const github = createGitHubClient({
    repository: 'owner/repository',
    token: 'test-token',
    fetchImpl: async (url, init) => {
      calls.push(`${init.method} ${url.replace('https://api.github.com/repos/owner/repository', '')}`);
      const status = statuses.shift();
      return new Response(status === 200 ? '[]' : 'unavailable', { status });
    },
    wait: async (duration) => waits.push(duration),
  });
  return { github, calls, waits };
}

test('a GitHub read is retried once after a 5xx, then fails with the same error', async () => {
  const recovered = githubClientAnswering([503, 200]);
  assert.deepEqual(await recovered.github('GET', '/issues?state=all&page=1'), []);
  assert.deepEqual(recovered.calls, ['GET /issues?state=all&page=1', 'GET /issues?state=all&page=1']);
  assert.deepEqual(recovered.waits, [5_000]);

  const failed = githubClientAnswering([503, 502]);
  await assert.rejects(failed.github('GET', '/issues?state=all&page=1'), {
    message: 'GitHub GET /issues failed: HTTP 502',
  });
  assert.equal(failed.calls.length, 2);
});

test('a GitHub 4xx read and every failed write are not retried', async () => {
  for (const [method, status] of [
    ['GET', 404],
    ['POST', 503],
    ['PATCH', 502],
  ]) {
    const client = githubClientAnswering([status, 200]);
    await assert.rejects(client.github(method, '/issues/7', method === 'GET' ? undefined : {}), {
      message: `GitHub ${method} /issues/7 failed: HTTP ${status}`,
    });
    assert.equal(client.calls.length, 1, `${method} ${status}`);
    assert.deepEqual(client.waits, []);
  }
});
