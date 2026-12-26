#!/usr/bin/env node
/**
 * Asks for every bar at one of Yahoo's old times whether the new bars hold its prices, and lists those that
 * docs/runbooks/2026-12-26-index-bars-at-old-times.sql may take out.
 *
 * New bars at both of its times prove nothing. Where Yahoo has no 5m rows from 04:00 to 04:25, 03:45 and
 * 04:15 are still made of the rows beside them, and a low of 04:00 is in neither. A comparison of the new
 * bars with Yahoo's rows passes there too, because both lack the same prices. So each old bar is looked for
 * in the rows of its own time.
 *
 * usage: node scripts/verify-index-bars-at-old-times.mjs > /tmp/verified-index-bars.sql
 *        The lake is read through `ssh procharts`, read-only, and Yahoo's 5m rows are fetched anew.
 *        With --bars=<csv> and --charts=<json> it reads saved ones instead.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const MINUTE = 60_000;
const SLOT = 5 * MINUTE;
const NIGHT_OPEN = 3 * 60 + 15;
const DAY_OPEN = 9 * 60 + 30;
const CLOSING_QUOTE = 16 * 60 + 15;
const YIELD_OPEN = 8 * 60 + 20;
/** So many old bars of a series are named with the reason why they stay. */
const LISTED_REASONS = 10;

/** `opens`: where the new bars count from, in minutes after midnight in New York. */
const SERIES = [
  { venue: 'indices', symbol: '^VIX', interval: '30m', width: 30, opens: [NIGHT_OPEN, DAY_OPEN] },
  ...['^TNX', '^TYX', '^FVX', '^IRX'].flatMap((symbol) => [
    { venue: 'bonds', symbol, interval: '30m', width: 30, opens: [YIELD_OPEN] },
    { venue: 'bonds', symbol, interval: '15m', width: 15, opens: [YIELD_OPEN] },
  ]),
];

const newYorkClock = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'America/New_York',
  hour: '2-digit',
  minute: '2-digit',
});
const newYorkTime = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'America/New_York',
  dateStyle: 'short',
  timeStyle: 'short',
});

const minuteOfDay = (time) => {
  const [hour, minute] = newYorkClock.format(time).split(':').map(Number);
  return hour * 60 + minute;
};

/** The bar of the rows from `start` up to `end`, or null where there are none. */
const foldRows = (rows, start, end) => {
  const held = rows.filter(({ time }) => time >= start && time < end);
  return held.length === 0
    ? null
    : {
        open: held[0].open,
        high: Math.max(...held.map(({ high }) => high)),
        low: Math.min(...held.map(({ low }) => low)),
        close: held.at(-1).close,
      };
};

const isSameBar = (left, right) =>
  left !== null && ['open', 'high', 'low', 'close'].every((price) => left[price] === right[price]);

/** Where the new bar of a time starts and ends. The next open cuts a bar off. */
const locateNewBar = ({ width, opens }, time) => {
  const minute = minuteOfDay(time);
  const open = opens.findLast((candidate) => candidate <= minute) ?? opens[0];
  const start = time - ((minute - open + 24 * 60) % width) * MINUTE;
  const nextOpen = opens.find((candidate) => candidate > minuteOfDay(start));
  const end = start + width * MINUTE;
  return {
    start,
    end: nextOpen ? Math.min(end, start + (nextOpen - minuteOfDay(start)) * MINUTE) : end,
  };
};

/**
 * A closing quote stored as a bar of 16:15. It is older than Yahoo's 5m rows, so the lake is the witness: flat,
 * without volume, the last of its day, at a price that the bar of 16:00 has.
 */
const verifyClosingQuote = (bar, barsByTime) => {
  const lastBar = barsByTime.get(bar.time - 15 * MINUTE);
  const isFlat = bar.open === bar.high && bar.open === bar.low && bar.open === bar.close;
  const isLast = [15, 30, 45].every((minutes) => !barsByTime.has(bar.time + minutes * MINUTE));
  const isHeld = lastBar && bar.close <= lastBar.high && bar.close >= lastBar.low;
  return isFlat && bar.volume === 0 && isLast && isHeld
    ? { bar, newBars: [lastBar] }
    : { bar, reason: 'is not a closing quote that the bar of 16:00 holds' };
};

/**
 * An old bar is covered when every 5m row of its time lies in a stored new bar that is made of these rows, and the
 * rows leave nothing of it out: they give the same old bar, or there is one for each of its five minutes and its
 * range stays within the new bars. That second kind was stored before its time was over.
 */
const verifyOldBar = (series, bar, barsByTime, rows) => {
  const end = bar.time + series.width * MINUTE;
  const ownRows = rows.filter(({ time }) => time >= bar.time && time < end);
  const newTimes = [...new Set(ownRows.map(({ time }) => locateNewBar(series, time).start))];
  const absent = newTimes.find((time) => !barsByTime.has(time));
  if (absent) return { bar, reason: `has no new bar at ${newYorkTime.format(absent)} yet` };

  const sessionStart = bar.time + Math.max(0, series.opens[0] - minuteOfDay(bar.time)) * MINUTE;
  const slotCount = (end - sessionStart) / SLOT;
  if (ownRows.length < slotCount && !isSameBar(foldRows(ownRows, bar.time, end), bar)) {
    const missing = slotCount - ownRows.length;
    return {
      bar,
      reason: `is not covered: Yahoo lacks ${missing} of its ${slotCount} five-minute rows`,
    };
  }
  const newBars = newTimes.map((time) => barsByTime.get(time));
  const other = newBars.find((newBar) => {
    const { start, end: newEnd } = locateNewBar(series, newBar.time);
    return !isSameBar(foldRows(rows, start, newEnd), newBar);
  });
  if (other) {
    return {
      bar,
      reason: `lies in ${newYorkTime.format(other.time)}, which Yahoo's 5m rows make otherwise`,
    };
  }
  const isWithin =
    bar.high <= Math.max(...newBars.map(({ high }) => high)) &&
    bar.low >= Math.min(...newBars.map(({ low }) => low));
  return isWithin ? { bar, newBars } : { bar, reason: 'has a price outside its new bars' };
};

/**
 * @param bars The lake's bars of the nine series.
 * @param rowsBySymbol Yahoo's 5m rows with prices, by symbol, oldest first.
 * @returns For each series the old bars that can go with the new bars that hold them, those that cannot with the
 *   reason, and how many are older than Yahoo's rows.
 */
export const verifyOldBars = (bars, rowsBySymbol) =>
  SERIES.map((series) => {
    const own = bars.filter(
      ({ symbol, interval }) => symbol === series.symbol && interval === series.interval,
    );
    const barsByTime = new Map(own.map((bar) => [bar.time, bar]));
    const rows = rowsBySymbol[series.symbol] ?? [];
    const oldBars = own.filter(({ time }) => locateNewBar(series, time).start !== time);
    const isQuote = ({ time }) => series.symbol === '^VIX' && minuteOfDay(time) === CLOSING_QUOTE;
    const isInReach = (bar) =>
      isQuote(bar) || (rows[0]?.time ?? Infinity) < bar.time + series.width * MINUTE;
    const results = oldBars
      .filter(isInReach)
      .map((bar) =>
        isQuote(bar)
          ? verifyClosingQuote(bar, barsByTime)
          : verifyOldBar(series, bar, barsByTime, rows),
      );
    return {
      ...series,
      verified: results.filter(({ newBars }) => newBars),
      unverified: results.filter(({ reason }) => reason),
      olderCount: oldBars.length - results.length,
    };
  });

/** The list as psql reads it before the script: each old bar and its new ones, with the values compared here. */
export const renderVerifiedList = (results) => {
  const lines = results.flatMap(({ venue, symbol, interval, verified }) =>
    verified.flatMap(({ bar, newBars }) =>
      [bar, ...newBars].map(({ time, open, high, low, close }) =>
        [venue, symbol, interval, bar.time, time, open, high, low, close].join(','),
      ),
    ),
  );
  return [
    '\\set ON_ERROR_STOP on',
    'create temporary table verified_bars (venue text, symbol text, interval text, old_time bigint, time bigint,',
    '  open double precision, high double precision, low double precision, close double precision);',
    'copy verified_bars from stdin with (format csv);',
    ...lines,
    '\\.',
    '',
  ].join('\n');
};

/** Yahoo's 5m rows with prices. The quote it adds at the close is no row of its own. */
export const readChartRows = (payload) => {
  const [{ meta, timestamp, indicators }] = payload.chart.result;
  const [{ open, high, low, close }] = indicators.quote;
  const rows = timestamp.flatMap((time, index) =>
    [open, high, low, close].some((prices) => prices[index] === null)
      ? []
      : [
          {
            time: time * 1000,
            open: open[index],
            high: high[index],
            low: low[index],
            close: close[index],
          },
        ],
  );
  const last = rows.at(-1);
  const closes = [
    meta.regularMarketTime,
    ...(meta.tradingPeriods ?? []).flat().map(({ end }) => end),
  ];
  const isQuote = last && last.high === last.low && closes.includes(last.time / 1000);
  return isQuote ? rows.slice(0, -1) : rows;
};

const fetchChart = async (symbol) => {
  const now = Math.floor(Date.now() / 1000);
  const url = new URL(
    `https://query2.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}`,
  );
  url.search = new URLSearchParams({
    interval: '5m',
    period1: String(now - 60 * 86_400 + 3_600),
    period2: String(now),
    includePrePost: 'false',
  }).toString();
  const response = await fetch(url, {
    headers: { 'User-Agent': 'Mozilla/5.0' },
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) throw new Error(`Yahoo answered ${response.status} for ${symbol}.`);
  return response.json();
};

/** The nine series by primary key, one after the other. ^VIX's in full, because its closing quotes are older. */
const LAKE_QUERY = `\\set ON_ERROR_STOP on
set default_transaction_read_only = on;
set statement_timeout = '15s';
set extra_float_digits = 3;
copy (
  select bar.venue, bar.symbol, bar.interval, bar.time, bar.open, bar.high, bar.low, bar.close, bar.volume
    from (values ${SERIES.map(
      ({ venue, symbol, interval }) =>
        `('${venue}', '${symbol}', '${interval}', interval '${symbol === '^VIX' ? '10 years' : '61 days'}')`,
    ).join(', ')}) as series (venue, symbol, interval, reach)
   cross join lateral (
     select * from public.market_candles
      where venue = series.venue and symbol = series.symbol and interval = series.interval
        and time >= (extract(epoch from now() - series.reach) * 1000)::bigint
   ) as bar
   order by 1, 2, 3, 4
) to stdout with (format csv);
`;

const readLake = () =>
  execFileSync(
    'ssh',
    ['procharts', 'docker exec -i supabase-db psql -X -U postgres -d postgres -q -f -'],
    { input: LAKE_QUERY, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 },
  );

export const parseBars = (csv) =>
  csv
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      const [venue, symbol, interval, ...values] = line.split(',');
      const [time, open, high, low, close, volume] = values.map(Number);
      return { venue, symbol, interval, time, open, high, low, close, volume };
    });

const main = async () => {
  const options = new Map(
    process.argv.slice(2).map((argument) => {
      const match = /^(--bars|--charts)=(.+)$/.exec(argument);
      if (!match) throw new Error(`Unknown option: ${argument}`);
      return [match[1], match[2]];
    }),
  );
  const bars = parseBars(
    options.has('--bars') ? readFileSync(options.get('--bars'), 'utf8') : readLake(),
  );
  const symbols = [...new Set(SERIES.map(({ symbol }) => symbol))];
  const charts = options.has('--charts')
    ? JSON.parse(readFileSync(options.get('--charts'), 'utf8'))
    : Object.fromEntries(
        await Promise.all(symbols.map(async (symbol) => [symbol, await fetchChart(symbol)])),
      );
  const results = verifyOldBars(
    bars,
    Object.fromEntries(symbols.map((symbol) => [symbol, readChartRows(charts[symbol])])),
  );
  for (const { symbol, interval, verified, unverified, olderCount } of results) {
    const older = olderCount > 0 ? `, ${olderCount} older than Yahoo's 5m rows` : '';
    console.error(
      `${symbol} ${interval}: ${verified.length} verified, ${unverified.length} not${older}`,
    );
    for (const { bar, reason } of unverified.slice(0, LISTED_REASONS)) {
      console.error(`  ${newYorkTime.format(bar.time)} ${reason}`);
    }
    if (unverified.length > LISTED_REASONS)
      console.error(`  and ${unverified.length - LISTED_REASONS} more`);
  }
  console.error(
    `${results.reduce((sum, { verified }) => sum + verified.length, 0)} old bars can go.`,
  );
  process.stdout.write(renderVerifiedList(results));
};

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) await main();
