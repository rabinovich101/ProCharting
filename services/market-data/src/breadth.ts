import { createHash } from 'node:crypto';
import type { DbQueryExecutor } from './db.ts';
import { canonicalPeriodOpen } from './intervals.ts';
import type { CandleTuple } from './types.ts';
import { YAHOO_SYMBOL_PATTERN } from './upstream/stocks.ts';

/**
 * Market breadth: the share of an index's constituents trading above their own simple moving
 * average, the series TradingView lists as INDEX:S5FI and its siblings.
 *
 * "Above the N-day average" compares a price with an SMA that includes that price, and
 *   p > (s + p) / N  <=>  p * (N - 1) > s
 * where `s` is the sum of the N - 1 closes before the session. So every price in a session is
 * judged against one threshold, the mean of the prior N - 1 closes, and the four OHLC readings
 * are the share of constituents whose open, high, low and close cleared it. The high and low
 * are therefore the share that traded above the average at some point in the session and the
 * share that stayed above it throughout, which bound the intraday reading.
 *
 * `s` is exact. Each close is cast to `numeric` (rounded to 15 significant digits, the same way
 * on every read), the casts are summed exactly, and only the window difference is cast back to
 * float8. A float8 running sum carries the rounding of every row since the read started, so at an
 * exact tie the answer would depend on how far back the read began. With the exact sum a
 * member's flags at a session depend only on its prior closes, which is what lets a stored full
 * build, a tail pass from any session and the live read agree.
 *
 * The product `p * (N - 1)` is rounded the same way near a tie: it is the float8 of the price's
 * `numeric` cast times N - 1, so a price equal to the prior mean compares equal to `s` and is not
 * above it at every N. A float8 product lands an ulp off that value unless N - 1 is a power of
 * two. The exact product on every row makes the kernel about three times slower, so it is used
 * only when the float8 product is within `BREADTH_NEAR_TIE` of `s`; outside that band both give
 * the same answer.
 */

/** The averages TradingView publishes breadth for: FD, TW, FI, OH, OF and TH. */
export const BREADTH_PERIODS = [5, 20, 50, 100, 150, 200] as const;
export type BreadthPeriod = (typeof BREADTH_PERIODS)[number];

/** Breadth is built from daily closes, so it exists at daily and coarser intervals only. */
export const BREADTH_INTERVALS = ['1d', '1w', '1M'] as const;
export type BreadthInterval = (typeof BREADTH_INTERVALS)[number];

export const BREADTH_MAX_BODY_BYTES = 64 * 1024;
/** A universe request may carry the whole US common-stock list as its membership update. */
export const BREADTH_UNIVERSE_MAX_BODY_BYTES = 128 * 1024;
/** The cap on a request without a universe: room for a Russell 3000 list. */
export const BREADTH_MAX_SYMBOLS = 3_000;
/**
 * The most daily rows an unbuilt universe's live read may take: names x `breadthLookbackSessions`.
 * The S&P 500's 1D read (503 x 369 rows) took 17-19 s, so a larger read could not finish inside
 * `BREADTH_LIVE_READ_TIMEOUT_MS` and waits for the universe's first build instead.
 */
export const BREADTH_UNBUILT_LIVE_MAX_ROWS = 200_000;
/** The most names a stored universe holds (`market_breadth_universes_members`). */
export const BREADTH_UNIVERSE_MAX_SYMBOLS = 8_000;
export const BREADTH_MAX_BARS = 1_000;
export const BREADTH_MAX_IN_FLIGHT = 2;
/**
 * A live read still running after this is cancelled. The app stops waiting at 25 s, and a read
 * nobody waits for would keep its in-flight slot and its pool connection until it ended.
 */
export const BREADTH_LIVE_READ_TIMEOUT_MS = 20_000;

/** Sessions one bar spans, used only to size the per-symbol lookback. */
const SESSIONS_PER_BAR: Record<BreadthInterval, number> = { '1d': 1, '1w': 5, '1M': 23 };
/** About ten years of sessions: the most daily rows one request reads per constituent. */
const MAX_LOOKBACK_SESSIONS = 2_600;
/**
 * Sessions read beyond the ones returned. They give the oldest returned session a coverage
 * reference, and let a constituent with a missing day still carry a full average there.
 */
const EXTRA_SESSIONS = 20;
/**
 * Closes a range pass reads before its first session for each member. A member's flags depend on
 * at most this many prior closes, so a pass that starts mid-history equals a full build as long as
 * no period and no universe's history rule asks for more.
 */
const BREADTH_PRIOR_ROWS = 199;
const LONGEST_PERIOD = Math.max(...BREADTH_PERIODS);
/**
 * The relative gap between `p * (N - 1)` and `s` below which the kernel compares exact values.
 * The float8 product and the price's 15-digit cast differ by under 1e-14 relative, far inside it.
 */
const BREADTH_NEAR_TIE = 1e-9;

/** A session is kept when it covers this share of the best-covered of the previous sessions. */
export const BREADTH_COVERAGE_RATIO = 0.95;
export const BREADTH_COVERAGE_WINDOW = 20;
/** And when at least this share of the requested constituents has a full average there. */
export const BREADTH_CONSTITUENT_RATIO = 0.5;

/**
 * A pushed list smaller than this share of the stored one is ignored. A screen that returns a
 * truncated page would otherwise rebuild a universe from a fraction of its members.
 */
export const BREADTH_MEMBERSHIP_MIN_RATIO = 0.9;

export interface BreadthUniverseRules {
  /**
   * Stored daily rows a member needs before a session to be counted there, on top of the
   * average's own N - 1. It keeps just-listed names out of a broad market count.
   */
  minPriorRows: number;
  /** When a changed list is adopted: at any hour, or only in the worker's night window. */
  rebuildWindow: 'any' | 'night';
}

const INDEX_UNIVERSE: BreadthUniverseRules = { minPriorRows: 0, rebuildWindow: 'any' };

/**
 * The universes the lake stores breadth for, keyed by the app's universe id. This is also the
 * allowlist: `?universe=` accepts only these ids, and the worker builds only these rows.
 */
export const BREADTH_UNIVERSES = {
  sp500: INDEX_UNIVERSE,
  sp400: INDEX_UNIVERSE,
  sp600: INDEX_UNIVERSE,
  nasdaq100: INDEX_UNIVERSE,
  sp100: INDEX_UNIVERSE,
  djia: INDEX_UNIVERSE,
  djta: INDEX_UNIVERSE,
  djua: INDEX_UNIVERSE,
  djca: INDEX_UNIVERSE,
  russell1000: INDEX_UNIVERSE,
  russell2000: INDEX_UNIVERSE,
  russell3000: INDEX_UNIVERSE,
  // Its list changes daily, so a change waits for the one night rebuild.
  'us-stocks': { minPriorRows: 125, rebuildWindow: 'night' },
} as const satisfies Record<string, BreadthUniverseRules>;

export type BreadthUniverseId = keyof typeof BREADTH_UNIVERSES;

export const isBreadthUniverseId = (value: string): value is BreadthUniverseId =>
  Object.hasOwn(BREADTH_UNIVERSES, value);

/** The kernel version. Stored sessions built by another version are rebuilt. */
export const BREADTH_ALGORITHM = 'exact-sum-v1';

/** `market_breadth_universes.algorithm` for sessions this code builds for `universe`. */
export const breadthStoredAlgorithm = (universe: BreadthUniverseId): string =>
  `${BREADTH_ALGORITHM}:min${BREADTH_UNIVERSES[universe].minPriorRows}`;

export class BreadthValidationError extends Error {}

export interface BreadthRequest {
  /** Empty when a universe request leaves the list to the lake. */
  symbols: string[];
  period: BreadthPeriod;
  interval: BreadthInterval;
  limit: number;
  endTime: number;
  /** The stored universe to read, or null for the live read of `symbols`. */
  universe: BreadthUniverseId | null;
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

/** One session's counts for one of `BREADTH_PERIODS`, as `market_breadth_sessions` stores them. */
export interface BreadthPeriodSession extends BreadthSession {
  period: BreadthPeriod;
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

/**
 * With a universe the lake holds the list, so `symbols` may be left out and, when sent, is only
 * that universe's latest membership. Without one it is the list the live read aggregates.
 */
export const parseBreadthRequest = (
  value: unknown,
  universe: BreadthUniverseId | null,
): BreadthRequest => {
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
  const rawSymbols = universe && body.symbols === undefined ? [] : body.symbols;
  if (!Array.isArray(rawSymbols)) throw new BreadthValidationError('symbols must be an array.');
  const minSymbols = universe ? 0 : 1;
  const maxSymbols = universe ? BREADTH_UNIVERSE_MAX_SYMBOLS : BREADTH_MAX_SYMBOLS;
  if (rawSymbols.length < minSymbols || rawSymbols.length > maxSymbols) {
    throw new BreadthValidationError(
      `symbols must contain ${minSymbols} to ${maxSymbols.toLocaleString('en-US')} symbols.`,
    );
  }
  const symbols = new Set<string>();
  for (const rawSymbol of rawSymbols) {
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
    universe,
  };
};

/**
 * Sessions a stored read's window holds: the sessions the bars span, one extra weekly or monthly
 * bucket (the oldest one read is usually cut short and is dropped) and the extra sessions.
 */
export const storedSessionLimit = ({
  interval,
  limit,
}: Pick<BreadthRequest, 'interval' | 'limit'>): number => {
  const bucketsRead = interval === '1d' ? limit : limit + 1;
  return Math.min(MAX_LOOKBACK_SESSIONS, bucketsRead * SESSIONS_PER_BAR[interval]) + EXTRA_SESSIONS;
};

/**
 * Daily rows the live read takes per constituent: the sessions a stored read's window holds,
 * plus the N - 1 closes before the first counted session.
 */
export const breadthLookbackSessions = (request: BreadthRequest): number =>
  storedSessionLimit(request) + request.period - 1;

const BREADTH_PRICES = ['open', 'high', 'low', 'close'] as const;

/**
 * The kernel both row sources run. `candleRows` defines a `candle_rows` CTE of
 * (symbol, time, open, high, low, close, is_target) rows; only target rows are counted, and the
 * rest only feed their prior sums. A row counts for period N once its member has at least
 * `greatest(N - 1, minPriorRows)` rows before it in the read.
 *
 * The prior sum is a difference of one running sum rather than a sliding
 * `sum() over (rows between ...)` per period: one sort and one running sum serve every period,
 * each as a pair of lags. The periods interpolated here are `BREADTH_PERIODS` members.
 */
const breadthCountsSql = (
  candleRows: string,
  periods: readonly BreadthPeriod[],
  minPriorRows: string,
): string => {
  const eligible = (period: number): string =>
    `prior_rows >= greatest(${period - 1}, ${minPriorRows})`;
  const priorSums = periods.map(
    (period) =>
      `(lag(through, 1) over series - coalesce(lag(through, ${period}) over series, 0))::float8 as prior_sum_${period}`,
  );
  const above = (price: string, period: number): string => {
    const product = `${price} * ${period - 1}`;
    const priorSum = `prior_sum_${period}`;
    return `case when abs(${product} - ${priorSum}) > ${BREADTH_NEAR_TIE} * abs(${priorSum})
                 then ${product} > ${priorSum}
                 else (${price}::numeric * ${period - 1})::float8 > ${priorSum} end`;
  };
  const counts = periods.flatMap((period) => [
    `count(*) filter (where ${eligible(period)})::int as counted_${period}`,
    ...BREADTH_PRICES.map(
      (price) =>
        `count(*) filter (where ${eligible(period)} and ${above(price, period)})::int as above_${price}_${period}`,
    ),
  ]);
  return `with ${candleRows},
     running as (
       select symbol, time, is_target, open, high, low, close,
              row_number() over series - 1 as prior_rows,
              sum(close::numeric) over series as through
         from candle_rows
       window series as (partition by symbol order by time rows unbounded preceding)
     ), lagged as (
       select time, is_target, prior_rows, open, high, low, close,
              ${priorSums.join(',\n              ')}
         from running
       window series as (partition by symbol order by time)
     )
     select time,
            ${counts.join(',\n            ')}
       from lagged
      where is_target and ${eligible(Math.min(...periods))}
      group by time
      order by time`;
};

type BreadthCountRow = Record<string, number | string | null>;

/** One period's sessions from a kernel result, less those no member qualified for. */
const toBreadthSessions = (
  rows: readonly BreadthCountRow[],
  period: BreadthPeriod,
): BreadthSession[] =>
  rows
    .filter((row) => Number(row[`counted_${period}`]) > 0)
    .map((row) => ({
      time: Number(row.time),
      counted: Number(row[`counted_${period}`]),
      aboveOpen: Number(row[`above_open_${period}`]),
      aboveHigh: Number(row[`above_high_${period}`]),
      aboveLow: Number(row[`above_low_${period}`]),
      aboveClose: Number(row[`above_close_${period}`]),
    }));

/**
 * One row per daily session: how many constituents carry a full N - 1 close history before it,
 * and how many of those opened, traded, bottomed and closed above its mean.
 *
 * Each constituent contributes its latest `lookback` daily rows at or before `endTime` through
 * the primary key, so the read is bounded by symbols x lookback whatever the history depth.
 */
export const selectBreadthSessions = async (
  db: DbQueryExecutor,
  request: BreadthRequest,
): Promise<BreadthSession[]> => {
  const result = await db.query(
    breadthCountsSql(
      `candle_rows as (
         select requested.symbol, candle.time, candle.open, candle.high, candle.low, candle.close,
                true as is_target
           from unnest($1::text[]) as requested(symbol)
           cross join lateral (
             select candle.time, candle.open, candle.high, candle.low, candle.close
               from public.market_candles as candle
              where candle.venue = 'stocks' and candle.symbol = requested.symbol
                and candle.interval = '1d' and candle.time <= $2
              order by candle.time desc
              limit $3
           ) as candle
       )`,
      [request.period],
      '0',
    ),
    [request.symbols, request.endTime, breadthLookbackSessions(request)],
  );
  return toBreadthSessions(result.rows as BreadthCountRow[], request.period);
};

/**
 * Every period's counts for the sessions at or after `fromTime`, over `symbols`: the row source
 * the breadth worker builds and tail-updates stored sessions from, and the verify tool diffs them
 * against. A full build passes `Number.MIN_SAFE_INTEGER`.
 *
 * A member contributes every daily row from `fromTime` on, plus the `BREADTH_PRIOR_ROWS` rows
 * before it when it has any row in range. Counts are additive over members, so a caller may run
 * the members in chunks and add the results with `addBreadthSessionCounts`.
 *
 * @throws RangeError when `minPriorRows` would need more prior rows than a pass reads, which
 *   would make a tail pass disagree with a full build.
 */
export const selectBreadthSessionCounts = async (
  db: DbQueryExecutor,
  symbols: readonly string[],
  fromTime: number,
  minPriorRows: number,
): Promise<BreadthPeriodSession[]> => {
  if (
    !Number.isSafeInteger(minPriorRows) ||
    minPriorRows < 0 ||
    Math.max(LONGEST_PERIOD - 1, minPriorRows) > BREADTH_PRIOR_ROWS
  ) {
    throw new RangeError(`minPriorRows must be an integer from 0 to ${BREADTH_PRIOR_ROWS}.`);
  }
  if (!Number.isSafeInteger(fromTime)) throw new RangeError('fromTime must be a safe integer.');
  if (symbols.length === 0) return [];

  const result = await db.query(
    breadthCountsSql(
      `member as (
         select unnest($1::text[]) as symbol
       ), target as (
         select member.symbol, candle.time, candle.open, candle.high, candle.low, candle.close,
                true as is_target
           from member
           cross join lateral (
             select candle.time, candle.open, candle.high, candle.low, candle.close
               from public.market_candles as candle
              where candle.venue = 'stocks' and candle.symbol = member.symbol
                and candle.interval = '1d' and candle.time >= $2::bigint
           ) as candle
       ), prior as (
         -- Only members with a row in range need history, and only as much as a flag can use.
         select listed.symbol, candle.time, candle.open, candle.high, candle.low, candle.close,
                false as is_target
           from (select distinct symbol from target) as listed
           cross join lateral (
             select candle.time, candle.open, candle.high, candle.low, candle.close
               from public.market_candles as candle
              where candle.venue = 'stocks' and candle.symbol = listed.symbol
                and candle.interval = '1d' and candle.time < $2::bigint
              order by candle.time desc
              limit ${BREADTH_PRIOR_ROWS}
           ) as candle
       ), candle_rows as (
         select * from target union all select * from prior
       )`,
      BREADTH_PERIODS,
      '$3::int',
    ),
    [symbols, fromTime, minPriorRows],
  );
  const rows = result.rows as BreadthCountRow[];
  return BREADTH_PERIODS.flatMap((period) =>
    toBreadthSessions(rows, period).map((session) => ({ period, ...session })),
  );
};

/** Adds one chunk's counts into `totals`, keyed `period:time`. */
export const addBreadthSessionCounts = (
  totals: Map<string, BreadthPeriodSession>,
  counts: readonly BreadthPeriodSession[],
): void => {
  for (const count of counts) {
    const key = `${count.period}:${count.time}`;
    const total = totals.get(key);
    if (!total) {
      totals.set(key, { ...count });
      continue;
    }
    total.counted += count.counted;
    total.aboveOpen += count.aboveOpen;
    total.aboveHigh += count.aboveHigh;
    total.aboveLow += count.aboveLow;
    total.aboveClose += count.aboveClose;
  }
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

/**
 * The response for oldest-first daily `sessions` over `requested` constituents, whether they came
 * from the live read or from storage.
 */
export const buildBreadthPayload = (
  sessions: readonly BreadthSession[],
  requested: number,
  request: Pick<BreadthRequest, 'interval' | 'limit'>,
): BreadthPayload => {
  const covered = selectCoveredSessions(sessions, requested);
  const daily = covered.map(toTuple);
  // The oldest bucket read is cut at the lookback edge, so its open would be a mid-period one.
  const candles =
    request.interval === '1d' ? daily : aggregateBreadthCandles(daily, request.interval).slice(1);
  return {
    candles: candles.slice(-request.limit),
    requested,
    counted: covered.at(-1)?.counted ?? null,
  };
};

export const readBreadthPayload = async (
  db: DbQueryExecutor,
  request: BreadthRequest,
): Promise<BreadthPayload> =>
  buildBreadthPayload(await selectBreadthSessions(db, request), request.symbols.length, request);

/** A universe's stored row and the sessions one request reads from it. */
export interface StoredBreadth {
  /** The size of the list the sessions were built from: `requested` in the coverage rule. */
  memberCount: number;
  /** False until the universe's first full build commits. */
  built: boolean;
  symbolsHash: string;
  pendingHash: string | null;
  /** Oldest first; empty until built. */
  sessions: BreadthSession[];
}

/**
 * The stored sessions for one request, read in the same statement as the list size, so
 * `requested` and the counts always come from one build.
 *
 * The window starts where the live read's does. That read takes each member's newest rows, so a
 * time key only some members have (a twin daily key, a stray holiday row, a session still being
 * written) makes those members reach one session less far back, while the others still reach
 * the session before the window. The live read keeps that session when the members without the
 * key pass the constituent floor there, so the key takes one of the `storedSessionLimit` places
 * only when they do not. Every stored session from the window's start on is returned, so a key
 * that takes no place still holds its position in the coverage window, as in the live read.
 * When fewer sessions take a place than the window has, it holds the newest sessions.
 *
 * @returns null when the universe has never been registered.
 */
export const readStoredBreadth = async (
  db: DbQueryExecutor,
  universe: BreadthUniverseId,
  request: BreadthRequest,
): Promise<StoredBreadth | null> => {
  const result = await db.query(
    `select universe.member_count, universe.rebuilt_at is not null as built,
            universe.symbols_hash, universe.pending_hash,
            session.time, session.counted, session.above_open, session.above_high,
            session.above_low, session.above_close
       from public.market_breadth_universes as universe
       left join lateral (
         select coalesce(
                  (select placed.time
                     from public.market_breadth_sessions as placed
                    where placed.universe = universe.universe and placed.period = $2
                      and placed.time <= $3
                      and placed.counted > universe.member_count
                                           - ceil(universe.member_count * $5::float8)
                    order by placed.time desc
                   offset $4::int - 1
                    limit 1),
                  (select placed.time
                     from public.market_breadth_sessions as placed
                    where placed.universe = universe.universe and placed.period = $2
                      and placed.time <= $3
                    order by placed.time desc
                   offset $4::int - 1
                    limit 1)) as start_time
       ) as window_start on true
       left join lateral (
         select time, counted, above_open, above_high, above_low, above_close
           from public.market_breadth_sessions
          where market_breadth_sessions.universe = universe.universe and period = $2
            and time <= $3
            and (window_start.start_time is null or time >= window_start.start_time)
       ) as session on universe.rebuilt_at is not null
      where universe.universe = $1
      order by session.time`,
    [
      universe,
      request.period,
      request.endTime,
      storedSessionLimit(request),
      BREADTH_CONSTITUENT_RATIO,
    ],
  );
  const rows = result.rows as Array<{
    member_count: number;
    built: boolean;
    symbols_hash: string;
    pending_hash: string | null;
    time: number | string | null;
    counted: number | null;
    above_open: number | null;
    above_high: number | null;
    above_low: number | null;
    above_close: number | null;
  }>;
  const universeRow = rows[0];
  if (!universeRow) return null;
  return {
    memberCount: universeRow.member_count,
    built: universeRow.built,
    symbolsHash: universeRow.symbols_hash,
    pendingHash: universeRow.pending_hash,
    sessions: rows
      .filter((row) => row.time !== null)
      .map((row) => ({
        time: Number(row.time),
        counted: Number(row.counted),
        aboveOpen: Number(row.above_open),
        aboveHigh: Number(row.above_high),
        aboveLow: Number(row.above_low),
        aboveClose: Number(row.above_close),
      })),
  };
};

/** A universe list in stored form: deduped, sorted, and hashed as `symbols_hash` is. */
export interface BreadthMembership {
  symbols: string[];
  hash: string;
}

export const toBreadthMembership = (symbols: readonly string[]): BreadthMembership => {
  const sorted = [...new Set(symbols)].sort();
  return { symbols: sorted, hash: createHash('sha256').update(sorted.join(',')).digest('hex') };
};

/**
 * What a pushed list does to a universe row:
 * - `registered`: the first list for the universe;
 * - `unchanged`: it matches the newest list the row holds, so nothing is written;
 * - `pending`: it waits in `pending_*` until the worker adopts it with a full rebuild;
 * - `reverted`: it matches the built list again, which clears the pending one;
 * - `shrink-ignored`: it is more than 10% smaller than the built list and is not stored.
 */
export type BreadthMembershipChange =
  | 'registered'
  | 'unchanged'
  | 'pending'
  | 'reverted'
  | 'shrink-ignored';

export const classifyBreadthMembership = (
  stored: Pick<StoredBreadth, 'memberCount' | 'symbolsHash' | 'pendingHash'> | null,
  membership: BreadthMembership,
): BreadthMembershipChange => {
  if (!stored) return 'registered';
  if (membership.hash === (stored.pendingHash ?? stored.symbolsHash)) return 'unchanged';
  if (membership.symbols.length < BREADTH_MEMBERSHIP_MIN_RATIO * stored.memberCount) {
    return 'shrink-ignored';
  }
  return membership.hash === stored.symbolsHash ? 'reverted' : 'pending';
};

/**
 * Registers the list the app screened for `universe`. The built list keeps serving until the
 * worker's rebuild adopts the pending one, so a list change never mixes two lists' counts.
 *
 * The statement repeats the unchanged and shrink checks against the row it locks, so a
 * concurrent push from another app pod cannot slip a stale or truncated list past them.
 */
export const recordBreadthMembership = async (
  db: DbQueryExecutor,
  universe: BreadthUniverseId,
  symbols: readonly string[],
  stored: Pick<StoredBreadth, 'memberCount' | 'symbolsHash' | 'pendingHash'> | null,
): Promise<BreadthMembershipChange> => {
  const membership = toBreadthMembership(symbols);
  const change = classifyBreadthMembership(stored, membership);
  if (change === 'unchanged') return change;
  if (change === 'shrink-ignored') {
    console.warn(
      `[market-data] breadth ${universe}: ignored a ${membership.symbols.length}-symbol list; ` +
        `the stored list has ${stored?.memberCount}.`,
    );
    return change;
  }
  await db.query(
    `insert into public.market_breadth_universes as universe
       (universe, symbols, symbols_hash, member_count)
     values ($1, $2, $3, $4)
     on conflict (universe) do update set
       pending_symbols = case when excluded.symbols_hash = universe.symbols_hash
                              then null else excluded.symbols end,
       pending_hash = case when excluded.symbols_hash = universe.symbols_hash
                           then null else excluded.symbols_hash end,
       pending_count = case when excluded.symbols_hash = universe.symbols_hash
                            then null else excluded.member_count end,
       pending_since = case when excluded.symbols_hash = universe.symbols_hash
                            then null else now() end
     where excluded.symbols_hash is distinct from
             coalesce(universe.pending_hash, universe.symbols_hash)
       and excluded.member_count >= $5::float8 * universe.member_count`,
    [
      universe,
      membership.symbols,
      membership.hash,
      membership.symbols.length,
      BREADTH_MEMBERSHIP_MIN_RATIO,
    ],
  );
  return change;
};

export interface BreadthUniverseStatus {
  universe: string;
  memberCount: number;
  pendingCount: number | null;
  pendingSince: string | null;
  algorithm: string | null;
  rebuiltAt: string | null;
  tailWrittenAt: string | null;
  changedFrom: number | null;
  claimedFrom: number | null;
  /** A change older than the tail horizon is waiting for the night rebuild. */
  historyRebuildPending: boolean;
  /** The newest stored period-50 session, the one a chart's last bar reads. */
  newestSession: { time: number; counted: number } | null;
}

export interface BreadthStatus {
  universes: BreadthUniverseStatus[];
  /** stocks/1d series with a candle change the worker has not taken yet. */
  untakenMarks: number;
  lease: { owner: string; lockedUntil: string } | null;
}

const toIsoString = (value: Date | null): string | null => value?.toISOString() ?? null;
const toTime = (value: number | string | null): number | null =>
  value === null ? null : Number(value);

/** Operator view of the stored universes and the worker's progress, for `GET /breadth/status`. */
export const readBreadthStatus = async (db: DbQueryExecutor): Promise<BreadthStatus> => {
  const universes = await db.query(
    `select universe.universe, universe.member_count, universe.pending_count,
            universe.pending_since, universe.algorithm, universe.rebuilt_at,
            universe.tail_written_at, universe.changed_from, universe.claimed_from,
            universe.history_changes > universe.history_changes_built as history_rebuild_pending,
            newest.time as newest_time, newest.counted as newest_counted
       from public.market_breadth_universes as universe
       left join lateral (
         select time, counted
           from public.market_breadth_sessions
          where market_breadth_sessions.universe = universe.universe and period = 50
          order by time desc
          limit 1
       ) as newest on true
      order by universe.universe`,
  );
  const worker = await db.query(
    `select (select count(*)::int
               from public.market_series_revisions
              where venue = 'stocks' and interval = '1d' and changed_from is not null)
              as untaken_marks,
            lease.owner, lease.locked_until
       from (select 1) as status
       left join public.market_breadth_leases as lease on lease.name = 'breadth'`,
  );
  const workerRow = worker.rows[0] as {
    untaken_marks: number;
    owner: string | null;
    locked_until: Date | null;
  };
  return {
    universes: (
      universes.rows as Array<{
        universe: string;
        member_count: number;
        pending_count: number | null;
        pending_since: Date | null;
        algorithm: string | null;
        rebuilt_at: Date | null;
        tail_written_at: Date | null;
        changed_from: number | string | null;
        claimed_from: number | string | null;
        history_rebuild_pending: boolean;
        newest_time: number | string | null;
        newest_counted: number | null;
      }>
    ).map((row) => ({
      universe: row.universe,
      memberCount: row.member_count,
      pendingCount: row.pending_count,
      pendingSince: toIsoString(row.pending_since),
      algorithm: row.algorithm,
      rebuiltAt: toIsoString(row.rebuilt_at),
      tailWrittenAt: toIsoString(row.tail_written_at),
      changedFrom: toTime(row.changed_from),
      claimedFrom: toTime(row.claimed_from),
      historyRebuildPending: row.history_rebuild_pending,
      newestSession:
        row.newest_time === null || row.newest_counted === null
          ? null
          : { time: Number(row.newest_time), counted: row.newest_counted },
    })),
    untakenMarks: workerRow.untaken_marks,
    lease:
      workerRow.owner === null || workerRow.locked_until === null
        ? null
        : { owner: workerRow.owner, lockedUntil: workerRow.locked_until.toISOString() },
  };
};
