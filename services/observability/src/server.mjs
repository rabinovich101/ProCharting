import { timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';
import { collectDiagnostics } from './diagnostics.mjs';
import { createArchive } from './archive.mjs';
import { collectSnapshot, normalizeLog, parseFilters, ENTRY_LIMIT } from './snapshot.mjs';
import { SERVICE_DEFINITIONS } from './sources.mjs';

const COLLECTION_FILTERS = { service: '', level: 'all', query: '', since: 1440 };

async function readEvents(request) {
  if (!String(request.headers['content-type'] ?? '').startsWith('application/json'))
    throw Object.assign(new Error('JSON required'), { status: 415 });
  let bytes = 0;
  const chunks = [];
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    bytes += chunk.length;
    if (bytes > 65536) throw Object.assign(new Error('Event body too large'), { status: 413 });
    chunks.push(chunk);
  }
  let body;
  try {
    body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw Object.assign(new Error('Invalid JSON'), { status: 400 });
  }
  if (!Array.isArray(body?.events) || !body.events.length || body.events.length > 50)
    throw Object.assign(new Error('Expected 1 to 50 events'), { status: 400 });
  const checkedAt = new Date().toISOString();
  return body.events.map((event) => {
    if (
      !event ||
      !SERVICE_DEFINITIONS.some((service) => service.id === event.service) ||
      !['debug', 'info', 'warn', 'error'].includes(event.level) ||
      typeof event.event !== 'string' ||
      !event.event.length ||
      event.event.length > 120 ||
      (event.message !== undefined &&
        (typeof event.message !== 'string' || event.message.length > 4000)) ||
      (event.context !== undefined &&
        (!event.context || typeof event.context !== 'object' || Array.isArray(event.context))) ||
      (event.instance !== undefined &&
        (typeof event.instance !== 'string' || event.instance.length > 120)) ||
      (event.heartbeat !== undefined && typeof event.heartbeat !== 'boolean')
    )
      throw Object.assign(new Error('Invalid event'), { status: 400 });
    const timestamp = event.timestamp ?? checkedAt;
    const time = Date.parse(timestamp);
    if (!Number.isFinite(time) || time > Date.now() + 300_000 || time < Date.now() - 86400_000)
      throw Object.assign(new Error('Invalid event timestamp'), { status: 400 });
    return normalizeLog(
      JSON.stringify({
        timestamp,
        level: event.level,
        event: event.event,
        message: event.message ?? event.event,
        ...(event.context ? { context: event.context } : {}),
        ...(event.heartbeat ? { heartbeat: true } : {}),
      }),
      event.service,
      event.instance ?? 'telemetry',
      checkedAt,
    );
  });
}

export function createObservabilityServer({
  token,
  snapshot = collectSnapshot,
  archive: providedArchive,
  collectionIntervalMs = 15_000,
  diagnosticsIntervalMs = 60_000,
  background = false,
  passive = false,
  onSnapshot,
  onActivate,
}) {
  if (typeof token !== 'string' || token.length < 32)
    throw new Error('OBSERVABILITY_TOKEN must contain at least 32 characters');
  const archivePromise = providedArchive ? Promise.resolve(providedArchive) : createArchive();
  const expectedToken = Buffer.from(token);
  let active = !passive;
  let collecting;
  let latest;
  let timer;
  let lastFailure = false;
  let latestChecks;
  let checksCollectedAt = 0;
  let checking;
  async function sampleDiagnostics(dependencies) {
    if (latestChecks && Date.now() - checksCollectedAt < diagnosticsIntervalMs) return latestChecks;
    checking ??= collectDiagnostics(dependencies)
      .then((checks) => {
        latestChecks = checks;
        checksCollectedAt = Date.now();
        return checks;
      })
      .finally(() => {
        checking = null;
      });
    return checking;
  }
  let quotaStartedAt = Date.now();
  const eventCounts = new Map();

  async function collect() {
    if (collecting) return collecting;
    collecting = (async () => {
      const archive = await archivePromise;
      try {
        const result = await snapshot(COLLECTION_FILTERS, {
          entryLimit: Infinity,
          collectDiagnostics: sampleDiagnostics,
        });
        const { entries = [], ...logs } = result.logs ?? {};
        const next = { ...result, logs: { ...logs, entries: [] } };
        if (active) {
          const updates = onSnapshot ? await onSnapshot(next, archive.getState()) : {};
          Object.assign(next, updates);
          await archive.append(entries, {
            latestSnapshot: next,
            incidents: next.incidents ?? [],
            lastCollectedAt: result.checkedAt,
          });
        }
        latest = active ? next : { ...result };
        lastFailure = false;
      } catch {
        lastFailure = true;
        if (active) latest ??= archive.getState().latestSnapshot;
        if (!latest) throw new Error('Collection unavailable');
      }
      return latest;
    })().finally(() => {
      collecting = null;
    });
    return collecting;
  }

  function startBackground() {
    if (!background || timer || !active) return;
    if (!latest) void collect().catch(() => {});
    timer = setInterval(() => {
      void collect().catch(() => {});
    }, collectionIntervalMs);
    timer.unref();
  }

  async function filteredSnapshot(filters) {
    const archive = await archivePromise;
    if (active) latest ??= archive.getState().latestSnapshot;
    if (!latest) await collect();
    else if (Date.now() - Date.parse(latest.checkedAt) >= collectionIntervalMs)
      void collect().catch(() => {});
    const result = structuredClone(latest);
    const saved = archive.getState();
    const logs = active
      ? archive.query(filters, ENTRY_LIMIT)
      : {
          entries: (result.logs?.entries ?? [])
            .filter(
              (entry) =>
                (!filters.service || filters.service === entry.service) &&
                (filters.level === 'all' || filters.level === entry.level) &&
                (!filters.query || JSON.stringify(entry).toLowerCase().includes(filters.query)),
            )
            .slice(0, ENTRY_LIMIT),
          truncated: Boolean(result.logs?.truncated),
        };
    const sources = (result.logs?.sources ?? []).map((source) => ({ ...source }));
    for (const definition of SERVICE_DEFINITIONS.filter((service) => service.logical)) {
      const lastSeenAt = saved.seen[definition.id];
      const stale =
        lastSeenAt &&
        Date.now() - Date.parse(lastSeenAt) > (definition.staleMinutes ?? 15) * 60_000;
      const status = !lastSeenAt ? 'unconfigured' : stale ? 'stale' : 'available';
      const detail = !lastSeenAt
        ? 'No telemetry received; this surface is not monitored yet.'
        : `${stale ? 'Telemetry is stale.' : 'Telemetry received.'} Last event ${lastSeenAt}. This does not establish all client sessions are healthy.`;
      const source = sources.find((item) => item.service === definition.id);
      if (source) Object.assign(source, { status, detail, lastSeenAt });
      const service = result.services?.find((item) => item.id === definition.id);
      if (service)
        Object.assign(service, {
          status: !lastSeenAt ? 'unconfigured' : stale ? 'degraded' : 'healthy',
          detail,
        });
    }
    const metadata = archive.metadata();
    result.logs = {
      ...result.logs,
      ...logs,
      sources: sources.filter((source) => !filters.service || source.service === filters.service),
      limit: ENTRY_LIMIT,
      archive: metadata,
      truncated: logs.truncated || Boolean(result.logs?.truncated) || metadata.trimmed,
      retention: `${metadata.enabled ? 'Durable' : 'Memory-only'} redacted archive: up to ${metadata.retentionHours} hours, ${metadata.entryLimit} entries and ${metadata.byteLimit} bytes per service. Search runs before the ${ENTRY_LIMIT}-result limit. Source reads are bounded to 300 lines / 256 KiB per collection; events beyond those bounds may be missed.`,
    };
    const stale = lastFailure || Date.now() - Date.parse(result.checkedAt) >= collectionIntervalMs;
    result.collection = {
      status: stale ? 'stale' : 'fresh',
      lastSuccessAt: result.checkedAt,
      detail: lastFailure
        ? 'Latest collection failed; displaying the previous successful snapshot and retained archive.'
        : stale
          ? 'Refreshing the snapshot; displaying the last successful collection and retained archive.'
          : 'Snapshot collection completed.',
    };
    return result;
  }

  const json = (response, status, body) => {
    const output = structuredClone(body);
    let serialized = JSON.stringify(output);
    while (Buffer.byteLength(serialized) > 1_500_000 && output.logs?.entries?.length) {
      output.logs.entries.splice(Math.floor(output.logs.entries.length * 0.9));
      output.logs.truncated = true;
      serialized = JSON.stringify(output);
    }
    response.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
    response.end(serialized);
  };
  const server = createServer(async (request, response) => {
    // `active` lets a deployment keep an unchanged collector only while it accepts events.
    if (request.method === 'GET' && request.url === '/health')
      return json(response, 200, { status: 'ok', active });
    const url = new URL(request.url || '/', 'http://localhost');
    if (
      (url.pathname === '/snapshot' && request.method !== 'GET') ||
      (['/events', '/activate'].includes(url.pathname) && request.method !== 'POST')
    )
      return json(response, 405, { error: 'Method not allowed' });
    const providedToken = Buffer.from(
      String(request.headers['x-procharts-observability-token'] || ''),
    );
    if (
      providedToken.length !== expectedToken.length ||
      !timingSafeEqual(providedToken, expectedToken)
    )
      return json(response, 401, { error: 'Unauthorized' });
    try {
      if (url.pathname === '/activate') {
        await onActivate?.();
        active = true;
        latest = null;
        latestChecks = undefined;
        checksCollectedAt = 0;
        await collect();
        startBackground();
        return json(response, 200, { status: 'active' });
      }
      if (url.pathname === '/events') {
        if (!active) return json(response, 503, { error: 'Collector not active' });
        const events = await readEvents(request);
        if (Date.now() - quotaStartedAt >= 60_000) {
          quotaStartedAt = Date.now();
          eventCounts.clear();
        }
        const counts = new Map(eventCounts);
        for (const event of events) counts.set(event.service, (counts.get(event.service) ?? 0) + 1);
        if ([...counts.values()].some((count) => count > 200))
          return json(response, 429, { error: 'Event rate limit exceeded' });
        for (const [service, count] of counts) eventCounts.set(service, count);
        await (await archivePromise).append(events);
        return json(response, 202, { accepted: events.length });
      }
      if (url.pathname !== '/snapshot') return json(response, 404, { error: 'Not found' });
      let filters;
      try {
        filters = parseFilters(url.searchParams);
      } catch {
        return json(response, 400, { error: 'Invalid filters' });
      }
      const result = await filteredSnapshot(filters);
      if (url.searchParams.get('schema') !== '2')
        result.logs.sources = result.logs.sources.map((source) => ({
          ...source,
          completeness: source.status,
          status: ['available', 'partial'].includes(source.status) ? 'available' : 'unavailable',
        }));
      return json(response, 200, result);
    } catch (error) {
      if (error.status === 413) {
        response.setHeader('connection', 'close');
        request.resume();
      }
      return json(response, error.status ?? 503, {
        error: error.status ? error.message : 'Collector unavailable',
      });
    }
  });
  server.on('listening', startBackground);
  server.on('close', () => clearInterval(timer));
  server.requestTimeout = 15000;
  server.headersTimeout = 5000;
  server.keepAliveTimeout = 5000;
  server.maxHeadersCount = 30;
  server.maxConnections = 16;
  return server;
}
