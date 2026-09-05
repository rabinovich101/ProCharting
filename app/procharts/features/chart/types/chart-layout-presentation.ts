import type { ChartStyle } from '../state/chart-workspace-store.ts';
import type { ThemeName } from './rendering.ts';

export interface ChartLayoutPresentation {
  theme: ThemeName | null;
  chartStyle: ChartStyle | null;
  panes: Array<{ symbol: string; timeframe: string }>;
}
