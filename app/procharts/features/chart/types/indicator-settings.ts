/**
 * The vocabulary of the indicator settings dialog — the three tabs, the automatic
 * trend-line number fields, and the two option records the Style and Visibility tabs edit.
 *
 * Split out of `chart-workspace.tsx` so `components/indicator-settings-fields.tsx` can name
 * them without importing the component module back (which would be a cycle). The state
 * itself still lives in `ChartWorkspace`; see that component's doc comment for why.
 */

/** Which tab of the indicator settings dialog is showing. */
export type IndicatorSettingsTab = 'inputs' | 'style' | 'visibility';

/** The automatic trend-line indicator's number fields, normalized together on every edit. */
export type AutomaticTrendLineInputField =
  | 'period'
  | 'period2'
  | 'period3'
  | 'period4'
  | 'multiplier'
  | 'automaticTrendLineMinLength'
  | 'automaticTrendLineMaxLength';

export type IndicatorVisibilityRangeKey =
  | 'seconds'
  | 'minutes'
  | 'hours'
  | 'days'
  | 'weeks'
  | 'months';

export interface IndicatorVisibilityRange {
  enabled: boolean;
  min: number;
  max: number;
  limit: number;
}

export interface IndicatorVisibilityControls {
  ticks: boolean;
  ranges: boolean;
  timeframes: Record<IndicatorVisibilityRangeKey, IndicatorVisibilityRange>;
}

export interface IndicatorStyleDialogOptions {
  precision: 'default' | '0' | '1' | '2' | '3' | '4';
  labelsOnPriceScale: boolean;
  valuesInStatusLine: boolean;
  inputsInStatusLine: boolean;
}
