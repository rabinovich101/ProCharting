import type { ScannerLocalSeriesCoverage } from '@/lib/scanner';

import styles from '../scanner.module.css';

interface ScannerNoticesProps {
  exportError: string;
  /** Absent when no condition in this scan was rebuilt per request. */
  localSeries?: ScannerLocalSeriesCoverage;
  warnings: string[];
}

/**
 * The engine's truncation warning, recognised so it can be rendered from the typed coverage instead
 * of as prose. The numbers in `localSeries` are the same ones the message was built from, so showing
 * both would say it twice; matching on the stable half of the sentence keeps the two in step without
 * the service having to tag its warnings.
 */
const TRUNCATION_WARNING = /^These conditions were evaluated on the /;

export function ScannerNotices({ exportError, localSeries, warnings }: ScannerNoticesProps) {
  const incomplete = localSeries !== undefined && !localSeries.complete;
  // Everything else the engine reports -- stale fundamentals, an unmaintained timeframe, a provider
  // outage. These used to be `join(' ')`-ed into one amber bar with the truncation notice, which
  // read as a single undifferentiated complaint and buried the one that changes what the results
  // mean.
  const informational = warnings.filter((warning) => !TRUNCATION_WARNING.test(warning));

  return (
    <>
      {incomplete && (
        <div className={styles.warning} role="status">
          <strong>Partial search</strong>
          <span>
            These conditions were evaluated on the {localSeries.evaluated.toLocaleString()} most-traded
            of {localSeries.candidates.toLocaleString()} candidates, so matches in the remaining{' '}
            {(localSeries.candidates - localSeries.evaluated).toLocaleString()} are not shown. Narrow
            the other filters to cover the rest.
          </span>
        </div>
      )}

      {informational.length > 0 && (
        <div className={styles.notice} role="status">
          {informational.map((warning) => (
            <span key={warning}>{warning}</span>
          ))}
        </div>
      )}

      {exportError && (
        <div className={styles.exportError} role="alert">
          <strong>Export unavailable</strong>
          <span>{exportError}</span>
        </div>
      )}
    </>
  );
}
