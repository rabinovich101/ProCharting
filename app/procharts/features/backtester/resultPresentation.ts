import type {
  BacktesterResultRow,
  BacktesterRun,
  BacktesterSortDirection,
  BacktesterTradeSort,
} from './api';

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
  maximumSignificantDigits: 4,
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

const DATE_ONLY_HISTORY_TIMEFRAMES = new Set(['1d', '1w', '1M']);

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

export const formatSignedPercent = (value: number | null, digits = 2) => {
  if (value === null || !Number.isFinite(value)) return '—';
  return `${value > 0 ? '+' : ''}${value.toFixed(digits)}%`;
};

export const formatMoney = (value: number | null) =>
  value === null || !Number.isFinite(value) ? '—' : MONEY_FORMATTER.format(value);

export const formatCompactMoney = (value: number | null) =>
  value === null || !Number.isFinite(value) ? '—' : COMPACT_MONEY_FORMATTER.format(value);

export const formatCount = (value: number | null) =>
  value === null || !Number.isFinite(value) ? '—' : INTEGER_FORMATTER.format(value);

export const formatRMultiple = (value: number | null) =>
  value === null || !Number.isFinite(value) ? '—' : `${value.toFixed(2)}R`;

export const formatProfitFactor = (value: number | null) => {
  if (value === null) return '—';
  if (!Number.isFinite(value)) return '∞';
  return value.toFixed(2);
};

export const getTone = (value: number | null) => {
  if (value === null || value === 0) return undefined;
  return value > 0 ? 'positive' : 'negative';
};

export const formatDate = (value: string | null) => {
  if (!value) return '—';
  const numeric = Number(value);
  const epoch =
    Number.isFinite(numeric) && Math.abs(numeric) < 10_000_000_000 ? numeric * 1_000 : numeric;
  const date = new Date(Number.isFinite(epoch) ? epoch : value);
  return Number.isNaN(date.getTime()) ? value : DATE_FORMATTER.format(date);
};

export const formatHistoryTimestamp = (value: string | null, timeframe: string) => {
  if (!value) return '—';
  const numeric = Number(value);
  const epoch =
    Number.isFinite(numeric) && Math.abs(numeric) < 10_000_000_000 ? numeric * 1_000 : numeric;
  const date = new Date(Number.isFinite(epoch) ? epoch : value);
  if (Number.isNaN(date.getTime())) return value;
  return DATE_ONLY_HISTORY_TIMEFRAMES.has(timeframe)
    ? DATE_FORMATTER.format(date)
    : DATE_TIME_FORMATTER.format(date);
};

export const formatTradeTimestamp = (value: number) => {
  const epoch = Math.abs(value) < 10_000_000_000 ? value * 1_000 : value;
  const date = new Date(epoch);
  return Number.isNaN(date.getTime()) ? '—' : DATE_TIME_FORMATTER.format(date);
};

export const formatNumber = (value: number) =>
  Number.isFinite(value) ? NUMBER_FORMATTER.format(value) : '—';

export const formatDuration = (seconds: number) => {
  if (!Number.isFinite(seconds) || seconds <= 0) return '—';
  if (seconds < 60) return `${Math.ceil(seconds)}s`;
  if (seconds < 3_600) return `${Math.ceil(seconds / 60)}m`;
  const hours = Math.floor(seconds / 3_600);
  const minutes = Math.ceil((seconds % 3_600) / 60);
  return `${hours}h ${minutes}m`;
};

export const formatHoldingDuration = (milliseconds: number | null) => {
  if (milliseconds === null || !Number.isFinite(milliseconds) || milliseconds < 0) return '—';
  if (milliseconds === 0) return '0m';
  const minutes = milliseconds / 60_000;
  if (minutes < 60) return `${Math.max(1, Math.round(minutes))}m`;
  const hours = minutes / 60;
  if (hours < 24) return `${hours.toFixed(hours < 10 ? 1 : 0)}h`;
  const days = hours / 24;
  return `${days.toFixed(days < 10 ? 1 : 0)}d`;
};

export const accessibleValueLabel = (value: string) => {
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
    default: {
      // These are labels for a state parsed from an API response, so an unknown one must
      // render something rather than throw -- but adding a BacktesterRunState now fails the
      // build instead of silently returning undefined (code.md 2.4).
      const unhandled: never = run.state;
      void unhandled;
      return 'Unknown';
    }
  }
};

export const rowStatusLabel = (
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
    case 'queued':
      return 'Queued';
    default: {
      const unhandled: never = status;
      void unhandled;
      return 'Queued';
    }
  }
};
