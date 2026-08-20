export const DEFAULT_CHART_HISTORY_MAX_DEPTH = 100;

export type CloneChartHistorySnapshot<T> = (snapshot: T) => T;

export interface ChartHistoryOptions<T> {
  readonly clone: CloneChartHistorySnapshot<T>;
  readonly maxDepth?: number;
}

export interface EmptyChartHistoryStep<T> {
  readonly moved: false;
  readonly history: ChartHistory<T>;
  readonly label: null;
}

export interface AppliedChartHistoryStep<T> {
  readonly moved: true;
  readonly history: ChartHistory<T>;
  readonly snapshot: T;
  readonly label: string;
}

export type ChartHistoryStep<T> = EmptyChartHistoryStep<T> | AppliedChartHistoryStep<T>;

export interface ChartHistory<T> {
  readonly canUndo: boolean;
  readonly canRedo: boolean;
  readonly undoLabel: string | null;
  readonly redoLabel: string | null;
  readonly undoDepth: number;
  readonly redoDepth: number;
  record(snapshot: T, label: string): ChartHistory<T>;
  undo(currentSnapshot: T): ChartHistoryStep<T>;
  redo(currentSnapshot: T): ChartHistoryStep<T>;
  clear(): ChartHistory<T>;
}

interface ChartHistoryEntry<T> {
  readonly snapshot: T;
  readonly label: string;
}

const appendBounded = <T>(
  entries: readonly ChartHistoryEntry<T>[],
  entry: ChartHistoryEntry<T>,
  maxDepth: number,
): readonly ChartHistoryEntry<T>[] => {
  const overflow = entries.length + 1 - maxDepth;

  return overflow > 0 ? [...entries.slice(overflow), entry] : [...entries, entry];
};

const validateMaxDepth = (maxDepth: number) => {
  if (!Number.isSafeInteger(maxDepth) || maxDepth <= 0) {
    throw new RangeError('Chart history maxDepth must be a positive finite integer.');
  }
};

const buildChartHistory = <T>(
  undoEntries: readonly ChartHistoryEntry<T>[],
  redoEntries: readonly ChartHistoryEntry<T>[],
  clone: CloneChartHistorySnapshot<T>,
  maxDepth: number,
): ChartHistory<T> => {
  const undoEntry = undoEntries[undoEntries.length - 1] ?? null;
  const redoEntry = redoEntries[redoEntries.length - 1] ?? null;
  const history: ChartHistory<T> = {
    canUndo: undoEntry !== null,
    canRedo: redoEntry !== null,
    undoLabel: undoEntry?.label ?? null,
    redoLabel: redoEntry?.label ?? null,
    undoDepth: undoEntries.length,
    redoDepth: redoEntries.length,
    record(snapshot, label) {
      return buildChartHistory(
        appendBounded(undoEntries, { snapshot: clone(snapshot), label }, maxDepth),
        [],
        clone,
        maxDepth,
      );
    },
    undo(currentSnapshot) {
      if (!undoEntry) return { moved: false, history, label: null };

      return {
        moved: true,
        history: buildChartHistory(
          undoEntries.slice(0, -1),
          appendBounded(
            redoEntries,
            { snapshot: clone(currentSnapshot), label: undoEntry.label },
            maxDepth,
          ),
          clone,
          maxDepth,
        ),
        snapshot: clone(undoEntry.snapshot),
        label: undoEntry.label,
      };
    },
    redo(currentSnapshot) {
      if (!redoEntry) return { moved: false, history, label: null };

      return {
        moved: true,
        history: buildChartHistory(
          appendBounded(
            undoEntries,
            { snapshot: clone(currentSnapshot), label: redoEntry.label },
            maxDepth,
          ),
          redoEntries.slice(0, -1),
          clone,
          maxDepth,
        ),
        snapshot: clone(redoEntry.snapshot),
        label: redoEntry.label,
      };
    },
    clear() {
      return undoEntries.length === 0 && redoEntries.length === 0
        ? history
        : buildChartHistory([], [], clone, maxDepth);
    },
  };

  return Object.freeze(history);
};

export const createChartHistory = <T>({
  clone,
  maxDepth = DEFAULT_CHART_HISTORY_MAX_DEPTH,
}: ChartHistoryOptions<T>): ChartHistory<T> => {
  validateMaxDepth(maxDepth);

  return buildChartHistory([], [], clone, maxDepth);
};
