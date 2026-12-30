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
const findUnmovedIds = (reference: readonly string[], ids: readonly string[]): Set<string> => {
  const places = new Map(reference.map((id, index) => [id, index]));
  const known = ids.filter((id) => places.has(id));
  // For every length, the run of that length that ends earliest in the reference.
  const runEnds: number[] = [];
  const previous: number[] = [];
  known.forEach((id, index) => {
    const place = places.get(id)!;
    let low = 0;
    let high = runEnds.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (places.get(known[runEnds[middle]!]!)! < place) low = middle + 1;
      else high = middle;
    }
    previous[index] = low > 0 ? runEnds[low - 1]! : -1;
    runEnds[low] = index;
  });
  const unmoved = new Set<string>();
  for (let index = runEnds.at(-1) ?? -1; index !== -1; index = previous[index]!) {
    unmoved.add(known[index]!);
  }
  return unmoved;
};

/** One stack from back to front: the saved order with this tab's additions and moves put in. */
const orderStack = (
  baselineIds: readonly string[],
  localIds: readonly string[],
  storedIds: readonly string[],
): string[] => {
  const unmovedIds = findUnmovedIds(baselineIds, localIds);
  const baselineIdSet = new Set(baselineIds);
  const storedIdSet = new Set(storedIds);
  const placedIds = new Set(
    localIds.filter((id) => !storedIdSet.has(id) || (baselineIdSet.has(id) && !unmovedIds.has(id))),
  );
  if (placedIds.size === 0) return [...storedIds];

  const ordered = storedIds.filter((id) => !placedIds.has(id));
  const orderedIds = new Set(ordered);
  const knownIds = new Set(localIds.filter((id) => !placedIds.has(id)));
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

const orderLists = ({ baseline, local, stored }: OrderLists) => orderStack(baseline, local, stored);

const filterLists = (lists: OrderLists, keep: (id: string) => boolean): OrderLists => ({
  baseline: lists.baseline.filter(keep),
  local: lists.local.filter(keep),
  stored: lists.stored.filter(keep),
});

/**
 * Orders a pane with drawings that show on every symbol. Each symbol is ordered with those, and
 * not against the other symbols, which are never seen together with it. The shared drawings have
 * one order on all of them; between two of them it does not matter which symbol comes first.
 */
const orderSharedPane = (lists: OrderLists, symbolOf: (id: string) => string | null): string[] => {
  const sharedIds = orderLists(filterLists(lists, (id) => symbolOf(id) === null));
  const symbols = new Set([...lists.stored, ...lists.local].map(symbolOf));
  symbols.delete(null);
  // Behind the first shared drawing, between the first two, and so on.
  const layers: string[][] = [...sharedIds, null].map(() => []);
  for (const symbol of symbols) {
    let layer = 0;
    const isSeen = (id: string) => symbolOf(id) === symbol || symbolOf(id) === null;
    for (const id of orderLists(filterLists(lists, isSeen))) {
      if (symbolOf(id) === null) layer += 1;
      else layers[layer]!.push(id);
    }
  }
  return layers.flatMap((ids, layer) =>
    layer < sharedIds.length ? [...ids, sharedIds[layer]!] : ids,
  );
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
  const orderedStacks = new Map(
    Array.from(stacks, ([stack, stackLists]) => {
      const ids = sharedPanes.has(stack)
        ? orderSharedPane(stackLists, symbolOf)
        : orderLists(stackLists);
      return [stack, ids.values()] as const;
    }),
  );

  // Every stack fills the places it has in the saved list; what it has more goes to the end.
  const ordered = lists.stored.map((id) => orderedStacks.get(stackOf(id))!.next().value as string);
  for (const ids of orderedStacks.values()) ordered.push(...ids);
  return ordered.map((id) => merged.get(id)!);
};
