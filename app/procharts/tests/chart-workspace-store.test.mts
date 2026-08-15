import assert from 'node:assert/strict';
import {
  INITIAL_CHART_WORKSPACE_STATE,
  createChartWorkspaceStore,
  type ChartWorkspaceState,
  type ChartWorkspaceStoreApi,
} from '../features/chart/state/chart-workspace-store.ts';

const readState = (store: ChartWorkspaceStoreApi): ChartWorkspaceState => {
  const { activePaneIndex, chartStyle, cursorTool, widgetbarPage } = store.getState();

  return { activePaneIndex, chartStyle, cursorTool, widgetbarPage };
};

const store = createChartWorkspaceStore();

assert.deepEqual(readState(store), INITIAL_CHART_WORKSPACE_STATE);

store.getState().setActivePaneIndex(2);
store.getState().setChartStyle('line');
store.getState().setCursorTool('eraser');
store.getState().setWidgetbarPage(null);

assert.deepEqual(readState(store), {
  activePaneIndex: 2,
  chartStyle: 'line',
  cursorTool: 'eraser',
  widgetbarPage: null,
});

store.getState().setActivePaneIndex((current) => current + 1);
store.getState().setChartStyle((current) => (current === 'line' ? 'area' : 'line'));
store.getState().setCursorTool((current) => (current === 'eraser' ? 'cross' : 'eraser'));
store.getState().setWidgetbarPage((current) => (current === null ? 'watchlist' : null));

assert.deepEqual(readState(store), {
  activePaneIndex: 3,
  chartStyle: 'area',
  cursorTool: 'cross',
  widgetbarPage: 'watchlist',
});

const independentStore = createChartWorkspaceStore();

assert.deepEqual(readState(independentStore), INITIAL_CHART_WORKSPACE_STATE);
