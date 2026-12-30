#!/usr/bin/env node
// Runs on VM 102 every minute (procharts-release.timer) and does at most one thing per run:
//
//   1. releases the newest commit on `main` whose images are all in the registry, or
//   2. runs the nightly 1d refresh when it is due.
//
// The service is a systemd oneshot, so two runs never overlap: a deploy waits for a refresh and
// the reverse, and a waiting deploy picks the newest commit when its turn comes.
//
// GitHub cannot start anything here. The agent reads two branches of the public repository and the
// image registry: `main`, and `production-pin`, which holds a rollback. While `production-pin`
// exists, its commit is the release, whatever `main` holds. Only commits on `main` are released.
//
//   release-agent.mjs tick      what the timer runs
//   release-agent.mjs status    the live release and what the next run would do; changes nothing
//   release-agent.mjs retry     forget a failed deploy, so the next run tries it again
//   release-agent.mjs refresh   run the refresh at the next run, even if tonight's succeeded
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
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
const MAX_ATTEMPTS = 2;
// How long GitHub or the registry may be unreadable before the owner is told.
const LOOKUP_ALERT_MS = 15 * 60_000;
// Commits looked at on `main` before giving up on finding one with images.
const MAX_COMMITS = 20;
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
  return {
    repositoryUrl:
      environment.RELEASE_AGENT_REPOSITORY || 'https://github.com/rabinovich101/ProCharting.git',
    imageNamespace: environment.PROCHARTS_IMAGE_NAMESPACE || 'ghcr.io/rabinovich101',
    checkout: path.join(directory, 'checkout'),
    stateDirectory: path.join(directory, 'state'),
    dockerConfig: path.join(directory, 'docker'),
    releaseStateFile: environment.PROCHARTS_STATE_FILE || path.join(home, '.procharts', 'release'),
    appEnvFile: environment.PROCHARTS_ENV_FILE || '/etc/procharts/app.env',
    telemetryUrl: environment.PROCHARTS_TELEMETRY_URL || 'https://tradingvoo.com/api/telemetry',
    alertEmail: environment.RELEASE_AGENT_ALERT_EMAIL || '',
  };
}

/**
 * Which commit to release now.
 * @param {object} input
 * @param {string[]} input.mainCommits `main`'s first-parent commits, newest first
 * @param {string|null} input.pinned the commit of `production-pin`, or null without that branch
 * @param {boolean} input.pinnedOnMain whether the pinned commit is on `main`
 * @param {string|null} input.live the released commit
 * @param {{sha: string, attempts: number, outcome: string}|null} input.lastDeploy
 * @param {(sha: string) => Promise<boolean>} input.hasImages
 * @returns {Promise<{sha: string|null, reason: string}>}
 */
export async function chooseRelease({
  mainCommits,
  pinned,
  pinnedOnMain,
  live,
  lastDeploy,
  hasImages,
}) {
  let sha = null;
  if (pinned) {
    if (!pinnedOnMain)
      throw new Error(`production-pin is ${pinned}, which is not on main. Move or delete the branch.`);
    if (pinned === live) return { sha: null, reason: `${pinned} is live and pinned.` };
    // Not checked for images: a release from before a service existed has none for it, and
    // deploy-vm.sh pulls what it needs before it changes anything.
    sha = pinned;
  } else {
    for (const commit of mainCommits) {
      if (commit === live)
        return {
          sha: null,
          reason:
            commit === mainCommits[0]
              ? `${live} is live and is the newest commit on main.`
              : `${live} is live; no newer commit on main has all its images yet.`,
        };
      if (await hasImages(commit)) {
        sha = commit;
        break;
      }
    }
    if (!sha) return { sha: null, reason: 'No recent commit on main has all its images.' };
  }
  if (lastDeploy?.sha === sha && (lastDeploy.outcome === 'failure' || isSpent(lastDeploy)))
    return {
      sha: null,
      reason: `${sha} failed to deploy; waiting for a newer commit or \`retry\`.`,
    };
  return {
    sha,
    reason: `${sha} is ${pinned ? 'pinned' : 'the newest commit on main with all its images'}.`,
  };
}

/**
 * Whether the nightly refresh runs now, and up to when. It is due from each weekday 21:30 UTC tick
 * until it succeeds, for at most two attempts. While the New York session is open it stops 1 ms
 * before today's open, so no forming daily bar is stored.
 * @param {{now: number, requested: boolean, last: {tick: string, attempts: number, outcome: string}|null}} input
 * @returns {{due: boolean, tick: string, attempts: number, to: string, reason: string}}
 */
export function decideRefresh({ now, requested, last }) {
  const tick = new Date(latestTickAtOrBefore(now)).toISOString();
  const attempts = last?.tick === tick ? last.attempts : 0;
  const base = { tick, attempts, to: '' };
  const to = isNewYorkSessionOpen(now) ? settledBound(now) : '';
  if (requested) return { ...base, attempts: 0, due: true, to, reason: 'A refresh was requested.' };
  if (last?.tick === tick && last.outcome === 'success')
    return { ...base, due: false, reason: `Refreshed for ${tick}.` };
  if (attempts >= MAX_ATTEMPTS)
    return { ...base, due: false, reason: `Failed ${attempts} times for ${tick}.` };
  return {
    ...base,
    due: true,
    to,
    reason: `The refresh for ${tick} is due${attempts ? ' again after a failed attempt' : ''}.`,
  };
}

/** Runs a command. `capture` returns its output; otherwise the output goes to the journal. */
export function runCommand(command, args, { capture = false, env = process.env, cwd } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd,
      env,
      stdio: ['ignore', capture ? 'pipe' : 'inherit', capture ? 'pipe' : 'inherit'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout?.on('data', (chunk) => (stdout += chunk));
    child.stderr?.on('data', (chunk) => (stderr += chunk));
    child.on('error', reject);
    child.on('close', (code) => resolve({ code: code ?? 1, stdout, stderr }));
  });
}

export function createAgent({
  config = readConfig(),
  run = runCommand,
  fetchImpl = fetch,
  now = Date.now,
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
    const result = await run('git', ['-C', config.checkout, ...args], {
      capture: true,
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
    });
    if (result.code !== 0)
      throw new Error(`git ${args[0]} failed: ${result.stderr.trim().slice(0, 300)}`);
    return result.stdout.trim();
  };

  const fetchBranches = async () => {
    if (!existsSync(path.join(config.checkout, '.git'))) {
      mkdirSync(path.dirname(config.checkout), { recursive: true });
      const clone = await run(
        'git',
        ['clone', '--quiet', '--no-checkout', config.repositoryUrl, config.checkout],
        { capture: true, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } },
      );
      if (clone.code !== 0)
        throw new Error(`git clone failed: ${clone.stderr.trim().slice(0, 300)}`);
    }
    // --prune forgets production-pin once it is deleted on GitHub.
    await git(
      'fetch',
      '--quiet',
      '--prune',
      '--no-tags',
      'origin',
      '+refs/heads/*:refs/remotes/origin/*',
    );
  };

  const readCommit = async (ref) => {
    const sha = await git('rev-parse', '--verify', '--quiet', `${ref}^{commit}`).catch(() => '');
    return SHA_PATTERN.test(sha) ? sha : null;
  };

  const readLiveCommit = () => {
    try {
      return (
        readFileSync(config.releaseStateFile, 'utf8').match(/^ACTIVE_TAG=sha-([0-9a-f]{40})$/m)?.[1] ??
        null
      );
    } catch {
      return null;
    }
  };

  /** False when an image is not there yet. Throws when the registry cannot say. */
  const hasImages = async (sha) => {
    for (const image of IMAGES) {
      const reference = `${config.imageNamespace}/procharting-${image}:sha-${sha}`;
      const result = await run('docker', ['manifest', 'inspect', reference], {
        capture: true,
        env: { ...process.env, DOCKER_CONFIG: config.dockerConfig },
      });
      if (result.code === 0) continue;
      if (/manifest unknown|no such manifest|not found/i.test(result.stderr)) return false;
      throw new Error(
        `The registry did not answer for ${reference}: ${result.stderr.trim().slice(0, 300)}`,
      );
    }
    return true;
  };

  const planRelease = async () => {
    await fetchBranches();
    const pinned = await readCommit('refs/remotes/origin/production-pin');
    const pinnedOnMain =
      pinned !== null &&
      (await git('merge-base', '--is-ancestor', pinned, 'refs/remotes/origin/main').then(
        () => true,
        () => false,
      ));
    const commits = await git(
      'rev-list',
      '--first-parent',
      `--max-count=${MAX_COMMITS}`,
      'refs/remotes/origin/main',
    );
    return {
      pinned,
      ...(await chooseRelease({
        mainCommits: commits.split('\n').filter(Boolean),
        pinned,
        pinnedOnMain,
        live: readLiveCommit(),
        lastDeploy: readState('deploy.json'),
        hasImages,
      })),
    };
  };

  /** The few settings the agent needs from app.env, which is a shell file. */
  const readAppEnvironment = async () => {
    const result = await run(
      'bash',
      ['-c', 'set -a; source "$1" >/dev/null 2>&1; env -0', 'bash', config.appEnvFile],
      { capture: true },
    );
    const values = Object.fromEntries(
      result.stdout.split('\0').map((entry) => {
        const separator = entry.indexOf('=');
        return [entry.slice(0, separator), entry.slice(separator + 1)];
      }),
    );
    return Object.fromEntries(APP_ENV_KEYS.map((key) => [key, values[key]?.trim() ?? '']));
  };

  const sendFailureEmail = async (secrets, subject, text) => {
    if (!config.alertEmail || !secrets.ALERTS_RESEND_API_KEY || !secrets.ALERTS_FROM_EMAIL) {
      log('No failure email: RELEASE_AGENT_ALERT_EMAIL or the Resend settings are not set.');
      return;
    }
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

  /** Tells /admin/health, and the owner by email when it failed. */
  const deliver = async ({ workflow, kind, succeeded, sha, subject, text }) => {
    const secrets = await readAppEnvironment();
    const telemetryToken =
      secrets.OBSERVABILITY_INGEST_TOKEN ||
      (secrets.PROCHARTS_ADMIN_PASSWORD
        ? createHash('sha256')
            .update(`procharts-telemetry:${secrets.PROCHARTS_ADMIN_PASSWORD}`)
            .digest('hex')
        : '');
    await reportWorkflowOutcome(
      {
        PROCHARTS_TELEMETRY_URL: config.telemetryUrl,
        PROCHARTS_TELEMETRY_TOKEN: telemetryToken,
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
    if (succeeded) return;
    await sendFailureEmail(secrets, subject, text).catch((error) =>
      log(`Failure email failed: ${error.message}`),
    );
  };

  /** A report that cannot be sent never changes the outcome of the work. */
  const announce = (result) =>
    deliver(result).catch((error) => log(`Could not report the result: ${error.message}`));

  /** Checks out `ref` and runs one of its scripts. Every way to fail returns a reason. */
  const runScript = async ({ ref, limit, killAfter, script, env }) => {
    try {
      // Nothing else checks out here, so a lock is left over from a run a reboot interrupted.
      rmSync(path.join(config.checkout, '.git', 'index.lock'), { force: true });
      await git('checkout', '--quiet', '--force', '--detach', ref);
      const { code } = await run('timeout', [`--kill-after=${killAfter}`, limit, 'bash', script], {
        cwd: config.checkout,
        env: { ...process.env, ...env },
      });
      return code === 0 ? null : `ended with exit ${code}`;
    } catch (error) {
      return `could not start: ${error.message}`;
    }
  };

  const finishDeploy = async (sha, attempts, failure) => {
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
        `The release of sha-${sha} ${failure}. Live now: ${readLiveCommit() ?? 'unknown'}.`,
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
      failure ?? (readLiveCommit() === sha ? null : 'ended without making it live'),
    );
  };

  const planRefresh = () => {
    const last = readState('refresh.json');
    const requested = existsSync(statePath('refresh-requested'));
    return { last, ...decideRefresh({ now: now(), requested, last }) };
  };

  const finishRefresh = async (tick, attempts, failure) => {
    writeState('refresh.json', { tick, attempts, outcome: failure ? 'failure' : 'success' });
    log(failure ? `The refresh ${failure}.` : 'The refresh succeeded.');
    await announce({
      workflow: 'Maintain Daily Market Data',
      kind: 'ci',
      succeeded: !failure,
      sha: await readCommit('HEAD').catch(() => null),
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

  const refresh = async ({ tick, attempts, to }) => {
    const attempt = attempts + 1;
    writeState('refresh.json', { tick, attempts: attempt, outcome: 'running' });
    rmSync(statePath('refresh-requested'), { force: true });
    log(`Nightly refresh, attempt ${attempt}${to ? `, settled sessions up to ${to}` : ''}.`);
    const failure = await runScript({
      ref: 'refs/remotes/origin/main',
      limit: '6h',
      killAfter: '2m',
      script: 'services/market-data/scripts/refresh-daily-tail.sh',
      env: { TO: to },
    });
    return finishRefresh(tick, attempt, failure);
  };

  /**
   * Nothing tries interrupted work again after its last attempt, so it ends here as a failure the
   * owner hears about.
   * @returns {Promise<boolean>} whether there was any
   */
  const settleInterrupted = async () => {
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
        lastRefresh.tick,
        lastRefresh.attempts,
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

  return {
    /** @returns {Promise<boolean>} false when something failed, so the service shows it. */
    async tick() {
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
      // One job per run: after a deploy, the next run looks again.
      if (release?.sha) return (await deploy(release.sha, release.pinned !== null)) && healthy;
      const plan = planRefresh();
      if (plan.last === null && plan.due && !existsSync(statePath('refresh-requested'))) {
        // First run after the installation: start with the next night, not with a refresh now.
        writeState('refresh.json', { tick: plan.tick, attempts: 0, outcome: 'success' });
        return healthy;
      }
      return plan.due ? (await refresh(plan)) && healthy : healthy;
    },

    async status() {
      log(`Live: ${readLiveCommit() ?? 'unknown'}`);
      const release = await planRelease();
      log(`Release: ${release.sha ? 'would deploy. ' : 'nothing to do. '}${release.reason}`);
      const plan = planRefresh();
      log(
        plan.last === null
          ? 'Refresh: starts with the next night.'
          : `Refresh: ${plan.due ? 'due. ' : 'not due. '}${plan.reason}`,
      );
      return true;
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

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const command = process.argv[2] ?? '';
  const agent = createAgent();
  if (!Object.hasOwn(agent, command)) {
    console.error('Usage: procharts-release status | retry | refresh');
    process.exit(2);
  }
  agent[command]().then(
    (succeeded) => process.exit(succeeded ? 0 : 1),
    (error) => {
      console.error(error.message);
      process.exit(1);
    },
  );
}
