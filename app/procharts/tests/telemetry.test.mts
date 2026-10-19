import assert from 'node:assert/strict';
import { test } from 'node:test';

import { apiErrorResponse, setApiFailureReporter } from '../lib/api-error.ts';
import {
  createTelemetryBudget,
  errorCategory,
  parseTelemetryEvent,
  telemetryRoute,
} from '../lib/telemetry-event.ts';
import { formatProjectLog } from '../lib/project-logger.ts';
import { reportWorkflowOutcome } from '../../../scripts/report-observability.mjs';

test('telemetry discards arbitrary errors, stacks, identities, and dynamic route segments', () => {
  const secret = 'private-user@example.test?token=credential';
  const event = parseTelemetryEvent({
    source: 'web-client',
    event: 'runtime_error',
    category: secret,
    message: secret,
    stack: secret,
    userId: secret,
    route: `/chart/${secret}`,
    context: { authorization: secret },
  });
  assert.equal(event?.route, '/chart/[page]');
  assert.equal(event?.category, 'Error');
  assert.ok(!JSON.stringify(event).includes(secret));
  assert.equal(telemetryRoute('/anything/private-account'), '/[page]');
  assert.equal(
    parseTelemetryEvent({
      source: 'web-client',
      event: 'deployment_completed',
      outcome: 'success',
    }),
    null,
  );
  assert.equal(parseTelemetryEvent({ source: 'ci', event: 'runtime_error' }), null);
  assert.equal(parseTelemetryEvent({ source: 'ci', event: 'workflow_completed' }), null);
  assert.equal(errorCategory(new TypeError(secret)), 'TypeError');
  assert.ok(
    !formatProjectLog('error', 'failed', 'Operation failed', { error: new Error(secret) }).includes(
      secret,
    ),
  );
});

test('per-runtime budgets bound event storms and recover after their window', () => {
  const admit = createTelemetryBudget(2, 100);
  assert.equal(admit(100), true);
  assert.equal(admit(101), true);
  assert.equal(admit(102), false);
  assert.equal(admit(200), true);
});

test('shared API boundary records handled server failures but never client validation or throttling', async () => {
  const failures: unknown[] = [];
  setApiFailureReporter((status, code) => {
    failures.push({ status, code });
  });
  for (const status of [400, 401, 403, 404, 409, 429])
    apiErrorResponse('Expected response', status);
  const response = apiErrorResponse('Temporary failure', 502);
  assert.equal(response.status, 502);
  assert.deepEqual(failures, [{ status: 502, code: 'UNAVAILABLE' }]);
  setApiFailureReporter(() => {
    throw new Error('logger offline');
  });
  assert.equal(apiErrorResponse('Temporary failure', 503).status, 503);
  setApiFailureReporter(() => {});
});

test('CI forwarding sends only the closed outcome and reports unconfigured or failed delivery', async () => {
  assert.equal(
    await reportWorkflowOutcome({}, () => {
      throw new Error('unexpected');
    }),
    'unconfigured',
  );
  const env = {
    PROCHARTS_TELEMETRY_URL: 'https://example.test/api/telemetry',
    PROCHARTS_TELEMETRY_TOKEN: 'secret',
    WORKFLOW_CONCLUSION: 'timed_out',
    WORKFLOW_KIND: 'deployment',
    GITHUB_ACTOR: 'private-identity',
  };
  const bodies: unknown[] = [];
  const state = await reportWorkflowOutcome(env, async (_url: unknown, init: RequestInit) => {
    bodies.push(JSON.parse(String(init.body)));
    return new Response(null, { status: 204 });
  });
  assert.equal(state, 'reported');
  assert.deepEqual(bodies, [{ source: 'ci', event: 'deployment_completed', outcome: 'failure' }]);
  let calls = 0;
  await assert.rejects(
    reportWorkflowOutcome(env, async () => {
      calls += 1;
      return new Response(null, { status: 401 });
    }),
    /HTTP 401\. Check endpoint and ingest-token configuration\.$/u,
  );
  assert.equal(calls, 1);
});

test('CI forwarding retries the collector handoff and edge failures, never a client error', async () => {
  const env = {
    PROCHARTS_TELEMETRY_URL: 'https://example.test/api/telemetry',
    PROCHARTS_TELEMETRY_TOKEN: 'secret',
    WORKFLOW_CONCLUSION: 'success',
  };
  const replay = (...outcomes: Array<number | Error | Response>) => {
    const waits: number[] = [];
    const logs: string[] = [];
    const bodies: string[] = [];
    const fetcher = async (_url: unknown, init: RequestInit) => {
      assert.equal(init.redirect, 'manual');
      bodies.push(String(init.body));
      const outcome = outcomes.shift() ?? 204;
      if (outcome instanceof Error) throw outcome;
      if (outcome instanceof Response) return outcome;
      return new Response(outcome === 204 ? null : 'error', { status: outcome });
    };
    const options = {
      wait: async (milliseconds: number) => void waits.push(milliseconds),
      log: (line: string) => void logs.push(line),
    };
    return { waits, logs, bodies, run: () => reportWorkflowOutcome(env, fetcher, options) };
  };

  const handoff = replay(503, 204);
  assert.equal(await handoff.run(), 'reported');
  assert.deepEqual(handoff.waits, [5_000]);
  assert.deepEqual(handoff.logs, ['Telemetry ingestion returned HTTP 503. Retrying in 5 s.']);
  assert.equal(new Set(handoff.bodies).size, 1);

  const reset = new TypeError('fetch failed', { cause: { code: 'ECONNRESET' } });
  const edge = replay(reset, 502, 520, 204);
  assert.equal(await edge.run(), 'reported');
  assert.deepEqual(edge.waits, [5_000, 10_000, 20_000]);
  assert.deepEqual(edge.logs, [
    'Telemetry request failed (ECONNRESET). Retrying in 5 s.',
    'Telemetry ingestion returned HTTP 502. Retrying in 10 s.',
    'Telemetry ingestion returned HTTP 520. Retrying in 20 s.',
  ]);

  // An edge 502 whose connection dropped mid-body: cancelling the errored stream rejects.
  const broken = new ReadableStream({
    start: (controller) => controller.error(new Error('terminated')),
  });
  const dropped = replay(new Response(broken, { status: 502 }), 204);
  assert.equal(await dropped.run(), 'reported');
  assert.deepEqual(dropped.logs, ['Telemetry ingestion returned HTTP 502. Retrying in 5 s.']);

  const down = replay(503, 503, 503, new DOMException('timed out', 'TimeoutError'));
  await assert.rejects(
    down.run(),
    /^Error: Telemetry request failed \(TimeoutError\)\. Gave up after 4 attempts\.$/u,
  );
  assert.equal(down.bodies.length, 4);
  // 4 attempts of up to 10 s plus 35 s of waiting stay inside the job's 120 s limit.
  assert.ok(down.waits.reduce((sum, milliseconds) => sum + milliseconds, 0) + 4 * 10_000 < 100_000);

  for (const status of [308, 400, 403, 415, 429]) {
    const refused = replay(status);
    await assert.rejects(refused.run(), new RegExp(`HTTP ${status}\\.`, 'u'));
    assert.equal(refused.bodies.length, 1);
    assert.deepEqual(refused.waits, []);
  }

  // fetch rejects a malformed header before sending, and its message carries the token.
  const malformed = replay(
    new TypeError('Headers.append: "Bearer secret" is an invalid header value.'),
  );
  await assert.rejects(malformed.run(), (error: Error) => {
    assert.equal(
      error.message,
      'Telemetry request could not be built. Check endpoint and ingest-token configuration.',
    );
    return true;
  });
  assert.equal(malformed.bodies.length, 1);
  assert.deepEqual(malformed.logs, []);
});
