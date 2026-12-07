import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

import {
  EPISODE_RESET_MARKER,
  INCIDENT_MARKER,
  assessRegistration,
  fetchRegistration,
  findDomainIncident,
  planDomainIncident,
  runDomainMonitor,
} from '../domain-registration-monitor.mjs';

// The registry's answer at 2026-12-01 19:23Z, four hours after the registration expired.
const expiredRecord = JSON.parse(
  await readFile(
    new URL('./fixtures/rdap-thefiscalwire-com-expired.json', import.meta.url),
    'utf8',
  ),
);
const DAY_MS = 86_400_000;
const EXPIRES_MS = Date.parse('2026-12-01T15:04:51Z');
const EXPECTED = ['ben.ns.cloudflare.com', 'itzel.ns.cloudflare.com'];
const BOT = { login: 'github-actions[bot]', type: 'Bot' };

function recordWith({ expiresAt, nameservers } = {}) {
  const record = structuredClone(expiredRecord);
  if (expiresAt) {
    record.events.find((event) => event.eventAction === 'expiration').eventDate = expiresAt;
  }
  if (nameservers) {
    record.nameservers = nameservers.map((ldhName) => ({ objectClassName: 'nameserver', ldhName }));
  }
  return record;
}

// Registry answers use upper case, so the healthy record keeps it to prove the compare ignores case.
const healthyRecord = recordWith({
  expiresAt: '2027-12-01T15:04:51Z',
  nameservers: ['BEN.NS.CLOUDFLARE.COM', 'ITZEL.NS.CLOUDFLARE.COM'],
});

async function assess(record, nowMs) {
  const registration = await fetchRegistration({
    domain: 'tradingvoo.com',
    fetchImpl: async () => new Response(JSON.stringify(record)),
  });
  return assessRegistration({ registration, expectedNameservers: EXPECTED, nowMs });
}

test('the real expired answer reports expired and a changed delegation', async () => {
  const assessment = await assess(expiredRecord, Date.parse('2026-12-01T19:23:43Z'));
  assert.equal(assessment.healthy, false);
  assert.equal(assessment.expiryStage, 'expired');
  assert.equal(assessment.delegationChanged, true);
  assert.deepEqual(assessment.nameservers, [
    'dns101.registrar-servers.com',
    'dns102.registrar-servers.com',
  ]);
  assert.equal(assessment.expiresAt, '2026-12-01T15:04:51.000Z');
});

test('healthy needs more than 30 days and the expected pair in any case or order', async () => {
  const healthy = await assess(healthyRecord, EXPIRES_MS);
  assert.equal(healthy.healthy, true);
  assert.equal(healthy.expiryStage, null);
  assert.equal(healthy.delegationChanged, false);
  const reordered = recordWith({
    expiresAt: '2027-12-01T15:04:51Z',
    nameservers: ['itzel.ns.cloudflare.com.', 'Ben.NS.Cloudflare.com'],
  });
  assert.equal((await assess(reordered, EXPIRES_MS)).healthy, true);
});

test('each expiry stage starts at its exact boundary', async () => {
  const record = recordWith({ nameservers: EXPECTED });
  const at = (msLeft) => assess(record, EXPIRES_MS - msLeft);
  assert.equal((await at(30 * DAY_MS + 1)).healthy, true);
  for (const [days, stage] of [
    [30, 'days_30'],
    [14, 'days_14'],
    [7, 'days_7'],
    [3, 'days_3'],
    [1, 'days_1'],
  ]) {
    const onBoundary = await at(days * DAY_MS);
    assert.equal(onBoundary.healthy, false, `${days} days is unhealthy`);
    assert.equal(onBoundary.expiryStage, stage);
    assert.equal(onBoundary.daysLeft, days);
    assert.equal(onBoundary.delegationChanged, false);
  }
  assert.equal((await at(15 * DAY_MS)).expiryStage, 'days_30');
  assert.equal((await at(1)).expiryStage, 'days_1');
  assert.equal((await at(0)).expiryStage, 'expired');
  assert.equal((await at(-5 * DAY_MS)).expiryStage, 'expired');
});

test('a far expiry with the wrong nameservers stays unhealthy', async () => {
  const record = recordWith({
    expiresAt: '2027-12-01T15:04:51Z',
    nameservers: ['ns1.lander.d.parity.domains', 'ns2.lander.d.parity.domains'],
  });
  const assessment = await assess(record, EXPIRES_MS);
  assert.equal(assessment.expiryStage, null);
  assert.equal(assessment.delegationChanged, true);
  assert.equal(assessment.healthy, false);
  const onlyOne = recordWith({ expiresAt: '2027-12-01T15:04:51Z', nameservers: [EXPECTED[0]] });
  assert.equal((await assess(onlyOne, EXPIRES_MS)).healthy, false);
  const extra = recordWith({
    expiresAt: '2027-12-01T15:04:51Z',
    nameservers: [...EXPECTED, 'ns3.example.com'],
  });
  assert.equal((await assess(extra, EXPIRES_MS)).healthy, false);
});

test('the right nameservers do not hide an expired registration', async () => {
  const assessment = await assess(recordWith({ nameservers: EXPECTED }), EXPIRES_MS + DAY_MS);
  assert.equal(assessment.delegationChanged, false);
  assert.equal(assessment.expiryStage, 'expired');
  assert.equal(assessment.healthy, false);
});

test('an unreadable registry answer throws', async () => {
  const read = (fetchImpl) => fetchRegistration({ domain: 'tradingvoo.com', fetchImpl });
  const noExpiration = structuredClone(expiredRecord);
  noExpiration.events = noExpiration.events.filter((event) => event.eventAction !== 'expiration');
  const badDate = recordWith({ expiresAt: 'not a date' });
  const noNameservers = structuredClone(expiredRecord);
  delete noNameservers.nameservers;
  const emptyNameservers = recordWith({ nameservers: [] });
  const blankNameserver = recordWith({ nameservers: [''] });
  for (const record of [noExpiration, badDate, noNameservers, emptyNameservers, blankNameserver]) {
    await assert.rejects(
      read(async () => new Response(JSON.stringify(record))),
      /no readable/,
    );
  }
  for (const status of [404, 429, 503]) {
    await assert.rejects(
      read(async () => new Response('{}', { status })),
      /HTTP/,
    );
  }
  await assert.rejects(
    read(async () => new Response('<html>')),
    SyntaxError,
  );
  await assert.rejects(
    read(async () => {
      throw new TypeError('fetch failed');
    }),
    /fetch failed/,
  );
});

test('the registry request asks for RDAP JSON, refuses redirects and has a deadline', async () => {
  let request;
  await fetchRegistration({
    domain: 'tradingvoo.com',
    fetchImpl: async (url, init) => {
      request = { url, init };
      return new Response(JSON.stringify(expiredRecord));
    },
  });
  assert.equal(request.url, 'https://rdap.verisign.com/com/v1/domain/tradingvoo.com');
  assert.equal(request.init.headers.Accept, 'application/rdap+json');
  assert.equal(request.init.headers.Authorization, undefined);
  assert.equal(request.init.redirect, 'error');
  assert.ok(request.init.signal instanceof AbortSignal);
});

test('incident lookup ignores pull requests and issues written by people', async () => {
  const calls = [];
  const incident = await findDomainIncident(async (method, path) => {
    calls.push(path);
    if (path.endsWith('page=1')) {
      return [
        { number: 300, body: INCIDENT_MARKER, user: BOT, pull_request: {} },
        { number: 200, body: INCIDENT_MARKER, user: { login: 'someone' } },
        ...Array.from({ length: 98 }, (_, index) => ({ number: index + 100, body: '', user: BOT })),
      ];
    }
    return [{ number: 9, state: 'closed', body: `${INCIDENT_MARKER}\n`, user: BOT }];
  });
  assert.equal(incident.number, 9);
  assert.equal(calls.length, 2);
  assert.ok(calls.every((path) => path.includes('state=all')));
});

test('a first run that finds the domain expired announces one comment, not every stage', () => {
  const plan = planDomainIncident({
    incident: null,
    comments: [],
    assessment: { healthy: false, expiryStage: 'expired', delegationChanged: true },
  });
  assert.deepEqual(plan, { action: 'create', newStages: ['expired', 'delegation_changed'] });
});

/** A fake GitHub holding one repository's issues and comments, to run the monitor end to end. */
function createFakeGitHub() {
  const state = { issues: [], comments: new Map(), writes: [] };
  const fetchImpl = async (url, init = {}) => {
    if (url.startsWith('https://rdap.verisign.com/')) {
      assert.equal(init.headers.Authorization, undefined, 'the token never reaches the registry');
      return new Response(JSON.stringify(state.record));
    }
    assert.ok(url.startsWith('https://api.github.com/repos/owner/repository/'));
    assert.equal(init.headers.Authorization, 'Bearer test-token');
    const path = new URL(url).pathname.replace('/repos/owner/repository', '');
    const method = init.method ?? 'GET';
    if (method === 'GET' && path === '/issues') {
      return new Response(JSON.stringify([...state.issues].reverse()));
    }
    const commentsMatch = path.match(/^\/issues\/(\d+)\/comments$/);
    if (method === 'GET' && commentsMatch) {
      return new Response(JSON.stringify(state.comments.get(Number(commentsMatch[1])) ?? []));
    }
    const body = JSON.parse(init.body);
    state.writes.push({ method, path, body });
    if (method === 'POST' && path === '/issues') {
      const issue = { ...body, number: state.issues.length + 1, user: BOT };
      state.issues.push(issue);
      return new Response(JSON.stringify(issue), { status: 201 });
    }
    if (method === 'POST' && commentsMatch) {
      const list = state.comments.get(Number(commentsMatch[1])) ?? [];
      list.push({ body: body.body, user: BOT });
      state.comments.set(Number(commentsMatch[1]), list);
      return new Response('{}', { status: 201 });
    }
    const issueMatch = path.match(/^\/issues\/(\d+)$/);
    if (method === 'PATCH' && issueMatch) {
      const issue = state.issues.find(({ number }) => number === Number(issueMatch[1]));
      Object.assign(issue, body);
      return new Response(JSON.stringify(issue));
    }
    assert.fail(`unexpected ${method} ${path}`);
  };
  return { state, fetchImpl };
}

test('the monitor walks every stage once, closes on renewal and reopens the next year', async () => {
  const { state, fetchImpl } = createFakeGitHub();
  let nowMs = 0;
  const run = () =>
    runDomainMonitor({
      env: {
        GITHUB_REPOSITORY: 'owner/repository',
        GITHUB_TOKEN: 'test-token',
        GITHUB_RUN_ID: '42',
        DOMAIN_REGISTRATION_ASSIGNEE: 'owner',
      },
      fetchImpl,
      nowMs: () => nowMs,
      log: () => {},
    });
  const comments = () => state.comments.get(1) ?? [];
  state.record = recordWith({ nameservers: EXPECTED });

  nowMs = EXPIRES_MS - 31 * DAY_MS;
  assert.equal((await run()).incident.action, 'none');
  assert.equal(state.writes.length, 0);

  nowMs = EXPIRES_MS - 30 * DAY_MS;
  assert.deepEqual((await run()).incident, { action: 'created', number: 1 });
  assert.equal(state.issues[0].title, '[Domain] tradingvoo.com registration needs attention');
  assert.deepEqual(state.issues[0].assignees, ['owner']);
  assert.ok(state.issues[0].body.includes('docs/runbooks/domain-expiry.md'));
  assert.ok(state.issues[0].body.includes('ben.ns.cloudflare.com, itzel.ns.cloudflare.com'));
  assert.equal(comments().length, 1);
  assert.match(comments()[0].body, /^@owner `tradingvoo\.com`: 30 days or fewer/);
  assert.ok(comments()[0].body.includes('stage=days_30'));

  // The next run in the same stage repeats nothing.
  nowMs += DAY_MS / 2;
  const repeat = await run();
  assert.deepEqual(repeat.plan.newStages, []);
  assert.equal(comments().length, 1);

  for (const [days, stage] of [
    [14, 'days_14'],
    [7, 'days_7'],
    [3, 'days_3'],
    [1, 'days_1'],
    [0, 'expired'],
  ]) {
    nowMs = EXPIRES_MS - days * DAY_MS;
    assert.equal((await run()).incident.action, 'updated');
    assert.ok(comments().at(-1).body.includes(`stage=${stage}`));
    assert.ok(comments().at(-1).body.startsWith('@owner '));
    assert.equal((await run()).incident.action, 'unchanged', `${stage} is announced once`);
  }
  assert.equal(comments().length, 6);

  // The registrar parks the domain: a new stage, announced once.
  state.record = recordWith({
    nameservers: ['dns101.registrar-servers.com', 'dns102.registrar-servers.com'],
  });
  nowMs += DAY_MS / 4;
  await run();
  assert.equal(comments().length, 7);
  assert.ok(comments().at(-1).body.includes('stage=delegation_changed'));
  await run();
  assert.equal(comments().length, 7);

  // Renewed, but the nameservers are still parked: the date alone must not close the issue.
  state.record = recordWith({
    expiresAt: '2027-12-01T15:04:51Z',
    nameservers: ['dns101.registrar-servers.com', 'dns102.registrar-servers.com'],
  });
  const renewedOnly = await run();
  assert.equal(renewedOnly.incident.action, 'updated', 'the body states the new date');
  assert.equal(state.issues[0].state, 'open');
  assert.ok(state.issues[0].body.includes('2027-12-01T15:04:51.000Z'));
  assert.equal(comments().length, 7);

  state.record = healthyRecord;
  assert.deepEqual((await run()).incident, { action: 'closed', number: 1 });
  assert.equal(state.issues[0].state, 'closed');
  assert.equal(state.issues[0].state_reason, 'completed');
  assert.ok(comments().at(-1).body.startsWith('Recovered at '));
  assert.ok(comments().at(-1).body.includes(EPISODE_RESET_MARKER));
  assert.equal((await run()).incident.action, 'none');

  // A year later the same issue reopens and announces every stage again, although last year's
  // comments already carry each of these markers.
  const nextExpiresMs = Date.parse('2027-12-01T15:04:51Z');
  state.record = recordWith({ expiresAt: '2027-12-01T15:04:51Z', nameservers: EXPECTED });
  nowMs = nextExpiresMs - 29 * DAY_MS;
  const nextYear = await run();
  assert.deepEqual(nextYear.incident, { action: 'reopened', number: 1 });
  assert.equal(state.issues.length, 1);
  assert.equal(state.issues[0].state, 'open');
  assert.ok(comments().at(-1).body.includes('stage=days_30'));
  assert.ok(comments().at(-1).body.startsWith('@owner '));
  for (const [days, stage] of [
    [14, 'days_14'],
    [7, 'days_7'],
    [3, 'days_3'],
    [1, 'days_1'],
    [0, 'expired'],
  ]) {
    nowMs = nextExpiresMs - days * DAY_MS;
    const commentCount = comments().length;
    assert.deepEqual((await run()).plan.newStages, [stage], `${stage} announces again next year`);
    assert.equal(comments().length, commentCount + 1);
    assert.ok(comments().at(-1).body.startsWith('@owner '));
  }
  // The registrar parks it again: delegation_changed was announced last year, and again now.
  state.record = recordWith({
    expiresAt: '2027-12-01T15:04:51Z',
    nameservers: ['dns101.registrar-servers.com', 'dns102.registrar-servers.com'],
  });
  assert.deepEqual((await run()).plan.newStages, ['delegation_changed']);
});

test('a hand close is respected until the next stage, and an unseen recovery still resets', async () => {
  const { state, fetchImpl } = createFakeGitHub();
  let nowMs = EXPIRES_MS - 30 * DAY_MS;
  const run = () =>
    runDomainMonitor({
      env: {
        GITHUB_REPOSITORY: 'owner/repository',
        GITHUB_TOKEN: 'test-token',
        DOMAIN_REGISTRATION_ASSIGNEE: 'owner',
      },
      fetchImpl,
      nowMs: () => nowMs,
      log: () => {},
    });
  const comments = () => state.comments.get(1) ?? [];
  state.record = recordWith({ nameservers: EXPECTED });
  assert.equal((await run()).incident.action, 'created');
  const writesAfterCreate = state.writes.length;

  // (1) The owner closes it by hand at 30 days: later runs in the same stage write nothing.
  state.issues[0].state = 'closed';
  for (const step of [0.5, 1, 1.5, 2]) {
    nowMs = EXPIRES_MS - (30 - step) * DAY_MS;
    assert.equal((await run()).incident.action, 'none');
  }
  assert.equal(state.writes.length, writesAfterCreate);
  assert.equal(state.issues[0].state, 'closed');

  // (2) The 14-day stage reopens it once and announces only that stage.
  nowMs = EXPIRES_MS - 14 * DAY_MS;
  const reopened = await run();
  assert.deepEqual(reopened.incident, { action: 'reopened', number: 1 });
  assert.deepEqual(reopened.plan.newStages, ['days_14']);
  assert.equal(state.issues[0].state, 'open');
  assert.ok(comments().at(-1).body.startsWith('@owner '));
  assert.ok(!comments().at(-1).body.includes(EPISODE_RESET_MARKER), 'a reopen keeps the episode');
  assert.equal((await run()).incident.action, 'unchanged');
  assert.equal(comments().length, 2);

  // (3) Closed by hand again, then renewed: one reset comment, and the issue stays closed.
  state.issues[0].state = 'closed';
  state.record = healthyRecord;
  nowMs += DAY_MS;
  assert.deepEqual((await run()).incident, { action: 'reset', number: 1 });
  assert.equal(state.issues[0].state, 'closed');
  assert.equal(comments().length, 3);
  assert.ok(comments().at(-1).body.startsWith('Recovered at '));
  assert.ok(comments().at(-1).body.includes(EPISODE_RESET_MARKER));
  assert.equal(state.writes.at(-1).method, 'POST', 'no PATCH reopens or closes it');
  assert.equal((await run()).incident.action, 'none');
  assert.equal(comments().length, 3);

  // The following year's 30-day stage reopens the issue and announces it.
  nowMs = Date.parse('2027-12-01T15:04:51Z') - 30 * DAY_MS;
  const nextYear = await run();
  assert.deepEqual(nextYear.incident, { action: 'reopened', number: 1 });
  assert.deepEqual(nextYear.plan.newStages, ['days_30']);
  assert.ok(comments().at(-1).body.startsWith('@owner '));
});

test('a registry failure touches no issue and fails the run', async () => {
  const { state, fetchImpl } = createFakeGitHub();
  state.issues.push({ number: 1, state: 'open', body: INCIDENT_MARKER, user: BOT });
  let githubCalls = 0;
  const failingRegistry = async (url, init) => {
    if (url.startsWith('https://rdap.verisign.com/')) return new Response('', { status: 503 });
    githubCalls += 1;
    return fetchImpl(url, init);
  };
  await assert.rejects(
    runDomainMonitor({
      env: { GITHUB_REPOSITORY: 'owner/repository', GITHUB_TOKEN: 'test-token' },
      fetchImpl: failingRegistry,
      log: () => {},
    }),
    /HTTP 503/,
  );
  assert.equal(githubCalls, 0);
  assert.equal(state.writes.length, 0);
  assert.equal(state.issues[0].state, 'open');
});

test('dry run reads but never writes, and needs no token', async () => {
  const { state, fetchImpl } = createFakeGitHub();
  state.record = expiredRecord;
  const lines = [];
  const withToken = await runDomainMonitor({
    env: {
      GITHUB_REPOSITORY: 'owner/repository',
      GITHUB_TOKEN: 'test-token',
      DOMAIN_REGISTRATION_DRY_RUN: '1',
    },
    fetchImpl,
    nowMs: () => EXPIRES_MS + DAY_MS,
    log: (line) => lines.push(line),
  });
  assert.equal(withToken.incident.action, 'dry run, would create');
  assert.equal(state.writes.length, 0);
  assert.match(lines.join('\n'), /New stages: expired, delegation_changed\./);
  const withoutToken = await runDomainMonitor({
    env: { DOMAIN_REGISTRATION_DRY_RUN: '1' },
    fetchImpl: async () => new Response(JSON.stringify(expiredRecord)),
    nowMs: () => EXPIRES_MS + DAY_MS,
    log: () => {},
  });
  assert.equal(withoutToken.assessment.healthy, false);
  await assert.rejects(
    runDomainMonitor({ env: {}, fetchImpl: assert.fail, log: () => {} }),
    /GITHUB_TOKEN/,
  );
});

test('settings come from env with the committed defaults when a variable is empty', async () => {
  let requested;
  const result = await runDomainMonitor({
    env: {
      DOMAIN_REGISTRATION_DRY_RUN: '1',
      DOMAIN_REGISTRATION_DOMAIN: '',
      DOMAIN_REGISTRATION_NAMESERVERS: '',
    },
    fetchImpl: async (url) => {
      requested = url;
      return new Response(JSON.stringify(healthyRecord));
    },
    nowMs: () => EXPIRES_MS,
    log: () => {},
  });
  assert.equal(requested, 'https://rdap.verisign.com/com/v1/domain/tradingvoo.com');
  assert.deepEqual(result.assessment.expectedNameservers, EXPECTED);
  const custom = await runDomainMonitor({
    env: {
      DOMAIN_REGISTRATION_DRY_RUN: '1',
      DOMAIN_REGISTRATION_NAMESERVERS: 'a.ns.cloudflare.com, b.ns.cloudflare.com',
    },
    fetchImpl: async () => new Response(JSON.stringify(healthyRecord)),
    nowMs: () => EXPIRES_MS,
    log: () => {},
  });
  assert.equal(custom.assessment.delegationChanged, true);
  for (const env of [
    { DOMAIN_REGISTRATION_DOMAIN: 'thefiscalwire.org' },
    { DOMAIN_REGISTRATION_DOMAIN: 'evil.com/../x' },
    { DOMAIN_REGISTRATION_ASSIGNEE: 'not a user' },
  ]) {
    await assert.rejects(
      runDomainMonitor({
        env: { ...env, DOMAIN_REGISTRATION_DRY_RUN: '1' },
        fetchImpl: assert.fail,
      }),
    );
  }
});

test('workflow runs the monitor on procharts-ci and only the unit test on pull requests', async () => {
  const workflow = await readFile(
    new URL('../../.github/workflows/domain-registration.yml', import.meta.url),
    'utf8',
  );
  assert.match(workflow, /^name: Domain registration$/m);
  assert.match(workflow, /cron: '\d+ \d+,\d+ \* \* \*'/);
  assert.match(workflow, /workflow_dispatch:/);
  assert.match(
    workflow,
    /test:\n\s+if: github.event_name == 'pull_request'\n(?:\s+#.*\n)*\s+runs-on: \$\{\{ github\.event_name == 'pull_request' && github\.event\.pull_request\.head\.repo\.full_name != github\.repository && 'ubuntu-latest' \|\| 'procharts-ci' \}\}\n/,
  );
  assert.match(
    workflow,
    /monitor:\n\s+if: github.event_name != 'pull_request'\n(?:\s+#.*\n)*\s+runs-on: procharts-ci/,
  );
  assert.match(workflow, /issues: write/);
  assert.match(workflow, /cancel-in-progress: false/);
  assert.match(
    workflow,
    /DOMAIN_REGISTRATION_ASSIGNEE: \$\{\{ vars.DOMAIN_REGISTRATION_ASSIGNEE \|\| github.repository_owner \}\}/,
  );
  const reporter = await readFile(
    new URL('../../.github/workflows/report-observability.yml', import.meta.url),
    'utf8',
  );
  assert.match(reporter, /^\s+Domain registration,$/m);
});
