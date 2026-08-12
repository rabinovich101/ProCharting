'use client';

import Link from 'next/link';
import type { FormEvent, ReactNode } from 'react';

import { BACKTESTER_GUIDE_INTRO, BACKTESTER_GUIDE_SECTIONS } from '@/lib/backtesterGuide';
import { DEFAULT_PROSCRIPT_SOURCE } from '@/lib/strategy';
import labStyles from '@/features/strategy/components/StrategyLab.module.css';
import {
  type BacktesterResultRow,
  type BacktesterResultsPage,
  type BacktesterRun,
  type BacktesterSidePerformance,
  type BacktesterScope,
  type BacktesterSortDirection,
  type BacktesterSummary,
  type BacktesterTradeSort,
  type BacktesterTradesPage,
} from '../api';
import styles from '../backtester.module.css';

export type ResultStatusFilter = 'all' | 'success' | 'error' | 'queued';

export interface TradeSortState {
  column: BacktesterTradeSort;
  direction: BacktesterSortDirection;
}

/**
 * The ledger columns, in render order, each with the direction its *first* click
 * applies. Text reads naturally from A; a number or a timestamp is asked about
 * from the top — nobody opens "Net P&L" to find the smallest loss first.
 */
export const TRADE_COLUMNS: ReadonlyArray<{
  sort: BacktesterTradeSort;
  label: string;
  first: BacktesterSortDirection;
}> = [
  { sort: 'symbol', label: 'Symbol', first: 'asc' },
  { sort: 'tradeOrdinal', label: '#', first: 'asc' },
  { sort: 'side', label: 'Side', first: 'asc' },
  { sort: 'entryTime', label: 'Entry', first: 'desc' },
  { sort: 'exitTime', label: 'Exit', first: 'desc' },
  { sort: 'quantity', label: 'Qty', first: 'desc' },
  { sort: 'entryPrice', label: 'Entry price', first: 'desc' },
  { sort: 'exitPrice', label: 'Exit price', first: 'desc' },
  { sort: 'totalCommission', label: 'Fees', first: 'desc' },
  { sort: 'netPnl', label: 'Net P&L', first: 'desc' },
  { sort: 'exitReason', label: 'Exit reason', first: 'asc' },
];

export const INTEGER_FORMATTER = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 });
const MONEY_FORMATTER = new Intl.NumberFormat('en-US', {
  currency: 'USD',
  maximumFractionDigits: 2,
  minimumFractionDigits: 2,
  style: 'currency',
});
const COMPACT_MONEY_FORMATTER = new Intl.NumberFormat('en-US', {
  currency: 'USD',
  maximumFractionDigits: 1,
  notation: 'compact',
  signDisplay: 'exceptZero',
  style: 'currency',
});
const DATE_FORMATTER = new Intl.DateTimeFormat('en-US', {
  day: '2-digit',
  month: 'short',
  timeZone: 'UTC',
  year: 'numeric',
});
const DATE_TIME_FORMATTER = new Intl.DateTimeFormat('en-US', {
  day: '2-digit',
  hour: '2-digit',
  hour12: false,
  minute: '2-digit',
  month: 'short',
  timeZone: 'UTC',
  year: 'numeric',
});
const NUMBER_FORMATTER = new Intl.NumberFormat('en-US', { maximumFractionDigits: 4 });

export const formatUtcDateInput = (value: string | number | null) => {
  if (value === null || value === '') return '';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '' : date.toISOString().slice(0, 10);
};

export const formatUtcThroughInput = (exclusiveEnd: string | null) => {
  if (!exclusiveEnd) return '';
  const timestamp = new Date(exclusiveEnd).getTime();
  return Number.isNaN(timestamp) ? '' : formatUtcDateInput(timestamp - 1);
};

export const isActiveRun = (run: BacktesterRun | null) =>
  run?.state === 'queued' || run?.state === 'running';

export const formatPercent = (value: number | null, digits = 2) =>
  value === null || !Number.isFinite(value) ? '—' : `${value.toFixed(digits)}%`;

const formatSignedPercent = (value: number | null, digits = 2) => {
  if (value === null || !Number.isFinite(value)) return '—';
  return `${value > 0 ? '+' : ''}${value.toFixed(digits)}%`;
};

const formatMoney = (value: number | null) =>
  value === null || !Number.isFinite(value) ? '—' : MONEY_FORMATTER.format(value);

const formatCompactMoney = (value: number | null) =>
  value === null || !Number.isFinite(value) ? '—' : COMPACT_MONEY_FORMATTER.format(value);

const formatCount = (value: number | null) =>
  value === null || !Number.isFinite(value) ? '—' : INTEGER_FORMATTER.format(value);

const formatRMultiple = (value: number | null) =>
  value === null || !Number.isFinite(value) ? '—' : `${value.toFixed(2)}R`;

const formatProfitFactor = (value: number | null) => {
  if (value === null) return '—';
  if (!Number.isFinite(value)) return '∞';
  return value.toFixed(2);
};

const getTone = (value: number | null) => {
  if (value === null || value === 0) return undefined;
  return value > 0 ? 'positive' : 'negative';
};

const formatDate = (value: string | null) => {
  if (!value) return '—';
  const numeric = Number(value);
  const epoch =
    Number.isFinite(numeric) && Math.abs(numeric) < 10_000_000_000 ? numeric * 1_000 : numeric;
  const date = new Date(Number.isFinite(epoch) ? epoch : value);
  return Number.isNaN(date.getTime()) ? value : DATE_FORMATTER.format(date);
};

const formatTradeTimestamp = (value: number) => {
  const epoch = Math.abs(value) < 10_000_000_000 ? value * 1_000 : value;
  const date = new Date(epoch);
  return Number.isNaN(date.getTime()) ? '—' : DATE_TIME_FORMATTER.format(date);
};

const formatNumber = (value: number) =>
  Number.isFinite(value) ? NUMBER_FORMATTER.format(value) : '—';

const formatDuration = (seconds: number) => {
  if (!Number.isFinite(seconds) || seconds <= 0) return '—';
  if (seconds < 60) return `${Math.ceil(seconds)}s`;
  if (seconds < 3_600) return `${Math.ceil(seconds / 60)}m`;
  const hours = Math.floor(seconds / 3_600);
  const minutes = Math.ceil((seconds % 3_600) / 60);
  return `${hours}h ${minutes}m`;
};

const formatHoldingDuration = (milliseconds: number | null) => {
  if (milliseconds === null || !Number.isFinite(milliseconds) || milliseconds < 0) return '—';
  if (milliseconds === 0) return '0m';
  const minutes = milliseconds / 60_000;
  if (minutes < 60) return `${Math.max(1, Math.round(minutes))}m`;
  const hours = minutes / 60;
  if (hours < 24) return `${hours.toFixed(hours < 10 ? 1 : 0)}h`;
  const days = hours / 24;
  return `${days.toFixed(days < 10 ? 1 : 0)}d`;
};

const accessibleValueLabel = (value: string) => {
  if (value === '—') return 'Not available';
  if (value === '∞') return 'Infinite';
  return undefined;
};

export const runStateLabel = (run: BacktesterRun | null, canRun: boolean) => {
  if (!run) return canRun ? 'Ready' : 'Choose symbols';
  switch (run.state) {
    case 'queued':
      return 'Queued';
    case 'running':
      return 'Running';
    case 'completed':
      return 'Complete';
    case 'partial':
      return 'Complete with failures';
    case 'cancelled':
      return 'Cancelled';
    case 'failed':
      return 'Error';
  }
};

const rowStatusLabel = (
  status: BacktesterResultRow['status'],
  runState: BacktesterRun['state'] | undefined,
) => {
  if (status === 'queued' && runState === 'cancelled') return 'Not run';
  switch (status) {
    case 'success':
      return 'Complete';
    case 'error':
      return 'Failed';
    case 'running':
      return 'Running';
    case 'cancelled':
      return 'Cancelled';
    default:
      return 'Queued';
  }
};

export function OverviewPanel({
  elapsedSeconds,
  estimatedRemainingSeconds,
  onChooseSymbols,
  panelId,
  run,
  scope,
  summary,
  tabId,
  targetCount,
}: {
  elapsedSeconds: number;
  estimatedRemainingSeconds: number;
  onChooseSymbols: () => void;
  panelId: string;
  run: BacktesterRun | null;
  scope: BacktesterScope;
  summary: BacktesterSummary | null;
  tabId: string;
  targetCount: number;
}) {
  if (!run) {
    return (
      <div aria-labelledby={tabId} id={panelId} role="tabpanel">
        <EmptyState
          action={
            targetCount === 0 && scope === 'selected' ? (
              <button className={styles.emptyAction} onClick={onChooseSymbols} type="button">
                Choose symbols
              </button>
            ) : null
          }
          body={
            targetCount > 0
              ? 'Run the source to compare one frozen strategy across this universe.'
              : 'Choose at least one symbol or select the full US-listed universe.'
          }
          title={targetCount > 0 ? 'Ready to run' : 'Choose a universe'}
        />
      </div>
    );
  }

  const remaining = Math.max(0, run.total - run.completed);
  const hasCustomDateRange = Boolean(run.startTime && run.endTime);
  return (
    <div aria-labelledby={tabId} className={labStyles.overview} id={panelId} role="tabpanel">
      <div className={styles.progressSummary}>
        <div>
          <strong>{runStateLabel(run, true)}</strong>
          <span>{remaining.toLocaleString('en-US')} remaining</span>
        </div>
        <span>
          Elapsed {formatDuration(elapsedSeconds)}
          {estimatedRemainingSeconds > 0
            ? ` · estimated ${formatDuration(estimatedRemainingSeconds)} left`
            : ''}
        </span>
      </div>

      {summary ? (
        <SummaryMetrics panelId={panelId} summary={summary} />
      ) : (
        <p className={styles.metricNotice}>Trade metrics appear when processing finishes.</p>
      )}

      <dl className={labStyles.properties}>
        <Property label="Run ID" value={run.id} />
        <Property label="Timeframe" value={run.timeframe || '—'} />
        {hasCustomDateRange ? (
          <>
            <Property label="From (UTC)" value={formatDate(run.startTime)} />
            <Property
              label="Through (UTC)"
              value={formatDate(formatUtcThroughInput(run.endTime))}
            />
            <Property label="Bars cap" value={INTEGER_FORMATTER.format(run.requestedBars)} />
          </>
        ) : (
          <Property
            label="Data window"
            value={`Latest ${INTEGER_FORMATTER.format(run.requestedBars)} bars`}
          />
        )}
        <Property label="Universe version" value={run.universeVersion || '—'} />
        <Property label="Started" value={formatDate(run.startedAt)} />
        <Property label="Finished" value={formatDate(run.finishedAt)} />
      </dl>

      <p className={styles.quantDisclosure}>
        Each symbol uses independent capital. Trade statistics pool successful rows only; streaks
        are the maximum observed per symbol, and drawdown is the worst single-symbol result rather
        than a combined equity curve. Date windows bound cached provider bars as stored; they do not
        create point-in-time universe membership or normalize provider sessions.
      </p>
    </div>
  );
}

function SummaryMetrics({ panelId, summary }: { panelId: string; summary: BacktesterSummary }) {
  const performanceId = `${panelId}-performance`;
  const tradesId = `${panelId}-trades`;
  const directionId = `${panelId}-direction`;
  const universeId = `${panelId}-universe`;
  const holdingDetail = formatHoldingDuration(summary.averageHoldingMilliseconds);
  const rMultipleDetail =
    summary.rMultipleTrades === null
      ? undefined
      : `${formatCount(summary.rMultipleTrades)} with risk`;

  return (
    <div className={styles.metricSections}>
      {!summary.tradeStatisticsComplete ? (
        <p className={styles.metricNotice} role="note">
          Detailed trade statistics are unavailable for this legacy run. Run it again to populate
          them.
        </p>
      ) : null}

      {/* Exactly one emphasis band per results pane — see DESIGN.md § Workbench. */}
      <section
        aria-labelledby={performanceId}
        className={styles.metricSection}
        data-emphasis="primary"
      >
        <h3 className={styles.metricSectionTitle} id={performanceId}>
          Performance
        </h3>
        <dl className={`${labStyles.ledger} ${styles.metricGrid}`}>
          <Metric
            detail={formatPercent(summary.capitalWeightedReturnPercent)}
            label="Net Profit"
            tone={getTone(summary.netProfit)}
            value={formatMoney(summary.netProfit)}
          />
          <Metric
            label="Average return/trade"
            tone={getTone(summary.averageTradeReturnPercent)}
            value={formatPercent(summary.averageTradeReturnPercent)}
          />
          <Metric
            detail={summary.medianTradeReturnEstimated ? 'Estimated' : undefined}
            label="Median return/trade"
            tone={getTone(summary.medianTradeReturnPercent)}
            value={
              summary.medianTradeReturnEstimated && summary.medianTradeReturnPercent !== null
                ? `≈${formatPercent(summary.medianTradeReturnPercent)}`
                : formatPercent(summary.medianTradeReturnPercent)
            }
          />
          <Metric label="Profit factor" value={formatProfitFactor(summary.profitFactor)} />
          <Metric
            label="Expectancy"
            tone={getTone(summary.expectancy)}
            value={formatMoney(summary.expectancy)}
          />
          <Metric
            detail={rMultipleDetail}
            label="Average R multiple"
            tone={getTone(summary.averageRMultiple)}
            value={formatRMultiple(summary.averageRMultiple)}
          />
        </dl>
      </section>

      <section aria-labelledby={tradesId} className={styles.metricSection}>
        <h3 className={styles.metricSectionTitle} id={tradesId}>
          Trade profile
        </h3>
        <dl className={`${labStyles.ledger} ${styles.metricGrid}`}>
          <Metric label="Total trades" value={formatCount(summary.totalTrades)} />
          <Metric label="Winning trades" value={formatCount(summary.winningTrades)} />
          <Metric label="Losing trades" value={formatCount(summary.losingTrades)} />
          <Metric label="Win rate" value={formatPercent(summary.winRatePercent)} />
          <Metric
            detail={
              summary.averageWinnerReturnPercent === null
                ? undefined
                : formatPercent(summary.averageWinnerReturnPercent)
            }
            label="Average winner"
            tone={getTone(summary.averageWinner)}
            value={formatMoney(summary.averageWinner)}
          />
          <Metric
            detail={
              summary.averageLoserReturnPercent === null
                ? undefined
                : formatPercent(summary.averageLoserReturnPercent)
            }
            label="Average loser"
            tone={getTone(summary.averageLoser)}
            value={formatMoney(summary.averageLoser)}
          />
          <Metric
            detail={
              summary.largestWinnerReturnPercent === null
                ? undefined
                : formatPercent(summary.largestWinnerReturnPercent)
            }
            label="Largest winner"
            tone={getTone(summary.largestWinner)}
            value={formatMoney(summary.largestWinner)}
          />
          <Metric
            detail={
              summary.largestLoserReturnPercent === null
                ? undefined
                : formatPercent(summary.largestLoserReturnPercent)
            }
            label="Largest loser"
            tone={getTone(summary.largestLoser)}
            value={formatMoney(summary.largestLoser)}
          />
          <Metric label="Consecutive wins" value={formatCount(summary.maxConsecutiveWins)} />
          <Metric label="Consecutive losses" value={formatCount(summary.maxConsecutiveLosses)} />
          <Metric
            detail={holdingDetail === '—' ? undefined : holdingDetail}
            label="Average holding period"
            value={
              summary.averageHoldingBars === null
                ? '—'
                : `${summary.averageHoldingBars.toFixed(1)} bars`
            }
          />
        </dl>
      </section>

      <DirectionComparison
        headingId={directionId}
        longPerformance={summary.longPerformance}
        shortPerformance={summary.shortPerformance}
      />

      <section aria-labelledby={universeId} className={styles.metricSection}>
        <h3 className={styles.metricSectionTitle} id={universeId}>
          Universe distribution
        </h3>
        <dl className={`${labStyles.ledger} ${styles.metricGrid} ${styles.universeGrid}`}>
          <Metric label="Profitable symbols" value={formatCount(summary.profitable)} />
          <Metric
            label="Median symbol return"
            tone={getTone(summary.medianReturnPercent)}
            value={formatPercent(summary.medianReturnPercent)}
          />
          <Metric
            label="Worst symbol DD"
            tone={summary.worstDrawdownPercent > 0 ? 'negative' : undefined}
            value={formatPercent(summary.worstDrawdownPercent)}
          />
        </dl>
      </section>
    </div>
  );
}

function DirectionComparison({
  headingId,
  longPerformance,
  shortPerformance,
}: {
  headingId: string;
  longPerformance: BacktesterSidePerformance | null;
  shortPerformance: BacktesterSidePerformance | null;
}) {
  return (
    <section aria-labelledby={headingId} className={styles.directionSection}>
      <h3 className={styles.metricSectionTitle} id={headingId}>
        Long vs short performance
      </h3>
      <table aria-labelledby={headingId} className={styles.directionTable}>
        <thead>
          <tr>
            <th scope="col">Side</th>
            <th scope="col">Trades</th>
            <th aria-label="Net profit and loss" scope="col">
              Net P&amp;L
            </th>
            <th aria-label="Win rate" scope="col">
              Win %
            </th>
            <th aria-label="Average return per trade" scope="col">
              Avg/trade
            </th>
            <th aria-label="Profit factor" scope="col">
              PF
            </th>
          </tr>
        </thead>
        <tbody>
          <DirectionRow label="Long" performance={longPerformance} />
          <DirectionRow label="Short" performance={shortPerformance} />
        </tbody>
      </table>
    </section>
  );
}

function DirectionRow({
  label,
  performance,
}: {
  label: string;
  performance: BacktesterSidePerformance | null;
}) {
  if (!performance) {
    return (
      <tr>
        <th scope="row">{label}</th>
        <td className={styles.directionEmpty} colSpan={5}>
          Not available
        </td>
      </tr>
    );
  }

  const trades = formatCount(performance.totalTrades);
  const wins = formatCount(performance.winningTrades);
  const losses = formatCount(performance.losingTrades);
  const netProfit = formatCompactMoney(performance.netProfit);
  const averageReturn = formatSignedPercent(performance.averageTradeReturnPercent);
  const profitFactor = formatProfitFactor(performance.profitFactor);

  return (
    <tr>
      <th scope="row">{label}</th>
      <td title={`${trades} trades; ${wins} winning; ${losses} losing`}>
        <span>{trades}</span>
        <small>
          {wins}W · {losses}L
        </small>
      </td>
      <td data-tone={getTone(performance.netProfit)} title={formatMoney(performance.netProfit)}>
        <AccessibleValue value={netProfit} />
      </td>
      <td>
        <AccessibleValue value={formatPercent(performance.winRatePercent)} />
      </td>
      <td data-tone={getTone(performance.averageTradeReturnPercent)}>
        <AccessibleValue value={averageReturn} />
      </td>
      <td>
        <AccessibleValue value={profitFactor} />
      </td>
    </tr>
  );
}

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
}: {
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
}) {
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
                <th scope="col">Bars</th>
                <th scope="col">History</th>
                <th scope="col">Net return</th>
                <th scope="col">Buy &amp; hold</th>
                <th scope="col">Excess</th>
                <th scope="col">Max DD</th>
                <th scope="col">Trades</th>
                <th scope="col">Win rate</th>
                <th scope="col">PF</th>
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
                      ? `${formatDate(row.rangeStart)} – ${formatDate(row.rangeEnd)}`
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
}: {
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
}) {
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
  const emptyTitle = loading
    ? 'Loading trades'
    : isActiveRun(run)
      ? 'Waiting for closed trades'
      : trades.query
        ? 'No matching trades'
        : hasUnavailableTradeDetails
          ? 'Trade details unavailable'
          : 'No closed trades';
  const emptyBody = loading
    ? 'Loading the durable trade ledger.'
    : isActiveRun(run)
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

export function GuidePanel({ panelId, tabId }: { panelId: string; tabId: string }) {
  return (
    <div aria-labelledby={tabId} className={labStyles.guide} id={panelId} role="tabpanel">
      <p className={labStyles.guideIntro}>{BACKTESTER_GUIDE_INTRO}</p>
      {BACKTESTER_GUIDE_SECTIONS.map((section) => (
        <section className={labStyles.guideSection} key={section.id}>
          <h3>{section.heading}</h3>
          <p>{section.body}</p>
        </section>
      ))}
      <section className={labStyles.guideSection}>
        <h3>Working example</h3>
        <pre>{DEFAULT_PROSCRIPT_SOURCE}</pre>
      </section>
    </div>
  );
}

function AccessibleValue({ value }: { value: string }) {
  return <span aria-label={accessibleValueLabel(value)}>{value}</span>;
}

export function Metric({
  detail,
  label,
  value,
  tone,
}: {
  detail?: string;
  label: string;
  value: string;
  tone?: string;
}) {
  const title = detail ? `${value} · ${detail}` : value;
  return (
    <div className={labStyles.metric}>
      <dt>{label}</dt>
      <dd data-tone={tone} title={title}>
        <span className={labStyles.metricPrimary}>
          <AccessibleValue value={value} />
        </span>
        {detail ? (
          <span className={labStyles.metricDetail}>
            <AccessibleValue value={detail} />
          </span>
        ) : null}
      </dd>
    </div>
  );
}

function Property({ label, value }: { label: string; value: string }) {
  return (
    <div className={labStyles.property}>
      <dt>{label}</dt>
      <dd title={value}>{value}</dd>
    </div>
  );
}

function EmptyState({ title, body, action }: { title: string; body: string; action?: ReactNode }) {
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
