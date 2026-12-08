import type { Db } from '../../market-data/src/db.ts';

/**
 * Finding gap suspects without asking a provider.
 *
 * Every audit costs a provider round trip, so the sweep's cost follows the size of the market
 * rather than the number of defects: at 13,012 symbols a tail pass needs more than a day, whatever
 * `DATA_QUALITY_RECHECK_MS` says. The lake already knows where to look. If most symbols on a venue
 * hold a bar at some time and one does not, that one is worth asking about first.
 *
 * This is a *candidate filter*, never a verdict. It cannot prove a gap and it never reports one:
 * a suspect series is pulled forward in the ordinary queue and the provider decides, exactly as
 * before. That is the whole reason it is safe to derive a calendar this way — the existing rule
 * that absence is not evidence survives intact, because nothing here writes an outcome.
 *
 * Daily bars only, and deliberately. The reasoning needs an untraded period to still produce a
 * row, which is true of daily stock bars — the provider publishes flat zero-volume sessions — and
 * false intraday, where a minute nobody traded simply has no bar and every thin symbol would look
 * gappy. Weekly and monthly bars are excluded for a different reason: their stored timestamp is
 * the provider's own rather than a canonical period key, so two symbols can hold the same calendar
 * week under different times and neither census bucket means what it appears to.
 */

/** The only interval whose absent bar is evidence rather than ordinary thinness. */
export const SESSION_CENSUS_INTERVAL = '1d';

/** A time is a session only if this many symbols share it, whatever the venue's peak looks like. */
const MIN_SESSION_SYMBOLS = 3;

/**
 * Share of the window's busiest time a session has to match.
 *
 * Low enough that a quiet session or a half-day still counts, high enough that a handful of
 * symbols reporting an off-hours print does not become an expected bar for the whole venue.
 */
const SESSION_PEAK_FRACTION = 0.5;

/**
 * How far back a suspicion can usefully reach.
 *
 * The promoted job is a tail job, and `planCandleAuditWindow` gives tail `max(8 days, 4 intervals)`.
 * Suspecting a time older than that asks for a fetch that structurally cannot see it — a provider
 * round trip spent on nothing. Repairing further back is the history lane's job, which walks its
 * own cursor rather than targeting a time.
 */
export const SUSPECT_WINDOW_MS = 8 * 86_400_000;

export interface SessionCensusOptions {
  /**
   * How many of the most recent distinct bar times to census.
   *
   * Wider than `SUSPECT_WINDOW_MS` on purpose: the extra times are what make the peak a stable
   * measure of the venue rather than a reading of the last few sessions. Rows older than the
   * window are pruned on every refresh, so the census cannot grow without bound and one oversized
   * generation cannot pin the peak forever.
   */
  recentTimes?: number;
  signal?: AbortSignal;
}

export interface GapCandidate {
  symbol: string;
  missing: number;
  oldestMissing: number;
}

/**
 * How many session times the window must hold before an absence of suspicion means anything.
 *
 * An empty or barely-populated census says nothing about a series, so deferring on it would be
 * deferring on no evidence — the state every fresh deployment starts in.
 */
export const MIN_SESSIONS_TO_DEFER = 3;

export interface GapCandidateOptions {
  minSessionSymbols?: number;
  peakFraction?: number;
  /** Only times at or after this are suspectable; the worker passes the tail lane's reach. */
  since?: number;
  limit?: number;
  signal?: AbortSignal;
}

/**
 * Records how many symbols hold a bar at each of the most recent times on one venue and interval,
 * and drops everything older so the table stays the size of its window.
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
     ), pruned as (
       delete from public.market_sessions stale
       where stale.venue = $1 and stale.interval = $2
         and stale.time < (select min(time) from recent)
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
 * Series the lake has reason to doubt: one missing a bar at a recent time its venue clearly
 * traded, or one whose coverage stopped while the venue kept going.
 *
 * The second class matters as much as the first and is easy to miss. A series whose ingestion
 * stalls has no expected time *inside* its own coverage any more, so an interior-gap test alone
 * would never suspect it — the exact failure most worth catching. It is bounded to series whose
 * coverage still reaches into the suspect window, so a delisted symbol that stopped months ago is
 * inactive rather than permanently suspect.
 *
 * Both classes are bounded to each series' recorded coverage, so a late listing, a delisting and a
 * symbol the lake only partly holds are absences rather than gaps — the case a naive calendar grid
 * gets wrong. Both are bounded by `since` as well, so nothing is suspected that the lane it
 * promotes into could not fetch even if it went looking.
 */
export const selectSessionGapCandidates = async (
  db: Db,
  venue: string,
  interval: string,
  options: GapCandidateOptions = {},
): Promise<GapCandidate[]> => {
  options.signal?.throwIfAborted();
  const result = await db.query<{ symbol: string; missing: string; oldest_missing: string }>(
    `with windowed as (
       select time, symbols from public.market_sessions
       where venue = $1 and interval = $2 and time >= $6
     ), peak as (
       select max(symbols) as symbols from windowed
     ), expected as (
       select windowed.time from windowed, peak
       where windowed.symbols >= greatest($3::int, ceil(peak.symbols * $4::double precision)::int)
     ), latest as (
       select max(time) as time from expected
     ), interior as (
       select state.symbol, count(*)::bigint as missing, min(expected.time) as oldest_missing
       from public.market_ingestion_state state
       join expected on expected.time between state.oldest_time and state.newest_time
       left join public.market_candles candle
         on candle.venue = state.venue and candle.symbol = state.symbol
         and candle.interval = state.interval and candle.time = expected.time
       where state.venue = $1 and state.interval = $2 and candle.time is null
       group by state.symbol
     ), behind as (
       select state.symbol,
         (select count(*) from expected where expected.time > state.newest_time)::bigint as missing,
         (select min(time) from expected where expected.time > state.newest_time) as oldest_missing
       from public.market_ingestion_state state, latest
       where state.venue = $1 and state.interval = $2
         and state.newest_time < latest.time
         -- Still reaching into the window: a series that stopped before it is inactive, not late.
         and state.newest_time >= $6
     )
     select symbol, sum(missing)::text as missing, min(oldest_missing)::text as oldest_missing
     from (select * from interior union all select * from behind) suspected
     group by symbol order by sum(missing) desc, symbol limit $5`,
    [
      venue,
      interval,
      options.minSessionSymbols ?? MIN_SESSION_SYMBOLS,
      options.peakFraction ?? SESSION_PEAK_FRACTION,
      Math.max(1, Math.min(5_000, Math.floor(options.limit ?? 500))),
      options.since ?? 0,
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
  recheckMs: number,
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
       and job.attempts = 0
       -- An absence the provider agrees with is permanent, and the census keeps reporting it. The
       -- audit's own success resets attempts, so without this the suspicion re-arms itself and
       -- the series is refetched every census tick forever — the opposite of the point.
       and (job.checked_at is null
         or job.checked_at < now() - $5::double precision * interval '1 millisecond')`,
    [venue, interval, [...symbols], priorityMs, recheckMs],
  );
  return result.rowCount ?? 0;
};

/** The index the census needs; without it every refresh reads the whole candle lake. */
export const CENSUS_INDEX = 'market_candles_venue_interval_time_idx';

/**
 * Whether the census index exists *and* is valid.
 *
 * Validity is the part that matters. A `create index concurrently` interrupted partway leaves an
 * invalid index behind, which still occupies the name — so a presence check would pass, the
 * planner would ignore it anyway, and the census would sequentially scan the lake on every tick
 * with nothing saying so. Refusing to run is the safe outcome: no census means no suspicion and no
 * deferral, which is the ordinary rotation rather than a wrong one.
 */
export const hasCensusIndex = async (db: Db): Promise<boolean> => {
  const result = await db.query<{ ready: boolean }>(
    `select idx.indisvalid and idx.indisready as ready
     from pg_index idx join pg_class cls on cls.oid = idx.indexrelid
     where cls.relname = $1`,
    [CENSUS_INDEX],
  );
  return result.rows[0]?.ready === true;
};

/** How many times in the window currently qualify as sessions. */
export const countSessionTimes = async (
  db: Db,
  venue: string,
  interval: string,
  options: Pick<GapCandidateOptions, 'minSessionSymbols' | 'peakFraction' | 'since'> = {},
): Promise<number> => {
  const result = await db.query<{ sessions: string }>(
    `with windowed as (
       select time, symbols from public.market_sessions
       where venue = $1 and interval = $2 and time >= $5
     ), peak as (
       select max(symbols) as symbols from windowed
     )
     select count(*)::text as sessions from windowed, peak
     where windowed.symbols >= greatest($3::int, ceil(peak.symbols * $4::double precision)::int)`,
    [
      venue,
      interval,
      options.minSessionSymbols ?? MIN_SESSION_SYMBOLS,
      options.peakFraction ?? SESSION_PEAK_FRACTION,
      options.since ?? 0,
    ],
  );
  return Number(result.rows[0]?.sessions ?? 0);
};

/**
 * How far a rolling deferral may lag `now + deferMs` before it is rewritten. The next check stays
 * at least `deferMs - slack` away, so a deferred series never comes due between census ticks.
 */
const DEFER_REWRITE_SLACK_MS = 3_600_000;

/**
 * Lets the audit spend its provider budget on series the lake has a reason to doubt.
 *
 * A series the census looked at and found complete has its next tail check pushed out, so the
 * sweep stops paying a round trip per symbol per recheck interval and starts paying one per
 * suspect. This is the one place local evidence is allowed to change what the auditor does rather
 * than only what it does first, so it is fenced carefully:
 *
 * - `floorMs` is a hard ceiling on the deferral. Every series is still provider-audited on that
 *   cadence no matter how healthy it looks, because the census only sees *missing bars* — a
 *   restated close, an unapplied split and a wrong value are all invisible to it, and only the
 *   provider comparison catches them. Deferral trades detection latency for provider budget; it
 *   must never trade away detection.
 * - A series is never deferred before its first audit, while it is failing, or while a chart is
 *   watching it.
 * - The caller must confirm the census is populated enough to mean anything first; see
 *   `MIN_SESSIONS_TO_DEFER`.
 * - It only ever moves a check later, never earlier, so it cannot pull work forward past a
 *   promotion the live-chart lane just made.
 */
export const deferUnsuspectedSeries = async (
  db: Db,
  venue: string,
  interval: string,
  suspects: readonly string[],
  deferMs: number,
  floorMs: number,
): Promise<number> => {
  const slackMs = Math.min(DEFER_REWRITE_SLACK_MS, Math.floor(deferMs / 2));
  const result = await db.query(
    `update public.data_quality_jobs job
       set next_check_at = least(now() + $4::double precision * interval '1 millisecond',
                                 job.checked_at + $5::double precision * interval '1 millisecond')
     where job.mode = 'tail' and job.venue = $1 and job.interval = $2
       and job.symbol <> all($3::text[])
       -- Two properties in one comparison: a series the audit has never reached has a null
       -- checked_at, which fails it, and one past the floor is due for a provider audit however
       -- clean it looks. Unchecked is not healthy, and healthy is not the same as verified.
       and job.checked_at > now() - $5::double precision * interval '1 millisecond'
       -- A failing series is on its own backoff, and a charted one belongs to the live lane.
       and job.attempts = 0
       and (job.priority_until is null or job.priority_until <= now())
       -- Rewrite only a deferral that moves: by at least the slack while it rolls with the clock, by
       -- anything once the floor caps it. Every rewrite is a new row version and a new entry in
       -- data_quality_jobs_due_idx, and this runs for every healthy series on every census tick.
       and job.next_check_at <
           least(now() + $4::double precision * interval '1 millisecond',
                 job.checked_at + $5::double precision * interval '1 millisecond')
           - case when job.checked_at + $5::double precision * interval '1 millisecond'
                       <= now() + $4::double precision * interval '1 millisecond'
                  then interval '0'
                  else $6::double precision * interval '1 millisecond' end`,
    [venue, interval, [...suspects], deferMs, floorMs, slackMs],
  );
  return result.rowCount ?? 0;
};
