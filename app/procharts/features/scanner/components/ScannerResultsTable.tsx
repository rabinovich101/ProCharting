import { memo } from 'react';
import type { CSSProperties, ReactNode, RefObject } from 'react';

import { Skeleton } from '@/components/ui/skeleton';
import { getAssetIconFallback } from '@/lib/assetIcons';
import {
  isScannerSortKey,
  type ScannerFilterState,
  type ScannerLocalSeriesCoverage,
  type ScannerRow,
  type ScannerSort,
} from '@/lib/scanner';
import { formatScannerTableValue, type ScannerTableColumn } from '@/lib/scannerTable';

import { useDetachedTableHeader } from '../hooks/use-detached-table-header';
import { getScannerTableValueTone } from '../lib/scanner-client';
import styles from '../scanner.module.css';

const SCANNER_SKELETON_ROWS = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
const SCANNER_APPEND_SKELETON_ROWS = [0, 1, 2];
// Varied per cell on purpose: a column of identical bars reads as a rendered UI
// element rather than as text that has not arrived (design/DESIGN.md § States).
const SCANNER_SKELETON_WIDTHS = [64, 48, 56, 40, 72, 44, 60, 52];

interface ScannerResultsTableProps {
  columns: ScannerTableColumn[];
  error: string;
  filters: ScannerFilterState;
  hasMore: boolean;
  /** Absent when nothing in this scan was rebuilt per request, so the row count is the whole answer. */
  localSeries?: ScannerLocalSeriesCoverage;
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
  localSeries,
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
}: ScannerResultsTableProps) {
  const { headRef, headTableRef, bodyRef, bodyTableRef, handleHeadScroll, handleBodyScroll } =
    useDetachedTableHeader(columns);

  const renderHeaderRow = (sizer: boolean) => (
    <tr>
      {columns.map((column) => {
        const sort =
          column.sort ?? (column.numeric && isScannerSortKey(column.key) ? column.key : undefined);
        return sort ? (
          <SortHeader
            key={`${column.key}:${column.levelFilterIdentity ?? column.sublabel ?? ''}`}
            label={column.label}
            sublabel={column.key === 'symbol' ? total.toLocaleString() : column.sublabel}
            sort={sort}
            filters={filters}
            onSort={onSort}
            numeric={column.numeric}
            sizer={sizer}
          />
        ) : (
          <th
            className={column.numeric ? styles.numeric : undefined}
            key={`${column.key}:${column.levelFilterIdentity ?? column.sublabel ?? ''}`}
          >
            <HeaderCellContent sizer={sizer}>
              <span>{column.label}</span>
              {column.sublabel && <small>{column.sublabel}</small>}
            </HeaderCellContent>
          </th>
        );
      })}
    </tr>
  );

  const renderSkeletonRow = (skeletonRow: number) => (
    <tr key={`skeleton:${skeletonRow}`}>
      {columns.map((column, columnIndex) => (
        <td
          // The frozen Symbol cell keeps its width and position while loading, so the column
          // does not jump when the rows arrive.
          className={
            column.key === 'symbol'
              ? styles.symbolCell
              : column.numeric
                ? styles.numeric
                : undefined
          }
          key={`skeleton:${column.key}:${column.levelFilterIdentity ?? column.sublabel ?? ''}`}
        >
          <Skeleton
            variant="text"
            height={11}
            width={
              SCANNER_SKELETON_WIDTHS[(skeletonRow + columnIndex) % SCANNER_SKELETON_WIDTHS.length]
            }
            // Numeric columns are right-aligned, and text-align does not move a
            // block, so the placeholder has to be pushed to the edge the digits
            // will land on.
            style={column.numeric ? { marginLeft: 'auto' } : undefined}
          />
        </td>
      ))}
    </tr>
  );

  return (
    <section className={styles.tablePanel} aria-label="Scanner results">
      {/* The titles stay under the topbar while the page scrolls the rows past them
          (design/DESIGN.md § Scanner pinned header). */}
      <div ref={headRef} className={styles.tableHead} onScroll={handleHeadScroll}>
        <table ref={headTableRef} className={styles.table}>
          <colgroup>
            {columns.map((column) => (
              <col key={`${column.key}:${column.levelFilterIdentity ?? column.sublabel ?? ''}`} />
            ))}
          </colgroup>
          <thead>{renderHeaderRow(false)}</thead>
        </table>
      </div>
      <div
        ref={bodyRef}
        className={styles.tableViewport}
        aria-busy={loading}
        onScroll={handleBodyScroll}
      >
        <table ref={bodyTableRef} className={styles.table}>
          {/* Zero height: it only keeps every title counted in the column widths. */}
          <thead className={styles.tableSizer} aria-hidden="true" inert>
            {renderHeaderRow(true)}
          </thead>
          <tbody>
            {/* The first page fills the whole body; a later page appends a few rows
                under the ones already read. Either way the placeholders live in real
                cells, so the column tracks never move (design/DESIGN.md § States). */}
            {!error &&
              loading &&
              rows.length === 0 &&
              SCANNER_SKELETON_ROWS.map((skeletonRow) => renderSkeletonRow(skeletonRow))}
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
                          <div className={styles.symbolCellContent}>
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
                          </div>
                        </td>
                      );
                    }
                    return (
                      <td
                        className={column.numeric ? styles.numeric : undefined}
                        data-tone={getScannerTableValueTone(row, column)}
                        key={`${column.key}:${column.levelFilterIdentity ?? column.sublabel ?? ''}`}
                      >
                        {formatScannerTableValue(row, column)}
                      </td>
                    );
                  })}
                </tr>
              ))}
            {!error &&
              loading &&
              rows.length > 0 &&
              SCANNER_APPEND_SKELETON_ROWS.map((skeletonRow) => renderSkeletonRow(skeletonRow))}
          </tbody>
        </table>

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
            <strong>No assets match</strong>
            <span>Adjust or remove a filter to see more results.</span>
            <button type="button" onClick={onResetFilters}>
              Reset filters
            </button>
          </div>
        )}
      </div>

      <footer className={styles.resultsFooter}>
        <span>
          {rows.length.toLocaleString()} of {total.toLocaleString()} results loaded
        </span>
        <div className={styles.loadMoreStatus} ref={loadMoreRef} aria-live="polite">
          {loading && rows.length > 0 ? (
            'Loading more results…'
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
            // "All results loaded" is only true when every matching row was loaded *and* every
            // condition saw the whole universe. While the rebuilt conditions were truncated this
            // said the opposite of the notice above the table, and the footer is the one users read.
            localSeries && !localSeries.complete ? (
              // The count on the left of the footer is already exact; what this side has to correct
              // is the impression that the count is the whole answer.
              <span>From a partial search</span>
            ) : (
              <span>All results loaded</span>
            )
          ) : null}
        </div>
      </footer>
    </section>
  );
});

/** A sizer cell lays its title out at full width and zero height. */
function HeaderCellContent({ children, sizer }: { children: ReactNode; sizer: boolean }) {
  return sizer ? <div className={styles.tableSizerCell}>{children}</div> : children;
}

interface SortHeaderProps {
  filters: ScannerFilterState;
  label: string;
  numeric?: boolean;
  onSort: (sort: ScannerSort) => void;
  /** The inert copy in the sizer row: same layout, no sort state or control. */
  sizer: boolean;
  sort: ScannerSort;
  sublabel?: string;
}

function SortHeader({
  filters,
  label,
  numeric = false,
  onSort,
  sizer,
  sort,
  sublabel,
}: SortHeaderProps) {
  const active = filters.sort === sort;
  const activeSort = filters.direction === 'asc' ? 'ascending' : 'descending';
  return (
    <th
      className={numeric ? styles.numeric : undefined}
      aria-sort={sizer ? undefined : active ? activeSort : 'none'}
    >
      <HeaderCellContent sizer={sizer}>
        <button
          type="button"
          data-sort={sizer ? undefined : sort}
          onClick={sizer ? undefined : () => onSort(sort)}
        >
          <span className={styles.headerLabel}>
            {label}
            {sublabel && <small>{sublabel}</small>}
          </span>
          <span className={styles.sortArrow} aria-hidden="true">
            {active ? (filters.direction === 'asc' ? '↑' : '↓') : '↕'}
          </span>
        </button>
      </HeaderCellContent>
    </th>
  );
}
