import styles from '../scanner.module.css';

interface ScannerNoticesProps {
  exportError: string;
  warnings: string[];
}

export function ScannerNotices({ exportError, warnings }: ScannerNoticesProps) {
  return (
    <>
      {warnings.length > 0 && (
        <div className={styles.warning} role="status">
          {warnings.join(' ')}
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
