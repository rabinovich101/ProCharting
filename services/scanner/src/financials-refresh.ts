import {
  FINANCIALS_SCHEMA_VERSION,
  SEC_STATEMENTS_CONTENT_REVISION,
  type SecInstanceShareCounts,
  type SecStatementsDocument,
  type TradingViewHistoryDocument,
} from '../../../packages/scanner-core/src/financials/document.ts';
import { toTradingViewTicker } from '../../../packages/scanner-core/src/financials/identity.ts';
import { normalizeCompanyFacts } from '../../../packages/scanner-core/src/financials/normalize-company-facts.ts';
import { normalizeTradingViewFundScan } from '../../../packages/scanner-core/src/financials/normalize-tradingview-fund-scan.ts';
import { normalizeTradingViewHistory } from '../../../packages/scanner-core/src/financials/normalize-tradingview-history.ts';
import { findSecPredecessorCik } from '../../../packages/scanner-core/src/financials/sec-identity.ts';

import type { Db } from './db.ts';
import {
  completeFinancialsRefresh,
  confirmFinancialsFiler,
  confirmReadyFinancialsDocument,
  confirmReadyFundScanDocument,
  postponeFinancialsRefresh,
  releaseFinancialsRefresh,
  selectCommonStockSymbols,
  selectFinancialsListing,
  selectSecFilerRefreshState,
  stampTradingViewChecked,
  updateFinancialsIdentity,
  writeFinancialsDocument,
  writeSecFilerDocument,
  type FinancialsClaim,
  type FinancialsIdentity,
  type FinancialsListing,
} from './financials-db.ts';
import { refreshFundDocuments, refreshFundSeriesDocuments } from './financials-fund-sources.ts';
import {
  readSourceStates,
  refreshQuoteDocuments,
  refreshYahooDividends,
  type FinancialsSourcesContext,
  type SourceStepContext,
  type SourceWork,
} from './financials-sources.ts';
import { getQuietWindowRemainingMs, isInQuietWindow } from './quiet-window.ts';
import {
  findSecListing,
  isMultiClassIssuer,
  listShareClassCandidates,
  parseRetryAfterMs,
  SEC_SERVER_ERROR_PAUSE_MS,
  SecRequestError,
  SecUnavailableError,
  type SecEdgarClient,
  type SecFilerSummary,
  type SecPeriodicFiling,
  type SecTickerMap,
} from './sec-edgar.ts';
import { collectInstanceShareCounts } from './sec-xbrl-instance.ts';
import { TradingViewRequestError } from './tradingview.ts';

/**
 * One pass of the financials worker over a batch of claimed symbols:
 *
 * 1. Identity: exchange and view kind from the symbol directory, CIK and share classes from SEC's
 *    ticker map.
 * 2. TradingView: one request for the whole batch, one document per symbol.
 * 3. SEC: per distinct CIK, one at a time through the client's gate. The submissions file names
 *    the newest 10-K/10-Q; companyfacts is downloaded only when that filing is not the one the
 *    stored document was built from (with a successor filer's predecessor's, and the 10-Q
 *    instances its quarter-end share counts need).
 * 4. Every claim is completed, released as a failure, or handed back for later.
 *
 * TradingView's quote websocket (after the scan write, before SEC), a fund's session of it (after
 * the quote's) and Yahoo's dividends (after SEC) run beside the claim: their outcomes never
 * complete, fail or postpone it (`financials-sources.ts`, `financials-fund-sources.ts`). A fund's
 * scan asks the fund columns in a request of its own; it files no SEC statements.
 *
 * A source that cannot be asked for a reason that is not the symbol's (the worker is stopping,
 * SEC's circuit is open, SEC's ticker map cannot be read, a TradingView request failed as a whole,
 * the quiet window began) hands the claim back without counting an attempt. Only a failure tied
 * to one symbol counts: its own SEC request, its TradingView row, its normalizer or its writes.
 * TradingView never waits on SEC: with SEC disabled the statements part is skipped and the claim
 * completes on TradingView alone.
 */

/**
 * A document confirmed longer ago than this is stale: a view asks for a refresh, and the worker's
 * viewed-symbol trigger re-queues it.
 */
export const FINANCIALS_DOCUMENT_STALE_MS = 24 * 3_600_000;

/** How long the worker leaves TradingView alone after a request failed as a whole. */
export const TRADINGVIEW_FAILURE_PAUSE_MS = 2 * 60_000;
/** The longest `Retry-After` honoured; a larger value would stop TradingView financials for days. */
const TRADINGVIEW_MAX_PAUSE_MS = 3_600_000;

/**
 * companyfacts can lag the submissions file (SEC's XBRL processing delay, longer at peak filing
 * times). A newest filing the rebuilt document does not cite is accepted anyway once it is this old:
 * a 10-K/A that only adds Part III never appears in the statements.
 */
export const SEC_COMPANY_FACTS_LAG_LIMIT_MS = 7 * 24 * 3_600_000;

/** The prewarm trigger's priority; a view lowers a pending request below it. */
const PREWARM_PRIORITY = 3;

export type FinancialsSecClient = Pick<
  SecEdgarClient,
  | 'enabled'
  | 'requestsSent'
  | 'getTickerMap'
  | 'fetchFilerSummary'
  | 'fetchCompanyFacts'
  | 'fetchQuarterlyReportInstance'
>;

export type FetchFinancialsHistory = (
  tickers: string[],
  signal: AbortSignal,
) => Promise<Map<string, unknown[]>>;

export interface FinancialsRefreshContext {
  db: Db;
  sec: FinancialsSecClient;
  fetchHistory: FetchFinancialsHistory;
  /** The same scan with `FUND_SCAN_COLUMNS`, for the batch's funds. */
  fetchFundScan: FetchFinancialsHistory;
  /** Aborted when the worker stops: unfinished claims are handed back, not failed. */
  signal: AbortSignal;
  now: () => number;
  /** Called before each SEC filer, so a pass slowed by SEC keeps the worker's heartbeat fresh. */
  beat: () => Promise<void>;
  /** The quote and Yahoo sources; absent or `null` while migration 045 is missing. */
  sources?: FinancialsSourcesContext | null;
}

export interface TradingViewPause {
  delayMs: number;
  /** Why the request failed, for the worker's log. */
  error: string;
}

export interface FinancialsBatchSummary {
  completed: number;
  failed: number;
  postponed: number;
  tradingviewRequests: number;
  /** Set when the TradingView request failed as a whole: the worker sends none until it ends. */
  tradingviewPause: TradingViewPause | null;
  /** The first failure, for the run row. */
  firstError: string | null;
  /** Quote sockets opened and tickers asked, and Yahoo chart requests, in this pass. */
  quoteSessions: number;
  quoteSymbols: number;
  yahooRequests: number;
  /** Fund sockets opened and tickers asked in this pass. */
  fundSessions: number;
  fundSymbols: number;
  /** Fund series (chart) sockets opened and funds asked in this pass. */
  fundSeriesSessions: number;
  fundSeriesSymbols: number;
  /**
   * Per-symbol quote, fund and Yahoo failures and per-filer 10-Q instance failures (all outside
   * the claim), and the first of them.
   */
  sourceFailures: number;
  firstSourceError: string | null;
}

interface SecFiler {
  cik: string;
  multiClassIssuer: boolean;
}

type PartOutcome =
  | { kind: 'pending' }
  | { kind: 'done' }
  | { kind: 'failed'; error: string }
  | { kind: 'postponed'; delayMs: number };

const PENDING: PartOutcome = { kind: 'pending' };
const DONE: PartOutcome = { kind: 'done' };
/** Retry at once: the cause (a stop) says nothing about the symbol. */
const HANDED_BACK: PartOutcome = { kind: 'postponed', delayMs: 0 };

interface ClaimWork {
  claim: FinancialsClaim;
  /** `null` when the directory no longer lists the symbol: nothing is fetched for it. */
  listing: FinancialsListing | null;
  ticker: string;
  cik: string | null;
  multiClassIssuer: boolean;
  tradingview: PartOutcome;
  statements: PartOutcome;
}

const readErrorMessage = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

const yieldToEventLoop = (): Promise<void> =>
  new Promise<void>((resolve) => {
    setImmediate(resolve);
  });

const toIsoDate = (epochMs: number | null | undefined): string | null =>
  typeof epochMs === 'number' && Number.isFinite(epochMs)
    ? new Date(epochMs).toISOString().slice(0, 10)
    : null;

/** The latest statement period TradingView reports on, quarterly first. */
const readTradingViewAsOf = (document: TradingViewHistoryDocument | null): string | null =>
  toIsoDate(document?.scalars.fiscal_period_end_fq ?? document?.scalars.fiscal_period_end_fy);

/** The latest period end in the document; ISO dates compare as text. */
const readSecAsOf = (document: SecStatementsDocument | null): string | null => {
  if (document === null) return null;
  const ends = [...document.periods.annual, ...document.periods.quarterly].map(
    (period) => period.end,
  );
  return ends.length === 0 ? null : ends.reduce((latest, end) => (end > latest ? end : latest));
};

/**
 * The statements part of one filer failed. An open circuit is not the symbol's fault, so the claim
 * waits for the circuit to close; anything else counts: the filer's own SEC request (the one that
 * hit a 5xx or a timeout opened the circuit for the rest), an unreadable body, the normalizer, a
 * database write. Only SEC's own errors are labelled `SEC:`.
 */
const readSecOutcome = (context: FinancialsRefreshContext, error: unknown): PartOutcome => {
  if (context.signal.aborted) return HANDED_BACK;
  if (error instanceof SecUnavailableError && error.retryAt !== null) {
    return { kind: 'postponed', delayMs: Math.max(0, error.retryAt - context.now()) };
  }
  const message = readErrorMessage(error);
  const fromSec = error instanceof SecRequestError || error instanceof SecUnavailableError;
  return { kind: 'failed', error: fromSec ? `SEC: ${message}` : message };
};

/**
 * SEC's ticker map is one file for every symbol, so failing to read it is never a symbol's fault:
 * the claims wait for the circuit to close, or for the pause a server error would have opened.
 */
const readTickerMapOutcome = (context: FinancialsRefreshContext, error: unknown): PartOutcome => {
  if (context.signal.aborted) return HANDED_BACK;
  const retryAt =
    error instanceof SecUnavailableError && error.retryAt !== null
      ? error.retryAt
      : context.now() + SEC_SERVER_ERROR_PAUSE_MS;
  return { kind: 'postponed', delayMs: Math.max(0, retryAt - context.now()) };
};

// ---------------------------------------------------------------------------------------------
// 1. Identity
// ---------------------------------------------------------------------------------------------

/** CIK and share classes from the ticker map; the directory confirms which tickers are common. */
const applySecIdentities = async (
  context: FinancialsRefreshContext,
  companies: readonly ClaimWork[],
  tickerMap: SecTickerMap,
): Promise<void> => {
  const candidatesByCik = new Map<string, string[]>();
  for (const work of companies) {
    work.cik = findSecListing(tickerMap, work.claim.symbol)?.cik ?? null;
    if (work.cik !== null) {
      candidatesByCik.set(work.cik, listShareClassCandidates(tickerMap, work.cik));
    }
  }
  const commonStocks = await selectCommonStockSymbols(context.db, [
    ...new Set([...candidatesByCik.values()].flat()),
  ]);
  for (const work of companies) {
    const candidates = work.cik === null ? undefined : candidatesByCik.get(work.cik);
    work.multiClassIssuer =
      candidates !== undefined &&
      isMultiClassIssuer(candidates, (symbol) => commonStocks.has(symbol));
    // No SEC filer: the statements come from TradingView.
    if (work.cik === null && work.statements.kind === 'pending') work.statements = DONE;
  }
};

/**
 * Reads each claim's directory row and resolves its CIK. Only a company has one: a fund's view
 * never reads SEC statements, and a stored CIK would have the viewed-symbol trigger wait for an
 * SEC document that is never fetched. While SEC is disabled a company's CIK is not looked up, so
 * its identity is left as it was (unchecked for a new row) and the first pass with SEC enabled
 * resolves it. When the ticker map cannot be read, nothing is stored (a wiped CIK would switch a
 * filer's statements to TradingView) and the statements part waits.
 */
const resolveClaimIdentities = async (
  context: FinancialsRefreshContext,
  claims: readonly FinancialsClaim[],
): Promise<ClaimWork[]> => {
  const works: ClaimWork[] = [];
  for (const claim of claims) {
    const listing = await selectFinancialsListing(context.db, claim.symbol);
    const isCompany = listing?.viewKind === 'company';
    works.push({
      claim,
      listing,
      ticker: toTradingViewTicker(listing?.exchange ?? claim.exchange, claim.symbol),
      cik: isCompany ? claim.cik : null,
      multiClassIssuer: isCompany && claim.multiClassIssuer,
      tradingview: isCompany || listing?.viewKind === 'fund' ? PENDING : DONE,
      statements: isCompany && context.sec.enabled ? PENDING : DONE,
    });
  }

  const listed = works.filter((work) => work.listing !== null);
  if (works.some((work) => work.statements.kind === 'pending')) {
    let tickerMap: SecTickerMap;
    try {
      tickerMap = await context.sec.getTickerMap(context.signal);
    } catch (error) {
      const outcome = readTickerMapOutcome(context, error);
      for (const work of works) {
        if (work.statements.kind === 'pending') work.statements = outcome;
      }
      return works;
    }
    await applySecIdentities(
      context,
      listed.filter((work) => work.listing?.viewKind === 'company'),
      tickerMap,
    );
  }
  await updateFinancialsIdentity(
    context.db,
    listed.map((work): FinancialsIdentity => {
      const viewKind = work.listing?.viewKind ?? work.claim.viewKind;
      return {
        symbol: work.claim.symbol,
        exchange: work.listing?.exchange ?? work.claim.exchange,
        // Parked until a view finds it typed: as `none`, no trigger raises it again.
        viewKind: viewKind === 'untyped' ? 'none' : viewKind,
        cik: work.cik,
        multiClassIssuer: work.multiClassIssuer,
        checked: viewKind !== 'company' || context.sec.enabled,
      };
    }),
  );
  return works;
};

// ---------------------------------------------------------------------------------------------
// 2. TradingView
// ---------------------------------------------------------------------------------------------

/**
 * Stores TradingView's answer for one symbol. "Nothing" never replaces a ready document: the
 * scanner leaves a ticker out of one response now and then, and the directory (fed by the same
 * provider) removes a symbol that is really gone.
 */
const storeTradingViewDocument = async (
  db: Db,
  symbol: string,
  document: TradingViewHistoryDocument | null,
): Promise<void> => {
  if (document === null && (await confirmReadyFinancialsDocument(db, 'tradingview', symbol))) {
    return;
  }
  await writeFinancialsDocument(db, {
    source: 'tradingview',
    entityKey: symbol,
    document,
    asOf: readTradingViewAsOf(document),
  });
};

/**
 * Stores a fund's scan document. A ticker left out of the answer keeps a stored fund scan document;
 * with none stored it is written with every figure `null`, never `empty`: a fund's `empty` row is
 * one written before Phase 6, which the view reads as missing.
 */
const storeFundScanDocument = async (
  db: Db,
  work: ClaimWork,
  row: unknown[] | undefined,
): Promise<void> => {
  if (row === undefined && (await confirmReadyFundScanDocument(db, work.claim.symbol))) return;
  await writeFinancialsDocument(db, {
    source: 'tradingview',
    entityKey: work.claim.symbol,
    document: normalizeTradingViewFundScan(work.ticker, row ?? null),
    asOf: null,
  });
};

/** A failed request's `Retry-After` when it sent one, capped; otherwise the fixed pause. */
const readTradingViewPauseMs = (error: unknown, nowMs: number): number => {
  const retryAfterMs =
    error instanceof TradingViewRequestError ? parseRetryAfterMs(error.retryAfter, nowMs) : null;
  return Math.min(retryAfterMs ?? TRADINGVIEW_FAILURE_PAUSE_MS, TRADINGVIEW_MAX_PAUSE_MS);
};

interface TradingViewRefresh {
  requests: number;
  pause: TradingViewPause | null;
  /** The companies' request failed as a whole: their claims wait out `pause` (I6). */
  companiesPaused: boolean;
}

/**
 * One request for a group of claims (the companies' or the funds'). A request that fails as a
 * whole (an HTTP error, a timeout, an unreadable answer) is TradingView's fault: every claim of the
 * group waits out the pause uncounted. A row that cannot be normalized or stored fails its own
 * symbol only.
 */
const refreshTradingViewGroup = async (
  context: FinancialsRefreshContext,
  pending: readonly ClaimWork[],
  fetchRows: FetchFinancialsHistory,
  store: (work: ClaimWork, row: unknown[] | undefined) => Promise<void>,
): Promise<TradingViewPause | null> => {
  let rows: Map<string, unknown[]>;
  try {
    rows = await fetchRows(
      pending.map((work) => work.ticker),
      context.signal,
    );
  } catch (error) {
    const pause = context.signal.aborted
      ? null
      : {
          delayMs: readTradingViewPauseMs(error, context.now()),
          error: `TradingView: ${readErrorMessage(error)}`,
        };
    const outcome: PartOutcome =
      pause === null ? HANDED_BACK : { kind: 'postponed', delayMs: pause.delayMs };
    for (const work of pending) work.tradingview = outcome;
    return pause;
  }
  for (const work of pending) {
    if (context.signal.aborted) {
      work.tradingview = HANDED_BACK;
      continue;
    }
    try {
      await store(work, rows.get(work.ticker));
      work.tradingview = DONE;
    } catch (error) {
      work.tradingview = context.signal.aborted
        ? HANDED_BACK
        : { kind: 'failed', error: readErrorMessage(error) };
    }
    await yieldToEventLoop();
  }
  return null;
};

/**
 * TradingView for every claim that needs it: one request for the companies (history columns), then
 * one for the funds (fund columns; the worker spaces the two like passes). A request that fails as
 * a whole pauses TradingView: its claims wait out the pause, and after a failed companies' request
 * the funds' is not sent and its claims wait too. A failed funds' request postpones the funds'
 * claims only: the companies' are done.
 */
const refreshTradingView = async (
  context: FinancialsRefreshContext,
  works: readonly ClaimWork[],
): Promise<TradingViewRefresh> => {
  const pending = works.filter((work) => work.tradingview.kind === 'pending');
  const funds = pending.filter((work) => work.listing?.viewKind === 'fund');
  const companies = pending.filter((work) => work.listing?.viewKind !== 'fund');
  let requests = 0;
  let pause: TradingViewPause | null = null;
  if (companies.length > 0) {
    requests += 1;
    pause = await refreshTradingViewGroup(context, companies, context.fetchHistory, (work, row) =>
      storeTradingViewDocument(
        context.db,
        work.claim.symbol,
        row ? normalizeTradingViewHistory(work.ticker, row) : null,
      ),
    );
  }
  const companiesPaused = pause !== null;
  if (funds.length > 0 && pause !== null) {
    const waiting: PartOutcome = { kind: 'postponed', delayMs: pause.delayMs };
    for (const work of funds) work.tradingview = waiting;
  } else if (funds.length > 0 && !context.signal.aborted) {
    requests += 1;
    pause = await refreshTradingViewGroup(context, funds, context.fetchFundScan, (work, row) =>
      storeFundScanDocument(context.db, work, row),
    );
  }
  await stampTradingViewChecked(
    context.db,
    pending.filter((work) => work.tradingview.kind === 'done').map((work) => work.claim.symbol),
  );
  return { requests, pause, companiesPaused };
};

// ---------------------------------------------------------------------------------------------
// 3. SEC
// ---------------------------------------------------------------------------------------------

interface SecDocumentBuild {
  document: SecStatementsDocument | null;
  /** Why the 10-Q instance reads stopped early, for the worker's log; `null` when they did not. */
  instanceError: string | null;
}

/**
 * One filer's companyfacts body at a time (a large filer's is tens of MB once parsed), with its
 * predecessor's for a successor filer (`findSecPredecessorCik`). A quarter with no common share
 * count then reads the 10-Q instances `collectInstanceShareCounts` picks, each once: the document
 * keeps every read, and the next build starts from the stored document's. A failed instance
 * request ends the reads and keeps the document; its 10-Q is read at a later rebuild.
 */
const buildSecDocument = async (
  context: FinancialsRefreshContext,
  filer: SecFiler,
  summary: SecFilerSummary,
  storedReads: readonly SecInstanceShareCounts[],
): Promise<SecDocumentBuild> => {
  const companyFacts = await context.sec.fetchCompanyFacts(filer.cik, context.signal);
  if (companyFacts === null) return { document: null, instanceError: null };
  const predecessorCik = findSecPredecessorCik(filer.cik);
  const predecessorCompanyFacts =
    predecessorCik === null
      ? undefined
      : await context.sec.fetchCompanyFacts(predecessorCik, context.signal);
  const normalize = (
    instanceShareCounts: readonly SecInstanceShareCounts[],
  ): SecStatementsDocument | null =>
    normalizeCompanyFacts(companyFacts, {
      cik: filer.cik,
      entityName: summary.entityName || undefined,
      multiClassIssuer: filer.multiClassIssuer,
      predecessorCompanyFacts: predecessorCompanyFacts ?? undefined,
      instanceShareCounts,
    });
  const document = normalize(storedReads);
  if (document === null) return { document: null, instanceError: null };
  const { reads, failure } = await collectInstanceShareCounts(
    document,
    summary.quarterlyReports,
    storedReads,
    {
      multiClassIssuer: filer.multiClassIssuer,
      fetchInstance: (report) =>
        context.sec.fetchQuarterlyReportInstance(filer.cik, report, context.signal),
      signal: context.signal,
    },
  );
  return {
    document: reads.length === storedReads.length ? document : normalize(reads),
    instanceError:
      failure === null
        ? null
        : `SEC 10-Q instance ${failure.accession}: ${readErrorMessage(failure.error)}`,
  };
};

/**
 * The accession to store with a rebuilt document: the newest periodic filing once the document
 * cites it, or once it is older than `SEC_COMPANY_FACTS_LAG_LIMIT_MS`. Until then the previous
 * accession stays, so the next refresh downloads companyfacts again instead of taking the filing
 * as already read.
 */
const chooseStoredAccession = (
  filing: SecPeriodicFiling | null,
  document: SecStatementsDocument | null,
  previous: string | null,
  nowMs: number,
): string | null => {
  if (filing === null) return null;
  const cited =
    document !== null &&
    [...document.periods.annual, ...document.periods.quarterly].some(
      (period) => period.accession === filing.accession,
    );
  const settled = nowMs - Date.parse(filing.filed) >= SEC_COMPANY_FACTS_LAG_LIMIT_MS;
  return cited || settled ? filing.accession : previous;
};

/**
 * Brings one filer's document up to date: one submissions request, and companyfacts only when the
 * newest periodic filing is not the one the stored document (in the current schema) was built
 * from, or when a ready document predates `SEC_STATEMENTS_CONTENT_REVISION`. An empty document has
 * no revision to raise: re-reading it for one would download every 20-F filer's companyfacts at
 * each refresh. A filer whose companyfacts yield nothing keeps a ready document it already has; its
 * accession is not stored, so the next pass asks again. A change in the filer's listed share
 * classes alone does not rebuild the document; its next 10-K or 10-Q does.
 * @returns Why the build's 10-Q instance reads stopped early, or `null`.
 */
const refreshSecFiler = async (
  context: FinancialsRefreshContext,
  filer: SecFiler,
): Promise<string | null> => {
  const { cik } = filer;
  const summary = await context.sec.fetchFilerSummary(cik, context.signal);
  const filing = summary?.latestPeriodicFiling ?? null;
  const accession = filing?.accession ?? null;
  const stored = await selectSecFilerRefreshState(context.db, cik);
  const upToDate =
    stored.filerKnown &&
    stored.latestPeriodicAccession === accession &&
    stored.documentStatus !== null &&
    stored.documentSchemaVersion === FINANCIALS_SCHEMA_VERSION &&
    (stored.documentStatus !== 'ready' ||
      (stored.documentContentRevision ?? 1) >= SEC_STATEMENTS_CONTENT_REVISION);
  if (upToDate) {
    await confirmFinancialsFiler(context.db, cik);
    return null;
  }
  const { document, instanceError } =
    summary === null
      ? { document: null, instanceError: null }
      : await buildSecDocument(context, filer, summary, stored.instanceShareCounts);
  if (document === null && stored.documentStatus === 'ready') {
    await confirmFinancialsFiler(context.db, cik);
    return null;
  }
  await writeSecFilerDocument(context.db, {
    cik,
    latestPeriodicAccession: chooseStoredAccession(
      filing,
      document,
      stored.latestPeriodicAccession,
      context.now(),
    ),
    document,
    asOf: readSecAsOf(document),
  });
  return instanceError;
};

/** Filers whose 10-Q instance reads stopped on a failed request, and the first reason. */
interface SecInstanceStep {
  failed: number;
  firstError: string | null;
}

/**
 * Each distinct CIK once, in claim order; share classes of one filer share its document. A filer
 * whose instance reads stopped early still completes: it counts here, outside the claim.
 */
const refreshSecFilers = async (
  context: FinancialsRefreshContext,
  works: readonly ClaimWork[],
): Promise<SecInstanceStep> => {
  const worksByCik = new Map<string, ClaimWork[]>();
  for (const work of works) {
    if (work.statements.kind !== 'pending' || work.cik === null) continue;
    const group = worksByCik.get(work.cik);
    if (group) group.push(work);
    else worksByCik.set(work.cik, [work]);
  }
  const settlePending = (outcome: PartOutcome): void => {
    for (const work of works) {
      if (work.statements.kind === 'pending') work.statements = outcome;
    }
  };
  const instances: SecInstanceStep = { failed: 0, firstError: null };

  for (const [cik, group] of worksByCik) {
    if (context.signal.aborted) return instances;
    const now = context.now();
    if (isInQuietWindow(now)) {
      settlePending({ kind: 'postponed', delayMs: getQuietWindowRemainingMs(now) });
      return instances;
    }
    await context.beat();
    try {
      // Every share class of a filer has the same CIK, so they agree on the flag.
      const multiClassIssuer = group.some((work) => work.multiClassIssuer);
      const instanceError = await refreshSecFiler(context, { cik, multiClassIssuer });
      for (const work of group) work.statements = DONE;
      if (instanceError !== null) {
        instances.failed += 1;
        instances.firstError ??= instanceError;
      }
    } catch (error) {
      const outcome = readSecOutcome(context, error);
      for (const work of group) work.statements = outcome;
      // An open circuit or a stop applies to every filer still waiting, not just this one.
      if (outcome.kind === 'postponed') {
        settlePending(outcome);
        return instances;
      }
    }
    await yieldToEventLoop();
  }
  return instances;
};

// ---------------------------------------------------------------------------------------------
// 4. Settle
// ---------------------------------------------------------------------------------------------

/** A failure in either part counts; otherwise the longest postponement wins. */
const combineOutcomes = (parts: readonly PartOutcome[]): PartOutcome => {
  const settled = parts.map((part) => (part.kind === 'pending' ? HANDED_BACK : part));
  const failures = settled.flatMap((part) => (part.kind === 'failed' ? [part.error] : []));
  if (failures.length > 0) return { kind: 'failed', error: failures.join('; ') };
  const delays = settled.flatMap((part) => (part.kind === 'postponed' ? [part.delayMs] : []));
  return delays.length > 0 ? { kind: 'postponed', delayMs: Math.max(...delays) } : DONE;
};

const settleClaims = async (
  db: Db,
  works: readonly ClaimWork[],
): Promise<Pick<FinancialsBatchSummary, 'completed' | 'failed' | 'postponed' | 'firstError'>> => {
  const completed: FinancialsClaim[] = [];
  const failures = new Map<string, FinancialsClaim[]>();
  const postponements = new Map<number, string[]>();
  for (const work of works) {
    const outcome = combineOutcomes([work.tradingview, work.statements]);
    if (outcome.kind === 'failed') {
      failures.set(outcome.error, [...(failures.get(outcome.error) ?? []), work.claim]);
    } else if (outcome.kind === 'postponed') {
      postponements.set(outcome.delayMs, [
        ...(postponements.get(outcome.delayMs) ?? []),
        work.claim.symbol,
      ]);
    } else {
      completed.push(work.claim);
    }
  }
  await completeFinancialsRefresh(db, completed);
  for (const [error, claims] of failures) await releaseFinancialsRefresh(db, claims, error);
  for (const [delayMs, symbols] of postponements) {
    await postponeFinancialsRefresh(db, symbols, delayMs);
  }
  const failed = [...failures.values()].reduce((total, claims) => total + claims.length, 0);
  return {
    completed: completed.length,
    failed,
    postponed: works.length - completed.length - failed,
    firstError: failures.keys().next().value ?? null,
  };
};

const NO_QUOTE_STEP = { sessions: 0, symbols: 0, failed: 0, firstError: null };
const NO_FUND_STEP = NO_QUOTE_STEP;
const NO_YAHOO_STEP = { requests: 0, failed: 0, firstError: null };

/** Refreshes one claimed batch end to end and settles every claim in it. */
export const refreshFinancialsBatch = async (
  context: FinancialsRefreshContext,
  claims: readonly FinancialsClaim[],
): Promise<FinancialsBatchSummary> => {
  const works = await resolveClaimIdentities(context, claims);
  const tradingview = await refreshTradingView(context, works);
  const sources = context.sources ?? null;
  const sourceContext: SourceStepContext | null =
    sources === null
      ? null
      : {
          db: context.db,
          signal: context.signal,
          now: context.now,
          beat: context.beat,
          sources,
          documentStaleMs: FINANCIALS_DOCUMENT_STALE_MS,
        };
  // A prewarm claim (priority 3) refreshes the scan and SEC documents only: a prewarmed symbol's
  // first view is over a day after its scan document, so it fetches the quote then, and a burst
  // of prewarm passes never spends the quote socket's hourly budget.
  const sourceWorks = works
    .filter((work) => work.claim.priority < PREWARM_PRIORITY)
    .map(
      (work): SourceWork => ({
        symbol: work.claim.symbol,
        ticker: work.ticker,
        listing: work.listing,
      }),
    );
  // After the scan write, so the quote step reads the release date this pass just stored.
  const states = sourceContext === null ? null : await readSourceStates(sourceContext, sourceWorks);
  const quote =
    sourceContext === null
      ? NO_QUOTE_STEP
      : await refreshQuoteDocuments(sourceContext, sourceWorks, states, {
          scanPaused: tradingview.companiesPaused,
        });
  // The funds' session; the quote step wrote nothing it reads.
  const fund =
    sourceContext === null
      ? NO_FUND_STEP
      : await refreshFundDocuments(sourceContext, sourceWorks, states, {
          scanPaused: tradingview.pause !== null,
        });
  // The funds' AUM and flows, on the chart socket.
  const fundSeries =
    sourceContext === null
      ? NO_FUND_STEP
      : await refreshFundSeriesDocuments(sourceContext, sourceWorks, states, {
          scanPaused: tradingview.pause !== null,
        });
  const secInstances = await refreshSecFilers(context, works);
  // After SEC: a slow Yahoo never delays Statements.
  const yahoo =
    sourceContext === null
      ? NO_YAHOO_STEP
      : await refreshYahooDividends(sourceContext, sourceWorks);
  return {
    ...(await settleClaims(context.db, works)),
    tradingviewRequests: tradingview.requests,
    tradingviewPause: tradingview.pause,
    quoteSessions: quote.sessions,
    quoteSymbols: quote.symbols,
    yahooRequests: yahoo.requests,
    fundSessions: fund.sessions,
    fundSymbols: fund.symbols,
    fundSeriesSessions: fundSeries.sessions,
    fundSeriesSymbols: fundSeries.symbols,
    sourceFailures:
      quote.failed + fund.failed + fundSeries.failed + secInstances.failed + yahoo.failed,
    firstSourceError:
      quote.firstError ??
      fund.firstError ??
      fundSeries.firstError ??
      secInstances.firstError ??
      yahoo.firstError,
  };
};
