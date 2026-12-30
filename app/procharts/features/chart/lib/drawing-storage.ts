/** Reconcile browser-local edits without reviving drawings removed by another chart tab. */

/** Deleted IDs survive legacy clients overwriting the drawing array across releases. */
export const DRAWING_DELETIONS_STORAGE_KEY = 'procharting.drawings.deletedIds.v1';

/**
 * Read the deletion journal without silently discarding protection on malformed data.
 * @returns The saved deleted IDs, or an empty set for installations without a journal.
 * @throws If the journal is not a JSON array of drawing IDs.
 */
export const parseDrawingDeletions = (raw: string | null): Set<string> => {
  const parsed: unknown = raw === null ? [] : JSON.parse(raw);
  if (!Array.isArray(parsed) || !parsed.every((id) => typeof id === 'string')) {
    throw new Error('Invalid drawing deletion journal');
  }
  return new Set(parsed);
};

/**
 * Retain saved deletions until a history action explicitly restores an ID.
 * @returns Reconciled drawings and the deletion journal to save before the drawing array.
 */
export const reconcileDrawingStorage = <Drawing extends { id: string }>(
  baseline: Drawing[],
  local: Drawing[],
  stored: Drawing[],
  deletedIds: ReadonlySet<string>,
  restoredIds: ReadonlySet<string>,
): { drawings: Drawing[]; deletedIds: Set<string> } => {
  const nextDeletedIds = new Set(deletedIds);
  const currentIds = new Set(local.map((drawing) => drawing.id));
  const storedIds = new Set(stored.map((drawing) => drawing.id));
  for (const drawing of baseline) {
    if (!currentIds.has(drawing.id) || !storedIds.has(drawing.id)) {
      nextDeletedIds.add(drawing.id);
    }
  }
  for (const id of restoredIds) {
    if (currentIds.has(id)) nextDeletedIds.delete(id);
    else nextDeletedIds.add(id);
  }
  const mergeBaseline = baseline.filter((drawing) => !restoredIds.has(drawing.id));
  const drawings = mergeDrawingSnapshots(mergeBaseline, local, stored).filter(
    (drawing) => !nextDeletedIds.has(drawing.id),
  );
  return { drawings, deletedIds: nextDeletedIds };
};

/**
 * Whether the merged drawings have to be written over `raw`, the stored text. A write replaces
 * whatever another tab has stored since `raw` was read, so text that only differs in format (an
 * older version's fields) is left alone until there is something to save: an edit, a deleted
 * drawing that an older version wrote back, or a drawing without an id, which would get another
 * one on every load.
 * @param stored The drawings of `raw`, as passed to `reconcileDrawingStorage`.
 */
export const hasDrawingsToSave = <Drawing extends { id: string }>(
  raw: string | null,
  stored: Drawing[],
  merged: Drawing[],
  deletedIds: ReadonlySet<string>,
): boolean => {
  // The merge keeps the stored object of every drawing this tab did not change.
  if (
    merged.length !== stored.length ||
    merged.some((drawing, index) => drawing !== stored[index])
  ) {
    return true;
  }
  const saved: unknown = raw === null ? [] : JSON.parse(raw);
  if (!Array.isArray(saved)) return true;
  return saved.some((drawing: { id?: unknown } | null) => {
    const id = drawing?.id;
    return typeof id !== 'string' || id === '' || deletedIds.has(id);
  });
};

/**
 * Apply only changes since this tab's last storage snapshot to the latest collection.
 * A deletion on either side wins over an edit; additions after a saved deletion (undo)
 * remain intentional additions. Local ordering wins only when this tab changed it.
 * @returns The merged drawing collection, preserving unrelated edits from other tabs.
 */
export const mergeDrawingSnapshots = <Drawing extends { id: string }>(
  baseline: Drawing[],
  local: Drawing[],
  stored: Drawing[],
): Drawing[] => {
  const previous = new Map(baseline.map((drawing) => [drawing.id, drawing]));
  const current = new Map(local.map((drawing) => [drawing.id, drawing]));
  const merged = new Map(
    stored
      .filter((drawing) => !previous.has(drawing.id) || current.has(drawing.id))
      .map((drawing) => [drawing.id, drawing]),
  );

  for (const drawing of local) {
    const before = previous.get(drawing.id);
    if (!before) {
      merged.set(drawing.id, drawing);
    } else if (
      merged.has(drawing.id) &&
      drawing !== before &&
      JSON.stringify(drawing) !== JSON.stringify(before)
    ) {
      merged.set(drawing.id, drawing);
    }
  }

  const orderChanged =
    baseline.length !== local.length ||
    baseline.some((drawing, index) => drawing.id !== local[index]?.id);
  const ordered = new Set((orderChanged ? local : stored).map((drawing) => drawing.id));
  for (const id of merged.keys()) ordered.add(id);
  return Array.from(ordered).flatMap((id) => {
    const drawing = merged.get(id);
    return drawing ? [drawing] : [];
  });
};
