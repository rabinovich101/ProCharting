import { open, statfs } from 'node:fs/promises';
import { join } from 'node:path';
import { diagnosticUrl, readProbe } from './probes.mjs';

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;
const isCount = (value) => Number.isSafeInteger(value) && value >= 0;
const numericCount = (value) =>
  (typeof value === 'number' || (typeof value === 'string' && /^\d+$/.test(value))) &&
  isCount(Number(value));
const healthy = (detail) => ({ status: 'healthy', detail });
const degraded = (detail) => ({ status: 'degraded', detail });
const unconfigured = (detail) => ({ status: 'unconfigured', detail });
const isRecord = (value) => typeof value === 'object' && value !== null && !Array.isArray(value);

export function assessReadiness(payload) {
  if (!Array.isArray(payload?.dependencies) || payload.status !== 'ready')
    return degraded('App did not report dependency readiness.');
  const missing = ['market-data', 'scanner', 'supabase'].filter(
    (name) => !payload.dependencies.some((item) => item.name === name && item.status === 'ok'),
  );
  return missing.length
    ? degraded(`Required dependencies are not ready: ${missing.join(', ')}.`)
    : healthy('App release, market data, scanner, and Supabase readiness passed.');
}

/**
 * Data-quality seeds exactly these intervals for every catalogue symbol
 * (`CATALOGUE_SEEDED_INTERVALS` in services/data-quality/src/config.ts). Other intervals hold only
 * charted series, so their newest update says nothing about the universe.
 */
const UNIVERSE_INTERVALS = ['1d', '1w', '1M'];
/** A daily session this recent may still be open or settling, so the prior one still counts. */
const SETTLING_SESSION_MS = 20 * HOUR_MS;
const SETTLED_COVERAGE_RATIO = 0.95;
const SWEEP_REGISTRIES = ['trendlines', 'volumeZones', 'indicatorSignals'];

/** Null when the newer payload (`dailySessions` plus a per-row `inactive` count) is malformed. */
function dailySessionCoverage(daily, sessions, nowMs) {
  if (
    sessions.length > 3 ||
    daily.inactive > daily.symbols ||
    sessions.some(
      (session, index) =>
        !Number.isFinite(session?.asOf) ||
        session.asOf > nowMs + MINUTE_MS ||
        !isCount(session.symbols) ||
        (index > 0 && session.asOf >= sessions[index - 1].asOf),
    )
  )
    return null;
  const active = daily.symbols - daily.inactive;
  if (active === 0 || sessions.length === 0) return { ratio: 0, rows: active };
  const [newest, previous] = sessions;
  const current =
    nowMs - newest.asOf <= SETTLING_SESSION_MS && previous
      ? newest.symbols + previous.symbols
      : newest.symbols;
  return { ratio: Math.min(1, current / active), rows: active };
}

/** Coverage timestamps are worker update times, not candle ages, which pause on closed markets. */
export function assessScannerCoverage(payload, nowMs, maxAgeMs = 2 * DAY_MS) {
  const rows = payload?.coverage;
  if (!Array.isArray(rows) || rows.length === 0 || rows.length > 64)
    return degraded('No bounded scanner interval coverage was returned.');
  const daily = rows.find((row) => row.interval === '1d');
  if (!daily) return degraded('Daily scanner coverage is missing.');
  const invalid = degraded(
    'Scanner interval coverage contains invalid or missing counts/timestamps.',
  );
  let oldVersions = 0;
  let stale = 0;
  for (const row of rows) {
    const updatedAt = Date.parse(row.newestUpdate);
    if (
      !isCount(row.symbols) ||
      row.symbols === 0 ||
      !isCount(row.atAsOf) ||
      row.atAsOf > row.symbols ||
      !isCount(row.staleVersion) ||
      !Number.isFinite(row.asOf) ||
      row.asOf > nowMs + MINUTE_MS ||
      !Number.isFinite(updatedAt)
    )
      return invalid;
    if (row.staleVersion > 0) oldVersions += 1;
    const ageMs = nowMs - updatedAt;
    if (UNIVERSE_INTERVALS.includes(row.interval) && (ageMs < -MINUTE_MS || ageMs > maxAgeMs))
      stale += 1;
  }
  const sessionPayload = Array.isArray(payload.dailySessions) && isCount(daily.inactive);
  const coverage = sessionPayload
    ? dailySessionCoverage(daily, payload.dailySessions, nowMs)
    : { ratio: daily.atAsOf / daily.symbols, rows: daily.symbols };
  if (!coverage) return invalid;
  let incompleteSweeps = 0;
  for (const key of SWEEP_REGISTRIES) {
    if (!Array.isArray(payload[key]) || payload[key].length > 1000)
      return degraded(`Scanner ${key} coverage is missing or exceeds the bound.`);
    incompleteSweeps += payload[key].filter((row) => {
      const sweptAt = Date.parse(row.sweptAt);
      // A complete registry stays complete between sweeps; only owed symbols need a recent sweep.
      return (
        !row.readable ||
        !isCount(row.missing) ||
        !isCount(row.symbols) ||
        row.symbols === 0 ||
        sweptAt > nowMs + MINUTE_MS ||
        (row.missing > 0 && !(nowMs - sweptAt <= maxAgeMs))
      );
    }).length;
  }
  const behind = coverage.ratio < SETTLED_COVERAGE_RATIO;
  const detail =
    `1d: ${(coverage.ratio * 100).toFixed(1)}% of ${coverage.rows} ${sessionPayload ? 'active rows' : 'rows'} ` +
    `at the latest settled session (95% required); ${oldVersions} intervals on an old version; ` +
    `${stale} stale universe intervals; ${incompleteSweeps} incomplete sweeps.`;
  return behind || oldVersions || stale || incompleteSweeps ? degraded(detail) : healthy(detail);
}

/**
 * The app clamps `limit` to 20-100 rows (packages/scanner-core/src/query.ts), so any page in that
 * range is valid.
 */
export function assessScannerSample(payload) {
  const rows = payload?.rows;
  const valid =
    Array.isArray(rows) &&
    rows.length > 0 &&
    rows.length <= 100 &&
    isCount(payload.total) &&
    payload.total >= rows.length &&
    rows.every(
      (row) =>
        row?.venue === 'stocks' &&
        row.assetGroup === 'stocks' &&
        typeof row.symbol === 'string' &&
        row.symbol.length > 0 &&
        typeof row.price === 'number' &&
        Number.isFinite(row.price),
    );
  return valid
    ? healthy(
        `Public stock scan returned ${rows.length} valid priced rows (total ${payload.total}).`,
      )
    : degraded('Public stock scan returned empty or invalid rows.');
}

export function assessCandleSample(payload, nowMs) {
  const candles = payload?.series?.[0]?.candles;
  if (
    payload?.requested !== 1 ||
    payload.coverage !== 1 ||
    payload.series?.length !== 1 ||
    payload.series[0].symbol !== 'SPY' ||
    !Array.isArray(candles) ||
    candles.length < 1 ||
    candles.length > 2
  )
    return degraded('Stored SPY daily candle sample is empty or incomplete.');
  let priorTime = 0;
  for (const row of candles) {
    if (
      !Array.isArray(row) ||
      row.length !== 6 ||
      !row.every(Number.isFinite) ||
      row[0] <= priorTime ||
      row[0] > nowMs ||
      row[0] < nowMs - 7 * DAY_MS ||
      row[1] <= 0 ||
      row[2] < Math.max(row[1], row[3], row[4]) ||
      row[3] > Math.min(row[1], row[2], row[4]) ||
      row[3] <= 0 ||
      row[5] < 0
    )
      return degraded('Stored SPY sample has invalid OHLCV values or is older than seven days.');
    priorTime = row[0];
  }
  return healthy(
    `Read ${candles.length} valid stored SPY daily candle(s); latest age ${Math.round((nowMs - priorTime) / HOUR_MS)}h. No provider fetch or cache write.`,
  );
}

export function assessQualityStatus(payload, nowMs) {
  if (payload?.enabled !== true) return unconfigured('Data-quality auditing is disabled.');
  const worker = payload.worker;
  if (
    !worker ||
    !Number.isFinite(worker.lastProgressAt) ||
    worker.stopping ||
    nowMs - worker.lastProgressAt > 2 * MINUTE_MS ||
    worker.lastProgressAt > nowMs + MINUTE_MS
  )
    return degraded('Data-quality worker is stopped or has made no progress for two minutes.');
  if (!Array.isArray(payload.jobs) || !Array.isArray(payload.coverage) || !payload.coverage.length)
    return degraded('Data-quality audit backlog or interval coverage is missing.');
  const floorMs = payload.verification?.guaranteedWithinMs;
  if (!Number.isFinite(floorMs) || floorMs <= 0)
    return degraded('Data-quality maximum audit-age policy is missing.');
  let due = 0;
  let unchecked = 0;
  let overdue = 0;
  for (const job of payload.jobs) {
    if (![job.series, job.due, job.unchecked].every(numericCount))
      return degraded('Data-quality backlog counts are invalid.');
    due += Number(job.due);
    unchecked += Number(job.unchecked);
  }
  const sweepWithinMs = payload.verification.sweepWithinMs;
  for (const row of payload.coverage) {
    if (
      !numericCount(row.unchecked) ||
      !numericCount(row.series) ||
      (row.sweep_age_seconds !== null && !numericCount(row.sweep_age_seconds))
    )
      return degraded('Data-quality sweep ages or counts are invalid.');
    if ('oldest_check_age_seconds' in row) {
      // Newer rows report the oldest checked series and the longest wait for a first check apart.
      const checkedAgeSeconds = row.oldest_check_age_seconds;
      const waitSeconds = row.unchecked_wait_seconds;
      if (
        (checkedAgeSeconds !== null && !numericCount(checkedAgeSeconds)) ||
        (waitSeconds !== null && !numericCount(waitSeconds))
      )
        return degraded('Data-quality sweep ages or counts are invalid.');
      const modeLimitMs = sweepWithinMs?.[row.mode];
      const limitMs = Number.isFinite(modeLimitMs) && modeLimitMs > 0 ? modeLimitMs : floorMs;
      if (
        (checkedAgeSeconds !== null && Number(checkedAgeSeconds) * 1000 > limitMs) ||
        (Number(row.unchecked) > 0 &&
          (waitSeconds === null || Number(waitSeconds) * 1000 > limitMs))
      )
        overdue += 1;
    } else if (
      Number(row.unchecked) > 0 ||
      row.sweep_age_seconds === null ||
      Number(row.sweep_age_seconds) * 1000 > floorMs
    )
      overdue += 1;
  }
  const scannerAuditAgeMs = nowMs - worker.lastScannerAuditAt;
  const scannerCadenceMs = payload.verification?.scannerCadenceMs;
  const scannerDeadlineMs = Math.max(
    15 * MINUTE_MS,
    Number.isFinite(scannerCadenceMs) && scannerCadenceMs > 0 ? scannerCadenceMs * 3 : 0,
  );
  const scannerStale =
    !Number.isFinite(worker.lastScannerAuditAt) ||
    scannerAuditAgeMs < -MINUTE_MS ||
    scannerAuditAgeMs > scannerDeadlineMs;
  const quotes = payload.verification?.quotes;
  // Newer payloads report the sentinel batch apart from the tail jobs' latest batch.
  const sentinel = isRecord(quotes) && 'sentinelBatch' in quotes;
  const batch = sentinel ? quotes.sentinelBatch : quotes?.latestBatch;
  const completedAt = sentinel ? quotes.sentinelCompletedAt : quotes?.lastCompletedAt;
  const quoteStale =
    quotes?.enabled !== true ||
    !Number.isFinite(completedAt) ||
    !Number.isFinite(quotes.sentinelCadenceMs) ||
    quotes.sentinelCadenceMs <= 0 ||
    nowMs - completedAt > Math.max(15 * MINUTE_MS, quotes.sentinelCadenceMs * 3) ||
    completedAt > nowMs + MINUTE_MS ||
    !batch ||
    !isCount(batch.checked) ||
    batch.checked === 0 ||
    !isCount(batch.mismatched) ||
    !isCount(batch.unavailable) ||
    batch.mismatched > 0 ||
    batch.unavailable > 0;
  const detail =
    `${due} due jobs; ${unchecked} awaiting a first check; ${overdue} interval sweeps outside policy; ` +
    `scanner auditor ${scannerStale ? 'stale' : 'current'}; quote ${sentinel ? 'sentinel' : 'auditor'} ${quoteStale ? 'disabled, stale, or failing' : 'current'}.`;
  return overdue || scannerStale || quoteStale ? degraded(detail) : healthy(detail);
}

/**
 * Kinds that mean a data-quality or scanner worker is down. Every other kind is a data finding
 * that the auditor tracks and repairs, so it does not degrade the service check.
 */
const SERVICE_ISSUE_KINDS = [
  'worker_failed',
  'financials_worker_stale',
  'financials_source_degraded',
];

/** Reads the per-kind counts in `/status`; the open-issue list can exceed the probe's byte cap. */
export function assessQualityIssues(payload) {
  if (payload?.enabled !== true) return unconfigured('Data-quality auditing is disabled.');
  const rows = payload.issues;
  if (
    !Array.isArray(rows) ||
    rows.length > 500 ||
    rows.some(
      (row) =>
        typeof row?.kind !== 'string' ||
        typeof row.status !== 'string' ||
        !numericCount(row.issues),
    )
  )
    return degraded('Data-quality issue inventory is invalid.');
  const serviceCounts = new Map();
  let dataIssues = 0;
  for (const row of rows) {
    if (row.status !== 'open') continue;
    if (SERVICE_ISSUE_KINDS.includes(row.kind))
      serviceCounts.set(row.kind, (serviceCounts.get(row.kind) ?? 0) + Number(row.issues));
    else dataIssues += Number(row.issues);
  }
  const serviceIssues = [...serviceCounts.values()].reduce((sum, count) => sum + count, 0);
  const tracked = `${dataIssues} open data issue(s) are tracked by the auditor.`;
  if (serviceIssues === 0) return healthy(`No open service-level issue. ${tracked}`);
  const kinds = SERVICE_ISSUE_KINDS.filter((kind) => serviceCounts.get(kind) > 0)
    .map((kind) => `${kind} ${serviceCounts.get(kind)}`)
    .join(', ');
  return degraded(`${serviceIssues} open service-level issue(s): ${kinds}. ${tracked}`);
}

/** How long the stored-basis probe may go without completing one stock. */
const STORED_BASIS_PROBE_STALE_MS = 6 * HOUR_MS;

/**
 * Stock series whose stored daily history is not what the providers serve: a split, a spin-off
 * adjustment or a ticker that passed to another company (services/data-quality/src/stored-basis.ts).
 * A series the auditor is rewriting is a tracked finding, and so is one it left alone because the
 * providers disagree about its old prices and neither is proven. One that is still off after its
 * history was walked again needs the owner (docs/runbooks/data-quality.md, "Stored basis"), and so
 * does a probe that stopped: without it nothing would report the next one.
 */
export function assessStoredBasis(payload, nowMs) {
  if (payload?.enabled !== true) return unconfigured('Data-quality auditing is disabled.');
  const probe = payload.verification?.storedBasis;
  if (probe?.enabled !== true) return unconfigured('The stored-basis probe is disabled.');
  const startedAt = payload.worker?.startedAt;
  const rows = payload.issues;
  if (
    !Array.isArray(rows) ||
    !Number.isFinite(startedAt) ||
    rows.some((row) => typeof row?.kind !== 'string' || !numericCount(row.issues))
  )
    return degraded('Stored-basis status lacks valid issue counts or the worker start time.');
  const open = (kind) =>
    rows.reduce(
      (sum, row) => (row.status === 'open' && row.kind === kind ? sum + Number(row.issues) : sum),
      0,
    );
  const unrepaired = open('stored_basis_unrepaired');
  const tracked = `${open('stored_basis_mismatch')} series being rewritten after a provider restatement; ${open('stored_basis_disputed')} kept as stored because the providers disagree.`;
  if (unrepaired > 0)
    return degraded(
      `${unrepaired} stock series left on another price basis after their history was rewritten: each needs a decision, see "Stored basis" in docs/runbooks/data-quality.md. ${tracked}`,
    );
  const lastCompletedAt = Number.isFinite(probe.lastCompletedAt) ? probe.lastCompletedAt : null;
  const idleMs = nowMs - (lastCompletedAt ?? startedAt);
  if (idleMs > STORED_BASIS_PROBE_STALE_MS)
    return degraded(
      `The stored-basis probe has completed no stock for ${Math.round(idleMs / HOUR_MS)}h. ${tracked}`,
    );
  const last =
    lastCompletedAt === null
      ? 'none completed since the worker started'
      : `last completed ${Math.round((nowMs - lastCompletedAt) / MINUTE_MS)} min ago`;
  const position = typeof probe.passSymbol === 'string' ? `, its pass at ${probe.passSymbol}` : '';
  return healthy(
    `No stock series is left on another price basis. ${tracked} Probe ${last}${position}.`,
  );
}

export function assessQualityMetrics(text, nowMs) {
  const metrics = new Map();
  for (const line of text.split('\n')) {
    const match = /^(data_quality_[a-z_]+)\s+(\d+(?:\.\d+)?)$/.exec(line);
    if (match) metrics.set(match[1], Number(match[2]));
  }
  const names = ['open_issues', 'audits_total', 'failures_total', 'last_progress_seconds'];
  if (names.some((name) => !Number.isFinite(metrics.get(`data_quality_${name}`))))
    return degraded('Required data-quality metrics are missing or invalid.');
  const ageMs = nowMs - metrics.get('data_quality_last_progress_seconds') * 1000;
  const detail = `${metrics.get('data_quality_audits_total')} completed audits; ${metrics.get('data_quality_failures_total')} cumulative failures; ${metrics.get('data_quality_open_issues')} open issues.`;
  return ageMs > 2 * MINUTE_MS || ageMs < -MINUTE_MS
    ? degraded(`Metrics progress is stale. ${detail}`)
    : healthy(detail);
}

export function assessBacktests(payload, nowMs) {
  if (
    !payload ||
    !['queued', 'running', 'expiredLeases', 'stalledRuns'].every((key) => isCount(payload[key])) ||
    (payload.oldestQueuedAt !== null && !Number.isFinite(Date.parse(payload.oldestQueuedAt)))
  )
    return degraded('Backtest queue diagnostics are invalid.');
  const queueAgeMs =
    payload.oldestQueuedAt === null ? 0 : nowMs - Date.parse(payload.oldestQueuedAt);
  const queueDeadlineMs = Math.max(
    10 * MINUTE_MS,
    Number.isFinite(payload.worker?.pollMs) && payload.worker.pollMs > 0
      ? payload.worker.pollMs * 3
      : 0,
  );
  const detail = `${payload.queued} queued; ${payload.running} running; ${payload.expiredLeases} expired leases; ${payload.stalledRuns} runs without progress for ten minutes; oldest queued ${Math.max(0, Math.round(queueAgeMs / MINUTE_MS))}m.`;
  return payload.expiredLeases || payload.stalledRuns || queueAgeMs > queueDeadlineMs
    ? degraded(detail)
    : healthy(detail);
}

export function assessBacktestWorker(payload, nowMs) {
  const worker = payload?.worker;
  if (!worker?.enabled)
    return unconfigured(
      'This endpoint has no enabled backtest worker. Configure BACKTEST_WORKER_URL for the worker instance.',
    );
  const ageMs = nowMs - worker.lastProgressAt;
  const deadlineMs = Math.max(
    2 * MINUTE_MS,
    Number.isFinite(worker.pollMs) && worker.pollMs > 0 ? worker.pollMs * 3 : 0,
    Number.isFinite(worker.leaseMs) && worker.leaseMs > 0 ? worker.leaseMs * 2 : 0,
  );
  return worker.running &&
    Number.isFinite(worker.lastProgressAt) &&
    ageMs >= -MINUTE_MS &&
    ageMs <= deadlineMs
    ? healthy(
        `Backtest worker completed a queue poll or renewed a run lease ${Math.max(0, Math.round(ageMs / 1000))}s ago.`,
      )
    : degraded(
        `Backtest worker stopped or exceeded its ${Math.round(deadlineMs / MINUTE_MS)} minute progress deadline.`,
      );
}

async function readHostFile(path) {
  const handle = await open(path, 'r');
  try {
    const buffer = Buffer.alloc(65537);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    if (bytesRead > 65536) throw new Error('Host diagnostic exceeds byte limit');
    return buffer.subarray(0, bytesRead).toString('utf8');
  } finally {
    await handle.close();
  }
}

export function assessHostMemory(text) {
  const total = Number(/^MemTotal:\s+(\d+) kB$/m.exec(text)?.[1]);
  const available = Number(/^MemAvailable:\s+(\d+) kB$/m.exec(text)?.[1]);
  if (!Number.isFinite(total) || total <= 0 || !Number.isFinite(available) || available > total)
    return degraded('Host memory metrics are invalid.');
  const usedPercent = Math.round((1 - available / total) * 100);
  return (usedPercent >= 90 ? degraded : healthy)(
    `${usedPercent}% host memory used (${Math.round(available / 1024)} MiB available).`,
  );
}

export function assessHostLoad(loadText, statText) {
  const load = Number(loadText.trim().split(/\s+/)[1]);
  const cpuCount = (statText.match(/^cpu\d+\s/gm) ?? []).length;
  if (!Number.isFinite(load) || load < 0 || cpuCount === 0)
    return degraded('Host CPU load metrics are invalid.');
  return (load / cpuCount > 1.5 ? degraded : healthy)(
    `5-minute host load ${load.toFixed(2)} across ${cpuCount} CPU(s); includes runnable and I/O-wait tasks.`,
  );
}

export function assessHostDisk(stats) {
  const total = Number(stats.blocks);
  const available = Number(stats.bavail);
  const blockSize = Number(stats.bsize);
  if (
    !Number.isFinite(total) ||
    total <= 0 ||
    !Number.isFinite(available) ||
    available < 0 ||
    available > total ||
    !Number.isFinite(blockSize) ||
    blockSize <= 0
  )
    return degraded('Host filesystem metrics are invalid.');
  const usedPercent = Math.round((1 - available / total) * 100);
  return (usedPercent >= 90 ? degraded : healthy)(
    `${usedPercent}% host filesystem used; ${Math.round((available * Number(stats.bsize)) / 1024 ** 3)} GiB available.`,
  );
}

/** Fixed diagnostic shapes; every unavailable input remains visible instead of turning green. */
export async function collectDiagnostics(dependencies = {}) {
  const env = dependencies.env ?? process.env;
  const nowMs = dependencies.nowMs ?? Date.now();
  const checkedAt = dependencies.checkedAt ?? new Date(nowMs).toISOString();
  const checks = [];
  const fetchImpl = dependencies.fetchImpl ?? fetch;
  const request = dependencies.readProbe ?? readProbe;
  const publicOrigin = dependencies.publicOrigin ?? env.PROCHARTS_PUBLIC_ORIGIN;
  const appOrigin = dependencies.appOrigin || env.OBSERVABILITY_APP_ORIGIN || publicOrigin;
  const scannerOrigin = dependencies.scannerOrigin ?? env.SCANNER_URL;
  const marketDataOrigin = dependencies.marketDataOrigin ?? env.MARKET_DATA_URL;
  const qualityOrigin = dependencies.qualityOrigin ?? env.DATA_QUALITY_URL;
  const workerOrigin = dependencies.workerOrigin ?? env.BACKTEST_WORKER_URL;
  const hostProcPath = dependencies.hostProcPath ?? env.OBSERVABILITY_HOST_PROC_PATH;
  const hostDiskPath = dependencies.hostDiskPath ?? env.OBSERVABILITY_HOST_DISK_PATH;
  const diagnosticToken = dependencies.diagnosticToken ?? env.OBSERVABILITY_TOKEN;
  const diagnosticOptions = { headers: { Authorization: `Bearer ${diagnosticToken ?? ''}` } };
  async function collect(id, name, service, configured, execute) {
    const startedAt = Date.now();
    let result = unconfigured('Diagnostic input is not configured.');
    if (configured) {
      try {
        result = await execute();
      } catch {
        result = {
          status: 'unavailable',
          detail: 'Diagnostic endpoint/read failed, exceeded its bound, or returned invalid data.',
        };
      }
    }
    checks.push({ id, name, service, ...result, checkedAt, latencyMs: Date.now() - startedAt });
  }
  function http(id, name, service, origin, path, assess, options = {}) {
    const url = diagnosticUrl(origin, path);
    return collect(id, name, service, Boolean(url), async () =>
      assess(
        await request(url, {
          signal: dependencies.signal,
          fetchImpl,
          ...options,
        }),
        nowMs,
      ),
    );
  }
  const tasks = [
    http(
      'app-readiness',
      'App dependency readiness',
      'app',
      appOrigin,
      '/api/ready',
      assessReadiness,
    ),
    http(
      'scanner-functional',
      'Public stock scan',
      'scanner',
      publicOrigin,
      '/api/scanner?assets=stocks&limit=20',
      assessScannerSample,
      { timeoutMs: 12000 },
    ),
    http(
      'scanner-coverage',
      'Scanner freshness and completeness',
      'scanner',
      scannerOrigin,
      '/coverage?venue=stocks',
      assessScannerCoverage,
    ),
    http(
      'candle-functional',
      'Stored candle sample',
      'market-data',
      marketDataOrigin,
      '/candles/batch',
      assessCandleSample,
      {
        method: 'POST',
        body: { venue: 'stocks', symbols: ['SPY'], interval: '1d', limit: 2, endTime: nowMs },
      },
    ),
    http(
      'quality-auditors',
      'Data-quality auditors and backlog',
      'data-quality',
      qualityOrigin,
      '/status',
      assessQualityStatus,
    ),
    http(
      'quality-issues',
      'Data-quality service issues',
      'data-quality',
      qualityOrigin,
      '/status',
      assessQualityIssues,
    ),
    http(
      'quality-stored-basis',
      'Stored price history against the providers',
      'data-quality',
      qualityOrigin,
      '/status',
      assessStoredBasis,
    ),
    http(
      'quality-metrics',
      'Data-quality metrics',
      'data-quality',
      qualityOrigin,
      '/metrics',
      assessQualityMetrics,
      { format: 'text' },
    ),
    http(
      'backtest-queue',
      'Backtest queue and expired leases',
      'market-data',
      diagnosticToken ? marketDataOrigin : null,
      '/operations/backtests',
      assessBacktests,
      diagnosticOptions,
    ),
    http(
      'backtest-worker',
      'Backtest worker progress',
      'market-data',
      diagnosticToken ? workerOrigin : null,
      '/operations/backtests',
      assessBacktestWorker,
      diagnosticOptions,
    ),
    collect('host-memory', 'Host memory', 'host', Boolean(hostProcPath), async () =>
      assessHostMemory(
        await (dependencies.readHostFile ?? readHostFile)(join(hostProcPath, 'meminfo')),
      ),
    ),
    collect('host-cpu', 'Host CPU pressure', 'host', Boolean(hostProcPath), async () => {
      const [load, stat] = await Promise.all(
        ['loadavg', 'stat'].map((file) =>
          (dependencies.readHostFile ?? readHostFile)(join(hostProcPath, file)),
        ),
      );
      return assessHostLoad(load, stat);
    }),
    collect('host-disk', 'Host disk capacity', 'host', Boolean(hostDiskPath), async () =>
      assessHostDisk(await (dependencies.statfs ?? statfs)(hostDiskPath)),
    ),
  ];
  await Promise.all(tasks);
  return checks.sort((left, right) => left.id.localeCompare(right.id));
}

/** Three bad samples open an incident; two good samples resolve it, matching availability monitoring. */
export function updateIncidents(previous, checks, checkedAt) {
  const history = (Array.isArray(previous) ? previous : [])
    .map((incident) => ({
      ...incident,
      id:
        incident.id ??
        `${incident.checkId}:${incident.firstFailedAt ?? incident.openedAt ?? incident.updatedAt}`,
    }))
    .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt));
  const updated = new Map(history.map((incident) => [incident.id, incident]));
  for (const check of checks) {
    const latest = history.find((incident) => incident.checkId === check.id);
    const bad = check.status === 'degraded' || check.status === 'unavailable';
    const good = check.status === 'healthy';
    // A recurrence creates a distinct episode. Resolved history is immutable.
    const prior = latest?.status === 'resolved' ? undefined : latest;
    if (!prior && !bad) continue;
    if (prior?.status === 'pending' && !bad) {
      updated.delete(prior.id);
      continue;
    }
    const failures = bad ? Math.min((prior?.consecutiveFailures ?? 0) + 1, 1000) : 0;
    const successes = good ? Math.min((prior?.consecutiveSuccesses ?? 0) + 1, 1000) : 0;
    const wasOpen = prior?.status === 'open';
    const status =
      bad && failures >= 3
        ? 'open'
        : wasOpen && successes < 2
          ? 'open'
          : prior?.openedAt
            ? 'resolved'
            : 'pending';
    const id = prior?.id ?? `${check.id}:${checkedAt}`;
    updated.set(id, {
      id,
      checkId: check.id,
      service: check.service,
      name: check.name,
      status,
      detail: check.detail,
      consecutiveFailures: failures,
      consecutiveSuccesses: successes,
      firstFailedAt: prior?.firstFailedAt ?? checkedAt,
      openedAt:
        status === 'open' ? (wasOpen ? prior.openedAt : checkedAt) : (prior?.openedAt ?? null),
      resolvedAt:
        status === 'resolved'
          ? prior?.status === 'resolved'
            ? prior.resolvedAt
            : checkedAt
          : null,
      updatedAt: checkedAt,
    });
  }
  return [...updated.values()]
    .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt))
    .slice(0, 200);
}
