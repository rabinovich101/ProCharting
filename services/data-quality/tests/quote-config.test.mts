import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';

const readConfig = (overrides: Record<string, string> = {}) => {
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (
      key.startsWith('DATA_QUALITY_QUOTE_') ||
      key.startsWith('DATA_QUALITY_BASIS_') ||
      key.endsWith('_SWEEP_SLO_MS')
    )
      delete env[key];
  }
  return spawnSync(
    process.execPath,
    [
      '--experimental-strip-types',
      '--input-type=module',
      '-e',
      `import { config } from ${JSON.stringify(new URL('../src/config.ts', import.meta.url).href)}; console.log(JSON.stringify(config));`,
    ],
    { env: { ...env, ...overrides }, encoding: 'utf8' },
  );
};

test('quote auditing defaults to a five-minute production snapshot check including ALAB', () => {
  const result = readConfig();
  assert.equal(result.status, 0, result.stderr);
  const config = JSON.parse(result.stdout);
  assert.equal(config.quoteAuditEnabled, true);
  assert.equal(config.quoteAuditMs, 300_000);
  assert.equal(config.quoteSnapshotUrl, 'https://tradingvoo.com/api/stocks/snapshots');
  assert.ok(config.quoteSymbols.includes('ALAB'));
  assert.equal(config.quoteSymbols.length, 19);
});

test('quote audit settings normalize symbols and can disable provider requests', () => {
  const result = readConfig({
    DATA_QUALITY_QUOTE_AUDIT_ENABLED: '0',
    DATA_QUALITY_QUOTE_SYMBOLS: 'alab, SPY,alab,BRK-B',
    DATA_QUALITY_QUOTE_AUDIT_MS: '60000',
    DATA_QUALITY_QUOTE_SNAPSHOT_URL: 'http://127.0.0.1:3000/api/stocks/snapshots',
  });
  assert.equal(result.status, 0, result.stderr);
  const config = JSON.parse(result.stdout);
  assert.equal(config.quoteAuditEnabled, false);
  assert.equal(config.quoteAuditMs, 60_000);
  assert.deepEqual(config.quoteSymbols, ['ALAB', 'SPY', 'BRK-B']);
  assert.equal(config.quoteSnapshotUrl, 'http://127.0.0.1:3000/api/stocks/snapshots');
});

test('quote configuration rejects unsupported symbols, oversized batches, and unsafe URLs', () => {
  const tooManySymbols = Array.from({ length: 51 }, (_, index) =>
    String.fromCharCode(65 + Math.floor(index / 26), 65 + (index % 26)),
  ).join(',');
  for (const settings of [
    { DATA_QUALITY_QUOTE_SYMBOLS: 'ALAB,7203.T' },
    { DATA_QUALITY_QUOTE_SYMBOLS: tooManySymbols },
    { DATA_QUALITY_QUOTE_AUDIT_MS: '0' },
    { DATA_QUALITY_QUOTE_SNAPSHOT_URL: 'file:///tmp/snapshot' },
    { DATA_QUALITY_QUOTE_SNAPSHOT_URL: 'https://user:password@example.com/snapshots' },
  ]) {
    const result = readConfig(settings);
    assert.notEqual(result.status, 0, JSON.stringify(settings));
  }
});

test('sweep targets default to 96 hours for tail and 7 days for history, settable up to 30 days', () => {
  const defaults = readConfig();
  assert.equal(defaults.status, 0, defaults.stderr);
  const config = JSON.parse(defaults.stdout);
  assert.equal(config.tailSweepSloMs, 96 * 3_600_000);
  assert.equal(config.historySweepSloMs, 7 * 86_400_000);
  const set = readConfig({
    DATA_QUALITY_TAIL_SWEEP_SLO_MS: '86400000',
    DATA_QUALITY_HISTORY_SWEEP_SLO_MS: String(30 * 86_400_000),
  });
  assert.equal(set.status, 0, set.stderr);
  assert.equal(JSON.parse(set.stdout).tailSweepSloMs, 86_400_000);
  assert.equal(JSON.parse(set.stdout).historySweepSloMs, 30 * 86_400_000);
  for (const name of ['DATA_QUALITY_TAIL_SWEEP_SLO_MS', 'DATA_QUALITY_HISTORY_SWEEP_SLO_MS']) {
    for (const value of ['0', '-1', '1.5', 'soon', String(30 * 86_400_000 + 1)]) {
      const result = readConfig({ [name]: value });
      assert.notEqual(result.status, 0, `${name}=${value}`);
      assert.match(result.stderr, new RegExp(name));
    }
  }
});

test('the stored-basis probe is on by default, daily per stock, with a seven-day limit on restarts', () => {
  const defaults = readConfig();
  assert.equal(defaults.status, 0, defaults.stderr);
  const config = JSON.parse(defaults.stdout);
  assert.equal(config.basisProbeEnabled, true);
  assert.equal(config.basisProbeMs, 86_400_000);
  assert.equal(config.basisProbeSpacingMs, 6_000);
  assert.equal(config.basisRebaseGraceMs, 7 * 86_400_000);
  assert.equal(config.basisRebaseRepeatMs, 7 * 86_400_000);
  const set = readConfig({
    DATA_QUALITY_BASIS_PROBE_ENABLED: '0',
    DATA_QUALITY_BASIS_PROBE_MS: '3600000',
    DATA_QUALITY_BASIS_PROBE_SPACING_MS: '30000',
    DATA_QUALITY_BASIS_REBASE_GRACE_MS: '86400000',
    DATA_QUALITY_BASIS_REBASE_REPEAT_MS: String(90 * 86_400_000),
  });
  assert.equal(set.status, 0, set.stderr);
  const changed = JSON.parse(set.stdout);
  assert.equal(changed.basisProbeEnabled, false);
  assert.equal(changed.basisProbeMs, 3_600_000);
  assert.equal(changed.basisProbeSpacingMs, 30_000);
  assert.equal(changed.basisRebaseGraceMs, 86_400_000);
  assert.equal(changed.basisRebaseRepeatMs, 90 * 86_400_000);
  for (const [name, value] of [
    ['DATA_QUALITY_BASIS_PROBE_MS', '0'],
    ['DATA_QUALITY_BASIS_PROBE_MS', String(30 * 86_400_000 + 1)],
    ['DATA_QUALITY_BASIS_PROBE_SPACING_MS', '0'],
    ['DATA_QUALITY_BASIS_PROBE_SPACING_MS', String(3_600_001)],
    ['DATA_QUALITY_BASIS_REBASE_GRACE_MS', 'soon'],
    ['DATA_QUALITY_BASIS_REBASE_REPEAT_MS', String(90 * 86_400_000 + 1)],
  ] as const) {
    const result = readConfig({ [name]: value });
    assert.notEqual(result.status, 0, `${name}=${value}`);
    assert.match(result.stderr, new RegExp(name));
  }
});
