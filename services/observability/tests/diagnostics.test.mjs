import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { test } from 'node:test';
import {
  assessBacktests,
  assessBacktestWorker,
  assessCandleSample,
  assessHostDisk,
  assessHostLoad,
  assessHostMemory,
  assessQualityIssues,
  assessQualityMetrics,
  assessQualityStatus,
  assessReadiness,
  assessScannerCoverage,
  assessScannerSample,
  collectDiagnostics,
  updateIncidents,
} from '../src/diagnostics.mjs';
import { diagnosticUrl, readProbe } from '../src/probes.mjs';

const NOW = Date.parse('2026-10-05T12:00:00Z');
const timestamp = new Date(NOW).toISOString();

test('readiness requires actual dependency results, even when optional-ready app says ready', () => {
  const ready = {
    status: 'ready',
    dependencies: ['scanner', 'market-data', 'supabase'].map((name) => ({ name, status: 'ok' })),
  };
  assert.equal(assessReadiness(ready).status, 'healthy');
  ready.dependencies[0].status = 'unconfigured';
  assert.equal(assessReadiness(ready).status, 'degraded');
  assert.equal(assessReadiness({ status: 'ok' }).status, 'degraded');
});

test('scanner coverage rejects missing daily rows, stale writers, versions and unreadable indicator sweeps', () => {
  const payload = {
    coverage: [
      {
        interval: '1d',
        symbols: 100,
        atAsOf: 99,
        asOf: NOW - 86400000,
        staleVersion: 0,
        oldestUpdate: timestamp,
      },
    ],
    trendlines: [],
    volumeZones: [],
    indicatorSignals: [],
  };
  assert.equal(assessScannerCoverage(payload, NOW).status, 'healthy');
  assert.equal(assessScannerCoverage({ ...payload, coverage: [] }, NOW).status, 'degraded');
  assert.equal(
    assessScannerCoverage(
      {
        ...payload,
        trendlines: [{ readable: false, missing: 0, symbols: 100, sweptAt: timestamp }],
      },
      NOW,
    ).status,
    'degraded',
  );
  for (const patch of [
    { atAsOf: 94 },
    { staleVersion: 1 },
    { asOf: null },
    { symbols: '100' },
    { oldestUpdate: '2026-09-01' },
    { oldestUpdate: '2027-01-01' },
    { interval: '1h' },
  ]) {
    assert.equal(
      assessScannerCoverage({ ...payload, coverage: [{ ...payload.coverage[0], ...patch }] }, NOW)
        .status,
      'degraded',
    );
  }
});

test('functional samples validate results and bounded OHLCV without fetching providers', () => {
  const row = { venue: 'stocks', assetGroup: 'stocks', symbol: 'SPY', price: 610 };
  // The app serves at least 20 rows whatever limit the request asks for.
  const page = Array.from({ length: 20 }, () => row);
  assert.equal(assessScannerSample({ rows: [row], total: 9000 }).status, 'healthy');
  assert.equal(assessScannerSample({ rows: page, total: 24517 }).status, 'healthy');
  for (const payload of [
    { rows: [], total: 0 },
    { rows: page, total: 19 },
    { rows: Array.from({ length: 101 }, () => row), total: 24517 },
    { rows: [...page.slice(1), { ...row, price: null }], total: 24517 },
    { rows: [...page.slice(1), { ...row, venue: 'crypto' }], total: 24517 },
  ])
    assert.equal(assessScannerSample(payload).status, 'degraded');
  const sample = (candles) => ({ requested: 1, coverage: 1, series: [{ symbol: 'SPY', candles }] });
  assert.equal(
    assessCandleSample(sample([[NOW - 86400000, 600, 615, 590, 610, 1000]]), NOW).status,
    'healthy',
  );
  for (const candle of [
    [NOW - 86400000, 600, 599, 590, 610, 1000],
    [NOW - 8 * 86400000, 600, 615, 590, 610, 1000],
    [NOW + 1, 600, 615, 590, 610, 1000],
    [NOW - 86400000, 600, 615, 590, 610, -1],
  ])
    assert.equal(assessCandleSample(sample([candle]), NOW).status, 'degraded');
});

function qualityStatus() {
  return {
    enabled: true,
    worker: { lastProgressAt: NOW, lastScannerAuditAt: NOW, stopping: false },
    jobs: [{ series: 100, due: 10, unchecked: 0 }],
    coverage: [{ series: 100, unchecked: 0, sweep_age_seconds: 60 }],
    verification: {
      guaranteedWithinMs: 86400000,
      quotes: {
        enabled: true,
        lastCompletedAt: NOW,
        sentinelCadenceMs: 300000,
        latestBatch: { checked: 1, mismatched: 0, unavailable: 0 },
      },
    },
  };
}

test('data-quality health accounts for auditors, complete sweeps, and stale progress', () => {
  assert.equal(assessQualityStatus(qualityStatus(), NOW).status, 'healthy');
  const unchecked = qualityStatus();
  unchecked.coverage[0].unchecked = 1;
  assert.equal(assessQualityStatus(unchecked, NOW).status, 'degraded');
  const staleQuote = qualityStatus();
  staleQuote.verification.quotes.lastCompletedAt = NOW - 3600000;
  assert.equal(assessQualityStatus(staleQuote, NOW).status, 'degraded');
  const staleWorker = qualityStatus();
  staleWorker.worker.lastProgressAt = NOW - 121000;
  assert.equal(assessQualityStatus(staleWorker, NOW).status, 'degraded');
  const hourlyScanner = qualityStatus();
  hourlyScanner.verification.scannerCadenceMs = 3600000;
  hourlyScanner.worker.lastScannerAuditAt = NOW - 60 * 60000;
  assert.equal(assessQualityStatus(hourlyScanner, NOW).status, 'healthy');
  hourlyScanner.worker.lastScannerAuditAt = NOW - 181 * 60000;
  assert.equal(assessQualityStatus(hourlyScanner, NOW).status, 'degraded');
  assert.equal(assessQualityStatus({ enabled: false }, NOW).status, 'unconfigured');
  assert.equal(assessQualityIssues({ issues: [] }).status, 'healthy');
  assert.equal(assessQualityIssues({ issues: [{ status: 'open' }] }).status, 'degraded');
  const metrics = `data_quality_open_issues 0\ndata_quality_audits_total 100\ndata_quality_failures_total 3\ndata_quality_last_progress_seconds ${NOW / 1000}\n`;
  assert.equal(assessQualityMetrics(metrics, NOW).status, 'healthy');
  assert.equal(assessQualityMetrics(metrics, NOW + 121000).status, 'degraded');
  assert.equal(
    assessQualityMetrics(metrics.replace('audits_total', 'wrong'), NOW).status,
    'degraded',
  );
});

test('backtest diagnostics separate idle queue, expired jobs, disabled workers and worker progress', () => {
  const payload = {
    queued: 0,
    running: 0,
    expiredLeases: 0,
    stalledRuns: 0,
    oldestQueuedAt: null,
    worker: { enabled: true, running: true, lastProgressAt: NOW },
  };
  assert.equal(assessBacktests(payload, NOW).status, 'healthy');
  assert.equal(assessBacktestWorker(payload, NOW).status, 'healthy');
  assert.equal(
    assessBacktestWorker({ ...payload, worker: { enabled: false } }, NOW).status,
    'unconfigured',
  );
  assert.equal(assessBacktestWorker(payload, NOW + 121000).status, 'degraded');
  const slowWorker = { ...payload, worker: { ...payload.worker, pollMs: 300000, leaseMs: 600000 } };
  assert.equal(assessBacktestWorker(slowWorker, NOW + 19 * 60000).status, 'healthy');
  assert.equal(assessBacktestWorker(slowWorker, NOW + 21 * 60000).status, 'degraded');
  assert.equal(
    assessBacktests(
      { ...slowWorker, queued: 1, oldestQueuedAt: new Date(NOW - 11 * 60000).toISOString() },
      NOW,
    ).status,
    'healthy',
  );
  for (const patch of [
    { expiredLeases: 1 },
    { stalledRuns: 1 },
    { queued: 2, oldestQueuedAt: new Date(NOW - 11 * 60000).toISOString() },
  ])
    assert.equal(assessBacktests({ ...payload, ...patch }, NOW).status, 'degraded');
});

test('host thresholds use available memory, normalized load and available filesystem blocks', () => {
  assert.equal(assessHostMemory('MemTotal: 1000000 kB\nMemAvailable: 500000 kB').status, 'healthy');
  assert.equal(assessHostMemory('MemTotal: 1000000 kB\nMemAvailable: 50000 kB').status, 'degraded');
  assert.equal(assessHostMemory('MemFree: 100 kB').status, 'degraded');
  assert.equal(assessHostLoad('0.2 1.00 2.0', 'cpu0 1\ncpu1 1').status, 'healthy');
  assert.equal(assessHostLoad('0.2 4.00 2.0', 'cpu0 1\ncpu1 1').status, 'degraded');
  assert.equal(assessHostDisk({ blocks: 100, bavail: 9, bsize: 4096 }).status, 'degraded');
  assert.equal(assessHostDisk({ blocks: 100, bavail: 50, bsize: 4096 }).status, 'healthy');
});

test('missing configuration produces visible unconfigured checks and never probes arbitrary destinations', async () => {
  const checks = await collectDiagnostics({
    env: {},
    nowMs: NOW,
    fetchImpl: () => {
      throw new Error('Unexpected fetch');
    },
  });
  assert.equal(checks.length, 12);
  assert.ok(
    checks.every((check) => check.status === 'unconfigured' && check.checkedAt === timestamp),
  );
  for (const origin of [
    'file:///tmp/test',
    'http://user:secret@host',
    'https://example.com/path',
    'https://example.com?url=other',
  ])
    assert.equal(diagnosticUrl(origin, '/status'), null);
});

test('collection uses only the fixed read-only candle request and authenticated aggregate route', async () => {
  const requests = [];
  const checks = await collectDiagnostics({
    env: {},
    nowMs: NOW,
    marketDataOrigin: 'http://market-data:8080',
    diagnosticToken: 'x'.repeat(32),
    readProbe: async (url, options) => {
      requests.push({ url, options });
      throw new Error('offline');
    },
  });
  assert.equal(requests.length, 2);
  const candle = requests.find((item) => item.url.endsWith('/candles/batch'));
  assert.deepEqual(candle.options.body, {
    venue: 'stocks',
    symbols: ['SPY'],
    interval: '1d',
    limit: 2,
    endTime: NOW,
  });
  assert.equal(candle.options.method, 'POST');
  assert.equal(
    requests.find((item) => item.url.endsWith('/operations/backtests')).options.headers
      .Authorization,
    `Bearer ${'x'.repeat(32)}`,
  );
  assert.equal(checks.find((check) => check.id === 'candle-functional').status, 'unavailable');
});

test('probe bounds streamed bodies, refuses redirects, and times out a stalled HTTP response', async () => {
  const server = createServer((request, response) => {
    if (request.url === '/redirect') {
      response.writeHead(302, { location: '/ok' });
      return response.end();
    }
    if (request.url === '/large') {
      response.writeHead(200);
      response.write('x'.repeat(100));
      return response.end('x'.repeat(100));
    }
    if (request.url === '/stalled') {
      response.writeHead(200);
      response.write('{');
      return;
    }
    response.end('{"ok":true}');
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  try {
    assert.deepEqual(await readProbe(`${origin}/ok`), { ok: true });
    await assert.rejects(readProbe(`${origin}/large`, { maxBytes: 120 }), /byte limit/);
    await assert.rejects(readProbe(`${origin}/redirect`));
    await assert.rejects(readProbe(`${origin}/stalled`, { timeoutMs: 50 }));
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
});

test('incident hysteresis survives repeated snapshots and never recovers on missing coverage', () => {
  const check = {
    id: 'scanner-functional',
    name: 'Stock scan',
    service: 'scanner',
    status: 'degraded',
    detail: 'offline',
  };
  let incidents = [];
  for (let count = 0; count < 3; count++)
    incidents = updateIncidents(incidents, [check], timestamp);
  assert.equal(incidents[0].status, 'open');
  incidents = updateIncidents(incidents, [{ ...check, status: 'unconfigured' }], timestamp);
  assert.equal(incidents[0].status, 'open');
  incidents = updateIncidents(incidents, [{ ...check, status: 'healthy' }], timestamp);
  assert.equal(incidents[0].status, 'open');
  incidents = updateIncidents(incidents, [{ ...check, status: 'healthy' }], timestamp);
  assert.equal(incidents[0].status, 'resolved');
  assert.equal(incidents[0].resolvedAt, timestamp);
  const recovered = structuredClone(incidents[0]);
  const recurrenceAt = new Date(NOW + 60000).toISOString();
  for (let count = 0; count < 3; count++)
    incidents = updateIncidents(incidents, [check], recurrenceAt);
  assert.equal(incidents.length, 2);
  assert.equal(incidents[0].status, 'open');
  assert.notEqual(incidents[0].id, recovered.id);
  assert.deepEqual(incidents[1], recovered);
});
