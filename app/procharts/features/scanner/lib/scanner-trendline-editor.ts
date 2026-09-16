import {
  AUTOMATIC_TREND_LINE_DEFAULT_OPTIONS,
  AUTOMATIC_TREND_LINE_INPUT_LIMITS,
  getAutomaticTrendLineMinimumLookbackBars,
  type AutomaticTrendLineOptions,
} from '../../../../../packages/scanner-core/src/indicators.ts';

import {
  SCANNER_DEFAULT_INDICATOR_TIMEFRAME,
  SCANNER_INDICATOR_TIMEFRAMES,
  isScannerCrossOperator,
  isScannerTrendlineLevelField,
  parseScannerNumber,
  type ScannerFieldFilter,
  type ScannerFilterOperator,
} from '../../../lib/scanner.ts';

export const TRENDLINE_CONDITIONS = [
  { value: 'near', label: 'Near line', summary: 'Near' },
  { value: 'touches', label: 'Touching line', summary: 'Touching' },
  { value: 'crosses', label: 'Crossing', summary: 'Crossing' },
  { value: 'crossesUp', label: 'Crossing up', summary: 'Crossing up' },
  { value: 'crossesDown', label: 'Crossing down', summary: 'Crossing down' },
  { value: 'gt', label: 'Greater than', summary: '>' },
  { value: 'gte', label: 'At least', summary: '≥' },
  { value: 'lt', label: 'Less than', summary: '<' },
  { value: 'lte', label: 'At most', summary: '≤' },
  { value: 'eq', label: 'Equal to', summary: '=' },
  { value: 'between', label: 'Between', summary: 'Between' },
] as const;

/**
 * Named as the chart's Auto Trend Lines settings name them (`SETTING_LABEL_OVERRIDES`
 * `auto-trendlines` in `lib/indicators.ts`), because they are the same seven settings on the
 * same study; two vocabularies for one geometry only read as two geometries. `bars` marks the
 * two that are spans rather than counts, and the order is the dialog's, so the same seven
 * settings are read in the same sequence on both screens.
 */
export const TRENDLINE_SETTING_FIELDS = [
  { key: 'pivotBars', label: 'Pivot strength' },
  { key: 'lookbackBars', label: 'Lookback bars' },
  { key: 'minTouches', label: 'Minimum touches' },
  { key: 'maxLinesPerSide', label: 'Lines per side' },
  { key: 'minLengthBars', label: 'Minimum line length', bars: true },
  { key: 'maxLengthBars', label: 'Maximum line length', bars: true },
  { key: 'atrTolerance', label: 'ATR tolerance' },
] as const;

/**
 * The two sides of one filter. They stay two fields -- two snapshot columns, two saved shapes --
 * and share one catalog entry, because "distance to the trend line" is one question asked of
 * whichever side you point it at.
 */
export const TRENDLINE_SIDES = [
  { value: 'trendlineResistanceDistance', label: 'Resistance' },
  { value: 'trendlineSupportDistance', label: 'Support' },
] as const;

/**
 * The geometry a NEW /scanner trend-line filter opens on when the chart has no Auto Trend Lines
 * study to read (`readChartAutomaticTrendLineOptions` returns null: a guest, or a browser that
 * has not opened the chart).
 *
 * Deliberately not `AUTOMATIC_TREND_LINE_DEFAULT_OPTIONS`. That constant is the server's baseline
 * for an absent `trendlineOptions`, the empty snapshot signature behind the bare `ATLR`/`ATLS`
 * columns, and the chart study's own defaults -- moving it would re-point every saved scan that
 * stored no geometry. This one only decides what an editor is pre-filled with, so a filter saved
 * from it carries its geometry explicitly like any other custom set.
 */
export const SCANNER_TRENDLINE_DEFAULT_OPTIONS: AutomaticTrendLineOptions = {
  pivotBars: 8,
  lookbackBars: 15000,
  minTouches: 2,
  maxLinesPerSide: 3,
  atrTolerance: 0.4,
  minLengthBars: 0,
  maxLengthBars: 15000,
};

export type TrendlineSettingKey = keyof AutomaticTrendLineOptions;
export type TrendlineOptionDraft = Record<TrendlineSettingKey, string>;
export type ScannerTrendlineDraft = {
  field: ScannerFieldFilter['field'];
  operator: ScannerFilterOperator;
  timeframe: string;
  value: string;
  valueTo: string;
  options: TrendlineOptionDraft;
};
export type TrendlineDraftErrors = Partial<
  Record<TrendlineSettingKey | 'field' | 'operator' | 'timeframe' | 'value' | 'valueTo', string>
>;

/** Keep incomplete numeric text local until every setting is valid. */
export const trendlineOptionDraft = (
  options: Partial<AutomaticTrendLineOptions> = {},
): TrendlineOptionDraft => ({
  pivotBars: String(options.pivotBars ?? AUTOMATIC_TREND_LINE_DEFAULT_OPTIONS.pivotBars),
  lookbackBars: String(options.lookbackBars ?? AUTOMATIC_TREND_LINE_DEFAULT_OPTIONS.lookbackBars),
  minTouches: String(options.minTouches ?? AUTOMATIC_TREND_LINE_DEFAULT_OPTIONS.minTouches),
  maxLinesPerSide: String(
    options.maxLinesPerSide ?? AUTOMATIC_TREND_LINE_DEFAULT_OPTIONS.maxLinesPerSide,
  ),
  atrTolerance: String(options.atrTolerance ?? AUTOMATIC_TREND_LINE_DEFAULT_OPTIONS.atrTolerance),
  minLengthBars: String(options.minLengthBars ?? 0),
  maxLengthBars: String(options.maxLengthBars ?? 0),
});

/** Restore the saved geometry without clamping it or changing the filter's meaning. */
export const trendlineDraftFromFilter = (filter: ScannerFieldFilter): ScannerTrendlineDraft => ({
  field: filter.field,
  operator: filter.operator,
  timeframe: filter.timeframe ?? SCANNER_DEFAULT_INDICATOR_TIMEFRAME,
  value: filter.value,
  valueTo: filter.valueTo ?? '',
  options: trendlineOptionDraft(filter.trendlineOptions),
});

const parseSettingNumber = (value: string): number | null => {
  const trimmed = value.trim();
  if (!/^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(trimmed)) return null;
  const parsed = Number(trimmed);
  return Number.isFinite(parsed) ? parsed : null;
};

const trendlineOptionsFromDraft = (draft: TrendlineOptionDraft): AutomaticTrendLineOptions => ({
  pivotBars: Number(draft.pivotBars),
  lookbackBars: Number(draft.lookbackBars),
  minTouches: Number(draft.minTouches),
  maxLinesPerSide: Number(draft.maxLinesPerSide),
  atrTolerance: Number(draft.atrTolerance),
  minLengthBars: Number(draft.minLengthBars),
  maxLengthBars: Number(draft.maxLengthBars),
});

const trendlineGeometryErrors = (draft: TrendlineOptionDraft): TrendlineDraftErrors => {
  const errors: TrendlineDraftErrors = {};
  for (const { key, label } of TRENDLINE_SETTING_FIELDS) {
    const value = parseSettingNumber(draft[key]);
    const { min, max } = AUTOMATIC_TREND_LINE_INPUT_LIMITS[key];
    const integer = key !== 'atrTolerance';
    if (value === null || (integer && !Number.isInteger(value)) || value < min || value > max) {
      errors[key] =
        `${label}: enter ${integer ? 'a whole number' : 'a number'} from ${min} to ${max}.`;
    }
  }
  if (!errors.pivotBars && !errors.minTouches && !errors.lookbackBars) {
    const minimum = getAutomaticTrendLineMinimumLookbackBars(
      Number(draft.pivotBars),
      Number(draft.minTouches),
    );
    if (Number(draft.lookbackBars) < minimum) {
      errors.lookbackBars = `Lookback needs at least ${minimum} bars for these pivots and touches.`;
    }
  }
  if (!errors.minLengthBars && !errors.maxLengthBars) {
    const maximum = Number(draft.maxLengthBars);
    if (maximum > 0 && maximum < Number(draft.minLengthBars)) {
      errors.maxLengthBars = 'Maximum length must be at least the minimum, or 0 for no limit.';
    }
  }
  return errors;
};

/** Invalid drafts return field-specific hints instead of silently changing typed values. */
export const trendlineDraftErrors = (draft: ScannerTrendlineDraft): TrendlineDraftErrors => {
  const errors = trendlineGeometryErrors(draft.options);
  if (!isScannerTrendlineLevelField(draft.field)) errors.field = 'Choose an auto trend line.';
  if (!TRENDLINE_CONDITIONS.some((condition) => condition.value === draft.operator)) {
    errors.operator = 'Choose a supported condition.';
  }
  if (!SCANNER_INDICATOR_TIMEFRAMES.some((timeframe) => timeframe === draft.timeframe)) {
    errors.timeframe = 'Choose a supported timeframe.';
  }
  if (draft.operator === 'touches' || isScannerCrossOperator(draft.operator)) return errors;
  const value = parseScannerNumber(draft.value);
  if (value === null || (draft.operator === 'near' && value < 0)) {
    errors.value =
      draft.operator === 'near' ? 'Enter a tolerance of 0% or more.' : 'Enter a percentage.';
  }
  if (draft.operator === 'between') {
    const valueTo = parseScannerNumber(draft.valueTo);
    if (valueTo === null) errors.valueTo = 'Enter an upper percentage.';
    else if (value !== null && valueTo < value)
      errors.valueTo = 'The upper bound must be at least the lower bound.';
  }
  return errors;
};

/**
 * Whether this geometry has to be carried explicitly.
 *
 * The shipped defaults are what the server resolves an absent `trendlineOptions` to, so geometry
 * that matches them says nothing a saved filter needs to store -- and storing it anyway would
 * pin the filter to today's constant. It also keeps the snapshot's empty settings signature,
 * which costs no registered set.
 */
export const isCustomTrendlineGeometry = (
  options: Partial<AutomaticTrendLineOptions> | undefined,
): boolean =>
  TRENDLINE_SETTING_FIELDS.some(
    ({ key }) =>
      (options?.[key] ?? AUTOMATIC_TREND_LINE_DEFAULT_OPTIONS[key]) !==
      AUTOMATIC_TREND_LINE_DEFAULT_OPTIONS[key],
  );

/** Default geometry stays implicit, keeping existing saved scans compatible. */
export const hasCustomTrendlineOptions = (filter: ScannerFieldFilter): boolean =>
  isCustomTrendlineGeometry(filter.trendlineOptions);

/**
 * Whether a chip should announce its geometry, and reopen on the settings rather than the
 * one-tap list.
 *
 * Storage asks a different question. `hasCustomTrendlineOptions` compares against the shipped
 * constant because that is what an absent key resolves to on the server, so it has to stay exact.
 * A chip is read by a person, and to them "custom" means "not the settings this screen just handed
 * me" -- which is `SCANNER_TRENDLINE_DEFAULT_OPTIONS`, or the chart's own study when there is one
 * and it agrees. A filter storing no geometry is not custom under either question.
 */
export const showsCustomTrendlineGeometry = (filter: ScannerFieldFilter): boolean => {
  const options = filter.trendlineOptions;
  if (!options) return false;
  return TRENDLINE_SETTING_FIELDS.some(
    ({ key }) =>
      (options[key] ?? AUTOMATIC_TREND_LINE_DEFAULT_OPTIONS[key]) !==
      SCANNER_TRENDLINE_DEFAULT_OPTIONS[key],
  );
};

/** Returns null until the complete draft can be applied without coercing a setting. */
export const trendlineFilterFromDraft = (
  draft: ScannerTrendlineDraft,
): ScannerFieldFilter | null => {
  if (Object.keys(trendlineDraftErrors(draft)).length > 0) return null;
  const filter: ScannerFieldFilter = {
    field: draft.field,
    operator: draft.operator,
    timeframe: draft.timeframe,
    value:
      draft.operator === 'touches' || isScannerCrossOperator(draft.operator)
        ? ''
        : draft.value.trim(),
    ...(draft.operator === 'between' ? { valueTo: draft.valueTo.trim() } : {}),
    trendlineOptions: trendlineOptionsFromDraft(draft.options),
  };
  if (!hasCustomTrendlineOptions(filter)) delete filter.trendlineOptions;
  return filter;
};

/** The chip keeps the condition visible and marks geometry that can be inspected on reopen. */
export const trendlineFilterSummary = (filter: ScannerFieldFilter): string => {
  const condition = TRENDLINE_CONDITIONS.find((option) => option.value === filter.operator);
  const value = parseScannerNumber(filter.value);
  const valueTo = parseScannerNumber(filter.valueTo ?? '');
  const timeframe = filter.timeframe ?? SCANNER_DEFAULT_INDICATOR_TIMEFRAME;
  const minutes = Number(timeframe);
  const interval = /^\d+$/.test(timeframe)
    ? minutes >= 60
      ? `${minutes / 60}h`
      : `${minutes}m`
    : timeframe;
  let summary: string = condition?.summary ?? filter.operator;
  if (filter.operator === 'near') summary = `Near ≤ ${value ?? filter.value}%`;
  else if (filter.operator === 'between')
    summary = `${value ?? filter.value}% to ${valueTo ?? filter.valueTo}%`;
  else if (filter.operator !== 'touches' && !isScannerCrossOperator(filter.operator)) {
    summary = `${summary} ${value ?? filter.value}%`;
  }
  return `${summary} · ${interval}${showsCustomTrendlineGeometry(filter) ? ' · Custom settings' : ''}`;
};
