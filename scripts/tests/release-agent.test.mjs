import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  chooseRelease,
  createAgent,
  decideRefresh,
  RECORD_ANNOTATION,
  readConfig,
  runCommand,
} from '../../infra/release-agent/release-agent.mjs';

const agentPath = fileURLToPath(new URL('../../infra/release-agent/release-agent.mjs', import.meta.url));
const sha = (character) => character.repeat(40);
const [a, b, c] = [sha('a'), sha('b'), sha('c')];
const choose = (overrides) =>
  chooseRelease({
    history: [c, b, a],
    pinned: null,
    live: a,
    lastDeploy: null,
    isBuilt: async () => true,
    ...overrides,
  });

test('the newest commit with a complete build is released, and never one older than the live', async () => {
  assert.equal((await choose()).sha, c);
  assert.equal((await choose({ isBuilt: async (commit) => commit === b })).sha, b);
  assert.equal((await choose({ isBuilt: async () => false })).sha, null);
  assert.equal((await choose({ live: c })).sha, null);
  const asked = [];
  await choose({ live: b, isBuilt: async (commit) => asked.push(commit) && false });
  assert.deepEqual(asked, [c]);
});

test('without a known live release on main, only a pin is released', async () => {
  await assert.rejects(choose({ live: null }), /live release is unknown/);
  // A pin says what to release, so it needs no comparison with the live release.
  assert.equal((await choose({ live: null, pinned: b })).sha, b);
  await assert.rejects(choose({ live: sha('e') }), /main has never pointed at it/);
});

test('a build is found behind any number of unbuilt commits, up to a limit that is an error', async () => {
  const commits = (count) => Array.from({ length: count }, (_, index) => String(index).padStart(40, '0'));
  const isBuilt = async (commit) => commit === b;
  assert.equal((await choose({ history: [...commits(20), b, a], isBuilt })).sha, b);
  assert.equal((await choose({ history: [...commits(99), b, a], isBuilt })).sha, b);
  await assert.rejects(choose({ history: [...commits(100), b, a], isBuilt }), /None of the 100 newest/);
});

test('nothing older takes the place of the commit tried last, even while its build is hidden', async () => {
  const last = (outcome, attempts, commit = c) => ({
    lastDeploy: { sha: commit, attempts, outcome },
  });
  const hidden = { isBuilt: async (commit) => commit !== c };
  assert.equal((await choose(last('failure', 1))).sha, null);
  assert.equal((await choose({ ...last('failure', 1), ...hidden })).sha, null);
  assert.equal((await choose(last('running', 1))).sha, c);
  assert.equal((await choose(last('running', 2))).sha, null);
  assert.equal((await choose(last('failure', 1, b))).sha, c);
  // Released, and then replaced by hand.
  assert.equal((await choose(last('success', 1))).sha, null);
  const newer = { history: [sha('d'), c, b, a] };
  assert.equal((await choose({ ...last('success', 1), ...newer })).sha, sha('d'));
});

test('production-pin wins over main, only with a complete build of a commit main has pointed at', async () => {
  const pin = { pinned: a, live: c };
  assert.equal((await choose(pin)).sha, a);
  assert.equal((await choose({ ...pin, live: a })).sha, null);
  await assert.rejects(choose({ ...pin, isBuilt: async () => false }), /no complete build/);
  await assert.rejects(choose({ ...pin, pinned: sha('e') }), /main has never pointed at/);
  const asked = [];
  await choose({ ...pin, isBuilt: async (...input) => asked.push(input) });
  assert.deepEqual(asked, [[a, { rollback: true }]]);
});

test('a command that hangs is ended, with everything it started', async () => {
  const started = Date.now();
  const result = await runCommand('bash', ['-c', 'sleep 30 & echo begun; wait'], {
    capture: true,
    limitMs: 300,
  });
  assert.ok(Date.now() - started < 5_000);
  assert.equal(result.stdout, 'begun\n');
  assert.notEqual(result.code, 0);
  assert.match(result.stderr, /no answer within 0\.3 s/);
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
    notAfter: '',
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

test('a refresh that could meet the New York open stops before it', () => {
  const decide = (now) => decideRefresh({ now: at(now), requested: false, last: null }).notAfter;
  const winter = '2026-12-30T14:29:59.999Z';
  assert.equal(decide('2026-12-30T15:00:00Z'), winter);
  assert.equal(decide('2026-12-30T14:29:59Z'), winter);
  assert.equal(decide('2026-12-30T08:10:00Z'), winter);
  assert.equal(decide('2026-12-30T07:50:00Z'), '', 'it ends hours before the open');
  assert.equal(decide('2026-12-30T21:30:00Z'), '');
  assert.equal(decide('2026-07-08T13:20:00Z'), '2026-07-08T13:29:59.999Z');
  assert.equal(decide('2026-12-27T14:00:00Z'), '', 'a Sunday has no open');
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
  const serving = path.join(root, 'serving');
  // While this file is there the app does not answer. A release that succeeds removes it.
  const down = path.join(root, 'down');
  const calls = path.join(root, 'calls');
  // The stand-in deploy records which commit's script ran, and what it was given.
  const commit = (
    name,
    { deployFails = false, refreshFails = false, refreshSeconds = 0, workflow = '' } = {},
  ) => {
    mkdirSync(path.join(origin, '.github/workflows'), { recursive: true });
    writeFileSync(path.join(origin, '.github/workflows/deploy-vm.yml'), workflow);
    writeFileSync(
      path.join(origin, 'scripts/deploy-vm.sh'),
      `echo "deploy ${name} $PROCHARTS_IMAGE_TAG \${DOCKER_CONFIG##*/}" >> "${calls}"\n${
        deployFails
          ? 'exit 1'
          : `rm -f "${down}"; echo "$PROCHARTS_IMAGE_TAG" > "${serving}"; echo "ACTIVE_TAG=$PROCHARTS_IMAGE_TAG" > "${releaseStateFile}"`
      }\n`,
    );
    writeFileSync(
      path.join(origin, 'services/market-data/scripts/refresh-daily-tail.sh'),
      `echo "refresh ${name} notAfter=$NOT_AFTER" >> "${calls}"\ntrap 'exit 143' TERM\nsleep ${refreshSeconds} >/dev/null 2>&1 & wait\nexit ${refreshFails ? 1 : 0}\n`,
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
    // As `name:sha-…`: images the registry does not have, and ones pushed again after the record.
    missing: new Set(),
    changed: new Set(),
    get appDown() {
      return existsSync(down);
    },
    set appDown(value) {
      if (value) writeFileSync(down, '');
      else rmSync(down, { force: true });
    },
    // The release labels of the app containers; null follows what is live.
    slots: null,
    mailStatus: 200,
    uptimeMs: 24 * 60 * 60_000,
    servicesHealthy: true,
    requests: [],
    time: at('2026-12-30T12:00:00Z'),
    live: () => readFileSync(serving, 'utf8').trim().replace('sha-', ''),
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
    uptimeMs: () => machine.uptimeMs,
    rollbackPollMs: 50,
    log: (line) => machine.logs.push(line),
    run: async (command, args, options) => {
      for (const subcommand of ['checkout', 'for-each-ref', 'rev-list'])
        if (command === 'git' && args.includes(subcommand) && machine.broken.has(subcommand))
          return { code: 128, stdout: '', stderr: `fatal: stand-in ${subcommand} error` };
      if (machine.broken.has(command)) throw new Error(`spawn ${command} ENOENT`);
      if (command === 'git') assert.ok(options.limitMs > 0, 'every git call has a limit');
      if (command === 'docker' && args.includes('name=^procharts-app-(blue|green)$'))
        return machine.broken.has('docker ps')
          ? { code: 1, stdout: '', stderr: 'Cannot connect to the Docker daemon' }
          : {
              code: 0,
              stdout: (machine.slots ?? [`sha-${machine.live()}`]).map((tag) => `${tag}\n`).join(''),
              stderr: '',
            };
      if (command === 'docker' && args[0] === 'ps')
        return { code: 0, stdout: machine.servicesHealthy ? 'id\n' : '', stderr: '' };
      if (['docker', 'caddy', 'curl'].includes(command)) return { code: 0, stdout: '', stderr: '' };
      // The limits are checked on their own below.
      if (command === 'timeout')
        return args[0].startsWith('--')
          ? runCommand(args[2], args.slice(3), options)
          : { code: 0, stdout: '', stderr: '' };
      return runCommand(command, args, options);
    },
    fetchImpl: async (url, init) => {
      if (String(url) === config.healthUrl) {
        if (machine.appDown) throw new Error('fetch failed');
        return Response.json({ status: 'ok', sha: machine.live() });
      }
      if (String(url).startsWith(config.registryUrl)) {
        assert.ok(init.signal, 'every registry call has a limit');
        return answerRegistry(machine, new URL(url), init);
      }
      machine.requests.push({ url: String(url), init, body: JSON.parse(init.body) });
      return new Response(null, { status: String(url).includes('resend') ? machine.mailStatus : 204 });
    },
  });
  // Production always has a live release before the agent is installed.
  machine.base = commit('base');
  writeFileSync(serving, `sha-${machine.base}\n`);
  writeFileSync(releaseStateFile, `ACTIVE_TAG=sha-${machine.base}\n`);
  mkdirSync(config.dockerConfig, { recursive: true });
  writeFileSync(
    path.join(config.dockerConfig, 'config.json'),
    JSON.stringify({ auths: { 'ghcr.io': { auth: 'bG9naW4=' } } }),
  );
  return machine;
}

const imageNames = [
  'app',
  'market-data',
  'scanner',
  'alerts',
  'data-quality',
  'observability',
  'python-runner',
];
const digestOf = (text) => `sha256:${createHash('sha256').update(text).digest('hex')}`;

/** GHCR's answers: a token for the login, then manifests by tag, with the digest in a header. */
function answerRegistry(machine, url, init) {
  if (url.pathname === '/token') {
    assert.equal(url.searchParams.get('service'), 'ghcr.io');
    if (machine.registryDown || init.headers.authorization !== 'Basic bG9naW4=')
      return new Response('unauthorized', { status: 401 });
    return Response.json({ token: url.searchParams.get('scope') });
  }
  const [, image, commit] = url.pathname.match(
    /^\/v2\/rabinovich101\/procharting-([a-z-]+)\/manifests\/sha-([0-9a-f]{40})$/,
  );
  assert.equal(
    init.headers.authorization,
    `Bearer repository:rabinovich101/procharting-${image}:pull`,
  );
  const reference = `${image}:sha-${commit}`;
  if (!machine.built.has(commit) || machine.missing.has(reference))
    return new Response('{"errors":[{"code":"MANIFEST_UNKNOWN"}]}', { status: 404 });
  const digests = Object.fromEntries(
    imageNames.map((name) => [name, digestOf(`${name}:sha-${commit}`)]),
  );
  const annotations =
    image === 'release'
      ? { [RECORD_ANNOTATION]: JSON.stringify({ sha: commit, images: digests }) }
      : {};
  const digest = digestOf(machine.changed.has(reference) ? `${reference} again` : reference);
  return Response.json({ annotations }, { headers: { 'docker-content-digest': digest } });
}

const mails = (machine) =>
  machine.requests.filter(({ url }) => url.includes('resend')).map(({ body }) => body);
const readDeployState = (machine) =>
  JSON.parse(readFileSync(path.join(machine.config.stateDirectory, 'deploy.json'), 'utf8'));

const releaseTwo = async (t) => {
  const machine = createMachine(t);
  const old = machine.commit('old');
  machine.built.add(old);
  await machine.agent.tick();
  machine.git('branch', 'production-pin', old);
  const latest = machine.commit('latest');
  machine.built.add(latest);
  machine.requests.length = 0;
  return { machine, old, latest };
};

for (const broken of ['for-each-ref', 'rev-list'])
  test(`a pin that git cannot read (${broken}) is not taken for a deleted one`, async (t) => {
    const { machine, old, latest } = await releaseTwo(t);
    machine.broken.add(broken);
    assert.equal(await machine.agent.tick(), false);
    assert.equal(machine.live(), old);
    assert.equal(machine.calls().length, 1);
    machine.broken.clear();
    machine.git('branch', '-D', 'production-pin');
    assert.equal(await machine.agent.tick(), true);
    assert.equal(machine.live(), latest);
  });

test('a branch below production-pin/ is not a pin', async (t) => {
  const machine = createMachine(t);
  const old = machine.commit('old');
  const latest = machine.commit('latest');
  machine.built.add(old).add(latest);
  machine.git('branch', 'production-pin/other', old);
  await machine.agent.tick();
  assert.equal(machine.live(), latest);
});

test('a commit needs a record that every one of its seven tags still matches', async (t) => {
  const machine = createMachine(t);
  const first = machine.commit('first');
  machine.built.add(first);
  const refuse = async (reason) => {
    assert.equal(await machine.agent.tick(), true, reason);
    assert.equal(machine.live(), machine.base, reason);
  };
  machine.missing = new Set([`release:sha-${first}`]);
  await refuse('all seven tags are there, but no build has completed');
  for (const image of imageNames) {
    machine.missing = new Set([`${image}:sha-${first}`]);
    await refuse(`${image} is missing`);
    machine.missing = new Set();
    machine.changed = new Set([`${image}:sha-${first}`]);
    await refuse(`${image} was pushed again after the record`);
    machine.changed = new Set();
  }
  await machine.agent.tick();
  assert.equal(machine.live(), first);
});

test('a rollback without a record needs a commit from before records, with every required image', async (t) => {
  const machine = createMachine(t);
  const old = machine.commit('old', { workflow: 'name: Deploy VM\n' });
  const recorded = machine.commit('recorded', { workflow: 'run: bash scripts/record-release.sh\n' });
  const latest = machine.commit('latest');
  machine.built.add(old).add(recorded).add(latest);
  await machine.agent.tick();
  const records = [old, recorded].map((commit) => `release:sha-${commit}`);
  machine.git('branch', 'production-pin', recorded);
  machine.missing = new Set(records);
  assert.equal(await machine.agent.tick(), false, 'its workflow writes a record');
  machine.git('branch', '--force', 'production-pin', old);
  for (const image of ['app', 'market-data', 'scanner', 'data-quality', 'python-runner']) {
    machine.missing = new Set([...records, `${image}:sha-${old}`]);
    assert.equal(await machine.agent.tick(), false, image);
  }
  assert.equal(machine.live(), latest);
  assert.equal(machine.calls().length, 1, 'deploy-vm.sh never ran for it');
  machine.missing = new Set([...records, `alerts:sha-${old}`, `observability:sha-${old}`]);
  assert.equal(await machine.agent.tick(), true);
  assert.equal(machine.live(), old);
});

test('the serving app or its container says what is live, never the state file', async (t) => {
  const machine = createMachine(t);
  machine.commit('a');
  const b = machine.commit('b');
  const live = machine.commit('c');
  machine.built.add(live);
  await machine.agent.tick();
  machine.built.delete(live);
  machine.built.add(b);
  machine.requests.length = 0;
  const stateFile = path.join(machine.root, 'release');
  const isHeld = async (name, expected) => {
    for (const change of [
      () => writeFileSync(stateFile, `ACTIVE_TAG=sha-${machine.base}\n`),
      () => rmSync(stateFile),
    ]) {
      change();
      assert.equal(await machine.agent.tick(), expected, name);
      assert.equal(machine.live(), live, name);
      assert.equal(machine.calls().length, 1, name);
    }
  };
  await isHeld('the app answers', true);
  machine.appDown = true;
  await isHeld('the app is down, and its container is known', true);
  machine.slots = [`sha-${live}`, `sha-${b}`];
  await isHeld('two containers', false);
  machine.slots = [];
  await isHeld('no container', false);
  machine.slots = [''];
  await isHeld('a container without a release', false);
  machine.slots = null;
  machine.broken.add('docker ps');
  await isHeld('Docker does not answer', false);
  assert.match(machine.logs.at(-1), /live release is unknown/);

  // A fix is released while the app is down, and a rollback even when nothing is known.
  machine.git('branch', 'production-pin', b);
  assert.equal(await machine.agent.tick(), true);
  assert.equal(machine.live(), b);
  machine.git('branch', '-D', 'production-pin');
  machine.broken.clear();
  machine.appDown = true;
  const fix = machine.commit('fix');
  machine.built.add(fix);
  assert.equal(await machine.agent.tick(), true);
  assert.equal(machine.live(), fix);
});

for (const command of ['status', 'check', 'tick', 'refresh and tick'])
  test(`\`${command}\` leaves a folder alone that the agent did not create`, async (t) => {
    const attempt = async (machine) => {
      if (command === 'refresh and tick') {
        await machine.agent.refresh();
        return machine.agent.tick();
      }
      return machine.agent[command]();
    };
    const fails = async (machine, reason) =>
      assert.equal(await attempt(machine).catch(() => false), false, reason);

    const files = createMachine(t);
    const kept = path.join(files.config.checkout, 'keep.txt');
    mkdirSync(files.config.checkout, { recursive: true });
    writeFileSync(kept, 'mine');
    await fails(files, 'a folder without git');
    assert.equal(readFileSync(kept, 'utf8'), 'mine');
    assert.match(files.logs.join('\n') + (await files.agent.status().catch(String)), /did not create/);

    // Somebody's own clone of the same repository, with a change and a lock in it.
    const clone = createMachine(t);
    const { checkout } = clone.config;
    execFileSync('git', ['clone', '--quiet', clone.config.repositoryUrl, checkout]);
    const changed = path.join(checkout, 'scripts/deploy-vm.sh');
    writeFileSync(changed, 'mine');
    writeFileSync(path.join(checkout, '.git/index.lock'), '');
    await fails(clone, 'a foreign clone');
    assert.equal(readFileSync(changed, 'utf8'), 'mine');
    assert.equal(existsSync(path.join(checkout, '.git/index.lock')), true);
    assert.deepEqual(clone.calls(), []);
  });

test('a clone that fails leaves nothing behind, and removes only its own folder', async (t) => {
  const machine = createMachine(t);
  const { checkout, repositoryUrl } = machine.config;
  const parent = path.dirname(checkout);
  mkdirSync(path.join(parent, 'checkout.new-other'), { recursive: true });
  execFileSync('mv', [repositoryUrl, `${repositoryUrl}.away`]);
  assert.equal(await machine.agent.tick(), false);
  assert.deepEqual(
    readdirSync(parent).filter((name) => name.startsWith('checkout')),
    ['checkout.new-other'],
  );
  execFileSync('mv', [`${repositoryUrl}.away`, repositoryUrl]);
  assert.equal(await machine.agent.tick(), true);
  assert.equal(existsSync(path.join(checkout, '.git')), true);
});

test('a commit that only a merge brought in is not a release, pinned or not', async (t) => {
  const machine = createMachine(t);
  machine.git('checkout', '--quiet', '-b', 'side');
  const side = machine.commit('side');
  machine.git('checkout', '--quiet', 'main');
  machine.commit('main work');
  machine.git('merge', '--quiet', '--no-edit', '-X', 'ours', 'side');
  machine.built.add(side);
  assert.equal(await machine.agent.tick(), true);
  assert.equal(machine.live(), machine.base);
  machine.git('branch', 'production-pin', side);
  assert.equal(await machine.agent.tick(), false);
  assert.equal(machine.live(), machine.base);
  assert.match(machine.logs.at(-1), /main has never pointed at/);
});

test('a failed newest commit whose image disappears for a while is not replaced or repeated', async (t) => {
  const machine = createMachine(t);
  const older = machine.commit('older');
  const failed = machine.commit('failed', { deployFails: true });
  machine.built.add(older).add(failed);
  const results = [await machine.agent.tick(), await machine.agent.tick()];
  machine.missing.add(`app:sha-${failed}`);
  results.push(await machine.agent.tick());
  machine.missing.clear();
  results.push(await machine.agent.tick());
  assert.deepEqual(results, [false, true, true, true]);
  assert.deepEqual(machine.calls(), [`deploy failed sha-${failed} docker`]);
  assert.equal(machine.live(), machine.base);
});

test('the refresh report names the commit it was started for', async (t) => {
  const machine = createMachine(t);
  const released = machine.commit('released');
  machine.built.add(released);
  await machine.agent.tick();
  const unbuilt = machine.commit('unbuilt');
  machine.requests.length = 0;
  machine.time = at('2026-12-30T21:30:20Z');
  machine.broken.add('checkout');
  assert.equal(await machine.agent.tick(), false);
  const reports = () =>
    machine.requests
      .filter(({ url }) => url.includes('telemetry'))
      .map(({ body }) => [body.workflow, body.outcome, body.revision]);
  assert.deepEqual(reports(), [['market-data', 'failure', unbuilt]]);
  // The same after a restart, when main has moved on.
  writeFileSync(
    path.join(machine.config.stateDirectory, 'refresh.json'),
    JSON.stringify({ tick: '2026-12-30T21:30:00.000Z', attempts: 2, sha: unbuilt, outcome: 'running' }),
  );
  machine.broken.clear();
  machine.commit('later');
  await machine.agent.tick();
  assert.deepEqual(reports().at(-1), ['market-data', 'failure', unbuilt]);
});

test('a first release that ends after the tick does not swallow that night’s refresh', async (t) => {
  const machine = createMachine(t);
  machine.built.add(machine.commit('first'));
  machine.time = at('2026-12-30T20:00:00Z');
  await machine.agent.tick();
  machine.time = at('2026-12-30T21:31:00Z');
  assert.equal(await machine.agent.tick(), true);
  assert.deepEqual(machine.calls().slice(1), ['refresh first notAfter=']);
  assert.deepEqual(
    JSON.parse(readFileSync(path.join(machine.config.stateDirectory, 'refresh.json'), 'utf8')),
    {
      tick: '2026-12-30T21:30:00.000Z',
      attempts: 1,
      sha: machine.git('rev-parse', 'main'),
      outcome: 'success',
    },
  );
});

test('a release interrupted after it went live is recorded and reported, not repeated', async (t) => {
  const machine = createMachine(t);
  const first = machine.commit('first');
  machine.built.add(first);
  await machine.agent.tick();
  machine.requests.length = 0;
  writeFileSync(
    path.join(machine.config.stateDirectory, 'deploy.json'),
    JSON.stringify({ sha: first, attempts: 1, outcome: 'running' }),
  );
  assert.equal(await machine.agent.tick(), true);
  assert.equal(await machine.agent.tick(), true);
  assert.equal(machine.calls().length, 1);
  assert.equal(readDeployState(machine).outcome, 'success');
  assert.deepEqual(machine.requests.map(({ body }) => [body.outcome, body.revision]), [['success', first]]);
});

test('an email that could not be sent is tried again every 5 minutes, for 24 hours', async (t) => {
  const machine = createMachine(t);
  machine.built.add(machine.commit('first'));
  await machine.agent.tick();
  const fail = async (name) => {
    machine.built.add(machine.commit(name, { deployFails: true }));
    machine.requests.length = 0;
    await machine.agent.tick();
  };
  machine.mailStatus = 503;
  await fail('broken');
  assert.equal(mails(machine).length, 1);
  machine.time += 4 * 60_000;
  await machine.agent.tick();
  assert.equal(mails(machine).length, 1);
  machine.time += 60_000;
  machine.mailStatus = 200;
  await machine.agent.tick();
  assert.equal(mails(machine).length, 2);
  assert.deepEqual(mails(machine)[0], mails(machine)[1]);
  machine.time += 60 * 60_000;
  await machine.agent.tick();
  assert.equal(mails(machine).length, 2, 'a sent email is not sent again');

  machine.mailStatus = 503;
  await fail('broken again');
  machine.time += 24 * 60 * 60_000;
  await machine.agent.tick();
  const tried = mails(machine).length;
  machine.time += 60 * 60_000;
  machine.mailStatus = 200;
  await machine.agent.tick();
  assert.equal(mails(machine).length, tried);
  assert.match(machine.logs.join('\n'), /Gave up on an email/);
});

test('`check` proves the registry with a private image, and changes and sends nothing', async (t) => {
  const machine = createMachine(t);
  const first = machine.commit('first');
  machine.built.add(first);
  assert.equal(await machine.agent.check(), false);
  assert.match(machine.logs.join('\n'), /FAIL the live release has the record of a complete build/);
  machine.appDown = true;
  machine.slots = [];
  machine.logs.length = 0;
  assert.equal(await machine.agent.check(), false);
  assert.match(machine.logs.join('\n'), /FAIL the live release is known/);
  await assert.rejects(machine.agent.status(), /live release is unknown/);
  machine.slots = null;
  machine.appDown = false;
  await machine.agent.tick();
  machine.requests.length = 0;
  machine.logs.length = 0;
  assert.equal(await machine.agent.check(), true, machine.logs.join('\n'));
  machine.registryDown = true;
  machine.logs.length = 0;
  assert.equal(await machine.agent.check(), false);
  assert.match(machine.logs.join('\n'), /FAIL the registry shows .*HTTP 401/);
  assert.deepEqual(machine.requests, []);
  assert.equal(machine.calls().length, 1);
  assert.doesNotMatch(machine.logs.join('\n'), /re_fixture|local proof/);
});

test('from the command line, a second run does nothing while the first one works', async (t) => {
  const machine = createMachine(t);
  const { root } = machine;
  const go = path.join(root, 'go');
  // It ends when the test says so, or after 10 s, so a second one that should not run cannot hang.
  writeFileSync(
    path.join(root, 'origin/scripts/deploy-vm.sh'),
    `echo deploy >> "${path.join(root, 'calls')}"
for _ in $(seq 200); do [ -e "${go}" ] && break; sleep 0.05; done
echo "$PROCHARTS_IMAGE_TAG" > "${path.join(root, 'serving')}"
`,
  );
  machine.git('add', '-A');
  machine.git('commit', '--quiet', '-m', 'slow deploy');
  machine.built.add(machine.git('rev-parse', 'HEAD'));
  const bin = path.join(root, 'bin');
  mkdirSync(bin);
  writeFileSync(path.join(bin, 'docker'), '#!/bin/sh\necho healthy\n', { mode: 0o755 });
  // Not every development machine has `timeout`.
  writeFileSync(path.join(bin, 'timeout'), '#!/bin/sh\nshift 2\nexec "$@"\n', { mode: 0o755 });
  writeFileSync(path.join(root, 'empty.env'), '');
  const server = createServer(async (request, response) => {
    const url = new URL(request.url, 'http://stand-in');
    const answer =
      url.pathname === '/api/health'
        ? Response.json({ sha: machine.live() })
        : answerRegistry(machine, url, { headers: request.headers });
    response.writeHead(answer.status, Object.fromEntries(answer.headers));
    response.end(await answer.text());
  }).listen(0, '127.0.0.1');
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  await once(server, 'listening');
  const standIn = `http://127.0.0.1:${server.address().port}`;
  const start = (command) => {
    const child = spawn(
      process.execPath,
      [agentPath, command],
      {
        env: {
          ...process.env,
          HOME: root,
          PATH: `${bin}:${process.env.PATH}`,
          PROCHARTS_ENV_FILE: path.join(root, 'empty.env'),
          PROCHARTS_STATE_FILE: path.join(root, 'release'),
          RELEASE_AGENT_HEALTH_URL: `${standIn}/api/health`,
          RELEASE_AGENT_REGISTRY_URL: standIn,
          RELEASE_AGENT_REPOSITORY: path.join(root, 'origin'),
        },
      },
    );
    let output = '';
    child.stdout.on('data', (chunk) => (output += chunk));
    child.stderr.on('data', (chunk) => (output += chunk));
    return { child, done: new Promise((resolve) => child.on('exit', (code) => resolve({ code, output: () => output }))) };
  };
  const firstRun = start('tick');
  for (let wait = 0; wait < 500 && !machine.calls().includes('deploy'); wait += 1)
    await new Promise((resolve) => setTimeout(resolve, 20));
  assert.deepEqual(machine.calls(), ['deploy']);
  const lock = path.join(machine.config.checkout, '.git/index.lock');
  writeFileSync(lock, '');
  const second = await start('tick').done;
  assert.equal(second.code, 75);
  assert.match(second.output(), /Another run is active/);
  assert.equal(existsSync(lock), true, 'a lock that may be in use is left alone');
  const status = await start('status').done;
  assert.equal(status.code, 0);
  assert.match(status.output(), /Running now: a release/);

  // The deploy outlives a killed agent, and still keeps every other run out.
  const agent = execFileSync('pgrep', ['-P', String(firstRun.child.pid)], { encoding: 'utf8' });
  process.kill(Number(agent), 'SIGKILL');
  assert.equal((await firstRun.done).code, 1);
  assert.equal((await start('tick').done).code, 75);
  assert.equal(machine.calls().filter((line) => line === 'deploy').length, 1);
  writeFileSync(go, '');
  let after;
  do after = await start('tick').done;
  while (after.code === 75);
  assert.equal(after.code, 0, after.output());
  assert.equal(machine.calls().filter((line) => line === 'deploy').length, 1);
  assert.equal(readDeployState(machine).outcome, 'success');
});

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
  assert.match(machine.logs.at(-1), /main has never pointed at/);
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
  const [mail, report, ...rest] = machine.requests;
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
  assert.deepEqual(machine.calls().slice(1), ['refresh first notAfter=']);
});

test('after a reboot a release waits for the lake and the database, for 20 minutes at most', async (t) => {
  const machine = createMachine(t);
  const first = machine.commit('first');
  machine.built.add(first);
  machine.uptimeMs = 60_000;
  machine.servicesHealthy = false;
  assert.equal(await machine.agent.tick(), true);
  assert.deepEqual(machine.calls(), []);
  assert.equal(existsSync(path.join(machine.config.stateDirectory, 'deploy.json')), false);
  machine.servicesHealthy = true;
  assert.equal(await machine.agent.tick(), true);
  assert.equal(machine.live(), first);
  // A release may be what repairs an unhealthy service, so it does not wait for ever.
  const second = machine.commit('second');
  machine.built.add(second);
  machine.servicesHealthy = false;
  machine.uptimeMs = 21 * 60_000;
  assert.equal(await machine.agent.tick(), true);
  assert.equal(machine.live(), second);
});

test('a rollback ends a running refresh, which then runs again without losing an attempt', async (t) => {
  const machine = createMachine(t);
  const old = machine.commit('old');
  const latest = machine.commit('latest', { refreshSeconds: 30 });
  machine.built.add(old).add(latest);
  await machine.agent.tick();
  await machine.agent.tick();
  machine.requests.length = 0;
  machine.time = at('2026-12-30T21:30:20Z');
  const running = machine.agent.tick();
  setTimeout(() => machine.git('branch', 'production-pin', old), 300);
  const started = Date.now();
  assert.equal(await running, true);
  assert.ok(Date.now() - started < 10_000, 'the refresh was ended');
  assert.deepEqual(machine.requests, [], 'an ended refresh is not a failure');
  assert.equal(await machine.agent.tick(), true);
  assert.equal(machine.live(), old);
  assert.deepEqual(
    JSON.parse(readFileSync(path.join(machine.config.stateDirectory, 'refresh.json'), 'utf8')),
    { tick: '2026-12-30T21:30:00.000Z', attempts: 0, outcome: 'ended' },
  );
  machine.commit('fast');
  await machine.agent.tick();
  assert.equal(machine.calls().at(-1), 'refresh fast notAfter=');
});

test('a checkout interrupted by a reboot does not block the next one', async (t) => {
  const machine = createMachine(t);
  machine.built.add(machine.commit('first'));
  await machine.agent.tick();
  mkdirSync(path.join(machine.config.checkout, '.git/refs/remotes/origin'), { recursive: true });
  for (const lock of ['index.lock', 'HEAD.lock', 'refs/remotes/origin/main.lock'])
    writeFileSync(path.join(machine.config.checkout, '.git', lock), '');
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
  assert.match(mails(machine)[0].text, /refused access to release: HTTP 401/);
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
  assert.deepEqual(machine.calls().slice(1), ['refresh first notAfter=', 'refresh first notAfter=']);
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
  assert.equal(machine.calls().at(-1), 'refresh first notAfter=2026-12-31T14:29:59.999Z');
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
  assert.deepEqual(machine.calls().slice(1), ['refresh second notAfter=', 'refresh second notAfter=']);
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
    'echo "$VENUE TO=$TO $INTERVALS $USE_ALPACA $TAIL_ONLY" >> "$CALLS"; [ "$RUN_LABEL" = procharts.daily-tail=1 ] || exit 3; [ "$VENUE" = forex ] && exit "$FOREX_STATUS"; [ "$VENUE" = stocks ] && exit 10; exit 0\n',
  );
  writeFileSync(
    path.join(scripts, 'audit-tail-freshness.sh'),
    'echo "audit $AUDIT_MAX_SESSIONS_BEHIND" >> "$CALLS"; exit "$AUDIT_STATUS"\n',
  );
  writeFileSync(
    path.join(root, 'bin/docker'),
    '#!/usr/bin/env bash\ncase "$1" in\ncompose) echo lake ;;\ninspect) echo "$HEALTH" ;;\nps) [[ "$*" == *label=procharts.daily-tail* ]] || exit 0; [[ "$LIST_FAILS" ]] && exit 1; [[ -e "$LEFTOVER" ]] && echo leftover; exit 0 ;;\nrm) echo "$*" >> "$REMOVED"; [[ "$REMOVE_FAILS" ]] && exit 1; [[ "$REMOVE_IGNORED" ]] || rm -f "$LEFTOVER" ;;\nesac\n',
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
        REMOVED: path.join(root, 'removed'),
        LEFTOVER: path.join(root, 'leftover'),
        HEALTH: 'healthy',
        FOREX_STATUS: '0',
        AUDIT_STATUS: '0',
        READY_TIMEOUT_SECONDS: '0',
        NOT_AFTER: '',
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
  // The clock moves 10 minutes with every venue, from before the open to after it.
  writeFileSync(
    path.join(root, 'bin/date'),
    '#!/usr/bin/env bash\ncount=$(cat "$CLOCK" 2>/dev/null || echo 0)\necho $((count + 1)) > "$CLOCK"\necho "2026-12-30T14:$((15 + 10 * count)):00.000Z"\n',
    { mode: 0o755 },
  );
  const crossing = { CLOCK: path.join(root, 'clock'), NOT_AFTER: '2026-12-30T14:29:59.999Z' };
  const [stocks, forex, commodities, bonds] = venues('x').map((line) => line.replace('TO=x', 'TO='));
  const at1415 = '2026-12-30T14:15:00.000Z';
  assert.deepEqual((await attempt(crossing)).calls, [
    stocks.replace('TO=', `TO=${at1415}`),
    forex.replace('TO=', 'TO=2026-12-30T14:25:00.000Z'),
    commodities.replace('TO=', `TO=${crossing.NOT_AFTER}`),
    bonds.replace('TO=', `TO=${crossing.NOT_AFTER}`),
    'audit 2',
  ]);
  rmSync(crossing.CLOCK);
  // It ended before the open, so no bellwether can hold a forming bar.
  const early = await attempt({ ...crossing, NOT_AFTER: '2026-12-30T14:59:59.999Z' });
  assert.equal(early.calls.at(-1), 'audit 1');
  rmSync(path.join(root, 'bin/date'));
  assert.deepEqual(await attempt({ HEALTH: 'starting' }), { code: 1, calls: ['audit 1'] });
  // A container of an earlier refresh is removed before the first venue starts.
  const leftover = path.join(root, 'leftover');
  writeFileSync(leftover, '');
  assert.deepEqual(await attempt(), { code: 0, calls: [...venues(), 'audit 1'] });
  assert.equal(readFileSync(path.join(root, 'removed'), 'utf8'), 'rm --force leftover\n');
  // Without proof that none is left, no venue starts and the run fails.
  assert.deepEqual(await attempt({ LIST_FAILS: '1' }), { code: 1, calls: ['audit 1'] });
  for (const problem of ['REMOVE_FAILS', 'REMOVE_IGNORED']) {
    writeFileSync(leftover, '');
    assert.deepEqual(await attempt({ [problem]: '1' }), { code: 1, calls: ['audit 1'] }, problem);
  }
  rmSync(leftover);
  // One that a venue leaves behind stops the venues after it, and fails the run at the end.
  writeFileSync(
    path.join(scripts, 'backfill-us-market.sh'),
    'echo "$VENUE" >> "$CALLS"; [ "$VENUE" = "$LEAVES" ] && : > "$LEFTOVER"; exit 0\n',
  );
  const leaves = (venue) => attempt({ LEAVES: venue, REMOVE_FAILS: '1' });
  assert.deepEqual(await leaves('forex'), { code: 1, calls: ['stocks', 'forex', 'audit 1'] });
  rmSync(leftover);
  assert.deepEqual(await leaves('bonds'), {
    code: 1,
    calls: ['stocks', 'forex', 'commodities', 'bonds', 'audit 1'],
  });
});

test('the service cannot run twice at once, and the installer starts nothing', async () => {
  const service = await read('infra/release-agent/procharts-release.service');
  const timer = await read('infra/release-agent/procharts-release.timer');
  const installer = await read('infra/release-agent/install-release-agent.sh');
  const agent = await read('infra/release-agent/release-agent.mjs');
  assert.match(service, /^Type=oneshot$/m);
  assert.match(service, /^User=ooo$/m);
  assert.match(service, /^TimeoutStartSec=7h$/m);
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
  // The record names each of them with its own digest, and is written after the last push.
  for (const image of pushed) {
    assert.ok(workflow.includes(`name: Build and push ${image} image\n        id: ${image}\n`));
    assert.ok(workflow.includes(`"${image}":"\${{ steps.${image}.outputs.digest }}"`), image);
  }
  assert.ok(workflow.indexOf('scripts/record-release.sh') > workflow.lastIndexOf('push: true'));
  const recorder = await read('scripts/record-release.sh');
  assert.ok(recorder.includes(`index:${RECORD_ANNOTATION}=`));
});
