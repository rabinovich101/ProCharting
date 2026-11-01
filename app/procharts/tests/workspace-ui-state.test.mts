import assert from 'node:assert/strict';

// The module reads `window.localStorage` directly (there is no storage hook in this repo),
// so stand one up before importing it.
const store = new Map<string, string>();
let throwOnWrite = false;

(globalThis as unknown as { window: unknown }).window = {
  localStorage: {
    getItem: (key: string) => (store.has(key) ? (store.get(key) as string) : null),
    setItem: (key: string, value: string) => {
      if (throwOnWrite) throw new Error('quota');
      store.set(key, value);
    },
    removeItem: (key: string) => void store.delete(key),
  },
};

const {
  DEFAULT_WATCHLIST_SPLIT,
  DEFAULT_WIDGETBAR_WIDTH,
  DEFAULT_WORKSPACE_UI_STATE,
  MAX_WATCHLIST_SPLIT,
  MAX_WIDGETBAR_WIDTH,
  MIN_WATCHLIST_SPLIT,
  MIN_WIDGETBAR_WIDTH,
  WORKSPACE_UI_STORAGE_KEY,
  getDraggedWidgetbarWidth,
  getWidgetbarColumnWidth,
  parseWorkspaceUiState,
  persistWorkspaceUiState,
  readWorkspaceUiState,
} = await import('../features/chart/lib/workspace-ui-state.ts');

const write = (value: unknown) => store.set(WORKSPACE_UI_STORAGE_KEY, JSON.stringify(value));
const read = () => JSON.parse(store.get(WORKSPACE_UI_STORAGE_KEY) as string);
const reset = () => {
  store.clear();
  throwOnWrite = false;
};

// ---- parse ---------------------------------------------------------------------------

assert.equal(parseWorkspaceUiState(null), null);
assert.equal(parseWorkspaceUiState('watchlist'), null);
assert.equal(parseWorkspaceUiState([]), null);
// The open page stays strict: an unreadable page must leave the store's own default
// ('watchlist', i.e. bar open) alone rather than resolve to "closed".
assert.equal(parseWorkspaceUiState({ widgetbarPage: 'nope' }), null);
assert.equal(parseWorkspaceUiState({}), null);

assert.deepEqual(parseWorkspaceUiState({ widgetbarPage: null }), {
  widgetbarPage: null,
  watchlistSplit: DEFAULT_WATCHLIST_SPLIT,
  widgetbarWidth: DEFAULT_WIDGETBAR_WIDTH,
});
assert.deepEqual(parseWorkspaceUiState({ widgetbarPage: 'alerts', watchlistSplit: 0.32, widgetbarWidth: 410 }), {
  widgetbarPage: 'alerts',
  watchlistSplit: 0.32,
  widgetbarWidth: 410,
});

// Geometry is advisory: out-of-range clamps, unusable falls back — neither discards the page.
const clamped = parseWorkspaceUiState({ widgetbarPage: 'watchlist', watchlistSplit: 0.99, widgetbarWidth: 9000 });
assert.deepEqual(clamped, {
  widgetbarPage: 'watchlist',
  watchlistSplit: MAX_WATCHLIST_SPLIT,
  widgetbarWidth: MAX_WIDGETBAR_WIDTH,
});
const clampedLow = parseWorkspaceUiState({ widgetbarPage: 'watchlist', watchlistSplit: -3, widgetbarWidth: 10 });
assert.deepEqual(clampedLow, {
  widgetbarPage: 'watchlist',
  watchlistSplit: MIN_WATCHLIST_SPLIT,
  widgetbarWidth: MIN_WIDGETBAR_WIDTH,
});
const corrupt = parseWorkspaceUiState({ widgetbarPage: 'objectTree', watchlistSplit: 'half', widgetbarWidth: NaN });
assert.deepEqual(corrupt, {
  widgetbarPage: 'objectTree',
  watchlistSplit: DEFAULT_WATCHLIST_SPLIT,
  widgetbarWidth: DEFAULT_WIDGETBAR_WIDTH,
});
// Widths are whole pixels, like the column widths.
assert.equal(parseWorkspaceUiState({ widgetbarPage: null, widgetbarWidth: 305.7 })?.widgetbarWidth, 306);

// ---- read ----------------------------------------------------------------------------

reset();
assert.equal(readWorkspaceUiState(), null, 'nothing stored yet');

store.set(WORKSPACE_UI_STORAGE_KEY, '{not json');
assert.equal(readWorkspaceUiState(), null, 'corrupt JSON fails soft');

reset();
write({ widgetbarPage: 'alerts', watchlistSplit: 0.25, widgetbarWidth: 260 });
assert.deepEqual(readWorkspaceUiState(), { widgetbarPage: 'alerts', watchlistSplit: 0.25, widgetbarWidth: 260 });

// ---- persist merges rather than replaces ---------------------------------------------
// The three fields have independent writers (the rail writes the page, the two drag
// handles write the geometry), so a whole-object write would let the last one win.

reset();
write({ widgetbarPage: 'alerts', watchlistSplit: 0.25, widgetbarWidth: 260 });

persistWorkspaceUiState({ watchlistSplit: 0.7 });
assert.deepEqual(read(), { widgetbarPage: 'alerts', watchlistSplit: 0.7, widgetbarWidth: 260 });

persistWorkspaceUiState({ widgetbarPage: 'watchlist' });
assert.deepEqual(read(), { widgetbarPage: 'watchlist', watchlistSplit: 0.7, widgetbarWidth: 260 });

persistWorkspaceUiState({ widgetbarWidth: 480 });
assert.deepEqual(read(), { widgetbarPage: 'watchlist', watchlistSplit: 0.7, widgetbarWidth: 480 });

// Closing the bar is a real value, not an absent one.
persistWorkspaceUiState({ widgetbarPage: null });
assert.deepEqual(read(), { widgetbarPage: null, watchlistSplit: 0.7, widgetbarWidth: 480 });

// A geometry-only first write must not persist a closed bar: with nothing stored the
// merge base is the store's own initial page.
reset();
persistWorkspaceUiState({ watchlistSplit: 0.4 });
assert.deepEqual(read(), {
  widgetbarPage: DEFAULT_WORKSPACE_UI_STATE.widgetbarPage,
  watchlistSplit: 0.4,
  widgetbarWidth: DEFAULT_WIDGETBAR_WIDTH,
});
// Drift guard for the literal default: it must stay the store's own initial page.
const { INITIAL_CHART_WORKSPACE_STATE } = await import('../features/chart/state/chart-workspace-store.ts');
assert.equal(DEFAULT_WORKSPACE_UI_STATE.widgetbarPage, INITIAL_CHART_WORKSPACE_STATE.widgetbarPage);

// A blob we cannot parse is replaced by defaults plus the patch, never left half-written.
reset();
store.set(WORKSPACE_UI_STORAGE_KEY, '{not json');
persistWorkspaceUiState({ widgetbarWidth: 350 });
assert.deepEqual(read(), {
  widgetbarPage: DEFAULT_WORKSPACE_UI_STATE.widgetbarPage,
  watchlistSplit: DEFAULT_WATCHLIST_SPLIT,
  widgetbarWidth: 350,
});

// ---- column --------------------------------------------------------------------------

// TradingView's column, the window − 350 at the default width: the 4px gutter, whose last pixel
// the pages box's left border shares, the box and the 45px rail. Closed: the gutter and the rail.
assert.equal(getWidgetbarColumnWidth(true, DEFAULT_WIDGETBAR_WIDTH), 350);
assert.equal(getWidgetbarColumnWidth(true, MIN_WIDGETBAR_WIDTH), 250);
assert.equal(getWidgetbarColumnWidth(true, MAX_WIDGETBAR_WIDTH), 568);
assert.equal(getWidgetbarColumnWidth(false, DEFAULT_WIDGETBAR_WIDTH), 49);

// ---- the resize handle's drag --------------------------------------------------------

// TradingView's handle (re-measured 2026-11-01 at windows 801 and 1101): the box follows the
// pointer's travel; it stops at 202; under 52 (50 of content) the bar closes. From closed (the
// two borders, no content), a 30 or 45 drag stays closed, 50 to 200 open it at 202, 250 at 252.
assert.equal(MIN_WIDGETBAR_WIDTH, 202);
assert.equal(getDraggedWidgetbarWidth(302, 0), 302);
assert.equal(getDraggedWidgetbarWidth(302, 40), 342);
assert.equal(getDraggedWidgetbarWidth(302, -100), 202);
assert.equal(getDraggedWidgetbarWidth(302, -230), 202);
assert.equal(getDraggedWidgetbarWidth(302, -255), null);
assert.equal(getDraggedWidgetbarWidth(202, -245), null);
assert.equal(getDraggedWidgetbarWidth(302, 900), MAX_WIDGETBAR_WIDTH);
assert.equal(getDraggedWidgetbarWidth(2, 0), null);
assert.equal(getDraggedWidgetbarWidth(2, 30), null);
assert.equal(getDraggedWidgetbarWidth(2, 45), null);
assert.equal(getDraggedWidgetbarWidth(2, 50), 202);
assert.equal(getDraggedWidgetbarWidth(2, 200), 202);
assert.equal(getDraggedWidgetbarWidth(2, 250), 252);
assert.equal(getDraggedWidgetbarWidth(2, 300), 302);

// ---- storage failures stay silent ----------------------------------------------------

reset();
throwOnWrite = true;
assert.doesNotThrow(() => persistWorkspaceUiState({ watchlistSplit: 0.5 }));

console.log('workspace-ui-state: ok');
