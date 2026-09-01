'use client';

import type { FormEvent } from 'react';

import labStyles from '@/features/strategy/components/StrategyLab.module.css';
import type {
  BacktesterRun,
  BacktesterSortDirection,
  BacktesterTradeSort,
  BacktesterTradesPage,
} from '../api';
import styles from '../backtester.module.css';
import {
  TRADE_COLUMNS,
  formatMoney,
  formatNumber,
  formatTradeTimestamp,
  isActiveRun,
  type TradeSortState,
} from '../resultPresentation';
import { Skeleton } from '@/components/ui/skeleton';

import { EmptyState } from './BacktesterEmptyState';

interface TradesPanelProps {
  loading: boolean;
  offset: number;
  onNext: () => void;
  onPrevious: () => void;
  onQueryChange: (query: string) => void;
  onSearch: (event: FormEvent) => void;
  onSort: (column: BacktesterTradeSort) => void;
  panelId: string;
  query: string;
  requestedQuery: string;
  run: BacktesterRun | null;
  sort: TradeSortState | null;
  tabId: string;
  trades: BacktesterTradesPage;
}

/**
 * One header cell that is entirely a button: the label and its caret must never
 * be two hit targets (see DESIGN.md § Data table → Sortable header).
 */
function SortableHeader({
  active,
  direction,
  label,
  onSort,
  sort,
}: {
  active: boolean;
  direction: BacktesterSortDirection;
  label: string;
  onSort: (column: BacktesterTradeSort) => void;
  sort: BacktesterTradeSort;
}) {
  return (
    <th
      aria-sort={active ? (direction === 'asc' ? 'ascending' : 'descending') : 'none'}
      scope="col"
    >
      <button
        className={`${styles.sortHeader}${active ? ` ${styles.sortHeaderActive}` : ''}`}
        data-direction={active ? direction : undefined}
        onClick={() => onSort(sort)}
        type="button"
      >
        {label}
      </button>
    </th>
  );
}

const TRADE_SKELETON_ROWS = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9];
// Varied per cell so the block reads as absent text, not as a rendered element.
const TRADE_SKELETON_WIDTHS = [58, 30, 42, 84, 84, 46, 56, 56, 50, 54, 62];

/** The ledger's own table, with placeholders in the cells the trades will fill. */
const TradesLedgerSkeleton = () => (
  <div className={styles.resultTableWrap} aria-busy="true">
    <table className={`${labStyles.tradesTable} ${styles.tradesTable}`}>
      <caption className={labStyles.srOnly}>Loading simulated trades</caption>
      <thead>
        <tr>
          {TRADE_COLUMNS.map((column) => (
            <th key={column.sort}>{column.label}</th>
          ))}
        </tr>
      </thead>
      <tbody>
        {TRADE_SKELETON_ROWS.map((row) => (
          <tr key={row}>
            {TRADE_COLUMNS.map((column, columnIndex) => (
              <td key={column.sort}>
                <Skeleton
                  variant="text"
                  height={11}
                  width={TRADE_SKELETON_WIDTHS[(row + columnIndex) % TRADE_SKELETON_WIDTHS.length]}
                  // .tradesTable left-aligns its first three columns and right-aligns
                  // the rest; the placeholders follow the digits.
                  style={columnIndex >= 3 ? { marginLeft: 'auto' } : undefined}
                />
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  </div>
);

export function TradesPanel({
  loading,
  offset,
  onNext,
  onPrevious,
  onQueryChange,
  onSearch,
  onSort,
  panelId,
  query,
  requestedQuery,
  run,
  sort,
  tabId,
  trades,
}: TradesPanelProps) {
  const requestChanged =
    trades.offset !== offset ||
    trades.query.trim().toUpperCase() !== requestedQuery.trim().toUpperCase() ||
    // A re-sort replaces every row, so the old page is not a preview of the new
    // one — hold it back rather than show the wrong order under the new caret.
    trades.sort !== (sort?.column ?? null) ||
    trades.direction !== (sort?.direction ?? 'asc');
  const hideStaleTrades = loading && requestChanged;
  const firstVisible = trades.total === 0 ? 0 : trades.offset + 1;
  const lastVisible = Math.min(trades.total, trades.offset + trades.items.length);
  const hasNext = trades.nextOffset !== null || offset + trades.limit < trades.total;
  const hasUnavailableTradeDetails =
    !trades.query && !isActiveRun(run) && (run?.summary?.totalTrades ?? 0) > 0;
  // The empty state used to carry the loading case by swapping its own wording,
  // which put "No closed trades" one render away from a ledger that was about to
  // arrive. Loading is drawn as rows now, so these read only the settled cases
  // (design/DESIGN.md § States).
  const emptyTitle = isActiveRun(run)
    ? 'Waiting for closed trades'
    : trades.query
      ? 'No matching trades'
      : hasUnavailableTradeDetails
        ? 'Trade details unavailable'
        : 'No closed trades';
  const emptyBody = isActiveRun(run)
    ? 'Closed trades will appear here as symbols finish.'
    : trades.query
      ? 'Change the symbol search to inspect another part of the ledger.'
      : hasUnavailableTradeDetails
        ? 'This run reports closed trades, but its detailed trade ledger was not stored.'
        : 'This run did not complete a round trip.';

  return (
    <div aria-labelledby={tabId} className={styles.symbolsPanel} id={panelId} role="tabpanel">
      <div className={styles.resultsToolbar}>
        <form className={styles.resultSearch} onSubmit={onSearch} role="search">
          <label className={labStyles.srOnly} htmlFor={`${panelId}-search`}>
            Search trade symbols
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
        <span className={styles.resultCount}>
          {firstVisible.toLocaleString('en-US')}–{lastVisible.toLocaleString('en-US')} of{' '}
          {trades.total.toLocaleString('en-US')} trades
        </span>
      </div>

      {!run ? (
        <EmptyState
          body="Closed trades will appear here after a backtest starts."
          title="No run yet"
        />
      ) : loading && (hideStaleTrades || trades.items.length === 0) ? (
        <TradesLedgerSkeleton />
      ) : hideStaleTrades || trades.items.length === 0 ? (
        <EmptyState body={emptyBody} title={emptyTitle} />
      ) : (
        <div className={styles.resultTableWrap}>
          <table className={`${labStyles.tradesTable} ${styles.tradesTable}`}>
            <caption className={labStyles.srOnly}>
              Completed simulated trades across backtest symbols
            </caption>
            <thead>
              <tr>
                {TRADE_COLUMNS.map((column) => (
                  <SortableHeader
                    active={sort?.column === column.sort}
                    direction={sort?.direction ?? column.first}
                    key={column.sort}
                    label={column.label}
                    onSort={onSort}
                    sort={column.sort}
                  />
                ))}
              </tr>
            </thead>
            <tbody>
              {trades.items.map((trade) => (
                <tr key={`${trade.symbol}-${trade.tradeOrdinal}`}>
                  <td>
                    <strong>{trade.symbol}</strong>
                  </td>
                  <td>{trade.tradeOrdinal + 1}</td>
                  <td>
                    <span className={trade.side === 'long' ? styles.toneUp : styles.toneDown}>
                      {trade.side.toUpperCase()}
                    </span>
                  </td>
                  <td>{formatTradeTimestamp(trade.entryTime)}</td>
                  <td>{formatTradeTimestamp(trade.exitTime)}</td>
                  <td>{formatNumber(trade.quantity)}</td>
                  <td>{formatNumber(trade.entryPrice)}</td>
                  <td>{formatNumber(trade.exitPrice)}</td>
                  <td>{formatMoney(trade.totalCommission)}</td>
                  <td>
                    <span
                      className={`${styles.tradePnl} ${trade.netPnl >= 0 ? styles.toneUp : styles.toneDown}`}
                    >
                      {formatMoney(trade.netPnl)}
                    </span>
                  </td>
                  <td>{trade.exitReason}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <footer className={styles.resultsPager}>
        <span aria-live="polite">
          Showing {firstVisible.toLocaleString('en-US')}–{lastVisible.toLocaleString('en-US')} of{' '}
          {trades.total.toLocaleString('en-US')} trades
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
