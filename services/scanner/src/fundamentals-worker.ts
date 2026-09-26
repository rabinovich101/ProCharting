import {
  finishFundamentalsRun,
  startFundamentalsRun,
  upsertFundamentals,
  type Db,
} from './db.ts';
import { CancellableSleep } from './cancellable-sleep.ts';
import { fetchFundamentals } from './tradingview.ts';

export interface FundamentalsWorkerOptions {
  refreshMs: number;
  timeoutMs: number;
}

export interface FundamentalsRefreshSummary {
  status: 'succeeded' | 'failed';
  rowsWritten: number;
  error?: string;
}

/** Identifies the shape of what was fetched, so a column change is visible in the run history. */
export const FUNDAMENTALS_SOURCE_VERSION = 'tradingview-fundamentals-v3';

/**
 * One refresh of the fundamentals snapshot.
 *
 * A failure is recorded and swallowed rather than thrown: the previous snapshot keeps serving. The
 * alternative -- clearing the table or letting the error reach the scan -- would turn a provider
 * blip into an empty scanner, which is a far worse answer than slightly older fundamentals. The
 * scan boundary reports the age, so stale data is never silently passed off as current.
 */
export const refreshFundamentals = async (
  db: Db,
  options: FundamentalsWorkerOptions,
): Promise<FundamentalsRefreshSummary> => {
  const runId = await startFundamentalsRun(db, FUNDAMENTALS_SOURCE_VERSION);
  try {
    const rows = await fetchFundamentals(options.timeoutMs);
    const rowsWritten = await upsertFundamentals(db, rows, FUNDAMENTALS_SOURCE_VERSION);
    await finishFundamentalsRun(db, runId, { status: 'succeeded', rowsWritten });
    return { status: 'succeeded', rowsWritten };
  } catch (error) {
    const message = error instanceof Error ? error.message : 'fundamentals refresh failed';
    await finishFundamentalsRun(db, runId, { status: 'failed', error: message });
    return { status: 'failed', rowsWritten: 0, error: message };
  }
};

export class FundamentalsWorker {
  private running = false;
  private active: Promise<void> | null = null;
  private readonly idleSleep = new CancellableSleep();
  private readonly db: Db;
  private readonly options: FundamentalsWorkerOptions;

  constructor(db: Db, options: FundamentalsWorkerOptions) {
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
      const summary = await refreshFundamentals(this.db, this.options).catch(
        (error): FundamentalsRefreshSummary => ({
          status: 'failed',
          rowsWritten: 0,
          error: error instanceof Error ? error.message : String(error),
        }),
      );
      if (summary.status === 'failed') {
        console.warn(`[scanner] fundamentals refresh failed: ${summary.error ?? 'unknown error'}`);
      }
      await this.idleSleep.wait(this.options.refreshMs);
    }
  }
}
