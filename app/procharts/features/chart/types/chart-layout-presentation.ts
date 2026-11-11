import type { ChartStyle } from '../state/chart-workspace-store.ts';
import type { ThemeName } from './rendering.ts';

export interface ChartLayoutPresentation {
  theme: ThemeName | null;
  chartStyle: ChartStyle | null;
  /** `null` where storage held no usable preference, so UTC stands. */
  timezone: string | null;
  /** `tradingHours` only for an extended-hours pane, so its first read is already the right one. */
  panes: Array<{ symbol: string; timeframe: string; tradingHours?: 'extended' }>;
}
