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
  await assert.rejects(reportWorkflowOutcome(env, async () => new Response(null, { status: 401 })));
});
