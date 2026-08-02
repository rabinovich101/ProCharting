#!/usr/bin/env node
/**
 * Runs the converted ADAPTIVE SWING ENGINE v6.0 across every US-listed stock
 * with a market cap of $5B or more and writes per-symbol metrics, the full trade
 * ledger, and a summary.
 *
 * Two variants run side by side:
 *
 *   ENVELOPE    the strategy with PHASE 4's eligibility profile wired into the
 *               entry condition, which is what the Pine source clearly intended
 *               before it left `in_envelope` unread.
 *   GATES_ONLY  the strategy as the Pine source actually executes, with the
 *               envelope dead and only PHASE 5's gates live.
 *
 * Both keep `bar_index >= 1255`, so warm-up and the evaluation window are
 * identical and the only difference is the envelope itself.
 *
 * The server is the same `packages/mcp/dist/index.js` binary an LLM client
 * talks to; this script only replaces the transcript loop so ~2,000 calls do not
 * round-trip through a conversation.
 *
 * Usage: node scripts/mcp-adaptive-swing-sweep.mjs [--limit N] [--concurrency N]
 */
import { spawn } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SERVER_ENTRY = resolve(REPO_ROOT, 'packages/mcp/dist/index.js');
const OUTPUT_DIR = resolve(REPO_ROOT, 'TEST/mcp-adaptive-swing-2026');
const STRATEGY_PATH = resolve(OUTPUT_DIR, 'adaptive-swing-v6.proscript');

const MARKET = 'yahoo';
const TIMEFRAME = '1d';
const END_DATE = '2026-08-02';
const EVAL_START_DATE = '2026-01-01';

/**
 * The strategy refuses to trade until `bar_index >= 1255`, so loading exactly
 * 1255 + 145 bars puts the first eligible bar on 2026-01-02 — the first session
 * of the requested window. A symbol listed for less than 1255 sessions simply
 * becomes eligible later, and `eligible_bars` records that.
 */
const ELIGIBILITY_BARS = 1255;
const EVAL_SESSIONS = 145;
const BARS = ELIGIBILITY_BARS + EVAL_SESSIONS;

const MIN_MARKET_CAP = '5B';

const args = process.argv.slice(2);
const readFlag = (name, fallback) => {
  const index = args.indexOf(`--${name}`);
  return index === -1 ? fallback : Number(args[index + 1]);
};
const SYMBOL_LIMIT = readFlag('limit', Infinity);
const CONCURRENCY = readFlag('concurrency', 8);

const BASE_SOURCE = readFileSync(STRATEGY_PATH, 'utf8');
const ENVELOPE_RULE = 'enter long when in_envelope and all_gates';
const GATES_ONLY_RULE = 'enter long when bar_index >= 1255 and all_gates';
if (!BASE_SOURCE.includes(ENVELOPE_RULE)) {
  throw new Error(`Strategy file no longer contains the entry rule "${ENVELOPE_RULE}".`);
}

const VARIANTS = [
  {
    key: 'ENVELOPE',
    label: 'Envelope + gates (PHASE 4 wired in)',
    source: BASE_SOURCE,
  },
  {
    key: 'GATES_ONLY',
    label: 'Gates only (envelope dead, as Pine runs)',
    source: BASE_SOURCE.replace(ENVELOPE_RULE, GATES_ONLY_RULE),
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
      clientInfo: { name: 'adaptive-swing-sweep', version: '1.0.0' },
    });
    this.notify('notifications/initialized', {});
    return result;
  }

  async callTool(name, toolArguments) {
    const result = await this.request('tools/call', { name, arguments: toolArguments });
    const text = result?.content?.find((item) => item.type === 'text')?.text;
    if (result?.isError) throw new Error(text ?? `${name} failed`);
    return text ? JSON.parse(text) : result;
  }
}

/* ---------------- *
 * Small utilities  *
 * ---------------- */

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const withRetry = async (fn, { label, attempts = 3, baseDelay = 400 }) => {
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
};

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
  `${[headers.join(','), ...rows.map((row) => headers.map((h) => csvCell(row[h])).join(','))].join('\n')}\n`;

const round = (value, digits = 4) =>
  typeof value === 'number' && Number.isFinite(value) ? Number(value.toFixed(digits)) : '';

const isoDay = (value) => {
  const ms = typeof value === 'string' ? Date.parse(value) : value;
  return Number.isFinite(ms) ? new Date(ms).toISOString().slice(0, 10) : '';
};

const flag = (value) => (value === null || value === undefined ? '' : value ? 'yes' : 'no');

/* ---------------- *
 * Universe         *
 * ---------------- */

async function fetchUniverse(client) {
  const rows = [];
  const pageSize = 100;

  for (let offset = 0; offset < 5000; offset += pageSize) {
    const page = await withRetry(
      () =>
        client.callTool('scan_market', {
          assetGroups: ['stocks'],
          filters: [
            { field: 'marketCap', operator: 'gte', value: MIN_MARKET_CAP },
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
  const seen = new Set();
  return rows
    .filter((row) => {
      if (seen.has(row.symbol)) return false;
      seen.add(row.symbol);
      return true;
    })
    .map((row) => ({ ...row, yahooSymbol: row.symbol.replace(/\./g, '-') }));
}

/* ---------------- *
 * Result shaping   *
 * ---------------- */

/**
 * No position can open before `bar_index >= 1255`, and equity sits flat at the
 * initial capital until the first fill. That makes the engine's own net-profit
 * and max-drawdown figures already scoped to the evaluation window, so they are
 * used directly rather than recomputed from the downsampled equity curve.
 */
function summariseRun(result, eligibleBars) {
  const metrics = result.metrics ?? {};
  const trades = result.trades ?? [];
  const barsHeld = trades.reduce(
    (sum, trade) => sum + Math.max(1, trade.exitIndex - trade.entryIndex + 1),
    0,
  );
  const returns = trades.map((trade) => trade.returnPercent);
  const countReason = (reason) => trades.filter((trade) => trade.exitReason === reason).length;

  return {
    trades: trades.length,
    winning: metrics.winningTrades ?? 0,
    losing: metrics.losingTrades ?? 0,
    winRate: metrics.winRatePercent ?? 0,
    netProfitPercent: metrics.netProfitPercent ?? 0,
    netProfit: metrics.netProfit ?? 0,
    maxDrawdownPercent: metrics.maxDrawdownPercent ?? 0,
    profitFactor: Number.isFinite(metrics.profitFactor) ? metrics.profitFactor : null,
    grossProfit: metrics.grossProfit ?? 0,
    grossLoss: metrics.grossLoss ?? 0,
    commission: metrics.totalCommission ?? 0,
    finalEquity: metrics.finalEquity ?? 0,
    buyHold: metrics.buyAndHoldReturnPercent ?? 0,
    exposurePercent: eligibleBars > 0 ? (barsHeld / eligibleBars) * 100 : 0,
    avgTradePercent: returns.length
      ? returns.reduce((sum, value) => sum + value, 0) / returns.length
      : 0,
    bestTradePercent: returns.length ? Math.max(...returns) : 0,
    worstTradePercent: returns.length ? Math.min(...returns) : 0,
    stopExits: countReason('stop'),
    ruleExits: countReason('rule'),
    openAtEnd: countReason('end-of-data'),
  };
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

    for (const variant of VARIANTS) {
      const validation = await client.callTool('validate_proscript', { source: variant.source });
      if (!validation.ok) {
        throw new Error(`${variant.key} failed to compile: ${validation.error}`);
      }
    }
    console.log(`Both variants compile (${VARIANTS[0].source.split('\n').length} lines).`);

    const universe = (await fetchUniverse(client)).slice(0, SYMBOL_LIMIT);
    console.log(`Universe: ${universe.length} US stocks with marketCap >= $${MIN_MARKET_CAP}`);

    const jobs = [];
    for (const stock of universe) {
      for (const variant of VARIANTS) jobs.push({ stock, variant });
    }
    console.log(`Running ${jobs.length} backtests (concurrency ${CONCURRENCY})...`);

    let done = 0;
    const outcomes = await mapPool(jobs, CONCURRENCY, async ({ stock, variant }) => {
      try {
        const result = await withRetry(
          () =>
            client.callTool('backtest_proscript', {
              market: MARKET,
              symbol: stock.yahooSymbol,
              timeframe: TIMEFRAME,
              bars: BARS,
              endDate: END_DATE,
              source: variant.source,
            }),
          { label: `${stock.symbol}/${variant.key}` },
        );
        return { stock, variant, result };
      } catch (error) {
        return { stock, variant, error: error.message };
      } finally {
        done += 1;
        if (done % 100 === 0 || done === jobs.length) {
          console.log(`  ${done}/${jobs.length} complete`);
        }
      }
    });

    /* ---- rows ---- */
    const resultRows = [];
    const tradeRows = [];
    const failures = [];

    for (const outcome of outcomes) {
      const { stock, variant } = outcome;
      if (outcome.error) {
        failures.push({ symbol: stock.symbol, variant: variant.key, error: outcome.error });
        continue;
      }

      const { result } = outcome;
      const seriesLast = result.seriesLast ?? {};
      const dataBars = Number.isFinite(seriesLast.bar_index) ? seriesLast.bar_index + 1 : 0;
      const eligibleBars = Math.max(0, dataBars - ELIGIBILITY_BARS);
      const run = summariseRun(result, eligibleBars);

      resultRows.push({
        symbol: stock.symbol,
        name: stock.name ?? '',
        exchange: stock.market ?? '',
        sector: stock.sector ?? '',
        market_cap_usd: Math.round(stock.marketCap ?? 0),
        variant: variant.key,
        variant_name: variant.label,
        timeframe: TIMEFRAME,
        data_start: isoDay(result.range?.start),
        data_end: isoDay(result.range?.end),
        data_bars: dataBars,
        // Sessions on which the strategy was allowed to trade. Short listings
        // clear `bar_index >= 1255` later, so their window is smaller.
        eligible_bars: eligibleBars,
        eligible_full_window: flag(eligibleBars >= EVAL_SESSIONS),
        trades: run.trades,
        winning_trades: run.winning,
        losing_trades: run.losing,
        win_rate_pct: round(run.winRate, 2),
        net_profit_pct: round(run.netProfitPercent, 4),
        net_profit_usd: round(run.netProfit, 2),
        max_drawdown_pct: round(run.maxDrawdownPercent, 4),
        profit_factor: run.profitFactor === null ? '' : round(run.profitFactor, 4),
        gross_profit_usd: round(run.grossProfit, 2),
        gross_loss_usd: round(run.grossLoss, 2),
        avg_trade_pct: round(run.avgTradePercent, 4),
        best_trade_pct: round(run.bestTradePercent, 4),
        worst_trade_pct: round(run.worstTradePercent, 4),
        exposure_pct: round(run.exposurePercent, 2),
        stop_exits: run.stopExits,
        rule_exits: run.ruleExits,
        open_at_end: run.openAtEnd,
        commission_usd: round(run.commission, 2),
        equity_end_usd: round(run.finalEquity, 2),
        buy_hold_loaded_range_pct: round(run.buyHold, 4),
        // PHASE 2-4 profile as of the final bar, so a zero-trade symbol can be
        // read against the envelope thresholds instead of guessing.
        atr_pct_med: round(seriesLast.atr_pct_med, 4),
        pb_p80: round(seriesLast.pb_p80, 4),
        addv_med_usd: round(seriesLast.addv_med, 0),
        vol_gate: round(seriesLast.vol_gate, 4),
        env_atr_ok: flag(seriesLast.env_atr),
        env_pb_ok: flag(seriesLast.env_pb),
        env_addv_ok: flag(seriesLast.env_addv),
        in_envelope: flag(seriesLast.in_envelope),
      });

      for (const trade of result.trades ?? []) {
        tradeRows.push({
          symbol: stock.symbol,
          variant: variant.key,
          side: trade.side,
          entry_date: isoDay(trade.entryTime),
          entry_price: round(trade.entryPrice, 4),
          exit_date: isoDay(trade.exitTime),
          exit_price: round(trade.exitPrice, 4),
          bars_held: trade.exitIndex - trade.entryIndex + 1,
          quantity: round(trade.quantity, 4),
          gross_pnl_usd: round(trade.grossPnl, 2),
          net_pnl_usd: round(trade.netPnl, 2),
          return_pct: round(trade.returnPercent, 4),
          commission_usd: round(trade.totalCommission, 2),
          exit_reason: trade.exitReason,
        });
      }
    }

    /* ---- summary ---- */
    const summarise = (key) => {
      const rows = resultRows
        .filter((row) => row.variant === key)
        .sort((a, b) => (b.net_profit_pct || 0) - (a.net_profit_pct || 0));
      const traded = rows.filter((row) => row.trades > 0);
      const returns = traded.map((row) => row.net_profit_pct || 0).sort((a, b) => a - b);
      const mid = Math.floor(returns.length / 2);
      const totalTrades = rows.reduce((sum, row) => sum + row.trades, 0);
      const wins = rows.reduce((sum, row) => sum + row.winning_trades, 0);

      return {
        variant: key,
        symbols: rows.length,
        symbols_in_envelope: rows.filter((row) => row.in_envelope === 'yes').length,
        symbols_with_trades: traded.length,
        total_trades: totalTrades,
        trade_win_rate_pct: totalTrades
          ? Number(((wins / totalTrades) * 100).toFixed(2))
          : 0,
        profitable_symbols: traded.filter((row) => (row.net_profit_pct || 0) > 0).length,
        mean_net_profit_pct: returns.length
          ? Number((returns.reduce((sum, v) => sum + v, 0) / returns.length).toFixed(4))
          : 0,
        median_net_profit_pct: returns.length
          ? Number(
              (returns.length % 2
                ? returns[mid]
                : (returns[mid - 1] + returns[mid]) / 2
              ).toFixed(4),
            )
          : 0,
        aggregate_net_profit_usd: Number(
          rows.reduce((sum, row) => sum + (row.net_profit_usd || 0), 0).toFixed(2),
        ),
        best: traded[0] ? { symbol: traded[0].symbol, net_profit_pct: traded[0].net_profit_pct } : null,
        worst: traded.length
          ? {
              symbol: traded[traded.length - 1].symbol,
              net_profit_pct: traded[traded.length - 1].net_profit_pct,
            }
          : null,
      };
    };

    const summary = {
      generatedAt: new Date().toISOString(),
      strategy: 'ADAPTIVE SWING ENGINE v6.0 (Pine v5 → ProScript)',
      window: {
        evaluationStart: EVAL_START_DATE,
        endDate: END_DATE,
        timeframe: TIMEFRAME,
        market: MARKET,
        barsLoaded: BARS,
        eligibilityBars: ELIGIBILITY_BARS,
        note: `The strategy requires bar_index >= ${ELIGIBILITY_BARS}, so loading ${BARS} bars puts the first tradeable session on 2026-01-02.`,
      },
      universe: { filter: `US stocks, marketCap >= $${MIN_MARKET_CAP}`, symbols: universe.length },
      variants: VARIANTS.map(({ key, label }) => ({ key, label })),
      results: VARIANTS.map((variant) => summarise(variant.key)),
      failures,
      elapsedSeconds: Number(((Date.now() - started) / 1000).toFixed(1)),
    };

    const resultHeaders = Object.keys(resultRows[0] ?? {});
    const tradeHeaders = Object.keys(tradeRows[0] ?? {});
    resultRows.sort(
      (a, b) =>
        a.variant.localeCompare(b.variant) || (b.net_profit_pct || 0) - (a.net_profit_pct || 0),
    );
    tradeRows.sort(
      (a, b) =>
        a.variant.localeCompare(b.variant) ||
        a.symbol.localeCompare(b.symbol) ||
        a.entry_date.localeCompare(b.entry_date),
    );

    writeFileSync(resolve(OUTPUT_DIR, 'backtest-results.csv'), toCsv(resultHeaders, resultRows));
    writeFileSync(resolve(OUTPUT_DIR, 'trades.csv'), toCsv(tradeHeaders, tradeRows));
    writeFileSync(resolve(OUTPUT_DIR, 'summary.json'), `${JSON.stringify(summary, null, 2)}\n`);

    console.log(`\nWrote ${resultRows.length} rows and ${tradeRows.length} trades to ${OUTPUT_DIR}`);
    for (const entry of summary.results) {
      console.log(
        `  ${entry.variant.padEnd(11)} in-envelope=${entry.symbols_in_envelope} traded=${entry.symbols_with_trades} trades=${entry.total_trades} winRate=${entry.trade_win_rate_pct}% median=${entry.median_net_profit_pct}%`,
      );
    }
    if (failures.length) console.log(`  ${failures.length} failures (see summary.json)`);
  } finally {
    client.child.kill();
  }
}

await main();
