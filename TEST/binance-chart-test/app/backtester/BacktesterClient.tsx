'use client';

import Link from 'next/link';
import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import { DEFAULT_PROSCRIPT_SOURCE } from '@/lib/strategy';
import { readProScriptDiagnostic, type ProScriptDiagnostic } from '@/lib/proscriptDiagnostics';
import { ProScriptEditor } from '@/components/strategy/ProScriptEditor';
import labStyles from '@/components/strategy/StrategyLab.module.css';
import {
  BacktesterApiError,
  cancelBacktesterRun,
  createBacktesterRun,
  getBacktesterResults,
  getBacktesterRun,
  getBacktesterTrades,
  searchBacktesterUniverse,
  type BacktesterResultRow,
  type BacktesterResultsPage,
  type BacktesterRun,
  type BacktesterSidePerformance,
  type BacktesterScope,
  type BacktesterSortDirection,
  type BacktesterSummary,
  type BacktesterTradeSort,
  type BacktesterTradesPage,
  type UniverseResponse,
  type UniverseSecurity,
} from './api';
import { UniverseSelectorDialog } from './UniverseSelectorDialog';
import { AuthGate } from '@/components/auth/AuthGate';
import styles from './backtester.module.css';

type MobileView = 'editor' | 'results';
type ResultTab = 'overview' | 'symbols' | 'trades' | 'guide';
type ResultStatusFilter = 'all' | 'success' | 'error' | 'queued';
type ReportExportFormat = 'csv' | 'pdf';

const SOURCE_STORAGE_KEY = 'procharting.proscript.source.v1';
const RUN_STORAGE_KEY = 'procharting.backtester.current-run.v1';
const POLL_INTERVAL_MS = 2_000;
const DIAGNOSTIC_DEBOUNCE_MS = 220;
const CREATE_RECOVERY_DELAYS_MS = [0, 250, 750, 1_500, 3_000] as const;
const RESULT_PAGE_SIZE = 100;
const MIN_BARS = 100;
const MAX_BARS = 1_000;
const SYMBOL_PATTERN = /^[A-Z0-9][A-Z0-9.-]{0,29}$/;

const EMPTY_UNIVERSE: UniverseResponse = {
  items: [],
  total: 0,
  filteredTotal: 0,
  version: '',
  hash: '',
  offset: 0,
  limit: 1,
  nextOffset: null,
};

const EMPTY_RESULTS: BacktesterResultsPage = {
  items: [],
  total: 0,
  offset: 0,
  limit: RESULT_PAGE_SIZE,
  summary: null,
  nextOffset: null,
};

const EMPTY_TRADES: BacktesterTradesPage = {
  items: [],
  total: 0,
  query: '',
  sort: null,
  direction: 'asc',
  offset: 0,
  limit: RESULT_PAGE_SIZE,
  nextOffset: null,
};

interface TradeSortState {
  column: BacktesterTradeSort;
  direction: BacktesterSortDirection;
}

/**
 * The ledger columns, in render order, each with the direction its *first* click
 * applies. Text reads naturally from A; a number or a timestamp is asked about
 * from the top — nobody opens "Net P&L" to find the smallest loss first.
 */
const TRADE_COLUMNS: ReadonlyArray<{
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

const TIMEFRAME_OPTIONS = [
  { value: '1m', label: '1 minute' },
  { value: '5m', label: '5 minutes' },
  { value: '15m', label: '15 minutes' },
  { value: '30m', label: '30 minutes' },
  { value: '1h', label: '1 hour' },
  { value: '4h', label: '4 hours' },
  { value: '8h', label: '8 hours' },
  { value: '12h', label: '12 hours' },
  { value: '1d', label: '1 day' },
  { value: '1w', label: '1 week' },
  { value: '1M', label: '1 month' },
] as const;
type BacktesterTimeframe = (typeof TIMEFRAME_OPTIONS)[number]['value'];

const TIMEFRAME_RECOMMENDED_BARS: Record<BacktesterTimeframe, number> = {
  '1m': 1_000,
  '5m': 1_000,
  '15m': 1_000,
  '30m': 500,
  '1h': 1_000,
  '4h': 1_000,
  '8h': 900,
  '12h': 500,
  '1d': 1_000,
  '1w': 520,
  '1M': 120,
};

const isBacktesterTimeframe = (value: string): value is BacktesterTimeframe =>
  TIMEFRAME_OPTIONS.some((option) => option.value === value);

const INTEGER_FORMATTER = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 });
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
const UTC_DAY_MS = 86_400_000;
const UTC_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

const parseUtcDateStart = (value: string) => {
  if (!UTC_DATE_PATTERN.test(value)) return null;
  const timestamp = Date.parse(`${value}T00:00:00.000Z`);
  if (!Number.isFinite(timestamp)) return null;
  return new Date(timestamp).toISOString().slice(0, 10) === value ? timestamp : null;
};

const formatUtcDateInput = (value: string | number | null) => {
  if (value === null || value === '') return '';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '' : date.toISOString().slice(0, 10);
};

const formatUtcThroughInput = (exclusiveEnd: string | null) => {
  if (!exclusiveEnd) return '';
  const timestamp = new Date(exclusiveEnd).getTime();
  return Number.isNaN(timestamp) ? '' : formatUtcDateInput(timestamp - 1);
};

const validateUtcDateRange = (from: string, through: string, today: string) => {
  if (
    (from && parseUtcDateStart(from) === null) ||
    (through && parseUtcDateStart(through) === null)
  ) {
    return 'Enter valid UTC dates.';
  }
  if (Boolean(from) !== Boolean(through)) return 'Choose both From and Through dates.';
  if (through > today) return 'Through cannot be in the future.';
  if (from && from > through) return 'From must be on or before Through.';
  return '';
};

const getErrorMessage = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

const persistCurrentRunId = (runId: string | null) => {
  try {
    if (runId) {
      window.localStorage.setItem(RUN_STORAGE_KEY, runId);
    } else {
      window.localStorage.removeItem(RUN_STORAGE_KEY);
    }
  } catch {
    // Run recovery is optional when browser storage is unavailable.
  }
};

const isDefiniteRequestFailure = (error: unknown): error is BacktesterApiError =>
  error instanceof BacktesterApiError && error.status >= 400 && error.status < 500;

const recoverCreatedRun = async (requestId: string, signal?: AbortSignal) => {
  let lastError: unknown = new Error('The run could not be found.');

  for (const delayMs of CREATE_RECOVERY_DELAYS_MS) {
    signal?.throwIfAborted();
    if (delayMs > 0) {
      await new Promise<void>((resolve) => window.setTimeout(resolve, delayMs));
    }
    signal?.throwIfAborted();

    try {
      return await getBacktesterRun(requestId, signal);
    } catch (error) {
      if (signal?.aborted) throw error;
      lastError = error;
      if (isDefiniteRequestFailure(error) && error.status !== 404) throw error;
    }
  }

  throw lastError;
};

const isActiveRun = (run: BacktesterRun | null) =>
  run?.state === 'queued' || run?.state === 'running';

const formatPercent = (value: number | null, digits = 2) =>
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

const runStateLabel = (run: BacktesterRun | null, canRun: boolean) => {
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

const runStatusTone = (run: BacktesterRun | null) => {
  if (!run) return 'ready';
  if (run.state === 'queued' || run.state === 'running') return 'running';
  if (run.state === 'completed') return 'complete';
  if (run.state === 'failed') return 'error';
  return 'partial';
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

const mergeRunSnapshot = (current: BacktesterRun | null, next: BacktesterRun): BacktesterRun => ({
  ...next,
  scope: next.scope ?? current?.scope ?? null,
  timeframe: next.timeframe || current?.timeframe || '',
  requestedBars: next.requestedBars || current?.requestedBars || 0,
  startTime: next.startTime ?? current?.startTime ?? null,
  endTime: next.endTime ?? current?.endTime ?? null,
  asOf: next.asOf || current?.asOf || null,
  universeVersion: next.universeVersion || current?.universeVersion || null,
  summary: next.summary ?? current?.summary ?? null,
});

function BacktesterWorkspace() {
  const titleId = useId();
  const sourceId = useId();
  const dateRangeHintId = useId();
  const dateRangeErrorId = useId();
  const editorMobileTabId = useId();
  const resultsMobileTabId = useId();
  const editorPanelId = useId();
  const resultsPanelId = useId();
  const overviewTabId = useId();
  const symbolsTabId = useId();
  const tradesTabId = useId();
  const guideTabId = useId();
  const overviewPanelId = useId();
  const symbolsPanelId = useId();
  const tradesPanelId = useId();
  const guidePanelId = useId();
  const [source, setSource] = useState(DEFAULT_PROSCRIPT_SOURCE);
  /* State, not a ref: this gates the mirror-to-storage effect below, and a ref
     set while restoring would already read `true` on the very same commit pass,
     when `source` is still the default. It has to be a value that only turns
     true in a render that already carries the restored source. */
  const [sourceRestored, setSourceRestored] = useState(false);
  const [diagnostic, setDiagnostic] = useState<ProScriptDiagnostic | null>(null);
  const [scope, setScope] = useState<BacktesterScope>('selected');
  const [selectedSymbols, setSelectedSymbols] = useState<UniverseSecurity[]>([]);
  const [selectorOpen, setSelectorOpen] = useState(false);
  const [timeframe, setTimeframe] = useState<BacktesterTimeframe>('1d');
  const [bars, setBars] = useState(MAX_BARS);
  const [fromDate, setFromDate] = useState('');
  const [throughDate, setThroughDate] = useState('');
  const [universe, setUniverse] = useState<UniverseResponse>(EMPTY_UNIVERSE);
  const [universeLoading, setUniverseLoading] = useState(true);
  const [universeError, setUniverseError] = useState('');
  const [universeReload, setUniverseReload] = useState(0);
  const [run, setRun] = useState<BacktesterRun | null>(null);
  const [runRestorePending, setRunRestorePending] = useState(true);
  const [runActionPending, setRunActionPending] = useState(false);
  const [actionError, setActionError] = useState('');
  const [mobileView, setMobileView] = useState<MobileView>('editor');
  const [activeTab, setActiveTab] = useState<ResultTab>('overview');
  const [results, setResults] = useState<BacktesterResultsPage>(EMPTY_RESULTS);
  const [resultsLoading, setResultsLoading] = useState(false);
  const [resultsError, setResultsError] = useState('');
  const [resultOffset, setResultOffset] = useState(0);
  const [resultQueryInput, setResultQueryInput] = useState('');
  const [resultQuery, setResultQuery] = useState('');
  const [resultStatus, setResultStatus] = useState<ResultStatusFilter>('all');
  const [trades, setTrades] = useState<BacktesterTradesPage>(EMPTY_TRADES);
  const [tradesLoading, setTradesLoading] = useState(false);
  const [tradesError, setTradesError] = useState('');
  const [tradeOffset, setTradeOffset] = useState(0);
  const [tradeQueryInput, setTradeQueryInput] = useState('');
  const [tradeQuery, setTradeQuery] = useState('');
  const [tradeSort, setTradeSort] = useState<TradeSortState | null>(null);
  const [exportFormat, setExportFormat] = useState<ReportExportFormat | null>(null);
  const [exportError, setExportError] = useState('');
  const [exportStatusMessage, setExportStatusMessage] = useState('');
  const exportControllerRef = useRef<AbortController | null>(null);

  useEffect(() => {
    const root = document.documentElement;
    const previousTheme = root.getAttribute('data-backtester-theme');
    root.setAttribute('data-backtester-theme', 'light');

    return () => {
      if (previousTheme === null) root.removeAttribute('data-backtester-theme');
      else root.setAttribute('data-backtester-theme', previousTheme);
    };
  }, []);

  const activeRun = isActiveRun(run);
  const reportExportAvailable = Boolean(run && !activeRun && run.completed > 0);
  const selectedCount = selectedSymbols.length;
  const displayedSelectedCount = run?.scope === 'selected' ? run.total : selectedCount;
  const displayedAllCount = run?.scope === 'all' ? run.total : universe.total;
  const targetCount = run?.total || (scope === 'all' ? universe.total : selectedCount);
  const todayUtc = formatUtcDateInput(Date.now());
  const dateRangeError = validateUtcDateRange(fromDate, throughDate, todayUtc);
  const dateRangeDescriptionIds = dateRangeError
    ? `${dateRangeHintId} ${dateRangeErrorId}`
    : dateRangeHintId;
  const dateRangeContext = fromDate
    ? `${fromDate} through ${throughDate || '…'} UTC`
    : throughDate
      ? `through ${throughDate} UTC`
      : 'latest completed data';
  const canRun =
    !universeLoading &&
    !runRestorePending &&
    !runActionPending &&
    !dateRangeError &&
    source.trim().length > 0 &&
    bars >= MIN_BARS &&
    bars <= MAX_BARS &&
    (scope === 'all' ? Boolean(universe.version && universe.total > 0) : selectedCount > 0);

  const summary = run?.summary ?? results.summary;
  const completed = run?.completed ?? 0;
  const progressTotal = run?.total || targetCount;
  const progressPercent = progressTotal > 0 ? (completed / progressTotal) * 100 : 0;
  const boundedProgressPercent = Math.min(100, Math.max(0, progressPercent));
  const elapsedSeconds = useMemo(() => {
    if (!run?.startedAt) return 0;
    const start = new Date(run.startedAt).getTime();
    const end = run.finishedAt ? new Date(run.finishedAt).getTime() : Date.now();
    return Math.max(0, (end - start) / 1_000);
  }, [run]);
  const estimatedRemainingSeconds =
    completed >= 5 && elapsedSeconds > 0 && progressTotal > completed
      ? ((progressTotal - completed) * elapsedSeconds) / completed
      : 0;

  const clearCurrentRun = useCallback(() => {
    exportControllerRef.current?.abort();
    exportControllerRef.current = null;
    setRun(null);
    setResults(EMPTY_RESULTS);
    setTrades(EMPTY_TRADES);
    setTradesLoading(false);
    setActionError('');
    setResultsError('');
    setTradesError('');
    setResultOffset(0);
    setTradeOffset(0);
    setTradeSort(null);
    setExportFormat(null);
    setExportError('');
    setExportStatusMessage('');
    persistCurrentRunId(null);
  }, []);

  useEffect(
    () => () => {
      exportControllerRef.current?.abort();
    },
    [],
  );

  useEffect(() => {
    const controller = new AbortController();
    let savedRunId = '';
    try {
      const savedSource = window.localStorage.getItem(SOURCE_STORAGE_KEY);
      if (savedSource) setSource(savedSource);
      savedRunId = window.localStorage.getItem(RUN_STORAGE_KEY)?.trim() ?? '';
    } catch {
      // Persistence is optional; the editor and new runs remain usable when storage is blocked.
    } finally {
      setSourceRestored(true);
    }

    const params = new URLSearchParams(window.location.search);
    const contextSymbol = params.get('symbol')?.trim().toUpperCase() ?? '';
    if (SYMBOL_PATTERN.test(contextSymbol)) {
      setSelectedSymbols([{ symbol: contextSymbol, name: contextSymbol, exchange: 'US' }]);
    }
    const contextTimeframe = params.get('timeframe')?.trim() ?? '';
    if (isBacktesterTimeframe(contextTimeframe)) {
      setTimeframe(contextTimeframe);
      setBars(TIMEFRAME_RECOMMENDED_BARS[contextTimeframe]);
    }

    if (!savedRunId) {
      setRunRestorePending(false);
      return () => controller.abort();
    }

    void recoverCreatedRun(savedRunId, controller.signal)
      .then((restoredRun) => {
        setRun(restoredRun);
        if (restoredRun.scope) setScope(restoredRun.scope);
        if (restoredRun.requestedBars > 0) setBars(restoredRun.requestedBars);
        if (isBacktesterTimeframe(restoredRun.timeframe)) {
          setTimeframe(restoredRun.timeframe);
        }
        setFromDate(formatUtcDateInput(restoredRun.startTime));
        setThroughDate(formatUtcThroughInput(restoredRun.endTime));
        setActiveTab('overview');
        setMobileView('results');
      })
      .catch((error: unknown) => {
        if (error instanceof DOMException && error.name === 'AbortError') return;
        if (isDefiniteRequestFailure(error)) {
          persistCurrentRunId(null);
          setActionError(`Saved run could not be restored. ${getErrorMessage(error)}`);
        } else {
          setActionError(
            `Saved run could not be reached. Reload to reconnect. ${getErrorMessage(error)}`,
          );
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setRunRestorePending(false);
      });

    return () => controller.abort();
  }, []);

  /* Runs for the first time on the render that the restore above produced, so
     the default placeholder is never written over a saved script. */
  useEffect(() => {
    if (!sourceRestored) return;
    try {
      window.localStorage.setItem(SOURCE_STORAGE_KEY, source);
    } catch {
      // The run never depends on browser storage.
    }
  }, [source, sourceRestored]);

  /* Compile locally just to find where the source breaks, so a syntax error is
     marked on its line as it is typed instead of coming back as a failed run.
     Debounced: the compiler is cheap but not free, and a diagnostic that flickers
     mid-word is noise. The source is frozen during a run, so is its diagnostic. */
  useEffect(() => {
    if (activeRun || runRestorePending) {
      setDiagnostic(null);
      return;
    }
    const timer = window.setTimeout(
      () => setDiagnostic(readProScriptDiagnostic(source)),
      DIAGNOSTIC_DEBOUNCE_MS,
    );
    return () => window.clearTimeout(timer);
  }, [activeRun, runRestorePending, source]);

  useEffect(() => {
    const controller = new AbortController();
    setUniverseLoading(true);
    setUniverseError('');
    void searchBacktesterUniverse('', 1, controller.signal)
      .then(setUniverse)
      .catch((error: unknown) => {
        if (error instanceof DOMException && error.name === 'AbortError') return;
        setUniverse(EMPTY_UNIVERSE);
        setUniverseError(getErrorMessage(error));
      })
      .finally(() => {
        if (!controller.signal.aborted) setUniverseLoading(false);
      });
    return () => controller.abort();
  }, [universeReload]);

  useEffect(() => {
    if (!run || !isActiveRun(run)) return;
    const controller = new AbortController();
    let timeout: number | undefined;
    let mounted = true;

    const poll = async () => {
      try {
        const nextRun = await getBacktesterRun(run.id, controller.signal);
        if (!mounted) return;
        setRun((current) => mergeRunSnapshot(current, nextRun));
        setActionError(nextRun.error ?? '');
        if (isActiveRun(nextRun)) {
          timeout = window.setTimeout(poll, POLL_INTERVAL_MS);
        }
      } catch (error) {
        if (!mounted || (error instanceof DOMException && error.name === 'AbortError')) return;
        setActionError(`Progress refresh failed. ${getErrorMessage(error)}`);
        timeout = window.setTimeout(poll, POLL_INTERVAL_MS);
      }
    };

    timeout = window.setTimeout(poll, POLL_INTERVAL_MS);
    return () => {
      mounted = false;
      controller.abort();
      if (timeout !== undefined) window.clearTimeout(timeout);
    };
  }, [run?.id, run?.state]);

  useEffect(() => {
    if (!run?.id) {
      setResults(EMPTY_RESULTS);
      return;
    }
    const controller = new AbortController();
    setResultsLoading(true);
    setResultsError('');
    void getBacktesterResults(
      run.id,
      {
        offset: resultOffset,
        limit: RESULT_PAGE_SIZE,
        query: resultQuery,
        status: resultStatus,
      },
      controller.signal,
    )
      .then(setResults)
      .catch((error: unknown) => {
        if (error instanceof DOMException && error.name === 'AbortError') return;
        setResultsError(getErrorMessage(error));
      })
      .finally(() => {
        if (!controller.signal.aborted) setResultsLoading(false);
      });
    return () => controller.abort();
  }, [resultOffset, resultQuery, resultStatus, run?.completed, run?.id, run?.state]);

  useEffect(() => {
    if (!run?.id) {
      setTrades(EMPTY_TRADES);
      setTradesLoading(false);
      return;
    }
    if (activeTab !== 'trades') {
      setTradesLoading(false);
      return;
    }
    const controller = new AbortController();
    setTradesLoading(true);
    setTradesError('');
    void getBacktesterTrades(
      run.id,
      {
        offset: tradeOffset,
        limit: RESULT_PAGE_SIZE,
        query: tradeQuery,
        sort: tradeSort?.column ?? null,
        direction: tradeSort?.direction ?? 'asc',
      },
      controller.signal,
    )
      .then(setTrades)
      .catch((error: unknown) => {
        if (error instanceof DOMException && error.name === 'AbortError') return;
        setTradesError(getErrorMessage(error));
      })
      .finally(() => {
        if (!controller.signal.aborted) setTradesLoading(false);
      });
    return () => controller.abort();
  }, [
    activeTab,
    run?.completed,
    run?.id,
    run?.state,
    tradeOffset,
    tradeQuery,
    tradeSort?.column,
    tradeSort?.direction,
  ]);

  // Sorting reorders the whole ledger server-side, so the reader is no longer on
  // the page they were on — page 3 of "by date" has nothing to do with page 3 of
  // "by net P&L". Send them back to the top of the new order.
  const handleTradeSort = useCallback((column: BacktesterTradeSort) => {
    setTradeOffset(0);
    setTradeSort((current) =>
      current?.column === column
        ? { column, direction: current.direction === 'asc' ? 'desc' : 'asc' }
        : {
            column,
            direction: TRADE_COLUMNS.find((entry) => entry.sort === column)?.first ?? 'asc',
          },
    );
  }, []);

  const handleScopeChange = (nextScope: BacktesterScope) => {
    if (activeRun || runRestorePending) return;
    if (nextScope === 'selected' && selectedSymbols.length === 0) setSelectorOpen(true);
    setScope(nextScope);
    clearCurrentRun();
  };

  const handleTimeframeChange = (nextTimeframe: string) => {
    if (activeRun || runRestorePending) return;
    if (!isBacktesterTimeframe(nextTimeframe)) return;
    setBars((currentBars) =>
      currentBars === TIMEFRAME_RECOMMENDED_BARS[timeframe]
        ? TIMEFRAME_RECOMMENDED_BARS[nextTimeframe]
        : currentBars,
    );
    setTimeframe(nextTimeframe);
    clearCurrentRun();
  };

  const handleBarsChange = (nextBars: number) => {
    if (activeRun || runRestorePending) return;
    setBars(nextBars);
    clearCurrentRun();
  };

  const handleFromDateChange = (nextDate: string) => {
    if (activeRun || runRestorePending) return;
    setFromDate(nextDate);
    clearCurrentRun();
  };

  const handleThroughDateChange = (nextDate: string) => {
    if (activeRun || runRestorePending) return;
    setThroughDate(nextDate);
    clearCurrentRun();
  };

  const startRun = useCallback(async () => {
    if (!canRun || activeRun) return;
    setRunActionPending(true);
    clearCurrentRun();
    setResultQuery('');
    setResultQueryInput('');
    setResultStatus('all');
    setTradeQuery('');
    setTradeQueryInput('');
    setActiveTab('symbols');
    setMobileView('results');
    const requestId = window.crypto.randomUUID();
    const startTime = fromDate ? parseUtcDateStart(fromDate)! : undefined;
    const endTime = throughDate ? parseUtcDateStart(throughDate)! + UTC_DAY_MS : undefined;
    persistCurrentRunId(requestId);
    try {
      const nextRun = await createBacktesterRun({
        requestId,
        scope,
        ...(scope === 'selected' ? { symbols: selectedSymbols.map((stock) => stock.symbol) } : {}),
        universeVersion: universe.version,
        source,
        timeframe,
        bars,
        ...(startTime === undefined ? {} : { startTime }),
        ...(endTime === undefined ? {} : { endTime }),
      });
      setRun(nextRun);
      persistCurrentRunId(nextRun.id);
    } catch (error) {
      if (isDefiniteRequestFailure(error)) {
        persistCurrentRunId(null);
        setActionError(getErrorMessage(error));
        return;
      }

      try {
        const recoveredRun = await recoverCreatedRun(requestId);
        setRun(recoveredRun);
        setActionError(recoveredRun.error ?? '');
        persistCurrentRunId(recoveredRun.id);
      } catch (recoveryError) {
        if (isDefiniteRequestFailure(recoveryError)) {
          persistCurrentRunId(null);
          setActionError(`Run was not created. ${getErrorMessage(error)}`);
        } else {
          setActionError(
            `Run creation could not be confirmed. Reload to reconnect. ${getErrorMessage(error)}`,
          );
        }
      }
    } finally {
      setRunActionPending(false);
    }
  }, [
    activeRun,
    bars,
    canRun,
    clearCurrentRun,
    fromDate,
    scope,
    selectedSymbols,
    source,
    timeframe,
    throughDate,
    universe.version,
  ]);

  const cancelRun = async () => {
    if (!run || !activeRun || runActionPending) return;
    setRunActionPending(true);
    setActionError('');
    try {
      const cancelledRun = await cancelBacktesterRun(run.id);
      setRun((current) => mergeRunSnapshot(current, cancelledRun));
    } catch (error) {
      setActionError(getErrorMessage(error));
    } finally {
      setRunActionPending(false);
    }
  };

  const handleRunAction = () => {
    if (activeRun) {
      void cancelRun();
    } else {
      void startRun();
    }
  };

  const requestReportExport = async (format: ReportExportFormat) => {
    if (!run || activeRun || run.completed === 0 || exportFormat) return;
    const controller = new AbortController();
    exportControllerRef.current?.abort();
    exportControllerRef.current = controller;
    setExportFormat(format);
    setExportError('');
    setExportStatusMessage('');
    const downloadUrl = `/api/backtester/runs/${run.id}/export/${format}`;

    try {
      const response = await fetch(`${downloadUrl}?preflight=1`, {
        cache: 'no-store',
        signal: controller.signal,
      });
      const payload = (await response.json().catch(() => null)) as {
        available?: unknown;
        error?: unknown;
      } | null;
      if (!response.ok) {
        throw new Error(
          typeof payload?.error === 'string'
            ? payload.error
            : `Report export failed with HTTP ${response.status}.`,
        );
      }
      if (payload?.available !== true) {
        throw new Error('Report export did not become available.');
      }
      controller.signal.throwIfAborted();
      const link = document.createElement('a');
      link.href = downloadUrl;
      link.download = '';
      link.hidden = true;
      document.body.append(link);
      link.click();
      link.remove();
      setExportStatusMessage(`${format.toUpperCase()} report download requested.`);
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') return;
      setExportError(getErrorMessage(error));
    } finally {
      if (exportControllerRef.current === controller) {
        exportControllerRef.current = null;
        setExportFormat(null);
      }
    }
  };

  const updateSource = (nextSource: string) => {
    if (activeRun || runRestorePending) return;
    setSource(nextSource);
    clearCurrentRun();
  };

  /* Tab-to-indent belongs to the editor; the run shortcut belongs to the page. */
  const handleSourceKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
      event.preventDefault();
      void startRun();
    }
  };

  const applyResultSearch = (event: FormEvent) => {
    event.preventDefault();
    setResultOffset(0);
    setResultQuery(resultQueryInput.trim());
  };

  const applyTradeSearch = (event: FormEvent) => {
    event.preventDefault();
    setTradeOffset(0);
    setTradeQuery(tradeQueryInput.trim());
  };

  const resultTabs: Array<{ id: ResultTab; label: string; tabId: string; panelId: string }> = [
    { id: 'overview', label: 'Overview', tabId: overviewTabId, panelId: overviewPanelId },
    { id: 'symbols', label: 'Symbols', tabId: symbolsTabId, panelId: symbolsPanelId },
    { id: 'trades', label: 'Trades', tabId: tradesTabId, panelId: tradesPanelId },
    { id: 'guide', label: 'Language guide', tabId: guideTabId, panelId: guidePanelId },
  ];

  const runButtonLabel = activeRun
    ? 'Cancel run'
    : targetCount > 0
      ? `Run ${INTEGER_FORMATTER.format(targetCount)}`
      : 'Run backtest';

  return (
    <main className={`chart-terminal ${styles.page}`} data-theme="light">
      <section
        aria-labelledby={titleId}
        className={styles.workbench}
        data-has-run={run ? 'true' : undefined}
      >
        {/* One command bar per page: brand, title, status and the single filled
            accent action share a 48px band (design/DESIGN.md § Workbench). */}
        <header className={`${labStyles.header} ${styles.workbenchHeader}`}>
          <div className={styles.brandLockup}>
            <span aria-hidden="true" className={styles.brandMark}>
              P
            </span>
            <span className={styles.brandCopy}>ProCharting</span>
          </div>
          <span aria-hidden="true" className={styles.railDivider} />
          <div className={labStyles.titleGroup}>
            <h1 className={labStyles.title} id={titleId}>
              Advanced backtesting
            </h1>
            <span className={labStyles.languageBadge}>ProScript v1 · not Pine</span>
          </div>
          <span className={labStyles.headerSpacer} />
          <span
            className={`${labStyles.runStatus} ${styles.status}`}
            data-status={runStatusTone(run)}
            role="status"
          >
            <span aria-hidden="true" className={`${labStyles.statusDot} ${styles.statusDot}`} />
            <span>{dateRangeError && !run ? 'Fix dates' : runStateLabel(run, canRun)}</span>
          </span>
          <button
            aria-keyshortcuts="Control+Enter Meta+Enter"
            aria-label={
              activeRun
                ? 'Cancel advanced backtest run'
                : `Run backtest on ${INTEGER_FORMATTER.format(targetCount)} ${
                    targetCount === 1 ? 'symbol' : 'symbols'
                  }`
            }
            className={`${labStyles.runButton} ${styles.runButton}`}
            disabled={activeRun ? runActionPending : !canRun}
            onClick={handleRunAction}
            type="button"
          >
            {runActionPending ? 'Working…' : runButtonLabel}
          </button>
          <Link aria-label="Back to chart" className={styles.backLink} href="/">
            <span aria-hidden="true">←</span>
            <span>Back to chart</span>
          </Link>
        </header>

        {/* The rail is a bar, so it obeys the bar grammar: 0-gap clusters split by
            `divider`, never a loose row of eight controls. */}
        <div className={`${labStyles.executionRail} ${styles.executionRail}`}>
          <div className={styles.railCluster}>
          <fieldset
            className={styles.scopeSwitcher}
            disabled={activeRun || runActionPending || runRestorePending}
          >
            <legend className={labStyles.srOnly}>Backtest universe</legend>
            <label>
              <input
                checked={scope === 'selected'}
                name="backtester-scope"
                onChange={() => handleScopeChange('selected')}
                type="radio"
              />
              <span>Selected {INTEGER_FORMATTER.format(displayedSelectedCount)}</span>
            </label>
            <label>
              <input
                checked={scope === 'all'}
                name="backtester-scope"
                onChange={() => handleScopeChange('all')}
                type="radio"
              />
              <span>
                All {universeLoading && !run ? '…' : INTEGER_FORMATTER.format(displayedAllCount)}
              </span>
            </label>
          </fieldset>

          {scope === 'selected' ? (
            <button
              className={styles.chooseSymbolsButton}
              disabled={activeRun || runActionPending || runRestorePending}
              onClick={() => setSelectorOpen(true)}
              type="button"
            >
              Choose symbols
            </button>
          ) : null}
          </div>

          <span aria-hidden="true" className={styles.railDivider} />

          <div className={styles.railCluster}>
          <label className={styles.compactField}>
            <span>Timeframe</span>
            <select
              aria-describedby={scope === 'all' ? `${titleId}-coverage-note` : undefined}
              disabled={activeRun || runActionPending || runRestorePending}
              onChange={(event) => handleTimeframeChange(event.target.value)}
              value={timeframe}
            >
              {TIMEFRAME_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </label>

          <label className={styles.compactField}>
            <span>Bars</span>
            <input
              disabled={activeRun || runActionPending || runRestorePending}
              max={MAX_BARS}
              min={MIN_BARS}
              onChange={(event) => handleBarsChange(Number(event.target.value))}
              step={100}
              type="number"
              value={bars}
            />
          </label>
          </div>

          <span aria-hidden="true" className={styles.railDivider} />

          <fieldset
            aria-describedby={dateRangeDescriptionIds}
            className={styles.dateRange}
            disabled={activeRun || runActionPending || runRestorePending}
          >
            <legend className={labStyles.srOnly}>UTC backtest date range</legend>
            <span className={styles.dateRangeMeta}>
              <span aria-hidden="true" className={styles.dateRangeLabel}>
                UTC range
              </span>
              <span className={styles.dateRangeHint} id={dateRangeHintId}>
                Optional · inclusive · Bars cap
              </span>
            </span>
            <label className={`${styles.compactField} ${styles.dateField}`}>
              <span>From</span>
              <input
                aria-invalid={dateRangeError ? true : undefined}
                max={throughDate || todayUtc}
                onChange={(event) => handleFromDateChange(event.target.value)}
                type="date"
                value={fromDate}
              />
            </label>
            <label className={`${styles.compactField} ${styles.dateField}`}>
              <span>Through</span>
              <input
                aria-invalid={dateRangeError ? true : undefined}
                max={todayUtc}
                min={fromDate || undefined}
                onChange={(event) => handleThroughDateChange(event.target.value)}
                type="date"
                value={throughDate}
              />
            </label>
            {dateRangeError ? (
              <span className={styles.dateRangeError} id={dateRangeErrorId} role="alert">
                {dateRangeError}
              </span>
            ) : null}
          </fieldset>

          <span className={styles.runContext}>
            {universeError ? (
              <>
                Universe unavailable
                <button onClick={() => setUniverseReload((value) => value + 1)} type="button">
                  Retry
                </button>
              </>
            ) : scope === 'all' ? (
              <span id={`${titleId}-coverage-note`}>
                Cache only—every completed cached provider bar is executed.{' '}
                {fromDate
                  ? 'The dated 90% gate uses a scheduled US-session estimate only as a minimum total-row floor; it does not filter sessions or prove regular-session completeness. '
                  : 'Symbols need at least 90% of Bars. '}
                Provider/session mix may differ by symbol, especially intraday. Bars caps each
                symbol · {dateRangeContext} · Current US listings · {timeframe} · universe{' '}
                {run?.universeVersion || universe.version || 'loading'}
              </span>
            ) : (
              // Wrapped so `text-overflow: ellipsis` has an element to apply to —
              // a bare text node in a flex row is clipped without the ellipsis.
              <span>
                {`${INTEGER_FORMATTER.format(displayedSelectedCount)} selected · up to ${INTEGER_FORMATTER.format(
                  bars,
                )} cached completed bars each · ${dateRangeContext}`}
              </span>
            )}
          </span>

          {run ? (
            <span
              aria-label="Backtest progress"
              aria-valuemax={Math.max(progressTotal, 1)}
              aria-valuemin={0}
              aria-valuenow={Math.min(completed, Math.max(progressTotal, 1))}
              aria-valuetext={`${INTEGER_FORMATTER.format(completed)} of ${INTEGER_FORMATTER.format(
                progressTotal,
              )} symbols processed`}
              className={styles.progressRail}
              role="progressbar"
            >
              <span style={{ width: `${boundedProgressPercent}%` }} />
            </span>
          ) : null}
        </div>

        {run ? (
          <dl
            aria-label="Backtest run statistics"
            className={`${labStyles.ledger} ${styles.liveProgressStats}`}
          >
            <Metric
              detail={`of ${INTEGER_FORMATTER.format(progressTotal)}`}
              label="Processed"
              value={INTEGER_FORMATTER.format(run.completed)}
            />
            <Metric label="Progress" value={formatPercent(boundedProgressPercent, 1)} />
            <Metric label="Successful" value={INTEGER_FORMATTER.format(run.succeeded)} />
            <Metric
              label="Failed"
              tone={run.failed > 0 ? 'negative' : undefined}
              value={INTEGER_FORMATTER.format(run.failed)}
            />
          </dl>
        ) : null}

        <div className={`${labStyles.content} ${styles.content}`}>
          <div
            aria-label="Backtester workspace"
            className={labStyles.mobileSwitcher}
            role="tablist"
          >
            <button
              aria-controls={editorPanelId}
              aria-selected={mobileView === 'editor'}
              className={labStyles.mobileTab}
              id={editorMobileTabId}
              onClick={() => setMobileView('editor')}
              role="tab"
              type="button"
            >
              Editor
            </button>
            <button
              aria-controls={resultsPanelId}
              aria-selected={mobileView === 'results'}
              className={labStyles.mobileTab}
              id={resultsMobileTabId}
              onClick={() => setMobileView('results')}
              role="tab"
              type="button"
            >
              Results
            </button>
          </div>

          <div
            className={`${labStyles.workspace} ${styles.workspace}`}
            data-mobile-view={mobileView}
          >
            <section
              aria-labelledby={editorMobileTabId}
              className={labStyles.editor}
              id={editorPanelId}
              role="tabpanel"
            >
              <div className={labStyles.paneHeader}>
                <label className={labStyles.sourceLabel} htmlFor={sourceId}>
                  ProScript strategy source
                </label>
                <span className={labStyles.paneHeaderSpacer} />
                <button
                  className={`${labStyles.editorAction} ${styles.editorAction}`}
                  disabled={activeRun}
                  onClick={() => updateSource(DEFAULT_PROSCRIPT_SOURCE)}
                  type="button"
                >
                  Restore example
                </button>
              </div>
              <ProScriptEditor
                describedBy={`${sourceId}-hint`}
                diagnostic={diagnostic}
                disabled={activeRun || runRestorePending}
                id={sourceId}
                onChange={updateSource}
                onKeyDown={handleSourceKeyDown}
                value={source}
              />
              <div className={labStyles.editorFooter} id={`${sourceId}-hint`}>
                <span>Saved in this browser</span>
                <span>{source.split('\n').length} lines · Ctrl/⌘ Enter to run</span>
              </div>
            </section>

            <section
              aria-busy={activeRun || resultsLoading || tradesLoading || exportFormat !== null}
              aria-labelledby={resultsMobileTabId}
              className={labStyles.results}
              id={resultsPanelId}
              role="tabpanel"
            >
              <div className={styles.resultsHeader}>
                <div
                  aria-label="Advanced backtest results"
                  className={`${labStyles.tabs} ${styles.resultTabs}`}
                  role="tablist"
                >
                  {resultTabs.map((tab) => (
                    <button
                      aria-controls={tab.panelId}
                      aria-selected={activeTab === tab.id}
                      className={labStyles.tab}
                      id={tab.tabId}
                      key={tab.id}
                      onClick={() => setActiveTab(tab.id)}
                      role="tab"
                      type="button"
                    >
                      {tab.label}
                    </button>
                  ))}
                </div>

                {reportExportAvailable ? (
                  <div
                    aria-label="Export backtest report"
                    className={styles.exportActions}
                    role="group"
                  >
                    <button
                      aria-busy={exportFormat === 'csv'}
                      aria-label="Export backtest report as CSV"
                      className={styles.exportButton}
                      disabled={exportFormat !== null}
                      onClick={() => void requestReportExport('csv')}
                      type="button"
                    >
                      {exportFormat === 'csv' ? 'Checking…' : 'CSV'}
                    </button>
                    <button
                      aria-busy={exportFormat === 'pdf'}
                      aria-label="Export backtest report as PDF"
                      className={styles.exportButton}
                      disabled={exportFormat !== null}
                      onClick={() => void requestReportExport('pdf')}
                      type="button"
                    >
                      {exportFormat === 'pdf' ? 'Checking…' : 'PDF'}
                    </button>
                  </div>
                ) : null}

                <span aria-live="polite" className={labStyles.srOnly} role="status">
                  {exportStatusMessage}
                </span>
              </div>

              <div className={labStyles.resultBody}>
                {exportError ? (
                  <div className={labStyles.errorBanner} role="alert">
                    <span className={labStyles.errorLabel}>Export unavailable</span>
                    <span>{exportError}</span>
                  </div>
                ) : null}

                {actionError ? (
                  <div className={labStyles.errorBanner} role="alert">
                    <span className={labStyles.errorLabel}>Backtest error</span>
                    <span>{actionError}</span>
                  </div>
                ) : null}

                {resultsError && activeTab === 'symbols' ? (
                  <div className={labStyles.errorBanner} role="alert">
                    <span className={labStyles.errorLabel}>Results unavailable</span>
                    <span>{resultsError}</span>
                  </div>
                ) : null}

                {tradesError && activeTab === 'trades' ? (
                  <div className={labStyles.errorBanner} role="alert">
                    <span className={labStyles.errorLabel}>Trades unavailable</span>
                    <span>{tradesError}</span>
                  </div>
                ) : null}

                {activeTab === 'overview' ? (
                  <OverviewPanel
                    elapsedSeconds={elapsedSeconds}
                    estimatedRemainingSeconds={estimatedRemainingSeconds}
                    onChooseSymbols={() => setSelectorOpen(true)}
                    panelId={overviewPanelId}
                    run={run}
                    scope={scope}
                    summary={summary}
                    tabId={overviewTabId}
                    targetCount={targetCount}
                  />
                ) : null}

                {activeTab === 'symbols' ? (
                  <SymbolsPanel
                    filter={resultStatus}
                    loading={resultsLoading}
                    offset={resultOffset}
                    onFilterChange={(nextFilter) => {
                      setResultOffset(0);
                      setResultStatus(nextFilter);
                    }}
                    onNext={() =>
                      setResultOffset(
                        results.nextOffset ??
                          Math.min(results.total, resultOffset + RESULT_PAGE_SIZE),
                      )
                    }
                    onPrevious={() => setResultOffset(Math.max(0, resultOffset - RESULT_PAGE_SIZE))}
                    onQueryChange={setResultQueryInput}
                    onSearch={applyResultSearch}
                    panelId={symbolsPanelId}
                    query={resultQueryInput}
                    results={results}
                    run={run}
                    runTimeframe={run?.timeframe || timeframe}
                    tabId={symbolsTabId}
                  />
                ) : null}

                {activeTab === 'trades' ? (
                  <TradesPanel
                    loading={tradesLoading}
                    offset={tradeOffset}
                    onNext={() =>
                      setTradeOffset(
                        trades.nextOffset ?? Math.min(trades.total, tradeOffset + RESULT_PAGE_SIZE),
                      )
                    }
                    onPrevious={() => setTradeOffset(Math.max(0, tradeOffset - RESULT_PAGE_SIZE))}
                    onQueryChange={setTradeQueryInput}
                    onSearch={applyTradeSearch}
                    onSort={handleTradeSort}
                    panelId={tradesPanelId}
                    query={tradeQueryInput}
                    requestedQuery={tradeQuery}
                    run={run}
                    sort={tradeSort}
                    tabId={tradesTabId}
                    trades={trades}
                  />
                ) : null}

                {activeTab === 'guide' ? (
                  <GuidePanel panelId={guidePanelId} tabId={guideTabId} />
                ) : null}
              </div>
            </section>
          </div>
        </div>
      </section>

      <UniverseSelectorDialog
        onApply={(symbols) => {
          setSelectedSymbols(symbols);
          setSelectorOpen(false);
          setScope('selected');
          clearCurrentRun();
        }}
        onCancel={() => setSelectorOpen(false)}
        open={selectorOpen}
        selected={selectedSymbols}
        universeTotal={universe.total}
      />
    </main>
  );
}

function OverviewPanel({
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

function SymbolsPanel({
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
    <th aria-sort={active ? (direction === 'asc' ? 'ascending' : 'descending') : 'none'} scope="col">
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

function TradesPanel({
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

function GuidePanel({ panelId, tabId }: { panelId: string; tabId: string }) {
  return (
    <div aria-labelledby={tabId} className={labStyles.guide} id={panelId} role="tabpanel">
      <p className={labStyles.guideIntro}>
        Advanced runs freeze one ProScript source, universe version, cutoff, timeframe, and bar
        limit so every symbol is evaluated on the same request definition.
      </p>
      <section className={labStyles.guideSection}>
        <h3>Selected</h3>
        <p>
          Search the current US-listed universe and choose a focused symbol set. Selected runs may
          use any supported timeframe.
        </p>
      </section>
      <section className={labStyles.guideSection}>
        <h3>All US-listed</h3>
        <p>
          Full-universe runs use the exact displayed universe version and any supported timeframe.
          The listing set is present-day and does not reconstruct historical membership.
        </p>
      </section>
      <section className={labStyles.guideSection}>
        <h3>Execution</h3>
        <p>
          Jobs execute every completed provider bar already in the market-data cache and never fetch
          during a run. Signals are evaluated at bar close and fill at the next bar open.
          Full-universe latest-data runs require 90% of Bars. For a dated run, a scheduled
          US-session estimate sets only the minimum total cached-row count; it does not filter
          sessions, normalize providers, or prove regular-session completeness. Provider/session
          composition can differ by symbol, especially intraday. Insufficient symbols stay visible
          as failed rows and are excluded from summary ratios.
        </p>
      </section>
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

function Metric({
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

function EmptyState({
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

/**
 * The backtester sits outside the free tier — a signed-out visitor gets the
 * daily chart and drawing tools on `/`, and this page behind an account wall.
 */
export function BacktesterClient() {
  return (
    <AuthGate feature="the Backtester">
      <BacktesterWorkspace />
    </AuthGate>
  );
}
