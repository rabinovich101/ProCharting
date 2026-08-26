import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { registerHooks } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'server-only') {
      return { shortCircuit: true, url: 'data:text/javascript,export {};' };
    }

    if (
      /^\.{1,2}\//.test(specifier) &&
      !/\.[a-z]+$/i.test(specifier) &&
      /\.tsx?$/.test(context.parentURL ?? '')
    ) {
      return nextResolve(`${specifier}.ts`, context);
    }
    return nextResolve(specifier, context);
  },
});

const {
  AdminCredentialsReadOnlyError,
  getActiveAdminCredentials,
  getAdminSessionConfigFromCredentials,
  isAdminCredentialsReadOnly,
  verifyAdminPassword,
  writeAdminPassword,
} = await import('../lib/admin-credentials.ts');
const { createAdminSessionValue, verifyAdminSessionValue } = await import(
  '../lib/admin-session.ts'
);

const ENV_KEYS = [
  'HOME',
  'PROCHARTS_ADMIN_CREDENTIALS_FILE',
  'PROCHARTS_ADMIN_CREDENTIALS_READ_ONLY',
  'PROCHARTS_ADMIN_PASSWORD',
  'PROCHARTS_ADMIN_SESSION_SECRET',
  'PROCHARTS_ADMIN_USERNAME',
] as const;

test('read-only admin credentials use env login/session state and never mutate credential files', async () => {
  const previousEnv = new Map(ENV_KEYS.map((key) => [key, process.env[key]]));
  const temporaryHome = await fs.mkdtemp(path.join(os.tmpdir(), 'procharts-admin-read-only-'));
  const credentialFile = path.join(temporaryHome, 'configured-credentials.json');
  const originalFile = 'do-not-touch\n';

  try {
    await fs.writeFile(credentialFile, originalFile, 'utf8');
    process.env.HOME = temporaryHome;
    process.env.PROCHARTS_ADMIN_CREDENTIALS_FILE = credentialFile;
    process.env.PROCHARTS_ADMIN_CREDENTIALS_READ_ONLY = '1';
    process.env.PROCHARTS_ADMIN_PASSWORD = 'test-admin-password';
    process.env.PROCHARTS_ADMIN_SESSION_SECRET = 'stable-shared-session-secret';
    process.env.PROCHARTS_ADMIN_USERNAME = 'test-admin';

    assert.equal(isAdminCredentialsReadOnly(), true);
    const credentials = await getActiveAdminCredentials();
    assert.ok(credentials);
    assert.equal(
      credentials.source,
      'env',
      'read-only mode must ignore even a configured credential file',
    );
    assert.equal(await verifyAdminPassword('test-admin-password', credentials), true);
    assert.equal(await verifyAdminPassword('wrong-password', credentials), false);

    const sessionConfig = getAdminSessionConfigFromCredentials(credentials);
    assert.equal(sessionConfig.sessionSecret, 'stable-shared-session-secret');
    const now = Date.UTC(2026, 7, 26);
    const sessionValue = await createAdminSessionValue(sessionConfig, now);
    assert.equal(await verifyAdminSessionValue(sessionValue, sessionConfig, now), true);

    await assert.rejects(
      writeAdminPassword('replacement-password-1!'),
      (error: unknown) => error instanceof AdminCredentialsReadOnlyError,
    );
    assert.equal(await fs.readFile(credentialFile, 'utf8'), originalFile);
    await assert.rejects(fs.stat(path.join(temporaryHome, '.procharts')), { code: 'ENOENT' });

    process.env.PROCHARTS_ADMIN_CREDENTIALS_READ_ONLY = 'true';
    assert.equal(
      isAdminCredentialsReadOnly(),
      false,
      'only the explicit value 1 enables the capability',
    );
  } finally {
    for (const key of ENV_KEYS) {
      const previousValue = previousEnv.get(key);
      if (previousValue === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = previousValue;
      }
    }
    await fs.rm(temporaryHome, { force: true, recursive: true });
  }
});
