import type { ReactNode } from 'react';

import labStyles from '@/features/strategy/components/StrategyLab.module.css';
import styles from '../backtester.module.css';

export function EmptyState({
  title,
  body,
  action,
}: {
  title: string;
  body: string;
  action?: ReactNode;
}) {
  return (
    <div className={`${labStyles.emptyState} ${styles.emptyState}`}>
      <div className={styles.emptyCard}>
        <strong>{title}</strong>
        <span>{body}</span>
        {action}
      </div>
    </div>
  );
}
