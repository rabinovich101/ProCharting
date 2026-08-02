#!/usr/bin/env node
/**
 * Independently verifies scripts/mcp-backtest-sweep.mjs output.
 *
 * 1. Structural checks on the CSVs (row counts, universe product, no dupes).
 * 2. Re-runs a sample of symbols through the MCP server and recomputes the
 *    evaluation-window figures with arithmetic written separately from the
 *    sweep's, then asserts the CSV matches.
 * 3. Cross-foots trades.csv against backtest-results.csv.
 */

import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SERVER_ENTRY = resolve(REPO_ROOT, 'packages/mcp/dist/index.js');
const OUT_DIR = resolve(REPO_ROOT, 'TEST/mcp-backtest-2026-07');

const SAMPLE = ['MSFT', 'AAPL', 'NVDA', 'PYPL', 'BE', 'JPM', 'XOM'];
const EVAL_START_MS = Date.parse('2026-07-01T00:00:00Z');
const TOLERANCE = 0.01; // cents / basis-point rounding in the CSV

/* --- CSV reader (quote-aware) --- */
function parseCsv(text) {
  const rows = [];
  let field = '';
  let row = [];
  let quoted = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') { field += '"'; i += 1; } else quoted = false;
      } else field += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') { row.push(field); field = ''; }
    else if (ch === '\n') { row.push(field); rows.push(row); row = []; field = ''; }
    else if (ch !== '\r') field += ch;
  }
  if (field !== '' || row.length) { row.push(field); rows.push(row); }
  const headers = rows.shift();
  return rows
    .filter((r) => r.length === headers.length)
    .map((r) => Object.fromEntries(headers.map((h, i) => [h, r[i]])));
}

/* --- minimal MCP stdio client --- */
function createClient() {
  const child = spawn(process.execPath, [SERVER_ENTRY], { stdio: ['pipe', 'pipe', 'inherit'] });
  const pending = new Map();
  let id = 1;
  let buffer = '';
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk) => {
    buffer += chunk;
    let nl = buffer.indexOf('\n');
    while (nl !== -1) {
      const line = buffer.slice(0, nl).trim();
      buffer = buffer.slice(nl + 1);
      if (line) {
        try {
          const msg = JSON.parse(line);
          const entry = pending.get(msg.id);
          if (entry) {
            pending.delete(msg.id);
            msg.error ? entry.reject(new Error(msg.error.message)) : entry.resolve(msg.result);
          }
        } catch { /* ignore non-JSON */ }
      }
      nl = buffer.indexOf('\n');
    }
  });
  const request = (method, params) =>
    new Promise((res, rej) => {
      const rid = id++;
      pending.set(rid, { resolve: res, reject: rej });
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: rid, method, params })}\n`);
    });
  return {
    request,
    notify: (method, params) => child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method, params })}\n`),
    close: () => { child.stdin.end(); child.kill(); },
  };
}

const failures = [];
const check = (label, condition, detail = '') => {
  if (condition) console.log(`  PASS  ${label}`);
  else { console.log(`  FAIL  ${label} ${detail}`); failures.push(label); }
};
const near = (a, b, tol = TOLERANCE) => Math.abs(Number(a) - Number(b)) <= tol;

async function main() {
  const results = parseCsv(readFileSync(resolve(OUT_DIR, 'backtest-results.csv'), 'utf8'));
  const trades = parseCsv(readFileSync(resolve(OUT_DIR, 'trades.csv'), 'utf8'));
  const summary = JSON.parse(readFileSync(resolve(OUT_DIR, 'summary.json'), 'utf8'));

  console.log('\n[1] Structural checks');
  const symbols = new Set(results.map((r) => r.symbol));
  check('result rows == symbols x 2 strategies', results.length === symbols.size * 2, `(${results.length} rows, ${symbols.size} symbols)`);
  check('universe size matches summary', symbols.size === summary.universe.symbols, `(${symbols.size} vs ${summary.universe.symbols})`);
  check('no duplicate symbol+strategy rows', new Set(results.map((r) => `${r.symbol}|${r.strategy}`)).size === results.length);
  check('both strategies present for every symbol',
    [...symbols].every((s) => results.filter((r) => r.symbol === s).length === 2));
  // 22 is the full July session count; a thinly-traded listing can miss the
  // final session, which is real Yahoo data rather than a windowing fault.
  const shortBars = results.filter((r) => r.eval_bars !== '22');
  check('every row evaluated over 21-22 July sessions',
    results.every((r) => Number(r.eval_bars) >= 21),
    `(distinct: ${[...new Set(results.map((r) => r.eval_bars))].join(',')})`);
  if (shortBars.length) {
    console.log(`  NOTE  ${shortBars.length} row(s) short a session: ` +
      `${[...new Set(shortBars.map((r) => `${r.symbol}(${r.eval_bars} to ${r.eval_end})`))].join(', ')}`);
  }
  check('eval window starts 2026-07-01 and ends by 2026-07-31',
    results.every((r) => r.eval_start === '2026-07-01' && r.eval_end <= '2026-07-31'));
  check('no failed backtests', summary.failures.length === 0, `(${summary.failures.length})`);
  check('every net_profit_pct is finite', results.every((r) => Number.isFinite(Number(r.net_profit_pct))));

  console.log('\n[2] Cross-footing trades.csv against backtest-results.csv');
  const tradeCounts = new Map();
  for (const t of trades) {
    const key = `${t.symbol}|${t.strategy}`;
    tradeCounts.set(key, (tradeCounts.get(key) ?? 0) + 1);
  }
  const countMismatch = results.filter(
    (r) => (tradeCounts.get(`${r.symbol}|${r.strategy}`) ?? 0) !== Number(r.trades_closed),
  );
  check('trades_closed matches trades.csv row counts', countMismatch.length === 0,
    countMismatch.slice(0, 3).map((r) => `${r.symbol}/${r.strategy}`).join(', '));

  const winMismatch = results.filter((r) => {
    const rows = trades.filter((t) => t.symbol === r.symbol && t.strategy === r.strategy);
    return rows.filter((t) => Number(t.net_pnl_usd) > 0).length !== Number(r.winning_trades);
  });
  check('winning_trades matches trade ledger', winMismatch.length === 0,
    winMismatch.slice(0, 3).map((r) => `${r.symbol}/${r.strategy}`).join(', '));

  const commMismatch = results.filter((r) => {
    const rows = trades.filter((t) => t.symbol === r.symbol && t.strategy === r.strategy);
    return !near(rows.reduce((s, t) => s + Number(t.commission_usd), 0), Number(r.commission_usd), 0.05);
  });
  check('commission_usd matches trade ledger', commMismatch.length === 0,
    commMismatch.slice(0, 3).map((r) => `${r.symbol}/${r.strategy}`).join(', '));

  check('every trade exits on/after 2026-07-01',
    trades.every((t) => Date.parse(`${t.exit_date}T00:00:00Z`) >= EVAL_START_MS));
  // Trades closing before the window are excluded from the ledger, so an
  // opened_before_window trade implies a position spanning the boundary --
  // the flag and the ledger must agree in both directions.
  const carryMismatch = results.filter((r) => {
    const carried = trades.some(
      (t) => t.symbol === r.symbol && t.strategy === r.strategy && t.opened_before_window === 'yes',
    );
    return carried !== (r.position_carried_in === 'yes');
  });
  check('carried-in flag agrees with trade ledger (both directions)', carryMismatch.length === 0,
    carryMismatch.slice(0, 3).map((r) => `${r.symbol}/${r.strategy}`).join(', '));

  console.log('\n[3] Re-running a sample through the MCP and recomputing independently');
  const client = createClient();
  await client.request('initialize', {
    protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'verify', version: '1.0.0' },
  });
  client.notify('notifications/initialized', {});

  try {
    for (const strategy of summary.strategies) {
      for (const symbol of SAMPLE) {
        const row = results.find((r) => r.symbol === symbol && r.strategy === strategy.key);
        if (!row) { check(`${symbol}/${strategy.key} present in CSV`, false); continue; }

        const raw = await client.request('tools/call', {
          name: 'backtest_proscript',
          arguments: {
            market: summary.window.market,
            symbol: symbol.replace(/\./g, '-'),
            timeframe: summary.window.timeframe,
            bars: 200,
            startDate: summary.window.dataStart,
            endDate: summary.window.endDate,
            source: strategy.source,
          },
        });
        const payload = JSON.parse(raw.content.map((c) => c.text).join(''));

        // Independent arithmetic: split the curve on the July boundary and
        // take the simple ratio, rather than reusing the sweep's helper.
        const curve = payload.equityCurve;
        const before = curve.filter((p) => p.time < EVAL_START_MS);
        const during = curve.filter((p) => p.time >= EVAL_START_MS);
        const base = before.length ? before[before.length - 1].equity : payload.metrics.initialCapital;
        const end = during[during.length - 1].equity;
        const expectedPct = ((end - base) / base) * 100;
        const expectedUsd = end - base;
        const expectedClosed = payload.trades.filter((t) => t.exitTime >= EVAL_START_MS).length;

        const ok =
          near(row.net_profit_pct, expectedPct, 0.001) &&
          near(row.net_profit_usd, expectedUsd, 0.02) &&
          Number(row.trades_closed) === expectedClosed &&
          Number(row.eval_bars) === during.length;
        check(
          `${symbol}/${strategy.key} recomputed match`,
          ok,
          ok ? '' : `csv=${row.net_profit_pct}%/${row.trades_closed}t vs calc=${expectedPct.toFixed(4)}%/${expectedClosed}t`,
        );
      }
    }
  } finally {
    client.close();
  }

  console.log(`\n${failures.length === 0 ? 'ALL CHECKS PASSED' : `${failures.length} CHECK(S) FAILED`}`);
  process.exit(failures.length === 0 ? 0 : 1);
}

main().catch((error) => { console.error(error); process.exit(1); });
