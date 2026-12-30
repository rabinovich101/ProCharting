/** Reconcile browser-local edits without reviving drawings removed by another chart tab. */

/** Deleted IDs survive legacy clients overwriting the drawing array across releases. */
export const DRAWING_DELETIONS_STORAGE_KEY = 'procharting.drawings.deletedIds.v1';

/**
 * The symbol and anchor times a chart has worked out for drawings stored without them. They have
 * a key of their own because the drawing list may only be written for an edit.
 */
export const DRAWING_METADATA_STORAGE_KEY = 'procharting.drawings.metadata.v1';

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
 * What is left of an import from old layouts once another tab has made a list: that list counts,
 * and an imported drawing it does not have is gone. The user's own changes since stay changes.
 */
export const dropMissingImports = <Drawing extends { id: string }>(
  imported: Drawing[],
  local: Drawing[],
  stored: Drawing[],
): { baseline: Drawing[]; local: Drawing[] } => {
  const importedIds = new Set(imported.map((drawing) => drawing.id));
  const localIds = new Set(local.map((drawing) => drawing.id));
  const storedIds = new Set(stored.map((drawing) => drawing.id));
  return {
    // One the user has deleted stays in, so that the deletion is seen.
    baseline: imported.filter((drawing) => storedIds.has(drawing.id) || !localIds.has(drawing.id)),
    local: local.filter((drawing) => storedIds.has(drawing.id) || !importedIds.has(drawing.id)),
  };
};

/**
 * Whether this tab has something of its own to save. A write replaces whatever another tab has
 * stored since the last read, so the stored text is left alone until then, also when it needs
 * cleaning up: an older format, a deleted drawing that an older version wrote back (the journal
 * hides it), a drawing without an id or one stored twice. The next edit writes the clean list.
 * @param baseline The drawings as this tab last read or saved them. A failed write leaves it as it
 * was, so the edit still counts and is written the next time.
 */
export const hasLocalDrawingEdits = <Drawing extends { id: string }>(
  baseline: Drawing[],
  local: Drawing[],
  restoredIds: ReadonlySet<string>,
): boolean =>
  restoredIds.size > 0 ||
  baseline.length !== local.length ||
  local.some((drawing, index) => {
    const before = baseline[index]!;
    return drawing !== before && JSON.stringify(drawing) !== JSON.stringify(before);
  });

/** Names a drawing stored without an id by what is stored, wherever in the list it is. */
export const createDrawingContentId = (drawing: {
  kind?: unknown;
  createdAt?: unknown;
}): string => {
  // FNV-1a, 32 bits.
  let hash = 0x811c9dc5;
  for (const character of JSON.stringify(drawing)) {
    hash = Math.imul(hash ^ character.codePointAt(0)!, 0x01000193) >>> 0;
  }
  const createdAt = Number.isFinite(drawing.createdAt) ? String(drawing.createdAt) : 'undated';
  return `${String(drawing.kind)}-${createdAt}-${hash.toString(36)}`;
};

const sortKeys = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(
    Object.entries(value)
      .sort(([one], [other]) => (one < other ? -1 : 1))
      .map(([key, entry]) => [key, sortKeys(entry)]),
  );
};

/** What a tab knows about drawings stored without an id. `identifyStoredDrawings` adds to both. */
export interface StoredDrawingIdentity {
  deletedIds: Set<string>;
  /** The id of a drawing by its content id. */
  contentIds: Map<string, string>;
}

/**
 * The ids of stored drawings. One without an id gets the id every version has given it, from its
 * kind, date and position, so tabs of different versions agree on it. The position changes when
 * the list does, so the content id says which drawing it is: a known one keeps its id, also when a
 * new one is in its old position, and a deleted one is found again and stays deleted. Versions
 * before this dated a drawing without `createdAt` by the clock; it gets its content id.
 */
export const identifyStoredDrawings = (
  drawings: ReadonlyArray<{ id?: unknown; kind?: unknown; createdAt?: unknown }>,
  { deletedIds, contentIds }: StoredDrawingIdentity,
): string[] => {
  const takenIds = new Set<string>();
  // Copies of one drawing, by a content id that is the same whichever app has written the fields
  // in which order. Earlier versions have saved the content id as stored, so each copy's counts.
  const groups = new Map<string, { contentIds: Set<string>; positionIds: string[] }>();
  const keys = drawings.map((drawing, index) => {
    const { id, kind, createdAt } = drawing;
    if (typeof id === 'string' && id !== '') {
      takenIds.add(id);
      return { id };
    }
    const sortedId = createDrawingContentId(sortKeys(drawing) as typeof drawing);
    const group = groups.get(sortedId) ?? { contentIds: new Set(), positionIds: [] };
    groups.set(sortedId, group);
    const contentId = createDrawingContentId(drawing);
    group.contentIds.add(contentId);
    if (Number.isFinite(createdAt)) {
      group.positionIds.push(`${String(kind)}-${String(createdAt)}-${index}`);
    }
    return { contentId };
  });

  const isDeleted = (contentId: string) =>
    deletedIds.has(contentId) || deletedIds.has(contentIds.get(contentId) ?? contentId);
  const explicitIds = new Set(takenIds);
  // Known for another drawing: a marker for such an id is not about a new one in that position.
  const ownedIds = new Set([...takenIds, ...contentIds.values()]);
  const knownIds = new Set(
    [...groups].flatMap(([sortedId, group]) =>
      [sortedId, ...group.contentIds].map((contentId) => contentIds.get(contentId)),
    ),
  );

  const resolvedIds = new Map<string, string>();
  for (const [sortedId, group] of groups) {
    const aliases = [sortedId, ...group.contentIds];
    const [firstContentId] = group.contentIds;
    // An earlier version showed copies as drawings of their own. One that is not deleted keeps its
    // id, whatever happened to the others.
    const liveContentIds = [...group.contentIds].filter(
      (contentId) => contentIds.has(contentId) && !isDeleted(contentId),
    );
    const deletedPositionId = aliases.some((alias) => contentIds.has(alias))
      ? undefined
      : group.positionIds.find(
          (positionId) => deletedIds.has(positionId) && !ownedIds.has(positionId),
        );
    if (
      liveContentIds.length === 0 &&
      (aliases.some(isDeleted) || deletedPositionId !== undefined)
    ) {
      const knownAlias = aliases.find((alias) => contentIds.has(alias) && isDeleted(alias));
      const id = knownAlias === undefined ? deletedPositionId : contentIds.get(knownAlias);
      for (const alias of aliases) {
        const ownId = contentIds.get(alias);
        // The sorted content id can be the stored one of a copy that is not in this list.
        if (ownId !== undefined && ownId !== id && !isDeleted(alias)) continue;
        deletedIds.add(alias);
        if (id !== undefined && ownId === undefined) contentIds.set(alias, id);
      }
      group.contentIds.forEach((contentId) => resolvedIds.set(contentId, contentId));
      continue;
    }

    // Another drawing has the id of a copy now. The copy gets its content id, and every content id
    // it is known by goes along, so that it stays one drawing. An id that is the content id of a
    // copy here is nobody else's.
    for (const contentId of liveContentIds) {
      const id = contentIds.get(contentId)!;
      if (!takenIds.has(id) || aliases.includes(id)) continue;
      for (const alias of explicitIds.has(id) ? [...contentIds.keys()] : aliases) {
        if (contentIds.get(alias) === id && !deletedIds.has(alias))
          contentIds.set(alias, contentId);
      }
    }
    const [positionId] = group.positionIds;
    const isPositionFree =
      positionId !== undefined && !knownIds.has(positionId) && !deletedIds.has(positionId);
    const groupId =
      liveContentIds[0] !== undefined
        ? contentIds.get(liveContentIds[0])!
        : ([contentIds.get(sortedId), isPositionFree ? positionId : undefined].find(
            (candidate) => candidate !== undefined && !takenIds.has(candidate),
          ) ?? firstContentId!);
    const ids = [...group.contentIds].map((contentId) => {
      if (isDeleted(contentId)) {
        deletedIds.add(contentId);
        return contentId;
      }
      if (!liveContentIds.includes(contentId)) contentIds.set(contentId, groupId);
      return contentIds.get(contentId)!;
    });
    if (!contentIds.has(sortedId) && !isDeleted(sortedId)) contentIds.set(sortedId, groupId);
    [...group.contentIds].forEach((contentId, index) => resolvedIds.set(contentId, ids[index]!));
    ids.forEach((id) => takenIds.add(id));
  }
  return keys.map(({ id, contentId }) => id ?? resolvedIds.get(contentId!)!);
};

/**
 * Marks a deleted drawing under its content ids too, so that an older list that still has it
 * without an id cannot bring it back from another position. An undo takes those marks away.
 */
export const markDeletedContent = (
  deletedIds: ReadonlySet<string>,
  restoredIds: ReadonlySet<string>,
  contentIds: ReadonlyMap<string, string>,
): Set<string> => {
  const marked = new Set(deletedIds);
  for (const [contentId, id] of contentIds) {
    if (deletedIds.has(id)) marked.add(contentId);
    else if (restoredIds.has(id)) marked.delete(contentId);
  }
  return marked;
};

/** The time worked out for an anchor at this place on the chart, and for no other. */
interface AnchorTime {
  logicalIndex: number;
  time: number;
}

export interface DrawingMetadata {
  /** The symbol on whose bars the rest was worked out, and the drawing's own if it has none. */
  symbol?: string;
  /** In the order of the anchors; null where the stored anchor has a time. */
  anchorTimes?: Array<AnchorTime | null>;
  /** The content ids it was stored under before it had an id. */
  contentIds?: string[];
}

/** What this tab has worked out for a drawing. `hadSymbol`: the drawing names its symbol itself. */
export interface FoundDrawingMetadata extends DrawingMetadata {
  hadSymbol?: boolean;
}

/**
 * Adds what was just worked out to what is saved. The saved values stay, so that every tab gives
 * the same answer, except for a drawing that another version has given a symbol of its own since,
 * and an anchor it has moved.
 */
export const mergeDrawingMetadata = (
  saved: DrawingMetadata | undefined,
  { hadSymbol = false, contentIds: foundIds = [], ...found }: FoundDrawingMetadata,
): DrawingMetadata => {
  const ids = Array.from(new Set([...(saved?.contentIds ?? []), ...foundIds]));
  const contentIds = ids.length > 0 ? { contentIds: ids } : {};
  if (saved?.symbol !== undefined && found.symbol !== undefined && saved.symbol !== found.symbol) {
    return { ...(hadSymbol ? found : saved), ...contentIds };
  }
  return {
    ...found,
    ...saved,
    ...(found.anchorTimes
      ? {
          anchorTimes: found.anchorTimes.map((anchorTime, index) => {
            const savedTime = saved?.anchorTimes?.[index] ?? null;
            return anchorTime === null || savedTime?.logicalIndex === anchorTime.logicalIndex
              ? savedTime
              : anchorTime;
          }),
        }
      : {}),
    ...contentIds,
  };
};

const readMetadataEntry = (value: unknown): DrawingMetadata | null => {
  if (!value || typeof value !== 'object') return null;
  const { symbol, anchorTimes, contentIds } = value as Record<keyof DrawingMetadata, unknown>;
  const times = Array.isArray(anchorTimes)
    ? anchorTimes.map((anchorTime: Partial<AnchorTime> | null) =>
        Number.isFinite(anchorTime?.logicalIndex) && Number.isFinite(anchorTime?.time)
          ? { logicalIndex: anchorTime!.logicalIndex!, time: anchorTime!.time! }
          : null,
      )
    : [];
  const ids = Array.isArray(contentIds)
    ? contentIds.filter((id): id is string => typeof id === 'string' && id !== '')
    : [];
  const entry: DrawingMetadata = {
    ...(typeof symbol === 'string' && symbol !== '' ? { symbol } : {}),
    ...(times.some((time) => time !== null) ? { anchorTimes: times } : {}),
    ...(ids.length > 0 ? { contentIds: ids } : {}),
  };
  return Object.keys(entry).length > 0 ? entry : null;
};

/**
 * Reads `DRAWING_METADATA_STORAGE_KEY`. Whatever cannot be read counts as missing, field by field:
 * it can be worked out again, and it must not keep the drawings from being read or saved.
 */
export const parseDrawingMetadata = (raw: string | null): Map<string, DrawingMetadata> => {
  const metadata = new Map<string, DrawingMetadata>();
  try {
    const parsed: unknown = raw === null ? null : JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return metadata;
    for (const [id, value] of Object.entries(parsed)) {
      const entry = readMetadataEntry(value);
      if (entry) metadata.set(id, entry);
    }
  } catch {
    // Not JSON.
  }
  return metadata;
};

/** Fills in what a drawing lacks and leaves everything it has. Returns the same list if nothing. */
export const fillDrawingMetadata = <
  Drawing extends {
    id: string;
    symbol: string;
    anchors: Array<{ logicalIndex: number; time?: number }>;
  },
>(
  drawings: Drawing[],
  metadata: ReadonlyMap<string, DrawingMetadata>,
): Drawing[] => {
  let changed = false;
  const filled = drawings.map((drawing) => {
    const { symbol, anchorTimes } = metadata.get(drawing.id) ?? {};
    if (typeof symbol !== 'string' || symbol === '') return drawing;
    // Another symbol has other bars, so the same place on its chart is another time.
    if (drawing.symbol !== '' && drawing.symbol !== symbol) return drawing;
    const fillsSymbol = drawing.symbol === '';
    const times = drawing.anchors.map((anchor, index) => {
      const known = anchorTimes?.[index];
      return !Number.isFinite(anchor.time) && known?.logicalIndex === anchor.logicalIndex
        ? known.time
        : undefined;
    });
    const fillsTimes = times.some((time) => Number.isFinite(time));
    if (!fillsSymbol && !fillsTimes) return drawing;
    changed = true;
    return {
      ...drawing,
      ...(fillsSymbol ? { symbol } : {}),
      ...(fillsTimes
        ? {
            anchors: drawing.anchors.map((anchor, index) =>
              Number.isFinite(times[index]) ? { ...anchor, time: times[index] } : anchor,
            ),
          }
        : {}),
    };
  });
  return changed ? filled : drawings;
};

/** Takes back what `fillDrawingMetadata` filled in, and nothing that has changed since. */
export const clearDrawingMetadata = <
  Drawing extends {
    id: string;
    symbol: string;
    anchors: Array<{ logicalIndex: number; time?: number }>;
  },
>(
  drawings: Drawing[],
  filledIn: ReadonlyMap<string, FoundDrawingMetadata>,
): Drawing[] =>
  drawings.map((drawing) => {
    const { symbol, hadSymbol, anchorTimes } = filledIn.get(drawing.id) ?? {};
    if (symbol === undefined || drawing.symbol !== symbol) return drawing;
    return {
      ...drawing,
      symbol: hadSymbol ? drawing.symbol : '',
      anchors: drawing.anchors.map((anchor, index) => {
        const filled = anchorTimes?.[index];
        if (!filled || filled.time !== anchor.time) return anchor;
        if (filled.logicalIndex !== anchor.logicalIndex) return anchor;
        const { time: _time, ...withoutTime } = anchor;
        return withoutTime as typeof anchor;
      }),
    };
  });

/** One drawing per id: the place of the first and the content of the last, as a merge keeps it. */
export const removeDuplicateDrawings = <Drawing extends { id: string }>(
  drawings: Drawing[],
): Drawing[] => Array.from(new Map(drawings.map((drawing) => [drawing.id, drawing])).values());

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
