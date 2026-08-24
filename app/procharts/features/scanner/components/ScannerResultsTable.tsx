import { memo } from 'react';
import type { CSSProperties, RefObject } from 'react';

import { getAssetIconFallback } from '@/lib/assetIcons';
import type { ScannerFilterState, ScannerRow, ScannerSort } from '@/lib/scanner';
import { formatScannerTableValue, type ScannerTableColumn } from '@/lib/scannerTable';

import { getScannerTableValueTone } from '../lib/scanner-client';
import styles from '../scanner.module.css';

interface ScannerResultsTableProps {
  columns: ScannerTableColumn[];
  error: string;
  filters: ScannerFilterState;
  hasMore: boolean;
  loadMoreError: string;
  loadMoreRef: RefObject<HTMLDivElement | null>;
  loading: boolean;
  onOpenChart: (row: ScannerRow) => void;
  onRefresh: () => void;
  onResetFilters: () => void;
  onRetryLoadMore: () => void;
  onSort: (sort: ScannerSort) => void;
  rows: ScannerRow[];
  total: number;
  warnings: string[];
}

/**
 * Memoized on purpose. `ScannerWorkspace` holds 42 `useState`, so every
 * keystroke in the filter catalog, every preset-status change and every menu
 * toggle used to re-render `rows × columns` cells, each running two
 * `scannerColumnValue` lookups. The caller keeps every prop identity stable so
 * this comparison can actually succeed.
 */
export const ScannerResultsTable = memo(function ScannerResultsTable({
  columns,
  error,
  filters,
  hasMore,
  loadMoreError,
  loadMoreRef,
  loading,
  onOpenChart,
  onRefresh,
  onResetFilters,
  onRetryLoadMore,
  onSort,
  rows,
  total,
  warnings,
}: ScannerResultsTableProps) {
  const macdCoverageWarnings = warnings.filter((warning) =>
    warning.startsWith('MACD 4-Bar Divergence '),
  );
  const noMacdCoverage = macdCoverageWarnings.some((warning) =>
    / for 0 of [\d,]+ stocks;/.test(warning),
  );
  return (
    <section className={styles.tablePanel} aria-label="Scanner results">
      <div className={styles.tableViewport} aria-busy={loading}>
        <table className={styles.table}>
          <thead>
            <tr>
              {columns.map((column) =>
                column.sort ? (
                  <SortHeader
                    key={column.key}
                    label={column.label}
                    sublabel={column.key === 'symbol' ? total.toLocaleString() : column.sublabel}
                    sort={column.sort}
                    filters={filters}
                    onSort={onSort}
                    numeric={column.numeric}
                  />
                ) : (
                  <th
                    className={column.numeric ? styles.numeric : undefined}
                    key={`${column.key}:${column.sublabel ?? ''}`}
                  >
                    <span>{column.label}</span>
                    {column.sublabel && <small>{column.sublabel}</small>}
                  </th>
                ),
              )}
            </tr>
          </thead>
          <tbody>
            {!error &&
              rows.map((row) => (
                <tr
                  key={`${row.venue}:${row.symbol}`}
                  tabIndex={0}
                  role="link"
                  aria-label={`Open ${row.symbol} chart`}
                  onClick={() => onOpenChart(row)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter' || event.key === ' ') onOpenChart(row);
                  }}
                >
                  {columns.map((column) => {
                    if (column.key === 'symbol') {
                      return (
                        <td className={styles.symbolCell} key={column.key}>
                          <span
                            className={styles.assetBadge}
                            data-asset-icon={row.symbol}
                            style={
                              {
                                '--asset-color': row.color ?? '#5078ff',
                              } as CSSProperties
                            }
                          >
                            <span className={styles.assetBadgeFallback}>
                              {getAssetIconFallback(row.symbol)}
                            </span>
                            {row.iconUrl && (
                              <img
                                key={row.iconUrl}
                                src={row.iconUrl}
                                alt=""
                                loading="lazy"
                                decoding="async"
                                draggable={false}
                                onError={(event) => {
                                  event.currentTarget.style.display = 'none';
                                }}
                              />
                            )}
                          </span>
                          <span>
                            <strong>{row.symbol}</strong>
                            <small>{row.name}</small>
                          </span>
                        </td>
                      );
                    }
                    return (
                      <td
                        className={column.numeric ? styles.numeric : undefined}
                        data-tone={getScannerTableValueTone(row, column)}
                        key={`${column.key}:${column.sublabel ?? ''}`}
                      >
                        {formatScannerTableValue(row, column)}
                      </td>
                    );
                  })}
                </tr>
              ))}
          </tbody>
        </table>

        {loading && rows.length === 0 && (
          <div className={styles.tableState}>
            <span className={styles.spinner} />
            Scanning selected markets…
          </div>
        )}
        {!loading && error && rows.length === 0 && (
          <div className={styles.tableState} role="alert">
            <strong>Scanner unavailable</strong>
            <span>{error}</span>
            <button type="button" onClick={onRefresh}>
              Try again
            </button>
          </div>
        )}
        {!loading && !error && rows.length === 0 && (
          <div className={styles.tableState}>
            {noMacdCoverage ? (
              <>
                <strong>Technical histories unavailable</strong>
                <span>
                  At least one selected MACD timeframe has no fresh, sufficiently long histories.
                </span>
                <button type="button" onClick={onRefresh}>
                  Try again
                </button>
              </>
            ) : macdCoverageWarnings.length > 0 ? (
              <>
                <strong>No evaluated assets match</strong>
                <span>Some MACD histories were unavailable; see the coverage notice above.</span>
                <button type="button" onClick={onRefresh}>
                  Try again
                </button>
              </>
            ) : (
              <>
                <strong>No assets match</strong>
                <span>Broaden the price, change, or traded-value range.</span>
                <button type="button" onClick={onResetFilters}>
                  Reset filters
                </button>
              </>
            )}
          </div>
        )}
      </div>

      <footer className={styles.resultsFooter}>
        <span>
          {rows.length.toLocaleString()} of {total.toLocaleString()} results loaded
        </span>
        <div className={styles.loadMoreStatus} ref={loadMoreRef} aria-live="polite">
          {loading && rows.length > 0 ? (
            <>
              <span className={styles.spinnerSmall} />
              Loading more results…
            </>
          ) : loadMoreError ? (
            <>
              <span role="alert">More results could not be loaded.</span>
              <button type="button" onClick={onRetryLoadMore}>
                Try again
              </button>
            </>
          ) : hasMore ? (
            <span>Scroll to load more</span>
          ) : total > 0 ? (
            <span>All results loaded</span>
          ) : null}
        </div>
      </footer>
    </section>
  );
});

interface SortHeaderProps {
  filters: ScannerFilterState;
  label: string;
  numeric?: boolean;
  onSort: (sort: ScannerSort) => void;
  sort: ScannerSort;
  sublabel?: string;
}

function SortHeader({ filters, label, numeric = false, onSort, sort, sublabel }: SortHeaderProps) {
  const active = filters.sort === sort;
  return (
    <th
      className={numeric ? styles.numeric : undefined}
      aria-sort={active ? (filters.direction === 'asc' ? 'ascending' : 'descending') : 'none'}
    >
      <button type="button" onClick={() => onSort(sort)}>
        <span className={styles.headerLabel}>
          {label}
          {sublabel && <small>{sublabel}</small>}
        </span>
        <span className={styles.sortArrow} aria-hidden="true">
          {active ? (filters.direction === 'asc' ? '↑' : '↓') : '↕'}
        </span>
      </button>
    </th>
  );
}
