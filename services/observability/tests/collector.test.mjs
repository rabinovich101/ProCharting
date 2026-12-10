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
import { appHealthUrl, publicHealthUrl, serviceReadinessUrl } from '../src/probes.mjs';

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
  // Chart alerts run as their own Compose project, infra/alerts.
  const alerts = SERVICE_DEFINITIONS.find((service) => service.id === 'alerts');
  const labels = (project, service) => ({
    Labels: {
      'com.docker.compose.project': project,
      'com.docker.compose.service': service,
    },
  });
  assert.equal(matchesService(labels('alerts', 'alerts'), alerts), true);
  assert.equal(matchesService(labels('alerts', 'worker'), alerts), false);
  assert.equal(matchesService(labels('unrelated', 'alerts'), alerts), false);
  assert.equal(matchesService(labels('alerts', 'alerts'), scanner), false);
  // The nightly refresh is `docker compose run` in the market-data project: a job, not an instance.
  const marketData = SERVICE_DEFINITIONS.find((service) => service.id === 'market-data');
  const oneOff = (value) => {
    const container = labels('market-data', 'market-data');
    container.Labels['com.docker.compose.oneoff'] = value;
    return container;
  };
  assert.equal(matchesService(labels('market-data', 'market-data'), marketData), true);
  assert.equal(matchesService(oneOff('False'), marketData), true);
  assert.equal(matchesService(oneOff('True'), marketData), false);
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

test("registry readiness URLs are plain HTTP to one of the service's own container names", () => {
  const byId = (id) => SERVICE_DEFINITIONS.find((service) => service.id === id);
  assert.equal(serviceReadinessUrl(byId('supabase-rest')), 'http://supabase-rest:3000/');
  assert.equal(
    serviceReadinessUrl(byId('supabase-functions')),
    'http://supabase-edge-functions:9000/hello',
  );
  assert.equal(serviceReadinessUrl(byId('scanner')), null);
  const names = ['supabase-rest'];
  for (const readinessUrl of [
    undefined,
    42,
    'not a url',
    'https://supabase-rest:3000/',
    'file:///etc/passwd',
    'http://user@supabase-rest:3000/',
    'http://user:secret@supabase-rest:3000/',
    'http://supabase-rest:3000/?probe=1',
    'http://supabase-rest:3000/?',
    'http://supabase-rest:3000/#ready',
    'http://supabase-kong:8000/',
    'http://supabase-rest.example.com/',
  ])
    assert.equal(serviceReadinessUrl({ names, readinessUrl }), null);
  assert.equal(serviceReadinessUrl({ readinessUrl: 'http://supabase-rest:3000/' }), null);
});

function dockerWith(containers, inspection) {
  return async (path) => {
    if (path.startsWith('/containers/json'))
      return { buffer: Buffer.from(JSON.stringify(containers)) };
    if (path.endsWith('/json')) return { buffer: Buffer.from(JSON.stringify(inspection)) };
    return { buffer: Buffer.from(`${new Date().toISOString()} info ready\n`) };
  };
}

async function readinessSnapshot(inspection, ready) {
  const probed = [];
  const container = { Id: 'c'.repeat(64), Names: ['/supabase-rest'], Labels: {} };
  const result = await collectSnapshot(parseFilters(new URLSearchParams('service=supabase-rest')), {
    readDocker: dockerWith([container], inspection),
    collectDiagnostics: async () => [],
    probeHttp: async (url) => {
      probed.push(url);
      return ready;
    },
  });
  return { service: result.services.find(({ id }) => id === 'supabase-rest'), probed };
}

test('a running container without a Docker health check is judged by its readiness URL', async () => {
  const running = {
    Config: { Tty: true },
    State: { Running: true, StartedAt: new Date().toISOString() },
  };
  const passed = await readinessSnapshot(running, true);
  assert.deepEqual(passed.probed, ['http://supabase-rest:3000/']);
  assert.equal(passed.service.status, 'healthy');
  assert.equal(
    passed.service.detail,
    'Readiness probe answered; the container defines no Docker health check.',
  );
  const failed = await readinessSnapshot(running, false);
  assert.equal(failed.service.status, 'degraded');
  assert.equal(failed.service.detail, 'Process is running; its readiness probe failed.');
  // Docker's own verdict wins whenever the image defines a health check.
  for (const [health, status] of [
    ['healthy', 'healthy'],
    ['unhealthy', 'degraded'],
    ['starting', 'degraded'],
  ]) {
    const checked = await readinessSnapshot(
      { ...running, State: { ...running.State, Health: { Status: health } } },
      true,
    );
    assert.deepEqual(checked.probed, []);
    assert.equal(checked.service.status, status);
  }
  const stopped = await readinessSnapshot({ ...running, State: { Running: false } }, true);
  assert.deepEqual(stopped.probed, []);
  assert.equal(stopped.service.status, 'unavailable');
});

test('an optional component that is not deployed is unconfigured, not unavailable', async () => {
  const result = await collectSnapshot(parseFilters(new URLSearchParams()), {
    readDocker: dockerWith([], {}),
    readJournal: async () => {
      throw new Error('no journal');
    },
    readAccessLog: async () => {
      throw new Error('no access log');
    },
    collectDiagnostics: async () => [],
    probeHttp: async () => false,
  });
  const detail = 'Optional component is not deployed on this host.';
  for (const id of ['supabase-analytics', 'supabase-vector']) {
    assert.deepEqual(
      [result.services.find((service) => service.id === id)].map(({ status, detail }) => ({
        status,
        detail,
      })),
      [{ status: 'unconfigured', detail }],
    );
    assert.deepEqual(
      result.logs.sources.find((source) => source.service === id),
      {
        service: id,
        status: 'unconfigured',
        detail,
      },
    );
  }
  // A required component that is missing stays unavailable.
  assert.equal(result.services.find(({ id }) => id === 'supabase-rest').status, 'unavailable');
  assert.equal(result.services.find(({ id }) => id === 'alerts').status, 'unavailable');
  // Without Docker, nothing can be said about an optional component either.
  const offline = await collectSnapshot(parseFilters(new URLSearchParams()), {
    readDocker: async () => {
      throw new Error('offline');
    },
    readJournal: async () => {
      throw new Error('offline');
    },
    readAccessLog: async () => {
      throw new Error('offline');
    },
    collectDiagnostics: async () => [],
  });
  const analytics = offline.services.find(({ id }) => id === 'supabase-analytics');
  assert.equal(analytics.status, 'unavailable');
  assert.equal(analytics.detail, 'Container runtime is unavailable.');
  assert.equal(
    offline.logs.sources.find(({ service }) => service === 'supabase-analytics').status,
    'unavailable',
  );
});
