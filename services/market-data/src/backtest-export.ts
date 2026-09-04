import { createRequire } from 'node:module';
import path from 'node:path';
import { Readable } from 'node:stream';

import PDFDocument from 'pdfkit';

import type { BacktestRunResource, BacktestSidePerformance, BacktestSummary } from './backtests.ts';
import type { Db } from './db.ts';

export type BacktestExportFormat = 'csv' | 'pdf';

export interface BacktestExportResultRow {
  bars: number | null;
  buyHoldReturnPercent: number | null;
  error: string | null;
  excessReturnPercent: number | null;
  historyEnd: number | null;
  historyStart: number | null;
  maxDrawdownPercent: number | null;
  netReturnPercent: number | null;
  ordinal: number;
  profitFactor: number | null;
  status: 'error' | 'queued' | 'success';
  symbol: string;
  totalTrades: number | null;
  winRatePercent: number | null;
}

export interface BacktestExportTradeRow {
  entryPrice: number;
  entryTime: number;
  exitPrice: number;
  exitReason: string;
  exitTime: number;
  netPnl: number;
  quantity: number;
  side: 'long' | 'short';
  symbol: string;
  totalCommission: number;
  tradeOrdinal: number;
}

export interface BacktestExportSource {
  countStoredTrades(signal: AbortSignal): Promise<number>;
  results(signal: AbortSignal): AsyncIterable<BacktestExportResultRow>;
  trades(signal: AbortSignal): AsyncIterable<BacktestExportTradeRow>;
}

export interface BacktestExportResource {
  contentType: string;
  filename: string;
  stream: Readable;
}

type JsonRecord = Record<string, unknown>;
type SummaryMetric = {
  key: string;
  label: string;
  value: boolean | number | string | null;
};

const EXPORT_BATCH_SIZE = 1_000;
const CSV_HEADERS = [
  'record_type',
  'run_id',
  'run_state',
  'generated_at_utc',
  'created_at_utc',
  'scope',
  'timeframe',
  'engine_version',
  'strategy_hash',
  'requested_bars',
  'start_time_utc',
  'end_before_utc',
  'as_of_utc',
  'started_at_utc',
  'finished_at_utc',
  'universe_version',
  'run_error',
  'total_symbols',
  'processed_symbols',
  'successful_symbols',
  'failed_symbols',
  'metric',
  'metric_value',
  'ordinal',
  'symbol',
  'status',
  'bars',
  'range_start_utc',
  'range_end_utc',
  'net_return_percent',
  'buy_hold_return_percent',
  'excess_return_percent',
  'max_drawdown_percent',
  'total_trades',
  'win_rate_percent',
  'profit_factor',
  'error',
  'trade_ordinal',
  'side',
  'entry_time_utc',
  'exit_time_utc',
  'quantity',
  'entry_price',
  'exit_price',
  'total_commission',
  'net_pnl',
  'exit_reason',
  'strategy_language',
] as const;
type CsvHeader = (typeof CSV_HEADERS)[number];
type CsvRow = Partial<Record<CsvHeader, boolean | number | string | null>>;

const require = createRequire(import.meta.url);
const fontRoot = path.dirname(require.resolve('dejavu-fonts-ttf/package.json'));
const regularFontPath = path.join(fontRoot, 'ttf', 'DejaVuSans.ttf');
const boldFontPath = path.join(fontRoot, 'ttf', 'DejaVuSans-Bold.ttf');

const asRecord = (value: unknown): JsonRecord | null => {
  if (typeof value === 'string') {
    try {
      return asRecord(JSON.parse(value));
    } catch {
      return null;
    }
  }
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as JsonRecord)
    : null;
};

const readString = (record: JsonRecord | null, keys: readonly string[], fallback = ''): string => {
  if (!record) return fallback;
  for (const key of keys) {
    const value = record[key];
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return fallback;
};

const readNumber = (record: JsonRecord | null, keys: readonly string[]): number | null => {
  if (!record) return null;
  for (const key of keys) {
    const value = record[key];
    if (typeof value === 'number' && Number.isFinite(value)) return value;
    if (typeof value === 'string' && value.trim()) {
      const parsed = Number(value);
      if (Number.isFinite(parsed)) return parsed;
    }
  }
  return null;
};

const profitFactor = (record: JsonRecord | null): number | null => {
  const state = readString(record, ['profitFactorState', 'profit_factor_state']).toLowerCase();
  if (state === 'infinite') return Number.POSITIVE_INFINITY;
  if (state === 'undefined') return null;
  return readNumber(record, ['profitFactor', 'profit_factor']);
};

const sanitizeSpreadsheetText = (value: string): string =>
  /^(?:[\t\r\n]|[\u0000-\u0020]*[=+\-@])/u.test(value) ? `'${value}` : value;

const escapeCsvCell = (value: CsvRow[CsvHeader]): string => {
  if (value === null || value === undefined) return '';
  const text = typeof value === 'string' ? sanitizeSpreadsheetText(value) : String(value);
  return /[",\r\n]/u.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
};

const csvLine = (row: CsvRow): string =>
  `${CSV_HEADERS.map((header) => escapeCsvCell(row[header])).join(',')}\r\n`;

const toIsoTimestamp = (value: number | string | null): string => {
  if (value === null || value === '') return '';
  const numeric = typeof value === 'number' ? value : Number(value);
  const epoch = Number.isFinite(numeric)
    ? Math.abs(numeric) < 10_000_000_000
      ? numeric * 1_000
      : numeric
    : value;
  const date = new Date(epoch);
  return Number.isNaN(date.getTime()) ? String(value) : date.toISOString();
};

const profitFactorValue = (
  value: number | null,
  state: 'finite' | 'infinite' | 'undefined' = 'finite',
): number | "Infinity" | null => {
  if (state === 'infinite') return 'Infinity';
  if (state === 'undefined' || value === null) return null;
  return Number.isFinite(value) ? value : 'Infinity';
};

const sideMetrics = (
  prefix: 'long' | 'short',
  label: 'Long' | 'Short',
  performance: BacktestSidePerformance | null,
): SummaryMetric[] => {
  if (!performance) return [];
  return [
    { key: `${prefix}_net_profit`, label: `${label} net P&L`, value: performance.netProfit },
    { key: `${prefix}_total_trades`, label: `${label} trades`, value: performance.totalTrades },
    {
      key: `${prefix}_winning_trades`,
      label: `${label} winning trades`,
      value: performance.winningTrades,
    },
    {
      key: `${prefix}_losing_trades`,
      label: `${label} losing trades`,
      value: performance.losingTrades,
    },
    {
      key: `${prefix}_win_rate_percent`,
      label: `${label} win rate`,
      value: performance.winRatePercent,
    },
    {
      key: `${prefix}_average_trade_return_percent`,
      label: `${label} average return / trade`,
      value: performance.averageReturnPercent,
    },
    {
      key: `${prefix}_profit_factor`,
      label: `${label} profit factor`,
      value: profitFactorValue(performance.profitFactor, performance.profitFactorState),
    },
  ];
};

const summaryMetrics = (summary: BacktestSummary | null): SummaryMetric[] => {
  if (!summary) return [];
  return [
    {
      key: 'summary_schema_version',
      label: 'Summary schema version',
      value: summary.summarySchemaVersion,
    },
    {
      key: 'trade_statistics_complete',
      label: 'Trade statistics complete',
      value: summary.tradeStatisticsComplete,
    },
    { key: 'net_profit', label: 'Net profit', value: summary.netProfit },
    {
      key: 'capital_weighted_return_percent',
      label: 'Capital-weighted return',
      value: summary.capitalWeightedReturnPercent,
    },
    {
      key: 'median_symbol_return_percent',
      label: 'Median symbol return',
      value: summary.medianReturnPercent,
    },
    {
      key: 'worst_symbol_drawdown_percent',
      label: 'Worst symbol drawdown',
      value: summary.worstDrawdownPercent,
    },
    { key: 'profitable_symbols', label: 'Profitable symbols', value: summary.profitable },
    { key: 'total_trades', label: 'Total trades', value: summary.totalTrades },
    { key: 'winning_trades', label: 'Winning trades', value: summary.winningTrades },
    { key: 'losing_trades', label: 'Losing trades', value: summary.losingTrades },
    { key: 'win_rate_percent', label: 'Win rate', value: summary.winRatePercent },
    {
      key: 'average_trade_return_percent',
      label: 'Average return / trade',
      value: summary.averageTradeReturnPercent,
    },
    {
      key: 'median_trade_return_percent',
      label: 'Median return / trade',
      value: summary.medianTradeReturnPercent,
    },
    {
      key: 'median_trade_return_estimated',
      label: 'Median return estimated',
      value: summary.medianTradeReturnEstimated,
    },
    {
      key: 'profit_factor',
      label: 'Profit factor',
      value: profitFactorValue(summary.profitFactor, summary.profitFactorState),
    },
    { key: 'expectancy', label: 'Expectancy', value: summary.expectancy },
    {
      key: 'average_r_multiple',
      label: 'Average R multiple',
      value: summary.averageRMultiple,
    },
    { key: 'r_multiple_trades', label: 'Trades with risk', value: summary.rMultipleTrades },
    {
      key: 'average_winner',
      label: 'Average winner',
      value: summary.averageWinner?.netProfit ?? null,
    },
    {
      key: 'average_winner_return_percent',
      label: 'Average winner return',
      value: summary.averageWinner?.returnPercent ?? null,
    },
    {
      key: 'average_loser',
      label: 'Average loser',
      value: summary.averageLoser?.netProfit ?? null,
    },
    {
      key: 'average_loser_return_percent',
      label: 'Average loser return',
      value: summary.averageLoser?.returnPercent ?? null,
    },
    {
      key: 'largest_winner',
      label: 'Largest winner',
      value: summary.largestWinner?.netProfit ?? null,
    },
    {
      key: 'largest_winner_return_percent',
      label: 'Largest winner return',
      value: summary.largestWinner?.returnPercent ?? null,
    },
    {
      key: 'largest_loser',
      label: 'Largest loser',
      value: summary.largestLoser?.netProfit ?? null,
    },
    {
      key: 'largest_loser_return_percent',
      label: 'Largest loser return',
      value: summary.largestLoser?.returnPercent ?? null,
    },
    {
      key: 'max_consecutive_wins',
      label: 'Maximum consecutive wins',
      value: summary.maxConsecutiveWins,
    },
    {
      key: 'max_consecutive_losses',
      label: 'Maximum consecutive losses',
      value: summary.maxConsecutiveLosses,
    },
    {
      key: 'average_holding_bars',
      label: 'Average holding bars',
      value: summary.averageHoldingBars,
    },
    {
      key: 'average_holding_milliseconds',
      label: 'Average holding milliseconds',
      value: summary.averageHoldingMilliseconds,
    },
    ...sideMetrics('long', 'Long', summary.longPerformance),
    ...sideMetrics('short', 'Short', summary.shortPerformance),
  ];
};

const tradeLedgerStatus = (run: BacktestRunResource, storedTrades: number): "unavailable_legacy" | "count_mismatch" | "complete" => {
  const reportedTrades = run.summary?.totalTrades ?? 0;
  if (reportedTrades > 0 && storedTrades === 0 && !run.summary?.tradeStatisticsComplete) {
    return 'unavailable_legacy';
  }
  if (reportedTrades !== storedTrades) return 'count_mismatch';
  return 'complete';
};

const generatedFilename = (
  run: BacktestRunResource,
  format: BacktestExportFormat,
  generatedAt: Date,
): string => `procharting-backtest-${run.id}-${generatedAt.toISOString().slice(0, 10)}.${format}`;

const RESULT_EXPORT_SQL = `
  select target.ordinal, target.symbol, result.status, result.bars_used,
         result.history_start, result.history_end, result.metrics, result.error
    from public.strategy_backtest_targets as target
    left join public.strategy_backtest_results as result
      on result.run_id = target.run_id and result.symbol = target.symbol
   where target.run_id = $1 and target.ordinal > $2
   order by target.ordinal asc
   limit $3`;

const TRADE_EXPORT_SQL = `
  select target.ordinal as target_ordinal, trade.symbol, trade.trade_ordinal, trade.trade
    from public.strategy_backtest_trades as trade
    join public.strategy_backtest_targets as target
      on target.run_id = trade.run_id and target.symbol = trade.symbol
   where trade.run_id = $1
     and (target.ordinal, trade.trade_ordinal) > ($2, $3)
   order by target.ordinal asc, trade.trade_ordinal asc
   limit $4`;

const resultRows = async function* (
  db: Db,
  runId: string,
  signal: AbortSignal,
): AsyncGenerator<BacktestExportResultRow> {
  type ResultRow = {
    bars_used: number | null;
    error: string | null;
    history_end: number | null;
    history_start: number | null;
    metrics: unknown;
    ordinal: number;
    status: 'error' | 'success' | null;
    symbol: string;
  };
  let afterOrdinal = -1;
  while (true) {
    signal.throwIfAborted();
    const page = await db.query(RESULT_EXPORT_SQL, [runId, afterOrdinal, EXPORT_BATCH_SIZE]);
    if (page.rows.length === 0) return;
    for (const rawRow of page.rows) {
      signal.throwIfAborted();
      const row = rawRow as ResultRow;
      const metrics = asRecord(row.metrics);
      const netReturnPercent = readNumber(metrics, ['netProfitPercent', 'net_return_percent']);
      const buyHoldReturnPercent = readNumber(metrics, [
        'buyAndHoldReturnPercent',
        'buyHoldReturnPercent',
        'buy_hold_return_percent',
      ]);
      yield {
        bars: row.bars_used,
        buyHoldReturnPercent,
        error: row.error,
        excessReturnPercent:
          netReturnPercent !== null && buyHoldReturnPercent !== null
            ? netReturnPercent - buyHoldReturnPercent
            : null,
        historyEnd: row.history_end,
        historyStart: row.history_start,
        maxDrawdownPercent: readNumber(metrics, ['maxDrawdownPercent', 'max_drawdown_percent']),
        netReturnPercent,
        ordinal: row.ordinal,
        profitFactor: profitFactor(metrics),
        status: row.status ?? 'queued',
        symbol: row.symbol,
        totalTrades: readNumber(metrics, ['totalTrades', 'total_trades']),
        winRatePercent: readNumber(metrics, ['winRatePercent', 'win_rate_percent']),
      };
    }
    const nextOrdinal = Number((page.rows.at(-1) as ResultRow).ordinal);
    if (!Number.isInteger(nextOrdinal) || nextOrdinal <= afterOrdinal) {
      throw new Error('Backtest result export pagination did not advance.');
    }
    afterOrdinal = nextOrdinal;
  }
};

const tradeRows = async function* (
  db: Db,
  runId: string,
  signal: AbortSignal,
): AsyncGenerator<BacktestExportTradeRow> {
  type TradeRow = {
    symbol: string;
    target_ordinal: number;
    trade: unknown;
    trade_ordinal: number;
  };
  let afterTargetOrdinal = -1;
  let afterTradeOrdinal = -1;
  while (true) {
    signal.throwIfAborted();
    const page = await db.query(TRADE_EXPORT_SQL, [
      runId,
      afterTargetOrdinal,
      afterTradeOrdinal,
      EXPORT_BATCH_SIZE,
    ]);
    if (page.rows.length === 0) return;
    for (const rawRow of page.rows) {
      signal.throwIfAborted();
      const row = rawRow as TradeRow;
      const trade = asRecord(row.trade);
      const side = readString(trade, ['side']).toLowerCase();
      const entryTime = readNumber(trade, ['entryTime', 'entry_time']);
      const exitTime = readNumber(trade, ['exitTime', 'exit_time']);
      const quantity = readNumber(trade, ['quantity', 'qty']);
      const entryPrice = readNumber(trade, ['entryPrice', 'entry_price']);
      const exitPrice = readNumber(trade, ['exitPrice', 'exit_price']);
      const totalCommission = readNumber(trade, ['totalCommission', 'total_commission']);
      const netPnl = readNumber(trade, ['netPnl', 'net_pnl', 'netProfit', 'net_profit']);
      const exitReason = readString(trade, ['exitReason', 'exit_reason']);
      if (
        !trade ||
        (side !== 'long' && side !== 'short') ||
        entryTime === null ||
        exitTime === null ||
        quantity === null ||
        entryPrice === null ||
        exitPrice === null ||
        totalCommission === null ||
        netPnl === null ||
        !exitReason
      ) {
        throw new Error(
          `Stored backtest trade ${row.symbol} #${row.trade_ordinal} has an invalid payload.`,
        );
      }
      yield {
        entryPrice,
        entryTime,
        exitPrice,
        exitReason,
        exitTime,
        netPnl,
        quantity,
        side,
        symbol: row.symbol,
        totalCommission,
        tradeOrdinal: row.trade_ordinal,
      };
    }
    const last = page.rows.at(-1) as TradeRow;
    const nextTargetOrdinal = Number(last.target_ordinal);
    const nextTradeOrdinal = Number(last.trade_ordinal);
    if (
      !Number.isInteger(nextTargetOrdinal) ||
      !Number.isInteger(nextTradeOrdinal) ||
      nextTargetOrdinal < afterTargetOrdinal ||
      (nextTargetOrdinal === afterTargetOrdinal && nextTradeOrdinal <= afterTradeOrdinal)
    ) {
      throw new Error('Backtest trade export pagination did not advance.');
    }
    afterTargetOrdinal = nextTargetOrdinal;
    afterTradeOrdinal = nextTradeOrdinal;
  }
};

export const createPostgresBacktestExportSource = (
  db: Db,
  runId: string,
): BacktestExportSource => ({
  countStoredTrades: async (signal): Promise<number> => {
    signal.throwIfAborted();
    const result = await db.query(
      `select count(*)::int as count
         from public.strategy_backtest_trades
        where run_id = $1`,
      [runId],
    );
    signal.throwIfAborted();
    return Number((result.rows[0] as { count?: number } | undefined)?.count ?? 0);
  },
  results: (signal) => resultRows(db, runId, signal),
  trades: (signal) => tradeRows(db, runId, signal),
});

const csvMetadataRow = (run: BacktestRunResource, generatedAt: Date): CsvRow => ({
  record_type: 'report',
  run_id: run.id,
  run_state: run.status,
  generated_at_utc: generatedAt.toISOString(),
  created_at_utc: toIsoTimestamp(run.createdAt),
  scope: run.scope,
  timeframe: run.timeframe,
  engine_version: run.engineVersion,
  strategy_hash: run.strategyHash,
  requested_bars: run.requestedBars,
  start_time_utc: toIsoTimestamp(run.startTime),
  end_before_utc: toIsoTimestamp(run.endTime),
  as_of_utc: toIsoTimestamp(run.asOf),
  started_at_utc: toIsoTimestamp(run.startedAt),
  finished_at_utc: toIsoTimestamp(run.completedAt),
  universe_version: run.universeVersion,
  run_error: run.error,
  total_symbols: run.progress.total,
  processed_symbols: run.progress.completed,
  successful_symbols: run.progress.succeeded,
  failed_symbols: run.progress.failed,
  strategy_language: run.strategyLanguage ?? 'proscript',
});

export const streamBacktestCsv = async function* (
  run: BacktestRunResource,
  source: BacktestExportSource,
  signal: AbortSignal,
  generatedAt: Date,
): AsyncGenerator<string> {
  const storedTrades = await source.countStoredTrades(signal);
  const ledgerStatus = tradeLedgerStatus(run, storedTrades);
  yield `\uFEFF${CSV_HEADERS.join(',')}\r\n`;
  yield csvLine(csvMetadataRow(run, generatedAt));
  for (const metric of [
    ...summaryMetrics(run.summary),
    { key: 'stored_trade_rows', label: 'Stored trade rows', value: storedTrades },
    { key: 'trade_ledger_status', label: 'Trade ledger status', value: ledgerStatus },
  ]) {
    yield csvLine({
      record_type: 'summary_metric',
      run_id: run.id,
      metric: metric.key,
      metric_value: metric.value,
    });
  }
  let exportedResults = 0;
  for await (const result of source.results(signal)) {
    yield csvLine({
      record_type: 'symbol_result',
      run_id: run.id,
      ordinal: result.ordinal,
      symbol: result.symbol,
      status: result.status,
      bars: result.bars,
      range_start_utc: toIsoTimestamp(result.historyStart),
      range_end_utc: toIsoTimestamp(result.historyEnd),
      net_return_percent: result.netReturnPercent,
      buy_hold_return_percent: result.buyHoldReturnPercent,
      excess_return_percent: result.excessReturnPercent,
      max_drawdown_percent: result.maxDrawdownPercent,
      total_trades: result.totalTrades,
      win_rate_percent: result.winRatePercent,
      profit_factor: profitFactorValue(result.profitFactor),
      error: result.error,
    });
    exportedResults += 1;
  }
  if (exportedResults !== run.progress.total) {
    throw new Error(
      `Backtest export expected ${run.progress.total} symbol rows but read ${exportedResults}.`,
    );
  }
  let exportedTrades = 0;
  for await (const trade of source.trades(signal)) {
    yield csvLine({
      record_type: 'trade',
      run_id: run.id,
      symbol: trade.symbol,
      trade_ordinal: trade.tradeOrdinal,
      side: trade.side,
      entry_time_utc: toIsoTimestamp(trade.entryTime),
      exit_time_utc: toIsoTimestamp(trade.exitTime),
      quantity: trade.quantity,
      entry_price: trade.entryPrice,
      exit_price: trade.exitPrice,
      total_commission: trade.totalCommission,
      net_pnl: trade.netPnl,
      exit_reason: trade.exitReason,
    });
    exportedTrades += 1;
  }
  if (exportedTrades !== storedTrades) {
    throw new Error(
      `Backtest export expected ${storedTrades} stored trade rows but read ${exportedTrades}.`,
    );
  }
};

const PDF_COLORS = {
  accent: '#422082',
  border: '#d8d0e3',
  ink: '#1f1633',
  muted: '#685f75',
  paper: '#ffffff',
  surface: '#f8f5fb',
};
const PDF_MONEY_METRICS = new Set([
  'average_loser',
  'average_winner',
  'expectancy',
  'largest_loser',
  'largest_winner',
  'long_net_profit',
  'net_profit',
  'short_net_profit',
]);

const formatNumber = (value: number | null, maximumFractionDigits = 2): string => {
  if (value === null) return '-';
  if (!Number.isFinite(value)) return 'Infinity';
  return value.toLocaleString('en-US', { maximumFractionDigits });
};
const formatPercent = (value: number | null): string => (value === null ? '-' : `${formatNumber(value)}%`);
const formatMoney = (value: number | null): string =>
  value === null
    ? '-'
    : value.toLocaleString('en-US', {
        currency: 'USD',
        maximumFractionDigits: 2,
        minimumFractionDigits: 2,
        style: 'currency',
      });
const formatDate = (value: number | string | null): string => {
  const iso = toIsoTimestamp(value);
  return iso ? iso.replace('T', ' ').replace('.000Z', 'Z') : '-';
};
const formatThroughDate = (value: number | null): string => {
  if (value === null) return '-';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  date.setUTCDate(date.getUTCDate() - 1);
  return date.toISOString().slice(0, 10);
};
const metricDisplayValue = (metric: SummaryMetric): string => {
  if (metric.value === null) return '-';
  if (typeof metric.value === 'boolean') return metric.value ? 'Yes' : 'No';
  if (typeof metric.value === 'string') return metric.value;
  if (metric.key.includes('percent')) return formatPercent(metric.value);
  if (PDF_MONEY_METRICS.has(metric.key)) return formatMoney(metric.value);
  return formatNumber(metric.value);
};
const terminalResultStatus = (status: BacktestExportResultRow['status']): "Complete" | "Failed" | "Not run" => {
  if (status === 'success') return 'Complete';
  if (status === 'error') return 'Failed';
  return 'Not run';
};
const truncate = (value: string, maximumLength = 480): string =>
  value.length <= maximumLength ? value : `${value.slice(0, maximumLength - 1)}…`;

const writeBacktestPdf = async (
  document: PDFKit.PDFDocument,
  run: BacktestRunResource,
  source: BacktestExportSource,
  signal: AbortSignal,
  generatedAt: Date,
): Promise<void> => {
  const margin = 36;
  const pageWidth = document.page.width;
  const pageHeight = document.page.height;
  const contentWidth = pageWidth - margin * 2;
  const pageBottom = pageHeight - 31;
  let pageNumber = 1;
  let y = 0;
  let resultTableStarted = false;

  const drawFooter = (): void => {
    document
      .strokeColor(PDF_COLORS.border)
      .lineWidth(0.4)
      .moveTo(margin, pageHeight - 23)
      .lineTo(pageWidth - margin, pageHeight - 23)
      .stroke();
    document
      .font('ReportRegular')
      .fontSize(6.5)
      .fillColor(PDF_COLORS.muted)
      .text(run.id, margin, pageHeight - 17, { lineBreak: false });
    document.text(`Page ${pageNumber}`, pageWidth - margin - 70, pageHeight - 17, {
      align: 'right',
      lineBreak: false,
      width: 70,
    });
  };

  const drawContinuationHeader = (): void => {
    document.fillColor(PDF_COLORS.accent).rect(0, 0, pageWidth, 5).fill();
    document
      .font('ReportBold')
      .fontSize(9)
      .fillColor(PDF_COLORS.ink)
      .text('ProCharting Backtest Report', margin, 18, { lineBreak: false });
    document
      .font('ReportRegular')
      .fontSize(6.5)
      .fillColor(PDF_COLORS.muted)
      .text(run.id, pageWidth - margin - 260, 20, {
        align: 'right',
        lineBreak: false,
        width: 260,
      });
    y = 40;
  };

  const addPage = (): void => {
    drawFooter();
    document.addPage();
    pageNumber += 1;
    drawContinuationHeader();
  };

  const ensureSpace = (height: number): void => {
    if (y + height <= pageBottom) return;
    addPage();
  };

  const drawSectionHeading = (label: string): void => {
    ensureSpace(24);
    document.font('ReportBold').fontSize(10).fillColor(PDF_COLORS.ink).text(label, margin, y);
    document
      .strokeColor(PDF_COLORS.accent)
      .lineWidth(1.2)
      .moveTo(margin, y + 15)
      .lineTo(margin + 32, y + 15)
      .stroke();
    y += 23;
  };

  document.fillColor(PDF_COLORS.accent).rect(0, 0, pageWidth, 7).fill();
  document
    .font('ReportBold')
    .fontSize(19)
    .fillColor(PDF_COLORS.ink)
    .text('ProCharting Backtest Report', margin, 26, { lineBreak: false });
  document
    .font('ReportRegular')
    .fontSize(7.2)
    .fillColor(PDF_COLORS.muted)
    .text(
      `Run ${run.id}  |  ${run.status.toUpperCase()}  |  Generated ${formatDate(generatedAt.toISOString())}`,
      margin,
      50,
      { lineBreak: false },
    );
  y = 70;

  const metadata = [
    ['Scope', run.scope],
    ['Language', run.strategyLanguage === 'python' ? 'Python (AST-only)' : 'ProScript'],
    ['Timeframe', run.timeframe],
    ['Bars cap', formatNumber(run.requestedBars, 0)],
    [
      'Processed',
      `${formatNumber(run.progress.completed, 0)} / ${formatNumber(run.progress.total, 0)}`,
    ],
    ['Successful', formatNumber(run.progress.succeeded, 0)],
    ['Failed', formatNumber(run.progress.failed, 0)],
    ['From (UTC)', run.startTime === null ? 'Latest data' : formatDate(run.startTime).slice(0, 10)],
    ['Through (UTC)', formatThroughDate(run.endTime)],
    ['As of (UTC)', formatDate(run.asOf)],
    ['Started (UTC)', formatDate(run.startedAt)],
    ['Finished (UTC)', formatDate(run.completedAt)],
    ['Universe', run.universeVersion || '-'],
    ['Engine', run.engineVersion],
    ['Created (UTC)', formatDate(run.createdAt)],
  ];
  const metadataCellWidth = contentWidth / 3;
  for (let index = 0; index < metadata.length; index += 3) {
    const row = metadata.slice(index, index + 3);
    const rowHeight = 31;
    for (let column = 0; column < 3; column += 1) {
      const [label = '', value = ''] = row[column] ?? [];
      const x = margin + column * metadataCellWidth;
      document
        .fillColor(PDF_COLORS.surface)
        .strokeColor(PDF_COLORS.border)
        .lineWidth(0.4)
        .rect(x, y, metadataCellWidth, rowHeight)
        .fillAndStroke();
      document
        .font('ReportBold')
        .fontSize(6.5)
        .fillColor(PDF_COLORS.muted)
        .text(label, x + 6, y + 5, { lineBreak: false, width: metadataCellWidth - 12 });
      document
        .font('ReportRegular')
        .fontSize(7.2)
        .fillColor(PDF_COLORS.ink)
        .text(value, x + 6, y + 16, { lineBreak: false, width: metadataCellWidth - 12 });
    }
    y += rowHeight;
  }
  document
    .fillColor(PDF_COLORS.surface)
    .strokeColor(PDF_COLORS.border)
    .lineWidth(0.4)
    .rect(margin, y, contentWidth, 25)
    .fillAndStroke();
  document
    .font('ReportBold')
    .fontSize(6.5)
    .fillColor(PDF_COLORS.muted)
    .text('STRATEGY HASH', margin + 6, y + 9, { lineBreak: false, width: 74 });
  document
    .font('ReportRegular')
    .fontSize(6.5)
    .fillColor(PDF_COLORS.ink)
    .text(run.strategyHash, margin + 82, y + 9, {
      lineBreak: false,
      width: contentWidth - 88,
    });
  y += 25;

  if (run.error) {
    const errorText = truncate(run.error, 700);
    const errorBodyWidth = contentWidth - 74;
    const errorBodyHeight = Math.min(
      84,
      document
        .font('ReportRegular')
        .fontSize(7)
        .heightOfString(errorText, { width: errorBodyWidth }),
    );
    const errorHeight = Math.max(30, errorBodyHeight + 12);
    ensureSpace(errorHeight + 7);
    document
      .fillColor(PDF_COLORS.surface)
      .strokeColor(PDF_COLORS.border)
      .rect(margin, y + 7, contentWidth, errorHeight)
      .fillAndStroke();
    document
      .font('ReportBold')
      .fontSize(6.5)
      .fillColor(PDF_COLORS.muted)
      .text('RUN ERROR', margin + 6, y + 13, { lineBreak: false, width: 62 });
    document
      .font('ReportRegular')
      .fontSize(7)
      .fillColor(PDF_COLORS.ink)
      .text(errorText, margin + 68, y + 13, {
        ellipsis: true,
        height: errorHeight - 12,
        width: errorBodyWidth,
      });
    y += errorHeight + 7;
  }

  y += 18;
  drawSectionHeading('Performance summary');
  const metrics = summaryMetrics(run.summary);
  if (metrics.length === 0) {
    document
      .font('ReportRegular')
      .fontSize(7.5)
      .fillColor(PDF_COLORS.muted)
      .text('Summary metrics were not finalized for this stopped report.', margin, y);
    y += 22;
  } else {
    const summaryPairWidth = contentWidth / 2;
    for (let index = 0; index < metrics.length; index += 2) {
      ensureSpace(21);
      for (let column = 0; column < 2; column += 1) {
        const metric = metrics[index + column];
        const x = margin + column * summaryPairWidth;
        document
          .fillColor(PDF_COLORS.paper)
          .strokeColor(PDF_COLORS.border)
          .lineWidth(0.35)
          .rect(x, y, summaryPairWidth, 21)
          .fillAndStroke();
        if (!metric) continue;
        document
          .font('ReportRegular')
          .fontSize(6.8)
          .fillColor(PDF_COLORS.muted)
          .text(metric.label, x + 6, y + 7, {
            lineBreak: false,
            width: summaryPairWidth - 80,
          });
        document
          .font('ReportRegular')
          .fontSize(6.8)
          .fillColor(PDF_COLORS.ink)
          .text(metricDisplayValue(metric), x + summaryPairWidth - 72, y + 7, {
            align: 'right',
            lineBreak: false,
            width: 66,
          });
      }
      y += 21;
    }
  }

  const storedTrades = await source.countStoredTrades(signal);
  const ledgerStatus = tradeLedgerStatus(run, storedTrades);
  ensureSpace(42);
  y += 18;
  drawSectionHeading('Trade ledger');
  const ledgerMessage =
    ledgerStatus === 'unavailable_legacy'
      ? `Detailed trade ledger unavailable for this legacy report. The aggregate summary reports ${formatNumber(
          run.summary?.totalTrades ?? 0,
          0,
        )} closed trades.`
      : ledgerStatus === 'count_mismatch'
        ? `Stored ledger contains ${formatNumber(storedTrades, 0)} rows while the summary reports ${formatNumber(
            run.summary?.totalTrades ?? 0,
            0,
          )}. The CSV records this mismatch explicitly.`
        : `${formatNumber(storedTrades, 0)} closed-trade rows are stored. Download CSV for the complete trade-level ledger.`;
  document
    .font('ReportRegular')
    .fontSize(7.5)
    .fillColor(PDF_COLORS.muted)
    .text(ledgerMessage, margin, y, { width: contentWidth });
  y += document.heightOfString(ledgerMessage, { width: contentWidth }) + 18;

  const resultColumns = [
    { label: 'Symbol', width: 86 },
    { label: 'Status', width: 49 },
    { label: 'Bars', width: 41, align: 'right' as const },
    { label: 'Net %', width: 48, align: 'right' as const },
    { label: 'B&H %', width: 48, align: 'right' as const },
    { label: 'Excess', width: 48, align: 'right' as const },
    { label: 'Max DD', width: 48, align: 'right' as const },
    { label: 'Trades', width: 41, align: 'right' as const },
    { label: 'Win %', width: 46, align: 'right' as const },
    { label: 'PF', width: 36, align: 'right' as const },
    { label: 'Detail', width: contentWidth - 491 },
  ];

  const drawResultTableHeader = (): void => {
    let x = margin;
    for (const column of resultColumns) {
      document.fillColor(PDF_COLORS.accent).rect(x, y, column.width, 20).fill();
      document
        .font('ReportBold')
        .fontSize(6.3)
        .fillColor(PDF_COLORS.paper)
        .text(column.label, x + 4, y + 7, {
          align: column.align ?? 'left',
          lineBreak: false,
          width: column.width - 8,
        });
      x += column.width;
    }
    y += 20;
    resultTableStarted = true;
  };

  const continueResultTable = (): void => {
    addPage();
    document
      .font('ReportBold')
      .fontSize(9)
      .fillColor(PDF_COLORS.ink)
      .text('Symbol results (continued)', margin, y);
    y += 16;
    drawResultTableHeader();
  };

  ensureSpace(48);
  drawSectionHeading(`Symbol results (${formatNumber(run.progress.total, 0)})`);
  drawResultTableHeader();
  let resultIndex = 0;
  for await (const result of source.results(signal)) {
    signal.throwIfAborted();
    const detail = truncate(result.error ?? '');
    document.font('ReportRegular').fontSize(6.1);
    const detailHeight = document.heightOfString(detail, {
      width: resultColumns.at(-1)!.width - 8,
    });
    const rowHeight = Math.max(19, Math.min(58, detailHeight + 8));
    if (y + rowHeight > pageBottom) continueResultTable();
    const values = [
      result.symbol,
      terminalResultStatus(result.status),
      result.bars === null ? '-' : formatNumber(result.bars, 0),
      formatPercent(result.netReturnPercent),
      formatPercent(result.buyHoldReturnPercent),
      formatPercent(result.excessReturnPercent),
      formatPercent(result.maxDrawdownPercent),
      result.totalTrades === null ? '-' : formatNumber(result.totalTrades, 0),
      formatPercent(result.winRatePercent),
      result.profitFactor === null ? '-' : formatNumber(result.profitFactor),
      detail,
    ];
    let x = margin;
    for (let columnIndex = 0; columnIndex < resultColumns.length; columnIndex += 1) {
      const column = resultColumns[columnIndex];
      document
        .fillColor(resultIndex % 2 === 0 ? PDF_COLORS.paper : PDF_COLORS.surface)
        .strokeColor(PDF_COLORS.border)
        .lineWidth(0.3)
        .rect(x, y, column.width, rowHeight)
        .fillAndStroke();
      document
        .font(columnIndex === 0 ? 'ReportBold' : 'ReportRegular')
        .fontSize(6.1)
        .fillColor(PDF_COLORS.ink)
        .text(values[columnIndex] ?? '', x + 4, y + 6, {
          align: column.align ?? 'left',
          height: rowHeight - 8,
          lineBreak: columnIndex === resultColumns.length - 1,
          width: column.width - 8,
        });
      x += column.width;
    }
    y += rowHeight;
    resultIndex += 1;
  }

  if (resultIndex !== run.progress.total) {
    throw new Error(
      `Backtest export expected ${run.progress.total} symbol rows but read ${resultIndex}.`,
    );
  }

  if (!resultTableStarted || resultIndex === 0) {
    document
      .font('ReportRegular')
      .fontSize(7.5)
      .fillColor(PDF_COLORS.muted)
      .text('No symbol result rows were stored.', margin, y + 8);
  }
  drawFooter();
};

export const createBacktestExportFromSource = (
  run: BacktestRunResource,
  format: BacktestExportFormat,
  source: BacktestExportSource,
  signal: AbortSignal,
  generatedAt = new Date(),
): BacktestExportResource => {
  const filename = generatedFilename(run, format, generatedAt);
  if (format === 'csv') {
    return {
      contentType: 'text/csv; charset=utf-8',
      filename,
      stream: Readable.from(streamBacktestCsv(run, source, signal, generatedAt)),
    };
  }

  const document = new PDFDocument({
    autoFirstPage: true,
    bufferPages: false,
    compress: true,
    info: {
      Author: 'ProCharting',
      Creator: 'ProCharting Backtester',
      Subject: `Backtest run ${run.id}`,
      Title: `ProCharting Backtest Report - ${run.id}`,
    },
    layout: 'landscape',
    margin: 0,
    size: 'A4',
  });
  document.registerFont('ReportRegular', regularFontPath);
  document.registerFont('ReportBold', boldFontPath);
  setImmediate(() => {
    void writeBacktestPdf(document, run, source, signal, generatedAt)
      .then(() => document.end())
      .catch((error: unknown) =>
        document.destroy(error instanceof Error ? error : new Error(String(error))),
      );
  });
  return {
    contentType: 'application/pdf',
    filename,
    stream: document,
  };
};
