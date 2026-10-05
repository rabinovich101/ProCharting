import Link from 'next/link';

import type { HealthLogSource, HealthService, HealthStatus } from '../types/health';

const STATUS_TONES: Record<HealthStatus, string | undefined> = {
  healthy: 'good',
  degraded: 'warn',
  unavailable: 'danger',
  unconfigured: undefined,
};

function capitalize(value: string) {
  return value.charAt(0).toUpperCase() + value.slice(1);
}

export function HealthServiceCards({
  services,
  sources,
  selectedService,
}: {
  services: HealthService[];
  sources: HealthLogSource[];
  selectedService?: string;
}) {
  const logSources = new Map(sources.map((source) => [source.service, source]));

  return (
    <ul className="pc-health-grid">
      {services.map((service) => (
        <li key={service.id}>
          <Link
            aria-current={selectedService === service.id ? 'page' : undefined}
            className="pc-health-card"
            href={`/admin/health/${encodeURIComponent(service.id)}`}
          >
            <div className="pc-health-card-head">
              <h3>{service.name}</h3>
              <span className="pc-health-pill" data-tone={STATUS_TONES[service.status]}>
                {capitalize(service.status)}
              </span>
            </div>
            <p>{service.description}</p>
            <p>{service.detail}</p>
            <dl>
              <div>
                <dt>Collection</dt>
                <dd>
                  {service.latencyMs === undefined ? '—' : `${Math.round(service.latencyMs)} ms`}
                </dd>
              </div>
              <div>
                <dt>Logs</dt>
                <dd>{capitalize(logSources.get(service.id)?.status ?? 'unconfigured')}</dd>
              </div>
              {service.uptimeSeconds === undefined ? null : (
                <div>
                  <dt>Uptime</dt>
                  <dd>{Math.floor(service.uptimeSeconds / 60)} min</dd>
                </div>
              )}
            </dl>
          </Link>
        </li>
      ))}
    </ul>
  );
}
