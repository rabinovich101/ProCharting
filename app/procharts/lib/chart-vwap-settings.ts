// The VWAP settings the main chart is currently drawing with, read from the layout cache the chart
// writes on every settings change.
//
// `/scanner` uses them to open a new VWAP filter on the anchor and bands the trader already chose,
// so the two screens answer the same question. Nothing here writes: a miss means "the chart has no
// VWAP here", and the caller falls back to `SCANNER_VWAP_DEFAULT_OPTIONS`.
//
// The sibling of `chart-sr-volume-settings.ts`, kept as its own file for the reason that one gives:
// each study maps its settings differently. Only three of the chart's inputs reach the scanner:
// the Anchor Period, the Bands Calculation Mode and Band #1's multiplier. The snapshot stores
// (H + L + C)/3 only, so the chart's Source is not carried; the editor states it instead.

import {
  getIndicatorDefinition,
  hasIndicatorDefinition,
  migrateActiveIndicatorSettings,
  type ActiveIndicator,
} from '@/lib/indicators';
import {
  SCANNER_VWAP_DEFAULT_OPTIONS,
  isScannerVwapAnchor,
  type ScannerVwapOptions,
} from '@/lib/scanner';

import { resolveVwapSettings } from '../../../packages/scanner-core/src/vwap.ts';

import { readChartLayoutStorage } from './chart-layout-storage.ts';
import type { ChartLayoutStorageReader } from './chart-layout-storage.ts';
import type { ChartLayoutIdentity } from './chartLayoutSync.ts';

const VWAP_DEFINITION_ID = 'vwap';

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

/** Saved layouts may still name the study by its legacy `vwap-session` id. */
const isVwapIndicator = (indicator: ActiveIndicator): boolean =>
  hasIndicatorDefinition(indicator.definitionId) &&
  getIndicatorDefinition(indicator.definitionId).id === VWAP_DEFINITION_ID;

/**
 * The instance a trader would call "the one on my chart": the active pane's first, otherwise any
 * other in the layout. Visibility is not a filter -- a hidden study is still configured.
 */
const selectVwapIndicator = (layout: ChartLayoutIndicatorView): ActiveIndicator | null => {
  const candidates = (layout.indicators ?? []).filter(isVwapIndicator);
  if (candidates.length === 0) return null;
  const activePaneIndex = layout.activePaneIndex ?? 0;
  return (
    candidates.find((indicator) => isAssignedToPane(indicator, activePaneIndex)) ?? candidates[0]
  );
};

/**
 * Reads the cache for one identity and resolves the study's settings into scanner VWAP options.
 *
 * Stored settings are sparse -- resetting a study writes `{}` -- so every field falls back to the
 * definition's own defaults. An anchor the scanner cannot screen (Dividends, Splits: no history in
 * the lake) falls back to Session, which is what the editor's disabled options then explain.
 *
 * Same-device only: the cache is this browser's. A trader who configured the study on another
 * machine and has not opened the chart here gets `null`, which reads as "use the defaults".
 */
export const readChartVwapOptions = (
  userId: string | null,
  storage?: ChartLayoutStorageReader,
): ScannerVwapOptions | null => {
  const snapshot = readChartLayoutStorage<ChartLayoutIndicatorView>(userId, storage);
  if (!snapshot) return null;

  const layout = snapshot.layouts.find((entry) => entry.id === snapshot.activeId);
  if (!layout) return null;

  const indicator = selectVwapIndicator(layout);
  if (!indicator) return null;

  const migrated = migrateActiveIndicatorSettings(indicator);
  const resolved = resolveVwapSettings(
    migrated.settings,
    getIndicatorDefinition(VWAP_DEFINITION_ID).defaults,
  );
  return {
    anchor: isScannerVwapAnchor(resolved.anchor)
      ? resolved.anchor
      : SCANNER_VWAP_DEFAULT_OPTIONS.anchor,
    bandsMode: resolved.bandsMode,
    bandMultiplier: resolved.bands[0].multiplier,
  };
};
