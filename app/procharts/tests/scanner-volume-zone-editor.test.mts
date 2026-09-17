import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  VOLUME_SUPPORT_RESISTANCE_DEFAULTS,
  normalizeVolumeZoneOptions,
  sanitizeFloat,
  sanitizePeriod,
  type VolumeZoneOptionKey,
  type VolumeZoneOptions,
} from '../../../packages/scanner-core/src/indicators.ts';
import {
  parseScannerVolumeZoneOptions,
  scannerVolumeZoneOptionsSuffix,
  scannerVolumeZoneReadyColumn,
} from '../../../packages/scanner-core/src/query.ts';
import {
  SCANNER_VOLUME_ZONE_DEFAULT_OPTIONS,
  VOLUME_ZONE_SETTING_FIELDS,
  hasCustomVolumeZoneOptions,
  isCustomVolumeZoneGeometry,
  showsCustomVolumeZoneGeometry,
  volumeZoneDraftErrors,
  volumeZoneOptionDraft,
  volumeZoneOptionsFromDraft,
  volumeZoneParametersSummary,
  type VolumeZoneOptionDraft,
} from '../features/scanner/lib/scanner-volume-zone-editor.ts';
import { getIndicatorSettingLabel, volumeZoneOptionsFromSettings } from '../lib/indicators.ts';
import type { ScannerFieldFilter } from '../lib/scanner.ts';

const zoneFilter: ScannerFieldFilter = {
  field: 'srVolumeSupportDistance',
  operator: 'lte',
  value: '2',
  minStrength: '1',
};

const withOption = (key: VolumeZoneOptionKey, value: number | undefined): Partial<VolumeZoneOptions> =>
  ({ [key]: value }) as Partial<VolumeZoneOptions>;

test('the settings are named and ordered as the chart names and orders them', () => {
  // One study, one vocabulary: these are the labels `SETTING_LABEL_OVERRIDES.vwsr` uses in
  // `lib/indicators.ts`, in the order the Inputs dialog renders them. Two screens that name the
  // same six settings differently, or ask for them in a different order, read as two geometries.
  const slots = [
    ['pivotBars', 'period'],
    ['maxLevels', 'period2'],
    ['minScore', 'period3'],
    ['lookbackBars', 'period4'],
    ['fibWeightPercent', 'multiplier'],
    ['mergePercent', 'percent'],
  ] as const;

  assert.deepEqual(
    VOLUME_ZONE_SETTING_FIELDS.map(({ key, label }) => [key, label]),
    slots.map(([key, slot]) => [key, getIndicatorSettingLabel('vwsr', slot)]),
  );

  // The slot table above is a second statement of the mapping, so read it back through the one
  // definition of it -- a fib/merge swap has to fail here rather than in a scan.
  assert.deepEqual(
    volumeZoneOptionsFromSettings(
      { period: 11, period2: 12, period3: 13, period4: 14, multiplier: 15, percent: 16 },
      {},
    ),
    {
      pivotBars: 11,
      maxLevels: 12,
      minScore: 13,
      lookbackBars: 14,
      fibWeightPercent: 15,
      mergePercent: 16,
    },
  );
});

/**
 * The composition `renderIndicator` applies to the `sr-volume` slots before calling the engine:
 * `sanitizePeriod`'s generic 1-500 for the four period slots, `percent` through
 * `sanitizeFloat(…, 0.01, 100)`, and the `vwsr` branch's own `sanitizeFloat(…, 0, 100)` for
 * `multiplier`.
 *
 * Written out rather than read from `VOLUME_ZONE_INPUT_LIMITS`, which is what
 * `normalizeVolumeZoneOptions` itself reads: taking the bounds from the same constant on both
 * sides would make the parity below a tautology that survives the limits drifting away from the
 * dialog -- and `parseScannerVolumeZoneOptions` decides what a scan accepts by asking whether
 * normalizing changed the value.
 */
const CHART_SANITIZE: Record<VolumeZoneOptionKey, (value: number | undefined) => number> = {
  pivotBars: (value) => sanitizePeriod(value, 10, 1, 500),
  maxLevels: (value) => sanitizePeriod(value, 8, 1, 500),
  minScore: (value) => sanitizePeriod(value, 1, 1, 500),
  lookbackBars: (value) => sanitizePeriod(value, 300, 1, 500),
  fibWeightPercent: (value) => sanitizeFloat(value, 30, 0, 100),
  mergePercent: (value) => sanitizeFloat(value, 0.5, 0.01, 100),
};

const PARITY_INPUTS: ReadonlyArray<number | undefined> = [
  undefined,
  Number.NaN,
  Infinity,
  -Infinity,
  0,
  -3,
  0.005,
  2.4999,
  2.5,
  100.5,
  500,
  501,
];

test("normalization is the chart dialog's own clamps, slot for slot", () => {
  const shipped = normalizeVolumeZoneOptions({});
  assert.deepEqual(shipped, VOLUME_SUPPORT_RESISTANCE_DEFAULTS);

  for (const { key } of VOLUME_ZONE_SETTING_FIELDS) {
    for (const value of PARITY_INPUTS) {
      assert.deepEqual(
        normalizeVolumeZoneOptions(withOption(key, value)),
        { ...shipped, [key]: CHART_SANITIZE[key](value) },
        `${key}=${value}`,
      );
    }
  }

  // Unreadable and out-of-range are two different answers: only NaN falls back, everything else
  // clamps. The dialled fields keep the values the trader can reach.
  assert.deepEqual(
    normalizeVolumeZoneOptions({
      pivotBars: 501,
      maxLevels: 0,
      minScore: 2.5,
      lookbackBars: Infinity,
      fibWeightPercent: -1,
      mergePercent: Number.NaN,
    }),
    {
      pivotBars: 500,
      maxLevels: 1,
      minScore: 3,
      lookbackBars: 500,
      fibWeightPercent: 0,
      mergePercent: 0.5,
    },
  );
});

test('an unusable draft names the field it cannot use and leaves the typed text alone', () => {
  const clean = volumeZoneOptionDraft();
  assert.deepEqual(volumeZoneDraftErrors(clean), {});

  for (const [key, value] of [
    ['pivotBars', ''],
    ['pivotBars', 'ten'],
    ['pivotBars', '2.5'],
    ['pivotBars', '0'],
    ['pivotBars', '501'],
    ['maxLevels', '1e3'],
    ['minScore', 'Infinity'],
    ['lookbackBars', '.'],
    ['lookbackBars', '300.5'],
    ['fibWeightPercent', '-0.1'],
    ['fibWeightPercent', '100.1'],
    ['mergePercent', '0'],
    ['mergePercent', '100.01'],
  ] as const) {
    const draft: VolumeZoneOptionDraft = { ...clean, [key]: value };
    assert.deepEqual(Object.keys(volumeZoneDraftErrors(draft)), [key], `${key}=${value}`);
    assert.equal(draft[key], value);
  }

  // Zero is the fib weight's own "off" and the merge distance's own nothing, and only the four
  // whole-number slots say so -- the message is the only place a trader learns which is which.
  assert.deepEqual(volumeZoneDraftErrors({ ...clean, fibWeightPercent: '0' }), {});
  assert.match(
    volumeZoneDraftErrors({ ...clean, pivotBars: '0' }).pivotBars ?? '',
    /^Pivot lookback bars: enter a whole number from 1 to 500\.$/,
  );
  assert.match(
    volumeZoneDraftErrors({ ...clean, mergePercent: '0' }).mergePercent ?? '',
    /^Merge distance %: enter a number from 0\.01 to 100\.$/,
  );
});

test('the geometry /scanner hands out is stored explicitly but not announced as custom', () => {
  // Storage and display answer different questions. The server resolves an absent
  // `volumeZoneOptions` to the shipped constant, so `isCustomVolumeZoneGeometry` has to keep
  // comparing against it; a person reading a chip means "not the settings this screen just handed
  // me", which is the scanner's own opening geometry. A filter storing none is plain to both.
  assert.equal(isCustomVolumeZoneGeometry(undefined), false);
  assert.equal(isCustomVolumeZoneGeometry(VOLUME_SUPPORT_RESISTANCE_DEFAULTS), false);
  assert.equal(
    isCustomVolumeZoneGeometry({ ...VOLUME_SUPPORT_RESISTANCE_DEFAULTS, pivotBars: 20 }),
    true,
  );
  assert.equal(isCustomVolumeZoneGeometry(SCANNER_VOLUME_ZONE_DEFAULT_OPTIONS), true);

  assert.equal(hasCustomVolumeZoneOptions(zoneFilter), false);
  assert.equal(showsCustomVolumeZoneGeometry(zoneFilter), false);
  assert.equal(volumeZoneParametersSummary(zoneFilter), '');

  const opened: ScannerFieldFilter = {
    ...zoneFilter,
    volumeZoneOptions: { ...SCANNER_VOLUME_ZONE_DEFAULT_OPTIONS },
  };
  assert.equal(hasCustomVolumeZoneOptions(opened), true);
  assert.equal(showsCustomVolumeZoneGeometry(opened), false);
  assert.equal(volumeZoneParametersSummary(opened), '');

  const edited: ScannerFieldFilter = {
    ...zoneFilter,
    volumeZoneOptions: { ...SCANNER_VOLUME_ZONE_DEFAULT_OPTIONS, pivotBars: 9 },
  };
  assert.equal(showsCustomVolumeZoneGeometry(edited), true);
  assert.equal(
    volumeZoneParametersSummary(edited),
    'P9 · 8 zones · ≥2 · 300 bars · 30% fib · 3.31% merge',
  );

  // It stays a geometry a scan can serve: every value is inside the study's own limits and it is
  // not the shipped constant, so it registers a settings set of its own with a ready marker
  // instead of reading the bare keys.
  assert.deepEqual(
    volumeZoneDraftErrors(volumeZoneOptionDraft(SCANNER_VOLUME_ZONE_DEFAULT_OPTIONS)),
    {},
  );
  assert.deepEqual(
    parseScannerVolumeZoneOptions(SCANNER_VOLUME_ZONE_DEFAULT_OPTIONS),
    SCANNER_VOLUME_ZONE_DEFAULT_OPTIONS,
  );
  assert.equal(
    scannerVolumeZoneReadyColumn(SCANNER_VOLUME_ZONE_DEFAULT_OPTIONS),
    'SRVZOK@20:8:2:300:30:3.31',
  );
});

test('a saved chip keeps its own geometry, including the absence of one', () => {
  // The mirror of `scanner-trendline-editor.test.mts:131`. Only a NEW filter takes the chart's
  // study; reopening a saved chip hands back exactly what was saved, and a chip saved on the
  // shipped geometry keeps storing nothing because the server resolves nothing to that constant.
  //
  // No helper owns this composition -- `ScannerClient.tsx` opens the draft and splices the
  // committed options itself -- so it is restated here rather than reached through the component.
  const openDraft = (seed: VolumeZoneOptions, existing?: ScannerFieldFilter): VolumeZoneOptionDraft =>
    volumeZoneOptionDraft(
      existing ? (existing.volumeZoneOptions ?? VOLUME_SUPPORT_RESISTANCE_DEFAULTS) : seed,
    );
  const commit = (draft: VolumeZoneOptionDraft): VolumeZoneOptions | undefined => {
    const options = volumeZoneOptionsFromDraft(draft);
    return isCustomVolumeZoneGeometry(options) ? options : undefined;
  };

  const chartSeed: VolumeZoneOptions = {
    ...VOLUME_SUPPORT_RESISTANCE_DEFAULTS,
    pivotBars: 33,
    mergePercent: 1.25,
  };
  assert.equal(isCustomVolumeZoneGeometry(chartSeed), true);

  assert.equal(openDraft(chartSeed, zoneFilter).pivotBars, '10');
  assert.equal(commit(openDraft(chartSeed, zoneFilter)), undefined);

  // A new filter is the one that takes it.
  assert.deepEqual(commit(openDraft(chartSeed)), chartSeed);

  // A partial geometry reopens whole, resolved against the shipped defaults, and stays custom.
  const partial: ScannerFieldFilter = { ...zoneFilter, volumeZoneOptions: { pivotBars: 20 } };
  assert.deepEqual(commit(openDraft(chartSeed, partial)), {
    ...VOLUME_SUPPORT_RESISTANCE_DEFAULTS,
    pivotBars: 20,
  });
  assert.deepEqual(
    commit(openDraft(chartSeed, { ...zoneFilter, volumeZoneOptions: SCANNER_VOLUME_ZONE_DEFAULT_OPTIONS })),
    SCANNER_VOLUME_ZONE_DEFAULT_OPTIONS,
  );
});

test('the scan refuses geometry it cannot serve rather than screening something else', () => {
  // Absent is legal and means the shipped geometry, which is what the bare SRVZS/SRVZR keys hold.
  assert.deepEqual(parseScannerVolumeZoneOptions(undefined), VOLUME_SUPPORT_RESISTANCE_DEFAULTS);
  assert.deepEqual(parseScannerVolumeZoneOptions({}), VOLUME_SUPPORT_RESISTANCE_DEFAULTS);

  for (const value of [
    null,
    [],
    'default',
    { minScore: 2, pivot: 1 },
    { pivotBars: Number.NaN },
    { pivotBars: Infinity },
    { pivotBars: '20' },
    { pivotBars: 0 },
    { pivotBars: 501 },
    // Refused rather than rounded: rounding would read a column nobody registered.
    { pivotBars: 2.5 },
    { lookbackBars: 300.5 },
    { mergePercent: 0 },
    { mergePercent: 100.5 },
    { fibWeightPercent: -1 },
  ]) {
    assert.equal(parseScannerVolumeZoneOptions(value), null, JSON.stringify(value));
  }

  assert.equal(parseScannerVolumeZoneOptions({ fibWeightPercent: 0 })?.fibWeightPercent, 0);

  // The shipped geometry carries no suffix and no ready marker, which is what lets adjustable
  // zones ship without a `SCANNER_ALGO_VERSION` bump: every row written before it still answers.
  assert.equal(scannerVolumeZoneOptionsSuffix(), '');
  assert.equal(scannerVolumeZoneOptionsSuffix(VOLUME_SUPPORT_RESISTANCE_DEFAULTS), '');
  assert.equal(scannerVolumeZoneReadyColumn(VOLUME_SUPPORT_RESISTANCE_DEFAULTS), null);
  assert.equal(
    scannerVolumeZoneOptionsSuffix(SCANNER_VOLUME_ZONE_DEFAULT_OPTIONS),
    '@20:8:2:300:30:3.31',
  );
});
