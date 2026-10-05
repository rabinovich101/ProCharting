import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { test } from 'node:test';

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';

import type { HealthSnapshot } from '../features/health/types/health.ts';
import type { HealthQuery } from '../features/health/server/health-query.ts';

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (
      /^\.{1,2}\//.test(specifier) &&
      !/\.[a-z]+$/i.test(specifier) &&
      /\.tsx?$/.test(context.parentURL ?? '')
    ) {
      return nextResolve(`${specifier}.ts`, context);
    }
    return nextResolve(specifier, context);
  },
});

const { createHealthMcpServer } = await import('../features/health/server/health-mcp-server.ts');
const { readHealthMcpBody } = await import('../features/health/server/health-mcp-request.ts');

const snapshot: HealthSnapshot = {
  checkedAt: '2026-10-05T12:00:00.000Z',
  services: [
    { id: 'app', name: 'Web app', description: 'App', status: 'healthy', detail: 'Ready' },
    {
      id: 'scanner',
      name: 'Scanner',
      description: 'Scanner',
      status: 'unavailable',
      detail: 'Timed out',
    },
  ],
  checks: ['app', 'scanner'].map((service) => ({
    id: `${service}-ready`,
    name: 'Readiness',
    service,
    status: 'degraded',
    detail: 'Dependency failed',
    checkedAt: '2026-10-05T12:00:00.000Z',
  })),
  incidents: [
    {
      id: 'scanner-ready:2026-10-05T11:55:00.000Z',
      checkId: 'scanner-ready',
      service: 'scanner',
      name: 'Readiness',
      status: 'open',
      detail: 'Dependency failed',
      consecutiveFailures: 3,
      consecutiveSuccesses: 0,
      firstFailedAt: '2026-10-05T11:55:00.000Z',
      openedAt: '2026-10-05T11:57:00.000Z',
      resolvedAt: null,
      updatedAt: '2026-10-05T12:00:00.000Z',
    },
  ],
  collection: { status: 'fresh', lastSuccessAt: '2026-10-05T12:00:00.000Z' },
  alerts: { status: 'unconfigured', detail: 'No destination' },
  logs: {
    entries: [
      {
        id: '1',
        timestamp: '2026-10-05T11:59:00.000Z',
        service: 'scanner',
        level: 'error',
        message: 'Scan failed',
      },
    ],
    sources: [{ service: 'scanner', status: 'available' }],
    limit: 500,
    truncated: true,
    retention: 'Rotated runtime logs only.',
  },
};

test('health MCP advertises only read tools and returns status/logs through the real protocol', async (context) => {
  const queries: HealthQuery[] = [];
  const server = createHealthMcpServer(async (query) => {
    queries.push(query);
    return snapshot;
  });
  const client = new Client({ name: 'health-protocol-test', version: '1.0.0' });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  context.after(async () => {
    await client.close();
    await server.close();
  });
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  const { tools } = await client.listTools();
  assert.deepEqual(
    tools.map(({ name }) => name),
    ['get_health_status', 'get_health_logs'],
  );
  assert.ok(
    tools.every(
      ({ annotations, inputSchema }) =>
        annotations?.readOnlyHint &&
        annotations.destructiveHint === false &&
        inputSchema.additionalProperties === false,
    ),
  );

  const status = await client.callTool({
    name: 'get_health_status',
    arguments: { service: 'scanner' },
  });
  assert.notEqual(status.isError, true);
  assert.deepEqual(status.structuredContent, {
    checkedAt: snapshot.checkedAt,
    services: [snapshot.services[1]],
    checks: [snapshot.checks?.[1]],
    incidents: snapshot.incidents,
    collection: snapshot.collection,
    alerts: snapshot.alerts,
    archive: snapshot.logs.archive,
    logSources: snapshot.logs.sources,
    retention: snapshot.logs.retention,
  });
  const logs = await client.callTool({
    name: 'get_health_logs',
    arguments: { service: 'scanner', level: 'error', since: '15', query: 'failed' },
  });
  assert.notEqual(logs.isError, true);
  assert.deepEqual(logs.structuredContent, {
    checkedAt: snapshot.checkedAt,
    collection: snapshot.collection,
    ...snapshot.logs,
  });
  assert.deepEqual(queries[1], {
    service: 'scanner',
    level: 'error',
    since: '15',
    query: 'failed',
  });

  for (const request of [
    { name: 'revoke_token', arguments: {} },
    { name: 'get_health_status', arguments: { level: 'error' } },
    { name: 'get_health_logs', arguments: { service: '../secrets' } },
    { name: 'get_health_logs', arguments: { level: 'fatal' } },
    { name: 'get_health_status', arguments: { service: '' } },
    { name: 'get_health_logs', arguments: { level: '' } },
    { name: 'get_health_logs', arguments: { since: '' } },
    { name: 'get_health_logs', arguments: { since: 60 } },
    { name: 'get_health_logs', arguments: { since: '10080' } },
    { name: 'get_health_logs', arguments: { query: 'x'.repeat(201) } },
    { name: 'get_health_logs', arguments: { query: ' '.repeat(201) } },
    { name: 'get_health_logs', arguments: { query: 'bad\nquery' } },
  ]) {
    const result = await client.callTool(request);
    assert.equal(result.isError, true, JSON.stringify(request));
  }
  assert.equal(queries.length, 2, 'Invalid requests must not reach the collector');
});

test('health MCP hides internal failures', async (context) => {
  const server = createHealthMcpServer(async () => {
    throw new Error('private upstream credential');
  });
  const client = new Client({ name: 'health-error-test', version: '1.0.0' });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  context.after(async () => {
    await client.close();
    await server.close();
  });
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  const result = await client.callTool({ name: 'get_health_status' });
  assert.equal(result.isError, true);
  assert.match(JSON.stringify(result), /UNAVAILABLE/);
  assert.doesNotMatch(JSON.stringify(result), /private upstream credential/);
});

test('MCP envelopes are bounded by declared and actual byte length before SDK parsing', async () => {
  const request = (body: string, headers: Record<string, string> = {}) =>
    new Request('http://localhost/api/observability/mcp', {
      method: 'POST',
      body,
      headers: { 'Content-Type': 'application/json', ...headers },
    });
  assert.deepEqual(await readHealthMcpBody(request('{"jsonrpc":"2.0"}')), {
    body: { jsonrpc: '2.0' },
  });
  for (const [input, expectedStatus] of [
    [request('{}', { 'Content-Type': 'text/plain' }), 415],
    [request('{'), 400],
    [request('{}', { 'Content-Length': 'oops' }), 400],
    [request('{}', { 'Content-Length': '999999999999999999' }), 413],
    [request('x'.repeat(16_385)), 413],
    [request('é'.repeat(9_000)), 413],
  ] as const) {
    const result = await readHealthMcpBody(input);
    assert.ok('status' in result);
    assert.equal(result.status, expectedStatus);
  }
});
