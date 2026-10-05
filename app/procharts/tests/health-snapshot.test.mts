import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { test } from 'node:test';

import { parseHealthQuery } from '../features/health/server/health-query.ts';
import {
  getHealthSnapshot,
  getObservabilityToken,
  isHealthSnapshot,
} from '../features/health/server/health-snapshot.ts';
import { formatProjectLog } from '../lib/project-logger.ts';
import { createArchive } from '../../../services/observability/src/archive.mjs';
import { normalizeLog } from '../../../services/observability/src/snapshot.mjs';

const query = { service: '', level: 'all', query: '', since: '60' } as const;
const fixture = {
  checkedAt: '2026-10-05T10:00:00.000Z',
  services: [
    {
      id: 'scanner',
      name: 'Scanner',
      description: 'Scanning engine',
      status: 'healthy',
      detail: 'Probe passed.',
    },
  ],
  logs: {
    entries: [
      {
        id: 'one',
        timestamp: '2026-10-05T09:59:00.000Z',
        service: 'scanner',
        level: 'warn',
        message: 'Queue delayed',
        context: { count: 2 },
      },
    ],
    sources: [{ service: 'scanner', status: 'available' }],
    limit: 500,
    truncated: false,
    retention: 'Retained Docker logs.',
  },
};

test('operational checks, partial collection and bounded incident history survive validation', () => {
  const check = {
    id: 'scanner-coverage',
    name: 'Scanner coverage',
    service: 'scanner',
    status: 'degraded',
    detail: 'One stale interval.',
    checkedAt: fixture.checkedAt,
    latencyMs: 12,
  };
  const incident = {
    id: `scanner-coverage:${fixture.checkedAt}`,
    checkId: check.id,
    name: check.name,
    service: check.service,
    status: 'open',
    detail: check.detail,
    consecutiveFailures: 3,
    consecutiveSuccesses: 0,
    firstFailedAt: fixture.checkedAt,
    openedAt: fixture.checkedAt,
    resolvedAt: null,
    updatedAt: fixture.checkedAt,
  };
  const operational = {
    ...fixture,
    checks: [check],
    incidents: [incident],
    collection: {
      status: 'stale',
      lastSuccessAt: fixture.checkedAt,
      detail: 'Showing retained evidence.',
    },
    logs: {
      ...fixture.logs,
      sources: [{ service: 'scanner', status: 'partial', failures: ['One unreadable instance.'] }],
      archive: {
        enabled: true,
        entryCount: 10,
        byteLimit: 1048576,
        entryLimit: 1000,
        retentionHours: 168,
        oldestAt: fixture.checkedAt,
        newestAt: fixture.checkedAt,
        lastCollectedAt: fixture.checkedAt,
        trimmed: false,
      },
    },
  };
  assert.equal(isHealthSnapshot(operational), true);
  for (const malformed of [
    { ...operational, checks: [{ ...check, checkedAt: 'yesterday' }] },
    { ...operational, checks: [{ ...check, status: 'running' }] },
    { ...operational, checks: [{ ...check, latencyMs: -1 }] },
    { ...operational, checks: Array(101).fill(check) },
    { ...operational, incidents: [{ ...incident, status: 'healthy' }] },
    { ...operational, incidents: [{ ...incident, openedAt: 'yesterday' }] },
    { ...operational, incidents: [{ ...incident, resolvedAt: 'yesterday' }] },
    { ...operational, incidents: [{ ...incident, consecutiveFailures: -1 }] },
    { ...operational, incidents: Array(201).fill(incident) },
    { ...operational, collection: { status: 'fresh', lastSuccessAt: 'yesterday' } },
    {
      ...operational,
      logs: { ...operational.logs, archive: { ...operational.logs.archive, byteLimit: -1 } },
    },
    {
      ...operational,
      logs: {
        ...operational.logs,
        sources: [{ service: 'scanner', status: 'partial', failures: Array(21).fill('error') }],
      },
    },
  ])
    assert.equal(isHealthSnapshot(malformed), false, JSON.stringify(malformed));
});

test('health filters reject arbitrary paths, unsupported ranges and oversized queries', () => {
  assert.deepEqual(parseHealthQuery(new URLSearchParams()), query);
  for (const parameters of [
    'service=../secret',
    'service=https://example.com',
    'since=0',
    'since=999999',
    'level=fatal',
    `query=${'a'.repeat(201)}`,
    'query=hello%00world',
  ]) {
    assert.equal(parseHealthQuery(new URLSearchParams(parameters)), null, parameters);
  }
  assert.deepEqual(
    parseHealthQuery(new URLSearchParams('service=scanner&level=error&query=timeout&since=15')),
    { service: 'scanner', level: 'error', query: 'timeout', since: '15' },
  );
});

test('collector authentication uses a derived secret and forwards only validated filters', async () => {
  let calls = 0;
  const environment = {
    OBSERVABILITY_URL: 'http://collector:8096',
    PROCHARTS_ADMIN_PASSWORD: 'test-secret',
  };
  const fetcher = (async (input, init) => {
    calls += 1;
    assert.equal(
      String(input),
      'http://collector:8096/snapshot?service=&level=all&query=&since=60&schema=2',
    );
    assert.equal(
      new Headers(init?.headers).get('x-procharts-observability-token'),
      getObservabilityToken(environment),
    );
    assert.equal(init?.redirect, 'error');
    assert.equal(init?.cache, 'no-store');
    assert.ok(init?.signal);
    return Response.json(fixture);
  }) as typeof fetch;
  assert.deepEqual(await getHealthSnapshot(query, environment, fetcher), fixture);
  assert.equal(calls, 1);
  assert.notEqual(getObservabilityToken(environment), environment.PROCHARTS_ADMIN_PASSWORD);
  assert.equal(getObservabilityToken({}), null);
  assert.equal(getObservabilityToken({ OBSERVABILITY_TOKEN: ' explicit ' }), 'explicit');
});

test('missing collector reports no logs and does not invent dependency readiness', async () => {
  const snapshot = await getHealthSnapshot(query, {}, (() => {
    throw new Error('unexpected fetch');
  }) as typeof fetch);
  assert.equal(snapshot.services.find(({ id }) => id === 'app')?.status, 'degraded');
  assert.equal(snapshot.services.find(({ id }) => id === 'scanner')?.status, 'unconfigured');
  assert.equal(snapshot.services.find(({ id }) => id === 'observability')?.status, 'unconfigured');
  assert.deepEqual(snapshot.logs.entries, []);
  assert.ok(snapshot.logs.sources.every(({ status }) => status === 'unconfigured'));
  assert.equal(snapshot.services.length, 26);
  assert.deepEqual(
    snapshot.logs.sources.map(({ service }) => service),
    snapshot.services.map(({ id }) => id),
  );
});

test('app read boundary redacts legacy collector secrets while retaining operational context', async () => {
  const legacy = structuredClone(fixture);
  legacy.logs.entries[0] = {
    ...legacy.logs.entries[0],
    message:
      'ERR worker failed Authorization: Bearer synthetic-bearer-secret --token synthetic-cli-secret',
    context: {
      _CMDLINE: 'cloudflared --token synthetic-command-secret',
      route: '/api/scanner',
      requestId: 'trace-123',
      count: 2,
    },
  } as (typeof legacy.logs.entries)[number];
  const snapshot = await getHealthSnapshot(
    query,
    {
      OBSERVABILITY_URL: 'http://collector:8096',
      OBSERVABILITY_TOKEN: 'test-private-collector-credential',
    },
    (async () => Response.json(legacy)) as typeof fetch,
  );
  const serialized = JSON.stringify(snapshot);
  for (const secret of [
    'synthetic-bearer-secret',
    'synthetic-cli-secret',
    'synthetic-command-secret',
  ]) {
    assert.equal(serialized.includes(secret), false);
  }
  assert.equal(snapshot.logs.entries[0].context?.route, '/api/scanner');
  assert.equal(snapshot.logs.entries[0].context?.requestId, 'trace-123');
  assert.match(snapshot.logs.entries[0].message, /ERR worker failed/);
});

test('failed collector preserves independent probe results and explicit log-source failure', async () => {
  const fetcher = (async (input) => {
    if (String(input).startsWith('http://collector')) return new Response('down', { status: 503 });
    if (String(input).startsWith('http://lake')) return new Response('ok');
    throw new Error('private-host:1234 password=secret');
  }) as typeof fetch;
  const snapshot = await getHealthSnapshot(
    query,
    {
      OBSERVABILITY_URL: 'http://collector',
      OBSERVABILITY_TOKEN: 'token',
      MARKET_DATA_URL: 'http://lake',
      SCANNER_URL: 'http://scanner',
    },
    fetcher,
  );
  assert.equal(snapshot.services.find(({ id }) => id === 'market-data')?.status, 'healthy');
  assert.equal(snapshot.services.find(({ id }) => id === 'scanner')?.status, 'unavailable');
  assert.equal(snapshot.services.find(({ id }) => id === 'observability')?.status, 'unavailable');
  assert.ok(snapshot.logs.sources.every(({ status }) => status === 'unavailable'));
  assert.ok(!JSON.stringify(snapshot).includes('private-host'));
});

test('invalid and oversized collector bodies are rejected and canceled', async () => {
  assert.equal(isHealthSnapshot(fixture), true);
  for (const malformed of [
    null,
    { ...fixture, checkedAt: 'invalid' },
    { ...fixture, services: [{ ...fixture.services[0], status: 'ok' }] },
    {
      ...fixture,
      logs: { ...fixture.logs, entries: [{ ...fixture.logs.entries[0], timestamp: 'invalid' }] },
    },
  ]) {
    assert.equal(isHealthSnapshot(malformed), false);
  }
  let canceled = false;
  const stream = new ReadableStream({
    start(controller) {
      controller.enqueue(new Uint8Array(2 * 1024 * 1024 + 1));
    },
    cancel() {
      canceled = true;
    },
  });
  const snapshot = await getHealthSnapshot(
    query,
    { OBSERVABILITY_URL: 'http://collector', OBSERVABILITY_TOKEN: 'token' },
    (async () => new Response(stream)) as typeof fetch,
  );
  assert.equal(canceled, true);
  assert.equal(snapshot.services.find(({ id }) => id === 'observability')?.status, 'unavailable');
});

test('structured logger redacts credentials and preserves diagnostic identity', () => {
  const log = JSON.parse(
    formatProjectLog('error', 'request_failed', 'Bearer sensitive-token', {
      password: 'private-password',
      nested: { authorization: 'private-auth', retryCount: 2 },
      error: new Error('postgres://user:private-password@database failed'),
      count: 3n,
    }),
  );
  assert.equal(log.service, 'app');
  assert.equal(log.level, 'error');
  assert.equal(log.event, 'request_failed');
  assert.equal(log.context.nested.retryCount, 2);
  assert.equal(log.context.count, '3');
  assert.equal(log.context.error.name, 'Error');
  assert.ok(!JSON.stringify(log).includes('private-password'));
  assert.ok(!JSON.stringify(log).includes('private-auth'));
  assert.ok(!JSON.stringify(log).includes('sensitive-token'));
});

test('project logger cause codes remain searchable through the archive and app read boundary', async () => {
  const connectionError = Object.assign(new Error('private connection details'), {
    code: 'ECONNREFUSED',
  });
  const dependencyError = new Error('private dependency details', { cause: connectionError });
  const requestError = new Error('private request details', { cause: dependencyError });
  const line = formatProjectLog('error', 'handled_request_failed', 'A server operation failed.', {
    route: '/api/scanner',
    error: requestError,
    token: 'private-collector-token',
  });
  const archive = await createArchive();
  await archive.append([normalizeLog(line, 'app', 'blue', new Date().toISOString())]);
  const archived = archive.query({ ...query, since: 60, query: 'econnrefused' });
  assert.equal(archived.entries.length, 1);
  const snapshot = await getHealthSnapshot(
    query,
    { OBSERVABILITY_URL: 'http://collector', OBSERVABILITY_TOKEN: 'test-collector-token' },
    (async () =>
      Response.json({ ...fixture, logs: { ...fixture.logs, ...archived } })) as typeof fetch,
  );
  assert.equal(snapshot.logs.entries.length, 1);
  assert.deepEqual(snapshot.logs.entries[0].context?.context, {
    route: '/api/scanner',
    error: {
      name: 'Error',
      cause: { name: 'Error', cause: { name: 'Error', code: 'ECONNREFUSED' } },
    },
    token: '[REDACTED]',
  });
  assert.doesNotMatch(JSON.stringify(snapshot), /private-/);
});

test('a closed log sink cannot terminate the application', async () => {
  const moduleUrl = new URL('../lib/project-logger.ts', import.meta.url).href;
  for (const level of ['info', 'error']) {
    const child = spawn(
      process.execPath,
      [
        '--no-warnings',
        '--experimental-strip-types',
        '--input-type=module',
        '-e',
        `import { logProjectEvent } from ${JSON.stringify(moduleUrl)};
       setTimeout(() => logProjectEvent('${level}', 'test_event', 'Closed pipe'), 50);
       setTimeout(() => process.exit(0), 150);`,
      ],
      { stdio: ['ignore', 'pipe', 'pipe'] },
    );
    if (level === 'info') child.stdout.destroy();
    else child.stderr.destroy();
    const exitCode = await new Promise<number | null>((resolve, reject) => {
      child.once('error', reject);
      child.once('exit', resolve);
    });
    assert.equal(exitCode, 0, level);
  }
});
