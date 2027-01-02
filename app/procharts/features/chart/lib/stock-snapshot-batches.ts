import { MAX_SNAPSHOT_SYMBOLS, MAX_TICK_SYMBOLS } from '../../../lib/stock-ticks.ts';
import {
  startVisibilityAwareInterval,
  type VisibilityAwareIntervalDeps,
} from './visibility-aware-interval.ts';

/** The stock rows of a list that get quotes: both the poll and the tick stream take these. */
export const takeQuotedStocks = (symbols: readonly string[]): string[] =>
  Array.from(new Set(symbols)).slice(0, MAX_TICK_SYMBOLS);

/**
 * How often one batch is polled. The server caches an answer for 15s, so up to two batches can be
 * asked for every 5s; more would come back after their cache ended and each cost a full provider
 * load, so they are asked for half as often.
 */
export const getBatchPollMs = (batchCount: number): number => (batchCount > 2 ? 10_000 : 5_000);

/** One snapshot request per entry. */
export const createSnapshotBatches = (symbols: readonly string[]): string[][] =>
  Array.from({ length: Math.ceil(symbols.length / MAX_SNAPSHOT_SYMBOLS) }, (_, index) =>
    symbols.slice(index * MAX_SNAPSHOT_SYMBOLS, (index + 1) * MAX_SNAPSHOT_SYMBOLS),
  );

/**
 * Loads every batch once, then one batch per turn, until the returned function is called.
 *
 * @param load Loads one batch and never rejects.
 * @param onSettled Called once every batch has had an answer or a failure.
 */
export const startSnapshotPolls = ({
  batches,
  load,
  onSettled,
  intervalDeps = {},
}: {
  batches: readonly (readonly string[])[];
  load: (batch: readonly string[]) => Promise<void>;
  onSettled: () => void;
  intervalDeps?: VisibilityAwareIntervalDeps;
}): (() => void) => {
  const now = intervalDeps.now ?? Date.now;
  const pollMs = getBatchPollMs(batches.length);
  const answered = new Set<number>();
  let stopped = false;
  let turn = 0;
  let lastPollAt = now();

  const loadBatch = async (index: number) => {
    const batch = batches[index];
    if (!batch) return;
    await load(batch);
    if (stopped || answered.size === batches.length) return;
    answered.add(index);
    if (answered.size === batches.length) onSettled();
  };
  const loadAll = async () => {
    // One after another: together they would be a burst of up to 400 provider requests.
    for (let index = 0; index < batches.length && !stopped; index += 1) await loadBatch(index);
  };

  void loadAll();
  const stopPolling = startVisibilityAwareInterval(
    () => {
      const sincePoll = now() - lastPollAt;
      lastPollAt = now();
      // Back from a hidden tab: every row is as old as the absence, not only the batch in turn. Twice
      // the period, because a timer is always a little late.
      if (sincePoll > 2 * pollMs) {
        void loadAll();
        return;
      }
      void loadBatch(turn % batches.length);
      turn += 1;
    },
    pollMs,
    intervalDeps,
  );
  return () => {
    stopped = true;
    stopPolling();
  };
};
