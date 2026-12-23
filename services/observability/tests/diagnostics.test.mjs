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
  assessStoredBasis,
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

function coveragePayload() {
  return {
    coverage: [
      {
        interval: '1d',
        symbols: 100,
        atAsOf: 99,
        asOf: NOW - 86400000,
        staleVersion: 0,
        newestUpdate: timestamp,
      },
    ],
    trendlines: [],
    volumeZones: [],
    indicatorSignals: [],
  };
}

const withDaily = (payload, patch) => ({
  ...payload,
  coverage: [{ ...payload.coverage[0], ...patch }, ...payload.coverage.slice(1)],
});

test('scanner coverage validates rows, old versions and the old settled-coverage payload', () => {
  const payload = coveragePayload();
  const result = assessScannerCoverage(payload, NOW);
  assert.equal(result.status, 'healthy');
  assert.equal(
    result.detail,
    '1d: 99.0% of 100 rows at the latest settled session (95% required); 0 intervals on an old version; 0 stale universe intervals; 0 incomplete sweeps.',
  );
  assert.equal(assessScannerCoverage({ ...payload, coverage: [] }, NOW).status, 'degraded');
  const invalid = 'Scanner interval coverage contains invalid or missing counts/timestamps.';
  for (const patch of [
    { asOf: null },
    { symbols: '100' },
    { atAsOf: 101 },
    { newestUpdate: undefined },
    { newestUpdate: 'not a time' },
  ])
    assert.equal(assessScannerCoverage(withDaily(payload, patch), NOW).detail, invalid);
  // oldestUpdate is no longer read: a stale oldest row inside a fresh interval is normal.
  assert.equal(
    assessScannerCoverage(withDaily(payload, { oldestUpdate: '2020-01-01' }), NOW).status,
    'healthy',
  );
  assert.equal(
    assessScannerCoverage(withDaily(payload, { interval: '1h' }), NOW).detail,
    'Daily scanner coverage is missing.',
  );
  assert.equal(assessScannerCoverage(withDaily(payload, { atAsOf: 94 }), NOW).status, 'degraded');
  assert.equal(assessScannerCoverage(withDaily(payload, { atAsOf: 95 }), NOW).status, 'healthy');
  const oldVersion = assessScannerCoverage(withDaily(payload, { staleVersion: 1 }), NOW);
  assert.equal(oldVersion.status, 'degraded');
  assert.match(oldVersion.detail, /1 intervals on an old version/);
  // An old version degrades any interval; settled coverage is judged on 1d only.
  const hourly = { ...payload.coverage[0], interval: '1h', atAsOf: 10 };
  assert.equal(
    assessScannerCoverage({ ...payload, coverage: [payload.coverage[0], hourly] }, NOW).status,
    'healthy',
  );
  assert.equal(
    assessScannerCoverage(
      { ...payload, coverage: [payload.coverage[0], { ...hourly, staleVersion: 2 }] },
      NOW,
    ).status,
    'degraded',
  );
});

test('scanner staleness covers only the universe-wide 1d, 1w and 1M intervals', () => {
  const payload = coveragePayload();
  const longAgo = new Date(NOW - 3 * 86400000).toISOString();
  const future = new Date(NOW + 2 * 60000).toISOString();
  for (const newestUpdate of [longAgo, future]) {
    const result = assessScannerCoverage(withDaily(payload, { newestUpdate }), NOW);
    assert.equal(result.status, 'degraded');
    assert.match(result.detail, /1 stale universe intervals/);
  }
  const row = (interval) => ({ ...payload.coverage[0], interval, newestUpdate: longAgo });
  for (const interval of ['1w', '1M'])
    assert.equal(
      assessScannerCoverage({ ...payload, coverage: [payload.coverage[0], row(interval)] }, NOW)
        .status,
      'degraded',
    );
  // A charted-only interval keeps its rows between chart reads.
  for (const interval of ['1h', '4h', '15m'])
    assert.equal(
      assessScannerCoverage({ ...payload, coverage: [payload.coverage[0], row(interval)] }, NOW)
        .status,
      'healthy',
    );
  assert.equal(
    assessScannerCoverage(
      withDaily(payload, { newestUpdate: new Date(NOW - 47 * 3600000).toISOString() }),
      NOW,
    ).status,
    'healthy',
  );
});

test('daily session coverage uses active rows and the settling session (new payload)', () => {
  // Production on 2026-12-09 13:30 UTC: the newest session is 23 h old and alone is 66.7%.
  const productionNow = 1796823040000;
  const production = {
    ...coveragePayload(),
    coverage: [
      {
        interval: '1d',
        symbols: 25158,
        inactive: 996,
        atAsOf: 16116,
        asOf: 1796740200000,
        staleVersion: 0,
        newestUpdate: new Date(productionNow - 60000).toISOString(),
      },
    ],
    dailySessions: [
      { asOf: 1796740200000, symbols: 16116 },
      { asOf: 1796653800000, symbols: 7634 },
      { asOf: 1796394600000, symbols: 213 },
    ],
  };
  const result = assessScannerCoverage(production, productionNow);
  assert.equal(result.status, 'degraded');
  assert.equal(
    result.detail,
    '1d: 66.7% of 24162 active rows at the latest settled session (95% required); 0 intervals on an old version; 0 stale universe intervals; 0 incomplete sweeps.',
  );
  // Two hours after the open, the prior session still counts: (9000 + 15000) / 24162 = 99.3%.
  const settling = {
    ...production,
    dailySessions: [
      { asOf: productionNow - 2 * 3600000, symbols: 9000 },
      { asOf: productionNow - 26 * 3600000, symbols: 15000 },
    ],
  };
  const settlingResult = assessScannerCoverage(settling, productionNow);
  assert.equal(settlingResult.status, 'healthy');
  assert.match(settlingResult.detail, /^1d: 99\.3% of 24162 active rows/);
  // The 20 hour window is inclusive.
  settling.dailySessions[0].asOf = productionNow - 20 * 3600000;
  assert.equal(assessScannerCoverage(settling, productionNow).status, 'healthy');
  settling.dailySessions[0].asOf = productionNow - 20 * 3600000 - 1;
  assert.equal(assessScannerCoverage(settling, productionNow).status, 'degraded');
  // A lone newest session is all there is; above 100% clamps.
  assert.equal(
    assessScannerCoverage(
      { ...production, dailySessions: [{ asOf: productionNow - 3600000, symbols: 30000 }] },
      productionNow,
    ).detail,
    '1d: 100.0% of 24162 active rows at the latest settled session (95% required); 0 intervals on an old version; 0 stale universe intervals; 0 incomplete sweeps.',
  );
  // Behind: no session, or no active rows.
  assert.equal(
    assessScannerCoverage({ ...production, dailySessions: [] }, productionNow).status,
    'degraded',
  );
  assert.equal(
    assessScannerCoverage(withDaily(production, { inactive: 25158 }), productionNow).status,
    'degraded',
  );
  const invalid = 'Scanner interval coverage contains invalid or missing counts/timestamps.';
  const sessions = production.dailySessions;
  for (const candidate of [
    { ...production, dailySessions: [...sessions, { asOf: 1796300000000, symbols: 1 }] },
    { ...production, dailySessions: [sessions[1], sessions[0]] },
    { ...production, dailySessions: [sessions[0], sessions[0]] },
    { ...production, dailySessions: [{ asOf: productionNow + 120000, symbols: 1 }] },
    { ...production, dailySessions: [{ asOf: null, symbols: 1 }] },
    { ...production, dailySessions: [{ asOf: productionNow, symbols: -1 }] },
    { ...production, dailySessions: [null] },
    withDaily(production, { inactive: 25159 }),
  ])
    assert.equal(assessScannerCoverage(candidate, productionNow).detail, invalid);
  // Without a count of inactive rows the old atAsOf ratio applies: 16116 / 25158.
  const mixed = withDaily(production, { inactive: undefined });
  assert.match(assessScannerCoverage(mixed, productionNow).detail, /^1d: 64\.1% of 25158 rows /);
});

test('registry sweeps owe a recent sweep only while symbols are missing', () => {
  const payload = coveragePayload();
  const sweep = (patch) => ({
    readable: true,
    missing: 0,
    symbols: 100,
    sweptAt: timestamp,
    ...patch,
  });
  const status = (row) =>
    assessScannerCoverage({ ...payload, trendlines: [row], volumeZones: [row] }, NOW).status;
  const old = new Date(NOW - 3 * 86400000).toISOString();
  for (const row of [
    sweep({}),
    sweep({ sweptAt: null }),
    sweep({ sweptAt: old }),
    sweep({ missing: 3, sweptAt: new Date(NOW - 47 * 3600000).toISOString() }),
  ])
    assert.equal(status(row), 'healthy');
  for (const row of [
    sweep({ readable: false }),
    sweep({ missing: '0' }),
    sweep({ symbols: 0 }),
    sweep({ symbols: null }),
    sweep({ sweptAt: new Date(NOW + 2 * 60000).toISOString() }),
    sweep({ missing: 1, sweptAt: null }),
    sweep({ missing: 1, sweptAt: 'not a time' }),
    sweep({ missing: 1, sweptAt: old }),
  ])
    assert.equal(status(row), 'degraded');
  const result = assessScannerCoverage(
    { ...payload, indicatorSignals: [sweep({ missing: 1, sweptAt: null }), sweep({})] },
    NOW,
  );
  assert.match(result.detail, /1 incomplete sweeps\.$/);
  assert.equal(
    assessScannerCoverage({ ...payload, volumeZones: undefined }, NOW).detail,
    'Scanner volumeZones coverage is missing or exceeds the bound.',
  );
  assert.equal(
    assessScannerCoverage(
      { ...payload, trendlines: Array.from({ length: 1001 }, () => sweep({})) },
      NOW,
    ).status,
    'degraded',
  );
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
  const current = assessQualityStatus(qualityStatus(), NOW);
  assert.equal(current.status, 'healthy');
  assert.equal(
    current.detail,
    '10 due jobs; 0 awaiting a first check; 0 interval sweeps outside policy; scanner auditor current; quote auditor current.',
  );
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
  const metrics = `data_quality_open_issues 0\ndata_quality_audits_total 100\ndata_quality_failures_total 3\ndata_quality_last_progress_seconds ${NOW / 1000}\n`;
  assert.equal(assessQualityMetrics(metrics, NOW).status, 'healthy');
  assert.equal(assessQualityMetrics(metrics, NOW + 121000).status, 'degraded');
  assert.equal(
    assessQualityMetrics(metrics.replace('audits_total', 'wrong'), NOW).status,
    'degraded',
  );
});

/** The newer `/status`: per-mode sweep limits, split check ages and a separate sentinel batch. */
function sentinelQualityStatus() {
  const payload = qualityStatus();
  payload.coverage = [
    {
      mode: 'tail',
      series: 100,
      unchecked: 0,
      sweep_age_seconds: 60,
      oldest_check_age_seconds: 60,
      unchecked_wait_seconds: null,
    },
    {
      mode: 'history',
      series: 100,
      unchecked: 0,
      sweep_age_seconds: 60,
      oldest_check_age_seconds: 60,
      unchecked_wait_seconds: null,
    },
  ];
  // The data-quality defaults: 96 hours for tail jobs, seven days for history.
  payload.verification.sweepWithinMs = { tail: 96 * 3600000, history: 7 * 86400000 };
  payload.verification.quotes.sentinelBatch = { checked: 5, mismatched: 0, unavailable: 0 };
  payload.verification.quotes.sentinelCompletedAt = NOW;
  // The tail jobs' latest batch no longer decides the sentinel's verdict.
  payload.verification.quotes.latestBatch = { checked: 1, mismatched: 1, unavailable: 0 };
  return payload;
}

test('data-quality sweeps use per-mode limits and split check ages (new payload)', () => {
  const current = assessQualityStatus(sentinelQualityStatus(), NOW);
  assert.equal(current.status, 'healthy');
  assert.equal(
    current.detail,
    '10 due jobs; 0 awaiting a first check; 0 interval sweeps outside policy; scanner auditor current; quote sentinel current.',
  );
  const status = (mode, patch, verification = {}) => {
    const payload = sentinelQualityStatus();
    Object.assign(
      payload.coverage.find((row) => row.mode === mode),
      patch,
    );
    Object.assign(payload.verification, verification);
    return assessQualityStatus(payload, NOW).status;
  };
  // Series that wait for a first check are judged by how long they have waited.
  assert.equal(status('tail', { unchecked: 4, unchecked_wait_seconds: 96 * 3600 }), 'healthy');
  assert.equal(status('tail', { unchecked: 4, unchecked_wait_seconds: 96 * 3600 + 1 }), 'degraded');
  assert.equal(status('tail', { unchecked: 4, unchecked_wait_seconds: null }), 'degraded');
  assert.equal(status('tail', { unchecked: 0, unchecked_wait_seconds: 99999 }), 'healthy');
  assert.equal(status('tail', { oldest_check_age_seconds: 96 * 3600 + 1 }), 'degraded');
  assert.equal(status('tail', { oldest_check_age_seconds: null }), 'healthy');
  // History has its own limit above the one-day floor.
  assert.equal(status('history', { oldest_check_age_seconds: 7 * 86400 }), 'healthy');
  assert.equal(status('history', { oldest_check_age_seconds: 7 * 86400 + 1 }), 'degraded');
  // A missing or non-positive mode limit falls back to guaranteedWithinMs (one day).
  for (const sweepWithinMs of [undefined, { tail: 0 }, { tail: -1 }, { tail: '345600000' }]) {
    assert.equal(status('tail', { oldest_check_age_seconds: 86400 }, { sweepWithinMs }), 'healthy');
    assert.equal(
      status('tail', { oldest_check_age_seconds: 86401 }, { sweepWithinMs }),
      'degraded',
    );
  }
  for (const patch of [
    { oldest_check_age_seconds: 'soon' },
    { oldest_check_age_seconds: -1 },
    { unchecked_wait_seconds: 1.5 },
  ]) {
    const payload = sentinelQualityStatus();
    Object.assign(payload.coverage[0], patch);
    assert.equal(
      assessQualityStatus(payload, NOW).detail,
      'Data-quality sweep ages or counts are invalid.',
    );
  }
  // An old row keeps the old rule even beside new ones.
  const mixed = sentinelQualityStatus();
  mixed.coverage.push({ mode: 'tail', series: 1, unchecked: 1, sweep_age_seconds: null });
  assert.equal(assessQualityStatus(mixed, NOW).status, 'degraded');
});

test('the quote sentinel batch replaces the latest batch when reported (new payload)', () => {
  const status = (patch) => {
    const payload = sentinelQualityStatus();
    Object.assign(payload.verification.quotes, patch);
    return assessQualityStatus(payload, NOW);
  };
  for (const patch of [
    { sentinelBatch: null },
    { sentinelBatch: { checked: 0, mismatched: 0, unavailable: 0 } },
    { sentinelBatch: { checked: 5, mismatched: 1, unavailable: 0 } },
    { sentinelBatch: { checked: 5, mismatched: 0, unavailable: 1 } },
    { sentinelCompletedAt: null },
    { sentinelCompletedAt: NOW - 3600000 },
    { sentinelCompletedAt: NOW + 120000 },
    // The old completion time no longer counts once the sentinel reports its own.
    { sentinelCompletedAt: undefined, lastCompletedAt: NOW },
  ]) {
    const result = status(patch);
    assert.equal(result.status, 'degraded');
    assert.match(result.detail, /quote sentinel disabled, stale, or failing\.$/);
  }
  const old = qualityStatus();
  old.verification.quotes.latestBatch.mismatched = 1;
  assert.match(
    assessQualityStatus(old, NOW).detail,
    /quote auditor disabled, stale, or failing\.$/,
  );
});

test('data-quality issues degrade only on service-level kinds', () => {
  const row = (kind, issues, status = 'open') => ({ source: 'scanner', kind, status, issues });
  assert.deepEqual(assessQualityIssues({ enabled: false, issues: [] }), {
    status: 'unconfigured',
    detail: 'Data-quality auditing is disabled.',
  });
  assert.equal(assessQualityIssues({ issues: [] }).status, 'unconfigured');
  assert.deepEqual(assessQualityIssues({ enabled: true, issues: [] }), {
    status: 'healthy',
    detail: 'No open service-level issue. 0 open data issue(s) are tracked by the auditor.',
  });
  // Data findings and resolved service issues leave the service healthy.
  assert.deepEqual(
    assessQualityIssues({
      enabled: true,
      issues: [
        row('missing_bars', 4),
        { ...row('price_mismatch', '3'), source: 'lake' },
        row('worker_failed', 9, 'resolved'),
        row('missing_bars', 7, 'resolved'),
      ],
    }),
    {
      status: 'healthy',
      detail: 'No open service-level issue. 7 open data issue(s) are tracked by the auditor.',
    },
  );
  assert.deepEqual(
    assessQualityIssues({
      enabled: true,
      issues: [
        row('financials_source_degraded', 2),
        { ...row('worker_failed', 1), source: 'lake' },
        row('missing_bars', 5),
        { ...row('financials_source_degraded', 1), source: 'lake' },
      ],
    }),
    {
      status: 'degraded',
      detail:
        '4 open service-level issue(s): worker_failed 1, financials_source_degraded 3. 5 open data issue(s) are tracked by the auditor.',
    },
  );
  assert.equal(
    assessQualityIssues({ enabled: true, issues: [row('financials_worker_stale', 1)] }).status,
    'degraded',
  );
  for (const issues of [
    undefined,
    {},
    Array.from({ length: 501 }, () => row('missing_bars', 1)),
    [row(1, 1)],
    [{ ...row('missing_bars', 1), status: null }],
    [row('missing_bars', -1)],
    [row('missing_bars', 1.5)],
    [row('missing_bars', 'many')],
    [null],
  ])
    assert.deepEqual(assessQualityIssues({ enabled: true, issues }), {
      status: 'degraded',
      detail: 'Data-quality issue inventory is invalid.',
    });
  assert.equal(
    assessQualityIssues({
      enabled: true,
      issues: Array.from({ length: 500 }, () => row('missing_bars', 1)),
    }).status,
    'healthy',
  );
});

test('the stored-basis check degrades on a series the rewrite left off and on a probe that stopped', () => {
  const HOUR = 3600000;
  const row = (kind, issues, status = 'open') => ({ source: 'candles', kind, status, issues });
  const status = (issues, probe = {}, worker = {}) => ({
    enabled: true,
    worker: { startedAt: NOW - 3 * HOUR, ...worker },
    issues,
    verification: {
      storedBasis: {
        enabled: true,
        spacingMs: 6000,
        completed: 120,
        mismatched: 3,
        failed: 0,
        lastCompletedAt: NOW - 120000,
        ...probe,
      },
    },
  });
  assert.deepEqual(assessStoredBasis({ enabled: false }, NOW), {
    status: 'unconfigured',
    detail: 'Data-quality auditing is disabled.',
  });
  // A data-quality build from before the probe, or one with it switched off.
  for (const payload of [{ enabled: true, issues: [] }, status([], { enabled: false })])
    assert.deepEqual(assessStoredBasis(payload, NOW), {
      status: 'unconfigured',
      detail: 'The stored-basis probe is disabled.',
    });
  assert.deepEqual(assessStoredBasis(status([]), NOW), {
    status: 'healthy',
    detail:
      'No stock series is left on another price basis. 0 series being rewritten after a provider restatement; 0 kept as stored because the providers disagree. Probe last completed 2 min ago.',
  });
  // Series under rewrite, disputed ones and other kinds are tracked findings; a resolved one is
  // history.
  assert.deepEqual(
    assessStoredBasis(
      status([
        row('stored_basis_mismatch', 3),
        row('stored_basis_disputed', '12'),
        row('stored_basis_unrepaired', 4, 'resolved'),
        row('period_extreme_mismatch', 5770),
      ]),
      NOW,
    ),
    {
      status: 'healthy',
      detail:
        'No stock series is left on another price basis. 3 series being rewritten after a provider restatement; 12 kept as stored because the providers disagree. Probe last completed 2 min ago.',
    },
  );
  assert.deepEqual(
    assessStoredBasis(
      status([row('stored_basis_unrepaired', '2'), row('stored_basis_mismatch', 1)]),
      NOW,
    ),
    {
      status: 'degraded',
      detail:
        '2 stock series left on another price basis after their history was rewritten: each needs a decision, see "Stored basis" in docs/runbooks/data-quality.md. 1 series being rewritten after a provider restatement; 0 kept as stored because the providers disagree.',
    },
  );
  assert.match(
    assessStoredBasis(status([], { passSymbol: 'SNDK' }), NOW).detail,
    / Probe last completed 2 min ago, its pass at SNDK\.$/,
  );
  // The probe completes a stock every few seconds; six hours without one is a stopped probe.
  assert.equal(
    assessStoredBasis(status([], { lastCompletedAt: NOW - 6 * HOUR }), NOW).status,
    'healthy',
  );
  assert.deepEqual(assessStoredBasis(status([], { lastCompletedAt: NOW - 7 * HOUR }), NOW), {
    status: 'degraded',
    detail:
      'The stored-basis probe has completed no stock for 7h. 0 series being rewritten after a provider restatement; 0 kept as stored because the providers disagree.',
  });
  // After a restart the worker's start time stands in until the first probe completes.
  assert.deepEqual(
    assessStoredBasis(
      status([], { completed: 0, lastCompletedAt: null }, { startedAt: NOW - 600000 }),
      NOW,
    ),
    {
      status: 'healthy',
      detail:
        'No stock series is left on another price basis. 0 series being rewritten after a provider restatement; 0 kept as stored because the providers disagree. Probe none completed since the worker started.',
    },
  );
  assert.equal(
    assessStoredBasis(
      status(
        [],
        { completed: 0, failed: 40, lastCompletedAt: null },
        { startedAt: NOW - 8 * HOUR },
      ),
      NOW,
    ).status,
    'degraded',
  );
  for (const payload of [
    status(undefined),
    status({}),
    status([row(1, 1)]),
    status([row('stored_basis_mismatch', 'many')]),
    status([null]),
    status([], {}, { startedAt: undefined }),
  ])
    assert.deepEqual(assessStoredBasis(payload, NOW), {
      status: 'degraded',
      detail: 'Stored-basis status lacks valid issue counts or the worker start time.',
    });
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
  assert.equal(checks.length, 13);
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

test('the data-quality issue check reads the bounded /status counts, not the open-issue list', async () => {
  const requests = [];
  const checks = await collectDiagnostics({
    env: {},
    nowMs: NOW,
    qualityOrigin: 'http://data-quality:8080',
    readProbe: async (url) => {
      requests.push(url);
      return { enabled: true, issues: [] };
    },
  });
  assert.deepEqual(requests.sort(), [
    'http://data-quality:8080/metrics',
    'http://data-quality:8080/status',
    'http://data-quality:8080/status',
    'http://data-quality:8080/status',
  ]);
  const issues = checks.find((check) => check.id === 'quality-issues');
  assert.equal(issues.name, 'Data-quality service issues');
  assert.equal(issues.service, 'data-quality');
  assert.equal(issues.status, 'healthy');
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
