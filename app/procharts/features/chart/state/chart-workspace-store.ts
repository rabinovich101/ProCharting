import { createStore } from 'zustand/vanilla';

export type ChartStyle =
  | 'bars'
  | 'candles'
  | 'hollow-candles'
  | 'volume-candles'
  | 'volume-footprint'
  | 'time-price-opportunity'
  | 'session-volume-profile'
  | 'line'
  | 'line-markers'
  | 'step-line'
  | 'area'
  | 'hlc-area'
  | 'baseline'
  | 'columns'
  | 'high-low'
  | 'heikin-ashi'
  | 'renko'
  | 'line-break'
  | 'kagi'
  | 'point-figure'
  | 'range';

export type CursorToolId = 'cross' | 'dot' | 'arrow' | 'demonstration' | 'magic' | 'eraser';
export type WidgetbarPageId =
  | 'watchlist'
  | 'alerts'
  | 'objectTree'
  | 'calendars'
  | 'community'
  | 'notifications'
  | 'products';

/**
 * What fills the analysis area (chart stage columns 1-2): the chart, or the Financials view
 * the details header's Metrics menu opens over it. The panes stay mounted either way.
 */
export type WorkspaceViewId = 'chart' | 'financials';

export type StateUpdate<T> = T | ((current: T) => T);

export interface ChartWorkspaceState {
  activePaneIndex: number;
  chartStyle: ChartStyle;
  cursorTool: CursorToolId;
  widgetbarPage: WidgetbarPageId | null;
  workspaceView: WorkspaceViewId;
}

interface ChartWorkspaceActions {
  setActivePaneIndex: (update: StateUpdate<number>) => void;
  setChartStyle: (update: StateUpdate<ChartStyle>) => void;
  setCursorTool: (update: StateUpdate<CursorToolId>) => void;
  setWidgetbarPage: (update: StateUpdate<WidgetbarPageId | null>) => void;
  setWorkspaceView: (update: StateUpdate<WorkspaceViewId>) => void;
}

export type ChartWorkspaceStore = ChartWorkspaceState & ChartWorkspaceActions;

export const INITIAL_CHART_WORKSPACE_STATE: ChartWorkspaceState = {
  activePaneIndex: 0,
  chartStyle: 'candles',
  cursorTool: 'cross',
  widgetbarPage: 'watchlist',
  workspaceView: 'chart',
};

const resolveStateUpdate = <T>(current: T, update: StateUpdate<T>) =>
  typeof update === 'function' ? (update as (value: T) => T)(current) : update;

export const createChartWorkspaceStore = () =>
  createStore<ChartWorkspaceStore>()((set) => ({
    ...INITIAL_CHART_WORKSPACE_STATE,
    setActivePaneIndex: (update) =>
      set((state) => ({
        activePaneIndex: resolveStateUpdate(state.activePaneIndex, update),
      })),
    setChartStyle: (update) =>
      set((state) => ({
        chartStyle: resolveStateUpdate(state.chartStyle, update),
      })),
    setCursorTool: (update) =>
      set((state) => ({
        cursorTool: resolveStateUpdate(state.cursorTool, update),
      })),
    setWidgetbarPage: (update) =>
      set((state) => ({
        widgetbarPage: resolveStateUpdate(state.widgetbarPage, update),
      })),
    setWorkspaceView: (update) =>
      set((state) => ({
        workspaceView: resolveStateUpdate(state.workspaceView, update),
      })),
  }));

export type ChartWorkspaceStoreApi = ReturnType<typeof createChartWorkspaceStore>;
