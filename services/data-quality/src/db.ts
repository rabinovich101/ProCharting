import { randomUUID } from 'node:crypto';
import type { Db } from '../../market-data/src/db.ts';
import type { AuditJob, AuditMode, AuditOutcome, QualityIssue } from './types.ts';

export const auditJobKey = (
  job: Pick<AuditJob, 'venue' | 'symbol' | 'interval' | 'mode'>,
): string => `${job.venue}:${job.symbol}:${job.interval}:${job.mode}`;

/**
 * How long a new daily history walk keeps the history lane's priority. Every unfinished walk is due
 * again a second after its step, so without it a new series waits a whole round of the universe
 * (about four days on 2026-11-15) for each step. A new daily listing needs two steps for the
 * inception marker; the priority ends earlier when the walk passes below its stored history.
 * Other intervals keep the ordinary queue: an intraday walk has hundreds of non-empty windows.
 */
export const NEW_HISTORY_WALK_PRIORITY_MS = 86_400_000;

// Only the venues data_quality_jobs admits (its CHECK, migrations 037 and 050): a row of any
// other in a batch would fail the CHECK and stop discovery for every symbol after it.
const ALL_INSTRUMENTS_SQL = `select venue, symbol from (
       select 'stocks' as venue, symbol from public.symbol_directory
       union select 'stocks', symbol from public.scanner_fundamentals
       union select venue, symbol from public.market_ingestion_state
       union select venue, symbol from public.scanner_metrics
       union select venue, symbol from public.market_series_revisions
     ) instruments
     where venue in ('stocks', 'indices', 'forex', 'commodities', 'bonds', 'stocks_extended')
     order by venue, symbol`;

/**
 * The instruments of `ALL_INSTRUMENTS_SQL` for which the insert in `discoverAuditJobs` adds at
 * least one row: a wanted series with fewer than two jobs. Parameters: `[intervals,
 * catalogueIntervals]`.
 */
export const INCOMPLETE_INSTRUMENTS_SQL = `with instruments as (
  select venue, symbol from (
    select 'stocks' as venue, symbol from public.symbol_directory
    union select 'stocks', symbol from public.scanner_fundamentals
    union select venue, symbol from public.market_ingestion_state
    union select venue, symbol from public.scanner_metrics
    union select venue, symbol from public.market_series_revisions
  ) listed
  where venue in ('stocks', 'indices', 'forex', 'commodities', 'bonds', 'stocks_extended')
), wanted as (
  -- Catalogue intervals are seeded for every instrument.
  select instruments.venue, instruments.symbol, timeframe as interval
    from instruments
    cross join unnest($1::text[]) as timeframe
   where timeframe = any($2::text[])
  union
  -- Every other interval only for a series that exists. Both tables are arms of \`instruments\`,
  -- so each of their rows names an instrument of the list.
  select venue, symbol, interval from public.market_series_revisions
   where venue in ('stocks', 'indices', 'forex', 'commodities', 'bonds', 'stocks_extended')
     and interval = any($1::text[])
  union
  select venue, symbol, interval from public.market_ingestion_state
   where venue in ('stocks', 'indices', 'forex', 'commodities', 'bonds', 'stocks_extended')
     and interval = any($1::text[])
), held as (
  select venue, symbol, interval, count(*) as modes
    from public.data_quality_jobs
   group by venue, symbol, interval
)
select distinct wanted.venue, wanted.symbol
  from wanted
  left join held using (venue, symbol, interval)
 -- An extended-hours series is intraday only (1d and up are the regular session's).
 where (wanted.venue <> 'stocks_extended' or wanted.interval not in ('1d', '1w', '1M'))
   -- A series has two jobs, tail and history (the mode CHECK admits no other).
   and coalesce(held.modes, 0) < 2
 order by wanted.venue, wanted.symbol`;

/**
 * The catalogue seeds series even when no candle has ever been stored for that
 * symbol, but only for `catalogueIntervals`. Every other interval is seeded from
 * series that already exist: seeding the whole catalogue with intraday jobs is
 * the full-universe intraday ingestion that
 * services/market-data/scripts/backfill-us-market.sh refuses without
 * ALLOW_LARGE_BACKFILL=1.
 *
 * The instrument list is read once per pass and inserted 100 instruments at a time. An instrument
 * that appears mid-pass is picked up by the next pass, 5 minutes later (`worker.ts`).
 *
 * A pass reads only the instruments `INCOMPLETE_INSTRUMENTS_SQL` returns, those for which the
 * insert adds at least one row. `everyInstrument` reads the whole list instead; the worker runs
 * that full pass on its own cadence as the check on the probe.
 */
export const discoverAuditJobs = async (
  db: Db,
  intervals: readonly string[],
  catalogueIntervals: readonly string[],
  signal?: AbortSignal,
  afterProductiveBatch?: (databaseElapsedMs: number) => Promise<void>,
  everyInstrument = false,
): Promise<number> => {
  const instruments = await db.query<{ venue: string; symbol: string }>(
    everyInstrument ? ALL_INSTRUMENTS_SQL : INCOMPLETE_INSTRUMENTS_SQL,
    everyInstrument ? [] : [intervals, catalogueIntervals],
  );
  signal?.throwIfAborted();
  let added = 0;
  for (let offset = 0; offset < instruments.rows.length; offset += 100) {
    if (signal?.aborted) break;
    const batchStartedAt = performance.now();
    const batch = instruments.rows.slice(offset, offset + 100);
    // Commit bounded batches so a timeout or restart retains completed discovery work.
    const result = await db.query(
      `insert into public.data_quality_jobs (venue, symbol, interval, mode, priority_until)
       select instruments.venue, instruments.symbol, timeframe, mode,
         case when mode = 'history' and timeframe = '1d'
           then now() + $4::double precision * interval '1 millisecond' end
       from jsonb_to_recordset($1::jsonb) as instruments(venue text, symbol text)
       cross join unnest($2::text[]) timeframe
       cross join unnest(array['tail','history']) mode
       -- An extended-hours series is intraday only (1d and up are the regular session's).
       where (instruments.venue <> 'stocks_extended' or timeframe not in ('1d', '1w', '1M'))
         and (timeframe = any($3::text[])
         or exists (select 1 from public.market_series_revisions revision
           where (revision.venue, revision.symbol, revision.interval)
             = (instruments.venue, instruments.symbol, timeframe))
         or exists (select 1 from public.market_ingestion_state state
           where (state.venue, state.symbol, state.interval)
             = (instruments.venue, instruments.symbol, timeframe)))
       on conflict do nothing`,
      [JSON.stringify(batch), intervals, catalogueIntervals, NEW_HISTORY_WALK_PRIORITY_MS],
    );
    const inserted = result.rowCount ?? 0;
    added += inserted;
    // Each INSERT has committed before yielding. Already-seeded batches create no write burst to
    // pace.
    if (inserted > 0 && afterProductiveBatch) {
      await afterProductiveBatch(performance.now() - batchStartedAt);
    }
  }
  signal?.throwIfAborted();
  return added;
};

/**
 * Retires jobs an earlier catalogue-wide seeding created for series that do not exist.
 *
 * Every qualifier sits on the delete itself rather than in an `in (select ...)`: a lease taken
 * between planning and execution does not change the key, so `EvalPlanQual` would re-check only
 * the key and delete the row out from under the worker holding it. For the same reason there is
 * no row cap — draining 200k jobs ten thousand at a time would stretch that race across hours,
 * and the unbounded delete measures in seconds.
 *
 * A retired job's incident can only be closed by a later healthy outcome for that same job, which
 * can never arrive once the job is gone, so the keys are resolved here. Otherwise the incident
 * stays open forever and is re-notified every `DATA_QUALITY_ALERT_REPEAT_MS`.
 */
export const retireUnseededAuditJobs = async (
  db: Db,
  catalogueIntervals: readonly string[],
): Promise<number> => {
  const result = await db.query<{ issue_key: string }>(
    `with retired as (
       delete from public.data_quality_jobs job
       where job.interval <> all($1::text[])
         and (job.locked_until is null or job.locked_until <= now())
         and not exists (select 1 from public.market_series_revisions revision
           where (revision.venue, revision.symbol, revision.interval)
             = (job.venue, job.symbol, job.interval))
         and not exists (select 1 from public.market_ingestion_state state
           where (state.venue, state.symbol, state.interval)
             = (job.venue, job.symbol, job.interval))
       returning job.venue, job.symbol, job.interval, job.mode
     )
     select venue || ':' || symbol || ':' || interval || ':' || mode as issue_key from retired`,
    [catalogueIntervals],
  );
  await resolveQualityIssues(
    db,
    result.rows.map((row) => row.issue_key),
  );
  return result.rowCount ?? 0;
};

export const claimAuditJobs = async (
  db: Db,
  mode: AuditMode,
  intervals: readonly string[],
  count: number,
  activeOnly = false,
): Promise<AuditJob[]> => {
  const token = randomUUID();
  const result = await db.query<AuditJob>(
    `with due as (
       select venue, symbol, interval, mode from public.data_quality_jobs
       where mode = $1 and interval = any($2::text[]) and next_check_at <= now()
         and (not $5::boolean or priority_until > now())
         and (locked_until is null or locked_until <= now())
       order by next_check_at, venue, symbol, interval limit $3 for update skip locked
     ) update public.data_quality_jobs job
       set lease_token = $4, locked_until = now() + interval '5 minutes'
       from due where (job.venue,job.symbol,job.interval,job.mode) =
         (due.venue,due.symbol,due.interval,due.mode)
       returning job.venue, job.symbol, job.interval, job.mode, job.cursor,
         job.attempts, job.lease_token as token,
         (job.result->'details'->>'markableFirstTime')::double precision as "markableFirstTime"`,
    [mode, intervals, count, token, activeOnly],
  );
  return result.rows;
};

/**
 * A series a chart is requesting right now is the one whose defects are visible, so failure must
 * not exclude it from priority. `auditDelayMs` backs a failed check off 30s, 60s, 120s, 240s, so
 * promoting through the fourth attempt overrides at most four minutes of backoff; past that the
 * provider is down rather than flaky and the chart's own stale marker carries the disclosure.
 * The recheck floor grows with attempts so a failing provider is not retried every 15 seconds.
 */
const PRIORITY_MAX_ATTEMPTS = 3;

/** Only live request claims identify active series; audit fetch logs never promote themselves. */
export const prioritizeActiveSeries = async (db: Db): Promise<void> => {
  await db.query(`with active as (
      select venue,symbol,interval,max(claim_bucket_start) latest
      from public.market_fetch_windows
    where claim_bucket_start > floor(extract(epoch from now() - interval '2 minutes') * 1000)::bigint
      group by venue,symbol,interval
    ) update public.data_quality_jobs job set priority_until = to_timestamp(active.latest / 1000.0) + interval '2 minutes',
      next_check_at = least(job.next_check_at, now())
    from active where job.mode = 'tail' and (job.venue,job.symbol,job.interval) =
      (active.venue,active.symbol,active.interval)
      and job.attempts <= ${PRIORITY_MAX_ATTEMPTS} and (job.checked_at is null
        or job.checked_at < now() - make_interval(secs => 15 * greatest(job.attempts, 1)))`);
};

/**
 * Whether a history step ends its walk's priority: the window held nothing the provider could serve
 * and storage held nothing, so the walk is below the series' stored history (the step that writes
 * the inception marker), or the cycle ended. Tail priority belongs to the live and census lanes.
 */
export const endsHistoryPriority = (
  job: Pick<AuditJob, 'mode'>,
  outcome: Pick<AuditOutcome, 'status' | 'nextCursor' | 'details'>,
): boolean =>
  job.mode === 'history' &&
  (outcome.details.reason === 'verified-empty-history' ||
    outcome.details.reason === 'provider-invalid-only' ||
    (outcome.nextCursor === null &&
      (outcome.status === 'healthy' || outcome.status === 'repaired')));

/** A crashed or replaced worker cannot finish a newer owner's job. */
export const completeAuditJob = async (
  db: Db,
  job: AuditJob,
  outcome: AuditOutcome,
  delayMs: number,
): Promise<boolean> => {
  // Attempts count retries of one window: a history step that moved the cursor, even past a
  // window the provider could not verify, starts the next window afresh.
  const retrying =
    (outcome.status === 'unresolved' || outcome.status === 'unavailable') &&
    outcome.nextCursor === job.cursor;
  const result = await db.query(
    `update public.data_quality_jobs set cursor = $6, checked_at = now(), status = $7,
       result = $8::jsonb, next_check_at = now() + $9::double precision * interval '1 millisecond',
       attempts = case when $10 then attempts + 1 else 0 end,
       priority_until = case when $11 then null else priority_until end,
       lease_token = null, locked_until = null
     where venue = $1 and symbol = $2 and interval = $3 and mode = $4 and lease_token = $5
       and locked_until > now() returning 1`,
    [
      job.venue,
      job.symbol,
      job.interval,
      job.mode,
      job.token,
      outcome.nextCursor,
      outcome.status,
      JSON.stringify(outcome),
      delayMs,
      retrying,
      endsHistoryPriority(job, outcome),
    ],
  );
  return (result.rowCount ?? 0) > 0;
};

/** Extends a lease that is already held, so a cadence can be recorded after the work succeeds. */
export const recordMaintenance = async (
  db: Db,
  name: string,
  durationMs: number,
): Promise<void> => {
  await db.query(
    `insert into public.data_quality_leases (name, locked_until)
       values ($1, now() + $2::double precision * interval '1 millisecond')
     on conflict (name) do update set locked_until = excluded.locked_until`,
    [name, durationMs],
  );
};

export const claimMaintenance = async (
  db: Db,
  name: string,
  durationMs: number,
): Promise<boolean> => {
  const result = await db.query(
    `insert into public.data_quality_leases (name, locked_until)
       values ($1, now() + $2::double precision * interval '1 millisecond')
     on conflict (name) do update set locked_until = excluded.locked_until
       where public.data_quality_leases.locked_until <= now() returning 1`,
    [name, durationMs],
  );
  return (result.rowCount ?? 0) > 0;
};

/** Where an interrupted maintenance pass resumes; null starts it from the beginning. */
export const selectMaintenanceCursor = async (db: Db, name: string): Promise<string | null> => {
  const result = await db.query<{ cursor: string | null }>(
    'select cursor from public.data_quality_leases where name = $1',
    [name],
  );
  return result.rows[0]?.cursor ?? null;
};

export const saveMaintenanceCursor = async (
  db: Db,
  name: string,
  cursor: string | null,
): Promise<void> => {
  await db.query('update public.data_quality_leases set cursor = $2 where name = $1', [
    name,
    cursor,
  ]);
};

export const saveQualityIssue = async (
  db: Db,
  source: 'candles' | 'scanner' | 'service',
  issue: QualityIssue,
  resolved = false,
): Promise<void> => {
  await db.query(
    `with saved as (
       insert into public.data_quality_issues
         (issue_key,source,kind,venue,symbol,interval,status,details,resolved_at)
       values ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,case when $7 = 'resolved' then now() end)
       on conflict (issue_key) do update set kind = excluded.kind, status = excluded.status,
         last_seen_at = now(), details = excluded.details, resolved_at = excluded.resolved_at,
         occurrences = public.data_quality_issues.occurrences + 1,
         notified_at = case when public.data_quality_issues.status <> excluded.status
           then null else public.data_quality_issues.notified_at end,
         notification_token = case when public.data_quality_issues.status <> excluded.status
           then null else public.data_quality_issues.notification_token end,
         notification_locked_until = case when public.data_quality_issues.status <> excluded.status
           then null else public.data_quality_issues.notification_locked_until end
       returning issue_key
     ) insert into public.data_quality_events (issue_key,event,details)
       select issue_key,$7,$8::jsonb from saved`,
    [
      issue.key,
      source,
      issue.kind,
      issue.venue ?? null,
      issue.symbol ?? null,
      issue.interval ?? null,
      resolved ? 'resolved' : 'open',
      JSON.stringify(issue.details),
    ],
  );
};

export const resolveQualityIssues = async (db: Db, keys: readonly string[]): Promise<void> => {
  if (keys.length === 0) return;
  await db.query(
    `with resolved as (
       update public.data_quality_issues set status = 'resolved', resolved_at = now(), notified_at = null,
         notification_token = null, notification_locked_until = null
       where issue_key = any($1::text[]) and status = 'open' returning issue_key, details
     ) insert into public.data_quality_events (issue_key,event,details)
       select issue_key,'resolved',details from resolved`,
    [keys],
  );
};

/**
 * Recovers scanner incidents the current pass proved absent.
 *
 * `passIndependent` narrows that to the checks every pass runs in full regardless of how the
 * inventory was scoped — the settings registry and fundamentals coverage sit outside the paged
 * loop — so a partial pass can still close them instead of leaving a recovered condition alerting
 * until the next full sweep. Inventory-derived keys stay gated on a complete pass.
 */
export const resolveScannerIssuesExcept = async (
  db: Db,
  keys: readonly string[],
  passIndependent = false,
): Promise<void> => {
  const result = await db.query<{ issue_key: string }>(
    `select issue_key from public.data_quality_issues
     where source = 'scanner' and status = 'open' and not (issue_key = any($1::text[]))
       and (not $2::boolean
         or issue_key = 'scanner:fundamentals' or issue_key like 'scanner:registry:%')`,
    [keys, passIndependent],
  );
  await resolveQualityIssues(
    db,
    result.rows.map((row) => row.issue_key),
  );
};

/**
 * Deletes up to 10,000 events past retention, oldest first. The order makes the search walk
 * data_quality_events_time_idx from the oldest event and stop at the cutoff. Without it, statistics
 * taken before the last passes overstate the expired events, and the planner reads the whole table
 * in a sequential scan with a limit (889 MB on every hourly pass in production, 2026-12-12).
 */
export const pruneQualityEvents = async (db: Db, retentionDays: number): Promise<void> => {
  await db.query(
    `delete from public.data_quality_events where id in (
       select id from public.data_quality_events
       where occurred_at < now() - $1::double precision * interval '1 day'
       order by occurred_at limit 10000
     )`,
    [retentionDays],
  );
};

export const qualitySchemaReady = async (db: Db): Promise<void> => {
  await db.query(`select job.lease_token, issue.notification_token, event.occurred_at, lease.locked_until,
      lease.cursor, github.issue_number, revision.updated_at, ingestion.first_trade_time,
      ingestion.history_start_time, ingestion.history_start_verified_at
    from public.data_quality_jobs job full join public.data_quality_issues issue on false
    full join public.data_quality_events event on false
    full join public.data_quality_leases lease on false
    full join public.data_quality_github_issues github on false
    full join public.market_series_revisions revision on false
    full join public.market_ingestion_state ingestion on false limit 0`);
};

/**
 * `DATA_QUALITY_RECHECK_MS` is a floor on how soon a series may be re-examined, not a promise
 * about the universe: provider latency, rate limits and catalogue size set the real cadence, and
 * at full scale they are orders of magnitude apart. Each `coverage` row, per mode and interval,
 * carries three ages:
 *
 * - `sweep_age_seconds`: how long ago the least recently checked series was verified. Null while
 *   any series in the group has never been reached, because no sweep has finished.
 * - `oldest_check_age_seconds`: the same age over the checked series only. Null only when no
 *   series in the group was ever checked.
 * - `unchecked_wait_seconds`: how long the longest-waiting never-checked series has been due. A
 *   never-checked job's `next_check_at` is its creation time or earlier (`prioritizeActiveSeries`
 *   only moves it earlier). Null when every series has been checked.
 */
export const selectQualityStatus = async (db: Db): Promise<Record<string, unknown>> => {
  const [jobs, coverage, issues] = await Promise.all([
    db.query(`select mode, status, count(*)::int as series,
      count(*) filter (where next_check_at <= now())::int as due,
      count(*) filter (where checked_at is null)::int as unchecked,
      min(checked_at) as oldest_check, max(checked_at) as newest_check
      from public.data_quality_jobs group by mode, status order by mode, status`),
    db.query(`select mode, interval, count(*)::int as series,
      count(*) filter (where checked_at is null)::int as unchecked,
      case when count(*) filter (where checked_at is null) > 0 then null
        else floor(extract(epoch from now() - min(checked_at)))::bigint end as sweep_age_seconds,
      floor(extract(epoch from now() - max(checked_at)))::bigint as newest_check_age_seconds,
      floor(extract(epoch from now() - min(checked_at)))::bigint as oldest_check_age_seconds,
      floor(extract(epoch from now() - min(next_check_at) filter (where checked_at is null)))::bigint
        as unchecked_wait_seconds
      from public.data_quality_jobs group by mode, interval order by mode, interval`),
    db.query(`select source, kind, status, count(*)::int as issues
      from public.data_quality_issues group by source, kind, status order by source, kind, status`),
  ]);
  return { jobs: jobs.rows, coverage: coverage.rows, issues: issues.rows };
};

export const selectQualityIssues = async (
  db: Db,
  status: 'open' | 'resolved',
): Promise<unknown[]> =>
  (
    await db.query<Record<string, unknown>>(
      `select issue_key, source, kind, venue, symbol, interval, status,
     first_seen_at, last_seen_at, resolved_at, occurrences, details, notified_at
     from public.data_quality_issues where status = $1 order by last_seen_at desc limit 200`,
      [status],
    )
  ).rows;
