import type { ActiveIndicator } from '../../../lib/indicators';
import type { TradingHours } from '../../../lib/trading-hours';
import type { SavedPaneStackState } from '../../../lib/paneStackSizes';
import type { LayoutSyncKey } from '../lib/chart-layout-options';
import type { ChartStyle } from '../state/chart-workspace-store';
import type { ChartDrawing } from './drawings';
import type {
  ChartSettingsState,
  PriceRange,
  PriceScaleAppearance,
  PriceScaleMode,
  ThemeName,
  ViewRange,
} from './rendering';

export interface SavedChartPaneSnapshot {
  symbol: string;
  timeframe: string;
  /** Written only for an extended-hours pane; absent reads back as regular hours. */
  tradingHours?: TradingHours;
  priceScaleMode?: PriceScaleMode;
  priceScaleAppearance?: Partial<PriceScaleAppearance>;
  lockedPriceToBarRatio?: number | null;
  scalePriceChartOnly?: boolean;
  invertPriceScale?: boolean;
  manualPriceRange: PriceRange | null;
  viewRange: ViewRange;
  // Pane-stack row heights as `[pricePercent, oscillator0, oscillator1, …]` — positional,
  // not keyed by indicator id. See `paneStackSizesFromPercents`.
  paneStackPercents?: number[];
  // Pane chrome is positional too.
  paneStackState?: SavedPaneStackState;
}

export interface SavedChartLayout {
  id: string;
  name: string;
  createdAt: number;
  updatedAt: number;
  selectedLayoutId: string;
  activePaneIndex: number;
  chartStyle: ChartStyle;
  theme: ThemeName;
  layoutSync: Record<LayoutSyncKey, boolean>;
  chartSettings: ChartSettingsState;
  /**
   * Display time zone preference — an IANA id, or the `exchange` sentinel. Optional
   * because every snapshot written before the picker existed lacks it; those read back as
   * UTC, which is the zone they were rendered in.
   */
  timezone?: string;
  indicators: ActiveIndicator[];
  /** Set on a copy of a layout: see `lib/indicator-drawing-scope.ts`. */
  indicatorScope?: string;
  // Legacy localStorage snapshots only; current layouts do not write or apply drawings.
  drawings?: ChartDrawing[];
  panes: SavedChartPaneSnapshot[];
}
