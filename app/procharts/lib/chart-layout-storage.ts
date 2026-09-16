// The browser-side chart layout cache: its key, its shape, and the only reader and writer.
//
// Shared rather than feature-local because the cache is the chart's state as other routes see
// it -- `/scanner` seeds a new Auto Trend Lines filter from the study the chart is drawing, and
// re-deriving the key template there would be a second copy of the one thing that must match.
// `features/chart/lib/chart-layout-storage.ts` re-exports this unchanged.

import { isChartLayoutSnapshot } from './chartLayoutSync.ts';
import type { ChartLayoutIdentity } from './chartLayoutSync.ts';

export interface ChartLayoutStorageSnapshot<Layout extends ChartLayoutIdentity> {
  layouts: Layout[];
  activeId: string | null;
}

export type ChartLayoutStorageReader = Pick<Storage, 'getItem'>;

export type ChartLayoutStorageWriter = Pick<Storage, 'setItem'>;

const LEGACY_LAYOUTS_KEY = 'procharting.chartLayouts';
const LEGACY_ACTIVE_LAYOUT_KEY = 'procharting.activeChartLayoutId';

export const getChartLayoutStorageKey = (userId: string | null): string =>
  userId === null
    ? 'procharting.chartLayouts:guest'
    : `procharting.chartLayouts:user:${encodeURIComponent(userId)}`;

const parseLayouts = <Layout extends ChartLayoutIdentity>(value: unknown): Layout[] | null => {
  if (!Array.isArray(value)) return null;
  // Snapshot-specific migrations remain with the caller, as they do for server rows.
  return value.filter(isChartLayoutSnapshot) as Layout[];
};

const buildSnapshot = <Layout extends ChartLayoutIdentity>(
  layouts: Layout[],
  activeId: unknown,
): ChartLayoutStorageSnapshot<Layout> => ({
  layouts,
  activeId:
    typeof activeId === 'string' && layouts.some((layout) => layout.id === activeId)
      ? activeId
      : null,
});

/** Read only the current identity's cache; account changes never inherit another cache. */
export const readChartLayoutStorage = <Layout extends ChartLayoutIdentity>(
  userId: string | null,
  storage?: ChartLayoutStorageReader,
): ChartLayoutStorageSnapshot<Layout> | null => {
  try {
    const target = storage ?? (typeof window === 'undefined' ? null : window.localStorage);
    const stored = target?.getItem(getChartLayoutStorageKey(userId));
    if (!stored) return null;

    const parsed: unknown = JSON.parse(stored);
    if (typeof parsed !== 'object' || parsed === null || !('layouts' in parsed)) return null;
    const layouts = parseLayouts<Layout>(parsed.layouts);
    return layouts ? buildSnapshot(layouts, 'activeId' in parsed ? parsed.activeId : null) : null;
  } catch {
    return null;
  }
};

/** Persist layouts and selection atomically; denied storage leaves the existing cache intact. */
export const writeChartLayoutStorage = <Layout extends ChartLayoutIdentity>(
  userId: string | null,
  value: ChartLayoutStorageSnapshot<Layout>,
  storage?: ChartLayoutStorageWriter,
): boolean => {
  try {
    const target = storage ?? (typeof window === 'undefined' ? null : window.localStorage);
    if (!target) return false;
    target.setItem(getChartLayoutStorageKey(userId), JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
};

/** Expose the old unscoped cache for explicit guest migration without writing or deleting it. */
export const readLegacyChartLayouts = <Layout extends ChartLayoutIdentity>(
  storage?: ChartLayoutStorageReader,
): ChartLayoutStorageSnapshot<Layout> | null => {
  try {
    const target = storage ?? (typeof window === 'undefined' ? null : window.localStorage);
    const stored = target?.getItem(LEGACY_LAYOUTS_KEY);
    if (!stored) return null;

    const parsed: unknown = JSON.parse(stored);
    const layouts = parseLayouts<Layout>(parsed);
    return layouts ? buildSnapshot(layouts, target?.getItem(LEGACY_ACTIVE_LAYOUT_KEY)) : null;
  } catch {
    return null;
  }
};
