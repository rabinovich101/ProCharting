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
  const drawings = mergeDrawingSnapshots(mergeBaseline, local, stored).filter(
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

/** What a tab knows about drawings stored without an id. `identifyStoredDrawings` adds to both. */
export interface StoredDrawingIdentity {
  deletedIds: Set<string>;
  /** The id of a drawing by its content id. */
  contentIds: Map<string, string>;
}

/**
 * The ids of stored drawings. One without an id gets the id every version has given it, from its
 * kind, date and position, so tabs of different versions agree on it. The position changes when
 * the list does, so the content id says which drawing it is: a known one keeps its id, and a
 * deleted one is found again and stays deleted. Versions before this dated a drawing without
 * `createdAt` by the clock; it gets its content id.
 */
export const identifyStoredDrawings = (
  drawings: ReadonlyArray<{ id?: unknown; kind?: unknown; createdAt?: unknown }>,
  { deletedIds, contentIds }: StoredDrawingIdentity,
): string[] => {
  const ownId = (drawing: { id?: unknown }) =>
    typeof drawing.id === 'string' && drawing.id !== '' ? drawing.id : null;
  const takenIds = new Set(drawings.map(ownId));
  const seen = new Map<string, string>();

  return drawings.map((drawing, index) => {
    const id = ownId(drawing);
    if (id !== null) return id;

    const contentId = createDrawingContentId(drawing);
    const seenId = seen.get(contentId);
    if (seenId !== undefined) return seenId;
    const positionId = Number.isFinite(drawing.createdAt)
      ? `${String(drawing.kind)}-${String(drawing.createdAt)}-${index}`
      : null;
    const knownId = contentIds.get(contentId) ?? null;
    const markedId = knownId ?? positionId;
    let resolvedId = contentId;
    if (deletedIds.has(contentId) || (markedId !== null && deletedIds.has(markedId))) {
      deletedIds.add(contentId);
    } else {
      resolvedId =
        [knownId, positionId].find((candidate) => candidate !== null && !takenIds.has(candidate)) ??
        contentId;
      contentIds.set(contentId, resolvedId);
    }
    takenIds.add(resolvedId);
    seen.set(contentId, resolvedId);
    return resolvedId;
  });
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
