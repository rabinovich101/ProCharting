import {
  deleteStaleSymbolDirectoryRows,
  finishSymbolDirectoryRun,
  startSymbolDirectoryRun,
  upsertSymbolDirectory,
  type Db,
} from './db.ts';
import { CancellableSleep } from './cancellable-sleep.ts';
import { resolveHomeExchanges } from './home-listings.ts';
import { fetchForeignListings, fetchSymbolDirectory } from './tradingview.ts';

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

/**
 * Identifies the shape of what was fetched, so a column change is visible in the run history.
 *
 * Bumping it is safe: the prune deletes rows of another version only after a successful upsert of
 * at least `minPruneRows`, and that upsert has just restamped every listing the provider still
 * returns. The rows it removes are exactly the ones an unbumped run would remove. v2 added the fund
 * NAV total returns and the instrument typespecs; v3 the home exchange of a dual-listed share.
 */
export const SYMBOL_DIRECTORY_SOURCE_VERSION = 'tradingview-directory-v3';

/**
 * The foreign exchange each ordinary share also trades on, or null when the global listing table
 * could not be read. That table is a second, larger request, and its failure must not cost the
 * directory its refresh: the upsert then leaves the stored answers alone.
 */
const fetchHomeExchanges = async (
  rows: Parameters<typeof resolveHomeExchanges>[0],
  timeoutMs: number,
): Promise<Map<string, string> | null> => {
  try {
    return resolveHomeExchanges(rows, await fetchForeignListings(timeoutMs));
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.warn(`[scanner] foreign listings fetch failed: ${message}`);
    return null;
  }
};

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
  // `startedAt` is the database's clock, not this process's: the prune compares it against
  // `fetched_at`, which the upsert writes as `now()`. Both sides of that predicate have to come
  // from the same clock or a fast app clock deletes the rows the run has just written.
  const run = await startSymbolDirectoryRun(db, SYMBOL_DIRECTORY_SOURCE_VERSION);
  try {
    const rows = await fetchSymbolDirectory(options.timeoutMs);
    const homeExchanges = await fetchHomeExchanges(rows, options.timeoutMs);
    const rowsWritten = await upsertSymbolDirectory(
      db,
      rows,
      SYMBOL_DIRECTORY_SOURCE_VERSION,
      homeExchanges,
    );
    const rowsRemoved =
      rowsWritten >= options.minPruneRows
        ? await deleteStaleSymbolDirectoryRows(db, SYMBOL_DIRECTORY_SOURCE_VERSION, run.startedAt)
        : 0;
    await finishSymbolDirectoryRun(db, run.id, { status: 'succeeded', rowsWritten });
    return { status: 'succeeded', rowsWritten, rowsRemoved };
  } catch (error) {
    const message = error instanceof Error ? error.message : 'symbol directory refresh failed';
    await finishSymbolDirectoryRun(db, run.id, { status: 'failed', error: message });
    return { status: 'failed', rowsWritten: 0, rowsRemoved: 0, error: message };
  }
};

export class SymbolDirectoryWorker {
  private running = false;
  private active: Promise<void> | null = null;
  private readonly idleSleep = new CancellableSleep();
  private readonly db: Db;
  private readonly options: SymbolDirectoryWorkerOptions;

  constructor(db: Db, options: SymbolDirectoryWorkerOptions) {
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
      await this.idleSleep.wait(this.options.refreshMs);
    }
  }
}
