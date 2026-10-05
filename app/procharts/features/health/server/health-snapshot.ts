import { createHash } from 'node:crypto';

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
  return (
    servicesAreValid &&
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
        ['available', 'unavailable', 'unconfigured'].includes(String(source.status)) &&
        (source.detail === undefined || isBoundedText(source.detail)),
    ) &&
    typeof logs.limit === 'number' &&
    Number.isInteger(logs.limit) &&
    logs.limit > 0 &&
    logs.limit <= 500 &&
    typeof logs.truncated === 'boolean' &&
    isBoundedText(logs.retention)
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
  const services = await Promise.all([
    Promise.resolve<HealthService>({
      id: 'app',
      name: 'Web app',
      description: 'Next.js product and API',
      status: 'healthy',
      detail: 'This process is serving the admin request. Dependency readiness is separate.',
      uptimeSeconds: Math.round(process.uptime()),
    }),
    probeService(
      { id: 'market-data', name: 'Market data', description: 'Candle lake and backtest workers' },
      environment.MARKET_DATA_URL,
      fetcher,
    ),
    probeService(
      { id: 'scanner', name: 'Scanner', description: 'Stock and index scanning engine' },
      environment.SCANNER_URL,
      fetcher,
    ),
    probeService(
      { id: 'data-quality', name: 'Data quality', description: 'Market data audits and repairs' },
      environment.DATA_QUALITY_URL,
      fetcher,
    ),
  ]);
  for (const [id, name, description] of [
    ['python-runner', 'Python runner', 'Sandboxed strategy compiler'],
    ['supabase-postgres', 'PostgreSQL', 'Account and market data storage'],
    ['supabase-auth', 'Supabase Auth', 'Account authentication'],
    ['redis', 'Redis', 'Shared cache and admission limits'],
    ['caddy', 'Caddy', 'Application reverse proxy'],
    ['cloudflared', 'Cloudflare Tunnel', 'Public traffic tunnel'],
  ]) {
    services.push({
      id,
      name,
      description,
      status: 'unconfigured',
      detail: 'Connect the observability collector to inspect this service.',
    });
  }
  services.push({
    id: 'observability',
    name: 'Log collector',
    description: 'Private service health and runtime logs',
    status: environment.OBSERVABILITY_URL ? 'unavailable' : 'unconfigured',
    detail: reason,
  });
  return {
    checkedAt: new Date().toISOString(),
    services,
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
        'Logs require the private collector. Docker rotation and host journal retention determine available history.',
    },
  };
}

/** Probes remain usable when the optional log collector is missing or unreachable. */
export async function getHealthSnapshot(
  query: HealthQuery,
  environment: HealthEnvironment = process.env,
  fetcher: typeof fetch = fetch,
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
    target.search = new URLSearchParams({ ...query }).toString();
    const response = await fetcher(target, {
      cache: 'no-store',
      redirect: 'error',
      headers: { 'x-procharts-observability-token': token },
      signal: AbortSignal.timeout(COLLECTOR_TIMEOUT_MS),
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error('collector unavailable');
    }
    const snapshot = await readBoundedSnapshot(response);
    if (!isHealthSnapshot(snapshot)) throw new Error('invalid collector snapshot');
    return snapshot;
  } catch {
    return createFallbackSnapshot(
      environment,
      fetcher,
      'Log collector did not return a valid snapshot. Check the collector service and connection.',
    );
  }
}
