import type { ScannerLocalSeriesCoverage } from '@/lib/scanner';

import styles from '../scanner.module.css';

interface ScannerNoticesProps {
  exportError: string;
  /** Absent when no condition in this scan was rebuilt per request. */
  localSeries?: ScannerLocalSeriesCoverage;
  warnings: string[];
}

/** Coverage totals can combine history gaps and capped scans; each warning owns its counts. */
const TRUNCATION_WARNING = /^These conditions were evaluated on the /;

export function ScannerNotices({ exportError, localSeries, warnings }: ScannerNoticesProps) {
  const incomplete = localSeries !== undefined && !localSeries.complete;
  const uniqueWarnings = [...new Set(warnings)];
  const truncationWarnings = uniqueWarnings.filter((warning) => TRUNCATION_WARNING.test(warning));
  const truncated = truncationWarnings.length > 0;
  const informational = uniqueWarnings.filter((warning) => !TRUNCATION_WARNING.test(warning));

  return (
    <>
      {truncated && (
        <div className={styles.warning} role="status">
          <strong>Partial search</strong>
          {truncationWarnings.map((warning) => (
            <span key={warning}>{warning}</span>
          ))}
        </div>
      )}

      {incomplete && !truncated && informational.length === 0 && (
        <div className={styles.warning} role="status">
          <strong>Incomplete results</strong>
          <span>Some conditions could not be evaluated for every candidate.</span>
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
