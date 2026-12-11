import { createHash } from 'node:crypto';

import {
  FINANCIALS_SCHEMA_VERSION,
  type FinancialsDocument,
  type FinancialsSource,
  type QuoteGroupStatus,
  type SecInstanceShareCounts,
  type SecStatementsDocument,
} from '../../../packages/scanner-core/src/financials/document.ts';
import { isFundListing } from '../../../packages/scanner-core/src/financials/identity.ts';
import type { DbQueryExecutor } from './db.ts';
import type { FinancialsCloseAtDate, SettledCloseCandidate } from './financials-closes.ts';

/**
 * Storage for the financials worker and `GET /financials` (migration 044).
 *
 * `financials_symbols` is a registry with a request queue folded into it. A row's request is
 * `requested_at`: null when nothing is requested, otherwise the generation a claim records and a
 * completion compares. A demand never moves `requested_at` while one is pending; it only lowers
 * `priority`. A user polling a symbol that is being fetched therefore cannot keep re-raising it,
 * and a completion clears exactly the request it served.
 *
 * Every time comparison uses the database clock, so the API process, the worker and the prune
 * never disagree about whether a lease, a backoff or a view stamp is due.
 */

// ---------------------------------------------------------------------------------------------
// Pure rules
// ---------------------------------------------------------------------------------------------

/** After this many failures in a row a symbol stops retrying until a demand a day later. */
export const FINANCIALS_MAX_ATTEMPTS = 5;
/** How long a symbol that used up its attempts ignores demands. */
export const FINANCIALS_GIVE_UP_MS = 24 * 3_600_000;
const FINANCIALS_MAX_RETRY_DELAY_MS = 6 * 3_600_000;
/** A view moves `last_viewed_at` at most this often, so a polling client is not a write per poll. */
export const FINANCIALS_VIEW_STAMP_INTERVAL_MS = 3_600_000;

export interface FinancialsRetryPlan {
  /** The attempt count to store. */
  attempts: number;
  /** When to try again, from now. */
  delayMs: number;
  /** True when this failure used up the attempts: the request is dropped. */
  givesUp: boolean;
}

/**
 * The state after a failed attempt: `2^attempts` minutes (counting this failure, capped at 6 h)
 * before the next try, and after `FINANCIALS_MAX_ATTEMPTS` failures no retry until a demand that
 * arrives `FINANCIALS_GIVE_UP_MS` later.
 */
export const planFinancialsRetry = (attemptsBefore: number): FinancialsRetryPlan => {
  const attempts = attemptsBefore + 1;
  if (attempts >= FINANCIALS_MAX_ATTEMPTS) {
    return { attempts, delayMs: FINANCIALS_GIVE_UP_MS, givesUp: true };
  }
  return {
    attempts,
    delayMs: Math.min(2 ** attempts * 60_000, FINANCIALS_MAX_RETRY_DELAY_MS),
    givesUp: false,
  };
};

/** The SHA-256 of the exact JSON text stored; jsonb reorders keys, so never hash the stored form. */
export const hashFinancialsDocument = (json: string): string =>
  createHash('sha256').update(json).digest('hex');

export type FinancialsStoredViewKind = 'company' | 'fund' | 'none';
/** A listing's view kind. `untyped` is never stored: the worker parks such a row as `none`. */
export type FinancialsListingViewKind = FinancialsStoredViewKind | 'untyped';

/**
 * Which view a directory listing opens: `fund` for ETFs and mutual funds (TradingView's own rule,
 * `isFundListing`), `company` for stocks, depositary receipts and other funds (closed-end funds
 * report statements), `none` for anything else. A fund whose typespecs no directory pass has
 * written (NULL, unlike the written empty array) is `untyped`: an ETF cannot be told from a
 * closed-end fund until they arrive.
 */
export const resolveFinancialsViewKind = (
  instrumentType: string,
  typespecs: readonly string[] | null,
): FinancialsListingViewKind => {
  if (typespecs === null && instrumentType === 'fund') return 'untyped';
  if (isFundListing(instrumentType, typespecs ?? [])) return 'fund';
  if (instrumentType === 'stock' || instrumentType === 'dr' || instrumentType === 'fund') {
    return 'company';
  }
  return 'none';
};

// ---------------------------------------------------------------------------------------------
// Shared SQL
// ---------------------------------------------------------------------------------------------

/** The claim generation as UTC microsecond text, so the claim and the completion compare equal. */
const REQUEST_STAMP = `to_char(s.requested_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;

/** A row accepts a demand unless it used up its attempts and the give-up window is still open. */
export const ACCEPTS_REQUEST = `(s.attempts < ${FINANCIALS_MAX_ATTEMPTS}
  or s.next_attempt_at is null or s.next_attempt_at <= now())`;

/**
 * Raises a request at `priority` on row `s` when it accepts one. A pending request keeps its
 * generation and takes the more urgent priority; a row past its give-up window starts over.
 */
export const raiseRequestAssignments = (priority: string, condition: string): string => `
  requested_at = case when ${condition} then coalesce(s.requested_at, now()) else s.requested_at end,
  priority = case
    when not (${condition}) then s.priority
    when s.requested_at is null then ${priority}
    else least(s.priority, ${priority})
  end,
  attempts = case
    when ${condition} and s.attempts >= ${FINANCIALS_MAX_ATTEMPTS} then 0 else s.attempts
  end,
  next_attempt_at = case
    when ${condition} and s.attempts >= ${FINANCIALS_MAX_ATTEMPTS} then null else s.next_attempt_at
  end`;

/** Listings whose financials are prewarmed: the largest stocks and depositary receipts. */
const prewarmSetSql = (limitParameter: string): string => `
  select directory.symbol, directory.exchange
    from public.symbol_directory as directory
   where directory.instrument_type in ('stock', 'dr')
     and not coalesce(
       directory.instrument_typespecs && array['preferred', 'etf', 'fund']::text[], false)
   order by directory.market_cap desc nulls last, directory.symbol
   limit ${limitParameter}`;

const readDate = (value: unknown): Date | null => (value instanceof Date ? value : null);

// ---------------------------------------------------------------------------------------------
// Symbol registry
// ---------------------------------------------------------------------------------------------

export interface FinancialsSymbolState {
  symbol: string;
  exchange: string;
  viewKind: FinancialsStoredViewKind;
  cik: string | null;
  multiClassIssuer: boolean;
  identityCheckedAt: Date | null;
  /** `null` for a prewarmed symbol nobody has opened. */
  lastViewedAt: Date | null;
  tradingviewCheckedAt: Date | null;
  /** The pending request's generation, or `null` when nothing is requested. */
  requestedAt: string | null;
  priority: number;
  lockedUntil: Date | null;
  attempts: number;
  nextAttemptAt: Date | null;
  lastError: string | null;
  /** `last_viewed_at` is older than `FINANCIALS_VIEW_STAMP_INTERVAL_MS`. */
  viewStampDue: boolean;
  /** A demand would be accepted (the row is not inside its give-up window). */
  acceptsRequest: boolean;
  /** A worker holds a live lease on the row. */
  leased: boolean;
}

const SYMBOL_STATE_COLUMNS = `
  s.symbol, s.exchange, s.view_kind, s.cik, s.multi_class_issuer, s.identity_checked_at,
  nullif(s.last_viewed_at, '-infinity') as last_viewed_at, s.tradingview_checked_at,
  case when s.requested_at is null then null else ${REQUEST_STAMP} end as requested_at,
  s.priority, s.locked_until, s.attempts, s.next_attempt_at, s.last_error,
  s.last_viewed_at < now() - make_interval(secs => ${FINANCIALS_VIEW_STAMP_INTERVAL_MS / 1_000})
    as view_stamp_due,
  ${ACCEPTS_REQUEST} as accepts_request,
  coalesce(s.locked_until > now(), false) as leased`;

const readSymbolState = (row: Record<string, unknown>): FinancialsSymbolState => ({
  symbol: String(row.symbol),
  exchange: String(row.exchange),
  viewKind: row.view_kind as FinancialsStoredViewKind,
  cik: row.cik === null ? null : String(row.cik),
  multiClassIssuer: Boolean(row.multi_class_issuer),
  identityCheckedAt: readDate(row.identity_checked_at),
  lastViewedAt: readDate(row.last_viewed_at),
  tradingviewCheckedAt: readDate(row.tradingview_checked_at),
  requestedAt: row.requested_at === null ? null : String(row.requested_at),
  priority: Number(row.priority),
  lockedUntil: readDate(row.locked_until),
  attempts: Number(row.attempts),
  nextAttemptAt: readDate(row.next_attempt_at),
  lastError: row.last_error === null ? null : String(row.last_error),
  viewStampDue: Boolean(row.view_stamp_due),
  acceptsRequest: Boolean(row.accepts_request),
  leased: Boolean(row.leased),
});

export const selectFinancialsSymbol = async (
  db: DbQueryExecutor,
  symbol: string,
): Promise<FinancialsSymbolState | null> => {
  const result = await db.query(
    `select ${SYMBOL_STATE_COLUMNS} from public.financials_symbols as s where s.symbol = $1`,
    [symbol],
  );
  const row = result.rows[0] as Record<string, unknown> | undefined;
  return row ? readSymbolState(row) : null;
};

export interface FinancialsView {
  symbol: string;
  /** From the directory; used only when the row is created. The worker owns identity after. */
  exchange: string;
  viewKind: FinancialsStoredViewKind;
  /** Raise a priority-0 request (a required document is missing or stale). */
  request: boolean;
}

/**
 * Records a view: creates the row, stamps `last_viewed_at` when it is over an hour old, and raises
 * a priority-0 request when asked. Returns whether a row was written.
 *
 * `on conflict ... do update ... where` still locks the conflicting row when the condition is
 * false, so call this only when `selectFinancialsSymbol` showed something to change (no row,
 * `viewStampDue`, or a request to raise). The condition here keeps a racing call harmless.
 */
export const recordFinancialsView = async (
  db: DbQueryExecutor,
  view: FinancialsView,
): Promise<boolean> => {
  const requestCondition = `($4::boolean and ${ACCEPTS_REQUEST})`;
  const result = await db.query(
    `insert into public.financials_symbols as s
       (symbol, exchange, view_kind, last_viewed_at, requested_at, priority)
     values ($1, $2, $3, now(), case when $4::boolean then now() end,
             case when $4::boolean then 0 else 2 end)
     on conflict (symbol) do update set
       last_viewed_at = case
         when s.last_viewed_at < now() - make_interval(secs => $5::double precision) then now()
         else s.last_viewed_at
       end,
       ${raiseRequestAssignments('0', requestCondition)}
     where s.last_viewed_at < now() - make_interval(secs => $5::double precision)
        or (${requestCondition} and (s.requested_at is null or s.priority > 0))`,
    [
      view.symbol,
      view.exchange,
      view.viewKind,
      view.request,
      FINANCIALS_VIEW_STAMP_INTERVAL_MS / 1_000,
    ],
  );
  return (result.rowCount ?? 0) > 0;
};

export interface FinancialsClaim {
  symbol: string;
  exchange: string;
  viewKind: FinancialsStoredViewKind;
  cik: string | null;
  multiClassIssuer: boolean;
  identityCheckedAt: Date | null;
  tradingviewCheckedAt: Date | null;
  priority: number;
  /** Failures so far; `releaseFinancialsRefresh` plans the next state from it. */
  attempts: number;
  /** The generation this claim serves; `completeFinancialsRefresh` compares against it. */
  requestedAt: string;
}

export interface FinancialsClaimOptions {
  limit: number;
  leaseMs: number;
  /** Inclusive priority range: the worker claims 0-2 first and prewarm (3) only when none is due. */
  minPriority: number;
  maxPriority: number;
}

/**
 * Leases up to `limit` requested rows in (priority, requested_at) order, skipping rows another
 * worker holds (`for update skip locked`), rows under a live lease and rows still backing off.
 * The claim does not count an attempt; only a failure does.
 */
export const claimFinancialsRefresh = async (
  db: DbQueryExecutor,
  options: FinancialsClaimOptions,
): Promise<FinancialsClaim[]> => {
  const result = await db.query(
    `update public.financials_symbols as s
        set locked_until = now() + make_interval(secs => $2::double precision)
       from (
         select symbol
           from public.financials_symbols
          where requested_at is not null
            and priority between $3 and $4
            and (locked_until is null or locked_until <= now())
            and (next_attempt_at is null or next_attempt_at <= now())
          order by priority, requested_at
          limit $1
            for update skip locked
       ) as claimed
      where s.symbol = claimed.symbol
      returning s.symbol, s.exchange, s.view_kind, s.cik, s.multi_class_issuer,
                s.identity_checked_at, s.tradingview_checked_at, s.priority, s.attempts,
                ${REQUEST_STAMP} as requested_at`,
    [options.limit, options.leaseMs / 1_000, options.minPriority, options.maxPriority],
  );
  return (result.rows as Array<Record<string, unknown>>)
    .map(
      (row): FinancialsClaim => ({
        symbol: String(row.symbol),
        exchange: String(row.exchange),
        viewKind: row.view_kind as FinancialsStoredViewKind,
        cik: row.cik === null ? null : String(row.cik),
        multiClassIssuer: Boolean(row.multi_class_issuer),
        identityCheckedAt: readDate(row.identity_checked_at),
        tradingviewCheckedAt: readDate(row.tradingview_checked_at),
        priority: Number(row.priority),
        attempts: Number(row.attempts),
        requestedAt: String(row.requested_at),
      }),
    )
    .sort(
      (left, right) =>
        left.priority - right.priority || left.requestedAt.localeCompare(right.requestedAt),
    );
};

export type FinancialsClaimKey = Pick<FinancialsClaim, 'symbol' | 'requestedAt'>;

/**
 * Ends a successful claim: the lease, the attempt count, the backoff and the error are cleared,
 * and the request is cleared only if `requested_at` still equals the generation that was claimed.
 * A request raised since then keeps the row requested, and the next pass serves it.
 */
export const completeFinancialsRefresh = async (
  db: DbQueryExecutor,
  claims: readonly FinancialsClaimKey[],
): Promise<void> => {
  if (claims.length === 0) return;
  await db.query(
    `update public.financials_symbols as s
        set requested_at = case
              when s.requested_at is not null and ${REQUEST_STAMP} = done.requested_at then null
              else s.requested_at
            end,
            locked_until = null,
            attempts = 0,
            next_attempt_at = null,
            last_error = null
       from unnest($1::text[], $2::text[]) as done(symbol, requested_at)
      where s.symbol = done.symbol`,
    [claims.map((claim) => claim.symbol), claims.map((claim) => claim.requestedAt)],
  );
};

/**
 * Ends a failed claim with the next state from `planFinancialsRetry`: the lease is released, the
 * attempt is counted and the row backs off. The failure that uses up the attempts drops the
 * request and blocks demands for `FINANCIALS_GIVE_UP_MS`.
 */
export const releaseFinancialsRefresh = async (
  db: DbQueryExecutor,
  claims: readonly Pick<FinancialsClaim, 'symbol' | 'attempts'>[],
  error: string,
): Promise<void> => {
  if (claims.length === 0) return;
  const plans = claims.map((claim) => planFinancialsRetry(claim.attempts));
  await db.query(
    `update public.financials_symbols as s
        set locked_until = null,
            attempts = failed.attempts,
            next_attempt_at = now() + make_interval(secs => failed.delay_seconds),
            requested_at = case when failed.gives_up then null else s.requested_at end,
            last_error = $5
       from unnest($1::text[], $2::integer[], $3::double precision[], $4::boolean[])
              as failed(symbol, attempts, delay_seconds, gives_up)
      where s.symbol = failed.symbol`,
    [
      claims.map((claim) => claim.symbol),
      plans.map((plan) => plan.attempts),
      plans.map((plan) => plan.delayMs / 1_000),
      plans.map((plan) => plan.givesUp),
      error.slice(0, 500),
    ],
  );
};

/**
 * Hands claims back without counting a failure, to be retried after `delayMs`: for a cause that
 * is not the symbol's (SEC's circuit is open, the quiet window began, the worker is stopping).
 */
export const postponeFinancialsRefresh = async (
  db: DbQueryExecutor,
  symbols: readonly string[],
  delayMs: number,
): Promise<void> => {
  if (symbols.length === 0) return;
  await db.query(
    `update public.financials_symbols
        set locked_until = null,
            next_attempt_at = now() + make_interval(secs => $2::double precision)
      where symbol = any($1::text[])`,
    [symbols, Math.max(0, delayMs) / 1_000],
  );
};

export interface FinancialsIdentity {
  symbol: string;
  exchange: string;
  viewKind: FinancialsStoredViewKind;
  /** `null` when SEC lists no filer for the symbol. */
  cik: string | null;
  multiClassIssuer: boolean;
  /**
   * The CIK was looked up (always true for a fund, which has none). False for a company while SEC
   * is disabled: its CIK, share-class flag and `identity_checked_at` are left as they were, so an
   * unchecked row is not mistaken for "no SEC filer" once SEC is enabled.
   */
  checked: boolean;
}

/** Stores resolved identities and stamps `identity_checked_at` on the checked ones. */
export const updateFinancialsIdentity = async (
  db: DbQueryExecutor,
  identities: readonly FinancialsIdentity[],
): Promise<void> => {
  if (identities.length === 0) return;
  await db.query(
    `update public.financials_symbols as s
        set exchange = resolved.exchange,
            view_kind = resolved.view_kind,
            cik = case when resolved.checked then resolved.cik else s.cik end,
            multi_class_issuer = case
              when resolved.checked then resolved.multi_class_issuer else s.multi_class_issuer
            end,
            identity_checked_at = case
              when resolved.checked then now() else s.identity_checked_at
            end
       from unnest($1::text[], $2::text[], $3::text[], $4::text[], $5::boolean[], $6::boolean[])
              as resolved(symbol, exchange, view_kind, cik, multi_class_issuer, checked)
      where s.symbol = resolved.symbol`,
    [
      identities.map((identity) => identity.symbol),
      identities.map((identity) => identity.exchange),
      identities.map((identity) => identity.viewKind),
      identities.map((identity) => identity.cik),
      identities.map((identity) => identity.multiClassIssuer),
      identities.map((identity) => identity.checked),
    ],
  );
};

/** TradingView answered for these symbols (with data or without); the earnings trigger reads it. */
export const stampTradingViewChecked = async (
  db: DbQueryExecutor,
  symbols: readonly string[],
): Promise<void> => {
  if (symbols.length === 0) return;
  await db.query(
    `update public.financials_symbols set tradingview_checked_at = now()
      where symbol = any($1::text[])`,
    [symbols],
  );
};

// ---------------------------------------------------------------------------------------------
// Documents
// ---------------------------------------------------------------------------------------------

export interface FinancialsDocumentWrite {
  source: FinancialsSource;
  /** The CIK for `sec-statements`, the directory symbol for `tradingview`. */
  entityKey: string;
  /** `null` stores `status = 'empty'`: the source answered and has nothing for this entity. */
  document: FinancialsDocument | null;
  /** ISO date of the latest period the document covers. */
  asOf: string | null;
}

export type FinancialsDocumentOutcome = 'written' | 'unchanged';

const entityKindFor = (source: FinancialsSource): 'cik' | 'symbol' =>
  source === 'sec-statements' ? 'cik' : 'symbol';

/**
 * Writes a document only when its content hash, status or schema version changed. An unchanged
 * one only moves `checked_at`, and its ~200 KB body is not even sent.
 */
export const writeFinancialsDocument = async (
  db: DbQueryExecutor,
  write: FinancialsDocumentWrite,
): Promise<FinancialsDocumentOutcome> => {
  if (write.document !== null && write.document.source !== write.source) {
    throw new Error(`A ${write.document.source} document cannot be stored as ${write.source}.`);
  }
  const entityKind = entityKindFor(write.source);
  const status = write.document === null ? 'empty' : 'ready';
  const json = write.document === null ? null : JSON.stringify(write.document);
  const contentHash = json === null ? null : hashFinancialsDocument(json);

  const confirmed = await db.query(
    `update public.financials_documents set checked_at = now()
      where entity_kind = $1 and entity_key = $2 and source = $3
        and status = $4 and content_hash is not distinct from $5 and schema_version = $6`,
    [entityKind, write.entityKey, write.source, status, contentHash, FINANCIALS_SCHEMA_VERSION],
  );
  if ((confirmed.rowCount ?? 0) > 0) return 'unchanged';

  await db.query(
    `insert into public.financials_documents
       (entity_kind, entity_key, source, schema_version, status, content_hash, document, as_of)
     values ($1, $2, $3, $4, $5, $6, $7::jsonb, $8::date)
     on conflict (entity_kind, entity_key, source) do update set
       schema_version = excluded.schema_version,
       status = excluded.status,
       content_hash = excluded.content_hash,
       document = excluded.document,
       as_of = excluded.as_of,
       fetched_at = now(),
       checked_at = now()`,
    [
      entityKind,
      write.entityKey,
      write.source,
      FINANCIALS_SCHEMA_VERSION,
      status,
      contentHash,
      json,
      write.asOf,
    ],
  );
  return 'written';
};

/**
 * Moves `checked_at` on a stored `ready` document without rewriting it. The worker calls this
 * when a source answers "nothing" for an entity it answered before (TradingView leaves a ticker out
 * of one response), so a provider blip never replaces stored statements with an empty answer.
 * @returns false when no ready document is stored.
 */
export const confirmReadyFinancialsDocument = async (
  db: DbQueryExecutor,
  source: FinancialsSource,
  entityKey: string,
): Promise<boolean> => {
  const result = await db.query(
    `update public.financials_documents set checked_at = now()
      where entity_kind = $1 and entity_key = $2 and source = $3 and status = 'ready'`,
    [entityKindFor(source), entityKey, source],
  );
  return (result.rowCount ?? 0) > 0;
};

/**
 * Moves `checked_at` on a fund's stored scan document (a ready `tradingview` row of kind
 * `fund-scan`) without rewriting it: TradingView left the ticker out of one answer.
 * @returns false when no fund scan document is stored.
 */
export const confirmReadyFundScanDocument = async (
  db: DbQueryExecutor,
  symbol: string,
): Promise<boolean> => {
  const result = await db.query(
    `update public.financials_documents set checked_at = now()
      where entity_kind = 'symbol' and entity_key = $1 and source = 'tradingview'
        and status = 'ready' and ${SCAN_IS_FUND_SQL}`,
    [symbol],
  );
  return (result.rowCount ?? 0) > 0;
};

export interface StoredFinancialsDocument {
  status: 'ready' | 'empty';
  /** The stored JSON as text, for splicing into a response without parsing it; null when empty. */
  documentText: string | null;
  asOf: string | null;
  fetchedAt: Date;
  checkedAt: Date;
  /** `checked_at` is older than the `staleAfterMs` the caller passed. */
  stale: boolean;
  /** The document has at least one fiscal year (SEC `periods.annual`, TradingView `annualPeriods`). */
  hasAnnualHistory: boolean;
  /**
   * Distinct `periods.annual[].end` and `periods.quarterly[].end`, ascending: the dates the prices
   * read asks closes for. Postgres reads them from the stored jsonb, so the document is never
   * parsed here. `null` except for a ready SEC document.
   */
  periodEnds: string[] | null;
  /** A ready quote document's `contentRevision` (absent reads as 1); `null` for any other. */
  contentRevision: number | null;
  /** A ready quote document's `groups.dividends`; `null` for any other. */
  quoteDividendsGroup: QuoteGroupStatus | null;
  /** A ready quote document's last payout `exDate` (`YYYY-MM-DD`); `null` for any other. */
  quoteNewestExDate: string | null;
  /** A ready scan document names a recent or upcoming dividend amount; `false` for any other. */
  scanPaysDividends: boolean;
  /** A ready scan document has quarterly estimates (`earnings`); `false` for any other. */
  scanHasQuarterlyEstimates: boolean;
  /** A ready scan document's `dividend_ex_date_recent` (epoch ms); `null` for any other. */
  scanRecentExDateMs: number | null;
  /** A ready scan document's `earningsReleaseDate` (epoch ms); `null` for any other. */
  scanLatestReleaseAtMs: number | null;
  /**
   * A ready `tradingview` document that is a fund's scan document (`kind: 'fund-scan'`). A fund's
   * `empty` row, or a ready one of another kind, was written before Phase 6 and reads as missing.
   */
  isFundScan: boolean;
}

export interface StoredFinancialsDocuments {
  secStatements: StoredFinancialsDocument | null;
  tradingview: StoredFinancialsDocument | null;
  quote: StoredFinancialsDocument | null;
  yahooDividends: StoredFinancialsDocument | null;
  /** A fund's quote-websocket document (046); `contentRevision` read as the quote's is. */
  fund?: StoredFinancialsDocument | null;
  /** A fund's AUM and flows series document (046). */
  fundSeries?: StoredFinancialsDocument | null;
}

/**
 * The jsonb expressions behind the due and relevance rules (`financials-sources.ts`). They read the
 * unqualified `document` column of one `financials_documents` row: the quote fragments a
 * `tradingview-quote` row, the scan fragments a `tradingview` row. The endpoint reads them here and
 * the worker in `readSourceRefreshStates`, so both sides judge the same expressions. The revision
 * fragment reads a fund or fund-series row the same way.
 */
export const QUOTE_REVISION_SQL = `coalesce((document ->> 'contentRevision')::int, 1)`;
/** A `tradingview` row holds a fund's scan document. */
export const SCAN_IS_FUND_SQL = `document ->> 'kind' = 'fund-scan'`;
export const QUOTE_DIVIDENDS_GROUP_SQL = `document -> 'groups' ->> 'dividends'`;
export const QUOTE_NEWEST_EX_DATE_SQL = `document -> 'dividends' -> -1 ->> 'exDate'`;
export const SCAN_PAYS_DIVIDENDS_SQL = `(
  (document -> 'scalars' ->> 'dividend_amount_recent') is not null
  or (document -> 'scalars' ->> 'dividend_amount_upcoming') is not null)`;
/** Epoch ms, an 11:59Z stamp. */
export const SCAN_RECENT_EX_DATE_MS_SQL = `(
  document -> 'scalars' ->> 'dividend_ex_date_recent')::double precision`;
/** Epoch ms. */
export const SCAN_LATEST_RELEASE_MS_SQL = `(document ->> 'earningsReleaseDate')::double precision`;
export const SCAN_HAS_QUARTERLY_ESTIMATES_SQL = `case
  when jsonb_typeof(document -> 'earnings') = 'array'
    then jsonb_array_length(document -> 'earnings') > 0
  else false end`;

const readNumber = (value: unknown): number | null =>
  value === null || value === undefined ? null : Number(value);

const readQuoteGroupStatus = (value: unknown): QuoteGroupStatus | null =>
  value === 'ok' || value === 'none' || value === 'absent' ? value : null;

/**
 * Every document for a symbol in one read: SEC statements by CIK (null for a symbol with no SEC
 * filer), and the scan, quote and Yahoo documents by symbol. A document stored in another schema
 * version reads as missing: the app would reject it, and a missing document makes the view ask the
 * worker for a rebuild. The statement names no table of migration 045, so it runs before 045.
 */
export const selectFinancialsDocuments = async (
  db: DbQueryExecutor,
  keys: { cik: string | null; symbol: string },
  staleAfterMs: number,
): Promise<StoredFinancialsDocuments> => {
  const result = await db.query(
    `select source, status, document::text as document_text, as_of::text as as_of,
            fetched_at, checked_at,
            checked_at < now() - make_interval(secs => $3::double precision) as stale,
            case
              when source = 'sec-statements'
               and jsonb_typeof(document -> 'periods' -> 'annual') = 'array'
                then jsonb_array_length(document -> 'periods' -> 'annual') > 0
              when source = 'tradingview' and jsonb_typeof(document -> 'annualPeriods') = 'array'
                then jsonb_array_length(document -> 'annualPeriods') > 0
              else false
            end as has_annual_history,
            case when source = 'sec-statements' and status = 'ready' then (
              select coalesce(array_agg(distinct period ->> 'end' order by period ->> 'end'),
                              '{}'::text[])
                from jsonb_array_elements(
                       coalesce(document -> 'periods' -> 'annual', '[]'::jsonb) ||
                       coalesce(document -> 'periods' -> 'quarterly', '[]'::jsonb)) as period
            ) end as period_ends,
            case when source in ('tradingview-quote', 'tradingview-fund', 'tradingview-fund-series')
                  and status = 'ready'
              then ${QUOTE_REVISION_SQL} end as content_revision,
            case when source = 'tradingview-quote' and status = 'ready'
              then ${QUOTE_DIVIDENDS_GROUP_SQL} end as quote_dividends_group,
            case when source = 'tradingview-quote' and status = 'ready'
              then ${QUOTE_NEWEST_EX_DATE_SQL} end as quote_newest_ex_date,
            coalesce(source = 'tradingview' and status = 'ready' and ${SCAN_PAYS_DIVIDENDS_SQL},
                     false) as scan_pays_dividends,
            coalesce(source = 'tradingview' and status = 'ready'
                       and (${SCAN_HAS_QUARTERLY_ESTIMATES_SQL}), false)
              as scan_has_quarterly_estimates,
            case when source = 'tradingview' and status = 'ready'
              then ${SCAN_RECENT_EX_DATE_MS_SQL} end as scan_recent_ex_date_ms,
            case when source = 'tradingview' and status = 'ready'
              then ${SCAN_LATEST_RELEASE_MS_SQL} end as scan_latest_release_ms,
            coalesce(source = 'tradingview' and status = 'ready' and ${SCAN_IS_FUND_SQL}, false)
              as is_fund_scan
       from public.financials_documents
      where ((entity_kind = 'cik' and entity_key = $1 and source = 'sec-statements')
          or (entity_kind = 'symbol' and entity_key = $2
              and source in ('tradingview', 'tradingview-quote', 'yahoo-dividends',
                             'tradingview-fund', 'tradingview-fund-series')))
        and schema_version = $4`,
    [keys.cik, keys.symbol, staleAfterMs / 1_000, FINANCIALS_SCHEMA_VERSION],
  );
  const documents: StoredFinancialsDocuments = {
    secStatements: null,
    tradingview: null,
    quote: null,
    yahooDividends: null,
    fund: null,
    fundSeries: null,
  };
  for (const row of result.rows as Array<Record<string, unknown>>) {
    const stored: StoredFinancialsDocument = {
      status: row.status === 'ready' ? 'ready' : 'empty',
      documentText: row.document_text === null ? null : String(row.document_text),
      asOf: row.as_of === null ? null : String(row.as_of),
      fetchedAt: row.fetched_at as Date,
      checkedAt: row.checked_at as Date,
      stale: Boolean(row.stale),
      hasAnnualHistory: Boolean(row.has_annual_history),
      periodEnds: Array.isArray(row.period_ends) ? row.period_ends.map(String) : null,
      contentRevision: readNumber(row.content_revision),
      quoteDividendsGroup: readQuoteGroupStatus(row.quote_dividends_group),
      quoteNewestExDate:
        typeof row.quote_newest_ex_date === 'string' ? row.quote_newest_ex_date : null,
      scanPaysDividends: row.scan_pays_dividends === true,
      scanHasQuarterlyEstimates: row.scan_has_quarterly_estimates === true,
      scanRecentExDateMs: readNumber(row.scan_recent_ex_date_ms),
      scanLatestReleaseAtMs: readNumber(row.scan_latest_release_ms),
      isFundScan: row.is_fund_scan === true,
    };
    // One branch per source: a row this read does not know is never filed under another source.
    if (row.source === 'sec-statements') documents.secStatements = stored;
    else if (row.source === 'tradingview') documents.tradingview = stored;
    else if (row.source === 'tradingview-quote') documents.quote = stored;
    else if (row.source === 'yahoo-dividends') documents.yahooDividends = stored;
    else if (row.source === 'tradingview-fund') documents.fund = stored;
    else if (row.source === 'tradingview-fund-series') documents.fundSeries = stored;
  }
  return documents;
};

// ---------------------------------------------------------------------------------------------
// Lake closes
// ---------------------------------------------------------------------------------------------

export interface FinancialsPricesQuery {
  /** The directory key; the lake stores `BRK.B` and `BRK-B` as two series. */
  symbol: string;
  /** Period ends, `YYYY-MM-DD`; empty for latest only. */
  ends: readonly string[];
  /** New York today's date at 00:00Z: period probes never read today's bar. */
  todayStartMs: number;
  tomorrowStartMs: number;
}

export interface FinancialsPricesRows {
  /** Ascending by `asOf`; an end with no bar on or before it has no entry. */
  closes: FinancialsCloseAtDate[];
  /** The two newest 1d bars up to today, newest first. */
  latestCandidates: SettledCloseCandidate[];
}

/**
 * One statement: the last 1d bar on or before each period end, and the two newest bars up to
 * today. Each probe is a backward range scan on `market_candles_pk`. A 1d key sits at the New York
 * session open, so its UTC date is the trading date.
 */
export const selectFinancialsPrices = async (
  db: DbQueryExecutor,
  query: FinancialsPricesQuery,
): Promise<FinancialsPricesRows> => {
  const result = await db.query(
    `select 'period' as kind, to_char(ends.as_of, 'YYYY-MM-DD') as as_of,
            to_char((to_timestamp(bar.time / 1000.0) at time zone 'UTC')::date, 'YYYY-MM-DD')
              as bar_date,
            bar.close, null::text as source_provider
       from unnest($2::date[]) as ends(as_of)
       join lateral (
         select candle.time, candle.close from public.market_candles as candle
          where candle.venue = 'stocks' and candle.symbol = $1 and candle.interval = '1d'
            and candle.time < least(
              $3::bigint,
              (extract(epoch from (ends.as_of + 1)::timestamp at time zone 'UTC') * 1000)::bigint)
          order by candle.time desc limit 1
       ) as bar on true
     union all
     select 'latest', null,
            to_char((to_timestamp(tail.time / 1000.0) at time zone 'UTC')::date, 'YYYY-MM-DD'),
            tail.close, tail.source_provider
       from (select time, close, source_provider from public.market_candles
              where venue = 'stocks' and symbol = $1 and interval = '1d' and time < $4::bigint
              order by time desc limit 2) as tail`,
    [query.symbol, query.ends, query.todayStartMs, query.tomorrowStartMs],
  );
  const closes: FinancialsCloseAtDate[] = [];
  const latestCandidates: SettledCloseCandidate[] = [];
  for (const row of result.rows as Array<Record<string, unknown>>) {
    const date = String(row.bar_date);
    const close = Number(row.close);
    if (row.kind === 'period') closes.push({ asOf: String(row.as_of), date, close });
    else {
      latestCandidates.push({
        date,
        close,
        sourceProvider: row.source_provider === null ? null : String(row.source_provider),
      });
    }
  }
  closes.sort((left, right) => left.asOf.localeCompare(right.asOf));
  latestCandidates.sort((left, right) => right.date.localeCompare(left.date));
  return { closes, latestCandidates };
};

// ---------------------------------------------------------------------------------------------
// SEC filers
// ---------------------------------------------------------------------------------------------

export interface FinancialsFiler {
  latestPeriodicAccession: string | null;
  checkedAt: Date | null;
}

/** @returns `null` when the CIK was never fetched, which differs from an accession of `null`. */
export const selectFinancialsFiler = async (
  db: DbQueryExecutor,
  cik: string,
): Promise<FinancialsFiler | null> => {
  const result = await db.query(
    `select latest_periodic_accession, checked_at from public.financials_filers where cik = $1`,
    [cik],
  );
  const row = result.rows[0] as Record<string, unknown> | undefined;
  if (!row) return null;
  return {
    latestPeriodicAccession:
      row.latest_periodic_accession === null ? null : String(row.latest_periodic_accession),
    checkedAt: readDate(row.checked_at),
  };
};

export interface SecFilerRefreshState {
  /** A `financials_filers` row exists (companyfacts were fetched before). */
  filerKnown: boolean;
  latestPeriodicAccession: string | null;
  /** The stored SEC document's status and schema version, `null` when no document is stored. */
  documentStatus: 'ready' | 'empty' | null;
  documentSchemaVersion: number | null;
  /** `contentRevision` of a stored ready document (absent reads as 1); `null` with none ready. */
  documentContentRevision: number | null;
  /** The 10-Q instances a stored ready document was built with; empty with none ready. */
  instanceShareCounts: SecInstanceShareCounts[];
}

const isInstanceShareCount = (value: unknown): boolean =>
  typeof value === 'object' &&
  value !== null &&
  typeof (value as { end?: unknown }).end === 'string' &&
  typeof (value as { value?: unknown }).value === 'number';

/** A stored `instanceShareCounts` entry the normalizer can read; anything else is dropped. */
const isInstanceShareCounts = (value: unknown): value is SecInstanceShareCounts => {
  if (typeof value !== 'object' || value === null) return false;
  const { accession, filed, counts, listedClassCounts } = value as Record<string, unknown>;
  return (
    typeof accession === 'string' &&
    typeof filed === 'string' &&
    Array.isArray(counts) &&
    counts.every(isInstanceShareCount) &&
    (listedClassCounts === undefined ||
      (Array.isArray(listedClassCounts) && listedClassCounts.every(isInstanceShareCount)))
  );
};

/**
 * What the worker compares before it downloads companyfacts: the accession the stored document was
 * built after, and whether that document is still there in the current schema and content
 * revision. A filer row without its document (a prune stopped between the two deletes) must not
 * count as up to date. The revision and the 10-Q instances already read come only from a ready
 * document: an empty one stores none.
 */
export const selectSecFilerRefreshState = async (
  db: DbQueryExecutor,
  cik: string,
): Promise<SecFilerRefreshState> => {
  const result = await db.query(
    `select filer.cik is not null as filer_known, filer.latest_periodic_accession,
            stored.status, stored.schema_version,
            case when stored.status = 'ready'
              then coalesce((stored.document ->> 'contentRevision')::int, 1) end as content_revision,
            case when stored.status = 'ready'
              then stored.document -> 'instanceShareCounts' end as instance_share_counts
       from (select $1::text as cik) as wanted
       left join public.financials_filers as filer on filer.cik = wanted.cik
       left join public.financials_documents as stored
         on stored.entity_kind = 'cik' and stored.entity_key = wanted.cik
        and stored.source = 'sec-statements'`,
    [cik],
  );
  const row = result.rows[0] as Record<string, unknown>;
  return {
    filerKnown: Boolean(row.filer_known),
    latestPeriodicAccession:
      row.latest_periodic_accession === null ? null : String(row.latest_periodic_accession),
    documentStatus: row.status === 'ready' || row.status === 'empty' ? row.status : null,
    documentSchemaVersion: row.schema_version === null ? null : Number(row.schema_version),
    documentContentRevision: row.content_revision === null ? null : Number(row.content_revision),
    instanceShareCounts: Array.isArray(row.instance_share_counts)
      ? row.instance_share_counts.filter(isInstanceShareCounts)
      : [],
  };
};

/**
 * The filer's newest periodic report is the one its stored document was built from: confirm the
 * filer and the document without downloading companyfacts.
 */
export const confirmFinancialsFiler = async (db: DbQueryExecutor, cik: string): Promise<void> => {
  await db.query(
    `with filer as (
       update public.financials_filers set checked_at = now() where cik = $1
     )
     update public.financials_documents set checked_at = now()
      where entity_kind = 'cik' and entity_key = $1 and source = 'sec-statements'`,
    [cik],
  );
};

export interface SecFilerDocumentWrite {
  cik: string;
  /** The accession the companyfacts were fetched after; `null` for a filer with no 10-K/10-Q. */
  latestPeriodicAccession: string | null;
  /** `null` when the normalizer found no us-gaap statements (a 20-F filer, a fund). */
  document: SecStatementsDocument | null;
  asOf: string | null;
}

/**
 * Stores a filer's SEC document, then the accession it was built after. The accession must never
 * move without the document: an accession stored on its own would make every later pass skip
 * companyfacts and leave the document missing or old. The other way round is harmless (a
 * document stored without its accession is downloaded and confirmed once more), so the two writes
 * need no transaction. They are plain queries, which the background pool's admission limit
 * queues; a leased client would bypass it and could time out waiting for a connection.
 */
export const writeSecFilerDocument = async (
  db: DbQueryExecutor,
  write: SecFilerDocumentWrite,
): Promise<FinancialsDocumentOutcome> => {
  const outcome = await writeFinancialsDocument(db, {
    source: 'sec-statements',
    entityKey: write.cik,
    document: write.document,
    asOf: write.asOf,
  });
  await db.query(
    `insert into public.financials_filers (cik, latest_periodic_accession, checked_at)
     values ($1, $2, now())
     on conflict (cik) do update set
       latest_periodic_accession = excluded.latest_periodic_accession,
       checked_at = now()`,
    [write.cik, write.latestPeriodicAccession],
  );
  return outcome;
};

// ---------------------------------------------------------------------------------------------
// Heartbeat and runs
// ---------------------------------------------------------------------------------------------

export type FinancialsWorkerState = 'working' | 'idle' | 'quiet-window' | 'sec-disabled';

/** The worker's liveness, written on every loop iteration whether or not it did any work. */
export const writeFinancialsHeartbeat = async (
  db: DbQueryExecutor,
  state: FinancialsWorkerState,
): Promise<void> => {
  await db.query(
    `insert into public.financials_worker_heartbeat (id, beat_at, state) values (1, now(), $1)
     on conflict (id) do update set beat_at = now(), state = excluded.state`,
    [state],
  );
};

export interface FinancialsHeartbeat {
  beatAt: Date;
  state: FinancialsWorkerState;
  /** Age on the database clock. */
  ageMs: number;
}

/** @returns `null` when no worker has ever beaten (the flag was never on). */
export const selectFinancialsHeartbeat = async (
  db: DbQueryExecutor,
): Promise<FinancialsHeartbeat | null> => {
  const result = await db.query(
    `select beat_at, state, extract(epoch from (now() - beat_at)) * 1000 as age_ms
       from public.financials_worker_heartbeat where id = 1`,
  );
  const row = result.rows[0] as Record<string, unknown> | undefined;
  if (!row) return null;
  return {
    beatAt: row.beat_at as Date,
    state: row.state as FinancialsWorkerState,
    ageMs: Number(row.age_ms),
  };
};

export interface FinancialsRun {
  id: number;
  startedAt: Date;
}

/** A run row is written only for a pass that claimed work. */
export const startFinancialsRun = async (db: DbQueryExecutor): Promise<FinancialsRun> => {
  const result = await db.query(
    `insert into public.financials_runs default values returning id, started_at`,
  );
  const row = result.rows[0] as { id: number; started_at: Date };
  return { id: Number(row.id), startedAt: row.started_at };
};

export interface FinancialsRunOutcome {
  status: 'succeeded' | 'failed';
  symbolsProcessed: number;
  secRequests: number;
  tradingviewRequests: number;
  error?: string;
}

export const finishFinancialsRun = async (
  db: DbQueryExecutor,
  id: number,
  outcome: FinancialsRunOutcome,
): Promise<void> => {
  await db.query(
    `update public.financials_runs
        set status = $2, symbols_processed = $3, sec_requests = $4, tradingview_requests = $5,
            error = $6, finished_at = now()
      where id = $1`,
    [
      id,
      outcome.status,
      outcome.symbolsProcessed,
      outcome.secRequests,
      outcome.tradingviewRequests,
      outcome.error?.slice(0, 1_000) ?? null,
    ],
  );
};

/** Deletes runs started more than `olderThanMs` ago; the worker keeps 30 days. */
export const deleteOldFinancialsRuns = async (
  db: DbQueryExecutor,
  olderThanMs: number,
): Promise<number> => {
  const result = await db.query(
    `delete from public.financials_runs
      where started_at < now() - make_interval(secs => $1::double precision)`,
    [olderThanMs / 1_000],
  );
  return result.rowCount ?? 0;
};

// ---------------------------------------------------------------------------------------------
// Demand triggers (run when nothing is claimable)
// ---------------------------------------------------------------------------------------------

/**
 * Row `s` is a listing a refresh can serve. A symbol that left the directory, or turned into an
 * instrument with no financials view, is skipped by the worker's pass, so its documents never
 * become fresh: a trigger that raised it would raise it again every cycle. An untyped fund is
 * stored as `none` for the same reason, so only a view raises it again.
 */
export const REFRESHABLE_LISTING = `s.view_kind <> 'none'
  and exists (select 1 from public.symbol_directory as directory where directory.symbol = s.symbol)`;

/**
 * A listing outside `scanner_fundamentals` whose announced release has passed while its stored
 * TradingView document still announces it is asked again this often. Since 2026-12-10 that table
 * holds stocks and depositary receipts, so this is a closed-end fund or a listing the fetch did not
 * return. TradingView shows a release minutes to hours after the company publishes it (ASML
 * 2026-10-14, then outside the table: still not shown 50 minutes after 05:00 UTC; its ordinary
 * shares' release date arrived about 3.5 hours after).
 */
export const EARNINGS_RELEASE_RETRY_MS = 30 * 60_000;
/**
 * For this long after the announced date, so a release TradingView never shows stops costing
 * requests.
 */
export const EARNINGS_RELEASE_RETRY_WINDOW_MS = 2 * 24 * 3_600_000;

/**
 * Priority 1: a symbol whose company reported since TradingView was last asked. A stock's latest
 * release is `scanner_fundamentals.earnings_date` (epoch ms), and so is a depositary receipt's. A
 * listing outside that table (one the fundamentals fetch does not return) uses the next release
 * date its stored TradingView document announced, once that date has passed. Its first check after
 * that date usually comes before TradingView publishes the release, and the document it stores
 * still announces the passed
 * date (TradingView moves the release and next dates together), so the symbol is asked again every
 * `EARNINGS_RELEASE_RETRY_MS` until the document rolls, for at most
 * `EARNINGS_RELEASE_RETRY_WINDOW_MS`. A symbol never checked is left to the view and prewarm
 * triggers. A fund reports no earnings: none is raised here.
 */
export const enqueueEarningsRefresh = async (db: DbQueryExecutor): Promise<number> => {
  const result = await db.query(
    `update public.financials_symbols as s
        set ${raiseRequestAssignments('1', ACCEPTS_REQUEST)}
      where ${ACCEPTS_REQUEST}
        and (s.requested_at is null or s.priority > 1)
        and s.tradingview_checked_at is not null
        and s.view_kind <> 'fund'
        and ${REFRESHABLE_LISTING}
        and (
          exists (
            select 1 from public.scanner_fundamentals as fundamentals
             where fundamentals.symbol = s.symbol
               and fundamentals.earnings_date <= extract(epoch from now()) * 1000
               and fundamentals.earnings_date > extract(epoch from s.tradingview_checked_at) * 1000
          )
          or (
            not exists (
              select 1 from public.scanner_fundamentals as fundamentals
               where fundamentals.symbol = s.symbol
            )
            and exists (
              select 1 from public.financials_documents as stored
               where stored.entity_kind = 'symbol' and stored.entity_key = s.symbol
                 and stored.source = 'tradingview' and stored.status = 'ready'
                 and (stored.document ->> 'earningsReleaseNextDate')::double precision
                     <= extract(epoch from now()) * 1000
                 and (
                   (stored.document ->> 'earningsReleaseNextDate')::double precision
                     > extract(epoch from s.tradingview_checked_at) * 1000
                   or (
                     s.tradingview_checked_at < now() - make_interval(secs => $1::double precision)
                     and (stored.document ->> 'earningsReleaseNextDate')::double precision
                         > extract(epoch from now() - make_interval(secs => $2::double precision))
                           * 1000
                   )
                 )
            )
          )
        )`,
    [EARNINGS_RELEASE_RETRY_MS / 1_000, EARNINGS_RELEASE_RETRY_WINDOW_MS / 1_000],
  );
  return result.rowCount ?? 0;
};

/**
 * Priority 2: a symbol viewed within `viewedWithinMs` and still listed whose TradingView document
 * is missing, in another schema version, or was last confirmed more than `staleAfterMs` ago. While
 * SEC is enabled the same goes for a company's SEC document, and a company whose CIK was never
 * looked up (it was refreshed while SEC was disabled) is raised to look it up. While SEC is
 * disabled the SEC document is left out: no pass can refresh it. A fund's TradingView document
 * counts only as a ready fund scan document, so a row written before Phase 6 is raised too.
 */
export const enqueueViewedStaleRefresh = async (
  db: DbQueryExecutor,
  options: { viewedWithinMs: number; staleAfterMs: number; secEnabled: boolean },
): Promise<number> => {
  const result = await db.query(
    `update public.financials_symbols as s
        set ${raiseRequestAssignments('2', ACCEPTS_REQUEST)}
      where ${ACCEPTS_REQUEST}
        and (s.requested_at is null or s.priority > 2)
        and s.last_viewed_at > now() - make_interval(secs => $1::double precision)
        and ${REFRESHABLE_LISTING}
        and (
          not exists (
            select 1 from public.financials_documents as stored
             where stored.entity_kind = 'symbol' and stored.entity_key = s.symbol
               and stored.source = 'tradingview' and stored.schema_version = $3
               and stored.checked_at > now() - make_interval(secs => $2::double precision)
               and (s.view_kind <> 'fund' or (stored.status = 'ready' and ${SCAN_IS_FUND_SQL}))
          )
          or (
            $4::boolean and s.view_kind = 'company'
            and (
              s.identity_checked_at is null
              or (
                s.cik is not null
                and not exists (
                  select 1 from public.financials_documents as stored
                   where stored.entity_kind = 'cik' and stored.entity_key = s.cik
                     and stored.source = 'sec-statements' and stored.schema_version = $3
                     and stored.checked_at > now() - make_interval(secs => $2::double precision)
                )
              )
            )
          )
        )`,
    [
      options.viewedWithinMs / 1_000,
      options.staleAfterMs / 1_000,
      FINANCIALS_SCHEMA_VERSION,
      options.secEnabled,
    ],
  );
  return result.rowCount ?? 0;
};

/**
 * Priority 3: the `count` largest directory stocks and depositary receipts that have no
 * TradingView document in the current schema version yet, and, while SEC is enabled, those whose
 * CIK was never looked up (prewarmed while SEC was disabled). New rows get
 * `last_viewed_at = '-infinity'`: prewarming is not a view, and a prewarmed row must not count for
 * the seven-day view trigger. A `count` of 0 prewarms nothing.
 */
export const enqueuePrewarmRefresh = async (
  db: DbQueryExecutor,
  options: { count: number; secEnabled: boolean },
): Promise<number> => {
  const result = await db.query(
    `insert into public.financials_symbols as s
       (symbol, exchange, view_kind, last_viewed_at, requested_at, priority)
     select prewarm.symbol, prewarm.exchange, 'company', '-infinity', now(), 3
       from (${prewarmSetSql('$1')}) as prewarm
      where not exists (
        select 1 from public.financials_documents as stored
         where stored.entity_kind = 'symbol' and stored.entity_key = prewarm.symbol
           and stored.source = 'tradingview' and stored.schema_version = $2
      )
         or ($3::boolean and exists (
        select 1 from public.financials_symbols as known
         where known.symbol = prewarm.symbol and known.view_kind = 'company'
           and known.identity_checked_at is null
      ))
     on conflict (symbol) do update set ${raiseRequestAssignments('3', ACCEPTS_REQUEST)}
      where ${ACCEPTS_REQUEST} and s.requested_at is null`,
    [options.count, FINANCIALS_SCHEMA_VERSION, options.secEnabled],
  );
  return result.rowCount ?? 0;
};

// ---------------------------------------------------------------------------------------------
// Prune
// ---------------------------------------------------------------------------------------------

export interface FinancialsPruneResult {
  symbols: number;
  documents: number;
  filers: number;
}

/**
 * Deletes symbol rows not viewed for `unviewedForMs`, outside the prewarm set (the `prewarmCount`
 * largest listings) and not under a live lease, then every document and filer row that no
 * remaining symbol row maps to. A CIK's SEC document is shared by its share classes, so it is
 * deleted only when no symbol with that CIK is left: none was viewed and none is prewarmed.
 *
 * Separate statements, so the orphan deletes see the symbol delete. Each step is safe on its own:
 * an interrupted prune is finished by the next one.
 */
export const pruneFinancialsEntities = async (
  db: DbQueryExecutor,
  options: { unviewedForMs: number; prewarmCount: number },
): Promise<FinancialsPruneResult> => {
  const symbols = await db.query(
    `delete from public.financials_symbols as s
      where s.last_viewed_at < now() - make_interval(secs => $1::double precision)
        and (s.locked_until is null or s.locked_until <= now())
        and s.symbol not in (select prewarm.symbol from (${prewarmSetSql('$2')}) as prewarm)`,
    [options.unviewedForMs / 1_000, options.prewarmCount],
  );
  const symbolDocuments = await db.query(
    `delete from public.financials_documents as stored
      where stored.entity_kind = 'symbol'
        and not exists (
          select 1 from public.financials_symbols as s where s.symbol = stored.entity_key
        )`,
  );
  const filerDocuments = await db.query(
    `delete from public.financials_documents as stored
      where stored.entity_kind = 'cik'
        and not exists (select 1 from public.financials_symbols as s where s.cik = stored.entity_key)`,
  );
  const filers = await db.query(
    `delete from public.financials_filers as filer
      where not exists (select 1 from public.financials_symbols as s where s.cik = filer.cik)`,
  );
  return {
    symbols: symbols.rowCount ?? 0,
    documents: (symbolDocuments.rowCount ?? 0) + (filerDocuments.rowCount ?? 0),
    filers: filers.rowCount ?? 0,
  };
};

// ---------------------------------------------------------------------------------------------
// Symbol directory reads
// ---------------------------------------------------------------------------------------------

export interface FinancialsListing {
  symbol: string;
  exchange: string;
  instrumentType: string;
  /** `null` until a directory pass writes the row's typespecs. */
  typespecs: string[] | null;
  viewKind: FinancialsListingViewKind;
}

/** The directory row behind a symbol, or `null` when the symbol is not listed. */
export const selectFinancialsListing = async (
  db: DbQueryExecutor,
  symbol: string,
): Promise<FinancialsListing | null> => {
  const result = await db.query(
    `select symbol, exchange, instrument_type, instrument_typespecs as typespecs
       from public.symbol_directory where symbol = $1`,
    [symbol],
  );
  const row = result.rows[0] as Record<string, unknown> | undefined;
  if (!row) return null;
  const instrumentType = String(row.instrument_type);
  const typespecs =
    row.typespecs === null ? null : (row.typespecs as string[]).filter((spec) => spec !== '');
  return {
    symbol: String(row.symbol),
    exchange: String(row.exchange),
    instrumentType,
    typespecs,
    viewKind: resolveFinancialsViewKind(instrumentType, typespecs),
  };
};

/**
 * The subset of `symbols` the directory lists as a common stock or depositary receipt, for
 * `isMultiClassIssuer`: TradingView types notes and preferreds that SEC lists under a company's
 * CIK (SOJD, GOOGM) as preferred, and lists ETNs as funds.
 */
export const selectCommonStockSymbols = async (
  db: DbQueryExecutor,
  symbols: readonly string[],
): Promise<Set<string>> => {
  if (symbols.length === 0) return new Set();
  const result = await db.query(
    `select symbol from public.symbol_directory
      where symbol = any($1::text[])
        and instrument_type in ('stock', 'dr')
        and not ('preferred' = any(coalesce(instrument_typespecs, '{}')))`,
    [symbols],
  );
  return new Set((result.rows as Array<{ symbol: string }>).map((row) => row.symbol));
};
