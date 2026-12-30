import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import {
  chooseRelease,
  createAgent,
  decideRefresh,
  readConfig,
  runCommand,
} from '../../infra/release-agent/release-agent.mjs';

const sha = (character) => character.repeat(40);
const [a, b, c] = [sha('a'), sha('b'), sha('c')];
const choose = (overrides) =>
  chooseRelease({
    mainCommits: [c, b, a],
    pinned: null,
    pinnedOnMain: false,
    live: a,
    lastDeploy: null,
    hasImages: async () => true,
    ...overrides,
  });

test('the newest commit with all its images is released, and never an older one than the live', async () => {
  assert.equal((await choose()).sha, c);
  assert.equal((await choose({ hasImages: async (commit) => commit === b })).sha, b);
  assert.equal((await choose({ hasImages: async () => false })).sha, null);
  assert.equal((await choose({ live: c })).sha, null);
  // The live commit's own images are not asked for: nothing older can win.
  const asked = [];
  await choose({ live: b, hasImages: async (commit) => asked.push(commit) && false });
  assert.deepEqual(asked, [c]);
});

test('a failed release waits for a newer commit, an interrupted one gets a second attempt', async () => {
  const last = (outcome, attempts, commit = c) => ({ lastDeploy: { sha: commit, attempts, outcome } });
  assert.equal((await choose(last('failure', 1))).sha, null);
  assert.equal((await choose(last('running', 1))).sha, c);
  assert.equal((await choose(last('running', 2))).sha, null);
  assert.equal((await choose(last('failure', 1, b))).sha, c);
});

test('production-pin wins over main, only with a commit that is on main', async () => {
  const pin = { pinned: a, pinnedOnMain: true, live: c };
  assert.equal((await choose(pin)).sha, a);
  assert.equal((await choose({ ...pin, live: a })).sha, null);
  // An old release may have no image for a newer service.
  assert.equal((await choose({ ...pin, hasImages: async () => false })).sha, a);
  await assert.rejects(choose({ ...pin, pinnedOnMain: false }), /not on main/);
});

const at = (iso) => Date.parse(iso);
const tick = '2026-12-29T21:30:00.000Z';

test('the refresh is due from its tick until it succeeds, twice at most', () => {
  const decide = (now, last, requested = false) => decideRefresh({ now: at(now), requested, last });
  const last = (outcome, attempts, of = tick) => ({ tick: of, attempts, outcome });
  const earlier = '2026-12-28T21:30:00.000Z';
  assert.equal(decide('2026-12-29T21:29:00Z', last('success', 1, earlier)).due, false);
  assert.deepEqual(decide('2026-12-29T21:30:30Z', last('success', 1, earlier)), {
    tick,
    attempts: 0,
    to: '',
    due: true,
    reason: `The refresh for ${tick} is due.`,
  });
  assert.equal(decide('2026-12-30T00:10:00Z', last('success', 1)).due, false);
  assert.equal(decide('2026-12-30T00:10:00Z', last('failure', 1)).due, true);
  // The 06:00 UTC reboot leaves the attempt marked as running.
  assert.equal(decide('2026-12-30T06:05:00Z', last('running', 1)).due, true);
  assert.equal(decide('2026-12-30T06:05:00Z', last('failure', 2)).due, false);
  // Friday's tick covers the weekend.
  const friday = '2026-12-25T21:30:00.000Z';
  assert.equal(decide('2026-12-27T21:30:30Z', last('success', 1, friday)).due, false);
  assert.deepEqual(
    [decide('2026-12-30T00:10:00Z', last('failure', 2), true)].map(({ due, attempts }) => [due, attempts]),
    [[true, 0]],
  );
});

test('a refresh inside the New York session stops before today opens', () => {
  const decide = (now) => decideRefresh({ now: at(now), requested: false, last: null }).to;
  assert.equal(decide('2026-12-30T15:00:00Z'), '2026-12-30T14:29:59.999Z');
  assert.equal(decide('2026-07-08T14:00:00Z'), '2026-07-08T13:29:59.999Z');
  assert.equal(decide('2026-12-30T21:30:00Z'), '');
});

/** A real repository, checkout and state; docker, timeout and the network are stand-ins. */
function createMachine(t) {
  const root = mkdtempSync(path.join(tmpdir(), 'release-agent-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const origin = path.join(root, 'origin');
  const git = (...args) =>
    execFileSync('git', ['-C', origin, '-c', 'user.name=t', '-c', 'user.email=t@t.test', ...args], {
      encoding: 'utf8',
    }).trim();
  mkdirSync(path.join(origin, 'scripts'), { recursive: true });
  mkdirSync(path.join(origin, 'services/market-data/scripts'), { recursive: true });
  execFileSync('git', ['init', '--quiet', '--initial-branch=main', origin]);
  const releaseStateFile = path.join(root, 'release');
  const calls = path.join(root, 'calls');
  // The stand-in deploy records which commit's script ran, and what it was given.
  const commit = (name, { deployFails = false, refreshFails = false } = {}) => {
    writeFileSync(
      path.join(origin, 'scripts/deploy-vm.sh'),
      `echo "deploy ${name} $PROCHARTS_IMAGE_TAG \${DOCKER_CONFIG##*/}" >> "${calls}"\n${
        deployFails ? 'exit 1' : `echo "ACTIVE_TAG=$PROCHARTS_IMAGE_TAG" > "${releaseStateFile}"`
      }\n`,
    );
    writeFileSync(
      path.join(origin, 'services/market-data/scripts/refresh-daily-tail.sh'),
      `echo "refresh ${name} to=$TO" >> "${calls}"\nexit ${refreshFails ? 1 : 0}\n`,
    );
    git('add', '-A');
    git('commit', '--quiet', '--allow-empty', '-m', name);
    return git('rev-parse', 'HEAD');
  };
  const appEnvFile = path.join(root, 'app.env');
  writeFileSync(
    appEnvFile,
    'PROCHARTS_ADMIN_PASSWORD="local proof"\nALERTS_RESEND_API_KEY=re_fixture\nALERTS_FROM_EMAIL=from@example.test\n',
  );
  const machine = {
    root,
    git,
    commit,
    built: new Set(),
    registryDown: false,
    // Commands that fail before they do anything: 'checkout' exits 128, others cannot start.
    broken: new Set(),
    requests: [],
    time: at('2026-12-30T12:00:00Z'),
    live: () => readFileSync(releaseStateFile, 'utf8').trim().replace('ACTIVE_TAG=sha-', ''),
    calls: () => (existsSync(calls) ? readFileSync(calls, 'utf8').trim().split('\n') : []),
    logs: [],
  };
  const config = {
    ...readConfig({ HOME: root, PROCHARTS_STATE_FILE: releaseStateFile, PROCHARTS_ENV_FILE: appEnvFile }),
    repositoryUrl: origin,
    alertEmail: 'owner@example.test',
  };
  machine.config = config;
  machine.agent = createAgent({
    config,
    now: () => machine.time,
    log: (line) => machine.logs.push(line),
    run: async (command, args, options) => {
      if (command === 'git' && args.includes('checkout') && machine.broken.has('checkout'))
        return { code: 128, stdout: '', stderr: 'fatal: stand-in checkout error' };
      if (machine.broken.has(command)) throw new Error(`spawn ${command} ENOENT`);
      if (command === 'docker') {
        assert.equal(options.env.DOCKER_CONFIG, config.dockerConfig);
        if (machine.registryDown) return { code: 1, stdout: '', stderr: 'unauthorized' };
        const built = machine.built.has(args.at(-1).split(':sha-')[1]);
        return { code: built ? 0 : 1, stdout: '', stderr: built ? '' : 'manifest unknown' };
      }
      // macOS has no `timeout`; the limits are checked on their own below.
      if (command === 'timeout') return runCommand(args[2], args.slice(3), options);
      return runCommand(command, args, options);
    },
    fetchImpl: async (url, init) => {
      machine.requests.push({ url: String(url), init, body: JSON.parse(init.body) });
      return new Response(null, { status: 204 });
    },
  });
  return machine;
}

test('a run releases one commit, and a waiting older one is never released on its own', async (t) => {
  const machine = createMachine(t);
  const first = machine.commit('first');
  machine.built.add(first);
  assert.equal(await machine.agent.tick(), true);
  assert.equal(machine.live(), first);

  const second = machine.commit('second');
  const third = machine.commit('third');
  await machine.agent.tick();
  assert.equal(machine.live(), first, 'nothing is released before its images exist');
  machine.built.add(second).add(third);
  await machine.agent.tick();
  await machine.agent.tick();
  assert.deepEqual(machine.calls(), [
    `deploy first sha-${first} docker`,
    `deploy third sha-${third} docker`,
  ]);
  const reports = machine.requests.map(({ url, body }) => [url, body.event, body.outcome, body.revision]);
  assert.deepEqual(reports, [
    ['https://tradingvoo.com/api/telemetry', 'deployment_completed', 'success', first],
    ['https://tradingvoo.com/api/telemetry', 'deployment_completed', 'success', third],
  ]);
});

test('a rollback uses the old images with main’s scripts, and deleting the branch ends it', async (t) => {
  const machine = createMachine(t);
  const old = machine.commit('old');
  const latest = machine.commit('latest');
  machine.built.add(old).add(latest);
  await machine.agent.tick();
  machine.git('branch', 'production-pin', old);
  await machine.agent.tick();
  assert.equal(machine.live(), old);
  const newer = machine.commit('newer');
  machine.built.add(newer);
  await machine.agent.tick();
  assert.equal(machine.live(), old, 'a push does not undo a rollback');
  machine.git('branch', '-D', 'production-pin');
  await machine.agent.tick();
  assert.equal(machine.live(), newer);
  assert.deepEqual(machine.calls(), [
    `deploy latest sha-${latest} docker`,
    `deploy latest sha-${old} docker`,
    `deploy newer sha-${newer} docker`,
  ]);
});

test('a pin outside main releases nothing and fails the run', async (t) => {
  const machine = createMachine(t);
  const first = machine.commit('first');
  machine.built.add(first);
  await machine.agent.tick();
  machine.git('checkout', '--quiet', '-b', 'production-pin');
  machine.built.add(machine.commit('not reviewed'));
  machine.git('checkout', '--quiet', 'main');
  assert.equal(await machine.agent.tick(), false);
  assert.equal(machine.live(), first);
  assert.match(machine.logs.at(-1), /not on main/);
});

test('a failed deploy is reported and mailed once, and `retry` tries it again', async (t) => {
  const machine = createMachine(t);
  const first = machine.commit('first');
  machine.built.add(first);
  await machine.agent.tick();
  machine.requests.length = 0;
  const broken = machine.commit('broken', { deployFails: true });
  machine.built.add(broken);
  assert.equal(await machine.agent.tick(), false);
  assert.equal(await machine.agent.tick(), true);
  assert.equal(machine.live(), first);
  assert.equal(machine.calls().filter((line) => line.startsWith('deploy broken')).length, 1);
  const [report, mail, ...rest] = machine.requests;
  assert.deepEqual(rest, []);
  assert.deepEqual([report.body.outcome, report.body.workflow], ['failure', 'deploy-vm']);
  assert.equal(mail.url, 'https://api.resend.com/emails');
  assert.deepEqual([mail.body.from, mail.body.to], ['from@example.test', ['owner@example.test']]);
  assert.match(mail.body.text, new RegExp(`Live now: ${first}`));
  assert.doesNotMatch(machine.logs.join('\n') + mail.body.text, /re_fixture|local proof/);
  await machine.agent.retry();
  await machine.agent.tick();
  assert.equal(machine.calls().filter((line) => line.startsWith('deploy broken')).length, 2);
});

const mails = (machine) =>
  machine.requests.filter(({ url }) => url.includes('resend')).map(({ body }) => body);
const readDeployState = (machine) =>
  JSON.parse(readFileSync(path.join(machine.config.stateDirectory, 'deploy.json'), 'utf8'));

for (const broken of ['checkout', 'timeout'])
  test(`a deploy that cannot start (${broken}) ends as one failure with one alert, until \`retry\``, async (t) => {
    const machine = createMachine(t);
    const first = machine.commit('first');
    machine.built.add(first);
    await machine.agent.tick();
    machine.requests.length = 0;
    const second = machine.commit('second');
    machine.built.add(second);
    machine.broken.add(broken);
    assert.equal(await machine.agent.tick(), false);
    assert.deepEqual([readDeployState(machine).outcome, readDeployState(machine).attempts], ['failure', 1]);
    assert.equal(await machine.agent.tick(), true);
    machine.broken.clear();
    assert.equal(await machine.agent.tick(), true);
    assert.equal(machine.live(), first);
    assert.equal(mails(machine).length, 1);
    assert.match(mails(machine)[0].text, /could not start/);
    assert.deepEqual(
      machine.requests.filter(({ url }) => url.includes('telemetry')).map(({ body }) => body.outcome),
      ['failure'],
    );
    await machine.agent.retry();
    assert.equal(await machine.agent.tick(), true);
    assert.equal(machine.live(), second);
    assert.equal(readDeployState(machine).outcome, 'success');
  });

test('a newer commit is released after a deploy that could not start', async (t) => {
  const machine = createMachine(t);
  machine.built.add(machine.commit('first'));
  machine.broken.add('checkout');
  assert.equal(await machine.agent.tick(), false);
  machine.broken.clear();
  const second = machine.commit('second');
  machine.built.add(second);
  assert.equal(await machine.agent.tick(), true);
  assert.equal(machine.live(), second);
});

test('a deploy or refresh interrupted twice ends as a failure with one alert', async (t) => {
  const machine = createMachine(t);
  const first = machine.commit('first');
  machine.built.add(first);
  await machine.agent.tick();
  await machine.agent.tick();
  machine.requests.length = 0;
  const second = machine.commit('second');
  machine.built.add(second);
  const write = (name, value) =>
    writeFileSync(path.join(machine.config.stateDirectory, name), JSON.stringify(value));
  write('deploy.json', { sha: second, attempts: 2, outcome: 'running' });
  assert.equal(await machine.agent.tick(), false);
  assert.equal(await machine.agent.tick(), true);
  assert.equal(readDeployState(machine).outcome, 'failure');
  assert.equal(mails(machine).length, 1);
  assert.match(mails(machine)[0].text, /interrupted 2 times/);

  machine.requests.length = 0;
  write('refresh.json', { tick: '2026-12-29T21:30:00.000Z', attempts: 2, outcome: 'running' });
  assert.equal(await machine.agent.tick(), false);
  assert.equal(await machine.agent.tick(), true);
  assert.equal(mails(machine).length, 1);
  assert.match(mails(machine)[0].subject, /nightly refresh failed/);
});

test('a refresh that cannot start is a failed attempt, and the second attempt can succeed', async (t) => {
  const machine = createMachine(t);
  machine.built.add(machine.commit('first'));
  await machine.agent.tick();
  await machine.agent.tick();
  machine.requests.length = 0;
  machine.time = at('2026-12-30T21:30:20Z');
  machine.broken.add('checkout');
  assert.equal(await machine.agent.tick(), false);
  assert.equal(mails(machine).length, 1);
  machine.broken.clear();
  assert.equal(await machine.agent.tick(), true);
  assert.equal(await machine.agent.tick(), true);
  assert.deepEqual(machine.calls().slice(1), ['refresh first to=']);
});

test('a checkout interrupted by a reboot does not block the next one', async (t) => {
  const machine = createMachine(t);
  machine.built.add(machine.commit('first'));
  await machine.agent.tick();
  writeFileSync(path.join(machine.config.checkout, '.git/index.lock'), '');
  const second = machine.commit('second');
  machine.built.add(second);
  assert.equal(await machine.agent.tick(), true);
  assert.equal(machine.live(), second);
});

test('when no release can be looked up for 15 minutes, one alert goes out, and again next time', async (t) => {
  const machine = createMachine(t);
  const first = machine.commit('first');
  machine.built.add(first);
  await machine.agent.tick();
  machine.requests.length = 0;
  machine.built.add(machine.commit('second'));
  const minutes = async (count) => {
    for (let minute = 0; minute < count; minute += 1) {
      await machine.agent.tick();
      machine.time += 60_000;
    }
  };
  machine.registryDown = true;
  await minutes(15);
  assert.deepEqual(machine.requests, [], 'a short outage is not worth an email');
  await minutes(30);
  assert.equal(mails(machine).length, 1);
  assert.match(mails(machine)[0].text, /unauthorized/);
  assert.deepEqual(
    machine.requests.filter(({ url }) => url.includes('telemetry')).map(({ body }) => [body.workflow, body.outcome]),
    [['deploy-vm', 'failure']],
  );
  machine.registryDown = false;
  await minutes(2);
  assert.notEqual(machine.live(), first);
  machine.commit('third');
  machine.registryDown = true;
  await minutes(20);
  assert.equal(mails(machine).length, 2);
});

test('the refresh starts with the first night, runs once, and is repeated once after a failure', async (t) => {
  const machine = createMachine(t);
  const first = machine.commit('first', { refreshFails: true });
  machine.built.add(first);
  await machine.agent.tick();
  await machine.agent.tick();
  assert.equal(machine.calls().some((line) => line.startsWith('refresh')), false);
  machine.requests.length = 0;
  machine.time = at('2026-12-30T21:30:20Z');
  assert.equal(await machine.agent.tick(), false);
  assert.equal(await machine.agent.tick(), false);
  assert.equal(await machine.agent.tick(), true);
  assert.deepEqual(machine.calls().slice(1), ['refresh first to=', 'refresh first to=']);
  assert.deepEqual(
    machine.requests.filter(({ url }) => url.includes('telemetry')).map(({ body }) => [body.workflow, body.outcome]),
    [
      ['market-data', 'failure'],
      ['market-data', 'failure'],
    ],
  );
  machine.time = at('2026-12-31T15:00:00Z');
  await machine.agent.refresh();
  await machine.agent.tick();
  assert.equal(machine.calls().at(-1), 'refresh first to=2026-12-31T14:29:59.999Z');
});

test('the refresh runs while GitHub or the registry is unreachable', async (t) => {
  const machine = createMachine(t);
  const first = machine.commit('first');
  machine.built.add(first);
  await machine.agent.tick();
  await machine.agent.tick();
  machine.time = at('2026-12-30T21:30:20Z');
  machine.commit('second');
  machine.registryDown = true;
  assert.equal(await machine.agent.tick(), false);
  assert.equal(machine.live(), first);
  rmSync(path.join(machine.root, 'origin'), { recursive: true });
  machine.time = at('2026-12-31T21:30:20Z');
  assert.equal(await machine.agent.tick(), false);
  assert.deepEqual(machine.calls().slice(1), ['refresh second to=', 'refresh second to=']);
});

test('`status` changes nothing', async (t) => {
  const machine = createMachine(t);
  const first = machine.commit('first');
  machine.built.add(first);
  await machine.agent.status();
  assert.deepEqual(machine.calls(), []);
  assert.deepEqual(machine.requests, []);
  assert.equal(existsSync(machine.config.stateDirectory), false);
  assert.match(machine.logs.join('\n'), new RegExp(`would deploy. ${first}`));
});

const read = (file) => readFile(new URL(`../../${file}`, import.meta.url), 'utf8');

test('the refresh script picks the lake container the refresh uses', async () => {
  const lookup = (text) => {
    const lines = text.split('\n').map((line) => line.trim());
    const start = lines.indexOf('container="$(');
    return lines.slice(start, lines.indexOf('fi', start) + 1);
  };
  const expected = lookup(await read('services/market-data/scripts/backfill-us-market.sh'));
  assert.ok(expected.length > 5);
  assert.deepEqual(lookup(await read('services/market-data/scripts/refresh-daily-tail.sh')), expected);
});

test('the refresh script keeps every venue going, passes TO, and fails on a venue or the audit', async (t) => {
  const root = mkdtempSync(path.join(tmpdir(), 'refresh-daily-tail-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const scripts = path.join(root, 'services/market-data/scripts');
  mkdirSync(scripts, { recursive: true });
  mkdirSync(path.join(root, 'bin'));
  writeFileSync(
    path.join(scripts, 'refresh-daily-tail.sh'),
    await read('services/market-data/scripts/refresh-daily-tail.sh'),
  );
  writeFileSync(
    path.join(scripts, 'backfill-us-market.sh'),
    'echo "$VENUE TO=$TO $INTERVALS $USE_ALPACA $TAIL_ONLY" >> "$CALLS"; [ "$VENUE" = forex ] && exit "$FOREX_STATUS"; [ "$VENUE" = stocks ] && exit 10; exit 0\n',
  );
  writeFileSync(
    path.join(scripts, 'audit-tail-freshness.sh'),
    'echo "audit $AUDIT_MAX_SESSIONS_BEHIND" >> "$CALLS"; exit "$AUDIT_STATUS"\n',
  );
  writeFileSync(
    path.join(root, 'bin/docker'),
    '#!/usr/bin/env bash\ncase "$1" in compose) echo lake ;; inspect) echo "$HEALTH" ;; esac\n',
  );
  chmodSync(path.join(root, 'bin/docker'), 0o755);
  const attempt = async (overrides = {}) => {
    const calls = path.join(root, 'calls');
    rmSync(calls, { force: true });
    const result = await runCommand('bash', [path.join(scripts, 'refresh-daily-tail.sh')], {
      capture: true,
      env: {
        ...process.env,
        PATH: `${path.join(root, 'bin')}:${process.env.PATH}`,
        CALLS: calls,
        HEALTH: 'healthy',
        FOREX_STATUS: '0',
        AUDIT_STATUS: '0',
        READY_TIMEOUT_SECONDS: '0',
        TO: '',
        ...overrides,
      },
    });
    return { code: result.code, calls: readFileSync(calls, 'utf8').trim().split('\n') };
  };
  const venues = (to = '') =>
    ['stocks', 'forex', 'commodities', 'bonds'].map((venue) => `${venue} TO=${to} 1d 1 1`);
  assert.deepEqual(await attempt(), { code: 0, calls: [...venues(), 'audit 1'] });
  assert.deepEqual(await attempt({ FOREX_STATUS: '2' }), { code: 1, calls: [...venues(), 'audit 1'] });
  assert.equal((await attempt({ AUDIT_STATUS: '1' })).code, 1);
  const to = '2026-12-30T14:29:59.999Z';
  assert.deepEqual(await attempt({ TO: to }), { code: 0, calls: [...venues(to), 'audit 2'] });
  assert.deepEqual(await attempt({ HEALTH: 'starting' }), { code: 1, calls: ['audit 1'] });
});

test('the service cannot run twice at once, and the installer starts nothing', async () => {
  const service = await read('infra/release-agent/procharts-release.service');
  const timer = await read('infra/release-agent/procharts-release.timer');
  const installer = await read('infra/release-agent/install-release-agent.sh');
  const agent = await read('infra/release-agent/release-agent.mjs');
  assert.match(service, /^Type=oneshot$/m);
  assert.match(service, /^User=ooo$/m);
  assert.match(service, /^ExecStart=\/usr\/local\/bin\/procharts-release tick$/m);
  assert.match(timer, /^OnUnitInactiveSec=1min$/m);
  assert.doesNotMatch(installer, /systemctl (enable|start|restart)/);
  assert.match(agent, /limit: '30m',\n\s+killAfter: '10m',\n\s+script: 'scripts\/deploy-vm\.sh'/);
  assert.match(agent, /limit: '6h',\n\s+killAfter: '2m',\n\s+script: 'services\/market-data\/scripts\/refresh-daily-tail\.sh'/);
  // Every file the agent imports is installed.
  for (const [, file] of agent.matchAll(/from '\.\.\/\.\.\/(.+)'/g))
    assert.ok(installer.includes(`"$root_directory/${file}"`), `${file} is installed`);
  // Every image the build pushes is waited for.
  const workflow = await read('.github/workflows/deploy-vm.yml');
  const pushed = [...workflow.matchAll(/procharting-([a-z-]+):sha-/g)].map((match) => match[1]);
  const awaited = [...agent.match(/const IMAGES = \[([\s\S]*?)\]/)[1].matchAll(/'([a-z-]+)'/g)];
  assert.deepEqual(awaited.map((match) => match[1]).sort(), pushed.sort());
});
