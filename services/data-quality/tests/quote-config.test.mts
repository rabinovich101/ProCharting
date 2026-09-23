import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';

const readConfig = (overrides: Record<string, string> = {}) => {
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (key.startsWith('DATA_QUALITY_QUOTE_')) delete env[key];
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
  assert.equal(config.quoteSnapshotUrl, 'https://procharts.thefiscalwire.com/api/stocks/snapshots');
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
