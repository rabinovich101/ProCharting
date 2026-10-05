import { createHash } from 'node:crypto';

import serviceRegistry from '../../../../../services/observability/service-registry.json' with { type: 'json' };
import { redactText, redactValue } from '../../../../../services/observability/src/redaction.mjs';

import type { HealthSnapshot } from '../types/health';
import type { HealthQuery } from './health-query';

const COLLECTOR_TIMEOUT_MS = 12_000;
const MAX_SNAPSHOT_BYTES = 2 * 1024 * 1024;
const PROBE_TIMEOUT_MS = 3_000;

type HealthService = HealthSnapshot['services'][number];
type HealthEnvironment = Record<string, string | undefined>;

/** Derived only on the server; the admin password never travels to the collector. */
export function getObservabilityToken(environment: HealthEnvironment): string | null {
  const explicitToken = environment.OBSERVABILITY_TOKEN?.trim();
  if (explicitToken) return explicitToken;
  const password = environment.PROCHARTS_ADMIN_PASSWORD?.trim();
  return password
    ? createHash('sha256').update(`procharts-observability:${password}`).digest('hex')
    : null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isBoundedText(value: unknown, maximum = 16_384): value is string {
  return typeof value === 'string' && value.length <= maximum;
}

function isTimestamp(value: unknown): value is string {
  return isBoundedText(value, 64) && Number.isFinite(Date.parse(value));
}

function isNonnegativeNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

function isHealthStatus(value: unknown): boolean {
  return ['healthy', 'degraded', 'unavailable', 'unconfigured'].includes(String(value));
}

/** Reject incompatible responses rather than rendering partial or invented health results. */
export function isHealthSnapshot(value: unknown): value is HealthSnapshot {
  if (
    !isRecord(value) ||
    !isBoundedText(value.checkedAt) ||
    !Number.isFinite(Date.parse(value.checkedAt))
  )
    return false;
  if (!Array.isArray(value.services) || value.services.length > 100 || !isRecord(value.logs))
    return false;
  const servicesAreValid = value.services.every(
    (service: unknown) =>
      isRecord(service) &&
      isBoundedText(service.id, 64) &&
      /^[a-z][a-z0-9-]*$/.test(service.id) &&
      isBoundedText(service.name, 160) &&
      isBoundedText(service.description) &&
      ['healthy', 'degraded', 'unavailable', 'unconfigured'].includes(String(service.status)) &&
      isBoundedText(service.detail) &&
      (service.latencyMs === undefined ||
        (typeof service.latencyMs === 'number' &&
          Number.isFinite(service.latencyMs) &&
          service.latencyMs >= 0)) &&
      (service.uptimeSeconds === undefined ||
        (typeof service.uptimeSeconds === 'number' &&
          Number.isFinite(service.uptimeSeconds) &&
          service.uptimeSeconds >= 0)),
  );
  const logs = value.logs;
  const archive = logs.archive;
  return (
    servicesAreValid &&
    (value.alerts === undefined ||
      (isRecord(value.alerts) &&
        ['healthy', 'degraded', 'unconfigured'].includes(String(value.alerts.status)) &&
        isBoundedText(value.alerts.detail))) &&
    (value.incidents === undefined ||
      (Array.isArray(value.incidents) &&
        value.incidents.length <= 200 &&
        value.incidents.every(
          (incident: unknown) =>
            isRecord(incident) &&
            isBoundedText(incident.id, 256) &&
            isBoundedText(incident.checkId, 100) &&
            isBoundedText(incident.service, 64) &&
            isBoundedText(incident.name, 160) &&
            isBoundedText(incident.detail) &&
            ['pending', 'open', 'resolved'].includes(String(incident.status)) &&
            isNonnegativeNumber(incident.consecutiveFailures) &&
            isNonnegativeNumber(incident.consecutiveSuccesses) &&
            isTimestamp(incident.firstFailedAt) &&
            isTimestamp(incident.updatedAt) &&
            (incident.openedAt === null || isTimestamp(incident.openedAt)) &&
            (incident.resolvedAt === null || isTimestamp(incident.resolvedAt)),
        ))) &&
    (value.checks === undefined ||
      (Array.isArray(value.checks) &&
        value.checks.length <= 100 &&
        value.checks.every(
          (check: unknown) =>
            isRecord(check) &&
            isBoundedText(check.id, 100) &&
            isBoundedText(check.name, 160) &&
            isBoundedText(check.service, 64) &&
            isHealthStatus(check.status) &&
            isBoundedText(check.detail) &&
            isTimestamp(check.checkedAt) &&
            (check.latencyMs === undefined || isNonnegativeNumber(check.latencyMs)),
        ))) &&
    (value.collection === undefined ||
      (isRecord(value.collection) &&
        ['fresh', 'stale'].includes(String(value.collection.status)) &&
        (value.collection.lastSuccessAt === undefined ||
          isTimestamp(value.collection.lastSuccessAt)) &&
        (value.collection.detail === undefined || isBoundedText(value.collection.detail)))) &&
    Array.isArray(logs.entries) &&
    logs.entries.length <= 500 &&
    logs.entries.every(
      (entry: unknown) =>
        isRecord(entry) &&
        isBoundedText(entry.id, 256) &&
        isBoundedText(entry.timestamp, 64) &&
        Number.isFinite(Date.parse(entry.timestamp)) &&
        isBoundedText(entry.service, 64) &&
        isBoundedText(entry.message) &&
        (entry.instance === undefined || isBoundedText(entry.instance, 256)) &&
        (entry.context === undefined || isRecord(entry.context)) &&
        ['debug', 'info', 'warn', 'error', 'unknown'].includes(String(entry.level)),
    ) &&
    Array.isArray(logs.sources) &&
    logs.sources.length <= 100 &&
    logs.sources.every(
      (source: unknown) =>
        isRecord(source) &&
        isBoundedText(source.service, 64) &&
        ['available', 'partial', 'stale', 'unavailable', 'unconfigured'].includes(
          String(source.status),
        ) &&
        (source.detail === undefined || isBoundedText(source.detail)) &&
        (source.failures === undefined ||
          (Array.isArray(source.failures) &&
            source.failures.length <= 20 &&
            source.failures.every((failure: unknown) => isBoundedText(failure)))),
    ) &&
    typeof logs.limit === 'number' &&
    Number.isInteger(logs.limit) &&
    logs.limit > 0 &&
    logs.limit <= 500 &&
    typeof logs.truncated === 'boolean' &&
    isBoundedText(logs.retention) &&
    (archive === undefined ||
      (isRecord(archive) &&
        typeof archive.enabled === 'boolean' &&
        typeof archive.trimmed === 'boolean' &&
        (archive.limitsPerService === undefined || typeof archive.limitsPerService === 'boolean') &&
        ['entryCount', 'byteLimit', 'entryLimit', 'retentionHours'].every((key) =>
          isNonnegativeNumber(archive[key]),
        ) &&
        ['oldestAt', 'newestAt', 'lastCollectedAt'].every(
          (key) => archive[key] === undefined || archive[key] === null || isTimestamp(archive[key]),
        )))
  );
}

async function readBoundedSnapshot(response: Response): Promise<unknown> {
  if (!response.body) throw new Error('empty collector response');
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let bytes = 0;
  let body = '';
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      bytes += chunk.value.byteLength;
      if (bytes > MAX_SNAPSHOT_BYTES) throw new Error('collector response exceeded limit');
      body += decoder.decode(chunk.value, { stream: true });
    }
    return JSON.parse(body + decoder.decode());
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

async function probeService(
  service: Pick<HealthService, 'id' | 'name' | 'description'>,
  baseUrl: string | undefined,
  fetcher: typeof fetch,
  path = '/health',
): Promise<HealthService> {
  if (!baseUrl?.trim())
    return { ...service, status: 'unconfigured', detail: 'Service endpoint is not configured.' };
  const startedAt = performance.now();
  try {
    const response = await fetcher(`${baseUrl.replace(/\/+$/, '')}${path}`, {
      cache: 'no-store',
      redirect: 'error',
      signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
    });
    await response.body?.cancel();
    return {
      ...service,
      status: response.ok ? 'healthy' : 'unavailable',
      detail: response.ok
        ? 'Service health probe passed.'
        : `Health probe returned HTTP ${response.status}.`,
      latencyMs: Math.round(performance.now() - startedAt),
    };
  } catch {
    return {
      ...service,
      status: 'unavailable',
      detail: 'Health probe failed or exceeded 3 seconds.',
      latencyMs: Math.round(performance.now() - startedAt),
    };
  }
}

async function createFallbackSnapshot(
  environment: HealthEnvironment,
  fetcher: typeof fetch,
  reason: string,
): Promise<HealthSnapshot> {
  const dependencies: Record<string, string | undefined> = {
    'market-data': environment.MARKET_DATA_URL,
    scanner: environment.SCANNER_URL,
    'data-quality': environment.DATA_QUALITY_URL,
  };
  const services = await Promise.all(
    serviceRegistry.map(async ({ id, name, description }): Promise<HealthService> => {
      const service = { id, name, description };
      if (id === 'app') {
        return {
          ...service,
          status: 'degraded',
          detail: 'This process is responding. Dependency and functional checks are unavailable.',
          uptimeSeconds: Math.round(process.uptime()),
        };
      }
      if (id in dependencies) return probeService(service, dependencies[id], fetcher);
      return {
        ...service,
        status: environment.OBSERVABILITY_URL ? 'unavailable' : 'unconfigured',
        detail:
          id === 'observability' ? reason : 'Collector unavailable; service state is not known.',
      };
    }),
  );
  return {
    checkedAt: new Date().toISOString(),
    services,
    checks: [],
    collection: { status: 'stale', detail: reason },
    logs: {
      entries: [],
      sources: services.map(({ id }) => ({
        service: id,
        status: environment.OBSERVABILITY_URL
          ? ('unavailable' as const)
          : ('unconfigured' as const),
        detail: reason,
      })),
      limit: 500,
      truncated: false,
      retention:
        'The collector cannot be reached. Previously displayed entries may be stale; archive availability is unverified.',
    },
  };
}

/** Probes remain usable when the optional log collector is missing or unreachable. */
export async function getHealthSnapshot(
  query: HealthQuery,
  environment: HealthEnvironment = process.env,
  fetcher: typeof fetch = fetch,
  signal?: AbortSignal,
): Promise<HealthSnapshot> {
  const baseUrl = environment.OBSERVABILITY_URL?.trim();
  const token = getObservabilityToken(environment);
  if (!baseUrl || !token) {
    return createFallbackSnapshot(
      environment,
      fetcher,
      'Log collector is not configured for this deployment.',
    );
  }
  try {
    const target = new URL('/snapshot', baseUrl);
    target.search = new URLSearchParams({ ...query, schema: '2' }).toString();
    const response = await fetcher(target, {
      cache: 'no-store',
      redirect: 'error',
      headers: { 'x-procharts-observability-token': token },
      signal: signal
        ? AbortSignal.any([signal, AbortSignal.timeout(COLLECTOR_TIMEOUT_MS)])
        : AbortSignal.timeout(COLLECTOR_TIMEOUT_MS),
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error('collector unavailable');
    }
    const snapshot = await readBoundedSnapshot(response);
    if (!isHealthSnapshot(snapshot)) throw new Error('invalid collector snapshot');
    return {
      ...snapshot,
      logs: {
        ...snapshot.logs,
        entries: snapshot.logs.entries.map((entry) => ({
          ...entry,
          message: redactText(entry.message),
          ...(entry.instance ? { instance: redactText(entry.instance) } : {}),
          ...(entry.context ? { context: redactValue(entry.context) } : {}),
        })),
      },
    };
  } catch {
    signal?.throwIfAborted();
    return createFallbackSnapshot(
      environment,
      fetcher,
      'Log collector did not return a valid snapshot. Check the collector service and connection.',
    );
  }
}
