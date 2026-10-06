import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test } from 'node:test';
import { redactLogValue, redactText } from '../src/redaction.mjs';
import {
  collectSnapshot,
  normalizeLog,
  parseFilters,
  summarizeContainerHealth,
} from '../src/snapshot.mjs';
import {
  decodeDockerLogs,
  matchesService,
  readDocker,
  readRetainedDockerLogs,
  SERVICE_DEFINITIONS,
} from '../src/sources.mjs';
import { createObservabilityServer } from '../src/server.mjs';
import { appHealthUrl, publicHealthUrl } from '../src/probes.mjs';

test('nested credentials, request payloads and common plaintext credentials are redacted', () => {
  const value = redactLogValue({
    event: 'request_failed',
    nested: {
      password: 'private',
      authorization: 'Bearer private',
      body: 'private',
      email: 'private@example.com',
    },
    message: 'postgres://user:password@db/db Bearer abc.def secret=hidden someone@example.com',
  });
  assert.equal(value.event, 'request_failed');
  assert.equal(value.nested.password, '[REDACTED]');
  assert.equal(value.nested.body, '[REDACTED]');
  assert.doesNotMatch(JSON.stringify(value), /private|hidden|abc\.def|someone@example/);
  assert.equal(
    redactText('https://example.com/api?key=hidden'),
    'https://example.com/api?[REDACTED]',
  );
  const identities = redactLogValue({
    userId: 'private',
    user_id: 'private',
    username: 'private',
    clientIp: 'private',
    remote_ip: 'private',
    setCookie: 'private',
    sessionId: 'private',
    headers: 'private',
    request: { uri: '/auth/callback?code=private' },
  });
  assert.doesNotMatch(JSON.stringify(identities), /private/);
  assert.equal(identities.request.uri, '/auth/callback');
  assert.doesNotMatch(
    redactText('access_key_id=EXAMPLE_VALUE private_key=EXAMPLE_PRIVATE_VALUE'),
    /EXAMPLE/,
  );
});

test('oversized Docker tails retry a smaller window and keep the latest error', async () => {
  const lines = Array.from({ length: 400 }, (_, index) => `${index} ${'x'.repeat(1100)}\n`);
  lines.push('error newest-error-marker\n');
  const requests = [];
  const docker = async (path) => {
    const tail = Number(new URL(path, 'http://localhost').searchParams.get('tail'));
    requests.push(tail);
    const buffer = Buffer.from(lines.slice(-tail).join(''));
    return { buffer: buffer.subarray(0, 262144), truncated: buffer.length >= 262144 };
  };
  const result = await readRetainedDockerLogs(
    docker,
    'a'.repeat(64),
    0,
    new AbortController().signal,
  );
  assert.deepEqual(requests, [300, 150]);
  assert.match(result.buffer.toString('utf8'), /newest-error-marker/);
  assert.equal(result.truncated, true);
});

test('Docker selection refuses unrelated projects, and API refuses mutations or arbitrary reads', async () => {
  const scanner = SERVICE_DEFINITIONS.find((service) => service.id === 'scanner');
  assert.equal(
    matchesService(
      {
        Labels: {
          'com.docker.compose.service': 'scanner',
          'com.docker.compose.project': 'scanner',
        },
      },
      scanner,
    ),
    true,
  );
  assert.equal(
    matchesService(
      {
        Labels: {
          'com.docker.compose.service': 'scanner',
          'com.docker.compose.project': 'unrelated',
        },
      },
      scanner,
    ),
    false,
  );
  // The VM's Redis is its own Compose project, infra/redis.
  const redis = SERVICE_DEFINITIONS.find((service) => service.id === 'redis');
  assert.equal(
    matchesService(
      {
        Labels: {
          'com.docker.compose.service': 'redis',
          'com.docker.compose.project': 'redis',
        },
      },
      redis,
    ),
    true,
  );
  await assert.rejects(readDocker('/containers/abc/exec'), /Unsupported Docker read/);
  await assert.rejects(readDocker('/images/json'), /Unsupported Docker read/);
});

test('Docker multiplexed output and structured logger events retain useful metadata', () => {
  const timestamp = new Date().toISOString();
  const content = Buffer.from(
    `${timestamp} {"level":"warn","event":"retry","context":{"token":"hidden","attempt":2}}\n`,
  );
  const header = Buffer.alloc(8);
  header[0] = 2;
  header.writeUInt32BE(content.length, 4);
  const frames = decodeDockerLogs(Buffer.concat([header, content]));
  assert.equal(frames[0].stream, 'stderr');
  const entry = normalizeLog(frames[0].text.trim(), 'scanner', 'scanner-1', timestamp);
  assert.equal(entry.timestamp, timestamp);
  assert.equal(entry.level, 'warn');
  assert.equal(entry.message, 'retry');
  assert.equal(entry.context.context.token, '[REDACTED]');
  assert.equal(entry.context.context.attempt, 2);
});

test('running processes do not imply readiness and down instances remain visible', () => {
  assert.equal(summarizeContainerHealth([{}], [{ State: { Running: true } }]).status, 'degraded');
  assert.equal(
    summarizeContainerHealth([{}], [{ State: { Running: true, Health: { Status: 'unhealthy' } } }])
      .status,
    'degraded',
  );
  assert.equal(
    summarizeContainerHealth([{}], [{ State: { Running: true, Health: { Status: 'healthy' } } }])
      .status,
    'healthy',
  );
  assert.equal(
    summarizeContainerHealth([{}], [{ State: { Running: false } }]).status,
    'unavailable',
  );
});

test('log filters have fixed service, severity, time and search bounds', () => {
  assert.deepEqual(parseFilters(new URLSearchParams()), {
    service: '',
    level: 'all',
    query: '',
    since: 60,
  });
  for (const value of [
    'service=unrelated',
    'level=fatal',
    'since=0',
    'since=9999',
    `query=${'a'.repeat(201)}`,
  ])
    assert.throws(() => parseFilters(new URLSearchParams(value)));
});

test('health targets are fixed app names and an origin without paths, credentials or redirects', () => {
  assert.equal(appHealthUrl('procharts-app-blue'), 'http://procharts-app-blue:3000/api/health');
  assert.equal(appHealthUrl('unrelated-host'), null);
  assert.equal(
    publicHealthUrl('https://charts.example.com'),
    'https://charts.example.com/api/health',
  );
  for (const value of [
    'http://charts.example.com',
    'https://secret@charts.example.com',
    'https://charts.example.com/path',
    'https://charts.example.com?url=internal',
  ])
    assert.equal(publicHealthUrl(value), null);
});

test('a failed inspection cannot hide behind a healthy instance', () => {
  const inspection = { State: { Running: true, Health: { Status: 'healthy' } } };
  assert.equal(summarizeContainerHealth([{}, {}], [inspection]).status, 'degraded');
});

test('a missing runtime yields a complete inventory and unavailable sources', async () => {
  const unavailable = async () => {
    throw new Error('private host details');
  };
  const result = await collectSnapshot(parseFilters(new URLSearchParams()), {
    readDocker: unavailable,
    readJournal: unavailable,
    readAccessLog: unavailable,
  });
  assert.equal(result.services.length, SERVICE_DEFINITIONS.length);
  assert.equal(result.logs.sources.length, SERVICE_DEFINITIONS.length);
  assert.equal(result.services.find((service) => service.id === 'scanner').status, 'unavailable');
  assert.equal(
    result.logs.sources.every((source) => ['unavailable', 'unconfigured'].includes(source.status)),
    true,
  );
  assert.doesNotMatch(JSON.stringify(result), /private host details/);
});

test('snapshot applies filters after redaction and reports truncated retained tails', async () => {
  const identifier = 'a'.repeat(64);
  const timestamp = new Date().toISOString();
  const container = {
    Id: identifier,
    Names: ['/scanner-scanner-1'],
    Labels: { 'com.docker.compose.project': 'scanner', 'com.docker.compose.service': 'scanner' },
  };
  const docker = async (path) => {
    if (path.startsWith('/containers/json'))
      return { buffer: Buffer.from(JSON.stringify([container])) };
    if (path.endsWith('/json'))
      return {
        buffer: Buffer.from(
          JSON.stringify({
            Config: { Tty: true },
            State: { Running: true, Health: { Status: 'healthy' }, StartedAt: timestamp },
          }),
        ),
      };
    return {
      buffer: Buffer.from(
        `${timestamp} {"level":"error","message":"scan failed","password":"hidden"}\n${timestamp} info scan started\n`,
      ),
      truncated: true,
    };
  };
  const result = await collectSnapshot(
    parseFilters(new URLSearchParams('service=scanner&level=error&query=failed')),
    { readDocker: docker },
  );
  assert.equal(result.logs.entries.length, 1);
  assert.equal(result.logs.entries[0].level, 'error');
  assert.equal(result.logs.truncated, true);
  assert.equal(result.services.length, SERVICE_DEFINITIONS.length);
  assert.doesNotMatch(JSON.stringify(result.logs), /hidden/);
});

test('HTTP boundary authenticates logs, rejects writes and bounds concurrent collection', async () => {
  let finish;
  const token = 'a'.repeat(64);
  const server = createObservabilityServer({
    token,
    snapshot: () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = `http://127.0.0.1:${server.address().port}`;
  try {
    assert.equal((await fetch(`${origin}/health`)).status, 200);
    assert.equal((await fetch(`${origin}/snapshot`)).status, 401);
    assert.equal((await fetch(`${origin}/snapshot`, { method: 'POST' })).status, 405);
    const headers = { 'x-procharts-observability-token': token };
    assert.equal((await fetch(`${origin}/snapshot?service=arbitrary`, { headers })).status, 400);
    const first = fetch(`${origin}/snapshot`, { headers });
    while (!finish) await new Promise((resolve) => setImmediate(resolve));
    const second = fetch(`${origin}/snapshot`, { headers });
    finish({
      checkedAt: new Date().toISOString(),
      services: [],
      logs: { entries: [], sources: [] },
    });
    assert.equal((await first).status, 200);
    assert.equal((await second).status, 200);
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
});
