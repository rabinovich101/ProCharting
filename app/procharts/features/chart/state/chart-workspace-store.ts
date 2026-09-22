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

export type StateUpdate<T> = T | ((current: T) => T);

export interface ChartWorkspaceState {
  activePaneIndex: number;
  chartStyle: ChartStyle;
  cursorTool: CursorToolId;
  widgetbarPage: WidgetbarPageId | null;
}

interface ChartWorkspaceActions {
  setActivePaneIndex: (update: StateUpdate<number>) => void;
  setChartStyle: (update: StateUpdate<ChartStyle>) => void;
  setCursorTool: (update: StateUpdate<CursorToolId>) => void;
  setWidgetbarPage: (update: StateUpdate<WidgetbarPageId | null>) => void;
}

export type ChartWorkspaceStore = ChartWorkspaceState & ChartWorkspaceActions;

export const INITIAL_CHART_WORKSPACE_STATE: ChartWorkspaceState = {
  activePaneIndex: 0,
  chartStyle: 'candles',
  cursorTool: 'cross',
  widgetbarPage: 'watchlist',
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
  }));

export type ChartWorkspaceStoreApi = ReturnType<typeof createChartWorkspaceStore>;
