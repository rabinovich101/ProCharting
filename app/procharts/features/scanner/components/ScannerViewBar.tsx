import { LineChart, MoreHorizontal, RotateCw, Table2 } from 'lucide-react';

import type { ScannerTableView } from '@/lib/scanner';

import { TABLE_VIEWS } from '../lib/scanner-config';
import type { ScannerExportFormat } from '../services/scanner-client-service';
import styles from '../scanner.module.css';

interface ScannerViewBarProps {
  canExport: boolean;
  exportFormat: ScannerExportFormat | null;
  exportStatusMessage: string;
  onChangeTableView: (view: ScannerTableView) => void;
  onExport: (format: ScannerExportFormat) => void;
  onRefresh: () => void;
  tableView: ScannerTableView;
  updatedAt: number;
}

export function ScannerViewBar({
  canExport,
  exportFormat,
  exportStatusMessage,
  onChangeTableView,
  onExport,
  onRefresh,
  tableView,
  updatedAt,
}: ScannerViewBarProps) {
  return (
    <div className={styles.viewBar}>
      <div className={styles.viewMode} aria-label="Result display">
        <button type="button" aria-pressed="true" aria-label="Table view">
          <Table2 size={18} />
        </button>
        <button
          type="button"
          aria-pressed={tableView === 'performance'}
          aria-label="Performance view"
          onClick={() => onChangeTableView('performance')}
        >
          <LineChart size={18} />
        </button>
      </div>
      <div className={styles.viewTabs} role="tablist" aria-label="Scanner data views">
        {TABLE_VIEWS.map((view) => (
          <button
            type="button"
            role="tab"
            aria-selected={tableView === view.id}
            key={view.id}
            onClick={() => onChangeTableView(view.id)}
          >
            {view.label}
          </button>
        ))}
      </div>
      {canExport && (
        <div className={styles.exportActions} role="group" aria-label="Export scanner results">
          <button
            className={styles.exportButton}
            type="button"
            aria-busy={exportFormat === 'csv'}
            aria-label="Export scanner results as CSV"
            disabled={exportFormat !== null}
            onClick={() => onExport('csv')}
          >
            {exportFormat === 'csv' ? 'Preparing…' : 'CSV'}
          </button>
          <button
            className={styles.exportButton}
            type="button"
            aria-busy={exportFormat === 'pdf'}
            aria-label="Export scanner results as PDF"
            disabled={exportFormat !== null}
            onClick={() => onExport('pdf')}
          >
            {exportFormat === 'pdf' ? 'Preparing…' : 'PDF'}
          </button>
        </div>
      )}
      <div className={styles.viewActions}>
        <span>
          {updatedAt
            ? `Updated ${new Date(updatedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`
            : 'Loading market data'}
        </span>
        <button type="button" aria-label="Refresh scanner results" onClick={onRefresh}>
          <RotateCw size={16} />
        </button>
        <button
          type="button"
          aria-label="More scanner views"
          onClick={() => onChangeTableView('overview')}
        >
          <MoreHorizontal size={17} />
        </button>
      </div>
      <span className={styles.srOnly} aria-live="polite">
        {exportStatusMessage}
      </span>
    </div>
  );
}
