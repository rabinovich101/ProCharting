import assert from 'node:assert/strict';
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn, spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';

const runnerPath = fileURLToPath(new URL('../scripts/backfill-us-market.sh', import.meta.url));

const waitForFile = async (path: string, timeoutMs: number) => {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (
      await readFile(path).then(
        () => true,
        () => false,
      )
    )
      return;
    await delay(25);
  }
  throw new Error(`Timed out waiting for ${path}`);
};

const runHarness = async (
  statuses: string,
  buildStatus = 0,
  flockStatus = 0,
  refresh = '0',
  appEnv: string | null = null,
  minFreeGb = '0',
  buildImage = '1',
  tailOnly = '0',
  runningContainer = 'market-data-container',
  containerImage = 'ghcr.io/rabinovich101/procharting-market-data:sha-deployed',
  marketDataImage: string | null = null,
  to: string | null = null,
) => {
  const root = await mkdtemp(join(tmpdir(), 'procharting-backfill-runner-'));
  const cleanup = () => rm(root, { recursive: true, force: true });
  try {
    const runtimeDir = join(root, 'runtime');
    const workDir = join(root, 'work');
    const symbolsFile = join(workDir, 'symbols.txt');
    const binDir = join(root, 'bin');
    const dockerLog = join(root, 'docker.log');
    const credentialLog = join(root, 'credentials.log');
    const appEnvFile = join(root, 'app.env');
    const runtimeLock = join(runtimeDir, '.procharting-market-data-backfill.lock');
    await Promise.all([mkdir(runtimeDir), mkdir(workDir), mkdir(binDir)]);
    await Promise.all([
      writeFile(join(runtimeDir, '.env'), 'POSTGRES_PASSWORD=test\n'),
      writeFile(symbolsFile, 'AAPL\n'),
    ]);
    if (appEnv !== null) await writeFile(appEnvFile, appEnv);

    const dockerPath = join(binDir, 'docker');
    const flockPath = join(binDir, 'flock');
    await writeFile(
      dockerPath,
      `#!/usr/bin/env bash
interval=""
tail_only=""
to="(none)"
subcommand=""
for arg in "$@"; do
  case "$arg" in
    --intervals=*) interval="\${arg#*=}" ;;
    --tail-only=*) tail_only="\${arg#*=}" ;;
    --to=*) to="\${arg#*=}" ;;
    ps|inspect|run|build) [[ -z "$subcommand" ]] && subcommand="$arg" ;;
  esac
done
# Image resolution runs before any interval work; answer it without logging a build.
if [[ "$subcommand" == "ps" ]]; then
  printf '%s' "\${FAKE_DOCKER_RUNNING_CONTAINER:-}"
  exit 0
fi
if [[ "$subcommand" == "inspect" ]]; then
  printf '%s\\n' "\${FAKE_DOCKER_CONTAINER_IMAGE:-}"
  exit 0
fi
if [[ -z "$interval" ]]; then
  printf '%s\\n%s\\n' "\${ALPACA_API_KEY:-}" "\${ALPACA_SECRET_KEY:-}" > "$FAKE_DOCKER_CREDENTIAL_LOG"
  printf 'build\\n' >> "$FAKE_DOCKER_LOG"
  exit "\${FAKE_DOCKER_BUILD_STATUS:-0}"
fi
printf 'interval:%s\\n' "$interval" >> "$FAKE_DOCKER_LOG"
printf 'tail-only:%s\\n' "$tail_only" >> "$FAKE_DOCKER_LOG"
printf 'to:%s\\n' "$to" >> "$FAKE_DOCKER_LOG"
printf 'image:%s\\n' "\${MARKET_DATA_IMAGE:-}" >> "$FAKE_DOCKER_LOG"
status=0
IFS=',' read -r -a entries <<< "\${FAKE_DOCKER_STATUSES:-}"
for entry in "\${entries[@]}"; do
  if [[ "\${entry%%=*}" == "$interval" ]]; then
    status="\${entry#*=}"
  fi
done
exit "$status"
`,
    );
    await writeFile(
      flockPath,
      `#!/usr/bin/env bash
exit "\${FAKE_FLOCK_STATUS:-0}"
`,
    );
    await Promise.all([chmod(dockerPath, 0o755), chmod(flockPath, 0o755)]);

    const result = spawnSync('bash', [runnerPath], {
      encoding: 'utf8',
      timeout: 10_000,
      env: {
        ...process.env,
        PATH: `${binDir}:${process.env.PATH ?? ''}`,
        PROCHARTING_SUPABASE_RUNTIME_DIR: runtimeDir,
        PROCHARTING_MARKET_DATA_WORK_DIR: workDir,
        SYMBOLS: symbolsFile,
        INTERVALS: '1d 1w',
        REFRESH: refresh,
        BUILD_IMAGE: buildImage,
        TAIL_ONLY: tailOnly,
        USE_ALPACA: appEnv === null ? '0' : '1',
        MIN_FREE_GB: minFreeGb,
        SLEEP_MS: '0',
        MAX_WINDOWS: '1',
        FAKE_DOCKER_STATUSES: statuses,
        FAKE_DOCKER_BUILD_STATUS: String(buildStatus),
        FAKE_DOCKER_CREDENTIAL_LOG: credentialLog,
        FAKE_DOCKER_LOG: dockerLog,
        FAKE_FLOCK_STATUS: String(flockStatus),
        FAKE_DOCKER_RUNNING_CONTAINER: runningContainer,
        FAKE_DOCKER_CONTAINER_IMAGE: containerImage,
        PROCHARTS_ENV_FILE: appEnvFile,
        ...(marketDataImage === null ? {} : { MARKET_DATA_IMAGE: marketDataImage }),
        ...(to === null ? {} : { TO: to }),
      },
    });
    const dockerCalls = (await readFile(dockerLog, 'utf8').catch(() => ''))
      .trim()
      .split('\n')
      .filter(Boolean);
    return {
      buildCount: dockerCalls.filter((call) => call === 'build').length,
      cleanup,
      credentials: (await readFile(credentialLog, 'utf8').catch(() => '')).split('\n').slice(0, 2),
      images: dockerCalls
        .filter((call) => call.startsWith('image:'))
        .map((call) => call.slice('image:'.length)),
      intervals: dockerCalls
        .filter((call) => call.startsWith('interval:'))
        .map((call) => call.slice('interval:'.length)),
      tailOnly: dockerCalls
        .filter((call) => call.startsWith('tail-only:'))
        .map((call) => call.slice('tail-only:'.length)),
      to: dockerCalls
        .filter((call) => call.startsWith('to:'))
        .map((call) => call.slice('to:'.length)),
      result,
      runtimeLockExists: await readFile(runtimeLock, 'utf8').then(
        () => true,
        () => false,
      ),
    };
  } catch (error) {
    await cleanup();
    throw error;
  }
};

test('full-US runner continues only on reserved partial status 10', async () => {
  const harness = await runHarness('1d=10,1w=0');
  try {
    assert.equal(harness.result.status, 10);
    assert.equal(harness.buildCount, 1);
    assert.deepEqual(harness.intervals, ['1d', '1w']);
    assert.equal(harness.runtimeLockExists, true);
    assert.match(harness.result.stdout, /completed with failed series; continuing/);
  } finally {
    await harness.cleanup();
  }
});

test('full-US runner propagates fatal statuses without starting another interval', async () => {
  for (const status of [1, 2, 125]) {
    const harness = await runHarness(`1d=${status},1w=0`);
    try {
      assert.equal(harness.result.status, status);
      assert.equal(harness.buildCount, 1);
      assert.deepEqual(harness.intervals, ['1d']);
      assert.match(harness.result.stderr, new RegExp(`fatal/container status ${status}`));
    } finally {
      await harness.cleanup();
    }
  }
});

test('full-US runner exits zero when every interval succeeds', async () => {
  const harness = await runHarness('1d=0,1w=0');
  try {
    assert.equal(harness.result.status, 0);
    assert.equal(harness.buildCount, 1);
    assert.deepEqual(harness.intervals, ['1d', '1w']);
    assert.match(harness.result.stdout, /all intervals complete/);
  } finally {
    await harness.cleanup();
  }
});

test('full-US runner keeps fatal build failures distinct from partial status 10', async () => {
  for (const [buildStatus, expectedStatus] of [
    [1, 1],
    [10, 2],
    [125, 125],
  ] as const) {
    const harness = await runHarness('1d=0,1w=0', buildStatus);
    try {
      assert.equal(harness.result.status, expectedStatus);
      assert.equal(harness.buildCount, 1);
      assert.deepEqual(harness.intervals, []);
      assert.match(harness.result.stderr, new RegExp(`fatal status ${buildStatus}`));
    } finally {
      await harness.cleanup();
    }
  }
});

test('scheduled tails can reuse the deployed image without walking older history', async () => {
  const harness = await runHarness('1d=0,1w=0', 125, 0, '0', null, '0', '0', '1');
  try {
    assert.equal(harness.result.status, 0);
    assert.equal(harness.buildCount, 0);
    assert.deepEqual(harness.intervals, ['1d', '1w']);
    assert.deepEqual(harness.tailOnly, ['1', '1']);
    assert.match(harness.result.stdout, /reusing the deployed market-data image/);
  } finally {
    await harness.cleanup();
  }
});

// Compose defaults `image:` to procharting-market-data:local, so leaving MARKET_DATA_IMAGE
// unset silently ran a build older than the lake serving production -- the sweep rejected
// venues the running service accepts. Resolve the running container's reference instead.
test('reused deployed image comes from the running lake container, not the compose default', async () => {
  const harness = await runHarness('1d=0,1w=0', 125, 0, '0', null, '0', '0', '1');
  try {
    assert.equal(harness.result.status, 0);
    assert.deepEqual(harness.images, [
      'ghcr.io/rabinovich101/procharting-market-data:sha-deployed',
      'ghcr.io/rabinovich101/procharting-market-data:sha-deployed',
    ]);
    assert.match(
      harness.result.stdout,
      /reusing the deployed market-data image: ghcr\.io\/rabinovich101\/procharting-market-data:sha-deployed/,
    );
  } finally {
    await harness.cleanup();
  }
});

test('an explicit MARKET_DATA_IMAGE is honoured over the running container', async () => {
  const harness = await runHarness(
    '1d=0,1w=0',
    125,
    0,
    '0',
    null,
    '0',
    '0',
    '1',
    'market-data-container',
    'ghcr.io/rabinovich101/procharting-market-data:sha-deployed',
    'procharting-market-data:pinned',
  );
  try {
    assert.equal(harness.result.status, 0);
    assert.deepEqual(harness.images, [
      'procharting-market-data:pinned',
      'procharting-market-data:pinned',
    ]);
    assert.match(harness.result.stdout, /using the caller's MARKET_DATA_IMAGE/);
  } finally {
    await harness.cleanup();
  }
});

test('reusing a deployed image fails when no market-data container is running', async () => {
  const harness = await runHarness('1d=0,1w=0', 125, 0, '0', null, '0', '0', '1', '', '');
  try {
    assert.equal(harness.result.status, 2);
    assert.deepEqual(harness.intervals, []);
    assert.equal(harness.buildCount, 0);
    assert.match(harness.result.stderr, /no running market-data container was found/);
    assert.match(harness.result.stderr, /Refusing the compose default/);
  } finally {
    await harness.cleanup();
  }
});

test('full-US runner rejects an invalid BUILD_IMAGE value before Docker work', async () => {
  const harness = await runHarness('1d=0,1w=0', 0, 0, '0', null, '0', 'sometimes');
  try {
    assert.equal(harness.result.status, 1);
    assert.equal(harness.buildCount, 0);
    assert.deepEqual(harness.intervals, []);
    assert.match(harness.result.stderr, /BUILD_IMAGE must be 0 or 1/);
  } finally {
    await harness.cleanup();
  }
});

test('TO bounds every interval run with --to, and is absent unless set', async () => {
  const unbounded = await runHarness('1d=0,1w=0');
  try {
    assert.equal(unbounded.result.status, 0);
    assert.deepEqual(unbounded.to, ['(none)', '(none)']);
  } finally {
    await unbounded.cleanup();
  }
  const bound = '2026-12-09T14:29:59.999Z';
  const bounded = await runHarness(
    '1d=0,1w=0',
    0,
    0,
    '0',
    null,
    '0',
    '0',
    '1',
    'market-data-container',
    'ghcr.io/rabinovich101/procharting-market-data:sha-deployed',
    null,
    bound,
  );
  try {
    assert.equal(bounded.result.status, 0);
    assert.deepEqual(bounded.to, [bound, bound]);
    assert.match(bounded.result.stdout, /fetch window ends at 2026-12-09T14:29:59\.999Z/);
  } finally {
    await bounded.cleanup();
  }
});

test('full-US runner rejects a TO that is not an ISO UTC time before Docker work', async () => {
  for (const to of ['2026-12-09', 'now', '2026-12-09T09:30:00-05:00', '--from=0']) {
    const harness = await runHarness(
      '1d=0,1w=0',
      0,
      0,
      '0',
      null,
      '0',
      '0',
      '1',
      'market-data-container',
      'ghcr.io/rabinovich101/procharting-market-data:sha-deployed',
      null,
      to,
    );
    try {
      assert.equal(harness.result.status, 1, to);
      assert.deepEqual(harness.intervals, []);
      assert.match(harness.result.stderr, /TO must be an ISO UTC time/);
    } finally {
      await harness.cleanup();
    }
  }
});

test('full-US runner rejects an invalid TAIL_ONLY value before Docker work', async () => {
  const harness = await runHarness('1d=0,1w=0', 0, 0, '0', null, '0', '0', 'sometimes');
  try {
    assert.equal(harness.result.status, 1);
    assert.equal(harness.buildCount, 0);
    assert.deepEqual(harness.intervals, []);
    assert.match(harness.result.stderr, /TAIL_ONLY must be 0 or 1/);
  } finally {
    await harness.cleanup();
  }
});

test('full-US runner fails closed when the runtime lock is already held', async () => {
  const harness = await runHarness('1d=0,1w=0', 0, 1);
  try {
    assert.equal(harness.result.status, 1);
    assert.equal(harness.buildCount, 0);
    assert.deepEqual(harness.intervals, []);
    assert.match(harness.result.stderr, /another full-US backfill is already running/);
  } finally {
    await harness.cleanup();
  }
});

test('full-US runner rejects an invalid REFRESH value before Docker work', async () => {
  const harness = await runHarness('1d=0,1w=0', 0, 0, 'true');
  try {
    assert.equal(harness.result.status, 1);
    assert.equal(harness.buildCount, 0);
    assert.deepEqual(harness.intervals, []);
    assert.match(harness.result.stderr, /REFRESH must be 0 or 1/);
  } finally {
    await harness.cleanup();
  }
});

test('full-US runner rejects an overflowing disk threshold before Docker work', async () => {
  const harness = await runHarness('1d=0,1w=0', 0, 0, '0', null, '99999999999999');
  try {
    assert.equal(harness.result.status, 1);
    assert.equal(harness.buildCount, 0);
    assert.deepEqual(harness.intervals, []);
    assert.match(harness.result.stderr, /MIN_FREE_GB must be between 0 and 1000000/);
  } finally {
    await harness.cleanup();
  }
});

test('Alpaca env loading exports only credentials without mutating runner state', async () => {
  const harness = await runHarness(
    '1d=0,1w=0',
    0,
    0,
    '0',
    [
      'set +e',
      'ALPACA_API_KEY=test-key',
      'ALPACA_SECRET_KEY=test-secret',
      'RUNTIME_DIR=/not-the-selected-runtime',
      'REFRESH=true',
      'INTERVALS=1m',
      'MIN_FREE_GB=999999',
      'FAKE_DOCKER_BUILD_STATUS=125',
      '',
    ].join('\n'),
  );
  try {
    assert.equal(harness.result.status, 0);
    assert.equal(harness.buildCount, 1);
    assert.deepEqual(harness.intervals, ['1d', '1w']);
    assert.deepEqual(harness.credentials, ['test-key', 'test-secret']);
    assert.equal(harness.runtimeLockExists, true);
  } finally {
    await harness.cleanup();
  }
});

test('real flock serializes runners with one runtime and different work dirs', async (t) => {
  const flockCheck = spawnSync('bash', ['-c', 'command -v flock >/dev/null 2>&1'], {
    timeout: 5_000,
  });
  if (flockCheck.status !== 0) {
    t.skip('real flock is unavailable on this host');
    return;
  }

  const root = await mkdtemp(join(tmpdir(), 'procharting-backfill-contention-'));
  const runtimeDir = join(root, 'runtime');
  const firstWorkDir = join(root, 'work-a');
  const secondWorkDir = join(root, 'work-b');
  const binDir = join(root, 'bin');
  const firstSymbols = join(firstWorkDir, 'symbols.txt');
  const secondSymbols = join(secondWorkDir, 'symbols.txt');
  const buildStarted = join(root, 'build-started');
  const buildRelease = join(root, 'build-release');
  let firstProcess: ReturnType<typeof spawn> | undefined;
  let firstExit: Promise<number | null> | undefined;

  try {
    await Promise.all([
      mkdir(runtimeDir),
      mkdir(firstWorkDir),
      mkdir(secondWorkDir),
      mkdir(binDir),
    ]);
    await Promise.all([
      writeFile(join(runtimeDir, '.env'), 'POSTGRES_PASSWORD=test\n'),
      writeFile(firstSymbols, 'AAPL\n'),
      writeFile(secondSymbols, 'MSFT\n'),
    ]);
    const dockerPath = join(binDir, 'docker');
    await writeFile(
      dockerPath,
      `#!/usr/bin/env bash
interval=""
for arg in "$@"; do
  case "$arg" in
    --intervals=*) interval="\${arg#*=}" ;;
  esac
done
if [[ -z "$interval" ]]; then
  : > "$FAKE_BUILD_STARTED"
  while [[ ! -e "$FAKE_BUILD_RELEASE" ]]; do sleep 0.05; done
fi
exit 0
`,
    );
    await chmod(dockerPath, 0o755);

    const commonEnv = {
      ...process.env,
      PATH: `${binDir}:${process.env.PATH ?? ''}`,
      PROCHARTING_SUPABASE_RUNTIME_DIR: runtimeDir,
      INTERVALS: '1d',
      REFRESH: '0',
      USE_ALPACA: '0',
      MIN_FREE_GB: '0',
      SLEEP_MS: '0',
      MAX_WINDOWS: '1',
      FAKE_BUILD_STARTED: buildStarted,
      FAKE_BUILD_RELEASE: buildRelease,
    };
    firstProcess = spawn('bash', [runnerPath], {
      env: {
        ...commonEnv,
        PROCHARTING_MARKET_DATA_WORK_DIR: firstWorkDir,
        SYMBOLS: firstSymbols,
      },
      stdio: ['ignore', 'ignore', 'pipe'],
    });
    firstExit = new Promise((resolve, reject) => {
      firstProcess!.once('error', reject);
      firstProcess!.once('close', (code) => resolve(code));
    });
    await waitForFile(buildStarted, 5_000);

    const secondResult = spawnSync('bash', [runnerPath], {
      encoding: 'utf8',
      timeout: 5_000,
      env: {
        ...commonEnv,
        PROCHARTING_MARKET_DATA_WORK_DIR: secondWorkDir,
        SYMBOLS: secondSymbols,
      },
    });
    assert.equal(secondResult.status, 1);
    assert.match(secondResult.stderr, /another full-US backfill is already running/);

    await writeFile(buildRelease, '');
    const firstStatus = await Promise.race([
      firstExit,
      delay(5_000).then(() => {
        throw new Error('first runner did not exit after releasing its fake build');
      }),
    ]);
    assert.equal(firstStatus, 0);
  } finally {
    await writeFile(buildRelease, '').catch(() => undefined);
    if (firstProcess?.exitCode === null && firstProcess.signalCode === null) {
      firstProcess.kill('SIGKILL');
    }
    if (firstExit) {
      await Promise.race([firstExit.catch(() => null), delay(1_000)]);
    }
    await rm(root, { recursive: true, force: true });
  }
});
