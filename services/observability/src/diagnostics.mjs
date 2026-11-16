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

/** Coverage timestamps are worker update times, not candle ages, which pause on closed markets. */
export function assessScannerCoverage(payload, nowMs, maxAgeMs = 2 * DAY_MS) {
  const rows = payload?.coverage;
  if (!Array.isArray(rows) || rows.length === 0 || rows.length > 64)
    return degraded('No bounded scanner interval coverage was returned.');
  if (!rows.some((row) => row.interval === '1d'))
    return degraded('Daily scanner coverage is missing.');
  let incomplete = 0;
  let stale = 0;
  let oldestAgeMs = 0;
  for (const row of rows) {
    const updatedAt = Date.parse(row.oldestUpdate);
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
      return degraded('Scanner interval coverage contains invalid or missing counts/timestamps.');
    if (row.atAsOf / row.symbols < 0.95 || row.staleVersion > 0) incomplete += 1;
    const ageMs = nowMs - updatedAt;
    oldestAgeMs = Math.max(oldestAgeMs, ageMs);
    if (ageMs < -MINUTE_MS || ageMs > maxAgeMs) stale += 1;
  }
  const registries = ['trendlines', 'volumeZones', 'indicatorSignals'];
  let incompleteSweeps = 0;
  for (const key of registries) {
    if (!Array.isArray(payload[key]) || payload[key].length > 1000)
      return degraded(`Scanner ${key} coverage is missing or exceeds the bound.`);
    incompleteSweeps += payload[key].filter(
      (row) =>
        !row.readable ||
        !isCount(row.missing) ||
        row.missing > 0 ||
        !isCount(row.symbols) ||
        row.symbols === 0 ||
        !Number.isFinite(Date.parse(row.sweptAt)) ||
        nowMs - Date.parse(row.sweptAt) > maxAgeMs ||
        Date.parse(row.sweptAt) > nowMs + MINUTE_MS,
    ).length;
  }
  const detail =
    `${rows.length} intervals; ${incomplete} below 95% settled coverage or old version; ` +
    `${stale} stale intervals; ${incompleteSweeps} incomplete indicator sweeps; oldest update ${Math.round(oldestAgeMs / HOUR_MS)}h.`;
  return incomplete || stale || incompleteSweeps ? degraded(detail) : healthy(detail);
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
  for (const row of payload.coverage) {
    if (
      !numericCount(row.unchecked) ||
      !numericCount(row.series) ||
      (row.sweep_age_seconds !== null && !numericCount(row.sweep_age_seconds))
    )
      return degraded('Data-quality sweep ages or counts are invalid.');
    if (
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
  const quoteStale =
    quotes?.enabled !== true ||
    !Number.isFinite(quotes.lastCompletedAt) ||
    !Number.isFinite(quotes.sentinelCadenceMs) ||
    quotes.sentinelCadenceMs <= 0 ||
    nowMs - quotes.lastCompletedAt > Math.max(15 * MINUTE_MS, quotes.sentinelCadenceMs * 3) ||
    quotes.lastCompletedAt > nowMs + MINUTE_MS ||
    !quotes.latestBatch ||
    !isCount(quotes.latestBatch.checked) ||
    quotes.latestBatch.checked === 0 ||
    !isCount(quotes.latestBatch.mismatched) ||
    !isCount(quotes.latestBatch.unavailable) ||
    quotes.latestBatch.mismatched > 0 ||
    quotes.latestBatch.unavailable > 0;
  const detail =
    `${due} due jobs; ${unchecked} unchecked; ${overdue} interval sweeps outside policy; ` +
    `scanner auditor ${scannerStale ? 'stale' : 'current'}; quote auditor ${quoteStale ? 'disabled, stale, or failing' : 'current'}.`;
  return overdue || scannerStale || quoteStale ? degraded(detail) : healthy(detail);
}

export function assessQualityIssues(payload) {
  if (!Array.isArray(payload?.issues) || payload.issues.length > 200)
    return degraded('Data-quality issue inventory is invalid.');
  return payload.issues.length
    ? degraded(
        `${payload.issues.length}${payload.issues.length === 200 ? '+' : ''} open data-quality issue(s). See the private data-quality API for details.`,
      )
    : healthy('No open data-quality issues.');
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
      'Open data-quality issues',
      'data-quality',
      qualityOrigin,
      '/issues?status=open',
      assessQualityIssues,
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
