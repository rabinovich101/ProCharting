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
} from 'react';
import { ProChartingLogo } from '@/components/brand-logo';
import { DEFAULT_PROSCRIPT_SOURCE } from '@/lib/strategy';
import { BACKTESTER_MAX_BARS } from '@/lib/mcp/backtesterVocabulary';
import { readProScriptDiagnostic, type ProScriptDiagnostic } from '@/lib/proscriptDiagnostics';
import { ProScriptEditor } from '@/features/strategy/components/ProScriptEditor';
import labStyles from '@/features/strategy/components/StrategyLab.module.css';
import {
  BacktesterApiError,
  BacktesterResponseError,
  cancelBacktesterRun,
  createBacktesterRun,
  getBacktesterResults,
  getBacktesterRun,
  getBacktesterTrades,
  searchBacktesterUniverse,
  type BacktesterResultsPage,
  type BacktesterRun,
  type BacktesterScope,
  type BacktesterStrategyLanguage,
  type BacktesterTradeSort,
  type BacktesterTradesPage,
  type UniverseResponse,
  type UniverseSecurity,
} from '../api';
import { UniverseSelectorDialog } from './UniverseSelectorDialog';
import { GuidePanel, Metric, OverviewPanel } from './BacktesterResults';
import { SymbolsPanel } from './BacktesterSymbolsPanel';
import { TradesPanel } from './BacktesterTradesPanel';
import {
  INTEGER_FORMATTER,
  TRADE_COLUMNS,
  formatPercent,
  formatUtcDateInput,
  formatUtcThroughInput,
  isActiveRun,
  runStateLabel,
  type ResultStatusFilter,
  type TradeSortState,
} from '../resultPresentation';
import { AuthGate } from '@/features/auth/components/AuthGate';
import { getSupabaseBrowserClient } from '@/features/auth/lib/supabaseBrowserClient';
import styles from '../backtester.module.css';
import { DEFAULT_PYTHON_STRATEGY_SOURCE } from '../pythonStrategy';

type MobileView = 'editor' | 'results';
type ResultTab = 'overview' | 'symbols' | 'trades' | 'guide';
type ReportExportFormat = 'csv' | 'pdf';

const SOURCE_STORAGE_KEY = 'procharting.proscript.source.v1';
const PYTHON_SOURCE_STORAGE_KEY = 'procharting.python-strategy.source.v1';
const LANGUAGE_STORAGE_KEY = 'procharting.backtester.language.v1';
const RUN_STORAGE_KEY = 'procharting.backtester.current-run.v1';
const POLL_INTERVAL_MS = 2_000;
const DIAGNOSTIC_DEBOUNCE_MS = 220;
const CREATE_RECOVERY_DELAYS_MS = [0, 250, 750, 1_500, 3_000] as const;
const RESULT_PAGE_SIZE = 100;
const MIN_BARS = 100;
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

const UTC_DAY_MS = 86_400_000;
const UTC_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

const parseUtcDateStart = (value: string) => {
  if (!UTC_DATE_PATTERN.test(value)) return null;
  const timestamp = Date.parse(`${value}T00:00:00.000Z`);
  if (!Number.isFinite(timestamp)) return null;
  return new Date(timestamp).toISOString().slice(0, 10) === value ? timestamp : null;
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

const isUnusableRunResponse = (error: unknown): error is BacktesterResponseError =>
  error instanceof BacktesterResponseError;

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
      if (isUnusableRunResponse(error)) throw error;
      if (isDefiniteRequestFailure(error) && error.status !== 404) throw error;
    }
  }

  throw lastError;
};

const runStatusTone = (run: BacktesterRun | null) => {
  if (!run) return 'ready';
  if (run.state === 'queued' || run.state === 'running') return 'running';
  if (run.state === 'completed') return 'complete';
  if (run.state === 'failed') return 'error';
  return 'partial';
};

const mergeRunSnapshot = (current: BacktesterRun | null, next: BacktesterRun): BacktesterRun => ({
  ...next,
  strategyLanguage: next.strategyLanguage ?? current?.strategyLanguage ?? 'proscript',
  engineVersion: next.engineVersion || current?.engineVersion || '',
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
  const [strategyLanguage, setStrategyLanguage] = useState<BacktesterStrategyLanguage>('proscript');
  const [sources, setSources] = useState<Record<BacktesterStrategyLanguage, string>>({
    proscript: DEFAULT_PROSCRIPT_SOURCE,
    python: DEFAULT_PYTHON_STRATEGY_SOURCE,
  });
  const source = sources[strategyLanguage];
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
  const [bars, setBars] = useState(TIMEFRAME_RECOMMENDED_BARS['1d']);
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
    Number.isInteger(bars) &&
    bars >= MIN_BARS &&
    bars <= BACKTESTER_MAX_BARS &&
    (strategyLanguage !== 'python' || scope === 'selected') &&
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
      const savedPythonSource = window.localStorage.getItem(PYTHON_SOURCE_STORAGE_KEY);
      const savedLanguage = window.localStorage.getItem(LANGUAGE_STORAGE_KEY);
      setSources((current) => ({
        proscript: savedSource ?? current.proscript,
        python: savedPythonSource ?? current.python,
      }));
      if (savedLanguage === 'python') setStrategyLanguage('python');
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
        setStrategyLanguage(restoredRun.strategyLanguage);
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
        if (isDefiniteRequestFailure(error) || isUnusableRunResponse(error)) {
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
      window.localStorage.setItem(
        strategyLanguage === 'python' ? PYTHON_SOURCE_STORAGE_KEY : SOURCE_STORAGE_KEY,
        source,
      );
      window.localStorage.setItem(LANGUAGE_STORAGE_KEY, strategyLanguage);
    } catch {
      // The run never depends on browser storage.
    }
  }, [source, sourceRestored, strategyLanguage]);

  /* Compile locally just to find where the source breaks, so a syntax error is
     marked on its line as it is typed instead of coming back as a failed run.
     Debounced: the compiler is cheap but not free, and a diagnostic that flickers
     mid-word is noise. The source is frozen during a run, so is its diagnostic. */
  useEffect(() => {
    if (activeRun || runRestorePending || strategyLanguage === 'python') {
      setDiagnostic(null);
      return;
    }
    const timer = window.setTimeout(
      () => setDiagnostic(readProScriptDiagnostic(source)),
      DIAGNOSTIC_DEBOUNCE_MS,
    );
    return () => window.clearTimeout(timer);
  }, [activeRun, runRestorePending, source, strategyLanguage]);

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
    if (strategyLanguage === 'python' && nextScope === 'all') return;
    if (nextScope === 'selected' && selectedSymbols.length === 0) setSelectorOpen(true);
    setScope(nextScope);
    clearCurrentRun();
  };

  const handleStrategyLanguageChange = (nextLanguage: BacktesterStrategyLanguage) => {
    if (activeRun || runRestorePending || nextLanguage === strategyLanguage) return;
    setStrategyLanguage(nextLanguage);
    if (nextLanguage === 'python' && scope === 'all') {
      setScope('selected');
      if (selectedSymbols.length === 0) setSelectorOpen(true);
    }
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
      const supabase = getSupabaseBrowserClient();
      const { data: sessionData } = supabase
        ? await supabase.auth.getSession()
        : { data: { session: null } };
      const accessToken = sessionData.session?.access_token;
      if (!accessToken) {
        throw new BacktesterApiError('Your session expired. Log in again to backtest.', 401);
      }
      const nextRun = await createBacktesterRun({
        accessToken,
        requestId,
        scope,
        strategyLanguage,
        ...(scope === 'selected' ? { symbols: selectedSymbols.map((stock) => stock.symbol) } : {}),
        universeVersion: universe.version,
        source,
        timeframe,
        bars,
        ...(startTime === undefined ? {} : { startTime }),
        ...(endTime === undefined ? {} : { endTime }),
      });
      if (nextRun.strategyLanguage !== strategyLanguage) {
        persistCurrentRunId(null);
        setActionError('The backtester returned a different strategy language than requested.');
        return;
      }
      setRun(nextRun);
      persistCurrentRunId(nextRun.id);
    } catch (error) {
      if (isDefiniteRequestFailure(error) || isUnusableRunResponse(error)) {
        persistCurrentRunId(null);
        setActionError(getErrorMessage(error));
        return;
      }

      try {
        const recoveredRun = await recoverCreatedRun(requestId);
        if (recoveredRun.strategyLanguage !== strategyLanguage) {
          persistCurrentRunId(null);
          setActionError('The recovered run uses a different strategy language than requested.');
          return;
        }
        setRun(recoveredRun);
        setActionError(recoveredRun.error ?? '');
        persistCurrentRunId(recoveredRun.id);
      } catch (recoveryError) {
        if (isDefiniteRequestFailure(recoveryError) || isUnusableRunResponse(recoveryError)) {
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
    strategyLanguage,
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
    setSources((current) => ({ ...current, [strategyLanguage]: nextSource }));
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
    {
      id: 'guide',
      label: `${run?.strategyLanguage === 'python' || (!run && strategyLanguage === 'python') ? 'Python' : 'Language'} guide`,
      tabId: guideTabId,
      panelId: guidePanelId,
    },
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
            <ProChartingLogo className={styles.brandLogo} />
          </div>
          <span aria-hidden="true" className={styles.railDivider} />
          <div className={labStyles.titleGroup}>
            <h1 className={labStyles.title} id={titleId}>
              Advanced backtesting
            </h1>
            <span className={labStyles.languageBadge}>
              {run?.strategyLanguage === 'python' || (!run && strategyLanguage === 'python')
                ? 'Python beta · AST-only'
                : 'ProScript v1 · not Pine'}
            </span>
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
          <Link aria-label="Open Python SDK documentation" className={styles.backLink} href="/docs">
            <span aria-hidden="true">&lt;/&gt;</span>
            <span>Python SDK</span>
          </Link>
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
                  disabled={strategyLanguage === 'python'}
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
              <span>Max bars</span>
              <input
                disabled={activeRun || runActionPending || runRestorePending}
                max={BACKTESTER_MAX_BARS}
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
                Optional · inclusive · max bars within range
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
                Provider/session mix may differ by symbol, especially intraday. Max bars applies
                inside the range for each symbol · {dateRangeContext} · Current US listings ·{' '}
                {timeframe} · universe{' '}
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
                  {strategyLanguage === 'python'
                    ? 'Python strategy source'
                    : 'ProScript strategy source'}
                </label>
                <span className={labStyles.paneHeaderSpacer} />
                <label className={styles.compactField} htmlFor={`${sourceId}-language`}>
                  <span className={labStyles.srOnly}>Strategy language</span>
                  <select
                    disabled={activeRun || runActionPending || runRestorePending}
                    id={`${sourceId}-language`}
                    onChange={(event) =>
                      handleStrategyLanguageChange(
                        event.currentTarget.value as BacktesterStrategyLanguage,
                      )
                    }
                    value={strategyLanguage}
                  >
                    <option value="proscript">ProScript</option>
                    <option value="python">Python Beta</option>
                  </select>
                </label>
                <button
                  className={`${labStyles.editorAction} ${styles.editorAction}`}
                  disabled={activeRun}
                  onClick={() =>
                    updateSource(
                      strategyLanguage === 'python'
                        ? DEFAULT_PYTHON_STRATEGY_SOURCE
                        : DEFAULT_PROSCRIPT_SOURCE,
                    )
                  }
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
                <span>
                  {strategyLanguage === 'python'
                    ? 'AST-only sandbox · selected symbols only'
                    : 'Saved in this browser'}
                </span>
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
                  <GuidePanel
                    language={run?.strategyLanguage ?? strategyLanguage}
                    panelId={guidePanelId}
                    tabId={guideTabId}
                  />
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
