import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { deliverAlerts } from '../src/alerts.mjs';
import { createArchive } from '../src/archive.mjs';
import { createObservabilityServer } from '../src/server.mjs';
import { collectSnapshot, normalizeLog, parseFilters } from '../src/snapshot.mjs';
import { redactText, redactValue } from '../src/redaction.mjs';
import { dockerLogLines, SERVICE_DEFINITIONS } from '../src/sources.mjs';

const token = 'a'.repeat(64);
const headers = { 'x-procharts-observability-token': token, 'content-type': 'application/json' };
const filters = parseFilters(new URLSearchParams('since=1440'));
const fixture = () => ({
  checkedAt: new Date().toISOString(),
  services: SERVICE_DEFINITIONS.map(({ id, name, description }) => ({
    id,
    name,
    description,
    status: 'degraded',
    detail: 'Fixture liveness',
  })),
  logs: {
    entries: [],
    sources: SERVICE_DEFINITIONS.map(({ id }) => ({
      service: id,
      status: 'available',
      detail: 'Readable',
    })),
    truncated: false,
  },
});
async function withServer(options, action) {
  const server = createObservabilityServer({ token, snapshot: async () => fixture(), ...options });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    await action(`http://127.0.0.1:${server.address().port}`);
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
}

test('journal metadata allowlist and message redaction close credential representations', () => {
  for (const command of [
    '--token SYNTHETIC_SECRET',
    '--token=SYNTHETIC_SECRET',
    '--token "SYNTHETIC SECRET"',
    "--password 'SYNTHETIC SECRET'",
    '--token SYNTHETIC\\ SECRET',
    '--token \\"SYNTHETIC SECRET\\"',
    '"--token" "SYNTHETIC SECRET"',
    "--token 'SYNTHETIC'\\''SECRET'",
    '--token "SYNTHETIC SECRET',
  ]) {
    assert.doesNotMatch(redactText(command), /SYNTHETIC|SECRET/);
    const entry = normalizeLog(
      JSON.stringify({
        MESSAGE: `ERR tunnel failed ${command}`,
        PRIORITY: '6',
        _SYSTEMD_UNIT: 'cloudflared.service',
        _CMDLINE: 'opaque-non-keyed-sensitive-value',
        _ENVIRON: 'opaque-environment',
        EXTRA_UNKNOWN: 'opaque-arbitrary-value',
      }),
      'cloudflared',
      'cloudflared.service',
      new Date().toISOString(),
    );
    assert.equal(entry.level, 'error');
    assert.equal(entry.context._SYSTEMD_UNIT, 'cloudflared.service');
    assert.doesNotMatch(JSON.stringify(entry), /SYNTHETIC|SECRET|opaque-/);
  }
  const ordinary = normalizeLog(
    '{"level":"info","message":"operation completed","requestId":"req-123","context":{"attempt":2}}',
    'app',
    'blue',
    new Date().toISOString(),
  );
  assert.equal(ordinary.context.requestId, 'req-123');
  assert.equal(ordinary.context.context.attempt, 2);
  assert.equal(ordinary.message, 'operation completed');
});

test('structured diagnostics survive archive replay and filtered snapshot reads', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'procharts-archive-diagnostics-'));
  try {
    const archive = await createArchive({ directory });
    const now = new Date().toISOString();
    const diagnostic = normalizeLog(
      JSON.stringify({
        time: now,
        service: 'app',
        level: 'error',
        event: 'handled_request_failed',
        message: 'A server operation could not complete.',
        context: {
          route: '/api/scanner',
          error: {
            name: 'Error',
            cause: { name: 'Error', cause: { name: 'Error', code: 'ECONNREFUSED' } },
          },
          nested: { token: 'synthetic-private-token' },
          deep: { one: { two: { three: { four: { five: 'over-depth-diagnostic' } } } } },
        },
      }),
      'app',
      'blue',
      now,
    );
    const qualityEntries = ['info', 'warn', 'error'].map((level) =>
      normalizeLog(
        JSON.stringify({
          time: now,
          service: 'data-quality',
          level,
          event: `quality_audit_${level}`,
          errorCode: '57014',
          findings: 2,
        }),
        'data-quality',
        'data-quality',
        now,
      ),
    );
    await archive.append([diagnostic], { lastCollectedAt: now });
    await archive.append([{ ...diagnostic, id: 'journal-diagnostic' }, ...qualityEntries]);
    const restored = await createArchive({ directory });
    await withServer({ archive: restored }, async (base) => {
      const response = await fetch(
        `${base}/snapshot?schema=2&service=app&level=error&query=ECONNREFUSED`,
        { headers },
      );
      assert.equal(response.status, 200);
      const snapshot = await response.json();
      assert.equal(snapshot.logs.entries.length, 2);
      for (const entry of snapshot.logs.entries) {
        assert.equal(entry.context.context.error.cause.cause.code, 'ECONNREFUSED');
        assert.equal(entry.context.context.nested.token, '[REDACTED]');
      }
      assert.doesNotMatch(
        JSON.stringify(snapshot),
        /synthetic-private-token|over-depth-diagnostic/,
      );
      for (const level of ['info', 'warn', 'error']) {
        const quality = await fetch(
          `${base}/snapshot?schema=2&service=data-quality&level=${level}&query=57014`,
          { headers },
        ).then((result) => result.json());
        assert.equal(quality.logs.entries.length, 1);
        assert.equal(quality.logs.entries[0].level, level);
        assert.equal(quality.logs.entries[0].message, `quality_audit_${level}`);
        assert.equal(quality.logs.entries[0].timestamp, now);
        assert.equal(quality.logs.entries[0].context.findings, 2);
      }
    });
    for (const filename of ['archive.json', 'events.jsonl']) {
      assert.doesNotMatch(
        await readFile(join(directory, filename), 'utf8'),
        /synthetic-private-token/,
      );
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('application severity outranks journal priority and stderr is metadata only', () => {
  const now = new Date().toISOString();
  assert.equal(
    normalizeLog('{"MESSAGE":"WRN retrying","PRIORITY":"6"}', 'app', 'app', now).level,
    'warn',
  );
  assert.equal(
    normalizeLog(
      '{"MESSAGE":"{\\"level\\":\\"info\\",\\"message\\":\\"error count zero\\"}","PRIORITY":"3"}',
      'app',
      'app',
      now,
    ).level,
    'info',
  );
  const unknown = normalizeLog('started process', 'app', 'app', now, 0, 'stderr');
  assert.equal(unknown.level, 'unknown');
  assert.equal(unknown.context.stream, 'stderr');
  assert.equal(
    normalizeLog('invalid provider candle omitted', 'market-data', 'market-data', now, 0, 'stderr')
      .level,
    'warn',
  );
});

test('durable archive redacts, survives restart, searches before result cap and isolates noisy services', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'procharts-archive-'));
  try {
    const archive = await createArchive({ directory, serviceEntryLimit: 700 });
    const now = new Date().toISOString();
    const entries = Array.from({ length: 650 }, (_, index) =>
      normalizeLog(
        JSON.stringify({
          level: index === 0 ? 'error' : 'info',
          message: `entry-${index}${index === 0 ? ' matching-error' : ''}`,
          timestamp: new Date(Date.now() - 1000 - index).toISOString(),
        }),
        'app',
        'blue',
        now,
      ),
    );
    const secret = normalizeLog(
      '{"level":"error","message":"failure --token SYNTHETIC_SECRET","context":{"argv":["SYNTHETIC_SECRET"]}}',
      'ci',
      'actions',
      now,
    );
    await archive.append([...entries, secret], { lastCollectedAt: now });
    await archive.append(
      Array.from({ length: 900 }, (_, index) => ({
        ...entries[0],
        id: `noise-${index}`,
        service: 'data-quality',
      })),
    );
    const restored = await createArchive({ directory, serviceEntryLimit: 700 });
    assert.equal(restored.query({ ...filters, service: 'app' }).entries.length, 500);
    assert.equal(
      restored.query({ ...filters, service: 'app', query: 'matching-error' }).entries.length,
      1,
    );
    assert.equal(restored.query({ ...filters, service: 'ci' }).entries.length, 1);
    assert.equal(restored.metadata().trimmed, true);
    assert.equal(restored.metadata().enabled, true);
    assert.doesNotMatch(
      await readFile(join(directory, 'archive.json'), 'utf8'),
      /SYNTHETIC_SECRET/,
    );
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('partial instance reads have explicit coverage and failed instance detail', async () => {
  const containers = ['a', 'b'].map((id) => ({
    Id: id.repeat(64),
    Names: [`/procharts-app-${id === 'a' ? 'blue' : 'green'}`],
  }));
  const result = await collectSnapshot(parseFilters(new URLSearchParams('service=app')), {
    collectDiagnostics: async () => [],
    probeHttp: async () => true,
    readDocker: async (path) => {
      if (path.startsWith('/containers/json'))
        return { buffer: Buffer.from(JSON.stringify(containers)) };
      if (path.includes('b'.repeat(64))) throw new Error('private error');
      if (path.endsWith('/json'))
        return {
          buffer: Buffer.from(
            '{"State":{"Running":true,"Health":{"Status":"healthy"}},"Config":{"Tty":true}}',
          ),
        };
      return { buffer: Buffer.from(`${new Date().toISOString()} INFO started\n`) };
    },
  });
  assert.equal(result.logs.sources[0].status, 'partial');
  assert.match(result.logs.sources[0].failures[0], /green/);
  assert.doesNotMatch(JSON.stringify(result), /private error/);
});

test('overlapping viewers share collection and failed refresh preserves archived logs', async () => {
  let finish;
  let calls = 0;
  const snapshot = async () => {
    calls += 1;
    if (calls > 1) throw new Error('failed');
    return new Promise((resolve) => {
      finish = resolve;
    });
  };
  await withServer({ snapshot, collectionIntervalMs: 0 }, async (origin) => {
    const first = fetch(`${origin}/snapshot?schema=2`, { headers });
    while (!finish) await new Promise((resolve) => setImmediate(resolve));
    const second = fetch(`${origin}/snapshot?schema=2`, { headers });
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(calls, 1);
    const value = fixture();
    value.logs.entries = [normalizeLog('ERR synthetic failure', 'app', 'blue', value.checkedAt)];
    finish(value);
    for (const response of await Promise.all([first, second])) {
      assert.equal(response.status, 200);
      assert.equal((await response.json()).logs.entries.length, 1);
    }
    const stale = await (await fetch(`${origin}/snapshot?schema=2`, { headers })).json();
    assert.equal(stale.collection.status, 'stale');
    assert.equal(stale.logs.entries.length, 1);
  });
});

test('event ingestion authenticates, validates, persists redacted data and exposes client coverage', async () => {
  await withServer({}, async (origin) => {
    const body = JSON.stringify({
      events: [
        {
          service: 'web-client',
          level: 'error',
          event: 'client_failure',
          message: '--token SYNTHETIC_SECRET',
          heartbeat: true,
        },
      ],
    });
    assert.equal((await fetch(`${origin}/events`, { method: 'POST', body })).status, 401);
    assert.equal(
      (await fetch(`${origin}/events`, { method: 'POST', headers, body: '{' })).status,
      400,
    );
    assert.equal((await fetch(`${origin}/events`, { method: 'POST', headers, body })).status, 202);
    assert.equal(
      (
        await fetch(`${origin}/events`, {
          method: 'POST',
          headers,
          body: JSON.stringify({ events: [{ service: 'arbitrary', level: 'info', event: 'bad' }] }),
        })
      ).status,
      400,
    );
    const response = await fetch(`${origin}/snapshot?schema=2&service=web-client`, { headers });
    const output = await response.json();
    assert.equal(output.logs.sources[0].status, 'available');
    assert.equal(output.logs.entries.length, 1);
    assert.doesNotMatch(JSON.stringify(output), /SYNTHETIC_SECRET/);
    const legacy = await (await fetch(`${origin}/snapshot?service=mobile`, { headers })).json();
    assert.equal(legacy.logs.sources[0].status, 'unavailable');
    assert.equal(legacy.logs.sources[0].completeness, 'unconfigured');
  });
});

test('logical services are healthy on fresh telemetry, degraded when stale, unconfigured without any', async () => {
  await withServer({}, async (origin) => {
    const minutesAgo = (minutes) => new Date(Date.now() - minutes * 60_000).toISOString();
    const events = [
      { service: 'web-client', timestamp: minutesAgo(1) },
      { service: 'mobile', timestamp: minutesAgo(20) },
      // CI allows 48 hours between workflow events.
      { service: 'ci', timestamp: minutesAgo(20) },
    ].map((event) => ({ ...event, level: 'info', event: 'heartbeat', heartbeat: true }));
    assert.equal(
      (
        await fetch(`${origin}/events`, {
          method: 'POST',
          headers,
          body: JSON.stringify({ events }),
        })
      ).status,
      202,
    );
    const output = await (await fetch(`${origin}/snapshot?schema=2`, { headers })).json();
    const service = (id) => output.services.find((item) => item.id === id);
    const source = (id) => output.logs.sources.find((item) => item.service === id);
    assert.equal(service('web-client').status, 'healthy');
    assert.equal(source('web-client').status, 'available');
    assert.match(service('web-client').detail, /^Telemetry received\. Last event /);
    assert.equal(service('mobile').status, 'degraded');
    assert.equal(source('mobile').status, 'stale');
    assert.match(service('mobile').detail, /^Telemetry is stale\. Last event /);
    assert.equal(service('ci').status, 'healthy');
    assert.equal(service('mcp-client').status, 'unconfigured');
    assert.equal(source('mcp-client').status, 'unconfigured');
    assert.equal(
      service('mcp-client').detail,
      'No telemetry received; this surface is not monitored yet.',
    );
  });
});

test('background collection persists without dashboard requests and passive candidates do not write', async () => {
  const archive = await createArchive();
  await withServer({ archive, background: true, collectionIntervalMs: 20 }, async () => {
    for (let attempt = 0; attempt < 20 && !archive.getState().lastCollectedAt; attempt += 1)
      await new Promise((resolve) => setTimeout(resolve, 10));
    assert.ok(archive.getState().lastCollectedAt);
  });
  const passiveArchive = await createArchive();
  await withServer({ archive: passiveArchive, passive: true, background: true }, async (origin) => {
    assert.equal((await fetch(`${origin}/snapshot`, { headers })).status, 200);
    assert.equal(passiveArchive.getState().lastCollectedAt, undefined);
    assert.equal((await (await fetch(`${origin}/health`)).json()).active, false);
    assert.equal((await fetch(`${origin}/activate`, { method: 'POST', headers })).status, 200);
    assert.ok(passiveArchive.getState().lastCollectedAt);
    assert.equal((await (await fetch(`${origin}/health`)).json()).active, true);
  });
});

test('split Docker frames preserve individual stdout and stderr messages', () => {
  const lines = dockerLogLines([
    { stream: 'stdout', text: '{"level":"in' },
    { stream: 'stderr', text: 'WARN retry\n' },
    { stream: 'stdout', text: 'fo","message":"ready"}\n' },
  ]);
  assert.deepEqual(lines, [
    { stream: 'stderr', line: 'WARN retry' },
    { stream: 'stdout', line: '{"level":"info","message":"ready"}' },
  ]);
});

test('authorization schemes and sensitive object keys are redacted before credentials lose their label', async () => {
  const secret = 'fixture-credential';
  for (const text of [
    'Authorization: Bearer fixture-credential',
    'authorization=Basic fixture-credential',
  ])
    assert.doesNotMatch(redactText(text), /fixture-credential/);
  const value = {
    context: { 'token=fixture-credential': 'ignored', 'person@example.test': 1 },
    message: 'Authorization: Bearer fixture-credential',
  };
  assert.doesNotMatch(JSON.stringify(redactValue(value)), /fixture-credential|person@example/);
  const now = new Date().toISOString();
  for (const record of [value, { MESSAGE: value.message, PRIORITY: '6' }]) {
    const entry = normalizeLog(JSON.stringify(record), 'app', 'blue', now);
    const archive = await createArchive();
    await archive.append([entry]);
    assert.doesNotMatch(JSON.stringify(archive.query(filters)), new RegExp(secret));
  }
});

test('alert delivery bounds each pass, retries failures and sends resolution once', async () => {
  const openedAt = new Date().toISOString();
  const incidents = Array.from({ length: 5 }, (_, index) => ({
    id: `incident-${index}`,
    checkId: `check-${index}`,
    status: 'open',
    openedAt,
  }));
  const calls = [];
  const config = {
    webhook: 'https://alerts.example.test/hook',
    token,
    fetchImpl: async (_url, request) => {
      calls.push(JSON.parse(request.body));
      return new Response('', { status: 202 });
    },
  };
  const first = await deliverAlerts(incidents, {}, config);
  assert.equal(calls.length, 2);
  assert.equal(first.alerts.status, 'degraded');
  const second = await deliverAlerts(incidents, first.alertDeliveries, config);
  assert.equal(calls.length, 4);
  const third = await deliverAlerts(incidents, second.alertDeliveries, config);
  assert.equal(calls.length, 5);
  assert.equal(third.alerts.status, 'healthy');
  await deliverAlerts(incidents, third.alertDeliveries, config);
  assert.equal(calls.length, 5);
  incidents[0].status = 'resolved';
  const failed = await deliverAlerts(incidents, third.alertDeliveries, {
    ...config,
    fetchImpl: async () => new Response('', { status: 503 }),
  });
  assert.equal(failed.alerts.status, 'degraded');
  const resolved = await deliverAlerts(incidents, failed.alertDeliveries, config);
  assert.equal(calls.length, 6);
  assert.equal(resolved.alerts.status, 'healthy');
  assert.equal(
    (await deliverAlerts(incidents, {}, { ...config, webhook: 'http://invalid.example.test' }))
      .alerts.status,
    'degraded',
  );
  assert.equal(calls.length, 6);
});

test('failed diagnostic collection stays visible without discarding collected logs', async () => {
  const unavailable = async () => {
    throw new Error('private details');
  };
  const snapshot = await collectSnapshot(filters, {
    collectDiagnostics: unavailable,
    readDocker: unavailable,
    readJournal: unavailable,
    readAccessLog: unavailable,
  });
  assert.equal(snapshot.checks[0].status, 'unavailable');
  assert.doesNotMatch(JSON.stringify(snapshot), /private details/);
});

test('stale snapshots respond immediately while refresh remains pending', async () => {
  let calls = 0;
  let finishRefresh;
  await withServer(
    {
      collectionIntervalMs: 0,
      snapshot: async () => {
        calls += 1;
        if (calls === 1) return fixture();
        return new Promise((resolve) => {
          finishRefresh = resolve;
        });
      },
    },
    async (origin) => {
      await fetch(`${origin}/snapshot?schema=2`, { headers });
      const response = await fetch(`${origin}/snapshot?schema=2`, {
        headers,
        signal: AbortSignal.timeout(200),
      });
      assert.equal(response.status, 200);
      assert.equal((await response.json()).collection.status, 'stale');
      assert.equal(calls, 2);
      finishRefresh(fixture());
    },
  );
});

test('structured command metadata is omitted while distinct request contexts retain separate event IDs', () => {
  const redacted = redactValue({
    _ENV: 'opaque-secret',
    command: ['opaque-secret'],
    args: ['opaque-secret'],
    arguments: 'opaque-secret',
  });
  assert.doesNotMatch(JSON.stringify(redacted), /opaque-secret/);
  const now = new Date().toISOString();
  const first = normalizeLog(
    '{"message":"request failed","requestId":"first"}',
    'app',
    'blue',
    now,
  );
  const second = normalizeLog(
    '{"message":"request failed","requestId":"second"}',
    'app',
    'blue',
    now,
  );
  assert.notEqual(first.id, second.id);
});

test('event ingestion rejects oversized bodies and per-source event bursts', async () => {
  await withServer({}, async (origin) => {
    const oversized = await fetch(`${origin}/events`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ padding: 'x'.repeat(70000) }),
    });
    assert.equal(oversized.status, 413);
    const events = Array.from({ length: 50 }, (_, index) => ({
      service: 'ci',
      level: 'info',
      event: `build_${index}`,
    }));
    for (let index = 0; index < 4; index += 1)
      assert.equal(
        (
          await fetch(`${origin}/events`, {
            method: 'POST',
            headers,
            body: JSON.stringify({ events }),
          })
        ).status,
        202,
      );
    assert.equal(
      (
        await fetch(`${origin}/events`, {
          method: 'POST',
          headers,
          body: JSON.stringify({ events }),
        })
      ).status,
      429,
    );
  });
});

test('passive deployment preflight collects its own sources instead of trusting a fresh prior checkpoint', async () => {
  const archive = await createArchive();
  await archive.append([], { latestSnapshot: fixture() });
  let collections = 0;
  await withServer(
    {
      archive,
      passive: true,
      snapshot: async () => {
        collections += 1;
        return fixture();
      },
    },
    async (origin) => {
      assert.equal((await fetch(`${origin}/snapshot?schema=2`, { headers })).status, 200);
      assert.equal(collections, 1);
    },
  );
});
