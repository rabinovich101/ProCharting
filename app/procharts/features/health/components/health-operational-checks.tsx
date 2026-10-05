import type { HealthCheck, HealthIncident } from '../types/health';
import { formatHealthTimestamp } from './health-log-table';

export function HealthOperationalChecks({
  checks,
  incidents,
  selectedService,
}: {
  checks?: HealthCheck[];
  incidents?: HealthIncident[];
  selectedService?: string;
}) {
  const visibleChecks = checks?.filter(
    (check) => !selectedService || check.service === selectedService,
  );
  const visibleIncidents = incidents?.filter(
    (incident) => !selectedService || incident.service === selectedService,
  );
  return (
    <>
      <section className="pc-health-logger" aria-labelledby="health-checks-title">
        <header className="pc-health-heading">
          <div>
            <h2 id="health-checks-title">Operational checks</h2>
            <p>Readiness, sampled operations, data freshness, workers, and host capacity.</p>
          </div>
        </header>
        {visibleChecks?.length ? (
          <div
            className="pc-health-table-scroll"
            tabIndex={0}
            aria-label="Operational check results"
          >
            <table className="pc-health-table">
              <thead>
                <tr>
                  <th scope="col">Check</th>
                  <th scope="col">Service</th>
                  <th scope="col">Result</th>
                  <th scope="col">Details</th>
                  <th scope="col">Checked (UTC)</th>
                </tr>
              </thead>
              <tbody>
                {visibleChecks.map((check) => (
                  <tr key={check.id}>
                    <td>{check.name}</td>
                    <td>{check.service}</td>
                    <td>
                      <span
                        className="pc-health-pill"
                        data-tone={
                          check.status === 'healthy'
                            ? 'good'
                            : check.status === 'degraded'
                              ? 'warn'
                              : check.status === 'unavailable'
                                ? 'danger'
                                : undefined
                        }
                      >
                        {check.status}
                      </span>
                    </td>
                    <td>
                      {check.detail}
                      {check.latencyMs === undefined ? null : ` · Probe ${check.latencyMs} ms`}
                    </td>
                    <td>
                      <time dateTime={check.checkedAt}>
                        {formatHealthTimestamp(check.checkedAt)}
                      </time>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="pc-health-state" role="status">
            <strong>Operational checks unavailable</strong>
            <p>
              {selectedService
                ? 'No operational checks were reported for this service.'
                : 'The collector has not reported operational checks.'}
            </p>
          </div>
        )}
      </section>
      <section className="pc-health-logger" aria-labelledby="health-incidents-title">
        <header className="pc-health-heading">
          <div>
            <h2 id="health-incidents-title">Incident history</h2>
            <p>
              Opens after 3 failed checks; resolves after 2 healthy checks. Up to 200 episodes for
              30 days.
            </p>
          </div>
        </header>
        {visibleIncidents?.length ? (
          <div
            className="pc-health-table-scroll"
            tabIndex={0}
            aria-label="Incident history entries"
          >
            <table className="pc-health-table">
              <thead>
                <tr>
                  <th scope="col">Started (UTC)</th>
                  <th scope="col">State</th>
                  <th scope="col">Service</th>
                  <th scope="col">Check and detail</th>
                  <th scope="col">Last seen (UTC)</th>
                </tr>
              </thead>
              <tbody>
                {visibleIncidents.map((incident) => (
                  <tr key={incident.id}>
                    <td>
                      <time dateTime={incident.firstFailedAt}>
                        {formatHealthTimestamp(incident.firstFailedAt)}
                      </time>
                    </td>
                    <td>
                      <span
                        className="pc-health-pill"
                        data-tone={incident.status === 'resolved' ? 'good' : 'warn'}
                      >
                        {incident.status}
                      </span>
                    </td>
                    <td>{incident.service}</td>
                    <td>
                      {incident.name}: {incident.detail}
                    </td>
                    <td>
                      <time dateTime={incident.updatedAt}>
                        {formatHealthTimestamp(incident.updatedAt)}
                      </time>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="pc-health-state" role="status">
            <strong>{incidents ? 'No retained incidents' : 'Incident history unavailable'}</strong>
            <p>
              {incidents
                ? 'No episodes were retained for the selected service and collection period.'
                : 'The collector has not reported incident history.'}
            </p>
          </div>
        )}
      </section>
    </>
  );
}
