import {
  FINANCIALS_SCHEMA_VERSION,
  TRADINGVIEW_FUND_CONTENT_REVISION,
  TRADINGVIEW_FUND_SERIES_CONTENT_REVISION,
  TRADINGVIEW_QUOTE_CONTENT_REVISION,
  type QuoteGroupStatus,
  type TradingViewQuoteGroup,
} from '../../../packages/scanner-core/src/financials/document.ts';

import type { DbQueryExecutor } from './db.ts';
import {
  ACCEPTS_REQUEST,
  QUOTE_DIVIDENDS_GROUP_SQL,
  QUOTE_NEWEST_EX_DATE_SQL,
  QUOTE_REVISION_SQL,
  raiseRequestAssignments,
  REFRESHABLE_LISTING,
  SCAN_HAS_QUARTERLY_ESTIMATES_SQL,
  SCAN_LATEST_RELEASE_MS_SQL,
  SCAN_PAYS_DIVIDENDS_SQL,
  SCAN_RECENT_EX_DATE_MS_SQL,
} from './financials-db.ts';
import type {
  GatedSource,
  SourceDocumentFacts,
  SourceRunCounts,
  SourceStatusSnapshot,
  StoredSourceDocuments,
} from './financials-sources.ts';

/**
 * Every statement of the quote and Yahoo sources (migration 045) and of a fund's two sources
 * (migration 046): the schema probes, the status rows, the per-symbol backoff, the worker's state
 * read, the viewed-stale quote and fund triggers, the run counters and the new leader's restore
 * reads. The jsonb fragments and the request helpers come
 * from `financials-db.ts`; that module never imports this one.
 *
 * The worker's clock and the database's can differ (and do in tests), so every instant crosses as
 * an offset from now: a pause is written as `now() + remaining`, and read back as the time left.
 */

/** Undefined table or column: migration 045 is not (or no longer) applied. */
export const isSourceSchemaError = (error: unknown): boolean => {
  const code = (error as { code?: unknown } | null)?.code;
  return code === '42P01' || code === '42703';
};

const readNumber = (value: unknown): number | null =>
  value === null || value === undefined ? null : Number(value);

// ---------------------------------------------------------------------------------------------
// Schema probe
// ---------------------------------------------------------------------------------------------

/** Every object of migration 045 the worker writes is in place. No row reads as false. */
export const probeFinancialsSourceSchema = async (db: DbQueryExecutor): Promise<boolean> => {
  const result = await db.query(
    `select to_regclass('public.financials_source_status') is not null
        and to_regclass('public.financials_source_failures') is not null
        and exists (select 1 from pg_catalog.pg_attribute
                     where attrelid = to_regclass('public.financials_runs')
                       and attname = 'yahoo_requests' and not attisdropped)
        and exists (select 1 from pg_catalog.pg_constraint
                     where conrelid = to_regclass('public.financials_documents')
                       and conname = 'financials_documents_source'
                       and pg_catalog.pg_get_constraintdef(oid) like '%''yahoo-dividends''%')
          as ready`,
  );
  return (result.rows[0] as { ready?: unknown } | undefined)?.ready === true;
};

/**
 * Every object of migration 046 the worker writes is in place: the widened source checks (the
 * status table's, read here, widens with the other two) and the fund run counters.
 */
export const probeFinancialsFundSchema = async (db: DbQueryExecutor): Promise<boolean> => {
  const result = await db.query(
    `select exists (select 1 from pg_catalog.pg_attribute
                     where attrelid = to_regclass('public.financials_runs')
                       and attname = 'fund_series_symbols' and not attisdropped)
        and exists (select 1 from pg_catalog.pg_constraint
                     where conrelid = to_regclass('public.financials_source_status')
                       and conname = 'financials_source_status_source'
                       and pg_catalog.pg_get_constraintdef(oid) like '%''tradingview-fund-series''%')
        and exists (select 1 from pg_catalog.pg_constraint
                     where conrelid = to_regclass('public.financials_documents')
                       and conname = 'financials_documents_source'
                       and pg_catalog.pg_get_constraintdef(oid) like '%''tradingview-fund-series''%')
          as ready`,
  );
  return (result.rows[0] as { ready?: unknown } | undefined)?.ready === true;
};

/** The endpoint's probe, in the request transaction: only the table it reads. */
export const selectSourceTablesInstalled = async (db: DbQueryExecutor): Promise<boolean> => {
  const result = await db.query(
    `select to_regclass('public.financials_source_status') is not null as installed`,
  );
  return (result.rows[0] as { installed?: unknown } | undefined)?.installed === true;
};

// ---------------------------------------------------------------------------------------------
// Status rows
// ---------------------------------------------------------------------------------------------

/**
 * Upserts one status row per source and stamps `beat_at`. `nowMs` is the clock the snapshots were
 * taken on; each instant is stored as its offset from it, applied to the database's `now()`.
 */
export const writeFinancialsSourceStatus = async (
  db: DbQueryExecutor,
  snapshots: readonly SourceStatusSnapshot[],
  nowMs: number,
): Promise<void> => {
  if (snapshots.length === 0) return;
  const offsetFrom = (ms: number | null): number | null => (ms === null ? null : ms - nowMs);
  await db.query(
    `insert into public.financials_source_status as st
       (source, state, reason, paused_until, failures, last_success_at, last_failure_at,
        last_error, content_revision, beat_at)
     select written.source, written.state, written.reason,
            now() + make_interval(secs => written.paused_offset_ms / 1000),
            written.failures,
            now() + make_interval(secs => written.success_offset_ms / 1000),
            now() + make_interval(secs => written.failure_offset_ms / 1000),
            written.last_error, written.content_revision, now()
       from unnest($1::text[], $2::text[], $3::text[], $4::double precision[], $5::integer[],
                   $6::double precision[], $7::double precision[], $8::text[], $9::integer[])
              as written(source, state, reason, paused_offset_ms, failures, success_offset_ms,
                         failure_offset_ms, last_error, content_revision)
     on conflict (source) do update set
       state = excluded.state,
       reason = excluded.reason,
       paused_until = excluded.paused_until,
       failures = excluded.failures,
       last_success_at = excluded.last_success_at,
       last_failure_at = excluded.last_failure_at,
       last_error = excluded.last_error,
       content_revision = excluded.content_revision,
       beat_at = excluded.beat_at`,
    [
      snapshots.map((snapshot) => snapshot.source),
      snapshots.map((snapshot) => snapshot.state),
      snapshots.map((snapshot) => snapshot.reason),
      snapshots.map((snapshot) =>
        snapshot.state === 'paused' ? offsetFrom(snapshot.pausedUntil ?? nowMs) : null,
      ),
      snapshots.map((snapshot) => snapshot.failures),
      snapshots.map((snapshot) => offsetFrom(snapshot.lastSuccessAt)),
      snapshots.map((snapshot) => offsetFrom(snapshot.lastFailureAt)),
      snapshots.map((snapshot) => snapshot.lastError?.slice(0, 500) ?? null),
      snapshots.map((snapshot) => snapshot.contentRevision),
    ],
  );
};

const isGatedSource = (value: unknown): value is GatedSource =>
  value === 'tradingview-quote' ||
  value === 'yahoo-dividends' ||
  value === 'tradingview-fund' ||
  value === 'tradingview-fund-series';

/**
 * The stored status rows, with every instant moved onto the caller's clock (`nowMs`): what a new
 * leader hands to `restore()`.
 */
export const selectFinancialsSourceStatus = async (
  db: DbQueryExecutor,
  nowMs: number,
): Promise<SourceStatusSnapshot[]> => {
  const result = await db.query(
    `select source, state, reason, failures, last_error, content_revision,
            extract(epoch from (paused_until - now())) * 1000 as paused_offset_ms,
            extract(epoch from (last_success_at - now())) * 1000 as success_offset_ms,
            extract(epoch from (last_failure_at - now())) * 1000 as failure_offset_ms
       from public.financials_source_status`,
  );
  const atOffset = (offset: unknown): number | null => {
    const ms = readNumber(offset);
    return ms === null ? null : nowMs + ms;
  };
  return (result.rows as Array<Record<string, unknown>>)
    .filter((row) => isGatedSource(row.source))
    .map(
      (row): SourceStatusSnapshot => ({
        source: row.source as GatedSource,
        state: row.state as SourceStatusSnapshot['state'],
        reason: (row.reason ?? null) as SourceStatusSnapshot['reason'],
        pausedUntil: atOffset(row.paused_offset_ms),
        failures: Number(row.failures),
        lastSuccessAt: atOffset(row.success_offset_ms),
        lastFailureAt: atOffset(row.failure_offset_ms),
        lastError: row.last_error === null ? null : String(row.last_error),
        contentRevision: Number(row.content_revision),
      }),
    );
};

/**
 * The runs of the last hour that opened a socket or asked Yahoo, each at its start on the caller's
 * clock: a new leader refills both rolling budgets from them. A pass killed mid-flight never wrote
 * its counts.
 */
export const selectSourceRunCounts = async (
  db: DbQueryExecutor,
  nowMs: number,
): Promise<SourceRunCounts[]> => {
  const result = await db.query(
    `select extract(epoch from (started_at - now())) * 1000 as started_offset_ms,
            quote_sessions, quote_symbols, yahoo_requests
       from public.financials_runs
      where started_at > now() - interval '1 hour' and (quote_sessions > 0 or yahoo_requests > 0)
      order by started_at`,
  );
  return (result.rows as Array<Record<string, unknown>>).map((row) => ({
    startedAtMs: nowMs + Number(row.started_offset_ms),
    quoteSessions: Number(row.quote_sessions),
    quoteSymbols: Number(row.quote_symbols),
    yahooRequests: Number(row.yahoo_requests),
  }));
};

/**
 * The runs of the last hour that opened a fund socket, each at its start on the caller's clock: a
 * new leader refills the fund clients' budgets from them. Only with migration 046.
 */
export const selectFundSourceRunCounts = async (
  db: DbQueryExecutor,
  nowMs: number,
): Promise<SourceRunCounts[]> => {
  const result = await db.query(
    `select extract(epoch from (started_at - now())) * 1000 as started_offset_ms,
            fund_sessions, fund_symbols, fund_series_sessions, fund_series_symbols
       from public.financials_runs
      where started_at > now() - interval '1 hour'
        and (fund_sessions > 0 or fund_series_sessions > 0)
      order by started_at`,
  );
  return (result.rows as Array<Record<string, unknown>>).map((row) => ({
    startedAtMs: nowMs + Number(row.started_offset_ms),
    quoteSessions: 0,
    quoteSymbols: 0,
    yahooRequests: 0,
    fundSessions: Number(row.fund_sessions),
    fundSymbols: Number(row.fund_symbols),
    fundSeriesSessions: Number(row.fund_series_sessions),
    fundSeriesSymbols: Number(row.fund_series_symbols),
  }));
};

/** The pass's fund sockets and series, beside the quote and Yahoo counts. Only with 046. */
export const writeFinancialsRunFundCounts = async (
  db: DbQueryExecutor,
  runId: number,
  counts: {
    fundSessions: number;
    fundSymbols: number;
    fundSeriesSessions: number;
    fundSeriesSymbols: number;
  },
): Promise<void> => {
  await db.query(
    `update public.financials_runs
        set fund_sessions = $2, fund_symbols = $3, fund_series_sessions = $4,
            fund_series_symbols = $5
      where id = $1`,
    [runId, counts.fundSessions, counts.fundSymbols, counts.fundSeriesSessions, counts.fundSeriesSymbols],
  );
};

/** The pass's requests to the two sources, beside `finishFinancialsRun`'s counters. */
export const writeFinancialsRunSourceCounts = async (
  db: DbQueryExecutor,
  runId: number,
  counts: { quoteSessions: number; quoteSymbols: number; yahooRequests: number },
): Promise<void> => {
  await db.query(
    `update public.financials_runs
        set quote_sessions = $2, quote_symbols = $3, yahoo_requests = $4
      where id = $1`,
    [runId, counts.quoteSessions, counts.quoteSymbols, counts.yahooRequests],
  );
};

// ---------------------------------------------------------------------------------------------
// Per-symbol backoff
// ---------------------------------------------------------------------------------------------

/** The first retry after a failure; each further failure doubles it, up to a day. */
export const SOURCE_FAILURE_RETRY_BASE_MS = 15 * 60_000;
export const SOURCE_FAILURE_RETRY_MAX_MS = 24 * 3_600_000;

/**
 * Counts one failure per symbol for `source`: retry at `now() + least(2^attempts × 15 min, 24 h)`
 * with this failure counted (30 min, 1 h, 2 h, … 24 h). There is no give-up; the row goes on a
 * success or a settled empty answer.
 */
export const recordSourceFailures = async (
  db: DbQueryExecutor,
  source: GatedSource,
  failures: ReadonlyMap<string, string>,
): Promise<void> => {
  if (failures.size === 0) return;
  await db.query(
    `insert into public.financials_source_failures as f
       (symbol, source, attempts, next_attempt_at, last_error, failed_at)
     select charged.symbol, $1, 1,
            now() + make_interval(secs => least(2 * $4::double precision, $5::double precision)),
            charged.error, now()
       from unnest($2::text[], $3::text[]) as charged(symbol, error)
     on conflict (symbol, source) do update set
       attempts = f.attempts + 1,
       next_attempt_at = now() + make_interval(
         secs => least(power(2, f.attempts + 1) * $4::double precision, $5::double precision)),
       last_error = excluded.last_error,
       failed_at = now()`,
    [
      source,
      [...failures.keys()],
      [...failures.values()].map((error) => error.slice(0, 500)),
      SOURCE_FAILURE_RETRY_BASE_MS / 1_000,
      SOURCE_FAILURE_RETRY_MAX_MS / 1_000,
    ],
  );
};

/** The symbols answered (with data or a settled empty): their backoff ends. */
export const clearSourceFailures = async (
  db: DbQueryExecutor,
  source: GatedSource,
  symbols: readonly string[],
): Promise<void> => {
  if (symbols.length === 0) return;
  await db.query(
    `delete from public.financials_source_failures where source = $1 and symbol = any($2::text[])`,
    [source, symbols],
  );
};

// ---------------------------------------------------------------------------------------------
// The worker's state read
// ---------------------------------------------------------------------------------------------

const readQuoteGroups = (
  value: unknown,
): Partial<Record<TradingViewQuoteGroup, QuoteGroupStatus>> | null => {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null;
  const groups: Partial<Record<TradingViewQuoteGroup, QuoteGroupStatus>> = {};
  for (const [group, status] of Object.entries(value as Record<string, unknown>)) {
    if (status === 'ok' || status === 'none' || status === 'absent') {
      groups[group as TradingViewQuoteGroup] = status;
    }
  }
  return groups;
};

const readQuoteGroupStatus = (value: unknown): QuoteGroupStatus | null =>
  value === 'ok' || value === 'none' || value === 'absent' ? value : null;

/** A stored fund document's block statuses, for I7 (`{ exposure, regions, holdings, payouts }`). */
const readFundBlocks = (value: unknown): Partial<Record<string, QuoteGroupStatus>> | null => {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null;
  const blocks: Partial<Record<string, QuoteGroupStatus>> = {};
  for (const [block, status] of Object.entries(value as Record<string, unknown>)) {
    const read = readQuoteGroupStatus(status);
    if (read !== null) blocks[block] = read;
  }
  return blocks;
};

const readText = (value: unknown): string | null =>
  typeof value === 'string' && value.trim() !== '' ? value : null;

const readStatus = (value: unknown): 'ready' | 'empty' | null =>
  value === 'ready' || value === 'empty' ? value : null;

/** One stored document's facts; a field that does not apply to its source keeps its default. */
const toFacts = (
  status: 'ready' | 'empty',
  overrides: Partial<SourceDocumentFacts>,
): SourceDocumentFacts => ({
  status,
  stale: false,
  checkedAt: null,
  contentRevision: null,
  quoteDividendsGroup: null,
  quoteNewestExDate: null,
  scanPaysDividends: false,
  scanHasQuarterlyEstimates: false,
  scanRecentExDateMs: null,
  scanLatestReleaseAtMs: null,
  ...overrides,
});

/**
 * The stored scan, quote, Yahoo, fund and fund-series documents and the four failure rows of each
 * symbol, in one query on the database clock. The fund documents use the quote's freshness. A document in another schema version reads as missing, as in
 * `selectFinancialsDocuments`. Freshness is judged against the caller's thresholds: the worker
 * passes 23 h for Yahoo, a superset of what the endpoint's 24 h asks for.
 */
export const readSourceRefreshStates = async (
  db: DbQueryExecutor,
  symbols: readonly string[],
  staleAfterMs: { quote: number; yahoo: number },
): Promise<Map<string, StoredSourceDocuments>> => {
  const states = new Map<string, StoredSourceDocuments>();
  if (symbols.length === 0) return states;
  const result = await db.query(
    `select wanted.symbol, extract(epoch from now()) * 1000 as now_ms,
            scan.status as scan_status, scan.pays_dividends, scan.has_quarterly_estimates,
            scan.recent_ex_date_ms, scan.latest_release_ms,
            quote.status as quote_status, quote.checked_at as quote_checked_at,
            quote.stale as quote_stale, quote.content_revision, quote.dividends_group,
            quote.newest_ex_date, quote.groups as quote_groups,
            quote.symbol_description as quote_symbol_description,
            yahoo.status as yahoo_status, yahoo.checked_at as yahoo_checked_at,
            yahoo.stale as yahoo_stale,
            fund.status as fund_status, fund.checked_at as fund_checked_at,
            fund.stale as fund_stale, fund.content_revision as fund_content_revision,
            fund.blocks as fund_blocks, fund.symbol_description as fund_symbol_description,
            fund.has_logo_ids as fund_has_logo_ids,
            series.status as series_status, series.checked_at as series_checked_at,
            series.stale as series_stale, series.content_revision as series_content_revision,
            series.blocks as series_blocks,
            exists (select 1 from public.financials_source_failures as f
                     where f.symbol = wanted.symbol and f.source = 'tradingview-quote'
                       and f.next_attempt_at > now()) as quote_backing_off,
            exists (select 1 from public.financials_source_failures as f
                     where f.symbol = wanted.symbol and f.source = 'yahoo-dividends'
                       and f.next_attempt_at > now()) as yahoo_backing_off,
            exists (select 1 from public.financials_source_failures as f
                     where f.symbol = wanted.symbol and f.source = 'tradingview-fund'
                       and f.next_attempt_at > now()) as fund_backing_off,
            exists (select 1 from public.financials_source_failures as f
                     where f.symbol = wanted.symbol and f.source = 'tradingview-fund-series'
                       and f.next_attempt_at > now()) as series_backing_off
       from unnest($1::text[]) as wanted(symbol)
       left join lateral (
         select status,
                coalesce(status = 'ready' and ${SCAN_PAYS_DIVIDENDS_SQL}, false) as pays_dividends,
                coalesce(status = 'ready' and (${SCAN_HAS_QUARTERLY_ESTIMATES_SQL}), false)
                  as has_quarterly_estimates,
                case when status = 'ready' then ${SCAN_RECENT_EX_DATE_MS_SQL} end
                  as recent_ex_date_ms,
                case when status = 'ready' then ${SCAN_LATEST_RELEASE_MS_SQL} end
                  as latest_release_ms
           from public.financials_documents
          where entity_kind = 'symbol' and entity_key = wanted.symbol and source = 'tradingview'
            and schema_version = $2
       ) as scan on true
       left join lateral (
         select status, checked_at,
                checked_at < now() - make_interval(secs => $3::double precision) as stale,
                case when status = 'ready' then ${QUOTE_REVISION_SQL} end as content_revision,
                case when status = 'ready' then ${QUOTE_DIVIDENDS_GROUP_SQL} end as dividends_group,
                case when status = 'ready' then ${QUOTE_NEWEST_EX_DATE_SQL} end as newest_ex_date,
                case when status = 'ready' then document -> 'groups' end as groups,
                case when status = 'ready'
                       and document -> 'profile' ->> 'aboutSource' = 'symbol-description'
                     then document -> 'profile' ->> 'about' end as symbol_description
           from public.financials_documents
          where entity_kind = 'symbol' and entity_key = wanted.symbol
            and source = 'tradingview-quote' and schema_version = $2
       ) as quote on true
       left join lateral (
         select status, checked_at,
                checked_at < now() - make_interval(secs => $4::double precision) as stale
           from public.financials_documents
          where entity_kind = 'symbol' and entity_key = wanted.symbol
            and source = 'yahoo-dividends' and schema_version = $2
       ) as yahoo on true
       left join lateral (
         select status, checked_at,
                checked_at < now() - make_interval(secs => $3::double precision) as stale,
                case when status = 'ready' then ${QUOTE_REVISION_SQL} end as content_revision,
                case when status = 'ready' then jsonb_build_object(
                  'exposure', document -> 'exposure' ->> 'status',
                  'regions', document -> 'regions' ->> 'status',
                  'holdings', document -> 'holdings' ->> 'status',
                  'payouts', document -> 'payouts' ->> 'status') end as blocks,
                case when status = 'ready'
                       and document -> 'profile' ->> 'aboutSource' = 'symbol-description'
                     then document -> 'profile' ->> 'about' end as symbol_description,
                status = 'ready'
                  and jsonb_typeof(document -> 'holdings' -> 'logoIds') = 'array' as has_logo_ids
           from public.financials_documents
          where entity_kind = 'symbol' and entity_key = wanted.symbol
            and source = 'tradingview-fund' and schema_version = $2
       ) as fund on true
       left join lateral (
         select status, checked_at,
                checked_at < now() - make_interval(secs => $3::double precision) as stale,
                case when status = 'ready' then ${QUOTE_REVISION_SQL} end as content_revision,
                case when status = 'ready' then jsonb_build_object(
                  'aum', document -> 'aum' ->> 'status',
                  'flows', document -> 'flows' ->> 'status') end as blocks
           from public.financials_documents
          where entity_kind = 'symbol' and entity_key = wanted.symbol
            and source = 'tradingview-fund-series' and schema_version = $2
       ) as series on true`,
    [
      [...new Set(symbols)],
      FINANCIALS_SCHEMA_VERSION,
      staleAfterMs.quote / 1_000,
      staleAfterMs.yahoo / 1_000,
    ],
  );
  for (const row of result.rows as Array<Record<string, unknown>>) {
    const scanStatus = readStatus(row.scan_status);
    const quoteStatus = readStatus(row.quote_status);
    const yahooStatus = readStatus(row.yahoo_status);
    const fundStatus = readStatus(row.fund_status);
    const seriesStatus = readStatus(row.series_status);
    states.set(String(row.symbol), {
      nowMs: Number(row.now_ms),
      scan:
        scanStatus === null
          ? null
          : toFacts(scanStatus, {
              scanPaysDividends: row.pays_dividends === true,
              scanHasQuarterlyEstimates: row.has_quarterly_estimates === true,
              scanRecentExDateMs: readNumber(row.recent_ex_date_ms),
              scanLatestReleaseAtMs: readNumber(row.latest_release_ms),
            }),
      quote:
        quoteStatus === null
          ? null
          : toFacts(quoteStatus, {
              stale: row.quote_stale === true,
              checkedAt: row.quote_checked_at as Date,
              contentRevision: readNumber(row.content_revision),
              quoteDividendsGroup: readQuoteGroupStatus(row.dividends_group),
              quoteNewestExDate: typeof row.newest_ex_date === 'string' ? row.newest_ex_date : null,
            }),
      yahoo:
        yahooStatus === null
          ? null
          : toFacts(yahooStatus, {
              stale: row.yahoo_stale === true,
              checkedAt: row.yahoo_checked_at as Date,
            }),
      quoteBackingOff: row.quote_backing_off === true,
      yahooBackingOff: row.yahoo_backing_off === true,
      quoteGroups: readQuoteGroups(row.quote_groups),
      quoteSymbolDescription: readText(row.quote_symbol_description),
      fund:
        fundStatus === null
          ? null
          : toFacts(fundStatus, {
              stale: row.fund_stale === true,
              checkedAt: row.fund_checked_at as Date,
              contentRevision: readNumber(row.fund_content_revision),
            }),
      fundSeries:
        seriesStatus === null
          ? null
          : toFacts(seriesStatus, {
              stale: row.series_stale === true,
              checkedAt: row.series_checked_at as Date,
              contentRevision: readNumber(row.series_content_revision),
            }),
      fundBackingOff: row.fund_backing_off === true,
      fundSeriesBackingOff: row.series_backing_off === true,
      fundBlocks: readFundBlocks(row.fund_blocks),
      fundSeriesBlocks: readFundBlocks(row.series_blocks),
      fundSymbolDescription: readText(row.fund_symbol_description),
      fundHasLogoIds: row.fund_has_logo_ids === true,
    });
  }
  return states;
};

// ---------------------------------------------------------------------------------------------
// The endpoint's read
// ---------------------------------------------------------------------------------------------

/** One status row as `GET /financials` reads it, with this symbol's backoff for the source. */
export interface FinancialsSourceStatusReading {
  state: 'enabled' | 'disabled' | 'paused';
  /** `paused_until > now()`. */
  paused: boolean;
  /** The revision the worker writes; stored documents are compared against it. */
  contentRevision: number;
  /** `now() - beat_at`. */
  ageMs: number;
  /** This symbol's failure row for the source has `next_attempt_at > now()`. */
  backingOff: boolean;
}

export interface FinancialsSourceReading {
  /** The database clock, `extract(epoch from now()) * 1000`. */
  nowMs: number;
  /** `null` when no worker has written the row. */
  quote: FinancialsSourceStatusReading | null;
  yahoo: FinancialsSourceStatusReading | null;
  /** The fund sources' rows; `null` before 046 or before a worker with 046 beats. */
  fund: FinancialsSourceStatusReading | null;
  fundSeries: FinancialsSourceStatusReading | null;
}

/** Every status row and the symbol's failure rows, read after the heartbeat. */
export const selectFinancialsSourceReading = async (
  db: DbQueryExecutor,
  symbol: string,
): Promise<FinancialsSourceReading> => {
  const result = await db.query(
    `select st.source, st.state, coalesce(st.paused_until > now(), false) as paused,
            st.content_revision,
            extract(epoch from (now() - st.beat_at)) * 1000 as age_ms,
            coalesce(f.next_attempt_at > now(), false) as backing_off,
            extract(epoch from now()) * 1000 as db_now_ms
       from (select 1) as clock
       left join public.financials_source_status as st on true
       left join public.financials_source_failures as f
         on f.source = st.source and f.symbol = $1`,
    [symbol],
  );
  const rows = result.rows as Array<Record<string, unknown>>;
  const readRow = (source: GatedSource): FinancialsSourceStatusReading | null => {
    const row = rows.find((candidate) => candidate.source === source);
    if (!row) return null;
    return {
      state: row.state as FinancialsSourceStatusReading['state'],
      paused: row.paused === true,
      contentRevision: Number(row.content_revision),
      ageMs: Number(row.age_ms),
      backingOff: row.backing_off === true,
    };
  };
  return {
    nowMs: Number(rows[0]?.db_now_ms),
    quote: readRow('tradingview-quote'),
    yahoo: readRow('yahoo-dividends'),
    fund: readRow('tradingview-fund'),
    fundSeries: readRow('tradingview-fund-series'),
  };
};

// ---------------------------------------------------------------------------------------------
// Trigger (priority 2)
// ---------------------------------------------------------------------------------------------

/**
 * Priority 2 for the quote document: a company viewed within `viewedWithinMs`, still listed and
 * not backing off, whose quote document is missing, in another schema version, older than
 * `staleAfterMs`, below the writer's content revision, or older than a report already published.
 * The same rule as `isQuoteDue`; the worker runs it only while its quote gate is open.
 */
export const enqueueFinancialsQuoteViewedRefresh = async (
  db: DbQueryExecutor,
  options: { viewedWithinMs: number; staleAfterMs: number },
): Promise<number> => {
  const result = await db.query(
    `update public.financials_symbols as s
        set ${raiseRequestAssignments('2', ACCEPTS_REQUEST)}
      where ${ACCEPTS_REQUEST}
        and (s.requested_at is null or s.priority > 2)
        and s.view_kind = 'company'
        and now() - make_interval(secs => $1::double precision) < s.last_viewed_at
        and ${REFRESHABLE_LISTING}
        and not exists (
          select 1 from public.financials_source_failures as f
           where f.symbol = s.symbol and f.source = 'tradingview-quote'
             and f.next_attempt_at > now()
        )
        and not exists (
          select 1 from public.financials_documents as q
           where q.entity_kind = 'symbol' and q.entity_key = s.symbol
             and q.source = 'tradingview-quote' and q.schema_version = $3
             and q.checked_at > now() - make_interval(secs => $2::double precision)
             and (q.status = 'empty' or ${QUOTE_REVISION_SQL} >= $4)
             and not (q.status = 'ready' and exists (
               select 1 from public.financials_documents as tv
                where tv.entity_kind = 'symbol' and tv.entity_key = s.symbol
                  and tv.source = 'tradingview' and tv.schema_version = $3
                  and ${SCAN_LATEST_RELEASE_MS_SQL} <= extract(epoch from now()) * 1000
                  and ${SCAN_LATEST_RELEASE_MS_SQL} > extract(epoch from q.checked_at) * 1000))
        )`,
    [
      options.viewedWithinMs / 1_000,
      options.staleAfterMs / 1_000,
      FINANCIALS_SCHEMA_VERSION,
      TRADINGVIEW_QUOTE_CONTENT_REVISION,
    ],
  );
  return result.rowCount ?? 0;
};

/**
 * Priority 2 for a fund's documents: a fund viewed within `viewedWithinMs` and still listed whose
 * fund document (while `fundGateOpen`) or series document (while `seriesGateOpen`) is due by
 * `isFundDue` / `isFundSeriesDue`: not backing off for that source, and missing, in another schema
 * version, older than `staleAfterMs` or below the writer's revision. A view raises it the rest of
 * the time; there is no prewarm and no earnings clause for funds.
 */
export const enqueueFinancialsFundViewedRefresh = async (
  db: DbQueryExecutor,
  options: {
    viewedWithinMs: number;
    staleAfterMs: number;
    fundGateOpen: boolean;
    seriesGateOpen: boolean;
  },
): Promise<number> => {
  if (!options.fundGateOpen && !options.seriesGateOpen) return 0;
  const dueClause = (source: string, gate: string, revision: string): string => `(
    ${gate}::boolean
    and not exists (
      select 1 from public.financials_source_failures as f
       where f.symbol = s.symbol and f.source = '${source}' and f.next_attempt_at > now()
    )
    and not exists (
      select 1 from public.financials_documents as d
       where d.entity_kind = 'symbol' and d.entity_key = s.symbol
         and d.source = '${source}' and d.schema_version = $3
         and d.checked_at > now() - make_interval(secs => $2::double precision)
         and (d.status = 'empty' or ${QUOTE_REVISION_SQL} >= ${revision})
    ))`;
  const result = await db.query(
    `update public.financials_symbols as s
        set ${raiseRequestAssignments('2', ACCEPTS_REQUEST)}
      where ${ACCEPTS_REQUEST}
        and (s.requested_at is null or s.priority > 2)
        and s.view_kind = 'fund'
        and now() - make_interval(secs => $1::double precision) < s.last_viewed_at
        and ${REFRESHABLE_LISTING}
        and (${dueClause('tradingview-fund', '$4', '$6')}
             or ${dueClause('tradingview-fund-series', '$5', '$7')})`,
    [
      options.viewedWithinMs / 1_000,
      options.staleAfterMs / 1_000,
      FINANCIALS_SCHEMA_VERSION,
      options.fundGateOpen,
      options.seriesGateOpen,
      TRADINGVIEW_FUND_CONTENT_REVISION,
      TRADINGVIEW_FUND_SERIES_CONTENT_REVISION,
    ],
  );
  return result.rowCount ?? 0;
};
