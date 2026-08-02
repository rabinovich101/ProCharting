#!/usr/bin/env node
/**
 * Drives the ProCharting MCP server over stdio to backtest one long and one
 * short ProScript strategy across a scanner-defined universe, then writes the
 * per-symbol metrics and the full trade ledger as CSV.
 *
 * The server is the same `packages/mcp/dist/index.js` binary an LLM client
 * talks to; this script only replaces the transcript with a loop so that 700
 * calls do not have to round-trip through a conversation.
 *
 * Usage: node scripts/mcp-backtest-sweep.mjs [--limit N] [--concurrency N]
 */

import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SERVER_ENTRY = resolve(REPO_ROOT, 'packages/mcp/dist/index.js');
const OUTPUT_DIR = resolve(REPO_ROOT, 'TEST/mcp-backtest-2026-07');

// Data starts before the evaluation window so ema(8)/rsi(5) are already warm on
// the first evaluated bar. Warm-up inside the window would blind the strategies
// for the first 8 of 22 July sessions and hide real early-month signals.
const DATA_START_DATE = '2026-05-01';
const EVAL_START_DATE = '2026-07-01';
const END_DATE = '2026-08-02';
const EVAL_START_MS = Date.parse(`${EVAL_START_DATE}T00:00:00Z`);
const TIMEFRAME = '1d';
const MARKET = 'yahoo';
const BARS = 200; // ceiling; the date window is the real constraint

const args = process.argv.slice(2);
const readFlag = (name, fallback) => {
  const index = args.indexOf(`--${name}`);
  return index === -1 ? fallback : Number(args[index + 1]);
};
const SYMBOL_LIMIT = readFlag('limit', Infinity);
const CONCURRENCY = readFlag('concurrency', 6);

const STRATEGIES = [
  {
    key: 'BUY_LONG',
    label: 'Momentum Breakout Long',
    direction: 'long',
    source: `# ProScript v1 — Momentum Breakout Long
strategy "Momentum Breakout Long"
initial_capital = 10000
commission = 0.10%
slippage = 0.05%
position_size = 100%

fast = ema(close, 3)
slow = ema(close, 8)
momentum = rsi(close, 5)

enter long when crossover(fast, slow) and momentum > 50
exit long when crossunder(fast, slow) or momentum < 40
`,
  },
  {
    key: 'SELL_SHORT',
    label: 'Momentum Breakdown Short',
    direction: 'short',
    source: `# ProScript v1 — Momentum Breakdown Short
strategy "Momentum Breakdown Short"
initial_capital = 10000
commission = 0.10%
slippage = 0.05%
position_size = 100%

fast = ema(close, 3)
slow = ema(close, 8)
momentum = rsi(close, 5)

enter short when crossunder(fast, slow) and momentum < 50
exit short when crossover(fast, slow) or momentum > 60
`,
  },
];

/* ------------------------------------------------------------------ *
 * Minimal MCP stdio client (JSON-RPC 2.0 over newline-delimited JSON) *
 * ------------------------------------------------------------------ */

class McpStdioClient {
  constructor(entry) {
    this.child = spawn(process.execPath, [entry], {
      stdio: ['pipe', 'pipe', 'pipe'],
      env: process.env,
    });
    this.nextId = 1;
    this.pending = new Map();
    this.buffer = '';

    this.child.stdout.setEncoding('utf8');
    this.child.stdout.on('data', (chunk) => this.#consume(chunk));
    this.child.stderr.setEncoding('utf8');
    this.child.stderr.on('data', (chunk) => {
      const text = chunk.trim();
      if (text) process.stderr.write(`[server] ${text}\n`);
    });
    this.child.on('exit', (code) => {
      for (const { reject } of this.pending.values()) {
        reject(new Error(`MCP server exited with code ${code}`));
      }
      this.pending.clear();
    });
  }

  #consume(chunk) {
    this.buffer += chunk;
    let newline = this.buffer.indexOf('\n');
    while (newline !== -1) {
      const line = this.buffer.slice(0, newline).trim();
      this.buffer = this.buffer.slice(newline + 1);
      if (line) this.#dispatch(line);
      newline = this.buffer.indexOf('\n');
    }
  }

  #dispatch(line) {
    let message;
    try {
      message = JSON.parse(line);
    } catch {
      return; // not a JSON-RPC frame; ignore stray output
    }
    const entry = this.pending.get(message.id);
    if (!entry) return;
    this.pending.delete(message.id);
    if (message.error) entry.reject(new Error(message.error.message ?? 'MCP error'));
    else entry.resolve(message.result);
  }

  request(method, params) {
    const id = this.nextId++;
    const payload = JSON.stringify({ jsonrpc: '2.0', id, method, params });
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.child.stdin.write(`${payload}\n`);
    });
  }

  notify(method, params) {
    this.child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method, params })}\n`);
  }

  async initialize() {
    const result = await this.request('initialize', {
      protocolVersion: '2024-11-05',
      capabilities: {},
      clientInfo: { name: 'procharting-backtest-sweep', version: '1.0.0' },
    });
    this.notify('notifications/initialized', {});
    return result;
  }

  /** Calls a tool and parses the JSON text payload the tools return. */
  async callTool(name, toolArgs) {
    const result = await this.request('tools/call', { name, arguments: toolArgs });
    const text = (result?.content ?? [])
      .filter((part) => part.type === 'text')
      .map((part) => part.text)
      .join('');
    if (result?.isError) throw new Error(text || `Tool ${name} reported an error`);
    try {
      return JSON.parse(text);
    } catch {
      throw new Error(`Tool ${name} returned non-JSON payload: ${text.slice(0, 200)}`);
    }
  }

  close() {
    this.child.stdin.end();
    this.child.kill();
  }
}

/* ---------------- *
 * Helpers          *
 * ---------------- */

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Retries transient upstream (Yahoo) failures with exponential backoff. */
async function withRetry(fn, { attempts = 4, baseDelay = 700, label = '' } = {}) {
  let lastError;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      return await fn();
    } catch (error) {
      lastError = error;
      if (attempt === attempts) break;
      await sleep(baseDelay * 2 ** (attempt - 1));
    }
  }
  throw new Error(`${label}: ${lastError?.message ?? 'unknown failure'}`);
}

/** Runs tasks with a fixed worker pool, preserving input order in results. */
async function mapPool(items, limit, worker) {
  const results = new Array(items.length);
  let cursor = 0;
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (cursor < items.length) {
      const index = cursor++;
      results[index] = await worker(items[index], index);
    }
  });
  await Promise.all(runners);
  return results;
}

const csvCell = (value) => {
  if (value === null || value === undefined) return '';
  const text = String(value);
  return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
};
const toCsv = (headers, rows) =>
  [headers.join(','), ...rows.map((row) => headers.map((h) => csvCell(row[h])).join(','))].join('\n') + '\n';

const round = (value, digits = 4) =>
  typeof value === 'number' && Number.isFinite(value)
    ? Number(value.toFixed(digits))
    : value === null || value === undefined
      ? ''
      : '';
const isoDay = (ms) => (Number.isFinite(ms) ? new Date(ms).toISOString().slice(0, 10) : '');

/**
 * Scopes a completed run to the evaluation window using the engine's own
 * equity curve, so a position opened during warm-up and still held on the
 * first evaluated bar contributes its in-window P&L correctly.
 */
function scopeToEvalWindow(result) {
  const curve = result.equityCurve ?? [];
  const initialCapital = result.metrics?.initialCapital ?? 0;
  const firstEvalIndex = curve.findIndex((point) => point.time >= EVAL_START_MS);

  if (firstEvalIndex === -1) {
    return { bars: 0, baseEquity: initialCapital, finalEquity: initialCapital, netProfit: 0, netProfitPercent: 0, maxDrawdownPercent: 0, exposurePercent: 0, carriedIn: false };
  }

  // Baseline is the close before the window opens; falling back to initial
  // capital when the window starts at the very first bar.
  const baseEquity = firstEvalIndex > 0 ? curve[firstEvalIndex - 1].equity : initialCapital;
  const slice = curve.slice(firstEvalIndex);
  const finalEquity = slice[slice.length - 1].equity;

  let peak = baseEquity;
  let maxDrawdownPercent = 0;
  for (const point of slice) {
    if (point.equity > peak) peak = point.equity;
    const drawdown = peak > 0 ? ((peak - point.equity) / peak) * 100 : 0;
    if (drawdown > maxDrawdownPercent) maxDrawdownPercent = drawdown;
  }

  return {
    bars: slice.length,
    baseEquity,
    finalEquity,
    netProfit: finalEquity - baseEquity,
    netProfitPercent: baseEquity > 0 ? ((finalEquity - baseEquity) / baseEquity) * 100 : 0,
    maxDrawdownPercent,
    exposurePercent: (slice.filter((point) => point.inMarket).length / slice.length) * 100,
    // Open on the last bar *before* the window — a position opened on the
    // first evaluated bar is not carried in.
    carriedIn: firstEvalIndex > 0 && Boolean(curve[firstEvalIndex - 1].inMarket),
  };
}

/** Trades whose exit lands inside the evaluation window (realised in-window). */
function scopeTrades(result) {
  const trades = (result.trades ?? []).filter((trade) => trade.exitTime >= EVAL_START_MS);
  const wins = trades.filter((trade) => trade.netPnl > 0);
  return {
    trades,
    entered: trades.filter((trade) => trade.entryTime >= EVAL_START_MS).length,
    wins: wins.length,
    losses: trades.length - wins.length,
    winRatePercent: trades.length ? (wins.length / trades.length) * 100 : 0,
    commission: trades.reduce((sum, trade) => sum + (trade.totalCommission ?? 0), 0),
    grossProfit: wins.reduce((sum, trade) => sum + trade.netPnl, 0),
    grossLoss: trades.filter((t) => t.netPnl <= 0).reduce((sum, trade) => sum + Math.abs(trade.netPnl), 0),
  };
}

/* ---------------- *
 * Universe         *
 * ---------------- */

async function fetchUniverse(client) {
  const rows = [];
  const pageSize = 100;
  for (let offset = 0; offset < 2000; offset += pageSize) {
    const page = await withRetry(
      () =>
        client.callTool('scan_market', {
          assetGroups: ['stocks'],
          filters: [
            { field: 'marketCap', operator: 'gte', value: '30B' },
            { field: 'country', operator: 'is', value: 'United States' },
          ],
          sort: 'quoteVolume',
          direction: 'desc',
          limit: pageSize,
          offset,
        }),
      { label: `scan_market offset=${offset}` },
    );
    rows.push(...(page.rows ?? []));
    if (rows.length >= (page.total ?? 0) || (page.rows ?? []).length < pageSize) break;
  }
  // Yahoo uses '-' where the scanner reports '.' for class shares (BRK.B).
  return rows.map((row) => ({ ...row, yahooSymbol: row.symbol.replace(/\./g, '-') }));
}

/* ---------------- *
 * Main             *
 * ---------------- */

async function main() {
  mkdirSync(OUTPUT_DIR, { recursive: true });
  const client = new McpStdioClient(SERVER_ENTRY);
  const started = Date.now();

  try {
    const init = await client.initialize();
    console.log(`Connected to ${init.serverInfo?.name} v${init.serverInfo?.version}`);

    const universe = (await fetchUniverse(client)).slice(0, SYMBOL_LIMIT);
    console.log(`Universe: ${universe.length} US stocks with marketCap >= $30B`);

    const jobs = [];
    for (const stock of universe) {
      for (const strategy of STRATEGIES) jobs.push({ stock, strategy });
    }
    console.log(`Running ${jobs.length} backtests (concurrency ${CONCURRENCY})...`);

    let done = 0;
    const outcomes = await mapPool(jobs, CONCURRENCY, async ({ stock, strategy }) => {
      try {
        const result = await withRetry(
          () =>
            client.callTool('backtest_proscript', {
              market: MARKET,
              symbol: stock.yahooSymbol,
              timeframe: TIMEFRAME,
              bars: BARS,
              startDate: DATA_START_DATE,
              endDate: END_DATE,
              source: strategy.source,
            }),
          { label: `${stock.symbol}/${strategy.key}` },
        );
        return { stock, strategy, result };
      } catch (error) {
        return { stock, strategy, error: error.message };
      } finally {
        done += 1;
        if (done % 50 === 0 || done === jobs.length) {
          console.log(`  ${done}/${jobs.length} complete`);
        }
      }
    });

    /* ---- rows ---- */
    const resultRows = [];
    const tradeRows = [];
    const failures = [];

    for (const outcome of outcomes) {
      const { stock, strategy } = outcome;
      if (outcome.error) {
        failures.push({ symbol: stock.symbol, strategy: strategy.key, error: outcome.error });
        continue;
      }
      const { result } = outcome;
      const m = result.metrics ?? {};
      const scoped = scopeToEvalWindow(result);
      const scopedTrades = scopeTrades(result);

      resultRows.push({
        symbol: stock.symbol,
        name: stock.name,
        exchange: stock.market,
        sector: stock.sector ?? '',
        market_cap_usd: Math.round(stock.marketCap ?? 0),
        strategy: strategy.key,
        strategy_name: strategy.label,
        direction: strategy.direction,
        timeframe: TIMEFRAME,
        // Evaluation window — 2026-07-01 through the last completed session.
        eval_start: EVAL_START_DATE,
        eval_end: isoDay(Date.parse(result.range?.end)),
        eval_bars: scoped.bars,
        trades_closed: scopedTrades.trades.length,
        trades_opened: scopedTrades.entered,
        position_carried_in: scoped.carriedIn ? 'yes' : 'no',
        winning_trades: scopedTrades.wins,
        losing_trades: scopedTrades.losses,
        win_rate_pct: round(scopedTrades.winRatePercent, 2),
        net_profit_pct: round(scoped.netProfitPercent, 4),
        net_profit_usd: round(scoped.netProfit, 2),
        max_drawdown_pct: round(scoped.maxDrawdownPercent, 4),
        exposure_pct: round(scoped.exposurePercent, 2),
        gross_profit_usd: round(scopedTrades.grossProfit, 2),
        gross_loss_usd: round(scopedTrades.grossLoss, 2),
        profit_factor: scopedTrades.grossLoss > 0 ? round(scopedTrades.grossProfit / scopedTrades.grossLoss, 4) : '',
        commission_usd: round(scopedTrades.commission, 2),
        equity_start_usd: round(scoped.baseEquity, 2),
        equity_end_usd: round(scoped.finalEquity, 2),
        // Context: the full loaded run, warm-up included.
        data_start: isoDay(Date.parse(result.range?.start)),
        data_bars: result.testedBars ?? '',
        run_trades: m.totalTrades ?? 0,
        run_net_profit_pct: round(m.netProfitPercent, 4),
        run_buy_hold_pct: round(m.buyAndHoldReturnPercent, 4),
      });

      for (const [index, trade] of scopedTrades.trades.entries()) {
        tradeRows.push({
          symbol: stock.symbol,
          strategy: strategy.key,
          trade_no: index + 1,
          side: trade.side,
          entry_date: isoDay(trade.entryTime),
          exit_date: isoDay(trade.exitTime),
          opened_before_window: trade.entryTime < EVAL_START_MS ? 'yes' : 'no',
          entry_price: round(trade.entryPrice, 4),
          exit_price: round(trade.exitPrice, 4),
          quantity: round(trade.quantity, 6),
          gross_pnl_usd: round(trade.grossPnl, 2),
          net_pnl_usd: round(trade.netPnl, 2),
          return_pct: round(trade.returnPercent, 4),
          commission_usd: round(trade.totalCommission, 2),
          exit_reason: trade.exitReason ?? '',
        });
      }
    }

    resultRows.sort(
      (a, b) => a.strategy.localeCompare(b.strategy) || (b.net_profit_pct || 0) - (a.net_profit_pct || 0),
    );

    /* ---- files ---- */
    const resultHeaders = Object.keys(resultRows[0] ?? {});
    const tradeHeaders = Object.keys(tradeRows[0] ?? {});
    const resultsPath = resolve(OUTPUT_DIR, 'backtest-results.csv');
    const tradesPath = resolve(OUTPUT_DIR, 'trades.csv');
    const summaryPath = resolve(OUTPUT_DIR, 'summary.json');

    writeFileSync(resultsPath, toCsv(resultHeaders, resultRows));
    writeFileSync(tradeHeaders.length ? tradesPath : tradesPath, toCsv(tradeHeaders, tradeRows));

    const summarise = (key) => {
      const rows = resultRows.filter((row) => row.strategy === key);
      const returns = rows.map((row) => row.net_profit_pct || 0).sort((a, b) => a - b);
      const traded = rows.filter((row) => row.trades_closed > 0);
      const mid = Math.floor(returns.length / 2);
      return {
        strategy: key,
        symbols: rows.length,
        symbols_with_trades: traded.length,
        total_trades: rows.reduce((sum, row) => sum + row.trades_closed, 0),
        profitable_symbols: rows.filter((row) => (row.net_profit_pct || 0) > 0).length,
        mean_net_profit_pct: Number(
          (returns.reduce((sum, value) => sum + value, 0) / (returns.length || 1)).toFixed(4),
        ),
        median_net_profit_pct: Number(
          (returns.length % 2 ? returns[mid] : ((returns[mid - 1] + returns[mid]) / 2) || 0).toFixed(4),
        ),
        best: rows[0] ? { symbol: rows[0].symbol, net_profit_pct: rows[0].net_profit_pct } : null,
        worst: rows.length ? { symbol: rows[rows.length - 1].symbol, net_profit_pct: rows[rows.length - 1].net_profit_pct } : null,
        aggregate_net_profit_usd: Number(
          rows.reduce((sum, row) => sum + (row.net_profit_usd || 0), 0).toFixed(2),
        ),
      };
    };

    const summary = {
      generatedAt: new Date().toISOString(),
      window: {
        evaluationStart: EVAL_START_DATE,
        endDate: END_DATE,
        dataStart: DATA_START_DATE,
        dataStartNote: 'Loaded before the evaluation window so ema(8)/rsi(5) are warm on the first evaluated bar.',
        timeframe: TIMEFRAME,
        market: MARKET,
      },
      universe: { filter: 'US stocks, marketCap >= $30B', symbols: universe.length },
      strategies: STRATEGIES.map(({ key, label, direction, source }) => ({ key, label, direction, source })),
      results: STRATEGIES.map((strategy) => summarise(strategy.key)),
      failures,
      elapsedSeconds: Number(((Date.now() - started) / 1000).toFixed(1)),
    };
    writeFileSync(summaryPath, `${JSON.stringify(summary, null, 2)}\n`);

    console.log(`\nWrote ${resultRows.length} result rows -> ${resultsPath}`);
    console.log(`Wrote ${tradeRows.length} trade rows  -> ${tradesPath}`);
    console.log(`Wrote summary               -> ${summaryPath}`);
    if (failures.length) console.log(`\n${failures.length} backtests failed (see summary.json)`);
    for (const entry of summary.results) {
      console.log(
        `\n${entry.strategy}: ${entry.symbols_with_trades}/${entry.symbols} traded, ` +
          `${entry.total_trades} trades, ${entry.profitable_symbols} profitable, ` +
          `mean ${entry.mean_net_profit_pct}% / median ${entry.median_net_profit_pct}%`,
      );
    }
  } finally {
    client.close();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
