import { ArrowLeft } from 'lucide-react';

import styles from '../scanner.module.css';

export function ScannerHeader() {
  return (
    <header className={styles.topbar}>
      <div className={styles.brandLockup}>
        <span className={styles.brandMark} aria-hidden="true">
          P
        </span>
        <div>
          <strong>ProCharting</strong>
          <span>Screener</span>
        </div>
      </div>
      <a className={styles.backLink} href="/" aria-label="Back to chart">
        <ArrowLeft size={16} />
        <span>Back to chart</span>
      </a>
    </header>
  );
}
