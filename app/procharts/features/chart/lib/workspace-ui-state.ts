import type { WidgetbarPageId } from '../state/chart-workspace-store';

export const WORKSPACE_UI_STORAGE_KEY = 'procharting:workspace-ui:v1';

/**
 * Right widget bar geometry: defaults and clamps. They live here rather than inline in
 * the drag handlers so the parser below and `use-widgetbar-resize-controller.ts` cannot
 * disagree about what a stored value is allowed to be.
 */
export const DEFAULT_WATCHLIST_SPLIT = 0.5;
export const MIN_WATCHLIST_SPLIT = 0.15;
export const MAX_WATCHLIST_SPLIT = 0.85;
export const DEFAULT_WIDGETBAR_WIDTH = 302;
/** TradingView's narrowest pages box: 200 of content between its two 1px borders. */
export const MIN_WIDGETBAR_WIDTH = 202;
export const MAX_WIDGETBAR_WIDTH = 520;
/** A drag that leaves the box narrower than this (50 of content) closes the bar. */
export const WIDGETBAR_CLOSE_WIDTH = 52;
/** A closed bar's box as a drag sees it: the two borders, no content. */
export const CLOSED_WIDGETBAR_BOX_WIDTH = 2;

export const clampWatchlistSplit = (value: number) =>
  Math.min(MAX_WATCHLIST_SPLIT, Math.max(MIN_WATCHLIST_SPLIT, value));

export const clampWidgetbarWidth = (value: number) =>
  Math.round(Math.min(MAX_WIDGETBAR_WIDTH, Math.max(MIN_WIDGETBAR_WIDTH, value)));

/**
 * The pages box after the resize handle travelled `travel` px left (negative: right), as
 * TradingView's handle does (re-measured 2026-11-01 at windows 801 and 1101): the box follows
 * the pointer's travel, so a press without a move changes nothing; it stops at the minimum, and
 * under the close width the bar closes (null). A closed bar starts from
 * `CLOSED_WIDGETBAR_BOX_WIDTH`, so a 50px drag opens it at the minimum and a 300px drag at 302.
 */
export const getDraggedWidgetbarWidth = (startWidth: number, travel: number) => {
  const width = startWidth + travel;
  return width < WIDGETBAR_CLOSE_WIDTH ? null : clampWidgetbarWidth(width);
};

/**
 * The widget bar column, the chart stage's last grid track and the Financials header's right
 * inset. Open, it is TradingView's column, 350 at the default width, so the chart pane is the
 * window − 350: the 4px resize gutter, the pages box (`widgetbarWidth`), whose left border sits on
 * the gutter's last pixel, and the 45px rail. Closed, the gutter and the rail.
 */
export const getWidgetbarColumnWidth = (isPageOpen: boolean, widgetbarWidth: number) =>
  isPageOpen ? 4 - 1 + widgetbarWidth + 45 : 4 + 45;

export interface WorkspaceUiState {
  widgetbarPage: WidgetbarPageId | null;
  /** Fraction of the watchlist page the list occupies; the details widget takes the rest. */
  watchlistSplit: number;
  widgetbarWidth: number;
}

/**
 * The base a patch merges onto when nothing is stored yet. The page must mirror
 * `INITIAL_CHART_WORKSPACE_STATE.widgetbarPage` — a geometry-only first write must not
 * persist a closed bar. Kept as a literal so this stays a dependency-free storage module;
 * `tests/workspace-ui-state.test.mts` asserts the two do not drift apart.
 */
export const DEFAULT_WORKSPACE_UI_STATE: WorkspaceUiState = {
  widgetbarPage: 'watchlist',
  watchlistSplit: DEFAULT_WATCHLIST_SPLIT,
  widgetbarWidth: DEFAULT_WIDGETBAR_WIDTH,
};

const isWidgetbarPageId = (value: unknown): value is WidgetbarPageId =>
  value === 'watchlist' ||
  value === 'alerts' ||
  value === 'objectTree' ||
  value === 'calendars' ||
  value === 'community' ||
  value === 'notifications' ||
  value === 'products';

/** A stored geometry value is advisory: anything unusable falls back instead of
 *  discarding the rest of the state, which is what a whole-object reject would do. */
const readClampedNumber = (value: unknown, fallback: number, clamp: (input: number) => number) =>
  typeof value === 'number' && Number.isFinite(value) ? clamp(value) : fallback;

export const parseWorkspaceUiState = (value: unknown): WorkspaceUiState | null => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;

  const record = value as Record<string, unknown>;
  // The open page stays strict: the store opens on 'watchlist', so a blob we cannot read
  // must leave that default alone rather than resolve to "closed".
  const widgetbarPage = record.widgetbarPage;
  if (widgetbarPage !== null && !isWidgetbarPageId(widgetbarPage)) return null;

  return {
    widgetbarPage,
    watchlistSplit: readClampedNumber(record.watchlistSplit, DEFAULT_WATCHLIST_SPLIT, clampWatchlistSplit),
    widgetbarWidth: readClampedNumber(record.widgetbarWidth, DEFAULT_WIDGETBAR_WIDTH, clampWidgetbarWidth),
  };
};

export const readWorkspaceUiState = (): WorkspaceUiState | null => {
  if (typeof window === 'undefined') return null;

  try {
    const raw = window.localStorage.getItem(WORKSPACE_UI_STORAGE_KEY);
    return raw === null ? null : parseWorkspaceUiState(JSON.parse(raw));
  } catch {
    return null;
  }
};

/**
 * Merge a patch over what is already stored. The fields have independent writers — the
 * rail writes `widgetbarPage`, the two drag handles write the geometry — so a
 * whole-object write would let whichever ran last erase the others.
 */
export const persistWorkspaceUiState = (patch: Partial<WorkspaceUiState>): void => {
  if (typeof window === 'undefined') return;

  try {
    const current = readWorkspaceUiState() ?? DEFAULT_WORKSPACE_UI_STATE;
    window.localStorage.setItem(WORKSPACE_UI_STORAGE_KEY, JSON.stringify({ ...current, ...patch }));
  } catch {
    // Storage can be unavailable in private browsing or after quota exhaustion.
  }
};
