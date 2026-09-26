import type { DbQueryExecutor } from './db.ts';
import { canonicalPeriodOpen } from './intervals.ts';
import type { CandleTuple } from './types.ts';
import { YAHOO_SYMBOL_PATTERN } from './upstream/stocks.ts';

/**
 * Market breadth: the share of an index's constituents trading above their own simple moving
 * average, the series TradingView lists as INDEX:S5FI and its siblings.
 *
 * "Above the N-day average" compares a price with an SMA that includes that price, and
 *   p > (s + p) / N  <=>  p > s / (N - 1)
 * where `s` is the sum of the N - 1 closes before the session. So every price in a session is
 * judged against one threshold, the mean of the prior N - 1 closes, and the four OHLC readings
 * are the share of constituents whose open, high, low and close cleared it. The high and low
 * are therefore the share that traded above the average at some point in the session and the
 * share that stayed above it throughout, which bound the intraday reading.
 */

/** The averages TradingView publishes breadth for: FD, TW, FI, OH, OF and TH. */
export const BREADTH_PERIODS = [5, 20, 50, 100, 150, 200] as const;
export type BreadthPeriod = (typeof BREADTH_PERIODS)[number];

/** Breadth is built from daily closes, so it exists at daily and coarser intervals only. */
export const BREADTH_INTERVALS = ['1d', '1w', '1M'] as const;
export type BreadthInterval = (typeof BREADTH_INTERVALS)[number];

export const BREADTH_MAX_BODY_BYTES = 64 * 1024;
/** Room for a Russell 3000 universe; the families charted today are 15 to 600 names. */
export const BREADTH_MAX_SYMBOLS = 3_000;
export const BREADTH_MAX_BARS = 1_000;
export const BREADTH_MAX_IN_FLIGHT = 2;

/** Sessions one bar spans, used only to size the per-symbol lookback. */
const SESSIONS_PER_BAR: Record<BreadthInterval, number> = { '1d': 1, '1w': 5, '1M': 23 };
/** About ten years of sessions: the most daily rows one request reads per constituent. */
const MAX_LOOKBACK_SESSIONS = 2_600;
/**
 * Sessions read beyond the ones returned. They give the oldest returned session a coverage
 * reference, and let a constituent with a missing day still carry a full average there.
 */
const EXTRA_SESSIONS = 20;

/** A session is kept when it covers this share of the best-covered of the previous sessions. */
export const BREADTH_COVERAGE_RATIO = 0.95;
export const BREADTH_COVERAGE_WINDOW = 20;
/** And when at least this share of the requested constituents has a full average there. */
export const BREADTH_CONSTITUENT_RATIO = 0.5;

export class BreadthValidationError extends Error {}

export interface BreadthRequest {
  symbols: string[];
  period: BreadthPeriod;
  interval: BreadthInterval;
  limit: number;
  endTime: number;
}

/** Constituents counted in one daily session, and how many cleared the average at each price. */
export interface BreadthSession {
  time: number;
  counted: number;
  aboveOpen: number;
  aboveHigh: number;
  aboveLow: number;
  aboveClose: number;
}

export interface BreadthPayload {
  candles: CandleTuple[];
  /** Constituents asked for. */
  requested: number;
  /** Constituents behind the newest returned session, or null when none was returned. */
  counted: number | null;
}

const BREADTH_REQUEST_FIELDS = new Set(['symbols', 'period', 'interval', 'limit', 'endTime']);
const TIME_PATTERN = /^\d{10,16}$/;

const isBreadthPeriod = (value: unknown): value is BreadthPeriod =>
  (BREADTH_PERIODS as readonly unknown[]).includes(value);

const isBreadthInterval = (value: unknown): value is BreadthInterval =>
  (BREADTH_INTERVALS as readonly unknown[]).includes(value);

export const parseBreadthRequest = (value: unknown): BreadthRequest => {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new BreadthValidationError('Expected a JSON object.');
  }
  const body = value as Record<string, unknown>;
  const unknownField = Object.keys(body).find((field) => !BREADTH_REQUEST_FIELDS.has(field));
  if (unknownField) throw new BreadthValidationError(`Unknown field: ${unknownField}.`);

  if (!isBreadthPeriod(body.period)) {
    throw new BreadthValidationError(`period must be one of ${BREADTH_PERIODS.join(', ')}.`);
  }
  if (!isBreadthInterval(body.interval)) {
    throw new BreadthValidationError(`interval must be one of ${BREADTH_INTERVALS.join(', ')}.`);
  }
  if (!Array.isArray(body.symbols)) throw new BreadthValidationError('symbols must be an array.');
  if (body.symbols.length < 1 || body.symbols.length > BREADTH_MAX_SYMBOLS) {
    throw new BreadthValidationError(
      `symbols must contain 1 to ${BREADTH_MAX_SYMBOLS.toLocaleString('en-US')} symbols.`,
    );
  }
  const symbols = new Set<string>();
  for (const rawSymbol of body.symbols) {
    if (typeof rawSymbol !== 'string') {
      throw new BreadthValidationError('Every symbol must be a string.');
    }
    const symbol = rawSymbol.trim().toUpperCase();
    if (!YAHOO_SYMBOL_PATTERN.test(symbol)) {
      throw new BreadthValidationError(`Invalid symbol "${symbol}".`);
    }
    symbols.add(symbol);
  }
  if (
    !Number.isSafeInteger(body.limit) ||
    (body.limit as number) < 1 ||
    (body.limit as number) > BREADTH_MAX_BARS
  ) {
    throw new BreadthValidationError(`limit must be an integer from 1 to ${BREADTH_MAX_BARS}.`);
  }
  if (!Number.isSafeInteger(body.endTime) || !TIME_PATTERN.test(String(body.endTime))) {
    throw new BreadthValidationError('Invalid endTime.');
  }

  return {
    symbols: [...symbols],
    period: body.period,
    interval: body.interval,
    limit: body.limit as number,
    endTime: body.endTime as number,
  };
};

/**
 * Daily rows read per constituent: the sessions the bars span, one extra weekly or monthly
 * bucket (the oldest one read is usually cut short and is dropped), the extra sessions, and the
 * N - 1 closes before the first counted session.
 */
export const breadthLookbackSessions = ({ period, interval, limit }: BreadthRequest): number => {
  const bucketSessions = SESSIONS_PER_BAR[interval];
  const bucketsRead = interval === '1d' ? limit : limit + 1;
  return (
    Math.min(MAX_LOOKBACK_SESSIONS, bucketsRead * bucketSessions) + EXTRA_SESSIONS + period - 1
  );
};

/**
 * One row per daily session: how many constituents carry a full N - 1 close history before it,
 * and how many of those opened, traded, bottomed and closed above its mean.
 *
 * Each constituent contributes its latest `lookback` daily rows at or before `endTime` through
 * the primary key, so the read is bounded by symbols x lookback whatever the history depth.
 *
 * The prior mean is a difference of running sums rather than `avg() over (rows between ...)`:
 * float8 `avg` has no inverse transition, so a sliding frame re-adds every row of the window and
 * a 200-day read over 600 constituents took 25s instead of 4s.
 */
export const selectBreadthSessions = async (
  db: DbQueryExecutor,
  request: BreadthRequest,
): Promise<BreadthSession[]> => {
  const priorSessions = request.period - 1;
  const result = await db.query(
    `with requested as (
       select symbol from unnest($1::text[]) as symbols(symbol)
     ), sessions as (
       select requested.symbol, candle.time, candle.open, candle.high, candle.low, candle.close
         from requested
         cross join lateral (
           select candle.time, candle.open, candle.high, candle.low, candle.close
             from public.market_candles as candle
            where candle.venue = 'stocks' and candle.symbol = requested.symbol
              and candle.interval = '1d' and candle.time <= $2
            order by candle.time desc
            limit $3
         ) as candle
     ), running as (
       select symbol, time, open, high, low, close,
              sum(close) over series as running_sum,
              row_number() over series as ordinal
         from sessions
       window series as (partition by symbol order by time rows unbounded preceding)
     ), averaged as (
       select time, open, high, low, close, ordinal,
              (lag(running_sum, 1) over series - coalesce(lag(running_sum, $4 + 1) over series, 0))
                / $4 as prior_mean
         from running
       window series as (partition by symbol order by time)
     )
     select time,
            count(*)::int as counted,
            count(*) filter (where open > prior_mean)::int as above_open,
            count(*) filter (where high > prior_mean)::int as above_high,
            count(*) filter (where low > prior_mean)::int as above_low,
            count(*) filter (where close > prior_mean)::int as above_close
       from averaged
      where ordinal > $4
      group by time
      order by time`,
    [request.symbols, request.endTime, breadthLookbackSessions(request), priorSessions],
  );
  return (
    result.rows as Array<{
      time: number | string;
      counted: number;
      above_open: number;
      above_high: number;
      above_low: number;
      above_close: number;
    }>
  ).map((row) => ({
    time: Number(row.time),
    counted: row.counted,
    aboveOpen: row.above_open,
    aboveHigh: row.above_high,
    aboveLow: row.above_low,
    aboveClose: row.above_close,
  }));
};

/**
 * Drop sessions too thinly covered to stand for the index.
 *
 * The newest session is the usual casualty: until every constituent's tail is stored, a count
 * over the few that are would be a different sample, not an early reading. So a session must
 * cover `BREADTH_COVERAGE_RATIO` of the best-covered of the previous `BREADTH_COVERAGE_WINDOW`
 * sessions. Below 20 constituents that means every one: one missing Dow Utilities name moves the
 * reading 6.7 points. The floor on requested constituents drops early history, where only a
 * handful of today's members had listed yet.
 */
export const selectCoveredSessions = (
  sessions: readonly BreadthSession[],
  requested: number,
): BreadthSession[] => {
  const floor = Math.ceil(requested * BREADTH_CONSTITUENT_RATIO);
  return sessions.filter((session, index) => {
    if (session.counted < floor) return false;
    let reference = 0;
    for (let prior = Math.max(0, index - BREADTH_COVERAGE_WINDOW); prior < index; prior += 1) {
      reference = Math.max(reference, sessions[prior]!.counted);
    }
    return session.counted >= reference * BREADTH_COVERAGE_RATIO;
  });
};

const percent = (above: number, counted: number): number =>
  Math.round((above / counted) * 10_000) / 100;

const toTuple = (session: BreadthSession): CandleTuple => [
  session.time,
  percent(session.aboveOpen, session.counted),
  percent(session.aboveHigh, session.counted),
  percent(session.aboveLow, session.counted),
  percent(session.aboveClose, session.counted),
  0,
];

/**
 * Daily breadth rolled up to weeks or months the way any OHLC series is: first open, highest
 * high, lowest low, last close. Weeks start on Monday and months on the first, and each bar is
 * keyed to its first session.
 */
export const aggregateBreadthCandles = (
  daily: readonly CandleTuple[],
  interval: '1w' | '1M',
): CandleTuple[] => {
  const bars: CandleTuple[] = [];
  let bucket: number | null = null;
  for (const [time, open, high, low, close] of daily) {
    const period = canonicalPeriodOpen(time, interval);
    const current = bars.at(-1);
    if (current && period === bucket) {
      current[2] = Math.max(current[2], high);
      current[3] = Math.min(current[3], low);
      current[4] = close;
      continue;
    }
    bucket = period;
    bars.push([time, open, high, low, close, 0]);
  }
  return bars;
};

export const readBreadthPayload = async (
  db: DbQueryExecutor,
  request: BreadthRequest,
): Promise<BreadthPayload> => {
  const sessions = selectCoveredSessions(
    await selectBreadthSessions(db, request),
    request.symbols.length,
  );
  const daily = sessions.map(toTuple);
  // The oldest bucket read is cut at the lookback edge, so its open would be a mid-period one.
  const candles =
    request.interval === '1d' ? daily : aggregateBreadthCandles(daily, request.interval).slice(1);
  return {
    candles: candles.slice(-request.limit),
    requested: request.symbols.length,
    counted: sessions.at(-1)?.counted ?? null,
  };
};
