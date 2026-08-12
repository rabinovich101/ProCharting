import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { test } from 'node:test';

import {
  createBacktestExportFromSource,
  type BacktestExportResultRow,
  type BacktestExportSource,
  type BacktestExportTradeRow,
} from '../src/backtest-export.ts';
import type { BacktestRunResource, BacktestSummary } from '../src/backtests.ts';

const generatedAt = new Date('2026-08-08T12:34:56.000Z');
const LEGACY_CSV_HEADERS = [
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
] as const;

const completeSummary = (): BacktestSummary => ({
  summarySchemaVersion: 2,
  tradeStatisticsComplete: true,
  requested: 2,
  succeeded: 1,
  failed: 1,
  profitable: 1,
  capitalWeightedReturnPercent: 12.5,
  medianReturnPercent: 4.25,
  worstDrawdownPercent: -8.75,
  netProfit: 125.5,
  totalTrades: 2,
  winningTrades: 1,
  losingTrades: 1,
  winRatePercent: 50,
  profitFactor: null,
  profitFactorState: 'infinite',
  averageWinner: { netProfit: 150, returnPercent: 5 },
  averageLoser: { netProfit: -24.5, returnPercent: -1.25 },
  largestWinner: { netProfit: 150, returnPercent: 5 },
  largestLoser: { netProfit: -24.5, returnPercent: -1.25 },
  averageTradeReturnPercent: 1.875,
  medianTradeReturnPercent: 1.875,
  medianTradeReturnEstimated: false,
  expectancy: 62.75,
  averageRMultiple: 1.4,
  rMultipleTrades: 2,
  maxConsecutiveWins: 1,
  maxConsecutiveLosses: 1,
  averageHoldingBars: 3.5,
  averageHoldingMilliseconds: 86_400_000,
  longPerformance: {
    netProfit: 150,
    totalTrades: 1,
    winningTrades: 1,
    losingTrades: 0,
    winRatePercent: 100,
    averageReturnPercent: 5,
    profitFactor: 99,
    profitFactorState: 'undefined',
  },
  shortPerformance: {
    netProfit: -24.5,
    totalTrades: 1,
    winningTrades: 0,
    losingTrades: 1,
    winRatePercent: 0,
    averageReturnPercent: -1.25,
    profitFactor: 0.75,
    profitFactorState: 'finite',
  },
});

const backtestRun = (overrides: Partial<BacktestRunResource> = {}): BacktestRunResource => ({
  id: '11111111-1111-4111-8111-111111111111',
  scope: 'selected',
  status: 'partial',
  strategyLanguage: 'proscript',
  strategyHash: 'a'.repeat(64),
  engineVersion: 'proscript-v1',
  timeframe: '1d',
  requestedBars: 500,
  startTime: 1_704_067_200_000,
  endTime: 1_735_689_600_000,
  asOf: 1_735_689_600_000,
  universeVersion: ' \r  @IMPORTDATA("https://bad.example") Résumé Ω',
  progress: { total: 2, completed: 2, succeeded: 1, failed: 1 },
  summary: completeSummary(),
  cancellationRequested: false,
  error: '\t=WEBSERVICE("https://bad.example")\nОшибка résumé',
  createdAt: '2026-01-01T00:00:00.000Z',
  startedAt: '2026-01-01T00:01:00.000Z',
  completedAt: '2026-01-01T00:02:00.000Z',
  ...overrides,
});

const asyncRows = async function* <Row>(rows: readonly Row[]): AsyncGenerator<Row> {
  for (const row of rows) yield row;
};

const exportSource = (
  results: readonly BacktestExportResultRow[],
  trades: readonly BacktestExportTradeRow[],
  storedTradeCount = trades.length,
): BacktestExportSource => ({
  countStoredTrades: async (signal) => {
    signal.throwIfAborted();
    return storedTradeCount;
  },
  results: (signal) => {
    signal.throwIfAborted();
    return asyncRows(results);
  },
  trades: (signal) => {
    signal.throwIfAborted();
    return asyncRows(trades);
  },
});

const collectStream = async (stream: NodeJS.ReadableStream): Promise<Buffer> => {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as string | Uint8Array));
  }
  return Buffer.concat(chunks);
};

const parseCsv = (value: string): Array<Record<string, string>> => {
  const input = value.replace(/^\uFEFF/u, '');
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;

  for (let index = 0; index < input.length; index += 1) {
    const character = input[index]!;
    if (quoted) {
      if (character === '"' && input[index + 1] === '"') {
        cell += '"';
        index += 1;
      } else if (character === '"') {
        quoted = false;
      } else {
        cell += character;
      }
      continue;
    }

    if (character === '"') {
      quoted = true;
    } else if (character === ',') {
      row.push(cell);
      cell = '';
    } else if (character === '\r' && input[index + 1] === '\n') {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
      index += 1;
    } else if (character === '\n') {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else {
      cell += character;
    }
  }

  assert.equal(quoted, false, 'CSV must not end inside a quoted field');
  if (cell || row.length > 0) {
    row.push(cell);
    rows.push(row);
  }
  const headers = rows.shift();
  assert.ok(headers, 'CSV must include a header row');
  return rows.map((columns) =>
    Object.fromEntries(headers.map((header, index) => [header, columns[index] ?? ''])),
  );
};

const csvHeaders = (value: string): string[] => {
  const headerEnd = value.indexOf('\r\n');
  assert.notEqual(headerEnd, -1, 'CSV must terminate its header row');
  return value
    .slice(0, headerEnd)
    .replace(/^\uFEFF/u, '')
    .split(',');
};

const csvFixture = () => {
  const results: BacktestExportResultRow[] = [
    {
      bars: 250,
      buyHoldReturnPercent: 8.5,
      error: null,
      excessReturnPercent: 4,
      historyEnd: 1_735_603_200_000,
      historyStart: 1_704_067_200_000,
      maxDrawdownPercent: -8.75,
      netReturnPercent: 12.5,
      ordinal: 0,
      profitFactor: Number.POSITIVE_INFINITY,
      status: 'success',
      symbol: 'AAPL',
      totalTrades: 2,
      winRatePercent: 50,
    },
    {
      bars: null,
      buyHoldReturnPercent: null,
      error: '@retry,"quoted"\nОшибка résumé',
      excessReturnPercent: null,
      historyEnd: null,
      historyStart: null,
      maxDrawdownPercent: null,
      netReturnPercent: null,
      ordinal: 1,
      profitFactor: null,
      status: 'queued',
      symbol: '+SUM(1,1)',
      totalTrades: null,
      winRatePercent: null,
    },
  ];
  const trades: BacktestExportTradeRow[] = [
    {
      entryPrice: 100.25,
      entryTime: 1_704_067_200_000,
      exitPrice: 105.5,
      exitReason: '-1+1, "manual"\nПривет',
      exitTime: 1_704_153_600_000,
      netPnl: 50.25,
      quantity: 10,
      side: 'long',
      symbol: 'AAPL',
      totalCommission: 2.25,
      tradeOrdinal: 0,
    },
    {
      entryPrice: 205,
      entryTime: 1_704_240_000_000,
      exitPrice: 206.5,
      exitReason: 'Target, filled',
      exitTime: 1_704_326_400_000,
      netPnl: -1.5,
      quantity: 1,
      side: 'short',
      symbol: 'AAPL',
      totalCommission: 0.5,
      tradeOrdinal: 1,
    },
  ];
  return { results, trades };
};

test('CSV export includes complete metadata, summary, symbol results, and trade rows safely', async () => {
  const run = backtestRun();
  const { results, trades } = csvFixture();
  const controller = new AbortController();
  const resource = createBacktestExportFromSource(
    run,
    'csv',
    exportSource(results, trades),
    controller.signal,
    generatedAt,
  );

  assert.equal(resource.contentType, 'text/csv; charset=utf-8');
  assert.equal(
    resource.filename,
    'procharting-backtest-11111111-1111-4111-8111-111111111111-2026-08-08.csv',
  );
  const buffer = await collectStream(resource.stream);
  const csv = buffer.toString('utf8');
  assert.ok(
    csv.startsWith('\uFEFFrecord_type,run_id,'),
    'CSV should include an Excel-friendly BOM',
  );
  const headers = csvHeaders(csv);
  assert.deepEqual(
    headers.slice(0, -1),
    LEGACY_CSV_HEADERS,
    'adding strategy language must not move any existing positional CSV column',
  );
  assert.equal(headers.at(-1), 'strategy_language');

  const rows = parseCsv(csv);
  const report = rows.find((row) => row.record_type === 'report');
  assert.ok(report);
  assert.equal(report.run_id, run.id);
  assert.equal(report.run_state, 'partial');
  assert.equal(report.generated_at_utc, generatedAt.toISOString());
  assert.equal(report.created_at_utc, run.createdAt);
  assert.equal(report.strategy_language, 'proscript');
  assert.equal(report.engine_version, run.engineVersion);
  assert.equal(report.strategy_hash, run.strategyHash);
  assert.equal(report.start_time_utc, '2024-01-01T00:00:00.000Z');
  assert.equal(report.end_before_utc, '2025-01-01T00:00:00.000Z');
  assert.equal(report.universe_version, '\' \r  @IMPORTDATA("https://bad.example") Résumé Ω');
  assert.equal(report.run_error, '\'\t=WEBSERVICE("https://bad.example")\nОшибка résumé');
  assert.equal(report.processed_symbols, '2');

  const metrics = new Map(
    rows
      .filter((row) => row.record_type === 'summary_metric')
      .map((row) => [row.metric, row.metric_value]),
  );
  assert.equal(metrics.get('summary_schema_version'), '2');
  assert.equal(metrics.get('trade_statistics_complete'), 'true');
  assert.equal(metrics.get('profit_factor'), 'Infinity');
  assert.equal(metrics.get('long_profit_factor'), '');
  assert.equal(metrics.get('short_profit_factor'), '0.75');
  assert.equal(metrics.get('total_trades'), '2');
  assert.equal(metrics.get('stored_trade_rows'), '2');
  assert.equal(metrics.get('trade_ledger_status'), 'complete');

  const resultRows = rows.filter((row) => row.record_type === 'symbol_result');
  assert.equal(resultRows.length, results.length);
  assert.equal(resultRows[0]!.symbol, 'AAPL');
  assert.equal(resultRows[0]!.profit_factor, 'Infinity');
  assert.equal(resultRows[1]!.status, 'queued', 'CSV should preserve the raw queued status');
  assert.equal(resultRows[1]!.symbol, "'+SUM(1,1)");
  assert.equal(resultRows[1]!.error, '\'@retry,"quoted"\nОшибка résumé');

  const tradeRows = rows.filter((row) => row.record_type === 'trade');
  assert.equal(tradeRows.length, trades.length);
  assert.equal(tradeRows[0]!.exit_reason, '\'-1+1, "manual"\nПривет');
  assert.equal(tradeRows[1]!.exit_reason, 'Target, filled');
  assert.equal(tradeRows[1]!.net_pnl, '-1.5', 'negative numeric values must remain numeric');
});

test('CSV export appends Python language metadata without changing prior columns', async () => {
  const { results, trades } = csvFixture();
  const controller = new AbortController();
  const resource = createBacktestExportFromSource(
    backtestRun({
      strategyLanguage: 'python',
      engineVersion: 'python-ast-v1+proscript-v2',
    }),
    'csv',
    exportSource(results, trades),
    controller.signal,
    generatedAt,
  );
  const csv = (await collectStream(resource.stream)).toString('utf8');

  assert.deepEqual(csvHeaders(csv).slice(0, -1), LEGACY_CSV_HEADERS);
  assert.equal(csvHeaders(csv).at(-1), 'strategy_language');
  const report = parseCsv(csv).find((row) => row.record_type === 'report');
  assert.ok(report);
  assert.equal(report.strategy_language, 'python');
  assert.equal(report.engine_version, 'python-ast-v1+proscript-v2');
});

test('CSV export explicitly identifies a legacy report whose detailed trade ledger is unavailable', async () => {
  const summary = completeSummary();
  summary.tradeStatisticsComplete = false;
  summary.totalTrades = 9;
  const [result] = csvFixture().results;
  assert.ok(result);
  const run = backtestRun({
    progress: { total: 1, completed: 1, succeeded: 1, failed: 0 },
    summary,
  });
  const controller = new AbortController();
  const resource = createBacktestExportFromSource(
    run,
    'csv',
    exportSource([result], [], 0),
    controller.signal,
    generatedAt,
  );
  const rows = parseCsv((await collectStream(resource.stream)).toString('utf8'));
  const metrics = new Map(
    rows
      .filter((row) => row.record_type === 'summary_metric')
      .map((row) => [row.metric, row.metric_value]),
  );

  assert.equal(metrics.get('total_trades'), '9');
  assert.equal(metrics.get('stored_trade_rows'), '0');
  assert.equal(metrics.get('trade_ledger_status'), 'unavailable_legacy');
});

test('CSV export fails when the stored trade count exceeds the rows yielded by its source', async () => {
  const run = backtestRun();
  const { results, trades } = csvFixture();
  const controller = new AbortController();
  const resource = createBacktestExportFromSource(
    run,
    'csv',
    exportSource(results, trades.slice(0, 1), 3),
    controller.signal,
    generatedAt,
  );

  await assert.rejects(
    collectStream(resource.stream),
    /Backtest export expected 3 stored trade rows but read 1\./u,
  );
});

const pdfFixture = async () => {
  const summary = completeSummary();
  summary.totalTrades = 9;
  const results = Array.from(
    { length: 96 },
    (_, index): BacktestExportResultRow => ({
      bars: index === 0 ? null : 250,
      buyHoldReturnPercent: index === 0 ? null : 8.5,
      error: index === 0 ? 'Ошибка résumé Ωmega' : null,
      excessReturnPercent: index === 0 ? null : 4,
      historyEnd: index === 0 ? null : 1_735_603_200_000,
      historyStart: index === 0 ? null : 1_704_067_200_000,
      maxDrawdownPercent: index === 0 ? null : -8.75,
      netReturnPercent: index === 0 ? null : 12.5,
      ordinal: index,
      profitFactor: index === 0 ? null : 1.75,
      status: index === 0 ? 'queued' : 'success',
      symbol: index === 0 ? 'ČEZ.PR' : `TEST${String(index).padStart(3, '0')}`,
      totalTrades: index === 0 ? null : 2,
      winRatePercent: index === 0 ? null : 50,
    }),
  );
  const run = backtestRun({
    status: 'cancelled',
    progress: { total: results.length, completed: 1, succeeded: 1, failed: 0 },
    summary,
  });
  let tradesRequested = false;
  const source: BacktestExportSource = {
    ...exportSource(results, [], 9),
    trades: (signal) => {
      signal.throwIfAborted();
      tradesRequested = true;
      return asyncRows([]);
    },
  };
  const controller = new AbortController();
  const resource = createBacktestExportFromSource(
    run,
    'pdf',
    source,
    controller.signal,
    generatedAt,
  );
  const buffer = await collectStream(resource.stream);
  return { resource, buffer, tradesRequested };
};

test('PDF export produces a valid multi-page document', async () => {
  const { resource, buffer, tradesRequested } = await pdfFixture();

  assert.equal(resource.contentType, 'application/pdf');
  assert.equal(
    resource.filename,
    'procharting-backtest-11111111-1111-4111-8111-111111111111-2026-08-08.pdf',
  );
  assert.ok(buffer.length > 20_000, 'embedded Unicode fonts should produce a substantial PDF');
  const binary = buffer.toString('latin1');
  assert.match(binary, /^%PDF-1\.[0-9]/u);
  assert.match(binary, /%%EOF\s*$/u);
  assert.ok(
    (binary.match(/\/Type \/Page\b/gu) ?? []).length > 1,
    'the complete symbol table should flow onto multiple PDF pages',
  );
  assert.equal(tradesRequested, false, 'PDF should never iterate the trade ledger rows');
});

const pdftotextAvailable = spawnSync('pdftotext', ['-v'], { encoding: 'utf8' }).status === 0;

test(
  'PDF bounds newline-heavy run errors without bypassing report page numbering',
  { skip: pdftotextAvailable ? false : 'pdftotext is not installed' },
  async () => {
    const { results } = csvFixture();
    const controller = new AbortController();
    const resource = createBacktestExportFromSource(
      backtestRun({ error: Array.from({ length: 350 }, () => 'stored failure').join('\n') }),
      'pdf',
      exportSource(results, []),
      controller.signal,
      generatedAt,
    );
    const buffer = await collectStream(resource.stream);
    const pages = execFileSync('pdftotext', ['-', '-'], {
      encoding: 'utf8',
      input: buffer,
      maxBuffer: 4 * 1024 * 1024,
    })
      .split('\f')
      .filter((page) => page.trim());

    assert.ok(pages.length > 1, 'the summary and result table should remain multi-page');
    pages.forEach((page, index) => {
      assert.match(page, /ProCharting Backtest Report/u);
      assert.match(page, new RegExp(`Page ${index + 1}(?:\\D|$)`, 'u'));
    });
  },
);

test(
  'PDF text preserves metadata, profit-factor states, Unicode, and the CSV ledger disclosure',
  { skip: pdftotextAvailable ? false : 'pdftotext is not installed' },
  async () => {
    const { buffer, tradesRequested } = await pdfFixture();
    const text = execFileSync('pdftotext', ['-', '-'], {
      encoding: 'utf8',
      input: buffer,
      maxBuffer: 4 * 1024 * 1024,
    });
    const normalized = text.replace(/\s+/gu, ' ');

    assert.match(normalized, /ProCharting Backtest Report/u);
    assert.match(normalized, /Engine Created \(UTC\) proscript-v1 2026-01-01 00:00:00Z/u);
    assert.match(normalized, /STRATEGY HASH/u);
    assert.match(normalized, new RegExp('a'.repeat(64), 'u'));
    assert.match(normalized, /Profit factor Infinity/u);
    assert.match(normalized, /Long profit factor -/u);
    assert.match(normalized, /Short profit factor 0\.75/u);
    assert.match(
      normalized,
      /9 closed-trade rows are stored\. Download CSV for the complete trade-level ledger\./u,
    );
    assert.match(normalized, /Not run/u);
    assert.match(normalized, /ČEZ\.PR/u);
    assert.match(normalized, /Ошибка résumé Ωmega/u);
    assert.equal(tradesRequested, false, 'PDF disclosure must not require loading trade rows');
    assert.ok(
      text.split('\f').filter((page) => page.trim()).length > 1,
      'extracted text should include multiple nonempty pages',
    );
  },
);

test(
  'PDF text explicitly identifies an unavailable legacy trade ledger',
  { skip: pdftotextAvailable ? false : 'pdftotext is not installed' },
  async () => {
    const summary = completeSummary();
    summary.tradeStatisticsComplete = false;
    summary.totalTrades = 9;
    const results = csvFixture().results;
    let tradesRequested = false;
    const source: BacktestExportSource = {
      ...exportSource(results, [], 0),
      trades: (signal) => {
        signal.throwIfAborted();
        tradesRequested = true;
        return asyncRows([]);
      },
    };
    const controller = new AbortController();
    const resource = createBacktestExportFromSource(
      backtestRun({ status: 'cancelled', summary }),
      'pdf',
      source,
      controller.signal,
      generatedAt,
    );
    const buffer = await collectStream(resource.stream);
    const text = execFileSync('pdftotext', ['-', '-'], {
      encoding: 'utf8',
      input: buffer,
      maxBuffer: 4 * 1024 * 1024,
    }).replace(/\s+/gu, ' ');

    assert.match(text, /Detailed trade ledger unavailable for this legacy report\./u);
    assert.equal(tradesRequested, false);
  },
);
