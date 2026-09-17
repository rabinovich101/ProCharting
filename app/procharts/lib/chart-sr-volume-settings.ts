// The S/R Vol geometry the main chart is currently drawing with, read from the layout cache the
// chart writes on every settings change.
//
// `/scanner` uses it to open a new zone filter on the settings the trader already chose, rather
// than on a constant, so the two screens answer the same question. Nothing here writes: a miss
// means "the chart has no such study here", and the caller falls back to
// `SCANNER_VOLUME_ZONE_DEFAULT_OPTIONS`.
//
// The sibling of `chart-auto-trend-line-settings.ts`, deliberately kept as its own file rather
// than generalized: the two studies differ in the one thing such a generalization would have to
// hide, which is the slot mapping.

import {
  getIndicatorDefinition,
  migrateActiveIndicatorSettings,
  volumeZoneOptionsFromSettings,
  type ActiveIndicator,
  type VolumeZoneOptions,
} from '@/lib/indicators';

import { readChartLayoutStorage } from './chart-layout-storage.ts';
import type { ChartLayoutStorageReader } from './chart-layout-storage.ts';
import type { ChartLayoutIdentity } from './chartLayoutSync.ts';

const SR_VOLUME_DEFINITION_ID = 'sr-volume';

/** Only the layout fields this reader needs; the rest of a saved layout is not its business. */
interface ChartLayoutIndicatorView extends ChartLayoutIdentity {
  activePaneIndex?: number;
  indicators?: ActiveIndicator[];
}

/** The chart's own rule: an explicit pane wins, otherwise the study applies unless excluded. */
const isAssignedToPane = (indicator: ActiveIndicator, paneIndex: number): boolean =>
  typeof indicator.paneIndex === 'number'
    ? indicator.paneIndex === paneIndex
    : !indicator.excludedPaneIndexes?.includes(paneIndex);

/**
 * The instance a trader would call "the one on my chart".
 *
 * `sr-volume` is not a singleton, so a layout can hold several with different geometry. The active
 * pane's instance is the one being looked at; any other instance in the layout is still a
 * deliberate choice, so it is preferred over the shipped defaults. Visibility is not a filter -- a
 * hidden study is still configured.
 */
const selectVolumeZoneIndicator = (layout: ChartLayoutIndicatorView): ActiveIndicator | null => {
  const candidates = (layout.indicators ?? []).filter(
    (indicator) => indicator.definitionId === SR_VOLUME_DEFINITION_ID,
  );
  if (candidates.length === 0) return null;

  const activePaneIndex = layout.activePaneIndex ?? 0;
  return (
    candidates.find((indicator) => isAssignedToPane(indicator, activePaneIndex)) ?? candidates[0]
  );
};

/**
 * Reads the cache for one identity and resolves the study's settings into zone options.
 *
 * Stored settings are sparse -- resetting a study writes `{}` -- so every field falls back to the
 * definition's own defaults. The study has no settings version of its own, but the snapshot is
 * migrated anyway, so that adding one later reaches this reader without anybody remembering to.
 *
 * Same-device only: the cache is this browser's. A trader who configured the study on another
 * machine and has not opened the chart here gets `null`, which reads as "use the constant".
 */
export const readChartVolumeZoneOptions = (
  userId: string | null,
  storage?: ChartLayoutStorageReader,
): VolumeZoneOptions | null => {
  const snapshot = readChartLayoutStorage<ChartLayoutIndicatorView>(userId, storage);
  if (!snapshot) return null;

  const layout = snapshot.layouts.find((entry) => entry.id === snapshot.activeId);
  if (!layout) return null;

  const indicator = selectVolumeZoneIndicator(layout);
  if (!indicator) return null;

  const migrated = migrateActiveIndicatorSettings(indicator);
  return volumeZoneOptionsFromSettings(
    migrated.settings,
    getIndicatorDefinition(SR_VOLUME_DEFINITION_ID).defaults,
  );
};
