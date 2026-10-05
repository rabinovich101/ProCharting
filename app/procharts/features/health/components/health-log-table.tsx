import type { HealthLogEntry, HealthLogLevel } from '../types/health';

const LEVEL_TONES: Record<HealthLogLevel, string | undefined> = {
  debug: undefined,
  info: 'info',
  warn: 'warn',
  error: 'danger',
  unknown: undefined,
};

export function formatHealthTimestamp(timestamp: string) {
  const date = new Date(timestamp);
  return Number.isNaN(date.getTime())
    ? 'Unknown time'
    : date.toISOString().slice(0, 19).replace('T', ' ');
}

export function HealthLogTable({ entries }: { entries: HealthLogEntry[] }) {
  return (
    <div className="pc-health-table-scroll" tabIndex={0} aria-label="Project log entries">
      <table className="pc-health-table">
        <thead>
          <tr>
            <th scope="col">Time (UTC)</th>
            <th scope="col">Level</th>
            <th scope="col">Service</th>
            <th scope="col">Message &amp; context</th>
          </tr>
        </thead>
        <tbody>
          {entries.map((entry) => (
            <tr key={entry.id}>
              <td>
                <time dateTime={entry.timestamp}>{formatHealthTimestamp(entry.timestamp)}</time>
              </td>
              <td>
                <span className="pc-health-pill" data-tone={LEVEL_TONES[entry.level]}>
                  {entry.level}
                </span>
              </td>
              <td>
                <span className="pc-health-service-name">{entry.service}</span>
              </td>
              <td>
                <details className="pc-health-entry">
                  <summary>{entry.message}</summary>
                  <pre>
                    {JSON.stringify(
                      { id: entry.id, instance: entry.instance, ...entry.context },
                      null,
                      2,
                    )}
                  </pre>
                </details>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
