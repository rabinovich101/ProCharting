import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { redactText } from '../src/redaction.mjs';

const execute = promisify(execFile);

test(
  'the full promised archive survives replacement, restart and searches within deployment headroom',
  { timeout: 60_000 },
  async (context) => {
    const { stdout } = await execute(
      process.execPath,
      [
        '--max-old-space-size=160',
        fileURLToPath(new URL('./fixtures/archive-capacity.mjs', import.meta.url)),
      ],
      { timeout: 55_000, maxBuffer: 65536 },
    );
    const result = JSON.parse(stdout);
    assert.ok(result.archiveBytes > result.serviceCount * 0.95 * 1024 * 1024);
    assert.ok(result.archiveBytes < result.serviceCount * 1.01 * 1024 * 1024);
    assert.equal(result.restoredEntries, result.retainedEntries);
    assert.equal(result.trimmed, true);
    assert.ok(
      result.peakRssMiB < 448,
      `Archive stress consumed ${result.peakRssMiB} MiB before HTTP/diagnostic overhead`,
    );
    context.diagnostic(JSON.stringify(result));
  },
);

test(
  'long plain log tokens do not cause quadratic credential URL scanning',
  { timeout: 2000 },
  () => {
    const started = performance.now();
    for (let index = 0; index < 100; index += 1)
      assert.equal(redactText('x'.repeat(16384)), 'x'.repeat(4000));
    assert.ok(performance.now() - started < 1000);
    assert.equal(
      redactText('postgres://fixture-user:fixture-password@db/db'),
      'postgres://[REDACTED]@db/db',
    );
  },
);
