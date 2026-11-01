import {
  TRADINGVIEW_FUND_CONTENT_REVISION,
  TRADINGVIEW_FUND_SERIES_CONTENT_REVISION,
  TRADINGVIEW_QUOTE_CONTENT_REVISION,
} from '../../../packages/scanner-core/src/financials/document.ts';
import { normalizeTradingViewFund } from '../../../packages/scanner-core/src/financials/normalize-tradingview-fund.ts';
import { normalizeTradingViewQuote } from '../../../packages/scanner-core/src/financials/normalize-tradingview-quote.ts';
import { FUND_SCAN_COLUMNS } from '../../../packages/scanner-core/src/financials/tradingview-fund-fields.ts';
import { normalizeYahooDividends } from '../../../packages/scanner-core/src/financials/normalize-yahoo-dividends.ts';

import { CancellableSleep } from './cancellable-sleep.ts';
import type { Db } from './db.ts';
import {
  claimFinancialsRefresh,
  deleteOldFinancialsRuns,
  enqueueEarningsRefresh,
  enqueuePrewarmRefresh,
  enqueueViewedStaleRefresh,
  finishFinancialsRun,
  postponeFinancialsRefresh,
  pruneFinancialsEntities,
  releaseFinancialsRefresh,
  startFinancialsRun,
  writeFinancialsHeartbeat,
  type FinancialsClaim,
  type FinancialsWorkerState,
} from './financials-db.ts';
import {
  FINANCIALS_DOCUMENT_STALE_MS,
  refreshFinancialsBatch,
  type FinancialsBatchSummary,
  type FinancialsSecClient,
} from './financials-refresh.ts';
import type {
  FinancialsFundSeriesClient,
  FinancialsQuoteClient,
  FinancialsSourcesContext,
  FinancialsSymbolDescriptionClient,
  FinancialsSymbolLogoClient,
  FinancialsYahooClient,
  GatedSource,
  NormalizeTradingViewFund,
  NormalizeTradingViewQuote,
  NormalizeYahooDividends,
  SourceStatusSnapshot,
} from './financials-sources.ts';
import {
  enqueueFinancialsFundViewedRefresh,
  enqueueFinancialsQuoteViewedRefresh,
  isSourceSchemaError,
  probeFinancialsFundSchema,
  probeFinancialsSourceSchema,
  selectFinancialsSourceStatus,
  selectFundSourceRunCounts,
  selectSourceRunCounts,
  writeFinancialsRunFundCounts,
  writeFinancialsRunSourceCounts,
  writeFinancialsSourceStatus,
} from './financials-sources-db.ts';
import { getQuietWindowRemainingMs, isInQuietWindow } from './quiet-window.ts';
import { SecEdgarClient } from './sec-edgar.ts';
import {
  fetchFinancialsHistory,
  FINANCIALS_HISTORY_TICKER_LIMIT,
  type FinancialsHistoryFetchOptions,
} from './tradingview.ts';
import { TradingViewFundSeriesClient } from './tradingview-fund-series.ts';
import {
  createNodeQuoteSocket,
  createSocketSpacing,
  FUND_QUOTE_SESSION,
  TradingViewQuoteClient,
  type QuoteSocketFactory,
} from './tradingview-quote.ts';
import { TradingViewSymbolDescriptionClient } from './tradingview-symbol-description.ts';
import { TradingViewSymbolLogoClient } from './tradingview-symbol-logos.ts';
import { YahooDividendsClient } from './yahoo-dividends.ts';

/**
 * The leader-only financials worker. Demand-driven, unlike the fixed-cadence workers: it serves
 * the requests `GET /financials` raises (priority 0), then the ones its own triggers raise when
 * nothing is due -- a company that reported (1), a viewed symbol gone stale (2), and the prewarm
 * list (3).
 *
 * Liveness is the heartbeat row, written on every loop iteration, idle or not, and every minute
 * while the worker sleeps through the 07:55-08:50 quiet window or a TradingView pause. A run row is
 * written only for a pass that claimed work, so a healthy worker with nothing due writes none.
 *
 * When a TradingView request fails as a whole, the pass hands its claims back for the pause it
 * reports (2 minutes, or `Retry-After`), and the worker claims nothing until that pause ends: every
 * pass sends one TradingView request, so a claim during the outage would only fail again.
 *
 * The quote and Yahoo sources run only once migration 045 is in place (probed at start, then every
 * 10 minutes while it is missing), a fund's sources once 046 is in place too. Their status rows are
 * written with every heartbeat.
 */

const LEASE_MS = 10 * 60_000;
/** The least time between two TradingView requests. */
const TRADINGVIEW_SPACING_MS = 5_000;
/** Prewarm takes at most one batch a minute, and only when nothing more urgent is claimable. */
const PREWARM_SPACING_MS = 60_000;
const TRIGGER_INTERVAL_MS = 10 * 60_000;
const PRUNE_INTERVAL_MS = 24 * 3_600_000;
/** The longest sleep without a beat (the quiet window, a TradingView pause). */
const MAX_SILENT_SLEEP_MS = 60_000;
const VIEWED_WITHIN_MS = 7 * 24 * 3_600_000;
const UNVIEWED_PRUNE_MS = 90 * 24 * 3_600_000;
const RUN_RETENTION_MS = 30 * 24 * 3_600_000;
/** How often a worker without migration 045 looks for it again. */
const SOURCE_SCHEMA_PROBE_MS = 10 * 60_000;
/** A failing status write is logged at most this often. */
const SOURCE_STATUS_ERROR_LOG_MS = 10 * 60_000;

export interface FinancialsWorkerOptions {
  batchSize: number;
  idlePollMs: number;
  prewarmCount: number;
  tradingviewTimeoutMs: number;
}

export interface FinancialsWorkerDependencies {
  sec: FinancialsSecClient;
  fetchHistory?: (
    tickers: string[],
    options: FinancialsHistoryFetchOptions,
  ) => Promise<Map<string, unknown[]>>;
  now?: () => number;
  /** Every sleep of the loop. Tests drive the loop on a fake clock through it. */
  wait?: (ms: number) => Promise<void>;
  /** The quote websocket client; `null` or absent runs the source disabled. */
  quoteClient?: FinancialsQuoteClient | null;
  /** The fund session's client (`FUND_QUOTE_SESSION`); `null` or absent runs it disabled. */
  fundClient?: FinancialsQuoteClient | null;
  /** The fund series (chart websocket) client; `null` or absent runs it disabled. */
  fundSeriesClient?: FinancialsFundSeriesClient | null;
  /** The Yahoo chart client; `null` or absent runs the source disabled. */
  yahooClient?: FinancialsYahooClient | null;
  /** The quote step's About source; `null` or absent keeps the quote's text. */
  symbolDescriptionClient?: FinancialsSymbolDescriptionClient | null;
  /** The fund step's logo lookup; `null` or absent writes fund documents without logo ids. */
  symbolLogoClient?: FinancialsSymbolLogoClient | null;
  normalizeQuote?: NormalizeTradingViewQuote;
  normalizeYahoo?: NormalizeYahooDividends;
  normalizeFund?: NormalizeTradingViewFund;
  /**
   * `createFinancialsWorker` only: what its quote client opens sockets with. Absent means
   * `createNodeQuoteSocket`; `null` stands for a runtime without a global WebSocket.
   */
  quoteSocketFactory?: QuoteSocketFactory | null;
  /** `createFinancialsWorker` only: what its Yahoo client fetches with (the global `fetch`). */
  yahooFetch?: typeof fetch;
  /** `createFinancialsWorker` only: what its symbol description client fetches with. */
  symbolDescriptionFetch?: typeof fetch;
  /** `createFinancialsWorker` only: what its logo lookup client fetches with. */
  symbolLogoFetch?: typeof fetch;
}

const readErrorMessage = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

/** The status row of a source whose client is not built (its switch is off). */
const disabledSnapshot = (source: GatedSource, contentRevision: number): SourceStatusSnapshot => ({
  source,
  state: 'disabled',
  reason: null,
  pausedUntil: null,
  failures: 0,
  lastSuccessAt: null,
  lastFailureAt: null,
  lastError: null,
  contentRevision,
});

export class FinancialsWorker {
  private running = false;
  private active: Promise<void> | null = null;
  private stopController: AbortController | null = null;
  private readonly idleSleep = new CancellableSleep();
  private readonly db: Db;
  private readonly options: FinancialsWorkerOptions;
  private readonly sec: FinancialsSecClient;
  private readonly fetchHistory: NonNullable<FinancialsWorkerDependencies['fetchHistory']>;
  private readonly now: () => number;
  private readonly wait: (ms: number) => Promise<void>;
  private readonly quoteClient: FinancialsQuoteClient | null;
  private readonly yahooClient: FinancialsYahooClient | null;
  private readonly fundClient: FinancialsQuoteClient | null;
  private readonly fundSeriesClient: FinancialsFundSeriesClient | null;
  private readonly sources: FinancialsSourcesContext;
  /** Migration 045 is in place and the clients hold the stored pauses and budgets. */
  private sourcesReady = false;
  /** The clients took over the stored pauses and the last hour's runs (once per process). */
  private sourcesRestored = false;
  /** Migration 046 is in place too: a fund's sources run and their status rows are written. */
  private fundSourcesReady = false;
  private fundSourcesRestored = false;
  private lastSourceProbeAt = Number.NEGATIVE_INFINITY;
  private lastStatusErrorLogAt = Number.NEGATIVE_INFINITY;
  private lastTradingViewRequestAt = Number.NEGATIVE_INFINITY;
  private tradingViewPausedUntil = Number.NEGATIVE_INFINITY;
  private lastPrewarmClaimAt = Number.NEGATIVE_INFINITY;
  private lastTriggersAt = Number.NEGATIVE_INFINITY;
  private lastPruneAt = Number.NEGATIVE_INFINITY;

  constructor(
    db: Db,
    options: FinancialsWorkerOptions,
    dependencies: FinancialsWorkerDependencies,
  ) {
    this.db = db;
    this.options = {
      ...options,
      batchSize: Math.max(1, Math.min(options.batchSize, FINANCIALS_HISTORY_TICKER_LIMIT)),
    };
    this.sec = dependencies.sec;
    this.fetchHistory = dependencies.fetchHistory ?? fetchFinancialsHistory;
    this.now = dependencies.now ?? Date.now;
    this.wait = dependencies.wait ?? ((ms): Promise<void> => this.idleSleep.wait(ms));
    this.quoteClient = dependencies.quoteClient ?? null;
    this.yahooClient = dependencies.yahooClient ?? null;
    this.fundClient = dependencies.fundClient ?? null;
    this.fundSeriesClient = dependencies.fundSeriesClient ?? null;
    this.sources = {
      quote: this.quoteClient,
      yahoo: this.yahooClient,
      symbolDescription: dependencies.symbolDescriptionClient ?? null,
      normalizeQuote: dependencies.normalizeQuote ?? normalizeTradingViewQuote,
      normalizeYahoo: dependencies.normalizeYahoo ?? normalizeYahooDividends,
      fund: null,
      normalizeFund: dependencies.normalizeFund ?? normalizeTradingViewFund,
      symbolLogos: dependencies.symbolLogoClient ?? null,
      fundSeries: null,
      onStatementError: (error) => this.handleSourceStatementError(error),
    };
  }

  /** The pass's sources: none without 045, the fund clients only with 046. */
  private readPassSources(): FinancialsSourcesContext | null {
    if (!this.sourcesReady) return null;
    return {
      ...this.sources,
      fund: this.fundSourcesReady ? this.fundClient : null,
      fundSeries: this.fundSourcesReady ? this.fundSeriesClient : null,
    };
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    this.idleSleep.reset();
    this.stopController = new AbortController();
    this.active = this.loop(this.stopController.signal);
  }

  /** Aborts in-flight SEC and TradingView requests; the pass hands its claims back. */
  async stop(): Promise<void> {
    this.running = false;
    this.idleSleep.cancel();
    this.stopController?.abort(new Error('Financials worker is stopped.'));
    await this.active?.catch(() => {});
    this.active = null;
    this.stopController = null;
  }

  private async loop(signal: AbortSignal): Promise<void> {
    while (this.running) {
      try {
        await this.runIteration(signal);
      } catch (error) {
        if (!this.running) return;
        console.error('[scanner] financials worker iteration failed:', error);
        await this.wait(this.options.idlePollMs);
      }
    }
  }

  private async runIteration(signal: AbortSignal): Promise<void> {
    await this.prepareSources();
    const now = this.now();
    if (isInQuietWindow(now)) {
      await this.writeHeartbeat('quiet-window');
      await this.wait(Math.min(MAX_SILENT_SLEEP_MS, getQuietWindowRemainingMs(now)));
      return;
    }
    if (now < this.tradingViewPausedUntil) {
      await this.writeHeartbeat(this.readHeartbeatState('idle'));
      await this.wait(Math.min(MAX_SILENT_SLEEP_MS, this.tradingViewPausedUntil - now));
      return;
    }
    const tradingViewWaitMs = this.lastTradingViewRequestAt + TRADINGVIEW_SPACING_MS - now;
    if (tradingViewWaitMs > 0) {
      await this.wait(tradingViewWaitMs);
      return;
    }

    const claims = await this.claimBatch();
    if (claims.length === 0) {
      await this.writeHeartbeat(this.readHeartbeatState('idle'));
      const enqueued = await this.runMaintenance();
      if (enqueued === 0 && this.running) await this.wait(this.options.idlePollMs);
      return;
    }
    await this.writeHeartbeat(this.readHeartbeatState('working'));
    await this.processBatch(claims, signal);
  }

  /**
   * Turns the quote and Yahoo sources on once migration 045 is in place: probed on the first
   * iteration, then every 10 minutes while it is missing. A new leader first takes over a pause
   * the previous one stored and refills both hourly budgets from the last hour's runs, before its
   * first status write could overwrite them. Only the first time: once the sources have run, the
   * clients' own memory is newer than the table, and the runs would count their sessions twice. A
   * failure here leaves the sources off until the next probe; TradingView and SEC run on.
   */
  private async prepareSources(): Promise<void> {
    const now = this.now();
    if (
      (this.sourcesReady && this.fundSourcesReady) ||
      now - this.lastSourceProbeAt < SOURCE_SCHEMA_PROBE_MS
    ) {
      return;
    }
    this.lastSourceProbeAt = now;
    if (this.sourcesReady) {
      await this.prepareFundSources(now);
      return;
    }
    try {
      if (!(await probeFinancialsSourceSchema(this.db))) {
        console.log(
          '[scanner] financials: migration 045 is not applied; the quote and Yahoo sources are off',
        );
        return;
      }
      if (!this.sourcesRestored) {
        const statuses = await selectFinancialsSourceStatus(this.db, now);
        const runs = await selectSourceRunCounts(this.db, now);
        const statusOf = (source: GatedSource): SourceStatusSnapshot | null =>
          statuses.find((status) => status.source === source) ?? null;
        this.quoteClient?.restore(statusOf('tradingview-quote'), runs, now);
        this.yahooClient?.restore(statusOf('yahoo-dividends'), runs, now);
        this.sourcesRestored = true;
      }
      this.sourcesReady = true;
    } catch (error) {
      console.error('[scanner] financials: the quote and Yahoo sources could not start:', error);
      return;
    }
    await this.prepareFundSources(now);
  }

  /**
   * A fund's sources, once migration 046 is in place beside 045: probed with the 045 probe's
   * cadence, restored once per process from the fund status rows and the fund run counts.
   */
  private async prepareFundSources(now: number): Promise<void> {
    try {
      if (!(await probeFinancialsFundSchema(this.db))) {
        console.log('[scanner] financials: migration 046 is not applied; the fund sources are off');
        return;
      }
      if (!this.fundSourcesRestored) {
        const statuses = await selectFinancialsSourceStatus(this.db, now);
        const runs = await selectFundSourceRunCounts(this.db, now);
        this.fundClient?.restore(
          statuses.find((status) => status.source === 'tradingview-fund') ?? null,
          runs,
          now,
        );
        this.fundSeriesClient?.restore(
          statuses.find((status) => status.source === 'tradingview-fund-series') ?? null,
          runs,
          now,
        );
        this.fundSourcesRestored = true;
      }
      this.fundSourcesReady = true;
    } catch (error) {
      console.error('[scanner] financials: the fund sources could not start:', error);
    }
  }

  /** An undefined table or column means migration 045 went away: off until the probe holds. */
  private handleSourceStatementError(error: unknown): void {
    if (!this.sourcesReady || !isSourceSchemaError(error)) return;
    this.sourcesReady = false;
    this.fundSourcesReady = false;
    this.lastSourceProbeAt = this.now();
    console.warn('[scanner] financials: a migration 045 or 046 object is missing; sources are off');
  }

  private readSourceSnapshots(nowMs: number): SourceStatusSnapshot[] {
    const snapshots = [
      this.quoteClient?.snapshot(nowMs) ??
        disabledSnapshot('tradingview-quote', TRADINGVIEW_QUOTE_CONTENT_REVISION),
      this.yahooClient?.snapshot(nowMs) ?? disabledSnapshot('yahoo-dividends', 1),
    ];
    // Without 046 the status table's check refuses a fund row.
    if (this.fundSourcesReady) {
      snapshots.push(
        this.fundClient?.snapshot(nowMs) ??
          disabledSnapshot('tradingview-fund', TRADINGVIEW_FUND_CONTENT_REVISION),
        this.fundSeriesClient?.snapshot(nowMs) ??
          disabledSnapshot('tradingview-fund-series', TRADINGVIEW_FUND_SERIES_CONTENT_REVISION),
      );
    }
    return snapshots;
  }

  /**
   * The heartbeat, and with migration 045 both status rows beside it. A status write that fails
   * never fails the heartbeat; it is logged at most every 10 minutes.
   */
  private async writeHeartbeat(state: FinancialsWorkerState): Promise<void> {
    await writeFinancialsHeartbeat(this.db, state);
    if (!this.sourcesReady) return;
    const now = this.now();
    try {
      await writeFinancialsSourceStatus(this.db, this.readSourceSnapshots(now), now);
    } catch (error) {
      this.handleSourceStatementError(error);
      if (now - this.lastStatusErrorLogAt >= SOURCE_STATUS_ERROR_LOG_MS) {
        this.lastStatusErrorLogAt = now;
        console.error('[scanner] financials source status write failed:', error);
      }
    }
  }

  /** While SEC is disabled the heartbeat says so, and `GET /financials` stops waiting for it. */
  private readHeartbeatState(state: 'idle' | 'working'): FinancialsWorkerState {
    return this.sec.enabled ? state : 'sec-disabled';
  }

  private async claimBatch(): Promise<FinancialsClaim[]> {
    const urgent = await claimFinancialsRefresh(this.db, {
      limit: this.options.batchSize,
      leaseMs: LEASE_MS,
      minPriority: 0,
      maxPriority: 2,
    });
    if (urgent.length > 0) return urgent;
    const now = this.now();
    if (now - this.lastPrewarmClaimAt < PREWARM_SPACING_MS) return [];
    const prewarm = await claimFinancialsRefresh(this.db, {
      limit: this.options.batchSize,
      leaseMs: LEASE_MS,
      minPriority: 3,
      maxPriority: 3,
    });
    if (prewarm.length > 0) this.lastPrewarmClaimAt = now;
    return prewarm;
  }

  private async processBatch(claims: FinancialsClaim[], signal: AbortSignal): Promise<void> {
    const run = await startFinancialsRun(this.db);
    const secRequestsBefore = this.sec.requestsSent;
    let tradingviewRequests = 0;
    const finishRun = (status: 'succeeded' | 'failed', error: string | null): Promise<void> =>
      finishFinancialsRun(this.db, run.id, {
        status,
        symbolsProcessed: claims.length,
        secRequests: this.sec.requestsSent - secRequestsBefore,
        tradingviewRequests,
        error: error ?? undefined,
      });
    // A pass sends at most two scan requests (the companies' and the funds'), as far apart as
    // passes. The fund step's logo lookups go through their own client (1 s apart, no more after
    // a failure in the pass) and are not counted here.
    let lastRequestEndedAt = Number.NEGATIVE_INFINITY;
    const fetchSpaced = async (
      tickers: string[],
      requestSignal: AbortSignal,
      columns?: readonly string[],
    ): Promise<Map<string, unknown[]>> => {
      const waitMs = lastRequestEndedAt + TRADINGVIEW_SPACING_MS - this.now();
      if (waitMs > 0) await this.wait(waitMs);
      tradingviewRequests += 1;
      try {
        return await this.fetchHistory(tickers, {
          timeoutMs: this.options.tradingviewTimeoutMs,
          signal: requestSignal,
          columns,
        });
      } finally {
        lastRequestEndedAt = this.now();
      }
    };
    try {
      const summary = await refreshFinancialsBatch(
        {
          db: this.db,
          sec: this.sec,
          fetchHistory: (tickers, requestSignal) => fetchSpaced(tickers, requestSignal),
          fetchFundScan: (tickers, requestSignal) =>
            fetchSpaced(tickers, requestSignal, FUND_SCAN_COLUMNS),
          signal,
          now: this.now,
          beat: () => this.writeHeartbeat(this.readHeartbeatState('working')),
          sources: this.readPassSources(),
        },
        claims,
      );
      await finishRun('succeeded', summary.firstError ?? summary.tradingviewPause?.error ?? null);
      await this.writeRunSourceCounts(run.id, summary);
      if (summary.tradingviewPause !== null) {
        this.tradingViewPausedUntil = this.now() + summary.tradingviewPause.delayMs;
        console.warn(
          `[scanner] financials: ${summary.tradingviewPause.error}; no TradingView request for ${Math.round(summary.tradingviewPause.delayMs / 1_000)} s`,
        );
      }
      if (summary.failed > 0) {
        console.warn(
          `[scanner] financials pass: ${summary.completed} refreshed, ${summary.failed} failed (${summary.firstError ?? 'unknown error'}), ${summary.postponed} postponed`,
        );
      }
      if (summary.sourceFailures > 0) {
        console.warn(
          `[scanner] financials sources: ${summary.sourceFailures} symbol failures (${summary.firstSourceError ?? 'unknown error'})`,
        );
      }
    } catch (error) {
      const message = readErrorMessage(error);
      // Hand the claims back rather than leaving them leased for ten minutes. A stop is not the
      // symbols' fault; anything else here (the database) counts as an attempt.
      const symbols = claims.map((claim) => claim.symbol);
      await (
        signal.aborted
          ? postponeFinancialsRefresh(this.db, symbols, 0)
          : releaseFinancialsRefresh(this.db, claims, message)
      ).catch(() => {});
      await finishRun('failed', message).catch(() => {});
      if (!signal.aborted) throw error;
    } finally {
      if (tradingviewRequests > 0) this.lastTradingViewRequestAt = this.now();
    }
  }

  /** The pass's quote and Yahoo requests, which a new leader's budgets are refilled from. */
  private async writeRunSourceCounts(
    runId: number,
    summary: FinancialsBatchSummary,
  ): Promise<void> {
    const counts = {
      quoteSessions: summary.quoteSessions,
      quoteSymbols: summary.quoteSymbols,
      yahooRequests: summary.yahooRequests,
    };
    const sent = counts.quoteSessions + counts.quoteSymbols + counts.yahooRequests;
    if (this.sourcesReady && sent > 0) {
      try {
        await writeFinancialsRunSourceCounts(this.db, runId, counts);
      } catch (error) {
        console.error('[scanner] financials run source counts failed:', error);
        this.handleSourceStatementError(error);
      }
    }
    const fundCounts = {
      fundSessions: summary.fundSessions,
      fundSymbols: summary.fundSymbols,
      fundSeriesSessions: summary.fundSeriesSessions,
      fundSeriesSymbols: summary.fundSeriesSymbols,
    };
    const fundSent =
      fundCounts.fundSessions + fundCounts.fundSymbols + fundCounts.fundSeriesSessions;
    if (!this.fundSourcesReady || fundSent === 0) return;
    try {
      await writeFinancialsRunFundCounts(this.db, runId, fundCounts);
    } catch (error) {
      console.error('[scanner] financials run fund counts failed:', error);
      this.handleSourceStatementError(error);
    }
  }

  /**
   * Priority 2 for quote documents, after the other triggers: only while migration 045 is in place
   * and the quote gate is open, since a closed gate would leave every raised request unserved.
   */
  private async enqueueQuoteViewedRefresh(now: number): Promise<number> {
    if (!this.sourcesReady || this.quoteClient === null || !this.quoteClient.isAvailable(now)) {
      return 0;
    }
    try {
      return await enqueueFinancialsQuoteViewedRefresh(this.db, {
        viewedWithinMs: VIEWED_WITHIN_MS,
        staleAfterMs: FINANCIALS_DOCUMENT_STALE_MS,
      });
    } catch (error) {
      console.error('[scanner] financials quote trigger failed:', error);
      this.handleSourceStatementError(error);
      return 0;
    }
  }

  /**
   * Priority 2 for a fund's documents, after the quote's: only with migration 046, and for each
   * source only while its gate is open.
   */
  private async enqueueFundViewedRefresh(now: number): Promise<number> {
    if (!this.fundSourcesReady) return 0;
    const fundGateOpen = this.fundClient !== null && this.fundClient.isAvailable(now);
    const seriesGateOpen =
      this.fundSeriesClient !== null && this.fundSeriesClient.isAvailable(now);
    if (!fundGateOpen && !seriesGateOpen) return 0;
    try {
      return await enqueueFinancialsFundViewedRefresh(this.db, {
        viewedWithinMs: VIEWED_WITHIN_MS,
        staleAfterMs: FINANCIALS_DOCUMENT_STALE_MS,
        fundGateOpen,
        seriesGateOpen,
      });
    } catch (error) {
      console.error('[scanner] financials fund trigger failed:', error);
      this.handleSourceStatementError(error);
      return 0;
    }
  }

  /**
   * The triggers (at most every 10 minutes) and the daily prune, run only when nothing was
   * claimable. @returns how many requests the triggers raised.
   */
  private async runMaintenance(): Promise<number> {
    const now = this.now();
    let enqueued = 0;
    if (now - this.lastTriggersAt >= TRIGGER_INTERVAL_MS) {
      this.lastTriggersAt = now;
      enqueued += await enqueueEarningsRefresh(this.db);
      enqueued += await enqueueViewedStaleRefresh(this.db, {
        viewedWithinMs: VIEWED_WITHIN_MS,
        staleAfterMs: FINANCIALS_DOCUMENT_STALE_MS,
        secEnabled: this.sec.enabled,
      });
      enqueued += await enqueuePrewarmRefresh(this.db, {
        count: this.options.prewarmCount,
        secEnabled: this.sec.enabled,
      });
      enqueued += await this.enqueueQuoteViewedRefresh(now);
      enqueued += await this.enqueueFundViewedRefresh(now);
    }
    if (now - this.lastPruneAt >= PRUNE_INTERVAL_MS) {
      this.lastPruneAt = now;
      const pruned = await pruneFinancialsEntities(this.db, {
        unviewedForMs: UNVIEWED_PRUNE_MS,
        prewarmCount: this.options.prewarmCount,
      });
      const runs = await deleteOldFinancialsRuns(this.db, RUN_RETENTION_MS);
      if (pruned.symbols + pruned.documents + pruned.filers + runs > 0) {
        console.log(
          `[scanner] financials prune: ${pruned.symbols} symbols, ${pruned.documents} documents, ${pruned.filers} filers, ${runs} runs removed`,
        );
      }
    }
    return enqueued;
  }
}

export interface FinancialsWorkerSettings extends FinancialsWorkerOptions {
  enabled: boolean;
  secUserAgent: string | undefined;
  secSpacingMs: number;
  secTimeoutMs: number;
  /** `SCANNER_FINANCIALS_QUOTE_ENABLED` (on unless `0`). */
  quoteEnabled: boolean;
  /** `SCANNER_FINANCIALS_YAHOO_ENABLED` (on unless `0`). */
  yahooEnabled: boolean;
  /** `SCANNER_FINANCIALS_FUND_ENABLED` (on unless `0`): a fund's two websocket sources. */
  fundEnabled: boolean;
}

/**
 * The worker, or `null` when `SCANNER_FINANCIALS_WORKER_ENABLED` is off. The SEC, quote, fund,
 * fund series and Yahoo clients are built only for an enabled worker, which runs only while this
 * process leads: SEC's logs a warning when the User-Agent is missing, which an API pod that never
 * calls SEC must not, and no API pod ever opens a TradingView socket or asks Yahoo. A switched-off
 * client (or a runtime without a global WebSocket) is still built, disabled, so its status row
 * reads `disabled`. The quote, fund and fund series clients share one socket spacing. The symbol
 * description client is built while the quote or the fund switch is on, the logo lookup client
 * while the fund switch is on.
 */
export const createFinancialsWorker = (
  db: Db,
  settings: FinancialsWorkerSettings,
  dependencies: Omit<
    FinancialsWorkerDependencies,
    | 'sec'
    | 'quoteClient'
    | 'yahooClient'
    | 'symbolDescriptionClient'
    | 'symbolLogoClient'
    | 'fundClient'
    | 'fundSeriesClient'
  > = {},
): FinancialsWorker | null => {
  if (!settings.enabled) return null;
  const sec = new SecEdgarClient({
    userAgent: settings.secUserAgent,
    spacingMs: settings.secSpacingMs,
    timeoutMs: settings.secTimeoutMs,
  });
  // An explicit `null` stays `null`: the runtime has no WebSocket.
  const socketFactory =
    dependencies.quoteSocketFactory === undefined
      ? createNodeQuoteSocket
      : dependencies.quoteSocketFactory;
  // Every socket to data.tradingview.com opens at least 30 s after the last, whichever client.
  const spacing = createSocketSpacing();
  const quoteClient = new TradingViewQuoteClient({
    enabled: settings.quoteEnabled,
    socketFactory,
    spacing,
    now: dependencies.now,
  });
  const fundClient = new TradingViewQuoteClient({
    enabled: settings.fundEnabled,
    session: FUND_QUOTE_SESSION,
    socketFactory,
    spacing,
    now: dependencies.now,
  });
  const fundSeriesClient = new TradingViewFundSeriesClient({
    enabled: settings.fundEnabled,
    socketFactory,
    spacing,
    now: dependencies.now,
  });
  const yahooClient = new YahooDividendsClient({
    enabled: settings.yahooEnabled,
    fetch: dependencies.yahooFetch,
    now: dependencies.now,
  });
  // Its spacing is wall-clock time, never the loop's injected clock.
  const symbolDescriptionClient =
    settings.quoteEnabled || settings.fundEnabled
      ? new TradingViewSymbolDescriptionClient({ fetch: dependencies.symbolDescriptionFetch })
      : null;
  const symbolLogoClient = settings.fundEnabled
    ? new TradingViewSymbolLogoClient({ fetch: dependencies.symbolLogoFetch })
    : null;
  return new FinancialsWorker(db, settings, {
    ...dependencies,
    sec,
    quoteClient,
    yahooClient,
    fundClient,
    fundSeriesClient,
    symbolDescriptionClient,
    symbolLogoClient,
  });
};
