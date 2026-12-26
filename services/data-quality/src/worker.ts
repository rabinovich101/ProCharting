import { setTimeout as delay } from 'node:timers/promises';
import {
  pruneFetchWindows,
  selectCandleTimesAtSpanShares,
  type Db,
} from '../../market-data/src/db.ts';
import { auditCandleSeries, stockDailySessionAudit } from './candle-audit.ts';
import { isQuoteAuditSymbol, type QualityConfig } from './config.ts';
import {
  auditJobKey,
  claimAuditJobs,
  claimMaintenance,
  completeAuditJob,
  discoverAuditJobs,
  pruneQualityEvents,
  recordMaintenance,
  resolveQualityIssues,
  resolveScannerIssuesExcept,
  retireUnseededAuditJobs,
  saveMaintenanceCursor,
  saveQualityIssue,
  selectMaintenanceCursor,
  prioritizeActiveSeries,
} from './db.ts';
import { syncGitHubIssues } from './github-issues.ts';
import {
  buildIntradayLevelIssue,
  findOffLevelSeries,
  intradayLevelIssueKey,
  planLevelWindows,
  selectNextIntradayStock,
  type OffLevelSeries,
} from './intraday-level.ts';
import { auditLakeConsistency, type SipDailySession } from './lake-consistency.ts';
import { errorCategory, errorCode, errorMessage, logQualityEvent } from './logger.ts';
import { sendQualityNotifications } from './notifications.ts';
import { auditStockQuotes } from './quote-audit.ts';
import { isNotQuotedSymbolHeld } from './quote-store.ts';
import { auditScannerReadiness } from './scanner-audit.ts';
import {
  CENSUS_INDEX,
  countSessionTimes,
  deferUnsuspectedSeries,
  MIN_SESSIONS_TO_DEFER,
  prioritizeGapCandidates,
  hasCensusIndex,
  refreshSessionCensus,
  selectSessionGapCandidates,
  SESSION_CENSUS_INTERVAL,
  SUSPECT_WINDOW_MS,
} from './session-coverage.ts';
import {
  BASIS_PROBE_SETTLED_MS,
  buildStoredBasisIssue,
  decideStoredBasis,
  readBasisSample,
  requestHistoryRebase,
  requestPeriodWalks,
  selectChartedStocks,
  selectNextStock,
  selectRecordedSessions,
  selectStoredBasisState,
  selectWatchedSamples,
  STORED_BASIS_DISPUTED,
  STORED_BASIS_UNREPAIRED,
  storedBasisIssueKey,
  type BasisSample,
  type StoredBasisKind,
  type StoredBasisState,
} from './stored-basis.ts';
import type { AuditJob, AuditOutcome, WorkerState } from './types.ts';

/** Backoff applies to failures, while unfinished history advances fairly behind other due series. */
export const auditDelayMs = (
  job: AuditJob,
  result: AuditOutcome,
  config: Pick<QualityConfig, 'pollMs' | 'recheckMs' | 'historyRecheckMs'>,
): number => {
  // Backoff is for retrying one window. A history step that moved the cursor, even past a window
  // the provider could not verify, continues like any other step.
  const movedOn = job.mode === 'history' && result.nextCursor !== job.cursor;
  if (!movedOn && (result.status === 'unresolved' || result.status === 'unavailable')) {
    return Math.min(6 * 3_600_000, 30_000 * 2 ** Math.min(job.attempts, 10));
  }
  if (job.mode === 'history')
    return result.nextCursor === null ? config.historyRecheckMs : config.pollMs;
  return config.recheckMs;
};

/**
 * A history step that keeps its cursor retries the same window, so the window above it, and the
 * candle that window vouched for as a first bar, are unchanged: the job's next result keeps it.
 */
export const carryMarkableFirstTime = (job: AuditJob, outcome: AuditOutcome): void => {
  if (
    job.mode === 'history' &&
    outcome.nextCursor === job.cursor &&
    !('markableFirstTime' in outcome.details) &&
    typeof job.markableFirstTime === 'number'
  ) {
    outcome.details.markableFirstTime = job.markableFirstTime;
  }
};

/** The outcome of an audit that threw. */
const failedAudit = (error: unknown, cursor: number | null): AuditOutcome => ({
  status: 'unresolved',
  checked: 0,
  missing: 0,
  changed: 0,
  remaining: 0,
  nextCursor: cursor,
  details: {
    reason: 'audit_failed',
    errorCategory: errorCategory(error),
    ...(errorCode(error) ? { errorCode: errorCode(error) } : {}),
  },
});

/** How long one lake consistency pass may hold its lease before another worker may retry it. */
const CONSISTENCY_TURN_MS = 3_600_000;

/** How long one full discovery pass may hold its lease before another worker may retry it. */
const DISCOVERY_FULL_TURN_MS = 3_600_000;

/**
 * `market_fetch_windows` rows the daily prune deletes at most. The backlog is removed once by
 * `infra/supabase/scripts/market-fetch-windows-purge.sql`, which the owner runs before turning the
 * prune on.
 */
const FETCH_WINDOW_PRUNE_LIMIT = 50_000;

/**
 * Wait after each SIP daily re-verify. A session costs up to three Alpaca requests (calendar, 1Day,
 * 30-minute) on the key live charts share, so the sweep adds at most about 36 a minute. A thin
 * symbol can bring dozens of sessions in one batch.
 */
const SIP_REVERIFY_SPACING_MS = 5_000;

/**
 * Tries of one window of the intraday level check. An audit steps back when another writer moves its
 * series meanwhile, and a chart stores the running bar of the same one every ten seconds. It throws when
 * the busy disk uses up a statement's 15 seconds, and each try leaves more of the bars cached.
 */
const LEVEL_WINDOW_ATTEMPTS = 3;

/** How soon a stock that stays charted has its intraday bars compared with its days again. */
const CHARTED_LEVEL_MS = 3_600_000;

/**
 * The same after a check that found bars off and repaired none. The days are the ones left behind, and
 * asking about up to a hundred windows every hour does not move them.
 */
const FRUITLESS_LEVEL_MS = 24 * 3_600_000;

/** Rows one daily audit changes when a stock's days move; an ordinary one restates the newest few. */
const MOVED_DAYS = 10;

/**
 * How soon a charted stock is probed again after a dispute or a failed probe. Most disputes are
 * settled within the day: on the day of a split nothing proves either provider's price until the
 * session opens.
 */
export const UNSETTLED_BASIS_REPROBE_MS = 3_600_000;

/**
 * How long a per-series quote audit leaves a symbol alone after the snapshot route reports it has
 * no quote at all. The session census re-audits some series every 20 minutes, and about a thousand
 * catalogued OTC and delisted symbols can never be quoted.
 */
export const QUOTE_NOT_QUOTED_COOLDOWN_MS = 86_400_000;

/** Spend at least 80% of productive discovery time between database batches. */
export const discoveryPauseMs = (databaseElapsedMs: number): number =>
  Math.max(5_000, Math.ceil(databaseElapsedMs * 4));

export class QualityWorker {
  private readonly controller = new AbortController();
  private readonly tasks: Promise<void>[] = [];
  private readonly db: Db;
  private readonly config: QualityConfig;
  readonly state: WorkerState;
  private readonly audits: {
    candles: typeof auditCandleSeries;
    scanner: typeof auditScannerReadiness;
    quotes: typeof auditStockQuotes;
  };

  constructor(
    db: Db,
    config: QualityConfig,
    state: WorkerState,
    audits: {
      candles: typeof auditCandleSeries;
      scanner: typeof auditScannerReadiness;
      quotes?: typeof auditStockQuotes;
    } = { candles: auditCandleSeries, scanner: auditScannerReadiness },
  ) {
    this.db = db;
    this.config = config;
    this.state = state;
    this.audits = { ...audits, quotes: audits.quotes ?? auditStockQuotes };
  }

  start(): void {
    if (this.tasks.length > 0) return;
    this.tasks.push(this.supervise('candles', () => this.auditCandles()));
    if (this.config.quoteAuditEnabled) {
      this.startMaintenance('quotes', this.config.quoteAuditMs, () =>
        this.auditQuotes(this.config.quoteSymbols, undefined, true),
      );
    }
    this.startMaintenance('active-series', 10_000, () => prioritizeActiveSeries(this.db));
    this.startMaintenance('discovery', 5 * 60_000, async () => {
      // The full pass owns its own lease, like the scanner's full sweep: it is the check on the
      // probe. Held for one turn up front and booked for the cadence only after it completes, so a
      // pass cut short is retried at the next turn instead of skipping a day.
      const full = await claimMaintenance(this.db, 'discovery-full', DISCOVERY_FULL_TURN_MS);
      const added = await discoverAuditJobs(
        this.db,
        this.config.intervals,
        this.config.catalogueIntervals,
        this.controller.signal,
        (databaseElapsedMs) =>
          delay(discoveryPauseMs(databaseElapsedMs), undefined, {
            signal: this.controller.signal,
          }),
        full,
      );
      if (full) {
        await recordMaintenance(this.db, 'discovery-full', this.config.discoveryFullPassMs);
        // A new instrument since the last pass also lands here; a count on every full pass is the
        // probe's defect signature.
        if (added > 0) logQualityEvent('warn', 'discovery_probe_missed', { added });
      }
      const retired = await retireUnseededAuditJobs(this.db, this.config.catalogueIntervals);
      if (added > 0 || retired > 0)
        logQualityEvent('info', 'series_discovered', {
          added,
          retired,
          catalogue: this.config.catalogueIntervals,
        });
    });
    this.startMaintenance('notifications', 60_000, async () => {
      await sendQualityNotifications(
        this.db,
        this.config.alertWebhookUrl,
        this.config.alertRepeatMs,
      );
      await syncGitHubIssues(this.db, this.config.githubRepository, this.config.githubToken);
    });
    this.startMaintenance('session-census', this.config.sessionCensusMs, () =>
      this.censusSessions(),
    );
    this.tasks.push(
      this.supervise('maintenance:lake-consistency', async () => {
        // Held for one turn up front, like the scanner's full sweep: a pass killed mid-flight
        // (it takes minutes) must not book the whole cadence and skip the rest of the universe.
        if (!(await claimMaintenance(this.db, 'lake-consistency', CONSISTENCY_TURN_MS))) {
          return false;
        }
        await this.auditConsistency();
        await recordMaintenance(this.db, 'lake-consistency', this.config.consistencyAuditMs);
        return true;
      }),
    );
    this.startMaintenance('intraday-level', this.config.intradayLevelMs, () =>
      this.levelNextStocks(),
    );
    if (this.config.basisProbeEnabled) {
      this.startMaintenance('stored-basis', this.config.basisProbeSpacingMs, () =>
        this.probeNextStock(),
      );
    }
    this.startMaintenance('retention', 3_600_000, () =>
      pruneQualityEvents(this.db, this.config.retentionDays),
    );
    if (this.config.fetchWindowRetentionDays > 0) {
      this.startMaintenance('fetch-window-retention', 86_400_000, async () => {
        await pruneFetchWindows(
          this.db,
          this.config.fetchWindowRetentionDays,
          this.config.fetchWindowEmptyRetentionDays,
          FETCH_WINDOW_PRUNE_LIMIT,
        );
      });
    }
    this.tasks.push(
      this.supervise('scanner', async () => {
        if (!(await claimMaintenance(this.db, 'scanner', this.config.scannerAuditMs))) return false;
        await this.auditScanner();
        return true;
      }),
    );
  }

  async stop(): Promise<void> {
    this.state.stopping = true;
    this.controller.abort();
    await Promise.all(this.tasks);
  }

  private async supervise(name: string, action: () => Promise<boolean>): Promise<void> {
    while (!this.controller.signal.aborted) {
      try {
        if (await action()) await resolveQualityIssues(this.db, [`service:${name}`]);
      } catch (error) {
        if (this.controller.signal.aborted) break;
        this.state.failed += 1;
        logQualityEvent('error', 'worker_failed', {
          worker: name,
          errorCategory: errorCategory(error),
          errorCode: errorCode(error),
          errorMessage: errorMessage(error),
        });
        await saveQualityIssue(this.db, 'service', {
          key: `service:${name}`,
          kind: 'worker_failed',
          details: {
            worker: name,
            errorCategory: errorCategory(error),
            errorCode: errorCode(error),
          },
        }).catch(() => undefined);
      }
      await delay(this.config.pollMs, undefined, { signal: this.controller.signal }).catch(
        () => undefined,
      );
    }
  }

  private historyTurn = 0;

  /**
   * Per symbol, the start of the candle audit whose quote audit last completed or found the symbol
   * held. One entry per audited stock, so the stock catalogue bounds it. A restart empties it, so a
   * symbol audited within the interval before the restart can be audited once more.
   */
  private readonly quoteCheckedAt = new Map<string, number>();

  private async auditCandles(): Promise<boolean> {
    const turn = this.historyTurn++ % 4;
    const mode = turn === 3 ? 'history' : 'tail';
    // Prioritized jobs go first on three turns of four: charted and census-suspect tail series on
    // turns 0 and 1, new and restarted history walks on the history turn. Turn 2 keeps the
    // ordinary tail rotation moving.
    const priorityFirst = turn !== 2;
    let jobs = await claimAuditJobs(
      this.db,
      mode,
      this.config.intervals,
      this.config.concurrency,
      priorityFirst,
    );
    // A batch the prioritized jobs do not fill takes the rest from the ordinary queue.
    if (jobs.length < this.config.concurrency && priorityFirst)
      jobs = [
        ...jobs,
        ...(await claimAuditJobs(
          this.db,
          mode,
          this.config.intervals,
          this.config.concurrency - jobs.length,
        )),
      ];
    if (jobs.length === 0) {
      jobs = await claimAuditJobs(
        this.db,
        mode === 'tail' ? 'history' : 'tail',
        this.config.intervals,
        this.config.concurrency,
      );
    }
    await Promise.all(jobs.map((job) => this.auditSeries(job)));
    this.state.lastProgressAt = Date.now();
    return true;
  }

  private async auditSeries(job: AuditJob): Promise<void> {
    const started = Date.now();
    let outcome: AuditOutcome;
    try {
      outcome = await this.audits.candles(this.db, job, {
        now: started,
        timeoutMs: this.config.fetchTimeoutMs,
        signal: this.controller.signal,
      });
    } catch (error) {
      if (this.controller.signal.aborted) return;
      outcome = failedAudit(error, job.cursor);
    }
    carryMarkableFirstTime(job, outcome);
    const saved = await completeAuditJob(
      this.db,
      job,
      outcome,
      auditDelayMs(job, outcome, this.config),
    );
    if (!saved) return logQualityEvent('warn', 'lease_lost', { series: auditJobKey(job) });
    if (job.venue === 'stocks' && job.interval === '1d' && outcome.changed >= MOVED_DAYS) {
      this.movedStocks.add(job.symbol);
    }
    const details = {
      ...outcome.details,
      checked: outcome.checked,
      missing: outcome.missing,
      changed: outcome.changed,
      remaining: outcome.remaining,
      durationMs: Date.now() - started,
    };
    if (outcome.details.reason === 'concurrent-change') {
      this.state.completed += 1;
      logQualityEvent('info', 'audit_deferred', {
        series: auditJobKey(job),
        reason: 'concurrent-change',
        conflict: outcome.details.conflict ?? null,
      });
      await this.auditSeriesQuote(job, started);
      return;
    }
    // Rows the provider serves invalid stay on record as their own kind, even on a history step that
    // passed over them: the lake has a hole there that no repair can fill.
    const invalidRows =
      outcome.details.reason === 'provider-invalid-candles' ||
      outcome.details.reason === 'provider-invalid-only';
    if (outcome.status === 'healthy' && !invalidRows)
      await resolveQualityIssues(this.db, [auditJobKey(job)]);
    else
      await saveQualityIssue(
        this.db,
        'candles',
        {
          key: auditJobKey(job),
          kind: invalidRows
            ? 'provider_invalid_candles'
            : outcome.status === 'unavailable'
              ? 'provider_unavailable'
              : 'candle_gap',
          venue: job.venue,
          symbol: job.symbol,
          interval: job.interval,
          details,
        },
        outcome.status === 'repaired' && !invalidRows,
      );
    this.state.completed += 1;
    const failed = outcome.status === 'unresolved' || outcome.status === 'unavailable';
    if (failed) this.state.failed += 1;
    // The next step of a walk replaces the stored result, so a kept SIP bar is named here.
    if (outcome.status !== 'healthy' || invalidRows || outcome.details.keptSipBars)
      logQualityEvent(failed ? 'warn' : 'info', 'candle_audit', {
        series: auditJobKey(job),
        status: outcome.status,
        ...details,
      });
    // Kept as SIP sent them (its intraday bars carry the extreme too), so nothing repairs them.
    const disputes = outcome.details.sipDailyDisputes as
      | { confirmed: number; unverifiable: number }
      | undefined;
    if (disputes && disputes.confirmed + disputes.unverifiable > 0)
      logQualityEvent('warn', 'provider_disagreement', {
        series: auditJobKey(job),
        ...disputes,
      });
    await this.auditSeriesQuote(job, started);
  }

  /** Every stock series against itself across intervals; see `lake-consistency.ts`. */
  private async auditConsistency(): Promise<void> {
    const resumeAfter = (await selectMaintenanceCursor(this.db, 'lake-consistency')) ?? '';
    const summary = await auditLakeConsistency(this.db, {
      batchSize: 100,
      signal: this.controller.signal,
      resumeAfter,
      pause: (databaseElapsedMs) =>
        delay(discoveryPauseMs(databaseElapsedMs), undefined, { signal: this.controller.signal }),
      save: (issue) => saveQualityIssue(this.db, 'candles', issue),
      resolve: (keys) => resolveQualityIssues(this.db, keys),
      reverify: async (session) => {
        await this.reverifySipDaily(session);
        await delay(SIP_REVERIFY_SPACING_MS, undefined, { signal: this.controller.signal });
      },
      checkpoint: (afterSymbol) => saveMaintenanceCursor(this.db, 'lake-consistency', afterSymbol),
    });
    logQualityEvent(summary.issues > 0 ? 'warn' : 'info', 'lake_consistency', {
      ...summary,
      resumedAfter: resumeAfter || null,
    });
  }

  /**
   * What the consistency sweep blames, fetched again through the candle audit: one SIP daily session,
   * so the extreme check in market-data clamps a bad print, or the days of a week Alpaca has completed
   * since. The audit writes the repair, and the issue closes on the next pass that finds the days and
   * their period in agreement.
   */
  private async reverifySipDaily({ symbol, time, lastTime }: SipDailySession): Promise<void> {
    const series = `stocks:${symbol}:1d`;
    const started = Date.now();
    const { job, options } = stockDailySessionAudit(symbol, time, lastTime);
    try {
      const outcome = await this.audits.candles(this.db, job, {
        now: started,
        timeoutMs: this.config.fetchTimeoutMs,
        signal: this.controller.signal,
        ...options,
      });
      // A healthy answer is the stored row confirmed (SIP's intraday bars carry the print, or no
      // reference disputes it); the open issue and the pass summary already say so.
      if (outcome.status === 'healthy') return;
      // The provider serves this session on another price basis: the series needs its history
      // walked again, which one session cannot do. An open issue is the probe's to settle.
      if (outcome.details.reason === 'off-stored-basis' && this.config.basisProbeEnabled) {
        const state = await selectStoredBasisState(this.db, symbol);
        const [offTime = time] = (outcome.details.offBasisTimes ?? []) as number[];
        if (state?.status !== 'open') {
          await this.settleStoredBasis(symbol, [readBasisSample(offTime, outcome)], state);
        }
      }
      const disputes = outcome.details.sipDailyDisputes as
        | { samples: { verdict: string }[] }
        | undefined;
      logQualityEvent(outcome.status === 'repaired' ? 'info' : 'warn', 'sip_daily_reverify', {
        series,
        sessionTime: time,
        status: outcome.status,
        reason: outcome.details.reason ?? null,
        verdicts: disputes?.samples.map((dispute) => dispute.verdict) ?? [],
        changed: outcome.changed,
        durationMs: Date.now() - started,
      });
    } catch (error) {
      this.controller.signal.throwIfAborted();
      // The next pass asks again; one session must not end the sweep.
      logQualityEvent('warn', 'sip_daily_reverify', {
        series,
        sessionTime: time,
        status: 'failed',
        errorCategory: errorCategory(error),
        errorCode: errorCode(error),
      });
    }
  }

  /** Stocks whose days an audit has moved since the last turn of the check below. */
  private readonly movedStocks = new Set<string>();

  /** When a stock is due for it again because it is charted (epoch ms). A restart empties both. */
  private readonly levelDueAt = new Map<string, number>();

  /**
   * One turn of the check of stored intraday bars against their days (intraday-level.ts): the stocks
   * whose days have just moved, the charted ones, and the next one of a pass over all of them.
   */
  private async levelNextStocks(): Promise<void> {
    const now = Date.now();
    const charted = (await selectChartedStocks(this.db)).filter(
      (symbol) => now >= (this.levelDueAt.get(symbol) ?? 0),
    );
    const next = await selectNextIntradayStock(
      this.db,
      await selectMaintenanceCursor(this.db, 'intraday-level'),
    );
    const symbols = new Set([...this.movedStocks, ...charted, ...(next === null ? [] : [next])]);
    this.movedStocks.clear();
    for (const symbol of symbols) {
      this.levelDueAt.set(symbol, now + CHARTED_LEVEL_MS);
      try {
        const isFruitless = await this.settleIntradayLevel(symbol);
        if (isFruitless) this.levelDueAt.set(symbol, now + FRUITLESS_LEVEL_MS);
      } catch (error) {
        this.logLevelFailure(symbol, error);
      }
    }
    // Saved after the stock, so one that a restart cut short is taken again.
    await saveMaintenanceCursor(this.db, 'intraday-level', next);
  }

  /** The pass comes back to what failed; it must not hold up the rest. */
  private logLevelFailure(series: string, error: unknown): void {
    this.controller.signal.throwIfAborted();
    logQualityEvent('warn', 'intraday_level_failed', {
      series,
      errorCategory: errorCategory(error),
      errorCode: errorCode(error),
      errorMessage: errorMessage(error),
    });
  }

  private async auditLevelWindow(
    { venue, symbol, interval }: OffLevelSeries,
    window: { start: number; end: number },
  ): Promise<AuditOutcome> {
    const { signal } = this.controller;
    for (let attempt = 1; ; attempt += 1) {
      const outcome: AuditOutcome = await this.audits
        .candles(
          this.db,
          { venue, symbol, interval, mode: 'history', cursor: null },
          { now: Date.now(), timeoutMs: this.config.fetchTimeoutMs, signal, window },
        )
        .catch((error: unknown) => {
          this.logLevelFailure(`${venue}:${symbol}:${interval}`, error);
          return failedAudit(error, null);
        });
      await delay(this.config.intradayLevelSpacingMs, undefined, { signal });
      const { reason } = outcome.details;
      const isTransient = reason === 'concurrent-change' || reason === 'audit_failed';
      if (!isTransient || attempt === LEVEL_WINDOW_ATTEMPTS) return outcome;
    }
  }

  /**
   * Audits a stock's off stretches again and reports the ones that stay off. Returns whether it found
   * some and repaired none.
   */
  private async settleIntradayLevel(symbol: string): Promise<boolean> {
    const findOff = (): Promise<OffLevelSeries[]> =>
      findOffLevelSeries(this.db, symbol, ({ venue, interval }, error) =>
        this.logLevelFailure(`${venue}:${symbol}:${interval}`, error),
      );
    const found = await findOff();
    let repairedWindows = 0;
    /** Windows that changed nothing, by outcome. */
    const unrepaired: Record<string, number> = {};
    for (const series of found) {
      for (const window of planLevelWindows(series, Date.now())) {
        const { status, changed, details } = await this.auditLevelWindow(series, window);
        // One row no provider serves right leaves a window unresolved whose other bars were repaired.
        if (status === 'repaired' || changed > 0) {
          repairedWindows += 1;
          continue;
        }
        const reason = typeof details.reason === 'string' ? `:${details.reason}` : '';
        const outcome = `${series.venue}:${series.interval}:${status}${reason}`;
        unrepaired[outcome] = (unrepaired[outcome] ?? 0) + 1;
        // Beside a stretch that is right already an older one can still be off. Without an answer the
        // older ones get none either.
        if (status !== 'healthy') break;
      }
    }
    const remaining = found.length > 0 ? await findOff() : [];
    if (remaining.length > 0) {
      await saveQualityIssue(this.db, 'candles', buildIntradayLevelIssue(symbol, remaining));
    } else {
      await resolveQualityIssues(this.db, [intradayLevelIssueKey(symbol)]);
    }
    if (found.length === 0) return false;
    const describe = (series: typeof found): string[] =>
      series.map(({ venue, interval, offTimes }) => `${venue}:${interval}:${offTimes.length}`);
    logQualityEvent(remaining.length > 0 ? 'warn' : 'info', 'intraday_level', {
      symbol,
      found: describe(found),
      repairedWindows,
      unrepaired,
      remaining: describe(remaining),
    });
    return repairedWindows === 0;
  }

  /**
   * `sentinel` marks the `DATA_QUALITY_QUOTE_SYMBOLS` batch. Its result is also kept apart, set in
   * the same synchronous step as `quoteAudit`, so the one-symbol audits that follow daily tail jobs
   * cannot replace it on `/status`.
   */
  private async auditQuotes(
    symbols: string[],
    notQuotedCooldownMs?: number,
    sentinel = false,
  ): Promise<boolean> {
    const summary = await this.audits.quotes(this.db, {
      snapshotUrl: this.config.quoteSnapshotUrl,
      symbols,
      timeoutMs: this.config.fetchTimeoutMs,
      signal: this.controller.signal,
      ...(notQuotedCooldownMs ? { notQuotedCooldownMs } : {}),
    });
    if (summary.checked === 0) return false;
    const completedAt = Date.now();
    this.state.quoteAudit = { symbols: [...symbols], ...summary };
    this.state.lastQuoteAuditAt = completedAt;
    if (sentinel) {
      this.state.sentinelQuoteAudit = { symbols: [...symbols], ...summary };
      this.state.lastSentinelQuoteAuditAt = completedAt;
    }
    if (summary.mismatched > 0 || summary.unavailable > 0) {
      logQualityEvent('warn', 'quote_audit', { symbols, ...summary });
    }
    return true;
  }

  /**
   * A daily stock's quote audit after its candle audit, at most once per `recheckMs`.
   *
   * A quote's baseline changes once a session. The interval is counted between candle audit
   * starts. A healthy or repaired series' ordinary recheck and a session census promotion start
   * its candle audits at least `recheckMs` apart, so they always reach the quote. Turns that come
   * sooner skip it: the live lane's, which re-audits a charted series every 15 to 25 seconds, a
   * failed or concurrent-change audit's backoff retries, and a forced re-queue.
   */
  private async auditSeriesQuote(job: AuditJob, candleStartedAt: number): Promise<void> {
    if (
      !this.config.quoteAuditEnabled ||
      this.controller.signal.aborted ||
      job.venue !== 'stocks' ||
      job.interval !== '1d' ||
      job.mode !== 'tail' ||
      !isQuoteAuditSymbol(job.symbol) ||
      this.config.quoteSymbols.includes(job.symbol)
    ) {
      return;
    }
    const checkedAt = this.quoteCheckedAt.get(job.symbol);
    if (checkedAt !== undefined && candleStartedAt - checkedAt < this.config.recheckMs) return;
    try {
      // A held symbol is not asked again. Reading the hold proves this worker reaches its database
      // for the symbol, so it also recovers the symbol's worker failure.
      if (
        (await isNotQuotedSymbolHeld(this.db, job.symbol)) ||
        (await this.auditQuotes([job.symbol], QUOTE_NOT_QUOTED_COOLDOWN_MS))
      ) {
        await resolveQualityIssues(this.db, [`service:quote-worker:${job.symbol}`]);
        // Only after the recovery is written: a failure here must be retried on the next turn.
        this.quoteCheckedAt.set(job.symbol, candleStartedAt);
      }
    } catch (error) {
      if (this.controller.signal.aborted) return;
      this.state.failed += 1;
      logQualityEvent('warn', 'quote_audit_failed', {
        symbol: job.symbol,
        errorCategory: errorCategory(error),
        errorCode: errorCode(error),
      });
      await saveQualityIssue(this.db, 'service', {
        key: `service:quote-worker:${job.symbol}`,
        kind: 'worker_failed',
        venue: job.venue,
        symbol: job.symbol,
        interval: job.interval,
        details: { reason: 'audit_failed', errorCategory: errorCategory(error) },
      }).catch(() => undefined);
    }
  }

  /** Per stock, when a chart may have it probed again. The stock catalogue bounds it. */
  private readonly basisProbeDueAt = new Map<string, number>();

  /** Whether the current stored-basis turn may go to a charted stock; every other one does not. */
  private isChartedBasisTurn = false;

  /**
   * The next stored-basis probe: the next stock of a pass over every audited daily stock series, or
   * on every other turn a stock someone is charting, at most once per `basisProbeMs` (after a
   * dispute or a failure, per `UNSETTLED_BASIS_REPROBE_MS`). The pass keeps its place in the
   * database, so a restart resumes it and no stock is left out.
   */
  private async probeNextStock(): Promise<void> {
    this.isChartedBasisTurn = !this.isChartedBasisTurn;
    if (this.isChartedBasisTurn) {
      const now = Date.now();
      const charted = (await selectChartedStocks(this.db)).find(
        (symbol) => now >= (this.basisProbeDueAt.get(symbol) ?? 0),
      );
      if (charted !== undefined) return this.probeStoredBasis(charted);
    }
    const next = await selectNextStock(
      this.db,
      await selectMaintenanceCursor(this.db, 'stored-basis'),
    );
    if (next !== null) await this.probeStoredBasis(next);
    // Saved after the probe, so one that a restart cut short is run again.
    if (this.controller.signal.aborted) return;
    await saveMaintenanceCursor(this.db, 'stored-basis', next);
    if (this.state.storedBasisProbe) this.state.storedBasisProbe.passSymbol = next;
  }

  /**
   * One stock's stored-basis probe (stored-basis.ts): two stored sessions older than the live tail,
   * one from each half of the stored history, asked of the providers again. An open issue's recorded
   * sessions are asked too, so it closes only when they match, and later damage still shows.
   */
  private async probeStoredBasis(symbol: string): Promise<void> {
    const startedAt = Date.now();
    const probe = (this.state.storedBasisProbe ??= {
      completed: 0,
      mismatched: 0,
      failed: 0,
      lastCompletedAt: null,
      passSymbol: null,
    });
    // Until it is settled below: a stock that keeps failing must not hold every charted turn.
    this.basisProbeDueAt.set(
      symbol,
      startedAt + Math.min(UNSETTLED_BASIS_REPROBE_MS, this.config.basisProbeMs),
    );
    try {
      const state = await selectStoredBasisState(this.db, symbol);
      const drawn = await selectCandleTimesAtSpanShares(
        this.db,
        'stocks',
        symbol,
        '1d',
        startedAt - BASIS_PROBE_SETTLED_MS,
        // One session from each half of the stored history, drawn afresh on every probe: a
        // series rewritten only in part is caught by a later draw.
        [Math.random() / 2, 0.5 + Math.random() / 2],
      );
      const samples = await Promise.all(
        [...new Set([...selectRecordedSessions(state), ...drawn])].map(
          async (time): Promise<BasisSample> => {
            const { job, options } = stockDailySessionAudit(symbol, time);
            const outcome = await this.audits.candles(this.db, job, {
              now: Date.now(),
              timeoutMs: this.config.fetchTimeoutMs,
              signal: this.controller.signal,
              ...options,
            });
            return readBasisSample(time, outcome);
          },
        ),
      );
      if (samples.length > 0 && samples.every((sample) => sample.verdict === 'unknown')) {
        throw new Error('No probed day could be read.');
      }
      const kind = await this.settleStoredBasis(symbol, samples, state);
      const isDisputed = kind === STORED_BASIS_DISPUTED;
      if (!isDisputed) this.basisProbeDueAt.set(symbol, startedAt + this.config.basisProbeMs);
      probe.completed += 1;
      if (kind !== null && !isDisputed) probe.mismatched += 1;
      probe.lastCompletedAt = Date.now();
    } catch (error) {
      if (this.controller.signal.aborted) return;
      probe.failed += 1;
      // The next pass probes it again; one stock must not stop this one.
      logQualityEvent('warn', 'stored_basis_probe_failed', {
        symbol,
        errorCategory: errorCategory(error),
        errorCode: errorCode(error),
        errorMessage: errorMessage(error),
      });
    }
  }

  /**
   * Acts on one probe: restarts the walks, reports the series or closes its issue. Returns the kind
   * of the issue it saved, null when the series has none.
   */
  private async settleStoredBasis(
    symbol: string,
    samples: readonly BasisSample[],
    state: StoredBasisState | null,
  ): Promise<StoredBasisKind | null> {
    const now = Date.now();
    const decision = decideStoredBasis(samples, state, now, {
      graceMs: this.config.basisRebaseGraceMs,
      repeatMs: this.config.basisRebaseRepeatMs,
    });
    if (decision.action === 'none') return null;
    if (decision.action === 'resolve') {
      // A dispute moved no days.
      if (state?.kind !== STORED_BASIS_DISPUTED) await requestPeriodWalks(this.db, symbol);
      await resolveQualityIssues(this.db, [storedBasisIssueKey(symbol)]);
      logQualityEvent('info', 'stored_basis', { symbol, status: 'resolved' });
      return null;
    }
    let rebaseRequestedAt = state?.rebaseRequestedAt ?? null;
    let restarts = state?.restarts ?? 0;
    let restartedWalks: number | null = null;
    if (decision.action === 'rebase') {
      const rebase = await requestHistoryRebase(this.db, symbol);
      restartedWalks = rebase.restarted;
      // Null when a worker held the daily walk: the next probe asks again.
      rebaseRequestedAt = rebase.requestedAt;
      restarts = decision.restarts;
    }
    const { kind } = decision;
    const issue = buildStoredBasisIssue(
      symbol,
      kind,
      selectWatchedSamples(samples, state),
      { rebaseRequestedAt, restarts },
      restartedWalks,
    );
    await saveQualityIssue(this.db, 'candles', issue);
    logQualityEvent(kind === STORED_BASIS_UNREPAIRED ? 'warn' : 'info', 'stored_basis', {
      symbol,
      status: kind,
      action: decision.action,
      ...issue.details,
    });
    return kind;
  }

  private startMaintenance(
    name: string,
    intervalMs: number,
    action: () => Promise<void | boolean>,
  ): void {
    this.tasks.push(
      this.supervise(`maintenance:${name}`, async () => {
        if (!(await claimMaintenance(this.db, name, intervalMs))) return false;
        return (await action()) !== false;
      }),
    );
  }

  /**
   * Suspects a gap from the lake alone and pulls those series forward.
   *
   * Costs no provider call, so it can run over the whole universe on a cadence the provider-bound
   * sweep could never hold. It only reorders the queue: the audit that follows is unchanged, and a
   * series it says nothing about still gets its ordinary turn. Daily bars only — see
   * `session-coverage.ts` for why an absent intraday or weekly bar is not evidence.
   */
  private async censusSessions(): Promise<void> {
    if (!this.config.intervals.includes(SESSION_CENSUS_INTERVAL)) return;
    // Without a valid index this reads the entire candle lake on every tick, so it does not run.
    // Skipping costs only the census's head start: audits keep their ordinary rotation.
    if (!(await hasCensusIndex(this.db))) {
      logQualityEvent('warn', 'session_census_index_missing', { index: CENSUS_INDEX });
      return;
    }
    const since = Date.now() - SUSPECT_WINDOW_MS;
    for (const venue of ['stocks', 'indices']) {
      if (this.controller.signal.aborted) return;
      // Per venue, so one slow or failing venue cannot cost the other its census.
      try {
        await refreshSessionCensus(this.db, venue, SESSION_CENSUS_INTERVAL, {
          signal: this.controller.signal,
        });
        const candidates = await selectSessionGapCandidates(
          this.db,
          venue,
          SESSION_CENSUS_INTERVAL,
          { since, signal: this.controller.signal },
        );
        const promoted = await prioritizeGapCandidates(
          this.db,
          venue,
          SESSION_CENSUS_INTERVAL,
          candidates.map((candidate) => candidate.symbol),
          this.config.sessionPriorityMs,
          this.config.recheckMs,
        );
        // Deferral is the only place local evidence changes what the auditor does rather than
        // what it does first, so it runs only against a census populated enough to mean
        // something. An empty one is every fresh deployment's starting state.
        const sessions = await countSessionTimes(this.db, venue, SESSION_CENSUS_INTERVAL, {
          since,
        });
        const deferred =
          sessions >= MIN_SESSIONS_TO_DEFER
            ? await deferUnsuspectedSeries(
                this.db,
                venue,
                SESSION_CENSUS_INTERVAL,
                candidates.map((candidate) => candidate.symbol),
                this.config.unsuspectedDeferMs,
                this.config.unsuspectedFloorMs,
              )
            : 0;
        logQualityEvent('info', 'session_gap_candidates', {
          venue,
          interval: SESSION_CENSUS_INTERVAL,
          sessions,
          candidates: candidates.length,
          promoted,
          deferred,
          oldestMissing: candidates.length
            ? Math.min(...candidates.map((candidate) => candidate.oldestMissing))
            : null,
        });
      } catch (error) {
        if (this.controller.signal.aborted) return;
        logQualityEvent('warn', 'session_census_failed', {
          venue,
          errorCategory: errorCategory(error),
          errorCode: errorCode(error),
        });
      }
    }
  }

  private async auditScanner(): Promise<void> {
    // The full sweep owns its own lease so its cadence survives restarts without new state. Every
    // other turn reads only series whose candles moved, which is the only staleness a partial pass
    // can see; the window overlaps three turns so a slow or skipped tick cannot drop a change.
    // Held only for a turn up front: a sweep killed mid-flight must not book the whole cadence and
    // leave an hour in which nothing can detect an algorithm change or recover an incident.
    const full = await claimMaintenance(this.db, 'scanner-full', this.config.scannerAuditMs);
    const result = await this.audits.scanner(this.db, {
      intervals: this.config.scannerIntervals,
      recentOnlyMs: full ? undefined : this.config.scannerAuditMs * 3,
      signal: this.controller.signal,
    });
    for (const issue of result.issues) await saveQualityIssue(this.db, 'scanner', issue);
    await resolveScannerIssuesExcept(
      this.db,
      result.issues.map((issue) => issue.key),
      !result.complete,
    );
    if (full && result.complete)
      await recordMaintenance(this.db, 'scanner-full', this.config.scannerFullAuditMs);
    this.state.lastScannerAuditAt = Date.now();
    if (result.issues.length > 0)
      logQualityEvent('warn', 'scanner_audit', {
        checked: result.checked,
        queued: result.queued,
        issues: result.issues.length,
        pass: result.complete ? 'full' : 'recent',
      });
  }
}
