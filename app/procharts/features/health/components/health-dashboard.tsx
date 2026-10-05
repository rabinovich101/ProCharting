'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';

import { useHealthSnapshot } from '../hooks/use-health-snapshot';
import type { HealthLogEntry, HealthLogLevel } from '../types/health';
import { HealthLogTable, formatHealthTimestamp } from './health-log-table';
import { HealthServiceCards } from './health-service-cards';
import { HealthOperationalChecks } from './health-operational-checks';

import './health-dashboard.css';

function exportHealthLogs(entries: HealthLogEntry[]) {
  const downloadUrl = URL.createObjectURL(
    new Blob([JSON.stringify(entries, null, 2)], { type: 'application/json' }),
  );
  const downloadLink = document.createElement('a');
  downloadLink.href = downloadUrl;
  downloadLink.download = `procharting-logs-${new Date().toISOString().replaceAll(':', '-')}.json`;
  downloadLink.click();
  URL.revokeObjectURL(downloadUrl);
}

export function HealthDashboard({ selectedService }: { selectedService?: string }) {
  const router = useRouter();
  const [level, setLevel] = useState<HealthLogLevel | 'all'>('all');
  const [since, setSince] = useState('15');
  const [query, setQuery] = useState('');
  const [isPaused, setIsPaused] = useState(false);
  const { snapshot, isRefreshing, hasError, hasExpiredSession, refresh } = useHealthSnapshot(
    { service: selectedService, level, since, query },
    isPaused,
  );
  const service = snapshot?.services.find((candidate) => candidate.id === selectedService);
  const services = selectedService ? (service ? [service] : []) : (snapshot?.services ?? []);
  const entries = snapshot?.logs.entries ?? [];
  const sources =
    snapshot?.logs.sources.filter(
      (source) => !selectedService || source.service === selectedService,
    ) ?? [];
  const unavailableSources = sources.filter((source) => source.status !== 'available');
  const serviceNames = new Map(snapshot?.services.map((item) => [item.id, item.name]));
  const nextPath = selectedService
    ? `/admin/health/${encodeURIComponent(selectedService)}`
    : '/admin/health';

  if (hasExpiredSession) {
    return (
      <section className="pc-health pc-health-logger">
        <div className="pc-health-state" data-tone="warn" role="alert">
          <strong>Admin session expired</strong>
          <p>Sign in again to view service health and logs.</p>
          <Link className="pc-health-control" href={`/admin?next=${encodeURIComponent(nextPath)}`}>
            Sign in to admin
          </Link>
        </div>
      </section>
    );
  }

  return (
    <div className="pc-health">
      <header className="pc-health-heading">
        <div>
          <h1>{service ? `${service.name} health` : 'Service health'}</h1>
          <p>Service checks and recent project logs. Select a service to investigate.</p>
        </div>
        <div className="pc-health-actions">
          <Link className="pc-health-control" href="/admin/health/tokens">
            API tokens
          </Link>
          {selectedService ? (
            <Link className="pc-health-control" href="/admin/health">
              All services
            </Link>
          ) : null}
        </div>
      </header>

      <section aria-labelledby="health-services-title">
        <div className="pc-health-heading">
          <div>
            <h2 id="health-services-title">{service ? service.name : 'Services'}</h2>
            {snapshot ? (
              <p>
                {services.filter((item) => item.status === 'healthy').length} healthy ·{' '}
                {services.filter((item) => item.status === 'degraded').length} degraded ·{' '}
                {services.filter((item) => item.status === 'unavailable').length} unavailable
                {' · '}
                {services.filter((item) => item.status === 'unconfigured').length} unconfigured
              </p>
            ) : null}
          </div>
          <div className="pc-health-actions">
            <span className="pc-health-pill" data-tone={isPaused ? undefined : 'good'}>
              {isPaused ? 'Paused' : 'Live · every 10s'}
            </span>
            <button
              aria-pressed={isPaused}
              className="pc-health-control"
              onClick={() => setIsPaused((previous) => !previous)}
              type="button"
            >
              {isPaused ? 'Resume' : 'Pause'}
            </button>
            <button
              className="pc-health-control"
              disabled={isRefreshing}
              onClick={refresh}
              type="button"
            >
              {isRefreshing ? 'Refreshing…' : 'Refresh'}
            </button>
          </div>
        </div>
        {hasError ? (
          <div className="pc-health-state" data-tone="danger" role="alert">
            <strong>Could not refresh health data</strong>
            <p>
              {snapshot?.collection?.status === 'stale'
                ? (snapshot.collection.detail ??
                  'Collection is stale; displayed logs may be from the last successful read.')
                : snapshot
                  ? 'The previous result is still shown. '
                  : ''}{' '}
              Select Refresh to try again.
            </p>
            {snapshot?.collection?.lastSuccessAt ? (
              <p>
                Last successful collection:{' '}
                {formatHealthTimestamp(snapshot.collection.lastSuccessAt)} UTC.
              </p>
            ) : null}
          </div>
        ) : null}
        {!snapshot && !hasError ? (
          <div className="pc-health-state" role="status">
            <strong>Checking services</strong>
            <p>Loading health checks and recent logs.</p>
          </div>
        ) : null}
        {snapshot && selectedService && !service ? (
          <div className="pc-health-state" role="status">
            <strong>Service not found</strong>
            <p>This service is not in the current deployment. Return to All services.</p>
          </div>
        ) : null}
        {snapshot ? (
          <HealthServiceCards
            selectedService={selectedService}
            services={services}
            sources={snapshot.logs.sources}
          />
        ) : null}
      </section>

      {snapshot ? (
        <HealthOperationalChecks
          checks={snapshot.checks}
          incidents={snapshot.incidents}
          selectedService={selectedService}
        />
      ) : null}
      {snapshot?.alerts ? (
        <p role="status">
          Incident notifications: {snapshot.alerts.status}. {snapshot.alerts.detail}
        </p>
      ) : null}

      <section className="pc-health-logger" aria-labelledby="health-logger-title">
        <header className="pc-health-heading">
          <div>
            <h2 id="health-logger-title">{service ? `${service.name} logs` : 'Project logs'}</h2>
            <p>Recent entries from the services running this project.</p>
          </div>
          <button
            className="pc-health-control"
            disabled={entries.length === 0 || isRefreshing}
            onClick={() => exportHealthLogs(entries)}
            type="button"
          >
            Export visible logs
          </button>
        </header>
        <div className="pc-health-filters">
          <label>
            Service
            <select
              className="pc-health-control"
              onChange={(event) =>
                router.push(
                  event.target.value
                    ? `/admin/health/${encodeURIComponent(event.target.value)}`
                    : '/admin/health',
                )
              }
              value={selectedService ?? ''}
            >
              <option value="">All services</option>
              {selectedService && !service ? (
                <option value={selectedService}>{selectedService}</option>
              ) : null}
              {snapshot?.services.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.name}
                </option>
              ))}
            </select>
          </label>
          <label>
            Level
            <select
              className="pc-health-control"
              onChange={(event) => setLevel(event.target.value as HealthLogLevel | 'all')}
              value={level}
            >
              <option value="all">All levels</option>
              <option value="error">Error</option>
              <option value="warn">Warning</option>
              <option value="info">Info</option>
              <option value="debug">Debug</option>
              <option value="unknown">Unknown</option>
            </select>
          </label>
          <label>
            Time range
            <select
              className="pc-health-control"
              onChange={(event) => setSince(event.target.value)}
              value={since}
            >
              <option value="15">Last 15 minutes</option>
              <option value="60">Last hour</option>
              <option value="360">Last 6 hours</option>
              <option value="1440">Last 24 hours</option>
            </select>
          </label>
          <label>
            Search logs
            <input
              className="pc-health-control"
              maxLength={200}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Message or context"
              type="search"
              value={query}
            />
          </label>
        </div>
        <div className="pc-health-log-summary" aria-live="polite">
          <span>
            {entries.length} entries · newest first
            {snapshot ? ` · up to ${snapshot.logs.limit} entries` : ''}
            {snapshot?.logs.truncated
              ? ' · result or source history limited; review retention'
              : ''}
          </span>
          <span>
            {isRefreshing ? 'Updating…' : snapshot ? 'Updated ' : 'Waiting for logs'}
            {!isRefreshing && snapshot ? (
              <time dateTime={snapshot.checkedAt}>
                {formatHealthTimestamp(snapshot.checkedAt)} UTC
              </time>
            ) : null}
          </span>
        </div>
        {entries.length > 0 ? (
          <HealthLogTable entries={entries} />
        ) : snapshot ? (
          <div className="pc-health-state" role="status">
            <strong>No matching logs</strong>
            <p>Try a wider time range or change the filters. Check source availability below.</p>
          </div>
        ) : null}
        {snapshot ? (
          <details
            className="pc-health-sources"
            open={unavailableSources?.length ? true : undefined}
          >
            <summary>
              Log sources and retention
              {unavailableSources.length ? ` · ${unavailableSources.length} incomplete` : ''}
            </summary>
            <p>{snapshot.logs.retention}</p>
            {snapshot.logs.archive ? (
              <p>
                Archive {snapshot.logs.archive.enabled ? 'enabled' : 'disabled'} ·{' '}
                {snapshot.logs.archive.entryCount} retained entries across all services ·
                {` ${snapshot.logs.archive.entryLimit} entries / ${Math.round(snapshot.logs.archive.byteLimit / 1024)} KiB maximum${snapshot.logs.archive.limitsPerService ? ' per service' : ''} · ${snapshot.logs.archive.retentionHours} hours`}
                {snapshot.logs.archive.trimmed
                  ? ' · Older entries were removed by retention limits.'
                  : ''}
                {snapshot.logs.archive.oldestAt
                  ? ` · Oldest ${formatHealthTimestamp(snapshot.logs.archive.oldestAt)} UTC`
                  : ''}
                {snapshot.logs.archive.lastCollectedAt
                  ? ` · Last collection ${formatHealthTimestamp(snapshot.logs.archive.lastCollectedAt)} UTC`
                  : ''}
              </p>
            ) : null}
            <ul>
              {sources.map((source) => (
                <li key={source.service}>
                  {serviceNames.get(source.service) ?? source.service}: {source.status}
                  {source.detail ? ` — ${source.detail}` : ''}
                  {source.failures?.length ? ` — ${source.failures.join('; ')}` : ''}
                </li>
              ))}
            </ul>
          </details>
        ) : null}
      </section>
    </div>
  );
}
