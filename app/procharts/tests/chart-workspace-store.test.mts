import assert from 'node:assert/strict';
import {
  INITIAL_CHART_WORKSPACE_STATE,
  createChartWorkspaceStore,
  type ChartWorkspaceState,
  type ChartWorkspaceStoreApi,
} from '../features/chart/state/chart-workspace-store.ts';
import { parseWorkspaceUiState } from '../features/chart/lib/workspace-ui-state.ts';

const readState = (store: ChartWorkspaceStoreApi): ChartWorkspaceState => {
  const { activePaneIndex, chartStyle, cursorTool, widgetbarPage, workspaceView } = store.getState();

  return { activePaneIndex, chartStyle, cursorTool, widgetbarPage, workspaceView };
};

const store = createChartWorkspaceStore();

assert.deepEqual(readState(store), INITIAL_CHART_WORKSPACE_STATE);

store.getState().setActivePaneIndex(2);
store.getState().setChartStyle('line');
store.getState().setCursorTool('eraser');
store.getState().setWidgetbarPage(null);
store.getState().setWorkspaceView('financials');

assert.deepEqual(readState(store), {
  activePaneIndex: 2,
  chartStyle: 'line',
  cursorTool: 'eraser',
  widgetbarPage: null,
  workspaceView: 'financials',
});

store.getState().setActivePaneIndex((current) => current + 1);
store.getState().setChartStyle((current) => (current === 'line' ? 'area' : 'line'));
store.getState().setCursorTool((current) => (current === 'eraser' ? 'cross' : 'eraser'));
store.getState().setWidgetbarPage((current) => (current === null ? 'watchlist' : null));
store.getState().setWorkspaceView((current) => (current === 'financials' ? 'chart' : 'financials'));

assert.deepEqual(readState(store), {
  activePaneIndex: 3,
  chartStyle: 'area',
  cursorTool: 'cross',
  widgetbarPage: 'watchlist',
  workspaceView: 'chart',
});

const independentStore = createChartWorkspaceStore();

assert.deepEqual(readState(independentStore), INITIAL_CHART_WORKSPACE_STATE);

// The stored page vocabulary has to stay in step with `WidgetbarPageId`, which is why it
// is asserted here rather than only in the storage module's own suite. The geometry the
// same blob carries is covered by `tests/workspace-ui-state.test.mts`.
assert.equal(parseWorkspaceUiState({ widgetbarPage: null })?.widgetbarPage, null);
assert.equal(parseWorkspaceUiState({ widgetbarPage: 'watchlist', ignored: true })?.widgetbarPage, 'watchlist');
for (const widgetbarPage of [
  'watchlist',
  'alerts',
  'objectTree',
  'calendars',
  'community',
  'notifications',
  'products',
] as const) {
  assert.equal(parseWorkspaceUiState({ widgetbarPage })?.widgetbarPage, widgetbarPage);
}
assert.equal(parseWorkspaceUiState({ widgetbarPage: 'news' }), null);
assert.equal(parseWorkspaceUiState({ widgetbarPage: 'help' }), null);
assert.equal(parseWorkspaceUiState({}), null);
assert.equal(parseWorkspaceUiState([]), null);
