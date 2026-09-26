import {
  collectScannerSupertrendRequests,
  createScannerSortValueResolver,
  isScannerFieldFilter,
  isScannerLevelFilterActive,
  isScannerSort,
  normalizeScannerFieldFilters,
  resolveScannerLevelValue,
  scannerChangePercentColumn,
  scannerFilterIdentity,
  scannerSupertrendAgeColumn,
  SCANNER_ASSET_GROUPS,
  SCANNER_CANDLESTICK_PATTERNS,
  SCANNER_FILTER_FIELDS,
  SCANNER_FILTER_OPERATORS,
  SCANNER_FILTER_TARGETS,
  SCANNER_INDICATOR_LINE_VALUES,
  SCANNER_INDICATOR_TIMEFRAMES,
  SCANNER_MAX_PIVOT_BARS,
  SCANNER_MAX_SLOPE_LOOKBACK,
  SCANNER_MAX_SUPERTREND_AGE,
  SCANNER_PIVOT_BARS_DEFAULT,
  SCANNER_SLOPE_OPERATORS,
  SCANNER_SORT_KEYS,
  SCANNER_VWAP_ANCHORS,
  type ScannerAssetGroup,
  type ScannerFieldFilter,
  type ScannerQuery,
  type ScannerRow,
} from '@/lib/scanner';
import { executeScannerQuery } from '@/lib/scannerServer';
import { scannerSupertrendEvidence } from '@/lib/scannerSupertrend';
import { screenUniverse } from '@/lib/backtesterScreen';
import {
  BACKTESTER_GUIDE_INTRO,
  BACKTESTER_GUIDE_LIMITS,
  BACKTESTER_GUIDE_SECTIONS,
} from '@/lib/backtesterGuide';
import {
  compileProScript,
  DEFAULT_PROSCRIPT_SOURCE,
  PROSCRIPT_SIGNALS,
  ProScriptError,
  runProScript,
  selectCompletedStrategyCandles,
} from '@/lib/strategy';
import {
  isUniverseIndexId,
  parseMarketCapFilter,
  UNIVERSE_INDEX_FILTERS,
  type MarketCapFilter,
  type UniverseIndexId,
} from '@/lib/universeFilters';
import {
  cancelBacktesterRun,
  createBacktesterRun,
  fetchBacktesterResults,
  fetchBacktesterRun,
  fetchProScriptScreen,
  fetchBacktesterTrades,
  fetchUniverseVersion,
  isBacktesterConfigured,
  isTerminalBacktesterStatus,
  type BacktesterResultResource,
  type BacktesterRunResource,
} from './backtester';
import {
  BACKTESTER_FULL_MIN_COVERAGE_PERCENT,
  BACKTESTER_MAX_BARS,
  BACKTESTER_MAX_PAGE_SIZE,
  BACKTESTER_MAX_SYMBOLS,
  BACKTESTER_RESULT_SORTS,
  BACKTESTER_TIMEFRAMES,
  BACKTESTER_TRADE_SORTS,
  type BacktesterResultSort,
  type BacktesterTimeframe,
  type BacktesterTradeSort,
} from './backtesterVocabulary';
import {
  fetchMcpCandles,
  MCP_MARKETS,
  MCP_MAX_BARS,
  MCP_MAX_CRYPTO_BARS,
  MCP_MAX_STANDARD_CRYPTO_BARS,
  MCP_TIMEFRAMES,
  type McpCandleRange,
  type McpMarket,
  type McpTimeframe,
} from './candles';

export interface McpToolDefinition {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

const BASE_ROW_FIELDS = [
  'symbol',
  'name',
  'assetGroup',
  'venue',
  'market',
  'currency',
  'price',
  'changePercent',
  'volume',
  'quoteVolume',
  'marketCap',
  'sector',
  'rsi',
] as const;

const MCP_SCANNER_CANONICAL_SORT_KEYS = Array.from(
  new Set([
    ...SCANNER_SORT_KEYS,
    ...SCANNER_INDICATOR_TIMEFRAMES.flatMap((timeframe) => {
      const column = scannerChangePercentColumn(timeframe);
      return column ? [column] : [];
    }),
    ...SCANNER_INDICATOR_TIMEFRAMES.map((timeframe) => scannerSupertrendAgeColumn(timeframe)),
  ]),
);
const MCP_SCANNER_LEVEL_SORT_PATTERN = '^level:[A-Za-z][A-Za-z0-9]*(?::[A-Za-z0-9]+){1,3}$';

const trimScannerRow = (
  row: ScannerRow,
  extraFields: ReadonlySet<string>,
): Record<string, unknown> => {
  const trimmed: Record<string, unknown> = {};
  for (const field of BASE_ROW_FIELDS) {
    if (row[field] !== undefined) trimmed[field] = row[field];
  }
  for (const field of extraFields) {
    const value = row[field as keyof ScannerRow];
    if (value !== undefined && trimmed[field] === undefined) trimmed[field] = value;
  }
  return trimmed;
};

/**
 * The S/R distances a scan screened on. They live under synthetic `technicals` keys rather
 * than row props, so `trimScannerRow` cannot find them, and a caller that asked "how close to
 * breaking out" should see the answer next to the symbol. Two chips on the same field only
 * differ by their pivot bars, so the bars only enter the key when they actually disagree.
 */
const scannerLevelSummary = (
  row: ScannerRow,
  fieldFilters: readonly ScannerFieldFilter[],
): Record<string, number> => {
  const active = fieldFilters.filter(isScannerLevelFilterActive);
  const summary: Record<string, number> = {};
  for (const filter of active) {
    const value = resolveScannerLevelValue(row, filter);
    if (value === undefined) continue;
    const sameField = active.filter((other) => other.field === filter.field);
    const key = sameField.length > 1 ? scannerFilterIdentity(filter) : filter.field;
    summary[key] = Number(value.toFixed(4));
  }
  return summary;
};

const scannerSupertrendSummary = (
  row: ScannerRow,
  fieldFilters: readonly ScannerFieldFilter[],
): Record<string, unknown> => {
  const evidence = scannerSupertrendEvidence(row, collectScannerSupertrendRequests(fieldFilters));
  return Object.keys(evidence).length > 0 ? { supertrend: evidence } : {};
};

const asStringArray = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];

const handleScanMarket = async (args: Record<string, unknown>) => {
  const requestedGroups = asStringArray(args.assetGroups).filter((group) =>
    (SCANNER_ASSET_GROUPS as readonly string[]).includes(group),
  ) as ScannerAssetGroup[];
  const assetGroups: ScannerAssetGroup[] =
    requestedGroups.length > 0 ? Array.from(new Set(requestedGroups)) : ['spot', 'futures'];

  const fieldFilterCandidates: ScannerFieldFilter[] = Array.isArray(args.filters)
    ? args.filters
        .flatMap((filter): ScannerFieldFilter[] => {
          if (!filter || typeof filter !== 'object') return [];
          const candidate = filter as Partial<ScannerFieldFilter>;
          if (
            !(SCANNER_FILTER_FIELDS as readonly string[]).includes(candidate.field as string) ||
            !(SCANNER_FILTER_OPERATORS as readonly string[]).includes(
              candidate.operator as string,
            ) ||
            typeof candidate.value !== 'string'
          ) {
            return [];
          }
          const allTimeframes = candidate.allTimeframes === true;
          const normalized = {
            field: candidate.field as ScannerFieldFilter['field'],
            operator: candidate.operator as ScannerFieldFilter['operator'],
            value: candidate.value.slice(0, 80),
            ...(candidate.patterns !== undefined ? { patterns: candidate.patterns } : {}),
            ...(typeof candidate.valueTo === 'string'
              ? { valueTo: candidate.valueTo.slice(0, 80) }
              : {}),
            ...(typeof candidate.length === 'string' ? { length: candidate.length } : {}),
            ...(typeof candidate.length2 === 'string' ? { length2: candidate.length2 } : {}),
            ...(!allTimeframes && typeof candidate.timeframe === 'string'
              ? { timeframe: candidate.timeframe }
              : {}),
            ...(typeof candidate.line === 'string' ? { line: candidate.line } : {}),
            ...(typeof candidate.target === 'string' ? { target: candidate.target } : {}),
            ...(typeof candidate.targetLength === 'string'
              ? { targetLength: candidate.targetLength }
              : {}),
            ...(typeof candidate.targetLine === 'string'
              ? { targetLine: candidate.targetLine }
              : {}),
            ...(typeof candidate.slopeOperator === 'string'
              ? { slopeOperator: candidate.slopeOperator }
              : {}),
            ...(typeof candidate.slopeLookback === 'string'
              ? { slopeLookback: candidate.slopeLookback }
              : {}),
            ...(typeof candidate.slopeValue === 'string'
              ? { slopeValue: candidate.slopeValue.slice(0, 80) }
              : {}),
            ...(typeof candidate.slopeValueTo === 'string'
              ? { slopeValueTo: candidate.slopeValueTo.slice(0, 80) }
              : {}),
            ...(typeof candidate.trendAge === 'string'
              ? { trendAge: candidate.trendAge.slice(0, 80) }
              : {}),
            ...(allTimeframes ? { allTimeframes: true as const } : {}),
            // Passed through as sent: `isScannerFieldFilter` refuses unknown keys and bad values.
            ...(candidate.vwapOptions !== undefined ? { vwapOptions: candidate.vwapOptions } : {}),
          };
          return isScannerFieldFilter(normalized) ? [normalized] : [];
        })
        .slice(0, 20)
    : [];
  const fieldFilters = normalizeScannerFieldFilters(fieldFilterCandidates, 20);
  let sort: ScannerQuery['sort'] = 'quoteVolume';
  if (args.sort !== undefined) {
    if (!isScannerSort(args.sort, fieldFilters)) {
      throw new Error(
        `Invalid scanner sort "${String(args.sort)}". Computed sorts require their matching active filter.`,
      );
    }
    sort = args.sort;
  }

  const query: ScannerQuery = {
    assetGroups,
    query: typeof args.search === 'string' ? args.search.trim().slice(0, 80) : '',
    minPrice: '',
    maxPrice: '',
    minChange: '',
    maxChange: '',
    minVolume: '',
    maxVolume: '',
    fieldFilters,
    sort,
    direction: args.direction === 'asc' ? 'asc' : 'desc',
    offset: Math.max(0, Math.floor(Number(args.offset)) || 0),
    limit: Math.max(1, Math.min(100, Math.floor(Number(args.limit)) || 25)),
  };

  // The same executor the browser and export routes use. An MCP scan is a complete scan, so it runs
  // strict: a condition the engine could not evaluate fails the call rather than quietly reducing
  // the result set an agent will read as the whole market.
  const { rows: matched, total, updatedAt, warnings } = await executeScannerQuery(query, {
    completeLocalSeries: true,
  });
  const extraFields = new Set<string>([query.sort, ...fieldFilters.map((filter) => filter.field)]);
  const resolveSortValue = createScannerSortValueResolver(query.sort, fieldFilters);
  return {
    total,
    offset: query.offset,
    limit: query.limit,
    updatedAt,
    warnings,
    rows: matched.map((row) => {
      const trimmed = trimScannerRow(row, extraFields);
      const sortValue = resolveSortValue(row);
      if (
        (typeof sortValue === 'string' || Number.isFinite(sortValue)) &&
        trimmed[query.sort] === undefined
      ) {
        trimmed[query.sort] = sortValue;
      }
      return {
        ...trimmed,
        ...scannerLevelSummary(row, fieldFilters),
        ...scannerSupertrendSummary(row, fieldFilters),
      };
    }),
  };
};

const MAX_TRADES_RETURNED = 200;
const MAX_EQUITY_POINTS = 500;

const downsampleEquity = <T>(points: readonly T[]): T[] => {
  if (points.length <= MAX_EQUITY_POINTS) return [...points];
  const stride = Math.ceil(points.length / MAX_EQUITY_POINTS);
  const sampled = points.filter((_, index) => index % stride === 0);
  const last = points.at(-1);
  if (last !== undefined && sampled.at(-1) !== last) sampled.push(last);
  return sampled;
};

const DATE_ONLY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Accepts `YYYY-MM-DD` or a full ISO timestamp, returning epoch ms.
 * A bare end date resolves to the end of that day, so `endDate: "2008-12-31"`
 * includes that session instead of stopping at its midnight open.
 */
const parseDateInput = (
  value: unknown,
  label: string,
  edge: 'start' | 'end',
): number | undefined => {
  if (value === undefined || value === null || value === '') return undefined;
  if (typeof value !== 'string') {
    throw new Error(`${label} must be a string date (YYYY-MM-DD or ISO timestamp).`);
  }
  const trimmed = value.trim();
  const parsed = Date.parse(trimmed);
  if (!Number.isFinite(parsed)) {
    throw new Error(`${label} is not a valid date: "${value}".`);
  }
  if (edge === 'end' && DATE_ONLY_PATTERN.test(trimmed)) {
    return parsed + 24 * 60 * 60 * 1000 - 1;
  }
  return parsed;
};

const resolveRequestedRange = (args: Record<string, unknown>): McpCandleRange => {
  const startTime = parseDateInput(args.startDate, 'startDate', 'start');
  const rawEnd = parseDateInput(args.endDate, 'endDate', 'end');
  // A future end date would just yield the latest candle anyway; clamping keeps
  // the echoed range honest.
  const endTime = rawEnd === undefined ? undefined : Math.min(rawEnd, Date.now());
  if (startTime !== undefined && endTime !== undefined && startTime >= endTime) {
    throw new Error('startDate must be earlier than endDate.');
  }
  return { startTime, endTime };
};

const handleBacktestProscript = async (args: Record<string, unknown>) => {
  const market = args.market as McpMarket;
  if (!(MCP_MARKETS as readonly string[]).includes(market)) {
    throw new Error(`market must be one of: ${MCP_MARKETS.join(', ')}.`);
  }
  const timeframe = args.timeframe as McpTimeframe;
  if (!(MCP_TIMEFRAMES as readonly string[]).includes(timeframe)) {
    throw new Error(`timeframe must be one of: ${MCP_TIMEFRAMES.join(', ')}.`);
  }
  if (typeof args.symbol !== 'string' || !args.symbol.trim()) {
    throw new Error('symbol is required.');
  }
  const source =
    typeof args.source === 'string' && args.source.trim() ? args.source : DEFAULT_PROSCRIPT_SOURCE;

  const requestedRange = resolveRequestedRange(args);
  const candles = await fetchMcpCandles(
    market,
    args.symbol,
    timeframe,
    Number(args.bars) || 500,
    requestedRange,
  );
  const completed = selectCompletedStrategyCandles(candles, timeframe);
  const result = runProScript(source, completed);

  return {
    market,
    symbol: args.symbol.trim().toUpperCase(),
    timeframe,
    testedBars: result.candles.length,
    range: {
      start: new Date(result.candles[0]?.time ?? 0).toISOString(),
      end: new Date(result.candles.at(-1)?.time ?? 0).toISOString(),
    },
    // Present only when the caller pinned a window, so a bar-budget bound or
    // short stored history is visible against what was asked for.
    ...(requestedRange.startTime !== undefined || requestedRange.endTime !== undefined
      ? {
          requestedRange: {
            start:
              requestedRange.startTime === undefined
                ? null
                : new Date(requestedRange.startTime).toISOString(),
            end:
              requestedRange.endTime === undefined
                ? null
                : new Date(requestedRange.endTime).toISOString(),
          },
        }
      : {}),
    strategy: result.program.title,
    metrics: result.metrics,
    series: Object.keys(result.series),
    // Last value of every series. Cheap next to the equity curve, and it is the
    // only way a caller can see why a gate never opened.
    seriesLast: Object.fromEntries(
      Object.entries(result.series).map(([name, values]) => [name, values.at(-1) ?? null]),
    ),
    trades: result.trades.slice(-MAX_TRADES_RETURNED),
    truncatedTrades: Math.max(0, result.trades.length - MAX_TRADES_RETURNED),
    equityCurve: downsampleEquity(result.equityCurve),
  };
};

const handleValidateProscript = (args: Record<string, unknown>) => {
  if (typeof args.source !== 'string' || !args.source.trim()) {
    throw new Error('source is required.');
  }
  try {
    const program = compileProScript(args.source);
    return {
      ok: true as const,
      title: program.title,
      initialCapital: program.initialCapital,
      commissionPercent: program.commissionPercent,
      slippagePercent: program.slippagePercent,
      positionSizePercent: program.positionSizePercent,
      series: program.series.map((series) => series.name),
      rules: program.rules.length,
      stopLoss: program.stopLoss,
      trailingStop: program.trailingStop,
    };
  } catch (error) {
    if (error instanceof ProScriptError) {
      return { ok: false as const, error: error.message, line: error.line };
    }
    throw error;
  }
};

// ---------------------------------------------------------------------------
// Durable US-stock runs (the /backtester service)
// ---------------------------------------------------------------------------

const UTC_DAY_MS = 24 * 60 * 60 * 1000;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SCREEN_TIMEOUT_MS = 20_000;
const PROSCRIPT_SCREEN_MAX_SYMBOLS = 3_000;
const PROSCRIPT_SCREEN_MAX_BARS = 1_500;
const PROSCRIPT_SCREEN_MAX_SOURCE_BYTES = 32 * 1024;
const PROSCRIPT_SCREEN_TIMEFRAMES = ['1d', '1w', '1M'] as const;
const MAX_WAIT_SECONDS = 25;
const WAIT_POLL_MS = 2_000;
const VERBOSE_PAGE_LIMIT = 10;
/** Timeframes the service accepts that are finer than a daily bar. */
const INTRADAY_TIMEFRAMES = new Set<BacktesterTimeframe>([
  '1m',
  '5m',
  '15m',
  '30m',
  '1h',
  '4h',
  '8h',
  '12h',
]);

/**
 * Starting and cancelling a run are the only tools that write. The hosted MCP
 * endpoint is public, and a single full-universe run may be active cluster-wide,
 * so they are opt-in per deployment rather than on by default.
 */
const runsEnabled = (): boolean => process.env.PROCHARTING_MCP_ENABLE_RUNS === '1';
const fullScopeEnabled = (): boolean => process.env.PROCHARTING_MCP_ENABLE_FULL_SCOPE === '1';

const clampInteger = (value: unknown, fallback: number, min: number, max: number): number => {
  const parsed = Math.floor(Number(value));
  if (!Number.isFinite(parsed)) return fallback;
  return Math.max(min, Math.min(max, parsed));
};

/** Trims float noise (12.400000000000002) without losing anything a reader needs. */
const rounded = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isFinite(value)
    ? Math.round(value * 10_000) / 10_000
    : undefined;

const requireRunId = (args: Record<string, unknown>): string => {
  const runId = typeof args.runId === 'string' ? args.runId.trim() : '';
  if (!UUID_PATTERN.test(runId)) {
    throw new Error('runId must be the UUID returned by start_us_backtest.');
  }
  return runId;
};

/**
 * The durable service demands exact UTC-midnight epoch milliseconds, so both
 * bounds are parsed with the `start` edge — the `end` edge returns
 * midnight + a day - 1ms and would fail the service's modulo check. The caller
 * adds one whole day to turn the inclusive Through date into the exclusive
 * bound, exactly as the page does.
 */
const parseUtcMidnight = (value: unknown, label: string): number | undefined => {
  const parsed = parseDateInput(value, label, 'start');
  if (parsed === undefined) return undefined;
  if (parsed % UTC_DAY_MS !== 0) {
    throw new Error(`${label} must be a bare UTC date (YYYY-MM-DD), not a timestamp.`);
  }
  return parsed;
};

const utcDate = (epochMs: number): string => new Date(epochMs).toISOString().slice(0, 10);

const SUMMARY_FIELDS = [
  'requested',
  'succeeded',
  'failed',
  'profitable',
  'capitalWeightedReturnPercent',
  'medianReturnPercent',
  'worstDrawdownPercent',
  'netProfit',
  'totalTrades',
  'winRatePercent',
  'profitFactor',
  'profitFactorState',
  'averageTradeReturnPercent',
  'expectancy',
] as const;

const trimSummary = (
  summary: Record<string, unknown> | null,
  verbose: boolean,
): Record<string, unknown> | null => {
  if (!summary) return null;
  if (verbose) return summary;
  const trimmed: Record<string, unknown> = {};
  for (const field of SUMMARY_FIELDS) {
    const value = summary[field];
    if (value === undefined) continue;
    trimmed[field] = typeof value === 'number' ? (rounded(value) ?? value) : value;
  }
  return trimmed;
};

const trimRun = (run: BacktesterRunResource, verbose = false): Record<string, unknown> => ({
  runId: run.id,
  scope: run.scope,
  status: run.status,
  done: isTerminalBacktesterStatus(run.status),
  timeframe: run.timeframe,
  requestedBars: run.requestedBars,
  range:
    run.startTime !== null && run.endTime !== null
      ? // `endTime` is the exclusive UTC midnight after the inclusive Through
        // date, so step back a day to echo what the caller asked for.
        { from: utcDate(run.startTime), through: utcDate(run.endTime - UTC_DAY_MS) }
      : null,
  universeVersion: run.universeVersion,
  progress: run.progress,
  summary: trimSummary(run.summary, verbose),
  cancellationRequested: run.cancellationRequested,
  error: run.error,
  createdAt: run.createdAt,
  completedAt: run.completedAt,
});

/**
 * A failed symbol is almost always a data-coverage artifact, not a strategy
 * finding. Say so, or "38 of 42 succeeded" gets read as a result.
 */
const coverageNote = (run: BacktesterRunResource): string | undefined =>
  run.progress.failed > 0
    ? `${run.progress.failed} symbol(s) failed. A symbol whose cached history covers less than ` +
      `${BACKTESTER_FULL_MIN_COVERAGE_PERCENT}% of the requested bars is recorded as an error and ` +
      'excluded from every summary ratio. Call list_us_backtest_results with status "error" to see them.'
    : undefined;

const trimBacktestResultRow = (
  result: BacktesterResultResource,
  verbose: boolean,
): Record<string, unknown> => {
  const row: Record<string, unknown> = {
    symbol: result.symbol,
    status: result.status,
    bars: result.barsUsed,
  };
  if (result.error) row.error = result.error;
  const metrics = result.metrics;
  if (!metrics) return row;
  if (verbose) return { ...row, metrics };

  const netReturnPercent = rounded(metrics.netProfitPercent);
  const buyHoldReturnPercent = rounded(metrics.buyAndHoldReturnPercent);
  row.netReturnPercent = netReturnPercent;
  row.netProfit = rounded(metrics.netProfit);
  row.buyHoldReturnPercent = buyHoldReturnPercent;
  if (netReturnPercent !== undefined && buyHoldReturnPercent !== undefined) {
    row.excessReturnPercent = rounded(netReturnPercent - buyHoldReturnPercent);
  }
  row.maxDrawdownPercent = rounded(metrics.maxDrawdownPercent);
  row.trades = metrics.totalTrades;
  row.winRatePercent = rounded(metrics.winRatePercent);
  // A bare null profit factor is ambiguous — "infinite" and "no trades" are very
  // different answers, and only the state distinguishes them.
  if (metrics.profitFactorState === 'finite') row.profitFactor = rounded(metrics.profitFactor);
  else row.profitFactorState = metrics.profitFactorState;
  row.exposurePercent = rounded(metrics.exposurePercent);
  return row;
};

const TRADE_FIELDS = [
  'symbol',
  'tradeOrdinal',
  'side',
  'quantity',
  'entryPrice',
  'exitPrice',
  'netPnl',
  'returnPercent',
  'exitReason',
] as const;

const trimTradeRow = (
  trade: Record<string, unknown>,
  verbose: boolean,
): Record<string, unknown> => {
  if (verbose) return trade;
  const row: Record<string, unknown> = {};
  for (const field of TRADE_FIELDS) {
    const value = trade[field];
    if (value === undefined) continue;
    row[field] = typeof value === 'number' ? (rounded(value) ?? value) : value;
  }
  // Epoch milliseconds are unreadable in a transcript, and backtest_proscript
  // already reports its range in ISO.
  for (const field of ['entryTime', 'exitTime'] as const) {
    const value = trade[field];
    if (typeof value === 'number') row[field] = new Date(value).toISOString();
  }
  const commission = trade.totalCommission;
  if (typeof commission === 'number' && commission !== 0) row.totalCommission = rounded(commission);
  return row;
};

const handleScreenUsStocks = async (args: Record<string, unknown>) => {
  const rawIndex = typeof args.index === 'string' ? args.index.trim() : '';
  if (rawIndex && !isUniverseIndexId(rawIndex)) {
    throw new Error(
      `Unknown index: ${rawIndex}. Use one of: ${UNIVERSE_INDEX_FILTERS.map((entry) => entry.id).join(', ')}.`,
    );
  }
  const index: UniverseIndexId | null = isUniverseIndexId(rawIndex) ? rawIndex : null;

  const rawOperator =
    typeof args.marketCapOperator === 'string' ? args.marketCapOperator.trim() : '';
  const rawValue = typeof args.marketCapValue === 'string' ? args.marketCapValue.trim() : '';
  const rawValueTo = typeof args.marketCapValueTo === 'string' ? args.marketCapValueTo.trim() : '';
  let cap: MarketCapFilter | null = null;
  if (rawOperator || rawValue) {
    const parsed = parseMarketCapFilter(rawOperator, rawValue, rawValueTo);
    if ('error' in parsed) throw new Error(parsed.error);
    cap = parsed.filter;
  }
  if (!index && !cap) {
    throw new Error('Provide an index or a market cap condition to screen the universe.');
  }

  const rows = await screenUniverse({ cap, index }, AbortSignal.timeout(SCREEN_TIMEOUT_MS));
  const search =
    typeof args.search === 'string' ? args.search.trim().toUpperCase().slice(0, 64) : '';
  const matched = search
    ? rows.filter((row) => row.symbol.includes(search) || row.name.toUpperCase().includes(search))
    : rows;

  const offset = clampInteger(args.offset, 0, 0, Number.MAX_SAFE_INTEGER);
  const limit = clampInteger(args.limit, 100, 1, BACKTESTER_MAX_SYMBOLS);
  const page = matched.slice(offset, offset + limit);
  const includeDetails = args.includeDetails === true;

  return {
    index,
    marketCap: cap,
    total: rows.length,
    matched: matched.length,
    offset,
    limit,
    nextOffset: offset + page.length < matched.length ? offset + page.length : null,
    symbols: page.map((row) => row.symbol),
    ...(includeDetails
      ? {
          rows: page.map((row) => ({
            symbol: row.symbol,
            name: row.name,
            exchange: row.exchange,
            marketCap: row.marketCap,
          })),
        }
      : {}),
    note: `Pass "symbols" straight to start_us_backtest (at most ${BACKTESTER_MAX_SYMBOLS} per run).`,
  };
};

const handleScanUsStocksProscript = async (args: Record<string, unknown>) => {
  const source = typeof args.source === 'string' ? args.source : '';
  if (!source.trim()) throw new Error('source is required.');
  if (Buffer.byteLength(source, 'utf8') > PROSCRIPT_SCREEN_MAX_SOURCE_BYTES) {
    throw new Error(
      `source is limited to ${PROSCRIPT_SCREEN_MAX_SOURCE_BYTES.toLocaleString('en-US')} bytes.`,
    );
  }

  const rawSignal = typeof args.signal === 'string' ? args.signal : 'enterLong';
  if (!(PROSCRIPT_SIGNALS as readonly string[]).includes(rawSignal)) {
    throw new Error(`Unknown signal: ${rawSignal}.`);
  }
  const signal = rawSignal as (typeof PROSCRIPT_SIGNALS)[number];
  const rawTimeframe = typeof args.timeframe === 'string' ? args.timeframe : '1d';
  if (!(PROSCRIPT_SCREEN_TIMEFRAMES as readonly string[]).includes(rawTimeframe)) {
    throw new Error(`Unsupported screening timeframe: ${rawTimeframe}.`);
  }
  const timeframe = rawTimeframe as (typeof PROSCRIPT_SCREEN_TIMEFRAMES)[number];

  const requestedSymbols = asStringArray(args.symbols);
  let symbols: string[];
  let index: UniverseIndexId | null = null;
  let cap: MarketCapFilter | null = null;
  let universeRows: Awaited<ReturnType<typeof screenUniverse>> = [];
  if (requestedSymbols.length > 0) {
    symbols = Array.from(
      new Set(requestedSymbols.map((symbol) => symbol.trim().toUpperCase()).filter(Boolean)),
    );
    if (symbols.length > PROSCRIPT_SCREEN_MAX_SYMBOLS) {
      throw new Error(
        `symbols is limited to ${PROSCRIPT_SCREEN_MAX_SYMBOLS.toLocaleString('en-US')} unique tickers.`,
      );
    }
    const invalid = symbols.find((symbol) => !/^[A-Z0-9^][A-Z0-9.^-]{0,29}$/.test(symbol));
    if (invalid) throw new Error(`Invalid US ticker: ${invalid}.`);
  } else {
    const rawIndex = typeof args.index === 'string' ? args.index.trim() : 'russell3000';
    if (rawIndex && !isUniverseIndexId(rawIndex)) {
      throw new Error(
        `Unknown index: ${rawIndex}. Use one of: ${UNIVERSE_INDEX_FILTERS.map((entry) => entry.id).join(', ')}.`,
      );
    }
    index = isUniverseIndexId(rawIndex) ? rawIndex : null;
    const rawOperator =
      typeof args.marketCapOperator === 'string' ? args.marketCapOperator.trim() : '';
    const rawValue = typeof args.marketCapValue === 'string' ? args.marketCapValue.trim() : '';
    const rawValueTo =
      typeof args.marketCapValueTo === 'string' ? args.marketCapValueTo.trim() : '';
    if (rawOperator || rawValue) {
      const parsed = parseMarketCapFilter(rawOperator, rawValue, rawValueTo);
      if ('error' in parsed) throw new Error(parsed.error);
      cap = parsed.filter;
    }
    universeRows = await screenUniverse({ cap, index }, AbortSignal.timeout(SCREEN_TIMEOUT_MS));
    if (universeRows.length > PROSCRIPT_SCREEN_MAX_SYMBOLS) {
      throw new Error(
        `That universe contains ${universeRows.length.toLocaleString('en-US')} stocks; narrow it with an index or market-cap condition to ${PROSCRIPT_SCREEN_MAX_SYMBOLS.toLocaleString('en-US')} or fewer.`,
      );
    }
    symbols = universeRows.map((row) => row.symbol);
  }
  if (symbols.length === 0) throw new Error('The requested US-stock universe is empty.');

  const result = await fetchProScriptScreen({
    source,
    signal,
    timeframe,
    requestedBars: clampInteger(args.bars, 300, 50, PROSCRIPT_SCREEN_MAX_BARS),
    symbols,
    sortBy: typeof args.sortBy === 'string' ? args.sortBy.trim().slice(0, 80) : undefined,
    direction: args.direction === 'desc' ? 'desc' : 'asc',
    offset: clampInteger(args.offset, 0, 0, Number.MAX_SAFE_INTEGER),
    limit: clampInteger(args.limit, 25, 1, 100),
  });
  const details = new Map(universeRows.map((row) => [row.symbol, row]));

  return {
    strategy: result.title,
    signal: result.signal,
    timeframe: result.timeframe,
    bars: result.requestedBars,
    asOf: result.asOf === null ? null : new Date(result.asOf).toISOString(),
    universe: {
      index,
      marketCap: cap,
      total: result.universeSize,
    },
    coverage: result.coverage,
    matched: result.matched,
    offset: result.offset,
    limit: result.limit,
    nextOffset: result.nextOffset,
    sortBy: result.sortBy,
    direction: result.direction,
    series: result.series,
    rows: result.rows.map((row) => {
      const detail = details.get(row.symbol);
      return {
        symbol: row.symbol,
        ...(detail
          ? { name: detail.name, exchange: detail.exchange, marketCap: detail.marketCap }
          : {}),
        time: new Date(row.time).toISOString(),
        matchingRuleLines: row.matchingRuleLines,
        values: Object.fromEntries(
          Object.entries(row.values).map(([name, value]) => [name, rounded(value) ?? value]),
        ),
      };
    }),
    note: 'Read-only scan over server-cached history. Users receive results and coverage only; no SSH, database, environment, or service credentials are exposed.',
  };
};

const normalizeSymbols = (value: unknown): string[] => {
  const symbols = asStringArray(value)
    .map((symbol) => symbol.trim().toUpperCase())
    .filter(Boolean);
  const unique = Array.from(new Set(symbols));
  if (unique.length === 0 || unique.length > BACKTESTER_MAX_SYMBOLS) {
    throw new Error(
      `symbols must hold 1 to ${BACKTESTER_MAX_SYMBOLS} unique US tickers when scope is "selected".`,
    );
  }
  return unique;
};

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const waitForRun = async (id: string, budgetMs: number): Promise<BacktesterRunResource> => {
  const deadline = Date.now() + budgetMs;
  await sleep(Math.min(1_000, budgetMs));
  let run = await fetchBacktesterRun(id);
  while (!isTerminalBacktesterStatus(run.status) && Date.now() + WAIT_POLL_MS < deadline) {
    await sleep(WAIT_POLL_MS);
    run = await fetchBacktesterRun(id);
  }
  return run;
};

const handleStartUsBacktest = async (args: Record<string, unknown>) => {
  const scope = args.scope;
  if (scope !== 'selected' && scope !== 'full') {
    throw new Error('scope must be "selected" or "full".');
  }
  if (scope === 'full' && !fullScopeEnabled()) {
    throw new Error(
      'Full-universe runs are disabled on this server (set PROCHARTING_MCP_ENABLE_FULL_SCOPE=1). ' +
        'Use scope "selected" with a symbol list from screen_us_stocks.',
    );
  }

  const timeframe = args.timeframe as BacktesterTimeframe;
  if (!(BACKTESTER_TIMEFRAMES as readonly string[]).includes(timeframe)) {
    throw new Error(`timeframe must be one of: ${BACKTESTER_TIMEFRAMES.join(', ')}.`);
  }
  if (scope === 'full' && INTRADAY_TIMEFRAMES.has(timeframe)) {
    throw new Error(
      `A full-universe run below 1d would test thousands of symbols on ${timeframe} bars. ` +
        'Use scope "selected" for intraday work, or timeframe 1d/1w/1M for the whole universe.',
    );
  }

  const source = typeof args.source === 'string' ? args.source : '';
  if (!source.trim()) {
    throw new Error('source is required. Check it with validate_proscript first.');
  }

  const symbols = scope === 'selected' ? normalizeSymbols(args.symbols) : undefined;
  const requestedBars = clampInteger(args.bars, 500, 2, BACKTESTER_MAX_BARS);

  const startTime = parseUtcMidnight(args.startDate, 'startDate');
  const endDate = parseUtcMidnight(args.endDate, 'endDate');
  if ((startTime === undefined) !== (endDate === undefined)) {
    throw new Error('startDate and endDate must be given together, or both omitted.');
  }
  // The service takes an exclusive bound; the tool takes the inclusive final day.
  const endTime = endDate === undefined ? undefined : endDate + UTC_DAY_MS;

  // The run id *is* the idempotency key: the service uses `requestId` as the
  // run's primary key, so re-sending it with identical parameters returns the
  // same run instead of starting a second one.
  const requestId =
    typeof args.runId === 'string' && UUID_PATTERN.test(args.runId.trim())
      ? args.runId.trim()
      : crypto.randomUUID();

  // Never an LLM parameter: a model cannot know this value, and a stale one is
  // a 409.
  const universeVersion = scope === 'full' ? await fetchUniverseVersion() : undefined;

  const created = await createBacktesterRun({
    requestId,
    scope,
    ...(symbols ? { symbols } : {}),
    ...(universeVersion ? { universeVersion } : {}),
    strategyLanguage: 'proscript',
    strategySource: source,
    timeframe,
    requestedBars,
    ...(startTime === undefined ? {} : { startTime }),
    ...(endTime === undefined ? {} : { endTime }),
  });

  // A full-universe run never finishes inside a tool call, so waiting only burns
  // the client's timeout budget.
  const waitSeconds = scope === 'full' ? 0 : clampInteger(args.waitSeconds, 0, 0, MAX_WAIT_SECONDS);
  const run = waitSeconds > 0 ? await waitForRun(created.id, waitSeconds * 1_000) : created;
  const done = isTerminalBacktesterStatus(run.status);

  return {
    ...trimRun(run),
    symbols: run.progress.total,
    pollAfterSeconds: done ? null : scope === 'full' ? 60 : 5,
    nextStep: done
      ? 'Read the run with list_us_backtest_results (ranked by net return) and list_us_backtest_trades.'
      : `Call get_us_backtest with this runId. Poll about every ${scope === 'full' ? '30-60' : '5'} ` +
        'seconds; do not poll in a tight loop.',
    ...(coverageNote(run) ? { note: coverageNote(run) } : {}),
  };
};

const handleGetUsBacktest = async (args: Record<string, unknown>) => {
  const run = await fetchBacktesterRun(requireRunId(args));
  const done = isTerminalBacktesterStatus(run.status);
  return {
    ...trimRun(run, args.verbose === true),
    pollAfterSeconds: done ? null : run.scope === 'full' ? 60 : 5,
    ...(coverageNote(run) ? { note: coverageNote(run) } : {}),
  };
};

const handleListUsBacktestResults = async (args: Record<string, unknown>) => {
  const runId = requireRunId(args);
  const verbose = args.verbose === true;
  const rawSort = typeof args.sort === 'string' ? args.sort : '';
  if (rawSort && !(BACKTESTER_RESULT_SORTS as readonly string[]).includes(rawSort)) {
    throw new Error(`sort must be one of: ${BACKTESTER_RESULT_SORTS.join(', ')}.`);
  }
  // "Which symbols did this work on" is the dominant question, and the service's
  // own default (run order) is never the answer to it.
  const sort = (rawSort || 'netReturnPercent') as BacktesterResultSort;
  const status = typeof args.status === 'string' ? args.status : '';
  if (status && !['success', 'error', 'queued'].includes(status)) {
    throw new Error('status must be success, error, or queued.');
  }
  const direction = args.direction === 'asc' ? 'asc' : 'desc';

  const page = await fetchBacktesterResults(runId, {
    sort,
    direction,
    status: status || undefined,
    query: typeof args.query === 'string' ? args.query.trim().slice(0, 64) : undefined,
    offset: clampInteger(args.offset, 0, 0, Number.MAX_SAFE_INTEGER),
    limit: clampInteger(
      args.limit,
      verbose ? VERBOSE_PAGE_LIMIT : 25,
      1,
      verbose ? VERBOSE_PAGE_LIMIT : BACKTESTER_MAX_PAGE_SIZE,
    ),
  });

  // Echo what the service ordered by, not what was asked for. A deployment
  // older than the result-sort change ignores the parameter and returns target
  // order, and claiming a ranking it never applied would be worse than saying so.
  const appliedSort = page.sort === undefined ? null : page.sort;
  return {
    runId: page.runId,
    total: page.total,
    offset: page.offset,
    limit: page.limit,
    nextOffset: page.nextOffset,
    sort: appliedSort,
    direction: appliedSort === null ? null : (page.direction ?? direction),
    ...(appliedSort === sort
      ? {}
      : {
          warning:
            `This backtester does not support ranking results by ${sort}; the rows are in the ` +
            "run's own symbol order. Page through them, or upgrade the market-data service.",
        }),
    results: page.results.map((result) => trimBacktestResultRow(result, verbose)),
  };
};

const handleListUsBacktestTrades = async (args: Record<string, unknown>) => {
  const runId = requireRunId(args);
  const verbose = args.verbose === true;
  const rawSort = typeof args.sort === 'string' ? args.sort : '';
  if (rawSort && !(BACKTESTER_TRADE_SORTS as readonly string[]).includes(rawSort)) {
    throw new Error(`sort must be one of: ${BACKTESTER_TRADE_SORTS.join(', ')}.`);
  }
  const sort = (rawSort || undefined) as BacktesterTradeSort | undefined;
  const direction = args.direction === 'desc' ? 'desc' : 'asc';

  const page = await fetchBacktesterTrades(runId, {
    sort,
    direction,
    query: typeof args.query === 'string' ? args.query.trim().slice(0, 64) : undefined,
    offset: clampInteger(args.offset, 0, 0, Number.MAX_SAFE_INTEGER),
    limit: clampInteger(
      args.limit,
      verbose ? VERBOSE_PAGE_LIMIT : 50,
      1,
      verbose ? VERBOSE_PAGE_LIMIT : BACKTESTER_MAX_PAGE_SIZE,
    ),
  });

  return {
    runId: page.runId,
    total: page.total,
    offset: page.offset,
    limit: page.limit,
    nextOffset: page.nextOffset,
    sort: page.sort === undefined ? (sort ?? null) : page.sort,
    direction: page.direction ?? direction,
    trades: page.trades.map((trade) => trimTradeRow(trade, verbose)),
  };
};

const handleCancelUsBacktest = async (args: Record<string, unknown>) => {
  const run = await cancelBacktesterRun(requireRunId(args));
  return {
    ...trimRun(run),
    note:
      'Cancellation is cooperative: the worker finishes the symbol it is on, then stops. ' +
      'Results already computed stay queryable with list_us_backtest_results.',
  };
};

const handleGetUsBacktestGuide = (args: Record<string, unknown>) => {
  const section = typeof args.section === 'string' ? args.section : '';
  const sections = Object.fromEntries(
    BACKTESTER_GUIDE_SECTIONS.map((entry) => [entry.id, entry.body]),
  );
  if (section === 'limits') return { limits: BACKTESTER_GUIDE_LIMITS };
  if (section === 'example') return { example: DEFAULT_PROSCRIPT_SOURCE };
  if (section && section in sections) return { [section]: sections[section] };
  return {
    frozen: BACKTESTER_GUIDE_INTRO,
    ...sections,
    limits: BACKTESTER_GUIDE_LIMITS,
    workflow: [
      'screen_us_stocks — build a symbol list by index membership and market cap',
      'validate_proscript — compile the strategy before spending a run on it',
      'start_us_backtest — start the run, keep the runId',
      'get_us_backtest — poll until done',
      'list_us_backtest_results — per-symbol rows, ranked by metric',
      'list_us_backtest_trades — the closed-trade ledger',
    ],
    example: DEFAULT_PROSCRIPT_SOURCE,
  };
};

export const MCP_TOOL_DEFINITIONS: McpToolDefinition[] = [
  {
    name: 'scan_market',
    description:
      'Scan ProCharting markets (stocks, indices, crypto spot, crypto futures) with the ProCharting scanner engine. ' +
      'Returns matching symbols with price, change, volume, and any fields referenced by filters/sort. ' +
      'Numeric filter values accept plain numbers or K/M/B/T suffixes (for example "100M"). ' +
      'Numeric operators: gt, gte, lt, lte, eq, between (between requires valueTo). ' +
      'Text operators for market/currency/sector/industry/country: is, isNot, contains. ' +
      'Comparable indicators (sma, ema, hma, vwma, vwap, bollingerBands, ' +
      'donchianChannels, keltnerChannels, ichimokuCloud, psar) additionally accept outside, ' +
      'crosses, crossesUp, crossesDown, abovePercent and belowPercent, and can be compared ' +
      'against a target series instead of a number. ' +
      'srResistanceDistance and srSupportDistance screen how far the last price is from the ' +
      'S/R Breaks levels, as a signed percentage of price: positive while the break is still ' +
      'ahead, negative once price has crossed it. Their length/length2 are the pivot Left/Right ' +
      'bars (default 15/15), timeframe picks the bars the levels are rebuilt on (default 1D), ' +
      'they are US stocks only, and "within 2% of breaking out on the weekly" is ' +
      '{field: "srResistanceDistance", operator: "between", value: "0", valueTo: "2", timeframe: "1W"}. ' +
      'srVolumeResistanceDistance and srVolumeSupportDistance use the same signed-distance ' +
      'semantics for the nearest levels drawn by S/R Vol with its built-in defaults; timeframe ' +
      'selects their OHLCV bars and no length parameter is accepted. ' +
      'srMultiTimeframeResistanceDistance and srMultiTimeframeSupportDistance use the same signed-distance ' +
      'semantics for Support and Resistance Multi Time frame (SNR). length is 1-500 bars (default 34); ' +
      'timeframe must be 1D, 1W or 1M. Retained rolling-extreme event levels use the complete available history. ' +
      'trendlineResistanceDistance and trendlineSupportDistance apply that same signed-distance ' +
      'contract to the nearest sloped line drawn by the Auto Trend Lines indicator on its built-in ' +
      'defaults; timeframe is again the only parameter. They additionally accept crosses, crossesUp ' +
      'and crossesDown, which fire on the bar price − line changes sign, so crossesUp on ' +
      'trendlineResistanceDistance is a breakout above the line and crossesDown on ' +
      'trendlineSupportDistance is a breakdown below it; a cross needs no value. The indicator ' +
      'keeps only currently valid geometry and deletes a line once price sustains a break, so a ' +
      'negative distance always means a fresh break rather than an old one. ' +
      'supertrend accepts operator "is" with value "up" or "down". timeframe selects one ' +
      'timeframe, trendAge selects the exact number of candles since the latest flip, and ' +
      'allTimeframes: true requires the same direction across every scanner timeframe. ' +
      'When allTimeframes is true, any supplied timeframe is ignored; trendAge and ' +
      'allTimeframes cannot be combined. Matching rows include a supertrend object keyed by ' +
      'timeframe with direction and candlesSinceFlip ("100+" when the exact flip is older or unknown). ' +
      'newHigh and newLow accept operator "is" with the lookback window as the value: "52W", ' +
      '"1M", "3M", "6M" or "All". They screen the bar that reached that window\'s own high or ' +
      'low, so "made a new 52-week high" is {field: "newHigh", operator: "is", value: "52W"}, ' +
      'and they take no other parameter. percentOfHigh, percentOffHigh, percentAboveLow and ' +
      'percentOfLow read the last close against the same windows as a percentage, with the ' +
      'window in length (default "52W") and the ordinary numeric operators: percentOfHigh is ' +
      'price/high*100 so 100 means sitting on the high, percentOffHigh is the gap down from it, ' +
      'percentAboveLow the gap up from the low, percentOfLow price/low*100. "Trading at 81% or ' +
      'more of the 52-week high" is {field: "percentOfHigh", operator: "gte", value: "81"}, and ' +
      '"no more than 3% off the 52-week low" is {field: "percentAboveLow", operator: "lte", ' +
      'value: "3"}. A window is a calendar span, never a timeframe, and a symbol whose history ' +
      'does not reach back through it matches nothing rather than answering on a shorter one. ' +
      "vwap is TradingView's VWAP on (H + L + C)/3. line picks the plot: vwap (default), upper or " +
      "lower band. vwapOptions sets the chart dialog's Anchor Period (session by default, week, " +
      'month, quarter, year, decade, century, or earnings for stocks with a known release date), ' +
      'bandsMode (stdev or percent) and bandMultiplier (any number from 0; default 1). "Price above ' +
      'the yearly upper band at 2 standard deviations" is {field: "vwap", operator: "lt", value: "", ' +
      'target: "price", line: "upper", vwapOptions: {anchor: "year", bandsMode: "stdev", ' +
      'bandMultiplier: 2}}. A vwap target is always the Session VWAP. ' +
      'Technical indicator filters support length/timeframe parameters, multi-line overlays ' +
      'also support line, and all are stock-only. ' +
      'Crypto scans are fast; stocks/indices scans fan out to slower public providers.',
    inputSchema: {
      type: 'object',
      properties: {
        assetGroups: {
          type: 'array',
          items: { type: 'string', enum: [...SCANNER_ASSET_GROUPS] },
          description: 'Markets to scan. Defaults to ["spot", "futures"] (fast crypto scan).',
        },
        filters: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              field: { type: 'string', enum: [...SCANNER_FILTER_FIELDS] },
              operator: { type: 'string', enum: [...SCANNER_FILTER_OPERATORS] },
              value: { type: 'string' },
              patterns: {
                type: 'array',
                items: { type: 'string', enum: SCANNER_CANDLESTICK_PATTERNS.map(({ id }) => id) },
                maxItems: SCANNER_CANDLESTICK_PATTERNS.length,
                uniqueItems: true,
                description:
                  'For candlestickPattern only: match any selected pattern on the latest bar. Use operator "is", value "", and optional timeframe (default 1D). Stocks and indices only.',
              },
              valueTo: {
                type: 'string',
                description:
                  'Second bound, for "between"/"outside" and for the upper end of a percentage band.',
              },
              length: {
                type: 'string',
                description:
                  'Optional supported calculation length, fast length for SMA/EMA Cross, SNR lookback (1-500, default 34), or pivot ' +
                  `Left Bars for srResistanceDistance/srSupportDistance (1-${SCANNER_MAX_PIVOT_BARS}, default ${SCANNER_PIVOT_BARS_DEFAULT}).`,
              },
              length2: {
                type: 'string',
                description:
                  'Optional slow length for SMA/EMA Cross, or pivot Right Bars for ' +
                  `srResistanceDistance/srSupportDistance (1-${SCANNER_MAX_PIVOT_BARS}, default ${SCANNER_PIVOT_BARS_DEFAULT}).`,
              },
              timeframe: {
                type: 'string',
                enum: [...SCANNER_INDICATOR_TIMEFRAMES],
                description:
                  'Optional indicator timeframe, and the bars the S/R Breaks, S/R Vol or Auto Trend Line levels are rebuilt on. Defaults to 1D.',
              },
              line: {
                type: 'string',
                enum: [...SCANNER_INDICATOR_LINE_VALUES],
                description:
                  'Source plot of a multi-line indicator: upper/basis/lower, upper/middle/lower, conversion/base/lead1/lead2, or vwap/upper/lower for vwap.',
              },
              vwapOptions: {
                type: 'object',
                additionalProperties: false,
                properties: {
                  anchor: {
                    type: 'string',
                    enum: [...SCANNER_VWAP_ANCHORS],
                    description: 'Where the VWAP restarts. Defaults to session.',
                  },
                  bandsMode: {
                    type: 'string',
                    enum: ['stdev', 'percent'],
                    description:
                      'Band width unit: standard deviations of (H + L + C)/3, or percent of the VWAP. Defaults to stdev.',
                  },
                  bandMultiplier: {
                    type: 'number',
                    minimum: 0,
                    description: 'Band width in that unit, any number from 0. Defaults to 1.',
                  },
                },
                description:
                  "For vwap only: the anchor and band settings of the chart's VWAP study. Omit for the Session VWAP.",
              },
              target: {
                type: 'string',
                enum: [...SCANNER_FILTER_TARGETS],
                description:
                  'Series a comparable indicator is measured against. Defaults to "value" (the typed number).',
              },
              targetLength: {
                type: 'string',
                description:
                  'Length of the target, when the target is sma, ema, hma or bollingerBands.',
              },
              targetLine: {
                type: 'string',
                enum: [...SCANNER_INDICATOR_LINE_VALUES],
                description:
                  'Line of a multi-line target: upper/basis/lower, upper/middle/lower, or conversion/base/lead1/lead2.',
              },
              slopeOperator: {
                type: 'string',
                enum: [...SCANNER_SLOPE_OPERATORS],
                description:
                  "Extra condition on the average's own past, for sma/ema on the 1D timeframe: " +
                  'gt/lt for higher/lower than it was, abovePercent/belowPercent for a rise/fall band.',
              },
              slopeLookback: {
                type: 'string',
                description: `How many daily bars back the slope reads, 1-${SCANNER_MAX_SLOPE_LOOKBACK}. Required by slopeOperator.`,
              },
              slopeValue: {
                type: 'string',
                description:
                  'Lower percentage bound of the move, for slope abovePercent/belowPercent.',
              },
              slopeValueTo: {
                type: 'string',
                description:
                  'Optional upper percentage bound of the move. Empty leaves the band open-ended.',
              },
              trendAge: {
                type: 'string',
                description: `For supertrend only, the exact candle count since the latest direction flip (1-${SCANNER_MAX_SUPERTREND_AGE}); "1" is the first candle.`,
              },
              allTimeframes: {
                type: 'boolean',
                enum: [true],
                description:
                  'For supertrend only, require the selected direction on all scanner timeframes. Any supplied timeframe is ignored; cannot be combined with trendAge.',
              },
            },
            required: ['field', 'operator', 'value'],
          },
          description:
            'Field filters, for example {field: "rsi", operator: "lt", value: "30", length: "14", timeframe: "1D"}, ' +
            '{field: "bollingerBands", line: "lower", operator: "crossesUp", value: "", length: "20", target: "price", timeframe: "1D"}, ' +
            '{field: "sma", operator: "crossesUp", value: "", length: "50", target: "sma", targetLength: "200", timeframe: "1D"} ' +
            'for a golden cross, {field: "smaCross", operator: "is", value: "up", length: "9", length2: "21", timeframe: "1D"}, ' +
            '{field: "supertrend", operator: "is", value: "up", timeframe: "1D", trendAge: "1"} for a fresh daily bullish flip, ' +
            'or {field: "sma", operator: "belowPercent", value: "5", valueTo: "10", length: "150", target: "price", ' +
            'slopeOperator: "gt", slopeLookback: "10"} for an SMA 150 that sits 5-10% under price and is higher than it was 10 bars ago.',
        },
        search: {
          type: 'string',
          description: 'Free-text match on symbol, name, market, currency.',
        },
        sort: {
          type: 'string',
          anyOf: [
            { type: 'string', enum: [...MCP_SCANNER_CANONICAL_SORT_KEYS] },
            { type: 'string', pattern: MCP_SCANNER_LEVEL_SORT_PATTERN },
          ],
          description:
            'Defaults to quoteVolume. Accepts a direct row field or a computed column identity: ' +
            'change|<timeframe>, STA or STA|<timeframe>, or level:<filter identity>. ' +
            'Computed sorts require their matching filter.',
        },
        direction: { type: 'string', enum: ['asc', 'desc'], description: 'Defaults to desc.' },
        limit: { type: 'number', description: 'Rows to return, 1-100. Defaults to 25.' },
        offset: { type: 'number', description: 'Rows to skip for paging. Defaults to 0.' },
      },
    },
  },
  {
    name: 'backtest_proscript',
    description:
      'Single symbol, synchronous, in-process: one call returns full detail (metrics, every trade, ' +
      'an equity curve). For many US stocks at once, or a whole-universe sweep, use ' +
      'start_us_backtest instead — it is asynchronous and returns compact per-symbol rows. ' +
      'Backtest a ProScript v1 strategy on historical candles from Binance, Bybit, or the ' +
      'server-persisted US-stock lake. ' +
      'A strategy declares named series and enter/exit rules. Series accept full expressions: ' +
      'arithmetic (+ - * /), bar offsets (close[1]), comparisons, and/or/not, a conditional ' +
      '(test ? a : b), the na literal, and the functions sma/ema/rsi/rma/highest/lowest (source, ' +
      'length), atr(length) and percentile(source, length, rank). Comparisons yield 1/0 so gates ' +
      'can be named and reused. Optional protective exits: stop_loss and trailing_stop, written ' +
      'as "2 * atr14" or "3%" — the named series is frozen at the signal bar, and these fill ' +
      'inside the bar rather than at the next open. Example:\n' +
      DEFAULT_PROSCRIPT_SOURCE +
      '\nReturns performance metrics, capped trade list (newest 200), and a downsampled equity curve. ' +
      'Use validate_proscript first to iterate on script errors without fetching market data.',
    inputSchema: {
      type: 'object',
      properties: {
        market: {
          type: 'string',
          enum: [...MCP_MARKETS],
          description:
            'Candle source: binance_spot, binance_futures, bybit_spot, bybit_linear, bybit_inverse, or yahoo (stocks/indices).',
        },
        symbol: {
          type: 'string',
          description: 'For example BTCUSDT (crypto) or AAPL / ^GSPC (yahoo).',
        },
        timeframe: { type: 'string', enum: [...MCP_TIMEFRAMES], description: 'Candle interval.' },
        bars: {
          type: 'number',
          description:
            `Maximum candles to test: 50-${MCP_MAX_BARS} for persisted stocks/indices and ` +
            `up to ${MCP_MAX_CRYPTO_BARS} for crypto (${MCP_MAX_STANDARD_CRYPTO_BARS} on ` +
            'Binance spot and Bybit). Defaults to 500. Takes the most recent candles in the ' +
            'window. The last still-open candle is dropped before testing.',
        },
        startDate: {
          type: 'string',
          description:
            'Optional window start, YYYY-MM-DD or ISO timestamp. Omit to go `bars` back from endDate.',
        },
        endDate: {
          type: 'string',
          description:
            'Optional window end, YYYY-MM-DD or ISO timestamp (a bare date includes that whole day). Omit for the latest candle. Stocks use history already persisted by the server, whose depth varies by symbol and interval; the returned `range` shows what was actually covered.',
        },
        source: {
          type: 'string',
          description: 'ProScript v1 strategy source. Defaults to the EMA crossover example.',
        },
      },
      required: ['market', 'symbol', 'timeframe'],
    },
  },
  {
    name: 'validate_proscript',
    description:
      'Compile a ProScript v1 strategy without running it. Returns ok with the parsed program summary, ' +
      'or ok:false with the error message and line number. Use it to fix script errors before backtest_proscript.',
    inputSchema: {
      type: 'object',
      properties: {
        source: { type: 'string', description: 'ProScript v1 strategy source.' },
      },
      required: ['source'],
    },
  },
  {
    name: 'screen_us_stocks',
    description:
      'Filter US-listed stocks by index membership and market cap into a plain symbol list, ready ' +
      'for start_us_backtest. This is the only way to select by index — scan_market has rich ' +
      'field filters but no index-membership field. Results are cached for ten minutes.',
    inputSchema: {
      type: 'object',
      properties: {
        index: {
          type: 'string',
          enum: UNIVERSE_INDEX_FILTERS.map((entry) => entry.id),
          description:
            'Index membership. Omit to screen the whole US market, which then requires a market cap condition.',
        },
        marketCapOperator: {
          type: 'string',
          enum: ['gt', 'gte', 'lt', 'lte', 'eq', 'between'],
          description: 'Market cap condition. Needs marketCapValue.',
        },
        marketCapValue: {
          type: 'string',
          description: 'Plain number or a K/M/B/T suffix, for example "10B".',
        },
        marketCapValueTo: { type: 'string', description: 'Upper bound, required by "between".' },
        search: { type: 'string', description: 'Substring match on symbol or company name.' },
        limit: {
          type: 'number',
          description: `Symbols to return, 1-${BACKTESTER_MAX_SYMBOLS}. Defaults to 100.`,
        },
        offset: { type: 'number', description: 'Symbols to skip for paging. Defaults to 0.' },
        includeDetails: {
          type: 'boolean',
          description: 'Also return name, exchange and market cap per row. Defaults to false.',
        },
      },
    },
  },
  {
    name: 'scan_us_stocks_proscript',
    description:
      'Run an arbitrary ProScript strategy condition across server-cached US-stock history and ' +
      'return the symbols whose selected entry/exit rule is true on one common completed bar. ' +
      'This is synchronous, stateless and read-only: it creates no durable run and exposes no ' +
      'SSH, database or service credentials. Defaults to the Russell 3000, enterLong, 1d and ' +
      '300 bars. Use declared series such as FAST or POLE as sortBy to rank matches.',
    inputSchema: {
      type: 'object',
      properties: {
        source: {
          type: 'string',
          description:
            'ProScript strategy source containing the condition as an enter/exit rule, up to 32 KiB.',
        },
        signal: {
          type: 'string',
          enum: [...PROSCRIPT_SIGNALS],
          description: 'Rule to test on the common as-of bar. Defaults to enterLong.',
        },
        timeframe: {
          type: 'string',
          enum: [...PROSCRIPT_SCREEN_TIMEFRAMES],
          description: 'Cached bar timeframe. Broad scans support 1d, 1w and 1M; defaults to 1d.',
        },
        bars: {
          type: 'number',
          description: `History per symbol, 50-${PROSCRIPT_SCREEN_MAX_BARS}. Defaults to 300.`,
        },
        symbols: {
          type: 'array',
          items: { type: 'string' },
          description: `Optional explicit US tickers, at most ${PROSCRIPT_SCREEN_MAX_SYMBOLS.toLocaleString('en-US')}. When present, index and market-cap fields are ignored.`,
        },
        index: {
          type: 'string',
          enum: UNIVERSE_INDEX_FILTERS.map((entry) => entry.id),
          description: 'Index universe when symbols is omitted. Defaults to russell3000.',
        },
        marketCapOperator: {
          type: 'string',
          enum: ['gt', 'gte', 'lt', 'lte', 'eq', 'between'],
          description: 'Optional market-cap condition for the index/US universe.',
        },
        marketCapValue: {
          type: 'string',
          description: 'Market-cap bound as a number or K/M/B/T value, for example "10B".',
        },
        marketCapValueTo: {
          type: 'string',
          description: 'Upper market-cap bound, required when marketCapOperator is between.',
        },
        sortBy: {
          type: 'string',
          description:
            'symbol, OHLCV, or a series name declared by the source. Defaults to symbol.',
        },
        direction: {
          type: 'string',
          enum: ['asc', 'desc'],
          description: 'Result direction. Defaults to asc.',
        },
        limit: { type: 'number', description: 'Matching rows to return, 1-100. Defaults to 25.' },
        offset: { type: 'number', description: 'Matching rows to skip for paging. Defaults to 0.' },
      },
      required: ['source'],
    },
  },
  {
    name: 'start_us_backtest',
    description:
      'Start a durable backtest of one ProScript v1 strategy across many US-listed stocks and ' +
      'return a run id immediately. Asynchronous: poll it with get_us_backtest, then read ' +
      'list_us_backtest_results / list_us_backtest_trades. US stocks only and cache-only (the ' +
      'run never fetches during execution) — for crypto use backtest_proscript. The vocabulary ' +
      `differs from backtest_proscript: timeframes are ${BACKTESTER_TIMEFRAMES.join('/')} and bars ` +
      `are capped at ${BACKTESTER_MAX_BARS}. One run freezes a single source, universe version, ` +
      'cutoff, timeframe and bar limit so every symbol is judged on the same definition.',
    inputSchema: {
      type: 'object',
      properties: {
        scope: {
          type: 'string',
          enum: ['selected', 'full'],
          description:
            '"selected" tests your symbol list. "full" tests every US-listed symbol in the current ' +
            'universe — thousands of symbols, hours of work, and only one may be active across the ' +
            'whole deployment.',
        },
        symbols: {
          type: 'array',
          items: { type: 'string' },
          description:
            `1-${BACKTESTER_MAX_SYMBOLS} unique US tickers, Yahoo-normalized (BRK-B, not BRK.B). ` +
            'Required when scope is "selected" and ignored for "full". Build it with screen_us_stocks.',
        },
        source: {
          type: 'string',
          description: 'ProScript v1 strategy source. Check it with validate_proscript first.',
        },
        timeframe: {
          type: 'string',
          enum: [...BACKTESTER_TIMEFRAMES],
          description: 'Candle interval. scope "full" is limited to 1d, 1w and 1M.',
        },
        bars: {
          type: 'number',
          description:
            `Bars per symbol, 2-${BACKTESTER_MAX_BARS}. Defaults to 500. Indicator warm-up is ` +
            'consumed inside this window, so a short one leaves the strategy blind at the start.',
        },
        startDate: {
          type: 'string',
          description:
            'Window start as a bare UTC date, YYYY-MM-DD. Must be given together with endDate; ' +
            'omit both for the most recent `bars` bars.',
        },
        endDate: {
          type: 'string',
          description:
            'Inclusive final UTC date, YYYY-MM-DD. Must be given together with startDate.',
        },
        waitSeconds: {
          type: 'number',
          description:
            `Poll before returning, 0-${MAX_WAIT_SECONDS}. Defaults to 0 (return immediately). ` +
            'Ignored for scope "full", which never finishes that fast.',
        },
        runId: {
          type: 'string',
          description:
            'Only for retrying a call that timed out: pass the runId from the failed attempt and ' +
            'the same run is resumed instead of a duplicate being started.',
        },
      },
      required: ['scope', 'source', 'timeframe'],
    },
  },
  {
    name: 'get_us_backtest',
    description:
      'Poll a durable run: status, progress, and the portfolio summary once symbols complete. ' +
      'Status is queued/running until it settles on completed, partial, cancelled or failed. ' +
      'Each symbol trades its own independent capital — the summary aggregates them and there is ' +
      'no combined equity curve.',
    inputSchema: {
      type: 'object',
      properties: {
        runId: { type: 'string', description: 'The runId from start_us_backtest.' },
        verbose: {
          type: 'boolean',
          description:
            'Return the full summary (long/short split, R multiples, holding periods, streaks) ' +
            'instead of the headline fields. Defaults to false.',
        },
      },
      required: ['runId'],
    },
  },
  {
    name: 'list_us_backtest_results',
    description:
      'Page a durable run\'s per-symbol results, ranked by metric. This is how to answer "which ' +
      'symbols did this strategy work on" without reading the whole run. Queued and errored ' +
      'symbols have no metrics and always sort last, in both directions.',
    inputSchema: {
      type: 'object',
      properties: {
        runId: { type: 'string', description: 'The runId from start_us_backtest.' },
        sort: {
          type: 'string',
          enum: [...BACKTESTER_RESULT_SORTS],
          description: 'Defaults to netReturnPercent. Use "ordinal" for the run\'s own order.',
        },
        direction: { type: 'string', enum: ['asc', 'desc'], description: 'Defaults to desc.' },
        status: {
          type: 'string',
          enum: ['success', 'error', 'queued'],
          description: 'Omit for every row. Use "error" to see which symbols lacked history.',
        },
        query: { type: 'string', description: 'Symbol substring, up to 64 characters.' },
        limit: {
          type: 'number',
          description: `Rows to return, 1-${BACKTESTER_MAX_PAGE_SIZE}. Defaults to 25.`,
        },
        offset: { type: 'number', description: 'Rows to skip for paging. Defaults to 0.' },
        verbose: {
          type: 'boolean',
          description:
            `Return each symbol's full metrics object instead of the compact row. Large — the ` +
            `page is capped at ${VERBOSE_PAGE_LIMIT} rows.`,
        },
      },
      required: ['runId'],
    },
  },
  {
    name: 'list_us_backtest_trades',
    description:
      "Page a durable run's closed-trade ledger. Sorting is run-wide across every symbol, so " +
      'sort "netPnl" desc gives the best trades of the whole run, not of one symbol. Filter to a ' +
      "single symbol with query. Omit sort for the ledger's own order.",
    inputSchema: {
      type: 'object',
      properties: {
        runId: { type: 'string', description: 'The runId from start_us_backtest.' },
        sort: {
          type: 'string',
          enum: [...BACKTESTER_TRADE_SORTS],
          description: 'Omit for run order (target order, then trade number).',
        },
        direction: { type: 'string', enum: ['asc', 'desc'], description: 'Defaults to asc.' },
        query: { type: 'string', description: 'Symbol substring, up to 64 characters.' },
        limit: {
          type: 'number',
          description: `Trades to return, 1-${BACKTESTER_MAX_PAGE_SIZE}. Defaults to 50.`,
        },
        offset: { type: 'number', description: 'Trades to skip for paging. Defaults to 0.' },
        verbose: {
          type: 'boolean',
          description:
            'Return every stored trade field (bar indices, commissions, R multiples, rule lines) ' +
            `instead of the compact row. The page is capped at ${VERBOSE_PAGE_LIMIT} trades.`,
        },
      },
      required: ['runId'],
    },
  },
  {
    name: 'cancel_us_backtest',
    description:
      'Request cancellation of a durable run. Cooperative: the worker finishes the symbol it is ' +
      'on and then stops, and results already computed stay queryable.',
    inputSchema: {
      type: 'object',
      properties: {
        runId: { type: 'string', description: 'The runId from start_us_backtest.' },
      },
      required: ['runId'],
    },
  },
  {
    name: 'get_us_backtest_guide',
    description:
      'How durable US-stock runs behave: scope rules, execution and fill semantics, the ' +
      `${BACKTESTER_FULL_MIN_COVERAGE_PERCENT}% cache-coverage gate that turns thin symbols into ` +
      'failed rows, the hard limits, and a working ProScript example. Read this before ' +
      'interpreting a run whose symbols failed.',
    inputSchema: {
      type: 'object',
      properties: {
        section: {
          type: 'string',
          enum: ['selected', 'full', 'execution', 'limits', 'example'],
          description: 'One section only. Omit for all of them.',
        },
      },
    },
  },
];

/** Tools that only make sense once a durable backtester host is configured. */
const BACKTESTER_READ_TOOLS = new Set([
  'get_us_backtest',
  'list_us_backtest_results',
  'list_us_backtest_trades',
]);
/** Tools that create or cancel work on that host. */
const BACKTESTER_WRITE_TOOLS = new Set(['start_us_backtest', 'cancel_us_backtest']);
const MARKET_DATA_READ_TOOLS = new Set(['scan_us_stocks_proscript']);

/**
 * Who is asking. The stdio binary runs on the caller's own machine, under their
 * own environment and their own `PROCHARTING_ACCESS_TOKEN`, so it gets every
 * tool. The app's `/api/mcp` route authenticates nobody, and a durable run is
 * addressed by a bare UUID with no per-user authorization behind it — so that
 * surface must not carry the durable-backtester tools at all.
 */
export interface McpToolScope {
  durableBacktester?: boolean;
}

const isDurableBacktesterTool = (name: string): boolean =>
  BACKTESTER_READ_TOOLS.has(name) || BACKTESTER_WRITE_TOOLS.has(name);

const DURABLE_BACKTESTER_UNAVAILABLE =
  'is not available over this server. Durable backtest runs are addressed by run id with no ' +
  'per-user authorization, so they are served only by the local stdio MCP server.';

/**
 * The advertised tool list for this deployment. A tool that is guaranteed to
 * error is worse than an absent one — it spends the client's tool budget and
 * invites the model to keep retrying — so the durable-backtester tools appear
 * only when they can actually run.
 */
export const listMcpTools = (scope: McpToolScope = {}): McpToolDefinition[] => {
  const durableBacktester = scope.durableBacktester ?? true;
  const configured = isBacktesterConfigured();
  return MCP_TOOL_DEFINITIONS.filter((tool) => {
    if (MARKET_DATA_READ_TOOLS.has(tool.name) && !configured) return false;
    if (!durableBacktester && isDurableBacktesterTool(tool.name)) return false;
    if (BACKTESTER_WRITE_TOOLS.has(tool.name)) return configured && runsEnabled();
    if (BACKTESTER_READ_TOOLS.has(tool.name)) return configured;
    return true;
  });
};

export const callMcpTool = async (
  name: string,
  args: Record<string, unknown>,
  scope: McpToolScope = {},
): Promise<unknown> => {
  if (name === 'scan_market') return handleScanMarket(args);
  if (name === 'backtest_proscript') return handleBacktestProscript(args);
  if (name === 'validate_proscript') return handleValidateProscript(args);
  if (name === 'screen_us_stocks') return handleScreenUsStocks(args);
  if (name === 'scan_us_stocks_proscript') return handleScanUsStocksProscript(args);
  if (name === 'get_us_backtest_guide') return handleGetUsBacktestGuide(args);

  if (scope.durableBacktester === false && isDurableBacktesterTool(name)) {
    throw new Error(`${name} ${DURABLE_BACKTESTER_UNAVAILABLE}`);
  }
  if (BACKTESTER_WRITE_TOOLS.has(name) && !runsEnabled()) {
    throw new Error(
      `${name} is disabled on this server. Set PROCHARTING_MCP_ENABLE_RUNS=1 to allow starting ` +
        'and cancelling durable backtests.',
    );
  }
  if (name === 'start_us_backtest') return handleStartUsBacktest(args);
  if (name === 'get_us_backtest') return handleGetUsBacktest(args);
  if (name === 'list_us_backtest_results') return handleListUsBacktestResults(args);
  if (name === 'list_us_backtest_trades') return handleListUsBacktestTrades(args);
  if (name === 'cancel_us_backtest') return handleCancelUsBacktest(args);
  throw new Error(`Unknown tool "${name}".`);
};
