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

/**
 * An id for a drawing stored without one. It comes from the stored content, so every load and
 * every tab gets the same id until an edit saves it.
 */
export const createStoredDrawingId = (drawing: { kind?: unknown; createdAt?: unknown }): string => {
  // FNV-1a, 32 bits.
  let hash = 0x811c9dc5;
  for (const character of JSON.stringify(drawing)) {
    hash = Math.imul(hash ^ character.codePointAt(0)!, 0x01000193) >>> 0;
  }
  const createdAt = Number.isFinite(drawing.createdAt) ? String(drawing.createdAt) : 'undated';
  return `${String(drawing.kind)}-${createdAt}-${hash.toString(36)}`;
};

/**
 * The id that versions before `createStoredDrawingId` gave such a drawing, from its position in
 * the list. Only for reading their deletion markers. They dated a drawing without `createdAt` by
 * the clock, so that id cannot be known again.
 */
export const getPreviousStoredDrawingId = (
  drawing: { kind?: unknown; createdAt?: unknown },
  index: number,
): string | null =>
  Number.isFinite(drawing.createdAt)
    ? `${String(drawing.kind)}-${String(drawing.createdAt)}-${index}`
    : null;

/** The time worked out for an anchor at this place on the chart, and for no other. */
interface AnchorTime {
  logicalIndex: number;
  time: number;
}

export interface DrawingMetadata {
  symbol?: string;
  /** In the order of the anchors; null where the stored anchor has a time. */
  anchorTimes?: Array<AnchorTime | null>;
}

/**
 * Adds what was just worked out to what is saved. The saved values stay, except for an anchor that
 * another version has moved since: its saved time belongs to the old place.
 */
export const mergeDrawingMetadata = (
  saved: DrawingMetadata | undefined,
  found: DrawingMetadata,
): DrawingMetadata => ({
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
});

/** Reads `DRAWING_METADATA_STORAGE_KEY`. Unreadable text counts as none: it can be worked out again. */
export const parseDrawingMetadata = (raw: string | null): Map<string, DrawingMetadata> => {
  try {
    const parsed: unknown = raw === null ? null : JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return new Map();
    return new Map(
      Object.entries(parsed as Record<string, DrawingMetadata | null>).flatMap(([id, metadata]) =>
        metadata && typeof metadata === 'object' ? [[id, metadata] as const] : [],
      ),
    );
  } catch {
    return new Map();
  }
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
    const fillsSymbol = drawing.symbol === '' && typeof symbol === 'string' && symbol !== '';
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
