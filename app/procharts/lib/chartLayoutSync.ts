// Pure mapping and merge logic for syncing saved chart layouts to `public.chart_layouts`.
//
// Kept out of `app/page.tsx` (already ~28k lines) so the conflict rules are unit-testable
// without a browser or a Supabase client. Nothing here touches the network; the page owns
// the effects that call these helpers.

/**
 * The only layout fields this module reasons about. Everything else in a saved layout is
 * carried through opaquely, so the sync layer does not have to track the layout schema.
 *
 * Expressed as a generic constraint rather than an index signature because an interface
 * without an index signature is not assignable to one that has it.
 */
export interface ChartLayoutIdentity {
  id: string;
  name: string;
  createdAt: number;
  updatedAt: number;
}

/** A `chart_layouts` row as read back by the sync select. */
export interface ChartLayoutSyncRow {
  client_id: string | null;
  name: string | null;
  snapshot: unknown;
  schema_version: number | null;
  is_autosave: boolean | null;
  deleted_at: string | null;
}

/** An upsert payload for `chart_layouts`. */
export interface ChartLayoutUpsertRow {
  user_id: string;
  client_id: string;
  name: string;
  snapshot: unknown;
  schema_version: number;
  is_autosave: boolean;
  deleted_at: null;
}

export interface ChartLayoutTombstone {
  clientId: string;
  deletedAt: number;
}

// Bumped when `paneStackPercents` joined the pane snapshot. Readers tolerate any version —
// every snapshot field is optional-tolerant — so this is a diagnostic marker, not a gate.
export const CHART_LAYOUT_SCHEMA_VERSION = 2;

const MAX_LAYOUT_NAME_LENGTH = 120;

/**
 * `chart_layouts` rejects blank names and names over 120 chars. A layout that violated
 * either would fail the whole upsert batch, so names are clamped on the way out.
 */
export const clampChartLayoutName = (name: unknown, fallback = 'Untitled'): string => {
  const trimmed = typeof name === 'string' ? name.trim() : '';
  const usable = trimmed.length > 0 ? trimmed : fallback;

  return usable.slice(0, MAX_LAYOUT_NAME_LENGTH);
};

/**
 * Structural validation of a snapshot read back from the server, matching the contract the
 * localStorage hydrator enforces: a layout needs an id, a name, a grid id, and both
 * collections. Anything else is treated as corrupt and skipped rather than rendered.
 */
export const isChartLayoutSnapshot = (value: unknown): value is ChartLayoutIdentity => {
  if (typeof value !== 'object' || value === null) return false;

  const layout = value as Record<string, unknown>;

  return (
    typeof layout.id === 'string' &&
    typeof layout.name === 'string' &&
    typeof layout.selectedLayoutId === 'string' &&
    Array.isArray(layout.panes) &&
    Array.isArray(layout.indicators)
  );
};

/** Client edit time, which is what the merge orders on. See `mergeChartLayouts`. */
const layoutUpdatedAt = (layout: ChartLayoutIdentity): number =>
  Number.isFinite(layout.updatedAt) ? layout.updatedAt : layout.createdAt;

export const toChartLayoutRow = <T extends ChartLayoutIdentity>(
  layout: T,
  userId: string,
  isActive: boolean
): ChartLayoutUpsertRow => ({
  user_id: userId,
  client_id: layout.id,
  name: clampChartLayoutName(layout.name),
  snapshot: layout,
  schema_version: CHART_LAYOUT_SCHEMA_VERSION,
  is_autosave: isActive,
  deleted_at: null,
});

/**
 * A live row becomes a layout; tombstoned and malformed rows return `null` so the caller
 * can drop them without a throw.
 */
export const fromChartLayoutRow = <T extends ChartLayoutIdentity>(
  row: ChartLayoutSyncRow
): T | null => {
  if (row.deleted_at !== null) return null;
  if (!isChartLayoutSnapshot(row.snapshot)) return null;

  const snapshot = row.snapshot as T;
  // `client_id` is authoritative: it is what the upsert conflicts on, so a snapshot whose
  // embedded id drifted from it would resurrect itself under a second key forever.
  const clientId = typeof row.client_id === 'string' && row.client_id.length > 0 ? row.client_id : snapshot.id;

  return { ...snapshot, id: clientId };
};

export const readChartLayoutTombstones = (rows: ChartLayoutSyncRow[]): ChartLayoutTombstone[] =>
  rows.flatMap((row) => {
    if (row.deleted_at === null || typeof row.client_id !== 'string') return [];

    const deletedAt = Date.parse(row.deleted_at);
    if (!Number.isFinite(deletedAt)) return [];

    return [{ clientId: row.client_id, deletedAt }];
  });

/**
 * Last-write-wins per layout.
 *
 * Ordering uses the layout's own `updatedAt` — the client edit clock — and NOT the row's
 * `updated_at` column. The table's `set_chart_layouts_updated_at` trigger rewrites that
 * column to `now()` on every UPDATE, so it records server write time and would rank a
 * mechanical re-push above a genuinely newer edit made elsewhere.
 *
 * A tombstone removes the layout unless the local copy was edited after the delete landed,
 * which is what lets a machine that re-seeded the default layout keep it. That single
 * comparison crosses clocks (client `updatedAt` vs server `deleted_at`); the margin is a
 * whole editing session, so ordinary skew cannot flip it.
 */
export const mergeChartLayouts = <T extends ChartLayoutIdentity>({
  local,
  remote,
  tombstones = [],
  limit,
}: {
  local: T[];
  remote: T[];
  tombstones?: ChartLayoutTombstone[];
  limit: number;
}): T[] => {
  const merged = new Map<string, T>();

  for (const layout of local) {
    merged.set(layout.id, layout);
  }

  for (const layout of remote) {
    const existing = merged.get(layout.id);
    if (!existing || layoutUpdatedAt(layout) > layoutUpdatedAt(existing)) {
      merged.set(layout.id, layout);
    }
  }

  for (const tombstone of tombstones) {
    const layout = merged.get(tombstone.clientId);
    if (layout && layoutUpdatedAt(layout) <= tombstone.deletedAt) {
      merged.delete(tombstone.clientId);
    }
  }

  return [...merged.values()]
    .sort((first, second) => layoutUpdatedAt(second) - layoutUpdatedAt(first))
    .slice(0, limit);
};

/**
 * Layouts whose client edit time moved since the last successful push. Keeps a steady-state
 * session from re-uploading twelve unchanged snapshots on every keystroke-adjacent render.
 */
export const selectChartLayoutsToPush = <T extends ChartLayoutIdentity>(
  layouts: T[],
  pushedUpdatedAt: Map<string, number>
): T[] =>
  layouts.filter((layout) => pushedUpdatedAt.get(layout.id) !== layoutUpdatedAt(layout));
