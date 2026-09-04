/**
 * The two option records the indicator settings dialog's Style and Visibility tabs edit,
 * in their default state.
 *
 * Split out of `chart-workspace.tsx` in 6.4a-1 because both sides of that extraction need
 * them: `components/indicator-settings-dialog.tsx` resets to them from the Defaults button,
 * and `ChartWorkspace` still seeds its `useState` with them. Neither can import from the
 * other without a cycle, so they live here. The types are in
 * `@/features/chart/types/indicator-settings`.
 */
import type {
  IndicatorStyleDialogOptions,
  IndicatorVisibilityControls,
} from '@/features/chart/types/indicator-settings';

export const createDefaultIndicatorVisibilityControls = (): IndicatorVisibilityControls => ({
  ticks: true,
  ranges: true,
  timeframes: {
    seconds: { enabled: true, min: 1, max: 59, limit: 59 },
    minutes: { enabled: true, min: 1, max: 59, limit: 59 },
    hours: { enabled: true, min: 1, max: 24, limit: 24 },
    days: { enabled: true, min: 1, max: 366, limit: 366 },
    weeks: { enabled: true, min: 1, max: 52, limit: 52 },
    months: { enabled: true, min: 1, max: 12, limit: 12 },
  },
});

export const DEFAULT_INDICATOR_STYLE_DIALOG_OPTIONS: IndicatorStyleDialogOptions = {
  precision: 'default',
  labelsOnPriceScale: true,
  valuesInStatusLine: true,
  inputsInStatusLine: true,
};