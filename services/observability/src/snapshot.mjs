import { collectDiagnostics } from './diagnostics.mjs';
import { createHash } from 'node:crypto';
import { redactText, redactValue } from './redaction.mjs';
import {
  appHealthUrl,
  probeHttp,
  probeRedis,
  publicHealthUrl,
  serviceReadinessUrl,
} from './probes.mjs';
import {
  decodeDockerLogs,
  dockerLogLines,
  matchesService,
  readAccessLog,
  readDocker,
  readRetainedDockerLogs,
  readJournal,
  SERVICE_DEFINITIONS,
  SOURCE_LINE_LIMIT,
} from './sources.mjs';

export const ENTRY_LIMIT = 500;
const LEVELS = ['debug', 'info', 'warn', 'error', 'unknown'];
const OPTIONAL_ABSENT_DETAIL = 'Optional component is not deployed on this host.';

export function parseFilters(parameters) {
  const service = parameters.get('service') || '';
  const level = parameters.get('level') || 'all';
  const query = parameters.get('query') || '';
  const since = parameters.get('since') || '60';
  if (
    (service && !SERVICE_DEFINITIONS.some((definition) => definition.id === service)) ||
    (level !== 'all' && !LEVELS.includes(level)) ||
    query.length > 200 ||
    !['15', '60', '360', '1440'].includes(since)
  )
    throw new Error('Invalid log filters');
  return { service, level, query: query.toLowerCase(), since: Number(since) };
}

function inferLevel(value, text) {
  const normalized = typeof value === 'string' ? value.toLowerCase() : '';
  if (LEVELS.includes(normalized)) return normalized;
  if (['fatal', 'critical', 'panic', 'err'].includes(normalized)) return 'error';
  if (['warning', 'wrn'].includes(normalized)) return 'warn';
  if (typeof value === 'number')
    return value >= 50 ? 'error' : value >= 40 ? 'warn' : value >= 30 ? 'info' : 'debug';
  if (/\b(ERR|ERROR|FATAL|CRITICAL|PANIC|EXCEPTION)\b/.test(text)) return 'error';
  if (/\b(WRN|WARN|WARNING)\b/.test(text)) return 'warn';
  if (/\b(error|fatal|critical|exception|failed)\b/i.test(text)) return 'error';
  if (/\b(warn(?:ing)?|degraded|invalid provider candle omitted)\b/i.test(text)) return 'warn';
  if (/\b(debug|DBG)\b/i.test(text)) return 'debug';
  if (/\b(info|INF)\b/i.test(text)) return 'info';
  return 'unknown';
}

const JOURNAL_FIELDS = new Set([
  'MESSAGE',
  '__REALTIME_TIMESTAMP',
  'PRIORITY',
  '_SYSTEMD_UNIT',
  'SYSLOG_IDENTIFIER',
  '_COMM',
  '_PID',
  '_BOOT_ID',
  '__CURSOR',
]);

export function normalizeLog(line, service, instance, checkedAt, sequence = 0, stream) {
  const prefix = /^(\d{4}-\d{2}-\d{2}T\S+)\s+(.*)$/s.exec(line);
  const text = prefix ? prefix[2] : line;
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    parsed = null;
  }
  const record = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
  const journal = record && ('MESSAGE' in record || '__REALTIME_TIMESTAMP' in record);
  const safeRecord = record
    ? redactValue(
        journal
          ? Object.fromEntries(Object.entries(record).filter(([key]) => JOURNAL_FIELDS.has(key)))
          : record,
      )
    : null;
  const rawTimestamp =
    prefix?.[1] ??
    record?.time ??
    record?.timestamp ??
    (typeof record?.ts === 'number' ? record.ts * 1000 : null) ??
    (record?.__REALTIME_TIMESTAMP ? Number(record.__REALTIME_TIMESTAMP) / 1000 : null) ??
    checkedAt;
  const timestamp = new Date(rawTimestamp);
  const message = redactText(
    safeRecord?.message ??
      safeRecord?.msg ??
      safeRecord?.MESSAGE ??
      safeRecord?.event ??
      (safeRecord ? JSON.stringify(safeRecord) : text),
  );
  // Journald priority describes its transport; an application severity is more specific.
  let embeddedRecord;
  if (journal) {
    try {
      embeddedRecord = JSON.parse(record.MESSAGE);
    } catch {
      /* Plain journal message. */
    }
  }
  let level = inferLevel(
    record?.level ?? record?.severity ?? embeddedRecord?.level ?? embeddedRecord?.severity,
    message,
  );
  const priority = record?.PRIORITY === undefined ? null : Number(record.PRIORITY);
  if (
    level === 'unknown' &&
    priority !== null &&
    Number.isInteger(priority) &&
    priority >= 0 &&
    priority <= 7
  )
    level = priority <= 3 ? 'error' : priority === 4 ? 'warn' : priority === 7 ? 'debug' : 'info';
  const normalizedTimestamp = Number.isNaN(timestamp.getTime())
    ? checkedAt
    : timestamp.toISOString();
  const id = createHash('sha256')
    .update(`${service}:${instance}:${normalizedTimestamp}:${stream ?? ''}:${message}`)
    .update(JSON.stringify(safeRecord ?? {}))
    .digest('hex')
    .slice(0, 20);
  let context = safeRecord
    ? Object.fromEntries(
        Object.entries(safeRecord).filter(
          ([key]) =>
            ![
              'time',
              'timestamp',
              'ts',
              '__REALTIME_TIMESTAMP',
              'message',
              'msg',
              'MESSAGE',
              'level',
              'severity',
            ].includes(key),
        ),
      )
    : {};
  if (stream) context.stream = stream;
  if (JSON.stringify(context).length > 4000)
    context = {
      truncated: true,
      detail: JSON.stringify(context).slice(0, 4000),
      ...(stream ? { stream } : {}),
    };
  return {
    id,
    timestamp: normalizedTimestamp,
    service,
    instance: redactText(instance).slice(0, 120),
    level,
    message,
    ...(Object.keys(context).length ? { context } : {}),
  };
}

export function summarizeContainerHealth(containers, inspections) {
  if (!containers.length)
    return { status: 'unavailable', detail: 'No matching container is present.' };
  const running = inspections.filter((inspection) => inspection?.State?.Running);
  if (!running.length)
    return {
      status: 'unavailable',
      detail: 'The service container is stopped or cannot be inspected.',
    };
  const healthy = running.filter((inspection) => inspection.State.Health?.Status === 'healthy');
  const unhealthy = running.some((inspection) => inspection.State.Health?.Status === 'unhealthy');
  if (healthy.length === running.length && inspections.length === containers.length)
    return {
      status: 'healthy',
      detail: `${healthy.length} running instance(s) passed their readiness checks.`,
    };
  return {
    status: 'degraded',
    detail: unhealthy
      ? 'A running instance failed its readiness check.'
      : 'Process is running; readiness is starting or has no configured health check.',
  };
}

export async function collectSnapshot(filters, dependencies = {}) {
  const docker = dependencies.readDocker ?? readDocker;
  const journal = dependencies.readJournal ?? readJournal;
  const accessLog = dependencies.readAccessLog ?? readAccessLog;
  const httpProbe = dependencies.probeHttp ?? probeHttp;
  const redisProbe = dependencies.probeRedis ?? probeRedis;
  const checkedAt = new Date().toISOString();
  const since = Math.floor(Date.now() / 1000 - filters.since * 60);
  const controller = new AbortController();
  dependencies.signal?.addEventListener('abort', () => controller.abort(), { once: true });
  const deadline = setTimeout(() => controller.abort(), 10000);
  const publicUrl = publicHealthUrl(
    dependencies.publicOrigin ?? process.env.PROCHARTS_PUBLIC_ORIGIN,
  );
  const publicReady = publicUrl ? httpProbe(publicUrl, controller.signal) : Promise.resolve(null);
  const diagnostics = Promise.resolve()
    .then(() =>
      (dependencies.collectDiagnostics ?? collectDiagnostics)({
        ...dependencies,
        signal: controller.signal,
        checkedAt,
      }),
    )
    .catch(() => [
      {
        id: 'diagnostic-collection',
        name: 'Operational checks',
        service: 'observability',
        status: 'unavailable',
        detail: 'Operational check collection failed.',
        checkedAt,
        latencyMs: 0,
      },
    ]);
  const services = [];
  const sources = [];
  const entries = [];
  let truncated = false;
  let containers = [];
  let dockerUnavailable = false;
  try {
    const result = await docker('/containers/json?all=1', { signal: controller.signal });
    containers = JSON.parse(result.buffer.toString('utf8'));
    if (!Array.isArray(containers) || containers.length > 250)
      throw new Error('Invalid container inventory');
  } catch {
    dockerUnavailable = true;
  }

  async function collectService(definition) {
    const startedAt = Date.now();
    if (definition.logical) {
      services.push({
        id: definition.id,
        name: definition.name,
        description: definition.description,
        status: 'unconfigured',
        detail: 'No client telemetry has been received.',
        latencyMs: 0,
      });
      if (!filters.service || filters.service === definition.id)
        sources.push({
          service: definition.id,
          status: 'unconfigured',
          detail: 'No client telemetry has been received.',
        });
      return;
    }
    const matching = containers
      .filter(
        (container) => /^[a-f0-9]{64}$/.test(container.Id) && matchesService(container, definition),
      )
      .slice(0, 4);
    // Upstream Supabase moved some components to an optional compose file; absent is not down.
    const optionalAbsent = definition.optional === true && !dockerUnavailable && !matching.length;
    let health = optionalAbsent
      ? { status: 'unconfigured', detail: OPTIONAL_ABSENT_DETAIL }
      : {
          status: 'unavailable',
          detail: dockerUnavailable
            ? 'Container runtime is unavailable.'
            : 'No matching container is present.',
        };
    let available = false;
    let failedSources = 0;
    const failures = [];
    const serviceEntries = [];
    const inspections = [];
    const selected = !filters.service || filters.service === definition.id;
    for (const container of matching) {
      try {
        const result = await docker(`/containers/${container.Id}/json`, {
          signal: controller.signal,
        });
        const inspection = JSON.parse(result.buffer.toString('utf8'));
        inspections.push({ ...inspection, collectorContainerId: container.Id });
        if (selected) {
          const logs = await readRetainedDockerLogs(docker, container.Id, since, controller.signal);
          const frames = decodeDockerLogs(logs.buffer, inspection.Config?.Tty);
          const lines = dockerLogLines(frames);
          const instance = (container.Names?.[0] || container.Id.slice(0, 12)).replace(/^\//, '');
          serviceEntries.push(
            ...lines
              .slice(-SOURCE_LINE_LIMIT)
              .map(({ line, stream }, index) =>
                normalizeLog(line, definition.id, instance, checkedAt, index, stream),
              ),
          );
          truncated ||= logs.truncated || lines.length >= SOURCE_LINE_LIMIT;
          available = true;
        }
      } catch {
        failedSources += 1;
        failures.push(
          `${(container.Names?.[0] || container.Id.slice(0, 12)).replace(/^\//, '')}: inspection or logs unavailable`,
        );
      }
    }
    if (matching.length) health = summarizeContainerHealth(matching, inspections);
    // Docker's own health check wins; the registry readiness URL covers images that define none.
    const readinessUrl = serviceReadinessUrl(definition);
    if (
      readinessUrl &&
      matching.length &&
      inspections.length === matching.length &&
      inspections.every((inspection) => inspection.State?.Running && !inspection.State.Health)
    ) {
      const ready = await httpProbe(readinessUrl, controller.signal);
      health = {
        status: ready ? 'healthy' : 'degraded',
        detail: ready
          ? 'Readiness probe answered; the container defines no Docker health check.'
          : 'Process is running; its readiness probe failed.',
      };
    }
    if (definition.id === 'app') {
      const results = await Promise.all(
        matching
          .filter(
            (container) =>
              inspections.find((inspection) => inspection.collectorContainerId === container.Id)
                ?.State?.Running,
          )
          .map(async (container) => {
            const name = (container.Names?.[0] || '').replace(/^\//, '');
            const url = appHealthUrl(name);
            return url ? httpProbe(url, controller.signal) : false;
          }),
      );
      const ready = results.every(Boolean) && inspections.length === matching.length;
      if (results.length)
        health = {
          status: ready ? 'healthy' : 'degraded',
          detail: ready
            ? 'Running app instances passed their process and release health check.'
            : 'An app instance could not be inspected or did not pass its process and release health check.',
        };
    }
    if (definition.unit && !matching.length) {
      health = {
        status: 'degraded',
        detail: 'Host service readiness is not available from the container; inspect its logs.',
      };
      if (selected) {
        try {
          const result = await journal(definition.unit, since, controller.signal);
          serviceEntries.push(
            ...result.lines.map((line, index) =>
              normalizeLog(line, definition.id, definition.unit, checkedAt, index),
            ),
          );
          truncated ||= result.truncated;
          failedSources += result.unavailableDirectories ?? 0;
          available = true;
        } catch {
          failedSources += 1;
        }
      }
    }
    if (definition.accessFile && selected) {
      try {
        const result = await accessLog(definition.accessFile);
        serviceEntries.push(
          ...result.lines.map((line, index) =>
            normalizeLog(line, definition.id, 'access', checkedAt, index),
          ),
        );
        truncated ||= result.truncated;
        available = true;
      } catch {
        failedSources += 1;
      }
    }
    if (definition.id === 'caddy' || definition.id === 'cloudflared') {
      const ready = await publicReady;
      if (ready !== null)
        health = {
          status: ready ? 'healthy' : 'degraded',
          detail: ready
            ? 'Public tunnel, proxy and app health path responds; this is an end-to-end check.'
            : 'Public health path failed; this does not identify which host process is responsible.',
        };
    }
    if (definition.id === 'redis' && (dependencies.redisUrl ?? process.env.REDIS_URL)) {
      const ready = await redisProbe(
        dependencies.redisUrl ?? process.env.REDIS_URL,
        controller.signal,
      );
      health = {
        status: ready ? 'healthy' : 'unavailable',
        detail: ready
          ? 'Redis answered PING.'
          : 'Redis did not answer PING within its deadline.',
      };
    }
    if (definition.id === 'observability')
      health = {
        status: 'healthy',
        detail: 'Collector is responding; source availability is listed separately.',
      };
    const started = inspections
      .filter((inspection) => inspection.State?.Running)
      .map((inspection) => new Date(inspection.State.StartedAt).getTime())
      .filter(Number.isFinite);
    services.push({
      id: definition.id,
      name: definition.name,
      description: definition.description,
      ...health,
      latencyMs: Date.now() - startedAt,
      ...(started.length
        ? { uptimeSeconds: Math.floor((Date.now() - Math.max(...started)) / 1000) }
        : {}),
    });
    if (selected && optionalAbsent) {
      sources.push({
        service: definition.id,
        status: 'unconfigured',
        detail: OPTIONAL_ABSENT_DETAIL,
      });
    } else if (selected) {
      sources.push({
        service: definition.id,
        ...(failures.length ? { failures } : {}),
        status: available ? (failedSources ? 'partial' : 'available') : 'unavailable',
        detail: available
          ? failedSources
            ? `Partial coverage: ${failedSources} source read(s) unavailable; showing readable retained logs.`
            : 'Search covers the retained, bounded log tail.'
          : 'No readable retained log source is available.',
      });
      entries.push(
        ...serviceEntries.filter(
          (entry) =>
            Date.parse(entry.timestamp) >= since * 1000 &&
            (filters.level === 'all' || entry.level === filters.level) &&
            (!filters.query || JSON.stringify(entry).toLowerCase().includes(filters.query)),
        ),
      );
    }
  }
  let checks = [];
  try {
    for (let offset = 0; offset < SERVICE_DEFINITIONS.length; offset += 4) {
      await Promise.all(SERVICE_DEFINITIONS.slice(offset, offset + 4).map(collectService));
    }
    checks = await diagnostics;
  } finally {
    clearTimeout(deadline);
  }
  services.sort(
    (left, right) =>
      SERVICE_DEFINITIONS.findIndex((item) => item.id === left.id) -
      SERVICE_DEFINITIONS.findIndex((item) => item.id === right.id),
  );
  entries.sort((left, right) => right.timestamp.localeCompare(left.timestamp));
  return {
    checkedAt,
    services,
    checks,
    logs: {
      entries: entries.slice(0, dependencies.entryLimit ?? ENTRY_LIMIT),
      sources,
      limit: ENTRY_LIMIT,
      truncated: truncated || entries.length > (dependencies.entryLimit ?? ENTRY_LIMIT),
      retention:
        'Retained Docker logs and host journals only; up to 300 lines and 256 KiB per source, 500 displayed entries. Container replacement and host rotation can remove older logs. Search applies to this bounded tail.',
    },
  };
}
