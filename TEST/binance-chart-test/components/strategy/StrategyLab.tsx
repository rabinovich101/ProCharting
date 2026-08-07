'use client';

import Link from 'next/link';
import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent,
} from 'react';
import {
  DEFAULT_PROSCRIPT_SOURCE,
  runProScript,
  selectCompletedStrategyCandles,
  type StrategyBacktestResult,
  type StrategyCandle,
} from '@/lib/strategy';
import styles from './StrategyLab.module.css';

interface StrategyLabProps {
  candles: StrategyCandle[];
  symbol: string;
  timeframe: string;
  onClose: () => void;
}

type ResultTab = 'overview' | 'trades' | 'guide';
type MobileView = 'editor' | 'results';
type RunStatus = 'waiting' | 'ready' | 'running' | 'complete' | 'error';

interface ChartGeometry {
  equityPath: string;
  drawdownPath: string;
  drawdownArea: string;
}

const STORAGE_KEY = 'procharting.proscript.source.v1';
const DEFAULT_DOCK_HEIGHT = 480;
const MIN_DOCK_HEIGHT = 280;
const FALLBACK_MAX_DOCK_HEIGHT = 900;
const RESIZE_STEP = 24;
const CHART_WIDTH = 1000;
const EQUITY_TOP = 8;
const EQUITY_BOTTOM = 94;
const DRAWDOWN_TOP = 106;
const DRAWDOWN_BOTTOM = 152;
const MAX_CHART_POINTS = 1200;

const MONEY_FORMATTER = new Intl.NumberFormat('en-US', {
  maximumFractionDigits: 2,
  minimumFractionDigits: 2,
});

const NUMBER_FORMATTER = new Intl.NumberFormat('en-US', {
  maximumFractionDigits: 4,
});

const INTEGER_FORMATTER = new Intl.NumberFormat('en-US', {
  maximumFractionDigits: 0,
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

const STATUS_LABELS: Record<RunStatus, string> = {
  waiting: 'Waiting for data',
  ready: 'Ready',
  running: 'Running',
  complete: 'Complete',
  error: 'Error',
};

const clamp = (value: number, minimum: number, maximum: number) =>
  Math.min(maximum, Math.max(minimum, value));

const getErrorMessage = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

const toEpochMilliseconds = (time: number) =>
  Math.abs(time) < 10_000_000_000 ? time * 1000 : time;

const formatTimestamp = (time: number) => DATE_TIME_FORMATTER.format(toEpochMilliseconds(time));

const formatMoney = (value: number) => MONEY_FORMATTER.format(Number.isFinite(value) ? value : 0);

const formatPercent = (value: number, digits = 2) =>
  `${Number.isFinite(value) ? value.toFixed(digits) : '0.00'}%`;

const formatNumber = (value: number) =>
  Number.isFinite(value) ? NUMBER_FORMATTER.format(value) : '—';

const formatProfitFactor = (value: number | null) => {
  if (value === null) return '—';
  if (!Number.isFinite(value)) return '∞';
  return value.toFixed(2);
};

const getTone = (value: number) => {
  if (value > 0) return 'positive';
  if (value < 0) return 'negative';
  return undefined;
};

const buildChartGeometry = (result: StrategyBacktestResult | null): ChartGeometry | null => {
  const allPoints = result?.equityCurve ?? [];
  if (allPoints.length === 0) return null;

  const sampleStep = Math.max(1, Math.ceil(allPoints.length / MAX_CHART_POINTS));
  const points = allPoints.filter(
    (_, index) => index % sampleStep === 0 || index === allPoints.length - 1,
  );

  let minEquity = Number.POSITIVE_INFINITY;
  let maxEquity = Number.NEGATIVE_INFINITY;
  let maxDrawdown = 0;

  for (const point of allPoints) {
    minEquity = Math.min(minEquity, point.equity);
    maxEquity = Math.max(maxEquity, point.equity);
    maxDrawdown = Math.max(maxDrawdown, point.drawdown);
  }

  const equityRange = Math.max(maxEquity - minEquity, Math.abs(maxEquity) * 0.005, 1);
  const drawdownRange = Math.max(maxDrawdown, 1);
  const xForIndex = (index: number) =>
    points.length === 1 ? CHART_WIDTH / 2 : (index / (points.length - 1)) * CHART_WIDTH;

  const equityCoordinates = points.map((point, index) => {
    const x = xForIndex(index);
    const normalized = (point.equity - minEquity) / equityRange;
    const y = EQUITY_BOTTOM - normalized * (EQUITY_BOTTOM - EQUITY_TOP);
    return [x, y] as const;
  });

  const drawdownCoordinates = points.map((point, index) => {
    const x = xForIndex(index);
    const normalized = point.drawdown / drawdownRange;
    const y = DRAWDOWN_TOP + normalized * (DRAWDOWN_BOTTOM - DRAWDOWN_TOP);
    return [x, y] as const;
  });

  const toPath = (coordinates: ReadonlyArray<readonly [number, number]>) =>
    coordinates
      .map(([x, y], index) => `${index === 0 ? 'M' : 'L'} ${x.toFixed(2)} ${y.toFixed(2)}`)
      .join(' ');

  const firstX = drawdownCoordinates[0]?.[0] ?? 0;
  const lastX = drawdownCoordinates.at(-1)?.[0] ?? CHART_WIDTH;

  return {
    equityPath: toPath(equityCoordinates),
    drawdownPath: toPath(drawdownCoordinates),
    drawdownArea: `M ${firstX.toFixed(2)} ${DRAWDOWN_TOP} ${drawdownCoordinates
      .map(([x, y]) => `L ${x.toFixed(2)} ${y.toFixed(2)}`)
      .join(' ')} L ${lastX.toFixed(2)} ${DRAWDOWN_TOP} Z`,
  };
};

export function StrategyLab({ candles, symbol, timeframe, onClose }: StrategyLabProps) {
  const titleId = useId();
  const sourceId = useId();
  const overviewTabId = useId();
  const tradesTabId = useId();
  const guideTabId = useId();
  const overviewPanelId = useId();
  const tradesPanelId = useId();
  const guidePanelId = useId();
  const editorMobileTabId = useId();
  const resultsMobileTabId = useId();
  const editorPanelId = useId();
  const resultsPanelId = useId();
  const completedCandles = useMemo(
    () => selectCompletedStrategyCandles(candles, timeframe),
    [candles, timeframe],
  );
  const hasCandles = completedCandles.length >= 2;
  const [source, setSource] = useState(DEFAULT_PROSCRIPT_SOURCE);
  const [storageReady, setStorageReady] = useState(false);
  const [result, setResult] = useState<StrategyBacktestResult | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [runStatus, setRunStatus] = useState<RunStatus>(hasCandles ? 'ready' : 'waiting');
  const [activeTab, setActiveTab] = useState<ResultTab>('overview');
  const [mobileView, setMobileView] = useState<MobileView>('editor');
  const [dockHeight, setDockHeight] = useState(DEFAULT_DOCK_HEIGHT);
  const [maxDockHeight, setMaxDockHeight] = useState(FALLBACK_MAX_DOCK_HEIGHT);
  const resizeStartRef = useRef<{ height: number; y: number } | null>(null);
  const lastAutoRunKeyRef = useRef<string | null>(null);
  const firstCompletedCandle = completedCandles[0];
  const lastCompletedCandle = completedCandles.at(-1);
  const completedDataKey = firstCompletedCandle && lastCompletedCandle
    ? [
        completedCandles.length,
        firstCompletedCandle.time,
        lastCompletedCandle.time,
        lastCompletedCandle.open,
        lastCompletedCandle.high,
        lastCompletedCandle.low,
        lastCompletedCandle.close,
        lastCompletedCandle.volume,
      ].join(':')
    : 'empty';
  const autoRunKey = `${symbol}\u0000${timeframe}\u0000${completedDataKey}`;
  const chartGeometry = useMemo(() => buildChartGeometry(result), [result]);

  const updateSource = (nextSource: string) => {
    setSource(nextSource);
    setResult(null);
    setErrorMessage(null);
    setRunStatus(hasCandles ? 'ready' : 'waiting');
  };

  const executeBacktest = useCallback(
    (candidateSource: string) => {
      if (!hasCandles) {
        setResult(null);
        setErrorMessage(null);
        setRunStatus('waiting');
        return;
      }

      setRunStatus('running');
      setErrorMessage(null);

      try {
        const nextResult = runProScript(candidateSource, completedCandles);
        setResult(nextResult);
        setRunStatus('complete');
        setMobileView('results');
      } catch (error) {
        setResult(null);
        setErrorMessage(getErrorMessage(error));
        setRunStatus('error');
        setMobileView('results');
      }
    },
    [completedCandles, hasCandles],
  );

  useEffect(() => {
    try {
      const savedSource = window.localStorage.getItem(STORAGE_KEY);
      if (savedSource) setSource(savedSource);
    } catch {
      // Storage can be unavailable in private browsing; the editor remains fully usable.
    } finally {
      setStorageReady(true);
    }
  }, []);

  useEffect(() => {
    if (!storageReady) return;

    try {
      window.localStorage.setItem(STORAGE_KEY, source);
    } catch {
      // Persistence is optional and must not prevent strategy editing.
    }
  }, [source, storageReady]);

  useEffect(() => {
    if (!storageReady) return;

    if (!hasCandles) {
      lastAutoRunKeyRef.current = null;
      setResult(null);
      setErrorMessage(null);
      setRunStatus('waiting');
      return;
    }

    if (lastAutoRunKeyRef.current === autoRunKey) return;

    lastAutoRunKeyRef.current = autoRunKey;
    executeBacktest(source);
  }, [autoRunKey, executeBacktest, hasCandles, source, storageReady]);

  useEffect(() => {
    const updateBounds = () => {
      const nextMaximum = Math.max(MIN_DOCK_HEIGHT, Math.floor(window.innerHeight * 0.82));
      setMaxDockHeight(nextMaximum);
      setDockHeight((current) => clamp(current, MIN_DOCK_HEIGHT, nextMaximum));
    };

    updateBounds();
    window.addEventListener('resize', updateBounds);
    return () => window.removeEventListener('resize', updateBounds);
  }, []);

  const handleResizePointerDown = (event: PointerEvent<HTMLDivElement>) => {
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    resizeStartRef.current = { height: dockHeight, y: event.clientY };
  };

  const handleResizePointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const start = resizeStartRef.current;
    if (!start) return;
    setDockHeight(clamp(start.height + start.y - event.clientY, MIN_DOCK_HEIGHT, maxDockHeight));
  };

  const handleResizePointerEnd = (event: PointerEvent<HTMLDivElement>) => {
    resizeStartRef.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  };

  const handleResizeKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    let nextHeight: number | null = null;

    if (event.key === 'ArrowUp') nextHeight = dockHeight + RESIZE_STEP;
    if (event.key === 'ArrowDown') nextHeight = dockHeight - RESIZE_STEP;
    if (event.key === 'Home') nextHeight = MIN_DOCK_HEIGHT;
    if (event.key === 'End') nextHeight = maxDockHeight;

    if (nextHeight === null) return;
    event.preventDefault();
    setDockHeight(clamp(nextHeight, MIN_DOCK_HEIGHT, maxDockHeight));
  };

  const handleSourceKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
      event.preventDefault();
      executeBacktest(source);
      return;
    }

    if (event.key !== 'Tab') return;

    event.preventDefault();
    const textarea = event.currentTarget;
    const selectionStart = textarea.selectionStart;
    const selectionEnd = textarea.selectionEnd;
    const nextSource = `${source.slice(0, selectionStart)}  ${source.slice(selectionEnd)}`;
    updateSource(nextSource);
    window.requestAnimationFrame(() => {
      textarea.selectionStart = selectionStart + 2;
      textarea.selectionEnd = selectionStart + 2;
    });
  };

  const testedBars = result?.candles.length ?? candles.length;
  const firstTestedCandle = result?.candles[0];
  const lastTestedCandle = result?.candles.at(-1);
  const testedRange =
    firstTestedCandle && lastTestedCandle
      ? `${formatTimestamp(firstTestedCandle.time)} – ${formatTimestamp(lastTestedCandle.time)}`
      : 'No data';
  const forcedCloseCount =
    result?.trades.filter((trade) => trade.exitReason === 'end-of-data').length ?? 0;

  const resultTabs: Array<{ id: ResultTab; label: string; tabId: string; panelId: string }> = [
    { id: 'overview', label: 'Overview', tabId: overviewTabId, panelId: overviewPanelId },
    { id: 'trades', label: 'Trades', tabId: tradesTabId, panelId: tradesPanelId },
    { id: 'guide', label: 'Language guide', tabId: guideTabId, panelId: guidePanelId },
  ];

  return (
    <section
      aria-labelledby={titleId}
      className={styles.lab}
      role="region"
      style={{ height: `${dockHeight}px` }}
    >
      <div
        aria-label="Resize Strategy Lab"
        aria-orientation="horizontal"
        aria-valuemax={maxDockHeight}
        aria-valuemin={MIN_DOCK_HEIGHT}
        aria-valuenow={Math.round(dockHeight)}
        className={styles.resizeHandle}
        onKeyDown={handleResizeKeyDown}
        onPointerCancel={handleResizePointerEnd}
        onPointerDown={handleResizePointerDown}
        onPointerMove={handleResizePointerMove}
        onPointerUp={handleResizePointerEnd}
        role="separator"
        tabIndex={0}
      />

      <header className={styles.header}>
        <div className={styles.titleGroup}>
          <h2 className={styles.title} id={titleId}>
            Strategy Lab
          </h2>
          <span className={styles.languageBadge}>ProScript v1 · not Pine</span>
        </div>
        <span className={styles.headerSpacer} />
        <span aria-live="polite" className={styles.runStatus} data-status={runStatus} role="status">
          <span aria-hidden="true" className={styles.statusDot} />
          <span>{STATUS_LABELS[runStatus]}</span>
        </span>
        <button
          aria-keyshortcuts="Control+Enter Meta+Enter"
          className={styles.runButton}
          disabled={!hasCandles || runStatus === 'running'}
          onClick={() => executeBacktest(source)}
          type="button"
        >
          Run backtest
        </button>
        <button
          aria-label="Close Strategy Lab"
          className={styles.closeButton}
          onClick={onClose}
          type="button"
        >
          <span aria-hidden="true">×</span>
        </button>
      </header>

      <div className={styles.executionRail}>
        <span className={styles.executionRule}>Signal at bar close → fill at next bar open</span>
        <Link
          className={styles.advancedLink}
          href={`/backtester?symbol=${encodeURIComponent(symbol)}&timeframe=${encodeURIComponent(timeframe)}`}
        >
          Advanced backtesting →
        </Link>
        <span className={styles.dataContext}>
          <span>{symbol || 'No symbol'}</span>
          <span>{timeframe || 'No timeframe'}</span>
          <span>
            {INTEGER_FORMATTER.format(completedCandles.length)} closed ·{' '}
            {INTEGER_FORMATTER.format(candles.length)} loaded bars
          </span>
        </span>
      </div>

      <div className={styles.content}>
        <div aria-label="Strategy Lab workspace" className={styles.mobileSwitcher} role="tablist">
          <button
            aria-controls={editorPanelId}
            aria-selected={mobileView === 'editor'}
            className={styles.mobileTab}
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
            className={styles.mobileTab}
            id={resultsMobileTabId}
            onClick={() => setMobileView('results')}
            role="tab"
            type="button"
          >
            Results
          </button>
        </div>

        <div className={styles.workspace} data-mobile-view={mobileView}>
          <section
            aria-labelledby={editorMobileTabId}
            className={styles.editor}
            id={editorPanelId}
            role="tabpanel"
          >
            <div className={styles.paneHeader}>
              <label className={styles.sourceLabel} htmlFor={sourceId}>
                ProScript strategy source
              </label>
              <span className={styles.paneHeaderSpacer} />
              <button
                className={styles.editorAction}
                onClick={() => updateSource(DEFAULT_PROSCRIPT_SOURCE)}
                type="button"
              >
                Restore example
              </button>
            </div>
            <textarea
              aria-describedby={`${sourceId}-hint`}
              autoCapitalize="off"
              autoComplete="off"
              autoCorrect="off"
              className={styles.source}
              id={sourceId}
              onChange={(event) => updateSource(event.target.value)}
              onKeyDown={handleSourceKeyDown}
              spellCheck={false}
              value={source}
            />
            <div className={styles.editorFooter} id={`${sourceId}-hint`}>
              <span>Saved in this browser</span>
              <span>{source.split('\n').length} lines · Ctrl/⌘ Enter to run</span>
            </div>
          </section>

          <section
            aria-labelledby={resultsMobileTabId}
            className={styles.results}
            id={resultsPanelId}
            role="tabpanel"
          >
            <div aria-label="Strategy Lab results" className={styles.tabs} role="tablist">
              {resultTabs.map((tab) => (
                <button
                  aria-controls={tab.panelId}
                  aria-selected={activeTab === tab.id}
                  className={styles.tab}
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

            <div className={styles.resultBody}>
              {errorMessage ? (
                <div className={styles.errorBanner} role="alert">
                  <span className={styles.errorLabel}>Engine error</span>
                  <span>{errorMessage}</span>
                </div>
              ) : null}

              {activeTab === 'overview' ? (
                <div
                  aria-labelledby={overviewTabId}
                  className={styles.overview}
                  id={overviewPanelId}
                  role="tabpanel"
                >
                  {result ? (
                    <>
                      <dl className={styles.ledger}>
                        <Metric
                          detail={formatPercent(result.metrics.netProfitPercent)}
                          label="Net profit"
                          tone={getTone(result.metrics.netProfit)}
                          value={formatMoney(result.metrics.netProfit)}
                        />
                        <Metric
                          label="Final equity"
                          value={formatMoney(result.metrics.finalEquity)}
                        />
                        <Metric
                          detail={formatPercent(result.metrics.maxDrawdownPercent)}
                          label="Max drawdown"
                          tone={result.metrics.maxDrawdown > 0 ? 'negative' : undefined}
                          value={formatMoney(result.metrics.maxDrawdown)}
                        />
                        <Metric
                          label="Total trades"
                          value={INTEGER_FORMATTER.format(result.metrics.totalTrades)}
                        />
                        <Metric
                          label="Win rate"
                          value={formatPercent(result.metrics.winRatePercent)}
                        />
                        <Metric
                          label="Profit factor"
                          value={formatProfitFactor(result.metrics.profitFactor)}
                        />
                        <Metric label="Fees" value={formatMoney(result.metrics.totalCommission)} />
                        <Metric
                          detail={formatPercent(result.metrics.buyAndHoldReturnPercent)}
                          label="Buy & hold"
                          tone={getTone(result.metrics.buyAndHoldReturn)}
                          value={formatMoney(result.metrics.buyAndHoldReturn)}
                        />
                      </dl>

                      <section
                        aria-label="Equity and drawdown chart"
                        className={styles.chartSection}
                      >
                        <div className={styles.chartHeader}>
                          <span>Run ledger</span>
                          <span className={styles.chartLegend}>
                            <span>Equity</span>
                            <span>Drawdown</span>
                          </span>
                        </div>
                        {chartGeometry ? (
                          <svg
                            aria-label={`Equity ended at ${formatMoney(
                              result.metrics.finalEquity,
                            )}; maximum drawdown was ${formatPercent(result.metrics.maxDrawdownPercent)}.`}
                            className={styles.equityChart}
                            preserveAspectRatio="none"
                            role="img"
                            viewBox={`0 0 ${CHART_WIDTH} 160`}
                          >
                            <line
                              className={styles.chartGrid}
                              x1="0"
                              x2={CHART_WIDTH}
                              y1="8"
                              y2="8"
                            />
                            <line
                              className={styles.chartGrid}
                              x1="0"
                              x2={CHART_WIDTH}
                              y1="51"
                              y2="51"
                            />
                            <line
                              className={styles.chartGrid}
                              x1="0"
                              x2={CHART_WIDTH}
                              y1="94"
                              y2="94"
                            />
                            <line
                              className={styles.chartGrid}
                              x1="0"
                              x2={CHART_WIDTH}
                              y1="106"
                              y2="106"
                            />
                            <line
                              className={styles.chartGrid}
                              x1="0"
                              x2={CHART_WIDTH}
                              y1="152"
                              y2="152"
                            />
                            <path className={styles.drawdownArea} d={chartGeometry.drawdownArea} />
                            <path className={styles.drawdownLine} d={chartGeometry.drawdownPath} />
                            <path className={styles.equityLine} d={chartGeometry.equityPath} />
                          </svg>
                        ) : null}
                      </section>

                      <dl className={styles.properties}>
                        <Property label="Strategy" value={result.program.title} />
                        <Property label="Symbol" value={symbol || '—'} />
                        <Property label="Timeframe" value={timeframe || '—'} />
                        <Property
                          label="Tested bars"
                          value={INTEGER_FORMATTER.format(testedBars)}
                        />
                        <Property label="Tested range" value={testedRange} />
                        <Property
                          label="Initial capital"
                          value={formatMoney(result.program.initialCapital)}
                        />
                        <Property
                          label="Commission"
                          value={`${formatNumber(result.program.commissionPercent)}% per fill`}
                        />
                        <Property
                          label="Slippage"
                          value={`${formatNumber(result.program.slippagePercent)}% per fill`}
                        />
                        <Property
                          label="Position size"
                          value={`${formatNumber(result.program.positionSizePercent)}% of equity`}
                        />
                        <Property label="Execution" value="Close signal → next open" />
                        <Property
                          label="Exposure"
                          value={formatPercent(result.metrics.exposurePercent)}
                        />
                        <Property
                          label="Forced closes"
                          value={INTEGER_FORMATTER.format(forcedCloseCount)}
                        />
                      </dl>
                      <p className={styles.forcedCloseNote}>
                        <strong>Forced-close policy.</strong> Any position still open at the end of
                        loaded data is closed on the final candle and marked{' '}
                        <span className={styles.inlineCode}>end-of-data</span>. This synthetic close
                        completes the ledger; it is not a live-market fill.
                      </p>
                    </>
                  ) : errorMessage ? null : (
                    <EmptyState
                      body={
                        hasCandles
                          ? 'Run the source to calculate a historical ledger.'
                          : 'Load historical candles before running a strategy.'
                      }
                      title={hasCandles ? 'No result yet' : 'Waiting for chart data'}
                    />
                  )}
                </div>
              ) : null}

              {activeTab === 'trades' ? (
                <div aria-labelledby={tradesTabId} id={tradesPanelId} role="tabpanel">
                  {result && result.trades.length > 0 ? (
                    <div className={styles.tableWrap}>
                      <table className={styles.tradesTable}>
                        <caption className={styles.srOnly}>
                          Completed simulated strategy trades
                        </caption>
                        <thead>
                          <tr>
                            <th scope="col">#</th>
                            <th scope="col">Side</th>
                            <th scope="col">Entry</th>
                            <th scope="col">Exit</th>
                            <th scope="col">Qty</th>
                            <th scope="col">Entry price</th>
                            <th scope="col">Exit price</th>
                            <th scope="col">Fees</th>
                            <th scope="col">Net P&amp;L</th>
                            <th scope="col">Exit reason</th>
                          </tr>
                        </thead>
                        <tbody>
                          {result.trades.map((trade, index) => (
                            <tr key={`${trade.entryIndex}-${trade.exitIndex}-${index}`}>
                              <td>{index + 1}</td>
                              <td>
                                <span
                                  className={
                                    trade.side === 'long' ? styles.sideLong : styles.sideShort
                                  }
                                >
                                  {trade.side.toUpperCase()}
                                </span>
                              </td>
                              <td>{formatTimestamp(trade.entryTime)}</td>
                              <td>{formatTimestamp(trade.exitTime)}</td>
                              <td>{formatNumber(trade.quantity)}</td>
                              <td>{formatNumber(trade.entryPrice)}</td>
                              <td>{formatNumber(trade.exitPrice)}</td>
                              <td>{formatMoney(trade.totalCommission)}</td>
                              <td>
                                <span className={trade.netPnl >= 0 ? styles.profit : styles.loss}>
                                  {formatMoney(trade.netPnl)}
                                </span>
                              </td>
                              <td>{trade.exitReason}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  ) : (
                    <EmptyState
                      body="This run did not complete a round trip."
                      title="No closed trades"
                    />
                  )}
                </div>
              ) : null}

              {activeTab === 'guide' ? (
                <div
                  aria-labelledby={guideTabId}
                  className={styles.guide}
                  id={guidePanelId}
                  role="tabpanel"
                >
                  <p className={styles.guideIntro}>
                    ProScript is a small, deterministic strategy language for this chart. It is not
                    Pine Script and does not accept Pine source unchanged.
                  </p>
                  <section className={styles.guideSection}>
                    <h3>Program</h3>
                    <p>
                      Set the title, initial capital, commission, slippage, and percent-of-equity
                      position size before declaring signals. Percent values use human units:{' '}
                      <code>0.1</code> means 0.1%.
                    </p>
                  </section>
                  <section className={styles.guideSection}>
                    <h3>Market series</h3>
                    <p>
                      Use the completed-bar series <code>open</code>, <code>high</code>,{' '}
                      <code>low</code>, <code>close</code>, <code>volume</code>, and{' '}
                      <code>bar_index</code>. Read an earlier bar with a suffix:{' '}
                      <code>close[1]</code> is the previous close. Derived series are evaluated
                      from oldest to newest and may only reference names declared above them.
                    </p>
                  </section>
                  <section className={styles.guideSection}>
                    <h3>Expressions</h3>
                    <p>
                      Combine series with <code>+ - * /</code>, comparisons, <code>and</code>,{' '}
                      <code>or</code>, <code>not</code>, and a conditional{' '}
                      <code>test ? a : b</code>. Comparisons yield 1 or 0, so a named gate such as{' '}
                      <code>trend = close &gt; sma50</code> can be reused in later rules. Use{' '}
                      <code>na</code> to mask a bar out of a window.
                    </p>
                  </section>
                  <section className={styles.guideSection}>
                    <h3>Functions</h3>
                    <p>
                      <code>sma</code>, <code>ema</code>, <code>rsi</code>, <code>rma</code>,{' '}
                      <code>highest</code>, <code>lowest</code> take a source and a length;{' '}
                      <code>atr(length)</code> takes only a length;{' '}
                      <code>percentile(source, length, rank)</code> takes a rank between 0 and 1
                      and skips <code>na</code> bars. Lengths and ranks must be plain numbers.
                    </p>
                  </section>
                  <section className={styles.guideSection}>
                    <h3>Orders</h3>
                    <p>
                      Entry and exit rules read the current bar at its close. Orders fill at the
                      next bar open, with the declared commission and slippage applied. A reversal
                      closes first, then opens the opposite side.
                    </p>
                  </section>
                  <section className={styles.guideSection}>
                    <h3>Protective exits</h3>
                    <p>
                      <code>stop_loss</code> measures from the fill price and{' '}
                      <code>trailing_stop</code> from the best close since entry. Write either as{' '}
                      <code>2 * atr14</code> or <code>3%</code>. The named series is sampled once,
                      on the signal bar, so the distance never drifts. Unlike rules, these are
                      resting orders: they trigger inside the bar, and a bar that gaps through the
                      level fills at the open.
                    </p>
                  </section>
                  <section className={styles.guideSection}>
                    <h3>Working example</h3>
                    <pre>{DEFAULT_PROSCRIPT_SOURCE}</pre>
                  </section>
                </div>
              ) : null}
            </div>
          </section>
        </div>
      </div>
    </section>
  );
}

function Metric({
  label,
  value,
  detail,
  tone,
}: {
  label: string;
  value: string;
  detail?: string;
  tone?: string;
}) {
  const fullValue = detail ? `${value} · ${detail}` : value;

  return (
    <div className={styles.metric}>
      <dt>{label}</dt>
      <dd data-tone={tone} title={fullValue}>
        <span className={styles.metricPrimary}>{value}</span>
        {detail ? <span className={styles.metricDetail}>{detail}</span> : null}
      </dd>
    </div>
  );
}

function Property({ label, value }: { label: string; value: string }) {
  return (
    <div className={styles.property}>
      <dt>{label}</dt>
      <dd title={value}>{value}</dd>
    </div>
  );
}

function EmptyState({ title, body }: { title: string; body: string }) {
  return (
    <div className={styles.emptyState}>
      <strong>{title}</strong>
      <span>{body}</span>
    </div>
  );
}
