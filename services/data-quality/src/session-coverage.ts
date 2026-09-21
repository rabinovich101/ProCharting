import type { Db } from '../../market-data/src/db.ts';

/**
 * Finding gap suspects without asking a provider.
 *
 * Every audit costs a provider round trip, so the sweep's cost follows the size of the market
 * rather than the number of defects: at 13,012 symbols across eleven intervals a tail pass needs
 * more than a day, whatever `DATA_QUALITY_RECHECK_MS` says. The lake already knows where to look.
 * If most symbols on a venue hold a bar at some time and one does not, that one is worth asking
 * about first.
 *
 * This is a *candidate filter*, never a verdict. It cannot prove a gap and it never reports one:
 * a suspect series is pulled forward in the ordinary queue and the provider decides, exactly as
 * before. That is the whole reason it is safe to derive a calendar this way — the existing rule
 * that absence is not evidence survives intact, because nothing here writes an outcome.
 */

/** A time is a session only if this many symbols share it, whatever the venue's peak looks like. */
const MIN_SESSION_SYMBOLS = 3;

/**
 * Share of the window's busiest time a session has to match.
 *
 * Low enough that a quiet session or a half-day still counts, high enough that a handful of
 * symbols reporting an off-hours print does not become an expected bar for the whole venue.
 */
const SESSION_PEAK_FRACTION = 0.5;

export interface SessionCensusOptions {
  /**
   * How many of the most recent distinct bar times to census.
   *
   * This is the cost knob. The candidate pass probes once per symbol per expected time, so the
   * work is roughly `series x recentTimes` index lookups: on `1d` thirty-two times is about six
   * weeks of sessions, and on `1m` it is half an hour. Widening it to chase older gaps multiplies
   * that probe count on every interval at once.
   */
  recentTimes?: number;
  signal?: AbortSignal;
}

export interface GapCandidate {
  symbol: string;
  missing: number;
  oldestMissing: number;
}

export interface GapCandidateOptions {
  minSessionSymbols?: number;
  peakFraction?: number;
  limit?: number;
  signal?: AbortSignal;
}

/**
 * Records how many symbols hold a bar at each of the most recent times on one venue and interval.
 *
 * Bounded by time count rather than wall clock: an eight-day window is six bars on `1d` and eleven
 * thousand on `1m`, and only the count keeps the probe below the same ceiling on both.
 */
export const refreshSessionCensus = async (
  db: Db,
  venue: string,
  interval: string,
  options: SessionCensusOptions = {},
): Promise<number> => {
  options.signal?.throwIfAborted();
  const recentTimes = Math.max(1, Math.min(512, Math.floor(options.recentTimes ?? 32)));
  const result = await db.query(
    `with recent as (
       select distinct time from public.market_candles
       where venue = $1 and interval = $2 order by time desc limit $3
     ), census as (
       select candle.venue, candle.interval, candle.time,
              count(distinct candle.symbol)::int as symbols
       from public.market_candles candle join recent on recent.time = candle.time
       where candle.venue = $1 and candle.interval = $2
       group by candle.venue, candle.interval, candle.time
     )
     insert into public.market_sessions (venue, interval, time, symbols)
     select venue, interval, time, symbols from census
     on conflict (venue, interval, time) do update
       set symbols = excluded.symbols, observed_at = clock_timestamp()`,
    [venue, interval, recentTimes],
  );
  return result.rowCount ?? 0;
};

/**
 * Series missing a bar at a time their own venue clearly traded.
 *
 * Bounded to each series' recorded coverage, so a late listing, a delisting and a symbol the lake
 * only partly holds are absences rather than gaps — the case a naive calendar grid gets wrong, and
 * the reason `market_ingestion_state` is joined instead of scanning every symbol against every
 * session.
 */
export const selectSessionGapCandidates = async (
  db: Db,
  venue: string,
  interval: string,
  options: GapCandidateOptions = {},
): Promise<GapCandidate[]> => {
  options.signal?.throwIfAborted();
  const result = await db.query<{ symbol: string; missing: string; oldest_missing: string }>(
    `with peak as (
       select max(symbols) as symbols from public.market_sessions
       where venue = $1 and interval = $2
     ), expected as (
       select session.time from public.market_sessions session, peak
       where session.venue = $1 and session.interval = $2
         and session.symbols >= greatest($3::int, ceil(peak.symbols * $4::double precision)::int)
     )
     select state.symbol, count(*)::text as missing, min(expected.time)::text as oldest_missing
     from public.market_ingestion_state state
     join expected on expected.time between state.oldest_time and state.newest_time
     left join public.market_candles candle
       on candle.venue = state.venue and candle.symbol = state.symbol
       and candle.interval = state.interval and candle.time = expected.time
     where state.venue = $1 and state.interval = $2 and candle.time is null
     group by state.symbol order by count(*) desc, state.symbol limit $5`,
    [
      venue,
      interval,
      options.minSessionSymbols ?? MIN_SESSION_SYMBOLS,
      options.peakFraction ?? SESSION_PEAK_FRACTION,
      Math.max(1, Math.min(5_000, Math.floor(options.limit ?? 500))),
    ],
  );
  return result.rows.map((row) => ({
    symbol: row.symbol,
    missing: Number(row.missing),
    oldestMissing: Number(row.oldest_missing),
  }));
};

/**
 * Pulls suspect series forward in the ordinary tail queue.
 *
 * Deliberately the same `priority_until` lane live charts use, and deliberately nothing more: the
 * audit still runs in full and the provider still decides. A series with no local suspicion is not
 * deferred — dropping it out of the rotation would trade a slow sweep for an unverified one, and
 * the census cannot see a gap the whole venue shares.
 */
export const prioritizeGapCandidates = async (
  db: Db,
  venue: string,
  interval: string,
  symbols: readonly string[],
  priorityMs: number,
): Promise<number> => {
  if (symbols.length === 0) return 0;
  const result = await db.query(
    `update public.data_quality_jobs job
       set priority_until = greatest(coalesce(job.priority_until, now()),
             now() + $4::double precision * interval '1 millisecond'),
           next_check_at = least(job.next_check_at, now())
     where job.mode = 'tail' and job.venue = $1 and job.interval = $2
       and job.symbol = any($3::text[])
       -- A series already failing keeps its backoff: local suspicion is not new information about
       -- a provider that is down, and re-queueing it would spend the priority lane on retries.
       and job.attempts = 0`,
    [venue, interval, [...symbols], priorityMs],
  );
  return result.rowCount ?? 0;
};
