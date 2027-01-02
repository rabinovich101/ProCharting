import { MAX_SNAPSHOT_SYMBOLS, MAX_TICK_SYMBOLS } from '../../../lib/stock-ticks.ts';

/** The stock rows of a list that get quotes: both the poll and the tick stream take these. */
export const takeQuotedStocks = (symbols: readonly string[]): string[] =>
  Array.from(new Set(symbols)).slice(0, MAX_TICK_SYMBOLS);

/** One snapshot request per entry. */
export const createSnapshotBatches = (symbols: readonly string[]): string[][] =>
  Array.from({ length: Math.ceil(symbols.length / MAX_SNAPSHOT_SYMBOLS) }, (_, index) =>
    symbols.slice(index * MAX_SNAPSHOT_SYMBOLS, (index + 1) * MAX_SNAPSHOT_SYMBOLS),
  );
