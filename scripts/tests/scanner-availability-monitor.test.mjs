import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

import {
  DISPATCH_INCIDENT_MARKER,
  INCIDENT_MARKER,
  checkScannerAvailability,
  findLatestDispatch,
  findScannerIncident,
  probeScanner,
  runScannerMonitor,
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
