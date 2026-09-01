'use client';

import Link from 'next/link';
import type { FormEvent } from 'react';

import labStyles from '@/features/strategy/components/StrategyLab.module.css';
import type { BacktesterResultsPage, BacktesterRun } from '../api';
import styles from '../backtester.module.css';
import {
  INTEGER_FORMATTER,
  formatHistoryTimestamp,
  formatPercent,
  formatProfitFactor,
  getTone,
  isActiveRun,
  rowStatusLabel,
  type ResultStatusFilter,
} from '../resultPresentation';
import { Skeleton } from '@/components/ui/skeleton';

import { EmptyState } from './BacktesterEmptyState';

interface SymbolsPanelProps {
  filter: ResultStatusFilter;
  loading: boolean;
  offset: number;
  onFilterChange: (filter: ResultStatusFilter) => void;
  onNext: () => void;
  onPrevious: () => void;
  onQueryChange: (query: string) => void;
  onSearch: (event: FormEvent) => void;
  panelId: string;
  query: string;
  results: BacktesterResultsPage;
  run: BacktesterRun | null;
  runTimeframe: string;
  tabId: string;
}

const SYMBOL_SKELETON_ROWS = [0, 1, 2, 3, 4, 5, 6, 7];
const SYMBOL_SKELETON_COLUMNS = [
  'Symbol', 'Status', 'Bars used', 'Actual history (UTC)', 'Strategy return',
  'Buy & hold return', 'Excess vs buy & hold', 'Max drawdown', 'Trades', 'Win rate',
  'P&L profit factor', 'Detail',
];
const SYMBOL_SKELETON_WIDTHS = [64, 52, 44, 96, 58, 58, 62, 50, 34, 46, 54, 40];

const SymbolsLedgerSkeleton = () => (
  <div className={styles.resultTableWrap} aria-busy="true">
    <table className={styles.resultTable}>
      <caption className={labStyles.srOnly}>Loading per-symbol results</caption>
      <thead>
        <tr>
          {SYMBOL_SKELETON_COLUMNS.map((label) => (
            <th key={label} scope="col">
              {label}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {SYMBOL_SKELETON_ROWS.map((row) => (
          <tr key={row}>
            {SYMBOL_SKELETON_COLUMNS.map((label, columnIndex) => (
              <td key={label}>
                <Skeleton
                  variant="text"
                  height={11}
                  width={SYMBOL_SKELETON_WIDTHS[(row + columnIndex) % SYMBOL_SKELETON_WIDTHS.length]}
                  style={columnIndex > 0 ? { marginLeft: 'auto' } : undefined}
                />
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  </div>
);

export function SymbolsPanel({
  filter,
  loading,
  offset,
  onFilterChange,
  onNext,
  onPrevious,
  onQueryChange,
  onSearch,
  panelId,
  query,
  results,
  run,
  runTimeframe,
  tabId,
}: SymbolsPanelProps) {
  const firstVisible = results.total === 0 ? 0 : offset + 1;
  const lastVisible = Math.min(results.total, offset + results.items.length);
  const hasNext = results.nextOffset !== null || offset + results.limit < results.total;

  return (
    <div aria-labelledby={tabId} className={styles.symbolsPanel} id={panelId} role="tabpanel">
      <div className={styles.resultsToolbar}>
        <form className={styles.resultSearch} onSubmit={onSearch} role="search">
          <label className={labStyles.srOnly} htmlFor={`${panelId}-search`}>
            Search result symbols
          </label>
          <input
            id={`${panelId}-search`}
            onChange={(event) => onQueryChange(event.target.value)}
            placeholder="Find symbol"
            type="search"
            value={query}
          />
          <button type="submit">Search</button>
        </form>
        <label className={styles.resultFilter}>
          <span>Status</span>
          <select
            onChange={(event) => onFilterChange(event.target.value as ResultStatusFilter)}
            value={filter}
          >
            <option value="all">All rows</option>
            <option value="success">Complete</option>
            <option value="error">Failed</option>
            <option value="queued">Queued</option>
          </select>
        </label>
        <span className={styles.resultCount}>
          {firstVisible.toLocaleString('en-US')}–{lastVisible.toLocaleString('en-US')} of{' '}
          {results.total.toLocaleString('en-US')}
        </span>
      </div>

      {!run ? (
        <EmptyState
          body="Completed and failed symbols will appear here as the run advances."
          title="No run yet"
        />
      ) : results.items.length === 0 && loading ? (
        // Without this the panel rendered its column headers over an empty body,
        // which reads as a run that returned nothing (design/DESIGN.md § States).
        <SymbolsLedgerSkeleton />
      ) : results.items.length === 0 && !loading ? (
        <EmptyState
          body={
            isActiveRun(run)
              ? 'Results will appear as symbols finish.'
              : 'Change the result search or status filter.'
          }
          title={isActiveRun(run) ? 'Waiting for the first result' : 'No matching results'}
        />
      ) : (
        <div className={styles.resultTableWrap}>
          <table className={styles.resultTable}>
            <caption className={labStyles.srOnly}>Per-symbol advanced backtest comparison</caption>
            <thead>
              <tr>
                <th scope="col">Symbol</th>
                <th scope="col">Status</th>
                <th scope="col">Bars used</th>
                <th scope="col">Actual history (UTC)</th>
                <th scope="col">Strategy return</th>
                <th scope="col">Buy &amp; hold return</th>
                <th scope="col">Excess vs buy &amp; hold</th>
                <th scope="col">Max drawdown</th>
                <th scope="col">Trades</th>
                <th scope="col">Win rate</th>
                <th scope="col">P&amp;L profit factor</th>
                <th scope="col">Detail</th>
              </tr>
            </thead>
            <tbody>
              {results.items.map((row) => (
                <tr key={`${row.ordinal ?? row.symbol}-${row.symbol}`}>
                  <th scope="row">
                    <strong>{row.symbol}</strong>
                    <small>{row.name === row.symbol ? row.exchange : row.name}</small>
                  </th>
                  <td>
                    <span className={styles.rowStatus} data-status={row.status}>
                      {rowStatusLabel(row.status, run?.state)}
                    </span>
                    {row.error ? <small className={styles.rowError}>{row.error}</small> : null}
                  </td>
                  <td>{row.bars === null ? '—' : INTEGER_FORMATTER.format(row.bars)}</td>
                  <td>
                    {row.rangeStart || row.rangeEnd
                      ? `${formatHistoryTimestamp(row.rangeStart, runTimeframe)} – ${formatHistoryTimestamp(row.rangeEnd, runTimeframe)}`
                      : '—'}
                  </td>
                  <td data-tone={getTone(row.netReturnPercent)}>
                    {formatPercent(row.netReturnPercent)}
                  </td>
                  <td data-tone={getTone(row.buyHoldReturnPercent)}>
                    {formatPercent(row.buyHoldReturnPercent)}
                  </td>
                  <td data-tone={getTone(row.excessReturnPercent)}>
                    {formatPercent(row.excessReturnPercent)}
                  </td>
                  <td
                    data-tone={
                      row.maxDrawdownPercent && row.maxDrawdownPercent > 0 ? 'negative' : undefined
                    }
                  >
                    {formatPercent(row.maxDrawdownPercent)}
                  </td>
                  <td>
                    {row.totalTrades === null ? '—' : INTEGER_FORMATTER.format(row.totalTrades)}
                  </td>
                  <td>{formatPercent(row.winRatePercent)}</td>
                  <td>{formatProfitFactor(row.profitFactor)}</td>
                  <td>
                    {row.status === 'success' ? (
                      <Link
                        aria-label={`Open ${row.symbol} chart`}
                        className={styles.openChartLink}
                        href={`/?symbol=${encodeURIComponent(`STOCK:${row.symbol}`)}&timeframe=${encodeURIComponent(
                          runTimeframe,
                        )}`}
                      >
                        Open chart
                      </Link>
                    ) : (
                      '—'
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <footer className={styles.resultsPager}>
        <span aria-live="polite">
          Showing {firstVisible.toLocaleString('en-US')}–{lastVisible.toLocaleString('en-US')} of{' '}
          {results.total.toLocaleString('en-US')} rows
        </span>
        <div>
          <button disabled={loading || offset === 0} onClick={onPrevious} type="button">
            Previous
          </button>
          <button disabled={loading || !hasNext} onClick={onNext} type="button">
            Next
          </button>
        </div>
      </footer>
    </div>
  );
}
