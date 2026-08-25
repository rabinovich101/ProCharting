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
 *   node scripts/verify-period-candles.mjs --base=http://localhost:3000 --symbols=APP,AAPL --min-bars=12 --timeout-ms=15000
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

const allowedArgs = new Set(['base', 'symbols', 'intervals', 'limit', 'min-bars', 'timeout-ms']);
for (const key of args.keys()) {
  if (!allowedArgs.has(key)) throw new Error(`Unknown option: --${key}`);
}

const positiveInteger = (value, name) => {
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 1) {
    throw new Error(`${name} must be a positive integer.`);
  }
  return parsed;
};

const base = args.get('base') ?? 'https://procharts.thefiscalwire.com';
const symbols = (args.get('symbols') ?? 'APP,AAPL,NVDA,MSFT,AMZN,META,GOOGL,TSLA')
  .split(',')
  .map((symbol) => symbol.trim().toUpperCase())
  .filter(Boolean);
const intervals = (args.get('intervals') ?? '1w,1M')
  .split(',')
  .map((interval) => interval.trim())
  .filter(Boolean);
const limit = positiveInteger(args.get('limit') ?? '500', '--limit');
const minBars = positiveInteger(args.get('min-bars') ?? '12', '--min-bars');
const timeoutMs = positiveInteger(args.get('timeout-ms') ?? '15000', '--timeout-ms');
if (symbols.length === 0) throw new Error('--symbols must include at least one symbol.');
if (intervals.length === 0 || intervals.some((interval) => !['1w', '1M'].includes(interval))) {
  throw new Error('--intervals accepts only 1w and 1M.');
}

/** Weeks anchor to UTC Monday and months to the UTC first. */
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
  throw new Error(`Unsupported interval: ${interval}`);
};

const iso = (ms) => new Date(ms).toISOString().replace('T', ' ').slice(0, 16);

const isFirstCalendarDayOfPeriod = (ms, interval) => {
  const date = new Date(ms);
  return interval === '1M' ? date.getUTCDate() === 1 : date.getUTCDay() === 1;
};

const isCandleTuple = (candle) => {
  if (!Array.isArray(candle) || candle.length < 6) return false;
  const [time, open, high, low, close, volume] = candle;
  return (
    Number.isSafeInteger(time) &&
    time > 0 &&
    [open, high, low, close, volume].every(Number.isFinite) &&
    open > 0 &&
    high >= Math.max(open, close) &&
    low > 0 &&
    low <= Math.min(open, close) &&
    volume >= 0
  );
};

let failures = 0;
const rows = [];

for (const symbol of symbols) {
  for (const interval of intervals) {
    const url = new URL('/api/stocks', base);
    url.searchParams.set('symbol', symbol);
    url.searchParams.set('interval', interval);
    url.searchParams.set('limit', String(limit));
    let candles;
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      candles = await response.json();
    } catch (error) {
      rows.push({ symbol, interval, note: `request failed: ${error.message}` });
      failures += 1;
      continue;
    }
    if (!Array.isArray(candles)) {
      rows.push({ symbol, interval, note: 'malformed response: expected a candle array' });
      failures += 1;
      continue;
    }
    const invalidIndex = candles.findIndex((candle) => !isCandleTuple(candle));
    if (invalidIndex !== -1) {
      rows.push({ symbol, interval, note: `malformed candle tuple at index ${invalidIndex}` });
      failures += 1;
      continue;
    }
    if (candles.length < minBars) {
      rows.push({
        symbol,
        interval,
        note: `short history: ${candles.length} bar(s), expected at least ${minBars}`,
      });
      failures += 1;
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
    const ordered = candles.every(
      (candle, index) => index === 0 || candle[0] > candles[index - 1][0],
    );
    const noncanonicalKeys = candles.filter(
      ([time]) => !isFirstCalendarDayOfPeriod(time, interval),
    ).length;

    // A series whose rows all land in a tiny window is the failure signature:
    // real history has been displaced by same-period duplicates.
    const spanMs = candles.at(-1)[0] - candles[0][0];
    const spanDays = Math.round(spanMs / 86_400_000);

    if (duplicated > 0 || !ordered || noncanonicalKeys > 0) failures += 1;
    rows.push({
      symbol,
      interval,
      bars: candles.length,
      periods: counts.size,
      duplicated,
      extra,
      worst,
      ordered,
      noncanonicalKeys,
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
  const flags = [
    row.duplicated > 0 ? 'DUPLICATED' : '',
    !row.ordered ? 'UNORDERED' : '',
    row.noncanonicalKeys > 0 ? `${row.noncanonicalKeys} NONCANONICAL KEY(S)` : '',
  ].filter(Boolean);
  const flag = flags.length > 0 ? `  <-- ${flags.join(', ')}` : '';
  console.log(
    `${pad(row.symbol, 7)}${pad(row.interval, 4)}${pad(row.bars, 6)}${pad(row.periods, 9)}` +
      `${pad(row.duplicated, 5)}${pad(row.extra, 7)}${pad(row.worst, 7)}${row.span}${flag}`,
  );
}

console.log(
  failures === 0
    ? '\nPASS: every series has ordered, first-day-keyed history with one candle per period.'
    : `\nFAIL: ${failures} series failed period-candle integrity verification.`,
);
process.exit(failures === 0 ? 0 : 1);
