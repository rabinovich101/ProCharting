import assert from 'node:assert/strict';
import { before, describe, test } from 'node:test';

import {
  OutageMonitor,
  createAppJwt,
  evaluateSites,
  probeSite,
  readConfig,
  runOutageCheck,
} from '../../infra/outage-monitor/outage-monitor.mjs';

const READY_URL = 'https://procharts.thefiscalwire.com/api/ready';
const NEWS_URL = 'https://thefiscalwire.com/api/health';
const BOT_LOGIN = 'procharts-outage-alert[bot]';
const MINUTE = 60_000;
const START_MS = Date.UTC(2026, 9, 21, 1, 35);

let privateKeyPem = '';
let publicKey;

before(async () => {
  const pair = await crypto.subtle.generateKey(
    {
      name: 'RSASSA-PKCS1-v1_5',
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: 'SHA-256',
    },
    true,
    ['sign', 'verify'],
  );
  const der = Buffer.from(await crypto.subtle.exportKey('pkcs8', pair.privateKey));
  const lines = der
    .toString('base64')
    .match(/.{1,64}/g)
    .join('\n');
  privateKeyPem = `-----BEGIN PRIVATE KEY-----\n${lines}\n-----END PRIVATE KEY-----\n`;
  publicKey = pair.publicKey;
});

function createEnv(overrides = {}) {
  return {
    SITE_URLS: `${READY_URL},${NEWS_URL}`,
    OUTAGE_MINUTES: '10',
    RECOVERY_MINUTES: '2',
    INCIDENT_KEY: 'site-outage',
    INCIDENT_TITLE: '[Outage] Public site unreachable',
    GITHUB_REPOSITORY: 'rabinovich101/ProCharting',
    INCIDENT_ASSIGNEE: 'rabinovich101',
    GITHUB_APP_CLIENT_ID: 'Iv23liTestClient',
    GITHUB_APP_PRIVATE_KEY: privateKeyPem,
    ...overrides,
  };
}

function createStorage() {
  const values = new Map();
  return {
    values,
    get: async (key) => structuredClone(values.get(key)),
    put: async (key, value) => {
      values.set(key, structuredClone(value));
    },
  };
}

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

/**
 * The sites answer from `siteStatus(url)`; api.github.com is an in-memory issue tracker that
 * checks which token each endpoint receives and can be told to fail one call.
 */
function createWorld() {
  const world = {
    siteStatus: () => 200,
    issues: [],
    calls: [],
    failNext: null,
  };
  world.fetch = async (input, init = {}) => {
    const url = new URL(typeof input === 'string' ? input : input.url);
    const method = init.method ?? 'GET';
    if (url.hostname !== 'api.github.com') {
      const status = world.siteStatus(url.href);
      if (status instanceof Error) throw status;
      return new Response('site', { status });
    }
    const path = url.pathname;
    world.calls.push(`${method} ${path}`);
    if (world.failNext && world.failNext === `${method} ${path}`) {
      world.failNext = null;
      return jsonResponse({ message: 'boom' }, 500);
    }
    const auth = init.headers?.Authorization ?? '';
    const appEndpoint =
      path === '/app' || path.endsWith('/installation') || path.startsWith('/app/');
    if (appEndpoint) {
      assert.match(auth, /^Bearer eyJ/, `${path} must use the app JWT`);
    } else {
      assert.equal(auth, 'Bearer installation-token', `${path} must use the installation token`);
    }
    if (method === 'GET' && path === '/repos/rabinovich101/ProCharting/installation') {
      return jsonResponse({ id: 77 });
    }
    if (method === 'GET' && path === '/app')
      return jsonResponse({ slug: 'procharts-outage-alert' });
    if (method === 'POST' && path === '/app/installations/77/access_tokens') {
      const body = JSON.parse(init.body);
      assert.deepEqual(body, { repositories: ['ProCharting'], permissions: { issues: 'write' } });
      return jsonResponse({ token: 'installation-token' });
    }
    if (method === 'GET' && path === '/repos/rabinovich101/ProCharting/issues') {
      assert.equal(url.searchParams.get('creator'), BOT_LOGIN);
      return jsonResponse(world.issues.filter((issue) => issue.user.login === BOT_LOGIN));
    }
    if (method === 'POST' && path === '/repos/rabinovich101/ProCharting/issues') {
      const issue = {
        number: world.issues.length + 101,
        user: { login: BOT_LOGIN },
        ...JSON.parse(init.body),
      };
      world.issues.push(issue);
      return jsonResponse(issue, 201);
    }
    const issueMatch = path.match(/^\/repos\/rabinovich101\/ProCharting\/issues\/(\d+)$/);
    const issue = issueMatch && world.issues.find((item) => item.number === Number(issueMatch[1]));
    if (issue && method === 'GET') return jsonResponse(issue);
    if (issue && method === 'PATCH') {
      Object.assign(issue, JSON.parse(init.body));
      return jsonResponse(issue);
    }
    return jsonResponse({ message: 'Not Found' }, 404);
  };
  return world;
}

/** Runs one check per simulated minute and returns the summaries. */
async function runMinutes({ world, storage, env = createEnv(), from, to }) {
  const summaries = [];
  for (let minute = from; minute <= to; minute += 1) {
    summaries.push(
      await runOutageCheck({
        storage,
        env,
        fetchImpl: world.fetch,
        nowMs: () => START_MS + minute * MINUTE,
      }),
    );
  }
  return summaries;
}

describe('probeSite', () => {
  test('counts only HTTP 200 as up', async () => {
    const statuses = [200, 530, 502, 503, 301];
    const results = [];
    for (const status of statuses) {
      results.push(
        await probeSite(READY_URL, { fetchImpl: async () => new Response('', { status }) }),
      );
    }
    assert.deepEqual(
      results.map(({ up, status, reason }) => ({ up, status, reason })),
      [
        { up: true, status: 200, reason: 'ok' },
        { up: false, status: 530, reason: 'http_error' },
        { up: false, status: 502, reason: 'http_error' },
        { up: false, status: 503, reason: 'http_error' },
        { up: false, status: 301, reason: 'http_error' },
      ],
    );
  });

  test('does not follow redirects', async () => {
    let redirect;
    await probeSite(READY_URL, {
      fetchImpl: async (_url, init) => {
        redirect = init.redirect;
        return new Response('', { status: 200 });
      },
    });
    assert.equal(redirect, 'manual');
  });

  test('classifies timeouts and network failures', async () => {
    const timeout = await probeSite(READY_URL, {
      fetchImpl: async () => {
        throw new DOMException('timed out', 'TimeoutError');
      },
    });
    const network = await probeSite(READY_URL, {
      fetchImpl: async () => {
        throw new TypeError('fetch failed');
      },
    });
    assert.deepEqual([timeout.reason, timeout.status], ['timeout', null]);
    assert.deepEqual([network.reason, network.status], ['network_error', null]);
  });
});

describe('evaluateSites', () => {
  const outageMs = 10 * MINUTE;
  const recoveryMs = 2 * MINUTE;
  const down = { up: false, status: 530, reason: 'http_error' };
  const up = { up: true, status: 200, reason: 'ok' };

  test('starts every site clock on the first check', () => {
    const result = evaluateSites({
      previous: { sites: {}, incident: null },
      results: { [READY_URL]: down },
      nowMs: START_MS,
      outageMs,
      recoveryMs,
    });
    assert.deepEqual(result.sites, { [READY_URL]: { up: false, since: START_MS } });
    assert.equal(result.sitesChanged, true);
    assert.equal(result.action, 'none');
  });

  test('opens only after a site has failed for the whole outage window', () => {
    const previous = { sites: { [READY_URL]: { up: false, since: START_MS } }, incident: null };
    const early = evaluateSites({
      previous,
      results: { [READY_URL]: down },
      nowMs: START_MS + 9 * MINUTE,
      outageMs,
      recoveryMs,
    });
    const late = evaluateSites({
      previous,
      results: { [READY_URL]: down },
      nowMs: START_MS + 10 * MINUTE,
      outageMs,
      recoveryMs,
    });
    assert.equal(early.action, 'none');
    assert.equal(early.sitesChanged, false);
    assert.equal(late.action, 'open');
  });

  test('does not reopen while the incident is open, and closes after the recovery window', () => {
    const incident = { key: 'site-outage', number: 101, open: true };
    const stillDown = evaluateSites({
      previous: { sites: { [READY_URL]: { up: false, since: START_MS } }, incident },
      results: { [READY_URL]: down },
      nowMs: START_MS + 30 * MINUTE,
      outageMs,
      recoveryMs,
    });
    const recovering = { sites: { [READY_URL]: { up: true, since: START_MS } }, incident };
    const tooSoon = evaluateSites({
      previous: recovering,
      results: { [READY_URL]: up },
      nowMs: START_MS + MINUTE,
      outageMs,
      recoveryMs,
    });
    const recovered = evaluateSites({
      previous: recovering,
      results: { [READY_URL]: up },
      nowMs: START_MS + 2 * MINUTE,
      outageMs,
      recoveryMs,
    });
    assert.equal(stillDown.action, 'none');
    assert.equal(tooSoon.action, 'none');
    assert.equal(recovered.action, 'close');
  });

  test('a flapping site restarts its clock and drops URLs no longer configured', () => {
    const result = evaluateSites({
      previous: {
        sites: {
          [READY_URL]: { up: false, since: START_MS },
          'https://removed.example/': { up: true, since: START_MS },
        },
        incident: null,
      },
      results: { [READY_URL]: up },
      nowMs: START_MS + 5 * MINUTE,
      outageMs,
      recoveryMs,
    });
    assert.deepEqual(result.sites, { [READY_URL]: { up: true, since: START_MS + 5 * MINUTE } });
    assert.equal(result.sitesChanged, true);
  });
});

describe('readConfig', () => {
  test('accepts the deployed configuration', () => {
    const config = readConfig(createEnv());
    assert.deepEqual(config.siteUrls, [READY_URL, NEWS_URL]);
    assert.equal(config.outageMs, 10 * MINUTE);
    assert.equal(config.marker, '<!-- procharts-site-outage:v1 -->');
  });

  test('rejects unsafe or missing settings', () => {
    assert.throws(() => readConfig(createEnv({ SITE_URLS: '' })), /SITE_URLS/);
    assert.throws(() => readConfig(createEnv({ SITE_URLS: 'http://x.example/' })), /HTTPS/);
    assert.throws(() => readConfig(createEnv({ SITE_URLS: 'https://u:p@x.example/' })), /HTTPS/);
    assert.throws(() => readConfig(createEnv({ OUTAGE_MINUTES: '0' })), /OUTAGE_MINUTES/);
    assert.throws(() => readConfig(createEnv({ RECOVERY_MINUTES: 'x' })), /RECOVERY_MINUTES/);
    assert.throws(() => readConfig(createEnv({ GITHUB_REPOSITORY: 'nope' })), /GITHUB_REPOSITORY/);
    assert.throws(() => readConfig(createEnv({ INCIDENT_ASSIGNEE: 'a b' })), /INCIDENT_ASSIGNEE/);
    assert.throws(() => readConfig(createEnv({ INCIDENT_KEY: 'Bad Key' })), /INCIDENT_KEY/);
  });
});

describe('createAppJwt', () => {
  test('signs an RS256 JWT GitHub accepts: back-dated, under 10 minutes, issued by the client ID', async () => {
    const jwt = await createAppJwt({
      clientId: 'Iv23liTestClient',
      privateKeyPem,
      nowMs: () => START_MS,
    });
    const [header, payload, signature] = jwt.split('.');
    const decode = (part) => JSON.parse(Buffer.from(part, 'base64url').toString('utf8'));
    assert.deepEqual(decode(header), { alg: 'RS256', typ: 'JWT' });
    const claims = decode(payload);
    assert.equal(claims.iss, 'Iv23liTestClient');
    assert.equal(claims.iat, START_MS / 1000 - 60);
    assert.ok(claims.exp - START_MS / 1000 < 600);
    const valid = await crypto.subtle.verify(
      'RSASSA-PKCS1-v1_5',
      publicKey,
      Buffer.from(signature, 'base64url'),
      new TextEncoder().encode(`${header}.${payload}`),
    );
    assert.equal(valid, true);
  });

  test('refuses the PKCS#1 key GitHub downloads and a missing key or client ID', async () => {
    await assert.rejects(
      createAppJwt({
        clientId: 'Iv1',
        privateKeyPem: '-----BEGIN RSA PRIVATE KEY-----\nAAAA\n-----END RSA PRIVATE KEY-----',
      }),
      /PKCS#1/,
    );
    await assert.rejects(createAppJwt({ clientId: 'Iv1', privateKeyPem: '' }), /not set/);
    await assert.rejects(createAppJwt({ clientId: '', privateKeyPem }), /CLIENT_ID/);
  });
});

describe('runOutageCheck', () => {
  test('opens one issue after ten minutes of 530s, closes it after two healthy minutes', async () => {
    const world = createWorld();
    const storage = createStorage();
    world.siteStatus = () => 530;

    const down = await runMinutes({ world, storage, from: 0, to: 11 });
    assert.deepEqual(
      down.map((summary) => summary.action),
      [
        'none',
        'none',
        'none',
        'none',
        'none',
        'none',
        'none',
        'none',
        'none',
        'none',
        'open',
        'none',
      ],
    );
    assert.equal(world.issues.length, 1);
    const [issue] = world.issues;
    assert.equal(issue.title, '[Outage] Public site unreachable');
    assert.deepEqual(issue.assignees, ['rabinovich101']);
    assert.ok(issue.body.startsWith('<!-- procharts-site-outage:v1 -->'));
    assert.match(
      issue.body,
      /procharts\.thefiscalwire\.com\/api\/ready: failing since 2026-10-21T01:35:00\.000Z \(last check: HTTP 530/,
    );
    assert.match(issue.body, /thefiscalwire\.com\/api\/health: failing since/);
    assert.deepEqual(down[10].incident, { key: 'site-outage', number: 101, open: true });

    world.siteStatus = () => 200;
    const recovery = await runMinutes({ world, storage, from: 12, to: 14 });
    assert.deepEqual(
      recovery.map((summary) => summary.action),
      ['none', 'none', 'close'],
    );
    assert.equal(issue.state, 'closed');
    assert.equal(issue.state_reason, 'completed');
    assert.match(
      issue.body,
      /Recovered: every site passed from 2026-10-21T01:47:00\.000Z to 2026-10-21T01:49:00\.000Z\./,
    );
    assert.equal(storage.values.get('state').incident.open, false);
  });

  test('a recurrence reopens the same issue instead of creating another', async () => {
    const world = createWorld();
    const storage = createStorage();
    world.siteStatus = () => 530;
    await runMinutes({ world, storage, from: 0, to: 10 });
    world.siteStatus = () => 200;
    await runMinutes({ world, storage, from: 11, to: 13 });
    assert.equal(world.issues[0].state, 'closed');

    world.siteStatus = (url) => (url === NEWS_URL ? 530 : 200);
    const again = await runMinutes({ world, storage, from: 20, to: 30 });
    assert.equal(again.at(-1).action, 'open');
    assert.equal(world.issues.length, 1);
    assert.equal(world.issues[0].state, 'open');
    assert.match(
      world.issues[0].body,
      /thefiscalwire\.com\/api\/health: failing since 2026-10-21T01:55:00\.000Z/,
    );
    assert.match(world.issues[0].body, /api\/ready: passing since/);
  });

  test("VM 102's three-minute daily reboot never reaches GitHub", async () => {
    const world = createWorld();
    const storage = createStorage();
    world.siteStatus = (url) => (url === READY_URL ? 530 : 200);
    await runMinutes({ world, storage, from: 0, to: 2 });
    world.siteStatus = (url) => (url === READY_URL ? 503 : 200);
    await runMinutes({ world, storage, from: 3, to: 3 });
    world.siteStatus = () => 200;
    const after = await runMinutes({ world, storage, from: 4, to: 20 });
    assert.ok(after.every((summary) => summary.action === 'none'));
    assert.deepEqual(world.calls, []);
  });

  test('a GitHub failure keeps the outage clock and retries the next minute', async () => {
    const world = createWorld();
    const storage = createStorage();
    world.siteStatus = () => 530;
    await runMinutes({ world, storage, from: 0, to: 9 });
    world.failNext = 'POST /app/installations/77/access_tokens';
    const [failed] = await runMinutes({ world, storage, from: 10, to: 10 });
    assert.equal(failed.ok, false);
    assert.match(failed.error, /access_tokens failed: HTTP 500/);
    assert.equal(storage.values.get('state').sites[READY_URL].since, START_MS);
    assert.equal(world.issues.length, 0);

    const [retried] = await runMinutes({ world, storage, from: 11, to: 11 });
    assert.equal(retried.ok, true);
    assert.equal(retried.action, 'open');
    assert.equal(world.issues.length, 1);
  });

  test('a lost create response is recovered from the issue list, not posted twice', async () => {
    const world = createWorld();
    const storage = createStorage();
    world.siteStatus = () => 530;
    await runMinutes({ world, storage, from: 0, to: 9 });
    const realFetch = world.fetch;
    world.fetch = async (input, init = {}) => {
      const response = await realFetch(input, init);
      if (init.method === 'POST' && String(input).endsWith('/issues')) {
        return jsonResponse({ message: 'gateway timeout' }, 504);
      }
      return response;
    };
    const [summary] = await runMinutes({ world, storage, from: 10, to: 10 });
    assert.equal(summary.ok, true);
    assert.deepEqual(summary.incident, { key: 'site-outage', number: 101, open: true });
    assert.equal(world.issues.length, 1);
  });

  test('a drill key never reuses the production issue', async () => {
    const world = createWorld();
    const storage = createStorage();
    world.siteStatus = () => 530;
    await runMinutes({ world, storage, from: 0, to: 10 });
    world.siteStatus = () => 200;
    await runMinutes({ world, storage, from: 11, to: 13 });

    const drillEnv = createEnv({
      INCIDENT_KEY: 'site-outage-drill',
      INCIDENT_TITLE: '[Outage drill]',
    });
    world.siteStatus = () => 404;
    await runMinutes({ world, storage, env: drillEnv, from: 20, to: 30 });
    assert.equal(world.issues.length, 2);
    assert.equal(world.issues[0].state, 'closed');
    assert.equal(world.issues[1].title, '[Outage drill]');
    assert.ok(world.issues[1].body.startsWith('<!-- procharts-site-outage-drill:v1 -->'));
  });
});

describe('OutageMonitor', () => {
  test('runs one check at a time', async () => {
    const monitor = new OutageMonitor({ storage: createStorage() }, createEnv());
    monitor.running = true;
    const response = await monitor.fetch();
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { ok: true, skipped: 'a check is already running' });
  });

  test('reports a misconfiguration as a failed check', async () => {
    const monitor = new OutageMonitor({ storage: createStorage() }, createEnv({ SITE_URLS: '' }));
    const response = await monitor.fetch();
    assert.equal(response.status, 500);
    assert.match((await response.json()).error, /SITE_URLS/);
    assert.equal(monitor.running, false);
  });
});
