#!/usr/bin/env node
/**
 * Verify that no stock series serves more than one candle per calendar period.
 *
 * This is the probe that found the defect: Yahoo returns the forming week/month
 * twice -- once keyed at the period open, once keyed by regularMarketTime --
 * and because the candle primary key is (venue, symbol, interval, time), every
 * poll inserted a new row. APP 1w had accumulated 440 rows for a single week,
 * so a limit=400 request returned a two-hour span instead of 400 weeks.
 *
 * Run after deploying the canonicalizing build and applying migrations 023/024.
 *
 *   node scripts/verify-period-candles.mjs
 *   node scripts/verify-period-candles.mjs --base=http://localhost:3000 --symbols=APP,AAPL
 *
 * Exits non-zero if any duplicated period survives, so it is CI-usable.
 */

const args = new Map(
  process.argv.slice(2).map((arg) => {
    const match = /^--([^=]+)=(.*)$/.exec(arg);
    if (!match) throw new Error(`Unknown option: ${arg}`);
    return [match[1], match[2]];
  }),
);

const base = args.get('base') ?? 'https://procharts.thefiscalwire.com';
const symbols = (args.get('symbols') ?? 'APP,AAPL,NVDA,MSFT,AMZN,META,GOOGL,TSLA').split(',');
const intervals = (args.get('intervals') ?? '1d,1w,1M').split(',');
const limit = Number(args.get('limit') ?? '500');

/** Weeks anchor to UTC Monday, months to the UTC first, days to the UTC date. */
const periodKey = (ms, interval) => {
  const d = new Date(ms);
  if (interval === '1M') return `${d.getUTCFullYear()}-${d.getUTCMonth()}`;
  if (interval === '1w') {
    const monday = Date.UTC(
      d.getUTCFullYear(),
      d.getUTCMonth(),
      d.getUTCDate() - ((d.getUTCDay() + 6) % 7),
    );
    return new Date(monday).toISOString().slice(0, 10);
  }
  return d.toISOString().slice(0, 10);
};

const iso = (ms) => new Date(ms).toISOString().replace('T', ' ').slice(0, 16);

let failures = 0;
const rows = [];

for (const symbol of symbols) {
  for (const interval of intervals) {
    const url = `${base}/api/stocks?symbol=${symbol}&interval=${interval}&limit=${limit}`;
    let candles;
    try {
      const response = await fetch(url);
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      candles = await response.json();
    } catch (error) {
      rows.push({ symbol, interval, note: `request failed: ${error.message}` });
      failures += 1;
      continue;
    }
    if (!Array.isArray(candles) || candles.length === 0) {
      rows.push({ symbol, interval, note: 'no candles' });
      continue;
    }

    const counts = new Map();
    for (const [time] of candles) {
      const key = periodKey(time, interval);
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    const duplicated = [...counts.values()].filter((n) => n > 1).length;
    const extra = [...counts.values()].reduce((sum, n) => sum + n - 1, 0);
    const worst = Math.max(...counts.values());

    // A series whose rows all land in a tiny window is the failure signature:
    // real history has been displaced by same-period duplicates.
    const spanMs = candles.at(-1)[0] - candles[0][0];
    const spanDays = Math.round(spanMs / 86_400_000);

    if (duplicated > 0) failures += 1;
    rows.push({
      symbol,
      interval,
      bars: candles.length,
      periods: counts.size,
      duplicated,
      extra,
      worst,
      span: `${iso(candles[0][0])} -> ${iso(candles.at(-1)[0])} (${spanDays}d)`,
    });
  }
}

const pad = (value, width) => String(value).padEnd(width);
console.log(
  `${pad('SYMBOL', 7)}${pad('IV', 4)}${pad('BARS', 6)}${pad('PERIODS', 9)}` +
    `${pad('DUP', 5)}${pad('EXTRA', 7)}${pad('WORST', 7)}SPAN`,
);
for (const row of rows) {
  if (row.note) {
    console.log(`${pad(row.symbol, 7)}${pad(row.interval, 4)}${row.note}`);
    continue;
  }
  const flag = row.duplicated > 0 ? '  <-- DUPLICATED' : '';
  console.log(
    `${pad(row.symbol, 7)}${pad(row.interval, 4)}${pad(row.bars, 6)}${pad(row.periods, 9)}` +
      `${pad(row.duplicated, 5)}${pad(row.extra, 7)}${pad(row.worst, 7)}${row.span}${flag}`,
  );
}

console.log(
  failures === 0
    ? '\nPASS: every series serves one candle per calendar period.'
    : `\nFAIL: ${failures} series still serve duplicated periods.`,
);
process.exit(failures === 0 ? 0 : 1);
