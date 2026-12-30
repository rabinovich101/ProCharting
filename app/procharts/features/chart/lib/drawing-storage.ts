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
 * Apply only changes since this tab's last storage snapshot to the latest collection.
 * A deletion on either side wins over an edit; additions after a saved deletion (undo)
 * remain intentional additions. Local ordering wins only when this tab changed it: adding or
 * deleting a drawing leaves the saved order of the others alone.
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

  return orderMergedIds(baseline, local, stored).flatMap((id) => {
    const drawing = merged.get(id);
    return drawing ? [drawing] : [];
  });
};

const orderMergedIds = <Drawing extends { id: string }>(
  baseline: Drawing[],
  local: Drawing[],
  stored: Drawing[],
): string[] => {
  const baselineIds = new Set(baseline.map((drawing) => drawing.id));
  const localIds = local.map((drawing) => drawing.id);
  const storedIds = stored.map((drawing) => drawing.id);
  const keptIds = localIds.filter((id) => baselineIds.has(id));
  const keptIdSet = new Set(keptIds);
  const reordered = baseline
    .filter((drawing) => keptIdSet.has(drawing.id))
    .some((drawing, index) => drawing.id !== keptIds[index]);
  if (reordered) return Array.from(new Set([...localIds, ...storedIds]));

  const ordered = Array.from(new Set(storedIds));
  // From the top of the stack down: a drawing this tab added goes under the next one above it, and
  // without one on top of the drawings this tab knew.
  let above: string | undefined;
  for (const id of [...localIds].reverse()) {
    if (!ordered.includes(id)) {
      const position =
        above === undefined
          ? ordered.findLastIndex((orderedId) => keptIdSet.has(orderedId)) + 1
          : ordered.indexOf(above);
      ordered.splice(position, 0, id);
    }
    above = id;
  }
  return ordered;
};
