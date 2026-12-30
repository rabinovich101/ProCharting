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
  // A restored drawing is new content, but the baseline still says where it was in the stack.
  const drawings = mergeDrawingSnapshots(mergeBaseline, local, stored, baseline).filter(
    (drawing) => !nextDeletedIds.has(drawing.id),
  );
  return { drawings, deletedIds: nextDeletedIds };
};

/**
 * Apply only changes since this tab's last storage snapshot to the latest collection.
 * A deletion on either side wins over an edit; additions after a saved deletion (undo)
 * remain intentional additions. Only the drawings this tab added or moved are placed by its
 * order; the others keep the saved one (`orderMergedDrawings`).
 * @param orderBaseline The order this tab started from, when `baseline` leaves drawings out.
 * @returns The merged drawing collection, preserving unrelated edits from other tabs.
 */
export const mergeDrawingSnapshots = <Drawing extends { id: string }>(
  baseline: Drawing[],
  local: Drawing[],
  stored: Drawing[],
  orderBaseline: Drawing[] = baseline,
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

  return orderMergedDrawings(merged, orderBaseline, local, stored);
};

/** The longest run of `ids` that is in the order of `reference`: what is left was moved. */
const findUnmovedIds = (reference: string[], ids: string[]): Set<string> => {
  const places = new Map(reference.map((id, index) => [id, index]));
  const known = ids.filter((id) => places.has(id));
  const lengths: number[] = [];
  const previous: number[] = [];
  let last = -1;
  known.forEach((id, index) => {
    lengths[index] = 1;
    previous[index] = -1;
    for (let before = 0; before < index; before += 1) {
      if (places.get(known[before]!)! < places.get(id)! && lengths[before]! >= lengths[index]!) {
        lengths[index] = lengths[before]! + 1;
        previous[index] = before;
      }
    }
    if (last === -1 || lengths[index]! > lengths[last]!) last = index;
  });
  const unmoved = new Set<string>();
  for (let index = last; index !== -1; index = previous[index]!) unmoved.add(known[index]!);
  return unmoved;
};

/** One stack from back to front: the saved order with this tab's additions and moves put in. */
const orderStack = (baselineIds: string[], localIds: string[], storedIds: string[]): string[] => {
  const unmovedIds = findUnmovedIds(baselineIds, localIds);
  const baselineIdSet = new Set(baselineIds);
  const storedIdSet = new Set(storedIds);
  const isPlacedHere = (id: string) =>
    baselineIdSet.has(id) ? !unmovedIds.has(id) || !storedIdSet.has(id) : !storedIdSet.has(id);
  const placedIds = new Set(localIds.filter(isPlacedHere));
  const ordered = storedIds.filter((id) => !placedIds.has(id));
  const knownIds = new Set(localIds.filter((id) => !placedIds.has(id)));
  const topKnownIndex = localIds.findLastIndex((id) => knownIds.has(id));

  localIds.forEach((id, index) => {
    if (!placedIds.has(id)) return;
    const below = localIds.slice(0, index).findLast((lower) => ordered.includes(lower));
    let position: number;
    if (index > topKnownIndex) {
      // In front of everything this tab knew, and behind what only another tab has added.
      position = ordered.findLastIndex((other) => knownIds.has(other)) + 1;
    } else if (below === undefined) {
      position = Math.max(
        0,
        ordered.findIndex((other) => knownIds.has(other)),
      );
    } else {
      position = ordered.indexOf(below) + 1;
    }
    ordered.splice(position, 0, id);
    knownIds.add(id);
  });
  return ordered;
};

interface StackedDrawing {
  id: string;
  paneIndex?: number;
  symbol?: string;
  indicatorId?: string;
  indicatorScope?: string;
  syncGlobally?: boolean;
}

/**
 * Orders the merged drawings. Only drawings that can cover each other are ordered against each
 * other: the ones of a symbol on a pane. A pane with a drawing that shows on every symbol is one
 * stack.
 */
const orderMergedDrawings = <Drawing extends { id: string }>(
  merged: ReadonlyMap<string, Drawing>,
  baseline: Drawing[],
  local: Drawing[],
  stored: Drawing[],
): Drawing[] => {
  const paneOf = ({ paneIndex, indicatorId, indicatorScope }: StackedDrawing) =>
    JSON.stringify([paneIndex, indicatorId, indicatorScope]);
  const sharedPanes = new Set(
    Array.from(merged.values() as Iterable<StackedDrawing>)
      .filter((drawing) => drawing.syncGlobally || drawing.symbol === '')
      .map(paneOf),
  );
  const stackOf = (id: string) => {
    const drawing = merged.get(id) as StackedDrawing;
    const pane = paneOf(drawing);
    return sharedPanes.has(pane) ? pane : `${pane}${drawing.symbol}`;
  };
  const splitByStack = (drawings: Drawing[]) => {
    const stacks = new Map<string, string[]>();
    for (const id of new Set(drawings.map((drawing) => drawing.id))) {
      if (!merged.has(id)) continue;
      const stack = stackOf(id);
      stacks.set(stack, [...(stacks.get(stack) ?? []), id]);
    }
    return stacks;
  };
  const baselineStacks = splitByStack(baseline);
  const localStacks = splitByStack(local);
  const storedStacks = splitByStack(stored);
  const orderedStacks = new Map(
    [...new Set([...storedStacks.keys(), ...localStacks.keys()])].map((stack) => {
      const idsOf = (stacks: Map<string, string[]>) => stacks.get(stack) ?? [];
      return [
        stack,
        orderStack(idsOf(baselineStacks), idsOf(localStacks), idsOf(storedStacks)),
      ] as const;
    }),
  );

  // Every stack fills the places it has in the saved list; what it has more goes to the end.
  const ordered = Array.from(new Set(stored.map((drawing) => drawing.id)))
    .filter((id) => merged.has(id))
    .map((id) => orderedStacks.get(stackOf(id))!.shift()!);
  for (const ids of orderedStacks.values()) ordered.push(...ids);
  return ordered.map((id) => merged.get(id)!);
};
