#!/usr/bin/env node
// Runs on VM 102 every minute (procharts-release.timer) and does at most one thing per run:
//
//   1. releases the newest commit on `main` whose build is complete, or
//   2. runs the nightly 1d refresh when it is due.
//
// A run holds one lock from its first to its last step, however it was started, so two never
// overlap: a deploy waits for a refresh and the reverse, and a waiting deploy picks the newest
// commit when its turn comes.
//
// GitHub cannot start anything here. The agent reads two branches of the public repository and the
// image registry: `main`, and `production-pin`, which holds a rollback. While `production-pin`
// exists, its commit is the release, whatever `main` holds. Only commits of `main`'s first-parent
// history are released: the commits `main` itself has pointed at, not those a merge brought in.
//
// deploy-vm.yml ends a complete build with a release record: `procharting-release:sha-<commit>`,
// which names the digest of every image. A release starts only if every tag has the digest in its
// record at that moment. deploy-vm.sh then pulls by tag, so a tag that changes in between is not
// noticed (README.md, "Known limits").
//
//   release-agent.mjs tick      what the timer runs
//   release-agent.mjs status    the live release and what the next run would do; changes nothing
//   release-agent.mjs check     whether everything a run needs works; changes and sends nothing
//   release-agent.mjs retry     forget a failed deploy, so the next run tries it again
//   release-agent.mjs refresh   run the refresh at the next run, even if tonight's succeeded
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { uptime } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  isNewYorkSessionOpen,
  latestTickAtOrBefore,
  settledBound,
} from '../../scripts/market-data-daily-tail-guard.mjs';
import { reportWorkflowOutcome } from '../../scripts/report-observability.mjs';

const IMAGES = [
  'app',
  'market-data',
  'scanner',
  'alerts',
  'data-quality',
  'observability',
  'python-runner',
];
// For a rollback to a commit from before release records. deploy-vm.sh releases without the other
// two images, which older commits do not have, and changes Redis, the database and services before
// it pulls the app image.
const LEGACY_IMAGES = ['app', 'market-data', 'scanner', 'data-quality', 'python-runner'];
export const RECORD_ANNOTATION = 'io.procharts.release';
const MANIFEST_TYPES = [
  'application/vnd.oci.image.index.v1+json',
  'application/vnd.oci.image.manifest.v1+json',
  'application/vnd.docker.distribution.manifest.list.v2+json',
  'application/vnd.docker.distribution.manifest.v2+json',
].join(', ');
const MAX_ATTEMPTS = 2;
// An email that could not be sent is tried again this often, for this long.
const EMAIL_RETRY_MS = 5 * 60_000;
const EMAIL_EXPIRY_MS = 24 * 60 * 60_000;
const LOCK_BUSY = 75;
// Python, because Node has no flock. The lock belongs to the kernel, so it ends with its holders.
// RELEASE_AGENT_LOCK is its file descriptor, which runScript hands on: a deploy that outlives a
// killed agent still holds the lock.
const LOCK_SCRIPT = `import fcntl, os, sys
lock = os.open(sys.argv[1], os.O_RDWR | os.O_CREAT, 0o600)
try:
    fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
except BlockingIOError:
    sys.exit(${LOCK_BUSY})
os.set_inheritable(lock, True)
os.environ['RELEASE_AGENT_LOCK'] = str(lock)
os.execvp(sys.argv[2], sys.argv[2:])
`;
// How long GitHub or the registry may be unreadable before the owner is told.
const LOOKUP_ALERT_MS = 15 * 60_000;
// One git or registry call. Without a limit a stalled connection would stop everything, silently.
const LOOKUP_LIMIT_MS = 2 * 60_000;
const CLONE_LIMIT_MS = 10 * 60_000;
// Postgres has taken up to 8 minutes to accept connections after the daily reboot.
const BOOT_WAIT_MS = 20 * 60_000;
const ROLLBACK_POLL_MS = 60_000;
// Set in the clone the agent makes, so it never takes another folder for its own.
const CHECKOUT_MARK = 'procharts.releaseAgent';
// Commits after the live one that are looked at. More without a complete build is an error.
const MAX_COMMITS = 100;
// A refresh runs for at most 6 hours, after waiting up to 20 minutes for the services.
const REFRESH_SPAN_MS = 6.5 * 60 * 60_000;
const SHA_PATTERN = /^[0-9a-f]{40}$/;
// Runs never overlap, so work still marked as running was interrupted by a reboot or a stop.
const isSpent = (last) => last?.outcome === 'running' && last.attempts >= MAX_ATTEMPTS;
const APP_ENV_KEYS = [
  'ALERTS_FROM_EMAIL',
  'ALERTS_RESEND_API_KEY',
  'OBSERVABILITY_INGEST_TOKEN',
  'PROCHARTS_ADMIN_PASSWORD',
];

/** Paths and settings; every one can be set in the service's environment. */
export function readConfig(environment = process.env) {
  const home = environment.HOME || '/home/ooo';
  const directory = environment.RELEASE_AGENT_DIR || path.join(home, 'procharts-release');
  const imageNamespace = environment.PROCHARTS_IMAGE_NAMESPACE || 'ghcr.io/rabinovich101';
  const [registryHost, ...owner] = imageNamespace.split('/');
  return {
    repositoryUrl:
      environment.RELEASE_AGENT_REPOSITORY || 'https://github.com/rabinovich101/ProCharting.git',
    registryHost,
    registryUrl: environment.RELEASE_AGENT_REGISTRY_URL || `https://${registryHost}`,
    imagePrefix: `${owner.join('/')}/procharting-`,
    // The public port on this machine: Caddy, and behind it whichever app container is live.
    healthUrl:
      environment.RELEASE_AGENT_HEALTH_URL ||
      `http://127.0.0.1:${environment.PROCHARTS_PORT || '3000'}/api/health`,
    checkout: path.join(directory, 'checkout'),
    stateDirectory: path.join(directory, 'state'),
    dockerConfig: path.join(directory, 'docker'),
    lockFile: path.join(directory, 'lock'),
    lock: environment.RELEASE_AGENT_LOCK ? Number(environment.RELEASE_AGENT_LOCK) : undefined,
    appEnvFile: environment.PROCHARTS_ENV_FILE || '/etc/procharts/app.env',
    telemetryUrl: environment.PROCHARTS_TELEMETRY_URL || 'https://tradingvoo.com/api/telemetry',
    alertEmail: environment.RELEASE_AGENT_ALERT_EMAIL || '',
  };
}

/**
 * Which commit to release now. Throws when that cannot be said for certain.
 * @param {object} input
 * @param {string[]} input.history `main`'s first-parent commits, newest first
 * @param {string|null} input.pinned the commit of `production-pin`, or null without that branch
 * @param {string|null} input.live the released commit, or null when it is not certain
 * @param {{sha: string, attempts: number, outcome: string}|null} input.lastDeploy
 * @param {(sha: string, options?: {rollback: boolean}) => Promise<boolean>} input.isBuilt
 * @returns {Promise<{sha: string|null, reason: string}>}
 */
export async function chooseRelease({ history, pinned, live, lastDeploy, isBuilt }) {
  /** Why the last commit that was tried is not tried again, or '' for any other commit. */
  const refuse = (sha) => {
    if (lastDeploy?.sha !== sha) return '';
    if (lastDeploy.outcome === 'failure' || isSpent(lastDeploy))
      return `${sha} failed to deploy; waiting for a newer commit or \`retry\`.`;
    return lastDeploy.outcome === 'success'
      ? `${sha} was live and was replaced by hand; waiting for a newer commit or \`retry\`.`
      : '';
  };
  if (pinned) {
    if (!history.includes(pinned))
      throw new Error(
        `production-pin is ${pinned}, which main has never pointed at. Move or delete the branch.`,
      );
    if (pinned === live) return { sha: null, reason: `${pinned} is live and pinned.` };
    const refusal = refuse(pinned);
    if (refusal) return { sha: null, reason: refusal };
    if (!(await isBuilt(pinned, { rollback: true })))
      throw new Error(`production-pin is ${pinned}, which has no complete build.`);
    return { sha: pinned, reason: `${pinned} is pinned.` };
  }
  if (!live)
    throw new Error(
      'The live release is unknown: the app does not answer, and not exactly one app container names its release. Only production-pin is released.',
    );
  const position = history.indexOf(live);
  if (position < 0)
    throw new Error(`${live} is live, but main has never pointed at it, so nothing is newer.`);
  if (position === 0)
    return { sha: null, reason: `${live} is live and is the newest commit on main.` };
  for (const sha of history.slice(0, Math.min(position, MAX_COMMITS))) {
    // Before its build is looked at: nothing older may take the place of the commit tried last.
    const refusal = refuse(sha);
    if (refusal) return { sha: null, reason: refusal };
    if (await isBuilt(sha))
      return { sha, reason: `${sha} is the newest commit on main with a complete build.` };
  }
  if (position > MAX_COMMITS)
    throw new Error(`None of the ${MAX_COMMITS} newest commits on main has a complete build.`);
  return { sha: null, reason: `${live} is live; no newer commit has a complete build yet.` };
}

/**
 * Whether the nightly refresh runs now. It is due from each weekday 21:30 UTC tick until it
 * succeeds, for at most two attempts. `notAfter` is 1 ms before today's New York open, once the
 * session is open or could open while the refresh runs: a fetch past it stores a forming bar.
 * @param {{now: number, requested: boolean, last: {tick: string, attempts: number, outcome: string}|null}} input
 * @returns {{due: boolean, tick: string, attempts: number, notAfter: string, reason: string}}
 */
export function decideRefresh({ now, requested, last }) {
  const tick = new Date(latestTickAtOrBefore(now)).toISOString();
  const attempts = last?.tick === tick ? last.attempts : 0;
  const bound = settledBound(now);
  const untilOpen = Date.parse(bound) + 1 - now;
  const opensSoon =
    untilOpen > 0 && untilOpen <= REFRESH_SPAN_MS && isNewYorkSessionOpen(now + untilOpen);
  const base = { tick, attempts, notAfter: '' };
  const notAfter = opensSoon || isNewYorkSessionOpen(now) ? bound : '';
  if (requested)
    return { ...base, attempts: 0, due: true, notAfter, reason: 'A refresh was requested.' };
  if (last?.tick === tick && last.outcome === 'success')
    return { ...base, due: false, reason: `Refreshed for ${tick}.` };
  if (last?.tick === tick && last.outcome === 'baseline')
    return { ...base, due: false, reason: `Installed after ${tick}; starts with the next night.` };
  if (attempts >= MAX_ATTEMPTS)
    return { ...base, due: false, reason: `Failed ${attempts} times for ${tick}.` };
  return {
    ...base,
    due: true,
    notAfter,
    reason: `The refresh for ${tick} is due${attempts ? ' again after a failed attempt' : ''}.`,
  };
}

/**
 * Runs a command. `capture` returns its output; otherwise the output goes to the journal. After
 * `limitMs` it is killed with everything it started. `signal` sends it SIGTERM. `holds` is a file
 * descriptor it keeps open: Node does not pass on any other.
 */
export function runCommand(
  command,
  args,
  { capture = false, env = process.env, cwd, limitMs, signal, holds } = {},
) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd,
      env,
      // Its own process group, so the limit also ends git's and docker's helpers.
      detached: limitMs !== undefined,
      stdio: [
        'ignore',
        capture ? 'pipe' : 'inherit',
        capture ? 'pipe' : 'inherit',
        ...(holds === undefined ? [] : [holds]),
      ],
    });
    const limit =
      limitMs === undefined
        ? undefined
        : setTimeout(() => {
            stderr += `${command}: no answer within ${limitMs / 1_000} s`;
            process.kill(-child.pid, 'SIGKILL');
          }, limitMs);
    const stop = () => child.kill('SIGTERM');
    signal?.addEventListener('abort', stop, { once: true });
    let stdout = '';
    let stderr = '';
    child.stdout?.on('data', (chunk) => (stdout += chunk));
    child.stderr?.on('data', (chunk) => (stderr += chunk));
    const settle = () => {
      clearTimeout(limit);
      signal?.removeEventListener('abort', stop);
    };
    child.on('error', (error) => {
      settle();
      reject(error);
    });
    child.on('close', (code) => {
      settle();
      resolve({ code: code ?? 1, stdout, stderr });
    });
  });
}

export function createAgent({
  config = readConfig(),
  run = runCommand,
  fetchImpl = fetch,
  now = Date.now,
  uptimeMs = () => uptime() * 1_000,
  rollbackPollMs = ROLLBACK_POLL_MS,
  log = console.log,
} = {}) {
  const statePath = (name) => path.join(config.stateDirectory, name);
  const readState = (name) => {
    try {
      return JSON.parse(readFileSync(statePath(name), 'utf8'));
    } catch {
      return null;
    }
  };
  const writeState = (name, value) => {
    mkdirSync(config.stateDirectory, { recursive: true });
    // Renamed into place, so a reboot cannot leave half a file.
    writeFileSync(`${statePath(name)}.new`, `${JSON.stringify(value)}\n`);
    renameSync(`${statePath(name)}.new`, statePath(name));
  };

  const git = async (...args) => {
    // Without autoDetach=false git cleans up in a background process, which systemd ends with the run.
    const options = ['-C', config.checkout, '-c', 'gc.autoDetach=false'];
    const result = await run('git', [...options, ...args], {
      capture: true,
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
      limitMs: LOOKUP_LIMIT_MS,
    });
    if (result.code !== 0)
      throw new Error(`git ${args[0]} failed: ${result.stderr.trim().slice(0, 300)}`);
    return result.stdout.trim();
  };

  /**
   * Whether the agent's clone is there. Throws for any other folder in its place: `git checkout
   * --force` and the lock cleanup would destroy somebody's work in it.
   */
  const hasCheckout = async () => {
    if (!existsSync(config.checkout)) return false;
    const mark = existsSync(path.join(config.checkout, '.git'))
      ? await git('config', '--local', '--get', CHECKOUT_MARK).catch(() => '')
      : '';
    if (mark !== config.repositoryUrl)
      throw new Error(
        `${config.checkout} is a folder this agent did not create. Move it away; nothing was changed.`,
      );
    return true;
  };

  /** Clones beside the final place and moves it there when it is complete. */
  const createCheckout = async () => {
    mkdirSync(path.dirname(config.checkout), { recursive: true });
    const clone = mkdtempSync(`${config.checkout}.new-`);
    try {
      const { code, stderr } = await run(
        'git',
        [
          'clone',
          '--quiet',
          '--no-checkout',
          '--single-branch',
          '--branch=main',
          `--config=${CHECKOUT_MARK}=${config.repositoryUrl}`,
          config.repositoryUrl,
          clone,
        ],
        {
          capture: true,
          env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
          limitMs: CLONE_LIMIT_MS,
        },
      );
      if (code !== 0) throw new Error(`git clone failed: ${stderr.trim().slice(0, 300)}`);
      renameSync(clone, config.checkout);
    } catch (error) {
      // The folder mkdtemp has just created, and nothing else.
      rmSync(clone, { recursive: true, force: true });
      throw error;
    }
  };

  const fetchBranches = async () => {
    if (!(await hasCheckout())) await createCheckout();
    // --prune forgets production-pin once it is deleted on GitHub.
    await git(
      'fetch',
      '--quiet',
      '--prune',
      '--no-tags',
      'origin',
      '+refs/heads/main:refs/remotes/origin/main',
      // A pattern, because naming a branch that does not exist fails the fetch.
      '+refs/heads/production-*:refs/remotes/origin/production-*',
    );
  };

  /**
   * The commit that serves the site, or null when that is not certain. The app answers with the
   * commit built into its image. When it is down, its container still has the label deploy-vm.sh
   * gave it, and there is one container except during a switch. deploy-vm.sh's own state file is not
   * used: a write that failed leaves an old release in it.
   */
  const readLiveCommit = async () => {
    try {
      const response = await fetchImpl(config.healthUrl, { signal: AbortSignal.timeout(10_000) });
      const { sha } = await response.json();
      if (SHA_PATTERN.test(sha)) return sha;
    } catch {
      // Down, or not the app.
    }
    const containers = await run(
      'docker',
      [
        'ps',
        '--all',
        '--filter',
        'name=^procharts-app-(blue|green)$',
        '--format',
        '{{.Label "procharts.release.tag"}}',
      ],
      { capture: true, limitMs: LOOKUP_LIMIT_MS },
    ).catch(() => ({ code: 1, stdout: '' }));
    if (containers.code !== 0) return null;
    const [tag, ...others] = containers.stdout.replace(/\n$/, '').split('\n');
    return others.length === 0 ? (tag.match(/^sha-([0-9a-f]{40})$/)?.[1] ?? null) : null;
  };

  /** Throws unless git says clearly whether there is a pin: a mistake here undoes a rollback. */
  const readPin = async () => {
    const ref = 'refs/remotes/origin/production-pin';
    // Lists nothing, successfully, when the branch is not there. It also lists `production-pin/x`.
    const listed = await git('for-each-ref', '--format=%(refname) %(objectname)', ref);
    const line = listed.split('\n').find((entry) => entry.startsWith(`${ref} `));
    if (!line) return null;
    const pinned = line.slice(ref.length + 1);
    if (!SHA_PATTERN.test(pinned)) throw new Error(`production-pin is unreadable: ${pinned}`);
    return pinned;
  };

  const readHistory = async () =>
    (await git('rev-list', '--first-parent', 'refs/remotes/origin/main')).split('\n');

  /** The `docker login` for the registry, as an Authorization header. */
  const readRegistryLogin = () => {
    try {
      const file = path.join(config.dockerConfig, 'config.json');
      const login = JSON.parse(readFileSync(file, 'utf8')).auths?.[config.registryHost]?.auth;
      return login ? { authorization: `Basic ${login}` } : {};
    } catch {
      return {};
    }
  };

  /** A manifest and its digest, or null when the registry says it does not exist. */
  const readManifest = async (image, sha) => {
    const repository = `${config.imagePrefix}${image}`;
    const signal = AbortSignal.timeout(LOOKUP_LIMIT_MS);
    const query = new URLSearchParams({
      service: config.registryHost,
      scope: `repository:${repository}:pull`,
    });
    const access = await fetchImpl(`${config.registryUrl}/token?${query}`, {
      headers: readRegistryLogin(),
      signal,
    });
    if (!access.ok) throw new Error(`The registry refused access to ${image}: HTTP ${access.status}`);
    const { token } = await access.json();
    const response = await fetchImpl(`${config.registryUrl}/v2/${repository}/manifests/sha-${sha}`, {
      headers: { accept: MANIFEST_TYPES, authorization: `Bearer ${token}` },
      signal,
    });
    if (response.status === 404) {
      await response.body?.cancel();
      return null;
    }
    if (!response.ok) throw new Error(`The registry answered HTTP ${response.status} for ${image}`);
    return {
      digest: response.headers.get('docker-content-digest'),
      manifest: await response.json(),
    };
  };

  /** Whether the commit's build is complete: its record exists and every tag still matches it. */
  const isBuilt = async (sha, { rollback = false } = {}) => {
    const found = await readManifest('release', sha);
    if (!found) {
      if (!rollback) return false;
      // Only a commit whose own workflow writes no record may go without one.
      const workflow = await git('show', `${sha}:.github/workflows/deploy-vm.yml`);
      if (workflow.includes('scripts/record-release.sh')) return false;
      for (const image of LEGACY_IMAGES) if (!(await readManifest(image, sha))) return false;
      return true;
    }
    const record = JSON.parse(found.manifest.annotations?.[RECORD_ANNOTATION] ?? '{}');
    if (record.sha !== sha) throw new Error(`The release record of ${sha} is not for that commit.`);
    for (const image of IMAGES) {
      if (!record.images?.[image]) throw new Error(`The release record of ${sha} lacks ${image}.`);
      const current = await readManifest(image, sha);
      if (current?.digest !== record.images[image]) return false;
    }
    return true;
  };

  /** Everything chooseRelease needs. */
  const readRelease = async () => {
    await fetchBranches();
    return {
      history: await readHistory(),
      pinned: await readPin(),
      live: await readLiveCommit(),
      lastDeploy: readState('deploy.json'),
      isBuilt,
    };
  };

  const planRelease = async () => {
    const input = await readRelease();
    return { pinned: input.pinned, ...(await chooseRelease(input)) };
  };

  /** The few settings the agent needs from app.env, which is a shell file. */
  const readAppEnvironment = async () => {
    const result = await run(
      'bash',
      ['-c', 'set -a; source "$1" >/dev/null 2>&1; env -0', 'bash', config.appEnvFile],
      { capture: true, limitMs: LOOKUP_LIMIT_MS },
    );
    const values = Object.fromEntries(
      result.stdout.split('\0').map((entry) => {
        const separator = entry.indexOf('=');
        return [entry.slice(0, separator), entry.slice(separator + 1)];
      }),
    );
    return Object.fromEntries(APP_ENV_KEYS.map((key) => [key, values[key]?.trim() ?? '']));
  };

  const canEmail = (secrets) =>
    Boolean(config.alertEmail && secrets.ALERTS_RESEND_API_KEY && secrets.ALERTS_FROM_EMAIL);

  const sendEmail = async (secrets, { subject, text }) => {
    const response = await fetchImpl('https://api.resend.com/emails', {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(15_000),
      headers: {
        authorization: `Bearer ${secrets.ALERTS_RESEND_API_KEY}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        from: secrets.ALERTS_FROM_EMAIL,
        to: [config.alertEmail],
        subject,
        text,
      }),
    });
    await response.body?.cancel();
    if (!response.ok) throw new Error(`Resend answered HTTP ${response.status}.`);
  };

  /** Sends the emails that are due. One that fails stays for a later run, for 24 hours. */
  const sendPendingEmails = async () => {
    const pending = readState('emails.json') ?? [];
    if (!pending.some((email) => email.nextTryAt <= now())) return;
    const secrets = await readAppEnvironment();
    const remaining = [];
    for (const email of pending) {
      if (email.nextTryAt > now()) {
        remaining.push(email);
        continue;
      }
      if (!canEmail(secrets)) {
        log(`Not mailed, because no address or Resend settings are set: ${email.subject}`);
        continue;
      }
      try {
        await sendEmail(secrets, email);
      } catch (error) {
        const expired = now() - email.createdAt >= EMAIL_EXPIRY_MS;
        log(`${expired ? 'Gave up on an email' : 'An email waits for a later try'}: ${email.subject} (${error.message})`);
        if (!expired) remaining.push({ ...email, nextTryAt: now() + EMAIL_RETRY_MS });
      }
    }
    writeState('emails.json', remaining);
  };

  const readTelemetryToken = (secrets) =>
    secrets.OBSERVABILITY_INGEST_TOKEN ||
    (secrets.PROCHARTS_ADMIN_PASSWORD
      ? createHash('sha256')
          .update(`procharts-telemetry:${secrets.PROCHARTS_ADMIN_PASSWORD}`)
          .digest('hex')
      : '');

  /** Tells /admin/health, and the owner by email when it failed. */
  const deliver = async ({ workflow, kind, succeeded, sha, subject, text }) => {
    if (!succeeded) {
      const createdAt = now();
      const pending = readState('emails.json') ?? [];
      writeState('emails.json', [...pending, { subject, text, createdAt, nextTryAt: createdAt }]);
      await sendPendingEmails();
    }
    const secrets = await readAppEnvironment();
    await reportWorkflowOutcome(
      {
        PROCHARTS_TELEMETRY_URL: config.telemetryUrl,
        PROCHARTS_TELEMETRY_TOKEN: readTelemetryToken(secrets),
        WORKFLOW_NAME: workflow,
        WORKFLOW_KIND: kind,
        WORKFLOW_CONCLUSION: succeeded ? 'success' : 'failure',
        WORKFLOW_RUN_ID: String(now()),
        WORKFLOW_SHA: sha ?? '',
      },
      fetchImpl,
      { log },
    ).then(
      (state) => log(`Health report: ${state}.`),
      (error) => log(`Health report failed: ${error.message}`),
    );
  };

  /** A report that cannot be sent never changes the outcome of the work. */
  const announce = (result) =>
    deliver(result).catch((error) => log(`Could not report the result: ${error.message}`));

  /** Checks out `ref` and runs one of its scripts. Every way to fail returns a reason. */
  const runScript = async ({ ref, limit, killAfter, script, env, signal }) => {
    try {
      if (!(await hasCheckout())) throw new Error('there is no checkout yet');
      await git('checkout', '--quiet', '--force', '--detach', ref);
      const { code } = await run('timeout', [`--kill-after=${killAfter}`, limit, 'bash', script], {
        cwd: config.checkout,
        env: { ...process.env, ...env },
        signal,
        holds: config.lock,
      });
      return code === 0 ? null : `ended with exit ${code}`;
    } catch (error) {
      return `could not start: ${error.message}`;
    }
  };

  const finishDeploy = async (sha, attempts, failure) => {
    const live = failure ? await readLiveCommit() : sha;
    writeState('deploy.json', {
      sha,
      attempts,
      outcome: failure ? 'failure' : 'success',
      at: new Date(now()).toISOString(),
    });
    log(failure ? `The release of sha-${sha} ${failure}.` : `sha-${sha} is live.`);
    await announce({
      workflow: 'Deploy VM',
      kind: 'deployment',
      succeeded: !failure,
      sha,
      subject: `ProCharts: the release of ${sha.slice(0, 8)} failed`,
      text: [
        `The release of sha-${sha} ${failure}. Live now: ${live ?? 'unknown'}.`,
        'It is not tried again until a newer commit is built, or until you run this on the VM:',
        'procharts-release retry',
        'Log: journalctl -u procharts-release.service',
      ].join('\n'),
    });
    return !failure;
  };

  const deploy = async (sha, pinned) => {
    const previous = readState('deploy.json');
    const attempts = (previous?.sha === sha ? previous.attempts : 0) + 1;
    writeState('deploy.json', {
      sha,
      attempts,
      outcome: 'running',
      at: new Date(now()).toISOString(),
    });
    log(`Releasing sha-${sha}, attempt ${attempts}.`);
    const failure = await runScript({
      // A rollback runs main's scripts with the old images: an old script does not know what a
      // newer release has changed on this machine.
      ref: pinned ? 'refs/remotes/origin/main' : sha,
      limit: '30m',
      killAfter: '10m',
      script: 'scripts/deploy-vm.sh',
      env: { DOCKER_CONFIG: config.dockerConfig, PROCHARTS_IMAGE_TAG: `sha-${sha}` },
    });
    return finishDeploy(
      sha,
      attempts,
      failure ?? ((await readLiveCommit()) === sha ? null : 'ended without making it live'),
    );
  };

  const planRefresh = () => {
    const last = readState('refresh.json');
    const requested = existsSync(statePath('refresh-requested'));
    return { last, ...decideRefresh({ now: now(), requested, last }) };
  };

  /** @param {{tick: string, attempts: number, sha: string|null}} attempt */
  const finishRefresh = async ({ tick, attempts, sha }, failure) => {
    writeState('refresh.json', {
      tick,
      attempts,
      sha,
      outcome: failure ? 'failure' : 'success',
    });
    log(failure ? `The refresh ${failure}.` : 'The refresh succeeded.');
    await announce({
      workflow: 'Maintain Daily Market Data',
      kind: 'ci',
      succeeded: !failure,
      sha,
      subject: `ProCharts: the nightly refresh failed (attempt ${attempts} of ${MAX_ATTEMPTS})`,
      text: [
        `The 1d refresh for ${tick} ${failure}.`,
        attempts < MAX_ATTEMPTS
          ? 'It runs once more now.'
          : 'It does not run again before the next night.',
        'Log: journalctl -u procharts-release.service',
      ].join('\n'),
    });
    return !failure;
  };

  /** Calls `onRollback` once `production-pin` asks for a release that has not been tried. */
  const watchForRollback = (onRollback) => {
    let looking = false;
    const look = async () => {
      if (looking) return;
      looking = true;
      try {
        const input = await readRelease();
        if (!input.pinned) return;
        const { sha } = await chooseRelease(input);
        if (sha) onRollback();
      } catch {
        // The next look tries again, and the next run reports a lookup that keeps failing.
      } finally {
        looking = false;
      }
    };
    const timer = setInterval(look, rollbackPollMs);
    return () => clearInterval(timer);
  };

  const refresh = async ({ tick, attempts, notAfter }) => {
    // Kept with the attempt, so its report names this commit however the attempt ends.
    const sha = await git('rev-parse', 'refs/remotes/origin/main').catch(() => null);
    const attempt = { tick, attempts: attempts + 1, sha };
    writeState('refresh.json', { ...attempt, outcome: 'running' });
    rmSync(statePath('refresh-requested'), { force: true });
    log(`Nightly refresh, attempt ${attempt.attempts}${notAfter ? `, up to ${notAfter}` : ''}.`);
    // A rollback cannot wait hours for the refresh.
    const rollback = new AbortController();
    const stopWatching = watchForRollback(() => rollback.abort());
    const failure = await runScript({
      ref: sha ?? 'refs/remotes/origin/main',
      limit: '6h',
      killAfter: '2m',
      script: 'services/market-data/scripts/refresh-daily-tail.sh',
      env: { NOT_AFTER: notAfter },
      signal: rollback.signal,
    });
    stopWatching();
    if (rollback.signal.aborted && failure) {
      writeState('refresh.json', { tick, attempts, outcome: 'ended' });
      log('Ended the refresh for a rollback. It runs again after the rollback.');
      return true;
    }
    return finishRefresh(attempt, failure);
  };

  /**
   * Gives interrupted work its result. A release that is live was interrupted after the switch and
   * succeeded. Nothing tries work again after its last attempt, so that is a failure the owner
   * hears about.
   * @returns {Promise<boolean>} whether anything failed
   */
  const settleInterrupted = async () => {
    const running = readState('deploy.json');
    if (running?.outcome === 'running' && running.sha === (await readLiveCommit()))
      await finishDeploy(running.sha, running.attempts, null);
    const lastDeploy = readState('deploy.json');
    const lastRefresh = readState('refresh.json');
    if (isSpent(lastDeploy))
      await finishDeploy(
        lastDeploy.sha,
        lastDeploy.attempts,
        `was interrupted ${lastDeploy.attempts} times`,
      );
    if (isSpent(lastRefresh))
      await finishRefresh(
        { ...lastRefresh, sha: lastRefresh.sha ?? null },
        `was interrupted ${lastRefresh.attempts} times`,
      );
    return isSpent(lastDeploy) || isSpent(lastRefresh);
  };

  /** One alert per outage, once releases could not be looked up for LOOKUP_ALERT_MS. */
  const noteLookupFailure = async (error) => {
    log(`Could not look for a release: ${error.message}`);
    const { since = now(), alerted = false } = readState('lookup-failure.json') ?? {};
    const alertNow = !alerted && now() - since >= LOOKUP_ALERT_MS;
    // Written before the alert: if the disk is full there is no alert, rather than one a minute.
    writeState('lookup-failure.json', { since, alerted: alerted || alertNow });
    if (!alertNow) return;
    await announce({
      workflow: 'Deploy VM',
      kind: 'deployment',
      succeeded: false,
      sha: null,
      subject: 'ProCharts: the VM cannot look for new releases',
      text: [
        `Since ${new Date(since).toISOString()}: ${error.message}`,
        'Nothing is released until this works again. It is tried every minute.',
        'If the registry says "unauthorized" or "denied", its token on the VM has expired',
        '(infra/release-agent/README.md, "Install or update").',
      ].join('\n'),
    });
  };

  /** Only a run that holds the agent's lock calls this, so no git command is using these. */
  const removeGitLocks = () => {
    const directory = path.join(config.checkout, '.git');
    const branches = path.join(directory, 'refs', 'remotes', 'origin');
    for (const lock of ['index.lock', 'HEAD.lock', 'packed-refs.lock', 'config.lock'])
      rmSync(path.join(directory, lock), { force: true });
    if (!existsSync(branches)) return;
    for (const name of readdirSync(branches))
      if (name.endsWith('.lock')) rmSync(path.join(branches, name), { force: true });
  };

  /**
   * Whether the database and the lake are still starting after a reboot. A release would fail on
   * its first migration then. After BOOT_WAIT_MS it goes ahead: it may be what repairs them.
   */
  const isStillBooting = async () => {
    if (uptimeMs() >= BOOT_WAIT_MS) return false;
    for (const filter of ['name=^supabase-db$', 'label=com.docker.compose.service=market-data']) {
      const args = ['ps', '--quiet', '--filter', filter, '--filter', 'health=healthy'];
      const result = await run('docker', args, { capture: true, limitMs: LOOKUP_LIMIT_MS });
      if (result.code !== 0 || !result.stdout.trim()) return true;
    }
    return false;
  };

  return {
    /** @returns {Promise<boolean>} false when something failed, so the service shows it. */
    async tick() {
      // A folder that is not the agent's makes the lookup below fail, with the reason.
      if (await hasCheckout().catch(() => false)) removeGitLocks();
      // Before the first release, which can end after the first night's tick.
      if (readState('refresh.json') === null)
        writeState('refresh.json', {
          tick: new Date(latestTickAtOrBefore(now())).toISOString(),
          attempts: 0,
          outcome: 'baseline',
        });
      await sendPendingEmails().catch((error) => log(`Could not send emails: ${error.message}`));
      let healthy = !(await settleInterrupted());
      let release = null;
      try {
        release = await planRelease();
        rmSync(statePath('lookup-failure.json'), { force: true });
      } catch (error) {
        // GitHub or the registry is unreachable, or the pin is wrong. The refresh still runs: the
        // checkout is a full clone.
        await noteLookupFailure(error);
        healthy = false;
      }
      if (release?.sha && (await isStillBooting())) {
        log(`Waiting for the database and the lake before releasing sha-${release.sha}.`);
        return healthy;
      }
      // One job per run: after a deploy, the next run looks again.
      if (release?.sha) return (await deploy(release.sha, release.pinned !== null)) && healthy;
      const plan = planRefresh();
      return plan.due ? (await refresh(plan)) && healthy : healthy;
    },

    /** @param {{busy?: boolean}} [options] busy: another run holds the lock, so look at nothing */
    async status({ busy = false } = {}) {
      const live = await readLiveCommit();
      log(live ? `Live: ${live}` : 'Live: unknown. The app does not answer, and not exactly one app container names its release.');
      if (busy) {
        const [job] = ['deploy.json', 'refresh.json'].filter(
          (name) => readState(name)?.outcome === 'running',
        );
        log(`Running now: ${{ 'deploy.json': 'a release', 'refresh.json': 'the refresh' }[job] ?? 'a check'}.`);
        return live !== null;
      }
      const release = await planRelease();
      log(`Release: ${release.sha ? 'would deploy. ' : 'nothing to do. '}${release.reason}`);
      const plan = planRefresh();
      log(
        plan.last === null
          ? 'Refresh: starts with the next night.'
          : `Refresh: ${plan.due ? 'due. ' : 'not due. '}${plan.reason}`,
      );
      return live !== null;
    },

    /** Everything a run needs, tried without a release, a refresh, an email or a report. */
    async check() {
      let passed = true;
      const expect = async (name, probe) => {
        const problem = await probe().catch((error) => error.message);
        log(`${problem ? 'FAIL' : 'ok  '} ${name}${problem ? `: ${problem}` : ''}`);
        if (problem) passed = false;
      };
      const exits = async (command, args, env) => {
        const options = { capture: true, limitMs: LOOKUP_LIMIT_MS, env: { ...process.env, ...env } };
        const result = await run(command, args, options);
        return result.code === 0 ? '' : result.stderr.trim().slice(0, 300) || `exit ${result.code}`;
      };
      const live = await readLiveCommit();
      await expect('the live release is known', async () =>
        live ? '' : 'the app does not answer, and not exactly one app container names its release',
      );
      await expect('GitHub answers, and the live release and the pin are on main', async () => {
        const { history, pinned } = await readRelease();
        if (live && !history.includes(live)) return 'main has never pointed at the live release';
        return pinned && !history.includes(pinned) ? 'main has never pointed at production-pin' : '';
      });
      // An image that must be readable, and one that must be reported as missing.
      await expect('the registry shows the live release’s private app image', async () =>
        live && (await readManifest('app', live)) ? '' : 'it is missing',
      );
      await expect('the registry says so when an image is missing', async () =>
        (await readManifest('app', '0'.repeat(40))) ? 'it claims an image that cannot exist' : '',
      );
      await expect('the live release has the record of a complete build', async () =>
        live && (await isBuilt(live)) ? '' : 'none, or an image changed after it was written',
      );
      await expect('Docker Compose works with the agent’s Docker settings', () =>
        exits('docker', ['compose', 'version'], { DOCKER_CONFIG: config.dockerConfig }),
      );
      for (const [tool, ...args] of [['timeout', '1', 'true'], ['caddy', 'version'], ['curl', '--version']])
        await expect(`${tool} runs`, () => exits(tool, args));
      const secrets = await readAppEnvironment();
      await expect('the health report has a token', async () =>
        readTelemetryToken(secrets) ? '' : `nothing usable in ${config.appEnvFile}`,
      );
      await expect('failure emails have an address and Resend settings', async () =>
        canEmail(secrets)
          ? ''
          : 'set RELEASE_AGENT_ALERT_EMAIL, ALERTS_RESEND_API_KEY and ALERTS_FROM_EMAIL',
      );
      log(passed ? 'Everything a run needs works.' : 'Not ready.');
      return passed;
    },

    async retry() {
      rmSync(statePath('deploy.json'), { force: true });
      log('The next run tries the release again.');
      return true;
    },

    async refresh() {
      mkdirSync(config.stateDirectory, { recursive: true });
      writeFileSync(statePath('refresh-requested'), '');
      log('The next run refreshes.');
      return true;
    },
  };
}

/** Runs this file again with the lock held, for commands that use the checkout. */
async function runLocked(command) {
  const { lockFile } = readConfig();
  mkdirSync(path.dirname(lockFile), { recursive: true });
  const { code } = await runCommand(
    'python3',
    ['-c', LOCK_SCRIPT, lockFile, process.execPath, fileURLToPath(import.meta.url), command],
  );
  return code;
}

async function main(command) {
  const agent = createAgent();
  if (!Object.hasOwn(agent, command)) {
    console.error('Usage: procharts-release status | check | retry | refresh');
    return 2;
  }
  if (['tick', 'status', 'check'].includes(command) && !process.env.RELEASE_AGENT_LOCK) {
    const code = await runLocked(command);
    if (code !== LOCK_BUSY) return code;
    if (command === 'status') return (await agent.status({ busy: true })) ? 0 : 1;
    console.error('Another run is active. Nothing was done.');
    return LOCK_BUSY;
  }
  return (await agent[command]()) ? 0 : 1;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1])
  main(process.argv[2] ?? '').then(
    (code) => process.exit(code),
    (error) => {
      console.error(error.message);
      process.exit(1);
    },
  );
