#!/usr/bin/env bash
# Does the lake actually hold the latest sessions for symbols that always trade?
#
# The nightly sweep reports per-series success and still leaves large caps behind: on
# 2026-09-16, F, KO, PFE, MRK, CVX, DIS, NKE and INTC were all missing the 09-15 settled
# bar while the run logged "done, N rows written" for each. Its exit status could not say
# so, because the universe carries thousands of warrants and rights Yahoo has no data for,
# which pin the sweep at status 10 permanently. This is the check that can fail honestly.
#
# It is deliberately self-calibrating rather than calendar-driven. Ranking each bellwether
# against the newest bar any of them holds needs no holiday table, no early-close rule and
# no timezone. While a session is open, one session behind is ordinary (an unviewed symbol
# lacks the forming bar a viewed one already has), so the default fails at two. After the
# close every bellwether must hold the settled session, so the nightly workflow fails at one:
# at the default it passed for months with 10 of 12 bellwethers a session behind.
#
#   bash services/market-data/scripts/audit-tail-freshness.sh
#
# Exit: 0 = no bellwether is AUDIT_MAX_SESSIONS_BEHIND or more sessions behind, 1 = at least
# one is or is absent, 2 = the audit could not run (no container, no database).
#
# Knobs (env):
#   AUDIT_VENUE               default stocks
#   AUDIT_INTERVAL            default 1d
#   AUDIT_SYMBOLS             comma/space separated; default the mega-cap set below
#   AUDIT_MAX_SESSIONS_BEHIND fail at or above this rank distance (default 2)
#   AUDIT_MAX_AGE_DAYS        absolute floor for the newest session held (default 5)
#   PROCHARTING_SUPABASE_RUNTIME_DIR Supabase runtime (default VM runtime path)
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
COMPOSE_FILE="$ROOT_DIR/services/market-data/docker-compose.yml"
RUNTIME_DIR="${PROCHARTING_SUPABASE_RUNTIME_DIR:-/home/ooo/procharts-supabase/runtime}"

AUDIT_VENUE="${AUDIT_VENUE:-stocks}"
AUDIT_INTERVAL="${AUDIT_INTERVAL:-1d}"
# Mega caps across sectors. Every one trades every session, so any of them falling behind
# is the sweep's fault and never the symbol's.
AUDIT_SYMBOLS="${AUDIT_SYMBOLS:-AAPL,MSFT,NVDA,JPM,XOM,KO,PG,JNJ,F,DIS,CVX,MRK}"
AUDIT_MAX_SESSIONS_BEHIND="${AUDIT_MAX_SESSIONS_BEHIND:-2}"
AUDIT_MAX_AGE_DAYS="${AUDIT_MAX_AGE_DAYS:-5}"

if [[ ! "$AUDIT_MAX_SESSIONS_BEHIND" =~ ^[1-9][0-9]*$ ]]; then
  echo "[tail-audit] AUDIT_MAX_SESSIONS_BEHIND must be a positive integer." >&2
  exit 2
fi

if [[ ! "$AUDIT_MAX_AGE_DAYS" =~ ^[1-9][0-9]*$ ]]; then
  echo "[tail-audit] AUDIT_MAX_AGE_DAYS must be a positive integer." >&2
  exit 2
fi

if [[ ! -r "$RUNTIME_DIR/.env" ]]; then
  echo "[tail-audit] no Supabase runtime env at $RUNTIME_DIR/.env." >&2
  exit 2
fi

# `exec` attaches to the running lake, so this needs no image resolution: the container
# already holds DATABASE_URL and the pg client the service itself uses.
MARKET_DATA_PORT=8080 docker compose \
  --env-file "$RUNTIME_DIR/.env" \
  -f "$COMPOSE_FILE" \
  exec -T \
  -e AUDIT_VENUE="$AUDIT_VENUE" \
  -e AUDIT_INTERVAL="$AUDIT_INTERVAL" \
  -e AUDIT_SYMBOLS="$AUDIT_SYMBOLS" \
  -e AUDIT_MAX_SESSIONS_BEHIND="$AUDIT_MAX_SESSIONS_BEHIND" \
  -e AUDIT_MAX_AGE_DAYS="$AUDIT_MAX_AGE_DAYS" \
  market-data node --input-type=module -e '
const connectionString = process.env.DATABASE_URL;
const pg = process.env.AUDIT_FIXTURE_ROWS ? null : (await import("pg")).default;
if (!connectionString && !process.env.AUDIT_FIXTURE_ROWS) {
  console.error("[tail-audit] the container has no DATABASE_URL.");
  process.exit(2);
}
const venue = process.env.AUDIT_VENUE;
const interval = process.env.AUDIT_INTERVAL;
const maxBehind = Number(process.env.AUDIT_MAX_SESSIONS_BEHIND);
const symbols = String(process.env.AUDIT_SYMBOLS || "")
  .split(/[,\s]+/)
  .map((value) => value.trim().toUpperCase())
  .filter(Boolean);
if (symbols.length === 0) {
  console.error("[tail-audit] no symbols to audit.");
  process.exit(2);
}

// Test seam; production runs never set it. tests/audit-tail-freshness.test.mts extracts this
// exact payload out of the shell script and drives it with fixture rows, so the ranking below
// is covered without a database.
const fixture = process.env.AUDIT_FIXTURE_ROWS;
let rows;
if (fixture) {
  rows = JSON.parse(fixture);
} else {
  const client = new pg.Client({ connectionString });
  try {
    await client.connect();
    // One index lookup per symbol against the (venue, symbol, interval, time) primary key.
    ({ rows } = await client.query(
      `select symbol, max(time) as newest
         from public.market_candles
        where venue = $1 and interval = $2 and symbol = any($3::text[])
        group by symbol`,
      [venue, interval, symbols],
    ));
  } catch (error) {
    // Exit 2, not 1: a database that cannot be reached is "the audit did not run", and must
    // not be reported as "the data is stale". An unhandled rejection here would exit 1.
    console.error("[tail-audit] could not read the lake: " +
      (error && error.message ? error.message : String(error)));
    process.exit(2);
  } finally {
    await client.end().catch(() => {});
  }
}

const newestBySymbol = new Map(rows.map((row) => [row.symbol, Number(row.newest)]));
// Rank distance, not calendar distance: holidays and early closes cannot skew it, and a
// symbol nobody has viewed is allowed to lack the forming bar a viewed one already holds.
const sessions = [...new Set([...newestBySymbol.values()])].sort((left, right) => right - left);
const day = (value) => new Date(value).toISOString().slice(0, 10);

const report = symbols.map((symbol) => {
  const newest = newestBySymbol.get(symbol);
  if (newest === undefined) return { symbol, newest: null, behind: Number.POSITIVE_INFINITY };
  return { symbol, newest, behind: sessions.indexOf(newest) };
});
const stale = report.filter((entry) => entry.behind >= maxBehind);

console.log(`[tail-audit] ${venue} ${interval}: ${symbols.length} bellwether symbols, ` +
  `newest stored session ${sessions.length > 0 ? day(sessions[0]) : "none"}`);
for (const entry of report) {
  const state = entry.newest === null
    ? "ABSENT"
    : entry.behind === 0
      ? "current"
      : `${entry.behind} session(s) behind`;
  console.log(`[tail-audit]   ${entry.symbol.padEnd(6)} ${entry.newest === null ? "-" : day(entry.newest)}  ${state}`);
}

// Ranking alone cannot see a sweep that stopped for everyone at once: if every bellwether
// is equally far behind they all rank 0. One absolute floor closes that, set wide enough
// that a holiday-shortened week cannot trip it.
const maxAgeDays = Number(process.env.AUDIT_MAX_AGE_DAYS || 5);
const newestSession = sessions.length > 0 ? sessions[0] : null;
const now = Number(process.env.AUDIT_NOW_MS || Date.now());
const ageDays = newestSession === null
  ? Number.POSITIVE_INFINITY
  : (now - newestSession) / 86_400_000;
if (ageDays > maxAgeDays) {
  console.error(`[tail-audit] the newest stored ${interval} session for every bellwether is ` +
    `${newestSession === null ? "missing" : ageDays.toFixed(1) + " days old"}, ` +
    `beyond the ${maxAgeDays}-day floor. The sweep has not landed for any of them.`);
  process.exit(1);
}

if (stale.length > 0) {
  console.error(`[tail-audit] ${stale.length} bellwether symbol(s) at or beyond ` +
    `${maxBehind} sessions behind: ${stale.map((entry) => entry.symbol).join(", ")}`);
  console.error("[tail-audit] The sweep did not refresh these. Check the run log for their " +
    "per-series lines, then compare market_ingestion_state.newest_time with max(time).");
  process.exit(1);
}
console.log(report.some((entry) => entry.behind > 0)
  ? `[tail-audit] no bellwether symbol is ${maxBehind} or more sessions behind.`
  : "[tail-audit] every bellwether symbol is current.");
'
