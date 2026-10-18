import {
  SCANNER_ALGO_VERSION,
  SCANNER_VWAP_READY_KEY,
  parseScannerTrendlineOptions,
  parseScannerVolumeZoneOptions,
  scannerTrendlineOptionsSuffix,
  scannerTrendlineReadyColumn,
  scannerVolumeZoneOptionsSuffix,
  scannerVolumeZoneReadyColumn,
  sessionBarFoldsOver,
} from '../../../packages/scanner-core/src/index.ts';

export interface ScannerAuditDb {
  query(
    sql: string,
    params?: unknown[],
  ): Promise<{
    rows: Array<Record<string, unknown>>;
    rowCount?: number | null;
  }>;
}

export interface ScannerReadinessIssue {
  key: string;
  kind: string;
  venue?: string;
  interval?: string;
  symbol?: string;
  details: Record<string, unknown>;
}

export interface ScannerAuditOptions {
  intervals: readonly string[];
  batchSize?: number;
  fundamentalsStaleMs?: number;
  /**
   * Audit only series whose candles changed within this window instead of the whole inventory.
   *
   * A candle write is the only cause of staleness this can observe, because it is the only one
   * that moves `market_series_revisions.updated_at`. An algorithm version change, a deleted
   * snapshot, a newly registered settings set and a missing ready marker all leave the revision
   * untouched, so a partial pass can never prove a group healthy — only the full sweep resolves.
   */
  recentOnlyMs?: number;
  signal?: AbortSignal;
  /** The clock a session bar's age is read against; tests pin it. */
  now?: number;
}

export interface ScannerAuditResult {
  checked: number;
  queued: number;
  issues: ScannerReadinessIssue[];
  /** False for a partial pass, whose absent issues are unexamined rather than recovered. */
  complete: boolean;
}

interface SnapshotRequirement {
  venue: string;
  interval: string;
  marker: string;
}

/** Only missing queue entries are inserted; an audit never changes a worker's lease or generation. */
const enqueueScannerRepairs = async (
  db: ScannerAuditDb,
  keys: Array<{ venue: string; symbol: string; interval: string }>,
): Promise<number> => {
  if (keys.length === 0) return 0;
  const result = await db.query(
    `insert into public.scanner_refresh_queue (venue, symbol, interval)
     select * from unnest($1::text[], $2::text[], $3::text[])
     on conflict (venue, symbol, interval) do nothing`,
    [keys.map((key) => key.venue), keys.map((key) => key.symbol), keys.map((key) => key.interval)],
  );
  return result.rowCount ?? 0;
};

/** Audit all maintained series in bounded pages; ready markers prove calculation, not a non-null level. */
export const auditScannerReadiness = async (
  db: ScannerAuditDb,
  options: ScannerAuditOptions,
): Promise<ScannerAuditResult> => {
  options.signal?.throwIfAborted();
  const issues = new Map<string, ScannerReadinessIssue>();
  const requirements: SnapshotRequirement[] = [];
  const recordIssue = (issue: ScannerReadinessIssue): void => {
    const previous = issues.get(issue.key);
    if (previous) previous.details.count = Number(previous.details.count ?? 0) + 1;
    else issues.set(issue.key, { ...issue, details: { ...issue.details, count: 1 } });
  };
  const trendlineSettings = await db.query(
    `select venue, interval, signature, options from public.scanner_trendline_settings
     where interval = any($1::text[])`,
    [[...options.intervals]],
  );
  const zoneSettings = await db.query(
    'select venue, signature, options from public.scanner_volume_zone_settings',
  );
  for (const row of trendlineSettings.rows) {
    const venue = String(row.venue);
    const interval = String(row.interval);
    const signature = String(row.signature);
    const geometry = parseScannerTrendlineOptions(row.options);
    if (!geometry || scannerTrendlineOptionsSuffix(geometry) !== signature) {
      recordIssue({
        key: `scanner:registry:trendline:${venue}:${interval}:${signature}`,
        kind: 'scanner_settings_invalid',
        venue,
        interval,
        details: { indicator: 'trendline', signature },
      });
      continue;
    }
    requirements.push({ venue, interval, marker: scannerTrendlineReadyColumn('1D', geometry) });
  }
  for (const row of zoneSettings.rows) {
    const venue = String(row.venue);
    const signature = String(row.signature);
    const geometry = parseScannerVolumeZoneOptions(row.options);
    if (!geometry || signature === '' || scannerVolumeZoneOptionsSuffix(geometry) !== signature) {
      recordIssue({
        key: `scanner:registry:volume-zone:${venue}:${signature}`,
        kind: 'scanner_settings_invalid',
        venue,
        interval: '1d',
        details: { indicator: 'volume-zone', signature },
      });
      continue;
    }
    const marker = scannerVolumeZoneReadyColumn(geometry);
    if (marker) requirements.push({ venue, interval: '1d', marker });
  }

  let checked = 0;
  let queued = 0;
  let cursor = ['', '', ''];
  const now = options.now ?? Date.now();
  const batchSize = Math.max(1, Math.min(2_000, Math.floor(options.batchSize ?? 500)));
  // Null selects the whole inventory. A non-positive window would silently audit nothing and
  // report it as a pass, so it is treated as a full sweep rather than trusted.
  const recentOnlySecs =
    options.recentOnlyMs !== undefined && options.recentOnlyMs > 0
      ? options.recentOnlyMs / 1_000
      : null;
  for (;;) {
    options.signal?.throwIfAborted();
    const page = await db.query(
      `with inventory as (
         (select venue, symbol, interval from public.market_ingestion_state
          where venue in ('stocks', 'indices') and interval = any($1::text[])
            and (venue, symbol, interval) > ($2, $3, $4)
            and $6::double precision is null
          order by venue, symbol, interval limit $5)
         union
         (select venue, symbol, interval from public.scanner_metrics
          where venue in ('stocks', 'indices') and interval = any($1::text[])
            and (venue, symbol, interval) > ($2, $3, $4)
            and $6::double precision is null
          order by venue, symbol, interval limit $5)
         union
         -- A changed candle always lands here: the revision trigger writes this row on every
         -- insert, update and delete, so it is the one arm a partial pass can rely on.
         (select venue, symbol, interval from public.market_series_revisions
          where venue in ('stocks', 'indices') and interval = any($1::text[])
            and (venue, symbol, interval) > ($2, $3, $4)
            and ($6::double precision is null
              or updated_at > clock_timestamp() - make_interval(secs => $6::double precision))
          order by venue, symbol, interval limit $5)
       ), requested as (
         select venue, symbol, interval from inventory
         order by venue, symbol, interval limit $5
       )
       select requested.*, candle.time as latest_time, candle.ingested_at,
              candle.open, candle.high, candle.low, candle.close, candle.volume,
              snapshot.as_of, snapshot.algo_version, snapshot.updated_at, snapshot.values,
              source.revision as source_revision, snapshot.source_revision as snapshot_source_revision,
              snapshot.open as snapshot_open, snapshot.high as snapshot_high,
              snapshot.low as snapshot_low, snapshot.close as snapshot_close,
              snapshot.volume as snapshot_volume, bar.time as session_bar_time,
              bar.previous_time as session_bar_previous_time
       from requested
       -- Match selectCandleTails in the snapshot worker, including a stored forming candle.
       left join lateral (
         select time, ingested_at, open, high, low, close, volume from public.market_candles
         where venue = requested.venue and symbol = requested.symbol
           and interval = requested.interval order by time desc limit 1
       ) candle on true
       left join public.scanner_metrics snapshot on snapshot.venue = requested.venue
         and snapshot.symbol = requested.symbol and snapshot.interval = requested.interval
       left join public.market_series_revisions source on source.venue = requested.venue
         and source.symbol = requested.symbol and source.interval = requested.interval
       -- The scanner folds this bar into a daily stock read while the lake lacks its session.
       left join public.scanner_session_bars bar on requested.venue = 'stocks'
         and requested.interval = '1d' and bar.symbol = requested.symbol
       order by requested.venue, requested.symbol, requested.interval`,
      [[...options.intervals], ...cursor, batchSize, recentOnlySecs],
    );
    if (page.rows.length === 0) break;
    const repairs: Array<{ venue: string; symbol: string; interval: string }> = [];
    for (const row of page.rows) {
      const venue = String(row.venue);
      const symbol = String(row.symbol);
      const interval = String(row.interval);
      checked += 1;
      // Known-empty windows need no snapshot. A leftover snapshot must be removed by its worker.
      if (row.latest_time === null || row.latest_time === undefined) {
        if (row.as_of !== null && row.as_of !== undefined) {
          recordIssue({
            key: `scanner:scanner_snapshot_orphan:${venue}:${interval}`,
            kind: 'scanner_snapshot_orphan',
            venue,
            interval,
            details: { sampleSymbol: symbol },
          });
          repairs.push({ venue, symbol, interval });
        }
        continue;
      }
      let needsRepair = false;
      const addIssue = (kind: string, details: Record<string, unknown>, suffix = ''): void => {
        recordIssue({
          key: `scanner:${kind}:${venue}:${interval}${suffix}`,
          kind,
          venue,
          interval,
          details: { sampleSymbol: symbol, ...details },
        });
        needsRepair = true;
      };
      if (row.as_of === null || row.as_of === undefined) {
        addIssue('scanner_snapshot_missing', {});
      } else {
        const snapshotTime = new Date(String(row.updated_at)).getTime();
        const ingestedAt = new Date(String(row.ingested_at)).getTime();
        // A daily stock row built on a session bar carries the bar's key and prices, which no
        // stored candle has until the lake stores that session. It is current when it holds the
        // bar's session; the scanner's own pacing refreshes its prices as the bar moves, so a
        // price comparison here would re-queue every such row on every pass and bypass it.
        const sessionBarTime =
          row.session_bar_time === null || row.session_bar_time === undefined
            ? null
            : Number(row.session_bar_time);
        const builtOnSessionBar =
          sessionBarTime !== null &&
          sessionBarFoldsOver(
            { time: sessionBarTime, previousTime: Number(row.session_bar_previous_time) },
            Number(row.latest_time),
            now,
          );
        const describesAnotherBar = builtOnSessionBar
          ? Number(row.as_of) !== sessionBarTime
          : Number(row.as_of) !== Number(row.latest_time) ||
            ['open', 'high', 'low', 'close', 'volume'].some(
              (field) => Number(row[field]) !== Number(row[`snapshot_${field}`]),
            );
        if (
          row.algo_version !== SCANNER_ALGO_VERSION ||
          describesAnotherBar ||
          ingestedAt > snapshotTime ||
          Number(row.source_revision ?? 0) !== Number(row.snapshot_source_revision ?? 0)
        ) {
          addIssue('scanner_snapshot_stale', { latestTime: Number(row.latest_time) });
        }
        const values =
          row.values && typeof row.values === 'object'
            ? (row.values as Record<string, unknown>)
            : {};
        const markers = new Set([
          'ATLOK',
          // Written on every interval's row since scanner-v12, like the trend-line marker.
          SCANNER_VWAP_READY_KEY,
          ...(interval === '1d' ? ['SRVZOK'] : []),
          ...requirements
            .filter((set) => set.venue === venue && set.interval === interval)
            .map((set) => set.marker),
        ]);
        for (const marker of markers) {
          if (values[marker] !== 1) addIssue('scanner_indicator_pending', { marker }, `:${marker}`);
        }
      }
      if (needsRepair) repairs.push({ venue, symbol, interval });
    }
    queued += await enqueueScannerRepairs(db, repairs);
    const last = page.rows[page.rows.length - 1];
    cursor = [String(last.venue), String(last.symbol), String(last.interval)];
    if (page.rows.length < batchSize) break;
  }

  // A complete fundamentals refresh deletes symbols the provider stopped returning, but a short or
  // failed one keeps them. Audit current listings that the fundamentals provider covers;
  // directory-only instruments such as ETFs need no fundamentals.
  //
  // The refresh rewrites a row only when its content changes, so `fetched_at` alone is as old as
  // the content and would flag every unchanged stock overnight. A row the newest succeeded run
  // returned is confirmed as of that run's start. A row it did not return was either deleted or
  // carries `unconfirmed_since`, its last confirmation before a run left it out. `fetched_at` is
  // the floor for a row written by a run that failed after its upsert. Runs without `rows_fetched`
  // came from code before migration 042, which marked nothing: they confirm only the rows they
  // restamped, and those carry it in `fetched_at`.
  const fundamentals = await db.query(
    `with confirmed as (
       select max(started_at) as at
         from public.scanner_fundamentals_runs
        where status = 'succeeded' and rows_fetched is not null
     ), listed as (
       select coalesce(fundamentals.unconfirmed_since,
                       greatest(confirmed.at, fundamentals.fetched_at)) as confirmed_at
         from public.scanner_fundamentals fundamentals
        inner join public.symbol_directory listed on listed.symbol = fundamentals.symbol
        cross join confirmed
     )
     select count(*)::int as total,
       count(*) filter (where confirmed_at < clock_timestamp()
         - make_interval(secs => $1))::int as stale,
       max(confirmed_at) as newest
     from listed`,
    [(options.fundamentalsStaleMs ?? 15 * 60_000) / 1_000],
  );
  const coverage = fundamentals.rows[0];
  if (!coverage || Number(coverage.total) === 0 || Number(coverage.stale) > 0) {
    recordIssue({
      key: 'scanner:fundamentals',
      kind: 'scanner_fundamentals_stale',
      venue: 'stocks',
      details: {
        total: Number(coverage?.total ?? 0),
        stale: Number(coverage?.stale ?? 0),
        newest: coverage?.newest ?? null,
        repair: 'fundamentals_worker_retry',
      },
    });
  }
  const financialsWorker = await readFinancialsWorkerStaleness(db);
  if (financialsWorker !== null) {
    recordIssue({
      key: 'scanner:financials-worker',
      kind: 'financials_worker_stale',
      venue: 'stocks',
      details: { ...financialsWorker, repair: 'financials_worker_restart' },
    });
  }
  for (const degradation of await readFinancialsSourceDegradation(db)) {
    recordIssue({
      key: `scanner:financials-source:${degradation.source}`,
      kind: 'financials_source_degraded',
      venue: 'stocks',
      details: { ...degradation },
    });
  }
  return { checked, queued, issues: [...issues.values()], complete: recentOnlySecs === null };
};

/** The financials worker beats every loop, idle or not, and at least once a minute while asleep. */
const FINANCIALS_HEARTBEAT_STALE_MS = 10 * 60_000;

/**
 * The financials worker's last heartbeat when it is older than 10 minutes, else `null`. Liveness
 * is read from the heartbeat, not from `financials_runs`: a healthy worker with nothing due
 * writes no runs. No table (migration 044 not applied) or no row (the worker was never enabled)
 * is silent.
 */
const readFinancialsWorkerStaleness = async (
  db: ScannerAuditDb,
): Promise<{ beatAt: unknown; state: unknown; ageMs: number } | null> => {
  const table = await db.query(
    "select to_regclass('public.financials_worker_heartbeat') is not null as present",
  );
  if (table.rows[0]?.present !== true) return null;
  const heartbeat = await db.query(
    `select beat_at, state, extract(epoch from (clock_timestamp() - beat_at)) * 1000 as age_ms
       from public.financials_worker_heartbeat where id = 1`,
  );
  const row = heartbeat.rows[0];
  if (!row || Number(row.age_ms) <= FINANCIALS_HEARTBEAT_STALE_MS) return null;
  return { beatAt: row.beat_at, state: row.state, ageMs: Math.round(Number(row.age_ms)) };
};

/**
 * A source's last failure must fall within this window. An older failure followed by no request
 * is idleness, not an outage: Yahoo is asked only for a payer the quote document does not cover,
 * so it can go days without a request.
 */
const FINANCIALS_SOURCE_OUTAGE_MS = 24 * 3_600_000;
/**
 * A source is in an outage from this many failures in a row (`failures`, which a success resets).
 * One failure after a quiet spell, a failed first-ever request or a failed daily request is not.
 */
const FINANCIALS_SOURCE_OUTAGE_FAILURES = 3;
/** A status row is rewritten with every worker heartbeat. */
const FINANCIALS_SOURCE_STATUS_STALE_MS = 10 * 60_000;

interface FinancialsSourceDegradation {
  source: string;
  state: unknown;
  reason: unknown;
  pausedUntil: unknown;
  lastSuccessAt: unknown;
  lastError: unknown;
  repair: 'quote_protocol_review' | 'source_outage_review' | 'source_status_writer';
}

/**
 * The quote and Yahoo status rows (migration 045) that need a person:
 * - a `protocol` pause, at once: TradingView changed what its quote session answers;
 * - a source that failed 3 times in a row, the last within 24 hours and after its last success;
 * - a row older than 10 minutes while the worker's heartbeat is fresh: a worker from before the
 *   sources (a rollback), or a status write that keeps failing.
 * No table, no row and a source switched off are silent.
 */
const readFinancialsSourceDegradation = async (
  db: ScannerAuditDb,
): Promise<FinancialsSourceDegradation[]> => {
  const table = await db.query(
    "select to_regclass('public.financials_source_status') is not null as present",
  );
  if (table.rows[0]?.present !== true) return [];
  const statuses = await db.query(
    `select source, state, reason, paused_until, last_success_at, last_error,
            coalesce(reason = 'protocol', false) as protocol,
            coalesce(last_failure_at > coalesce(last_success_at, '-infinity'::timestamptz), false)
              and last_failure_at > clock_timestamp() - make_interval(secs => $1)
              and failures >= $3 as outage,
            beat_at < clock_timestamp() - make_interval(secs => $2) as status_stale
       from public.financials_source_status
      where state <> 'disabled'
      order by source`,
    [
      FINANCIALS_SOURCE_OUTAGE_MS / 1_000,
      FINANCIALS_SOURCE_STATUS_STALE_MS / 1_000,
      FINANCIALS_SOURCE_OUTAGE_FAILURES,
    ],
  );
  if (statuses.rows.length === 0) return [];
  const heartbeat = await db.query(
    `select extract(epoch from (clock_timestamp() - beat_at)) * 1000 as age_ms
       from public.financials_worker_heartbeat where id = 1`,
  );
  const workerBeats =
    heartbeat.rows[0] !== undefined &&
    Number(heartbeat.rows[0].age_ms) <= FINANCIALS_HEARTBEAT_STALE_MS;
  return statuses.rows.flatMap((row): FinancialsSourceDegradation[] => {
    const repair =
      row.protocol === true
        ? 'quote_protocol_review'
        : row.outage === true
          ? 'source_outage_review'
          : row.status_stale === true && workerBeats
            ? 'source_status_writer'
            : null;
    if (repair === null) return [];
    return [
      {
        source: String(row.source),
        state: row.state,
        reason: row.reason,
        pausedUntil: row.paused_until,
        lastSuccessAt: row.last_success_at,
        lastError: row.last_error,
        repair,
      },
    ];
  });
};
