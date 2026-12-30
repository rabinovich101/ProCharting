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

/**
 * The drawings this tab has not moved, from the whole list. A drawing is only ever moved to the
 * front or to the back of it, so the others are still next to each other in between: the longest
 * run in the old order. Of two equally long ones it is the lower, as if the rest had been brought
 * to the front.
 */
const findUnmovedIds = (reference: readonly string[], ids: readonly string[]): Set<string> => {
  const places = new Map(reference.map((id, index) => [id, index]));
  const known = ids.filter((id) => places.has(id));
  let longest: string[] = [];
  let start = 0;
  known.forEach((id, index) => {
    const next = known[index + 1];
    if (next !== undefined && places.get(id)! < places.get(next)!) return;
    if (index + 1 - start > longest.length) longest = known.slice(start, index + 1);
    start = index + 1;
  });
  return new Set(longest);
};

/** Puts the drawings of `placedIds` where this tab has them, and leaves the others in order. */
const placeIds = (
  storedIds: readonly string[],
  localIds: readonly string[],
  placedIds: ReadonlySet<string>,
): string[] => {
  const ordered = storedIds.filter((id) => !placedIds.has(id));
  const orderedIds = new Set(ordered);
  const knownIds = new Set(localIds.filter((id) => orderedIds.has(id)));
  const topKnownIndex = localIds.findLastIndex((id) => knownIds.has(id));

  localIds.forEach((id, index) => {
    if (!placedIds.has(id)) return;
    let below = index - 1;
    while (below >= 0 && !orderedIds.has(localIds[below]!)) below -= 1;
    let position: number;
    if (index > topKnownIndex) {
      // In front of everything this tab knew, and behind what only another tab has added.
      position = ordered.findLastIndex((other) => knownIds.has(other)) + 1;
    } else if (below < 0) {
      position = Math.max(
        0,
        ordered.findIndex((other) => knownIds.has(other)),
      );
    } else {
      position = ordered.indexOf(localIds[below]!) + 1;
    }
    ordered.splice(position, 0, id);
    orderedIds.add(id);
    knownIds.add(id);
  });
  return ordered;
};

type OrderLists = Record<'baseline' | 'local' | 'stored', readonly string[]>;

/**
 * One stack from back to front: the saved order with this tab's additions and moves put in. A
 * stack that still has its old order has seen no move, whatever has moved around it.
 */
const orderStack = (
  { baseline, local, stored }: OrderLists,
  unmovedIds: ReadonlySet<string>,
): string[] => {
  const baselineIds = new Set(baseline);
  const localIds = new Set(local);
  const storedIds = new Set(stored);
  const before = baseline.filter((id) => localIds.has(id));
  const after = local.filter((id) => baselineIds.has(id));
  const hasMoves = before.some((id, index) => id !== after[index]);
  const placedIds = new Set(
    local.filter(
      (id) => !storedIds.has(id) || (hasMoves && baselineIds.has(id) && !unmovedIds.has(id)),
    ),
  );
  return placeIds(stored, local, placedIds);
};

const filterLists = (lists: OrderLists, keep: (id: string) => boolean): OrderLists => ({
  baseline: lists.baseline.filter(keep),
  local: lists.local.filter(keep),
  stored: lists.stored.filter(keep),
});

/**
 * Orders a pane with drawings that show on every symbol. Each symbol is ordered with those, and
 * not against the other symbols, which are never seen together with it.
 */
const orderSharedPane = (
  lists: OrderLists,
  unmovedIds: ReadonlySet<string>,
  symbolOf: (id: string) => string | null,
): string[] => {
  const isShared = (id: string) => symbolOf(id) === null;
  const storedIds = new Set(lists.stored);
  // A shared drawing that is new here goes in last: only the whole pane tells what it was put on.
  const known = filterLists(lists, (id) => storedIds.has(id) || !isShared(id));
  const symbols = new Set([...known.stored, ...known.local].map(symbolOf));
  symbols.delete(null);
  const views = Array.from(symbols, (symbol) =>
    orderStack(
      filterLists(known, (id) => symbolOf(id) === symbol || isShared(id)),
      unmovedIds,
    ),
  );
  const sharedIds = views[0]?.filter(isShared) ?? [];
  const isSameOnAll =
    views.length > 0 &&
    views.every((view) => view.filter(isShared).every((id, index) => id === sharedIds[index]));
  // As one stack: what nobody moved stays in order, also where two symbols want different things.
  let ordered = orderStack(known, unmovedIds);
  if (isSameOnAll) {
    // Every symbol gets its own order. Between two symbols the one of the whole pane counts, for
    // a new shared drawing that goes in between them.
    const places = new Map(ordered.map((id, index) => [id, index]));
    const next = views.map(() => 0);
    ordered = ordered.map(() => {
      const heads = views.map((view, index) => view[next[index]!]);
      const own = heads.filter((id) => id !== undefined && !isShared(id)) as string[];
      // A shared one is next only when it is on every symbol.
      const id =
        own.length > 0
          ? own.reduce((lowest, head) => (places.get(head)! < places.get(lowest)! ? head : lowest))
          : heads.find((head) => head !== undefined)!;
      heads.forEach((head, index) => {
        if (head === id) next[index]! += 1;
      });
      return id;
    });
  }
  const newIds = lists.local.filter((id) => isShared(id) && !storedIds.has(id));
  return placeIds(ordered, lists.local, new Set(newIds));
};

interface StackedDrawing {
  id: string;
  paneIndex?: number;
  symbol?: string;
  indicatorId?: string;
  indicatorScope?: string;
  syncGlobally?: boolean;
}

/** Whether this tab has neither added nor moved a drawing. */
const hasSavedOrder = ({ baseline, local, stored }: OrderLists): boolean => {
  const localIds = new Set(local);
  const baselineIds = new Set(baseline);
  const storedIds = new Set(stored);
  const kept = baseline.filter((id) => localIds.has(id));
  let index = 0;
  return local.every((id) => {
    if (!storedIds.has(id)) return false;
    if (!baselineIds.has(id)) return true;
    index += 1;
    return kept[index - 1] === id;
  });
};

/**
 * Orders the merged drawings. Only drawings that can cover each other are ordered against each
 * other: the ones of a symbol on a pane, and the ones that show on every symbol.
 */
const orderMergedDrawings = <Drawing extends { id: string }>(
  merged: ReadonlyMap<string, Drawing>,
  baseline: Drawing[],
  local: Drawing[],
  stored: Drawing[],
): Drawing[] => {
  const idsOf = (drawings: Drawing[]) =>
    Array.from(new Set(drawings.map((drawing) => drawing.id))).filter((id) => merged.has(id));
  const lists = { baseline: idsOf(baseline), local: idsOf(local), stored: idsOf(stored) };
  if (hasSavedOrder(lists)) return lists.stored.map((id) => merged.get(id)!);

  const symbolOf = (id: string) => {
    const { symbol, syncGlobally } = merged.get(id) as StackedDrawing;
    return syncGlobally || symbol === '' ? null : String(symbol);
  };
  const paneOf = (id: string) => {
    const { paneIndex, indicatorId, indicatorScope } = merged.get(id) as StackedDrawing;
    return JSON.stringify([paneIndex, indicatorId, indicatorScope]);
  };
  const panes = new Map(Array.from(merged.keys()).map((id) => [id, paneOf(id)]));
  const sharedPanes = new Set(
    Array.from(merged.keys())
      .filter((id) => symbolOf(id) === null)
      .map((id) => panes.get(id)!),
  );
  const stackOf = (id: string) => {
    const pane = panes.get(id)!;
    return sharedPanes.has(pane) ? pane : `${pane}${symbolOf(id)}`;
  };
  const stacks = new Map<string, { [List in keyof OrderLists]: string[] }>();
  for (const list of ['stored', 'local', 'baseline'] as const) {
    for (const id of lists[list]) {
      const stack = stackOf(id);
      if (!stacks.has(stack)) stacks.set(stack, { baseline: [], local: [], stored: [] });
      stacks.get(stack)![list].push(id);
    }
  }
  // From the full lists: a drawing that is gone by now still shows which of the others were moved.
  const unmovedIds = findUnmovedIds(
    baseline.map((drawing) => drawing.id),
    local.map((drawing) => drawing.id),
  );
  const orderedStacks = new Map(
    Array.from(stacks, ([stack, stackLists]) => {
      const ids = sharedPanes.has(stack)
        ? orderSharedPane(stackLists, unmovedIds, symbolOf)
        : orderStack(stackLists, unmovedIds);
      return [stack, ids.values()] as const;
    }),
  );

  // Every stack fills the places it has in the saved list; what it has more goes to the end.
  const ordered = lists.stored.map((id) => orderedStacks.get(stackOf(id))!.next().value as string);
  for (const ids of orderedStacks.values()) ordered.push(...ids);
  return ordered.map((id) => merged.get(id)!);
};
