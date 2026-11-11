import { CHART_STYLE_OPTIONS } from '../data/chart-style-options.ts';
import type { ChartLayoutPresentation } from '../types/chart-layout-presentation.ts';
import type {
  ChartLayoutStorageReader,
  ChartLayoutStorageWriter,
} from '../types/chart-layout-storage.ts';
import { CHART_PRESENTATION_STORAGE_KEY } from './chart-presentation-storage-key.ts';
import { isSupportedChartTimezone } from './timezones.ts';

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null;

/** Select only public appearance fields; this cache never supplies account layout data. */
const projectPresentation = (value: unknown): ChartLayoutPresentation | null => {
  if (!isRecord(value) || !Array.isArray(value.panes)) return null;
  const panes = value.panes.flatMap((pane: unknown) =>
    isRecord(pane) &&
    typeof pane.symbol === 'string' &&
    pane.symbol.trim().length > 0 &&
    typeof pane.timeframe === 'string' &&
    pane.timeframe.trim().length > 0
      ? [
          pane.tradingHours === 'extended'
            ? { symbol: pane.symbol, timeframe: pane.timeframe, tradingHours: 'extended' as const }
            : { symbol: pane.symbol, timeframe: pane.timeframe },
        ]
      : [],
  );
  if (panes.length === 0) return null;
  return {
    theme: value.theme === 'dark' || value.theme === 'light' ? value.theme : null,
    chartStyle:
      CHART_STYLE_OPTIONS.find((option) => option.value === value.chartStyle)?.value ?? null,
    // The axis is labelled before auth resolves, so the zone has to ride along with theme
    // and chart style — otherwise every reload paints one frame of UTC ticks first.
    timezone: isSupportedChartTimezone(value.timezone) ? value.timezone : null,
    panes,
  };
};

/** Invalid or unavailable display storage leaves the caller's legacy/default fallback intact. */
export const readChartLayoutPresentation = (
  storage?: ChartLayoutStorageReader,
): ChartLayoutPresentation | null => {
  try {
    const target = storage ?? (typeof window === 'undefined' ? null : window.localStorage);
    const raw = target?.getItem(CHART_PRESENTATION_STORAGE_KEY);
    return raw ? projectPresentation(JSON.parse(raw)) : null;
  } catch {
    return null;
  }
};

export const writeChartLayoutPresentation = (
  layout: unknown,
  storage?: ChartLayoutStorageWriter,
): boolean => {
  try {
    const presentation = projectPresentation(layout);
    const target = storage ?? (typeof window === 'undefined' ? null : window.localStorage);
    if (!presentation || !target) return false;
    target.setItem(CHART_PRESENTATION_STORAGE_KEY, JSON.stringify(presentation));
    return true;
  } catch {
    return false;
  }
};
