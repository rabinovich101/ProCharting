import { ArrowLeft } from 'lucide-react';

import styles from '../scanner.module.css';

export function ScannerHeader() {
  return (
    <header className={styles.topbar}>
      <div className={styles.brandLockup}>
        <span className={styles.brandLogoFrame} aria-hidden="true">
          <img
            className={styles.brandLogo}
            src="/procharts_logo_transparent_vector.svg"
            alt=""
            draggable={false}
          />
        </span>
        <div>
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
