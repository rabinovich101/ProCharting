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
  type FinancialsSecClient,
} from './financials-refresh.ts';
import { getQuietWindowRemainingMs, isInQuietWindow } from './quiet-window.ts';
import { SecEdgarClient } from './sec-edgar.ts';
import {
  fetchFinancialsHistory,
  FINANCIALS_HISTORY_TICKER_LIMIT,
  type FinancialsHistoryFetchOptions,
} from './tradingview.ts';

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
}

const readErrorMessage = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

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
    const now = this.now();
    if (isInQuietWindow(now)) {
      await writeFinancialsHeartbeat(this.db, 'quiet-window');
      await this.wait(Math.min(MAX_SILENT_SLEEP_MS, getQuietWindowRemainingMs(now)));
      return;
    }
    if (now < this.tradingViewPausedUntil) {
      await writeFinancialsHeartbeat(this.db, this.readHeartbeatState('idle'));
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
      await writeFinancialsHeartbeat(this.db, this.readHeartbeatState('idle'));
      const enqueued = await this.runMaintenance();
      if (enqueued === 0 && this.running) await this.wait(this.options.idlePollMs);
      return;
    }
    await writeFinancialsHeartbeat(this.db, this.readHeartbeatState('working'));
    await this.processBatch(claims, signal);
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
    try {
      const summary = await refreshFinancialsBatch(
        {
          db: this.db,
          sec: this.sec,
          fetchHistory: (tickers, requestSignal) => {
            tradingviewRequests += 1;
            return this.fetchHistory(tickers, {
              timeoutMs: this.options.tradingviewTimeoutMs,
              signal: requestSignal,
            });
          },
          signal,
          now: this.now,
          beat: () => writeFinancialsHeartbeat(this.db, this.readHeartbeatState('working')),
        },
        claims,
      );
      await finishRun('succeeded', summary.firstError ?? summary.tradingviewPause?.error ?? null);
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
}

/**
 * The worker, or `null` when `SCANNER_FINANCIALS_WORKER_ENABLED` is off. The SEC client is built
 * only for an enabled worker: it logs a warning when the User-Agent is missing, which an API pod
 * that never calls SEC must not.
 */
export const createFinancialsWorker = (
  db: Db,
  settings: FinancialsWorkerSettings,
): FinancialsWorker | null => {
  if (!settings.enabled) return null;
  const sec = new SecEdgarClient({
    userAgent: settings.secUserAgent,
    spacingMs: settings.secSpacingMs,
    timeoutMs: settings.secTimeoutMs,
  });
  return new FinancialsWorker(db, settings, { sec });
};
