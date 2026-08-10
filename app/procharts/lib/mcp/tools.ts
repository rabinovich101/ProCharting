import {
  applyScannerQuery,
  collectScannerIndicatorColumns,
  hasActiveScannerIndicatorFilters,
  isScannerFieldFilter,
  normalizeScannerFieldFilters,
  SCANNER_ASSET_GROUPS,
  SCANNER_FILTER_FIELDS,
  SCANNER_FILTER_OPERATORS,
  SCANNER_FILTER_TARGETS,
  SCANNER_INDICATOR_TIMEFRAMES,
  SCANNER_MAX_SLOPE_LOOKBACK,
  SCANNER_SLOPE_OPERATORS,
  SCANNER_SORT_KEYS,
  type ScannerAssetGroup,
  type ScannerFieldFilter,
  type ScannerQuery,
  type ScannerRow,
} from '@/lib/scanner';
import { resolveScannerSlopes } from '@/lib/scannerBars';
import { loadScannerAssetGroup } from '@/lib/scannerProviders';
import {
  compileProScript,
  DEFAULT_PROSCRIPT_SOURCE,
  ProScriptError,
  runProScript,
  selectCompletedStrategyCandles,
} from '@/lib/strategy';
import {
  fetchMcpCandles,
  MCP_MARKETS,
  MCP_MAX_BARS,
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

const asStringArray = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];

const handleScanMarket = async (args: Record<string, unknown>) => {
  const requestedGroups = asStringArray(args.assetGroups).filter((group) =>
    (SCANNER_ASSET_GROUPS as readonly string[]).includes(group),
  ) as ScannerAssetGroup[];
  const assetGroups: ScannerAssetGroup[] =
    requestedGroups.length > 0
      ? Array.from(new Set(requestedGroups))
      : ['spot', 'futures'];

  const fieldFilterCandidates: ScannerFieldFilter[] = Array.isArray(args.filters)
    ? args.filters.flatMap((filter): ScannerFieldFilter[] => {
        if (!filter || typeof filter !== 'object') return [];
        const candidate = filter as Partial<ScannerFieldFilter>;
        if (
          !(SCANNER_FILTER_FIELDS as readonly string[]).includes(candidate.field as string) ||
          !(SCANNER_FILTER_OPERATORS as readonly string[]).includes(candidate.operator as string) ||
          typeof candidate.value !== 'string'
        ) {
          return [];
        }
        const normalized = {
          field: candidate.field as ScannerFieldFilter['field'],
          operator: candidate.operator as ScannerFieldFilter['operator'],
          value: candidate.value.slice(0, 80),
          ...(typeof candidate.valueTo === 'string' ? { valueTo: candidate.valueTo.slice(0, 80) } : {}),
          ...(typeof candidate.length === 'string' ? { length: candidate.length } : {}),
          ...(typeof candidate.length2 === 'string' ? { length2: candidate.length2 } : {}),
          ...(typeof candidate.timeframe === 'string' ? { timeframe: candidate.timeframe } : {}),
          ...(typeof candidate.target === 'string' ? { target: candidate.target } : {}),
          ...(typeof candidate.targetLength === 'string'
            ? { targetLength: candidate.targetLength }
            : {}),
          ...(typeof candidate.targetLine === 'string' ? { targetLine: candidate.targetLine } : {}),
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
        };
        return isScannerFieldFilter(normalized) ? [normalized] : [];
      }).slice(0, 20)
    : [];
  const fieldFilters = normalizeScannerFieldFilters(fieldFilterCandidates, 20);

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
    sort: (SCANNER_SORT_KEYS as readonly string[]).includes(args.sort as string)
      ? (args.sort as ScannerQuery['sort'])
      : 'quoteVolume',
    direction: args.direction === 'asc' ? 'asc' : 'desc',
    offset: Math.max(0, Math.floor(Number(args.offset)) || 0),
    limit: Math.max(1, Math.min(100, Math.floor(Number(args.limit)) || 25)),
  };

  const indicatorColumns = collectScannerIndicatorColumns(fieldFilters);
  const requiresIndicatorData = hasActiveScannerIndicatorFilters(fieldFilters);
  const results = await Promise.allSettled(
    assetGroups.map((group) =>
      loadScannerAssetGroup(group, indicatorColumns, requiresIndicatorData),
    ),
  );
  const rows = results.flatMap((result) => (result.status === 'fulfilled' ? result.value : []));
  const warnings = results.flatMap((result, index) =>
    result.status === 'rejected'
      ? [`${assetGroups[index]} data is temporarily unavailable.`]
      : [],
  );
  if (rows.length === 0) {
    throw new Error('Scanner data is temporarily unavailable for the requested asset groups.');
  }

  const slopes = await resolveScannerSlopes(rows, query);
  const { rows: matched, total } = applyScannerQuery(slopes.rows, query);
  const extraFields = new Set<string>([query.sort, ...fieldFilters.map((filter) => filter.field)]);
  return {
    total,
    offset: query.offset,
    limit: query.limit,
    updatedAt: Date.now(),
    warnings: [...warnings, ...slopes.warnings],
    rows: matched.map((row) => trimScannerRow(row, extraFields)),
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
    typeof args.source === 'string' && args.source.trim()
      ? args.source
      : DEFAULT_PROSCRIPT_SOURCE;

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
    // Present only when the caller pinned a window, so a provider clamp or a
    // short history is visible against what was asked for.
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

export const MCP_TOOL_DEFINITIONS: McpToolDefinition[] = [
  {
    name: 'scan_market',
    description:
      'Scan ProCharting markets (stocks, indices, crypto spot, crypto futures) with the ProCharting scanner engine. ' +
      'Returns matching symbols with price, change, volume, and any fields referenced by filters/sort. ' +
      'Numeric filter values accept plain numbers or K/M/B/T suffixes (for example "100M"). ' +
      'Numeric operators: gt, gte, lt, lte, eq, between (between requires valueTo). ' +
      'Text operators for market/currency/sector/industry/country: is, isNot, contains. ' +
      'Moving averages (sma, ema, hma, vwma, vwap) additionally accept outside, crosses, ' +
      'crossesUp, crossesDown, abovePercent and belowPercent, and can be compared against a ' +
      'target series instead of a number. ' +
      'Technical indicator filters support length/timeframe parameters and stock assets. ' +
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
              valueTo: {
                type: 'string',
                description:
                  'Second bound, for "between"/"outside" and for the upper end of a percentage band.',
              },
              length: {
                type: 'string',
                description: 'Optional supported calculation length, or fast length for SMA/EMA Cross.',
              },
              length2: {
                type: 'string',
                description: 'Optional slow length for SMA/EMA Cross.',
              },
              timeframe: {
                type: 'string',
                enum: [...SCANNER_INDICATOR_TIMEFRAMES],
                description: 'Optional indicator timeframe. Defaults to 1D.',
              },
              target: {
                type: 'string',
                enum: [...SCANNER_FILTER_TARGETS],
                description:
                  'Series a moving average is compared against. Defaults to "value" (the typed number).',
              },
              targetLength: {
                type: 'string',
                description: 'Length of the target, when the target is sma, ema or hma.',
              },
              targetLine: {
                type: 'string',
                description:
                  'Line of a multi-line target: upper/basis/lower, upper/middle/lower, or conversion/base/lead1/lead2.',
              },
              slopeOperator: {
                type: 'string',
                enum: [...SCANNER_SLOPE_OPERATORS],
                description:
                  'Extra condition on the average\'s own past, for sma/ema on the 1D timeframe: ' +
                  'gt/lt for higher/lower than it was, abovePercent/belowPercent for a rise/fall band.',
              },
              slopeLookback: {
                type: 'string',
                description: `How many daily bars back the slope reads, 1-${SCANNER_MAX_SLOPE_LOOKBACK}. Required by slopeOperator.`,
              },
              slopeValue: {
                type: 'string',
                description: 'Lower percentage bound of the move, for slope abovePercent/belowPercent.',
              },
              slopeValueTo: {
                type: 'string',
                description: 'Optional upper percentage bound of the move. Empty leaves the band open-ended.',
              },
            },
            required: ['field', 'operator', 'value'],
          },
          description:
            'Field filters, for example {field: "rsi", operator: "lt", value: "30", length: "14", timeframe: "1D"}, ' +
            '{field: "sma", operator: "crossesUp", value: "", length: "50", target: "sma", targetLength: "200", timeframe: "1D"} ' +
            'for a golden cross, {field: "smaCross", operator: "is", value: "up", length: "9", length2: "21", timeframe: "1D"}, ' +
            'or {field: "sma", operator: "belowPercent", value: "5", valueTo: "10", length: "150", target: "price", ' +
            'slopeOperator: "gt", slopeLookback: "10"} for an SMA 150 that sits 5-10% under price and is higher than it was 10 bars ago.',
        },
        search: { type: 'string', description: 'Free-text match on symbol, name, market, currency.' },
        sort: { type: 'string', enum: [...SCANNER_SORT_KEYS], description: 'Defaults to quoteVolume.' },
        direction: { type: 'string', enum: ['asc', 'desc'], description: 'Defaults to desc.' },
        limit: { type: 'number', description: 'Rows to return, 1-100. Defaults to 25.' },
        offset: { type: 'number', description: 'Rows to skip for paging. Defaults to 0.' },
      },
    },
  },
  {
    name: 'backtest_proscript',
    description:
      'Backtest a ProScript v1 strategy on historical candles from Binance, Bybit, or Yahoo Finance. ' +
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
          description: 'Candle source: binance_spot, binance_futures, bybit_spot, bybit_linear, bybit_inverse, or yahoo (stocks/indices).',
        },
        symbol: { type: 'string', description: 'For example BTCUSDT (crypto) or AAPL / ^GSPC (yahoo).' },
        timeframe: { type: 'string', enum: [...MCP_TIMEFRAMES], description: 'Candle interval.' },
        bars: {
          type: 'number',
          description: `Maximum candles to test, 50-${MCP_MAX_BARS}. Defaults to 500. Takes the most recent candles in the window. The last still-open candle is dropped before testing.`,
        },
        startDate: {
          type: 'string',
          description:
            'Optional window start, YYYY-MM-DD or ISO timestamp. Omit to go `bars` back from endDate.',
        },
        endDate: {
          type: 'string',
          description:
            'Optional window end, YYYY-MM-DD or ISO timestamp (a bare date includes that whole day). Omit for the latest candle. Yahoo intraday is limited by the provider to 60 days back for 5m/15m/30m and 730 days for 1h/4h; the returned `range` shows what was actually covered.',
        },
        source: { type: 'string', description: 'ProScript v1 strategy source. Defaults to the EMA crossover example.' },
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
];

export const callMcpTool = async (
  name: string,
  args: Record<string, unknown>,
): Promise<unknown> => {
  if (name === 'scan_market') return handleScanMarket(args);
  if (name === 'backtest_proscript') return handleBacktestProscript(args);
  if (name === 'validate_proscript') return handleValidateProscript(args);
  throw new Error(`Unknown tool "${name}".`);
};
