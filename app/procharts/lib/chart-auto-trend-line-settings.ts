// The Auto Trend Lines geometry the main chart is currently drawing with, read from the layout
// cache the chart writes on every settings change.
//
// `/scanner` uses it to open a new trend-line filter on the settings the trader already chose,
// rather than on the shipped defaults, so the two screens answer the same question. Nothing here
// writes: a miss means "the chart has no such study here", and the caller falls back to
// `AUTOMATIC_TREND_LINE_DEFAULT_OPTIONS`.

import {
  automaticTrendLineOptionsFromSettings,
  getIndicatorDefinition,
  migrateActiveIndicatorSettings,
  type ActiveIndicator,
  type AutomaticTrendLineOptions,
} from '@/lib/indicators';

import { readChartLayoutStorage } from './chart-layout-storage.ts';
import type { ChartLayoutStorageReader } from './chart-layout-storage.ts';
import type { ChartLayoutIdentity } from './chartLayoutSync.ts';

const AUTO_TREND_LINE_DEFINITION_ID = 'auto-trend-lines';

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
 * `auto-trend-lines` is not a singleton, so a layout can hold several with different geometry.
 * The active pane's instance is the one being looked at; any other instance in the layout is
 * still a deliberate choice, so it is preferred over the shipped defaults. Visibility is not a
 * filter -- a hidden study is still configured.
 */
const selectAutomaticTrendLineIndicator = (
  layout: ChartLayoutIndicatorView,
): ActiveIndicator | null => {
  const candidates = (layout.indicators ?? []).filter(
    (indicator) => indicator.definitionId === AUTO_TREND_LINE_DEFINITION_ID,
  );
  if (candidates.length === 0) return null;

  const activePaneIndex = layout.activePaneIndex ?? 0;
  return (
    candidates.find((indicator) => isAssignedToPane(indicator, activePaneIndex)) ?? candidates[0]
  );
};

/**
 * Reads the cache for one identity and resolves the study's settings into scan options.
 *
 * Stored settings are sparse -- resetting a study writes `{}` -- so every field falls back to the
 * definition's own defaults, and the snapshot is migrated first because its
 * `automaticTrendLineVersion` can lag the current one.
 *
 * Same-device only: the cache is this browser's. A trader who configured the study on another
 * machine and has not opened the chart here gets `null`, which reads as "use the defaults".
 */
export const readChartAutomaticTrendLineOptions = (
  userId: string | null,
  storage?: ChartLayoutStorageReader,
): AutomaticTrendLineOptions | null => {
  const snapshot = readChartLayoutStorage<ChartLayoutIndicatorView>(userId, storage);
  if (!snapshot) return null;

  const layout = snapshot.layouts.find((entry) => entry.id === snapshot.activeId);
  if (!layout) return null;

  const indicator = selectAutomaticTrendLineIndicator(layout);
  if (!indicator) return null;

  const migrated = migrateActiveIndicatorSettings(indicator);
  return automaticTrendLineOptionsFromSettings(
    migrated.settings,
    getIndicatorDefinition(AUTO_TREND_LINE_DEFINITION_ID).defaults,
  );
};
