/** Reconcile browser-local edits without reviving drawings removed by another chart tab. */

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
