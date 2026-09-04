import {
  finishSymbolClassificationRun,
  startSymbolClassificationRun,
  updateSymbolClassification,
  type Db,
} from './db.ts';
import { CancellableSleep } from './cancellable-sleep.ts';
import { fetchSymbolClassification } from './tradingview.ts';

export interface SymbolClassificationWorkerOptions {
  refreshMs: number;
  timeoutMs: number;
}

export interface SymbolClassificationRefreshSummary {
  status: 'succeeded' | 'failed';
  rowsWritten: number;
  error?: string;
}

/** Identifies the shape of what was fetched, so a column change is visible in the run history. */
export const SYMBOL_CLASSIFICATION_SOURCE_VERSION = 'tradingview-classification-v1';

/**
 * One refresh of every instrument's sector and industry.
 *
 * Failure semantics match the other two workers: recorded and swallowed, previous rows keep
 * serving. A provider outage should make a sector line slightly stale, never blank -- and because
 * the details pane already falls back to its per-asset-class constant, even a total outage degrades
 * to the behaviour that shipped before this feature existed.
 *
 * Unlike the directory refresh there is no prune step. This pass does not decide which symbols
 * exist; a symbol that disappears upstream is removed by the directory's own prune, which takes its
 * classification with it.
 */
export const refreshSymbolClassification = async (
  db: Db,
  options: SymbolClassificationWorkerOptions,
): Promise<SymbolClassificationRefreshSummary> => {
  const runId = await startSymbolClassificationRun(db, SYMBOL_CLASSIFICATION_SOURCE_VERSION);
  try {
    const rows = await fetchSymbolClassification(options.timeoutMs);
    const rowsWritten = await updateSymbolClassification(db, rows);
    await finishSymbolClassificationRun(db, runId, { status: 'succeeded', rowsWritten });
    return { status: 'succeeded', rowsWritten };
  } catch (error) {
    const message = error instanceof Error ? error.message : 'symbol classification refresh failed';
    await finishSymbolClassificationRun(db, runId, { status: 'failed', error: message });
    return { status: 'failed', rowsWritten: 0, error: message };
  }
};

export class SymbolClassificationWorker {
  private running = false;
  private active: Promise<void> | null = null;
  private readonly idleSleep = new CancellableSleep();
  private readonly db: Db;
  private readonly options: SymbolClassificationWorkerOptions;

  constructor(db: Db, options: SymbolClassificationWorkerOptions) {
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
      const summary = await refreshSymbolClassification(this.db, this.options).catch(
        (error): SymbolClassificationRefreshSummary => ({
          status: 'failed',
          rowsWritten: 0,
          error: error instanceof Error ? error.message : String(error),
        }),
      );
      if (summary.status === 'failed') {
        console.warn(
          `[scanner] symbol classification refresh failed: ${summary.error ?? 'unknown error'}`,
        );
      } else {
        console.log(`[scanner] symbol classification refreshed: ${summary.rowsWritten} written`);
      }
      await this.idleSleep.wait(this.options.refreshMs);
    }
  }
}
