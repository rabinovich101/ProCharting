import {
  deleteStaleSymbolDirectoryRows,
  finishSymbolDirectoryRun,
  startSymbolDirectoryRun,
  upsertSymbolDirectory,
  type Db,
} from './db.ts';
import { fetchSymbolDirectory } from './tradingview.ts';

export interface SymbolDirectoryWorkerOptions {
  refreshMs: number;
  timeoutMs: number;
  /**
   * Below this many rows a refresh is treated as truncated: the directory is still updated, but the
   * prune is skipped so a short provider response cannot delete most of the searchable universe.
   */
  minPruneRows: number;
}

export interface SymbolDirectoryRefreshSummary {
  status: 'succeeded' | 'failed';
  rowsWritten: number;
  rowsRemoved: number;
  error?: string;
}

/** Identifies the shape of what was fetched, so a column change is visible in the run history. */
export const SYMBOL_DIRECTORY_SOURCE_VERSION = 'tradingview-directory-v1';

/**
 * One refresh of the searchable symbol directory.
 *
 * Failure semantics match the fundamentals worker: recorded and swallowed, previous rows keep
 * serving. An outage should make search slightly stale, never empty.
 */
export const refreshSymbolDirectory = async (
  db: Db,
  options: SymbolDirectoryWorkerOptions,
): Promise<SymbolDirectoryRefreshSummary> => {
  const runId = await startSymbolDirectoryRun(db, SYMBOL_DIRECTORY_SOURCE_VERSION);
  const startedAt = new Date();
  try {
    const rows = await fetchSymbolDirectory(options.timeoutMs);
    const rowsWritten = await upsertSymbolDirectory(db, rows, SYMBOL_DIRECTORY_SOURCE_VERSION);
    const rowsRemoved =
      rowsWritten >= options.minPruneRows
        ? await deleteStaleSymbolDirectoryRows(db, SYMBOL_DIRECTORY_SOURCE_VERSION, startedAt)
        : 0;
    await finishSymbolDirectoryRun(db, runId, { status: 'succeeded', rowsWritten });
    return { status: 'succeeded', rowsWritten, rowsRemoved };
  } catch (error) {
    const message = error instanceof Error ? error.message : 'symbol directory refresh failed';
    await finishSymbolDirectoryRun(db, runId, { status: 'failed', error: message });
    return { status: 'failed', rowsWritten: 0, rowsRemoved: 0, error: message };
  }
};

export class SymbolDirectoryWorker {
  private running = false;
  private active: Promise<void> | null = null;
  private timer: NodeJS.Timeout | null = null;
  private readonly db: Db;
  private readonly options: SymbolDirectoryWorkerOptions;

  constructor(db: Db, options: SymbolDirectoryWorkerOptions) {
    this.db = db;
    this.options = options;
  }

  start() {
    if (this.running) return;
    this.running = true;
    this.active = this.loop();
  }

  async stop() {
    this.running = false;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    await this.active?.catch(() => {});
    this.active = null;
  }

  private sleep(ms: number) {
    return new Promise<void>((resolve) => {
      this.timer = setTimeout(resolve, ms);
      this.timer.unref?.();
    });
  }

  private async loop() {
    while (this.running) {
      const summary = await refreshSymbolDirectory(this.db, this.options).catch(
        (error): SymbolDirectoryRefreshSummary => ({
          status: 'failed',
          rowsWritten: 0,
          rowsRemoved: 0,
          error: error instanceof Error ? error.message : String(error),
        }),
      );
      if (summary.status === 'failed') {
        console.warn(`[scanner] symbol directory refresh failed: ${summary.error ?? 'unknown error'}`);
      } else {
        console.log(
          `[scanner] symbol directory refreshed: ${summary.rowsWritten} written, ${summary.rowsRemoved} removed`,
        );
      }
      await this.sleep(this.options.refreshMs);
    }
  }
}
