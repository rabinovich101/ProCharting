import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

const deploymentScript = fileURLToPath(
  new URL('../../../scripts/deploy-observability.sh', import.meta.url),
);

function runDeployment(failure = '') {
  const directory = mkdtempSync(join(tmpdir(), 'procharts-observability-test-'));
  const events = join(directory, 'events');
  const capturedEnvironment = join(directory, 'runtime-env');
  writeFileSync(
    join(directory, 'docker'),
    `#!/usr/bin/env bash
set -eu
printf '%s\\n' "$*" >> "$TEST_DOCKER_EVENTS"
case "$1" in
  pull) [[ "$TEST_FAILURE" != pull ]] ;;
  inspect) if [[ "$2" == --format ]]; then echo healthy; else echo existing-container; fi ;;
  run)
    while (($#)); do
      if [[ "$1" == --env-file ]]; then cp "$2" "$TEST_RUNTIME_ENV"; break; fi
      shift
    done ;;
  exec) [[ "$TEST_FAILURE" != gate && ( "$TEST_FAILURE" != activate || "$2" != procharts-observability ) ]] ;;
  rename) [[ "$TEST_FAILURE" != rename || "$2" != procharts-observability-candidate ]] ;;
esac
`,
    { mode: 0o700 },
  );
  try {
    const result = spawnSync('bash', [deploymentScript], {
      encoding: 'utf8',
      env: {
        ...process.env,
        PATH: `${directory}:${process.env.PATH}`,
        TEST_DOCKER_EVENTS: events,
        TEST_RUNTIME_ENV: capturedEnvironment,
        TEST_FAILURE: failure,
        PROCHARTS_IMAGE_TAG: `sha-${'a'.repeat(40)}`,
        PROCHARTS_ADMIN_PASSWORD: 'test-password-only',
        PROCHARTS_OBSERVABILITY_DEPLOY: '',
        OBSERVABILITY_TOKEN: '',
      },
    });
    const commands = readFileSync(events, 'utf8');
    const environment = existsSync(capturedEnvironment)
      ? readFileSync(capturedEnvironment, 'utf8')
      : '';
    return { ...result, commands, environment };
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

test('deployment gates candidate source access and passes only a derived admin token', () => {
  const result = runDeployment();
  assert.equal(result.stderr, '');
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.commands, /exec procharts-observability-candidate node/);
  assert.match(result.commands, /network disconnect none procharts-observability-candidate/);
  assert.match(result.commands, /network connect --alias observability/);
  assert.match(result.commands, /rename procharts-observability procharts-observability-previous/);
  const token = createHash('sha256')
    .update('procharts-observability:test-password-only')
    .digest('hex');
  assert.match(result.environment, new RegExp(`OBSERVABILITY_TOKEN=${token}`));
  assert.doesNotMatch(result.environment, /PROCHARTS_ADMIN_PASSWORD|test-password-only/);
  assert.doesNotMatch(result.commands, /--privileged|--publish/);
});

for (const failure of ['pull', 'gate', 'rename', 'activate']) {
  test(`deployment preserves the previous collector after ${failure} failure`, () => {
    const result = runDeployment(failure);
    assert.notEqual(result.status, 0);
    if (failure !== 'activate')
      assert.doesNotMatch(result.commands, /^rm -f procharts-observability$/m);
    if (failure === 'rename' || failure === 'activate')
      assert.match(
        result.commands,
        /rename procharts-observability-previous procharts-observability/,
      );
  });
}

test('deployment persists archive and activates only after previous writer stops', () => {
  const result = runDeployment();
  assert.equal(result.status, 0, result.stderr);
  assert.match(
    result.commands,
    /type=volume,src=procharts-observability-archive,dst=\/var\/lib\/procharts-observability/,
  );
  assert.match(result.environment, /OBSERVABILITY_PASSIVE=true/);
  assert.match(result.environment, /NODE_OPTIONS=--max-old-space-size=160/);
  assert.match(result.commands, /--memory 512m/);
  assert.match(result.commands, /--read-only --cap-drop ALL/);
  const stopped = result.commands.indexOf('stop procharts-observability');
  const activated = result.commands.indexOf('exec procharts-observability node');
  assert.ok(stopped >= 0 && activated > stopped);
});
