import {
  VOLUME_SUPPORT_RESISTANCE_DEFAULTS,
  VOLUME_ZONE_INPUT_LIMITS,
  isVolumeZoneIntegerOption,
  type VolumeZoneOptionKey,
  type VolumeZoneOptions,
} from '../../../../../packages/scanner-core/src/indicators.ts';

import type { ScannerFieldFilter } from '../../../lib/scanner.ts';

/**
 * Named as the chart's S/R Vol settings name them (`SETTING_LABEL_OVERRIDES` `vwsr` in
 * `lib/indicators.ts`), because they are the same six settings on the same study; two
 * vocabularies for one geometry only read as two geometries. The order is the dialog's, so the
 * same six settings are read in the same sequence on both screens.
 *
 * `Min strength` is the study's own pruning threshold and is deliberately not renamed to avoid
 * colliding with the chip's strength floor. They are two different questions asked with one word,
 * which the panel's hint says out loud rather than papering over with a second vocabulary.
 */
export const VOLUME_ZONE_SETTING_FIELDS = [
  { key: 'pivotBars', label: 'Pivot lookback bars' },
  { key: 'maxLevels', label: 'Max zones' },
  { key: 'minScore', label: 'Min strength' },
  { key: 'lookbackBars', label: 'History bars per timeframe' },
  { key: 'fibWeightPercent', label: 'Fib confirmation %' },
  { key: 'mergePercent', label: 'Merge distance %' },
] as const satisfies ReadonlyArray<{ key: VolumeZoneOptionKey; label: string }>;

/**
 * The geometry a NEW /scanner zone filter opens on when the chart has no S/R Vol study to read
 * (`readChartVolumeZoneOptions` returns null: a guest, or a browser that has not opened the chart).
 *
 * Deliberately not `VOLUME_SUPPORT_RESISTANCE_DEFAULTS`. That constant is the server's baseline for
 * an absent `volumeZoneOptions`, the empty snapshot signature behind the bare `SRVZS`/`SRVZR`
 * columns, and the chart study's own defaults -- moving it would re-point every saved scan that
 * stored no geometry and change what the chart draws. This one only decides what an editor is
 * pre-filled with, so a filter saved from it carries its geometry explicitly like any other
 * custom set, and registers a settings set the snapshot then precomputes.
 */
export const SCANNER_VOLUME_ZONE_DEFAULT_OPTIONS: VolumeZoneOptions = {
  pivotBars: 20,
  maxLevels: 8,
  minScore: 2,
  lookbackBars: 300,
  fibWeightPercent: 30,
  mergePercent: 3.31,
};

export type VolumeZoneOptionDraft = Record<VolumeZoneOptionKey, string>;
export type VolumeZoneDraftErrors = Partial<Record<VolumeZoneOptionKey, string>>;

/** Keep incomplete numeric text local until every setting is valid. */
export const volumeZoneOptionDraft = (
  options: Partial<VolumeZoneOptions> = {},
): VolumeZoneOptionDraft =>
  Object.fromEntries(
    VOLUME_ZONE_SETTING_FIELDS.map(({ key }) => [
      key,
      String(options[key] ?? VOLUME_SUPPORT_RESISTANCE_DEFAULTS[key]),
    ]),
  ) as VolumeZoneOptionDraft;

const parseSettingNumber = (value: string): number | null => {
  const trimmed = value.trim();
  if (!/^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(trimmed)) return null;
  const parsed = Number(trimmed);
  return Number.isFinite(parsed) ? parsed : null;
};

export const volumeZoneOptionsFromDraft = (draft: VolumeZoneOptionDraft): VolumeZoneOptions =>
  Object.fromEntries(
    VOLUME_ZONE_SETTING_FIELDS.map(({ key }) => [key, Number(draft[key])]),
  ) as unknown as VolumeZoneOptions;

/** Invalid drafts return field-specific hints instead of silently changing typed values. */
export const volumeZoneDraftErrors = (draft: VolumeZoneOptionDraft): VolumeZoneDraftErrors => {
  const errors: VolumeZoneDraftErrors = {};
  for (const { key, label } of VOLUME_ZONE_SETTING_FIELDS) {
    const value = parseSettingNumber(draft[key]);
    const { min, max } = VOLUME_ZONE_INPUT_LIMITS[key];
    const integer = isVolumeZoneIntegerOption(key);
    if (value === null || (integer && !Number.isInteger(value)) || value < min || value > max) {
      errors[key] =
        `${label}: enter ${integer ? 'a whole number' : 'a number'} from ${min} to ${max}.`;
    }
  }
  return errors;
};

/**
 * Whether this geometry has to be carried explicitly.
 *
 * The shipped defaults are what the server resolves an absent `volumeZoneOptions` to, so geometry
 * that matches them says nothing a saved filter needs to store -- and storing it anyway would pin
 * the filter to today's constant. It also keeps the bare snapshot keys, which costs no registered
 * set and no sweep.
 */
export const isCustomVolumeZoneGeometry = (
  options: Partial<VolumeZoneOptions> | undefined,
): boolean =>
  VOLUME_ZONE_SETTING_FIELDS.some(
    ({ key }) =>
      (options?.[key] ?? VOLUME_SUPPORT_RESISTANCE_DEFAULTS[key]) !==
      VOLUME_SUPPORT_RESISTANCE_DEFAULTS[key],
  );

/** Default geometry stays implicit, keeping existing saved scans compatible. */
export const hasCustomVolumeZoneOptions = (filter: ScannerFieldFilter): boolean =>
  isCustomVolumeZoneGeometry(filter.volumeZoneOptions);

/**
 * Whether a chip should announce its geometry, and reopen on the settings rather than the one-tap
 * list.
 *
 * Storage asks a different question. `hasCustomVolumeZoneOptions` compares against the shipped
 * constant because that is what an absent key resolves to on the server, so it has to stay exact.
 * A chip is read by a person, and to them "custom" means "not the settings this screen just handed
 * me" -- which is `SCANNER_VOLUME_ZONE_DEFAULT_OPTIONS`, or the chart's own study when there is one
 * and it agrees. A filter storing no geometry is not custom under either question.
 */
export const showsCustomVolumeZoneGeometry = (filter: ScannerFieldFilter): boolean => {
  const options = filter.volumeZoneOptions;
  if (!options) return false;
  return VOLUME_ZONE_SETTING_FIELDS.some(
    ({ key }) =>
      (options[key] ?? VOLUME_SUPPORT_RESISTANCE_DEFAULTS[key]) !==
      SCANNER_VOLUME_ZONE_DEFAULT_OPTIONS[key],
  );
};

/** The chip's geometry half: only shown for a geometry this screen did not hand over. */
export const volumeZoneParametersSummary = (filter: ScannerFieldFilter): string => {
  if (!showsCustomVolumeZoneGeometry(filter)) return '';
  const draft = volumeZoneOptionDraft(filter.volumeZoneOptions);
  return `P${draft.pivotBars} · ${draft.maxLevels} zones · ≥${draft.minScore} · ${draft.lookbackBars} bars · ${draft.fibWeightPercent}% fib · ${draft.mergePercent}% merge`;
};
