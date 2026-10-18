import { CancellableSleep } from './cancellable-sleep.ts';
import {
  deleteExpiredSessionBars,
  enqueueSessionBarRefreshes,
  upsertSessionBars,
  type DbQueryExecutor,
  type SessionBarRow,
} from './db.ts';
import { fetchSessionBars } from './tradingview.ts';

export interface SessionBarWorkerOptions {
  refreshMs: number;
  timeoutMs: number;
  /**
   * Daily rows queued for a recompute per cycle, including what the queue already holds. It is the
   * snapshot worker's share spent on session bars, so it sets how stale a folded row can get: a
   * universe of N rows is refreshed every N / this cycles. 0 stores bars without queueing anything,
   * so they reach a row only when its own candles change.
   */
  refreshPerCycle: number;
  /** Injectable for tests; the running worker reads the provider. */
  fetchBars?: (timeoutMs: number) => Promise<SessionBarRow[]>;
  now?: () => number;
}

export interface SessionBarRefreshSummary {
  status: 'succeeded' | 'failed';
  /** Bars the provider returned that passed validation. */
  fetched: number;
  /** New or changed bars stored; unchanged ones and symbols without a daily row are not written. */
  written: number;
  expired: number;
  queued: number;
  error?: string;
}

/**
 * One cycle: store the provider's bars, drop expired ones, queue the rows whose bar moved.
 *
 * A failed fetch keeps the stored bars and still queues: the bars in hand are no worse than they
 * were a minute ago, and a new leader starts with rows the previous one never reached. Only a
 * failed database write fails the cycle.
 */
export const refreshSessionBars = async (
  db: DbQueryExecutor,
  options: SessionBarWorkerOptions,
): Promise<SessionBarRefreshSummary> => {
  const fetchBars = options.fetchBars ?? fetchSessionBars;
  const now = options.now ?? Date.now;
  let bars: SessionBarRow[] = [];
  let fetchError: string | undefined;
  try {
    bars = await fetchBars(options.timeoutMs);
  } catch (error) {
    fetchError = error instanceof Error ? error.message : 'session bar fetch failed';
  }
  try {
    const written = await upsertSessionBars(db, bars);
    const at = now();
    const expired = await deleteExpiredSessionBars(db, at);
    const queued = await enqueueSessionBarRefreshes(db, options.refreshPerCycle, at);
    return {
      status: fetchError === undefined ? 'succeeded' : 'failed',
      fetched: bars.length,
      written,
      expired,
      queued,
      ...(fetchError === undefined ? {} : { error: fetchError }),
    };
  } catch (error) {
    return {
      status: 'failed',
      fetched: bars.length,
      written: 0,
      expired: 0,
      queued: 0,
      error: error instanceof Error ? error.message : 'session bar refresh failed',
    };
  }
};

/** Leader-only loop around `refreshSessionBars`, on the fundamentals worker's pattern. */
export class SessionBarWorker {
  private running = false;
  private active: Promise<void> | null = null;
  private readonly idleSleep = new CancellableSleep();
  private readonly db: DbQueryExecutor;
  private readonly options: SessionBarWorkerOptions;

  constructor(db: DbQueryExecutor, options: SessionBarWorkerOptions) {
    this.db = db;
    this.options = options;
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    this.idleSleep.reset();
    this.active = this.loop();
  }

  async stop(): Promise<void> {
    this.running = false;
    this.idleSleep.cancel();
    await this.active?.catch(() => {});
    this.active = null;
  }

  private async loop(): Promise<void> {
    while (this.running) {
      const summary = await refreshSessionBars(this.db, this.options);
      // Failures only: on a one-minute cadence a line per run would bury the rest.
      if (summary.status === 'failed') {
        console.warn(`[scanner] session bar refresh failed: ${summary.error ?? 'unknown error'}`);
      }
      await this.idleSleep.wait(this.options.refreshMs);
    }
  }
}
